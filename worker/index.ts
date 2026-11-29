// The Worker of providers.dev: siteWorker (worker/app.ts) over the index in its bundle (worker/bundle.ts).
import { bundle } from "./bundle.ts";
import { siteWorker } from "./app.ts";

export { canonicalLocation } from "./app.ts";
export default siteWorker(() => bundle);
