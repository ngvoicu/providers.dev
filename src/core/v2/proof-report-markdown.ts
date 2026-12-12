// Deterministic GFM markdown renderer for the reliability proof report (RP-06).
// Pure build-time / static helper suitable for `/docs/proof/index.md`.
// Contains zero plan allowance or limit-throttling language.
import { exact } from "../format.ts";
import { lifetimeWords } from "../safe-view.ts";
import { CELL_STATUSES, type CacheCell, type CellStatus, type DocumentedEvidence, type LimitCell, type PriceCell, type ProofGroupReport, type ProofReport, type ProofRow, type ProviderDocsPageMatch } from "./proof-report/types.ts";
import { PROOF_QUANTITIES, type ProofQuantity } from "./proof-scope.ts";

export const STATUS_LABEL: Readonly<Record<CellStatus, string>> = {
  proved: "Proved",
  explained: "Explained",
  documented: "Documented",
  documented_unchecked: "Documented, unchecked",
  secondary: "Secondary",
  disagrees: "Disagrees",
  missing: "Missing",
  not_applicable: "Not applicable",
};

const QUANTITY_HEADING: Readonly<Record<ProofQuantity, string>> = {
  price: "Price",
  input_window: "Context window",
  max_output: "Max output",
  cache_short: "Cache, short",
  cache_long: "Cache, long",
};

const STATUS_LEGEND: ReadonlyArray<{ status: CellStatus; meaning: string }> = [
  {
    status: "proved",
    meaning:
      "Price or limit: `provider-docs` page `confirmed` in `/api/v2/meta` within `stale_after_days` (or a `providers.dev` price backed by a fresh confirmed check, with no primary conflict). Cache lifetimes: `evaluations.cache_proofs` has `met: true` across all required clients.",
  },
  {
    status: "explained",
    meaning:
      "Not yet proved, with an explicit verifiable reason: pending measurement on an unmeasured cell, partial/older cache run citing exact unmet proof reasons, probe-measured limit (measured limits carry no proof; see methodology), explicit `unknown_reason`, `In plan` subscription without an API twin, withheld value, long cache option with none documented, or hand-cited `providers.dev` value not yet confirmed by an automated `provider_docs` check.",
  },
  {
    status: "documented",
    meaning:
      "Unmeasured cache lifetime documented by a confirmed `provider-docs` page within `stale_after_days` (with no pending note) or dated `providers.dev` citation.",
  },
  {
    status: "documented_unchecked",
    meaning:
      "Value from `provider-docs` whose page check status in `/api/v2/meta` is `unchecked`, `unreadable`, absent from `meta.provider_docs`, or confirmed older than `stale_after_days`; link and `read` date are still shown.",
  },
  {
    status: "secondary",
    meaning: "Value comes only from a second-hand catalog (`models.dev`, `pi.dev`, or unverified listing).",
  },
  {
    status: "disagrees",
    meaning:
      "Primary sources contradict each other (`source_conflicts`), or a `provider-docs` page check reports `differs`. Proven cache runs that contradict vendor documentation stay `proved` with an inline warning.",
  },
  {
    status: "missing",
    meaning: "No source states a value and no explanation or pending note applies (or a pinned scope entry is absent).",
  },
  {
    status: "not_applicable",
    meaning: "Quantity does not apply to the entry or route (for example, long cache retention is unsupported, or text limits on image/realtime models).",
  },
];

/** Escape plain text so it cannot break GFM table cells or inject raw line breaks/HTML. */
export function escapeMdCell(value: string): string {
  return value
    .replace(/\r?\n+/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\s+/g, " ")
    .trim();
}

/** Escape inline markdown link label text inside `[label](url)`. */
function escapeMdLabel(value: string): string {
  return escapeMdCell(value).replace(/\[/g, "\\[").replace(/\]/g, "\\]");
}

function isSafeHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url.trim());
}

/** Percent-encode characters that can break inline `[label](url)` markdown links. */
function escapeMdUrl(url: string): string {
  return url
    .trim()
    .replace(/ /g, "%20")
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29")
    .replace(/</g, "%3C")
    .replace(/>/g, "%3E")
    .replace(/\|/g, "%7C");
}

function mdLink(label: string, url: string): string {
  if (!isSafeHttpUrl(url)) {
    const trimmedLabel = label.trim();
    const trimmedUrl = url.trim();
    return trimmedLabel === "" || trimmedLabel === trimmedUrl
      ? mdCode(url)
      : `${escapeMdCell(label)} (${mdCode(url)})`;
  }
  return `[${escapeMdLabel(label)}](${escapeMdUrl(url)})`;
}

function mdCode(value: string): string {
  const safe = escapeMdCell(value);
  if (!safe.includes("`")) return `\`${safe}\``;
  const maxRun = Math.max(...(safe.match(/`+/g) ?? [""]).map((run) => run.length));
  const fence = "`".repeat(maxRun + 1);
  const pad = safe.startsWith("`") || safe.endsWith("`") ? " " : "";
  return `${fence}${pad}${safe}${pad}${fence}`;
}

function yamlQuote(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ")}"`;
}

function formatDocsDates(page: ProviderDocsPageMatch): string {
  if (page.page_status === "confirmed" && page.confirmed !== null) {
    return page.confirmed === page.read
      ? `confirmed ${page.confirmed}`
      : `confirmed ${page.confirmed}, read ${page.read}`;
  }
  return `${page.page_status}, read ${page.read}${page.confirmed ? `, last confirmed ${page.confirmed}` : ""}`;
}

function formatDocEvidenceSnippet(doc: DocumentedEvidence, unit: "tokens" | "seconds"): string {
  const val = unit === "seconds" ? `${lifetimeWords(doc.value, doc.source)} (${exact(doc.value)} s)` : `${exact(doc.value)} tokens`;
  if (doc.source === "provider-docs" && doc.evidence_url !== null) {
    const link = mdLink(doc.source_label, doc.evidence_url);
    const dates = doc.provider_docs_page ? formatDocsDates(doc.provider_docs_page) : (doc.date ? `read ${doc.date}` : "date unknown");
    return `doc ${escapeMdCell(val)} via ${link} (${escapeMdCell(dates)})`;
  }
  if (doc.evidence_url !== null) {
    return `doc ${escapeMdCell(val)} via ${mdLink(doc.source_label, doc.evidence_url)}${doc.date ? ` (${escapeMdCell(doc.date)})` : ""}`;
  }
  return `doc ${escapeMdCell(val)} via ${escapeMdCell(doc.source_label)}${doc.date ? ` (${escapeMdCell(doc.date)})` : ""}`;
}

function formatPriceCellMd(cell: PriceCell): string {
  const head = `**${STATUS_LABEL[cell.status]}** · ${escapeMdCell(cell.display_value)}`;
  const parts: string[] = [head];
  if (cell.price_from !== null) parts.push(`ref ${mdCode(cell.price_from)}`);
  if (cell.provider_docs_page !== null && cell.evidence_url !== null) {
    parts.push(`${mdLink(cell.provider_docs_page.set_name, cell.evidence_url)} (${escapeMdCell(formatDocsDates(cell.provider_docs_page))})`);
  } else if (cell.evidence_url !== null) {
    const label = cell.source_label ?? "source";
    parts.push(`${mdLink(label, cell.evidence_url)}${cell.date ? ` (${escapeMdCell(cell.date)})` : ""}`);
  } else if (cell.source_label !== null) {
    parts.push(`${escapeMdCell(cell.source_label)}${cell.date ? ` (${escapeMdCell(cell.date)})` : ""}`);
  }
  if ((cell.status === "explained" && cell.pending_note === null) || (cell.status === "missing" && cell.source_label === null && cell.evidence_url === null)) {
    parts.push(escapeMdCell(cell.summary));
  }
  if (cell.disagreement_note !== null) parts.push(`⚠ ${escapeMdCell(cell.disagreement_note)}`);
  if (cell.pending_note !== null) parts.push(escapeMdCell(cell.pending_note.note));
  if (cell.client_drift) parts.push("pi.dev drift");
  return parts.join("<br>");
}

function formatLimitCellMd(cell: LimitCell): string {
  const scopeText =
    cell.scope === "window"
      ? " (window)"
      : cell.scope === "accepted_input"
        ? " (accepted input)"
        : cell.scope === "input_cap"
          ? " (input cap)"
          : "";
  const head = `**${STATUS_LABEL[cell.status]}** · ${escapeMdCell(cell.display_value + scopeText)}`;
  const parts: string[] = [head];
  if (cell.context_window_tokens !== null) {
    const label = cell.tokens !== null && cell.context_window_tokens < cell.tokens ? "listed context" : "shared window";
    parts.push(`${label} ${escapeMdCell(exact(cell.context_window_tokens))}`);
  }
  if (cell.provider_docs_page !== null && cell.evidence_url !== null) {
    parts.push(`${mdLink(cell.provider_docs_page.set_name, cell.evidence_url)} (${escapeMdCell(formatDocsDates(cell.provider_docs_page))})`);
  } else if (cell.evidence_url !== null) {
    const label = cell.source === "measured" ? "measured result" : (cell.source_label ?? "source");
    const refText = cell.refused_tokens !== null ? `, refused ${exact(cell.refused_tokens)}` : "";
    parts.push(`${mdLink(label, cell.evidence_url)}${cell.date ? ` (${escapeMdCell(cell.date + refText)})` : ""}`);
  } else if (cell.source_label !== null) {
    parts.push(`${escapeMdCell(cell.source_label)}${cell.date ? ` (${escapeMdCell(cell.date)})` : ""}`);
  } else if (cell.unknown_reason !== null) {
    parts.push(escapeMdCell(cell.unknown_reason));
  } else if (cell.status === "missing" || cell.status === "explained") {
    parts.push(escapeMdCell(cell.summary));
  }
  if (cell.status === "explained" && cell.pending_note === null && (cell.evidence_url !== null || cell.source_label !== null)) {
    parts.push(escapeMdCell(cell.summary));
  }
  if (cell.documented_evidence?.source === "provider-docs") {
    parts.push(formatDocEvidenceSnippet(cell.documented_evidence, "tokens"));
  }
  if (cell.disagreement_note !== null) parts.push(`⚠ ${escapeMdCell(cell.disagreement_note)}`);
  if (cell.pending_note !== null) parts.push(escapeMdCell(cell.pending_note.note));
  if (cell.client_drift) parts.push("pi.dev drift");
  return parts.join("<br>");
}

function formatCacheCellMd(cell: CacheCell): string {
  const head = `**${STATUS_LABEL[cell.status]}** · ${escapeMdCell(cell.display_value)}`;
  const parts: string[] = [head];

  if (cell.status === "not_applicable") {
    parts.push(escapeMdCell(cell.summary));
    return parts.join("<br>");
  }

  if (cell.proof !== null && cell.proof.met) {
    const arms = cell.proof.clients_present.map((c) => c.label).join(", ");
    const tok = cell.proof.prompt_tokens.length > 0 ? ` · ${cell.proof.prompt_tokens.map(exact).join("/")} tok` : "";
    const date = cell.date ? ` · ${cell.date}` : "";
    const metaText = escapeMdCell(`${arms}${tok}${date}`);
    if (cell.evidence_url !== null) {
      parts.push(`${mdLink("result", cell.evidence_url)} · ${metaText}`);
    } else {
      parts.push(metaText);
    }
    if (cell.disagreement_note !== null) parts.push(`⚠ ${escapeMdCell(cell.disagreement_note)}`);
    if (cell.client_drift) parts.push("pi.dev drift");
    return parts.join("<br>");
  }

  if (cell.documented_evidence !== null && cell.source !== "provider-docs") {
    if (cell.documented_evidence.source === "provider-docs" || cell.documented_evidence.source === "providers.dev") {
      parts.push(formatDocEvidenceSnippet(cell.documented_evidence, "seconds"));
    }
  }

  if (cell.provider_docs_page !== null && cell.evidence_url !== null) {
    parts.push(`${mdLink(cell.provider_docs_page.set_name, cell.evidence_url)} (${escapeMdCell(formatDocsDates(cell.provider_docs_page))})`);
  } else if (cell.evidence_url !== null) {
    const label = cell.source === "measured" ? "measured result" : (cell.source_label ?? "source");
    parts.push(`${mdLink(label, cell.evidence_url)}${cell.date ? ` (${escapeMdCell(cell.date)})` : ""}`);
  } else if (cell.source_label !== null) {
    parts.push(`${escapeMdCell(cell.source_label)}${cell.date ? ` (${escapeMdCell(cell.date)})` : ""}`);
  }

  if (cell.proof !== null && !cell.proof.met && cell.proof.unmet_reasons.length > 0) {
    parts.push(`Unmet: ${escapeMdCell(cell.proof.unmet_reasons.join("; "))}`);
  } else if (cell.status === "explained" && cell.pending_note === null && (cell.lifetime_s === null || (cell.source_label === null && cell.evidence_url === null))) {
    parts.push(escapeMdCell(cell.summary));
  }
  if (cell.disagreement_note !== null) parts.push(`⚠ ${escapeMdCell(cell.disagreement_note)}`);
  if (cell.pending_note !== null) parts.push(escapeMdCell(cell.pending_note.note));
  if (cell.client_drift) parts.push("pi.dev drift");
  return parts.join("<br>");
}

function formatModelLabelMd(row: ProofRow): string {
  const parts = [`**${escapeMdCell(row.name)}**`, mdCode(row.ref)];
  const tags: string[] = [];
  if (row.release_date !== null) tags.push(row.release_date);
  if (row.type !== null && row.type !== "chat") tags.push(row.type);
  if (row.auto_detected_recent) tags.push("recent");
  if (row.intentionally_unlisted) tags.push("unlisted");
  if (!row.present && !row.intentionally_unlisted) tags.push("missing from dataset");
  if (tags.length > 0) parts.push(escapeMdCell(tags.join(" · ")));
  if (row.override_notice !== null) parts.push(`_${escapeMdCell(row.override_notice)}_`);
  return parts.join("<br>");
}

function renderRowTable(rows: readonly ProofRow[]): string[] {
  const lines = [
    `| Model | Route | Row | ${PROOF_QUANTITIES.map((q) => QUANTITY_HEADING[q]).join(" | ")} |`,
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const row of rows) {
    const rowStatus = `**${STATUS_LABEL[row.status]}**${row.has_disagreement_warning && row.status !== "disagrees" ? " ⚠" : ""}`;
    lines.push(
      `| ${formatModelLabelMd(row)} | ${escapeMdCell(row.route_label)} | ${rowStatus} | ${formatPriceCellMd(row.cells.price)} | ${formatLimitCellMd(row.cells.input_window)} | ${formatLimitCellMd(row.cells.max_output)} | ${formatCacheCellMd(row.cells.cache_short)} | ${formatCacheCellMd(row.cells.cache_long)} |`,
    );
  }
  return lines;
}

function renderGroupSection(group: ProofGroupReport): string[] {
  const lines: string[] = [`## ${escapeMdCell(group.title)}`];
  if (group.description !== null) {
    lines.push("", escapeMdCell(group.description));
  }
  lines.push(
    "",
    `Rows: **${exact(group.summary.rows)}** (${exact(group.summary.green_rows)} proved in every cell, ${exact(group.summary.green_or_explained_rows)} proved or explained in every cell).`,
  );

  for (const note of group.route_notes) {
    lines.push(`- **${escapeMdCell(note.route_label)}** (${mdCode(note.route)}, ${escapeMdCell(note.status)}): ${escapeMdCell(note.note)}`);
  }

  if (group.rows.length === 0) {
    lines.push("", "_No entries in this group._");
    return lines;
  }

  // Group into contiguous subgroup sections when rows carry distinct subgroup labels.
  const distinctSubgroups = new Set(group.rows.map((r) => r.subgroup_label ?? ""));
  const useSubheadings = distinctSubgroups.size > 1 && [...distinctSubgroups].every((label) => label !== "");

  if (!useSubheadings) {
    lines.push("", ...renderRowTable(group.rows));
    return lines;
  }

  const buckets: Array<{ label: string; rows: ProofRow[] }> = [];
  for (const row of group.rows) {
    const label = row.subgroup_label!;
    const last = buckets.at(-1);
    if (last && last.label === label) last.rows.push(row);
    else buckets.push({ label, rows: [row] });
  }
  for (const bucket of buckets) {
    lines.push("", `### ${escapeMdCell(bucket.label)} (${exact(bucket.rows.length)})`, "", ...renderRowTable(bucket.rows));
  }
  return lines;
}

/**
 * Render a `ProofReport` as deterministic GFM markdown suitable for `/docs/proof/index.md`.
 * Every value, evidence link, date, and count is taken verbatim from `report`.
 */
export function renderProofReportMarkdown(report: ProofReport): string {
  const { summary } = report;
  const lines: string[] = [
    "---",
    `title: ${yamlQuote("How we know")}`,
    `description: ${yamlQuote("Dataset-derived verification matrix (model x route x quantity) with linked primary evidence, live provider-docs confirmation status, and cache proof status.")}`,
    `canonical: ${yamlQuote("https://providers.dev/docs/proof/")}`,
    `contract_version: ${report.contract_version}`,
    `dataset_version: ${yamlQuote(report.dataset_version)}`,
    "---",
    "",
    "# How we know",
    "",
    "One matrix across every in-scope model, route, and quantity (`price`, `input_window`, `max_output`, `cache_short`, `cache_long`). Every cell links directly to the published v2 dataset's evidence and live `provider_docs` check status.",
    "",
    "## Snapshot",
    "",
    `- **Dataset version:** ${mdCode(report.dataset_version)}`,
    `- **Contract version:** v${report.contract_version}`,
    `- **Rows in scope:** ${exact(summary.total_rows)} (${exact(summary.present_rows)} present, ${exact(summary.missing_scope_rows)} missing pinned scope refs)`,
    `- **Rows proved in every cell:** ${exact(summary.green_rows)} / ${exact(summary.total_rows)}`,
    `- **Rows proved or explained in every cell:** ${exact(summary.green_or_explained_rows)} / ${exact(summary.total_rows)}`,
    `- **Total cells:** ${exact(summary.total_cells)} (${exact(summary.cells_by_status.proved)} proved, ${exact(summary.cells_by_status.explained)} explained, ${exact(summary.cells_by_status.not_applicable)} not applicable)`,
    `- **Disagreement warnings:** ${exact(summary.disagreement_warnings)} cells across ${exact(summary.rows_with_disagreement_warning)} rows`,
    `- **Client drift (\`pi.dev\`):** ${exact(summary.client_drift_cells)} cells across ${exact(summary.rows_with_client_drift)} rows`,
    `- **Provider docs pages:** ${exact(summary.provider_docs_pages.confirmed)}/${exact(summary.provider_docs_pages.total)} confirmed (${exact(summary.provider_docs_pages.unchecked)} unchecked, ${exact(summary.provider_docs_pages.unreadable)} unreadable, ${exact(summary.provider_docs_pages.differs)} differs)`,
    "",
    "## Counts by quantity",
    "",
    `| Quantity | ${CELL_STATUSES.map((s) => STATUS_LABEL[s]).join(" | ")} | Total |`,
    `| --- |${" --- |".repeat(CELL_STATUSES.length + 1)}`,
  ];

  for (const q of PROOF_QUANTITIES) {
    const counts = summary.by_quantity[q];
    const rowTotal = CELL_STATUSES.reduce((acc, s) => acc + counts[s], 0);
    lines.push(`| ${QUANTITY_HEADING[q]} | ${CELL_STATUSES.map((s) => exact(counts[s])).join(" | ")} | ${exact(rowTotal)} |`);
  }
  lines.push(
    `| **Total cells** | ${CELL_STATUSES.map((s) => `**${exact(summary.cells_by_status[s])}**`).join(" | ")} | **${exact(summary.total_cells)}** |`,
  );

  lines.push(
    "",
    "## Counts by group",
    "",
    `| Group | Rows | Green | Green / explained | ${CELL_STATUSES.map((s) => STATUS_LABEL[s]).join(" | ")} |`,
    `| --- | --- | --- | --- |${" --- |".repeat(CELL_STATUSES.length)}`,
  );
  for (const g of summary.by_group) {
    lines.push(
      `| ${escapeMdCell(g.title)} | ${exact(g.rows)} | ${exact(g.green_rows)} | ${exact(g.green_or_explained_rows)} | ${CELL_STATUSES.map((s) => exact(g.cells_by_status[s])).join(" | ")} |`,
    );
  }

  lines.push(
    "",
    "## Status legend",
    "",
    "| Status | Code | Meaning |",
    "| --- | --- | --- |",
  );
  for (const item of STATUS_LEGEND) {
    lines.push(`| **${STATUS_LABEL[item.status]}** | \`${item.status}\` | ${item.meaning} |`);
  }

  for (const group of report.groups) {
    lines.push("", ...renderGroupSection(group));
  }

  if (report.postponed.length > 0) {
    lines.push("", "## Postponed routes", "");
    for (const item of report.postponed) {
      const provs = item.providers.map((p) => mdCode(p)).join(", ");
      lines.push(`- **${escapeMdCell(item.title)}** (${provs}): ${escapeMdCell(item.note)}`);
    }
  }

  lines.push("", "## Provider documentation page checks", "");
  if (report.provider_docs.length === 0) {
    lines.push("_No `provider_docs` sets are registered in `/api/v2/meta`._");
  } else {
    lines.push(
      "| Set | Providers | Page | Read | Confirmed | Status |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const set of report.provider_docs) {
      const provs = set.providers.map((p) => mdCode(p)).join(", ");
      for (const page of set.pages) {
        lines.push(
          `| ${escapeMdCell(set.name)} (${mdCode(set.id)}) | ${provs} | ${mdLink(page.url, page.url)} | ${escapeMdCell(page.read)} | ${escapeMdCell(page.confirmed ?? "—")} | ${mdCode(page.status)} |`,
        );
      }
    }
  }
  if (report.devin_check !== null) {
    const d = report.devin_check;
    const statusText =
      d.status === "confirmed" && d.fresh
        ? `confirmed ${escapeMdCell(d.checked_at)} (${exact(d.matched)} of ${exact(d.checked)} matched)`
        : d.status === "differs" && d.fresh
          ? `differs on ${escapeMdCell(d.checked_at)} (${exact(d.matched)} of ${exact(d.checked)} matched)`
          : d.stale
            ? `stale check from ${escapeMdCell(d.checked_at)}`
            : !d.fresh
              ? `check dated ${escapeMdCell(d.checked_at)} is ahead of this dataset`
              : `unreadable on ${escapeMdCell(d.checked_at)}`;
    lines.push("", `- **Devin price check:** ${mdLink(d.source_url, d.source_url)} — ${statusText}.`);
  }

  const cc = report.client_consistency;
  lines.push(
    "",
    "## Client consistency check",
    "",
    `- **Status at build:** \`${cc.status}\``,
    `- **Command:** ${mdCode(cc.command)}`,
    `- **Offline header check:** ${mdCode(cc.offline_command)}`,
    `- **Clients:** ${cc.clients.map((c) => mdCode(c)).join(", ")}`,
  );
  if (cc.examples_case_count !== null) {
    lines.push(`- **Worked examples:** ${exact(cc.examples_case_count)} cases${cc.examples_sha256 ? ` (SHA-256 ${mdCode(cc.examples_sha256)})` : ""}`);
  }
  lines.push(`- **Note:** ${cc.note}`, "");

  return lines.join("\n");
}
