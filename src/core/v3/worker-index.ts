// The single index the Worker carries (worker/generated/index.txt):
// serves GET /api/v3/entries and internal GET /_catalog/entries.
// Zero value imports from Zod or build-only modules so the Worker bundle stays minimal.
import type { z } from "zod";
import type { CacheMode } from "../cache.ts";
import { prepare, type Prepared } from "../prepared-query.ts";
import type { QueryRow } from "../query.ts";
import type { Snapshot, SummaryJSON } from "./contract.ts";
import type { ByteRange } from "./worker-data.ts";

export type LifetimeBasis = "measured" | "documented" | "none";
export type PublishedSnapshot = z.infer<typeof Snapshot>;

export interface V3Index {
  meta: PublishedSnapshot;
  entries: readonly SummaryJSON[];
}

/** An entry as a query reads it, with the v3 summary its answer gives. */
export interface BrowseRow extends QueryRow {
  summary: SummaryJSON;
}

/** The same in the Worker, with the place of its CatalogRow in catalog.bin. */
export interface WorkerRow extends BrowseRow, ByteRange {}

export interface Catalog<Row extends BrowseRow = BrowseRow> {
  rows: readonly Row[];
  prepared: Prepared<Row>;
}

/** What a query reads of an entry that its v3 summary does not give. */
type QueryExtra = readonly [
  cache_modes: readonly CacheMode[],
  short_basis: LifetimeBasis,
  short_safe_s: number | null,
  long_basis: LifetimeBasis,
  long_safe_s: number | null,
  shard: number,
];

/** Beside a summary: what a query and catalog.bin need. */
export type EntryExtra = readonly [
  ...query: QueryExtra,
  /** Byte offset in worker/generated/catalog.bin. */
  at: number,
  /** Byte length in worker/generated/catalog.bin. */
  bytes: number,
];

export interface WorkerIndex {
  v: 1;
  meta: PublishedSnapshot;
  /** In the default order: provider, then model. */
  entries: readonly SummaryJSON[];
  /** entries[i]'s extra. */
  extra: readonly EntryExtra[];
}

/** Each row with its v3 summary. Both hold the same entries, each once, with the same access. */
function withSummaries<Row extends QueryRow>(index: V3Index, rows: readonly Row[]): { row: Row; summary: SummaryJSON }[] {
  const left = new Map(index.entries.map((summary) => [`${summary.provider}/${summary.model}`, summary]));
  if (left.size !== index.entries.length) throw new Error(`The v3 index has ${index.entries.length - left.size} entries twice.`);
  const pairs = rows.map((row) => {
    const summary = left.get(row.ref);
    if (!summary) throw new Error(`Missing v3 summary ${row.ref}, or the index has the entry twice.`);
    left.delete(row.ref);
    if (row.access !== (summary.access ?? "unknown")) {
      throw new Error(`Entry access mismatch for ${row.ref}: index=${row.access}, v3=${summary.access}.`);
    }
    return { row, summary };
  });
  if (left.size > 0) throw new Error(`Entries of the v3 index missing in the index: ${[...left.keys()].slice(0, 5).join(", ")} (${left.size} in all).`);
  return pairs;
}

const queryExtra = ({ cache_modes, cache_lifetime: { short, long }, shard }: QueryRow): QueryExtra =>
  [cache_modes, short.basis, short.safe_s, long.basis, long.safe_s, shard];

/** The row of a v3 summary: the query filters and sorts by the values the summary gives. */
function browseRow(summary: SummaryJSON, [cache_modes, short_basis, short_safe_s, long_basis, long_safe_s, shard]: QueryExtra | EntryExtra): BrowseRow {
  return {
    ref: `${summary.provider}/${summary.model}`,
    provider: summary.provider,
    model: summary.model,
    name: summary.name,
    family: summary.family,
    canonical_id: summary.canonical_id,
    type: summary.type,
    access: summary.access ?? "unknown",
    origin: summary.origin,
    cache: summary.cache,
    cache_modes: [...cache_modes],
    context: summary.limits.context,
    max_output: summary.limits.max_output,
    evaluation_count: summary.evaluation_count,
    release_date: summary.release_date,
    price_in: summary.price.input,
    price_out: summary.price.output,
    verified: summary.verified,
    changed: summary.changed,
    shard,
    cache_lifetime: {
      short: { basis: short_basis, safe_s: short_safe_s },
      long: { basis: long_basis, safe_s: long_safe_s },
    },
    safe: {
      input_window: { value: summary.limits.input_window },
      differing: summary.source_conflicts,
    },
    cache_management: summary.cache_management,
    summary,
  };
}

/** Build: the catalog of the homepage's own first page, as the Worker has it from its index. `rows` in the default order. */
export function browseIndex(index: V3Index, rows: readonly QueryRow[]): Catalog {
  const joined = withSummaries(index, rows).map(({ row, summary }) => browseRow(summary, queryExtra(row)));
  return { rows: joined, prepared: prepare(joined) };
}

/** Build: serialize the unified Worker index. `rows` in the default order, each with its place in catalog.bin. */
export function writeWorkerIndex(index: V3Index, rows: readonly (QueryRow & ByteRange)[]): string {
  const pairs = withSummaries(index, rows);
  const payload: WorkerIndex = {
    v: 1,
    meta: index.meta,
    entries: pairs.map(({ summary }) => summary),
    extra: pairs.map(({ row }) => [...queryExtra(row), row.at, row.bytes]),
  };
  return JSON.stringify(payload);
}

/** Decode an already-parsed `WorkerIndex` into the runtime `Catalog`. */
export function decodeWorkerIndex(index: WorkerIndex): Catalog<WorkerRow> {
  if (index.v !== 1) throw new Error(`Unsupported WorkerIndex version: ${String((index as { v?: unknown }).v)}.`);
  if (index.entries.length !== index.extra.length) {
    throw new Error(`WorkerIndex entries/extra length mismatch: ${index.entries.length} vs ${index.extra.length}.`);
  }
  const rows = index.entries.map((summary, i): WorkerRow => {
    const extra = index.extra[i]!;
    return { ...browseRow(summary, extra), at: extra[6], bytes: extra[7] };
  });
  return { rows, prepared: prepare(rows) };
}
