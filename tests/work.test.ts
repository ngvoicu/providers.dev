// The work of every route of the Worker (docs/design/static-at-deploy.md, section 2.2): a request reads a few small
// files or none, and never parses what it only passes on. Every route is asked through the Worker itself, over the
// bundle of its publication and an ASSETS binding that counts what is read, what is parsed and what is passed through.
// Every read of ASSETS is a subrequest, and Cloudflare allows 50 in one invocation (in 1.5.0 /api/v1/listings?view=full
// failed above 48): no route may read more than READS. No route parses more than PARSED, and none reads the summaries
// from a file: they are in the bundle.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { bundleData } from "../scripts/lib/bundle-files.ts";
import { brief, handleApi, type ApiData, type AssetBinding } from "../src/core/api.ts";
import type { BundleData } from "../src/core/bundle.ts";
import { SHARD_BYTES, SHARD_SIZE, shardsOf, type Index } from "../src/core/entries.ts";
import type { Listing, ListingModel } from "../src/core/listings.ts";
import { ENDPOINTS } from "../src/core/openapi.ts";
import { FULL_LISTING_LIMIT, MAX_LIMIT } from "../src/core/query.ts";
import { DOCUMENTS } from "../src/core/resources.ts";
import type { Catalog } from "../src/core/schema.ts";
import { servedWithoutWorker } from "../src/core/served-pages.ts";
import { siteWorker } from "../worker/app.ts";
import { PI_CACHE_KEEPER } from "../src/core/pi-cache-keeper-site.ts";
import { PROVIMUX } from "../src/core/provimux-site.ts";
import { TEAMVSSOLO } from "../src/core/teamvssolo-site.ts";
import { buildSite, depsFrom, fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored, type Deps } from "./helpers.ts";

/** The most ASSETS reads one request may make: Cloudflare's cap is 50, and 5 are left for what comes next. */
const READS = 45;
/** The most bytes of files one request may parse. */
const PARSED = 512 * 1024;
/** Provimux's two sets (its modellists package): the entries' providers and the listings' providers. */
const PROVIMUX_FIGURES = ["anthropic", "antigravity", "claude-subscription", "devin", "github-copilot", "google", "google-vertex", "meta-subscription", "openai", "openai-codex", "openrouter", "xai"];
const PROVIMUX_LISTINGS = ["antigravity", "claude-subscription", "devin", "github-copilot", "google", "google-vertex", "kimi-code-plan-global", "meta-subscription", "openai-codex", "xai"];

/** What one request did: the files it read, the bytes it parsed, the bytes it passed through unparsed. */
interface Work { status: number; reads: string[]; parsed: Record<string, number>; passed: number; ms: number }

/** ASSETS over a built folder, every read counted, and each file's bytes counted as parsed or as passed through. */
function counting(root: string): { assets: AssetBinding; work: Omit<Work, "status" | "ms"> } {
  const work = { reads: [] as string[], parsed: {} as Record<string, number>, passed: 0 };
  const assets: AssetBinding = {
    async fetch(request) {
      const path = decodeURIComponent(new URL(typeof request === "string" ? request : request.url).pathname);
      work.reads.push(path);
      const file = join(root, path.endsWith("/") ? `${path}index.html` : path);
      if (!existsSync(file) || !statSync(file).isFile()) return new Response(null, { status: 404 });
      const bytes = readFileSync(file);
      const response = new Response(bytes);
      // Read whole as text or JSON: parsed. Read as a stream: passed through.
      const parse = (): void => { work.parsed[path] = bytes.length; };
      const { json, text } = { json: response.json.bind(response), text: response.text.bind(response) };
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
      return Object.assign(response, { json: () => (parse(), json()), text: () => (parse(), text()) });
    },
  };
  return { assets, work };
}

/** One request through the Worker, over a bundle and a built folder: its status and its work. */
async function ask(root: string, bundle: BundleData, path: string, headers: Record<string, string> = {}): Promise<Work> {
  const { assets, work } = counting(root);
  const started = performance.now();
  const response = await siteWorker(() => bundle).fetch(new Request(`https://providers.dev${path}`, { headers }), { ASSETS: assets });
  await response.arrayBuffer();
  return { status: response.status, ...work, ms: performance.now() - started };
}

const parsedBytes = (work: Work): number => Object.values(work.parsed).reduce((sum, bytes) => sum + bytes, 0);
/** A file that holds summaries: the index in parts (gone) or whole. */
const summaryFile = (path: string): boolean => path.includes("/index-parts/") || path.startsWith("/data/index.json");

/** Go's url.Values.Encode, as Provimux writes its queries. */
const goQuery = (values: Record<string, string>): string => Object.keys(values).sort().map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(values[key]!)}`).join("&");

/** A run and a scenario of the working-day benchmark that no build has: asked where a build has none, and answered 404. */
const NO_RUN = "/api/v1/benchmarks/working-day/runs/2026-01-01-no-run";
const NO_SCENARIO = "/api/v1/benchmarks/working-day/scenarios/0.0";
/** The paths a route may answer 404 on. */
const MISSING = ["/nothing", "/api/v1/listings/nobody", "/api/v1/readings/nobody", NO_RUN, NO_SCENARIO];

/** Every route of the Worker on a built folder, with ids from its publication, and our programs' own requests. */
function routes(index: Index, root: string): string[] {
  const benchmark = JSON.parse(readFileSync(join(root, "data", "benchmarks", "working-day.json"), "utf8")) as { index: { run: string }[]; scenarios: { version: string }[] };
  const run = benchmark.index[0] ? `/api/v1/benchmarks/working-day/runs/${benchmark.index[0].run}` : NO_RUN;
  const scenario = benchmark.scenarios[0] ? `/api/v1/benchmarks/working-day/scenarios/${benchmark.scenarios[0].version}` : NO_SCENARIO;
  const listings = JSON.parse(readFileSync(join(root, "data", "listings.json"), "utf8")) as Listing[];
  const entry = index.entries[0]!;
  const model = index.entries.find((item) => item.canonical_id)?.canonical_id ?? "lab/model";
  const provider = index.providers[0]!.id;
  const listed = listings[0]?.provider ?? provider;
  const last = Math.max(0, Math.floor((listings.length - 1) / FULL_LISTING_LIMIT) * FULL_LISTING_LIMIT);
  const enc = (ref: string): string => ref.split("/").map(encodeURIComponent).join("/");
  const shard = readdirSync(join(root, "data", "entries", provider))[0]!;
  return [
    "/api/v1/meta", "/api/v1/openapi.json", "/api/v1/catalog", "/api/v1/facets", "/api.json", "/data/catalog.json", "/data/index.json",
    `/api/v1/entries?limit=${MAX_LIMIT}`, `/api/v1/entries/${enc(entry.ref)}`, "/api/v1/entries?max_age_months=6&sort=price_in",
    `/api/v1/providers?limit=${MAX_LIMIT}`, `/api/v1/providers/${provider}`, `/api/v1/providers/${provider}?view=full`,
    `/api/v1/models?limit=${MAX_LIMIT}`, `/api/v1/models/${model}`,
    `/api/v1/evaluations/cache?limit=${MAX_LIMIT}`, `/api/v1/evaluations/limits?limit=${MAX_LIMIT}`,
    `/api/v1/listings?limit=${MAX_LIMIT}`, "/api/v1/listings?view=full", `/api/v1/listings?view=full&limit=${FULL_LISTING_LIMIT}`,
    `/api/v1/listings?view=full&limit=${FULL_LISTING_LIMIT}&offset=${last}`, `/api/v1/listings/${listed}`, "/api/v1/listings/nobody",
    `/api/v1/corrections?limit=${MAX_LIMIT}`, `/api/v1/pi-providers?limit=${MAX_LIMIT}`, ...DOCUMENTS.map((document) => `/api/v1/docs/${document}`),
    "/api/v1/benchmarks/working-day", run, scenario, `/api/v1/readings/${provider}`, "/api/v1/readings/nobody",
    // Provimux, pi-cache-keeper, groundtruth and the deploy gate.
    `/api/v1/listings?${goQuery({ view: "full", limit: "40", provider: PROVIMUX_LISTINGS.join(",") })}`,
    `/api/v1/entries?${goQuery({ provider: PROVIMUX_FIGURES.join(","), limit: "200", offset: "0" })}`,
    `/api/v1/entries?${goQuery({ provider: PROVIMUX_FIGURES.join(","), limit: "200", offset: "200" })}`,
    `/api/v1/entries?provider=${provider}&limit=200&offset=0`,
    `/data/entries/${provider}/${shard}`, `/data/listings/${listed}.json`, `/data/readings/${provider}.json`, "/data/listings.json", "/data/evaluations.json", "/data/corrections.json", "/data/meta.json", "/data/NOTICE.txt", "/data/LICENSE-pi.txt",
    // The pages and root files the Worker answers.
    "/", "/evidence/", "/docs/api/", "/docs/methodology/", "/index.html.md", "/sitemap.xml", "/sitemap-entries-1.xml", "/llms.txt", "/.well-known/api-catalog", "/favicon.svg", "/nothing",
  ].filter((path) => !servedWithoutWorker(path.split("?")[0]!));
}

/** Every route's work, and what breaks the rules. */
async function workOf(root: string, bundle: BundleData, index: Index): Promise<{ work: Map<string, Work>; broken: string[] }> {
  const work = new Map<string, Work>();
  const broken: string[] = [];
  for (const path of routes(index, root)) {
    const done = await ask(root, bundle, path, { "Accept-Encoding": "gzip" });
    work.set(path, done);
    if (done.reads.length > READS) broken.push(`${path}: ${done.reads.length} reads`);
    if (parsedBytes(done) > PARSED) broken.push(`${path}: parses ${parsedBytes(done)} bytes (${Object.keys(done.parsed).join(", ")})`);
    if (done.reads.some(summaryFile) && path !== "/data/index.json") broken.push(`${path}: reads a file of summaries (${done.reads.filter(summaryFile).join(", ")})`);
    if (path === "/data/index.json" && Object.keys(done.parsed).length > 0) broken.push(`${path}: parses the index`);
  }
  return { work, broken };
}

let dataDir: string;
let root: string;
let deps: Deps;
beforeAll(async () => {
  dataDir = tempDataDir();
  await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
  writeAuthored(dataDir);
  // The working-day benchmark: run 1 as groundtruth published it (tests/workday.test.ts).
  mkdirSync(join(dataDir, "sources"), { recursive: true });
  writeFileSync(join(dataDir, "sources", "workday.json"), readFileSync(join(ROOT, "tests", "fixtures", "workday.json")));
  expect(publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-11-22T12:00:00Z") }).errors).toEqual([]);
  root = tempDataDir();
  mkdirSync(join(root, "reference-content", "docs"), { recursive: true });
  for (const document of DOCUMENTS) writeFileSync(join(root, "reference-content", "docs", `${document}.json`), JSON.stringify({ title: document, description: document, lead: document, toc: [], body_html: "<p>…</p>" }));
  await buildSite(join(dataDir, "published"), root, { shell: "<html><head><title>%%PAGE_TITLE%%</title></head><body>%%PAGE_HTML%%</body></html>" });
  deps = depsFrom(join(dataDir, "published"));
  // More listings than a page in full holds, three times over: a count that grows with the listings shows here.
  const data = join(root, "data");
  const model: ListingModel = { id: "m", name: null, owner: null, entry: null, canonical: null, released: null, context_window: null, max_input: null, max_output: null, input_modalities: null, output_modalities: null, reasoning: null, web_search: null, aliases: [], variants: [], plans: [], hidden: null, removed_on: null, listed_by: ["listed"], sources: { name: null, owner: null, released: null, context_window: null, max_input: null, max_output: null, input_modalities: null, output_modalities: null, reasoning: { supported: null, levels: null, budget_min: null, budget_max: null, can_disable: null, dynamic: null, disable_with: null }, web_search: null, aliases: null, variants: null, plans: null, hidden: null, removed_on: null } };
  const listings = Array.from({ length: FULL_LISTING_LIMIT * 3 }, (_, i): Listing => ({ provider: `listed-${String(i).padStart(3, "0")}`, basis: "listed", listed_at: "2026-11-22", lists: { listed: { listed_at: "2026-11-22", model_count: 1 }, "providers.dev": null, "models.dev": null, "pi.dev": null }, client: "provimux", client_label: "Provimux", evidence: [], model_count: 1, models: [model] }));
  writeFileSync(join(data, "listings.json"), JSON.stringify(listings.map((item) => ({ ...item, models: null }))));
  for (const item of listings) writeFileSync(join(data, "listings", `${item.provider}.json`), JSON.stringify(item));
}, 120_000);

describe("the work of every route", () => {
  it("covers every path of the API", () => {
    const asked = routes(deps.index, root).map((path) => path.split("?")[0]!);
    for (const { path } of ENDPOINTS) {
      const pattern = new RegExp(`^${path.replace(/\{model\}/g, ".+").replace(/\{[a-z]+\}/g, "[^/]+")}$`);
      expect(asked.some((item) => pattern.test(item)), path).toBe(true);
    }
  });

  it("holds on a publication with more listings than a page in full: no route reads more than 45 files, parses more than 512 KB or reads a file of summaries", async () => {
    const { work, broken } = await workOf(root, deps, deps.index);
    expect(broken).toEqual([]);
    // The fixture has no icons; every other route answers.
    for (const [path, done] of work) if (![...MISSING, "/favicon.svg"].includes(path)) expect([path, done.status]).toEqual([path, 200]);
    // The fixture has a run and a scenario of the working-day benchmark, so neither is missing here.
    expect([...work.keys()].filter((path) => path === NO_RUN || path === NO_SCENARIO)).toEqual([]);
    expect(work.get("/api/v1/listings/nobody")!.status).toBe(404);
  });

  it("answers the meta, the entries, the providers and the models from the bundle alone: no file read", async () => {
    const provider = deps.index.providers[0]!.id;
    for (const path of ["/api/v1/meta", "/data/meta.json", "/data/NOTICE.txt", "/api/v1/entries?limit=200", `/api/v1/entries?${goQuery({ provider: PROVIMUX_FIGURES.join(","), limit: "200", offset: "0" })}`, `/api/v1/entries?provider=${provider}&limit=200&offset=0`, "/api/v1/providers", `/api/v1/providers/${provider}`, "/api/v1/models?limit=200", `/api/v1/models/${deps.index.entries.find((entry) => entry.canonical_id)!.canonical_id!}`]) {
      const done = await ask(root, deps, path);
      expect([path, done.status, done.reads]).toEqual([path, 200, []]);
    }
  });

  it("reads one shard for an entry in full, and parses only it", async () => {
    for (const entry of deps.index.entries.slice(0, 50)) {
      const done = await ask(root, deps, `/api/v1/entries/${entry.ref.split("/").map(encodeURIComponent).join("/")}`);
      expect([entry.ref, done.status, done.reads]).toEqual([entry.ref, 200, [`/data/entries/${entry.provider}/${entry.shard}.json`]]);
      expect(parsedBytes(done)).toBeLessThanOrEqual(SHARD_BYTES);
    }
  });

  it("reads the list and one file per listing for a page in full, and parses only the list", async () => {
    const done = await ask(root, deps, `/api/v1/listings?view=full&limit=${FULL_LISTING_LIMIT}`);
    expect(done.status).toBe(200);
    expect(done.reads.length).toBe(1 + FULL_LISTING_LIMIT);
    expect(Object.keys(done.parsed)).toEqual(["/data/listings.json"]);
  });

  it("passes the exports on unparsed, and the gzip of /data/index.json as stored", async () => {
    for (const path of ["/data/index.json", "/data/catalog.json", "/api/v1/catalog", "/api.json"]) {
      const done = await ask(root, deps, path, { "Accept-Encoding": "gzip" });
      expect([path, done.status, done.reads.length, done.parsed]).toEqual([path, 200, 1, {}]);
    }
  });
});

describe("the product hosts", () => {
  it("never serve an export: they are answered from their own folder before the API, and read nothing outside it", async () => {
    for (const { host, assets: folder } of [PROVIMUX, PI_CACHE_KEEPER, TEAMVSSOLO]) {
      for (const path of ["/api.json", "/api.json.deflate", "/api/v1/catalog", "/data/index.json", "/data/index.json.gz", "/data/catalog.json", "/data/catalog.json.gz", "/data/index.json.deflate"]) {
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

// The build `npm run build` made (Publish and Check build before they check): the real data, files and bundle.
const built = join(ROOT, "dist");
const published = join(ROOT, "data", "published");
describe.skipIf(!existsSync(join(built, "data", "listings.json")) || !existsSync(join(published, "bundle")))("the work of every route on the build in dist/", () => {
  it("holds: no route reads more than 45 files, parses more than 512 KB or reads a file of summaries; Provimux's two requests read the listings and nothing else", async () => {
    const index = JSON.parse(readFileSync(join(published, "site", "data", "index.json"), "utf8")) as Index;
    const bundle = bundleData(published);
    const { work, broken } = await workOf(built, bundle, index);
    expect(broken).toEqual([]);
    for (const [path, done] of work) if (!MISSING.includes(path)) expect(done.status, path).toBeLessThan(400);
    const listings = work.get(`/api/v1/listings?${goQuery({ view: "full", limit: "40", provider: PROVIMUX_LISTINGS.join(",") })}`)!;
    expect(listings.reads.filter((path) => !path.startsWith("/data/listings/"))).toEqual(["/data/listings.json"]);
    for (const offset of ["0", "200"]) expect(work.get(`/api/v1/entries?${goQuery({ provider: PROVIMUX_FIGURES.join(","), limit: "200", offset })}`)!.reads).toEqual([]);
  }, 300_000);
});
