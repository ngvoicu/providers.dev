// Runtime bundle reader and types with zero value imports, so the Worker never pulls in build-time resources or Zod.
// Re-exported by src/core/bundle.ts.
import type { ProviderSummary } from "./entries.ts";
import type { ExportFrame } from "./gzip-export.ts";
import type { QueryRow } from "./query.ts";
import type { CanonicalModel } from "./resources.ts";
import type { Meta } from "./schema.ts";

/** A row of the bundle: what runQuery reads, and its summary's place in summaries.bin. */
export type BundleRow = QueryRow & { at: number; bytes: number };

/** A canonical model as the bundle holds it: without its entries, with their refs in the model's order. */
export type BundleModel = CanonicalModel & { refs: readonly string[] };

/** The five parts as files hold them. */
export interface BundleParts {
  meta: string;
  rows: string;
  providers: string;
  models: string;
  exports: string;
  summaries: Uint8Array;
}

/** The names of the parts' files, in data/published/bundle/ and worker/generated/. */
export const BUNDLE_FILES = { meta: "meta.txt", rows: "rows.txt", providers: "providers.txt", models: "models.txt", exports: "exports.txt", summaries: "summaries.bin" } as const;

/** What the API answers from, but the files of the build (ApiData of src/core/api.ts, without `asset`). */
export interface BundleData {
  meta: Meta;
  /** One per entry, in the default order. */
  rows: readonly QueryRow[];
  /** The entry's summary as the JSON text the API sends. */
  summary(row: QueryRow): Uint8Array;
  providers: readonly ProviderSummary[];
  /** Each canonical model without its entries, and the refs of its entries in order. */
  models: readonly BundleModel[];
  /** The prefix and the trailer of each gzip export, by its address (EXPORTS of src/core/api.ts). */
  exports: Readonly<Record<string, ExportFrame>>;
}

const EMPTY_SLICE = new Uint8Array(0);

function summarySlice(summaries: Uint8Array, row: QueryRow): Uint8Array {
  const { at, bytes } = row as BundleRow;
  if (!Number.isInteger(at) || !Number.isInteger(bytes) || at < 0 || bytes <= 0) return EMPTY_SLICE;
  const slice = summaries.subarray(at, at + bytes);
  return slice.byteLength === bytes ? slice : EMPTY_SLICE;
}

/** The data of the parts: the summaries kept as bytes, the others parsed. */
export function fromBundle(parts: BundleParts): BundleData {
  const rows = JSON.parse(parts.rows) as BundleRow[];
  const { summaries } = parts;
  return {
    meta: JSON.parse(parts.meta) as Meta,
    rows,
    summary: (row) => summarySlice(summaries, row),
    providers: JSON.parse(parts.providers) as ProviderSummary[],
    models: JSON.parse(parts.models) as BundleModel[],
    exports: Object.fromEntries(Object.entries(JSON.parse(parts.exports) as Record<string, { prefix: number[]; trailer: number[] }>).map(([path, frame]) => [path, { prefix: Uint8Array.from(frame.prefix), trailer: Uint8Array.from(frame.trailer) }])),
  };
}

/**
 * The Worker's minimal bundle once rows and providers live in `worker/generated/index.txt`:
 * only `meta.txt` and the unparsed `summaries.bin` byte slab.
 */
export function fromWorkerBundle(parts: { meta: string; summaries: Uint8Array }): BundleData {
  const { summaries } = parts;
  return {
    meta: JSON.parse(parts.meta) as Meta,
    rows: [],
    summary: (row) => summarySlice(summaries, row),
    providers: [],
    models: [],
    exports: {},
  };
}
