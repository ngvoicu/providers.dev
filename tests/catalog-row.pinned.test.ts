// The catalog rows of named entries, as they read today.
import { expect, it } from "vitest";
import { inIntroductoryPeriod } from "./helpers.ts";
import { pageText } from "./html-text.ts";
import { publishedRow } from "./published-rows.ts";

it("prints a price per image, a plan's price, the usable input, the source and its warning, and the price until a date", () => {
  expect(pageText(publishedRow("alibaba/qwen-image-2.0"))).toContain("$0.035 / image");
  expect(pageText(publishedRow("alibaba-coding-plan/kimi-k2.5"))).toContain("In plan");

  const haiku = pageText(publishedRow("devin/claude-haiku-5-5"));
  expect(haiku).toContain("≥ 999K");
  expect(haiku).not.toContain("1000K");

  const astra = publishedRow("openai-codex/gpt-6-astra");
  expect(pageText(astra)).toContain("≥ 921K");
  expect(pageText(astra)).not.toContain("922K");
  expect(astra).toContain('<span class="origin pi"');
  expect(astra).toContain('class="warn-sign"');
  expect(pageText(astra)).toContain("Conditional rates");

  expect(pageText(publishedRow("devin/claude-fable-5-2"))).toContain("Short 5 min");
  expect(pageText(publishedRow("claude-subscription/claude-opus-5-5", inIntroductoryPeriod))).toContain("Introductory $4 / $20 until 31 Dec 2098");
});
