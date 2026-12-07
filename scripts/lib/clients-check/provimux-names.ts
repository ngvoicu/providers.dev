// The Provimux column: what Provimux names (contract 2, docs/design/clients-read-as-is.md section 6). No values, only
// identity. Per entry, the entry the gateway expects on the made-up account of its provider for each model it lists
// under one of the entry's names, and what it adds to a request there.
import { splitRef, type Dataset, type Route } from "../reference-reader.ts";
import { differenceOf, NO_EXPECTED, type Cell, type Field, type Kind, type NOT_LISTED } from "./compare.ts";
import { SCRATCH_ACCOUNTS, type EntriesAnswer, type EntriesRow } from "./gateway.ts";

/** The entry the column is read for: the one entry the route's single account named; none for any other route. */
export function provimuxEntryOf(route: Route): string | null {
  if (route.kind !== "provimux" || route.accounts.length !== 1) return null;
  const [one] = route.accounts;
  return one?.answered.length === 1 ? (one.answered[0] ?? null) : null;
}

/** The names a gateway may list an entry under: its model id, and the id, aliases and variants of its listing row. */
export function gatewayNamesOf(data: Dataset, ref: string): Set<string> {
  const split = splitRef(ref);
  const names = new Set<string>(split ? [split.model] : []);
  const listing = (data.listings as Array<{ provider: string; models: Array<{ id: string; aliases?: string[]; variants?: string[]; entry: { provider: string; model: string } | null }> | null }>).find((one) => one.provider === split?.provider);
  for (const row of listing?.models ?? []) {
    if (row.entry?.provider !== split?.provider || row.entry?.model !== split?.model) continue;
    for (const name of [row.id, ...(row.aliases ?? []), ...(row.variants ?? [])]) names.add(name);
  }
  return names;
}

/** One gateway model the made-up account of the entry's provider serves under one of its names, and its row. */
export interface Contract2Row { model: string; row: EntriesRow }

/** The rows of the made-up account of `ref`'s provider for the models listed under its names; [] where it lists none. */
export function contract2Rows(data: Dataset, entries: EntriesAnswer, ref: string): Contract2Row[] {
  const provider = splitRef(ref)?.provider;
  const account = provider ? SCRATCH_ACCOUNTS[provider] : undefined;
  if (!account) return [];
  const names = gatewayNamesOf(data, ref);
  const rows: Contract2Row[] = [];
  for (const model of entries.data) {
    // A login's own prefix (devin/…) is the gateway's way of listing the name, not another name.
    const bare = model.id.startsWith(`${account.row.provider}/`) ? model.id.slice(account.row.provider.length + 1) : model.id;
    if (!names.has(model.id) && !names.has(bare)) continue;
    const row = (model.accounts ?? []).find((one) => one.provider === account.row.provider && one.kind === account.row.kind);
    if (row) rows.push({ model: model.id, row });
  }
  return rows;
}

/**
 * The entry types (the summary's type, as models.dev records it) whose requests Provimux may send with no model (xAI's
 * text-to-speech), with audio output, or as an image model to another host: their answers name no entry, so contract 2
 * states no expected entry for them on purpose (Provimux's provimuxModelMayGoUnnamed). With no answer they are
 * NO_EXPECTED, as on an account where the routing leaves a choice; an answer naming another entry still differs.
 */
export const UNNAMED_TYPES: ReadonlySet<string> = new Set(["speech", "audio", "image"]);

/** Summary of gateway account rows that report `adds: null` (unknown rewrite reach). */
export interface AddsNullSummary {
  rows: number;
  total_rows: number;
  sample: string[];
}

/** Count and sample every gateway model/account row where `adds === null` so unknown rewrites are never silently skipped. */
export function addsNullRows(entries: EntriesAnswer, maxSample = 10): AddsNullSummary {
  let rows = 0;
  let total_rows = 0;
  const sample: string[] = [];
  for (const model of entries.data) {
    for (const account of model.accounts ?? []) {
      total_rows += 1;
      if (account.adds !== null) continue;
      rows += 1;
      if (sample.length < maxSample) {
        const label = account.account ? `${account.provider}:${account.kind}:${account.account}` : `${account.provider}:${account.kind}`;
        sample.push(`${model.id} (${label})`);
      }
    }
  }
  return { rows, total_rows, sample };
}

/** A difference of the contract-2 column, before the route's group and id are put on it. */
export interface Contract2Difference { kind: Exclude<Kind, "not held" | typeof NOT_LISTED>; case: string; field: Field; expected: Cell; got: Cell }

/**
 * Contract 2 for one entry: on each row, the entry it names against the entry providers.dev says serves (the route's
 * own), as R2 reads a row: the entries its answers named, else the one it expects. An answer that named another entry
 * differs, one that named none is missing. With no answer: an expected entry that is another differs; none at all is
 * NO_EXPECTED on an account where the routing leaves a choice (D2, not failing), or for an entry of a request kind whose
 * answer names no entry (UNNAMED_TYPES), else missing. Then each value the
 * row adds against the options the entry's control publishes (R5): a value the entry has no control for is guessed,
 * one no option of the control has differs.
 */
export function contract2Differences(data: Dataset, ref: string, rows: Contract2Row[], choice = false): Contract2Difference[] {
  const summary = (data.summaries as Array<{ ref: string; type?: string | null; request_controls?: { items: Array<{ id: string; options: Array<{ value: unknown }> | null }> } }>).find((one) => one.ref === ref);
  const out: Contract2Difference[] = [];
  // Provimux states no expected entry, by design, where the request may leave with no model or for another host.
  if (UNNAMED_TYPES.has(summary?.type ?? "")) choice = true;
  for (const { model, row } of rows) {
    const label = `as ${model}`;
    const answered = (row.answered ?? []).map((one) => one.entry);
    if (answered.length > 0) {
      for (const entry of answered) {
        const kind = differenceOf(ref, entry);
        if (kind) out.push({ kind, case: `${label}, answered`, field: "entry", expected: ref, got: entry });
      }
    } else if ((row.expected ?? null) === null) {
      out.push({ kind: choice ? NO_EXPECTED : "missing", case: label, field: "entry", expected: ref, got: null });
    } else {
      const kind = differenceOf(ref, row.expected ?? null);
      if (kind) out.push({ kind, case: label, field: "entry", expected: ref, got: row.expected ?? null });
    }
    for (const [control, value] of Object.entries(row.adds ?? {})) {
      const item = summary?.request_controls?.items.find((one) => one.id === control);
      const options = (item?.options ?? []).filter((one) => one.value !== null).map((one) => String(one.value));
      if (!item || options.length === 0) out.push({ kind: "guessed", case: label, field: `adds.${control}`, expected: null, got: value });
      else if (!options.includes(value)) out.push({ kind: "differs", case: label, field: `adds.${control}`, expected: options, got: value });
    }
  }
  return out;
}
