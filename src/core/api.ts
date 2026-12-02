// The read-only HTTP API, as one function of (request, the data of a publication). The Worker calls it with the index
// of its own bundle (src/core/bundle.ts) and the files of its build; the build and the tests with the same parts read
// from the published folder. It never fetches anything outside them.
//
// Resources: providers, entries (a model at a provider), models (canonical), evaluations and listings (every model a
// provider offers, since 1.5.0). Every collection answers `{ meta, total, limit, offset, next_offset, data }`; every
// single object `{ meta, data }`.
//
// What a request costs (docs/design/static-at-deploy.md, section 2.2): it reads a few small files or none, and never
// parses what it only passes on. The summaries are bytes, copied into an answer as they are; a listing, a provider's
// entries in full, a document and the exports are files passed through; the envelope around a stored file (its
// `meta`) is written here, so that a stored file changes only when its own content does. tests/work.test.ts holds every
// route to it.
import type { BundleData, BundleModel } from "./bundle.ts";
import type { Index } from "./entries.ts";
import { acceptsGzip } from "./gzip-export.ts";
import { noticeText } from "./notice.ts";
import { API_VERSION } from "./openapi.ts";
import {
  DEFAULT_LIMIT,
  FULL_LISTING_LIMIT,
  CORRECTION_PARAMS,
  CACHE_EVALUATION_PARAMS,
  LIMIT_EVALUATION_PARAMS,
  LISTING_PARAMS,
  MODEL_PARAMS,
  PI_PROVIDER_PARAMS,
  parseParams,
  parseQuery,
  PROVIDER_PARAMS,
  PROVIDER_VIEW_PARAMS,
  runQuery,
  utcToday,
  type ParamDoc,
  type QueryRow,
} from "./query.ts";
import { canonicalModels, DOCUMENTS, page, type CanonicalModelDetail, type Correction, type EvaluationRecord } from "./resources.ts";
import type { Listing } from "./listings.ts";
import type { PiProvider } from "./pi-providers.ts";
import { readingsFile } from "./readings.ts";
import type { Meta } from "./schema.ts";
import { isRunId, isScenarioVersion, WORKDAY_FILES } from "./workday.ts";

export type { BundleModel } from "./bundle.ts";

/** What the API answers from: the bundle's data, and the files of the build. */
export interface ApiData extends BundleData {
  /** A file of the build, such as /data/listings/openai.json. Null when missing. */
  asset(path: string): Promise<Response | null>;
}

/** The binding of the build's files, as the Worker has it (env.ASSETS). */
export interface AssetBinding { fetch(request: Request | string): Promise<Response> }

export const BASE = "/api/v1";

export function apiHeaders(meta: Meta, extra: Record<string, string> = {}): Headers {
  return new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, If-None-Match",
    "Access-Control-Expose-Headers": "ETag, X-Dataset-Version, X-Dataset-Generated-At, X-Upstream-Fetched-At",
    "Cache-Control": "public, max-age=300, stale-while-revalidate=3600",
    "X-Content-Type-Options": "nosniff",
    "X-Dataset-Version": meta.dataset_version,
    "X-Dataset-Generated-At": meta.generated_at,
    "X-Upstream-Fetched-At": meta.upstream.fetched_at,
    ...extra,
  });
}

function fail(meta: Meta, status: number, code: string, message: string, details?: unknown, extra: Record<string, string> = {}): Response {
  const body = { error: { code, message, ...(details === undefined ? {} : { details }) } };
  return new Response(JSON.stringify(body), { status, headers: apiHeaders(meta, { "Cache-Control": "no-store", ...extra }) });
}

export function brief(meta: Meta): { dataset_version: string; generated_at: string; upstream_fetched_at: string } {
  return { dataset_version: meta.dataset_version, generated_at: meta.generated_at, upstream_fetched_at: meta.upstream.fetched_at };
}

export function etagMatches(request: Request, etag: string): boolean {
  const header = request.headers.get("If-None-Match");
  if (!header) return false;
  return header.split(",").some((item) => {
    const value = item.trim();
    return value === "*" || value === etag || value === `W/${etag}`;
  });
}

/** A validator for the actual representation, including metadata and contract/template changes. */
export async function representationTag(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return `"${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}"`;
}

/** A part of a JSON body: text, bytes as they are (a summary), or a stream passed through as it comes (a file). */
export type BodyPart = string | Uint8Array | ReadableStream<Uint8Array>;

/** A JSON body written piece by piece and never assembled: the bytes are those of the one JSON text the parts make. */
export function streamedBody(parts: () => Iterable<BodyPart> | AsyncIterable<BodyPart>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let iterator: Iterator<BodyPart> | AsyncIterator<BodyPart> | null = null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!iterator) {
        const source = parts();
        iterator = Symbol.asyncIterator in source ? source[Symbol.asyncIterator]() : source[Symbol.iterator]();
      }
      for (;;) {
        if (reader) {
          const chunk = await reader.read();
          if (!chunk.done) {
            controller.enqueue(chunk.value);
            return;
          }
          reader = null;
        }
        const next = await iterator.next();
        if (next.done) {
          controller.close();
          return;
        }
        const value = next.value;
        if (typeof value === "string") {
          if (value.length > 0) {
            controller.enqueue(encoder.encode(value));
            return;
          }
        } else if (value instanceof Uint8Array) {
          if (value.length > 0) {
            controller.enqueue(value);
            return;
          }
        } else reader = value.getReader();
      }
    },
    async cancel(reason) {
      await reader?.cancel(reason);
      await iterator?.return?.();
    },
  });
}

/** The parts of a JSON array of summaries, each the bytes the bundle holds. */
function* summaryArray(data: BundleData, rows: readonly QueryRow[]): Iterable<string | Uint8Array> {
  yield "[";
  for (let i = 0; i < rows.length; i += 1) {
    if (i > 0) yield ",";
    yield data.summary(rows[i]!);
  }
  yield "]";
}

/** The entry a path names: the provider is the first segment, the model id is the rest, slashes and all. */
export function refFromPath(rest: string): string | null {
  try {
    const ref = rest.split("/").map(decodeURIComponent).join("/");
    return ref.includes("/") && !ref.startsWith("/") && !ref.endsWith("/") ? ref : null;
  } catch {
    return null;
  }
}

/** What is looked up by key in a publication's data, worked out once per bundle (the rows are its own). */
interface Lookups { byRef: Map<string, QueryRow>; byProvider: Map<string, QueryRow[]>; models: Map<string, BundleModel> }
const lookups = new WeakMap<readonly QueryRow[], Lookups>();
function lookupsOf(data: BundleData): Lookups {
  let found = lookups.get(data.rows);
  if (!found) {
    const byRef = new Map<string, QueryRow>();
    const byProvider = new Map<string, QueryRow[]>();
    for (const row of data.rows) {
      byRef.set(row.ref, row);
      (byProvider.get(row.provider) ?? byProvider.set(row.provider, []).get(row.provider)!).push(row);
    }
    found = { byRef, byProvider, models: new Map(data.models.map((model) => [model.id, model])) };
    lookups.set(data.rows, found);
  }
  return found;
}

/** A canonical model as the API lists it: the bundle's, without the refs of its entries. */
function listedModel(model: BundleModel): Omit<BundleModel, "refs"> {
  const { refs: _refs, ...rest } = model;
  return rest;
}

/**
 * The exports stored as gzip, each with the head the Worker writes in front of its stored part: the part that names the
 * publication (src/core/gzip-export.ts). /api.json names none and is stored whole.
 */
export const EXPORTS: Readonly<Record<string, { file: string; head: (meta: Meta) => string }>> = {
  "/api.json": { file: "/api.json.deflate", head: () => "" },
  "/data/catalog.json": { file: "/data/catalog.json.deflate", head: (meta) => `{"meta":${JSON.stringify(brief(meta))},"data":` },
  "/data/index.json": { file: "/data/index.json.deflate", head: (meta) => `${JSON.stringify(brief(meta)).slice(0, -1)},"providers":` },
};

/** The gzip downloads of /data/: each the export's gzip as a file of its own (application/gzip, no Content-Encoding). */
export const DOWNLOADS: Readonly<Record<string, string>> = { "/data/index.json.gz": "/data/index.json", "/data/catalog.json.gz": "/data/catalog.json" };

/** An export's gzip: its prefix and trailer from the bundle around its stored file, passed through. Null where either is missing. */
async function exportGzip(data: ApiData, path: string): Promise<ReadableStream<Uint8Array> | null> {
  const frame = data.exports[path];
  const asset = frame ? await data.asset(EXPORTS[path]!.file) : null;
  if (!frame || !asset?.body) return null;
  return streamedBody(() => [frame.prefix, asset.body!, frame.trailer]);
}

/** The bare files of the build that are answered in their `{ meta, data }` (the Worker writes the envelope). */
const ENVELOPED = /^\/data\/(listings|evaluations|corrections)\.json$|^\/data\/(listings|readings)\/[^/]+\.json$/;

export async function handleApi(request: Request, data: ApiData): Promise<Response> {
  const { meta } = data;
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: apiHeaders(meta, { "Access-Control-Max-Age": "86400" }) });
  if (request.method !== "GET" && request.method !== "HEAD") {
    return fail(meta, 405, "method_not_allowed", "This API is read-only. Use GET.", undefined, { Allow: "GET, HEAD, OPTIONS" });
  }

  /**
   * One validator for every answer, known before its body: made of what decides its bytes, the version of the API, the
   * publication, the path and the query, and today's date where the query counts back from it (max_age_months). No
   * answer is hashed.
   */
  const tagOf = (today?: string): Promise<string> => representationTag(`${API_VERSION}:${meta.dataset_version}:${meta.generated_at}:${path}?${url.searchParams.toString()}${today ? `:${today}` : ""}`);
  const send = (body: BodyInit | null, tag: string, extra: Record<string, string> = {}, init: Record<string, unknown> = {}): Response => {
    const responseHeaders = apiHeaders(meta, { ETag: tag, ...extra });
    if (etagMatches(request, tag)) return new Response(null, { status: 304, headers: responseHeaders });
    return new Response(request.method === "HEAD" ? null : body, { status: 200, headers: responseHeaders, ...init });
  };
  /** An answer whose body is worked out here: only when the client does not hold it already. */
  const answer = async (body: () => BodyInit | Promise<BodyInit>, today?: string): Promise<Response> => {
    const tag = await tagOf(today);
    if (etagMatches(request, tag) || request.method === "HEAD") return send(null, tag);
    return send(await body(), tag);
  };
  const json = (value: () => unknown | Promise<unknown>): Promise<Response> => answer(async () => JSON.stringify(await value()));
  const head = (): string => `{"meta":${JSON.stringify(brief(meta))}`;
  const missing = (file: string): Response => fail(meta, 503, "snapshot_incomplete", `The published snapshot has no ${file}. Try again after the next publication.`);
  /**
   * A stored file passed through, never parsed: whole, or as `data` of the envelope. The file is read before the
   * conditional, since a 304 (`If-None-Match: *` too) is for a file that is there (RFC 9110, section 13.1.2); where
   * the answer has no body, its stream is let go.
   */
  const passed = async (asset: Response, envelope: boolean): Promise<Response> => {
    const tag = await tagOf();
    if (etagMatches(request, tag) || request.method === "HEAD") {
      await asset.body?.cancel();
      return send(null, tag);
    }
    return send(envelope ? streamedBody(() => [`${head()},"data":`, asset.body!, "}"]) : asset.body, tag);
  };
  const enveloped = async (file: string, what = file): Promise<Response> => {
    const asset = await data.asset(file);
    return asset?.body ? passed(asset, true) : missing(what);
  };
  /** A stored file of the build read as JSON: only the small lists the routes below filter. */
  const parsed = async <T>(file: string): Promise<T | Response> => {
    const asset = await data.asset(file);
    return asset ? ((await asset.json()) as T) : missing(file);
  };
  /** The validated parameters of this request, or the 400 that says what is wrong with them. */
  const params = (docs: readonly ParamDoc[]): Record<string, unknown> | Response => {
    const result = parseParams(url.searchParams, docs, true);
    return result.ok ? result.values : fail(meta, 400, "invalid_parameters", "One or more query parameters are not valid.", result.errors);
  };
  const paging = (values: Record<string, unknown>): [number, number] => [(values.limit as number | undefined) ?? DEFAULT_LIMIT, (values.offset as number | undefined) ?? 0];
  const under = (prefix: string): string | null => (path.startsWith(`${BASE}/${prefix}/`) ? path.slice(`${BASE}/${prefix}/`.length) : null);

  // The compatibility exports share headers and conditional/HEAD behaviour with the versioned API.
  if (path === "/api.json" || path === "/data/catalog.json") return sendExport(request, data, path, await tagOf());

  if (path === `${BASE}/meta`) {
    const values = params([]);
    return values instanceof Response ? values : json(() => ({ meta: brief(meta), data: meta }));
  }
  if (path === `${BASE}/openapi.json`) {
    const values = params([]);
    if (values instanceof Response) return values;
    const asset = await data.asset("/data/openapi.json");
    return asset?.body ? passed(asset, false) : missing("/data/openapi.json");
  }
  if (path === `${BASE}/catalog`) {
    const values = params([]);
    return values instanceof Response ? values : sendExport(request, data, "/data/catalog.json", await tagOf());
  }
  if (path === `${BASE}/facets`) {
    const values = params([]);
    return values instanceof Response ? values : enveloped("/data/facets.json");
  }
  if (path === `${BASE}/corrections`) {
    const values = params(CORRECTION_PARAMS);
    if (values instanceof Response) return values;
    return answer(async () => {
      const all = await parsed<Correction[]>("/data/corrections.json");
      if (all instanceof Response) throw all;
      const found = all.filter((item) => !values.provider || item.provider === values.provider);
      return JSON.stringify({ meta: brief(meta), ...page(found, ...paging(values)) });
    }).catch(rethrown);
  }
  // ---- Pi's providers: which providers.dev provider each is, with an API key and with a login. Since 1.10.0.
  if (path === `${BASE}/pi-providers`) {
    const values = params(PI_PROVIDER_PARAMS);
    if (values instanceof Response) return values;
    return answer(async () => {
      const all = await parsed<PiProvider[]>("/data/pi-providers.json");
      if (all instanceof Response) throw all;
      const wanted = values.pi_provider as string[] | undefined;
      const found = all.filter((item) => !wanted || wanted.includes(item.pi_provider));
      return JSON.stringify({ meta: brief(meta), ...page(found, ...paging(values)) });
    }).catch(rethrown);
  }
  // ---- the working-day benchmark (src/core/workday.ts): three files of the build, each passed through. Since 1.23.0.
  if (path === `${BASE}/benchmarks/working-day`) {
    const values = params([]);
    return values instanceof Response ? values : enveloped(WORKDAY_FILES.benchmark, "working-day benchmark");
  }
  const workdayRun = under("benchmarks/working-day/runs");
  const workdayScenario = under("benchmarks/working-day/scenarios");
  if (workdayRun !== null || workdayScenario !== null) {
    let id: string;
    try {
      id = decodeURIComponent((workdayRun ?? workdayScenario)!);
    } catch {
      return fail(meta, 400, "invalid_parameters", "The path is not valid URL encoding.");
    }
    const values = params([]);
    if (values instanceof Response) return values;
    // A run or a scenario exists where the build wrote its file; an id of another shape names nothing.
    const asset = workdayRun !== null ? (isRunId(id) ? await data.asset(WORKDAY_FILES.run(id)) : null) : isScenarioVersion(id) ? await data.asset(WORKDAY_FILES.scenario(id)) : null;
    if (!asset?.body) {
      return workdayRun !== null
        ? fail(meta, 404, "run_not_found", `No run "${id}" of the working-day benchmark. GET ${BASE}/benchmarks/working-day lists the runs.`)
        : fail(meta, 404, "scenario_not_found", `No scenario version "${id}" of the working-day benchmark. GET ${BASE}/benchmarks/working-day lists the scenarios.`);
    }
    return passed(asset, true);
  }

  const document = under("docs");
  if (document !== null) {
    const values = params([]);
    if (values instanceof Response) return values;
    if (!(DOCUMENTS as readonly string[]).includes(document)) return fail(meta, 404, "not_found", "No such reference document.");
    return enveloped(`/reference-content/docs/${document}.json`, `the ${document} document`);
  }

  // ---- providers
  if (path === `${BASE}/providers`) {
    const values = params(PROVIDER_PARAMS);
    if (values instanceof Response) return values;
    const access = values.access as string[] | undefined;
    const origin = values.origin as string[] | undefined;
    const words = String(values.q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    return json(() => {
      const found = data.providers.filter((provider) => (!access || access.includes(provider.access)) && (!origin || origin.includes(provider.origin)) && words.every((word) => `${provider.id} ${provider.name}`.toLowerCase().includes(word)))
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      return { meta: brief(meta), ...page(found, ...paging(values)) };
    });
  }
  const providerId = under("providers");
  if (providerId !== null) {
    let id: string;
    try {
      id = decodeURIComponent(providerId);
    } catch {
      return fail(meta, 400, "invalid_parameters", "The provider id is not valid URL encoding.");
    }
    const provider = data.providers.find((item) => item.id === id);
    if (!provider) return fail(meta, 404, "provider_not_found", `No provider "${id}". GET ${BASE}/providers lists them.`);
    const values = params(PROVIDER_VIEW_PARAMS);
    if (values instanceof Response) return values;
    const tag = await tagOf();
    if (etagMatches(request, tag) || request.method === "HEAD") return send(null, tag);
    const entries = [...(lookupsOf(data).byProvider.get(id) ?? [])].sort((a, b) => a.name.localeCompare(b.name) || a.model.localeCompare(b.model));
    // The same keys in both views: `models` is null until it is asked for. The full entries are the published file
    // of the provider's models, passed through as it is.
    const asset = values.view === "full" ? await data.asset(`/data/provider-models/${id}.json`) : null;
    if (values.view === "full" && !asset?.body) return missing(`/data/provider-models/${id}.json`);
    return send(streamedBody(function* () {
      yield `${head()},"data":{"provider":${JSON.stringify(provider)},"entries":`;
      yield* summaryArray(data, entries);
      yield ',"models":';
      yield asset?.body ?? "null";
      yield "}}";
    }), tag);
  }

  // ---- listings: every model a provider offers, measured or not. Since 1.5.0.
  if (path === `${BASE}/listings`) {
    const values = params(LISTING_PARAMS);
    if (values instanceof Response) return values;
    // In full each listing of the page is a file of its own, passed through: a page in full holds at most
    // FULL_LISTING_LIMIT, by default as many (since 1.5.1).
    const full = values.view === "full";
    const [limit, offset] = [(values.limit as number | undefined) ?? (full ? FULL_LISTING_LIMIT : DEFAULT_LIMIT), (values.offset as number | undefined) ?? 0];
    if (full && limit > FULL_LISTING_LIMIT) return fail(meta, 400, "invalid_parameters", "One or more query parameters are not valid.", [{ param: "limit", message: `Must be between 1 and ${FULL_LISTING_LIMIT} with view=full.` }]);
    const tag = await tagOf();
    if (etagMatches(request, tag) || request.method === "HEAD") return send(null, tag);
    // Every listing with models: null. The same keys in both views: `models` is null until it is asked for.
    const all = await parsed<Listing[]>("/data/listings.json");
    if (all instanceof Response) return all;
    const providers = values.provider as string[] | undefined;
    const bases = values.basis as string[] | undefined;
    const found = all.filter((item) => (!providers || providers.includes(item.provider)) && (!bases || bases.includes(item.basis)));
    const shown = page(found, limit, offset);
    if (!full) return send(JSON.stringify({ meta: brief(meta), ...shown }), tag);
    // In full: the file of each listing of the page, and nothing more, each passed through as it is.
    const files = await Promise.all(shown.data.map((item) => data.asset(`/data/listings/${encodeURIComponent(item.provider)}.json`)));
    if (files.some((file) => !file?.body)) return missing("a listing's file");
    const { data: _data, ...counts } = shown;
    return send(streamedBody(function* () {
      yield `${JSON.stringify({ meta: brief(meta), ...counts }).slice(0, -1)},"data":[`;
      for (let i = 0; i < files.length; i += 1) {
        if (i > 0) yield ",";
        yield files[i]!.body!;
      }
      yield "]}";
    }), tag);
  }
  const listingId = under("listings");
  if (listingId !== null) {
    let id: string;
    try {
      id = decodeURIComponent(listingId);
    } catch {
      return fail(meta, 400, "invalid_parameters", "The provider id is not valid URL encoding.");
    }
    const values = params([]);
    if (values instanceof Response) return values;
    // A provider has a listing where the build wrote its file: no file, no listing, whatever the request holds.
    const asset = await data.asset(`/data/listings/${encodeURIComponent(id)}.json`);
    if (!asset?.body) {
      const provider = data.providers.some((item) => item.id === id);
      return fail(meta, 404, "listing_not_found", provider ? `The provider "${id}" has no listing: no source has a model list for it.` : `No provider "${id}". GET ${BASE}/listings lists the listings.`);
    }
    return passed(asset, true);
  }

  // ---- readings: every model of a provider as a client reads it, every value chosen when the data is built. Since 1.25.0.
  const readingsId = under("readings");
  if (readingsId !== null) {
    let id: string;
    try {
      id = decodeURIComponent(readingsId);
    } catch {
      return fail(meta, 400, "invalid_parameters", "The provider id is not valid URL encoding.");
    }
    const values = params([]);
    if (values instanceof Response) return values;
    // Every provider has its file, with no reading where it has no entry and no listing.
    if (!data.providers.some((item) => item.id === id)) return fail(meta, 404, "provider_not_found", `No provider "${id}". GET ${BASE}/providers lists them.`);
    const asset = await data.asset(readingsFile(id));
    return asset?.body ? passed(asset, true) : missing(`the readings of ${id}`);
  }

  // ---- entries: a model at a provider
  if (path === `${BASE}/entries`) {
    const query = parseQuery(url.searchParams, true);
    if (!query.ok) return fail(meta, 400, "invalid_parameters", "One or more query parameters are not valid.", query.errors);
    // The answer counts back from today where the query asks for an age: its validator changes with the day.
    const today = utcToday();
    const tag = await tagOf(query.query.max_age_months === undefined ? undefined : today);
    if (etagMatches(request, tag) || request.method === "HEAD") return send(null, tag);
    const { data: rows, ...counts } = runQuery(data.rows, query.query, today);
    return send(joined([`${JSON.stringify({ meta: brief(meta), ...counts }).slice(0, -1)},"data":`, ...summaryArray(data, rows), "}"]), tag);
  }
  const entryPath = under("entries");
  if (entryPath !== null) {
    const ref = refFromPath(entryPath);
    if (!ref) return fail(meta, 400, "invalid_parameters", `Name the entry as ${BASE}/entries/{provider}/{model}. The model id may contain slashes.`);
    const values = params([]);
    if (values instanceof Response) return values;
    const row = lookupsOf(data).byRef.get(ref);
    if (!row) return fail(meta, 404, "entry_not_found", `No entry "${ref}". GET ${BASE}/entries?q=… searches them.`);
    const tag = await tagOf();
    if (etagMatches(request, tag) || request.method === "HEAD") return send(null, tag);
    // The entry in full from its shard, the one file this reads: at most 40 entries or 256 KB (SHARD_BYTES).
    const shard = await data.asset(`/data/entries/${row.provider}/${row.shard}.json`);
    const entry = shard ? ((await shard.json()) as Record<string, unknown>)[row.model] : undefined;
    if (!entry) return missing("this entry's file");
    const provider = data.providers.find((item) => item.id === row.provider);
    return send(joined([`${head()},"data":{${provider ? `"provider":${JSON.stringify(provider)},` : ""}"summary":`, data.summary(row), `,"entry":${JSON.stringify(entry)}}}`]), tag);
  }

  // ---- models: canonical
  if (path === `${BASE}/models`) {
    const values = params(MODEL_PARAMS);
    if (values instanceof Response) return values;
    const words = String(values.q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    return json(() => {
      const found = data.models.filter((model) => (!values.lab || model.lab === values.lab) && words.every((word) => `${model.id} ${model.name}`.toLowerCase().includes(word)));
      return { meta: brief(meta), ...page(found.map(listedModel), ...paging(values)) };
    });
  }
  const modelPath = under("models");
  if (modelPath !== null) {
    const id = refFromPath(modelPath);
    if (!id) return fail(meta, 400, "invalid_parameters", `Name the model as ${BASE}/models/{lab}/{model}.`);
    const values = params([]);
    if (values instanceof Response) return values;
    const found = lookupsOf(data);
    const model = found.models.get(id);
    if (!model) return fail(meta, 404, "model_not_found", `No canonical model "${id}". GET ${BASE}/models?q=… searches them.`);
    return answer(() => {
      const rows = model.refs.map((ref) => found.byRef.get(ref)!);
      return joined([`${head()},"data":${JSON.stringify(listedModel(model)).slice(0, -1)},"entries":`, ...summaryArray(data, rows), "}}"]);
    });
  }

  // ---- evaluations: two lists, since a cache evaluation and a limit evaluation are different records
  const kind = path === `${BASE}/evaluations/cache` ? "cache" : path === `${BASE}/evaluations/limits` ? "limit" : null;
  if (path === `${BASE}/evaluations`) return fail(meta, 404, "not_found", `Evaluations are listed by kind: GET ${BASE}/evaluations/cache and GET ${BASE}/evaluations/limits.`);
  if (kind) {
    const values = params(kind === "cache" ? CACHE_EVALUATION_PARAMS : LIMIT_EVALUATION_PARAMS);
    if (values instanceof Response) return values;
    const providers = values.provider as string[] | undefined;
    const clients = values.client as string[] | undefined;
    return answer(async () => {
      const all = await parsed<EvaluationRecord[]>("/data/evaluations.json");
      if (all instanceof Response) throw all;
      const found = all.filter(
        (item) =>
          item.kind === kind &&
          (!providers || providers.includes(item.entry_ref.slice(0, item.entry_ref.indexOf("/")))) &&
          (!values.entry || item.entry_ref === values.entry) &&
          (!values.retention_profile || (item.kind === "cache" && item.retention_profile === values.retention_profile)) &&
          (!clients || clients.includes(item.client)),
      );
      return JSON.stringify({ meta: brief(meta), ...page(found, ...paging(values)) });
    }).catch(rethrown);
  }

  return fail(meta, 404, "not_found", `No such endpoint. GET ${BASE}/openapi.json describes the API.`);
}

/** A failure answer thrown out of a body (a missing file) is the answer; anything else stays an error. */
function rethrown(error: unknown): Response {
  if (error instanceof Response) return error;
  throw error;
}

/** The parts of a JSON text as one array of bytes: an answer of a few hundred summaries at most. */
function joined(parts: Iterable<string | Uint8Array>): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const bytes = [...parts].map((part) => (typeof part === "string" ? encoder.encode(part) : part));
  const out = new Uint8Array(bytes.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of bytes) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/**
 * The Accept-Encoding the client sent. Cloudflare gives a Worker `Accept-Encoding: br, gzip` whatever the client sent,
 * and keeps the client's own in `request.cf.clientAcceptEncoding` (empty where it sent none); wrangler dev does the
 * same. Elsewhere (the build, the tests) the request's header is the client's.
 */
export function clientAcceptEncoding(request: Request): string | null {
  const cf = (request as Request & { cf?: { clientAcceptEncoding?: string } }).cf;
  return typeof cf?.clientAcceptEncoding === "string" ? cf.clientAcceptEncoding : request.headers.get("Accept-Encoding");
}

/**
 * An export stored as gzip (EXPORTS), never parsed: to a client that asked for gzip it is passed on as stored, between
 * its prefix and trailer, with `Content-Encoding: gzip`. To one that did not (a plain `curl` sends no Accept-Encoding,
 * and is then given what the Worker sends as it is), it is inflated on the way, as it was before the exports were
 * passed through: that request alone costs what it did. Its files are read before the conditional: a 304 is for an
 * export that is there.
 */
async function sendExport(request: Request, data: ApiData, path: string, tag: string): Promise<Response> {
  const { meta } = data;
  const gzip = acceptsGzip(clientAcceptEncoding(request));
  const etag = gzip ? `${tag.slice(0, -1)}-gzip"` : tag;
  const headers = apiHeaders(meta, { ETag: etag, Vary: "Accept-Encoding", ...(gzip ? { "Content-Encoding": "gzip" } : {}) });
  const stored = await exportGzip(data, path);
  if (!stored) return fail(meta, 503, "snapshot_incomplete", `The published snapshot has no ${path}. Try again after the next publication.`);
  if (etagMatches(request, etag) || request.method === "HEAD") {
    await stored.cancel();
    return new Response(null, { status: etagMatches(request, etag) ? 304 : 200, headers });
  }
  if (!gzip) return new Response(stored.pipeThrough(new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array<ArrayBuffer>, Uint8Array>), { status: 200, headers });
  // Passed on as it is: the Worker's runtime must not encode it again (Cloudflare's `encodeBody: "manual"`).
  return new Response(stored, { status: 200, headers, encodeBody: "manual" } as ResponseInit);
}

/**
 * /data/…: the files of the build as clients read them. The exports as above, and as gzip downloads (DOWNLOADS); the
 * bare lists and the listings in their `{ meta, data }`; /data/meta.json and /data/NOTICE.txt from the meta; anything
 * else as stored. The stored deflate files are parts of an export, not addresses.
 */
export async function handleData(request: Request, data: ApiData): Promise<Response> {
  const { meta } = data;
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  const path = new URL(request.url).pathname;
  const notFound = (): Response => new Response("Not found", { status: 404 });
  const body = (value: BodyInit | null): BodyInit | null => (request.method === "HEAD" ? null : value);
  if (path === "/data/index.json") return sendExport(request, data, path, await representationTag(`${API_VERSION}:${meta.dataset_version}:${meta.generated_at}:${path}`));
  const download = DOWNLOADS[path];
  if (download) {
    const stored = await exportGzip(data, download);
    if (!stored) return notFound();
    if (request.method === "HEAD") await stored.cancel();
    return new Response(body(stored), { headers: apiHeaders(meta, { "Content-Type": "application/gzip" }) });
  }
  if (path === "/data/meta.json") return new Response(body(JSON.stringify(meta)), { headers: apiHeaders(meta, { "Content-Type": "application/json" }) });
  if (path === "/data/NOTICE.txt") return new Response(body(noticeText(meta)), { headers: apiHeaders(meta, { "Content-Type": "text/plain; charset=utf-8" }) });
  if (path.endsWith(".deflate")) return notFound();
  const asset = await data.asset(path);
  if (!asset) return notFound();
  const headers = apiHeaders(meta, { "Content-Type": asset.headers.get("Content-Type") ?? "application/json" });
  if (ENVELOPED.test(path) && asset.body) return new Response(body(streamedBody(() => [`{"meta":${JSON.stringify(brief(meta))},"data":`, asset.body!, "}"])), { headers });
  return new Response(body(asset.body), { headers });
}

/** The canonical models of an index with their entries, worked out once per index: for the build (sitemaps, pages). */
const modelsOf = new WeakMap<Index, CanonicalModelDetail[]>();
export function modelsFor(index: Index): CanonicalModelDetail[] {
  let models = modelsOf.get(index);
  if (!models) modelsOf.set(index, (models = canonicalModels(index.entries)));
  return models;
}
