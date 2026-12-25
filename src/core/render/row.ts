import type { CacheResult } from "../cache.ts";
import type { CatalogRow } from "../catalog-row.ts";
import type { Summary } from "../entries.ts";
import { entryHref, escapeHtml as e, introductoryWords, ORIGIN_LABEL, ORIGIN_TITLE, priceDisplayTime, usdUnrounded, type Today } from "../format.ts";
import { ratesAt, visibleIntroductory, visiblePricingRules } from "../price-at.ts";
import { withheldOnPurpose } from "../safe.ts";
import { warnId, wholePriceWarning } from "../safe-view.ts";
import { cacheManagementCell } from "./cache-management.ts";
import { UNKNOWN, DASH, IN_PLAN, ACCESS_LABEL, copyButton, dateTag, importedChangedTitle, piMark, ageText, listValue, lifetimeCell, level, said, type CacheAges, columnsOf, inColumn, type RetentionSetting, retentionWord, retentionSaid, LISTED_PRICE, OWN_PRICE, ownPrice, FREE, leadingRate, meterLabel, rateHtml } from "./words.ts";

/** One mark per source, dated from that entry's source record rather than the catalog import. */
export function sourcesHtml(entry: Pick<Summary, "origin" | "verified" | "overridden_fields" | "pi" | "changed">, options: Pick<RowOptions, "today">, inline = false, first = ""): string {
  // `first`: pairs a provider's page puts before the entry's own sources (the vendor's list that names the entry).
  const parts: string[] = first ? [first] : [];
  if (entry.origin !== "added") {
    const changed = entry.changed["models.dev"];
    const date = changed === null ? "<span></span>" : `<span class="muted date" title="${e(importedChangedTitle("models.dev", changed))}">${e(changed)}</span>`;
    parts.push(`<span class="origin upstream" title="${e(ORIGIN_TITLE.upstream)}">${ORIGIN_LABEL.upstream}</span>${date}`);
  }
  if (entry.origin !== "upstream") {
    const corrected = entry.overridden_fields.length > 0 ? ` Corrected fields: ${entry.overridden_fields.join(", ")}.` : "";
    parts.push(`<span class="origin added" title="${e(ORIGIN_TITLE[entry.origin] + corrected)}">${ORIGIN_LABEL.added}</span>${dateTag(entry.verified, options.today) || "<span></span>"}`);
  }
  if (entry.pi) {
    const changed = entry.changed["pi.dev"];
    const date = changed === null ? "<span></span>" : `<span class="muted date" title="${e(importedChangedTitle("pi.dev", changed))}">${e(changed)}</span>`;
    parts.push(`${piMark(entry.pi)}${date}`);
  }
  return `<span class="sources${inline ? " side" : ""}">${parts.join("")}</span>`;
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
  /** Leave the provider column out (on a provider's own page). */
  hideProvider?: boolean;
  /** Add the Cache management column (the catalog's table, which hides it until it is asked for). */
  cacheManagement?: boolean;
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
 * A limit providers.dev withholds on purpose is no gap: the listing never fills it.
 */
function limitCell(entry: Pick<Summary, "ref" | "safe">, quantity: "input_window" | "max_output", href: string, today: Today, listed: RowListed | undefined): string {
  const fill = withheldOnPurpose(entry.safe[quantity]) ? null : listed?.fill[quantity] ?? null;
  if (entry.safe[quantity].value === null && fill !== null) return `<span class="safe-cell listed-fill">${fill}</span>`;
  return listValue(entry, quantity, href, today);
}

/** The column names of the entry table. Where the table is stacked, each cell repeats its column's name. */
export const COLUMN = { provider: "Provider", input_window: "Context window", max_output: "Max output", price: "Price in / out", released: "Released", lifetime: "Cache lifetime", cache_management: "Cache management", source: "Source" } as const;

const WARNED = ` A warning sign marks a value whose sources do not all agree: it opens each source's value.`;

export function tableHead(options: { hideProvider?: boolean; cacheManagement?: boolean; sortable?: boolean; sort?: string; order?: string }): string {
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
${column("price_in", COLUMN.price, `Price in US dollars per million tokens, input then output: rows show the base or list price (with any active introductory price underneath), and sorting follows /api/v3/entries effective rates at publication (including active introductory rates and UTC peak/off-peak windows; entries withheld for unsupported conditions sort last). Conditional rates marks an entry whose price changes with context size, service tier, region, date or the time of day: open the entry for those. A subscription is not billed per token within its plan's included usage: it shows the API list price of the same model, marked API price, or In plan where the catalog has no API entry of that model.${WARNED}`, "num mid-only")}
${column("release_date", COLUMN.released, "When the model was released, as models.dev records it. It is the model's date: the same at every provider.", "wide-only")}
${column(null, COLUMN.lifetime, `How long a cached prompt can be relied on (safe.cache_short, safe.cache_long): short, what a request gets without asking for a lifetime; long, what it gets when it asks for a longer one. No cache: a source states that the entry does not cache. No safe lifetime: evaluations found no time at all that can be relied on.${WARNED}`, "life-col")}${options.cacheManagement ? `
${column(null, COLUMN.cache_management, "Where pi-cache-keeper can keep this entry's cache warm and compact before it expires, once you turn it on, on a cache lifetime that was checked: direct from Pi, through Provimux.", "cache-management-col")}` : ""}
${column("verified", COLUMN.source, "Where the entry comes from, with the date each source's record of this entry last changed.")}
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
<td class="life-col" data-label="${COLUMN.lifetime}">${lifetimeCell(entry, href, options.today)}</td>${options.cacheManagement ? `
<td class="cache-management-col" data-label="${COLUMN.cache_management}">${cacheManagementCell(entry.cache_management)}</td>` : ""}
<td class="nowrap source-col" data-label="${COLUMN.source}">${sourcesHtml(entry, options, false, listed?.source)}</td>
</tr>`;
}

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
    // or the minute. The first of its charges in effect stands in the cell, with its name; the rest are on its page.
    const other = leadingRate(ratesAt(entry.pricing, at));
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
