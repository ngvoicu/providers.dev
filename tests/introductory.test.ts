// Introductory prices of imported entries (data/authored/introductory-prices.yaml, src/core/introductory.ts): a folded
// entry shows the price that follows the introductory one on any day; a dated rule the file does not name (a
// scheduled rise) stays; a named rule a later sync dropped or changed is not folded, and the build warns.
import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { publishedApi } from "../scripts/lib/build-pages.ts";
import { bundleData } from "../scripts/lib/bundle-files.ts";
import { publish } from "../scripts/lib/publish.ts";
import { SITE } from "../src/core/crawl.ts";
import { foldIntroductory } from "../src/core/introductory.ts";
import { summarize } from "../src/core/entries.ts";
import type { JsonObject } from "../src/core/merge.ts";
import { MARK } from "../src/core/page-shell.ts";
import { renderPage } from "../src/core/pages.ts";
import { priceAt } from "../src/core/price-at.ts";
import { resolve, type ResolveInput } from "../src/core/resolve.ts";
import { ext, IntroductoryPrices, type AccessRules, type Catalog, type UpstreamCatalog } from "../src/core/schema.ts";
import { openapiHtml, type OpenApiDocument } from "../src/core/docs-view.ts";
import { openapi } from "../src/core/openapi.ts";
import { priceWords } from "../src/core/page-meta.ts";
import { rowHtml } from "../src/core/render/row.ts";
import { readingDirectory } from "../src/core/v3/api.ts";
import { One, ProviderReadings } from "../src/core/v3/contract.ts";
import { entryBuilder, evidenceOf } from "../src/core/v3/entries.ts";
import { v3Generation } from "../src/core/v3/routes.ts";
import { siteWorker } from "../worker/app.ts";
import { ROOT, summaryOf, tempDataDir } from "./helpers.ts";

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

  const expiredPage = join(ROOT, "dist/entries/opencode/gemini-4-argon.html");
  it.skipIf(!existsSync(expiredPage))("keeps expired promotional language out of the built detail page", () => {
    const html = readFileSync(expiredPage, "utf8");
    expect(html).toContain("The archived models.dev import records the introductory tariff.");
    expect(html).not.toMatch(/before December 1|until 30 Nov|models\.dev gives this entry an introductory price, ending/i);
  });

  const built = join(ROOT, "dist/entries/google/gemini-3.8-flash.md");
  it.skipIf(!existsSync(built))("the built page of google/gemini-3.8-flash says the list price is from 1 Jan 2027, after the introductory price", () => {
    const page = readFileSync(built, "utf8");
    expect(page).toContain("List price from 1 Jan 2027");
    expect(page).toContain("providers.dev's list price from 1 Jan 2027, after the introductory price: $0.75 input · $3.75 output until 31 Dec 2026.");
    expect(page).not.toMatch(/models\.dev \$1\.50/);
  });
});

describe("the API guide's field tables", () => {
  it("print no internal schema name: a condition is Condition, any JSON is JSON value", () => {
    const html = openapiHtml(openapi() as unknown as OpenApiDocument);
    const types = [...html.matchAll(/data-label="Type"><code>([^<]*)<\/code>/g)].map((match) => match[1]!);
    expect(types.filter((type) => type.includes("__schema"))).toEqual([]);
    expect(types).toContain("Condition | null");
    expect(types).toContain("JSON value");
  });
});

it("expires authored promo notes and folds past-start guards on a scheduled rebuild", async () => {
  const data = join(ROOT, "data");
  const readingsResponse = One(ProviderReadings);
  const rebuild = (at: string): string => {
    const temporary = tempDataDir();
    for (const name of ["upstream", "authored", "sources", "pi", "sync-status.json"]) {
      const path = join(data, name);
      if (existsSync(path)) symlinkSync(path, join(temporary, name));
    }
    const report = publish({ dataDir: temporary, rootDir: ROOT, now: () => new Date(at), v3: true });
    expect(report.ok, report.errors.join("\n")).toBe(true);
    return join(temporary, "published");
  };
  const localSnapshot = (snapshot: string) => {
    const bundle = bundleData(snapshot);
    const read = (file: string) => readFileSync(join(snapshot, "v3", file), "utf8");
    const worker = siteWorker(() => bundle, readingDirectory(read("meta.json"), read("index.json")));
    const generation = `/data/v3/${v3Generation(bundle.meta)}/`;
    const ask = async (path: string): Promise<unknown> => {
      const response = await worker.fetch(new Request(new URL(path, SITE)), {
        ASSETS: { async fetch(input) {
          const { pathname } = new URL(input instanceof Request ? input.url : input);
          const file = pathname.startsWith(generation)
            ? join(snapshot, "v3", pathname.slice(generation.length))
            : join(snapshot, "site", pathname);
          return existsSync(file) ? new Response(readFileSync(file)) : new Response(null, { status: 404 });
        } },
      });
      expect(response.status, path).toBe(200);
      return response.json();
    };
    return { ask };
  };

  const active = "2026-12-04T16:00:00Z";
  const reduced = "2026-12-09T08:00:00Z";
  const future = "2027-05-18T00:00:00Z";
  const refs = ["devin/swe-2", "devin/swe-2-1", "github-copilot/mai-code-2", "openai/gpt-6.2-astra"];
  const render = async (at: string, models: readonly string[]) => {
    const snapshot = rebuild(at);
    const { ask } = localSnapshot(snapshot);
    const catalog = JSON.parse(readFileSync(join(snapshot, "site", "api.json"), "utf8")) as Catalog;
    const { api, promotionNotes, withheld, proofDataset } = publishedApi(snapshot, join(ROOT, "dist"));
    const shell = () => Promise.resolve(new Response(`<html><head>${MARK.head}</head><body>${MARK.html}</body></html>`));
    return Promise.all(models.map(async (ref) => {
      const slash = ref.indexOf("/");
      const provider = ref.slice(0, slash);
      const modelId = ref.slice(slash + 1);
      const answer = readingsResponse.parse(await ask(`/api/v3/readings/${provider}`));
      const reading = answer.data.readings.find((item) => item.model === modelId);
      expect(reading, ref).toBeDefined();
      const page = await renderPage(`/entries/${ref}`, { api, promotionNotes, withheld, proofDataset, shell, now: () => new Date(at), site: SITE });
      expect(page.status, ref).toBe(200);
      expect(Date.parse(answer.meta.generated_at)).toBe(Date.parse(at));
      const model = catalog[provider]!.models[modelId]!;
      const { raw } = entryBuilder(catalog, answer.meta)({ provider, model, listing: null, listedAt: null });
      const evidence = evidenceOf(ext(model), raw, answer.meta.generated_at, promotionNotes);
      return { html: page.html, evidence: JSON.stringify(evidence) };
    }));
  };
  const [swe2, swe21, copilot] = await render(active, refs.slice(0, 3));
  for (const value of Object.values(swe2!)) expect(value).toContain("December 31, 2026");
  for (const value of Object.values(swe21!)) {
    expect(value).toContain("Free through 12/8");
    expect(value).toContain("January 30, 2027");
  }
  for (const value of Object.values(copilot!)) expect(value).toContain("May 17, 2027");
  const [transitionSwe2, transitionSwe21] = await render(reduced, refs.slice(0, 2));
  for (const value of Object.values(transitionSwe2!)) expect(value).toContain("December 31, 2026");
  for (const value of Object.values(transitionSwe21!)) {
    expect(value).not.toMatch(/December 8, 2026|Free through 12\/8/);
    expect(value).toContain("January 30, 2027");
  }
  const [laterSwe2, laterSwe21, laterCopilot, laterAstra] = await render(future, refs);
  for (const { html, evidence } of [laterSwe2!, laterSwe21!, laterCopilot!, laterAstra!]) {
    const stale = /2027-03-01|December 8, 2026|December 9, 2026|December 31, 2026|January 30, 2027|Free through 12\/8|until 1\/30|May 17, 2027/;
    expect(html).not.toMatch(stale);
    expect(evidence).not.toMatch(stale);
  }
  for (const value of Object.values(laterSwe2!)) {
    expect(value).toContain("$3.00 per million input tokens, $15.00 per million output tokens and $0.30 per million cache reads");
    expect(value).toContain("free with no end date in Devin Desktop and Devin CLI on Pro, Max, and Teams plans (this does not apply to Devin cloud sessions)");
    expect(value).toContain("Separately, Teams members can run up to 2 Devin cloud sessions at a time in Free mode at no cost.");
  }
  for (const value of Object.values(laterSwe21!)) {
    expect(value).toContain("$2.00 per million input tokens, $10.00 per million output tokens and $0.20 per million cache reads");
    expect(value).toContain("free with no end date in Devin Desktop and Devin CLI on Pro, Max, and Teams plans (this does not apply to Devin cloud sessions)");
    expect(value).toContain("SWE-2.1 Ultrafast is not part of the offer.");
  }
  expect(laterSwe2!.html).toContain("$15");
  expect(laterSwe21!.html).toContain("$10");
  expect(laterCopilot!.html).toContain("$5");
  expect(laterAstra!.html).toContain('scope="rowgroup">Service tier ultrafast</th>');
  expect(laterAstra!.html).toContain("× 6");
}, 90_000);
