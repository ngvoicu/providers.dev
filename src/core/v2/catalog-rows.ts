// Shared table header and row renderer for the catalog explorer, driven strictly by /api/v2/entries (SummaryJSON).
// Used by both server-side rendering (src/core/catalog-view.ts) and the browser script (src/client/explorer.ts) so
// initial HTML, interactive filters/sorts, and copied API URLs stay 100% identical.
import {
  compactTokens,
  entryHref,
  escapeHtml as e,
  exact,
  isStale,
  ORIGIN_LABEL,
  ORIGIN_TITLE,
  plural,
  usdUnrounded,
  type Today,
} from "../format.ts";
import type { SummaryJSON } from "./contract.ts";

export interface CatalogRowOptions {
  today: Pick<Today, "date" | "stale_after_days">;
  /** Date of the models.dev import (YYYY-MM-DD), shown next to the models.dev source mark. */
  imported?: string | undefined;
  providerNames?: Readonly<Record<string, string>> | undefined;
}

const UNKNOWN = '<span class="unknown" title="The source does not say. Unknown is not zero and not unlimited.">Unknown</span>';
const UNKNOWN_CACHE = '<span class="unknown" title="The source does not say. Unknown is not zero and not no.">Unknown</span>';
const DASH = '<span class="muted">–</span>';
const FREE = '<span class="price">Free</span>';
const ACCESS_LABEL = { api: "API key", subscription: "Subscription", unknown: "Unclassified" } as const;
const WARN_SIGN = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path class="tri" d="M7.13 1.98a1 1 0 0 1 1.74 0l6.2 11.03A1 1 0 0 1 14.2 14.5H1.8a1 1 0 0 1-.87-1.49z"/><path class="bang" d="M8 5.6v4.1M8 11.9v.05"/></svg>';
const CONFLICT_NOTE = " A warning sign marks a value whose primary sources do not all agree: open the entry for each source's statement.";
const OWN_PRICE = "The price the provider documents for this entry itself, on this subscription. Its source is under Price on the entry's page.";
const REFERENCE_PRICE = "A reference: the API list price of the equivalent API entry. Within the plan's included usage a subscription is not billed per token; open the entry for details.";

function conflictMark(href: string, what: string): string {
  const label = `Not all sources agree: ${what}`;
  return `<a class="warn-sign" href="${e(href)}" title="${e(`${label}. Open the entry for each source's statement.`)}" aria-label="${e(label)}">${WARN_SIGN}</a>`;
}

function copyEntryButton(ref: string): string {
  return `<button type="button" class="copy" data-copy="${e(ref)}" aria-label="Copy entry id" title="Copy entry id">Copy</button>`;
}

function dateTag(date: string | null, today: Pick<Today, "date" | "stale_after_days">): string {
  if (!date) return "";
  return isStale(date, today)
    ? `<span class="stale" title="The newest providers.dev evidence for this entry is from ${e(date)}, more than ${plural(today.stale_after_days, "day")} ago.">${e(date)} · stale</span>`
    : `<span class="muted date" title="Date of the newest providers.dev evidence.">${e(date)}</span>`;
}

function windowTitle(inputWindow: number, context: number | null): string {
  const total = context !== null && context > inputWindow ? ` ${exact(context)} including the response.` : "";
  return `${exact(inputWindow)} tokens.${total}`;
}

function priceCell(entry: SummaryJSON, warn: string): string {
  const { input, output, basis, conditional } = entry.price;
  const conditionNote = conditional ? '<div class="hint">Conditional rates</div>' : "";
  const cell = (html: string): string => `<span class="safe-cell">${warn}${html}</span>`;
  if (input === null && output === null) return cell(UNKNOWN) + conditionNote;
  const pair = `<span class="price">${input === null ? DASH : usdUnrounded(input)} <span class="muted">/</span> ${output === null ? DASH : usdUnrounded(output)}</span>`;
  if (entry.access === "subscription" && basis === "per_use") {
    const amount = input === 0 && output === 0 ? FREE : pair;
    return `<span class="price-inherited" title="${e(OWN_PRICE)}">${cell(amount)}<span class="price-from">Provider's price</span></span>${conditionNote}`;
  }
  if (basis === "reference") {
    return `<span class="price-inherited" title="${e(REFERENCE_PRICE)}">${cell(pair)}<span class="price-from">API price</span></span>${conditionNote}`;
  }
  return cell(pair) + conditionNote;
}

function cacheCell(entry: SummaryJSON, href: string, warn: string): string {
  const value = entry.cache === "yes"
    ? `<a class="plain" href="${e(href)}#cache" title="Prompt caching supported. Open the entry for lifetimes and checks.">Supported</a>`
    : entry.cache === "no"
      ? `<a class="plain" href="${e(href)}#cache" title="Prompt caching not supported.">Not supported</a>`
      : UNKNOWN_CACHE;
  return `<span class="safe-cell">${value}${warn}</span>`;
}

function sourcesCell(entry: SummaryJSON, options: CatalogRowOptions): string {
  const parts: string[] = [];
  if (entry.origin !== "added") {
    const date = options.imported ? `<span class="muted date" title="Imported from models.dev on this date.">${e(options.imported)}</span>` : "<span></span>";
    parts.push(`<span class="origin upstream" title="${e(ORIGIN_TITLE.upstream)}">${ORIGIN_LABEL.upstream}</span>${date}`);
  }
  if (entry.origin !== "upstream") {
    parts.push(`<span class="origin added" title="${e(ORIGIN_TITLE[entry.origin])}">${ORIGIN_LABEL.added}</span>${dateTag(entry.verified, options.today) || "<span></span>"}`);
  }
  return `<span class="sources">${parts.join("")}</span>`;
}

export function catalogTableHead(options: { sortable?: boolean; sort?: string; order?: string }): string {
  const column = (key: string | null, label: string, title: string, className = ""): string => {
    const current = key && options.sort === key ? ` aria-sort="${options.order === "desc" ? "descending" : "ascending"}"` : "";
    const inner = options.sortable && key
      ? `<button type="button" data-sort="${key}" title="${e(title)} Click to sort.">${label}<span class="arrow" aria-hidden="true"></span></button>`
      : `<span title="${e(title)}">${label}</span>`;
    return `<th scope="col" class="${className}"${current}>${inner}</th>`;
  };
  return `<tr>
${column("name", "Model", "The model's name and its id at this provider.")}
${column("provider", "Provider", "Who serves it, and how it is reached.")}
${column("input_window", "Context window", `The most input one request can carry on this entry, in tokens (limits.input_window).${CONFLICT_NOTE}`, "num window-col")}
${column("max_output", "Max output", `The most tokens one response can hold (limits.max_output). A maximum, not a default.${CONFLICT_NOTE}`, "num")}
${column("price_in", "Price in / out", `Standard synchronous text price in US dollars per million tokens at base context, input then output (price.input, price.output). Conditional rates marks an entry with conditional rules: open the entry for those. A subscription is not billed per token within its plan's included usage: where an API reference exists it is marked API price.${CONFLICT_NOTE}`, "num mid-only")}
${column("release_date", "Released", "When the model was released, as models.dev records it. It is the model's date: the same at every provider.", "wide-only")}
${column(null, "Caching", `Prompt caching support (cache): open the entry for retention lifetimes and evaluation results.${CONFLICT_NOTE}`, "life-col")}
${column("verified", "Source", "Where the entry comes from, with a date per source: the import from models.dev and the newest providers.dev evidence. Open an entry or provider page for Pi's catalog.")}
</tr>`;
}

export function catalogRowHtml(entry: SummaryJSON, options: CatalogRowOptions): string {
  const ref = `${entry.provider}/${entry.model}`;
  const href = entryHref(ref);
  const provider = options.providerNames?.[entry.provider] ?? entry.provider;
  const accessKey = entry.access ?? "unknown";
  const access = accessKey === "api" ? "" : ` <span class="badge ${accessKey}" title="Access: ${ACCESS_LABEL[accessKey]}">${ACCESS_LABEL[accessKey]}</span>`;
  const status = entry.status ? ` <span class="badge">${e(entry.status)}</span>` : "";
  const conflicts = new Set(entry.source_conflicts);
  const windowWarn = conflicts.has("input_window") ? conflictMark(`${href}#limits`, "Context window") : "";
  const windowValue = entry.limits.input_window === null
    ? UNKNOWN
    : `<a class="plain" href="${e(href)}#limits" title="${e(windowTitle(entry.limits.input_window, entry.limits.context))}">${compactTokens(entry.limits.input_window)}</a>`;
  const outputWarn = conflicts.has("max_output") ? conflictMark(`${href}#limits`, "Maximum output") : "";
  const outputValue = entry.limits.max_output === null
    ? UNKNOWN
    : `<a class="plain" href="${e(href)}#limits" title="${e(`${exact(entry.limits.max_output)} tokens.`)}">${compactTokens(entry.limits.max_output)}</a>`;
  const priceWarn = conflicts.has("price") ? conflictMark(`${href}#price`, "Price") : "";
  const cacheWarn = conflicts.has("cache_short") || conflicts.has("cache_long") ? conflictMark(`${href}#cache`, "Cache lifetime") : "";
  return `<tr>
<th scope="row"><a href="${e(href)}">${e(entry.name)}</a>${status}<div class="id"><code>${e(entry.model)}</code>${copyEntryButton(ref)}</div></th>
<td class="provider-col" data-label="Provider"><a class="plain" href="/providers/${e(entry.provider)}/">${e(provider)}</a>${access}</td>
<td class="num window-col" data-label="Context window"><span class="safe-cell">${windowWarn}${windowValue}</span></td>
<td class="num" data-label="Max output"><span class="safe-cell">${outputWarn}${outputValue}</span></td>
<td class="num mid-only" data-label="Price in / out">${priceCell(entry, priceWarn)}</td>
<td class="wide-only" data-label="Released">${entry.release_date ? `<span class="muted date">${e(entry.release_date)}</span>` : UNKNOWN}</td>
<td class="life-col" data-label="Caching">${cacheCell(entry, href, cacheWarn)}</td>
<td class="nowrap source-col" data-label="Source">${sourcesCell(entry, options)}</td>
</tr>`;
}
