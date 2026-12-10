// The work of every route of the Worker (docs/design/static-at-deploy.md, section 2.2): a request reads a few small
// files or none, and never parses what it only passes on. Every route is asked through the Worker itself, over the
// bundle of its publication and an ASSETS binding that counts what is read, what is parsed and what is passed through.
// Every read of ASSETS is a subrequest, and Cloudflare allows 50 in one invocation (in 1.5.0 /api/v1/listings?view=full
// failed above 48): no route may read more than READS. No route parses more than PARSED, and none reads the summaries
// from a file: they are in the bundle.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { bundleData } from "../scripts/lib/bundle-files.ts";
import { brief, handleApi, type ApiData, type AssetBinding } from "../src/core/api.ts";
import type { BundleData } from "../src/core/bundle.ts";
import { SHARD_BYTES, SHARD_SIZE, shardsOf, type Index } from "../src/core/entries.ts";
import { runPrepared } from "../src/core/prepared-query.ts";
import { MAX_LIMIT, parseQuery } from "../src/core/query.ts";
import { DOCUMENTS } from "../src/core/resources.ts";
import type { Catalog } from "../src/core/schema.ts";
import { FILES_FIRST } from "../src/core/served-pages.ts";
import { isPacked, TWIN_PACK_STOP, TWIN_PACKS } from "../src/core/twin-packs.ts";
import { readingDirectory } from "../src/core/v2/api.ts";
type ReadingDirectory = ReturnType<typeof readingDirectory>;
import { V2_PATHS, v2Generation } from "../src/core/v2/routes.ts";
import { siteWorker } from "../worker/app.ts";
import { PI_CACHE_KEEPER } from "../src/core/pi-cache-keeper-site.ts";
import { PROVIMUX } from "../src/core/provimux-site.ts";
import { TEAMVSSOLO } from "../src/core/teamvssolo-site.ts";
import { buildSite, depsFrom, fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored, type Deps } from "./helpers.ts";

/** The most ASSETS reads one request may make: Cloudflare's cap is 50, and 5 are left for what comes next. */
const READS = 45;
/** The most bytes of files one request may parse. */
const PARSED = 512 * 1024;
/** The most JSON index bytes a packed twin lookup may parse (guard against whole-pack parsing or HTML conversion). */
const TWIN_INDEX_PARSED = 64 * 1024;
/** Provimux's two sets (its modellists package): the entries' providers and the listings' providers. */
const PROVIMUX_FIGURES = ["anthropic", "antigravity", "claude-subscription", "devin", "github-copilot", "google", "google-vertex", "meta-subscription", "openai", "openai-codex", "openrouter", "xai"];
const PROVIMUX_LISTINGS = ["antigravity", "claude-subscription", "devin", "github-copilot", "google", "google-vertex", "kimi-code-plan-global", "meta-subscription", "openai-codex", "xai"];

/** What one request did: the files it read, the bytes it parsed as text/JSON, the binary bytes read, the bytes passed through unparsed. */
interface Work { status: number; reads: string[]; parsed: Record<string, number>; binary: Record<string, number>; passed: number; jsonParsed: number; ms: number }

/** ASSETS over a built folder, every read counted, and each file's bytes counted as parsed, binary-sliced or passed through. */
function counting(root: string): { assets: AssetBinding; work: Omit<Work, "status" | "ms" | "jsonParsed"> } {
  const work = { reads: [] as string[], parsed: {} as Record<string, number>, binary: {} as Record<string, number>, passed: 0 };
  const assets: AssetBinding = {
    async fetch(request) {
      const path = decodeURIComponent(new URL(typeof request === "string" ? request : request.url).pathname);
      work.reads.push(path);
      const file = join(root, path.endsWith("/") ? `${path}index.html` : path);
      if (!existsSync(file) || !statSync(file).isFile()) return new Response(null, { status: 404 });
      const bytes = readFileSync(file);
      const response = new Response(bytes);
      // Read whole as text or JSON: parsed. Read as arrayBuffer: binary slice (e.g. twin packs). Read as a stream: passed through.
      const parse = (): void => { work.parsed[path] = bytes.length; };
      const binary = (): void => { work.binary[path] = bytes.length; };
      const { json, text, arrayBuffer } = {
        json: response.json.bind(response),
        text: response.text.bind(response),
        arrayBuffer: response.arrayBuffer.bind(response),
      };
      let stream: ReadableStream<Uint8Array> | null = null;
      Object.defineProperty(response, "body", {
        get: () => {
          if (!stream) {
            work.passed += bytes.length;
            stream = new Response(bytes).body;
          }
          return stream;
        },
      });
      return Object.assign(response, {
        json: () => (parse(), json()),
        text: () => (parse(), text()),
        arrayBuffer: () => (binary(), arrayBuffer()),
      });
    },
  };
  return { assets, work };
}

/** Load the v2 directory (meta + index) from a published directory. */
function directoryOf(publishedDir: string): ReadingDirectory {
  return readingDirectory(
    readFileSync(join(publishedDir, "v2", "meta.json"), "utf8"),
    readFileSync(join(publishedDir, "v2", "index.json"), "utf8"),
  );
}

/** One request through the Worker, over a bundle, v2 directory and built folder: its status and its work. */
async function ask(root: string, bundle: BundleData, directory: ReadingDirectory, path: string, headers: Record<string, string> = {}): Promise<Work> {
  const { assets, work } = counting(root);
  let jsonParsed = 0;
  const origParse = JSON.parse;
  const spy = vi.spyOn(JSON, "parse").mockImplementation((text, reviver) => {
    jsonParsed += Buffer.byteLength(String(text), "utf8");
    return origParse(text, reviver);
  });
  try {
    const started = performance.now();
    const response = await siteWorker(() => bundle, directory).fetch(new Request(`https://providers.dev${path}`, { headers }), { ASSETS: assets });
    await response.arrayBuffer();
    return { status: response.status, ...work, jsonParsed, ms: performance.now() - started };
  } finally {
    spy.mockRestore();
  }
}

const parsedBytes = (work: Work): number => Object.values(work.parsed).reduce((sum, bytes) => sum + bytes, 0);
/** A file that holds summaries: the legacy index in parts or whole. */
const summaryFile = (path: string): boolean => path.includes("/index-parts/") || path.startsWith("/data/index.json");

/** Go's url.Values.Encode, as Provimux writes its queries. */
const goQuery = (values: Record<string, string>): string => Object.keys(values).sort().map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(values[key]!)}`).join("&");

/** A run and a scenario of the working-day benchmark that no build has: asked where a build has none, and answered 404. */
const NO_RUN = "/data/benchmarks/working-day/runs/2026-01-01-no-run.json";
const NO_SCENARIO = "/data/benchmarks/working-day/scenarios/0.0.json";
/** The paths a route may answer 404 on. */
const MISSING = ["/nothing", "/api/v2/readings/nobody", "/api/v2/providers/nobody", "/data/v2/meta.json", "/data/v2/examples.json", NO_RUN, NO_SCENARIO];
/** Retired legacy v1 endpoints that must answer 410 Gone with zero asset reads. */
const RETIRED = [
  "/api/v1/meta", "/api/v1/openapi.json", "/api/v1/catalog", "/api/v1/facets", "/api/v1/entries", "/api/v1/listings",
  "/api/v1/readings/nobody", "/api/v1/benchmarks/working-day", "/api.json",
  "/data/catalog.json", "/data/index.json", "/data/listings.json", "/data/evaluations.json", "/data/corrections.json", "/data/meta.json",
];

/** Every route of the Worker on a built folder, with ids from its publication, and our programs' own requests. */
function routes(index: Index, root: string): string[] {
  const benchmark = JSON.parse(readFileSync(join(root, "data", "benchmarks", "working-day.json"), "utf8")) as { index: { run: string }[]; scenarios: { version: string }[] };
  const run = benchmark.index[0] ? `/data/benchmarks/working-day/runs/${benchmark.index[0].run}.json` : NO_RUN;
  const scenario = benchmark.scenarios[0] ? `/data/benchmarks/working-day/scenarios/${benchmark.scenarios[0].version}.json` : NO_SCENARIO;
  const entry = index.entries[0]!;
  const provider = index.providers[0]!.id;
  const enc = (ref: string): string => ref.split("/").map(encodeURIComponent).join("/");
  return [
    // API v2 routes.
    "/api/v2/meta", "/api/v2/openapi.json", "/api/v2/docs/api", "/api/v2/examples.json",
    `/api/v2/entries?limit=${MAX_LIMIT}`,
    `/api/v2/entries/${enc(entry.ref)}`,
    `/api/v2/entries/${enc(entry.ref)}?expand=evidence,evaluations`,
    "/api/v2/entries?max_age_months=6&sort=price_in",
    `/api/v2/providers?limit=${MAX_LIMIT}`,
    `/api/v2/providers/${provider}`,
    "/api/v2/providers/nobody",
    `/api/v2/readings/${provider}`,
    "/api/v2/readings/nobody",
    // First-party client queries (provimux, pi-cache-keeper, groundtruth, deploy gate).
    `/api/v2/entries?${goQuery({ provider: PROVIMUX_FIGURES.join(","), limit: "200", offset: "0" })}`,
    `/api/v2/entries?${goQuery({ provider: PROVIMUX_FIGURES.join(","), limit: "200", offset: "200" })}`,
    `/api/v2/entries?provider=${provider}&limit=200&offset=0`,
    // Live public /data/* assets.
    "/data/NOTICE.txt", "/data/LICENSE-pi.txt", "/data/LICENSE-models.dev.txt",
    "/data/benchmarks/working-day.json", run, scenario,
    // Private v2 assets (must stay 404, 0 reads) and retired legacy v1 endpoints (must answer 410, 0 reads).
    "/data/v2/meta.json", "/data/v2/examples.json",
    ...RETIRED,
    // The pages and root files the Worker answers.
    "/", "/evidence/", "/docs/api/", "/docs/methodology/", "/index.html.md", "/sitemap.xml", "/sitemap-entries-1.xml", "/llms.txt", "/.well-known/api-catalog", "/favicon.svg", "/nothing",
  ].filter((path) => !FILES_FIRST.some((pattern) => path.split("?")[0]!.startsWith(pattern.slice(0, -1))));
}

/** Every route's work, and what breaks the rules. */
async function workOf(root: string, bundle: BundleData, directory: ReadingDirectory, index: Index): Promise<{ work: Map<string, Work>; broken: string[] }> {
  const work = new Map<string, Work>();
  const broken: string[] = [];
  for (const path of routes(index, root)) {
    const done = await ask(root, bundle, directory, path, { "Accept-Encoding": "gzip" });
    work.set(path, done);
    if (done.reads.length > READS) broken.push(`${path}: ${done.reads.length} reads`);
    if (parsedBytes(done) > PARSED) broken.push(`${path}: parses ${parsedBytes(done)} bytes (${Object.keys(done.parsed).join(", ")})`);
    if (done.reads.some(summaryFile)) broken.push(`${path}: reads a file of summaries (${done.reads.filter(summaryFile).join(", ")})`);
  }
  return { work, broken };
}

let dataDir: string;
let root: string;
let deps: Deps;
let directory: ReadingDirectory;
beforeAll(async () => {
  dataDir = tempDataDir();
  await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
  writeAuthored(dataDir);
  // The working-day benchmark: run 1 as groundtruth published it (tests/workday.test.ts).
  mkdirSync(join(dataDir, "sources"), { recursive: true });
  writeFileSync(join(dataDir, "sources", "workday.json"), readFileSync(join(ROOT, "tests", "fixtures", "workday.json")));
  expect(publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-11-22T12:00:00Z"), v2: true }).errors).toEqual([]);
  root = tempDataDir();
  mkdirSync(join(root, "reference-content", "docs"), { recursive: true });
  for (const document of DOCUMENTS) writeFileSync(join(root, "reference-content", "docs", `${document}.json`), JSON.stringify({ title: document, description: document, lead: document, toc: [], body_html: "<p>…</p>" }));
  await buildSite(join(dataDir, "published"), root, { shell: "<html><head><title>%%PAGE_TITLE%%</title></head><body>%%PAGE_HTML%%</body></html>" });
  deps = depsFrom(join(dataDir, "published"));
  directory = directoryOf(join(dataDir, "published"));
}, 120_000);

describe("the work of every route", () => {
  it("covers every path of API v2", () => {
    const asked = routes(deps.index, root).map((path) => path.split("?")[0]!);
    for (const path of Object.values(V2_PATHS)) {
      const pattern = new RegExp(`^${path.replace(/\{model\}/g, ".+").replace(/\{[a-z]+\}/g, "[^/]+")}$`);
      expect(asked.some((item) => pattern.test(item)), path).toBe(true);
    }
  });

  it("no route reads more than 45 files, parses more than 512 KB, or reads a legacy summary file", async () => {
    const { work, broken } = await workOf(root, deps, directory, deps.index);
    expect(broken).toEqual([]);
    const hasExamples = existsSync(join(root, "data", "v2", "examples.json"));
    for (const [path, done] of work) {
      if (RETIRED.includes(path)) expect([path, done.status, done.reads]).toEqual([path, 410, []]);
      else if (path.startsWith("/data/v2/")) expect([path, done.status, done.reads]).toEqual([path, 404, []]);
      else if (path === "/api/v2/examples.json" && !hasExamples) expect([path, done.status]).toEqual([path, 503]);
      else if (![...MISSING, "/favicon.svg"].includes(path)) expect([path, done.status]).toEqual([path, 200]);
    }
    // The fixture has a run and a scenario of the working-day benchmark, so neither is missing here.
    expect([...work.keys()].filter((path) => path === NO_RUN || path === NO_SCENARIO)).toEqual([]);
    expect(work.get("/api/v2/readings/nobody")!.status).toBe(404);
  });

  it("answers v2 meta, entries, providers, NOTICE.txt, retired v1, and private /data/v2/ with zero asset reads", async () => {
    const provider = deps.index.providers[0]!.id;
    const generation = v2Generation(deps.meta);
    for (const path of [
      "/api/v2/meta", "/data/NOTICE.txt", "/api/v2/entries?limit=200", "/_catalog/entries?limit=50",
      `/api/v2/entries?${goQuery({ provider: PROVIMUX_FIGURES.join(","), limit: "200", offset: "0" })}`,
      `/api/v2/entries?provider=${provider}&limit=200&offset=0`,
      "/api/v2/providers", `/api/v2/providers/${provider}`,
    ]) {
      const done = await ask(root, deps, directory, path);
      expect([path, done.status, done.reads]).toEqual([path, 200, []]);
    }
    for (const path of RETIRED) {
      const done = await ask(root, deps, directory, path);
      expect([path, done.status, done.reads]).toEqual([path, 410, []]);
    }
    for (const path of ["/data/v2/meta.json", `/data/v2/${generation}/openapi.json`]) {
      const done = await ask(root, deps, directory, path);
      expect([path, done.status, done.reads]).toEqual([path, 404, []]);
    }
  });

  it("serves entry queries with zero Array/TypedArray sorts and at most one pass over prepared rows", async () => {
    const catalog = directory.catalog(deps)!;
    const arrSort = vi.spyOn(Array.prototype, "sort");
    const i32Sort = vi.spyOn(Int32Array.prototype, "sort");
    try {
      for (const path of [
        "/api/v2/entries",
        "/api/v2/entries?q=a&sort=name&limit=200",
        "/api/v2/entries?sort=release_date&order=desc",
        "/api/v2/entries?sort=price_in&order=asc&cache=yes",
        "/api/v2/entries?limit=50&q=provider%20model",
        "/api/v2/entries?limit=50&provider=provider-01&q=model",
        "/_catalog/entries?sort=verified&order=desc&limit=50",
      ]) {
        const done = await ask(root, deps, directory, path);
        expect(done.status, path).toBe(200);
      }
      expect(arrSort).not.toHaveBeenCalled();
      expect(i32Sort).not.toHaveBeenCalled();
    } finally {
      arrSort.mockRestore();
      i32Sort.mockRestore();
    }

    const readsByIndex = new Map<number, number>();
    let totalReads = 0;
    const countedRows = new Proxy(catalog.prepared.rows, {
      get(target, prop, receiver) {
        if (typeof prop === "string" && /^\d+$/.test(prop)) {
          const idx = Number(prop);
          readsByIndex.set(idx, (readsByIndex.get(idx) ?? 0) + 1);
          totalReads++;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const counted = { rows: countedRows, haystack: catalog.prepared.haystack, order: catalog.prepared.order };
    for (const qs of ["", "q=a&sort=name&limit=200", "sort=price_in&order=desc&access=api", "provider=provider-01&min_context=1000"]) {
      readsByIndex.clear();
      totalReads = 0;
      const parsed = parseQuery(new URLSearchParams(qs));
      expect(parsed.ok, qs).toBe(true);
      if (!parsed.ok) continue;
      runPrepared(counted, parsed.query, "2026-11-22");
      expect(totalReads, qs).toBeLessThanOrEqual(catalog.rows.length);
      for (const [idx, count] of readsByIndex) expect(count, `${qs}[${idx}]`).toBe(1);
    }
  });

  it("reads one private v2 shard for an entry and parses only it", async () => {
    const generation = v2Generation(deps.meta);
    for (const entry of deps.index.entries.slice(0, 50)) {
      const done = await ask(root, deps, directory, `/api/v2/entries/${entry.ref.split("/").map(encodeURIComponent).join("/")}`);
      expect([entry.ref, done.status, done.reads]).toEqual([entry.ref, 200, [`/data/v2/${generation}/entries/${entry.provider}/${entry.shard}.json`]]);
      expect(parsedBytes(done)).toBeLessThanOrEqual(SHARD_BYTES);
    }
  });

  it("passes v2 readings and public benchmark/licence assets through unparsed", async () => {
    const provider = deps.index.providers[0]!.id;
    for (const path of [`/api/v2/readings/${provider}`, "/api/v2/openapi.json", "/data/LICENSE-pi.txt", "/data/benchmarks/working-day.json"]) {
      const done = await ask(root, deps, directory, path, { "Accept-Encoding": "gzip" });
      expect([path, done.status, done.reads.length, done.parsed]).toEqual([path, 200, 1, {}]);
    }
  });

  it("answers a packed twin by reading one pack <= TWIN_PACK_STOP and parsing only its index (< 64 KiB, zero HTML read)", async () => {
    const generation = v2Generation(deps.meta);
    const packPattern = new RegExp(`^/data/v2/${generation.replace(/[.+?^${}()|[\]\\]/g, "\\$&")}/twins/(0|[1-9][0-9]{0,2})\\.pack$`);
    const provider = deps.index.providers[0]!.id;
    const model = deps.index.entries.find((e) => e.canonical_id)?.canonical_id;
    const entry = deps.index.entries[0]!;
    const candidates = [
      "/providers/index.html.md",
      `/providers/${encodeURIComponent(provider)}/index.html.md`,
      "/models/index.html.md",
      ...(model ? [`/models/${model.split("/").map(encodeURIComponent).join("/")}/index.html.md`] : []),
      `/entries/${entry.ref.split("/").map(encodeURIComponent).join("/")}.md`,
    ].filter((path) => isPacked(path));
    expect(candidates.length).toBeGreaterThan(0);
    for (const path of candidates) {
      const done = await ask(root, deps, directory, path);
      expect([path, done.status, done.reads.length, done.parsed]).toEqual([path, 200, 1, {}]);
      const match = packPattern.exec(done.reads[0]!);
      expect(match, done.reads[0]).not.toBeNull();
      expect(Number(match![1])).toBeLessThan(TWIN_PACKS);
      expect(done.binary[done.reads[0]!]!).toBeLessThanOrEqual(TWIN_PACK_STOP);
      expect(done.jsonParsed, path).toBeGreaterThan(0);
      expect(done.jsonParsed, path).toBeLessThan(TWIN_INDEX_PARSED);
    }
  });
});

describe("the product hosts", () => {
  it("never serve an API or data file: they are answered from their own folder before the API, and read nothing outside it", async () => {
    for (const { host, assets: folder } of [PROVIMUX, PI_CACHE_KEEPER, TEAMVSSOLO]) {
      for (const path of ["/api.json", "/api.json.deflate", "/api/v1/catalog", "/api/v2/meta", "/api/v2/entries", "/_catalog/entries", "/data/v2/examples.json", "/data/index.json", "/data/index.json.gz", "/data/catalog.json", "/data/catalog.json.gz", "/data/index.json.deflate"]) {
        const { assets, work } = counting(root);
        const response = await siteWorker(() => { throw new Error("A product host read the dataset."); }).fetch(new Request(`https://${host}${path}`, { headers: { "Accept-Encoding": "gzip" } }), { ASSETS: assets });
        await response.arrayBuffer();
        expect([host, path, response.status, response.headers.get("content-encoding")]).toEqual([host, path, 404, null]);
        expect(work.reads.filter((read) => !read.startsWith(`${folder}/`))).toEqual([]);
      }
    }
  });
});

describe("a provider's full view is streamed, never assembled", () => {
  it("is byte for byte the answer it was when assembled, for every provider and both views, and reads only the provider's entries in full", async () => {
    const all = JSON.parse(readFileSync(join(dataDir, "published", "site", "api.json"), "utf8")) as Catalog;
    for (const provider of deps.index.providers) {
      const entries = deps.index.entries.filter((entry) => entry.provider === provider.id).sort((a, b) => a.name.localeCompare(b.name) || a.model.localeCompare(b.model));
      for (const view of ["full", "summary"] as const) {
        const reads: string[] = [];
        const seen: ApiData = { ...deps, asset: async (path) => (reads.push(path), deps.asset(path)) };
        const response = await handleApi(new Request(`https://providers.dev/api/v1/providers/${provider.id}?view=${view}`), seen);
        expect(response.status).toBe(200);
        expect(response.body).toBeInstanceOf(ReadableStream);
        const models = view === "full" ? all[provider.id]!.models : null;
        expect(await response.text(), `${provider.id} ${view}`).toBe(JSON.stringify({ meta: brief(deps.meta), data: { provider, entries, models } }));
        expect(reads).toEqual(view === "full" ? [`/data/provider-models/${provider.id}.json`] : []);
      }
    }
  });

  it("has a validator known before its body: 304 on a match, no body on HEAD, another for the other view", async () => {
    const ask = (init?: RequestInit, view = "full") => handleApi(new Request(`https://providers.dev/api/v1/providers/provider-02?view=${view}`, init), deps);
    const first = await ask();
    const tag = first.headers.get("etag")!;
    expect(tag).toMatch(/^"[0-9a-f]{64}"$/);
    expect((await ask()).headers.get("etag")).toBe(tag);
    const again = await ask({ headers: { "If-None-Match": tag } });
    expect([again.status, await again.text()]).toEqual([304, ""]);
    const head = await ask({ method: "HEAD" });
    expect([head.status, head.headers.get("etag"), await head.text()]).toEqual([200, tag, ""]);
    expect((await ask(undefined, "summary")).headers.get("etag")).not.toBe(tag);
  });

  it("answers 503 where the published file of the provider's entries is missing", async () => {
    const without: ApiData = { ...deps, asset: async (path) => (path.startsWith("/data/provider-models/") ? null : deps.asset(path)) };
    const response = await handleApi(new Request("https://providers.dev/api/v1/providers/provider-02?view=full"), without);
    expect(response.status).toBe(503);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("snapshot_incomplete");
  });
});

describe("the shards of /data/entries/", () => {
  it("close at 40 entries or 256 KB, whichever comes first; an entry larger alone is a shard of its own", () => {
    const big = { text: "x".repeat(100 * 1024) };
    const small = { text: "y" };
    expect(shardsOf(Array.from({ length: 81 }, (_, i) => [`m${i}`, small] as const))).toEqual(Array.from({ length: 81 }, (_, i) => Math.floor(i / SHARD_SIZE)));
    expect(shardsOf([["a", big], ["b", big], ["c", big], ["d", small], ["e", { text: "z".repeat(300 * 1024) }], ["f", small]])).toEqual([0, 0, 1, 1, 2, 3]);
  });

  it("are written as each summary names them, each within its cap", () => {
    const dir = join(dataDir, "published", "site", "data", "entries");
    for (const provider of readdirSync(dir)) {
      for (const name of readdirSync(join(dir, provider))) {
        const text = readFileSync(join(dir, provider, name));
        const shard = JSON.parse(text.toString("utf8")) as Record<string, unknown>;
        const count = Object.keys(shard).length;
        expect(count).toBeLessThanOrEqual(SHARD_SIZE);
        expect(text.length <= SHARD_BYTES || count === 1, `${provider}/${name}`).toBe(true);
        for (const model of Object.keys(shard)) expect(deps.index.entries.find((entry) => entry.ref === `${provider}/${model}`)!.shard).toBe(Number(name.slice(0, -".json".length)));
      }
    }
  });
});

describe("the Worker runtime import fence", () => {
  const FORBIDDEN_MODULES = new Set([
    "src/core/schema.ts",
    "src/core/contract.ts",
    "src/core/v2/contract.ts",
    "src/core/openapi.ts",
    "src/core/v2/openapi.ts",
    "src/core/api.ts",
    "src/core/pages.ts",
    "src/core/render.ts",
    "src/core/resolve.ts",
    "src/core/crawl.ts",
    "src/core/workday.ts",
    "src/core/calculator-page.ts",
    "src/core/resources.ts",
    "src/core/bundle.ts",
    "src/core/llms.ts",
  ]);

  const FORBIDDEN_PREFIXES = [...FORBIDDEN_MODULES].map((mod) => `${mod.slice(0, -".ts".length)}/`);

  function isForbiddenModule(target: string): boolean {
    return FORBIDDEN_MODULES.has(target) || FORBIDDEN_PREFIXES.some((prefix) => target.startsWith(prefix));
  }

  function isForbiddenRuntimeUrl(url: string): boolean {
    return url.includes("/node_modules/")
      || /\/src\/core\/(?:v2\/)?(?:schema|contract|openapi)(?:\.ts$|\/)/.test(url)
      || /\/src\/core\/(?:pages|render|resolve|crawl|workday|calculator-page|resources|bundle|llms|api)(?:\.ts$|\/)/.test(url);
  }

  function valueImportsOf(file: string): string[] {
    const raw = readFileSync(join(ROOT, file), "utf8");
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    const out: string[] = [];
    const toTarget = (specifier: string): string =>
      specifier.startsWith(".") ? relative(ROOT, resolve(dirname(join(ROOT, file)), specifier)).split("\\").join("/") : specifier;
    for (const m of code.matchAll(/\b(?:import|export)\s+(type\s+)?([^;]*?)\s+from\s+["']([^"']+)["']/g)) {
      if (m[1] !== undefined) continue;
      out.push(toTarget(m[3]!));
    }
    for (const m of code.matchAll(/\bimport\s+["']([^"']+)["']/g)) out.push(toTarget(m[1]!));
    for (const m of code.matchAll(/\bimport\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/g)) out.push(toTarget(m[1]!));
    return out;
  }

  function collectWorkerImportViolations(
    roots: readonly string[],
    importsOf: (file: string) => string[],
    fileExists: (file: string) => boolean,
  ): string[] {
    const visited = new Set<string>();
    const violations: string[] = [];
    const queue = [...roots];
    while (queue.length > 0) {
      const file = queue.shift()!;
      if (visited.has(file)) continue;
      visited.add(file);
      for (const target of importsOf(file)) {
        if (target.startsWith("worker/generated/") && (target.endsWith(".txt") || target.endsWith(".bin"))) continue;
        if (!target.startsWith("src/") && !target.startsWith("worker/")) {
          violations.push(`${file} -> ${target}`);
          continue;
        }
        if (isForbiddenModule(target)) {
          violations.push(`${file} -> ${target}`);
          continue;
        }
        if (fileExists(target)) queue.push(target);
      }
    }
    return violations;
  }

  it("reaches zero node_modules, node:*, or schema/build-only modules from worker/index.ts", () => {
    const violations = collectWorkerImportViolations(
      ["worker/index.ts", "worker/app.ts", "worker/bundle.ts", "src/core/v2/api.ts"],
      valueImportsOf,
      (target) => existsSync(join(ROOT, target)),
    );
    expect(violations).toEqual([]);
  });

  it("rejects split subfolder imports reachable from worker/index.ts", () => {
    for (const madeUpTarget of [
      "src/core/contract/meta.ts",
      "src/core/schema/published.ts",
      "src/core/render/entry.ts",
      "src/core/resolve/state.ts",
    ]) {
      const graph = new Map<string, string[]>([
        ["worker/index.ts", ["src/core/v2/api.ts"]],
        ["src/core/v2/api.ts", [madeUpTarget]],
      ]);
      const violations = collectWorkerImportViolations(
        ["worker/index.ts"],
        (file) => graph.get(file) ?? [],
        (target) => graph.has(target),
      );
      expect(violations, madeUpTarget).toEqual([`src/core/v2/api.ts -> ${madeUpTarget}`]);
      expect(isForbiddenRuntimeUrl(`file:///repo/${madeUpTarget}`), madeUpTarget).toBe(true);
    }
    expect(isForbiddenModule("src/core/v2/api.ts")).toBe(false);
    expect(isForbiddenRuntimeUrl("file:///repo/src/core/v2/api.ts")).toBe(false);
  });

  it("evaluates no Zod or schema module when importing worker/app.ts at runtime", () => {
    const probe = [
      'import { registerHooks } from "node:module";',
      "const loaded = [];",
      "registerHooks({ resolve(specifier, context, next) { const r = next(specifier, context); loaded.push(r.url); return r; } });",
      'await import("./worker/app.ts");',
      "console.log(JSON.stringify(loaded));",
    ].join("\n");
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", probe], { cwd: ROOT, encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);
    const loaded = JSON.parse(run.stdout) as string[];
    expect(loaded.length).toBeGreaterThan(5);
    const bad = loaded.filter(isForbiddenRuntimeUrl);
    expect(bad).toEqual([]);
  });
});

// The build `npm run build` made (Publish and Check build before they check): the real data, files and bundle.
const built = join(ROOT, "dist");
const published = join(ROOT, "data", "published");
describe.skipIf(!existsSync(join(built, "data", "v2")) || !existsSync(join(published, "bundle")))("the work of every route on the build in dist/", () => {
  it("holds: no route reads more than 45 files, parses more than 512 KB, or reads a legacy summary file; retired v1 and private v2 do zero reads", async () => {
    const index = JSON.parse(readFileSync(join(published, "site", "data", "index.json"), "utf8")) as Index;
    const bundle = bundleData(published);
    const liveDirectory = directoryOf(published);
    const { work, broken } = await workOf(built, bundle, liveDirectory, index);
    expect(broken).toEqual([]);
    for (const [path, done] of work) {
      if (RETIRED.includes(path)) expect([path, done.status, done.reads]).toEqual([path, 410, []]);
      else if (path.startsWith("/data/v2/")) expect([path, done.status, done.reads]).toEqual([path, 404, []]);
      else if (!MISSING.includes(path)) expect(done.status, path).toBeLessThan(400);
    }
    for (const provider of PROVIMUX_LISTINGS) {
      const done = await ask(built, bundle, liveDirectory, `/api/v2/readings/${provider}`, { "Accept-Encoding": "gzip" });
      expect([provider, done.status, done.reads.length, done.parsed]).toEqual([provider, 200, 1, {}]);
    }
    for (const offset of ["0", "200"]) expect(work.get(`/api/v2/entries?${goQuery({ provider: PROVIMUX_FIGURES.join(","), limit: "200", offset })}`)!.reads).toEqual([]);
    // Guard against adding on-request HTML->markdown conversion or whole-pack parsing on real packed twins (including openrouter, 211 KiB).
    const generation = v2Generation(bundle.meta);
    const packPattern = new RegExp(`^/data/v2/${generation.replace(/[.+?^${}()|[\]\\]/g, "\\$&")}/twins/(0|[1-9][0-9]{0,2})\\.pack$`);
    const sampleModel = index.entries.find((e) => e.canonical_id)?.canonical_id;
    const twinRoutes = [
      "/providers/index.html.md",
      "/providers/openrouter/index.html.md",
      "/models/index.html.md",
      ...(sampleModel ? [`/models/${sampleModel.split("/").map(encodeURIComponent).join("/")}/index.html.md`] : []),
      "/entries/openai/chat-latest.md",
    ].filter((path) => isPacked(path));
    for (const path of twinRoutes) {
      const done = await ask(built, bundle, liveDirectory, path);
      expect([path, done.status, done.reads.length, done.parsed]).toEqual([path, 200, 1, {}]);
      const match = packPattern.exec(done.reads[0]!);
      expect(match, done.reads[0]).not.toBeNull();
      expect(Number(match![1])).toBeLessThan(TWIN_PACKS);
      expect(done.binary[done.reads[0]!]!).toBeLessThanOrEqual(TWIN_PACK_STOP);
      expect(done.jsonParsed, path).toBeLessThan(TWIN_INDEX_PARSED);
    }
  }, 300_000);
});
