// The two Provimux columns (docs/design/clients-read-as-is.md, section 6).
//
// Contract 1 (frozen, D8): the figures the scratch gateway holds for the entry a route's answers named, read for one
// situation: each key against the field section 1 names for it, and rely_on_s against R6. A figure has no price per
// service tier, so a request that names one is not compared on its price. Its known differences are marked frozen
// while contract 1 is (contract1Frozen).
//
// Contract 2: no values, only identity. Per entry, the entry the gateway expects on the made-up account of its
// provider for each model it lists under one of the entry's names, and what it adds to a request there.
import { askedLifetime, splitRef, type Dataset, type Route, type Situation } from "../../../src/core/reading.ts";
import { differenceOf, NO_EXPECTED, type Cell, type ColumnValues, type Field, type FROZEN, type Kind, type NOT_LISTED } from "./compare.ts";
import { SCRATCH_ACCOUNTS, type EntriesAnswer, type EntriesRow, type Figures, type FiguresEntry } from "./gateway.ts";

/** The entry the column is read for: the one entry the route's single account named; none for any other route. */
export function provimuxEntryOf(route: Route): string | null {
  if (route.kind !== "provimux" || route.accounts.length !== 1) return null;
  const [one] = route.accounts;
  return one?.answered.length === 1 ? (one.answered[0] ?? null) : null;
}

function cacheWrite(entry: FiguresEntry, asked: ReturnType<typeof askedLifetime>, tierWrite: number | null): number | null {
  if (!asked.selected) return null;
  if (tierWrite !== null) return tierWrite;
  const writes = entry.price.cache_write;
  if (asked.value === null) {
    const unkeyed = writes.find((one) => one.lifetime_s === null);
    if (unkeyed) return unkeyed.price;
    return [...writes].sort((a, b) => (a.lifetime_s as number) - (b.lifetime_s as number))[0]?.price ?? null;
  }
  const hit = writes.find((one) => asked.retention_s !== null && one.lifetime_s === asked.retention_s);
  if (hit) return hit.price;
  return writes.every((one) => one.lifetime_s === null) ? (writes[0]?.price ?? null) : null;
}

/** The column's values for a route in a situation; "not held" where the gateway holds no figures for its entry. */
export function provimuxValues(data: Dataset, figures: Figures, route: Route, situation: Situation): ColumnValues | "not held" {
  const ref = provimuxEntryOf(route);
  if (!ref || route.kind !== "provimux") throw new Error("the Provimux column is read for one named entry");
  const entry = Object.hasOwn(figures.entries, ref) ? figures.entries[ref] : undefined;
  if (!entry) return "not held";
  const summary = (data.summaries as Array<{ ref: string }>).find((one) => one.ref === ref);
  const asked = askedLifetime(summary, situation, route.accounts[0]?.adds ?? {});
  const profile = asked.profile ?? "short";
  const values: ColumnValues["values"] = {
    access: entry.access,
    billing: entry.price.billing,
    price_from: entry.price.reference,
    window: entry.input_window.tokens,
    max_output: entry.max_output.tokens,
    lifetime_s: entry.cache[profile].rely_on_s,
  };
  if (situation.service_tier === null) {
    let { input, output, cache_read } = entry.price;
    let tierWrite: number | null = null;
    for (const tier of [...entry.price.tiers].sort((a, b) => a.input_tokens_above - b.input_tokens_above)) {
      if (!(situation.input_tokens > tier.input_tokens_above)) break;
      input = tier.input ?? input;
      output = tier.output ?? output;
      cache_read = tier.cache_read ?? cache_read;
      tierWrite = tier.cache_write ?? tierWrite;
    }
    Object.assign(values, { "price.input": input, "price.output": output, "price.cache_read": cache_read, "price.cache_write": cacheWrite(entry, asked, tierWrite) });
  }
  return { values, notReached: [] };
}

// ---- contract 1's frozen differences (D8)

/** The Provimux release contract 1 is counted frozen from, and for how many releases after it. */
export const FROZEN_FROM = "v8.1.8-pmx.3";
export const FROZEN_RELEASES = 2;

/** A Provimux release's version, as its tag or `git describe` gives it ("v8.1.8-pmx.3", "v8.1.8-pmx.3-3-gdf85d5157"): its numbers, or null. */
export function pmxVersion(version: string | null): number[] | null {
  const match = version?.match(/^v?(\d+)\.(\d+)\.(\d+)-pmx\.(\d+)(?:-\d+-g[0-9a-f]+)?$/);
  return match ? match.slice(1).map(Number) : null;
}

const compareVersions = (a: number[], b: number[]) => {
  for (let i = 0; i < 4; i++) if (a[i] !== b[i]) return (a[i] as number) - (b[i] as number);
  return 0;
};

/**
 * Whether contract 1's known differences are counted as frozen for this gateway: while it serves contract 1, and is
 * at most FROZEN_RELEASES Provimux releases after FROZEN_FROM. A release is a tag `v<x.y.z>-pmx.<n>`: those of the
 * Provimux checkout (`releaseTags`) and the gateway's own, and each implies the releases before it on the same base
 * (pmx.6 implies pmx.1 to pmx.5). A build between two releases counts as the release before it. A version that is no
 * Provimux release's, or a gateway without contract 1: not frozen, so they fail again.
 */
export function contract1Frozen(version: string | null, releaseTags: string[], contract: number | null): { frozen: boolean; why: string } {
  if (contract !== 1) return { frozen: false, why: "the gateway serves contract 1 no more" };
  const own = pmxVersion(version);
  const from = pmxVersion(FROZEN_FROM) as number[];
  if (!own) return { frozen: false, why: `the gateway's version (${version ?? "unknown"}) is no Provimux release's, so the releases since ${FROZEN_FROM} cannot be counted` };
  const releases = new Map<string, number[]>();
  for (const tag of [...releaseTags, version as string]) {
    const parsed = pmxVersion(tag);
    for (let n = 1; parsed && n <= (parsed[3] as number); n++) {
      const release = [...parsed.slice(0, 3), n];
      if (compareVersions(release, from) > 0 && compareVersions(release, own) <= 0) releases.set(release.join("."), release);
    }
  }
  const since = releases.size;
  return since <= FROZEN_RELEASES
    ? { frozen: true, why: `${since} release${since === 1 ? "" : "s"} after ${FROZEN_FROM}; frozen until ${FROZEN_RELEASES} releases after it, or until contract 1 is removed` }
    : { frozen: false, why: `${since} releases after ${FROZEN_FROM}: more than the ${FROZEN_RELEASES} contract 1 is frozen for` };
}

/**
 * The differences contract 1 keeps on purpose (the decisions of 2026-12-01): its lifetime (rely_on_s, its own rule, not
 * R6), its billing kinds, its prices above a prompt size (its tiers), and its prices at a dated price change (it has no
 * dated prices: a figure is the price when it was fetched), and its prices before an introductory price's list_from
 * (it has no introductory price, which API 1.21.0 added on 2026-12-01: `introductory`, from introductoryInEffect).
 */
export function isFrozenDifference(field: Field | null, caseLabel: string, introductory = false): boolean {
  if (field === "lifetime_s" || field === "billing") return true;
  return field !== null && field.startsWith("price.") && (introductory || caseLabel.startsWith("input > ") || caseLabel.startsWith("at "));
}

/** Whether one of `refs` has an introductory price (pricing.introductory) still in effect at `at`: before its list_from (R4). */
export function introductoryInEffect(data: Dataset, refs: readonly string[], at: string): boolean {
  const summaries = data.summaries as Array<{ ref: string; pricing?: { introductory?: { list_from: string } | null } }>;
  return summaries.some((one) => refs.includes(one.ref) && !!one.pricing?.introductory && Date.parse(at) < Date.parse(`${one.pricing.introductory.list_from}T00:00:00Z`));
}

// ---- contract 2: the entry Provimux names or expects, and what it adds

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

/** A difference of the contract-2 column, before the route's group and id are put on it. */
export interface Contract2Difference { kind: Exclude<Kind, "not held" | "not reached" | typeof FROZEN | typeof NOT_LISTED>; case: string; field: Field; expected: Cell; got: Cell }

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
