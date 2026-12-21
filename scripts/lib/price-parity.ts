// The price an entry's page prints is the price /api/v3/readings/<provider> gives the tools that read providers.dev,
// rate by rate (RRC-01, RRC-02). Not only its source and its date (scripts/lib/page-api-parity.ts): every rate of every
// condition. Three checks, each over every entry:
//
// 1. The tables. The reading's `price` (each row of each rate table in its order, with its condition and its value;
//    the billing table; the reference and its rates; the stamp; the conditions; plus build-time withheld meters) is
//    what the page's own entry compiles to (`pageTables`, src/core/v3/entries.ts + projection.ts). A rate changed, a
//    row moved, dropped or added, a withheld meter, a billing or a reference that is not the entry's: each is a
//    difference, named by its row.
// 2. The values. The page's own rules (`pricing.rules`, the rules its Price section prints), read in their listed order
//    as the page reads them (a set replaces the rate of its charge in its unit, a multiply scales it), give at a request
//    the price the API's tables give at the same request (src/core/v3/select.ts). The requests: the base one (standard
//    tier, not batch, global region, an empty context, no cache lifetime asked, at the publication time) and the
//    request of every row of every rate table of the reading and of every rule of the page (batch or not, each service
//    tier, each region, a context just above each threshold, each cache write lifetime, each dated change). The
//    charges: text input, output, cache read, every cache write lifetime, and every other charge in its own unit.
//    A withheld meter, a request a login cannot make, and an introductory charge the page does not state are
//    counted separately, by whether the API returns a number or null. Cache writes and lifetimes are also
//    checked through the client evaluator with the API, option and hint that select each regime.
// 3. The page. The figures the entry page prints (its price tile and answer, its table of rates, each conditional
//    rate, the next change, the winning price in Provenance and the price clients receive in Used by)
//    are read back out of HTML and Markdown. Reference prices use the API list tables.
//    When the API withholds a rate, the display is checked against the authored tariff.
//
// Pure: it reads what it is given. Run by tests/page-api-parity.test.ts and by `npm run compare:readings`.
import { durationSeconds } from "../../src/core/cache.ts";
import { conditionText, instantText } from "../../src/core/conditions.ts";
import type { Summary } from "../../src/core/entries.ts";
import { duration, entryHref, escapeHtml, exact, plural, usdUnrounded } from "../../src/core/format.ts";
import { holdsAt, priceAtPublication, visiblePricingRules, type Lifetime } from "../../src/core/price-at.ts";
import { covers, lifetimeKey, product } from "../../src/core/policies.ts";
import type { Condition, PricingRule, ResultingRate } from "../../src/core/policy-contract.ts";
import { METER_ORDER, meterLabel, meterRank, ownPrice, PERIOD_LABEL } from "../../src/core/render/words.ts";
import { ext, type Catalog } from "../../src/core/schema.ts";
import { durationId, scopesOf } from "../../src/core/v3/conditions.ts";
import type { CardJSON, Predicate, PriceJSON, ReadingJSON } from "../../src/core/v3/contract.ts";
import type { WithheldJSON } from "../../src/core/v3/internal-contract.ts";
import { entryBuilder } from "../../src/core/v3/entries.ts";
import { projectCache, projectPrice } from "../../src/core/v3/projection.ts";
import { evaluateReading } from "../../src/core/v3/readings.ts";
import { intersect } from "../../src/core/v3/rules.ts";
import { expandCache, match, REQUEST_OPTIONS, select, structuralKey, writePrice } from "../../src/core/v3/select.ts";
import { between, markdownCell, markdownTile, plain, tileValue, withoutWarnings } from "./rendered-values.ts";

type Reading = ReadingJSON;
export interface ReadingPricing {
  price: Reading["price"];
  withheld: readonly WithheldJSON[];
}
interface Rates {
  text: NonNullable<PriceJSON["text"]>;
  other: NonNullable<PriceJSON["other"]>;
  withheld: readonly WithheldJSON[];
}
type Card = CardJSON;
type Row<T> = { when: Predicate; value: T };

const ratesOf = (
  price: Pick<PriceJSON, "text" | "other"> | undefined,
  withheld: readonly WithheldJSON[] = [],
): Rates => ({
  text: price?.text ?? [],
  other: price?.other ?? [],
  withheld,
});

/** What of an entry's page the price checks read: its summary, as the page prints it. */
export type PricePage = Pick<Summary, "ref" | "access" | "pricing" | "price_in" | "price_out" | "request_controls">;

/** One difference of a price, in words: where it is (`field`), what the page says and what the API says. */
export interface PriceDifference {
  field: string;
  page: string;
  api: string;
}

/** Classify charges by the API result first. A login may not request a region even when its table returns a number. */
const categories = () => ({ same: 0, withheld: 0, not_requestable: 0, tier_unstated: 0, introductory: 0, unstated: 0, unordered: 0, different: 0 });
type PriceCount = keyof ReturnType<typeof categories>;

export interface PriceParity {
  tables: number;
  requests: number;
  numeric: ReturnType<typeof categories>;
  nulls: ReturnType<typeof categories>;
  /** Real client evaluations, separate from the per-charge comparisons of the tables. */
  cache_writes: number;
  null_writes: number;
  rendered: number;
  figures: number;
  markdown: number;
  markdown_figures: number;
}

export const emptyPriceParity = (): PriceParity => ({
  tables: 0, requests: 0, numeric: categories(), nulls: categories(), cache_writes: 0, null_writes: 0,
  rendered: 0, figures: 0, markdown: 0, markdown_figures: 0,
});

// ---- 1. The tables

/**
 * The `price` /api/v3/readings must serve for each entry (plus build-time withheld meters), by ref: what the page's
 * own entry compiles to, as the publication compiles and projects it (src/core/v3/entries.ts + projection.ts).
 */
export function pageTables(catalog: Catalog, generatedAt: string, datasetVersion: string) {
  const build = entryBuilder(catalog, { contract_version: 3, dataset_version: datasetVersion, generated_at: generatedAt });
  const pricing = new Map<string, ReadingPricing>();
  const cache = new Map<string, Reading["cache"]>();
  const authored = new Map<string, PricePage["pricing"]>();
  for (const [provider, { models }] of Object.entries(catalog)) {
    for (const model of Object.values(models)) {
      const { data } = build({ provider, model, listing: null });
      const ref = `${provider}/${model.id}`;
      const projectedPrice = projectPrice(data);
      const projectedCache = projectCache(data);
      pricing.set(ref, {
        price: projectedPrice === undefined ? undefined : (JSON.parse(JSON.stringify(projectedPrice)) as Reading["price"]),
        withheld: data.pricing.rates.withheld,
      });
      cache.set(ref, projectedCache);
      authored.set(ref, ext(model).pricing);
    }
  }
  return { pricing, cache, authored };
}

const said = (value: unknown): string => (value === undefined ? "nothing" : JSON.stringify(value));
const whenText = (when: Predicate): string => (Object.keys(when).length ? JSON.stringify(when) : "{} (every request)");

/** The differences of two decision tables, row by row: its condition, then each part of its value. */
function tableDifferences<T>(field: string, page: readonly Row<T>[], api: readonly Row<T>[], parts: (value: T) => Record<string, unknown>, push: (item: PriceDifference) => void): void {
  const pageKeys = page.map((row) => structuralKey(row.when));
  const apiKeys = api.map((row) => structuralKey(row.when));
  // The same rows in another order: the order is the meaning of a decision table (the first row that holds decides).
  if (pageKeys.length === apiKeys.length && pageKeys.join("\n") !== apiKeys.join("\n") && [...pageKeys].sort().join("\n") === [...apiKeys].sort().join("\n")) {
    push({ field: `${field}: rule order`, page: page.map((row) => whenText(row.when)).join(" → "), api: api.map((row) => whenText(row.when)).join(" → ") });
    return;
  }
  for (let i = 0; i < Math.max(page.length, api.length); i += 1) {
    const ours = page[i];
    const theirs = api[i];
    if (!ours || !theirs || structuralKey(ours.when) !== structuralKey(theirs.when)) {
      push({ field: `${field}[${i}] when`, page: ours ? whenText(ours.when) : "no row", api: theirs ? whenText(theirs.when) : "no row" });
      continue;
    }
    const a = parts(ours.value);
    const b = parts(theirs.value);
    for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])]) {
      if (structuralKey(a[key]) !== structuralKey(b[key])) push({ field: `${field}[${i}] ${whenText(ours.when)} ${key}`, page: said(a[key]), api: said(b[key]) });
    }
  }
}

const cardParts = (card: Card | null): Record<string, unknown> => (card === null ? { card: null } : {
  input: card.input, output: card.output, cache_read: card.cache_read,
  ...Object.fromEntries(Object.entries(card.cache_write ?? {}).map(([key, value]) => [`cache_write[${JSON.stringify(key)}]`, value])),
});
const meterKey = (meter: Rates["other"][number]): string => `${meter.meter} (${meter.currency ?? "no currency"} per ${meter.per ?? "?"} ${meter.unit ?? "unit unknown"})`;

function ratesDifferences(field: string, page: Rates, api: Rates, push: (item: PriceDifference) => void): void {
  tableDifferences(`${field}.text`, page.text, api.text, cardParts, push);
  for (const key of new Set([...page.other, ...api.other].map(meterKey))) {
    const ours = page.other.filter((meter) => meterKey(meter) === key);
    const theirs = api.other.filter((meter) => meterKey(meter) === key);
    if (ours.length !== 1 || theirs.length !== 1) {
      push({ field: `${field}.other ${key} meter count`, page: said(ours.length), api: said(theirs.length) });
      continue;
    }
    tableDifferences(`${field}.other ${key}`, ours[0]!.rates, theirs[0]!.rates, (value) => ({ value }), push);
  }
  const withheld = (rates: Rates) => rates.withheld.map(structuralKey).sort();
  const a = withheld(page);
  const b = withheld(api);
  if (structuralKey(a) !== structuralKey(b)) push({ field: `${field}.withheld`, page: said(page.withheld), api: said(api.withheld) });
}

/** Check 1: the differences of the served price from the price the page's own entry compiles to. */
export function pricingDifferences(page: ReadingPricing, api: ReadingPricing): PriceDifference[] {
  const found: PriceDifference[] = [];
  const push = (item: PriceDifference): void => void found.push(item);
  ratesDifferences("price", ratesOf(page.price, page.withheld), ratesOf(api.price, api.withheld), push);
  tableDifferences("price.billing", page.price?.billing ?? [], api.price?.billing ?? [], (value) => ({ value }), push);
  const ref = (p: Reading["price"]) => {
    const r = p?.reference;
    if (!r) return null;
    return r.status === "known" ? { status: r.status, ref: r.ref } : { status: r.status, reason: r.reason };
  };
  if (structuralKey(ref(page.price)) !== structuralKey(ref(api.price))) push({ field: "price.reference", page: said(ref(page.price)), api: said(ref(api.price)) });
  const refRates = (p: Reading["price"]): Rates | undefined => {
    const r = p?.reference;
    if (r?.status !== "known") return undefined;
    return (r.text?.length ?? 0) > 0 || (r.other?.length ?? 0) > 0 ? ratesOf(r) : undefined;
  };
  const pageRates = refRates(page.price);
  const apiRates = refRates(api.price);
  if (pageRates && apiRates) ratesDifferences("price.reference", pageRates, apiRates, push);
  else if (pageRates || apiRates) push({ field: "price.reference.rates", page: pageRates ? "the reference's own rates" : "none", api: apiRates ? "the reference's own rates" : "none" });
  const stamp = (p: Reading["price"]) => ({ source: p?.source ?? null, date: p?.date ?? null });
  if (structuralKey(stamp(page.price)) !== structuralKey(stamp(api.price))) push({ field: "price.stamp", page: said(stamp(page.price)), api: said(stamp(api.price)) });
  if (structuralKey(page.price?.conditions ?? []) !== structuralKey(api.price?.conditions ?? [])) push({ field: "price.conditions", page: said(page.price?.conditions ?? []), api: said(api.price?.conditions ?? []) });
  return found;
}

// ---- 2. The values

/** A request, every fact a rate table reads set (but the request option, which most do not read). */
export type PriceRequest = {
  service_tier: string;
  batch: boolean;
  region: string;
  input_tokens: number;
  at: string;
  cache_hint: string;
  api?: string;
  request_option?: (typeof REQUEST_OPTIONS)[number];
  billing_mode?: string;
};

/** A charge in one unit: text input, output, cache read, a cache write of one lifetime (`key`), or another charge. */
interface Slot {
  meter: string;
  currency: string | null;
  unit: string | null;
  per: number | null;
  /** The cache lifetime the charge is keyed by: the key of `cache_write` in the API, `cache_hint` of another charge. */
  key: string | null;
}

const TEXT = ["text.input", "text.output", "text.cache_read", "text.cache_write"];
const isText = (slot: Pick<Slot, "meter" | "currency" | "unit" | "per">): boolean => TEXT.includes(slot.meter) && slot.currency === "USD" && slot.unit === "token" && slot.per === 1_000_000;
const slotName = (slot: Slot): string => `${slot.meter}${slot.key === null ? "" : ` (${slot.key})`}${isText(slot) ? "" : ` per ${slot.per ?? "?"} ${slot.unit ?? "unit unknown"}`}`;
const sameUnit = (rule: PricingRule, slot: Slot): boolean => rule.currency === slot.currency && (rule.unit?.name ?? null) === slot.unit && (rule.unit?.quantity ?? null) === slot.per;
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

type Truth = boolean | null;

/**
 * Whether a condition of the page holds for a request: true, false, or null where it reads what no fact of the request
 * says (a resolution, a holiday, an endpoint). `lifetime` is the cache lifetime the request asks for (a key); a rule
 * keyed by a lifetime sets that lifetime's write price, so with none asked it does not hold.
 */
function holds(condition: Condition, request: PriceRequest, lifetime: string | null): Truth {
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
function pageValue(pricing: Summary["pricing"], slot: Slot, request: PriceRequest): PageValue {
  const found = pageValueAt(pricing, slot, request);
  if (found.state !== "undetermined" || request.request_option !== undefined) return found;
  const each = REQUEST_OPTIONS.map((request_option) => pageValueAt(pricing, slot, { ...request, request_option }));
  return each.every((item) => item.state === "determined" && item.value === each[0]!.value) ? each[0]! : found;
}

/** The conditional rules of the page that apply to a charge at a request: each holds there and sets or scales the charge. */
function applying(pricing: Summary["pricing"], slot: Slot, request: PriceRequest): PricingRule[] {
  return (pricing.rules ?? []).filter((rule) => rule.when !== null
    && ((rule.operation === "set" && rule.meter === slot.meter && sameUnit(rule, slot)) || (rule.operation !== "set" && covers(rule.meter, slot.meter)))
    && holds(rule.when, request, slot.key) !== false);
}

/** The API's price of a charge at a request: the first row of its table that holds (src/core/v3/select.ts). Null = none. */
function apiValue(rates: Rates, slot: Slot, request: PriceRequest): number | null {
  if (isText(slot)) {
    const field = slot.meter.slice(5) as "input" | "output" | "cache_read" | "cache_write";
    return select(rates.text, request, (card) => {
      if (card === null) return null;
      if (field === "cache_write") {
        const writes = card.cache_write ?? {};
        return Object.hasOwn(writes, slot.key ?? "*") ? writes[slot.key ?? "*"] ?? null : null;
      }
      return card[field];
    });
  }
  const meter = rates.other.find((item) => item.meter === slot.meter && item.currency === slot.currency && item.unit === slot.unit && item.per === slot.per);
  return meter ? select(meter.rates, slot.key === null ? request : { ...request, cache_hint: slot.key }) : null;
}

const DAY_MS = 86_400_000;

/** An instant of a row's dates and hours, at or after the publication time; null where there is none. */
function instantOf(when: Predicate, generatedAt: string): string | null {
  const range = when.date_range;
  const published = Date.parse(generatedAt);
  const start = range?.from && range.from > generatedAt.slice(0, 10) ? Date.parse(`${range.from}T00:00:00Z`) : published;
  const window = when.utc_window;
  for (let day = 0; day < 9; day += 1) {
    const midnight = (Math.floor(start / DAY_MS) + day) * DAY_MS;
    let at = day === 0 ? start : midnight;
    if (window) {
      if (!window.days.includes(new Date(midnight).getUTCDay() || 7)) continue;
      const minute = Math.max(window.start, day === 0 ? Math.ceil((start - midnight) / 60_000) : 0);
      if (minute >= window.end) continue;
      at = midnight + minute * 60_000;
    }
    const instant = new Date(at).toISOString();
    return range?.until && instant.slice(0, 10) >= range.until ? null : instant;
  }
  return null;
}

/** The request a row of a rate table stands for: the base request with what its condition names. */
function rowRequest(base: PriceRequest, when: Predicate, generatedAt: string): PriceRequest | null {
  const request: PriceRequest = { ...base };
  if (when.service_tier !== undefined) request.service_tier = when.service_tier;
  if (when.batch !== undefined) request.batch = when.batch;
  if (when.region !== undefined) request.region = when.region;
  if (when.api !== undefined) request.api = when.api;
  if (when.cache_hint !== undefined) request.cache_hint = when.cache_hint;
  if (when.request_option !== undefined) request.request_option = when.request_option;
  if (when.billing_mode !== undefined) request.billing_mode = when.billing_mode;
  if (when.context_tokens_gt !== undefined) request.input_tokens = when.context_tokens_gt + 1;
  if (when.date_range || when.utc_window) {
    const at = instantOf(when, generatedAt);
    if (at === null) return null;
    request.at = at;
  }
  return request;
}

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

/** The request a condition of the page describes: the base request with what its parts name (the first of an `any`). */
function conditionRequest(base: PriceRequest, condition: Condition, generatedAt: string): PriceRequest {
  const request: PriceRequest = { ...base };
  const day = generatedAt.slice(0, 10);
  const walk = (item: Condition): void => {
    if (item.kind === "all") item.conditions.forEach(walk);
    else if (item.kind === "any") walk(item.conditions[0]!);
    else if (item.kind === "not") {
      const inner = item.condition;
      if (inner.kind === "predicate" && inner.field === "request.region" && inner.op === "eq" && inner.value === "global") request.region = "regional";
      else if (inner.kind === "predicate" && inner.field === "request.batch" && inner.op === "eq" && typeof inner.value === "boolean") request.batch = !inner.value;
    } else if (item.kind === "predicate") {
      const value = item.op === "in" && Array.isArray(item.value) ? item.value[0] : item.value;
      if (item.field === "request.service_tier" && typeof value === "string") request.service_tier = value;
      else if (item.field === "request.batch" && typeof value === "boolean") request.batch = value;
      else if (item.field === "request.region" && typeof value === "string") request.region = value;
      else if (item.field === "request.context_tokens" && typeof value === "number") request.input_tokens = item.op === "gt" ? value + 1 : item.op === "gte" ? value : request.input_tokens;
      else if (item.field === "request.date" && typeof value === "string" && (item.op === "gte" || item.op === "eq") && value.slice(0, 10) > day) request.at = `${value.slice(0, 10)}T00:00:00.000Z`;
      else if (item.field === "cache.mode" && (value === "explicit" || value === "implicit")) request.request_option = `cache:${value}`;
    }
  };
  walk(condition);
  return request;
}

/** The base request of an entry, as compare:readings makes it: what a client that names nothing asks. */
export function baseRequest(page: Pick<PricePage, "access">, generatedAt: string): PriceRequest {
  return { service_tier: "standard", batch: false, region: "global", input_tokens: 0, at: generatedAt, cache_hint: "none", ...(page.access === "subscription" ? { billing_mode: "included" } : {}) };
}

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

/** The fields of a condition that no request fact says, as the API names them in `withheld[].fields`. */
function unreadFields(condition: Condition | null): string[] {
  if (condition === null) return [];
  const probe: PriceRequest = { service_tier: "standard", batch: false, region: "global", input_tokens: 0, at: "2026-01-01T00:00:00.000Z", cache_hint: "none", request_option: "cache:implicit" };
  if (condition.kind === "all" || condition.kind === "any") return [...new Set(condition.conditions.flatMap(unreadFields))];
  if (condition.kind === "not") return unreadFields(condition.condition);
  if (condition.kind !== "predicate") return ["?"];
  return holds(condition, probe, "5m") === null && !condition.field.startsWith("cache.") ? [condition.field.replace(/^request\./, "")] : [];
}

/** Every field a condition reads, as the API names a field (`request.` left out), and the keys of a condition it cannot parse. */
function fieldsRead(condition: Condition | null, found = new Set<string>()): Set<string> {
  if (condition === null) return found;
  if (condition.kind === "all" || condition.kind === "any") condition.conditions.forEach((item) => fieldsRead(item, found));
  else if (condition.kind === "not") fieldsRead(condition.condition, found);
  else if (condition.kind === "predicate") found.add(condition.field.replace(/^request\./, ""));
  else if (condition.kind === "unknown") for (const key of condition.raw !== null && typeof condition.raw === "object" && !Array.isArray(condition.raw) ? Object.keys(condition.raw) : ["predicate"]) found.add(key);
  return found;
}

/** The service tiers a condition names. */
function tiersNamed(condition: Condition | null, found = new Set<string>()): Set<string> {
  if (condition === null) return found;
  if (condition.kind === "all" || condition.kind === "any") condition.conditions.forEach((item) => tiersNamed(item, found));
  else if (condition.kind === "not") tiersNamed(condition.condition, found);
  else if (condition.kind === "predicate" && condition.field === "request.service_tier") for (const value of Array.isArray(condition.value) ? condition.value : [condition.value]) if (typeof value === "string") found.add(value);
  return found;
}

/** Whether a rule's dates ended before the publication: such a rule sets no rate any more. */
function ended(condition: Condition | null, generatedAt: string): boolean {
  if (condition === null) return false;
  if (condition.kind === "all") return condition.conditions.some((item) => ended(item, generatedAt));
  return condition.kind === "predicate" && condition.field === "request.date" && (condition.op === "lt" || condition.op === "lte") && typeof condition.value === "string" && condition.value.slice(0, 10) <= generatedAt.slice(0, 10);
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

/** A request in words: the facts that are not the base request's. */
function requestText(request: PriceRequest, generatedAt: string): string {
  const { at, ...facts } = request;
  return JSON.stringify(at === generatedAt ? facts : { ...facts, at });
}

// ---- 3. The page

/** A figure a cell of rates prints: its amount, its unit as the page words it, and the cache lifetime it is keyed by. */
interface Shown { amount: number; currency: string | null; unit: string | null; lifetime: string | null }

/** The figures of a cell of rates: "$3 <span class="muted">/ 1M tokens</span>", each keyed "· 5 min lifetime", or "Free". */
function figuresOf(cell: string): Shown[] {
  return cell.split("<br>").flatMap<Shown>((item) => {
    const lifetime = /· ([^<]+) lifetime/.exec(item)?.[1] ?? null;
    const words = /<span class="muted">(\/ [^<]+|· unit unknown)<\/span>/.exec(item)?.[1];
    const unit = words ? plain(words) : null;
    if (item.includes(">Free<") || item.startsWith("Free<")) return [{ amount: 0, currency: null, unit, lifetime }];
    const usd = /^\$([0-9,]*\.?[0-9]+)/.exec(item.trim());
    if (usd) return [{ amount: Number(usd[1]!.replaceAll(",", "")), currency: "USD", unit, lifetime }];
    const other = /^([^<$]+?) (-?[0-9][0-9.e+-]*) </.exec(item.trim());
    return other ? [{ amount: Number(other[2]), currency: other[1] === "Currency unknown" ? null : plain(other[1]!), unit, lifetime }] : [];
  });
}

/** Expected denominator from the API slot, independent of the rate renderer. */
function unitWords({ unit, per }: Pick<Slot, "unit" | "per">): string {
  if (unit === null) return "· unit unknown";
  if (per === 1) return "/ " + unit;
  const units = unit + (unit.endsWith("ch") ? "es" : "s");
  return per === null ? `/ ${units} · quantity unknown` : `/ ${per === 1_000_000 ? "1M" : exact(per)} ${units}`;
}

/** The meter a label names: every meter the page can show a row of. */
function meterOf(label: string, meters: Iterable<string>): string | null {
  for (const meter of [...METER_ORDER, ...meters]) if (escapeHtml(meterLabel(meter)) === label) return meter;
  return null;
}

/** The lifetime a page's words name ("5 min", "1 h"), as a key of the API ("5m", "1h"), or the source's own word. */
function keyOfWords(words: string | null, keys: readonly string[]): string | null {
  if (words === null) return null;
  return keys.find((key) => {
    const seconds = durationSeconds(key);
    return (seconds !== undefined ? escapeHtml(duration(seconds)) : escapeHtml(key)) === words;
  }) ?? words;
}

/** A conditional or scheduled line. A lifetime belongs to a charge, a shared unit to just one line. */
interface Quote {
  label: string;
  slot: Slot;
  amount: number | null;
  detail: string;
}
interface QuoteLine { charges: Quote[]; multiplier?: number; factorOnly?: boolean }

function quotedSlot(rate: ResultingRate, lifetime: Lifetime | null): Slot {
  const key = lifetime && lifetime.lifetime_s !== null ? durationId(lifetime.lifetime_s) : lifetime?.lifetime_value ?? null;
  return { meter: rate.meter, currency: rate.currency, unit: rate.unit?.name ?? null, per: rate.unit?.quantity ?? null, key };
}

function quoteLabel(slot: Slot): string {
  const seconds = slot.key === null ? undefined : durationSeconds(slot.key);
  return meterLabel(slot.meter) + (slot.key === null ? "" : ` (${seconds === undefined ? slot.key : duration(seconds)})`);
}

const sharedUnit = ({ charges, factorOnly }: QuoteLine) => !factorOnly && charges.length > 0
  && charges.every(({ slot }) => slot.currency === "USD" && slot.unit === "token" && slot.per === 1_000_000);

/**
 * Read each format separately, consuming the complete line including the currency of every amount,
 * the unit (once for a line entirely in USD per million tokens, otherwise on each charge), and the factor.
 * A comma separating charges is distinct from a comma in a number such as 1,000.
 */
function checkQuote(field: string, value: string, lines: QuoteLine[], own: boolean, push: (diff: PriceDifference) => void): void {
  let rest = value.trim();
  const take = (words: string): boolean => {
    if (!rest.startsWith(words)) {
      push({ field, page: value || "missing", api: `expected "${words}" before ${rest || "end of line"}` });
      return false;
    }
    rest = rest.slice(words.length).trimStart();
    return true;
  };
  for (const line of lines) {
    const { charges, multiplier, factorOnly } = line;
    const shared = sharedUnit(line);
    for (const [index, { label, slot, amount, detail }] of charges.entries()) {
      if ((index && !take(",")) || !take(label)) return;
      if (own && amount === 0 && !factorOnly) {
        if (!take("Free")) return;
        continue;
      }
      if (!take(factorOnly ? "×" : slot.currency === "USD" ? "$" : slot.currency ?? "Currency unknown")) return;
      const number = /^\d+(?:,\d{3})*(?:\.\d+)?(?:e[+-]?\d+)?/.exec(rest)?.[0];
      if (!number) {
        push({ field: `${field} ${label}`, page: value, api: `expected amount ${said(amount)}` });
        return;
      }
      rest = rest.slice(number.length).trimStart();
      const shown = Number(number.replaceAll(",", ""));
      if (shown !== amount) push({ field: `${field} ${label}${detail}`, page: said(shown), api: said(amount) });
      if (shared && index + 1 < charges.length && (rest.startsWith("/") || rest.startsWith("· unit unknown"))) {
        push({ field: `${field} ${label} unit`, page: value, api: "USD / 1M tokens shared by all charges on this line" });
        return;
      }
      if (!factorOnly && !shared && !take(unitWords(slot))) return;
    }
    if (shared && !take("/ 1M tokens")) return;
    if (multiplier !== undefined && !take(`· × ${multiplier}`)) return;
  }
  if (rest) push({ field, page: value, api: `unexpected trailing text ${rest}` });
}

/** The Used by value before any explanation of withheld rates. This is the login's actual card, even
 * when the rest of the page quotes a reference list. Conditional cards print the rule count and facts. */
function receivedPrice({ text, other, withheld }: Rates): string {
  const names: Record<string, string> = {
    billing_mode: "billing", api: "API", service_tier: "service tier", context_tokens_gt: "context size",
    cache_hint: "cache lifetime asked", request_option: "request option", utc_window: "time of day", date_range: "date",
  };
  const keys = [...new Set(text.flatMap(({ when }) => Object.keys(when)))];
  const card = text[0]?.value;
  let price = other.length ? "No text rate" : "No rate";
  if (keys.length) price = `${plural(text.length, "text rate rule")}, by ${keys.map((key) => names[key] ?? key).join(", ")}`;
  else if (card) {
    const money = (amount: number | null) => amount === null ? "Unknown" : usdUnrounded(amount);
    const writes = Object.entries(card.cache_write ?? {}).map(([key, amount]) => money(amount) + (key === "*" ? "" : ` (${key})`));
    price = `Input ${money(card.input)} · Output ${money(card.output)} · Cache read ${money(card.cache_read)}`;
    if (writes.length) price += " · Cache write " + writes.join(", ");
    price += " per 1M tokens";
  }
  if (other.length) price += " · " + plural(other.length, "other meter");
  if (!withheld.length && (keys.length || other.length)) price += " · See Price above";
  return price;
}

/** Text writes are keys on one card. Other writes have their own meter and cache_hint rows. */
function writeSets(rates: Rates, base: PriceRequest, own: boolean, conditionalOnly: Set<string>): Map<string, string[]> {
  const sets = new Map<string, string[]>([["text.cache_write", []]]);
  const add = (meter: string, key: string, price: string) => {
    if (conditionalOnly.has(meter)) return;
    const seconds = durationSeconds(key);
    const words = key === "*" ? price : `${price} · ${seconds === undefined ? key : duration(seconds)} lifetime`;
    const set = sets.get(meter) ?? [];
    set.push(words);
    sets.set(meter, set);
  };
  const writes = select(rates.text, base, (card) => card?.cache_write ?? {}) ?? {};
  for (const [key, amount] of Object.entries(writes)) {
    if (amount !== null) add("text.cache_write", key, own && amount === 0 ? "Free" : usdUnrounded(amount) + " / 1M tokens");
  }
  for (const { meter, currency, unit, per, rates: rows } of rates.other) {
    if (!meter.endsWith(".cache_write")) continue;
    for (const key of new Set(rows.map(({ when }) => when.cache_hint ?? "*"))) {
      const amount = select(rows, key === "*" ? base : { ...base, cache_hint: key });
      if (amount === null) continue;
      const money = currency === "USD" ? usdUnrounded(amount) : `${currency ?? "Currency unknown"} ${amount}`;
      add(meter, key, own && amount === 0 ? "Free" : money + " " + unitWords({ unit, per }));
    }
  }
  return sets;
}

/** The first instant from `at` on that no hour window of the tables holds at: a request no time-of-day rate applies to. */
function outsideWindows(rates: Rates, at: string): string {
  const windows = [...rates.text, ...rates.other.flatMap((meter) => meter.rates)].flatMap((row) => (row.when.utc_window ? [row.when.utc_window] : []));
  if (!windows.some((utc_window) => match({ utc_window }, { at }))) return at;
  const start = Date.parse(at);
  const minutes = [...new Set([0, ...windows.flatMap((window) => [window.start, window.end % 1440])])].sort((a, b) => a - b);
  for (let day = 0; day < 8; day += 1) {
    const midnight = (Math.floor(start / DAY_MS) + day) * DAY_MS;
    for (const minute of minutes) {
      const instant = midnight + minute * 60_000;
      if (instant < start) continue;
      const weekday = new Date(midnight).getUTCDay() || 7;
      if (!windows.some((window) => window.days.includes(weekday) && minute >= window.start && minute < window.end)) return new Date(instant).toISOString();
    }
  }
  // A negated peak period can cover the entire week with discounted and
  // holiday-dependent rows. Probe the latter for the undiscounted list price.
  for (const { when, fields } of rates.withheld) {
    if (when.utc_window && fields.includes("holiday")) {
      const instant = instantOf(when, at);
      if (instant) return instant;
    }
  }
  return at;
}

/**
 * Check 3 over one entry: HTML figures against the API at the request each stands for, and Markdown cells
 * against those figures. Count the two formats separately: one cell may hold multiple charges.
 */
export function renderedPriceDifferences(html: string, page: PricePage, reading: Reading, withheld: readonly WithheldJSON[], generatedAt: string, figure: (markdown?: boolean) => void, markdown: string | null = null, authored = page.pricing): PriceDifference[] {
  const found: PriceDifference[] = [];
  const text = withoutWarnings(html);
  const ownRates = ratesOf(reading.price, withheld);
  const reference = reading.price?.reference;
  const refHasRates = reference?.status === "known" && ((reference.text?.length ?? 0) > 0 || (reference.other?.length ?? 0) > 0);
  // The page quotes the API's list, including regions and tiers the login's own table cannot offer.
  const rates = page.pricing.billing === "reference" && refHasRates ? ratesOf(reference, withheld) : ownRates;
  const intro = authored.introductory && authored.introductory.list_from > generatedAt.slice(0, 10) ? authored.introductory : null;
  // The page prints the price from the list day of an introductory price that has not ended (the API's price that
  // day), and the price of a request no conditional rate applies to: at an hour outside every window of the tables.
  const listDay = intro ? `${intro.list_from}T00:00:00.000Z` : generatedAt;
  const options = new Set([...rates.text, ...rates.other.flatMap((meter) => meter.rates)].flatMap((row) => (row.when.request_option ? [row.when.request_option] : [])));
  const base: PriceRequest = { ...baseRequest(page, generatedAt), at: outsideWindows(rates, listDay), ...(options.size ? { request_option: REQUEST_OPTIONS.find((option) => !options.has(option))! } : {}) };
  // A temporary non-batch rate applies even to the default request. The page lists it separately
  // under conditional rates, so check the list price at expiry and keep the original day for that row.
  const active = rates.text.find(({ when }) => match(when, base));
  if (active?.when.batch === false && active.when.date_range?.until) {
    base.at = outsideWindows(rates, `${active.when.date_range.until}T00:00:00.000Z`);
  }
  const meters = new Set([...rates.other.map((meter) => meter.meter), ...(page.pricing.rules ?? []).map((rule) => rule.meter)]);
  const textSlot = (meter: string, key: string | null = null): Slot => ({ meter, currency: "USD", unit: "token", per: 1_000_000, key });
  const held = (meter: string, request: PriceRequest): boolean => rates.withheld.some((item) => covers(item.meter, meter) && match(item.when, request) !== false);
  const { rates: authoredBase, next_change: next, date_rules: dated } = priceAtPublication(authored, Date.parse(generatedAt));
  const own = ownPrice(page);
  const checkWords = (field: string, htmlWords: string | null, mdWords: string | undefined, expected: string) => {
    figure();
    if (htmlWords !== expected) found.push({ field: "rendered " + field, page: htmlWords ?? "missing", api: expected });
    if (markdown === null) return;
    figure(true);
    if (mdWords !== expected) found.push({ field: "Markdown " + field, page: mdWords ?? "missing", api: expected });
  };
  const quotes = (field: string, cell: string, mdCell: string | undefined, lines: QuoteLine[]) => {
    const count = lines.reduce((n, line) => n + line.charges.length, 0);
    for (let i = 0; i < count; i++) figure();
    const before = found.length;
    checkQuote("rendered " + field, plain(cell), lines, own, (item) => found.push(item));
    const printed = cell.split(/<span class="rates-line(?: replaced)?">/).slice(1);
    const complete = printed.length === lines.length && printed.every((part, i) => {
      const line = lines[i]!;
      return part.split('<span class="rate-charge">').length - 1 === line.charges.length
        && part.split('<span class="rate-amount">').length - 1 === line.charges.length
        && part.split('<span class="rate-unit">').length - 1 === Number(sharedUnit(line));
    });
    if (!complete && before === found.length) found.push({ field: "rendered " + field, page: plain(cell), api: `${count} charges in ${lines.length} lines with their units` });
    if (markdown === null) return;
    figure(true);
    checkQuote("Markdown " + field, mdCell ?? "", lines, own, (item) => found.push(item));
  };
  const compare = (field: string, ours: number | null, api: number | null, meter: string, request: PriceRequest = base): void => {
    figure();
    // The client must receive null for an unsupported condition. The printed tariff still has an authored amount.
    const withheld = api === null && held(meter, request);
    const expected = withheld ? authoredBase.find((rate) => rate.meter === meter)?.amount ?? null : api;
    if (ours !== expected) found.push({ field: `rendered ${field}${withheld ? " (authored, withheld)" : ""}`, page: said(ours), api: said(expected) });
  };
  // Check each corresponding Markdown cell independently of the converter. The HTML figure itself is checked
  // against the API below. Ignore layout spacing between inline spans but keep the units and charge names.
  const md = (field: string, cell: string | null | undefined, fragment: string) => {
    if (markdown === null) return;
    figure(true);
    const expected = plain(fragment.replaceAll("<br>", " "));
    if (cell?.replace(/<br>|\s/g, "") !== expected.replace(/\s/g, "")) {
      found.push({ field: `Markdown ${field}`, page: cell ?? "missing", api: expected });
    }
  };
  const priceLines = between(markdown ?? "", "## Price\n\n", "\n### Request controls")?.split("\n") ?? [];
  // The winning value in Provenance is the list pair. Used by describes the actual reading.
  const priceRows = markdown?.split("\n").filter((line) => line.startsWith("| Price"));
  const provenance = between(text, '<th scope="row">Price</th><td data-label="Value">', "</td>");
  const received = between(text, '<th scope="row">Price<div class="hint"><code>price</code></div></th><td data-label="Received">', "</td>");
  const pair = ["text.input", "text.output"].map((meter) => apiValue(rates, textSlot(meter), base)
    ?? (held(meter, base) ? authoredBase.find((rate) => rate.meter === meter)?.amount ?? null : null));
  const winning = pair.every((amount) => amount === null) ? (page.pricing.billing === "not_applicable" ? "In plan" : "Unknown")
    : own && pair.every((amount) => amount === 0) ? "Free"
    : pair.map((amount) => amount === null ? "–" : usdUnrounded(amount)).join(" / ") + " input / output, per 1M tokens";
  checkWords("Provenance price", provenance && plain(provenance), markdownCell(priceRows?.find((line) => line.startsWith("| Price |"))), winning);
  checkWords("Used by price", received && plain(received.split('<div class="hint">')[0]!),
    markdownCell(priceRows?.find((line) => line.startsWith("| Price<br>`price`")))?.split("<br>")[0], receivedPrice(ownRates));
  const priceTile = tileValue(text, "Price");
  if (priceTile === null) found.push({ field: "rendered price tile", page: "missing", api: "price" });
  else md("price tile", markdownTile(markdown ?? "", "Price"), priceTile);

  // The price tile at the top of the page: text input and output per 1M tokens ("$3 / $15", a dash for none), or Free.
  const either = '(\\$[0-9.,]+|<span class="muted">–</span>)';
  const tile = new RegExp(`<div class="label">Price</div><div class="value(?: small)?"><span class="safe-cell"><span class="price">(?:Free|${either} <span class="unit">/</span> ${either})</span>`).exec(text);
  const figureOf = (words: string | undefined): number | null => (words?.startsWith("$") ? Number(words.slice(1).replaceAll(",", "")) : null);
  if (tile) {
    const free = tile[1] === undefined;
    compare(`price tile input${free ? " (Free)" : ""}`, free ? 0 : figureOf(tile[1]), apiValue(rates, textSlot("text.input"), base), "text.input");
    compare(`price tile output${free ? " (Free)" : ""}`, free ? 0 : figureOf(tile[2]), apiValue(rates, textSlot("text.output"), base), "text.output");
  } else if (page.price_in !== null || page.price_out !== null) found.push({ field: "rendered price tile", page: "unreadable", api: "text price" });

  // The answer of the Price section: text input and output, Free, or no price per token.
  const answer = between(text, '<div class="price-now">', '</div>');
  if (answer !== null) md("price answer", priceLines[0], answer);
  if (answer === null) found.push({ field: "rendered price answer", page: "no price answer on the page", api: "a price" });
  else if (answer.includes('<span class="side">')) {
    for (const side of ["input", "output"] as const) {
      const shown = new RegExp(`<span class="side">(?:<span class="amount">([^<]*)</span>|<span class="muted">–</span>) ${side}</span>`).exec(answer);
      const amount = shown?.[1] === undefined ? null : Number(shown[1].replace(/^\$/, "").replaceAll(",", ""));
      compare(`price answer ${side}`, amount, apiValue(rates, textSlot(`text.${side}`), base), `text.${side}`);
    }
  } else if (answer.includes('<span class="amount">Free</span>')) {
    compare("price answer input (Free)", 0, apiValue(rates, textSlot("text.input"), base), "text.input");
    compare("price answer output (Free)", 0, apiValue(rates, textSlot("text.output"), base), "text.output");
  } else if (answer.includes('class="amount none"')) {
    compare("price answer input (none per token)", null, apiValue(rates, textSlot("text.input"), base), "text.input");
    compare("price answer output (none per token)", null, apiValue(rates, textSlot("text.output"), base), "text.output");
  }

  if (page.price_in === null && page.price_out === null) {
    const other = authoredBase.filter((rate) => rate.lifetime_s === null && rate.lifetime_value === null).sort((a, b) => meterRank(a.meter) - meterRank(b.meter))[0];
    if (other) {
      const { meter, currency, unit } = other;
      const slot = { meter, currency, unit: unit?.name ?? null, per: unit?.quantity ?? null, key: null };
      const label = meterLabel(meter);
      for (const [location, cell] of [["tile", priceTile], ["answer", answer]] as const) {
        const shown = figuresOf(cell?.replace(/^<span(?: class="amount")?>/, "") ?? "")[0];
        const field = `price ${location} ${label} ${unitWords(slot)}`;
        if (!shown || shown.currency !== currency || shown.unit !== unitWords(slot)) found.push({ field: `rendered ${field}`, page: cell ? plain(cell) : "missing", api: "expected charge, currency and unit" });
        else compare(field, shown.amount, apiValue(rates, slot, base), meter);
      }
    }
  }
  if (intro) {
    const now = baseRequest(page, generatedAt);
    const before = between(text, '<div class="intro-note">Introductory ', "</div>");
    const line = between(text, '<p class="price-whose price-intro">', "</p>");
    md("introductory tile", markdown?.split("\n").find((value) => value.startsWith("  Introductory ")), "Introductory " + before);
    md("introductory answer", priceLines.find((value) => value.includes("introductory price:")), line ?? "");
    const tilePair = /^(\$[\d.,]+|—) \/ (\$[\d.,]+|—) until /.exec(before ?? "");
    const answerPair = /introductory price: (\$[\d.,]+|–) input · (\$[\d.,]+|–) output until /.exec(plain(line ?? ""));
    for (const [location, pair] of [["tile", tilePair], ["answer", answerPair]] as const) {
      if (!pair) {
        found.push({ field: `rendered introductory ${location}`, page: "missing or unreadable", api: "introductory price" });
        continue;
      }
      for (const [meter, index] of [["text.input", 1], ["text.output", 2]] as const) {
        compare(`introductory ${location} ${meter}`, figureOf(pair[index]), apiValue(rates, textSlot(meter), now), meter, now);
      }
    }
  }

  // Reconstruct the schedule from the entry, independently of the bundled next_change. Read the
  // client's four text prices at the change itself and the remaining meters in their own API tables.
  const then = between(text, '<p class="price-then"><span class="when">Then</span>', "</p>");
  const mdThen = priceLines.find((line) => line.startsWith("Then "));
  if (next) {
    const request = { ...base, at: next.at };
    const evaluated = evaluateReading(reading, request, generatedAt);
    const field = "next_change at " + next.at;
    checkWords(field, between(answer ?? "", ' until <span class="date">', "</span>"),
      priceLines[0]?.split(" · until ")[1], instantText(next.at));
    const charges = [...next.rates].sort((a, b) => meterRank(a.meter) - meterRank(b.meter)).map((rate) => {
      const slot = quotedSlot(rate, rate);
      const amount = isText(slot) && rates === ownRates && slot.key === null
        ? evaluated.price[TEXT.indexOf(slot.meter)] ?? null : apiValue(rates, slot, request);
      return { label: quoteLabel(slot), slot, amount: amount === null && held(slot.meter, request) ? rate.amount : amount, detail: "" };
    });
    if (then === null) found.push({ field: "rendered " + field, page: "missing", api: "Then" });
    if (markdown !== null && !mdThen) found.push({ field: "Markdown " + field, page: "missing", api: "Then" });
    quotes(field, then ?? "", mdThen?.slice(5), [{ charges }]);
  } else if (then !== null || mdThen) {
    checkWords("next_change", then === null ? "" : "Then " + plain(then), mdThen ?? "", "");
  }

  // The table of rates: every charge's rate in effect, in its unit, each rate of a cache lifetime keyed by it. Each
  // figure is the API's charge of the same meter, unit and lifetime at the request no conditional rate applies to.
  const table = between(text, '<table class="facts pairs price-rates', "</table>") ?? "";
  if (!table) found.push({ field: "rendered rates table", page: "missing", api: "a table of charges" });
  const slotsOf = (meter: string): Slot[] => [
    ...(TEXT.includes(meter) ? [textSlot(meter)] : []),
    ...rates.other.filter((item) => item.meter === meter).map((item) => ({ meter, currency: item.currency, unit: item.unit, per: item.per, key: null })),
  ];
  const rateRows = table.split('<tr><th scope="row">').slice(1);
  // A lookup for each visible amount cannot detect a missing lifetime or a second copy of the
  // same valid write. Compare the entire selected card as a multiset, preserving row boundaries.
  // When the only write price is conditional on batch, it belongs in the conditional rates
  // checked below. The base table still has an empty text write cell and no audio write row.
  const conditionalWrites = new Set((authored.rules ?? []).filter((rule) =>
    rule.operation === "set" && rule.meter.endsWith(".cache_write") && rule.when && fieldsRead(rule.when).has("batch")
    && holds(rule.when, base, null) === true && !authoredBase.some(({ meter }) => meter === rule.meter)
  ).map(({ meter }) => meter));
  const writes = writeSets(rates, base, own, conditionalWrites);
  const writeCell = (cell: string | null | undefined) => cell?.split("<br>").map(plain).sort().join(" | ");
  for (const [meter, expected] of writes) {
    const label = meterLabel(meter);
    const htmlRows = rateRows.filter((row) => row.startsWith(`${label}</th>`));
    const mdLines = priceLines.filter((line) => line.startsWith(`| ${label} |`));
    const htmlWrite = htmlRows.length === 1 ? between(htmlRows[0]!, '<span class="rates">', "</span></span></td>") : null;
    checkWords(`rates table ${label} lifetimes`, writeCell(htmlWrite) ?? null,
      mdLines.length === 1 ? writeCell(markdownCell(mdLines[0])) : undefined,
      expected.length ? expected.sort().join(" | ") : page.pricing.billing === "not_applicable" ? "In plan" : "Unknown");
  }
  for (const row of rateRows) {
    const label = row.slice(0, row.indexOf("</th>"));
    const meter = meterOf(label, meters);
    const cell = between(row, '<span class="rates">', "</span></span></td>");
    if (meter === null || cell === null) {
      found.push({ field: `rendered rates table row ${label}`, page: "a row the check cannot read", api: "-" });
      continue;
    }
    if (!writes.has(meter)) md(`rates table ${label}`, markdownCell(priceLines.find((line) => line.startsWith(`| ${label} |`))), cell);
    const shown = figuresOf(cell);
    const slots = slotsOf(meter);
    if (shown.length === 0) {
      // Unknown or In plan: the API has no rate of the charge either.
      for (const slot of slots.filter((item) => item.meter !== "text.cache_write")) compare(`rates table ${label}`, null, apiValue(rates, slot, base), meter);
      continue;
    }
    for (const item of shown) {
      const slot = slots.find((one) => item.unit === null ? own && item.amount === 0 && item.currency === null : item.currency === one.currency && unitWords(one) === item.unit);
      const field = `rates table ${label}${item.lifetime ? ` (${item.lifetime} lifetime)` : ""}${item.unit ? ` ${item.unit}` : ""}`;
      if (!slot) {
        figure();
        found.push({ field: `rendered ${field}`, page: said(item.amount), api: "no such charge in that unit" });
        continue;
      }
      const keys = slot.meter === "text.cache_write" ? [...new Set(rates.text.flatMap((one) => Object.keys(one.value?.cache_write ?? {})))]
        : [...new Set(rates.other.flatMap((one) => one.rates.flatMap((rule) => (rule.when.cache_hint ? [rule.when.cache_hint] : []))))];
      const key = keyOfWords(item.lifetime, keys);
      compare(field, item.amount, apiValue(rates, { ...slot, key }, base), meter);
    }
  }

  // Match each printed condition to the authored rules, including the hint under a peak/off-peak label.
  // Free-form notes precede the rate rows. They describe the rates above and have no charges of their own.
  const conditional = between(text, '<table class="facts conditional', "</table>") ?? "";
  const rows = new Map<string, { when: Condition; rules: PricingRule[] }>();
  for (const rule of visiblePricingRules(authored.rules, Date.parse(generatedAt))) {
    if (rule.when === null || lifetimeKey(rule)) continue;
    const parts = rule.when.kind === "all" ? rule.when.conditions.filter((when) => !lifetimeKey({ operation: rule.operation, when })) : [rule.when];
    const shown: Condition = parts.length === 1 ? parts[0]! : { kind: "all", conditions: parts };
    const label = conditionText(shown);
    const row = rows.get(label) ?? { when: shown, rules: [] };
    row.rules.push(rule);
    rows.set(label, row);
  }
  const groups = conditional.split('<tbody><tr class="group').slice(1 + authored.conditions.length);
  const mdStart = priceLines.findIndex((line) => line.startsWith("| Condition | Rates |"));
  const mdRows = priceLines.slice(mdStart + 2 + authored.conditions.length);
  if (groups.length !== rows.size) found.push({ field: "rendered conditional rates", page: said(groups.length), api: said(rows.size) });
  for (const [index, [label, row]] of [...rows].entries()) {
    const group = groups[index] ?? "";
    const header = between(group, '<th scope="rowgroup">', "</th>");
    const cell = between(group, '<td class="rates-cell span-row">', "</td>") ?? "";
    const field = `conditional rate "${label}"`;
    const period = row.rules.find((rule) => rule.period)?.period;
    const marks = new Set(row.rules.map(({ id }) => {
      const rule = dated.find((r) => r.id === id);
      if (rule?.sets_rate) return " Applies now";
      if (rule?.holds) return " Replaced";
      return next?.begins.includes(id) ? " Next" : "";
    }));
    const mark = marks.size === 1 ? [...marks][0] : "";
    const condition = period ? PERIOD_LABEL[period] + " " + label : label + mark;
    const mdHeader = mdRows[index]?.split(" | ")[0]?.slice(2).replaceAll("**", "").replaceAll("<br>", " ");
    checkWords(field + " condition", header && plain(header.replace('<div class="hint">', " ")), mdHeader, condition);
    const request = conditionRequest(baseRequest(page, listDay), row.when, generatedAt);
    const fields = fieldsRead(row.when);
    if (fields.has("utc_hours") || fields.has("utc_days")) {
      const instant = scopesOf(row.when, reading.apis ?? [], listDay)
        .map(({ when }) => when.utc_window && instantOf(when, listDay))
        .find((at) => at && holds(row.when, { ...request, at }, null) !== false);
      if (!instant) {
        found.push({ field: "rendered " + field, page: "no in-window request", api: "expected a readable rate row" });
        continue;
      }
      request.at = instant;
    } else request.at = outsideWindows(rates, request.at);

    // Each set has its own charge (and possibly a lifetime). Each multiplier has its own line,
    // with an independent shared unit. Where the API can only quote a combination of simultaneous
    // conditions, the individual rate is the authored rule's standalone result.
    const quote = (rate: ResultingRate, lifetime: Lifetime | null = null, factorOnly = false): Quote => {
      const slot = quotedSlot(rate, lifetime);
      const combined = applying(authored, slot, request).some((other) => !row.rules.some(({ id }) => id === other.id));
      const api = apiValue(rates, slot, request);
      const withheld = api === null && held(slot.meter, request);
      const amount = factorOnly || combined || withheld ? rate.amount : api;
      const detail = " at " + requestText(request, generatedAt) + (factorOnly ? " factor" : combined ? " (standalone)" : withheld ? " (authored, withheld)" : "");
      return { label: quoteLabel(slot), slot, amount, detail };
    };
    const byMeter = (a: ResultingRate, b: ResultingRate) => meterRank(a.meter) - meterRank(b.meter);
    const sets = row.rules.filter((rule) => rule.operation === "set").sort(byMeter).map((rule) => {
      const parts = rule.when?.kind === "all" ? rule.when.conditions : [];
      const lifetime = parts.map((when) => lifetimeKey({ operation: rule.operation, when })).find((key) => key !== null);
      return quote(rule, lifetime);
    });
    const lines: QuoteLine[] = sets.length ? [{ charges: sets }] : [];
    for (const rule of row.rules) {
      if (rule.operation === "multiply") lines.push(rule.resulting_rates
        ? { charges: [...rule.resulting_rates].sort(byMeter).map((rate) => quote(rate)), multiplier: rule.amount }
        : { charges: [quote(rule, null, true)], factorOnly: true });
    }
    quotes(field, cell, markdownCell(mdRows[index]), lines);
  }

  // Whose price it is: the API entry a subscription's reference price is the list price of, on the page and in the
  // API. An own price names none (its reading may still name the API entry of the same model, to compare with).
  const named = /API list prices of <a href="([^"]+)"><code>([^<]+)<\/code><\/a>, as a reference/.exec(text);
  const listed = page.pricing.billing === "reference" && reference?.status === "known" ? escapeHtml(reference.ref) : null;
  figure();
  if ((named?.[2] ?? null) !== listed || (named && named[1] !== escapeHtml(entryHref(named[2]!)))) {
    found.push({ field: "rendered reference", page: named ? `API list prices of ${named[2]}` : "no reference price", api: reference?.status === "known" ? `price.reference.ref ${reference.ref}` : `price.reference ${said(reference)}` });
  }
  // What the page says is withheld (Used by): every withheld meter of the reading, with its fields.
  for (const item of withheld) {
    figure();
    if (!text.includes(`<code>${escapeHtml(item.meter)}</code> (${escapeHtml(item.fields.join(", "))})`)) found.push({ field: `rendered withheld ${item.meter}`, page: "not said to be withheld", api: `withheld (${item.fields.join(", ")})` });
  }
  return found;
}

/** The API's billing of a request that names nothing, as the page's `pricing.billing` says it. */
export function billingDifference(page: PricePage, reading: Reading): PriceDifference | null {
  const expected = { per_use: "per_use", reference: "included", not_applicable: "included", unknown: null }[page.pricing.billing];
  const api = select(reading.price?.billing ?? [], { billing_mode: page.access === "subscription" ? "included" : undefined });
  const reference = reading.price?.reference ?? null;
  if (api !== expected) return { field: "price.billing", page: `billing ${page.pricing.billing}`, api: said(api) };
  if (page.access !== "subscription" && reference !== null) return { field: "price.reference", page: "an API entry: no reference", api: said(reference) };
  if (page.pricing.billing === "reference" && page.pricing.reference_ref !== null && (reference?.status !== "known" || reference.ref !== page.pricing.reference_ref)) {
    return { field: "price.reference", page: `API list prices of ${page.pricing.reference_ref}`, api: said(reference) };
  }
  return null;
}
