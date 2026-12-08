// node scripts/count-files.ts: the last step of `npm run build`, so it runs in Publish, in Check and on a laptop alike.
// It states the number of files a deploy would upload and the size of the Worker's bundle (uncompressed, one-stream
// gzip, code, and metafile inputs), in the log and, on GitHub, in the run's summary; it warns and stops on the gates
// in scripts/lib/count-files.ts. `--dist <folder>` counts another folder; `--no-bundle` leaves the bundle out.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundleCheck, bundleWarningCommand, countFiles, countLine, countSummary, largestTwinPack, measureBundleDir, stopMessage, twinPackWarningCommand, verdictOf, warningCommand, type BundleSize } from "./lib/count-files.ts";
import { ROOT } from "./lib/files.ts";
import { uncoveredFiles, uncoveredMessage } from "./lib/worker-first.ts";
import { TWIN_PACK_WARN } from "../src/core/twin-packs.ts";

const at = process.argv.indexOf("--dist");
const dist = at > 0 ? process.argv[at + 1]! : join(ROOT, "dist");

/** The entry count of the current publication, or 0 when no published v2 meta is present. */
function publishedEntries(): number {
  const file = join(ROOT, "data", "published", "v2", "meta.json");
  if (!existsSync(file)) return 0;
  try {
    const meta = JSON.parse(readFileSync(file, "utf8")) as { counts?: { entries?: number } };
    return typeof meta.counts?.entries === "number" ? meta.counts.entries : 0;
  } catch {
    return 0;
  }
}

/**
 * The Worker as Wrangler bundles it for a deploy, measured from a dry run that uploads nothing: its code, its data
 * modules (worker/generated/), single-stream gzip, and esbuild metafile inputs.
 */
function bundle(): BundleSize | string {
  if (process.argv.includes("--no-bundle")) return "left out of this run";
  const work = mkdtempSync(join(tmpdir(), "providers-dev-bundle-"));
  const out = join(work, "out");
  const metafile = join(work, "meta.json");
  try {
    const run = spawnSync("npx", ["wrangler", "deploy", "--dry-run", "--outdir", out, "--metafile", metafile], {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 120_000,
      env: { ...process.env, WRANGLER_SEND_METRICS: process.env.WRANGLER_SEND_METRICS ?? "false" },
    });
    if (run.status !== 0) return "the dry run of wrangler deploy failed";
    return measureBundleDir(out, metafile);
  } catch (error) {
    return error instanceof Error ? error.message.split("\n")[0]! : String(error);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const count = countFiles(dist);
const largestPack = largestTwinPack(dist);
const size = verdictOf(count.total) === "stop" ? "not measured: the build stops" : bundle();
console.log(countLine(count, size, largestPack));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, countSummary(count, size, largestPack));
if (typeof size !== "string") {
  const check = bundleCheck(size, publishedEntries());
  for (const warning of check.warnings) {
    console.log(bundleWarningCommand(warning));
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n> Warning: ${warning}\n`);
  }
  for (const stop of check.stops) {
    console.error(stop);
    if (process.env.GITHUB_ACTIONS === "true") console.log(`::error title=Worker bundle::${stop}`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n> ${stop}\n`);
    process.exitCode = 1;
  }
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
