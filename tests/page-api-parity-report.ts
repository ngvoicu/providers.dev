// How the parity tests read a report, and how they change one entry on one side alone.
import { pageApiParity, type ParityDifference, type ParityOptions, type ParityReport } from "../scripts/lib/page-api-parity.ts";
import type { PagePublication } from "../scripts/lib/page-publication.ts";
import type { Summary } from "../src/core/entries.ts";
import type { ReadingJSON } from "../src/core/v3/contract.ts";
import { structuralKey } from "../src/core/v3/select.ts";

export type Reading = ReadingJSON;

/** The report in a few lines, for the log and for a failing assertion's message. */
export const summaryOf = (report: ParityReport): string =>
  `${report.entries} entries; the same on page and API: ${Object.entries(report.same).map(([quantity, count]) => `${quantity} ${count}`).join(", ")}; ` +
  `listing fallbacks ${report.listing.length} limits on ${new Set(report.listing.map((item) => item.ref)).size} entries (${[...new Set(report.listing.map((item) => item.ref))].join(", ") || "none"}); No cache ${report.no_cache}; ` +
  `price rate by rate: ${Object.entries(report.price).map(([key, count]) => `${key} ${JSON.stringify(count)}`).join(", ")}; differences ${report.differences.length}` +
  (report.differences.length ? `: ${report.differences.slice(0, 20).map((item) => `${item.ref} ${item.quantity}${item.field ? ` ${item.field}` : ""}: page ${item.page}, API ${item.api}`).join(" | ")}` : "");

/**
 * The parity of one entry with the reading of `ref` changed (a copy), and the page's summary of it
 * changed where `page` is given: the API changed alone, or the page alone. `options` {} is the check of the source
 * and date alone.
 */
export function changed(data: PagePublication, ref: string, api: (reading: Reading) => void, page?: (summary: Summary) => void, options: ParityOptions = data.options): ParityReport & { found: ParityDifference[] } {
  const summary = data.summaries.get(ref)!;
  const served = data.readings.find((one) => one.provider === summary.provider)!;
  const copy = structuredClone(served.readings.find((one) => !one.listing_only && one.model === summary.model)!);
  api(copy);
  const mine = structuredClone(summary);
  page?.(mine);
  const report = pageApiParity(new Map([[ref, mine]]), [{ ...served, readings: [copy] }], options);
  return { ...report, found: report.differences.filter((item) => item.ref === ref) };
}

export const fields = (found: readonly ParityDifference[]): string[] => found.map((item) => item.field ?? item.quantity);
export const isRow = (when: object, expected: object): boolean => structuralKey(when) === structuralKey(expected);
