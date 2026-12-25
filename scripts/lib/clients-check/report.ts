// The report of a run: a table of routes, cases and differences per column, logins and keys on rows of their own,
// the counts by kind, the subscription entries no route reaches, then one line per difference, grouped by kind,
// guessed first. The same as data with --json.
import { cellText, COLUMN_LABELS, COLUMNS, FAILING, KINDS, NOT_LISTED, type Cell, type Column, type Field, type Kind } from "./compare.ts";
import type { V3Snapshot } from "./answers.ts";
import type { ManagementReport } from "./cache-management.ts";
import type { PiColumn, PiCoverage } from "./pi-columns.ts";
import type { AddsNullSummary, ColumnState, RowCounts, UnroutedSummary } from "./provimux-names.ts";
import { GROUP_LABELS, GROUPS, type Group } from "./routes.ts";

export interface Difference { kind: Kind; column: Column; group: Group; route: string; case: string; field: Field | null; expected: Cell; got: Cell }

export interface ExamplesChecksums {
  site: string;
  provimux: string | null;
  pi_provimux: string | null;
  pi_cache_keeper: string | null;
}

/** The Provimux column's gateway: whether its list was compared, what it served, and where it comes from. */
export interface GatewayHeader {
  state: ColumnState;
  /** Why the column was not compared; null where it was. */
  reason: string | null;
  /** What the gateway served: gateway protocol 3, or the contract 2 of a gateway older than it; null where no list. */
  protocol: "protocol 3" | "contract 2" | null;
  /** The binary the list was read from, or the saved file (its form and SHA-256); null where no gateway was given. */
  source: string | null;
  /** SHA-256 of the list's body as served, where known. */
  served_sha256: string | null;
  rows: (RowCounts & { read_by_routes: number }) | null;
  unrouted: UnroutedSummary | null;
}

/** The two Pi columns: what each covered, the request facts stated for them, and the cases at a later price. */
export interface PiHeader {
  /** --only's scope; null on a full run. */
  scope: string | null;
  columns: Record<PiColumn, PiCoverage & { problems: string[] }>;
  /** The request facts the cases were given that nothing published states (counted per value; "none": not sent). */
  synthetic: {
    cases: number;
    region: Record<string, number>;
    request_option: Record<string, number>;
    api: Record<string, number>;
    billing_mode_stated: number;
    gateway_accounts: number;
    claude_block: number;
  };
  /** Per case at a later price change ("at <instant>"): its cases and each column's differences there. */
  tracked: Array<{ label: string; cases: number; failing: Record<PiColumn, number> }>;
  /** The snapshot each client's catalog is of, and its providers; null where the clients were not run. */
  catalogs: Record<PiColumn, { snapshot: V3Snapshot; providers: number }> | null;
}

export interface Report {
  header: {
    /** providers.dev's API version and data contract (/api/v3/meta's contract_version), not the gateway's protocol. */
    api_version: string;
    contract_version: number;
    dataset_version: string;
    generated_at: string;
    provimux: string;
    gateway: GatewayHeader;
    pi_provimux: string;
    pi_cache_keeper: string;
    examples_sha256: ExamplesChecksums;
    adds_null: AddsNullSummary | null;
    run_at: string;
    /** The Pi columns; absent in a report made before they were checked. */
    pi?: PiHeader;
    /** cache_management against the clients; null where they were not asked, absent in a report made before it was. */
    management?: ManagementReport | null;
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

const counted = (counts: Record<string, number>): string =>
  Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([value, n]) => `${value} ${n}`).join(", ");

/** The Pi columns' lines of the header: what each covered, the stated request facts, and the cases at a later price. */
function piLines(pi: PiHeader | undefined): string[] {
  if (!pi) return [];
  const lines: string[] = [];
  for (const column of ["pi_provimux", "pi_cache_keeper"] as const) {
    const c = pi.columns[column];
    const label = pad(COLUMN_LABELS[column], 15);
    if (c.state === "not run") lines.push(`${label} not run (--header-only): ${c.expected_cases} cases in scope, none compared`);
    else if (c.state === "no case in scope") lines.push(`${label} no case in scope${pi.scope ? ` (--only ${pi.scope})` : ""}: no selected route is one it reads`);
    else {
      const catalog = pi.catalogs?.[column];
      lines.push(`${label} compared: ${c.cases} of ${c.expected_cases} cases · ${c.cells} cells · ${c.agreeing_positive} of ${c.positive} positive values agree · candidates ${counted(c.shapes)}${catalog ? ` · its catalog of dataset ${catalog.snapshot.dataset_version} of ${catalog.snapshot.generated_at} (${catalog.providers} providers)` : ""}${pi.scope ? ` · --only ${pi.scope}` : ""}`);
      if (c.problems.length > 0) lines.push(`${pad("", 15)} FAILS, coverage: ${c.problems.join("; ")}`);
    }
  }
  const s = pi.synthetic;
  lines.push(`request facts   stated for all three readers, not published (${s.cases} cases): region ${counted(s.region)} · request_option ${counted(s.request_option)} · api ${counted(s.api)} · batch false · billing_mode stated on ${s.billing_mode_stated} of ${s.gateway_accounts} gateway accounts (else none) · Claude block on ${s.claude_block} · gateway accounts made up, one marker each, one priority`);
  for (const one of pi.tracked) lines.push(`tracked         ${one.label}: ${one.cases} cases · failing pi-provimux ${one.failing.pi_provimux} · pi-cache-keeper ${one.failing.pi_cache_keeper}`);
  return lines;
}

/** The cache_management lines of the header: what the clients manage, and everything that differs. */
function managementLines(management: ManagementReport | null | undefined): string[] {
  if (!management) return [];
  const { entries, ways, differences, problems } = management;
  const way = (name: "direct" | "provimux") => {
    const counts = ways[name];
    return counts
      ? `${name}: ${counts.asked} asked, ${counts.not_reached} not reached; keep_warm ${counts.keep_warm}, compact_before_expiry ${counts.compact_before_expiry}`
      : `${name}: not compared (no protocol-3 list)`;
  };
  return [
    `cache_management ${differences.length + problems.length > 0 ? "FAILS" : "agrees"}: ${entries} entries, ${differences.length} differences`,
    ...(["direct", "provimux"] as const).map((name) => `                 ${way(name)}`),
    ...problems.map((problem) => `                 ${problem}`),
    ...differences.map(({ entry, way, action, expected, got }) => `                 ${entry} · ${way}.${action}: providers.dev ${expected}, the clients ${got}`),
  ];
}

export function reportText(report: Report, casesOf: Map<string, number>): string {
  const h = report.header;
  const ex = h.examples_sha256;
  const addsLine = h.adds_null === null
    ? "adds: null      not checked (no gateway answer)"
    : h.adds_null.rows === 0
      ? `adds: null      0 of ${h.adds_null.total_rows} account rows`
      : `adds: null      ${h.adds_null.rows} of ${h.adds_null.total_rows} account rows (${h.adds_null.sample.join(", ")}${h.adds_null.rows > h.adds_null.sample.length ? ", …" : ""})`;
  const g = h.gateway;
  const served = g.protocol === "protocol 3" ? "gateway protocol 3" : g.protocol === "contract 2" ? "contract 2: a gateway older than protocol 3" : g.state === "not read" ? "not read" : "no list";
  const column = g.state === "compared" && g.rows
    ? `Provimux names  compared: ${g.rows.read_by_routes} of ${g.rows.total} account rows read by routes · forecast null ${g.rows.forecast_null} · unreadable ${g.rows.unreadable} · ${g.source ?? ""}`
    : g.state === "not read"
      ? `Provimux names  not read: ${g.reason ?? ""}`
      : `Provimux names  ${g.state.toUpperCase()}, the run fails: ${g.reason ?? ""}${g.source ? ` · ${g.source}` : ""}`;
  const u = g.unrouted;
  const unrouted = u
    ? [`rows no route reads  ${u.rows}: ${u.other_provider} name another provider's entry (failing) · ${u.unpublished} an unpublished entry of their own provider (listed below; no value is read for it) · ${u.published} a published entry under another name · ${u.none} none`]
    : [];
  const lines: string[] = [
    `check:clients   providers.dev API v${h.api_version} (contract ${h.contract_version}) · dataset ${h.dataset_version} of ${h.generated_at}`,
    `                Provimux ${h.provimux} (${served}) · pi-provimux ${h.pi_provimux} · pi-cache-keeper ${h.pi_cache_keeper}`,
    `                examples.json sha256: site ${shortSha(ex.site)} · Provimux ${checksumStatus(ex.site, ex.provimux)} · pi-provimux ${checksumStatus(ex.site, ex.pi_provimux)} · pi-cache-keeper ${checksumStatus(ex.site, ex.pi_cache_keeper)}`,
    `                ${column}`,
    ...unrouted.map((line) => `                ${line}`),
    `                ${addsLine}`,
    ...piLines(h.pi).map((line) => `                ${line}`),
    ...managementLines(h.management).map((line) => `                ${line}`),
    `                run ${h.run_at}`,
    "",
    `${pad("", 22)}${padStart("routes", 8)}${padStart("cases", 8)}${COLUMNS.map((column) => padStart(COLUMN_LABELS[column], 18)).join("")}`,
  ];
  for (const group of GROUPS) {
    const row = report.table[group];
    // A column the run did not compare (Provimux names with no list, or none given) is "unread", never 0.
    const cell = (column: Column) =>
      row.columns[column] === null
        ? "–"
        : (column === "provimux" && g.state !== "compared") || (column !== "provimux" && h.pi && h.pi.columns[column].state === "not run")
          ? "unread"
          : column !== "provimux" && h.pi && h.pi.columns[column].state === "no case in scope"
            ? "no case"
            : String(row.columns[column]);
    lines.push(`${pad(GROUP_LABELS[group], 22)}${padStart(String(row.routes), 8)}${padStart(String(row.cases), 8)}${COLUMNS.map((column) => padStart(cell(column), 18)).join("")}`);
  }
  const passing = KINDS.filter((kind) => !FAILING.has(kind)).map((kind) => `"${kind}"`).join(", ");
  lines.push("", `Each cell: the differences of that column that fail the run, every kind but those listed that do not fail (${passing}). A difference is one field of one route in one case. Provimux names is gateway identity: the entries it names, what it adds (adds: null reported above).`);
  const failing = (column: Column) => GROUPS.reduce((sum, group) => sum + KINDS.filter((kind) => FAILING.has(kind)).reduce((one, kind) => one + report.counts[column][group][kind], 0), 0);
  lines.push("", `Failing: ${COLUMNS.map((column) => `${COLUMN_LABELS[column]} ${failing(column)}`).join(" · ")} · in all ${COLUMNS.reduce((sum, column) => sum + failing(column), 0)}.`);
  if (g.state === "unavailable" || g.state === "empty") lines.push(`The Provimux names column is ${g.state} (${g.reason ?? ""}): the run fails, whatever the counts.`);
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
  if (u && u.unpublished_rows.length > 0) lines.push("", `Rows no route reads that name an unpublished entry of their own provider (${u.unpublished_rows.length}), not failing:`, ...u.unpublished_rows.map((row) => `  ${row}`));
  lines.push(...grouped(report.differences, casesOf));
  return `${lines.join("\n")}\n`;
}
