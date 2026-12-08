// The file count of a build (docs/design/static-at-deploy.md, "The file count"). Cloudflare takes at most 20,000 files
// per version of a Worker on the Free plan. The count is of the files a deploy would upload: every file under dist/
// but the three Wrangler reads and does not upload (.assetsignore, _headers, _redirects) and what .assetsignore names.
// Each run states the count; from FILES_WARN it warns, and at FILES_STOP the build fails, before any test or deploy.
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { gzipSync } from "node:zlib";
import { PI_CACHE_KEEPER } from "../../src/core/pi-cache-keeper-site.ts";
import { PROVIMUX } from "../../src/core/provimux-site.ts";
import { TEAMVSSOLO } from "../../src/core/teamvssolo-site.ts";
import { TWIN_PACK_STOP, TWIN_PACK_WARN } from "../../src/core/twin-packs.ts";

export const FILES_LIMIT = 20_000;
export const FILES_STOP = 19_500;
export const FILES_WARN = 18_000;

/** The parts a count is stated in. */
export const PARTS = ["pages", "twins", "data", "product sites", "other"] as const;
export type Part = (typeof PARTS)[number];
export interface FileCount { total: number; parts: Record<Part, number> }

/** Files Wrangler reads from the folder and never uploads, whatever .assetsignore says. */
const NEVER_UPLOADED = ["/.assetsignore", "/_headers", "/_redirects"];
const PRODUCT_FOLDERS = [PROVIMUX, PI_CACHE_KEEPER, TEAMVSSOLO].map((site) => site.assets.replace(/^\/+|\/+$/g, ""));
/** The publication's data: the staged snapshots and their pointer, and the data folder and exports that replace them. */
const DATA_TOP = new Set(["snapshots", "data", "current.json", "api.json", "api.json.gz", "api.json.deflate"]);

/**
 * Whether a path (relative to dist/, with `/`) is left out by one line of .assetsignore, read as a .gitignore line: a
 * pattern with no slash but a final one matches a name at any depth; any other is read from the folder's top; a final
 * slash matches a folder and what is in it. A negation (`!`) is refused rather than read wrongly.
 */
export function ignoredBy(pattern: string, path: string): boolean {
  if (pattern.startsWith("!")) throw new Error(`.assetsignore: negated patterns are not read by the file count (${pattern}).`);
  const folder = pattern.endsWith("/");
  const body = pattern.replace(/\/+$/, "");
  const anchored = body.includes("/");
  const glob = anchored ? body.replace(/^\/+/, "") : `**/${body}`;
  return (!folder && matchesGlob(path, glob)) || matchesGlob(path, `${glob}/**`);
}

/** The lines of an .assetsignore that are patterns: no blank lines, no comments, trailing spaces gone. */
export function ignorePatterns(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.replace(/\s+$/, "")).filter((line) => line !== "" && !line.startsWith("#"));
}

/** Which part of the count a file is in. */
export function partOf(path: string): Part {
  const top = path.split("/")[0]!;
  if (PRODUCT_FOLDERS.includes(top)) return "product sites";
  if (DATA_TOP.has(top)) return "data";
  if (path.endsWith(".md")) return "twins";
  if (path.endsWith(".html")) return "pages";
  return "other";
}

/** The relative POSIX paths under `dist` that a deploy would upload. Rejects any symlink, because Wrangler follows symlinks via fs.stat. */
export function uploadedFiles(dist: string): string[] {
  const ignoreFile = join(dist, ".assetsignore");
  const patterns = [...NEVER_UPLOADED, ...(existsSync(ignoreFile) ? ignorePatterns(readFileSync(ignoreFile, "utf8")) : [])];
  const files: string[] = [];
  for (const name of readdirSync(dist, { recursive: true, encoding: "utf8" })) {
    const path = name.split("\\").join("/");
    const stat = lstatSync(join(dist, name));
    if (stat.isSymbolicLink()) throw new Error(`Symlink is not allowed in dist/: ${path} (Wrangler follows symlinks during asset upload).`);
    if (!stat.isFile()) continue;
    if (patterns.some((pattern) => ignoredBy(pattern, path))) continue;
    files.push(path);
  }
  return files;
}

/** The files under `dist` that a deploy would upload, in parts. Rejects any symlink under `dist`. */
export function countFiles(dist: string): FileCount {
  const parts = Object.fromEntries(PARTS.map((part) => [part, 0])) as Record<Part, number>;
  let total = 0;
  for (const path of uploadedFiles(dist)) {
    parts[partOf(path)]++;
    total++;
  }
  return { total, parts };
}

export type Verdict = "ok" | "warn" | "stop";
export function verdictOf(total: number): Verdict {
  return total >= FILES_STOP ? "stop" : total >= FILES_WARN ? "warn" : "ok";
}

const n = (value: number): string => value.toLocaleString("en-US");

/** The size of the Worker's bundle, as Wrangler would upload it: bytes, single-stream gzip, code, data, and any node_modules inputs. */
export interface BundleSize { bytes: number; gzip: number; code: number; data: number; foreign: readonly string[] }
/** Cloudflare's sole binding Worker size limit, uncompressed, on Free and Paid alike (verified 2026-12-08; 3 MiB compressed limit retired). */
export const BUNDLE_LIMIT = 64 * 1024 * 1024;
/** Warning threshold for the uncompressed Worker bundle: 56 MiB (57,344 KiB), before Cloudflare's 64 MiB ceiling. */
export const BUNDLE_WARN = 56 * 1024 * 1024;
/** Stop threshold for the uncompressed Worker bundle: 64 MiB (65,536 KiB; Cloudflare's sole binding upload limit). */
export const BUNDLE_STOP = 64 * 1024 * 1024;
/** Soft observability warning threshold for single-stream gzipped size: 1,536 KiB (never stops the build; Cloudflare retired the 3 MiB compressed limit). */
export const BUNDLE_GZIP_WARN = 1_536 * 1024;
/** Warning threshold for the Worker's bundled JS code (index.js): 96 KiB. */
export const BUNDLE_CODE_WARN = 96 * 1024;
/** Stop threshold for the Worker's bundled JS code (index.js): 128 KiB. */
export const BUNDLE_CODE_STOP = 128 * 1024;
export type BundleLevel = "ok" | "warn" | "stop";
export interface BundleLimits {
  warn: number;
  stop: number;
  gzipWarn?: number;
  gzipStop?: number;
  codeWarn?: number;
  codeStop?: number;
  allowForeign?: boolean;
}
export const BUNDLE_LIMITS: BundleLimits = {
  warn: BUNDLE_WARN,
  stop: BUNDLE_STOP,
  gzipWarn: BUNDLE_GZIP_WARN,
  codeWarn: BUNDLE_CODE_WARN,
  codeStop: BUNDLE_CODE_STOP,
  allowForeign: false,
};
const kib = (bytes: number): string => `${n(Math.round(bytes / 1024))} KiB`;
const DESIGN_REF = "(docs/design/worker-bundle-reduction.md, section 8)";

/** All modules gzipped as one stream, as Wrangler's "Total Upload" line measures them. */
export function gzipOfModules(modules: readonly Uint8Array[]): number {
  return gzipSync(Buffer.concat(modules)).length;
}

/** Metafile input keys located under `node_modules/`, POSIX-normalized and sorted. */
export function foreignInputs(metafile: { inputs?: Record<string, unknown> }): string[] {
  return Object.keys(metafile.inputs ?? {})
    .map((key) => key.split("\\").join("/"))
    .filter((key) => /(?:^|\/)node_modules\//.test(key))
    .sort();
}

/** Measure Wrangler's `--outdir` modules (and optional `--metafile`) into a `BundleSize`. */
export function measureBundleDir(outDir: string, metafilePath?: string): BundleSize {
  const names = readdirSync(outDir).filter((name) => name !== "README.md" && !name.endsWith(".map")).sort();
  const modules: Uint8Array[] = [];
  let code = 0;
  let data = 0;
  for (const name of names) {
    const bytes = readFileSync(join(outDir, name));
    modules.push(bytes);
    if (name.endsWith(".js") || name.endsWith(".mjs")) code += bytes.length;
    else data += bytes.length;
  }
  const metafile = metafilePath && existsSync(metafilePath)
    ? JSON.parse(readFileSync(metafilePath, "utf8")) as { inputs?: Record<string, unknown> }
    : {};
  return { bytes: code + data, gzip: gzipOfModules(modules), code, data, foreign: foreignInputs(metafile) };
}

export function bundleSaid(bundle: BundleSize | string): string {
  return typeof bundle === "string"
    ? `not measured (${bundle})`
    : `${kib(bundle.bytes)} of ${n(BUNDLE_LIMIT / 1024)} (${kib(bundle.gzip)} gzipped, ${kib(bundle.code)} code)`;
}

/** Evaluate every active Worker bundle gate, returning warnings, stops (each stating the owner decides), and overall level. */
export function bundleCheck(size: BundleSize, _entries = 0, limits: BundleLimits = BUNDLE_LIMITS): { level: BundleLevel; warnings: string[]; stops: string[] } {
  const warnings: string[] = [];
  const stops: string[] = [];
  if (size.bytes >= limits.stop) {
    stops.push(`This build's Worker bundle is ${kib(size.bytes)} uncompressed (stop at ${kib(limits.stop)}; Cloudflare's limit is ${kib(BUNDLE_LIMIT)} across Free and Paid). Nothing was deployed: the owner must decide whether to trim the bundle or move data out ${DESIGN_REF}.`);
  } else if (size.bytes >= limits.warn) {
    warnings.push(`${kib(size.bytes)} of ${kib(BUNDLE_LIMIT)} uncompressed (warning from ${kib(limits.warn)}; build stops at ${kib(limits.stop)}). The owner must decide how to keep room ${DESIGN_REF}.`);
  }
  if (limits.gzipStop !== undefined && size.gzip >= limits.gzipStop) {
    stops.push(`This build's Worker bundle is ${kib(size.gzip)} gzipped in one stream (internal cap at ${kib(limits.gzipStop)}; Cloudflare retired the 3 MiB compressed limit, so only ${kib(BUNDLE_LIMIT)} uncompressed is enforced at upload). Nothing was deployed: the owner must decide whether to reduce the bundle or adjust the internal cap ${DESIGN_REF}.`);
  } else if (limits.gzipWarn !== undefined && size.gzip >= limits.gzipWarn) {
    warnings.push(`${kib(size.gzip)} gzipped in one stream (soft observability warning from ${kib(limits.gzipWarn)}; Cloudflare retired the 3 MiB compressed limit — only ${kib(BUNDLE_LIMIT)} uncompressed is enforced at upload). The owner decides whether to investigate growth ${DESIGN_REF}.`);
  }
  if (limits.codeStop !== undefined && size.code >= limits.codeStop) {
    stops.push(`This build's Worker code (index.js) is ${kib(size.code)} (stop at ${kib(limits.codeStop)}). Nothing was deployed: remove unused imports or have the owner raise the code gate ${DESIGN_REF}.`);
  } else if (limits.codeWarn !== undefined && size.code >= limits.codeWarn) {
    warnings.push(`Worker code (index.js) is ${kib(size.code)} (warning from ${kib(limits.codeWarn)}; build stops at ${kib(limits.codeStop ?? limits.codeWarn)}). The owner must decide whether the extra code belongs in the Worker ${DESIGN_REF}.`);
  }
  if (limits.allowForeign === false && size.foreign.length > 0) {
    const sample = size.foreign.slice(0, 5).join(", ");
    const more = size.foreign.length > 5 ? ` (+${size.foreign.length - 5} more)` : "";
    stops.push(`This build's Worker bundles ${size.foreign.length} input(s) from node_modules/: ${sample}${more}. Nothing was deployed: remove the dependency from Worker imports or have the owner approve it ${DESIGN_REF}.`);
  }
  const level: BundleLevel = stops.length > 0 ? "stop" : warnings.length > 0 ? "warn" : "ok";
  return { level, warnings, stops };
}

export function bundleLevel(size: BundleSize, entries = 0, limits: BundleLimits = BUNDLE_LIMITS): BundleLevel {
  return bundleCheck(size, entries, limits).level;
}

export function bundleVerdictOf(bytes: number): BundleLevel {
  return bytes >= BUNDLE_STOP ? "stop" : bytes >= BUNDLE_WARN ? "warn" : "ok";
}

/** A Worker bundle warning as a GitHub workflow command. */
export function bundleWarningCommand(message: string): string {
  return `::warning title=Worker bundle::${message}`;
}

/** Why the build stops when Wrangler's dry run fails and `--no-bundle` was not passed. */
export function bundleFailureMessage(reason: string): string {
  return `The Worker's bundle could not be measured (${reason}). Nothing was deployed: inspect the Wrangler dry-run output or pass --no-bundle only for offline file-count checks ${DESIGN_REF}.`;
}

const TWIN_PACK_FILE = /^data\/v2\/[^/]+\/twins\/(?:0|[1-9][0-9]*)\.pack$/;

/** The size in bytes of the largest twin pack under `dist`, or null when the build wrote no packs. */
export function largestTwinPack(dist: string): number | null {
  let largest: number | null = null;
  for (const path of uploadedFiles(dist)) {
    if (!TWIN_PACK_FILE.test(path)) continue;
    const size = lstatSync(join(dist, path)).size;
    if (largest === null || size > largest) largest = size;
  }
  return largest;
}

/** The warning from TWIN_PACK_WARN, as a GitHub workflow command. */
export function twinPackWarningCommand(bytes: number): string {
  return `::warning title=Twin pack size::Largest twin pack is ${kib(bytes)} (warning from ${kib(TWIN_PACK_WARN)}; build stops at ${kib(TWIN_PACK_STOP)} — raise TWIN_PACKS).`;
}

/** The line every run writes. */
export function countLine(count: FileCount, bundle: BundleSize | string, largestPack?: number | null): string {
  const parts = PARTS.map((part) => `${part} ${n(count.parts[part])}`).join(", ");
  const pack = largestPack !== undefined && largestPack !== null ? ` Largest twin pack: ${kib(largestPack)}.` : "";
  return `File count: ${n(count.total)} files of ${n(FILES_LIMIT)}, ${n(FILES_LIMIT - count.total)} left (${parts}). The Worker's bundle: ${bundleSaid(bundle)}.${pack}`;
}

/** The run's summary on GitHub, as markdown. */
export function countSummary(count: FileCount, bundle: BundleSize | string, largestPack?: number | null): string {
  const rows = PARTS.map((part) => `| ${part[0]!.toUpperCase()}${part.slice(1)} | ${n(count.parts[part])} |`);
  return [
    "### File count",
    "",
    `**${n(count.total)} files** of Cloudflare's ${n(FILES_LIMIT)} per deploy: ${n(FILES_LIMIT - count.total)} left. A warning from ${n(FILES_WARN)}; the build stops at ${n(FILES_STOP)}.`,
    "",
    "| Part | Files |",
    "|---|---:|",
    ...rows,
    `| **Total** | **${n(count.total)}** |`,
    "",
    `The Worker's bundle: ${bundleSaid(bundle)}.`,
    ...(largestPack !== undefined && largestPack !== null ? [`Largest twin pack: ${kib(largestPack)}.`] : []),
    "",
  ].join("\n");
}

/** The warning from FILES_WARN, as a GitHub workflow command. */
export function warningCommand(total: number): string {
  return `::warning title=File count::${n(total)} files of ${n(FILES_LIMIT)}. The build stops at ${n(FILES_STOP)}.`;
}

/** Why the build stops at FILES_STOP: plain words, the count, and that the owner decides. */
export function stopMessage(total: number): string {
  return `This build has ${n(total)} files. Cloudflare's Free plan takes ${n(FILES_LIMIT)} per deploy, and this build stops at ${n(FILES_STOP)}. Nothing was deployed: the live site stays as it is. The owner must decide what to do (docs/design/static-at-deploy.md, "The file count").`;
}
