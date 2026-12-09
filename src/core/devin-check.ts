// The check of providers.dev's Devin prices against Devin's own models page (the owner's decision, 2026-11-30): the page
// is a check, never a source. providers.dev's hand-checked Devin data (data/authored/providers/devin.yaml,
// data/authored/overrides/devin.yaml) is the only thing published; every build reads the page (scripts/devin-check.ts),
// compares it with the Devin entries just built, and saves a compact verification snapshot
// (data/sources/devin-page-check.json) with per-entry fingerprints of providers.dev's checked prices for /docs/proof/.
// The result is one of:
// - matches: every entry priced from the page has, on the page, the same list amounts on every reasoning level, the
//   same long-context rates on every level, its Fast rows the known multiple of it, and its name; and the page prices
//   no model providers.dev neither publishes nor knows it leaves out;
// - differences: one line each, naming the exact change ("Kimi K2.7 input: page $1.05, providers.dev $0.95");
// - unreadable: the page, or a note of it, holds something the reader cannot account for (one line each).
// Anything the reader is not sure of is unreadable, never a match. Nothing here changes what is published: a fix is a
// change of the authored data by hand.
//
// What the check knows beyond what is published is in data/authored/devin-page-check.yaml (`DevinCheckFile`): the Fast
// factor (providers.dev publishes no Fast price), the page's names of the entries whose published name is another on
// purpose, and the models the page prices that providers.dev does not publish.
import { z } from "zod";
import { COLUMN, DEVIN_PAGE_URL, dollarsOf, isPermanentFreeDirectList, LIST_PRICE_SENTENCES, longFamilyOf, METERS, modelOfRow, money, nameOfLabel, readDevinModels, readNote, stated, tokensOf, type DevinPage, type DevinPageModel, type DevinRow, type Meter } from "./devin-page.ts";

export const DevinCheckFile = z.strictObject({
  /** Every Fast row (another id per level, ending -fast or -priority) of these entries' models is `factor` times its level's row. */
  fast: z.strictObject({ factor: z.number().positive(), models: z.array(z.string().min(1)) }),
  /** Entry id -> the page's name of it, checked by hand, where providers.dev publishes another name (or none). */
  names: z.record(z.string().min(1), z.string().min(1)),
  /** Price table quotes used only by this check. */
  historical_pricing: z.record(z.string().min(1), z.string().min(1)).optional(),
  /** Models the page prices that providers.dev does not publish, with why. */
  not_published: z.array(z.strictObject({ ids: z.array(z.string().min(1)).min(1), reason: z.string().min(1) })),
});
export type DevinCheckFile = z.infer<typeof DevinCheckFile>;

/** A Devin entry as built (data/published/site/data/provider-models/devin.json): the parts the check reads. */
export const PublishedDevinEntry = z.looseObject({
  id: z.string(),
  name: z.string(),
  providers_dev: z.looseObject({
    pricing: z
      .looseObject({
        billing: z.string(),
        rules: z.array(z.looseObject({ id: z.string(), when: z.unknown(), meter: z.string(), operation: z.string(), amount: z.number().nullable(), currency: z.string().nullable(), unit: z.looseObject({ name: z.string(), quantity: z.number() }).nullable() })).nullable(),
        conditions: z.array(z.unknown()).optional(),
        unparsed: z.array(z.looseObject({ path: z.string(), value: z.unknown() })),
        evidence: z.array(z.looseObject({ url: z.string().nullable().optional(), note: z.string().nullable().optional() })),
      })
      .nullable(),
  }),
});
export type PublishedDevinEntry = z.infer<typeof PublishedDevinEntry>;

export interface DevinCheckResult {
  status: "matches" | "differences" | "unreadable";
  /** What the reader cannot account for, one line each. Any line makes the result unreadable. */
  unreadable: string[];
  /** The differences, one line each. */
  differences: string[];
  /** The entries priced from the page that were compared. */
  checked: number;
  /** The page's "as of" date, where it was read. */
  as_of: string | null;
}

/** Days before an unchanged live Devin price check re-dates its snapshot (mirrors `DOCS_CONFIRM_INTERVAL_DAYS`). */
export const DEVIN_CONFIRM_INTERVAL_DAYS = 7;

const isIsoCalendarDay = (day: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(day) && new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) === day;

const IsoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isIsoCalendarDay, "must be a valid calendar date (YYYY-MM-DD)");
const NullableRate = z.number().finite().nonnegative().nullable();
const DevinEntryId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/);

export const DevinLongContextFingerprint = z.strictObject({
  threshold: z.number().int().positive(),
  input: NullableRate,
  output: NullableRate,
  cache_read: NullableRate,
  cache_write: NullableRate,
});
export type DevinLongContextFingerprint = z.infer<typeof DevinLongContextFingerprint>;

/** Canonical fingerprint of providers.dev's published rates that matched Devin's models page. */
export const DevinPriceFingerprint = z.strictObject({
  input: NullableRate,
  output: NullableRate,
  cache_read: NullableRate,
  cache_write: NullableRate,
  long_context: DevinLongContextFingerprint.nullable(),
});
export type DevinPriceFingerprint = z.infer<typeof DevinPriceFingerprint>;

/** One difference reported by `checkDevinDetailed`, scoped to an entry id when entry-specific (`null` = page-level). */
export const DevinEntryDifference = z.strictObject({
  entry_id: DevinEntryId.nullable(),
  message: z.string().min(1),
});
export type DevinEntryDifference = z.infer<typeof DevinEntryDifference>;

/**
 * Validated verification snapshot saved to `data/sources/devin-page-check.json`.
 * Records verification outcome and fingerprints of providers.dev's own checked prices (never raw scraped page rows).
 */
export const DevinPageCheckSnapshot = z
  .strictObject({
    schema: z.literal(1),
    status: z.enum(["matches", "differs", "unreadable"]),
    checked_at: IsoDay,
    source_url: z.url().regex(/^https?:\/\//i, "must use http(s) scheme"),
    as_of: IsoDay.nullable(),
    checked: z.number().int().nonnegative(),
    matched_ids: z.array(DevinEntryId),
    matched_prices: z.record(DevinEntryId, DevinPriceFingerprint),
    differences: z.array(DevinEntryDifference),
  })
  .superRefine((snap, ctx) => {
    const sortedIds = [...new Set(snap.matched_ids)].sort();
    if (sortedIds.length !== snap.matched_ids.length || snap.matched_ids.some((id, index) => id !== sortedIds[index])) {
      ctx.addIssue({ code: "custom", path: ["matched_ids"], message: "matched_ids must be sorted and unique" });
    }
    const keys = Object.keys(snap.matched_prices).sort();
    if (keys.length !== sortedIds.length || keys.some((key, index) => key !== sortedIds[index])) {
      ctx.addIssue({ code: "custom", path: ["matched_prices"], message: "matched_prices keys must match matched_ids exactly" });
    }
    if (snap.checked < snap.matched_ids.length) {
      ctx.addIssue({ code: "custom", path: ["checked"], message: "checked must be at least matched_ids.length" });
    }
    if (snap.status === "matches" && snap.differences.length > 0) {
      ctx.addIssue({ code: "custom", path: ["differences"], message: "matches snapshot cannot contain differences" });
    }
    if (snap.status === "differs" && snap.differences.length === 0) {
      ctx.addIssue({ code: "custom", path: ["differences"], message: "differs snapshot must contain at least one difference" });
    }
    if (snap.status === "unreadable" && snap.matched_ids.length > 0) {
      ctx.addIssue({ code: "custom", path: ["matched_ids"], message: "unreadable snapshot cannot contain matched_ids" });
    }
    if (snap.status === "unreadable" && snap.differences.length > 0) {
      ctx.addIssue({ code: "custom", path: ["differences"], message: "unreadable snapshot cannot contain differences" });
    }
    for (const diff of snap.differences) {
      if (diff.entry_id !== null && Object.hasOwn(snap.matched_prices, diff.entry_id)) {
        ctx.addIssue({ code: "custom", path: ["matched_prices", diff.entry_id], message: "entry cannot appear in both matched_prices and differences" });
      }
    }
  });
export type DevinPageCheckSnapshot = z.infer<typeof DevinPageCheckSnapshot>;

export interface DetailedDevinCheckResult {
  result: DevinCheckResult;
  matched_ids: string[];
  matched_prices: Record<string, DevinPriceFingerprint>;
  entry_differences: DevinEntryDifference[];
}

/** Whole UTC calendar days from `earlier` to `later` (`YYYY-MM-DD`). */
export function devinDaysBetween(earlier: string, later: string): number {
  const toUtcMs = (iso: string): number => {
    const [year, month, day] = iso.split("-").map(Number) as [number, number, number];
    return Date.UTC(year, month - 1, day);
  };
  return Math.round((toUtcMs(later) - toUtcMs(earlier)) / 86_400_000);
}

/** Normalize a rate to the same 12-digit precision used during comparison (avoiding `-0`). */
export function normalizeDevinRate(amount: number | null): number | null {
  if (amount === null) return null;
  const rounded = Number(amount.toPrecision(12));
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** True when two canonical Devin price fingerprints represent the exact same standard and long-context rates. */
export function sameDevinPriceFingerprint(a: DevinPriceFingerprint, b: DevinPriceFingerprint): boolean {
  const sameLongFp =
    a.long_context === null || b.long_context === null
      ? a.long_context === b.long_context
      : a.long_context.threshold === b.long_context.threshold &&
        same(a.long_context.input, b.long_context.input) &&
        same(a.long_context.output, b.long_context.output) &&
        same(a.long_context.cache_read, b.long_context.cache_read) &&
        same(a.long_context.cache_write, b.long_context.cache_write);
  return (
    same(a.input, b.input) &&
    same(a.output, b.output) &&
    same(a.cache_read, b.cache_read) &&
    same(a.cache_write, b.cache_write) &&
    sameLongFp
  );
}

function makeDevinPriceFingerprint(amounts: Amounts, long: Long | null): DevinPriceFingerprint {
  return {
    input: normalizeDevinRate(amounts.input),
    output: normalizeDevinRate(amounts.output),
    cache_read: normalizeDevinRate(amounts.cache_read),
    cache_write: normalizeDevinRate(amounts.cache_write),
    long_context:
      long === null
        ? null
        : {
            threshold: long.threshold,
            input: normalizeDevinRate(long.rates.input),
            output: normalizeDevinRate(long.rates.output),
            cache_read: normalizeDevinRate(long.rates.cache_read),
            cache_write: normalizeDevinRate(long.rates.cache_write),
          },
  };
}

/** Convert a detailed Devin check outcome and UTC day (`YYYY-MM-DD`) into a schema-validated snapshot. */
export function toDevinPageCheckSnapshot(detailed: DetailedDevinCheckResult, checkedAt: string): DevinPageCheckSnapshot {
  const { result } = detailed;
  if (result.status === "unreadable") {
    return DevinPageCheckSnapshot.parse({
      schema: 1,
      status: "unreadable",
      checked_at: checkedAt,
      source_url: DEVIN_PAGE_URL,
      as_of: result.as_of,
      checked: result.checked,
      matched_ids: [],
      matched_prices: {},
      differences: [],
    });
  }
  const matchedIds = [...detailed.matched_ids].sort();
  const matchedPrices: Record<string, DevinPriceFingerprint> = {};
  for (const id of matchedIds) matchedPrices[id] = detailed.matched_prices[id]!;
  return DevinPageCheckSnapshot.parse({
    schema: 1,
    status: result.status === "differences" ? "differs" : "matches",
    checked_at: checkedAt,
    source_url: DEVIN_PAGE_URL,
    as_of: result.as_of,
    checked: result.checked,
    matched_ids: matchedIds,
    matched_prices: matchedPrices,
    differences: detailed.entry_differences.map((item) => ({ entry_id: item.entry_id, message: item.message })),
  });
}

function canonicalSnapshotBody(snapshot: DevinPageCheckSnapshot): string {
  const matchedPrices: Record<string, DevinPriceFingerprint> = {};
  for (const id of Object.keys(snapshot.matched_prices).sort()) matchedPrices[id] = snapshot.matched_prices[id]!;
  return JSON.stringify({
    schema: snapshot.schema,
    status: snapshot.status,
    source_url: snapshot.source_url,
    as_of: snapshot.as_of,
    checked: snapshot.checked,
    matched_ids: [...snapshot.matched_ids].sort(),
    matched_prices: matchedPrices,
    differences: snapshot.differences,
  });
}

/**
 * Merge a freshly generated Devin verification snapshot with the previously stored one:
 * - Preserves `previous` untouched when `fresh.status === "unreadable"` so transient fetch glitches do not erase
 *   either a fresh confirmation or an active `differs` finding.
 * - Immediately replaces `previous` when status, `as_of`, checked count, matched fingerprints, or differences change.
 * - Avoids date-only churn for identical `matches` or `differs` results within `intervalDays` (default 7 days).
 */
export function mergeDevinCheckSnapshot(
  previous: DevinPageCheckSnapshot | undefined,
  fresh: DevinPageCheckSnapshot,
  options: { force?: boolean; intervalDays?: number } = {},
): { snapshot: DevinPageCheckSnapshot | undefined; changed: boolean } {
  if (fresh.status === "unreadable") return { snapshot: previous, changed: false };
  const intervalDays = options.intervalDays ?? DEVIN_CONFIRM_INTERVAL_DAYS;
  if (previous !== undefined && !options.force && canonicalSnapshotBody(previous) === canonicalSnapshotBody(fresh)) {
    const age = devinDaysBetween(previous.checked_at, fresh.checked_at);
    if (age >= 0 && age < intervalDays) return { snapshot: previous, changed: false };
  }
  return { snapshot: fresh, changed: true };
}

type Amounts = Record<Meter, number | null>;
interface Long {
  threshold: number;
  rates: Amounts;
}

const same = (a: number | null, b: number | null): boolean => (a === null || b === null ? a === b : Number(a.toPrecision(12)) === Number(b.toPrecision(12)));
const shownAmount = (amount: number | null): string => (amount === null ? "no price" : amount === 0 ? "free" : money(amount));
const scaled = (amount: number | null, factor: number): number | null => (amount === null ? null : Number((amount * factor).toPrecision(12)));
const longText = (long: Long | null): string => (long === null ? "none" : `above ${long.threshold.toLocaleString("en-US")} tokens: ${METERS.map((meter) => `${COLUMN[meter]} ${shownAmount(long.rates[meter])}`).join(", ")}`);
const sameLong = (a: Long | null, b: Long | null): boolean => (a === null || b === null ? a === b : a.threshold === b.threshold && METERS.every((meter) => same(a.rates[meter], b.rates[meter])));
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const dayWords = (day: string): string => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}, ${day.slice(0, 4)}`;
const pageEvidence = (entry: PublishedDevinEntry): { note?: string | null | undefined }[] => (entry.providers_dev.pricing?.evidence ?? []).filter((item) => item.url === DEVIN_PAGE_URL);

type PublishedRule = NonNullable<NonNullable<PublishedDevinEntry["providers_dev"]["pricing"]>["rules"]>[number];

/** The size a rule's condition names where it is the size of the request alone (request.context_tokens above N): N. Else null. */
function tierSize(when: unknown): number | null {
  if (typeof when !== "object" || when === null) return null;
  const condition = when as { kind?: unknown; field?: unknown; op?: unknown; value?: unknown };
  return condition.kind === "predicate" && condition.field === "request.context_tokens" && condition.op === "gt" && typeof condition.value === "number" && Number.isSafeInteger(condition.value) ? condition.value : null;
}
/** A `set` rule of one text charge in US dollars per million tokens: its charge. Null: another kind of rule. */
const textRate = (rule: PublishedRule): Meter | null => {
  const meter = METERS.find((item) => `text.${item}` === rule.meter);
  return meter && rule.operation === "set" && rule.amount !== null && rule.currency === "USD" && rule.unit?.name === "token" && rule.unit.quantity === 1_000_000 ? meter : null;
};

/**
 * The list amounts providers.dev publishes: unconditional `set` rules per million tokens, one per text charge. The rules
 * on the size of the request are its long-context rates (`publishedLong`); any other condition is not compared.
 */
function publishedAmounts(entry: PublishedDevinEntry): Amounts | string {
  const pricing = entry.providers_dev.pricing;
  if ((pricing?.unparsed.length ?? 0) > 0) return "unparsed pricing entries";
  if ((pricing?.conditions?.length ?? 0) > 0) return "pricing conditions";
  const amounts: Amounts = { input: null, cache_read: null, cache_write: null, output: null };
  for (const rule of pricing?.rules ?? []) {
    if (rule.when !== null && tierSize(rule.when) !== null) continue;
    const meter = METERS.find((item) => `text.${item}` === rule.meter);
    if (!meter || rule.when !== null || rule.operation !== "set" || rule.amount === null || rule.currency !== "USD" || rule.unit?.name !== "token" || rule.unit.quantity !== 1_000_000) return `the rule ${rule.id}`;
    if (amounts[meter] !== null) return `two rules on ${rule.meter}`;
    amounts[meter] = rule.amount;
  }
  return amounts;
}

/**
 * The long-context rates providers.dev publishes: its `set` rules on the size of the request alone (request.context_tokens
 * above one size, one rule per text charge), with the page's footnote as its evidence quotes it ("† ..."). Null: it
 * publishes none. A string: what the check cannot read of them.
 */
function publishedLong(entry: PublishedDevinEntry): { footnote: string; long: Long } | null | string {
  const rules = (entry.providers_dev.pricing?.rules ?? []).filter((rule) => rule.when !== null && tierSize(rule.when) !== null);
  if (rules.length === 0) return null;
  const rates: Amounts = { input: null, cache_read: null, cache_write: null, output: null };
  const sizes = new Set(rules.map((rule) => tierSize(rule.when)));
  for (const rule of rules) {
    const meter = textRate(rule);
    if (!meter || sizes.size !== 1 || rates[meter] !== null) return "its long-context rates";
    rates[meter] = rule.amount;
  }
  const footnote = pageEvidence(entry).map((item) => /"(†[^"]*)"/.exec(item.note ?? "")?.[1]).find((text) => text !== undefined);
  if (!footnote) return "long-context rates whose evidence does not quote the page's footnote";
  return { footnote, long: { threshold: [...sizes][0]!, rates } };
}

/** The page's long-context rates of a row: null where it has none; a string where they are not plain figures. */
function pageLong(page: DevinPage, rowId: string): Long | null | string {
  const family = longFamilyOf(page, rowId);
  if (!family) return null;
  const rates = page.long_context.families[family];
  if (!rates) return `the long-context family "${family}" of ${rowId} has no rates`;
  const threshold = tokensOf(rates.threshold);
  const read: Amounts = { input: dollarsOf(rates.input), cache_read: dollarsOf(rates.cache_input), cache_write: rates.cache_write === null ? null : dollarsOf(rates.cache_write), output: dollarsOf(rates.output) };
  if (threshold === null || METERS.some((meter) => Number.isNaN(read[meter]))) return `the long-context rates of "${family}" are not plain figures: ${JSON.stringify(rates)}`;
  return { threshold, rates: read };
}

/**
 * One aspect compared on every row of a model: one line for the model where every row differs the same way, else one
 * line per row that differs.
 */
function across<T>(out: string[], subject: string, aspect: string, rows: readonly DevinRow[], page: (row: DevinRow) => T, ours: (row: DevinRow) => T, equal: (a: T, b: T) => boolean, show: (value: T) => string, oursShown: (row: DevinRow) => string = (row) => show(ours(row))): void {
  const off = rows.filter((row) => !equal(page(row), ours(row)));
  if (off.length === 0) return;
  const pageTexts = new Set(off.map((row) => show(page(row))));
  const ourTexts = new Set(off.map(oursShown));
  if (off.length === rows.length && pageTexts.size === 1 && ourTexts.size === 1) out.push(`${subject} ${aspect}: page ${show(page(off[0]!))}, providers.dev ${oursShown(off[0]!)}`);
  else for (const row of off) out.push(`${row.label} ${aspect}: page ${show(page(row))}, providers.dev ${oursShown(row)}`);
}

/**
 * The rows quoted in the published evidence, Self-serve tab only ("Claude Opus 5.5 High": $4.00 | $0.20 | $5.00 | $20.00),
 * with the amounts quoted: what was checked by hand.
 */
function quotedRows(quotes: readonly string[]): Map<string, Amounts> {
  const rows = new Map<string, Amounts>();
  const amount = (text: string): number | null => (text === "Free" ? 0 : text === "—" ? null : Number(text.slice(1).replace(/,/g, "")));
  for (const quote of quotes) {
    const selfServe = quote.split(/Enterprise \(ACUs\) tab/)[0]!;
    for (const match of selfServe.matchAll(/"([^"]+)"(?: \(model_uid [^)]+\))?: (Free|—|\$\d[\d,]*(?:\.\d+)?) \| (Free|—|\$\d[\d,]*(?:\.\d+)?) \| (Free|—|\$\d[\d,]*(?:\.\d+)?) \| (Free|—|\$\d[\d,]*(?:\.\d+)?)/g)) {
      rows.set(match[1]!, { input: amount(match[2]!), cache_read: amount(match[3]!), cache_write: amount(match[4]!), output: amount(match[5]!) });
    }
  }
  return rows;
}

/** The Self-serve notes quoted in the published evidence (`Self-serve tab note: "..."`, `Self-serve tab: "..."`). */
function quotedNotes(quotes: readonly string[]): string[] {
  return quotes.flatMap((quote) => [...quote.matchAll(/Self-serve tab(?: note)?: "([^"]*)"/g)].map((match) => match[1]!));
}

const firstRowLine = (model: DevinPageModel, free: readonly string[], freeIds: readonly string[]): string => {
  const row = model.rows[0]!;
  return METERS.map((meter) => `${COLUMN[meter]} ${shownAmount(stated(row, meter, free, freeIds))}`).join(", ");
};

/** The check, with per-entry match fingerprints and entry-scoped differences for snapshot persistence. */
export function checkDevinDetailed(input: { page: DevinPage | null; error?: string; published: Record<string, PublishedDevinEntry>; known: DevinCheckFile }): DetailedDevinCheckResult {
  const unreadable: string[] = [];
  const differences: string[] = [];
  const entryDifferences: DevinEntryDifference[] = [];
  const matchedIds: string[] = [];
  const matchedPrices: Record<string, DevinPriceFingerprint> = {};
  const finish = (checked: number, asOf: string | null): DetailedDevinCheckResult => ({
    result: { status: unreadable.length > 0 ? "unreadable" : differences.length > 0 ? "differences" : "matches", unreadable, differences, checked, as_of: asOf },
    matched_ids: matchedIds,
    matched_prices: matchedPrices,
    entry_differences: entryDifferences,
  });
  const addGlobalDiff = (line: string): void => {
    differences.push(line);
    entryDifferences.push({ entry_id: null, message: line });
  };
  if (!input.page) {
    unreadable.push(input.error ?? "the page could not be read");
    return finish(0, null);
  }
  const { page, known, published } = input;
  const selfServeTier = page.tabs.find((tab) => tab.id === "self-serve")?.tier;
  const free = page.free_prefixes;
  const freeIds = selfServeTier ? (page.free_ids_by_tier[selfServeTier] ?? []) : [];
  const { models, problems } = readDevinModels(page);
  unreadable.push(...problems);
  const priced = (model: DevinPageModel | undefined): model is DevinPageModel => model !== undefined && (model.note !== null || model.rows.some((row) => METERS.some((meter) => stated(row, meter, free, freeIds) !== null)));

  // The entries priced from the page: billed per use, with the page as evidence. Others (Muse Wonder: the lab's price as
  // a reference) are not compared, but the page starting to price one is a difference.
  const fromPage = Object.values(published)
    .filter((entry) => entry.providers_dev.pricing?.billing === "per_use" && pageEvidence(entry).length > 0)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const fromPageIds = new Set(fromPage.map((entry) => entry.id));

  const quotedDays = new Set(fromPage.flatMap((entry) => pageEvidence(entry).map((item) => /Pricing "as of ([A-Z][a-z]+ \d{1,2}, \d{4})"/.exec(item.note ?? "")?.[1]).filter((day): day is string => Boolean(day))));
  if (quotedDays.size > 0 && !quotedDays.has(dayWords(page.as_of))) addGlobalDiff(`"as of" date: page ${dayWords(page.as_of)}, providers.dev ${[...quotedDays].join(", ")}`);

  let footnoteDone = false;
  for (const entry of fromPage) {
    const unreadableBefore = unreadable.length;
    let entryHasDiff = false;
    const addEntryDiff = (line: string): void => {
      entryHasDiff = true;
      differences.push(line);
      entryDifferences.push({ entry_id: entry.id, message: line });
    };
    const acrossEntry: typeof across = (_out, ...rest) => {
      const found: string[] = [];
      across(found, ...rest);
      for (const line of found) addEntryDiff(line);
    };

    const model = models.get(entry.id);
    const name = entry.name !== entry.id ? entry.name : (model?.family ?? model?.label ?? entry.id);
    if (!priced(model)) {
      addEntryDiff(`gone from the page: ${name} (${entry.id})`);
      continue;
    }
    const ours = publishedAmounts(entry);
    const ourLong = publishedLong(entry);
    if (typeof ours === "string" || typeof ourLong === "string") {
      unreadable.push(`providers.dev's price of ${name} (${entry.id}) has ${typeof ours === "string" ? ours : ourLong}, which the check does not compare`);
      continue;
    }

    // The name: the page's label of the row whose id is the entry's, or its rows' label without the level.
    const pageNames = [...new Set([model.label, model.family].filter((item): item is string => item !== null))];
    if (!pageNames.includes(entry.name)) {
      const checked = known.names[entry.id];
      if (checked === undefined || !pageNames.includes(checked)) {
        addEntryDiff(`name of ${entry.id}: page ${pageNames.map((item) => `"${item}"`).join(" or ") || "none"}, providers.dev "${entry.name}"${checked === undefined ? "" : ` (checked by hand when the page said "${checked}")`}`);
      }
    }

    // Its levels' labels agree on one name (an entry has one name).
    const levelNames = [...new Set(model.rows.map((row) => nameOfLabel(row.label)))];
    if (levelNames.length > 1) addEntryDiff(`names of ${entry.id}: its levels on the page are named ${levelNames.map((item) => `"${item}"`).join(", ")}`);

    // The rows providers.dev's evidence quotes are still there.
    const quotes = pageEvidence(entry).flatMap(({ note }) => note ? [note] : []);
    const historical = known.historical_pricing?.[entry.id];
    if (historical) quotes.push(historical);
    const quoted = quotedRows(quotes);
    for (const label of quoted.keys()) if (!model.rows.some((row) => row.label === label)) addEntryDiff(`gone from the page: the row "${label}" of ${name}`);

    // A dated note: its text is the one the evidence quotes (its dates, its periods, its words), and the table's rates
    // (its promotional ones, not published) are the ones the evidence quotes.
    // Compared: the note's sentences that give a price or a date (its periods), word for word.
    const notes = quotedNotes(quotes);
    const periodsOf = (text: string): string => {
      try {
        return JSON.stringify(readNote(text).periods.map((period) => period.sentence));
      } catch {
        return `unread: ${text}`;
      }
    };
    if (model.unread === null && model.note && !notes.some((text) => periodsOf(text) === periodsOf(model.note!.text))) {
      addEntryDiff(notes.length > 0 ? `the note of ${name}: page "${model.note.text}", providers.dev quotes "${notes.join('" and "')}"` : `new on the page: a note of ${name}: "${model.note.text}"`);
    }
    if (model.unread === null && !model.note && notes.length > 0) addEntryDiff(`gone from the page: the note of ${name} ("${notes[0]}")`);
    if (model.note || model.unread !== null) {
      for (const row of model.rows) {
        const hand = quoted.get(row.label);
        if (!hand) continue;
        for (const meter of METERS) {
          const shown = stated(row, meter, free, freeIds);
          if (!same(shown, hand[meter])) addEntryDiff(`${row.label} ${COLUMN[meter]}: page ${shownAmount(shown)} (the table, under its note), providers.dev's evidence ${shownAmount(hand[meter])}`);
        }
      }
    }

    // The list amounts: every row's, or the list price the model's note ends on. A note about the model the reader
    // cannot read is already a line of its own: the table's rates may be its promotion, and are not compared.
    if (model.unread === null && model.note) {
      const [now, ...later] = model.note.periods;
      const list = later.at(-1);
      // What the note says of now is what the table shows (free where the table shows no price).
      const laterMeters = METERS.filter((meter) => later.some((period) => period.prices.some(([known]) => known === meter)));
      const nowPrices: [Meter, number][] = now!.free ? laterMeters.map((meter) => [meter, 0]) : now!.prices;
      for (const [meter, amount] of nowPrices) {
        for (const row of model.rows) {
          const shown = stated(row, meter, free, freeIds) ?? 0;
          if (!same(shown, amount)) unreadable.push(`the table gives ${row.label} ${COLUMN[meter]} ${shownAmount(shown)}, and its note ${shownAmount(amount)}: "${model.note.text}"`);
        }
      }
      // Only a plain list price can match: "List pricing (...) applies afterward.", "Regular pricing (...) applies
      // afterward.", "Afterward, ... cost ...", with nothing else in the sentence (no promotion, plan, trial or length).
      if (!list || list.free || (!LIST_PRICE_SENTENCES.some((pattern) => pattern.test(list.skeleton)) && !isPermanentFreeDirectList(now, list))) {
        unreadable.push(`the note of ${name} ends on a price the reader does not take as a plain list price${list?.label && !["list", "regular", "afterward"].includes(list.label) ? ` ("${list.label} pricing")` : ""}: "${list?.sentence ?? model.note.text}"`);
      } else {
        for (const meter of METERS) {
          const amount = list.prices.find(([known]) => known === meter)?.[1] ?? null;
          if (!same(amount, ours[meter])) addEntryDiff(`${name} ${COLUMN[meter]}: page ${shownAmount(amount)} (the list price of its note), providers.dev ${shownAmount(ours[meter])}`);
        }
      }
    } else if (model.unread === null) {
      for (const meter of METERS) acrossEntry(differences, name, COLUMN[meter], model.rows, (row) => stated(row, meter, free, freeIds), () => ours[meter], same, shownAmount);
    }

    // The long-context rates, per reasoning level.
    const longs = new Map(model.rows.map((row) => [row.id, pageLong(page, row.id)]));
    for (const value of longs.values()) if (typeof value === "string") unreadable.push(value);
    if (![...longs.values()].some((value) => typeof value === "string")) {
      acrossEntry(differences, name, "long-context rates", model.rows, (row) => longs.get(row.id) as Long | null, () => ourLong?.long ?? null, sameLong, longText);
    }
    if (ourLong && page.long_context.footnote !== ourLong.footnote) {
      const line = `long-context footnote: page "${page.long_context.footnote}", providers.dev "${ourLong.footnote}"`;
      entryHasDiff = true;
      if (!footnoteDone) {
        footnoteDone = true;
        differences.push(line);
      }
      entryDifferences.push({ entry_id: entry.id, message: line });
    }

    // Fast: another id per level, `factor` times its level's row on every charge and on the long-context rates.
    const fast = [models.get(`${entry.id}-fast`), models.get(`${entry.id}-priority`)].find((item) => priced(item));
    const expected = known.fast.models.includes(entry.id);
    if (fast && !expected) addEntryDiff(`new on the page: Fast rows of ${name} (${fast.rows.map((row) => row.id).join(", ")}): ${firstRowLine(fast, free, freeIds)}`);
    else if (!fast && expected) addEntryDiff(`gone from the page: the Fast rows of ${name}`);
    else if (fast) {
      const factor = known.fast.factor;
      const level = (row: DevinRow): string | null => modelOfRow(row.id).effort;
      for (const row of fast.rows) if (!model.rows.some((item) => level(item) === level(row))) addEntryDiff(`${row.label}: a Fast row with no standard row at its level`);
      // Every level providers.dev checked (the rows its evidence quotes; else every level on the page) has its Fast row.
      const checkedLevels = quoted.size > 0 ? model.rows.filter((row) => quoted.has(row.label)) : model.rows;
      for (const row of checkedLevels) if (!fast.rows.some((item) => level(item) === level(row))) addEntryDiff(`gone from the page: ${row.label} Fast`);
      for (const meter of METERS) {
        acrossEntry(differences, `${name} Fast`, COLUMN[meter], fast.rows, (row) => stated(row, meter, free, freeIds), () => scaled(ours[meter], factor), same, shownAmount, () => `${shownAmount(scaled(ours[meter], factor))} (${factor} × ${shownAmount(ours[meter])})`);
      }
      const fastLongs = new Map(fast.rows.map((row) => [row.id, pageLong(page, row.id)]));
      for (const value of fastLongs.values()) if (typeof value === "string") unreadable.push(value);
      if (![...fastLongs.values()].some((value) => typeof value === "string")) {
        const want = ourLong ? { threshold: ourLong.long.threshold, rates: Object.fromEntries(METERS.map((meter) => [meter, scaled(ourLong.long.rates[meter], factor)])) as Amounts } : null;
        acrossEntry(differences, `${name} Fast`, "long-context rates", fast.rows, (row) => fastLongs.get(row.id) as Long | null, () => want, sameLong, longText, () => (want ? `${longText(want)} (${factor} × its standard rates)` : "none"));
      }
    }

    if (!entryHasDiff && unreadable.length === unreadableBefore && model.unread === null) {
      matchedIds.push(entry.id);
      matchedPrices[entry.id] = makeDevinPriceFingerprint(ours, ourLong?.long ?? null);
    }
  }

  // The models the page prices that providers.dev does not publish.
  const notPublished = new Set(known.not_published.flatMap((group) => group.ids));
  const companion = (id: string): boolean => [...fromPageIds].some((entry) => id === `${entry}-fast` || id === `${entry}-priority`);
  for (const model of [...models.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (fromPageIds.has(model.id) || companion(model.id) || notPublished.has(model.id) || !priced(model)) continue;
    const name = model.label ?? model.family ?? model.id;
    const other = published[model.id];
    addGlobalDiff(`new on the page: ${name} (${model.id}): ${firstRowLine(model, free, freeIds)}${other ? "; providers.dev shows another price for it, not from the page" : ""}`);
  }
  for (const id of [...notPublished].sort()) if (!priced(models.get(id))) addGlobalDiff(`gone from the page: ${id} (not published by providers.dev)`);

  return finish(fromPage.length, page.as_of);
}

/** The check. `page` null: the page could not be fetched or read, and `error` says why. */
export function checkDevin(input: { page: DevinPage | null; error?: string; published: Record<string, PublishedDevinEntry>; known: DevinCheckFile }): DevinCheckResult {
  return checkDevinDetailed(input).result;
}

/** The check's section of the run's job summary, in Markdown. */
export function devinCheckSummary(result: DevinCheckResult): string {
  const head = `## Devin page\n\nproviders.dev's Devin prices against [Devin's models page](${DEVIN_PAGE_URL})${result.as_of ? ` (prices "as of ${dayWords(result.as_of)}")` : ""}: a check only; the page never changes what is published.\n\n`;
  if (result.status === "matches") return `${head}**matches** (${result.checked} entries priced from the page)\n`;
  const lines = [...result.unreadable.map((line) => `- unreadable: ${line}`), ...result.differences.map((line) => `- ${line}`)];
  return `${head}**${result.status}** (${result.checked} entries priced from the page):\n\n${lines.join("\n")}\n`;
}

/** The check's warnings, one per line: the unreadable first. */
export function devinCheckWarnings(result: DevinCheckResult): string[] {
  return [...result.unreadable.map((line) => `Devin's models page is unreadable: ${line}`), ...result.differences];
}
