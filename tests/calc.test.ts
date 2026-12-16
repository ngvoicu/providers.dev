import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CALC_MODEL,
  MAP_HORIZON_S,
  PING,
  SUBSCRIPTION_DISCLAIMER,
  evaluate,
  evaluateResponse,
  frame,
  pingInterval,
  pingsInGap,
  resolveChosen,
  type Basis,
  type CaveatCode,
  type Chosen,
  type StrategyId,
  type UnknownCode,
  type Workload,
} from "../src/core/calc.ts";
import { fractionDecimal, parseUsd, scaled, shown, subtractUsd, usd } from "../src/core/calc-decimal.ts";
import type { ProviderReadingsJSON, ReadingJSON } from "../src/core/v3/contract.ts";
import { ROOT } from "./helpers.ts";

interface Envelope {
  meta: { contract_version: number; dataset_version: string; generated_at: string };
  data: ProviderReadingsJSON;
}

interface LoadedFixture {
  env: Envelope;
  provider: string;
  reading: ReadingJSON;
  generatedAt: string;
}

interface CaseExpectStrategy {
  state: "known" | "unknown" | "not_applicable";
  total?: string | null;
  counts?: { misses: number; hits: number; pings: number };
  codes?: UnknownCode[];
  lifetime_s?: number;
}

interface WorkedCase {
  id: string;
  entry: string;
  workload: Workload;
  chosen: Chosen;
  basis: Basis;
  through: string | null;
  expect: {
    billing?: "per_use" | "included" | null;
    reference?: string | null;
    best: StrategyId[];
    unpriced: StrategyId[];
    strategies: Record<string, CaseExpectStrategy>;
  };
}

const FIXTURE_DIR = join(ROOT, "tests/fixtures/calc");
const fixtureFiles = readdirSync(join(FIXTURE_DIR, "entries")).filter((f) => f.endsWith(".json")).sort();
const envelopes = new Map<string, LoadedFixture>();
for (const file of fixtureFiles) {
  const env = JSON.parse(readFileSync(join(FIXTURE_DIR, "entries", file), "utf8")) as Envelope;
  const reading = env.data.readings[0]!;
  envelopes.set(`${env.data.provider}/${reading.model}`, { env, provider: env.data.provider, reading, generatedAt: env.meta.generated_at });
}
const casesDoc = JSON.parse(readFileSync(join(FIXTURE_DIR, "cases.json"), "utf8")) as { cases: WorkedCase[] };

function load(ref: string): LoadedFixture {
  const item = envelopes.get(ref);
  if (!item) throw new Error(`Missing frozen fixture ${ref}`);
  return item;
}

function cloneEntry(ref: string): { provider: string; generatedAt: string; entry: ReadingJSON } {
  const item = load(ref);
  return { provider: item.provider, generatedAt: item.generatedAt, entry: structuredClone(item.reading) };
}

/** Independent exact rational arithmetic [num, den] with bigint for group 6 verification. */
function ratFromNumber(v: number): [bigint, bigint] {
  const [mantissa = "", expStr = "0"] = String(v).split(/[eE]/);
  const [whole = "", frac = ""] = mantissa.split(".");
  const digits = BigInt(whole + frac);
  const shift = Number(expStr) - frac.length;
  return shift >= 0 ? [digits * (10n ** BigInt(shift)), 1n] : [digits, 10n ** BigInt(-shift)];
}

function ratAdd([a, b]: [bigint, bigint], [c, d]: [bigint, bigint]): [bigint, bigint] {
  return [a * d + c * b, b * d];
}

function ratMul([a, b]: [bigint, bigint], [c, d]: [bigint, bigint]): [bigint, bigint] {
  return [a * c, b * d];
}

function ratEq([a, b]: [bigint, bigint], [c, d]: [bigint, bigint]): boolean {
  return a * d === c * b;
}

function parseExactRat(text: string): [bigint, bigint] {
  const neg = text.startsWith("-");
  const body = neg ? text.slice(1) : text;
  const [whole = "0", frac = ""] = body.split(".");
  const num = BigInt(whole + frac);
  return [neg ? -num : num, 10n ** BigInt(frac.length)];
}

/** Collapse consecutive map spans with the same primary cheapest strategy (for comparing against doc tables). */
function collapsePrimary(spans: { from_s: number; to_s: number; best: StrategyId[]; total: string | null }[]) {
  const out: { from_s: number; to_s: number; primary: StrategyId | null; firstTotal: string | null; lastTotal: string | null }[] = [];
  for (const s of spans) {
    const primary = s.best[0] ?? null;
    const prev = out[out.length - 1];
    if (prev && prev.primary === primary) {
      prev.to_s = s.to_s;
      prev.lastTotal = s.total;
    } else {
      out.push({ from_s: s.from_s, to_s: s.to_s, primary, firstTotal: s.total, lastTotal: s.total });
    }
  }
  return out;
}

describe("3. worked examples and break-even maps (sections 3.9, 3.12, 6.3)", () => {
  it.each(casesDoc.cases)("matches frozen case $id to the exact decimal digit", (tc) => {
    const item = load(tc.entry);
    const ev = evaluateResponse(item.env, {
      workload: tc.workload,
      chosen: tc.chosen,
      basis: tc.basis,
      through: tc.through,
      at: item.generatedAt,
    }, { provider: item.provider, model: item.reading.model });

    expect(ev.model).toBe(CALC_MODEL);
    if (tc.expect.billing !== undefined) expect(ev.billing).toBe(tc.expect.billing);
    if (tc.expect.reference !== undefined) expect(ev.reference).toBe(tc.expect.reference);
    expect(ev.best).toEqual(tc.expect.best);
    expect(ev.unpriced).toEqual(tc.expect.unpriced);

    const byId = new Map(ev.strategies.map((s) => [s.id, s]));
    for (const [id, want] of Object.entries(tc.expect.strategies)) {
      const got = byId.get(id as StrategyId);
      expect(got, `missing strategy ${id}`).toBeDefined();
      expect(got!.state, `${id} state`).toBe(want.state);
      if (want.total !== undefined) expect(got!.total, `${id} total`).toBe(want.total);
      if (want.counts) expect(got!.counts, `${id} counts`).toEqual(want.counts);
      if (want.codes) {
        expect(got!.unknown.map((u) => u.code), `${id} codes`).toEqual(want.codes);
      }
      if (want.lifetime_s !== undefined) expect(got!.lifetime?.seconds, `${id} lifetime`).toBe(want.lifetime_s);
    }
  });

  it("produces the exact subscription disclaimer sentence on included plans", () => {
    expect(SUBSCRIPTION_DISCLAIMER).toBe("Estimated at API twin rate; included plan usage has no per-token fee.");
    const item = load("claude-subscription/claude-sonnet-5-5");
    const ev = evaluate(item.provider, item.reading, item.generatedAt, {
      workload: { prompt: 100000, fresh: 1000, output: 500, turns: 8, burst: 1, within_s: 60, gap_s: 3600, growth: "fixed" },
      chosen: { service_tier: "standard", batch: false, billing_mode: "included" },
      basis: "measured",
      through: null,
      at: item.generatedAt,
    });
    expect(ev.caveats).toContainEqual({
      code: "included_in_plan",
      field: "price.billing",
      text: "Estimated at API twin rate; included plan usage has no per-token fee.",
    });
    expect(ev.caveats.some((c) => c.code === "measured_below_documented" && c.field === "1h")).toBe(true);
    expect(ev.caveats.some((c) => c.code === "price_conditions" && c.field === "price.conditions")).toBe(true);
  });

  it("preserves human price.conditions caveats and promotional flags on live DeepSeek, Claude subscription, and OpenAI healthcare readings", () => {
    const loadLive = (provider: string, model: string) => {
      const env = JSON.parse(readFileSync(join(ROOT, "data/published/v3/readings", `${provider}.json`), "utf8")) as Envelope;
      const reading = env.data.readings.find((r) => r.model === model && !r.listing_only)!;
      return { generatedAt: env.meta.generated_at, reading };
    };
    const w: Workload = { prompt: 100000, fresh: 2000, output: 1000, turns: 4, burst: 1, within_s: 60, gap_s: 120, growth: "fixed" };
    for (const [provider, model, chosen, expectedText, promotional] of [
      ["deepseek", "deepseek-v4-pro", {}, /peak hours/i, undefined],
      ["claude-subscription", "claude-fable-5-2", { service_tier: "standard", batch: false, billing_mode: "included" }, /usage credits/i, undefined],
      ["openai", "gpt-6-astra-healthcare", { service_tier: "standard", batch: false, region: "global" }, /promotional/i, true],
    ] as const) {
      const { generatedAt, reading } = loadLive(provider, model);
      expect(reading.price?.promotional, `${provider}/${model}`).toBe(promotional);
      const ev = evaluate(provider, reading, generatedAt, {
        workload: w, chosen: resolveChosen(frame(reading), chosen).chosen, basis: "measured", through: null, at: generatedAt,
      });
      expect(ev.caveats.some((c) => c.code === "price_conditions" && c.text && expectedText.test(c.text)), `${provider}/${model}`).toBe(true);
    }
  });

  it("matches Pi's 270 s ping cadence rule (D5)", () => {
    expect(PING).toEqual({ extra_input_tokens: 0, output_tokens: 1 });
    expect(pingInterval(300)).toBe(270);
    expect(pingInterval(3600)).toBe(3240);
    expect(pingInterval(3300)).toBe(2970);
    expect(pingInterval(1800)).toBe(1620);
    expect(pingInterval(43200)).toBe(38880);
    expect(pingInterval(150)).toBe(135);
    expect(pingInterval(40)).toBe(30);
    expect(pingInterval(39)).toBeNull();
    expect(pingInterval(0)).toBeNull();
    expect(pingsInGap(0, 270)).toBe(0);
    expect(pingsInGap(270, 270)).toBe(0);
    expect(pingsInGap(271, 270)).toBe(1);
    expect(pingsInGap(540, 270)).toBe(1);
    expect(pingsInGap(600, 270)).toBe(2);
    expect(pingsInGap(6480, 270)).toBe(23);
    expect(pingsInGap(6481, 270)).toBe(24);
  });

  it("matches the exact break-even map for anthropic/claude-opus-5-5 (section 3.9)", () => {
    const item = load("anthropic/claude-opus-5-5");
    const ev = evaluate(item.provider, item.reading, item.generatedAt, {
      workload: { prompt: 150000, fresh: 2000, output: 1000, turns: 10, burst: 1, within_s: 60, gap_s: 600, growth: "fixed" },
      chosen: { service_tier: "standard", batch: false, region: "global" },
      basis: "measured",
      through: null,
      at: item.generatedAt,
    });
    expect(ev.map[0]).toEqual({ from_s: 0, to_s: 270, best: ["cache:5m", "keepwarm:5m"], total: "1.3" });
    expect(ev.map[1]).toEqual({ from_s: 270, to_s: 300, best: ["cache:5m"], total: "1.3" });
    expect(ev.map[2]).toEqual({ from_s: 300, to_s: 540, best: ["keepwarm:5m"], total: "1.57018" });
    expect(collapsePrimary(ev.map)).toEqual([
      { from_s: 0, to_s: 300, primary: "cache:5m", firstTotal: "1.3", lastTotal: "1.3" },
      { from_s: 300, to_s: 540, primary: "keepwarm:5m", firstTotal: "1.57018", lastTotal: "1.57018" },
      { from_s: 540, to_s: 3600, primary: "cache:1h", firstTotal: "1.75", lastTotal: "1.75" },
      { from_s: 3600, to_s: 55080, primary: "keepwarm:1h", firstTotal: "2.02018", lastTotal: "6.07288" },
      { from_s: 55080, to_s: MAP_HORIZON_S, primary: "none", firstTotal: "6.28", lastTotal: "6.28" },
    ]);
    // Every map span matches a direct evaluation at its midpoint and upper endpoint.
    for (const span of ev.map) {
      for (const probe of [span.from_s + 1, span.to_s]) {
        const check = evaluate(item.provider, item.reading, item.generatedAt, {
          workload: { prompt: 150000, fresh: 2000, output: 1000, turns: 10, burst: 1, within_s: 60, gap_s: probe, growth: "fixed" },
          chosen: { service_tier: "standard", batch: false, region: "global" },
          basis: "measured",
          through: null,
          at: item.generatedAt,
        });
        expect(check.best, `gap=${probe}`).toEqual(span.best);
        expect(check.strategies.find((s) => s.id === check.best[0])!.total, `gap=${probe}`).toBe(span.total);
      }
    }
  });

  it("matches the exact break-even map for openai/gpt-6.2-sol (section 3.12 C)", () => {
    const item = load("openai/gpt-6.2-sol");
    const ev = evaluate(item.provider, item.reading, item.generatedAt, {
      workload: { prompt: 100000, fresh: 2000, output: 1000, turns: 6, burst: 1, within_s: 60, gap_s: 600, growth: "fixed" },
      chosen: { service_tier: "standard", batch: false, region: "global" },
      basis: "measured",
      through: null,
      at: item.generatedAt,
    });
    expect(collapsePrimary(ev.map)).toEqual([
      { from_s: 0, to_s: 1800, primary: "cache:30m", firstTotal: "0.384", lastTotal: "0.384" },
      { from_s: 1800, to_s: 8100, primary: "keepwarm:30m", firstTotal: "0.43405", lastTotal: "0.5842" },
      { from_s: 8100, to_s: 43200, primary: "cache:12h", firstTotal: "0.634", lastTotal: "0.634" },
      { from_s: 43200, to_s: 505440, primary: "keepwarm:12h", firstTotal: "0.68405", lastTotal: "1.2346" },
      { from_s: 505440, to_s: MAP_HORIZON_S, primary: "none", firstTotal: "1.284", lastTotal: "1.284" },
    ]);
  });

  it("handles long profile shorter than short profile without assuming lifetime order", () => {
    const item = load("meta-subscription/muse-spark-1.3");
    const fr = frame(item.reading);
    expect(fr.profiles.map((p) => [p.id, p.measured_s])).toEqual([["implicit", 450], ["long", 300]]);
    const ev = evaluate(item.provider, item.reading, item.generatedAt, {
      workload: { prompt: 100000, fresh: 2000, output: 1000, turns: 4, burst: 1, within_s: 60, gap_s: 400, growth: "fixed" },
      chosen: { service_tier: "standard" },
      basis: "measured",
      through: null,
      at: item.generatedAt,
    });
    expect(ev.strategies.find((s) => s.id === "cache:implicit")?.lifetime?.seconds).toBe(450);
    expect(ev.strategies.find((s) => s.id === "cache:long")?.lifetime?.seconds).toBe(300);
  });
});

describe("4. closed-form break-even formulas agree with the exact map", () => {
  it("matches all four closed forms (i-iv) on anthropic/claude-opus-5-5 and checks transitions against direct evaluation", () => {
    const item = load("anthropic/claude-opus-5-5");
    const base = { service_tier: "standard", batch: false, region: "global" };
    const ev = evaluate(item.provider, item.reading, item.generatedAt, {
      workload: { prompt: 150000, fresh: 2000, output: 1000, turns: 10, burst: 1, within_s: 60, gap_s: 600, growth: "fixed" },
      chosen: base,
      basis: "measured",
      through: null,
      at: item.generatedAt,
    });
    expect(ev.closed.why).toBeNull();
    expect(ev.closed.profiles).toEqual([
      { profile: "5m", turns_to_repay: "1.263158", pings_that_pay: 23, gap_that_pays_s: 6480, reason: null },
      { profile: "1h", turns_to_repay: "2.052632", pings_that_pay: 38, gap_that_pays_s: 126360, reason: null },
    ]);
    expect(ev.closed.pairs).toEqual([
      { short: "5m", long: "1h", turns_for_long: "1.625", keepwarm_short_pings: 1 },
    ]);

    // Verify (i) at floor and floor+1 turns
    for (const p of ev.closed.profiles) {
      const k = Math.floor(Number(p.turns_to_repay!));
      const atK = evaluate(item.provider, item.reading, item.generatedAt, {
        workload: { prompt: 150000, fresh: 2000, output: 1000, turns: k, burst: 1, within_s: 60, gap_s: 60, growth: "fixed" },
        chosen: base, basis: "measured", through: null, at: item.generatedAt,
      });
      const atK1 = evaluate(item.provider, item.reading, item.generatedAt, {
        workload: { prompt: 150000, fresh: 2000, output: 1000, turns: k + 1, burst: 1, within_s: 60, gap_s: 60, growth: "fixed" },
        chosen: base, basis: "measured", through: null, at: item.generatedAt,
      });
      expect(parseUsd(atK.strategies.find((s) => s.id === `cache:${p.profile}`)!.total!)!).toBeGreaterThanOrEqual(
        parseUsd(atK.strategies.find((s) => s.id === "none")!.total!)!,
      );
      expect(parseUsd(atK1.strategies.find((s) => s.id === `cache:${p.profile}`)!.total!)!).toBeLessThan(
        parseUsd(atK1.strategies.find((s) => s.id === "none")!.total!)!,
      );

      // Verify (iii) at gap_that_pays_s and gap_that_pays_s + 1
      const gPay = p.gap_that_pays_s!;
      const inside = evaluate(item.provider, item.reading, item.generatedAt, {
        workload: { prompt: 150000, fresh: 2000, output: 1000, turns: 10, burst: 1, within_s: 60, gap_s: gPay, growth: "fixed" },
        chosen: base, basis: "measured", through: null, at: item.generatedAt,
      });
      const outside = evaluate(item.provider, item.reading, item.generatedAt, {
        workload: { prompt: 150000, fresh: 2000, output: 1000, turns: 10, burst: 1, within_s: 60, gap_s: gPay + 1, growth: "fixed" },
        chosen: base, basis: "measured", through: null, at: item.generatedAt,
      });
      expect(parseUsd(inside.strategies.find((s) => s.id === `keepwarm:${p.profile}`)!.total!)!).toBeLessThan(
        parseUsd(inside.strategies.find((s) => s.id === `cache:${p.profile}`)!.total!)!,
      );
      expect(parseUsd(outside.strategies.find((s) => s.id === `keepwarm:${p.profile}`)!.total!)!).toBeGreaterThanOrEqual(
        parseUsd(outside.strategies.find((s) => s.id === `cache:${p.profile}`)!.total!)!,
      );
    }

    // Verify (ii) long vs short on L_short < G <= L_long at T=1 vs T=2
    const t1 = evaluate(item.provider, item.reading, item.generatedAt, {
      workload: { prompt: 150000, fresh: 2000, output: 1000, turns: 1, burst: 1, within_s: 60, gap_s: 600, growth: "fixed" },
      chosen: base, basis: "measured", through: null, at: item.generatedAt,
    });
    const t2 = evaluate(item.provider, item.reading, item.generatedAt, {
      workload: { prompt: 150000, fresh: 2000, output: 1000, turns: 2, burst: 1, within_s: 60, gap_s: 600, growth: "fixed" },
      chosen: base, basis: "measured", through: null, at: item.generatedAt,
    });
    expect(parseUsd(t1.strategies.find((s) => s.id === "cache:1h")!.total!)!).toBeGreaterThan(
      parseUsd(t1.strategies.find((s) => s.id === "cache:5m")!.total!)!,
    );
    expect(parseUsd(t2.strategies.find((s) => s.id === "cache:1h")!.total!)!).toBeLessThan(
      parseUsd(t2.strategies.find((s) => s.id === "cache:5m")!.total!)!,
    );

    // Verify (iv) keepwarm:5m vs cache:1h at G = 2*270 = 540 (1 ping) vs 541 (2 pings)
    const g540 = ev.map.find((s) => s.from_s < 540 && 540 <= s.to_s)!;
    const g541 = ev.map.find((s) => s.from_s < 541 && 541 <= s.to_s)!;
    expect(g540.best).toEqual(["keepwarm:5m"]);
    expect(g541.best).toContain("cache:1h");

    // 200,000 tokens still gives 23 pings (pi-cache-keeper docs/keep-warm.md)
    const ev200 = evaluate(item.provider, item.reading, item.generatedAt, {
      workload: { prompt: 200000, fresh: 0, output: 0, turns: 2, burst: 1, within_s: 60, gap_s: 600, growth: "fixed" },
      chosen: base, basis: "measured", through: null, at: item.generatedAt,
    });
    expect(ev200.closed.profiles[0]).toMatchObject({ profile: "5m", pings_that_pay: 23, gap_that_pays_s: 6480 });
  });

  it("agrees with direct evaluation on every frozen fixture entry where closed forms hold", () => {
    const checked: string[] = [];
    for (const [ref, item] of envelopes) {
      const fr = frame(item.reading);
      const extra: Chosen = ref === "alibaba-cn/glm-5.1" ? { request_option: "cache:explicit" } : {};
      const chosen = resolveChosen(fr, extra).chosen;
      const w: Workload = { prompt: 50000, fresh: 2000, output: 1000, turns: 6, burst: 1, within_s: 60, gap_s: 600, growth: "fixed" };
      const ev = evaluate(item.provider, item.reading, item.generatedAt, {
        workload: w, chosen, basis: "measured", through: null, at: item.generatedAt,
      });
      if (ev.closed.why !== null) continue;
      for (const p of ev.closed.profiles) {
        if (p.turns_to_repay !== null) {
          checked.push(`${ref}#${p.profile}:i`);
          const life = ev.strategies.find((s) => s.id === `cache:${p.profile}`)!.lifetime!.seconds;
          const k = Math.max(0, Math.floor(Number(p.turns_to_repay)));
          if (k >= 1) {
            const atK = evaluate(item.provider, item.reading, item.generatedAt, {
              workload: { ...w, turns: k, gap_s: Math.min(life, 60) }, chosen, basis: "measured", through: null, at: item.generatedAt,
            });
            expect(parseUsd(atK.strategies.find((s) => s.id === `cache:${p.profile}`)!.total!)!, `${ref}#${p.profile} T=${k}`)
              .toBeGreaterThanOrEqual(parseUsd(atK.strategies.find((s) => s.id === "none")!.total!)!);
          }
          const atK1 = evaluate(item.provider, item.reading, item.generatedAt, {
            workload: { ...w, turns: k + 1, gap_s: Math.min(life, 60) }, chosen, basis: "measured", through: null, at: item.generatedAt,
          });
          expect(parseUsd(atK1.strategies.find((s) => s.id === `cache:${p.profile}`)!.total!)!, `${ref}#${p.profile} T=${k + 1}`)
            .toBeLessThan(parseUsd(atK1.strategies.find((s) => s.id === "none")!.total!)!);
        }
        if (p.gap_that_pays_s !== null && p.gap_that_pays_s < MAP_HORIZON_S) {
          checked.push(`${ref}#${p.profile}:iii`);
          const inside = evaluate(item.provider, item.reading, item.generatedAt, {
            workload: { ...w, gap_s: p.gap_that_pays_s }, chosen, basis: "measured", through: null, at: item.generatedAt,
          });
          const outside = evaluate(item.provider, item.reading, item.generatedAt, {
            workload: { ...w, gap_s: p.gap_that_pays_s + 1 }, chosen, basis: "measured", through: null, at: item.generatedAt,
          });
          expect(parseUsd(inside.strategies.find((s) => s.id === `keepwarm:${p.profile}`)!.total!)!)
            .toBeLessThan(parseUsd(inside.strategies.find((s) => s.id === `cache:${p.profile}`)!.total!)!);
          expect(parseUsd(outside.strategies.find((s) => s.id === `keepwarm:${p.profile}`)!.total!)!)
            .toBeGreaterThanOrEqual(parseUsd(outside.strategies.find((s) => s.id === `cache:${p.profile}`)!.total!)!);
        }
      }
      for (const pair of ev.closed.pairs) {
        const sLife = ev.strategies.find((s) => s.id === `cache:${pair.short}`)!.lifetime!;
        const lLife = ev.strategies.find((s) => s.id === `cache:${pair.long}`)!.lifetime!;
        if (pair.turns_for_long !== null) {
          checked.push(`${ref}#${pair.short}-${pair.long}:ii`);
          const probeG = Math.min(lLife.seconds, sLife.seconds + 1);
          const k = Math.max(0, Math.floor(Number(pair.turns_for_long)));
          if (k >= 1) {
            const atK = evaluate(item.provider, item.reading, item.generatedAt, {
              workload: { ...w, turns: k, gap_s: probeG }, chosen, basis: "measured", through: null, at: item.generatedAt,
            });
            expect(parseUsd(atK.strategies.find((s) => s.id === `cache:${pair.long}`)!.total!)!)
              .toBeGreaterThanOrEqual(parseUsd(atK.strategies.find((s) => s.id === `cache:${pair.short}`)!.total!)!);
          }
          const atK1 = evaluate(item.provider, item.reading, item.generatedAt, {
            workload: { ...w, turns: k + 1, gap_s: probeG }, chosen, basis: "measured", through: null, at: item.generatedAt,
          });
          expect(parseUsd(atK1.strategies.find((s) => s.id === `cache:${pair.long}`)!.total!)!)
            .toBeLessThan(parseUsd(atK1.strategies.find((s) => s.id === `cache:${pair.short}`)!.total!)!);
        }
        if (pair.keepwarm_short_pings !== null && sLife.ping_every_s !== null) {
          const maxG = (pair.keepwarm_short_pings + 1) * sLife.ping_every_s;
          if (maxG > sLife.seconds && maxG < lLife.seconds) {
            checked.push(`${ref}#${pair.short}-${pair.long}:iv`);
            const inG = evaluate(item.provider, item.reading, item.generatedAt, {
              workload: { ...w, gap_s: maxG }, chosen, basis: "measured", through: null, at: item.generatedAt,
            });
            const outG = evaluate(item.provider, item.reading, item.generatedAt, {
              workload: { ...w, gap_s: maxG + 1 }, chosen, basis: "measured", through: null, at: item.generatedAt,
            });
            expect(parseUsd(inG.strategies.find((s) => s.id === `keepwarm:${pair.short}`)!.total!)!)
              .toBeLessThan(parseUsd(inG.strategies.find((s) => s.id === `cache:${pair.long}`)!.total!)!);
            expect(parseUsd(outG.strategies.find((s) => s.id === `keepwarm:${pair.short}`)!.total!)!)
              .toBeGreaterThanOrEqual(parseUsd(outG.strategies.find((s) => s.id === `cache:${pair.long}`)!.total!)!);
          }
        }
      }
    }
    expect(checked.length).toBeGreaterThanOrEqual(25);
  });

  it("returns exact `why` when closed forms do not hold (append_growth, bursts, tier_crossed)", () => {
    const opus = load("anthropic/claude-opus-5-5");
    const chosen = { service_tier: "standard", batch: false, region: "global" };
    const appendEv = evaluate(opus.provider, opus.reading, opus.generatedAt, {
      workload: { prompt: 50000, fresh: 2000, output: 1000, turns: 10, burst: 1, within_s: 60, gap_s: 60, growth: "append" },
      chosen, basis: "measured", through: null, at: opus.generatedAt,
    });
    expect(appendEv.closed).toEqual({ why: "append_growth", profiles: [], pairs: [] });

    const burstEv = evaluate(opus.provider, opus.reading, opus.generatedAt, {
      workload: { prompt: 150000, fresh: 2000, output: 1000, turns: 10, burst: 5, within_s: 60, gap_s: 2700, growth: "fixed" },
      chosen, basis: "measured", through: null, at: opus.generatedAt,
    });
    expect(burstEv.closed).toEqual({ why: "bursts", profiles: [], pairs: [] });

    // Ping (270,001) on lower card vs turn (272,001) on upper card -> tier_crossed even when G <= I!
    const sol = load("openai/gpt-6.2-sol");
    const tierEv = evaluate(sol.provider, sol.reading, sol.generatedAt, {
      workload: { prompt: 270001, fresh: 2000, output: 1000, turns: 6, burst: 1, within_s: 60, gap_s: 600, growth: "fixed" },
      chosen, basis: "measured", through: null, at: sol.generatedAt,
    });
    expect(tierEv.closed).toEqual({ why: "tier_crossed", profiles: [], pairs: [] });
  });

  it("handles degenerate closed-form cases (w == in, r >= in, free ping / infinite, exact tie, w <= r, P == 0)", () => {
    const { provider, generatedAt, entry } = cloneEntry("anthropic/claude-opus-5-5");
    const runCard = (card: { input: number; output: number; cache_read: number; cache_write: Record<string, number> }, prompt = 100000) => {
      const mod = structuredClone(entry);
      mod.price!.text = [{ when: {}, value: card }];
      return evaluate(provider, mod, generatedAt, {
        workload: { prompt, fresh: 1000, output: 500, turns: 5, burst: 1, within_s: 60, gap_s: 600, growth: "fixed" },
        chosen: {}, basis: "measured", through: null, at: generatedAt,
      });
    };

    // w == in -> turns_to_repay === "1" (cache wins strictly from T = 2)
    const eqIn = runCard({ input: 4, output: 20, cache_read: 0.4, cache_write: { "5m": 4, "1h": 4 } });
    expect(eqIn.closed.profiles[0]!.turns_to_repay).toBe("1");
    expect(eqIn.closed.pairs[0]!.turns_for_long).toBe("1");
    expect(eqIn.closed.pairs[0]!.keepwarm_short_pings).toBeNull(); // w_long == w_short

    // r >= in -> turns_to_repay === null, reason: "read_not_below_input"
    const readHigh = runCard({ input: 4, output: 20, cache_read: 4, cache_write: { "5m": 5, "1h": 8 } });
    expect(readHigh.closed.profiles[0]).toMatchObject({ turns_to_repay: null, reason: "read_not_below_input" });
    expect(readHigh.strategies.find((s) => s.id === "cache:5m")!.caveats.some((c) => c.code === "read_not_below_input")).toBe(true);

    // Free ping (r = 0, out = 0, w > 0) -> infinite pings pay -> JSON-safe null
    const freePing = runCard({ input: 4, output: 0, cache_read: 0, cache_write: { "5m": 5, "1h": 8 } });
    expect(freePing.closed.profiles[0]!.pings_that_pay).toBeNull();
    expect(freePing.closed.profiles[0]!.gap_that_pays_s).toBeNull();
    expect(freePing.closed.pairs[0]!.keepwarm_short_pings).toBeNull();
    expect(freePing.map[freePing.map.length - 1]!.best).toEqual(["keepwarm:5m"]);

    // Exact integer ratio missExtra / pingCost = 2 -> strict `<` gives pings_that_pay = 1 (n=2 ties)
    const exactTie = runCard({ input: 3, output: 0, cache_read: 1, cache_write: { "5m": 3, "1h": 5 } });
    // missExtra = P * (3 - 1) = 2P, pingCost = P * 1 + 0 = P -> maxN = 1, gap = 2 * 270 = 540
    expect(exactTie.closed.profiles[0]!.pings_that_pay).toBe(1);
    expect(exactTie.closed.profiles[0]!.gap_that_pays_s).toBe(540);

    // 0 < w < in -> withheld as cache_write_below_input; published w = 0 <= r -> keep-warm never beats rewrite
    const writeSurcharge = runCard({ input: 4, output: 20, cache_read: 2, cache_write: { "5m": 1, "1h": 1 } });
    expect(writeSurcharge.closed.profiles[0]).toMatchObject({ turns_to_repay: null, pings_that_pay: null, gap_that_pays_s: null, reason: "cache_write_below_input" });
    const writeFree = runCard({ input: 4, output: 20, cache_read: 2, cache_write: { "5m": 0, "1h": 0 } });
    expect(writeFree.closed.profiles[0]!.pings_that_pay).toBeNull();
    expect(writeFree.closed.profiles[0]!.turns_to_repay).toBe("-1");

    // P == 0 -> nothing to cache
    const zeroP = runCard({ input: 4, output: 20, cache_read: 0.2, cache_write: { "5m": 5, "1h": 8 } }, 0);
    expect(zeroP.closed.profiles[0]).toMatchObject({ turns_to_repay: null, pings_that_pay: null, gap_that_pays_s: null, reason: null });
    for (const s of zeroP.strategies.filter((x) => x.id !== "none")) {
      expect(s.total).toBe(zeroP.strategies[0]!.total);
      expect(s.counts?.pings).toBe(0);
      expect(s.caveats.some((c) => c.code === "nothing_to_cache")).toBe(true);
    }
  });
});

describe("5. unknown is never a number (truth-table rows, reason codes, caveat codes, property test)", () => {
  const baseWorkload: Workload = { prompt: 100000, fresh: 2000, output: 1000, turns: 6, burst: 1, within_s: 60, gap_s: 120, growth: "fixed" };
  const baseChosen: Chosen = { service_tier: "standard", batch: false, region: "global" };

  it("covers every row of the section 4.2 truth table", () => {
    const item = load("anthropic/claude-opus-5-5");
    const gen = item.generatedAt;

    // Row 2: contract_version !== 3 or unreadable table
    const badVersion = evaluateResponse({ meta: { ...item.env.meta, contract_version: 2 }, data: item.env.data }, {
      workload: baseWorkload, chosen: baseChosen, basis: "measured", through: null, at: gen,
    }, { provider: item.provider, model: item.reading.model });
    expect(badVersion.unknown[0]).toMatchObject({ code: "unreadable_data", field: "meta.contract_version" });
    expect(badVersion.strategies[0]).toMatchObject({ state: "unknown", total: null, parts: null, counts: null });
    expect(badVersion.best).toEqual([]);
    expect(badVersion.unpriced).toEqual(["none"]);

    const idMismatch = evaluateResponse(item.env, {
      workload: baseWorkload, chosen: baseChosen, basis: "measured", through: null, at: gen,
    }, { provider: "other", model: "model" });
    expect(idMismatch.unknown[0]).toMatchObject({ code: "unreadable_data", field: "data" });

    const negPrice = cloneEntry("anthropic/claude-opus-5-5");
    negPrice.entry.price!.text![0]!.value!.input = -1;
    const evNeg = evaluate(negPrice.provider, negPrice.entry, gen, {
      workload: baseWorkload, chosen: baseChosen, basis: "measured", through: null, at: gen,
    });
    expect(evNeg.unknown[0]).toMatchObject({ code: "unreadable_data", field: "price.text" });

    // Row 3: price.text is empty
    const noText = cloneEntry("anthropic/claude-opus-5-5");
    noText.entry.price!.text = [];
    const evNoText = evaluate(noText.provider, noText.entry, gen, {
      workload: baseWorkload, chosen: baseChosen, basis: "measured", through: null, at: gen,
    });
    expect(evNoText.unknown[0]).toMatchObject({ code: "no_text_rates", field: "price.text" });
    expect(evNoText.best).toEqual([]);
    expect(evNoText.unpriced).toEqual(evNoText.strategies.map((s) => s.id));
    for (const s of evNoText.strategies) {
      expect(s.state).toBe("unknown");
      expect(s.total).toBeNull();
      expect(s.parts).toBeNull();
      expect(s.counts).toBeNull();
      expect(s.unknown[0]).toMatchObject({ code: "no_text_rates", field: "price.text" });
    }

    // Row 4: fact_needed (omit region on Opus 5.5 -> no hidden default inside evaluate!)
    const evFact = evaluate(item.provider, item.reading, gen, {
      workload: baseWorkload, chosen: { service_tier: "standard", batch: false }, basis: "measured", through: null, at: gen,
    });
    expect(evFact.best).toEqual([]);
    for (const s of evFact.strategies) {
      expect(s.state).toBe("unknown");
      expect(s.unknown).toContainEqual({ code: "fact_needed", field: "region", text: null });
      expect(evFact.unpriced).toContain(s.id);
    }

    // Row 5: no row applies, and row card is null, and `at` before `generatedAt`
    const evNoRow = evaluate(item.provider, item.reading, gen, {
      workload: baseWorkload, chosen: { service_tier: "standard", batch: false, region: "mars" }, basis: "measured", through: null, at: gen,
    });
    for (const s of evNoRow.strategies) expect(s.unknown[0]).toMatchObject({ code: "no_rate_for_request", field: "price.text" });

    const nullCard = cloneEntry("anthropic/claude-opus-5-5");
    nullCard.entry.price!.text = [{ when: {}, value: null }];
    const evNullCard = evaluate(nullCard.provider, nullCard.entry, gen, {
      workload: baseWorkload, chosen: {}, basis: "measured", through: null, at: gen,
    });
    for (const s of evNullCard.strategies) expect(s.unknown[0]).toMatchObject({ code: "no_rate_for_request" });

    const evEarlyAt = evaluate(item.provider, item.reading, "2026-12-07T18:23:21.933Z", {
      workload: baseWorkload, chosen: baseChosen, basis: "measured", through: null, at: "2026-12-07T18:23:21.932Z",
    });
    for (const s of evEarlyAt.strategies) expect(s.unknown[0]).toMatchObject({ code: "no_rate_for_request", field: "at" });

    // Row 6: withheld peak window (real aimlapi/deepseek/deepseek-v4-flash inside Mon 02:00 UTC window)
    const whEnv = load("aimlapi/deepseek/deepseek-v4-flash");
    const evWh = evaluate(whEnv.provider, whEnv.reading, "2026-12-07T00:00:00Z", {
      workload: baseWorkload, chosen: {}, basis: "measured", through: null, at: "2026-12-07T02:00:00Z",
    });
    expect(evWh.strategies[0]!.state).toBe("unknown");
    expect(evWh.strategies[0]!.unknown).toContainEqual({ code: "input_price_unknown", field: "text.input", text: null });
    expect(evWh.strategies[0]!.unknown).toContainEqual({ code: "output_price_unknown", field: "text.output", text: null });
    expect(evWh.caveats.some((c) => c.code === "time_dependent_rates")).toBe(true);

    // Row 7: input null and u > 0
    const noIn = cloneEntry("anthropic/claude-opus-5-5");
    noIn.entry.price!.text = [{ when: {}, value: { input: null, output: 20, cache_read: 0.2, cache_write: { "5m": 5, "1h": 8 } } }];
    const evNoIn = evaluate(noIn.provider, noIn.entry, gen, {
      workload: baseWorkload, chosen: {}, basis: "measured", through: null, at: gen,
    });
    for (const s of evNoIn.strategies) expect(s.unknown).toContainEqual({ code: "input_price_unknown", field: "text.input", text: null });

    // Row 8: output null with O > 0, and with O === 0 (ping still needs output!)
    const noOut = cloneEntry("anthropic/claude-opus-5-5");
    noOut.entry.price!.text = [{ when: {}, value: { input: 4, output: null, cache_read: 0.2, cache_write: { "5m": 5, "1h": 8 } } }];
    const evNoOut = evaluate(noOut.provider, noOut.entry, gen, {
      workload: baseWorkload, chosen: {}, basis: "measured", through: null, at: gen,
    });
    for (const s of evNoOut.strategies) expect(s.unknown).toContainEqual({ code: "output_price_unknown", field: "text.output", text: null });

    const evNoOutPing = evaluate(noOut.provider, noOut.entry, gen, {
      workload: { ...baseWorkload, output: 0, gap_s: 600 }, chosen: {}, basis: "measured", through: null, at: gen,
    });
    expect(evNoOutPing.strategies.find((s) => s.id === "none")!.state).toBe("known");
    expect(evNoOutPing.strategies.find((s) => s.id === "cache:5m")!.state).toBe("known");
    expect(evNoOutPing.strategies.find((s) => s.id === "keepwarm:5m")!.state).toBe("unknown");
    expect(evNoOutPing.strategies.find((s) => s.id === "keepwarm:5m")!.unknown).toContainEqual({
      code: "output_price_unknown", field: "text.output", text: null,
    });

    // Row 9: cache_read null -> unknown if hit, known if all misses (G > L), keepwarm unknown
    const noRead = cloneEntry("anthropic/claude-opus-5-5");
    noRead.entry.price!.text = [{ when: {}, value: { input: 4, output: 20, cache_read: null, cache_write: { "5m": 5, "1h": 8 } } }];
    const evNoReadHit = evaluate(noRead.provider, noRead.entry, gen, {
      workload: { ...baseWorkload, gap_s: 120 }, chosen: {}, basis: "measured", through: null, at: gen,
    });
    expect(evNoReadHit.strategies.find((s) => s.id === "none")!.state).toBe("known");
    expect(evNoReadHit.strategies.find((s) => s.id === "cache:5m")!.unknown).toContainEqual({
      code: "cache_read_price_unknown", field: "text.cache_read", text: null,
    });
    expect(evNoReadHit.strategies.find((s) => s.id === "keepwarm:5m")!.unknown).toContainEqual({
      code: "cache_read_price_unknown", field: "text.cache_read", text: null,
    });
    const evNoReadMiss = evaluate(noRead.provider, noRead.entry, gen, {
      workload: { ...baseWorkload, gap_s: 600 }, chosen: {}, basis: "measured", through: null, at: gen,
    });
    expect(evNoReadMiss.strategies.find((s) => s.id === "cache:5m")!.state).toBe("known"); // 0 hits!
    expect(evNoReadMiss.strategies.find((s) => s.id === "keepwarm:5m")!.state).toBe("unknown"); // hits + pings!

    // Row 10: cache_write missing
    const noWrite = cloneEntry("anthropic/claude-opus-5-5");
    noWrite.entry.price!.text = [{ when: {}, value: { input: 4, output: 20, cache_read: 0.2 } }];
    const evNoWrite = evaluate(noWrite.provider, noWrite.entry, gen, {
      workload: baseWorkload, chosen: {}, basis: "measured", through: null, at: gen,
    });
    expect(evNoWrite.strategies.find((s) => s.id === "none")!.state).toBe("known");
    expect(evNoWrite.strategies.find((s) => s.id === "cache:5m")!.unknown).toContainEqual({
      code: "cache_write_price_unknown", field: "text.cache_write", text: "5m",
    });

    // Row 11: cache.support is "no" (alibaba/qwen3.5-122b-a10b)
    const noCacheEnv = load("alibaba/qwen3.5-122b-a10b");
    const evNoCache = evaluate(noCacheEnv.provider, noCacheEnv.reading, noCacheEnv.generatedAt, {
      workload: baseWorkload, chosen: {}, basis: "measured", through: null, at: noCacheEnv.generatedAt,
    });
    expect(evNoCache.strategies.map((s) => s.id)).toEqual(["none"]);
    expect(evNoCache.unknown).toEqual([]);

    // Row 12: cache is absent / profiles empty
    const emptyProf = load("kenari/hy4-flash");
    const evEmptyProf = evaluate(emptyProf.provider, emptyProf.reading, emptyProf.generatedAt, {
      workload: baseWorkload, chosen: {}, basis: "measured", through: null, at: emptyProf.generatedAt,
    });
    expect(evEmptyProf.strategies.map((s) => s.id)).toEqual(["none"]);
    expect(evEmptyProf.unknown).toContainEqual({ code: "no_cache_profile", field: "cache.profiles", text: null });

    // Row 13: profile_not_requestable
    const noRegime = cloneEntry("anthropic/claude-opus-5-5");
    noRegime.entry.cache!.regimes = [{ when: { api: "messages", cache_hint: "5m" }, value: "5m" }];
    const evNoReg = evaluate(noRegime.provider, noRegime.entry, gen, {
      workload: baseWorkload, chosen: baseChosen, basis: "measured", through: null, at: gen,
    });
    expect(evNoReg.strategies.find((s) => s.id === "cache:1h")!.unknown).toContainEqual({
      code: "profile_not_requestable", field: "1h", text: null,
    });
    expect(evNoReg.unpriced).toEqual(["cache:1h", "keepwarm:1h"]);

    // Row 14: lifetime absent on measured (`lifetime_unknown`) and documented (`no_documented_lifetime`)
    const noLife = cloneEntry("anthropic/claude-opus-5-5");
    delete noLife.entry.cache!.profiles!["5m"]!.rely_on_s;
    delete noLife.entry.cache!.profiles!["1h"]!.retention_s;
    const evNoLifeMeas = evaluate(noLife.provider, noLife.entry, gen, {
      workload: baseWorkload, chosen: baseChosen, basis: "measured", through: null, at: gen,
    });
    expect(evNoLifeMeas.strategies.find((s) => s.id === "cache:5m")!.unknown).toEqual([
      { code: "lifetime_unknown", field: "5m", text: null },
    ]);
    expect(evNoLifeMeas.strategies.find((s) => s.id === "cache:5m")!.lifetime).toBeNull();
    const evNoLifeDoc = evaluate(noLife.provider, noLife.entry, gen, {
      workload: baseWorkload, chosen: baseChosen, basis: "documented", through: null, at: gen,
    });
    expect(evNoLifeDoc.strategies.find((s) => s.id === "cache:1h")!.unknown).toEqual([
      { code: "no_documented_lifetime", field: "1h", text: null },
    ]);

    // Row 15: lifetime 0 + 0 < cache_write < input -> cache withheld (`cache_write_below_input`), keepwarm not_applicable, none wins
    const gemEnv = load("openrouter/google/gemini-4-carbon");
    const evZero = evaluate(gemEnv.provider, gemEnv.reading, gemEnv.generatedAt, {
      workload: baseWorkload, chosen: { batch: false }, basis: "measured", through: null, at: gemEnv.generatedAt,
    });
    const gemCache = evZero.strategies.find((s) => s.id === "cache:5m")!;
    const gemKw = evZero.strategies.find((s) => s.id === "keepwarm:5m")!;
    expect(gemCache.state).toBe("unknown");
    expect(gemCache.total).toBeNull();
    expect(gemCache.unknown).toEqual([{ code: "cache_write_below_input", field: "text.cache_write", text: "5m" }]);
    expect(gemCache.caveats.some((c) => c.code === "lifetime_zero")).toBe(true);
    expect(gemCache.caveats.some((c) => c.code === "write_below_input")).toBe(true);
    expect(gemKw.state).toBe("not_applicable");
    expect(gemKw.total).toBeNull();
    expect(evZero.best).toEqual(["none"]);

    // Row 15b: lifetime 0 with valid cache_write >= input -> cache known (all misses), never beats none
    const zeroValid = cloneEntry("anthropic/claude-opus-5-5");
    zeroValid.entry.cache!.profiles!["5m"]!.rely_on_s = 0;
    zeroValid.entry.cache!.profiles!["1h"]!.rely_on_s = 0;
    const evZeroValid = evaluate(zeroValid.provider, zeroValid.entry, gen, {
      workload: baseWorkload, chosen: baseChosen, basis: "measured", through: null, at: gen,
    });
    const zvCache = evZeroValid.strategies.find((s) => s.id === "cache:5m")!;
    expect(zvCache.state).toBe("known");
    expect(zvCache.counts).toEqual({ misses: 6, hits: 0, pings: 0 });
    expect(zvCache.caveats.some((c) => c.code === "lifetime_zero")).toBe(true);
    expect(evZeroValid.best).toEqual(["none"]);

    // Row 15c: lifetime 0 even with free cache_write (0) never beats none in best or map
    const zeroFree = cloneEntry("anthropic/claude-opus-5-5");
    zeroFree.entry.cache!.profiles!["5m"]!.rely_on_s = 0;
    zeroFree.entry.cache!.profiles!["1h"]!.rely_on_s = 0;
    zeroFree.entry.price!.text = [{ when: {}, value: { input: 4, output: 20, cache_read: 0.2, cache_write: { "5m": 0, "1h": 0 } } }];
    const evZeroFree = evaluate(zeroFree.provider, zeroFree.entry, gen, {
      workload: baseWorkload, chosen: {}, basis: "measured", through: null, at: gen,
    });
    expect(evZeroFree.best).toEqual(["none"]);
    expect(evZeroFree.map.every((span) => span.best.length === 1 && span.best[0] === "none")).toBe(true);

    // Row 15d: surcharge-style 0 < cache_write < input on gemini-2.5-flash-image pricing (0.083333 < 0.30) is withheld
    const imgModel = cloneEntry("openrouter/google/gemini-4-carbon");
    imgModel.entry.model = "google/gemini-2.5-flash-image";
    imgModel.entry.cache!.profiles!["5m"]!.rely_on_s = 300;
    imgModel.entry.price!.text = [{ when: {}, value: { input: 0.3, output: 2.5, cache_read: 0.03, cache_write: { "*": 0.083333 } } }];
    const evImg = evaluate(imgModel.provider, imgModel.entry, gen, {
      workload: baseWorkload, chosen: {}, basis: "measured", through: null, at: gen,
    });
    expect(evImg.best).toEqual(["none"]);
    expect(evImg.strategies.find((s) => s.id === "cache:5m")).toMatchObject({
      state: "unknown",
      total: null,
      unknown: [{ code: "cache_write_below_input", field: "text.cache_write", text: "5m" }],
    });
    expect(evImg.closed.profiles[0]).toMatchObject({ profile: "5m", turns_to_repay: null, pings_that_pay: null, gap_that_pays_s: null, reason: "cache_write_below_input" });

    // Row 16: 0 < lifetime < 40 -> cache known, keepwarm not_applicable (`keepwarm_interval_too_short`)
    const shortLife = cloneEntry("anthropic/claude-opus-5-5");
    shortLife.entry.cache!.profiles!["5m"]!.rely_on_s = 35;
    const evShort = evaluate(shortLife.provider, shortLife.entry, gen, {
      workload: { ...baseWorkload, gap_s: 30 }, chosen: baseChosen, basis: "measured", through: null, at: gen,
    });
    expect(evShort.strategies.find((s) => s.id === "cache:5m")!.state).toBe("known");
    expect(evShort.strategies.find((s) => s.id === "keepwarm:5m")!).toMatchObject({
      state: "not_applicable",
      total: null,
      parts: null,
      counts: null,
    });
    expect(evShort.strategies.find((s) => s.id === "keepwarm:5m")!.unknown[0]).toMatchObject({
      code: "keepwarm_interval_too_short",
      field: "5m",
    });
  });

  it("emits all 15 v3 CaveatCodes in their exact triggering scenarios", () => {
    const seen = new Set<CaveatCode>();
    const collect = (ev: ReturnType<typeof evaluate>) => {
      for (const c of ev.caveats) seen.add(c.code);
      for (const s of ev.strategies) for (const c of s.caveats) seen.add(c.code);
    };

    // lifetime_not_measured
    const conc = load("concentrate/gpt-6-sol");
    collect(evaluate(conc.provider, conc.reading, conc.generatedAt, {
      workload: baseWorkload, chosen: {}, basis: "measured", through: null, at: conc.generatedAt,
    }));
    // measured_below_documented, included_in_plan, price_conditions, assumes_refresh_on_read
    const sub = load("claude-subscription/claude-sonnet-5-5");
    collect(evaluate(sub.provider, sub.reading, sub.generatedAt, {
      workload: { ...baseWorkload, turns: 8, gap_s: 3600 },
      chosen: { service_tier: "standard", batch: false, billing_mode: "included" },
      basis: "measured", through: null, at: sub.generatedAt,
    }));
    // billing_mode_needed (D8: no default)
    collect(evaluate(sub.provider, sub.reading, sub.generatedAt, {
      workload: baseWorkload, chosen: { service_tier: "standard", batch: false },
      basis: "measured", through: null, at: sub.generatedAt,
    }));
    // implicit_cache + through_client
    const codex = load("openai-codex/gpt-6.2-sol");
    collect(evaluate(codex.provider, codex.reading, codex.generatedAt, {
      workload: baseWorkload, chosen: { service_tier: "standard", batch: false },
      basis: "measured", through: "pi", at: codex.generatedAt,
    }));
    // lifetime_zero + write_below_input
    const gem = load("openrouter/google/gemini-4-carbon");
    collect(evaluate(gem.provider, gem.reading, gem.generatedAt, {
      workload: baseWorkload, chosen: { batch: false }, basis: "measured", through: null, at: gem.generatedAt,
    }));
    // time_dependent_rates
    const wh = load("aimlapi/deepseek/deepseek-v4-flash");
    collect(evaluate(wh.provider, wh.reading, wh.generatedAt, {
      workload: baseWorkload, chosen: {}, basis: "measured", through: null, at: wh.generatedAt,
    }));
    // tier_crossed
    const sol = load("openai/gpt-6.2-sol");
    collect(evaluate(sol.provider, sol.reading, sol.generatedAt, {
      workload: { ...baseWorkload, prompt: 260000, growth: "append" }, chosen: baseChosen,
      basis: "measured", through: null, at: sol.generatedAt,
    }));
    // read_not_below_input, zero_price, nothing_to_cache
    const synth = cloneEntry("anthropic/claude-opus-5-5");
    synth.entry.price!.text = [{ when: {}, value: { input: 0, output: 0, cache_read: 0, cache_write: { "5m": 0, "1h": 0 } } }];
    collect(evaluate(synth.provider, synth.entry, synth.generatedAt, {
      workload: { ...baseWorkload, prompt: 0 }, chosen: {}, basis: "measured", through: null, at: synth.generatedAt,
    }));

    // Also verify assumes_refresh_on_read is absent when all hits occur within L of Turn 1!
    const opus = load("anthropic/claude-opus-5-5");
    const noRefresh = evaluate(opus.provider, opus.reading, opus.generatedAt, {
      workload: { prompt: 100000, fresh: 1000, output: 500, turns: 2, burst: 1, within_s: 60, gap_s: 120, growth: "fixed" },
      chosen: baseChosen, basis: "measured", through: null, at: opus.generatedAt,
    });
    expect(noRefresh.strategies.find((s) => s.id === "cache:5m")!.caveats.some((c) => c.code === "assumes_refresh_on_read")).toBe(false);
    const withRefresh = evaluate(opus.provider, opus.reading, opus.generatedAt, {
      workload: { prompt: 100000, fresh: 1000, output: 500, turns: 4, burst: 1, within_s: 60, gap_s: 120, growth: "fixed" },
      chosen: baseChosen, basis: "measured", through: null, at: opus.generatedAt,
    });
    expect(withRefresh.strategies.find((s) => s.id === "cache:5m")!.caveats.some((c) => c.code === "assumes_refresh_on_read")).toBe(true);

    const expected15: CaveatCode[] = [
      "lifetime_not_measured", "measured_below_documented", "lifetime_zero",
      "through_client", "assumes_refresh_on_read", "implicit_cache", "included_in_plan", "billing_mode_needed",
      "price_conditions", "time_dependent_rates", "tier_crossed", "write_below_input",
      "read_not_below_input", "zero_price", "nothing_to_cache",
    ];
    expect([...seen].sort()).toEqual([...expected15].sort());
  });

  it("holds invariants over 150 seeded random workloads across every frozen fixture entry", () => {
    let seed = 0x5eed1234;
    const nextInt = (max: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % (max + 1);
    };
    const usdRe = /^(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/;
    const allEnvs = [...envelopes.values()];
    for (let i = 0; i < 150; i++) {
      const item = allEnvs[i % allEnvs.length]!;
      const turns = 1 + nextInt(25);
      const burst = 1 + nextInt(turns - 1);
      const workload: Workload = {
        prompt: nextInt(400_000),
        fresh: nextInt(10_000),
        output: nextInt(5_000),
        turns,
        burst,
        within_s: nextInt(1_000),
        gap_s: nextInt(100_000),
        growth: nextInt(1) === 0 ? "fixed" : "append",
      };
      const fr = frame(item.reading);
      const chosen = resolveChosen(fr, {}).chosen;
      const basis: Basis = nextInt(1) === 0 ? "measured" : "documented";
      const through = fr.through.length > 0 && nextInt(2) === 0 ? fr.through[nextInt(fr.through.length - 1)]! : null;
      const ev = evaluate(item.provider, item.reading, item.generatedAt, {
        workload, chosen, basis, through, at: item.generatedAt,
      });

      const knownTotals: bigint[] = [];
      for (const s of ev.strategies) {
        const isKnown = s.state === "known";
        expect(s.total !== null).toBe(isKnown);
        expect(s.parts !== null).toBe(isKnown);
        expect(s.counts !== null).toBe(isKnown);
        expect(s.unknown.length === 0).toBe(isKnown);
        if (isKnown) {
          expect(s.total!).toMatch(usdRe);
          const p = s.parts!;
          const sum = parseUsd(p.input)! + parseUsd(p.cache_write)! + parseUsd(p.cache_read)! + parseUsd(p.output)! + parseUsd(p.pings)!;
          expect(usd(sum)).toBe(s.total);
          knownTotals.push(sum);
        } else {
          expect(ev.best).not.toContain(s.id);
        }
      }
      expect(ev.unpriced).toEqual(ev.strategies.filter((s) => s.state === "unknown").map((s) => s.id));
      if (knownTotals.length > 0) {
        const min = knownTotals.reduce((a, b) => (a < b ? a : b));
        for (const id of ev.best) {
          expect(parseUsd(ev.strategies.find((s) => s.id === id)!.total!)!).toBe(min);
        }
      } else {
        expect(ev.best).toEqual([]);
      }
    }
  });
});

describe("6. exactness (bigint decimal arithmetic vs rational fractions)", () => {
  it("matches exact rational sums on kenari/hy4-flash (0.07142857) and 18-decimal iteracompute price", () => {
    const kenari = load("kenari/hy4-flash");
    const evK = evaluate(kenari.provider, kenari.reading, kenari.generatedAt, {
      workload: { prompt: 123456, fresh: 7891, output: 4321, turns: 17, burst: 1, within_s: 60, gap_s: 60, growth: "fixed" },
      chosen: {}, basis: "measured", through: null, at: kenari.generatedAt,
    });
    const inK = ratMul([17n * 131347n, 1_000_000n], ratFromNumber(0.07142857));
    const outK = ratMul([17n * 4321n, 1_000_000n], ratFromNumber(0.28571429));
    expect(ratEq(parseExactRat(evK.strategies[0]!.total!), ratAdd(inK, outK))).toBe(true);

    // 18-decimal price: 0.037230769230769234
    const itera = load("iteracompute/deepseek/deepseek-v4-pro-0813");
    const iteraCard = itera.reading.price!.text![0]!.value!;
    const evI = evaluate(itera.provider, itera.reading, itera.generatedAt, {
      workload: { prompt: 333333, fresh: 11111, output: 7777, turns: 13, burst: 1, within_s: 60, gap_s: 60, growth: "fixed" },
      chosen: {}, basis: "measured", through: null, at: itera.generatedAt,
    });
    const inI = ratMul([13n * 344444n, 1_000_000n], ratFromNumber(iteraCard.input!));
    const outI = ratMul([13n * 7777n, 1_000_000n], ratFromNumber(iteraCard.output!));
    expect(ratEq(parseExactRat(evI.strategies[0]!.total!), ratAdd(inI, outI))).toBe(true);
    expect(evI.strategies[0]!.total).not.toMatch(/[eE]/);
  });

  it("handles 1e-18, rejects negative/non-finite/>18dp, and rounds shown() half to even", () => {
    expect(scaled(0)).toBe(0n);
    expect(scaled(-0)).toBe(0n);
    expect(scaled(1e-18)).toBe(1n);
    expect(scaled(1.25e-16)).toBe(125n);
    expect(scaled(0.037230769230769234)).toBe(37_230_769_230_769_234n);
    expect(scaled(1e-19)).toBeNull();
    expect(scaled(-0.01)).toBeNull();
    expect(scaled(Number.NaN)).toBeNull();
    expect(scaled(Number.POSITIVE_INFINITY)).toBeNull();
    expect(usd(1n)).toBe("0.000000000000000000000001");
    expect(subtractUsd("1.75", "6.28")).toBe("-4.53");

    expect(shown("0")).toBe("$0");
    expect(shown("0.000000999999")).toBe("< $0.000001");
    expect(shown("0.000001")).toBe("$0.000001000");
    expect(shown("0.03002")).toBe("$0.03002");
    expect(shown("1.84036")).toBe("$1.840");
    expect(shown("12.345")).toBe("$12.34"); // half to even (4 is even)
    expect(shown("12.355")).toBe("$12.36"); // half to even (5 is odd)
    expect(shown("12.3450001")).toBe("$12.35");
    expect(shown("9.9995")).toBe("$10.00");
    expect(shown("99.995")).toBe("$100.00");
    expect(shown("100")).toBe("$100.00");
    expect(shown("1234.565")).toBe("$1,234.56"); // half to even
    expect(shown("1234.575")).toBe("$1,234.58"); // half to even
    expect(shown("-4.53")).toBe("-$4.530");
    expect(fractionDecimal(13n, 8n)).toBe("1.625");
    // Must not round strictly upward onto next integer boundary `2`
    expect(Number(fractionDecimal(1_999_999_999n, 1_000_000_000n))).toBeLessThan(2);
    expect(Number(fractionDecimal(199_999_999n, 100_000_000n))).toBeLessThan(2);
    expect(fractionDecimal(20_000_000n - 1n, 10_000_000n)).toBe("1.9999999");
    expect(fractionDecimal(2n * 3_000_000_000n - 1n, 3_000_000_000n)).toMatch(/^1\.9+6$/);
  });
});

describe("7. algebraic properties and defensive validation", () => {
  it("is deterministic, monotonic in T, ties keepwarm with no pings to cache, and ignores within_s when B = 1", () => {
    const opus = load("anthropic/claude-opus-5-5");
    const chosen = { service_tier: "standard", batch: false, region: "global" };
    const scenario = {
      workload: { prompt: 150000, fresh: 2000, output: 1000, turns: 10, burst: 1, within_s: 60, gap_s: 200, growth: "fixed" as const },
      chosen, basis: "measured" as const, through: null, at: opus.generatedAt,
    };
    const a = evaluate(opus.provider, opus.reading, opus.generatedAt, scenario);
    const b = evaluate(opus.provider, opus.reading, opus.generatedAt, scenario);
    expect(a).toEqual(b);

    // keepwarm with 0 pings equals cache
    expect(a.strategies.find((s) => s.id === "keepwarm:5m")!.counts!.pings).toBe(0);
    expect(a.strategies.find((s) => s.id === "keepwarm:5m")!.total).toBe(a.strategies.find((s) => s.id === "cache:5m")!.total);

    // B = 1 ignores within_s
    const c = evaluate(opus.provider, opus.reading, opus.generatedAt, {
      ...scenario,
      workload: { ...scenario.workload, within_s: 604_800 },
    });
    expect(c).toEqual(a);

    // Larger T never lowers any strategy's total (both fixed and append)
    for (const growth of ["fixed", "append"] as const) {
      const prev = new Map<StrategyId, bigint>();
      for (const turns of [1, 2, 3, 5, 10, 20]) {
        const ev = evaluate(opus.provider, opus.reading, opus.generatedAt, {
          workload: { prompt: 100000, fresh: 2000, output: 1000, turns, burst: 1, within_s: 60, gap_s: 600, growth },
          chosen, basis: "measured", through: null, at: opus.generatedAt,
        });
        for (const s of ev.strategies) {
          if (s.state !== "known") continue;
          const val = parseUsd(s.total!)!;
          if (prev.has(s.id)) expect(val).toBeGreaterThanOrEqual(prev.get(s.id)!);
          prev.set(s.id, val);
        }
      }
    }
  });

  it("never throws on any fixture entry or malformed entry, and throws RangeError only on out-of-bounds Scenario", () => {
    const validScenario = {
      workload: { prompt: 1000, fresh: 100, output: 100, turns: 2, burst: 1, within_s: 60, gap_s: 60, growth: "fixed" as const },
      chosen: {}, basis: "measured" as const, through: null, at: "2026-12-07T18:23:21.933Z",
    };
    for (const item of envelopes.values()) {
      expect(() => evaluate(item.provider, item.reading, item.generatedAt, validScenario)).not.toThrow();
    }
    for (const junk of [null, undefined, 42, {}, { model: "b", price: null }]) {
      const ev = evaluate("a", junk as unknown as ReadingJSON, "2026-12-07T18:23:21.933Z", validScenario);
      expect(ev.unknown[0]?.code).toBe("unreadable_data");
    }
    const item = load("anthropic/claude-opus-5-5");
    expect(() => evaluate(item.provider, item.reading, item.generatedAt, {
      ...validScenario,
      workload: { ...validScenario.workload, turns: 0 },
    })).toThrow(RangeError);
    expect(() => evaluate(item.provider, item.reading, item.generatedAt, {
      ...validScenario,
      workload: { ...validScenario.workload, burst: 3 },
    })).toThrow(RangeError);
    expect(() => evaluate(item.provider, item.reading, item.generatedAt, {
      ...validScenario,
      workload: { ...validScenario.workload, gap_s: 604_801 },
    })).toThrow(RangeError);
    expect(() => evaluate(item.provider, item.reading, item.generatedAt, {
      ...validScenario,
      at: "not-an-instant",
    })).toThrow(RangeError);
  });

  it("reports unused chosen values via resolveChosen when comparing entries with different tables", () => {
    const opus = frame(load("anthropic/claude-opus-5-5").reading);
    const conc = frame(load("concentrate/gpt-6-sol").reading);
    expect(resolveChosen(opus, { service_tier: "fast", region: "us" })).toEqual({
      chosen: { service_tier: "fast", batch: false, region: "us" },
      unused: [],
    });
    expect(resolveChosen(conc, { service_tier: "fast", region: "us" })).toEqual({
      chosen: {},
      unused: ["service_tier", "region"],
    });
    const sub = frame(load("claude-subscription/claude-sonnet-5-5").reading);
    // D8: billing_mode has NO default (`initial: null`)
    expect(sub.choices.find((c) => c.key === "billing_mode")).toEqual({
      key: "billing_mode",
      values: ["included", "usage_credits"],
      initial: null,
    });
    expect(resolveChosen(sub, {}).chosen.billing_mode).toBeUndefined();
  });
});
