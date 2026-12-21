// Dataset version hashing, versioned index assembly, and published metadata construction.
import { join } from "node:path";
import { CACHE_AGES_S } from "../../../src/core/cache.ts";
import { buildIndex, type Index } from "../../../src/core/entries.ts";
import type { Listing } from "../../../src/core/listings.ts";
import { docsMeta } from "../../../src/core/provider-docs.ts";
import { UPSTREAM_SCHEMA, type Catalog, type Exclusion, type Issue, type Meta, type MetaListings, type SourceMeta } from "../../../src/core/schema.ts";
import { sitePages, takenIssues } from "../../../src/core/site-files.ts";
import type { RequestFactsJSON } from "../../../src/core/v3/contract.ts";
import { readJsonIfExists, sha256 } from "../files.ts";
import type { PiOfBuild } from "../pi-fence.ts";
import { LISTED_URL, type SyncStatus } from "../sync.ts";
import type { PublishInputs } from "./inputs.ts";

/**
 * providers.dev evidence (a correction, an evaluation, a measured lifetime) whose date is more than this many days before
 * today is shown as stale. Set here once and published as `stale_after_days` of /api/v1/meta: pages read it from there.
 */
export const STALE_AFTER_DAYS = 90;

/** pi's project, licence and the copyright line of its LICENSE file (LICENSES/pi-MIT.txt). */
const PI_LICENSE = "Pi (https://github.com/earendil-works/pi), MIT License, Copyright (c) 2025 Mario Zechner";

const compact = (value: unknown): string => JSON.stringify(value);
const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sortedRecord = <T>(entries: Iterable<readonly [string, T]>): Record<string, T> =>
  Object.fromEntries([...entries].sort(([a], [b]) => compareAscii(a, b)));
const isReadonlyMap = <T>(value: ReadonlyMap<string, T> | Readonly<Record<string, T>>): value is ReadonlyMap<string, T> => value instanceof Map;

export interface DatasetFactsInput {
  catalog: Catalog;
  exclusions: readonly Exclusion[];
  providers: Index["providers"];
  entries: Index["entries"];
  listings: readonly Listing[];
  requestBlocks: ReadonlyMap<string, Record<string, RequestFactsJSON>>;
  litellmEffort?: ReadonlyMap<string, string>;
  /** Ordered owner -> API-key hosts mapping; omitted from the facts object when absent or empty. */
  apiKeyHosts?: ReadonlyMap<string, readonly string[]> | Readonly<Record<string, readonly string[]>>;
}

export interface DatasetFacts {
  catalog: Catalog;
  exclusions: readonly Exclusion[];
  providers: Index["providers"];
  entries: Index["entries"];
  listings: readonly Listing[];
  request: Record<string, Record<string, RequestFactsJSON>>;
  litellmEffort?: Record<string, string>;
  apiKeyHosts?: Record<string, string[]>;
}

/**
 * Pure builder of the ordered, versioned dataset facts hashed into `dataset_version`.
 * Preserves exact baseline key order and omits optional maps when empty so hashes without optional facts remain
 * byte-identical, while supporting deterministic host-only versioning when owner-to-host mappings are supplied.
 */
export function buildDatasetFacts(input: DatasetFactsInput): DatasetFacts {
  const request = sortedRecord(input.requestBlocks);
  const litellmEffort = input.litellmEffort ? sortedRecord(input.litellmEffort) : {};
  const hostEntries: Array<[string, string[]]> = [];
  if (input.apiKeyHosts) {
    const rawEntries = isReadonlyMap(input.apiKeyHosts) ? [...input.apiKeyHosts.entries()] : Object.entries(input.apiKeyHosts);
    for (const [owner, hosts] of rawEntries) {
      if (hosts.length === 0) continue;
      hostEntries.push([owner, [...hosts].sort(compareAscii)]);
    }
  }
  const apiKeyHosts = sortedRecord(hostEntries);
  return {
    catalog: input.catalog,
    exclusions: input.exclusions,
    providers: input.providers,
    entries: input.entries,
    listings: input.listings,
    request,
    ...(Object.keys(litellmEffort).length > 0 ? { litellmEffort } : {}),
    ...(Object.keys(apiKeyHosts).length > 0 ? { apiKeyHosts } : {}),
  };
}

/** The 16-hex dataset version hash of the ordered dataset facts. */
export function datasetVersionOf(facts: DatasetFacts): string {
  return sha256(compact(facts)).slice(0, 16);
}

function attachPiSummaries(index: Index, pi: PiOfBuild): Index {
  for (const summary of index.entries) {
    const found = pi.entries.get(summary.ref);
    if (found) summary.pi = found.summary;
  }
  return index;
}

/**
 * Compute `dataset_version`, build the versioned index, and collect page-address collision warnings.
 * The version covers everything a reader can get: the catalog and the summaries made from it. A new summary field
 * changes the version (and with it every ETag) also when the catalog itself did not change.
 */
export function buildVersionedIndex(params: {
  catalog: Catalog;
  exclusions: readonly Exclusion[];
  listings: readonly Listing[];
  requestBlocks: ReadonlyMap<string, Record<string, RequestFactsJSON>>;
  litellmEffort: ReadonlyMap<string, string>;
  apiKeyHosts: ReadonlyMap<string, readonly string[]>;
  pi: PiOfBuild;
  generatedAt: string;
  upstreamFetchedAt: string;
}): { datasetVersion: string; index: Index; pageTakenIssues: Issue[] } {
  const { catalog, exclusions, listings, requestBlocks, litellmEffort, apiKeyHosts, pi, generatedAt, upstreamFetchedAt } = params;
  const draft = attachPiSummaries(buildIndex(catalog, "", generatedAt, upstreamFetchedAt), pi);
  const datasetVersion = datasetVersionOf(buildDatasetFacts({
    catalog,
    exclusions,
    providers: draft.providers,
    entries: draft.entries,
    listings,
    requestBlocks,
    litellmEffort,
    apiKeyHosts,
  }));
  const index = attachPiSummaries(buildIndex(catalog, datasetVersion, generatedAt, upstreamFetchedAt), pi);
  // A page whose address another page has is not built (scripts/build-pages.ts); /api/v1/meta says which.
  const pageTakenIssues = takenIssues(sitePages(index).taken);
  return { datasetVersion, index, pageTakenIssues };
}

export function buildPublishedMeta(params: {
  dataDir: string;
  inputs: PublishInputs;
  datasetVersion: string;
  generatedAt: string;
  index: Index;
  status: Partial<SyncStatus> | undefined;
  exclusions: Exclusion[];
  issues: Issue[];
  pi: PiOfBuild;
  listings: readonly Listing[];
  listedSync: MetaListings["sync"];
}): Meta {
  const { dataDir, inputs, datasetVersion, generatedAt, index, status, exclusions, issues, pi, listings, listedSync } = params;
  const { upstream, observed, providerDocs, providerDocsCheck, listed, listedMeta } = inputs;
  const observedMeta = readJsonIfExists<SourceMeta>(join(dataDir, "sources", "observed.meta.json"));

  return {
    api_version: "v1",
    upstream_schema: UPSTREAM_SCHEMA,
    dataset_version: datasetVersion,
    generated_at: generatedAt,
    counts: {
      providers: index.providers.length,
      entries: index.entries.length,
      models: new Set(index.entries.map((entry) => entry.canonical_id).filter(Boolean)).size,
      added_providers: index.providers.filter((provider) => provider.origin === "added").length,
      added_entries: index.entries.filter((entry) => entry.origin === "added").length,
      corrected_entries: index.entries.filter((entry) => entry.overridden_fields.length > 0).length,
      evaluated_entries: index.entries.filter((entry) => entry.evaluation_count > 0).length,
      cache_evaluations: index.entries.reduce((sum, entry) => sum + entry.evaluation_count, 0),
      limit_evaluations: index.entries.reduce((sum, entry) => sum + entry.measured_limit_count, 0),
    },
    cache_ages_s: [...CACHE_AGES_S],
    stale_after_days: STALE_AFTER_DAYS,
    // Every key is always there: what is not known is null.
    upstream: {
      source: upstream.meta.source,
      schema: upstream.meta.schema,
      fetched_at: upstream.meta.fetched_at,
      checked_at: upstream.meta.checked_at,
      etag: upstream.meta.etag ?? null,
      commit: upstream.meta.commit ?? null,
      commit_date: upstream.meta.commit_date ?? null,
      sha256: upstream.meta.sha256,
      providers: upstream.meta.providers,
      models: upstream.meta.models,
    },
    measurements:
      observed && observedMeta
        ? { source: observedMeta.source, fetched_at: observedMeta.fetched_at, checked_at: observedMeta.checked_at, etag: observedMeta.etag ?? null, sha256: observedMeta.sha256, repository: observed.repository }
        : null,
    // The rules the evaluations were counted by, as groundtruth gives them: the methodology prints them from here.
    counting_rules: observed
      ? {
          version: observed.counting_rules.version,
          control: observed.counting_rules.control,
          min_samples: observed.counting_rules.min_samples,
          sparse_ratio: observed.counting_rules.sparse_ratio,
          revive: observed.counting_rules.revive,
          doc: `${observed.repository}/blob/main/${observed.counting_rules.doc}`,
        }
      : null,
    sync: { last_attempt_at: status?.last_attempt_at ?? null, last_attempt_ok: status?.last_attempt_ok ?? null, last_error: status?.last_error ?? null },
    exclusions,
    issues,
    license: {
      data: "MIT",
      upstream: "models.dev, MIT License, Copyright (c) 2025 models.dev",
      notice: "Baseline imported from https://models.dev. providers.dev is not affiliated with or endorsed by models.dev.",
      pi: PI_LICENSE,
      pi_notice: "The Pi block of an entry (providers_dev.pi) is imported from https://pi.dev/api/models. providers.dev is not affiliated with or endorsed by Pi.",
    },
    pi: pi.meta,
    provider_docs: providerDocs.map((file) => docsMeta(file, providerDocsCheck?.sets[file.id])),
    listings: {
      count: listings.length,
      models: listings.reduce((sum, listing) => sum + listing.model_count, 0),
      by_basis: {
        listed: listings.filter((listing) => listing.basis === "listed").length,
        "providers.dev": listings.filter((listing) => listing.basis === "providers.dev").length,
        "models.dev": listings.filter((listing) => listing.basis === "models.dev").length,
        "pi.dev": listings.filter((listing) => listing.basis === "pi.dev").length,
      },
      source: LISTED_URL,
      fetched_at: listed ? (listedMeta?.fetched_at ?? null) : null,
      checked_at: listed ? (listedMeta?.checked_at ?? null) : null,
      listed_at: listed ? (Object.values(listed.providers).map((part) => part.date).sort().at(-1) ?? null) : null,
      sync: listedSync,
    },
  };
}
