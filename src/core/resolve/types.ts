// What resolve() takes and gives. Kept apart from resolve.ts, so that no step module imports the function back.
import type { ChangedLedger } from "../changed.ts";
import type { ProviderDocsCheckFile, ProviderDocsFile } from "../provider-docs.ts";
import type {
  AccessRules,
  AuthoredProvider,
  Catalog,
  CatalogRules,
  Exclusion,
  IntroductoryPrices,
  Issue,
  MeasurementLabels,
  NoReference,
  ObservedFile,
  OverrideFile,
  RetiredObservations,
  RouteMap,
  UpstreamCatalog,
} from "../schema.ts";

export interface ResolveInput {
  upstream: UpstreamCatalog;
  additions: AuthoredProvider[];
  overrides: OverrideFile[];
  access: AccessRules;
  routes: RouteMap;
  labels?: MeasurementLabels;
  observed?: ObservedFile;
  /** Rules over the whole catalog (data/authored/catalog-rules.yaml). */
  catalogRules?: CatalogRules;
  /** The introductory prices of imported entries that are folded (data/authored/introductory-prices.yaml). */
  introductory?: IntroductoryPrices;
  /** The date of the models.dev import (YYYY-MM-DD): the date of what is taken from its documentation. */
  upstreamDate?: string;
  /** Per-entry models.dev last-changed dates. Missing rows fall back to `upstreamDate`. */
  upstreamChanged?: ChangedLedger;
  /**
   * The model ids of each vendor's own model list, by provider (groundtruth's listed.json, as `npm run sync` kept it).
   * Read only to decide whether an entry providers.dev adds to a subscription has a basis (`entryBasis`).
   */
  listed?: Record<string, readonly string[]>;
  /** Why a subscription entry has no reference price, where the catalog cannot say it (data/authored/no-reference.yaml). */
  noReference?: NoReference;
  /** Known delisted catalog targets whose historical measurements remain in observed.json (data/authored/retired-observations.yaml). */
  retiredObservations?: RetiredObservations;
  /** What the providers' own documentation states (data/authored/provider-docs/, src/core/provider-docs.ts). */
  providerDocs?: readonly ProviderDocsFile[];
  /** Stored live-page check snapshot (data/sources/provider-docs.json): withdraws contradicted values and updates confirmed dates. */
  providerDocsCheck?: ProviderDocsCheckFile;
}

/** One entry as it stood before any exclusion: plain facts for a part of the build that comes after resolve(). */
export interface EntryBefore {
  provider: string;
  model: string;
  /** The `base_url` of each endpoint of the entry's `api` that has one as a string, in the order of its keys. */
  base_urls: string[];
}

/** The catalog as it stood then. A provider without an entry is in `providers` and has no row in `entries`. */
export interface CatalogBefore {
  /** Every provider id, in the catalog's order. */
  providers: string[];
  /** In the catalog's order: providers, then their models. */
  entries: EntryBefore[];
}

export interface ResolveResult {
  catalog: Catalog;
  issues: Issue[];
  exclusions: Exclusion[];
  /** The catalog after step 3, before any exclusion (docs/design/pi-source.md, section k): what pi's part is matched against. */
  before: CatalogBefore;
  /** The entries the providers' own documentation was applied to, by `provider/model` (none a hand override governs). */
  documented: ReadonlySet<string>;
  /** Every entry a catalog rule left out, with the rule's id. */
  ruledOut: { ref: string; rule: string }[];
  /** Entries whose active price is marked promotional (`promotional: true`), projected as v3 `price.promotional: true`. */
  promotionalRefs: ReadonlySet<string>;
}
