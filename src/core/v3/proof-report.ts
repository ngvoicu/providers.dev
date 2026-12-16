// Pure reliability proof report builder (RP-06 + PDS-03c).
// Build-time / static only: NEVER import this module from `worker/`.
// Every number, source, URL, date, agreement state, and cache-proof status is read directly
// from the in-memory build-time dataset (`meta` + expanded entries + listings/examples).
import type { Listing } from "../listings.ts";
import type { InternalProviderReadingsJSON } from "./internal-contract.ts";
import { DEFAULT_PROOF_SCOPE, DEFAULT_ROUTE_LABELS, PROOF_QUANTITIES, type ProofGroupConfig, type ProofQuantity, type ProofScope } from "./proof-scope.ts";
import type { ClientConsistencyMetadata, ExpandedEntry, ProofDataset, ProofGroupReport, ProofReport, ProofRow, StatusCounts } from "./proof-report/types.ts";
import { emptyStatusCounts, splitRef } from "./proof-report/sources.ts";
import { parseDevinCheckSnapshot, summarizeDevinCheck } from "./proof-report/devin.ts";
import { buildEntryRow, isRemovedInListing, makeUnlistedRow, providerDocsNotAppliedMap, selectActiveProviderEntries, summarizeGroup } from "./proof-report/rows.ts";

/**
 * Build the complete, deterministic reliability proof report from an in-memory build-time dataset.
 * Pure function: zero filesystem access, zero network calls, zero hardcoded values or pass labels.
 */
export function buildProofReport(dataset: ProofDataset, scope: ProofScope = DEFAULT_PROOF_SCOPE): ProofReport {
  const { meta } = dataset;
  const entryMap: ReadonlyMap<string, ExpandedEntry> =
    dataset.entries instanceof Map
      ? dataset.entries
      : new Map((dataset.entries as readonly ExpandedEntry[]).map((item) => [`${item.entry.provider}/${item.entry.model}`, item]));
  const allEntries = [...entryMap.values()];

  const listingsByProvider: ReadonlyMap<string, Listing> =
    dataset.listings === undefined
      ? new Map()
      : dataset.listings instanceof Map
        ? dataset.listings
        : new Map((dataset.listings as readonly Listing[]).map((item) => [item.provider, item]));

  const readingsByProvider: ReadonlyMap<string, InternalProviderReadingsJSON> =
    dataset.readings === undefined
      ? new Map()
      : dataset.readings instanceof Map
        ? dataset.readings
        : new Map((dataset.readings as readonly InternalProviderReadingsJSON[]).map((item) => [item.provider, item]));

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
      for (const { record, subgroup, subgroupLabel } of selectActiveProviderEntries(selector, allEntries, listingsByProvider, readingsByProvider)) {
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
        return !isRemovedInListing(entry, listingsByProvider.get(entry.provider), readingsByProvider.get(entry.provider));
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
    offline_command: "npm run check:clients -- --published data/published/v3 --header-only",
    clients: ["provimux", "pi-provimux", "pi-cache-keeper"],
    examples_sha256: dataset.examples?.sha256 ?? null,
    examples_case_count: dataset.examples?.case_count ?? null,
    note: "Client consistency checks compare /api/v3/* readings against external client checkouts on demand via `npm run check:clients` and do not spawn external binaries during `npm run build`.",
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

export {
  type AgreementState,
  type CacheCell,
  type CacheProofDetail,
  type CacheProofSummaryItem,
  type CacheReasons,
  type CellSource,
  type CellStatus,
  type ClientConsistencyMetadata,
  type DevinCheckReportSummary,
  type DocumentedEvidence,
  type ExpandedEntry,
  type GroupSummaryCounts,
  type LimitCell,
  type LimitScope,
  type LongOptionState,
  type PendingNoteMatch,
  type PriceCell,
  type ProofCell,
  type ProofCellBase,
  type ProofClientRef,
  type ProofDataset,
  type ProofEvaluationsJSON,
  type ProofEvidenceJSON,
  type ProofGroupReport,
  type ProofMeta,
  type ProofProviderHeaderJSON,
  type ProofReport,
  type ProofRow,
  type ProofSummary,
  type ProviderDocsPageMatch,
  type ProviderDocsPageSnapshot,
  type ProviderDocsPageStatus,
  type ProviderDocsSetSnapshot,
  type StatusCounts,
  CELL_STATUSES,
} from "./proof-report/types.ts";
export { matchProviderDocsPage, normalizeDocsUrl } from "./proof-report/sources.ts";
export { DEFAULT_PROOF_SCOPE, PROOF_QUANTITIES, ProofScopeSchema, scopeProviders } from "./proof-scope.ts";
export type { ProofQuantity, ProofScope } from "./proof-scope.ts";
export { renderProofReportMarkdown } from "./proof-report-markdown.ts";
