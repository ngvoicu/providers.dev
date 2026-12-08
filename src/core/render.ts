// HTML for the entry table and the entry detail view. The same functions render server responses and
// re-render in the browser, so a row looks and reads the same wherever it appears.
import {
  lifetimeSeconds,
  lifetimeSettingPath,
  RETENTION_PROFILES,
  settingsText,
  staleReplacement,
  toolsText,
  type CacheDocumentation,
  type CacheEvaluation,
  type CacheFinding,
  type CacheLifetimeItem,
  type CacheResult,
  type EntryCache,
  type LifetimeProof,
  type ProofClient,
  type RetentionProfile,
} from "./cache.ts";
import type { CatalogRow } from "./catalog-row.ts";
import type { ProviderSummary, Summary } from "./entries.ts";
import { pricingCitationView, type PromotionNote } from "./introductory.ts";
import type { InputWindowMeasurement } from "./limits.ts";
import { conditionText, instantText } from "./conditions.ts";
import type { Condition, PricingRule, RequestControl } from "./policy-contract.ts";
import {
  calculatorHref,
  duration,
  entryHref,
  dayText,
  escapeHtml as e,
  exact,
  introductoryWords,
  isStale,
  modelHref,
  ORIGIN_LABEL,
  ORIGIN_TITLE,
  plural,
  priceDisplayTime,
  shortAge,
  usdUnrounded,
  type Today,
} from "./format.ts";
import { isObject, type Json, type JsonObject } from "./merge.ts";
import type { PiBlock, PiSummary } from "./pi.ts";
import { PI_ACCEPTS_FLAGS, PI_FLAG_GROUPS, PI_FORMAT_WORDS, piFlagGroup, type PiFlagGroup } from "./pi-words.ts";
import { ratesAt, visibleIntroductory, visiblePricingRules, type RateInEffect } from "./price-at.ts";
import type { PricePart, SafeQuantity, SafeValue, SourceValue } from "./safe.ts";
import { blankReason, blankText, lifetimeWords, priceAdditionsNote, priceWarning, QUANTITY_LABEL, safeCompact, sourceName, safeText, safeTitle, safeWarning, span, warnId, wholePriceWarning, windowNote } from "./safe-view.ts";
import { NS, type MeasuredLimit, type MetaPi, type ModelExtension, type Provenance, type PublishedEvidence } from "./schema.ts";

const UNKNOWN = '<span class="unknown" title="The source does not say. Unknown is not zero and not unlimited.">Unknown</span>';
const DASH = '<span class="muted">–</span>';
/** Every entry page has the same rows. These fill a row whose value the source does not give. */
const NOT_APPLICABLE = '<span class="muted" title="This field does not apply to this entry.">Not applicable</span>';
/** A list with nothing in it: a known nothing, not a missing value. */
const muted = (words: string): string => `<span class="muted">${words}</span>`;
const IN_PLAN = '<span class="muted" title="No price per token: the entry is paid for through a plan or subscription, which providers.dev does not list.">In plan</span>';
const ACCESS_LABEL = { api: "API key", subscription: "Subscription", unknown: "Unclassified" } as const;

export function copyButton(value: string, label: string): string {
  return `<button type="button" class="copy" data-copy="${e(value)}" aria-label="Copy ${e(label)}" title="Copy ${e(label)}">Copy</button>`;
}

function dateTag(date: string | null, today: Today): string {
  if (!date) return "";
  return isStale(date, today)
    ? `<span class="stale" title="The newest providers.dev evidence for this entry is from ${e(date)}, more than ${plural(today.stale_after_days, "day")} ago.">${e(date)} · stale</span>`
    : `<span class="muted date" title="Date of the newest providers.dev evidence.">${e(date)}</span>`;
}

/**
 * When providers.dev fetched the pi data a page shows: `meta.pi.snapshot.fetched_at`, the last good import, which moves
 * only when an import brought a change. When the feed was last checked and whether the last import failed are of the
 * publication, not of an entry: they are said on the home page only, in its footer. Each changes with publications
 * whose data is the same, and a page that carried it would differ between two builds of that data
 * (docs/design/static-at-deploy.md, section 1).
 */
export interface PiDates {
  fetched: string | null;
}
export function piDates(meta: MetaPi | undefined): PiDates {
  return { fetched: meta?.snapshot?.fetched_at ? meta.snapshot.fetched_at.slice(0, 10) : null };
}
/**
 * Whether pi's feed was checked again after the fetch: `checked_at` a later instant than `fetched_at`, however spelled.
 * The home page's footer says the check only then: on the fetch itself, checked_at is fetched_at.
 */
export function piRechecked(meta: MetaPi | undefined): boolean {
  const snapshot = meta?.snapshot;
  return snapshot ? Date.parse(snapshot.checked_at) > Date.parse(snapshot.fetched_at) : false;
}
const UTC = (stamp: string): string => `${stamp.slice(0, 10)} ${stamp.slice(11, 16)} UTC`;
function piDatesSaid(meta: MetaPi | undefined): string {
  const snapshot = meta?.snapshot;
  return snapshot ? `Fetched from Pi's catalog ${UTC(snapshot.fetched_at)}.` : "This dataset has no Pi data.";
}

/**
 * The pi.dev mark of an entry pi's catalog also lists (`pi` of a summary): a mark like the models.dev and providers.dev
 * ones beside it, saying what it means in its title, not a link. pi is the last source of each value: where its figure
 * contradicts another source's, the value's warning lists it.
 */
function piMark(pi: PiSummary): string {
  const named = pi.match === "alias" ? `, as ${pi.ref}` : "";
  return `<span class="origin pi" title="${e(`Pi's model catalog (pi.dev) also lists this entry${named}. Imported, not verified by providers.dev. It is the last source of each value.`)}">pi.dev</span>`;
}

/**
 * One line per source with its own date: the models.dev import, the newest providers.dev evidence, and, where pi's
 * catalog lists the entry, the pi.dev mark with the import of pi's catalog (`fetched_at` of `pi.snapshot` in
 * /api/v1/meta: like the models.dev date, it moves only when the data changed). The date is there wherever `pi` is
 * given: in a row and on the entry's own page, the same in both.
 */
function sourcesHtml(entry: Pick<Summary, "origin" | "verified" | "overridden_fields" | "pi">, options: { today: Today; imported?: string; pi?: MetaPi }, inline = false, first = ""): string {
  // `first`: pairs a provider's page puts before the entry's own sources (the vendor's list that names the entry).
  const parts: string[] = first ? [first] : [];
  if (entry.origin !== "added") {
    const date = options.imported ? `<span class="muted date" title="Imported from models.dev on this date.">${e(options.imported)}</span>` : "<span></span>";
    parts.push(`<span class="origin upstream" title="${e(ORIGIN_TITLE.upstream)}">${ORIGIN_LABEL.upstream}</span>${date}`);
  }
  if (entry.origin !== "upstream") {
    const corrected = entry.overridden_fields.length > 0 ? ` Corrected fields: ${entry.overridden_fields.join(", ")}.` : "";
    parts.push(`<span class="origin added" title="${e(ORIGIN_TITLE[entry.origin] + corrected)}">${ORIGIN_LABEL.added}</span>${dateTag(entry.verified, options.today) || "<span></span>"}`);
  }
  if (entry.pi) {
    // Without pi's data in /api/v1/meta there is no date, and the mark ends the list.
    const dates = piDates(options.pi);
    const date = !options.pi || dates.fetched === null ? "" : `<span class="muted date" title="${e(piDatesSaid(options.pi))}">${e(dates.fetched)}</span>`;
    parts.push(`${piMark(entry.pi)}${date}`);
  }
  return `<span class="sources${inline ? " side" : ""}">${parts.join("")}</span>`;
}

/** How a provider's prompt cache is switched on, in plain words. The data and the API keep models.dev's names: implicit, explicit. */
export const CACHE_MODE_WORD = { implicit: "Automatic", explicit: "Manual" } as const;
const CACHE_MODE_TITLE = {
  implicit: "Automatic (implicit): the provider caches the start of a prompt by itself. The request does nothing for it.",
  explicit: "Manual (explicit): nothing is cached unless the request marks what to cache. The mark also picks the lifetime.",
} as const;

// ---- the safe values in a list: `safe` of a summary, as `src/core/safe-view.ts` prints it. The value, compact, and
// the warning where its sources disagree; the exact value is in the hover text and on the entry's page.

const PROFILE_WORD = { short: "Short", long: "Long" } as const;
const PROFILE_TITLE = {
  short: "Short retention: the cache a request gets without asking for a lifetime, or with the provider's shortest setting.",
  long: "Long retention: the cache a request gets when it asks for a longer lifetime.",
} as const;
/** An age as a column heading or in a sentence: "at once" for the control, then "2.5 min", "1 h 15 min", "24 h". */
const ageText = (seconds: number): string => (seconds === 0 ? "at once" : span(seconds));
const LIFETIME_KEY = { short: "cache_short", long: "cache_long" } as const;

/**
 * A safe value in a list's cell. In a column of numbers the warning comes first, so that the numbers stay aligned on
 * the right; in the lines of the cache lifetimes, read from the left, it comes after.
 */
function listValue(entry: Pick<Summary, "ref" | "safe">, quantity: Exclude<SafeQuantity, "price">, href: string, today: Today, after = false): string {
  const safe: SafeValue = entry.safe[quantity];
  const warning = safeWarning(safe, quantity, warnId(entry.ref, quantity), today);
  const value = safe.value === null ? blankText(safe) : `<a class="plain" href="${e(href)}" title="${e(safeTitle(safe))}">${safeCompact(safe)}</a>`;
  return `<span class="safe-cell">${after ? value + warning : warning + value}</span>`;
}

/** The cache lifetimes of an entry in a list: short and long, each on its line, the same two lines for every entry. */
function lifetimeCell(entry: Pick<Summary, "ref" | "safe">, href: string, today: Today): string {
  return `<span class="lifes">${RETENTION_PROFILES.map((profile) => `<span class="life-profile" title="${PROFILE_TITLE[profile]}">${PROFILE_WORD[profile]}</span>${listValue(entry, LIFETIME_KEY[profile], `${href}#cache`, today, true)}`).join("")}</span>`;
}

// ---- results by age: the cells of an item, of an evaluation, and of the evidence page's list of evaluations.
// The ages, counts and percentages are the API's; a cell rounds the percentage to a whole number and the hover text
// has the exact one with the counts.

const columnLabel = (value: number): string => (value < 3600 ? `${value / 60}m` : value % 3600 === 0 ? `${value / 3600}h` : `${value / 60}m`); // 150 -> "2.5m", 4500 -> "75m"
const CONTROL_TITLE = "At once: the prompt sent again immediately. It shows that the prompt was cached at all.";
const level = (result: CacheResult): string => (result.hit_rate_pct === 100 ? "all" : result.hit_rate_pct === 0 ? "none" : result.hit_rate_pct >= 50 ? "most" : "few");
const said = (result: CacheResult): string => `${result.kind === "control" ? "At once" : `After ${ageText(result.age_s)}`}: ${result.hits} of ${result.checks} re-sends served from the cache (${result.hit_rate_pct}%)`;

/**
 * The ages, in seconds, that every table of results by age has a column for, after the control: `cache_ages_s` of
 * /api/v1/meta, as the page read it for this request. A page has no ages of its own.
 */
export type CacheAges = readonly number[];

/** One column of a table of results by age. */
interface Column {
  kind: CacheResult["kind"];
  age_s: number;
}

/** The columns of every table of results by age: the control, then the published ages. */
const columnsOf = (ages: CacheAges): Column[] => [{ kind: "control", age_s: 0 }, ...ages.map((age) => ({ kind: "timed" as const, age_s: age }))];
const inColumn = (results: readonly CacheResult[], column: Column): CacheResult | undefined =>
  results.find((result) => result.kind === column.kind && result.age_s === column.age_s);
/**
 * The ages of the strip: in the column head (`column`), written once so that every row lines up under them, or inside a
 * row (`row`), shown only where the table is stacked and the column head is out of sight.
 */
export const stripHead = (ages: CacheAges, where: "column" | "row"): string =>
  `<span class="heat-strip strip-head${where === "row" ? " in-row" : ""}" aria-hidden="true"><span></span><span class="strip">${columnsOf(ages).map((column) => `<span${column.kind === "control" ? ' class="control"' : ""}>${column.kind === "control" ? "once" : columnLabel(column.age_s)}</span>`).join("")}</span></span>`;

/** What an evaluation's requests asked for: the retention profile, and the request field and value where one was sent. */
type RetentionSetting = Pick<CacheEvaluation, "retention_profile" | "parameter" | "value">;

/** "Short" or "Long 1h": the retention profile, and the value the requests asked for. */
function retentionWord(setting: RetentionSetting): string {
  return `${PROFILE_WORD[setting.retention_profile]}${setting.value ? ` <b>${e(setting.value)}</b>` : ""}`;
}

/** What an evaluation's requests sent, in one sentence. */
function retentionSaid(setting: RetentionSetting): string {
  if (setting.parameter && setting.value) return `${PROFILE_WORD[setting.retention_profile]} retention: the requests sent ${setting.parameter}=${setting.value}.`;
  return setting.retention_profile === "short" ? "Short retention: the requests asked for no lifetime, so this is the provider's default cache." : "Long retention: a request that asks for a longer lifetime.";
}

/** One evaluation as a line of small cells, one per column, with the hit rate in percent (the evidence page). */
export function evaluationStrip(evaluation: RetentionSetting & { results: readonly CacheResult[]; date: string }, ages: CacheAges): string {
  const label = `<span class="strip-label" title="${e(`${retentionSaid(evaluation)} Evaluated on ${evaluation.date}.`)}">${retentionWord(evaluation)}</span>`;
  const cells = columnsOf(ages).map((column) => {
    const result = inColumn(evaluation.results, column);
    const control = column.kind === "control" ? " control" : "";
    if (!result) return `<span class="skip${control}" title="${column.kind === "control" ? "At once" : `After ${ageText(column.age_s)}`}: not checked"></span>`;
    return `<span class="${level(result)}${control}" title="${e(said(result))}">${Math.round(result.hit_rate_pct)}</span>`;
  }).join("");
  return `<span class="heat-strip">${label}<span class="strip">${cells}</span></span>`;
}

export interface RowOptions {
  today: Today;
  /** The date of the models.dev import, shown next to the models.dev source. */
  imported?: string;
  /** pi's catalog as /api/v1/meta describes it (`pi`): its import date is shown next to the pi.dev mark. */
  pi?: MetaPi;
  /** Leave the provider column out (on a provider's own page). */
  hideProvider?: boolean;
  providerNames?: Record<string, string>;
  /**
   * What a provider's page adds to a row from the provider's listing, by entry ref: `note`, lines under the model's id
   * (the plan names a vendor's list attaches); `source`, a source and its date before the entry's own (a vendor's list
   * that names the model); `fill`, the listing's context window and max output of the model, each with the mark of the
   * list it is from, or null where the listing has none. All are HTML made from fields of the listing.
   */
  listed?: Record<string, RowListed>;
}
export interface RowListed { note: string; source: string; fill: { input_window: string | null; max_output: string | null } }

/**
 * A limit in a row: the entry's own safe value; where it has none, what the provider's listing states of the model,
 * with the list's mark (a provider's page only). The entry's own value always comes first. A measured input window is
 * never displaced: where the entry has one, its safe value is that, and the listing states no window for it (API 1.6.1).
 */
function limitCell(entry: Pick<Summary, "ref" | "safe">, quantity: "input_window" | "max_output", href: string, today: Today, listed: RowListed | undefined): string {
  const fill = listed?.fill[quantity] ?? null;
  if (entry.safe[quantity].value === null && fill !== null) return `<span class="safe-cell listed-fill">${fill}</span>`;
  return listValue(entry, quantity, href, today);
}

/** The column names of the entry table. Where the table is stacked, each cell repeats its column's name. */
export const COLUMN = { provider: "Provider", input_window: "Context window", max_output: "Max output", price: "Price in / out", released: "Released", lifetime: "Cache lifetime", source: "Source" } as const;
const WARNED = ` A warning sign marks a value whose sources do not all agree: it opens each source's value.`;

export function tableHead(options: { hideProvider?: boolean; sortable?: boolean; sort?: string; order?: string }): string {
  const column = (key: string | null, label: string, title: string, className = ""): string => {
    const current = key && options.sort === key ? ` aria-sort="${options.order === "desc" ? "descending" : "ascending"}"` : "";
    const inner =
      options.sortable && key
        ? `<button type="button" data-sort="${key}" title="${e(title)} Click to sort.">${label}<span class="arrow" aria-hidden="true"></span></button>`
        : `<span title="${e(title)}">${label}</span>`;
    return `<th scope="col" class="${className}"${current}>${inner}</th>`;
  };
  return `<tr>
${column("name", "Model", "The model's name and its id at this provider.")}
${options.hideProvider ? "" : column("provider", COLUMN.provider, "Who serves it, and how it is reached.")}
${column("input_window", COLUMN.input_window, `The most input one request can carry on this entry, in tokens (safe.input_window). ≥ marks a lower bound, rounded down.${WARNED}`, "num window-col")}
${column("max_output", COLUMN.max_output, `The most tokens one response can hold (safe.max_output). A maximum, not a default.${WARNED}`, "num")}
${column("price_in", COLUMN.price, `Price in US dollars per million tokens, input then output: rows show the base or list price (with any active introductory price underneath), and sorting follows /api/v2/entries effective rates at publication (including active introductory rates and UTC peak/off-peak windows; entries withheld for unsupported conditions sort last). Conditional rates marks an entry whose price changes with context size, service tier, region, date or the time of day: open the entry for those. A subscription is not billed per token within its plan's included usage: it shows the API list price of the same model, marked API price, or In plan where the catalog has no API entry of that model.${WARNED}`, "num mid-only")}
${column("release_date", COLUMN.released, "When the model was released, as models.dev records it. It is the model's date: the same at every provider.", "wide-only")}
${column(null, COLUMN.lifetime, `How long a cached prompt can be relied on (safe.cache_short, safe.cache_long): short, what a request gets without asking for a lifetime; long, what it gets when it asks for a longer one. No safe lifetime: no time at all.${WARNED}`, "life-col")}
${column("verified", COLUMN.source, "Where the entry comes from, with a date per source: the import from models.dev, the newest providers.dev evidence, and the import of Pi's catalog, where Pi lists the entry.")}
</tr>`;
}

export function rowHtml(entry: CatalogRow, options: RowOptions): string {
  const href = entryHref(entry.ref);
  const provider = options.providerNames?.[entry.provider] ?? entry.provider;
  const access = entry.access === "api" ? "" : ` <span class="badge ${entry.access}" title="Access: ${ACCESS_LABEL[entry.access]}">${ACCESS_LABEL[entry.access]}</span>`;
  const status = entry.status ? ` <span class="badge">${e(entry.status)}</span>` : "";
  const listed = options.listed?.[entry.ref];
  return `<tr>
<th scope="row"><a href="${e(href)}">${e(entry.name)}</a>${status}<div class="id"><code>${e(entry.model)}</code>${copyButton(entry.ref, "entry id")}</div>${listed?.note ?? ""}</th>
${options.hideProvider ? "" : `<td class="provider-col" data-label="${COLUMN.provider}"><a class="plain" href="/providers/${e(entry.provider)}/">${e(provider)}</a>${access}</td>`}
<td class="num window-col" data-label="${COLUMN.input_window}">${limitCell(entry, "input_window", `${href}#limits`, options.today, listed)}</td>
<td class="num" data-label="${COLUMN.max_output}">${limitCell(entry, "max_output", `${href}#limits`, options.today, listed)}</td>
<td class="num mid-only" data-label="${COLUMN.price}">${priceCell(entry, priceDisplayTime(options.today), wholePriceWarning(entry.safe.price, warnId(entry.ref, "price"), options.today))}</td>
<td class="wide-only" data-label="${COLUMN.released}">${entry.release_date ? `<span class="muted date">${e(entry.release_date)}</span>` : UNKNOWN}</td>
<td class="life-col" data-label="${COLUMN.lifetime}">${lifetimeCell(entry, href, options.today)}</td>
<td class="nowrap source-col" data-label="${COLUMN.source}">${sourcesHtml(entry, options, false, listed?.source)}</td>
</tr>`;
}

// ---- prices: `pricing` as the API publishes it, the price of `safe.price.source` whole. Nothing here multiplies or
// compares: a multiplier's prices are its `resulting_rates`, and a time rule's name is its `period`. Every price is
// printed with every digit the API states.

const LISTED_PRICE = "The price models.dev lists for this entry. The entry is a subscription; what the listed price bills is not established.";
const OWN_PRICE = "The price the provider documents for this entry itself, on this subscription. Its source is under Price on the entry's page.";

/**
 * A subscription entry billed per use: a price providers.dev declares for the entry, with the provider's page as its
 * evidence (no import makes one). Its 0 is the provider's word that the entry is free, and is printed as Free; any
 * other listed 0 is printed as the source has it, since it can mean free or paid for another way.
 */
const ownPrice = (entry: Pick<Summary, "access" | "pricing">): boolean => entry.access === "subscription" && entry.pricing.billing === "per_use";
const FREE = '<span class="price">Free</span>';

/** The base price of text in a list, input then output, and the warning of the price before it where its sources disagree. */
function priceCell(entry: Pick<Summary, "price_in" | "price_out" | "price_from" | "access" | "pricing">, at: number, warning = ""): string {
  const { price_in: input, price_out: output } = entry;
  const rules = visiblePricingRules(entry.pricing.rules, at);
  const conditional = rules.some((rule) => rule.when !== null || rule.operation === "multiply") || entry.pricing.conditions.length > 0;
  // A list price that follows an introductory price: the day it starts, and the introductory price, a short line each.
  const intro = visibleIntroductory(entry.pricing.introductory, at);
  const introWords = intro ? introductoryWords(intro) : null;
  const introNote = introWords ? `<div class="hint intro-note" title="providers.dev shows the list price that follows an introductory price.">${e(introWords.before)}</div>` : "";
  const conditionNote = introNote + (conditional ? '<div class="hint">Conditional rates</div>' : "");
  const cell = (html: string): string => `<span class="safe-cell">${warning}${html}</span>`;
  // A subscription entry with no API entry of the same model to refer to has no price per token at all.
  if (input === null && output === null) {
    // No price per token for text: a model that makes video or transcribes speech is priced by the second, the image
    // or the minute. The first of its base charges stands in the cell, with its name; the rest are on its page.
    const other = rules.filter((rule) => rule.when === null && rule.operation === "set").sort((a, b) => meterRank(a.meter) - meterRank(b.meter))[0];
    if (other) return `${cell(`<span class="price">${rateHtml(other)}</span>`)}<div class="hint">${e(meterLabel(other.meter))}</div>${conditionNote}`;
    return cell(entry.pricing.billing === "not_applicable" ? IN_PLAN : UNKNOWN) + conditionNote;
  }
  if (ownPrice(entry)) {
    const price = input === 0 && output === 0 ? FREE : `<span class="price">${input === null ? DASH : usdUnrounded(input)} <span class="muted">/</span> ${output === null ? DASH : usdUnrounded(output)}</span>`;
    return `<span class="price-inherited" title="${e(OWN_PRICE)}">${cell(price)}<span class="price-from">Provider's price</span></span>${conditionNote}`;
  }
  // A listed 0 is shown as the source has it. It can mean free, or paid for another way: the page does not decide.
  const price = `<span class="price">${input === null ? DASH : usdUnrounded(input)} <span class="muted">/</span> ${output === null ? DASH : usdUnrounded(output)}</span>`;
  // Two short lines: the price, then whose price it is.
  const from = introWords ? ` ${introWords.from}` : "";
  if (entry.price_from) {
    return `<span class="price-inherited" title="A reference: the API list price of ${e(entry.price_from)}. Within the plan's included usage a subscription is not billed per token; the entry says when it is.">${cell(price)}<span class="price-from">API price${e(from)}</span></span>${conditionNote}`;
  }
  if (entry.access === "subscription") return `<span class="price-inherited" title="${e(LISTED_PRICE)}">${cell(price)}<span class="price-from">Listed price${e(from)}</span></span>${conditionNote}`;
  if (introWords) return `<span class="price-inherited" title="providers.dev's list price, which follows an introductory price.">${cell(price)}<span class="price-from">List price ${e(introWords.from)}</span></span>${conditionNote}`;
  return cell(price) + conditionNote;
}

// A charge is a kind of content and what is charged for it: `text.input`, `audio.cache_read`, `video.output`. The
// text charges come first and are named without their kind, since they are what the page is mostly about.
const CHARGE: Record<string, string> = { input: "Input", output: "Output", reasoning_output: "Reasoning output", cache_read: "Cache read", cache_write: "Cache write", cache_storage: "Cache storage" };
const CONTENT = ["text", "audio", "image", "video"];
const WEB_SEARCH = "web_search";
const METER_ORDER = [...CONTENT.flatMap((content) => Object.keys(CHARGE).map((charge) => `${content}.${charge}`)), WEB_SEARCH];
function meterLabel(meter: string): string {
  if (meter === "*") return "All charges";
  if (meter === WEB_SEARCH) return "Web search";
  const [content = "", charge = ""] = meter.split(".");
  if (!CONTENT.includes(content)) return meter;
  const name = content.charAt(0).toUpperCase() + content.slice(1);
  if (charge === "*") return `All ${content} charges`;
  const label = CHARGE[charge];
  return !label ? meter : content === "text" ? label : `${name} ${label.toLowerCase()}`;
}
const meterRank = (meter: string): number => { const at = METER_ORDER.indexOf(meter); return at === -1 ? METER_ORDER.length : at; };
const PERIOD_LABEL = { peak: "Peak hours", off_peak: "Off-peak hours" } as const;
const APPLIES_TO = { all_usage: "Whole request", above_threshold: "Only the part above the threshold" } as const;

/** "$2 / 1M tokens". */
function rateHtml(rate: Pick<PricingRule, "amount" | "currency" | "unit">): string {
  const amount = rate.currency === "USD" ? usdUnrounded(rate.amount) : `${e(rate.currency ?? "Currency unknown")} ${e(String(rate.amount))}`;
  if (!rate.unit) return `${amount} <span class="muted">· unit unknown</span>`;
  const { name, quantity } = rate.unit;
  const plural = name.endsWith("ch") ? `${name}es` : `${name}s`;
  const per = quantity === null ? `${plural} · quantity unknown` : quantity === 1 ? name : `${quantity === 1000000 ? "1M" : exact(quantity)} ${plural}`;
  return `${amount} <span class="muted">/ ${e(per)}</span>`;
}

/**
 * A cache write price that differs by lifetime only is a base price with a lifetime, not a conditional rate. The same
 * test as `lifetimeKey` (src/core/policies.ts), which gives the summary's `cache_write_lifetimes`; kept here so that
 * the browser's code does not load the build's.
 */
function lifetimeOf(rule: PricingRule): string | null {
  const when = rule.when;
  if (rule.operation !== "set" || when?.kind !== "predicate" || when.op !== "eq") return null;
  if (when.field === "cache.retention_s" && typeof when.value === "number") return duration(when.value);
  return when.field === "cache.retention_value" && typeof when.value === "string" ? when.value : null;
}

/** The part of the price each of the four text charges is, where the sources compare it (`safe.price.differs`). */
const PRICE_PART: Readonly<Record<string, PricePart>> = { "text.input": "input", "text.output": "output", "text.cache_read": "cache_read", "text.cache_write": "cache_write" };

/** A rate in US dollars per million tokens: the unit a line of rates says once, after its amounts. */
const perMillionTokens = (rate: Pick<PricingRule, "currency" | "unit">): boolean => rate.currency === "USD" && rate.unit?.name === "token" && rate.unit.quantity === 1000000;

/** The lifetime a condition names where it is a cache lifetime and nothing else: "30 min", or the provider's own word for it. */
function lifetimeWord(condition: Condition): string | null {
  if (condition.kind !== "predicate" || condition.op !== "eq") return null;
  if (condition.field === "cache.retention_s" && typeof condition.value === "number") return duration(condition.value);
  return condition.field === "cache.retention_value" && typeof condition.value === "string" ? condition.value : null;
}

/**
 * A price set under a condition and a cache lifetime together ("context above 272,000 tokens and cache lifetime 30
 * min") is the price of that lifetime under the condition: the condition without the lifetime, and the lifetime, which
 * the charge is then named with. Anything else is its condition whole. The words move; no rate does.
 */
function underCondition(rule: PricingRule): { when: Condition | null; lifetime: string | null } {
  const when = rule.when;
  if (rule.operation !== "set" || when?.kind !== "all") return { when, lifetime: null };
  const keyed = when.conditions.filter((part) => lifetimeWord(part) !== null);
  const rest = when.conditions.filter((part) => lifetimeWord(part) === null);
  if (keyed.length !== 1 || rest.length === 0) return { when, lifetime: null };
  return { when: rest.length === 1 ? rest[0]! : { kind: "all", conditions: rest }, lifetime: lifetimeWord(keyed[0]!) };
}

/** Where a rule on the date alone stands at the publication time, as `price_at_publication` says it. Null = it says nothing of the rule. */
type DatedState = "now" | "replaced" | "next" | null;

/**
 * One charge and its rate in a line of rates; `lifetime` where the charge is a cache write of one lifetime. `state` is
 * set where the charge carries its own mark: the rules of its condition do not stand alike.
 */
interface RateItem { meter: string; rate: Pick<PricingRule, "amount" | "currency" | "unit">; lifetime: string | null; state?: DatedState }

/**
 * Charges and their rates on one line, each charge named before its rate: "Input $4, Output $15, Cache read $0.20 / 1M
 * tokens". Where every rate is in US dollars per million tokens the unit is said once, after them; otherwise each rate
 * carries its own. `factor` is the multiplier the rates are the result of, said last. The comma between two charges is
 * read out and written in the markdown; in sight, each charge stands in a column of its own. A charge with a `state`
 * carries its mark after its rate ("Input $2 Replaced, Output $8 Applies now"); `state` of the line is the mark of a
 * multiplier's line, after its factor.
 */
function ratesLine(items: readonly RateItem[], factor: number | null, own: boolean, state: DatedState = null): string {
  const compact = items.length > 0 && items.every((item) => perMillionTokens(item.rate));
  const rates = items
    .map((item, at) => {
      const amount = own && item.rate.amount === 0 ? "Free" : compact ? usdUnrounded(item.rate.amount) : rateHtml(item.rate);
      const comma = at < items.length - 1 ? '<span class="sr-only">,</span>' : "";
      // The comma closes the charge: after its mark where it has one, else after its rate.
      const mark = item.state ? ` ${datedMark(item.state, comma)}` : "";
      return `<span class="rate${item.state === "replaced" ? " replaced" : ""}"><span class="rate-charge">${e(meterLabel(item.meter))}${item.lifetime ? ` (${e(item.lifetime)})` : ""}</span> <span class="rate-amount">${amount}${mark ? "" : comma}</span>${mark}</span>`;
    })
    .join("");
  return `<span class="rates-line${state === "replaced" ? " replaced" : ""}">${rates}${compact ? '<span class="rate-unit">/ 1M tokens</span>' : ""}${factor === null ? "" : `<span class="factor" title="The base rates times ${e(String(factor))}.">· × ${e(String(factor))}</span>`}${state ? datedMark(state) : ""}</span>`;
}

/**
 * One condition of the price: what it is, its lines of rates, and what its rates apply to. `state` is where its rules
 * stand at the publication time where they all stand alike; `mixed` where they do not, and each charge carries its own
 * mark in `lines`.
 */
interface PriceCondition { when: Condition | null; rules: PricingRule[]; lines: string; state: DatedState; mixed: boolean }

/**
 * The conditions of the price, in the order of the API: per condition, the charges it sets on one line, then one line
 * per multiplier with the prices it makes of the base rates (`resulting_rates`). A cache write keyed by a lifetime
 * under a condition stands with that condition (`underCondition`). `stateOf` is where a rule on the date alone stands
 * at the publication time. The mark belongs to the charge: where the rules of a condition stand alike the condition
 * has the one mark (`state`); where they do not (one charge of a dated price replaced by a later one, another not),
 * each charge carries its own, and each multiplier's line its own.
 */
function priceConditions(conditional: readonly PricingRule[], own: boolean, stateOf: (rule: PricingRule) => DatedState): PriceCondition[] {
  const groups = new Map<string, { when: Condition | null; rules: { rule: PricingRule; lifetime: string | null }[] }>();
  for (const rule of conditional) {
    const { when, lifetime } = underCondition(rule);
    const key = JSON.stringify(when);
    const group = groups.get(key) ?? { when, rules: [] };
    groups.set(key, group);
    group.rules.push({ rule, lifetime });
  }
  return [...groups.values()].map((group) => {
    const states = new Set(group.rules.map(({ rule }) => stateOf(rule)));
    const mixed = states.size > 1;
    const ownState = (rule: PricingRule): DatedState => (mixed ? stateOf(rule) : null);
    const sets: RateItem[] = group.rules.filter(({ rule }) => rule.operation === "set").map(({ rule, lifetime }) => ({ meter: rule.meter, rate: rule, lifetime, state: ownState(rule) }));
    const scaled = group.rules
      .filter(({ rule }) => rule.operation !== "set")
      .map(({ rule }) =>
        rule.resulting_rates
          ? ratesLine([...rule.resulting_rates].sort((a, b) => meterRank(a.meter) - meterRank(b.meter)).map((rate) => ({ meter: rate.meter, rate, lifetime: null })), rule.amount, own, ownState(rule))
          : // A multiplier with no base rate to scale: the factor and the charges it is on.
            `<span class="rates-line"><span class="rate"><span class="rate-charge">${e(meterLabel(rule.meter))}</span> <span class="rate-amount">× ${e(String(rule.amount))}</span></span>${ownState(rule) ? datedMark(ownState(rule)!) : ""}</span>`,
      );
    return {
      when: group.when,
      rules: group.rules.map(({ rule }) => rule),
      lines: [...(sets.length ? [ratesLine([...sets].sort((a, b) => meterRank(a.meter) - meterRank(b.meter)), null, own)] : []), ...scaled].join(""),
      state: mixed ? null : [...states][0]!,
      mixed,
    };
  });
}

/** The evidence of a price the provider documents: the page and its date in sight, what the note says of it folded under them. */
function priceEvidence(items: readonly PublishedEvidence[]): string {
  return `<ul class="evidence price-evidence">${items
    .map(
      (item) =>
        `<li><span class="badge ${item.kind}">${item.kind}</span> <a href="${e(item.url)}" rel="noopener">${e(shortUrl(item.url))}</a> <span class="muted date">${e(item.date)}</span>${item.note ? `<details class="source-note"><summary>Source note</summary><p class="hint">${e(item.note)}</p></details>` : ""}</li>`,
    )
    .join("")}</ul>`;
}

/**
 * The first sentence of a source's note: up to the first full stop, question or exclamation mark that a space and a
 * capital letter or an opening quotation mark follow. The whole note where it is one sentence.
 */
function firstSentence(note: string): string {
  const end = /[.!?]["”')\]]?(?=\s+["“(]?[A-Z])/.exec(note);
  return end ? note.slice(0, end.index + end[0].length) : note;
}

/** A rate in effect as an item of a line of rates: its charge, and the cache lifetime it is keyed by where it is. */
const inEffectItem = (rate: RateInEffect): RateItem => ({ meter: rate.meter, rate, lifetime: rate.lifetime_s !== null ? duration(rate.lifetime_s) : rate.lifetime_value });

/**
 * The answer of the Price section, before any table: the price of text input and output in effect when the data was
 * published (`price_in`, `price_out`, as the tile has them) and until when (`next_change.at` of
 * `price_at_publication`); whose price it is; where a provider's own price is free, the first sentence of its source's
 * note, which is where the API has the terms of such an offer (who it is free for); then the rate of every charge from
 * that instant (`next_change.rates`); then, for a provider's own price, the page it is from, the whole note folded.
 * Dates for future rate changes and current introductory terms use the publication instant.
 */
function priceAnswer(summary: Summary, providerName: string, today: Today): string {
  const pricing = summary.pricing;
  const own = ownPrice(summary);
  const { price_in: input, price_out: output } = summary;
  const next = summary.price_at_publication.next_change;
  const free = own && input === 0 && output === 0;
  const side = (value: number | null, word: string): string => `<span class="side">${value === null ? DASH : `<span class="amount">${usdUnrounded(value)}</span>`} ${word}</span>`;
  let now: string;
  if (input === null && output === null) {
    // No price per token for text: the first charge in effect, in its own unit, with its name.
    const other = summary.price_at_publication.rates.filter((rate) => rate.lifetime_s === null && rate.lifetime_value === null).sort((a, b) => meterRank(a.meter) - meterRank(b.meter))[0];
    now = other ? `<span class="amount">${rateHtml(other)}</span> <span class="per">${e(meterLabel(other.meter))}</span>` : `<span class="amount none">${pricing.billing === "not_applicable" ? IN_PLAN : UNKNOWN}</span>`;
  } else if (free) now = '<span class="amount">Free</span>';
  else now = `${side(input, "input")}<span class="dot">·</span>${side(output, "output")} <span class="per">per 1M tokens</span>`;
  // A list price that follows an introductory price is the price from a day, which may be after publication.
  const intro = visibleIntroductory(pricing.introductory, priceDisplayTime(today));
  const from = intro ? `<span class="until"><span class="dot">·</span> from <span class="date">${e(dayText(intro.list_from))}</span></span>` : "";
  const until = next ? `<span class="until"><span class="dot">·</span> until <span class="date">${e(instantText(next.at))}</span></span>` : "";
  const introLine = intro ? `<p class="price-whose price-intro">providers.dev's list price from ${e(dayText(intro.list_from))}, after the introductory price: ${introductoryPair(intro)} until ${e(dayText(intro.until))}.</p>` : "";
  // A reference price: whose it is, that the plan's included usage bills nothing per token, then what the source
  // states of the price beyond its rules (`pricing.conditions`: for a subscription, when its tokens are billed).
  const whose = pricing.reference_ref
    ? `<p class="price-whose">API list prices of <a href="${e(entryHref(pricing.reference_ref))}"><code>${e(pricing.reference_ref)}</code></a>, as a reference: within the plan's included usage, this subscription is not billed per token.${pricing.conditions.map((text) => ` ${linkedText(text)}`).join("")}</p>`
    : own
      ? `<p class="price-whose">${e(providerName)}'s own price for this entry</p>`
      : summary.access === "subscription" && pricing.rules !== null
        ? `<p class="price-whose">${e(LISTED_PRICE)}</p>`
        : "";
  // A subscription entry with no price: why there is no API price to count it at.
  const counted = countedLine(summary);
  // What providers.dev adds to the price that the other sources lack, where it is the price's source.
  const ownEvidence = summary.safe.price.sources[0]?.evidence_url ?? null;
  const adds = priceAdditionsNote(summary.safe.price, ownEvidence ? `<a href="${e(ownEvidence)}" rel="noopener">${e(shortUrl(ownEvidence))}</a>` : "");
  // "Free" alone would hide who it is free for. The API has the terms of an offer in the note of its source and
  // nowhere else: its first sentence stands open beside the answer, the whole note stays folded with the source.
  const terms = free
    ? pricing.evidence
        .filter((item) => item.note)
        .slice(0, 1)
        .map((item) => {
          const sentence = firstSentence(item.note!);
          return `<p class="price-terms"><span class="label">From the source:</span> ${e(sentence)}${sentence.length < item.note!.length ? ' <span class="more">…</span>' : ""}</p>`;
        })
        .join("")
    : "";
  const then = next ? `<p class="price-then"><span class="when">Then</span>${ratesLine([...next.rates].sort((a, b) => meterRank(a.meter) - meterRank(b.meter)).map(inEffectItem), null, own)}</p>` : "";
  // The page the provider's own price is from, last: the answer and when it changes come before their source.
  const source = own ? priceEvidence(pricing.evidence.map((item) => ({ ...item, date: item.date ?? "" }))) : "";
  return `<div class="price-answer"><div class="price-now">${now}${from}${until}${wholePriceWarning(summary.safe.price, warnId("answer", "price"), today)}</div>${introLine}${whose}${adds}${counted}${terms}${then}${source}</div>`;
}

/** The introductory price in the answer's words: "$0.75 input · $3.75 output". */
function introductoryPair(intro: NonNullable<Summary["pricing"]["introductory"]>): string {
  if (intro.price_in === null && intro.price_out === null) return "a lower price";
  const side = (value: number | null, word: string): string => `${value === null ? DASH : usdUnrounded(value)} ${word}`;
  return `${side(intro.price_in, "input")} · ${side(intro.price_out, "output")}`;
}

/**
 * Why a subscription entry has no price to count it at (billing not_applicable): the API's statement of it
 * (`api_twin_unknown_reason`). A reference price says whose it is in the line above; an own price is the provider's.
 */
function countedLine(summary: Summary): string {
  if (summary.access !== "subscription" || summary.pricing.billing !== "not_applicable") return "";
  const why = summary.api_twin_unknown_reason;
  return `<p class="price-counted">No API price to count it at: ${e(why ? why.text : UNKNOWN)}</p>`;
}

/** The mark of a dated rate: `Applies now`, `Replaced` or `Next`. `after` is text that closes it (the comma between two charges). */
function datedMark(state: Exclude<DatedState, null>, after = ""): string {
  const [name, title, word] = {
    now: ["now", "A rate on a date that sets a rate in effect at the time this data was published.", "Applies now"],
    replaced: ["past", "A rate on a date that has begun and that a later rate has replaced: no longer what a request pays.", "Replaced"],
    next: ["", "A rate on a date that has not begun: the next change of the rates in effect.", "Next"],
  }[state];
  return `<span class="chip dated${name ? ` ${name}` : ""}" title="${title}">${word}${after}</span>`;
}

/**
 * The price of an entry, read from the answer down. First the answer (`priceAnswer`): the price in effect, until when,
 * whose it is, and the rates that follow. Then one row per charge with its rate in effect at the publication time
 * (`rates` of `price_at_publication`), the same rows on every entry; where a rule on the date alone holds
 * (`date_rules`), the base rate of each charge stands beside it, since the rate in effect is then no longer the base.
 * Then the conditional rates, `pricing.rules` whole, one row per condition: its charges and rates on a line, and what
 * they apply to; a dated condition says whether it applies now (`sets_rate`), has been replaced by a later one (it
 * holds and sets no rate) or is the next change, as the API says it of each of its rules: one mark for the condition
 * where its rules stand alike, else a mark on each charge. Before them, a row for each thing the source states of the
 * price that no rule can say (`pricing.conditions`), in its words, for the rates above as they stand. The warning
 * is on a row where `safe.price.differs` names its part, and on the conditional rates where it names `tiers` or `other`.
 */
function priceSection(summary: Summary, providerName: string, today: Today, rules: readonly PricingRule[]): string {
  const pricing = summary.pricing;
  const price = summary.safe.price;
  const atPublication = summary.price_at_publication;
  const authoredRules = pricing.rules ?? [];
  const visibleDates = new Set(rules.filter(({ when }) => when !== null).map(({ id }) => id));
  const held = new Set(atPublication.date_rules.filter((rule) => rule.holds && visibleDates.has(rule.id)).map((rule) => rule.id));
  const base = held.size ? ratesAt({ ...pricing, rules: authoredRules.filter(({ id }) => !held.has(id)) }, priceDisplayTime(today)) : [];
  const conditional = rules.filter((rule) => (rule.when !== null || (rule.operation === "multiply" && authoredRules.includes(rule))) && lifetimeOf(rule) === null);
  const setting = new Set(atPublication.date_rules.filter((rule) => rule.sets_rate).map((rule) => rule.id));
  const begins = new Set(atPublication.next_change?.begins ?? []);
  // Every entry has the same five rows, the text charges; a charge the source prices beyond them gets a row too
  // (cache storage, and audio, image, video and web search, each in its own unit).
  const meters = [...new Set([...METER_ORDER.slice(0, 5), ...atPublication.rates.map((rate) => rate.meter), ...base.map((rate) => rate.meter)])].sort((a, b) => meterRank(a) - meterRank(b));
  const absent = pricing.billing === "not_applicable" ? IN_PLAN : UNKNOWN;
  const own = ownPrice(summary);
  const amount = (rate: Pick<PricingRule, "amount" | "currency" | "unit">): string => (own && rate.amount === 0 ? FREE : rateHtml(rate));
  const keyed = (rate: string, lifetime: string): string => `${rate} <span class="muted">· ${e(lifetime)} lifetime</span>`;
  const displayRates = (rates: readonly RateInEffect[], meter: string): string[] => rates.filter((rate) => rate.meter === meter)
    .map((rate) => rate.lifetime_s === null && rate.lifetime_value === null ? amount(rate) : keyed(amount(rate), rate.lifetime_s !== null ? duration(rate.lifetime_s) : rate.lifetime_value!));
  const rows = meters
    .map((meter) => {
      const inEffect = displayRates(atPublication.rates, meter);
      const part = PRICE_PART[meter];
      const warning = part ? priceWarning(price, [part], meterLabel(meter), warnId("price", part), today) : "";
      // The base rate, where a dated rule holds: the rate with no condition applied, and the rates keyed by a lifetime.
      const listed = displayRates(base, meter);
      const baseCell = held.size > 0 ? `<td class="num base-rate" data-label="Base rate"><span class="rates">${listed.length ? listed.join("<br>") : absent}</span></td>` : "";
      return `<tr><th scope="row">${e(meterLabel(meter))}</th><td class="num"><span class="safe-cell">${warning}<span class="rates">${inEffect.length ? inEffect.join("<br>") : absent}</span></span></td>${baseCell}</tr>`;
    })
    .join("");
  const baseHead = held.size > 0 ? '<th scope="col" class="num" title="The rate with no condition applied: what the dated rates that apply now have replaced or scaled.">Base rate</th>' : "";

  // One row per condition, in the order of the API: its charges and what each costs when the condition holds.
  // Where a rule on the date alone stands at the publication time: it sets a rate in effect, it holds and a later rule
  // has replaced what it set, or it begins at the next change.
  const stateOf = (rule: PricingRule): DatedState => (setting.has(rule.id) ? "now" : held.has(rule.id) ? "replaced" : begins.has(rule.id) ? "next" : null);
  const changes = priceConditions(conditional, own, stateOf)
    .map((item) => {
      const first = item.rules[0]!;
      const period = item.rules.find((rule) => rule.period !== null)?.period;
      const said = e(item.when ? conditionText(item.when) : "Always");
      // One mark for the condition where its rules stand alike; where they do not, each charge has its own in the line.
      const replaced = item.state === "replaced";
      const state = item.state ? ` ${datedMark(item.state)}` : "";
      const label = period ? `<strong>${PERIOD_LABEL[period]}</strong><div class="hint">${item.when ? said : ""}</div>` : `${said}${state}`;
      const applies = item.rules.every((rule) => rule.applies_to === first.applies_to) && first.applies_to ? APPLIES_TO[first.applies_to] : UNKNOWN;
      // One row group per condition: where the table is stacked, the condition, its rates and what they apply to stay together.
      return `<tbody><tr class="group${replaced ? " replaced" : ""}"><th scope="rowgroup">${label}</th><td class="rates-cell span-row">${item.lines}</td><td class="applies" data-label="Applies to">${applies}</td></tr></tbody>`;
    })
    .join("");
  // What the source states of the price that no rule can say: a row each, for the rates above as they stand.
  const stated = pricing.conditions
    .map((text) => `<tbody><tr class="group"><th scope="rowgroup">${linkedText(text)}</th><td class="rates-cell span-row">The rates above</td><td class="applies" data-label="Applies to">${APPLIES_TO.all_usage}</td></tr></tbody>`)
    .join("");
  const none = pricing.coverage === "complete" ? "No conditional rates." : pricing.billing === "not_applicable" ? "Not applicable: the entry has no price per token." : "No conditional rates recorded.";
  const ratesWarning = priceWarning(price, ["tiers", "other"], "Conditional rates", warnId("price", "rates"), today);
  return `<div class="scroll price-card">${priceAnswer(summary, providerName, today)}<table class="facts pairs stack-phone"><thead><tr><th scope="col">Charge</th><th scope="col" class="num">Rate</th>${baseHead}</tr></thead><tbody>${rows}</tbody></table></div>
<h3 class="with-warning"><span>Conditional rates</span>${ratesWarning}</h3>
<div class="scroll"><table class="facts conditional stack-phone"><thead><tr><th scope="col">Condition</th><th scope="col">Rates</th><th scope="col">Applies to</th></tr></thead>${stated + changes || `<tbody><tr class="empty-row"><td colspan="3" class="muted">${none}</td></tr></tbody>`}</table></div>
<details><summary>Other prices in the source, not shown above (${pricing.unparsed.length})</summary>${pricing.unparsed.length ? `<pre>${e(JSON.stringify(pricing.unparsed, null, 2))}</pre>` : `<p class="muted mt-3">No other prices</p>`}</details>`;
}

function evidenceList(items: PublishedEvidence[]): string {
  return `<ul class="evidence">${items
    .map(
      (item) =>
        `<li><span class="badge ${item.kind}">${item.kind}</span> <a href="${e(item.url)}" rel="noopener">${e(shortUrl(item.url))}</a> <span class="muted date">${e(item.date)}</span>${item.note ? `<div class="hint">${e(item.note)}</div>` : ""}</li>`,
    )
    .join("")}</ul>`;
}

/** Text in words, escaped, with each https address it names written as a link, whole (a page a condition cites). */
function linkedText(text: string): string {
  return e(text).replace(/https:\/\/[^\s)<]*[^\s)<.,;]/g, (url) => `<a href="${url}" rel="noopener">${url.slice("https://".length)}</a>`);
}

function shortUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.length > 46 ? `…${parsed.pathname.slice(-44)}` : parsed.pathname;
    return `${parsed.hostname}${path === "/" ? "" : path}${parsed.hash}`;
  } catch {
    return url;
  }
}

function show(value: Json): string {
  if (typeof value === "number") return exact(value);
  if (typeof value === "string") return e(value);
  return `<code>${e(JSON.stringify(value))}</code>`;
}

function sourceOf(path: string, provenance: Provenance[], origin: ModelExtension["origin"]): string {
  const change = provenance.find((item) => item.path === path || path.startsWith(`${item.path}.`) || item.path.startsWith(`${path}.`));
  if (change) return `<span class="origin modified" title="Corrected by providers.dev. models.dev says: ${e(change.had_upstream ? JSON.stringify(change.upstream) : "nothing")}">providers.dev</span>`;
  if (origin === "added") return '<span class="origin added">providers.dev</span>';
  return '<span class="origin upstream" title="Imported from models.dev. Not independently checked.">models.dev</span>';
}

/** A column's heading in the table of lifetimes, also repeated by each of its cells where the table is stacked. */
const heatLabel = (column: Column): string => (column.kind === "control" ? "At once" : shortAge(column.age_s));

/** One cell of results by age: the hit rate in percent, rounded, with hits/checks under it; the exact rate is in the title. */
function heatCell(result: CacheResult | undefined, column: Column): string {
  const label = ` data-label="${heatLabel(column)}"`;
  if (!result) return `<td class="heat unchecked"${label}><span class="skip" title="${column.kind === "control" ? "At once" : `After ${ageText(column.age_s)}`}: not checked">·</span></td>`;
  return `<td class="heat"${label}><span class="${level(result)}" title="${e(said(result))}">${Math.round(result.hit_rate_pct)}<small>${result.hits}/${result.checks}</small></span></td>`;
}

/** The headings of the age columns, each saying in its hover text what its age is. */
const heatHead = (columns: readonly Column[]): string =>
  columns.map((column) => `<th scope="col" class="age" title="${column.kind === "control" ? CONTROL_TITLE : `The prompt sent again ${ageText(column.age_s)} after it was cached.`}">${heatLabel(column)}</th>`).join("");
/** The cells of one row of results by age, one per column. */
const heatCells = (results: readonly CacheResult[], columns: readonly Column[]): string => columns.map((column) => heatCell(inColumn(results, column), column)).join("");

/** Results at ages without a column, in words. Nothing an evaluation checked is left out of the page. */
function otherAges(results: readonly CacheResult[], columns: readonly Column[]): string {
  const others = results.filter((result) => !columns.some((column) => column.kind === result.kind && column.age_s === result.age_s));
  if (others.length === 0) return "";
  return `Also checked: ${others.map((result) => `${ageText(result.age_s)} ${Math.round(result.hit_rate_pct)}% (${result.hits}/${result.checks})`).join(", ")}`;
}

/**
 * What a measured lifetime rests on, in fixed words: the measured statement of the safe value (`sources` of
 * `safe.cache_short` or `safe.cache_long`), its value, and the first miss of the evaluation it names (`first_miss_s`
 * of that evaluation), so that the sentence is true of one evaluation. Nothing is compared or worked out.
 */
function restsOn(measured: SourceValue, named: CacheEvaluation | undefined): string {
  const value = measured.value ?? 0;
  const miss = named ? named.first_miss_s : measured.below;
  if (value === 0) {
    if (miss === null) return "No tested age up to which every check hit.";
    return miss === 0 ? "A check missed when the prompt was sent again at once." : `A check already missed at ${span(miss)}.`;
  }
  return `Every check hit up to ${span(value)}. ${miss === null ? "No check missed." : `The first miss came at ${span(miss)}.`}`;
}

/** "a", "a and b", "a, b and c". */
const andList = (items: readonly string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/** A lifetime's request setting: the fields its evaluations sent, what the proxy added, and who asked for the lifetime. */
type Setting = Pick<CacheLifetimeItem, "request_settings" | "added_by_proxy" | "parameter" | "asked_by">;

/**
 * A request setting in words, as a row's label gives it, from the whole setting (`request_settings` and
 * `added_by_proxy`): "reasoning medium"; a nested field by its path, "devin.process_model client default (daemon)".
 * The field that asked for the lifetime says who asked ("ttl 1h asked by Provimux", "ttl 1h asked by the client"),
 * another field the proxy added says so. "no request setting" where the requests recorded none.
 */
export function settingWords(setting: Setting): string {
  const lifetimePath = lifetimeSettingPath(setting.parameter)?.join(".") ?? null;
  const added = (path: readonly string[], value: Json): boolean => {
    let at: Json | undefined = setting.added_by_proxy ?? {};
    for (const key of path) at = isObject(at) ? at[key] : undefined;
    return at !== undefined && JSON.stringify(at) === JSON.stringify(value);
  };
  const words = (path: readonly string[], object: JsonObject): string[] =>
    Object.entries(object).flatMap(([key, value]: [string, Json]) => {
      const at = [...path, key];
      if (isObject(value) && Object.keys(value).length > 0) return words(at, value);
      const said = `${at.join(".")} ${typeof value === "string" ? value : JSON.stringify(value)}`;
      if (at.join(".") === lifetimePath && setting.asked_by !== null) return [`${said} asked by ${setting.asked_by === "proxy" ? "Provimux" : "the client"}`];
      return [added(at, value) ? `${said} added by Provimux` : said];
    });
  const all = words([], setting.request_settings ?? {});
  return all.length > 0 ? all.join(", ") : "no request setting";
}

/** The settings of a client's measured items, each once, by groundtruth's `setting_id`: more than one, and its rows name their setting. */
const settingsOfClient = (items: readonly CacheLifetimeItem[], client: string | null): Set<string | null> =>
  new Set(items.filter((item) => item.client === client).map((item) => item.setting_id));

/** The on-time checks an evaluation made at each of some ages, where every one of them had the same number; else null. */
function sameChecks(run: CacheEvaluation, ages: readonly number[]): number | null {
  const counts = new Set(ages.map((age) => run.results.find((result) => result.kind === "timed" && result.age_s === age)?.checks ?? 0));
  return counts.size === 1 ? [...counts][0]! : null;
}
const checksWord = (count: number): string => (count === 1 ? "one check" : `${exact(count)} checks`);
const perAge = (count: number): string => `${checksWord(count)} per age ${count === 1 ? "is" : "are"} not enough`;
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** Why an evaluation is held back (`why_not: "thin"`), in fixed words from its `thin_ages_s` and its results there. */
export function heldBackText(run: CacheEvaluation): string {
  const ages = andList(run.thin_ages_s.map(span));
  const count = sameChecks(run, run.thin_ages_s);
  if (count === null) return `Held back: too few checks were on time at ${ages} to count.`;
  return `Held back: only ${checksWord(count)} ${count === 1 ? "was" : "were"} on time at ${ages}. ${capital(perAge(count))}.`;
}

/** A held-back evaluation whose client and setting have no lifetime, on the band: who, when, and why. */
function heldBackBand(run: CacheEvaluation): string {
  const count = sameChecks(run, run.thin_ages_s);
  return `${e(run.client_label)} was evaluated on ${e(run.date)} and is held back: ${count === null ? "too few checks per age were on time" : perAge(count)}.`;
}

/**
 * What a lifetime's evaluations say of the ages that were not checked, or too thinly, in fixed words: the thin ages
 * after its lifetime (`thin_ages_s`), a documented lifetime not checked (`unchecked_documented_age_s`) and a jump
 * (`unchecked_between_s`). Each sentence once.
 */
export function uncheckedTexts(runs: readonly CacheEvaluation[]): string[] {
  const lines = runs.flatMap((run) => {
    const out: string[] = [];
    if (run.thin_ages_s.length > 0) {
      const count = sameChecks(run, run.thin_ages_s);
      const each = run.thin_ages_s.length > 1 ? " each" : "";
      const had = count === null ? "too few on-time checks" : count === 1 ? `one on-time check${each}` : `${exact(count)} on-time checks${each}`;
      out.push(`${andList(run.thin_ages_s.map(span))} had ${had}, which is not enough to count.`);
    }
    if (run.unchecked_documented_age_s !== null) out.push(`${span(run.unchecked_documented_age_s)} was not checked.`);
    if (run.unchecked_between_s !== null) out.push(`Nothing was checked between ${span(run.unchecked_between_s[0]!)} and ${span(run.unchecked_between_s[1]!)}.`);
    return out;
  });
  return [...new Set(lines)];
}

/** The evaluations held back (`why_not: "thin"`) of a client and setting: newer than the one that stands, where one does. */
const heldBackOf = (evaluations: readonly CacheEvaluation[], profile: RetentionProfile, client: string | null, setting: string | null): CacheEvaluation[] =>
  evaluations.filter((run) => run.why_not === "thin" && run.retention_profile === profile && run.client === client && run.setting_id === setting);

/**
 * A retention profile in the table of cache evaluations: its name, then what its value rests on where a measurement
 * gives it (the measured statement of `safe`: what the checks did, the client and the date), and how many clients and
 * settings were evaluated. With no evaluation, or none that counts, it says so.
 */
function profileRow(profile: RetentionProfile, items: readonly CacheLifetimeItem[], evaluations: readonly CacheEvaluation[], safe: SafeValue, access: Summary["access"], columns: readonly Column[], today: Today, findings: readonly CacheFinding[] = [], proofs: readonly LifetimeProof[] = []): string {
  const measured = safe.source === "measured" ? safe.sources.find((item) => item.source === "measured" && item.value !== null) : undefined;
  const count = `<div class="profile-count">${items.length === 1 ? "1 client and setting" : `${exact(items.length)} clients and settings`}</div>`;
  // An evaluation held back whose client and setting have no lifetime: no evaluation of that setting counts.
  const orphans = evaluations.filter((run) => run.why_not === "thin" && run.retention_profile === profile && !items.some((item) => item.client === run.client && item.setting_id === run.setting_id));
  const held = orphans.map((run) => `<div class="rests-on no-count held-back">${heldBackBand(run)}</div>`).join("");
  const said = findings.map((finding) => findingLine(finding, today)).join("") + proofs.map(proofLine).join("");
  let facts: string;
  if (items.length === 0) facts = held || said ? `<div class="profile-line"><div class="rests">${held || '<div class="rests-on no-count">No evaluation</div>'}${said}</div></div>` : '<span class="muted">No evaluation</span>';
  else if (measured) {
    const named = evaluations.find((run) => run.id === measured.evaluation_id);
    const item = items.find((one) => measured.evaluation_id !== null && one.evaluation_ids.includes(measured.evaluation_id));
    // More than one setting of the client that gives the value: the value is the lowest of them, and says which.
    const settings = item ? settingsOfClient(items.filter((one) => one.chosen), item.client).size : 0;
    const lowest = item && settings > 1 ? ` The lowest of ${exact(settings)} settings: ${e(settingWords(item))}.` : "";
    const date = measured.date === null
      ? "Date unknown"
      : isStale(measured.date, today)
        ? `<span class="stale" title="More than ${plural(today.stale_after_days, "day")} ago.">${e(measured.date)} · stale</span>`
        : `<span class="date">${e(measured.date)}</span>`;
    facts = `<div class="profile-line"><div class="rests"><div class="rests-on">${restsOn(measured, named)}${lowest}</div><div class="rests-by"><span class="rests-source">Measured</span> · ${e(measured.client_label ?? measured.client ?? "Client unknown")} · ${date}</div>${held}${said}</div>${count}</div>`;
  } else {
    // Evaluations, and none of a kind that counts on this entry: the value above is not from them, and why.
    const none = items.some((item) => item.chosen) ? "" : `<div class="rests-on no-count">${noneSetsValue(access)}</div>`;
    facts = `<div class="profile-line">${none || held || said ? `<div class="rests">${none}${held}${said}</div>` : ""}${count}</div>`;
  }
  return `<tbody class="profile"><tr><th scope="rowgroup" title="${PROFILE_TITLE[profile]}">${PROFILE_WORD[profile]} retention</th><td class="profile-facts" colspan="${1 + columns.length}">${facts}</td></tr></tbody>`;
}

/** The short names of the clients in a proof's line; any other client is named by its label. */
const PROOF_CLIENT: Record<string, string> = {
  "claude-code": "Claude Code",
  "codex-cli": "the Codex CLI",
  "devin-cli": "the Devin CLI",
  "muse-code": "Muse Code",
  "antigravity-cli": "the Antigravity CLI",
  pi: "Pi",
  "agent+cliproxyapi": "Pi via Provimux",
  direct: "groundtruth's probe",
  cliproxyapi: "groundtruth's probe via Provimux",
};
/** The size of the prompt an evaluation cached, in words: "24,000-token prompt", or that it is not established. Since 1.29.0. */
export const promptText = (tokens: number | null): string => (tokens === null ? "Prompt size not established" : `${exact(tokens)}-token prompt`);
const proofClient = (client: ProofClient): string => PROOF_CLIENT[client.client] ?? client.client_label;
/** "a, b or c". */
const orList = (items: readonly string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`);

/** groundtruth's ages in a reason ("32.5m", "1h") as the page writes them ("32.5 min", "1 h"). */
const reasonAges = (words: string): string => words.replace(/\b(\d+(?:\.\d+)?)m\b/g, "$1 min").replace(/\b(\d+(?:\.\d+)?)h\b/g, "$1 h");

/**
 * One run's own reasons (its `proof`, since 1.29.0) in plain words, each once, in a fixed order: who sent it, when and
 * through what, what was recorded, the prompt size, the counting rules, then the newer run that replaces it (`stale`,
 * its `replaced_by`). A missing client is about the lifetime, not the run: its line says it, and no row repeats it. A
 * code the site does not know is given as it is.
 */
export function runReasons(reasons: readonly string[]): string[] {
  const said = new Map<number, Set<string>>();
  const say = (rank: number, text: string): void => void (said.get(rank) ?? said.set(rank, new Set()).get(rank)!).add(text);
  for (const reason of reasons) {
    const at = reason.indexOf(":");
    const code = at < 0 ? reason : reason.slice(0, at);
    const words = at < 0 ? "" : reason.slice(at + 1).trim();
    switch (code) {
      case "client_missing":
        break;
      case "not_a_client_people_use":
        say(0, "sent by groundtruth's probe (no client people use)");
        break;
      case "not_measured":
        say(0, "not measured");
        break;
      case "before_2026-11-24":
        say(1, "measured before 24 November 2026");
        break;
      case "old_gateway":
        say(2, "through a gateway older than Provimux 8.1.8");
        break;
      case "versions_not_recorded":
        say(3, "versions not recorded");
        break;
      case "size_not_recorded":
        say(4, "prompt size not recorded");
        break;
      case "size_not_established":
        say(4, "prompt size not established");
        break;
      case "size_below_realistic": {
        const bar = /the bar is ([\d,]+)/.exec(words)?.[1];
        say(5, bar ? `a prompt below ${bar} tokens` : "a prompt below the realistic size");
        break;
      }
      case "size_above_realistic": {
        const bar = /the bar is ([\d,]+)/.exec(words)?.[1];
        say(5, bar ? `a prompt above ${bar} tokens` : "a prompt above the realistic size");
        break;
      }
      case "stopped_at_cold_control":
        say(6, "a control that was not warm (no sample primed)");
        break;
      case "counting_rules":
        say(6, "held back by the counting rules");
        break;
      case "not_standing":
        say(6, words === "another run of its setting gives the value" ? "another evaluation of its setting gives the value" : words || "not the evaluation that gives its setting's value");
        break;
      case "thin_ages":
        say(7, "too few checks at some ages");
        break;
      case "ages_jump":
        say(8, words ? reasonAges(words) : "a jump between the ages checked");
        break;
      case "documented_age_unchecked":
        say(9, words ? `${reasonAges(words)} not checked` : "a documented lifetime not checked");
        break;
      case "documented_ages_missing":
        say(9, words ? reasonAges(words.replace(/\s*\(.*\)\s*$/, "")) : "a documented lifetime not checked with the age after it");
        break;
      case "stale": {
        const by = staleReplacement([reason]);
        say(11, by ? `replaced by the newer run ${by}` : "replaced by a newer run");
        break;
      }
      default:
        say(12, reason);
    }
  }
  return [...said.entries()].sort(([a], [b]) => a - b).flatMap(([, texts]) => [...texts]);
}

/**
 * Whether one measured value of a retention is proven, on one plain line (`proofs` of the entry's lifetime record,
 * since 1.29.0): the lifetime asked, then proven with the clients that show it, or not proven with the clients people
 * use that have no run meeting the bar. What one run lacks is on that run's row (`runLabel`), never here. The bar is
 * said once, in the methodology. Nothing is decided here.
 */
function proofLine(proof: LifetimeProof): string {
  const seconds = proof.value === null ? undefined : lifetimeSeconds(proof.value);
  const asked = proof.value === null ? "No lifetime asked" : `${seconds === undefined ? proof.value : span(seconds)} asked`;
  const head = `<span class="proof-mark ${proof.met ? "proven" : "unproven"}">${proof.met ? "Proven" : "Not proven"}</span> · ${e(asked)}`;
  const text = proof.met
    ? `measured by the bar through ${andList(proof.clients_present.map(proofClient))}`
    : proof.clients_missing.length > 0
      ? `not yet measured by the bar through ${andList(proof.clients_missing.map(proofClient))}`
      : "no evaluation of it meets the bar";
  const none = proof.not_applicable.length > 0 ? ` (not asked of ${orList(proof.not_applicable.map((item) => `${proofClient(item)}: ${item.why}`))})` : "";
  return `<div class="proof-line" title="The bar a value must meet to be proven is in the methodology. Each evaluation below says whether it meets it.">${head}: ${e(text + none)}.</div>`;
}

/**
 * One run's own label, as the measurements file gives it (`proof` of the evaluation, since 1.29.0): it meets the bar,
 * or it does not and why, in its own reasons. A run whose only reason is a client the lifetime lacks says so without
 * naming that client: the lifetime's line names it. No label where the file states none.
 */
function runLabel(run: CacheEvaluation): string {
  if (!run.proof) return "";
  if (run.proof.met) return '<div class="run-proof"><span class="proof-mark proven">Meets the bar</span></div>';
  const own = runReasons(run.proof.reasons);
  const why = own.length > 0 ? own.join(", ") : "This run meets the individual requirements. Another required client still lacks a qualifying run.";
  return `<div class="run-proof"><span class="proof-mark unproven">Doesn't meet the bar</span>: ${e(why)}</div>`;
}

/**
 * A finding of the measurements file in a retention's band, under what its value rests on (`findings` of the entry's
 * cache, since 1.14.0): its words, then the runs it rests on, each with its date and raw result. A client whose runs
 * reported no cached token measured nothing and sets no value; a lifetime the provider serves is shown by its runs.
 */
function findingLine(finding: CacheFinding, today: Today): string {
  const runs = finding.runs.map((run) => {
    const date = isStale(run.date, today) ? `<span class="stale" title="More than ${plural(today.stale_after_days, "day")} ago.">${e(run.date)} · stale</span>` : `<span class="date">${e(run.date)}</span>`;
    return `<a href="${e(run.source)}" rel="noopener" title="The raw result of ${e(run.id)}."><code>${e(run.id)}</code></a> ${date}`;
  }).join(" · ");
  const said = finding.kind === "no_cached_tokens"
    ? `${e(finding.text)} on any reply: ${finding.runs.length === 1 ? "its run measured" : `its ${exact(finding.runs.length)} runs measured`} nothing, and it sets no value.`
    : `${e(finding.text)}.`;
  const by = finding.kind === "no_cached_tokens" ? (finding.runs.length === 1 ? "Run" : "Runs") : `Shown by ${plural(finding.runs.length, "evaluation")}`;
  return `<div class="rests-finding ${finding.kind === "no_cached_tokens" ? "no-cache" : "served"}"><div class="finding-text">${said}</div><div class="rests-by">${by}: ${runs}</div></div>`;
}

/**
 * The lifetime one client held, and the date of its newest evaluation: the first cell of each lifetime. Where a newer
 * evaluation of the same client and setting is held back, it says so under the date: the lifetime is the older one's.
 */
function lifetimeHead(item: CacheLifetimeItem, newer: readonly CacheEvaluation[], today: Today): string {
  const date = item.date === null
    ? '<span class="muted date">Date unknown</span>'
    : isStale(item.date, today)
      ? `<span class="stale" title="The newest evaluation, more than ${plural(today.stale_after_days, "day")} ago.">${e(item.date)} · stale</span>`
      : `<span class="muted date" title="The date of the newest evaluation.">${e(item.date)}</span>`;
  const held = newer.map((run) => `<span class="hint held-back">A newer evaluation of ${e(run.date)} is held back.</span>`).join("");
  return `<td class="life" data-label="Lifetime"><span class="life-value" title="${exact(item.lifetime_s)} s: the oldest age through which every check hit.">${lifetimeWords(item.lifetime_s)}</span>${date}${held}</td>`;
}

/**
 * Where the proxy, not the client, asked for an evaluation's lifetime (`asked_by: "proxy"`), in words: "Provimux asked for
 * 1 h". Null where the client asked for it or none was asked for. The proxies of the evaluations are Provimux.
 */
export function proxyAskedText(run: Pick<CacheEvaluation, "parameter" | "value" | "asked_by">): string | null {
  if (run.asked_by !== "proxy" || run.value === null) return null;
  const seconds = lifetimeSeconds(run.value);
  return `Provimux asked for ${seconds === undefined ? run.value : span(seconds)}`;
}

const HELD_BACK_TITLE = "An age counts only with enough on-time checks. This evaluation has too few at its youngest ages, so it gives no lifetime, not 0. The methodology says how many.";
const PROXY_ASKED_TITLE = "The client sent no lifetime; Provimux, which the requests went through, asked the provider for this one. The evaluation is filed by the lifetime that reached the provider.";

/** The note of an evaluation, on a row of its own under the evaluation, as wide as the table. */
const noteRow = (run: CacheEvaluation, columns: readonly Column[]): string =>
  run.note ? `<tr class="run-text"><td colspan="${2 + columns.length}"><p class="run-note"><b>Note</b> ${e(run.note)}</p></td></tr>` : "";

/**
 * One evaluation under its lifetime: the run, its settings, the raw result, and its own results by age; then its note,
 * on a row of its own. Both are out of sight until the lifetime is opened; an evaluation in no lifetime is always shown.
 */
function runRow(run: CacheEvaluation, today: Today, columns: readonly Column[]): string {
  const settings = settingsText(run.request_settings);
  const other = otherAges(run.results, columns);
  const date = isStale(run.date, today) ? `<span class="stale" title="Evaluated more than ${plural(today.stale_after_days, "day")} ago.">${e(run.date)} · stale</span>` : `<span class="muted date" title="The date of this evaluation.">${e(run.date)}</span>`;
  const proxy = proxyAskedText(run);
  // An evaluation held back says why, in its own line: it is "Held back", never "Not counted".
  const held = run.why_not === "thin" ? `<div class="held-back" title="${HELD_BACK_TITLE}">${e(heldBackText(run))}</div>` : "";
  return `<tr class="run"><td class="run-head" colspan="2"><code>${e(run.id)}</code> ${date}${held}${runLabel(run)}<div class="hint">${e(run.route_label)} · ${e(toolsText(run.tools))} · ${e(promptText(run.prompt_tokens))}${settings ? ` · <code>${e(settings)}</code>` : ""}${proxy ? ` · <span title="${PROXY_ASKED_TITLE}">${e(proxy)}</span>` : ""}${other ? ` · ${e(other)}` : ""}</div><a href="${e(run.source)}" rel="noopener">Raw result</a></td>${heatCells(run.results, columns)}</tr>${noteRow(run, columns)}`;
}

/**
 * Why no evaluation of a retention profile sets its value, in one line: on an entry not reached by login only plain
 * requests sent straight to the provider can (`kindOrder`), and the profile has none. The page applies no rule: it
 * says this only where the API marks no item `chosen`.
 */
function noneSetsValue(access: Summary["access"]): string {
  if (access === "subscription") return "No evaluation is of a kind that sets the value on this entry";
  return `No evaluation sets the value: on ${access === "api" ? "an API-key entry" : "an entry of unknown access"} only requests sent straight to the provider do, and none was made`;
}

/**
 * What sets a value instead of an evaluation shown for comparison, in one line: the client of the measured statement
 * of the safe value ("The value above comes from OpenAI's Codex CLI"), else the source the value comes from.
 */
function valueFrom(safe: SafeValue, what: string, today: Today): string {
  const measured = safe.source === "measured" ? safe.sources.find((item) => item.source === "measured" && item.value !== null) : undefined;
  if (measured) return `${what} above comes from ${e(measured.client_label ?? measured.client ?? "a client whose name is not recorded")}`;
  if (safe.source === null) return `${what} above is Unknown: no source states one`;
  const stated = safe.sources.find((item) => item.source === safe.source);
  return `${what} above comes from ${e(sourceName(safe.source, stated?.evidence_url ?? null, today))}`;
}

const SETS_VALUE = '<span class="chip counted" title="The evaluation that gives the value above: of the kind of client that counts on this entry, the lowest lifetime. The methodology says which kind counts.">Sets the value</span>';
const COUNTS_TOO = '<span class="chip counted" title="Of the kind of client that counts on this entry, and not the one that gives the value: the lowest lifetime of that kind is the value. The methodology says which kind counts.">Counts too</span>';
const FOR_COMPARISON = '<span class="chip not-counted" title="Published for comparison: on this entry another kind of client sets the value. The methodology says which kind counts.">For comparison</span>';
const FOR_COMPARISON_LIMIT = '<span class="chip not-counted" title="Published for comparison: on this entry another kind of client sets the context window. The methodology says which kind counts.">For comparison</span>';

/** What a row of a retention profile is told: the evaluation that gives its value, and what sets it, for those that do not. */
interface ProfileValue {
  /** The id of the evaluation the measured statement names (`evaluation_id`). Null where none does. */
  named: string | null;
  /** The line under an evaluation shown for comparison. */
  from: string;
}

/**
 * The lifetime one client held with one request setting, on one row: the lifetime and its date, the client and whether
 * it counts (`chosen`), the setting where one was sent, the first miss and the checks, and its results by age. The row
 * opens onto the rest, out of sight until then: the ages it was tested from and those without a column, then each
 * evaluation with its settings, raw result, own results by age and note.
 */
function itemRows(item: CacheLifetimeItem, siblings: readonly CacheLifetimeItem[], evaluations: readonly CacheEvaluation[], value: ProfileValue, today: Today, columns: readonly Column[]): string {
  const runs = item.evaluation_ids.flatMap((id) => evaluations.filter((run) => run.id === id));
  // A client with more than one setting in the profile: each of its rows names its setting.
  const setting = settingsOfClient(siblings, item.client).size > 1 ? ` <span class="setting">· ${e(settingWords(item))}</span>` : "";
  const unchecked = uncheckedTexts(runs).map((line) => `<div class="hint unchecked-ages">${e(line)}</div>`).join("");
  const newer = heldBackOf(evaluations, item.retention_profile, item.client, item.setting_id);
  const proxy = proxyAskedText(item);
  const sent = !(item.parameter && item.value) ? "" : proxy
    ? `<span title="${PROXY_ASKED_TITLE}">${e(proxy)}: <code>${e(item.parameter)}=${e(item.value)}</code></span>`
    : `Sent <code>${e(item.parameter)}=${e(item.value)}</code>`;
  const miss = item.first_miss_s === null ? "No miss" : `First miss ${ageText(item.first_miss_s)}`;
  const checks = `<span title="Re-sends served from the cache, of those made, the control included.">${exact(item.hits)} of ${exact(item.checks)} checks hit</span>`;
  const other = item.results ? otherAges(item.results, columns) : "";
  const more = [sent ? "" : "No lifetime asked for", item.tested_from_s === null ? "No timed check" : `Tested from ${span(item.tested_from_s)}`, e(other)].filter(Boolean).join(" · ");
  const notes = runs.filter((run) => run.note).length;
  const opens = `${plural(item.evaluations, "evaluation")} · ${notes === 0 ? "" : notes === 1 ? "note and " : "notes and "}raw result${runs.length > 1 ? "s" : ""}`;
  const chip = !item.chosen ? FOR_COMPARISON : value.named !== null && item.evaluation_ids.includes(value.named) ? SETS_VALUE : COUNTS_TOO;
  const from = item.chosen ? "" : `<div class="hint value-from">${value.from}</div>`;
  const what = `<strong class="client">${e(item.client_label ?? item.client ?? "")}</strong>${setting} ${chip}${from}<div class="hint">${[sent, miss, checks].filter(Boolean).join(" · ")}</div>${unchecked}<details class="runs"><summary>${opens}</summary></details>`;
  const results = item.results ?? [];
  return `<tbody class="item measured${item.chosen ? " counted" : " not-counted"}"><tr>${lifetimeHead(item, newer, today)}<td class="through" data-label="Client">${what}</td>${heatCells(results, columns)}</tr><tr class="run-more"><td colspan="${2 + columns.length}">${more}</td></tr>${runs.map((run) => runRow(run, today, columns)).join("")}</tbody>`;
}

/**
 * The cache evaluations of an entry, one table for all. Per retention profile: first what its value rests on, where a
 * measurement gives it; then the lifetime each client held with each request setting, one short row each, those that
 * feed the value (`chosen`) first, the one the measured statement names marked Sets the value and the others of its
 * kind Counts too, then the others marked For comparison, with what sets the value instead, and drawn quieter. A row opens
 * onto its evaluations, their notes and raw results. Both profiles on every entry. The age columns are the published
 * ones (`cache_ages_s` of /api/v1/meta). What the ages and the cells are is said to a screen reader by the heading over
 * the ages, and in sight by the legend under the table: one sample cell and its words.
 */
function evaluationsTable(cache: EntryCache, safe: Record<RetentionProfile, SafeValue>, access: Summary["access"], today: Today, ages: CacheAges): string {
  const record = cache.lifetime;
  const columns = columnsOf(ages);
  const body = RETENTION_PROFILES.map((profile) => {
    const measured = record.lifetimes.filter((item) => item.retention_profile === profile && item.basis === "measured");
    const ordered = [...measured.filter((item) => item.chosen), ...measured.filter((item) => !item.chosen)];
    const named = safe[profile].source === "measured" ? (safe[profile].sources.find((item) => item.source === "measured")?.evaluation_id ?? null) : null;
    const value: ProfileValue = { named, from: valueFrom(safe[profile], "The value", today) };
    const findings = cache.findings.filter((finding) => finding.retention_profile === profile);
    const proofs = record.proofs.filter((proof) => proof.retention_profile === profile);
    return profileRow(profile, ordered, cache.evaluations, safe[profile], access, columns, today, findings, proofs) + ordered.map((item) => itemRows(item, measured, cache.evaluations, value, today, columns)).join("");
  }).join("");
  // An evaluation that is in no lifetime (no timed result, and a control that hit) is still on the page.
  const named = new Set(record.lifetimes.flatMap((item) => item.evaluation_ids));
  const others = cache.evaluations.filter((run) => !named.has(run.id));
  const rest = others.length
    ? `<tbody class="profile"><tr><th scope="rowgroup">Other evaluations</th><td class="profile-facts" colspan="${1 + columns.length}"><span class="muted">In no lifetime</span></td></tr></tbody><tbody class="item others">${others.map((run) => runRow(run, today, columns)).join("")}</tbody>`
    : "";
  return `<div class="scroll"><table class="facts heat lifetimes stack-tablet"><caption class="sr-only">The cache evaluations of this entry, by retention</caption><thead><tr><th scope="col" rowspan="2">Lifetime</th><th scope="col" rowspan="2">Client</th><th scope="colgroup" colspan="${columns.length}" class="span"><span class="sr-only">Time since the prompt was cached · served from the cache, in percent, with hits/checks</span></th></tr><tr>${heatHead(columns)}</tr></thead>${body}${rest}</table></div>
<p class="legend"><span class="legend-head"><span class="heat-key most" aria-hidden="true">67<small>2/3</small></span> Checks served from the cache, in percent and as hits/checks, by time since the prompt was cached</span><span><span class="heat-key all">100</span> All</span><span><span class="heat-key most">67</span> Half or more</span><span><span class="heat-key few">33</span> Fewer</span><span><span class="heat-key none">0</span> None</span><span><span class="heat-key skip">·</span> Not checked at that age</span><span><a href="/docs/methodology/#evaluations">Methodology</a></span></p>`;
}

/** A JSON Pointer into the request body as the field a developer writes: /cache_control/ttl -> cache_control.ttl. */
const dotted = (pointer: string): string => pointer.replace(/^\//, "").split("/").map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~")).join(".");
const fieldOf = (binding: { location: string; path: string }): string => (binding.location === "body" ? dotted(binding.path) : binding.path);
const BINDING_PLACE = { body: "Request body", header: "Request header", query: "Query string" } as const;
const BINDING_SCOPE = { content_block: ", on a content block", request: ", top level" } as const;
const jsonText = (value: Json): string => (typeof value === "string" ? value : JSON.stringify(value));
const CONTROL_LABEL: Record<string, string> = { "cache.retention": "Cache retention", service_tier: "Service tier" };

/**
 * What a request can set, one row per control. The same columns on every entry: a control nobody documented says
 * Unknown in each of them. The sources of the rows are named under the table.
 */
function requestControlTable(controls: RequestControl[]): string {
  const rows = controls.map((control) => {
    const support = { supported: "Supported", unsupported: "Unsupported", unknown: UNKNOWN }[control.support];
    const absent = control.support === "unsupported" ? NOT_APPLICABLE : UNKNOWN;
    const bindings = control.bindings?.map((binding) => `<code>${e(fieldOf(binding))}</code><div class="hint">${BINDING_PLACE[binding.location]}${binding.location === "body" && binding.scope ? BINDING_SCOPE[binding.scope] : ""}</div>`).join("") || absent;
    const options = control.options?.map((option) => {
      const profile = option.attributes?.profile;
      const name = profile === "short" ? "Short: " : profile === "long" ? "Long: " : "";
      const value = option.value === null ? "leave the field out" : `<code>${e(jsonText(option.value))}</code>`;
      // The exact fields an option is sent with, where they are more than the field itself: a companion field or header.
      const sent = (option.settings ?? []).length > 1 ? option.settings!.map((setting) => `${fieldOf(setting)}${setting.location === "header" ? ": " : "="}${jsonText(setting.value)}`).join(", ") : "";
      return `<div>${name}${value}${sent ? `<div class="hint"><code>${e(sent)}</code></div>` : ""}${option.when ? `<div class="hint">${e(conditionText(option.when))}</div>` : ""}</div>`;
    }).join("") || absent;
    const conditions = [control.when ? conditionText(control.when) : "", ...control.conditions].filter(Boolean).map(e).join("<br>") || (control.support === "unknown" ? UNKNOWN : "None recorded");
    return `<tr><th scope="row">${e(CONTROL_LABEL[control.id] ?? control.id)}</th><td data-label="Support">${support}</td><td class="span-row" data-label="Request field">${bindings}</td><td class="span-row" data-label="Accepted values">${options}</td><td data-label="Default">${control.default === null ? absent : control.default.value === null ? "The field left out" : `<code>${e(jsonText(control.default.value))}</code>`}</td><td class="span-row" data-label="Conditions">${conditions}</td></tr>`;
  }).join("");
  const sources = controls.flatMap((control) => control.evidence).filter((item, at, all) => all.findIndex((other) => other.url === item.url && other.date === item.date) === at);
  const source = sources.map((item) => `<a href="${e(item.url)}" rel="noopener" title="${e(item.note)}">${e(shortUrl(item.url))}</a>${item.date ? ` <span class="date">${e(item.date)}</span>` : ""}`).join(" · ");
  return `<div class="scroll"><table class="facts controls stack-phone"><thead><tr><th scope="col">Control</th><th scope="col">Support</th><th scope="col">Request field</th><th scope="col">Accepted values</th><th scope="col">Default</th><th scope="col">Conditions</th></tr></thead><tbody>${rows}</tbody></table></div>
<p class="hint">Source: ${source || UNKNOWN}</p>`;
}

/** A lifetime in seconds as words: 3600 -> "1 hour", 300 -> "5 minutes". */
const lifetimeInWords = (seconds: number | null): string => {
  if (seconds === null) return "unknown";
  const [amount, unit] = seconds % 3600 === 0 ? [seconds / 3600, "hour"] : seconds % 60 === 0 ? [seconds / 60, "minute"] : [seconds, "second"];
  return `${amount} ${unit}${amount === 1 ? "" : "s"}`;
};

/**
 * What a named client asks for when its user sets nothing (`client_defaults`, since API 1.22.0), one plain line per
 * client: its main conversation on included usage and on credits, and each gateway that does the same, with the
 * version from which it does. Nothing where no client is stated.
 */
function clientDefaultLines(controls: RequestControl[]): string {
  return controls.flatMap((control) => control.client_defaults).map((client) => {
    const main = (billing: string): string | null => {
      const rule = client.rules.find((item) => item.requests === "main_conversation" && item.billing === billing);
      return rule ? lifetimeInWords(rule.retention_s) : null;
    };
    const included = main("included_usage");
    const credits = main("usage_credits");
    if (included === null || credits === null) return "";
    // A gateway's version: from_version is the first release that follows the client's rule; every earlier one adds
    // what it adds whatever the billing state (the schema's meaning of from_version).
    const gateways = client.gateways.map((gateway) => {
      const adds = lifetimeInWords(gateway.adds.retention_s);
      const state = gateway.stops_on === "usage_credits" ? " on credits too" : gateway.stops_on === "included_usage" ? " on included usage too" : "";
      const perAccount = gateway.per_account ? ", account by account" : "";
      return gateway.from_version === null
        ? ` Through ${e(gateway.name)}: the same, from a version not yet released; every released version adds ${adds}${state}.`
        : ` Through ${e(gateway.name)}: the same from version ${e(gateway.from_version)}${perAccount}; earlier versions add ${adds}${state}.`;
    }).join("");
    const sources = [...client.evidence, ...client.gateways.flatMap((gateway) => gateway.evidence)].map((item) => `<a href="${e(item.url)}" rel="noopener" title="${e(item.note)}">${e(shortUrl(item.url))}</a>${item.date ? ` <span class="date">${e(item.date)}</span>` : ""}`).join(" · ");
    return `<p class="client-default">${e(client.name)}: ${included} on included usage, ${credits} on credits (main conversation).${gateways}</p>
<p class="hint">Source: ${sources}</p>`;
  }).join("");
}

/**
 * The limit evaluations of an entry, one row each. An evaluation whose item of the input window says it does not feed
 * the value (`chosen: false` in `measurements`: another kind of client counts on this entry) says so, as the cache
 * table does. The item is the one of the same route, client, date and raw result; the page applies no rule.
 */
function measuredLimitRows(limits: MeasuredLimit[], measurements: readonly InputWindowMeasurement[], window: SafeValue, today: Today): string {
  const from = `<div class="hint value-from">${valueFrom(window, "The context window", today)}</div>`;
  const cell = (value: number | null, label: string): string => `<td class="num" data-label="${label}">${value === null ? UNKNOWN : exact(value)}</td>`;
  const notCounted = (limit: MeasuredLimit): boolean =>
    measurements.some((item) => !item.chosen && item.route === limit.route && item.client === limit.client && item.date === limit.date && item.source === limit.source);
  return limits
    .map(
      (limit) =>
        `<tr${notCounted(limit) ? ' class="not-counted"' : ""}><td data-label="Date">${limit.date ? `<span class="muted date">${e(limit.date)}</span>` : UNKNOWN}</td><td class="span-row" data-label="Route and client">${e(limit.route_label)}<div class="hint">${e(limit.client_label)}${notCounted(limit) ? ` ${FOR_COMPARISON_LIMIT}` : ""}</div>${notCounted(limit) ? from : ""}</td>${cell(limit.context, "Context")}${cell(limit.input_accepted, "Input accepted")}${cell(limit.input_refused, "Input refused")}${cell(limit.output, "Output limit")}${cell(limit.output_accepted, "Requested output accepted")}<td data-label="Evidence"><a href="${e(limit.source)}" rel="noopener">Raw result</a></td></tr>`,
    )
    .join("");
}

/**
 * The ways of caching the source documents. Every entry has the same table: one row for each way, supported or not.
 * Their lifetimes are items of the list of lifetimes, each with its way of caching.
 */
function cacheDocumented(documented: CacheDocumentation, source: string): string {
  const rows = (["implicit", "explicit"] as const).map((mode) => {
    const detail = documented.modes[mode];
    const state = { supported: "Supported", unsupported: '<span class="muted">Unsupported</span>', unknown: UNKNOWN }[detail.support];
    const supported = detail.support === "supported";
    const blank = detail.support === "unsupported" ? NOT_APPLICABLE : UNKNOWN;
    return `<tr>
<th scope="row" title="${e(CACHE_MODE_TITLE[mode])}">${CACHE_MODE_WORD[mode]} <span class="chip">${mode}</span></th>
<td data-label="Supported">${state}</td>
<td class="num" data-label="Min. tokens">${supported ? (detail.min_tokens === null ? UNKNOWN : exact(detail.min_tokens)) : blank}</td>
<td class="num" data-label="Breakpoints">${supported && mode === "explicit" ? (detail.max_breakpoints === null ? UNKNOWN : exact(detail.max_breakpoints)) : supported ? NOT_APPLICABLE : blank}</td>
<td data-label="Targets">${supported && mode === "explicit" ? (detail.targets === null ? UNKNOWN : e(detail.targets.join(", "))) : supported ? NOT_APPLICABLE : blank}</td>
</tr>`;
  });
  return `<div class="scroll"><table class="facts stack-phone"><thead><tr><th scope="col">Mode</th><th scope="col">Supported</th><th scope="col" class="num">Min. tokens</th><th scope="col" class="num">Breakpoints</th><th scope="col">Targets</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>
<p class="hint">Source: ${source} · <a href="/docs/methodology/#caching">Cache modes</a></p>`;
}

// ---- pi's catalog: `providers_dev.pi` of an entry and `pi` of /api/v1/meta, as the API publishes them: what only pi
// returns, printed as the block has it. pi's limits, prices and lifetimes are statements of the safe values, and the
// page shows them only in a value's warning, or as the value where pi alone states one. What pi does not state says
// so, never "no": a flag absent from `compat` is not false.

const NOT_STATED = '<span class="unknown" title="Pi\'s catalog does not state it.">Not stated</span>';

/** A map pi states, a name and a value per line, values as written in pi's catalog. */
function piPairs(pairs: [string, string][], className: string): string {
  return `<dl class="pi-pairs ${className}">${pairs.map(([name, value]) => `<div><dt>${name}</dt><dd>${value}</dd></div>`).join("")}</dl>`;
}

/** A word of the table of words: escaped, a field or value in backticks as code. */
const piWord = (text: string): string => e(text).replace(/`([^`]+)`/g, "<code>$1</code>");
const rawFlag = (value: Json): string => (typeof value === "string" ? value : JSON.stringify(value));

/**
 * pi's flags in their three groups (`src/core/pi-words.ts`), each printed only where pi states it, once, in the order pi
 * lists them. Group A says a flag in words, then pi's name and value; groups B and C print pi's name and value.
 */
function piFlags(compat: PiBlock["compat"]): Record<PiFlagGroup, string> {
  const flags = Object.entries(compat ?? {});
  const none = (group: PiFlagGroup): string =>
    `<span class="unknown" title="Pi's catalog states no ${group === "other" ? "other flag" : "flag of this group"} for this model. A flag not stated follows Pi's own default: it is not false.">None stated</span>`;
  const of = (group: PiFlagGroup) => flags.filter(([name]) => piFlagGroup(name) === group);
  const accepts = of("accepts").map(([name, value]): [string, string] => {
    const words = PI_ACCEPTS_FLAGS[name]!;
    const said = typeof value === "boolean" && words.says !== "value"
      ? words.says === "required" ? (value ? "Required" : "Not required") : value ? "Accepted" : "Not accepted"
      : `<code>${e(rawFlag(value))}</code>`;
    return [`${piWord(words.label)}<div class="hint"><code>${e(name)}: ${e(JSON.stringify(value))}</code></div>`, said];
  });
  const raw = (group: PiFlagGroup): [string, string][] => of(group).map(([name, value]) => [`<code>${e(name)}</code>`, `<code>${e(JSON.stringify(value))}</code>`]);
  return {
    accepts: accepts.length ? piPairs(accepts, "accepts") : none("accepts"),
    own: of("own").length ? piPairs(raw("own"), "flags") : none("own"),
    other: of("other").length ? piPairs(raw("other"), "flags") : none("other"),
  };
}

/**
 * How pi calls the model: pi's name for it, the request format in words and in pi's word, the address, the input,
 * reasoning, the thinking levels, the flags in their three groups and the request limits. The same rows on every entry
 * pi lists. pi's limits, prices and cache lifetimes are not here: they are statements of the values above.
 */
function piCallTable(block: PiBlock): string {
  const row = (label: string, hint: string, value: string): string => `<tr><th scope="row">${label}<div class="hint">${hint}</div></th><td>${value}</td></tr>`;
  const levels = block.thinking_level_map === null
    ? NOT_STATED
    : piPairs(Object.entries(block.thinking_level_map).map(([level, value]) => [e(level), value === null ? '<span class="muted" title="Pi marks this level as not supported.">not supported</span>' : `<code>${e(value)}</code>`]), "levels");
  const flags = piFlags(block.compat);
  const limits = block.input_limits;
  const limit = (value: number | null, unit: string): string => (value === null ? NOT_STATED : `${exact(value)} <span class="muted">${unit}</span>`);
  const requestLimits = limits.max_request_bytes === null && limits.max_images_per_request === null && limits.max_images_per_message === null
    ? '<span class="unknown" title="Pi\'s catalog states no request limits for this model.">None stated</span>'
    : piPairs([["Request size", limit(limits.max_request_bytes, "bytes")], ["Images per request", limit(limits.max_images_per_request, "")], ["Images per message", limit(limits.max_images_per_message, "")]], "limits");
  const named = block.match === "alias"
    ? "Paired by providers.dev: Pi spells the provider or model id otherwise than this entry."
    : "The same provider and model id as this entry.";
  const words = PI_FORMAT_WORDS[block.api];
  const format = words ? `${e(words)}<div class="id"><code>${e(block.api)}</code></div>` : `<code>${e(block.api)}</code>`;
  const group = (key: PiFlagGroup): string => row(e(PI_FLAG_GROUPS[key].title), piWord(PI_FLAG_GROUPS[key].said), flags[key]);
  return `<div class="scroll"><table class="facts pairs pi-call stack-phone"><thead><tr><th scope="col">In Pi's catalog</th><th scope="col">As Pi states it</th></tr></thead><tbody>
${row("Model", named, `<strong>${e(block.name)}</strong><div class="id"><code>${e(block.ref)}</code>${copyButton(block.ref, "Pi's id")}</div>`)}
${row("Request format", "<code>api</code>: the API Pi speaks to this model, in words and in Pi's word", format)}
${row("Address", "<code>base_url</code>: where Pi sends requests, placeholders as written", block.base_url === null ? NOT_STATED : `<code class="break">${e(block.base_url)}</code> ${copyButton(block.base_url, "address")}`)}
${row("Input", "What Pi sends to the model, in Pi's words", block.input.length ? block.input.map((kind) => `<span class="chip">${e(kind)}</span>`).join(" ") : NOT_STATED)}
${row("Reasoning", "Whether Pi treats the model as one that reasons", block.reasoning ? "Yes" : "No")}
${row("Thinking levels", "The value Pi sends for each level it names. A level not named follows Pi's own default. Not the provider's list of effort values", levels)}
${group("accepts")}
${group("own")}
${group("other")}
${row("Request limits", "The provider's limits on one request, as Pi states them", requestLimits)}
</tbody></table></div>`;
}

/**
 * The section of an entry's page that holds only what pi alone returns, the same on every entry pi lists: whose data it
 * is and as of when, then how pi calls the model. On an entry pi does not list, one line.
 */
function piSection(block: PiBlock | null, meta: MetaPi | undefined): string {
  const dates = piDates(meta);
  const source = `<a href="${e(meta?.source ?? "https://pi.dev/api/models")}" rel="noopener">${e(shortUrl(meta?.source ?? "https://pi.dev/api/models"))}</a>`;
  const fetched = dates.fetched ? `<span>Fetched <span class="date" title="${e(UTC(meta!.snapshot!.fetched_at))}">${e(dates.fetched)}</span> from ${source}</span>` : `<span>From ${source}</span>`;
  if (block === null) {
    if (meta && meta.snapshot === null) return `<p class="muted">This dataset is built without Pi's catalog (${source}).</p>`;
    return `<p class="muted">Pi's model catalog does not list this entry.</p><p class="pi-facts muted">${fetched}</p>`;
  }
  const list = `https://pi.dev/models?provider=${encodeURIComponent(block.provider)}`;
  return `<p class="pi-facts"><span class="origin pi" title="Pi's model catalog, a second source imported beside models.dev.">pi.dev</span>${fetched}<span>Not verified by providers.dev</span><span>Its limits, prices and cache lifetimes: the last source of each value above</span><span><a href="${e(list)}" rel="noopener">Pi's list for <code>${e(block.provider)}</code></a></span></p>
${piCallTable(block)}
<p class="hint"><a href="/docs/methodology/#pi">How Pi's catalog is used</a></p>`;
}

function tile(label: string, value: string, foot: string, small = false): string {
  return `<div class="tile"><div class="label">${label}</div><div class="value${small ? " small" : ""}">${value}</div>${foot ? `<div class="foot">${foot}</div>` : ""}</div>`;
}

export interface EntryView {
  summary: Summary;
  provider: ProviderSummary;
  model: JsonObject;
  today: Today;
  promotionNotes?: readonly PromotionNote[] | undefined;
  /** The age columns of the results by age: `cache_ages_s` of /api/v1/meta. */
  cache_ages_s: CacheAges;
  /** The date of the models.dev import. */
  imported?: string;
  /** pi's catalog as /api/v1/meta describes it (`pi`): where it came from, when, and whether the last import worked. */
  pi?: MetaPi;
  /** True where the calculator prices a cache strategy for the entry (`pricesCacheStrategy`): its page links to it. */
  calculator?: boolean;
}

/** What each safe quantity is, under its label in its table: the same words on every entry. */
const QUANTITY_HINT = {
  input_window: "The most input one request can carry, in tokens",
  max_output: "The most one response can hold. A maximum, not a default",
  cache_short: "Without asking for a lifetime, or with the shortest one",
  cache_long: "When the request asks for a longer lifetime",
} as const;

/**
 * The page of one entry. Each quantity is shown as its safe value and nothing else (`safe` of the summary): in a tile
 * at the top, and in its row of its topic's table, with the warning where its sources disagree. Under each table, the
 * evidence: the limit evaluations, the price's conditions and request controls, the cache evaluations.
 */
export function entryHtml(view: EntryView): string {
  const { provider, model, today, cache_ages_s } = view;
  const extension = model[NS] as unknown as ModelExtension;
  const at = priceDisplayTime(today);
  const visibleCitation = pricingCitationView(at, view.promotionNotes);
  const evidence = extension.evidence.map(visibleCitation);
  const pricingEvidence = view.summary.pricing.evidence.map(visibleCitation);
  const summary = { ...view.summary, pricing: { ...view.summary.pricing, evidence: pricingEvidence } };
  const provenance = extension.provenance.map((change) => {
    const citations = change.evidence.map(visibleCitation);
    const archived = citations.some((item, index) => item !== change.evidence[index]);
    return { ...change, archived, reason: archived ? "The list rate follows an introductory tariff." : change.reason, evidence: citations };
  });
  const rules = visiblePricingRules(summary.pricing.rules, at);
  const archivedRules = summary.pricing.rules ?? [];
  const archivedPrices = evidence.some((item, index) => item !== extension.evidence[index])
    || pricingEvidence.some((item, index) => item !== view.summary.pricing.evidence[index])
    || provenance.some(({ archived }) => archived)
    || (summary.pricing.introductory !== null && !visibleIntroductory(summary.pricing.introductory, at))
    || rules.length !== archivedRules.length || rules.some((rule, index) => rule !== archivedRules[index]);
  const cache = extension.cache;
  const measuredLimits = extension.limits.measured;
  const safe = summary.safe;
  const api = `/api/v2${entryHref(summary.ref)}`;
  // The sources of the entry, the pi.dev mark among them where pi lists it, dated by the pi import.
  const sources = sourcesHtml(summary, { today, imported: view.imported, pi: view.pi }, true);
  // The note under the context window: exactly where the API publishes `window_tokens`.
  const window = safe.input_window.window_tokens;
  const note = window === null ? "" : `<div class="window-note" title="${exact(window)} tokens: the window the input shares with the response.">${windowNote(window)}</div>`;

  /** A safe value in a tile: the value, then its warning. */
  const tileValue = (quantity: Exclude<SafeQuantity, "price">): string =>
    `<span class="safe-cell">${safeText(safe[quantity])}${safeWarning(safe[quantity], quantity, warnId("tile", quantity), today)}</span>`;
  /** The price in a tile: text input and output, or the first other charge; whose price it is under it. */
  const priceTile = (): string => {
    const warning = wholePriceWarning(safe.price, warnId("tile", "price"), today);
    const intro = visibleIntroductory(summary.pricing.introductory, at);
    const introWords = intro ? introductoryWords(intro) : null;
    // A list price that follows an introductory price: from which day, and the introductory price until then.
    const listed = introWords ? `<div class="intro-note"><strong>List price ${e(introWords.from)}</strong></div><div class="intro-note">${e(introWords.before)}</div>` : "";
    const conditional = listed + (rules.some((rule) => rule.when !== null || rule.operation === "multiply") ? "<div>Conditional rates below</div>" : "");
    const whose = summary.price_from
      ? `<div>API list price of <a href="${e(entryHref(summary.price_from))}"><code>${e(summary.price_from)}</code></a></div>`
      : ownPrice(summary)
        ? `<div title="${e(OWN_PRICE)}">Provider's price</div>`
        : summary.access === "subscription" && summary.pricing.rules !== null ? `<div title="${e(LISTED_PRICE)}">Listed price</div>` : "";
    if (summary.price_in === null && summary.price_out === null) {
      const other = rules.filter((rule) => rule.when === null && rule.operation === "set").sort((a, b) => meterRank(a.meter) - meterRank(b.meter))[0];
      if (other) return tile("Price", `<span class="safe-cell"><span>${rateHtml(other)}</span>${warning}</span>`, `${e(meterLabel(other.meter))}${whose}${conditional}`, true);
      return tile("Price", `<span class="safe-cell">${summary.pricing.billing === "not_applicable" ? IN_PLAN : UNKNOWN}${warning}</span>`, `${whose}${conditional}`);
    }
    const side = (value: number | null): string => (value === null ? DASH : usdUnrounded(value));
    if (ownPrice(summary) && summary.price_in === 0 && summary.price_out === 0) return tile("Price", `<span class="safe-cell">${FREE}${warning}</span>`, `${whose}${conditional}`);
    return tile("Price", `<span class="safe-cell"><span class="price">${side(summary.price_in)} <span class="unit">/</span> ${side(summary.price_out)}</span>${warning}</span>`, `Input / output, per 1M tokens${whose}${conditional}`);
  };
  /** A safe value in its row: the warning first, so that the column's numbers stay aligned on the right. */
  const row = (quantity: Exclude<SafeQuantity, "price">, more = ""): string =>
    `<tr><th scope="row">${QUANTITY_LABEL[quantity]}<div class="hint">${QUANTITY_HINT[quantity]}</div></th><td class="num" data-label="Value"><span class="safe-cell">${safeWarning(safe[quantity], quantity, warnId("row", quantity), today)}<span class="safe-value">${safeText(safe[quantity])}</span></span>${blankReason(safe[quantity])}${more}</td></tr>`;
  const valueTable = (head: string, rows: string): string =>
    `<div class="scroll"><table class="facts safe-facts stack-phone"><thead><tr><th scope="col">${head}</th><th scope="col" class="num">Value</th></tr></thead><tbody>${rows}</tbody></table></div>`;

  return `
<header class="entry-head">
  <p class="crumbs"><a href="/providers/">Providers</a> / <a href="/providers/${e(provider.id)}/">${e(provider.name)}</a>${summary.canonical_id ? ` · <a href="${e(modelHref(summary.canonical_id))}">All access methods for ${e(summary.canonical_id)}</a>` : ""}</p>
  <h1>${e(summary.name)}</h1>
  <p class="id"><code>${e(summary.ref)}</code>${copyButton(summary.ref, "entry id")} <span class="badge ${summary.access}">${ACCESS_LABEL[summary.access]}</span>
  ${sources}${summary.status ? ` <span class="badge">${e(summary.status)}</span>` : ""}</p>
  <p class="released muted">Type <span title="The kind of model, as models.dev records it.">${summary.type ? e(summary.type) : "unknown"}</span> · ${
    summary.release_date
      ? `Released <span class="date" title="The model's release date, as models.dev records it. It is the same at every provider.">${e(summary.release_date)}</span>`
      : "Release date unknown"
  }</p>
</header>

<div class="tiles tiles-five mt-6">
  ${tile(QUANTITY_LABEL.input_window, tileValue("input_window"), note + blankReason(safe.input_window))}
  ${tile(QUANTITY_LABEL.max_output, tileValue("max_output"), blankReason(safe.max_output))}
  ${priceTile()}
  ${tile(QUANTITY_LABEL.cache_short, tileValue("cache_short"), blankReason(safe.cache_short))}
  ${tile(QUANTITY_LABEL.cache_long, tileValue("cache_long"), blankReason(safe.cache_long))}
</div>

<section aria-labelledby="limits">
  <h2 id="limits">Limits</h2>
  ${valueTable("Limit", row("input_window", note) + row("max_output"))}
  <h3>Limit evaluations <span class="hint">tokens</span></h3>
  <div class="scroll"><table class="facts stack-tablet"><thead><tr><th scope="col">Date</th><th scope="col">Route and client</th><th scope="col" class="num">Context</th><th scope="col" class="num">Input accepted</th><th scope="col" class="num">Input refused</th><th scope="col" class="num">Output limit</th><th scope="col" class="num">Requested output accepted</th><th scope="col">Evidence</th></tr></thead><tbody>${
    measuredLimits.length > 0 ? measuredLimitRows(measuredLimits, extension.limits.input_window.measurements, safe.input_window, today) : '<tr class="empty-row"><td colspan="8" class="muted">No limit evaluation on this entry.</td></tr>'
  }</tbody></table></div>
</section>

<section aria-labelledby="price">
  <h2 id="price">Price</h2>
  ${priceSection(summary, provider.name, today, rules)}
  <h3>Request controls</h3>
  ${requestControlTable(summary.request_controls.items.filter((control) => control.id !== "cache.retention"))}
</section>

<section aria-labelledby="cache">
  <h2 id="cache">Prompt caching</h2>
  ${valueTable("Lifetime", row("cache_short") + row("cache_long"))}${view.calculator ? `
  <p class="hint"><a href="${e(calculatorHref(summary.ref))}">Estimate cache cost</a></p>` : ""}
  <h3>Cache evaluations</h3>
  ${evaluationsTable(cache, { short: safe.cache_short, long: safe.cache_long }, summary.access, today, cache_ages_s)}
  <h3>Cache modes</h3>
  ${cacheDocumented(cache.documented, sourceOf("capabilities.cache", provenance, extension.origin))}
  <h3>Retention</h3>
  ${requestControlTable(summary.request_controls.items.filter((control) => control.id === "cache.retention"))}
  ${clientDefaultLines(summary.request_controls.items.filter((control) => control.id === "cache.retention"))}
</section>

<section aria-labelledby="pi">
  <h2 id="pi">How Pi calls the model</h2>
  ${piSection(extension.pi, view.pi)}
</section>

<section aria-labelledby="provenance">
  <h2 id="provenance">Provenance</h2>
  <div class="scroll"><table class="facts pairs stack-phone">
    <thead><tr><th scope="col">Provenance</th><th scope="col">Value</th></tr></thead>
    <tbody>
      <tr><th scope="row">Source</th><td>${sources}</td></tr>
      <tr><th scope="row">Inherited from</th><td>${
        extension.inherited
          ? `<a href="${e(entryHref(extension.inherited.from))}"><code>${e(extension.inherited.from)}</code></a><div class="hint">${extension.inherited.fields.map((field) => `<code>${e(field)}</code>`).join(", ")}</div>`
          : muted("Not inherited")
      }</td></tr>
      <tr><th scope="row">Corrections</th><td>${
        provenance.length === 0
          ? muted("No corrections")
          : provenance
              .map(
                (change) => `<div class="change">
        <p><code>${e(change.path)}</code> ${change.op === "set" ? `is <strong>${show(change.value)}</strong>` : change.op === "unknown" ? "is published as <strong>unknown</strong>" : "is <strong>removed</strong>"}. ${change.archived ? "" : `models.dev says: ${change.had_upstream ? show(change.upstream) : '<span class="muted">nothing</span>'}.`}</p>
        <p class="muted">${e(change.reason)}</p>
        ${evidenceList(change.evidence)}
      </div>`,
              )
              .join("")
      }</td></tr>
      <tr><th scope="row">Evidence</th><td>${evidence.length > 0 ? evidenceList(evidence) : muted("No evidence")}</td></tr>
    </tbody>
  </table></div>
</section>

<section aria-labelledby="raw">
  <h2 id="raw">Data</h2>
  <p><a href="${e(api)}"><code>GET ${e(api)}</code></a> ${copyButton(api, "API path")} · <a href="${e(`${api}?expand=evidence,evaluations`)}"><code>?expand=evidence,evaluations</code></a></p>
  ${archivedPrices ? "" : `<details class="mt-3"><summary class="hint">Show the full entry as published</summary><pre class="mt-2">${e(JSON.stringify(model, null, 2))}</pre></details>`}
</section>`;
}
