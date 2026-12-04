import { apiHeaders, etagMatches, representationTag, type ApiData } from "../api.ts";
import type { z } from "zod";
import { RETRY_AFTER_S } from "../pages.ts";
import type { Meta } from "./contract.ts";

export const V2_ASSETS = "/data/v2";
export const isV2 = (path: string): boolean => path === "/api/v2" || path.startsWith("/api/v2/");
const providerId = /^[a-z0-9][a-z0-9._-]*$/;

export function readingDirectory(bytes: string) {
  const meta = JSON.parse(bytes) as z.infer<typeof Meta>;
  return { bytes, meta, providers: new Set(meta.directory.providers) };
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
  const incomplete = () => fail(503, "snapshot_incomplete", "The published snapshot is unavailable. Try again shortly.", { "Retry-After": String(RETRY_AFTER_S) });
  if (request.method === "OPTIONS") {
    headers.set("Access-Control-Max-Age", "86400");
    return new Response(null, { status: 204, headers });
  }
  if (request.method !== "GET" && !head) {
    return fail(405, "method_not_allowed", "This API is read-only. Use GET.", { Allow: "GET, HEAD, OPTIONS" });
  }
  const isMeta = path === "/api/v2/meta";
  const isExamples = path === "/api/v2/examples.json";
  const match = /^\/api\/v2\/readings\/([^/]+)$/.exec(path);
  if (!isMeta && !isExamples && !match) return notFound();
  if (url.searchParams.size > 0) return fail(400, "invalid_parameters", "This resource accepts no query parameters.");

  if (!isExamples && (!directory || directory.meta.contract_version !== 2 ||
    directory.meta.dataset_version !== data.meta.dataset_version || directory.meta.generated_at !== data.meta.generated_at)) return incomplete();
  let piece = isExamples ? "examples.json" : "meta.json";
  if (match) {
    let provider: string;
    try { provider = decodeURIComponent(match[1]!); } catch { return notFound(); }
    if (!providerId.test(provider)) return notFound();
    if (!directory?.providers.has(provider)) return notFound();
    piece = `readings/${provider}.json`;
  }
  const asset = isMeta ? new Response(directory!.bytes) : await data.asset(`${V2_ASSETS}/${piece}`);
  if (!asset?.body) return incomplete();
  if (isExamples) {
    // Worked cases have their own pinned publication, independent of the current data refresh.
    for (const name of ["X-Dataset-Version", "X-Dataset-Generated-At", "X-Upstream-Fetched-At"]) headers.delete(name);
  }
  const tag = asset.headers.get("ETag") ?? await representationTag(`v2:${data.meta.dataset_version}:${data.meta.generated_at}:${piece}`);
  headers.set("ETag", tag);
  const unchanged = etagMatches(request, tag);
  if (head || unchanged) await asset.body.cancel();
  return new Response(head || unchanged ? null : asset.body, { status: unchanged ? 304 : 200, headers });
}
