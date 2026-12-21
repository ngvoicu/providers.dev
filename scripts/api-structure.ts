// Write the recorded structure of /api/v3 (structure/api-v3.json) from the generated OpenAPI 3.1 document.
// Run deliberately after an intentional change of API structure: `npm run structure:update`.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openapi as v3Openapi } from "../src/core/v3/openapi.ts";
import { ROOT } from "./lib/files.ts";
import { v3Structure, validateV3Openapi } from "./lib/openapi-v3.ts";

const record = join(ROOT, "structure", "api-v3.json");
const document = v3Openapi();
await validateV3Openapi(document);
const text = `${JSON.stringify(v3Structure(document), null, 2)}\n`;
const before = existsSync(record) ? readFileSync(record, "utf8") : null;
if (before === text) console.log(`structure/api-v3.json: unchanged (API ${document.info.version})`);
else {
  writeFileSync(record, text);
  console.log(`structure/api-v3.json: written (API ${document.info.version}). Commit it with the change.`);
}
