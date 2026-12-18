// The readings beside the reference reader (docs/design/api-answers-first.md, section 2: the acceptance of the
// readings). A client that reads the readings by the guide's five steps (src/core/reading.ts) must give, for every
// route and request from generated_at on, exactly the values the reference reader (scripts/lib/reference-reader.ts)
// gives over the summaries, the listings and Pi's providers the readings were made from. `compareReadings` runs both
// over every entry, every listed model, every way Pi reaches one and the consistency check's routes, each in every case
// its own data distinguishes (each size, lifetime, service tier, instant, and a gateway that adds nothing or cannot say),
// and lists every difference. Run by tests/readings.test.ts over the build's dataset.
import { heldOf, PROVIMUX_READER_CLIENT as PROVIMUX_CLIENT, readFromReadings } from "../../src/core/reading.ts";
import type { ProviderReadings } from "../../src/core/readings.ts";
import { routesOf, unlistedPiRoute } from "./clients-check/routes.ts";
import { read, splitRef, type Dataset, type GatewayAccount, type Route, type Situation, type Values } from "./reference-reader.ts";

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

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
  /** Absent from a summary made before 1.28.0: no format is read apart. */
  effort?: { apis: Array<{ api: string }> };
}

/** Each dimension of a request one entry's data distinguishes. */
interface Dimensions { sizes: Set<number>; lifetimes: Set<string | null>; tiers: Set<string | null>; instants: Set<string>; apis: Set<string | null> }

const NOT_NAMED = "not-a-value-of-any-control";

/**
 * The instants are generated_at and every instant the data names (a dated change, the first day of a list price after
 * an introductory one) with the millisecond before it, from generated_at on: a reading is the price from its
 * publication on, and a request is never made before the copy it reads was published. (Before it the two differ on
 * purpose: a reading keeps no past periods, so an instant before generated_at has no price, where the reference reader
 * still gives one, the introductory price where an introductory price ended before generated_at.)
 */
function dimensionsOf(summaries: readonly Summary[], generatedAt: string): Dimensions {
  const dims: Dimensions = { sizes: new Set([0]), lifetimes: new Set([null, NOT_NAMED]), tiers: new Set([null, NOT_NAMED]), instants: new Set([generatedAt]), apis: new Set([null, NOT_NAMED]) };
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
    // The request formats whose effort the entry states apart (1.28.0).
    for (const item of one.effort?.apis ?? []) dims.apis.add(item.api);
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

/**
 * Every combination of the dimensions (the cross product): each size with each lifetime, tier and instant. The request
 * format changes the effort values only, so it is varied alone, at the first instant.
 */
function* everyCase(dims: Dimensions): Iterable<Situation> {
  for (const at of dims.instants) for (const service_tier of dims.tiers) for (const lifetime of dims.lifetimes) for (const input_tokens of dims.sizes) yield { input_tokens, lifetime, service_tier, at };
  const [first] = dims.instants;
  for (const api of dims.apis) if (api !== null) yield { input_tokens: 0, lifetime: null, service_tier: null, at: first!, api };
}

/** Each dimension varied alone from the base request: for routes that reach several entries. */
function* eachAlone(dims: Dimensions, generatedAt: string): Iterable<Situation> {
  const base: Situation = { input_tokens: 0, lifetime: null, service_tier: null, at: generatedAt };
  yield base;
  for (const input_tokens of dims.sizes) if (input_tokens !== 0) yield { ...base, input_tokens };
  for (const lifetime of dims.lifetimes) if (lifetime !== null) yield { ...base, lifetime };
  for (const service_tier of dims.tiers) if (service_tier !== null) yield { ...base, service_tier };
  for (const at of dims.instants) if (at !== generatedAt) yield { ...base, at };
  for (const api of dims.apis) if (api !== null) yield { ...base, api };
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
 * model id the readings carry, and on each Pi provider a model providers.dev does not list), and the consistency
 * check's routes (R8 among them: a login and its API fallback, an account that names nothing).
 */
export function compareReadings(dataset: Dataset, readings: readonly ProviderReadings[]): Comparison {
  const meta = dataset.meta as { dataset_version: string; generated_at: string };
  const generatedAt = meta.generated_at;
  const held = heldOf(generatedAt, readings, dataset.pi_providers);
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
  // Every way Pi names a model: the ids the readings carry, those the summaries' Pi blocks name, and on each Pi provider
  // (the directory's Pi routes, laid out as pi_providers) the unlisted model, by both ways in.
  const piRoutes = new Set<string>();
  for (const one of readings.flatMap((provider) => provider.readings)) for (const pi of one.pi) piRoutes.add(JSON.stringify([pi.sign_in === "api_key" ? "pi_key" : "pi_login", pi.provider, pi.model]));
  for (const one of summaries) {
    const split = one.pi ? splitRef(one.pi.ref) : null;
    if (split) for (const kind of ["pi_key", "pi_login"]) piRoutes.add(JSON.stringify([kind, split.provider, split.model]));
  }
  for (const { pi_provider } of dataset.pi_providers as Array<{ pi_provider: string }>) {
    for (const kind of ["pi_key", "pi_login"] as const) {
      piRoutes.add(JSON.stringify([kind, pi_provider, unlistedPiRoute(dataset, kind, pi_provider).pi_model]));
    }
  }
  for (const key of piRoutes) {
    const [kind, pi_provider, pi_model] = JSON.parse(key) as ["pi_key" | "pi_login", string, string];
    const route: Route = { kind, pi_provider, pi_model };
    const reached = held.pi.has(pi_provider) ? read(dataset, route, { input_tokens: 0, lifetime: null, service_tier: null, at: generatedAt }).entries.map((ref) => byRef.get(ref)!).filter(Boolean) : [];
    run("pi", `${pi_provider}/${pi_model} (${kind})`, route, eachAlone(dimensionsOf(reached, generatedAt), generatedAt), [undefined]);
  }
  // The consistency check's routes and cases (scripts/lib/clients-check/routes.ts).
  for (const one of routesOf(dataset)) run("check", `${one.group}: ${one.id}`, one.route, one.cases.map((item) => item.situation), [undefined]);
  return result;
}
