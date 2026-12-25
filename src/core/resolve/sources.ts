// Before step 6 of resolve(): what every entry's sources are read from. The lab's own API entry for a model, the draft
// record of every entry, the entry as models.dev has it, and what the providers' own documentation states.
import { byCharacters, documentedCaching, documentedItems, lifetimeSeconds } from "../cache.ts";
import { documentedInput, positiveLimit } from "../limits.ts";
import { isObject, normalizeLimits, type JsonObject } from "../merge.ts";
import { priceParts } from "../policies.ts";
import type { Pricing } from "../policy-contract.ts";
import { activePageCheck, applyDocsCheck, docsEntry, type DocsRecord, type ProviderDocsFile, type ProviderDocsSetCheck } from "../provider-docs.ts";
import type { Dated, EntryReading } from "../safe.ts";
import type { OverrideRule, PublishedModel } from "../schema.ts";
import { listsPrice, modelExt, provExt, splitRef, type DraftModel, type ResolveState } from "./state.ts";

/** What the providers' own documentation states of one entry, and the set and record it is read from. */
export interface Documented { file: ProviderDocsFile; modelId: string; authored: DocsRecord; record: DocsRecord; entry: JsonObject; check?: ProviderDocsSetCheck; withdrawn?: ReturnType<typeof applyDocsCheck>["withdrawn"] }

/** The newest of dated sources, and its URL; the first listed among equals. */
export const newestSource = (sources: readonly { date?: string | null; url: string }[]): Dated => {
  let best: Dated = { date: null, evidence_url: null };
  for (const source of sources) if (source.date && (best.date === null || source.date > best.date)) best = { date: source.date, evidence_url: source.url };
  return best;
};
/**
 * The lifetimes of a documentation entry compiled from a record the live check withdrew a lifetime of, by the profile
 * the authored record gives each (`applyDocsCheck`'s `lifetimes`). The compiled entry lists only the lifetime left,
 * and read by position that one would become the short lifetime: a remaining hour would stand for the 5-minute default.
 * A withdrawn profile states nothing, so the next source gives it; the other keeps its authored value.
 */
const profiledLifetimes = new WeakMap<JsonObject, { cache_short: number | null; cache_long: number | null }>();

/** One reading of an entry (design/sources-side-by-side.md, 2.3). Without an entry, every quantity states nothing. */
export const readingOf = (model: JsonObject | undefined, fromMeasurement: readonly string[], pricing: Pricing | null): EntryReading => {
  const limit = model && isObject(model.limit) ? model.limit : {};
  const window = model ? documentedInput(limit, fromMeasurement) : null;
  const output = fromMeasurement.includes("output") ? null : positiveLimit(limit.output);
  const items = model ? documentedItems(documentedCaching(model), () => ({ source: "models.dev", date: null })) : [];
  const lowestOf = (profile: "short" | "long"): number | null => {
    const values = items.filter((item) => item.retention_profile === profile).map((item) => item.lifetime_s);
    return values.length > 0 ? Math.min(...values) : null;
  };
  const profiled = model ? profiledLifetimes.get(model) : undefined;
  const parts = pricing ? priceParts(pricing) : null;
  return {
    input_window: window ? { value: window.tokens, field: window.field } : null,
    max_output: output,
    cache_short: profiled ? profiled.cache_short : lowestOf("short"),
    cache_long: profiled ? profiled.cache_long : lowestOf("long"),
    price: parts && pricing ? { parts, rules: pricing.rules } : null,
  };
};

/** The note of the price where the documentation gives it. */
export const docsNote = (documented: Documented, reference: string | null): string =>
  reference
    ? `The price ${documented.file.name} states for ${reference}: the API list price this subscription entry refers to. Rules are in the order models.dev applies them.`
    : `The price ${documented.file.name} states for this entry. Rules are in the order models.dev applies them: base prices, overrides in their order, then multipliers.`;

/** What step 6 reads of every entry's sources. */
export interface EntrySources {
  labEntry: (model: PublishedModel) => string | null;
  drafts: Map<PublishedModel, DraftModel>;
  importedOf: (providerId: string, model: PublishedModel) => JsonObject | undefined;
  documentedBy: Map<string, Documented>;
  notApplied: Map<string, Documented>;
}

// Price conditions and explanations for blanks annotate the value selected below. A correction still
// blocks the whole record, even if it restates the import or shares a rule with an annotation. The
// only exceptions are explicitly retained fields that this record does not supply (Gemini 4, Muse Ember).
function blocksDocumentation(rule: OverrideRule, record: DocsRecord): boolean {
  const { models: _models, reason: _reason, evidence: _evidence, price_conditions: _notes, promotional: _promotional, unknown: _unknown,
    set, request_controls: controls, ...other } = rule;
  if (Object.keys(other).length) return true;
  if (!set && !controls) return false;
  if (!set || Object.keys(set).length !== 1) return true;
  if (record.retain_overrides?.includes("max_output") && record.limits?.max_output === undefined &&
      !controls && isObject(set.limit) && Object.keys(set.limit).length === 1 && positiveLimit(set.limit.output)) return false;
  const capabilities = set.capabilities;
  const cache = isObject(capabilities) && Object.keys(capabilities).length === 1 && isObject(capabilities.cache) && Object.keys(capabilities.cache).length === 1 ? capabilities.cache : {};
  if (record.retain_overrides?.includes("implicit_ttl") && !record.cache && !controls &&
      isObject(cache.implicit) && Object.keys(cache.implicit).length === 1 && cache.implicit.ttl === null) return false;
  return !(record.retain_overrides?.includes("explicit_cache") && !record.cache &&
    cache.explicit === false &&
    controls?.length === 1 && controls[0]!.id === "cache.retention" && controls[0]!.support === "unsupported");
}

/** Read once for the whole catalog, after step 5: what step 6 reads of every entry's sources. */
export function readEntrySources(state: ResolveState): EntrySources {
  const { input, catalog, issues } = state;
  /**
   * The API entry of a lab's own provider for the canonical model of `model`: the entry with that very id, else the
   * first by id whose canonical model it is. Null where the lab is not in the catalog, is not reached by API key, or lists no price for it. An
   * entry whose every listed price is 0 (a free trial, say) is no list price, and is not taken.
   */
  const labEntry = (model: PublishedModel): string | null => {
    const canonical = typeof model.canonical_id === "string" ? model.canonical_id : null;
    const parts = canonical ? splitRef(canonical) : null;
    const provider = parts ? catalog[parts.provider] : undefined;
    if (!parts || !provider || provExt(provider).access !== "api") return null;
    // The entry of that very id counts whatever canonical model it names itself.
    const serving = Object.values(provider.models).filter((item) => item !== model && isObject(item.cost) && listsPrice(item.cost) && (item.id === parts.model || (typeof item.canonical_id === "string" ? item.canonical_id : `${parts.provider}/${item.id}`) === canonical));
    const chosen = serving.find((item) => item.id === parts.model) ?? serving.sort((a, b) => byCharacters(a.id, b.id))[0];
    return chosen ? `${parts.provider}/${chosen.id}` : null;
  };

  // The draft record of every entry as it stands before step 6 publishes them: step 6 reads the corrections and the
  // evidence of the entry whose price a subscription entry refers to, whichever of the two is published first.
  const drafts = new Map<PublishedModel, DraftModel>();
  for (const provider of Object.values(catalog)) {
    for (const model of Object.values(provider.models)) {
      normalizeLimits(model);
      drafts.set(model, modelExt(model));
    }
  }
  /** The entry as models.dev has it, before any override. Undefined on an entry providers.dev adds. */
  const importedOf = (providerId: string, model: PublishedModel): JsonObject | undefined =>
    drafts.get(model)?.origin === "upstream" ? (input.upstream[providerId]?.models[model.id] as JsonObject | undefined) : undefined;

  // What the providers' own documentation states (docs/design/provider-docs-source.md): each record of a set compiled
  // once into an entry of the models.dev v2 shape, read by `readingOf` like the imported and the published entry. A
  // record whose price `docsCost` refuses fails the build, naming the model. A set speaks for its own providers only.
  // Decide from the rules as written, before withdrawal and independent of what a merge made of them.
  // A select rule declares a provider-wide request control and names no entry.
  const documentedBy = new Map<string, Documented>();
  const named = new Map<string, OverrideRule[]>();
  for (const { provider, rules } of input.overrides) {
    for (const rule of rules) for (const id of rule.models ?? []) {
      const ref = `${provider}/${id}`;
      named.set(ref, [...(named.get(ref) ?? []), rule]);
    }
  }
  const notApplied = new Map<string, Documented>();
  for (const file of input.providerDocs ?? []) {
    const setCheck = input.providerDocsCheck?.sets[file.id];
    for (const [pageId, page] of Object.entries(file.pages)) {
      const checked = activePageCheck(file, pageId, setCheck);
      if (!checked) continue;
      if (checked.status === "unreadable") {
        const controls = [...new Set(checked.unreadable.map((item) => item.control).filter((value): value is string => Boolean(value)))];
        const first = checked.unreadable[0]?.reason ?? (checked.outcome === "fetch_failed" ? "could not be fetched" : "could not be read");
        const extra = checked.unreadable.length > 1 ? ` (+${checked.unreadable.length - 1} more)` : "";
        const controlNote = controls.length > 0 ? ` Controls affected: ${controls.join(", ")}.` : "";
        const label = checked.outcome === "fetch_failed" ? "could not be fetched" : "could not be read without doubt";
        issues.push({
          level: "warning",
          code: "provider-docs-unreadable",
          target: `${file.id}#${pageId}`,
          message: `${file.name} page ${page.url} ${label} (${first}${extra}).${controlNote} Existing authored values stand with their last confirmed/read date.`,
        });
      }
    }
    const modelEntries = Object.entries(file.models);
    for (const [modelId, authoredRecord] of modelEntries) {
      const compiledAuthored = docsEntry(authoredRecord);
      if (compiledAuthored.error !== null) {
        issues.push({ level: "error", code: "provider-docs-refused", target: `data/authored/provider-docs (${file.id})#${modelId}`, message: `The price of ${modelId} in ${file.id} cannot be read as a price: ${compiledAuthored.error}.` });
        continue;
      }
      const checked = applyDocsCheck(file, modelId, authoredRecord, setCheck);
      const compiled = checked.withdrawn.length > 0 ? docsEntry(checked.record) : compiledAuthored;
      if (checked.withdrawn.some((item) => item.quantity === "cache_short" || item.quantity === "cache_long")) {
        const seconds = (text: string | null): number | null => (text === null ? null : lifetimeSeconds(text) ?? null);
        profiledLifetimes.set(compiled.entry, { cache_short: seconds(checked.lifetimes.short), cache_long: seconds(checked.lifetimes.long) });
      }
      for (const provider of file.providers) {
        const ref = `${provider}/${modelId}`;
        if (!catalog[provider]?.models[modelId]) {
          issues.push({ level: "warning", code: "provider-docs-orphan", target: ref, message: `${file.id} has a record for ${modelId}, and ${provider} has no such entry. Remove the record, or name its rows under not_taken.` });
        } else if (named.get(ref)?.some((rule) => blocksDocumentation(rule, authoredRecord))) {
          notApplied.set(ref, { file, modelId, authored: authoredRecord, record: authoredRecord, entry: compiledAuthored.entry, withdrawn: checked.withdrawn, ...(setCheck ? { check: setCheck } : {}) });
          for (const dropped of checked.withdrawn) {
            issues.push({
              level: "warning",
              code: "provider-docs-withdrawn",
              target: `${ref}#${dropped.quantity}`,
              message: `${file.name} ${dropped.quantity} for ${ref} differs on the live page (${dropped.detail}; ${dropped.url}). A hand override governs the published entry; review both the override and ${file.id}.`,
            });
          }
        } else {
          documentedBy.set(ref, { file, modelId, authored: authoredRecord, record: checked.record, entry: compiled.entry, withdrawn: checked.withdrawn, ...(setCheck ? { check: setCheck } : {}) });
          for (const dropped of checked.withdrawn) {
            issues.push({
              level: "warning",
              code: "provider-docs-withdrawn",
              target: `${ref}#${dropped.quantity}`,
              message: `${file.name} ${dropped.quantity} for ${ref} was withdrawn because the live page differs (${dropped.detail}; ${dropped.url}). The next source supplies the value until ${file.id} is updated.`,
            });
          }
        }
      }
    }
    // Quote-only sets (e.g. claude-code-docs) guard override sentences and intentionally declare no model records.
    if (modelEntries.length > 0) {
      for (const provider of file.providers) {
        for (const modelId of Object.keys(catalog[provider]?.models ?? {}).sort()) {
          if (!Object.hasOwn(file.models, modelId) && !Object.hasOwn(file.unrecorded, modelId)) {
            issues.push({ level: "warning", code: "provider-docs-unrecorded", target: `${provider}/${modelId}`, message: `${provider}/${modelId} is an entry of a provider ${file.id} speaks for, and the file has no record of it. Read its pages into the file.` });
          }
        }
      }
    }
    for (const modelId of Object.keys(file.unrecorded).sort()) {
      for (const provider of file.providers) {
        const providerModels = catalog[provider]?.models;
        if (!providerModels || !Object.hasOwn(providerModels, modelId)) {
          issues.push({ level: "notice", code: "provider-docs-unrecorded-orphan", target: `${provider}/${modelId}`, message: `${file.id} lists ${modelId} under unrecorded, and ${provider} has no such entry. Remove it from unrecorded.` });
        }
      }
    }
  }

  return { labEntry, drafts, importedOf, documentedBy, notApplied };
}
