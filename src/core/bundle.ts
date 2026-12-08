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
import { BUNDLE_FILES, fromBundle, fromWorkerBundle, type BundleData, type BundleModel, type BundleParts, type BundleRow } from "./bundle-read.ts";
import type { Index, Summary } from "./entries.ts";
import { queryRow } from "./query.ts";
import { canonicalModels, withoutEntries } from "./resources.ts";
import type { ExportFrame } from "./gzip-export.ts";
import type { Meta } from "./schema.ts";

export { BUNDLE_FILES, fromBundle, fromWorkerBundle, type BundleData, type BundleModel, type BundleParts, type BundleRow };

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

/** The data of an index and a meta, as the Worker would have them from their bundle. */
export function fromIndex(index: Index, meta: Meta): BundleData {
  return fromBundle(bundleParts(index, meta));
}

/** The summaries of the bundle again, parsed: for the build and the tests, never for the Worker. */
export function summariesOf(data: BundleData): Summary[] {
  const decoder = new TextDecoder();
  return data.rows.map((row) => JSON.parse(decoder.decode(data.summary(row))) as Summary);
}
