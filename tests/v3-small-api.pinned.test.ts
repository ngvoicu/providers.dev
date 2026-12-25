// Opus 5.5 in the published v3 small API: its defaults, and the checks inside its five-minute lifetime.
import { expect, it } from "vitest";
import { get, index } from "./v3-published.ts";

it("gives Opus 5.5 its defaults on /api/v3/entries", () => {
  const opus = index.entries.find(({ provider, model }) => provider === "anthropic" && model === "claude-opus-5-5")!;
  expect(opus.defaults).toEqual({
    input: 4,
    output: 20,
    cache_read: 0.2,
    cache_write: { "5m": 5, "1h": 8 },
    billing: "per_use",
    conditional: true,
    short_s: 300,
    long_s: 3600,
    input_window: 1_000_000,
    max_output: 128_000,
  });
  expect(opus.price).toEqual({ input: 4, output: 20, basis: "per_use", conditional: true });
  expect(opus.limits.input_window).toBe(1_000_000);
});

it("gives Opus 5.5's five minutes 7 of 7 checks inside, of 7 of 13 in all", () => {
  expect(get("anthropic/claude-opus-5-5").cache?.profiles?.["5m"]).toMatchObject({
    rely_on_s: 300,
    source: "measured",
    hit_rate_inside: 1,
    hits_inside: 7,
    checks_inside: 7,
    hits: 7,
    checks: 13,
  });
});
