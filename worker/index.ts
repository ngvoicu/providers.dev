// The Worker of providers.dev: siteWorker (worker/app.ts) over the index in its bundle (worker/bundle.ts).
import { bundle } from "./bundle.ts";
import { siteWorker } from "./app.ts";
import { readingDirectory } from "../src/core/v2/api.ts";
import v2Meta from "./generated/v2-meta.txt";

export { canonicalLocation } from "./app.ts";
export default siteWorker(() => bundle, readingDirectory(v2Meta));
