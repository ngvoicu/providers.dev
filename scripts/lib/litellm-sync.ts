// LiteLLM's optional non-fatal sync part: fetches BerriAI/litellm `model_prices_and_context_window.json`,
// enforces 16 MB streaming cap, strict schema validation, sentinel-provider and 60% shrinkage guards,
// ETag conditional GET, change-ledger tracking, and atomic last-known-good retention on any failure.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  advanceChangedLedger,
  ChangedLedger,
  changedLedgerText,
  emptyChangedLedger,
} from "../../src/core/changed.ts";
import {
  canonicalLitellmModel,
  LITELLM_COMMIT_URL,
  LITELLM_SENTINEL_PROVIDERS,
  LITELLM_URL,
  litellmModelsByProvider,
  validateLitellmSnapshot,
  type LitellmSnapshot,
} from "../../src/core/litellm.ts";
import { LitellmMeta } from "../../src/core/schema.ts";
import { pretty, readJson, readJsonIfExists, sha256, writeFileAtomic } from "./files.ts";
import type { RanPart } from "./sync.ts";

export { LITELLM_URL };

/** Maximum accepted response body size (16 MB; current snapshot is ~5.8 MB). */
export const LITELLM_MAX_BYTES = 16 * 1024 * 1024;
/** End-to-end deadline for fetching headers and body. */
export const LITELLM_DEADLINE_MS = 60_000;
/** Minimum concrete providers/models required on any import (including first import). */
export const LITELLM_MIN_PROVIDERS = 20;
export const LITELLM_MIN_MODELS = 1000;
/** Shared 60% retention floor across optional sync parts (`MIN_SHARE = 0.6`). */
export const LITELLM_MIN_SHARE = 0.6;

/** Fixed refusal texts so raw upstream/network messages never leak into `data/sync-status.json`. */
export const LITELLM_REASONS = {
  fetch: "litellm.json: could not be fetched",
  http: (status: number): string => `litellm.json: answered HTTP ${Number.isSafeInteger(status) ? status : 0}`,
  large: `litellm.json: larger than ${LITELLM_MAX_BYTES / 1024 / 1024} MB`,
  json: "litellm.json: not JSON",
  schema: "litellm.json: refused by its schema",
  small: "litellm.json: unexpectedly small",
  sentinels: "litellm.json: missing required providers",
  shrank: "litellm.json: lost more than 40 % of its providers",
  shrankModels: "litellm.json: lost more than 40 % of its models",
  keep: "litellm.json: could not be kept",
} as const;

export const isLitellmReason = (text: unknown): text is string =>
  typeof text === "string" &&
  (Object.values(LITELLM_REASONS).includes(text as never) || /^litellm\.json: answered HTTP \d{1,3}$/.test(text));

export class LitellmRefusal extends Error {}

export interface LitellmSyncOptions {
  dataDir: string;
  fetch: typeof fetch;
  now?: () => Date;
  log?: (line: string) => void;
  force?: boolean;
  /** Override fetch URL (e.g. local HTTP stand-in for offline tests). */
  url?: string;
  /** Override optional GitHub commit metadata URL; null skips commit lookup. */
  commitUrl?: string | null;
  /** Override floor thresholds for small synthetic test fixtures (defaults: 20 providers, 1000 models). */
  minProviders?: number;
  minModels?: number;
  sentinelProviders?: readonly string[];
}

export type StoredLitellm =
  | { state: "none" }
  | { state: "unusable"; why: string }
  | { state: "usable"; snapshot: LitellmSnapshot; meta: LitellmMeta; changed?: ChangedLedger };

function etagOf(response: Response): { etag?: string } {
  const etag = response.headers.get("etag");
  return etag ? { etag } : {};
}

async function withDeadline<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new LitellmRefusal(LITELLM_REASONS.fetch));
    }, ms);
  });
  try {
    return await Promise.race([work(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** Stream body up to `LITELLM_MAX_BYTES`; cancel and refuse immediately if exceeded. */
async function cappedText(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > LITELLM_MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new LitellmRefusal(LITELLM_REASONS.large);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Single validated loader for `data/sources/litellm.{json,meta.json}` + optional `litellm-changed.json`.
 * Never throws: returns `none`, `unusable`, or `usable`.
 */
export function storedLitellm(dataDir: string): StoredLitellm {
  const dir = join(dataDir, "sources");
  const file = join(dir, "litellm.json");
  const metaFile = join(dir, "litellm.meta.json");
  const changedFile = join(dir, "litellm-changed.json");
  if (!existsSync(file) && !existsSync(metaFile)) return { state: "none" };
  if (!existsSync(file) || !existsSync(metaFile)) {
    return { state: "unusable", why: "missing litellm.json or litellm.meta.json" };
  }
  let raw: unknown;
  let rawMeta: unknown;
  try {
    raw = readJson<unknown>(file);
    rawMeta = readJson<unknown>(metaFile);
  } catch (error) {
    return { state: "unusable", why: error instanceof Error ? error.message : String(error) };
  }
  const checkedMeta = LitellmMeta.safeParse(rawMeta);
  if (!checkedMeta.success) {
    return { state: "unusable", why: `litellm.meta.json: ${checkedMeta.error.issues[0]?.message ?? "invalid"}` };
  }
  const validated = validateLitellmSnapshot(raw);
  if (!validated.ok) return { state: "unusable", why: validated.reason };

  let changed: ChangedLedger | undefined;
  if (existsSync(changedFile)) {
    try {
      changed = ChangedLedger.parse(readJson<unknown>(changedFile));
    } catch (error) {
      return { state: "unusable", why: `litellm-changed.json: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  return { state: "usable", snapshot: validated.snapshot, meta: checkedMeta.data, ...(changed ? { changed } : {}) };
}

function litellmLedger(previous: Extract<StoredLitellm, { state: "usable" }> | undefined, changedFile: string): ChangedLedger {
  if (existsSync(changedFile)) return ChangedLedger.parse(readJson<unknown>(changedFile));
  if (!previous) return emptyChangedLedger();
  return advanceChangedLedger(
    emptyChangedLedger(),
    litellmModelsByProvider(previous.snapshot),
    previous.meta.fetched_at.slice(0, 10),
    canonicalLitellmModel,
    sha256,
  );
}

/**
 * Fetch, validate, and atomically store LiteLLM's snapshot under `data/sources/litellm.{json,meta.json}`
 * alongside `data/sources/litellm-changed.json`. On any HTTP, network, size, parse, schema, or shrinkage failure,
 * throws `LitellmRefusal` and leaves every previously stored LiteLLM file untouched.
 */
export async function syncLitellm(input: LitellmSyncOptions): Promise<RanPart & { absent?: true }> {
  const now = (input.now ?? (() => new Date()))().toISOString();
  const dir = join(input.dataDir, "sources");
  const file = join(dir, "litellm.json");
  const metaFile = join(dir, "litellm.meta.json");
  const changedFile = join(dir, "litellm-changed.json");
  const url = input.url ?? LITELLM_URL;
  const commitUrl = input.commitUrl === undefined ? (url === LITELLM_URL ? LITELLM_COMMIT_URL : null) : input.commitUrl;
  const minProviders = input.minProviders ?? LITELLM_MIN_PROVIDERS;
  const minModels = input.minModels ?? LITELLM_MIN_MODELS;
  const sentinels = input.sentinelProviders ?? LITELLM_SENTINEL_PROVIDERS;

  const stored = storedLitellm(input.dataDir);
  const previous = stored.state === "usable" ? stored : undefined;
  const sameSource = previous?.meta.source === url;

  const headers: Record<string, string> = { Accept: "application/json", "User-Agent": "providers.dev sync" };
  if (sameSource && previous?.meta.etag && !input.force) headers["If-None-Match"] = previous.meta.etag;

  let response: Response;
  let body: string | null;
  try {
    const result = await withDeadline(LITELLM_DEADLINE_MS, async (signal) => {
      const answer = await input.fetch(url, { headers, signal });
      if (answer.status === 304) return { response: answer, body: null };
      if (answer.status === 404 && !previous) return { response: answer, body: null };
      if (!answer.ok) throw new LitellmRefusal(LITELLM_REASONS.http(answer.status));
      return { response: answer, body: await cappedText(answer) };
    });
    response = result.response;
    body = result.body;
  } catch (error) {
    throw error instanceof LitellmRefusal ? error : new LitellmRefusal(LITELLM_REASONS.fetch);
  }

  if (response.status === 404 && !previous) {
    return { status: "unchanged", absent: true, summary: ["no litellm snapshot yet"] };
  }
  if (response.status === 304) {
    if (!previous || !sameSource) throw new LitellmRefusal(LITELLM_REASONS.http(304));
    writeFileAtomic(metaFile, pretty(LitellmMeta.parse({ ...previous.meta, checked_at: now })));
    return { status: "unchanged" };
  }
  if (body === null) throw new LitellmRefusal(LITELLM_REASONS.fetch);

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new LitellmRefusal(LITELLM_REASONS.json);
  }
  const validated = validateLitellmSnapshot(parsed);
  if (!validated.ok) throw new LitellmRefusal(LITELLM_REASONS.schema);

  const providers = validated.providers.size;
  const models = validated.concrete;
  if (providers < minProviders || models < minModels) throw new LitellmRefusal(LITELLM_REASONS.small);
  for (const required of sentinels) {
    if (!validated.providers.has(required)) throw new LitellmRefusal(LITELLM_REASONS.sentinels);
  }
  if (previous) {
    if (providers < previous.meta.providers * LITELLM_MIN_SHARE) throw new LitellmRefusal(LITELLM_REASONS.shrank);
    if (models < previous.meta.models * LITELLM_MIN_SHARE) throw new LitellmRefusal(LITELLM_REASONS.shrankModels);
  }

  const digest = sha256(body);
  if (previous && sameSource && previous.meta.sha256 === digest && !input.force) {
    const kept = LitellmMeta.parse({ ...previous.meta, checked_at: now, ...etagOf(response) });
    writeFileAtomic(metaFile, pretty(kept));
    return { status: "unchanged" };
  }

  // Optional GitHub commit label (best-effort, identical to syncUpstream).
  let commit: Pick<LitellmMeta, "commit" | "commit_date"> = {};
  if (commitUrl) {
    try {
      const answer = await input.fetch(commitUrl, {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "providers.dev sync" },
        signal: AbortSignal.timeout(15_000),
      });
      if (answer.ok) {
        const data = (await answer.json()) as { sha?: string; commit?: { committer?: { date?: string } } };
        if (data.sha) commit = { commit: data.sha, ...(data.commit?.committer?.date ? { commit_date: data.commit.committer.date } : {}) };
      }
    } catch {
      input.log?.("litellm commit: not available (the import continues)");
    }
  }

  // Advance change ledger before touching any stored file so corrupt ledger refuses cleanly.
  let ledger: ChangedLedger;
  try {
    ledger = advanceChangedLedger(
      litellmLedger(previous, changedFile),
      litellmModelsByProvider(validated.snapshot),
      now.slice(0, 10),
      canonicalLitellmModel,
      sha256,
    );
  } catch {
    throw new LitellmRefusal(LITELLM_REASONS.keep);
  }

  const meta = LitellmMeta.parse({
    source: url,
    fetched_at: now,
    checked_at: now,
    ...etagOf(response),
    ...commit,
    sha256: digest,
    providers,
    models,
  });

  mkdirSync(dir, { recursive: true });
  writeFileAtomic(file, body.endsWith("\n") ? body : `${body}\n`);
  writeFileAtomic(changedFile, changedLedgerText(ledger));
  writeFileAtomic(metaFile, pretty(meta));

  const previousNote = previous ? ` (was ${previous.meta.providers} providers, ${previous.meta.models} models)` : "";
  return { status: "updated", summary: [`${providers} providers, ${models} models${previousNote}`] };
}

/** Read `data/sources/litellm.meta.json` if present and schema-valid (used for health reporting). */
export function readLitellmMeta(dataDir: string): LitellmMeta | undefined {
  try {
    const raw = readJsonIfExists<unknown>(join(dataDir, "sources", "litellm.meta.json"));
    const checked = LitellmMeta.safeParse(raw);
    return checked.success ? checked.data : undefined;
  } catch {
    return undefined;
  }
}
