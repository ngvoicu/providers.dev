// npm run proof:report
// Pure offline CLI printer for the reliability proof report (RP-06 + PDS-03c).
// Reads the locally built v2 dataset (`data/published/v2` by default), prints a readable summary
// and grouped table snapshot to stdout, and optionally writes `--json <path>` and/or `--md <path>`.
// Sends zero network requests and never spawns external client binaries.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { exact } from "../src/core/format.ts";
import {
  buildProofReport,
  CELL_STATUSES,
  DEFAULT_PROOF_SCOPE,
  PROOF_QUANTITIES,
  renderProofReportMarkdown,
  type CellStatus,
  type ProofCell,
  type ProofReport,
} from "../src/core/v2/proof-report.ts";
import { STATUS_LABEL } from "../src/core/v2/proof-report-markdown.ts";
import { DATA } from "./lib/files.ts";
import { loadProofDataset } from "./lib/proof-dataset.ts";

const SHORT_CODE: Readonly<Record<CellStatus, string>> = {
  proved: "OK",
  explained: "EXPL",
  documented: "DOC",
  documented_unchecked: "UNCHK",
  secondary: "SEC",
  disagrees: "DIFF",
  missing: "MISS",
  not_applicable: "N/A",
};

const pad = (text: string, width: number, right = false): string =>
  text.length >= width ? text : right ? " ".repeat(width - text.length) + text : text + " ".repeat(width - text.length);

function printTable(headers: readonly string[], rows: readonly (readonly string[])[], rightCols: ReadonlySet<number> = new Set()): string {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const fmt = (cols: readonly string[]) => cols.map((c, i) => pad(c, widths[i]!, rightCols.has(i))).join("  ");
  const sep = widths.map((w) => "-".repeat(w)).join("  ");
  return [fmt(headers), sep, ...rows.map(fmt)].join("\n");
}

function compactCell(cell: ProofCell): string {
  const warn = cell.agreement === "differ" && cell.status !== "disagrees" ? "!" : "";
  const drift = cell.client_drift ? "*" : "";
  const tag = `${SHORT_CODE[cell.status]}${warn}${drift}`;
  if (cell.status === "not_applicable") {
    return "N/A";
  }
  if (cell.status === "explained" && cell.display_value === "None documented") {
    return "EXPL(none)";
  }
  const src =
    cell.source === "provider-docs"
      ? (cell.provider_docs_page?.set_id ?? "p-docs")
      : cell.source === "providers.dev"
        ? "p.dev"
        : cell.source === "models.dev"
          ? "m.dev"
          : cell.source === "measured"
            ? "meas"
            : (cell.source ?? "-");
  return `${tag}:${src}`;
}

function formatTerminalReport(report: ProofReport): string {
  const { summary } = report;
  const out: string[] = [
    `Reliability proof report (RP-06 + PDS-03c)`,
    `Dataset: ${report.dataset_version}  Generated: ${report.generated_at}  Contract: v${report.contract_version}`,
    `Rows: ${exact(summary.total_rows)} (${exact(summary.present_rows)} present, ${exact(summary.missing_scope_rows)} missing pinned refs)  Green: ${exact(summary.green_rows)}  Green/Explained: ${exact(summary.green_or_explained_rows)}`,
    `Cells: ${exact(summary.total_cells)}  Disagreement warnings: ${exact(summary.disagreement_warnings)} (${exact(summary.rows_with_disagreement_warning)} rows)  pi.dev drift: ${exact(summary.client_drift_cells)} (${exact(summary.rows_with_client_drift)} rows)`,
    `Provider docs pages: ${exact(summary.provider_docs_pages.confirmed)}/${exact(summary.provider_docs_pages.total)} confirmed (${exact(summary.provider_docs_pages.unchecked)} unchecked, ${exact(summary.provider_docs_pages.unreadable)} unreadable, ${exact(summary.provider_docs_pages.differs)} differs)`,
    ...(report.devin_check !== null
      ? [
          `Devin price check: ${report.devin_check.status} (${report.devin_check.checked_at}, ${exact(report.devin_check.matched)}/${exact(report.devin_check.checked)} matched${report.devin_check.stale ? ", stale" : !report.devin_check.fresh ? ", ahead" : ""})`,
        ]
      : []),
    "",
    "Counts by quantity:",
    printTable(
      ["Quantity", ...CELL_STATUSES.map((s) => STATUS_LABEL[s]), "Total"],
      [
        ...PROOF_QUANTITIES.map((q) => {
          const c = summary.by_quantity[q];
          const total = CELL_STATUSES.reduce((acc, s) => acc + c[s], 0);
          return [q, ...CELL_STATUSES.map((s) => String(c[s])), String(total)];
        }),
        ["TOTAL", ...CELL_STATUSES.map((s) => String(summary.cells_by_status[s])), String(summary.total_cells)],
      ],
      new Set(Array.from({ length: CELL_STATUSES.length + 1 }, (_, i) => i + 1)),
    ),
    "",
    "Counts by group (cells):",
    printTable(
      ["Group", "Rows", "Green", "Grn/Exp", ...CELL_STATUSES.map((s) => SHORT_CODE[s])],
      summary.by_group.map((g) => [
        g.title,
        String(g.rows),
        String(g.green_rows),
        String(g.green_or_explained_rows),
        ...CELL_STATUSES.map((s) => String(g.cells_by_status[s])),
      ]),
      new Set(Array.from({ length: CELL_STATUSES.length + 3 }, (_, i) => i + 1)),
    ),
    "",
    "Legend: OK=proved  EXPL=explained  DOC=documented  UNCHK=documented_unchecked  SEC=secondary  DIFF=disagrees  MISS=missing  N/A=not_applicable  !=proved w/ doc conflict  *=pi.dev drift",
  ];

  for (const group of report.groups) {
    out.push("", `=== ${group.title} (${group.rows.length} rows) ===`);
    for (const note of group.route_notes) {
      out.push(`  note [${note.route} / ${note.status}]: ${note.note}`);
    }
    if (group.rows.length === 0) {
      out.push("  (no entries)");
      continue;
    }
    out.push(
      printTable(
        ["Ref", "Row", "Price", "Input", "Output", "Cache S", "Cache L", "Note"],
        group.rows.map((r) => {
          const notes: string[] = [];
          if (r.cells.price.price_from) notes.push(`ref=${r.cells.price.price_from}`);
          if (r.override_notice) notes.push("override blocks p-docs");
          if (r.type && r.type !== "chat") notes.push(`type=${r.type}`);
          if (r.cells.cache_short.proof && !r.cells.cache_short.proof.met && r.cells.cache_short.proof.clients_missing.length > 0) {
            notes.push(`cs miss:${r.cells.cache_short.proof.clients_missing.map((c) => c.client).join(",")}`);
          }
          if (r.cells.cache_long.proof && !r.cells.cache_long.proof.met && r.cells.cache_long.proof.clients_missing.length > 0) {
            notes.push(`cl miss:${r.cells.cache_long.proof.clients_missing.map((c) => c.client).join(",")}`);
          }
          if (r.has_disagreement_warning) {
            const qs = PROOF_QUANTITIES.filter((q) => r.cells[q].agreement === "differ");
            notes.push(`diff:${qs.join(",")}`);
          }
          const rowTag = `${SHORT_CODE[r.status]}${r.has_disagreement_warning && r.status !== "disagrees" ? "!" : ""}`;
          return [
            r.ref,
            rowTag,
            compactCell(r.cells.price),
            compactCell(r.cells.input_window),
            compactCell(r.cells.max_output),
            compactCell(r.cells.cache_short),
            compactCell(r.cells.cache_long),
            notes.join("; "),
          ];
        }),
      ),
    );
  }

  if (report.postponed.length > 0) {
    out.push("", "Postponed:");
    for (const item of report.postponed) {
      out.push(`  - ${item.title} (${item.providers.join(", ")}): ${item.note}`);
    }
  }

  out.push(
    "",
    "Provider docs sets:",
    ...report.provider_docs.map((set) => {
      const counts = { confirmed: 0, unchecked: 0, unreadable: 0, differs: 0 };
      for (const p of set.pages) counts[p.status] += 1;
      return `  - ${set.id} (${set.name}): ${counts.confirmed}/${set.pages.length} confirmed`;
    }),
    "",
    `Client consistency: ${report.client_consistency.status} — run \`${report.client_consistency.command}\`` +
      (report.client_consistency.examples_case_count !== null
        ? ` (${report.client_consistency.examples_case_count} worked cases, sha256=${report.client_consistency.examples_sha256?.slice(0, 12) ?? "n/a"})`
        : ""),
  );

  if (report.missing_scope_refs.length > 0) {
    out.push("", `WARNING: Missing pinned scope refs (${report.missing_scope_refs.length}): ${report.missing_scope_refs.join(", ")}`);
  }

  return `${out.join("\n")}\n`;
}

function writeOutput(path: string, content: string): void {
  const full = resolve(path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}

function main(): void {
  const { values } = parseArgs({
    options: {
      published: { type: "string", default: join(DATA, "published", "v2") },
      json: { type: "string" },
      md: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    process.stdout.write(
      [
        "Usage: npm run proof:report -- [--published <v2-dir>] [--json <file>] [--md <file>]",
        "",
        "Pure offline proof-report generator reading the locally built v2 dataset (default: data/published/v2).",
        "Never sends network requests or spawns external client binaries.",
        "",
      ].join("\n"),
    );
    return;
  }

  const scopeProviders = [
    ...DEFAULT_PROOF_SCOPE.groups.flatMap((g) => [
      ...g.entries.map((e) => e.ref.slice(0, e.ref.indexOf("/"))),
      ...g.active_providers.map((s) => s.provider),
    ]),
    ...(DEFAULT_PROOF_SCOPE.recent_releases?.providers ?? []),
  ];

  const dataset = loadProofDataset(resolve(values.published), { providers: scopeProviders });
  const report = buildProofReport(dataset, DEFAULT_PROOF_SCOPE);

  if (values.json) {
    writeOutput(values.json, `${JSON.stringify(report, null, 2)}\n`);
  }
  if (values.md) {
    writeOutput(values.md, renderProofReportMarkdown(report));
  }

  process.stdout.write(formatTerminalReport(report));
}

main();
