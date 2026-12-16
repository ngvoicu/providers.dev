export const API_VERSION = "3.0.0";
export const CONTRACT_VERSION = 3;
export const V3_BASE = "/api/v3";
export const V3_ASSETS = "/data/v3";
/** Internal same-origin endpoint hydrating rich homepage rows using the v3 query index (never listed publicly). */
export const INTERNAL_CATALOG_ENTRIES = "/_catalog/entries";

export const V3_PATHS = {
  meta: `${V3_BASE}/meta`,
  entries: `${V3_BASE}/entries`,
  readings: `${V3_BASE}/readings/{provider}`,
  planning: `${V3_BASE}/planning`,
  examples: `${V3_BASE}/examples.json`,
  openapi: `${V3_BASE}/openapi.json`,
} as const;

/** A Worker from one publication cannot read live assets from another. The examples have their own fixed snapshot. */
export const v3Generation = (meta: { generated_at: string; dataset_version: string }): string =>
  `${meta.dataset_version}-${meta.generated_at.replaceAll(":", "")}`;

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

// eslint-disable-next-line no-control-regex
const UNSAFE_ASSET_CHARS = /[%?#\\\x00-\x1f\x7f]/;
const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;
const PUBLIC_BENCHMARK_RUN = /^\/data\/benchmarks\/working-day\/runs\/([A-Za-z0-9._-]+)\.json$/;
const PUBLIC_BENCHMARK_SCENARIO = /^\/data\/benchmarks\/working-day\/scenarios\/([A-Za-z0-9._-]+)\.json$/;
const MAX_DECODE_PASSES = 8;

const isSafeSegment = (segment: string): boolean => SAFE_SEGMENT.test(segment) && segment !== "." && segment !== "..";

function collapseSegments(path: string): string {
  const segments: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "..") segments.pop();
    else if (segment && segment !== ".") segments.push(segment);
  }
  return `/${segments.join("/")}`;
}

function decodePerSegment(path: string): string {
  return path.split("/").map((segment) => {
    try {
      return decodeURIComponent(segment);
    } catch {
      return segment;
    }
  }).join("/");
}

/**
 * Decode once and resolve dot-segments; returns null on invalid percent-encoding or if unsafe characters
 * (residual `%` double-encoding, `?`, `#`, `\`, or ASCII control bytes) remain after decoding.
 */
export function normalizeAssetPath(path: string): string | null {
  try {
    const decoded = decodeURIComponent(path);
    if (UNSAFE_ASSET_CHARS.test(decoded)) return null;
    return collapseSegments(decoded);
  } catch {
    return null;
  }
}

/** True when a path targets private /data/v3/** or eliminated /data/v2/** under raw, single, or repeated percent-decoding or backslash/query tricks. */
export function isPrivateV3Asset(path: string): boolean {
  let current = path;
  for (let pass = 0; pass <= MAX_DECODE_PASSES; pass++) {
    const beforeQuery = current.split(/[?#]/, 1)[0] ?? "";
    const collapsed = collapseSegments(beforeQuery.replaceAll("\\", "/")).toLowerCase();
    if (collapsed === V3_ASSETS || collapsed.startsWith(`${V3_ASSETS}/`)) return true;
    if (collapsed === "/data/v2" || collapsed.startsWith("/data/v2/")) return true;
    const next = decodePerSegment(current);
    if (next === current) break;
    current = next;
  }
  return false;
}

/** True when a path targets eliminated /api/v2 or /api/v2/* (raw, mixed-case, or percent-decoded). Always answers 404. */
export function isEliminatedV2(path: string): boolean {
  let current = path;
  for (let pass = 0; pass <= MAX_DECODE_PASSES; pass++) {
    const beforeQuery = current.split(/[?#]/, 1)[0] ?? "";
    const collapsed = collapseSegments(beforeQuery.replaceAll("\\", "/")).toLowerCase();
    if (collapsed === "/api/v2" || collapsed.startsWith("/api/v2/")) return true;
    const next = decodePerSegment(current);
    if (next === current) break;
    current = next;
  }
  return false;
}

/** Retired legacy public API v1, root /api.json, and legacy /data/* endpoints that now answer 410 Gone. */
export function isRetiredV1(path: string): boolean {
  if (isPrivateV3Asset(path)) return false;
  if (path === "/api/v1" || path.startsWith("/api/v1/")) return true;
  const normalized = normalizeAssetPath(path);
  if (normalized === null) return false;
  if (normalized === "/api/v1" || normalized.startsWith("/api/v1/") || normalized === "/api.json" || normalized === "/reading-examples.json") return true;
  if (RETIRED_DATA_FILES.has(normalized)) return true;
  return RETIRED_DATA_DIRS.some((dir) => normalized === dir || normalized.startsWith(`${dir}/`));
}

/** Strictly allowlisted public /data/* assets linked by live pages (licences, NOTICE.txt, and working-day benchmark JSON). */
export function publicDataAsset(path: string): { kind: "notice" } | { kind: "license" | "benchmark"; path: string } | null {
  if (isPrivateV3Asset(path)) return null;
  // eslint-disable-next-line no-control-regex
  if (/[?#\\\x00-\x1f\x7f]/.test(path)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return null;
  }
  if (UNSAFE_ASSET_CHARS.test(decoded)) return null;
  if (path.split("/").length !== decoded.split("/").length) return null;
  if (decoded.split("/").some((segment) => segment === "." || segment === "..")) return null;
  if (decoded === "/data/NOTICE.txt") return { kind: "notice" };
  if (PUBLIC_LICENSE_FILES.has(decoded)) return { kind: "license", path: decoded };
  if (decoded === "/data/benchmarks/working-day.json") return { kind: "benchmark", path: decoded };
  const run = PUBLIC_BENCHMARK_RUN.exec(decoded);
  if (run && isSafeSegment(run[1]!)) return { kind: "benchmark", path: decoded };
  const scenario = PUBLIC_BENCHMARK_SCENARIO.exec(decoded);
  if (scenario && isSafeSegment(scenario[1]!)) return { kind: "benchmark", path: decoded };
  return null;
}
