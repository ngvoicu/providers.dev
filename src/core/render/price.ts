import type { Summary } from "../entries.ts";
import { conditionText, instantText } from "../conditions.ts";
import type { Condition, PricingRule } from "../policy-contract.ts";
import { duration, entryHref, dayText, escapeHtml as e, priceDisplayTime, usdUnrounded, type Today } from "../format.ts";
import { ratesAt, visibleIntroductory, type RateInEffect } from "../price-at.ts";
import { priceAdditions, type PricePart } from "../safe.ts";
import { originCell, otherPriceSources, priceAdditionsNote, priceOriginOf, priceWarning, warnId, wholePriceWarning } from "../safe-view.ts";
import type { PublishedEvidence } from "../schema.ts";
import { UNKNOWN, DASH, IN_PLAN, LISTED_PRICE, ownPrice, FREE, leadingRate, METER_ORDER, meterLabel, meterRank, PERIOD_LABEL, APPLIES_TO, rateHtml, linkedText, shortUrl } from "./words.ts";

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
          ? ratesLine(
            [...rule.resulting_rates]
              .sort((a, b) => meterRank(a.meter) - meterRank(b.meter))
              .map((rate) => ({ meter: rate.meter, rate, lifetime: rate.lifetime_s != null ? duration(rate.lifetime_s) : rate.lifetime_value ?? null })),
            rule.amount,
            own,
            ownState(rule),
          )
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
    const other = leadingRate(summary.price_at_publication.rates);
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
  // The first citation need not support the added rate. Provenance gives the correction and all its evidence.
  const ownEvidence = summary.safe.price.sources[0]?.evidence_url ?? null;
  const citation = pricing.evidence.length > 1 ? '<a href="#provenance">the sources in Provenance</a>'
    : ownEvidence ? `<a href="${e(ownEvidence)}" rel="noopener">${e(shortUrl(ownEvidence))}</a>` : "";
  const adds = priceAdditionsNote(summary.safe.price, citation);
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
export function priceSection(summary: Summary, providerName: string, today: Today, rules: readonly PricingRule[]): string {
  const pricing = summary.pricing;
  const price = summary.safe.price;
  const origin = priceOriginOf(price);
  const additions = pricing.evidence.length > 1 ? priceAdditions(price) : [];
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
      // Where the rate comes from: the price's source (a price is taken whole from one source), and what the other
      // sources state of the same part; a dash where the row has no rate.
      const search = meter === "web_search" && origin.source === "provider-docs"
        ? pricing.evidence.find((item) => item.url.endsWith("/model-studio/web-search")) : undefined;
      const rateOrigin = search ? { ...origin, evidence_url: search.url, date: search.date }
        : additions.some((item) => item.part === part) ? { ...origin, evidence_url: "#provenance" } : origin;
      const source = inEffect.length ? originCell(rateOrigin, part === "input" || part === "output" || part === "cache_read" || part === "cache_write" ? otherPriceSources(price, part, today) : [], today) : originCell({ source: null, date: null, evidence_url: null }, [], today);
      return `<tr><th scope="row">${e(meterLabel(meter))}</th><td class="num"><span class="safe-cell">${warning}<span class="rates">${inEffect.length ? inEffect.join("<br>") : absent}</span></span></td>${baseCell}${source}</tr>`;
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
  return `<div class="scroll price-card">${priceAnswer(summary, providerName, today)}<table class="facts pairs price-rates stack-phone"><thead><tr><th scope="col">Charge</th><th scope="col" class="num">Rate</th>${baseHead}<th scope="col" class="origin-head">Source</th></tr></thead><tbody>${rows}</tbody></table></div>
<h3 class="with-warning"><span>Conditional rates</span>${ratesWarning}</h3>
<div class="scroll"><table class="facts conditional stack-phone"><thead><tr><th scope="col">Condition</th><th scope="col">Rates</th><th scope="col">Applies to</th></tr></thead>${stated + changes || `<tbody><tr class="empty-row"><td colspan="3" class="muted">${none}</td></tr></tbody>`}</table></div>
<details><summary>Other prices in the source, not shown above (${pricing.unparsed.length})</summary>${pricing.unparsed.length ? `<pre>${e(JSON.stringify(pricing.unparsed, null, 2))}</pre>` : `<p class="muted mt-3">No other prices</p>`}</details>`;
}
