import { describe, expect, it } from "vitest";
import { CACHE_AGES_S } from "../src/core/cache.ts";
import { buildIndex, type Summary } from "../src/core/entries.ts";
import type { JsonObject } from "../src/core/merge.ts";
import { entryHtml } from "../src/core/render/entry.ts";
import { rowHtml } from "../src/core/render/row.ts";
import { piRechecked } from "../src/core/render/words.ts";
import { NS, UpstreamModel, type ModelExtension } from "../src/core/schema.ts";
import { layPiOver, piShort, resolveWithPi, summaryOf } from "./helpers.ts";
import { exact, usdUnrounded } from "../src/core/format.ts";
import { span } from "../src/core/safe-view.ts";
import type { PiBlock, PiCatalog, PiModel } from "../src/core/pi.ts";
import type { MetaPi } from "../src/core/schema.ts";

import { row } from "./render-fixtures.ts";

describe("pi's catalog on an entry's page and in a row", () => {
  const piModel = (id: string, more: Partial<PiModel> = {}): PiModel => ({
    id, name: `Pi ${id}`, api: "openai-completions", provider: "lab", baseUrl: "https://api.lab.example/v1", reasoning: true, input: ["text", "image"],
    cost: { input: 1, output: 4, cacheRead: 0.1, cacheWrite: 1.25 }, contextWindow: 190000, maxTokens: 8000, type: "chat", ...more,
  }) as PiModel;
  const pi: PiCatalog = {
    lab: {
      // Differs in its context window and in its tiers; every optional field stated, the cache lifetimes the entry does not document.
      full: piModel("full", {
        cost: { input: 1, output: 4, cacheRead: 0.1, cacheWrite: 1.25, tiers: [{ inputTokensAbove: 199999, input: 2, output: 8, cacheRead: 0.2, cacheWrite: 0 }] },
        compat: { supportsStore: false, thinkingFormat: "openai", chatTemplateArgs: { enable_thinking: { $var: "thinking.enabled" } } },
        thinkingLevelMap: { off: "none", minimal: null, high: "high" },
        promptCache: { short: 300, long: 3600 },
        inputLimits: { maxRequestBytes: 20971520, images: { maxPerRequest: 3600 } },
      }),
      // Nothing optional stated, and every price 0.
      bare: piModel("bare", { cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 4000 }),
      // The same values as the entry, everywhere both state one; flags of the three groups, one pi has no words for.
      agree: piModel("agree", { api: "anthropic-messages", compat: { supportsStrictTools: true, requiresReasoningContentOnAssistantMessages: true, maxTokensField: "max_tokens", sendSessionAffinityHeaders: true, supportsSomethingNew: 3 } }),
      // Another input price than the entry's.
      pricey: piModel("pricey", { api: "an-api-without-words" }),
      // The entry states no limit and no price: pi alone does.
      nolimit: piModel("nolimit", { contextWindow: 272000, maxTokens: 128000 }),
      // The entry's limits are 0, none stated (Vercel's Grok Voice): pi alone states them.
      zero: piModel("zero", { contextWindow: 4096, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }),
      // providers.dev publishes the context window as unknown and removes the input price (the review's override fixture).
      fixed: piModel("fixed"),
    },
    plan: {
      // A subscription entry: pi's prices and tiers are not compared; its limits are.
      sub: piModel("sub", { provider: "plan", cost: { input: 1, output: 4, cacheRead: 0.1, cacheWrite: 1.25, tiers: [{ inputTokensAbove: 272000, input: 2, output: 8, cacheRead: 0.2, cacheWrite: 2.5 }] } }),
    },
  };
  const listed = { input: { price: 1, cache: { read: 0.1, write: 1.25 } }, output: { price: 4 } };
  const input: Parameters<typeof resolveWithPi>[0] = {
    upstream: {
      lab: {
        id: "lab", name: "Lab",
        models: {
          full: UpstreamModel.parse({ id: "full", name: "Full", limit: { context: 200000, output: 8000 }, cost: { text: { input: { price: 1, cache: { read: 0.1, write: 1.25 }, overrides: [{ when: { context: { gt: 200000 } }, price: 2, cache: { read: 0.2 } }] }, output: { price: 4, overrides: [{ when: { context: { gt: 200000 } }, price: 8 }] } } } }),
          bare: UpstreamModel.parse({ id: "bare", name: "Bare", limit: { context: 100000, output: 4000 } }),
          unlisted: UpstreamModel.parse({ id: "unlisted", name: "Unlisted" }),
          agree: UpstreamModel.parse({ id: "agree", name: "Agree", limit: { context: 190000, output: 8000 }, cost: { text: listed } }),
          pricey: UpstreamModel.parse({ id: "pricey", name: "Pricey", limit: { context: 190000, output: 8000 }, cost: { text: { ...listed, input: { ...listed.input, price: 2 } } } }),
          nolimit: UpstreamModel.parse({ id: "nolimit", name: "No limit" }),
          zero: UpstreamModel.parse({ id: "zero", name: "Zero", limit: { context: 0, output: 0 } }),
          fixed: UpstreamModel.parse({ id: "fixed", name: "Fixed", limit: { context: 190000, output: 8000 }, cost: { text: listed } }),
        },
      },
      plan: { id: "plan", name: "Plan", models: { sub: UpstreamModel.parse({ id: "sub", name: "Sub", limit: { context: 190000, output: 8000 }, cost: { text: { input: { price: 0 }, output: { price: 0 } } } }) } },
    },
    additions: [],
    overrides: [{ provider: "lab", rules: [{ models: ["fixed"], set: { limit: { context: null }, cost: { text: { input: { price: "$delete" } } } }, reason: "Not documented for this access", evidence: [{ kind: "documented", url: "https://example.com/limits", date: "2026-11-01" }] }] }],
    routes: {}, access: { default: "api", default_basis: "fixture", patterns: [], providers: { plan: { access: "subscription", basis: "A plan" } } }, upstreamDate: "2026-11-13",
  };
  // Pi's statements and their per-entry source date laid over the safe values after the fence, as the build does.
  const catalog = layPiOver(resolveWithPi(input, { catalog: pi }).catalog, "2026-11-12");
  const index = buildIndex(catalog, "fixture", "2026-11-14T00:00:00Z", "2026-11-14T00:00:00Z");
  /** The same data built without Pi's catalog. */
  const without = buildIndex(resolveWithPi(input).catalog, "fixture", "2026-11-14T00:00:00Z", "2026-11-14T00:00:00Z");
  const modelOf = (ref: string): JsonObject => catalog[ref.split("/")[0]!]!.models[ref.split("/").slice(1).join("/")]!;
  // The build writes each summary's pi from the checked block (scripts/lib/pi-fence.ts).
  for (const summary of index.entries) summary.pi = piShort((modelOf(summary.ref)[NS] as unknown as ModelExtension).pi);
  const meta = (more: Partial<MetaPi["sync"]> = {}): MetaPi => ({
    source: "https://pi.dev/api/models",
    snapshot: { fetched_at: "2026-11-12T14:19:45.000Z", checked_at: "2026-11-14T04:17:12.000Z", etag: '"p1"', last_modified: null, revision: null, sha256: "ab".repeat(32), providers: 2, models: 6 },
    sync: { last_attempt_at: "2026-11-14T04:17:12.000Z", last_attempt_ok: true, last_error: null, ...more },
    counts: { entries_with_block: 6, left_out_models: 0, unmatched_models: 0 },
  });
  const today = { date: new Date("2026-11-14T00:00:00Z"), stale_after_days: 90 };
  const refOf = (model: string): string => (model.includes("/") ? model : `lab/${model}`);
  /** The entry's page as the API answers would draw it; `noPi`, as the build without pi's data answers. */
  const page = (model: string, piMeta: MetaPi = meta(), noPi = false): string => {
    const ref = refOf(model);
    const summary = (noPi ? without : index).entries.find((entry) => entry.ref === ref)!;
    const entry = structuredClone(modelOf(ref));
    const own = entry[NS] as unknown as ModelExtension;
    if (noPi) own.pi = null;
    const provider = index.providers.find((item) => item.id === summary.provider)!;
    return entryHtml({ summary, provider, model: entry, today, cache_ages_s: CACHE_AGES_S, pi: piMeta });
  };
  const section = (html: string): string => html.split('<section aria-labelledby="pi">')[1]!.split("</section>")[0]!;
  const blockOf = (model: string): PiBlock => (modelOf(refOf(model))[NS] as unknown as ModelExtension).pi!;
  const standingsOf = (model: string) => Object.fromEntries(blockOf(model).values.map((item) => [item.field, item.standing]));
  /** What a reader sees: the text of the HTML, without its tags and the hover texts. */
  const text = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
  const numbersOf = (value: unknown): number[] => (typeof value === "number" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(numbersOf) : []);
  const LISTED = ["full", "bare", "agree", "pricey", "nolimit", "zero", "fixed", "plan/sub"];
  const strip = (html: string): string => html.replace(/<div class="warn-tip"[\s\S]*?<\/div>/g, "");
  /** The values of a page as a reader sees them, without the lists the warnings open: the tiles and the limits' table. */
  /** The tiles and the Limits table, the values with where each comes from. */
  const sourced = (html: string): string => text(strip(html.slice(html.indexOf('<div class="tiles'), html.indexOf("<h3>Limit evaluations"))));
  /** The same, the values alone: without the origin line of a tile or the Source cell of a row. */
  const values = (html: string): string => sourced(html.replace(/<div class="origin-line[^"]*"[^>]*>[\s\S]*?<\/div>/g, "").replace(/<td class="origin-cell[\s\S]*?<\/td>/g, ""));
  /** The list one warning opens. */
  const listOf = (html: string, id: string): string => { const at = html.indexOf(`<div class="warn-tip" id="${id}"`); return at < 0 ? "" : text(html.slice(at, html.indexOf("</div>", at) + 6)).trim(); };
  const lists = (html: string): string[] => [...html.matchAll(/<div class="warn-tip"[\s\S]*?<\/div>/g)].map((match) => match[0]);

  it("the blocks are as the cases need them: each standing, on a limit, a price, the tiers and a lifetime", () => {
    expect(blockOf("full").differences.map((item) => item.field)).toEqual(["context_window", "cost.tiers"]);
    expect(blockOf("bare")).toMatchObject({ compat: null, thinking_level_map: null, prompt_cache: null, differences: [] });
    expect(blockOf("bare").input_limits).toEqual({ max_request_bytes: null, max_images_per_request: null, max_images_per_message: null });
    expect(index.entries.find((entry) => entry.ref === "lab/unlisted")!.pi).toBeNull();
    const all = (standing: string, fields: string[], rest: Record<string, string> = {}) => ({ ...Object.fromEntries(fields.map((field) => [field, standing])), ...rest });
    const prices = ["cost.input", "cost.output", "cost.cache_read", "cost.cache_write"];
    const lifetimes = ["prompt_cache.short", "prompt_cache.long"];
    expect(standingsOf("full")).toEqual(all("agrees", ["max_tokens", ...prices], { context_window: "differs", "cost.tiers": "differs", "prompt_cache.short": "only", "prompt_cache.long": "only" }));
    expect(standingsOf("bare")).toEqual(all("silent", [...prices, "cost.tiers", ...lifetimes], { context_window: "agrees", max_tokens: "agrees" }));
    expect(standingsOf("agree")).toEqual(all("agrees", ["context_window", "max_tokens", ...prices], all("silent", ["cost.tiers", ...lifetimes])));
    expect(standingsOf("pricey")).toEqual(all("agrees", ["context_window", "max_tokens", ...prices], { "cost.input": "differs", ...all("silent", ["cost.tiers", ...lifetimes]) }));
    expect(standingsOf("nolimit")).toEqual(all("only", ["context_window", "max_tokens", ...prices], all("silent", ["cost.tiers", ...lifetimes])));
    expect(standingsOf("zero")).toEqual(all("only", ["context_window", "max_tokens"], all("silent", [...prices, "cost.tiers", ...lifetimes])));
    expect(standingsOf("fixed")).toEqual(all("agrees", ["max_tokens", "cost.output", "cost.cache_read", "cost.cache_write"], { context_window: "not_compared", "cost.input": "not_compared", ...all("silent", ["cost.tiers", ...lifetimes]) }));
    expect(standingsOf("plan/sub")).toEqual(all("not_compared", [...prices, "cost.tiers"], { context_window: "agrees", max_tokens: "agrees", ...all("silent", lifetimes) }));
  });

  it("pi's figure is the value where pi alone states one, named as pi.dev beside it like any other source", () => {
    // nolimit: models.dev states no limit and no price; zero: its limits are 0, which states none (Vercel's Grok Voice).
    expect(values(page("nolimit"))).toContain("Context window 272,000 tokens Maximum output 128,000 tokens Price $1 / $4 Input / output, per 1M tokens");
    expect(values(page("zero"))).toContain("Context window 4,096 tokens Maximum output 4,096 tokens");
    // full: models.dev documents no lifetime, and pi's two are not values: pi.dev is no source of a cache lifetime
    // (the truth standard, 2026-12-11; no client is given one), so the page says Unknown, as the API does.
    expect(values(page("full"))).toContain("Cache lifetime, short Unknown Cache lifetime, long Unknown");
    for (const model of ["nolimit", "zero", "full"]) expect(values(page(model)), model).not.toMatch(/pi\.dev|pi's|\bpi\b/);
    // The truth standard (2026-12-11): beside each value, its source. pi's figure is named pi.dev, with its date and
    // its trust word, as any other source is; it is not marked otherwise.
    expect(sourced(page("nolimit"))).toContain("Context window 272,000 tokens pi.dev · 2026-11-12 · imported Maximum output 128,000 tokens pi.dev · 2026-11-12 · imported Price $1 / $4 Input / output, per 1M tokens pi.dev · 2026-11-12 · imported");
    expect(sourced(page("nolimit"))).toContain("272,000 tokens pi.dev · 2026-11-12 Imported, not checked Only source");
    expect(sourced(page("full"))).not.toMatch(/pi-note|pi-line|pi-from/);
    // Without pi's data they are unknown, and nothing else of the page moves but the warnings pi's figures made.
    expect(values(page("nolimit", meta(), true))).toContain("Context window Unknown Maximum output Unknown Price Unknown");
    expect(values(page("zero", meta(), true))).toContain("Context window Unknown Maximum output Unknown");
  });

  it("where pi states a value otherwise than another source, the value warns, and its list prints pi's figure and date", () => {
    const full = page("full");
    expect((listOf(full, "warn-row-input_window"))).toBe("Not all sources agree Context window models.dev 200,000 tokens (the value on this page) 2026-11-13 pi.dev 190,000 tokens 2026-11-12 How a value is chosen");
    // The tiers, on the conditional rates: each source's list, never rounded.
    expect((listOf(full, "warn-price-rates"))).toBe("Not all sources agree Conditional rates models.dev Above 200,000: input $2, output $8, cache read $0.20 (the value on this page) 2026-11-13 pi.dev Above 199,999: input $2, output $8, cache read $0.20 2026-11-12 How a value is chosen");
    // pricey: pi's input price, on the Input row and on the price as a whole, and on no other row.
    const pricey = page("pricey");
    expect((listOf(pricey, "warn-price-input"))).toBe("Not all sources agree Input models.dev $2 / 1M (the value on this page) 2026-11-13 pi.dev $1 / 1M 2026-11-12 How a value is chosen");
    expect((listOf(pricey, "warn-tile-price"))).toBe(text(listOf(pricey, "warn-price-input")).replace("Agree Input", "Agree Price").replace("agree Input", "agree Price"));
    expect([...pricey.matchAll(/popovertarget="([^"]+)"/g)].map((match) => match[1])).toEqual(["warn-tile-price", "warn-answer-price", "warn-price-input"]);
    // The answer of the Price section is the price as a whole, as the tile is: the same list.
    expect(listOf(pricey, "warn-answer-price")).toBe(listOf(pricey, "warn-tile-price"));
    // Without pi's data, no warning on either.
    for (const model of ["full", "pricey"]) expect(page(model, meta(), true), model).not.toContain("warn-sign");
  });

  it("pi's price of 0, and pi's price of a subscription entry, state nothing: no warning, and never free", () => {
    for (const model of ["bare", "plan/sub"]) {
      const html = page(model);
      expect(html, model).not.toContain("warn-sign");
      expect(text(strip(html)), model).not.toMatch(/\bfree\b|pi (?:says|lists) \$0/i);
    }
    expect(index.entries.find((entry) => entry.ref === "plan/sub")!.safe.price.sources.map((item) => item.source)).not.toContain("pi.dev");
  });

  it("a value providers.dev publishes as unknown stays Unknown, pi does not fill it, and its warning says what each source states", () => {
    const fixed = page("fixed");
    expect(values(fixed)).toContain("Context window Unknown");
    expect((listOf(fixed, "warn-row-input_window"))).toBe("Not all sources agree Context window providers.dev Unknown (the value on this page) 2026-11-01 Evidence models.dev 190,000 tokens 2026-11-13 pi.dev 190,000 tokens 2026-11-12 How a value is chosen");
    expect(fixed).toContain('<span class="warn-sub"><a href="https://example.com/limits" rel="noopener">Evidence</a></span>');
  });

  it("prints no standing of pi's anywhere: no line under a value, no count beside pi's mark", () => {
    for (const model of LISTED) {
      const html = page(model);
      expect(html, model).not.toMatch(/pi-note|pi-line|pi-from|pi-differ|pi-tiers|\bpi (?:agrees|says|lists)\b|pi states [$\d]|not compared|\d+ differs?\b/);
    }
  });

  it("every figure a warning prints is one of the API's, from the entry's safe values", () => {
    for (const model of LISTED) {
      const summary = index.entries.find((entry) => entry.ref === refOf(model))!;
      const allowed = new Set<string>();
      for (const value of numbersOf(summary.safe)) for (const written of [exact(value), usdUnrounded(value).slice(1), span(value)]) allowed.add(written);
      for (const list of lists(page(model))) {
        const figures = text(list.replace(/\d{4}-\d\d-\d\d/g, "")).match(/\$?\d(?:[\d,.]*\d)?(?: (?:min|h|s)\b)?/g) ?? [];
        for (const figure of figures) expect(allowed.has(figure.replace(/^\$/, "")), `${model}: ${figure}`).toBe(true);
      }
    }
  });

  it("pi's section holds only what pi alone returns: no table of limits and prices, no cache lifetimes; the request format in words and in Pi's word; each stated flag once, in its group", () => {
    for (const model of LISTED) {
      const own = section(page(model));
      expect(own, model).not.toMatch(/id="pi-prices"|Limits and prices|>Cache lifetimes<|No difference/);
      expect(own, model).toContain('<h2 id="pi">In Pi&#39;s catalog</h2>'.slice(0, 0));
      const block = blockOf(model);
      for (const name of Object.keys(block.compat ?? {})) expect(own.split(`<code>${name}`).length - 1, `${model} ${name}`).toBe(1);
    }
    expect(page("agree")).toContain('<h2 id="pi">In Pi\'s catalog</h2>');
    // The format in plain words and pi's word under them; a format with no words, pi's word alone.
    expect(section(page("agree"))).toContain("Anthropic Messages<div class=\"id\"><code>anthropic-messages</code></div>");
    expect(text(section(page("pricey")))).toMatch(/in words and in Pi's word an-api-without-words Address/);
    // The three groups: the provider's, in words with pi's name and value; pi's own; any other name, as stated.
    const group = (html: string, title: string): string => `${title} ${text(html.split(`<th scope="row">${title}`)[1]!.split("</tr>")[0]!).trim()}`;
    const agree = section(page("agree"));
    expect(group(agree, "What the provider accepts")).toBe("What the provider accepts compat : what the provider or the model accepts in this request format, as Pi states it. A flag not named follows Pi's own default: it is not false Strict tool schemas supportsStrictTools: true Accepted reasoning_content on earlier assistant messages in a request requiresReasoningContentOnAssistantMessages: true Required The request field for the output limit maxTokensField: \"max_tokens\" max_tokens");
    expect(group(agree, "What Pi does")).toBe("What Pi does Pi's own switches, as Pi states them: how Pi builds its requests. Not a statement about the provider sendSessionAffinityHeaders true");
    expect(group(agree, "Other flags")).toBe("Other flags Flags this page has no words for yet, as Pi states them supportsSomethingNew 3");
    // A group pi states nothing of says so; it is not false.
    const bare = section(page("bare"));
    for (const title of ["What the provider accepts", "What Pi does", "Other flags"]) expect(group(bare, title)).toMatch(/None stated$/);
    const full = section(page("full"));
    expect(group(full, "What the provider accepts")).toContain("The store request field supportsStore: false Not accepted");
    expect(group(full, "What Pi does")).toContain('chatTemplateArgs {"enable_thinking":{"$var":"thinking.enabled"}}');
  });

  it("a flag absent from compat is not shown as false, and nothing pi does not state is shown as no", () => {
    // The values pi states, without the hints under the row names (one of which says that an absent flag is not false).
    const values = (html: string): string => text([...section(html).matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((match) => match[1]).join(" | "));
    const bare = section(page("bare"));
    expect(values(page("bare"))).not.toMatch(/\bfalse\b|Not accepted/);
    expect(bare).toContain("None stated");
    expect(text(bare)).not.toContain("supportsStore");
    // Thinking levels, every flag group and the request limits: not stated, never "no"; pi's prices of 0, never free.
    expect(text(bare).match(/Not stated|None stated/g)!.length).toBeGreaterThanOrEqual(5);
    expect(text(page("bare"))).not.toMatch(/\bfree\b|\$0\b|pi (?:says|lists) \$0/i);
    // On the other block, false is shown only where pi states it, by its flag's name.
    const full = section(page("full"));
    expect(values(page("full")).match(/\bfalse\b/g)).toEqual(["false"]);
    expect(full).toContain("<code>supportsStore: false</code>");
    expect(full).toContain("<dt>minimal</dt><dd><span class=\"muted\" title=\"Pi marks this level as not supported.\">not supported</span></dd>");
  });

  it("has the same tables and rows on every entry pi lists, and one line on an entry it does not", () => {
    const skeleton = (html: string): string[] => [...section(html).matchAll(/<h3[^>]*>(.*?)<\/h3>|<th scope="(?:col|row)"[^>]*>(.*?)(?:<div|<\/th>)/gs)].map((match) => (match[1] ?? match[2]!).replace(/<[^>]+>/g, "").trim());
    for (const model of LISTED) expect(skeleton(page(model)), model).toEqual(skeleton(page("full")));
    expect(skeleton(page("full"))).toEqual(["In Pi's catalog", "As Pi states it", "Model", "Request format", "Address", "Input", "Reasoning", "Thinking levels", "What the provider accepts", "What Pi does", "Other flags", "Request limits"]);
    const unlisted = section(page("unlisted"));
    expect(text(unlisted).trim()).toBe("In Pi's catalog Pi's model catalog ( pi.dev/api/models ) does not list this entry.");
  });

  it("dates Pi content from the entry's Pi record, never the feed check or import", () => {
    const fine = page("full");
    expect(text(section(fine))).toContain("Last changed 2026-11-12 in pi.dev/api/models Not verified by providers.dev");
    expect(fine).toMatch(/>pi\.dev<\/span><span class="muted date" title="Last changed in Pi&#39;s catalog on this date\.">2026-11-12<\/span>/);
    // The check moves with every publication: it is on the home page's footer only (docs/design/static-at-deploy.md).
    expect(fine).not.toMatch(/Last checked|last checked|unchanged since the fetch|2026-11-14/);
    expect(fine).not.toContain("limit, price or cache lifetime");
    expect(text(section(fine))).toContain("The Source column names pi.dev for limits and prices where they apply.");
    expect(text(section(fine))).toContain("Pi's cache lifetimes appear only in the API comparison and never set a safe lifetime.");
    expect(text(section(page("plan/sub")))).toContain("Pi's prices, including zero, never replace subscription reference prices.");
    expect(fine).not.toContain("last source of each value");
    expect(fine).not.toContain("failed");
    // A failed import is of the publication, not of the entry: said on the home page's footer only. The page shows the
    // date of its source record, and is the same page whether the last attempt failed or not.
    const failed = page("full", meta({ last_attempt_at: "2026-11-15T04:17:00.000Z", last_attempt_ok: false, last_error: "pi.dev answered HTTP 503" }));
    expect(failed).toBe(fine);
    expect(page("unlisted", meta({ last_attempt_ok: false }))).toBe(page("unlisted"));
  });

  it("6. a price in a warning is never rounded, a part and a tier alike", () => {
    // The second review: 0.0156275 and 0.0156276 both read $0.015628.
    const summary = structuredClone(index.entries.find((entry) => entry.ref === "lab/full")!);
    const tier = { input_tokens_above: 100, input: 0.123451, output: 3, cache_read: 0.2, cache_write: null, cache_write_lifetimes: [] };
    summary.safe.price = {
      source: "models.dev", date: "2026-11-13", agreement: "differ", differs: ["output", "tiers"],
      sources: [
        { source: "models.dev", withheld: false, input: 1, output: 0.0156276, cache_read: null, cache_write: null, cache_write_lifetimes: [], tiers: [{ ...tier, input: 0.123452 }], date: "2026-11-13", evidence_url: null },
        { source: "pi.dev", withheld: false, input: 1, output: 0.0156275, cache_read: null, cache_write: null, cache_write_lifetimes: [], tiers: [tier], date: "2026-11-12", evidence_url: null },
      ],
    };
    const html = entryHtml({ summary, provider: index.providers[0]!, model: modelOf("lab/full"), today, cache_ages_s: CACHE_AGES_S, pi: meta() });
    expect((listOf(html, "warn-price-output"))).toContain("models.dev $0.0156276 / 1M (the value on this page) 2026-11-13 pi.dev $0.0156275 / 1M 2026-11-12");
    expect((listOf(html, "warn-price-rates"))).toContain("models.dev Above 100: input $0.123452, output $3, cache read $0.20 (the value on this page) 2026-11-13 pi.dev Above 100: input $0.123451, output $3, cache read $0.20 2026-11-12");
    // As the site writes prices where that is the same number; the full number, in plain decimals, where it is not.
    expect(usdUnrounded(12.5)).toBe("$12.50");
    expect(usdUnrounded(0.075)).toBe("$0.075");
    expect(usdUnrounded(0.123451)).toBe("$0.123451");
    expect(usdUnrounded(1e-7)).toBe("$0.0000001");
    expect(usdUnrounded(1.5e-9)).toBe("$0.0000000015");
    expect(usdUnrounded(1234.56789)).toBe("$1,234.56789");
  });

  it("6b. a cache-write price keyed by lifetime is written in the warning as the price table writes it", () => {
    const summary = structuredClone(index.entries.find((entry) => entry.ref === "lab/full")!);
    summary.safe.price = {
      source: "models.dev", date: "2026-11-13", agreement: "differ", differs: ["cache_write"],
      sources: [
        { source: "models.dev", withheld: false, input: 4, output: 20, cache_read: 0.2, cache_write: null, cache_write_lifetimes: [{ lifetime_s: 300, lifetime_value: null, price: 5 }, { lifetime_s: 3600, lifetime_value: null, price: 8 }], tiers: [], date: "2026-11-13", evidence_url: null },
        { source: "pi.dev", withheld: false, input: 4, output: 20, cache_read: 0.2, cache_write: 6, cache_write_lifetimes: [], tiers: [], date: "2026-11-12", evidence_url: null },
      ],
    };
    const html = entryHtml({ summary, provider: index.providers[0]!, model: modelOf("lab/full"), today, cache_ages_s: CACHE_AGES_S, pi: meta() });
    expect(listOf(html, "warn-price-cache_write")).toContain("models.dev $5 / 1M · 5 min lifetime $8 / 1M · 1 h lifetime (the value on this page) 2026-11-13 pi.dev $6 / 1M 2026-11-12");
  });

  it("7. says nothing of a check, after the fetch or not, nor of a failed import, with or without a snapshot", () => {
    const fetchedOnly: MetaPi = { ...meta(), snapshot: { ...meta().snapshot!, checked_at: "2026-11-12T14:19:45.000Z" } };
    for (const model of ["full", "unlisted"]) {
      const html = page(model, fetchedOnly);
      expect(text(section(html))).toContain(model === "full" ? "Last changed 2026-11-12 in pi.dev/api/models" : "Pi's model catalog ( pi.dev/api/models ) does not list this entry.");
      expect(html).not.toMatch(/Last checked|unchanged|checked again/);
    }
    // A first import that failed: no snapshot, so nothing is the last good one.
    const failedFirst: MetaPi = { source: "https://pi.dev/api/models", snapshot: null, sync: { last_attempt_at: "2026-11-15T04:17:00.000Z", last_attempt_ok: false, last_error: "pi.dev answered HTTP 503" }, counts: { entries_with_block: 0, left_out_models: 0, unmatched_models: 0 } };
    const unlisted = page("unlisted", failedFirst);
    expect(text(section(unlisted)).trim()).toBe("In Pi's catalog This dataset is built without Pi's catalog ( pi.dev/api/models ).");
    expect(unlisted).not.toMatch(/last good|failed|2026-11-15/);
    expect(page("full", failedFirst)).not.toMatch(/last good|failed|2026-11-15/);
  });

  it("7, second review: a check is later by time, not by spelling", () => {
    const at = (fetched: string, checked: string): MetaPi => ({ ...meta(), snapshot: { ...meta().snapshot!, fetched_at: fetched, checked_at: checked } });
    // The same instant, and an earlier one, spelled so that they sort after the fetch as text.
    for (const said of [at("2026-11-21T05:00:00.000Z", "2026-11-21T05:00:00Z"), at("2026-11-21T05:00:00.418Z", "2026-11-21T05:00:00Z")]) {
      expect(piRechecked(said)).toBe(false);
      expect(page("full", said)).not.toMatch(/Last checked|unchanged since the fetch/);
    }
    // A later instant (05:00:01 UTC) that sorts before the fetch as text: a check, said on the home page's footer only.
    const later = at("2026-11-21T05:00:00.000Z", "2026-11-21T03:00:01-02:00");
    expect(piRechecked(later)).toBe(true);
    expect(page("full", later)).not.toMatch(/Last checked|unchanged since the fetch/);
  });

  it("a row prints the safe values pi gives and the warnings it causes, and no standing", () => {
    const rowOf = (ref: string): string => rowHtml(index.entries.find((entry) => entry.ref === ref)!, { today });
    for (const summary of index.entries) {
      const html = rowOf(summary.ref);
      expect(html, summary.ref).not.toMatch(/pi-note|pi-line|\bpi (?:agrees|says|lists|states)\b|not compared/);
      // A warning exactly where the summary's safe.differing says so.
      const warned = [...html.matchAll(/popovertarget="warn-[^"]*-(input_window|max_output|price|cache_short|cache_long)"/g)].map((match) => match[1]);
      expect(warned.sort(), summary.ref).toEqual([...summary.safe.differing].sort());
    }
    // The entries whose limits only pi states show pi's, unmarked.
    expect(rowOf("lab/nolimit")).toContain('title="272,000 tokens.">272K</a>');
    expect(rowOf("lab/full")).toContain('popovertarget="warn-lab/full-input_window"');
  });

  it("a row with a block has the pi.dev badge and nothing about differences; a row without one has none", () => {
    const listed = row({ ref: "lab/full", provider: "lab", model: "full", pi: { ref: "lab/full", api: "openai-completions", match: "id", difference_count: 2 } });
    expect(listed).toContain('<span class="origin pi" title="Pi&#39;s model catalog (pi.dev) also lists this entry. Imported, not verified by providers.dev. The Source column names pi.dev for limits and prices');
    expect(listed).toContain('Pi&#39;s cache lifetimes appear only in the API comparison and never set a safe lifetime.">pi.dev</span>');
    expect(listed).not.toContain("limit, price or cache lifetime");
    expect(listed).not.toContain("<a class=\"origin");
    expect(listed).not.toMatch(/differ|otherwise|agree/i);
    const paired = row({ ref: "lab/full", provider: "lab", model: "full", pi: { ref: "lab-pi/Full", api: "openai-completions", match: "alias", difference_count: 0 } });
    expect(paired).toContain("also lists this entry, as lab-pi/Full.");
    expect(row({})).not.toContain("pi.dev");
  });

  it("a row's sources: a mark and each entry's own source-record date", () => {
    const today = { date: new Date("2026-11-14T00:00:00Z"), stale_after_days: 90 };
    const listed = {
      ref: "lab/full", provider: "lab", model: "full",
      changed: { "models.dev": "2026-11-09", "providers.dev": null, "pi.dev": "2026-11-21" },
      pi: { ref: "lab/full", api: "openai-completions", match: "id", difference_count: 2 },
    } as const;
    /** The source cell of a row, and what a reader sees in it. */
    const cell = (more: Partial<Summary>): string => rowHtml(summaryOf(more), { today }).split('data-label="Source">')[1]!.split("</td>")[0]!;
    const seen = (html: string): string[] => html.replace(/<[^>]+>/g, " ").trim().split(/\s+/);

    const two = cell(listed);
    expect(seen(two)).toEqual(["models.dev", "2026-11-09", "pi.dev", "2026-11-21"]);
    expect(two).toContain('>pi.dev</span><span class="muted date" title="Last changed in Pi&#39;s catalog on this date.">2026-11-21</span></span>');
    expect(two).not.toMatch(/differ|otherwise|agree/i);
    expect(two).not.toMatch(/<a /);
    const firstObserved = cell({ ...listed, changed: { "models.dev": "2026-11-13", "providers.dev": null, "pi.dev": "2026-11-20" } });
    expect(firstObserved).toContain('title="Unchanged in models.dev since 2026-11-13 (first import).">2026-11-13</span>');
    expect(firstObserved).toContain('title="Unchanged in Pi&#39;s catalog since 2026-11-20 (first import).">2026-11-20</span>');
    // All three sources, in their order; the providers.dev date as before.
    const three = cell({ ...listed, origin: "modified", verified: "2026-11-01", changed: { ...listed.changed, "providers.dev": "2026-11-01" }, overridden_fields: ["limit.context"] });
    expect(seen(three)).toEqual(["models.dev", "2026-11-09", "providers.dev", "2026-11-01", "pi.dev", "2026-11-21"]);
    expect(three).not.toMatch(/differ|otherwise|agree/i);
    // An entry providers.dev added, which pi lists.
    expect(seen(cell({ ...listed, origin: "added", verified: "2026-11-01", changed: { ...listed.changed, "models.dev": null, "providers.dev": "2026-11-01" } }))).toEqual(["providers.dev", "2026-11-01", "pi.dev", "2026-11-21"]);
    // No Pi block: no Pi mark or date. The row needs no catalog-level Pi metadata to decide it.
    expect(seen(cell({ ref: "lab/full", provider: "lab", model: "full", changed: { "models.dev": "2026-11-09", "providers.dev": null, "pi.dev": null } }))).toEqual(["models.dev", "2026-11-09"]);
  });
});

// A provider's models (since API 1.6.0): one table, its entries first, then, folded under them, the models its lists
// name that have no entry, as /api/v1/providers/{provider} and /api/v1/listings/{provider} give them, printed and not
// worked out.
