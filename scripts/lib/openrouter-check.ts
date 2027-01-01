// IO wrapper for the read-only OpenRouter price drift check (src/core/openrouter-check.ts): load the built OpenRouter
// entries from data/published/, read OpenRouter's public GET /api/v1/models JSON (or a local snapshot via `--file`),
// compare, and report warnings plus an optional GitHub Actions job summary section. Never writes to data/ and never
// throws out of `runOpenRouterCheck`.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  checkOpenRouter,
  OPENROUTER_MODELS_URL,
  OPENROUTER_PROVIDER,
  openrouterCheckHeadline,
  openrouterCheckSummary,
  openrouterCheckWarnings,
  parseOpenRouterPayload,
  PublishedOpenRouterEntry,
  type OpenRouterCatalog,
  type OpenRouterCheckResult,
} from "../../src/core/openrouter-check.ts";
import { cancelBody, readBodyCapped, REDIRECT_STATUSES } from "./provider-docs-check.ts";
import { BUILD_FILES } from "./publication.ts";

/** Refuse responses larger than this. */
export const OPENROUTER_MAX_BYTES = 16 * 1024 * 1024;
/** Maximum number of HTTPS redirects followed manually. */
export const OPENROUTER_MAX_REDIRECTS = 5;
/** Request and body read timeout. */
export const OPENROUTER_TIMEOUT_MS = 30_000;
/** Published catalog built by `npm run data` (holds `openrouter.models`). */
export const OPENROUTER_BUILT = join("published", BUILD_FILES.catalog);

/** True when the caller opted out of the OpenRouter drift check. */
export function shouldSkipOpenRouterCheck(env: NodeJS.ProcessEnv = process.env, argv: readonly string[] = []): boolean {
  const flag = (env.SKIP_OPENROUTER_CHECK ?? "").trim().toLowerCase();
  return argv.includes("--skip-openrouter-check") || flag === "1" || flag === "true" || flag === "yes";
}

/** Parse CLI flags supported by `scripts/openrouter-check.ts` (`--file <path>` / `--file=<path>`). */
export function parseOpenRouterArgs(argv: readonly string[]): { filePath?: string } | { error: string } {
  let filePath: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--skip-openrouter-check") continue;
    if (arg === "--file") {
      const next = argv[index + 1];
      if (!next || next.startsWith("--")) return { error: "missing path argument after --file" };
      filePath = next;
      index += 1;
      continue;
    }
    if (arg.startsWith("--file=")) {
      const value = arg.slice("--file=".length);
      if (!value) return { error: "missing path argument after --file=" };
      filePath = value;
      continue;
    }
    return { error: `unknown argument: ${arg}` };
  }
  return filePath === undefined ? {} : { filePath };
}

const sizeError = (maxBytes: number): string =>
  `OpenRouter response is larger than ${maxBytes % (1024 * 1024) === 0 ? `${maxBytes / (1024 * 1024)} MB` : `${maxBytes} bytes`}`;

/** Fetch and parse OpenRouter's public models endpoint using manual HTTPS-only redirects and a streaming byte cap. */
export async function readOpenRouterModels(
  fetcher: typeof fetch,
  timeoutMs = OPENROUTER_TIMEOUT_MS,
  maxBytes = OPENROUTER_MAX_BYTES,
  maxRedirects = OPENROUTER_MAX_REDIRECTS,
): Promise<{ catalog: OpenRouterCatalog } | { error: string }> {
  const signal = AbortSignal.timeout(timeoutMs);
  const visited = new Set<string>([OPENROUTER_MODELS_URL]);
  let currentUrl = OPENROUTER_MODELS_URL;
  let hops = 0;
  let response: Response;
  try {
    for (;;) {
      response = await fetcher(currentUrl, {
        headers: { Accept: "application/json", "User-Agent": "providers.dev build" },
        redirect: "manual",
        signal,
      });
      if (!REDIRECT_STATUSES.has(response.status)) break;
      const location = response.headers.get("location");
      await cancelBody(response);
      if (!location) return { error: `OpenRouter answered HTTP ${response.status} without a Location header` };
      let next: URL;
      try {
        next = new URL(location, currentUrl);
      } catch {
        return { error: "OpenRouter returned an invalid redirect URL" };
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
    return { error: `OpenRouter could not be fetched (${error instanceof Error ? error.message : String(error)})`.slice(0, 300) };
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
    return { error: "OpenRouter returned an invalid final URL" };
  }

  if (!response.ok) {
    await cancelBody(response);
    return { error: `OpenRouter answered HTTP ${response.status}` };
  }

  const declaredLen = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    await cancelBody(response);
    return { error: sizeError(maxBytes) };
  }

  const read = await readBodyCapped(response, maxBytes);
  if (!read.ok) {
    return { error: read.kind === "oversize" ? sizeError(maxBytes) : `OpenRouter could not be fetched (${read.message})`.slice(0, 300) };
  }

  const parsed = parseOpenRouterPayload(read.body);
  return parsed.ok ? { catalog: parsed.catalog } : { error: parsed.error };
}

/** Read and parse a saved OpenRouter `/api/v1/models` JSON fixture from disk. */
export function readOpenRouterModelsFile(filePath: string): { catalog: OpenRouterCatalog } | { error: string } {
  if (!existsSync(filePath)) return { error: `OpenRouter file not found (${filePath})` };
  let rawText: string;
  try {
    rawText = readFileSync(filePath, "utf8");
  } catch (error) {
    return { error: `OpenRouter file could not be read (${error instanceof Error ? error.message : String(error)})`.slice(0, 300) };
  }
  const parsed = parseOpenRouterPayload(rawText);
  return parsed.ok ? { catalog: parsed.catalog } : { error: parsed.error };
}

/** Load providers.dev's built OpenRouter entries from `dataDir`. */
export function loadOpenRouterPublished(dataDir: string): { published: Record<string, PublishedOpenRouterEntry> } | { error: string } {
  const builtPath = join(dataDir, OPENROUTER_BUILT);
  if (!existsSync(builtPath)) {
    return { error: `providers.dev's OpenRouter entries are not built (${OPENROUTER_BUILT}; run npm run data)` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(builtPath, "utf8"));
  } catch (error) {
    return { error: `providers.dev's built OpenRouter entries are not valid JSON (${error instanceof Error ? error.message : String(error)})` };
  }
  const models = typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, { models?: unknown }>)[OPENROUTER_PROVIDER]?.models
    : undefined;
  const built = z.record(z.string(), PublishedOpenRouterEntry).safeParse(models);
  if (!built.success) {
    const issue = built.error.issues[0];
    return { error: `providers.dev's built OpenRouter entries do not read (${issue?.path.join(".")}: ${issue?.message})` };
  }
  return { published: built.data };
}

const escapeData = (text: string): string => text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");

/**
 * Run the check without throwing. Emits GitHub Actions `::warning::` lines when `env.GITHUB_ACTIONS === "true"`
 * (plain `warning: [openrouter-models]` lines otherwise) and appends Markdown to `env.GITHUB_STEP_SUMMARY` when set.
 */
export async function runOpenRouterCheck(options: {
  dataDir: string;
  fetch?: typeof fetch;
  filePath?: string;
  env?: NodeJS.ProcessEnv;
  log?: (line: string) => void;
  timeoutMs?: number;
  maxBytes?: number;
}): Promise<OpenRouterCheckResult> {
  const env = options.env ?? {};
  const log = options.log ?? console.log;
  let result: OpenRouterCheckResult;
  try {
    const loaded = loadOpenRouterPublished(options.dataDir);
    if ("error" in loaded) {
      result = checkOpenRouter({ catalog: null, error: loaded.error, published: {} });
    } else {
      const read =
        options.filePath !== undefined
          ? readOpenRouterModelsFile(options.filePath)
          : await readOpenRouterModels(options.fetch ?? fetch, options.timeoutMs, options.maxBytes);
      result =
        "catalog" in read
          ? checkOpenRouter({ catalog: read.catalog, published: loaded.published })
          : checkOpenRouter({ catalog: null, error: read.error, published: loaded.published });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    result = checkOpenRouter({ catalog: null, error: `the check failed (${message})`, published: {} });
  }

  let summaryWritten = false;
  if (env.GITHUB_STEP_SUMMARY) {
    try {
      appendFileSync(env.GITHUB_STEP_SUMMARY, `${openrouterCheckSummary(result)}\n`);
      summaryWritten = true;
    } catch {
      // The summary is advisory and never fails the workflow.
    }
  }
  log(openrouterCheckHeadline(result));
  for (const line of openrouterCheckWarnings(result, { hasJobSummary: summaryWritten })) {
    log(env.GITHUB_ACTIONS === "true" ? `::warning title=OpenRouter models::${escapeData(line)}` : `warning: [openrouter-models] ${line}`);
  }
  return result;
}
