// The site built whole (docs/design/static-at-deploy.md, section 1, "The tool: a build script"). After `astro build` and
// scripts/finalize-site.ts: the publication's data into dist/ (dist/data/, no snapshot folder and no pointer), then
// every page and its markdown twin made from the API's answers (renderPage over handleApi, in this process, over the
// same bundle the Worker answers from), the not-found page, the sitemaps, /llms.txt and _headers. Cloudflare serves the
// pages as files; the Worker passes through those it answers, and reads /data/ as placed. The articles are the one
// kind of page that is not made from the API: authored text the template build compiled (src/core/articles.ts), set
// into the same shell here, with their feed.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { handleApi, type ApiData } from "../../src/core/api.ts";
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
import { isPacked, PACKED_TWINS, packOf, packPath, readTwin, TWIN_PACK_STOP, TWIN_PACKS, twinAddress, writePack, type PackedTwin } from "../../src/core/twin-packs.ts";
import { WORKDAY, WORKDAY_METHOD, workdayRunHref } from "../../src/core/workday-view.ts";
import { handleCatalogEntries, handleV2, isV2, readingDirectory } from "../../src/core/v2/api.ts";
import { openapi as v2Openapi } from "../../src/core/v2/openapi.ts";
import { INTERNAL_CATALOG_ENTRIES, V2_ASSETS, V2_PATHS, v2Generation } from "../../src/core/v2/routes.ts";
import type { WorkdayBenchmark } from "../../src/core/workday.ts";
import { readJsonIfExists } from "./files.ts";
import { loadDevinPageCheck } from "./devin-check.ts";
import { articleRecords } from "./article-drafts.ts";
import { publishedData } from "./bundle-files.ts";

/** Public files from data/published/site/ still linked by live pages (licences and working-day benchmark JSON). */
const PLACED_SITE_DATA = ["data/LICENSE-models.dev.txt", "data/LICENSE-pi.txt", "data/benchmarks"] as const;
/** What a former build placed (legacy v1 data, snapshot folder and pointer) or this one places again. */
const PLACED_BEFORE = ["data", "api.json", "api.json.gz", "api.json.deflate", "snapshots", "current.json", "_headers", "404.html", "llms.txt"];

/** Place only the live Worker assets into dist/: private /data/v2/…, licences, and working-day benchmark JSON. */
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
  const v2 = join(published, "v2");
  if (existsSync(v2)) {
    const meta = JSON.parse(readFileSync(join(v2, "meta.json"), "utf8")) as Meta;
    const target = join(dist, "data/v2");
    const generation = join(target, v2Generation(meta));
    for (const asset of ["entries", "evidence", "evaluations", "readings", "openapi.json", "docs-api.txt"]) {
      cpSync(join(v2, asset), join(generation, asset), { recursive: true });
    }
    const fixture = join(v2, "examples.json");
    if (existsSync(fixture)) cpSync(fixture, join(target, "examples.json"));
  }
}

/** The answers every page reads, kept once for the whole build. */
const REPEATED = new Set(["/api/v1/meta", "/api/v1/facets"]);
let cachedV2Openapi: string | undefined;
const fallbackV2Openapi = (): Response => new Response((cachedV2Openapi ??= JSON.stringify(v2Openapi())), { headers: { "Content-Type": "application/json; charset=utf-8" } });

/** The API over a publication as the build reads it: data from the published folder, the documents from dist/. */
export function publishedApi(published: string, dist: string): { deps: ApiData & { index: Index }; api: (path: string) => Promise<Response>; promotionNotes: PromotionNote[] | undefined; devinCheck: DevinPageCheckSnapshot | null } {
  const site = join(published, "site");
  const v2Dir = join(published, "v2");
  const hasV2 = existsSync(v2Dir);
  // The index in full, for what the build lists of it (the pages, the sitemaps); the API answers from the bundle.
  const index = JSON.parse(readFileSync(join(site, "data", "index.json"), "utf8")) as Index;
  const v2Prefix = `${V2_ASSETS}/${v2Generation(index)}/`;
  const deps = {
    ...publishedData(published, (path) => {
      if (path.startsWith("/reference-content/")) return join(dist, path);
      if (hasV2 && path === `${V2_ASSETS}/examples.json`) return join(v2Dir, "examples.json");
      if (hasV2 && path.startsWith(v2Prefix)) return join(v2Dir, path.slice(v2Prefix.length));
      return join(site, path);
    }),
    index,
  };
  const v2Meta = join(v2Dir, "meta.json");
  const v2Index = join(v2Dir, "index.json");
  const directory = hasV2 && existsSync(v2Meta)
    ? readingDirectory(readFileSync(v2Meta, "utf8"), existsSync(v2Index) ? readFileSync(v2Index, "utf8") : undefined)
    : undefined;
  const kept = new Map<string, Promise<{ status: number; headers: [string, string][]; body: string }>>();
  const api = async (path: string): Promise<Response> => {
    const ask = () => {
      const request = new Request(new URL(path, SITE));
      const { pathname } = new URL(request.url);
      if (pathname === INTERNAL_CATALOG_ENTRIES) return handleCatalogEntries(request, deps, directory);
      if (isV2(pathname)) {
        if (!hasV2 && pathname === V2_PATHS.openapi) return Promise.resolve(fallbackV2Openapi());
        return handleV2(request, deps, directory);
      }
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
  const promotionNotes = readJsonIfExists<PromotionNote[]>(join(published, "v2/promotion-notes.json"));
  const devinCheck = loadDevinPageCheck(resolve(published, ".."));
  return { deps, api, promotionNotes, devinCheck };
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
 * such a build ever be served.
 */
export function headersFile(meta: Meta, site: string = SITE, drafts: readonly string[] = [], workdayListed: boolean = WORKDAY_LISTED): string {
  // No publication time: a built file, and the headers of its family, change only when the data does.
  const page = ["  Cache-Control: public, max-age=300, stale-while-revalidate=3600", `  X-Dataset-Version: ${meta.dataset_version}`];
  return [
    "/*",
    "  X-Content-Type-Options: nosniff",
    "  Content-Signal: search=yes, ai-input=yes, ai-train=yes",
    "/_astro/*",
    "  Cache-Control: public, max-age=31536000, immutable",
    ...["/entries/*", "/providers/*", "/models/*"].flatMap((family) => [family, ...page]),
    "/entries/*.md",
    `  Link: <${site}/entries/:splat>; rel="canonical"`,
    "/providers/index.html.md",
    `  Link: <${site}/providers/>; rel="canonical"`,
    "/models/index.html.md",
    `  Link: <${site}/models/>; rel="canonical"`,
    "/providers/:id/index.html.md",
    `  Link: <${site}/providers/:id/>; rel="canonical"`,
    "/models/:lab/:model/index.html.md",
    `  Link: <${site}/models/:lab/:model/>; rel="canonical"`,
    // The articles: authored text, the same whatever the dataset. The feed says what it is; a twin names its page.
    "/articles/*",
    "  Cache-Control: public, max-age=300, stale-while-revalidate=3600",
    ARTICLES_FEED,
    "  Content-Type: application/atom+xml; charset=utf-8",
    "/articles/index.html.md",
    `  Link: <${site}/articles/>; rel="canonical"`,
    "/articles/:slug/index.html.md",
    `  Link: <${site}/articles/:slug/>; rel="canonical"`,
    ...drafts.flatMap((slug) => [`${articleHref(slug)}*`, "  X-Robots-Tag: noindex"]),
    // The working-day benchmark: pages of the data, like the three families. A twin names its page. While the
    // benchmark is not listed (WORKDAY_LISTED), no file under it is to be indexed: the pages and their twins.
    "/benchmarks/*",
    ...page,
    ...(workdayListed ? [] : ["  X-Robots-Tag: noindex"]),
    `${WORKDAY}index.html.md`,
    `  Link: <${site}${WORKDAY}>; rel="canonical"`,
    `${WORKDAY_METHOD}index.html.md`,
    `  Link: <${site}${WORKDAY_METHOD}>; rel="canonical"`,
    `${WORKDAY}runs/:run/index.html.md`,
    `  Link: <${site}${WORKDAY}runs/:run/>; rel="canonical"`,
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
  /** The folders whose twins are packed instead of written as files: PACKED_TWINS, unless a test overrides it. */
  packedTwins?: readonly string[];
  /** Optional stored Devin live-page check snapshot (defaults to `data/sources/devin-page-check.json` beside `published`). */
  devinCheck?: DevinPageCheckSnapshot | null;
}
export interface BuildPagesReport {
  pages: number;
  /** Twins written as files. */
  twins: number;
  /** Twins written into packs, and the size in bytes of the largest pack. */
  packed: number;
  largest_pack: number;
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
  const { deps, api, promotionNotes, devinCheck: loadedDevinCheck } = publishedApi(published, dist);
  const devinCheck = options.devinCheck !== undefined ? options.devinCheck : loadedDevinCheck;
  const articles = compiledArticles(dist);
  const astroDir = join(dist, "_astro");
  const proofCss = existsSync(astroDir)
    ? readdirSync(astroDir).filter((name) => /^proof\.[\w-]{8}\.css$/i.test(name)).sort()
    : [];
  if (proofCss.length > 1) throw new Error(`Expected at most one proof stylesheet in ${astroDir}, found ${proofCss.join(", ")}.`);
  const proofStylesheet = proofCss.length === 1 ? `/_astro/${proofCss[0]}` : undefined;
  const pageDeps: PageDeps = { api, promotionNotes, ...(devinCheck ? { devinCheck } : {}), shell: async () => new Response(shell), articles: async () => articles, site: SITE, now: options.now ?? (() => new Date()), workdayListed: options.workdayListed ?? WORKDAY_LISTED, ...(proofStylesheet ? { proofStylesheet } : {}) };
  const write = (file: string, text: string): void => {
    const path = join(dist, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };

  // The runs of the working-day benchmark, as the API lists them: one page each, built whether or not the benchmark
  // is listed (WORKDAY_LISTED: the sitemaps and llms.txt).
  const runs = await workdayRunPages(api);
  const { pages, taken } = sitePages(deps.index, [...articles.map((article) => articleHref(article.slug)), ...runs]);
  const packedFamilies = options.packedTwins ?? PACKED_TWINS;
  const buckets: PackedTwin[][] | null = packedFamilies.length > 0 ? Array.from({ length: TWIN_PACKS }, () => []) : null;
  let twins = 0;
  let packed = 0;
  for (const page of pages) {
    const built = await renderPage(page.address, pageDeps);
    if (built.status !== 200) throw new Error(`The page ${page.address} answered ${built.status}.`);
    write(page.file, built.html);
    if (page.twin) {
      if (buckets && isPacked(page.twin.address, packedFamilies)) {
        const parsed = twinAddress(page.twin.address);
        if (!parsed || parsed.address !== page.twin.address || parsed.page !== page.address) {
          throw new Error(`Packed twin address ${page.twin.address} does not round-trip through twinAddress.`);
        }
        const markdown = Buffer.from(built.markdown, "utf8");
        const etag = createHash("sha256").update(markdown).digest("hex").slice(0, 32);
        buckets[packOf(page.twin.address)]!.push({ address: page.twin.address, markdown, etag });
        packed++;
      } else {
        write(page.twin.file, built.markdown);
        twins++;
      }
    }
  }
  let largestPack = 0;
  if (buckets) {
    const generation = v2Generation(deps.meta);
    for (let n = 0; n < TWIN_PACKS; n++) {
      const items = buckets[n]!;
      const file = join(dist, packPath(generation, n));
      const payload = writePack(items);
      if (payload.byteLength > largestPack) largestPack = payload.byteLength;
      if (payload.byteLength >= TWIN_PACK_STOP) {
        throw new Error(`Twin pack ${n} is ${payload.byteLength} bytes (limit ${TWIN_PACK_STOP}): raise TWIN_PACKS.`);
      }
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, payload);
      // Read back every packed twin through the Worker's own readTwin and check bytes and ETag.
      const onDisk = readFileSync(file);
      for (const expected of items) {
        const found = readTwin(onDisk, expected.address);
        if (!found || found.etag !== expected.etag || Buffer.compare(found.markdown, expected.markdown) !== 0) {
          throw new Error(`Twin pack read-back mismatch for ${expected.address} in pack ${n}.`);
        }
      }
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
  write("_headers", headersFile(deps.meta, SITE, articles.filter((article) => article.draft).map((article) => article.slug), options.workdayListed ?? WORKDAY_LISTED));
  return { pages: pages.length, twins, packed, largest_pack: largestPack, sitemaps: sitemaps.size, taken, seconds: (performance.now() - started) / 1000, peak_mb: process.resourceUsage().maxRSS / 1024 };
}
