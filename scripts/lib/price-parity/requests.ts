import type { Condition } from "../../../src/core/policy-contract.ts";
import type { Predicate } from "../../../src/core/v3/contract.ts";
import { match, type REQUEST_OPTIONS } from "../../../src/core/v3/select.ts";
import type { Rates } from "./rates.ts";
import type { PricePage } from "./report.ts";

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

/** The base request of an entry, as compare:readings makes it: what a client that names nothing asks. */
export function baseRequest(page: Pick<PricePage, "access">, generatedAt: string): PriceRequest {
  return { service_tier: "standard", batch: false, region: "global", input_tokens: 0, at: generatedAt, cache_hint: "none", ...(page.access === "subscription" ? { billing_mode: "included" } : {}) };
}

/** The request a condition of the page describes: the base request with what its parts name (the first of an `any`). */
export function conditionRequest(base: PriceRequest, condition: Condition, generatedAt: string): PriceRequest {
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

const DAY_MS = 86_400_000;

/** An instant of a row's dates and hours, at or after the publication time; null where there is none. */
export function instantOf(when: Predicate, generatedAt: string): string | null {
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
export function rowRequest(base: PriceRequest, when: Predicate, generatedAt: string): PriceRequest | null {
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

/** The first instant from `at` on that no hour window of the tables holds at: a request no time-of-day rate applies to. */
export function outsideWindows(rates: Rates, at: string): string {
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

/** A request in words: the facts that are not the base request's. */
export function requestText(request: PriceRequest, generatedAt: string): string {
  const { at, ...facts } = request;
  return JSON.stringify(at === generatedAt ? facts : { ...facts, at });
}
