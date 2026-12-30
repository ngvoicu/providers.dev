// The Worker's own data beside its index (src/core/v3/worker-data.ts): what names the publication, its notice and the
// rows of the homepage's table, written by `npm run data` into worker/generated/ and imported once when the isolate
// starts. The entries themselves are in the unified worker/generated/index.txt (worker/index.ts).
import { workerData, type WorkerData } from "../src/core/v3/worker-data.ts";
import catalog from "./generated/catalog.bin";
import publication from "./generated/publication.txt";

export const data: WorkerData = workerData(publication, new Uint8Array(catalog));
