// providers.dev's /llms.txt, made from the API of one publication (src/core/agents.ts writes it). The build writes it
// beside the pages (scripts/build-pages.ts); the Worker passes the built file through.
import { llmsTxt } from "./agents.ts";
import { publishedArticles, type Article } from "./articles.ts";
import { SITE, WORKDAY_LISTED } from "./crawl.ts";
import type { Summary } from "./entries.ts";
import { PI_CACHE_KEEPER } from "./pi-cache-keeper-site.ts";
import { PROVIMUX } from "./provimux-site.ts";
import { WORKER_PAGES } from "./served-pages.ts";
import type { CanonicalModel } from "./resources.ts";
import type { Meta } from "./schema.ts";
import { TEAMVSSOLO } from "./teamvssolo-site.ts";
import type { WorkdayBenchmark } from "./workday.ts";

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
export async function llms(api: (path: string) => Promise<Response>, articles: readonly Article[] = [], workdayListed: boolean = WORKDAY_LISTED): Promise<string> {
  const data = async <T>(path: string): Promise<T> => ((await (await api(path)).json()) as { data: T }).data;
  const meta = await data<Meta>("/api/v1/meta");
  // An entry reached by API key with the newest providers.dev evidence, whose model has a page of its own.
  // Its markdown is its page's own `.md`: an entry whose `.md` address is another entry's page has none, and is not taken.
  const entries = await data<Summary[]>("/api/v1/entries?sort=verified&order=desc&access=api&limit=50");
  const twinTaken = async (item: Summary): Promise<boolean> => (await api(`/api/v1/entries/${item.ref.split("/").map(encodeURIComponent).join("/")}.md`)).ok;
  let entry: Summary | undefined;
  for (const item of [...entries.filter((one) => one.canonical_id !== null), ...entries.filter((one) => one.canonical_id === null)]) {
    if (!await twinTaken(item)) { entry = item; break; }
  }
  const model = entry?.canonical_id ?? (await data<CanonicalModel[]>("/api/v1/models?limit=1"))[0]?.id ?? null;
  // The working-day benchmark's runs, as its API lists them (the newest first); none of its pages while it is not listed.
  const workday = workdayListed ? await data<WorkdayBenchmark>("/api/v1/benchmarks/working-day") : null;
  return llmsTxt({ site: SITE, meta, entry: entry ?? null, entryMarkdown: null, model, products: LLMS_PRODUCTS, negotiated: [...WORKER_PAGES.keys()], articles: publishedArticles(articles), workdayRuns: workday?.index ?? null });
}

/**
 * llms.txt as the build stores it: its dataset line without the publication's time, so that the file changes only
 * when the data does. The Worker writes the time back when it passes the file through (withPublication).
 */
export function withoutPublication(text: string, meta: Pick<Meta, "dataset_version" | "generated_at">): string {
  const line = `Dataset ${meta.dataset_version}, published ${meta.generated_at}: `;
  if (!text.includes(line)) throw new Error("llms.txt has no dataset line.");
  return text.replace(line, `Dataset ${meta.dataset_version}: `);
}

/** llms.txt as the Worker answers it: the stored file with the publication's time in its dataset line. */
export function withPublication(text: string, meta: Pick<Meta, "dataset_version" | "generated_at">): string {
  return text.replace(`Dataset ${meta.dataset_version}: `, `Dataset ${meta.dataset_version}, published ${meta.generated_at}: `);
}
