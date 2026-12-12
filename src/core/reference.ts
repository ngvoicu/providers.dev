// What a subscription entry is counted at, as published.
//
// A subscription entry with an API reference carries the API entry's list price. Its reference_ref is chosen in
// src/core/resolve.ts, from the priced entry it inherits or the lab's API entry. The summary labels it with price_from.
// Where the vendor documents rates for the entry itself (Devin), billing is per_use. Where neither price is
// available, billing is not_applicable and api_twin_unknown_reason explains the missing reference.
//
// `api_twin` and `counted_price` (API 1.18.0) are deprecated mirrors of the reference price: `api_twin` names
// reference_ref again, `counted_price` copies the safe.price of that entry. No second choice is made here.
import { clone, type Json } from "./merge.ts";
import { NS, type Evidence, type ApiTwin, type ApiTwinUnknown, type Issue, type ModelExtension, type NoReference, type PublishedEvidence, type PublishedModel, type PublishedProvider } from "./schema.ts";

type Catalog = Record<string, PublishedProvider>;

const ext = (model: PublishedModel): ModelExtension => model[NS] as unknown as ModelExtension;

function split(ref: string): { provider: string; model: string } | null {
  const at = ref.indexOf("/");
  return at <= 0 || at === ref.length - 1 ? null : { provider: ref.slice(0, at), model: ref.slice(at + 1) };
}

/** The newest dated evidence: the page and the day a statement rests on. */
function newest(evidence: readonly Pick<PublishedEvidence, "url" | "date">[]): { source: string | null; date: string | null } {
  let best: { source: string | null; date: string | null } = { source: null, date: null };
  for (const item of evidence) if (item.date && (best.date === null || item.date > best.date)) best = { source: item.url, date: item.date };
  return best;
}

export interface ReferenceContext {
  catalog: Catalog;
  priceReferences?: ReadonlyMap<PublishedModel, { ref: string; evidence: Evidence[] }>;
  statements: NoReference | undefined;
  /** Entries a catalog-wide rule left out, by ref, with the rule's id. */
  ruledOut: ReadonlyMap<string, string>;
  /** Entries an override left out, by ref, with its reason. */
  excluded: ReadonlyMap<string, string>;
  upstreamDate: string | null;
}

/**
 * The deprecated `api_twin` of every entry and the reason a subscription entry is counted at no API price, from its
 * published pricing. Run once every entry's pricing is final. `counted_price` is left for `layCounted`.
 */
export function layReferences(context: ReferenceContext): Issue[] {
  const { catalog } = context;
  const issues: Issue[] = [];
  const statements = new Map((context.statements?.entries ?? []).map((item) => [item.entry, item]));
  const used = new Set<string>();
  /** Why the API entry `ref` of the maker `lab` is not in the catalog. */
  const whyMissing = (ref: string, lab: string): string => {
    const rule = context.ruledOut.get(ref);
    if (rule) return `The maker's API entry ${ref} is left out of the catalog by the rule ${rule}.`;
    const excluded = context.excluded.get(ref);
    if (excluded) return `The maker's API entry ${ref} is left out of the catalog: ${excluded}`;
    if (!catalog[lab]) return `The catalog has no API provider ${lab}, so no API entry of ${ref}.`;
    return `The maker's API provider ${lab} has no entry ${ref.slice(lab.length + 1)} in the catalog.`;
  };
  for (const [providerId, provider] of Object.entries(catalog)) {
    for (const model of Object.values(provider.models)) {
      const extension = ext(model);
      const ref = `${providerId}/${model.id}`;
      const { billing, reference_ref: target } = extension.pricing;
      let twin: ApiTwin | null = null;
      let unknown: ApiTwinUnknown | null = null;
      const stated = statements.get(ref);
      if (stated) used.add(ref);
      if (extension.access === "subscription" && billing === "reference" && target !== null) {
        const authored = context.priceReferences?.get(model);
        twin = authored ? { id: target, basis: "authored", ...newest(authored.evidence) } :
          { id: target, basis: extension.inherited?.from === target ? "authored" : "canonical_id", ...canonicalSource(model, context.upstreamDate) };
        if (stated) issues.push({ level: "warning", code: "no-reference-redundant", target: ref, message: `${ref} has the reference price of ${target}; the statement in data/authored/no-reference.yaml of why it has none is not used. Remove it.` });
      } else if (extension.access === "subscription" && billing === "not_applicable") {
        const canonical = typeof model.canonical_id === "string" ? model.canonical_id : null;
        if (stated) {
          const page = newest(stated.evidence);
          unknown = { kind: stated.unknown.kind, text: stated.unknown.text, date: page.date, evidence_url: page.source };
        } else if (canonical) {
          const parts = split(canonical);
          const found = parts ? catalog[parts.provider]?.models[parts.model] : undefined;
          const text = !parts
            ? `The canonical model ${canonical} names no provider.`
            : found
              ? `The maker's API entry ${canonical} lists no price.`
              : whyMissing(canonical, parts.provider);
          unknown = { kind: "not_listed", text, date: null, evidence_url: null };
        } else {
          unknown = { kind: "not_established", text: "No canonical model is recorded for this entry, and providers.dev has not given it one yet.", date: null, evidence_url: null };
          if (context.statements) issues.push({ level: "warning", code: "reference-unmapped", target: ref, message: `${ref} is a subscription entry with no canonical model, so no reference price. Give it its model with an override of canonical_id and evidence, or say why it has none in data/authored/no-reference.yaml.` });
        }
      }
      extension.api_twin = twin;
      extension.api_twin_unknown_reason = unknown;
      extension.counted_price = null;
    }
  }
  for (const item of context.statements?.entries ?? []) {
    if (!used.has(item.entry)) issues.push({ level: "warning", code: "no-reference-orphan", target: item.entry, message: `data/authored/no-reference.yaml has a statement for ${item.entry}, which is not in the catalog. Remove it.` });
  }
  return issues;
}

/** Where the entry's canonical model comes from: a correction of it, the entry providers.dev added, or the import. */
function canonicalSource(model: PublishedModel, upstreamDate: string | null): { source: string | null; date: string | null } {
  const extension = ext(model);
  const corrections = extension.provenance.filter((change) => change.path === "canonical_id");
  if (corrections.length > 0) return newest(corrections.flatMap((change) => change.evidence));
  if (extension.origin === "added") return newest(extension.evidence.filter((item) => item.kind !== "listed"));
  return { source: null, date: extension.changed["models.dev"] ?? upstreamDate };
}

/**
 * The deprecated `counted_price` of every entry with a reference: the safe.price of the entry reference_ref names,
 * copied whole. Run once the safe values are final, and again after anything that changes them (Pi's statements,
 * scripts/lib/publish.ts).
 */
export function layCounted(catalog: Catalog): void {
  for (const provider of Object.values(catalog)) {
    for (const model of Object.values(provider.models)) {
      const extension = ext(model);
      const parts = extension.api_twin ? split(extension.api_twin.id) : null;
      const found = parts ? catalog[parts.provider]?.models[parts.model] : undefined;
      extension.counted_price = found ? (clone(ext(found).safe.price as unknown as Json) as unknown as ModelExtension["counted_price"]) : null;
    }
  }
}
