// The headline price follows the date (src/core/price-at.ts): price_in and price_out, and with them the table, the
// price tile and the page's description, are the price in effect at the publication time. Built "on" several days
// with Devin's own SWE-2 schedule, as data/authored/overrides/devin.yaml declared it on 2026-11-29 (kept in
// tests/fixtures/devin-dated-schedules.yaml: the entry itself now shows the list price only).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml, stringify } from "yaml";
import { beforeAll, describe, expect, it } from "vitest";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { handleApi } from "../src/core/api.ts";
import { buildIndex, summarize, type Summary } from "../src/core/entries.ts";
import type { JsonObject } from "../src/core/merge.ts";
import { MARK } from "../src/core/page-shell.ts";
import { derivePricing, pricingOf } from "../src/core/policies.ts";
import type { Condition, PricingInput, PricingRuleInput } from "../src/core/policy-contract.ts";
import { dateSpan, holdsAt, priceAt, priceAtPublication, visiblePricingRules, type RateInEffect } from "../src/core/price-at.ts";
import { conditionText, instantText } from "../src/core/conditions.ts";
import { OverrideFile } from "../src/core/schema.ts";
import { foldIntroductory } from "../src/core/introductory.ts";
import type { PriceTier } from "../src/core/safe.ts";
import { openapi } from "../src/core/openapi.ts";
import { builtPage, depsFrom, type Deps, extensionOf, fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";

const at = (instant: string): number => Date.parse(instant);
const date = (op: "gte" | "gt" | "lt" | "lte" | "eq", value: string): Condition => ({ kind: "predicate", field: "request.date", op, value });
const unit = { name: "token", quantity: 1000000 };
const set = (meter: string, amount: number, when: Condition | null): PricingRuleInput => ({ id: `${meter}:${amount}`, when, meter, operation: "set", amount, currency: "USD", unit, applies_to: "all_usage", source_path: null });
const times = (meter: string, amount: number, when: Condition | null): PricingRuleInput => ({ id: `${meter}x${amount}`, when, meter, operation: "multiply", amount, currency: null, unit: null, applies_to: "all_usage", source_path: null });
const pricing = (rules: PricingRuleInput[], order: "listed" | null = "listed") =>
  derivePricing({ coverage: "partial", billing: "per_use", reference_ref: null, rule_order: order, unparsed: [], rules, evidence: [] } satisfies PricingInput);

describe("a condition on the date of the request, at an instant", () => {
  it("reads a date as the whole day in UTC and an instant as itself", () => {
    expect(dateSpan("2026-12-01")).toEqual({ start: at("2026-12-01T00:00:00Z"), end: at("2026-12-02T00:00:00Z") });
    expect(dateSpan("2026-12-01T08:00:00Z")).toEqual({ start: at("2026-12-01T08:00:00Z"), end: at("2026-12-01T08:00:00Z") });
    for (const value of ["2026-02-30", "2026-12-01T08:00:00+01:00", "tomorrow", 20261201]) expect(dateSpan(value)).toBeNull();
  });

  it("holds by the operator, the day ending where the next begins", () => {
    const night = at("2026-11-30T23:59:59Z");
    const next = at("2026-12-01T00:00:00Z");
    expect([holdsAt(date("gte", "2026-12-01"), night), holdsAt(date("gte", "2026-12-01"), next)]).toEqual([false, true]);
    expect([holdsAt(date("lte", "2026-11-30"), night), holdsAt(date("lte", "2026-11-30"), next)]).toEqual([true, false]);
    expect([holdsAt(date("gt", "2026-11-30"), night), holdsAt(date("gt", "2026-11-30"), next)]).toEqual([false, true]);
    expect([holdsAt(date("lt", "2026-12-01"), night), holdsAt(date("eq", "2026-12-01"), next)]).toEqual([true, true]);
    expect([holdsAt(date("gte", "2026-12-01T08:00:00Z"), at("2026-12-01T07:59:59Z")), holdsAt(date("gte", "2026-12-01T08:00:00Z"), at("2026-12-01T08:00:00Z"))]).toEqual([false, true]);
  });

  it("is null where the condition reads anything but the date, and three-valued in all, any and not", () => {
    const tier: Condition = { kind: "predicate", field: "request.service_tier", op: "eq", value: "priority" };
    const now = at("2027-01-02T00:00:00Z");
    expect(holdsAt(tier, now)).toBeNull();
    expect(holdsAt({ kind: "all", conditions: [tier, date("lt", "2027-01-01")] }, now)).toBe(false);
    expect(holdsAt({ kind: "all", conditions: [tier, date("gte", "2027-01-01")] }, now)).toBeNull();
    expect(holdsAt({ kind: "any", conditions: [tier, date("gte", "2027-01-01")] }, now)).toBe(true);
    expect(holdsAt({ kind: "not", condition: date("gte", "2027-01-01") }, now)).toBe(false);
    expect(holdsAt({ kind: "unknown", raw: { date: "soon" } }, now)).toBeNull();
  });

  it("writes an instant as a time in UTC", () => {
    expect(conditionText(date("gte", "2026-12-01T08:00:00Z"))).toBe("From 2026-12-01 08:00 UTC");
    expect(conditionText(date("gte", "2026-12-01"))).toBe("From 2026-12-01");
    // Seconds are kept where they are not zero, in a condition and in "until".
    expect(conditionText(date("gte", "2026-12-01T08:00:30Z"))).toBe("From 2026-12-01 08:00:30 UTC");
    expect(instantText("2026-12-01T08:00:00.000Z")).toBe("2026-12-01 08:00 UTC");
    expect(instantText("2026-12-01T08:00:30.000Z")).toBe("2026-12-01 08:00:30 UTC");
    expect(instantText("2026-12-01T08:00Z")).toBe("2026-12-01 08:00 UTC");
    // Milliseconds too: an instant is never written earlier than it is.
    expect(instantText("2026-12-01T08:00:30.750Z")).toBe("2026-12-01 08:00:30.750 UTC");
    expect(instantText("2026-12-01T08:00:00.001Z")).toBe("2026-12-01 08:00:00.001 UTC");
    expect(instantText("2026-12-01T08:00:30.000Z")).toBe("2026-12-01 08:00:30 UTC");
    expect(conditionText(date("gte", "2026-12-01T08:00:30.750Z"))).toBe("From 2026-12-01 08:00:30.750 UTC");
  });
});

describe("the price in effect at an instant", () => {
  it("applies the sets and the multipliers on the date that hold, in their order, and nothing else", () => {
    const tier: Condition = { kind: "predicate", field: "request.service_tier", op: "eq", value: "priority" };
    const record = pricing([
      set("text.input", 1, null), set("text.output", 4, null),
      set("text.input", 2, date("gte", "2026-12-01")),
      set("text.input", 9, tier),
      times("text.*", 1.5, date("gte", "2027-01-01")),
      times("*", 10, { kind: "all", conditions: [tier, date("gte", "2026-01-01")] }),
    ]);
    expect([priceAt(record, "input", at("2026-11-30T12:00:00Z")), priceAt(record, "output", at("2026-11-30T12:00:00Z"))]).toEqual([1, 4]);
    expect([priceAt(record, "input", at("2026-12-02T12:00:00Z")), priceAt(record, "output", at("2026-12-02T12:00:00Z"))]).toEqual([2, 4]);
    expect([priceAt(record, "input", at("2027-01-02T12:00:00Z")), priceAt(record, "output", at("2027-01-02T12:00:00Z"))]).toEqual([3, 6]);
    // Without an instant, or where the order of the rules is not established: the base rate.
    expect(priceAt(record, "input")).toBe(1);
    expect(priceAt(pricing([set("text.input", 1, null), set("text.input", 2, date("gte", "2026-12-01"))], null), "input", at("2027-01-01T00:00:00Z"))).toBe(1);
    // No base rate: no price, whatever a dated rule says.
    expect(priceAt(pricing([set("text.input", 2, date("gte", "2026-12-01"))]), "input", at("2027-01-01T00:00:00Z"))).toBeNull();
  });
});

// ---- built on several days, with SWE-2's schedule as Devin's override declared it on 2026-11-29

const devin = OverrideFile.parse(parseYaml(readFileSync(join(ROOT, "tests/fixtures/devin-dated-schedules.yaml"), "utf8")));
const swe2 = devin.rules.find((rule) => rule.models?.includes("swe-2") && rule.pricing)!;
const argon = devin.rules.find((rule) => rule.models?.includes("gemini-4-argon") && rule.pricing)!;

/** A rate in effect per million tokens in US dollars, as `ratesAt` gives it. */
const rate = (meter: string, amount: number, lifetime_s: number | null = null): RateInEffect => ({ meter, lifetime_s, lifetime_value: null, amount, currency: "USD", unit });
const ids = (prefix: string): string[] => ["input", "output", "cache_read"].map((charge) => `${prefix}.${charge}`);

describe("every charge at the publication time, which dated rule holds, and the next dated change", () => {
  const swe = derivePricing(swe2.pricing!);

  it("devin/swe-2 on 2026-11-30: free, nothing dated holds yet, the reduced price next at 08:00 UTC on 2026-12-01", () => {
    const price = priceAtPublication(swe, at("2026-11-30T22:51:00Z"));
    expect(price.rates).toEqual([rate("text.input", 0), rate("text.output", 0), rate("text.cache_read", 0)]);
    expect(price.date_rules).toEqual([...ids("reduced"), ...ids("list")].map((id) => ({ id, holds: false, sets_rate: false })));
    expect(price.next_change).toEqual({ at: "2026-12-01T08:00:00.000Z", rates: [rate("text.input", 0.5), rate("text.output", 2.5), rate("text.cache_read", 0.05)], begins: ids("reduced"), ends: [], tiers: [] });
  });

  it("devin/swe-2 at 2026-12-01 08:00 UTC: the reduced price, the rows with it, list pricing next", () => {
    const price = priceAtPublication(swe, at("2026-12-01T08:00:00Z"));
    expect(price.rates).toEqual([rate("text.input", 0.5), rate("text.output", 2.5), rate("text.cache_read", 0.05)]);
    expect(price.date_rules).toEqual([...ids("reduced").map((id) => ({ id, holds: true, sets_rate: true })), ...ids("list").map((id) => ({ id, holds: false, sets_rate: false }))]);
    expect(price.next_change).toEqual({ at: "2027-01-01T08:00:00.000Z", rates: [rate("text.input", 3), rate("text.output", 15), rate("text.cache_read", 0.3)], begins: ids("list"), ends: [], tiers: [] });
    // One reading: the headline is the rates' input and output.
    expect([priceAt(swe, "input", at("2026-12-01T08:00:00Z")), priceAt(swe, "output", at("2026-12-01T08:00:00Z"))]).toEqual([0.5, 2.5]);
  });

  it("devin/swe-2 on 2027-01-02: list pricing, every dated rule holds, only January's sets a rate, no change next", () => {
    const price = priceAtPublication(swe, at("2027-01-02T04:17:00Z"));
    expect(price.rates).toEqual([rate("text.input", 3), rate("text.output", 15), rate("text.cache_read", 0.3)]);
    expect(price.date_rules.every((item) => item.holds)).toBe(true);
    // December's reduced price still holds by its date ("from 2026-12-01"), and is no longer what a request pays:
    // January's list price, listed after it, replaced each of its three rates.
    expect(price.date_rules).toEqual([...ids("reduced").map((id) => ({ id, holds: true, sets_rate: false })), ...ids("list").map((id) => ({ id, holds: true, sets_rate: true }))]);
    expect(price.next_change).toBeNull();
  });

  it("says a dated rule sets a rate while one charge still has its rate, and a multiplier until a later set replaces what it scaled", () => {
    const record = pricing([
      set("text.input", 1, null), set("text.output", 4, null),
      set("text.input", 2, date("gte", "2026-12-01")), set("text.output", 8, date("gte", "2026-12-01")),
      times("text.*", 0.5, date("gte", "2026-12-15")),
      set("text.input", 3, date("gte", "2027-01-01")),
      set("text.output", 12, date("gte", "2027-02-01")),
    ]);
    const states = (instant: string): Record<string, string> => Object.fromEntries(priceAtPublication(record, at(instant)).date_rules.map((item) => [item.id, item.sets_rate ? "sets" : item.holds ? "holds" : "no"]));
    const [in2, out8, half, in3, out12] = priceAtPublication(record, at("2026-11-30T00:00:00Z")).date_rules.map((item) => item.id);
    expect(states("2026-11-30T00:00:00Z")).toEqual({ [in2!]: "no", [out8!]: "no", [half!]: "no", [in3!]: "no", [out12!]: "no" });
    expect(states("2026-12-02T00:00:00Z")).toEqual({ [in2!]: "sets", [out8!]: "sets", [half!]: "no", [in3!]: "no", [out12!]: "no" });
    // The multiplier scales both rates: the sets under it still set them, and so does it.
    expect(states("2026-12-20T00:00:00Z")).toEqual({ [in2!]: "sets", [out8!]: "sets", [half!]: "sets", [in3!]: "no", [out12!]: "no" });
    expect(priceAtPublication(record, at("2026-12-20T00:00:00Z")).rates).toEqual([rate("text.input", 1), rate("text.output", 4)]);
    // Input is replaced: December's input holds and sets nothing; its output, and the multiplier on it, still do.
    expect(states("2027-01-02T00:00:00Z")).toEqual({ [in2!]: "holds", [out8!]: "sets", [half!]: "sets", [in3!]: "sets", [out12!]: "no" });
    expect(priceAtPublication(record, at("2027-01-02T00:00:00Z")).rates).toEqual([rate("text.input", 3), rate("text.output", 4)]);
    // Output is replaced too: nothing of December's is left, and the multiplier scales no rate in effect.
    expect(states("2027-02-02T00:00:00Z")).toEqual({ [in2!]: "holds", [out8!]: "holds", [half!]: "holds", [in3!]: "sets", [out12!]: "sets" });
    expect(priceAtPublication(record, at("2027-02-02T00:00:00Z")).rates).toEqual([rate("text.input", 3), rate("text.output", 12)]);
  });

  it("devin/gemini-4-argon: cache read moves with input and output at 08:00 UTC on 2026-12-01, cache write stays", () => {
    const record = derivePricing(argon.pricing!);
    const before = priceAtPublication(record, at("2026-11-30T22:51:00Z"));
    expect(before.rates).toEqual([rate("text.input", 2), rate("text.cache_read", 0.1), rate("text.cache_write", 2), rate("text.output", 10)]);
    expect(before.date_rules).toEqual(["regular.input", "regular.cache_read", "regular.output"].map((id) => ({ id, holds: false, sets_rate: false })));
    expect(before.next_change).toEqual({ at: "2026-12-01T08:00:00.000Z", rates: [rate("text.input", 4), rate("text.cache_read", 0.2), rate("text.cache_write", 2), rate("text.output", 20)], begins: ["regular.input", "regular.cache_read", "regular.output"], ends: [], tiers: [] });
    const after = priceAtPublication(record, at("2026-12-01T08:00:00Z"));
    expect(after.rates).toEqual(before.next_change!.rates);
    expect(after.date_rules.every((item) => item.holds && item.sets_rate)).toBe(true);
    expect(after.next_change).toBeNull();
  });

  it("leaves an entry with no dated rule as its base rates, the same at every instant", () => {
    const record = pricing([set("text.input", 1, null), set("text.output", 4, null), set("text.cache_read", 0.1, null), set("text.cache_write", 1.25, null), set("text.reasoning_output", 4, null)]);
    const expected = { rates: [rate("text.input", 1), rate("text.output", 4), rate("text.cache_read", 0.1), rate("text.cache_write", 1.25), rate("text.reasoning_output", 4)], date_rules: [], next_change: null, tiers: [], service_tiers: [] };
    for (const instant of ["2026-11-30T22:51:00Z", "2026-12-01T08:00:00Z", "2027-01-02T04:17:00Z"]) expect(priceAtPublication(record, at(instant))).toEqual(expected);
    // No pricing at all: nothing in effect.
    expect(priceAtPublication(pricingOf({}, "api", null, []), at("2026-12-01T08:00:00Z"))).toEqual({ rates: [], date_rules: [], next_change: null, tiers: [], service_tiers: [] });
  });

  it("keeps rules on anything else conditional, reads the cache-write prices by lifetime, and ends a dated multiplier", () => {
    const tier: Condition = { kind: "predicate", field: "request.service_tier", op: "eq", value: "priority" };
    const lifetime = (seconds: number): Condition => ({ kind: "predicate", field: "cache.retention_s", op: "eq", value: seconds });
    const record = pricing([
      set("text.input", 4, null), set("text.output", 20, null),
      set("text.cache_write", 5, lifetime(300)), set("text.cache_write", 8, lifetime(3600)),
      set("text.input", 9, tier),
      set("text.input", 99, { kind: "all", conditions: [tier, date("lt", "2026-12-01")] }),
      times("text.*", 0.5, date("lt", "2026-12-01")),
    ]);
    const before = priceAtPublication(record, at("2026-11-29T13:20:00Z"));
    expect(before.rates).toEqual([rate("text.input", 2), rate("text.output", 10), rate("text.cache_write", 2.5, 300), rate("text.cache_write", 4, 3600)]);
    expect(before.date_rules).toEqual([{ id: "text.*x0.5", holds: true, sets_rate: true }]);
    expect(before.next_change).toEqual({ at: "2026-12-01T00:00:00.000Z", rates: [rate("text.input", 4), rate("text.output", 20), rate("text.cache_write", 5, 300), rate("text.cache_write", 8, 3600)], begins: [], ends: ["text.*x0.5"], tiers: [] });
    // Where the order of the rules is not established: the base rates, and no change worked out.
    const unordered = priceAtPublication(pricing([set("text.input", 1, null), set("text.input", 2, date("gte", "2026-12-01"))], null), at("2027-01-01T00:00:00Z"));
    expect(unordered).toEqual({ rates: [rate("text.input", 1)], date_rules: [{ id: "text.input:2", holds: true, sets_rate: false }], next_change: null, tiers: [], service_tiers: [] });
  });

  it("is in the OpenAPI document as components and a key of every summary, since 1.12.0; sets_rate since 1.13.0; tiers and service_tiers since 1.20.0", () => {
    const document = openapi() as { info: { version: string }; components: { schemas: Record<string, { properties?: Record<string, unknown>; required?: string[] }> } };
    const schemas = document.components.schemas;
    expect(document.info.version).toBe("1.30.0");
    expect(Object.keys(schemas.PriceAtPublication!.properties!)).toEqual(["rates", "date_rules", "next_change", "tiers", "service_tiers"]);
    const dateRule = (schemas.PriceAtPublication!.properties!.date_rules as { items: { properties: Record<string, unknown>; required: string[] } }).items;
    expect(Object.keys(dateRule.properties)).toEqual(["id", "holds", "sets_rate"]);
    expect(dateRule.required).toEqual(["id", "holds", "sets_rate"]);
    expect(Object.keys(schemas.RateInEffect!.properties!)).toEqual(["meter", "lifetime_s", "lifetime_value", "amount", "currency", "unit"]);
    expect(Object.keys(schemas.PriceChange!.properties!)).toEqual(["at", "rates", "begins", "ends", "tiers"]);
    expect(Object.keys(schemas.ServiceTierPrice!.properties!)).toEqual(["value", "rates", "tiers", "next_change"]);
    expect(schemas.EntrySummary!.required).toContain("price_at_publication");
  });

  it("is the same object at two instants between the same two changes, so the dataset does not move", () => {
    const swe = derivePricing(swe2.pricing!);
    expect(priceAtPublication(swe, at("2026-12-02T04:17:00Z"))).toEqual(priceAtPublication(swe, at("2026-12-31T22:51:00Z")));
  });
});
// ---- the price by size and by service tier, worked out (API 1.20.0)

/** An imported entry's cost as models.dev gives it in the snapshot (data/upstream), read as the build reads it. */
const imported = (provider: string, model: string): { cost: JsonObject; pricing: ReturnType<typeof pricingOf> } => {
  const file = JSON.parse(readFileSync(join(ROOT, "data", "upstream", "providers", `${provider}.json`), "utf8")) as { models: Record<string, JsonObject> };
  const cost = file.models[model]!.cost as JsonObject;
  return { cost, pricing: pricingOf({ cost }, "api", null, []) };
};
/** A tier as price_at_publication gives it, cache writes by lifetime in seconds. */
const tier = (above: number, input: number | null, output: number | null, cache_read: number | null, cache_write: number | null, lifetimes: [number, number][] = []): PriceTier => ({
  input_tokens_above: above, input, output, cache_read, cache_write, cache_write_lifetimes: lifetimes.map(([lifetime_s, price]) => ({ lifetime_s, lifetime_value: null, price })),
});
/** The text rates of a list in US dollars per million tokens, by meter (a lifetime after @). */
const text = (rates: readonly RateInEffect[]): Record<string, number> =>
  Object.fromEntries(rates.filter((item) => item.meter.startsWith("text.")).map((item) => [`${item.meter}${item.lifetime_s === null ? "" : `@${item.lifetime_s}`}`, item.amount]));

describe("the price in effect by size and by service tier, worked out from the rules (1.20.0)", () => {
  const now = at("2026-12-01T12:00:00Z");

  it("openai/gpt-6.1-sol: Ultra Fast at the multiplier the data publishes, 6 times every text rate, by size too; a web search untouched", () => {
    const { cost, pricing: record } = imported("openai", "gpt-6.1-sol");
    // The published multiplier, read from the data: 6, not the 2 of Priority.
    const factors = Object.fromEntries((cost.multipliers as { when: { service_tier?: { equals: string } }; factor: { text: number } }[]).filter((item) => item.when.service_tier).map((item) => [item.when.service_tier!.equals, item.factor.text]));
    expect(factors).toEqual({ priority: 2, ultrafast: 6, flex: 0.5 });
    const price = priceAtPublication(record, now);
    expect(price.service_tiers.map((item) => item.value)).toEqual(["priority", "ultrafast", "flex"]);
    const ultra = price.service_tiers.find((item) => item.value === "ultrafast")!;
    expect(text(ultra.rates)).toEqual({ "text.input": 12, "text.cache_read": 0.6, "text.output": 60, "text.cache_write@1800": 15, "text.cache_write@43200": 30 });
    expect(ultra.rates.find((item) => item.meter === "web_search")?.amount).toBe(10);
    expect(ultra.tiers).toEqual([tier(272000, 24, 90, 1.2, 30, [[1800, 30], [43200, 60]])]);
    expect(ultra.next_change).toBeNull();
    // Every Ultra Fast rate is 6 times the base rate of the same charge, at both sizes.
    expect(Object.entries(text(ultra.rates)).every(([meter, amount]) => amount === Number((text(price.rates)[meter]! * 6).toPrecision(12)))).toBe(true);
    expect(text(price.service_tiers[0]!.rates)["text.input"]).toBe(4);
    // The base price is untouched: the region multiplier stays out, as in rates, and the top-level change is none.
    expect(text(price.rates)).toEqual({ "text.input": 2, "text.cache_read": 0.1, "text.output": 10, "text.cache_write@1800": 2.5, "text.cache_write@43200": 5 });
    expect(price.tiers).toEqual([tier(272000, 4, 15, 0.2, 5, [[1800, 5], [43200, 10]])]);
    expect(price.next_change).toBeNull();
  });

  it("anthropic/claude-haiku-5-5: a size tier with its cache writes per lifetime, the default write the 5-minute one", () => {
    const price = priceAtPublication(imported("anthropic", "claude-haiku-5-5").pricing, now);
    expect(price.tiers).toEqual([tier(100000, 0.5, 2.5, 0.05, 0.625, [[300, 0.625], [3600, 1]])]);
    // The US-region multiplier reads the region: no item, and the rules name no service tier.
    expect(price.service_tiers).toEqual([]);
  });

  it("fills every part of a tier from the rate below it, keeps a write keyed by a lifetime only at its own size, and leaves out a size where nothing changes", () => {
    const size = (op: "gt" | "gte", value: number): Condition => ({ kind: "predicate", field: "request.context_tokens", op, value });
    const lifetime = (seconds: number): Condition => ({ kind: "predicate", field: "cache.retention_s", op: "eq", value: seconds });
    const record = pricing([
      set("text.input", 1, null), set("text.output", 5, null), set("text.cache_read", 0.1, null),
      set("text.cache_write", 1.25, lifetime(300)), set("text.cache_write", 2, lifetime(3600)),
      set("text.input", 2, size("gt", 200000)),
      set("text.cache_write", 2.5, { kind: "all", conditions: [size("gt", 200000), lifetime(300)] }),
      set("text.output", 8, size("gte", 1000001)),
      set("text.input", 1, size("gt", 5000000)),
    ]);
    expect(priceAtPublication(record, now).tiers).toEqual([
      // Output and cache read are not set above 200,000: the rates below. The 1-hour write keeps its base price.
      tier(200000, 2, 5, 0.1, 2.5, [[300, 2.5], [3600, 2]]),
      // gte 1,000,001 is a tier above 1,000,000; input stays the 200,000 tier's.
      tier(1000000, 2, 8, 0.1, 2.5, [[300, 2.5], [3600, 2]]),
      // Above 5,000,000 input is set again, to the base price: listed after the 200,000 rule, so it holds.
      tier(5000000, 1, 8, 0.1, 2.5, [[300, 2.5], [3600, 2]]),
    ]);
    // A rule that sets the price it already has at that size changes nothing: no tier.
    const same = pricing([set("text.input", 1, null), set("text.input", 1, size("gt", 100000))]);
    expect(priceAtPublication(same, now).tiers).toEqual([]);
  });

  it("a folded introductory price: the price that follows it, by size and by service tier, with nothing dated left", () => {
    // Gemini 4 Argon's shape on models.dev: Priority 1.8 times, and the price doubles from 2026-12-01, which
    // data/authored/introductory-prices.yaml folds; here with a size tier, which the fold doubles too.
    const cost = {
      text: { input: { price: 2, cache: { read: 0.2 }, overrides: [{ when: { context: { gt: 200000 } }, price: 4 }] }, output: { price: 10 } },
      multipliers: [
        { when: { service_tier: { equals: "priority" } }, factor: { text: 1.8 } },
        { when: { date: { gte: "2026-12-01" } }, factor: { text: 2 } },
      ],
    } as unknown as JsonObject;
    const folded = foldIntroductory(cost, { when: { date: { gte: "2026-12-01" } }, factor: { text: 2 } } as never);
    if (!("cost" in folded)) throw new Error(folded.problem);
    const record = pricingOf({ cost: folded.cost }, "api", null, []);
    // Before the date as after it: the doubled price, which is the list price the entry shows.
    for (const instant of ["2026-11-15T12:00:00Z", "2027-01-15T12:00:00Z"]) {
      const price = priceAtPublication(record, at(instant));
      expect(text(price.rates)).toEqual({ "text.input": 4, "text.cache_read": 0.4, "text.output": 20 });
      expect(price.tiers).toEqual([tier(200000, 8, 20, 0.4, null)]);
      expect(price.service_tiers).toEqual([{ value: "priority", rates: expect.anything(), tiers: [tier(200000, 14.4, 36, 0.72, null)], next_change: null }]);
      expect(text(price.service_tiers[0]!.rates)).toEqual({ "text.input": 7.2, "text.cache_read": 0.72, "text.output": 36 });
      expect([price.date_rules, price.next_change]).toEqual([[], null]);
    }
    // Unfolded, the same rules would show the introductory half before the date, and a change at it.
    const unfolded = priceAtPublication(pricingOf({ cost }, "api", null, []), at("2026-11-15T12:00:00Z"));
    expect(unfolded.tiers).toEqual([tier(200000, 4, 10, 0.2, null)]);
    expect(unfolded.next_change?.tiers).toEqual([tier(200000, 8, 20, 0.4, null)]);
  });

  it("a dated change: the base price's next change carries its tiers, and a service tier's own change stays in its item (Bedrock's Ultra Fast, 3 then 6 times)", () => {
    const record = imported("amazon-bedrock", "global.openai.gpt-6.2-astra").pricing;
    const price = priceAtPublication(record, now);
    // The base price has no dated rule: no change, whatever Ultra Fast does.
    expect(price.next_change).toBeNull();
    expect(price.tiers).toEqual([tier(272000, 16, 60, 0.8, 20, [[1800, 20]])]);
    const ultra = price.service_tiers.find((item) => item.value === "ultrafast")!;
    expect(text(ultra.rates)).toEqual({ "text.input": 24, "text.cache_read": 1.2, "text.output": 120, "text.cache_write@1800": 30 });
    expect(ultra.tiers).toEqual([tier(272000, 48, 180, 2.4, 60, [[1800, 60]])]);
    expect(ultra.next_change).toEqual({
      at: "2027-03-01T00:00:00.000Z",
      rates: expect.anything(),
      begins: ["cost.multipliers[1].factor.text"],
      ends: ["cost.multipliers[0].factor.text"],
      tiers: [tier(272000, 96, 360, 4.8, 120, [[1800, 120]])],
    });
    expect(text(ultra.next_change!.rates)).toEqual({ "text.input": 48, "text.cache_read": 2.4, "text.output": 240, "text.cache_write@1800": 60 });
    // From that instant the 6 times is the price, and nothing changes after it.
    const later = priceAtPublication(record, at("2027-03-01T00:00:00Z")).service_tiers.find((item) => item.value === "ultrafast")!;
    expect([later.rates, later.tiers, later.next_change]).toEqual([ultra.next_change!.rates, ultra.next_change!.tiers, null]);

    // A scheduled rise of the whole price (Databricks' 1.25 times from 2027-02-01), with a size tier and Priority:
    // the base change carries the tiers from then, and Priority's own item changes at the same instant.
    const size: Condition = { kind: "predicate", field: "request.context_tokens", op: "gt", value: 200000 };
    const priority: Condition = { kind: "predicate", field: "request.service_tier", op: "eq", value: "priority" };
    const rise = pricing([set("text.input", 2, null), set("text.output", 8, null), set("text.input", 4, size), times("*", 1.8, priority), times("*", 1.25, date("gte", "2027-02-01"))]);
    const before = priceAtPublication(rise, now);
    expect(before.next_change).toEqual({ at: "2027-02-01T00:00:00.000Z", rates: [rate("text.input", 2.5), rate("text.output", 10)], begins: ["*x1.25"], ends: [], tiers: [tier(200000, 5, 10, null, null)] });
    expect(before.service_tiers[0]!.tiers).toEqual([tier(200000, 7.2, 14.4, null, null)]);
    expect(before.service_tiers[0]!.next_change).toEqual({ at: "2027-02-01T00:00:00.000Z", rates: [rate("text.input", 4.5), rate("text.output", 18)], begins: ["*x1.25"], ends: [], tiers: [tier(200000, 9, 18, null, null)] });
    const after = priceAtPublication(rise, at("2027-02-01T00:00:00Z"));
    expect([after.rates, after.tiers, after.next_change]).toEqual([before.next_change!.rates, before.next_change!.tiers, null]);
  });
});

const REF = "added-login/lab/model-2";
const SITE = "https://providers.dev";
const shell = `<html><head><title>${MARK.title}</title><meta name="description" content="${MARK.description}">${MARK.head}</head><body><nav>${MARK.nav}</nav><main>${MARK.html}</main><footer>${MARK.dataset}</footer></body></html>`;

/** The data published at `instant`, with the fixture's subscription entry priced as SWE-2. */
async function builtAt(instant: string): Promise<Deps> {
  const dir = tempDataDir();
  const now = () => new Date(instant);
  await sync({ dataDir: dir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())), now });
  writeAuthored(dir);
  mkdirSync(join(dir, "authored", "overrides"), { recursive: true });
  writeFileSync(join(dir, "authored", "overrides", "added-login.yaml"), stringify({ provider: "added-login", rules: [{ ...swe2, models: ["lab/model-2"] }] }));
  expect(publish({ dataDir: dir, rootDir: ROOT, now }).errors).toEqual([]);
  return depsFrom(join(dir, "published"));
}
const api = (deps: Deps, path: string) => handleApi(new Request(`${SITE}${path}`), deps);
const page = async (deps: Deps, path: string, instant: string): Promise<string> =>
  (await builtPage(path, { api: (p) => api(deps, p), shell: async () => new Response(shell), site: SITE, now: () => new Date(instant) })).text();
const plain = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/\s+/g, " ");

const DAYS = [
  { instant: "2026-11-30T22:51:00Z", tile: "Free", words: "price: free (the provider's price)", price: [0, 0] },
  { instant: "2026-12-01T07:59:00Z", tile: "Free", words: "price: free (the provider's price)", price: [0, 0] },
  { instant: "2026-12-01T08:00:00Z", tile: "$0.50 / $2.50", words: "price $0.50 / $2.50 per 1M input / output tokens (the provider's price)", price: [0.5, 2.5] },
  { instant: "2026-12-02T04:17:00Z", tile: "$0.50 / $2.50", words: "price $0.50 / $2.50 per 1M input / output tokens (the provider's price)", price: [0.5, 2.5] },
  { instant: "2027-01-02T04:17:00Z", tile: "$3 / $15", words: "price $3 / $15 per 1M input / output tokens (the provider's price)", price: [3, 15] },
] as const;

describe("one price at the publication time, in the index and in a summary made again", () => {
  // opencode's Gemini 4 Argon in models.dev on 2026-11-29: half price before 2026-12-01. The index is built at the
  // publication time; a summary made again from the published entry, as a test or a script makes it, must be the same.
  const cost = { text: { input: { price: 4, cache: { read: 0.2 } }, output: { price: 20 } }, multipliers: [{ when: { date: { lt: "2026-12-01" } }, factor: 0.5 }] };
  const model = { id: "m", name: "M", cost, providers_dev: extensionOf({ pricing: pricingOf({ cost } as JsonObject, "api", null, []) }) } as never;
  const catalog = { p: { id: "p", name: "P", models: { m: model }, providers_dev: { access: "api" } } } as never;

  it("gives the price in effect then, and the same summary from the exported entry", () => {
    for (const [generatedAt, input, output] of [["2026-11-29T13:20:00.000Z", 2, 10], ["2026-12-01T00:00:00.000Z", 4, 20]] as const) {
      const index = buildIndex(catalog, "v", generatedAt, generatedAt);
      const [entry] = index.entries;
      expect(entry).toMatchObject({ price_in: input, price_out: output });
      expect(summarize("p", model, entry!.shard, index.generated_at)).toEqual(entry);
    }
  });
});

it("hides expired upper-date rules without losing the live branch of an OR", () => {
  const before = { kind: "predicate", field: "request.date", op: "lt", value: "2026-12-04T18:00:00Z" } as const;
  const priority = { kind: "predicate", field: "request.service_tier", op: "eq", value: "priority" } as const;
  const rules = derivePricing({ ...swe2.pricing!, rules: [
    { ...swe2.pricing!.rules![0]!, id: "expires", when: before },
    { ...swe2.pricing!.rules![0]!, id: "or-tier", when: { kind: "any", conditions: [before, priority] } },
  ], evidence: [] }).rules!;
  expect(visiblePricingRules(rules, at("2026-12-04T17:59:59Z"))).toHaveLength(2);
  expect(visiblePricingRules(rules, at("2026-12-04T18:00:00Z"))).toEqual([
    { ...rules[1], when: priority },
  ]);
});

describe("devin/swe-2's schedule, built on several days", () => {
  const builds = new Map<string, Deps>();
  beforeAll(async () => {
    for (const day of DAYS) builds.set(day.instant, await builtAt(day.instant));
  }, 120_000);

  it("changes at 00:00 Pacific, written as 08:00 UTC", () => {
    const changes = swe2.pricing!.rules!.flatMap((rule) => (rule.when?.kind === "predicate" ? [String(rule.when.value)] : []));
    expect([...new Set(changes)]).toEqual(["2026-12-01T08:00:00Z", "2027-01-01T08:00:00Z"]);
    for (const instant of new Set(changes)) {
      const pacific = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hourCycle: "h23", hour: "2-digit", minute: "2-digit" }).format(new Date(instant));
      expect(pacific).toBe("00:00");
    }
  });

  it.each(DAYS.map((day) => [day.instant, day] as const))("on %s: the API, the table, the price tile and the description agree", async (instant, day) => {
    const deps = builds.get(instant)!;
    const answer = (await (await api(deps, `/api/v1/entries/${REF}`)).json()) as { data: { summary: Summary } };
    expect([answer.data.summary.price_in, answer.data.summary.price_out]).toEqual([...day.price]);
    // Every charge in effect, beside the headline: the rows of the page print these.
    const rates = answer.data.summary.price_at_publication.rates;
    expect(rates.map((item) => item.meter)).toEqual(["text.input", "text.output", "text.cache_read"]);
    expect([rates[0]!.amount, rates[1]!.amount]).toEqual([...day.price]);
    expect(rates[2]!.amount).toBe(day.price[0] === 0 ? 0 : day.price[0] === 0.5 ? 0.05 : 0.3);
    expect(answer.data.summary.price_at_publication.next_change?.at ?? null).toBe(day.price[0] === 0 ? "2026-12-01T08:00:00.000Z" : day.price[0] === 0.5 ? "2027-01-01T08:00:00.000Z" : null);
    // The rules themselves are the same on every day: only the price in effect moves.
    expect(answer.data.summary.pricing.rules?.length).toBe(9);
    const entry = await page(deps, `/entries/${REF}`, instant);
    const tile = plain(entry.slice(entry.indexOf("Price</"), entry.indexOf("Cache lifetime, short")));
    expect(tile).toContain(day.tile);
    expect(tile).toContain("Provider's price");
    expect(plain(entry.slice(0, entry.indexOf("</head>")))).toContain(day.words);
    const provider = await page(deps, "/providers/added-login/", instant);
    const row = plain(provider.split("<tr").find((part) => part.includes(`/entries/${REF}`) && part.includes("price-from")) ?? "");
    expect(row).toContain(day.tile);
    if (day.tile !== "Free") expect(row).not.toContain("Free");
  }, 60_000);

  it.each(DAYS.map((day) => [day.instant, day] as const))("on %s: the Price section answers with the price in effect, until when, and what follows", async (instant, day) => {
    const entry = await page(builds.get(instant)!, `/entries/${REF}`, instant);
    const price = plain(entry.slice(entry.indexOf('<h2 id="price">'), entry.indexOf("<h3>Request controls"))).replace(/ ,/g, ",");
    const reduced = "Input $0.50, Output $2.50, Cache read $0.05 / 1M tokens";
    const list = "Input $3, Output $15, Cache read $0.30 / 1M tokens";
    if (day.tile === "Free") {
      expect(price).toContain(`Free · until 2026-12-01 08:00 UTC`);
      expect(price).toContain(`Then ${reduced}`);
      // No dated rate applies yet: each charge at its base rate, and no column for it.
      expect(price).toContain("Charge Rate Source Input Free providers.dev · 2026-11-29 Stated with evidence Only source Output Free providers.dev · 2026-11-29 Stated with evidence Only source Reasoning output Unknown — Cache read Free providers.dev · 2026-11-29 Stated with evidence Only source Cache write Unknown —");
      expect(price).toContain(`From 2026-12-01 08:00 UTC Next ${reduced} Whole request From 2027-01-01 08:00 UTC ${list} Whole request`);
      expect(price).not.toMatch(/Applies now|Replaced/);
      // "Free" does not stand alone: who it is free for, in the first sentence of the source's note, before what follows.
      expect(entry).toContain('<p class="price-terms"><span class="label">From the source:</span> Pricing &quot;as of November 9, 2026&quot;, Self-serve tab: &quot;SWE-2 is free for self-serve plans in Devin Desktop and Devin CLI through November 30, 2026 (Pacific time); it does not apply to Devin cloud sessions. <span class="more">…</span></p><p class="price-then">');
    } else if (day.tile === "$0.50 / $2.50") {
      expect(price).toContain("$0.50 input · $2.50 output per 1M tokens · until 2027-01-01 08:00 UTC");
      expect(price).toContain(`Then ${list}`);
      expect(price).toContain("Charge Rate Source Input $0.50 / 1M tokens providers.dev · 2026-11-29 Stated with evidence Only source Output $2.50 / 1M tokens providers.dev · 2026-11-29 Stated with evidence Only source Reasoning output Unknown — Cache read $0.05 / 1M tokens providers.dev · 2026-11-29 Stated with evidence Only source Cache write Unknown —");
      expect(price).toContain(`From 2027-01-01 08:00 UTC Next ${list} Whole request`);
      expect(price).not.toMatch(/From 2026-12-01|Base rate|Applies now|Replaced/);
      expect(entry).not.toContain('class="price-terms"');
    } else {
      expect(price).toContain("$3 input · $15 output per 1M tokens Added login's own price for this entry");
      expect(price).not.toMatch(/until|Then |Next/);
      expect(price).toContain("Charge Rate Source Input $3 / 1M tokens providers.dev · 2026-11-29 Stated with evidence Only source Output $15 / 1M tokens providers.dev · 2026-11-29 Stated with evidence Only source Reasoning output Unknown — Cache read $0.30 / 1M tokens providers.dev · 2026-11-29 Stated with evidence Only source Cache write Unknown —");
      expect(price).not.toMatch(/From 20|Base rate|Applies now|Replaced/);
      expect(entry).not.toContain('class="price-terms"');
    }
  }, 60_000);

  it("gives the same data at two instants of one day between two changes", async () => {
    const first = await builtAt("2026-12-02T04:17:00Z");
    const second = await builtAt("2026-12-02T22:51:00Z");
    expect(first.meta.dataset_version).toBe(second.meta.dataset_version);
    // And another dataset once a change has taken effect, which the deploy gate reads (scripts/lib/deploy-gate.ts).
    expect(builds.get("2026-12-01T07:59:00Z")!.meta.dataset_version).not.toBe(builds.get("2026-12-01T08:00:00Z")!.meta.dataset_version);
  }, 60_000);
});
