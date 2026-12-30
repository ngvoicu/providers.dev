// Introductory prices of imported entries (data/authored/introductory-prices.yaml, src/core/introductory.ts): a folded
// entry shows the price that follows the introductory one on any day; a dated rule the file does not name (a
// scheduled rise) stays; a named rule a later sync dropped or changed is not folded, and the build warns.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { foldIntroductory } from "../src/core/introductory.ts";
import { CACHE_AGES_S } from "../src/core/cache.ts";
import { buildIndex, summarize } from "../src/core/entries.ts";
import type { JsonObject } from "../src/core/merge.ts";
import { priceAt } from "../src/core/price-at.ts";
import { resolve, type ResolveInput } from "../src/core/resolve.ts";
import { ext, IntroductoryPrices, type AccessRules, type UpstreamCatalog } from "../src/core/schema.ts";
import { openapiHtml, type OpenApiDocument } from "../src/core/docs-view.ts";
import { openapi } from "../src/core/v3/openapi.ts";
import { priceWords } from "../src/core/page-meta.ts";
import { entryHtml } from "../src/core/render/entry.ts";
import { rowHtml } from "../src/core/render/row.ts";
import { ROOT, summaryOf } from "./helpers.ts";
import { pageText } from "./html-text.ts";

const access: AccessRules = { default: "api", default_basis: "default", patterns: [], providers: {} };
const DAYS = ["2026-11-15T12:00:00Z", "2026-11-30T23:59:59Z", "2026-12-01T00:00:00Z", "2026-12-31T12:00:00Z", "2027-01-01T00:00:00Z", "2027-03-01T00:00:00Z"].map((day) => Date.parse(day));

function upstream(): UpstreamCatalog {
  return {
    google: {
      id: "google", name: "Google", models: {
        argon: { id: "argon", name: "Argon", cost: {
          text: { input: { price: 2, cache: { read: 0.1 } }, output: { price: 10 } },
          audio: { input: { price: 2 } },
          multipliers: [
            { when: { service_tier: { equals: "priority" } }, factor: { text: 1.8 } },
            { when: { date: { gte: "2026-12-01" } }, factor: { text: 2, audio: 2 } },
          ],
        } },
      },
    },
    zen: { id: "zen", name: "Zen", models: { argon: { id: "argon", name: "Argon", cost: { text: { input: { price: 4 }, output: { price: 20 } }, multipliers: [{ when: { date: { lt: "2026-12-01" } }, factor: 0.5 }] } } } },
    gate: { id: "gate", name: "Gate", models: { flash: { id: "flash", name: "Flash", cost: { text: {
      input: { price: 0.75, cache: { read: 0.075 }, overrides: [{ when: { date: { gte: "2027-01-01" } }, price: 1.5, cache: { read: 0.15 } }] },
      output: { price: 3.75, overrides: [{ when: { date: { gte: "2027-01-01" } }, price: 7.5 }] },
    } } } } },
    bricks: { id: "bricks", name: "Bricks", models: { grok: { id: "grok", name: "Grok", cost: { text: { input: { price: 2 }, output: { price: 6 } }, multipliers: [{ when: { date: { gte: "2027-02-01" } }, factor: 1.25 }] } } } },
  } as unknown as UpstreamCatalog;
}

const folds = IntroductoryPrices.parse({
  folds: [
    { entry: "google/argon", date: "2026-11-15", when: { date: { gte: "2026-12-01" } }, factor: { text: 2, audio: 2 }, reason: "Introductory until November 30, 2026." },
    { entry: "zen/argon", date: "2026-11-15", when: { date: { lt: "2026-12-01" } }, factor: 0.5, reason: "Half price until November 30, 2026." },
    { entry: "gate/flash", date: "2026-11-15", when: { date: { gte: "2027-01-01" } }, sets: { text: { input: { price: 1.5, cache: { read: 0.15 } }, output: { price: 7.5 } } }, reason: "Introductory until December 31, 2026." },
  ],
});

const run = (catalog = upstream(), introductory = folds, upstreamDate = "2026-11-30") => resolve({ upstream: catalog, additions: [], overrides: [], access, routes: {}, upstreamDate, introductory } satisfies ResolveInput);
const pricingOf = (result: ReturnType<typeof run>, provider: string, model: string) => ext(result.catalog[provider]!.models[model]!).pricing;

describe("introductory prices of imported entries", () => {
  it("a folded entry shows the price after the date, on any day", () => {
    const result = run();
    expect(result.issues.filter((issue) => issue.code === "introductory-price-unmatched")).toEqual([]);
    const expected: [string, string, number, number][] = [["google", "argon", 4, 20], ["zen", "argon", 4, 20], ["gate", "flash", 1.5, 7.5]];
    for (const [provider, model, input, output] of expected) {
      const pricing = pricingOf(result, provider, model);
      expect(pricing.rules?.some((rule) => JSON.stringify(rule.when ?? null).includes("request.date"))).toBe(false);
      for (const day of DAYS) {
        expect(priceAt(pricing, "input", day)).toBe(input);
        expect(priceAt(pricing, "output", day)).toBe(output);
      }
    }
    // The cache read follows, and a rule of another kind stays as it was.
    const google = pricingOf(result, "google", "argon");
    expect(google.rules?.find((rule) => rule.meter === "text.cache_read")?.amount).toBe(0.2);
    expect(google.rules?.find((rule) => rule.meter === "audio.input")?.amount).toBe(4);
    expect(google.rules?.filter((rule) => rule.operation === "multiply").map((rule) => rule.amount)).toEqual([1.8]);
    expect(pricingOf(result, "gate", "flash").rules?.find((rule) => rule.meter === "text.cache_read")?.amount).toBe(0.15);
  });

  it("says once, in the entry's price evidence, which price is not shown and until when", () => {
    const pricing = pricingOf(run(), "google", "argon");
    const notes = pricing.evidence.map((item) => item.note).filter((note) => note?.includes("introductory"));
    expect(notes).toEqual(["models.dev gives this entry an introductory price, ending November 30, 2026; it is not shown: the entry shows the price that follows it, from December 1, 2026."]);
    expect(ext(run().catalog.google!.models.argon!).provenance).toEqual([expect.objectContaining({ path: "cost", op: "set", reason: "Introductory until November 30, 2026." })]);
  });

  it("keeps a folded entry verified on the fold review date when models.dev is reimported", () => {
    const firstImport = run(upstream(), folds, "2026-11-30");
    const laterImport = run(upstream(), folds, "2026-12-10");
    for (const result of [firstImport, laterImport]) {
      const extension = ext(result.catalog.google!.models.argon!);
      expect(extension.verified).toBe("2026-11-15");
      expect(extension.provenance[0]?.evidence).toEqual([expect.objectContaining({ date: "2026-11-15" })]);
    }
  });

  it("marks a folded entry stale after its review date", () => {
    const summary = summarize("google", run().catalog.google!.models.argon!, 0, "2026-12-10T00:00:00Z");
    expect(summary).toMatchObject({ origin: "modified", verified: "2026-11-15" });
    const row = rowHtml(summary, { today: { date: new Date("2027-02-15T00:00:00Z"), stale_after_days: 90 } });
    expect(row).toContain("2026-11-15 · stale");
  });

  it("is no disagreement with models.dev: the sign shows only where the prices still differ", () => {
    const correction = { provider: "bricks", rules: [{ models: ["grok"], set: { cost: { text: { input: { price: 3 } } } }, reason: "A real correction.", evidence: [{ kind: "documented" as const, url: "https://example.com/price", date: "2026-11-30" }] }] };
    const result = resolve({ upstream: upstream(), additions: [], overrides: [correction], access, routes: {}, upstreamDate: "2026-11-30", introductory: folds });
    for (const [provider, model] of [["google", "argon"], ["zen", "argon"], ["gate", "flash"]] as const) {
      const safe = ext(result.catalog[provider]!.models[model]!).safe;
      expect(safe.price.agreement, `${provider}/${model}`).not.toBe("differ");
      expect(safe.differing).not.toContain("price");
    }
    const corrected = ext(result.catalog.bricks!.models.grok!).safe;
    expect(corrected.price.agreement).toBe("differ");
    expect(corrected.differing).toContain("price");
    // A fold on an entry that providers.dev also corrects otherwise: the other correction still shows.
    const both = { provider: "google", rules: [{ models: ["argon"], set: { cost: { text: { output: { price: 30 } } } }, reason: "A real correction.", evidence: [{ kind: "documented" as const, url: "https://example.com/price", date: "2026-11-30" }] }] };
    const again = resolve({ upstream: upstream(), additions: [], overrides: [both], access, routes: {}, upstreamDate: "2026-11-30", introductory: folds });
    const price = ext(again.catalog.google!.models.argon!).safe.price;
    expect(price.agreement).toBe("differ");
    expect(price.differs).toContain("output");
    expect(price.differs).not.toContain("input");
  });

  it("keeps a dated rule the file does not name: a scheduled rise stays", () => {
    const pricing = pricingOf(run(), "bricks", "grok");
    expect(pricing.rules?.find((rule) => rule.operation === "multiply")).toMatchObject({ amount: 1.25, when: { field: "request.date", op: "gte", value: "2027-02-01" } });
    expect(priceAt(pricing, "input", Date.parse("2027-01-31T12:00:00Z"))).toBe(2);
    expect(priceAt(pricing, "input", Date.parse("2027-02-01T00:00:00Z"))).toBe(2.5);
  });

  it("warns, and does not fail or fold, when a later sync drops or changes a named rule", () => {
    const catalog = upstream() as unknown as Record<string, { models: Record<string, { cost: JsonObject }> }>;
    (catalog.google!.models.argon!.cost.multipliers as JsonObject[])[1]!.factor = { text: 3, audio: 3 };
    delete catalog.zen!.models.argon!.cost.multipliers;
    delete catalog.gate!.models.flash;
    const result = run(catalog as unknown as UpstreamCatalog);
    const warned = result.issues.filter((issue) => issue.code === "introductory-price-unmatched");
    expect(warned.map((issue) => [issue.level, issue.target])).toEqual([["warning", "google/argon"], ["warning", "zen/argon"], ["warning", "gate/flash"]]);
    expect(warned[0]!.message).toContain('now has the factor {"text":3,"audio":3}, not {"text":2,"audio":2}');
    expect(result.issues.some((issue) => issue.level === "error")).toBe(false);
    // Not folded: the entry keeps models.dev's price and its dated rule.
    const google = pricingOf(result, "google", "argon");
    expect(priceAt(google, "input", Date.parse("2026-11-30T12:00:00Z"))).toBe(2);
    expect(priceAt(google, "input", Date.parse("2026-12-01T12:00:00Z"))).toBe(6);
  });

  it("folds only what matches as written", () => {
    expect(foldIntroductory({ text: { input: { price: 1 } } }, { when: { date: { gte: "2027-01-01" } }, factor: 2 })).toEqual({ problem: 'models.dev no longer has a multiplier with the condition {"date":{"gte":"2027-01-01"}}' });
    expect(foldIntroductory(undefined, { when: { date: { gte: "2027-01-01" } }, factor: 2 })).toEqual({ problem: "the entry has no price" });
  });

  it("folds nested text and audio cache.read multipliers without scaling sibling cache.storage, and keeps unfolded cache.read in provenance", () => {
    const vertexFactor = {
      text: { input: { price: 2, cache: { read: 2 } }, output: 2 },
      audio: { input: { price: 2, cache: { read: 2 } } },
    };
    const catalog = {
      "google-vertex": {
        id: "google-vertex",
        name: "Google Vertex",
        models: {
          "gemini-flash": {
            id: "gemini-flash",
            name: "Gemini Flash",
            cost: {
              text: { input: { price: 0.75, cache: { read: 0.075, storage: 1 } }, output: { price: 3.75 } },
              audio: { input: { price: 0.75, cache: { read: 0.075, storage: 1 } } },
              multipliers: [{ when: { date: { gte: "2027-01-01" } }, factor: vertexFactor }],
            },
          },
        },
      },
    } as unknown as UpstreamCatalog;
    const vertexFolds = IntroductoryPrices.parse({
      folds: [{ entry: "google-vertex/gemini-flash", date: "2026-11-15", when: { date: { gte: "2027-01-01" } }, factor: vertexFactor, reason: "Doubles on 2027-01-01." }],
    });
    const result = run(catalog, vertexFolds);
    const model = result.catalog["google-vertex"]!.models["gemini-flash"]!;
    const rules = ext(model).pricing.rules ?? [];
    expect(rules.find((rule) => rule.meter === "text.cache_read")?.amount).toBe(0.15);
    expect(rules.find((rule) => rule.meter === "text.cache_storage")?.amount).toBe(1);
    expect(rules.find((rule) => rule.meter === "audio.cache_read")?.amount).toBe(0.15);
    expect(rules.find((rule) => rule.meter === "audio.cache_storage")?.amount).toBe(1);
    expect(ext(model).provenance[0]?.upstream).toMatchObject({
      text: { input: { price: 0.75, cache: { read: 0.075, storage: 1 } }, output: { price: 3.75 } },
      audio: { input: { price: 0.75, cache: { read: 0.075, storage: 1 } } },
    });
  });

  it("the authored file reads, names each entry once per rule, and keeps the rises and service tiers out", () => {
    const file = IntroductoryPrices.parse(parseYaml(readFileSync(join(ROOT, "data/authored/introductory-prices.yaml"), "utf8")));
    expect(file.folds.length).toBeGreaterThan(0);
    expect(file.folds.some((fold) => JSON.stringify(fold.factor) === "1.25")).toBe(false);
    expect(file.folds.some((fold) => fold.entry.includes("gpt-6.2"))).toBe(false);
  });

  it("requires every introductory fold to state when providers.dev reviewed it", () => {
    expect(IntroductoryPrices.safeParse({
      folds: [{
        entry: "google/argon",
        when: { date: { gte: "2026-12-01" } },
        factor: { text: 2, audio: 2 },
        reason: "Introductory until November 30, 2026.",
      }],
    }).success).toBe(false);
  });

  it("publishes the day the list price begins and the introductory price until then (pricing.introductory)", () => {
    const result = run();
    expect(pricingOf(result, "google", "argon").introductory).toEqual({ list_from: "2026-12-01", until: "2026-11-30", price_in: 2, price_out: 10 });
    expect(pricingOf(result, "zen", "argon").introductory).toEqual({ list_from: "2026-12-01", until: "2026-11-30", price_in: 2, price_out: 10 });
    expect(pricingOf(result, "gate", "flash").introductory).toEqual({ list_from: "2027-01-01", until: "2026-12-31", price_in: 0.75, price_out: 3.75 });
    // A rise the file does not name is no introductory price.
    expect(pricingOf(result, "bricks", "grok").introductory).toBeNull();
  });

  it("names the folded price providers.dev's, not models.dev's, which states the introductory price", () => {
    const price = ext(run().catalog.gate!.models.flash!).safe.price;
    expect(price.source).toBe("providers.dev");
    expect(price.sources.map((item) => [item.source, item.input, item.output])).toEqual([["providers.dev", 1.5, 7.5]]);
  });

  it("says the day beside the price and the introductory price under it: in a list and in the description", () => {
    const pricing = pricingOf(run(), "gate", "flash");
    const today = { today: { date: new Date("2026-12-01T00:00:00Z"), stale_after_days: 90 } };
    const row = rowHtml(summaryOf({ price_in: 1.5, price_out: 7.5, pricing }), today);
    expect(row).toContain("List price from 1 Jan 2027");
    expect(row).toContain("Introductory $0.75 / $3.75 until 31 Dec 2026");
    expect(priceWords(summaryOf({ price_in: 1.5, price_out: 7.5, pricing }))).toBe("price $1.50 / $7.50 per 1M input / output tokens from 1 Jan 2027 (introductory $0.75 / $3.75 until 31 Dec 2026)");
    expect(rowHtml(summaryOf({ price_in: 2, price_out: 6, pricing: pricingOf(run(), "bricks", "grok") }), today)).not.toContain("Introductory");
  });

  it("says on the entry's page whose list price it is and the introductory price before it, until the list price holds", () => {
    const { catalog } = run();
    const page = (at: string) => {
      const index = buildIndex(catalog, "fixture", at, at);
      const summary = index.entries.find(({ ref }) => ref === "gate/flash")!;
      const provider = index.providers.find(({ id }) => id === "gate")!;
      const today = { date: new Date(`${at.slice(0, 10)}T00:00:00Z`), generated_at: at, stale_after_days: 90 };
      return pageText(entryHtml({ summary, provider, model: catalog.gate!.models.flash!, today, cache_ages_s: CACHE_AGES_S }));
    };
    const line = "providers.dev's list price from 1 Jan 2027, after the introductory price: $0.75 input · $3.75 output until 31 Dec 2026.";
    const before = page("2026-12-31T23:59:59Z");
    expect(before).toContain(line);
    expect(before).toContain("$1.50 input · $7.50 output per 1M tokens · from 1 Jan 2027");
    const after = page("2027-01-01T00:00:00Z");
    expect(after).toContain("$1.50 input · $7.50 output per 1M tokens");
    expect(after).not.toMatch(/after the introductory price|\$0\.75|from 1 Jan 2027/);
  });

  it("drops the expired introductory note in the catalog and entry description at the list-price boundary", () => {
    const pricing = pricingOf(run(), "google", "argon");
    const date = new Date("2026-12-01T00:00:00Z");
    const entry = summaryOf({ price_in: 4, price_out: 20, pricing });
    const row = rowHtml(entry, { today: { date, stale_after_days: 90 } });
    expect(row).toContain('$4 <span class="muted">/</span> $20');
    expect(row).not.toMatch(/introductory|until 30 Nov|from 1 Dec/i);
    expect(priceWords(entry, +date)).toMatch(/^price \$4 \/ \$20 per 1M input \/ output tokens/);
    expect(priceWords(entry, +date)).not.toMatch(/introductory|until 30 Nov|from 1 Dec/i);
  });
});

describe("the API guide's field tables", () => {
  it("print no internal schema name for API v3 schemas", () => {
    const html = openapiHtml(openapi() as unknown as OpenApiDocument);
    const types = [...html.matchAll(/data-label="Type"><code>([^<]*)<\/code>/g)].map((match) => match[1]!);
    expect(types.length).toBeGreaterThan(20);
    expect(types.filter((type) => type.includes("__schema"))).toEqual([]);
    expect(types).toContain("When");
  });
});
