// The safe value of a quantity as a page prints it, where it comes from, and the warning where its sources disagree
// (docs/design/sources-side-by-side.md, section 8, as the truth standard of 2026-12-11 changed it). One value per quantity:
// `value` of its key of `safe`, formatted, "at least" where `at_least`, Unknown where it is null. Beside every value,
// its origin: the source that gives it, that source's date and its trust word (Measured; Stated with evidence;
// Imported, not checked), and what every other source states of it ("pi.dev agrees", "overrides models.dev: 5 min").
// The warning is `agreement: "differ"` and nothing else (for the price, the parts of `differs`), and its list prints
// `sources` item by item, in the API's order. Nothing here picks or works out a value: the origin is `source` and `date`
// as published, and the other sources are `sources` beside it.
//
// The warning is a button that opens a popover: it works with a click, a tap, Enter or Space without any script, and
// `src/client/warnings.ts` places it beside its sign and also opens it on hover. In the top layer, a table that scrolls
// sideways does not clip it.
import { compactTokens, compactTokensDown, duration, escapeHtml as e, exact, isStale, plural, shortAge, usdUnrounded, type Today } from "./format.ts";
import { priceAdditions, priceClash, type PriceAddition, type PricePart, type PriceStatement, type PriceTier, type SafePrice, type SafeQuantity, type SafeValue, type SourceValue, type ValueSource } from "./safe.ts";

/** The warning's name, on the sign for a screen reader and at the head of its list. */
export const WARNING = "Not all sources agree";
/**
 * The five sources, as a page names them. provider-docs is named by its set's name where the page knows it
 * (`sourceName`); this is the name where it does not.
 */
export const SOURCE_NAME: Readonly<Record<ValueSource, string>> = { measured: "Measured", "providers.dev": "providers.dev", "provider-docs": "The provider's documentation", "models.dev": "models.dev", "pi.dev": "pi.dev" };

/**
 * A source as a page names it: provider-docs by the name of the set of pages its statement's page belongs to
 * ("Anthropic's documentation", `provider_docs` of /api/v1/meta), every other source by its own name.
 */
export function sourceName(source: ValueSource, evidenceUrl: string | null, today: Pick<Today, "docs"> | undefined): string {
  if (source !== "provider-docs" || evidenceUrl === null) return SOURCE_NAME[source];
  return today?.docs?.find((set) => set.pages.some((page) => page.url === evidenceUrl))?.name ?? SOURCE_NAME[source];
}

// ---- where a value comes from: beside every safe value, its source, its date and its trust word

/** How far a source is trusted, in three plain words (the truth standard's three tiers). Display words only. */
export type Trust = "measured" | "stated" | "imported";
export const TRUST_OF: Readonly<Record<ValueSource, Trust>> = { measured: "measured", "providers.dev": "stated", "provider-docs": "stated", "models.dev": "imported", "pi.dev": "imported" };
export const TRUST_WORDS: Readonly<Record<Trust, string>> = { measured: "Measured", stated: "Stated with evidence", imported: "Imported, not checked" };
/** What each trust word means, for a title. */
export const TRUST_TITLE: Readonly<Record<Trust, string>> = {
  measured: "Measured: providers.dev ran the test.",
  stated: "Stated with evidence: providers.dev or the provider's own documentation, with the page it rests on.",
  imported: "Imported, not checked: copied from a catalog (models.dev or pi.dev) and not checked by providers.dev.",
};

/**
 * A source's short name beside a value: "Measured", "providers.dev", "Anthropic docs" (the provider's documentation by
 * the name of its set), "models.dev", "pi.dev".
 */
export function shortSourceName(source: ValueSource, evidenceUrl: string | null, today: Pick<Today, "docs"> | undefined): string {
  const name = sourceName(source, evidenceUrl, today);
  return name === SOURCE_NAME["provider-docs"] ? "Provider docs" : name.replace(/'s documentation$/, " docs");
}

/** The source of a value, as `safe` publishes it: the source, its date, and the evidence that names a provider's documentation. */
export interface Origin {
  source: ValueSource | null;
  date: string | null;
  evidence_url: string | null;
}

/** The origin of a number quantity: its `source` and `date`, and the evidence of the statement it is taken from. */
export function originOf(safe: Pick<SafeValue, "source" | "date" | "sources">): Origin {
  const stated = safe.sources.find((item) => item.source === safe.source);
  return { source: safe.source, date: safe.date, evidence_url: stated?.evidence_url ?? null };
}

/** The origin of the price: whose price `pricing` is, its date, and its evidence. */
export function priceOriginOf(price: Pick<SafePrice, "source" | "date" | "sources">): Origin {
  const stated = price.sources.find((item) => item.source === price.source);
  return { source: price.source, date: price.date, evidence_url: stated?.evidence_url ?? null };
}

/** A source's date beside a value: a date of providers.dev's own (a measurement, its evidence, the provider's documentation as read) marked stale after the threshold. */
function originDate(source: ValueSource, date: string | null, today: Today): string {
  if (date === null) return '<span class="date muted">date unknown</span>';
  const ours = source === "measured" || source === "providers.dev" || source === "provider-docs";
  return ours && isStale(date, today)
    ? `<span class="date stale" title="More than ${plural(today.stale_after_days, "day")} ago.">${e(date)} · stale</span>`
    : `<span class="date">${e(date)}</span>`;
}

/**
 * The line under a value in a tile: "Measured · 2026-12-03", "Anthropic docs · 2026-12-04", "providers.dev ·
 * 2026-11-30", "models.dev · 2026-12-08 · imported"; "—" where no source gives the value. Its title names the trust word.
 */
export function originLine(origin: Origin, today: Today): string {
  if (origin.source === null) return '<div class="origin-line none" title="No source states a value.">—</div>';
  const trust = TRUST_OF[origin.source];
  const name = shortSourceName(origin.source, origin.evidence_url, today);
  return `<div class="origin-line ${trust}" title="${e(`From ${sourceName(origin.source, origin.evidence_url, today)}. ${TRUST_TITLE[trust]}`)}"><span class="origin-src">${e(name)}</span> · ${originDate(origin.source, origin.date, today)}${trust === "imported" ? ' · <span class="trust-word">imported</span>' : ""}</div>`;
}

/**
 * The Source cell of a value in a table: the source and its date, its trust word under them, then what the other
 * sources state (`others`). "—" where no source gives the value.
 */
export function originCell(origin: Origin, others: readonly string[], today: Today, label = "Source"): string {
  if (origin.source === null) return `<td class="origin-cell span-row" data-label="${e(label)}"><span class="muted" title="No source states a value.">—</span></td>`;
  const trust = TRUST_OF[origin.source];
  const name = shortSourceName(origin.source, origin.evidence_url, today);
  const linked = origin.evidence_url && origin.source !== "measured" ? `<a href="${e(origin.evidence_url)}" rel="noopener">${e(name)}</a>` : e(name);
  const rest = others.length ? `<div class="origin-others">${others.join(" · ")}</div>` : "";
  return `<td class="origin-cell span-row" data-label="${e(label)}"><div class="origin-main"><span class="origin-src">${linked}</span> · ${originDate(origin.source, origin.date, today)}</div><div class="trust ${trust}" title="${e(TRUST_TITLE[trust])}">${TRUST_WORDS[trust]}</div>${rest}</td>`;
}

/** One source's number as a line of others says it: "500,000 tokens", "at least 921,500 tokens", "5 min", "No cache". */
const statedNumber = (item: SourceValue, unit: SafeValue["unit"]): string =>
  item.value === null ? "Unknown" : unit === "seconds" ? lifetimeWords(item.value, item.source, item.control_only === true) : `${item.at_least ? "at least " : ""}${exact(item.value)} tokens`;

/**
 * What every other source states of a number quantity, one phrase each, in the order of the sources: "pi.dev agrees"
 * (the same value), "overrides models.dev: 5 min" (a later source's other value, which the value overrides),
 * "models.dev: 1,050,000 tokens" (an earlier source's other value: a window the value's cap sits inside),
 * "providers.dev withholds it". "Only source" where no other source states anything.
 */
export function otherSources(safe: Pick<SafeValue, "source" | "value" | "at_least" | "unit" | "sources">, today: Today): string[] {
  if (safe.source === null) return [];
  const at = safe.sources.findIndex((item) => item.source === safe.source);
  const others = safe.sources.filter((_, index) => index !== at);
  if (others.length === 0) return ["Only source"];
  return safe.sources.flatMap((item, index) => {
    if (index === at) return [];
    const name = e(shortSourceName(item.source, item.evidence_url, today));
    if (item.withheld) return [`${name} withholds it`];
    if (item.value === safe.value && item.at_least === safe.at_least) return [`${name} agrees`];
    return [index > at ? `overrides ${name}: ${statedNumber(item, safe.unit)}` : `${name}: ${statedNumber(item, safe.unit)}`];
  });
}

/**
 * What every other source states of one part of the price (input, output, cache read, cache write), one phrase each:
 * "pi.dev agrees", "overrides pi.dev: $4 / 1M"; a source that states nothing of the part is left out. "Only source"
 * where no other source states the part.
 */
export function otherPriceSources(price: Pick<SafePrice, "source" | "sources">, part: Exclude<PricePart, "tiers" | "other">, today: Today): string[] {
  if (price.source === null) return [];
  const at = price.sources.findIndex((item) => item.source === price.source);
  const own = price.sources[at];
  const phrases = price.sources.flatMap((item, index) => {
    if (index === at) return [];
    const name = e(shortSourceName(item.source, item.evidence_url, today));
    if (item.withheld) return [`${name} withholds it`];
    const value = item[part];
    if (value === null) return [];
    if (own && own[part] === value) return [`${name} agrees`];
    return [`${own && own[part] !== null && index > at ? "overrides " : ""}${name}: ${usdUnrounded(value)} / 1M`];
  });
  return phrases.length ? phrases : ["Only source"];
}

/**
 * Compare each source with the chosen price. The published `differs` spans all pairs, and the statements omit
 * the raw `other` rules. Only two non-Pi sources can identify the pair behind an "other" disagreement.
 */
export function otherPriceSummary(price: Pick<SafePrice, "source" | "sources" | "differs">, today: Today): string[] {
  const own = price.sources.find((item) => item.source === price.source);
  if (!own) return [];
  if (price.sources.length === 1) return ["Only source"];
  const otherDiffers = price.differs.includes("other");
  const pairKnown = own.source !== "pi.dev" && price.sources.filter((item) => item.source !== "pi.dev").length === 2;
  const notes = price.sources.filter((item) => item !== own).map((item) => {
    const name = e(shortSourceName(item.source, item.evidence_url, today));
    const parts = priceClash({ ...own, other: null }, { ...item, other: null });
    if (otherDiffers && pairKnown && item.source !== "pi.dev") parts.push("other");
    if (parts.length) return `Differs from ${name} on ${parts.map((part) => PART_LABEL[part]).join(", ")}`;
    return otherDiffers && !pairKnown && item.source !== "pi.dev" ? `${name} agrees on the comparable rates` : `${name} agrees`;
  });
  if (otherDiffers && !pairKnown) notes.push("Other rates differ across sources");
  return notes;
}
/** Each safe quantity as a page labels it. The input window is the page's "Context window". */
export const QUANTITY_LABEL: Readonly<Record<SafeQuantity, string>> = {
  input_window: "Context window",
  max_output: "Maximum output",
  cache_short: "Cache lifetime, short",
  cache_long: "Cache lifetime, long",
  price: "Price",
};
/** A part of a price, as the price table labels its row. */
export const PART_LABEL: Readonly<Record<PricePart, string>> = {
  input: "Input",
  output: "Output",
  cache_read: "Cache read",
  cache_write: "Cache write",
  tiers: "Tiers by size of request",
  other: "Other rates",
};
const METHOD = "/docs/methodology/#safe-values";

/** A span of time, as a lifetime or an age: "2.5 min", "1 h 15 min", "24 h" (never "1 d": caches are counted in hours). */
export const span = (seconds: number): string => (seconds > 0 && seconds % 86400 === 0 ? shortAge(seconds) : duration(seconds));
/** Words for a measured zero lifetime whose binding pool had only a missed immediate control and no timed checks. */
export const CONTROL_ONLY_WORDS = "Immediate replay missed · no timed checks";
/** Whether a safe value's chosen measured statement is a control-only miss (no timed checks). */
export const isControlOnlySafe = (safe: Pick<SafeValue, "source"> & Partial<Pick<SafeValue, "sources">>): boolean =>
  safe.source === "measured" && (safe.sources?.some((item) => item.source === "measured" && item.control_only === true) ?? false);
/**
 * What a lifetime of 0 says, by its source. Measured: "Immediate replay missed · no timed checks" when only a cold
 * control ran (`controlOnly`), else "No safe lifetime", no pooled age held (the entry may still cache). Stated by any
 * other source (providers.dev, the provider's documentation, models.dev's `cache = false`, pi.dev): "No cache", the
 * entry does not cache. The value is 0 either way; only the words differ.
 */
export const zeroLifetimeWords = (source: string | null, controlOnly = false): string =>
  source === "measured" ? (controlOnly ? CONTROL_ONLY_WORDS : "No safe lifetime") : "No cache";
/**
 * A lifetime as a page prints it: a span of time, and 0 as `zeroLifetimeWords` of its source ("No safe lifetime" or
 * "Immediate replay missed · no timed checks" measured, "No cache" stated); the exact seconds go in a title.
 */
export const lifetimeWords = (seconds: number, source: string | null, controlOnly = false): string =>
  seconds === 0 ? zeroLifetimeWords(source, controlOnly) : span(seconds);

/**
 * Positive measured lifetime evidence from one binding pool's inside counts: e.g. "7/7 through 300s, 100%".
 * Percentage rounds down so a miss never displays as 100%. Returns null at rely_on_s <= 0 or missing counts.
 */
export function measuredInsideSummary(
  relyOnS: number | null | undefined,
  hitsInside: number | null | undefined,
  checksInside: number | null | undefined,
): string | null {
  if (relyOnS == null || relyOnS <= 0 || hitsInside == null || checksInside == null || checksInside <= 0) return null;
  const pct = Math.floor((hitsInside * 100) / checksInside);
  return `${exact(hitsInside)}/${exact(checksInside)} through ${relyOnS}s, ${pct}%`;
}

/**
 * Separate all-ages diagnostic when checks were also made beyond rely_on_s: e.g. "7/13 across all ages".
 * Returns null when total checks equal inside checks or counts are missing.
 */
export function allAgesDetail(
  hits: number | null | undefined,
  checks: number | null | undefined,
  checksInside?: number | null,
): string | null {
  if (hits == null || checks == null || checks <= 0) return null;
  if (checksInside != null && checks === checksInside) return null;
  return `${exact(hits)}/${exact(checks)} across all ages`;
}

/**
 * A blank, in words: "Not supported" where providers.dev states that a request for it was refused (`unknown_reason`
 * of kind unsupported), else "Unknown"; the statement's text in its title, where there is one.
 */
export function blankText(safe: Partial<Pick<SafeValue, "unknown_reason">>): string {
  const reason = safe.unknown_reason ?? null;
  const words = reason?.kind === "unsupported" ? "Not supported" : "Unknown";
  return `<span class="unknown"${reason ? ` title="${e(reason.text)}"` : ""}>${words}</span>`;
}

/** Why a blank is blank, under it on an entry's page: providers.dev's statement (`unknown_reason`), and nothing where there is none or a value. */
export function blankReason(safe: Pick<SafeValue, "value" | "unknown_reason">): string {
  if (safe.value !== null || safe.unknown_reason === null) return "";
  return `<div class="blank-why">${e(safe.unknown_reason.text)}</div>`;
}

/** The value of a number quantity, exact, as an entry's page prints it: "at least 921,500 tokens", "5 min", "No cache", "No safe lifetime", or "Immediate replay missed · no timed checks". */
export function safeText(safe: Pick<SafeValue, "value" | "at_least" | "unit" | "source"> & Partial<Pick<SafeValue, "unknown_reason" | "sources">>): string {
  if (safe.value === null) return blankText(safe);
  if (safe.unit === "seconds") return `<span title="${exact(safe.value)} s">${lifetimeWords(safe.value, safe.source, isControlOnlySafe(safe))}</span>`;
  return `${safe.at_least ? '<span class="bound">at least</span> ' : ""}${exact(safe.value)} <span class="unit">tokens</span>`;
}

/** The value of a number quantity in a list: compact, "≥" and rounded down where it is a lower bound. */
export function safeCompact(safe: Pick<SafeValue, "value" | "at_least" | "unit" | "source"> & Partial<Pick<SafeValue, "sources">>): string {
  if (safe.value === null) return "Unknown";
  if (safe.unit === "seconds") return lifetimeWords(safe.value, safe.source, isControlOnlySafe(safe));
  return safe.at_least ? `≥ ${compactTokensDown(safe.value)}` : compactTokens(safe.value);
}

/** The value in words, for a title: "at least 921,500 tokens", "300 s", "No cache: 0 s.". */
export function safeTitle(safe: Pick<SafeValue, "value" | "at_least" | "unit" | "window_tokens" | "source"> & Partial<Pick<SafeValue, "unknown_reason" | "sources">>): string {
  if (safe.value === null) return safe.unknown_reason ? safe.unknown_reason.text : "Unknown: no source states a value.";
  if (safe.unit === "seconds") return safe.value === 0 ? `${zeroLifetimeWords(safe.source, isControlOnlySafe(safe))}: 0 s.` : `${exact(safe.value)} s.`;
  const note = safe.window_tokens === null ? "" : ` ${windowNote(safe.window_tokens)}.`;
  return `${safe.at_least ? "At least " : ""}${exact(safe.value)} tokens.${note}`;
}

/** The note under the context window, where the entry states a larger window the response shares: `window_tokens`. */
export const windowNote = (tokens: number): string => `${exact(tokens)} including the response`;

/** An id for a warning's list: ids hold no white space, and the same quantity can warn twice on one page (a tile and a row). */
export const warnId = (...parts: string[]): string => `warn-${parts.join("-").replace(/\s+/g, "_")}`;

const SIGN = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path class="tri" d="M7.13 1.98a1 1 0 0 1 1.74 0l6.2 11.03A1 1 0 0 1 14.2 14.5H1.8a1 1 0 0 1-.87-1.49z"/><path class="bang" d="M8 5.6v4.1M8 11.9v.05"/></svg>';

/**
 * The warning: a sign, and the list it opens, right after it so that Tab goes from the sign into its links. `what` is
 * the quantity or the part the list is about.
 */
function warning(id: string, what: string, lines: string): string {
  return `<button type="button" class="warn-sign" popovertarget="${e(id)}" aria-label="${WARNING}: ${e(what)}">${SIGN}</button><div class="warn-tip" id="${e(id)}" popover><p class="warn-head"><span class="warn-title">${WARNING}</span><span class="warn-what">${e(what)}</span></p><ul class="warn-lines">${lines}</ul><p class="warn-foot"><a href="${METHOD}">How a value is chosen</a></p></div>`;
}

/**
 * A source's date: a providers.dev date (its evidence, or a measurement) and the day a page of the provider's
 * documentation was read are marked stale after the published threshold.
 */
function dateOf(source: ValueSource, date: string | null, today: Today): string {
  if (date === null) return '<span class="warn-date muted">Date unknown</span>';
  const ours = source === "measured" || source === "providers.dev" || source === "provider-docs";
  return ours && isStale(date, today)
    ? `<span class="warn-date stale" title="More than ${plural(today.stale_after_days, "day")} ago.">${e(date)} · stale</span>`
    : `<span class="warn-date">${e(date)}</span>`;
}

/** One line of the list: the source, its value, its date; under it, what a measurement went through and where its result is. */
function line(source: ValueSource, value: string, date: string | null, today: Today, shown: boolean, sub: string[] = [], evidenceUrl: string | null = null): string {
  const rest = sub.filter(Boolean);
  return `<li${shown ? ' class="shown"' : ""}><span class="warn-src">${e(sourceName(source, evidenceUrl, today))}</span><span class="warn-val">${value}${shown ? '<span class="sr-only"> (the value on this page)</span>' : ""}</span>${dateOf(source, date, today)}${rest.length ? `<span class="warn-sub">${rest.join(" · ")}</span>` : ""}</li>`;
}

const link = (url: string | null, words: string): string => (url ? `<a href="${e(url)}" rel="noopener">${words}</a>` : "");

/** What one source states of a number quantity, as its line says it: the value as the cell writes it, "Unknown" where withheld. */
function sourceLine(item: SourceValue, unit: SafeValue["unit"], shown: boolean, today: Today): string {
  const value = item.withheld ? "Unknown" : item.value === null ? "Unknown" : unit === "seconds" ? lifetimeWords(item.value, item.source, item.control_only === true) : `${item.at_least ? "at least " : ""}${exact(item.value)} tokens`;
  if (item.source === "measured") {
    const below = item.below === null ? "" : unit === "tokens" ? `${exact(item.below)} refused` : `not relied on from ${span(item.below)}`;
    return line(item.source, value, item.date, today, shown, [item.client_label ? e(item.client_label) : "", below, link(item.evidence_url, "Raw result")]);
  }
  return line(item.source, value, item.date, today, shown, [link(item.evidence_url, "Evidence")], item.evidence_url);
}

/** The warning of a number quantity where its sources disagree, and nothing where they do not. */
export function safeWarning(safe: SafeValue, quantity: Exclude<SafeQuantity, "price">, id: string, today: Today): string {
  if (safe.agreement !== "differ") return "";
  return warning(id, QUANTITY_LABEL[quantity], safe.sources.map((item) => sourceLine(item, safe.unit, item.source === safe.source, today)).join(""));
}

// ---- the price: whose price `pricing` is, and each source's price beside it, in the parts sources are compared on

const dollars = (value: number | null): string => (value === null ? '<span class="muted">Not stated</span>' : `${usdUnrounded(value)} <span class="unit">/ 1M</span>`);
const TIER_PARTS = [["input", "input"], ["output", "output"], ["cache_read", "cache read"], ["cache_write", "cache write"]] as const;

/**
 * A source's tiers by size of request, one per line: "Above 200,000: input $4, output $18", and a cache write keyed by
 * lifetime with its lifetime: "cache write $5 (30 min)".
 */
function tiersText(tiers: readonly PriceTier[] | null): string {
  if (tiers === null) return '<span class="muted">Not readable as tiers</span>';
  if (tiers.length === 0) return "No tiers";
  const keyed = (tier: PriceTier): string[] =>
    tier.cache_write_lifetimes.map((rate) => `cache write ${usdUnrounded(rate.price)} (${e(rate.lifetime_s === null ? (rate.lifetime_value ?? "") : duration(rate.lifetime_s))})`);
  return `<span class="warn-tiers">${tiers.map((tier) => `<span>Above ${exact(tier.input_tokens_above)}: ${[...TIER_PARTS.filter(([key]) => tier[key] !== null && !(key === "cache_write" && tier.cache_write_lifetimes.length > 0)).map(([key, label]) => `${label} ${usdUnrounded(tier[key]!)}`), ...keyed(tier)].join(", ")}</span>`).join("")}</span>`;
}

/** A source's cache-write prices keyed by lifetime, one per line: "$5 / 1M · 5 min lifetime". */
const lifetimePrices = (item: PriceStatement): string =>
  `<span class="warn-tiers">${item.cache_write_lifetimes.map((rate) => `<span>${dollars(rate.price)} · ${e(rate.lifetime_s === null ? (rate.lifetime_value ?? "") : duration(rate.lifetime_s))} lifetime</span>`).join("")}</span>`;

/** One source's statement of one part of the price, as its line says it. */
function partLine(item: PriceStatement, part: PricePart, shown: boolean, today: Today): string {
  const evidence = [link(item.evidence_url, "Evidence")];
  const url = item.evidence_url;
  if (item.withheld) return line(item.source, "Unknown", item.date, today, shown, evidence, url);
  if (part === "tiers") return line(item.source, tiersText(item.tiers), item.date, today, shown, evidence, url);
  if (part === "other") return line(item.source, item.source === "providers.dev" ? "As corrected" : item.source === "provider-docs" ? "As documented" : "As imported", item.date, today, shown, evidence, url);
  // A cache write the source keys by lifetime: each price with its lifetime, as the price table writes it.
  if (part === "cache_write" && item.cache_write === null && item.cache_write_lifetimes.length > 0) return line(item.source, lifetimePrices(item), item.date, today, shown, evidence, url);
  return line(item.source, dollars(item[part]), item.date, today, shown, evidence, url);
}

/** The lines of some parts of the price: under a heading per part where there are several. `other` is compared between providers.dev, provider-docs and models.dev only. */
function priceLines(price: SafePrice, parts: readonly PricePart[], today: Today): string {
  return parts
    .map((part) => {
      const items = price.sources.filter((item) => part !== "other" || item.source !== "pi.dev");
      const head = parts.length > 1 ? `<li class="warn-part">${PART_LABEL[part]}</li>` : "";
      return head + items.map((item) => partLine(item, part, item.source === price.source, today)).join("");
    })
    .join("");
}

/**
 * The warning of the price where its sources disagree on one of `parts` (the parts of `differs` a place shows), and
 * nothing elsewhere. Its list prints those parts of every source's price.
 */
export function priceWarning(price: SafePrice, parts: readonly PricePart[], what: string, id: string, today: Today): string {
  const shown = parts.filter((part) => price.differs.includes(part));
  if (price.agreement !== "differ" || shown.length === 0) return "";
  return warning(id, what, priceLines(price, shown, today));
}

/** A lifetime as an adjective: "5-minute", "1-hour", "90-second"; the source's own word where it is not in seconds. */
function lifetimeAdjective(rate: Pick<PriceAddition, "lifetime_s" | "lifetime_value">): string {
  const s = rate.lifetime_s;
  if (s === null) return `"${rate.lifetime_value ?? ""}"`;
  if (s > 0 && s % 3600 === 0) return `${s / 3600}-hour`;
  if (s > 0 && s % 60 === 0) return `${s / 60}-minute`;
  return `${s}-second`;
}

const ADDED_PART: Readonly<Record<PriceAddition["part"], string>> = { input: "input price", output: "output price", cache_read: "cache-read price", cache_write: "cache-write price" };

/** One addition in words: "the 1-hour cache-write price ($8)", "the 1-hour cache-write price above 100,000 tokens ($1)". */
const additionWords = (item: PriceAddition): string =>
  `the ${item.lifetime_s !== null || item.lifetime_value !== null ? `${e(lifetimeAdjective(item))} ` : ""}${ADDED_PART[item.part]}${item.above === null ? "" : ` above ${exact(item.above)} tokens`} (${usdUnrounded(item.price)})`;

/**
 * What providers.dev adds to the price that no other source states (`priceAdditions`), in a sentence: "Sources agree;
 * providers.dev adds the 1-hour cache-write price ($8), from <source>." "Sources agree" only where `agreement` is
 * `agree`; where they differ on another part, the warning says so and the sentence names the addition alone. Empty
 * where providers.dev adds nothing. `source` is the link to providers.dev's evidence, as the page writes it.
 */
export function priceAdditionsNote(price: SafePrice, source: string): string {
  const items = priceAdditions(price);
  if (items.length === 0) return "";
  const words = items.map(additionWords);
  const list = words.length === 1 ? words[0]! : `${words.slice(0, -1).join(", ")} and ${words.at(-1)!}`;
  const head = price.agreement === "agree" ? "Sources agree; providers.dev adds" : "providers.dev adds";
  return `<p class="price-whose price-adds">${head} ${list}${source ? `, from ${source}` : ""}.</p>`;
}

/** The warning of the price as a whole, where `price` is in `differing`: every part of `differs`. A list's cell and the tile. */
export function wholePriceWarning(price: SafePrice, id: string, today: Today): string {
  return priceWarning(price, price.differs, QUANTITY_LABEL.price, id, today);
}
