export const API_VERSION = "2.0.0";
export const V2_BASE = "/api/v2";
export const V2_ASSETS = "/data/v2";
export const EXPANSIONS = ["evaluations", "evidence"] as const;
export type Expansion = (typeof EXPANSIONS)[number];

export const V2_PATHS = {
  entries: `${V2_BASE}/entries`,
  entry: `${V2_BASE}/entries/{provider}/{model}`,
  providers: `${V2_BASE}/providers`,
  provider: `${V2_BASE}/providers/{provider}`,
  readings: `${V2_BASE}/readings/{provider}`,
  meta: `${V2_BASE}/meta`,
  openapi: `${V2_BASE}/openapi.json`,
  docs: `${V2_BASE}/docs/api`,
  examples: `${V2_BASE}/examples.json`,
} as const;

/** A Worker from one publication cannot read live assets from another. The examples have their own fixed snapshot. */
export const v2Generation = (meta: { generated_at: string; dataset_version: string }): string =>
  `${meta.dataset_version}-${meta.generated_at.replaceAll(":", "")}`;

export function parseExpand(values: readonly string[]): Expansion[] | null {
  if (values.length === 0) return [];
  if (values.length !== 1) return null;
  const options = values[0]!.split(",");
  const wanted = new Set(options);
  const found = EXPANSIONS.filter((item) => wanted.has(item));
  return found.length === options.length ? found : null;
}

const RETIRED_DATA_FILES: ReadonlySet<string> = new Set([
  "/data/catalog.json",
  "/data/catalog.json.gz",
  "/data/index.json",
  "/data/index.json.gz",
  "/data/meta.json",
  "/data/listings.json",
  "/data/corrections.json",
  "/data/evaluations.json",
  "/data/facets.json",
  "/data/openapi.json",
  "/data/pi-providers.json",
]);

const RETIRED_DATA_DIRS: readonly string[] = [
  "/data/entries",
  "/data/listings",
  "/data/provider-models",
  "/data/readings",
];

export const PUBLIC_LICENSE_FILES: ReadonlySet<string> = new Set([
  "/data/LICENSE-models.dev.txt",
  "/data/LICENSE-pi.txt",
]);

/** Decode and resolve dot-segments as Cloudflare's asset binding does; null on invalid percent-encoding. */
export function normalizeAssetPath(path: string): string | null {
  try {
    const segments: string[] = [];
    for (const segment of decodeURIComponent(path).split("/")) {
      if (segment === "..") segments.pop();
      else if (segment && segment !== ".") segments.push(segment);
    }
    return `/${segments.join("/")}`;
  } catch {
    return null;
  }
}

/** The asset binding decodes path segments, so the public routing guard does the same. */
export function isPrivateV2Asset(path: string): boolean {
  const normalized = normalizeAssetPath(path);
  if (normalized === null) return /^\/data\/v2(?:\/|$)/i.test(path);
  return normalized === V2_ASSETS || normalized.startsWith(`${V2_ASSETS}/`);
}

/** Retired legacy public API v1, root /api.json, and legacy /data/* endpoints that now answer 410 Gone. */
export function isRetiredV1(path: string): boolean {
  if (isPrivateV2Asset(path)) return false;
  if (path === "/api/v1" || path.startsWith("/api/v1/")) return true;
  const normalized = normalizeAssetPath(path);
  if (normalized === null) return false;
  if (normalized === "/api/v1" || normalized.startsWith("/api/v1/") || normalized === "/api.json") return true;
  if (RETIRED_DATA_FILES.has(normalized)) return true;
  return RETIRED_DATA_DIRS.some((dir) => normalized === dir || normalized.startsWith(`${dir}/`));
}

/** Public /data/* assets still served by live pages (licences, NOTICE.txt, and working-day benchmark JSON). */
export function publicDataAsset(path: string): { kind: "notice" } | { kind: "license" | "benchmark"; path: string } | null {
  if (isPrivateV2Asset(path)) return null;
  const normalized = normalizeAssetPath(path);
  if (normalized === null) return null;
  if (normalized === "/data/NOTICE.txt") return { kind: "notice" };
  if (PUBLIC_LICENSE_FILES.has(normalized)) return { kind: "license", path: normalized };
  if (normalized.startsWith("/data/benchmarks/") && normalized.endsWith(".json")) {
    return { kind: "benchmark", path: normalized };
  }
  return null;
}
