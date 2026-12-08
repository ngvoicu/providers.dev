// The Worker of providers.dev: siteWorker (worker/app.ts) over the unified index in worker/generated/index.txt.
import { bundle } from "./bundle.ts";
import { siteWorker } from "./app.ts";
import { readingDirectory } from "../src/core/v2/api.ts";
import workerIndex from "./generated/index.txt";
import v2Meta from "./generated/v2-meta.txt";

export { canonicalLocation } from "./app.ts";
const directory = readingDirectory(v2Meta, workerIndex);
// Decode the unified browse index during isolate startup, outside the per-request CPU budget.
try {
  directory.catalog(bundle);
} catch (error) {
  // The v2 handler reports an incomplete snapshot until a valid publication is loaded.
  console.error("The v2 browse index could not be loaded.", error);
}
export default siteWorker(() => bundle, directory);
