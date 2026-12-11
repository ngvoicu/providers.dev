// The page and the API say the same (the truth standard, 2026-12-11). For every entry, each of the five safe values its
// page prints (`safe` of its summary) is the value /api/v2/readings/<provider> gives the tools that read providers.dev,
// with the same source and the same date: the context window and the maximum output (`limits`, `limit_notes`), the
// price (`pricing.stamp`), and the two cache lifetimes (the short and the long profile's `rely_on_s` and `stamp`).
//
// One difference is allowed, by rule, and it is labelled where it is: a limit the page leaves Unknown (no source states
// one) that the reading fills from the provider's own model listing, its note's source `listing` and the listing's date
// (src/core/v2/entries.ts). A listing is not a source of a safe value. Nothing else: no entry, provider or source is
// excepted by name. pi.dev is a source of no cache lifetime, on the page or in a profile's stamp. A lifetime the page
// says "No cache" (a 0 stated by a source other than a measurement) is a reading with `cache.support` "no", and back.
//
// Pure: it reads the summaries and the readings it is given. Run by tests/page-api-parity.test.ts over a fixture's
// publication and, where `npm run data` has run, over every entry of the published dataset.
import type { Summary } from "../../src/core/entries.ts";
import type { SafeValue } from "../../src/core/safe.ts";
import type { ReadingJSON } from "../../src/core/v2/contract.ts";

type Reading = ReadingJSON["readings"][number];
export const PARITY_QUANTITIES = ["input_window", "max_output", "price", "cache_short", "cache_long"] as const;
export type ParityQuantity = (typeof PARITY_QUANTITIES)[number];

/** One place where the page and the API differ, in words. */
export interface ParityDifference {
  ref: string;
  quantity: ParityQuantity | "entry";
  page: string;
  api: string;
}

/** A limit the reading fills from the provider's model listing where the page has no safe value: the one difference allowed. */
export interface ListingFallback {
  ref: string;
  quantity: "input_window" | "max_output";
  value: number;
  date: string | null;
}

export interface ParityReport {
  /** The entry readings compared (`entry: true`), one per entry. */
  entries: number;
  /** Per quantity, the entries whose page value and API value are the same, with the same source and date. */
  same: Record<ParityQuantity, number>;
  /** The labelled listing fallbacks, in the order of the readings. */
  listing: ListingFallback[];
  /** The entries the page says "No cache" for, each a reading with cache.support "no". */
  no_cache: number;
  /** Every other difference: none is allowed. */
  differences: ParityDifference[];
}

const said = (value: number | null, source: string | null, date: string | null): string => `${value === null ? "Unknown" : value} (${source ?? "no source"}, ${date ?? "no date"})`;

/** "No cache" on a page: a lifetime of 0 that a source other than a measurement states (src/core/safe-view.ts). */
const noCacheWords = (safe: SafeValue): boolean => safe.value === 0 && safe.source !== null && safe.source !== "measured";

/**
 * Compares every entry reading of `providers` (the `data` of each /api/v2/readings/<provider>) with the summary of the
 * same entry (`summaries`, by ref). An entry with no reading, or a reading with no entry, is a difference.
 */
export function pageApiParity(summaries: ReadonlyMap<string, Pick<Summary, "ref" | "safe">>, providers: readonly ReadingJSON[]): ParityReport {
  const report: ParityReport = { entries: 0, same: { input_window: 0, max_output: 0, price: 0, cache_short: 0, cache_long: 0 }, listing: [], no_cache: 0, differences: [] };
  const differ = (ref: string, quantity: ParityDifference["quantity"], page: string, api: string): void => void report.differences.push({ ref, quantity, page, api });
  const seen = new Set<string>();
  for (const provider of providers) {
    for (const reading of provider.readings) {
      if (!reading.entry) continue;
      const ref = `${reading.provider}/${reading.model}`;
      report.entries += 1;
      seen.add(ref);
      const summary = summaries.get(ref);
      if (!summary) {
        differ(ref, "entry", "no entry", "an entry reading");
        continue;
      }
      compareLimits(report, ref, summary, reading, differ);
      const price = summary.safe.price;
      const stamp = reading.pricing.stamp;
      if (price.source === stamp.source && price.date === stamp.date) report.same.price += 1;
      else differ(ref, "price", `${price.source ?? "no source"}, ${price.date ?? "no date"}`, `pricing.stamp ${stamp.source ?? "no source"}, ${stamp.date ?? "no date"}`);
      compareLifetimes(report, ref, summary, reading, differ);
    }
  }
  for (const ref of summaries.keys()) if (!seen.has(ref)) differ(ref, "entry", "an entry", "no entry reading");
  return report;
}

type Differ = (ref: string, quantity: ParityDifference["quantity"], page: string, api: string) => void;

function compareLimits(report: ParityReport, ref: string, summary: Pick<Summary, "safe">, reading: Reading, differ: Differ): void {
  for (const quantity of ["input_window", "max_output"] as const) {
    const safe = summary.safe[quantity];
    const value = reading.limits[quantity];
    const note = reading.limit_notes[quantity];
    if (safe.value === null && value !== null && note.source === "listing") {
      // The allowed difference, labelled: the page has no safe value, and the reading says where its figure is from.
      report.listing.push({ ref, quantity, value, date: note.date });
      continue;
    }
    const same = safe.value === value && (value === null || (note.source === safe.source && note.date === safe.date && note.at_least === safe.at_least));
    if (same) report.same[quantity] += 1;
    else differ(ref, quantity, said(safe.value, safe.source, safe.date), `limits.${quantity} ${said(value, note.source, note.date)}`);
  }
}

function compareLifetimes(report: ParityReport, ref: string, summary: Pick<Summary, "safe">, reading: Reading, differ: Differ): void {
  const cache = reading.cache;
  let noCache = false;
  for (const [quantity, key] of [["cache_short", "short_profile"], ["cache_long", "long_profile"]] as const) {
    const safe = summary.safe[quantity];
    const id = cache[key];
    const profile = id === null ? undefined : cache.profiles[id];
    const value = profile?.rely_on_s ?? null;
    const stamp = profile?.stamp ?? { source: null, date: null };
    const same = safe.value === value && (value === null || (stamp.source === safe.source && stamp.date === safe.date));
    if (same) report.same[quantity] += 1;
    else differ(ref, quantity, said(safe.value, safe.source, safe.date), `cache.profiles[${JSON.stringify(id)}].rely_on_s ${said(value, stamp.source, stamp.date)}`);
    // pi.dev states no safe lifetime (src/core/safe.ts, layPi): neither the page nor a profile may name it.
    if (safe.source === "pi.dev") differ(ref, quantity, `a lifetime from pi.dev: ${said(safe.value, safe.source, safe.date)}`, "pi.dev is no source of a cache lifetime");
    // "No cache" on the page is a reading that does not cache, and only that.
    if (noCacheWords(safe)) {
      noCache = true;
      if (cache.support !== "no") differ(ref, quantity, `No cache (${safe.source})`, `cache.support ${cache.support}`);
    } else if (cache.support === "no" && safe.value !== null) differ(ref, quantity, said(safe.value, safe.source, safe.date), 'cache.support "no"');
  }
  for (const [id, profile] of Object.entries(cache.profiles)) {
    if (profile.stamp.source === "pi.dev") differ(ref, id === cache.long_profile ? "cache_long" : "cache_short", "no lifetime from pi.dev", `cache.profiles[${JSON.stringify(id)}] stamped pi.dev`);
  }
  if (noCache) report.no_cache += 1;
}
