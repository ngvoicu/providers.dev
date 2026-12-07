// The minimal publication metadata and filter index in the Worker's own bundle (src/core/bundle.ts), written by
// `npm run data` into worker/generated/ and imported as Text modules once when the isolate starts. Legacy v1 summary
// bytes, canonical models and gzip export frames stay out of the Worker bundle now that API v1 is retired.
import { fromBundle, type BundleData } from "../src/core/bundle.ts";
import meta from "./generated/meta.txt";
import providers from "./generated/providers.txt";
import rows from "./generated/rows.txt";

export const bundle: BundleData = fromBundle({
  meta,
  rows,
  providers,
  models: "[]",
  exports: "{}",
  summaries: new Uint8Array(0),
});
