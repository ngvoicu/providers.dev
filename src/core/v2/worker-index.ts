// The single index the Worker carries (docs/design/worker-bundle-reduction.md, section 6.4):
// replaces rows.txt, providers.txt and v2-index.txt with one worker/generated/index.txt file.
// Zero value imports so the Worker never pulls in build-only modules or Zod.
import type { z } from "zod";
import type { BundleRow } from "../bundle-read.ts";
import type { CacheMode } from "../cache.ts";
import type { ProviderSummary } from "../entries.ts";
import { prepare, type Prepared } from "../prepared-query.ts";
import type { QueryRow } from "../query.ts";
import type { ProviderHeader, Snapshot, SummaryJSON } from "./contract.ts";

export const WORKER_INDEX_FILE = "index.txt";

export type LifetimeBasis = "measured" | "documented" | "none";
export type PublishedSnapshot = z.infer<typeof Snapshot>;
export type ProviderHeaderJSON = z.infer<typeof ProviderHeader>;
export type ProviderOrigin = ProviderSummary["origin"];

export interface V2Index {
  meta: PublishedSnapshot;
  providers: readonly ProviderHeaderJSON[];
  entries: readonly SummaryJSON[];
}

export interface BrowseRow extends QueryRow {
  summary: SummaryJSON;
  bundleRow: QueryRow;
  at?: number;
  bytes?: number;
}

export interface BrowseProvider {
  id: string;
  name: string;
  access: ProviderSummary["access"];
  origin: ProviderOrigin;
  header: ProviderHeaderJSON;
}

export interface Catalog {
  rows: readonly BrowseRow[];
  prepared: Prepared<BrowseRow>;
  byRef: ReadonlyMap<string, BrowseRow>;
  providers: readonly BrowseProvider[];
  headers: ReadonlyMap<string, ProviderHeaderJSON>;
  byProvider: ReadonlyMap<string, readonly SummaryJSON[]>;
}

/** Beside a summary: what a query, the entry route, provider ordering, and summaries.bin need. */
export type EntryExtra = readonly [
  cache_modes: readonly CacheMode[],
  short_basis: LifetimeBasis,
  short_safe_s: number | null,
  long_basis: LifetimeBasis,
  long_safe_s: number | null,
  shard: number,
  /** The entry's 0-based place among its provider's entries, by en-US name then model: /api/v2/providers/{id}. */
  rank: number,
  /** Byte offset in worker/generated/summaries.bin (carried until rows move out of the bundle). */
  at: number,
  /** Byte length in worker/generated/summaries.bin (carried until rows move out of the bundle). */
  bytes: number,
];

export interface WorkerIndex {
  v: 1;
  meta: PublishedSnapshot;
  providers: readonly (ProviderHeaderJSON & { origin: ProviderOrigin })[];
  /** In the default order: provider, then model. */
  entries: readonly SummaryJSON[];
  /** entries[i]'s extra. */
  extra: readonly EntryExtra[];
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Whether a parsed JSON index payload is a unified `WorkerIndex` (`v: 1`). */
export function isWorkerIndex(value: unknown): value is WorkerIndex {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { v?: unknown; providers?: unknown; entries?: unknown; extra?: unknown };
  return (
    candidate.v === 1 &&
    Array.isArray(candidate.providers) &&
    Array.isArray(candidate.entries) &&
    Array.isArray(candidate.extra)
  );
}

/** Build: serialize the unified Worker index from the published v2 index and the bundle's rows and providers. */
export function writeWorkerIndex(index: V2Index, rows: readonly BundleRow[], providers: readonly ProviderSummary[]): string {
  const headerById = new Map(index.providers.map((header) => [header.id, header]));
  const outProviders: (ProviderHeaderJSON & { origin: ProviderOrigin })[] = providers.map((provider) => {
    const header = headerById.get(provider.id);
    if (!header) throw new Error(`Missing v2 provider ${provider.id}.`);
    const expectedAccess = header.access ?? "unknown";
    if (provider.access !== expectedAccess) {
      throw new Error(`Provider access mismatch for ${provider.id}: bundle=${provider.access}, v2=${header.access}.`);
    }
    if (provider.name !== header.name) {
      throw new Error(`Provider name mismatch for ${provider.id}: bundle=${provider.name}, v2=${header.name}.`);
    }
    return { ...header, origin: provider.origin };
  });
  if (outProviders.length !== index.providers.length) {
    throw new Error(`Provider count mismatch: bundle=${outProviders.length}, v2=${index.providers.length}.`);
  }

  const summaryByRef = new Map(index.entries.map((summary) => [`${summary.provider}/${summary.model}`, summary]));
  const sortedRows = [...rows].sort((a, b) => compareText(a.provider, b.provider) || compareText(a.model, b.model));

  // Precompute each provider's entry order matching workerd's en-US ICU localeCompare(name) || localeCompare(model).
  const collator = new Intl.Collator("en-US");
  const byProvider = new Map<string, SummaryJSON[]>();
  const outEntries: SummaryJSON[] = [];
  for (const row of sortedRows) {
    const summary = summaryByRef.get(row.ref);
    if (!summary) throw new Error(`Missing v2 summary ${row.ref}.`);
    const expectedAccess = summary.access ?? "unknown";
    if (row.access !== expectedAccess) {
      throw new Error(`Entry access mismatch for ${row.ref}: bundle=${row.access}, v2=${summary.access}.`);
    }
    outEntries.push(summary);
    let list = byProvider.get(summary.provider);
    if (!list) {
      list = [];
      byProvider.set(summary.provider, list);
    }
    list.push(summary);
  }
  if (outEntries.length !== index.entries.length) {
    throw new Error(`Entry count mismatch: bundle=${outEntries.length}, v2=${index.entries.length}.`);
  }

  const rankByRef = new Map<string, number>();
  for (const list of byProvider.values()) {
    list.sort((a, b) => collator.compare(a.name, b.name) || collator.compare(a.model, b.model));
    for (let rank = 0; rank < list.length; rank++) {
      const item = list[rank]!;
      rankByRef.set(`${item.provider}/${item.model}`, rank);
    }
  }

  const extra: EntryExtra[] = sortedRows.map((row) => [
    row.cache_modes,
    row.cache_lifetime.short.basis,
    row.cache_lifetime.short.safe_s,
    row.cache_lifetime.long.basis,
    row.cache_lifetime.long.safe_s,
    row.shard,
    rankByRef.get(row.ref)!,
    row.at,
    row.bytes,
  ]);

  const payload: WorkerIndex = {
    v: 1,
    meta: index.meta,
    providers: outProviders,
    entries: outEntries,
    extra,
  };
  return JSON.stringify(payload);
}

/** Decode an already-parsed `WorkerIndex` into the runtime `Catalog` with zero localeCompare sorting. */
export function decodeWorkerIndex(index: WorkerIndex): Catalog {
  if (index.v !== 1) throw new Error(`Unsupported WorkerIndex version: ${String((index as { v?: unknown }).v)}.`);
  if (index.entries.length !== index.extra.length) {
    throw new Error(`WorkerIndex entries/extra length mismatch: ${index.entries.length} vs ${index.extra.length}.`);
  }

  const headers = new Map<string, ProviderHeaderJSON>();
  const providers: BrowseProvider[] = [];
  for (const item of index.providers) {
    const { origin, ...header } = item;
    headers.set(header.id, header);
    providers.push({
      id: header.id,
      name: header.name,
      access: header.access ?? "unknown",
      origin,
      header,
    });
  }

  const counts = new Map<string, number>();
  for (const summary of index.entries) {
    counts.set(summary.provider, (counts.get(summary.provider) ?? 0) + 1);
  }
  const byProvider = new Map<string, SummaryJSON[]>();
  for (const [provider, count] of counts) {
    byProvider.set(provider, new Array<SummaryJSON>(count));
  }

  const rows: BrowseRow[] = new Array<BrowseRow>(index.entries.length);
  const byRef = new Map<string, BrowseRow>();
  for (let i = 0; i < index.entries.length; i++) {
    const stored = index.entries[i]!;
    // A just-updated Worker can briefly read an older generated index. Keep that index queryable until its matching
    // assets arrive instead of dereferencing its absent 2.2.0 field.
    const changed = stored.changed ?? {
      "models.dev": null,
      "providers.dev": stored.verified ?? null,
      "pi.dev": null,
    };
    const summary = stored.changed ? stored : { ...stored, changed };
    const entryExtra = index.extra[i]!;
    const [cache_modes, short_basis, short_safe_s, long_basis, long_safe_s, shard, rank, at, bytes] = entryExtra;
    const list = byProvider.get(summary.provider)!;
    if (!Number.isInteger(rank) || rank < 0 || rank >= list.length || list[rank] !== undefined) {
      throw new Error(`Invalid provider rank ${rank} for ${summary.provider}/${summary.model}.`);
    }
    list[rank] = summary;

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
      summary,
      bundleRow: null as unknown as QueryRow,
      at,
      bytes,
    };
    row.bundleRow = row;
    rows[i] = row;
    byRef.set(ref, row);
  }

  return { rows, prepared: prepare(rows), byRef, providers, headers, byProvider };
}

/** Worker, at start: the catalog `handleV2` reads, built from the single `worker/generated/index.txt`. */
export function readWorkerIndex(text: string): Catalog {
  return decodeWorkerIndex(JSON.parse(text) as WorkerIndex);
}
