// The readings (/api/v1/readings/{provider}, since 1.25.0; docs/design/api-answers-first.md, section 2): one record per
// model of a provider, with every value a client uses already chosen when the data is built. A reading is made from the
// summaries, the listings and Pi's providers by the rules of the API guide's "Reading the data as a client" that need
// nothing of a request: R1 (what Pi calls the model), R7 (a limit the entry lacks, from the listing), the half of R5 that
// joins the cache.retention control with the safe lifetimes and the write prices, R6's measured lifetimes by client,
// and R3 and R4 as whole prices, period by period and row by row. What depends on a request stays with the client: which
// period holds its instant, which row its size and service tier, which lifetime it carries, and R8 over several readings.
//
// It chooses and never invents: every value is one the summaries or the listing publish, null stays null, and nothing
// is taken from another entry. Two readers that read a reading and the summaries it was made from give the same values
// (scripts/compare-readings.ts holds it to the reference reader over a whole dataset).
import type { Summary } from "./entries.ts";
import type { Listing, ListingModel } from "./listings.ts";
import type { PiProvider } from "./pi-providers.ts";
import type { Condition, RequestControl } from "./policy-contract.ts";
import { priceAtPublication, type PriceAtPublication, type RateInEffect } from "./price-at.ts";
import { withheldOnPurpose, type CacheWriteLifetime, type PriceTier, type SafeValue } from "./safe.ts";

/** Where a reading's limit is from: the safe value, or the provider's listing where the entry has none (R7). */
export interface ReadingLimit {
  value: number | null;
  from: "safe" | "listing" | null;
  at_least: boolean;
  unknown_reason: string | null;
}

/** A field a request carries, as a binding of the control names it, with the value to send. */
export interface ReadingSetting {
  location: "header" | "body" | "query";
  path: string;
  scope: "request" | "content_block" | null;
  value: unknown;
}

export interface ReadingLifetime {
  value: string | null;
  retention_s: number | null;
  profile: "short" | "long" | null;
  rely_on_s: number | null;
  /**
   * A client's own lifetime where it differs from rely_on_s. Always empty: the measured lifetime is pooled over the
   * clients that count (src/core/pooled.ts), and no client is published apart.
   */
  through: Array<{ client: string; rely_on_s: number }>;
  ask: Array<{ endpoints: string[] | null; settings: ReadingSetting[] }>;
}

export interface PriceRow {
  service_tier: string | null;
  input_tokens_up_to: number | null;
  input: number | null;
  output: number | null;
  cache_read: number | null;
  cache_write: Array<{ lifetime: string | null; price: number | null }>;
}

export interface PricePeriod {
  from: string | null;
  until: string | null;
  introductory: boolean;
  rows: PriceRow[];
}

export interface ReadingPi {
  provider: string;
  sign_in: "api_key" | "login";
  model: string;
}

export interface Reading {
  ref: string;
  provider: string;
  model: string;
  entry: boolean;
  name: string;
  names: string[];
  pi: ReadingPi[];
  access: "subscription" | "api" | null;
  billing: "per_use" | "reference" | "not_applicable" | "unknown" | null;
  price_from: string | null;
  price_conditions: string[];
  window: ReadingLimit;
  max_output: ReadingLimit;
  reasoning_levels: string[] | null;
  input_kinds: string[] | null;
  service_tiers: string[] | null;
  /** effort.updates of the entry: for a request format with no item in effort_by_api. Null = not stated. Since 1.28.0. */
  effort_updates: boolean | null;
  /** effort.default of the entry: for a request format with no item in effort_by_api. Null = nobody states it. Since 1.28.0. */
  default_effort: string | null;
  /** effort.apis of the entry: a request sent in one of these formats reads its item. Since 1.28.0. */
  effort_by_api: ReadingEffort[];
  lifetimes: ReadingLifetime[];
  prices: PricePeriod[];
}

/** The effort of a request sent in one format (an API of the entry that states its own). */
export interface ReadingEffort {
  api: string;
  effort_updates: boolean | null;
  default_effort: string | null;
}

/** The readings of one provider: what /api/v1/readings/{provider} answers in `data`. */
export interface ProviderReadings {
  provider: string;
  readings: Reading[];
}

/** The most periods a price walks through before the build gives up: a walk that does not end is a fault of the rules. */
export const MAX_PERIODS = 64;

/** The file of a provider's readings in the build, as an address of its files: what the Worker passes through. */
export const readingsFile = (provider: string): string => `/data/readings/${encodeURIComponent(provider)}.json`;

// ---- the lifetime a value asks for (R5), as the reference reader reads it

/** What a value of the cache.retention control selects: its option's seconds and profile; `selected` false = nothing. */
interface Asked {
  value: string | null;
  selected: boolean;
  retention_s: number | null;
  profile: "short" | "long" | null;
}

const retentionControl = (summary: Summary): RequestControl | undefined => summary.request_controls.items.find((item) => item.id === "cache.retention");

function askedFor(control: RequestControl | undefined, value: string | null): Asked {
  if (value === null) return { value: null, selected: true, retention_s: null, profile: "short" };
  // An option whose value is null is what a request sends when it names none: no value selects it.
  const option = (control?.options ?? []).find((one) => one.value !== null && String(one.value) === value);
  if (!option) return { value, selected: false, retention_s: null, profile: null };
  const seconds = option.attributes?.retention_s;
  const profile = option.attributes?.profile;
  return { value, selected: true, retention_s: typeof seconds === "number" ? seconds : null, profile: profile === "short" || profile === "long" ? profile : null };
}

/**
 * The value a request that carries none asks for: the control's default, else none. A default no option of the control
 * offers (an advisory control whose one option asks for another lifetime) is what a request gets by naming nothing:
 * none here, so the short profile, as on an entry with no control.
 */
function defaultValue(control: RequestControl | undefined): string | null {
  const value = control?.default?.value;
  if (value === null || value === undefined) return null;
  const text = String(value);
  return (control?.options ?? []).some((option) => option.value !== null && String(option.value) === text) ? text : null;
}

/** The cache-write price among rates keyed by lifetime and one not keyed, for the lifetime asked (R5). */
function writePrice(asked: Asked, keyed: readonly CacheWriteLifetime[], unkeyed: number | null): number | null {
  if (!asked.selected) return null;
  if (asked.value === null) {
    if (unkeyed !== null) return unkeyed;
    const timed = keyed.filter((one) => one.lifetime_s !== null).sort((a, b) => a.lifetime_s! - b.lifetime_s!);
    return timed[0]?.price ?? null;
  }
  const hit = keyed.find((one) => (asked.retention_s !== null && one.lifetime_s === asked.retention_s) || one.lifetime_value === asked.value);
  if (hit) return hit.price;
  // A write not keyed by any lifetime is the price of every lifetime; keyed by others only, this one has none.
  return keyed.length === 0 ? unkeyed : null;
}

/** The endpoints a condition of an option limits it to; null = every endpoint; undefined = a condition of another kind. */
function endpointsOf(when: Condition | null): string[] | null | undefined {
  if (when === null) return null;
  if (when.kind !== "predicate" || when.field !== "request.endpoint") return undefined;
  if (when.op === "eq" && typeof when.value === "string") return [when.value];
  if (when.op === "in" && Array.isArray(when.value) && when.value.every((item) => typeof item === "string")) return when.value as string[];
  return undefined;
}

/** How a request asks for a value of the control: one item per option of that value whose transport and scope are known. */
function askOf(control: RequestControl | undefined, value: string): ReadingLifetime["ask"] {
  if (!control || control.support !== "supported" || control.conditions.length > 0) return [];
  const ask: ReadingLifetime["ask"] = [];
  for (const option of control.options ?? []) {
    if (option.value === null || String(option.value) !== value) continue;
    const endpoints = endpointsOf(option.when);
    if (endpoints === undefined) continue;
    const settings = option.settings ?? control.bindings?.map((binding) => ({ ...binding, value: option.value })) ?? null;
    if (settings === null || settings.length === 0) continue;
    ask.push({ endpoints, settings: settings.map((one) => ({ location: one.location, path: one.path, scope: one.scope, value: one.value })) });
  }
  return ask;
}

/** One item of lifetimes, with what it selects (kept beside it to price the writes). */
interface LifetimeOf { item: ReadingLifetime; asked: Asked }

/**
 * R5 and R6: one item for a request that carries no value (the control's default, else the short profile with no
 * seconds), and one per value of the control's options, in their order. The seconds to rely on are the safe value of
 * the profile; `through` is empty: the measured value is pooled over the clients that count (src/core/pooled.ts) and
 * no client's own lifetime is published apart.
 */
function lifetimesOf(summary: Summary): LifetimeOf[] {
  const control = retentionControl(summary);
  const of = (value: string | null, asked: Asked): LifetimeOf => {
    const profile = asked.selected ? asked.profile : null;
    return {
      asked,
      item: {
        value,
        retention_s: asked.selected ? asked.retention_s : null,
        profile,
        rely_on_s: profile === null ? null : (profile === "short" ? summary.safe.cache_short : summary.safe.cache_long).value,
        through: [],
        ask: value === null ? [] : askOf(control, value),
      },
    };
  };
  const items = [of(null, askedFor(control, defaultValue(control)))];
  const seen = new Map<string, Asked>();
  for (const option of control?.options ?? []) {
    if (option.value === null) continue;
    // An advisory option (`attributes.advisory`) gives its lifetime only where its regime holds (v3 `cache.regimes`: the
    // request format and the request's own facts); elsewhere the request silently gets the default. A reading here
    // cannot say where, so the option is not offered as a lifetime: no request could rely on it.
    if (option.attributes?.advisory === true) continue;
    const value = String(option.value);
    const asked = askedFor(control, value);
    const held = seen.get(value);
    if (held) {
      // One value, two meanings: no client could tell which it asks for.
      const other = askedFor({ ...control!, options: [option] }, value);
      if (other.retention_s !== held.retention_s || other.profile !== held.profile) throw new Error(`${summary.ref}: two options of cache.retention with the value ${value} differ in seconds or profile`);
      continue;
    }
    seen.set(value, asked);
    items.push(of(value, asked));
  }
  return items;
}

// ---- the price, period by period (R3, R4, R5, row 9)

const isUsdPerMillion = (rate: RateInEffect): boolean => rate.currency === "USD" && rate.unit?.name === "token" && rate.unit.quantity === 1_000_000;
const keyed = (rate: { lifetime_s: number | null; lifetime_value: string | null }): boolean => rate.lifetime_s !== null || rate.lifetime_value !== null;

/**
 * The rows of one price (the base price, or a service tier's) from its rates and its tiers by size: one row below the
 * first tier and one per tier, each a whole price. A tier's part that is null keeps the part below it (R3).
 */
function rowsOf(serviceTier: string | null, rates: readonly RateInEffect[], tiers: readonly PriceTier[], lifetimes: readonly LifetimeOf[]): PriceRow[] {
  const text = rates.filter(isUsdPerMillion);
  const base = (meter: string): number | null => text.find((rate) => rate.meter === meter && !keyed(rate))?.amount ?? null;
  const writes = text.filter((rate) => rate.meter === "text.cache_write" && keyed(rate)).map((rate) => ({ lifetime_s: rate.lifetime_s, lifetime_value: rate.lifetime_value, price: rate.amount }));
  const plainWrite = base("text.cache_write");
  let part = { input: base("text.input"), output: base("text.output"), cache_read: base("text.cache_read") };
  let write = lifetimes.map((one) => writePrice(one.asked, writes, plainWrite));
  const sorted = [...tiers].sort((a, b) => a.input_tokens_above - b.input_tokens_above);
  const row = (upTo: number | null): PriceRow => ({ service_tier: serviceTier, input_tokens_up_to: upTo, ...part, cache_write: lifetimes.map((one, i) => ({ lifetime: one.item.value, price: write[i]! })) });
  const rows = [row(sorted[0]?.input_tokens_above ?? null)];
  sorted.forEach((tier, i) => {
    part = { input: tier.input ?? part.input, output: tier.output ?? part.output, cache_read: tier.cache_read ?? part.cache_read };
    const tierWrites = tier.cache_write_lifetimes ?? [];
    if (tierWrites.length > 0 || tier.cache_write !== null) write = lifetimes.map((one) => writePrice(one.asked, tierWrites, tier.cache_write));
    rows.push(row(sorted[i + 1]?.input_tokens_above ?? null));
  });
  return rows;
}

/** Every row of the price at one instant: no service tier, then each service tier the rules name. */
const allRows = (price: PriceAtPublication, lifetimes: readonly LifetimeOf[]): PriceRow[] => [
  ...rowsOf(null, price.rates, price.tiers, lifetimes),
  ...price.service_tiers.flatMap((tier) => rowsOf(tier.value, tier.rates, tier.tiers, lifetimes)),
];

const nullRow = (serviceTier: string | null, upTo: number | null, lifetimes: readonly LifetimeOf[]): PriceRow => ({
  service_tier: serviceTier,
  input_tokens_up_to: upTo,
  input: null,
  output: null,
  cache_read: null,
  cache_write: lifetimes.map((one) => ({ lifetime: one.item.value, price: null })),
});

const iso = (ms: number): string => new Date(ms).toISOString();
const noPrice = (row: PriceRow): boolean => row.input === null && row.output === null && row.cache_read === null && row.cache_write.every((one) => one.price === null);

/**
 * The price from generated_at on, one period per span between two dated changes. The price of each period is
 * priceAtPublication at its first instant (src/core/price-at.ts), so every dated change of the rules is a period of its
 * own, of the base price and of every service tier alike, not only the next. Where pricing.introductory begins its list
 * price after generated_at, the first period is the introductory price: the text input and output price on the row of
 * no service tier below the first size, and every other part and row null (R4).
 */
function pricesOf(summary: Summary, generatedAt: number, lifetimes: readonly LifetimeOf[]): PricePeriod[] {
  if (summary.pricing.billing === "not_applicable") return [];
  const periods: PricePeriod[] = [];
  const intro = summary.pricing.introductory;
  const listFrom = intro ? Date.parse(`${intro.list_from}T00:00:00Z`) : null;
  let at = generatedAt;
  if (intro && listFrom !== null && generatedAt < listFrom) {
    const published = summary.price_at_publication;
    const sizes = [...published.tiers].map((tier) => tier.input_tokens_above).sort((a, b) => a - b);
    const first = { ...nullRow(null, sizes[0] ?? null, lifetimes), input: intro.price_in, output: intro.price_out };
    const rows = [first, ...sizes.map((_, i) => nullRow(null, sizes[i + 1] ?? null, lifetimes)), ...published.service_tiers.map((tier) => nullRow(tier.value, null, lifetimes))];
    periods.push({ from: null, until: iso(listFrom), introductory: true, rows });
    at = listFrom;
  }
  for (;;) {
    if (periods.length >= MAX_PERIODS) throw new Error(`${summary.ref}: its price changes more than ${MAX_PERIODS} times; the walk through its dated rules does not end`);
    // At generated_at the summary's own price, which is the same object (src/core/price-at.ts).
    const price = at === generatedAt ? summary.price_at_publication : priceAtPublication(summary.pricing, at);
    const next = [price.next_change, ...price.service_tiers.map((tier) => tier.next_change)]
      .filter((change) => change !== null)
      .map((change) => Date.parse(change!.at))
      .filter((instant) => instant > at)
      .sort((a, b) => a - b)[0];
    periods.push({ from: periods.length === 0 ? null : iso(at), until: next === undefined ? null : iso(next), introductory: false, rows: allRows(price, lifetimes) });
    if (next === undefined) break;
    at = next;
  }
  // No row of any period with a known part: no per-token price is known.
  return periods.every((period) => period.rows.every(noPrice)) ? [] : periods;
}

// ---- limits and what a model accepts (R7, rows 3, 19, 20)

/** The listing's row of a model: the row whose entry it is, else the row with its id. */
function listingRow(rows: readonly ListingModel[], provider: string, model: string): ListingModel | null {
  return rows.find((row) => row.entry?.provider === provider && row.entry.model === model) ?? rows.find((row) => row.id === model) ?? null;
}

function limitOf(safe: Pick<SafeValue, "value" | "at_least" | "source" | "sources"> & { unknown_reason: { text: string } | null } | null, listed: number | null): ReadingLimit {
  if (safe && safe.value !== null) return { value: safe.value, from: "safe", at_least: safe.at_least, unknown_reason: null };
  const reason = safe?.unknown_reason?.text ?? null;
  // A limit providers.dev withholds on purpose is no gap: the listing's figure never replaces it.
  const fill = safe && withheldOnPurpose(safe) ? null : listed;
  return fill !== null ? { value: fill, from: "listing", at_least: false, unknown_reason: reason } : { value: null, from: null, at_least: false, unknown_reason: reason };
}

const accepted = (row: ListingModel | null): Pick<Reading, "reasoning_levels" | "input_kinds"> => ({
  reasoning_levels: row?.reasoning ? (row.reasoning.supported === false ? [] : (row.reasoning.levels ?? null)) : null,
  input_kinds: row?.input_modalities ?? null,
});

const namesOf = (model: string, row: ListingModel | null): string[] => [...new Set([model, ...(row ? [row.id, ...row.aliases, ...row.variants] : [])])];

/** The values of the service_tier control; [] where a request cannot name one, null where that is not stated. */
function serviceTiersOf(summary: Summary): string[] | null {
  const control = summary.request_controls.items.find((item) => item.id === "service_tier");
  if (!control) return null;
  if (control.support === "unsupported") return [];
  if (control.options === null) return null;
  return [...new Set(control.options.filter((one) => one.value !== null).map((one) => String(one.value)))];
}

const ACCESS = new Set(["subscription", "api"]);

/** The summary's effort; undefined on a summary made before 1.28.0, which has none. */
const effortOfCopy = (summary: Summary): Summary["effort"] | undefined => (summary as { effort?: Summary["effort"] }).effort;

function entryReading(summary: Summary, row: ListingModel | null, generatedAt: number): Reading {
  const lifetimes = lifetimesOf(summary);
  return {
    ref: summary.ref,
    provider: summary.provider,
    model: summary.model,
    entry: true,
    name: summary.name,
    names: namesOf(summary.model, row),
    pi: [],
    access: ACCESS.has(summary.access) ? (summary.access as Reading["access"]) : null,
    billing: summary.pricing.billing,
    price_from: summary.price_from,
    price_conditions: [...summary.pricing.conditions],
    window: limitOf(summary.safe.input_window, row ? (row.max_input ?? row.context_window) : null),
    max_output: limitOf(summary.safe.max_output, row?.max_output ?? null),
    ...accepted(row),
    service_tiers: serviceTiersOf(summary),
    // The effort as the entry states it (src/core/effort.ts): no source, no other entry. A summary made before 1.28.0
    // has no effort: nothing stated, as on a reading of that copy.
    effort_updates: effortOfCopy(summary)?.updates ?? null,
    default_effort: effortOfCopy(summary)?.default ?? null,
    effort_by_api: (effortOfCopy(summary)?.apis ?? []).map((one) => ({ api: one.api, effort_updates: one.updates, default_effort: one.default })),
    lifetimes: lifetimes.map((one) => one.item),
    prices: pricesOf(summary, generatedAt, lifetimes),
  };
}

function listedReading(provider: string, row: ListingModel): Reading {
  return {
    ref: `${provider}/${row.id}`,
    provider,
    model: row.id,
    entry: false,
    name: row.name ?? row.id,
    names: namesOf(row.id, row),
    pi: [],
    access: null,
    billing: null,
    price_from: null,
    price_conditions: [],
    window: limitOf(null, row.max_input ?? row.context_window),
    max_output: limitOf(null, row.max_output),
    ...accepted(row),
    service_tiers: null,
    effort_updates: null,
    default_effort: null,
    effort_by_api: [],
    lifetimes: [],
    prices: [],
  };
}

// ---- what Pi calls each model (R1)

/**
 * For each way Pi signs in to each of its providers, at the providers.dev providers that way is: the Pi model ids a
 * request may name, and the readings each reaches. At one provider, the entry whose pi.ref is Pi's provider/model, else
 * the entry with that id. Where no provider of the way has an entry for the id, each one's listed model with that id.
 */
function addPi(readings: Map<string, Reading[]>, byRef: Map<string, Reading>, entries: Map<string, Summary[]>, piProviders: readonly PiProvider[]): void {
  for (const pi of piProviders) {
    for (const [sign_in, way] of [["api_key", pi.api_key], ["login", pi.login]] as const) {
      if (!way || way.providers.length === 0) continue;
      const ids = new Set<string>();
      for (const id of way.providers) {
        for (const one of entries.get(id) ?? []) {
          if (one.pi?.ref.startsWith(`${pi.pi_provider}/`)) ids.add(one.pi.ref.slice(pi.pi_provider.length + 1));
          ids.add(one.model);
        }
        for (const reading of readings.get(id) ?? []) if (!reading.entry) ids.add(reading.model);
      }
      for (const model of ids) {
        const item: ReadingPi = { provider: pi.pi_provider, sign_in, model };
        const piRef = `${pi.pi_provider}/${model}`;
        const found = way.providers.flatMap((id) => {
          const at = entries.get(id) ?? [];
          const summary = at.find((one) => one.pi?.ref === piRef) ?? at.find((one) => one.model === model);
          return summary ? [byRef.get(summary.ref)!] : [];
        });
        const reached = found.length > 0 ? found : way.providers.flatMap((id) => (readings.get(id) ?? []).filter((one) => !one.entry && one.model === model));
        for (const reading of reached) reading.pi.push(item);
      }
    }
  }
}

/**
 * Readings for catalog and listing providers: one per entry, in the order of the entries, then one per model of its
 * listing that has no entry, in the listing's order.
 */
export function readingsOf(input: { generated_at: string; providers: ReadonlyArray<{ id: string }>; entries: readonly Summary[] }, listings: readonly Listing[], piProviders: readonly PiProvider[]): ProviderReadings[] {
  const generatedAt = Date.parse(input.generated_at);
  const rowsBy = new Map(listings.map((listing) => [listing.provider, listing.models ?? []]));
  const entries = new Map<string, Summary[]>();
  for (const one of input.entries) (entries.get(one.provider) ?? entries.set(one.provider, []).get(one.provider)!).push(one);
  const readings = new Map<string, Reading[]>();
  const byRef = new Map<string, Reading>();
  const providers = new Set([...input.providers.map(({ id }) => id), ...rowsBy.keys()]);
  for (const id of providers) {
    const rows = rowsBy.get(id) ?? [];
    const at = entries.get(id) ?? [];
    const models = new Set(at.map((one) => one.model));
    const list = [
      ...at.map((one) => entryReading(one, listingRow(rows, id, one.model), generatedAt)),
      // A listed model with no entry: neither a row whose entry is an entry here nor one with an entry's id.
      ...rows.filter((row) => !models.has(row.id) && !(row.entry?.provider === id && models.has(row.entry.model))).map((row) => listedReading(id, row)),
    ];
    for (const one of list) if (one.entry) byRef.set(one.ref, one);
    readings.set(id, list);
  }
  addPi(readings, byRef, entries, piProviders);
  for (const list of readings.values()) for (const one of list) one.pi.sort((a, b) => (a.provider + a.sign_in + a.model < b.provider + b.sign_in + b.model ? -1 : 1));
  return Array.from(readings, ([provider, list]) => ({ provider, readings: list }));
}
