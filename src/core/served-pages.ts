// The pages the Worker still answers after the switch (docs/design/static-at-deploy.md, section 4): those whose address
// another hostname also has (the home page, /evidence/, /calculator/, the documents), each a file of the build, passed through. The
// pages of entries, providers and models, and the lists /providers/ and /models/, are files Cloudflare serves without the
// Worker (wrangler.jsonc, run_worker_first), and so are the articles: /articles/, each article, their twins, the feed
// and an article's pictures (src/core/articles.ts), and the pages of the working-day benchmark under /benchmarks/
// (src/core/workday-view.ts). Nothing here renders a page or reads the dataset.
import { API_LINKS, MARKDOWN_QUERY, MARKDOWN_QUERY_VALUE, prefersMarkdown } from "./agents.ts";
import { entryHref } from "./format.ts";

type Relation = { href: string; rel: string; type?: string };
/** The pages the Worker passes through, by canonical address, with the relations their Link header names beside the twin and llms.txt. */
export const WORKER_PAGES: ReadonlyMap<string, readonly Relation[]> = new Map<string, readonly Relation[]>([
  ["/", API_LINKS],
  ["/evidence/", []],
  ["/calculator/", []],
  ["/docs/api/", API_LINKS],
  ["/docs/methodology/", []],
  ["/docs/licensing/", []],
  ["/docs/contributing/", []],
  ["/docs/proof/", []],
]);

/**
 * The only folders whose files Cloudflare serves around the Worker (docs/design/dynamic-markdown-twins.md, section 5):
 * the three families of pages, the articles, the pages of the working-day benchmark (/benchmarks/working-day/, its runs
 * and its methodology) and Astro's hashed files. A file outside these folders must be matched by WORKER_FIRST (the
 * build gate in scripts/lib/worker-first.ts enforces this). A product site never has a page under these.
 */
export const FILES_FIRST: readonly string[] = ["/entries/*", "/providers/*", "/models/*", "/articles/*", "/benchmarks/*", "/_astro/*"];

/**
 * What the Worker answers before any file is looked for: `run_worker_first` of wrangler.jsonc, word for word
 * (`tests/served.test.ts` holds the two equal). Every other address is served from a file where there is one, and by
 * the Worker where there is none (`not_found_handling: "none"`).
 */
export const WORKER_FIRST: readonly string[] = [
  "/", "/index.html", "/index.html.md", "/404", "/404.html",
  "/llms.txt", "/robots.txt", "/sitemap*", "/favicon.ico", "/favicon.svg", "/apple-touch-icon.png", "/og.png",
  "/reading-examples.json", "/current.json",
  "/providers", "/models", "/articles", "/entries", "/entry",
  "/api/*", "/_catalog/*", "/.well-known/*",
  "/data", "/data/*", "/docs", "/docs/*", "/evidence", "/evidence/*", "/calculator", "/calculator/*",
  "/site-shell", "/site-shell/*", "/reference-content", "/reference-content/*", "/snapshots", "/snapshots/*",
  "/provimux", "/provimux/*", "/pi-cache-keeper", "/pi-cache-keeper/*", "/teamvssolo", "/teamvssolo/*",
  "/support", "/support/*",
];

let compiledWorkerFirst: readonly RegExp[] | undefined;

/** Whether a WORKER_FIRST pattern matches the path as sent (`*`: any run of characters, `/` included). */
export function workerFirst(pathname: string): boolean {
  compiledWorkerFirst ??= WORKER_FIRST.map(
    (pattern) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`, "s"),
  );
  return compiledWorkerFirst.some((pattern) => pattern.test(pathname));
}

/** What the Worker answers for an address of a page of providers.dev. */
export type PageRoute =
  /** A built file: the page or its twin, in HTML or in markdown. */
  | { file: string; canonical: string; markdown: boolean; negotiated: boolean; links: readonly { href: string; rel: string; type?: string }[] }
  /** The address of a page in its other form, or one that moved: 301, the query kept where `keepQuery`. */
  | { redirect: string; keepQuery: boolean; negotiated: boolean }
  /** No page: 404.html, status 404. */
  | { missing: true; negotiated: boolean };

/**
 * The page at `pathname` as the Worker answers it, from the address alone (and the Accept header and the format query,
 * which choose markdown on the Worker's own pages). The same answers the Worker gave when it rendered the pages:
 * - a page's canonical address: the page, or its markdown for `?format=markdown` or an Accept header that asks for it;
 * - its markdown address (`index.html.md`): the twin;
 * - the same address without its final slash, and `/providers`, `/models`, `/articles`: 301 to it, the query kept;
 * - `/entry?ref={provider}/{model}`: 301 to the entry's page;
 * - anything else: the not-found page.
 */
export function pageRoute(pathname: string, search: URLSearchParams, accept: string | null): PageRoute {
  const byQuery = search.get(MARKDOWN_QUERY) === MARKDOWN_QUERY_VALUE;
  const negotiated = !byQuery;
  if (pathname.replace(/\/+$/, "") === "/entry" && search.get("ref")?.includes("/")) return { redirect: entryHref(search.get("ref")!), keepQuery: false, negotiated: false };
  const links = WORKER_PAGES.get(pathname);
  if (links) {
    const markdown = byQuery || prefersMarkdown(accept);
    return { file: markdown ? `${pathname}index.html.md` : pathname, canonical: pathname, markdown, negotiated, links };
  }
  if (pathname.endsWith("/index.html.md")) {
    const base = pathname.slice(0, -"index.html.md".length);
    if (WORKER_PAGES.has(base)) return { file: pathname, canonical: base, markdown: true, negotiated: false, links: [] };
  }
  const slashed = `${pathname.replace(/\/+$/, "")}/`;
  if (WORKER_PAGES.has(slashed) || slashed === "/providers/" || slashed === "/models/" || slashed === "/articles/") return { redirect: slashed, keepQuery: true, negotiated };
  return { missing: true, negotiated };
}
