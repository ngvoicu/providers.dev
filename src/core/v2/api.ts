import type { z } from "zod";
import { linkHeader } from "../agents.ts";
import type { BundleData } from "../bundle.ts";
import { apiHeaders, etagMatches, representationTag, type ApiData } from "../http.ts";
import { noticeText } from "../notice.ts";
import { page } from "../page.ts";
import { prepare, runPrepared } from "../prepared-query.ts";
import { DEFAULT_LIMIT, filterProviders, parseParams, parseQuery, PROVIDER_PARAMS, serializeQuery, utcToday } from "../query.ts";
import { RETRY_AFTER_S, SITE } from "../site.ts";
import type { EntryJSON, Meta, SummaryJSON } from "./contract.ts";
import { API_VERSION, INTERNAL_CATALOG_ENTRIES, normalizeAssetPath, parseExpand, publicDataAsset, V2_ASSETS, V2_BASE, V2_PATHS, v2Generation } from "./routes.ts";
import { decodeWorkerIndex, isWorkerIndex, type BrowseRow, type Catalog, type PublishedSnapshot, type V2Index, type WorkerIndex } from "./worker-index.ts";

export const isV2 = (path: string): boolean => path === V2_BASE || path.startsWith(`${V2_BASE}/`);

export const RETIRED_V1_BODY = JSON.stringify({
  error: {
    code: "api_v1_retired",
    message: `API v1 has been retired. Use /api/v2/ (see ${SITE}/docs/api/ and ${SITE}${V2_PATHS.openapi}).`,
  },
});

/** Answer retired public /api/v1/**, /api.json, /reading-examples.json and legacy /data/* requests with HTTP 410 Gone. */
export function retiredV1Response(request: Request): Response {
  const normalized = normalizeAssetPath(new URL(request.url).pathname);
  const links = normalized === "/reading-examples.json"
    ? [{ href: V2_PATHS.examples, rel: "successor-version" }, { href: V2_PATHS.openapi, rel: "describedby" }]
    : [{ href: V2_PATHS.openapi, rel: "describedby" }];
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

/** Compile the v2 index once per isolate (either unified `WorkerIndex` or raw published `V2Index`). */
export function readingDirectory(bytes: string, indexText?: string) {
  const meta = JSON.parse(bytes) as z.infer<typeof Meta>;
  const snapshot = { contract_version: meta.contract_version, dataset_version: meta.dataset_version, generated_at: meta.generated_at };
  const byBundle = new WeakMap<BundleData["rows"], WeakMap<BundleData["providers"], Catalog | null>>();
  let decoded: Catalog | null | undefined;
  let rawIndex: V2Index | undefined;
  let parsedOnce = false;
  const remember = (data: BundleData, value: Catalog | null): Catalog | null => {
    let inner = byBundle.get(data.rows);
    if (!inner) {
      inner = new WeakMap();
      byBundle.set(data.rows, inner);
    }
    inner.set(data.providers, value);
    return value;
  };
  return {
    bytes, snapshot, providers: new Set(meta.directory.providers),
    catalog(data: BundleData): Catalog | null {
      if (decoded !== undefined) return decoded;
      const cached = byBundle.get(data.rows)?.get(data.providers);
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
        const candidate = parsed as Partial<WorkerIndex & V2Index>;
        if (typeof candidate.meta !== "object" || candidate.meta === null || !sameSnapshot(candidate.meta, snapshot)) return decoded = null;
        if (isWorkerIndex(candidate)) {
          try {
            return decoded = decodeWorkerIndex(candidate);
          } catch {
            return decoded = null;
          }
        }
        if ("v" in candidate) return decoded = null;
        if (!Array.isArray(candidate.entries) || !Array.isArray(candidate.providers)) return decoded = null;
        rawIndex = candidate as V2Index;
      }
      if (!rawIndex || (data.rows.length === 0 && data.providers.length === 0)) {
        return remember(data, null);
      }
      try {
        return remember(data, browseIndex(rawIndex, data));
      } catch {
        return remember(data, null);
      }
    },
  };
}

function browseIndex(index: V2Index, data: BundleData): Catalog {
  // A new Worker can see an older unversioned v2 index while deployment assets settle. Normalize its missing 2.2.0
  // field so the prepared changed sort remains usable instead of rejecting an otherwise coherent snapshot.
  const normalized = (summary: SummaryJSON): SummaryJSON => summary.changed ? summary : {
    ...summary,
    changed: {
      "models.dev": null,
      "providers.dev": summary.verified ?? null,
      "pi.dev": null,
    },
  };
  const summaries = new Map(index.entries.map((row) => {
    const summary = normalized(row);
    return [`${summary.provider}/${summary.model}`, summary];
  }));
  const headers = new Map(index.providers.map((header) => [header.id, header]));
  const providers = data.providers.map((provider) => {
    const header = headers.get(provider.id);
    if (!header) throw new Error(`Missing v2 provider ${provider.id}.`);
    return { ...provider, header };
  });
  const rows: BrowseRow[] = data.rows.map((row) => {
    const summary = summaries.get(row.ref);
    if (!summary) throw new Error(`Missing v2 summary ${row.ref}.`);
    return {
      ...row, summary, bundleRow: row,
      name: summary.name, family: summary.family, canonical_id: summary.canonical_id, type: summary.type,
      origin: summary.origin, cache: summary.cache, release_date: summary.release_date, verified: summary.verified,
      context: summary.limits.context, max_output: summary.limits.max_output, evaluation_count: summary.evaluation_count,
      price_in: summary.price.input, price_out: summary.price.output,
      safe: { differing: summary.source_conflicts, input_window: { value: summary.limits.input_window } },
    };
  });
  const byProvider = new Map<string, SummaryJSON[]>();
  for (const summary of summaries.values()) {
    const { provider } = summary;
    if (!byProvider.has(provider)) byProvider.set(provider, []);
    byProvider.get(provider)!.push(summary);
  }
  for (const entries of byProvider.values()) entries.sort((a, b) => a.name.localeCompare(b.name) || a.model.localeCompare(b.model));
  return { rows, prepared: prepare(rows), byRef: new Map(rows.map((row) => [row.ref, row])), providers, headers, byProvider };
}

export async function handleV2(request: Request, data: ApiData, directory?: ReturnType<typeof readingDirectory>): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  const head = request.method === "HEAD";
  const headers = apiHeaders(data.meta);
  const fail = (status: number, code: string, message: string, extra?: Record<string, string>) =>
    new Response(head ? null : JSON.stringify({ error: { code, message } }), {
      status, headers: apiHeaders(data.meta, { "Cache-Control": "no-store", ...extra }),
    });
  const notFound = () => fail(404, "not_found", "No such v2 resource.");
  const invalid = (message: string) => fail(400, "invalid_parameters", message);
  const incomplete = () => fail(503, "snapshot_incomplete", "The published snapshot is unavailable. Try again shortly.", { "Retry-After": String(RETRY_AFTER_S) });
  if (request.method === "OPTIONS") {
    headers.set("Access-Control-Max-Age", "86400");
    return new Response(null, { status: 204, headers });
  }
  if (request.method !== "GET" && !head) {
    return fail(405, "method_not_allowed", "This API is read-only. Use GET.", { Allow: "GET, HEAD, OPTIONS" });
  }

  const examples = path === V2_PATHS.examples;
  const metaRoute = path === V2_PATHS.meta;
  const openapi = path === V2_PATHS.openapi;
  const docs = path === V2_PATHS.docs;
  const entries = path === V2_PATHS.entries;
  const providers = path === V2_PATHS.providers;
  const providerRoute = /^\/api\/v2\/(providers|readings)\/([^/]+)$/.exec(path);
  const entryRoute = /^\/api\/v2\/entries\/([^/]+)\/(.+)$/.exec(path);
  if (!examples && !metaRoute && !openapi && !docs && !entries && !providers && !providerRoute && !entryRoute) return notFound();

  const expand = parseExpand(url.searchParams.getAll("expand"));
  if (!entries && !providers) {
    if (entryRoute) {
      if (!expand || [...url.searchParams.keys()].some((key) => key !== "expand")) return invalid("Use one expand parameter with a comma-separated selection of evidence and evaluations.");
    } else if (url.searchParams.size > 0) return invalid("This resource accepts no query parameters.");
  }
  const snapshot = directory?.snapshot;
  if (!examples && (!snapshot || snapshot.contract_version !== 2 || snapshot.dataset_version !== data.meta.dataset_version || snapshot.generated_at !== data.meta.generated_at)) return incomplete();

  const asset = (piece: string) => data.asset(`${V2_ASSETS}/${v2Generation(data.meta)}/${piece}`);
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
    return fromFile(data.asset(`${V2_ASSETS}/examples.json`), path);
  }
  if (metaRoute) return send(path, () => directory!.bytes);
  if (openapi) return fromFile(asset("openapi.json"), path);
  if (docs) {
    headers.set("Content-Type", "text/html; charset=utf-8");
    return fromFile(asset("docs-api.txt"), path);
  }

  let provider = "";
  let model = "";
  try {
    if (entryRoute) {
      provider = decodeURIComponent(entryRoute[1]!);
      model = entryRoute[2]!.split("/").map(decodeURIComponent).join("/");
    } else if (providerRoute) provider = decodeURIComponent(providerRoute[2]!);
  } catch {
    return invalid("The identifier is not valid URL encoding.");
  }
  if ((entryRoute || providerRoute) && !providerId.test(provider)) return notFound();
  if (providerRoute?.[1] === "readings") {
    if (!directory!.providers.has(provider)) return notFound();
    return fromFile(asset(`readings/${provider}.json`), `${V2_BASE}/readings/${provider}`);
  }

  const query = entries ? parseQuery(url.searchParams) : null;
  const providerQuery = providers ? parseParams(url.searchParams, PROVIDER_PARAMS) : null;
  if (query?.ok === false || providerQuery?.ok === false) return invalid("One or more query parameters are not valid.");
  const catalog = directory!.catalog(data);
  if (!catalog) return incomplete();
  if (query?.ok) {
    const today = query.query.max_age_months === undefined ? undefined : utcToday();
    return send(`${path}?${serializeQuery(query.query)}:${today ?? ""}`, () => {
      const { data: rows, ...counts } = runPrepared(catalog.prepared, query.query, today);
      return JSON.stringify({ meta: snapshot, ...counts, data: rows.map((row) => row.summary) });
    });
  }
  if (providerQuery?.ok) {
    const { values } = providerQuery;
    return send(`${path}?${url.searchParams.toString()}`, () => {
      const found = filterProviders(catalog.providers, values).map(({ header }) => header);
      return JSON.stringify({ meta: snapshot, ...page(found, (values.limit as number | undefined) ?? DEFAULT_LIMIT, (values.offset as number | undefined) ?? 0) });
    });
  }
  if (providerRoute) {
    const header = catalog.headers.get(provider);
    if (!header) return notFound();
    return send(`${V2_PATHS.providers}/${provider}`, () => JSON.stringify({ meta: snapshot, data: { provider: header, entries: catalog.byProvider.get(provider) ?? [] } }));
  }
  const row = catalog.byRef.get(`${provider}/${model}`);
  if (!row) return notFound();
  const parts = ["entries", ...expand!];
  const values = await Promise.all(parts.map(async (part) => {
    const file = await asset(`${part}/${provider}/${row.shard}.json`);
    if (!file) return undefined;
    const index = await file.json() as Record<string, unknown>;
    return Object.hasOwn(index, model) ? index[model] : undefined;
  }));
  if (values.some((value) => value === undefined)) return incomplete();
  const key = `${V2_PATHS.entries}/${provider}/${encodeURIComponent(model)}?expand=${expand!.join(",")}`;
  return send(key, () => JSON.stringify({ meta: snapshot, data: { ...(values[0] as EntryJSON), ...Object.fromEntries(expand!.map((part, index) => [part, values[index + 1]])) } }));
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
 * Queries and orders via the exact same v2 catalog index as `/api/v2/entries` so counts and row order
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
