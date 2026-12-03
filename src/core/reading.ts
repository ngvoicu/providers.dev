// Reading the data as a client (the API guide, section `reading`; docs/design/api-answers-first.md, section 3): the
// five steps a client takes over the readings (/api/v1/readings/{provider}) and Pi's providers, as code. It is the
// site's own: the worked examples (public/reading-examples.json, version 4) are its tests and every client's, and the
// comparison of the readings with the reference reader (scripts/lib/readings-compare.ts) runs it over a whole dataset.
// Nothing outside the site imports it, and nothing is published from it: a client writes the five steps in its own
// language and runs the examples file.
//
// It looks up and chooses, and does nothing else: it never multiplies a rate, takes a value from another reading,
// fills a blank or matches a name. Unknown is null. It reads no file and fetches nothing.
import type { PriceRow, ProviderReadings, Reading } from "./readings.ts";

/** A request, as far as the five steps read it. */
export interface Situation {
  /** The request's input tokens, cached ones included (step 2). */
  input_tokens: number;
  /** The cache lifetime the client's request carries, as a value of lifetimes ("5m", "1h"); null = none (step 4). */
  lifetime: string | null;
  /** The service tier the request names ("priority", "fast"); null = none (step 2). */
  service_tier: string | null;
  /** The instant of the request, ISO 8601 in UTC (step 3). */
  at: string;
  /**
   * The request format, as an entry's api names it (responses, messages, chat-completions): the item of effort_by_api
   * for it gives the effort values. Null or absent = not known: the reading's own effort_updates and default_effort.
   * Since 1.28.0 (examples version 4).
   */
  api?: string | null;
}

/** One account behind a gateway's model, in the order the gateway tries them. */
export interface GatewayAccount {
  access: "login" | "key";
  /** The entries this account's answers named, newest first. */
  answered: string[];
  /** The entry the gateway states it expects for the model on this account, where its routing leaves no doubt; null = none. */
  expected: string | null;
  /**
   * What the gateway adds to a request on this account, by control id: { "cache.retention": "1h" }; {} = nothing.
   * null = unknown (Provimux, where a configured payload rule can reach the request's cache fields). Step 4:
   * Where the gateway states that what it adds is unknown (`adds` null), the value the request carries is unknown: no lifetime and no write price, whatever the client sent.
   */
  adds: Record<string, string> | null;
}

/** How a model is reached. */
export type Route =
  | { kind: "pi_key" | "pi_login"; pi_provider: string; pi_model: string }
  | { kind: "provimux"; model: string; accounts: GatewayAccount[] };

export interface PriceValues {
  input: number | null;
  output: number | null;
  cache_read: number | null;
  cache_write: number | null;
}

/** The values for one route in one situation. null = unknown. */
export interface Values {
  /** The entries the route reaches, as refs: one, several (step 5), or none. */
  entries: string[];
  access: "subscription" | "api" | null;
  billing: "per_use" | "reference" | "not_applicable" | "unknown" | null;
  price_from: string | null;
  /** US dollars per million tokens, for the situation: the row of step 2 in the period of step 3, the write by step 4. */
  price: PriceValues;
  /** Tokens of input a request can carry. */
  window: number | null;
  max_output: number | null;
  /** Seconds the cache can be relied on, for the lifetime the situation asks for. */
  lifetime_s: number | null;
  /** What a client sends to ask for the long lifetime on every endpoint; null = it asks for none. */
  long_retention: { value: string } | null;
  reasoning_levels: string[] | null;
  input_kinds: string[] | null;
  /** Whether the effort may change mid-conversation, for the request's format. Since 1.28.0. */
  effort_updates: boolean | null;
  /** The effort a request that names none gets, for the request's format. Since 1.28.0. */
  default_effort: string | null;
  /** The limits taken from the provider's listing, not from a safe value. */
  from_listing: Array<"window" | "max_output">;
}

interface PiWay { providers: string[] }
interface PiProvider { pi_provider: string; api_key: PiWay | null; login: PiWay | null }

/** What a client holds: generated_at of its copy (meta of the answer), the readings by provider, and /api/v1/pi-providers. */
export interface Held { generated_at: string; readings: Map<string, Reading[]>; pi: Map<string, PiProvider> }

export function heldOf(generatedAt: string, readings: readonly ProviderReadings[], piProviders: readonly unknown[]): Held {
  return { generated_at: generatedAt, readings: new Map(readings.map((one) => [one.provider, one.readings])), pi: new Map((piProviders as PiProvider[]).map((one) => [one.pi_provider, one])) };
}

/** The client id providers.dev's measurements give Pi with pi-provimux, through Provimux (step 4, `through`). */
export const PROVIMUX_READER_CLIENT = "agent+cliproxyapi";

const NO_PRICE: PriceValues = { input: null, output: null, cache_read: null, cache_write: null };

/** The values for nothing known: no reading, every value unknown. */
export const UNKNOWN: Values = { entries: [], access: null, billing: null, price_from: null, price: NO_PRICE, window: null, max_output: null, lifetime_s: null, long_retention: null, reasoning_levels: null, input_kinds: null, effort_updates: null, default_effort: null, from_listing: [] };

/** A ref split at its first slash: provider ids never hold one. */
export function splitRef(ref: string): { provider: string; model: string } | null {
  const slash = ref.indexOf("/");
  return slash > 0 && slash < ref.length - 1 ? { provider: ref.slice(0, slash), model: ref.slice(slash + 1) } : null;
}

/** A candidate: a reading, or null for one of which nothing is known, with what the gateway adds on its account. */
interface Candidate { reading: Reading | null; adds: Record<string, string> | null }

/** Step 1: which readings. */
function candidatesOf(held: Held, route: Route): Candidate[] {
  if (route.kind !== "provimux") {
    const way = route.kind === "pi_key" ? held.pi.get(route.pi_provider)?.api_key : held.pi.get(route.pi_provider)?.login;
    const signIn = route.kind === "pi_key" ? "api_key" : "login";
    return (way?.providers ?? []).flatMap((id) =>
      (held.readings.get(id) ?? []).filter((one) => one.pi.some((pi) => pi.provider === route.pi_provider && pi.sign_in === signIn && pi.model === route.pi_model)).map((reading) => ({ reading, adds: {} })),
    );
  }
  const out: Candidate[] = [];
  for (const account of route.accounts) {
    const named = account.answered.length > 0 ? account.answered : account.expected ? [account.expected] : [];
    if (named.length === 0) out.push({ reading: null, adds: account.adds });
    for (const ref of new Set(named)) {
      const split = splitRef(ref);
      out.push({ reading: (split ? held.readings.get(split.provider)?.find((one) => one.ref === ref) : undefined) ?? null, adds: account.adds });
    }
  }
  return out;
}

/** Step 3: the period that holds the instant. The first begins at generated_at; an instant before it is in none. */
function periodOf(reading: Reading, at: string, generatedAt: string): Reading["prices"][number] | undefined {
  const instant = Date.parse(at);
  return reading.prices.find((one) => instant >= Date.parse(one.from ?? generatedAt) && (one.until === null || instant < Date.parse(one.until)));
}

/** Step 2: in a period, the first row of the service tier named whose input_tokens_up_to is null or not below the request's size. */
function rowOf(rows: readonly PriceRow[], situation: Situation): PriceRow | undefined {
  return rows.find((one) => one.service_tier === situation.service_tier && (one.input_tokens_up_to === null || one.input_tokens_up_to >= situation.input_tokens));
}

/** Steps 2, 3 and 4: the values of one reading. */
function valuesOf(candidate: Candidate, situation: Situation, client: string | null, generatedAt: string): Values {
  const { reading, adds } = candidate;
  if (!reading) return { ...UNKNOWN, price: { ...NO_PRICE } };
  const from_listing: Values["from_listing"] = [];
  if (reading.window.from === "listing") from_listing.push("window");
  if (reading.max_output.from === "listing") from_listing.push("max_output");
  const limits = { window: reading.window.value, max_output: reading.max_output.value, reasoning_levels: reading.reasoning_levels, input_kinds: reading.input_kinds, from_listing };
  if (!reading.entry) return { ...UNKNOWN, price: { ...NO_PRICE }, ...limits };
  // The effort of the request's format: its item of effort_by_api, else the reading's own two values.
  const format = situation.api ?? null;
  // A reading served before 1.28.0 has none of the three: nothing stated.
  const copy = reading as Partial<Pick<Reading, "effort_updates" | "default_effort" | "effort_by_api">>;
  const byApi = format === null ? undefined : (copy.effort_by_api ?? []).find((one) => one.api === format);
  const effort = byApi ? { effort_updates: byApi.effort_updates, default_effort: byApi.default_effort } : { effort_updates: copy.effort_updates ?? null, default_effort: copy.default_effort ?? null };
  // Step 4: the value the request has; unknown where the gateway cannot say what it adds.
  const value = adds === null ? undefined : (adds["cache.retention"] ?? situation.lifetime ?? null);
  const item = value === undefined ? undefined : reading.lifetimes.find((one) => one.value === value);
  const lifetime_s = item ? ((client ? item.through.find((one) => one.client === client)?.rely_on_s : undefined) ?? item.rely_on_s) : null;
  const period = periodOf(reading, situation.at, generatedAt);
  const row = period ? rowOf(period.rows, situation) : undefined;
  const price = row ? { input: row.input, output: row.output, cache_read: row.cache_read, cache_write: item ? (row.cache_write.find((one) => one.lifetime === item.value)?.price ?? null) : null } : { ...NO_PRICE };
  const long = reading.lifetimes.find((one) => one.profile === "long" && one.ask.some((ask) => ask.endpoints === null));
  return { entries: [reading.ref], access: reading.access, billing: reading.billing, price_from: reading.price_from, price, ...limits, ...effort, lifetime_s, long_retention: long ? { value: long.value! } : null };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** Plain character order. */
const byRef = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** The smallest number any states; unknown where one states none. */
const smallest = (values: Array<number | null>): number | null => (values.some((one) => one === null) ? null : Math.min(...(values as number[])));
/** What every candidate states alike; unknown where two differ. */
const agreed = <T>(values: T[]): T | null => (values.length > 0 && values.every((one) => same(one, values[0])) ? values[0]! : null);
/**
 * The kinds of input and the reasoning levels are lists, read item by item: an item is stated where every one of them lists it, in the order the first lists them, so thinking can be turned off (none) only where every one of them lists none. Where one of them states no list, or they have no item in common, the list is unknown; where every one of them states an empty list, it is empty. The order of the items never makes a list unknown: the same items in another order are those items, in the first one's order. The first is the first in step 1's order: Pi's providers in the order /api/v1/pi-providers lists them; a gateway's accounts in the order it tries them, and within an account the entries its answers named, newest first, each once. The order of the kinds of input carries no meaning, and a client must not depend on it. The service tiers are not part of this item-by-item reading: a request's tier is priced from the whole row above, as before.
 */
const everyOneLists = (lists: Array<string[] | null>): string[] | null => {
  if (lists.length === 0 || lists.some((one) => one === null)) return null;
  const [first, ...rest] = lists as string[][];
  if (first!.length === 0 && rest.every((one) => one.length === 0)) return [];
  const items = [...new Set(first!)].filter((item) => rest.every((one) => one.includes(item)));
  return items.length > 0 ? items : null;
};
/** The higher cache-write price first. When two accounts name the same entry, an unknown write price ranks as the dearest (never priced at the known one). */
const dearerWrite = (a: number | null, b: number | null): number => (a === b ? 0 : a === null ? -1 : b === null ? 1 : b - a);

/**
 * Step 5 (R8): several readings, and it is not known which serves. A limit or a lifetime is the smallest any states,
 * unknown where one states none. The price is the whole row of the dearest: the highest input price, then output,
 * then the first ref in character order, then the highest write price; unknown where one has none. The two lists,
 * the kinds of input and the reasoning levels, are read item by item (everyOneLists). Anything else is what they all
 * state: whether the effort may change mid-conversation and the default effort are no lists, each the one they all
 * state, and unknown where two differ or one states none.
 */
function combine(all: Values[]): Values {
  const dearest = all.every((one) => one.price.input !== null)
    ? [...all].sort((a, b) => b.price.input! - a.price.input! || (b.price.output ?? -1) - (a.price.output ?? -1) || byRef(a.entries[0] ?? "", b.entries[0] ?? "") || dearerWrite(a.price.cache_write, b.price.cache_write))[0]
    : undefined;
  return {
    entries: [...new Set(all.flatMap((one) => one.entries))],
    access: agreed(all.map((one) => one.access)),
    billing: dearest ? dearest.billing : null,
    price_from: dearest ? dearest.price_from : null,
    price: dearest ? dearest.price : { ...NO_PRICE },
    window: smallest(all.map((one) => one.window)),
    max_output: smallest(all.map((one) => one.max_output)),
    lifetime_s: smallest(all.map((one) => one.lifetime_s)),
    long_retention: agreed(all.map((one) => one.long_retention)),
    reasoning_levels: everyOneLists(all.map((one) => one.reasoning_levels)),
    input_kinds: everyOneLists(all.map((one) => one.input_kinds)),
    effort_updates: agreed(all.map((one) => one.effort_updates)),
    default_effort: agreed(all.map((one) => one.default_effort)),
    from_listing: [...new Set(all.flatMap((one) => one.from_listing))].sort() as Values["from_listing"],
  };
}

/** The values with their keys in the order of Values. */
const ordered = (values: Values): Values => ({
  entries: values.entries,
  access: values.access,
  billing: values.billing,
  price_from: values.price_from,
  price: { input: values.price.input, output: values.price.output, cache_read: values.price.cache_read, cache_write: values.price.cache_write },
  window: values.window,
  max_output: values.max_output,
  lifetime_s: values.lifetime_s,
  long_retention: values.long_retention,
  reasoning_levels: values.reasoning_levels,
  input_kinds: values.input_kinds,
  effort_updates: values.effort_updates,
  default_effort: values.default_effort,
  from_listing: values.from_listing,
});

/**
 * The values a client gives for a route and a request, by the five steps. `client` is the reader's own client as the
 * readings' `through` names it: by default Pi with pi-provimux on a gateway's route, none on Pi's own.
 */
export function readFromReadings(held: Held, route: Route, situation: Situation, options: { client?: string | null } = {}): Values {
  const candidates = candidatesOf(held, route);
  if (candidates.length === 0) return { ...UNKNOWN, price: { ...NO_PRICE } };
  const client = options.client !== undefined ? options.client : route.kind === "provimux" ? PROVIMUX_READER_CLIENT : null;
  const all = candidates.map((one) => valuesOf(one, situation, client, held.generated_at));
  return ordered(all.length === 1 ? all[0]! : combine(all));
}
