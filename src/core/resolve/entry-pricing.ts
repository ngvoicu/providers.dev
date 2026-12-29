// Step 6 of resolve(), one entry, parts 2 and 6: the entry's price, and the dates of what providers.dev states of it.
import type { RetentionEvidence } from "../cache.ts";
import { introductoryPrice } from "../introductory.ts";
import { clone, declaredTextCost, isObject, type JsonObject } from "../merge.ts";
import { priceParts, pricingOf } from "../policies.ts";
import type { Pricing } from "../policy-contract.ts";
import type { Dated, SafeQuantity } from "../safe.ts";
import type { Evidence, PublishedModel } from "../schema.ts";
import type { IntroductoryFolds } from "./overrides.ts";
import { newestSource, type EntrySources } from "./sources.ts";
import { listsPrice, modelExt, splitRef, type DraftModel, type ResolveState } from "./state.ts";

/** Where a field of `owner` comes from: the models.dev import, or providers.dev's own sources for it. */
export type SourcesOf = (owner: PublishedModel, ownerRef: string, field: string, imported: string, except?: (path: string) => boolean) => RetentionEvidence[];

/** Part 2: the price of the entry, and the entry whose price it is. */
export interface EntryPrice {
  ownPrice: boolean;
  reference: string | null;
  priced: PublishedModel;
  pricedRef: string;
  pricing: Pricing;
  withConditions: (stated: Pricing, from?: Pricing | null) => Pricing;
}

export function entryPricing(
  shared: Pick<ResolveState, "lookup" | "issues" | "priceReferences" | "pricingDeclarations" | "priceConditions"> & Pick<EntrySources, "labEntry"> & IntroductoryFolds,
  { model, extension, ref, sourcesOf }: { model: PublishedModel; extension: DraftModel; ref: string; sourcesOf: SourcesOf },
): EntryPrice {
  const { lookup, pricingDeclarations, priceConditions, labEntry, foldedOf, introductoryCost } = shared;
  // Plan access and billing are independent. Unless the entry has its vendor's own price, its rates are
  // the named API entry's list price or the lab's API price for its canonical model.
  const declaredPrice = pricingDeclarations.get(model);
  const ownPrice = declaredPrice?.billing === "per_use" || (extension.origin === "added" && model.cost !== undefined);
  // Pick the API before computing costs, evidence and safe values so every mirror uses its entire policy.
  const selected = shared.priceReferences.get(model);
  let invalidReference = false;
  if (selected) {
    const api = lookup(selected.ref);
    const policy = api && pricingDeclarations.get(api);
    const related = typeof model.canonical_id === "string" && model.canonical_id === (api?.canonical_id ?? selected.ref);
    if (extension.access !== "subscription" || ownPrice || declaredPrice || !api || api === model || !related ||
        modelExt(api).access !== "api" || shared.priceReferences.has(api) || policy?.reference_ref ||
        (policy ? policy.billing !== "per_use" || !policy.rules?.some((r) => r.operation === "set" && r.amount > 0) : !isObject(api.cost) || !listsPrice(api.cost))) {
      invalidReference = true;
      shared.issues.push({ level: "error", code: "invalid-authored", target: ref, message: `Invalid price_reference ${selected.ref} for ${ref}. A subscription without its own price must name a paid API for the same canonical model.` });
    }
  }
  const named = extension.inherited?.from;
  const namedModel = lookup(named);
  const namedReference = namedModel && modelExt(namedModel).access === "api" && isObject(namedModel.cost) && listsPrice(namedModel.cost) ? named : null;
  const reference = extension.access !== "subscription" || ownPrice || invalidReference ? null : selected?.ref ?? namedReference ?? labEntry(model);
  const priced = (reference ? lookup(reference) : undefined) ?? model;
  const pricedRef = reference ?? ref;
  if (reference && priced.cost !== undefined) {
    model.cost = clone(priced.cost);
    if (extension.inherited?.from === reference) extension.inherited.fields.push("cost");
  }
  const sourceDeclaration = reference ? pricingDeclarations.get(priced) : undefined;
  const priceDeclaration = declaredPrice ?? (sourceDeclaration ? { ...sourceDeclaration, billing: "reference" as const, reference_ref: reference } : undefined);
  const priceNote = reference
    ? `The cost models.dev records for ${reference}: the API list price this subscription entry refers to. Rules are in the order models.dev applies them.`
    : "The cost models.dev records for this entry. Rules are in the order models.dev applies them: base prices, overrides in their order, then multipliers.";
  const pricing = pricingOf(priced, extension.access, reference, sourcesOf(priced, pricedRef, "cost", priceNote), priceDeclaration, ownPrice);
  if (extension.access === "subscription" && extension.origin === "added" && declaredPrice?.billing === "per_use" && model.cost === undefined) {
    const cost = declaredTextCost(priceParts(pricing));
    if (cost !== undefined) model.cost = cost;
  }
  // An all-zero import on an unpriced plan is a placeholder for the plan, not a rate.
  if (pricing.billing === "not_applicable" && extension.access === "subscription" && isObject(model.cost) && !listsPrice(model.cost)) delete model.cost;
  // What the source states of the price beyond its rules: the priced entry's, so a reference carries those of the
  // API entry it refers to, then what its own provider states of that price for the entry (a subscription's
  // terms: when its tokens are billed at those rates). Its evidence is the price's evidence too.
  const ownConditions = priced === model ? undefined : priceConditions.get(model);
  const pricedConditions = priceConditions.get(priced);
  const conditions = ownConditions && pricedConditions
    ? { texts: [...pricedConditions.texts, ...ownConditions.texts], evidence: [...pricedConditions.evidence, ...ownConditions.evidence] }
    : ownConditions ?? pricedConditions;
  /** A price with what providers.dev states of it beyond its rules (`price_conditions`), and their evidence. */
  const withConditions = (stated: Pricing, from: Pricing | null = null): Pricing => {
    if (from) stated.introductory = from.introductory;
    if (selected && reference === selected.ref) {
      for (const { kind, url, date, note } of selected.evidence) {
        stated.evidence.push({ kind, url, date, note: note ?? `The API reference for ${ref}.` });
      }
    }
    if (!conditions || stated.rules === null) return stated;
    stated.conditions = [...conditions.texts];
    for (const source of conditions.evidence) {
      if (!stated.evidence.some((item) => item.kind === source.kind && item.url === source.url && item.date === source.date && item.note === (source.note ?? ""))) stated.evidence.push({ kind: source.kind, url: source.url, date: source.date, note: source.note ?? "" });
    }
    return stated;
  };
  withConditions(pricing);
  // The introductory price the rates follow, where providers.dev folded one into the priced entry's cost (step
  // 4a): from which day the rates are the price, and the text price until then. A reference carries that of the
  // API entry it refers to. A declared price folds nothing.
  const folds = priceDeclaration ? undefined : foldedOf.get(pricedRef);
  if (folds && pricing.rules !== null) pricing.introductory = introductoryPrice(folds, introductoryCost.get(pricedRef));
  return { ownPrice, reference, priced, pricedRef, pricing, withConditions };
}

/** Part 6: the entry whose price it is, as models.dev has it, and the date of each quantity providers.dev states. */
export interface OwnDates {
  ownerParts: { provider: string; model: string } | null;
  importedOwner: JsonObject | undefined;
  ownDates: Record<SafeQuantity, Dated>;
}

export function entryOwnDates(
  shared: Pick<ResolveState, "input" | "pricingDeclarations"> & Pick<EntrySources, "drafts">,
  { id, model, declared, extension, priced, reference }: { id: string; model: PublishedModel; declared: readonly Evidence[]; extension: DraftModel; priced: PublishedModel; reference: string | null },
): OwnDates {
  const { input, pricingDeclarations, drafts } = shared;
  // The safe values (docs/design/sources-side-by-side.md): what providers.dev measured, what it states of its own and
  // models.dev, each read from the entry; what models.dev states is read from the entry as imported, before any override.
  const draftOwn = drafts.get(model)!;
  const correctionsOf = (owner: DraftModel, touches: (path: string) => boolean): Dated =>
    newestSource((owner.provenance ?? []).filter((change) => touches(change.path)).flatMap((change) => change.evidence));
  const addedOwn = (owner: DraftModel, listed: boolean): Dated =>
    newestSource([...(owner.evidence ?? []), ...declared].filter((source) => listed || source.kind !== "listed"));
  // A correction of the field comes first, on an added entry too (as `lifetimeSource` and `limitSource` read it):
  // its evidence is what the value rests on. An added entry with no correction of the field: its own evidence.
  const ownOf = (touches: (path: string) => boolean, listed: boolean): Dated => {
    const corrected = correctionsOf(draftOwn, touches);
    return extension.origin === "added" && corrected.date === null ? addedOwn(draftOwn, listed) : corrected;
  };
  // The price is the entry's whose price it is: on a subscription entry, the API entry it refers to (2.4).
  const priceDraft = drafts.get(priced);
  const ownerParts = priced === model ? { provider: id, model: model.id } : splitRef(reference ?? "");
  const importedOwner = ownerParts && priceDraft?.origin === "upstream" ? (input.upstream[ownerParts.provider]?.models[ownerParts.model] as JsonObject | undefined) : undefined;
  const priceOwn: Dated = (() => {
    const declaration = pricingDeclarations.get(priced)?.evidence ?? [];
    if (!priceDraft) return { date: null, evidence_url: null };
    if (priceDraft.origin === "added") return newestSource([...(priceDraft.evidence ?? []), ...declaration].filter((source) => source.kind !== "listed"));
    return newestSource([...(priceDraft.provenance ?? []).filter((change) => change.path === "cost" || change.path.startsWith("cost.")).flatMap((change) => change.evidence), ...declaration]);
  })();
  const ownDates: Record<SafeQuantity, Dated> = {
    input_window: ownOf((path) => ["limit", "limit.input", "limit.context"].includes(path), true),
    max_output: ownOf((path) => ["limit", "limit.output"].includes(path), true),
    cache_short: ownOf((path) => path === "capabilities" || path === "capabilities.cache" || path.startsWith("capabilities.cache."), false),
    cache_long: ownOf((path) => path === "capabilities" || path === "capabilities.cache" || path.startsWith("capabilities.cache."), false),
    price: priceOwn,
  };
  return { ownerParts, importedOwner, ownDates };
}
