import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderedPriceDifferences } from "../scripts/lib/price-parity.ts";
import { CACHE_AGES_S } from "../src/core/cache.ts";
import { buildIndex } from "../src/core/entries.ts";
import { parseDocsYaml, ProviderDocsFile } from "../src/core/provider-docs.ts";
import { entryHtml } from "../src/core/render/entry.ts";
import type { ReadingJSON } from "../src/core/v3/contract.ts";
import { entryBuilder } from "../src/core/v3/entries.ts";
import { projectReading } from "../src/core/v3/projection.ts";
import { evaluateReading } from "../src/core/v3/readings.ts";
import { ROOT } from "./helpers.ts";
import { readCatalog } from "../scripts/lib/publication.ts";

const before = "2027-01-11T23:59:59Z";
const transition = "2027-01-12T00:00:00Z";
// Compile the published catalog at a fixed instant. Later builds prune expired discounts and past start dates.
const generatedAt = "2026-12-21T00:00:00Z";
const catalog = readCatalog(join(ROOT, "data", "published"));

function readingOf(provider: string, model: string, at = generatedAt) {
  const build = entryBuilder(catalog, { contract_version: 3, dataset_version: "fixture", generated_at: at });
  const { data } = build({ provider, model: catalog[provider]!.models[model]!, listing: null });
  return projectReading({ ...data, entry: true, offers: [] }, false);
}

const helium = { standard: [1.5, 7.5, 0.075], priority: [2.7, 13.5, 0.135], flex: [0.75, 3.75, 0.0375] } as const;
const neon = { standard: [3, 15, 0.15], priority: [5.4, 27, 0.27], flex: [1.5, 7.5, 0.075] } as const;
const carbon = { standard: [4, 20, 0.2], priority: [7.2, 36, 0.36], flex: [2, 10, 0.1] } as const;
const scheduled = [
  { model: "gemini-helium", ...helium },
  { model: "gemini-4-hydrogen", ...helium },
  { model: "gemini-4-neon", ...neon },
  { model: "gemini-4-carbon", ...carbon },
];

// Batch and Flex both pay half the standard rates. Only Batch is exempt from the new write charge.
function checkSchedule(reading: ReadingJSON, rates: typeof scheduled[number]) {
  for (const [service_tier, batch, base] of [
    ["standard", false, rates.standard],
    ["priority", false, rates.priority],
    ["flex", false, rates.flex],
    ["standard", true, rates.flex],
  ] as const) {
    const facts = { api: "generate-content", service_tier, batch };
    const label = batch ? "batch" : service_tier;
    const after = [...base, batch ? null : base[0] * 1.25];
    expect(evaluateReading(reading, { ...facts, at: before }, before).price, label).toEqual([...base, null]);
    expect(evaluateReading(reading, { ...facts, at: transition }, before).price, label).toEqual(after);
    expect(evaluateReading(reading, { ...facts, at: transition }, transition).price, label).toEqual(after);
  }
}

describe("Google 2027-01-12 UTC pricing and cache transition", () => {
  it("declares the non-batch write schedule for the four documented models", () => {
    const docs = ProviderDocsFile.parse(parseDocsYaml(readFileSync(join(ROOT, "data/authored/provider-docs/google.yaml"), "utf8")));
    for (const { model } of scheduled) {
      expect(docs.models[model]?.price?.scheduled_cache_write, model).toEqual({
        from: "2027-01-12", input_factor: "1.25", exclude_batch: true,
      });
    }
  });

  it.each([...scheduled, { model: "gemini-4-argon", ...carbon }])("adds writes only for non-batch google/$model", (rates) => {
    checkSchedule(readingOf("google", rates.model), rates);
  });

  describe.each([
    { provider: "google-ai-ultra", api: "interactions" },
    { provider: "github-copilot", api: "chat-completions" },
  ])("$provider", ({ provider, api }) => {
    it.each(scheduled)("keeps $model included and preserves the full Google API reference schedule", (rates) => {
      const reading = readingOf(provider, rates.model);
      const facts = { api, service_tier: "standard", batch: false };
      const included = { access: "subscription", billing: "included", reference_ref: `google/${rates.model}` };
      const initial = evaluateReading(reading, { ...facts, at: before }, before);
      const after = evaluateReading(reading, { ...facts, at: transition }, before);
      expect(initial).toMatchObject({ ...included, price: [...rates.standard, null] });
      expect(after).toMatchObject({ ...included, price: [...rates.standard, rates.standard[0] * 1.25] });

      // The subscription offers standard only. Its API reference also quotes Batch, Priority and Flex.
      if (after.reference?.status !== "known") throw new Error("Missing Google API reference");
      checkSchedule({ ...reading, price: { ...reading.price, text: after.reference.text } }, rates);
    });
  });

  it("checks text and audio writes in the conditional rates on a fresh January 12 page", () => {
    const id = "gemini-4-carbon";
    const model = catalog.google!.models[id]!;
    const index = buildIndex({ google: { ...catalog.google!, models: { [id]: model } } }, "fixture", transition, generatedAt);
    const summary = index.entries[0]!;
    const reading = readingOf("google", id, transition);
    const html = entryHtml({
      summary, provider: index.providers[0]!, model, cache_ages_s: CACHE_AGES_S, usedBy: { reading, pi: [] },
      today: { date: new Date(transition), generated_at: transition, stale_after_days: 90 },
    });
    const differences = () => renderedPriceDifferences(html, summary, reading, [], transition, () => {});
    expect(differences()).toEqual([]);
    const standard = reading.price!.text!.find(({ when }) => when.service_tier === "standard" && !when.batch)!;
    standard.value!.cache_write!["*"] = 99;
    expect(differences()).toContainEqual(expect.objectContaining({ field: expect.stringContaining("conditional rate"), api: "99" }));
  });

  it("keeps measured lifetimes separate from write charges and from subscription pricing", () => {
    const liveHelium = readingOf("google", "gemini-helium");
    const liveHydrogen = readingOf("google", "gemini-4-hydrogen");
    const ultraRelyOnS: Record<string, number | null> = {
      "gemini-helium": 1200,
      "gemini-4-hydrogen": null,
      "gemini-4-neon": null,
      "gemini-4-carbon": 150,
    };
    for (const at of [before, transition]) {
      const facts = { api: "generate-content", service_tier: "standard", batch: false, at };
      expect(evaluateReading(liveHelium, facts, before).rely_on_s).toBe(0);
      expect(evaluateReading(liveHydrogen, facts, before).rely_on_s).toBe(3600);
      for (const { model } of scheduled) {
        expect(evaluateReading(readingOf("google-ai-ultra", model), { ...facts, api: "interactions" }, before), model)
          .toMatchObject({ rely_on_s: ultraRelyOnS[model], retention_s: null });
      }
    }
  });

  describe("google-vertex", () => {
    it.each([
      { model: "gemini-4-neon", standard: [3, 15, 0.15], write: 3.75 },
      { model: "gemini-4-hydrogen", standard: [1.5, 7.5, 0.075], write: 1.875 },
      { model: "gemini-helium", standard: [1.5, 7.5, 0.075], write: 1.875 },
    ])("applies the 1.25x cache write across Standard, Priority, regional and Batch on google-vertex/$model", ({ model, standard, write }) => {
      const reading = readingOf("google-vertex", model);
      const scale = (n: number, f: number) => Math.round(n * f * 1e6) / 1e6;
      for (const [label, facts, factor] of [
        ["standard global", { service_tier: "standard", region: "global", batch: false }, 1],
        ["standard regional", { service_tier: "standard", region: "regional", batch: false }, 1.1],
        ["priority global", { service_tier: "priority", region: "global", batch: false }, 1.8],
        ["priority regional", { service_tier: "priority", region: "regional", batch: false }, 1.98],
        ["batch global", { service_tier: "standard", region: "global", batch: true }, 0.5],
        ["batch regional", { service_tier: "standard", region: "regional", batch: true }, 0.55],
      ] as const) {
        const base = standard.map((n) => scale(n, factor));
        const request = { api: "generate-content", ...facts };
        expect(evaluateReading(reading, { ...request, at: before }, before).price, label).toEqual([...base, null]);
        expect(evaluateReading(reading, { ...request, at: transition }, before).price, label).toEqual([...base, scale(write, factor)]);
        expect(evaluateReading(reading, { ...request, at: transition }, transition).price, label).toEqual([...base, scale(write, factor)]);
      }
    });

    it.each(["gemini-4-carbon", "gemini-4-argon"])("leaves cache write absent on google-vertex/%s on and after January 12", (model) => {
      const reading = readingOf("google-vertex", model);
      for (const at of [before, transition]) {
        for (const facts of [
          { service_tier: "standard", region: "global", batch: false },
          { service_tier: "standard", region: "regional", batch: false },
          { service_tier: "priority", region: "global", batch: false },
          { service_tier: "priority", region: "regional", batch: false },
          { service_tier: "standard", region: "global", batch: true },
          { service_tier: "standard", region: "regional", batch: true },
        ] as const) {
          expect(evaluateReading(reading, { api: "generate-content", ...facts, at }, before).price[3]).toBeNull();
        }
      }
    });
  });
});

it("discounts Tencent HY4 once through March and expires only the non-batch discount on April 1 UTC", () => {
  const reading = readingOf("tencent-tokenhub", "hy4");
  const discount = [0.417, 1.2505, 0.021, null];
  for (const batch of [false, true]) {
    const quote = (at: string) => evaluateReading(reading, { api: "chat-completions", service_tier: "standard", batch, at }, generatedAt).price;
    expect(quote(generatedAt)).toEqual(discount);
    expect(quote("2027-03-31T23:59:59Z")).toEqual(discount);
    expect(quote("2027-04-01T00:00:00Z")).toEqual(batch ? discount : [0.834, 2.501, 0.042, null]);
  }
});
