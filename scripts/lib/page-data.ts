// What the pages of one publication are made from (PageDeps of src/core/pages.ts), read from its files once for all of
// them. What every page needs is read at the start, and the files must be of one publication; the largest files (the
// catalog, the listings, the v3 index) wait for the first page that needs them.
import { join, resolve } from "node:path";
import type { DevinPageCheckSnapshot } from "../../src/core/devin-check.ts";
import type { Index, Summary } from "../../src/core/entries.ts";
import type { PromotionNote } from "../../src/core/introductory.ts";
import type { PageData } from "../../src/core/pages.ts";
import { filterProviders, queryRow } from "../../src/core/query.ts";
import { facets, listCorrections, listEvaluations, modelsFor } from "../../src/core/resources.ts";
import { browseIndex } from "../../src/core/v3/api.ts";
import type { WithheldJSON } from "../../src/core/v3/internal-contract.ts";
import { DEFAULT_PROOF_SCOPE, scopeProviders } from "../../src/core/v3/proof-report.ts";
import { CONTRACT_VERSION } from "../../src/core/v3/routes.ts";
import { isRunId, isScenarioVersion, WORKDAY_FILES } from "../../src/core/workday.ts";
import { loadDevinPageCheck } from "./devin-check.ts";
import { readJsonIfExists } from "./files.ts";
import { loadProofDataset } from "./proof-dataset.ts";
import { assetRoot, readBuildMeta, readCatalog, readIndex, readListings, readRequired, readV3Index, readV3Meta, readV3Openapi, readV3Readings, v3Root } from "./publication.ts";
import { WITHHELD_FILE } from "./publish-v3.ts";

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A value worked out at its first use and kept; a failure is not kept. */
function once<T>(make: () => T): () => T {
  let made: { value: T } | undefined;
  return () => (made ??= { value: make() }).value;
}

/** What the pages look up in the index, each map in the order its list is printed in. The index stays as it is. */
export function indexViews(index: Index): Pick<PageData, "facets" | "providers" | "summaries" | "entriesOf" | "models"> {
  const entries = [...index.entries].sort((a, b) => compareText(a.provider, b.provider) || compareText(a.model, b.model));
  const entriesOf = new Map<string, Summary[]>();
  for (const entry of entries) (entriesOf.get(entry.provider) ?? entriesOf.set(entry.provider, []).get(entry.provider)!).push(entry);
  return {
    facets: facets(index),
    providers: new Map(filterProviders(index.providers, {}).map((provider) => [provider.id, provider])),
    summaries: new Map(entries.map((entry) => [entry.ref, entry])),
    entriesOf,
    models: new Map(modelsFor(index).map((model) => [model.id, model])),
  };
}

/** The data of a publication; the reference documents are the template build's, in `dist`. */
export function loadPageData(published: string, dist: string): PageData & { index: Index } {
  const meta = readBuildMeta(published);
  /** Files of two publications beside each other would make pages that contradict the API: nothing is built of them. */
  const ofThisPublication = <T extends { dataset_version: string; generated_at: string }>(what: string, stamp: T): void => {
    if (stamp.dataset_version !== meta.dataset_version || stamp.generated_at !== meta.generated_at) {
      throw new Error(`The publication is mixed: ${what} is of ${stamp.dataset_version} at ${stamp.generated_at}, the build's meta of ${meta.dataset_version} at ${meta.generated_at}. Run \`npm run data\` again.`);
    }
  };
  const index = readIndex(published);
  ofThisPublication("the index", index);
  const v3Meta = readV3Meta(published);
  ofThisPublication("the v3 meta", v3Meta);
  if (v3Meta.contract_version !== CONTRACT_VERSION) throw new Error(`The v3 meta is of contract ${String(v3Meta.contract_version)}, not ${CONTRACT_VERSION}.`);

  const views = indexViews(index);
  const catalog = once(() => readCatalog(published));
  const listings = once(() => new Map(readListings(published).map((listing) => [listing.provider, listing])));
  const asset = (path: string): string => join(assetRoot(published), path);
  return {
    meta,
    index,
    ...views,
    browse: once(() => {
      const v3Index = readV3Index(published);
      ofThisPublication("the v3 index", v3Index.meta);
      return browseIndex(v3Index, [...views.summaries.values()].map(queryRow));
    }),
    entry: ({ ref, provider, model }) => {
      const models = catalog()[provider]?.models;
      if (!models || !Object.hasOwn(models, model)) throw new Error(`The publication is incomplete: ${ref} is in the index and not in the catalog.`);
      return models[model]!;
    },
    listing: (provider) => listings().get(provider) ?? null,
    corrections: once(() => listCorrections(catalog(), index)),
    evaluations: once(() => listEvaluations(catalog(), index)),
    v3Meta,
    readings: (provider) => {
      if (!v3Meta.directory.providers.includes(provider)) throw new Error(`The publication is incomplete: no v3 readings of ${provider}.`);
      const answer = readV3Readings(published, provider);
      ofThisPublication(`the file of ${provider}'s v3 readings`, answer.meta);
      return answer;
    },
    openapi: once(() => readV3Openapi(published)),
    document: (name) => readRequired(join(dist, "reference-content/docs", `${name}.json`)),
    benchmark: once(() => readRequired(asset(WORKDAY_FILES.benchmark))),
    // An id of another shape names no file: it never becomes a path.
    run: (id) => (isRunId(id) ? readJsonIfExists(asset(WORKDAY_FILES.run(id))) ?? null : null),
    scenario: (version) => (isScenarioVersion(version) ? readJsonIfExists(asset(WORKDAY_FILES.scenario(version))) ?? null : null),
  };
}

/** What the pages take of a publication: its data, and the build's private notes on it. `devinCheck` left out: the stored check beside the publication. */
export function publicationDeps(published: string, dist: string, devinCheck: DevinPageCheckSnapshot | null = loadDevinPageCheck(resolve(published, ".."))) {
  return {
    data: loadPageData(published, dist),
    promotionNotes: readJsonIfExists<PromotionNote[]>(join(v3Root(published), "promotion-notes.json")),
    withheld: readJsonIfExists<Record<string, WithheldJSON[]>>(join(v3Root(published), WITHHELD_FILE)) ?? {},
    devinCheck,
    proofDataset: () => loadProofDataset(published, { providers: scopeProviders(DEFAULT_PROOF_SCOPE), devinCheck }),
  };
}
