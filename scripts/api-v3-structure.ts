// Run deliberately when the v3 wire structure changes. The test compares the record with the published document.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./lib/files.ts";
import { v3Structure } from "./lib/openapi-v3.ts";
import { openapi } from "../src/core/v3/openapi.ts";

writeFileSync(join(ROOT, "structure/api-v3.json"), `${JSON.stringify(v3Structure(openapi()), null, 2)}\n`);
