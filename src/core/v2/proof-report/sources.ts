import { DEVIN_PAGE_URL, DEVIN_PROVIDER } from "../../devin-page.ts";
import { exact, isStale, usdUnrounded, type Today } from "../../format.ts";
import type { PriceStatement, SourceValue } from "../../safe.ts";
import { lifetimeWords, SOURCE_NAME, span } from "../../safe-view.ts";
import type { EntryJSON } from "../contract.ts";
import type { PendingNoteConfig, ProofQuantity } from "../proof-scope.ts";
import type { V2MetaJSON, V2EvidenceJSON, ProviderDocsSetSnapshot, ProviderDocsPageSnapshot, CellStatus, CellSource, AgreementState, LimitScope, ProviderDocsPageMatch, PendingNoteMatch, PriceCell, StatusCounts } from "./types.ts";

/** Modalities where text context limits and text prompt caching do not apply unless explicitly stated. */
export const NON_TEXT_TYPES = new Set([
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
export const ROW_STATUS_ORDER: readonly CellStatus[] = [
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

export const REFERENCE_UNKNOWN_WORDS: Readonly<Record<NonNullable<PriceCell["reference_unknown_reason"]>, string>> = {
  no_api_model: "Included in plan; no separate API model exists.",
  not_listed: "Included in plan; API model is not listed in the catalog.",
  unpriced: "Included in plan; referenced API entry is unpriced.",
  not_established: "Included in plan; API reference is not established.",
};

export const emptyStatusCounts = (): StatusCounts => ({
  proved: 0,
  explained: 0,
  documented: 0,
  documented_unchecked: 0,
  secondary: 0,
  disagrees: 0,
  missing: 0,
  not_applicable: 0,
});

export const friendlyClient = (client: string, label: string): string => PROOF_CLIENT_LABELS[client] ?? label;

export const andList = (items: readonly string[]): string =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

export const splitRef = (ref: string): { provider: string; model: string } => {
  const slash = ref.indexOf("/");
  return { provider: ref.slice(0, slash), model: ref.slice(slash + 1) };
};

function metaAsOf(meta: V2MetaJSON): Today {
  return {
    date: new Date(`${meta.generated_at.slice(0, 10)}T00:00:00Z`),
    stale_after_days: meta.stale_after_days,
  };
}

export function isStaleForMeta(date: string | null | undefined, meta: V2MetaJSON): boolean {
  return isStale(date, metaAsOf(meta));
}

export const DEVIN_FUTURE_TOLERANCE_DAYS = 1;

export function isFreshConfirmedDocsPage(page: ProviderDocsPageMatch | null, meta: V2MetaJSON): boolean {
  return page !== null && page.page_status === "confirmed" && page.confirmed !== null && !isStaleForMeta(page.confirmed, meta);
}

export function isDevinPageCitation(entry: EntryJSON, basis: PriceCell["basis"], evidenceUrl: string | null): boolean {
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

export function labelForSource(source: CellSource | null, page: ProviderDocsPageMatch | null): string | null {
  if (source === null) return null;
  if (source === "listing") return "Model listing";
  if (source === "provider-docs" && page !== null) return page.set_name;
  return SOURCE_NAME[source];
}

export function matchPendingNote(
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

export function priceStatementsOf(evidence: V2EvidenceJSON): PriceStatement[] {
  return evidence.statements
    .filter((item) => item.quantity === "price" && isPriceStatement(item.statement))
    .map((item) => item.statement as PriceStatement);
}

export function numericStatementsOf(evidence: V2EvidenceJSON, quantity: Exclude<ProofQuantity, "price">): SourceValue[] {
  return evidence.statements
    .filter((item) => item.quantity === quantity && !isPriceStatement(item.statement))
    .map((item) => item.statement as SourceValue);
}

export function agreementFor(
  hasConflict: boolean,
  primaryStatements: readonly { source: string; withheld: boolean }[],
): AgreementState {
  if (hasConflict) return "differ";
  const nonPi = primaryStatements.filter((item) => item.source !== "pi.dev");
  if (nonPi.length === 0) return "none";
  if (nonPi.length === 1) return "single";
  return "agree";
}

export function formatPriceStatementBrief(stmt: PriceStatement): string {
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

export function formatNumericStatementBrief(quantity: Exclude<ProofQuantity, "price">, stmt: SourceValue): string {
  if (stmt.withheld) return `${stmt.source}: withheld${stmt.date ? ` (${stmt.date})` : ""}`;
  if (stmt.value === null) return `${stmt.source}: unknown`;
  if (quantity === "cache_short" || quantity === "cache_long") {
    const base = `${lifetimeWords(stmt.value, stmt.source)} (${exact(stmt.value)} s)`;
    const miss = stmt.below !== null ? `, not relied on from ${span(stmt.below)}` : "";
    return `${stmt.source}: ${base}${miss}${stmt.date ? ` (${stmt.date})` : ""}`;
  }
  const bound = stmt.at_least ? "≥ " : "";
  const scope = quantity === "input_window" && stmt.scope ? `, ${stmt.scope === "input" ? (stmt.source === "measured" ? "accepted input" : "input cap") : "window"}` : "";
  const refused = stmt.below !== null ? `, refused at ${exact(stmt.below)}` : "";
  return `${stmt.source}: ${bound}${exact(stmt.value)} tokens${scope}${refused}${stmt.date ? ` (${stmt.date})` : ""}`;
}

export function docsDateText(page: ProviderDocsPageMatch | null, fallbackDate: string | null): string {
  if (page === null) return fallbackDate ? `read ${fallbackDate}` : "date unknown";
  if (page.page_status === "confirmed" && page.confirmed !== null) {
    return page.confirmed === page.read
      ? `confirmed ${page.confirmed}`
      : `confirmed ${page.confirmed}, read ${page.read}`;
  }
  return `${page.page_status}, read ${page.read}${page.confirmed ? `, last confirmed ${page.confirmed}` : ""}`;
}

export function standardPriceFacts(entry: EntryJSON, generatedAt: string) {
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

export function scopeForLimit(quantity: "input_window" | "max_output", stmt: SourceValue | null, atLeast: boolean): LimitScope | null {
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
