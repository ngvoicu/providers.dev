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
const today = "2026-12-12";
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
    expect(Object.keys(result.pages)).toHaveLength(13);
    for (const [id, page] of Object.entries(result.pages)) {
      expect(page, id).toMatchObject({ status: "confirmed", confirmed: today, unreadable: [], differences: [], warnings: [] });
      expect(page.matched_facts, id).toBe(page.total_facts);
      expect(page.total_facts).toBeGreaterThan(0);
    }
    expect(result.pages.pricing!.matched_facts).toBe(57);
    for (const [id, record] of Object.entries(file.models)) {
      const expected = ["input_window", ...(record.limits?.max_output ? ["max_output"] : []),
        ...(record.effort ? ["default_effort"] : []), ...(record.price ? ["price"] : [])];
      expect(Object.keys(result.values[id]!).sort(), id).toEqual(expected.sort());
      expect(Object.values(result.values[id]!).every((v) => v.status === "confirmed"), id).toBe(true);
    }
  });

  it("compiles all six prices exactly, including audio, service tiers, and the dated non-batch write", () => {
    const priced = Object.entries(file.models).filter(([, record]) => record.price);
    expect(priced).toHaveLength(6);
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
    const output = check(neon, "**Max output** 65,536", "**Max output** 32,768");
    expect(output.values[neon]).toMatchObject({ input_window: { status: "confirmed" }, max_output: { status: "differs" } });
    expect(applyDocsCheck(file, neon, file.models[neon]!, output).record.limits).toEqual({ page: neon, context_window: 1048576 });
    const effort = check("thinking", "gemini-4-hydrogen | On (high)", "gemini-4-hydrogen | On (low)");
    expect(effort.values[hydrogen]!.default_effort!.status).toBe("differs");
    expect(effort.values[neon]!.default_effort!.status).toBe("confirmed");
    expect(check(neon, "  * `gemini-4-neon`", "  * `gemini-4-carbon`").pages[neon]!.status).toBe("unreadable");
  });

  it("never confirms an ambiguous table, a changed control quote, a challenge, or an unfetched page", () => {
    for (const [from, to] of [["$4.00", "$4.00 or more"], ["Paid Tier, per 1M", "Paid Tier, per 1K"], ["title=\"Batch\"", "title=\"Flex\""]] as const) {
      const result = check("pricing", from, to);
      expect(result.values[carbon]!.price!.status).toBe("unreadable");
      expect(applyDocsCheck(file, carbon, file.models[carbon]!, result).withdrawn).toEqual([]);
      expect(result.pages[neon]!.status).toBe("unchecked");
    }
    expect(check("caching", "Batch jobs are not part", "Batch jobs are part").pages.caching!.status).toBe("unreadable");
    expect(check(carbon, "65,536 (default synchronous)", "65,536 (streaming only)").pages[carbon]!.unreadable[0]!.control).toBe("limit.output");
    expect(check(neon, "# Gemini 4 Neon", "<title>Just a moment...</title>").pages[neon]!.outcome).toBe("fetch_failed");
  });
});

describe("Gemini docs beside hand corrections", () => {
  it("keeps the existing corrections, blanks and unsupported billing shapes unchanged", () => {
    const result = resolved();
    expect(result.issues.filter((i) => i.level === "error" || i.code.startsWith("provider-docs"))).toEqual([]);
    const model = (id: string) => ext(result.catalog.google!.models[id]!);
    for (const [id, record] of Object.entries(file.models)) {
      const entry = model(id);
      expect(entry.safe.input_window.source, id).toBe("provider-docs");
      expect(entry.safe.price.source, id).toBe(record.price ? "provider-docs" : "models.dev");
      if (record.limits!.max_output) expect(entry.safe.max_output.source, id).toBe("provider-docs");
      if (record.effort) expect(entry.effort.default_from?.source, id).toBe("provider-docs");
    }
    for (const id of [carbon, neon, hydrogen]) {
      const entry = model(id);
      expect(entry.cache.documented.modes.explicit.support).toBe("unsupported");
      expect(entry.request_controls.items.find((control) => control.id === "cache.retention")?.support).toBe("unsupported");
      expect(entry.safe.cache_short.value).toBeNull();
      expect(entry.safe.cache_long.value).toBeNull();
    }
    expect(model(carbon).safe.max_output).toMatchObject({ source: "providers.dev", value: 65536 });
    expect(model("gemini-4-live-translate").safe.max_output).toMatchObject({ source: "models.dev", value: 16384 });
    expect(model("gemini-decision-1").safe.max_output).toMatchObject({ source: "models.dev", value: 1 });
    expect(model("gemini-omni-1.2-flash").safe.cache_short.unknown_reason?.kind).toBe("not_published");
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
    overlap.models[carbon]!.limits!.max_output = 100;
    expect(ProviderDocsFile.safeParse(overlap).success).toBe(false);
    blocked(overlap);
    for (const extra of [
      { set: { release_date: "2026-09-10" } },
      { set: { capabilities: { cache: { explicit: false, implicit: { min_tokens: 100 } } } } },
      { set: { limit: { output: 65536, context: 12345 } } },
      { pricing: { coverage: "unknown", billing: "unknown", reference_ref: null, rule_order: null, rules: null, unparsed: [], evidence: [] } },
    ]) {
      const correction = { models: [carbon], reason: "A second correction.", evidence: overrides.rules[0]!.evidence, ...extra };
      blocked(file, OverrideFile.parse({ ...overrides, rules: [...overrides.rules, correction] }));
    }
  });
});
