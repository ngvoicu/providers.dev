import type { ProviderSummary, Summary } from "../entries.ts";
import { pricingCitationView, type PromotionNote } from "../introductory.ts";
import { calculatorHref, entryHref, escapeHtml as e, exact, introductoryWords, modelHref, priceDisplayTime, usdUnrounded, type Today } from "../format.ts";
import type { JsonObject } from "../merge.ts";
import { bindingPool, pooledLifetime } from "../pooled.ts";
import { visibleIntroductory, visiblePricingRules } from "../price-at.ts";
import { withheldOnPurpose, type SafeQuantity } from "../safe.ts";
import { allAgesDetail, blankReason, measuredInsideSummary, originCell, originLine, originOf, otherPriceSummary, otherSources, priceOriginOf, QUANTITY_LABEL, safeText, safeWarning, warnId, wholePriceWarning, windowNote } from "../safe-view.ts";
import { NS, type MetaPi, type ModelExtension } from "../schema.ts";
import { UNKNOWN, DASH, muted, IN_PLAN, ACCESS_LABEL, copyButton, type CacheAges, LISTED_PRICE, OWN_PRICE, ownPrice, FREE, leadingRate, meterLabel, rateHtml, evidenceList, show, sourceOf } from "./words.ts";
import { sourcesHtml } from "./row.ts";
import { priceSection } from "./price.ts";
import { evaluationsTable } from "./evaluations.ts";
import { requestControlTable, clientDefaultLines, measuredLimitRows, cacheDocumented } from "./controls.ts";
import { piSection } from "./pi.ts";
import { cacheManagementTable } from "./cache-management.ts";
import { usedBySection, type UsedBy } from "./used-by.ts";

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
  /**
   * The entry as `/api/v3/readings/<provider>` gives it to the tools that read providers.dev (pi-cache-keeper,
   * pi-provimux, Provimux): its section Used by prints what they receive. Left out: the section names the tools and
   * what they read, without this entry's values.
   */
  usedBy?: UsedBy;
  /**
   * Where the entry's Inherited from links (src/core/pages.ts): the page of the entry it inherits from, or of that
   * entry's model, whichever is built. Null or left out: the id as text, no link. A link never names a page that is
   * not built.
   */
  inheritedHref?: string | null;
}

/** Default explanation under each safe quantity's label. */
const QUANTITY_HINT = {
  input_window: "The most input one request can carry, in tokens",
  max_output: "The most one response can hold. A maximum, not a default",
  cache_short: "Without asking for a lifetime, or with the shortest one",
  cache_long: "When the request asks for a longer lifetime",
} as const;

/**
 * Whether the maximum output depends on the request's mode: providers.dev withholds the one usable input because the
 * page publishes no input limit for every mode (`unknown_reason` not_published, with the withholding's own evidence),
 * and the maximum output is the provider's documentation on that very page, the largest of its modes. The reason under
 * the context window gives each mode's limits. Nothing else marks it: another source of the output, or another page.
 */
function modeDependentOutput(safe: Summary["safe"]): boolean {
  const input = safe.input_window;
  const reason = input.unknown_reason;
  if (reason?.kind !== "not_published" || reason.evidence_url === null || !withheldOnPurpose(input)) return false;
  const withheld = input.sources.find((item) => item.source === input.source);
  const output = safe.max_output.sources.find((item) => item.source === safe.max_output.source);
  return withheld?.evidence_url === reason.evidence_url && safe.max_output.source === "provider-docs" && safe.max_output.value !== null && output?.evidence_url === reason.evidence_url;
}

const MODE_DEPENDENT = '<div class="window-note">Mode-dependent: the most any mode allows. Each mode\'s limits are under Context window.</div>';

/**
 * The page of one entry. Each quantity is shown as its safe value (`safe` of the summary) with where it comes from: in
 * a tile at the top, the value and a line with its source and date; in its row of its topic's table, the value, then a
 * Source column with the source, its date, its trust word and what every other source states; the warning where its
 * sources disagree. Under each table, the evidence: the limit evaluations, the price's conditions and request
 * controls, the cache evaluations. Then who reads the entry (Used by), Pi's catalog record, and the provenance of each
 * value.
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
  const explicitOnly = extension.request_controls.items.some((control) =>
    control.id === "cache.retention" && control.options?.some((option) => option.attributes?.explicit_default === true));
  const hints = explicitOnly ? {
    ...QUANTITY_HINT,
    cache_short: "Default for explicit caching. The implicit cache lifetime is unknown.",
    cache_long: "When a request asks for longer explicit caching",
  } : QUANTITY_HINT;
  const measuredLimits = extension.limits.measured;
  const safe = summary.safe;
  const api = `/api/v3/readings/${encodeURIComponent(summary.provider)}`;
  // The sources of the entry, each with its own source-record date.
  const sources = sourcesHtml(summary, { today }, true);
  // The note under the context window: exactly where the API publishes `window_tokens`.
  const window = safe.input_window.window_tokens;
  const note = window === null ? "" : `<div class="window-note" title="${exact(window)} tokens: the window the input shares with the response.">${windowNote(window)}</div>`;
  const outputNote = modeDependentOutput(safe) ? MODE_DEPENDENT : "";

  /** A safe value in a tile: the value, then its warning. */
  const tileValue = (quantity: Exclude<SafeQuantity, "price">): string =>
    `<span class="safe-cell">${safeText(safe[quantity])}${safeWarning(safe[quantity], quantity, warnId("tile", quantity), today)}</span>`;
  /** Under a value in a tile: where it comes from, its source and date. */
  const tileOrigin = (quantity: Exclude<SafeQuantity, "price">): string => originLine(originOf(safe[quantity]), today);
  const measuredTileDetail = (profile: "short" | "long"): string => {
    const quantity = profile === "short" ? "cache_short" : "cache_long";
    if (safe[quantity].source !== "measured" || !safe[quantity].value) return "";
    const runs = cache.evaluations.filter((run) => run.retention_profile === profile);
    const pool = bindingPool(pooledLifetime(runs, summary.access, cache.lifetime[profile].documented_s).pools);
    if (!pool || pool.safe_s <= 0) return "";
    const inside = measuredInsideSummary(pool.safe_s, pool.hits_within, pool.checks_within);
    if (!inside) return "";
    const allAges = allAgesDetail(pool.hits, pool.checks, pool.checks_within);
    return `<div class="measured-inside">${e(inside)}</div>${allAges ? `<div class="hint measured-all-ages">${e(allAges)}</div>` : ""}`;
  };
  const priceOrigin = originLine(priceOriginOf(safe.price), today);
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
      const other = leadingRate(summary.price_at_publication.rates);
      if (other) return tile("Price", `<span class="safe-cell"><span>${rateHtml(other)}</span>${warning}</span>`, `${e(meterLabel(other.meter))}${priceOrigin}${whose}${conditional}`, true);
      return tile("Price", `<span class="safe-cell">${summary.pricing.billing === "not_applicable" ? IN_PLAN : UNKNOWN}${warning}</span>`, `${priceOrigin}${whose}${conditional}`);
    }
    const side = (value: number | null): string => (value === null ? DASH : usdUnrounded(value));
    if (ownPrice(summary) && summary.price_in === 0 && summary.price_out === 0) return tile("Price", `<span class="safe-cell">${FREE}${warning}</span>`, `${priceOrigin}${whose}${conditional}`);
    return tile("Price", `<span class="safe-cell"><span class="price">${side(summary.price_in)} <span class="unit">/</span> ${side(summary.price_out)}</span>${warning}</span>`, `Input / output, per 1M tokens${priceOrigin}${whose}${conditional}`);
  };
  /** A safe value's Source cell: its source, date and trust word, and what the other sources state. */
  const sourceCell = (quantity: Exclude<SafeQuantity, "price">): string => originCell(originOf(safe[quantity]), otherSources(safe[quantity], today), today);
  /** A safe value in its row: the warning first, so that the column's numbers stay aligned on the right; then its source. */
  const row = (quantity: Exclude<SafeQuantity, "price">, more = ""): string =>
    `<tr><th scope="row">${QUANTITY_LABEL[quantity]}<div class="hint">${hints[quantity]}</div></th><td class="num" data-label="Value"><span class="safe-cell">${safeWarning(safe[quantity], quantity, warnId("row", quantity), today)}<span class="safe-value">${safeText(safe[quantity])}</span></span>${blankReason(safe[quantity])}${more}</td>${sourceCell(quantity)}</tr>`;
  const valueTable = (head: string, rows: string): string =>
    `<div class="scroll"><table class="facts safe-facts stack-phone"><thead><tr><th scope="col">${head}</th><th scope="col" class="num">Value</th><th scope="col" class="origin-head">Source</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  /** The value of the price in a line: text input and output per 1M tokens, as the tile has them. */
  const priceWords = (): string => {
    if (summary.price_in === null && summary.price_out === null) return summary.pricing.billing === "not_applicable" ? IN_PLAN : UNKNOWN;
    if (ownPrice(summary) && summary.price_in === 0 && summary.price_out === 0) return FREE;
    const side = (value: number | null): string => (value === null ? DASH : usdUnrounded(value));
    return `${side(summary.price_in)} / ${side(summary.price_out)} <span class="unit">input / output, per 1M tokens</span>`;
  };
  /** One row of Provenance per quantity: the value, then where it comes from. */
  const provenanceRow = (quantity: Exclude<SafeQuantity, "price">): string =>
    `<tr><th scope="row">${QUANTITY_LABEL[quantity]}</th><td data-label="Value">${safeText(safe[quantity])}</td>${sourceCell(quantity)}</tr>`;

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
  ${tile(QUANTITY_LABEL.input_window, tileValue("input_window"), tileOrigin("input_window") + note + blankReason(safe.input_window))}
  ${tile(QUANTITY_LABEL.max_output, tileValue("max_output"), tileOrigin("max_output") + outputNote + blankReason(safe.max_output))}
  ${priceTile()}
  ${tile(QUANTITY_LABEL.cache_short, tileValue("cache_short"), tileOrigin("cache_short") + measuredTileDetail("short") + (explicitOnly ? "<div>Explicit caching only</div>" : "") + blankReason(safe.cache_short))}
  ${tile(QUANTITY_LABEL.cache_long, tileValue("cache_long"), tileOrigin("cache_long") + measuredTileDetail("long") + (explicitOnly ? "<div>Explicit caching only</div>" : "") + blankReason(safe.cache_long))}
</div>

<section aria-labelledby="limits">
  <h2 id="limits">Limits</h2>
  ${valueTable("Limit", row("input_window", note) + row("max_output", outputNote))}
  <h3>Limit evaluations <span class="hint">tokens</span></h3>
  <div class="scroll"><table class="facts stack-tablet"><thead><tr><th scope="col">Date</th><th scope="col">Route and client</th><th scope="col" class="num">Context</th><th scope="col" class="num">Input accepted</th><th scope="col" class="num">Input refused</th><th scope="col" class="num">Output limit</th><th scope="col" class="num">Requested output accepted</th><th scope="col">Evidence</th></tr></thead><tbody>${
    measuredLimits.length > 0 ? measuredLimitRows(measuredLimits, extension.limits.input_window.measurements, safe.input_window, today) : '<tr class="empty-row"><td colspan="8" class="muted">No limit evaluation on this entry.</td></tr>'
  }</tbody></table></div>
</section>

<section aria-labelledby="price">
  <h2 id="price">Price</h2>
  ${priceSection(summary, provider.name, today, rules)}
  <h3>Request controls</h3>
  ${requestControlTable(summary.request_controls.items.filter((control) => control.id !== "cache.retention"), "Request controls")}
</section>

<section aria-labelledby="cache">
  <h2 id="cache">Prompt caching</h2>
  ${valueTable("Lifetime", row("cache_short") + row("cache_long"))}${view.calculator ? `
  <p class="hint"><a href="${e(calculatorHref(summary.ref))}">Estimate cache cost</a></p>` : ""}
  <h3>Cache management</h3>
  ${cacheManagementTable(summary.cache_management)}
  <h3>Cache evaluations</h3>
  ${evaluationsTable(cache, { short: safe.cache_short, long: safe.cache_long }, summary.access, today, cache_ages_s)}
  <h3>Cache modes</h3>
  ${cacheDocumented(cache.documented, sourceOf("capabilities.cache", provenance, extension.origin))}
  <h3>Retention</h3>
  ${requestControlTable(summary.request_controls.items.filter((control) => control.id === "cache.retention"), "Retention controls")}
  ${clientDefaultLines(summary.request_controls.items.filter((control) => control.id === "cache.retention"))}
</section>

<section aria-labelledby="used-by">
  <h2 id="used-by">Used by</h2>
  ${usedBySection(summary, provider.id, view.usedBy, today)}
</section>

<section aria-labelledby="pi">
  <h2 id="pi">In Pi's catalog</h2>
  ${piSection(extension.pi, summary.changed["pi.dev"], view.pi)}
</section>

<section aria-labelledby="provenance">
  <h2 id="provenance">Provenance</h2>
  <div class="scroll"><table class="facts safe-facts provenance-values stack-phone">
    <thead><tr><th scope="col">Value</th><th scope="col">As published</th><th scope="col" class="origin-head">Source</th></tr></thead>
    <tbody>
      ${provenanceRow("input_window")}
      ${provenanceRow("max_output")}
      <tr><th scope="row">${QUANTITY_LABEL.price}</th><td data-label="Value">${priceWords()}</td>${originCell(priceOriginOf(safe.price), otherPriceSummary(safe.price, today), today)}</tr>
      ${provenanceRow("cache_short")}
      ${provenanceRow("cache_long")}
    </tbody>
  </table></div>
  <div class="scroll mt-3"><table class="facts pairs stack-phone">
    <thead><tr><th scope="col">Record</th><th scope="col">Value</th></tr></thead>
    <tbody>
      <tr><th scope="row">Catalog records<div class="hint">The catalogs that list this entry, each with the day its record last changed</div></th><td>${sources}</td></tr>
      <tr><th scope="row">Inherited from</th><td>${
        extension.inherited
          ? `${view.inheritedHref ? `<a href="${e(view.inheritedHref)}"><code>${e(extension.inherited.from)}</code></a>` : `<code>${e(extension.inherited.from)}</code>`}<div class="hint">${extension.inherited.fields.map((field) => `<code>${e(field)}</code>`).join(", ")}</div>`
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
  <p><a href="${e(api)}"><code>GET ${e(api)}</code></a> ${copyButton(api, "API path")}</p>
  ${archivedPrices ? "" : `<details class="mt-3"><summary class="hint">Show the full entry as published</summary><pre class="mt-2">${e(JSON.stringify(model, null, 2))}</pre></details>`}
</section>`;
}
