// The two Pi columns of check:clients: which routes each reads, the fields it must give for each case, how its values
// are compared with providers.dev's (pi-expected.ts), and what a run covered. A missing case, column or field, a value
// that is not a cell, or a case twice is a setup error, never a skipped comparison.
import { differenceOf, PI_MODEL_ZERO_IS_UNKNOWN, type Cell, type Field } from "./compare.ts";
import { piProjection, type Expected, type PiRequest, type PiRoute } from "./pi-expected.ts";
import type { Group } from "./routes.ts";

export type PiColumn = "pi_provimux" | "pi_cache_keeper";
export const PI_COLUMNS: readonly PiColumn[] = ["pi_provimux", "pi_cache_keeper"];

/** pi-cache-keeper: what its footer shows, its keep-warm acts on and its compaction counts with (shownValues). */
export const KEEPER_FIELDS: readonly Field[] = ["entries", "access", "price.input", "price.output", "price.cache_read", "price.cache_write", "window", "max_output", "lifetime_s", "long_retention"];
/** pi-provimux's nullable estimate of a gateway route (combineRoute): compared as it is, null apart from 0 and []. */
export const PI_ESTIMATE_FIELDS: readonly Field[] = ["entries", "price.input", "price.output", "price.cache_read", "price.cache_write", "window", "max_output", "reasoning_levels", "input_kinds"];
/** The model pi-provimux registers in Pi (toPiModel with piCostOf's cost): Pi's own fields. */
export const PI_MODEL_FIELDS: readonly Field[] = ["model.cost.input", "model.cost.output", "model.cost.cacheRead", "model.cost.cacheWrite", "model.contextWindow", "model.maxTokens", "model.reasoning", "model.thinkingLevels", "model.thinkingLevelMap", "model.input"];
export const COLUMN_FIELDS: Record<PiColumn, readonly Field[]> = { pi_provimux: [...PI_ESTIMATE_FIELDS, ...PI_MODEL_FIELDS], pi_cache_keeper: KEEPER_FIELDS };

/** pi-cache-keeper reads every route; pi-provimux only a gateway's (a route of kind provimux), whatever its group. */
export const appliesTo = (route: Pick<PiRoute, "kind">, column: PiColumn): boolean => column === "pi_cache_keeper" || route.kind === "provimux";

/** One case of the clients' job: the route, its situation's label, and the request all three readers are given. */
export interface PiCase { id: string; group: Group; label: string; route: PiRoute; request: PiRequest }
export type Cells = Record<string, Cell>;
export interface CaseResult { key: string; pi_provimux: Cells | null; pi_cache_keeper: Cells | null }

export const caseKey = (one: Pick<PiCase, "group" | "id" | "label">): string => `${one.group} · ${one.id} · ${one.label}`;

export class SetupError extends Error {}

/** A route id belongs to one route; a label to one case of it. */
export function assertUniqueCases(cases: readonly Pick<PiCase, "group" | "id" | "label">[]): void {
  const groupOf = new Map<string, Group>();
  const keys = new Set<string>();
  for (const one of cases) {
    const group = groupOf.get(one.id);
    if (group !== undefined && group !== one.group) throw new SetupError(`route id "${one.id}" is in two groups (${group}, ${one.group})`);
    groupOf.set(one.id, one.group);
    const key = caseKey(one);
    if (keys.has(key)) throw new SetupError(`case "${key}" is there twice`);
    keys.add(key);
  }
}

/** A cell: a finite number, a string, a list of strings, or null for unknown; nothing else (no undefined, NaN or object). */
export function isCell(value: unknown): value is Cell {
  if (value === null || typeof value === "string") return true;
  if (typeof value === "number") return Number.isFinite(value);
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** A column's cells for one case, exactly its fields, each a cell. */
export function checkCells(column: PiColumn, cells: unknown, where: string): Cells {
  if (cells === null || typeof cells !== "object" || Array.isArray(cells)) throw new SetupError(`${where}: ${column} gave no values`);
  const fields = COLUMN_FIELDS[column];
  const keys = Object.keys(cells);
  const missing = fields.filter((field) => !Object.hasOwn(cells, field));
  const extra = keys.filter((key) => !fields.includes(key as Field));
  if (missing.length > 0) throw new SetupError(`${where}: ${column} gave no ${missing.join(", ")}`);
  if (extra.length > 0) throw new SetupError(`${where}: ${column} gave fields it has none of (${extra.join(", ")})`);
  for (const field of fields) {
    const value = (cells as Record<string, unknown>)[field];
    if (!isCell(value)) throw new SetupError(`${where}: ${column} ${field} is not a value (${JSON.stringify(value) ?? String(value)})`);
  }
  return cells as Cells;
}

/** The clients' results, one per case in the job's order: every applicable column, no other, every field. */
export function readResults(cases: readonly PiCase[], raw: unknown): CaseResult[] {
  const results = (raw as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) throw new SetupError("the clients' process wrote no results");
  if (results.length !== cases.length) throw new SetupError(`the clients' process gave ${results.length} results for ${cases.length} cases`);
  return cases.map((one, i) => {
    const result = results[i] as Partial<CaseResult> | null;
    const key = caseKey(one);
    if (!result || result.key !== key) throw new SetupError(`result ${i + 1} is of ${JSON.stringify(result?.key ?? null)}, not of the case "${key}"`);
    const cells: CaseResult = { key, pi_provimux: null, pi_cache_keeper: null };
    for (const column of PI_COLUMNS) {
      const value = result[column];
      if (!appliesTo(one.route, column)) {
        if (value !== null) throw new SetupError(`${key}: ${column} gave values for a route it does not read`);
        continue;
      }
      cells[column] = checkCells(column, value, key);
    }
    return cells;
  });
}

/** providers.dev's cells for a column: the reader's values; for pi-provimux's model, Pi's registration of them. */
export function expectedCells(column: PiColumn, expected: Expected): Cells {
  const [input, output, cacheRead, cacheWrite] = expected.price;
  const common = { entries: expected.entries, "price.input": input, "price.output": output, "price.cache_read": cacheRead, "price.cache_write": cacheWrite, window: expected.window, max_output: expected.max_output };
  if (column === "pi_cache_keeper") return { ...common, access: expected.access, lifetime_s: expected.lifetime_s, long_retention: expected.long_retention };
  const pi = piProjection(expected);
  const reasoning = pi.levels.some((level) => level !== "none");
  return {
    ...common,
    reasoning_levels: expected.reasoning_levels,
    input_kinds: expected.input_kinds,
    "model.cost.input": input,
    "model.cost.output": output,
    "model.cost.cacheRead": cacheRead,
    "model.cost.cacheWrite": expected.model_cache_write,
    "model.contextWindow": expected.window,
    "model.maxTokens": expected.max_output,
    // Disabled models offer only off. This does not imply a published "none" level or a binding for it.
    "model.reasoning": String(reasoning),
    "model.thinkingLevels": reasoning ? pi.levels : ["none"],
    "model.thinkingLevelMap": pi.levels.map((level) => level === "none" ? "off=none" : `${level}=${level}`),
    "model.input": pi.input,
  };
}

export interface FieldDifference { field: Field; kind: "guessed" | "differs" | "missing"; expected: Cell; got: Cell }

/** Every field of the column, compared; a 0 stands for unknown only in the six numbers of pi-provimux's Pi model. */
export function differencesOf(column: PiColumn, expected: Cells, got: Cells): FieldDifference[] {
  const out: FieldDifference[] = [];
  for (const field of COLUMN_FIELDS[column]) {
    if (!Object.hasOwn(expected, field) || !Object.hasOwn(got, field)) throw new SetupError(`${column} ${field}: no value to compare`);
    const kind = differenceOf(expected[field]!, got[field]!, column === "pi_provimux" && PI_MODEL_ZERO_IS_UNKNOWN.has(field));
    if (kind) out.push({ field, kind, expected: expected[field]!, got: got[field]! });
  }
  return out;
}

/** What a run of a Pi column covered. */
export interface PiCoverage {
  /** compared; not run (--header-only); no case in scope (--only selected no route this column reads). */
  state: "compared" | "not run" | "no case in scope";
  /** The cases of the selected routes this column reads, and those compared. */
  expected_cases: number;
  cases: number;
  cells: number;
  /** Cells where providers.dev states a positive number, and those the client gave the same. */
  positive: number;
  agreeing_positive: number;
  /** Agreeing positive numbers per field: a column that read nothing has none. */
  anchors: Record<string, number>;
  /** How providers.dev's candidates came out (sole, several, listing, none, unknown). */
  shapes: Record<Expected["shape"], number>;
}

export function emptyCoverage(state: PiCoverage["state"], expectedCases: number): PiCoverage {
  return { state, expected_cases: expectedCases, cases: 0, cells: 0, positive: 0, agreeing_positive: 0, anchors: {}, shapes: { sole: 0, several: 0, listing: 0, none: 0, unknown: 0 } };
}

export function countCase(coverage: PiCoverage, column: PiColumn, expected: Expected, want: Cells, got: Cells, differences: readonly FieldDifference[]): void {
  coverage.cases += 1;
  coverage.shapes[expected.shape] += 1;
  const differing = new Set(differences.map((one) => one.field));
  for (const field of COLUMN_FIELDS[column]) {
    coverage.cells += 1;
    const value = want[field];
    if (typeof value === "number" && value > 0) {
      coverage.positive += 1;
      const have = got[field];
      if (!differing.has(field) && typeof have === "number" && have > 0) {
        coverage.agreeing_positive += 1;
        coverage.anchors[field] = (coverage.anchors[field] ?? 0) + 1;
      }
    }
  }
}

/** The fields a full run must have agreeing positive numbers in: a column of all-unknown values cannot pass. */
export const ANCHOR_FIELDS: Record<PiColumn, readonly Field[]> = {
  pi_provimux: ["price.input", "window", "model.cost.input", "model.contextWindow"],
  pi_cache_keeper: ["price.input", "window", "lifetime_s"],
};

/** Why a compared column's coverage does not show it ran: no case, a case not compared, or no agreeing positive anchor. */
export function coverageProblems(column: PiColumn, coverage: PiCoverage, fullRun: boolean): string[] {
  if (coverage.state !== "compared") return [];
  const problems: string[] = [];
  if (coverage.cases !== coverage.expected_cases) problems.push(`${coverage.cases} of ${coverage.expected_cases} cases compared`);
  if (coverage.cells !== coverage.cases * COLUMN_FIELDS[column].length) problems.push(`${coverage.cells} cells for ${coverage.cases} cases of ${COLUMN_FIELDS[column].length} fields`);
  if (fullRun) {
    if (coverage.cases === 0) problems.push("no case compared");
    for (const field of ANCHOR_FIELDS[column]) if (!coverage.anchors[field]) problems.push(`no positive ${field} agreed`);
  }
  return problems;
}
