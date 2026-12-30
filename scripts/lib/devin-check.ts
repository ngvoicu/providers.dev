// The build's check of Devin's models page (src/core/devin-check.ts): fetch the page, read the Devin entries just built
// (data/published/), compare, persist the compact verification snapshot to data/sources/devin-page-check.json when
// readable (preserving any prior snapshot on unreadable/fetch failures), and say what it found: in the build's log (a
// warning per line), and in a Publish run as a "Devin page" section of the job summary (GITHUB_STEP_SUMMARY) and a
// GitHub Actions warning per line. It never fails the build and never alters published prices.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { checkDevinDetailed, devinCheckSummary, devinCheckWarnings, DevinCheckFile, DevinPageCheckSnapshot, mergeDevinCheckSnapshot, PublishedDevinEntry, toDevinPageCheckSnapshot, type DetailedDevinCheckResult, type DevinCheckResult } from "../../src/core/devin-check.ts";
import { DEVIN_PAGE_URL, DevinPageError, parseDevinPage, type DevinPage } from "../../src/core/devin-page.ts";
import { pretty, writeFileAtomic } from "./files.ts";
import { cancelBody, readBodyCapped, REDIRECT_STATUSES } from "./provider-docs-check.ts";
import { BUILD_FILES } from "./publication.ts";

/** A page larger than this is not read (the page is about 0.7 MB). */
export const DEVIN_MAX_BYTES = 8 * 1024 * 1024;
/** Maximum number of HTTPS redirects followed manually. */
export const DEVIN_MAX_REDIRECTS = 5;
/** The request and the whole body must be done within this. */
export const DEVIN_TIMEOUT_MS = 30_000;
/** What the check knows beyond what is published. */
export const DEVIN_CHECK_FILE = join("authored", "devin-page-check.yaml");
/** Stored verification snapshot read by the /docs/proof/ report builder (never alters published prices). */
export const DEVIN_SNAPSHOT_FILE = join("sources", "devin-page-check.json");
/** The published catalog built by `npm run data` (holds `devin.models`). */
export const DEVIN_BUILT = join("published", BUILD_FILES.catalog);

/** Safely load and validate `<dataDir>/sources/devin-page-check.json` (`null` when absent or invalid). */
export function loadDevinPageCheck(dataDir: string): DevinPageCheckSnapshot | null {
  const path = join(dataDir, DEVIN_SNAPSHOT_FILE);
  if (!existsSync(path)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
  const checked = DevinPageCheckSnapshot.safeParse(parsed);
  return checked.success ? checked.data : null;
}

/** True when the caller opted out of the live Devin page check (e.g. offline/PR builds). */
export function shouldSkipDevinCheck(env: NodeJS.ProcessEnv = process.env, argv: readonly string[] = []): boolean {
  const flag = (env.SKIP_DEVIN_CHECK ?? "").trim().toLowerCase();
  return argv.includes("--skip-devin-check") || flag === "1" || flag === "true" || flag === "yes";
}

const sizeError = (maxBytes: number): string =>
  `the page is larger than ${maxBytes % (1024 * 1024) === 0 ? `${maxBytes / (1024 * 1024)} MB` : `${maxBytes} bytes`}`;

/** The page, fetched with manual HTTPS-only redirects and a streaming byte cap; or why not, in one line. */
export async function readDevinPage(
  fetcher: typeof fetch,
  timeoutMs = DEVIN_TIMEOUT_MS,
  maxBytes = DEVIN_MAX_BYTES,
  maxRedirects = DEVIN_MAX_REDIRECTS,
): Promise<{ page: DevinPage } | { error: string }> {
  const signal = AbortSignal.timeout(timeoutMs);
  const visited = new Set<string>([DEVIN_PAGE_URL]);
  let currentUrl = DEVIN_PAGE_URL;
  let hops = 0;
  let response: Response;
  try {
    for (;;) {
      response = await fetcher(currentUrl, {
        headers: { Accept: "text/html", "User-Agent": "providers.dev build" },
        redirect: "manual",
        signal,
      });
      if (!REDIRECT_STATUSES.has(response.status)) break;
      const location = response.headers.get("location");
      await cancelBody(response);
      if (!location) return { error: `the page answered HTTP ${response.status} without a Location header` };
      let next: URL;
      try {
        next = new URL(location, currentUrl);
      } catch {
        return { error: "the page returned an invalid redirect URL" };
      }
      if (next.protocol !== "https:") {
        return { error: `refused redirect to unsupported protocol (${next.protocol})` };
      }
      next.hash = "";
      const nextUrl = next.toString();
      if (visited.has(nextUrl)) return { error: "redirect loop detected" };
      if (hops >= maxRedirects) return { error: `too many redirects (limit ${maxRedirects})` };
      visited.add(nextUrl);
      currentUrl = nextUrl;
      hops += 1;
    }
  } catch (error) {
    return { error: `the page could not be fetched (${error instanceof Error ? error.message : String(error)})`.slice(0, 300) };
  }
  const reportedUrl = response.url || currentUrl;
  try {
    const parsedFinal = new URL(reportedUrl);
    if (parsedFinal.protocol !== "https:") {
      await cancelBody(response);
      return { error: `refused redirect to unsupported protocol (${parsedFinal.protocol})` };
    }
  } catch {
    await cancelBody(response);
    return { error: "the page returned an invalid final URL" };
  }
  if (!response.ok) {
    await cancelBody(response);
    return { error: `the page answered HTTP ${response.status}` };
  }
  const declaredLen = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    await cancelBody(response);
    return { error: sizeError(maxBytes) };
  }
  const read = await readBodyCapped(response, maxBytes);
  if (!read.ok) {
    return { error: read.kind === "oversize" ? sizeError(maxBytes) : `the page could not be fetched (${read.message})`.slice(0, 300) };
  }
  try {
    return { page: parseDevinPage(read.body) };
  } catch (error) {
    if (error instanceof DevinPageError) return { error: error.message };
    return { error: `the page could not be read (${error instanceof Error ? error.message : String(error)})`.slice(0, 300) };
  }
}

/** The built Devin entries and the check file; or why not. */
export function loadDevinCheckInputs(dataDir: string): { published: Record<string, PublishedDevinEntry>; known: DevinCheckFile } | { error: string } {
  const builtPath = join(dataDir, DEVIN_BUILT);
  if (!existsSync(builtPath)) return { error: `providers.dev's Devin entries are not built (${DEVIN_BUILT}; run npm run data)` };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(builtPath, "utf8"));
  } catch (error) {
    return { error: `providers.dev's built catalog is not valid JSON (${error instanceof Error ? error.message : String(error)})` };
  }
  const models = typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, { models?: unknown }>).devin?.models
    : undefined;
  const built = z.record(z.string(), PublishedDevinEntry).safeParse(models);
  if (!built.success) return { error: `providers.dev's built Devin entries do not read (${built.error.issues[0]?.path.join(".")}: ${built.error.issues[0]?.message})` };
  const known = DevinCheckFile.safeParse(parseYaml(readFileSync(join(dataDir, DEVIN_CHECK_FILE), "utf8")));
  if (!known.success) return { error: `data/${DEVIN_CHECK_FILE} does not read (${known.error.issues[0]?.path.join(".")}: ${known.error.issues[0]?.message})` };
  return { published: built.data, known: known.data };
}

/** A line for a GitHub Actions workflow command: its data escaped. */
const escapeData = (text: string): string => text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");

/**
 * The check, as the build runs it: never throws. Persists `data/sources/devin-page-check.json` when readable
 * (`matches` or `differs`, unless `write: false`), preserving any previous valid snapshot when `unreadable`. Writes
 * the job summary's section where `env.GITHUB_STEP_SUMMARY` names a file, and GitHub Actions warnings where
 * `env.GITHUB_ACTIONS` is "true"; a warning line in the log otherwise.
 */
export async function runDevinCheck(options: {
  dataDir: string;
  fetch: typeof fetch;
  env?: NodeJS.ProcessEnv;
  log?: (line: string) => void;
  timeoutMs?: number;
  now?: () => Date;
  write?: boolean;
  force?: boolean;
}): Promise<DevinCheckResult> {
  const env = options.env ?? {};
  const log = options.log ?? console.log;
  const emptyUnreadable = (message: string): DetailedDevinCheckResult => ({
    result: { status: "unreadable", unreadable: [message], differences: [], checked: 0, as_of: null },
    matched_ids: [],
    matched_prices: {},
    entry_differences: [],
  });
  let detailed: DetailedDevinCheckResult;
  try {
    const inputs = loadDevinCheckInputs(options.dataDir);
    if ("error" in inputs) detailed = emptyUnreadable(inputs.error);
    else {
      const read = await readDevinPage(options.fetch, options.timeoutMs);
      detailed = "page" in read ? checkDevinDetailed({ page: read.page, ...inputs }) : checkDevinDetailed({ page: null, error: read.error, ...inputs });
    }
  } catch (error) {
    detailed = emptyUnreadable(`the check failed (${error instanceof Error ? error.message : String(error)})`);
  }
  const { result } = detailed;
  if (options.write !== false) {
    try {
      const today = (options.now ?? (() => new Date()))().toISOString().slice(0, 10);
      const fresh = toDevinPageCheckSnapshot(detailed, today);
      const previous = loadDevinPageCheck(options.dataDir) ?? undefined;
      const { snapshot, changed } = mergeDevinCheckSnapshot(previous, fresh, { force: options.force });
      const snapshotPath = join(options.dataDir, DEVIN_SNAPSHOT_FILE);
      if (snapshot !== undefined && (changed || !existsSync(snapshotPath))) {
        writeFileAtomic(snapshotPath, pretty(snapshot));
      }
    } catch (error) {
      log(`warning: [devin-page] could not save ${DEVIN_SNAPSHOT_FILE} (${error instanceof Error ? error.message : String(error)})`);
    }
  }
  const warnings = devinCheckWarnings(result);
  log(`Devin page: ${result.status}${result.status === "matches" ? ` (${result.checked} entries priced from ${DEVIN_PAGE_URL})` : ""}`);
  for (const line of warnings) log(env.GITHUB_ACTIONS === "true" ? `::warning title=Devin page::${escapeData(line)}` : `warning: [devin-page] ${line}`);
  if (env.GITHUB_STEP_SUMMARY) {
    try {
      appendFileSync(env.GITHUB_STEP_SUMMARY, `${devinCheckSummary(result)}\n`);
    } catch {
      // The summary is a help, never a reason to fail the build.
    }
  }
  return result;
}
