// The Worker of providers.dev: siteWorker (worker/app.ts) over the unified index in worker/generated/index.txt.
import { data } from "./bundle.ts";
import { siteWorker } from "./app.ts";
import { readingDirectory } from "../src/core/v3/api.ts";
import workerIndex from "./generated/index.txt";
import v3Meta from "./generated/v3-meta.txt";

export { canonicalLocation } from "./app.ts";
const directory = readingDirectory(v3Meta, workerIndex);
// Decode the unified browse index during isolate startup, outside the per-request CPU budget. Without it the entries
// answer 503 until a valid publication is deployed.
if (!directory.catalog()) console.error("The v3 browse index could not be loaded.");
export default siteWorker(() => data, directory);
