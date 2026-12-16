import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { evaluate, frame, resolveChosen } from "../src/core/calc.ts";
import { Facts, Meta, One, ProviderReadings } from "../src/core/v3/contract.ts";
import * as pricing from "../src/core/v3/pricing.ts";
import { evaluateReading } from "../src/core/v3/readings.ts";
import * as rules from "../src/core/v3/rules.ts";
import { expandCache, FACT_KEYS, REQUEST_OPTIONS, match, normalizeFacts, price, select, structuralKey, writePrice } from "../src/core/v3/select.ts";
import { ROOT } from "./helpers.ts";

function zodNormalizeFacts(input: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const key of Object.keys(Facts.shape) as (keyof typeof Facts.shape)[]) {
    if (input[key] == null) continue;
    const parsed = Facts.shape[key].safeParse(input[key]);
    if (parsed.success) clean[key] = parsed.data;
  }
  return clean;
}

describe("1. pure selector & cache shorthands (src/core/v3/select.ts)", () => {
  it("re-exports the exact same function references from rules.ts and pricing.ts", () => {
    expect(rules.match).toBe(match);
    expect(rules.select).toBe(select);
    expect(rules.price).toBe(price);
    expect(rules.normalizeFacts).toBe(normalizeFacts);
    expect(rules.structuralKey).toBe(structuralKey);
    expect(pricing.writePrice).toBe(writePrice);
  });

  it("keeps FACT_KEYS equal to Object.keys(Facts.shape) and REQUEST_OPTIONS equal to the schema enum", () => {
    expect([...FACT_KEYS]).toEqual(Object.keys(Facts.shape));
    expect([...REQUEST_OPTIONS]).toEqual(Facts.shape.request_option.unwrap().options);
  });

  it("agrees with zod safeParse in normalizeFacts across edge cases", () => {
    const samples: Record<string, unknown>[] = [
      {
        api: null, billing_mode: 123, batch: false, input_tokens: 0, cache_hint: "none", region: {},
        service_tier: "Standard", request_option: "unsupported", at: "2026-12-05T14:00:00+02:00", extra: true,
      },
      { at: "2026-12-05T12:00:00Z", input_tokens: 0, batch: false },
      { at: "2026-12-05T12:00:00.123456789Z", input_tokens: Number.MAX_SAFE_INTEGER, batch: true },
      { at: "2026-12-05T12:00Z", input_tokens: Number.MAX_SAFE_INTEGER + 1, batch: "true" },
      { at: "2026-12-05t12:00:00Z", input_tokens: -1, service_tier: "" },
      { at: "2026-12-05T12:00:00z", input_tokens: 0.5, api: "" },
      { at: "2026-12-05T24:00:00Z", input_tokens: Number.NaN, region: "" },
      { at: "2026-12-05T23:59:60Z", input_tokens: Number.POSITIVE_INFINITY, cache_hint: "" },
      { at: "2027-02-29T00:00:00Z", billing_mode: "" },
      { at: "2024-02-29T00:00:00Z", billing_mode: "included" },
      { at: "2000-02-29T00:00:00Z", request_option: "cache:explicit" },
      { at: "1900-02-29T00:00:00Z", request_option: "cache:implicit" },
      { at: "0000-02-29T00:00:00Z", request_option: "caching:auto" },
      { at: "2026-04-31T00:00:00Z", request_option: "caching:other" },
      { at: "2026-12-05T12:00:00.Z", request_option: "body.foo" },
      { at: "2026-13-01T00:00:00Z", input_tokens: -0 },
      { at: "2026-00-01T00:00:00Z" },
      { at: "2026-01-00T00:00:00Z" },
      { at: "9999-12-31T23:59:59.999999Z" },
      { at: "2026-12-05T12:00:00Z\n" },
    ];
    for (const sample of samples) {
      expect(normalizeFacts(sample), JSON.stringify(sample)).toEqual(zodNormalizeFacts(sample));
    }
  });

  it("does not read inherited prototype keys in writePrice", () => {
    expect(writePrice({ cache_write: {} }, "toString")).toBeNull();
    expect(writePrice({ cache_write: { "*": 2 } }, "toString")).toBe(2);
    expect(writePrice({ cache_write: { "5m": null, "*": 2 } }, "5m")).toBeNull();
    expect(writePrice({ cache_write: { "5m": 5, "*": 2 } }, "5m")).toBe(5);
    expect(writePrice(null, "5m")).toBeNull();
    expect(writePrice({ cache_write: { "*": 2 } }, null)).toBeNull();
  });

  it("expands all five v3 cache shorthands and keeps explicit retention.default: null distinct from omitted default", () => {
    expect(expandCache(undefined)).toEqual({
      support: "unknown", short_profile: null, long_profile: null, profiles: {}, regimes: [],
      retention_support: "unknown", retention_default: null, retention_options: [],
    });
    expect(expandCache({ support: "no" })).toEqual({
      support: "no", short_profile: "short", long_profile: "long",
      profiles: { short: { rely_on_s: 0, retention_s: 0 }, long: { rely_on_s: 0, retention_s: 0 } },
      regimes: [], retention_support: "unsupported", retention_default: null, retention_options: [],
    });
    expect(expandCache({ support: "yes" })).toEqual({
      support: "yes", short_profile: "implicit", long_profile: null,
      profiles: { implicit: {} }, regimes: [{ when: {}, value: "implicit" }],
      retention_support: "unknown", retention_default: null, retention_options: [],
    });
    const opt = { profile: "5m", settings: [] };
    expect(expandCache({ support: "yes", short_profile: "5m", profiles: { "5m": { rely_on_s: 300 } }, retention: { options: [opt] } })).toMatchObject({
      regimes: [{ when: {}, value: "5m" }], retention_support: "supported", retention_default: "5m",
    });
    expect(expandCache({ support: "yes", short_profile: "5m", profiles: { "5m": { rely_on_s: 300 } }, retention: { default: null, options: [opt] } })).toMatchObject({
      regimes: [{ when: {}, value: "5m" }], retention_support: "supported", retention_default: null,
    });
  });
});

describe("2. one evaluator across every entry of the built publication", () => {
  const published = join(ROOT, "data/published");
  const meta = Meta.parse(JSON.parse(readFileSync(join(published, "v3/meta.json"), "utf8")));
  const generatedAt = meta.generated_at;
  const providerSchema = One(ProviderReadings);

  it("matches evaluateReading on card, write price, profile, lifetime and billing for every entry", () => {
    const providerFiles = readdirSync(join(published, "v3/readings")).sort();
    const tokenGrid = [1000, 100001, 200001, 272001];
    let checkedEntries = 0;
    let checkedStrategies = 0;

    for (const file of providerFiles) {
      const parsed = providerSchema.parse(JSON.parse(readFileSync(join(published, "v3/readings", file), "utf8")));
      const provider = parsed.data.provider;
      for (const reading of parsed.data.readings) {
        if (reading.listing_only) continue;
        checkedEntries += 1;
        const fr = frame(reading);
        const chosen = resolveChosen(fr, {}).chosen;
        const cache = expandCache(reading.cache);
        const entryTokens = (reading.price?.text ?? []).some((r) => r.when.context_tokens_gt !== undefined)
          ? tokenGrid
          : [50000];
        for (const n of entryTokens) {
          const ev = evaluate(provider, reading, generatedAt, {
            workload: { prompt: n - 500, fresh: 500, output: 100, turns: 2, burst: 1, within_s: 60, gap_s: 10, growth: "fixed" },
            chosen,
            basis: "measured",
            through: null,
            at: generatedAt,
          });
          const noneRes = ev.strategies.find((s) => s.id === "none")!;
          const baseRef = evaluateReading(reading, { ...noneRes.facts, input_tokens: n }, generatedAt);
          expect(ev.billing, `${provider}/${reading.model} billing`).toBe(baseRef.billing);
          if (noneRes.state === "known") {
            const card = noneRes.cards[0]!;
            expect(card.input, `${provider}/${reading.model} none input @${n}`).toBe(baseRef.price[0]);
            expect(card.output, `${provider}/${reading.model} none output @${n}`).toBe(baseRef.price[1]);
          }
          for (const s of ev.strategies) {
            if (!s.id.startsWith("cache:") || s.state !== "known") continue;
            checkedStrategies += 1;
            const ref = evaluateReading(reading, { ...s.facts, input_tokens: n }, generatedAt, null);
            expect(select(cache.regimes, s.facts)).toBe(s.profile);
            expect(s.lifetime?.seconds, `${provider}/${reading.model} ${s.id} rely_on_s`).toBe(ref.rely_on_s);
            const card = s.cards[0]!;
            expect(card.input, `${provider}/${reading.model} ${s.id} input`).toBe(ref.price[0]);
            expect(card.output, `${provider}/${reading.model} ${s.id} output`).toBe(ref.price[1]);
            expect(card.cache_read, `${provider}/${reading.model} ${s.id} read`).toBe(ref.price[2]);
            expect(card.cache_write, `${provider}/${reading.model} ${s.id} write`).toBe(ref.price[3]);
          }
        }
        for (const client of fr.through) {
          const ev = evaluate(provider, reading, generatedAt, {
            workload: { prompt: 10000, fresh: 500, output: 100, turns: 2, burst: 1, within_s: 60, gap_s: 10, growth: "fixed" },
            chosen,
            basis: "measured",
            through: client,
            at: generatedAt,
          });
          for (const s of ev.strategies) {
            if (!s.id.startsWith("cache:") || s.state !== "known") continue;
            const ref = evaluateReading(reading, { ...s.facts, input_tokens: 10500 }, generatedAt, client);
            expect(s.lifetime?.seconds, `${provider}/${reading.model} ${s.id} through=${client}`).toBe(ref.rely_on_s);
          }
        }
      }
    }
    expect(checkedEntries).toBe(meta.counts.entries);
    expect(checkedStrategies).toBeGreaterThan(400);
  });

  it("agrees with evaluateReading on a client's own through lifetime where a profile has one", () => {
    const parsed = providerSchema.parse(JSON.parse(readFileSync(join(published, "v3/readings/anthropic.json"), "utf8")));
    const reading = structuredClone(parsed.data.readings.find((row) => !row.listing_only && row.model === "claude-opus-5-5")!);
    for (const profile of Object.values(reading.cache?.profiles ?? {})) {
      if (profile.rely_on_s !== undefined && profile.rely_on_s > 0) {
        profile.through = { "lab-client": { rely_on_s: Math.floor(profile.rely_on_s / 2) } };
      }
    }
    const fr = frame(reading);
    expect(fr.through).toEqual(["lab-client"]);
    const ev = evaluate("anthropic", reading, generatedAt, {
      workload: { prompt: 10000, fresh: 500, output: 100, turns: 2, burst: 1, within_s: 60, gap_s: 10, growth: "fixed" },
      chosen: resolveChosen(fr, {}).chosen,
      basis: "measured",
      through: "lab-client",
      at: generatedAt,
    });
    let checked = 0;
    for (const s of ev.strategies) {
      if (!s.id.startsWith("cache:") || s.state !== "known") continue;
      const ref = evaluateReading(reading, { ...s.facts, input_tokens: 10500 }, generatedAt, "lab-client");
      const profile = reading.cache!.profiles![s.profile!]!;
      expect(ref.rely_on_s, s.id).toBe(profile.through!["lab-client"]!.rely_on_s);
      expect(s.lifetime?.seconds, s.id).toBe(ref.rely_on_s);
      expect(s.lifetime?.through, s.id).toBe("lab-client");
      checked += 1;
    }
    expect(checked).toBeGreaterThan(0);
  });
});
