import type { ReadingJSON as Reading } from "../../../src/core/v3/contract.ts";
import { select } from "../../../src/core/v3/select.ts";
import { said, type PriceDifference, type PricePage } from "./report.ts";

/** The API's billing of a request that names nothing, as the page's `pricing.billing` says it. */
export function billingDifference(page: PricePage, reading: Reading): PriceDifference | null {
  const expected = { per_use: "per_use", reference: "included", not_applicable: "included", unknown: null }[page.pricing.billing];
  const api = select(reading.price?.billing ?? [], { billing_mode: page.access === "subscription" ? "included" : undefined });
  const reference = reading.price?.reference ?? null;
  if (api !== expected) return { field: "price.billing", page: `billing ${page.pricing.billing}`, api: said(api) };
  if (page.access !== "subscription" && reference !== null) return { field: "price.reference", page: "an API entry: no reference", api: said(reference) };
  if (page.pricing.billing === "reference" && page.pricing.reference_ref !== null && (reference?.status !== "known" || reference.ref !== page.pricing.reference_ref)) {
    return { field: "price.reference", page: `API list prices of ${page.pricing.reference_ref}`, api: said(reference) };
  }
  return null;
}
