// Pure decision-table selector and v3 cache shorthand decoder.
// Zero value imports so the browser calculator and Worker stay free of Zod and build-time code.
import type { CacheJSON, CardJSON, Predicate, ProfileJSON, SelectionFacts, RetentionOptionJSON } from "./contract.ts";

export interface Rule<T> {
  when: Predicate;
  value: T;
}

export type TextCard = CardJSON;

type Fact = keyof SelectionFacts;

export const FACT_KEYS: readonly Fact[] = [
  "billing_mode",
  "api",
  "service_tier",
  "batch",
  "region",
  "cache_hint",
  "request_option",
  "input_tokens",
  "at",
] as const;

export const REQUEST_OPTIONS = [
  "caching:auto",
  "caching:other",
  "cache:explicit",
  "cache:implicit",
] as const;

const dayMs = 86_400_000;
const firstDay = Date.parse("0000-01-01");
const lastDay = Date.parse("9999-12-31");
const INSTANT_RE = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d+)?Z$/;

export function isInstant(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parts = INSTANT_RE.exec(value);
  if (!parts) return false;
  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const maxDay = month === 2 ? (leap ? 29 : 28) : (month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31);
  return day <= maxDay;
}

function isValidFact(key: Fact, value: unknown): boolean {
  if (key === "batch") return typeof value === "boolean";
  if (key === "input_tokens") return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  if (key === "at") return isInstant(value);
  if (key === "request_option") return typeof value === "string" && (REQUEST_OPTIONS as readonly string[]).includes(value);
  return typeof value === "string" && value.length > 0;
}

export function structuralKey(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(structuralKey).join(",") + "]";
  if (value !== null && typeof value === "object") {
    return "{" + Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => JSON.stringify(key) + ":" + structuralKey(item)).join(",") + "}";
  }
  return JSON.stringify(value);
}

export function normalizeFacts(input: Readonly<Record<string, unknown>>): SelectionFacts {
  const clean: Record<string, unknown> = {};
  for (const key of FACT_KEYS) {
    const value = input[key];
    if (value == null) continue;
    if (isValidFact(key, value)) clean[key] = value;
  }
  return clean;
}

export function testsFact(when: Predicate, key: Fact): boolean {
  if (key === "input_tokens") return when.context_tokens_gt !== undefined;
  if (key === "at") return when.date_range !== undefined || when.utc_window !== undefined;
  return when[key] !== undefined;
}

function matches(when: Predicate, facts: SelectionFacts, key: Fact): boolean {
  if (key === "input_tokens") return facts.input_tokens! > when.context_tokens_gt!;
  if (key !== "at") return facts[key] === when[key];
  const day = facts.at!.slice(0, 10);
  const range = when.date_range;
  if (range && ((range.from !== null && day < range.from) || (range.until !== null && day >= range.until))) return false;
  const utcWindow = when.utc_window;
  if (!utcWindow) return true;
  const instant = new Date(facts.at!);
  const minute = instant.getUTCHours() * 60 + instant.getUTCMinutes();
  return utcWindow.days.includes(instant.getUTCDay() || 7) && minute >= utcWindow.start && minute < utcWindow.end;
}

export function match(when: Predicate, facts: SelectionFacts): boolean | null {
  let missing = false;
  for (const key of FACT_KEYS) {
    if (!testsFact(when, key)) continue;
    if (facts[key] === undefined) missing = true;
    else if (!matches(when, facts, key)) return false;
  }
  return missing ? null : true;
}

function* instants(rows: readonly Predicate[]): Generator<string> {
  const boundaries = new Set([firstDay, lastDay + dayMs]);
  const minutes = new Set([0]);
  for (const { date_range, utc_window } of rows) {
    if (date_range?.from) boundaries.add(Date.parse(date_range.from));
    if (date_range?.until) boundaries.add(Date.parse(date_range.until));
    if (utc_window) {
      minutes.add(utc_window.start);
      if (utc_window.end < 1440) minutes.add(utc_window.end);
    }
  }
  const days = [...boundaries].sort((a, b) => a - b);
  for (let i = 0; i + 1 < days.length; i++) {
    for (let day = days[i]!; day < Math.min(days[i + 1]!, days[i]! + 7 * dayMs); day += dayMs) {
      for (const minute of minutes) yield new Date(day + minute * 60_000).toISOString();
    }
  }
}

export function representatives(key: Fact, rows: readonly Predicate[]): Iterable<string | boolean | number> {
  if (key === "at") return instants(rows);
  if (key === "batch") return [false, true];
  if (key === "input_tokens") return new Set([0, ...rows.flatMap(({ context_tokens_gt: n }) =>
    n === undefined || n >= Number.MAX_SAFE_INTEGER ? [] : [n + 1])]);
  const literals = new Set(rows.flatMap((when) => when[key] === undefined ? [] : [when[key]]));
  if (key === "request_option") {
    const other = REQUEST_OPTIONS.find((value) => !literals.has(value));
    return other === undefined ? literals : [...literals, other];
  }
  let other = "_";
  while (literals.has(other)) other += "_";
  return [...literals, other];
}

function selectFrom<T, U>(table: readonly Rule<T>[], start: number, facts: SelectionFacts, project: (value: T) => U): U | null {
  for (let i = start; i < table.length; i++) {
    const { when, value } = table[i]!;
    const result = match(when, facts);
    if (result === false) continue;
    if (result === true) return project(value);
    const key = FACT_KEYS.find((name) => facts[name] === undefined && testsFact(when, name))!;
    let outcome: U | null = null;
    let signature: string | undefined;
    for (const representative of representatives(key, table.slice(i).map((row) => row.when))) {
      const candidate = selectFrom(table, i, { ...facts, [key]: representative }, project);
      const next = structuralKey(candidate);
      if (signature !== undefined && next !== signature) return null;
      outcome = candidate;
      signature = next;
    }
    return outcome;
  }
  return null;
}

export function select<T>(table: readonly Rule<T>[], facts: Readonly<Record<string, unknown>>): T | null;
export function select<T, U>(table: readonly Rule<T>[], facts: Readonly<Record<string, unknown>>, project: (value: T) => U): U | null;
export function select<T, U>(table: readonly Rule<T>[], facts: Readonly<Record<string, unknown>>, project?: (value: T) => U): T | U | null {
  return selectFrom<T, T | U>(table, 0, normalizeFacts(facts), project ?? ((value) => value));
}

export function instantKey(at: string): string {
  // ISO permits arbitrary fractional precision. Normalize minute-only input and compare fractions as decimals.
  const [whole, fraction = ""] = at.slice(0, -1).split(".");
  return (whole!.length === 16 ? whole + ":00" : whole) + "." + fraction.replace(/0+$/, "");
}

export function price<T, U>(table: readonly Rule<T>[], input: Readonly<Record<string, unknown>>, generatedAt: string, meter: (value: T) => U): U | null {
  const facts = normalizeFacts(input);
  if (facts.at === undefined || instantKey(facts.at) < instantKey(generatedAt)) return null;
  return selectFrom(table, 0, facts, meter);
}

export function writePrice(card: Pick<TextCard, "cache_write"> | null, profile: string | null): number | null {
  const writes = card?.cache_write;
  if (!writes || profile === null) return null;
  if (Object.hasOwn(writes, profile)) return writes[profile] ?? null;
  return Object.hasOwn(writes, "*") ? writes["*"] ?? null : null;
}

export interface ExpandedCache {
  support: "yes" | "no" | "unknown";
  short_profile: string | null;
  long_profile: string | null;
  profiles: Readonly<Record<string, ProfileJSON>>;
  regimes: readonly Rule<string | null>[];
  retention_support: "supported" | "unsupported" | "unknown";
  /** Explicit `null` means retention is supported with no stated default (never infer `short_profile`). */
  retention_default: string | null;
  retention_options: readonly RetentionOptionJSON[];
}

const ZERO_PROFILE: ProfileJSON = { rely_on_s: 0, retention_s: 0 };

/** Expand a v3 `Reading.cache` object (or omitted `undefined`) according to the v3 shorthand rules. */
export function expandCache(cache: CacheJSON | undefined): ExpandedCache {
  if (!cache) {
    return {
      support: "unknown",
      short_profile: null,
      long_profile: null,
      profiles: {},
      regimes: [],
      retention_support: "unknown",
      retention_default: null,
      retention_options: [],
    };
  }
  if (cache.support === "no") {
    return {
      support: "no",
      short_profile: "short",
      long_profile: "long",
      profiles: { short: ZERO_PROFILE, long: ZERO_PROFILE },
      regimes: [],
      retention_support: "unsupported",
      retention_default: null,
      retention_options: [],
    };
  }
  const bareYes = cache.support === "yes" && cache.profiles === undefined;
  const profiles = bareYes ? { implicit: {} } : (cache.profiles ?? {});
  const short_profile = bareYes ? "implicit" : (cache.short_profile ?? null);
  const long_profile = cache.long_profile ?? null;
  const regimes: readonly Rule<string | null>[] = cache.regimes !== undefined
    ? cache.regimes
    : short_profile !== null ? [{ when: {}, value: short_profile }] : [];
  const retention = cache.retention;
  if (!retention) {
    return {
      support: cache.support,
      short_profile,
      long_profile,
      profiles,
      regimes,
      retention_support: "unknown",
      retention_default: null,
      retention_options: [],
    };
  }
  return {
    support: cache.support,
    short_profile,
    long_profile,
    profiles,
    regimes,
    retention_support: "supported",
    retention_default: retention.default === null ? null : short_profile,
    retention_options: retention.options,
  };
}
