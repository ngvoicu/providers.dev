// Live-page checker IO layer for `data/authored/provider-docs/*.yaml` (docs/design/provider-docs-source.md,
// section 4, tasks A2 & A3). Prefers clean `.md` URLs (`<url>.md`), falls back once to HTML when `.md` returns
// 404/406, never retries or bypasses anti-bot/CAPTCHA challenges, and never fails a build or deploy on transient
// network/HTTP errors.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  mergeDocsCheckFile,
  parseDocsYaml,
  ProviderDocsCheckFile,
  ProviderDocsFile,
  type PageOutcome,
  type PageStatus,
  type ProviderDocsPageCheck,
  type ProviderDocsSetCheck,
} from "../../src/core/provider-docs.ts";
import { canonicalDocUrl, detectBotChallenge, type FetchedDocPage } from "../../src/core/provider-docs/page-text.ts";
import { checkProviderDocsSet, supportsProviderDocsSet } from "../../src/core/provider-docs/anthropic.ts";
import { checkOpenAiDocsSet, supportsOpenAiDocsSet } from "../../src/core/provider-docs/openai.ts";
import { checkGoogleDocsSet } from "../../src/core/provider-docs/google.ts";
import { checkTableDocsSet, tableDocsSets } from "../../src/core/provider-docs/model-tables.ts";
import { pretty, sha256, writeFileAtomic } from "./files.ts";

const isSupportedDocsSet = (file: ProviderDocsFile): boolean =>
  supportsProviderDocsSet(file) || supportsOpenAiDocsSet(file) || file.id === "google-docs" || tableDocsSets.has(file.id);

const checkDocsSet = (input: {
  file: ProviderDocsFile;
  fetched: Readonly<Record<string, FetchedDocPage>>;
  today: string;
}): ProviderDocsSetCheck => {
  if (input.file.id === "google-docs") return checkGoogleDocsSet(input);
  if (tableDocsSets.has(input.file.id)) return checkTableDocsSet(input);
  return supportsOpenAiDocsSet(input.file) ? checkOpenAiDocsSet(input) : checkProviderDocsSet(input);
};

/** Refuse doc responses above 4 MB (prompt-caching.md is ~156 KB). */
export const DOCS_MAX_BYTES = 4 * 1024 * 1024;
/** Maximum `https:` redirects followed manually per request. */
export const DOCS_MAX_REDIRECTS = 5;
/** Request + body read timeout per page. */
export const DOCS_TIMEOUT_MS = 20_000;
/** Polite, honest User-Agent (never spoofs a browser). */
export const DOCS_USER_AGENT = "providers.dev/check-docs (+https://providers.dev)";
/** Stored check snapshot (committed only when state or weekly confirmation changes). */
export const DOCS_CHECK_FILE = join("sources", "provider-docs.json");
/** Latest run metadata (checked_at + latest content hashes; not a commit trigger by itself). */
export const DOCS_CHECK_META_FILE = join("sources", "provider-docs.meta.json");

export interface ProviderDocsMetaFile {
  schema: 1;
  checked_at: string;
  sets: Record<
    string,
    {
      checked_at: string;
      pages: Record<
        string,
        {
          url: string;
          fetch_url: string;
          final_url: string | null;
          redirected: boolean;
          http_status: number | null;
          content_type: string | null;
          format: "markdown" | "html" | null;
          content_sha256: string | null;
          status: PageStatus;
          outcome: PageOutcome;
          matched_facts: number;
          total_facts: number;
        }
      >;
    }
  >;
}

export interface FetchDocOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  userAgent?: string;
  preferMarkdown?: boolean;
}

const markdownUrlOf = (url: string): string => {
  const parsed = new URL(url);
  parsed.hash = "";
  if (!parsed.pathname.endsWith(".md")) {
    parsed.pathname = `${parsed.pathname.replace(/\/+$/, "")}.md`;
  }
  return parsed.toString();
};

const shortContentType = (raw: string | null): string | null => {
  if (!raw) return null;
  const trimmed = raw.trim();
  return trimmed.length > 120 ? trimmed.slice(0, 120) : trimmed;
};

export const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Ignore stream cancel errors on rejected or redirected responses.
  }
}

export async function readBodyCapped(
  response: Response,
  maxBytes: number,
): Promise<{ ok: true; body: string } | { ok: false; kind: "oversize"; bytes: number } | { ok: false; kind: "error"; message: string }> {
  if (!response.body) return { ok: true, body: "" };
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let totalBytes = 0;
  let body = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // Ignore cancel errors once the byte cap is enforced.
        }
        return { ok: false, kind: "oversize", bytes: totalBytes };
      }
      body += decoder.decode(value, { stream: true });
    }
    body += decoder.decode();
    return { ok: true, body };
  } catch (error) {
    try {
      await reader.cancel();
    } catch {
      // Ignore cancel errors after a read failure.
    }
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    return { ok: false, kind: "error", message };
  } finally {
    reader.releaseLock();
  }
}

async function readOnce(
  requestUrl: string,
  expectedFormat: "markdown" | "html",
  fetcher: typeof fetch,
  timeoutMs: number,
  maxBytes: number,
  maxRedirects: number,
  userAgent: string,
): Promise<FetchedDocPage> {
  const accept =
    expectedFormat === "markdown"
      ? "text/markdown, text/plain;q=0.9, */*;q=0.1"
      : "text/html, text/markdown;q=0.9, */*;q=0.1";
  const signal = AbortSignal.timeout(timeoutMs);
  const visited = new Set<string>([requestUrl]);
  let currentUrl = requestUrl;
  let hopCount = 0;
  let redirected = false;
  let response: Response;

  for (;;) {
    try {
      response = await fetcher(currentUrl, {
        headers: { Accept: accept, "User-Agent": userAgent },
        redirect: "manual",
        signal,
      });
    } catch (error) {
      const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      const isTimeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      return {
        ok: false,
        fetchUrl: requestUrl,
        finalUrl: redirected ? currentUrl : null,
        redirected,
        httpStatus: null,
        contentType: null,
        error: isTimeout ? `request timed out after ${timeoutMs} ms` : `fetch error (${message.slice(0, 180)})`,
      };
    }

    if (!REDIRECT_STATUSES.has(response.status)) break;

    const contentType = shortContentType(response.headers.get("content-type"));
    const location = response.headers.get("location");
    await cancelBody(response);
    if (!location) {
      return {
        ok: false,
        fetchUrl: requestUrl,
        finalUrl: currentUrl,
        redirected,
        httpStatus: response.status,
        contentType,
        error: `HTTP ${response.status} (redirect missing Location header)`,
      };
    }
    let nextParsed: URL;
    try {
      nextParsed = new URL(location, currentUrl);
    } catch {
      return {
        ok: false,
        fetchUrl: requestUrl,
        finalUrl: currentUrl,
        redirected,
        httpStatus: response.status,
        contentType,
        error: "invalid redirect URL",
      };
    }
    if (nextParsed.protocol !== "https:") {
      return {
        ok: false,
        fetchUrl: requestUrl,
        finalUrl: redirected ? currentUrl : null,
        redirected,
        httpStatus: response.status,
        contentType,
        error: `refused redirect to unsupported protocol (${nextParsed.protocol})`,
      };
    }
    nextParsed.hash = "";
    const nextUrl = nextParsed.toString();
    if (visited.has(nextUrl)) {
      return {
        ok: false,
        fetchUrl: requestUrl,
        finalUrl: currentUrl,
        redirected: true,
        httpStatus: response.status,
        contentType,
        error: "redirect loop detected",
      };
    }
    if (hopCount >= maxRedirects) {
      return {
        ok: false,
        fetchUrl: requestUrl,
        finalUrl: currentUrl,
        redirected: true,
        httpStatus: response.status,
        contentType,
        error: `too many redirects (limit ${maxRedirects})`,
      };
    }
    visited.add(nextUrl);
    currentUrl = nextUrl;
    hopCount += 1;
    redirected = true;
  }

  const contentType = shortContentType(response.headers.get("content-type"));
  const reportedUrl = response.url || currentUrl;
  let finalUrlParsed: URL;
  try {
    finalUrlParsed = new URL(reportedUrl);
  } catch {
    await cancelBody(response);
    return {
      ok: false,
      fetchUrl: requestUrl,
      finalUrl: redirected ? currentUrl : null,
      redirected,
      httpStatus: response.status,
      contentType,
      error: "invalid final response URL",
    };
  }
  if (finalUrlParsed.protocol !== "https:") {
    await cancelBody(response);
    return {
      ok: false,
      fetchUrl: requestUrl,
      finalUrl: redirected ? currentUrl : null,
      redirected,
      httpStatus: response.status,
      contentType,
      error: `refused redirect to unsupported protocol (${finalUrlParsed.protocol})`,
    };
  }
  const finalUrl = reportedUrl;
  redirected = redirected || response.redirected || canonicalDocUrl(finalUrl) !== canonicalDocUrl(requestUrl);
  const declaredLen = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    await cancelBody(response);
    return {
      ok: false,
      fetchUrl: requestUrl,
      finalUrl,
      redirected,
      httpStatus: response.status,
      contentType,
      error: `response exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit (Content-Length: ${declaredLen})`,
    };
  }

  const read = await readBodyCapped(response, maxBytes);
  if (!read.ok) {
    return {
      ok: false,
      fetchUrl: requestUrl,
      finalUrl,
      redirected,
      httpStatus: response.status,
      contentType,
      error:
        read.kind === "oversize"
          ? `response exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit (${read.bytes} bytes)`
          : `body read failed (${read.message.slice(0, 180)})`,
    };
  }
  const body = read.body;

  const challenge = detectBotChallenge(body, response.headers);
  if (!response.ok) {
    return {
      ok: false,
      fetchUrl: requestUrl,
      finalUrl,
      redirected,
      httpStatus: response.status,
      contentType,
      ...(challenge ? { botBlocked: true } : {}),
      error: challenge ? `HTTP ${response.status} (${challenge})` : `HTTP ${response.status}`,
    };
  }

  if (challenge) {
    return {
      ok: false,
      fetchUrl: requestUrl,
      finalUrl,
      redirected,
      httpStatus: response.status,
      contentType,
      botBlocked: true,
      error: `HTTP ${response.status} (${challenge})`,
    };
  }

  const actualFormat: "markdown" | "html" =
    expectedFormat === "html" && contentType?.toLowerCase().includes("text/markdown") ? "markdown" : expectedFormat;

  return {
    ok: true,
    fetchUrl: requestUrl,
    finalUrl,
    redirected,
    httpStatus: response.status,
    contentType,
    format: actualFormat,
    body,
    contentSha256: sha256(body),
  };
}

/**
 * Fetch one documented page politely over `https:` only (including every redirect hop). Tries `<url>.md` first; falls
 * back once to `<url>` (HTML) ONLY if `.md` answered HTTP 404 or 406 (no markdown endpoint). Never retries or bypasses
 * 403/429/503 or bot challenges.
 */
export async function fetchDocPage(url: string, fetcher: typeof fetch, options: FetchDocOptions = {}): Promise<FetchedDocPage> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, fetchUrl: url, finalUrl: null, redirected: false, httpStatus: null, contentType: null, error: "invalid URL" };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, fetchUrl: url, finalUrl: null, redirected: false, httpStatus: null, contentType: null, error: `unsupported URL protocol (${parsed.protocol})` };
  }
  const timeoutMs = options.timeoutMs ?? DOCS_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DOCS_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? DOCS_MAX_REDIRECTS;
  const userAgent = options.userAgent ?? DOCS_USER_AGENT;
  const preferMarkdown = options.preferMarkdown !== false;

  if (preferMarkdown) {
    const mdUrl = markdownUrlOf(url);
    const mdResult = await readOnce(mdUrl, "markdown", fetcher, timeoutMs, maxBytes, maxRedirects, userAgent);
    if (mdResult.ok) return mdResult;
    if (mdResult.botBlocked) return mdResult;
    if ((mdResult.httpStatus === 404 || mdResult.httpStatus === 406) && mdUrl !== url) {
      return readOnce(url, "html", fetcher, timeoutMs, maxBytes, maxRedirects, userAgent);
    }
    return mdResult;
  }
  return readOnce(url, "html", fetcher, timeoutMs, maxBytes, maxRedirects, userAgent);
}

/** Load and validate every `*.yaml` set under `<dataDir>/authored/provider-docs/`. */
export function loadProviderDocsFiles(dataDir: string): { files: ProviderDocsFile[]; failedIds: string[]; errors: string[] } {
  const dir = join(dataDir, "authored", "provider-docs");
  if (!existsSync(dir)) return { files: [], failedIds: [], errors: [] };
  const files: ProviderDocsFile[] = [];
  const failedIds: string[] = [];
  const errors: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".yaml")) continue;
    const expectedId = `${name.replace(/\.yaml$/, "")}-docs`;
    const full = join(dir, name);
    try {
      const parsed = parseDocsYaml(readFileSync(full, "utf8"));
      const checked = ProviderDocsFile.safeParse(parsed);
      if (!checked.success) {
        const first = checked.error.issues[0];
        failedIds.push(expectedId);
        errors.push(`${name}: ${first ? `${first.path.join(".")}: ${first.message}` : "invalid schema"}`);
        continue;
      }
      if (checked.data.id !== expectedId) {
        failedIds.push(expectedId);
        errors.push(`${name}: id must be "${expectedId}"`);
        continue;
      }
      files.push(checked.data);
    } catch (error) {
      failedIds.push(expectedId);
      errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { files, failedIds, errors };
}

/** Safely load and validate `<dataDir>/sources/provider-docs.json` (absent = `{ absent: true }`). */
export function loadProviderDocsCheck(
  dataDir: string,
): { absent: true } | { data: ProviderDocsCheckFile } | { error: "not JSON" | "refused by its schema" } {
  const path = join(dataDir, DOCS_CHECK_FILE);
  if (!existsSync(path)) return { absent: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return { error: "not JSON" };
  }
  const checked = ProviderDocsCheckFile.safeParse(parsed);
  if (!checked.success) return { error: "refused by its schema" };
  return { data: checked.data };
}

export interface RunDocsCheckOptions {
  dataDir: string;
  fetch: typeof fetch;
  now?: () => Date;
  force?: boolean;
  write?: boolean;
  onlySet?: string;
  timeoutMs?: number;
  maxBytes?: number;
  userAgent?: string;
  env?: NodeJS.ProcessEnv;
  log?: (line: string) => void;
}

export interface DocsCheckRunResult {
  /** Whether any authored provider-docs files were checked. */
  checkedSets: number;
  /** True when the live check changed `data/sources/provider-docs.json` (or would have with `write: true`). */
  changed: boolean;
  /** True when at least one page has `status === "differs"` (contradicted value). */
  hasDiffers: boolean;
  /** True when at least one page has `status === "unreadable"` (including `fetch_failed`). */
  hasUnreadable: boolean;
  /** True when authoring files failed to load (rare; check refused). */
  loadErrors: string[];
  /** Fresh (unmerged) check output for every checked set (exact HTTP status, hashes, diffs from this run). */
  fresh: ProviderDocsCheckFile;
  /** Merged snapshot written to (or ready for) `data/sources/provider-docs.json`. */
  merged: ProviderDocsCheckFile;
  /** Latest run metadata written to `data/sources/provider-docs.meta.json`. */
  meta: ProviderDocsMetaFile;
  /** Concise summary lines per set. */
  summary: string[];
  /** Warning lines (diffs, unreadable/fetch failures, redirects, new/gone rows, cross-checks). */
  warnings: string[];
  /** Optional saved raw bodies map when caller requests `captureBodies`. */
  bodies?: Record<string, Record<string, FetchedDocPage>>;
}

function buildMetaFile(fresh: ProviderDocsCheckFile, checkedAt: string, previous?: ProviderDocsMetaFile): ProviderDocsMetaFile {
  const sets: ProviderDocsMetaFile["sets"] = { ...(previous?.sets ?? {}) };
  for (const [setId, setCheck] of Object.entries(fresh.sets)) {
    const pages: ProviderDocsMetaFile["sets"][string]["pages"] = {};
    for (const [pageId, page] of Object.entries(setCheck.pages)) {
      pages[pageId] = {
        url: page.url,
        fetch_url: page.fetch_url,
        final_url: page.final_url,
        redirected: page.redirected,
        http_status: page.http_status,
        content_type: page.content_type,
        format: page.format,
        content_sha256: page.content_sha256,
        status: page.status,
        outcome: page.outcome,
        matched_facts: page.matched_facts,
        total_facts: page.total_facts,
      };
    }
    sets[setId] = { checked_at: checkedAt, pages };
  }
  return { schema: 1, checked_at: checkedAt, sets };
}

/** Collect flat human-readable warning lines from fresh check results. */
export function docsCheckWarnings(fresh: ProviderDocsCheckFile): string[] {
  const lines: string[] = [];
  for (const setId of Object.keys(fresh.sets).sort()) {
    const setCheck = fresh.sets[setId]!;
    for (const pageId of Object.keys(setCheck.pages).sort()) {
      const page = setCheck.pages[pageId]!;
      for (const diff of page.differences) {
        lines.push(`${setId}/${pageId} [differs]: ${diff.message}`);
      }
      for (const item of page.unreadable) {
        const ctrl = item.control ? ` [control: ${item.control}]` : "";
        lines.push(`${setId}/${pageId} [${page.outcome}]${ctrl}: ${item.reason}`);
      }
      for (const warn of page.warnings) {
        lines.push(`${setId}/${pageId} [warning]: ${warn}`);
      }
    }
  }
  return lines;
}

/** Markdown section for `GITHUB_STEP_SUMMARY` (matches `devin-check.ts` style). */
export function formatDocsCheckSummary(fresh: ProviderDocsCheckFile, checkedAt: string): string {
  const out: string[] = ["## Provider docs", "", `Checked at \`${checkedAt}\`.`, ""];
  out.push("| Set | Page | HTTP | Format | Facts | Status | Outcome | Confirmed | Notes |");
  out.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const setId of Object.keys(fresh.sets).sort()) {
    const setCheck = fresh.sets[setId]!;
    for (const pageId of Object.keys(setCheck.pages).sort()) {
      const p = setCheck.pages[pageId]!;
      const note =
        p.differences[0]?.message ??
        p.unreadable[0]?.reason ??
        p.warnings[0] ??
        "";
      const safeNote = note.replace(/\|/g, "\\|").slice(0, 120);
      out.push(
        `| \`${setId}\` | [${pageId}](${p.url}) | ${p.http_status ?? "err"} | ${p.format ?? "-"} | ${p.matched_facts}/${p.total_facts} | \`${p.status}\` | \`${p.outcome}\` | ${p.confirmed ?? "-"} | ${safeNote} |`,
      );
    }
  }
  return out.join("\n");
}

function summarizeSet(setCheck: ProviderDocsSetCheck): string {
  const pages = Object.values(setCheck.pages);
  const count = (status: PageStatus): number => pages.filter((p) => p.status === status).length;
  const fetchFailed = pages.filter((p) => p.outcome === "fetch_failed").length;
  const factsMatched = pages.reduce((sum, p) => sum + p.matched_facts, 0);
  const factsTotal = pages.reduce((sum, p) => sum + p.total_facts, 0);
  const bits = [`${count("confirmed")}/${pages.length} confirmed`];
  if (count("differs") > 0) bits.push(`${count("differs")} differs`);
  if (count("unreadable") > 0) bits.push(`${count("unreadable")} unreadable${fetchFailed > 0 ? ` (${fetchFailed} fetch_failed)` : ""}`);
  if (count("unchecked") > 0) bits.push(`${count("unchecked")} unchecked`);
  return `${setCheck.id}: ${bits.join(", ")} (${factsMatched}/${factsTotal} facts)`;
}

const escapeWorkflowData = (text: string): string => text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");

/** Run the live-page checker over every supported set under `<dataDir>/authored/provider-docs/`. Never throws on HTTP/parse failures. */
export async function runProviderDocsCheck(
  options: RunDocsCheckOptions & { captureBodies?: boolean },
): Promise<DocsCheckRunResult> {
  const nowDate = (options.now ?? (() => new Date()))();
  const checkedAt = nowDate.toISOString();
  const today = checkedAt.slice(0, 10);
  const loaded = loadProviderDocsFiles(options.dataDir);
  const prevLoaded = loadProviderDocsCheck(options.dataDir);
  const previous = "data" in prevLoaded ? prevLoaded.data : undefined;

  let prevMeta: ProviderDocsMetaFile | undefined;
  const metaPath = join(options.dataDir, DOCS_CHECK_META_FILE);
  if (existsSync(metaPath)) {
    try {
      prevMeta = JSON.parse(readFileSync(metaPath, "utf8")) as ProviderDocsMetaFile;
    } catch {
      prevMeta = undefined;
    }
  }

  const targets = loaded.files.filter((file) => {
    if (options.onlySet && file.id !== options.onlySet) return false;
    return isSupportedDocsSet(file);
  });

  const freshSets: Record<string, ProviderDocsSetCheck> = {};
  const bodies: Record<string, Record<string, FetchedDocPage>> = {};

  for (const file of targets) {
    const fetched: Record<string, FetchedDocPage> = {};
    for (const pageId of Object.keys(file.pages).sort()) {
      const page = file.pages[pageId]!;
      fetched[pageId] = await fetchDocPage(page.url, options.fetch, {
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
        ...(options.userAgent !== undefined ? { userAgent: options.userAgent } : {}),
      });
    }
    freshSets[file.id] = checkDocsSet({ file, fetched, today });
    if (options.captureBodies) bodies[file.id] = fetched;
  }

  const fresh: ProviderDocsCheckFile = { schema: 1, sets: freshSets };

  // Preserve unread stored sets verbatim (never re-dating confirmed dates or dropping active `differs` withdrawals):
  // - other sets when running with `--set=<id>`
  // - authored sets whose YAML failed to parse/validate
  // - authored sets unsupported by this reader
  const preserveSets = new Set<string>();
  if (previous) {
    if (options.onlySet) {
      for (const setId of Object.keys(previous.sets)) {
        if (setId !== options.onlySet) preserveSets.add(setId);
      }
    }
    for (const failedId of loaded.failedIds) {
      if (Object.hasOwn(previous.sets, failedId)) preserveSets.add(failedId);
    }
    if (!options.onlySet) {
      for (const file of loaded.files) {
        if (!isSupportedDocsSet(file) && Object.hasOwn(previous.sets, file.id)) {
          preserveSets.add(file.id);
        }
      }
    }
  }

  const { file: merged, changed } = mergeDocsCheckFile(previous, fresh, today, {
    ...(options.force !== undefined ? { force: options.force } : {}),
    ...(preserveSets.size > 0 ? { preserveSets } : {}),
  });
  const meta = buildMetaFile(fresh, checkedAt, prevMeta);

  if (options.write && targets.length > 0) {
    mkdirSync(join(options.dataDir, "sources"), { recursive: true });
    if (changed || !existsSync(join(options.dataDir, DOCS_CHECK_FILE))) {
      writeFileAtomic(join(options.dataDir, DOCS_CHECK_FILE), pretty(merged));
    }
    writeFileAtomic(metaPath, pretty(meta));
  }

  const allPages: ProviderDocsPageCheck[] = Object.values(fresh.sets).flatMap((set) => Object.values(set.pages));
  const hasDiffers = allPages.some((p) => p.status === "differs");
  const hasUnreadable = allPages.some((p) => p.status === "unreadable") || loaded.errors.length > 0;
  const summary = Object.values(fresh.sets).map(summarizeSet);
  const loadWarnings = loaded.errors.map((err) => `authored YAML [unreadable]: ${err}`);
  const warnings = [...loadWarnings, ...docsCheckWarnings(fresh)];

  const env = options.env ?? {};
  if (options.log) {
    for (const line of warnings) {
      options.log(
        env.GITHUB_ACTIONS === "true"
          ? `::warning title=Provider docs::${escapeWorkflowData(line)}`
          : `warning: [provider-docs] ${line}`,
      );
    }
  }
  if (env.GITHUB_STEP_SUMMARY && targets.length > 0) {
    try {
      appendFileSync(env.GITHUB_STEP_SUMMARY, `${formatDocsCheckSummary(merged, checkedAt)}\n`);
    } catch {
      // Never fail a sync or build over a summary write.
    }
  }

  return {
    checkedSets: targets.length,
    changed,
    hasDiffers,
    hasUnreadable,
    loadErrors: loaded.errors,
    fresh,
    merged,
    meta,
    summary,
    warnings,
    ...(options.captureBodies ? { bodies } : {}),
  };
}

/** Fixed sanitized refusal strings for `data/sync-status.json` (never leaks raw remote text). */
export const DOCS_REASONS = {
  authored: "provider-docs: authored YAML could not be read",
  keep: "provider-docs: check snapshot could not be written",
} as const;
export const isDocsReason = (text: unknown): text is string =>
  typeof text === "string" && (Object.values(DOCS_REASONS) as readonly string[]).includes(text);
