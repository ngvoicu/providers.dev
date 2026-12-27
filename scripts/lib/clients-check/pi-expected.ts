// providers.dev's own expectation for the two Pi columns of check:clients: read from the v3 readings with the site's
// evaluator (src/core/v3/readings.ts evaluateReading) and the documented selection rules, never with a client's code.
//
// Candidates (docs/design/clients-read-as-is.md, R8):
// - Pi's own provider: the readings whose derived Pi pair is (pi provider, sign-in, model), in the directory's order of
//   that way's providers, entries before listing-only readings.
// - A gateway: per account, its answered entries (each once, newest first), else its expected one, else one candidate
//   nothing is known of; an entry the publication does not hold is such a candidate too. Two accounts naming one
//   entry are two candidates, each with its own adds and billing mode.
// One candidate keeps every meter it states. Several (R8): the smallest limit or lifetime (unknown where one has none),
// the whole card of the dearest (input, then output with unknown last, then the ref in code-point order, then the write
// with unknown first, then candidate order) and no card where one input is unknown, values all agree on, and lists
// item by item in the first list's order. A candidate nothing is known of leaves every value unknown.
// The cache write of the model pi-provimux registers in Pi has a rule of its own (writesCostInput).
import { forecastClaudeBlock } from "../../../src/core/v3/claude.ts";
import { piInput } from "../../../src/core/v3/entries.ts";
import { evaluateReading, type ProviderReadingsJSON, type ReadingJSON } from "../../../src/core/v3/readings.ts";
import { expandCache, match, normalizeFacts, structuralKey } from "../../../src/core/v3/select.ts";
import type { Cell } from "./compare.ts";

/** The client the published lifetimes through Provimux are measured with (`cache.profiles[id].through`). */
export const GATEWAY_CLIENT = "agent+cliproxyapi";
/** The thinking levels Pi has, as the readings name them (Pi's "off" is the readings' "none"). */
export const PI_LEVELS: readonly string[] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

export type ClaudeBlock = { ttl: "5m" | "1h" | null; preserved: boolean; eligible: boolean | null; client_default: "claude:plan-default" | "claude:subagent-default" | null };

/** One account behind a gateway's model (routes.ts), with the billing mode the gateway states for it; null: not stated. */
export interface PiAccount {
  access: "login" | "key";
  answered: string[];
  expected: string | null;
  adds: Record<string, string> | null;
  billing_mode: string | null;
}
export type PiRoute =
  | { kind: "pi_key" | "pi_login"; pi_provider: string; pi_model: string }
  | { kind: "provimux"; model: string; accounts: PiAccount[] };

/**
 * One case's request, the same for providers.dev and both clients: every fact stated. `lifetime` is the cache lifetime
 * the request asks for (Keeper's situation.lifetime); the cache hint is it, else "none". A null fact is not sent.
 */
export interface PiRequest {
  at: string;
  input_tokens: number;
  service_tier: string;
  lifetime: string | null;
  api: string | null;
  region: string | null;
  request_option: string | null;
  claude_block: ClaudeBlock | null;
}

/** The request facts every reader is given: batch is false; a null fact is left out. */
export function factsOf(request: PiRequest): Record<string, unknown> {
  return {
    at: request.at,
    batch: false,
    input_tokens: request.input_tokens,
    service_tier: request.service_tier,
    cache_hint: request.lifetime ?? "none",
    ...(request.api !== null ? { api: request.api } : {}),
    ...(request.region !== null ? { region: request.region } : {}),
    ...(request.request_option !== null ? { request_option: request.request_option } : {}),
  };
}

/** A public v3 reading paired with the provider shard it belongs to. */
export interface ScopedReading {
  provider: string;
  reading: ReadingJSON;
}

/** The readings of one publication, by entry ref and by Pi pair, with the directory's ways. */
export interface ReadingIndex {
  generatedAt: string;
  entries: ReadonlyMap<string, ScopedReading>;
  pi: ReadonlyMap<string, readonly ScopedReading[]>;
  ways: ReadonlyMap<string, readonly string[] | null>;
}

const piKey = (provider: string, signIn: "api_key" | "login", model: string) => `${provider}\0${signIn}\0${model}`;
const refOf = (scoped: ScopedReading) => `${scoped.provider}/${scoped.reading.model}`;

export function readingIndex(
  meta: { generated_at: string; directory: { pi_routes: ReadonlyArray<{ pi_provider: string; api_key: readonly string[] | null; login: readonly string[] | null }> } },
  readings: readonly ProviderReadingsJSON[],
): ReadingIndex {
  const ways = new Map<string, readonly string[] | null>();
  const entries = new Map<string, ScopedReading>();
  const byProvider = new Map<string, ScopedReading[]>();
  for (const shard of readings) {
    const list = shard.readings.map((reading) => ({ provider: shard.provider, reading }));
    byProvider.set(shard.provider, list);
    for (const scoped of list) {
      if (!scoped.reading.listing_only) entries.set(refOf(scoped), scoped);
    }
  }
  const pi = new Map<string, ScopedReading[]>();
  for (const route of meta.directory.pi_routes) {
    ways.set(`${route.pi_provider}\0api_key`, route.api_key);
    ways.set(`${route.pi_provider}\0login`, route.login);
    for (const signIn of ["api_key", "login"] as const) {
      const providers = route[signIn];
      if (!providers) continue;
      const hitsById = new Map<string, ScopedReading[]>();
      for (const provider of providers) {
        for (const scoped of byProvider.get(provider) ?? []) {
          for (const id of new Set([scoped.reading.model, ...(scoped.reading.variants ?? [])])) {
            const list = hitsById.get(id) ?? [];
            list.push(scoped);
            hitsById.set(id, list);
          }
        }
      }
      for (const [id, hits] of hitsById) {
        const entryHits = hits.filter((one) => !one.reading.listing_only);
        pi.set(piKey(route.pi_provider, signIn, id), entryHits.length > 0 ? entryHits : hits);
      }
    }
  }
  return { generatedAt: meta.generated_at, entries, pi, ways };
}

/** A candidate: an entry with the account it answers on (null on Pi's own provider), or one nothing is known of. */
export type Candidate =
  | { ref: string; reading: ScopedReading; account: PiAccount | null }
  | { ref: null; reading: null; account: PiAccount | null };

/** Who may answer a route: its candidates; on Pi's own provider with no entry, the listing-only readings it matches. */
export function candidatesOf(index: ReadingIndex, route: PiRoute): { candidates: Candidate[]; listingOnly: ScopedReading[] } {
  if (route.kind !== "provimux") {
    const signIn = route.kind === "pi_key" ? "api_key" : "login";
    const hits = index.pi.get(piKey(route.pi_provider, signIn, route.pi_model)) ?? [];
    const entryHits = hits.filter((one) => !one.reading.listing_only);
    if (entryHits.length > 0) return { candidates: entryHits.map((reading) => ({ ref: refOf(reading), reading, account: null })), listingOnly: [] };
    return { candidates: [], listingOnly: hits.filter((one) => one.reading.listing_only === true) };
  }
  const candidates: Candidate[] = [];
  for (const account of route.accounts) {
    const refs = account.answered.length > 0 ? [...new Set(account.answered)] : account.expected !== null ? [account.expected] : [];
    if (refs.length === 0) candidates.push({ ref: null, reading: null, account });
    for (const ref of refs) {
      const reading = index.entries.get(ref);
      candidates.push(reading ? { ref, reading, account } : { ref: null, reading: null, account });
    }
  }
  return { candidates, listingOnly: [] };
}

/** Unicode code-point order (not UTF-16 units): the order R8 ranks refs in. */
export function codePointOrder(left: string, right: string): number {
  const a = Array.from(left, (char) => char.codePointAt(0)!);
  const b = Array.from(right, (char) => char.codePointAt(0)!);
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

type Evaluation = ReturnType<typeof evaluateReading>;
type Price = readonly [number | null, number | null, number | null, number | null];
const NO_PRICE: Price = [null, null, null, null];

/** One candidate evaluated with its own account's billing mode and adds (R5), through the gateway or direct. */
function evaluated(index: ReadingIndex, candidate: Extract<Candidate, { reading: ScopedReading }>, request: PiRequest): Evaluation {
  const facts: Record<string, unknown> = factsOf(request);
  const account = candidate.account;
  if (account?.billing_mode != null) facts.billing_mode = account.billing_mode;
  let unknownRewrite = false;
  if (account) {
    if (facts.api === "messages" && request.claude_block) {
      const forecast = { gateway_protocol: 3 as const, account: "expected", model: candidate.reading.reading.model, answered: [], expected: null, adds: account.adds as never, billing_mode: account.billing_mode };
      const block = forecastClaudeBlock(forecast, request.claude_block);
      unknownRewrite = block.unknown_rewrite;
      if (!block.unknown_rewrite && block.cache_hint !== undefined) facts.cache_hint = block.cache_hint;
    } else if (account.adds === null) {
      unknownRewrite = true;
    } else {
      const added = account.adds["cache.retention"];
      if (added && (facts.cache_hint == null || facts.cache_hint === "none")) facts.cache_hint = added;
    }
  }
  return evaluateReading(candidate.reading.reading, facts, index.generatedAt, account ? GATEWAY_CLIENT : null, unknownRewrite);
}

const smallest = (values: ReadonlyArray<number | null>): number | null =>
  values.length > 0 && values.every((value): value is number => value !== null) ? Math.min(...values) : null;

function agreed<T>(values: ReadonlyArray<T | null>): T | null {
  const first = values[0];
  if (first === undefined || first === null) return null;
  return values.every((value) => value !== null && structuralKey(value) === structuralKey(first)) ? first : null;
}

/** Item by item, in the first list's order; unknown where one list is or nothing is shared, [] where all are []. */
export function sharedItems(lists: ReadonlyArray<readonly string[] | null>): string[] | null {
  if (lists.length === 0 || lists.some((list) => list === null)) return null;
  const known = lists as ReadonlyArray<readonly string[]>;
  if (known.every((list) => list.length === 0)) return [];
  const shared = [...new Set(known[0])].filter((item) => known.every((list) => list.includes(item)));
  return shared.length > 0 ? shared : null;
}

/** The whole card the route shows: one candidate's own, or R8's dearest of several; none where nothing can be chosen. */
export function chosenCard(ranked: ReadonlyArray<{ ref: string | null; price: Price | null }>): Price {
  if (ranked.length === 0 || ranked.some((one) => one.ref === null || one.price === null)) return NO_PRICE;
  if (ranked.length === 1) return ranked[0]!.price!;
  if (ranked.some((one) => one.price![0] === null)) return NO_PRICE;
  const descending = (a: number | null, b: number | null, unknownFirst: boolean) =>
    a === b ? 0 : a === null ? (unknownFirst ? -1 : 1) : b === null ? (unknownFirst ? 1 : -1) : b - a;
  const order = ranked.map((one, position) => ({ ...one, position }));
  order.sort((a, b) =>
    b.price![0]! - a.price![0]! ||
    descending(a.price![1], b.price![1], false) ||
    codePointOrder(a.ref!, b.ref!) ||
    descending(a.price![3], b.price![3], true) ||
    a.position - b.position);
  return order[0]!.price!;
}

/**
 * Whether Pi's model cost counts a route's cache writes at its input rate: no price of any reading the route may reach
 * states a cache-write rate, for any request. A rate stated for some requests only leaves the others' unknown, and the
 * Messages API reports writes by lifetime, each at its own rate, so there a missing rate stays unknown.
 */
export function writesCostInput(readings: readonly ScopedReading[], api: string | null): boolean {
  if (api === "messages") return false;
  const rows = readings.flatMap(({ reading }) => reading.price?.text ?? []);
  return rows.every(({ value }) => Object.values(value?.cache_write ?? {}).every((rate) => rate === null));
}

/** The long cache option a route would send (Keeper's long_retention): supported on every reading, a gain, one value. */
function longOption(readings: readonly ScopedReading[], api: string | null, throughGateway: boolean): { value: string; settings: unknown[] } | null {
  if (readings.length === 0) return null;
  const facts = normalizeFacts(api !== null ? { api } : {});
  const effective = (cache: ReturnType<typeof expandCache>, profileId: string | null): number | null => {
    if (profileId === null) return null;
    const profile = cache.profiles[profileId];
    if (!profile) return null;
    const through = throughGateway && profile.through && Object.hasOwn(profile.through, GATEWAY_CLIENT)
      ? profile.through[GATEWAY_CLIENT]!
      : null;
    return through ? through.rely_on_s : (profile.rely_on_s ?? null);
  };
  const options = readings.map(({ reading }) => {
    const cache = expandCache(reading.cache);
    const long = cache.long_profile;
    if (cache.retention_support !== "supported" || long === null) return null;
    const shortS = effective(cache, cache.short_profile);
    const longS = effective(cache, long);
    if (shortS === null || longS === null || !(longS > shortS)) return null;
    const option = cache.retention_options.find((one) => one.profile === long && match(one.when ?? {}, facts) === true);
    if (!option) return null;
    return { value: option.profile, settings: option.settings.filter((one) => one.location === "body").map(({ path, scope, value }) => ({ path, scope, value })) };
  });
  return agreed(options);
}

/** What providers.dev says a route gives in one request, with how its candidates came out. */
export interface Expected {
  entries: string[];
  /** sole: one candidate; several: R8; listing: Pi's own provider, listing-only readings; none: no reading; unknown: a candidate nothing is known of. */
  shape: "sole" | "several" | "listing" | "none" | "unknown";
  candidates: number;
  access: string | null;
  price: Price;
  /** The cache-write rate of the model registered in Pi: the published one, or the input rate (writesCostInput). */
  model_cache_write: number | null;
  window: number | null;
  max_output: number | null;
  lifetime_s: number | null;
  long_retention: string | null;
  reasoning_levels: string[] | null;
  input_kinds: string[] | null;
}

export function expectedOf(index: ReadingIndex, route: PiRoute, request: PiRequest): Expected {
  const { candidates, listingOnly } = candidatesOf(index, route);
  const entries = [...new Set(candidates.flatMap((one) => (one.ref === null ? [] : [one.ref])))];
  const none: Expected = { entries, shape: "none", candidates: candidates.length, access: null, price: NO_PRICE, model_cache_write: null, window: null, max_output: null, lifetime_s: null, long_retention: null, reasoning_levels: null, input_kinds: null };
  if (candidates.length === 0) {
    if (listingOnly.length === 0) return none;
    // A Pi model matched by listing-only readings: the smallest listed limits, nothing else.
    return {
      ...none,
      shape: "listing",
      window: smallest(listingOnly.map((one) => one.reading.limits?.input_window?.value ?? null)),
      max_output: smallest(listingOnly.map((one) => one.reading.limits?.max_output?.value ?? null)),
    };
  }
  const evaluations = candidates.map((one) => (one.reading === null ? null : evaluated(index, one, request)));
  const known = evaluations.filter((one): one is Evaluation => one !== null);
  if (known.length < evaluations.length) return { ...none, shape: "unknown" };
  const readings = [...new Set(candidates.map((one) => one.reading!))];
  const price = chosenCard(candidates.map((one, i) => ({ ref: one.ref, price: known[i]!.price as unknown as Price })));
  return {
    entries,
    shape: candidates.length === 1 ? "sole" : "several",
    candidates: candidates.length,
    access: agreed(known.map((one) => one.access)),
    price,
    model_cache_write: writesCostInput(readings, request.api) ? price[0] : price[3],
    window: smallest(known.map((one) => one.limits.input_window)),
    max_output: smallest(known.map((one) => one.limits.max_output)),
    lifetime_s: smallest(known.map((one) => one.rely_on_s)),
    long_retention: longOption(readings, request.api, route.kind === "provimux")?.value ?? null,
    reasoning_levels: sharedItems(known.map((one) => one.registration.effort_levels)),
    input_kinds: sharedItems(known.map((one) => one.registration.input_kinds)),
  };
}

/** Pi's registration of the expected values: only Pi's levels, none where they are unknown; Pi's kinds of input (piInput). */
export function piProjection(expected: Pick<Expected, "reasoning_levels" | "input_kinds">): { levels: string[]; input: string[] } {
  return { levels: (expected.reasoning_levels ?? []).filter((level) => PI_LEVELS.includes(level)), input: piInput(expected.input_kinds) };
}

/** The request of one case: its situation's facts, with the API every candidate recommends and the stated assumptions. */
export function requestOf(
  index: ReadingIndex,
  route: PiRoute,
  situation: { at: string; input_tokens: number; service_tier: string | null; lifetime: string | null; api?: string | null },
  assumptions: { region: string | null; alibabaImplicitCache: boolean },
): PiRequest {
  const readings = candidatesOf(index, route).candidates.flatMap((one) => (one.reading ? [one.reading] : []));
  const api = situation.api ?? agreed(readings.map((one) => one.reading.apis?.[0] ?? null));
  const alibaba = assumptions.alibabaImplicitCache && readings.length > 0 && readings.every((one) => one.provider === "alibaba" || one.provider === "alibaba-cn");
  return {
    at: situation.at,
    input_tokens: situation.input_tokens,
    service_tier: situation.service_tier ?? "standard",
    lifetime: situation.lifetime,
    api,
    region: assumptions.region,
    request_option: alibaba ? "cache:implicit" : null,
    claude_block: null,
  };
}

/** A cell of the expectation: the four meters by name. */
export const priceCells = (price: Price): Record<"input" | "output" | "cache_read" | "cache_write", Cell> => ({ input: price[0], output: price[1], cache_read: price[2], cache_write: price[3] });
