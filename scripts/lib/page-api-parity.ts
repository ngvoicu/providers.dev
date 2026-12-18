// The page and the API say the same (the truth standard, 2026-12-11). For every entry, each of the five safe values its
// page prints (`safe` of its summary) is the value /api/v3/readings/<provider> gives the tools that read providers.dev,
// with the same source and the same date: the context window and the maximum output (`limits`), the
// price (`price`), and the two cache lifetimes (the short and the long profile's `rely_on_s`, `source`, and `date`).
//
// The price is the same rate by rate, not only by its source and date (scripts/lib/price-parity.ts, RRC-01/02): given
// the publication time, the reading's `price` is, row for row, what the page's own entry compiles to; the page's own
// rules give at every request (batch or not, each service tier, region, context threshold, cache write lifetime, dated
// change) the price the API's tables give; and the figures the rendered entry page prints are the API's at the
// request each stands for. A source and a date alone are not the same price: a rate of 7.5 served as 15 is a difference.
//
// One difference is allowed, by rule, and it is labelled where it is: a limit the page leaves Unknown (no source states
// one) that the reading fills from the provider's own model listing, its source `listing` and the listing's date
// (src/core/v3/entries.ts). A listing is not a source of a safe value. Nothing else: no entry, provider or source is
// excepted by name. pi.dev is a source of no cache lifetime, on the page or in a profile's stamp. A lifetime the page
// says "No cache" (a 0 stated by a source other than a measurement) is a reading with `cache.support` "no", and back.
//
// Pure: it reads the summaries and the readings it is given. Run by tests/page-api-parity.test.ts over a fixture's
// publication and, where `npm run data` has run, over every entry of the published dataset; and by
// `npm run compare:readings` over a built publication.
import type { Summary } from "../../src/core/entries.ts";
import type { SafeValue } from "../../src/core/safe.ts";
import type { ProviderReadingsJSON, ReadingJSON } from "../../src/core/v3/contract.ts";
import type { WithheldJSON } from "../../src/core/v3/internal-contract.ts";
import { expandCache } from "../../src/core/v3/select.ts";
import { checkPrintedValue, withoutWarnings } from "./rendered-values.ts";
import { baseRequest, billingDifference, cacheDifferences, emptyPriceParity, priceValueDifferences, pricingDifferences, renderedPriceDifferences, type PriceParity, type PricePage, type ReadingPricing } from "./price-parity.ts";

export { pageTables, type PriceParity, type PricePage, type ReadingPricing } from "./price-parity.ts";

type Reading = ReadingJSON;
export const PARITY_QUANTITIES = ["input_window", "max_output", "price", "cache_short", "cache_long"] as const;
export type ParityQuantity = (typeof PARITY_QUANTITIES)[number];

/** One place where the page and the API differ, in words. `field` names where, for a price: a row, a request, a figure. */
export interface ParityDifference {
  ref: string;
  quantity: ParityQuantity | "entry";
  page: string;
  api: string;
  field?: string;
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
  /** Rate-by-rate comparisons, with numeric results and nulls counted separately. */
  price: PriceParity;
  /** Every other difference: none is allowed. */
  differences: ParityDifference[];
}

/** What the price is compared with beyond its source and date. Left out: its source and date alone. */
export interface ParityOptions {
  /** The publication time (`generated_at`): the instant the requests are made at. Without it no rate is compared. */
  generatedAt?: string;
  /** Per ref, the `price` (and build-time `withheld`) the page's own entry compiles to (`pageTables`): the reading's must be it, row for row. */
  pricing?: ReadonlyMap<string, ReadingPricing>;
  cache?: ReadonlyMap<string, Reading["cache"]>;
  authored?: ReadonlyMap<string, PricePage["pricing"]>;
  /** Build-time withheld rate explanations per entry ref (`data/published/v3/withheld.json`). */
  withheld?: ReadonlyMap<string, readonly WithheldJSON[]>;
  /** The entry's page as it is rendered (src/core/render/entry.ts), given its reading: its printed figures are read back. */
  page?: (summary: PageSummary, reading: Reading) => string | null;
  markdown?: (summary: PageSummary, reading: Reading, html?: string | null) => string | null;
}

/** A summary as the checks read it: the five safe values, and where it has them, the price the page prints. */
export type PageSummary = Pick<Summary, "ref" | "safe"> & Partial<Omit<PricePage, "ref">>;
const pricedPage = (summary: PageSummary): summary is PageSummary & PricePage =>
  summary.pricing !== undefined && summary.access !== undefined && summary.request_controls !== undefined && summary.price_in !== undefined && summary.price_out !== undefined;

const said = (value: number | null, source: string | null, date: string | null): string => `${value === null ? "Unknown" : value} (${source ?? "no source"}, ${date ?? "no date"})`;

/** "No cache" on a page: a lifetime of 0 that a source other than a measurement states (src/core/safe-view.ts). */
const noCacheWords = (safe: SafeValue): boolean => safe.value === 0 && safe.source !== null && safe.source !== "measured";

/**
 * Compares every entry reading of `providers` (the `data` of each /api/v3/readings/<provider>) with the summary of the
 * same entry (`summaries`, by ref). An entry with no reading, or a reading with no entry, is a difference.
 */
export function pageApiParity(summaries: ReadonlyMap<string, PageSummary>, providers: readonly ProviderReadingsJSON[], options: ParityOptions = {}): ParityReport {
  const report: ParityReport = { entries: 0, same: { input_window: 0, max_output: 0, price: 0, cache_short: 0, cache_long: 0 }, listing: [], no_cache: 0, price: emptyPriceParity(), differences: [] };
  const differ = (ref: string, quantity: ParityDifference["quantity"], page: string, api: string, field?: string): void => void report.differences.push({ ref, quantity, page, api, ...(field ? { field } : {}) });
  const seen = new Set<string>();
  for (const provider of providers) {
    for (const reading of provider.readings) {
      if (reading.listing_only) continue;
      const ref = `${provider.provider}/${reading.model}`;
      report.entries += 1;
      seen.add(ref);
      const summary = summaries.get(ref);
      if (!summary) {
        differ(ref, "entry", "no entry", "an entry reading");
        continue;
      }
      const before = report.differences.length;
      const listing = report.listing.length;
      const html = options.page?.(summary, reading) ?? null;
      const markdown = options.markdown?.(summary, reading, html) ?? null;
      if (options.page && !html) differ(ref, "entry", "missing HTML", "an entry reading");
      if (options.markdown && !markdown) differ(ref, "entry", "missing Markdown", "an entry reading");
      compareLimits(report, ref, summary, reading, differ);
      compareLifetimes(report, ref, summary, reading, differ);
      if (html) {
        const text = withoutWarnings(html);
        for (const quantity of ["input_window", "max_output", "cache_short", "cache_long"] as const) {
          checkPrintedValue(text, markdown, quantity, summary.safe[quantity], reading, (field, printed, expected) => differ(ref, quantity, printed, expected, field));
        }
      }
      const price = summary.safe.price;
      const withheld = options.withheld?.get(ref) ?? options.pricing?.get(ref)?.withheld ?? [];
      const hasRates = (reading.price?.text?.length ?? 0) > 0 || (reading.price?.other?.length ?? 0) > 0;
      const stamp = { source: reading.price?.source ?? null, date: reading.price?.date ?? null };
      if ((hasRates || withheld.length === 0) && (price.source !== stamp.source || price.date !== stamp.date)) {
        differ(ref, "price", `${price.source ?? "no source"}, ${price.date ?? "no date"}`, `price ${stamp.source ?? "no source"}, ${stamp.date ?? "no date"}`);
      }
      comparePrice(report, summary, reading, withheld, options, html, markdown, differ);
      const differences = report.differences.slice(before);
      const fallbacks = report.listing.slice(listing);
      for (const quantity of PARITY_QUANTITIES) {
        if (differences.some((item) => item.quantity === quantity || item.quantity === "entry")) continue;
        if (!fallbacks.some((item) => item.quantity === quantity)) report.same[quantity] += 1;
      }
    }
  }
  for (const ref of summaries.keys()) if (!seen.has(ref)) differ(ref, "entry", "an entry", "no entry reading");
  return report;
}

type Differ = (ref: string, quantity: ParityDifference["quantity"], page: string, api: string, field?: string) => void;

/**
 * The price rate by rate (scripts/lib/price-parity.ts): the reading's price against the page entry's compiled one,
 * the page's rules against the API's tables at every request, and the rendered page's figures against the API's.
 */
function comparePrice(report: ParityReport, summary: PageSummary, reading: Reading, withheld: readonly WithheldJSON[], options: ParityOptions, html: string | null, markdown: string | null, differ: Differ): void {
  const ref = summary.ref;
  const expected = options.pricing?.get(ref);
  if (options.pricing) {
    if (!expected) differ(ref, "price", "no compiled pricing for the entry", "a reading's price", "price");
    else {
      const found = pricingDifferences(expected, { price: reading.price, withheld });
      if (found.length === 0) report.price.tables += 1;
      for (const item of found) differ(ref, "price", item.page, item.api, item.field);
    }
  }
  if (options.generatedAt === undefined || !pricedPage(summary)) return;
  const cache = options.cache?.get(ref);
  if (options.cache && !options.cache.has(ref)) differ(ref, "price", "missing cache decisions", "cache.regimes");
  if (expected && options.cache?.has(ref)) {
    const count = (write: number | null) => void (report.price[write === null ? "null_writes" : "cache_writes"] += 1);
    for (const item of cacheDifferences({ cache, price: expected.price }, reading, baseRequest(summary, options.generatedAt), count)) differ(ref, "price", item.page, item.api, item.field);
  }
  const billing = billingDifference(summary, reading);
  if (billing) differ(ref, "price", billing.page, billing.api, billing.field);
  for (const item of priceValueDifferences(summary, reading, withheld, options.generatedAt, (category, api) => {
    report.price.requests += 1;
    report.price[api === null ? "nulls" : "numeric"][category] += 1;
  })) differ(ref, "price", item.page, item.api, item.field);
  if (!html) return;
  report.price.rendered += 1;
  if (markdown) report.price.markdown += 1;
  const countFigure = (md = false) => void (report.price[md ? "markdown_figures" : "figures"] += 1);
  for (const item of renderedPriceDifferences(html, summary, reading, withheld, options.generatedAt, countFigure, markdown, options.authored?.get(ref))) differ(ref, "price", item.page, item.api, item.field);
}

/**
 * providers.dev withholds the limit on purpose: the statement the page's safe value is from is providers.dev's, marked
 * withheld, with no number. That blank is providers.dev's statement, not a gap: no listing figure may stand for it.
 */
function withheldOnPage(safe: Pick<SafeValue, "value" | "source" | "sources">): boolean {
  const from = safe.sources.find((item) => item.source === safe.source);
  return safe.value === null && safe.source === "providers.dev" && from !== undefined && from.withheld && from.value === null;
}

function compareLimits(report: ParityReport, ref: string, summary: Pick<Summary, "safe">, reading: Reading, differ: Differ): void {
  for (const quantity of ["input_window", "max_output"] as const) {
    const safe = summary.safe[quantity];
    const item = reading.limits?.[quantity];
    const value = item?.value ?? null;
    const source = item?.source ?? null;
    const date = item?.date ?? null;
    const atLeast = item?.at_least === true;
    if (safe.value === null && value !== null && source === "listing" && withheldOnPage(safe)) {
      differ(ref, quantity, `withheld on purpose (${said(safe.value, safe.source, safe.date)})`, `limits.${quantity} ${said(value, source, date)}`);
      continue;
    }
    if (safe.value === null && value !== null && source === "listing") {
      // The allowed difference, labelled: the page has no safe value, and the reading says where its figure is from.
      report.listing.push({ ref, quantity, value, date });
      continue;
    }
    const same = safe.value === value && (value === null || (source === safe.source && date === safe.date && atLeast === safe.at_least));
    if (!same) differ(ref, quantity, said(safe.value, safe.source, safe.date), `limits.${quantity} ${said(value, source, date)}`);
  }
}

function compareLifetimes(report: ParityReport, ref: string, summary: Pick<Summary, "safe">, reading: Reading, differ: Differ): void {
  const cache = expandCache(reading.cache);
  let noCache = false;
  for (const [quantity, key] of [["cache_short", "short_profile"], ["cache_long", "long_profile"]] as const) {
    const safe = summary.safe[quantity];
    const id = cache[key];
    const profile = id === null ? undefined : cache.profiles[id];
    const value = profile?.rely_on_s ?? null;
    const stamp = { source: profile?.source ?? null, date: profile?.date ?? null };
    const noCacheShorthand = cache.support === "no" && noCacheWords(safe) && value === 0;
    const same = noCacheShorthand || (safe.value === value && (value === null || (stamp.source === safe.source && stamp.date === safe.date)));
    if (!same) differ(ref, quantity, said(safe.value, safe.source, safe.date), `cache.profiles[${JSON.stringify(id)}].rely_on_s ${said(value, stamp.source, stamp.date)}`);
    // pi.dev is no source of a value (Pi's catalog is not imported): neither the page nor a profile may name it.
    if (safe.source === "pi.dev") differ(ref, quantity, `a lifetime from pi.dev: ${said(safe.value, safe.source, safe.date)}`, "pi.dev is no source of a cache lifetime");
    // "No cache" on the page is a reading that does not cache, and only that.
    if (noCacheWords(safe)) {
      noCache = true;
      if (cache.support !== "no") differ(ref, quantity, `No cache (${safe.source})`, `cache.support ${cache.support}`);
    } else if (cache.support === "no" && safe.value !== null) differ(ref, quantity, said(safe.value, safe.source, safe.date), 'cache.support "no"');
  }
  for (const [id, profile] of Object.entries(cache.profiles)) {
    if ((profile.source as string | undefined) === "pi.dev") differ(ref, id === cache.long_profile ? "cache_long" : "cache_short", "no lifetime from pi.dev", `cache.profiles[${JSON.stringify(id)}] stamped pi.dev`);
  }
  if (noCache) report.no_cache += 1;
}
