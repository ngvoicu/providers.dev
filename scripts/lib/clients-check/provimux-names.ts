// The Provimux column: what Provimux names on each account (gateway protocol 3, or a contract-2 list of a gateway older
// than it; docs/design/clients-read-as-is.md section 6). No values, only identity. Per entry, the entry the gateway
// names on the made-up account of its provider for each model it lists under one of the entry's names, and what it
// adds to a request there; then the rows of the made-up accounts no route reads, by what they name.
import { splitRef, type Dataset, type Route } from "../reference-reader.ts";
import { differenceOf, NO_EXPECTED, type Cell, type Field, type Kind, type NOT_LISTED } from "./compare.ts";
import { SCRATCH_ACCOUNTS } from "./gateway-fixtures.ts";
import type { GatewayAnswers, GatewayList, GatewayRow } from "./gateway-protocol.ts";
import type { Group } from "./routes.ts";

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

/** One row of the made-up account of an entry's provider, on a gateway model listed under one of the entry's names. */
export interface RowOf { model: string; row: GatewayRow }

/**
 * Every row of the made-up account of `ref`'s provider (its provider and kind, nobody else's) on the models listed under
 * the entry's names; [] where it lists none. All of them: a second row of the one account is compared too.
 */
export function gatewayRows(data: Dataset, list: GatewayList, ref: string): RowOf[] {
  const provider = splitRef(ref)?.provider;
  const account = provider ? SCRATCH_ACCOUNTS[provider] : undefined;
  if (!account) return [];
  const names = gatewayNamesOf(data, ref);
  const rows: RowOf[] = [];
  for (const model of list.data) {
    // A login's own prefix (devin/…) is the gateway's way of listing the name, not another name.
    const bare = model.id.startsWith(`${account.row.provider}/`) ? model.id.slice(account.row.provider.length + 1) : model.id;
    if (!names.has(model.id) && !names.has(bare)) continue;
    for (const row of model.accounts) if (row.provider === account.row.provider && row.kind === account.row.kind) rows.push({ model: model.id, row });
  }
  return rows;
}

/**
 * The entry types (the summary's type, as models.dev records it) whose requests Provimux may send with no model (xAI's
 * text-to-speech), with audio output, or as an image model to another host: their answers name no entry, so the
 * gateway states no expected entry for them on purpose (Provimux's provimuxModelMayGoUnnamed). With no answer they are
 * NO_EXPECTED, as on an account where the routing leaves a choice; an answer naming another entry still differs.
 */
export const UNNAMED_TYPES: ReadonlySet<string> = new Set(["speech", "audio", "image"]);

/** Summary of gateway account rows that report `adds: null` (unknown rewrite reach). */
export interface AddsNullSummary {
  rows: number;
  total_rows: number;
  sample: string[];
}

/** Count and sample every row whose forecast says `adds: null`, so unknown rewrites are never silently skipped. */
export function addsNullRows(list: GatewayList, maxSample = 10): AddsNullSummary {
  let rows = 0;
  let total_rows = 0;
  const sample: string[] = [];
  for (const model of list.data) {
    for (const account of model.accounts) {
      total_rows += 1;
      if (account.forecast === null || account.forecast.adds !== null) continue;
      rows += 1;
      if (sample.length < maxSample) {
        const label = account.forecast.account ? `${account.provider}:${account.kind}:${account.forecast.account}` : `${account.provider}:${account.kind}`;
        sample.push(`${model.id} (${label})`);
      }
    }
  }
  return { rows, total_rows, sample };
}

/** The rows of a list: all, those whose forecast the gateway withholds (null), and those whose forecast cannot be read. */
export interface RowCounts { total: number; forecast_null: number; unreadable: number }

export function rowCounts(list: GatewayList): RowCounts {
  const rows = list.data.flatMap((model) => model.accounts);
  return { total: rows.length, forecast_null: rows.filter((row) => row.forecast === null && !row.problem).length, unreadable: rows.filter((row) => row.problem).length };
}

/**
 * Each made-up account is one account: its rows carry one marker, and no other account's row carries it. Per row whose
 * marker breaks that (another account's forecast, or one of two), why; none where each row is its own account's.
 */
export function accountMarkerProblems(list: GatewayList): Map<GatewayRow, string> {
  const who = (row: GatewayRow) => `${row.provider}:${row.kind}`;
  const markers = new Map<string, Set<string>>();
  const owners = new Map<string, Set<string>>();
  for (const model of list.data) {
    for (const row of model.accounts) {
      const marker = row.forecast?.account;
      if (!marker) continue;
      markers.set(who(row), (markers.get(who(row)) ?? new Set<string>()).add(marker));
      owners.set(marker, (owners.get(marker) ?? new Set<string>()).add(who(row)));
    }
  }
  const problems = new Map<GatewayRow, string>();
  for (const model of list.data) {
    for (const row of model.accounts) {
      const marker = row.forecast?.account;
      if (!marker) continue;
      const others = [...(owners.get(marker) ?? [])].filter((one) => one !== who(row));
      const count = markers.get(who(row))?.size ?? 0;
      if (others.length > 0) problems.set(row, `marker ${marker}, also on ${others.join(", ")}`);
      else if (count > 1) problems.set(row, `marker ${marker}, one of ${count} on ${who(row)}`);
    }
  }
  return problems;
}

/** A difference of the column, before the route's group and id are put on it. */
export interface GatewayDifference { kind: Exclude<Kind, "not held" | typeof NOT_LISTED>; case: string; field: Field; expected: Cell; got: Cell }

/**
 * For one entry: on each row, the entry it names against the entry providers.dev says serves (the route's own), as R2
 * reads a row: the entries its answers named, else the one it expects. An answer that named another entry differs, one
 * that named none is missing. With no answer: an expected entry that is another differs; none at all is NO_EXPECTED on
 * an account where the routing leaves a choice (D2, not failing), or for an entry of a request kind whose answer names
 * no entry (UNNAMED_TYPES), else missing. A row with no forecast (withheld, or one that cannot be read) is missing on any
 * account: nothing is stated, so nothing is read into it. A row whose marker is another account's, or one of two,
 * differs. Then each value the row adds against the options the entry's control publishes (R5): a value the entry has
 * no control for is guessed, one no option of the control has differs.
 */
export function gatewayDifferences(data: Dataset, ref: string, rows: RowOf[], choice = false, markers: ReadonlyMap<GatewayRow, string> = new Map()): GatewayDifference[] {
  const summary = (data.summaries as Array<{ ref: string; type?: string | null; request_controls?: { items: Array<{ id: string; options: Array<{ value: unknown }> | null }> } }>).find((one) => one.ref === ref);
  const out: GatewayDifference[] = [];
  // Provimux states no expected entry, by design, where the request may leave with no model or for another host.
  if (UNNAMED_TYPES.has(summary?.type ?? "")) choice = true;
  for (const { model, row } of rows) {
    const label = `as ${model}`;
    const marker = markers.get(row);
    if (marker) out.push({ kind: "differs", case: label, field: "account", expected: `${row.provider}:${row.kind}, one account`, got: marker });
    const forecast = row.forecast;
    if (forecast === null) {
      out.push({ kind: "missing", case: `${label}, ${row.problem ? `forecast unreadable: ${row.problem}` : "forecast withheld"}`, field: "entry", expected: ref, got: null });
      continue;
    }
    if (forecast.answered.length > 0) {
      for (const entry of forecast.answered) {
        const kind = differenceOf(ref, entry);
        if (kind) out.push({ kind, case: `${label}, answered`, field: "entry", expected: ref, got: entry });
      }
    } else if (forecast.expected === null) {
      out.push({ kind: choice ? NO_EXPECTED : "missing", case: label, field: "entry", expected: ref, got: null });
    } else {
      const kind = differenceOf(ref, forecast.expected);
      if (kind) out.push({ kind, case: label, field: "entry", expected: ref, got: forecast.expected });
    }
    for (const [control, value] of Object.entries(forecast.adds ?? {})) {
      const item = summary?.request_controls?.items.find((one) => one.id === control);
      const options = (item?.options ?? []).filter((one) => one.value !== null).map((one) => String(one.value));
      if (!item || options.length === 0) out.push({ kind: "guessed", case: label, field: `adds.${control}`, expected: null, got: value });
      else if (!options.includes(value)) out.push({ kind: "differs", case: label, field: `adds.${control}`, expected: options, got: value });
    }
  }
  return out;
}

/** The rows of the made-up accounts no route reads, by what they name. */
export interface UnroutedSummary {
  rows: number;
  /** Named an entry of a provider other than the account's: each fails, as a `differs` line. */
  other_provider: number;
  /** Named an entry of the account's own provider that providers.dev does not publish: no value is read for it (unknown). */
  unpublished: number;
  /** Named a published entry of the account's own provider, under a name providers.dev does not give it. */
  published: number;
  /** Named no entry: no answer and none expected, or no forecast. */
  none: number;
  /** Each of the unpublished: the model, the account, and the entry it names. */
  unpublished_rows: string[];
}
export interface UnroutedDifference extends GatewayDifference { group: Group; route: string }

/**
 * The rows of the made-up accounts of `providers` that no route read (`read`): a gateway's alias, an older model, a
 * name providers.dev gives no entry. None is a published entry's to compare, but an account names only entries of its
 * own provider: a row that names another provider's entry (a login's alias named as the key's entry, with the key's
 * price) differs. One that names an unpublished entry of its own provider is counted and shown, not failed: providers.dev
 * publishes nothing for it, so a client has nothing to read there, and the check reads nothing into it either.
 */
export function unroutedRows(data: Dataset, list: GatewayList, read: ReadonlySet<GatewayRow>, providers: ReadonlySet<string>): { summary: UnroutedSummary; differences: UnroutedDifference[] } {
  const published = new Set((data.summaries as Array<{ ref: string }>).map((one) => one.ref));
  const ownerOf = new Map<string, string>();
  for (const [provider, account] of Object.entries(SCRATCH_ACCOUNTS)) if (providers.has(provider)) ownerOf.set(`${account.row.provider}\0${account.row.kind}`, provider);
  const summary: UnroutedSummary = { rows: 0, other_provider: 0, unpublished: 0, published: 0, none: 0, unpublished_rows: [] };
  const differences: UnroutedDifference[] = [];
  for (const model of list.data) {
    for (const row of model.accounts) {
      const provider = ownerOf.get(`${row.provider}\0${row.kind}`);
      if (provider === undefined || read.has(row)) continue;
      const account = SCRATCH_ACCOUNTS[provider]!;
      summary.rows += 1;
      const answered = row.forecast?.answered ?? [];
      const refs = (answered.length > 0 ? answered : [row.forecast?.expected ?? null]).filter((one): one is string => one !== null);
      const others = refs.filter((ref) => splitRef(ref)?.provider !== provider);
      const unpublished = refs.filter((ref) => !others.includes(ref) && !published.has(ref));
      if (refs.length === 0) summary.none += 1;
      else if (others.length > 0) {
        summary.other_provider += 1;
        const route = `${model.id} on the ${provider} ${account.login ? "login" : "key"}, read by no route`;
        for (const ref of others) differences.push({ kind: "differs", group: account.login ? "provimux_login" : "provimux_key", route, case: `as ${model.id}${answered.length > 0 ? ", answered" : ""}`, field: "entry", expected: `${provider}/…`, got: ref });
      } else if (unpublished.length > 0) {
        summary.unpublished += 1;
        summary.unpublished_rows.push(`${model.id} on ${row.provider}:${row.kind} names ${unpublished.join(", ")}`);
      } else summary.published += 1;
    }
  }
  return { summary, differences };
}

/**
 * The state of the column. Compared; not read (no gateway given: a run of metadata only, deliberately); unavailable (a
 * gateway given that served no list); empty (a list, but no account row in it, no Provimux route in scope, or no row
 * any route in scope read). A gateway given whose column is unavailable or empty fails the run: it compared nothing.
 */
export type ColumnState = "compared" | "not read" | "unavailable" | "empty";

export function provimuxColumn(gateway: GatewayAnswers | null, scope: { routes: number; rowsRead: number }): { state: ColumnState; reason: string | null; fails: boolean } {
  if (!gateway) return { state: "not read", reason: "no gateway given (--provimux or --gateway-answers): metadata only", fails: false };
  if (!gateway.list) return { state: "unavailable", reason: gateway.unavailable ?? "the gateway served no list", fails: true };
  if (!gateway.list.data.some((model) => model.accounts.length > 0)) return { state: "empty", reason: "the gateway's list has no account row", fails: true };
  if (scope.routes === 0) return { state: "empty", reason: "no Provimux route in scope", fails: true };
  if (scope.rowsRead === 0) return { state: "empty", reason: "no Provimux route in scope found a row of its account", fails: true };
  return { state: "compared", reason: null, fails: false };
}
