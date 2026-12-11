// A subscription entry with a price of its own: the price the provider documents for the entry itself, declared in
// its override with the provider's page as evidence (billing per_use). Devin's SWE-2 and SWE-2.1 are free in Devin
// Desktop and CLI for a time, then reduced, then at list price; the entries show the list price only (the owner's
// word, 2026-11-30), name the page, and say the free and reduced prices are not shown.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { rowHtml } from "../src/core/render/row.ts";
import { priceWords } from "../src/core/page-meta.ts";
import { derivePricing } from "../src/core/policies.ts";
import { OverrideFile } from "../src/core/schema.ts";
import type { PricingInput, PricingRuleInput } from "../src/core/policy-contract.ts";
import { ROOT, summaryOf } from "./helpers.ts";

const DOCS = "https://docs.devin.ai/desktop/models";
const unit = { name: "token", quantity: 1000000 };
const rule = (id: string, meter: string, amount: number, from: string | null): PricingRuleInput => ({
  id, when: from === null ? null : { kind: "predicate", field: "request.date", op: "gte", value: from }, meter, operation: "set", amount, currency: "USD", unit, applies_to: "all_usage", source_path: null,
});
const own = (input: number, output: number): PricingInput => ({
  coverage: "partial", billing: "per_use", reference_ref: null, rule_order: "listed", unparsed: [],
  rules: [rule("in", "text.input", input, null), rule("out", "text.output", output, null), rule("later.in", "text.input", 3, "2027-01-01")],
  evidence: [{ kind: "documented", url: DOCS, date: "2026-11-29", note: "Free through a date." }],
});
const today = { date: new Date("2026-11-29T00:00:00Z"), stale_after_days: 90 };
const summary = (input: number, output: number, access: "subscription" | "api" = "subscription") =>
  summaryOf({ access, origin: "added", price_in: input, price_out: output, pricing: derivePricing(own(input, output)) });
const row = (input: number, output: number, access: "subscription" | "api" = "subscription"): string => rowHtml(summary(input, output, access), { today });

describe("a subscription entry's own price", () => {
  it("says Free where the provider's price is 0, marked as the provider's price, and no $0", () => {
    const html = row(0, 0);
    expect(html).toContain('<span class="price">Free</span>');
    expect(html).toContain('<span class="price-from">Provider\'s price</span>');
    expect(html).not.toContain("$0");
    expect(html).not.toContain("Listed price");
    expect(html).not.toContain("API price");
    expect(html).toContain("Conditional rates");
  });

  it("prints a price of its own that is not 0 as a price, still the provider's", () => {
    const html = row(0.5, 2.5);
    expect(html).toContain("$0.50");
    expect(html).toContain("Provider's price");
    expect(html).not.toContain(">Free<");
  });

  it("leaves a listed 0 of an API entry as the source has it", () => {
    expect(row(0, 0, "api")).toContain("$0");
    expect(row(0, 0, "api")).not.toContain(">Free<");
  });

  it("says free in the page's description", () => {
    expect(priceWords(summary(0, 0))).toBe("price: free (the provider's price), with conditional rates");
  });
});

// The entries as authored, as published and as built (the last two where `npm run data` and `npm run build` have run).
const ENTRIES = {
  "swe-2": { list: [3, 15, 0.3] },
  "swe-2-1": { reduced_until: "January 30, 2027", list: [2, 10, 0.2] },
} as const;

type Published = { canonical_id?: string; cost?: unknown; providers_dev: { origin: string; pricing: { billing: string; reference_ref: string | null; rules: { meter: string; when: unknown; amount: number }[]; evidence: { url: string }[] }; safe: { price: { source: string | null; agreement: string; sources: { input: number | null; output: number | null; evidence_url: string | null }[] } } } };
/** Devin's published entries, from every shard of the provider. */
const devinEntries = (): Record<string, Published> => {
  const dir = join(ROOT, "data/published/site/data/entries/devin");
  return Object.assign({}, ...readdirSync(dir).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")) as Record<string, Published>));
};

describe("devin/swe-2 and devin/swe-2-1: Devin's list price, from Devin's models page", () => {
  const overrides = OverrideFile.parse(parseYaml(readFileSync(join(ROOT, "data/authored/overrides/devin.yaml"), "utf8")));

  it.each(Object.entries(ENTRIES))("%s: the override declares the list rates with evidence from Devin's page", (id, expected) => {
    const declared = overrides.rules.find((item) => item.models?.includes(id) && item.pricing)?.pricing;
    expect(declared).toBeDefined();
    expect(declared!.billing).toBe("per_use");
    expect(declared!.reference_ref).toBeNull();
    expect(declared!.rules!.every((item) => item.when === null)).toBe(true);
    expect(declared!.rules!.map((item) => [item.meter, item.amount])).toEqual([["text.input", expected.list[0]], ["text.output", expected.list[1]], ["text.cache_read", expected.list[2]]]);
    const docs = declared!.evidence.find((item) => item.url === DOCS);
    expect(docs?.kind).toBe("documented");
    const note = docs!.note.replace(/\s+/g, " ");
    if (id === "swe-2") {
      expect(note).toContain("$3.00 per million input tokens, $15.00 per million output tokens and $0.30 per million cache reads");
      expect(note).not.toMatch(/November 30|December 1|free for self-serve/i);
      return;
    }
    const { reduced_until } = ENTRIES["swe-2-1"];
    expect(note).toContain("$2.00 per million input tokens, $10.00 per million output tokens and $0.20 per million cache reads");
    expect(note).toContain("free with no end date in Devin Desktop and Devin CLI on Pro, Max, and Teams plans (this does not apply to Devin cloud sessions)");
    expect(note).toContain(`through ${reduced_until} (Pacific time), and list pricing applies afterward`);
    expect(note).toContain("SWE-2.1 Ultrafast is not part of the offer");
    expect(note).not.toMatch(/December 8|free for self-serve/i);
  });

  const published = join(ROOT, "data/published/site/data/entries/devin");
  it.skipIf(!existsSync(published)).each(Object.entries(ENTRIES))("%s: published billed per use at the list price, providers.dev's price with Devin's page as its source", (id, expected) => {
    const entry = devinEntries()[id]!;
    const { pricing, safe } = entry.providers_dev;
    expect(pricing.billing).toBe("per_use");
    expect(pricing.reference_ref).toBeNull();
    expect(pricing.rules.map((item) => [item.meter, item.when, item.amount])).toEqual([["text.input", null, expected.list[0]], ["text.output", null, expected.list[1]], ["text.cache_read", null, expected.list[2]]]);
    expect(pricing.evidence.map((item) => item.url)).toContain(DOCS);
    expect(safe.price.source).toBe("providers.dev");
    expect(safe.price.sources[0]).toMatchObject({ input: expected.list[0], output: expected.list[1], evidence_url: DOCS });
  });

  const built = join(ROOT, "dist/entries/devin");
  it.skipIf(!existsSync(join(built, "swe-2.md"))).each(Object.entries(ENTRIES))("%s: the built page gives the list price, names Devin's page, and no free or dated price", (id, expected) => {
    const page = readFileSync(join(built, `${id}.md`), "utf8");
    const price = page.slice(page.indexOf("## Price"), page.indexOf("## Prompt caching"));
    const [input, output, read] = expected.list.map((amount) => `$${amount.toFixed(amount < 1 ? 2 : 0)}`);
    // The tile: the price, what it is, its source and date (providers.dev, with Devin's page as its evidence), whose it is.
    expect(page).toMatch(new RegExp(`- Price\\n  \\${input} / \\${output}\\n  Input / output, per 1M tokens\\n  providers\\.dev · \\d{4}-\\d\\d-\\d\\d\\n  Provider's price\\n`));
    expect(page).toContain(`price ${input} / ${output} per 1M input / output tokens (the provider's price)`);
    expect(price).toContain(`[docs.devin.ai/desktop/models](${DOCS})`);
    expect(price.split("\n").slice(2, 5)).toEqual([`${input} input · ${output} output per 1M tokens`, "", "Devin's own price for this entry"]);
    // Each charge, its rate, and its Source: providers.dev, linked to Devin's page, stated with evidence.
    expect(price).toContain(`| Input | ${input} / 1M tokens | [providers.dev](${DOCS}) · `);
    expect(price).toContain(`| Cache read | ${read} / 1M tokens | [providers.dev](${DOCS}) · `);
    expect(price).toContain("<br>Stated with evidence<br>Only source |");
    // Free and dated words only in the quoted evidence: none in the headline or the tables.
    const shown = [...price.split("\n").slice(0, 5), price.slice(price.indexOf("| Charge"))].join("\n");
    expect(shown).not.toMatch(/Free|until 20|Then |From 20\d\d-\d\d-\d\d|Next|Applies now|Replaced/);
    expect(price).not.toContain("$0 /");
  });
});

describe("devin: the models Devin's own list names and its models page prices (the rule of 2026-11-29)", () => {
  const published = join(ROOT, "data/published/site/data/entries/devin");
  it.skipIf(!existsSync(published))("claude-fable-5-2 has Devin's own price and Anthropic's model as its reference model", () => {
    const entry = devinEntries()["claude-fable-5-2"]!;
    expect(entry.canonical_id).toBe("anthropic/claude-fable-5-2");
    expect(entry.cost).toEqual({ text: { input: { price: 8, cache: { read: 0.2, write: 10 } }, output: { price: 40 } } });
    const { pricing, safe } = entry.providers_dev;
    expect(pricing).toMatchObject({ billing: "per_use", reference_ref: null });
    expect(pricing.rules.filter((rule) => rule.when === null).map((rule) => [rule.meter, rule.amount])).toEqual([["text.input", 8], ["text.cache_read", 0.2], ["text.cache_write", 10], ["text.output", 40]]);
    expect(pricing.evidence.map((item) => item.url)).toContain(DOCS);
    expect(safe.price).toMatchObject({ source: "providers.dev", agreement: "single" });
  });
  it.skipIf(!existsSync(published))("SWE-2 Flash shows the price after its free period, nothing dated", () => {
    const rules = devinEntries()["swe-2-flash"]!.providers_dev.pricing.rules;
    expect(rules.map((rule) => [rule.meter, rule.when, rule.amount])).toEqual([["text.input", null, 0.1], ["text.cache_read", null, 0.01], ["text.cache_write", null, 0.125], ["text.output", null, 0.5]]);
  });
  it.skipIf(!existsSync(published)).each(["gemini-3-7-flash", "gemini-3-8-flash"])("%s shows its regular input and output price, no cache price the page does not give, nothing dated", (id) => {
    const rules = devinEntries()[id]!.providers_dev.pricing.rules;
    expect(rules.map((rule) => [rule.meter, rule.when, rule.amount])).toEqual([["text.input", null, 1.5], ["text.output", null, 7.5]]);
  });
  it("no Devin entry declares a dated price: promotional, introductory and reduced prices are not shown (the owner's word, 2026-11-30)", () => {
    for (const file of ["data/authored/overrides/devin.yaml", "data/authored/providers/devin.yaml"]) expect(readFileSync(join(ROOT, file), "utf8")).not.toContain("request.date");
  });
  it.skipIf(!existsSync(published))("swe-2-1-lightning is SWE-2.1 Ultrafast, at the price Devin's table gives that model_uid, no cache write", () => {
    const entry = devinEntries()["swe-2-1-lightning"]! as Published & { name: string };
    expect(entry.name).toBe("SWE-2.1 Ultrafast");
    expect(entry.providers_dev.pricing.rules.map((rule) => [rule.meter, rule.amount])).toEqual([["text.input", 5], ["text.cache_read", 0.5], ["text.output", 25]]);
  });
  it.skipIf(!existsSync(published))("a model Devin lists without a price on its page has no entry: gemini-4-carbon, swe-2-lightning", () => {
    const entries = devinEntries();
    for (const id of ["gemini-4-carbon", "gemini-4-hydrogen", "swe-2-lightning"]) expect(entries[id]).toBeUndefined();
  });
});

// The entries measured on Devin whose model Devin's models page prices: Devin's price, billed per use, with the lab's
// model still the reference model (canonical_id). Muse Wonder, which the page does not price, keeps the lab's API
// price as a reference.
describe("devin: the measured entries whose model Devin's models page prices", () => {
  const overrides = OverrideFile.parse(parseYaml(readFileSync(join(ROOT, "data/authored/overrides/devin.yaml"), "utf8")));
  const declared = (id: string) => overrides.rules.find((item) => item.models?.includes(id) && item.pricing)?.pricing;
  // [input, cache read, cache write (null = none), output], as Devin's page lists them on 2026-11-29.
  const DEVIN: Record<string, [number, number, number | null, number, string | null]> = {
    "claude-haiku-5-5": [0.1, 0.01, 0.125, 0.5, "anthropic/claude-haiku-5-5"],
    "claude-opus-5-5": [4, 0.2, 5, 20, "anthropic/claude-opus-5-5"],
    "claude-sonnet-5-5": [2, 0.1, 2.5, 10, "anthropic/claude-sonnet-5-5"],
    "deepseek-v4-pro": [1.32, 0.044, null, 3.96, "deepseek/deepseek-v4-pro-0813"],
    "deepseek-v4-1-flash-1017": [0.30, 0.006, null, 1.20, "deepseek/deepseek-v4.1-flash-1017"],
    "gemini-4-argon": [4, 0.2, null, 20, "google/gemini-4-argon"],
    "gemini-4-neon": [3, 0.15, 3, 15, "google/gemini-4-neon"],
    "glm-5-3": [1.4, 0.26, null, 4.4, "zhipuai/glm-5.3"],
    "gpt-6-astra": [10, 1, 12.5, 50, "openai/gpt-6-astra"],
    "gpt-6-luna": [0.1, 0.01, 0.125, 0.5, "openai/gpt-6-luna"],
    "gpt-6-1-sol": [2, 0.1, 2.5, 10, "openai/gpt-6.1-sol"],
    "gpt-6-1-terra": [1, 0.05, 1.25, 5, "openai/gpt-6.1-terra"],
    "grok-4-7": [2, 0.5, null, 6, "xai/grok-4.7"],
    "kimi-k3": [3, 0.3, null, 15, "moonshotai/kimi-k3"],
    "kimi-k3-1-pro": [2, 0.2, null, 10, "moonshotai/kimi-k3.1-pro"],
    "nemotron-3-5-super": [0.2, 0.04, null, 0.5, "nvidia/nemotron-3.5-super-120b-a12b"],
  };
  const base = ([input, read, write, output]: (typeof DEVIN)[string]) => [["text.input", input], ["text.cache_read", read], ...(write === null ? [] : [["text.cache_write", write]]), ["text.output", output]];

  it.each(Object.entries(DEVIN))("%s: the override declares Devin's rates, billed per use, quoting Devin's page", (id, rates) => {
    const pricing = declared(id);
    expect(pricing).toMatchObject({ billing: "per_use", reference_ref: null });
    expect(pricing!.rules!.filter((item) => item.when === null).map((item) => [item.meter, item.amount])).toEqual(base(rates));
    expect(pricing!.evidence.some((item) => item.kind === "documented" && item.url === DOCS)).toBe(true);
  });

  it("Gemini 4 Argon: the regular $4 / $20 and $0.20 cache reads, nothing dated, and the source note carries only regular rates", () => {
    const pricing = declared("gemini-4-argon")!;
    expect(pricing.rules!.every((item) => item.when === null)).toBe(true);
    const note = pricing.evidence.find((item) => item.url === DOCS)!.note;
    expect(note).toContain("$4.00 per million input tokens, $20.00 per million output tokens and $0.20 per million cache reads");
    expect(note).not.toMatch(/introductory|December 1|until/i);
  });

  it("Muse Wonder, which Devin's page does not price, declares no price of Devin's", () => {
    expect(declared("muse-wonder-1-0")).toBeUndefined();
  });

  const published = join(ROOT, "data/published/site/data/entries/devin");
  it.skipIf(!existsSync(published)).each(Object.entries(DEVIN))("%s: published with Devin's price and the lab's model as its reference model", (id, rates) => {
    const entry = devinEntries()[id]!;
    expect(entry.canonical_id).toBe(rates[4]);
    const { pricing, safe } = entry.providers_dev;
    expect(pricing).toMatchObject({ billing: "per_use", reference_ref: null });
    expect(pricing.rules.filter((rule) => rule.when === null).map((rule) => [rule.meter, rule.amount])).toEqual(base(rates));
    expect(safe.price.source).toBe("providers.dev");
    expect(safe.price.sources[0]).toMatchObject({ evidence_url: DOCS });
  });

  it.skipIf(!existsSync(published))("muse-wonder-1-0 keeps Meta's API price as a reference", () => {
    const { pricing } = devinEntries()["muse-wonder-1-0"]!.providers_dev;
    expect(pricing.billing).toBe("reference");
    expect(pricing.reference_ref).toBe("meta/muse-wonder-1.0");
  });
});
