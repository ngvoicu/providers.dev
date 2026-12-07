// Write the recorded structure of /api/v2 (structure/api-v2.json) from the generated OpenAPI 3.1 document.
// Run deliberately after an intentional change of API structure: `npm run structure:update`.
// Pass `--v1` to update the frozen internal /api/v1 record (structure/api-v1.json) checked against structure/api-v1-1.0.0.json.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { openapi as v1Openapi } from "../src/core/openapi.ts";
import { openapi as v2Openapi } from "../src/core/v2/openapi.ts";
import { apiStructure, BASELINE_ABOUT, breaksMessage, readRecord, RECORD_ABOUT, recordFile, structureBreaks } from "./lib/api-structure.ts";
import { ROOT } from "./lib/files.ts";
import { v2Structure, validateV2Openapi } from "./lib/openapi-v2.ts";

if (process.argv.includes("--v1")) {
  const record = join(ROOT, "structure", "api-v1.json");
  const baseline = join(ROOT, "structure", "api-v1-1.0.0.json");
  const document = v1Openapi();
  const structure = apiStructure(document);
  const before = existsSync(record) ? readFileSync(record, "utf8") : null;
  const text = recordFile(structure, RECORD_ABOUT);
  if (before === text) console.log("structure/api-v1.json: unchanged");
  else {
    writeFileSync(record, text);
    console.log("structure/api-v1.json: written. Commit it with the change.");
  }
  if (!existsSync(baseline)) {
    console.log(`structure/api-v1-1.0.0.json is missing. It is written once, by hand, as a copy of the record at 1.0.0 (${BASELINE_ABOUT})`);
    process.exit(1);
  }
  const old = readRecord(readFileSync(baseline, "utf8"));
  const breaks = structureBreaks(old, structure);
  if (breaks.length) {
    console.error(breaksMessage(breaks));
    process.exit(1);
  }
  const version = (document.info as { version: string }).version;
  if (!isDeepStrictEqual(old, structure)) {
    console.log(`The structure has grown beyond 1.0.0. The version is ${version}: a release that adds something takes a minor step (1.1.0, 1.2.0, ...) in src/core/openapi.ts.`);
  }
} else {
  const record = join(ROOT, "structure", "api-v2.json");
  const document = v2Openapi();
  await validateV2Openapi(document);
  const text = `${JSON.stringify(v2Structure(document), null, 2)}\n`;
  const before = existsSync(record) ? readFileSync(record, "utf8") : null;
  if (before === text) console.log(`structure/api-v2.json: unchanged (API ${document.info.version})`);
  else {
    writeFileSync(record, text);
    console.log(`structure/api-v2.json: written (API ${document.info.version}). Commit it with the change.`);
  }
}
