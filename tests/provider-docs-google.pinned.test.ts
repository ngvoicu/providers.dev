import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as yaml } from "yaml";
import { applyDocsCheck, docsCost, parseDocsYaml, ProviderDocsFile, ProviderDocsSetCheck } from "../src/core/provider-docs.ts";
import { checkGoogleDocsSet } from "../src/core/provider-docs/google.ts";
import type { FetchedDocPage } from "../src/core/provider-docs/page-text.ts";
import { resolve } from "../src/core/resolve.ts";
import { CatalogRules, ext, OverrideFile, type UpstreamCatalog } from "../src/core/schema.ts";
import { ROOT } from "./helpers.ts";

const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const file = ProviderDocsFile.parse(parseDocsYaml(read("data/authored/provider-docs/google.yaml")));
const overrides = OverrideFile.parse(yaml(read("data/authored/overrides/google.yaml")));
const upstream = JSON.parse(read("data/upstream/providers/google.json")) as UpstreamCatalog[string];
const catalogRules = CatalogRules.parse(yaml(read("data/authored/catalog-rules.yaml")));
const today = "2027-01-01";
const carbon = "gemini-4-carbon";
const neon = "gemini-4-neon";
const hydrogen = "gemini-4-hydrogen";
const fixtures = Object.fromEntries(Object.entries(file.pages).map(([id, page]) => {
  const url = page.url + ".md";
  return [id, {
    ok: true, fetchUrl: url, finalUrl: url, redirected: false, httpStatus: 200, contentType: "text/markdown",
    format: "markdown", body: read("tests/fixtures/provider-docs/google/" + id + ".md"),
  } satisfies FetchedDocPage];
}));
const check = (page: string, from: string, to: string) => {
  const source = fixtures[page]!;
  expect(source.body).toContain(from);
  return checkGoogleDocsSet({ file, today, fetched: { [page]: { ...source, body: source.body.replace(from, to) } } });
};

function resolved(docs: ProviderDocsFile = file, corrections = overrides) {
  return resolve({
    upstream: { google: structuredClone(upstream) }, additions: [], overrides: [corrections], catalogRules,
    access: { default: "api", default_basis: "test", patterns: [], providers: {} }, routes: {},
    upstreamDate: "2026-12-11", providerDocs: [docs],
  });
}

describe("Gemini Developer API documentation", () => {
  it("verifies every fixture, including all paid columns, caching, schedules and quoted controls", () => {
    const result = ProviderDocsSetCheck.parse(checkGoogleDocsSet({ file, fetched: fixtures, today }));
    expect(Object.keys(result.pages)).toHaveLength(17);
    for (const [id, page] of Object.entries(result.pages)) {
      expect(page, id).toMatchObject({ status: "confirmed", confirmed: today, unreadable: [], differences: [], warnings: [] });
      expect(page.matched_facts, id).toBe(page.total_facts);
      expect(page.total_facts).toBeGreaterThan(0);
    }
    expect(result.pages.pricing!.matched_facts).toBe(75);
    for (const [id, record] of Object.entries(file.models)) {
      const expected = ["input_window", ...(record.limits?.max_output ? ["max_output"] : []),
        ...(record.effort ? ["default_effort"] : []), ...(record.price ? ["price"] : [])];
      expect(Object.keys(result.values[id]!).sort(), id).toEqual(expected.sort());
      expect(Object.values(result.values[id]!).every((v) => v.status === "confirmed"), id).toBe(true);
    }
  });

  it("compiles all eight prices exactly, including audio, service tiers, and the dated non-batch write", () => {
    const priced = Object.entries(file.models).filter(([, record]) => record.price);
    expect(priced).toHaveLength(8);
    for (const [id, record] of priced) {
      expect(docsCost(record.price!), id).toEqual({ cost: upstream.models[id]!.cost });
    }
    const price = file.models[carbon]!.price!;
    expect(docsCost({ ...price, rows: [{ ...price.rows[0]!, cache_write: { "5m": "3" } }] })).toHaveProperty("error");
    expect(docsCost({ ...price, rows: [{ ...price.rows[0]!, input: "0.000001" }] })).toHaveProperty("error");
    const noBatchQuote = { ...file, quotes: file.quotes.filter((q) => q.page !== "caching" || q.states !== "tier_schedule") };
    expect(ProviderDocsFile.safeParse(noBatchQuote).success).toBe(false);
  });

  it.each([
    ["$4.00", "$4.20", "standard.input"],
    ["$10.00", "$9.00", "batch.output"],
    ["$7.20", "$7.25", "priority.input"],
    ["$0.20", "$0.21", "standard.cache_read"],
    ["then $14 per", "then $15 per", "standard.web_search_per_1000"],
    ["cost 1.25x", "cost 1.50x", "scheduled_cache_write.input_factor"],
    ["January 12, 2027", "January 13, 2027", "scheduled_cache_write.from"],
  ])("withdraws a contradicted price (%s) without removing unrelated values", (from, to, field) => {
    const result = check("pricing", from, to);
    expect(result.pages.pricing!.differences[0]?.field).toBe(field);
    const applied = applyDocsCheck(file, carbon, file.models[carbon]!, result);
    expect(applied.withdrawn.map((item) => item.quantity)).toEqual(["price"]);
    expect(applied.record.price).toBeUndefined();
    expect(applied.record.limits).toEqual(file.models[carbon]!.limits);
    expect(result.values["gemini-transcribe-1"]!.price?.status).toBe("confirmed");
  });

  it("withdraws only a contradicted output or effort and checks the right model's table", () => {
    const output = check(neon, "**Max output**\n65,536", "**Max output**\n32,768");
    expect(output.values[neon]).toMatchObject({ input_window: { status: "confirmed" }, max_output: { status: "differs" } });
    expect(applyDocsCheck(file, neon, file.models[neon]!, output).record.limits).toEqual({ page: neon, context_window: 1048576 });
    const lyriaOut = check("lyria-4", "**Output token limit**\n65,536", "**Output token limit**\n32,768");
    expect(lyriaOut.values["lyria-4"]).toMatchObject({ input_window: { status: "confirmed" }, max_output: { status: "differs" } });
    expect(applyDocsCheck(file, "lyria-4", file.models["lyria-4"]!, lyriaOut).record.limits).toEqual({ page: "lyria-4", context_window: 1048576 });
    const live1Out = check("gemini-live-1", "**Output token limit**\n65,536", "**Output token limit**\n32,768");
    expect(live1Out.values["gemini-live-1"]).toMatchObject({ input_window: { status: "confirmed" }, max_output: { status: "differs" }, default_effort: { status: "confirmed" } });
    expect(applyDocsCheck(file, "gemini-live-1", file.models["gemini-live-1"]!, live1Out).record.limits).toEqual({ page: "gemini-live-1", context_window: 131072 });
    const live1Effort = check("gemini-live-1", "omit `thinking_level` or set `minimal`", "omit `thinking_level` or set `low`");
    expect(live1Effort.values["gemini-live-1"]).toMatchObject({ input_window: { status: "confirmed" }, max_output: { status: "confirmed" }, default_effort: { status: "differs" } });
    expect(applyDocsCheck(file, "gemini-live-1", file.models["gemini-live-1"]!, live1Effort).record.effort).toBeUndefined();
    const decision2 = check("pricing", "## Gemini Decision 2 {#gemini-decision-2}\n\n*[`gemini-decision-2`](/docs/models/gemini-decision-2)*\n\n[Try the API](/docs/decisions-api)\n\nOur latest multimodal decision model for yes/no, choice, and score\nevaluations across text, images, video, audio, and PDFs using the\n[Decisions API](/docs/decisions-api).\n\nEach request bills shared input tokens once, regardless of question count. Each\nquestion adds tokens for its own instructions, criteria, and formatting, and\ngenerates zero output tokens. [Batch API](/docs/batch-api) isn't supported.\n\nStandard\n\n<table>\n<thead>\n<tr>\n<th>\n\nFeature\n\n</th>\n<th>\n\nFree Tier\n\n</th>\n<th>\n\nPaid Tier, per 1M tokens in USD\n\n</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<th>\n\nInput price (text, image, video, audio, PDF)\n\n</th>\n<th>\n\nFree of charge\n\n</th>\n<th>\n\n$0.10", "## Gemini Decision 2 {#gemini-decision-2}\n\n*[`gemini-decision-2`](/docs/models/gemini-decision-2)*\n\n[Try the API](/docs/decisions-api)\n\nOur latest multimodal decision model for yes/no, choice, and score\nevaluations across text, images, video, audio, and PDFs using the\n[Decisions API](/docs/decisions-api).\n\nEach request bills shared input tokens once, regardless of question count. Each\nquestion adds tokens for its own instructions, criteria, and formatting, and\ngenerates zero output tokens. [Batch API](/docs/batch-api) isn't supported.\n\nStandard\n\n<table>\n<thead>\n<tr>\n<th>\n\nFeature\n\n</th>\n<th>\n\nFree Tier\n\n</th>\n<th>\n\nPaid Tier, per 1M tokens in USD\n\n</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<th>\n\nInput price (text, image, video, audio, PDF)\n\n</th>\n<th>\n\nFree of charge\n\n</th>\n<th>\n\n$0.12");
    expect(decision2.values["gemini-decision-2"]!.price!.status).toBe("differs");
    expect(decision2.values["gemini-decision-1"]!.price!.status).toBe("confirmed");
    const effort = check("thinking", "gemini-4-hydrogen | On (high)", "gemini-4-hydrogen | On (low)");
    expect(effort.values[hydrogen]!.default_effort!.status).toBe("differs");
    expect(effort.values[neon]!.default_effort!.status).toBe("confirmed");
    expect(check(neon, "<th>\n\n`gemini-4-neon`", "<th>\n\n`gemini-4-carbon`").pages[neon]!.status).toBe("unreadable");
  });

  it("never confirms an ambiguous table, a changed control quote, a challenge, or an unfetched page", () => {
    for (const [from, to] of [
      ["$4.00", "$4.00 or more"],
      ["Paid Tier, per 1M", "Paid Tier, per 1K"],
      ["\n\nBatch\n\n", "\n\nFlex\n\n"],
      ["per 1,000 search queries", "per 1,000 grounded prompts"],
      ["per 1,000 search queries", "per 1,000 requests"],
    ] as const) {
      const result = check("pricing", from, to);
      expect(result.values[carbon]!.price!.status).toBe("unreadable");
      expect(applyDocsCheck(file, carbon, file.models[carbon]!, result).withdrawn).toEqual([]);
      expect(result.pages[neon]!.status).toBe("unchecked");
    }
    expect(check("caching", "Batch jobs are not part", "Batch jobs are part").pages.caching!.status).toBe("unreadable");
    expect(check(carbon, "65,536 (default synchronous)", "65,536 (streaming only)").pages[carbon]!.unreadable[0]!.control).toBe("limit.output");
    expect(check(neon, "# Gemini 4 Neon", "<title>Just a moment...</title>").pages[neon]!.outcome).toBe("fetch_failed");
  });

  // Each edit breaks the layout of one price section and leaves its amounts. Nothing may be read from it, so the price
  // stays as authored, and the other sections still confirm.
  const table = "<table>\n<thead>\n<tr>\n<th>\n\nFeature\n\n</th>";
  const note = "> **Note:**\n>\n> Preview prices.\n\n";
  it.each<[string, string, string, string?]>([
    ["a tab named twice", "\n\nBatch\n\n", "\n\nStandard\n\n"],
    ["a tab with another name", "\n\nBatch\n\n", "\n\nBulk\n\n"],
    ["a table without a name", "\n\nBatch\n\n", "\n\n"],
    ["a table above the first tab", "\n\nStandard\n\n", "\n\n" + table + "\n</tr>\n</thead>\n</table>\n\nStandard\n\n"],
    ["a tab without a table", "\n\nBatch\n\n", "\n\nScale\n\nBatch\n\n"],
    ["a tab name inside a paragraph", "\n\nBatch\n\n", "\n\nBatch\nwithin 24 hours\n\n"],
    ["a tab name in a sentence", "\n\nBatch\n\n", "\n\nBatch prices.\n\n"],
    ["a paragraph between a tab and its table", "\n\nBatch\n\n", "\n\nBatch\n\nResults within 24 hours.\n\n"],
    ["a callout between a tab and its table", "\n\nStandard\n\n", "\n\nStandard\n\n" + note],
    ["a table tag with an attribute", table, table.replace("<table>", '<table class="prices">')],
    ["a table in another shape between two tabs", "\n\nBatch\n\n", '\n\n<table class="eu">\n<tr>\n<td>\n\nInput price\n\n</td>\n</tr>\n</table>\n\nBatch\n\n'],
    ["a second table under the Contributor tab", "\n\nContributor\n\n", "\n\nContributor\n\n" + note + table + "\n</tr>\n</thead>\n</table>\n\n", neon],
  ])("reads no price from a section with %s", (_name, from, to, id = carbon) => {
    const inSection = (body: string) => {
      const start = body.indexOf("{#" + id + "}"), end = body.indexOf("\n## ", start);
      const section = body.slice(start, end);
      expect(section).toContain(from);
      return body.slice(0, start) + section.replace(from, to) + body.slice(end);
    };
    const pricing = fixtures.pricing!;
    const result = checkGoogleDocsSet({ file, today, fetched: { pricing: { ...pricing, body: inSection(pricing.body) } } });
    expect(result.pages.pricing).toMatchObject({
      differences: [], unreadable: [{ target: id + "#price", reason: "missing or ambiguous " + id + " model and service tiers" }],
    });
    expect(applyDocsCheck(file, id, file.models[id]!, result).withdrawn).toEqual([]);
    expect(result.values["gemini-transcribe-1"]!.price!.status).toBe("confirmed");
  });

  const inputRow = "<tr>\n<th>\n\nInput price\n\n</th>\n<th>\n\nNot available\n\n</th>\n<th>\n\n$4.00\n\n</th>\n</tr>\n";
  const standard = ["input", "output", "cache_read", "web_search_per_1000"];
  it.each<[string, string, string, string[]?]>([
    ["a cell spanning columns", inputRow, inputRow.replace("<th>\n\nNot", '<th colspan="2">\n\nNot')],
    ["a row short of a cell", inputRow, inputRow.replace("<th>\n\nNot available\n\n</th>\n", "")],
    ["a row with a cell too many", inputRow, inputRow.replace("</tr>", "<th>\n\n$5.00\n\n</th>\n</tr>")],
    ["an empty cell", inputRow, inputRow.replace("Not available", "")],
    ["a cell left open", inputRow, inputRow.replace("$4.00\n\n</th>", "$4.00\n")],
    ["text between two rows", inputRow, inputRow + "Until January 12, 2027:\n"],
    ["a header row among the prices", inputRow, inputRow + inputRow.replace("Input price", "Prompts over 200k tokens")],
    ["a table inside a cell", inputRow, inputRow.replace("$4.00", "<table>\n<tr>\n<td>\n\n$4.00\n\n</td>\n</tr>")],
    ["its columns in another order", "Free Tier\n\n</th>\n<th>\n\nPaid Tier, per 1M tokens in USD", "Paid Tier, per 1M tokens in USD\n\n</th>\n<th>\n\nFree Tier"],
    ["no header", "<thead>\n<tr>\n<th>\n\nFeature\n\n</th>\n<th>\n\nFree Tier\n\n</th>\n<th>\n\nPaid Tier, per 1M tokens in USD\n\n</th>\n</tr>\n</thead>\n", ""],
    ["two input prices", inputRow, inputRow + inputRow.replaceAll("th>", "td>"), ["input"]],
    ["two amounts in a cell", "$4.00", "~~$5.00~~ $4.00", ["input"]],
  ])("reads nothing it would have to guess from a price table with %s", (_name, from, to, fields = standard) => {
    const result = check("pricing", from, to);
    expect(result.pages.pricing).toMatchObject({
      differences: [], unreadable: fields.map((field) => ({ target: carbon + "#price", reason: "missing or ambiguous " + carbon + " standard." + field })),
    });
    expect(applyDocsCheck(file, carbon, file.models[carbon]!, result).withdrawn).toEqual([]);
    expect(result.values[neon]!.price!.status).not.toBe("differs");
    expect(result.values["gemini-transcribe-1"]!.price!.status).toBe("confirmed");
  });

  const limits = "**Context window (unified input and output token limit)**\n1,048,576\n\n**Max output**\n65,536";
  it.each<[string, string, string, string[]?]>([
    ["no section id", "## gemini-4-neon {#gemini-4-neon}", "## gemini-4-neon"],
    ["the id in Markdoc", "{#gemini-4-neon}", '{% id="gemini-4-neon" %}'],
    ["a second table", "## Pricing {#pricing}", "<table>\n</table>\n\n## Pricing {#pricing}"],
    ["an attribute on its table", "<table>", '<table class="model">'],
    ["two rows of limits", "<tr>\n<td>\n\nCapabilities\n\n</td>", "<tr>\n<td>\n\nLimits\n\n</td>\n<td>\n\n" + limits + "\n\n</td>\n</tr>\n<tr>\n<td>\n\nCapabilities\n\n</td>"],
    ["a limit apart from its size", "**Max output**\n65,536", "**Max output**\n\n65,536", ["max_output"]],
    ["two sizes under one limit", "**Max output**\n65,536", "**Max output**\n65,536\n131,072", ["max_output"]],
    ["a limit named twice", "**Max output**\n65,536", "**Max output**\n65,536\n\n**Max output**\n131,072", ["max_output"]],
  ])("reads no limit from a model page with %s", (_name, from, to, fields = ["input_window", "max_output"]) => {
    const result = check(neon, from, to);
    expect(result.pages[neon]).toMatchObject({
      differences: [], unreadable: fields.map((field) => ({ target: neon + "#" + field, reason: "missing or ambiguous " + neon + " " + field })),
    });
  });
});

describe("Gemini docs beside hand corrections", () => {
  it("keeps the existing corrections, blanks and unsupported billing shapes unchanged", () => {
    const result = resolved();
    expect(result.issues.filter((i) => i.level === "error" || i.code.startsWith("provider-docs"))).toEqual([
      expect.objectContaining({ level: "warning", code: "provider-docs-differs", target: "google/gemini-4-live-translate#safe.max_output" }),
    ]);
    const model = (id: string) => ext(result.catalog.google!.models[id]!);
    for (const [id, record] of Object.entries(file.models)) {
      const entry = model(id);
      expect(entry.safe.input_window.source, id).toBe("provider-docs");
      expect(entry.safe.price.source, id).toBe(record.price ? "provider-docs" : upstream.models[id]!.cost ? "models.dev" : null);
      if (record.limits!.max_output) expect(entry.safe.max_output.source, id).toBe("provider-docs");
      if (record.effort) expect(entry.effort.default_from?.source, id).toBe("provider-docs");
    }
    for (const id of [carbon, neon, hydrogen, "gemini-helium"]) {
      const entry = model(id);
      expect(entry.cache.documented.modes.explicit.support).toBe("unsupported");
      expect(entry.request_controls.items.find((control) => control.id === "cache.retention")?.support).toBe("unsupported");
      expect(entry.safe.cache_short.value).toBeNull();
      expect(entry.safe.cache_long.value).toBeNull();
    }
    expect(model(carbon).safe.max_output).toMatchObject({ source: "provider-docs", value: 65536 });
    expect(model("gemini-4-live-translate").safe.max_output).toMatchObject({ source: "provider-docs", value: 32768 });
    expect(model("gemini-decision-1").safe.max_output).toMatchObject({ source: "models.dev", value: 1 });
    expect(model("gemini-decision-2").safe.input_window).toMatchObject({ source: "provider-docs", value: 262144 });
    expect(model("gemini-decision-2").safe.max_output).toMatchObject({ source: "models.dev", value: 1 });
    expect(model("gemini-decision-2").safe.price.source).toBe("provider-docs");
    expect(model("lyria-4").safe.input_window).toMatchObject({ source: "provider-docs", value: 1048576 });
    expect(model("lyria-4").safe.max_output).toMatchObject({ source: "provider-docs", value: 65536 });
    expect(model("lyria-4").safe.price.source).toBeNull();
    expect(model("gemini-live-1").safe.input_window).toMatchObject({ source: "provider-docs", value: 131072 });
    expect(model("gemini-live-1").safe.max_output).toMatchObject({ source: "provider-docs", value: 65536 });
    expect(model("gemini-live-1").safe.price.source).toBe("models.dev");
    expect(model("gemini-live-1").effort).toMatchObject({ default: "minimal", default_from: { source: "provider-docs" } });
    expect(model("gemini-omni-1.2-flash").safe.cache_short.unknown_reason?.kind).toBe("not_published");
  });

  it("overrides google-vertex/gemini-4-live-translate max_output to 32,768 from Vertex AI docs", () => {
    const vertexUpstream = JSON.parse(read("data/upstream/providers/google-vertex.json")) as UpstreamCatalog[string];
    const vertexOverrides = OverrideFile.parse(yaml(read("data/authored/overrides/google-vertex.yaml")));
    const result = resolve({
      upstream: { "google-vertex": structuredClone(vertexUpstream) }, additions: [], overrides: [vertexOverrides], catalogRules,
      access: { default: "api", default_basis: "test", patterns: [], providers: {} }, routes: {},
      upstreamDate: "2026-12-11",
    });
    const entry = result.catalog["google-vertex"]!.models["gemini-4-live-translate"]!;
    expect(entry.limit).toEqual({ context: 16384, output: 32768 });
    expect(ext(entry).safe.input_window).toMatchObject({ source: "models.dev", value: 16384 });
    expect(ext(entry).safe.max_output).toMatchObject({ source: "providers.dev", value: 32768 });
  });

  it("only lets the named disjoint corrections coexist and fails closed on overlap, extra fields or a pricing declaration", () => {
    const blocked = (docs: ProviderDocsFile, rules = overrides) => {
      const result = resolved(docs, rules);
      expect(result.issues.some((i) => i.code === "provider-docs-not-applied" && i.target === "google/" + carbon)).toBe(true);
      const noDocs = resolved({ ...docs, models: {} }, rules);
      expect(result.catalog.google!.models[carbon]).toEqual(noDocs.catalog.google!.models[carbon]);
    };
    const noException = structuredClone(file);
    delete noException.models[carbon]!.retain_overrides;
    blocked(noException);
    const overlap = structuredClone(file);
    overlap.models[carbon]!.cache = { page: "caching" };
    expect(ProviderDocsFile.safeParse(overlap).success).toBe(false);
    blocked(overlap);
    for (const extra of [
      { set: { release_date: "2026-09-10" } },
      { set: { capabilities: { cache: { explicit: false, implicit: { min_tokens: 100 } } } } },
      { set: { limit: { output: 65536 } } },
      { pricing: { coverage: "unknown", billing: "unknown", reference_ref: null, rule_order: null, rules: null, unparsed: [], evidence: [] } },
    ]) {
      const correction = { models: [carbon], reason: "A second correction.", evidence: overrides.rules[0]!.evidence, ...extra };
      blocked(file, OverrideFile.parse({ ...overrides, rules: [...overrides.rules, correction] }));
    }
  });
});
