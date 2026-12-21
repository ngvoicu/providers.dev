// The provider's own documentation as a source (src/core/provider-docs.ts, docs/design/provider-docs-source.md):
// the file data/authored/provider-docs/anthropic.yaml against the saved copies of Anthropic's pages, value by value
// and quote by quote; docsCost, which turns a record's price into models.dev's cost shape or refuses it; and the
// source's place among the others in resolve().
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { docsCost, parseDocsYaml, ProviderDocsFile, pageText, type DocsRecord } from "../src/core/provider-docs.ts";
import { checkAnthropicPage } from "../src/core/provider-docs/anthropic.ts";
import { resolve, type ResolveInput } from "../src/core/resolve.ts";
import { ext, type AccessRules, type Catalog, type UpstreamCatalog } from "../src/core/schema.ts";
import { sourceName } from "../src/core/safe-view.ts";
import { ROOT } from "./helpers.ts";

const FIXTURES = join(ROOT, "tests/fixtures/provider-docs/anthropic");
const file = ProviderDocsFile.parse(parseDocsYaml(readFileSync(join(ROOT, "data/authored/provider-docs/anthropic.yaml"), "utf8")));
/** A saved page, by the file's page id: the model pages are saved under their model's slug. */
const page = (id: string): string => readFileSync(join(FIXTURES, `${id}.md`), "utf8");
const words = (text: string): string => pageText(text).replace(/\s+/g, " ");

/** The rows of the first table under a heading of the page, each as its cells. */
function table(markdown: string, heading: string): string[][] {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => line.replace(/^#+\s*/, "") === heading && line.startsWith("#"));
  expect(start, `the heading "${heading}"`).toBeGreaterThanOrEqual(0);
  const rows: string[][] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("#")) break;
    if (!line.startsWith("|")) {
      if (rows.length > 0) break;
      continue;
    }
    if (/^\|\s*:?-/.test(line)) continue;
    rows.push(line.slice(1, -1).split("|").map((cell) => cell.trim()));
  }
  return rows;
}
/** A price cell as the page writes it: "$4 / MTok", "$0.20 / MTok<sup>2</sup>", "$16 USD / MTok". Nothing else reads. */
const dollars = (cell: string): number => {
  const match = /^\$(\d+(?:\.\d+)?)(?: USD)? \/ MTok(?:<sup>\d+<\/sup>)?$/.exec(cell);
  expect(match, `a price cell: ${cell}`).not.toBeNull();
  return Number(match![1]);
};
/** The table's row of a model: its name, or its name with the prompt size the row is for. */
function rowOf(rows: string[][], record: DocsRecord, size: { prompt_up_to?: number; prompt_over?: number }): string[] {
  const name = size.prompt_up_to !== undefined ? `${record.row} (for prompts up to ${size.prompt_up_to.toLocaleString("en-US")} tokens)` : size.prompt_over !== undefined ? `${record.row} (for prompts over ${size.prompt_over.toLocaleString("en-US")} tokens)` : record.row;
  const found = rows.filter((row) => row[0] === name);
  expect(found, `one row "${name}"`).toHaveLength(1);
  return found[0]!;
}
const tokens = (value: number): string => (value % 1000000 === 0 ? `${value / 1000000}M tokens` : `${value / 1000}K tokens`);

describe("data/authored/provider-docs/anthropic.yaml against Anthropic's pages", () => {
  const pricing = page("pricing");
  const models = Object.entries(file.models);

  it("has a record for each of the six Anthropic entries, each with its own page", () => {
    expect(models.map(([id]) => id).sort()).toEqual(["claude-fable-5-2", "claude-haiku-5-5", "claude-opus-5-5", "claude-opus-5-6", "claude-sonnet-5-5", "claude-sonnet-5-6"]);
    for (const [id, record] of models) expect(record.limits?.page).toBe(id.replace(/^claude-/, ""));
  });

  it("names each page by the address the page gives itself and records its review date", () => {
    const updated = new Set(["pricing", "effort", "thinking", "prompt-caching", "opus-5-6", "sonnet-5-6"]);
    for (const [id, item] of Object.entries(file.pages)) {
      expect(page(id)).toContain(`url: ${item.url}\n`);
      expect(item.read).toBe(updated.has(id) ? "2026-12-21" : "2026-12-02");
    }
  });

  it("states each model's id, context window and maximum output as its own page does", () => {
    for (const [id, record] of models) {
      const text = words(page(record.limits!.page));
      expect(text).toContain(`| Claude API | \`${id}\` |`);
      expect(text).toContain(`| Context window | ${tokens(record.limits!.context_window!)} |`);
      expect(text).toContain(`| Max output | ${tokens(record.limits!.max_output!)} |`);
    }
  });

  it("states the price rows of the pricing page's Model pricing table, cell for cell", () => {
    const rows = table(pricing, "Model pricing");
    expect(rows[0]).toEqual(["Model", "Base input tokens", "5m cache writes", "1h cache writes", "Cache hits and refreshes", "Output tokens"]);
    for (const [, record] of models) {
      for (const row of record.price!.rows) {
        const cells = rowOf(rows, record, row);
        expect(cells.slice(1).map(dollars)).toEqual([row.input, row.cache_write_5m, row.cache_write_1h, row.cache_read, row.output].map(Number));
      }
    }
  });

  it("states fast and batch prices only where they apply to the Claude API", () => {
    const fast = table(pricing, "Fast mode pricing");
    expect(fast[0]).toEqual(["Model", "Input", "Output"]);
    const batch = table(pricing, "Batch processing");
    expect(batch[0]).toEqual(["Model", "Batch input", "Batch output"]);
    for (const [, record] of models) {
      const price = record.price!;
      const fastRows = fast.filter((row) => row[0] === record.row);
      if (record.row === "Claude Opus 5.6") {
        expect(fastRows).toHaveLength(1);
        expect(pricing).toContain("For Claude Opus 5.6, these prices apply on Claude Models on Google Cloud (Anthropic managed).");
        expect(price.fast).toBeUndefined();
      } else if (price.fast) expect(fastRows.map((row) => row.slice(1).map(dollars))).toEqual([[Number(price.fast.input), Number(price.fast.output)]]);
      else expect(fastRows).toEqual([]);
      for (const row of price.batch!) expect(rowOf(batch, record, row).slice(1).map(dollars)).toEqual([Number(row.input), Number(row.output)]);
    }
  });

  it("keeps every quote word for word on its page, and each quote says the value it stands for", () => {
    for (const quote of file.quotes) expect(words(page(quote.page)), quote.text).toContain(quote.text.replace(/\s+/g, " "));
    const said = (states: string): string => file.quotes.filter((quote) => quote.states === states).map((quote) => quote.text.replace(/\s+/g, " ")).join(" ");
    for (const [, record] of models) {
      expect(said("us_only")).toContain(`${record.price!.us_only}x multiplier on all token pricing categories`);
      expect(said("web_search_per_1000")).toContain(`$${record.price!.web_search_per_1000} USD per 1,000 searches`);
      expect(said("min_tokens")).toMatch(new RegExp(`^\\| ${record.cache!.min_tokens} tokens \\| .*${record.row}\\b`));
      expect(said("max_breakpoints")).toContain(`up to ${record.cache!.max_breakpoints} cache breakpoints`);
      expect(record.cache!.default).toBe("5m");
      expect(said("default")).toContain("By default, the cache has a 5-minute lifetime.");
      expect(record.cache!.lifetimes).toEqual(["5m", "1h"]);
      expect(said("lifetimes")).toContain("5 minutes is too short, Anthropic also offers a 1-hour cache duration");
    }
  });

  it("states each model's default effort as the effort page's sentence of that model says it", () => {
    const quotes = file.quotes.filter((quote) => quote.states === "default_effort").map((quote) => quote.text.replace(/\s+/g, " "));
    expect(models.map(([id, record]) => [id, record.effort?.default])).toEqual([["claude-fable-5-2", "high"], ["claude-opus-5-6", "medium"], ["claude-opus-5-5", "medium"], ["claude-sonnet-5-6", "medium"], ["claude-sonnet-5-5", "high"], ["claude-haiku-5-5", "medium"]]);
    for (const [id, record] of models) {
      expect(record.effort!.page, id).toBe("effort");
      const own = quotes.filter((text) => text.startsWith(`${record.row} supports all five effort levels`));
      expect(own, id).toHaveLength(1);
      expect(own[0], id).toMatch(new RegExp(`\`${record.effort!.default}\` is the default|Start with \`${record.effort!.default}\`, the default|The API default is \`${record.effort!.default}\``));
    }
  });

  it("names every other model row of the pricing table under not_taken", () => {
    const named = new Set([...models.map(([, record]) => record.row), ...file.not_taken.flatMap((item) => item.rows)]);
    const rows = table(pricing, "Model pricing").slice(1).map((row) => row[0]!.replace(/\s*\(.*$/, ""));
    expect(rows.filter((row) => !named.has(row))).toEqual([]);
  });
});

describe("docsCost: a record's price as models.dev's cost", () => {
  it("gives the cost models.dev records for each of the six entries, key for key", () => {
    const factors = (fast: boolean): unknown[] => [
      ...(fast ? [{ when: { service_tier: { equals: "fast" } }, factor: { text: 2 } }] : []),
      { when: { region: { equals: "us" } }, factor: { text: 1.1 } },
      { when: { batch: { equals: true } }, factor: { text: 0.5 } },
    ];
    const flat = (input: number, output: number, read: number, w5: number, w1: number, fast: boolean) => ({
      text: { input: { price: input, cache: { read, write: { "5m": w5, "1h": w1 } } }, output: { price: output } },
      multipliers: factors(fast),
      web_search: { price: 10 },
    });
    const expected: Record<string, unknown> = {
      "claude-fable-5-2": flat(8, 40, 0.2, 10, 16, true),
      "claude-opus-5-6": flat(4, 20, 0.2, 5, 8, false),
      "claude-sonnet-5-6": flat(2, 10, 0.1, 2.5, 4, false),
      "claude-opus-5-5": flat(4, 20, 0.2, 5, 8, true),
      "claude-sonnet-5-5": flat(2, 10, 0.1, 2.5, 4, false),
      "claude-haiku-5-5": {
        text: {
          input: { price: 0.1, cache: { read: 0.01, write: { "5m": 0.125, "1h": 0.2 } }, overrides: [{ when: { context: { gt: 100000 } }, price: 0.5, cache: { read: 0.05, write: { "5m": 0.625, "1h": 1 } } }] },
          output: { price: 0.5, overrides: [{ when: { context: { gt: 100000 } }, price: 2.5 }] },
        },
        multipliers: factors(false),
        web_search: { price: 10 },
      },
    };
    for (const [id, record] of Object.entries(file.models)) expect(JSON.stringify(docsCost(record.price!)), id).toBe(JSON.stringify({ cost: expected[id] }));
  });

  const base = { page: "pricing", rows: [{ input: "4", output: "20", cache_write_5m: "5", cache_write_1h: "8", cache_read: "0.2" }] };
  it("refuses a fast price that is not one factor of the base price", () => {
    expect(docsCost({ ...base, fast: { input: "8", output: "50" } })).toEqual({ error: "the fast price (8 / 50) is not one factor of the base price (4 / 20)" });
  });
  it("refuses batch prices that are not one factor, or not the price's rows", () => {
    expect(docsCost({ ...base, batch: [{ input: "2", output: "12" }] })).toMatchObject({ error: expect.stringContaining("not one factor") });
    expect(docsCost({ ...base, batch: [{ prompt_up_to: 100, input: "2", output: "10" }] })).toMatchObject({ error: expect.stringContaining("not the price's rows") });
  });
  it("refuses rows by size that do not join", () => {
    const row = base.rows[0]!;
    expect(docsCost({ page: "pricing", rows: [{ ...row, prompt_up_to: 100000 }, { ...row, prompt_over: 200000 }] })).toMatchObject({ error: expect.stringContaining("does not follow") });
    expect(docsCost({ page: "pricing", rows: [{ ...row, prompt_up_to: 100000 }] })).toMatchObject({ error: "the last price row has an upper size" });
  });
});

describe("the schema of a set", () => {
  const minimal = { id: "lab-docs", name: "Lab's documentation", providers: ["lab"], pages: { p: { url: "https://lab.example/pricing", read: "2026-12-02" } } };
  it("refuses a value without its page, a page without its date, and a sentence's value without its quote", () => {
    expect(ProviderDocsFile.safeParse({ ...minimal, models: { m: { row: "M", limits: { page: "q", context_window: 1 } } } }).success).toBe(false);
    expect(ProviderDocsFile.safeParse({ ...minimal, pages: { p: { url: "https://lab.example/pricing" } } }).success).toBe(false);
    const record = { row: "M", price: { page: "p", rows: base().rows, us_only: "1.1" } };
    expect(ProviderDocsFile.safeParse({ ...minimal, models: { m: record } }).success).toBe(false);
    expect(ProviderDocsFile.safeParse({ ...minimal, models: { m: record }, quotes: [{ page: "p", states: "us_only", text: "1.1x" }] }).success).toBe(true);
  });
  function base() {
    return { rows: [{ input: "1", output: "2", cache_write_5m: "1.25", cache_write_1h: "2", cache_read: "0.1" }] };
  }

  it("validates unrecorded keys, non-empty reasons, and disjointness from models", () => {
    const model = { row: "M", limits: { page: "p", context_window: 1000 } };
    expect(ProviderDocsFile.safeParse({ ...minimal, models: { m: model }, unrecorded: { "audio-1": "Non-chat audio table." } }).success).toBe(true);
    // Overlap between models and unrecorded fails schema validation.
    const overlap = ProviderDocsFile.safeParse({ ...minimal, models: { m: model }, unrecorded: { m: "Duplicate." } });
    expect(overlap.success).toBe(false);
    // Empty or whitespace-only reason fails.
    expect(ProviderDocsFile.safeParse({ ...minimal, unrecorded: { "audio-1": "" } }).success).toBe(false);
    expect(ProviderDocsFile.safeParse({ ...minimal, unrecorded: { "audio-1": "   " } }).success).toBe(false);
    // Empty or padded model key fails.
    expect(ProviderDocsFile.safeParse({ ...minimal, unrecorded: { "": "Empty key." } }).success).toBe(false);
    expect(ProviderDocsFile.safeParse({ ...minimal, unrecorded: { " audio-1 ": "Padded key." } }).success).toBe(false);
  });

  it("keeps anthropic-docs PriceRow cache columns required in schema and live-page reader", () => {
    const anthropicMeta = { id: "anthropic-docs", name: "Anthropic's documentation", providers: ["anthropic"], pages: minimal.pages };
    expect(
      ProviderDocsFile.safeParse({
        ...anthropicMeta,
        models: { c: { row: "Claude", price: { page: "p", rows: [{ input: "4", output: "20" }] } } },
      }).success,
    ).toBe(false);
    expect(
      ProviderDocsFile.safeParse({
        ...anthropicMeta,
        models: { c: { row: "Claude", price: { page: "p", rows: [{ input: "4", output: "20", cache_write_5m: "5", cache_write_1h: "8" }] } } },
      }).success,
    ).toBe(false);
    expect(
      ProviderDocsFile.safeParse({
        ...anthropicMeta,
        models: { c: { row: "Claude", price: { page: "p", rows: [{ input: "4", output: "20", cache_read: "0.2", cache_write: { "5m": "5", "1h": "8" } }] } } },
      }).success,
    ).toBe(true);

    // Direct reader call with an unvalidated row omitting cache columns reports unreadable rather than skipping them.
    const unvalidated = {
      ...file,
      models: {
        "claude-opus-5-5": {
          ...file.models["claude-opus-5-5"]!,
          price: { page: "pricing", rows: [{ input: "4", output: "20" }] },
        },
      },
    };
    const checked = checkAnthropicPage({
      file: unvalidated,
      pageId: "pricing",
      fetched: {
        ok: true,
        fetchUrl: `${file.pages.pricing!.url}.md`,
        finalUrl: `${file.pages.pricing!.url}.md`,
        redirected: false,
        httpStatus: 200,
        contentType: "text/markdown",
        format: "markdown",
        body: page("pricing"),
      },
      today: "2026-12-07",
      values: {},
    });
    expect(checked.status).toBe("unreadable");
    expect(checked.unreadable.map((u) => u.target)).toEqual(
      expect.arrayContaining([
        "claude-opus-5-5#price.cache_write_5m",
        "claude-opus-5-5#price.cache_write_1h",
        "claude-opus-5-5#price.cache_read",
      ]),
    );
  });

  it("rejects duplicate unbounded, overlapping, or inverted service_tiers date windows for the same tier", () => {
    const tierRow = { input: "16", output: "80" };
    const datedQuotes = [{ page: "p", states: "tier_schedule" as const, text: "Schedule quote." }];
    const withTiers = (service_tiers: unknown[], quotes = datedQuotes) =>
      ProviderDocsFile.safeParse({
        ...minimal,
        quotes,
        models: { m: { row: "M", price: { page: "p", rows: base().rows, service_tiers } } },
      });

    // Two unbounded entries for the same tier would compound multipliers.
    expect(withTiers([{ tier: "ultrafast", rows: [tierRow] }, { tier: "ultrafast", rows: [tierRow] }], []).success).toBe(false);
    // One unbounded and one bounded entry for the same tier overlap.
    expect(withTiers([{ tier: "ultrafast", rows: [tierRow] }, { tier: "ultrafast", from: "2027-03-01", rows: [tierRow] }]).success).toBe(false);
    // Two overlapping dated windows fail.
    expect(withTiers([{ tier: "ultrafast", before: "2027-03-02", rows: [tierRow] }, { tier: "ultrafast", from: "2027-03-01", rows: [tierRow] }]).success).toBe(false);
    // Inverted window (from >= before) fails.
    expect(withTiers([{ tier: "ultrafast", from: "2027-03-01", before: "2027-03-01", rows: [tierRow] }]).success).toBe(false);
    // Adjacent half-open windows [−∞, 2027-03-01) and [2027-03-01, +∞) pass, as do distinct unbounded tiers.
    expect(withTiers([{ tier: "ultrafast", before: "2027-03-01", rows: [tierRow] }, { tier: "ultrafast", from: "2027-03-01", rows: [tierRow] }]).success).toBe(true);
    expect(withTiers([{ tier: "priority", rows: [tierRow] }, { tier: "ultrafast", rows: [tierRow] }], []).success).toBe(true);
  });

  it("rejects non-existent calendar dates in service_tiers bounds without Date rollover", () => {
    const tierRow = { input: "16", output: "80" };
    const datedQuotes = [{ page: "p", states: "tier_schedule" as const, text: "Schedule quote." }];
    const withBound = (bound: { from?: string; before?: string }) =>
      ProviderDocsFile.safeParse({
        ...minimal,
        quotes: datedQuotes,
        models: { m: { row: "M", price: { page: "p", rows: base().rows, service_tiers: [{ tier: "ultrafast", ...bound, rows: [tierRow] }] } } },
      });

    for (const valid of ["2027-03-01", "2028-02-29", "2028-02-29T23:59:59Z", "2027-04-30"]) {
      expect(withBound({ from: valid }).success, `from=${valid}`).toBe(true);
      expect(withBound({ before: valid }).success, `before=${valid}`).toBe(true);
    }
    for (const invalid of ["2027-02-29", "2027-02-30", "2027-02-30T12:00:00Z", "2027-04-31", "2027-13-01"]) {
      expect(withBound({ from: invalid }).success, `from=${invalid}`).toBe(false);
      expect(withBound({ before: invalid }).success, `before=${invalid}`).toBe(false);
    }
  });
});

describe("the source provider-docs in the safe values", () => {
  const access: AccessRules = { default: "api", default_basis: "default", patterns: [{ match: "-login$", access: "subscription", basis: "by name" }], providers: {} };
  const cost = (input: number, output: number) => ({ text: { input: { price: input, cache: { read: input / 10, write: { "5m": input * 1.25, "1h": input * 2 } } }, output: { price: output } } });
  const upstream = (): UpstreamCatalog => ({
    lab: { id: "lab", name: "Lab", models: { m: { id: "m", name: "M", limit: { context: 200000, output: 64000 }, cost: cost(4, 20) }, n: { id: "n", name: "N", limit: { context: 100000, output: 8000 }, cost: cost(1, 5) } } },
    reseller: { id: "reseller", name: "Reseller", models: { m: { id: "m", name: "M", canonical_id: "lab/m", limit: { context: 200000, output: 64000 }, cost: cost(4, 20) } } },
    "lab-login": { id: "lab-login", name: "Lab login", models: { m: { id: "m", name: "M", canonical_id: "lab/m", limit: { context: 200000, output: 64000 } } } },
  });
  const docs = ProviderDocsFile.parse({
    id: "lab-docs",
    name: "Lab's documentation",
    providers: ["lab"],
    pages: { pricing: { url: "https://lab.example/pricing", read: "2026-12-02" }, m: { url: "https://lab.example/m", read: "2026-12-01" } },
    // The page states a larger window and another input price than models.dev: the documentation's values are the safe values.
    models: { m: { row: "M", limits: { page: "m", context_window: 400000, max_output: 64000 }, price: { page: "pricing", rows: [{ input: "5", output: "20", cache_write_5m: "5", cache_write_1h: "8", cache_read: "0.4" }] } } },
  });
  const input = (more: Partial<ResolveInput> = {}): ResolveInput => ({ upstream: upstream(), additions: [], overrides: [], access, routes: {}, upstreamDate: "2026-12-01", providerDocs: [docs], ...more });
  const entry = (catalog: Catalog, ref: string) => {
    const at = ref.indexOf("/");
    return ext(catalog[ref.slice(0, at)]!.models[ref.slice(at + 1)]!);
  };
  const { catalog, issues } = resolve(input());

  it("stands between providers.dev and models.dev, with its page and the day it was read", () => {
    const safe = entry(catalog, "lab/m").safe;
    expect(safe.input_window).toMatchObject({ value: 400000, source: "provider-docs", date: "2026-12-01", agreement: "differ" });
    expect(safe.input_window.sources.map((item) => [item.source, item.value, item.evidence_url])).toEqual([["provider-docs", 400000, "https://lab.example/m"], ["models.dev", 200000, null]]);
    expect(safe.max_output).toMatchObject({ value: 64000, source: "provider-docs", agreement: "agree" });
    expect(safe.price).toMatchObject({ source: "provider-docs", date: "2026-12-02", agreement: "differ", differs: ["input"] });
    expect(entry(catalog, "lab/m").limits.input_window).toMatchObject({ tokens: 400000, basis: "documented", source: "provider-docs", documented_source: "models.dev" });
  });

  it("makes pricing the documented price, with the pricing page as its one evidence item, and leaves the entry's own fields alone", () => {
    const record = entry(catalog, "lab/m");
    expect(record.pricing.rules?.find((rule) => rule.meter === "text.input" && rule.when === null)?.amount).toBe(5);
    expect(record.pricing.evidence).toEqual([{ kind: "documented", url: "https://lab.example/pricing", date: "2026-12-02", note: expect.stringContaining("Lab's documentation") }]);
    expect(catalog.lab!.models.m!.limit).toEqual({ context: 200000, output: 64000 });
    expect(record.provenance).toEqual([]);
  });

  it("gives a subscription entry the documented price of the API entry it refers to, and no limit; a reseller nothing", () => {
    const login = entry(catalog, "lab-login/m");
    expect(login.safe.price.source).toBe("provider-docs");
    expect(login.pricing).toMatchObject({ billing: "reference", reference_ref: "lab/m" });
    expect(login.safe.input_window.sources.some((item) => item.source === "provider-docs")).toBe(false);
    const reseller = entry(catalog, "reseller/m");
    for (const quantity of ["input_window", "max_output", "price"] as const) expect(reseller.safe[quantity].sources.some((item) => item.source === "provider-docs")).toBe(false);
  });

  it("warns where the documentation and models.dev differ, and of an entry of its provider with no record", () => {
    const warned = issues.filter((issue) => issue.code.startsWith("provider-docs")).map((issue) => [issue.code, issue.target]);
    expect(warned).toEqual([
      ["provider-docs-unrecorded", "lab/n"],
      ["provider-docs-differs", "lab/m#safe.input_window"],
      ["provider-docs-differs", "lab/m#safe.price"],
      ["provider-docs-differs", "lab-login/m#safe.price"],
    ]);
  });

  it("suppresses provider-docs-unrecorded only for listed unrecorded ids, warns on new unlisted models, and notices stale entries", () => {
    const imported = upstream();
    imported.lab!.models.p = { id: "p", name: "P", limit: { context: 100000, output: 8000 }, cost: cost(1, 5) };
    const withUnrecorded = ProviderDocsFile.parse({
      ...docs,
      unrecorded: {
        n: "Non-chat pricing table; published from models.dev.",
        gone: "Delisted model no longer in catalog.",
      },
    });
    const made = resolve(input({ upstream: imported, providerDocs: [withUnrecorded] }));
    expect(made.issues.filter((issue) => issue.code === "provider-docs-unrecorded").map((issue) => issue.target)).toEqual(["lab/p"]);
    expect(made.issues.filter((issue) => issue.code === "provider-docs-unrecorded-orphan")).toEqual([
      {
        level: "notice",
        code: "provider-docs-unrecorded-orphan",
        target: "lab/gone",
        message: "lab-docs lists gone under unrecorded, and lab has no such entry. Remove it from unrecorded.",
      },
    ]);
  });

  it("changes nothing where it states what models.dev states, but whose statement it is", () => {
    const same = ProviderDocsFile.parse({ ...docs, models: { m: { row: "M", limits: { page: "m", context_window: 200000, max_output: 64000 }, price: { page: "pricing", rows: [{ input: "4", output: "20", cache_write_5m: "5", cache_write_1h: "8", cache_read: "0.4" }] } } } });
    const without = resolve(input({ providerDocs: [] })).catalog;
    const withDocs = resolve(input({ providerDocs: [same] })).catalog;
    const a = entry(without, "lab/m");
    const b = entry(withDocs, "lab/m");
    expect(b.safe.price).toMatchObject({ source: "provider-docs", agreement: "agree" });
    expect(b.pricing.rules).toEqual(a.pricing.rules);
    for (const quantity of ["input_window", "max_output", "price"] as const) expect(b.safe[quantity].sources.filter((item) => item.source !== "provider-docs")).toEqual(a.safe[quantity].sources);
  });

  it("states the default effort above models.dev, with its page and day, and warns where the two differ", () => {
    const pages = { ...docs.pages, effort: { url: "https://lab.example/effort", read: "2026-12-03" } };
    const quotes = [{ page: "effort", states: "default_effort" as const, text: "M defaults to high." }];
    const stated = (value: string) => ProviderDocsFile.parse({ ...docs, pages, quotes, models: { m: { ...docs.models.m!, effort: { page: "effort", default: value } } } });
    const imported = upstream();
    (imported.lab!.models.m as Record<string, unknown>).capabilities = { reasoning: { supported: true, effort: ["low", "high"], default: { type: "effort", value: "low" } } };
    const made = resolve(input({ upstream: imported, providerDocs: [stated("high")] }));
    expect(entry(made.catalog, "lab/m").effort).toEqual({ updates: null, default: "high", default_from: { source: "provider-docs", date: "2026-12-03", evidence_url: "https://lab.example/effort" }, apis: [] });
    // The entry itself keeps models.dev's capabilities; the build says that the two differ.
    expect((made.catalog.lab!.models.m!.capabilities as { reasoning: { default: unknown } }).reasoning.default).toEqual({ type: "effort", value: "low" });
    expect(made.issues.filter((issue) => issue.target === "lab/m#effort.default").map((issue) => issue.code)).toEqual(["provider-docs-differs"]);
    // The same value: the documentation's statement, no warning; a reseller gets nothing of it.
    const same = resolve(input({ upstream: imported, providerDocs: [stated("low")] }));
    expect(entry(same.catalog, "lab/m").effort.default_from?.source).toBe("provider-docs");
    expect(same.issues.some((issue) => issue.target === "lab/m#effort.default")).toBe(false);
    expect(entry(same.catalog, "reseller/m").effort.default).toBeNull();
    // A sentence's value needs its quote.
    expect(ProviderDocsFile.safeParse({ ...docs, pages, models: { m: { ...docs.models.m!, effort: { page: "effort", default: "high" } } } }).success).toBe(false);
  });

  it("fails the build on a price docsCost refuses, naming the model", () => {
    const bad = ProviderDocsFile.parse({ ...docs, models: { m: { row: "M", price: { page: "pricing", rows: base.rows, fast: { input: "8", output: "30" } } } } });
    const refused = resolve(input({ providerDocs: [bad] })).issues.filter((issue) => issue.level === "error");
    expect(refused.map((issue) => issue.code)).toEqual(["provider-docs-refused"]);
    expect(refused[0]!.target).toContain("#m");
  });
  const base = { rows: [{ input: "4", output: "20", cache_write_5m: "5", cache_write_1h: "8", cache_read: "0.4" }] };

  it("is named on a page by its set's name, and generically where the page does not know the set", () => {
    const sets = [{ name: "Lab's documentation", pages: [{ url: "https://lab.example/pricing" }] }];
    expect(sourceName("provider-docs", "https://lab.example/pricing", { docs: sets })).toBe("Lab's documentation");
    expect(sourceName("provider-docs", "https://lab.example/pricing", undefined)).toBe("The provider's documentation");
    expect(sourceName("models.dev", null, { docs: sets })).toBe("models.dev");
  });
});
