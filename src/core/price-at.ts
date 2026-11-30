// The price in effect at one instant: the base rates, with every rule applied whose condition is about the date of the
// request alone and holds at that instant. Worked out once, when the data is built, at the publication time
// (`generated_at`): the summary's price_in and price_out, which the table, the price tile and the page description
// print. A rule whose condition reads anything else (service tier, context size, the hour) is a conditional rate and
// stays out of it, as before.
import type { Json } from "./merge.ts";
import type { Condition, Pricing, PricingRule } from "./policy-contract.ts";
import { covers, lifetimeKey, product } from "./policies.ts";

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
 * Whether a condition holds at `at` from the date of the request alone: true, false, or null where it reads anything
 * else or a value that is not a date (an `all` with one false part is false, an `any` with one true part is true).
 * With a `lifetime`, a predicate on the cache lifetime the request asks for (`cache.retention_s`,
 * `cache.retention_value`) is read too, as for a request that asks for that lifetime.
 */
export function holdsAt(condition: Condition, at: number, lifetime: Lifetime | null = null): boolean | null {
  switch (condition.kind) {
    case "predicate": {
      if (lifetime !== null && (condition.field === "cache.retention_s" || condition.field === "cache.retention_value")) return lifetimeHolds(condition, lifetime);
      if (condition.field !== "request.date") return null;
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
      const values = condition.conditions.map((item) => holdsAt(item, at, lifetime));
      return values.includes(false) ? false : values.includes(null) ? null : true;
    }
    case "any": {
      const values = condition.conditions.map((item) => holdsAt(item, at, lifetime));
      return values.includes(true) ? true : values.includes(null) ? null : false;
    }
    case "not": {
      const value = holdsAt(condition.condition, at, lifetime);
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
/** The next instant at which the rates in effect change, what they are from then, and the date rules that begin or end holding then. */
export interface NextPriceChange { at: string; rates: RateInEffect[]; begins: string[]; ends: string[] }
/** The price of an entry at the publication time (`price_at_publication` of a summary). */
export interface PriceAtPublication { rates: RateInEffect[]; date_rules: DateRuleState[]; next_change: NextPriceChange | null }

/** Whether a condition reads the date of the request and nothing else, with values that are dates. */
function dateOnly(condition: Condition | null): boolean {
  if (condition === null) return false;
  const reads = (item: Condition): boolean =>
    item.kind === "predicate" ? item.field === "request.date" : item.kind === "not" ? reads(item.condition) : item.kind === "all" || item.kind === "any" ? item.conditions.every(reads) : false;
  return reads(condition) && holdsAt(condition, 0) !== null;
}

/** Every instant at which a predicate on `request.date` in the rules can change: a day's start and end, an instant and the millisecond after it. */
function dateBoundaries(rules: readonly PricingRule[]): number[] {
  const found = new Set<number>();
  const visit = (item: Condition): void => {
    if (item.kind === "predicate") {
      if (item.field !== "request.date") return;
      for (const value of item.op === "in" && Array.isArray(item.value) ? item.value : [item.value]) {
        const span = dateSpan(value);
        if (span) for (const edge of span.end > span.start ? [span.start, span.end] : [span.start, span.start + 1]) found.add(edge);
      }
    } else if (item.kind === "not") visit(item.condition);
    else if (item.kind === "all" || item.kind === "any") item.conditions.forEach(visit);
  };
  for (const rule of rules) if (rule.when) visit(rule.when);
  return [...found].sort((a, b) => a - b);
}

const sameLifetime = (a: Lifetime | null, b: Lifetime | null): boolean => (a === null || b === null ? a === b : a.lifetime_s === b.lifetime_s && a.lifetime_value === b.lifetime_value);
const sameUnit = (a: PricingRule["unit"], b: PricingRule["unit"]): boolean => (a === null || b === null ? a === b : a.name === b.name && a.quantity === b.quantity);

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
 * replaced its rate and every multiply applied after it. A set that a later set replaced is not among them.
 */
function ratesAndSetters(pricing: Pricing, at: number | null): { rates: RateInEffect[]; setters: Set<string> } {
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
        if (rule.when === null || holdsAt(rule.when, at, lifetime) !== true) continue;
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

/**
 * The price of an entry at the publication time `at`, worked out once with its summary: the rate of every charge in
 * effect then (`ratesAt`), whether each rule whose condition is the date alone holds then and whether it sets one of
 * those rates (a rule that holds sets none once a rule listed after it has replaced every rate it set: a price "from
 * December" after the price "from January" began), and the next instant after it at which the rates in effect change,
 * with the rates from then. Nothing in it is the publication time itself, so two publications between the same two
 * changes give the same object.
 */
export function priceAtPublication(pricing: Pricing, at: number | null): PriceAtPublication {
  const { rates, setters } = ratesAndSetters(pricing, at);
  if (at === null) return { rates, date_rules: [], next_change: null };
  const rules = pricing.rules ?? [];
  const dated = rules.filter((rule) => dateOnly(rule.when));
  const date_rules = dated.map((rule) => ({ id: rule.id, holds: holdsAt(rule.when!, at) === true, sets_rate: setters.has(rule.id) }));
  let next_change: NextPriceChange | null = null;
  if (pricing.rule_order === "listed") {
    const now = JSON.stringify(rates);
    for (const edge of dateBoundaries(rules)) {
      if (edge <= at) continue;
      const then = ratesAt(pricing, edge);
      if (JSON.stringify(then) === now) continue;
      const before = dated.map((rule) => holdsAt(rule.when!, edge - 1) === true);
      const after = dated.map((rule) => holdsAt(rule.when!, edge) === true);
      next_change = {
        at: new Date(edge).toISOString(),
        rates: then,
        begins: dated.filter((_, i) => after[i] && !before[i]).map((rule) => rule.id),
        ends: dated.filter((_, i) => before[i] && !after[i]).map((rule) => rule.id),
      };
      break;
    }
  }
  return { rates, date_rules, next_change };
}
