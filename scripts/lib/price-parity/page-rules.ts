// Evaluate the authored rules in page order, independently of API table selection.
import type { Summary } from "../../../src/core/entries.ts";
import { holdsAt } from "../../../src/core/price-at.ts";
import { covers, lifetimeKey, product } from "../../../src/core/policies.ts";
import type { Condition, PricingRule } from "../../../src/core/policy-contract.ts";
import { durationId } from "../../../src/core/v3/conditions.ts";
import { REQUEST_OPTIONS } from "../../../src/core/v3/select.ts";
import type { Slot } from "./rates.ts";
import type { PriceRequest } from "./requests.ts";

const sameUnit = (rule: PricingRule, slot: Slot): boolean => rule.currency === slot.currency && (rule.unit?.name ?? null) === slot.unit && (rule.unit?.quantity ?? null) === slot.per;
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

type Truth = boolean | null;

/**
 * Whether a condition of the page holds for a request: true, false, or null where it reads what no fact of the request
 * says (a resolution, a holiday, an endpoint). `lifetime` is the cache lifetime the request asks for (a key); a rule
 * keyed by a lifetime sets that lifetime's write price, so with none asked it does not hold.
 */
export function holds(condition: Condition, request: PriceRequest, lifetime: string | null): Truth {
  switch (condition.kind) {
    case "all": {
      const values = condition.conditions.map((item) => holds(item, request, lifetime));
      return values.includes(false) ? false : values.includes(null) ? null : true;
    }
    case "any": {
      const values = condition.conditions.map((item) => holds(item, request, lifetime));
      return values.includes(true) ? true : values.includes(null) ? null : false;
    }
    case "not": {
      const value = holds(condition.condition, request, lifetime);
      return value === null ? null : !value;
    }
    case "predicate": {
      const { field, op, value } = condition;
      const named = op === "in" && Array.isArray(value) ? value : op === "eq" ? [value] : null;
      if (field === "request.date") return holdsAt(condition, Date.parse(request.at));
      if (field === "request.context_tokens") return holdsAt(condition, null, null, { context_tokens: request.input_tokens, service_tier: null });
      if (field === "request.service_tier") return named ? named.includes(request.service_tier) : null;
      if (field === "request.batch") return op === "eq" && typeof value === "boolean" ? value === request.batch : null;
      if (field === "request.region") return named ? named.includes(request.region) : null;
      if (field === "cache.retention_s") return lifetime === null ? false : op === "eq" && typeof value === "number" ? durationId(value) === lifetime : null;
      if (field === "cache.retention_value") return lifetime === null ? false : op === "eq" && typeof value === "string" ? value === lifetime : null;
      if (field === "cache.mode") return request.request_option === undefined || !named ? null : named.some((mode) => `cache:${String(mode)}` === request.request_option);
      if (field === "request.utc_hours" && typeof value === "string" && /^\d\d:\d\d$/.test(value)) {
        const at = new Date(request.at);
        const minute = at.getUTCHours() * 60 + at.getUTCMinutes();
        const edge = Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
        return op === "gte" ? minute >= edge : op === "lt" ? minute < edge : op === "gt" ? minute > edge : op === "lte" ? minute <= edge : null;
      }
      if (field === "request.utc_days" && named) return named.includes(DAYS[(new Date(request.at).getUTCDay() + 6) % 7] ?? "");
      return null;
    }
    default:
      return null;
  }
}

type PageValue = { value: number | null; state: "determined" | "undetermined" | "unordered" };

/**
 * The page's price of a charge at a request, by the page's rules in their listed order: a set in the charge's own
 * unit replaces its rate, a multiply on a scope that covers the charge scales an established rate (a multiplier of
 * tokens does not scale a charge per search). Undetermined where a rule on the charge reads what the request does not
 * say; unordered where the source does not establish the order and more than one rule applies.
 */
function pageValueAt(pricing: Summary["pricing"], slot: Slot, request: PriceRequest): PageValue {
  let rate: number | null = null;
  let undetermined = false;
  let applied = 0;
  for (const rule of pricing.rules ?? []) {
    const sets = rule.operation === "set" && rule.meter === slot.meter && sameUnit(rule, slot);
    const scales = rule.operation !== "set" && covers(rule.meter, slot.meter) && (slot.meter !== "web_search" || rule.meter === slot.meter);
    if (!sets && !scales) continue;
    const truth = rule.when === null ? true : holds(rule.when, request, slot.key);
    if (truth === false) continue;
    if (truth === null) {
      undetermined = true;
      continue;
    }
    if (sets) rate = rule.amount;
    else if (rate !== null) rate = product(rate, rule.amount);
    else continue;
    applied += 1;
  }
  if (pricing.rule_order !== "listed" && applied > 1) return { value: rate, state: "unordered" };
  return { value: rate, state: undetermined ? "undetermined" : "determined" };
}

/** `pageValueAt`, where a rule reads the cache mode and the request names none: the figure where every mode gives the same. */
export function pageValue(pricing: Summary["pricing"], slot: Slot, request: PriceRequest): PageValue {
  const found = pageValueAt(pricing, slot, request);
  if (found.state !== "undetermined" || request.request_option !== undefined) return found;
  const each = REQUEST_OPTIONS.map((request_option) => pageValueAt(pricing, slot, { ...request, request_option }));
  return each.every((item) => item.state === "determined" && item.value === each[0]!.value) ? each[0]! : found;
}

/** The conditional rules of the page that apply to a charge at a request: each holds there and sets or scales the charge. */
export function applying(pricing: Summary["pricing"], slot: Slot, request: PriceRequest): PricingRule[] {
  return (pricing.rules ?? []).filter((rule) => rule.when !== null && !lifetimeKey(rule)
    && ((rule.operation === "set" && rule.meter === slot.meter && sameUnit(rule, slot)) || (rule.operation !== "set" && covers(rule.meter, slot.meter)))
    && holds(rule.when, request, slot.key) !== false);
}

/** The fields of a condition that no request fact says, as the API names them in `withheld[].fields`. */
export function unreadFields(condition: Condition | null): string[] {
  if (condition === null) return [];
  const probe: PriceRequest = { service_tier: "standard", batch: false, region: "global", input_tokens: 0, at: "2026-01-01T00:00:00.000Z", cache_hint: "none", request_option: "cache:implicit" };
  if (condition.kind === "all" || condition.kind === "any") return [...new Set(condition.conditions.flatMap(unreadFields))];
  if (condition.kind === "not") return unreadFields(condition.condition);
  if (condition.kind !== "predicate") return ["?"];
  return holds(condition, probe, "5m") === null && !condition.field.startsWith("cache.") ? [condition.field.replace(/^request\./, "")] : [];
}

/** Every field a condition reads, as the API names a field (`request.` left out), and the keys of a condition it cannot parse. */
export function fieldsRead(condition: Condition | null, found = new Set<string>()): Set<string> {
  if (condition === null) return found;
  if (condition.kind === "all" || condition.kind === "any") condition.conditions.forEach((item) => fieldsRead(item, found));
  else if (condition.kind === "not") fieldsRead(condition.condition, found);
  else if (condition.kind === "predicate") found.add(condition.field.replace(/^request\./, ""));
  else if (condition.kind === "unknown") for (const key of condition.raw !== null && typeof condition.raw === "object" && !Array.isArray(condition.raw) ? Object.keys(condition.raw) : ["predicate"]) found.add(key);
  return found;
}

/** The service tiers a condition names. */
export function tiersNamed(condition: Condition | null, found = new Set<string>()): Set<string> {
  if (condition === null) return found;
  if (condition.kind === "all" || condition.kind === "any") condition.conditions.forEach((item) => tiersNamed(item, found));
  else if (condition.kind === "not") tiersNamed(condition.condition, found);
  else if (condition.kind === "predicate" && condition.field === "request.service_tier") for (const value of Array.isArray(condition.value) ? condition.value : [condition.value]) if (typeof value === "string") found.add(value);
  return found;
}

/** Whether a rule's dates ended before the publication: such a rule sets no rate any more. */
export function ended(condition: Condition | null, generatedAt: string): boolean {
  if (condition === null) return false;
  if (condition.kind === "all") return condition.conditions.some((item) => ended(item, generatedAt));
  return condition.kind === "predicate" && condition.field === "request.date" && (condition.op === "lt" || condition.op === "lte") && typeof condition.value === "string" && condition.value.slice(0, 10) <= generatedAt.slice(0, 10);
}
