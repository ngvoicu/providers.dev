import type { z } from "zod";
import { linkHeader } from "../agents.ts";
import type { BundleData } from "../bundle.ts";
import { apiHeaders, etagMatches, representationTag, type ApiData } from "../http.ts";
import { noticeText } from "../notice.ts";
import { prepare, runPrepared } from "../prepared-query.ts";
import { parseQuery, serializeQuery, utcToday, type QueryRow } from "../query.ts";
import { RETRY_AFTER_S, SITE } from "../site.ts";
import type { Meta } from "./contract.ts";
import { API_VERSION, CONTRACT_VERSION, INTERNAL_CATALOG_ENTRIES, normalizeAssetPath, publicDataAsset, V3_ASSETS, V3_BASE, V3_PATHS, v3Generation } from "./routes.ts";
import { decodeWorkerIndex, isWorkerIndex, type BrowseRow, type Catalog, type PublishedSnapshot, type V3Index, type WorkerIndex } from "./worker-index.ts";

export const isV3 = (path: string): boolean => path === V3_BASE || path.startsWith(`${V3_BASE}/`);

export const RETIRED_V1_BODY = JSON.stringify({
  error: {
    code: "api_v1_retired",
    message: `API v1 has been retired. Use /api/v3/ (see ${SITE}/docs/api/ and ${SITE}${V3_PATHS.openapi}).`,
  },
});

/** Answer retired public /api/v1/**, /api.json, /reading-examples.json and legacy /data/* requests with HTTP 410 Gone. */
export function retiredV1Response(request: Request): Response {
  const normalized = normalizeAssetPath(new URL(request.url).pathname);
  const links = normalized === "/reading-examples.json"
    ? [{ href: V3_PATHS.examples, rel: "successor-version" }, { href: V3_PATHS.openapi, rel: "describedby" }]
    : [{ href: V3_PATHS.openapi, rel: "describedby" }];
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "public, max-age=3600",
    Link: linkHeader(SITE, links),
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, If-None-Match",
    "X-Content-Type-Options": "nosniff",
  });
  if (request.method === "OPTIONS") {
    headers.delete("Content-Type");
    headers.set("Access-Control-Max-Age", "86400");
    return new Response(null, { status: 204, headers });
  }
  return new Response(request.method === "HEAD" ? null : RETIRED_V1_BODY, { status: 410, headers });
}

/** Serve the remaining public /data/* assets linked by live pages (licences, NOTICE.txt, and working-day benchmark JSON). */
export async function handlePublicData(request: Request, data: ApiData): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const head = request.method === "HEAD";
  const target = publicDataAsset(new URL(request.url).pathname);
  if (!target) return new Response(head ? null : "Not found", { status: 404 });
  if (target.kind === "notice") {
    return new Response(head ? null : noticeText(data.meta), {
      headers: apiHeaders(data.meta, { "Content-Type": "text/plain; charset=utf-8" }),
    });
  }
  const asset = await data.asset(target.path);
  if (!asset) return new Response(head ? null : "Not found", { status: 404 });
  if (head) await asset.body?.cancel();
  const contentType = target.kind === "license" ? "text/plain; charset=utf-8" : "application/json; charset=utf-8";
  return new Response(head ? null : asset.body, { headers: apiHeaders(data.meta, { "Content-Type": contentType }) });
}

const providerId = /^[a-z0-9][a-z0-9._-]*$/;

const sameSnapshot = (a: PublishedSnapshot, b: PublishedSnapshot): boolean =>
  a.contract_version === b.contract_version && a.generated_at === b.generated_at && a.dataset_version === b.dataset_version;

/** Compile the v3 index once per isolate (either unified `WorkerIndex` or raw published `V3Index`). */
export function readingDirectory(bytes: string, indexText?: string) {
  const meta = JSON.parse(bytes) as z.infer<typeof Meta>;
  const snapshot = { contract_version: meta.contract_version, dataset_version: meta.dataset_version, generated_at: meta.generated_at };
  const byBundle = new WeakMap<BundleData["rows"], Catalog | null>();
  let decoded: Catalog | null | undefined;
  let rawIndex: V3Index | undefined;
  let parsedOnce = false;
  return {
    bytes,
    snapshot,
    providers: new Set(meta.directory.providers),
    catalog(data: BundleData): Catalog | null {
      if (decoded !== undefined) return decoded;
      const cached = byBundle.get(data.rows);
      if (cached !== undefined) return cached;
      if (!parsedOnce) {
        parsedOnce = true;
        if (indexText === undefined) return decoded = null;
        let parsed: unknown;
        try {
          parsed = JSON.parse(indexText);
        } catch {
          return decoded = null;
        }
        if (typeof parsed !== "object" || parsed === null) return decoded = null;
        const candidate = parsed as Partial<WorkerIndex & V3Index>;
        if (typeof candidate.meta !== "object" || candidate.meta === null || !sameSnapshot(candidate.meta, snapshot)) return decoded = null;
        if (isWorkerIndex(candidate)) {
          try {
            return decoded = decodeWorkerIndex(candidate);
          } catch {
            return decoded = null;
          }
        }
        if ("v" in candidate) return decoded = null;
        if (!Array.isArray(candidate.entries)) return decoded = null;
        rawIndex = candidate as V3Index;
      }
      if (!rawIndex || data.rows.length === 0) {
        byBundle.set(data.rows, null);
        return null;
      }
      try {
        const result = browseIndex(rawIndex, data.rows);
        byBundle.set(data.rows, result);
        return result;
      } catch {
        byBundle.set(data.rows, null);
        return null;
      }
    },
  };
}

/** Join each query row to its v3 summary, whose published values the query then filters and sorts by. */
export function browseIndex(index: V3Index, queryRows: readonly QueryRow[]): Catalog {
  const summaries = new Map(index.entries.map((summary) => [`${summary.provider}/${summary.model}`, summary]));
  const rows: BrowseRow[] = queryRows.map((row) => {
    const summary = summaries.get(row.ref);
    if (!summary) throw new Error(`Missing v3 summary ${row.ref}.`);
    return {
      ...row,
      summary,
      bundleRow: row,
      name: summary.name,
      family: summary.family,
      canonical_id: summary.canonical_id,
      type: summary.type,
      origin: summary.origin,
      cache: summary.cache,
      release_date: summary.release_date,
      verified: summary.verified,
      changed: summary.changed,
      context: summary.limits.context,
      max_output: summary.limits.max_output,
      evaluation_count: summary.evaluation_count,
      price_in: summary.price.input,
      price_out: summary.price.output,
      safe: { differing: summary.source_conflicts, input_window: { value: summary.limits.input_window } },
      cache_management: summary.cache_management,
    };
  });
  return { rows, prepared: prepare(rows), byRef: new Map(rows.map((row) => [row.ref, row])) };
}

export async function handleV3(request: Request, data: ApiData, directory?: ReturnType<typeof readingDirectory>): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  const head = request.method === "HEAD";
  const headers = apiHeaders(data.meta);
  const fail = (status: number, code: string, message: string, extra?: Record<string, string>) =>
    new Response(head ? null : JSON.stringify({ error: { code, message } }), {
      status,
      headers: apiHeaders(data.meta, { "Cache-Control": "no-store", ...extra }),
    });
  const notFound = () => fail(404, "not_found", "No such v3 resource.");
  const invalid = (message: string) => fail(400, "invalid_parameters", message);
  const incomplete = () => fail(503, "snapshot_incomplete", "The published snapshot is unavailable. Try again shortly.", { "Retry-After": String(RETRY_AFTER_S) });

  if (request.method === "OPTIONS") {
    headers.set("Access-Control-Max-Age", "86400");
    return new Response(null, { status: 204, headers });
  }
  if (request.method !== "GET" && !head) {
    return fail(405, "method_not_allowed", "This API is read-only. Use GET.", { Allow: "GET, HEAD, OPTIONS" });
  }

  const examples = path === V3_PATHS.examples;
  const metaRoute = path === V3_PATHS.meta;
  const openapi = path === V3_PATHS.openapi;
  const planning = path === V3_PATHS.planning;
  const entries = path === V3_PATHS.entries;
  const readingsRoute = /^\/api\/v3\/readings\/([^/]+)$/.exec(path);
  if (!examples && !metaRoute && !openapi && !planning && !entries && !readingsRoute) return notFound();

  if (!entries && url.searchParams.size > 0) return invalid("This resource accepts no query parameters.");

  const snapshot = directory?.snapshot;
  if (!examples && (!snapshot || snapshot.contract_version !== CONTRACT_VERSION || snapshot.dataset_version !== data.meta.dataset_version || snapshot.generated_at !== data.meta.generated_at)) {
    return incomplete();
  }

  const asset = (piece: string) => data.asset(`${V3_ASSETS}/${v3Generation(data.meta)}/${piece}`);
  const send = async (key: string, body: () => BodyInit | null, file?: Response): Promise<Response> => {
    const tag = await representationTag(JSON.stringify([API_VERSION, data.meta.dataset_version, data.meta.generated_at, key, file?.headers.get("ETag") ?? null]));
    headers.set("ETag", tag);
    const unchanged = etagMatches(request, tag);
    if (head || unchanged) await file?.body?.cancel();
    return new Response(head || unchanged ? null : body(), { status: unchanged ? 304 : 200, headers });
  };
  const fromFile = async (source: Promise<Response | null>, key: string) => {
    const file = await source;
    return file?.body ? send(key, () => file.body, file) : incomplete();
  };

  if (examples) {
    // Worked cases have their own pinned publication, independent of the current data refresh.
    for (const name of ["X-Dataset-Version", "X-Dataset-Generated-At", "X-Upstream-Fetched-At"]) headers.delete(name);
    return fromFile(data.asset(`${V3_ASSETS}/examples.json`), path);
  }
  if (metaRoute) return send(path, () => directory!.bytes);
  if (openapi) return fromFile(asset("openapi.json"), path);
  if (planning) return fromFile(asset("planning.json"), path);

  if (readingsRoute) {
    let provider: string;
    try {
      provider = decodeURIComponent(readingsRoute[1]!);
    } catch {
      return invalid("The identifier is not valid URL encoding.");
    }
    if (!providerId.test(provider) || !directory!.providers.has(provider)) return notFound();
    return fromFile(asset(`readings/${provider}.json`), `${V3_BASE}/readings/${provider}`);
  }

  const query = parseQuery(url.searchParams);
  if (!query.ok) return invalid("One or more query parameters are not valid.");
  const catalog = directory!.catalog(data);
  if (!catalog) return incomplete();
  const today = query.query.max_age_months === undefined ? undefined : utcToday();
  return send(`${path}?${serializeQuery(query.query)}:${today ?? ""}`, () => {
    const { data: rows, ...counts } = runPrepared(catalog.prepared, query.query, today);
    return JSON.stringify({ meta: snapshot, ...counts, data: rows.map((row) => row.summary) });
  });
}

const encoder = new TextEncoder();
const COMMA = encoder.encode(",");
const ENTRIES_TAIL = encoder.encode("]}");

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Internal same-origin endpoint (`GET /_catalog/entries`) powering the interactive homepage table.
 * Queries and orders via the exact same v3 catalog index as `/api/v3/entries` so counts and row order
 * match `#api-link`/`#api-copy` 100%, then hydrates each entry's rich Summary bytes from `summaries.bin`.
 */
export async function handleCatalogEntries(request: Request, data: ApiData, directory?: ReturnType<typeof readingDirectory>): Promise<Response> {
  const head = request.method === "HEAD";
  const baseHeaders = (extra: Record<string, string> = {}) => new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "public, max-age=300, stale-while-revalidate=3600",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex",
    "X-Dataset-Version": data.meta.dataset_version,
    "X-Dataset-Generated-At": data.meta.generated_at,
    "X-Upstream-Fetched-At": data.meta.upstream.fetched_at,
    ...extra,
  });
  const fail = (status: number, code: string, message: string, extra?: Record<string, string>) =>
    new Response(head ? null : JSON.stringify({ error: { code, message } }), {
      status, headers: baseHeaders({ "Cache-Control": "no-store", ...extra }),
    });
  if (request.method !== "GET" && !head) {
    return fail(405, "method_not_allowed", "Method not allowed. Use GET or HEAD.", { Allow: "GET, HEAD" });
  }
  const url = new URL(request.url);
  const query = parseQuery(url.searchParams);
  if (!query.ok) return fail(400, "invalid_parameters", "One or more query parameters are not valid.");
  const catalog = directory?.catalog(data);
  if (!catalog) {
    return fail(503, "snapshot_incomplete", "The published snapshot is unavailable. Try again shortly.", { "Retry-After": String(RETRY_AFTER_S) });
  }
  const today = query.query.max_age_months === undefined ? undefined : utcToday();
  const { data: rows, ...counts } = runPrepared(catalog.prepared, query.query, today);
  const slices = rows.map((row) => {
    const slice = data.summary(row.bundleRow);
    const expected = row.bytes;
    return slice.byteLength === 0 || (expected !== undefined && (!Number.isInteger(expected) || expected <= 0 || slice.byteLength !== expected))
      ? null
      : slice;
  });
  if (slices.some((slice) => slice === null)) {
    return fail(503, "snapshot_incomplete", "The published snapshot is unavailable. Try again shortly.", { "Retry-After": String(RETRY_AFTER_S) });
  }
  const etag = await representationTag(`${data.meta.dataset_version}:${data.meta.generated_at}:${API_VERSION}:${INTERNAL_CATALOG_ENTRIES}?${serializeQuery(query.query)}:${today ?? ""}`);
  const headers = baseHeaders({ ETag: etag });
  if (etagMatches(request, etag)) return new Response(null, { status: 304, headers });
  if (head) return new Response(null, { status: 200, headers });
  const metaEnvelope = {
    dataset_version: data.meta.dataset_version,
    generated_at: data.meta.generated_at,
    upstream_fetched_at: data.meta.upstream.fetched_at,
  };
  const prefix = encoder.encode(`{"meta":${JSON.stringify(metaEnvelope)},"total":${counts.total},"limit":${counts.limit},"offset":${counts.offset},"next_offset":${counts.next_offset},"data":[`);
  const chunks: Uint8Array[] = [prefix];
  for (let i = 0; i < slices.length; i++) {
    if (i > 0) chunks.push(COMMA);
    chunks.push(slices[i]!);
  }
  chunks.push(ENTRIES_TAIL);
  return new Response(concatBytes(chunks), { status: 200, headers });
}
