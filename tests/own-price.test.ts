// A subscription entry with a price of its own: the price the provider documents for the entry itself, declared in
// its override with the provider's page as evidence (billing per_use). Devin's SWE-2 and SWE-2.1 are free in Devin
// Desktop and CLI for a time; the entries say Free, name the page, and carry the dated rates that follow.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { rowHtml } from "../src/core/render.ts";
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
  "swe-2": { free_until: "November 30, 2026", reduced_from: "2026-12-01T08:00:00Z", list_from: "2027-01-01T08:00:00Z", list: [3, 15, 0.3] },
  "swe-2-1": { free_until: "December 8, 2026", reduced_from: "2026-12-09T08:00:00Z", list_from: "2027-01-31T08:00:00Z", list: [2, 10, 0.2] },
} as const;

type Published = { canonical_id?: string; cost?: unknown; providers_dev: { origin: string; pricing: { billing: string; reference_ref: string | null; rules: { meter: string; when: unknown; amount: number }[]; evidence: { url: string }[] }; safe: { price: { source: string | null; agreement: string; sources: { input: number | null; output: number | null; evidence_url: string | null }[] } } } };
/** Devin's published entries, from every shard of the provider. */
const devinEntries = (): Record<string, Published> => {
  const dir = join(ROOT, "data/published/site/data/entries/devin");
  return Object.assign({}, ...readdirSync(dir).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")) as Record<string, Published>));
};

describe("devin/swe-2 and devin/swe-2-1: free in Devin Desktop and CLI, from Devin's models page", () => {
  const overrides = OverrideFile.parse(parseYaml(readFileSync(join(ROOT, "data/authored/overrides/devin.yaml"), "utf8")));

  it.each(Object.entries(ENTRIES))("%s: the override declares rates of 0, then the dated rates, quoting Devin's page", (id, expected) => {
    const declared = overrides.rules.find((item) => item.models?.includes(id) && item.pricing)?.pricing;
    expect(declared).toBeDefined();
    expect(declared!.billing).toBe("per_use");
    expect(declared!.reference_ref).toBeNull();
    const base = declared!.rules!.filter((item) => item.when === null);
    expect(base.map((item) => [item.meter, item.amount])).toEqual([["text.input", 0], ["text.output", 0], ["text.cache_read", 0]]);
    const from = (date: string) => declared!.rules!.filter((item) => item.when?.kind === "predicate" && item.when.value === date).map((item) => item.amount);
    expect(from(expected.reduced_from)).toEqual([0.5, 2.5, 0.05]);
    expect(from(expected.list_from)).toEqual([...expected.list]);
    const docs = declared!.evidence.find((item) => item.url === DOCS);
    expect(docs?.kind).toBe("documented");
    expect(docs?.note.replace(/\s+/g, " ")).toContain(`free for self-serve plans in Devin Desktop and Devin CLI through ${expected.free_until} (Pacific time)`);
  });

  const published = join(ROOT, "data/published/site/data/entries/devin");
  it.skipIf(!existsSync(published)).each(Object.keys(ENTRIES))("%s: published billed per use at 0, providers.dev's price with Devin's page as its source", (id) => {
    const entry = devinEntries()[id]!;
    const { pricing, safe } = entry.providers_dev;
    expect(pricing.billing).toBe("per_use");
    expect(pricing.reference_ref).toBeNull();
    expect(pricing.rules.filter((item) => item.when === null).every((item) => item.amount === 0)).toBe(true);
    expect(pricing.evidence.map((item) => item.url)).toContain(DOCS);
    expect(safe.price.source).toBe("providers.dev");
    expect(safe.price.sources[0]).toMatchObject({ input: 0, output: 0, evidence_url: DOCS });
  });

  // What the headline says depends on when the data was published (src/core/price-at.ts): free before the first
  // change, then the reduced price, then the list price. The rules and the evidence are the same on every day.
  const headline = (generatedAt: string, expected: (typeof ENTRIES)[keyof typeof ENTRIES]): { tile: string; words: string } => {
    const t = Date.parse(generatedAt);
    if (t < Date.parse(expected.reduced_from)) return { tile: "Free", words: "price: free (the provider's price)" };
    const [input, output] = t < Date.parse(expected.list_from) ? ["$0.50", "$2.50"] : [`$${expected.list[0]}`, `$${expected.list[1]}`];
    return { tile: `${input} / ${output}`, words: `price ${input} / ${output} per 1M input / output tokens (the provider's price)` };
  };
  const built = join(ROOT, "dist/entries/devin");
  const builtMeta = join(ROOT, "dist/data/meta.json");
  it.skipIf(!existsSync(join(built, "swe-2.md")) || !existsSync(builtMeta)).each(Object.entries(ENTRIES))("%s: the built page gives the price in effect when it was published, names Devin's page, and dates the changes", (id, expected) => {
    const generatedAt = (JSON.parse(readFileSync(builtMeta, "utf8")) as { generated_at: string }).generated_at;
    const page = readFileSync(join(built, `${id}.md`), "utf8");
    const price = page.slice(page.indexOf("## Price"), page.indexOf("## Prompt caching"));
    const { tile, words } = headline(generatedAt, expected);
    expect(page).toContain(`- Price\n  ${tile}\n  Provider's price\n`);
    expect(page).toContain(words);
    expect(price).toContain(`[docs.devin.ai/desktop/models](${DOCS})`);
    expect(price).toContain(`through ${expected.free_until} (Pacific time)`);
    // The answer first: the price in effect and until when, whose it is, then the rates from the next change.
    const t = Date.parse(generatedAt);
    const stage = t < Date.parse(expected.reduced_from) ? 0 : t < Date.parse(expected.list_from) ? 1 : 2;
    const reduced = `${expected.reduced_from.slice(0, 10)} 08:00 UTC`;
    const list = `${expected.list_from.slice(0, 10)} 08:00 UTC`;
    const [inList, outList, readList] = expected.list.map((amount) => `$${amount.toFixed(amount < 1 ? 2 : 0)}`);
    const rates: string[] = ["Input $0.50, Output $2.50, Cache read $0.05 / 1M tokens", `Input ${inList}, Output ${outList}, Cache read ${readList} / 1M tokens`];
    const now = tile === "Free" ? "Free" : `${tile.replace(" / ", " input · ")} output per 1M tokens`;
    expect(price.split("\n").slice(2, 5)).toEqual([stage === 2 ? now : `${now} · until ${[reduced, list][stage]}`, "", "Devin's own price for this entry"]);
    // While it is free: who it is free for, the first sentence of the source's note, between whose price it is and what follows.
    if (stage === 0) expect(price).toMatch(new RegExp(`Devin's own price for this entry\\n\\nFrom the source: Pricing "as of [^\\n]*through ${expected.free_until} \\(Pacific time\\); it does not apply to Devin cloud sessions\\. …\\n\\nThen `));
    else expect(price).not.toContain("From the source:");
    if (stage < 2) expect(price).toContain(`\n\nThen ${rates[stage]}\n\n`);
    else expect(price).not.toContain("Then ");
    // Each charge at its rate in effect; the base rate beside it once a dated rate applies.
    expect(price).toContain(["| Input | Free |", "| Input | $0.50 / 1M tokens | Free |", `| Input | ${inList} / 1M tokens | Free |`][stage]);
    // The dated changes among the conditional rates, one row each, and where each stands.
    const mark = (at: number): string => (stage === at ? " Next" : stage === at + 1 ? " Applies now" : stage > at + 1 ? " Replaced" : "");
    expect(price).toContain(`| From ${reduced}${mark(0)} | ${rates[0]} | Whole request |`);
    expect(price).toContain(`| From ${list}${mark(1)} | ${rates[1]} | Whole request |`);
    expect(price).not.toContain("$0 /");
  });
});

describe("devin: the models Devin's own list names and its models page prices (the rule of 2026-11-29)", () => {
  const published = join(ROOT, "data/published/site/data/entries/devin");
  it.skipIf(!existsSync(published))("claude-fable-5-2 has Devin's own price and Anthropic's model as its reference model", () => {
    const entry = devinEntries()["claude-fable-5-2"]!;
    expect(entry.canonical_id).toBe("anthropic/claude-fable-5-2");
    expect(entry.cost).toBeUndefined();
    const { pricing, safe } = entry.providers_dev;
    expect(pricing).toMatchObject({ billing: "per_use", reference_ref: null });
    expect(pricing.rules.filter((rule) => rule.when === null).map((rule) => [rule.meter, rule.amount])).toEqual([["text.input", 8], ["text.cache_read", 0.2], ["text.cache_write", 10], ["text.output", 40]]);
    expect(pricing.evidence.map((item) => item.url)).toContain(DOCS);
    expect(safe.price).toMatchObject({ source: "providers.dev", agreement: "single" });
  });
  it.skipIf(!existsSync(published))("SWE-2 Flash is free until 2026-12-04 18:00 UTC, then Devin's dated price", () => {
    const rules = devinEntries()["swe-2-flash"]!.providers_dev.pricing.rules;
    expect(rules.filter((rule) => rule.when === null).map((rule) => rule.amount)).toEqual([0, 0, 0, 0]);
    expect(rules.filter((rule) => rule.when !== null).map((rule) => [rule.meter, rule.amount])).toEqual([["text.input", 0.1], ["text.cache_read", 0.01], ["text.cache_write", 0.125], ["text.output", 0.5]]);
    expect(rules.filter((rule) => rule.when !== null).every((rule) => JSON.stringify(rule.when).includes("2026-12-04T18:00:00Z"))).toBe(true);
  });
  it.skipIf(!existsSync(published))("swe-2-1-lightning is SWE-2.1 Ultrafast, at the price Devin's table gives that model_uid, no cache write", () => {
    const entry = devinEntries()["swe-2-1-lightning"]! as Published & { name: string };
    expect(entry.name).toBe("SWE-2.1 Ultrafast");
    expect(entry.providers_dev.pricing.rules.map((rule) => [rule.meter, rule.amount])).toEqual([["text.input", 5], ["text.cache_read", 0.5], ["text.output", 25]]);
  });
  it.skipIf(!existsSync(published))("a model Devin lists without a price on its page has no entry: gemini-4-carbon, swe-2-lightning", () => {
    const entries = devinEntries();
    for (const id of ["gemini-4-carbon", "gemini-4-hydrogen", "gpt-6-2-sol", "swe-2-lightning"]) expect(entries[id]).toBeUndefined();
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
    "deepseek-v4-1-flash-1017": [0.22, 0.007, null, 0.66, "deepseek/deepseek-v4.1-flash-1017"],
    "gemini-4-argon": [2, 0.1, 2, 10, "google/gemini-4-argon"],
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

  it("Gemini 4 Argon: $2 / $10 until 2026-12-01 08:00 UTC, then $4 / $20 and $0.20 cache reads", () => {
    const later = declared("gemini-4-argon")!.rules!.filter((item) => item.when !== null);
    expect(later.map((item) => [item.meter, item.amount])).toEqual([["text.input", 4], ["text.cache_read", 0.2], ["text.output", 20]]);
    expect(later.every((item) => JSON.stringify(item.when).includes("2026-12-01T08:00:00Z"))).toBe(true);
  });

  it("Muse Wonder, which Devin's page does not price, declares no price of Devin's", () => {
    expect(declared("muse-wonder-1-0")).toBeUndefined();
  });

  const published = join(ROOT, "data/published/site/data/entries/devin");
  it.skipIf(!existsSync(published)).each(Object.entries(DEVIN))("%s: published with Devin's price and the lab's model as its reference model", (id, rates) => {
    const entry = devinEntries()[id]!;
    expect(entry.canonical_id).toBe(rates[4]);
    expect(entry.cost).toBeUndefined();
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
