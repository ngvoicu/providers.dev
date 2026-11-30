// The build's check of Devin's models page (src/core/devin-check.ts): fetch the page, read the Devin entries just built
// (data/published/), compare, and say what it found: in the build's log (a warning per line), and in a Publish run as
// a "Devin page" section of the job summary (GITHUB_STEP_SUMMARY) and a GitHub Actions warning per line. It never fails
// the build, stores nothing and changes nothing that is published: a page that cannot be fetched or read is one
// "unreadable" line, and the build goes on.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { checkDevin, devinCheckSummary, devinCheckWarnings, DevinCheckFile, PublishedDevinEntry, type DevinCheckResult } from "../../src/core/devin-check.ts";
import { DEVIN_PAGE_URL, DevinPageError, parseDevinPage, type DevinPage } from "../../src/core/devin-page.ts";

/** A page larger than this is not read (the page is about 0.7 MB). */
export const DEVIN_MAX_BYTES = 8 * 1024 * 1024;
/** The request and the whole body must be done within this. */
export const DEVIN_TIMEOUT_MS = 30_000;
/** What the check knows beyond what is published. */
export const DEVIN_CHECK_FILE = join("authored", "devin-page-check.yaml");
/** The Devin entries as built by `npm run data`. */
export const DEVIN_BUILT = join("published", "site", "data", "provider-models", "devin.json");

/** The page, fetched and read; or why not, in one line. */
export async function readDevinPage(fetcher: typeof fetch, timeoutMs = DEVIN_TIMEOUT_MS): Promise<{ page: DevinPage } | { error: string }> {
  let body: string;
  try {
    const response = await fetcher(DEVIN_PAGE_URL, { headers: { Accept: "text/html", "User-Agent": "providers.dev build" }, signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return { error: `the page answered HTTP ${response.status}` };
    if (Number(response.headers.get("content-length") ?? "0") > DEVIN_MAX_BYTES) return { error: `the page is larger than ${DEVIN_MAX_BYTES / 1024 / 1024} MB` };
    body = await response.text();
  } catch (error) {
    return { error: `the page could not be fetched (${error instanceof Error ? error.message : String(error)})`.slice(0, 300) };
  }
  if (body.length > DEVIN_MAX_BYTES) return { error: `the page is larger than ${DEVIN_MAX_BYTES / 1024 / 1024} MB` };
  try {
    return { page: parseDevinPage(body) };
  } catch (error) {
    if (error instanceof DevinPageError) return { error: error.message };
    return { error: `the page could not be read (${error instanceof Error ? error.message : String(error)})`.slice(0, 300) };
  }
}

/** The built Devin entries and the check file; or why not. */
export function loadDevinCheckInputs(dataDir: string): { published: Record<string, PublishedDevinEntry>; known: DevinCheckFile } | { error: string } {
  const builtPath = join(dataDir, DEVIN_BUILT);
  if (!existsSync(builtPath)) return { error: `providers.dev's Devin entries are not built (${DEVIN_BUILT}; run npm run data)` };
  const built = z.record(z.string(), PublishedDevinEntry).safeParse(JSON.parse(readFileSync(builtPath, "utf8")));
  if (!built.success) return { error: `providers.dev's built Devin entries do not read (${built.error.issues[0]?.path.join(".")}: ${built.error.issues[0]?.message})` };
  const known = DevinCheckFile.safeParse(parseYaml(readFileSync(join(dataDir, DEVIN_CHECK_FILE), "utf8")));
  if (!known.success) return { error: `data/${DEVIN_CHECK_FILE} does not read (${known.error.issues[0]?.path.join(".")}: ${known.error.issues[0]?.message})` };
  return { published: built.data, known: known.data };
}

/** A line for a GitHub Actions workflow command: its data escaped. */
const escapeData = (text: string): string => text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");

/**
 * The check, as the build runs it: never throws. Writes the job summary's section where `env.GITHUB_STEP_SUMMARY`
 * names a file, and GitHub Actions warnings where `env.GITHUB_ACTIONS` is "true"; a warning line in the log otherwise.
 */
export async function runDevinCheck(options: { dataDir: string; fetch: typeof fetch; env?: NodeJS.ProcessEnv; log?: (line: string) => void; timeoutMs?: number }): Promise<DevinCheckResult> {
  const env = options.env ?? {};
  const log = options.log ?? console.log;
  let result: DevinCheckResult;
  try {
    const inputs = loadDevinCheckInputs(options.dataDir);
    if ("error" in inputs) result = { status: "unreadable", unreadable: [inputs.error], differences: [], checked: 0, as_of: null };
    else {
      const read = await readDevinPage(options.fetch, options.timeoutMs);
      result = "page" in read ? checkDevin({ page: read.page, ...inputs }) : checkDevin({ page: null, error: read.error, ...inputs });
    }
  } catch (error) {
    result = { status: "unreadable", unreadable: [`the check failed (${error instanceof Error ? error.message : String(error)})`], differences: [], checked: 0, as_of: null };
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
