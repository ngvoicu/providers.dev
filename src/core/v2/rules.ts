import { Facts, Instant, When, type Predicate, type RequestFacts } from "./contract.ts";

export interface Rule<T> {
  when: Predicate;
  value: T;
}

type Fact = keyof RequestFacts;
const factKeys = Object.keys(Facts.shape) as Fact[];
const dayMs = 86_400_000;
const firstDay = Date.parse("0000-01-01");
const lastDay = Date.parse("9999-12-31");

export function structuralKey(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(structuralKey).join(",") + "]";
  if (value !== null && typeof value === "object") {
    return "{" + Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => JSON.stringify(key) + ":" + structuralKey(item)).join(",") + "}";
  }
  return JSON.stringify(value);
}

export function normalizeFacts(input: Readonly<Record<string, unknown>>): RequestFacts {
  const clean: Record<string, unknown> = {};
  for (const key of factKeys) {
    if (input[key] == null) continue;
    const field = Facts.shape[key].safeParse(input[key]);
    if (field.success) clean[key] = field.data;
  }
  return clean;
}

function tests(when: Predicate, key: Fact): boolean {
  if (key === "input_tokens") return when.context_tokens_gt !== undefined;
  if (key === "at") return when.date_range !== undefined || when.utc_window !== undefined;
  return when[key] !== undefined;
}

function matches(when: Predicate, facts: RequestFacts, key: Fact): boolean {
  if (key === "input_tokens") return facts.input_tokens! > when.context_tokens_gt!;
  if (key !== "at") return facts[key] === when[key];
  const day = facts.at!.slice(0, 10);
  const range = when.date_range;
  if (range && ((range.from !== null && day < range.from) || (range.until !== null && day >= range.until))) return false;
  const window = when.utc_window;
  if (!window) return true;
  const instant = new Date(facts.at!);
  const minute = instant.getUTCHours() * 60 + instant.getUTCMinutes();
  return window.days.includes(instant.getUTCDay() || 7) && minute >= window.start && minute < window.end;
}

export function match(when: Predicate, facts: RequestFacts): boolean | null {
  let missing = false;
  for (const key of factKeys) {
    if (!tests(when, key)) continue;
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

function representatives(key: Fact, rows: readonly Predicate[]): Iterable<string | boolean | number> {
  if (key === "at") return instants(rows);
  if (key === "batch") return [false, true];
  if (key === "input_tokens") return new Set([0, ...rows.flatMap(({ context_tokens_gt: n }) =>
    n === undefined || n >= Number.MAX_SAFE_INTEGER ? [] : [n + 1])]);
  const literals = new Set(rows.flatMap((when) => when[key] === undefined ? [] : [when[key]]));
  if (key === "request_option") {
    const other = Facts.shape.request_option.unwrap().options.find((value) => !literals.has(value));
    return other === undefined ? literals : [...literals, other];
  }
  let other = "_";
  while (literals.has(other)) other += "_";
  return [...literals, other];
}

function selectFrom<T, U>(table: readonly Rule<T>[], start: number, facts: RequestFacts, project: (value: T) => U): U | null {
  for (let i = start; i < table.length; i++) {
    const { when, value } = table[i]!;
    const result = match(when, facts);
    if (result === false) continue;
    if (result === true) return project(value);
    const key = factKeys.find((name) => facts[name] === undefined && tests(when, name))!;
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

function instantKey(at: string): string {
  // ISO permits arbitrary fractional precision. Normalize minute-only input and compare fractions as decimals.
  const [whole, fraction = ""] = at.slice(0, -1).split(".");
  return (whole!.length === 16 ? whole + ":00" : whole) + "." + fraction.replace(/0+$/, "");
}

export function price<T, U>(table: readonly Rule<T>[], input: Readonly<Record<string, unknown>>, generatedAt: string, meter: (value: T) => U): U | null {
  const facts = normalizeFacts(input);
  if (facts.at === undefined || instantKey(facts.at) < instantKey(generatedAt)) return null;
  return selectFrom(table, 0, facts, meter);
}

/** Intersect two positive guards. An empty intersection has no row. */
export function intersect(a: Predicate, b: Predicate): Predicate | undefined {
  const out: Predicate = { ...a, ...b };
  for (const key of ["billing_mode", "api", "service_tier", "batch", "region", "cache_hint", "request_option"] as const) {
    if (a[key] !== undefined && b[key] !== undefined && a[key] !== b[key]) return;
  }
  if (a.context_tokens_gt !== undefined && b.context_tokens_gt !== undefined) {
    out.context_tokens_gt = Math.max(a.context_tokens_gt, b.context_tokens_gt);
  }
  if (a.date_range && b.date_range) {
    const from = [a.date_range.from, b.date_range.from].filter((day) => day !== null).sort().at(-1) ?? null;
    const until = [a.date_range.until, b.date_range.until].filter((day) => day !== null).sort()[0] ?? null;
    if (from && until && from >= until) return;
    out.date_range = { from, until };
  }
  if (a.utc_window && b.utc_window) {
    const days = a.utc_window.days.filter((day) => b.utc_window!.days.includes(day));
    const start = Math.max(a.utc_window.start, b.utc_window.start);
    const end = Math.min(a.utc_window.end, b.utc_window.end);
    if (start >= end || days.length === 0) return;
    out.utc_window = { days, start, end };
  }
  return out;
}

function guardKey(when: Predicate): string {
  return structuralKey(when.utc_window
    ? { ...when, utc_window: { ...when.utc_window, days: [...when.utc_window.days].sort() } }
    : when);
}

export function pruneDate(when: Predicate, generatedAt: string): Predicate | undefined {
  const { date_range: range, ...rest } = when;
  if (!range) return when;
  const day = generatedAt.slice(0, 10);
  if (range.until !== null && range.until <= day) return;
  const from = range.from !== null && range.from > day ? range.from : null;
  return from === null && range.until === null ? rest : { ...rest, date_range: { from, until: range.until } };
}

/** Remove rows shadowed by an earlier predicate and exceptions that already have the same fallback. */
export function compactTable<T>(rows: readonly Rule<T>[]): Rule<T>[] {
  const reachable: Rule<T>[] = [];
  for (const row of rows) {
    const key = guardKey(row.when);
    if (!reachable.some(({ when }) => {
      const overlap = intersect(when, row.when);
      return overlap !== undefined && guardKey(overlap) === key;
    })) reachable.push(row);
  }
  return reachable.filter((row, i) => {
    const key = guardKey(row.when);
    const signature = structuralKey(row.value);
    for (let j = i + 1; j < reachable.length; j++) {
      const later = reachable[j]!;
      const overlap = intersect(row.when, later.when);
      if (!overlap) continue;
      if (structuralKey(later.value) !== signature) return true;
      if (guardKey(overlap) === key) return false;
    }
    return true;
  });
}

/** Normalize a source-ordered decision table after validating its precedence and pruning dates. */
export function compileTable<T>(input: readonly Rule<T>[], generatedAt: string): Rule<T>[] {
  Instant.parse(generatedAt);
  const seen = new Set<string>();
  const pruned: Rule<T>[] = [];
  for (const [i, row] of input.entries()) {
    When.parse(row.when);
    const key = guardKey(row.when);
    if (seen.has(key)) throw new Error("Duplicate rule predicate");
    seen.add(key);
    if (key === "{}" && i !== input.length - 1) throw new Error("Unconditional rule must be last");
    const when = pruneDate(row.when, generatedAt);
    if (when) pruned.push({ when, value: row.value });
  }
  return normalizeBatch(pruned);
}

function contains(outer: Predicate, inner: Predicate): boolean {
  const overlap = intersect(outer, inner);
  return overlap !== undefined && guardKey(overlap) === guardKey(inner);
}

/** Move upper size brackets ahead of the lower subtree when earlier exceptions already settle the overlap. */
function sizeOrder<T>(rows: Rule<T>[]): Rule<T>[] {
  const parent = ({ context_tokens_gt: _limit, batch: _batch, ...rest }: Predicate) => guardKey(rest);
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.when.context_tokens_gt === undefined) continue;
    for (let j = i; j > 0; j--) {
      const previous = rows[j - 1]!;
      if (parent(row.when) !== parent(previous.when) || row.when.context_tokens_gt <= (previous.when.context_tokens_gt ?? -1)) break;
      const overlap = intersect(row.when, previous.when);
      if (overlap && !rows.slice(0, j - 1).some(({ when }) => contains(when, overlap))) break;
      rows[j] = previous;
      rows[j - 1] = row;
    }
  }
  return rows;
}

export function normalizeBatch<T>(rows: readonly Rule<T>[]): Rule<T>[] {
  const compact = compactTable(rows);
  const paired = new Set(compact.filter(({ when }) => when.batch === true).map(({ when: { batch: _batch, ...rest } }) => guardKey(rest)));
  return sizeOrder(compactTable(compact.flatMap((row, i) => {
    const { batch, ...scope } = row.when;
    if (batch !== false || !paired.has(guardKey(scope))) return [row];
    // Preserve intervening true-only exceptions before widening the false branch.
    const exceptions = compact.slice(i + 1).flatMap((later) => {
      const when = intersect({ ...scope, batch: true }, later.when);
      return when ? [{ when, value: later.value }] : [];
    });
    return [...exceptions, { when: scope, value: row.value }];
  })));
}
