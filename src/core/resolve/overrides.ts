// Steps 4, 4a and 4b of resolve(): our overrides and tombstones, the introductory prices folded into imported
// entries, and the rules that select their entries by what is documented for them.
import { documentedCaching } from "../cache.ts";
import { foldIntroductory, introductoryNote } from "../introductory.ts";
import { clone, mergePatch, type Change, type Json, type JsonObject } from "../merge.ts";
import { retentionFromControl } from "../policies.ts";
import type { SafeQuantity } from "../safe.ts";
import type { DraftProvenance, Evidence, IntroductoryFold, Issue, PublishedModel, UnknownStatement } from "../schema.ts";
import { modelExt, provExt, publishEvidence, RESERVED, type ResolveState } from "./state.ts";

/** What step 4a leaves for step 6: the folds applied to each entry, and models.dev's cost before the first of them. */
export interface IntroductoryFolds {
  foldedOf: Map<string, IntroductoryFold[]>;
  introductoryCost: Map<string, Json>;
}

/** 4. Our overrides and tombstones. */
export function applyOverrides(state: ResolveState): void {
  const { input, catalog, issues, exclusions, retentionDeclarations, pricingDeclarations, priceConditions, controlDeclarations, effortStatements, unknownDeclarations } = state;
  for (const file of input.overrides) {
    const provider = catalog[file.provider];
    if (!provider) {
      issues.push({
        level: "warning",
        code: "orphan-override",
        target: file.provider,
        message: `Overrides for provider "${file.provider}" were not applied: it is not in the upstream snapshot or our additions.`,
      });
      continue;
    }
    if (file.exclude) {
      delete catalog[file.provider];
      exclusions.push({ kind: "provider", target: file.provider, leaves_out: null, reason: file.exclude.reason, date: null, evidence: publishEvidence(file.exclude.evidence), entries: Object.keys(provider.models).length });
      continue;
    }
    if (file.set) {
      const reserved = Object.keys(file.set).filter((key) => RESERVED.has(key));
      if (reserved.length > 0 || !file.set_reason || !file.set_evidence?.length) {
        issues.push({
          level: "error",
          code: reserved.length > 0 ? "reserved-field" : "invalid-authored",
          target: file.provider,
          message: reserved.length > 0 ? `Fields ${reserved.join(", ")} cannot be overridden.` : "A provider-level `set` needs `set_reason` and `set_evidence`.",
        });
      } else {
        applyPatch(provider, file.set as JsonObject, file.set_reason, file.set_evidence, file.provider, provExt(provider), issues);
      }
    }
    for (const rule of file.rules) {
      for (const id of rule.models ?? []) {
        const target = `${file.provider}/${id}`;
        const hadEntry = Object.hasOwn(provider.models, id);
        if (rule.exclude) {
          if (hadEntry) delete provider.models[id];
          exclusions.push({ kind: "entry", target, leaves_out: null, reason: rule.reason, date: null, evidence: publishEvidence(rule.evidence), entries: hadEntry ? 1 : 0 });
          continue;
        }
        const model = hadEntry ? provider.models[id] : undefined;
        if (!model) {
          issues.push({
            level: "warning",
            code: "orphan-override",
            target,
            message: `An override for ${target} was not applied: the entry is not in the upstream snapshot. Reason on file: ${rule.reason}`,
          });
          continue;
        }
        if (rule.cache_retention) retentionDeclarations.set(model, rule.cache_retention);
        if (rule.pricing) pricingDeclarations.set(model, rule.pricing);
        if (rule.price_reference) {
          if (state.priceReferences.has(model)) issues.push({ level: "error", code: "invalid-authored", target, message: `Multiple price references for ${target}.` });
          state.priceReferences.set(model, { ref: rule.price_reference, evidence: rule.evidence });
        }
        if (rule.price_conditions) {
          const stated = priceConditions.get(model) ?? { texts: [], evidence: [] };
          priceConditions.set(model, { texts: [...stated.texts, ...rule.price_conditions], evidence: [...stated.evidence, ...rule.evidence] });
        }
        if (rule.promotional) state.pricePromotional.add(model);
        if (rule.request_controls) controlDeclarations.set(model, [...new Map([...(controlDeclarations.get(model) ?? []), ...rule.request_controls].map((control) => [control.id, control])).values()]);
        if (rule.default_effort) effortStatements.set(model, { value: rule.default_effort, evidence: rule.evidence });
        if (rule.unknown) {
          const stated = { ...(unknownDeclarations.get(model) ?? {}) };
          for (const [quantity, statement] of Object.entries(rule.unknown) as [Exclude<SafeQuantity, "price">, UnknownStatement | undefined][]) if (statement) stated[quantity] = { statement, evidence: rule.evidence };
          unknownDeclarations.set(model, stated);
        }
        if (!rule.set) continue;
        const reserved = Object.keys(rule.set).filter((key) => RESERVED.has(key));
        if (reserved.length > 0) {
          issues.push({ level: "error", code: "reserved-field", target, message: `Fields ${reserved.join(", ")} cannot be overridden.` });
          continue;
        }
        applyPatch(model, rule.set as JsonObject, rule.reason, rule.evidence, target, modelExt(model), issues);
      }
    }
  }
}

/**
 * 4a. Introductory prices of imported entries: the entry shows the price that follows (the owner's word,
 * 2026-11-30). Only the rules data/authored/introductory-prices.yaml names are folded, each as a correction of the
 * entry's cost with its reason and one evidence sentence. A named rule the import no longer has as written is not
 * folded: a warning, and the entry is published as models.dev gives it.
 */
export function foldIntroductoryPrices(state: ResolveState): IntroductoryFolds {
  const { input, catalog, issues } = state;
  // The folds applied, by entry: the comparison with models.dev reads models.dev's price with the same folds, since
  // the two agree on the price after the introduction (the owner's word, 2026-11-30).
  const foldedOf = new Map<string, IntroductoryFold[]>();
  // models.dev's cost before the first fold, by entry: the introductory price `pricing.introductory` states.
  const introductoryCost = new Map<string, Json>();
  for (const fold of input.introductory?.folds ?? []) {
    const slash = fold.entry.indexOf("/");
    const model = catalog[fold.entry.slice(0, slash)]?.models[fold.entry.slice(slash + 1)];
    const unmatched = (why: string): void => {
      issues.push({ level: "warning", code: "introductory-price-unmatched", target: fold.entry, message: `The introductory price data/authored/introductory-prices.yaml names for ${fold.entry} (${JSON.stringify(fold.when)}) was not folded: ${why}. The entry is published with models.dev's price as it is; review the fold.` });
    };
    if (!model || modelExt(model).origin !== "upstream") {
      unmatched("the entry is not in the models.dev import");
      continue;
    }
    const folded = foldIntroductory(model.cost, fold);
    if ("problem" in folded) {
      unmatched(folded.problem);
      continue;
    }
    // This is providers.dev's correction, so its evidence date is when we wrote or reviewed the fold, not the
    // changing models.dev import date.
    const date = fold.date;
    // One correction of the whole cost, so that the entry's evidence has the sentence once.
    (modelExt(model).provenance ??= []).push({ path: "cost", op: "set", had_upstream: true, upstream: clone(model.cost as Json), value: clone(folded.cost), reason: fold.reason, evidence: [{ kind: "documented", url: "https://models.dev", date, note: introductoryNote(fold) }] });
    if (!foldedOf.has(fold.entry)) introductoryCost.set(fold.entry, clone(model.cost as Json));
    model.cost = folded.cost;
    foldedOf.set(fold.entry, [...(foldedOf.get(fold.entry) ?? []), fold]);
  }

  return { foldedOf, introductoryCost };
}

/**
 * 4b. Rules that select their entries by what is documented for them, after every correction is in. Such a rule
 * is a statement about the provider's API ("a request sets the cache lifetime with this field"), applied to each
 * entry that documents the lifetimes. It is not evidence about any one entry: the control carries its source, and
 * the entry is not marked as corrected or evaluated because of it. An entry named by a rule of its own keeps that.
 * Gives the ids of the controls that reached each entry through such a selection.
 */
export function selectByDocumentation(state: ResolveState): Map<PublishedModel, Set<string>> {
  const { input, catalog, issues, controlDeclarations } = state;
  const providerWide = new Map<PublishedModel, Set<string>>();
  for (const file of input.overrides) {
    const provider = catalog[file.provider];
    if (!provider) continue;
    for (const rule of file.rules) {
      const select = rule.select;
      if (!select || !rule.request_controls) continue;
      const selectedCaching = select.cache_mode === undefined ? "the models it names" : `${select.cache_mode} caching${select.cache_ttl ? ` with ${select.cache_ttl.join(", ")}` : ""}`;
      const documents = (model: PublishedModel): boolean => {
        if (select.cache_mode === undefined) return true;
        const caching = documentedCaching(model);
        const texts = caching.ttl[select.cache_mode];
        return caching.documented.modes[select.cache_mode].support === "supported" && (select.cache_ttl ?? []).every((ttl) => texts?.includes(ttl));
      };
      const matched = Object.entries(provider.models).filter(([id, model]) => (!select.models || select.models.includes(id)) && documents(model)).map(([, model]) => model);
      // A model the rule names and the selection does not reach is reported: gone from the catalog, or no longer documented so.
      for (const id of select.models ?? []) {
        const model = provider.models[id];
        if (model && documents(model)) continue;
        issues.push({
          level: "warning",
          code: "orphan-override",
          target: `${file.provider}/${id}`,
          message: `A rule for ${file.provider} names ${id}, which ${model ? `does not document ${selectedCaching}` : "is not in the upstream snapshot"}. Reason on file: ${rule.reason}`,
        });
      }
      if (matched.length === 0 && !select.models) {
        issues.push({
          level: "warning",
          code: "orphan-override",
          target: `${file.provider}#select`,
          message: `A rule for ${file.provider} selects no entry (${selectedCaching}). Reason on file: ${rule.reason}`,
        });
      }
      for (const model of matched) {
        const named = controlDeclarations.get(model) ?? [];
        const fresh = rule.request_controls.filter((control) => !named.some((item) => item.id === control.id));
        if (fresh.length === 0) continue;
        controlDeclarations.set(model, [...named, ...fresh]);
        const wide = providerWide.get(model) ?? providerWide.set(model, new Set()).get(model)!;
        for (const control of fresh) wide.add(control.id);
      }
    }
  }

  return providerWide;
}

/** A richer cache control is also the source for the legacy cache representation and evaluation profiles. */
export function retentionFromControls(state: ResolveState): void {
  const { retentionDeclarations, controlDeclarations } = state;
  for (const [model, controls] of controlDeclarations) {
    const cache = controls.find((control) => control.id === "cache.retention");
    if (cache) retentionDeclarations.set(model, retentionFromControl(cache));
  }
}

function applyPatch(
  target: JsonObject,
  patch: JsonObject,
  reason: string,
  evidence: Evidence[],
  ref: string,
  extension: { provenance?: DraftProvenance[] },
  issues: Issue[],
): void {
  const changes: Change[] = [];
  for (const [key, value] of Object.entries(patch)) {
    const merged = mergePatch(target[key], value, changes, key);
    if (merged === undefined) delete target[key];
    else target[key] = merged;
  }
  for (const change of changes) {
    if (change.redundant) {
      issues.push({
        level: "notice",
        code: "redundant-override",
        target: `${ref}#${change.path}`,
        message: `Upstream now agrees with our override of ${change.path} on ${ref}. The override can be removed.`,
      });
      continue;
    }
    (extension.provenance ??= []).push({ ...change, reason, evidence });
  }
}
