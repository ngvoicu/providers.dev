import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parse as parseYaml } from "yaml";
import type { BundleData } from "../src/core/bundle.ts";
import { EvidenceSchema, HttpUrl } from "../src/core/contract.ts";
import type { JsonObject } from "../src/core/merge.ts";
import { resolve } from "../src/core/resolve.ts";
import { ext, IntroductoryPrices, type Catalog, type PublishedModel, type UpstreamCatalog } from "../src/core/schema.ts";
import { SITE } from "../src/core/site.ts";
import { handleV2, readingDirectory } from "../src/core/v2/api.ts";
import { scopesOf } from "../src/core/v2/conditions.ts";
import { entryBuilder, expandEntry } from "../src/core/v2/entries.ts";
import { compileRates, currentOriginal } from "../src/core/v2/pricing.ts";
import { select } from "../src/core/v2/rules.ts";
import { flagsOf } from "../src/core/v2/safe.ts";
import { siteWorker } from "../worker/app.ts";
import { ROOT } from "./helpers.ts";

const published = join(ROOT, "data", "published");
const metaSnapshot = () => {
  const m = JSON.parse(readFileSync(join(published, "v2", "meta.json"), "utf8")) as {
    contract_version: 2; dataset_version: string; generated_at: string;
  };
  return { contract_version: m.contract_version, dataset_version: m.dataset_version, generated_at: m.generated_at };
};

describe("HttpUrl protocol guard", () => {
  it("accepts http and https URLs and rejects javascript, data, and ftp URIs", () => {
    for (const ok of ["https://providers.dev/docs/api/", "http://example.com/page", "HTTPS://EXAMPLE.COM/"]) {
      expect(HttpUrl.safeParse(ok).success, ok).toBe(true);
    }
    for (const bad of ["javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "ftp://example.com/file"]) {
      expect(HttpUrl.safeParse(bad).success, bad).toBe(false);
      expect(EvidenceSchema.safeParse({ kind: "documented", url: bad, date: "2026-12-08", note: null }).success, bad).toBe(false);
    }
  });
});

describe("v2 source_conflicts on folded introductory prices", () => {
  const baseUpstream = (): UpstreamCatalog => ({
    acme: {
      id: "acme",
      name: "Acme",
      models: {
        flash: {
          id: "flash",
          name: "Flash",
          cost: {
            text: { input: { price: 0.75, cache: { read: 0.075 } }, output: { price: 3.75 } },
            audio: { output: { price: 9 } },
            multipliers: [{ when: { date: { gte: "2027-01-01" } }, factor: 2 }],
          },
        },
      },
    },
  });
  const folds = IntroductoryPrices.parse({
    folds: [{
      entry: "acme/flash",
      date: "2026-12-08",
      when: { date: { gte: "2027-01-01" } },
      factor: 2,
      reason: "Doubles on 2027-01-01.",
    }],
  });
  const access = { default: "api" as const, default_basis: "test", patterns: [], providers: { acme: { access: "api" as const, basis: "test" } }, models: {} };

  it("does not emit a false price conflict for a pure gte introductory fold", () => {
    const up = baseUpstream();
    const res = resolve({ upstream: up, additions: [], overrides: [], access, routes: {}, upstreamDate: "2026-12-08", introductory: folds });
    const x = ext(res.catalog.acme!.models.flash!);
    const raw = up.acme!.models.flash as JsonObject;
    expect(flagsOf(x, raw).source_conflicts).toEqual([]);
    expect(flagsOf(x, raw, folds.folds).source_conflicts).toEqual([]);
  });

  it("still emits a price conflict when a hand override changes a rate beyond the fold", () => {
    const up = baseUpstream();
    const res = resolve({
      upstream: up,
      additions: [],
      overrides: [{
        provider: "acme",
        rules: [{
          models: ["flash"],
          reason: "Fix audio rate",
          evidence: [{ kind: "documented", url: "https://example.com/pricing", date: "2026-12-08", note: "Higher audio" }],
          set: { cost: { audio: { output: { price: 10 } } } },
        }],
      }],
      access,
      routes: {},
      upstreamDate: "2026-12-08",
      introductory: folds,
    });
    const x = ext(res.catalog.acme!.models.flash!);
    expect(flagsOf(x, up.acme!.models.flash as JsonObject, folds.folds).source_conflicts).toContain("price");
  });

  it("does not false-positive when an additive non-conflicting meter accompanies a fold", () => {
    const up = baseUpstream();
    const res = resolve({
      upstream: up,
      additions: [],
      overrides: [{
        provider: "acme",
        rules: [{
          models: ["flash"],
          reason: "Add web search price",
          evidence: [{ kind: "documented", url: "https://example.com/pricing", date: "2026-12-08", note: "Search" }],
          set: { cost: { web_search: { price: 14 } } },
        }],
      }],
      access,
      routes: {},
      upstreamDate: "2026-12-08",
      introductory: folds,
    });
    const x = ext(res.catalog.acme!.models.flash!);
    expect(flagsOf(x, up.acme!.models.flash as JsonObject, folds.folds).source_conflicts).toEqual([]);
  });

  it("removes false price conflicts from all folded Gemini entries in the published v2 snapshot", () => {
    const index = JSON.parse(readFileSync(join(published, "v2", "index.json"), "utf8")) as {
      entries: { provider: string; model: string; source_conflicts: string[] }[];
    };
    const introYaml = IntroductoryPrices.parse(parseYaml(readFileSync(join(ROOT, "data/authored/introductory-prices.yaml"), "utf8")));
    const foldedRefs = new Set(introYaml.folds.map((f) => f.entry));
    const priceConflicts = index.entries.filter((e) => e.source_conflicts.includes("price")).map((e) => `${e.provider}/${e.model}`);
    expect(priceConflicts.filter((ref) => foldedRefs.has(ref))).toEqual([]);
    expect(priceConflicts).toContain("azure/claude-sonnet-5-5");
    expect(priceConflicts).toContain("openrouter/google/gemini-3.8-flash");
  });
});

describe("compileRates pre-list_from introductory regimes", () => {
  const catalog = JSON.parse(readFileSync(join(published, "site", "api.json"), "utf8")) as Catalog;
  const snap = metaSnapshot();

  const buildAt = (generated_at: string, provider: string, model: string) =>
    entryBuilder(catalog, { ...snap, generated_at })({
      provider,
      model: catalog[provider]!.models[model]!,
      listing: null,
      listedAt: null,
    }).data;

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
    // Unchanged meter does not split across 2027-01-01.
    expect(flashSearch).toEqual([{ when: {}, value: 14 }]);

    // Subscription reference inherits unfolded pre-2027 rates from sourceModel.
    const twin = buildAt(pre, "antigravity", "gemini-3.8-flash-high");
    expect(select(twin.pricing.rates.text, { service_tier: "standard", batch: false, at: pre })).toEqual({
      input: 0.75, output: 3.75, cache_read: 0.075, cache_write: {},
    });

    // Post-2027 snapshot drops all introductory date ranges.
    const afterTts = buildAt(post, "google", "gemini-3.8-flash-tts");
    expect(afterTts.pricing.rates.text.every((r) => r.when.date_range === undefined)).toBe(true);
    expect(afterTts.pricing.rates.other[0]!.rates.every((r) => r.when.date_range === undefined)).toBe(true);
    expect(select(afterTts.pricing.rates.other[0]!.rates, { service_tier: "standard", batch: false, at: post })).toBe(18);

    // Nested factor.text.input.cache.read folds (google-vertex/gemini-3.6-flash) emit introductory cache_read before list_from,
    // keep unscaled cache_storage unsplit, and retain unfolded cache.read in expanded evidence until expiry.
    const vertexModel = catalog["google-vertex"]!.models["gemini-3.6-flash"]!;
    const vertexBuilt = entryBuilder(catalog, { ...snap, generated_at: pre })({ provider: "google-vertex", model: vertexModel, listing: null, listedAt: null });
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
    const vertexExpanded = expandEntry(vertexBuilt.data, ext(vertexModel), vertexBuilt.raw, pre, ["evidence"]);
    expect(vertexExpanded.evidence?.changes[0]?.upstream).toMatchObject({ text: { input: { cache: { read: 0.075, storage: 1 } } } });
    expect(vertexExpanded.evidence?.changes[0]?.value).toMatchObject({ text: { input: { cache: { read: 0.15, storage: 1 } } } });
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

describe("readingDirectory.catalog() failure memoization", () => {
  const metaText = readFileSync(join(published, "v2", "meta.json"), "utf8");
  const meta = JSON.parse(metaText) as { contract_version: 2; dataset_version: string; generated_at: string };
  const emptyBundle = {
    meta: {
      dataset_version: meta.dataset_version,
      generated_at: meta.generated_at,
      upstream: { fetched_at: meta.generated_at },
    },
    rows: [],
    providers: [],
    summary: () => new Uint8Array(),
  } as unknown as BundleData;

  it.each([
    ["malformed JSON", "{not-json"],
    ["unrecognised WorkerIndex version", JSON.stringify({ v: 2, meta: { contract_version: 2, dataset_version: meta.dataset_version, generated_at: meta.generated_at } })],
    ["throwing WorkerIndex decode", JSON.stringify({ v: 1, meta: { contract_version: 2, dataset_version: meta.dataset_version, generated_at: meta.generated_at }, strings: null, providers: [], entries: [] })],
  ])("parses %s only once and returns 503 on subsequent requests", async (_label, badIndex) => {
    const dir = readingDirectory(metaText, badIndex);
    const spy = vi.spyOn(JSON, "parse");
    try {
      const indexParses = () => spy.mock.calls.filter(([arg]) => arg === badIndex).length;
      expect(dir.catalog(emptyBundle)).toBeNull();
      expect(dir.catalog(emptyBundle)).toBeNull();
      expect(dir.catalog({ ...emptyBundle })).toBeNull();
      expect(indexParses()).toBe(1);

      const apiData = { ...emptyBundle, asset: async () => null };
      const res = await handleV2(new Request(`${SITE}/api/v2/entries`), apiData, dir);
      expect(res.status).toBe(503);
      expect(indexParses()).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("memoizes browseIndex throws per BundleData without re-parsing raw V2Index", () => {
    const raw = JSON.stringify({
      meta: { contract_version: 2, dataset_version: meta.dataset_version, generated_at: meta.generated_at },
      providers: [],
      entries: [],
    });
    const brokenBundle: BundleData = {
      ...emptyBundle,
      providers: [{ id: "missing-provider" } as BundleData["providers"][number]],
    };
    const dir = readingDirectory(metaText, raw);
    const spy = vi.spyOn(JSON, "parse");
    try {
      expect(dir.catalog(brokenBundle)).toBeNull();
      expect(dir.catalog(brokenBundle)).toBeNull();
      expect(spy.mock.calls.filter(([arg]) => arg === raw)).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("UTC-instant request.date conditions", () => {
  const gteInstant = { kind: "predicate" as const, field: "request.date", op: "gte" as const, value: "2027-03-01T08:00:00Z" };
  const ltInstant = { kind: "predicate" as const, field: "request.date", op: "lt" as const, value: "2027-03-01T08:00:00Z" };

  it("pre-prunes elapsed UTC instants against generatedAt without withholding", () => {
    expect(scopesOf(gteInstant, [], "2027-03-01T08:00:00Z")).toEqual([{ when: {}, fields: [] }]);
    expect(scopesOf(ltInstant, [], "2027-03-01T08:00:00Z")).toEqual([]);
    expect(scopesOf({ kind: "predicate", field: "request.date", op: "gt", value: "2027-03-01T08:00:00Z" }, [], "2027-03-01T08:00:01Z")).toEqual([{ when: {}, fields: [] }]);
    expect(scopesOf({ kind: "predicate", field: "request.date", op: "lte", value: "2027-03-01T08:00:00Z" }, [], "2027-03-01T08:00:01Z")).toEqual([]);
  });

  it("compiles future whole-minute UTC instants using existing date_range and utc_window", () => {
    const scopes = scopesOf(gteInstant, [], "2027-02-28T00:00:00Z");
    expect(scopes.every((s) => s.fields.length === 0)).toBe(true);
    const table = [
      ...scopes.map((s) => ({ when: s.when, value: 20 })),
      { when: {}, value: 10 },
    ];
    expect(select(table, { at: "2027-02-28T23:59:59Z" })).toBe(10);
    expect(select(table, { at: "2027-03-01T07:59:59Z" })).toBe(10);
    expect(select(table, { at: "2027-03-01T08:00:00Z" })).toBe(20);
    expect(select(table, { at: "2027-03-02T00:00:00Z" })).toBe(20);

    expect(scopesOf({ kind: "predicate", field: "request.date", op: "gte", value: "2027-03-01T00:00:00Z" }, [], "2027-02-28T00:00:00Z"))
      .toEqual([{ when: { date_range: { from: "2027-03-01", until: null } }, fields: [] }]);
  });

  it("withholds future sub-minute UTC instants until elapsed and folds elapsed ones in currentOriginal", () => {
    const subMinute = { kind: "predicate" as const, field: "request.date", op: "gte" as const, value: "2027-03-01T08:00:30Z" };
    expect(scopesOf(subMinute, [], "2027-03-01T08:00:00Z")).toEqual([{ when: {}, fields: ["date"] }]);
    expect(scopesOf(subMinute, [], "2027-03-01T08:00:30Z")).toEqual([{ when: {}, fields: [] }]);

    const original = [{ when: { date: { gte: "2027-03-01T08:00:00Z" } }, price: 2 }];
    expect(currentOriginal(original, "2027-03-01T07:59:59Z")).toEqual(original);
    expect(currentOriginal(original, "2027-03-01T08:00:00Z")).toEqual([{ when: {}, price: 2 }]);
  });

  it("maps first-class request.batch boolean predicates cleanly and keeps non-boolean or raw unknown values unsupported", () => {
    expect(scopesOf({ kind: "predicate", field: "request.batch", op: "eq", value: true })).toEqual([{ when: { batch: true }, fields: [] }]);
    expect(scopesOf({ kind: "predicate", field: "request.batch", op: "eq", value: false })).toEqual([{ when: { batch: false }, fields: [] }]);
    expect(scopesOf({ kind: "predicate", field: "request.batch", op: "eq", value: "nightly" })).toEqual([{ when: {}, fields: ["batch"] }]);
    expect(scopesOf({ kind: "unknown", raw: { batch: { equals: true } } })).toEqual([{ when: {}, fields: ["batch"] }]);
  });
});

describe("expandEntry promotionNotes and servedPage canonical redirect", () => {
  it("forwards optional promotionNotes in expandEntry", () => {
    const catalog = JSON.parse(readFileSync(join(published, "site", "api.json"), "utf8")) as Catalog;
    const model = catalog.devin!.models["swe-2-1"]!;
    const snap = metaSnapshot();
    const { data, raw } = entryBuilder(catalog, { ...snap, generated_at: "2027-05-18T00:00:00Z" })({
      provider: "devin", model, listing: null, listedAt: null,
    });
    const promo = [{
      url: ext(model).pricing.evidence[0]!.url,
      starts_with: [ext(model).pricing.evidence[0]!.note.slice(0, 12)],
      after: [{ at: "2027-01-01T00:00:00Z", note: "Custom expired note." }],
    }];
    const expanded = expandEntry(data, ext(model), raw, "2027-05-18T00:00:00Z", ["evidence"], undefined, promo);
    expect(JSON.stringify(expanded.evidence)).toContain("Custom expired note.");
  });

  it("redirects servedPage paths against SITE rather than the request origin", async () => {
    const bundle = {
      meta: { dataset_version: "test", generated_at: "2026-12-08T00:00:00Z" },
      rows: [],
      providers: [],
      summary: () => new Uint8Array(),
    } as unknown as BundleData;
    const worker = siteWorker(() => bundle);
    const res = await worker.fetch(new Request("http://untrusted.example/providers?q=1"), {
      ASSETS: { fetch: async () => new Response(null, { status: 404 }) },
    });
    expect(res.status).toBe(301);
    expect(res.headers.get("Location")).toBe(`${SITE}/providers/?q=1`);
  });
});
