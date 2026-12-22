// What search engines and agents' crawlers are told about providers.dev's pages: which address of a page is its
// canonical one, which views of the catalog are kept out of the index, and the sitemaps that list every page.
// The sitemaps are written by the build with the pages (scripts/build-pages.ts), from the same index the pages read, at
// the root of the site; nothing here reads a request's data.
import { ARTICLES, articleHref, publishedArticles, type Article } from "./articles.ts";
import type { Index } from "./entries.ts";
import { entryHref, modelHref, providerHref } from "./format.ts";
import { DOCUMENTS, modelsFor } from "./resources.ts";
import { SITE, SITEMAP_PATH } from "./site.ts";
import { WORKDAY, WORKDAY_DOCUMENT, WORKDAY_METHOD, WORKDAY_RUNS } from "./workday-view.ts";

export { SITE, SITEMAP_PATH };

/** The working-day benchmark's own pages: its newest run, the list of its runs and its methodology. */
const WORKDAY_PAGES: readonly string[] = [WORKDAY, WORKDAY_RUNS, WORKDAY_METHOD];

/** The pages that are not a provider, a model or an entry, at their canonical addresses. */
export const FIXED_PAGES: readonly string[] = [
  "/", "/providers/", "/models/", "/evidence/", "/calculator/", ARTICLES, "/docs/api/",
  // The support document's page is on provimux.providers.dev; the working-day benchmark's methodology is with the benchmark.
  ...DOCUMENTS.filter((name) => name !== "support" && name !== WORKDAY_DOCUMENT).map((name) => `/docs/${name}/`),
  // "How we know": the proof report as a page (src/core/proof-view.ts), made from the API like the lists.
  "/docs/proof/",
  // Built also while no run is published. A run's page is of the data (`runs` of sitemapFiles, `more` of sitePages).
  // Built always; in a sitemap only once WORKDAY_LISTED.
  ...WORKDAY_PAGES,
];

/**
 * Whether the working-day benchmark's pages are listed: in the sitemaps and in /llms.txt, linked from the home page,
 * and open to search engines. On (`true`) once a qualifying benchmark run on released versions is live; when `false`,
 * the pages still build at their addresses with `noindex` (robots meta and `X-Robots-Tag` on `/benchmarks/*`) and are
 * omitted from the sitemaps, /llms.txt and the home page. It is the one switch (the build, src/core/pages.ts,
 * src/core/catalog-view.ts and src/core/llms.ts read it; tests/workday-pages.test.ts builds both states).
 */
export const WORKDAY_LISTED: boolean = true;

/** The fixed pages a sitemap names: all of them, less the working-day benchmark's while it is not listed. */
export const listedFixedPages = (workdayListed: boolean = WORKDAY_LISTED): string[] =>
  FIXED_PAGES.filter((path) => workdayListed || !WORKDAY_PAGES.includes(path));

/** The sitemap of the working-day benchmark's runs; written only when there is one and the benchmark is listed. */
export const BENCHMARKS_SITEMAP = "sitemap-benchmarks.xml";

/** The sitemap of the published articles; written only when there is one. */
export const ARTICLES_SITEMAP = "sitemap-articles.xml";

/** The most addresses in one sitemap of entries (the protocol allows 50,000). */
export const SITEMAP_ENTRIES = 5000;

function xml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function urlset(site: string, paths: readonly string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${paths.map((path) => `<url><loc>${xml(new URL(path, site).toString())}</loc></url>\n`).join("")}</urlset>\n`;
}

/**
 * The sitemaps of a publication, by file name: `sitemap.xml`, the index, names the others, each at the root of the
 * site (a sitemap lists only addresses under its own folder). Every address is the canonical address its page states:
 * the fixed pages, every provider, every canonical model and every entry. No lastmod: the data has no date at which
 * a page last changed. No priority or changefreq. The published articles have a sitemap of their own once there is
 * one, `sitemap-articles.xml`, and there each has a lastmod: an article does say the day its text last changed. A
 * draft is in none. The pages of the working-day benchmark's runs (`runs`) have `sitemap-benchmarks.xml`, once there
 * is a run; its own pages are among the fixed ones. While the benchmark is not listed
 * (`workdayListed`, WORKDAY_LISTED) none of its pages is in a sitemap.
 */
export function sitemapFiles(index: Index, site: string = SITE, leftOut: ReadonlySet<string> = new Set(), articles: readonly Article[] = [], runs: readonly string[] = [], workdayListed: boolean = WORKDAY_LISTED): Map<string, string> {
  // A page that is not built (its address is another page's, src/core/site-files.ts) is not listed.
  const kept = (paths: string[]): string[] => paths.filter((path) => !leftOut.has(path));
  const entries = kept(index.entries.map((summary) => entryHref(summary.ref)));
  // The runs of the working-day benchmark, by their pages' addresses (`runs`): a sitemap of their own once there is one.
  const runPages = workdayListed ? kept([...runs]) : [];
  const files = new Map<string, string>([
    ["sitemap-pages.xml", urlset(site, kept(listedFixedPages(workdayListed)))],
    ...(runPages.length > 0 ? [[BENCHMARKS_SITEMAP, urlset(site, runPages)] as const] : []),
    ["sitemap-providers.xml", urlset(site, kept(index.providers.map((provider) => providerHref(provider.id))))],
    ["sitemap-models.xml", urlset(site, kept(modelsFor(index).map((model) => modelHref(model.id))))],
  ]);
  for (let start = 0, part = 1; start < Math.max(entries.length, 1); start += SITEMAP_ENTRIES, part += 1) {
    files.set(`sitemap-entries-${part}.xml`, urlset(site, entries.slice(start, start + SITEMAP_ENTRIES)));
  }
  const written = publishedArticles(articles).filter((article) => !leftOut.has(articleHref(article.slug)));
  if (written.length > 0) {
    files.set(ARTICLES_SITEMAP, `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${written.map((article) => `<url><loc>${xml(new URL(articleHref(article.slug), site).toString())}</loc><lastmod>${article.updated ?? article.published}</lastmod></url>\n`).join("")}</urlset>\n`);
  }
  const names = [...files.keys()];
  files.set("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${names.map((name) => `<sitemap><loc>${xml(new URL(`/${name}`, site).toString())}</loc></sitemap>\n`).join("")}</sitemapindex>\n`);
  return files;
}
