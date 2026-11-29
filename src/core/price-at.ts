// The price in effect at one instant: the base rates, with every rule applied whose condition is about the date of the
// request alone and holds at that instant. Worked out once, when the data is built, at the publication time
// (`generated_at`): the summary's price_in and price_out, which the table, the price tile and the page description
// print. A rule whose condition reads anything else (service tier, context size, the hour) is a conditional rate and
// stays out of it, as before.
import type { Json } from "./merge.ts";
import type { Condition, Pricing } from "./policy-contract.ts";
import { covers, product } from "./policies.ts";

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

/**
 * Whether a condition holds at `at` from the date of the request alone: true, false, or null where it reads anything
 * else or a value that is not a date (an `all` with one false part is false, an `any` with one true part is true).
 */
export function holdsAt(condition: Condition, at: number): boolean | null {
  switch (condition.kind) {
    case "predicate": {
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
      const values = condition.conditions.map((item) => holdsAt(item, at));
      return values.includes(false) ? false : values.includes(null) ? null : true;
    }
    case "any": {
      const values = condition.conditions.map((item) => holdsAt(item, at));
      return values.includes(true) ? true : values.includes(null) ? null : false;
    }
    case "not": {
      const value = holdsAt(condition.condition, at);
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
