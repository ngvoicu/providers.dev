import { RETENTION_PROFILES, type CacheEvaluation, type CacheResult } from "../cache.ts";
import type { Summary } from "../entries.ts";
import type { PricingRule } from "../policy-contract.ts";
import { escapeHtml as e, exact, isStale, plural, usdUnrounded, type Today } from "../format.ts";
import type { Json } from "../merge.ts";
import type { PiSummary } from "../pi.ts";
import type { RateInEffect } from "../price-at.ts";
import type { SafeQuantity, SafeValue } from "../safe.ts";
import { blankText, safeCompact, sourceName, safeTitle, safeWarning, span, warnId } from "../safe-view.ts";
import type { MetaPi, ModelExtension, Provenance, PublishedEvidence } from "../schema.ts";

export const UNKNOWN = '<span class="unknown" title="The source does not say. Unknown is not zero and not unlimited.">Unknown</span>';

export const DASH = '<span class="muted">–</span>';

/** Every entry page has the same rows. These fill a row whose value the source does not give. */
export const NOT_APPLICABLE = '<span class="muted" title="This field does not apply to this entry.">Not applicable</span>';

/** A list with nothing in it: a known nothing, not a missing value. */
export const muted = (words: string): string => `<span class="muted">${words}</span>`;

export const IN_PLAN = '<span class="muted" title="No price per token: the entry is paid for through a plan or subscription, which providers.dev does not list.">In plan</span>';

export const ACCESS_LABEL = { api: "API key", subscription: "Subscription", unknown: "Unclassified" } as const;

export function copyButton(value: string, label: string): string {
  return `<button type="button" class="copy" data-copy="${e(value)}" aria-label="Copy ${e(label)}" title="Copy ${e(label)}">Copy</button>`;
}

export function dateTag(date: string | null, today: Today): string {
  if (!date) return "";
  return isStale(date, today)
    ? `<span class="stale" title="The newest providers.dev evidence for this entry is from ${e(date)}, more than ${plural(today.stale_after_days, "day")} ago.">${e(date)} · stale</span>`
    : `<span class="muted date" title="Date of the newest providers.dev evidence.">${e(date)}</span>`;
}

export function importedChangedTitle(source: "models.dev" | "pi.dev", date: string): string {
  if (source === "models.dev") return date === "2026-11-13" ? "Unchanged in models.dev since 2026-11-13 (first import)." : "Last changed in models.dev on this date.";
  return date === "2026-11-20" ? "Unchanged in Pi's catalog since 2026-11-20 (first import)." : "Last changed in Pi's catalog on this date.";
}

/**
 * Whether pi's feed was checked again after the fetch: `checked_at` a later instant than `fetched_at`, however spelled.
 * The home page's footer says the check only then: on the fetch itself, checked_at is fetched_at.
 */
export function piRechecked(meta: MetaPi | undefined): boolean {
  const snapshot = meta?.snapshot;
  return snapshot ? Date.parse(snapshot.checked_at) > Date.parse(snapshot.fetched_at) : false;
}

/** The same sourcing rule in the catalog section and the pi.dev badge on entry and list pages. */
export const PI_SOURCE_NOTE = "The Source column names pi.dev for limits and prices where they apply. Pi's prices, including zero, never replace subscription reference prices. Pi's cache lifetimes appear only in the API comparison and never set a safe lifetime.";

/** The pi.dev mark of an entry Pi's catalog also lists, with its meaning in the title. */
export function piMark(pi: PiSummary): string {
  const named = pi.match === "alias" ? `, as ${pi.ref}` : "";
  return `<span class="origin pi" title="${e(`Pi's model catalog (pi.dev) also lists this entry${named}. Imported, not verified by providers.dev. ${PI_SOURCE_NOTE}`)}">pi.dev</span>`;
}

/** How a provider's prompt cache is switched on, in plain words. The data and the API keep models.dev's names: implicit, explicit. */
export const CACHE_MODE_WORD = { implicit: "Automatic", explicit: "Manual" } as const;

export const CACHE_MODE_TITLE = {
  implicit: "Automatic (implicit): the provider caches the start of a prompt by itself. The request does nothing for it.",
  explicit: "Manual (explicit): nothing is cached unless the request marks what to cache. The mark also picks the lifetime.",
} as const;

// ---- the safe values in a list: `safe` of a summary, as `src/core/safe-view.ts` prints it. The value, compact, and
// the warning where its sources disagree; the exact value is in the hover text and on the entry's page.

export const PROFILE_WORD = { short: "Short", long: "Long" } as const;

export const PROFILE_TITLE = {
  short: "Short retention: the cache a request gets without asking for a lifetime, or with the provider's shortest setting.",
  long: "Long retention: the cache a request gets when it asks for a longer lifetime.",
} as const;

/** An age as a column heading or in a sentence: "at once" for the control, then "2.5 min", "1 h 15 min", "24 h". */
export const ageText = (seconds: number): string => (seconds === 0 ? "at once" : span(seconds));

const LIFETIME_KEY = { short: "cache_short", long: "cache_long" } as const;

/**
 * A safe value in a list's cell. In a column of numbers the warning comes first, so that the numbers stay aligned on
 * the right; in the lines of the cache lifetimes, read from the left, it comes after.
 */
export function listValue(entry: Pick<Summary, "ref" | "safe">, quantity: Exclude<SafeQuantity, "price">, href: string, today: Today, after = false): string {
  const safe: SafeValue = entry.safe[quantity];
  const warning = safeWarning(safe, quantity, warnId(entry.ref, quantity), today);
  const value = safe.value === null ? blankText(safe) : `<a class="plain" href="${e(href)}" title="${e(safeTitle(safe))}">${safeCompact(safe)}</a>`;
  return `<span class="safe-cell">${after ? value + warning : warning + value}</span>`;
}

/** The cache lifetimes of an entry in a list: short and long, each on its line, the same two lines for every entry. */
export function lifetimeCell(entry: Pick<Summary, "ref" | "safe">, href: string, today: Today): string {
  return `<span class="lifes">${RETENTION_PROFILES.map((profile) => `<span class="life-profile" title="${PROFILE_TITLE[profile]}">${PROFILE_WORD[profile]}</span>${listValue(entry, LIFETIME_KEY[profile], `${href}#cache`, today, true)}`).join("")}</span>`;
}

// ---- results by age: the cells of an item, of an evaluation, and of the evidence page's list of evaluations.
// The ages, counts and percentages are the API's; a cell rounds the percentage to a whole number and the hover text
// has the exact one with the counts.

const columnLabel = (value: number): string => (value < 3600 ? `${value / 60}m` : value % 3600 === 0 ? `${value / 3600}h` : `${value / 60}m`);

 // 150 -> "2.5m", 4500 -> "75m"
export const CONTROL_TITLE = "At once: the prompt sent again immediately. It shows that the prompt was cached at all.";

export const level = (result: CacheResult): string => (result.hit_rate_pct === 100 ? "all" : result.hit_rate_pct === 0 ? "none" : result.hit_rate_pct >= 50 ? "most" : "few");

export const said = (result: CacheResult): string => `${result.kind === "control" ? "At once" : `After ${ageText(result.age_s)}`}: ${result.hits} of ${result.checks} re-sends served from the cache (${result.hit_rate_pct}%)`;

/**
 * The ages, in seconds, that every table of results by age has a column for, after the control: `cache_ages_s` of
 * /api/v1/meta, as the page read it for this request. A page has no ages of its own.
 */
export type CacheAges = readonly number[];

/** One column of a table of results by age. */
export interface Column {
  kind: CacheResult["kind"];
  age_s: number;
}

/** The columns of every table of results by age: the control, then the published ages. */
export const columnsOf = (ages: CacheAges): Column[] => [{ kind: "control", age_s: 0 }, ...ages.map((age) => ({ kind: "timed" as const, age_s: age }))];

export const inColumn = (results: readonly CacheResult[], column: Column): CacheResult | undefined =>
  results.find((result) => result.kind === column.kind && result.age_s === column.age_s);

/**
 * The ages of the strip: in the column head (`column`), written once so that every row lines up under them, or inside a
 * row (`row`), shown only where the table is stacked and the column head is out of sight.
 */
export const stripHead = (ages: CacheAges, where: "column" | "row"): string =>
  `<span class="heat-strip strip-head${where === "row" ? " in-row" : ""}" aria-hidden="true"><span></span><span class="strip">${columnsOf(ages).map((column) => `<span${column.kind === "control" ? ' class="control"' : ""}>${column.kind === "control" ? "once" : columnLabel(column.age_s)}</span>`).join("")}</span></span>`;

/** What an evaluation's requests asked for: the retention profile, and the request field and value where one was sent. */
export type RetentionSetting = Pick<CacheEvaluation, "retention_profile" | "parameter" | "value">;

/** "Short" or "Long 1h": the retention profile, and the value the requests asked for. */
export function retentionWord(setting: RetentionSetting): string {
  return `${PROFILE_WORD[setting.retention_profile]}${setting.value ? ` <b>${e(setting.value)}</b>` : ""}`;
}

/** What an evaluation's requests sent, in one sentence. */
export function retentionSaid(setting: RetentionSetting): string {
  if (setting.parameter && setting.value) return `${PROFILE_WORD[setting.retention_profile]} retention: the requests sent ${setting.parameter}=${setting.value}.`;
  return setting.retention_profile === "short" ? "Short retention: the requests asked for no lifetime, so this is the provider's default cache." : "Long retention: a request that asks for a longer lifetime.";
}

// ---- prices: `pricing` as the API publishes it, the price of `safe.price.source` whole. Nothing here multiplies or
// compares: a multiplier's prices are its `resulting_rates`, and a time rule's name is its `period`. Every price is
// printed with every digit the API states.

export const LISTED_PRICE = "The price models.dev lists for this entry. The entry is a subscription; what the listed price bills is not established.";

export const OWN_PRICE = "The price the provider documents for this entry itself, on this subscription. Its source is under Price on the entry's page.";

/**
 * A subscription entry billed per use: a price providers.dev declares for the entry, with the provider's page as its
 * evidence (no import makes one). Its 0 is the provider's word that the entry is free, and is printed as Free; any
 * other listed 0 is printed as the source has it, since it can mean free or paid for another way.
 */
export const ownPrice = (entry: Pick<Summary, "access" | "pricing">): boolean => entry.access === "subscription" && entry.pricing.billing === "per_use";

export const FREE = '<span class="price">Free</span>';

// A charge is a kind of content and what is charged for it: `text.input`, `audio.cache_read`, `video.output`. The
// text charges come first and are named without their kind, since they are what the page is mostly about.
const CHARGE: Record<string, string> = { input: "Input", output: "Output", reasoning_output: "Reasoning output", cache_read: "Cache read", cache_write: "Cache write", cache_storage: "Cache storage" };

const CONTENT = ["text", "audio", "image", "video"];

const WEB_SEARCH = "web_search";

export const METER_ORDER = [...CONTENT.flatMap((content) => Object.keys(CHARGE).map((charge) => `${content}.${charge}`)), WEB_SEARCH];

export function meterLabel(meter: string): string {
  if (meter === "*") return "All charges";
  if (meter === WEB_SEARCH) return "Web search";
  const [content = "", charge = ""] = meter.split(".");
  if (!CONTENT.includes(content)) return meter;
  const name = content.charAt(0).toUpperCase() + content.slice(1);
  if (charge === "*") return `All ${content} charges`;
  const label = CHARGE[charge];
  return !label ? meter : content === "text" ? label : `${name} ${label.toLowerCase()}`;
}

export const meterRank = (meter: string): number => { const at = METER_ORDER.indexOf(meter); return at === -1 ? METER_ORDER.length : at; };

/**
 * The charge that stands for the price of an entry with no price per token for text (a model that makes video or
 * transcribes speech): the first of its rates in effect, in the order of the charges, that no cache lifetime keys. It
 * is read from the rates in effect, never from the base rules, which a dated rate may have scaled or replaced.
 */
export const leadingRate = (rates: readonly RateInEffect[]): RateInEffect | undefined =>
  rates.filter((rate) => rate.lifetime_s === null && rate.lifetime_value === null).sort((a, b) => meterRank(a.meter) - meterRank(b.meter))[0];

export const PERIOD_LABEL = { peak: "Peak hours", off_peak: "Off-peak hours" } as const;

export const APPLIES_TO = { all_usage: "Whole request", above_threshold: "Only the part above the threshold" } as const;

/** "$2 / 1M tokens". */
export function rateHtml(rate: Pick<PricingRule, "amount" | "currency" | "unit">): string {
  const amount = rate.currency === "USD" ? usdUnrounded(rate.amount) : `${e(rate.currency ?? "Currency unknown")} ${e(String(rate.amount))}`;
  if (!rate.unit) return `${amount} <span class="muted">· unit unknown</span>`;
  const { name, quantity } = rate.unit;
  const plural = name.endsWith("ch") ? `${name}es` : `${name}s`;
  const per = quantity === null ? `${plural} · quantity unknown` : quantity === 1 ? name : `${quantity === 1000000 ? "1M" : exact(quantity)} ${plural}`;
  return `${amount} <span class="muted">/ ${e(per)}</span>`;
}

export function evidenceList(items: PublishedEvidence[]): string {
  return `<ul class="evidence">${items
    .map(
      (item) =>
        `<li><span class="badge ${item.kind}">${item.kind}</span> <a href="${e(item.url)}" rel="noopener">${e(shortUrl(item.url))}</a> <span class="muted date">${e(item.date)}</span>${item.note ? `<div class="hint">${e(item.note)}</div>` : ""}</li>`,
    )
    .join("")}</ul>`;
}

/** Text in words, escaped, with each https address it names written as a link, whole (a page a condition cites). */
export function linkedText(text: string): string {
  return e(text).replace(/https:\/\/[^\s)<]*[^\s)<.,;]/g, (url) => `<a href="${url}" rel="noopener">${url.slice("https://".length)}</a>`);
}

export function shortUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.length > 46 ? `…${parsed.pathname.slice(-44)}` : parsed.pathname;
    return `${parsed.hostname}${path === "/" ? "" : path}${parsed.hash}`;
  } catch {
    return url;
  }
}

export function show(value: Json): string {
  if (typeof value === "number") return exact(value);
  if (typeof value === "string") return e(value);
  return `<code>${e(JSON.stringify(value))}</code>`;
}

export function sourceOf(path: string, provenance: Provenance[], origin: ModelExtension["origin"]): string {
  const change = provenance.find((item) => item.path === path || path.startsWith(`${item.path}.`) || item.path.startsWith(`${path}.`));
  if (change) return `<span class="origin modified" title="Corrected by providers.dev. models.dev says: ${e(change.had_upstream ? JSON.stringify(change.upstream) : "nothing")}">providers.dev</span>`;
  if (origin === "added") return '<span class="origin added">providers.dev</span>';
  return '<span class="origin upstream" title="Imported from models.dev. Not independently checked.">models.dev</span>';
}

/** "a", "a and b", "a, b and c". */
export const andList = (items: readonly string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/**
 * What sets a value instead of an evaluation shown for comparison, in one line: the client of the measured statement
 * of the safe value ("The value above comes from OpenAI's Codex CLI"); a measured lifetime that names no client is
 * pooled from the evaluations of several (src/core/pooled.ts), marked Counts on the page; else the source the value
 * comes from.
 */
export function valueFrom(safe: SafeValue, what: string, today: Today): string {
  const measured = safe.source === "measured" ? safe.sources.find((item) => item.source === "measured" && item.value !== null) : undefined;
  if (measured && safe.unit === "seconds" && measured.client === null && measured.client_label === null) return `${what} above is pooled from the evaluations marked Counts`;
  if (measured) return `${what} above comes from ${e(measured.client_label ?? measured.client ?? "a client whose name is not recorded")}`;
  if (safe.source === null) return `${what} above is Unknown: no source states one`;
  const stated = safe.sources.find((item) => item.source === safe.source);
  return `${what} above comes from ${e(sourceName(safe.source, stated?.evidence_url ?? null, today))}`;
}
