import type { DevinPageCheckSnapshot } from "../../devin-check.ts";
import type { Listing } from "../../listings.ts";
import type { InternalEntryJSON, InternalProviderReadingsJSON } from "../internal-contract.ts";
import { PROOF_QUANTITIES, type ActiveProviderSelector, type PendingNoteConfig } from "../proof-scope.ts";
import type { CellStatus, ExpandedEntry, GroupSummaryCounts, ProofMeta, ProofRow } from "./types.ts";
import { emptyStatusCounts, ROW_STATUS_ORDER, splitRef } from "./sources.ts";
import { buildPriceCell } from "./price-cell.ts";
import { buildLimitCell } from "./limit-cell.ts";
import { buildCacheCell } from "./cache-cell.ts";

function rollUpRowStatus(cells: ProofRow["cells"]): CellStatus {
  const statuses = PROOF_QUANTITIES.map((q) => cells[q].status);
  for (const candidate of ROW_STATUS_ORDER) {
    if (statuses.includes(candidate)) return candidate;
  }
  return "proved";
}

export function makeUnlistedRow(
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
  const summary = unlistedReason ?? "Entry not found in built dataset.";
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

function devinSubgroup(entry: InternalEntryJSON): { rank: number; key: string; label: string } {
  const lab = entry.canonical_id?.split("/")[0] ?? null;
  if (entry.model.startsWith("swe-")) return { rank: 0, key: "swe", label: "Devin SWE" };
  if (lab === "anthropic" || entry.model.startsWith("claude-")) return { rank: 1, key: "anthropic", label: "Claude on Devin" };
  if (lab === "openai" || entry.model.startsWith("gpt-")) return { rank: 2, key: "openai", label: "OpenAI on Devin" };
  if (lab === "google" || entry.model.startsWith("gemini-")) return { rank: 3, key: "google", label: "Google on Devin" };
  if (lab === "meta" || entry.model.startsWith("muse-")) return { rank: 4, key: "meta", label: "Meta on Devin" };
  return { rank: 5, key: "other", label: "Other labs on Devin" };
}

export function isRemovedInListing(
  entry: InternalEntryJSON,
  listing: Listing | undefined,
  reading: InternalProviderReadingsJSON | undefined,
): boolean {
  if (listing?.models) {
    const offers = listing.models.filter((item) =>
      (item.entry?.provider === entry.provider && item.entry.model === entry.model) || item.id === entry.model,
    );
    if (offers.length > 0) return offers.every((offer) => offer.removed_on !== null);
  }
  if (!reading) return false;
  const row = reading.readings.find((item) => item.entry && item.model === entry.model);
  if (!row || row.offers.length === 0) return false;
  return row.offers.every((offer) => offer.removed_on !== null);
}

export function selectActiveProviderEntries(
  selector: ActiveProviderSelector,
  allEntries: readonly ExpandedEntry[],
  listingsByProvider: ReadonlyMap<string, Listing>,
  readingsByProvider: ReadonlyMap<string, InternalProviderReadingsJSON>,
): Array<{ record: ExpandedEntry; subgroup: string | null; subgroupLabel: string | null }> {
  const excluded = new Set(selector.exclude_statuses);
  const listing = listingsByProvider.get(selector.provider);
  const reading = readingsByProvider.get(selector.provider);
  const matching = allEntries.filter(({ entry }) => {
    if (entry.provider !== selector.provider) return false;
    if (entry.status !== null && excluded.has(entry.status)) return false;
    if (selector.exclude_removed_offers && isRemovedInListing(entry, listing, reading)) return false;
    return true;
  });

  if (selector.subgroup_by === "devin_family") {
    return matching
      .map((record) => ({ record, group: devinSubgroup(record.entry) }))
      .sort((a, b) => {
        if (a.group.rank !== b.group.rank) return a.group.rank - b.group.rank;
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

export function summarizeGroup(id: string, title: string, rows: readonly ProofRow[]): GroupSummaryCounts {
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

export function buildEntryRow(
  record: ExpandedEntry,
  groupId: string,
  routeLabel: string,
  subgroup: string | null,
  subgroupLabel: string | null,
  autoDetectedRecent: boolean,
  meta: ProofMeta,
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

export function providerDocsNotAppliedMap(meta: ProofMeta): Map<string, string> {
  const map = new Map<string, string>();
  for (const issue of meta.issues) {
    if (issue.code === "provider-docs-not-applied") {
      map.set(issue.target, `provider-docs not applied to ${issue.target}: hand override present`);
    }
  }
  return map;
}
