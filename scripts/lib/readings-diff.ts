// What changed between two sets of v3 readings, model by model and field by field
// (npm run compare:readings -- --against).
import { isDeepStrictEqual } from "node:util";
import type { ProviderReadingsJSON } from "../../src/core/v3/contract.ts";

export interface ReadingsChange {
  /** `provider`, or `provider/model`. */
  target: string;
  /**
   * The path inside the reading (`price.text[{"batch":true}].value.input`), or `provider`, `model` or `order`. The
   * order of a table's cards (`price.text.order`) names each by its condition.
   */
  field: string;
  /** Undefined = the field is not there. */
  old: unknown;
  new: unknown;
}

type Change = Pick<ReadingsChange, "field" | "old" | "new">;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isRows = (value: unknown): value is Record<string, unknown>[] => Array.isArray(value) && value.length > 0 && value.every(isRecord);

/** Each row by what tells it apart: its condition (`when`), as a new price card may come before the old ones; else its place. */
function rowsByKey(rows: readonly Record<string, unknown>[], byCondition: boolean): Map<string, unknown> {
  return new Map(rows.map((row, at) => [byCondition ? JSON.stringify(row.when) : String(at), row]));
}
const toldApartByCondition = (rows: readonly Record<string, unknown>[]): boolean => rows.every(({ when }) => when !== undefined) && rowsByKey(rows, true).size === rows.length;

/** The keys both sides have, in the order of each, where the two orders differ. */
function reordered(before: ReadonlyMap<string, unknown>, after: ReadonlyMap<string, unknown>): { old: string[]; new: string[] } | undefined {
  const [old, now] = [[...before.keys()].filter((key) => after.has(key)), [...after.keys()].filter((key) => before.has(key))];
  return isDeepStrictEqual(old, now) ? undefined : { old, new: now };
}

/** Lists of objects (price cards) are compared row by row; a list of plain values is one value. */
function fieldChanges(old: unknown, now: unknown, path = ""): Change[] {
  if (isDeepStrictEqual(old, now)) return [];
  if (isRecord(old) && isRecord(now)) {
    return [...new Set([...Object.keys(old), ...Object.keys(now)])].flatMap((key) => fieldChanges(old[key], now[key], path ? `${path}.${key}` : key));
  }
  if (isRows(old) && isRows(now)) {
    const byCondition = toldApartByCondition(old) && toldApartByCondition(now);
    const [before, after] = [rowsByKey(old, byCondition), rowsByKey(now, byCondition)];
    const changes = [...new Set([...before.keys(), ...after.keys()])].flatMap((key) => fieldChanges(before.get(key), after.get(key), `${path}[${key}]`));
    // The first card that fits a request counts, so the order of the cards is part of the price.
    const order = reordered(before, after);
    if (order) changes.push({ field: `${path}.order`, old: order.old.map((key) => JSON.parse(key)), new: order.new.map((key) => JSON.parse(key)) });
    return changes;
  }
  return [{ field: path, old, new: now }];
}

/** The day a value was read or confirmed: an import moves thousands of them with no value changed. */
const isDate = ({ field }: ReadingsChange): boolean => field === "date" || field.endsWith(".date");

/** Every change from `old` to `now`, by provider and model. An added or removed provider or model is one change. */
export function readingsChanges(old: readonly ProviderReadingsJSON[], now: readonly ProviderReadingsJSON[]): ReadingsChange[] {
  const oldProviders = new Map(old.map((item) => [item.provider, item.readings]));
  const newProviders = new Map(now.map((item) => [item.provider, item.readings]));
  const presence = (target: string, field: string, before: unknown, after: unknown): ReadingsChange => ({ target, field, old: before ? "present" : "absent", new: after ? "present" : "absent" });
  return [...new Set([...oldProviders.keys(), ...newProviders.keys()])].sort().flatMap((provider): ReadingsChange[] => {
    const before = oldProviders.get(provider);
    const after = newProviders.get(provider);
    if (!before || !after) return [presence(provider, "provider", before, after)];
    const oldModels = new Map(before.map((reading) => [reading.model, reading]));
    const newModels = new Map(after.map((reading) => [reading.model, reading]));
    const changes = [...new Set([...oldModels.keys(), ...newModels.keys()])].sort().flatMap((model): ReadingsChange[] => {
      const target = `${provider}/${model}`;
      const a = oldModels.get(model);
      const b = newModels.get(model);
      return a && b ? fieldChanges(a, b).map((change) => ({ target, ...change })) : [presence(target, "model", a, b)];
    });
    const order = reordered(oldModels, newModels);
    return order ? [...changes, { target: provider, field: "order", ...order }] : changes;
  });
}

const VALUE_LENGTH = 200;

/** `provider/model · field: old -> new`, a long value cut short. */
export function changeLine(change: ReadingsChange): string {
  const text = (value: unknown): string => {
    const json = value === undefined ? "(none)" : JSON.stringify(value);
    return json.length > VALUE_LENGTH ? `${json.slice(0, VALUE_LENGTH)}… (${json.length} characters)` : json;
  };
  return `${change.target} · ${change.field}: ${text(change.old)} -> ${text(change.new)}`;
}

/** The lines to print: every change, but of the dates only the first `dates`, then how many are left out. */
export function changeLines(changes: readonly ReadingsChange[], dates = 20): string[] {
  const values = changes.filter((change) => !isDate(change));
  const moved = changes.filter(isDate);
  return [...[...values, ...moved.slice(0, dates)].map(changeLine), ...(moved.length > dates ? [`and ${moved.length - dates} more changes of a date`] : [])];
}
