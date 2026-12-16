// Qwen4-Max's model page states a 1,000,000-token context window and, apart from it, the input and output caps by
// mode: 991,808 input and 131,072 output tokens on its plain rows, 983,616 and 262,144 in thinking mode. No one input
// cap holds for every request: the documentation states no input window, and providers.dev withholds the one usable
// input with that page and its date as evidence, saying why with the context and each mode's caps. Nothing fills the
// blank: not models.dev's window, not Pi, not the provider's listing. The maximum output is the largest mode's, marked
// as depending on the mode. Every cap is checked on the page: a contradicted figure leaves the explanation and keeps its
// last date, a contradicted output falls back to models.dev, and a drifted input cap never lifts the withholding.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as yaml } from "yaml";
import { CACHE_AGES_S } from "../src/core/cache.ts";
import { providerHtml } from "../src/core/detail-view.ts";
import { buildIndex } from "../src/core/entries.ts";
import { buildListings } from "../src/core/listings.ts";
import { htmlToMarkdown } from "../src/core/markdown.ts";
import { applyDocsCheck, docsEntry, mergeDocsCheckFile, parseDocsYaml, ProviderDocsFile, ProviderDocsSetCheck } from "../src/core/provider-docs.ts";
import { checkTableDocsSet } from "../src/core/provider-docs/model-tables.ts";
import type { FetchedDocPage } from "../src/core/provider-docs/page-text.ts";
import { readingsOf } from "../src/core/readings.ts";
import { entryHtml } from "../src/core/render/entry.ts";
import { resolve } from "../src/core/resolve.ts";
import { measuredWindow, safeValues, type EntryReading, type SafeValue } from "../src/core/safe.ts";
import { AccessRules, ext, OverrideFile, type Catalog, type UpstreamCatalog } from "../src/core/schema.ts";
import { entryBuilder, matchingListing } from "../src/core/v3/entries.ts";
import { projectReading } from "../src/core/v3/projection.ts";
import { buildReadings, groupOffers } from "../src/core/v3/readings.ts";
import { ROOT } from "./helpers.ts";

const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const docs = () => ProviderDocsFile.parse(parseDocsYaml(read("data/authored/provider-docs/alibaba.yaml")));
const providers = ["alibaba", "alibaba-token-plan", "alibaba-token-plan-cn"];
const upstream: UpstreamCatalog = Object.fromEntries(providers.map((id) => [id, JSON.parse(read("data/upstream/providers/" + id + ".json"))]));
const overrides = providers.map((id) => OverrideFile.parse(yaml(read("data/authored/overrides/" + id + ".yaml"))));
const access = AccessRules.parse(yaml(read("data/authored/access.yaml")));
const max = "qwen4-max";
const ref = "alibaba/" + max;
const page = docs().pages["ali-max"]!.url;

// The cells of the page's "Rate Limit & Context" table, as the saved page prints them (tests/fixtures/.../ali-max.md:8).
const cell = (label: string, value: string) => `<p>${label}</p></td><td style={{ verticalAlign: "top" }}><p>${value}</p>`;
const ROWS = {
  input: cell("Maximum Input", "991,808"),
  thinkingInput: cell("Maximum Input (thinking mode)", "983,616"),
  output: cell("Maximum Output", "131,072"),
  thinkingOutput: cell("Maximum Output (thinking mode)", "262,144"),
  context: cell("Context Length", "1,000,000"),
  thought: cell("Maximum Chain-of-Thought", "262,144"),
};

// The words providers.dev publishes as the reason, with every figure the check stands by, and with those it withdrew left out.
const NO_CAP = "Alibaba Cloud Model Studio documentation (Singapore International) publishes no input limit that holds in every mode.";
const REASON = {
  both: NO_CAP + " Within a 1,000,000-token context window it gives 991,808 input and 131,072 output tokens in non-thinking mode, and 983,616 input and 262,144 output tokens in thinking mode.",
  outputs: NO_CAP + " It gives 131,072 output tokens in non-thinking mode, and 262,144 output tokens in thinking mode.",
  inputs: NO_CAP + " Within a 1,000,000-token context window it gives 991,808 input tokens in non-thinking mode, and 983,616 input tokens in thinking mode.",
  none: NO_CAP,
};
const MODE_NOTE = "Mode-dependent: the most any mode allows. Each mode's limits are under Context window.";

function check(file: ProviderDocsFile, today: string, edit?: (body: string) => string): ProviderDocsSetCheck {
  const fetched: Record<string, FetchedDocPage> = {};
  for (const [id, { url }] of Object.entries(file.pages)) {
    const saved = read("tests/fixtures/provider-docs/alibaba/" + id + ".md");
    const body = id === "ali-max" && edit ? edit(saved) : saved;
    if (id === "ali-max" && edit) expect(body, "the change applies").not.toBe(saved);
    fetched[id] = { ok: true, fetchUrl: url + ".md", finalUrl: url + ".md", redirected: false, httpStatus: 200, contentType: "text/markdown", format: "markdown", body };
  }
  return ProviderDocsSetCheck.parse(checkTableDocsSet({ file, fetched, today }));
}

const swap = (from: string, to: string) => (body: string) => {
  expect(body.split(from)).toHaveLength(2);
  return body.replace(from, to);
};
const both = (...edits: ((body: string) => string)[]) => (body: string) => edits.reduce((text, edit) => edit(text), body);

/** The check of the 12th, then a fresh one on `today` as the stored record keeps it. */
function stored(file: ProviderDocsFile, today: string, edit?: (body: string) => string): ProviderDocsSetCheck {
  return mergeDocsCheckFile({ schema: 1, sets: { [file.id]: check(file, "2026-12-12") } }, { schema: 1, sets: { [file.id]: check(file, today, edit) } }, today).file.sets[file.id]!;
}

/** The published dataset as the build makes it: entries, the provider's listing, v2 entries and readings, v1 readings, pages. */
function publish(file: ProviderDocsFile, setCheck?: ProviderDocsSetCheck, extra: { overrides?: typeof overrides; tamper?: (catalog: Catalog) => void } = {}) {
  const { catalog, issues } = resolve({
    upstream, access, overrides: extra.overrides ?? overrides, providerDocs: [file], additions: [], routes: {}, upstreamDate: "2026-12-11",
    ...(setCheck ? { providerDocsCheck: { schema: 1 as const, sets: { [file.id]: setCheck } } } : {}),
  });
  extra.tamper?.(catalog);
  const at = "2026-12-12T12:00:00Z";
  const { listings } = buildListings({ catalog, upstreamDate: "2026-12-11", authored: [], excluded: [] });
  const index = buildIndex(catalog, "test", at, at);
  const build = entryBuilder(catalog, { generated_at: at, contract_version: 3, dataset_version: "test" }, upstream);
  const v3 = (provider: string) => {
    const listing = listings.find((item) => item.provider === provider);
    const offers = groupOffers(provider, new Set(Object.keys(catalog[provider]!.models)), listing);
    const model = catalog[provider]!.models[max]!;
    const entry = build({ provider, model, listing: matchingListing(offers.get(max) ?? [], provider, max), listedAt: listing?.listed_at ?? null }).data;
    const internal = buildReadings(provider, [[entry, ext(model)]], listing, offers).readings.find((item) => item.model === max)!;
    const reading = projectReading(internal, listing !== undefined);
    return { entry, internal, reading, listing };
  };
  const v1 = (provider: string) => readingsOf({ generated_at: at, providers: [{ id: provider }], entries: index.entries.filter((s) => s.provider === provider) }, listings, [])
    .find((item) => item.provider === provider)!.readings.find((item) => item.model === max)!;
  const summary = index.entries.find((s) => s.ref === ref)!;
  const today = { date: new Date(at), stale_after_days: 90 };
  const html = entryHtml({ model: catalog.alibaba!.models[max]!, summary, provider: index.providers.find((p) => p.id === "alibaba")!, today, cache_ages_s: CACHE_AGES_S, usedBy: { reading: v3("alibaba").reading, pi: [] } });
  const providerPage = providerHtml(index.providers.find((p) => p.id === "alibaba")!, index.entries.filter((s) => s.provider === "alibaba"), listings.find((item) => item.provider === "alibaba") ?? null, today);
  return { catalog, issues, safe: ext(catalog.alibaba!.models[max]!).safe, x: ext(catalog.alibaba!.models[max]!), v3, v1, summary, html, markdown: htmlToMarkdown(html, { base: "https://providers.dev/entries/" + ref }), providerPage };
}

/** The words of an HTML fragment. */
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();
/** One row of a table of the entry's page, by the first words of its head cell, in HTML; and its value cell alone. */
const rowOf = (html: string, section: string, label: string) => {
  const part = html.split(`<section aria-labelledby="${section}">`)[1]!.split("</section>")[0]!;
  const row = part.split("<tr>").map((tr) => tr.split("</tr>")[0]!).find((tr) => words(tr).startsWith(label))!;
  return { row, value: row.split('data-label="')[1]!.split("</td>")[0]!, source: row.split('class="origin-cell')[1] ?? "" };
};
/** The provider page's context window cell of the entry, in HTML. */
const providerCell = (html: string) => html.split("<tr").find((tr) => tr.includes(`href="/entries/${ref}"`))!.split("</tr>")[0]!
  .split('data-label="Context window">')[1]!.split("</td>")[0]!;

describe("Qwen4-Max limits by mode", () => {
  it("records the context and each mode's caps, and states no input cap for every request", () => {
    expect(docs().models[max]!.limits).toEqual({
      page: "ali-max", context_window: 1000000, max_output: 262144,
      modes: { "non-thinking": { max_input: 991808, max_output: 131072 }, thinking: { max_input: 983616, max_output: 262144 } },
    });
    // The compiled statement has the largest output and nothing for the input: not the window, not a cap.
    expect(docsEntry(docs().models[max]!).entry.limit).toEqual({ output: 262144 });
  });

  it("confirms the context and all four caps on the saved page", () => {
    const result = check(docs(), "2026-12-12");
    expect(result.values[max]).toMatchObject({ input_window: { status: "confirmed" }, max_output: { status: "confirmed" } });
    expect(result.pages["ali-max"]).toMatchObject({ status: "confirmed", differences: [], unreadable: [], matched_facts: 5, total_facts: 5 });
  });

  it.each([
    ["plain input", ROWS.input, ROWS.input.replace("991,808", "700,000"), "input_window"],
    ["thinking input", ROWS.thinkingInput, ROWS.thinkingInput.replace("983,616", "900,000"), "input_window"],
    ["context", ROWS.context, ROWS.context.replace("1,000,000", "2,000,000"), "input_window"],
    ["plain output", ROWS.output, ROWS.output.replace("131,072", "65,536"), "max_output"],
    ["thinking output", ROWS.thinkingOutput, ROWS.thinkingOutput.replace("262,144", "196,608"), "max_output"],
  ])("withdraws just its quantity when the %s row changes", (_name, from, to, quantity) => {
    const file = docs();
    const result = check(file, "2026-12-12", swap(from, to));
    expect(result.values[max]![quantity as "input_window"]).toMatchObject({ status: "differs" });
    expect(Object.entries(result.values[max]!).filter(([, value]) => value.status !== "confirmed").map(([key]) => key)).toEqual([quantity]);
    expect(applyDocsCheck(file, max, file.models[max]!, result).withdrawn.map((item) => item.quantity)).toEqual([quantity]);
  });

  it.each([
    ["a new cap row", ROWS.thought, cell("Maximum Input (fast mode)", "262,144"), "input_window"],
    ["a renamed mode", ROWS.thinkingInput, ROWS.thinkingInput.replace("(thinking mode)", "(deep thinking mode)"), "input_window"],
    ["a cap row taken out", ROWS.output, cell("Maximum Reply", "131,072"), "max_output"],
    ["a cap that is not a number of tokens", ROWS.thinkingOutput, ROWS.thinkingOutput.replace("262,144", "256K or more"), "max_output"],
  ])("keeps the record on an unreadable page: %s", (_name, from, to, quantity) => {
    const file = docs();
    const result = check(file, "2026-12-12", swap(from, to));
    expect(result.values[max]![quantity as "input_window"]).toMatchObject({ status: "unreadable", confirmed: null });
    expect(applyDocsCheck(file, max, file.models[max]!, result).withdrawn).toEqual([]);
  });

  it("leaves the chain-of-thought row to the page: it is no cap of the record", () => {
    const result = check(docs(), "2026-12-12", swap(ROWS.thought, ROWS.thought.replace("262,144", "100,000")));
    expect(result.values[max]).toMatchObject({ input_window: { status: "confirmed" }, max_output: { status: "confirmed" } });
  });

  it("never confirms a context-only record as the input while the page states caps apart from the window", () => {
    const file = docs();
    file.models[max]!.limits = { page: "ali-max", context_window: 1000000 };
    const result = check(file, "2026-12-12");
    expect(result.values[max]!.input_window).toMatchObject({ status: "unreadable", confirmed: null });
  });

  it.each([
    ["another set", (file: ProviderDocsFile) => { file.id = "meta-docs"; }],
    ["another model", (file: ProviderDocsFile) => { file.models["glm-5.4"]!.limits!.modes = file.models[max]!.limits!.modes; }],
    ["an input cap for every request", (file: ProviderDocsFile) => { file.models[max]!.limits!.max_input = 983616; }],
    ["one mode", (file: ProviderDocsFile) => { delete file.models[max]!.limits!.modes!.thinking; }],
    ["the same input cap in every mode", (file: ProviderDocsFile) => { file.models[max]!.limits!.modes!.thinking!.max_input = 991808; }],
    ["no context", (file: ProviderDocsFile) => { delete file.models[max]!.limits!.context_window; }],
    ["a cap above the context", (file: ProviderDocsFile) => { file.models[max]!.limits!.modes!.thinking!.max_input = 1000001; }],
    ["a maximum output no mode states", (file: ProviderDocsFile) => { file.models[max]!.limits!.max_output = 131072; }],
  ])("refuses caps by mode with %s", (_name, change) => {
    const file = structuredClone(docs());
    change(file);
    expect(ProviderDocsFile.safeParse(file).success).toBe(false);
  });
});


describe("Qwen4-Max's input, withheld by providers.dev on Alibaba's page", () => {
  it("publishes no usable input, with Alibaba's page, date and reason, and keeps the context, the output and the dates", () => {
    const { issues, safe, x, v3, v1 } = publish(docs());
    expect(issues.filter((issue) => issue.level === "error")).toEqual([]);
    expect(issues.filter((issue) => issue.target.startsWith(ref) && /input_window|max_output/.test(issue.target))).toEqual([]);
    expect(safe.input_window).toEqual({
      value: null, unit: "tokens", at_least: false, scope: null, window_tokens: null, source: "providers.dev", date: "2026-12-12", agreement: "differ",
      sources: [
        expect.objectContaining({ source: "providers.dev", value: null, withheld: true, date: "2026-12-12", evidence_url: page }),
        expect.objectContaining({ source: "models.dev", value: 1000000, withheld: false, scope: "window", date: "2026-12-11", evidence_url: null }),
      ],
      unknown_reason: { kind: "not_published", text: REASON.both, date: "2026-12-12", evidence_url: page },
    });
    expect(safe.differing).toContain("input_window");
    // The raw window stays the entry's documented limit, from models.dev; no usable input is copied from it.
    expect(x.limits.input_window).toMatchObject({ tokens: null, basis: "none", source: null, documented_tokens: 1000000, documented_field: "limit.context", documented_source: "models.dev" });
    expect(safe.max_output).toMatchObject({ value: 262144, source: "provider-docs", date: "2026-12-12", agreement: "agree" });
    expect(safe.max_output.sources.find((item) => item.source === "provider-docs")!.evidence_url).toBe(page);

    const { entry, internal, reading, listing } = v3("alibaba");
    // The provider's listing (models.dev's) has the 1M window, and never fills the withheld input.
    expect(matchingListing(listing!.models!, "alibaba", max)).toMatchObject({ context_window: 1000000, max_input: null, max_output: 262144 });
    expect(entry.limits).toEqual({ context: 1000000, input_cap: null, input_window: null, max_output: 262144 });
    expect(entry.limit_notes).toEqual({
      input_window: { source: "providers.dev", date: "2026-12-12", at_least: false, reason: REASON.both },
      max_output: { source: "provider-docs", date: "2026-12-12", at_least: false, reason: null },
    });
    expect({ origin: entry.origin, verified: entry.verified, changed: entry.changed }).toEqual({ origin: "upstream", verified: null, changed: { "models.dev": "2026-12-11", "providers.dev": null, "pi.dev": null } });
    expect(entry.source_conflicts).not.toContain("input_window");
    expect(internal).toMatchObject({ limits: entry.limits, limit_notes: entry.limit_notes, comparison: { input_window: { documented: 1000000 }, max_output: { documented: 262144 } } });
    expect(reading.limits).toEqual({
      input_window: { value: null, source: "providers.dev", date: "2026-12-12" },
      max_output: { value: 262144, source: "provider-docs", date: "2026-12-12" },
    });
    expect(v1("alibaba")).toMatchObject({ window: { value: null, from: null, at_least: false, unknown_reason: REASON.both }, max_output: { value: 262144, from: "safe" } });
  });

  it("leaves the token plans' limits to their own imports and listings", () => {
    const { catalog, v3, v1 } = publish(docs());
    for (const plan of ["alibaba-token-plan", "alibaba-token-plan-cn"]) {
      const safe = ext(catalog[plan]!.models[max]!).safe;
      expect(safe.input_window, plan).toMatchObject({ value: 1000000, source: "models.dev", unknown_reason: null });
      expect(safe.input_window.sources.some((item) => item.withheld), plan).toBe(false);
      expect(v3(plan).entry.limits, plan).toMatchObject({ input_window: 1000000, max_output: 262144 });
      expect(v3(plan).entry.limit_notes.input_window.source, plan).toBe("models.dev");
      expect(v1(plan).window, plan).toMatchObject({ value: 1000000, from: "safe" });
    }
  });

  it("prints the reason, all four figures, the page and its date in HTML and Markdown, and no usable input", () => {
    const { html, markdown } = publish(docs());
    const window = rowOf(html, "limits", "Context window");
    expect(words(window.value)).toContain("Unknown");
    expect(window.value).not.toContain('<span class="safe-value">1,000,000');
    expect(words(window.value)).toContain(REASON.both);
    expect(window.source).toContain(`href="${page}"`);
    expect(words(window.source)).toContain("providers.dev · 2026-12-12");
    expect(words(window.source)).toContain("overrides models.dev: 1,000,000 tokens");
    const output = rowOf(html, "limits", "Maximum output");
    expect(words(output.value)).toContain("262,144 tokens");
    expect(words(output.value)).toContain(MODE_NOTE);
    expect(output.source).toContain(`href="${page}"`);
    expect(words(output.source)).toContain("2026-12-12 Stated with evidence");
    // What the tools receive: nothing for the input, the same source and date.
    const used = rowOf(html, "used-by", "Context window");
    expect(words(used.row)).toContain("Unknown");
    expect(used.row).not.toContain("1,000,000");
    expect(used.source).toContain(`href="${page}"`);
    expect(words(rowOf(html, "used-by", "Maximum output").row)).toContain("262,144 tokens");

    const lines = markdown.split("\n");
    const md = (start: string, after = "## Limits") => lines.slice(lines.indexOf(after)).find((line) => line.startsWith(start))!;
    expect(md("| Context window<br>The most input one request can carry")).toContain("<br>Unknown<br>" + REASON.both + " | [providers.dev](" + page + ") · 2026-12-12<br>Stated with evidence<br>overrides models.dev: 1,000,000 tokens |");
    expect(md("| Maximum output<br>")).toContain("| 262,144 tokens<br>" + MODE_NOTE + " | [");
    expect(md("| Maximum output<br>")).toContain("(" + page + ") · 2026-12-12<br>Stated with evidence");
    expect(md("| Context window<br>`limits.input_window`", "### What they receive for this entry")).toContain("| Unknown | [providers.dev](" + page + ") · 2026-12-12");
    for (const figure of ["1,000,000", "991,808", "131,072", "983,616", "262,144", "non-thinking mode", "thinking mode"]) expect(markdown).toContain(figure);
  });

  it("shows no listing figure in the provider page's row either", () => {
    const { providerPage } = publish(docs());
    const window = providerCell(providerPage);
    expect(words(window)).toMatch(/Unknown$/);
    expect(window).not.toContain("listed-fill");
    expect(words(window)).not.toContain("1M");
  });

  it("still fills an ordinary unknown limit from the listing, in v1, v3 and the provider page", () => {
    // The same entry with its input simply unstated: the listing's window is the figure clients and the row get.
    const blank: SafeValue = { value: null, unit: "tokens", at_least: false, scope: null, window_tokens: null, source: null, date: null, agreement: "none", sources: [], unknown_reason: null };
    const { v3, v1, providerPage } = publish(docs(), undefined, { tamper: (catalog) => { ext(catalog.alibaba!.models[max]!).safe.input_window = blank; } });
    expect(v3("alibaba").entry.limits.input_window).toBe(1000000);
    expect(v3("alibaba").entry.limit_notes.input_window).toEqual({ source: "listing", date: "2026-12-11", at_least: false, reason: null });
    expect(v3("alibaba").reading.limits?.input_window).toEqual({ value: 1000000, source: "listing", date: "2026-12-11" });
    expect(v1("alibaba").window).toMatchObject({ value: 1000000, from: "listing" });
    expect(providerCell(providerPage)).toContain("listed-fill");
    expect(words(providerCell(providerPage))).toBe("1M models.dev");
  });

  it("keeps an override's own reason and a measured input before the withholding", () => {
    const rule = OverrideFile.parse({ provider: "alibaba", rules: [{ models: [max], unknown: { input_window: { kind: "not_evaluated", text: "Not measured yet." } }, reason: "test", evidence: [{ kind: "documented", url: page, date: "2026-12-01" }] }] });
    const { safe } = publish(docs(), undefined, { overrides: [...overrides, rule] });
    expect(safe.input_window).toMatchObject({ value: null, source: "providers.dev", unknown_reason: { kind: "not_evaluated", text: "Not measured yet.", date: "2026-12-01" } });
    // A measurement comes first: the withholding stands beside it and never hides it.
    const measured = measuredWindow([{ client: "probe", client_label: "Probe", route: "r", route_label: "R", date: "2026-12-10", tokens: 900000, bound: "at_least", kind: "accepted", accepted: null, refused: null, named: null, read: 900000, source: "https://example.com/raw", client_kind: "direct", chosen: true }]);
    const none: EntryReading = { input_window: null, max_output: null, cache_short: null, cache_long: null, price: null };
    const imported: EntryReading = { ...none, input_window: { value: 1000000, field: "limit.context" } };
    const dates = { input_window: { date: null, evidence_url: null }, max_output: { date: null, evidence_url: null }, cache_short: { date: null, evidence_url: null }, cache_long: { date: null, evidence_url: null }, price: { date: null, evidence_url: null } };
    const values = safeValues({ access: "api", imported, published: imported, own: dates, imported_date: "2026-12-11", measured: { input_window: measured, max_output: null, cache_short: null, cache_long: null }, context: 1000000, withheld: { input_window: { date: "2026-12-12", evidence_url: page } } });
    expect(values.input_window).toMatchObject({ value: 900000, at_least: true, source: "measured" });
    expect(values.input_window.sources.map((item) => [item.source, item.withheld])).toEqual([["measured", false], ["providers.dev", true], ["models.dev", false]]);
  });

  it("applies no withholding where a blocking hand override governs the entry", () => {
    const rule = OverrideFile.parse({ provider: "alibaba", rules: [{ models: [max], set: { limit: { context: 1000000, output: 262144 }, name: "Qwen4 Max" }, reason: "test", evidence: [{ kind: "documented", url: page, date: "2026-12-01" }] }] });
    const { safe, issues } = publish(docs(), undefined, { overrides: [...overrides, rule] });
    expect(issues.some((issue) => issue.code === "provider-docs-not-applied" && issue.target === ref)).toBe(true);
    expect(safe.input_window.sources.some((item) => item.withheld)).toBe(false);
    expect(safe.input_window.unknown_reason).toBeNull();
  });
});

describe("drift of either dimension, and recovery", () => {
  const thinkingInput = swap(ROWS.thinkingInput, ROWS.thinkingInput.replace("983,616", "900,000"));
  const plainOutput = swap(ROWS.output, ROWS.output.replace("131,072", "65,536"));
  it.each([
    ["an input cap", thinkingInput, REASON.outputs, "input_window", { input: "2026-12-12", output: ["provider-docs", "2026-12-22"], note: true }],
    ["the context", swap(ROWS.context, ROWS.context.replace("1,000,000", "2,000,000")), REASON.outputs, "input_window", { input: "2026-12-12", output: ["provider-docs", "2026-12-22"], note: true }],
    ["an output cap", plainOutput, REASON.inputs, "max_output", { input: "2026-12-22", output: ["models.dev", "2026-12-11"], note: false }],
    ["both", both(thinkingInput, plainOutput), REASON.none, "both", { input: "2026-12-12", output: ["models.dev", "2026-12-11"], note: false }],
  ])("withdraws %s at once, keeps the withholding, and drops only the withdrawn figures", (_name, edit, reason, quantity, expected) => {
    const file = docs();
    const { issues, safe, v3, v1, html, markdown, providerPage } = publish(file, stored(file, "2026-12-22", edit));
    const withdrawn = issues.filter((issue) => issue.code === "provider-docs-withdrawn" && issue.target.startsWith(ref)).map((issue) => issue.target.split("#")[1]).sort();
    expect(withdrawn).toEqual(quantity === "both" ? ["input_window", "max_output"] : [quantity]);
    // A cap that moved on a page that still states caps by mode never makes the whole window usable input.
    expect(safe.input_window).toMatchObject({ value: null, source: "providers.dev", date: expected.input, unknown_reason: { kind: "not_published", text: reason, date: expected.input, evidence_url: page } });
    expect(safe.max_output).toMatchObject({ value: 262144, source: expected.output[0], date: expected.output[1] });
    for (const stale of ["900,000", "65,536", "2,000,000"]) expect(markdown).not.toContain(stale);
    if (quantity !== "max_output") for (const gone of ["991,808", "983,616", "1,000,000-token"]) expect(reason).not.toContain(gone);
    if (quantity !== "input_window") for (const gone of ["131,072", "262,144 output"]) expect(reason).not.toContain(gone);
    expect(v3("alibaba").entry.limits.input_window).toBeNull();
    expect(v3("alibaba").entry.limit_notes.input_window).toMatchObject({ source: "providers.dev", reason });
    expect(v1("alibaba").window).toMatchObject({ value: null, from: null, unknown_reason: reason });
    expect(words(rowOf(html, "limits", "Context window").value)).toContain(reason);
    expect(words(rowOf(html, "limits", "Maximum output").value).includes(MODE_NOTE)).toBe(expected.note);
    expect(providerCell(providerPage)).not.toContain("listed-fill");
  });

  it("restores every figure, the mode note and fresh dates when the page agrees again", () => {
    const file = docs();
    const changed = stored(file, "2026-12-22", both(thinkingInput, plainOutput));
    const again = mergeDocsCheckFile({ schema: 1, sets: { [file.id]: changed } }, { schema: 1, sets: { [file.id]: check(file, "2026-12-29") } }, "2026-12-29").file.sets[file.id]!;
    const { issues, safe, html } = publish(file, again);
    expect(issues.filter((issue) => issue.code === "provider-docs-withdrawn")).toEqual([]);
    expect(safe.input_window).toMatchObject({ value: null, source: "providers.dev", date: "2026-12-29", unknown_reason: { text: REASON.both, date: "2026-12-29" } });
    expect(safe.max_output).toMatchObject({ value: 262144, source: "provider-docs", date: "2026-12-29" });
    expect(words(rowOf(html, "limits", "Maximum output").value)).toContain(MODE_NOTE);
  });

  it("keeps every figure with its last date on an unreadable page", () => {
    const file = docs();
    const { safe, issues } = publish(file, stored(file, "2026-12-22", swap(ROWS.thought, cell("Maximum Input (fast mode)", "262,144"))));
    expect(issues.filter((issue) => issue.code === "provider-docs-withdrawn")).toEqual([]);
    expect(safe.input_window).toMatchObject({ value: null, date: "2026-12-12", unknown_reason: { text: REASON.both, date: "2026-12-12" } });
    expect(safe.max_output).toMatchObject({ value: 262144, source: "provider-docs", date: "2026-12-22" });
  });
});
