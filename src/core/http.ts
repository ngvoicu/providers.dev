// Shared HTTP header, validator and asset-binding helpers for the Worker and build-time API.
import type { BundleData } from "./bundle.ts";

/** What an answer's headers say of its publication. */
export interface PublicationMeta {
  dataset_version: string;
  generated_at: string;
  upstream: { fetched_at: string };
}

/** What the retired v1 handler (src/core/api.ts) answers its tests from: the old bundle's data, and the files of the build. */
export interface ApiData extends BundleData {
  /** A file of the build, such as /data/v3/… or /data/benchmarks/working-day.json. Null when missing. */
  asset(path: string): Promise<Response | null>;
}

/** The binding of the build's files, as the Worker has it (env.ASSETS). */
export interface AssetBinding { fetch(request: Request | string): Promise<Response> }

export function apiHeaders(meta: PublicationMeta, extra: Record<string, string> = {}): Headers {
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
