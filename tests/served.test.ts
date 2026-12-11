// The site as Cloudflare serves it after the switch (docs/design/static-at-deploy.md, section 4; tests/edge.ts): which
// paths reach the Worker, and what a search engine reads, by name: each page's canonical link, robots meta, title and
// description; the sitemaps and every address in them answering 200 with its file; robots.txt; a missing address
// answering 404 with noindex. On the fixture, built as `npm run build` builds it, and on the build in dist/ where there is one.
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import type { BundleData } from "../src/core/bundle.ts";
import { SITE, WORKDAY_LISTED } from "../src/core/crawl.ts";
import { WORKDAY } from "../src/core/workday-view.ts";
import type { Index } from "../src/core/entries.ts";
import { PI_CACHE_KEEPER } from "../src/core/pi-cache-keeper-site.ts";
import { isSitePage } from "../src/core/product-site.ts";
import { PROVIMUX } from "../src/core/provimux-site.ts";
import { FILES_FIRST, pageRoute, WORKER_FIRST, WORKER_PAGES, workerFirst } from "../src/core/served-pages.ts";
import { sitePages } from "../src/core/site-files.ts";
import { TEAMVSSOLO } from "../src/core/teamvssolo-site.ts";
import { siteWorker } from "../worker/app.ts";
import { edge } from "./edge.ts";
import { buildSite, fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored, indexOfBuild, runPagesOfBuild } from "./helpers.ts";

const NOW = "2026-11-22T12:00:00Z";
const unescape = (text: string): string => text.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

describe("what reaches the Worker", () => {
  it("matches wrangler.jsonc's positive-only WORKER_FIRST list with auto-trailing-slash and not_found_handling none", () => {
    const config = readFileSync(join(ROOT, "wrangler.jsonc"), "utf8").replace(/^\s*\/\/.*$/gm, "");
    const assets = (JSON.parse(config) as { assets: { run_worker_first: string[]; html_handling: string; not_found_handling: string } }).assets;
    expect(assets.run_worker_first).toEqual(WORKER_FIRST);
    expect(WORKER_FIRST.length).toBe(44);
    expect(WORKER_FIRST.length).toBeLessThanOrEqual(100);
    expect(WORKER_FIRST.some((pattern) => pattern.startsWith("!"))).toBe(false);
    expect([assets.html_handling, assets.not_found_handling]).toEqual(["auto-trailing-slash", "none"]);
    // File-first folders are not matched by WORKER_FIRST: a file serves directly, a miss falls through to the Worker.
    for (const path of ["/entries/a/b", "/entries/a/b.md", "/providers/", "/providers/a/", "/models/a/b/index.html.md", "/articles/", "/articles/a/", "/articles/feed.xml", "/benchmarks/working-day/", "/benchmarks/working-day/runs/a/index.html.md", "/_astro/x.12345678.css"]) {
      expect([path, workerFirst(path)]).toEqual([path, false]);
    }
    // Worker-first addresses always invoke the Worker before any file lookup.
    for (const path of ["/", "/index.html", "/index.html.md", "/404", "/404.html", "/providers", "/models", "/articles", "/entries", "/entry", "/evidence", "/evidence/", "/calculator", "/calculator/", "/calculator/index.html.md", "/docs", "/docs/api/", "/api/v2/meta", "/api/v1/meta", "/_catalog/entries", "/.well-known/api-catalog", "/data", "/data/index.json", "/data/v2/gen/openapi.json", "/llms.txt", "/robots.txt", "/sitemap.xml", "/sitemap-entries-1.xml", "/favicon.ico", "/favicon.svg", "/apple-touch-icon.png", "/og.png", "/reading-examples.json", "/current.json", "/site-shell", "/site-shell/index.html", "/reference-content", "/reference-content/docs/api.json", "/snapshots", "/snapshots/x", "/provimux", "/provimux/", "/pi-cache-keeper", "/pi-cache-keeper/", "/teamvssolo", "/teamvssolo/", "/support", "/support/"]) {
      expect([path, workerFirst(path)]).toEqual([path, true]);
    }
    // Patterns without `*` match exact paths only; `*` spans slashes.
    expect(workerFirst("/providers")).toBe(true);
    expect(workerFirst("/providers/")).toBe(false);
    expect(workerFirst("/providers-extra")).toBe(false);
    expect(workerFirst("/data/a/b/c")).toBe(true);
  });

  it("never has a product site's page under the three families, the articles or the benchmark's pages: the file layer would answer it with providers.dev's", () => {
    const inFilesFirst = (path: string): boolean => FILES_FIRST.some((pattern) => path.startsWith(pattern.slice(0, -1)));
    for (const site of [PROVIMUX, PI_CACHE_KEEPER, TEAMVSSOLO]) {
      const base = site.assets.replace(/\/+$/, "");
      expect([site.host, base, workerFirst(base)]).toEqual([site.host, base, true]);
      expect([site.host, `${base}/index.html`, workerFirst(`${base}/index.html`)]).toEqual([site.host, `${base}/index.html`, true]);
      for (const path of site.pages) expect([site.host, path, inFilesFirst(path)]).toEqual([site.host, path, false]);
      for (const path of ["/entries/a/b", "/providers/a/", "/models/a/b/", "/articles/", "/articles/a/", "/benchmarks/working-day/"]) expect([site.host, path, isSitePage(site, path)]).toEqual([site.host, path, false]);
    }
  });

  it("answers its own pages from their files, markdown by Accept or the format query, and nothing else", () => {
    const none = new URLSearchParams();
    for (const path of WORKER_PAGES.keys()) {
      expect(pageRoute(path, none, null)).toMatchObject({ file: path, canonical: path, markdown: false, negotiated: true });
      expect(pageRoute(path, none, "text/markdown")).toMatchObject({ file: `${path}index.html.md`, markdown: true, negotiated: true });
      expect(pageRoute(path, new URLSearchParams("format=markdown"), null)).toMatchObject({ file: `${path}index.html.md`, markdown: true, negotiated: false });
      expect(pageRoute(`${path}index.html.md`, none, null)).toMatchObject({ file: `${path}index.html.md`, canonical: path, markdown: true, negotiated: false });
      if (path !== "/") expect(pageRoute(path.slice(0, -1), none, null)).toEqual({ redirect: path, keepQuery: true, negotiated: true });
    }
    expect(pageRoute("/providers", none, null)).toEqual({ redirect: "/providers/", keepQuery: true, negotiated: true });
    expect(pageRoute("/entry", new URLSearchParams("ref=a/b"), null)).toEqual({ redirect: "/entries/a/b", keepQuery: false, negotiated: false });
    for (const path of ["/entry", "/nothing", "/evidence/x", "/docs/", "/docs/support/index.html.md", "/index.html", "/entries"]) expect([path, "missing" in pageRoute(path, none, null)]).toEqual([path, true]);
  });
});

/** The search engine's checks over a built folder, as Cloudflare serves it: every problem found, in words. */
async function seoProblems(root: string, index: Index): Promise<string[]> {
  const site = edge(root);
  const get = (path: string, init: RequestInit = {}): Promise<Response> => site.fetch(new Request(`${SITE}${path}`, init));
  const problems: string[] = [];
  // The fixed pages, the runs of the working-day benchmark, then the providers, the models and the entries.
  const { pages } = sitePages(index, runPagesOfBuild(root));

  // Every page: 200 with its file; its canonical is its own address, no robots meta; a title and a description,
  // the same as its markdown twin's.
  const titles = new Map<string, string>();
  for (const page of pages) {
    const response = await get(page.address);
    const html = await response.text();
    if (response.status !== 200 || html !== readFileSync(join(root, page.file), "utf8")) { problems.push(`${page.address}: ${response.status}, not its file`); continue; }
    const canonical = /<link rel="canonical" href="([^"]*)"/.exec(html)?.[1];
    const robots = /<meta name="robots" content="([^"]*)"/.exec(html)?.[1];
    const title = /<title>([^<]*)<\/title>/.exec(html)?.[1];
    const description = /<meta name="description" content="([^"]*)"/.exec(html)?.[1];
    if (canonical !== `${SITE}${page.address}`) problems.push(`${page.address}: canonical ${canonical}`);
    // No page says noindex, but the working-day benchmark's while it is not listed (WORKDAY_LISTED): the meta and the header.
    const hidden = !WORKDAY_LISTED && page.address.startsWith(WORKDAY);
    if (robots !== (hidden ? "noindex" : undefined)) problems.push(`${page.address}: robots ${robots}`);
    if (response.headers.get("X-Robots-Tag") !== (hidden ? "noindex" : null)) problems.push(`${page.address}: X-Robots-Tag ${response.headers.get("X-Robots-Tag")}`);
    if (!title || !description) problems.push(`${page.address}: no title or description`);
    else if (titles.has(title)) problems.push(`${page.address}: the title of ${titles.get(title)}`);
    else titles.set(title, page.address);
    if (page.twin && title && description) {
      const twin = await get(page.twin.address);
      const front = await twin.text();
      if (twin.status !== 200 || !front.startsWith(`---\ntitle: ${JSON.stringify(unescape(title))}\ndescription: ${JSON.stringify(unescape(description))}\ncanonical: ${SITE}${page.address}\n---\n`)) problems.push(`${page.twin.address}: ${twin.status}, not the page's title, description and canonical`);
      if (twin.headers.get("Link") !== `<${SITE}${page.address}>; rel="canonical"`) problems.push(`${page.twin.address}: Link ${twin.headers.get("Link")}`);
    }
  }

  // The sitemaps: the index names each file, each answers with its file, every address in them is a page that answers
  // 200 with its file, and every page is in them.
  const sitemapIndex = await get("/sitemap.xml");
  const files = [...(await sitemapIndex.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => new URL(match[1]!).pathname);
  if (sitemapIndex.status !== 200 || files.length === 0) problems.push(`/sitemap.xml: ${sitemapIndex.status}, ${files.length} sitemaps`);
  const listed: string[] = [];
  for (const file of files) {
    const response = await get(file);
    const text = await response.text();
    if (response.status !== 200 || response.headers.get("Content-Type") !== "application/xml; charset=utf-8" || text !== readFileSync(join(root, file), "utf8")) problems.push(`${file}: ${response.status}, not its file`);
    listed.push(...[...text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]!));
  }
  // Every page, but the working-day benchmark's while it is not listed (WORKDAY_LISTED): built, and in no sitemap.
  const addresses = pages.filter((page) => WORKDAY_LISTED || !page.address.startsWith(WORKDAY)).map((page) => `${SITE}${page.address}`);
  if (JSON.stringify(listed) !== JSON.stringify(addresses)) problems.push(`the sitemaps list ${listed.length} addresses, the pages are ${addresses.length}, or not in order`);

  // robots.txt: every crawler welcome, and the sitemap named.
  const robots = await get("/robots.txt");
  const rules = await robots.text();
  if (robots.status !== 200 || !rules.includes("User-agent: *\n") || !rules.includes("Allow: /\n") || /Disallow:\s*\//.test(rules) || !rules.includes(`Sitemap: ${SITE}/sitemap.xml`)) problems.push(`/robots.txt: ${robots.status}, ${JSON.stringify(rules.slice(0, 200))}`);

  // A missing address: 404, never to be indexed, answered by the Worker everywhere (not_found_handling: "none").
  for (const path of ["/entries/nobody/nothing", "/entries/nobody/nothing.md", "/providers/nobody/", "/models/nobody/nothing/", "/nothing", "/evidence/nothing", "/calculator/nothing", "/docs/nothing/"]) {
    const response = await get(path);
    const html = await response.text();
    const noindex = /<meta name="robots" content="noindex">/.test(html) && response.headers.get("X-Robots-Tag") === "noindex";
    if (response.status !== 404 || !noindex || response.headers.get("Cache-Control") !== "no-store" || /rel="canonical"/.test(html)) problems.push(`${path}: ${response.status}, noindex ${noindex}, cache ${response.headers.get("Cache-Control")}`);
  }
  return problems;
}

describe("what a search engine reads, on the fixture", () => {
  let root: string;
  let index: Index;
  beforeAll(async () => {
    const dataDir = tempDataDir();
    await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    writeAuthored(dataDir);
    expect(publish({ dataDir, rootDir: ROOT, now: () => new Date(NOW), v2: true }).errors).toEqual([]);
    root = tempDataDir();
    await buildSite(join(dataDir, "published"), root, { now: () => new Date(NOW) });
    index = indexOfBuild(root);
  }, 120_000);

  it("finds every page at its address with its canonical, title and description, in the sitemaps; robots.txt; 404 with noindex", async () => {
    // A test's build has no template build: the site's own robots.txt, as Astro copies it from public/.
    copyFileSync(join(ROOT, "public", "robots.txt"), join(root, "robots.txt"));
    expect(await seoProblems(root, index)).toEqual([]);
  }, 120_000);

  it("routes the three address kinds: Worker-first, existing file without Worker, and missing file falling through to Worker", async () => {
    const served = edge(root);
    // Worker-first: /providers (no trailing slash) hits Worker -> 301 to /providers/.
    const bare = await served.fetch(new Request(`${SITE}/providers`));
    expect([bare.status, bare.headers.get("Location")]).toEqual([301, `${SITE}/providers/`]);
    // File-first with file: /providers/ is served directly (no X-Dataset-Generated-At, which Worker sets on its pages).
    const file = await served.fetch(new Request(`${SITE}/providers/`));
    expect([file.status, file.headers.get("X-Dataset-Generated-At")]).toEqual([200, null]);
    // No file under a file-first folder: falls through to Worker -> 404 no-store noindex (and POST -> 405 with Allow).
    const miss = await served.fetch(new Request(`${SITE}/entries/no-such/model`));
    expect([miss.status, miss.headers.get("Cache-Control"), miss.headers.get("X-Robots-Tag")]).toEqual([404, "no-store", "noindex"]);
    const postMiss = await served.fetch(new Request(`${SITE}/entries/no-such/model`, { method: "POST" }));
    expect([postMiss.status, postMiss.headers.get("Allow")]).toEqual([405, "GET, HEAD"]);
  });
});

describe("what a search engine reads, on the build in dist/", () => {
  const built = join(ROOT, "dist");
  it.skipIf(!(existsSync(join(built, "data", "v2")) && existsSync(join(ROOT, "data", "published", "bundle"))) || !existsSync(join(built, "404.html")))("finds every page at its address with its canonical, title and description, in the sitemaps; robots.txt; 404 with noindex", async () => {
    const index = indexOfBuild(built);
    expect(await seoProblems(built, index)).toEqual([]);
  }, 600_000);
});

describe("expandEntry promotionNotes and servedPage canonical redirect", () => {
  it("redirects servedPage paths against SITE rather than the request origin", async () => {
    const bundle = {
      meta: { dataset_version: "test", generated_at: "2026-12-08T00:00:00Z" },
      rows: [],
      providers: [],
      summary: () => new Uint8Array(),
    } as unknown as BundleData;
    const worker = siteWorker(() => bundle);
    const res = await worker.fetch(new Request("http://untrusted.example/providers?q=1"), {
      ASSETS: { fetch: async () => new Response(null, { status: 404 }) },
    });
    expect(res.status).toBe(301);
    expect(res.headers.get("Location")).toBe(`${SITE}/providers/?q=1`);
  });
});
