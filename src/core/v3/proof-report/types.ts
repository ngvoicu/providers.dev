import type { z } from "zod";
import type { DevinPageCheckSnapshot } from "../../devin-check.ts";
import type { Listing } from "../../listings.ts";
import type { UnknownReason } from "../../safe.ts";
import type { Meta as PublishedMeta } from "../../schema.ts";
import type { ProviderHeader } from "../contract.ts";
import type { EvaluationsJSON, EvidenceJSON, InternalEntryJSON, InternalProviderReadingsJSON } from "../internal-contract.ts";
import type { PostponedNotice, ProofQuantity, RouteNote } from "../proof-scope.ts";

export interface ProofMeta {
  contract_version: number;
  dataset_version: string;
  generated_at: string;
  stale_after_days: number;
  provider_docs: PublishedMeta["provider_docs"];
  issues: PublishedMeta["issues"];
}

export type ProofEvidenceJSON = EvidenceJSON;
export type ProofEvaluationsJSON = EvaluationsJSON;
export type ProofProviderHeaderJSON = z.infer<typeof ProviderHeader>;

export type ProviderDocsSetSnapshot = ProofMeta["provider_docs"][number];
export type ProviderDocsPageSnapshot = ProviderDocsSetSnapshot["pages"][number];
export type ProviderDocsPageStatus = ProviderDocsPageSnapshot["status"];

/** Resolved explanations for blank cache values, kept with the build and off the public wire. */
export type CacheReasons = Record<"cache_short" | "cache_long", UnknownReason | null>;

/** An expanded build-time entry record: internal entry plus its evidence and evaluations. */
export interface ExpandedEntry {
  entry: InternalEntryJSON;
  evidence: ProofEvidenceJSON;
  evaluations: ProofEvaluationsJSON;
  cache_reasons?: CacheReasons | undefined;
}

/** Pure in-memory build-time dataset input to `buildProofReport`. Zero filesystem or network access. */
export interface ProofDataset {
  meta: ProofMeta;
  /** Map or array of expanded build-time entries keyed by `provider/model`. */
  entries: ReadonlyMap<string, ExpandedEntry> | readonly ExpandedEntry[];
  /** Optional provider headers from `v3/meta.json` for friendly route labels. */
  providers?: readonly ProofProviderHeaderJSON[];
  /** Optional provider listings keyed by provider ID (used to detect removed listing offers). */
  listings?: ReadonlyMap<string, Listing> | readonly Listing[];
  /** Optional internal provider readings keyed by provider ID (also checked for removed offers in unit tests). */
  readings?: ReadonlyMap<string, InternalProviderReadingsJSON> | readonly InternalProviderReadingsJSON[];
  /** Optional metadata from `v3/examples.json` for the client-consistency reference block. */
  examples?: { sha256: string | null; case_count: number };
  /** Optional stored Devin live-page check snapshot (`data/sources/devin-page-check.json`). */
  devin_check?: DevinPageCheckSnapshot | null;
}

/** Deterministic summary of `data/sources/devin-page-check.json` relative to `meta.generated_at`. */
export interface DevinCheckReportSummary {
  source_url: string;
  status: "confirmed" | "differs" | "unreadable";
  checked_at: string;
  as_of: string | null;
  checked: number;
  matched: number;
  differences: number;
  fresh: boolean;
  stale: boolean;
}

export const CELL_STATUSES = [
  "proved",
  "explained",
  "documented",
  "documented_unchecked",
  "secondary",
  "disagrees",
  "missing",
  "not_applicable",
] as const;

export type CellStatus = (typeof CELL_STATUSES)[number];
export type CellSource = "measured" | "providers.dev" | "provider-docs" | "models.dev" | "pi.dev" | "listing" | "litellm";
export type AgreementState = "agree" | "differ" | "single" | "none";
export type LimitScope = "window" | "accepted_input" | "input_cap";
export type LongOptionState = "supported" | "unsupported" | "none_documented" | "not_applicable";

export interface ProviderDocsPageMatch {
  set_id: string;
  set_name: string;
  url: string;
  read: string;
  confirmed: string | null;
  page_status: ProviderDocsPageStatus;
}

export interface PendingNoteMatch {
  note: string;
  scheduled_for: string | null;
}

export interface DocumentedEvidence {
  value: number;
  scope: LimitScope | null;
  source: Exclude<CellSource, "measured" | "listing">;
  source_label: string;
  date: string | null;
  evidence_url: string | null;
  provider_docs_page: ProviderDocsPageMatch | null;
}

export interface ProofCellBase {
  quantity: ProofQuantity;
  status: CellStatus;
  display_value: string;
  source: CellSource | null;
  source_label: string | null;
  date: string | null;
  evidence_url: string | null;
  provider_docs_page: ProviderDocsPageMatch | null;
  agreement: AgreementState;
  client_drift: boolean;
  disagreement_note: string | null;
  pending_note: PendingNoteMatch | null;
  summary: string;
}

export interface PriceCell extends ProofCellBase {
  quantity: "price";
  input: number | null;
  output: number | null;
  cache_read: number | null;
  cache_write: Record<string, number | null>;
  other_meters: string[];
  billing: "per_use" | "included" | null;
  basis: "per_use" | "reference" | "in_plan" | null;
  conditional: boolean;
  price_from: string | null;
  api_reference: string | null;
  reference_unknown_reason: "not_listed" | "no_api_model" | "not_established" | "unpriced" | null;
}

export interface LimitCell extends ProofCellBase {
  quantity: "input_window" | "max_output";
  tokens: number | null;
  at_least: boolean;
  refused_tokens: number | null;
  scope: LimitScope | null;
  context_window_tokens: number | null;
  measured_client: { client: string; label: string | null; kind: "direct" | "own_client" | "proxy" | null } | null;
  unknown_reason: string | null;
  documented_evidence: DocumentedEvidence | null;
}

export interface ProofClientRef {
  client: string;
  label: string;
}

export interface CacheProofSummaryItem {
  parameter: string | null;
  value: string | null;
  met: boolean;
  met_by: string[];
  clients_present: string[];
  clients_missing: string[];
}

export interface CacheProofDetail {
  met: boolean;
  route: string;
  route_label: string;
  asked_parameter: string | null;
  asked_value: string | null;
  met_by: string[];
  prompt_tokens: number[];
  measured_date: string | null;
  evidence_urls: string[];
  clients_present: ProofClientRef[];
  clients_missing: ProofClientRef[];
  not_applicable: Array<ProofClientRef & { why: string }>;
  unmet_reasons: string[];
  raw_reasons: string[];
  all_proofs: CacheProofSummaryItem[];
}

export interface CacheCell extends ProofCellBase {
  quantity: "cache_short" | "cache_long";
  profile_id: string | null;
  lifetime_s: number | null;
  documented_s: number | null;
  documented_evidence: DocumentedEvidence | null;
  long_option_state: LongOptionState | null;
  proof: CacheProofDetail | null;
}

export type ProofCell = PriceCell | LimitCell | CacheCell;

export interface ProofRow {
  ref: string;
  provider: string;
  route_label: string;
  model: string;
  name: string;
  canonical_id: string | null;
  type: string | null;
  access: "api" | "subscription" | null;
  release_date: string | null;
  group_id: string;
  subgroup: string | null;
  subgroup_label: string | null;
  auto_detected_recent: boolean;
  present: boolean;
  intentionally_unlisted: boolean;
  override_notice: string | null;
  status: CellStatus;
  green: boolean;
  green_or_explained: boolean;
  has_disagreement_warning: boolean;
  has_client_drift: boolean;
  cells: {
    price: PriceCell;
    input_window: LimitCell;
    max_output: LimitCell;
    cache_short: CacheCell;
    cache_long: CacheCell;
  };
}

export interface ProofGroupReport {
  id: string;
  title: string;
  description: string | null;
  route_notes: RouteNote[];
  rows: ProofRow[];
  summary: GroupSummaryCounts;
}

export type StatusCounts = Record<CellStatus, number>;

export interface GroupSummaryCounts {
  id: string;
  title: string;
  rows: number;
  green_rows: number;
  green_or_explained_rows: number;
  rows_by_status: StatusCounts;
  cells_by_status: StatusCounts;
}

export interface ClientConsistencyMetadata {
  status: "not_run_at_build";
  command: string;
  offline_command: string;
  clients: readonly string[];
  examples_sha256: string | null;
  examples_case_count: number | null;
  note: string;
}

export interface ProofSummary {
  total_rows: number;
  present_rows: number;
  missing_scope_rows: number;
  green_rows: number;
  green_or_explained_rows: number;
  rows_with_disagreement_warning: number;
  rows_with_client_drift: number;
  total_cells: number;
  cells_by_status: StatusCounts;
  by_quantity: Record<ProofQuantity, StatusCounts>;
  rows_by_status: StatusCounts;
  by_group: GroupSummaryCounts[];
  disagreement_warnings: number;
  client_drift_cells: number;
  provider_docs_pages: {
    total: number;
    confirmed: number;
    unchecked: number;
    unreadable: number;
    differs: number;
  };
}

export interface ProofReport {
  schema_version: 1;
  dataset_version: string;
  generated_at: string;
  contract_version: number;
  recent_since: string | null;
  groups: ProofGroupReport[];
  postponed: PostponedNotice[];
  provider_docs: ProviderDocsSetSnapshot[];
  devin_check: DevinCheckReportSummary | null;
  client_consistency: ClientConsistencyMetadata;
  missing_scope_refs: string[];
  summary: ProofSummary;
}
