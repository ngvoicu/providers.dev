// Pure reliability proof report builder (RP-06 + PDS-03c).
// Build-time / static only: NEVER import this module from `worker/`.
// Every number, source, URL, date, agreement state, and cache-proof status is read directly
// from the built v2 dataset (`meta` + expanded entries + optional provider readings/examples).
import type { z } from "zod";
import type { LifetimeProof } from "../cache.ts";
import {
  devinDaysBetween,
  DevinPageCheckSnapshot,
  normalizeDevinRate,
  sameDevinPriceFingerprint,
  type DevinLongContextFingerprint,
  type DevinPriceFingerprint,
} from "../devin-check.ts";
import { DEVIN_PAGE_URL, DEVIN_PROVIDER } from "../devin-page.ts";
import { exact, isStale, usdUnrounded, type Today } from "../format.ts";
import type { PriceStatement, SourceValue } from "../safe.ts";
import { lifetimeWords, SOURCE_NAME, span } from "../safe-view.ts";
import { runReasons } from "../render.ts";
import type { EntryJSON, Evidence, Evaluations, Meta, ProviderHeader, ReadingJSON } from "./contract.ts";
import { price, select } from "./rules.ts";
import {
  DEFAULT_PROOF_SCOPE,
  DEFAULT_ROUTE_LABELS,
  PROOF_QUANTITIES,
  type ActiveProviderSelector,
  type PendingNoteConfig,
  type PostponedNotice,
  type ProofGroupConfig,
  type ProofQuantity,
  type ProofScope,
  type RouteNote,
} from "./proof-scope.ts";

export { DEFAULT_PROOF_SCOPE, PROOF_QUANTITIES, ProofScopeSchema } from "./proof-scope.ts";
export type { ProofQuantity, ProofScope } from "./proof-scope.ts";

export type V2MetaJSON = z.infer<typeof Meta>;
export type V2EvidenceJSON = z.infer<typeof Evidence>;
export type V2EvaluationsJSON = z.infer<typeof Evaluations>;
export type V2ProviderHeaderJSON = z.infer<typeof ProviderHeader>;
export type ProviderDocsSetSnapshot = V2MetaJSON["provider_docs"][number];
export type ProviderDocsPageSnapshot = ProviderDocsSetSnapshot["pages"][number];
export type ProviderDocsPageStatus = ProviderDocsPageSnapshot["status"];

/** An expanded v2 entry record: core entry plus its evidence and evaluations shards. */
export interface ExpandedV2Entry {
  entry: EntryJSON;
  evidence: V2EvidenceJSON;
  evaluations: V2EvaluationsJSON;
}

/** Pure in-memory v2 dataset input to `buildProofReport`. Zero filesystem or network access. */
export interface ProofDataset {
  meta: V2MetaJSON;
  /** Map or array of expanded v2 entries keyed by `provider/model`. */
  entries: ReadonlyMap<string, ExpandedV2Entry> | readonly ExpandedV2Entry[];
  /** Optional provider headers from `v2/index.json` for friendly route labels. */
  providers?: readonly V2ProviderHeaderJSON[];
  /** Optional provider readings keyed by provider ID (used to detect removed listing offers). */
  readings?: ReadonlyMap<string, ReadingJSON> | readonly ReadingJSON[];
  /** Optional metadata from `v2/examples.json` for the client-consistency reference block. */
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

export type CellSource = "measured" | "providers.dev" | "provider-docs" | "models.dev" | "pi.dev" | "listing";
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
  /** Referenced API entry ID when the route is reference-priced (`basis === "reference"`). */
  price_from: string | null;
  /** Any known API reference entry ID on a subscription entry (including `per_use` routes like Devin). */
  api_reference: string | null;
  reference_unknown_reason: "not_listed" | "no_api_model" | "not_established" | "unpriced" | null;
}

export interface LimitCell extends ProofCellBase {
  quantity: "input_window" | "max_output";
  tokens: number | null;
  at_least: boolean;
  refused_tokens: number | null;
  scope: LimitScope | null;
  /** Shared context window when larger than or distinct from `input_window`. */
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

/** Modalities where text context limits and text prompt caching do not apply unless explicitly stated. */
const NON_TEXT_TYPES = new Set([
  "image",
  "audio",
  "realtime",
  "video",
  "tts",
  "transcription",
  "embedding",
  "rerank",
  "moderation",
]);

/** Row roll-up precedence: worst status first. */
const ROW_STATUS_ORDER: readonly CellStatus[] = [
  "disagrees",
  "missing",
  "secondary",
  "documented_unchecked",
  "documented",
  "explained",
  "proved",
  "not_applicable",
] as const;

const PROOF_CLIENT_LABELS: Readonly<Record<string, string>> = {
  pi: "Pi",
  "agent+cliproxyapi": "Pi via Provimux",
  direct: "groundtruth's probe",
  cliproxyapi: "groundtruth's probe via Provimux",
};

const REFERENCE_UNKNOWN_WORDS: Readonly<Record<NonNullable<PriceCell["reference_unknown_reason"]>, string>> = {
  no_api_model: "Included in plan; no separate API model exists.",
  not_listed: "Included in plan; API model is not listed in the catalog.",
  unpriced: "Included in plan; referenced API entry is unpriced.",
  not_established: "Included in plan; API reference is not established.",
};

const emptyStatusCounts = (): StatusCounts => ({
  proved: 0,
  explained: 0,
  documented: 0,
  documented_unchecked: 0,
  secondary: 0,
  disagrees: 0,
  missing: 0,
  not_applicable: 0,
});

const friendlyClient = (client: string, label: string): string => PROOF_CLIENT_LABELS[client] ?? label;

const andList = (items: readonly string[]): string =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

const splitRef = (ref: string): { provider: string; model: string } => {
  const slash = ref.indexOf("/");
  return { provider: ref.slice(0, slash), model: ref.slice(slash + 1) };
};

function metaAsOf(meta: V2MetaJSON): Today {
  return {
    date: new Date(`${meta.generated_at.slice(0, 10)}T00:00:00Z`),
    stale_after_days: meta.stale_after_days,
  };
}

function isStaleForMeta(date: string | null | undefined, meta: V2MetaJSON): boolean {
  return isStale(date, metaAsOf(meta));
}

const DEVIN_FUTURE_TOLERANCE_DAYS = 1;

function isFreshConfirmedDocsPage(page: ProviderDocsPageMatch | null, meta: V2MetaJSON): boolean {
  return page !== null && page.page_status === "confirmed" && page.confirmed !== null && !isStaleForMeta(page.confirmed, meta);
}

function parseDevinCheckSnapshot(raw: DevinPageCheckSnapshot | null | undefined): DevinPageCheckSnapshot | null {
  if (!raw) return null;
  const parsed = DevinPageCheckSnapshot.safeParse(raw);
  if (!parsed.success) return null;
  if (normalizeDocsUrl(parsed.data.source_url, "origin_path_query") !== normalizeDocsUrl(DEVIN_PAGE_URL, "origin_path_query")) {
    return null;
  }
  return parsed.data;
}

function devinCheckFreshness(snapshot: DevinPageCheckSnapshot, meta: V2MetaJSON): { fresh: boolean; stale: boolean; ahead: boolean } {
  const metaDay = meta.generated_at.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(metaDay)) return { fresh: false, stale: false, ahead: false };
  const ageDays = devinDaysBetween(snapshot.checked_at, metaDay);
  const stale = ageDays > meta.stale_after_days;
  const ahead = ageDays < -DEVIN_FUTURE_TOLERANCE_DAYS;
  return { fresh: !stale && !ahead, stale, ahead };
}

function summarizeDevinCheck(snapshot: DevinPageCheckSnapshot | null, meta: V2MetaJSON): DevinCheckReportSummary | null {
  if (snapshot === null) return null;
  const { fresh, stale } = devinCheckFreshness(snapshot, meta);
  return {
    source_url: snapshot.source_url,
    status: snapshot.status === "matches" ? "confirmed" : snapshot.status,
    checked_at: snapshot.checked_at,
    as_of: snapshot.as_of,
    checked: snapshot.checked,
    matched: snapshot.matched_ids.length,
    differences: snapshot.differences.length,
    fresh,
    stale,
  };
}

/**
 * Extract the canonical Devin price fingerprint from a built v2 entry's pricing block.
 * Returns `null` (failing closed to `explained`) for any rate shape outside what `checkDevin` compares.
 */
function v2DevinPriceFingerprint(pricing: EntryJSON["pricing"]): DevinPriceFingerprint | null {
  if (pricing.conditions.length > 0) return null;
  if (pricing.rates.other.length > 0 || pricing.rates.withheld.length > 0) return null;
  if (pricing.billing.length !== 1) return null;
  const billingRow = pricing.billing[0]!;
  if (billingRow.value !== "per_use" || Object.values(billingRow.when).some((value) => value !== undefined)) return null;

  let standard: Omit<DevinPriceFingerprint, "long_context"> | null = null;
  let longContext: DevinLongContextFingerprint | null = null;

  for (const { when, value } of pricing.rates.text) {
    if (value === null) return null;
    for (const [key, fieldValue] of Object.entries(when)) {
      if (fieldValue === undefined) continue;
      if (key !== "service_tier" && key !== "context_tokens_gt") return null;
    }
    if (when.service_tier !== undefined && when.service_tier !== "standard") return null;

    const writeEntries = Object.entries(value.cache_write).filter(([, rate]) => rate !== undefined);
    let cacheWrite: number | null = null;
    if (writeEntries.length === 1 && writeEntries[0]![0] === "*") {
      cacheWrite = normalizeDevinRate(writeEntries[0]![1]);
    } else if (writeEntries.length > 0) {
      return null;
    }

    const amounts = {
      input: normalizeDevinRate(value.input),
      output: normalizeDevinRate(value.output),
      cache_read: normalizeDevinRate(value.cache_read),
      cache_write: cacheWrite,
    };

    if (when.context_tokens_gt !== undefined) {
      if (longContext !== null || !Number.isSafeInteger(when.context_tokens_gt) || when.context_tokens_gt <= 0) {
        return null;
      }
      longContext = { threshold: when.context_tokens_gt, ...amounts };
    } else {
      if (standard !== null) return null;
      standard = amounts;
    }
  }

  return standard === null ? null : { ...standard, long_context: longContext };
}

function isDevinPageCitation(entry: EntryJSON, basis: PriceCell["basis"], evidenceUrl: string | null): boolean {
  return (
    entry.provider === DEVIN_PROVIDER &&
    basis === "per_use" &&
    evidenceUrl !== null &&
    normalizeDocsUrl(evidenceUrl, "origin_path_query") === normalizeDocsUrl(DEVIN_PAGE_URL, "origin_path_query")
  );
}

/**
 * Normalize a documentation URL for matching `evidence_url` against `meta.provider_docs[].pages[]`.
 * - `"origin_path_query"`: lowercases scheme/host, strips default port and trailing slash, drops `#hash`, preserves `?query`.
 * - `"origin_path"`: same, and also drops `?query` as a fallback when citations carry query parameters.
 */
export function normalizeDocsUrl(raw: string, mode: "origin_path_query" | "origin_path" = "origin_path_query"): string {
  try {
    const parsed = new URL(raw.trim());
    const protocol = parsed.protocol.toLowerCase();
    const hostname = parsed.hostname.toLowerCase();
    const port =
      parsed.port === "" ||
      (protocol === "https:" && parsed.port === "443") ||
      (protocol === "http:" && parsed.port === "80")
        ? ""
        : `:${parsed.port}`;
    const pathname = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, "") : parsed.pathname;
    if (mode === "origin_path") return `${protocol}//${hostname}${port}${pathname}`;
    const params = [...parsed.searchParams.entries()].sort(([a, av], [b, bv]) => a.localeCompare(b) || av.localeCompare(bv));
    const search = params.length > 0 ? `?${new URLSearchParams(params).toString()}` : "";
    return `${protocol}//${hostname}${port}${pathname}${search}`;
  } catch {
    const trimmed = raw.trim();
    const noHash = trimmed.split("#")[0] ?? trimmed;
    const base = mode === "origin_path" ? (noHash.split("?")[0] ?? noHash) : noHash;
    return base.replace(/\/+$/, "");
  }
}

/**
 * Provider-agnostic PDS-03c matcher: links a documentation statement's `evidence_url` to its entry
 * in `/api/v2/meta`'s `provider_docs[].pages[]`. Checks exact match first, then hash-stripped match,
 * then query-and-hash-stripped match scoped to the entry's provider(s) and requiring a unique path match.
 */
export function matchProviderDocsPage(
  evidenceUrl: string | null,
  providerDocs: readonly ProviderDocsSetSnapshot[],
  provider?: string | readonly string[],
): ProviderDocsPageMatch | null {
  if (evidenceUrl === null || evidenceUrl.trim() === "") return null;
  const toMatch = (set: ProviderDocsSetSnapshot, page: ProviderDocsPageSnapshot): ProviderDocsPageMatch => ({
    set_id: set.id,
    set_name: set.name,
    url: page.url,
    read: page.read,
    confirmed: page.confirmed,
    page_status: page.status,
  });

  // Pass 1: exact string match.
  for (const set of providerDocs) {
    for (const page of set.pages) {
      if (page.url === evidenceUrl) return toMatch(set, page);
    }
  }
  // Pass 2: normalized origin + path + query (ignoring #hash, trailing slash, host case).
  const targetWithQuery = normalizeDocsUrl(evidenceUrl, "origin_path_query");
  for (const set of providerDocs) {
    for (const page of set.pages) {
      if (normalizeDocsUrl(page.url, "origin_path_query") === targetWithQuery) return toMatch(set, page);
    }
  }
  // Pass 3: normalized origin + path (also ignoring ?query parameters).
  // Requires an allowed provider matching `set.providers` AND a unique path match across candidate pages.
  if (provider === undefined) return null;
  const allowedProviders = new Set(typeof provider === "string" ? [provider] : provider);
  if (allowedProviders.size === 0) return null;
  const targetPathOnly = normalizeDocsUrl(evidenceUrl, "origin_path");
  const candidates: ProviderDocsPageMatch[] = [];
  for (const set of providerDocs) {
    if (!set.providers.some((p) => allowedProviders.has(p))) continue;
    for (const page of set.pages) {
      if (normalizeDocsUrl(page.url, "origin_path") === targetPathOnly) {
        candidates.push(toMatch(set, page));
      }
    }
  }
  return candidates.length === 1 ? candidates[0]! : null;
}

function labelForSource(source: CellSource | null, page: ProviderDocsPageMatch | null): string | null {
  if (source === null) return null;
  if (source === "listing") return "Model listing";
  if (source === "provider-docs" && page !== null) return page.set_name;
  return SOURCE_NAME[source];
}

function matchPendingNote(
  ref: string,
  provider: string,
  quantity: ProofQuantity,
  notes: readonly PendingNoteConfig[],
): PendingNoteMatch | null {
  // Explicit `ref` / `refs` note takes precedence over provider-wide note.
  const exactMatch = notes.find(
    (item) => (item.ref === ref || (item.refs?.includes(ref) ?? false)) && item.quantities.includes(quantity),
  );
  const hit = exactMatch ?? notes.find((item) => item.provider === provider && item.quantities.includes(quantity));
  return hit ? { note: hit.note, scheduled_for: hit.scheduled_for } : null;
}

function isPriceStatement(statement: SourceValue | PriceStatement): statement is PriceStatement {
  return "input" in statement;
}

function priceStatementsOf(evidence: V2EvidenceJSON): PriceStatement[] {
  return evidence.statements
    .filter((item) => item.quantity === "price" && isPriceStatement(item.statement))
    .map((item) => item.statement as PriceStatement);
}

function numericStatementsOf(evidence: V2EvidenceJSON, quantity: Exclude<ProofQuantity, "price">): SourceValue[] {
  return evidence.statements
    .filter((item) => item.quantity === quantity && !isPriceStatement(item.statement))
    .map((item) => item.statement as SourceValue);
}

function agreementFor(
  hasConflict: boolean,
  primaryStatements: readonly { source: string; withheld: boolean }[],
): AgreementState {
  if (hasConflict) return "differ";
  const nonPi = primaryStatements.filter((item) => item.source !== "pi.dev");
  if (nonPi.length === 0) return "none";
  if (nonPi.length === 1) return "single";
  return "agree";
}

function formatPriceStatementBrief(stmt: PriceStatement): string {
  if (stmt.withheld) return `${stmt.source}: withheld${stmt.date ? ` (${stmt.date})` : ""}`;
  const inStr = stmt.input === null ? "—" : usdUnrounded(stmt.input);
  const outStr = stmt.output === null ? "—" : usdUnrounded(stmt.output);
  const parts = [`${inStr}/${outStr}`];
  if (stmt.cache_read !== null) parts.push(`read ${usdUnrounded(stmt.cache_read)}`);
  if (stmt.cache_write !== null) parts.push(`write ${usdUnrounded(stmt.cache_write)}`);
  else if (stmt.cache_write_lifetimes.length > 0) {
    parts.push(
      `write ${stmt.cache_write_lifetimes
        .map((w) => `${w.lifetime_s !== null ? span(w.lifetime_s) : (w.lifetime_value ?? "?")}: ${usdUnrounded(w.price)}`)
        .join(", ")}`,
    );
  }
  return `${stmt.source}: ${parts.join(", ")}${stmt.date ? ` (${stmt.date})` : ""}`;
}

function formatNumericStatementBrief(quantity: Exclude<ProofQuantity, "price">, stmt: SourceValue): string {
  if (stmt.withheld) return `${stmt.source}: withheld${stmt.date ? ` (${stmt.date})` : ""}`;
  if (stmt.value === null) return `${stmt.source}: unknown`;
  if (quantity === "cache_short" || quantity === "cache_long") {
    const base = `${lifetimeWords(stmt.value)} (${exact(stmt.value)} s)`;
    const miss = stmt.below !== null ? `, first miss at ${span(stmt.below)}` : "";
    return `${stmt.source}: ${base}${miss}${stmt.date ? ` (${stmt.date})` : ""}`;
  }
  const bound = stmt.at_least ? "≥ " : "";
  const scope = quantity === "input_window" && stmt.scope ? `, ${stmt.scope === "input" ? (stmt.source === "measured" ? "accepted input" : "input cap") : "window"}` : "";
  const refused = stmt.below !== null ? `, refused at ${exact(stmt.below)}` : "";
  return `${stmt.source}: ${bound}${exact(stmt.value)} tokens${scope}${refused}${stmt.date ? ` (${stmt.date})` : ""}`;
}

function docsDateText(page: ProviderDocsPageMatch | null, fallbackDate: string | null): string {
  if (page === null) return fallbackDate ? `read ${fallbackDate}` : "date unknown";
  if (page.page_status === "confirmed" && page.confirmed !== null) {
    return page.confirmed === page.read
      ? `confirmed ${page.confirmed}`
      : `confirmed ${page.confirmed}, read ${page.read}`;
  }
  return `${page.page_status}, read ${page.read}${page.confirmed ? `, last confirmed ${page.confirmed}` : ""}`;
}

function standardPriceFacts(entry: EntryJSON, generatedAt: string) {
  return {
    at: generatedAt,
    api: entry.recommended_api ?? undefined,
    service_tier: "standard",
    batch: false,
    input_tokens: 0,
    region: "global",
    cache_hint: "none",
    billing_mode: entry.access === "subscription" ? "included" : undefined,
    ...(entry.provider === "alibaba" || entry.provider === "alibaba-cn" ? { request_option: "cache:implicit" } : {}),
  };
}

function formatHeadlinePrice(input: number | null, output: number | null, otherMeters: readonly string[]): string {
  if (input !== null || output !== null) {
    const base = `${input === null ? "—" : usdUnrounded(input)} / ${output === null ? "—" : usdUnrounded(output)}`;
    if (otherMeters.length > 0 && (input === null || output === null)) {
      return `${base} (+${otherMeters.length} ${otherMeters.length === 1 ? "meter" : "meters"})`;
    }
    return base;
  }
  if (otherMeters.length > 0) return `Metered (${otherMeters.join(", ")})`;
  return "Unknown";
}

function buildPriceCell(
  record: ExpandedV2Entry,
  meta: V2MetaJSON,
  pendingNotes: readonly PendingNoteConfig[],
  overrideNotice: string | null,
  devinCheck: DevinPageCheckSnapshot | null,
): PriceCell {
  const { entry, evidence } = record;
  const ref = `${entry.provider}/${entry.model}`;
  const facts = standardPriceFacts(entry, meta.generated_at);
  const { rates, billing: billingTable, reference, stamp } = entry.pricing;
  const input = price(rates.text, facts, meta.generated_at, (card) => card?.input ?? null);
  const output = price(rates.text, facts, meta.generated_at, (card) => card?.output ?? null);
  const cacheRead = price(rates.text, facts, meta.generated_at, (card) => card?.cache_read ?? null);
  const matchedWrite = price(rates.text, facts, meta.generated_at, (card) => card?.cache_write ?? null);
  const cacheWrite: Record<string, number | null> = matchedWrite ? { ...matchedWrite } : {};
  const otherMeters = rates.other.map((item) => item.meter);
  const billing = select(billingTable, facts);
  const conditional = [...billingTable, ...rates.text, ...rates.other.flatMap((m) => m.rates)].some(
    ({ when }) => Object.keys(when).length > 0,
  );
  const hasAnyPrice = input !== null || output !== null || otherMeters.length > 0;
  const apiReference = reference?.status === "known" ? reference.ref : null;
  const referenceUnknownReason = reference?.status === "unknown" ? reference.reason : null;
  const basis: PriceCell["basis"] = !hasAnyPrice
    ? entry.access === "subscription" && reference?.status === "unknown"
      ? "in_plan"
      : null
    : billing === "included"
      ? "reference"
      : billing;
  const priceFrom = basis === "reference" ? apiReference : null;

  const statements = priceStatementsOf(evidence);
  const primaryStmt =
    (stamp.source !== null ? statements.find((item) => item.source === stamp.source) : undefined) ??
    statements.find((item) => item.withheld) ??
    statements[0] ??
    null;

  const source: CellSource | null = stamp.source ?? primaryStmt?.source ?? null;
  const date: string | null = stamp.date ?? primaryStmt?.date ?? null;
  const evidenceUrl: string | null = primaryStmt?.evidence_url ?? null;
  const allowedPriceProviders: string | readonly string[] =
    priceFrom !== null ? [entry.provider, splitRef(priceFrom).provider] : entry.provider;
  let providerDocsPage =
    source === "provider-docs" || source === "providers.dev"
      ? matchProviderDocsPage(evidenceUrl, meta.provider_docs, allowedPriceProviders)
      : null;
  let devinDisagreementNote: string | null = null;
  const sourceLabel = labelForSource(source, providerDocsPage);
  const hasConflict = entry.source_conflicts.includes("price");
  const clientDrift = entry.client_drift.includes("price");
  const agreement = agreementFor(hasConflict, statements);
  const nonPi = statements.filter((item) => item.source !== "pi.dev");
  const disagreementNote = hasConflict
    ? nonPi.length > 0
      ? `Sources disagree: ${nonPi.map(formatPriceStatementBrief).join("; ")}.`
      : "Primary price sources disagree (conditional or non-base rate conflict)."
    : null;

  const displayValue =
    basis === "in_plan"
      ? "In plan"
      : primaryStmt?.withheld
        ? "Withheld"
        : formatHeadlinePrice(input, output, otherMeters);

  const pending = matchPendingNote(ref, entry.provider, "price", pendingNotes);
  const refPrefix = priceFrom !== null ? `Reference API list price (${priceFrom}), ` : "";
  const cap = (text: string): string => (text.length === 0 ? text : text[0]!.toUpperCase() + text.slice(1));

  let status: CellStatus;
  let summary: string;

  if (primaryStmt?.withheld) {
    if (hasConflict) {
      status = "disagrees";
      summary = disagreementNote!;
    } else {
      status = "explained";
      summary = `Price explicitly withheld by providers.dev${date ? ` (${date})` : ""}.`;
    }
  } else if (!hasAnyPrice && source === null) {
    if (basis === "in_plan" && referenceUnknownReason !== null) {
      status = "explained";
      summary = REFERENCE_UNKNOWN_WORDS[referenceUnknownReason];
    } else if (pending !== null) {
      status = "explained";
      summary = pending.note;
    } else {
      status = "missing";
      summary = "No price stated by any source.";
    }
  } else if (hasConflict) {
    status = "disagrees";
    summary = disagreementNote!;
  } else if (source === "provider-docs") {
    const setText = providerDocsPage?.set_name ?? "provider documentation";
    if (isFreshConfirmedDocsPage(providerDocsPage, meta)) {
      status = "proved";
      summary = cap(`${refPrefix}documented by ${setText} (${docsDateText(providerDocsPage, date)}).`);
    } else if (providerDocsPage?.page_status === "confirmed") {
      status = "documented_unchecked";
      const staleReason =
        providerDocsPage.confirmed === null
          ? "missing confirmation date"
          : `stale confirmation, older than ${meta.stale_after_days} days`;
      summary = cap(`${refPrefix}documented by ${setText} (${docsDateText(providerDocsPage, date)}; ${staleReason}).`);
    } else if (providerDocsPage?.page_status === "differs") {
      status = "disagrees";
      summary = cap(`${refPrefix}live check of ${setText} reports differs (${docsDateText(providerDocsPage, date)}).`);
    } else {
      status = "documented_unchecked";
      summary = cap(
        `${refPrefix}documented by ${setText} (${providerDocsPage ? docsDateText(providerDocsPage, date) : `page not in meta provider_docs, read ${date ?? "date unknown"}`}).`,
      );
    }
  } else if (source === "providers.dev") {
    if (providerDocsPage?.page_status === "differs") {
      status = "disagrees";
      summary = cap(`${refPrefix}live check of ${providerDocsPage.set_name} reports differs (${docsDateText(providerDocsPage, date)}).`);
    } else if (evidenceUrl !== null && date !== null && isFreshConfirmedDocsPage(providerDocsPage, meta) && !isStaleForMeta(date, meta)) {
      status = "proved";
      summary = cap(`${refPrefix}documented via providers.dev and confirmed by ${providerDocsPage!.set_name} (${docsDateText(providerDocsPage, date)}).`);
    } else if (evidenceUrl !== null && date !== null && providerDocsPage?.page_status === "confirmed") {
      status = "explained";
      const staleReason =
        providerDocsPage.confirmed === null
          ? "missing confirmation date"
          : `older than ${meta.stale_after_days} days`;
      summary = cap(`${refPrefix}hand-cited from provider pricing page; live confirmation is stale (${staleReason}).`);
    } else if (providerDocsPage === null && devinCheck !== null && isDevinPageCitation(entry, basis, evidenceUrl)) {
      const freshness = devinCheckFreshness(devinCheck, meta);
      const readDay = date ?? devinCheck.as_of ?? devinCheck.checked_at;
      if (devinCheck.status === "unreadable") {
        status = "explained";
        summary = cap(`${refPrefix}hand-cited from Devin's models page; latest live price check was unreadable.`);
      } else if (freshness.stale) {
        status = "explained";
        summary = cap(
          `${refPrefix}hand-cited from Devin's models page; live price check from ${devinCheck.checked_at} is stale (older than ${meta.stale_after_days} days).`,
        );
      } else if (freshness.ahead) {
        status = "explained";
        summary = cap(
          `${refPrefix}hand-cited from Devin's models page; live price check date (${devinCheck.checked_at}) is ahead of this dataset.`,
        );
      } else {
        const entryDiffs = devinCheck.differences.filter((item) => item.entry_id === entry.model);
        if (entryDiffs.length > 0) {
          const detail = entryDiffs.map((item) => item.message.replace(/\.+$/, "")).join("; ");
          status = "disagrees";
          providerDocsPage = {
            set_id: "devin-page-check",
            set_name: "Devin models page",
            url: DEVIN_PAGE_URL,
            read: readDay,
            confirmed: null,
            page_status: "differs",
          };
          devinDisagreementNote = `Live check of Devin's models page disagreed (${devinCheck.checked_at}): ${detail}.`;
          summary = cap(`${refPrefix}live check of Devin's models page reports a difference (${devinCheck.checked_at}): ${detail}.`);
        } else if (!Object.hasOwn(devinCheck.matched_prices, entry.model)) {
          status = "explained";
          summary = cap(
            `${refPrefix}hand-cited from Devin's models page; entry was not included in the latest live price check (${devinCheck.checked_at}).`,
          );
        } else {
          const currentFp = v2DevinPriceFingerprint(entry.pricing);
          const checkedFp = devinCheck.matched_prices[entry.model]!;
          if (currentFp !== null && sameDevinPriceFingerprint(checkedFp, currentFp)) {
            status = "proved";
            providerDocsPage = {
              set_id: "devin-page-check",
              set_name: "Devin models page",
              url: DEVIN_PAGE_URL,
              read: readDay,
              confirmed: devinCheck.checked_at,
              page_status: "confirmed",
            };
            summary = cap(
              `${refPrefix}documented via providers.dev and confirmed against Devin's models page (confirmed ${devinCheck.checked_at}${date && date !== devinCheck.checked_at ? `, read ${date}` : ""}).`,
            );
          } else {
            status = "explained";
            summary = cap(
              `${refPrefix}hand-cited from Devin's models page; published price differs from the snapshot checked on ${devinCheck.checked_at} and awaits re-check.`,
            );
          }
        }
      }
    } else if (evidenceUrl !== null && date !== null) {
      status = "explained";
      const staleSuffix = isStaleForMeta(date, meta)
        ? ` Citation is from ${date} (older than ${meta.stale_after_days} days).`
        : "";
      summary = cap(`${refPrefix}hand-cited from provider pricing page; not yet confirmed by an automated provider_docs check.${staleSuffix}`);
    } else {
      status = "explained";
      summary = cap(`${refPrefix}stated by providers.dev without both dated citation and URL.`);
    }
  } else if (source === "models.dev" || source === "pi.dev" || source === "listing") {
    status = "secondary";
    const noticeSuffix = overrideNotice !== null ? ` (${overrideNotice})` : "";
    const baseSummary = cap(`${refPrefix}from ${sourceLabel ?? source}${date ? ` (${date})` : ""}, second-hand catalog${noticeSuffix}.`);
    summary = pending !== null ? `${baseSummary} ${pending.note}` : baseSummary;
  } else if (pending !== null) {
    status = "explained";
    summary = pending.note;
  } else {
    status = "missing";
    summary = "No verified price source.";
  }

  return {
    quantity: "price",
    status,
    display_value: displayValue,
    source,
    source_label: sourceLabel,
    date,
    evidence_url: evidenceUrl,
    provider_docs_page: providerDocsPage,
    agreement,
    client_drift: clientDrift,
    disagreement_note:
      disagreementNote ??
      devinDisagreementNote ??
      (status === "disagrees" && providerDocsPage?.page_status === "differs"
        ? `Provider docs page check status is "differs" (${providerDocsPage.url}).`
        : null),
    pending_note: status === "proved" ? null : pending,
    summary,
    input,
    output,
    cache_read: cacheRead,
    cache_write: cacheWrite,
    other_meters: otherMeters,
    billing,
    basis,
    conditional,
    price_from: priceFrom,
    api_reference: apiReference,
    reference_unknown_reason: referenceUnknownReason,
  };
}

function scopeForLimit(quantity: "input_window" | "max_output", stmt: SourceValue | null, atLeast: boolean): LimitScope | null {
  if (quantity === "max_output" || stmt === null) return null;
  if (stmt.source === "measured") {
    if (stmt.scope === "input" || atLeast) return "accepted_input";
    if (stmt.scope === "window") return "window";
    return null;
  }
  if (stmt.scope === "input") return "input_cap";
  if (stmt.scope === "window") return "window";
  return null;
}

function scopeLabel(scope: LimitScope | null): string {
  if (scope === "window") return "window";
  if (scope === "accepted_input") return "accepted input";
  if (scope === "input_cap") return "input cap";
  return "";
}

function buildDocumentedEvidence(
  quantity: Exclude<ProofQuantity, "price">,
  statements: readonly SourceValue[],
  providerDocs: readonly ProviderDocsSetSnapshot[],
  provider: string,
): DocumentedEvidence | null {
  const order: readonly Exclude<CellSource, "measured" | "listing">[] = [
    "provider-docs",
    "providers.dev",
    "models.dev",
    "pi.dev",
  ];
  for (const src of order) {
    const stmt = statements.find((item) => item.source === src && !item.withheld && item.value !== null);
    if (!stmt || stmt.value === null) continue;
    const page = src === "provider-docs" ? matchProviderDocsPage(stmt.evidence_url, providerDocs, provider) : null;
    return {
      value: stmt.value,
      scope: quantity === "input_window" ? scopeForLimit("input_window", stmt, false) : null,
      source: src,
      source_label: labelForSource(src, page) ?? src,
      date: stmt.date,
      evidence_url: stmt.evidence_url,
      provider_docs_page: page,
    };
  }
  return null;
}

function buildLimitCell(
  record: ExpandedV2Entry,
  quantity: "input_window" | "max_output",
  meta: V2MetaJSON,
  pendingNotes: readonly PendingNoteConfig[],
  overrideNotice: string | null,
): LimitCell {
  const { entry, evidence, evaluations } = record;
  const ref = `${entry.provider}/${entry.model}`;
  const tokens = quantity === "input_window" ? entry.limits.input_window : entry.limits.max_output;
  const note = quantity === "input_window" ? entry.limit_notes.input_window : entry.limit_notes.max_output;
  const statements = numericStatementsOf(evidence, quantity);
  const primaryStmt =
    (note.source !== null ? statements.find((item) => item.source === note.source) : undefined) ??
    statements.find((item) => item.withheld) ??
    statements[0] ??
    null;

  const source: CellSource | null = note.source ?? primaryStmt?.source ?? null;
  const date: string | null = note.date ?? primaryStmt?.date ?? null;
  const evidenceUrl: string | null = primaryStmt?.evidence_url ?? null;
  const matchedDocsPage =
    source === "provider-docs" || source === "providers.dev"
      ? matchProviderDocsPage(evidenceUrl, meta.provider_docs, entry.provider)
      : null;
  const providerDocsPage = source === "provider-docs" || matchedDocsPage?.page_status === "differs" ? matchedDocsPage : null;
  const sourceLabel = labelForSource(source, providerDocsPage);
  const hasConflict = entry.source_conflicts.includes(quantity);
  const clientDrift = entry.client_drift.includes(quantity);
  const agreement = agreementFor(hasConflict, statements);
  const nonPi = statements.filter((item) => item.source !== "pi.dev");
  const disagreementNote = hasConflict
    ? `Sources disagree: ${nonPi.map((s) => formatNumericStatementBrief(quantity, s)).join("; ")}.`
    : null;
  const scope = scopeForLimit(quantity, primaryStmt, note.at_least);
  const contextWindowTokens =
    quantity === "input_window" && entry.limits.context !== null && entry.limits.context !== tokens
      ? entry.limits.context
      : null;
  const documentedEvidence =
    source === "measured" ? buildDocumentedEvidence(quantity, statements, meta.provider_docs, entry.provider) : null;
  const measuredClient =
    source === "measured" && primaryStmt?.client
      ? { client: primaryStmt.client, label: primaryStmt.client_label, kind: primaryStmt.client_kind }
      : null;
  const refusedTokens = source === "measured" ? (primaryStmt?.below ?? null) : null;
  const isNonText = entry.type !== null && NON_TEXT_TYPES.has(entry.type);
  const hasLimitEval = evaluations.limits.some((item) =>
    quantity === "input_window"
      ? item.input_accepted !== null || item.input_refused !== null || item.context !== null
      : item.output !== null || item.output_accepted !== null,
  );
  const hasMeasurement = statements.some((item) => item.source === "measured") || hasLimitEval;
  const pending = hasMeasurement ? null : matchPendingNote(ref, entry.provider, quantity, pendingNotes);

  let status: CellStatus;
  let displayValue: string;
  let summary: string;

  if (tokens === null) {
    if (hasConflict) {
      status = "disagrees";
      displayValue = primaryStmt?.withheld ? "Withheld" : "Unknown";
      summary = disagreementNote!;
    } else if (primaryStmt?.withheld) {
      status = "explained";
      displayValue = "Withheld";
      summary = note.reason ?? `Explicitly withheld by providers.dev${date ? ` (${date})` : ""}.`;
    } else if (note.reason !== null) {
      status = "explained";
      displayValue = "Unknown";
      summary = note.reason;
    } else if (isNonText && source === null) {
      status = "not_applicable";
      displayValue = "Not applicable";
      summary = `${entry.type} model; text token limit not applicable.`;
    } else if (pending !== null) {
      status = "explained";
      displayValue = "Unknown";
      summary = pending.note;
    } else {
      status = "missing";
      displayValue = "Unknown";
      summary = "No value stated by any source.";
    }
  } else {
    const scopeSuffix = scope !== null ? ` (${scopeLabel(scope)})` : "";
    displayValue = `${note.at_least ? "≥ " : ""}${exact(tokens)} tokens`;
    if (hasConflict) {
      status = "disagrees";
      summary = disagreementNote!;
    } else if (source === "measured") {
      // Measured limits carry no proof per published methodology (/docs/methodology/).
      status = "explained";
      const boundText = note.at_least ? " (lower bound)" : "";
      const scopePart = scope !== null ? `, ${scopeLabel(scope)}` : "";
      const probeNote = "Measured by probe; formal limit proof criteria are separate (see Methodology).";
      if (evidenceUrl !== null && date !== null) {
        const clientText = measuredClient ? ` via ${friendlyClient(measuredClient.client, measuredClient.label ?? measuredClient.client)}` : "";
        const staleText = isStaleForMeta(date, meta) ? ` (older than ${meta.stale_after_days} days)` : "";
        const refusedText = refusedTokens !== null ? `, refused at ${exact(refusedTokens)}` : "";
        const docBeside =
          documentedEvidence?.source === "provider-docs" && documentedEvidence.provider_docs_page !== null
            ? `; ${documentedEvidence.provider_docs_page.set_name} states ${exact(documentedEvidence.value)} (${docsDateText(documentedEvidence.provider_docs_page, documentedEvidence.date)})`
            : "";
        summary = `Measured ${displayValue}${boundText}${scopePart}${clientText} on ${date}${staleText}${refusedText}${docBeside}. ${probeNote}`;
      } else {
        const datePart = date !== null ? ` on ${date}${isStaleForMeta(date, meta) ? ` (older than ${meta.stale_after_days} days)` : ""}` : "";
        summary = `Measured ${displayValue}${boundText}${scopePart}${datePart} without both dated citation and raw result URL. ${probeNote}`;
      }
    } else if (source === "provider-docs") {
      const setText = providerDocsPage?.set_name ?? "provider documentation";
      if (isFreshConfirmedDocsPage(providerDocsPage, meta)) {
        status = "proved";
        summary = `Documented${scopeSuffix} by ${setText} (${docsDateText(providerDocsPage, date)}).`;
      } else if (providerDocsPage?.page_status === "confirmed") {
        status = "documented_unchecked";
        const staleReason =
          providerDocsPage.confirmed === null
            ? "missing confirmation date"
            : `stale confirmation, older than ${meta.stale_after_days} days`;
        summary = `Documented${scopeSuffix} by ${setText} (${docsDateText(providerDocsPage, date)}; ${staleReason}).`;
      } else if (providerDocsPage?.page_status === "differs") {
        status = "disagrees";
        summary = `Live check of ${setText} reports differs (${docsDateText(providerDocsPage, date)}).`;
      } else {
        status = "documented_unchecked";
        summary = `Documented${scopeSuffix} by ${setText} (${providerDocsPage ? docsDateText(providerDocsPage, date) : `page not in meta provider_docs, read ${date ?? "date unknown"}`}).`;
      }
    } else if (source === "providers.dev") {
      if (providerDocsPage?.page_status === "differs") {
        status = "disagrees";
        summary = `Live check of ${providerDocsPage.set_name} reports differs (${docsDateText(providerDocsPage, date)}).`;
      } else {
        // Hand-authored citation (not a live-checked provider-docs page).
        status = "explained";
        const staleText = date !== null && isStaleForMeta(date, meta) ? `, older than ${meta.stale_after_days} days` : "";
        summary =
          evidenceUrl !== null && date !== null
            ? `Cited by providers.dev${scopeSuffix} on ${date}${staleText} (not measured or live-checked via provider-docs).`
            : `Stated by providers.dev${scopeSuffix} without both dated citation and URL.`;
      }
    } else if (source === "models.dev" || source === "pi.dev" || source === "listing") {
      status = "secondary";
      const noticeSuffix = overrideNotice !== null ? ` (${overrideNotice})` : "";
      const baseSummary = `From ${sourceLabel ?? source}${scopeSuffix}${date ? ` (${date})` : ""}, second-hand catalog${noticeSuffix}.`;
      summary = pending !== null ? `${baseSummary} ${pending.note}` : baseSummary;
    } else {
      status = "missing";
      summary = "No verified source.";
    }
  }

  return {
    quantity,
    status,
    display_value: displayValue,
    source,
    source_label: sourceLabel,
    date,
    evidence_url: evidenceUrl,
    provider_docs_page: providerDocsPage,
    agreement,
    client_drift: clientDrift,
    disagreement_note:
      status === "disagrees" && disagreementNote === null && providerDocsPage?.page_status === "differs"
        ? `Provider docs page check status is "differs" (${providerDocsPage.url}).`
        : disagreementNote,
    pending_note: status === "proved" || status === "not_applicable" ? null : pending,
    summary,
    tokens,
    at_least: note.at_least,
    refused_tokens: refusedTokens,
    scope,
    context_window_tokens: contextWindowTokens,
    measured_client: measuredClient,
    unknown_reason: note.reason,
    documented_evidence: documentedEvidence,
  };
}

function selectPrimaryProof(
  proofs: readonly LifetimeProof[],
  profileId: string | null,
  kind: "short" | "long",
): LifetimeProof | null {
  if (proofs.length === 0) return null;
  if (profileId !== null) {
    const exactId = proofs.find((p) => p.value === profileId);
    if (exactId) return exactId;
  }
  if (kind === "short") {
    const defaultAsked = proofs.find((p) => p.value === null);
    if (defaultAsked) return defaultAsked;
  }
  return proofs[0] ?? null;
}

function uniqueSortedNumbers(values: readonly (number | null)[]): number[] {
  return [...new Set(values.filter((v): v is number => v !== null))].sort((a, b) => a - b);
}

function buildCacheProofDetail(
  proofs: readonly LifetimeProof[],
  profileId: string | null,
  kind: "short" | "long",
  evaluations: V2EvaluationsJSON,
): { detail: CacheProofDetail; allMet: boolean; latestRunUrl: string | null } | null {
  const primary = selectPrimaryProof(proofs, profileId, kind);
  if (!primary) return null;
  const runById = new Map(evaluations.cache.map((run) => [run.id, run]));
  const allMet = proofs.every((p) => p.met);

  const activeRunIds = primary.met ? primary.met_by : primary.evaluation_ids;
  const resolvedRuns = activeRunIds
    .map((id) => runById.get(id))
    .filter((run): run is V2EvaluationsJSON["cache"][number] => run !== undefined);
  // Prefer current (non-replaced) runs when extracting unmet reasons; fall back to all resolved runs if all are replaced.
  const currentRuns = resolvedRuns.filter((run) => run.replaced_by === null);
  const focusRuns = primary.met ? resolvedRuns : currentRuns.length > 0 ? currentRuns : resolvedRuns;

  const promptTokens = uniqueSortedNumbers(focusRuns.map((run) => run.prompt_tokens));
  const sortedRunsByDate = [...focusRuns].sort(
    (a, b) => a.date.localeCompare(b.date) || a.source.localeCompare(b.source),
  );
  const latestRun = sortedRunsByDate.at(-1) ?? null;
  const measuredDate = latestRun?.date ?? null;
  const latestRunUrl = latestRun?.source ?? null;
  const evidenceUrls = [...new Set(focusRuns.map((run) => run.source))].sort();

  const clientsPresent: ProofClientRef[] = primary.clients_present.map((c) => ({
    client: c.client,
    label: friendlyClient(c.client, c.client_label),
  }));
  const missingByClient = new Map<string, ProofClientRef>();
  for (const proof of proofs) {
    if (proof.met) continue;
    for (const c of proof.clients_missing) {
      if (!missingByClient.has(c.client)) {
        missingByClient.set(c.client, {
          client: c.client,
          label: friendlyClient(c.client, c.client_label),
        });
      }
    }
  }
  const clientsMissing: ProofClientRef[] = [...missingByClient.values()];
  const notApplicable = primary.not_applicable.map((c) => ({
    client: c.client,
    label: friendlyClient(c.client, c.client_label),
    why: c.why,
  }));

  const rawReasonsSet = new Set<string>();
  const unmetReasonsSet = new Set<string>();

  if (!primary.met || !allMet) {
    for (const proof of proofs) {
      if (proof.met) continue;
      if (proof.clients_missing.length > 0) {
        const names = andList(proof.clients_missing.map((c) => friendlyClient(c.client, c.client_label)));
        const prefix = proofs.length > 1 ? `[${proof.value ?? "default"}] ` : "";
        unmetReasonsSet.add(`${prefix}missing qualifying run through ${names}`);
      }
      const pRuns = proof.evaluation_ids
        .map((id) => runById.get(id))
        .filter((run): run is V2EvaluationsJSON["cache"][number] => run !== undefined);
      const pCurrent = pRuns.filter((run) => run.replaced_by === null);
      const pFocus = pCurrent.length > 0 ? pCurrent : pRuns;
      for (const run of pFocus) {
        if (!run.proof || run.proof.met) continue;
        for (const raw of run.proof.reasons) rawReasonsSet.add(raw);
        for (const plain of runReasons(run.proof.reasons)) unmetReasonsSet.add(plain);
      }
      if (unmetReasonsSet.size === 0 && rawReasonsSet.size === 0) {
        unmetReasonsSet.add("no evaluation meets the proof bar");
      }
    }
  }

  const allProofs: CacheProofSummaryItem[] = proofs.map((p) => ({
    parameter: p.parameter,
    value: p.value,
    met: p.met,
    met_by: [...p.met_by],
    clients_present: p.clients_present.map((c) => c.client),
    clients_missing: p.clients_missing.map((c) => c.client),
  }));

  return {
    allMet,
    latestRunUrl,
    detail: {
      met: primary.met && allMet,
      route: primary.route,
      route_label: primary.route_label,
      asked_parameter: primary.parameter,
      asked_value: primary.value,
      met_by: [...primary.met_by],
      prompt_tokens: promptTokens,
      measured_date: measuredDate,
      evidence_urls: evidenceUrls,
      clients_present: clientsPresent,
      clients_missing: clientsMissing,
      not_applicable: notApplicable,
      unmet_reasons: [...unmetReasonsSet],
      raw_reasons: [...rawReasonsSet],
      all_proofs: allProofs,
    },
  };
}

function formatCacheDisplay(lifetimeS: number | null): string {
  if (lifetimeS === null) return "Unknown";
  if (lifetimeS === 0) return "No safe lifetime (0 s)";
  return `${lifetimeWords(lifetimeS)} (${exact(lifetimeS)} s)`;
}

function buildCacheCell(
  record: ExpandedV2Entry,
  quantity: "cache_short" | "cache_long",
  meta: V2MetaJSON,
  pendingNotes: readonly PendingNoteConfig[],
  overrideNotice: string | null,
): CacheCell {
  const { entry, evidence, evaluations } = record;
  const ref = `${entry.provider}/${entry.model}`;
  const kind: "short" | "long" = quantity === "cache_short" ? "short" : "long";
  const profileId = kind === "short" ? entry.cache.short_profile : entry.cache.long_profile;
  const profile = profileId !== null ? (entry.cache.profiles[profileId] ?? null) : null;
  const statements = numericStatementsOf(evidence, quantity);
  const runsForKind = evaluations.cache.filter((run) => run.retention_profile === kind);
  const proofsForKind = evaluations.cache_proofs.filter((p) => p.retention_profile === kind);
  const builtProof = buildCacheProofDetail(proofsForKind, profileId, kind, evaluations);
  const proof = builtProof?.detail ?? null;
  const documentedEvidence = buildDocumentedEvidence(quantity, statements, meta.provider_docs, entry.provider);
  const measuredStmt = statements.find((item) => item.source === "measured" && !item.withheld) ?? null;

  const primaryStmt =
    (profile?.stamp.source !== null && profile?.stamp.source !== undefined
      ? statements.find((item) => item.source === profile.stamp.source)
      : undefined) ??
    statements.find((item) => item.withheld) ??
    statements[0] ??
    null;

  const lifetimeS = profile?.rely_on_s ?? (primaryStmt?.withheld ? null : (primaryStmt?.value ?? null));
  const documentedS = documentedEvidence?.value ?? profile?.documented.documented ?? profile?.retention_s ?? null;
  const source: CellSource | null = profile?.stamp.source ?? primaryStmt?.source ?? null;
  const date: string | null = profile?.stamp.date ?? primaryStmt?.date ?? null;
  const evidenceUrl: string | null = primaryStmt?.evidence_url ?? proof?.evidence_urls[0] ?? null;
  const providerDocsPage =
    source === "provider-docs" ? matchProviderDocsPage(evidenceUrl, meta.provider_docs, entry.provider) : null;
  const sourceLabel = labelForSource(source, providerDocsPage);
  const hasConflict = entry.source_conflicts.includes(quantity);
  const clientDrift = entry.client_drift.includes(quantity);
  const agreement = agreementFor(hasConflict, statements);
  const nonPi = statements.filter((item) => item.source !== "pi.dev");
  const disagreementNote = hasConflict
    ? `Sources disagree: ${nonPi.map((s) => formatNumericStatementBrief(quantity, s)).join("; ")}.`
    : null;

  const isNonText = entry.type !== null && NON_TEXT_TYPES.has(entry.type);
  const retentionSupport = entry.controls["cache.retention"].support;
  const hasAnySignal =
    profile !== null ||
    statements.length > 0 ||
    runsForKind.length > 0 ||
    proofsForKind.length > 0;

  let longOptionState: LongOptionState | null = null;
  if (kind === "long") {
    if (hasAnySignal) longOptionState = "supported";
    else if (isNonText) longOptionState = "not_applicable";
    else if (retentionSupport === "unsupported") longOptionState = "unsupported";
    else longOptionState = "none_documented";
  }

  const hasMeasurement =
    runsForKind.length > 0 ||
    proofsForKind.length > 0 ||
    statements.some((item) => item.source === "measured");
  const pending = hasMeasurement ? null : matchPendingNote(ref, entry.provider, quantity, pendingNotes);
  const docSuffix = (): string => {
    if (!documentedEvidence) return "";
    if (documentedEvidence.source === "provider-docs" && documentedEvidence.provider_docs_page !== null) {
      return `${documentedEvidence.provider_docs_page.set_name} states ${formatCacheDisplay(documentedEvidence.value)} (${docsDateText(documentedEvidence.provider_docs_page, documentedEvidence.date)})`;
    }
    return `${documentedEvidence.source_label} states ${formatCacheDisplay(documentedEvidence.value)}${documentedEvidence.date ? ` (${documentedEvidence.date})` : ""}`;
  };

  let status: CellStatus;
  let displayValue = formatCacheDisplay(lifetimeS);
  let summary: string;
  let finalSource = source;
  let finalDate = date;
  let finalUrl = evidenceUrl;
  let finalDocsPage = providerDocsPage;

  // 1. Proven via cache_proofs (`met: true`) — ALWAYS supersedes any pending measurement note.
  if (proof !== null && proof.met) {
    status = "proved";
    finalSource = "measured";
    // Keep finalDate and finalUrl paired to the same measurement record; all qualifying URLs stay in `proof.evidence_urls`.
    if (measuredStmt !== null) {
      finalDate = measuredStmt.date;
      finalUrl = measuredStmt.evidence_url;
    } else {
      finalDate = proof.measured_date ?? date;
      finalUrl = builtProof?.latestRunUrl ?? proof.evidence_urls[0] ?? evidenceUrl;
    }
    finalDocsPage = null;
    const arms = andList(proof.clients_present.map((c) => c.label));
    const tokText =
      proof.prompt_tokens.length > 0
        ? ` at ${proof.prompt_tokens.map((t) => `${exact(t)}-token`).join("/")} prompt`
        : "";
    const dateText = finalDate ? ` (${finalDate})` : "";
    const conflictText = hasConflict && disagreementNote ? ` Warning: ${disagreementNote}` : "";
    summary = `Proven across ${arms}${tokText}${dateText}.${conflictText}`;
  } else if (kind === "long" && !hasAnySignal) {
    // 2a. Reserve `not_applicable` strictly for unsupported routes and non-text modalities.
    // `none_documented` (`cache.retention` support unknown) stays `explained` so unknowns never inflate green rows.
    if (longOptionState === "unsupported") {
      status = "not_applicable";
      displayValue = "Not applicable";
      summary = "Long cache retention is not supported on this route.";
    } else if (longOptionState === "not_applicable") {
      status = "not_applicable";
      displayValue = "Not applicable";
      summary = `${entry.type} model; cache retention not applicable.`;
    } else {
      status = "explained";
      displayValue = "None documented";
      summary = "No long cache retention option is documented or measured on this route.";
    }
  } else if (kind === "short" && isNonText && !hasAnySignal) {
    // 2b. Non-text model with no caching signal at all.
    status = "not_applicable";
    displayValue = "Not applicable";
    summary = `${entry.type} model; text prompt caching not applicable.`;
  } else if (primaryStmt?.withheld) {
    if (hasConflict) {
      status = "disagrees";
      displayValue = "Withheld";
      summary = disagreementNote!;
    } else {
      status = "explained";
      displayValue = "Withheld";
      summary = `Cache lifetime explicitly withheld by providers.dev${date ? ` (${date})` : ""}.`;
    }
  } else if (hasConflict) {
    // 3. Unproven cell whose primary sources contradict each other.
    status = "disagrees";
    const extra: string[] = [disagreementNote!];
    if (proof && proof.unmet_reasons.length > 0) extra.push(`Unmet proof: ${proof.unmet_reasons.join("; ")}.`);
    if (pending) extra.push(pending.note);
    summary = extra.join(" ");
  } else if (proof !== null && !proof.met) {
    // 4. Measured with unmet cache_proofs — surface exact unmet reasons, never hide as proved.
    status = "explained";
    const parts: string[] = [];
    const ds = docSuffix();
    if (ds) parts.push(`${ds}.`);
    parts.push(`Not proven: ${proof.unmet_reasons.join("; ")}.`);
    if (pending) parts.push(pending.note);
    summary = parts.join(" ");
  } else if (runsForKind.length > 0) {
    // 5. Measured evaluation present without cache_proofs metadata.
    status = "explained";
    const parts: string[] = [];
    const ds = docSuffix();
    if (ds) parts.push(`${ds}.`);
    parts.push("Measured evaluation present without proof metadata.");
    if (pending) parts.push(pending.note);
    summary = parts.join(" ");
  } else if (source === "provider-docs" && providerDocsPage?.page_status === "differs") {
    const setText = providerDocsPage.set_name;
    status = "disagrees";
    const baseSummary = `Live check of ${setText} reports differs (${docsDateText(providerDocsPage, date)}).`;
    summary = pending !== null ? `${baseSummary} ${pending.note}` : baseSummary;
  } else if (source === "models.dev" || source === "pi.dev" || source === "listing") {
    // Never upgrade a second-hand catalog cell to `explained` when a pending note is attached; show the note alongside `secondary`.
    status = "secondary";
    const noticeSuffix = overrideNotice !== null ? ` (${overrideNotice})` : "";
    const baseSummary = `From ${sourceLabel ?? source}${date ? ` (${date})` : ""}, unmeasured second-hand catalog${noticeSuffix}.`;
    summary = pending !== null ? `${baseSummary} ${pending.note}` : baseSummary;
  } else if (pending !== null && entry.cache.support !== "no") {
    // 6. Unmeasured primary-documented or absent cell with a pending measurement note (caching applies).
    status = "explained";
    const ds = docSuffix();
    summary = ds ? `${ds}. ${pending.note}` : pending.note;
  } else if (source === "provider-docs") {
    const setText = providerDocsPage?.set_name ?? "provider documentation";
    if (isFreshConfirmedDocsPage(providerDocsPage, meta)) {
      status = "documented";
      summary = `Documented by ${setText} (${docsDateText(providerDocsPage, date)}); not yet client-measured.`;
    } else if (providerDocsPage?.page_status === "confirmed") {
      status = "documented_unchecked";
      const staleReason =
        providerDocsPage.confirmed === null
          ? "missing confirmation date"
          : `stale confirmation, older than ${meta.stale_after_days} days`;
      summary = `Documented by ${setText} (${docsDateText(providerDocsPage, date)}; ${staleReason}); not yet client-measured.`;
    } else {
      status = "documented_unchecked";
      summary = `Documented by ${setText} (${providerDocsPage ? docsDateText(providerDocsPage, date) : `page not in meta provider_docs, read ${date ?? "date unknown"}`}); not yet client-measured.`;
    }
  } else if (source === "providers.dev") {
    status = "documented";
    summary = `Documented via providers.dev${date ? ` (${date})` : ""}; not yet client-measured.`;
  } else {
    status = "missing";
    summary = "No cache lifetime documented or measured.";
  }

  return {
    quantity,
    status,
    display_value: displayValue,
    source: finalSource,
    source_label: labelForSource(finalSource, finalDocsPage),
    date: finalDate,
    evidence_url: finalUrl,
    provider_docs_page: finalDocsPage,
    agreement,
    client_drift: clientDrift,
    disagreement_note:
      status === "disagrees" && disagreementNote === null && providerDocsPage?.page_status === "differs"
        ? `Provider docs page check status is "differs" (${providerDocsPage.url}).`
        : disagreementNote,
    pending_note: status === "proved" || status === "not_applicable" ? null : pending,
    summary,
    profile_id: profileId,
    lifetime_s: lifetimeS,
    documented_s: documentedS,
    documented_evidence: documentedEvidence,
    long_option_state: longOptionState,
    proof,
  };
}

function rollUpRowStatus(cells: ProofRow["cells"]): CellStatus {
  const statuses = PROOF_QUANTITIES.map((q) => cells[q].status);
  for (const candidate of ROW_STATUS_ORDER) {
    if (statuses.includes(candidate)) return candidate;
  }
  return "proved";
}

function makeUnlistedRow(
  ref: string,
  groupId: string,
  routeLabel: string,
  subgroup: string | null,
  subgroupLabel: string | null,
  modelLabel: string | undefined,
  unlistedReason: string | undefined,
): ProofRow {
  const { provider, model } = splitRef(ref);
  const intentional = unlistedReason !== undefined;
  const status: CellStatus = intentional ? "explained" : "missing";
  const displayValue = intentional ? "Not listed" : "Missing";
  const summary = unlistedReason ?? "Entry not found in built v2 dataset.";
  const base = {
    status,
    display_value: displayValue,
    source: null,
    source_label: null,
    date: null,
    evidence_url: null,
    provider_docs_page: null,
    agreement: "none" as const,
    client_drift: false,
    disagreement_note: null,
    pending_note: null,
    summary,
  };
  const cells: ProofRow["cells"] = {
    price: {
      ...base,
      quantity: "price",
      input: null,
      output: null,
      cache_read: null,
      cache_write: {},
      other_meters: [],
      billing: null,
      basis: null,
      conditional: false,
      price_from: null,
      api_reference: null,
      reference_unknown_reason: null,
    },
    input_window: {
      ...base,
      quantity: "input_window",
      tokens: null,
      at_least: false,
      refused_tokens: null,
      scope: null,
      context_window_tokens: null,
      measured_client: null,
      unknown_reason: intentional ? unlistedReason : null,
      documented_evidence: null,
    },
    max_output: {
      ...base,
      quantity: "max_output",
      tokens: null,
      at_least: false,
      refused_tokens: null,
      scope: null,
      context_window_tokens: null,
      measured_client: null,
      unknown_reason: intentional ? unlistedReason : null,
      documented_evidence: null,
    },
    cache_short: {
      ...base,
      quantity: "cache_short",
      profile_id: null,
      lifetime_s: null,
      documented_s: null,
      documented_evidence: null,
      long_option_state: null,
      proof: null,
    },
    cache_long: {
      ...base,
      quantity: "cache_long",
      profile_id: null,
      lifetime_s: null,
      documented_s: null,
      documented_evidence: null,
      long_option_state: null,
      proof: null,
    },
  };
  return {
    ref,
    provider,
    route_label: routeLabel,
    model,
    name: modelLabel ?? model,
    canonical_id: null,
    type: null,
    access: null,
    release_date: null,
    group_id: groupId,
    subgroup,
    subgroup_label: subgroupLabel,
    auto_detected_recent: false,
    present: false,
    intentionally_unlisted: intentional,
    override_notice: null,
    status,
    green: false,
    green_or_explained: intentional,
    has_disagreement_warning: false,
    has_client_drift: false,
    cells,
  };
}

function devinSubgroup(entry: EntryJSON): { rank: number; key: string; label: string } {
  const lab = entry.canonical_id?.split("/")[0] ?? null;
  if (entry.model.startsWith("swe-")) return { rank: 0, key: "swe", label: "Devin SWE" };
  if (lab === "anthropic" || entry.model.startsWith("claude-")) return { rank: 1, key: "anthropic", label: "Claude on Devin" };
  if (lab === "openai" || entry.model.startsWith("gpt-")) return { rank: 2, key: "openai", label: "OpenAI on Devin" };
  if (lab === "google" || entry.model.startsWith("gemini-")) return { rank: 3, key: "google", label: "Google on Devin" };
  if (lab === "meta" || entry.model.startsWith("muse-")) return { rank: 4, key: "meta", label: "Meta on Devin" };
  return { rank: 5, key: "other", label: "Other labs on Devin" };
}

function isRemovedInReadings(entry: EntryJSON, reading: ReadingJSON | undefined): boolean {
  if (!reading) return false;
  const row = reading.readings.find((item) => item.entry && item.model === entry.model);
  if (!row || row.offers.length === 0) return false;
  return row.offers.every((offer) => offer.removed_on !== null);
}

function selectActiveProviderEntries(
  selector: ActiveProviderSelector,
  allEntries: readonly ExpandedV2Entry[],
  readingsByProvider: ReadonlyMap<string, ReadingJSON>,
): Array<{ record: ExpandedV2Entry; subgroup: string | null; subgroupLabel: string | null }> {
  const excluded = new Set(selector.exclude_statuses);
  const reading = readingsByProvider.get(selector.provider);
  const matching = allEntries.filter(({ entry }) => {
    if (entry.provider !== selector.provider) return false;
    if (entry.status !== null && excluded.has(entry.status)) return false;
    if (selector.exclude_removed_offers && isRemovedInReadings(entry, reading)) return false;
    return true;
  });

  if (selector.subgroup_by === "devin_family") {
    return matching
      .map((record) => ({ record, group: devinSubgroup(record.entry) }))
      .sort((a, b) => {
        if (a.group.rank !== b.group.rank) return a.group.rank - b.group.rank;
        // Put newest releases first inside each subgroup (so swe-2-1 leads SWE, claude-fable-5-2 leads Claude, etc.).
        const dateCmp = (b.record.entry.release_date ?? "").localeCompare(a.record.entry.release_date ?? "");
        if (dateCmp !== 0) return dateCmp;
        return a.record.entry.model.localeCompare(b.record.entry.model);
      })
      .map(({ record, group }) => ({ record, subgroup: group.key, subgroupLabel: group.label }));
  }

  return matching
    .sort((a, b) => (b.entry.release_date ?? "").localeCompare(a.entry.release_date ?? "") || a.entry.model.localeCompare(b.entry.model))
    .map((record) => ({ record, subgroup: null, subgroupLabel: null }));
}

function summarizeGroup(id: string, title: string, rows: readonly ProofRow[]): GroupSummaryCounts {
  const rowsByStatus = emptyStatusCounts();
  const cellsByStatus = emptyStatusCounts();
  let greenRows = 0;
  let greenOrExplainedRows = 0;
  for (const row of rows) {
    rowsByStatus[row.status] += 1;
    if (row.green) greenRows += 1;
    if (row.green_or_explained) greenOrExplainedRows += 1;
    for (const q of PROOF_QUANTITIES) {
      cellsByStatus[row.cells[q].status] += 1;
    }
  }
  return {
    id,
    title,
    rows: rows.length,
    green_rows: greenRows,
    green_or_explained_rows: greenOrExplainedRows,
    rows_by_status: rowsByStatus,
    cells_by_status: cellsByStatus,
  };
}

function buildEntryRow(
  record: ExpandedV2Entry,
  groupId: string,
  routeLabel: string,
  subgroup: string | null,
  subgroupLabel: string | null,
  autoDetectedRecent: boolean,
  meta: V2MetaJSON,
  pendingNotes: readonly PendingNoteConfig[],
  overrideNoticeByRef: ReadonlyMap<string, string>,
  devinCheck: DevinPageCheckSnapshot | null,
): ProofRow {
  const { entry } = record;
  const ref = `${entry.provider}/${entry.model}`;
  const ownNotice = overrideNoticeByRef.get(ref) ?? null;
  const refTarget = entry.pricing.reference?.status === "known" ? entry.pricing.reference.ref : null;
  const priceNotice = ownNotice ?? (refTarget ? (overrideNoticeByRef.get(refTarget) ?? null) : null);

  const cells: ProofRow["cells"] = {
    price: buildPriceCell(record, meta, pendingNotes, priceNotice, devinCheck),
    input_window: buildLimitCell(record, "input_window", meta, pendingNotes, ownNotice),
    max_output: buildLimitCell(record, "max_output", meta, pendingNotes, ownNotice),
    cache_short: buildCacheCell(record, "cache_short", meta, pendingNotes, ownNotice),
    cache_long: buildCacheCell(record, "cache_long", meta, pendingNotes, ownNotice),
  };
  const status = rollUpRowStatus(cells);
  const allCells = PROOF_QUANTITIES.map((q) => cells[q]);
  const green = allCells.every((c) => c.status === "proved" || c.status === "not_applicable");
  const greenOrExplained = allCells.every(
    (c) => c.status === "proved" || c.status === "explained" || c.status === "not_applicable",
  );
  return {
    ref,
    provider: entry.provider,
    route_label: routeLabel,
    model: entry.model,
    name: entry.name,
    canonical_id: entry.canonical_id,
    type: entry.type,
    access: entry.access,
    release_date: entry.release_date,
    group_id: groupId,
    subgroup,
    subgroup_label: subgroupLabel,
    auto_detected_recent: autoDetectedRecent,
    present: true,
    intentionally_unlisted: false,
    override_notice: ownNotice,
    status,
    green,
    green_or_explained: greenOrExplained,
    has_disagreement_warning: allCells.some((c) => c.agreement === "differ"),
    has_client_drift: allCells.some((c) => c.client_drift),
    cells,
  };
}

function providerDocsNotAppliedMap(meta: V2MetaJSON): Map<string, string> {
  const map = new Map<string, string>();
  for (const issue of meta.issues) {
    if (issue.code === "provider-docs-not-applied") {
      map.set(issue.target, `provider-docs not applied to ${issue.target}: hand override present`);
    }
  }
  return map;
}

/**
 * Build the complete, deterministic reliability proof report from an in-memory v2 dataset.
 * Pure function: zero filesystem access, zero network calls, zero hardcoded values or pass labels.
 */
export function buildProofReport(dataset: ProofDataset, scope: ProofScope = DEFAULT_PROOF_SCOPE): ProofReport {
  const { meta } = dataset;
  const entryMap: ReadonlyMap<string, ExpandedV2Entry> =
    dataset.entries instanceof Map
      ? dataset.entries
      : new Map((dataset.entries as readonly ExpandedV2Entry[]).map((item) => [`${item.entry.provider}/${item.entry.model}`, item]));
  const allEntries = [...entryMap.values()];

  const readingsByProvider: ReadonlyMap<string, ReadingJSON> =
    dataset.readings === undefined
      ? new Map()
      : dataset.readings instanceof Map
        ? dataset.readings
        : new Map((dataset.readings as readonly ReadingJSON[]).map((item) => [item.provider, item]));

  const providerNameById = new Map<string, string>();
  for (const header of dataset.providers ?? []) providerNameById.set(header.id, header.name);
  const routeLabelOf = (provider: string): string =>
    DEFAULT_ROUTE_LABELS[provider] ?? providerNameById.get(provider) ?? provider;

  const devinCheck = parseDevinCheckSnapshot(dataset.devin_check);
  const overrideNoticeByRef = providerDocsNotAppliedMap(meta);
  const seenRefs = new Set<string>();
  const missingScopeRefs: string[] = [];
  const groups: ProofGroupReport[] = [];

  const buildGroup = (config: ProofGroupConfig): ProofGroupReport => {
    const rows: ProofRow[] = [];
    for (const pinned of config.entries) {
      if (seenRefs.has(pinned.ref)) continue;
      seenRefs.add(pinned.ref);
      const { provider } = splitRef(pinned.ref);
      const record = entryMap.get(pinned.ref);
      if (!record) {
        if (pinned.unlisted_reason === undefined) missingScopeRefs.push(pinned.ref);
        rows.push(
          makeUnlistedRow(
            pinned.ref,
            config.id,
            routeLabelOf(provider),
            pinned.subgroup ?? null,
            pinned.subgroup_label ?? null,
            pinned.model_label,
            pinned.unlisted_reason,
          ),
        );
        continue;
      }
      rows.push(
        buildEntryRow(
          record,
          config.id,
          routeLabelOf(provider),
          pinned.subgroup ?? null,
          pinned.subgroup_label ?? null,
          false,
          meta,
          scope.pending_notes,
          overrideNoticeByRef,
          devinCheck,
        ),
      );
    }

    for (const selector of config.active_providers) {
      for (const { record, subgroup, subgroupLabel } of selectActiveProviderEntries(selector, allEntries, readingsByProvider)) {
        const ref = `${record.entry.provider}/${record.entry.model}`;
        if (seenRefs.has(ref)) continue;
        seenRefs.add(ref);
        rows.push(
          buildEntryRow(
            record,
            config.id,
            routeLabelOf(record.entry.provider),
            subgroup,
            subgroupLabel,
            false,
            meta,
            scope.pending_notes,
            overrideNoticeByRef,
            devinCheck,
          ),
        );
      }
    }

    return {
      id: config.id,
      title: config.title,
      description: config.description ?? null,
      route_notes: config.route_notes.map((n) => ({ ...n })),
      rows,
      summary: summarizeGroup(config.id, config.title, rows),
    };
  };

  for (const config of scope.groups) {
    groups.push(buildGroup(config));
  }

  // Auto-detect recent big-provider releases not already covered by a core group.
  if (scope.recent_releases !== null) {
    const { id, title, since, providers } = scope.recent_releases;
    const watched = new Set(providers);
    const excludedStatuses = new Set(["deprecated", "retired"]);
    const recentRecords = allEntries
      .filter(({ entry }) => {
        const ref = `${entry.provider}/${entry.model}`;
        if (seenRefs.has(ref)) return false;
        if (!watched.has(entry.provider)) return false;
        if (entry.status !== null && excludedStatuses.has(entry.status)) return false;
        if (entry.release_date === null || entry.release_date < since) return false;
        return !isRemovedInReadings(entry, readingsByProvider.get(entry.provider));
      })
      .sort(
        (a, b) =>
          (b.entry.release_date ?? "").localeCompare(a.entry.release_date ?? "") ||
          a.entry.provider.localeCompare(b.entry.provider) ||
          a.entry.model.localeCompare(b.entry.model),
      );

    const recentRows = recentRecords.map((record) => {
      const ref = `${record.entry.provider}/${record.entry.model}`;
      seenRefs.add(ref);
      return buildEntryRow(
        record,
        id,
        routeLabelOf(record.entry.provider),
        record.entry.provider,
        routeLabelOf(record.entry.provider),
        true,
        meta,
        scope.pending_notes,
        overrideNoticeByRef,
        devinCheck,
      );
    });

    groups.push({
      id,
      title,
      description: `Auto-detected entries released on or after ${since} across ${providers.join(", ")} not already listed above.`,
      route_notes: [],
      rows: recentRows,
      summary: summarizeGroup(id, title, recentRows),
    });
  }

  // Aggregate summary counts across all groups.
  const allRows = groups.flatMap((g) => g.rows);
  const cellsByStatus = emptyStatusCounts();
  const rowsByStatus = emptyStatusCounts();
  const byQuantity: Record<ProofQuantity, StatusCounts> = {
    price: emptyStatusCounts(),
    input_window: emptyStatusCounts(),
    max_output: emptyStatusCounts(),
    cache_short: emptyStatusCounts(),
    cache_long: emptyStatusCounts(),
  };

  let presentRows = 0;
  let greenRows = 0;
  let greenOrExplainedRows = 0;
  let rowsWithDisagreementWarning = 0;
  let rowsWithClientDrift = 0;
  let disagreementWarnings = 0;
  let clientDriftCells = 0;

  for (const row of allRows) {
    if (row.present) presentRows += 1;
    if (row.green) greenRows += 1;
    if (row.green_or_explained) greenOrExplainedRows += 1;
    if (row.has_disagreement_warning) rowsWithDisagreementWarning += 1;
    if (row.has_client_drift) rowsWithClientDrift += 1;
    rowsByStatus[row.status] += 1;
    for (const q of PROOF_QUANTITIES) {
      const cell = row.cells[q];
      cellsByStatus[cell.status] += 1;
      byQuantity[q][cell.status] += 1;
      if (cell.agreement === "differ") disagreementWarnings += 1;
      if (cell.client_drift) clientDriftCells += 1;
    }
  }

  const docsPageCounts = { total: 0, confirmed: 0, unchecked: 0, unreadable: 0, differs: 0 };
  for (const set of meta.provider_docs) {
    for (const page of set.pages) {
      docsPageCounts.total += 1;
      docsPageCounts[page.status] += 1;
    }
  }

  const clientConsistency: ClientConsistencyMetadata = {
    status: "not_run_at_build",
    command: "npm run check:clients",
    offline_command: "npm run check:clients -- --published data/published/v2 --header-only",
    clients: ["provimux", "pi-provimux", "pi-cache-keeper"],
    examples_sha256: dataset.examples?.sha256 ?? null,
    examples_case_count: dataset.examples?.case_count ?? null,
    note: "Client consistency checks compare /api/v2/* readings against external client checkouts on demand via `npm run check:clients` and do not spawn external binaries during `npm run build`.",
  };

  return {
    schema_version: 1,
    dataset_version: meta.dataset_version,
    generated_at: meta.generated_at,
    contract_version: meta.contract_version,
    recent_since: scope.recent_releases?.since ?? null,
    groups,
    postponed: scope.postponed.map((item) => ({ ...item, providers: [...item.providers] })),
    provider_docs: meta.provider_docs.map((set) => ({
      id: set.id,
      name: set.name,
      providers: [...set.providers],
      pages: set.pages.map((p) => ({ ...p })),
    })),
    devin_check: summarizeDevinCheck(devinCheck, meta),
    client_consistency: clientConsistency,
    missing_scope_refs: missingScopeRefs,
    summary: {
      total_rows: allRows.length,
      present_rows: presentRows,
      missing_scope_rows: missingScopeRefs.length,
      green_rows: greenRows,
      green_or_explained_rows: greenOrExplainedRows,
      rows_with_disagreement_warning: rowsWithDisagreementWarning,
      rows_with_client_drift: rowsWithClientDrift,
      total_cells: allRows.length * PROOF_QUANTITIES.length,
      cells_by_status: cellsByStatus,
      by_quantity: byQuantity,
      rows_by_status: rowsByStatus,
      by_group: groups.map((g) => g.summary),
      disagreement_warnings: disagreementWarnings,
      client_drift_cells: clientDriftCells,
      provider_docs_pages: docsPageCounts,
    },
  };
}

export { renderProofReportMarkdown } from "./proof-report-markdown.ts";
