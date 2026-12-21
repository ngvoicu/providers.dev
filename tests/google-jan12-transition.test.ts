import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderedPriceDifferences } from "../scripts/lib/price-parity.ts";
import { CACHE_AGES_S } from "../src/core/cache.ts";
import { buildIndex } from "../src/core/entries.ts";
import { parseDocsYaml, ProviderDocsFile } from "../src/core/provider-docs.ts";
import { entryHtml } from "../src/core/render/entry.ts";
import type { Catalog } from "../src/core/schema.ts";
import type { ReadingJSON } from "../src/core/v3/contract.ts";
import { entryBuilder } from "../src/core/v3/entries.ts";
import { projectReading } from "../src/core/v3/projection.ts";
import { evaluateReading } from "../src/core/v3/readings.ts";
import { ROOT } from "./helpers.ts";

const before = "2027-01-11T23:59:59Z";
const transition = "2027-01-12T00:00:00Z";
// Compile the published catalog at a fixed instant. Later builds prune expired discounts and past start dates.
const generatedAt = "2026-12-21T00:00:00Z";
const catalog = JSON.parse(readFileSync(join(ROOT, "data/published/site/api.json"), "utf8")) as Catalog;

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
    const measured: ReadingJSON = {
      ...readingOf("google", "gemini-4-hydrogen"),
      cache: {
        support: "yes", short_profile: "implicit",
        profiles: { implicit: { rely_on_s: 3600, source: "measured", date: "2026-12-20", hits: 33, checks: 33 } },
      },
    };
    for (const at of [before, transition]) {
      const facts = { api: "generate-content", service_tier: "standard", batch: false, at };
      expect(evaluateReading(liveHelium, facts, before).rely_on_s).toBe(0);
      expect(evaluateReading(measured, facts, before).rely_on_s).toBe(3600);
      for (const { model } of scheduled) {
        expect(evaluateReading(readingOf("google-ai-ultra", model), { ...facts, api: "interactions" }, before), model)
          .toMatchObject({ rely_on_s: null, retention_s: null });
      }
    }
  });
});

it("discounts Tencent HY4 once in December and expires only the non-batch discount on January 1 UTC", () => {
  const reading = readingOf("tencent-tokenhub", "hy4");
  const discount = [0.417, 1.2505, 0.021, null];
  for (const batch of [false, true]) {
    const quote = (at: string) => evaluateReading(reading, { api: "chat-completions", service_tier: "standard", batch, at }, generatedAt).price;
    expect(quote(generatedAt)).toEqual(discount);
    expect(quote("2026-12-31T23:59:59Z")).toEqual(discount);
    expect(quote("2027-01-01T00:00:00Z")).toEqual(batch ? discount : [0.834, 2.501, 0.042, null]);
  }
});
