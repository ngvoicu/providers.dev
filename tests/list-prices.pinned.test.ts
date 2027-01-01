// The price rules of the data review of 2026-12-01, as tests:
// - an OpenRouter entry's list price is the price OpenRouter's own model list states (openrouter.ai/api/v1/models),
//   never one endpoint's: every OpenRouter override that sets a base text price quotes the list for each of its
//   models, and sets exactly what it quotes;
// - Claude in Microsoft Foundry is billed at Anthropic's standard per-model rates: Azure's Claude entries have the rates
//   of Anthropic's own entries;
// - a long-context rate is a rule on the size of the request, never free text (Devin);
// - what a source says of a price that no rule can say is pricing.conditions (API 1.19.0), printed with the
//   conditional rates (OpenAI's promotional healthcare price).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { BUILD_FILES, readCatalog } from "../scripts/lib/publication.ts";
import { rowHtml } from "../src/core/render/row.ts";
import { derivePricing } from "../src/core/policies.ts";
import { ext, OverrideFile } from "../src/core/schema.ts";
import { ROOT, summaryOf } from "./helpers.ts";

const PUBLISHED = join(ROOT, "data/published");
const published = existsSync(join(PUBLISHED, BUILD_FILES.catalog));
const OR_LIST = "https://openrouter.ai/api/v1/models";
const overrides = (provider: string) => OverrideFile.parse(parseYaml(readFileSync(join(ROOT, `data/authored/overrides/${provider}.yaml`), "utf8")));
const perMillion = (text: string): number => Number((Number(text) * 1_000_000).toPrecision(12));

/** The `"pricing": {...}` object a listed note quotes for one model id: `<id>: "pricing": {...}`. Null where it quotes none. */
function quotedPricing(note: string, id: string): Record<string, unknown> | null {
  const text = note.replace(/\s+/g, " ");
  const at = text.indexOf(`${id}: "pricing": {`);
  if (at === -1) return null;
  const start = text.indexOf("{", at);
  let depth = 0;
  for (let end = start; end < text.length; end++) {
    if (text[end] === "{") depth++;
    if (text[end] === "}" && --depth === 0) return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  }
  return null;
}

type Cost = { text?: { input?: { price?: number; cache?: { read?: number } }; output?: { price?: number } } };

describe("OpenRouter: an entry's list price is the price its own model list states", () => {
  const rules = overrides("openrouter").rules.filter((rule) => {
    const cost = (rule.set?.cost ?? null) as Cost | null;
    return cost?.text?.input?.price !== undefined || cost?.text?.output?.price !== undefined;
  });

  it("covers the entries whose models.dev price was another (one endpoint's, or the cheaper time window's)", () => {
    expect(rules.flatMap((rule) => rule.models ?? [])).toEqual(expect.arrayContaining(["minimax/minimax-m3.1-flash", "google/gemini-3.8-flash"]));
  });

  it.each(rules.flatMap((rule) => (rule.models ?? []).map((id) => [id, rule] as const)))("%s: sets the prompt, completion and cache-read prices the list quoted in its evidence states", (id, rule) => {
    const listed = rule.evidence.filter((item) => item.kind === "listed" && item.url === OR_LIST);
    expect(listed.length).toBeGreaterThan(0);
    const quoted = listed.map((item) => quotedPricing(item.note ?? "", id)).find((item) => item !== null);
    expect(quoted, `the evidence quotes the list's pricing of ${id}`).toBeTruthy();
    const cost = rule.set!.cost as Cost;
    expect(cost.text?.input?.price).toBe(perMillion(quoted!.prompt as string));
    expect(cost.text?.output?.price).toBe(perMillion(quoted!.completion as string));
    if (quoted!.input_cache_read !== undefined) expect(cost.text?.input?.cache?.read).toBe(perMillion(quoted!.input_cache_read as string));
  });

  const openrouter = published ? readCatalog(PUBLISHED)["openrouter"]!.models : {};
  const rulesOf = (id: string) => ext(openrouter[id]!).pricing.rules ?? [];
  const base = (id: string) => Object.fromEntries(rulesOf(id).filter((rule) => rule.when === null && rule.unit?.name === "token").map((rule) => [rule.meter, rule.amount]));
  const batch = { kind: "predicate", field: "request.batch", op: "eq", value: true };

  it.skipIf(!published)("published: the three at the list's base price", () => {
    expect(base("minimax/minimax-m3.1-flash")).toEqual({ "text.input": 0.15, "text.cache_read": 0.015, "text.output": 0.6 });
    expect(base("minimax/minimax-m3")).toEqual({ "text.input": 0.3, "text.cache_read": 0.06, "text.output": 1.2 });
    expect(base("google/gemini-3.8-flash")).toEqual({
      "text.input": 1.65, "text.cache_read": 0.165, "text.cache_write": 1.733333, "text.output": 8.25, "text.reasoning_output": 8.25,
      "image.input": 1.65, "audio.input": 1.65, "audio.cache_read": 0.165,
    });
  });

  it.skipIf(!published).each(["google/gemini-3.6-flash", "google/gemini-3.7-flash"])("published: %s adds storage to standard and batch input prices on writes", (id) => {
    const writes = rulesOf(id).filter((rule) => rule.meter === "text.cache_write");
    expect(writes.map((rule) => [rule.when, rule.operation, rule.amount])).toEqual([
      [null, "set", 1.583333],
      [batch, "set", 0.833333],
    ]);
  });

  it.skipIf(!published)("published: Gemini 3.8 Flash uses the listed batch rates plus five minutes of storage on writes", () => {
    const rates = rulesOf("google/gemini-3.8-flash").filter((rule) => rule.when !== null);
    expect(rates.map((rule) => [rule.meter, rule.amount, rule.when])).toEqual([
      ["text.input", 0.75, batch],
      ["text.cache_read", 0.075, batch],
      ["text.cache_write", 0.833333, batch],
      ["text.output", 3.75, batch],
      ["text.reasoning_output", 3.75, batch],
      ["image.input", 0.75, batch],
      ["audio.input", 0.75, batch],
      ["audio.cache_read", 0.075, batch],
    ]);
  });

  it.skipIf(!published)("published: MiniMax M3.1 Flash's half price from 15:00 to 01:00 UTC is an off-peak rule, not its base", () => {
    const window = { kind: "any", conditions: [{ kind: "predicate", field: "request.utc_hours", op: "gte", value: "15:00" }, { kind: "predicate", field: "request.utc_hours", op: "lt", value: "01:00" }] };
    const timed = rulesOf("minimax/minimax-m3.1-flash").filter((rule) => rule.when !== null);
    expect(timed.map((rule) => [rule.meter, rule.amount, rule.period, rule.when])).toEqual([
      ["text.input", 0.075, "off_peak", window],
      ["text.cache_read", 0.0075, "off_peak", window],
      ["text.output", 0.3, "off_peak", window],
    ]);
  });
});

describe("Azure: Claude in Microsoft Foundry at Anthropic's standard per-model rates", () => {
  const catalog = published ? readCatalog(PUBLISHED) : {};
  const rulesOf = (provider: string, id: string) => ext(catalog[provider]!.models[id]!).pricing.rules ?? [];
  // The rates of text, each with its condition (size of the request, cache lifetime); multipliers (Anthropic's US-only
  // inference, Fast) are a matter of each platform's own terms and are not compared.
  const textRates = (rules: ReturnType<typeof rulesOf>) => rules.filter((rule) => rule.operation === "set" && rule.meter.startsWith("text.")).map((rule) => [rule.meter, JSON.stringify(rule.when), rule.amount]).sort();

  it.skipIf(!published).each(["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"])("azure/%s has the text rates of anthropic/%s, cache writes by lifetime included", (id) => {
    expect(textRates(rulesOf("azure", id))).toEqual(textRates(rulesOf("anthropic", id)));
  });
});

describe("a long-context rate is a rule on the size of the request, never free text", () => {
  it.each(["data/authored/providers/devin.yaml", "data/authored/overrides/devin.yaml"])("%s keeps no long-context rate in unparsed", (file) => {
    expect(readFileSync(join(ROOT, file), "utf8")).not.toContain("path: long_context");
  });
});

describe("pricing.conditions: what the source says of a price that no rule can say", () => {
  const promo = "OpenAI calls this price promotional, available at least through December 31, 2026. It states no price for after that.";
  const healthcare = ["gpt-6.2-astra-healthcare", "gpt-6.2-sol-healthcare", "gpt-6-astra-healthcare", "gpt-6.1-sol-healthcare"];

  it("OpenAI's four healthcare entries say their price is promotional, quoting OpenAI's page, and change no rate", () => {
    const rule = overrides("openai").rules.find((item) => item.price_conditions);
    expect(rule?.models).toEqual(healthcare);
    expect(rule?.price_conditions).toEqual([promo]);
    expect(rule?.set).toBeUndefined();
    expect(rule?.evidence[0]?.note?.replace(/\s+/g, " ")).toContain("GPT-6.2 Astra Healthcare, GPT-6.2 Sol Healthcare, GPT-6 Astra Healthcare, and GPT-6.1 Sol Healthcare promotional pricing is available at least through December 31, 2026.");
  });

  it("a stated condition marks the price in a list as conditional, as a conditional rule does", () => {
    const unit = { name: "token", quantity: 1000000 };
    const pricing = derivePricing({ coverage: "partial", billing: "per_use", reference_ref: null, rule_order: "listed", unparsed: [], evidence: [], rules: [{ id: "in", when: null, meter: "text.input", operation: "set", amount: 2, currency: "USD", unit, applies_to: "all_usage", source_path: null }] });
    const today = { today: { date: new Date("2026-12-01T00:00:00Z"), stale_after_days: 90 } };
    expect(rowHtml(summaryOf({ price_in: 2, price_out: null, pricing }), today)).not.toContain("Conditional rates");
    expect(rowHtml(summaryOf({ price_in: 2, price_out: null, pricing: { ...pricing, conditions: [promo] } }), today)).toContain("Conditional rates");
  });

  const built = join(ROOT, "dist/entries/openai");
  it.skipIf(!existsSync(join(built, "gpt-6.2-sol-healthcare.md"))).each(healthcare)("the built page of openai/%s prints the condition among the conditional rates, beside its price", (id) => {
    const page = readFileSync(join(built, `${id}.md`), "utf8");
    const rates = page.slice(page.indexOf("### Conditional rates"), page.indexOf("### Request controls"));
    expect(rates).toContain(promo);
    expect(rates).toContain("The rates above");
  });
});
