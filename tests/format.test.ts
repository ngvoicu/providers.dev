import { describe, expect, it } from "vitest";
import { pricingOf } from "../src/core/policies.ts";
import { addResults, cacheResult, documentedCache, profileOf, retentionOf } from "../src/core/cache.ts";
import { compactTokens, compactTokensDown, importDate, shortAge, withCode } from "../src/core/format.ts";
import { emptyInputWindow } from "../src/core/limits.ts";
import type { JsonObject } from "../src/core/merge.ts";
import type { MeasuredLimit } from "../src/core/schema.ts";

import { extensionOf, limitOf } from "./helpers.ts";

/** The publication time a summary is made at (generated_at); nothing in these tests has a price that changes by date. */
const PUBLISHED = "2026-11-14T00:00:00Z";

describe("ages", () => {
  it("keeps age headings short", () => {
    expect([150, 3600, 4500, 86400].map(shortAge)).toEqual(["2.5 min", "1 h", "1 h 15", "24 h"]);
  });
});

describe("a text as HTML", () => {
  it("sets what stands in backticks as code, escaped like the rest, and leaves a single backtick as it is", () => {
    expect(withCode("`counts` is false & cut to `<email>`")).toBe("<code>counts</code> is false &amp; cut to <code>&lt;email&gt;</code>");
    expect(withCode("a ` b")).toBe("a ` b");
  });
});

describe("the date of the models.dev import", () => {
  it("is the day of the import, and is absent for an index from before the field existed", () => {
    expect(importDate({ upstream_fetched_at: "2026-11-13T09:41:00.000Z" })).toBe("2026-11-13");
    expect(importDate({})).toBeUndefined();
  });
});

describe("prices", () => {
  it("writes a price in dollars without noise", async () => {
    const { usd } = await import("../src/core/format.ts");
    expect([usd(10), usd(12.5), usd(0.075), usd(0), usd(1250), usd(0.132), usd(0.000463), usd(0.00001), usd(1.35615), usd(250.126)]).toEqual(["$10", "$12.50", "$0.075", "$0", "$1,250", "$0.132", "$0.000463", "$0.00001", "$1.3562", "$250.13"]);
  });

  it("takes the base price per token and nothing in another unit", async () => {
    const { summarize } = await import("../src/core/entries.ts");
    const model = (cost: unknown) => ({ id: "m", name: "M", cost, providers_dev: extensionOf({ pricing: pricingOf({ cost } as JsonObject, "api", null, []) }) }) as never;
    const priced = summarize("p", model({ text: { input: { price: 10, overrides: [{ when: { context: { gt: 1 } }, price: 20 }] }, output: { price: 50 } } }), 0, PUBLISHED);
    expect([priced.price_in, priced.price_out]).toEqual([10, 50]);
    const perCharacter = summarize("p", model({ text: { input: { price: 15, unit: "character" } } }), 0, PUBLISHED);
    expect([perCharacter.price_in, perCharacter.price_out]).toEqual([null, null]);
    expect(summarize("p", model(undefined), 0, PUBLISHED).price_in).toBeNull();
    // A listed 0 is kept as 0: the page says "Free" or "In plan" by the access method, never "Unknown".
    expect(summarize("p", model({ text: { input: { price: 0 }, output: { price: 0 } } }), 0, PUBLISHED).price_in).toBe(0);
  });
});

describe("measured input", () => {
  it("puts the bounds of an evaluated input limit in the summary", async () => {
    const { summarize } = await import("../src/core/entries.ts");
    const model = (measured: MeasuredLimit[]) => ({ id: "m", name: "M", providers_dev: extensionOf({ origin: "added", access: "subscription", limits: { measured, from_measurement: [], input_window: emptyInputWindow() } }) }) as never;
    const two = summarize("p", model([limitOf({ input_accepted: 915011, input_refused: 922500 }), limitOf({ input_accepted: 920870, input_refused: 921875 })]), 0, PUBLISHED);
    // The widest accepted and the narrowest refused: the real limit is between them.
    expect([two.measured_input_accepted, two.measured_input_refused, two.context]).toEqual([920870, 921875, null]);
    const none = summarize("p", model([limitOf({ context: 1000000, output: 128000 })]), 0, PUBLISHED);
    expect([none.measured_input_accepted, none.measured_input_refused]).toEqual([null, null]);
  });
});

describe("cache evaluations as the API publishes them", () => {
  it("gives every result its counts and its percentage, to two decimals", () => {
    expect(cacheResult("timed", 300, 2, 3)).toEqual({ kind: "timed", age_s: 300, hits: 2, checks: 3, hit_rate_pct: 66.67 });
    expect(cacheResult("control", 0, 3, 3).hit_rate_pct).toBe(100);
    expect(cacheResult("timed", 450, 0, 3).hit_rate_pct).toBe(0);
  });

  it("adds evaluations up by exact age and never folds one age into another", () => {
    const sum = addResults([
      [cacheResult("control", 0, 1, 1), cacheResult("timed", 450, 3, 3), cacheResult("timed", 600, 1, 3)],
      [cacheResult("control", 0, 0, 1), cacheResult("timed", 600, 3, 3), cacheResult("timed", 150, 3, 3)],
    ]);
    expect(sum.map((item) => [item.kind, item.age_s, item.hits, item.checks, item.hit_rate_pct])).toEqual([
      ["control", 0, 1, 2, 50],
      ["timed", 150, 3, 3, 100],
      // 7.5 minutes stays 7.5 minutes; only the two checks at 10 minutes are added together.
      ["timed", 450, 3, 3, 100],
      ["timed", 600, 4, 6, 66.67],
    ]);
  });

  it("calls a lifetime short only when none was asked for, or the shortest documented one", () => {
    const documented = { capabilities: { cache: { explicit: { ttl: ["1h", "5m"] } } } };
    expect([profileOf(null, documented), profileOf("5m", documented), profileOf("1h", documented), profileOf("24h", {})]).toEqual(["short", "short", "long", "long"]);
  });

  it("does not turn documented lifetimes into confirmed request parameters", () => {
    expect(retentionOf(documentedCache({}), [])).toEqual({ support: "unknown", parameter: null, accepted_values: null, default: null, profiles: [], conditions: [], evidence: [] });
    expect(retentionOf(documentedCache({ capabilities: { cache: false } }), [])).toMatchObject({ support: "unsupported", profiles: [] });
    const cases: JsonObject[] = [{ explicit: { ttl: ["5m", "1h"] } }, { implicit: { ttl: ["5m"] }, explicit: { ttl: ["1h"] } }];
    for (const cache of cases) {
      expect(retentionOf(documentedCache({ capabilities: { cache } }), [])).toMatchObject({ support: "unknown", parameter: null, accepted_values: null });
    }
  });
});

describe("compact numbers of tokens", () => {
  it("rounds a limit to the nearest, and a lower bound down, never up", () => {
    // A lower bound ("at least") must stay true: 1,047,604 is "1.04M", not "1.05M".
    expect(compactTokensDown(1047604)).toBe("1.04M");
    expect(compactTokens(1047604)).toBe("1.05M");
    expect(compactTokensDown(915011)).toBe("915K");
    expect(compactTokensDown(915390)).toBe("915K");
    expect(compactTokensDown(999999)).toBe("999K");
    expect(compactTokens(999999)).toBe("1000K");
    expect(compactTokensDown(99999)).toBe("99.99K");
    // Where the number is round, both say the same.
    for (const value of [1000000, 1050000, 1040000, 922000, 128000, 4500, 999, 1]) expect(compactTokensDown(value)).toBe(compactTokens(value));
    expect(compactTokensDown(4509)).toBe("4.5K");
    expect(compactTokensDown(1999999)).toBe("1.99M");
    expect(compactTokensDown(123456789)).toBe("123M");
  });
});
