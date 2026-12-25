// Rates compiled from the published catalog's own Gemini entries, before and after the dates their prices change.
import { describe, expect, it } from "vitest";
import { ext, type PublishedModel } from "../src/core/schema.ts";
import { entryBuilder, evidenceOf } from "../src/core/v3/entries.ts";
import { compileRates } from "../src/core/v3/pricing.ts";
import { select } from "../src/core/v3/rules.ts";
import { catalog, meta } from "./v3-published.ts";

describe("compileRates dated pricing", () => {
  const buildAt = (generated_at: string, provider: string, model: string) =>
    entryBuilder(catalog, { ...meta, generated_at })({
      provider,
      model: catalog[provider]!.models[model]!,
      listing: null,
    }).data;

  it.each(["2027-01-11T23:59:59Z", "2027-01-12T00:00:00Z"])("compiles Carbon's non-batch write rate with a snapshot at %s", (generatedAt) => {
    const at = "2027-01-12T00:00:00Z";
    const rates = buildAt(generatedAt, "google", "gemini-4-carbon").pricing.rates;
    const ultra = buildAt(generatedAt, "google-ai-ultra", "gemini-4-carbon").pricing.rates;
    expect(rates.withheld).toEqual([]);
    expect(ultra.withheld).toEqual([]);
    const standard = { input: 4, output: 20, cache_read: 0.2, cache_write: { "*": 5 } };
    for (const { text } of [rates, ultra]) {
      expect(select(text, { at, service_tier: "standard", batch: false })).toEqual(standard);
    }
    expect(select(rates.text, { at, service_tier: "priority", batch: false })).toEqual({
      input: 7.2, output: 36, cache_read: 0.36, cache_write: { "*": 9 },
    });
    expect(select(rates.text, { at, service_tier: "flex", batch: false })).toEqual({
      input: 2, output: 10, cache_read: 0.1, cache_write: { "*": 2.5 },
    });
    expect(select(rates.text, { at, service_tier: "standard", batch: true })).toEqual({
      input: 2, output: 10, cache_read: 0.1, cache_write: { "*": null },
    });
  });

  it("compiles pre-2027 audio and text rates (preserving cache_read and tiers) and clean post-2027 list rates", () => {
    const pre = "2026-12-08T12:00:00Z";
    const post = "2027-01-01T00:00:00Z";

    const tts = buildAt(pre, "google", "gemini-3.8-flash-tts");
    const ttsAudio = tts.pricing.rates.other.find((m) => m.meter === "audio.output")!.rates;
    expect(select(tts.pricing.rates.text, { service_tier: "standard", batch: false, at: pre })).toMatchObject({ input: 0.5, output: null });
    expect(select(tts.pricing.rates.text, { service_tier: "standard", batch: false, at: post })).toMatchObject({ input: 1, output: null });
    expect(select(tts.pricing.rates.text, { service_tier: "priority", batch: false, at: pre })).toMatchObject({ input: 0.9 });
    expect(select(ttsAudio, { service_tier: "standard", batch: false, at: pre })).toBe(9);
    expect(select(ttsAudio, { service_tier: "standard", batch: false, at: post })).toBe(18);
    expect(select(ttsAudio, { service_tier: "standard", batch: true, at: pre })).toBe(4.5);
    expect(select(ttsAudio, { service_tier: "standard", batch: true, at: post })).toBe(9);
    expect(ttsAudio.some((r) => r.when.date_range?.until === "2027-01-01")).toBe(true);
    expect(ttsAudio.some((r) => r.when.date_range?.from === "2027-01-01")).toBe(true);

    const liteTts = buildAt(pre, "google", "gemini-3.8-flash-lite-tts");
    const liteAudio = liteTts.pricing.rates.other.find((m) => m.meter === "audio.output")!.rates;
    expect(select(liteAudio, { service_tier: "standard", batch: false, at: pre })).toBe(6);
    expect(select(liteAudio, { service_tier: "standard", batch: false, at: post })).toBe(12);

    const flash = buildAt(pre, "google", "gemini-3.8-flash");
    expect(select(flash.pricing.rates.text, { service_tier: "standard", batch: false, at: pre })).toEqual({
      input: 0.75, output: 3.75, cache_read: 0.075, cache_write: {},
    });
    expect(select(flash.pricing.rates.text, { service_tier: "standard", batch: false, at: post })).toEqual({
      input: 1.5, output: 7.5, cache_read: 0.15, cache_write: {},
    });
    expect(select(flash.pricing.rates.text, { service_tier: "priority", batch: false, at: pre })).toEqual({
      input: 1.35, output: 6.75, cache_read: 0.135, cache_write: {},
    });
    const flashAudioIn = flash.pricing.rates.other.find((m) => m.meter === "audio.input")!.rates;
    const flashAudioRead = flash.pricing.rates.other.find((m) => m.meter === "audio.cache_read")!.rates;
    const flashSearch = flash.pricing.rates.other.find((m) => m.meter === "web_search")!.rates;
    expect(select(flashAudioIn, { service_tier: "standard", batch: false, at: pre })).toBe(0.75);
    expect(select(flashAudioIn, { service_tier: "standard", batch: false, at: post })).toBe(1.5);
    expect(select(flashAudioRead, { service_tier: "standard", batch: false, at: pre })).toBe(0.075);
    expect(select(flashAudioRead, { service_tier: "standard", batch: false, at: post })).toBe(0.15);
    expect(flashSearch).toEqual([{ when: {}, value: 14 }]);

    const twin = buildAt(pre, "antigravity", "gemini-3.8-flash-high");
    expect(select(twin.pricing.rates.text, { service_tier: "standard", batch: false, at: pre })).toEqual({
      input: 0.75, output: 3.75, cache_read: 0.075, cache_write: {},
    });

    const afterTts = buildAt(post, "google", "gemini-3.8-flash-tts");
    expect(afterTts.pricing.rates.text.every((r) => r.when.date_range === undefined)).toBe(true);
    expect(afterTts.pricing.rates.other[0]!.rates.every((r) => r.when.date_range === undefined)).toBe(true);
    expect(select(afterTts.pricing.rates.other[0]!.rates, { service_tier: "standard", batch: false, at: post })).toBe(18);

    const vertexModel = catalog["google-vertex"]!.models["gemini-3.6-flash"]!;
    const vertexBuilt = entryBuilder(catalog, { ...meta, generated_at: pre })({ provider: "google-vertex", model: vertexModel, listing: null });
    expect(select(vertexBuilt.data.pricing.rates.text, { service_tier: "standard", batch: false, region: "global", at: pre })).toEqual({
      input: 0.75, output: 3.75, cache_read: 0.075, cache_write: {},
    });
    expect(select(vertexBuilt.data.pricing.rates.text, { service_tier: "standard", batch: true, region: "global", at: pre })).toEqual({
      input: 0.375, output: 1.875, cache_read: 0.0375, cache_write: {},
    });
    expect(select(vertexBuilt.data.pricing.rates.text, { service_tier: "standard", batch: false, region: "global", at: post })).toEqual({
      input: 1.5, output: 7.5, cache_read: 0.15, cache_write: {},
    });
    expect(vertexBuilt.data.pricing.rates.other.find((m) => m.meter === "text.cache_storage")?.rates).toEqual([{ when: {}, value: 1 }]);
    const vertexEvidence = evidenceOf(ext(vertexModel), vertexBuilt.raw, pre);
    expect(vertexEvidence.changes[0]?.upstream).toMatchObject({
      text: { input: { cache: { read: 0.15, storage: 1 } } },
      multipliers: expect.arrayContaining([expect.objectContaining({ when: { date: { lt: "2027-01-01" } } })]),
    });
    expect(vertexEvidence.changes[0]?.value).toMatchObject({ text: { input: { cache: { read: 0.15, storage: 1 } } } });
  });

  it("intersects existing date_range on fallback when provenance has no unfolded upstream cost", () => {
    const model = structuredClone(catalog.google!.models["gemini-3.8-flash"]!) as PublishedModel;
    const x = ext(model);
    x.provenance = [];
    x.pricing.rules = [
      { id: "r1", meter: "text.input", operation: "set", amount: 2, currency: "USD", unit: { name: "token", quantity: 1_000_000 }, applies_to: "all_usage", when: { kind: "predicate", field: "request.date", op: "gte", value: "2027-02-01" }, source_path: null, period: null, resulting_rates: null },
      { id: "r2", meter: "text.input", operation: "set", amount: 1.5, currency: "USD", unit: { name: "token", quantity: 1_000_000 }, applies_to: "all_usage", when: { kind: "predicate", field: "request.date", op: "lt", value: "2027-02-01" }, source_path: null, period: null, resulting_rates: null },
    ];
    x.pricing.introductory = { list_from: "2027-01-01", until: "2026-12-31", price_in: 0.75, price_out: null };
    const { rates } = compileRates({ model, sourceModel: model, generatedAt: "2026-12-08T12:00:00Z", loginTiers: null });
    expect(select(rates.text, { service_tier: "standard", at: "2026-12-15T00:00:00Z" })?.input).toBe(0.75);
    expect(select(rates.text, { service_tier: "standard", at: "2027-01-15T00:00:00Z" })?.input).toBe(1.5);
    expect(select(rates.text, { service_tier: "standard", at: "2027-02-15T00:00:00Z" })?.input).toBe(2);
  });
});
