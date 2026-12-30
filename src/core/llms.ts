// providers.dev's /llms.txt, made from the data of one publication (src/core/agents.ts writes it). The build writes it
// beside the pages (scripts/build-pages.ts); the Worker passes the built file through.
import { llmsTxt } from "./agents.ts";
import { publishedArticles, type Article } from "./articles.ts";
import { SITE, WORKDAY_LISTED } from "./crawl.ts";
import type { PageData } from "./pages.ts";
import { PI_CACHE_KEEPER } from "./pi-cache-keeper-site.ts";
import { PROVIMUX } from "./provimux-site.ts";
import { runQuery } from "./query.ts";
import { WORKER_PAGES } from "./served-pages.ts";
import { TEAMVSSOLO } from "./teamvssolo-site.ts";

/** The products named at the end of providers.dev's llms.txt, each with its own. */
export const LLMS_PRODUCTS = [
  { name: "Provimux", site: PROVIMUX.site, what: "a self-hosted AI gateway, by providers.dev" },
  { name: "pi-cache-keeper", site: PI_CACHE_KEEPER.site, what: "an extension for Pi that summarizes long chats for less, by reusing the conversation the provider saved" },
  { name: "Team vs Solo", site: TEAMVSSOLO.site, what: "a benchmark of coding models, one model alone against a chief model with workers, by providers.dev" },
] as const;

/**
 * providers.dev's /llms.txt, from the publication that serves it: its meta, and as examples an entry with the newest
 * providers.dev evidence and that entry's model, so that every link of it answers (src/core/agents.ts). The articles
 * are the build's (`articles`, drafts among them, which are not named). The working-day benchmark's pages are named
 * only where it is listed (`workdayListed`, WORKDAY_LISTED of src/core/crawl.ts).
 */
export function llms(data: Pick<PageData, "meta" | "summaries" | "models" | "benchmark">, articles: readonly Article[] = [], workdayListed: boolean = WORKDAY_LISTED): string {
  // An entry reached by API key with the newest providers.dev evidence, whose model has a page of its own.
  // Its markdown is its page's own `.md`: an entry whose `.md` address is another entry's page has none, and is not taken.
  const { data: newest } = runQuery([...data.summaries.values()], { access: ["api"], sort: "verified", order: "desc", limit: 50, offset: 0 });
  const entry = [...newest.filter((one) => one.canonical_id !== null), ...newest.filter((one) => one.canonical_id === null)]
    .find((item) => !data.summaries.has(`${item.ref}.md`)) ?? null;
  const model = entry?.canonical_id ?? data.models.keys().next().value ?? null;
  // The working-day benchmark's runs (the newest first); none of its pages while it is not listed.
  const workdayRuns = workdayListed ? data.benchmark().index : null;
  return llmsTxt({ site: SITE, meta: data.meta, entry, entryMarkdown: null, model, products: LLMS_PRODUCTS, negotiated: [...WORKER_PAGES.keys()], articles: publishedArticles(articles), workdayRuns });
}

export { withoutPublication, withPublication } from "./site.ts";
