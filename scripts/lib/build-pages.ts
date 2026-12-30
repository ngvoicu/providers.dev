// The site built whole (docs/design/static-at-deploy.md, section 1, "The tool: a build script"). After `astro build` and
// scripts/finalize-site.ts: the publication's data into dist/ (dist/data/, no snapshot folder and no pointer), then
// every page and its markdown twin made from the publication's data (renderPage over scripts/lib/page-data.ts), the
// not-found page, the sitemaps, /llms.txt and _headers. Cloudflare serves the pages as files; the Worker passes through
// those it answers, and reads /data/ as placed. The articles are the one kind of page that is not made from the data:
// authored text the template build compiled (src/core/articles.ts), set into the same shell here, with their feed.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DevinPageCheckSnapshot } from "../../src/core/devin-check.ts";
import { ARTICLES, ARTICLES_COMPILED, ARTICLES_FEED, articleHref, atomFeed, type Article } from "../../src/core/articles.ts";
import { SITE, SITEMAP_PATH, sitemapFiles, WORKDAY_LISTED } from "../../src/core/crawl.ts";
import { llms, withoutPublication } from "../../src/core/llms.ts";
import { PAGE_SHELL } from "../../src/core/page-shell.ts";
import { renderPage, type PageDeps } from "../../src/core/pages.ts";
import type { Meta } from "../../src/core/schema.ts";
import { sitePages, type TakenFile } from "../../src/core/site-files.ts";
import { WORKDAY, WORKDAY_METHOD, WORKDAY_RUNS, workdayRunHref } from "../../src/core/workday-view.ts";
import { v3Generation } from "../../src/core/v3/routes.ts";
import { articleRecords } from "./article-drafts.ts";
import { deadEntryLinks, linkAddress } from "./entry-links.ts";
import { publicationDeps } from "./page-data.ts";
import { assetRoot, readV3Meta, v3Root } from "./publication.ts";

/** Public files of the publication (assetRoot) still linked by live pages (licences and working-day benchmark JSON). */
const PLACED_SITE_DATA = ["data/LICENSE-models.dev.txt", "data/LICENSE-pi.txt", "data/benchmarks"] as const;
/** What a former build placed (legacy v1/v2 data, snapshot folder and pointer) or this one places again. */
const PLACED_BEFORE = ["data", "api.json", "api.json.gz", "api.json.deflate", "snapshots", "current.json", "_headers", "404.html", "llms.txt"];

/** Place only the live Worker assets into dist/: private /data/v3/…, licences, and working-day benchmark JSON. */
export function placeData(published: string, dist: string): void {
  for (const name of PLACED_BEFORE) rmSync(join(dist, name), { recursive: true, force: true });
  for (const item of PLACED_SITE_DATA) {
    const source = join(assetRoot(published), item);
    if (!existsSync(source)) continue;
    const destination = join(dist, item);
    mkdirSync(dirname(destination), { recursive: true });
    cpSync(source, destination, { recursive: true });
  }
  const v3 = v3Root(published);
  if (existsSync(v3)) {
    const target = join(dist, "data/v3");
    const generation = join(target, v3Generation(readV3Meta(published)));
    for (const asset of ["readings", "planning.json", "openapi.json"]) {
      cpSync(join(v3, asset), join(generation, asset), { recursive: true });
    }
    const fixture = join(v3, "examples.json");
    if (existsSync(fixture)) cpSync(fixture, join(target, "examples.json"));
  }
}

/**
 * The compiled articles of the template build, by slug (scripts/finalize-site.ts placed them); none where the build
 * has no article. A draft is among them only in a build made with drafts, which is never deployed
 * (scripts/lib/article-drafts.ts).
 */
export function compiledArticles(dist: string): Article[] {
  return articleRecords(join(dist, ARTICLES_COMPILED));
}

/** The files a former build wrote under /articles/: the pages, their twins and the feed. An article's pictures (public/articles/) stay. */
function removeArticlePages(dist: string): void {
  const folder = join(dist, ARTICLES);
  if (!existsSync(folder)) return;
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && ["index.html", "index.html.md", "feed.xml"].includes(entry.name)) rmSync(join(entry.parentPath, entry.name));
  }
}

/**
 * The headers of the files, for Cloudflare's file layer: one rule per family, the dataset version on its pages and no
 * publication time. `drafts` are the slugs of the drafts a build made with drafts holds: not to be indexed, should
 * such a build ever be served. `htmlAtMd` are the addresses of the entry pages that end in `.md` (an entry whose id
 * does): the twin rule matches them, and each gets a rule that gives its page back its own type.
 */
export function headersFile(meta: Meta, site: string = SITE, drafts: readonly string[] = [], workdayListed: boolean = WORKDAY_LISTED, htmlAtMd: readonly string[] = []): string {
  // No publication time: a built file, and the headers of its family, change only when the data does.
  const page = ["  Cache-Control: public, max-age=300, stale-while-revalidate=3600", `  X-Dataset-Version: ${meta.dataset_version}`];
  // A markdown twin says its charset, as RFC 7763 asks of text/markdown: the file layer sends the type alone, and
  // nosniff stops a reader from guessing. The same line as the feed's, on each twin rule.
  const twin = "  Content-Type: text/markdown; charset=utf-8";
  return [
    "/*",
    "  X-Content-Type-Options: nosniff",
    "  Content-Signal: search=yes, ai-input=yes, ai-train=yes",
    "/_astro/*",
    "  Cache-Control: public, max-age=31536000, immutable",
    ...["/entries/*", "/providers/*", "/models/*"].flatMap((family) => [family, ...page]),
    "/entries/*.md",
    `  Link: <${site}/entries/:splat>; rel="canonical"`,
    twin,
    "/providers/index.html.md",
    `  Link: <${site}/providers/>; rel="canonical"`,
    twin,
    "/models/index.html.md",
    `  Link: <${site}/models/>; rel="canonical"`,
    twin,
    "/providers/:id/index.html.md",
    `  Link: <${site}/providers/:id/>; rel="canonical"`,
    twin,
    "/models/:lab/:model/index.html.md",
    `  Link: <${site}/models/:lab/:model/>; rel="canonical"`,
    twin,
    // Cloudflare applies the matching rules in this order: the first to set a header replaces the file's own, a later
    // one appends to it, and `! name` removes it. A page at a `.md` address removes the twin's type, then sets its own.
    ...htmlAtMd.flatMap((address) => [address, "  ! Content-Type", "  Content-Type: text/html; charset=utf-8"]),
    // The articles: authored text, the same whatever the dataset. The feed says what it is; a twin names its page.
    "/articles/*",
    "  Cache-Control: public, max-age=300, stale-while-revalidate=3600",
    ARTICLES_FEED,
    "  Content-Type: application/atom+xml; charset=utf-8",
    "/articles/index.html.md",
    `  Link: <${site}/articles/>; rel="canonical"`,
    twin,
    "/articles/:slug/index.html.md",
    `  Link: <${site}/articles/:slug/>; rel="canonical"`,
    twin,
    ...drafts.flatMap((slug) => [`${articleHref(slug)}*`, "  X-Robots-Tag: noindex"]),
    // The working-day benchmark: pages of the data, like the three families. A twin names its page. While the
    // benchmark is not listed (WORKDAY_LISTED), no file under it is to be indexed: the pages and their twins.
    "/benchmarks/*",
    ...page,
    ...(workdayListed ? [] : ["  X-Robots-Tag: noindex"]),
    ...[WORKDAY, WORKDAY_METHOD, WORKDAY_RUNS, `${WORKDAY_RUNS}:run/`].flatMap((address) => [`${address}index.html.md`, `  Link: <${site}${address}>; rel="canonical"`, twin]),
    "",
  ].join("\n");
}

export interface BuildPagesOptions {
  /** data/published, as `npm run data` wrote it. */
  published: string;
  /** dist/, after `astro build` and scripts/finalize-site.ts: it holds the shell and the documents. */
  dist: string;
  now?: () => Date;
  /** Whether the working-day benchmark's pages are in the sitemaps and llms.txt, and may be indexed: WORKDAY_LISTED, unless a test says. */
  workdayListed?: boolean;
  /** Optional stored Devin live-page check snapshot (defaults to `data/sources/devin-page-check.json` beside `published`). */
  devinCheck?: DevinPageCheckSnapshot | null;
}
export interface BuildPagesReport {
  pages: number;
  twins: number;
  sitemaps: number;
  taken: TakenFile[];
  seconds: number;
  /** The largest resident memory of the process so far, in MB. */
  peak_mb: number;
}

export async function buildPages(options: BuildPagesOptions): Promise<BuildPagesReport> {
  const started = performance.now();
  const { published, dist } = options;
  const shellFile = join(dist, PAGE_SHELL, "index.html");
  if (!existsSync(shellFile)) throw new Error(`No page shell at ${shellFile}: build the site's templates first (npm run build:site).`);
  const shell = readFileSync(shellFile, "utf8");
  placeData(published, dist);
  // The pages and sitemaps of an earlier build go first: Cloudflare serves whatever file is there, and a page of a
  // provider, model or entry that left the data must answer 404 (a build writes into the dist/ of the one before).
  for (const family of ["entries", "providers", "models"]) rmSync(join(dist, family), { recursive: true, force: true });
  for (const name of readdirSync(dist)) if (SITEMAP_PATH.test(`/${name}`)) rmSync(join(dist, name), { force: true });
  removeArticlePages(dist);
  // The working-day benchmark's pages too: a run that left the data must answer 404.
  rmSync(join(dist, "benchmarks"), { recursive: true, force: true });
  const { data, ...notes } = publicationDeps(published, dist, options.devinCheck);
  const articles = compiledArticles(dist);
  const astroDir = join(dist, "_astro");
  const proofCss = existsSync(astroDir)
    ? readdirSync(astroDir).filter((name) => /^proof\.[\w-]{8}\.css$/i.test(name)).sort()
    : [];
  if (proofCss.length > 1) throw new Error(`Expected at most one proof stylesheet in ${astroDir}, found ${proofCss.join(", ")}.`);
  const proofStylesheet = proofCss.length === 1 ? `/_astro/${proofCss[0]}` : undefined;
  const pageDeps: PageDeps = {
    data,
    ...notes,
    shell: async () => new Response(shell),
    articles: async () => articles,
    site: SITE,
    now: options.now ?? (() => new Date()),
    workdayListed: options.workdayListed ?? WORKDAY_LISTED,
    ...(proofStylesheet ? { proofStylesheet } : {}),
  };
  const write = (file: string, text: string): void => {
    const path = join(dist, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };

  // The runs of the working-day benchmark: one page each, built whether or not the benchmark is listed
  // (WORKDAY_LISTED: the sitemaps and llms.txt).
  const runs = data.benchmark().index.map((row) => workdayRunHref(row.run));
  const { pages, taken } = sitePages(data.index, [...articles.map((article) => articleHref(article.slug)), ...runs]);
  let twins = 0;
  for (const page of pages) {
    const built = await renderPage(page.address, pageDeps);
    if (built.status !== 200) throw new Error(`The page ${page.address} answered ${built.status}.`, { cause: built.cause });
    write(page.file, built.html);
    if (page.twin) {
      write(page.twin.file, built.markdown);
      twins++;
    }
  }
  // The not-found page: what any address no file has gets, with status 404.
  const missing = await renderPage("/nothing-at-this-address/", pageDeps);
  if (missing.status !== 404) throw new Error(`The not-found page answered ${missing.status}.`);
  write("404.html", missing.html);
  const sitemaps = sitemapFiles(data.index, SITE, new Set(taken.filter((item) => item.kind === "page").map((item) => item.address)), articles, runs, options.workdayListed ?? WORKDAY_LISTED);
  for (const [name, text] of sitemaps) write(name, text);
  // Without the publication's time, which the Worker writes in when it passes the file through.
  write("llms.txt", withoutPublication(llms(data, articles, options.workdayListed ?? WORKDAY_LISTED), data.meta));
  write(ARTICLES_FEED.slice(1), atomFeed(articles, SITE));
  const htmlAtMd = pages.filter((page) => page.address.startsWith("/entries/") && page.address.endsWith(".md")).map((page) => page.address);
  write("_headers", headersFile(data.meta, SITE, articles.filter((article) => article.draft).map((article) => article.slug), options.workdayListed ?? WORKDAY_LISTED, htmlAtMd));
  // No file links an entry page that is not built, an address that answers 404 (scripts/lib/entry-links.ts), but a page
  // left out because another has its address: the build warns of it, and its meta lists it (page-address-taken).
  const leftOut = new Set(taken.map((item) => item.address));
  const dead = deadEntryLinks(dist).filter((link) => !leftOut.has(linkAddress(link.href)));
  if (dead.length > 0) throw new Error(`${dead.length} link${dead.length === 1 ? "" : "s"} to an entry page that is not built: ${dead.slice(0, 10).map((link) => `${link.href} in ${link.file}`).join("; ")}${dead.length > 10 ? "; …" : ""}`);
  return { pages: pages.length, twins, sitemaps: sitemaps.size, taken, seconds: (performance.now() - started) / 1000, peak_mb: process.resourceUsage().maxRSS / 1024 };
}
