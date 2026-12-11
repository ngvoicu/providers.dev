// Prompt caching as the API reports it: what is documented, what a request can ask for (retention), and what
// evaluations measured. Everything a page shows about cache evaluations is made here, at build time, and published.
// A page formats these values; it does not add them up, work out a percentage or decide what is supported.
// No dependencies beyond the JSON helpers: this file also runs in the browser.
import { isObject, type Json, type JsonObject } from "./merge.ts";
import { activePool, bindingPool, pooledLifetime } from "./pooled.ts";
import type { ClientKind, EntryAccess } from "./safe.ts";

/**
 * The ages every table of results by age has a column for, in seconds since the prompt was cached: the ladder every
 * evaluation follows (2.5, 5 and 7.5 minutes, then on to 2 hours; 4, 8, 12 and 24 hours where the cache lasts).
 * The control ("at once", age 0) comes before them. Results at other ages are published too, at their exact age.
 */
export const CACHE_AGES_S = [150, 300, 450, 600, 900, 1200, 1500, 1800, 2400, 3000, 3600, 4500, 5400, 7200, 14400, 28800, 43200, 86400] as const;

export type CacheSupport = "yes" | "no" | "unknown";
export type CacheMode = "implicit" | "explicit";
export type Support = "supported" | "unsupported" | "unknown";

export interface CacheModeDocumentation {
  support: Support;
  min_tokens: number | null;
  max_breakpoints: number | null;
  targets: string[] | null;
}

/** Normalized once for both the API and the website. An absent mode remains unknown. */
export interface CacheDocumentation {
  support: Support;
  modes: Record<CacheMode, CacheModeDocumentation>;
}

/**
 * Build only, never published: the documented caching of an entry with the lifetime texts of each mode, as
 * `capabilities.cache.<mode>.ttl` has them (null = no list). The texts are published as the documented items of the
 * lifetime record, and as imported in `capabilities.cache`; nowhere else.
 */
export interface DocumentedCaching {
  documented: CacheDocumentation;
  ttl: Record<CacheMode, string[] | null>;
}
/**
 * Who asked the provider for the lifetime of an evaluation (its `parameter` and `value`): `client`, the client sent it;
 * `proxy`, the proxy the requests went through added it and the client sent none (groundtruth's `added_by_proxy`:
 * on a Claude login, Provimux adds a 1-hour ttl to the cache markers that carry none, on a conversation's ordinary turns
 * while it presents the request as Claude Code's, and from 8.1.8-pmx.4 not on usage credits). Null where no lifetime was
 * asked for.
 */
export type LifetimeAskedBy = "client" | "proxy" | null;

/** short = the cache a request gets without asking for a lifetime, or with the shortest one; long = a longer lifetime it asked for. */
export type RetentionProfile = "short" | "long";
export const RETENTION_PROFILES = ["short", "long"] as const;

export interface CacheResult {
  /** control = the prompt sent again at once, to show it was cached at all; timed = sent again at `age_s`. */
  kind: "control" | "timed";
  /** Seconds since the prompt was cached. 0 for the control. Exact: 450 (7.5 min) is never folded into 600. */
  age_s: number;
  /** Re-sends served from the cache. */
  hits: number;
  /** Re-sends made. Always at least 1: an age nobody checked has no result. */
  checks: number;
  /** hits / checks, in percent, two decimals. */
  hit_rate_pct: number;
}

export interface CacheEvaluation {
  id: string;
  route: string;
  route_label: string;
  client: string;
  client_label: string;
  date: string;
  /** What the evaluation's requests were sent with, as recorded: format, reasoning effort, lifetime and so on. */
  request_settings: JsonObject;
  retention_profile: RetentionProfile;
  parameter: string | null;
  value: string | null;
  /** Who put that lifetime into the requests: the client, or the proxy they went through. Null = none was asked for. Since 1.8.0. */
  asked_by: LifetimeAskedBy;
  results: CacheResult[];
  /** Checks left out because they ran too late for their age. Null = the evaluation does not record it. */
  late_excluded: number | null;
  note: string | null;
  /** The raw result. */
  source: string;
  /** The kind of the client (design/sources-side-by-side.md, 2.3). Null = the client has none: the evaluation feeds no safe value. */
  client_kind: ClientKind | null;
  /** What sent the requests, with versions, as the raw result records them. Since 1.7.0. */
  tools: EvaluationTools;
  // How the evaluation counts, as the measurements file gives it (groundtruth's counting rules). Since 1.15.0.
  /** The evaluation gives a lifetime (0 is one). False: it is held back (`why_not`). */
  counts: boolean;
  /** Its lifetime in seconds: the oldest age through which every check hit, the control first. Null exactly when it does not count. */
  lifetime_s: number | null;
  /** The age of its first miss; 0 = the control. Null = no miss. */
  first_miss_s: number | null;
  /** The youngest timed age it checked on time. Null = none. */
  tested_from_s: number | null;
  /** Why it gives no lifetime: `thin`, too few on-time checks at its youngest ages; `no_timed_check`, a control that hit and no age. Null where it counts. */
  why_not: EvaluationWhyNot | null;
  /** Ages with too few on-time checks, all served from the cache: above its lifetime and below its first miss, or those it was held back for. */
  thin_ages_s: number[];
  /** A documented lifetime it never checked, where it was warm below it and not above it. Null = none. */
  unchecked_documented_age_s: number | null;
  /** [lifetime, next age checked] where that age is more than `sparse_ratio` times the lifetime. Null = no such jump. */
  unchecked_between_s: number[] | null;
  /** Its request setting (`request_settings` and what the proxy added, whole), as 12 hex digits. One row per client and setting. */
  setting_id: string;
  /** It gives its setting's lifetime: the newest evaluation of its access method, client, model and setting that counts. */
  stands: boolean;
  /** The fields of `request_settings` the proxy added, which the client did not send (groundtruth's `added_by_proxy`); {} = none. With `request_settings`, the whole setting. */
  added_by_proxy: JsonObject;
  /** The size of the prompt it cached, in tokens, as the results repository establishes it. Null = not established. Since 1.29.0. */
  prompt_tokens: number | null;
  /**
   * Whether this run meets the owner's bar, as the measurements file labels it, with its own reasons in the file's
   * words. Null = the file states none. Since 1.29.0; on an entry's evaluations, not in /api/v1/evaluations/cache.
   */
  proof: EvaluationProof | null;
}

/** The label of one run (groundtruth's `proof` of the run): met, and why not. Since 1.29.0. */
export interface EvaluationProof {
  /** The run meets the bar. True exactly when `reasons` is empty. */
  met: boolean;
  /** Why not, each `code: words` as the measurements file gives it, in its order; empty exactly when `met`. */
  reasons: string[];
}

/** A client a proof names: its public id and label, as on the evaluations. */
export interface ProofClient {
  client: string;
  client_label: string;
}

/**
 * Build only, never published: the proof of one run as the measurements file gives it (groundtruth's docs/proof.md),
 * its clients named. Whether the run's value meets the owner's bar: measured, through each client people use on the
 * route, recent and through a current gateway with the versions recorded, at the realistic prompt size, by the counting
 * rules. The site decides none of it again; the lifetime record publishes it per value (`LifetimeProof`).
 */
export interface CacheProof {
  /** The value meets the bar. True exactly when `reasons` is empty. */
  met: boolean;
  /** The clients people use on the route that have a run of the value meeting the bar by itself. */
  clients_present: ProofClient[];
  /** Those that have none. */
  clients_missing: ProofClient[];
  /** Clients the bar cannot ask for on this value, and why, in the measurements file's words. Empty = none. */
  not_applicable: (ProofClient & { why: string })[];
  /** Why not, each `code: words` as the measurements file words it; empty exactly when `met`. */
  reasons: string[];
}

/**
 * The proof of one measured value of an entry: its access method, model and the lifetime its requests asked for (none
 * asked is the default), over the entry's evaluations of it. Since 1.29.0.
 */
export interface LifetimeProof {
  retention_profile: RetentionProfile;
  route: string;
  route_label: string;
  /** The request field that asked for the lifetime. Null = none was asked for. */
  parameter: string | null;
  /** The value sent in it. Null together with `parameter`. */
  value: string | null;
  /** True where an evaluation of the value meets the bar (`met_by`). False where none does. */
  met: boolean;
  /** The evaluations of the value that meet the bar. Empty = none. */
  met_by: string[];
  clients_present: ProofClient[];
  clients_missing: ProofClient[];
  not_applicable: (ProofClient & { why: string })[];
  /** The entry's evaluations of the value, newest first, then by id. Each carries its own label and reasons (`proof`). */
  evaluation_ids: string[];
}

export type EvaluationWhyNot = "thin" | "no_timed_check";

/** The tools of an evaluation and their versions, as the measurements file gives them; null = not recorded. */
export interface EvaluationTools {
  /** groundtruth's probe, for plain requests. */
  probe: string | null;
  /** The vendor's own client's version. Since 1.9.0. */
  client: string | null;
  pi: string | null;
  /** The name of Pi's extension that reached the proxy: pi-provimux, or before it pi-cliproxyapi-provider. Since 1.9.0. */
  pi_extension: string | null;
  pi_provimux: string | null;
  provimux: string | null;
  /** CLIProxyAPI's version, where the proxy was CLIProxyAPI before it became Provimux. Since 1.9.0. */
  cliproxyapi: string | null;
  /** How Pi talked to Provimux, for example sse. */
  transport: string | null;
  /** Pi's cache warming setting, for example off. */
  cache_warming: string | null;
}

export interface RetentionEvidence {
  kind: "documented" | "measured";
  url: string;
  /** Null where the source carries no date. */
  date: string | null;
  note: string;
}

/** What a request can do about the cache lifetime on this entry. The same fields on every entry. */
export interface CacheRetention {
  /** supported = the access method accepts a lifetime from the request; unsupported = it does not; unknown = no source says. */
  support: "supported" | "unsupported" | "unknown";
  /** The request field, and where in the request it goes. Null = not known. */
  parameter: { name: string; location: string } | null;
  /** Values explicitly confirmed by the evidence. Sending a value is not confirmation. Null = not known. */
  accepted_values: string[] | null;
  /** The lifetime a request gets when it leaves the parameter out. Null = not known. */
  default: string | null;
  /** Which value gives which profile. A null value = leave the parameter out. Empty = not known. */
  profiles: { profile: RetentionProfile; value: string | null }[];
  /** Restrictions: a client, a protocol, a header. */
  conditions: string[];
  evidence: RetentionEvidence[];
}

/** `providers_dev.cache` of an entry. */
export interface EntryCache {
  documented: CacheDocumentation;
  retention: CacheRetention;
  /** Every lifetime known for the entry, documented or measured, and the safe value of each retention profile. */
  lifetime: CacheLifetimeRecord;
  evaluations: CacheEvaluation[];
  /** What the measurements file states of the entry's cache beyond its evaluations, in its own words. Since 1.14.0. */
  findings: CacheFinding[];
}

/**
 * A statement of the measurements file about an entry's cache, in its words (groundtruth's observed.json), with the
 * runs it rests on. no_cached_tokens: a vendor's own client reported no cached token on any reply of these runs, so
 * they measured nothing and are no evaluation (groundtruth leaves them out); served_lifetime: the one lifetime the
 * provider serves the model with, read from these cache runs of the entry's model, older ones of a client included. Since 1.14.0.
 */
export interface CacheFinding {
  kind: "no_cached_tokens" | "served_lifetime";
  retention_profile: RetentionProfile;
  /** The statement, as the measurements file words it, its first letter a capital. */
  text: string;
  /** served_lifetime: the lifetime in seconds. Null on no_cached_tokens. */
  lifetime_s: number | null;
  /** no_cached_tokens: the client whose runs reported no cached token. Null on served_lifetime. */
  client: string | null;
  client_label: string | null;
  /** The runs, newest first, then by id. */
  runs: CacheFindingRun[];
}

/** A run a finding rests on: its id, date, client and raw result. */
export interface CacheFindingRun {
  id: string;
  date: string;
  client: string;
  client_label: string;
  source: string;
}

/** Who a lifetime is from: models.dev's documentation as imported, or providers.dev (a correction, an added entry, a measurement). */
export type LifetimeSource = "providers.dev" | "models.dev";
/** Who a safe lifetime is from, as the record names it: a measured one is providers.dev's. Since 1.4.0 also pi.dev. */
export type SafeLifetimeSource = LifetimeSource | "provider-docs" | "pi.dev";

/**
 * One lifetime of an entry: documented by a source, or measured for one client with one retention setting. One shape
 * for both kinds; a key that does not apply to the kind is null, 0 or [].
 */
export interface CacheLifetimeItem {
  retention_profile: RetentionProfile;
  basis: "measured" | "documented";
  source: LifetimeSource;
  /** Documented: the import date (models.dev) or the newest evidence date (providers.dev). Measured: the newest of its evaluations. */
  date: string | null;
  /** Documented: the lifetime in seconds, 0 on the "does not cache" item. Measured: the oldest age through which every check of every one of its evaluations hit, 0 = none. */
  lifetime_s: number;
  // what a documented item has; null on a measured one
  mode: CacheMode | null;
  documented_as: string | null;
  // what a measured item has; null, 0 or [] on a documented one
  client: string | null;
  client_label: string | null;
  parameter: string | null;
  value: string | null;
  /** Measured: who asked for that lifetime, as on its evaluations. Null on a documented item. Since 1.8.0. */
  asked_by: LifetimeAskedBy;
  /** Measured: the request setting of its evaluations (`setting_id`). Null on a documented item. Since 1.15.0. */
  setting_id: string | null;
  /** Measured: that setting, as its evaluations' `request_settings`. Null on a documented item. Since 1.15.0. */
  request_settings: JsonObject | null;
  /** Measured: what the proxy added to that setting, as its evaluations' `added_by_proxy`; {} = nothing. Null on a documented item. Since 1.15.0. */
  added_by_proxy: JsonObject | null;
  evaluations: number;
  evaluation_ids: string[];
  checks: number;
  hits: number;
  tested_from_s: number | null;
  first_miss_s: number | null;
  results: CacheResult[] | null;
  /** Measured: the kind of its client. Null on a documented item, and for a client without a kind. */
  client_kind: ClientKind | null;
  /**
   * True where the item is measured and one of its evaluations is in an active pool of its profile (`activePool`,
   * src/core/pooled.ts), of whatever request setting: the measured lifetime comes from the lowest of those pools
   * (`bindingPool`), so a chosen item of another setting feeds no check into it. False on every other.
   */
  chosen: boolean;
}

/**
 * Whether the measurement that counts contradicts a profile's documented lifetime (design/sources-side-by-side.md,
 * 2.5). Set only where a lifetime above 0 is documented and a kind that counts measured one.
 */
export type DocumentedStatus = "contradicted" | "not_contradicted";

/** The safe lifetime of an entry for one retention profile, and what it was chosen from. */
export interface SafeLifetime {
  /** Seconds a cached prompt can be relied on: the safe value of `safe.cache_short` or `safe.cache_long`, copied by `mirror`. Null = not known. */
  safe_s: number | null;
  basis: "measured" | "documented" | "none";
  source: SafeLifetimeSource | null;
  date: string | null;
  documented_s: number | null;
  measured_s: number | null;
  /** Null where nothing above 0 is documented or nothing is measured. */
  documented_status: DocumentedStatus | null;
  clients: number;
  evaluations: number;
  checks: number;
  hits: number;
  checks_inside: number | null;
  hits_inside: number | null;
  tested_from_s: number | null;
  first_miss_s: number | null;
}

/** `providers_dev.cache.lifetime` of an entry and `cache_lifetime` of a summary. */
export interface CacheLifetimeRecord {
  short: SafeLifetime;
  long: SafeLifetime;
  lifetimes: CacheLifetimeItem[];
  /** The proof of each value measured on the entry whose evaluations carry one, short first, then by the lifetime asked. Since 1.29.0. */
  proofs: LifetimeProof[];
}

const UNIT_SECONDS: Record<string, number> = { ms: 0.001, s: 1, m: 60, h: 3600, d: 86400 };

/** "5m" -> 300. Returns undefined for anything that is not a models.dev duration. */
export function durationSeconds(value: unknown): number | undefined {
  const match = typeof value === "string" ? /^(\d+)(ms|s|m|h|d)$/.exec(value) : null;
  if (!match) return undefined;
  return Number(match[1]) * (UNIT_SECONDS[match[2] as string] as number);
}

export interface CacheFacts {
  cache: CacheSupport;
  cache_modes: CacheMode[];
  cache_mode_support: Record<CacheMode, Support>;
}

/** The lifetime texts of a mode of `capabilities.cache`, strings only. Null = no list. */
function ttlTexts(model: JsonObject, mode: CacheMode): string[] | null {
  const capabilities = isObject(model.capabilities) ? model.capabilities : {};
  const value = isObject(capabilities.cache) ? capabilities.cache[mode] : undefined;
  const ttl = isObject(value) ? value.ttl : undefined;
  return Array.isArray(ttl) ? ttl.filter((item): item is string => typeof item === "string") : null;
}

/** The documented caching of an entry with its lifetime texts, for the build (`DocumentedCaching`). */
export function documentedCaching(model: JsonObject): DocumentedCaching {
  return { documented: documentedCache(model), ttl: { implicit: ttlTexts(model, "implicit"), explicit: ttlTexts(model, "explicit") } };
}

/** Missing fields stay unknown, including a mode omitted from an otherwise populated cache object. */
export function documentedCache(model: JsonObject): CacheDocumentation {
  const capabilities = isObject(model.capabilities) ? model.capabilities : {};
  const cache = capabilities.cache;
  const mode = (name: CacheMode): CacheModeDocumentation => {
    const value = isObject(cache) ? cache[name] : undefined;
    const support = cache === false || value === false ? "unsupported" : value === true || isObject(value) ? "supported" : "unknown";
    const detail = isObject(value) ? value : {};
    return {
      support,
      min_tokens: typeof detail.min_tokens === "number" ? detail.min_tokens : null,
      max_breakpoints: typeof detail.max_breakpoints === "number" ? detail.max_breakpoints : null,
      targets: Array.isArray(detail.targets) ? detail.targets.filter((item): item is string => typeof item === "string") : null,
    };
  };
  const modes = { implicit: mode("implicit"), explicit: mode("explicit") };
  const states = Object.values(modes).map((item) => item.support);
  return { support: states.includes("supported") ? "supported" : states.every((state) => state === "unsupported") ? "unsupported" : "unknown", modes };
}

/** The compact API fields are a projection of the full entry's published documentation. */
export function cacheFacts(documented: CacheDocumentation): CacheFacts {
  return {
    cache: documented.support === "supported" ? "yes" : documented.support === "unsupported" ? "no" : "unknown",
    cache_modes: (["implicit", "explicit"] as const).filter((mode) => documented.modes[mode].support === "supported"),
    cache_mode_support: { implicit: documented.modes.implicit.support, explicit: documented.modes.explicit.support },
  };
}

/**
 * The documented lifetimes of an entry in whole seconds (`lifetimeSeconds`), one per text of a supported mode's `ttl`
 * that converts, with the mode and the text. The one place the record reads documented lifetimes from.
 */
function documentedSeconds(caching: DocumentedCaching): { mode: CacheMode; text: string; seconds: number }[] {
  const found: { mode: CacheMode; text: string; seconds: number }[] = [];
  for (const mode of ["implicit", "explicit"] as const) {
    if (caching.documented.modes[mode].support !== "supported") continue;
    for (const text of caching.ttl[mode] ?? []) {
      const seconds = lifetimeSeconds(text);
      if (seconds !== undefined) found.push({ mode, text, seconds });
    }
  }
  return found;
}

/** The shortest documented lifetime of an entry in whole seconds: what its short documented items carry. Null = none. */
function shortestDocumentedS(caching: DocumentedCaching): number | null {
  const found = documentedSeconds(caching);
  return found.length > 0 ? Math.min(...found.map((item) => item.seconds)) : null;
}

/**
 * The evaluation settings that ask for a cache lifetime, and the request field each one stands for. `path` is where
 * the setting is in the evaluation's settings, as the request body has it, one key per level.
 * `ttl` is how the evaluation tool names the lifetime of a cache marker (Anthropic's); `prompt_cache_options.ttl` is
 * OpenAI's minimum cache lifetime for a request (`{"prompt_cache_options": {"ttl": "12h"}}`).
 */
const LIFETIME_SETTINGS: readonly { path: readonly string[]; name: string; location: string }[] = [
  { path: ["ttl"], name: "cache_control.ttl", location: "Request body, in each cache_control marker" },
  { path: ["prompt_cache_retention"], name: "prompt_cache_retention", location: "Request body, top level" },
  { path: ["prompt_cache_options", "ttl"], name: "prompt_cache_options.ttl", location: "Request body, in the prompt_cache_options object" },
];

/**
 * The lifetime an evaluation's requests asked for. Null = none: they left it to the provider. Only a non-empty string
 * asks; a setting of any other type is read as not there, whichever field it is.
 */
export function lifetimeAsked(settings: JsonObject | undefined): { parameter: string; location: string; value: string } | null {
  for (const field of LIFETIME_SETTINGS) {
    const value = settingAt(settings, field.path);
    if (typeof value === "string" && value) return { parameter: field.name, location: field.location, value };
  }
  return null;
}

function settingAt(settings: JsonObject | undefined, path: readonly string[]): Json | undefined {
  let value: Json | undefined = settings;
  for (const key of path) value = isObject(value) ? value[key] : undefined;
  return value;
}

/**
 * Who asked for the lifetime `lifetimeAsked` reads from the settings: the proxy, where the fields the proxy added
 * (`added`, groundtruth's `added_by_proxy`) hold the same value at the same place; else the client. Null where none
 * was asked for.
 */
/** Where in the settings the request field `parameter` (one of LIFETIME_SETTINGS) is, one key per level. Null = not one of them. */
export function lifetimeSettingPath(parameter: string | null): readonly string[] | null {
  return LIFETIME_SETTINGS.find((field) => field.name === parameter)?.path ?? null;
}

export function lifetimeAskedBy(settings: JsonObject | undefined, added: JsonObject | undefined): LifetimeAskedBy {
  const asked = lifetimeAsked(settings);
  if (!asked) return null;
  const field = LIFETIME_SETTINGS.find((item) => item.name === asked.parameter)!;
  return settingAt(added, field.path) === asked.value ? "proxy" : "client";
}

/**
 * No lifetime asked, or one that comes in whole seconds (`lifetimeSeconds`) to the shortest lifetime the entry
 * documents: short. Any other lifetime asked, one that does not convert included: long. Decided in seconds, so the
 * way a lifetime is written (`60s`, `1m`) and the order of the documented texts do not matter.
 */
export function profileOf(value: string | null, model: JsonObject): RetentionProfile {
  if (value === null) return "short";
  const asked = lifetimeSeconds(value);
  return asked !== undefined && asked === shortestDocumentedS(documentedCaching(model)) ? "short" : "long";
}

/** hits of checks as one result. The percentage is worked out here and nowhere else. */
export function cacheResult(kind: CacheResult["kind"], ageS: number, hits: number, checks: number): CacheResult {
  return { kind, age_s: ageS, hits, checks, hit_rate_pct: Math.round((hits / checks) * 10000) / 100 };
}

/** Results of several evaluations added up, age by age. Ages stay exact; the control comes first. */
export function addResults(lists: readonly (readonly CacheResult[])[]): CacheResult[] {
  const sums = new Map<string, { kind: CacheResult["kind"]; age_s: number; hits: number; checks: number }>();
  for (const list of lists) {
    for (const item of list) {
      const key = `${item.kind}:${item.age_s}`;
      const sum = sums.get(key) ?? { kind: item.kind, age_s: item.age_s, hits: 0, checks: 0 };
      sum.hits += item.hits;
      sum.checks += item.checks;
      sums.set(key, sum);
    }
  }
  return [...sums.values()]
    .sort((a, b) => (a.kind === b.kind ? a.age_s - b.age_s : a.kind === "control" ? -1 : 1))
    .map((sum) => cacheResult(sum.kind, sum.age_s, sum.hits, sum.checks));
}

// ---- The cache lifetime record: every lifetime of an entry in one list, and the safe value of each profile.
// Worked out once, in the data build, from the documented caching and the published evaluations; a page prints it.

/** What one evaluation shows about how long its cache held. */
export interface EvaluationLifetime {
  /** The oldest age through which every check hit, the control included. 0 = none. */
  safe_s: number;
  /** The age of the first result that was not a full hit. 0 = the control missed. Null = no miss. */
  first_miss_s: number | null;
  /** The youngest timed age checked. Null = no timed check. */
  tested_from_s: number | null;
}

/**
 * The lifetime one evaluation gives, as the measurements file decided it (groundtruth's counting rules): its
 * `lifetime_s`, first miss and youngest age. Null = it does not count (`counts` false): it is held back, or it says
 * that a prompt is cached and nothing about how long. Nothing is walked here.
 */
export function evaluationLifetime(evaluation: CacheEvaluation): EvaluationLifetime | null {
  if (!evaluation.counts || evaluation.lifetime_s === null) return null;
  return { safe_s: evaluation.lifetime_s, first_miss_s: evaluation.first_miss_s, tested_from_s: evaluation.tested_from_s };
}

/** The evaluation gives its setting's lifetime: it counts, and it is the one of its setting that stands. */
export const givesLifetime = (evaluation: CacheEvaluation): boolean => evaluation.counts && evaluation.stands;

const documentedItem = (profile: RetentionProfile, lifetime: number, mode: CacheMode | null, text: string | null, from: { source: LifetimeSource; date: string | null }): CacheLifetimeItem => ({
  retention_profile: profile,
  basis: "documented",
  source: from.source,
  date: from.date,
  lifetime_s: lifetime,
  mode,
  documented_as: text,
  client: null,
  client_label: null,
  parameter: null,
  value: null,
  asked_by: null,
  setting_id: null,
  request_settings: null,
  added_by_proxy: null,
  evaluations: 0,
  evaluation_ids: [],
  checks: 0,
  hits: 0,
  tested_from_s: null,
  first_miss_s: null,
  results: null,
  client_kind: null,
  chosen: false,
});

/**
 * The documented items of an entry: one per text of a supported mode's `ttl` that is a duration, `short` for the
 * shortest lifetime documented over both modes and `long` for every other; or, where the entry is documented as not
 * caching, one item of 0 seconds per profile. `sourceOf` names the source and date of a mode's lifetimes (null = the
 * "does not cache" item). Ordered by profile, then seconds, implicit before explicit, then the text in character order.
 */
export function documentedItems(caching: DocumentedCaching, sourceOf: (mode: CacheMode | null) => { source: LifetimeSource; date: string | null }): CacheLifetimeItem[] {
  if (caching.documented.support === "unsupported") {
    const from = sourceOf(null);
    return RETENTION_PROFILES.map((profile) => documentedItem(profile, 0, null, null, from));
  }
  const found = documentedSeconds(caching);
  const shortest = shortestDocumentedS(caching);
  if (shortest === null) return [];
  const sources = new Map<CacheMode, { source: LifetimeSource; date: string | null }>();
  const from = (mode: CacheMode) => sources.get(mode) ?? sources.set(mode, sourceOf(mode)).get(mode)!;
  return found
    .map((item) => documentedItem(item.seconds === shortest ? "short" : "long", item.seconds, item.mode, item.text, from(item.mode)))
    .sort((a, b) => profileRank(a.retention_profile) - profileRank(b.retention_profile) || a.lifetime_s - b.lifetime_s || modeRank(a.mode) - modeRank(b.mode) || byCharacters(a.documented_as, b.documented_as));
}

/**
 * A documented lifetime text in whole seconds: a duration (`durationSeconds`) of at least one whole second. Anything
 * else (a range, words, a fraction of a second such as `500ms`, a lifetime of 0) is no documented lifetime: it makes no
 * item and the build reports it. Nothing is rounded.
 */
export function lifetimeSeconds(text: string): number | undefined {
  const seconds = durationSeconds(text);
  return seconds !== undefined && Number.isInteger(seconds) && seconds > 0 ? seconds : undefined;
}

/** Plain character (UTF-16 code unit) order, null first: the same on every machine, whatever its locale. */
export const byCharacters = (a: string | null, b: string | null): number => (a === b ? 0 : a === null ? -1 : b === null ? 1 : a < b ? -1 : 1);

const profileRank = (profile: RetentionProfile): number => (profile === "short" ? 0 : 1);
const modeRank = (mode: CacheMode | null): number => (mode === "implicit" ? 0 : 1);
const lowest = (values: readonly (number | null)[]): number | null => {
  const known = values.filter((value): value is number => value !== null);
  return known.length > 0 ? Math.min(...known) : null;
};
const newest = (dates: readonly (string | null)[]): string | null => dates.filter((date): date is string => date !== null).sort().at(-1) ?? null;

const emptySafeLifetime = (): SafeLifetime => ({
  safe_s: null,
  basis: "none",
  source: null,
  date: null,
  documented_s: null,
  measured_s: null,
  documented_status: null,
  clients: 0,
  evaluations: 0,
  checks: 0,
  hits: 0,
  checks_inside: null,
  hits_inside: null,
  tested_from_s: null,
  first_miss_s: null,
});

/** The lifetime record of an entry nothing is known about: both profiles null, an empty list. */
export function emptyCacheLifetime(): CacheLifetimeRecord {
  return { short: emptySafeLifetime(), long: emptySafeLifetime(), lifetimes: [], proofs: [] };
}

/**
 * One measured item: the evaluations that stand for one profile, one setting and one client, combined by the minimum.
 * As a rule one: one evaluation stands per access method, client, model and setting.
 * Every key taken from one member is part of the group's key, or a function of it: the label of a public client id is
 * one (`MeasurementLabels`), so the item does not depend on which evaluation comes first.
 */
function measuredItem(members: readonly { evaluation: CacheEvaluation; lifetime: EvaluationLifetime }[]): CacheLifetimeItem {
  const first = members[0]!.evaluation;
  const results = addResults(members.map((member) => member.evaluation.results));
  return {
    retention_profile: first.retention_profile,
    basis: "measured",
    source: "providers.dev",
    date: newest(members.map((member) => member.evaluation.date)),
    lifetime_s: Math.min(...members.map((member) => member.lifetime.safe_s)),
    mode: null,
    documented_as: null,
    client: first.client,
    client_label: first.client_label,
    parameter: first.parameter,
    value: first.value,
    asked_by: first.asked_by,
    setting_id: first.setting_id,
    request_settings: first.request_settings,
    added_by_proxy: first.added_by_proxy,
    evaluations: members.length,
    evaluation_ids: members.map((member) => member.evaluation.id).sort(),
    checks: results.reduce((sum, result) => sum + result.checks, 0),
    hits: results.reduce((sum, result) => sum + result.hits, 0),
    tested_from_s: lowest(members.map((member) => member.lifetime.tested_from_s)),
    first_miss_s: lowest(members.map((member) => member.lifetime.first_miss_s)),
    results,
    client_kind: first.client_kind,
    chosen: false,
  };
}

/**
 * The cache lifetime record of an entry: the documented items, a measured item per client and request setting, in
 * one ordered list, each measured item marked `chosen` where one of its evaluations is in its profile's pool
 * (`activePool`, src/core/pooled.ts), and per profile the documented and the measured lifetime, the latter the pooled
 * lifetime of the pool the value rests on (`bindingPool`), with that pool's counts.
 * The safe value of a profile is not chosen here: `safeValues` (src/core/safe.ts) does, and `mirror` writes it.
 */
export function cacheLifetime(
  caching: DocumentedCaching,
  evaluations: readonly CacheEvaluation[],
  sourceOf: (mode: CacheMode | null) => { source: LifetimeSource; date: string | null },
  access: EntryAccess = "api",
  proofOf: (evaluation: CacheEvaluation) => CacheProof | null = () => null,
): CacheLifetimeRecord {
  // A row's members are the evaluations that stand; one held back, or one a newer evaluation of its setting replaced,
  // is in no row. The lifetime, the parameter, the value and who asked are functions of the setting.
  const counted = evaluations.flatMap((evaluation) => {
    const lifetime = givesLifetime(evaluation) ? evaluationLifetime(evaluation) : null;
    return lifetime ? [{ evaluation, lifetime }] : [];
  });
  const groups = new Map<string, typeof counted>();
  for (const member of counted) {
    const { retention_profile, client, client_kind, setting_id } = member.evaluation;
    const key = JSON.stringify([retention_profile, client, client_kind, setting_id]);
    groups.set(key, [...(groups.get(key) ?? []), member]);
  }
  const measured = [...groups.values()].map(measuredItem).sort(
    (a, b) =>
      profileRank(a.retention_profile) - profileRank(b.retention_profile) ||
      (a.value === null ? 0 : 1) - (b.value === null ? 0 : 1) ||
      (a.value === null ? 0 : lifetimeSeconds(a.value) ?? 0) - (b.value === null ? 0 : lifetimeSeconds(b.value) ?? 0) ||
      byCharacters(a.value, b.value) ||
      byCharacters(a.client, b.client) ||
      byCharacters(a.parameter, b.parameter) ||
      byCharacters(a.client_kind, b.client_kind) ||
      byCharacters(a.asked_by, b.asked_by) ||
      byCharacters(a.setting_id, b.setting_id),
  );
  // Which runs pool, per profile (src/core/pooled.ts): an item is chosen where one of its evaluations is in an active
  // pool, of any request setting, not only the binding one the value comes from; the items of the others stay, not chosen.
  const ofProfile = (profile: RetentionProfile): CacheEvaluation[] => evaluations.filter((evaluation) => evaluation.retention_profile === profile);
  for (const profile of RETENTION_PROFILES) {
    const active = new Set(activePool(ofProfile(profile), access).active.map((evaluation) => evaluation.id));
    for (const item of measured) if (item.retention_profile === profile) item.chosen = item.evaluation_ids.some((id) => active.has(id));
  }
  const docs = documentedItems(caching, sourceOf);
  const lifetimes = RETENTION_PROFILES.flatMap((profile) => [...docs, ...measured].filter((item) => item.retention_profile === profile));

  const safe = (profile: RetentionProfile): SafeLifetime => {
    const own = docs.filter((item) => item.retention_profile === profile);
    const documentedS = lowest(own.map((item) => item.lifetime_s));
    // The pool the measured lifetime rests on, and its counts: the same pool `measuredLifetime` (src/core/safe.ts) states.
    const binding = bindingPool(pooledLifetime(ofProfile(profile), access, documentedS).pools);
    const record = emptySafeLifetime();
    record.documented_s = documentedS;
    if (binding === null) return record;
    const measuredS = binding.safe_s;
    record.measured_s = measuredS;
    record.clients = binding.clients.length;
    record.evaluations = binding.evaluation_ids.length;
    record.checks = binding.checks;
    record.hits = binding.hits;
    record.tested_from_s = binding.ages.find((age) => age.age_s > 0)?.age_s ?? null;
    record.first_miss_s = binding.first_miss_s;
    if (documentedS !== null) {
      const inside = binding.ages.filter((age) => age.age_s <= documentedS);
      record.checks_inside = inside.reduce((sum, age) => sum + age.checks, 0);
      record.hits_inside = inside.reduce((sum, age) => sum + age.hits, 0);
    }
    // Whether the measurement that counts contradicts the documented lifetime (design/sources-side-by-side.md, 2.5):
    // the pooled lifetime is above it, or it reaches an age the pool does not (`below_s`). Published where a lifetime
    // above 0 is documented and one is measured. The safe value is not chosen here: `safeValues` does, and `mirror` copies it.
    if (documentedS !== null && documentedS > 0) {
      const below = binding.below_s;
      record.documented_status = documentedS < measuredS || (below !== null && documentedS >= below) ? "contradicted" : "not_contradicted";
    }
    return record;
  };
  return { short: safe("short"), long: safe("long"), lifetimes, proofs: lifetimeProofs(evaluations, proofOf) };
}

/** Extract the superseding run id from a groundtruth `stale:` proof reason (`...; <id> replaces it`). */
export function staleReplacement(reasons: readonly string[] | undefined): string | null {
  for (const reason of reasons ?? []) {
    const at = reason.indexOf(":");
    if ((at < 0 ? reason : reason.slice(0, at)) !== "stale") continue;
    const by = /;\s*(\S+) replaces it\s*$/.exec(at < 0 ? "" : reason.slice(at + 1).trim())?.[1];
    if (by) return by;
  }
  return null;
}

/**
 * The proof of each value measured on an entry, from its evaluations' proofs (groundtruth's: one value is a route, a
 * model and the lifetime asked, and every run of it carries the same clients present and missing). A value meets the
 * bar where one of its evaluations does; nothing else is decided here. The reasons stay on each run (`proof` of the
 * evaluation): what one run lacks is never said of the lifetime.
 */
export function lifetimeProofs(evaluations: readonly CacheEvaluation[], proofOf: (evaluation: CacheEvaluation) => CacheProof | null): LifetimeProof[] {
  const groups = new Map<string, CacheEvaluation[]>();
  for (const run of evaluations) {
    const key = JSON.stringify([run.retention_profile, run.route, run.parameter, run.value]);
    groups.set(key, [...(groups.get(key) ?? []), run]);
  }
  // A value none of whose evaluations carries a proof (a measurements file written before groundtruth added it) has none.
  const proofs = [...groups.values()].flatMap((runs): LifetimeProof[] => {
    const ordered = [...runs].sort((a, b) => byCharacters(b.date, a.date) || byCharacters(a.id, b.id));
    const first = ordered[0]!;
    const proved = ordered.flatMap((run) => {
      const proof = proofOf(run);
      return proof ? [{ run, proof }] : [];
    });
    const met = proved.filter((item) => item.proof.met);
    const standing = proved.filter((item) => item.run.stands);
    const read = (met[0] ?? standing[0] ?? proved[0])?.proof;
    if (!read) return [];
    return [{
      retention_profile: first.retention_profile,
      route: first.route,
      route_label: first.route_label,
      parameter: first.parameter,
      value: first.value,
      met: met.length > 0,
      met_by: met.map((item) => item.run.id),
      clients_present: structuredClone(read.clients_present),
      clients_missing: structuredClone(read.clients_missing),
      not_applicable: structuredClone(read.not_applicable),
      evaluation_ids: ordered.map((run) => run.id),
    }];
  });
  return proofs.sort(
    (a, b) =>
      profileRank(a.retention_profile) - profileRank(b.retention_profile) ||
      (a.value === null ? 0 : 1) - (b.value === null ? 0 : 1) ||
      (a.value === null ? 0 : lifetimeSeconds(a.value) ?? 0) - (b.value === null ? 0 : lifetimeSeconds(b.value) ?? 0) ||
      byCharacters(a.value, b.value) ||
      byCharacters(a.parameter, b.parameter) ||
      byCharacters(a.route, b.route),
  );
}

/**
 * Parameter support needs an explicit, sourced declaration. Documented cache lifetimes do not identify a request
 * parameter, and a cache hit does not show that a parameter was recognized. Requested settings stay in evaluations.
 */
export function retentionOf(documented: CacheDocumentation, evidence: readonly RetentionEvidence[], declaration?: CacheRetention): CacheRetention {
  if (declaration) return structuredClone(declaration);
  if (documented.support === "unsupported") {
    return {
      support: "unsupported",
      parameter: null,
      accepted_values: null,
      default: null,
      profiles: [],
      conditions: ["The source says this entry does not cache prompts."],
      evidence: structuredClone([...evidence]),
    };
  }
  return { support: "unknown", parameter: null, accepted_values: null, default: null, profiles: [], conditions: [], evidence: [] };
}

/**
 * The settings of an evaluation in one line: `format=messages, ttl=1h`. A setting that is an object is written as the
 * fields it holds, as a developer names them: `prompt_cache_options.ttl=12h`.
 */
export function settingsText(settings: JsonObject | undefined): string {
  const lines = (prefix: string, object: JsonObject): string[] =>
    Object.entries(object).flatMap(([key, value]: [string, Json]) =>
      isObject(value) && Object.keys(value).length > 0
        ? lines(`${prefix}${key}.`, value)
        : [`${prefix}${key}=${typeof value === "string" ? value : JSON.stringify(value)}`]);
  return lines("", settings ?? {}).join(", ");
}

/**
 * What sent an evaluation's requests, with versions, in one line, from its `tools` alone:
 * `Pi 1.6.0 with pi-provimux 105.0.7 over SSE, cache warming off, through Provimux 8.1.7-pmx.3`, `Pi with
 * pi-cliproxyapi-provider, through CLIProxyAPI 8.0.53; versions of Pi and its extension not recorded`, `groundtruth's
 * probe 0.3.4`, `Version 0.171.0` (the own client the row names). "Versions not recorded" where none is recorded.
 */
export function toolsText(tools: EvaluationTools): string {
  const through = tools.provimux !== null ? `, through Provimux ${tools.provimux}` : tools.cliproxyapi !== null ? `, through CLIProxyAPI ${tools.cliproxyapi}` : "";
  if (tools.client !== null) return `Version ${tools.client}`;
  if (tools.pi !== null || tools.pi_extension !== null) {
    const extension = tools.pi_extension === null ? "" : ` with ${tools.pi_extension}${tools.pi_provimux === null ? "" : ` ${tools.pi_provimux}`}`;
    const transport = tools.transport === null ? "" : ` over ${tools.transport.toUpperCase()}`;
    const warming = tools.cache_warming === null ? "" : `, cache warming ${tools.cache_warming}`;
    const unrecorded = tools.pi === null ? "; versions of Pi and its extension not recorded" : "";
    return `Pi${tools.pi === null ? "" : ` ${tools.pi}`}${extension}${transport}${warming}${through}${unrecorded}`;
  }
  if (tools.probe !== null) return `groundtruth's probe ${tools.probe}${through}`;
  return "Versions not recorded";
}
