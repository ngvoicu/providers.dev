// The price conditions of named entries (DeepSeek's peak hours, Claude's usage credits, OpenAI's healthcare promotion):
// kept as a caveat by the calculator's evaluation, and said in its results.
import { expect, it } from "vitest";
import { evaluate, frame, resolveChosen, type Workload } from "../src/core/calc.ts";
import { resultsHtml } from "../src/core/calc-view.ts";
import { pageText } from "./html-text.ts";
import { get, meta } from "./v3-published.ts";

const workload: Workload = { prompt: 100000, fresh: 2000, output: 1000, turns: 6, burst: 1, within_s: 60, gap_s: 120, growth: "fixed" };
/** The first noon UTC from the publication on: outside DeepSeek's peak hours. */
const offPeak = (): string => {
  const noon = Date.parse(`${meta.generated_at.slice(0, 10)}T12:00:00Z`);
  return new Date(noon >= Date.parse(meta.generated_at) ? noon : noon + 86_400_000).toISOString();
};

it.each([
  { provider: "deepseek", model: "deepseek-v4-pro", chosen: {}, at: offPeak(), phrase: /peak hours.*twice/i, promotional: undefined },
  { provider: "claude-subscription", model: "claude-fable-5-2", chosen: { service_tier: "standard", batch: false, billing_mode: "included" }, at: meta.generated_at, phrase: /usage credits/i, promotional: undefined },
  { provider: "openai", model: "gpt-6-astra-healthcare", chosen: { service_tier: "standard", batch: false, region: "global" }, at: meta.generated_at, phrase: /promotional/i, promotional: true },
])("warns of the price condition of $provider/$model", ({ provider, model, chosen, at, phrase, promotional }) => {
  const id = `${provider}/${model}`;
  const entry = get(id);
  expect(entry.price?.promotional).toBe(promotional);
  expect(entry.price?.conditions?.length).toBeGreaterThan(0);
  const evaluationAt = (instant: string) => evaluate(provider, entry, meta.generated_at, { workload, chosen: resolveChosen(frame(entry), chosen).chosen, basis: "measured", through: null, at: instant });
  for (const instant of [meta.generated_at, at]) {
    expect(evaluationAt(instant).caveats.some(({ code, text }) => code === "price_conditions" && text && phrase.test(text)), instant).toBe(true);
  }
  const evaluation = evaluationAt(at);
  expect(evaluation.strategies.find((strategy) => strategy.id === "none")?.state).toBe("known");
  const html = resultsHtml([{ id, at, entry, evaluation }], { basis: "measured", at, workload });
  expect(pageText(html)).toContain("A price condition, not applied:");
  expect(pageText(html)).toMatch(phrase);
  expect(html).toContain(`<code>GET /api/v3/readings/${provider}</code>`);
});
