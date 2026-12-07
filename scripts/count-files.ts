// node scripts/count-files.ts: the last step of `npm run build`, so it runs in Publish, in Check and on a laptop alike.
// It states the number of files a deploy would upload and the size of the Worker's bundle, in the log and, on GitHub,
// in the run's summary; it warns from FILES_WARN and fails the build at FILES_STOP (scripts/lib/count-files.ts).
// `--dist <folder>` counts another folder; `--no-bundle` leaves the bundle out (the tests use both).
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { BUNDLE_WARN, bundleSaid, bundleVerdictOf, bundleWarningCommand, countFiles, countLine, countSummary, largestTwinPack, stopMessage, twinPackWarningCommand, verdictOf, warningCommand, type BundleSize } from "./lib/count-files.ts";
import { ROOT } from "./lib/files.ts";
import { uncoveredFiles, uncoveredMessage } from "./lib/worker-first.ts";
import { TWIN_PACK_WARN } from "../src/core/twin-packs.ts";

const at = process.argv.indexOf("--dist");
const dist = at > 0 ? process.argv[at + 1]! : join(ROOT, "dist");

/**
 * The Worker as Wrangler bundles it for a deploy, measured from a dry run that uploads nothing: its code and the
 * modules beside it (the index in its bundle, worker/generated/), as Cloudflare counts them against 64 MiB.
 */
function bundle(): BundleSize | string {
  if (process.argv.includes("--no-bundle")) return "left out of this run";
  const out = mkdtempSync(join(tmpdir(), "providers-dev-bundle-"));
  try {
    const run = spawnSync("npx", ["wrangler", "deploy", "--dry-run", "--outdir", out], { cwd: ROOT, encoding: "utf8", timeout: 120_000 });
    if (run.status !== 0) return "the dry run of wrangler deploy failed";
    const modules = readdirSync(out).filter((name) => name !== "README.md" && !name.endsWith(".map")).map((name) => readFileSync(join(out, name)));
    return { bytes: modules.reduce((sum, module) => sum + module.length, 0), gzip: modules.reduce((sum, module) => sum + gzipSync(module).length, 0) };
  } catch (error) {
    return error instanceof Error ? error.message.split("\n")[0]! : String(error);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

const count = countFiles(dist);
const largestPack = largestTwinPack(dist);
const size = verdictOf(count.total) === "stop" ? "not measured: the build stops" : bundle();
console.log(countLine(count, size, largestPack));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, countSummary(count, size, largestPack));
if (typeof size !== "string" && bundleVerdictOf(size.bytes) === "warn") {
  console.log(bundleWarningCommand(size));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n> Warning: the Worker's bundle is ${bundleSaid(size)} (warning from ${(BUNDLE_WARN / 1024).toLocaleString("en-US")} KiB).\n`);
}
if (largestPack !== null && largestPack >= TWIN_PACK_WARN) console.log(twinPackWarningCommand(largestPack));
const verdict = verdictOf(count.total);
if (verdict === "warn") console.log(warningCommand(count.total));
if (verdict === "stop") {
  const message = stopMessage(count.total);
  // Plain in the log, and as an error annotation on GitHub.
  console.error(message);
  if (process.env.GITHUB_ACTIONS === "true") console.log(`::error title=File count::${message}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n> ${message}\n`);
  process.exitCode = 1;
}
const uncovered = uncoveredFiles(dist);
if (uncovered.length > 0) {
  const message = uncoveredMessage(uncovered);
  console.error(message);
  if (process.env.GITHUB_ACTIONS === "true") console.log(`::error title=Worker-first routing::${message}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n> ${message}\n`);
  process.exitCode = 1;
}
