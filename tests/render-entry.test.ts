import { describe, expect, it } from "vitest";
import { CACHE_AGES_S, toolsText, type EntryCache } from "../src/core/cache.ts";
import { buildIndex } from "../src/core/entries.ts";
import type { Json, JsonObject } from "../src/core/merge.ts";
import { entryHtml } from "../src/core/render/entry.ts";
import { rowHtml } from "../src/core/render/row.ts";
import { resolve } from "../src/core/resolve.ts";
import { NS, UpstreamModel, type ModelExtension } from "../src/core/schema.ts";
import { derivePricing } from "../src/core/policies.ts";
import type { Condition, PricingRuleInput } from "../src/core/policy-contract.ts";
import { priceAt, priceAtPublication } from "../src/core/price-at.ts";
import { htmlToMarkdown } from "../src/core/markdown.ts";
import { lifetimeSafe, summaryOf } from "./helpers.ts";

import { CASES, count } from "./render-fixtures.ts";

describe("documented cache support on an entry page", () => {
  const entry = (cache: Json | undefined) => {
    const model = UpstreamModel.parse({ id: "m", name: "M", capabilities: { cache } });
    const { catalog } = resolve({
      upstream: { p: { id: "p", name: "P", models: { m: model } } }, additions: [], overrides: [], routes: {},
      access: { default: "api", default_basis: "fixture", patterns: [], providers: {} },
    });
    const index = buildIndex(catalog, "fixture", "2026-11-14T00:00:00Z", "2026-11-14T00:00:00Z");
    const summary = index.entries[0]!;
    const html = entryHtml({ summary, provider: index.providers[0]!, model: catalog.p!.models.m!, today: { date: new Date("2026-11-14T00:00:00Z"), stale_after_days: 90 }, cache_ages_s: CACHE_AGES_S });
    return { summary, html, documented: html.split('<h2 id="cache">')[1]!.split("<h3>Retention</h3>")[0]! };
  };

  it("keeps absent modes unknown on both the API summary and detail page", () => {
    for (const cache of [undefined, {}]) {
      const { summary, documented } = entry(cache);
      expect(summary).toMatchObject({ cache: "unknown", cache_mode_support: { implicit: "unknown", explicit: "unknown" } });
      expect(documented).not.toContain("Unsupported");
    }
    const partial = entry({ implicit: true });
    expect(partial.summary.cache_mode_support).toEqual({ implicit: "supported", explicit: "unknown" });
    expect(partial.documented).toContain("Supported");
    expect(partial.documented).not.toContain("Unsupported");
    const unsupported = entry(false);
    expect(unsupported.summary.cache_mode_support).toEqual({ implicit: "unsupported", explicit: "unsupported" });
    expect(count(unsupported.documented, ">Unsupported</span>")).toBe(2);
  });
});
describe("the entry page", () => {
  const evidence = [{ kind: "documented" as const, url: "https://example.com/docs", date: "2026-11-01" }];
  const { catalog } = resolve({
    upstream: {
      lab: {
        id: "lab", name: "Lab",
        models: {
          bare: UpstreamModel.parse({ id: "bare", name: "Bare" }),
          full: UpstreamModel.parse({
            id: "full", name: "Full", type: "chat", canonical_id: "lab/full", release_date: "2026-10-01", description: "The most capable model for every task, with breakthrough performance.",
            limit: { context: 1000000, output: 64000 }, capabilities: { cache: { explicit: { ttl: ["5m", "1h"], min_tokens: 1024 } } },
            cost: { text: { input: { price: 2, cache: { read: 0.2, write: { "5m": 2.5, "1h": 4 } }, overrides: [{ when: { context: { gt: 200000 } }, price: 4 }] }, output: { price: 10 } }, multipliers: [{ when: { utc_hours: { gte: "16:00" } }, factor: 0.5 }] },
          }),
        },
      },
    },
    additions: [{ id: "lab-login", name: "Lab login", access: "subscription", access_basis: "A login", evidence, models: [{ id: "full", inherits: "lab/full", evidence: [{ ...evidence[0]!, kind: "measured" as const }] }] }],
    overrides: [{ provider: "lab", rules: [{ models: ["full"], set: { limit: { output: 128000 } }, reason: "Documented higher", evidence }] }],
    routes: {}, access: { default: "api", default_basis: "fixture", patterns: [], providers: {} }, upstreamDate: "2026-11-13",
  });
  const index = buildIndex(catalog, "fixture", "2026-11-14T00:00:00Z", "2026-11-14T00:00:00Z");
  const page = (ref: string): string => {
    const summary = index.entries.find((entry) => entry.ref === ref)!;
    return entryHtml({ summary, provider: index.providers.find((item) => item.id === summary.provider)!, model: catalog[summary.provider]!.models[summary.model]!, today: { date: new Date("2026-11-14T00:00:00Z"), stale_after_days: 90 }, cache_ages_s: CACHE_AGES_S });
  };
  const pages = { bare: page("lab/bare"), full: page("lab/full"), login: page("lab-login/full") };
  /** The skeleton of a page: its headings, the column heads of its tables, and the labels of its rows. */
  const skeleton = (html: string): string[] =>
    [...html.matchAll(/<h([23])[^>]*>(.*?)<\/h\1>|<th scope="(col|row|colgroup)"[^>]*>(.*?)(?:<div|<\/th>)/gs)].map((match) => (match[1] ? `h${match[1]} ${match[2]}` : `${match[3]} ${match[4]}`).replace(/<[^>]+>/g, "").trim());

  const said = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/ ,/g, ",").trim();

  it("has the same sections, tables and rows whatever is known about the entry", () => {
    const bare = skeleton(pages.bare);
    expect(bare.filter((item) => item.startsWith("h"))).toEqual(["h2 Limits", "h3 Limit evaluations tokens", "h2 Price", "h3 Conditional rates", "h3 Request controls", "h2 Prompt caching", "h3 Cache management", "h3 Cache evaluations", "h3 Cache modes", "h3 Retention", "h2 Used by", "h2 In Pi's catalog", "h2 Provenance", "h2 Data"]);
    // One row per quantity, its safe value: one window, "Context window", and no row of documented or measured figures.
    expect(bare.filter((item) => item.startsWith("row"))).toEqual([
      "row Context window", "row Maximum output",
      "row Input", "row Output", "row Reasoning output", "row Cache read", "row Cache write",
      "row Service tier", "row Cache lifetime, short", "row Cache lifetime, long", "row Direct from Pi", "row Through Provimux", "row Automatic implicit", "row Manual explicit", "row Cache retention",
      "row pi-cache-keeper", "row pi-provimux", "row Provimux",
      "row Context window", "row Maximum output", "row Price", "row Cache lifetime, short", "row Cache lifetime, long",
      "row Catalog records", "row Inherited from", "row Corrections", "row Evidence",
    ]);
    // Five tiles, one per safe value.
    expect([...pages.bare.matchAll(/<div class="tile"><div class="label">([^<]+)</g)].map((match) => match[1])).toEqual(["Context window", "Maximum output", "Price", "Cache lifetime, short", "Cache lifetime, long"]);
    // An entry everything is known about has the same skeleton: no section, table or row more, and none less.
    expect(skeleton(pages.full)).toEqual(bare);
    expect(skeleton(pages.login)).toEqual(bare);
    // Where there is nothing, the row says so.
    expect(count(pages.bare, ">Unknown</span>")).toBeGreaterThan(15);
    // Inherited from, Corrections, Evidence, and the prices of other kinds in the source.
    for (const words of ["Not inherited", "No corrections", "No evidence"]) expect(count(pages.bare, `<span class="muted">${words}</span>`)).toBe(1);
    expect(count(pages.bare, '<p class="muted mt-3">No other prices</p>')).toBe(1);
    // The other prices of the source and the raw record; a lifetime that was measured adds one for its evaluations.
    for (const html of Object.values(pages)) expect(count(html, "<details")).toBe(2);
    expect(pages.bare).toContain("No conditional rates recorded.");
  });

  it("states values and sources, and no sentence that is not about the entry", () => {
    // The raw record at the foot of the page is the API's answer as it is, and is not read here.
    for (const html of Object.values(pages).map((page) => page.replace(/<pre[\s\S]*?<\/pre>/g, ""))) {
      // The source's own description of the model is in the API, not on the page; the notes on method are in the methodology.
      expect(html).not.toContain("most capable model");
      expect(html).not.toContain("Usable context");
      expect(html).not.toContain("Additional pricing conditions may apply");
      expect(html).not.toContain("independently checked.</p>");
      expect(html).not.toContain("has no entry for this access method. Every value");
    }
    expect(pages.full).toContain('Type <span title="The kind of model, as models.dev records it.">chat</span>');
    expect(pages.bare).toContain(">unknown</span> · Release date unknown");
    // The correction and the inheritance are rows of the provenance table.
    expect(pages.full).toContain("<code>limit.output</code> is <strong>128,000</strong>. models.dev says: 64,000.");
    expect(pages.login).toContain('<a href="/entries/lab/full"><code>lab/full</code></a>');
    expect(pages.login).toContain("<code>cost</code>");
    // The off-peak rule of the API entry reaches the subscription entry with its prices.
    expect(pages.login).toContain("<strong>Off-peak hours</strong>");
    expect(pages.login).toContain("API list prices of");
  });

  it("gives each condition one row: the condition, its charges and rates on a line, and what they apply to", () => {
    const table = pages.full.slice(pages.full.indexOf('<table class="facts conditional'), pages.full.indexOf("</table>", pages.full.indexOf('<table class="facts conditional')));
    // Two conditions in the fixture: the context above 200,000 tokens, and the hours from 16:00.
    expect(count(table, "<tbody>")).toBe(2);
    expect(count(table, "<tr")).toBe(3);
    expect(count(table, '<th scope="rowgroup"')).toBe(2);
    expect(count(table, '<td class="applies"')).toBe(2);
    const [context, hours] = table.split("<tbody>").slice(1).map(said);
    expect(context).toBe("Context above 200,000 tokens Input $4 / 1M tokens Whole request");
    // A multiplier: the prices it makes of the base rates, the unit once, then the factor.
    expect(hours).toBe("Off-peak hours From 16:00 UTC Input $1, Output $5, Cache read $0.10, Cache write (5 min) $1.25, Cache write (1 h) $2 / 1M tokens · × 0.5 Whole request");
  });

  // A dated price of two charges, a dated multiplier, then a later rate for one charge and a still later one for the
  // other (the fixture of tests/price-at.test.ts): on 2027-01-02 December's input is replaced and its output is not.
  const dated = (instant: string, more: PricingRuleInput[] = []): string => {
    const unit = { name: "token", quantity: 1000000 };
    const from = (value: string): Condition => ({ kind: "predicate", field: "request.date", op: "gte", value });
    const set = (meter: string, amount: number, when: Condition | null): PricingRuleInput => ({ id: `${meter}:${amount}`, when, meter, operation: "set", amount, currency: "USD", unit, applies_to: "all_usage", source_path: null });
    const record = derivePricing({
      coverage: "partial", billing: "per_use", reference_ref: null, rule_order: "listed", unparsed: [], evidence: [],
      rules: [
        set("text.input", 1, null), set("text.output", 4, null),
        set("text.input", 2, from("2026-12-01")), set("text.output", 8, from("2026-12-01")),
        { id: "text.*x0.5", when: from("2026-12-15"), meter: "text.*", operation: "multiply", amount: 0.5, currency: null, unit: null, applies_to: "all_usage", source_path: null },
        set("text.input", 3, from("2027-01-01")),
        set("text.output", 12, from("2027-02-01")),
        ...more,
      ],
    });
    const at = Date.parse(instant);
    const summary = { ...index.entries.find((entry) => entry.ref === "lab/full")!, pricing: record, price_in: priceAt(record, "input", at), price_out: priceAt(record, "output", at), price_at_publication: priceAtPublication(record, at) };
    return entryHtml({ summary, provider: index.providers.find((item) => item.id === "lab")!, model: catalog.lab!.models.full!, today: { date: new Date(instant), stale_after_days: 90 }, cache_ages_s: CACHE_AGES_S });
  };
  const conditional = (html: string): string => html.slice(html.indexOf('<table class="facts conditional'), html.indexOf("</table>", html.indexOf('<table class="facts conditional')) + 8);
  const rowsOf = (html: string): string[] => htmlToMarkdown(conditional(html), { base: "https://providers.dev/entries/lab/full" }).split("\n").filter((line) => line.startsWith("| From"));

  it("folds dated starts once they hold and keeps the remaining charges and future changes", () => {
    expect(rowsOf(dated("2026-12-02T00:00:00Z"))).toEqual([
      "| From 2026-12-15 Next | Input $0.50, Output $2 / 1M tokens · × 0.5 | Whole request |",
      "| From 2027-01-01 | Input $3 / 1M tokens | Whole request |",
      "| From 2027-02-01 | Output $12 / 1M tokens | Whole request |",
    ]);
    const january = dated("2027-01-02T00:00:00Z");
    expect(rowsOf(january)).toEqual(["| From 2027-02-01 Next | Output $12 / 1M tokens | Whole request |"]);
    expect(said(january)).toContain("$3 input · $4 output per 1M tokens");
    expect(conditional(january)).not.toMatch(/2026-12-|2027-01-|Applies now|Replaced/);
    const february = dated("2027-02-02T00:00:00Z");
    expect(rowsOf(february)).toEqual([]);
    expect(said(february)).toContain("$3 input · $12 output per 1M tokens");
  });

  it("writes an instant with its milliseconds where they are not zero, in \"until\" and in the condition", () => {
    const unit = { name: "token", quantity: 1000000 };
    const late: PricingRuleInput = { id: "late", when: { kind: "predicate", field: "request.date", op: "gte", value: "2027-03-01T08:00:30.750Z" }, meter: "text.input", operation: "set", amount: 5, currency: "USD", unit, applies_to: "all_usage", source_path: null };
    const page = dated("2027-02-02T00:00:00Z", [late]);
    const answer = page.slice(page.indexOf('<div class="price-now">'), page.indexOf("</div>", page.indexOf('<div class="price-now">'))).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    expect(answer).toBe("$3 input · $12 output per 1M tokens · until 2027-03-01 08:00:30.750 UTC");
    expect(rowsOf(page).at(-1)).toBe("| From 2027-03-01 08:00:30.750 UTC Next | Input $5 / 1M tokens | Whole request |");
  });

  it("answers first: the price in effect and whose it is, before the base charges", () => {
    const answer = (html: string): string => html.slice(html.indexOf('<div class="price-answer">'), html.indexOf('<table class="facts pairs', html.indexOf('<div class="price-answer">'))).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    expect(answer(pages.full)).toBe("$2 input · $10 output per 1M tokens");
    expect(answer(pages.login)).toBe("$2 input · $10 output per 1M tokens API list prices of lab/full , as a reference: within the plan's included usage, this subscription is not billed per token.");
    expect(answer(pages.bare)).toBe("Unknown");
    // The answer and the base charges are one card, on every entry.
    for (const html of Object.values(pages)) expect(count(html, '<div class="scroll price-card"><div class="price-answer">')).toBe(1);
  });
});

describe("the price of a model with no price per token for text", () => {
  // The tile, the answer of the Price section and the cell of a list print one rate: the one in effect at publication.
  const prices = (video: JsonObject, instant: string, multipliers: Json = []): string[] => {
    const model = UpstreamModel.parse({ id: "m", name: "M", type: "video", cost: { video: { output: video }, multipliers } });
    const { catalog } = resolve({
      upstream: { p: { id: "p", name: "P", models: { m: model } } }, additions: [], overrides: [], routes: {},
      access: { default: "api", default_basis: "fixture", patterns: [], providers: {} },
    });
    const index = buildIndex(catalog, "fixture", instant, instant);
    const summary = index.entries[0]!;
    const today = { date: new Date(instant), generated_at: instant, stale_after_days: 90 };
    const page = entryHtml({ summary, provider: index.providers[0]!, model: catalog.p!.models.m!, today, cache_ages_s: CACHE_AGES_S });
    return [
      [page, '<div class="label">Price</div>'],
      [page, '<div class="price-now">'],
      [rowHtml(summary, { today }), 'data-label="Price in / out">'],
    ].map(([html, start]) => /\$[\d.]+/.exec(html!.slice(html!.indexOf(start!)))![0]);
  };

  it("is scaled by a discount until a date, and the base rate from that date", () => {
    // volcengine/doubao-seedance-2-6-flash-261215 as models.dev has it: 20% off until 2027-01-15.
    const video = { price: 4.61856, overrides: [{ when: { resolution: { equals: "720p" } }, price: 4.1716 }] };
    const discount = [{ when: { date: { lt: "2027-01-15" } }, factor: 0.8 }];
    expect(prices(video, "2027-01-14T23:59:59Z", discount)).toEqual(Array(3).fill("$3.694848"));
    expect(prices(video, "2027-01-15T00:00:00Z", discount)).toEqual(Array(3).fill("$4.61856"));
  });

  it("is the later price once a dated price has begun", () => {
    const video = { unit: "second", price: 0.24, overrides: [{ when: { date: { gte: "2027-01-01" } }, price: 0.3 }] };
    expect(prices(video, "2026-12-31T23:59:59Z")).toEqual(Array(3).fill("$0.24"));
    expect(prices(video, "2027-01-01T00:00:00Z")).toEqual(Array(3).fill("$0.30"));
  });
});

describe("stale evidence", () => {
  // The threshold is the one the API publishes in /api/v1/meta; the renderer has none of its own.
  const { catalog } = resolve({
    upstream: { lab: { id: "lab", name: "Lab", models: { m: UpstreamModel.parse({ id: "m", name: "M" }) } } },
    additions: [], overrides: [], routes: {}, access: { default: "api", default_basis: "fixture", patterns: [], providers: {} }, upstreamDate: "2026-11-15",
  });
  const index = buildIndex(catalog, "fixture", "2026-11-15T00:00:00Z", "2026-11-15T00:00:00Z");
  const date = new Date("2026-11-15T00:00:00Z");
  const page = (cache: EntryCache, staleAfterDays: number): string => {
    const model = structuredClone(catalog.lab!.models.m!) as JsonObject;
    (model[NS] as unknown as ModelExtension).cache = cache;
    const safe = { ...index.entries[0]!.safe, ...lifetimeSafe(cache.lifetime, cache.evaluations) };
    return entryHtml({ summary: { ...index.entries[0]!, safe, cache_lifetime: cache.lifetime, evaluation_count: cache.evaluations.length }, provider: index.providers[0]!, model, today: { date, stale_after_days: staleAfterDays }, cache_ages_s: CACHE_AGES_S });
  };

  it("marks a providers.dev date by the threshold it is given, and says that number in the hover text", () => {
    // The evaluation of the flash case is from 2026-11-04: 11 days before 2026-11-15.
    const fresh = page(CASES.flash, 90);
    expect(fresh).not.toContain("· stale");
    const stale = page(CASES.flash, 10);
    // The lifetime the client held, the date in its retention's band, its evaluation, and the measured line of the warning.
    expect(stale).toContain('title="The newest evaluation, more than 10 days ago.">2026-11-04 · stale</span>');
    expect(stale).toContain('<span class="rests-source">Measured</span> · Requests sent through direct · <span class="stale" title="More than 10 days ago.">2026-11-04 · stale</span>');
    expect(stale).toContain('title="Evaluated more than 10 days ago."');
    expect(stale).toContain('<span class="warn-date stale" title="More than 10 days ago.">2026-11-04 · stale</span>');
    expect(stale).not.toMatch(/90 days/);
    // Exactly the threshold is not more than it.
    expect(page(CASES.flash, 11)).not.toContain("· stale");
    // A models.dev date is never stale: at the head of the page, and in the warning.
    const old = page(CASES.flash, 1);
    expect(old).toContain('<span class="muted date" title="Last changed in models.dev on this date.">2026-11-15</span>');
    expect(old).toContain('<span class="warn-src">models.dev</span><span class="warn-val">5 min</span><span class="warn-date">2026-11-15</span>');
  });

  it("marks the newest evidence of a row by the threshold it is given", () => {
    const row = (staleAfterDays: number): string => rowHtml(summaryOf({ origin: "modified", verified: "2026-11-04" }), { today: { date, stale_after_days: staleAfterDays } });
    expect(row(90)).not.toContain("· stale");
    expect(row(7)).toContain("2026-11-04 · stale");
    expect(row(7)).toContain("more than 7 days ago.");
  });
});

describe("the tools of an evaluation", () => {
  const none = { probe: null, client: null, pi: null, pi_extension: null, pi_provimux: null, provimux: null, cliproxyapi: null, transport: null, cache_warming: null };
  it("names them with their versions, from tools alone, and says so where none is recorded", () => {
    expect(toolsText({ ...none, pi: "1.6.0", pi_extension: "pi-provimux", pi_provimux: "105.0.7", provimux: "8.1.7-pmx.3", transport: "sse", cache_warming: "off" }))
      .toBe("Pi 1.6.0 with pi-provimux 105.0.7 over SSE, cache warming off, through Provimux 8.1.7-pmx.3");
    expect(toolsText({ ...none, pi_extension: "pi-cliproxyapi-provider", cliproxyapi: "8.0.53" }))
      .toBe("Pi with pi-cliproxyapi-provider, through CLIProxyAPI 8.0.53; versions of Pi and its extension not recorded");
    expect(toolsText({ ...none, client: "0.171.0" })).toBe("Version 0.171.0");
    expect(toolsText({ ...none, probe: "0.3.4" })).toBe("groundtruth's probe 0.3.4");
    expect(toolsText(none)).toBe("Versions not recorded");
  });
});

describe("the age columns of results by age", () => {
  // The columns are the ages the API publishes in /api/v1/meta (`cache_ages_s`); the renderer has none of its own.
  const { catalog } = resolve({
    upstream: { lab: { id: "lab", name: "Lab", models: { m: UpstreamModel.parse({ id: "m", name: "M" }) } } },
    additions: [], overrides: [], routes: {}, access: { default: "api", default_basis: "fixture", patterns: [], providers: {} }, upstreamDate: "2026-11-15",
  });
  const index = buildIndex(catalog, "fixture", "2026-11-15T00:00:00Z", "2026-11-15T00:00:00Z");
  const page = (cache: EntryCache, ages: readonly number[]): string => {
    const model = structuredClone(catalog.lab!.models.m!) as JsonObject;
    (model[NS] as unknown as ModelExtension).cache = cache;
    const safe = { ...index.entries[0]!.safe, ...lifetimeSafe(cache.lifetime, cache.evaluations) };
    return entryHtml({ summary: { ...index.entries[0]!, safe, cache_lifetime: cache.lifetime, evaluation_count: cache.evaluations.length }, provider: index.providers[0]!, model, today: { date: new Date("2026-11-15T00:00:00Z"), stale_after_days: 90 }, cache_ages_s: ages });
  };
  const heads = (html: string): string[] => [...html.matchAll(/<th scope="col" class="age"[^>]*>([^<]+)<\/th>/g)].map((match) => match[1]!);
  const text = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

  it("draws the columns of the ages it is given, and the spans that go with them", () => {
    // A publication whose ages are 10 minutes and 1 h 5: the control and those two columns, nothing else.
    const html = page(CASES.opusPair, [600, 3900]);
    expect(heads(html)).toEqual(["At once", "10 min", "1 h 5"]);
    expect(html).toContain('<th scope="colgroup" colspan="3" class="span">');
    expect(html).toContain('<td class="profile-facts" colspan="4">');
    // Three cells on each measured lifetime's row and on each of its evaluations: the proxy's item with two, the direct one with one.
    expect(html.match(/<td class="heat( unchecked)?"/g)).toHaveLength(3 * 5);
    // A column the ages now have shows its result: 1 h 5, 0 of 6, where the published ladder has no column for it.
    expect(html).toContain('<td class="heat" data-label="1 h 5"><span class="none" title="After 1 h 5 min: 0 of 6 re-sends served from the cache (0%)">0<small>0/6</small></span></td>');
    // With the published ladder, the same entry has its 19 columns.
    expect(heads(page(CASES.opus, CACHE_AGES_S))).toHaveLength(1 + CACHE_AGES_S.length);
  });

  it("says what the ages and the cells are: to a screen reader over the ages, in sight in their hover texts and the legend", () => {
    const html = page(CASES.opus, [600, 3900]);
    // The heading over the ages is read out and not shown.
    expect(html).toContain('<th scope="colgroup" colspan="3" class="span"><span class="sr-only">Time since the prompt was cached · served from the cache, in percent, with hits/checks</span></th>');
    // Each age says what it is in its hover text.
    expect(html).toContain('<th scope="col" class="age" title="At once: the prompt sent again immediately. It shows that the prompt was cached at all.">At once</th>');
    expect(html).toContain('<th scope="col" class="age" title="The prompt sent again 10 min after it was cached.">10 min</th>');
    expect(html).toContain('<th scope="col" class="age" title="The prompt sent again 1 h 5 min after it was cached.">1 h 5</th>');
    // The legend: a sample cell and what a cell and its column are, then the colours.
    expect(html).toContain('<span class="legend-head"><span class="heat-key most" aria-hidden="true">67<small>2/3</small></span>');
    expect(text(html)).toContain("67 2/3 Checks served from the cache, in percent and as hits/checks, by time since the prompt was cached 100 All 67 Half or more 33 Fewer 0 None · Not checked at that age Methodology");
  });

  it("still shows a result at an age that has no column, in words beside its lifetime and its evaluation", () => {
    const html = page(CASES.opusPair, [600, 3900]);
    // 30 minutes has no column here: the lifetime (5 of 6) and each evaluation (2 of 3, 3 of 3) say it in words, under the lifetime's row.
    expect(heads(html)).not.toContain("30 min");
    expect(text(html)).toContain("First miss 30 min · 13 of 20 checks hit 2 evaluations · raw results 100 2/2 100 6/6 0 0/6 Tested from 10 min · Also checked: 30 min 83% (5/6) cpa-8.0.53/K1-beta");
    expect(text(html)).toContain("cpa-8.0.53/K1-beta 2026-11-04 Lab API key · Versions not recorded · Prompt size not established · format=messages, ttl=1h, beta=extended-cache-ttl-2025-04-11 · Also checked: 30 min 67% (2/3) Raw result");
    expect(text(html)).toContain("Also checked: 30 min 100% (3/3) Raw result");
    // 1 h 5 has a column, so it is no longer in words.
    expect(text(html)).not.toContain("Also checked: 1 h 5");
  });
});

describe("the deleted cache fields", () => {
  // `cache_ttl_s`, `cache_ttl_by_mode_s`, `cache_results`, `providers_dev.cache.results` and `documented.modes.<mode>.ttl`
  // were folded into the lifetime record and deleted. The documented texts stay in `capabilities.cache`, as imported.
  const { catalog } = resolve({
    upstream: { lab: { id: "lab", name: "Lab", models: { m: UpstreamModel.parse({ id: "m", name: "M", capabilities: { cache: { explicit: { ttl: ["5m", "1h"] } } } }) } } },
    additions: [], overrides: [], routes: {}, access: { default: "api", default_basis: "fixture", patterns: [], providers: {} }, upstreamDate: "2026-11-15",
  });
  const index = buildIndex(catalog, "fixture", "2026-11-15T00:00:00Z", "2026-11-15T00:00:00Z");
  const model = catalog.lab!.models.m!;
  const cache = (model[NS] as unknown as ModelExtension).cache;

  it("are in neither the summary nor the entry", () => {
    for (const key of ["cache_ttl_s", "cache_ttl_by_mode_s", "cache_results"]) expect(index.entries[0]).not.toHaveProperty(key);
    expect(Object.keys(cache)).toEqual(["documented", "retention", "lifetime", "evaluations", "findings"]);
    expect(Object.keys(cache.documented.modes.explicit)).toEqual(["support", "min_tokens", "max_breakpoints", "targets"]);
  });

  it("are read from the lifetime record, and from capabilities.cache as imported", () => {
    expect(cache.lifetime.lifetimes.map((item) => [item.retention_profile, item.mode, item.documented_as, item.lifetime_s])).toEqual([["short", "explicit", "5m", 300], ["long", "explicit", "1h", 3600]]);
    expect(model.capabilities).toEqual({ cache: { explicit: { ttl: ["5m", "1h"] } } });
    expect(rowHtml(index.entries[0]!, { today: { date: new Date("2026-11-15T00:00:00Z"), stale_after_days: 90 } })).toContain("1 h");
  });
});

// The context window: the page's one window, the safe input window (docs/design/sources-side-by-side.md, section 8). The
// row and the tile are labelled "Context window" and show `safe.input_window.value`; the note under it is
// `window_tokens`, exactly where it is not null. Nothing else of the entry is read for it.
