import { durationSeconds } from "../../../src/core/cache.ts";
import { covers } from "../../../src/core/policies.ts";
import type { Condition, PricingRule } from "../../../src/core/policy-contract.ts";
import { durationId } from "../../../src/core/v3/conditions.ts";
import type { Predicate, ReadingJSON as Reading } from "../../../src/core/v3/contract.ts";
import type { WithheldJSON } from "../../../src/core/v3/internal-contract.ts";
import { evaluateReading } from "../../../src/core/v3/readings.ts";
import { intersect } from "../../../src/core/v3/rules.ts";
import { expandCache, match, REQUEST_OPTIONS, select, structuralKey, writePrice } from "../../../src/core/v3/select.ts";
import { ended, fieldsRead, pageValue, tiersNamed, unreadFields } from "./page-rules.ts";
import { apiValue, isText, ratesOf, type Slot } from "./rates.ts";
import { said, whenText, type PriceCount, type PriceDifference, type PricePage } from "./report.ts";
import { baseRequest, conditionRequest, requestText, rowRequest, type PriceRequest } from "./requests.ts";
import { tableDifferences } from "./tables.ts";

/**
 * A write depends on which regime actually wins, not simply the presence of a keyed rate or named profile.
 * Exercise the entry's compiled decisions and the served ones at the same requests, crossing compatible price
 * rows with the regime guards. Include bare hints (including keyed writes) as well as options sent on the wire.
 */
export function cacheDifferences(page: Pick<Reading, "price" | "cache">, reading: Reading, base: PriceRequest, count: (write: number | null) => void): PriceDifference[] {
  const found: PriceDifference[] = [];
  const pageCache = expandCache(page.cache);
  const apiCache = expandCache(reading.cache);
  tableDifferences("cache.regimes", pageCache.regimes, apiCache.regimes, (profile) => ({ profile }), (item) => found.push(item));
  const requests = new Map<string, PriceRequest>();
  const rows = [...(page.price?.text ?? []), ...(reading.price?.text ?? [])];
  const guards: Predicate[] = [{}, ...pageCache.regimes.map(({ when }) => when), ...apiCache.regimes.map(({ when }) => when)];
  for (const hint of new Set(rows.flatMap(({ value }) => Object.keys(value?.cache_write ?? {})))) {
    if (hint !== "*") guards.push({ cache_hint: hint });
  }
  const writes = rows.filter(({ value }) => Object.keys(value?.cache_write ?? {}).length > 0);
  const needsOption = guards.some((item) => item.request_option) || writes.some(({ when }) => when.request_option);
  for (const guard of guards) {
    for (const row of [{ when: {} }, ...writes]) {
      const when = intersect(guard, row.when);
      if (!when) continue;
      const request = rowRequest(base, when, base.at);
      if (!request) continue;
      const apis = request.api ? [request.api] : (reading.apis ?? []);
      const options = request.request_option || !needsOption ? [request.request_option] : [undefined, ...REQUEST_OPTIONS];
      for (const api of apis.length ? apis : [undefined]) {
        for (const option of options) {
          const facts = { ...request, ...(api && { api }), ...(option && { request_option: option }) };
          requests.set(structuralKey(facts), facts);
        }
      }
    }
  }
  for (const facts of requests.values()) {
    const id = select(pageCache.regimes, facts);
    const profile = id === null ? undefined : pageCache.profiles[id];
    const write = select(page.price?.text ?? [], facts, (card) => writePrice(card, id ?? "*"));
    const api = evaluateReading(reading, facts, base.at);
    count(api.price[3] ?? null);
    for (const [field, a, b] of [
      ["text.cache_write", write, api.price[3]],
      ["retention_s", profile?.retention_s ?? null, api.retention_s],
      ["rely_on_s", profile?.rely_on_s ?? null, api.rely_on_s],
    ] as const) {
      if (a !== b) found.push({ field: `evaluateReading ${requestText(facts, base.at)} ${field}`, page: said(a), api: said(b) });
    }
  }
  return found;
}

const slotName = (slot: Slot): string => `${slot.meter}${slot.key === null ? "" : ` (${slot.key})`}${isText(slot) ? "" : ` per ${slot.per ?? "?"} ${slot.unit ?? "unit unknown"}`}`;

/** The cache lifetimes the page's rules key a write price by, as keys ("5m", "1h", or the source's own word). */
function pageLifetimes(rules: readonly PricingRule[]): Map<string, Slot> {
  const found = new Map<string, Slot>();
  const visit = (rule: PricingRule, condition: Condition | null): void => {
    if (condition === null) return;
    if (condition.kind === "all") return condition.conditions.forEach((item) => visit(rule, item));
    if (condition.kind !== "predicate" || condition.op !== "eq") return;
    const key = condition.field === "cache.retention_s" && typeof condition.value === "number" ? durationId(condition.value)
      : condition.field === "cache.retention_value" && typeof condition.value === "string" ? condition.value : null;
    if (key !== null && rule.operation === "set") {
      const slot = { meter: rule.meter, currency: rule.currency, unit: rule.unit?.name ?? null, per: rule.unit?.quantity ?? null, key };
      found.set(structuralKey(slot), slot);
    }
  };
  for (const rule of rules) visit(rule, rule.when);
  return found;
}

/**
 * The lifetime a reference price's write is read at, where the API keys it by a cache profile the page's rules do not
 * name (a subscription's "implicit"): the default lifetime of the page's cache control, else the shortest it prices.
 */
function defaultLifetime(page: PricePage, keys: readonly string[]): string | null {
  const control = page.request_controls.items.find((item) => item.id === "cache.retention");
  const value = control?.default?.value;
  if (typeof value === "string") {
    const seconds = durationSeconds(value);
    return seconds === undefined ? value : durationId(seconds);
  }
  return [...keys].sort((a, b) => (durationSeconds(a) ?? Infinity) - (durationSeconds(b) ?? Infinity))[0] ?? null;
}

/**
 * Check 2 over one entry: the page's figure of every charge at every request against the API's. `count` counts each
 * charge compared in its category; the differences are returned.
 */
export function priceValueDifferences(page: PricePage, reading: Reading, withheld: readonly WithheldJSON[], generatedAt: string, record: (category: PriceCount, api: number | null) => void): PriceDifference[] {
  const found: PriceDifference[] = [];
  const pricing = page.pricing;
  const rules = pricing.rules ?? [];
  const rates = ratesOf(reading.price, withheld);
  const { text, other } = rates;
  const base = baseRequest(page, generatedAt);
  const intro = pricing.introductory && pricing.introductory.list_from > generatedAt.slice(0, 10) ? pricing.introductory : null;
  const reference = pricing.billing === "reference" && reading.price?.reference?.status === "known";
  const offered = new Set(reading.service_tiers ?? []);

  // The requests: the base one, every row's of every table, every rule's of the page; each again on the list day of an
  // introductory price, whose rates the page states from that day.
  const requests = new Map<string, PriceRequest>();
  const add = (request: PriceRequest | null): void => {
    if (request === null) return;
    requests.set(structuralKey(request), request);
    if (intro && request.at.slice(0, 10) < intro.list_from) requests.set(structuralKey({ ...request, at: `${intro.list_from}T00:00:00.000Z` }), { ...request, at: `${intro.list_from}T00:00:00.000Z` });
  };
  add(base);
  for (const row of text) add(rowRequest(base, row.when, generatedAt));
  for (const meter of other) for (const row of meter.rates) add(rowRequest(base, row.when, generatedAt));
  for (const rule of rules) if (rule.when !== null) add(conditionRequest(base, rule.when, generatedAt));

  // The charges: the four text charges and every cache write lifetime, every other charge in its unit; the API's and the page's.
  const slots = new Map<string, Slot>();
  const slot = (item: Slot): void => void slots.set(structuralKey(item), item);
  for (const meter of ["text.input", "text.output", "text.cache_read"]) slot({ meter, currency: "USD", unit: "token", per: 1_000_000, key: null });
  for (const row of text) for (const key of Object.keys(row.value?.cache_write ?? {})) slot({ meter: "text.cache_write", currency: "USD", unit: "token", per: 1_000_000, key: key === "*" ? null : key });
  for (const meter of other) for (const row of meter.rates) slot({ meter: meter.meter, currency: meter.currency, unit: meter.unit, per: meter.per, key: row.when.cache_hint ?? null });
  for (const rule of rules) if (rule.operation === "set" && rule.when === null) slot({ meter: rule.meter, currency: rule.currency, unit: rule.unit?.name ?? null, per: rule.unit?.quantity ?? null, key: null });
  const lifetimes = pageLifetimes(rules);
  for (const item of lifetimes.values()) slot(item);
  const pageKeys = [...lifetimes.values()].filter((item) => item.meter === "text.cache_write").map((item) => item.key!);
  const profiles = new Set(Object.keys(expandCache(reading.cache).profiles));

  // Every withheld meter of the reading is a rule of the page whose condition reads what no request fact says, and
  // every such rule of the page is withheld: the API says null for it, and says why.
  for (const item of withheld) {
    if (!rules.some((rule) => covers(rule.meter, item.meter) && item.fields.every((field) => fieldsRead(rule.when).has(field)))) {
      found.push({ field: `price.withheld ${item.meter} (${item.fields.join(", ")})`, page: "no rule of the page reads these fields", api: `withheld ${whenText(item.when)}` });
    }
  }
  for (const rule of rules) {
    const fields = unreadFields(rule.when);
    if (fields.length === 0 || ended(rule.when, generatedAt)) continue;
    if (!withheld.some((item) => (covers(rule.meter, item.meter) || covers(item.meter, rule.meter)) && fields.some((field) => item.fields.includes(field)))) {
      found.push({ field: `rule ${rule.id}`, page: `${rule.meter} under a condition on ${fields.join(", ")}`, api: "no withheld meter: the API states a rate the page cannot" });
    }
  }

  for (const request of requests.values()) {
    for (const charge of slots.values()) {
      const api = apiValue(rates, charge, request);
      const count = (category: PriceCount) => record(category, api);
      // A subscription's login: no batch, no region of its own, only the service tiers its controls offer.
      const login = page.access === "subscription";
      if (login && ((reference && request.region !== "global") || (api === null && (request.batch || (request.service_tier !== "standard" && !offered.has(request.service_tier)))))) {
        count("not_requestable");
        continue;
      }
      if (reference && charge.meter.endsWith("cache_write") && charge.key !== null && !profiles.has(charge.key) && api === null) {
        count("not_requestable");
        continue;
      }
      if (intro && request.at.slice(0, 10) < intro.list_from) {
        // Before the list day the page states the introductory price of text input and output, for a request that names nothing.
        const stated = charge.meter === "text.input" && isText(charge) ? intro.price_in : charge.meter === "text.output" && isText(charge) ? intro.price_out : undefined;
        if (stated === undefined || request.service_tier !== "standard" || request.batch || request.region !== "global" || request.input_tokens !== 0) count("introductory");
        else if (stated === api) count("same");
        else {
          count("different");
          found.push({ field: `request ${requestText(request, generatedAt)} ${slotName(charge)}`, page: `${said(stated)} (introductory price)`, api: said(api) });
        }
        continue;
      }
      // A reference price's write under a profile the page does not key: the page's default lifetime.
      const read = reference && charge.meter === "text.cache_write" && charge.key !== null && !pageKeys.includes(charge.key) ? { ...charge, key: defaultLifetime(page, pageKeys) } : charge;
      const ours = pageValue(pricing, read, request);
      if (ours.state === "unordered") count("unordered");
      else if (ours.state === "determined" && ours.value === api) count("same");
      else if (api === null && withheld.some((item) => covers(item.meter, charge.meter) && match(item.when, request) !== false)) count("withheld");
      else if (api === null && ours.state === "undetermined") count("unstated");
      else if (api === null && request.service_tier !== "standard" && !rules.some((rule) => covers(rule.meter, charge.meter) && tiersNamed(rule.when).has(request.service_tier))) count("tier_unstated");
      else {
        count("different");
        found.push({ field: `request ${requestText(request, generatedAt)} ${slotName(charge)}`, page: ours.state === "determined" ? said(ours.value) : `${said(ours.value)} (a rule reads what the request does not say)`, api: said(api) });
      }
    }
  }
  return found;
}
