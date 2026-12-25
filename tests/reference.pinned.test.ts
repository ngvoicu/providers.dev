// What the Claude login's entries are counted at today: Anthropic's API prices.
import { expect, it } from "vitest";
import { summaries } from "./published-rows.ts";

it("counts the Claude login's Opus 5.5 and Fable 5.2 at Anthropic's API prices, with their model's name and output limit", () => {
  const opus = summaries.get("claude-subscription/claude-opus-5-5")!;
  expect([opus.name, opus.family, opus.pricing.reference_ref, opus.price_from, opus.price_in, opus.price_out, opus.max_output]).toEqual(["Claude Opus 5.5", "claude-opus", "anthropic/claude-opus-5-5", "anthropic/claude-opus-5-5", 4, 20, 128000]);
  const fable = summaries.get("claude-subscription/claude-fable-5-2")!;
  expect([fable.name, fable.pricing.reference_ref, fable.price_in, fable.price_out, fable.max_output]).toEqual(["Claude Fable 5.2", "anthropic/claude-fable-5-2", 8, 40, 128000]);
});
