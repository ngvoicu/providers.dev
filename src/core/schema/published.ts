import type { EntryCache } from "../cache.ts";
import type { Effort } from "../effort.ts";
import type { InputWindow } from "../limits.ts";
import type { Pricing, RequestControls } from "../policy-contract.ts";
import type { Change, Json, JsonObject } from "../merge.ts";
import type { PiBlock } from "../pi.ts";
import type { ProviderDocsMeta } from "../provider-docs.ts";
import type { ClientKind, SafePrice, SafeValues } from "../safe.ts";
import type { PiMeta } from "./upstream.ts";
import { NS, type UpstreamMeta, PI_URL } from "./upstream.ts";
import type { Evidence, Access } from "./authored.ts";

export interface SourceMeta {
  source: string;
  fetched_at: string;
  checked_at: string;
  etag?: string;
  sha256: string;
}

// ---- published
// Everything providers.dev publishes of its own has a fixed set of keys: a value that is not known is null, a list
// with nothing in it is empty, and no key is ever left out. Only the models.dev part of a provider or an entry keeps
// models.dev's own shape, where an absent field means models.dev has no value.

/** The same object with every optional field made a required one that can be null. */
export type Nulled<T> = { [K in keyof T]-?: undefined extends T[K] ? Exclude<T[K], undefined> | null : T[K] };

/** Evidence as published: the note is always there, null where the author wrote none. */
export type PublishedEvidence = Nulled<Evidence>;

/** A correction as it is being worked out. */
export interface DraftProvenance extends Change {
  reason: string;
  evidence: Evidence[];
}

/** One correction to a field imported from models.dev. */
export interface Provenance {
  /** Dot path of the field, for example `limit.context`. */
  path: string;
  op: Change["op"];
  /** The published value. Null unless `op` is `set`. */
  value: Json | null;
  /** True when models.dev has a value at this path. */
  had_upstream: boolean;
  /** What models.dev says. Null unless `had_upstream`. */
  upstream: Json | null;
  reason: string;
  evidence: PublishedEvidence[];
}

export interface MeasuredLimit {
  route: string;
  route_label: string;
  client: string;
  client_label: string;
  /** Tokens. Null = this evaluation did not measure it. */
  context: number | null;
  output: number | null;
  input_accepted: number | null;
  input_refused: number | null;
  /** The largest input for which the reply showed it was read to the end. Null = not checked. */
  input_read: number | null;
  output_accepted: number | null;
  note: string | null;
  date: string | null;
  source: string;
  /** The kind of the client (design/sources-side-by-side.md, 2.3). Null = the client has none: the evaluation feeds no safe value. */
  client_kind: ClientKind | null;
}

/** Deprecated since it was added: the entry's reference price (pricing.reference_ref), named again (src/core/reference.ts). */
export interface ApiTwin {
  /** provider/model of the API entry. */
  id: string;
  /** canonical_id = the entry's canonical model names it; authored = the entry it inherits from does. */
  basis: "canonical_id" | "authored";
  /** The page the choice rests on. Null on a canonical model imported from models.dev. */
  source: string | null;
  date: string | null;
}

/** Why a subscription entry has no API twin. */
export interface ApiTwinUnknown {
  kind: "no_api_model" | "not_established" | "not_listed";
  text: string;
  date: string | null;
  evidence_url: string | null;
}

/** Per-source last-changed dates of one entry. Null = that source has no record for it. */
export interface SourceDates {
  "models.dev": string | null;
  "providers.dev": string | null;
  "pi.dev": string | null;
}

export interface ModelExtension {
  origin: "upstream" | "added";
  access: Access;
  /** Corrections that replaced, hid or removed an upstream value. Empty = none. */
  provenance: Provenance[];
  /** Fields copied from another entry, for entries we add: identity, and `cost` where a subscription entry carries the API list price. Null = nothing is inherited. */
  inherited: { from: string; fields: string[] } | null;
  /** Prompt caching beyond what the source documents: what a request can ask for, and what evaluations measured. On every entry. */
  cache: EntryCache;
  pricing: Pricing;
  /** Deprecated: pricing.reference_ref where billing is reference, named again. Null otherwise. */
  api_twin: ApiTwin | null;
  /** Why a subscription entry has no reference price and no price of its own (billing not_applicable). Null otherwise. */
  api_twin_unknown_reason: ApiTwinUnknown | null;
  /** Deprecated: safe.price of the entry reference_ref names, copied. Null where reference_ref is. */
  counted_price: SafePrice | null;
  request_controls: RequestControls;
  limits: {
    /** Limit evaluations. Empty = none. */
    measured: MeasuredLimit[];
    /** On an entry we add: which of limit.context and limit.output are our measured values. */
    from_measurement: ("context" | "output")[];
    /** How much input a request can carry on this entry, and what that rests on (`inputWindow` in limits.ts). On every entry. */
    input_window: InputWindow;
  };
  /** The safe value of each quantity and what every source states (src/core/safe.ts). On every entry. */
  safe: SafeValues;
  /** Whether the effort may change mid-conversation, and the effort of a request that names none (src/core/effort.ts). On every entry. Since 1.28.0. */
  effort: Effort;
  evidence: PublishedEvidence[];
  /** The newest date among our evidence and measurements for this entry. Null = none. */
  verified: string | null;
  /** The last day each source changed data for this entry. */
  changed: SourceDates;
  /** What pi's model catalog states for this entry, never merged into its own fields. Null = pi does not list it. */
  pi: PiBlock | null;
}

export interface ProviderExtension {
  origin: "upstream" | "added";
  access: Access;
  access_basis: string;
  access_reviewed: boolean;
  access_source: string | null;
  note: string | null;
  evidence: PublishedEvidence[];
  provenance: Provenance[];
}

export type PublishedModel = JsonObject & { id: string; name: string };

export type PublishedProvider = JsonObject & { id: string; name: string; models: Record<string, PublishedModel> };

export type Catalog = Record<string, PublishedProvider>;

export type IssueLevel = "error" | "warning" | "notice";

export interface Issue {
  level: IssueLevel;
  code:
    | "orphan-override"
    | "unknown-reason-unused"
    | "promotional-unflagged"
    | "promotional-unused"
    | "orphan-observation"
    | "excluded-observation"
    | "served-run-missing"
    | "rule-version-unread"
    | "rule-date-unread"
    | "introductory-price-unmatched"
    | "redundant-override"
    | "addition-collides"
    | "inherit-target-missing"
    | "base-model-unmatched"
    | "base-model-differs"
    | "unmapped-route"
    | "unmapped-client"
    | "client-kind-differs"
    | "invalid-authored"
    | "reserved-field"
    | "entry-without-basis"
    | "entry-not-listed"
    | "unparsed-lifetime"
    | "retention-lifetime-differs"
    | "limit-not-counted"
    | "pi-provider-collides"
    | "pi-alias-orphan"
    | "pi-alias-conflict"
    | "pi-alias-redundant"
    | "pi-snapshot-unreadable"
    | "pi-no-blocks"
    | "pi-provider-orphan"
    | "pi-provider-unmatched"
    | "pi-provider-unknown"
    | "pi-provider-unreviewed"
    | "listing-provider-unknown"
    | "listing-rule-orphan"
    | "listing-model-twice"
    | "listing-excluded-listed"
    | "listed-provider-unknown"
    | "listed-sync-failed"
    | "workday-sync-failed"
    | "litellm-sync-failed"
    | "unmapped-listing-client"
    | "page-address-taken"
    | "reference-unmapped"
    | "no-reference-orphan"
    | "no-reference-redundant"
    | "provider-docs-refused"
    | "provider-docs-control"
    | "provider-docs-differs"
    | "request-api-orphan"
    | "effort-statement-differs"
    | "provider-docs-unrecorded"
    | "provider-docs-unrecorded-orphan"
    | "provider-docs-orphan"
    | "provider-docs-not-applied"
    | "provider-docs-withdrawn"
    | "provider-docs-unreadable";
  target: string;
  message: string;
}

/**
 * What is left out of the catalog. `entry` and `provider`: an override's `exclude`, with its evidence. `rule`: a rule of
 * data/authored/catalog-rules.yaml, an editorial choice with no evidence, its target the rule id.
 */
export interface Exclusion {
  kind: "entry" | "provider" | "rule";
  target: string;
  /** What a rule leaves out, in words. Null for an entry or a provider: the target says it. */
  leaves_out: string | null;
  reason: string;
  /** The day a rule was decided. Null for an entry or a provider: the evidence carries the dates. */
  date: string | null;
  evidence: PublishedEvidence[];
  /** The entries it removed in this build. */
  entries: number;
}

export interface Meta {
  api_version: "v1";
  upstream_schema: string;
  dataset_version: string;
  generated_at: string;
  counts: {
    providers: number;
    /** Provider-model entries. */
    entries: number;
    /** Canonical models: the distinct `canonical_id` values of the entries. */
    models: number;
    added_providers: number;
    added_entries: number;
    corrected_entries: number;
    evaluated_entries: number;
    cache_evaluations: number;
    limit_evaluations: number;
  };
  /** The ages, in seconds, that every table of cache results by age has a column for, after the control at age 0. */
  cache_ages_s: number[];
  /**
   * providers.dev evidence (a correction, an evaluation, a measured lifetime) whose date is more than this many days
   * before today is shown as stale. The API publishes the dates and this number; a reader applies it to its own date.
   */
  stale_after_days: number;
  upstream: Nulled<UpstreamMeta>;
  /** The results repository the evaluations come from. Null = the dataset has none. */
  measurements: (Nulled<SourceMeta> & { repository: string }) | null;
  /** The counting rules of the evaluations, as the measurements file gives them; `doc` as an address. Null = no measurements file. Since 1.15.0. */
  counting_rules: MetaCountingRules | null;
  sync: { last_attempt_at: string | null; last_attempt_ok: boolean | null; last_error: string | null };
  exclusions: Exclusion[];
  issues: Issue[];
  license: { data: string; upstream: string; notice: string; pi: string; pi_notice: string };
  /** pi's model catalog, the second imported source. Always there: without a snapshot, `snapshot` is null and the counts 0. */
  pi: MetaPi;
  /** The listings (/api/v1/listings) and the discovery file they read. Since 1.5.0. */
  listings: MetaListings;
  /** The sets of the providers' own documentation the source provider-docs reads, with their pages. Since 1.27.0. */
  provider_docs: ProviderDocsMeta[];
}

/** `counting_rules` of /api/v1/meta: the rules groundtruth counted the cache evaluations by. */
export interface MetaCountingRules {
  version: number;
  control: string;
  min_samples: number;
  sparse_ratio: number;
  revive: boolean;
  /** The document of the rules, at the results repository. */
  doc: string;
}

export interface MetaListings {
  /** Listings in this dataset. */
  count: number;
  /** Models in them, all listings together. */
  models: number;
  /** Listings by the source of their models. */
  by_basis: { listed: number; "providers.dev": number; "models.dev": number; "pi.dev": number };
  /** The address the discovery file (listed.json) is fetched from. */
  source: string;
  /** When the discovery file this dataset is built on was fetched. Null = there is none. */
  fetched_at: string | null;
  checked_at: string | null;
  /** The newest date a provider's list in that file was read. Null = there is none. */
  listed_at: string | null;
  /** The last attempt to fetch the discovery file. All null = none is recorded. */
  sync: { last_attempt_at: string | null; last_attempt_ok: boolean | null; last_error: string | null };
}

export interface MetaPi {
  source: string;
  /** The pi import this dataset is built on. Null = built without pi data. */
  snapshot: Omit<Nulled<PiMeta>, "source"> | null;
  /** The last attempt to import pi's catalog. All null = none is recorded. */
  sync: { last_attempt_at: string | null; last_attempt_ok: boolean | null; last_error: string | null };
  /** The three add up to snapshot.models. */
  counts: { entries_with_block: number; left_out_models: number; unmatched_models: number };
}

export function ext(model: JsonObject): ModelExtension {
  return model[NS] as unknown as ModelExtension;
}

export function providerExt(provider: JsonObject): ProviderExtension {
  return provider[NS] as unknown as ProviderExtension;
}

/** `meta.pi` of a dataset without pi data: one of the fixed values of "no pi data" (design/pi-source.md, section k). */
export const noPiMeta = (): Meta["pi"] => ({
  source: PI_URL,
  snapshot: null,
  sync: { last_attempt_at: null, last_attempt_ok: null, last_error: null },
  counts: { entries_with_block: 0, left_out_models: 0, unmatched_models: 0 },
});
