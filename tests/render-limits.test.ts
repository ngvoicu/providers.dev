import { describe, expect, it } from "vitest";
import { CACHE_AGES_S } from "../src/core/cache.ts";
import { buildIndex, type Summary } from "../src/core/entries.ts";
import type { JsonObject } from "../src/core/merge.ts";
import { emptyInputWindow, inputWindow, type InputWindow } from "../src/core/limits.ts";
import { entryHtml } from "../src/core/render/entry.ts";
import { tableHead } from "../src/core/render/row.ts";
import { modelHtml } from "../src/core/detail-view.ts";
import { canonicalModels } from "../src/core/resources.ts";
import { resolve } from "../src/core/resolve.ts";
import { NS, UpstreamModel, type ModelExtension } from "../src/core/schema.ts";
import { finishWindow, limitOf, summaryOf } from "./helpers.ts";
import { emptySafeValues, type SafeValue, type SafeValues, type SourceValue } from "../src/core/safe.ts";

import { count } from "./render-fixtures.ts";

describe("the context window", () => {
  const { catalog } = resolve({
    upstream: { lab: { id: "lab", name: "Lab", models: { m: UpstreamModel.parse({ id: "m", name: "M" }) } } },
    additions: [], overrides: [], routes: {}, access: { default: "api", default_basis: "fixture", patterns: [], providers: {} }, upstreamDate: "2026-11-15",
  });
  const index = buildIndex(catalog, "fixture", "2026-11-15T00:00:00Z", "2026-11-15T00:00:00Z");
  const statement = (more: Partial<SourceValue>): SourceValue => ({ source: "models.dev", value: null, withheld: false, at_least: false, below: null, scope: null, date: "2026-11-15", evidence_url: null, client: null, client_label: null, client_kind: null, evaluation_id: null, ...more });
  const window = (more: Partial<SafeValue>): SafeValue => ({ ...emptySafeValues().input_window, ...more });
  /** openai-codex/gpt-6.1-sol: a lower bound through the proxy on a login, models.dev's cap, pi's window, and a larger total. */
  const SOL = window({
    value: 921500, at_least: true, scope: "input", window_tokens: 1050000, source: "measured", date: "2026-11-17", agreement: "differ",
    sources: [
      statement({ source: "measured", value: 921500, at_least: true, below: 922300, scope: "input", date: "2026-11-17", evidence_url: "https://example.com/limits-codex.jsonl", client: "cliproxyapi", client_label: "Requests sent through Provimux", client_kind: "proxy" }),
      statement({ value: 922000, scope: "input" }),
      statement({ source: "pi.dev", value: 500000, scope: "window", date: "2026-11-20" }),
    ],
  });
  /** anthropic/claude-opus-5-5: a window two catalogs state alike. */
  const OPUS = window({ value: 1000000, scope: "window", source: "models.dev", date: "2026-11-15", agreement: "agree", sources: [statement({ value: 1000000, scope: "window" }), statement({ source: "pi.dev", value: 1000000, scope: "window", date: "2026-11-20" })] });
  /** openai/gpt-6.2-astra: models.dev's cap under its larger context, pi's smaller window. */
  const ASTRA = window({ value: 922000, scope: "input", window_tokens: 1050000, source: "models.dev", date: "2026-11-15", agreement: "differ", sources: [statement({ value: 922000, scope: "input" }), statement({ source: "pi.dev", value: 272000, scope: "window", date: "2026-11-20" })] });
  const page = (input_window: SafeValue, more: Partial<Summary> = {}): string => {
    const model = structuredClone(catalog.lab!.models.m!) as JsonObject;
    return entryHtml({ summary: { ...index.entries[0]!, safe: { ...emptySafeValues(), input_window, differing: input_window.agreement === "differ" ? ["input_window"] : [] }, ...more }, provider: index.providers[0]!, model, today: { date: new Date("2026-11-18T00:00:00Z"), stale_after_days: 90 }, cache_ages_s: CACHE_AGES_S });
  };
  const strip = (html: string): string => html.replace(/<div class="warn-tip"[\s\S]*?<\/div>/g, "");
  const text = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const limits = (html: string): string => html.slice(html.indexOf('<h2 id="limits">'), html.indexOf("<h3>Limit evaluations"));
  const tile = (html: string): string => html.slice(html.indexOf('<div class="tile"><div class="label">Context window'), html.indexOf('<div class="tile"><div class="label">Maximum output'));
  const listOf = (html: string, id: string): string => { const at = html.indexOf(`<div class="warn-tip" id="${id}"`); return html.slice(at, html.indexOf("</div>", at) + 6); };

  it("is labelled Context window and shows safe.input_window.value, at least where at_least, in the tile and in its row, its source and date beside it", () => {
    expect(text(strip(tile(page(SOL))))).toBe("Context window at least 921,500 tokens Measured · 2026-11-17 1,050,000 including the response");
    expect(text(strip(limits(page(SOL))))).toBe("Limits Limit Value Source Context window The most input one request can carry, in tokens at least 921,500 tokens 1,050,000 including the response Measured · 2026-11-17 Measured overrides models.dev: 922,000 tokens · overrides pi.dev: 500,000 tokens Maximum output The most one response can hold. A maximum, not a default Unknown —");
    expect(text(strip(tile(page(OPUS))))).toBe("Context window 1,000,000 tokens models.dev · 2026-11-15 · imported");
    expect(text(strip(tile(page(window({})))))).toBe("Context window Unknown —");
    for (const html of [page(SOL), page(OPUS)]) expect(html).not.toMatch(/Input window|Largest input|>Documented<|>Measured<\/h3>/);
  });

  it("carries the note exactly where window_tokens is not null, and compares nothing to put it there", () => {
    expect(count(page(ASTRA), "1,050,000 including the response")).toBe(2);
    expect(page(OPUS)).not.toContain("including the response");
    // A note the API publishes is printed whatever the value; none is made of limit.context.
    expect(count(page({ ...OPUS, window_tokens: 2000000 }), "2,000,000 including the response")).toBe(2);
    expect(page(OPUS, { context: 2000000, input: 900000 })).not.toMatch(/2,000,000|900,000|including the response/);
  });

  it("warns exactly where agreement is differ, and its list names the measurement: client, refused size, raw result", () => {
    const html = page(SOL);
    expect(count(html, 'class="warn-sign"')).toBe(2);
    expect(text(listOf(html, "warn-row-input_window"))).toBe("Not all sources agree Context window Measured at least 921,500 tokens (the value on this page) 2026-11-17 Requests sent through Provimux · 922,300 refused · Raw result models.dev 922,000 tokens 2026-11-15 pi.dev 500,000 tokens 2026-11-20 How a value is chosen");
    expect(listOf(html, "warn-row-input_window")).toContain('<a href="https://example.com/limits-codex.jsonl" rel="noopener">Raw result</a>');
    expect(page(OPUS)).not.toContain("warn-sign");
    // The same sources with agreement "agree": no warning, whatever the numbers.
    expect(page({ ...SOL, agreement: "agree" })).not.toContain("warn-sign");
  });

  it("reads nothing else of the entry: not limit.context, not the input window record, not the measured fields of a summary", () => {
    const html = strip(page(OPUS, { context: 2000000, input: 1500000, measured_input_accepted: 1200000, measured_input_refused: 1300000, input_window: { ...emptyInputWindow(), tokens: 1100000, basis: "measured", bound: "at_least", scope: "input", source: "providers.dev" } }));
    expect(html).not.toMatch(/2,000,000|1,500,000|1,200,000|1,300,000|1,100,000/);
  });

  it("marks a limit evaluation the API says does not count (chosen false) For comparison, as the cache table does, and one that counts not", () => {
    // openrouter/openai/gpt-6.1-sol: a window named through the proxy on an API-key entry, not counted; one direct, counted.
    const model = structuredClone(catalog.lab!.models.m!) as JsonObject;
    const extension = model[NS] as unknown as ModelExtension;
    const proxy = limitOf({ route: "openrouter", route_label: "OpenRouter API key", client: "cliproxyapi", client_label: "Requests sent through Provimux", client_kind: "proxy", context: 1050000, date: "2026-11-17", source: "https://example.com/proxy.jsonl" });
    const direct = limitOf({ route: "openrouter", route_label: "OpenRouter API key", context: 1050000, date: "2026-11-18", source: "https://example.com/direct.jsonl" });
    extension.limits.measured = [proxy, direct];
    extension.limits.input_window = inputWindow({ context: 1050000, input: 922000 }, [], [proxy, direct], () => ({ source: "models.dev", date: "2026-11-15" }));
    expect(extension.limits.input_window.measurements.map((item) => [item.client, item.chosen])).toEqual([["cliproxyapi", false], ["direct", true]]);
    const html = entryHtml({ summary: { ...index.entries[0]!, safe: { ...emptySafeValues(), input_window: OPUS } }, provider: index.providers[0]!, model, today: { date: new Date("2026-11-18T00:00:00Z"), stale_after_days: 90 }, cache_ages_s: CACHE_AGES_S });
    const rows = [...html.slice(html.indexOf("<h3>Limit evaluations")).matchAll(/<tr( class="not-counted")?><td data-label="Date">([\s\S]*?)<\/tr>/g)].map((match) => [Boolean(match[1]), text(match[2]!).includes("For comparison"), text(match[2]!).slice(0, 10)]);
    expect(rows).toEqual([[true, true, "2026-11-17"], [false, false, "2026-11-18"]]);
    // The marker is the API's: with the item counted, the same row says nothing.
    extension.limits.input_window.measurements.forEach((item) => (item.chosen = true));
    const counted = entryHtml({ summary: { ...index.entries[0]!, safe: { ...emptySafeValues(), input_window: OPUS } }, provider: index.providers[0]!, model, today: { date: new Date("2026-11-18T00:00:00Z"), stale_after_days: 90 }, cache_ages_s: CACHE_AGES_S });
    expect(text(html.slice(html.indexOf("<h3>Limit evaluations")))).toMatch(/OpenRouter API key Requests sent through Provimux For comparison The context window above comes from models\.dev /);
    expect(counted.slice(counted.indexOf("<h3>Limit evaluations"))).not.toMatch(/For comparison|context window above comes from/);
  });

  it("is the list's Context window column, sorted by input_window, with no second window column", () => {
    const head = tableHead({ sortable: true });
    expect(head).toContain('<button type="button" data-sort="input_window"');
    expect([...head.matchAll(/data-sort="([^"]+)"[^>]*>([^<]+)</g)].map((match) => `${match[1]} ${match[2]}`)).toEqual(["name Model", "provider Provider", "input_window Context window", "max_output Max output", "price_in Price in / out", "release_date Released", "verified Source"]);
    expect(head).not.toMatch(/documented|measured|Input window|>Context</);
  });
});

// The page's three rules (docs/design/sources-side-by-side.md, section 8): a quantity is its safe value and nothing else; the
// warning is `agreement: "differ"` (for the price, `differs`) and nothing else; the page works nothing out.
describe("the safe values of an entry page", () => {
  const { catalog } = resolve({
    upstream: { lab: { id: "lab", name: "Lab", models: { m: UpstreamModel.parse({ id: "m", name: "M", cost: { text: { input: { price: 0.083333, cache: { read: 0.0083333 } }, output: { price: 4 } } } }) } } },
    additions: [], overrides: [], routes: {}, access: { default: "api", default_basis: "fixture", patterns: [], providers: {} }, upstreamDate: "2026-11-15",
  });
  const index = buildIndex(catalog, "fixture", "2026-11-15T00:00:00Z", "2026-11-15T00:00:00Z");
  const stated = (source: SourceValue["source"], value: number, more: Partial<SourceValue> = {}): SourceValue => ({ source, value, withheld: false, at_least: false, below: null, scope: null, date: source === "pi.dev" ? "2026-11-12" : "2026-11-15", evidence_url: null, client: null, client_label: null, client_kind: null, evaluation_id: null, ...more });
  const number = (unit: "tokens" | "seconds", sources: SourceValue[], agreement: SafeValue["agreement"]): SafeValue => ({ value: sources[0]?.value ?? null, unit, at_least: false, scope: null, window_tokens: null, source: sources[0]?.source ?? null, date: sources[0]?.date ?? null, agreement, sources, unknown_reason: null });
  const base = index.entries[0]!;
  /** Every quantity stated by models.dev and pi alike, or otherwise where `differ`. */
  const safeOf = (differ: boolean): SafeValues => {
    const pair = (unit: "tokens" | "seconds", value: number, other: number): SafeValue => number(unit, [stated("models.dev", value), stated("pi.dev", differ ? other : value)], differ ? "differ" : "agree");
    const price = base.safe.price;
    return {
      input_window: pair("tokens", 200000, 190000), max_output: pair("tokens", 32000, 16000), cache_short: pair("seconds", 300, 600), cache_long: pair("seconds", 3600, 0),
      price: { ...price, agreement: differ ? "differ" : "agree", differs: differ ? ["input", "cache_read", "tiers"] : [], sources: [...price.sources, { ...price.sources[0]!, source: "pi.dev", input: differ ? 0.1 : 0.083333, date: "2026-11-12", tiers: differ ? [{ input_tokens_above: 200000, input: 0.2, output: 8, cache_read: null, cache_write: null, cache_write_lifetimes: [] }] : [] }] },
      differing: differ ? ["input_window", "max_output", "cache_short", "cache_long", "price"] : [],
    };
  };
  const page = (safe: SafeValues): string => entryHtml({ summary: { ...base, safe }, provider: index.providers[0]!, model: catalog.lab!.models.m!, today: { date: new Date("2026-11-16T00:00:00Z"), stale_after_days: 90 }, cache_ages_s: CACHE_AGES_S });
  const strip = (html: string): string => html.replace(/<div class="warn-tip"[\s\S]*?<\/div>/g, "");
  const text = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  /** The page without the origin of each value (its line in a tile, its Source cell in a row): the values alone. */
  const bare = (html: string): string => html.replace(/<div class="origin-line[^"]*"[^>]*>[\s\S]*?<\/div>/g, "").replace(/<td class="origin-cell[^"]*"[\s\S]*?<\/td>/g, "");
  /** The places a value is printed: the tiles, and the tables of the three topics, without the evidence under them. */
  const origins = (html: string): string => strip([
    html.slice(html.indexOf('<div class="tiles'), html.indexOf("<h3>Limit evaluations")),
    html.slice(html.indexOf('<h2 id="price">'), html.indexOf("<h3>Request controls</h3>")),
    html.slice(html.indexOf('<h2 id="cache">'), html.indexOf("<h3>Cache evaluations</h3>")),
  ].join(" "));
  /** The values alone, as `origins` has them without the origin of each. */
  const cells = (html: string): string => bare(origins(html));
  const signs = (html: string): string[] => [...html.matchAll(/popovertarget="warn-([^"]+)"/g)].map((match) => match[1]!);

  it("prints providers.dev's reason under a blank, in the tile and in the row, and Not supported for a refused lifetime", () => {
    const none = (unit: "tokens" | "seconds", unknown_reason: SafeValue["unknown_reason"]): SafeValue => ({ ...number(unit, [], "none"), unknown_reason });
    const safe: SafeValues = {
      ...safeOf(false),
      max_output: none("tokens", { kind: "not_evaluated", text: "Not tested on the login yet.", date: "2026-11-17", evidence_url: "https://example.com/limits" }),
      cache_long: none("seconds", { kind: "unsupported", text: "The plan refused a request for the 12-hour lifetime.", date: "2026-11-29", evidence_url: "https://example.com/probe" }),
      cache_short: none("seconds", null),
    };
    const html = page(safe);
    const tiles = html.slice(html.indexOf('<div class="tiles'), html.indexOf('<section aria-labelledby="limits">'));
    // Under a blank, a dash where no source gives a value, then providers.dev's reason.
    const dash = '<div class="origin-line none" title="No source states a value.">—</div>';
    expect(tiles).toContain(`<div class="foot">${dash}<div class="blank-why">Not tested on the login yet.</div></div>`);
    expect(tiles).toContain('<span class="unknown" title="The plan refused a request for the 12-hour lifetime.">Not supported</span>');
    expect(tiles).toContain(`<div class="foot">${dash}<div class="blank-why">The plan refused a request for the 12-hour lifetime.</div></div>`);
    const limits = html.slice(html.indexOf('<h2 id="limits">'), html.indexOf("<h3>Limit evaluations"));
    expect(limits).toContain('<span class="unknown" title="Not tested on the login yet.">Unknown</span></span></span><div class="blank-why">Not tested on the login yet.</div></td><td class="origin-cell span-row" data-label="Source"><span class="muted" title="No source states a value.">—</span></td>');
    const cache = html.slice(html.indexOf('<h2 id="cache">'), html.indexOf("<h3>Cache evaluations</h3>"));
    expect(cache).toContain(">Not supported</span></span></span><div class=\"blank-why\">The plan refused a request for the 12-hour lifetime.</div></td>");
    // A blank with no reason is Unknown and a dash for its source, nothing more.
    expect(text(cache)).toContain("Cache lifetime, short Without asking for a lifetime, or with the shortest one Unknown — Cache lifetime, long");
  });

  it("warns on each of the five quantities exactly where its agreement is differ, in its tile and its row; on the price, on the parts of differs", () => {
    expect(signs(page(safeOf(true)))).toEqual(["tile-input_window", "tile-max_output", "tile-price", "tile-cache_short", "tile-cache_long", "row-input_window", "row-max_output", "answer-price", "price-input", "price-cache_read", "price-rates", "row-cache_short", "row-cache_long"]);
    expect(signs(page(safeOf(false)))).toEqual([]);
    // agreement alone decides: the same numbers that differ, published as agreeing, carry no warning.
    const told = safeOf(true);
    for (const key of ["input_window", "max_output", "cache_short", "cache_long"] as const) told[key].agreement = "agree";
    told.price = { ...told.price, agreement: "agree", differs: [] };
    expect(signs(page({ ...told, differing: [] }))).toEqual([]);
  });

  // The truth standard (2026-12-11) reverses the old rule that a cell named no source: every value now prints its
  // source, its date and its trust word beside it, and what every other source states of it.
  it("prints beside every value its source, its date and its trust word, and what every other source states", () => {
    const agree = page(safeOf(false));
    // Each tile: the value, then one line with its source and date; an imported one says so.
    expect(origins(agree).split('<div class="origin-line imported"').length - 1).toBe(5);
    expect(text(origins(agree))).toMatch(/^Context window 200,000 tokens models\.dev · 2026-11-15 · imported Maximum output 32,000 tokens models\.dev · 2026-11-15 · imported Price \$0\.083333 \/ \$4 Input \/ output, per 1M tokens models\.dev · 2026-11-15 · imported Cache lifetime, short 5 min models\.dev · 2026-11-15 · imported Cache lifetime, long 1 h models\.dev · 2026-11-15 · imported /);
    // Each row: a Source cell with the source, its date, the trust word, and pi's statement beside it.
    for (const label of ["Context window", "Maximum output", "Cache lifetime, short", "Cache lifetime, long"]) expect(text(origins(agree)), label).toMatch(new RegExp(`${label} [^·]*? models\\.dev · 2026-11-15 Imported, not checked pi\\.dev agrees`));
    expect(text(origins(agree))).toContain("Input $0.083333 / 1M tokens models.dev · 2026-11-15 Imported, not checked pi.dev agrees");
    // Where the sources differ, the value overrides the later source's figure, named beside it as well as in the warning.
    const differ = text(origins(page(safeOf(true))));
    expect(differ).toContain("200,000 tokens models.dev · 2026-11-15 Imported, not checked overrides pi.dev: 190,000 tokens");
    expect(differ).toContain("5 min models.dev · 2026-11-15 Imported, not checked overrides pi.dev: 10 min");
    expect(differ).toContain("1 h models.dev · 2026-11-15 Imported, not checked overrides pi.dev: No cache");
    expect(differ).toContain("Input $0.083333 / 1M tokens models.dev · 2026-11-15 Imported, not checked overrides pi.dev: $0.10 / 1M");
    for (const html of [page(safeOf(true)), agree]) expect(html).not.toMatch(/class="(basis|case|pi-note|pi-line)/);
  });

  it("names the trust word of each source: Measured, Stated with evidence, Imported, not checked; a dash where no source states a value", () => {
    const safe = safeOf(false);
    safe.input_window = number("tokens", [stated("measured", 199000, { client_label: "Requests sent straight to the provider", client_kind: "direct" }), stated("models.dev", 200000)], "agree");
    safe.max_output = number("tokens", [stated("providers.dev", 32000, { evidence_url: "https://example.com/limits" })], "single");
    safe.cache_short = number("seconds", [stated("provider-docs", 300)], "single");
    safe.cache_long = number("seconds", [], "none");
    const html = origins(page(safe));
    expect(text(html)).toContain("Context window 199,000 tokens Measured · 2026-11-15 Maximum output 32,000 tokens providers.dev · 2026-11-15 ");
    expect(text(html)).toContain("199,000 tokens Measured · 2026-11-15 Measured overrides models.dev: 200,000 tokens");
    expect(text(html)).toContain("32,000 tokens providers.dev · 2026-11-15 Stated with evidence Only source");
    expect(html).toContain('<a href="https://example.com/limits" rel="noopener">providers.dev</a>');
    expect(text(html)).toContain("5 min Provider docs · 2026-11-15 Stated with evidence Only source");
    expect(text(html)).toContain("When the request asks for a longer lifetime Unknown —");
    expect(html).toContain('<div class="trust measured"');
    expect(html).toContain('<div class="trust stated"');
  });

  it("prints every price with every digit the API states, in a row, a tile and a warning", () => {
    const html = page(safeOf(true));
    expect(text(strip(html))).toContain("Input $0.083333 / 1M tokens");
    expect(text(strip(html))).toContain("Cache read $0.0083333 / 1M tokens");
    expect(text(cells(html))).toContain("Price $0.083333 / $4");
    expect(html).toContain('<span class="warn-val">$0.083333 <span class="unit">/ 1M</span>');
    expect(html).not.toMatch(/\$0\.0833\b|\$0\.0083\b/);
  });

  it("prints a measured lifetime of 0 as No safe lifetime and no lifetime as Unknown", () => {
    const safe = safeOf(false);
    safe.cache_short = number("seconds", [stated("measured", 0, { client_label: "Requests sent straight to the provider", client_kind: "direct" })], "single");
    safe.cache_long = number("seconds", [], "none");
    expect(text(cells(page(safe)))).toContain("Cache lifetime, short No safe lifetime Cache lifetime, long Unknown");
    expect(page(safe)).not.toContain("No cache");
  });

  it.each(["models.dev", "providers.dev", "provider-docs", "pi.dev"] as const)("prints a lifetime of 0 that %s states as No cache, the seconds in its title", (source) => {
    const safe = safeOf(false);
    safe.cache_short = number("seconds", [stated(source, 0)], "single");
    safe.cache_long = number("seconds", [stated(source, 0)], "single");
    const html = page(safe);
    expect(text(cells(html))).toContain("Cache lifetime, short No cache Cache lifetime, long No cache");
    expect(html).toContain('<span title="0 s">No cache</span>');
    expect(html).not.toContain("No safe lifetime");
  });

  it("names each source's 0 in a warning's list by what it says: No safe lifetime measured, No cache stated", () => {
    const safe = safeOf(false);
    safe.cache_short = number("seconds", [stated("measured", 0, { client_label: "Requests sent straight to the provider", client_kind: "direct" }), stated("models.dev", 0)], "agree");
    safe.cache_long = number("seconds", [stated("measured", 300, { client_label: "Requests sent straight to the provider", client_kind: "direct" }), stated("models.dev", 0)], "differ");
    const html = page(safe);
    expect(text(cells(html))).toContain("Cache lifetime, short No safe lifetime");
    const at = html.indexOf('id="warn-tile-cache_long"');
    const list = text(html.slice(at, html.indexOf("</ul>", at)));
    expect(list).toMatch(/Measured 5 min .*models\.dev No cache/);
  });
});

describe("the context window of a model", () => {
  const sourceOf = () => ({ source: "models.dev" as const, date: "2026-11-15" });
  const login = { route: "lab-subscription", route_label: "Lab plan", client: "cliproxyapi", client_label: "Requests sent through Provimux" };
  /** A window documented as the context window: input and output together. */
  const window = (context: number): InputWindow => finishWindow(inputWindow({ context }, [], [], sourceOf));
  /** An input limit documented under a larger context window: input alone. */
  const input = (tokens: number, context = 1050000): InputWindow => finishWindow(inputWindow({ context, input: tokens }, [], [], sourceOf));
  /** Nothing documented, a measurement that saw `accepted` taken and more refused: a lower bound. */
  const atLeast = (accepted: number): InputWindow => finishWindow(inputWindow(undefined, [], [limitOf({ ...login, input_accepted: accepted, input_refused: accepted + 7500, date: "2026-11-11" })], sourceOf));
  const none = emptyInputWindow();
  /** A model of the lab "lab" with one entry per window and context, the API's own way (canonicalModels): the lab's entry first. */
  const modelOf = (windows: [string, InputWindow, number?][]) =>
    canonicalModels(windows.map(([provider, w, context]) => summaryOf({ ref: `${provider}/m`, provider, model: "m", canonical_id: "lab/m", input_window: w, context: context ?? w.documented_tokens })))[0]!;
  const page = (windows: [string, InputWindow, number?][]): string => modelHtml(modelOf(windows), { lab: "Lab", p: "P", q: "Q", r: "R" }, { date: new Date("2026-11-16T00:00:00Z"), stale_after_days: 90 });
  const text = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const tiles = (html: string): string[] => html.slice(html.indexOf('<div class="tiles'), html.indexOf("</div>\n", html.indexOf('<div class="tiles'))).split('<div class="tile">').slice(1);
  /** The text of the Context window tile, the first. */
  const tile = (windows: [string, InputWindow, number?][]): string => text(tiles(page(windows))[0]!);
  /** The hover text of the tile's value. */
  const hover = (windows: [string, InputWindow, number?][]): string => /<div class="value small"><span title="([^"]*)"/.exec(tiles(page(windows))[0]!)?.[1] ?? "";

  it("is the first of four tiles, the two limits together, then the two counts: one window, as on an entry's page", () => {
    const html = page([["lab", window(1000000)], ["p", input(850000)]]);
    expect(html).toContain('<div class="tiles mt-6">');
    expect(tiles(html).map((one) => text(one.split('<div class="value')[0]!))).toEqual(["Context window", "Maximum output", "Entries", "With providers.dev evidence"]);
    expect(html).not.toContain("Input window");
  });

  it("gives the smallest to the largest among its entries, and the lab's own entry with what kind of figure it is", () => {
    expect(tile([["lab", window(1000000)], ["p", input(850000)], ["q", window(1000000)]])).toBe("Context window 850K to 1M tokens Smallest to largest among its entries At Lab: 1M");
    expect(hover([["lab", window(1000000)], ["p", input(850000)], ["q", window(1000000)]])).toBe("Smallest: 850,000 tokens, p/m. Largest: 1,000,000 tokens, lab/m.");
  });

  it("is the safe input window: an input limit under a larger window is the figure, and limit.context is not shown", () => {
    const tiled = tiles(page([["lab", input(922000), 1050000], ["p", input(922000), 1050000], ["q", window(271999)]])).map(text);
    expect(tiled[0]).toBe("Context window 272K to 922K tokens Smallest to largest among its entries At Lab: 922K");
    expect(tiled.join(" ")).not.toContain("1.05M");
  });

  it("counts the entries with no input window, and compares only the others", () => {
    expect(tile([["lab", window(1000000)], ["p", none], ["q", input(850000)]])).toBe("Context window 850K to 1M tokens Smallest to largest among its entries; unknown at 1 of 3 At Lab: 1M");
    expect(tile([["lab", none], ["p", window(1000000)], ["q", input(850000)]])).toBe("Context window 850K to 1M tokens Smallest to largest among its entries; unknown at 1 of 3 At Lab: unknown");
  });

  it("marks an end that is a lower bound with ≥, rounded down, and says what ≥ is", () => {
    // At the low end: devin/gpt-6-1-terra, at least 921,500 under documented 922,000.
    expect(tile([["lab", input(922000)], ["p", atLeast(921500)], ["q", input(1050000)]])).toBe("Context window ≥ 921K to 1.05M tokens Smallest to largest among its entries ≥ marks a lower bound At Lab: 922K");
    expect(hover([["lab", input(922000)], ["p", atLeast(921500)], ["q", input(1050000)]])).toBe("Smallest: at least 921,500 tokens, p/m. Largest: 1,050,000 tokens, q/m.");
    // At the high end.
    expect(tile([["lab", input(922000)], ["p", atLeast(1049999)]])).toBe("Context window 922K to ≥ 1.04M tokens Smallest to largest among its entries ≥ marks a lower bound At Lab: 922K");
    // Between the ends a lower bound changes neither.
    expect(tile([["lab", input(922000)], ["p", atLeast(950000)], ["q", input(1050000)]])).toBe("Context window 922K to 1.05M tokens Smallest to largest among its entries At Lab: 922K");
    // The lab's own entry a lower bound.
    expect(tile([["lab", atLeast(915011)], ["p", input(922000)]])).toBe("Context window ≥ 915K to 922K tokens Smallest to largest among its entries ≥ marks a lower bound At Lab: ≥ 915K");
  });

  it("ranks a lower bound above the same number that is not one: the smallest is the exact one, the largest the one that may be more", () => {
    expect(tile([["lab", window(1000000)], ["p", atLeast(1000000)], ["q", input(850000)]])).toBe("Context window 850K to ≥ 1M tokens Smallest to largest among its entries ≥ marks a lower bound At Lab: 1M");
    expect(tile([["lab", input(922000)], ["p", atLeast(922000)], ["q", input(1050000)]])).toBe("Context window 922K to 1.05M tokens Smallest to largest among its entries At Lab: 922K");
    expect(tile([["lab", window(1000000)], ["p", atLeast(1000000)]])).toBe("Context window 1M to ≥ 1M tokens Smallest to largest among its entries ≥ marks a lower bound At Lab: 1M");
  });

  it("gives a single value once, and says at how many entries", () => {
    expect(tile([["lab", window(1000000)], ["p", window(1000000)], ["q", window(1000000)]])).toBe("Context window 1M tokens The same at all 3 entries At Lab: 1M");
    expect(hover([["lab", window(1000000)], ["p", window(1000000)], ["q", window(1000000)]])).toBe("1,000,000 tokens, lab/m, the same at every entry that has one.");
    expect(tile([["p", window(1000000)], ["q", window(1000000)]])).toBe("Context window 1M tokens The same at both entries");
    expect(tile([["lab", window(256000)]])).toBe("Context window 256K tokens Its only entry At Lab: 256K");
    expect(tile([["lab", none], ["p", window(1000000)], ["q", window(1000000)]])).toBe("Context window 1M tokens The same at every entry that has one; unknown at 1 of 3 At Lab: unknown");
    expect(tile([["lab", atLeast(915011)], ["p", atLeast(915011)]])).toBe("Context window ≥ 915K tokens The same at both entries ≥ marks a lower bound At Lab: ≥ 915K");
  });

  it("says Unknown, never 0, where no entry has an input window", () => {
    expect(tile([["lab", none], ["p", none], ["q", none]])).toBe("Context window Unknown No source states one at any of its 3 entries At Lab: unknown");
    expect(tile([["p", none]])).toBe("Context window Unknown No source states one");
  });

  it("writes two values in full where they round to the same figure", () => {
    expect(tile([["p", window(921600)], ["q", input(922000)]])).toBe("Context window 921,600 to 922,000 tokens Smallest to largest among its entries");
  });

  it("prints the ends and the count the API publishes, and compares nothing itself", () => {
    const model = modelOf([["lab", window(1000000)], ["p", input(850000)]]);
    const html = (more: Partial<typeof model>): string => text(tiles(modelHtml({ ...model, ...more }, { lab: "Lab" }, { date: new Date("2026-11-16T00:00:00Z"), stale_after_days: 90 }))[0]!);
    expect(html({})).toBe("Context window 850K to 1M tokens Smallest to largest among its entries At Lab: 1M");
    // Whatever the fields say is what the tile says, whatever the entries under it hold.
    expect(html({ input_window_min: { entry_ref: "x/m", tokens: 128000, bound: "limit", basis: "documented", scope: "input" }, input_window_unknown_count: 5 })).toBe("Context window 128K to 1M tokens Smallest to largest among its entries; unknown at 5 of 2 At Lab: 1M");
    expect(html({ input_window_min: null, input_window_max: null })).toBe("Context window Unknown No source states one at any of its 2 entries At Lab: 1M");
    // The lab's line is input_window_reference, not the lab's entry looked up in entries.
    expect(html({ input_window_reference: { entry_ref: "lab/m", tokens: 922000, bound: "limit", basis: "documented", scope: "input" } })).toBe("Context window 850K to 1M tokens Smallest to largest among its entries At Lab: 922K");
    expect(html({ input_window_reference: null })).toBe("Context window 850K to 1M tokens Smallest to largest among its entries At Lab: unknown");
    expect(html({ reference_ref: null })).toBe("Context window 850K to 1M tokens Smallest to largest among its entries");
  });
});

// pi's block on an entry's page and in a row (docs/design/pi-source.md, section h; docs/design/pi-merged.md, sections 6, 7 and 9).
// The page prints the block and /api/v1/meta.pi as they are: every number of pi's it shows is one of theirs, each row
// says the standing of its item and nothing else, and what pi does not state says so.
