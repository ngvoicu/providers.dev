// A subscription entry with a price of its own: the price the provider documents for the entry itself, declared in
// its override with the provider's page as evidence (billing per_use).
import { describe, expect, it } from "vitest";
import { rowHtml } from "../src/core/render/row.ts";
import { priceWords } from "../src/core/page-meta.ts";
import { derivePricing } from "../src/core/policies.ts";
import type { PricingInput, PricingRuleInput } from "../src/core/policy-contract.ts";
import { summaryOf } from "./helpers.ts";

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
