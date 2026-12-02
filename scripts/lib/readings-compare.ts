// The readings beside the reference reader (docs/design/api-answers-first.md, section 2: the acceptance of the
// readings). A client that reads the readings by the five lines of section 3 of the design must give, for every route
// and request, exactly the values the reference reader (packages/reading) gives over the summaries, the listings and
// Pi's providers the readings were made from. `readFromReadings` is those five lines as code; `compareReadings` runs both
// over every entry, every listed model, every way Pi reaches one and the consistency check's routes, each in every case
// its own data distinguishes (each size, lifetime, service tier, instant, and a gateway that adds nothing or cannot say),
// and lists every difference. Run by tests/readings.test.ts over the build's dataset and by scripts/compare-readings.ts
// over the live one.
import { read, splitRef, type Dataset, type GatewayAccount, type Route, type Situation, type Values } from "../../packages/reading/src/index.ts";
import type { PriceRow, ProviderReadings, Reading } from "../../src/core/readings.ts";
import { routesOf } from "./clients-check/routes.ts";

/** The client id of Pi with pi-provimux through Provimux, as the measured items name it (R6). */
const PROVIMUX_CLIENT = "agent+cliproxyapi";

interface PiWay { providers: string[] }
interface PiProvider { pi_provider: string; api_key: PiWay | null; login: PiWay | null }

/** What a client holds: the readings of the providers it reads, by provider, and /api/v1/pi-providers. */
export interface Held { readings: Map<string, Reading[]>; pi: Map<string, PiProvider> }

export function heldOf(readings: readonly ProviderReadings[], piProviders: readonly unknown[]): Held {
  return { readings: new Map(readings.map((one) => [one.provider, one.readings])), pi: new Map((piProviders as PiProvider[]).map((one) => [one.pi_provider, one])) };
}

const NO_PRICE: Values["price"] = { input: null, output: null, cache_read: null, cache_write: null };
const UNKNOWN: Values = { entries: [], access: null, billing: null, price_from: null, price: NO_PRICE, window: null, max_output: null, lifetime_s: null, long_retention: null, reasoning_levels: null, input_kinds: null, from_listing: [] };

/** A candidate: a reading, or null for one of which nothing is known, with what the gateway adds on its account. */
interface Candidate { reading: Reading | null; adds: Record<string, string> | null }

/** Line 1: the readings of a route. */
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

/** Lines 2 and 3: the values of one reading. */
function valuesOf(candidate: Candidate, situation: Situation, client: string | null): Values {
  const { reading, adds } = candidate;
  if (!reading) return { ...UNKNOWN, price: { ...NO_PRICE } };
  const from_listing: Values["from_listing"] = [];
  if (reading.window.from === "listing") from_listing.push("window");
  if (reading.max_output.from === "listing") from_listing.push("max_output");
  const limits = { window: reading.window.value, max_output: reading.max_output.value, reasoning_levels: reading.reasoning_levels, input_kinds: reading.input_kinds, from_listing };
  if (!reading.entry) return { ...UNKNOWN, price: { ...NO_PRICE }, ...limits };
  // Line 3: the value the request carries; unknown where the gateway cannot say what it adds.
  const value = adds === null ? undefined : (adds["cache.retention"] ?? situation.lifetime ?? null);
  const item = value === undefined ? undefined : reading.lifetimes.find((one) => one.value === value);
  const lifetime_s = item ? ((client ? item.through.find((one) => one.client === client)?.rely_on_s : undefined) ?? item.rely_on_s) : null;
  // Line 2: the period that holds the instant, the row of the service tier named and the request's size.
  const at = Date.parse(situation.at);
  const period = reading.prices.find((one) => (one.from === null || at >= Date.parse(one.from)) && (one.until === null || at < Date.parse(one.until)));
  const row: PriceRow | undefined = period?.rows.find((one) => one.service_tier === situation.service_tier && (one.input_tokens_up_to === null || one.input_tokens_up_to >= situation.input_tokens));
  const price = row ? { input: row.input, output: row.output, cache_read: row.cache_read, cache_write: item ? (row.cache_write.find((one) => one.lifetime === item.value)?.price ?? null) : null } : { ...NO_PRICE };
  const long = reading.lifetimes.find((one) => one.profile === "long" && one.ask.some((ask) => ask.endpoints === null));
  return { entries: [reading.ref], access: reading.access, billing: reading.billing, price_from: reading.price_from, price, ...limits, lifetime_s, long_retention: long ? { value: long.value! } : null };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const byRef = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const smallest = (values: Array<number | null>): number | null => (values.some((one) => one === null) ? null : Math.min(...(values as number[])));
const agreed = <T>(values: T[]): T | null => (values.length > 0 && values.every((one) => same(one, values[0])) ? values[0]! : null);
const dearerWrite = (a: number | null, b: number | null): number => (a === b ? 0 : a === null ? -1 : b === null ? 1 : b - a);

/** Line 4 (R8): several readings. */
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
    reasoning_levels: agreed(all.map((one) => one.reasoning_levels)),
    input_kinds: agreed(all.map((one) => one.input_kinds)),
    from_listing: [...new Set(all.flatMap((one) => one.from_listing))].sort() as Values["from_listing"],
  };
}

/** The values a client gives for a route and a request, reading the readings by lines 1 to 4. */
export function readFromReadings(held: Held, route: Route, situation: Situation, options: { client?: string | null } = {}): Values {
  const candidates = candidatesOf(held, route);
  if (candidates.length === 0) return { ...UNKNOWN, price: { ...NO_PRICE } };
  const client = options.client !== undefined ? options.client : route.kind === "provimux" ? PROVIMUX_CLIENT : null;
  const all = candidates.map((one) => valuesOf(one, situation, client));
  return ordered(all.length === 1 ? all[0]! : combine(all));
}

/** The values with their keys in the order of Values, as the reference reader gives them. */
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
  from_listing: values.from_listing,
});

// ---- the comparison

interface Summary {
  ref: string;
  provider: string;
  model: string;
  access: string;
  price_from: string | null;
  pi: { ref: string } | null;
  pricing: { introductory: { list_from: string } | null };
  price_at_publication: {
    next_change: { at: string; tiers: Array<{ input_tokens_above: number }> } | null;
    tiers: Array<{ input_tokens_above: number }>;
    service_tiers: Array<{ value: string; tiers: Array<{ input_tokens_above: number }>; next_change: { at: string; tiers: Array<{ input_tokens_above: number }> } | null }>;
  };
  request_controls: { items: Array<{ id: string; options: Array<{ value: unknown }> | null }> };
}

/** Each dimension of a request one entry's data distinguishes. */
interface Dimensions { sizes: Set<number>; lifetimes: Set<string | null>; tiers: Set<string | null>; instants: Set<string> }

const NOT_NAMED = "not-a-value-of-any-control";

/**
 * The instants are generated_at and every instant the data names (a dated change, the first day of a list price after
 * an introductory one) with the millisecond before it, from generated_at on: a reading is the price from its
 * publication on, and a request is never made before the copy it reads was published. (Before it the two differ on
 * purpose where an introductory price ended before generated_at: the reference reader still gives the introductory
 * price for such an instant, a reading its first period.)
 */
function dimensionsOf(summaries: readonly Summary[], generatedAt: string): Dimensions {
  const dims: Dimensions = { sizes: new Set([0]), lifetimes: new Set([null, NOT_NAMED]), tiers: new Set([null, NOT_NAMED]), instants: new Set([generatedAt]) };
  const from = Date.parse(generatedAt);
  const instant = (at: string) => {
    for (const ms of [Date.parse(at), Date.parse(at) - 1]) if (ms >= from) dims.instants.add(new Date(ms).toISOString());
  };
  for (const one of summaries) {
    const pap = one.price_at_publication;
    const sizes = [pap.tiers, pap.next_change?.tiers ?? [], ...pap.service_tiers.flatMap((tier) => [tier.tiers, tier.next_change?.tiers ?? []])].flat();
    for (const tier of sizes) {
      dims.sizes.add(tier.input_tokens_above);
      dims.sizes.add(tier.input_tokens_above + 1);
    }
    for (const tier of pap.service_tiers) dims.tiers.add(tier.value);
    for (const control of one.request_controls.items) {
      for (const option of control.options ?? []) {
        if (option.value === null) continue;
        if (control.id === "cache.retention") dims.lifetimes.add(String(option.value));
        if (control.id === "service_tier") dims.tiers.add(String(option.value));
      }
    }
    for (const change of [pap.next_change, ...pap.service_tiers.map((tier) => tier.next_change)]) if (change) instant(change.at);
    if (one.pricing.introductory) instant(`${one.pricing.introductory.list_from}T00:00:00Z`);
  }
  return dims;
}

/** Every combination of the dimensions (the cross product): each size with each lifetime, tier and instant. */
function* everyCase(dims: Dimensions): Iterable<Situation> {
  for (const at of dims.instants) for (const service_tier of dims.tiers) for (const lifetime of dims.lifetimes) for (const input_tokens of dims.sizes) yield { input_tokens, lifetime, service_tier, at };
}

/** Each dimension varied alone from the base request: for routes that reach several entries. */
function* eachAlone(dims: Dimensions, generatedAt: string): Iterable<Situation> {
  const base: Situation = { input_tokens: 0, lifetime: null, service_tier: null, at: generatedAt };
  yield base;
  for (const input_tokens of dims.sizes) if (input_tokens !== 0) yield { ...base, input_tokens };
  for (const lifetime of dims.lifetimes) if (lifetime !== null) yield { ...base, lifetime };
  for (const service_tier of dims.tiers) if (service_tier !== null) yield { ...base, service_tier };
  for (const at of dims.instants) if (at !== generatedAt) yield { ...base, at };
}

export interface Difference { route: string; situation: Situation; client: string | null; reference: Values; readings: Values }
export interface Comparison {
  dataset: string;
  routes: number;
  cases: number;
  differences: number;
  /** The first differences, at most 50. */
  first: Difference[];
  /** The routes by kind: entry (one account naming an entry), listed (a model with no entry), pi, check (the consistency check's routes). */
  by_kind: Record<string, { routes: number; cases: number; differences: number }>;
  readings: { entries: number; listed: number; periods_beyond_one: number; with_pi: number };
}

/**
 * Both readers over the whole dataset. Routes: every entry and every listed model as a gateway account names it (with
 * adds {} and adds null, and the gateway's client and none), every way Pi names a model (each Pi provider, sign-in and
 * model id the readings carry, and Pi's own catalog where it is given), and the consistency check's routes (R8 among
 * them: a login and its API fallback, an account that names nothing).
 */
export function compareReadings(dataset: Dataset, readings: readonly ProviderReadings[], piModels: Record<string, Record<string, unknown>> = {}): Comparison {
  const held = heldOf(readings, dataset.pi_providers);
  const meta = dataset.meta as { dataset_version: string; generated_at: string };
  const generatedAt = meta.generated_at;
  const summaries = dataset.summaries as Summary[];
  const byRef = new Map(summaries.map((one) => [one.ref, one]));
  const result: Comparison = { dataset: meta.dataset_version, routes: 0, cases: 0, differences: 0, first: [], by_kind: {}, readings: { entries: 0, listed: 0, periods_beyond_one: 0, with_pi: 0 } };
  for (const one of readings.flatMap((provider) => provider.readings)) {
    if (one.entry) result.readings.entries += 1;
    else result.readings.listed += 1;
    if (one.prices.filter((period) => !period.introductory).length > 1) result.readings.periods_beyond_one += 1;
    if (one.pi.length > 0) result.readings.with_pi += 1;
  }
  const run = (kind: string, label: string, route: Route, cases: Iterable<Situation>, clients: Array<string | null | undefined>) => {
    const counts = (result.by_kind[kind] ??= { routes: 0, cases: 0, differences: 0 });
    counts.routes += 1;
    result.routes += 1;
    for (const situation of cases) {
      for (const client of clients) {
        const options = client === undefined ? {} : { client };
        const reference = read(dataset, route, situation, options);
        const mine = readFromReadings(held, route, situation, options);
        counts.cases += 1;
        result.cases += 1;
        if (same(reference, mine)) continue;
        counts.differences += 1;
        result.differences += 1;
        if (result.first.length < 50) result.first.push({ route: label, situation, client: client ?? null, reference, readings: mine });
      }
    }
  };
  const account = (ref: string | null, adds: GatewayAccount["adds"]): GatewayAccount => ({ access: "key", answered: ref ? [ref] : [], expected: null, adds });

  // Every entry, named by one account, in every combination of what its data distinguishes.
  for (const one of summaries) {
    const dims = dimensionsOf([one], generatedAt);
    run("entry", one.ref, { kind: "provimux", model: one.model, accounts: [account(one.ref, {})] }, everyCase(dims), [PROVIMUX_CLIENT, null]);
    // A gateway that cannot say what it adds (R5), and one that adds each value.
    run("entry", `${one.ref} (adds null)`, { kind: "provimux", model: one.model, accounts: [account(one.ref, null)] }, eachAlone(dims, generatedAt), [undefined]);
    for (const value of dims.lifetimes) {
      if (value !== null) run("entry", `${one.ref} (adds ${value})`, { kind: "provimux", model: one.model, accounts: [account(one.ref, { "cache.retention": value })] }, eachAlone(dims, generatedAt), [undefined]);
    }
  }
  // Every listed model with no entry, and a ref nothing has.
  for (const provider of readings) {
    for (const one of provider.readings) if (!one.entry) run("listed", one.ref, { kind: "provimux", model: one.model, accounts: [account(one.ref, {})] }, [{ input_tokens: 0, lifetime: null, service_tier: null, at: generatedAt }], [undefined]);
    run("listed", `${provider.provider}/not-a-model`, { kind: "provimux", model: "not-a-model", accounts: [account(`${provider.provider}/not-a-model`, {})] }, [{ input_tokens: 0, lifetime: null, service_tier: null, at: generatedAt }], [undefined]);
  }
  // Every way Pi names a model: the ids the readings carry, those the summaries' Pi blocks name, and Pi's own catalog.
  const piRoutes = new Set<string>();
  for (const one of readings.flatMap((provider) => provider.readings)) for (const pi of one.pi) piRoutes.add(JSON.stringify([pi.sign_in === "api_key" ? "pi_key" : "pi_login", pi.provider, pi.model]));
  for (const one of summaries) {
    const split = one.pi ? splitRef(one.pi.ref) : null;
    if (split) for (const kind of ["pi_key", "pi_login"]) piRoutes.add(JSON.stringify([kind, split.provider, split.model]));
  }
  for (const [provider, models] of Object.entries(piModels)) for (const model of Object.keys(models)) for (const kind of ["pi_key", "pi_login"]) piRoutes.add(JSON.stringify([kind, provider, model]));
  for (const key of piRoutes) {
    const [kind, pi_provider, pi_model] = JSON.parse(key) as ["pi_key" | "pi_login", string, string];
    const route: Route = { kind, pi_provider, pi_model };
    const reached = held.pi.has(pi_provider) ? read(dataset, route, { input_tokens: 0, lifetime: null, service_tier: null, at: generatedAt }).entries.map((ref) => byRef.get(ref)!).filter(Boolean) : [];
    run("pi", `${pi_provider}/${pi_model} (${kind})`, route, eachAlone(dimensionsOf(reached, generatedAt), generatedAt), [undefined]);
  }
  // The consistency check's routes and cases (scripts/lib/clients-check/routes.ts).
  for (const one of routesOf(dataset, piModels)) run("check", `${one.group}: ${one.id}`, one.route, one.cases.map((item) => item.situation), [undefined]);
  return result;
}
