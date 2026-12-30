import type { z } from "zod";
import { linkHeader } from "../agents.ts";
import { apiHeaders, etagMatches, representationTag, type PublicationMeta } from "../http.ts";
import { runPrepared } from "../prepared-query.ts";
import { parseQuery, serializeQuery, utcToday } from "../query.ts";
import { RETRY_AFTER_S, SITE } from "../site.ts";
import type { Meta } from "./contract.ts";
import { API_VERSION, CONTRACT_VERSION, INTERNAL_CATALOG_ENTRIES, normalizeAssetPath, publicDataAsset, V3_ASSETS, V3_BASE, V3_PATHS, v3Generation } from "./routes.ts";
import type { RequestData } from "./worker-data.ts";
import { decodeWorkerIndex, type Catalog, type PublishedSnapshot, type WorkerIndex, type WorkerRow } from "./worker-index.ts";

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
export async function handlePublicData(request: Request, data: RequestData): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const head = request.method === "HEAD";
  const target = publicDataAsset(new URL(request.url).pathname);
  if (!target) return new Response(head ? null : "Not found", { status: 404 });
  if (target.kind === "notice") {
    return new Response(head ? null : data.notice, {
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

/** The index of a snapshot, or null where it cannot answer for it: no JSON, another version, another snapshot. */
function openIndex(text: string, snapshot: PublishedSnapshot): Catalog<WorkerRow> | null {
  try {
    const index = JSON.parse(text) as WorkerIndex;
    return sameSnapshot(index.meta, snapshot) ? decodeWorkerIndex(index) : null;
  } catch {
    return null;
  }
}

/** The v3 meta and the unified index of the Worker. The index is decoded once, at its first use, also where that fails. */
export function readingDirectory(bytes: string, indexText: string) {
  const meta = JSON.parse(bytes) as z.infer<typeof Meta>;
  const snapshot = { contract_version: meta.contract_version, dataset_version: meta.dataset_version, generated_at: meta.generated_at };
  let decoded: Catalog<WorkerRow> | null | undefined;
  return {
    bytes,
    snapshot,
    providers: new Set(meta.directory.providers),
    catalog(): Catalog<WorkerRow> | null {
      if (decoded === undefined) decoded = openIndex(indexText, snapshot);
      return decoded;
    },
  };
}

export type ReadingDirectory = ReturnType<typeof readingDirectory>;

/** Whether the Worker's v3 meta is of the publication its data names, and of the contract this code answers by. */
const isOfPublication = (directory: ReadingDirectory | undefined, { dataset_version, generated_at }: PublicationMeta): directory is ReadingDirectory =>
  directory !== undefined && sameSnapshot(directory.snapshot, { contract_version: CONTRACT_VERSION, dataset_version, generated_at });

export async function handleV3(request: Request, data: RequestData, directory?: ReadingDirectory): Promise<Response> {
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

  if (!examples && !isOfPublication(directory, data.meta)) return incomplete();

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
  const catalog = directory!.catalog();
  if (!catalog) return incomplete();
  const today = query.query.max_age_months === undefined ? undefined : utcToday();
  return send(`${path}?${serializeQuery(query.query)}:${today ?? ""}`, () => {
    const { data: rows, ...counts } = runPrepared(catalog.prepared, query.query, today);
    return JSON.stringify({ meta: directory!.snapshot, ...counts, data: rows.map((row) => row.summary) });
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
 * match `#api-link`/`#api-copy` 100%, then sends each entry's row as `catalog.bin` holds it.
 */
export async function handleCatalogEntries(request: Request, data: RequestData, directory?: ReadingDirectory): Promise<Response> {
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
  const incomplete = () => fail(503, "snapshot_incomplete", "The published snapshot is unavailable. Try again shortly.", { "Retry-After": String(RETRY_AFTER_S) });
  if (request.method !== "GET" && !head) {
    return fail(405, "method_not_allowed", "Method not allowed. Use GET or HEAD.", { Allow: "GET, HEAD" });
  }
  const url = new URL(request.url);
  const query = parseQuery(url.searchParams);
  if (!query.ok) return fail(400, "invalid_parameters", "One or more query parameters are not valid.");
  const catalog = isOfPublication(directory, data.meta) ? directory.catalog() : null;
  if (!catalog) return incomplete();
  const today = query.query.max_age_months === undefined ? undefined : utcToday();
  const { data: rows, ...counts } = runPrepared(catalog.prepared, query.query, today);
  const slices: Uint8Array[] = [];
  for (const row of rows) {
    const slice = data.slice(row);
    if (!slice) return incomplete();
    slices.push(slice);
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
  for (const [i, slice] of slices.entries()) {
    if (i > 0) chunks.push(COMMA);
    chunks.push(slice);
  }
  chunks.push(ENTRIES_TAIL);
  return new Response(concatBytes(chunks), { status: 200, headers });
}
