// What counts as a difference (docs/design/clients-read-as-is.md, section 6): a client's value against the reference
// reader's, field by field.
import type { Values } from "../../../src/core/reading.ts";

/** provimux: contract 1, the figures (frozen, D8); provimux_c2: contract 2, the entries it names and what it adds. */
export type Column = "provimux" | "provimux_c2" | "pi_provimux" | "pi_cache_keeper";
export const COLUMNS: readonly Column[] = ["provimux", "provimux_c2", "pi_provimux", "pi_cache_keeper"];
export const COLUMN_LABELS: Record<Column, string> = { provimux: "Provimux c1", provimux_c2: "Provimux c2", pi_provimux: "pi-provimux", pi_cache_keeper: "pi-cache-keeper" };

export type Field =
  | "access" | "billing" | "price_from"
  | "price.input" | "price.output" | "price.cache_read" | "price.cache_write"
  | "window" | "max_output" | "lifetime_s" | "long_retention" | "reasoning_levels" | "input_kinds"
  /** Contract 2: the entry the gateway names or expects, and a value it adds by control id ("adds.cache.retention"). */
  | "entry" | `adds.${string}`;
/** The values of section 1, which the reader gives. */
export type ValueField = Exclude<Field, "entry" | `adds.${string}`>;
export const FIELDS: readonly ValueField[] = ["access", "billing", "price_from", "price.input", "price.output", "price.cache_read", "price.cache_write", "window", "max_output", "lifetime_s", "long_retention", "reasoning_levels", "input_kinds"];

/** A client's value of a field: a number, a word, a list, or null for unknown. */
export type Cell = number | string | string[] | null;
/** What a column gives for one route in one situation: the fields it holds, and those it holds that could not be read. */
export interface ColumnValues { values: Partial<Record<Field, Cell>>; notReached: Field[] }

/**
 * "frozen (contract 1)": a difference of contract 1 that stays on purpose while contract 1 is frozen (D8), listed and
 * not failing the run (provimux-column.ts, contract1Frozen).
 */
export const FROZEN = "frozen (contract 1)";
/**
 * Contract 2's two kinds that do not fail: an account where Provimux's routing leaves a choice states no expected entry
 * (D2), and no answer has named one yet; and an entry whose model the scratch gateway's made-up login lists nowhere,
 * because that login's list is only the vendor's.
 */
export const NO_EXPECTED = "no expected (routing leaves a choice)";
export const NOT_LISTED = "not listed in the scratch gateway";
export type Kind = "guessed" | "differs" | "missing" | "not held" | "not reached" | typeof FROZEN | typeof NO_EXPECTED | typeof NOT_LISTED;
export const KINDS: readonly Kind[] = ["guessed", "differs", "missing", "not held", "not reached", FROZEN, NO_EXPECTED, NOT_LISTED];
/** The kinds that fail a run. */
export const FAILING: ReadonlySet<Kind> = new Set(["guessed", "differs", "missing", "not held", "not reached"]);

/** A field of the reader's values, as a cell. */
export function expectedCell(values: Values, field: ValueField): Cell {
  switch (field) {
    case "price.input": return values.price.input;
    case "price.output": return values.price.output;
    case "price.cache_read": return values.price.cache_read;
    case "price.cache_write": return values.price.cache_write;
    case "long_retention": return values.long_retention?.value ?? null;
    default: return values[field];
  }
}

const sameNumber = (a: number, b: number) => a === b || Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));

/** Lists compare as sets (levels, kinds of input): their order is the source's. */
function same(a: Cell, b: Cell): boolean {
  if (typeof a === "number" && typeof b === "number") return sameNumber(a, b);
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");
  return a === b;
}

/**
 * The kind of difference between the reader's value and a client's; undefined where they agree. `zeroIsUnknown`: the
 * client writes 0 where it has no value (Pi needs a number), so its 0 agrees with unknown and with 0, and is missing
 * against any other value.
 */
export function differenceOf(expected: Cell, got: Cell, zeroIsUnknown = false): "guessed" | "differs" | "missing" | undefined {
  if (zeroIsUnknown && got === 0) return expected === null || expected === 0 ? undefined : "missing";
  if (expected === null && got === null) return undefined;
  if (expected === null) return "guessed";
  if (got === null) return "missing";
  return same(expected, got) ? undefined : "differs";
}

/** The fields where a client of Pi writes 0 for unknown. */
export const ZERO_IS_UNKNOWN: ReadonlySet<Field> = new Set(["price.input", "price.output", "price.cache_read", "price.cache_write", "window", "max_output"]);
/** The kinds of input Pi has: a client of Pi is compared on these only. */
export const PI_INPUT_KINDS: ReadonlySet<string> = new Set(["text", "image"]);

export const cellText = (cell: Cell): string => (cell === null ? "none" : Array.isArray(cell) ? `[${cell.join(", ")}]` : String(cell));
