// Record and compare every answer of the Worker's routes over one publication
// (docs/design/worker-bundle-reduction.md, section 9). Used by scripts/compare-api.ts to prove
// that bundle refactors change zero bytes and zero headers of /api/v3/* and sibling routes.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { searchPaths } from "../../src/core/calc-url.ts";
import { SITE } from "../../src/core/crawl.ts";
import type { AssetBinding } from "../../src/core/http.ts";
import { SITE_DEFAULT, SORT_KEYS } from "../../src/core/query.ts";
import { INTERNAL_CATALOG_ENTRIES, V3_PATHS, v3Generation } from "../../src/core/v3/routes.ts";

export interface Fetcher {
  fetch(request: Request): Promise<Response>;
}

export interface LedgerLine {
  request: string;
  status: number;
  headers: Record<string, string>;
  sha256: string;
  bytes: number;
}

const FIXED_HEADERS = new Set([
  "allow",
  "cache-control",
  "content-length",
  "content-signal",
  "content-type",
  "etag",
  "link",
  "location",
  "retry-after",
  "vary",
]);

/** Keep the contract-relevant headers from a response, lowercase and key-sorted. */
export function selectHeaders(headers: Headers): Record<string, string> {
  const entries: [string, string][] = [];
  headers.forEach((value, rawKey) => {
    const key = rawKey.toLowerCase();
    if (FIXED_HEADERS.has(key) || key.startsWith("access-control-") || key.startsWith("x-")) {
      entries.push([key, value]);
    }
  });
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries);
}

/** Query matrix exercising every filter, every sort key in both orders, and far offsets. */
export const ENTRY_QUERIES: readonly string[] = [
  "",
  SITE_DEFAULT,
  `${SITE_DEFAULT}&offset=50`,
  "q=gpt",
  "q=a",
  "q=claude%20opus",
  "q=nonexistent-xyz-999",
  "provider=openrouter",
  "provider=openai,anthropic",
  "family=claude-opus",
  "canonical_id=anthropic%2Fclaude-opus-5-5",
  "type=chat",
  "type=embedding",
  "access=subscription",
  "access=api",
  "origin=upstream",
  "origin=modified",
  "origin=added",
  "cache=yes",
  "cache=no",
  "cache=unknown",
  "cache_mode=implicit",
  "cache_mode=explicit",
  "lifetime_basis=measured",
  "lifetime_basis=documented",
  "cache_management=any",
  "cache_management=keep_warm",
  "cache_management=compact_before_expiry",
  "cache_management=direct",
  "cache_management=provimux",
  "min_context=200000",
  "min_output=32000",
  "min_input_window=200000",
  "max_age_months=6",
  "evaluated=true",
  "evaluated=false",
  "disagree=true",
  "disagree=false",
  "q=a&sort=name&limit=200",
  "provider=openrouter&min_context=100000&sort=price_in&order=asc&limit=100",
  "limit=20&q=openrouter%20gpt",
  "limit=20&provider=openrouter&q=gpt",
  "offset=6900&limit=50",
  "offset=99999&limit=50",
  ...SORT_KEYS.flatMap((key) => [`sort=${key}&order=asc`, `sort=${key}&order=desc`]),
];

const CALCULATOR_TERMS: readonly string[] = [
  "openrouter gpt",
  "openai gpt-6.2-astra",
  "anthropic claude",
  "google gemini",
  "claude-subscription fable",
  "devin swe",
  "deepseek",
  "unknown-word-xyz",
];

const CATALOG_QUERIES: readonly string[] = [
  "",
  SITE_DEFAULT,
  `${SITE_DEFAULT}&offset=50`,
  "q=gpt",
  "provider=openrouter",
  "q=a&sort=name&limit=200",
];

interface V3MetaLite {
  dataset_version: string;
  generated_at: string;
  directory: { providers: string[] };
  providers: { id: string }[];
}

/** Build the full deterministic request list for a publication directory (and optional dist directory for sitemaps). */
export function ledgerRequests(published: string, dist?: string): string[] {
  const meta = JSON.parse(readFileSync(join(published, "v3", "meta.json"), "utf8")) as V3MetaLite;
  const gen = v3Generation(meta);
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (req: string): void => {
    if (!seen.has(req)) {
      seen.add(req);
      out.push(req);
    }
  };

  // Fixed V3_PATHS routes.
  add(V3_PATHS.meta);
  add(V3_PATHS.openapi);
  add(V3_PATHS.examples);
  add(V3_PATHS.planning);

  // Entries query matrix + calculator search pairs.
  for (const q of ENTRY_QUERIES) add(q ? `${V3_PATHS.entries}?${q}` : V3_PATHS.entries);
  for (const term of CALCULATOR_TERMS) {
    for (const path of searchPaths(term)) add(path);
  }

  // Every reading provider.
  const providerIds = meta.providers.map((p) => p.id).sort();
  for (const id of [...meta.directory.providers].sort()) add(`${V3_PATHS.readings.replace("{provider}", encodeURIComponent(id))}`);

  // Malformed & unknown v3 queries, plus eliminated /api/v2/* routes.
  for (const bad of [
    `${V3_PATHS.entries}?limit=201`,
    `${V3_PATHS.entries}?limit=0`,
    `${V3_PATHS.entries}?limit=abc`,
    `${V3_PATHS.entries}?offset=2&offset=3`,
    `${V3_PATHS.entries}?unknown=1`,
    `${V3_PATHS.entries}?sort=bogus`,
    `${V3_PATHS.entries}?order=sideways`,
    `${V3_PATHS.entries}?evaluated=maybe`,
    `${V3_PATHS.entries}?disagree=2`,
    `${V3_PATHS.entries}?access=invalid`,
    `${V3_PATHS.entries}?max_age_months=999`,
    `${V3_PATHS.entries}?max_age_months=0`,
    `${V3_PATHS.meta}?x=1`,
    `${V3_PATHS.openapi}?x=1`,
    `${V3_PATHS.planning}?x=1`,
    `${V3_PATHS.examples}?x=1`,
    `${V3_PATHS.readings.replace("{provider}", "no-such-provider-xyz")}`,
    `${V3_PATHS.readings.replace("{provider}", "Bad")}`,
    "/api/v3/unknown-route",
    "/api/v3/providers",
    "/api/v3/docs/api",
    "/api/v2/meta",
    "/api/v2/entries",
    "/api/v2/readings/openai",
    "/api/v2/providers",
    "/api/v2/openapi.json",
    "/api/v2/examples.json",
    "/api/v2/docs/api",
  ]) add(bad);

  // Private /data/v3/** & /data/v2/** & traversal addresses (tests/twin-security.test.ts).
  for (const priv of [
    "/data/v3/meta.json",
    "/data/v3/examples.json",
    `/data/v3/${gen}/openapi.json`,
    `/DATA/v3/${gen}/openapi.json`,
    `/data/v3/${gen}/openapi.json/`,
    `/data/v3/${gen}/openapi.json%00`,
    `/data/v3/${gen}/openapi.json%3f`,
    `/data;x/v3/${gen}/openapi.json`,
    `/%64ata/v3/${gen}/openapi.json`,
    `/data%2fv3/${gen}/openapi.json`,
    `//data/v3/${gen}/openapi.json`,
    `/entries/../data/v3/${gen}/openapi.json`,
    `/entries/%2e%2e/data/v3/${gen}/openapi.json`,
    `/entries/..%2fdata/v3/${gen}/openapi.json`,
    `/entries/..%2f..%2fdata/v3/${gen}/openapi.json`,
    `/entries/%2e%2e%2fdata/v3/${gen}/openapi.json`,
    `/entries/%252e%252e/data/v3/${gen}/openapi.json`,
    `/entries/%25252e%25252e/data/v3/${gen}/openapi.json`,
    `/entries/..\\data/v3/${gen}/openapi.json`,
    `/entries/..%5cdata/v3/${gen}/openapi.json`,
    "/data/v2/examples.json",
    "/site-shell/",
    "/%73ite-shell/",
    "/reference-content/docs/api.json",
    "/providers/__proto__/index.html.md",
    "/models/constructor/toString/index.html.md",
    "/entries/__proto__/constructor.md",
  ]) add(priv);

  // Retired v1 routes & legacy /data/* endpoints.
  for (const retired of [
    "/api/v1/meta",
    "/api/v1/entries",
    "/api/v1/providers",
    "/api/v1/catalog",
    "/api/v1/openapi.json",
    "/reading-examples.json",
    "/api.json",
    "/data/catalog.json",
    "/data/index.json",
    "/data/meta.json",
  ]) add(retired);

  // Crawl, notice, licences, twin samples (files around the Worker: it answers them 404).
  add("/llms.txt");
  add("/data/NOTICE.txt");
  add("/data/LICENSE-models.dev.txt");
  add("/data/LICENSE-pi.txt");
  add("/.well-known/api-catalog");
  if (dist && existsSync(dist)) {
    for (const name of readdirSync(dist).filter((f) => f.startsWith("sitemap") && f.endsWith(".xml")).sort()) {
      add(`/${name}`);
    }
  } else {
    for (const name of ["sitemap.xml", "sitemap-pages.xml", "sitemap-providers.xml", "sitemap-models.xml", "sitemap-entries-1.xml"]) {
      add(`/${name}`);
    }
  }
  add("/providers/index.html.md");
  add("/models/index.html.md");
  if (providerIds[0]) add(`/providers/${encodeURIComponent(providerIds[0])}/index.html.md`);

  // Non-GET methods.
  add(`HEAD ${V3_PATHS.meta}`);
  add(`HEAD ${V3_PATHS.entries}?limit=5`);
  add(`HEAD ${V3_PATHS.planning}`);
  add(`POST ${V3_PATHS.meta}`);
  add(`OPTIONS ${V3_PATHS.meta}`);
  add("OPTIONS /api/v1/meta");
  add(`POST ${INTERNAL_CATALOG_ENTRIES}`);

  // Internal homepage table endpoint (allowed to differ on steps 2 and 6 when checked with --allow).
  for (const q of CATALOG_QUERIES) add(q ? `${INTERNAL_CATALOG_ENTRIES}?${q}` : INTERNAL_CATALOG_ENTRIES);

  return out;
}

function splitRequest(spec: string): { method: string; path: string } {
  const match = /^(GET|HEAD|POST|PUT|DELETE|OPTIONS)\s+(\S.*)$/.exec(spec);
  return match ? { method: match[1]!, path: match[2]! } : { method: "GET", path: spec };
}

async function digestResponse(requestLabel: string, response: Response): Promise<LedgerLine> {
  const bytes = new Uint8Array(await response.arrayBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return {
    request: requestLabel,
    status: response.status,
    headers: selectHeaders(response.headers),
    sha256,
    bytes: bytes.byteLength,
  };
}

/** Run every request through `worker`, also recording a matching `If-None-Match` conditional GET when 200 + ETag. */
export async function record(
  worker: Fetcher,
  requests: readonly string[],
  options: { conditional?: boolean; origin?: string } = {},
): Promise<LedgerLine[]> {
  const conditional = options.conditional ?? true;
  const origin = (options.origin ?? SITE).replace(/\/+$/, "");
  const lines: LedgerLine[] = [];
  for (const spec of requests) {
    const { method, path } = splitRequest(spec);
    const url = `${origin}${path}`;
    const response = await worker.fetch(new Request(url, { method }));
    const line = await digestResponse(spec, response);
    lines.push(line);
    const etag = line.headers.etag;
    if (conditional && method === "GET" && line.status === 200 && etag) {
      const cond = await worker.fetch(new Request(url, { method: "GET", headers: { "If-None-Match": etag } }));
      lines.push(await digestResponse(`${spec} [If-None-Match]`, cond));
    }
  }
  return lines;
}

function requestPath(label: string): string {
  const stripped = label.replace(/\s+\[[^\]]+\]$/, "");
  return splitRequest(stripped).path;
}

function isAllowed(label: string, allowed: readonly string[]): boolean {
  const path = requestPath(label);
  return allowed.some((prefix) =>
    path === prefix || path.startsWith(`${prefix}?`) || (prefix.endsWith("/") && path.startsWith(prefix)),
  );
}

/** Compare two recorded ledgers, skipping requests whose path matches any prefix in `allowed`. */
export function differences(before: readonly LedgerLine[], after: readonly LedgerLine[], allowed: readonly string[] = []): string[] {
  const left = new Map<string, LedgerLine>();
  const right = new Map<string, LedgerLine>();
  for (const line of before) if (!isAllowed(line.request, allowed)) left.set(line.request, line);
  for (const line of after) if (!isAllowed(line.request, allowed)) right.set(line.request, line);

  const diffs: string[] = [];
  for (const [req, a] of left) {
    const b = right.get(req);
    if (!b) {
      diffs.push(`MISSING ${req}`);
      continue;
    }
    if (a.status !== b.status) diffs.push(`STATUS ${req}: ${a.status} -> ${b.status}`);
    if (a.bytes !== b.bytes) diffs.push(`BYTES ${req}: ${a.bytes} -> ${b.bytes}`);
    if (a.sha256 !== b.sha256) diffs.push(`SHA256 ${req}: ${a.sha256} -> ${b.sha256}`);
    const keys = new Set([...Object.keys(a.headers), ...Object.keys(b.headers)]);
    for (const key of [...keys].sort()) {
      if (a.headers[key] !== b.headers[key]) {
        diffs.push(`HEADER ${req} [${key}]: ${JSON.stringify(a.headers[key])} -> ${JSON.stringify(b.headers[key])}`);
      }
    }
  }
  for (const req of right.keys()) {
    if (!left.has(req)) diffs.push(`EXTRA ${req}`);
  }
  return diffs;
}

/** Static-asset binding over a built `dist/` folder with a small raw-byte LRU cache for shard reads. */
export function distAssets(dist: string, cacheLimit = 32): AssetBinding {
  const root = resolve(dist);
  const cache = new Map<string, Buffer<ArrayBuffer> | null>();
  const readCached = (file: string): Buffer<ArrayBuffer> | null => {
    const hit = cache.get(file);
    if (hit !== undefined) {
      cache.delete(file);
      cache.set(file, hit);
      return hit;
    }
    const resolved = resolve(file);
    const bytes = (resolved === root || resolved.startsWith(`${root}${sep}`)) && existsSync(resolved) && statSync(resolved).isFile()
      ? readFileSync(resolved)
      : null;
    if (cache.size >= cacheLimit) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(file, bytes);
    return bytes;
  };
  return {
    async fetch(input) {
      const rawPath = new URL(typeof input === "string" ? input : input.url).pathname;
      let pathname: string;
      try {
        pathname = decodeURIComponent(rawPath);
      } catch {
        return new Response(null, { status: 404 });
      }
      const relative = pathname === "/404"
        ? "404.html"
        : pathname.endsWith("/")
          ? `${pathname.slice(1)}index.html`
          : pathname.slice(1);
      const bytes = readCached(join(root, relative));
      return bytes === null ? new Response(null, { status: 404 }) : new Response(bytes);
    },
  };
}

export function serializeLedger(lines: readonly LedgerLine[]): string {
  return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
}

export function parseLedger(text: string): LedgerLine[] {
  return text.split(/\r?\n/).filter((line) => line.length > 0).map((line) => JSON.parse(line) as LedgerLine);
}
