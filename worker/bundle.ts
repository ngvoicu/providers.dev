// The index of the publication in the Worker's own bundle (src/core/bundle.ts), written by `npm run data` into
// worker/generated/ and imported as modules: the summaries as bytes (a Data module, never parsed), the others as
// text, parsed here once, when the isolate starts. Wrangler's default module rules make a `.bin` file Data and a `.txt`
// file Text.
import { fromBundle, type BundleData } from "../src/core/bundle.ts";
import exports from "./generated/exports.txt";
import meta from "./generated/meta.txt";
import models from "./generated/models.txt";
import providers from "./generated/providers.txt";
import rows from "./generated/rows.txt";
import summaries from "./generated/summaries.bin";

export const bundle: BundleData = fromBundle({ meta, rows, providers, models, exports, summaries: new Uint8Array(summaries) });
