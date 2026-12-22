import type { CacheEvaluation, LifetimeProof } from "../../cache.ts";
import { exact } from "../../format.ts";
import { bindingPool, compareCodePoints, pooledLifetime } from "../../pooled.ts";
import type { EntryAccess } from "../../safe.ts";
import { lifetimeWords } from "../../safe-view.ts";
import { runReasons } from "../../render/run-reasons.ts";
import type { PendingNoteConfig } from "../proof-scope.ts";
import type {
  CacheCell,
  CacheProofDetail,
  CacheProofSummaryItem,
  CellSource,
  CellStatus,
  ExpandedEntry,
  LongOptionState,
  ProofClientRef,
  ProofEvaluationsJSON,
  ProofMeta,
} from "./types.ts";
import {
  agreementFor,
  andList,
  docsDateText,
  formatNumericStatementBrief,
  friendlyClient,
  isFreshConfirmedDocsPage,
  labelForSource,
  matchPendingNote,
  matchProviderDocsPage,
  NON_TEXT_TYPES,
  numericStatementsOf,
} from "./sources.ts";
import { buildDocumentedEvidence } from "./limit-cell.ts";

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
  evaluations: ProofEvaluationsJSON,
): { detail: CacheProofDetail; allMet: boolean; latestRunUrl: string | null } | null {
  const primary = selectPrimaryProof(proofs, profileId, kind);
  if (!primary) return null;
  const runById = new Map(evaluations.cache.map((run) => [run.id, run]));
  const allMet = proofs.every((p) => p.met);

  const activeRunIds = primary.met ? primary.met_by : primary.evaluation_ids;
  const resolvedRuns = activeRunIds
    .map((id) => runById.get(id))
    .filter((run): run is ProofEvaluationsJSON["cache"][number] => run !== undefined);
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
        .filter((run): run is ProofEvaluationsJSON["cache"][number] => run !== undefined);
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

type CacheRunJSON = ProofEvaluationsJSON["cache"][number];
type CacheProfileJSON = ExpandedEntry["entry"]["cache"]["profiles"][string];

const checkKey = (row: { client: string; kind: string | null; date: string | null; seconds: number; checks: number; hits: number; first_miss_s: number | null; asked: { parameter: string; value: string } | null }): string =>
  JSON.stringify([row.client, row.kind, row.date, row.seconds, row.checks, row.hits, row.first_miss_s, row.asked?.parameter ?? null, row.asked?.value ?? null]);

const runCheckKey = (run: CacheRunJSON): string | null =>
  run.lifetime_s === null ? null : checkKey({
    client: run.client, kind: run.client_kind, date: run.date, seconds: run.lifetime_s,
    checks: run.results.reduce((sum, item) => sum + item.checks, 0), hits: run.results.reduce((sum, item) => sum + item.hits, 0),
    first_miss_s: run.first_miss_s, asked: run.parameter && run.value ? { parameter: run.parameter, value: run.value } : null,
  });

const newestFirst = (a: CacheRunJSON, b: CacheRunJSON): number => compareCodePoints(b.date, a.date) || compareCodePoints(b.id, a.id);

function newestPooledRun(
  profile: CacheProfileJSON | null,
  runs: readonly CacheRunJSON[],
  access: EntryAccess,
  documentedOfKind: number | null,
): CacheRunJSON | null {
  if (profile === null || profile.rely_on_s === null) return null;
  const counted = profile.checks.filter((row) => row.counts).map(checkKey).sort();
  if (counted.length === 0) return null;
  const rows = new Set(profile.checks.map(checkKey));
  const runById = new Map(runs.map((run) => [run.id, run]));
  const keyOf = (id: string): string | null => {
    const run = runById.get(id);
    return run === undefined ? null : runCheckKey(run);
  };
  const pools = pooledLifetime(runs as readonly CacheEvaluation[], access, documentedOfKind).pools.filter((pool) =>
    pool.evaluation_ids.every((id) => {
      const key = keyOf(id);
      return key !== null && rows.has(key);
    }),
  );
  const binding = bindingPool(pools);
  if (binding === null || binding.safe_s !== profile.rely_on_s) return null;
  const members = binding.evaluation_ids.map((id) => runById.get(id)!);
  const memberKeys = members.map(runCheckKey).sort();
  if (memberKeys.length !== counted.length || memberKeys.some((key, at) => key !== counted[at])) return null;
  return members.sort(newestFirst)[0] ?? null;
}

function newestBindingRun(profile: CacheProfileJSON | null, runs: readonly CacheRunJSON[]): CacheRunJSON | null {
  if (profile === null) return null;
  const counted = new Set(profile.checks.filter((row) => row.counts).map(checkKey));
  const other = new Set(profile.checks.filter((row) => !row.counts).map(checkKey));
  const members = runs.filter((run) => {
    const key = runCheckKey(run);
    return key !== null && counted.has(key) && !other.has(key);
  });
  return members.sort(newestFirst)[0] ?? null;
}

function formatCacheDisplay(lifetimeS: number | null, source: CellSource | null, controlOnly = false): string {
  if (lifetimeS === null) return "Unknown";
  return `${lifetimeWords(lifetimeS, source, controlOnly)} (${exact(lifetimeS)} s)`;
}

export function buildCacheCell(
  record: ExpandedEntry,
  quantity: "cache_short" | "cache_long",
  meta: ProofMeta,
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
  const bindingRun = source === "measured"
    ? (newestPooledRun(profile, runsForKind, entry.access ?? "unknown", profile?.documented.documented ?? documentedS) ?? newestBindingRun(profile, runsForKind))
    : null;
  const hasCountedChecks = profile?.checks.some((row) => row.counts) ?? false;
  const evidenceUrl: string | null = primaryStmt?.evidence_url ?? bindingRun?.source ?? (hasCountedChecks ? null : (proof?.evidence_urls[0] ?? null));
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
  const reason = lifetimeS === null && !hasMeasurement ? record.cache_reasons?.[quantity] : null;
  const pending = hasMeasurement || reason ? null : matchPendingNote(ref, entry.provider, quantity, pendingNotes);
  const docSuffix = (): string => {
    if (!documentedEvidence) return "";
    if (documentedEvidence.source === "provider-docs" && documentedEvidence.provider_docs_page !== null) {
      return `${documentedEvidence.provider_docs_page.set_name} states ${formatCacheDisplay(documentedEvidence.value, documentedEvidence.source)} (${docsDateText(documentedEvidence.provider_docs_page, documentedEvidence.date)})`;
    }
    return `${documentedEvidence.source_label} states ${formatCacheDisplay(documentedEvidence.value, documentedEvidence.source)}${documentedEvidence.date ? ` (${documentedEvidence.date})` : ""}`;
  };

  let status: CellStatus;
  let displayValue = formatCacheDisplay(lifetimeS, source, profile?.control_only === true);
  let summary: string;
  let finalSource = source;
  let finalDate = date;
  let finalUrl = evidenceUrl;
  let finalDocsPage = providerDocsPage;

  if (proof !== null && proof.met) {
    status = "proved";
    finalSource = "measured";
    if (measuredStmt !== null) {
      finalDate = measuredStmt.date;
      finalUrl = measuredStmt.evidence_url ?? (bindingRun !== null && bindingRun.date === measuredStmt.date ? bindingRun.source : null);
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
  } else if (longOptionState === "unsupported") {
    status = "not_applicable";
    displayValue = "Not applicable";
    summary = "Long cache retention is not supported on this route.";
  } else if (isNonText && !hasAnySignal) {
    status = "not_applicable";
    displayValue = "Not applicable";
    summary = kind === "short"
      ? `${entry.type} model; text prompt caching not applicable.`
      : `${entry.type} model; cache retention not applicable.`;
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
    status = "disagrees";
    const extra: string[] = [disagreementNote!];
    if (proof && proof.unmet_reasons.length > 0) extra.push(`Unmet proof: ${proof.unmet_reasons.join("; ")}.`);
    if (pending) extra.push(pending.note);
    summary = extra.join(" ");
  } else if (proof !== null && !proof.met) {
    status = "explained";
    const parts: string[] = [];
    const ds = docSuffix();
    if (ds) parts.push(`${ds}.`);
    parts.push(`Not proven: ${proof.unmet_reasons.join("; ")}.`);
    if (pending) parts.push(pending.note);
    summary = parts.join(" ");
  } else if (runsForKind.length > 0) {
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
  } else if (reason) {
    status = "explained";
    summary = reason.text;
    finalSource = "providers.dev";
    finalDate = reason.date;
    finalUrl = reason.evidence_url;
    finalDocsPage = null;
  } else if (longOptionState === "none_documented") {
    status = "explained";
    displayValue = "None documented";
    summary = "No long cache retention option is documented or measured on this route.";
  } else if (source === "models.dev" || source === "pi.dev" || source === "listing") {
    status = "secondary";
    const noticeSuffix = overrideNotice !== null ? ` (${overrideNotice})` : "";
    const baseSummary = `From ${sourceLabel ?? source}${date ? ` (${date})` : ""}, unmeasured second-hand catalog${noticeSuffix}.`;
    summary = pending !== null ? `${baseSummary} ${pending.note}` : baseSummary;
  } else if (pending !== null && entry.cache.support !== "no") {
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
