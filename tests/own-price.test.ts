// A subscription entry with a price of its own: the price the provider documents for the entry itself, declared in
// its override with the provider's page as evidence (billing per_use). Devin's SWE-2 and SWE-2.1 are free in Devin
// Desktop and CLI for a time; the entries say Free, name the page, and carry the dated rates that follow.
import { existsSync, readFileSync } from "node:fs";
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

  const published = join(ROOT, "data/published/site/data/entries/devin/0.json");
  it.skipIf(!existsSync(published)).each(Object.keys(ENTRIES))("%s: published billed per use at 0, providers.dev's price with Devin's page as its source", (id) => {
    type Published = { providers_dev: { pricing: { billing: string; reference_ref: string | null; rules: { when: unknown; amount: number }[]; evidence: { url: string }[] }; safe: { price: { source: string | null; sources: { input: number | null; output: number | null; evidence_url: string | null }[] } } } };
    const entry = (JSON.parse(readFileSync(published, "utf8")) as Record<string, Published>)[id]!;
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
    expect(price).toContain("| Input | Free |");
    expect(price).toContain(`| From ${expected.reduced_from.slice(0, 10)} 08:00 UTC | Input | $0.50 / 1M tokens |`);
    expect(price).not.toContain("$0 /");
  });
});
