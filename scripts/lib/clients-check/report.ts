// The report of a run: a table of routes, cases and differences per column, logins and keys on rows of their own,
// the counts by kind, the subscription entries no route reaches, then one line per difference, grouped by kind,
// guessed first. The same as data with --json.
import { cellText, COLUMN_LABELS, COLUMNS, FAILING, KINDS, NOT_LISTED, type Cell, type Column, type Field, type Kind } from "./compare.ts";
import type { AddsNullSummary } from "./provimux-names.ts";
import { GROUP_LABELS, GROUPS, type Group } from "./routes.ts";

export interface Difference { kind: Kind; column: Column; group: Group; route: string; case: string; field: Field | null; expected: Cell; got: Cell }

export interface ExamplesChecksums {
  site: string;
  provimux: string | null;
  pi_provimux: string | null;
  pi_cache_keeper: string | null;
}

export interface Report {
  header: {
    api_version: string;
    contract_version: number;
    dataset_version: string;
    generated_at: string;
    provimux: string;
    /** The contract/protocol of the entries the gateway named; null where it does not serve it. */
    contract: number | null;
    pi_provimux: string;
    pi_cache_keeper: string;
    examples_sha256: ExamplesChecksums;
    adds_null: AddsNullSummary | null;
    run_at: string;
  };
  /** Per group: routes, cases, and per column the number of differences that fail the run (null where the column does not read the group). */
  table: Record<Group, { routes: number; cases: number; columns: Record<Column, number | null> }>;
  /** Per column, per group, per kind. */
  counts: Record<Column, Record<Group, Record<Kind, number>>>;
  unreached_subscription_entries: string[];
  differences: Difference[];
  notes: string[];
}

export function emptyCounts(): Report["counts"] {
  const kinds = () => Object.fromEntries(KINDS.map((kind) => [kind, 0])) as Record<Kind, number>;
  return Object.fromEntries(COLUMNS.map((column) => [column, Object.fromEntries(GROUPS.map((group) => [group, kinds()]))])) as Report["counts"];
}

const pad = (text: string, width: number) => text.padEnd(width);
const padStart = (text: string, width: number) => text.padStart(width);
const shortSha = (sha: string) => sha.slice(0, 12);
const checksumStatus = (site: string, client: string | null): string =>
  client === null ? "missing" : `${shortSha(client)} (${client === site ? "match" : "MISMATCH"})`;

/** One line per difference that is the same on several cases of a route: the cases are listed, "every case" where all are. */
function grouped(differences: Difference[], casesOf: Map<string, number>): string[] {
  const byKey = new Map<string, { one: Difference; cases: string[] }>();
  for (const one of differences) {
    const key = JSON.stringify([one.kind, one.column, one.group, one.route, one.field, one.expected, one.got]);
    const held = byKey.get(key);
    if (held) held.cases.push(one.case);
    else byKey.set(key, { one, cases: [one.case] });
  }
  const lines: string[] = [];
  for (const kind of KINDS) {
    const of = [...byKey.values()].filter(({ one }) => one.kind === kind);
    if (of.length === 0) continue;
    lines.push("", `${kind} (${of.length} line${of.length === 1 ? "" : "s"})`);
    of.sort((a, b) => COLUMNS.indexOf(a.one.column) - COLUMNS.indexOf(b.one.column) || GROUPS.indexOf(a.one.group) - GROUPS.indexOf(b.one.group) || (a.one.route < b.one.route ? -1 : a.one.route > b.one.route ? 1 : 0) || String(a.one.field).localeCompare(String(b.one.field)));
    for (const { one, cases } of of) {
      const all = cases.length === casesOf.get(`${one.group} ${one.route}`);
      const where = all ? "every case" : cases.join(", ");
      if (kind === "not held" || kind === NOT_LISTED) {
        const why = kind === NOT_LISTED ? "the scratch gateway's login of its provider lists no model: its list is only the vendor's, never fetched here" : "the scratch gateway's account of its provider lists no model under its names";
        lines.push(`${pad(kind, 11)} ${COLUMN_LABELS[one.column]}, ${GROUP_LABELS[one.group]} · ${one.route}: ${why}`);
        continue;
      }
      lines.push(`${pad(kind, 11)} ${COLUMN_LABELS[one.column]}, ${GROUP_LABELS[one.group]} · ${one.route} · ${where} · ${one.field}`);
      lines.push(`${pad("", 11)} providers.dev: ${cellText(one.expected)}   ${COLUMN_LABELS[one.column]}: ${cellText(one.got)}`);
    }
  }
  return lines;
}

export function reportText(report: Report, casesOf: Map<string, number>): string {
  const h = report.header;
  const ex = h.examples_sha256;
  const addsLine = h.adds_null === null
    ? "adds: null      not checked (no gateway answer)"
    : h.adds_null.rows === 0
      ? `adds: null      0 of ${h.adds_null.total_rows} account rows`
      : `adds: null      ${h.adds_null.rows} of ${h.adds_null.total_rows} account rows (${h.adds_null.sample.join(", ")}${h.adds_null.rows > h.adds_null.sample.length ? ", …" : ""})`;
  const contractLabel = h.contract === null ? "not served" : `contract ${h.contract}`;
  const lines: string[] = [
    `check:clients   API v${h.api_version} (contract ${h.contract_version}) · dataset ${h.dataset_version} of ${h.generated_at}`,
    `                Provimux ${h.provimux} (${contractLabel}) · pi-provimux ${h.pi_provimux} · pi-cache-keeper ${h.pi_cache_keeper}`,
    `                examples.json sha256: site ${shortSha(ex.site)} · Provimux ${checksumStatus(ex.site, ex.provimux)} · pi-provimux ${checksumStatus(ex.site, ex.pi_provimux)} · pi-cache-keeper ${checksumStatus(ex.site, ex.pi_cache_keeper)}`,
    `                ${addsLine}`,
    `                run ${h.run_at}`,
    "",
    `${pad("", 22)}${padStart("routes", 8)}${padStart("cases", 8)}${COLUMNS.map((column) => padStart(COLUMN_LABELS[column], 18)).join("")}`,
  ];
  for (const group of GROUPS) {
    const row = report.table[group];
    lines.push(`${pad(GROUP_LABELS[group], 22)}${padStart(String(row.routes), 8)}${padStart(String(row.cases), 8)}${COLUMNS.map((column) => padStart(row.columns[column] === null ? "–" : String(row.columns[column]), 18)).join("")}`);
  }
  const passing = KINDS.filter((kind) => !FAILING.has(kind)).map((kind) => `"${kind}"`).join(", ");
  lines.push("", `Each cell: the differences of that column that fail the run, every kind but those listed that do not fail (${passing}). A difference is one field of one route in one case. Provimux names is gateway identity: the entries it names, what it adds (adds: null reported above).`);
  const failing = (column: Column) => GROUPS.reduce((sum, group) => sum + KINDS.filter((kind) => FAILING.has(kind)).reduce((one, kind) => one + report.counts[column][group][kind], 0), 0);
  lines.push("", `Failing: ${COLUMNS.map((column) => `${COLUMN_LABELS[column]} ${failing(column)}`).join(" · ")} · in all ${COLUMNS.reduce((sum, column) => sum + failing(column), 0)}.`);
  const width = (kind: Kind) => Math.max(13, kind.length + 2);
  for (const column of COLUMNS) {
    lines.push("", `${COLUMN_LABELS[column]}, by kind:`, `${pad("", 22)}${KINDS.map((kind) => padStart(kind, width(kind))).join("")}`);
    for (const group of GROUPS) {
      if (report.table[group].columns[column] === null) continue;
      lines.push(`${pad(GROUP_LABELS[group], 22)}${KINDS.map((kind) => padStart(String(report.counts[column][group][kind]), width(kind))).join("")}`);
    }
  }
  lines.push("", `Subscription entries no route reaches: ${report.unreached_subscription_entries.length}`);
  for (const ref of report.unreached_subscription_entries) lines.push(`  ${ref}`);
  if (report.notes.length > 0) lines.push("", "Notes:", ...report.notes.map((note) => `  - ${note}`));
  lines.push(...grouped(report.differences, casesOf));
  return `${lines.join("\n")}\n`;
}
