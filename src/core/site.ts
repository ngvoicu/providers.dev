// Tiny dependency-free site constants and helpers shared by the Worker and build modules
// (docs/design/worker-bundle-reduction.md, section 6.3). Re-exported by crawl.ts, pages.ts and llms.ts.
import type { Meta } from "./schema.ts";

/** The site's one address. The www host and plain http are sent here by the Worker. */
export const SITE = "https://providers.dev";

/** Same introduction on the list, in page metadata, Atom and llms.txt. */
export const ARTICLES_INTRO = "We test how much coding assistants can read, what they remember and what it costs. Each chart names its source. Each article lists all its sources at the end.";

/** A sitemap's address on the site: /sitemap.xml or /sitemap-{name}.xml. */
export const SITEMAP_PATH = /^\/sitemap(-[a-z0-9]+(-\d+)?)?\.xml$/;

/** A temporary failure: crawlers and clients are asked to come back after this many seconds. */
export const RETRY_AFTER_S = 300;

export function isPage(path: string): boolean {
  return path === "/" || path === "/index.html.md" || /^(\/providers|\/models|\/entries|\/entry|\/evidence|\/calculator|\/articles|\/benchmarks|\/docs)(\/|$)/.test(path);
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
