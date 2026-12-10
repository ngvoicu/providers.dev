import { settingsText, toolsText } from "./cache.ts";
import { apiLink } from "./catalog-view.ts";
import type { ProviderSummary, Summary } from "./entries.ts";
import { compactTokens, compactTokensDown, entryHref, escapeHtml as e, exact, isStale, plural, type Today } from "./format.ts";
import type { WindowBound } from "./limits.ts";
import { LISTED_PAGE, LISTING_SOURCES, type Listing, type ListingEvidence, type ListingModel, type ListingSource } from "./listings.ts";
import { COLUMN, copyButton, evaluationStrip, promptText, proxyAskedText, rowHtml, stripHead, tableHead, type RowListed } from "./render.ts";
import type { CacheEvaluationRecord, CanonicalModelDetail, Correction, LimitEvaluationRecord } from "./resources.ts";
import type { Meta, MetaPi } from "./schema.ts";

// ---- a provider's models: one table, its entries first, then the models its lists name that have no entry here,
// folded under them. Printed from /api/v1/providers/{provider} and /api/v1/listings/{provider} as the API gives them.

type Access = ProviderSummary["providers_dev"]["access"];

/** A list in words: what it is and, for the vendor's own list, the client that read it. */
function listName(source: ListingSource, listing: Listing, access: Access): string {
  if (source === "listed") {
    const client = listing.client_label ?? listing.client ?? "a client";
    return access === "subscription" ? `The vendor's own model list, read on a subscription login through ${client}` : `The vendor's own model list, read through ${client}`;
  }
  return { "providers.dev": "A list providers.dev states, with evidence", "models.dev": "models.dev's list of this provider", "pi.dev": "Pi's catalog of this provider" }[source];
}
/** A model's mark of a list, in its hover text: "On the vendor's own model list, read through …". */
const onList = (source: ListingSource, listing: Listing, access: Access): string => `On ${listName(source, listing, access).replace(/^(The|A) /, (word) => word.toLowerCase())}.`;
/** What the date beside a list's mark is, in its hover text. */
const LIST_DATE_WORD: Record<ListingSource, string> = {
  listed: "The day the vendor's list was read.",
  "providers.dev": "Date of the newest providers.dev evidence for this list.",
  "models.dev": "models.dev's list of this provider last changed on this date.",
  "pi.dev": "Pi's catalog of this provider last changed on this date.",
};
const LIST_MARK_CLASS: Record<Exclude<ListingSource, "listed">, string> = { "providers.dev": "origin added", "models.dev": "origin upstream", "pi.dev": "origin pi" };
const importedChangedTitle = (source: "models.dev" | "pi.dev", date: string): string =>
  source === "models.dev"
    ? date === "2026-11-13" ? "Unchanged in models.dev since 2026-11-13 (first import)." : "Last changed in models.dev on this date."
    : date === "2026-11-20" ? "Unchanged in Pi's catalog since 2026-11-20 (first import)." : "Last changed in Pi's catalog on this date.";

/**
 * A list's mark and its date, as a pair like an entry's sources. The vendor's own list is named by how it was read:
 * "subscription" where the provider is a subscription login. A list read or stated by providers.dev's side is evidence
 * and is marked stale by the published threshold; an import never is.
 */
function listPair(source: ListingSource, listing: Listing, access: Access, today: Today, title: string, listedAt = listing.lists[source]?.listed_at ?? null, dateTitle = LIST_DATE_WORD[source]): string {
  const mark = source === "listed"
    ? `<span class="badge listed" title="${e(title)}">${access === "subscription" ? "subscription" : "vendor list"}</span>`
    : `<span class="${LIST_MARK_CLASS[source]}" title="${e(title)}">${source}</span>`;
  const own = source === "listed" || source === "providers.dev";
  const dated = !listedAt ? "<span></span>" : own && isStale(listedAt, today)
    ? `<span class="stale" title="${e(`${dateTitle} More than ${plural(today.stale_after_days, "day")} ago.`)}">${e(listedAt)} · stale</span>`
    : `<span class="muted date" title="${e(dateTitle)}">${e(listedAt)}</span>`;
  return `${mark}${dated}`;
}

/**
 * What the vendor's own list is, said once on the provider's page beside its date: the models one account was offered
 * on that day, not the vendor's whole catalogue. It names no plan and no account.
 */
export const LISTED_ONE_ACCOUNT = "Read from one account's model list on that date; other plans may offer more or fewer models.";

/** What a piece of a listing's evidence is, in words, one and several: the discovery file, models.dev, an evaluation, a document. */
function evidenceWhat(item: ListingEvidence): [string, string] {
  if (item.url === LISTED_PAGE) return ["the vendor's list as read", "the vendor's list as read"];
  const host = URL.canParse(item.url) ? new URL(item.url).hostname.replace(/^www\./, "") : "";
  if (host === "models.dev") return ["models.dev's records", "models.dev's records"];
  if (item.kind === "measured") return ["an evaluation", "evaluations"];
  const at = host ? ` at ${host}` : "";
  return item.kind === "documented" ? [`a document${at}`, `documents${at}`] : [`a list${at}`, `lists${at}`];
}

/** What the folded documents of a listing's line are, in its hover text. */
export const DOCUMENTS_FOLD_TITLE = "The documents providers.dev's statements about the listed models cite, grouped by site. Each link's hover text quotes the document.";

/**
 * The evidence of a listing, each piece once (by address), named by what it is, with its date; its note in the hover
 * text. Pieces that are the same thing (several evaluations) are one group, numbered. The documents (evidence of
 * providers.dev's statements of the models' fields) are folded behind one item with their count, so that a page with
 * many of them keeps a short line; it opens to the same groups.
 */
function evidenceLine(evidence: ListingEvidence[]): string {
  const seen = new Set<string>();
  const groups = new Map<string, { many: string; items: ListingEvidence[] }>();
  for (const item of evidence) {
    if (seen.has(item.url)) continue;
    seen.add(item.url);
    const [one, many] = evidenceWhat(item);
    (groups.get(one) ?? groups.set(one, { many, items: [] }).get(one)!).items.push(item);
  }
  if (seen.size === 0) return "";
  const link = (item: ListingEvidence, text: string): string => `<a href="${e(item.url)}"${item.note ? ` title="${e(item.note)}"` : ""}>${text}</a>`;
  const part = ([one, { many, items }]: [string, { many: string; items: ListingEvidence[] }]): string => {
    if (items.length === 1) return link(items[0]!, `${e(one)}, ${e(items[0]!.date)}`);
    const dates = [...new Set(items.map((item) => item.date))].sort();
    const span = dates.length === 1 ? dates[0]! : `${dates[0]!} to ${dates[dates.length - 1]!}`;
    return `${exact(items.length)} ${e(many)}, ${e(span)}: ${items.map((item, at) => link(item, String(at + 1))).join(" ")}`;
  };
  const isDocuments = ([, { items }]: [string, { items: ListingEvidence[] }]): boolean => items[0]!.kind === "documented" && evidenceWhat(items[0]!)[0] !== "models.dev's records";
  const parts = [...groups].filter((group) => !isDocuments(group)).map(part);
  const documents = [...groups].filter(isDocuments);
  const count = documents.reduce((sum, [, { items }]) => sum + items.length, 0);
  if (count > 0) {
    parts.push(`<details class="evidence-fold"><summary title="${e(DOCUMENTS_FOLD_TITLE)}">${plural(count, "document")}</summary> ${documents.map(part).join(" · ")}</details>`);
  }
  return ` · ${seen.size === 1 ? "Source" : "Sources"}: ${parts.join(" · ")}`;
}

/** The facts row of the provider's page: each list with its date, how many models it names in the hover text. */
function listsFact(listing: Listing | null, access: Access, today: Today): string {
  if (!listing) return '<span class="muted">None yet: no source gives a list of this provider\'s models.</span>';
  const pairs = LISTING_SOURCES.flatMap((source) => {
    const list = listing.lists[source];
    return list ? [listPair(source, listing, access, today, `${listName(source, listing, access)}: ${plural(list.model_count, "model")}.`)] : [];
  });
  const evidence = evidenceLine(listing.evidence);
  const listedAt = listing.lists.listed?.listed_at ?? null;
  const oneAccount = listing.lists.listed ? `<div class="hint mt-1">The vendor's list${listedAt ? `, ${e(listedAt)}` : ""}. ${e(LISTED_ONE_ACCOUNT)}</div>` : "";
  return `<span class="sources side">${pairs.join("")}</span>${oneAccount}<div class="hint mt-1"><a href="/docs/methodology/#listings">How the lists are joined</a>${evidence}</div>`;
}

const LISTING_UNKNOWN = '<span class="unknown" title="No source states it. Unknown is not zero and not unlimited.">Unknown</span>';
const from = (source: ListingSource | null): string => (source ? ` From ${source === "listed" ? "the vendor's own list" : source === "pi.dev" ? "Pi's catalog" : source}.` : "");
const listingTokens = (value: number | null, source: ListingSource | null): string =>
  value === null ? LISTING_UNKNOWN : `<span title="${e(`${exact(value)} tokens.${from(source)}`)}">${compactTokens(value)}</span>`;

/** A day as words: "November 30, 2026". */
const longDate = (day: string): string => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", year: "numeric", month: "long", day: "numeric" });

/** Lines under a model's id: the plan names the vendor's list attaches, as it writes them, a model hidden in its picker, and the day the provider removes it. */
function listedNotes(model: ListingModel): string {
  return [
    model.plans.length > 0 ? `<div class="hint" title="${e(`Plan names the vendor's list attaches to the model, as it writes them.${from(model.sources.plans)}`)}">Plans: ${model.plans.map(e).join(", ")}</div>` : "",
    model.hidden === true ? `<div class="hint" title="${e(`The vendor's list marks the model as not shown in its model picker.${from(model.sources.hidden)}`)}">Hidden in the vendor's picker</div>` : "",
    model.removed_on !== null ? `<div class="hint removed-on" title="${e(`The provider's own page gives this day for the model's removal.${from(model.sources.removed_on)}`)}">Removed on ${e(longDate(model.removed_on))}</div>` : "",
  ].join("");
}

/**
 * A limit of the listing in an entry's row, where the entry states none: the figure, then the mark of the list it is
 * from, as in the Source column. Its hover text says that it is the list's figure and not an evaluation's.
 */
function listedLimit(value: number | null, source: ListingSource | null, listing: Listing, access: Access): string | null {
  if (value === null || source === null) return null;
  const name = listName(source, listing, access).replace(/^(The|A) /, (word) => word.toLowerCase());
  const date = listing.lists[source]?.listed_at ?? null;
  const said = `${exact(value)} tokens, as stated in ${name}${date ? ` on ${date}` : ""}. The entry states no value of its own and providers.dev has not measured it.`;
  const mark = source === "listed" ? `<span class="badge listed">vendor list</span>` : `<span class="${LIST_MARK_CLASS[source]}">${source}</span>`;
  return `<span class="listed-figure" title="${e(said)}"><span>${compactTokens(value)}</span>${mark}</span>`;
}

/**
 * What the page adds to an entry's row from the listing: its plan names, the vendor's own list where it names the
 * entry, and the listing's context window and max output, which the row shows only where the entry has none of its own.
 */
function entryListed(listing: Listing | null, access: Access, today: Today): Record<string, RowListed> {
  const listed: Record<string, RowListed> = {};
  if (!listing) return listed;
  for (const model of listing.models ?? []) {
    if (!model.entry) continue;
    const source = model.listed_by.includes("listed") ? listPair("listed", listing, access, today, onList("listed", listing, access)) : "";
    const fill = {
      input_window: listedLimit(model.context_window, model.sources.context_window, listing, access),
      max_output: listedLimit(model.max_output, model.sources.max_output, listing, access),
    };
    listed[`${model.entry.provider}/${model.entry.model}`] = { note: listedNotes(model), source, fill };
  }
  return listed;
}

const NO_PRICE = '<span class="muted" title="providers.dev has no entry for this model at this provider, so no price.">–</span>';
const NOT_EVALUATED = '<span class="muted" title="providers.dev has no entry for this model at this provider: no cache evaluation, documented lifetime or price.">Not evaluated</span>';

/** A model a list names that has no entry on the page: what the lists state of it, in the entry table's columns. */
function listedRow(model: ListingModel, listing: Listing, access: Access, today: Today): string {
  const ref = model.entry ? `${model.entry.provider}/${model.entry.model}` : null;
  // A model no source names is printed by its id, once (the listing then gives the id as its name).
  const named = model.name !== null && model.name !== model.id;
  const name = e(model.name ?? model.id);
  const head = !named && !ref ? "" : ref ? `<a href="${e(entryHref(ref))}">${name}</a>` : `<span class="listed-name">${name}</span>`;
  const id = `<div class="id${head ? "" : " alone"}"><code>${e(model.id)}</code>${copyButton(model.id, "model id")}</div>`;
  const released = model.released === null ? LISTING_UNKNOWN : `<span class="muted date" title="${e(`Release date.${from(model.sources.released)}`)}">${e(model.released)}</span>`;
  const ownDate = (source: ListingSource): string | null =>
    source === "models.dev" ? model.changed["models.dev"] : source === "pi.dev" ? model.changed["pi.dev"] : listing.lists[source]?.listed_at ?? null;
  const ownTitle = (source: ListingSource): string =>
    source === "models.dev" ? importedChangedTitle(source, ownDate(source)!)
      : source === "pi.dev" ? importedChangedTitle(source, ownDate(source)!)
        : LIST_DATE_WORD[source];
  const pairs = model.listed_by.map((source) => listPair(source, listing, access, today, onList(source, listing, access), ownDate(source), ownTitle(source))).join("");
  return `<tr class="listed-only">
<th scope="row">${head}${id}${listedNotes(model)}</th>
<td class="num window-col" data-label="${COLUMN.input_window}">${listingTokens(model.context_window, model.sources.context_window)}</td>
<td class="num" data-label="${COLUMN.max_output}">${listingTokens(model.max_output, model.sources.max_output)}</td>
<td class="num mid-only no-price" data-label="${COLUMN.price}">${NO_PRICE}</td>
<td class="wide-only" data-label="${COLUMN.released}">${released}</td>
<td class="life-col" data-label="${COLUMN.lifetime}">${NOT_EVALUATED}</td>
<td class="nowrap source-col" data-label="${COLUMN.source}"><span class="sources">${pairs}</span></td>
</tr>`;
}

/**
 * The models of the listing that the table has no entry row for, folded under the entries behind one line that says
 * how many there are and what is missing. Open where there are no entries above it. The rows are in the listing's order.
 */
function moreModels(models: ListingModel[], listing: Listing, access: Access, today: Today, open: boolean): string {
  const count = open ? plural(models.length, "model") : plural(models.length, "more model");
  return `<tbody class="more-models" id="model-list"><tr class="fold"><td colspan="8"><details class="more-models"${open ? " open" : ""}><summary><span class="count">${count}</span> <span class="said">known from model lists only: no entry, so no price or cache data</span></summary></details></td></tr>${models.map((model) => listedRow(model, listing, access, today)).join("")}</tbody>`;
}

/**
 * The provider's models: its entries as the catalog prints them, with what its lists add to each (plan names, the
 * vendor's own list); then every model a list names that has no entry here. It prints the fields of the two answers
 * and works nothing out but the one thing a page may, whether a list read by providers.dev's side is stale.
 */
export function modelsTableHtml(provider: ProviderSummary, entries: Summary[], listing: Listing | null, imported: string, today: Today, pi?: MetaPi): string {
  const access = provider.providers_dev.access;
  const shown = new Set(entries.map((entry) => entry.ref));
  const rest = (listing?.models ?? []).filter((model) => !model.entry || !shown.has(`${model.entry.provider}/${model.entry.model}`));
  const links = [`<a href="/?provider=${e(provider.id)}">Filter and sort in the catalog</a>`, apiLink(`/api/v2/providers/${encodeURIComponent(provider.id)}`), ...(listing ? [apiLink(`/api/v2/readings/${encodeURIComponent(provider.id)}`)] : [])];
  const head = `<div class="mt-8 flex flex-wrap items-end justify-between gap-3"><h2 id="models" class="!m-0">Models</h2><p class="hint">${links.join(" · ")}</p></div>`;
  if (entries.length === 0 && rest.length === 0) return `${head}<p class="empty">No models are listed for this provider. What providers.dev leaves out of the catalog is listed under <a href="/evidence/#issues">Dataset issues</a>.</p>`;
  const listed = entryListed(listing, access, today);
  const rows = entries.length ? `<tbody>${entries.map((entry) => rowHtml(entry, { today, imported, pi, hideProvider: true, listed })).join("")}</tbody>` : "";
  const more = listing && rest.length ? moreModels(rest, listing, access, today, entries.length === 0) : "";
  return `${head}<div class="scroll mt-3"><table class="entries models stack-tablet"><caption class="sr-only">Models at ${e(provider.name)}</caption><thead>${tableHead({ hideProvider: true })}</thead>${rows}${more}</table></div>`;
}

export function providerHtml(provider: ProviderSummary, entries: Summary[], listing: Listing | null, imported: string, today: Today, pi?: MetaPi): string {
  const extension = provider.providers_dev;
  const access = { api: "API key, billed by use", subscription: "Subscription login", unknown: "Unclassified" };
  return `<p class="crumbs"><a href="/providers/">Providers</a> / ${e(provider.name)}</p><h1>${e(provider.name)}</h1>
    <p class="id mt-1"><code>${e(provider.id)}</code><button type="button" class="copy" data-copy="${e(provider.id)}">Copy</button><span class="origin ${provider.origin}">${provider.origin === "added" ? "providers.dev" : "models.dev"}</span>${provider.doc ? `<a href="${e(provider.doc)}" rel="noopener">Documentation ↗</a>` : ""}</p>
    <dl class="mt-6 grid max-w-4xl grid-cols-[9rem_1fr] gap-x-4 gap-y-3 text-[0.9rem]"><dt class="muted">Access</dt><dd><strong>${access[extension.access]}</strong><div class="hint">${e(extension.access_basis)}${extension.access_source ? ` <a href="${e(extension.access_source)}">Source</a>` : ""}</div></dd><dt class="muted">Entries</dt><dd>${exact(provider.entry_count)}, ${exact(provider.evidence_entry_count)} with providers.dev evidence</dd><dt class="muted">Model lists</dt><dd>${listsFact(listing, extension.access, today)}</dd>
    ${provider.env.length ? `<dt class="muted">Key variables</dt><dd>${provider.env.map((name) => `<code class="mr-2">${e(name)}</code>`).join("")}</dd>` : ""}
    ${extension.note ? `<dt class="muted">Note</dt><dd>${e(extension.note)}</dd>` : ""}
    ${extension.evidence.length ? `<dt class="muted">Evidence</dt><dd>${extension.evidence.map((item) => `<div><span class="badge ${item.kind}">${e(item.kind)}</span> <a href="${e(item.url)}">Source</a> <span class="muted">${e(item.date)}</span></div>`).join("")}</dd>` : ""}</dl>
    ${modelsTableHtml(provider, entries, listing, imported, today, pi)}`;
}

/** An input window as the entry table prints it: "≥" before it and rounded down where it is a lower bound; or in full. */
function windowFigure(w: { tokens: number; bound: WindowBound | null }, full = false): string {
  if (w.bound === "at_least") return `≥ ${full ? exact(w.tokens) : compactTokensDown(w.tokens)}`;
  return full ? exact(w.tokens) : compactTokens(w.tokens);
}

/** An input window in words, for the hover text: the exact tokens, "at least" where it is a bound. */
const windowWords = (w: { tokens: number; bound: WindowBound | null }): string => `${w.bound === "at_least" ? "at least " : ""}${exact(w.tokens)} tokens`;

/**
 * The context window of a model, as a page names the safe input window, as the API publishes it: `input_window_min`
 * to `input_window_max`, "≥" at an end that is a lower bound, `input_window_unknown_count`, and
 * `input_window_reference`, the lab's own entry. It compares no values and looks up no entry: every figure is a field
 * of the model.
 */
function modelWindowTile(model: CanonicalModelDetail, providerNames: Record<string, string>): string {
  const { entry_count: entries, input_window_min: min, input_window_max: max, input_window_unknown_count: unknown } = model;
  const lines: string[] = [];
  let value: string;
  if (min === null || max === null) {
    value = '<span class="muted">Unknown</span>';
    lines.push(entries === 1 ? "No source states one" : `No source states one at any of its ${exact(entries)} entries`);
  } else {
    const same = min.tokens === max.tokens && min.bound === max.bound;
    // Two ends that round to the same figure are written out in full.
    const full = !same && windowFigure(min) === windowFigure(max);
    const said = same ? `${windowWords(min)}, ${min.entry_ref}${entries === 1 ? "" : ", the same at every entry that has one"}.` : `Smallest: ${windowWords(min)}, ${min.entry_ref}. Largest: ${windowWords(max)}, ${max.entry_ref}.`;
    value = `<span title="${e(said)}">${same ? windowFigure(min) : `${windowFigure(min, full)} to ${windowFigure(max, full)}`}</span> <span class="unit">tokens</span>`;
    const where = !same ? "Smallest to largest among its entries" : entries === 1 ? "Its only entry" : unknown > 0 ? "The same at every entry that has one" : entries === 2 ? "The same at both entries" : `The same at all ${exact(entries)} entries`;
    lines.push(unknown === 0 ? where : `${where}; unknown at ${exact(unknown)} of ${exact(entries)}`);
    if (min.bound === "at_least" || max.bound === "at_least") lines.push("≥ marks a lower bound");
  }
  // The lab's own entry, where the model has one: its context window as the API publishes it with the model.
  if (model.reference_ref !== null) {
    const w = model.input_window_reference;
    const said = `The lab's own entry, ${model.reference_ref}: ${w ? windowWords(w) : "unknown"}.`;
    lines.push(`<span title="${e(said)}">At ${e(providerNames[model.lab] ?? model.lab)}: ${w ? windowFigure(w) : "unknown"}</span>`);
  }
  return `<div class="tile"><div class="label">Context window</div><div class="value small">${value}</div><div class="foot">${lines.map((line) => `<div>${line}</div>`).join("")}</div></div>`;
}

export function modelHtml(model: CanonicalModelDetail, providerNames: Record<string, string>, imported: string, today: Today, pi?: MetaPi): string {
  const range = (low: number | null, high: number | null): string => low === null || high === null ? "Unknown" : low === high ? compactTokens(low) : `${compactTokens(low)} to ${compactTokens(high)}`;
  const tile = (label: string, value: string, foot: string): string => `<div class="tile"><div class="label">${label}</div><div class="value small">${value}</div><div class="foot">${foot}</div></div>`;
  // The two limits first, as on an entry's page, then the two counts. The context window is the safe input window.
  return `<p class="crumbs"><a href="/models/">Models</a> / ${e(model.name)}</p><h1>${e(model.name)}</h1><p class="id mt-1"><code>${e(model.id)}</code><button type="button" class="copy" data-copy="${e(model.id)}">Copy</button></p>
    <div class="tiles mt-6">${modelWindowTile(model, providerNames)}${tile("Maximum output", `${range(model.max_output_min, model.max_output_max)} <span class="unit">tokens</span>`, "Smallest to largest among its entries")}${tile("Entries", exact(model.entry_count), `${exact(model.subscription_entry_count)} by subscription`)}${tile("With providers.dev evidence", exact(model.evidence_entry_count), "Corrections or evaluations")}</div>
    ${model.reference_ref ? `<p class="note mt-5">Reference entry: <a href="${e(entryHref(model.reference_ref))}"><code>${e(model.reference_ref)}</code></a>. Values below are specific to each provider and access method.</p>` : ""}
    <div class="scroll mt-5"><table class="entries stack-tablet"><caption class="sr-only">Entries for ${e(model.name)}</caption><thead>${tableHead({})}</thead><tbody>${model.entries.map((entry) => rowHtml(entry, { today, imported, pi, providerNames })).join("")}</tbody></table></div><p class="hint mt-3">${apiLink(`/api/v2/entries?canonical_id=${encodeURIComponent(model.id)}`)}</p>`;
}

/** The evidence, whole: every correction, added provider and evaluation on one page, with no paging (docs/design/static-at-deploy.md, D2). */
export function evidenceHtml(meta: Meta, corrections: readonly Correction[], added: readonly ProviderSummary[], runs: readonly CacheEvaluationRecord[], limits: readonly LimitEvaluationRecord[], today: Today): string {
  // The age columns of the strips are the published ones, `cache_ages_s` of /api/v1/meta.
  const ages = meta.cache_ages_s;
  const agesInRow = stripHead(ages, "row");
  const number = (value: number | null): string => value === null ? '<span class="muted">Unknown</span>' : exact(value);
  return `<h1>Evidence</h1><p class="lead mt-3">Corrections and evaluations published by providers.dev. Evidence older than ${plural(today.stale_after_days, "day")} is marked stale. To propose a correction or ask for an evaluation, see <a href="/docs/contributing/">Contributing</a>.</p>
    <dl class="stats mt-8"><div><dt>Corrected entries</dt><dd>${exact(meta.counts.corrected_entries)}</dd></div><div><dt>Added providers</dt><dd>${exact(meta.counts.added_providers)}</dd></div><div><dt>Cache evaluations</dt><dd>${exact(meta.counts.cache_evaluations)}</dd></div><div><dt>Measured limits</dt><dd>${exact(meta.counts.limit_evaluations)}</dd></div></dl>
    <h2 id="corrections">Corrections</h2>${corrections.map(({ change, entry_refs }) => `<div class="change !max-w-none"><p><code>${e(change.path)}</code>: ${change.op === "set" ? `<code>${e(JSON.stringify(change.value))}</code>` : change.op === "unknown" ? "Unknown" : "Removed"}. models.dev: ${change.had_upstream ? `<code>${e(JSON.stringify(change.upstream))}</code>` : "Not provided"}.</p><p class="muted mt-1">${e(change.reason)}</p><ul class="evidence">${change.evidence.map((item) => `<li><span class="badge ${item.kind}">${e(item.kind)}</span> <a href="${e(item.url)}">Source</a> <span class="muted date">${e(item.date)}</span></li>`).join("")}</ul><details><summary>${exact(entry_refs.length)} entries</summary><p class="mt-1 flex flex-wrap gap-x-3 gap-y-1">${entry_refs.map((ref) => `<a href="${e(entryHref(ref))}"><code>${e(ref)}</code></a>`).join("")}</p></details></div>`).join("") || '<p class="muted">No corrections.</p>'}<p class="hint mt-3">${apiLink("/api/v2/entries?origin=modified,added")} (add <code>?expand=evidence</code> on an entry)</p>
    <h2 id="added">Added providers</h2><div class="scroll"><table class="entries stack-phone"><thead><tr><th>Provider</th><th>Access</th><th class="num">Entries</th></tr></thead><tbody>${added.map((provider) => `<tr><th><a href="/providers/${e(provider.id)}/">${e(provider.name)}</a></th><td class="span-row" data-label="Access">${e(provider.providers_dev.access_basis)}</td><td class="num" data-label="Entries">${exact(provider.entry_count)}</td></tr>`).join("")}</tbody></table></div>
    <h2 id="cache">Cache evaluations</h2><p class="hint mb-3">Observed hit percentages by exact age, for the client and request setting shown.</p><details><summary>${exact(runs.length)} cache evaluations</summary><div class="scroll mt-3"><table class="entries stack-tablet"><thead><tr><th>Entry</th><th>Measured through</th><th class="strip-col">Served from cache, % by age${stripHead(ages, "column")}</th><th>Date</th><th>Evidence</th></tr></thead><tbody>${runs.map((run) => `<tr><th scope="row"><a href="${e(entryHref(run.entry_ref))}#cache">${e(run.entry_name)}</a><div class="id"><code>${e(run.entry_ref)}</code></div></th><td class="span-row" data-label="Measured through">${e(run.route_label)}<div class="hint">${e(run.client_label)} · ${e(toolsText(run.tools))} · ${e(promptText(run.prompt_tokens))} · ${e(settingsText(run.request_settings))}${proxyAskedText(run) ? ` · ${e(proxyAskedText(run)!)}` : ""}${run.why_not === "thin" ? " · Held back" : ""}</div></td><td class="strip-col" data-label="Served from cache, % by age">${agesInRow}${evaluationStrip(run, ages)}</td><td class="${isStale(run.date, today) ? "stale" : "muted date"}" data-label="Date">${e(run.date)}</td><td data-label="Evidence"><a href="${e(run.source)}">Raw result</a></td></tr>`).join("")}</tbody></table></div><p class="hint mt-3">${apiLink("/api/v2/entries?evaluated=true")} (add <code>?expand=evaluations</code> on an entry)</p></details>
    <h2 id="limits">Measured limits</h2><p class="hint">All limits in tokens.</p><div class="scroll mt-3"><table class="entries stack-tablet"><thead><tr><th>Entry</th><th>Date</th><th>Measured through</th><th class="num">Context</th><th class="num">Input accepted</th><th class="num">Input refused</th><th class="num">Output limit</th><th class="num">Requested output accepted</th><th>Evidence</th></tr></thead><tbody>${limits.map((limit) => `<tr><th scope="row"><a href="${e(entryHref(limit.entry_ref))}#limits">${e(limit.entry_name)}</a><div class="id"><code>${e(limit.entry_ref)}</code></div></th><td data-label="Date">${e(limit.date ?? "Unknown")}</td><td class="span-row" data-label="Measured through">${e(limit.route_label)}<div class="hint">${e(limit.client_label)}</div></td>${([[limit.context, "Context"], [limit.input_accepted, "Input accepted"], [limit.input_refused, "Input refused"], [limit.output, "Output limit"], [limit.output_accepted, "Requested output accepted"]] as const).map(([value, label]) => `<td class="num" data-label="${label}">${number(value)}</td>`).join("")}<td data-label="Evidence"><a href="${e(limit.source)}">Raw result</a></td></tr>`).join("")}</tbody></table></div>
    <p class="hint mt-3">${apiLink("/api/v2/entries?evaluated=true")} (add <code>?expand=evaluations</code> on an entry)</p>
    <h2 id="issues">Dataset issues</h2><ul class="prose">${meta.issues.map((issue) => `<li><span class="badge plain">${e(issue.level)}</span> <code>${e(issue.target)}</code> ${e(issue.message)}</li>`).join("")}${meta.exclusions.map((item) => item.kind === "rule" ? `<li><span class="badge plain">left out</span> ${e(item.leaves_out ?? item.target)}: ${e(item.entries === 1 ? "1 entry" : `${exact(item.entries)} entries`)}. ${e(item.reason)} <span class="hint">${e(item.date ?? "")}</span></li>` : `<li><span class="badge plain">excluded</span> <code>${e(item.target)}</code> ${e(item.reason)}</li>`).join("")}</ul><p class="hint mt-3">${apiLink("/api/v2/meta")}</p>`;
}
