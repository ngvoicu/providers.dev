// The index in the Worker's own bundle (docs/design/static-at-deploy.md, section 2.2): what the API answers from without
// reading a file. Five parts, written by `npm run data` (scripts/lib/publish.ts) into data/published/bundle/ and placed
// in worker/generated/, from where the Worker imports them as modules (worker/bundle.ts):
//
// - summaries.bin: every summary as the JSON text the API sends, one after another, in the default order (provider id,
//   then model id). Bytes, never parsed: an answer copies the summaries it gives.
// - rows.txt: per entry what runQuery reads (QueryRow), with where its summary is in summaries.bin. Parsed once.
// - providers.txt: the provider summaries. models.txt: each canonical model without its entries, with the refs of its
//   entries in order. meta.txt: /api/v1/meta. exports.txt: the prefix and the trailer of each gzip export
//   (src/core/gzip-export.ts). Each parsed once.
//
// The build, the tests and the Worker read the same parts by the same code (fromBundle).
import type { Index, ProviderSummary, Summary } from "./entries.ts";
import { queryRow, type QueryRow } from "./query.ts";
import { canonicalModels, withoutEntries, type CanonicalModel } from "./resources.ts";
import type { ExportFrame } from "./gzip-export.ts";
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

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The parts of a publication: its index, its meta, and the frames of its gzip exports (none in a test that has no files). */
export function bundleParts(index: Index, meta: Meta, exports: Readonly<Record<string, ExportFrame>> = {}): BundleParts {
  const encoder = new TextEncoder();
  const entries = [...index.entries].sort((a, b) => compareText(a.provider, b.provider) || compareText(a.model, b.model));
  const texts = entries.map((entry) => encoder.encode(JSON.stringify(entry)));
  const summaries = new Uint8Array(texts.reduce((sum, text) => sum + text.length, 0));
  const rows: BundleRow[] = [];
  let at = 0;
  entries.forEach((entry, i) => {
    const text = texts[i]!;
    summaries.set(text, at);
    rows.push({ ...queryRow(entry), at, bytes: text.length });
    at += text.length;
  });
  const models: BundleModel[] = canonicalModels(index.entries).map((model) => ({ ...withoutEntries(model), refs: model.entries.map((entry) => entry.ref) }));
  const frames = Object.fromEntries(Object.entries(exports).map(([path, frame]) => [path, { prefix: [...frame.prefix], trailer: [...frame.trailer] }]));
  return { meta: JSON.stringify(meta), rows: JSON.stringify(rows), providers: JSON.stringify(index.providers), models: JSON.stringify(models), exports: JSON.stringify(frames), summaries };
}

/** The data of the parts: the summaries kept as bytes, the others parsed. */
export function fromBundle(parts: BundleParts): BundleData {
  const rows = JSON.parse(parts.rows) as BundleRow[];
  const { summaries } = parts;
  return {
    meta: JSON.parse(parts.meta) as Meta,
    rows,
    summary: (row) => summaries.subarray((row as BundleRow).at, (row as BundleRow).at + (row as BundleRow).bytes),
    providers: JSON.parse(parts.providers) as ProviderSummary[],
    models: JSON.parse(parts.models) as BundleModel[],
    exports: Object.fromEntries(Object.entries(JSON.parse(parts.exports) as Record<string, { prefix: number[]; trailer: number[] }>).map(([path, frame]) => [path, { prefix: Uint8Array.from(frame.prefix), trailer: Uint8Array.from(frame.trailer) }])),
  };
}

/** The data of an index and a meta, as the Worker would have them from their bundle. */
export function fromIndex(index: Index, meta: Meta): BundleData {
  return fromBundle(bundleParts(index, meta));
}

/** The summaries of the bundle again, parsed: for the build and the tests, never for the Worker. */
export function summariesOf(data: BundleData): Summary[] {
  const decoder = new TextDecoder();
  return data.rows.map((row) => JSON.parse(decoder.decode(data.summary(row))) as Summary);
}
