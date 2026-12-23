// Unit and published-snapshot tests for the additive v3 small API variant:
// 1. Sparse `defaults` on /api/v3/entries (and absent on /api/v3/readings/{provider})
// 2. Additive `control_only: true` on single-cold-control measured profiles (12/157) + inconclusive UI wording
// 3. Additive `hits_inside` / `checks_inside` on positive measured profiles (117 total, 112 with outside checks) + UI display
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { bundleData } from "../scripts/lib/bundle-files.ts";
import { cacheResult } from "../src/core/cache.ts";
import { isControlOnlyPool, poolValue } from "../src/core/pooled.ts";
import { usedBySection } from "../src/core/render/used-by.ts";
import { allAgesDetail, CONTROL_ONLY_WORDS, measuredInsideSummary } from "../src/core/safe-view.ts";
import { emptySafeValues } from "../src/core/safe.ts";
import { readingDirectory } from "../src/core/v3/api.ts";
import { cacheOf } from "../src/core/v3/cache.ts";
import { EntrySummary, One, ProviderReadings, Snapshot, type ReadingJSON } from "../src/core/v3/contract.ts";
import { summarizeEntry } from "../src/core/v3/entries.ts";
import type { InternalEntryJSON, InternalReadingJSON } from "../src/core/v3/internal-contract.ts";
import { projectReading } from "../src/core/v3/projection.ts";
import { V3_PATHS } from "../src/core/v3/routes.ts";
import { siteWorker } from "../worker/app.ts";
import { countedEvaluation, NO_CACHE, ROOT } from "./helpers.ts";

const GENERATED_AT = "2026-12-22T00:00:00.000Z";

function makeEntry(overrides: Partial<InternalEntryJSON> = {}): InternalEntryJSON {
  return {
    provider: "acme",
    model: "m1",
    name: "M1",
    canonical_id: null,
    type: "chat",
    family: null,
    release_date: null,
    access: "api",
    limits: { context: 200_000, input_cap: null, input_window: 200_000, max_output: 16_000 },
    limit_notes: {
      input_window: { source: "models.dev", date: "2026-12-01", at_least: false, reason: null },
      max_output: { source: "models.dev", date: "2026-12-01", at_least: false, reason: null },
    },
    modalities: { input: ["text"], output: ["text"] },
    effort_levels: null,
    recommended_api: "messages",
    apis: {
      messages: {
        effort_default: null,
        effort_updates: null,
        effort_levels: null,
        cache: {
          implicit: { supported: null, min_tokens: null, max_breakpoints: null, targets: null },
          explicit: { supported: null, min_tokens: null, max_breakpoints: null, targets: null },
        },
      },
    },
    controls: {
      "cache.retention": { support: "unknown", default: [], options: null },
      service_tier: { support: "unknown", default: [], options: null },
    },
    pricing: {
      rates: {
        text: [{ when: {}, value: { input: 4, output: 20, cache_read: 0.2, cache_write: { "5m": 5, "1h": 8 } } }],
        other: [],
        withheld: [],
      },
      billing: [{ when: {}, value: "per_use" }],
      reference: null,
      stamp: { source: "models.dev", date: "2026-12-01" },
      conditions: [],
      promotional: false,
    },
    cache: {
      support: "yes",
      short_profile: "5m",
      long_profile: "1h",
      profiles: {
        "5m": {
          retention_s: 300, rely_on_s: 300, evaluation_count: 0,
          stamp: { source: "provider-docs", date: "2026-12-01" },
          documented: { documented: 300, status: null },
          measured_with: [], through: {}, checks: [], hit_rate_inside: null,
        },
        "1h": {
          retention_s: 3600, rely_on_s: 3600, evaluation_count: 0,
          stamp: { source: "provider-docs", date: "2026-12-01" },
          documented: { documented: 3600, status: null },
          measured_with: [], through: {}, checks: [], hit_rate_inside: null,
        },
      },
      regimes: [{ when: { cache_hint: "1h" }, value: "1h" }, { when: {}, value: "5m" }],
    },
    source_conflicts: [],
    client_drift: [],
    description: null,
    status: null,
    origin: "upstream",
    verified: null,
    changed: { "models.dev": "2026-12-01", "providers.dev": null, "pi.dev": null },
    evaluation_count: 0,
    ...overrides,
  };
}

function makeInternalReading(profile: InternalReadingJSON["cache"]["profiles"][string]): InternalReadingJSON {
  const base = makeEntry();
  return {
    ...base,
    entry: true,
    offers: [{
      id: "m1", entry: { provider: "acme", model: "m1" }, name: "M1", owner: null, canonical: null, released: null,
      context_window: null, max_input: null, max_output: null, aliases: [], variants: [], input_modalities: null,
      output_modalities: null, reasoning: null, web_search: null, plans: [], hidden: false, removed_on: null,
      position: 0, limit_stamps: { input_window: { source: null, date: null }, max_output: { source: null, date: null } },
      listed_by: ["listed"],
    }],
    pi: [],
    comparison: { input_window: { documented: null, status: null }, max_output: { documented: null, status: "unavailable" } },
    cache: {
      support: "yes",
      short_profile: "5m",
      long_profile: null,
      profiles: { "5m": profile },
      regimes: [{ when: {}, value: "5m" }],
    },
  };
}

describe("additive defaults in /api/v3/entries", () => {
  it("computes sparse defaults with quote semantics, retaining explicit nulls/zero and blocking wildcard write fallback on explicit null", () => {
    // Explicit null on "5m" blocks wildcard "*" fallback while "1h" still resolves through "*".
    const entry = makeEntry({
      pricing: {
        rates: {
          text: [
            { when: { batch: true }, value: { input: 2, output: 10, cache_read: 0.1, cache_write: { "5m": 2.5, "1h": 4 } } },
            { when: {}, value: { input: 4, output: 20, cache_read: null, cache_write: { "5m": null, "*": 6 } } },
          ],
          other: [],
          withheld: [],
        },
        billing: [{ when: {}, value: "per_use" }],
        reference: null,
        stamp: { source: "models.dev", date: "2026-12-01" },
        conditions: [],
        promotional: false,
      },
      limits: { context: null, input_cap: null, input_window: null, max_output: null },
      limit_notes: {
        // input_window purposefully withheld -> explicit null; max_output unstated -> omitted.
        input_window: { source: "providers.dev", date: "2026-12-01", at_least: false, reason: "mode-dependent" },
        max_output: { source: null, date: null, at_least: false, reason: null },
      },
    });
    const summary = summarizeEntry(entry, GENERATED_AT);
    expect(summary.defaults).toEqual({
      input: 4,
      output: 20,
      cache_read: null,
      cache_write: { "5m": null, "1h": 6, "*": 6 },
      billing: "per_use",
      conditional: true,
      short_s: 300,
      long_s: 3600,
      input_window: null,
    });
    expect("max_output" in summary.defaults).toBe(false);
    // Existing /api/v3/entries fields remain intact.
    expect(summary.price).toEqual({ input: 4, output: 20, basis: "per_use", conditional: true });
    expect(summary.limits).toEqual({ context: null, input_cap: null, input_window: null, max_output: null });
  });

  it("omits the text meter group when text rates are absent, retains 0 lifetimes for cache support: no, and applies subscription / alibaba defaults", () => {
    const noText = summarizeEntry(makeEntry({
      pricing: {
        rates: { text: [], other: [], withheld: [] },
        billing: [{ when: {}, value: "included" }],
        reference: null,
        stamp: { source: null, date: null },
        conditions: [],
        promotional: false,
      },
      cache: { support: "no", short_profile: "short", long_profile: "long", profiles: {}, regimes: [] },
    }), GENERATED_AT);
    expect(noText.defaults).toEqual({
      billing: "included",
      short_s: 0,
      long_s: 0,
      input_window: 200_000,
      max_output: 16_000,
    });
    expect("input" in noText.defaults).toBe(false);
    expect("conditional" in noText.defaults).toBe(false);

    // Alibaba uses implicit caching request_option by default.
    const alibaba = summarizeEntry(makeEntry({
      provider: "alibaba",
      pricing: {
        rates: {
          text: [
            { when: { request_option: "cache:implicit" }, value: { input: 1, output: 3, cache_read: 0.1, cache_write: { implicit: 0 } } },
            { when: { request_option: "cache:explicit" }, value: { input: 1, output: 3, cache_read: 0.1, cache_write: { "5m": 1.25 } } },
          ],
          other: [],
          withheld: [],
        },
        billing: [{ when: {}, value: "per_use" }],
        reference: null,
        stamp: { source: "models.dev", date: "2026-12-01" },
        conditions: [],
        promotional: false,
      },
    }), GENERATED_AT);
    expect(alibaba.defaults).toMatchObject({
      input: 1,
      output: 3,
      cache_read: 0.1,
      cache_write: { implicit: 0, "5m": null },
      billing: "per_use",
      conditional: true,
    });
  });
});

describe("control_only and hits_inside / checks_inside projection & UI", () => {
  it("projects control_only: true on cold-control-only pools, omits inside counts at 0, and halts on incoherent inputs", () => {
    expect(isControlOnlyPool({ safe_s: 0, hits: 0, checks: 1, ages: [{ age_s: 0, hits: 0, checks: 1 }] })).toBe(true);
    expect(isControlOnlyPool({ safe_s: 0, hits: 0, checks: 4, ages: [{ age_s: 0, hits: 0, checks: 1 }, { age_s: 150, hits: 0, checks: 3 }] })).toBe(false);
    expect(isControlOnlyPool({ safe_s: 300, hits: 7, checks: 7, ages: [{ age_s: 0, hits: 1, checks: 1 }, { age_s: 300, hits: 6, checks: 6 }] })).toBe(false);

    const coldReading = projectReading(makeInternalReading({
      retention_s: null, rely_on_s: 0, evaluation_count: 1,
      stamp: { source: "measured", date: "2026-12-20" },
      documented: { documented: null, status: null },
      measured_with: [{ client: "direct", label: "Direct", kind: "direct" }],
      through: {},
      checks: [{ client: "direct", label: "Direct", kind: "direct", date: "2026-12-20", seconds: 0, counts: true, checks: 1, hits: 0, first_miss_s: 0, asked: null }],
      hit_rate_inside: null,
      hits_inside: null,
      checks_inside: null,
      control_only: true,
    }));
    const coldProfile = coldReading.cache!.profiles!["5m"]!;
    expect(coldProfile).toEqual({
      rely_on_s: 0,
      source: "measured",
      date: "2026-12-20",
      control_only: true,
      hits: 0,
      checks: 1,
    });
    expect("hit_rate_inside" in coldProfile).toBe(false);
    expect("hits_inside" in coldProfile).toBe(false);
    expect("checks_inside" in coldProfile).toBe(false);
    expect("defaults" in coldReading).toBe(false);

    // Halt if control_only is set on a positive lifetime or with an inside rate.
    expect(() => projectReading(makeInternalReading({
      retention_s: 300, rely_on_s: 300, evaluation_count: 1,
      stamp: { source: "measured", date: "2026-12-20" },
      documented: { documented: 300, status: null },
      measured_with: [], through: {}, checks: [],
      hit_rate_inside: 1, hits_inside: 7, checks_inside: 7, control_only: true,
    }))).toThrow(/control_only requires rely_on_s === 0/);

    // Halt if hits_inside/checks_inside is emitted at rely_on_s === 0.
    expect(() => projectReading(makeInternalReading({
      retention_s: null, rely_on_s: 0, evaluation_count: 1,
      stamp: { source: "measured", date: "2026-12-20" },
      documented: { documented: null, status: null },
      measured_with: [], through: {}, checks: [],
      hit_rate_inside: null, hits_inside: 0, checks_inside: 1,
    }))).toThrow(/hits_inside\/checks_inside requires positive rely_on_s/);

    // Suppress paired inside counts if hit_rate_inside is absent (so rate and counts never describe different pools).
    const suppressed = projectReading(makeInternalReading({
      retention_s: 300, rely_on_s: 300, evaluation_count: 1,
      stamp: { source: "measured", date: "2026-12-20" },
      documented: { documented: 300, status: null },
      measured_with: [], through: {},
      checks: [{ client: "direct", label: "Direct", kind: "direct", date: "2026-12-20", seconds: 300, counts: true, checks: 13, hits: 7, first_miss_s: 450, asked: null }],
      hit_rate_inside: null, hits_inside: 7, checks_inside: 7,
    }));
    expect(suppressed.cache!.profiles!["5m"]!.hits_inside).toBeUndefined();
    expect(suppressed.cache!.profiles!["5m"]!.checks_inside).toBeUndefined();
  });

  it("computes hits_inside/checks_inside from the binding pool (and through client ceilings) rather than documented duration", () => {
    // Documented lifetime is 3600s, measured binding pool holds 300s (7/7 inside, 7/13 across all ages).
    const direct = countedEvaluation({
      id: "run/direct", route: "lab", route_label: "Lab", client: "direct", client_label: "Direct",
      date: "2026-12-20", request_settings: {}, retention_profile: "short", parameter: null, value: null,
      asked_by: null, late_excluded: 0, note: null, source: "https://example.com/window.json",
      results: [
        cacheResult("control", 0, 1, 1),
        cacheResult("timed", 150, 3, 3),
        cacheResult("timed", 300, 3, 3),
        cacheResult("timed", 450, 0, 3),
        cacheResult("timed", 600, 0, 3),
      ],
      client_kind: "direct",
      tools: { probe: null, client: null, pi: null, pi_extension: null, pi_provimux: null, provimux: null, cliproxyapi: null, transport: null, cache_warming: null },
    });
    const degraded = countedEvaluation({
      id: "run/proxy", route: "lab", route_label: "Lab", client: "proxy", client_label: "Proxy",
      date: "2026-12-20", request_settings: {}, retention_profile: "short", parameter: null, value: null,
      asked_by: null, late_excluded: 0, note: null, source: "https://example.com/window.json",
      results: [
        cacheResult("control", 0, 1, 1),
        cacheResult("timed", 150, 3, 3),
        cacheResult("timed", 300, 0, 12),
        cacheResult("timed", 450, 0, 3),
        cacheResult("timed", 600, 0, 3),
      ],
      client_kind: "proxy",
      tools: { probe: null, client: null, pi: null, pi_extension: null, pi_provimux: null, provimux: null, cliproxyapi: null, transport: null, cache_warming: null },
    });
    const bigDirect = { ...direct, results: [cacheResult("control", 0, 1, 1), cacheResult("timed", 150, 3, 3), cacheResult("timed", 300, 60, 60), cacheResult("timed", 450, 0, 3), cacheResult("timed", 600, 0, 3)] };
    const extStub = {
      access: "subscription" as const,
      request_controls: { items: [] },
      safe: {
        ...emptySafeValues(),
        cache_short: { ...emptySafeValues().cache_short, value: 300, source: "measured" as const, date: "2026-12-20" },
      },
      cache: {
        ...NO_CACHE,
        documented: { ...NO_CACHE.documented, support: "supported" as const },
        evaluations: [bigDirect, degraded],
        lifetime: { ...NO_CACHE.lifetime, short: { ...NO_CACHE.lifetime.short, documented_s: 3600 } },
      },
    };
    const { cache } = cacheOf("acme", "m1", extStub as never, [], GENERATED_AT);
    const projected = projectReading(makeInternalReading(cache.profiles.implicit!));
    const profile = projected.cache!.profiles!["5m"]!;
    // Pooled: control 2/2, 150s 6/6, 300s 60/72 -> 68/80 = 85% >= 80% -> safe_s = 300; all ages = 68/92.
    expect(profile.rely_on_s).toBe(300);
    expect(profile.hits_inside).toBe(68);
    expect(profile.checks_inside).toBe(80);
    expect(profile.hit_rate_inside).toBe(0.85);
    expect(profile.hits).toBe(68);
    expect(profile.checks).toBe(92);
    // Degraded proxy arm holds 150s on its own: 4/4 inside 150s, 4/22 across all ages.
    expect(profile.through?.proxy).toEqual({
      rely_on_s: 150,
      hits: 4,
      checks: 22,
      hits_inside: 4,
      checks_inside: 4,
    });
    expect(poolValue([{ age_s: 0, hits: 1, checks: 1 }, { age_s: 150, hits: 3, checks: 3 }], 3600)).toMatchObject({
      safe_s: 150, hits_within: 4, checks_within: 4,
    });
  });

  it("formats inside counts alongside rate and all-ages separately, and renders both in Used by", () => {
    expect(measuredInsideSummary(300, 7, 7)).toBe("7/7 through 300s, 100%");
    expect(measuredInsideSummary(300, 9, 10)).toBe("9/10 through 300s, 90%");
    expect(measuredInsideSummary(0, 0, 1)).toBeNull();
    expect(allAgesDetail(7, 13, 7)).toBe("7/13 across all ages");
    expect(allAgesDetail(7, 7, 7)).toBeNull();

    const today = { date: new Date("2026-12-22T00:00:00Z"), stale_after_days: 90 };
    const safe = emptySafeValues();
    safe.cache_short = { ...safe.cache_short, value: 300, source: "measured", date: "2026-11-17" };
    const reading: ReadingJSON = {
      model: "claude-opus-5-5",
      name: "Claude Opus 5.5",
      cache: {
        support: "yes",
        short_profile: "5m",
        profiles: {
          "5m": { rely_on_s: 300, retention_s: 300, source: "measured", date: "2026-11-17", hit_rate_inside: 1, hits_inside: 7, checks_inside: 7, hits: 7, checks: 13 },
        },
      },
    };
    const html = usedBySection({ safe }, "anthropic", { reading, pi: [] }, today);
    expect(html).toContain("7/7 through 300s, 100%");
    expect(html).toContain('<div class="hint muted">7/13 across all ages</div>');

    const coldSafe = emptySafeValues();
    coldSafe.cache_short = { ...coldSafe.cache_short, value: 0, source: "measured", date: "2026-12-20" };
    const coldReading: ReadingJSON = {
      model: "swe-2",
      name: "SWE 2",
      cache: {
        support: "yes",
        short_profile: "implicit",
        profiles: {
          implicit: { rely_on_s: 0, source: "measured", date: "2026-12-20", control_only: true, hits: 0, checks: 1 },
        },
      },
    };
    const coldHtml = usedBySection({ safe: coldSafe }, "devin", { reading: coldReading, pi: [] }, today);
    expect(coldHtml).toContain(CONTROL_ONLY_WORDS);
    expect(coldHtml).not.toContain("No safe lifetime");
  });
});

const published = join(ROOT, "data/published");
describe.skipIf(!existsSync(join(published, "v3/index.json")))("published v3 small API snapshot", () => {
  const read = <T>(file: string): T => JSON.parse(readFileSync(join(published, file), "utf8")) as T;
  const index = z.strictObject({ meta: Snapshot, entries: z.array(EntrySummary) }).parse(read("v3/index.json"));

  it("serves additive defaults on /api/v3/entries (Opus 5.5 exact match) while keeping readings untouched", async () => {
    const bundle = bundleData(published);
    const directory = readingDirectory(readFileSync(join(published, "v3/meta.json"), "utf8"), readFileSync(join(published, "v3/index.json"), "utf8"));
    const worker = siteWorker(() => bundle, directory);
    const response = await worker.fetch(
      new Request(`https://providers.dev${V3_PATHS.entries}?provider=anthropic&q=claude-opus-5-5`),
      { ASSETS: { async fetch() { return new Response(null, { status: 404 }); } } },
    );
    expect(response.status).toBe(200);
    const body = await response.json() as { meta: Record<string, unknown>; data: z.infer<typeof EntrySummary>[] };
    expect("revision" in body.meta).toBe(false);
    const opus = body.data.find((row) => row.model === "claude-opus-5-5")!;
    expect(opus.defaults).toEqual({
      input: 4,
      output: 20,
      cache_read: 0.2,
      cache_write: { "5m": 5, "1h": 8 },
      billing: "per_use",
      conditional: true,
      short_s: 300,
      long_s: 3600,
      input_window: 1_000_000,
      max_output: 128_000,
    });
    expect(opus.price).toEqual({ input: 4, output: 20, basis: "per_use", conditional: true });
    expect(opus.limits.input_window).toBe(1_000_000);
    expect(index.entries.every((row) => row.defaults !== undefined)).toBe(true);
  });

  it("keeps control_only and hits_inside consistent across all published readings, and gives Opus 5.5 5m 7/7 inside of 7/13", () => {
    const files = readdirSync(join(published, "v3/readings")).sort();
    let controlOnly = 0;
    let positiveWithInside = 0;
    let outsideDiffers = 0;
    let opus5m: unknown = null;
    for (const file of files) {
      const shard = One(ProviderReadings).parse(read(`v3/readings/${file}`)).data;
      for (const reading of shard.readings) {
        expect("defaults" in reading, `${shard.provider}/${reading.model}`).toBe(false);
        for (const [id, profile] of Object.entries(reading.cache?.profiles ?? {})) {
          if (profile.control_only === true) {
            controlOnly += 1;
            expect(profile.rely_on_s).toBe(0);
            expect(profile.hits).toBe(0);
            expect(profile.checks).toBeGreaterThan(0);
            expect(profile.hit_rate_inside).toBeUndefined();
            expect(profile.hits_inside).toBeUndefined();
            expect(profile.checks_inside).toBeUndefined();
          }
          if (profile.rely_on_s === 0) {
            expect(profile.hits_inside).toBeUndefined();
            expect(profile.checks_inside).toBeUndefined();
          }
          if (profile.hits_inside !== undefined || profile.checks_inside !== undefined) {
            positiveWithInside += 1;
            expect(profile.rely_on_s).toBeGreaterThan(0);
            expect(profile.hit_rate_inside).toBeDefined();
            expect(profile.hits_inside!).toBeLessThanOrEqual(profile.checks_inside!);
            if (profile.checks_inside !== profile.checks) outsideDiffers += 1;
          }
          if (shard.provider === "anthropic" && reading.model === "claude-opus-5-5" && id === "5m") {
            opus5m = profile;
          }
        }
      }
    }
    expect(controlOnly).toBeGreaterThan(0);
    expect(positiveWithInside).toBeGreaterThan(0);
    expect(outsideDiffers).toBeGreaterThan(0);
    expect(opus5m).toMatchObject({
      rely_on_s: 300,
      source: "measured",
      hit_rate_inside: 1,
      hits_inside: 7,
      checks_inside: 7,
      hits: 7,
      checks: 13,
    });
  });
});
