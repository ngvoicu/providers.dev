import { durationSeconds } from "../../../src/core/cache.ts";
import { conditionText, instantText } from "../../../src/core/conditions.ts";
import { duration, entryHref, escapeHtml, plural, usdUnrounded } from "../../../src/core/format.ts";
import { priceAtPublication, visiblePricingRules, type Lifetime } from "../../../src/core/price-at.ts";
import { covers, lifetimeKey } from "../../../src/core/policies.ts";
import type { Condition, PricingRule, ResultingRate } from "../../../src/core/policy-contract.ts";
import { meterLabel, meterRank, ownPrice, PERIOD_LABEL } from "../../../src/core/render/words.ts";
import { scopesOf } from "../../../src/core/v3/conditions.ts";
import type { ReadingJSON as Reading } from "../../../src/core/v3/contract.ts";
import type { WithheldJSON } from "../../../src/core/v3/internal-contract.ts";
import { evaluateReading } from "../../../src/core/v3/readings.ts";
import { match, REQUEST_OPTIONS, select } from "../../../src/core/v3/select.ts";
import { between, markdownCell, markdownTile, plain, tileValue, withoutWarnings } from "../rendered-values.ts";
import { checkQuote, figuresOf, keyOfWords, meterOf, quotedSlot, quoteLabel, sharedUnit, unitWords, type Quote, type QuoteLine } from "./figures.ts";
import { applying, fieldsRead, holds } from "./page-rules.ts";
import { apiValue, isText, ratesOf, TEXT, type Rates, type Slot } from "./rates.ts";
import { said, type PriceDifference, type PricePage } from "./report.ts";
import { baseRequest, conditionRequest, instantOf, outsideWindows, requestText, type PriceRequest } from "./requests.ts";

/** The Used by value before any explanation of withheld rates. This is the login's actual card, even
 * when the rest of the page quotes a reference list. Conditional cards print the rule count and facts. */
function receivedPrice({ text, other, withheld }: Rates): string {
  const names: Record<string, string> = {
    billing_mode: "billing", api: "API", service_tier: "service tier", context_tokens_gt: "context size",
    cache_hint: "cache lifetime asked", request_option: "request option", utc_window: "time of day", date_range: "date",
  };
  const keys = [...new Set(text.flatMap(({ when }) => Object.keys(when)))];
  const card = text[0]?.value;
  let price = other.length ? "No text rate" : "No rate";
  if (keys.length) price = `${plural(text.length, "text rate rule")}, by ${keys.map((key) => names[key] ?? key).join(", ")}`;
  else if (card) {
    const money = (amount: number | null) => amount === null ? "Unknown" : usdUnrounded(amount);
    const writes = Object.entries(card.cache_write ?? {}).map(([key, amount]) => money(amount) + (key === "*" ? "" : ` (${key})`));
    price = `Input ${money(card.input)} · Output ${money(card.output)} · Cache read ${money(card.cache_read)}`;
    if (writes.length) price += " · Cache write " + writes.join(", ");
    price += " per 1M tokens";
  }
  if (other.length) price += " · " + plural(other.length, "other meter");
  if (!withheld.length && (keys.length || other.length)) price += " · See Price above";
  return price;
}

/** Text writes are keys on one card. Other writes have their own meter and cache_hint rows. */
function writeSets(rates: Rates, base: PriceRequest, own: boolean, conditionalOnly: Set<string>): Map<string, string[]> {
  const sets = new Map<string, string[]>([["text.cache_write", []]]);
  const add = (meter: string, key: string, price: string) => {
    if (conditionalOnly.has(meter)) return;
    const seconds = durationSeconds(key);
    const words = key === "*" ? price : `${price} · ${seconds === undefined ? key : duration(seconds)} lifetime`;
    const set = sets.get(meter) ?? [];
    set.push(words);
    sets.set(meter, set);
  };
  const writes = select(rates.text, base, (card) => card?.cache_write ?? {}) ?? {};
  for (const [key, amount] of Object.entries(writes)) {
    if (amount !== null) add("text.cache_write", key, own && amount === 0 ? "Free" : usdUnrounded(amount) + " / 1M tokens");
  }
  for (const { meter, currency, unit, per, rates: rows } of rates.other) {
    if (!meter.endsWith(".cache_write")) continue;
    for (const key of new Set(rows.map(({ when }) => when.cache_hint ?? "*"))) {
      const amount = select(rows, key === "*" ? base : { ...base, cache_hint: key });
      if (amount === null) continue;
      const money = currency === "USD" ? usdUnrounded(amount) : `${currency ?? "Currency unknown"} ${amount}`;
      add(meter, key, own && amount === 0 ? "Free" : money + " " + unitWords({ unit, per }));
    }
  }
  return sets;
}

/**
 * Check 3 over one entry: HTML figures against the API at the request each stands for, and Markdown cells
 * against those figures. Count the two formats separately: one cell may hold multiple charges.
 */
export function renderedPriceDifferences(html: string, page: PricePage, reading: Reading, withheld: readonly WithheldJSON[], generatedAt: string, figure: (markdown?: boolean) => void, markdown: string | null = null, authored = page.pricing): PriceDifference[] {
  const found: PriceDifference[] = [];
  const text = withoutWarnings(html);
  const ownRates = ratesOf(reading.price, withheld);
  const reference = reading.price?.reference;
  const refHasRates = reference?.status === "known" && ((reference.text?.length ?? 0) > 0 || (reference.other?.length ?? 0) > 0);
  // The page quotes the API's list, including regions and tiers the login's own table cannot offer.
  const rates = page.pricing.billing === "reference" && refHasRates ? ratesOf(reference, withheld) : ownRates;
  const intro = authored.introductory && authored.introductory.list_from > generatedAt.slice(0, 10) ? authored.introductory : null;
  // The page prints the price from the list day of an introductory price that has not ended (the API's price that
  // day), and the price of a request no conditional rate applies to: at an hour outside every window of the tables.
  const listDay = intro ? `${intro.list_from}T00:00:00.000Z` : generatedAt;
  const options = new Set([...rates.text, ...rates.other.flatMap((meter) => meter.rates)].flatMap((row) => (row.when.request_option ? [row.when.request_option] : [])));
  const base: PriceRequest = { ...baseRequest(page, generatedAt), at: outsideWindows(rates, listDay), ...(options.size ? { request_option: REQUEST_OPTIONS.find((option) => !options.has(option))! } : {}) };
  // A temporary non-batch rate applies even to the default request. The page lists it separately
  // under conditional rates, so check the list price at expiry and keep the original day for that row.
  const active = rates.text.find(({ when }) => match(when, base));
  if (active?.when.batch === false && active.when.date_range?.until) {
    base.at = outsideWindows(rates, `${active.when.date_range.until}T00:00:00.000Z`);
  }
  const meters = new Set([...rates.other.map((meter) => meter.meter), ...(page.pricing.rules ?? []).map((rule) => rule.meter)]);
  const textSlot = (meter: string, key: string | null = null): Slot => ({ meter, currency: "USD", unit: "token", per: 1_000_000, key });
  const held = (meter: string, request: PriceRequest): boolean => rates.withheld.some((item) => covers(item.meter, meter) && match(item.when, request) !== false);
  const { rates: authoredBase, next_change: next, date_rules: dated } = priceAtPublication(authored, Date.parse(generatedAt));
  const own = ownPrice(page);
  const checkWords = (field: string, htmlWords: string | null, mdWords: string | undefined, expected: string) => {
    figure();
    if (htmlWords !== expected) found.push({ field: "rendered " + field, page: htmlWords ?? "missing", api: expected });
    if (markdown === null) return;
    figure(true);
    if (mdWords !== expected) found.push({ field: "Markdown " + field, page: mdWords ?? "missing", api: expected });
  };
  const quotes = (field: string, cell: string, mdCell: string | undefined, lines: QuoteLine[]) => {
    const count = lines.reduce((n, line) => n + line.charges.length, 0);
    for (let i = 0; i < count; i++) figure();
    const before = found.length;
    checkQuote("rendered " + field, plain(cell), lines, own, (item) => found.push(item));
    const printed = cell.split(/<span class="rates-line(?: replaced)?">/).slice(1);
    const complete = printed.length === lines.length && printed.every((part, i) => {
      const line = lines[i]!;
      return part.split('<span class="rate-charge">').length - 1 === line.charges.length
        && part.split('<span class="rate-amount">').length - 1 === line.charges.length
        && part.split('<span class="rate-unit">').length - 1 === Number(sharedUnit(line));
    });
    if (!complete && before === found.length) found.push({ field: "rendered " + field, page: plain(cell), api: `${count} charges in ${lines.length} lines with their units` });
    if (markdown === null) return;
    figure(true);
    checkQuote("Markdown " + field, mdCell ?? "", lines, own, (item) => found.push(item));
  };
  const compare = (field: string, ours: number | null, api: number | null, meter: string, request: PriceRequest = base): void => {
    figure();
    // The client must receive null for an unsupported condition. The printed tariff still has an authored amount.
    const withheld = api === null && held(meter, request);
    const expected = withheld ? authoredBase.find((rate) => rate.meter === meter)?.amount ?? null : api;
    if (ours !== expected) found.push({ field: `rendered ${field}${withheld ? " (authored, withheld)" : ""}`, page: said(ours), api: said(expected) });
  };
  // Check each corresponding Markdown cell independently of the converter. The HTML figure itself is checked
  // against the API below. Ignore layout spacing between inline spans but keep the units and charge names.
  const md = (field: string, cell: string | null | undefined, fragment: string) => {
    if (markdown === null) return;
    figure(true);
    const expected = plain(fragment.replaceAll("<br>", " "));
    if (cell?.replace(/<br>|\s/g, "") !== expected.replace(/\s/g, "")) {
      found.push({ field: `Markdown ${field}`, page: cell ?? "missing", api: expected });
    }
  };
  const priceLines = between(markdown ?? "", "## Price\n\n", "\n### Request controls")?.split("\n") ?? [];
  // The winning value in Provenance is the list pair. Used by describes the actual reading.
  const priceRows = markdown?.split("\n").filter((line) => line.startsWith("| Price"));
  const provenance = between(text, '<th scope="row">Price</th><td data-label="Value">', "</td>");
  const received = between(text, '<th scope="row">Price<div class="hint"><code>price</code></div></th><td data-label="Received">', "</td>");
  const pair = ["text.input", "text.output"].map((meter) => apiValue(rates, textSlot(meter), base)
    ?? (held(meter, base) ? authoredBase.find((rate) => rate.meter === meter)?.amount ?? null : null));
  const winning = pair.every((amount) => amount === null) ? (page.pricing.billing === "not_applicable" ? "In plan" : "Unknown")
    : own && pair.every((amount) => amount === 0) ? "Free"
    : pair.map((amount) => amount === null ? "–" : usdUnrounded(amount)).join(" / ") + " input / output, per 1M tokens";
  checkWords("Provenance price", provenance && plain(provenance), markdownCell(priceRows?.find((line) => line.startsWith("| Price |"))), winning);
  checkWords("Used by price", received && plain(received.split('<div class="hint">')[0]!),
    markdownCell(priceRows?.find((line) => line.startsWith("| Price<br>`price`")))?.split("<br>")[0], receivedPrice(ownRates));
  const priceTile = tileValue(text, "Price");
  if (priceTile === null) found.push({ field: "rendered price tile", page: "missing", api: "price" });
  else md("price tile", markdownTile(markdown ?? "", "Price"), priceTile);

  // The price tile at the top of the page: text input and output per 1M tokens ("$3 / $15", a dash for none), or Free.
  const either = '(\\$[0-9.,]+|<span class="muted">–</span>)';
  const tile = new RegExp(`<div class="label">Price</div><div class="value(?: small)?"><span class="safe-cell"><span class="price">(?:Free|${either} <span class="unit">/</span> ${either})</span>`).exec(text);
  const figureOf = (words: string | undefined): number | null => (words?.startsWith("$") ? Number(words.slice(1).replaceAll(",", "")) : null);
  if (tile) {
    const free = tile[1] === undefined;
    compare(`price tile input${free ? " (Free)" : ""}`, free ? 0 : figureOf(tile[1]), apiValue(rates, textSlot("text.input"), base), "text.input");
    compare(`price tile output${free ? " (Free)" : ""}`, free ? 0 : figureOf(tile[2]), apiValue(rates, textSlot("text.output"), base), "text.output");
  } else if (page.price_in !== null || page.price_out !== null) found.push({ field: "rendered price tile", page: "unreadable", api: "text price" });

  // The answer of the Price section: text input and output, Free, or no price per token.
  const answer = between(text, '<div class="price-now">', '</div>');
  if (answer !== null) md("price answer", priceLines[0], answer);
  if (answer === null) found.push({ field: "rendered price answer", page: "no price answer on the page", api: "a price" });
  else if (answer.includes('<span class="side">')) {
    for (const side of ["input", "output"] as const) {
      const shown = new RegExp(`<span class="side">(?:<span class="amount">([^<]*)</span>|<span class="muted">–</span>) ${side}</span>`).exec(answer);
      const amount = shown?.[1] === undefined ? null : Number(shown[1].replace(/^\$/, "").replaceAll(",", ""));
      compare(`price answer ${side}`, amount, apiValue(rates, textSlot(`text.${side}`), base), `text.${side}`);
    }
  } else if (answer.includes('<span class="amount">Free</span>')) {
    compare("price answer input (Free)", 0, apiValue(rates, textSlot("text.input"), base), "text.input");
    compare("price answer output (Free)", 0, apiValue(rates, textSlot("text.output"), base), "text.output");
  } else if (answer.includes('class="amount none"')) {
    compare("price answer input (none per token)", null, apiValue(rates, textSlot("text.input"), base), "text.input");
    compare("price answer output (none per token)", null, apiValue(rates, textSlot("text.output"), base), "text.output");
  }

  if (page.price_in === null && page.price_out === null) {
    const other = authoredBase.filter((rate) => rate.lifetime_s === null && rate.lifetime_value === null).sort((a, b) => meterRank(a.meter) - meterRank(b.meter))[0];
    if (other) {
      const { meter, currency, unit } = other;
      const slot = { meter, currency, unit: unit?.name ?? null, per: unit?.quantity ?? null, key: null };
      const label = meterLabel(meter);
      for (const [location, cell] of [["tile", priceTile], ["answer", answer]] as const) {
        const shown = figuresOf(cell?.replace(/^<span(?: class="amount")?>/, "") ?? "")[0];
        const field = `price ${location} ${label} ${unitWords(slot)}`;
        if (!shown || shown.currency !== currency || shown.unit !== unitWords(slot)) found.push({ field: `rendered ${field}`, page: cell ? plain(cell) : "missing", api: "expected charge, currency and unit" });
        else compare(field, shown.amount, apiValue(rates, slot, base), meter);
      }
    }
  }
  if (intro) {
    const now = baseRequest(page, generatedAt);
    const before = between(text, '<div class="intro-note">Introductory ', "</div>");
    const line = between(text, '<p class="price-whose price-intro">', "</p>");
    md("introductory tile", markdown?.split("\n").find((value) => value.startsWith("  Introductory ")), "Introductory " + before);
    md("introductory answer", priceLines.find((value) => value.includes("introductory price:")), line ?? "");
    const tilePair = /^(\$[\d.,]+|—) \/ (\$[\d.,]+|—) until /.exec(before ?? "");
    const answerPair = /introductory price: (\$[\d.,]+|–) input · (\$[\d.,]+|–) output until /.exec(plain(line ?? ""));
    for (const [location, pair] of [["tile", tilePair], ["answer", answerPair]] as const) {
      if (!pair) {
        found.push({ field: `rendered introductory ${location}`, page: "missing or unreadable", api: "introductory price" });
        continue;
      }
      for (const [meter, index] of [["text.input", 1], ["text.output", 2]] as const) {
        compare(`introductory ${location} ${meter}`, figureOf(pair[index]), apiValue(rates, textSlot(meter), now), meter, now);
      }
    }
  }

  // Reconstruct the schedule from the entry, independently of the bundled next_change. Read the
  // client's four text prices at the change itself and the remaining meters in their own API tables.
  const then = between(text, '<p class="price-then"><span class="when">Then</span>', "</p>");
  const mdThen = priceLines.find((line) => line.startsWith("Then "));
  if (next) {
    const request = { ...base, at: next.at };
    const evaluated = evaluateReading(reading, request, generatedAt);
    const field = "next_change at " + next.at;
    checkWords(field, between(answer ?? "", ' until <span class="date">', "</span>"),
      priceLines[0]?.split(" · until ")[1], instantText(next.at));
    const charges = [...next.rates].sort((a, b) => meterRank(a.meter) - meterRank(b.meter)).map((rate) => {
      const slot = quotedSlot(rate, rate);
      const amount = isText(slot) && rates === ownRates && slot.key === null
        ? evaluated.price[TEXT.indexOf(slot.meter)] ?? null : apiValue(rates, slot, request);
      return { label: quoteLabel(slot), slot, amount: amount === null && held(slot.meter, request) ? rate.amount : amount, detail: "" };
    });
    if (then === null) found.push({ field: "rendered " + field, page: "missing", api: "Then" });
    if (markdown !== null && !mdThen) found.push({ field: "Markdown " + field, page: "missing", api: "Then" });
    quotes(field, then ?? "", mdThen?.slice(5), [{ charges }]);
  } else if (then !== null || mdThen) {
    checkWords("next_change", then === null ? "" : "Then " + plain(then), mdThen ?? "", "");
  }

  // The table of rates: every charge's rate in effect, in its unit, each rate of a cache lifetime keyed by it. Each
  // figure is the API's charge of the same meter, unit and lifetime at the request no conditional rate applies to.
  const table = between(text, '<table class="facts pairs price-rates', "</table>") ?? "";
  if (!table) found.push({ field: "rendered rates table", page: "missing", api: "a table of charges" });
  const slotsOf = (meter: string): Slot[] => [
    ...(TEXT.includes(meter) ? [textSlot(meter)] : []),
    ...rates.other.filter((item) => item.meter === meter).map((item) => ({ meter, currency: item.currency, unit: item.unit, per: item.per, key: null })),
  ];
  const rateRows = table.split('<tr><th scope="row">').slice(1);
  // A lookup for each visible amount cannot detect a missing lifetime or a second copy of the
  // same valid write. Compare the entire selected card as a multiset, preserving row boundaries.
  // When the only write price is conditional on batch, it belongs in the conditional rates
  // checked below. The base table still has an empty text write cell and no audio write row.
  const conditionalWrites = new Set((authored.rules ?? []).filter((rule) =>
    rule.operation === "set" && rule.meter.endsWith(".cache_write") && rule.when && fieldsRead(rule.when).has("batch")
    && holds(rule.when, base, null) === true && !authoredBase.some(({ meter }) => meter === rule.meter)
  ).map(({ meter }) => meter));
  const writes = writeSets(rates, base, own, conditionalWrites);
  const writeCell = (cell: string | null | undefined) => cell?.split("<br>").map(plain).sort().join(" | ");
  for (const [meter, expected] of writes) {
    const label = meterLabel(meter);
    const htmlRows = rateRows.filter((row) => row.startsWith(`${label}</th>`));
    const mdLines = priceLines.filter((line) => line.startsWith(`| ${label} |`));
    const htmlWrite = htmlRows.length === 1 ? between(htmlRows[0]!, '<span class="rates">', "</span></span></td>") : null;
    checkWords(`rates table ${label} lifetimes`, writeCell(htmlWrite) ?? null,
      mdLines.length === 1 ? writeCell(markdownCell(mdLines[0])) : undefined,
      expected.length ? expected.sort().join(" | ") : page.pricing.billing === "not_applicable" ? "In plan" : "Unknown");
  }
  for (const row of rateRows) {
    const label = row.slice(0, row.indexOf("</th>"));
    const meter = meterOf(label, meters);
    const cell = between(row, '<span class="rates">', "</span></span></td>");
    if (meter === null || cell === null) {
      found.push({ field: `rendered rates table row ${label}`, page: "a row the check cannot read", api: "-" });
      continue;
    }
    if (!writes.has(meter)) md(`rates table ${label}`, markdownCell(priceLines.find((line) => line.startsWith(`| ${label} |`))), cell);
    const shown = figuresOf(cell);
    const slots = slotsOf(meter);
    if (shown.length === 0) {
      // Unknown or In plan: the API has no rate of the charge either.
      for (const slot of slots.filter((item) => item.meter !== "text.cache_write")) compare(`rates table ${label}`, null, apiValue(rates, slot, base), meter);
      continue;
    }
    for (const item of shown) {
      const slot = slots.find((one) => item.unit === null ? own && item.amount === 0 && item.currency === null : item.currency === one.currency && unitWords(one) === item.unit);
      const field = `rates table ${label}${item.lifetime ? ` (${item.lifetime} lifetime)` : ""}${item.unit ? ` ${item.unit}` : ""}`;
      if (!slot) {
        figure();
        found.push({ field: `rendered ${field}`, page: said(item.amount), api: "no such charge in that unit" });
        continue;
      }
      const keys = slot.meter === "text.cache_write" ? [...new Set(rates.text.flatMap((one) => Object.keys(one.value?.cache_write ?? {})))]
        : [...new Set(rates.other.flatMap((one) => one.rates.flatMap((rule) => (rule.when.cache_hint ? [rule.when.cache_hint] : []))))];
      const key = keyOfWords(item.lifetime, keys);
      compare(field, item.amount, apiValue(rates, { ...slot, key }, base), meter);
    }
  }

  // Match each printed condition to the authored rules, including the hint under a peak/off-peak label.
  // Free-form notes precede the rate rows. They describe the rates above and have no charges of their own.
  const conditional = between(text, '<table class="facts conditional', "</table>") ?? "";
  const rows = new Map<string, { when: Condition; rules: PricingRule[] }>();
  for (const rule of visiblePricingRules(authored.rules, Date.parse(generatedAt))) {
    if (rule.when === null || lifetimeKey(rule)) continue;
    const parts = rule.when.kind === "all" ? rule.when.conditions.filter((when) => !lifetimeKey({ operation: rule.operation, when })) : [rule.when];
    const shown: Condition = parts.length === 1 ? parts[0]! : { kind: "all", conditions: parts };
    const label = conditionText(shown);
    const row = rows.get(label) ?? { when: shown, rules: [] };
    row.rules.push(rule);
    rows.set(label, row);
  }
  const groups = conditional.split('<tbody><tr class="group').slice(1 + authored.conditions.length);
  const mdStart = priceLines.findIndex((line) => line.startsWith("| Condition | Rates |"));
  const mdRows = priceLines.slice(mdStart + 2 + authored.conditions.length);
  if (groups.length !== rows.size) found.push({ field: "rendered conditional rates", page: said(groups.length), api: said(rows.size) });
  for (const [index, [label, row]] of [...rows].entries()) {
    const group = groups[index] ?? "";
    const header = between(group, '<th scope="rowgroup">', "</th>");
    const cell = between(group, '<td class="rates-cell span-row">', "</td>") ?? "";
    const field = `conditional rate "${label}"`;
    const period = row.rules.find((rule) => rule.period)?.period;
    const marks = new Set(row.rules.map(({ id }) => {
      const rule = dated.find((r) => r.id === id);
      if (rule?.sets_rate) return " Applies now";
      if (rule?.holds) return " Replaced";
      return next?.begins.includes(id) ? " Next" : "";
    }));
    const mark = marks.size === 1 ? [...marks][0] : "";
    const condition = period ? PERIOD_LABEL[period] + " " + label : label + mark;
    const mdHeader = mdRows[index]?.split(" | ")[0]?.slice(2).replaceAll("**", "").replaceAll("<br>", " ");
    checkWords(field + " condition", header && plain(header.replace('<div class="hint">', " ")), mdHeader, condition);
    const request = conditionRequest(baseRequest(page, listDay), row.when, generatedAt);
    const fields = fieldsRead(row.when);
    if (fields.has("utc_hours") || fields.has("utc_days")) {
      const instant = scopesOf(row.when, reading.apis ?? [], listDay)
        .map(({ when }) => when.utc_window && instantOf(when, listDay))
        .find((at) => at && holds(row.when, { ...request, at }, null) !== false);
      if (!instant) {
        found.push({ field: "rendered " + field, page: "no in-window request", api: "expected a readable rate row" });
        continue;
      }
      request.at = instant;
    } else request.at = outsideWindows(rates, request.at);

    // Each set has its own charge (and possibly a lifetime). Each multiplier has its own line,
    // with an independent shared unit. Where the API can only quote a combination of simultaneous
    // conditions, the individual rate is the authored rule's standalone result.
    const quote = (rate: ResultingRate, lifetime: Lifetime | null = null, factorOnly = false): Quote => {
      const slot = quotedSlot(rate, lifetime);
      const combined = applying(authored, slot, request).some((other) => !row.rules.some(({ id }) => id === other.id));
      const api = apiValue(rates, slot, request);
      const withheld = api === null && held(slot.meter, request);
      const amount = factorOnly || combined || withheld ? rate.amount : api;
      const detail = " at " + requestText(request, generatedAt) + (factorOnly ? " factor" : combined ? " (standalone)" : withheld ? " (authored, withheld)" : "");
      return { label: quoteLabel(slot), slot, amount, detail };
    };
    const byMeter = (a: ResultingRate, b: ResultingRate) => meterRank(a.meter) - meterRank(b.meter);
    const sets = row.rules.filter((rule) => rule.operation === "set").sort(byMeter).map((rule) => {
      const parts = rule.when?.kind === "all" ? rule.when.conditions : [];
      const lifetime = parts.map((when) => lifetimeKey({ operation: rule.operation, when })).find((key) => key !== null);
      return quote(rule, lifetime);
    });
    const lines: QuoteLine[] = sets.length ? [{ charges: sets }] : [];
    const resultingLifetime = (rate: ResultingRate): Lifetime | null =>
      rate.lifetime_s != null || rate.lifetime_value != null
        ? { lifetime_s: rate.lifetime_s ?? null, lifetime_value: rate.lifetime_value ?? null }
        : null;
    for (const rule of row.rules) {
      if (rule.operation === "multiply") lines.push(rule.resulting_rates
        ? { charges: [...rule.resulting_rates].sort(byMeter).map((rate) => quote(rate, resultingLifetime(rate))), multiplier: rule.amount }
        : { charges: [quote(rule, null, true)], factorOnly: true });
    }
    quotes(field, cell, markdownCell(mdRows[index]), lines);
  }

  // Whose price it is: the API entry a subscription's reference price is the list price of, on the page and in the
  // API. An own price names none (its reading may still name the API entry of the same model, to compare with).
  const named = /API list prices of <a href="([^"]+)"><code>([^<]+)<\/code><\/a>, as a reference/.exec(text);
  const listed = page.pricing.billing === "reference" && reference?.status === "known" ? escapeHtml(reference.ref) : null;
  figure();
  if ((named?.[2] ?? null) !== listed || (named && named[1] !== escapeHtml(entryHref(named[2]!)))) {
    found.push({ field: "rendered reference", page: named ? `API list prices of ${named[2]}` : "no reference price", api: reference?.status === "known" ? `price.reference.ref ${reference.ref}` : `price.reference ${said(reference)}` });
  }
  // What the page says is withheld (Used by): every withheld meter of the reading, with its fields.
  for (const item of withheld) {
    figure();
    if (!text.includes(`<code>${escapeHtml(item.meter)}</code> (${escapeHtml(item.fields.join(", "))})`)) found.push({ field: `rendered withheld ${item.meter}`, page: "not said to be withheld", api: `withheld (${item.fields.join(", ")})` });
  }
  return found;
}
