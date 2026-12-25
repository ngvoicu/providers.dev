// The single index the Worker carries (worker/generated/index.txt):
// serves GET /api/v3/entries and internal GET /_catalog/entries.
// Zero value imports from Zod or build-only modules so the Worker bundle stays minimal.
import type { z } from "zod";
import type { BundleRow } from "../bundle-read.ts";
import type { CacheMode } from "../cache.ts";
import { prepare, type Prepared } from "../prepared-query.ts";
import type { QueryRow } from "../query.ts";
import type { Snapshot, SummaryJSON } from "./contract.ts";

export const WORKER_INDEX_FILE = "index.txt";

export type LifetimeBasis = "measured" | "documented" | "none";
export type PublishedSnapshot = z.infer<typeof Snapshot>;

export interface V3Index {
  meta: PublishedSnapshot;
  entries: readonly SummaryJSON[];
}

export interface BrowseRow extends QueryRow {
  summary: SummaryJSON;
  bundleRow: QueryRow;
  at?: number;
  bytes?: number;
}

export interface Catalog {
  rows: readonly BrowseRow[];
  prepared: Prepared<BrowseRow>;
  byRef: ReadonlyMap<string, BrowseRow>;
}

/** Beside a summary: what a query and summaries.bin need. */
export type EntryExtra = readonly [
  cache_modes: readonly CacheMode[],
  short_basis: LifetimeBasis,
  short_safe_s: number | null,
  long_basis: LifetimeBasis,
  long_safe_s: number | null,
  shard: number,
  /** Byte offset in worker/generated/summaries.bin. */
  at: number,
  /** Byte length in worker/generated/summaries.bin. */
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

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Whether a parsed JSON index payload is a unified `WorkerIndex` (`v: 1`). */
export function isWorkerIndex(value: unknown): value is WorkerIndex {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { v?: unknown; entries?: unknown; extra?: unknown };
  return (
    candidate.v === 1 &&
    Array.isArray(candidate.entries) &&
    Array.isArray(candidate.extra)
  );
}

/** Build: serialize the unified Worker index from the published v3 index and the bundle's rows. */
export function writeWorkerIndex(index: V3Index, rows: readonly BundleRow[]): string {
  const summaryByRef = new Map(index.entries.map((summary) => [`${summary.provider}/${summary.model}`, summary]));
  const sortedRows = [...rows].sort((a, b) => compareText(a.provider, b.provider) || compareText(a.model, b.model));

  const outEntries: SummaryJSON[] = [];
  for (const row of sortedRows) {
    const summary = summaryByRef.get(row.ref);
    if (!summary) throw new Error(`Missing v3 summary ${row.ref}.`);
    const expectedAccess = summary.access ?? "unknown";
    if (row.access !== expectedAccess) {
      throw new Error(`Entry access mismatch for ${row.ref}: bundle=${row.access}, v3=${summary.access}.`);
    }
    outEntries.push(summary);
  }
  if (outEntries.length !== index.entries.length) {
    throw new Error(`Entry count mismatch: bundle=${outEntries.length}, v3=${index.entries.length}.`);
  }

  const extra: EntryExtra[] = sortedRows.map((row) => [
    row.cache_modes,
    row.cache_lifetime.short.basis,
    row.cache_lifetime.short.safe_s,
    row.cache_lifetime.long.basis,
    row.cache_lifetime.long.safe_s,
    row.shard,
    row.at,
    row.bytes,
  ]);

  const payload: WorkerIndex = {
    v: 1,
    meta: index.meta,
    entries: outEntries,
    extra,
  };
  return JSON.stringify(payload);
}

/** Decode an already-parsed `WorkerIndex` into the runtime `Catalog`. */
export function decodeWorkerIndex(index: WorkerIndex): Catalog {
  if (index.v !== 1) throw new Error(`Unsupported WorkerIndex version: ${String((index as { v?: unknown }).v)}.`);
  if (index.entries.length !== index.extra.length) {
    throw new Error(`WorkerIndex entries/extra length mismatch: ${index.entries.length} vs ${index.extra.length}.`);
  }

  const rows: BrowseRow[] = new Array<BrowseRow>(index.entries.length);
  const byRef = new Map<string, BrowseRow>();
  for (let i = 0; i < index.entries.length; i++) {
    const summary = index.entries[i]!;
    const entryExtra = index.extra[i]!;
    const [cache_modes, short_basis, short_safe_s, long_basis, long_safe_s, shard, at, bytes] = entryExtra;

    const ref = `${summary.provider}/${summary.model}`;
    const row: BrowseRow = {
      ref,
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
      bundleRow: null as unknown as QueryRow,
      at,
      bytes,
    };
    row.bundleRow = row;
    rows[i] = row;
    byRef.set(ref, row);
  }

  return { rows, prepared: prepare(rows), byRef };
}

/** Worker, at start: the catalog `handleV3` reads, built from `worker/generated/index.txt`. */
export function readWorkerIndex(text: string): Catalog {
  return decodeWorkerIndex(JSON.parse(text) as WorkerIndex);
}
