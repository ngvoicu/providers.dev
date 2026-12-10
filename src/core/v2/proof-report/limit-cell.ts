import { exact } from "../../format.ts";
import type { SourceValue } from "../../safe.ts";
import type { PendingNoteConfig, ProofQuantity } from "../proof-scope.ts";
import type { V2MetaJSON, ProviderDocsSetSnapshot, ExpandedV2Entry, CellStatus, CellSource, LimitScope, DocumentedEvidence, LimitCell } from "./types.ts";
import { NON_TEXT_TYPES, friendlyClient, isStaleForMeta, isFreshConfirmedDocsPage, matchProviderDocsPage, labelForSource, matchPendingNote, numericStatementsOf, agreementFor, formatNumericStatementBrief, docsDateText, scopeForLimit } from "./sources.ts";

function scopeLabel(scope: LimitScope | null): string {
  if (scope === "window") return "window";
  if (scope === "accepted_input") return "accepted input";
  if (scope === "input_cap") return "input cap";
  return "";
}

export function buildDocumentedEvidence(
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

export function buildLimitCell(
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
