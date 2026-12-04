// The price in effect at one instant: the base rates, with every rule applied whose condition is about the date of the
// request alone and holds at that instant. Worked out once, when the data is built, at the publication time
// (`generated_at`): the summary's price_in and price_out, which the table, the price tile and the page description
// print. A rule whose condition reads anything else (service tier, context size, the hour) is a conditional rate and
// stays out of it, as before.
import type { Json } from "./merge.ts";
import type { Condition, Pricing, PricingRule } from "./policy-contract.ts";
import { covers, lifetimeKey, product } from "./policies.ts";
import type { PriceTier } from "./safe.ts";

const DAY_MS = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/;

/**
 * The span a value of `request.date` names, in milliseconds since the epoch: a date is the whole day in UTC, from its
 * 00:00 to the next day's; an instant (ISO 8601 in UTC, ending in Z) is that instant. Null = neither.
 */
export function dateSpan(value: Json): { start: number; end: number } | null {
  if (typeof value !== "string") return null;
  if (DATE.test(value)) {
    const start = Date.parse(`${value}T00:00:00Z`);
    return Number.isNaN(start) || new Date(start).toISOString().slice(0, 10) !== value ? null : { start, end: start + DAY_MS };
  }
  if (INSTANT.test(value)) {
    const start = Date.parse(value);
    return Number.isNaN(start) ? null : { start, end: start };
  }
  return null;
}

/** Whether `at` is in the span a value names: a day holds from its start to the next day's; an instant at itself. */
const within = (span: { start: number; end: number }, at: number): boolean => (span.end > span.start ? at >= span.start && at < span.end : at === span.start);

/** The cache lifetime a request asks for, as a cache-write price is keyed by it (`lifetimeKey`, src/core/policies.ts). */
export interface Lifetime { lifetime_s: number | null; lifetime_value: string | null }

/** Whether a predicate on the cache lifetime holds for a request that asks for `lifetime`: null where it cannot say. */
function lifetimeHolds(condition: Extract<Condition, { kind: "predicate" }>, lifetime: Lifetime): boolean | null {
  const { field, op, value } = condition;
  const asked = field === "cache.retention_s" ? lifetime.lifetime_s : field === "cache.retention_value" ? lifetime.lifetime_value : null;
  if (asked === null) return null;
  if (op === "in") return Array.isArray(value) && value.every((item) => typeof item === typeof asked) ? value.includes(asked) : null;
  if (typeof value !== typeof asked) return null;
  if (op === "eq") return value === asked;
  if (typeof asked !== "number" || typeof value !== "number") return null;
  if (op === "gt") return asked > value;
  if (op === "gte") return asked >= value;
  if (op === "lt") return asked < value;
  if (op === "lte") return asked <= value;
  return null;
}

/**
 * What else of a request a price reads, beside its date and the lifetime it asks for (since 1.20.0): its size, the
 * input tokens it carries (`request.context_tokens`), and the service tier it names (`request.service_tier`). Null =
 * not read: a predicate on it is then neither true nor false, and the rule stays out, as in `rates`.
 */
export interface Asked { context_tokens: number | null; service_tier: string | null }
const NOTHING_ASKED: Asked = { context_tokens: null, service_tier: null };

/** Whether a predicate on the request's size or service tier holds for `asked`: null where it cannot say. */
function askedHolds(condition: Extract<Condition, { kind: "predicate" }>, asked: Asked): boolean | null {
  const { field, op, value } = condition;
  if (field === "request.service_tier") {
    const tier = asked.service_tier;
    if (tier === null) return null;
    if (op === "eq") return typeof value === "string" ? value === tier : null;
    if (op === "in") return Array.isArray(value) && value.every((item) => typeof item === "string") ? value.includes(tier) : null;
    return null;
  }
  const size = asked.context_tokens;
  if (size === null || typeof value !== "number") return null;
  if (op === "gt") return size > value;
  if (op === "gte") return size >= value;
  if (op === "lt") return size < value;
  if (op === "lte") return size <= value;
  if (op === "eq") return size === value;
  return null;
}

/**
 * Whether a condition holds at `at` from the date of the request alone: true, false, or null where it reads anything
 * else or a value that is not a date (an `all` with one false part is false, an `any` with one true part is true).
 * With a `lifetime`, a predicate on the cache lifetime the request asks for (`cache.retention_s`,
 * `cache.retention_value`) is read too, as for a request that asks for that lifetime; with `asked`, a predicate on the
 * request's size or the service tier it names. Without an instant (`at` null) a predicate on the date is null.
 */
export function holdsAt(condition: Condition, at: number | null, lifetime: Lifetime | null = null, asked: Asked = NOTHING_ASKED): boolean | null {
  switch (condition.kind) {
    case "predicate": {
      if (lifetime !== null && (condition.field === "cache.retention_s" || condition.field === "cache.retention_value")) return lifetimeHolds(condition, lifetime);
      if (condition.field === "request.context_tokens" || condition.field === "request.service_tier") return askedHolds(condition, asked);
      if (condition.field !== "request.date" || at === null) return null;
      const { op, value } = condition;
      if (op === "in") {
        if (!Array.isArray(value)) return null;
        const spans = value.map(dateSpan);
        return spans.some((span) => span === null) ? null : spans.some((span) => within(span!, at));
      }
      const span = dateSpan(value);
      if (span === null) return null;
      // A day ends where the next begins; an instant is a point.
      if (op === "gte") return at >= span.start;
      if (op === "gt") return span.end > span.start ? at >= span.end : at > span.start;
      if (op === "lt") return at < span.start;
      if (op === "lte") return span.end > span.start ? at < span.end : at <= span.start;
      if (op === "eq") return within(span, at);
      return null;
    }
    case "all": {
      const values = condition.conditions.map((item) => holdsAt(item, at, lifetime, asked));
      return values.includes(false) ? false : values.includes(null) ? null : true;
    }
    case "any": {
      const values = condition.conditions.map((item) => holdsAt(item, at, lifetime, asked));
      return values.includes(true) ? true : values.includes(null) ? null : false;
    }
    case "not": {
      const value = holdsAt(condition.condition, at, lifetime, asked);
      return value === null ? null : !value;
    }
    default:
      return null;
  }
}

/**
 * The price of text input or output per million tokens in US dollars at `at`. The base rate (the only one, or the last
 * listed), then, where the rules apply in listed order, each rule on the same charge whose condition holds at `at` from
 * the date alone: a set replaces the rate, a multiply scales it. Without an instant, or with rules whose order is not
 * established, the base rate. Null = no base rate in that unit.
 */
export function priceAt(pricing: Pricing, side: "input" | "output", at: number | null = null): number | null {
  const meter = `text.${side}`;
  const perMillion = (rule: { currency: string | null; unit: { name: string; quantity: number | null } | null }): boolean => rule.currency === "USD" && rule.unit?.name === "token" && rule.unit.quantity === 1000000;
  const rules = pricing.rules ?? [];
  const bases = rules.filter((rule) => rule.meter === meter && rule.when === null && rule.operation === "set" && perMillion(rule));
  let price = (bases.length === 1 ? bases[0]!.amount : pricing.rule_order === "listed" ? bases.at(-1)?.amount : undefined) ?? null;
  if (price === null || at === null || pricing.rule_order !== "listed") return price;
  for (const rule of rules) {
    if (rule.when === null || holdsAt(rule.when, at) !== true) continue;
    if (rule.operation === "set" && rule.meter === meter && perMillion(rule)) price = rule.amount;
    else if (rule.operation === "multiply" && covers(rule.meter, meter)) price = product(price, rule.amount);
  }
  return price;
}

// ---- every charge at the publication time, which date-only rule holds, and the next dated change

/** A rate in effect: a charge, the cache lifetime it is keyed by where it is (else both null), and its price. */
export interface RateInEffect {
  meter: string;
  lifetime_s: number | null;
  lifetime_value: string | null;
  amount: number;
  currency: string | null;
  unit: PricingRule["unit"];
}
/**
 * A rule whose condition is the date of the request alone, at the publication time: whether it holds then, and whether
 * it sets a rate in effect then (it holds, and for a charge no rule listed after it has replaced what it set).
 */
export interface DateRuleState { id: string; holds: boolean; sets_rate: boolean }
/**
 * The next instant at which the price changes, what it is from then (the rates, and since 1.20.0 the price by size),
 * and the rules on the date that begin or end holding then.
 */
export interface NextPriceChange { at: string; rates: RateInEffect[]; begins: string[]; ends: string[]; tiers: PriceTier[] }
/** The price of a request that names one service tier (since 1.20.0): its rates, by size, and its next dated change. */
export interface ServiceTierPrice { value: string; rates: RateInEffect[]; tiers: PriceTier[]; next_change: NextPriceChange | null }
/** The price of an entry at the publication time (`price_at_publication` of a summary). */
export interface PriceAtPublication { rates: RateInEffect[]; date_rules: DateRuleState[]; next_change: NextPriceChange | null; tiers: PriceTier[]; service_tiers: ServiceTierPrice[] }

/** Whether a condition reads the date of the request and nothing else, with values that are dates. */
function dateOnly(condition: Condition | null): boolean {
  if (condition === null) return false;
  const reads = (item: Condition): boolean =>
    item.kind === "predicate" ? item.field === "request.date" : item.kind === "not" ? reads(item.condition) : item.kind === "all" || item.kind === "any" ? item.conditions.every(reads) : false;
  return reads(condition) && holdsAt(condition, 0) !== null;
}

/** Every predicate of a condition, in order. */
function predicates(condition: Condition | null): Extract<Condition, { kind: "predicate" }>[] {
  if (condition === null) return [];
  if (condition.kind === "predicate") return [condition];
  if (condition.kind === "not") return predicates(condition.condition);
  if (condition.kind === "all" || condition.kind === "any") return condition.conditions.flatMap(predicates);
  return [];
}

/** Every instant at which a predicate on `request.date` in the rules can change: a day's start and end, an instant and the millisecond after it. */
function dateBoundaries(rules: readonly PricingRule[]): number[] {
  const found = new Set<number>();
  for (const item of rules.flatMap((rule) => predicates(rule.when))) {
    if (item.field !== "request.date") continue;
    for (const value of item.op === "in" && Array.isArray(item.value) ? item.value : [item.value]) {
      const span = dateSpan(value);
      if (span) for (const edge of span.end > span.start ? [span.start, span.end] : [span.start, span.start + 1]) found.add(edge);
    }
  }
  return [...found].sort((a, b) => a - b);
}

/** Fold terms whose truth is fixed for all requests from the publication onward. */
function visibleCondition(condition: Condition, times: readonly number[]): Condition | boolean {
  const states = times.map((at) => holdsAt(condition, at));
  if (states.every((holds) => holds === false)) return false;
  if (states.every((holds) => holds === true)) return true;
  if (condition.kind === "not") {
    const inner = visibleCondition(condition.condition, times);
    if (typeof inner === "boolean") return !inner;
    return inner === condition.condition ? condition : { ...condition, condition: inner };
  }
  if (condition.kind !== "all" && condition.kind !== "any") return condition;
  const children = condition.conditions.map((child) => visibleCondition(child, times));
  if (condition.kind === "any" && children.includes(true)) return true;
  if (condition.kind === "all" && children.includes(false)) return false;
  const remaining = children.filter((child) => typeof child !== "boolean");
  if (remaining.length === 0) return condition.kind === "all";
  if (remaining.length === condition.conditions.length && remaining.every((child, i) => child === condition.conditions[i])) return condition;
  return remaining.length === 1 ? remaining[0]! : { ...condition, conditions: remaining };
}

/** View of tariff rules for HTML. Keep current/future terms and leave the underlying v1 publication intact. */
export function visiblePricingRules(rules: readonly PricingRule[] | null, at: number): PricingRule[] {
  return (rules ?? []).flatMap((rule) => {
    if (!rule.when || !Number.isFinite(at)) return [rule];
    const edges = dateBoundaries([rule]);
    if (edges.length === 0) return [rule];
    const when = visibleCondition(rule.when, [at, ...edges.filter((edge) => edge > at)]);
    if (when === false) return [];
    return [when === rule.when ? rule : { ...rule, when: when === true ? null : when }];
  });
}

/** The list rate is already in effect when the introductory price's exclusive end is reached. */
export function visibleIntroductory(intro: Pricing["introductory"], at: number): Pricing["introductory"] {
  return intro && !(Date.parse(intro.list_from) <= at) ? intro : null;
}

/**
 * The sizes at which a predicate on `request.context_tokens` can change, as thresholds of a tier (a request above N
 * tokens): `gt N` and `lte N` change above N, `gte N` and `lt N` above N less 1, `eq N` at N. Whole numbers of 0 or more, ascending.
 */
function sizeBoundaries(rules: readonly PricingRule[]): number[] {
  const found = new Set<number>();
  for (const item of rules.flatMap((rule) => predicates(rule.when))) {
    if (item.field !== "request.context_tokens" || typeof item.value !== "number") continue;
    const value = item.value;
    const edges = item.op === "gt" || item.op === "lte" ? [value] : item.op === "gte" || item.op === "lt" ? [value - 1] : item.op === "eq" ? [value - 1, value] : [];
    for (const edge of edges) if (Number.isInteger(edge) && edge >= 0) found.add(edge);
  }
  return [...found].sort((a, b) => a - b);
}

/** The values of `request.service_tier` the rules name (`eq`, and each of an `in`), in the order of the rules. */
function serviceTierValues(rules: readonly PricingRule[]): string[] {
  const found: string[] = [];
  for (const item of rules.flatMap((rule) => predicates(rule.when))) {
    if (item.field !== "request.service_tier" || (item.op !== "eq" && item.op !== "in")) continue;
    for (const value of Array.isArray(item.value) ? item.value : [item.value]) if (typeof value === "string" && !found.includes(value)) found.push(value);
  }
  return found;
}

/** The lifetime a condition asks for among its parts (an `all` of a lifetime and anything else), as `lifetimeKey` reads one predicate. Null = none. */
function lifetimeIn(condition: Condition | null): Lifetime | null {
  if (condition === null) return null;
  if (condition.kind === "predicate") return lifetimeKey({ operation: "set", when: condition });
  if (condition.kind !== "all") return null;
  for (const item of condition.conditions) {
    const found = lifetimeIn(item);
    if (found) return found;
  }
  return null;
}

const sameLifetime = (a: Lifetime | null, b: Lifetime | null): boolean => (a === null || b === null ? a === b : a.lifetime_s === b.lifetime_s && a.lifetime_value === b.lifetime_value);
const sameUnit = (a: PricingRule["unit"], b: PricingRule["unit"]): boolean => (a === null || b === null ? a === b : a.name === b.name && a.quantity === b.quantity);
const asksNothing = (asked: Asked): boolean => asked.context_tokens === null && asked.service_tier === null;

/**
 * The rate of every charge at `at`, read as `priceAt` reads text input and output, for every charge and in its own
 * unit: the base rate (the only one, or the last listed), then each rule in listed order whose condition holds at `at`
 * from the date alone (a set in the same currency and unit replaces it, a multiply scales it). A cache-write price
 * keyed by a lifetime (`lifetimeKey`) is a rate of its own, read the same way for a request that asks for that
 * lifetime. Without an instant, or where the order of the rules is not established, the base rates alone. Rules that
 * read anything else (tier, context, region, the hour) are conditional rates and stay out.
 */
export function ratesAt(pricing: Pricing, at: number | null): RateInEffect[] {
  return ratesAndSetters(pricing, at).rates;
}

/**
 * `ratesAt`, with the ids of the conditional rules a rate in effect comes from: for each charge, the last set that
 * replaced its rate and every multiply applied after it. A set that a later set replaced is not among them. With
 * `asked` (since 1.20.0), the rates of a request of that size or that names that service tier: the rules that read
 * those are applied too, in the same order, and a charge or a lifetime only such a rule sets is a rate of its own.
 */
function ratesAndSetters(pricing: Pricing, at: number | null, asked: Asked = NOTHING_ASKED): { rates: RateInEffect[]; setters: Set<string> } {
  const setters = new Set<string>();
  const rules = pricing.rules ?? [];
  const live = at !== null && pricing.rule_order === "listed";
  // The charges, each with the lifetime it is keyed by, in the order of the rules that name them.
  const keys: { meter: string; lifetime: Lifetime | null }[] = [];
  const add = (meter: string, lifetime: Lifetime | null): void => {
    if (!keys.some((key) => key.meter === meter && sameLifetime(key.lifetime, lifetime))) keys.push({ meter, lifetime });
  };
  for (const rule of rules) {
    if (rule.operation !== "set") continue;
    const keyed = lifetimeKey(rule);
    if (rule.when === null) add(rule.meter, null);
    else if (keyed) add(rule.meter, keyed);
    else if (live && dateOnly(rule.when)) add(rule.meter, null);
    else if (live && !asksNothing(asked)) {
      // A rule of the size or the service tier asked for: its charge, with the lifetime it is keyed by among its parts.
      const lifetime = lifetimeIn(rule.when);
      if (holdsAt(rule.when, at, lifetime, asked) === true) add(rule.meter, lifetime);
    }
  }
  const rates: RateInEffect[] = [];
  for (const { meter, lifetime } of keys) {
    // The base: the unconditional rate, or for a lifetime the rate keyed by it.
    const bases = rules.filter((rule) => rule.meter === meter && rule.operation === "set" && (lifetime === null ? rule.when === null : sameLifetime(lifetimeKey(rule), lifetime)));
    const base = bases.length === 1 ? bases[0] : pricing.rule_order === "listed" ? bases.at(-1) : undefined;
    let rate: Omit<RateInEffect, "meter" | "lifetime_s" | "lifetime_value"> | null = base ? { amount: base.amount, currency: base.currency, unit: base.unit } : null;
    if (live && at !== null) {
      // A lifetime's rate is set by the rules that hold for a request asking for it, in their order: its own keyed rule,
      // and any rule on the date alone listed after it.
      if (lifetime !== null) rate = null;
      // The rules this charge's rate comes from: a set starts them again, a multiply joins them.
      let from: string[] = [];
      for (const rule of rules) {
        if (rule.when === null || holdsAt(rule.when, at, lifetime, asked) !== true) continue;
        if (rule.operation === "set" && rule.meter === meter && (rate === null || (rate.currency === rule.currency && sameUnit(rate.unit, rule.unit)))) {
          rate = { amount: rule.amount, currency: rule.currency, unit: rule.unit };
          from = [rule.id];
        } else if (rule.operation === "multiply" && rate !== null && covers(rule.meter, meter)) {
          rate = { ...rate, amount: product(rate.amount, rule.amount) };
          from.push(rule.id);
        }
      }
      if (rate) for (const id of from) setters.add(id);
    }
    if (rate) rates.push({ meter, lifetime_s: lifetime?.lifetime_s ?? null, lifetime_value: lifetime?.lifetime_value ?? null, ...rate });
  }
  return { rates, setters };
}

// ---- the price by size, and by service tier (since 1.20.0)

const perMillionUsd = (rate: RateInEffect): boolean => rate.currency === "USD" && rate.unit?.name === "token" && rate.unit.quantity === 1000000;

/** The four parts of a tier, and its cache-write prices by lifetime, read from the rates of a request of that size. */
function tierOf(threshold: number, rates: readonly RateInEffect[]): PriceTier {
  const usd = rates.filter(perMillionUsd);
  const plain = (meter: string): number | null => usd.find((rate) => rate.meter === meter && rate.lifetime_s === null && rate.lifetime_value === null)?.amount ?? null;
  const cache_write_lifetimes = usd
    .filter((rate) => rate.meter === "text.cache_write" && (rate.lifetime_s !== null || rate.lifetime_value !== null))
    .map((rate) => ({ lifetime_s: rate.lifetime_s, lifetime_value: rate.lifetime_value, price: rate.amount }));
  // A tier whose writes are keyed by lifetime and that has no plain write price: its cache_write is its default write,
  // the shortest lifetime (the first listed where none is in seconds), as a tier of safe.price has since 1.17.0.
  const timed = cache_write_lifetimes.filter((item) => item.lifetime_s !== null);
  const shortest = timed.length > 0 ? timed.reduce((a, b) => (b.lifetime_s! < a.lifetime_s! ? b : a)) : cache_write_lifetimes[0];
  return {
    input_tokens_above: threshold,
    input: plain("text.input"),
    output: plain("text.output"),
    cache_read: plain("text.cache_read"),
    cache_write: plain("text.cache_write") ?? shortest?.price ?? null,
    cache_write_lifetimes,
  };
}

/**
 * The price by size of a request at `at` that names `service_tier` (null = none): one tier per size at which the
 * price changes (`sizeBoundaries`), each the price of a request just above it, every rule in listed order that holds
 * for that size, that tier and that date applied. So every part is filled: a part no rule sets at that size keeps the
 * rate in effect below it. A size at which no part changes is no tier. Empty where the rules state no tier, and where
 * there is no instant or the order of the rules is not established.
 */
function tiersAt(pricing: Pricing, at: number | null, service_tier: string | null): PriceTier[] {
  if (at === null || pricing.rule_order !== "listed") return [];
  const tiers: PriceTier[] = [];
  for (const threshold of sizeBoundaries(pricing.rules ?? [])) {
    const below = tierOf(threshold, ratesAndSetters(pricing, at, { context_tokens: threshold, service_tier }).rates);
    const above = tierOf(threshold, ratesAndSetters(pricing, at, { context_tokens: threshold + 1, service_tier }).rates);
    if (JSON.stringify(above) !== JSON.stringify(below)) tiers.push(above);
  }
  return tiers;
}

/** The rates of a request that names `service_tier` (null = none), at `at`. */
const ratesOf = (pricing: Pricing, at: number | null, service_tier: string | null): RateInEffect[] =>
  service_tier === null ? ratesAt(pricing, at) : ratesAndSetters(pricing, at, { context_tokens: null, service_tier }).rates;

/**
 * The next instant after `at` at which the price of a request that names `service_tier` (null = none) changes, its
 * rates or its price by size, with both from then and the rules on the date that begin or end holding then. For the
 * base price (no tier) those are the rules on the date alone; for a service tier, every rule that reads the date and
 * begins or ends holding for a request that names that tier, at any size and lifetime (Ultra Fast 3 times the price
 * before a date and 6 times from it).
 */
function nextChange(pricing: Pricing, at: number, service_tier: string | null): NextPriceChange | null {
  if (pricing.rule_order !== "listed") return null;
  const rules = pricing.rules ?? [];
  const now = JSON.stringify([ratesOf(pricing, at, service_tier), tiersAt(pricing, at, service_tier)]);
  const dated = service_tier === null ? rules.filter((rule) => dateOnly(rule.when)) : rules.filter((rule) => predicates(rule.when).some((item) => item.field === "request.date"));
  // The requests a rule is read for: every size at which the price can change, and every lifetime a rule keys.
  const sizes = [null, ...sizeBoundaries(rules).map((threshold) => threshold + 1)];
  const lifetimes = [null, ...rules.map((rule) => lifetimeIn(rule.when)).filter((item): item is Lifetime => item !== null)];
  const holds = (rule: PricingRule, instant: number): boolean =>
    sizes.some((size) => lifetimes.some((lifetime) => holdsAt(rule.when!, instant, lifetime, { context_tokens: size, service_tier }) === true));
  for (const edge of dateBoundaries(rules)) {
    if (edge <= at) continue;
    const rates = ratesOf(pricing, edge, service_tier);
    const tiers = tiersAt(pricing, edge, service_tier);
    if (JSON.stringify([rates, tiers]) === now) continue;
    const before = dated.map((rule) => holds(rule, edge - 1));
    const after = dated.map((rule) => holds(rule, edge));
    return {
      at: new Date(edge).toISOString(),
      rates,
      begins: dated.filter((_, i) => after[i] && !before[i]).map((rule) => rule.id),
      ends: dated.filter((_, i) => before[i] && !after[i]).map((rule) => rule.id),
      tiers,
    };
  }
  return null;
}

/**
 * The price of an entry at the publication time `at`, worked out once with its summary: the rate of every charge in
 * effect then (`ratesAt`), whether each rule whose condition is the date alone holds then and whether it sets one of
 * those rates (a rule that holds sets none once a rule listed after it has replaced every rate it set: a price "from
 * December" after the price "from January" began), and the next instant after it at which the price changes, with the
 * rates from then. Since 1.20.0 also the price by size in effect (`tiersAt`), and the price of a request that names
 * each service tier the rules name, with its own next change. Nothing in it is the publication time itself, so two
 * publications between the same two changes give the same object.
 */
export function priceAtPublication(pricing: Pricing, at: number | null): PriceAtPublication {
  const { rates, setters } = ratesAndSetters(pricing, at);
  if (at === null) return { rates, date_rules: [], next_change: null, tiers: [], service_tiers: [] };
  const rules = pricing.rules ?? [];
  const date_rules = rules.filter((rule) => dateOnly(rule.when)).map((rule) => ({ id: rule.id, holds: holdsAt(rule.when!, at) === true, sets_rate: setters.has(rule.id) }));
  const listed = pricing.rule_order === "listed";
  const service_tiers = listed
    ? serviceTierValues(rules).map((value) => ({ value, rates: ratesOf(pricing, at, value), tiers: tiersAt(pricing, at, value), next_change: nextChange(pricing, at, value) }))
    : [];
  return { rates, date_rules, next_change: nextChange(pricing, at, null), tiers: tiersAt(pricing, at, null), service_tiers };
}
