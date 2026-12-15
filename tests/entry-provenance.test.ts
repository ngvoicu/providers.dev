// The truth standard on an entry's page (2026-12-11): beside every safe value, the source it comes from, that source's
// date and a trust word (Measured; Stated with evidence; Imported, not checked), and what every other source states of
// it; labels that say what each line under a table is the source of; Pi's section pointing at the Source column; a
// Provenance row per quantity; and a section Used by that names the three tools that read providers.dev
// (pi-cache-keeper, pi-provimux, Provimux), never stock Pi, with the values they receive from /api/v2/readings.
// Read on fixtures, and on the published dataset and the built pages where `npm run data` and `npm run build` have run.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { readBundle } from "../scripts/lib/bundle-files.ts";
import { fromBundle, summariesOf } from "../src/core/bundle.ts";
import { CACHE_AGES_S } from "../src/core/cache.ts";
import type { ProviderSummary, Summary } from "../src/core/entries.ts";
import { entryHref, modelHref, type Today } from "../src/core/format.ts";
import type { JsonObject } from "../src/core/merge.ts";
import { renderPage } from "../src/core/pages.ts";
import { entryHtml } from "../src/core/render/entry.ts";
import type { Reading } from "../src/core/render/used-by.ts";
import { otherPriceSummary, otherSources, shortSourceName, TRUST_OF, TRUST_WORDS } from "../src/core/safe-view.ts";
import type { PriceStatement, SafeValue, SourceValue } from "../src/core/safe.ts";
import type { Meta } from "../src/core/schema.ts";
import type { ReadingJSON } from "../src/core/v2/contract.ts";
import { ROOT } from "./helpers.ts";
import { initPagesFixture, type PagesFixture } from "./pages-fixtures.ts";

const text = (html: string): string => html.replace(/<div class="warn-tip"[\s\S]*?<\/div>/g, "").replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const sectionOf = (html: string, id: string): string => html.split(`<section aria-labelledby="${id}">`)[1]!.split("</section>")[0]!;
const today: Today = { date: new Date("2026-12-11T00:00:00Z"), stale_after_days: 90 };

describe("the words of a value's origin", () => {
  const item = (source: SourceValue["source"], value: number | null, more: Partial<SourceValue> = {}): SourceValue => ({ source, value, withheld: false, at_least: false, below: null, scope: null, date: "2026-12-08", evidence_url: null, client: null, client_label: null, client_kind: null, evaluation_id: null, ...more });
  const safe = (unit: SafeValue["unit"], sources: SourceValue[], at = 0): SafeValue => ({ value: sources[at]?.value ?? null, unit, at_least: false, scope: null, window_tokens: null, source: sources[at]?.source ?? null, date: sources[at]?.date ?? null, agreement: "agree", sources, unknown_reason: null });

  it("has three trust words: Measured; Stated with evidence for providers.dev and the provider's documentation; Imported, not checked for models.dev and pi.dev", () => {
    expect(Object.fromEntries(Object.entries(TRUST_OF).map(([source, trust]) => [source, TRUST_WORDS[trust]]))).toEqual({
      measured: "Measured", "providers.dev": "Stated with evidence", "provider-docs": "Stated with evidence", "models.dev": "Imported, not checked", "pi.dev": "Imported, not checked",
    });
    const docs = [{ name: "Anthropic's documentation", pages: [{ url: "https://docs.anthropic.com/x" }] }] as unknown as NonNullable<Today["docs"]>;
    expect(shortSourceName("provider-docs", "https://docs.anthropic.com/x", { docs })).toBe("Anthropic docs");
    expect(shortSourceName("provider-docs", null, undefined)).toBe("Provider docs");
  });

  it("says of every other source that it agrees, or what it states that the value overrides; Only source where there is none", () => {
    expect(otherSources(safe("seconds", [item("models.dev", 300), item("pi.dev", 300)]), today)).toEqual(["pi.dev agrees"]);
    expect(otherSources(safe("seconds", [item("measured", 1800), item("models.dev", 300)]), today)).toEqual(["overrides models.dev: 5 min"]);
    expect(otherSources(safe("seconds", [item("models.dev", 0)]), today)).toEqual(["Only source"]);
    // providers.dev withholds a value models.dev states: the page's Unknown overrides it.
    expect(otherSources(safe("tokens", [item("providers.dev", null, { withheld: true }), item("models.dev", 128000)]), today)).toEqual(["overrides models.dev: 128,000 tokens"]);
    // A window first and a cap inside it later: the cap is the value; the window before it is named, not overridden.
    expect(otherSources(safe("tokens", [item("measured", 1050000, { scope: "window" }), item("models.dev", 922000, { scope: "input" })], 1), today)).toEqual(["Measured: 1,050,000 tokens"]);
    expect(otherSources(safe("tokens", []), today)).toEqual([]);
  });

  it("attributes only the parts each source disputes, comparing a plain cache write with the default lifetime", () => {
    const own: PriceStatement = {
      source: "providers.dev", date: null, evidence_url: null, withheld: false, input: 1, output: 4, cache_read: 0.1,
      cache_write: null, cache_write_lifetimes: [{ lifetime_s: 300, lifetime_value: null, price: 2 }, { lifetime_s: 3600, lifetime_value: null, price: 3 }], tiers: [],
    };
    const imported: PriceStatement = { ...own, source: "models.dev", input: 2, cache_write: 2, cache_write_lifetimes: [] };
    const pi: PriceStatement = { ...imported, source: "pi.dev", input: 1, output: 6, cache_read: null, cache_write: 3 };
    expect(otherPriceSummary({ source: own.source, sources: [own, imported, pi], differs: ["input", "output", "cache_write", "other"] }, today))
      .toEqual(["Differs from models.dev on Input, Other rates", "Differs from pi.dev on Output, Cache write"]);
    const tiered: PriceStatement = { ...own, source: "models.dev", tiers: [{ input_tokens_above: 200000, input: 1, output: 3, cache_read: 0.2, cache_write: null, cache_write_lifetimes: [] }] };
    expect(otherPriceSummary({ source: own.source, sources: [own, tiered, { ...own, source: "pi.dev" }], differs: ["tiers"] }, today))
      .toEqual(["Differs from models.dev on Tiers by size of request", "pi.dev agrees"]);
  });
});

describe("an entry page's origins, labels and Used by, on a publication", () => {
  let fixture: PagesFixture;
  let entry: { provider: ProviderSummary; summary: Summary; entry: JsonObject };
  let reading: Reading;
  beforeAll(async () => {
    fixture = await initPagesFixture();
    entry = (await (await fixture.api("/api/v1/entries/provider-02/lab/model-4")).json() as { data: typeof entry }).data;
    const readings = (await (await fixture.api("/api/v2/readings/provider-02")).json() as { data: ReadingJSON }).data;
    reading = readings.readings.find((item) => item.model === "lab/model-4")!;
  });
  const render = (more: Partial<Parameters<typeof entryHtml>[0]> = {}): string =>
    entryHtml({ summary: entry.summary, provider: entry.provider, model: entry.entry, today, cache_ages_s: CACHE_AGES_S, ...more });

  it("names the tools that read providers.dev, never stock Pi, and what they receive for the entry from its provider's readings", async () => {
    const html = await (await fixture.page("/entries/provider-02/lab/model-4")).text();
    const used = sectionOf(html, "used-by");
    expect(html).toContain('<h2 id="used-by">Used by</h2>');
    for (const tool of ["pi-cache-keeper", "pi-provimux", "Provimux"]) expect(used).toContain(`<th scope="row">${tool}<div class="hint">`);
    expect(text(used)).toContain("Stock Pi does not read providers.dev. Three tools do, from /api/v2/readings/provider-02 , and only they pass these values on to Pi.");
    expect(used).not.toMatch(/Pi reads providers\.dev|stock Pi reads/i);
    // What each writes or reads: pi-cache-keeper into Pi's models.json; pi-provimux and Provimux from the readings.
    expect(text(used)).toContain("into Pi's models.json");
    for (const field of ["limits", "pricing", "cache.rely_on_s"]) expect(used).toContain(`<code>${field}</code>`);
    // The fixture pairs nothing to Pi's own providers.
    expect(text(used)).toContain("No direct Pi pair. pi-cache-keeper writes nothing for this entry");
    // The values received, each from the reading, with its stamp.
    expect(text(used)).toContain("Every value below comes from /api/v2/readings/provider-02 , as the tools read it, with its published source and date.");
    expect(text(used)).toMatch(/Context window limits\.input_window 500,000 tokens models\.dev · \S+ Imported, not checked/);
    expect(text(used)).toMatch(/Cache lifetime, short cache\.profiles\["5m"\]\.rely_on_s 5 min models\.dev/);
    expect(text(used)).toContain("Name name Model 4");
  });

  it("says when the entry is paired to Pi, and where what the tools receive is not the value the page shows", () => {
    const paired: Reading = {
      ...reading,
      pi: [{ provider: "provider-02", sign_in: "api_key", model: "lab/model-4" }, { provider: "provider-02", sign_in: "login", model: "lab/model-4" }],
      limits: { ...reading.limits, input_window: 1050000 },
      limit_notes: { ...reading.limit_notes, input_window: { source: "listing", date: "2026-11-29", at_least: false, reason: null } },
      cache: { ...reading.cache, regimes: [] },
    };
    const used = text(sectionOf(render({ usedBy: { reading: paired } }), "used-by"));
    expect(used).toContain("Paired to Pi. Pi's provider-02 provider (API key, login), model lab/model-4 .");
    expect(used).toContain("When the model is available in Pi and pi-cache-keeper is enabled with model data, it applies eligible values from /api/v2/readings");
    expect(used).toContain("If a sign-in route reaches several providers, it combines their readings conservatively. The table below shows this entry's own reading.");
    expect(used).not.toContain("writes the values below");
    expect(used).toContain("Context window limits.input_window 1,050,000 tokens Provider's model listing · 2026-11-29 Imported, not checked Not the value above: the page shows 500,000 tokens");
    expect(used).toContain("No request is given this lifetime: no rule of cache.regimes selects it");
    // The one difference the API allows: a limit the page leaves Unknown, filled from the provider's listing, says so.
    const blank = { ...entry.summary, safe: { ...entry.summary.safe, input_window: { ...entry.summary.safe.input_window, value: null, source: null, date: null, sources: [] } } };
    const listed = text(sectionOf(entryHtml({ summary: blank, provider: entry.provider, model: entry.entry, today, cache_ages_s: CACHE_AGES_S, usedBy: { reading: paired } }), "used-by"));
    expect(listed).toContain("Context window limits.input_window 1,050,000 tokens Provider's model listing · 2026-11-29 Imported, not checked The page shows Unknown: no source of a safe value states one. Clients get the provider's own model listing's figure, labelled listing ; a listing is not a source of a safe value");
    // Without the readings (a build without /api/v2): the tools and what they read, no values.
    const bare = text(sectionOf(render(), "used-by"));
    expect(bare).toContain("pi-cache-keeper");
    expect(bare).not.toContain("What they receive for this entry");
  });

  it("uses the matching offer for missing API effort levels and distinguishes an empty list from unknown", () => {
    const mode = { supported: null, min_tokens: null, max_breakpoints: null, targets: null };
    const api = { effort_default: null, effort_updates: null, effort_levels: null, cache: { implicit: mode, explicit: mode } };
    const offer = { ...reading.offers[0]!, id: reading.model, entry: { provider: reading.provider, model: reading.model },
      reasoning: { supported: true, levels: ["low", "max"], budget_min: null, budget_max: null, can_disable: null, dynamic: null, disable_with: null } };
    const effort = (apis: Reading["apis"], offers: Reading["offers"]) =>
      sectionOf(render({ usedBy: { reading: { ...reading, apis, offers } } }), "used-by").split("Effort levels")[1]!.split("</tr>")[0]!;
    const listed = "<code>low</code>, <code>max</code> · Provider's model listing";
    expect(effort({}, [offer])).toContain(listed);
    expect(effort({}, [])).toContain("None stated");
    const mixed = effort({ responses: api, chat: { ...api, effort_levels: [] }, messages: { ...api, effort_levels: ["high"] } }, [offer]);
    expect(mixed).toContain(`<code>responses</code>: ${listed}`);
    expect(mixed).toContain("<code>chat</code>: Reasoning unsupported");
    expect(mixed).toContain("<code>messages</code>: <code>high</code></div>");
  });

  it("specifies the scope of a withheld rate without losing the price for other requests", () => {
    const when = { utc_window: { days: [1, 2], start: 60, end: 240 } };
    const rates: Reading["pricing"]["rates"] = {
      text: [{ when, value: null }, { when: {}, value: { input: 1, output: 2, cache_read: null, cache_write: {} } }],
      other: [], withheld: [{ meter: "text.input", when, reason: "unsupported_condition", fields: ["holiday"] }],
    };
    const used = text(sectionOf(render({ usedBy: { reading: { ...reading, pricing: { ...reading.pricing, rates } } } }), "used-by"));
    expect(used).toContain("2 text rate rules, by time of day");
    expect(used).toContain("Clients receive null for text.input (holiday) — Mon, Tue 01:00–04:00 UTC");
    expect(used).not.toContain("the rates of Price above");
  });

  it("prints no bare Source line under a table: each says what it is the source of", async () => {
    const html = await (await fixture.page("/entries/provider-02/lab/model-4")).text();
    expect(html).not.toMatch(/>Source: /);
    const price = sectionOf(html, "price");
    expect(text(price)).toContain("No evidence recorded for these request controls.");
    expect(text(price)).not.toContain("Source: Unknown");
    expect(text(sectionOf(html, "cache"))).toContain("Cache modes from: models.dev");
    expect(text(sectionOf(html, "cache"))).toContain("No evidence recorded for these retention controls.");
  });

  it("gives Provenance one row per quantity, with its source and date, then the catalog records", async () => {
    const html = await (await fixture.page("/entries/provider-02/lab/model-4")).text();
    const provenance = sectionOf(html, "provenance");
    expect([...provenance.matchAll(/<th scope="row">([^<]+)/g)].map((match) => match[1])).toEqual(["Context window", "Maximum output", "Price", "Cache lifetime, short", "Cache lifetime, long", "Catalog records", "Inherited from", "Corrections", "Evidence"]);
    expect(text(provenance)).toMatch(/Context window 500,000 tokens models\.dev · \S+ Imported, not checked Only source/);
    expect(text(provenance)).toContain("Price Unknown —");
  });

  // An added entry can inherit from an entry the publication does not list, whose address answers 404 (two Devin
  // entries did): Inherited from links that entry's page where it is built, else its model's page, else prints the id.
  it("links Inherited from to a built page only: the inherited entry's, else its model's, else none, on the page and its twin", async () => {
    const path = "/entries/added-login/lab/model-2";
    const from = "provider-00/lab/model-2";
    const { summary } = (await (await fixture.api(`/api/v1${path}`)).json() as { data: typeof entry }).data;
    expect(summary.canonical_id).not.toBeNull();
    const model = modelHref(summary.canonical_id!);
    expect((await fixture.api(`/api/v1${model.slice(0, -1)}`)).ok).toBe(true);
    /** The API with some answers taken away (404), and meta naming `taken` as a page whose address another page has. */
    const without = (gone: string[], taken: string[] = []) => async (asked: string): Promise<Response> => {
      if (gone.includes(asked)) return new Response("{}", { status: 404 });
      const answer = await fixture.api(asked);
      if (asked !== "/api/v1/meta" || taken.length === 0) return answer;
      const body = await answer.json() as { data: Meta };
      body.data.issues.push(...taken.map((target) => ({ level: "warning" as const, code: "page-address-taken" as const, target, message: "Not built." })));
      return Response.json(body);
    };
    const row = async (read?: (asked: string) => Promise<Response>): Promise<{ html: string; markdown: string }> => {
      const page = await renderPage(path, fixture.pageDeps(read));
      expect(page.status).toBe(200);
      const html = sectionOf(page.html, "provenance").split('<th scope="row">Inherited from</th>')[1]!.split("</tr>")[0]!;
      return { html, markdown: page.markdown.split("\n").find((line) => line.startsWith("| Inherited from |"))! };
    };
    const linked = (href: string) => ({
      html: expect.stringContaining(`<a href="${href}"><code>${from}</code></a>`),
      markdown: expect.stringContaining(`[\`${from}\`](https://providers.dev${href})`),
    });
    // Built: the entry's own page.
    expect(await row()).toEqual(linked(entryHref(from)));
    // Not listed, or its page not built (another page has its address): its model's page.
    expect(await row(without([`/api/v1${entryHref(from)}`]))).toEqual(linked(model));
    expect(await row(without([], [entryHref(from)]))).toEqual(linked(model));
    // Neither page built: the id as text, no link.
    for (const read of [without([`/api/v1${entryHref(from)}`, `/api/v1${model.slice(0, -1)}`]), without([], [entryHref(from), model])]) {
      const { html, markdown } = await row(read);
      expect(html).toContain(`<code>${from}</code>`);
      expect(html).not.toContain("<a ");
      expect(markdown).toContain(`\`${from}\``);
      expect(markdown).not.toContain("](");
    }
    // Rendered with no address given, the id is text too: never a link to an entry that may not be built.
    const added = (await (await fixture.api(`/api/v1${path}`)).json() as { data: typeof entry }).data;
    const alone = entryHtml({ summary: added.summary, provider: added.provider, model: added.entry, today, cache_ages_s: CACHE_AGES_S });
    expect(sectionOf(alone, "provenance").split('<th scope="row">Inherited from</th>')[1]!.split("</tr>")[0]).not.toContain("<a ");
  });
});

// The published dataset and the built pages, where they exist: the four entries the standard was written on.
const published = join(ROOT, "data", "published");
const built = (path: string): string => join(ROOT, "dist", path);

describe.skipIf(!existsSync(join(published, "bundle")) || !existsSync(built("entries/openrouter/~google/gemini-neon-latest.html")))("the built entry pages", () => {
  const summaries = new Map(summariesOf(fromBundle(readBundle(published))).map((summary) => [summary.ref, summary]));
  const page = (ref: string): string => readFileSync(built(`entries/${ref}.html`), "utf8");
  const tiles = (html: string): string => text(html.slice(html.indexOf('<div class="tiles'), html.indexOf('<section aria-labelledby="limits">')));
  const cacheRows = (html: string): string => text(html.slice(html.indexOf('<h2 id="cache">'), html.indexOf("<h3>Cache evaluations</h3>")));

  it("reports models.dev price conflicts without assigning the same parts to pi.dev", () => {
    for (const [ref, parts] of [
      ["openrouter/google/gemini-3.8-flash", "Input, Output, Cache read, Other rates"],
      ["vercel/anthropic/claude-fable-5.2", "Other rates"],
    ] as const) {
      const provenance = text(sectionOf(page(ref), "provenance"));
      expect(provenance, ref).toContain(`Differs from models.dev on ${parts} · pi.dev agrees`);
      expect(provenance, ref).not.toContain("Differs from models.dev and pi.dev on");
    }
  });

  it("identifies each withheld meter and condition, including future restrictions on a subscription reference price", () => {
    const mini = text(sectionOf(page("minimax/MiniMax-H3-Image"), "used-by"));
    expect(mini).toContain("Withheld for unsupported conditions. Clients receive null for");
    for (const meter of ["text.input", "image.input", "image.output"]) expect(mini).toContain(`${meter} (megapixels)`);
    expect(mini).not.toContain("the rates of Price above");
    expect(text(sectionOf(page("decisionmodels/s1-vision"), "used-by"))).toContain("Clients receive null for text.input (input_images)");
    const ultra = text(sectionOf(page("google-ai-ultra/gemini-4-neon"), "used-by"));
    expect(ultra).toContain("text.input (batch)");
    expect(ultra).toContain("from 2027-01-12");
  });

  it("names the Pi sign-in routes for a model absent from Pi's catalog without promising a write", () => {
    const used = text(sectionOf(page("openai/gpt-6.3-astra"), "used-by"));
    expect(used).toContain("Pi's openai provider (API key, login), model gpt-6.3-astra");
    expect(used).toContain("When the model is available in Pi");
    expect(used).not.toContain("writes the values below");
  });

  it("openrouter/~google/gemini-neon-latest: 5 min from models.dev, imported, with its date, beside the value; Used by names the three tools, and Pi's openrouter pair", () => {
    const short = summaries.get("openrouter/~google/gemini-neon-latest")!.safe.cache_short;
    expect([short.value, short.source]).toEqual([300, "models.dev"]);
    const html = page("openrouter/~google/gemini-neon-latest");
    expect(tiles(html)).toContain(`Cache lifetime, short 5 min models.dev · ${short.date} · imported`);
    expect(cacheRows(html)).toContain(`5 min models.dev · ${short.date} Imported, not checked`);
    const used = text(sectionOf(html, "used-by"));
    expect(used).toMatch(/^Used by Stock Pi does not read providers\.dev\. Three tools do, from \/api\/v2\/readings\/openrouter /);
    for (const tool of ["pi-cache-keeper", "pi-provimux", "Provimux"]) expect(used).toContain(tool);
    expect(used).toContain("Paired to Pi. Pi's openrouter provider (API key), model ~google/gemini-neon-latest .");
    expect(used).toContain(`Cache lifetime, short cache.profiles["5m"].rely_on_s 5 min models.dev · ${short.date} Imported, not checked`);
    expect(html).not.toContain("last source of each value");
  });

  it("openai-codex/gpt-6.2-sol: 30 min Measured, with the date of the measurement, beside the value", () => {
    const short = summaries.get("openai-codex/gpt-6.2-sol")!.safe.cache_short;
    expect([short.value, short.source]).toEqual([1800, "measured"]);
    const html = page("openai-codex/gpt-6.2-sol");
    expect(tiles(html)).toContain(`Cache lifetime, short 30 min Measured · ${short.date}`);
    expect(cacheRows(html)).toContain(`30 min Measured · ${short.date} Measured`);
  });

  it("anthropic/claude-opus-5-5: the provider's documentation named with its date, and Pi's anthropic pair", () => {
    const safe = summaries.get("anthropic/claude-opus-5-5")!.safe;
    const html = page("anthropic/claude-opus-5-5");
    expect(safe.input_window.source).toBe("provider-docs");
    expect(tiles(html)).toContain(`1,000,000 tokens Anthropic docs · ${safe.input_window.date}`);
    expect(text(sectionOf(html, "limits"))).toContain(`Anthropic docs · ${safe.input_window.date} Stated with evidence`);
    expect(text(sectionOf(html, "used-by"))).toContain("Paired to Pi. Pi's anthropic provider (API key), model claude-opus-5-5 .");
  });

  it("google/gemini-4-live-translate: No cache, from models.dev, beside the value", () => {
    const short = summaries.get("google/gemini-4-live-translate")!.safe.cache_short;
    expect([short.value, short.source]).toEqual([0, "models.dev"]);
    const html = page("google/gemini-4-live-translate");
    expect(tiles(html)).toContain(`Cache lifetime, short No cache models.dev · ${short.date} · imported`);
    expect(cacheRows(html)).toContain(`No cache models.dev · ${short.date} Imported, not checked`);
  });

  it("vercel/anthropic/claude-fable-5.2: the hour on the page as in the readings, and the advisory control that asks for it", () => {
    const html = page("vercel/anthropic/claude-fable-5.2");
    expect(tiles(html)).toContain("Cache lifetime, long 1 h providers.dev · 2026-12-04");
    expect(cacheRows(html)).toContain("1 h providers.dev · 2026-12-04 Stated with evidence Only source");
    const used = text(sectionOf(html, "used-by"));
    expect(used).toContain('Cache lifetime, long cache.profiles["1h"].rely_on_s 1 h providers.dev · 2026-12-04 Stated with evidence');
    expect(used).not.toContain("Not the value above");
    expect(text(sectionOf(html, "cache"))).toContain("Advisory: a request it does not hold for gets the default");
    const price = sectionOf(html, "price");
    expect(price).toContain('1-hour cache-write price ($16), from <a href="#provenance">the sources in Provenance</a>');
    expect(price.split('<th scope="row">Cache write</th>')[1]!.split("</tr>")[0]).toContain('href="#provenance"');
    const evidence = sectionOf(html, "provenance");
    expect(evidence).toContain('href="https://vercel.com/ai-gateway/models/anthropic/claude-fable-5.2"');
    expect(evidence).toContain('href="https://platform.claude.com/docs/en/about-claude/pricing"');
    expect(evidence).toContain("$16 one-hour cache writes");
  });

  it("github-copilot/claude-opus-5.5: no lifetime from pi.dev, on the page as in the readings", () => {
    const html = page("github-copilot/claude-opus-5.5");
    expect(tiles(html)).toContain("Cache lifetime, short Unknown — Cache lifetime, long Unknown —");
    expect(text(sectionOf(html, "used-by"))).toContain("Cache lifetime, short cache.short_profile Unknown — Cache lifetime, long cache.long_profile Unknown —");
    expect(text(sectionOf(html, "pi"))).toContain("Pi's cache lifetimes appear only in the API comparison");
    expect(html).not.toContain("limit, price or cache lifetime");
  });

  it("devin/gpt-6-2-sol: Unknown limits on the page, and Used by names the listing's figures the readings give", () => {
    const used = text(sectionOf(page("devin/gpt-6-2-sol"), "used-by"));
    expect(used).toContain("low , medium , high , xhigh , max · Provider's model listing");
    // The listing's date is the day of the last sync, so any date passes.
    expect(used).toMatch(/Context window limits\.input_window 1,050,000 tokens Provider's model listing · \d{4}-\d{2}-\d{2} Imported, not checked The page shows Unknown/);
    expect(used).toMatch(/Maximum output limits\.max_output 128,000 tokens Provider's model listing · \d{4}-\d{2}-\d{2} Imported, not checked The page shows Unknown/);
  });

  it("prints no bare Source: Unknown under Price on any of them", () => {
    for (const ref of ["openrouter/~google/gemini-neon-latest", "openai-codex/gpt-6.2-sol", "anthropic/claude-opus-5-5", "google/gemini-4-live-translate"]) {
      const html = page(ref);
      expect(text(sectionOf(html, "price")), ref).not.toContain("Source: Unknown");
      expect(html, ref).not.toMatch(/>Source: /);
    }
  });
});
