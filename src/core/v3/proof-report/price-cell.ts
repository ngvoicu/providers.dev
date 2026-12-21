import type { DevinPageCheckSnapshot } from "../../devin-check.ts";
import { sameDevinPriceFingerprint } from "../../devin-check.ts";
import { DEVIN_PAGE_URL } from "../../devin-page.ts";
import { usdUnrounded } from "../../format.ts";
import { price, select } from "../rules.ts";
import type { PendingNoteConfig } from "../proof-scope.ts";
import type { CellSource, CellStatus, ExpandedEntry, PriceCell, ProofMeta } from "./types.ts";
import {
  agreementFor,
  docsDateText,
  formatPriceStatementBrief,
  isDevinPageCitation,
  isFreshConfirmedDocsPage,
  isStaleForMeta,
  labelForSource,
  matchPendingNote,
  matchProviderDocsPage,
  priceStatementsOf,
  REFERENCE_UNKNOWN_WORDS,
  splitRef,
  standardPriceFacts,
} from "./sources.ts";
import { devinCheckFreshness, devinPriceFingerprint } from "./devin.ts";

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

export function buildPriceCell(
  record: ExpandedEntry,
  meta: ProofMeta,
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
  const nonPi = statements.filter((item) => item.source !== "pi.dev" && item.source !== "litellm");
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
          const currentFp = devinPriceFingerprint(entry.pricing);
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
  } else if (source === "models.dev" || source === "pi.dev" || source === "listing" || source === "litellm") {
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
