// The publication metadata and trimmed CatalogRow byte slab in the Worker's own bundle
// (src/core/bundle-read.ts), written by `npm run data` into worker/generated/ and imported once
// when the isolate starts. Entry rows and provider headers live in the unified worker/generated/index.txt.
import { fromWorkerBundle, type BundleData } from "../src/core/bundle-read.ts";
import meta from "./generated/meta.txt";
import summaries from "./generated/summaries.bin";

export const bundle: BundleData = fromWorkerBundle({
  meta,
  summaries: new Uint8Array(summaries),
});
