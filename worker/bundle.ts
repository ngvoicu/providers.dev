// The publication metadata, filter index, and rich Summary byte slab in the Worker's own bundle (src/core/bundle.ts),
// written by `npm run data` into worker/generated/ and imported once when the isolate starts. `summaries.bin` (Data
// module, never parsed) hydrates the internal same-origin `/_catalog/entries` table; unused legacy canonical models and
// gzip export frames stay out of the Worker bundle now that public API v1 is retired.
import { fromBundle, type BundleData } from "../src/core/bundle-read.ts";
import meta from "./generated/meta.txt";
import providers from "./generated/providers.txt";
import rows from "./generated/rows.txt";
import summaries from "./generated/summaries.bin";

export const bundle: BundleData = fromBundle({
  meta,
  rows,
  providers,
  models: "[]",
  exports: "{}",
  summaries: new Uint8Array(summaries),
});
