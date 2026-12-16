// The site as Cloudflare serves it after the switch (docs/design/static-at-deploy.md, section 4; tests/edge.ts): which
// paths reach the Worker, and what a search engine reads, by name: each page's canonical link, robots meta, title and
// description; the sitemaps and every address in them answering 200 with its file; robots.txt; a missing address
// answering 404 with noindex. On the fixture, built as `npm run build` builds it, and on the build in dist/ where there is one.
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { compiledArticles } from "../scripts/lib/build-pages.ts";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { ARTICLES_COMPILED, finishArticle, type Article, type ArticleSource } from "../src/core/articles.ts";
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
import { buildSite, builtFrom, fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored, indexOfBuild, runPagesOfBuild } from "./helpers.ts";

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
    for (const path of ["/", "/index.html", "/index.html.md", "/404", "/404.html", "/providers", "/models", "/articles", "/entries", "/entry", "/evidence", "/evidence/", "/calculator", "/calculator/", "/calculator/index.html.md", "/docs", "/docs/api/", "/api/v3/meta", "/api/v2/meta", "/api/v1/meta", "/_catalog/entries", "/.well-known/api-catalog", "/data", "/data/index.json", "/data/v3/gen/openapi.json", "/data/v2/gen/openapi.json", "/llms.txt", "/robots.txt", "/sitemap.xml", "/sitemap-entries-1.xml", "/favicon.ico", "/favicon.svg", "/apple-touch-icon.png", "/og.png", "/reading-examples.json", "/current.json", "/site-shell", "/site-shell/index.html", "/reference-content", "/reference-content/docs/api.json", "/snapshots", "/snapshots/x", "/provimux", "/provimux/", "/pi-cache-keeper", "/pi-cache-keeper/", "/teamvssolo", "/teamvssolo/", "/support", "/support/"]) {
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
  // The articles as the build compiled them (a draft only in a build made with drafts), by their records.
  const articles = compiledArticles(root);
  // The fixed pages, the articles' and the runs of the working-day benchmark, then the providers, the models and the
  // entries: the pages as the build places them.
  const { pages } = sitePages(index, [...articles.map((article) => `/articles/${article.slug}/`), ...runPagesOfBuild(root)]);
  // A draft, where there is one, is built and never to be indexed.
  const drafts = new Set(articles.filter((article) => article.draft || article.published === null).map((article) => `/articles/${article.slug}/`));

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
    // No page says noindex, but the working-day benchmark's while it is not listed (WORKDAY_LISTED) and a draft: the meta and the header.
    const hidden = (!WORKDAY_LISTED && page.address.startsWith(WORKDAY)) || drafts.has(page.address);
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
  // Every page, but the working-day benchmark's while it is not listed (WORKDAY_LISTED) and the drafts: built, and in
  // no sitemap. The articles come last, in a sitemap of their own: each published one that is built, the newest
  // publication first, then by title.
  const articlePages = new Set(articles.map((article) => `/articles/${article.slug}/`));
  const built = new Set(pages.map((page) => page.address));
  const published = articles.filter((article) => !article.draft && article.published !== null && built.has(`/articles/${article.slug}/`))
    .sort((a, b) => (a.published! < b.published! ? 1 : a.published! > b.published! ? -1 : a.title.localeCompare(b.title)));
  const addresses = [
    ...pages.filter((page) => (WORKDAY_LISTED || !page.address.startsWith(WORKDAY)) && !articlePages.has(page.address)).map((page) => `${SITE}${page.address}`),
    ...published.map((article) => `${SITE}/articles/${article.slug}/`),
  ];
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
    expect(publish({ dataDir, rootDir: ROOT, now: () => new Date(NOW), v3: true }).errors).toEqual([]);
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

// A build made with drafts, with articles: two published (one changed after its publication) and a draft. An article
// is a page like the others, and the published ones are listed last; the draft is built, not to be indexed, in no sitemap.
describe("what a search engine reads, on the fixture with articles", () => {
  const article = (slug: string, title: string, more: Partial<ArticleSource>): Article => finishArticle({ slug, title, description: `What ${title.toLowerCase()} is about.`, lead: title, html: "<p>The text.</p>", ...more });
  const ARTICLES = [
    article("changed-after", "Changed after", { published: "2026-11-02", updated: "2026-11-20", changes: [{ date: "2026-11-20", text: "A total corrected." }] }),
    article("published-later", "Published later", { published: "2026-11-05" }),
    article("a-draft", "A draft", { draft: true, published: null }),
  ];
  let root: string;
  let index: Index;
  beforeAll(async () => {
    const dataDir = tempDataDir();
    await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    writeAuthored(dataDir);
    expect(publish({ dataDir, rootDir: ROOT, now: () => new Date(NOW), v3: true }).errors).toEqual([]);
    root = tempDataDir();
    mkdirSync(join(root, ARTICLES_COMPILED), { recursive: true });
    for (const one of ARTICLES) writeFileSync(join(root, ARTICLES_COMPILED, `${one.slug}.json`), JSON.stringify(one));
    await buildSite(join(dataDir, "published"), root, { now: () => new Date(NOW) });
    copyFileSync(join(ROOT, "public", "robots.txt"), join(root, "robots.txt"));
    index = indexOfBuild(root);
  }, 120_000);

  it("finds every page, the articles too, at its address with its canonical, title and description; the published articles last in the sitemaps, the draft in none", async () => {
    expect(await seoProblems(root, index)).toEqual([]);
    // What the checks were given: the three articles built, and the two published ones, the newest first, in the last sitemap.
    expect(ARTICLES.map((one) => existsSync(join(root, "articles", one.slug, "index.html")) && existsSync(join(root, "articles", one.slug, "index.html.md")))).toEqual([true, true, true]);
    expect(readFileSync(join(root, "sitemap.xml"), "utf8").split("\n").at(-3)).toBe(`<sitemap><loc>${SITE}/sitemap-articles.xml</loc></sitemap>`);
    expect([...readFileSync(join(root, "sitemap-articles.xml"), "utf8").matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1])).toEqual([`${SITE}/articles/published-later/`, `${SITE}/articles/changed-after/`]);
  }, 120_000);

  it("reports an article left out of the sitemaps, listed before the other pages or a draft listed, and an article page or twin that is not right", async () => {
    // A copy of the build, so the other tests read it as built.
    const copy = tempDataDir();
    cpSync(root, copy, { recursive: true });
    builtFrom.set(copy, builtFrom.get(root)!);
    /** The problems found once each `before` of the files, which must be there, is its `after`; the files are then put back. */
    const tampered = async (...changes: [file: string, before: string, after: string][]): Promise<string[]> => {
      const kept = new Map<string, string>();
      try {
        for (const [file, before, after] of changes) {
          const path = join(copy, file);
          const text = readFileSync(path, "utf8");
          if (!kept.has(path)) kept.set(path, text);
          expect([file, before, text.includes(before)]).toEqual([file, before, true]);
          writeFileSync(path, text.replace(before, after));
        }
        return await seoProblems(copy, index);
      } finally {
        for (const [path, text] of kept) writeFileSync(path, text);
      }
    };
    // The pages the sitemaps list: all the build placed but the draft and, while it is not listed, the working-day benchmark's.
    const listed = sitePages(index, [...ARTICLES.map((one) => `/articles/${one.slug}/`), ...runPagesOfBuild(copy)]).pages
      .filter((page) => page.address !== "/articles/a-draft/" && (WORKDAY_LISTED || !page.address.startsWith(WORKDAY))).length;
    const wrong = (count: number) => `the sitemaps list ${count} addresses, the pages are ${listed}, or not in order`;
    const articlesLine = `<sitemap><loc>${SITE}/sitemap-articles.xml</loc></sitemap>\n`;
    const pagesLine = `<sitemap><loc>${SITE}/sitemap-pages.xml</loc></sitemap>\n`;
    // An article left out, a draft listed, the articles' sitemap not named, or named first: every address there, in another order.
    expect(await tampered(["sitemap-articles.xml", `<url><loc>${SITE}/articles/published-later/</loc><lastmod>2026-11-05</lastmod></url>\n`, ""])).toEqual([wrong(listed - 1)]);
    expect(await tampered(["sitemap-articles.xml", "</urlset>", `<url><loc>${SITE}/articles/a-draft/</loc><lastmod>2026-11-05</lastmod></url>\n</urlset>`])).toEqual([wrong(listed + 1)]);
    expect(await tampered(["sitemap.xml", articlesLine, ""])).toEqual([wrong(listed - 2)]);
    expect(await tampered(["sitemap.xml", articlesLine, ""], ["sitemap.xml", pagesLine, `${articlesLine}${pagesLine}`])).toEqual([wrong(listed)]);
    // A provider left out: the other pages are checked as strictly as before.
    const provider = /<url><loc>[^<]+<\/loc><\/url>\n/.exec(readFileSync(join(copy, "sitemap-providers.xml"), "utf8"))![0];
    expect(await tampered(["sitemap-providers.xml", provider, ""])).toEqual([wrong(listed - 1)]);
    // A draft whose page and headers do not say noindex, an article's twin and an article's page that name another address.
    expect(await tampered(
      ["articles/a-draft/index.html", '<meta name="robots" content="noindex">', ""],
      ["_headers", "/articles/a-draft/*\n  X-Robots-Tag: noindex\n", ""],
      ["articles/changed-after/index.html.md", `canonical: ${SITE}/articles/changed-after/\n`, `canonical: ${SITE}/articles/\n`],
      ["articles/published-later/index.html", `<link rel="canonical" href="${SITE}/articles/published-later/"`, `<link rel="canonical" href="${SITE}/articles/changed-after/"`],
    )).toEqual([
      "/articles/a-draft/: robots undefined",
      "/articles/a-draft/: X-Robots-Tag null",
      "/articles/changed-after/index.html.md: 200, not the page's title, description and canonical",
      `/articles/published-later/: canonical ${SITE}/articles/changed-after/`,
    ]);
    // Put back, nothing is wrong.
    expect(await seoProblems(copy, index)).toEqual([]);
  }, 600_000);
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
