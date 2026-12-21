import { safeNumber, SAFE_QUANTITIES, writesClash, type PriceStatement, type SourceValue } from "../safe.ts";
import { foldIntroductory } from "../introductory.ts";
import { pricingOf } from "../policies.ts";
import type { Json, JsonObject } from "../merge.ts";
import type { IntroductoryFold, ModelExtension } from "../schema.ts";

import { structuralKey } from "./rules.ts";

type Quantity = (typeof SAFE_QUANTITIES)[number];
const comparable = (item: SourceValue): boolean => !item.withheld && item.value !== null;

function numericConflict(x: ModelExtension, quantity: Exclude<Quantity, "price">, drift: boolean): boolean {
  const sources = x.safe[quantity].sources.filter(comparable);
  const primary = sources.filter(({ source }) => source !== "pi.dev" && source !== "litellm");
  const peers = drift ? sources.filter(({ source }) => source === "pi.dev") : primary;
  const chosen = x.limits.input_window.measurements.filter((item) => item.chosen);
  const clash = (a: SourceValue, b: SourceValue) => safeNumber(quantity, [a, b], chosen).agreement === "differ";
  if (!drift) return primary.some((item, i) => peers.slice(i + 1).some((other) =>
    item.source !== other.source && clash(item, other)));
  // Pi compares against the published primary statement, including a measured acceptance/refusal bracket.
  return primary[0] !== undefined && peers.some((item) => clash(primary[0]!, item));
}

function pricePartsClash(a: Pick<PriceStatement, "input" | "output" | "cache_read" | "cache_write" | "cache_write_lifetimes">, b: typeof a): boolean {
  return (["input", "output", "cache_read"] as const).some((key) => a[key] !== null && b[key] !== null && a[key] !== b[key]) ||
    writesClash(a, b, a.cache_write_lifetimes.length ? null : a.cache_write, b.cache_write_lifetimes.length ? null : b.cache_write);
}

function foldedImport(imported: JsonObject, folds: readonly IntroductoryFold[] | undefined): JsonObject {
  if (!folds || folds.length === 0) return imported;
  let cost: Json | undefined = imported.cost;
  for (const fold of folds) {
    const folded = foldIntroductory(cost, fold);
    if ("cost" in folded) cost = folded.cost;
  }
  return { ...imported, cost: cost as Json };
}

function ruleConflict(x: ModelExtension, imported: JsonObject | undefined, folds?: readonly IntroductoryFold[]): boolean {
  if (!imported || x.access !== "api" || !["providers.dev", "provider-docs"].includes(x.safe.price.source ?? "")) return false;
  // An introductory fold alone is not a disagreement with models.dev: resolve.ts omits models.dev from safe.price.sources
  // only when the folded import matches every published rule (including non-text meters).
  if (x.pricing.introductory !== null && !x.safe.price.sources.some((item) => item.source === "models.dev")) return false;
  const setRates = (rules: ModelExtension["pricing"]["rules"]) => new Map(
    (rules ?? []).filter(({ operation, applies_to }) => operation === "set" && applies_to === "all_usage").map((rule) => [
      structuralKey([rule.meter, rule.currency, rule.unit, rule.when]), rule.amount,
    ]),
  );
  const original = setRates(pricingOf(foldedImport(imported, folds), x.access, null, []).rules);
  return [...setRates(x.pricing.rules)].some(([scope, amount]) => original.has(scope) && original.get(scope) !== amount);
}

function priceConflict(x: ModelExtension, drift: boolean, imported: JsonObject | undefined, folds?: readonly IntroductoryFold[]): boolean {
  const sources = x.safe.price.sources.filter((item) => !item.withheld);
  // A downstream price for a login is neither its API equivalent nor evidence of its actual charge.
  if (drift && x.access !== "api") return false;
  const primary = sources.filter(({ source }) => source !== "pi.dev" && source !== "litellm");
  const peers = drift ? sources.filter(({ source }) => source === "pi.dev") : primary;
  const clashes = (a: PriceStatement, b: PriceStatement): boolean =>
    pricePartsClash(a, b) || (a.tiers ?? []).some((tier) => (b.tiers ?? []).some((other) =>
      tier.input_tokens_above === other.input_tokens_above && pricePartsClash(tier, other)));
  if (drift) return primary[0] !== undefined && peers.some((item) => clashes(primary[0]!, item));
  return ruleConflict(x, imported, folds) || primary.some((item, i) => peers.slice(i + 1).some((other) => item.source !== other.source && clashes(item, other)));
}

export function flagsOf(x: ModelExtension, imported?: JsonObject, folds?: readonly IntroductoryFold[]): { source_conflicts: Quantity[]; client_drift: Quantity[] } {
  const flags = (drift: boolean) => SAFE_QUANTITIES.filter((quantity) =>
    quantity === "price" ? priceConflict(x, drift, imported, folds) : numericConflict(x, quantity, drift));
  return { source_conflicts: flags(false), client_drift: flags(true) };
}
