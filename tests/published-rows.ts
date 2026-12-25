// The published catalog's entries as the site's lists draw them: each summary by its ref, and its row.
import { join } from "node:path";
import { readBundle } from "../scripts/lib/bundle-files.ts";
import { fromBundle, summariesOf } from "../src/core/bundle.ts";
import type { Today } from "../src/core/format.ts";
import { rowHtml } from "../src/core/render/row.ts";
import { ROOT } from "./helpers.ts";
import { pageText } from "./html-text.ts";

const full = fromBundle(readBundle(join(ROOT, "data", "published")));
export const summaries = new Map(summariesOf(full).map((summary) => [summary.ref, summary]));
const today: Today = { date: new Date(`${full.meta.generated_at.slice(0, 10)}T00:00:00Z`), generated_at: full.meta.generated_at, stale_after_days: full.meta.stale_after_days };

export const publishedRow = (ref: string): string => rowHtml(summaries.get(ref)!, { today });

/** The words of a row's cache lifetime cell. */
export const lifetimeCell = (row: string): string => {
  const at = row.indexOf('<td class="life-col"');
  return pageText(row.slice(at, row.indexOf("</td>", at)));
};
