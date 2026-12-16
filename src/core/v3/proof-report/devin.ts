import { devinDaysBetween, DevinPageCheckSnapshot, normalizeDevinRate, type DevinLongContextFingerprint, type DevinPriceFingerprint } from "../../devin-check.ts";
import { DEVIN_PAGE_URL } from "../../devin-page.ts";
import type { InternalEntryJSON } from "../internal-contract.ts";
import type { DevinCheckReportSummary, ProofMeta } from "./types.ts";
import { DEVIN_FUTURE_TOLERANCE_DAYS, normalizeDocsUrl } from "./sources.ts";

export function parseDevinCheckSnapshot(raw: DevinPageCheckSnapshot | null | undefined): DevinPageCheckSnapshot | null {
  if (!raw) return null;
  const parsed = DevinPageCheckSnapshot.safeParse(raw);
  if (!parsed.success) return null;
  if (normalizeDocsUrl(parsed.data.source_url, "origin_path_query") !== normalizeDocsUrl(DEVIN_PAGE_URL, "origin_path_query")) {
    return null;
  }
  return parsed.data;
}

export function devinCheckFreshness(snapshot: DevinPageCheckSnapshot, meta: ProofMeta): { fresh: boolean; stale: boolean; ahead: boolean } {
  const metaDay = meta.generated_at.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(metaDay)) return { fresh: false, stale: false, ahead: false };
  const ageDays = devinDaysBetween(snapshot.checked_at, metaDay);
  const stale = ageDays > meta.stale_after_days;
  const ahead = ageDays < -DEVIN_FUTURE_TOLERANCE_DAYS;
  return { fresh: !stale && !ahead, stale, ahead };
}

export function summarizeDevinCheck(snapshot: DevinPageCheckSnapshot | null, meta: ProofMeta): DevinCheckReportSummary | null {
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
 * Extract the canonical Devin price fingerprint from a built entry's pricing block.
 * Returns `null` (failing closed to `explained`) for any rate shape outside what `checkDevin` compares.
 */
export function devinPriceFingerprint(pricing: InternalEntryJSON["pricing"]): DevinPriceFingerprint | null {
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
