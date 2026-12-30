// The published catalog's entries as the site's lists draw them: each summary by its ref, and its row. The summaries are
// the index's own, in full: what the trimmed rows of the Worker are compared with.
import { join } from "node:path";
import { readBuildMeta, readIndex } from "../scripts/lib/publication.ts";
import type { Summary } from "../src/core/entries.ts";
import type { Today } from "../src/core/format.ts";
import { byProviderAndModel } from "../src/core/query.ts";
import { rowHtml } from "../src/core/render/row.ts";
import { ROOT } from "./helpers.ts";
import { pageText } from "./html-text.ts";

const published = join(ROOT, "data", "published");
const meta = readBuildMeta(published);
export const summaries = new Map(readIndex(published).entries.sort(byProviderAndModel).map((summary) => [summary.ref, summary]));
const today: Today = { date: new Date(`${meta.generated_at.slice(0, 10)}T00:00:00Z`), generated_at: meta.generated_at, stale_after_days: meta.stale_after_days };

/** The row of an entry, or of a copy of its summary as `edit` leaves it. */
export function publishedRow(ref: string, edit: (summary: Summary) => void = () => {}): string {
  const summary = structuredClone(summaries.get(ref)!);
  edit(summary);
  return rowHtml(summary, { today });
}

/** The words of a row's cache lifetime cell. */
export const lifetimeCell = (row: string): string => {
  const at = row.indexOf('<td class="life-col"');
  return pageText(row.slice(at, row.indexOf("</td>", at)));
};
