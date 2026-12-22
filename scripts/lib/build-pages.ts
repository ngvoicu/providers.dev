// The site built whole (docs/design/static-at-deploy.md, section 1, "The tool: a build script"). After `astro build` and
// scripts/finalize-site.ts: the publication's data into dist/ (dist/data/, no snapshot folder and no pointer), then
// every page and its markdown twin made from the API's answers (renderPage over handleApi, in this process, over the
// same bundle the Worker answers from), the not-found page, the sitemaps, /llms.txt and _headers. Cloudflare serves the
// pages as files; the Worker passes through those it answers, and reads /data/ as placed. The articles are the one
// kind of page that is not made from the API: authored text the template build compiled (src/core/articles.ts), set
// into the same shell here, with their feed.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { handleApi } from "../../src/core/api.ts";
import type { ApiData } from "../../src/core/http.ts";
import type { DevinPageCheckSnapshot } from "../../src/core/devin-check.ts";
import { ARTICLES, ARTICLES_COMPILED, ARTICLES_FEED, articleHref, atomFeed, type Article } from "../../src/core/articles.ts";
import { SITE, SITEMAP_PATH, sitemapFiles, WORKDAY_LISTED } from "../../src/core/crawl.ts";
import type { PromotionNote } from "../../src/core/introductory.ts";
import type { Index } from "../../src/core/entries.ts";
import { llms, withoutPublication } from "../../src/core/llms.ts";
import { PAGE_SHELL } from "../../src/core/page-shell.ts";
import { renderPage, type PageDeps } from "../../src/core/pages.ts";
import type { Meta } from "../../src/core/schema.ts";
import { sitePages, type TakenFile } from "../../src/core/site-files.ts";
import { WORKDAY, WORKDAY_METHOD, workdayRunHref } from "../../src/core/workday-view.ts";
import { handleCatalogEntries, handleV3, isV3, readingDirectory } from "../../src/core/v3/api.ts";
import type { WithheldJSON } from "../../src/core/v3/internal-contract.ts";
import { DEFAULT_PROOF_SCOPE, scopeProviders, type ProofDataset } from "../../src/core/v3/proof-report.ts";
import { INTERNAL_CATALOG_ENTRIES, V3_ASSETS, v3Generation } from "../../src/core/v3/routes.ts";
import type { WorkdayBenchmark } from "../../src/core/workday.ts";
import { readJsonIfExists } from "./files.ts";
import { loadDevinPageCheck } from "./devin-check.ts";
import { loadProofDataset } from "./proof-dataset.ts";
import { WITHHELD_FILE } from "./publish-v3.ts";
import { articleRecords } from "./article-drafts.ts";
import { publishedData } from "./bundle-files.ts";
import { deadEntryLinks, linkAddress } from "./entry-links.ts";

/** Public files from data/published/site/ still linked by live pages (licences and working-day benchmark JSON). */
const PLACED_SITE_DATA = ["data/LICENSE-models.dev.txt", "data/LICENSE-pi.txt", "data/benchmarks"] as const;
/** What a former build placed (legacy v1/v2 data, snapshot folder and pointer) or this one places again. */
const PLACED_BEFORE = ["data", "api.json", "api.json.gz", "api.json.deflate", "snapshots", "current.json", "_headers", "404.html", "llms.txt"];

/** Place only the live Worker assets into dist/: private /data/v3/…, licences, and working-day benchmark JSON. */
export function placeData(published: string, dist: string): void {
  for (const name of PLACED_BEFORE) rmSync(join(dist, name), { recursive: true, force: true });
  const site = join(published, "site");
  for (const item of PLACED_SITE_DATA) {
    const source = join(site, item);
    if (!existsSync(source)) continue;
    const destination = join(dist, item);
    mkdirSync(dirname(destination), { recursive: true });
    cpSync(source, destination, { recursive: true });
  }
  const v3 = join(published, "v3");
  if (existsSync(v3)) {
    const meta = JSON.parse(readFileSync(join(v3, "meta.json"), "utf8")) as Meta;
    const target = join(dist, "data/v3");
    const generation = join(target, v3Generation(meta));
    for (const asset of ["readings", "planning.json", "openapi.json"]) {
      cpSync(join(v3, asset), join(generation, asset), { recursive: true });
    }
    const fixture = join(v3, "examples.json");
    if (existsSync(fixture)) cpSync(fixture, join(target, "examples.json"));
  }
}

/** The answers every page reads, kept once for the whole build. */
const REPEATED = new Set(["/api/v1/meta", "/api/v1/facets", "/api/v3/meta"]);

/** The API over a publication as the build reads it: data from the published folder, the documents from dist/. */
export function publishedApi(published: string, dist: string): {
  deps: ApiData & { index: Index };
  api: (path: string) => Promise<Response>;
  promotionNotes: PromotionNote[] | undefined;
  withheld: Readonly<Record<string, readonly WithheldJSON[]>>;
  devinCheck: DevinPageCheckSnapshot | null;
  proofDataset: () => Promise<ProofDataset>;
} {
  const site = join(published, "site");
  const v3Dir = join(published, "v3");
  const hasV3 = existsSync(v3Dir);
  // The index in full, for what the build lists of it (the pages, the sitemaps); the API answers from the bundle.
  const index = JSON.parse(readFileSync(join(site, "data", "index.json"), "utf8")) as Index;
  const v3Prefix = `${V3_ASSETS}/${v3Generation(index)}/`;
  const deps = {
    ...publishedData(published, (path) => {
      if (path.startsWith("/reference-content/")) return join(dist, path);
      if (hasV3 && path === `${V3_ASSETS}/examples.json`) return join(v3Dir, "examples.json");
      if (hasV3 && path.startsWith(v3Prefix)) return join(v3Dir, path.slice(v3Prefix.length));
      return join(site, path);
    }),
    index,
  };
  const v3Meta = join(v3Dir, "meta.json");
  const v3Index = join(v3Dir, "index.json");
  const directory = hasV3 && existsSync(v3Meta)
    ? readingDirectory(readFileSync(v3Meta, "utf8"), existsSync(v3Index) ? readFileSync(v3Index, "utf8") : undefined)
    : undefined;
  const kept = new Map<string, Promise<{ status: number; headers: [string, string][]; body: string }>>();
  const api = async (path: string): Promise<Response> => {
    const ask = () => {
      const request = new Request(new URL(path, SITE));
      const { pathname } = new URL(request.url);
      if (pathname === INTERNAL_CATALOG_ENTRIES) return handleCatalogEntries(request, deps, directory);
      if (isV3(pathname)) return handleV3(request, deps, directory);
      return handleApi(request, deps);
    };
    if (!REPEATED.has(path)) return ask();
    let answer = kept.get(path);
    if (!answer) {
      answer = ask().then(async (response) => ({ status: response.status, headers: [...response.headers], body: await response.text() }));
      kept.set(path, answer);
    }
    const { status, headers, body } = await answer;
    return new Response(body, { status, headers });
  };
  const promotionNotes = readJsonIfExists<PromotionNote[]>(join(v3Dir, "promotion-notes.json"));
  const withheld = readJsonIfExists<Record<string, WithheldJSON[]>>(join(v3Dir, WITHHELD_FILE)) ?? {};
  const devinCheck = loadDevinPageCheck(resolve(published, ".."));
  const proofDataset = async () => loadProofDataset(published, { providers: scopeProviders(DEFAULT_PROOF_SCOPE), devinCheck });
  return { deps, api, promotionNotes, withheld, devinCheck, proofDataset };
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
    `${WORKDAY}index.html.md`,
    `  Link: <${site}${WORKDAY}>; rel="canonical"`,
    twin,
    `${WORKDAY_METHOD}index.html.md`,
    `  Link: <${site}${WORKDAY_METHOD}>; rel="canonical"`,
    twin,
    `${WORKDAY}runs/:run/index.html.md`,
    `  Link: <${site}${WORKDAY}runs/:run/>; rel="canonical"`,
    twin,
    "",
  ].join("\n");
}

/** The addresses of the pages of the working-day benchmark's runs: one per row of the benchmark's index, as the API answers it. */
export async function workdayRunPages(api: (path: string) => Promise<Response>): Promise<string[]> {
  const response = await api("/api/v1/benchmarks/working-day");
  if (!response.ok) throw new Error(`The working-day benchmark answered ${response.status}.`);
  const { data } = await response.json() as { data: WorkdayBenchmark };
  return data.index.map((row) => workdayRunHref(row.run));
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
  const { deps, api, promotionNotes, withheld, devinCheck: loadedDevinCheck } = publishedApi(published, dist);
  const devinCheck = options.devinCheck !== undefined ? options.devinCheck : loadedDevinCheck;
  const articles = compiledArticles(dist);
  const astroDir = join(dist, "_astro");
  const proofCss = existsSync(astroDir)
    ? readdirSync(astroDir).filter((name) => /^proof\.[\w-]{8}\.css$/i.test(name)).sort()
    : [];
  if (proofCss.length > 1) throw new Error(`Expected at most one proof stylesheet in ${astroDir}, found ${proofCss.join(", ")}.`);
  const proofStylesheet = proofCss.length === 1 ? `/_astro/${proofCss[0]}` : undefined;
  const proofDataset = async () => loadProofDataset(published, { providers: scopeProviders(DEFAULT_PROOF_SCOPE), devinCheck });
  const pageDeps: PageDeps = {
    api,
    promotionNotes,
    withheld,
    proofDataset,
    ...(devinCheck ? { devinCheck } : {}),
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

  // The runs of the working-day benchmark, as the API lists them: one page each, built whether or not the benchmark
  // is listed (WORKDAY_LISTED: the sitemaps and llms.txt).
  const runs = await workdayRunPages(api);
  const { pages, taken } = sitePages(deps.index, [...articles.map((article) => articleHref(article.slug)), ...runs]);
  let twins = 0;
  for (const page of pages) {
    const built = await renderPage(page.address, pageDeps);
    if (built.status !== 200) throw new Error(`The page ${page.address} answered ${built.status}.`);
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
  const sitemaps = sitemapFiles(deps.index, SITE, new Set(taken.filter((item) => item.kind === "page").map((item) => item.address)), articles, runs, options.workdayListed ?? WORKDAY_LISTED);
  for (const [name, text] of sitemaps) write(name, text);
  // Without the publication's time, which the Worker writes in when it passes the file through.
  write("llms.txt", withoutPublication(await llms(api, articles, options.workdayListed ?? WORKDAY_LISTED), deps.meta));
  write(ARTICLES_FEED.slice(1), atomFeed(articles, SITE));
  const htmlAtMd = pages.filter((page) => page.address.startsWith("/entries/") && page.address.endsWith(".md")).map((page) => page.address);
  write("_headers", headersFile(deps.meta, SITE, articles.filter((article) => article.draft).map((article) => article.slug), options.workdayListed ?? WORKDAY_LISTED, htmlAtMd));
  // No file links an entry page that is not built, an address that answers 404 (scripts/lib/entry-links.ts), but a page
  // left out because another has its address: the build warns of it, and /api/v1/meta lists it (page-address-taken).
  const leftOut = new Set(taken.map((item) => item.address));
  const dead = deadEntryLinks(dist).filter((link) => !leftOut.has(linkAddress(link.href)));
  if (dead.length > 0) throw new Error(`${dead.length} link${dead.length === 1 ? "" : "s"} to an entry page that is not built: ${dead.slice(0, 10).map((link) => `${link.href} in ${link.file}`).join("; ")}${dead.length > 10 ? "; …" : ""}`);
  return { pages: pages.length, twins, sitemaps: sitemaps.size, taken, seconds: (performance.now() - started) / 1000, peak_mb: process.resourceUsage().maxRSS / 1024 };
}
