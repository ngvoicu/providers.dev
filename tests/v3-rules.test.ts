import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolve } from "../src/core/resolve.ts";
import { ext, type Catalog, type PublishedModel, type UpstreamCatalog } from "../src/core/schema.ts";
import { Card, Facts, Table, When } from "../src/core/v3/contract.ts";
import { scopesOf } from "../src/core/v3/conditions.ts";
import { entryBuilder, evidenceOf } from "../src/core/v3/entries.ts";
import { compileRates, currentOriginal } from "../src/core/v3/pricing.ts";
import { compileTable, match, normalizeFacts, price, select } from "../src/core/v3/rules.ts";
import type { Rule } from "../src/core/v3/rules.ts";
import { ROOT } from "./helpers.ts";

const at = "2026-12-05T12:00:00Z";

describe("v3 rule contracts", () => {
  it.each([true, false])("inverts a negated batch equality with value %s", (value) => {
    expect(scopesOf({ kind: "not", condition: { kind: "predicate", field: "request.batch", op: "eq", value } }))
      .toEqual([{ when: { batch: !value }, fields: [] }]);
  });

  it("keeps unsupported negated batch conditions unresolved", () => {
    expect(scopesOf({ kind: "not", condition: { kind: "predicate", field: "request.batch", op: "eq", value: "false" } }))
      .toEqual([{ when: {}, fields: ["batch"] }]);
    expect(scopesOf({ kind: "not", condition: { kind: "predicate", field: "request.batch", op: "in", value: [true] } }))
      .toEqual([{ when: {}, fields: ["batch"] }]);
  });

  it("keeps off-peak rates known outside a negated weekday window and withholds the holiday-dependent part", () => {
    const scopes = scopesOf({ kind: "not", condition: { kind: "all", conditions: [
      { kind: "predicate", field: "request.utc_days", op: "in", value: ["mon", "tue", "wed", "thu", "fri"] },
      { kind: "predicate", field: "request.utc_hours", op: "gte", value: "06:00" },
      { kind: "predicate", field: "request.utc_hours", op: "lt", value: "10:00" },
      { kind: "not", condition: { kind: "predicate", field: "request.holiday", op: "eq", value: "CN" } },
    ] } });
    const fieldsAt = (at: string) => scopes.filter(({ when }) => match(when, { at })).map(({ fields }) => fields);
    expect(fieldsAt("2026-12-20T06:00:00Z")).toEqual([[]]); // Sunday
    expect(fieldsAt("2026-12-21T05:59:00Z")).toEqual([[]]);
    expect(fieldsAt("2026-12-21T06:00:00Z")).toEqual([["holiday"]]);
    expect(fieldsAt("2026-12-21T10:00:00Z")).toEqual([[]]);
  });

  it.each([
    { raw: true }, { batch: "false" }, { context_tokens_gt: -1 }, { context_tokens_gt: 0.5 },
    { service_tier: "" }, { request_option: "body.foo" },
    { date_range: { from: null, until: null } }, { date_range: { from: "2027-01-01", until: "2027-01-01" } },
    { date_range: { from: "2027-02-29", until: null } }, { date_range: { until: "2027-01-01" } },
    { utc_window: { days: [1, 1], start: 0, end: 1440 } },
    { utc_window: { days: [0], start: 0, end: 1440 } },
    { utc_window: { days: [7], start: 60, end: 60 } },
    { utc_window: { days: [7], start: 60, end: 1441 } },
  ])("rejects malformed condition %j", (when) => {
    expect(When.safeParse(when).success).toBe(false);
  });

  it("accepts a strict partial fact object and normalizes adapter observations one field at a time", () => {
    const input = {
      api: null, billing_mode: 123, batch: false, input_tokens: 0, cache_hint: "none", region: {},
      service_tier: "Standard", request_option: "unsupported", at: "2026-12-05T14:00:00+02:00", extra: true,
    };
    expect(Facts.safeParse(input).success).toBe(false);
    expect(normalizeFacts(input)).toEqual({ service_tier: "Standard", batch: false, input_tokens: 0, cache_hint: "none" });
    expect(Facts.parse({ at, input_tokens: 0, batch: false })).toEqual({ at, input_tokens: 0, batch: false });
    expect(match({ api: "responses", batch: true }, { batch: false })).toBe(false);
  });

  it("validates cards and rates without inventing unknown properties", () => {
    const card = { input: 0, output: null, cache_read: null, cache_write: { "5m": null, "1h": 2 } };
    expect(Table(Card).safeParse([{ when: {}, value: card }]).success).toBe(true);
    expect(Card.safeParse({ input: 0, output: null, cache_read: null }).success).toBe(true);
    expect(Card.safeParse({ ...card, input: -1 }).success).toBe(false);
    expect(Card.safeParse({ ...card, unexpected: 0 }).success).toBe(false);
    expect(Card.safeParse({ input: 0, output: null, cache_write: {} }).success).toBe(false);
    const guarded = { region: "global", service_tier: "standard" };
    expect(Table(Card).safeParse([
      { when: { ...guarded, batch: true }, value: card },
      { when: { ...guarded, batch: false }, value: card },
    ]).success).toBe(false);
  });
});

describe("v3 ordered rule selection", () => {
  const ordinary = { service_tier: "standard", region: "global" };
  const top = { ...ordinary, context_tokens_gt: 200_000 };
  const priced = (input: number, output: number, cache_read: number) => ({ input, output, cache_read, cache_write: {} });
  const partition = [
    { when: { ...top, batch: false }, value: priced(4, 18, 0.4) },
    { when: { ...top, batch: true }, value: priced(2, 9, 0.4) },
    { when: { ...ordinary, batch: true }, value: priced(1, 6, 0.2) },
    { when: { ...ordinary, batch: false }, value: priced(2, 12, 0.2) },
  ];
  it("normalizes the exhaustive Batch partition within each size and tier", () => {
    const table = compileTable(partition, at);
    expect(table.map(({ when }) => when)).toEqual([
      { ...top, batch: true }, top, { ...ordinary, batch: true }, ordinary,
    ]);
    const facts = { ...ordinary, at, batch: null, input_tokens: 200000 };
    expect(price(table, facts, at, ({ input }) => input)).toBeNull();
    expect(price(table, facts, at, ({ cache_read }) => cache_read)).toBe(0.2);
    expect(price(table, { ...facts, input_tokens: 200001 }, at, ({ cache_read }) => cache_read)).toBe(0.4);
    expect(price(table, { ...facts, input_tokens: null }, at, ({ cache_read }) => cache_read)).toBeNull();
    expect(price(table, { ...facts, service_tier: "unadvertised" }, at, ({ cache_read }) => cache_read)).toBeNull();
  });

  it("preserves coverage holes and earlier overlapping rows", () => {
    const table = compileTable([
      { when: { ...ordinary, batch: false }, value: 10 },
      { when: { ...ordinary, api: "messages" }, value: 7 },
      { when: { ...ordinary, batch: true }, value: 3 },
    ], at);
    expect(select(table, { ...ordinary, api: "messages", batch: false })).toBe(10);
    expect(select(table, { ...ordinary, api: "messages", batch: true })).toBe(7);
    expect(select(table, { ...ordinary, api: "responses", batch: true })).toBe(3);
    const partial = compileTable([{ when: { ...ordinary, batch: true }, value: 2 }], at);
    expect(partial[0]?.when.batch).toBe(true);
    expect(select(partial, ordinary)).toBeNull();
  });

  it("uses structural JSON equality, order-sensitive arrays and a representative for uncovered strings", () => {
    expect(select([
      { when: { batch: true }, value: { a: 1, b: [2, 3] } },
      { when: {}, value: { b: [2, 3], a: 1 } },
    ], {})).toEqual({ a: 1, b: [2, 3] });
    expect(select([
      { when: { batch: true }, value: [2, 3] },
      { when: {}, value: [3, 2] },
    ], {})).toBeNull();
    expect(select(["included", "usage_credits"].map((billing_mode) => ({ when: { billing_mode }, value: 2 })), {})).toBeNull();
    expect(select([
      { when: { batch: true, service_tier: "priority" }, value: 9 },
      { when: { batch: true }, value: 2 },
      { when: {}, value: 2 },
    ], { service_tier: "standard" })).toBe(2);
  });

  it("recognizes finite closed option coverage without assuming an unstated open value", () => {
    const values = Facts.shape.request_option.unwrap().options;
    const table = values.map((request_option) => ({ when: { request_option }, value: 3 }));
    expect(select(table, {})).toBe(3);
    expect(select(table.slice(1), {})).toBeNull();
  });

  it("binds an absent instant consistently across dates and weekday/minute guards", () => {
    const date_range = { from: "2026-12-07", until: "2026-12-08" };
    const table = [
      { when: { date_range, utc_window: { days: [2], start: 60, end: 240 } }, value: "unreachable" },
      { when: { date_range, utc_window: { days: [1], start: 60, end: 240 } }, value: "high" },
      { when: {}, value: "low" },
    ];
    expect(select(table, {})).toBeNull();
    expect(select(table, { at: "2026-12-07T01:00:00Z" })).toBe("high");
    expect(select(table, { at: "2026-12-07T04:00:00Z" })).toBe("low");
    expect(select(table.filter(({ value }) => value !== "high"), {})).toBe("low");
  });

  it("rejects duplicate predicates and premature catch-alls", () => {
    expect(() => compileTable([{ when: { batch: false }, value: 1 }, { when: { batch: false }, value: 2 }], at)).toThrow(/Duplicate/);
    expect(() => compileTable([{ when: {}, value: 1 }, { when: { batch: true }, value: 2 }], at)).toThrow(/last/);
  });

  it("folds a past start in its original scope and excludes instants before the exact snapshot", () => {
    const source: Rule<number>[] = [
      { when: { service_tier: "ultrafast", date_range: { from: null, until: "2027-03-01" } }, value: 24 },
      { when: { service_tier: "ultrafast", date_range: { from: "2027-03-01", until: null } }, value: 48 },
      { when: { service_tier: "standard" }, value: 8 },
    ];
    const before = "2027-02-28T23:59:59Z";
    const noon = "2027-03-01T12:00:00.001Z";
    const facts = { service_tier: "ultrafast" };
    expect(price(compileTable(source, before), { ...facts, at: before }, before, Number)).toBe(24);
    for (const snapshot of ["2027-03-01T00:00:00Z", noon]) {
      const table = compileTable(source, snapshot);
      expect(table).toEqual([{ when: facts, value: 48 }, source[2]]);
      expect(price(table, { ...facts, at: snapshot }, snapshot, Number)).toBe(48);
    }
    const table = compileTable(source, noon);
    expect(price(table, { ...facts, at: "2027-03-01T12:00:00.000999Z" }, noon, Number)).toBeNull();
    expect(price(table, { ...facts, at: null }, noon, Number)).toBeNull();
    expect(price(table, { service_tier: "standard", at: noon }, noon, Number)).toBe(8);
  });
});

describe("compileRates dated pricing", () => {
  const published = join(ROOT, "data", "published");
  const catalog = JSON.parse(readFileSync(join(published, "site", "api.json"), "utf8")) as Catalog;
  const m = JSON.parse(readFileSync(join(published, "v3", "meta.json"), "utf8")) as {
    contract_version: 3; dataset_version: string; generated_at: string;
  };
  const snap = { contract_version: m.contract_version, dataset_version: m.dataset_version, generated_at: m.generated_at };

  const buildAt = (generated_at: string, provider: string, model: string) =>
    entryBuilder(catalog, { ...snap, generated_at })({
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
    const vertexBuilt = entryBuilder(catalog, { ...snap, generated_at: pre })({ provider: "google-vertex", model: vertexModel, listing: null });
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

describe("build-time promotional price guard", () => {
  const upstream: UpstreamCatalog = {
    acme: {
      id: "acme",
      name: "Acme",
      models: {
        priced: { id: "priced", name: "Priced", cost: { text: { input: { price: 1 }, output: { price: 5 } } } },
        unpriced: { id: "unpriced", name: "Unpriced" },
      },
    },
  };
  const access = { default: "api" as const, default_basis: "test", patterns: [], providers: { acme: { access: "api" as const, basis: "test" } }, models: {} };
  const docEvidence = [{ kind: "documented" as const, url: "https://example.com/pricing", date: "2026-12-08" }];

  it("emits a build error when price_conditions contains promotional or introductory prose without promotional: true", () => {
    for (const note of [
      "Acme calls this price promotional through December 31, 2026.",
      "Introductory pricing applies until further notice.",
    ]) {
      const res = resolve({
        upstream,
        additions: [],
        overrides: [{
          provider: "acme",
          rules: [{ models: ["priced"], price_conditions: [note], reason: "Promo note", evidence: docEvidence }],
        }],
        access,
        routes: {},
        upstreamDate: "2026-12-08",
      });
      expect(res.issues, note).toContainEqual(expect.objectContaining({
        level: "error",
        code: "promotional-unflagged",
        target: "acme/priced#pricing",
      }));
      expect(res.promotionalRefs.has("acme/priced")).toBe(false);
    }
  });

  it("passes cleanly when promotional: true accompanies promotional prose and ignores non-promotional notes", () => {
    const flagged = resolve({
      upstream,
      additions: [],
      overrides: [{
        provider: "acme",
        rules: [{
          models: ["priced"],
          promotional: true,
          price_conditions: ["Acme calls this price promotional through December 31, 2026."],
          reason: "Promo note",
          evidence: docEvidence,
        }],
      }],
      access,
      routes: {},
      upstreamDate: "2026-12-08",
    });
    expect(flagged.issues.filter((i) => i.code === "promotional-unflagged" || i.code === "promotional-unused")).toEqual([]);
    expect(flagged.promotionalRefs.has("acme/priced")).toBe(true);

    const standard = resolve({
      upstream,
      additions: [],
      overrides: [{
        provider: "acme",
        rules: [{
          models: ["priced"],
          price_conditions: ["Standard rate applies across all billed requests."],
          reason: "Standard note",
          evidence: docEvidence,
        }],
      }],
      access,
      routes: {},
      upstreamDate: "2026-12-08",
    });
    expect(standard.issues.filter((i) => i.code === "promotional-unflagged")).toEqual([]);
    expect(standard.promotionalRefs.size).toBe(0);
  });

  it("warns when promotional: true is authored on an entry with no published price rules", () => {
    const unused = resolve({
      upstream,
      additions: [],
      overrides: [{
        provider: "acme",
        rules: [{ models: ["unpriced"], promotional: true, reason: "Unused promo", evidence: docEvidence }],
      }],
      access,
      routes: {},
      upstreamDate: "2026-12-08",
    });
    expect(unused.issues).toContainEqual(expect.objectContaining({
      code: "promotional-unused",
      target: "acme/unpriced#pricing",
    }));
  });
});
