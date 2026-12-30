// The crawl surface of providers.dev as the build writes it: the canonical each page states, the not-found page, and
// the sitemaps that list every page at the address the page states as canonical, the published articles last, in a
// sitemap of their own. How the files are served (the redirects, the not-found answers) is in tests/served.test.ts.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { articleRecords, DRAFTS_KEPT } from "../scripts/lib/article-drafts.ts";
import { compiledArticles } from "../scripts/lib/build-pages.ts";
import { loadProofDataset } from "../scripts/lib/proof-dataset.ts";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import type { AssetBinding } from "../src/core/http.ts";
import { ARTICLES_COMPILED, finishArticle, type Article, type ArticleSource } from "../src/core/articles.ts";
import { PUBLICATION_CACHE } from "../src/core/cache-control.ts";
import { ARTICLES_SITEMAP, BENCHMARKS_SITEMAP, FIXED_PAGES, listedFixedPages, SITEMAP_ENTRIES, SITEMAP_PATH, sitemapFiles, WORKDAY_LISTED } from "../src/core/crawl.ts";
import type { Index } from "../src/core/entries.ts";
import { MARK } from "../src/core/page-shell.ts";
import type { PageData, PageDeps } from "../src/core/pages.ts";
import type { Meta } from "../src/core/schema.ts";
import { siteWorker } from "../worker/app.ts";
import { openBundle, packBundle } from "../scripts/lib/bundle-files.ts";
import { buildSite, builtPage, depsFrom, type Deps, fetchReturning, fixtureUpstream, pageDataFrom, ROOT, runPagesOfBuild, tempDataDir, writeAuthored } from "./helpers.ts";
import { pageFiles } from "../src/core/site-files.ts";
import { readBuildMeta } from "../scripts/lib/publication.ts";

const shell = `<html><head><title>${MARK.title}</title>${MARK.head}</head><body><nav>${MARK.nav}</nav><main>${MARK.html}</main><footer>${MARK.dataset}</footer></body></html>`;
const now = () => new Date("2026-11-14T12:00:00Z");
let deps: Deps;
let data: PageData;
/** The Worker over the bundle of the test's publication. */
const worker = siteWorker(() => deps.worker!.data);
let dataDir: string;

beforeAll(async () => {
  dataDir = tempDataDir();
  await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
  writeAuthored(dataDir);
  expect(publish({ dataDir, rootDir: ROOT, now, v3: true }).errors).toEqual([]);
  deps = depsFrom(join(dataDir, "published"));
  data = pageDataFrom(join(dataDir, "published"));
});

const pageDeps = (from = data): PageDeps => ({
  data: from,
  shell: async () => new Response(shell),
  site: "https://providers.dev",
  now,
  withheld: deps.withheld,
  proofDataset: async () => loadProofDataset(deps.publishedDir!),
});
const page = (path: string, from?: PageData) => builtPage(path, pageDeps(from));
/** The canonical link and the robots meta a page states, null where it has none. */
async function head(path: string): Promise<{ status: number; canonical: string | null; robots: string | null }> {
  const response = await page(path);
  const html = await response.text();
  return {
    status: response.status,
    canonical: /<link rel="canonical" href="([^"]*)">/.exec(html)?.[1]?.replace(/&amp;/g, "&") ?? null,
    robots: /<meta name="robots" content="([^"]*)">/.exec(html)?.[1] ?? null,
  };
}

describe("the address of a page", () => {
  it("is the not-found page where it is no page", async () => {
    for (const path of ["/providers/nobody", "/models/lab/nothing", "/entries/provider-02/none/", "/docs/nothing", "/docs/support"]) {
      expect([path, (await page(path)).status]).toEqual([path, 404]);
    }
  });

  it("states as canonical the address built from the ids the data has, never the address asked", async () => {
    expect(await head("/providers/%70rovider-02/")).toEqual({ status: 200, canonical: "https://providers.dev/providers/provider-02/", robots: null });
    expect(await head("/models/lab%2Fmodel-3/")).toEqual({ status: 200, canonical: "https://providers.dev/models/lab/model-3/", robots: null });
    expect(await head("/entries/provider-02/lab%2Fmodel-4")).toEqual({ status: 200, canonical: "https://providers.dev/entries/provider-02/lab/model-4", robots: null });
    // The working-day benchmark's pages say noindex while it is not listed (WORKDAY_LISTED); every other page never does.
    const listed = listedFixedPages();
    for (const path of FIXED_PAGES) expect([path, await head(path)]).toEqual([path, { status: 200, canonical: `https://providers.dev${path}`, robots: listed.includes(path) ? null : "noindex" }]);
  });
});

describe("error pages", () => {
  it("answers an address that is no page with a real 404, not indexed and with no canonical", async () => {
    for (const path of ["/nope", "/entries/nope/nope", "/providers/nope/"]) {
      const response = await page(path);
      const html = await response.text();
      expect([path, response.status]).toEqual([path, 404]);
      expect(html).not.toContain('rel="canonical"');
      expect(html).toContain('<meta name="robots" content="noindex">');
    }
  });

  it("makes a page whose data cannot be read a 503 page, not indexed, and no page without the shell", async () => {
    const response = await page("/evidence/", { ...data, corrections: () => { throw new Error("The catalog cannot be read."); } });
    expect(response.status).toBe(503);
    expect(await response.text()).toContain('<meta name="robots" content="noindex">');
    await expect(builtPage("/providers/", { ...pageDeps(), shell: async () => null })).rejects.toThrow("Page template unavailable");
  });
});

/** The addresses of a urlset, after a strict check of its form: the XML declaration, the namespace, one loc a url. */
function locs(text: string): string[] {
  expect(text).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">\n(<url><loc>[^<>&]*(&(amp|lt|gt|quot|apos);[^<>&]*)*<\/loc><\/url>\n)*<\/urlset>\n$/);
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return [...text.matchAll(/<loc>([^<]*)<\/loc>/g)].map((match) => match[1]!.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => entities[name]!));
}
function sitemapNames(text: string): string[] {
  expect(text).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>\n<sitemapindex xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">\n(<sitemap><loc>https:\/\/providers\.dev\/sitemap-[a-z0-9-]+\.xml<\/loc><\/sitemap>\n)+<\/sitemapindex>\n$/);
  return [...text.matchAll(/<loc>https:\/\/providers\.dev\/([^<]*)<\/loc>/g)].map((match) => match[1]!);
}
/**
 * The addresses of the articles' urlset, each with its day, after a strict check of its form: the XML declaration, the
 * namespace, at least one url, and in each url one loc and one lastmod that is a day (YYYY-MM-DD), nothing else.
 */
function datedLocs(text: string): [string, string][] {
  expect(text).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">\n(<url><loc>[^<>&]*(&(amp|lt|gt|quot|apos);[^<>&]*)*<\/loc><lastmod>\d{4}-\d{2}-\d{2}<\/lastmod><\/url>\n)+<\/urlset>\n$/);
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return [...text.matchAll(/<url><loc>([^<]*)<\/loc><lastmod>([^<]*)<\/lastmod><\/url>/g)].map((match) => [match[1]!.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => entities[name]!), match[2]!]);
}
/**
 * The articles the sitemaps list, worked out from the records the build compiled, never from what it wrote: each one
 * published (no draft, a day of publication) at its address, with the day its text last changed (`updated`, else
 * `published`), the newest publication first, then by title.
 */
function listedArticles(articles: readonly Article[]): [string, string][] {
  return articles.filter((article) => !article.draft && article.published !== null)
    .sort((a, b) => (a.published! < b.published! ? 1 : a.published! > b.published! ? -1 : a.title.localeCompare(b.title)))
    .map((article) => [`https://providers.dev/articles/${article.slug}/`, article.updated ?? article.published!]);
}
const xmllint = (() => { try { execFileSync("xmllint", ["--version"], { stdio: "ignore" }); return true; } catch { return false; } })();

/**
 * Checks a publication's sitemaps against its own meta and the records of its articles: every page once, nothing
 * else. No url has a lastmod, a priority or a changefreq, but in the published articles' own sitemap, the last the
 * index names and there only where an article is published, where each url has the day its article last changed.
 */
function checkSitemaps(files: Map<string, string>, meta: Meta, models: number, runs = 0, articles: readonly Article[] = []): string[] {
  const names = sitemapNames(files.get("sitemap.xml")!);
  expect(new Set(names)).toEqual(new Set([...files.keys()].filter((name) => name !== "sitemap.xml")));
  for (const name of names) expect(SITEMAP_PATH.test(`/${name}`)).toBe(true);
  // The published articles, by their records: their sitemap is there exactly when there is one, and named last.
  const dated = listedArticles(articles);
  expect(names.includes(ARTICLES_SITEMAP)).toBe(dated.length > 0);
  const written = names.includes(ARTICLES_SITEMAP) ? datedLocs(files.get(ARTICLES_SITEMAP)!) : [];
  if (dated.length > 0) expect(names.at(-1)).toBe(ARTICLES_SITEMAP);
  expect(written).toEqual(dated);
  const plain = names.filter((name) => name !== ARTICLES_SITEMAP);
  const all = [...plain.flatMap((name) => locs(files.get(name)!)), ...written.map(([loc]) => loc)];
  const count = (name: string) => locs(files.get(name)!).length;
  // The working-day benchmark's pages are in a sitemap only once it is listed (WORKDAY_LISTED).
  const fixed = listedFixedPages().length;
  expect(FIXED_PAGES.length - fixed).toBe(WORKDAY_LISTED ? 0 : 3);
  expect(count("sitemap-pages.xml")).toBe(fixed);
  expect(count("sitemap-providers.xml")).toBe(meta.counts.providers);
  expect(count("sitemap-models.xml")).toBe(models);
  const entryFiles = names.filter((name) => name.startsWith("sitemap-entries-"));
  expect(entryFiles.map((name) => count(name)).every((n) => n <= SITEMAP_ENTRIES)).toBe(true);
  expect(entryFiles.reduce((sum, name) => sum + count(name), 0)).toBe(meta.counts.entries);
  // The runs of the working-day benchmark have a sitemap of their own, and only where there is a run.
  const listedRuns = WORKDAY_LISTED ? runs : 0;
  expect(files.has(BENCHMARKS_SITEMAP) ? count(BENCHMARKS_SITEMAP) : 0).toBe(listedRuns);
  expect(all.length).toBe(fixed + listedRuns + meta.counts.providers + models + meta.counts.entries + dated.length);
  expect(new Set(all).size).toBe(all.length);
  expect(all.every((loc) => loc.startsWith("https://providers.dev/"))).toBe(true);
  expect(all.some((loc) => loc.includes("?"))).toBe(false);
  for (const [name, text] of files) {
    if (name === ARTICLES_SITEMAP) expect(text).not.toMatch(/priority|changefreq/);
    else expect(text).not.toMatch(/lastmod|priority|changefreq/);
  }
  return all;
}

/** The sitemaps a build wrote at the root of its folder. */
const read = (dir: string) => new Map(readdirSync(dir).filter((name) => SITEMAP_PATH.test(`/${name}`)).map((name) => [name, readFileSync(join(dir, name), "utf8")]));
/** Every address the sitemaps name that has no page file or no markdown file in the build. */
const unbuilt = (dir: string, addresses: readonly string[]): string[] => addresses.flatMap((loc) => {
  const { page, twin } = pageFiles(loc.slice("https://providers.dev".length));
  return [page, twin].filter((file) => !existsSync(join(dir, file.file))).map((file) => file.address);
});

describe("sitemaps", () => {
  let site: string;
  beforeAll(async () => {
    site = tempDataDir();
    await buildSite(join(dataDir, "published"), site, { shell, now });
  }, 120_000);

  it("list every page of the publication once, at the canonical address the page itself states, each built with its twin", async () => {
    const files = read(site);
    expect(files).toEqual(sitemapFiles(deps.index as Index));
    expect(unbuilt(site, [...files.values()].flatMap((text) => (text.includes("<urlset") ? locs(text) : [])))).toEqual([]);
    const models = data.models.size;
    // No article: no articles' sitemap.
    expect(compiledArticles(site)).toEqual([]);
    const all = checkSitemaps(files, deps.meta, models, 0, compiledArticles(site));
    // Every address answers 200 with itself as canonical, and is indexed.
    for (const loc of all) {
      const path = loc.slice("https://providers.dev".length);
      expect([path, await head(path)]).toEqual([path, { status: 200, canonical: loc, robots: null }]);
    }
  }, 120_000);

  it.skipIf(!xmllint)("are well-formed XML (xmllint)", () => {
    for (const name of read(site).keys()) execFileSync("xmllint", ["--noout", join(site, name)]);
  });

  it("escape what XML needs escaped and split the entries at the most a file holds", () => {
    const index = { ...(deps.index as Index), entries: Array.from({ length: SITEMAP_ENTRIES + 1 }, (_, i) => ({ ...deps.index.entries[0]!, ref: `p/m&${i}<'x'>` })) };
    const files = sitemapFiles(index as Index);
    expect([...files.keys()].filter((name) => name.startsWith("sitemap-entries-"))).toEqual(["sitemap-entries-1.xml", "sitemap-entries-2.xml"]);
    expect(locs(files.get("sitemap-entries-2.xml")!)).toEqual([`https://providers.dev/entries/p/m%26${SITEMAP_ENTRIES}%3C'x'%3E`]);
    expect(files.get("sitemap-entries-2.xml")).toContain("%3C&apos;x&apos;%3E");
  });

  it("are served at the root of providers.dev from the current publication, and not on the product sites", async () => {
    const destination = site;
    mkdirSync(join(destination, "provimux"), { recursive: true });
    writeFileSync(join(destination, "provimux", "sitemap.xml"), "provimux's own");
    const assets: AssetBinding = { async fetch(request) {
      const path = new URL(typeof request === "string" ? request : request.url).pathname;
      const file = join(destination, path.endsWith("/") ? `${path}index.html` : path);
      return existsSync(file) ? new Response(readFileSync(file)) : new Response(null, { status: 404 });
    } };
    const get = (url: string, method = "GET") => worker.fetch(new Request(url, { method }), { ASSETS: assets });
    for (const name of read(site).keys()) {
      const response = await get(`https://providers.dev/${name}`);
      expect([name, response.status, response.headers.get("Content-Type"), response.headers.get("Cache-Control")]).toEqual([name, 200, "application/xml; charset=utf-8", PUBLICATION_CACHE]);
      expect(await response.text()).toBe(readFileSync(join(site, name), "utf8"));
      const headOnly = await get(`https://providers.dev/${name}`, "HEAD");
      expect([headOnly.status, await headOnly.text()]).toEqual([200, ""]);
    }
    for (const path of ["/sitemap-nothing.xml", "/sitemap-entries-99.xml"]) expect([path, (await get(`https://providers.dev${path}`)).status]).toEqual([path, 404]);
    expect((await get("https://providers.dev/sitemap.xml", "POST")).status).toBe(405);
    expect(await (await get("https://provimux.providers.dev/sitemap.xml")).text()).toBe("provimux's own");
  });

  // The publication `npm run build` made: the real counts.
  const built = join(ROOT, "dist");
  it.skipIf(!existsSync(join(built, "sitemap.xml")))("list every page of the publication in dist/, each built with its twin, as many as meta counts", () => {
    const meta = readBuildMeta(join(ROOT, "data", "published"));
    expect(meta.counts.models).toBeGreaterThan(0);
    const files = read(built);
    // The articles as the build compiled them; and no draft in any sitemap, in dist/ or kept outside it (DRAFTS_KEPT).
    const compiled = compiledArticles(built);
    const all = checkSitemaps(files, meta, meta.counts.models, runPagesOfBuild(built).length, compiled);
    const drafts = [...compiled, ...articleRecords(join(ROOT, DRAFTS_KEPT))].filter((article) => article.draft || article.published === null);
    for (const draft of drafts) expect([draft.slug, all.includes(`https://providers.dev/articles/${draft.slug}/`)]).toEqual([draft.slug, false]);
    expect(unbuilt(built, all)).toEqual([]);
    if (xmllint) for (const name of files.keys()) execFileSync("xmllint", ["--noout", join(built, name)]);
  });
});

// A publication with articles, compiled as the template build compiles them and placed as a build made with drafts
// holds them: three published (one changed after its publication) and two drafts; and one with the drafts alone.
describe("sitemaps with articles", () => {
  const article = (slug: string, title: string, more: Partial<ArticleSource>): Article => finishArticle({ slug, title, description: `What ${title} is about.`, lead: title, html: "<p>The text.</p>", ...more });
  // Published first and changed last: by its day of publication it is listed after the others, by its day of change it would not be.
  const CHANGED = article("changed-after", "Changed after", { published: "2026-11-02", updated: "2026-11-10", changes: [{ date: "2026-11-10", text: "A total corrected." }] });
  const LATER = article("published-later", "Published later", { published: "2026-11-05" });
  // Published the same day as LATER: the title decides.
  const SAME_DAY = article("same-day", "A title first", { published: "2026-11-05" });
  const NO_DAY = article("no-day", "A draft with no day", { draft: true, published: null });
  const WITH_DAY = article("with-day", "A draft with a day", { draft: true, published: "2026-11-03" });
  const ARTICLES = [CHANGED, LATER, SAME_DAY, NO_DAY, WITH_DAY];
  let site: string;
  let draftsOnly: string;
  let models: number;

  /** A site of the test's publication with these compiled articles, built as `npm run build` builds it. */
  async function withArticles(articles: readonly Article[]): Promise<string> {
    const dir = tempDataDir();
    mkdirSync(join(dir, ARTICLES_COMPILED), { recursive: true });
    for (const one of articles) writeFileSync(join(dir, ARTICLES_COMPILED, `${one.slug}.json`), JSON.stringify(one));
    await buildSite(join(dataDir, "published"), dir, { shell, now });
    return dir;
  }
  beforeAll(async () => {
    site = await withArticles(ARTICLES);
    draftsOnly = await withArticles([NO_DAY, WITH_DAY]);
    models = data.models.size;
  }, 240_000);

  it("list the published articles last, in a sitemap of their own, the newest first, each with the day its text last changed, and no draft", async () => {
    const files = read(site);
    // The records, written out: the newest publication first, a tie by title, the day of a change over that of publication.
    expect(datedLocs(files.get(ARTICLES_SITEMAP)!)).toEqual([
      ["https://providers.dev/articles/same-day/", "2026-11-05"],
      ["https://providers.dev/articles/published-later/", "2026-11-05"],
      ["https://providers.dev/articles/changed-after/", "2026-11-10"],
    ]);
    const all = checkSitemaps(files, deps.meta, models, 0, compiledArticles(site));
    expect(all.slice(-3)).toEqual(["https://providers.dev/articles/same-day/", "https://providers.dev/articles/published-later/", "https://providers.dev/articles/changed-after/"]);
    expect(unbuilt(site, all)).toEqual([]);
    // A published article answers 200 with itself as canonical and is indexed; a draft is built, not indexed, and in no sitemap.
    const withArticleDeps: PageDeps = { ...pageDeps(), articles: async () => ARTICLES };
    for (const one of ARTICLES) {
      const path = `/articles/${one.slug}/`;
      const response = await builtPage(path, withArticleDeps);
      const html = await response.text();
      const canonical = /<link rel="canonical" href="([^"]*)">/.exec(html)?.[1] ?? null;
      const robots = /<meta name="robots" content="([^"]*)">/.exec(html)?.[1] ?? null;
      expect([path, response.status, canonical, robots, all.includes(`https://providers.dev${path}`)]).toEqual([path, 200, `https://providers.dev${path}`, one.draft ? "noindex" : null, !one.draft]);
      expect([path, existsSync(join(site, pageFiles(path).page.file)), existsSync(join(site, pageFiles(path).twin.file))]).toEqual([path, true, true]);
    }
    if (xmllint) for (const name of files.keys()) execFileSync("xmllint", ["--noout", join(site, name)]);
  });

  it("have no articles' sitemap where every article is a draft, and the others as without an article", () => {
    const files = read(draftsOnly);
    expect(files.has(ARTICLES_SITEMAP)).toBe(false);
    checkSitemaps(files, deps.meta, models, 0, compiledArticles(draftsOnly));
    expect(files).toEqual(sitemapFiles(deps.index as Index));
  });

  it("refuse an article's day, place or presence that its record does not give, and a lastmod, a priority or a changefreq anywhere else", () => {
    const files = read(site);
    const records = compiledArticles(site);
    /** What checking the sitemaps gives once `change` is made to a copy of them: "passes", or the kind of error. */
    const checked = (change: (copy: Map<string, string>) => void, articles: readonly Article[] = records, from: Map<string, string> = files): string => {
      const copy = new Map(from);
      change(copy);
      try { checkSitemaps(copy, deps.meta, models, 0, articles); } catch (error) { return (error as Error).name; }
      return "passes";
    };
    /** Replaces the first `before` of a file with `after`, which must be there. */
    const edit = (name: string, before: string, after: string) => (copy: Map<string, string>): void => {
      expect([name, copy.get(name)?.includes(before)]).toEqual([name, true]);
      copy.set(name, copy.get(name)!.replace(before, after));
    };
    const line = (slug: string, day: string): string => `<url><loc>https://providers.dev/articles/${slug}/</loc><lastmod>${day}</lastmod></url>\n`;
    const indexLine = `<sitemap><loc>https://providers.dev/${ARTICLES_SITEMAP}</loc></sitemap>\n`;
    expect(checked(() => {})).toBe("passes");
    const cases: [string, (copy: Map<string, string>) => void][] = [
      ["a lastmod left out", edit(ARTICLES_SITEMAP, "<lastmod>2026-11-10</lastmod>", "")],
      ["the day of publication where the text changed later", edit(ARTICLES_SITEMAP, "<lastmod>2026-11-10</lastmod>", "<lastmod>2026-11-02</lastmod>")],
      ["a lastmod that is not a day", edit(ARTICLES_SITEMAP, "<lastmod>2026-11-10</lastmod>", "<lastmod>2026-11-10T00:00:00Z</lastmod>")],
      ["two articles in the wrong order", edit(ARTICLES_SITEMAP, `${line("same-day", "2026-11-05")}${line("published-later", "2026-11-05")}`, `${line("published-later", "2026-11-05")}${line("same-day", "2026-11-05")}`)],
      ["a published article left out", edit(ARTICLES_SITEMAP, line("changed-after", "2026-11-10"), "")],
      ["a draft listed", edit(ARTICLES_SITEMAP, "</urlset>", `${line("with-day", "2026-11-03")}</urlset>`)],
      ["an article listed twice", edit(ARTICLES_SITEMAP, "</urlset>", `${line("changed-after", "2026-11-10")}</urlset>`)],
      ["an article at another address", edit(ARTICLES_SITEMAP, "/articles/published-later/", "/articles/published-later")],
      ["an article also in the sitemap of the pages", edit("sitemap-pages.xml", "</urlset>", "<url><loc>https://providers.dev/articles/same-day/</loc></url>\n</urlset>")],
      ["a priority on an article", edit(ARTICLES_SITEMAP, "</lastmod></url>", "</lastmod><priority>0.5</priority></url>")],
      ["a changefreq on an article", edit(ARTICLES_SITEMAP, "</lastmod></url>", "</lastmod><changefreq>weekly</changefreq></url>")],
      ["a lastmod in the sitemap of the pages", edit("sitemap-pages.xml", "</loc></url>", "</loc><lastmod>2026-11-10</lastmod></url>")],
      ["a lastmod on a provider", edit("sitemap-providers.xml", "</loc></url>", "</loc><lastmod>2026-11-10</lastmod></url>")],
      ["a changefreq on an entry", edit("sitemap-entries-1.xml", "</loc></url>", "</loc><changefreq>daily</changefreq></url>")],
      ["the articles' sitemap not named last", (copy) => { edit("sitemap.xml", indexLine, "")(copy); edit("sitemap.xml", '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n', `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${indexLine}`)(copy); }],
      ["the articles' sitemap gone", (copy) => { edit("sitemap.xml", indexLine, "")(copy); copy.delete(ARTICLES_SITEMAP); }],
    ];
    for (const [what, change] of cases) expect([what, checked(change)]).toEqual([what, "AssertionError"]);
    // Where every article is a draft, an articles' sitemap is one too many, even with every url right.
    const drafts = compiledArticles(draftsOnly);
    expect(checked(() => {}, drafts, read(draftsOnly))).toBe("passes");
    expect(checked((copy) => { copy.set(ARTICLES_SITEMAP, files.get(ARTICLES_SITEMAP)!); edit("sitemap.xml", "</sitemapindex>", `${indexLine}</sitemapindex>`)(copy); }, drafts, read(draftsOnly))).toBe("AssertionError");
  });
});

describe("robots.txt", () => {
  const hosts = [["providers.dev", "public/robots.txt"], ["provimux.providers.dev", "public/provimux/robots.txt"], ["pi-cache-keeper.providers.dev", "public/pi-cache-keeper/robots.txt"], ["teamvssolo.providers.dev", "public/teamvssolo/robots.txt"]] as const;

  it("allows every crawler everything, says the owner's content signals and names the host's sitemap, on every host", () => {
    for (const [host, file] of hosts) {
      const rules = readFileSync(join(ROOT, file), "utf8").split("\n").map((line) => line.replace(/#.*/, "").trim()).filter(Boolean);
      // One group for every user agent, none for a crawler apart, and no Disallow: nothing is kept from any crawler.
      expect([host, rules]).toEqual([host, ["User-agent: *", "Content-Signal: search=yes, ai-input=yes, ai-train=yes", "Allow: /", `Sitemap: https://${host}/sitemap.xml`]]);
    }
  });

  // The build: each host's robots.txt is served on that host, and the sitemap it names answers there.
  const built = join(ROOT, "dist");
  it.skipIf(!existsSync(join(built, "sitemap.xml")))("is served on each host from the build, and the sitemap it names answers", async () => {
    const assets: AssetBinding = { async fetch(request) {
      const path = new URL(typeof request === "string" ? request : request.url).pathname;
      const file = join(built, path.endsWith("/") ? `${path}index.html` : path);
      return existsSync(file) ? new Response(readFileSync(file)) : new Response(null, { status: 404 });
    } };
    const { data, directory } = openBundle(packBundle(join(ROOT, "data", "published")));
    const worker = siteWorker(() => data, directory);
    for (const [host, file] of hosts) {
      const robots = await worker.fetch(new Request(`https://${host}/robots.txt`), { ASSETS: assets });
      const text = await robots.text();
      expect([host, robots.status, text]).toEqual([host, 200, readFileSync(join(ROOT, file), "utf8")]);
      const sitemap = /^Sitemap: (\S+)$/m.exec(text)![1]!;
      const answer = await worker.fetch(new Request(sitemap), { ASSETS: assets });
      expect([sitemap, answer.status]).toEqual([sitemap, 200]);
      expect(await answer.text()).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>\n<(urlset|sitemapindex) xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
    }
  });
});
