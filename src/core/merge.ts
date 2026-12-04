// The merge engine: one upstream value plus one patch gives one published value and a list of changes.
// Rules (see docs/methodology and tests/merge.test.ts for examples):
//   - a key missing from the patch      -> the upstream value stays (absent override)
//   - null                              -> explicitly unknown: the field is not published, and the change says so
//   - a non-positive token limit       -> explicitly unknown, just like null
//   - the string "$delete"              -> deletion: the field does not apply here and is not published
//   - an object                         -> merged key by key
//   - an array                          -> replaces the upstream array as a whole
//   - any other value, false and 0 too  -> replaces the upstream value

import type { PriceParts } from "./safe.ts";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

export const DELETE = "$delete";

const TOKEN_LIMIT_FIELDS = ["context", "input", "output"];
const nonPositive = (value: unknown): boolean => typeof value === "number" && value <= 0;
const unknownAt = (value: Json, path: string): boolean =>
  value === null || (nonPositive(value) && path.startsWith("limit.") && TOKEN_LIMIT_FIELDS.includes(path.slice("limit.".length)));

export type ChangeOp = "set" | "unknown" | "delete";

export interface Change {
  /** Dot path of the field, for example `limit.context`. */
  path: string;
  op: ChangeOp;
  /** True when upstream had a value at this path. */
  had_upstream: boolean;
  /** The upstream value that was replaced, hidden or removed. */
  upstream?: Json;
  /** The published value (only for `set`). */
  value?: Json;
  /** True when the patch asks for what upstream already says. */
  redundant?: boolean;
}

export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Clear unknown token limits from the merged entry. The v1 full-entry keys are optional numbers. */
export function normalizeLimits(model: JsonObject): void {
  const limit = model.limit;
  if (!isObject(limit)) return;
  for (const field of TOKEN_LIMIT_FIELDS) {
    const value = limit[field];
    if (value === null || nonPositive(value)) delete limit[field];
  }
}

/** Write a declared USD text price in models.dev's cost shape when all its rates fit that shape here. */
export function declaredTextCost(parts: PriceParts | null): JsonObject | undefined {
  if (!parts?.tiers || parts.other.length > 0 || parts.cache_write_lifetimes.length > 0 ||
      parts.tiers.some((tier) => tier.cache_write_lifetimes.length > 0)) return undefined;
  const inputOf = (rates: Pick<PriceParts, "input" | "cache_read" | "cache_write">): JsonObject => {
    const cache: JsonObject = {};
    if (rates.cache_read !== null) cache.read = rates.cache_read;
    if (rates.cache_write !== null) cache.write = rates.cache_write;
    return {
      ...(rates.input === null ? {} : { price: rates.input }),
      ...(Object.keys(cache).length === 0 ? {} : { cache }),
    };
  };
  const input = inputOf(parts);
  const output: JsonObject = parts.output === null ? {} : { price: parts.output };
  const inputOverrides: JsonObject[] = [];
  const outputOverrides: JsonObject[] = [];
  for (const tier of parts.tiers) {
    const when = { context: { gt: tier.input_tokens_above } };
    const tierInput = inputOf(tier);
    if (Object.keys(tierInput).length > 0) inputOverrides.push({ when, ...tierInput });
    if (tier.output !== null) outputOverrides.push({ when, price: tier.output });
  }
  if (inputOverrides.length > 0) input.overrides = inputOverrides;
  if (outputOverrides.length > 0) output.overrides = outputOverrides;
  const text: JsonObject = {};
  if (Object.keys(input).length > 0) text.input = input;
  if (Object.keys(output).length > 0) text.output = output;
  return Object.keys(text).length > 0 ? { text } : undefined;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => deepEqual(item, b[index]));
  }
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => key in b && deepEqual(a[key], b[key]));
  }
  return false;
}

export function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

const join = (path: string, key: string): string => (path ? `${path}.${key}` : key);

/**
 * Apply `patch` to `base`. Returns the merged value, or undefined when the field ends up not published.
 * Neither argument is modified. Every leaf the patch touches is appended to `changes`.
 */
export function mergePatch(
  base: Json | undefined,
  patch: Json | undefined,
  changes: Change[] = [],
  path = "",
): Json | undefined {
  if (patch === undefined) return base === undefined ? undefined : clone(base);

  if (patch === DELETE || unknownAt(patch, path)) {
    const op: ChangeOp = patch === DELETE ? "delete" : "unknown";
    const change: Change = { path, op, had_upstream: base !== undefined };
    if (base !== undefined) change.upstream = clone(base);
    else if (op === "delete") change.redundant = true;
    changes.push(change);
    return undefined;
  }

  if (isObject(patch)) {
    if (base !== undefined && !isObject(base)) {
      // Upstream has a scalar or an array (for example `cache: false`) and the patch an object: replace as a whole.
      const value = stripMarkers(patch, path);
      changes.push({ path, op: "set", had_upstream: true, upstream: clone(base), value: clone(value) });
      return value;
    }
    const out: JsonObject = isObject(base) ? clone(base) : {};
    for (const [key, value] of Object.entries(patch)) {
      const merged = mergePatch(out[key], value, changes, join(path, key));
      if (merged === undefined) delete out[key];
      else out[key] = merged;
    }
    return out;
  }

  // Scalars (false and 0 included) and arrays replace the upstream value.
  const change: Change = { path, op: "set", had_upstream: base !== undefined, value: clone(patch) };
  if (base !== undefined) change.upstream = clone(base);
  if (deepEqual(base, patch)) change.redundant = true;
  changes.push(change);
  return clone(patch);
}

/** An object patch that replaces a non-object: unknown and deleted keys are simply left out. */
function stripMarkers(patch: JsonObject, path: string): JsonObject {
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(patch)) {
    const field = join(path, key);
    if (value === DELETE || unknownAt(value, field)) continue;
    out[key] = isObject(value) ? stripMarkers(value, field) : clone(value);
  }
  return out;
}
