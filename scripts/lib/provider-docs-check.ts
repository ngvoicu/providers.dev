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
import {
  canonicalDocUrl,
  checkProviderDocsSet,
  detectBotChallenge,
  supportsProviderDocsSet,
  type FetchedDocPage,
} from "../../src/core/provider-docs/anthropic.ts";
import { pretty, sha256, writeFileAtomic } from "./files.ts";

/** Refuse doc responses above 4 MB (prompt-caching.md is ~156 KB). */
export const DOCS_MAX_BYTES = 4 * 1024 * 1024;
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

async function readOnce(
  requestUrl: string,
  expectedFormat: "markdown" | "html",
  fetcher: typeof fetch,
  timeoutMs: number,
  maxBytes: number,
  userAgent: string,
): Promise<FetchedDocPage> {
  const accept =
    expectedFormat === "markdown"
      ? "text/markdown, text/plain;q=0.9, */*;q=0.1"
      : "text/html, text/markdown;q=0.9, */*;q=0.1";
  let response: Response;
  let body: string;
  try {
    response = await fetcher(requestUrl, {
      headers: { Accept: accept, "User-Agent": userAgent },
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    const isTimeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return {
      ok: false,
      fetchUrl: requestUrl,
      finalUrl: null,
      redirected: false,
      httpStatus: null,
      contentType: null,
      error: isTimeout ? `request timed out after ${timeoutMs} ms` : `fetch error (${message.slice(0, 180)})`,
    };
  }

  const finalUrl = response.url || requestUrl;
  const redirected = response.redirected || canonicalDocUrl(finalUrl) !== canonicalDocUrl(requestUrl);
  const contentType = shortContentType(response.headers.get("content-type"));
  const declaredLen = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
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

  try {
    body = await response.text();
  } catch (error) {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    return {
      ok: false,
      fetchUrl: requestUrl,
      finalUrl,
      redirected,
      httpStatus: response.status,
      contentType,
      error: `body read failed (${message.slice(0, 180)})`,
    };
  }

  const byteLen = Buffer.byteLength(body, "utf8");
  if (byteLen > maxBytes) {
    return {
      ok: false,
      fetchUrl: requestUrl,
      finalUrl,
      redirected,
      httpStatus: response.status,
      contentType,
      error: `response exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit (${byteLen} bytes)`,
    };
  }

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
 * Fetch one documented page politely. Tries `<url>.md` first; falls back once to `<url>` (HTML) ONLY if `.md`
 * answered HTTP 404 or 406 (no markdown endpoint). Never retries or bypasses 403/429/503 or bot challenges.
 */
export async function fetchDocPage(url: string, fetcher: typeof fetch, options: FetchDocOptions = {}): Promise<FetchedDocPage> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, fetchUrl: url, finalUrl: null, redirected: false, httpStatus: null, contentType: null, error: "invalid URL" };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, fetchUrl: url, finalUrl: null, redirected: false, httpStatus: null, contentType: null, error: `unsupported URL protocol (${parsed.protocol})` };
  }
  const timeoutMs = options.timeoutMs ?? DOCS_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DOCS_MAX_BYTES;
  const userAgent = options.userAgent ?? DOCS_USER_AGENT;
  const preferMarkdown = options.preferMarkdown !== false;

  if (preferMarkdown) {
    const mdUrl = markdownUrlOf(url);
    const mdResult = await readOnce(mdUrl, "markdown", fetcher, timeoutMs, maxBytes, userAgent);
    if (mdResult.ok) return mdResult;
    if (mdResult.botBlocked) return mdResult;
    if ((mdResult.httpStatus === 404 || mdResult.httpStatus === 406) && mdUrl !== url) {
      return readOnce(url, "html", fetcher, timeoutMs, maxBytes, userAgent);
    }
    return mdResult;
  }
  return readOnce(url, "html", fetcher, timeoutMs, maxBytes, userAgent);
}

/** Load and validate every `*.yaml` set under `<dataDir>/authored/provider-docs/`. */
export function loadProviderDocsFiles(dataDir: string): { files: ProviderDocsFile[]; errors: string[] } {
  const dir = join(dataDir, "authored", "provider-docs");
  if (!existsSync(dir)) return { files: [], errors: [] };
  const files: ProviderDocsFile[] = [];
  const errors: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".yaml")) continue;
    const full = join(dir, name);
    try {
      const parsed = parseDocsYaml(readFileSync(full, "utf8"));
      const checked = ProviderDocsFile.safeParse(parsed);
      if (!checked.success) {
        const first = checked.error.issues[0];
        errors.push(`${name}: ${first ? `${first.path.join(".")}: ${first.message}` : "invalid schema"}`);
        continue;
      }
      const expectedId = `${name.replace(/\.yaml$/, "")}-docs`;
      if (checked.data.id !== expectedId) {
        errors.push(`${name}: id must be "${expectedId}"`);
        continue;
      }
      files.push(checked.data);
    } catch (error) {
      errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { files, errors };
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
    return supportsProviderDocsSet(file);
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
    freshSets[file.id] = checkProviderDocsSet({ file, fetched, today });
    if (options.captureBodies) bodies[file.id] = fetched;
  }

  const fresh: ProviderDocsCheckFile = { schema: 1, sets: freshSets };

  // When running with `--set=<id>`, keep other sets from the stored snapshot untouched.
  const candidateSets: Record<string, ProviderDocsSetCheck> = { ...(options.onlySet && previous ? previous.sets : {}), ...freshSets };
  // Also preserve stored sets that are authored in data/authored/provider-docs/ even if unsupported by this reader.
  if (!options.onlySet && previous) {
    for (const file of loaded.files) {
      if (!supportsProviderDocsSet(file) && previous.sets[file.id]) {
        candidateSets[file.id] = previous.sets[file.id]!;
      }
    }
  }

  const { file: merged, changed } = mergeDocsCheckFile(previous, { schema: 1, sets: candidateSets }, today, {
    ...(options.force !== undefined ? { force: options.force } : {}),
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
  const hasUnreadable = allPages.some((p) => p.status === "unreadable");
  const summary = Object.values(fresh.sets).map(summarizeSet);
  const warnings = docsCheckWarnings(fresh);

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
