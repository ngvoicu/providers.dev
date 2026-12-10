import { z } from "zod";

const Day = z.iso.date();
const Hash16 = z.string().regex(/^[0-9a-f]{16}$/);

export const ChangedItem = z.strictObject({
  changed: Day,
  sha256: Hash16,
});
export type ChangedItem = z.infer<typeof ChangedItem>;

export const ChangedLedger = z.strictObject({
  schema: z.literal(1),
  /** Per source provider id: additions, edits and model removals on that provider's list. */
  providers: z.record(z.string().min(1), ChangedItem),
  /** Per "<provider>/<model>" in the source's own ids, including entries no longer present. */
  entries: z.record(z.string().min(1), ChangedItem),
});
export type ChangedLedger = z.infer<typeof ChangedLedger>;

/** JavaScript string comparisons sort UTF-16 code units, unlike locale-aware sorting. */
const byCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function encodeCanonical(value: unknown, preserveKeyOrder: boolean): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : encodeCanonical(item, preserveKeyOrder))).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined);
    if (!preserveKeyOrder) entries.sort(([a], [b]) => byCodeUnits(a, b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${encodeCanonical(item, preserveKeyOrder)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Sorts unordered models.dev object keys while preserving the complete `cost` subtree's order. */
export function canonicalUpstreamModel(model: unknown): string {
  if (model === null || typeof model !== "object" || Array.isArray(model)) return encodeCanonical(model, false);
  const entries = Object.entries(model as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => byCodeUnits(a, b));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${encodeCanonical(item, key === "cost")}`).join(",")}}`;
}

/** Pi's `cost` is a flat record, so all Pi object keys are unordered. */
export function canonicalPiModel(model: unknown): string {
  return encodeCanonical(model, false);
}

type ModelsByProvider = Record<string, Record<string, unknown>>;
type Hash = (text: string) => string;
type Canonicalize = (model: unknown) => string;

const hash16 = (hash: Hash, text: string): string => hash(text).slice(0, 16);

export function emptyChangedLedger(): ChangedLedger {
  return { schema: 1, providers: {}, entries: {} };
}

/**
 * Advance a ledger from the complete model lists for the providers that were imported.
 * Rows absent from `providers` deliberately remain in the result, preserving removed ids
 * in case upstream restores them byte-for-byte.
 */
export function advanceChangedLedger(
  previous: ChangedLedger,
  providers: ModelsByProvider,
  day: string,
  canonicalize: Canonicalize,
  hash: Hash,
): ChangedLedger {
  const changed = Day.parse(day);
  const entries: Record<string, ChangedItem> = { ...previous.entries };
  const providerRows: Record<string, ChangedItem> = { ...previous.providers };

  for (const providerId of Object.keys(providers).sort(byCodeUnits)) {
    const models = providers[providerId]!;
    const ids = Object.keys(models).sort(byCodeUnits);
    for (const modelId of ids) {
      const ref = `${providerId}/${modelId}`;
      const sha256 = hash16(hash, canonicalize(models[modelId]));
      const prior = previous.entries[ref];
      entries[ref] = prior?.sha256 === sha256 ? prior : { changed, sha256 };
    }

    const sha256 = hash16(
      hash,
      JSON.stringify(ids.map((modelId) => [modelId, entries[`${providerId}/${modelId}`]!.sha256])),
    );
    const prior = previous.providers[providerId];
    providerRows[providerId] = prior?.sha256 === sha256 ? prior : { changed, sha256 };
  }

  return {
    schema: 1,
    providers: Object.fromEntries(Object.keys(providerRows).sort(byCodeUnits).map((id) => [id, providerRows[id]!])) as Record<string, ChangedItem>,
    entries: Object.fromEntries(Object.keys(entries).sort(byCodeUnits).map((ref) => [ref, entries[ref]!])) as Record<string, ChangedItem>,
  };
}

/** Stable, line-oriented JSON keeps routine source updates small in review. */
export function changedLedgerText(ledger: ChangedLedger): string {
  const section = (name: "providers" | "entries", last: boolean): string[] => {
    const rows = Object.keys(ledger[name]).sort(byCodeUnits);
    return [
      ` "${name}": {`,
      ...rows.map((key, index) => {
        const row = ledger[name][key]!;
        return `  ${JSON.stringify(key)}: {"changed":${JSON.stringify(row.changed)},"sha256":${JSON.stringify(row.sha256)}}${index === rows.length - 1 ? "" : ","}`;
      }),
      ` }${last ? "" : ","}`,
    ];
  };

  return [
    "{",
    ' "schema": 1,',
    ...section("providers", false),
    ...section("entries", true),
    "}",
    "",
  ].join("\n");
}
