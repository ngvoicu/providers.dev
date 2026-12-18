// resolve(): upstream snapshot + our additions + our overrides + our measurements -> the published catalog.
// Pure: no files, no network, no clock. The same inputs always give the same output.
// Each numbered step is a function of its own in src/core/resolve/, called here in the one order the output depends on.
import { layCounted, layReferences } from "./reference.ts";
import { addAdditions, addUpstream } from "./resolve/baseline.ts";
import { applyCatalogRules } from "./resolve/catalog-rules.ts";
import { publishCatalog } from "./resolve/entry.ts";
import { landMeasurements } from "./resolve/evaluations.ts";
import { addMeasuredModels, catalogBefore } from "./resolve/measured.ts";
import { applyOverrides, foldIntroductoryPrices, retentionFromControls, selectByDocumentation } from "./resolve/overrides.ts";
import { readEntrySources } from "./resolve/sources.ts";
import { newState } from "./resolve/state.ts";
import type { ResolveInput, ResolveResult } from "./resolve/types.ts";

export type { CatalogBefore, EntryBefore, ResolveInput, ResolveResult } from "./resolve/types.ts";
export { IDENTITY_FIELDS } from "./resolve/baseline.ts";
export { familyRuleVerdict, releaseRuleVerdict, versionNextTo } from "./resolve/catalog-rules.ts";
export { listsPrice, splitRef } from "./resolve/state.ts";

export function resolve(input: ResolveInput): ResolveResult {
  const state = newState(input);
  const { issues, exclusions } = state;

  // 1. The upstream baseline, untouched except for our namespaced block.
  addUpstream(state);
  // 2. Providers and models we add.
  addAdditions(state);
  // 3. Models that exist only because we measured them on a route upstream does not list.
  const { sourceUrl, unmapped } = addMeasuredModels(state);
  // 3b. The catalog as it stands now, before any exclusion: pi's catalog is matched against it.
  const before = catalogBefore(state.catalog);
  // 4. Our overrides and tombstones.
  applyOverrides(state);
  // 4a. Introductory prices of imported entries: the entry shows the price that follows.
  const { foldedOf, introductoryCost } = foldIntroductoryPrices(state);
  // 4b. Rules that select their entries by what is documented for them, after every correction is in.
  const providerWide = selectByDocumentation(state);
  // 4c. Rules over the whole catalog, after every override.
  const ruledOut = applyCatalogRules(state);
  // A richer cache control is also the source for the legacy cache representation and evaluation profiles.
  retentionFromControls(state);
  // 5. Measurements land on the entry they were taken on. They never replace a documented value.
  const { evaluations, runProofs, findings } = landMeasurements(state, { unmapped, sourceUrl, ruledOut });
  // What step 6 reads each entry's sources from, the providers' own documentation among them.
  const { labEntry, drafts, importedOf, documentedBy, notApplied } = readEntrySources(state);
  // 6. Deterministic order, and every record published with all of its keys.
  const sorted = publishCatalog({ ...state, evaluations, runProofs, findings, foldedOf, introductoryCost, providerWide, labEntry, drafts, importedOf, documentedBy, notApplied });

  // 7. Why a subscription entry has no reference price, and the deprecated mirrors of the reference price.
  issues.push(
    ...layReferences({
      catalog: sorted,
      priceReferences: state.priceReferences,
      statements: input.noReference,
      ruledOut,
      excluded: new Map(exclusions.filter((item) => item.kind === "entry").map((item) => [item.target, item.reason])),
      upstreamDate: input.upstreamDate ?? null,
    }),
  );
  layCounted(sorted);

  return { catalog: sorted, issues, exclusions, before, documented: new Set(documentedBy.keys()), ruledOut: [...ruledOut].map(([ref, rule]) => ({ ref, rule })), promotionalRefs: state.promotionalRefs };
}
