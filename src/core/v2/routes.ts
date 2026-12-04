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

/** The asset binding decodes path segments, so the public routing guard does the same. */
export function isPrivateV2Asset(path: string): boolean {
  try {
    const segments: string[] = [];
    for (const segment of decodeURIComponent(path).split("/")) {
      if (segment === "..") segments.pop();
      else if (segment && segment !== ".") segments.push(segment);
    }
    return `/${segments.slice(0, 2).join("/")}` === V2_ASSETS;
  } catch {
    return false;
  }
}
