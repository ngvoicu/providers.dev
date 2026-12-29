// Step 6 of resolve(), one entry, part 7: the entry as models.dev states it and as its provider's documentation states
// it, read side by side (docs/design/sources-side-by-side.md).
import type { CacheDocumentation, EntryCache } from "../cache.ts";
import { foldIntroductory } from "../introductory.ts";
import { positiveLimit } from "../limits.ts";
import { isObject, type Json, type JsonObject } from "../merge.ts";
import { pricingOf } from "../policies.ts";
import type { Pricing } from "../policy-contract.ts";
import { docsDates } from "../provider-docs.ts";
import { docsDiffer, SAFE_QUANTITIES, type ClientKind, type Dated, type EntryReading, type SafeQuantity } from "../safe.ts";
import type { PublishedModel } from "../schema.ts";
import type { IntroductoryFolds } from "./overrides.ts";
import { docsNote, readingOf, type Documented, type EntrySources } from "./sources.ts";
import type { DraftModel, ResolveState } from "./state.ts";

type ReadingsShared = Pick<ResolveState, "issues"> & Pick<EntrySources, "importedOf" | "documentedBy" | "notApplied"> & Pick<IntroductoryFolds, "foldedOf">;

/** What part 7 reads of the parts before it. */
interface ReadingsInputs {
  id: string;
  model: PublishedModel;
  ownerParts: { provider: string; model: string } | null;
  importedOwner: JsonObject | undefined;
  extension: DraftModel;
  reference: string | null;
  ownPrice: boolean;
  fromMeasurement: readonly string[];
  cache: EntryCache;
  docsOwn: Documented | undefined;
  ref: string;
  pricing: Pricing;
  documented: CacheDocumentation;
}

/** Part 7: the readings of the entry that the safe values compare, and the documentation not applied to it. */
export interface EntryReadings {
  contextOf: number | null;
  kindOf: (profile: "short" | "long") => ClientKind | null;
  docsPricing: Pricing | null;
  documentedReading: EntryReading | null;
  documentedAt: Record<SafeQuantity, Dated>;
  importedReading: EntryReading;
  silenced: Documented | undefined;
}

export function entryReadings(shared: ReadingsShared, { id, model, ownerParts, importedOwner, extension, reference, ownPrice, fromMeasurement, cache, docsOwn, ref, pricing, documented }: ReadingsInputs): EntryReadings {
  const { issues, importedOf, documentedBy, notApplied, foldedOf } = shared;
  const imported = importedOf(id, model);
  // models.dev's price after the introductory rules providers.dev folds (step 4a), so that a fold alone is no
  // disagreement; any other difference still is one.
  const importedPriced = ((): JsonObject | undefined => {
    const applied = ownerParts ? foldedOf.get(`${ownerParts.provider}/${ownerParts.model}`) : undefined;
    if (!importedOwner || !applied) return importedOwner;
    let cost: Json | undefined = importedOwner.cost;
    for (const fold of applied) {
      const folded = foldIntroductory(cost, fold);
      if ("cost" in folded) cost = folded.cost;
    }
    return { ...importedOwner, cost: cost as Json };
  })();
  const importedPrice = importedPriced ? pricingOf(importedPriced, extension.access, reference, [], undefined, ownPrice) : null;
  const contextOf = isObject(model.limit) && !fromMeasurement.includes("context") ? positiveLimit(model.limit.context) : null;
  const kindOf = (profile: "short" | "long"): ClientKind | null => cache.lifetime.lifetimes.find((item) => item.retention_profile === profile && item.chosen)?.client_kind ?? null;
  // The entry as its provider's documentation states it (D3): its own record for the limits and the lifetimes; for
  // the price, the record of the entry whose price it is, so a subscription entry has the documented price of the
  // API entry it refers to and no documented limit. An entry with its own price declared gets none.
  const docsPriced = ownerParts && !ownPrice ? documentedBy.get(`${ownerParts.provider}/${ownerParts.model}`) : undefined;
  const docsPriceAt = docsPriced ? docsDates(docsPriced.file, docsPriced.record, docsPriced.check, docsPriced.modelId).price : null;
  const docsPricing = docsPriced && docsPriceAt?.evidence_url && docsPriced.entry.cost !== undefined
    ? pricingOf(docsPriced.entry, extension.access, reference, [{ kind: "documented", url: docsPriceAt.evidence_url, date: docsPriceAt.date, note: docsNote(docsPriced, reference) }])
    : null;
  const searchPage = docsPriced?.record.price?.web_search_page;
  if (docsPricing && docsPriced && searchPage) {
    const page = docsPriced.file.pages[searchPage]!;
    docsPricing.evidence.push({ kind: "documented", url: page.url, date: page.read, note: "The web search rate per 1,000 calls for the International deployment in Singapore." });
  }
  const ownReading = docsOwn && extension.access !== "subscription" ? readingOf(docsOwn.entry, [], null) : null;
  const documentedReading: EntryReading | null =
    ownReading || docsPricing
      ? {
          input_window: ownReading?.input_window ?? null,
          max_output: ownReading?.max_output ?? null,
          cache_short: ownReading?.cache_short ?? null,
          cache_long: ownReading?.cache_long ?? null,
          price: docsPricing ? readingOf(undefined, [], docsPricing).price : null,
        }
      : null;
  const noDate: Dated = { date: null, evidence_url: null };
  const ownAt = docsOwn ? docsDates(docsOwn.file, docsOwn.record, docsOwn.check, docsOwn.modelId) : null;
  const documentedAt: Record<SafeQuantity, Dated> = {
    input_window: ownAt?.input_window ?? noDate,
    max_output: ownAt?.max_output ?? noDate,
    cache_short: ownAt?.cache_short ?? noDate,
    cache_long: ownAt?.cache_long ?? noDate,
    price: docsPriceAt ?? noDate,
  };
  const importedReading: EntryReading = { ...readingOf(imported, [], null), price: readingOf(undefined, [], importedPrice).price };
  for (const quantity of docsDiffer({ documented: documentedReading, imported: importedReading })) {
    issues.push({ level: "warning", code: "provider-docs-differs", target: `${ref}#safe.${quantity}`, message: `${(docsOwn ?? docsPriced)!.file.name} and models.dev state another ${quantity} for ${ref} (${documentedAt[quantity].evidence_url ?? "no page"}). The documentation's value is published.` });
  }
  // The documentation of an entry corrected by hand: not applied, and said once, with each value where it and the
  // published entry differ. Its value is never published.
  const silenced = notApplied.get(ref);
  if (silenced) {
    const docsReading = readingOf(silenced.entry, [], null);
    const docsPrice = silenced.entry.cost !== undefined ? readingOf(undefined, [], pricingOf(silenced.entry, extension.access, null, [])).price : null;
    const publishedReading = readingOf(model, fromMeasurement, pricing);
    const shown: Record<SafeQuantity, (reading: EntryReading) => string> = {
      input_window: (reading) => (reading.input_window ? String(reading.input_window.value) : "unknown"),
      max_output: (reading) => String(reading.max_output ?? "unknown"),
      cache_short: (reading) => (reading.cache_short === null ? "unknown" : `${reading.cache_short} s`),
      cache_long: (reading) => (reading.cache_long === null ? "unknown" : `${reading.cache_long} s`),
      price: (reading) => {
        const parts = reading.price?.parts;
        if (!parts) return "unknown";
        const each = (["input", "output", "cache_read", "cache_write"] as const).filter((part) => parts[part] !== null).map((part) => `${part} ${parts[part]}`);
        return `${each.join(", ")}${parts.tiers?.length || parts.other.length ? ", with its other rules" : ""}`;
      },
    };
    const documentedOf: EntryReading = { ...docsReading, price: docsPrice };
    const differs = new Set(docsDiffer({ documented: documentedOf, imported: publishedReading }));
    for (const quantity of SAFE_QUANTITIES) if (documentedOf[quantity] !== null && publishedReading[quantity] === null) differs.add(quantity);
    const values = SAFE_QUANTITIES.filter((quantity) => differs.has(quantity)).map((quantity) => `${quantity}: the documentation ${shown[quantity](documentedOf)}, the entry ${shown[quantity](publishedReading)}`);
    for (const key of ["min_tokens", "max_breakpoints"] as const) {
      const stated = silenced.record.cache?.[key];
      const entryHas = documented.modes.explicit[key];
      if (stated !== undefined && stated !== entryHas) values.push(`${key}: the documentation ${stated}, the entry ${entryHas ?? "unknown"}`);
    }
    const withdrawnDetails = (silenced.withdrawn ?? []).map((dropped) => `${dropped.quantity} (${dropped.detail})`);
    const comparison = ((): string => {
      const liveDiffers = withdrawnDetails.length > 0 ? ` The live page also differs from ${silenced.file.id} on ${withdrawnDetails.join("; ")}.` : "";
      if (values.length > 0) return `Where ${silenced.file.name} and the published entry differ: ${values.join("; ")}.${liveDiffers}`;
      if (withdrawnDetails.length > 0) return `The authored record in ${silenced.file.id} matches the published entry, but the live page differs on ${withdrawnDetails.join("; ")}.`;
      return `${silenced.file.name} and the published entry state the same values.`;
    })();
    issues.push({
      level: "notice",
      code: "provider-docs-not-applied",
      target: ref,
      message: `provider-docs not applied to ${ref}: it has a hand override. ${comparison}`,
    });
  }
  return { contextOf, kindOf, docsPricing, documentedReading, documentedAt, importedReading, silenced };
}
