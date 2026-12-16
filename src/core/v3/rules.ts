import { Instant, When, type Predicate } from "./contract.ts";
import { structuralKey, type Rule } from "./select.ts";

export { expandCache, match, normalizeFacts, price, select, structuralKey, type ExpandedCache, type Rule } from "./select.ts";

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
