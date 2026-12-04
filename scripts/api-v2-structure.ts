// Run deliberately when the v2 wire structure changes. The test compares the record with the published document.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./lib/files.ts";
import { v2Structure } from "./lib/openapi-v2.ts";
import { openapi } from "../src/core/v2/openapi.ts";

writeFileSync(join(ROOT, "structure/api-v2.json"), `${JSON.stringify(v2Structure(openapi()), null, 2)}\n`);
