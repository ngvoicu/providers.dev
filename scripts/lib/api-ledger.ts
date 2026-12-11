// Record and compare every answer of the Worker's routes over one publication
// (docs/design/worker-bundle-reduction.md, section 9). Used by scripts/compare-api.ts to prove
// that bundle refactors change zero bytes and zero headers of /api/v2/* and sibling routes.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { searchPaths } from "../../src/core/calc-url.ts";
import { SITE } from "../../src/core/crawl.ts";
import type { AssetBinding } from "../../src/core/http.ts";
import { SITE_DEFAULT, SORT_KEYS } from "../../src/core/query.ts";
import { INTERNAL_CATALOG_ENTRIES, V2_PATHS, v2Generation } from "../../src/core/v2/routes.ts";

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

const PROVIDER_QUERIES: readonly string[] = [
  "",
  "q=open",
  "access=subscription",
  "origin=added",
  "limit=10&offset=5",
  "limit=200",
];

const CATALOG_QUERIES: readonly string[] = [
  "",
  SITE_DEFAULT,
  `${SITE_DEFAULT}&offset=50`,
  "q=gpt",
  "provider=openrouter",
  "q=a&sort=name&limit=200",
];

const encodeEntryPath = (provider: string, model: string): string =>
  `${V2_PATHS.entries}/${encodeURIComponent(provider)}/${model.split("/").map(encodeURIComponent).join("/")}`;

interface V2MetaLite {
  dataset_version: string;
  generated_at: string;
  directory: { providers: string[] };
}

interface V2IndexLite {
  providers: { id: string }[];
  entries: { provider: string; model: string }[];
}

/** Build the full deterministic request list for a publication directory (and optional dist directory for sitemaps). */
export function ledgerRequests(published: string, dist?: string): string[] {
  const meta = JSON.parse(readFileSync(join(published, "v2", "meta.json"), "utf8")) as V2MetaLite;
  const index = JSON.parse(readFileSync(join(published, "v2", "index.json"), "utf8")) as V2IndexLite;
  const gen = v2Generation(meta);
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (req: string): void => {
    if (!seen.has(req)) {
      seen.add(req);
      out.push(req);
    }
  };

  // Fixed V2_PATHS routes.
  add(V2_PATHS.meta);
  add(V2_PATHS.openapi);
  add(V2_PATHS.docs);
  add(V2_PATHS.examples);

  // Entries query matrix + calculator search pairs.
  for (const q of ENTRY_QUERIES) add(q ? `${V2_PATHS.entries}?${q}` : V2_PATHS.entries);
  for (const term of CALCULATOR_TERMS) {
    for (const path of searchPaths(term)) add(path);
  }

  // Providers queries + every provider detail.
  for (const q of PROVIDER_QUERIES) add(q ? `${V2_PATHS.providers}?${q}` : V2_PATHS.providers);
  const providerIds = index.providers.map((p) => p.id).sort();
  for (const id of providerIds) add(`${V2_PATHS.providers}/${encodeURIComponent(id)}`);

  // Every reading provider.
  for (const id of [...meta.directory.providers].sort()) add(`${V2_PATHS.readings.replace("{provider}", encodeURIComponent(id))}`);

  // Every entry detail.
  const entries = [...index.entries].sort((a, b) =>
    (a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : a.model < b.model ? -1 : a.model > b.model ? 1 : 0),
  );
  for (const { provider, model } of entries) add(encodeEntryPath(provider, model));

  // Expansions & URL-encoded slash spot checks.
  const sampleEntry = entries.find((e) => e.provider === "openai" && e.model === "gpt-6.2-astra") ?? entries[0];
  if (sampleEntry) {
    const base = encodeEntryPath(sampleEntry.provider, sampleEntry.model);
    add(`${base}?expand=evidence`);
    add(`${base}?expand=evaluations`);
    add(`${base}?expand=evidence,evaluations`);
    add(`${base}?expand=evaluations,evidence`);
    for (const bad of ["expand=", "expand=evidence,", "expand=,evidence", "expand=both", "expand=foo", "expand=evidence,evidence", "expand=evidence&expand=evaluations", "limit=1"]) {
      add(`${base}?${bad}`);
    }
  }
  const slashEntry = entries.find((e) => e.model.includes("/"));
  if (slashEntry) {
    add(`${V2_PATHS.entries}/${encodeURIComponent(slashEntry.provider)}/${encodeURIComponent(slashEntry.model)}`);
    add(`${V2_PATHS.entries}/${encodeURIComponent(slashEntry.provider)}/${encodeURIComponent(encodeURIComponent(slashEntry.model))}`);
  }

  // Malformed & unknown v2 queries.
  for (const bad of [
    `${V2_PATHS.entries}?limit=201`,
    `${V2_PATHS.entries}?limit=0`,
    `${V2_PATHS.entries}?limit=abc`,
    `${V2_PATHS.entries}?offset=2&offset=3`,
    `${V2_PATHS.entries}?unknown=1`,
    `${V2_PATHS.entries}?sort=bogus`,
    `${V2_PATHS.entries}?order=sideways`,
    `${V2_PATHS.entries}?evaluated=maybe`,
    `${V2_PATHS.entries}?disagree=2`,
    `${V2_PATHS.entries}?access=invalid`,
    `${V2_PATHS.entries}?max_age_months=999`,
    `${V2_PATHS.entries}?max_age_months=0`,
    `${V2_PATHS.providers}?bad=1`,
    `${V2_PATHS.providers}?limit=201`,
    `${V2_PATHS.providers}/${providerIds[0] ?? "openai"}?view=full`,
    `${V2_PATHS.meta}?x=1`,
    `${V2_PATHS.openapi}?x=1`,
    `${V2_PATHS.entries}/openai/no-such-model-xyz`,
    `${V2_PATHS.entries}/Bad/model`,
    `${V2_PATHS.entries}/%ZZ/model`,
    `${V2_PATHS.providers}/no-such-provider-xyz`,
    `${V2_PATHS.providers}/Bad`,
    `${V2_PATHS.readings.replace("{provider}", "no-such-provider-xyz")}`,
    "/api/v2/unknown-route",
  ]) add(bad);

  // Private /data/v2/** & traversal addresses (tests/twin-security.test.ts).
  for (const priv of [
    "/data/v2/meta.json",
    "/data/v2/examples.json",
    `/data/v2/${gen}/openapi.json`,
    `/DATA/v2/${gen}/openapi.json`,
    `/data/v2/${gen}/openapi.json/`,
    `/data/v2/${gen}/openapi.json%00`,
    `/data/v2/${gen}/openapi.json%3f`,
    `/data;x/v2/${gen}/openapi.json`,
    `/%64ata/v2/${gen}/openapi.json`,
    `/data%2fv2/${gen}/openapi.json`,
    `//data/v2/${gen}/openapi.json`,
    `/entries/../data/v2/${gen}/openapi.json`,
    `/entries/%2e%2e/data/v2/${gen}/openapi.json`,
    `/entries/..%2fdata/v2/${gen}/openapi.json`,
    `/entries/..%2f..%2fdata/v2/${gen}/openapi.json`,
    `/entries/%2e%2e%2fdata/v2/${gen}/openapi.json`,
    `/entries/%252e%252e/data/v2/${gen}/openapi.json`,
    `/entries/%25252e%25252e/data/v2/${gen}/openapi.json`,
    `/entries/..\\data/v2/${gen}/openapi.json`,
    `/entries/..%5cdata/v2/${gen}/openapi.json`,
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
  add(`HEAD ${V2_PATHS.meta}`);
  add(`HEAD ${V2_PATHS.entries}?limit=5`);
  add(`POST ${V2_PATHS.meta}`);
  add(`OPTIONS ${V2_PATHS.meta}`);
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
