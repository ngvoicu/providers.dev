import type { ProviderSummary, Summary } from "../entries.ts";
import { pricingCitationView, type PromotionNote } from "../introductory.ts";
import { calculatorHref, entryHref, escapeHtml as e, exact, introductoryWords, modelHref, priceDisplayTime, usdUnrounded, type Today } from "../format.ts";
import type { JsonObject } from "../merge.ts";
import { visibleIntroductory, visiblePricingRules } from "../price-at.ts";
import type { SafeQuantity } from "../safe.ts";
import { blankReason, QUANTITY_LABEL, safeText, safeWarning, warnId, wholePriceWarning, windowNote } from "../safe-view.ts";
import { NS, type MetaPi, type ModelExtension } from "../schema.ts";
import { UNKNOWN, DASH, muted, IN_PLAN, ACCESS_LABEL, copyButton, type CacheAges, LISTED_PRICE, OWN_PRICE, ownPrice, FREE, meterLabel, meterRank, rateHtml, evidenceList, show, sourceOf } from "./words.ts";
import { sourcesHtml } from "./row.ts";
import { priceSection } from "./price.ts";
import { evaluationsTable } from "./evaluations.ts";
import { requestControlTable, clientDefaultLines, measuredLimitRows, cacheDocumented } from "./controls.ts";
import { piSection } from "./pi.ts";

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
  /** Pi's catalog supplies the source link and the absence state; entry dates come from summary.changed. */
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
  // The sources of the entry, each with its own source-record date.
  const sources = sourcesHtml(summary, { today }, true);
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
  ${piSection(extension.pi, summary.changed["pi.dev"], view.pi)}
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
