// Record or check every Worker answer over one publication (docs/design/worker-bundle-reduction.md, section 9).
//
// Usage:
//   node scripts/compare-api.ts record --out <file> [--published <dir>] [--dist <dir>]
//   node scripts/compare-api.ts check --baseline <file> [--published <dir>] [--dist <dir>] [--allow <prefix>]... [--out <file>]
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { siteWorker } from "../worker/app.ts";
import { differences, distAssets, ledgerRequests, parseLedger, record, serializeLedger, type LedgerLine } from "./lib/api-ledger.ts";
import { loadWorkerBundle, placeBundle } from "./lib/bundle-files.ts";
import { DATA, ROOT } from "./lib/files.ts";

function arg(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function args(flag: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < process.argv.length - 1; i++) {
    if (process.argv[i] === flag) values.push(process.argv[i + 1]!);
  }
  return values;
}

async function runSnapshot(published: string, dist: string): Promise<LedgerLine[]> {
  const temp = mkdtempSync(join(tmpdir(), "providers-dev-ledger-"));
  const generated = join(temp, "generated");
  try {
    placeBundle(published, generated);
    const { bundle, directory } = loadWorkerBundle(generated);
    const app = siteWorker(() => bundle, directory);
    const assets = distAssets(dist);
    const requests = ledgerRequests(published, dist);
    const lines = await record({ fetch: (request) => app.fetch(request, { ASSETS: assets }) }, requests);

    // Also record 503 responses when ASSETS cannot provide a known file or returns a transient 500.
    const missingAssets = { fetch: async () => new Response(null, { status: 404 }) };
    const errorAssets = { fetch: async () => new Response(null, { status: 500 }) };
    const firstReading = requests.find((req) => /^\/api\/v3\/readings\/[^/?]+$/.test(req) && !req.includes("no-such-provider"));
    const outageTargets = ["/api/v3/openapi.json", "/api/v3/planning", ...(firstReading ? [firstReading] : [])];
    const missingLines = await record(
      { fetch: (request) => app.fetch(request, { ASSETS: missingAssets }) },
      outageTargets,
      { conditional: false },
    );
    for (const line of missingLines) lines.push({ ...line, request: `${line.request} [missing-asset]` });
    const errorLines = await record(
      { fetch: (request) => app.fetch(request, { ASSETS: errorAssets }) },
      ["/api/v3/openapi.json"],
      { conditional: false },
    );
    for (const line of errorLines) lines.push({ ...line, request: `${line.request} [error-asset]` });
    return lines;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

const command = process.argv[2];
const published = arg("--published") ?? join(DATA, "published");
const dist = arg("--dist") ?? join(ROOT, "dist");
const out = arg("--out");

if (command !== "record" && command !== "check") {
  console.error("Usage: node scripts/compare-api.ts <record|check> [--out <file>] [--baseline <file>] [--published <dir>] [--dist <dir>] [--allow <prefix>]...");
  process.exit(2);
}

const started = performance.now();
const actual = await runSnapshot(published, dist);
const elapsed = ((performance.now() - started) / 1000).toFixed(2);

if (out) {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, serializeLedger(actual), "utf8");
}

if (command === "record") {
  if (!out) {
    console.error("record requires --out <file>.");
    process.exit(2);
  }
  console.log(`Recorded ${actual.length.toLocaleString("en-US")} responses to ${out} in ${elapsed}s.`);
} else {
  const baselinePath = arg("--baseline");
  if (!baselinePath) {
    console.error("check requires --baseline <file>.");
    process.exit(2);
  }
  const allowed = args("--allow");
  const expected = parseLedger(readFileSync(baselinePath, "utf8"));
  const diffs = differences(expected, actual, allowed);
  const allowNote = allowed.length > 0 ? ` (allowing ${allowed.join(", ")})` : "";
  if (diffs.length > 0) {
    console.error(`FAIL: ${diffs.length.toLocaleString("en-US")} difference(s) across ${expected.length.toLocaleString("en-US")} baseline vs ${actual.length.toLocaleString("en-US")} current responses${allowNote} in ${elapsed}s:`);
    for (const line of diffs.slice(0, 25)) console.error(`  ${line}`);
    if (diffs.length > 25) console.error(`  … and ${diffs.length - 25} more.`);
    process.exit(1);
  }
  console.log(`OK: 0 differences across ${expected.length.toLocaleString("en-US")} baseline vs ${actual.length.toLocaleString("en-US")} current responses${allowNote} in ${elapsed}s.`);
}
