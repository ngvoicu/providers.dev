// The file count of a build (docs/design/static-at-deploy.md, "The file count"). Cloudflare takes at most 20,000 files
// per version of a Worker on the Free plan. The count is of the files a deploy would upload: every file under dist/
// but the three Wrangler reads and does not upload (.assetsignore, _headers, _redirects) and what .assetsignore names.
// Each run states the count; from FILES_WARN it warns, and at FILES_STOP the build fails, before any test or deploy.
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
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

/** The size of the Worker's bundle, as Wrangler would upload it: bytes, and gzipped. */
export interface BundleSize { bytes: number; gzip: number }
/** Cloudflare's limit of a Worker's size, uncompressed, on Free and Paid alike (docs/design/static-at-deploy.md, section 3). */
export const BUNDLE_LIMIT = 64 * 1024 * 1024;
/** Warning threshold for the uncompressed Worker bundle: 56 MiB (57,344 KiB), before Cloudflare's 64 MiB ceiling. */
export const BUNDLE_WARN = 56 * 1024 * 1024;
const kib = (bytes: number): string => `${n(Math.round(bytes / 1024))} KiB`;
export function bundleSaid(bundle: BundleSize | string): string {
  return typeof bundle === "string" ? `not measured (${bundle})` : `${kib(bundle.bytes)} of ${n(BUNDLE_LIMIT / 1024)} (${kib(bundle.gzip)} gzipped)`;
}
export function bundleVerdictOf(bytes: number): "ok" | "warn" {
  return bytes >= BUNDLE_WARN ? "warn" : "ok";
}
/** The warning from BUNDLE_WARN, as a GitHub workflow command. */
export function bundleWarningCommand(bundle: BundleSize): string {
  return `::warning title=Worker bundle::${kib(bundle.bytes)} of ${n(BUNDLE_LIMIT / 1024)} KiB (${kib(bundle.gzip)} gzipped). Warning from ${n(BUNDLE_WARN / 1024)} KiB.`;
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
