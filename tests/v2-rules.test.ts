import { describe, expect, it } from "vitest";
import { Card, Facts, Table, When } from "../src/core/v2/contract.ts";
import { compileTable, match, normalizeFacts, price, select } from "../src/core/v2/rules.ts";
import type { Rule } from "../src/core/v2/rules.ts";

const at = "2026-12-05T12:00:00Z";

describe("v2 rule contracts", () => {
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

describe("v2 ordered rule selection", () => {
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
