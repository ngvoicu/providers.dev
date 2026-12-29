// The cache lifetime record (docs/design/safe-cache-lifetime.md, sections 2 to 5 and the worked examples of section 10),
// with the safe value of each profile by the rule of docs/design/sources-side-by-side.md (2.4, 2.5): the measurement first,
// then the documented lifetime. The measured value is the pooled lifetime (src/core/pooled.ts): the checks of the runs
// that count on the entry's access (on a login every kind, on an API key direct only) added up age by age, and the
// oldest age at which at least 80 % of them hit. Every evaluation is written out here, as the published dataset of
// 2026-11-15 has it; nothing is read from data/.
import { describe, expect, it, vi } from "vitest";
import {
  cacheLifetime,
  cacheResult,
  documentedCaching,
  documentedItems,
  emptyCacheLifetime,
  evaluationLifetime,
  lifetimeAsked,
  lifetimeProofs,
  lifetimeSeconds,
  settingsText,
  type CacheEvaluation,
  type CacheLifetimeItem,
  type CacheLifetimeRecord,
  type CacheMode,
  type CacheProof,
  type CacheResult,
  type LifetimeSource,
  type RetentionProfile,
  type SafeLifetime,
} from "../src/core/cache.ts";
import type { JsonObject } from "../src/core/merge.ts";
import type { ClientKind, EntryAccess } from "../src/core/safe.ts";
import { countedEvaluation, finishLifetime, lifetimeRuleBreaks, readRun, settingIdOf } from "./helpers.ts";

const LABELS: Record<string, string> = {
  cliproxyapi: "Requests sent through Provimux",
  "codex-cli": "OpenAI's Codex CLI",
  "agent+cliproxyapi": "A coding agent, through Provimux",
  "muse-code": "Meta's Muse Code CLI",
  direct: "Requests sent straight to the provider",
  "devin-cli": "The Devin CLI",
};

/** The kind of each client (data/authored/measurement-labels.yaml); a client of a test is direct. */
const KINDS: Record<string, ClientKind> = { cliproxyapi: "proxy", "agent+cliproxyapi": "proxy", "codex-cli": "own_client", "devin-cli": "own_client", "muse-code": "own_client" };
const kindOf = (client: string): ClientKind => KINDS[client] ?? "direct";
/** The worked examples on a login are on an entry whose access is subscription. */
const LOGIN: EntryAccess = "subscription";

/** "c 1/1 · 300: 3/3 · 900: 2/3", the notation of the design, as results. */
function results(text: string): CacheResult[] {
  if (!text.trim()) return [];
  return text.split("·").map((part) => {
    const match = /^\s*(c|\d+):?\s*(\d+)\/(\d+)\s*$/.exec(part);
    if (!match) throw new Error(`not a result: ${part}`);
    return match[1] === "c" ? cacheResult("control", 0, Number(match[2]), Number(match[3])) : cacheResult("timed", Number(match[1]), Number(match[2]), Number(match[3]));
  });
}

/**
 * An evaluation as the build publishes it, with what the counting rules give its results (`countedEvaluation`). Its
 * request settings are the lifetime it asked for, unless the test gives its own: one setting per lifetime asked.
 */
function evaluation(id: string, client: string, date: string, text: string, more: Partial<CacheEvaluation> = {}): CacheEvaluation {
  return countedEvaluation({
    id,
    route: "route",
    route_label: "Route",
    client,
    client_label: LABELS[client] ?? client,
    date,
    request_settings: more.parameter && more.value ? { [more.parameter]: more.value } : {},
    retention_profile: "short",
    parameter: null,
    value: null,
    asked_by: null,
    results: results(text),
    late_excluded: null,
    note: null,
    source: `https://example.com/${id}`,
    client_kind: kindOf(client),
    tools: { probe: null, client: null, pi: null, pi_extension: null, pi_provimux: null, provimux: null, cliproxyapi: null, transport: null, cache_warming: null },
    ...more,
  });
}

const long1h = { retention_profile: "long" as const, parameter: "cache_control.ttl", value: "1h" };
const long24h = { retention_profile: "long" as const, parameter: "prompt_cache_retention", value: "24h" };

// The evaluations of section 10, in full.
const X1 = evaluation("cpa-codex-long-2026-11-06/X1", "cliproxyapi", "2026-11-06", "c 1/1 · 300: 3/3 · 900: 2/3 · 1800: 2/3 · 3600: 3/3 · 7200: 3/3 · 10800: 3/3 · 14400: 2/3 · 21600: 2/3 · 28800: 1/3 · 36000: 1/3 · 43200: 0/3");
const H1 = evaluation("harness-2026-11-07/H1", "codex-cli", "2026-11-07", "c 1/1 · 300: 3/3 · 900: 2/3 · 1800: 3/3 · 3600: 2/3 · 7200: 3/3 · 14400: 1/3 · 21600: 1/3 · 28800: 2/3 · 36000: 1/3 · 43200: 0/3");
const H2 = evaluation("harness-2026-11-07/H2", "agent+cliproxyapi", "2026-11-07", "c 1/1 · 300: 3/3 · 900: 3/3 · 1800: 3/3 · 3600: 2/3 · 7200: 2/3 · 14400: 3/3 · 21600: 2/3 · 28800: 1/3 · 36000: 1/3 · 43200: 0/3");
const L4 = evaluation("cpa-latest-2026-11-06/L4", "cliproxyapi", "2026-11-06", "c 1/1 · 150: 3/3 · 300: 3/3 · 600: 3/3 · 900: 2/3 · 1800: 1/3 · 3600: 0/3 · 7200: 2/3");
const H5 = evaluation("harness-2026-11-07/H5", "muse-code", "2026-11-07", "c 0/1 · 150: 0/3 · 300: 0/3 · 600: 0/3 · 900: 0/3 · 1800: 0/3 · 3600: 0/3 · 7200: 0/3");
const H6 = evaluation("harness-2026-11-07/H6", "agent+cliproxyapi", "2026-11-07", "c 1/1 · 150: 3/3 · 300: 3/3 · 600: 3/3 · 900: 3/3 · 1800: 3/3 · 3600: 3/3 · 7200: 3/3");
const M2 = evaluation("meta-24h-2026-11-10/M2", "agent+cliproxyapi", "2026-11-10", "c 1/1 · 14400: 3/3 · 43200: 0/3 · 86400: 0/3", long24h);
const G5 = evaluation("gpt6-2026-11-11/G5", "cliproxyapi", "2026-11-11", "c 1/1 · 300: 3/3 · 900: 3/3 · 1800: 3/3 · 2400: 0/3 · 3600: 0/3");
const K1beta = evaluation("cpa-8.0.53/K1-beta", "cliproxyapi", "2026-11-04", "c 1/1 · 600: 3/3 · 1800: 2/3 · 3900: 0/3", long1h);
const K1nobeta = evaluation("cpa-8.0.53/K1-nobeta", "cliproxyapi", "2026-11-04", "c 1/1 · 600: 3/3 · 1800: 3/3 · 3900: 0/3", long1h);
const R5 = evaluation("openrouter-direct/R5", "direct", "2026-11-04", "c 1/1 · 150: 0/3 · 300: 0/3");
const L1b = evaluation("cpa-latest-2026-11-06/L1b", "cliproxyapi", "2026-11-06", "c 1/1 · 150: 2/2 · 300: 1/2 · 600: 0/2 · 900: 0/2");
const R4 = evaluation("openrouter-direct/R4", "direct", "2026-11-04", "c 1/1 · 150: 3/3 · 300: 3/3 · 450: 0/3 · 600: 0/3");
const D6 = evaluation("cpa-8.0.53/D6", "cliproxyapi", "2026-11-04", "c 0/1");
const D9 = evaluation("cpa-8.0.53/D9", "cliproxyapi", "2026-11-04", "c 1/1 · 150: 0/3 · 300: 3/3 · 450: 1/3 · 600: 0/3 · 900: 0/3");
const D11c = evaluation("devin-harness-2026-11-08/D11c", "devin-cli", "2026-11-08", "c 1/1 · 300: 2/2 · 900: 2/2 · 1800: 2/2 · 3600: 2/2 · 7200: 2/2");
const N1c = evaluation("devin-cache-investigation-2026-11-09/N1c", "devin-cli", "2026-11-09", "c 0/1 · 120: 0/2");
const D11p = evaluation("devin-harness-2026-11-08/D11p", "agent+cliproxyapi", "2026-11-08", "c 0/1 · 300: 0/2 · 900: 0/2 · 1800: 0/2 · 3600: 0/2 · 7200: 0/2");
const N1p = evaluation("devin-cache-investigation-2026-11-09/N1p", "agent+cliproxyapi", "2026-11-09", "c 1/1 · 120: 2/2");

const IMPORT = { source: "models.dev" as const, date: "2026-11-15" };
const fromImport = (): { source: LifetimeSource; date: string | null } => IMPORT;
const docs = (cache: unknown) => documentedCaching({ capabilities: { cache } } as JsonObject);
/** The record with the safe value of each profile, as the build makes it of an entry with no other source. */
const lifetimeOf = (documented: ReturnType<typeof docs>, runs: CacheEvaluation[], sourceOf: (mode: CacheMode | null) => { source: LifetimeSource; date: string | null } = fromImport, access: EntryAccess = "api"): CacheLifetimeRecord =>
  finishLifetime(cacheLifetime(documented, runs, sourceOf, access), runs, access);

/** A documented item, every key written. */
const documentedOf = (profile: RetentionProfile, lifetime: number, mode: CacheMode | null, text: string | null, from: { source: LifetimeSource; date: string | null } = IMPORT): CacheLifetimeItem => ({
  retention_profile: profile, basis: "documented", source: from.source, date: from.date, lifetime_s: lifetime, mode, documented_as: text,
  client: null, client_label: null, parameter: null, value: null, asked_by: null, setting_id: null, request_settings: null, added_by_proxy: null, evaluations: 0, evaluation_ids: [], checks: 0, hits: 0, tested_from_s: null, first_miss_s: null, results: null,
  client_kind: null, chosen: false,
});
/** A measured item, every key written. */
const measuredOf = (more: Pick<CacheLifetimeItem, "date" | "lifetime_s" | "client" | "evaluation_ids" | "checks" | "hits" | "tested_from_s" | "first_miss_s" | "results"> & Partial<CacheLifetimeItem>): CacheLifetimeItem => {
  // The setting of the evaluations, as `evaluation` makes it: the lifetime asked for.
  const settings: JsonObject = more.parameter && more.value ? { [more.parameter]: more.value } : {};
  return {
    retention_profile: "short", basis: "measured", source: "providers.dev", mode: null, documented_as: null, client_label: LABELS[more.client!]!, parameter: null, value: null, asked_by: null,
    setting_id: settingIdOf(settings), request_settings: settings, added_by_proxy: {}, evaluations: more.evaluation_ids.length, client_kind: kindOf(more.client!), chosen: true, ...more,
  };
};
const NOTHING: SafeLifetime = { safe_s: null, basis: "none", source: null, date: null, documented_s: null, measured_s: null, documented_status: null, clients: 0, evaluations: 0, checks: 0, hits: 0, checks_inside: null, hits_inside: null, tested_from_s: null, first_miss_s: null };
const profileOf = (more: Partial<SafeLifetime>): SafeLifetime => ({ ...NOTHING, ...more });

describe("evaluationLifetime (3.2): what the counting rules give, as the evaluation carries it", () => {
  it("gives every row of the tables of section 10", () => {
    const rows: [CacheEvaluation, number, number | null, number | null][] = [
      [X1, 300, 900, 300],
      [H1, 300, 900, 300],
      [H2, 1800, 3600, 300],
      [L4, 600, 900, 150],
      [H5, 0, 0, 150],
      [H6, 7200, null, 150],
      [M2, 14400, 43200, 14400],
      [G5, 1800, 2400, 300],
      [K1beta, 600, 1800, 600],
      [K1nobeta, 1800, 3900, 600],
      [R5, 0, 150, 150],
      [L1b, 150, 300, 150],
      [R4, 300, 450, 150],
      [D6, 0, 0, null],
      [D9, 0, 150, 150],
      [D11c, 7200, null, 300],
      [N1c, 0, 0, 120],
      [D11p, 0, 0, 300],
      [N1p, 120, null, 120],
    ];
    for (const [run, safe, miss, from] of rows) expect(evaluationLifetime(run), run.id).toEqual({ safe_s: safe, first_miss_s: miss, tested_from_s: from });
  });

  it("does not count an evaluation with no result, or with only a control that hit", () => {
    expect(evaluationLifetime(evaluation("none", "direct", "2026-11-01", ""))).toBeNull();
    expect(evaluationLifetime(evaluation("control", "direct", "2026-11-01", "c 1/1"))).toBeNull();
    expect(evaluationLifetime(evaluation("control-2", "direct", "2026-11-01", "c 3/3"))).toBeNull();
    // A control that missed counts on its own.
    expect(evaluationLifetime(evaluation("missed", "direct", "2026-11-01", "c 0/1"))).toEqual({ safe_s: 0, first_miss_s: 0, tested_from_s: null });
  });

  it("walks the timed results where there is no control", () => {
    expect(evaluationLifetime(evaluation("no-control", "direct", "2026-11-01", "300: 3/3 · 900: 1/3"))).toEqual({ safe_s: 300, first_miss_s: 900, tested_from_s: 300 });
    expect(evaluationLifetime(evaluation("no-control-miss", "direct", "2026-11-01", "300: 0/3"))).toEqual({ safe_s: 0, first_miss_s: 300, tested_from_s: 300 });
  });

  it("takes 2 of 3 as a miss, and a full hit after a miss does not raise the value", () => {
    expect(evaluationLifetime(evaluation("two-of-three", "direct", "2026-11-01", "c 1/1 · 150: 2/3"))).toEqual({ safe_s: 0, first_miss_s: 150, tested_from_s: 150 });
    expect(evaluationLifetime(evaluation("again", "direct", "2026-11-01", "c 1/1 · 150: 3/3 · 300: 2/3 · 600: 3/3 · 900: 3/3"))).toEqual({ safe_s: 150, first_miss_s: 300, tested_from_s: 150 });
    // A missed control ends it, whatever came after.
    expect(evaluationLifetime(evaluation("cold-start", "direct", "2026-11-01", "c 0/1 · 150: 3/3 · 300: 3/3"))).toEqual({ safe_s: 0, first_miss_s: 0, tested_from_s: 150 });
  });

  it("orders the results itself: the control first, then by age", () => {
    const shuffled = { ...L4, results: [...L4.results].reverse() };
    expect(evaluationLifetime(shuffled)).toEqual({ safe_s: 600, first_miss_s: 900, tested_from_s: 150 });
    const late = evaluation("late", "direct", "2026-11-01", "600: 0/3 · c 1/1 · 300: 3/3 · 150: 3/3");
    expect(evaluationLifetime(late)).toEqual({ safe_s: 300, first_miss_s: 600, tested_from_s: 150 });
  });

  it("walks nothing: it reads the fields the measurements file gave, whatever the results", () => {
    // groundtruth's reading stands, also where the results alone would give another one.
    expect(evaluationLifetime({ ...H6, lifetime_s: 900, first_miss_s: 1800, tested_from_s: 150 })).toEqual({ safe_s: 900, first_miss_s: 1800, tested_from_s: 150 });
    // An evaluation that does not count gives nothing, whatever its results.
    expect(evaluationLifetime({ ...H6, counts: false, lifetime_s: null, why_not: "thin" })).toBeNull();
  });

  it("holds an evaluation back where its youngest ages have too few checks, and passes a thin age before one that holds", () => {
    // CX3 of 2026-11-24: one on-time check at 2.5, 5 and 7.5 minutes, 1 of 3 at 10.
    const cx3 = evaluation("own-clients-2026-11-24/CX3", "codex-cli", "2026-11-24", "c 1/1 · 150: 1/1 · 300: 1/1 · 450: 1/1 · 600: 1/3");
    expect(cx3).toMatchObject({ counts: false, lifetime_s: null, why_not: "thin", thin_ages_s: [150, 300, 450], first_miss_s: 600 });
    expect(evaluationLifetime(cx3)).toBeNull();
    // A thin age before one that holds is covered; thin ages after the value are named.
    expect(readRun(results("c 1/1 · 150: 1/1 · 300: 3/3 · 450: 1/1 · 600: 0/3"))).toMatchObject({ counts: true, lifetime_s: 300, thin_ages_s: [450], first_miss_s: 600 });
    // One cold check is a miss, whatever the count; a missed control ends the walk, a hit after it does not undo it.
    expect(readRun(results("c 1/1 · 150: 0/1"))).toMatchObject({ counts: true, lifetime_s: 0, first_miss_s: 150 });
    expect(readRun(results("c 1/2 · 1500: 3/3 · 2100: 1/3"))).toMatchObject({ counts: true, lifetime_s: 0, first_miss_s: 0, tested_from_s: 1500 });
    // The next age checked more than three times the value away: a jump.
    expect(readRun(results("c 1/1 · 300: 3/3 · 3600: 0/3"))).toMatchObject({ lifetime_s: 300, unchecked_between_s: [300, 3600] });
  });
});

describe("lifetimeProofs (1.29.0): the proof of each value, as its evaluations carry it", () => {
  const pi = { client: "pi", client_label: "Pi" };
  const gateway = { client: "agent+cliproxyapi", client_label: "Pi via Provimux" };
  const proof = (met: boolean, reasons: string[], missing = [gateway]): CacheProof => ({ met, clients_present: [pi], clients_missing: met ? [] : missing, not_applicable: [], reasons });

  it("gives one item per access method and lifetime asked, the default first; met where one evaluation meets the bar", () => {
    const short = evaluation("S1", "direct", "2026-11-30", "c 1/1 · 300: 2/2", {});
    const long = evaluation("L1", "direct", "2026-11-29", "c 1/1 · 3600: 2/2", { retention_profile: "long", parameter: "cache_control.ttl", value: "1h" });
    const long2 = evaluation("L2", "direct", "2026-11-30", "c 1/1 · 3600: 2/2", { retention_profile: "long", parameter: "cache_control.ttl", value: "1h" });
    const proofs = new Map<CacheEvaluation, CacheProof>([[short, proof(false, ["client_missing: no run through pi+cliproxyapi meets the bar", "size_not_recorded: the run records no prompt size"])], [long, proof(true, [])], [long2, proof(false, ["size_not_recorded: x"])]]);
    const items = lifetimeProofs([long, short, long2], (run) => proofs.get(run) ?? null);
    expect(items.map((item) => [item.retention_profile, item.value, item.met, item.met_by, item.evaluation_ids])).toEqual([
      ["short", null, false, [], ["S1"]],
      ["long", "1h", true, ["L1"], ["L2", "L1"]],
    ]);
    expect(items[1]!.clients_missing).toEqual([]);
    expect(items[0]!.clients_missing).toEqual([gateway]);
    // No reason of a run is said of the value: each stays on its evaluation.
    expect(items.every((item) => !("reasons" in item))).toBe(true);
  });

  it("gives no item where no evaluation carries a proof", () => {
    const standing = evaluation("A", "direct", "2026-11-30", "c 1/1 · 300: 2/2", {});
    const replaced = evaluation("B", "direct", "2026-11-20", "c 1/1 · 300: 2/2", { stands: false });
    expect(lifetimeProofs([standing, replaced], () => null)).toEqual([]);
  });
});

describe("documentedItems (5)", () => {
  it("makes an item of each documented lifetime, short for the shortest and long for every other", () => {
    expect(documentedItems(docs({ explicit: { ttl: ["5m", "1h"] } }), fromImport)).toEqual([documentedOf("short", 300, "explicit", "5m"), documentedOf("long", 3600, "explicit", "1h")]);
    expect(documentedItems(docs({ explicit: { ttl: ["5m"] } }), fromImport)).toEqual([documentedOf("short", 300, "explicit", "5m")]);
    expect(documentedItems(docs({ explicit: { ttl: ["30m"] } }), fromImport)).toEqual([documentedOf("short", 1800, "explicit", "30m")]);
    expect(documentedItems(docs({ implicit: { ttl: ["24h"] } }), fromImport)).toEqual([documentedOf("short", 86400, "implicit", "24h")]);
    expect(documentedItems(docs({ implicit: true, explicit: { ttl: ["12h", "30m"] } }), fromImport)).toEqual([documentedOf("short", 1800, "explicit", "30m"), documentedOf("long", 43200, "explicit", "12h")]);
    expect(documentedItems(docs({ explicit: { ttl: ["2h"] } }), fromImport)).toEqual([documentedOf("short", 7200, "explicit", "2h")]);
    // The profile is decided over both ways of caching.
    expect(documentedItems(docs({ implicit: { ttl: ["1h"] }, explicit: { ttl: ["5m"] } }), fromImport)).toEqual([documentedOf("short", 300, "explicit", "5m"), documentedOf("long", 3600, "implicit", "1h")]);
  });

  it("makes four items where both ways of caching document the same two lifetimes", () => {
    const cyber = docs({ implicit: { ttl: ["30m", "12h"], min_tokens: 1024 }, explicit: { ttl: ["30m", "12h"], min_tokens: 1024, max_breakpoints: 4 } });
    expect(documentedItems(cyber, fromImport)).toEqual([
      documentedOf("short", 1800, "implicit", "30m"),
      documentedOf("short", 1800, "explicit", "30m"),
      documentedOf("long", 43200, "implicit", "12h"),
      documentedOf("long", 43200, "explicit", "12h"),
    ]);
  });

  it("makes no item where a way of caching is supported without a lifetime, or nothing is said", () => {
    expect(documentedItems(docs({ implicit: true }), fromImport)).toEqual([]);
    expect(documentedItems(docs({ implicit: { min_tokens: 4096 } }), fromImport)).toEqual([]);
    expect(documentedItems(documentedCaching({}), fromImport)).toEqual([]);
    // One way unsupported and the other not stated is unknown, not \"does not cache\".
    expect(docs({ explicit: false }).documented.support).toBe("unknown");
    expect(documentedItems(docs({ explicit: false }), fromImport)).toEqual([]);
    // A lifetime of a way that is not supported is no item either.
    expect(documentedItems(docs({ implicit: false, explicit: { ttl: ["5m"] } }), fromImport)).toEqual([documentedOf("short", 300, "explicit", "5m")]);
  });

  it("makes two items of 0 seconds where the entry is documented as not caching", () => {
    const none = [documentedOf("short", 0, null, null), documentedOf("long", 0, null, null)];
    expect(documentedItems(docs(false), fromImport)).toEqual(none);
    expect(documentedItems(docs({ implicit: false, explicit: false }), fromImport)).toEqual(none);
  });

  it("makes no item of a lifetime that is not a whole number of seconds above 0, and rounds nothing", () => {
    expect(lifetimeSeconds("500ms")).toBeUndefined();
    expect(lifetimeSeconds("1500ms")).toBeUndefined();
    expect(lifetimeSeconds("0s")).toBeUndefined();
    expect(lifetimeSeconds("2000ms")).toBe(2);
    expect(lifetimeSeconds("5m")).toBe(300);
    expect(documentedItems(docs({ explicit: { ttl: ["500ms"] } }), fromImport)).toEqual([]);
    expect(documentedItems(docs({ explicit: { ttl: ["500ms", "0m", "5m"] } }), fromImport)).toEqual([documentedOf("short", 300, "explicit", "5m")]);
    expect(lifetimeOf(docs({ explicit: { ttl: ["500ms"] } }), [])).toEqual(emptyCacheLifetime());
  });

  it("makes no item of a text that is not a duration", () => {
    expect(documentedItems(docs({ explicit: { ttl: ["5m-10m", "a while", "1h"] } }), fromImport)).toEqual([documentedOf("short", 3600, "explicit", "1h")]);
    expect(documentedItems(docs({ explicit: { ttl: ["5m-10m"] } }), fromImport)).toEqual([]);
  });

  it("asks sourceOf per way of caching, and with null for the \"does not cache\" item", () => {
    const asked: (CacheMode | null)[] = [];
    const sourceOf = (mode: CacheMode | null) => {
      asked.push(mode);
      return mode === "implicit" ? { source: "providers.dev" as const, date: "2026-11-02" } : mode === "explicit" ? IMPORT : { source: "providers.dev" as const, date: "2026-11-03" };
    };
    const corrected = { source: "providers.dev" as const, date: "2026-11-02" };
    expect(documentedItems(docs({ implicit: { ttl: ["1h"] }, explicit: { ttl: ["5m", "1h"] } }), sourceOf)).toEqual([
      documentedOf("short", 300, "explicit", "5m"),
      documentedOf("long", 3600, "implicit", "1h", corrected),
      documentedOf("long", 3600, "explicit", "1h"),
    ]);
    expect(asked.sort()).toEqual(["explicit", "implicit"]);
    asked.length = 0;
    expect(documentedItems(docs(false), sourceOf).map((item) => [item.source, item.date])).toEqual([["providers.dev", "2026-11-03"], ["providers.dev", "2026-11-03"]]);
    expect(asked).toEqual([null]);
  });
});

describe("cacheLifetime: the worked examples of section 10", () => {
  const check = (documented: ReturnType<typeof docs>, runs: CacheEvaluation[], access: EntryAccess = "api") => {
    const record = lifetimeOf(documented, runs, fromImport, access);
    expect(lifetimeRuleBreaks(record, runs, documented.documented, access)).toEqual([]);
    return record;
  };

  it("1. openai-codex/gpt-6.1-sol: three clients on a login, nothing documented; all three pool: 7200 measured", () => {
    // Pooled: 0 3/3 · 300 9/9 · 900 7/9 · 1800 8/9 · 3600 7/9 · 7200 8/9 · 10800 3/3 · 14400 6/9 and less. The monotone
    // rate holds 33 of 39 (85 %) from 15 minutes to 3 hours; 3 hours has 3 checks, short of the 6 a far age past a miss needs.
    const record = check(docs({ implicit: true }), [H1, H2, X1], LOGIN);
    expect(record).toEqual({
      short: profileOf({ safe_s: 7200, basis: "measured", source: "providers.dev", date: "2026-11-07", measured_s: 7200, clients: 3, evaluations: 3, checks: 96, hits: 63, tested_from_s: 300, first_miss_s: 900 }),
      long: NOTHING,
      proofs: [], lifetimes: [
        measuredOf({ client: "agent+cliproxyapi", date: "2026-11-07", lifetime_s: 1800, evaluation_ids: [H2.id], checks: 31, hits: 21, tested_from_s: 300, first_miss_s: 3600, results: H2.results }),
        measuredOf({ client: "cliproxyapi", date: "2026-11-06", lifetime_s: 300, evaluation_ids: [X1.id], checks: 34, hits: 23, tested_from_s: 300, first_miss_s: 900, results: X1.results }),
        measuredOf({ client: "codex-cli", date: "2026-11-07", lifetime_s: 300, evaluation_ids: [H1.id], checks: 31, hits: 19, tested_from_s: 300, first_miss_s: 900, results: H1.results }),
      ],
    });
  });

  it("2. meta-subscription/muse-wonder-1.0: the vendor's client never hit, and pooled with the proxies' runs no age reaches 80 %: 0 measured; long from the proxy", () => {
    const record = check(documentedCaching({}), [M2, H5, H6, L4], LOGIN);
    expect(record).toEqual({
      short: profileOf({ safe_s: 0, basis: "measured", source: "providers.dev", date: "2026-11-07", measured_s: 0, clients: 3, evaluations: 3, checks: 66, hits: 37, tested_from_s: 150, first_miss_s: 0 }),
      long: profileOf({ safe_s: 14400, basis: "measured", source: "providers.dev", date: "2026-11-10", measured_s: 14400, clients: 1, evaluations: 1, checks: 10, hits: 4, tested_from_s: 14400, first_miss_s: 43200 }),
      proofs: [], lifetimes: [
        measuredOf({ client: "agent+cliproxyapi", date: "2026-11-07", lifetime_s: 7200, evaluation_ids: [H6.id], checks: 22, hits: 22, tested_from_s: 150, first_miss_s: null, results: H6.results }),
        measuredOf({ client: "cliproxyapi", date: "2026-11-06", lifetime_s: 600, evaluation_ids: [L4.id], checks: 22, hits: 15, tested_from_s: 150, first_miss_s: 900, results: L4.results }),
        measuredOf({ client: "muse-code", date: "2026-11-07", lifetime_s: 0, evaluation_ids: [H5.id], checks: 22, hits: 0, tested_from_s: 150, first_miss_s: 0, results: H5.results }),
        measuredOf({ ...long24h, client: "agent+cliproxyapi", date: "2026-11-10", lifetime_s: 14400, evaluation_ids: [M2.id], checks: 10, hits: 4, tested_from_s: 14400, first_miss_s: 43200, results: M2.results }),
      ],
    });
  });

  it("3. openai/gpt-6.1-sol: an API-key entry measured through the proxy only: documented, the measurement not counted", () => {
    const record = check(docs({ implicit: { min_tokens: 1024 }, explicit: { ttl: ["30m", "12h"], min_tokens: 1024, max_breakpoints: 4 } }), [G5]);
    expect(record).toEqual({
      short: profileOf({ safe_s: 1800, basis: "documented", source: "models.dev", date: "2026-11-15", documented_s: 1800 }),
      long: profileOf({ safe_s: 43200, basis: "documented", source: "models.dev", date: "2026-11-15", documented_s: 43200 }),
      proofs: [], lifetimes: [
        documentedOf("short", 1800, "explicit", "30m"),
        {
          retention_profile: "short", basis: "measured", source: "providers.dev", date: "2026-11-11", lifetime_s: 1800, mode: null, documented_as: null,
          client: "cliproxyapi", client_label: "Requests sent through Provimux", parameter: null, value: null, asked_by: null,
          // groundtruth's setting_id of a run with no options and nothing a proxy added.
          setting_id: "d827049039f8", request_settings: {}, added_by_proxy: {},
          evaluations: 1, evaluation_ids: ["gpt6-2026-11-11/G5"], checks: 16, hits: 10, tested_from_s: 300, first_miss_s: 2400,
          results: [
            { kind: "control", age_s: 0, hits: 1, checks: 1, hit_rate_pct: 100 },
            { kind: "timed", age_s: 300, hits: 3, checks: 3, hit_rate_pct: 100 },
            { kind: "timed", age_s: 900, hits: 3, checks: 3, hit_rate_pct: 100 },
            { kind: "timed", age_s: 1800, hits: 3, checks: 3, hit_rate_pct: 100 },
            { kind: "timed", age_s: 2400, hits: 0, checks: 3, hit_rate_pct: 0 },
            { kind: "timed", age_s: 3600, hits: 0, checks: 3, hit_rate_pct: 0 },
          ],
          client_kind: "proxy", chosen: false,
        },
        documentedOf("long", 43200, "explicit", "12h"),
      ],
    });
    // Measured directly, documented and measured agree (the record of 2.5): the measurement is the value.
    const direct = { ...G5, client: "direct", client_label: LABELS.direct!, client_kind: "direct" as const };
    expect(check(docs({ explicit: { ttl: ["30m", "12h"] } }), [direct]).short).toEqual({
      safe_s: 1800, basis: "measured", source: "providers.dev", date: "2026-11-11", documented_s: 1800, measured_s: 1800, documented_status: "not_contradicted",
      clients: 1, evaluations: 1, checks: 16, hits: 10, checks_inside: 10, hits_inside: 10, tested_from_s: 300, first_miss_s: 2400,
    });
  });

  it("4. meta-subscription/muse-ember-1.0: the long profile from a run that continues another", () => {
    const E1 = evaluation("ember-2026-11-10/E1", "agent+cliproxyapi", "2026-11-10", "c 1/1 · 300: 2/2 · 1800: 1/2 · 3600: 0/2 · 7200: 1/2");
    const M1 = evaluation("meta-24h-2026-11-10/M1", "agent+cliproxyapi", "2026-11-10", "c 1/1 · 300: 3/3 · 1800: 3/3 · 3600: 3/3 · 7200: 3/3 · 14400: 3/3 · 28800: 0/3 · 43200: 0/3 · 86400: 0/3", long24h);
    const record = check(documentedCaching({}), [E1, M1], LOGIN);
    expect(record.short).toEqual(profileOf({ safe_s: 300, basis: "measured", source: "providers.dev", date: "2026-11-10", measured_s: 300, clients: 1, evaluations: 1, checks: 9, hits: 5, tested_from_s: 300, first_miss_s: 1800 }));
    expect(record.long).toEqual(profileOf({ safe_s: 14400, basis: "measured", source: "providers.dev", date: "2026-11-10", measured_s: 14400, clients: 1, evaluations: 1, checks: 25, hits: 16, tested_from_s: 300, first_miss_s: 28800 }));
  });

  it("5. anthropic/claude-opus-5-5: two runs through the proxy on an API-key entry count for nothing; on a login they pool: 5 of 6 at 30 minutes holds, and the hour is not contradicted", () => {
    const documented = docs({ explicit: { ttl: ["5m", "1h"], min_tokens: 512, max_breakpoints: 4, targets: ["tools", "system", "messages"] } });
    const item = measuredOf({
      ...long1h, client: "cliproxyapi", date: "2026-11-04", lifetime_s: 600, evaluation_ids: [K1beta.id, K1nobeta.id], checks: 20, hits: 13, tested_from_s: 600, first_miss_s: 1800,
      results: results("c 2/2 · 600: 6/6 · 1800: 5/6 · 3900: 0/6"),
    });
    expect(check(documented, [K1beta, K1nobeta])).toEqual({
      short: profileOf({ safe_s: 300, basis: "documented", source: "models.dev", date: "2026-11-15", documented_s: 300 }),
      long: profileOf({ safe_s: 3600, basis: "documented", source: "models.dev", date: "2026-11-15", documented_s: 3600 }),
      proofs: [], lifetimes: [documentedOf("short", 300, "explicit", "5m"), documentedOf("long", 3600, "explicit", "1h"), { ...item, chosen: false }],
    });
    const login = check(documented, [K1beta, K1nobeta], LOGIN);
    // Pooled: 0 2/2 · 600 6/6 · 1800 5/6 · 3900 0/6. Nothing was checked between 30 and 65 minutes: the hour is not contradicted.
    expect(login.long).toEqual({ safe_s: 1800, basis: "measured", source: "providers.dev", date: "2026-11-04", documented_s: 3600, measured_s: 1800, documented_status: "not_contradicted", clients: 1, evaluations: 2, checks: 20, hits: 13, checks_inside: 14, hits_inside: 13, tested_from_s: 600, first_miss_s: 1800 });
    expect(login.lifetimes[2]).toEqual(item);
  });

  it("6. anthropic/claude-sonnet-5-5: documented only", () => {
    const record = check(docs({ explicit: { ttl: ["5m", "1h"], min_tokens: 512, max_breakpoints: 4, targets: ["tools", "system", "messages"] } }), []);
    expect(record).toEqual({
      short: profileOf({ safe_s: 300, basis: "documented", source: "models.dev", date: "2026-11-15", documented_s: 300 }),
      long: profileOf({ safe_s: 3600, basis: "documented", source: "models.dev", date: "2026-11-15", documented_s: 3600 }),
      proofs: [], lifetimes: [documentedOf("short", 300, "explicit", "5m"), documentedOf("long", 3600, "explicit", "1h")],
    });
  });

  it("7. neither: nothing documented, or caching without a lifetime, and no evaluation", () => {
    for (const documented of [documentedCaching({}), docs({ implicit: { min_tokens: 4096 } }), docs({ implicit: true })]) {
      expect(check(documented, [])).toEqual({ short: NOTHING, long: NOTHING, proofs: [], lifetimes: [] });
      expect(cacheLifetime(documented, [], fromImport)).toEqual(emptyCacheLifetime());
    }
  });

  it("8. openrouter/google/gemini-3.8-flash: measured directly, a miss inside the documented lifetime: 0, contradicted", () => {
    const record = check(docs({ implicit: true, explicit: { ttl: ["5m"], max_breakpoints: 1 } }), [R5]);
    expect(record).toEqual({
      short: { safe_s: 0, basis: "measured", source: "providers.dev", date: "2026-11-04", documented_s: 300, measured_s: 0, documented_status: "contradicted", clients: 1, evaluations: 1, checks: 7, hits: 1, checks_inside: 7, hits_inside: 1, tested_from_s: 150, first_miss_s: 150 },
      long: NOTHING,
      proofs: [], lifetimes: [
        documentedOf("short", 300, "explicit", "5m"),
        measuredOf({ client: "direct", date: "2026-11-04", lifetime_s: 0, evaluation_ids: [R5.id], checks: 7, hits: 1, tested_from_s: 150, first_miss_s: 150, results: R5.results }),
      ],
    });
  });

  it("9. openrouter/google/gemini-4-argon: the direct run gives 300; the proxy's 150 is not counted", () => {
    const record = check(docs({ implicit: true, explicit: { ttl: ["5m"], max_breakpoints: 1 } }), [L1b, R4]);
    expect(record).toEqual({
      short: { safe_s: 300, basis: "measured", source: "providers.dev", date: "2026-11-04", documented_s: 300, measured_s: 300, documented_status: "not_contradicted", clients: 1, evaluations: 1, checks: 13, hits: 7, checks_inside: 7, hits_inside: 7, tested_from_s: 150, first_miss_s: 450 },
      long: NOTHING,
      proofs: [], lifetimes: [
        documentedOf("short", 300, "explicit", "5m"),
        measuredOf({ client: "cliproxyapi", date: "2026-11-06", lifetime_s: 150, evaluation_ids: [L1b.id], checks: 9, hits: 4, tested_from_s: 150, first_miss_s: 300, results: L1b.results, chosen: false }),
        measuredOf({ client: "direct", date: "2026-11-04", lifetime_s: 300, evaluation_ids: [R4.id], checks: 13, hits: 7, tested_from_s: 150, first_miss_s: 450, results: R4.results }),
      ],
    });
  });

  it("10 and 11. devin: only a control that missed; a miss at the youngest age with hits after it", () => {
    expect(check(documentedCaching({}), [D6], LOGIN).short).toEqual(profileOf({ safe_s: 0, basis: "measured", source: "providers.dev", date: "2026-11-04", measured_s: 0, clients: 1, evaluations: 1, checks: 1, hits: 0, first_miss_s: 0 }));
    expect(check(documentedCaching({}), [D9], LOGIN).short).toEqual(profileOf({ safe_s: 0, basis: "measured", source: "providers.dev", date: "2026-11-04", measured_s: 0, clients: 1, evaluations: 1, checks: 16, hits: 5, tested_from_s: 150, first_miss_s: 150 }));
  });

  it("12. devin/nemotron-3-5-super: two request shapes per client; on a login both clients pool, half of every age hits: 0", () => {
    const record = check(documentedCaching({}), [N1c, N1p, D11c, D11p], LOGIN);
    expect(record).toEqual({
      short: profileOf({ safe_s: 0, basis: "measured", source: "providers.dev", date: "2026-11-09", measured_s: 0, clients: 2, evaluations: 4, checks: 28, hits: 14, tested_from_s: 120, first_miss_s: 0 }),
      long: NOTHING,
      proofs: [], lifetimes: [
        measuredOf({ client: "agent+cliproxyapi", date: "2026-11-09", lifetime_s: 0, evaluation_ids: [N1p.id, D11p.id].sort(), checks: 14, hits: 3, tested_from_s: 120, first_miss_s: 0, results: results("c 1/2 · 120: 2/2 · 300: 0/2 · 900: 0/2 · 1800: 0/2 · 3600: 0/2 · 7200: 0/2") }),
        measuredOf({ client: "devin-cli", date: "2026-11-09", lifetime_s: 0, evaluation_ids: [N1c.id, D11c.id].sort(), checks: 14, hits: 11, tested_from_s: 120, first_miss_s: 0, results: results("c 1/2 · 120: 0/2 · 300: 2/2 · 900: 2/2 · 1800: 2/2 · 3600: 2/2 · 7200: 2/2") }),
      ],
    });
  });

  it("13. alibaba/qwen-mt-plus: documented as not caching", () => {
    const record = check(docs(false), []);
    expect(record).toEqual({
      short: profileOf({ safe_s: 0, basis: "documented", source: "models.dev", date: "2026-11-15", documented_s: 0 }),
      long: profileOf({ safe_s: 0, basis: "documented", source: "models.dev", date: "2026-11-15", documented_s: 0 }),
      proofs: [], lifetimes: [documentedOf("short", 0, null, null), documentedOf("long", 0, null, null)],
    });
  });
});

describe("cacheLifetime: which kind of client counts (docs/design/sources-side-by-side.md, 2.3)", () => {
  const fiveMinutes = docs({ explicit: { ttl: ["5m", "1h"] } });
  const run = (id: string, client: string, text: string, more: Partial<CacheEvaluation> = {}) => evaluation(id, client, "2026-11-01", text, more);

  it("on an API-key entry, only direct: a proxy beside it changes nothing, a proxy alone gives no measured value", () => {
    const direct = run("direct", "direct", "c 1/1 · 300: 3/3 · 450: 0/3");
    const proxy = run("proxy", "cliproxyapi", "c 1/1 · 150: 0/3");
    const both = lifetimeOf(fiveMinutes, [direct, proxy]);
    expect(both.short).toMatchObject({ safe_s: 300, basis: "measured", measured_s: 300, clients: 1, evaluations: 1 });
    expect(both.lifetimes.filter((item) => item.basis === "measured").map((item) => [item.client, item.chosen])).toEqual([["cliproxyapi", false], ["direct", true]]);
    for (const access of ["api", "unknown"] as const) {
      expect(lifetimeOf(fiveMinutes, [proxy], fromImport, access).short).toMatchObject({ safe_s: 300, basis: "documented", measured_s: null, documented_status: null, evaluations: 0 });
    }
    expect(lifetimeOf(fiveMinutes, [run("own", "codex-cli", "c 1/1 · 150: 0/3")]).short).toMatchObject({ safe_s: 300, basis: "documented", measured_s: null });
  });

  it("on a login, every kind pools: the own client's, the direct and the proxy's checks are added up; per profile", () => {
    const own = run("own", "codex-cli", "c 1/1 · 300: 3/3 · 1800: 3/3");
    const proxy = run("proxy", "cliproxyapi", "c 1/1 · 150: 0/3");
    const proxyLong = run("proxy-long", "cliproxyapi", "c 1/1 · 3600: 3/3", long1h);
    const both = lifetimeOf(documentedCaching({}), [own, proxy], fromImport, LOGIN);
    // 0 2/2 · 150 0/3 · 300 3/3 · 1800 3/3: the monotone rate after the miss is 6 of 9, below 80 %: 0.
    expect([both.short.safe_s, both.short.clients, both.short.evaluations]).toEqual([0, 2, 2]);
    expect(both.lifetimes.filter((item) => item.basis === "measured").map((item) => [item.client, item.chosen])).toEqual([["cliproxyapi", true], ["codex-cli", true]]);
    const record = lifetimeOf(documentedCaching({}), [own, proxyLong], fromImport, LOGIN);
    expect([record.short.safe_s, record.short.measured_s, record.long.safe_s]).toEqual([1800, 1800, 3600]);
    expect(lifetimeRuleBreaks(record, [own, proxyLong], documentedCaching({}).documented, LOGIN)).toEqual([]);
    expect(lifetimeOf(documentedCaching({}), [run("direct", "direct", "c 1/1 · 600: 3/3 · 900: 3/3")], fromImport, LOGIN).short.safe_s).toBe(900);
    expect(lifetimeOf(documentedCaching({}), [proxy], fromImport, LOGIN).short.safe_s).toBe(0);
  });

  it("feeds nothing with a client that has no kind; its item stays", () => {
    const other = run("other", "other", "c 1/1 · 150: 0/3", { client_kind: null });
    const record = lifetimeOf(fiveMinutes, [other], fromImport, LOGIN);
    expect(record.short).toMatchObject({ safe_s: 300, basis: "documented", measured_s: null });
    expect(record.lifetimes.find((item) => item.basis === "measured")).toMatchObject({ client_kind: null, chosen: false });
  });

  it("keeps one item per client and kind: the same public id with two kinds is two items", () => {
    const a = run("a", "x", "c 1/1 · 300: 3/3");
    const b = run("b", "x", "c 1/1 · 300: 3/3", { client_kind: "proxy" });
    expect(cacheLifetime(documentedCaching({}), [a, b], fromImport).lifetimes.map((item) => [item.client, item.client_kind])).toEqual([["x", "direct"], ["x", "proxy"]]);
  });
});

describe("cacheLifetime: documented_status, the test of docs/design/sources-side-by-side.md 2.5", () => {
  const fiveMinutes = docs({ implicit: true, explicit: { ttl: ["5m"], max_breakpoints: 1 } });
  const status = (documented: ReturnType<typeof docs>, runs: CacheEvaluation[], access: EntryAccess = "api") => {
    const record = lifetimeOf(documented, runs, fromImport, access);
    expect(lifetimeRuleBreaks(record, runs, documented.documented, access)).toEqual([]);
    return { short: record.short.documented_status, long: record.long.documented_status, basis: [record.short.basis, record.long.basis] };
  };

  it("contradicted: a check missed at an age the documented lifetime covers; the measured value is the safe one", () => {
    expect(status(fiveMinutes, [R5])).toEqual({ short: "contradicted", long: null, basis: ["measured", "none"] });
    // Pooled with a run that confirms the documentation, half of the checks at 2.5 minutes hit: the pool stops at 0.
    expect(status(fiveMinutes, [R5, R4]).short).toBe("contradicted");
  });

  it("contradicted: every check still hit after the documented lifetime", () => {
    expect(status(fiveMinutes, [evaluation("held", "direct", "2026-11-01", "c 1/1 · 300: 3/3 · 600: 3/3")]).short).toBe("contradicted");
  });

  it("not_contradicted: held through it and missed after it, or checked only up to it", () => {
    expect(status(fiveMinutes, [L1b, R4])).toEqual({ short: "not_contradicted", long: null, basis: ["measured", "none"] });
    // One missed check of six at 30 minutes on a login holds 30 minutes (5 of 6); nothing was checked between it and 65
    // minutes, so the hour is not contradicted.
    expect(status(docs({ explicit: { ttl: ["5m", "1h"] } }), [K1beta, K1nobeta], LOGIN)).toEqual({ short: null, long: "not_contradicted", basis: ["documented", "measured"] });
    expect(status(fiveMinutes, [evaluation("to-it", "direct", "2026-11-01", "c 1/1 · 150: 3/3")]).short).toBe("not_contradicted");
    // Held at 30 minutes, missed at 65, nothing checked between, beside an hour: the long profile of OpenRouter's Opus.
    const opus = evaluation("an-opus-1h", "direct", "2026-11-04", "c 1/1 · 1800: 3/3 · 3900: 0/3", long1h);
    expect(status(docs({ explicit: { ttl: ["5m", "1h"] } }), [opus])).toEqual({ short: null, long: "not_contradicted", basis: ["documented", "measured"] });
  });

  it("null: nothing documented and nothing measured", () => {
    expect(status(documentedCaching({}), [])).toEqual({ short: null, long: null, basis: ["none", "none"] });
    expect(emptyCacheLifetime().short.documented_status).toBeNull();
  });

  it("null: measured with nothing documented, whatever the measurement", () => {
    expect(status(documentedCaching({}), [H1, H2, X1], LOGIN).short).toBeNull();
    expect(status(docs({ implicit: true }), [D6], LOGIN).short).toBeNull();
  });

  it("null: documented and not measured by a kind that counts, also where the only evaluation counts for no lifetime", () => {
    expect(status(fiveMinutes, [])).toEqual({ short: null, long: null, basis: ["documented", "none"] });
    expect(status(fiveMinutes, [evaluation("control-only", "direct", "2026-11-01", "c 1/1")]).short).toBeNull();
    expect(status(fiveMinutes, [L1b])).toEqual({ short: null, long: null, basis: ["documented", "none"] });
  });

  it("null: documented as not caching (documented_s 0); the measurement is the safe value", () => {
    const caches = evaluation("caches-after-all", "direct", "2026-11-01", "c 1/1 · 300: 3/3 · 600: 3/3");
    const cold = evaluation("cold", "direct", "2026-11-01", "c 0/1 · 300: 0/3");
    for (const [run, safe] of [[caches, 600], [cold, 0]] as const) {
      const record = lifetimeOf(docs(false), [run]);
      expect(record.short).toMatchObject({ safe_s: safe, basis: "measured", documented_s: 0, measured_s: safe, documented_status: null });
      expect(lifetimeRuleBreaks(record, [run], docs(false).documented)).toEqual([]);
    }
  });
});

describe("cacheLifetime: the rules", () => {
  const twoMinutes = (id: string, client: string, text: string, more: Partial<CacheEvaluation> = {}) => evaluation(id, client, "2026-11-01", text, more);

  it("orders the list: profile, documented before measured, no lifetime asked first, then by seconds, value and client", () => {
    const runs = [
      twoMinutes("l-24h-b", "direct", "c 1/1 · 600: 3/3", long24h),
      twoMinutes("l-1h-z", "zed", "c 1/1 · 600: 3/3", long1h),
      twoMinutes("l-1h-a", "alpha", "c 1/1 · 600: 3/3", long1h),
      twoMinutes("l-60m", "alpha", "c 1/1 · 600: 3/3", { retention_profile: "long", parameter: "cache_control.ttl", value: "60m" }),
      twoMinutes("s-5m", "direct", "c 1/1 · 300: 3/3", { parameter: "cache_control.ttl", value: "5m" }),
      twoMinutes("s-none-b", "direct", "c 1/1 · 300: 3/3"),
      twoMinutes("s-none-a", "alpha", "c 1/1 · 300: 3/3"),
    ];
    const documented = docs({ implicit: { ttl: ["1h"] }, explicit: { ttl: ["5m", "1h"] } });
    const record = lifetimeOf(documented, runs);
    expect(record.lifetimes.map((item) => [item.retention_profile, item.basis, item.mode ?? item.value, item.client])).toEqual([
      ["short", "documented", "explicit", null],
      ["short", "measured", null, "alpha"],
      ["short", "measured", null, "direct"],
      ["short", "measured", "5m", "direct"],
      ["long", "documented", "implicit", null],
      ["long", "documented", "explicit", null],
      ["long", "measured", "1h", "alpha"],
      ["long", "measured", "1h", "zed"],
      ["long", "measured", "60m", "alpha"],
      ["long", "measured", "24h", "direct"],
    ]);
    expect(lifetimeRuleBreaks(record, runs, documented.documented)).toEqual([]);
  });

  it("makes two items of two settings in one profile, and the lowest of them is the profile's, with its pool's counts", () => {
    const runs = [twoMinutes("a", "direct", "c 1/1 · 3600: 3/3 · 7200: 0/3", long1h), twoMinutes("b", "direct", "c 1/1 · 3600: 3/3 · 43200: 3/3", long24h)];
    const record = lifetimeOf(documentedCaching({}), runs);
    expect(record.lifetimes.map((item) => [item.value, item.lifetime_s])).toEqual([["1h", 3600], ["24h", 43200]]);
    expect(record.long).toMatchObject({ safe_s: 3600, basis: "measured", measured_s: 3600, clients: 1, evaluations: 1, checks: 7, hits: 4, first_miss_s: 7200 });
    expect(record.short).toEqual(NOTHING);
  });

  it("leaves an evaluation that does not count out of every item; it says nothing about how long", () => {
    const runs = [twoMinutes("control-only", "direct", "c 1/1"), twoMinutes("empty", "direct", ""), twoMinutes("timed", "other", "c 1/1 · 300: 3/3")];
    const record = lifetimeOf(documentedCaching({}), runs);
    expect(record.lifetimes.flatMap((item) => item.evaluation_ids)).toEqual(["timed"]);
    expect(record.short).toMatchObject({ safe_s: 300, clients: 1, evaluations: 1 });
    expect(lifetimeRuleBreaks(record, runs, documentedCaching({}).documented)).toEqual([]);
    // With only such evaluations, the profile is not measured.
    expect(lifetimeOf(documentedCaching({}), runs.slice(0, 2))).toEqual(emptyCacheLifetime());
  });

  it("combines two evaluations of one client with different ages: the item by the minimum, the profile by the pooled checks", () => {
    const early = twoMinutes("early", "direct", "c 1/1 · 120: 3/3");
    const late = twoMinutes("late", "direct", "c 1/1 · 300: 3/3 · 900: 3/3 · 1800: 1/3");
    const record = lifetimeOf(documentedCaching({}), [early, late]);
    expect(record.lifetimes).toEqual([
      measuredOf({ client: "direct", date: "2026-11-01", lifetime_s: 120, evaluation_ids: ["early", "late"], checks: 14, hits: 12, tested_from_s: 120, first_miss_s: 1800, results: results("c 2/2 · 120: 3/3 · 300: 3/3 · 900: 3/3 · 1800: 1/3") }),
    ]);
    // The item keeps the minimum of its evaluations, 120; the profile's value is read off the summed checks: 900.
    expect(record.short).toMatchObject({ safe_s: 900, measured_s: 900, first_miss_s: 1800, tested_from_s: 120, evaluations: 2, checks: 14, hits: 12 });
    expect(lifetimeRuleBreaks(record, [early, late], documentedCaching({}).documented)).toEqual([]);
  });

  it("is contradicted by one evaluation of a client, though the item's sum is exactly half", () => {
    const hits = twoMinutes("hits", "direct", "c 1/1 · 150: 3/3 · 300: 3/3");
    const misses = twoMinutes("misses", "direct", "c 1/1 · 150: 0/3 · 300: 0/3");
    const documented = docs({ explicit: { ttl: ["5m"] } });
    const record = lifetimeOf(documented, [hits, misses]);
    expect(record.lifetimes[1]!.results).toEqual(results("c 2/2 · 150: 3/6 · 300: 3/6"));
    expect(record.short).toEqual({ safe_s: 0, basis: "measured", source: "providers.dev", date: "2026-11-01", documented_s: 300, measured_s: 0, documented_status: "contradicted", clients: 1, evaluations: 2, checks: 14, hits: 8, checks_inside: 14, hits_inside: 8, tested_from_s: 150, first_miss_s: 150 });
    expect(lifetimeRuleBreaks(record, [hits, misses], documented.documented)).toEqual([]);
  });

  it("is raised by hits beyond the documented lifetime: the measured value, which contradicts it", () => {
    const run = twoMinutes("long-hit", "direct", "c 1/1 · 300: 3/3 · 3600: 3/3 · 7200: 3/3");
    const documented = docs({ explicit: { ttl: ["5m"] } });
    const record = lifetimeOf(documented, [run]);
    expect(record.short).toMatchObject({ safe_s: 7200, basis: "measured", source: "providers.dev", documented_s: 300, measured_s: 7200, documented_status: "contradicted", checks_inside: 4, hits_inside: 4 });
    expect(lifetimeRuleBreaks(record, [run], documented.documented)).toEqual([]);
  });

  it("puts what was measured before an entry documented as not caching, and keeps the documented 0 beside it", () => {
    const run = twoMinutes("caches-after-all", "direct", "c 1/1 · 300: 3/3 · 600: 3/3");
    const documented = docs(false);
    const record = lifetimeOf(documented, [run]);
    expect(record.short).toEqual({ safe_s: 600, basis: "measured", source: "providers.dev", date: "2026-11-01", documented_s: 0, measured_s: 600, documented_status: null, clients: 1, evaluations: 1, checks: 7, hits: 7, checks_inside: 1, hits_inside: 1, tested_from_s: 300, first_miss_s: null });
    expect(record.long).toEqual(profileOf({ safe_s: 0, basis: "documented", source: "models.dev", date: "2026-11-15", documented_s: 0 }));
    expect(record.lifetimes.map((item) => [item.retention_profile, item.basis, item.lifetime_s])).toEqual([["short", "documented", 0], ["short", "measured", 600], ["long", "documented", 0]]);
    expect(lifetimeRuleBreaks(record, [run], documented.documented)).toEqual([]);
  });

  it("takes the source and date of the documented item the safe value is", () => {
    const sourceOf = (mode: CacheMode | null) => (mode === "implicit" ? { source: "providers.dev" as const, date: "2026-11-02" } : IMPORT);
    const documented = docs({ implicit: { ttl: ["5m"] }, explicit: { ttl: ["5m"] } });
    const record = lifetimeOf(documented, [], sourceOf);
    expect(record.short).toMatchObject({ safe_s: 300, basis: "documented", source: "providers.dev", date: "2026-11-02" });
    expect(lifetimeRuleBreaks(record, [], documented.documented)).toEqual([]);
  });

  it("leaves an evaluation held back out of every item: it gives no lifetime, not 0", () => {
    const single = twoMinutes("single", "direct", "c 1/1 · 150: 1/1 · 300: 1/1 · 600: 0/1");
    expect(single).toMatchObject({ counts: false, lifetime_s: null, why_not: "thin", thin_ages_s: [150, 300], first_miss_s: 600 });
    expect(evaluationLifetime(single)).toBeNull();
    const record = lifetimeOf(documentedCaching({}), [single]);
    expect(record).toEqual(emptyCacheLifetime());
    expect(lifetimeRuleBreaks(record, [single], documentedCaching({}).documented)).toEqual([]);
    // A single timed check that missed inside the documented lifetime contradicts it.
    const cold = twoMinutes("cold-single", "direct", "c 1/1 · 150: 0/1");
    expect(lifetimeOf(docs({ explicit: { ttl: ["5m"] } }), [cold]).short).toMatchObject({ safe_s: 0, basis: "measured", documented_status: "contradicted", checks_inside: 2, hits_inside: 1 });
  });

  it("makes one item per client and request setting, and puts only the evaluation that stands in it", () => {
    // Two settings that ask for the same lifetime (with and without a beta header) are two items.
    const beta = twoMinutes("K1-beta", "direct", "c 1/1 · 600: 3/3 · 1800: 2/3", { ...long1h, request_settings: { ttl: "1h", beta: "extended-cache-ttl" } });
    const nobeta = twoMinutes("K1-nobeta", "direct", "c 1/1 · 600: 3/3 · 1800: 3/3 · 3900: 0/3", { ...long1h, request_settings: { ttl: "1h" } });
    const two = lifetimeOf(documentedCaching({}), [beta, nobeta]);
    const items = two.lifetimes.map((item) => [item.evaluation_ids, item.lifetime_s, item.request_settings]);
    expect(items).toHaveLength(2);
    expect(items).toEqual(expect.arrayContaining([[["K1-nobeta"], 1800, { ttl: "1h" }], [["K1-beta"], 600, { ttl: "1h", beta: "extended-cache-ttl" }]]));
    // Each setting pools alone; the lower pool, the one with the beta header (2 of 3 at 30 minutes), gives the value.
    expect(two.long).toMatchObject({ safe_s: 600, evaluations: 1, checks: 7, first_miss_s: 1800 });
    // Of one setting, the evaluation that stands gives the item; a newer one held back is in none.
    const older = twoMinutes("H1", "codex-cli", "c 1/1 · 150: 3/3 · 300: 3/3 · 900: 1/3", { date: "2026-11-07" });
    const newer = twoMinutes("CX3", "codex-cli", "c 1/1 · 150: 1/1 · 300: 1/1 · 450: 1/1 · 600: 1/3", { date: "2026-11-24" });
    const stood = lifetimeOf(documentedCaching({}), [older, newer], fromImport, LOGIN);
    expect(stood.lifetimes.map((item) => [item.evaluation_ids, item.lifetime_s, item.date])).toEqual([[["H1"], 300, "2026-11-07"]]);
    expect(stood.short).toMatchObject({ safe_s: 300, date: "2026-11-07", evaluations: 1 });
    expect(lifetimeRuleBreaks(stood, [older, newer], documentedCaching({}).documented, LOGIN)).toEqual([]);
    // An evaluation that counts and does not stand (a newer one of its setting replaced it) is in no item either.
    const replaced = lifetimeOf(documentedCaching({}), [{ ...older, stands: false }, twoMinutes("H1b", "codex-cli", "c 1/1 · 150: 0/3", { date: "2026-11-08" })], fromImport, LOGIN);
    expect(replaced.lifetimes.map((item) => item.evaluation_ids)).toEqual([["H1b"]]);
  });

  it("makes one item per parameter: the same client and value sent in two request fields are two items", () => {
    const ttl = twoMinutes("by-ttl", "direct", "c 1/1 · 3600: 3/3", long1h);
    const retention = twoMinutes("by-retention", "direct", "c 1/1 · 1800: 3/3 · 3600: 0/3", { retention_profile: "long", parameter: "prompt_cache_retention", value: "1h" });
    const record = lifetimeOf(documentedCaching({}), [ttl, retention]);
    expect(record.lifetimes.map((item) => [item.parameter, item.value, item.client, item.evaluation_ids, item.lifetime_s])).toEqual([
      ["cache_control.ttl", "1h", "direct", ["by-ttl"], 3600],
      ["prompt_cache_retention", "1h", "direct", ["by-retention"], 1800],
    ]);
    expect(record.long).toMatchObject({ safe_s: 1800, clients: 1, evaluations: 1 });
    expect(lifetimeRuleBreaks(record, [ttl, retention], documentedCaching({}).documented)).toEqual([]);
  });

  it("reads the lifetime asked from ttl, prompt_cache_retention and prompt_cache_options.ttl, a non-empty string only", () => {
    expect(lifetimeAsked({ ttl: "1h" })).toEqual({ parameter: "cache_control.ttl", location: "Request body, in each cache_control marker", value: "1h" });
    expect(lifetimeAsked({ prompt_cache_retention: "24h" })).toEqual({ parameter: "prompt_cache_retention", location: "Request body, top level", value: "24h" });
    expect(lifetimeAsked({ prompt_cache_options: { ttl: "12h" } })).toEqual({ parameter: "prompt_cache_options.ttl", location: "Request body, in the prompt_cache_options object", value: "12h" });
    // Not a duration: still what was asked (its profile is long).
    expect(lifetimeAsked({ prompt_cache_options: { ttl: "a while" } })?.value).toBe("a while");
    for (const settings of [undefined, {}, { prompt_cache_options: {} }, { prompt_cache_options: { ttl: 43200 } }, { prompt_cache_options: { ttl: "" } }, { prompt_cache_options: { ttl: null } }, { prompt_cache_options: "12h" }, { prompt_cache_options: ["12h"] }, { "prompt_cache_options.ttl": "12h" }, { ttl: 3600 }] as (JsonObject | undefined)[]) {
      expect(lifetimeAsked(settings)).toBeNull();
    }
    // The setting of the evaluation tool is read first, as before.
    expect(lifetimeAsked({ prompt_cache_options: { ttl: "12h" }, ttl: "1h" })?.parameter).toBe("cache_control.ttl");
  });

  it("writes an evaluation's settings in one line, a setting that is an object as the fields it holds", () => {
    expect(settingsText({ format: "messages", ttl: "1h", prefix_tokens: 2048, session_id: true })).toBe("format=messages, ttl=1h, prefix_tokens=2048, session_id=true");
    expect(settingsText({ prompt_cache_options: { ttl: "12h" } })).toBe("prompt_cache_options.ttl=12h");
    expect(settingsText({ a: { b: { c: 1 }, d: ["x"] }, e: {} })).toBe('a.b.c=1, a.d=["x"], e={}');
    expect(settingsText(undefined)).toBe("");
  });

  it("orders the list in plain character order, whatever the locale, and whatever the order of the input", () => {
    // Ordered by character code: B (66) < a (97) < z (122) < ä (228). A locale orders them a, B, ä, z (en-US) or
    // a, B, z, ä (sv-SE); neither is the order here, and localeCompare is made to fail if anything calls it.
    const runs = [
      twoMinutes("v-a", "direct", "c 1/1 · 600: 3/3", { retention_profile: "long", parameter: "p", value: "a" }),
      twoMinutes("v-ae", "direct", "c 1/1 · 600: 3/3", { retention_profile: "long", parameter: "p", value: "ä" }),
      twoMinutes("v-z", "direct", "c 1/1 · 600: 3/3", { retention_profile: "long", parameter: "p", value: "z" }),
      twoMinutes("v-B", "direct", "c 1/1 · 600: 3/3", { retention_profile: "long", parameter: "p", value: "B" }),
      // Clients in character order too: Zed before alpha.
      twoMinutes("c-alpha", "alpha", "c 1/1 · 300: 3/3"),
      twoMinutes("c-Zed", "Zed", "c 1/1 · 300: 3/3"),
      // One client, one value, two request fields: by parameter.
      twoMinutes("p-z", "direct", "c 1/1 · 600: 3/3", { retention_profile: "long", parameter: "z_field", value: "1h" }),
      twoMinutes("p-a", "direct", "c 1/1 · 600: 3/3", { retention_profile: "long", parameter: "a_field", value: "1h" }),
    ];
    // Two texts of one lifetime in one mode: by the text.
    const documented = docs({ explicit: { ttl: ["60s", "1m", "5m"] } });
    const spy = vi.spyOn(String.prototype, "localeCompare").mockImplementation(() => {
      throw new Error("the order of the lifetime record must not depend on the locale");
    });
    try {
      const record = lifetimeOf(documented, runs);
      expect(record.lifetimes.map((item) => item.documented_as ?? `${item.client}:${item.parameter}:${item.value}`)).toEqual([
        "1m", "60s", "Zed:null:null", "alpha:null:null",
        // Values that are not durations count as 0 seconds and come before 1h; among themselves, by character.
        "5m", "direct:p:B", "direct:p:a", "direct:p:z", "direct:p:ä", "direct:a_field:1h", "direct:z_field:1h",
      ]);
      for (const order of [[...runs].reverse(), [...runs.slice(3), ...runs.slice(0, 3)]]) {
        expect(lifetimeOf(docs({ explicit: { ttl: ["5m", "1m", "60s"] } }), order)).toEqual(record);
      }
    } finally {
      spy.mockRestore();
    }
  });

  it("finds a broken rule", () => {
    const record = lifetimeOf(docs({ explicit: { ttl: ["5m"] } }), [R5]);
    const wrong = { ...record, short: { ...record.short, safe_s: 300, basis: "documented" as const, source: "models.dev" as const, date: "2026-11-15" } };
    expect(lifetimeRuleBreaks(wrong, [R5], docs({ explicit: { ttl: ["5m"] } }).documented)).toContain("short 7 order");
    for (const status of ["not_contradicted", null] as const) {
      const mislabelled = { ...record, short: { ...record.short, documented_status: status } };
      expect(lifetimeRuleBreaks(mislabelled, [R5], docs({ explicit: { ttl: ["5m"] } }).documented)).toEqual(["short 2.5 status"]);
    }
    const unchosen = { ...record, lifetimes: record.lifetimes.map((item) => ({ ...item, chosen: false })) };
    expect(lifetimeRuleBreaks(unchosen, [R5], docs({ explicit: { ttl: ["5m"] } }).documented)).toContain("short 0 chosen");
    expect(lifetimeRuleBreaks(record, [R5, D6], docs({ explicit: { ttl: ["5m"] } }).documented)).toContain("11 cpa-8.0.53/D6");
  });
});
