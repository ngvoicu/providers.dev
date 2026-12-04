// The Worker of providers.dev: siteWorker (worker/app.ts) over the index in its bundle (worker/bundle.ts).
import { bundle } from "./bundle.ts";
import { siteWorker } from "./app.ts";
import { readingDirectory } from "../src/core/v2/api.ts";
import v2Index from "./generated/v2-index.txt";
import v2Meta from "./generated/v2-meta.txt";

export { canonicalLocation } from "./app.ts";
const directory = readingDirectory(v2Meta, v2Index);
// Compile the browse index during isolate startup, outside the per-request CPU budget.
try {
  directory.catalog(bundle);
} catch (error) {
  // The v2 handler reports an incomplete snapshot. The existing v1 bundle can still serve requests.
  console.error("The v2 browse index could not be loaded.", error);
}
export default siteWorker(() => bundle, directory);
