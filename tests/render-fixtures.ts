import { cacheLifetime, cacheResult, documentedCaching, type CacheEvaluation, type EntryCache, type RetentionProfile } from "../src/core/cache.ts";
import type { Summary } from "../src/core/entries.ts";
import type { Json } from "../src/core/merge.ts";
import { rowHtml } from "../src/core/render/row.ts";
import type { EntryAccess } from "../src/core/safe.ts";
import { countedEvaluation, finishLifetime, NO_CACHE, summaryOf } from "./helpers.ts";

export const row = (more: Partial<Summary>): string => rowHtml(summaryOf(more), { today: { date: new Date("2026-11-13T00:00:00Z"), stale_after_days: 90 } });
export const count = (html: string, part: string): number => html.split(part).length - 1;

/** A published evaluation, its results written out as [age, hits, checks]; age 0 is the control. How it counts is what the counting rules give them (`countedEvaluation`). */
export function run(id: string, client: string, profile: RetentionProfile, results: [number, number, number][], more: Partial<CacheEvaluation> = {}): CacheEvaluation {
  return countedEvaluation({
    id, route: "lab-api", route_label: "Lab API key", client, client_label: `Requests sent through ${client}`, date: "2026-11-04", request_settings: {},
    retention_profile: profile, parameter: null, value: null, asked_by: null, late_excluded: 0, note: null, source: `https://example.com/results/${id}.json`,
    results: results.map(([age, hits, checks]) => cacheResult(age === 0 ? "control" : "timed", age, hits, checks)),
    client_kind: client === "direct" ? "direct" : client === "muse-code" ? "own_client" : "proxy",
    tools: { probe: null, client: null, pi: null, pi_extension: null, pi_provimux: null, provimux: null, cliproxyapi: null, transport: null, cache_warming: null },
    ...more,
  });
}

/** The cache record of an entry as the build makes it: documented caching as models.dev writes it, and its evaluations. */
export function cacheOf(cache: Json | undefined, evaluations: CacheEvaluation[] = [], access: EntryAccess = "api"): EntryCache {
  const caching = documentedCaching(cache === undefined ? {} : { capabilities: { cache } });
  return { ...NO_CACHE, documented: caching.documented, lifetime: finishLifetime(cacheLifetime(caching, evaluations, () => ({ source: "models.dev", date: "2026-11-15" }), access), evaluations), evaluations };
}

// The cases of the brief, as the dataset of 2026-11-15 has them (docs/design/safe-cache-lifetime.md, section 10).
export const K1_BETA = run("cpa-8.0.53/K1-beta", "cliproxyapi", "long", [[0, 1, 1], [600, 3, 3], [1800, 2, 3], [3900, 0, 3]], { parameter: "cache_control.ttl", value: "1h", request_settings: { format: "messages", ttl: "1h", beta: "extended-cache-ttl-2025-04-11" } });
export const K1_NOBETA = run("cpa-8.0.53/K1-nobeta", "cliproxyapi", "long", [[0, 1, 1], [600, 3, 3], [1800, 3, 3], [3900, 0, 3]], { parameter: "cache_control.ttl", value: "1h", request_settings: { format: "messages", ttl: "1h" } });
/**
 * K1-nobeta as if it were of K1-beta's setting: two evaluations of one client and setting that both stand (as on two
 * access methods of one entry), for what a lifetime of several evaluations shows. K1-beta and K1-nobeta themselves are
 * two settings, and two lifetimes, since API 1.12.0.
 */
export const K1_SAME = { ...K1_NOBETA, setting_id: K1_BETA.setting_id, request_settings: K1_BETA.request_settings };
export const AN_OPUS_1H = run("direct-2026-11-17/an-opus-1h", "direct", "long", [[0, 1, 1], [3600, 3, 3], [3900, 0, 3]], { date: "2026-11-17", parameter: "cache_control.ttl", value: "1h", request_settings: { format: "messages", ttl: "1h" } });
export const CASES = {
  /**
   * anthropic/claude-opus-5-5: long documented 1 h; measured directly through the hour (a miss at 65 minutes), which
   * agrees; the two runs through the proxy held 10 minutes and do not count on an API-key entry.
   */
  opus: cacheOf({ explicit: { ttl: ["5m", "1h"] } }, [K1_BETA, K1_NOBETA, AN_OPUS_1H]),
  /** The same entry with K1-nobeta of K1-beta's setting: the proxy's lifetime is one row of two evaluations. */
  opusPair: cacheOf({ explicit: { ttl: ["5m", "1h"] } }, [K1_BETA, K1_SAME, AN_OPUS_1H]),
  /** openrouter/google/gemini-3.8-flash: short documented 5 minutes, contradicted; 0 s measured. */
  flash: cacheOf({ explicit: { ttl: ["5m"] } }, [run("openrouter-direct/R5", "direct", "short", [[0, 1, 1], [150, 0, 3], [300, 0, 3]])]),
  /** meta-subscription/muse-wonder-1.0: nothing documented; three clients, one never hit; a long run with a note. */
  wonder: cacheOf(undefined, [
    run("cpa-latest-2026-11-06/L4", "cliproxyapi", "short", [[0, 1, 1], [150, 3, 3], [300, 3, 3], [600, 3, 3], [900, 2, 3]]),
    run("harness-2026-11-07/H5", "muse-code", "short", [[0, 0, 1], [150, 0, 3], [300, 0, 3]], { note: "Muse Code caches its own system prompt but never the conversation" }),
    run("harness-2026-11-07/H6", "agent+cliproxyapi", "short", [[0, 1, 1], [150, 3, 3], [7200, 3, 3]]),
    run("meta-24h-2026-11-10/M2", "agent+cliproxyapi", "long", [[0, 1, 1], [14400, 3, 3], [43200, 0, 3], [86400, 0, 3]], { parameter: "prompt_cache_retention", value: "24h", note: "No age under 4 h was tested in this run" }),
  ], "subscription"),
  /** alibaba/qwen-mt-plus: documented as not caching. */
  none: cacheOf(false),
  /** Nothing documented, nothing measured. */
  unknown: cacheOf(undefined),
} satisfies Record<string, EntryCache>;
