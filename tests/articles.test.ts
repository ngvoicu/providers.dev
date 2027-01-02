// The articles (src/core/articles.ts): an article's text finished and checked; the section's page and an article's,
// in the site's shell; a draft, never in the build that is deployed, and what a build made with drafts keeps it out of;
// the feed, the sitemap, llms.txt and the headers; how the files are served; and, on the build in dist/, every article
// page against its markdown.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { articleRecords, DRAFTS_ENV, DRAFTS_KEPT, draftsIn, placeArticles } from "../scripts/lib/article-drafts.ts";
import { compiledArticles, headersFile } from "../scripts/lib/build-pages.ts";
import { loadPageData } from "../scripts/lib/page-data.ts";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { ARTICLES_INTRO } from "../src/core/site.ts";
import { ARTICLES, ARTICLES_COMPILED, ARTICLES_FEED, articleCover, articleHref, atomFeed, finishArticle, publishedArticles, type Article, type ArticleSource } from "../src/core/articles.ts";
import { ARTICLES_SITEMAP, FIXED_PAGES, sitemapFiles } from "../src/core/crawl.ts";
import type { Index } from "../src/core/entries.ts";
import { renderPage } from "../src/core/pages.ts";
import type { Meta } from "../src/core/schema.ts";
import { FILES_FIRST, pageRoute, workerFirst } from "../src/core/served-pages.ts";
import { pageFiles } from "../src/core/site-files.ts";
import { OWNER } from "../src/core/structured-data.ts";
import { edge } from "./edge.ts";
import { buildSite, fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";
import { bare, htmlText, markdownText } from "./page-text.ts";
import { readBuildMeta, readIndex } from "../scripts/lib/publication.ts";

/** An evidence link as src/components/articles/Ev.astro writes it. */
const ev = (text: string, href: string, more = ""): string => `<a class="ev" href="${href}" data-ev="measured"${more}>${text}</a>`;
const named = ' data-source="The run of 1 December" data-date="2026-12-01"';
const RUN = "https://example.com/run";

const source = (more: Partial<ArticleSource> = {}): ArticleSource => ({
  slug: "how-long-a-cache-lasts",
  title: "How long a cache lasts",
  description: "What one cache did over a day, measured.",
  lead: "A cache was written once and read for a day.",
  published: "2026-12-07",
  html: `<p>It cost ${ev("$7.39", RUN, named)}, not ${ev("$12.74", RUN)}.</p><h2>The day</h2><p>See <a href="#day">Figure 1</a>.</p><figure class="art-figure" id="day" data-number="figure"><figcaption><b data-n></b> The day.</figcaption></figure><figure class="art-figure" data-number="figure"><figcaption><b data-n></b> The prices.</figcaption></figure><h3>A detail &amp; more</h3>`,
  ...more,
});

describe("an article's text, finished", () => {
  const article = finishArticle(source());

  it("gives every heading an id, and makes the contents of the second-level ones and the evidence", () => {
    expect(article.body_html).toContain('<h2 id="the-day">The day</h2>');
    expect(article.body_html).toContain('<h3 id="a-detail-more">A detail &amp; more</h3>');
    expect(article.toc).toEqual([{ id: "the-day", label: "The day" }, { id: "evidence", label: "The evidence" }]);
    expect(finishArticle(source({ html: '<h2 id="own" class="x">Named</h2>' })).body_html).toBe('<h2 id="own" class="x">Named</h2>');
  });

  it("numbers the figures in order and preserves explicit ids", () => {
    expect(article.body_html).toContain('<figure class="art-figure" id="day"><figcaption><b>Figure 1.</b> The day.</figcaption>');
    expect(article.body_html).toContain('<figure id="figure-2" class="art-figure"><figcaption><b>Figure 2.</b> The prices.</figcaption>');
    expect(article.body_html).not.toMatch(/data-n|data-number/);
  });

  it("lists each place its evidence links lead to once, with its kind, the day it was read and the numbers that rest on it", () => {
    expect(article.sources).toBe(1);
    expect(article.body_html).toContain(`<a class="ev ev-measured" href="${RUN}" title="Measured: The run of 1 December, read 2026-12-01">$7.39</a>`);
    expect(article.body_html).toContain(`<a class="ev ev-measured" href="${RUN}" title="Measured: The run of 1 December, read 2026-12-01">$12.74</a>`);
    expect(article.body_html).not.toMatch(/data-source|data-date|data-place|data-backs/);
    const list = article.body_html.slice(article.body_html.indexOf('<section class="art-evidence">'));
    expect(list).toContain('<h2 id="evidence">The evidence</h2>');
    expect(list).toContain("Each chart links to its source.");
    expect(list).toContain(`<a href="${RUN}">The run of 1 December</a>`);
    expect(list).toContain('<span class="badge measured">Measured</span>');
    expect(list).toContain('<td data-label="Read" class="date">2026-12-01</td>');
    expect(list).toContain('<td data-label="What it backs" class="span-row">$7.39, $12.74</td>');
    // An article with no evidence link has no such list.
    const plain = finishArticle(source({ html: "<p>Nothing to check.</p>" }));
    expect([plain.sources, plain.toc, plain.body_html]).toEqual([0, [], "<p>Nothing to check.</p>"]);
  });

  it("lets a figure cite its whole dataset once and explain that in the evidence list", () => {
    const figure = finishArticle(source({
      evidenceIntro: "The chart links to its source for coffee & lunch.",
      html: `<figure><figcaption>${ev("Running costs", RUN, named + ' data-backs="Coffee and lunch totals"')}</figcaption></figure>`,
    }));
    expect(figure.sources).toBe(1);
    expect(figure.body_html).toContain("<p>The chart links to its source for coffee &amp; lunch.</p>");
    expect(figure.body_html).toContain('<td data-label="What it backs" class="span-row">Coffee and lunch totals</td>');
  });

  it("counts its words and says how long it reads", () => {
    expect(article.words).toBeGreaterThan(10);
    expect(article.minutes).toBe(1);
    expect(finishArticle(source({ html: `<p>${"word ".repeat(2300)}</p>` })).minutes).toBe(10);
  });

  it("refuses a number without its proof named, and what a writer cannot have meant", () => {
    const refused = (html: string, more: Partial<ArticleSource> = {}): string => {
      try { finishArticle(source({ html, ...more })); } catch (error) { return (error as Error).message; }
      return "accepted";
    };
    expect(refused(`<p>${ev("$1", RUN)}</p>`)).toBe(`Article how-long-a-cache-lasts: no evidence link to ${RUN} says what the place is (source="…").`);
    expect(refused(`<p>${ev("$1", RUN, ' data-source="The run"')}</p>`)).toContain("says the day it was read");
    expect(refused(`<p>${ev("$1", RUN, named)}<a class="ev" href="${RUN}" data-ev="documented">$2</a></p>`)).toContain("are of two kinds, measured and documented");
    expect(refused('<p><a class="ev" href="/x" data-ev="guessed">$1</a></p>')).toContain("has no kind");
    expect(refused('<figure data-number="figure"></figure>')).toContain("needs one caption");
    expect(refused('<h2 id="dup">Chart</h2><figure id="dup" data-number="figure"></figure>')).toContain('the id "dup" is used twice');
    expect(refused("<h2>Twice</h2><h2>Twice</h2>")).toContain('two headings have the id "twice"');
    expect(refused("<p>x</p>", { published: null })).toContain("A published article states the day it was published");
    expect(refused("<p>x</p>", { updated: "2026-12-01" })).toContain("updated is a day on or after published");
    expect(refused("<p>x</p>", { slug: "Not A Slug" })).toContain("lower-case words joined by hyphens");
    // A draft needs no day.
    expect(finishArticle(source({ draft: true, published: null })).draft).toBe(true);
  });

  it("orders the published ones the newest first and leaves drafts out", () => {
    const list = [
      finishArticle(source({ slug: "older", title: "Older", published: "2026-12-01" })),
      finishArticle(source({ slug: "draft", title: "Draft", draft: true })),
      finishArticle(source({ slug: "newer", title: "Newer", published: "2026-12-09" })),
      finishArticle(source({ slug: "b-same-day", title: "B", published: "2026-12-01" })),
    ];
    expect(publishedArticles(list).map((one) => one.slug)).toEqual(["newer", "b-same-day", "older"]);
  });

  it("starts the feed entry with the article lead once and escapes it as text", () => {
    const article = finishArticle(source({ lead: "Coffee & lunch <today>", html: "<p>Body.</p>" }));
    const feed = atomFeed([article], "https://providers.dev");
    expect(feed).toContain('xml:base="https://providers.dev/articles/how-long-a-cache-lasts/">&lt;p&gt;Coffee &amp;amp; lunch &amp;lt;today&amp;gt;&lt;/p&gt;&lt;p&gt;Body.&lt;/p&gt;</content>');
    expect(feed.match(/Coffee/g)).toHaveLength(1);
  });

  it("feeds a single picture and keeps both rows of labels when the page has two themes", () => {
    const html = '<figure><p>What you see</p><img class="art-light" src="/light.webp" alt="Work"><img class="art-dark" src="/dark.webp" alt="Work"><p>What happens underneath</p></figure>';
    const feed = atomFeed([finishArticle(source({ html }))], "https://providers.dev");
    expect(feed).toContain("https://providers.dev/light.webp");
    expect(feed).not.toContain("dark.webp");
    expect(feed).toContain("What you see");
    expect(feed).toContain("What happens underneath");
  });
});

// ---- the section built into a site

const FIRST = finishArticle(source());
const SECOND = finishArticle(source({ slug: "a-working-day", cover: articleCover("a-working-day", "Coffee & lunch"), title: "A working day with a cache", description: "One day, its breaks and what each cost.", published: "2026-12-09", updated: "2026-12-11", changes: [{ date: "2026-12-11", text: "The lunch row gave the wrong total." }] }));
const DRAFT = finishArticle(source({ slug: "not-yet", title: "Not yet", description: "A draft nobody should find.", draft: true, published: null }));
const NOW = "2026-12-12T10:00:00.000Z";
const xmllint = (() => { try { execFileSync("xmllint", ["--version"], { stdio: "ignore" }); return true; } catch { return false; } })();

let published: string;
let index: Index;
let meta: Meta;

/** A site of the fixture with these compiled articles, built as `npm run build` builds it. */
async function siteWith(articles: readonly Article[]): Promise<string> {
  const site = tempDataDir();
  mkdirSync(join(site, ARTICLES_COMPILED), { recursive: true });
  for (const article of articles) writeFileSync(join(site, ARTICLES_COMPILED, `${article.slug}.json`), JSON.stringify(article));
  await buildSite(published, site, { now: () => new Date(NOW) });
  return site;
}
const read = (site: string, address: string): string => readFileSync(join(site, pageFiles(address).page.file), "utf8");
const twin = (site: string, address: string): string => readFileSync(join(site, pageFiles(address).twin.file), "utf8");
const ld = (html: string): Record<string, unknown>[] => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].flatMap((match) => (JSON.parse(match[1]!) as { "@graph": Record<string, unknown>[] })["@graph"]);

beforeAll(async () => {
  const dataDir = tempDataDir();
  await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
  writeAuthored(dataDir);
  expect(publish({ dataDir, rootDir: ROOT, now: () => new Date(NOW), v3: true }).errors).toEqual([]);
  published = join(dataDir, "published");
  index = readIndex(published);
  meta = readBuildMeta(published);
}, 120_000);

describe("the section with no article", () => {
  let site: string;
  beforeAll(async () => { site = await siteWith([]); }, 120_000);

  it("says so on its page, which is in the navigation, the sitemap and llms.txt, with an empty feed", () => {
    const html = read(site, ARTICLES);
    expect(html).toContain("<h1>Articles</h1>");
    expect(html).toContain("<p>No articles yet.</p>");
    expect(html).not.toContain("article-list");
    expect(html).toContain('<a href="/articles/" aria-current="page">Articles</a>');
    expect(html).toContain('<link rel="canonical" href="https://providers.dev/articles/">');
    expect(html).toContain('<link rel="alternate" type="application/atom+xml" title="providers.dev articles" href="https://providers.dev/articles/feed.xml">');
    expect(html).toContain('<meta property="og:type" content="website">');
    expect(ld(html).map((node) => node["@type"])).toEqual(["CollectionPage"]);
    expect(FIXED_PAGES).toContain(ARTICLES);
    expect(readFileSync(join(site, "sitemap-pages.xml"), "utf8")).toContain("<loc>https://providers.dev/articles/</loc>");
    expect(existsSync(join(site, ARTICLES_SITEMAP))).toBe(false);
    expect(readFileSync(join(site, "sitemap.xml"), "utf8")).not.toContain(ARTICLES_SITEMAP);
    const llms = readFileSync(join(site, "llms.txt"), "utf8");
    expect(llms).toContain("## Articles\n\n- [Articles](https://providers.dev/articles/index.html.md): ");
    expect(llms).toContain("- [Feed of the articles](https://providers.dev/articles/feed.xml): Atom, each article whole\n\n## Browse");
    const feed = readFileSync(join(site, "articles", "feed.xml"), "utf8");
    expect(feed).toBe(atomFeed([], "https://providers.dev"));
    expect(feed).not.toContain("<entry>");
    expect(feed).toContain("<updated>2026-12-02T00:00:00Z</updated>");
  });

  it("answers an article's address with the not-found page", async () => {
    const answer = await edge(site).fetch(new Request("https://providers.dev/articles/how-long-a-cache-lasts/"));
    expect(answer.status).toBe(404);
  });
});

// A build made with drafts (`npm run build:drafts`): for a writer's own screen, never deployed.
describe("the section with two articles and, in a build made with drafts, a draft", () => {
  let site: string;
  beforeAll(async () => { site = await siteWith([FIRST, DRAFT, SECOND]); }, 120_000);

  it("lists the published ones, the newest first, and never the draft", () => {
    const html = read(site, ARTICLES);
    expect(html).not.toContain("No articles yet");
    expect([...html.matchAll(/<h2><a href="([^"]*)">([^<]*)<\/a><\/h2>/g)].map((match) => [match[1], match[2]])).toEqual([["/articles/a-working-day/", "A working day with a cache"], ["/articles/how-long-a-cache-lasts/", "How long a cache lasts"]]);
    expect(html).toContain('<time datetime="2026-12-09">9 Dec 2026</time>');
    expect(html).not.toContain("not-yet");
    expect(twin(site, ARTICLES)).toContain("## [A working day with a cache](https://providers.dev/articles/a-working-day/)");
  });

  it("explains where to find sources on the page, in the feed and in llms.txt", () => {
    expect(ARTICLES_INTRO).toContain("Each chart names its source. Each article ends with a list of sources.");
    expect(read(site, ARTICLES)).toContain(ARTICLES_INTRO);
    expect(readFileSync(join(site, "articles", "feed.xml"), "utf8")).toContain(`<subtitle>${ARTICLES_INTRO}</subtitle>`);
    expect(readFileSync(join(site, "llms.txt"), "utf8")).toContain(ARTICLES_INTRO);
  });

  it("shows both themes on the list and uses the light picture for sharing, with the site image as a fallback", () => {
    const index = read(site, ARTICLES);
    const html = read(site, articleHref(SECOND.slug));
    const light = "/articles/a-working-day/hero-light.webp";
    expect(index).toContain(`<img class="art-light" src="${light}" alt="" width="1600" height="900"`);
    expect(index).toContain('<img class="art-dark" src="/articles/a-working-day/hero-dark.webp" alt=""');
    expect(index).toContain('<time datetime="2026-12-09">9 Dec 2026</time> · 1 min read');
    expect(html.match(/property="og:image"/g)).toHaveLength(1);
    expect(html).toContain(`<meta property="og:image" content="https://providers.dev${light}">`);
    expect(html).toContain('<meta property="og:image:width" content="1600"><meta property="og:image:height" content="900"><meta property="og:image:alt" content="Coffee &amp; lunch">');
    expect(ld(html).find(node => node["@type"] === "Article")?.image).toBe(`https://providers.dev${light}`);
    for (const page of [index, read(site, articleHref(FIRST.slug))]) {
      expect(page).toContain('<meta property="og:image" content="https://providers.dev/og.png">');
    }
  });

  it("gives an article its head, its text, what changed and where to read on, and marks it up as an article by the owner with its two days", () => {
    const address = articleHref(SECOND.slug);
    const html = read(site, address);
    expect(html).toContain("<title>A working day with a cache · providers.dev</title>");
    expect(html).toContain('<link rel="canonical" href="https://providers.dev/articles/a-working-day/">');
    expect(html).toContain('<meta property="og:type" content="article">');
    expect(html).toContain('<meta property="article:published_time" content="2026-12-09"><meta property="article:modified_time" content="2026-12-11">');
    expect(html).toContain('<link rel="alternate" type="text/markdown" href="https://providers.dev/articles/a-working-day/index.html.md">');
    expect(html).not.toContain('name="robots"');
    expect(html).toContain('<a href="/articles/" aria-current="page">Articles</a>');
    expect(html).toContain('By <a href="https://ngvoicu.dev/" rel="author">Gabriel Voicu</a> · <time datetime="2026-12-09">9 Dec 2026</time> · updated <time datetime="2026-12-11">11 Dec 2026</time> · 1 min read · <a href="#evidence">1 source</a>');
    // Its contents twice: beside the text on a wide screen; on a narrow one folded under the head, closed, with no script.
    expect(html).toContain('<aside class="hidden lg:block"><nav class="toc" aria-label="On this page"><p>On this page</p><a href="#the-day">The day</a><a href="#evidence">The evidence</a></nav></aside>');
    expect(html).toContain('</header><details class="toc-fold lg:hidden"><summary>On this page</summary><nav aria-label="On this page"><ul><li><a href="#the-day">The day</a></li><li><a href="#evidence">The evidence</a></li></ul></nav></details><div class="article-body">');
    expect(twin(site, address)).toContain("**On this page**\n\n- [The day](https://providers.dev/articles/a-working-day/#the-day)\n- [The evidence](https://providers.dev/articles/a-working-day/#evidence)\n");
    expect(html).toContain('<h2 id="changes">Changes since publication</h2><ul><li><time datetime="2026-12-11">11 Dec 2026</time> The lunch row gave the wrong total.</li></ul>');
    // Where to read on: the other published article, never the draft.
    const more = html.slice(html.indexOf('<div class="article-more">'));
    expect(more).toContain('<a href="/articles/how-long-a-cache-lasts/">How long a cache lasts</a>');
    expect(more).not.toContain("not-yet");
    const graph = ld(html);
    expect(graph.map((node) => node["@type"])).toEqual(["WebPage", "BreadcrumbList", "Article"]);
    const article = graph.find((node) => node["@type"] === "Article")!;
    expect(article).toMatchObject({ headline: "A working day with a cache", datePublished: "2026-12-09", dateModified: "2026-12-11", author: OWNER, publisher: { "@id": "https://providers.dev/#organization" }, mainEntityOfPage: { "@id": "https://providers.dev/articles/a-working-day/" }, wordCount: SECOND.words });
    expect((article.author as { name: string }).name).toBe("Gabriel Voicu");
    // An article never changed says the day it was published as the day it was modified.
    expect(ld(read(site, articleHref(FIRST.slug))).find((node) => node["@type"] === "Article")).toMatchObject({ datePublished: "2026-12-07", dateModified: "2026-12-07" });
    expect(read(site, articleHref(FIRST.slug))).not.toContain("Changes since publication");
  });

  it("has the draft at its address and nowhere else: not indexed, no structured data, in no list", () => {
    const html = read(site, articleHref(DRAFT.slug));
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).toContain('<p class="article-draft"><strong>Draft.</strong> In a local build only: not deployed, not listed, not in the feed.</p>');
    expect(html).toContain("Not published");
    expect(ld(html)).toEqual([]);
    expect(html).not.toContain("article:published_time");
    for (const file of ["sitemap.xml", "sitemap-pages.xml", ARTICLES_SITEMAP, "llms.txt", "articles/feed.xml", "articles/index.html", "articles/index.html.md", "articles/a-working-day/index.html"]) {
      expect([file, readFileSync(join(site, file), "utf8").includes("not-yet")]).toEqual([file, false]);
    }
    expect(readFileSync(join(site, "_headers"), "utf8")).toContain("/articles/not-yet/*\n  X-Robots-Tag: noindex\n");
  });

  it("writes each page's markdown beside it, saying what the page says", () => {
    for (const address of [ARTICLES, ...[FIRST, SECOND, DRAFT].map((article) => articleHref(article.slug))]) {
      const page = htmlText(read(site, address));
      const markdown = markdownText(twin(site, address));
      expect([address, page.text === markdown.text, JSON.stringify(page.tables) === JSON.stringify(markdown.tables)]).toEqual([address, true, true]);
    }
  });

  it("lists the published ones in a sitemap of their own, each with the day its text last changed, and in llms.txt", () => {
    expect(readFileSync(join(site, "sitemap.xml"), "utf8")).toContain(`<loc>https://providers.dev/${ARTICLES_SITEMAP}</loc>`);
    expect(readFileSync(join(site, ARTICLES_SITEMAP), "utf8")).toBe('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n<url><loc>https://providers.dev/articles/a-working-day/</loc><lastmod>2026-12-11</lastmod></url>\n<url><loc>https://providers.dev/articles/how-long-a-cache-lasts/</loc><lastmod>2026-12-07</lastmod></url>\n</urlset>\n');
    // The other sitemaps are as they are without articles: no page of the catalog has a date.
    const without = sitemapFiles(index);
    const withArticles = sitemapFiles(index, "https://providers.dev", new Set(), [FIRST, DRAFT, SECOND]);
    for (const [name, text] of without) if (name !== "sitemap.xml") expect([name, withArticles.get(name) === text]).toEqual([name, true]);
    expect([...withArticles.keys()].filter((name) => !without.has(name))).toEqual([ARTICLES_SITEMAP]);
    const llms = readFileSync(join(site, "llms.txt"), "utf8");
    expect(llms).toContain("- [A working day with a cache](https://providers.dev/articles/a-working-day/index.html.md): One day, its breaks and what each cost.\n- [How long a cache lasts](https://providers.dev/articles/how-long-a-cache-lasts/index.html.md): What one cache did over a day, measured.\n- [Feed of the articles]");
  });

  it("feeds the published ones whole, the newest first, every address in full", () => {
    const feed = readFileSync(join(site, "articles", "feed.xml"), "utf8");
    expect(feed).toBe(atomFeed([FIRST, DRAFT, SECOND], "https://providers.dev"));
    expect([...feed.matchAll(/<entry>\n {4}<title>([^<]*)<\/title>\n {4}<id>([^<]*)<\/id>/g)].map((match) => [match[1], match[2]])).toEqual([["A working day with a cache", "https://providers.dev/articles/a-working-day/"], ["How long a cache lasts", "https://providers.dev/articles/how-long-a-cache-lasts/"]]);
    // The feed's date is the newest change among its articles, never the build's clock.
    expect(feed).toContain("  <updated>2026-12-11T00:00:00Z</updated>\n  <author>\n    <name>Gabriel Voicu</name>");
    expect(feed).toContain("<published>2026-12-09T00:00:00Z</published>\n    <updated>2026-12-11T00:00:00Z</updated>");
    expect(feed).toContain("<published>2026-12-07T00:00:00Z</published>\n    <updated>2026-12-07T00:00:00Z</updated>");
    expect(feed).toContain("&lt;a href=&quot;https://providers.dev/articles/a-working-day/#day&quot;&gt;Figure 1&lt;/a&gt;");
    expect(feed).not.toContain("href=&quot;#");
    if (xmllint) execFileSync("xmllint", ["--noout", join(site, "articles", "feed.xml")]);
  });

  it("is served as files without the Worker, a twin naming its page, the feed as a feed, a draft not to be indexed", async () => {
    expect(FILES_FIRST).toContain("/articles/*");
    for (const path of [ARTICLES, "/articles/a-working-day/", "/articles/a-working-day/index.html.md", ARTICLES_FEED, "/articles/a-working-day/day.webp"]) expect([path, workerFirst(path)]).toEqual([path, false]);
    expect(pageRoute("/articles", new URLSearchParams("x=1"), null)).toEqual({ redirect: "/articles/", keepQuery: true, negotiated: true });
    const served = edge(site);
    const ask = (path: string): Promise<Response> => served.fetch(new Request(`https://providers.dev${path}`));
    const page = await ask("/articles/a-working-day/");
    expect([page.status, page.headers.get("Content-Type"), page.headers.get("Cache-Control"), page.headers.get("Content-Signal")]).toEqual([200, "text/html; charset=utf-8", "public, max-age=300, stale-while-revalidate=3600", "search=yes, ai-input=yes, ai-train=yes"]);
    const markdown = await ask("/articles/a-working-day/index.html.md");
    expect([markdown.status, markdown.headers.get("Link")]).toEqual([200, '<https://providers.dev/articles/a-working-day/>; rel="canonical"']);
    expect((await ask("/articles/index.html.md")).headers.get("Link")).toBe('<https://providers.dev/articles/>; rel="canonical"');
    const feed = await ask(ARTICLES_FEED);
    expect([feed.status, feed.headers.get("Content-Type")]).toEqual([200, "application/atom+xml; charset=utf-8"]);
    expect((await ask("/articles/not-yet/")).headers.get("X-Robots-Tag")).toBe("noindex");
    expect((await ask("/articles/not-yet/index.html.md")).headers.get("X-Robots-Tag")).toBe("noindex");
    expect((await ask("/articles/a-working-day/")).headers.get("X-Robots-Tag")).toBeNull();
    const moved = await ask("/articles?x=1");
    expect([moved.status, moved.headers.get("Location")]).toEqual([301, "https://providers.dev/articles/?x=1"]);
    expect((await ask("/articles/nothing-here/")).status).toBe(404);
    // The compiled records are the build's, never an address of the site.
    expect((await ask(`${ARTICLES_COMPILED}/a-working-day.json`)).status).toBe(404);
    const headers = readFileSync(join(site, "_headers"), "utf8");
    expect(headers).toBe(headersFile(meta, "https://providers.dev", ["not-yet"]));
    // Each twin rule says the twin's charset (RFC 7763), as the feed's rule does; a draft's rule sends no type.
    expect(headers).toContain('/articles/index.html.md\n  Link: <https://providers.dev/articles/>; rel="canonical"\n  Content-Type: text/markdown; charset=utf-8\n');
    expect(headers).toContain('/articles/:slug/index.html.md\n  Link: <https://providers.dev/articles/:slug/>; rel="canonical"\n  Content-Type: text/markdown; charset=utf-8\n/articles/not-yet/*\n  X-Robots-Tag: noindex\n/');
  });

  it("drops the page of an article that is gone when the site is built again, and leaves an article's pictures", async () => {
    const again = tempDataDir();
    const record = (slug: string): string => join(again, ARTICLES_COMPILED, `${slug}.json`);
    mkdirSync(join(again, ARTICLES_COMPILED), { recursive: true });
    writeFileSync(record(FIRST.slug), JSON.stringify(FIRST));
    mkdirSync(join(again, "articles", FIRST.slug), { recursive: true });
    writeFileSync(join(again, "articles", FIRST.slug, "day.webp"), "a picture");
    await buildSite(published, again, { now: () => new Date(NOW) });
    expect(existsSync(join(again, "articles", FIRST.slug, "index.html"))).toBe(true);
    // The article gets another address: its record under the new name, the old one gone.
    rmSync(record(FIRST.slug));
    writeFileSync(record("renamed"), JSON.stringify({ ...FIRST, slug: "renamed" }));
    await buildSite(published, again, { now: () => new Date(NOW) });
    expect([existsSync(join(again, "articles", FIRST.slug, "index.html")), existsSync(join(again, "articles", FIRST.slug, "index.html.md")), existsSync(join(again, "articles", "renamed", "index.html"))]).toEqual([false, false, true]);
    expect(readFileSync(join(again, "articles", FIRST.slug, "day.webp"), "utf8")).toBe("a picture");
  }, 120_000);
});

// What Astro compiled of an article, as scripts/finalize-site.ts finds it: a folder with the record as its page.
describe("a draft and the build", () => {
  /** A template build's folder with these articles compiled, and a picture of each in its folder of the site. */
  function compiled(articles: readonly Article[]): { dist: string; kept: string } {
    const dist = tempDataDir();
    for (const article of articles) {
      mkdirSync(join(dist, ARTICLES_COMPILED, article.slug), { recursive: true });
      writeFileSync(join(dist, ARTICLES_COMPILED, article.slug, "index.html"), `<!DOCTYPE html>${JSON.stringify(article)}`);
      mkdirSync(join(dist, "articles", article.slug), { recursive: true });
      writeFileSync(join(dist, "articles", article.slug, "day.webp"), "a picture");
    }
    return { dist, kept: join(tempDataDir(), "kept") };
  }

  it("is never in the build that is deployed: no record, no page, no picture; its record is kept outside the build", async () => {
    const { dist, kept } = compiled([FIRST, DRAFT, SECOND]);
    expect(placeArticles({ dist, kept, drafts: false })).toEqual({ published: ["a-working-day", "how-long-a-cache-lasts"], drafts: ["not-yet"] });
    expect(compiledArticles(dist).map((article) => article.slug)).toEqual(["a-working-day", "how-long-a-cache-lasts"]);
    expect(draftsIn(dist)).toEqual([]);
    expect(articleRecords(kept)).toEqual([DRAFT]);
    expect([existsSync(join(dist, "articles", "not-yet")), existsSync(join(dist, "articles", "a-working-day", "day.webp"))]).toEqual([false, true]);
    // Built, the site has nothing of the draft: its address answers the not-found page, its picture and its markdown too.
    await buildSite(published, dist, { now: () => new Date(NOW) });
    const served = edge(dist);
    for (const path of ["/articles/not-yet/", "/articles/not-yet", "/articles/not-yet/index.html.md", "/articles/not-yet/day.webp"]) {
      expect([path, (await served.fetch(new Request(`https://providers.dev${path}`))).status]).toEqual([path, 404]);
    }
    expect((await served.fetch(new Request("https://providers.dev/articles/a-working-day/"))).status).toBe(200);
    const everything = ["sitemap.xml", "sitemap-pages.xml", ARTICLES_SITEMAP, "llms.txt", "_headers", "articles/feed.xml", "articles/index.html"].map((file) => readFileSync(join(dist, file), "utf8")).join("");
    expect(everything).not.toMatch(/not-yet|Not yet|nobody should find/);
  }, 120_000);

  it("is in a build made with drafts, which says so and is refused a deploy", () => {
    const { dist, kept } = compiled([FIRST, DRAFT]);
    expect(placeArticles({ dist, kept, drafts: true })).toEqual({ published: ["how-long-a-cache-lasts"], drafts: ["not-yet"] });
    expect(compiledArticles(dist).map((article) => article.slug)).toEqual(["how-long-a-cache-lasts", "not-yet"]);
    expect(draftsIn(dist)).toEqual(["not-yet"]);
    expect(articleRecords(kept)).toEqual([DRAFT]);
    expect(existsSync(join(dist, "articles", "not-yet", "day.webp"))).toBe(true);
    // `npm run build` puts no draft in; `npm run build:drafts` and `npm run dev` ask for them; `npm run deploy` checks first.
    const scripts = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
    expect(scripts.build).not.toContain(DRAFTS_ENV);
    expect(scripts["build:drafts"]).toBe(`${DRAFTS_ENV}=1 npm run build`);
    expect(scripts.dev!.startsWith("npm run build:drafts && ")).toBe(true);
    expect(scripts.deploy).toBe("node scripts/no-drafts.ts && wrangler deploy");
    // Publish and Check build with `npm run build`, and never set the variable.
    for (const workflow of ["publish.yml", "check.yml"]) {
      const text = readFileSync(join(ROOT, ".github", "workflows", workflow), "utf8");
      expect([workflow, text.includes("run: npm run build\n"), text.includes(DRAFTS_ENV), text.includes("build:drafts")]).toEqual([workflow, true, false, false]);
    }
  });

  it("forgets a draft that is gone, and refuses a record under another name and two articles of one title", () => {
    const { dist, kept } = compiled([DRAFT]);
    placeArticles({ dist, kept, drafts: false });
    expect(articleRecords(kept).length).toBe(1);
    const next = compiled([FIRST]);
    expect(placeArticles({ dist: next.dist, kept, drafts: false })).toEqual({ published: ["how-long-a-cache-lasts"], drafts: [] });
    expect(articleRecords(kept)).toEqual([]);
    const renamed = compiled([FIRST]);
    writeFileSync(join(renamed.dist, ARTICLES_COMPILED, FIRST.slug, "index.html"), JSON.stringify({ ...FIRST, slug: "another" }));
    expect(() => placeArticles({ ...renamed, drafts: false })).toThrow("The article how-long-a-cache-lasts says its slug is another.");
    const twins = compiled([FIRST, { ...DRAFT, title: FIRST.title }]);
    expect(() => placeArticles({ ...twins, drafts: false })).toThrow("have the same title");
  });
});

// The build `npm run build` made: the articles as Astro compiled them, components and all. Publish and Check make it
// without drafts; a writer's own may hold them.
describe("the articles of the build in dist/", () => {
  const built = join(ROOT, "dist");
  const ready = existsSync(join(built, "articles", "index.html")) && existsSync(join(built, "site-shell", "index.html")) && existsSync(join(ROOT, "data", "published", "v3", "index.json"));
  const articles = compiledArticles(built);
  /** The drafts as the build kept them, outside dist/. */
  const drafts = articleRecords(join(ROOT, DRAFTS_KEPT));
  const says = (address: string, html: string, markdown: string): [string, boolean, boolean] => {
    const page = htmlText(html);
    const twin = markdownText(markdown);
    return [address, page.text === twin.text, JSON.stringify(page.tables) === JSON.stringify(twin.tables)];
  };

  // Astro can drop the newline before an inline tag. Check its rendered text, including drafts, as soon as the templates are built.
  for (const { slug, body_html } of [...publishedArticles(articles), ...drafts]) {
    it(`${slug} keeps spaces before links and after inline tags`, () => {
      expect(body_html.match(/[A-Za-z0-9.!?,;:%)”’]<(?:a|code|strong|em)\b/g)).toBeNull();
      expect(body_html.match(/<\/(?:code|a|strong|em)>[A-Za-z0-9]/g)).toBeNull();
    });
  }

  for (const [slug, id, phrases] of [
    ["a-working-day-with-a-prompt-cache", "claude-cost", ["$14.21", "$8.18"]],
    ["a-working-day-with-a-prompt-cache", "claude-reads", ["$8.40", "$3.73"]],
    ["what-pi-cache-keeper-refuses-to-pay-for", "cached-compaction", ["140,000 tokens", "generate one summary"]],
  ] as const) {
    it.skipIf(!ready)(`keeps the explanation in the paragraph linked by ${slug}#${id}`, () => {
      const body = articles.find(article => article.slug === slug)?.body_html;
      const paragraph = body?.match(new RegExp(`<p id="${id}">(.*?)</p>`, "s"))?.[1];
      const { text } = htmlText(paragraph ?? "");
      for (const phrase of phrases) expect(text).toContain(bare(phrase));
    });
  }

  it.skipIf(!ready)("has the page of every article built into it, its markdown saying what it says, and lists exactly the published ones", () => {
    const listed = publishedArticles(articles).map((article) => articleHref(article.slug));
    const index = readFileSync(join(built, "articles", "index.html"), "utf8");
    expect([...index.matchAll(/<h2><a href="([^"]*)">/g)].map((match) => match[1])).toEqual(listed);
    expect(index.includes("<p>No articles yet.</p>")).toBe(listed.length === 0);
    const feed = readFileSync(join(built, "articles", "feed.xml"), "utf8");
    expect([...feed.matchAll(/<entry>\n {4}<title>[^<]*<\/title>\n {4}<id>https:\/\/providers\.dev([^<]*)<\/id>/g)].map((match) => match[1])).toEqual(listed);
    expect(existsSync(join(built, ARTICLES_SITEMAP))).toBe(listed.length > 0);
    for (const article of articles) {
      const address = articleHref(article.slug);
      const html = readFileSync(join(built, pageFiles(address).page.file), "utf8");
      expect(says(address, html, readFileSync(join(built, pageFiles(address).twin.file), "utf8"))).toEqual([address, true, true]);
      expect([address, html.includes('<meta name="robots" content="noindex">')]).toEqual([address, article.draft]);
      if (article.draft) continue;
      if (article.cover) {
        for (const src of [article.cover.src, article.cover.srcDark]) {
          expect(existsSync(join(built, src)), src).toBe(true);
          expect(index).toContain(`src="${src}"`);
          expect(article.body_html).toContain(`src="${src}"`);
        }
        expect(html).toContain(`<meta property="og:image" content="https://providers.dev${article.cover.src}">`);
      }
      for (const [figure] of article.body_html.matchAll(/<figure\b[^>]*>.*?<\/figure>/gs)) {
        expect(figure, address).toMatch(/<figcaption>.*<a class="ev ev-/s);
      }
    }
  });

  it.skipIf(!ready)("holds nothing of a draft unless it was made with drafts: no folder at its address, no record", () => {
    const within = new Set(draftsIn(built));
    for (const draft of drafts) {
      if (within.has(draft.slug)) continue;
      expect([draft.slug, existsSync(join(built, "articles", draft.slug)), existsSync(join(built, ARTICLES_COMPILED, `${draft.slug}.json`))]).toEqual([draft.slug, false, false]);
    }
    // Every draft the build holds is one it kept: none comes from anywhere else.
    expect([...within].filter((slug) => !drafts.some((draft) => draft.slug === slug))).toEqual([]);
  });

  it.skipIf(!ready)("keeps the draft that shows every part of an article: every part is in it, and its page, made here, says what its markdown says", async () => {
    const draft = drafts.find((article) => article.slug === "article-components");
    expect(draft?.draft).toBe(true);
    const html = draft!.body_html;
    for (const part of ['class="art-labels"', 'class="art-light"', 'class="art-dark"', 'class="art-columns"', 'class="art-fold"', 'class="ev ev-entry"', 'class="ev ev-measured"', 'class="ev ev-documented"', '<section class="art-evidence">', "<b>Figure 2.</b>"]) {
      expect(html).toContain(part);
    }
    // Its page as a build made with drafts writes it, whatever this build holds.
    const data = loadPageData(join(ROOT, "data", "published"), built);
    const shell = readFileSync(join(built, "site-shell", "index.html"), "utf8");
    const page = await renderPage(articleHref(draft!.slug), { data, shell: async () => new Response(shell), articles: async () => [...articles.filter((article) => article.slug !== draft!.slug), draft!], site: "https://providers.dev", now: () => new Date() });
    expect(page.status).toBe(200);
    expect(page.html).toContain('<meta name="robots" content="noindex">');
    expect(says(page.address, page.html, page.markdown)).toEqual([page.address, true, true]);
  });

  it.skipIf(!ready)("keeps the cache-lifetimes draft under 900 words with figure sources and clean markdown parity", async () => {
    const draft = drafts.find((article) => article.slug === "how-long-a-prompt-cache-really-lasts");
    expect(draft?.draft).toBe(true);
    expect(draft!.words).toBeLessThanOrEqual(900);
    for (const part of ['class="art-labels"', 'class="art-bars"', "No safe lifetime", "Unknown", "Not documented", "<b>Figure 2.</b>"]) {
      expect(draft!.body_html).toContain(part);
    }
    for (const [figure] of draft!.body_html.matchAll(/<figure\b[^>]*>.*?<\/figure>/gs)) {
      expect(figure).toMatch(/<figcaption>.*<a class="ev ev-/s);
    }
    const data = loadPageData(join(ROOT, "data", "published"), built);
    const shell = readFileSync(join(built, "site-shell", "index.html"), "utf8");
    const page = await renderPage(articleHref(draft!.slug), { data, shell: async () => new Response(shell), articles: async () => [...articles.filter((article) => article.slug !== draft!.slug), draft!], site: "https://providers.dev", now: () => new Date() });
    expect(page.status).toBe(200);
    expect(page.html).toContain('<meta name="robots" content="noindex">');
    expect(says(page.address, page.html, page.markdown)).toEqual([page.address, true, true]);
  });
});
