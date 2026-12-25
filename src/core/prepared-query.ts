// Prepared entry search (docs/design/worker-bundle-reduction.md, section 6.5):
// builds the lowercased haystack and every sort key's ascending and descending index order once at isolate
// startup, so each request filters in a single pass with zero sorting and zero per-entry string allocations.
// `runQuery` in src/core/query.ts remains the reference implementation for the build and tests.
import { managesCache } from "./cache-management.ts";
import { monthsBefore, SORT_KEYS, utcToday, type Query, type QueryResult, type QueryRow, type SortKey, type SortOrder } from "./query.ts";

export interface Prepared<Row extends QueryRow> {
  readonly rows: readonly Row[];
  /** rows[i]'s provider, model, name, family and canonical id, lowercased, as runQuery joins them. */
  readonly haystack: readonly string[];
  /** The rows' indexes in the order runQuery would give all of them for this key and direction. */
  order(key: SortKey, order: SortOrder): Int32Array;
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const NUMERIC_KEYS: ReadonlySet<SortKey> = new Set([
  "context",
  "max_output",
  "price_in",
  "price_out",
  "cache_short",
  "cache_long",
  "input_window",
]);

function sortValue(entry: QueryRow, key: SortKey): string | number | null {
  switch (key) {
    case "provider":
      return entry.provider;
    case "model":
      return entry.model;
    case "name":
      return entry.name.toLowerCase();
    case "context":
      return entry.context;
    case "max_output":
      return entry.max_output;
    case "price_in":
      return entry.price_in;
    case "price_out":
      return entry.price_out;
    case "release_date":
      return entry.release_date;
    case "verified":
      return entry.verified;
    case "changed":
      return [entry.changed["models.dev"], entry.changed["providers.dev"], entry.changed["pi.dev"]]
        .reduce<string | null>((latest, value) => (value !== null && (latest === null || value > latest) ? value : latest), null);
    case "cache_short":
      return entry.cache_lifetime.short.safe_s;
    case "cache_long":
      return entry.cache_lifetime.long.safe_s;
    case "input_window":
      return entry.safe.input_window.value;
  }
}

/** Build the descending order from `asc` in O(n): reverse runs of equal non-null values, keeping ties and nulls ascending by (provider, model). */
function reverseRuns(asc: Int32Array, nonNullCount: number, values: readonly (string | number | null)[]): Int32Array {
  const n = asc.length;
  const desc = new Int32Array(n);
  let start = 0;
  while (start < nonNullCount) {
    const val = values[asc[start]!]!;
    let end = start + 1;
    while (end < nonNullCount && values[asc[end]!] === val) end++;
    const dest = nonNullCount - end;
    for (let j = start; j < end; j++) desc[dest + (j - start)] = asc[j]!;
    start = end;
  }
  for (let j = nonNullCount; j < n; j++) desc[j] = asc[j]!;
  return desc;
}

const providerRangesOf = new WeakMap<object, ReadonlyMap<string, readonly [number, number]>>();

/** Precompute lowercased haystacks, all 13×2 sort orders, and contiguous provider slices once at startup. */
export function prepare<Row extends QueryRow>(rows: readonly Row[]): Prepared<Row> {
  const n = rows.length;
  const haystack = new Array<string>(n);
  let alreadySorted = true;
  for (let i = 0; i < n; i++) {
    const entry = rows[i]!;
    haystack[i] = `${entry.provider} ${entry.model} ${entry.name} ${entry.family ?? ""} ${entry.canonical_id ?? ""}`.toLowerCase();
    if (alreadySorted && i > 0) {
      const prev = rows[i - 1]!;
      if ((compareText(prev.provider, entry.provider) || compareText(prev.model, entry.model)) > 0) {
        alreadySorted = false;
      }
    }
  }

  const base = new Int32Array(n);
  const baseRank = new Int32Array(n);
  if (alreadySorted) {
    for (let i = 0; i < n; i++) {
      base[i] = i;
      baseRank[i] = i;
    }
  } else {
    const idxs = Array.from({ length: n }, (_, i) => i);
    idxs.sort((a, b) => {
      const left = rows[a]!;
      const right = rows[b]!;
      return compareText(left.provider, right.provider) || compareText(left.model, right.model);
    });
    for (let pos = 0; pos < n; pos++) {
      const idx = idxs[pos]!;
      base[pos] = idx;
      baseRank[idx] = pos;
    }
  }

  // Contiguous [start, end) slices in `base` (provider, then model ascending) per provider id.
  const ranges = new Map<string, readonly [number, number]>();
  for (let start = 0; start < n;) {
    const provider = rows[base[start]!]!.provider;
    let end = start + 1;
    while (end < n && rows[base[end]!]!.provider === provider) end++;
    ranges.set(provider, [start, end]);
    start = end;
  }

  const orders = {} as Record<SortKey, { asc: Int32Array; desc: Int32Array }>;
  for (const key of SORT_KEYS) {
    const values = new Array<string | number | null>(n);
    for (let i = 0; i < n; i++) values[i] = sortValue(rows[i]!, key);

    if (key === "provider") {
      orders[key] = { asc: base, desc: reverseRuns(base, n, values) };
      continue;
    }

    const nonNulls: number[] = [];
    const nulls: number[] = [];
    for (let pos = 0; pos < n; pos++) {
      const idx = base[pos]!;
      if (values[idx] === null) nulls.push(idx);
      else nonNulls.push(idx);
    }

    if (NUMERIC_KEYS.has(key)) {
      nonNulls.sort((a, b) => ((values[a] as number) - (values[b] as number)) || (baseRank[a]! - baseRank[b]!));
    } else {
      nonNulls.sort((a, b) => compareText(values[a] as string, values[b] as string) || (baseRank[a]! - baseRank[b]!));
    }

    const asc = new Int32Array(n);
    const k = nonNulls.length;
    for (let i = 0; i < k; i++) asc[i] = nonNulls[i]!;
    for (let i = 0; i < nulls.length; i++) asc[k + i] = nulls[i]!;
    orders[key] = { asc, desc: reverseRuns(asc, k, values) };
  }

  const prepared: Prepared<Row> = {
    rows,
    haystack,
    order: (key, dir) => orders[key][dir],
  };
  providerRangesOf.set(prepared, ranges);
  return prepared;
}

/** Match words against a pre-lowercased haystack without allocating per row. */
function matchesWords(haystack: string, words: readonly string[]): boolean {
  const count = words.length;
  if (count === 1) return haystack.includes(words[0]!);
  if (count === 2) return haystack.includes(words[0]!) && haystack.includes(words[1]!);
  for (let i = 0; i < count; i++) {
    if (!haystack.includes(words[i]!)) return false;
  }
  return true;
}

/** The exact same result as `runQuery(prepared.rows, query, today)` in one pass with zero sorting. */
export function runPrepared<Row extends QueryRow>(prepared: Prepared<Row>, query: Query, today: string = utcToday()): QueryResult<Row> {
  const { rows, haystack } = prepared;
  const words = query.q ? query.q.toLowerCase().split(/\s+/).filter(Boolean) : [];
  const hasWords = words.length > 0;
  const releasedSince = query.max_age_months === undefined ? undefined : monthsBefore(today, query.max_age_months);
  const {
    provider,
    family,
    canonical_id: canonicalId,
    type,
    access,
    origin,
    cache,
    cache_mode: cacheMode,
    lifetime_basis: lifetimeBasis,
    min_context: minContext,
    min_output: minOutput,
    min_input_window: minInputWindow,
    evaluated,
    disagree,
    cache_management: cacheManagement,
    limit,
    offset,
  } = query;

  const end = offset + limit;
  const ranges = providerRangesOf.get(prepared);

  // Fast empty exit when every requested provider id is absent from the catalog (common for calculator's dual query).
  if (provider && ranges) {
    let anyKnown = false;
    for (let i = 0; i < provider.length; i++) {
      if (ranges.has(provider[i]!)) { anyKnown = true; break; }
    }
    if (!anyKnown) return { total: 0, limit, offset, next_offset: null, data: [] };
  }

  const singleProvider = provider?.length === 1 ? provider[0] : undefined;
  const providerSet = provider && provider.length > 3 ? new Set(provider) : undefined;
  const hasOtherFilters = releasedSince !== undefined
    || family !== undefined
    || canonicalId !== undefined
    || type !== undefined
    || access !== undefined
    || origin !== undefined
    || cache !== undefined
    || cacheMode !== undefined
    || lifetimeBasis !== undefined
    || minContext !== undefined
    || minOutput !== undefined
    || minInputWindow !== undefined
    || evaluated !== undefined
    || disagree !== undefined
    || cacheManagement !== undefined;

  // Single-provider query sorted by `provider` (both asc and desc keep model ascending inside one provider).
  const singleRange = singleProvider !== undefined && query.sort === "provider" ? ranges?.get(singleProvider) : undefined;
  const order = singleRange ? prepared.order("provider", "asc") : prepared.order(query.sort, query.order);
  const scanStart = singleRange ? singleRange[0] : 0;
  const scanEnd = singleRange ? singleRange[1] : order.length;

  // No filters active (or only a single provider already narrowed to its contiguous slice): direct O(limit) copy.
  if (!hasWords && !hasOtherFilters && (provider === undefined || singleRange !== undefined)) {
    const total = scanEnd - scanStart;
    const pageStart = scanStart + offset;
    const pageEnd = Math.min(scanStart + end, scanEnd);
    const data: Row[] = [];
    for (let pos = pageStart; pos < pageEnd; pos++) data.push(rows[order[pos]!]!);
    const next = offset + data.length;
    return { total, limit, offset, next_offset: next < total ? next : null, data };
  }

  // Text-only fast path (checks pre-lowercased haystack without reading rows[idx] unless matched and on the page).
  if (hasWords && !hasOtherFilters && (provider === undefined || singleRange !== undefined)) {
    let total = 0;
    const data: Row[] = [];
    for (let pos = scanStart; pos < scanEnd; pos++) {
      const idx = order[pos]!;
      if (!matchesWords(haystack[idx]!, words)) continue;
      if (total >= offset && total < end) data.push(rows[idx]!);
      total++;
    }
    const next = offset + data.length;
    return { total, limit, offset, next_offset: next < total ? next : null, data };
  }

  // General single-pass filter in precomputed sort order.
  const checkProvider = provider !== undefined && singleRange === undefined;
  let total = 0;
  const data: Row[] = [];
  for (let pos = scanStart; pos < scanEnd; pos++) {
    const idx = order[pos]!;
    const entry = rows[idx]!;
    if (checkProvider) {
      if (singleProvider !== undefined) {
        if (entry.provider !== singleProvider) continue;
      } else if (providerSet !== undefined) {
        if (!providerSet.has(entry.provider)) continue;
      } else if (!provider!.includes(entry.provider)) {
        continue;
      }
    }
    if (releasedSince !== undefined && !(entry.release_date !== null && entry.release_date >= releasedSince.slice(0, entry.release_date.length))) continue;
    if (family !== undefined && entry.family !== family) continue;
    if (canonicalId !== undefined && entry.canonical_id !== canonicalId) continue;
    if (type !== undefined && !type.includes(entry.type ?? "")) continue;
    if (access !== undefined && !access.includes(entry.access)) continue;
    if (origin !== undefined && !origin.includes(entry.origin)) continue;
    if (cache !== undefined && !cache.includes(entry.cache)) continue;
    if (cacheMode !== undefined && !cacheMode.some((mode) => (entry.cache_modes as string[]).includes(mode))) continue;
    if (lifetimeBasis !== undefined && !lifetimeBasis.some((basis) => entry.cache_lifetime.short.basis === basis || entry.cache_lifetime.long.basis === basis)) continue;
    if (minContext !== undefined && !(entry.context !== null && entry.context >= minContext)) continue;
    if (minOutput !== undefined && !(entry.max_output !== null && entry.max_output >= minOutput)) continue;
    if (minInputWindow !== undefined && !(entry.safe.input_window.value !== null && entry.safe.input_window.value >= minInputWindow)) continue;
    if (evaluated !== undefined && evaluated !== (entry.evaluation_count > 0)) continue;
    if (disagree !== undefined && disagree !== (entry.safe.differing.length > 0)) continue;
    if (cacheManagement !== undefined && !managesCache(entry.cache_management, cacheManagement)) continue;
    if (hasWords && !matchesWords(haystack[idx]!, words)) continue;
    if (total >= offset && total < end) data.push(entry);
    total++;
  }
  const next = offset + data.length;
  return { total, limit, offset, next_offset: next < total ? next : null, data };
}
