import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SUBSCRIPTION_DISCLAIMER, evaluate, frame, resolveChosen, type Evaluation, type Workload } from "../src/core/calc.ts";
import { chosenHtml, duration, entryHref, escapeHtml, exact, matchText, optionsHtml, resultsHtml, searchHtml, statusText, type ResultsViewState } from "../src/core/calc-view.ts";
import * as format from "../src/core/format.ts";
import type { ProviderReadingsJSON, ReadingJSON } from "../src/core/v3/contract.ts";
import { ROOT } from "./helpers.ts";

function loadFixture(ref: string): { provider: string; generatedAt: string; data: ReadingJSON } {
  const raw = JSON.parse(
    readFileSync(join(ROOT, "tests/fixtures/calc/entries", `${ref.replaceAll("/", "__")}.json`), "utf8"),
  ) as { meta: { generated_at: string }; data: ProviderReadingsJSON };
  return { provider: raw.data.provider, generatedAt: raw.meta.generated_at, data: raw.data.readings[0]! };
}

function loadPublishedReading(provider: string, model: string): { generatedAt: string; data: ReadingJSON } {
  const raw = JSON.parse(
    readFileSync(join(ROOT, "data/published/v3/readings", `${provider}.json`), "utf8"),
  ) as { meta: { generated_at: string }; data: ProviderReadingsJSON };
  const data = raw.data.readings.find((row) => row.model === model && !row.listing_only);
  if (!data) throw new Error(`Missing published reading ${provider}/${model}`);
  return { generatedAt: raw.meta.generated_at, data };
}

function htmlAttrNames(html: string): string[] {
  const names: string[] = [];
  for (const tag of html.matchAll(/<[a-z][a-z0-9-]*\b([^>]*)>/gi)) {
    // Strip double-quoted attribute values so escaped text inside title="..." or data-entry="..." is not scanned as an attribute name.
    const body = tag[1]!.replace(/"[^"]*"/g, '""');
    for (const attr of body.matchAll(/\s([a-z][a-z0-9-]*)(?:=|\s|$)/gi)) {
      names.push(attr[1]!.toLowerCase());
    }
  }
  return names;
}
const unsafeAttrs = (html: string): string[] => htmlAttrNames(html).filter((a) => a === "style" || a.startsWith("on"));
/** The words of a piece of HTML, as a reader has them. */
const words = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

const session = (over: Partial<Workload> = {}): Workload => ({ prompt: 100000, fresh: 2000, output: 1000, turns: 6, burst: 1, within_s: 60, gap_s: 2700, growth: "fixed", ...over });
const state = (workload: Workload, at: string, over: Partial<ResultsViewState> = {}): ResultsViewState => ({ basis: "measured", at, workload, ...over });

describe("9. the view (src/core/calc-view.ts)", () => {
  it("escapes hostile HTML/XSS strings in every renderer and emits no style= or on*= attributes", () => {
    const xss = `<script>alert("xss")</script>'&<img src=x onerror=alert(1)>`;
    const search = searchHtml([{ provider: `p${xss}`, model: `m${xss}`, name: `Name ${xss}`, cache: "yes" }]);
    expect(search).toContain("&lt;script&gt;");
    expect(search).toContain("&quot;xss&quot;");
    expect(search).toContain("&#39;");
    expect(search).toContain("&amp;");

    const { generatedAt, data } = loadFixture("anthropic/claude-opus-5-5");
    const hostileEntry: ReadingJSON = {
      ...data,
      model: `model${xss}`,
      name: `Opus ${xss}`,
      price: {
        ...data.price,
        conditions: [`Condition with ${xss}`],
        text: [
          {
            when: { service_tier: `tier${xss}` },
            value: { input: 4, output: 20, cache_read: 0.2, cache_write: { "5m": 5, "1h": 8 } },
          },
        ],
      },
    };
    const workload = session({ turns: 4, gap_s: 120 });
    const ev = evaluate("evil-prov", hostileEntry, generatedAt, { workload, chosen: { service_tier: `tier${xss}` }, basis: "measured", through: null, at: generatedAt });
    const id = `evil-prov/model${xss}`;
    const html = resultsHtml(
      [
        { id, entry: hostileEntry, evaluation: ev, unused: [`option=${xss}`] },
        { id: `gone/${xss}`, state: "missing" },
        { id: `down/${xss}`, state: "failed" },
        { id: `slow/${xss}`, state: "loading" },
      ],
      state(workload, generatedAt, { notices: [`turns=${xss}`] }),
    );
    const chosen = chosenHtml([id]);
    const options = optionsHtml([[xss, xss]], xss, xss);
    for (const piece of [search, html, chosen, options]) {
      expect(piece).not.toContain("<script>");
      expect(piece).not.toContain("<img ");
      expect(unsafeAttrs(piece)).toEqual([]);
    }
    expect(html).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
    expect(words(html)).toContain("Not used:");
    expect(words(html)).toContain("The defaults stand.");
    expect(words(html)).toContain("Not used for evil-prov/model");
    expect(words(html)).toContain("A price condition, not applied: Condition with");
    // The conditions of the price row the strategies used, as published, in the rates' table.
    expect(html).toContain("service_tier=tier&lt;script&gt;");
  });

  it("renders unknown with the word unknown and its reason, never as a number, a dash or $0", () => {
    const { provider, generatedAt, data } = loadFixture("concentrate/gpt-6-sol");
    const workload = session();
    const ev = evaluate(provider, data, generatedAt, { workload, chosen: {}, basis: "measured", through: null, at: generatedAt });
    const items = [{ id: "concentrate/gpt-6-sol", entry: data, evaluation: ev }];
    const html = resultsHtml(items, state(workload, generatedAt));
    expect(words(html)).toContain("Cheapest of 3 priced Keep warm (30m) $0.5340 $0.7500 less than no cache; 2 could not be priced");
    // A strategy without a total has one cell over the numbers' columns, and it says why.
    expect(html.match(/<td colspan="5" class="calc-why">[^<]*<\/td>/g)).toEqual([
      `<td colspan="5" class="calc-why">Unknown: no cache write price is published for 12h.</td>`,
      `<td colspan="5" class="calc-why">Unknown: no cache write price is published for 12h.</td>`,
    ]);
    expect(html).not.toContain(">—<");
    expect(html).not.toContain(">-<");
    expect(html).not.toMatch(/>\$0</);
    expect(html).not.toMatch(/\b(?:null|undefined|NaN)\b/);
    expect(statusText(items)).toBe("Strategies priced: 3 of 5.");
    // The map names the session's own gap and is drawn without a style attribute.
    expect(words(html)).toContain("30 min to 4 h 3 min your gap Keep warm (30m)");
    expect(html).toMatch(/<svg class="calc-bar" role="img" aria-label="[^"]+"><rect class="s-[a-z0-9]+" x="0%" width="[0-9.]+%" height="16"\/>/);
    // The rates each strategy was priced at, and the address they came from.
    expect(words(html)).toContain("Keep warm (30m) any request $2 $10 $0.2 $2.5 6 5");
    expect(html).toContain("<code>GET /api/v3/readings/concentrate</code>");
  });

  it("says a cache read price is unknown where the entry has none, and still prices a session that never reads", () => {
    const { provider, generatedAt, data } = loadFixture("anthropic/claude-opus-5-5");
    const noRead: ReadingJSON = {
      ...data,
      price: {
        ...data.price,
        text: data.price!.text!.map((r) => ({ ...r, value: r.value ? { ...r.value, cache_read: null } : null })),
      },
    };
    const workload = session({ prompt: 150000, turns: 4, gap_s: 600 });
    const ev = evaluate(provider, noRead, generatedAt, { workload, chosen: { service_tier: "standard", batch: false, region: "global" }, basis: "measured", through: null, at: generatedAt });
    const html = resultsHtml([{ id: "anthropic/claude-opus-5-5", entry: noRead, evaluation: ev }], state(workload, generatedAt));
    const rates = html.slice(html.indexOf("<details>"));
    expect(rates).toContain(`<td class="num" data-label="Cache read">unknown</td>`);
    expect(rates).not.toMatch(/data-label="Cache read">\$0?</);
  });

  it("shows the exact subscription sentence and the API-equivalent heading for an included plan, and neither while the billing mode is not chosen", () => {
    const { provider, generatedAt, data } = loadFixture("claude-subscription/claude-sonnet-5-5");
    const id = "claude-subscription/claude-sonnet-5-5";
    const workload = session({ fresh: 1000, output: 500, turns: 8, gap_s: 3600 });
    const chosen = { service_tier: "standard", batch: false, billing_mode: "included" };
    const evIncluded = evaluate(provider, data, generatedAt, { workload, chosen, basis: "measured", through: null, at: generatedAt });
    const evDoc = evaluate(provider, data, generatedAt, { workload, chosen, basis: "documented", through: null, at: generatedAt });
    const htmlIncluded = resultsHtml([{ id, entry: data, evaluation: evIncluded, alternate: evDoc }], state(workload, generatedAt));
    expect(SUBSCRIPTION_DISCLAIMER).toBe("Estimated at API twin rate; included plan usage has no per-token fee.");
    expect(htmlIncluded).toContain(`<p class="calc-plan">${SUBSCRIPTION_DISCLAIMER} Rates of <a href="/entries/anthropic/claude-sonnet-5-5">anthropic/claude-sonnet-5-5</a>.</p>`);
    // The sentence stands before the first number.
    expect(htmlIncluded.indexOf(SUBSCRIPTION_DISCLAIMER)).toBeLessThan(htmlIncluded.indexOf("$"));
    expect(htmlIncluded).toContain("API-equivalent estimate");
    expect(htmlIncluded).not.toContain(">Cost estimate<");
    expect(htmlIncluded).toContain(`<p class="calc-warn">Measured 55 min on 2026-12-06; the documentation says 1 h. Totals use the measured value.</p>`);
    expect(htmlIncluded).toContain(`<th scope="col" class="num">Documented basis</th>`);
    expect(htmlIncluded).toContain(`title="$0.526"`);
    // Nothing of a plan: no quota, no reset, no allowance.
    expect(words(htmlIncluded)).not.toMatch(/quota|allowance|resets?\b|limit/i);

    // On the documented basis the same warning names the documented value, and the other column is the measured one.
    const htmlDoc = resultsHtml([{ id, entry: data, evaluation: evDoc, alternate: evIncluded }], state(workload, generatedAt, { basis: "documented" }));
    expect(htmlDoc).toContain("Totals use the documented value.");
    expect(htmlDoc).toContain(`<th scope="col" class="num">Measured basis</th>`);

    // Billing mode not chosen: neither the included sentence nor a cost heading, and a prompt to choose.
    const evUndecided = evaluate(provider, data, generatedAt, { workload, chosen: { service_tier: "standard", batch: false }, basis: "measured", through: null, at: generatedAt });
    const htmlUndecided = resultsHtml([{ id, entry: data, evaluation: evUndecided }], state(workload, generatedAt));
    expect(htmlUndecided).not.toContain(SUBSCRIPTION_DISCLAIMER);
    expect(htmlUndecided).not.toContain("API-equivalent estimate");
    expect(htmlUndecided).not.toContain("Cost estimate");
    expect(htmlUndecided).toContain("Choose a billing mode under Request");
  });

  it("sets the entries side by side, with 'no such lifetime' and no winner where an entry has no total", () => {
    const opus = loadFixture("anthropic/claude-opus-5-5");
    const conc = loadFixture("concentrate/gpt-6-sol");
    const workload = session();
    const ev1: Evaluation = evaluate(opus.provider, opus.data, opus.generatedAt, { workload, chosen: { service_tier: "standard", batch: false, region: "global" }, basis: "measured", through: null, at: opus.generatedAt });
    const ev2: Evaluation = evaluate(conc.provider, conc.data, conc.generatedAt, { workload, chosen: {}, basis: "measured", through: null, at: conc.generatedAt });
    const html = resultsHtml(
      [{ id: "anthropic/claude-opus-5-5", entry: opus.data, evaluation: ev1 }, { id: "concentrate/gpt-6-sol", entry: conc.data, evaluation: ev2 }],
      state(workload, opus.generatedAt),
    );
    const compare = html.slice(html.indexOf("<section"));
    expect(compare).toContain(`<section class="calc-compare" id="calc-side"><h3>Side by side</h3>`);
    expect(compare).toContain(`<caption class="sr-only">Totals by strategy and entry</caption>`);
    // Without a cache both have a total, so the lower one is named: concentrate/gpt-6-sol ($1.284) against opus ($2.568).
    expect(compare).toContain(`<tr><th scope="row">No cache</th><td class="num" data-label="anthropic/claude-opus-5-5"><span title="$2.568">$2.568</span></td><td class="num" data-label="concentrate/gpt-6-sol"><span title="$1.284">$1.284</span></td><td data-label="Lowest">concentrate/gpt-6-sol</td></tr>`);
    expect(compare).toContain(`<td class="num" data-label="concentrate/gpt-6-sol">no such lifetime</td><td data-label="Lowest">not compared</td>`);
    expect(compare).toContain(`<tr><th scope="row">Cache (12h)</th><td class="num" data-label="anthropic/claude-opus-5-5">no such lifetime</td><td class="num" data-label="concentrate/gpt-6-sol">unknown</td><td data-label="Lowest">not compared</td></tr>`);
    // Each entry's own cheapest strategy is marked in its column, in words.
    expect(compare.match(/<span class="badge calc-best">cheapest<\/span>/g)).toHaveLength(2);
    // Each entry stands whole, then the comparison; a link over the entries leads to it.
    expect(html.match(/<article class="calc-entry">/g)).toHaveLength(2);
    expect(html.lastIndexOf("</article>")).toBeLessThan(html.indexOf(`<section class="calc-compare"`));
    expect(html.startsWith(`<p class="hint">Each entry in full, then <a href="#calc-side">side by side</a>.</p><article`)).toBe(true);
    // Neither is a plan's entry: no column and no winner is marked as one.
    expect(compare).not.toMatch(/API-equivalent|billing mode/);
  });

  it("says a plan's sentence, or asks for the billing mode, before any amount, in whatever place the plan's entry stands", () => {
    const amounts = (html: string): number => html.search(/\$\d/);
    // Claude's subscription has two billing modes and the reader chooses one; Codex's usage is included, with nothing to choose.
    for (const [plan, api, asks] of [["claude-subscription/claude-sonnet-5-5", "anthropic/claude-sonnet-5-5", true], ["openai-codex/gpt-6.2-sol", "openai/gpt-6.2-sol", false]] as const) {
      const sub = loadFixture(plan), own = loadFixture(api), workload = session({ fresh: 1000, output: 500, turns: 8, gap_s: 3600 });
      const frameOf = (data: ReadingJSON, want: Record<string, string | boolean>) => resolveChosen(frame(data), want).chosen;
      const item = (id: string, f: { provider: string; generatedAt: string; data: ReadingJSON }, want: Record<string, string | boolean>) =>
        ({ id, entry: f.data, evaluation: evaluate(f.provider, f.data, f.generatedAt, { workload, chosen: frameOf(f.data, want), basis: "measured", through: null, at: f.generatedAt }) });
      const included = item(plan, sub, asks ? { billing_mode: "included" } : {}), paid = item(api, own, {}), undecided = item(plan, sub, {});
      expect([plan, included.evaluation.billing, paid.evaluation.billing, undecided.evaluation.billing]).toEqual([plan, "included", "per_use", asks ? null : "included"]);

      // Alone: the sentence, then the amounts.
      const alone = resultsHtml([included], state(workload, sub.generatedAt));
      expect(alone.indexOf(SUBSCRIPTION_DISCLAIMER)).toBeGreaterThan(-1);
      expect(alone.indexOf(SUBSCRIPTION_DISCLAIMER)).toBeLessThan(amounts(alone));
      expect(alone.indexOf(SUBSCRIPTION_DISCLAIMER)).toBeLessThan(alone.indexOf("$"));

      // Side by side, the plan's entry first and then second: the sentence is before the first amount both times.
      for (const items of [[included, paid], [paid, included]]) {
        const html = resultsHtml(items, state(workload, sub.generatedAt));
        expect(html.indexOf(SUBSCRIPTION_DISCLAIMER), items[0]!.id).toBeGreaterThan(-1);
        expect(html.indexOf(SUBSCRIPTION_DISCLAIMER), items[0]!.id).toBeLessThan(amounts(html));
        expect(html.indexOf(SUBSCRIPTION_DISCLAIMER), items[0]!.id).toBeLessThan(html.indexOf("$"));
        // The table of both comes after both entries, and names the plan's column and the plan's entry where it is lowest.
        const side = html.slice(html.indexOf(`<section class="calc-compare"`));
        expect(html.lastIndexOf("</article>")).toBeLessThan(html.indexOf(`<section class="calc-compare"`));
        expect(side).toContain(`<th scope="col" class="num">${plan}<span class="hint">API-equivalent estimate</span></th>`);
        expect(side).toContain(`<th scope="col" class="num">${api}</th>`);
        expect(side).toContain(`data-label="${plan}: API-equivalent estimate"`);
        // The two are priced at the same rates, so they tie, and the plan's entry is never named without the mark.
        const lowest = [...side.matchAll(/<td data-label="Lowest">([^<]*)<\/td>/g)].map((match) => match[1]!);
        expect(lowest.length).toBeGreaterThan(0);
        for (const cell of lowest) if (cell.includes(plan)) expect(cell).toContain(`${plan} (API-equivalent)`);
        expect(lowest.some((cell) => cell.includes(`${plan} (API-equivalent)`))).toBe(true);
        for (const cell of lowest) expect(cell).not.toContain(`${api} (`);
      }
      // Second, the line over the entries names the entry it is about.
      expect(resultsHtml([paid, included], state(workload, sub.generatedAt)).startsWith(`<p class="calc-plan"><code>${plan}</code>: ${SUBSCRIPTION_DISCLAIMER}`)).toBe(true);

      // The billing mode not chosen: the question is before the first amount, and the column says it is not chosen.
      for (const items of asks ? [[undecided, paid], [paid, undecided]] : []) {
        const html = resultsHtml(items, state(workload, sub.generatedAt));
        expect(html).not.toContain(SUBSCRIPTION_DISCLAIMER);
        expect(html.indexOf("Choose a billing mode under Request"), items[0]!.id).toBeGreaterThan(-1);
        expect(html.indexOf("Choose a billing mode under Request"), items[0]!.id).toBeLessThan(amounts(html));
        expect(html).toContain(`<th scope="col" class="num">${plan}<span class="hint">Billing mode not chosen</span></th>`);
        expect(html).not.toContain("API-equivalent");
      }
    }
  });

  it("renders human price-condition warnings on DeepSeek peak, Claude usage credits, and OpenAI healthcare promotional entries", () => {
    const workload = session({ gap_s: 120 });
    const nextOffPeakUtcNoon = (generatedAt: string): string => {
      const sameDay = `${generatedAt.slice(0, 10)}T12:00:00Z`;
      if (Date.parse(sameDay) >= Date.parse(generatedAt)) return sameDay;
      return `${new Date(Date.parse(sameDay) + 86_400_000).toISOString().slice(0, 10)}T12:00:00Z`;
    };
    const cases = [
      { provider: "deepseek", model: "deepseek-v4-pro", chosen: {}, offPeak: true, phrase: /peak hours.*twice/i, promotional: undefined },
      { provider: "claude-subscription", model: "claude-fable-5-2", chosen: { service_tier: "standard", batch: false, billing_mode: "included" }, offPeak: false, phrase: /usage credits/i, promotional: undefined },
      { provider: "openai", model: "gpt-6-astra-healthcare", chosen: { service_tier: "standard", batch: false, region: "global" }, offPeak: false, phrase: /promotional/i, promotional: true },
    ] as const;
    for (const tc of cases) {
      const { generatedAt, data } = loadPublishedReading(tc.provider, tc.model);
      const id = `${tc.provider}/${tc.model}`;
      expect(data.price?.promotional, id).toBe(tc.promotional);
      expect(data.price?.conditions?.length, id).toBeGreaterThan(0);
      const evalAt = tc.offPeak ? nextOffPeakUtcNoon(generatedAt) : generatedAt;
      const ev = evaluate(tc.provider, data, generatedAt, { workload, chosen: resolveChosen(frame(data), tc.chosen).chosen, basis: "measured", through: null, at: evalAt });
      expect(ev.strategies.find((s) => s.id === "none")?.state, id).toBe("known");
      expect(ev.caveats.some((c) => c.code === "price_conditions" && c.text && tc.phrase.test(c.text)), id).toBe(true);
      const html = resultsHtml([{ id, at: evalAt, entry: data, evaluation: ev }], state(workload, evalAt));
      expect(words(html), id).toContain("A price condition, not applied:");
      expect(words(html), id).toMatch(tc.phrase);
      expect(html, id).toContain(`<code>GET /api/v3/readings/${tc.provider}</code>`);
    }
  });

  it("says a write that costs no more than plain input in words, never as 0 or a negative number of turns", () => {
    const workload = session({ gap_s: 120 });
    const opus = loadFixture("anthropic/claude-opus-5-5"), chosen = { service_tier: "standard", batch: false, region: "global" };
    const closedOf = (write: (rate: { input: number; cache_read: number }) => Record<string, number>): string => {
      const data: ReadingJSON = { ...opus.data, price: { ...opus.data.price, text: opus.data.price!.text!.map((row) =>
        ({ ...row, value: row.value ? { ...row.value, cache_write: write(row.value as { input: number; cache_read: number }) } : null })) } };
      const ev = evaluate(opus.provider, data, opus.generatedAt, { workload, chosen, basis: "measured", through: null, at: opus.generatedAt });
      return words(resultsHtml([{ id: "anthropic/claude-opus-5-5", entry: data, evaluation: ev }], state(workload, opus.generatedAt)));
    };
    const asPublished = closedOf((rate) => ({ "5m": rate.input * 1.25, "1h": rate.input * 2 }));
    expect(asPublished).toMatch(/Cache \(5m\) repays its write after [0-9.]+ turns\./);
    // A positive write strictly below input is withheld as unknown (likely a surcharge, not a total write price).
    for (const text of [closedOf((rate) => ({ "5m": rate.cache_read, "1h": rate.cache_read / 2 })), closedOf((rate) => ({ "5m": (rate.cache_read + rate.input) / 2, "1h": rate.cache_read }))]) {
      expect(text).toContain("cache write price for 5m is below input");
      expect(text).not.toContain("saves from turn 1");
      expect(text).not.toMatch(/after -?[0-9.]+ turns/);
    }
    // A published zero write price is used as zero and saves from turn 1.
    const freeWrite = closedOf(() => ({ "5m": 0, "1h": 0 }));
    expect(freeWrite).toContain("Cache (5m) saves from turn 1: its write costs less than plain input.");
    expect(freeWrite).not.toMatch(/after -?[0-9.]+ turns/);
    // When turns <= burst there are zero inter-burst idle gaps, so Cheapest by idle gap is omitted.
    const singleBurst = session({ turns: 5, burst: 5 });
    const evSingleBurst = evaluate(opus.provider, opus.data, opus.generatedAt, { workload: singleBurst, chosen, basis: "measured", through: null, at: opus.generatedAt });
    const singleBurstHtml = resultsHtml([{ id: "anthropic/claude-opus-5-5", entry: opus.data, evaluation: evSingleBurst }], state(singleBurst, opus.generatedAt));
    expect(singleBurstHtml).not.toContain("Cheapest by idle gap");
    // Per-entry clamped evaluation instant overrides an older browser clock in time-dependent notes.
    const timed = loadFixture("aimlapi/deepseek/deepseek-v4-flash");
    const evTimed = evaluate(timed.provider, timed.data, timed.generatedAt, { workload, chosen: {}, basis: "measured", through: null, at: timed.generatedAt });
    const timedHtml = resultsHtml(
      [{ id: "aimlapi/deepseek/deepseek-v4-flash", at: timed.generatedAt, entry: timed.data, evaluation: evTimed }],
      state(workload, "2020-01-01T00:00:00.000Z"),
    );
    expect(timedHtml).toContain(`priced as of ${timed.generatedAt}.`);
    expect(timedHtml).not.toContain("2020-01-01T00:00:00.000Z");
    // A write at the input price: the first turn costs the same, the second is ahead.
    const level = closedOf((rate) => ({ "5m": rate.input, "1h": rate.input }));
    expect(level).toContain("Cache (5m) has no write surcharge: its write costs what plain input costs, and it saves from turn 2.");
    expect(level).not.toMatch(/after -?[0-9.]+ turns/);
  });

  it("gives every table a caption and scoped headers, and a label on every cell for the stacked layout", () => {
    const { provider, generatedAt, data } = loadFixture("anthropic/claude-opus-5-5");
    const workload = session();
    const ev = evaluate(provider, data, generatedAt, { workload, chosen: { service_tier: "standard", batch: false, region: "global" }, basis: "measured", through: null, at: generatedAt });
    const html = resultsHtml([{ id: "anthropic/claude-opus-5-5", entry: data, evaluation: ev }], state(workload, generatedAt));
    const tables = html.match(/<table[\s\S]*?<\/table>/g)!;
    expect(tables).toHaveLength(3);
    for (const table of tables) {
      expect(table).toMatch(/^<table class="facts stack-(?:phone|tablet)[^"]*"><caption class="sr-only">[^<]+<\/caption><thead>/);
      expect(table.match(/<th(?=[ >])(?![^>]*scope="(?:col|row)")[^>]*>/g)).toBeNull();
      expect(table.match(/<td(?=[ >])(?![^>]*(?:data-label|colspan)=")[^>]*>/g)).toBeNull();
    }
    // The cheapest is a word beside the name, and a colour's key is hidden from a screen reader.
    expect(html).toContain(`<span class="badge calc-best">cheapest</span>`);
    expect(html).toContain(`<i class="calc-key s-n" aria-hidden="true"></i>No cache`);
  });

  it("says what is missing where there is no evaluation: nothing chosen, loading, not in the publication, not loaded", () => {
    const at = "2026-12-07T18:00:00Z", workload = session();
    expect(resultsHtml([], state(workload, at))).toBe(`<p class="calc-empty">Choose an entry to estimate totals from published rates.</p>`);
    expect(statusText([])).toBe("");
    expect(words(resultsHtml([{ id: "a/b", state: "loading" }], state(workload, at)))).toBe("a/b Loading.");
    const missing = resultsHtml([{ id: "a/b", state: "missing" }], state(workload, at));
    expect(words(missing)).toBe("a/b No entry a/b in the current publication. Remove");
    expect(missing).toContain(`<button type="button" class="button" data-remove="a/b">Remove</button>`);
    const failed = resultsHtml([{ id: "a/b", state: "failed" }], state(workload, at));
    expect(words(failed)).toBe("a/b The entry could not be loaded. Try again Remove");
    expect(failed).toContain(`<button type="button" class="button" data-retry="a/b">Try again</button>`);
    // A field that is not valid: the estimate that stays is said to be the earlier one.
    expect(resultsHtml([], state(workload, at, { stale: true }))).toContain(`<p class="calc-warn">A field is not valid. The estimate is for the previous values.</p>`);
  });

  it("lists the search's matches, the chosen entries and a select's options as native controls", () => {
    expect(searchHtml([])).toBe("");
    // What was found is a sentence for the status line over the list, not part of the list.
    expect(matchText(0, 0)).toBe("No matching entries.");
    expect(matchText(46, 46)).toBe("46 of 46 entries.");
    expect(matchText(50, 1234)).toBe("50 of 1,234 entries. Name the provider first to narrow the list.");
    const rows = [{ provider: "a", model: "b/c", name: "B C", cache: "yes" as const }, { provider: "d", model: "e", name: "E", cache: "unknown" as const }];
    expect(searchHtml(rows)).toBe(
      `<ul>`
      + `<li><button type="button" data-entry="a/b/c"><span>B C</span> <code>a/b/c</code> <span class="badge">cache: yes</span></button></li>`
      + `<li><button type="button" data-entry="d/e"><span>E</span> <code>d/e</code> <span class="badge">cache: unknown</span></button></li></ul>`,
    );
    // One already chosen cannot be chosen again; with three chosen none can.
    expect(searchHtml(rows, ["d/e"]).match(/<button[^>]*>/g)).toEqual([`<button type="button" data-entry="a/b/c">`, `<button type="button" data-entry="d/e" disabled>`]);
    expect(searchHtml(rows, ["x/1", "x/2", "x/3"]).match(/ disabled>/g)).toHaveLength(2);
    expect(chosenHtml([])).toBe("");
    expect(chosenHtml(["a/b"])).toBe(`<ul aria-label="Chosen entries"><li><code>a/b</code><button type="button" class="copy" data-remove="a/b" aria-label="Remove a/b">Remove</button></li></ul>`);
    expect(optionsHtml([["standard", "standard"], ["fast", "fast"]], "fast", null)).toBe(`<option value="standard">standard</option><option value="fast" selected>fast</option>`);
    // A setting the reader must choose starts on an empty first option, never on a value.
    expect(optionsHtml([["included", "included"]], "", "Choose")).toBe(`<option value="">Choose</option><option value="included">included</option>`);
  });

  it("carries its own formatters, equal to src/core/format.ts's: the script shares no module with the catalog's", () => {
    for (const value of ["", "plain", `<a href="x">'&'</a>`, 0, 12.5, null, undefined]) expect([value, escapeHtml(value)]).toEqual([value, format.escapeHtml(value)]);
    for (const value of [0, 7, 999, 1000, 1048576, 10_000_000]) expect([value, exact(value)]).toEqual([value, format.exact(value)]);
    for (const ref of ["anthropic/claude-opus-5-5", "openrouter/anthropic/claude-opus-5.5", "a/b c", "a/b:c@d~e"]) expect([ref, entryHref(ref)]).toEqual([ref, format.entryHref(ref)]);
    for (const seconds of [0, 1, 10, 59, 60, 90, 270, 300, 1620, 3300, 3599, 3600, 3660, 5400, 43200, 86400, 90000, 604800]) expect([seconds, duration(seconds)]).toEqual([seconds, format.duration(seconds)]);
    // The one difference: above an hour, a time that is no whole number of minutes stays in hours and minutes.
    expect([duration(50490), format.duration(50490)]).toEqual(["14 h 1.5 min", "841.5 min"]);
    expect(duration(3630)).toBe("1 h 0.5 min");
  });
});
