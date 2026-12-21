// One safe value per quantity (design/sources-side-by-side.md): the input window, the maximum output, the short and
// the long cache lifetime and the price, each from the first source in one order that states a value, with what every
// source states beside it. Worked out once, when the data is built; `mirror` copies it into the records that carried
// the safe values before (`limits.input_window`, `cache.lifetime`). A page prints `safe` and applies no rule.
// Pure: no file, no network, no clock. Imports nothing of pi's.
import { byCharacters, type CacheEvaluation, type RetentionProfile } from "./cache.ts";
import { windowContradicts, type DocumentedField, type InputWindowMeasurement } from "./limits.ts";
import { bindingPool, pooledLifetime } from "./pooled.ts";
import { pricingOfLitellm, pricingOfPi } from "./policies.ts";
import type { PiBlock } from "./pi.ts";
import type { MeasuredLimit, ModelExtension } from "./schema.ts";

/**
 * The sources of a safe value, in their one order. provider-docs (since 1.27.0) is the documentation of the entry's own
 * provider, read by a person into a dated file (data/authored/provider-docs/, docs/design/provider-docs-source.md).
 */
export const VALUE_SOURCES = ["measured", "providers.dev", "provider-docs", "models.dev", "pi.dev", "litellm"] as const;
export type ValueSource = (typeof VALUE_SOURCES)[number];
export const SAFE_QUANTITIES = ["input_window", "max_output", "cache_short", "cache_long", "price"] as const;
export type SafeQuantity = (typeof SAFE_QUANTITIES)[number];
export type Agreement = "agree" | "differ" | "single" | "none";
/** How a measurement's client reaches the provider (2.3). The labels file writes `own-client`. */
export const CLIENT_KINDS = ["direct", "own_client", "proxy"] as const;
export type ClientKind = (typeof CLIENT_KINDS)[number];
/** How an entry is reached, as `providers_dev.access` says. */
export type EntryAccess = "api" | "subscription" | "unknown";

/** What one source states of one quantity. */
export interface SourceValue {
  source: ValueSource;
  /** The number it states. Null exactly when `withheld`. */
  value: number | null;
  /** providers.dev publishes the value as unknown on purpose. False on every other source. */
  withheld: boolean;
  /** A measured lower bound: the real value is this or more. */
  at_least: boolean;
  /**
   * Measured: the smallest value seen to fail (an input refused; for a lifetime, the youngest pooled age above the value,
   * 0 where the control fails). Null = none seen, and on every other source.
   */
  below: number | null;
  /** Input window only: a cap on the input, or a window input and output share. Null on every other quantity. */
  scope: "input" | "window" | null;
  date: string | null;
  /** providers.dev: the evidence it rests on. provider-docs: the page that states it. Measured: the raw result of the evaluation it names. Null on the two catalogs. */
  evidence_url: string | null;
  /** Measured: the public id of the client the evaluation went through; for a lifetime, null where its pool has several clients. Null on every other source. */
  client: string | null;
  /** Measured: that client's public label. */
  client_label: string | null;
  /** Measured: that client's kind (2.3). */
  client_kind: ClientKind | null;
  /** Measured: the id of the cache evaluation that gives the value; null where its pool has several. Null for a limit evaluation, which has none, and on every other source. */
  evaluation_id: string | null;
}

/** The safe value of one quantity and every statement it was chosen from. */
export interface SafeValue {
  value: number | null;
  unit: "tokens" | "seconds";
  at_least: boolean;
  scope: "input" | "window" | null;
  /**
   * Input window only: the window the input shares with the answer, where the entry states one above `value` (its
   * published `limit.context`, not a measured one). Null where it states none or none larger, and on every other quantity.
   */
  window_tokens: number | null;
  source: ValueSource | null;
  date: string | null;
  agreement: Agreement;
  /** One item per source that states something, in the order of the sources. Empty = none does. */
  sources: SourceValue[];
  /**
   * Why the value is unknown, as providers.dev states it with evidence (an override's `unknown`). Null where it states
   * nothing, and where a source other than pi.dev states a value. Since 1.16.0.
   */
  unknown_reason: UnknownReason | null;
}

/** providers.dev's statement of why a quantity has no value. Since 1.16.0. */
export interface UnknownReason {
  kind: "not_published" | "not_evaluated" | "unsupported";
  text: string;
  date: string | null;
  evidence_url: string | null;
}

export interface PriceTier {
  input_tokens_above: number;
  input: number | null;
  output: number | null;
  cache_read: number | null;
  /** Where the writes are keyed by lifetime and no plain price is stated: the shortest lifetime's price (1.17.0). */
  cache_write: number | null;
  /**
   * The cache-write prices of the tier the source keys by lifetime (a rule whose condition is the context above the
   * tier's size and the lifetime a request asks for), in the order of its rules. Empty = it keys none. Since 1.17.0.
   */
  cache_write_lifetimes: CacheWriteLifetime[];
}
/**
 * A cache-write price the source keys by the cache lifetime a request asks for (`cache.retention_s` or
 * `cache.retention_value` equal to a value, US dollars per million tokens), the way the price table of an entry's page
 * shows it beside the base rates. Since 1.10.0.
 */
export interface CacheWriteLifetime {
  /** The lifetime in seconds. Null where the source names it otherwise (`lifetime_value`). */
  lifetime_s: number | null;
  /** The lifetime as the source names it where it is not in seconds. Null where `lifetime_s` gives it. */
  lifetime_value: string | null;
  price: number;
}
export const PRICE_PARTS = ["input", "output", "cache_read", "cache_write", "tiers", "other"] as const;
export type PricePart = (typeof PRICE_PARTS)[number];

/** What one source states of the price, in the parts sources are compared on (US dollars per million tokens). */
export interface PriceStatement {
  source: Exclude<ValueSource, "measured">;
  withheld: boolean;
  input: number | null;
  output: number | null;
  cache_read: number | null;
  cache_write: number | null;
  /** The cache-write prices it keys by lifetime, in the order of its rules. Empty = none, or withheld. Since 1.10.0. */
  cache_write_lifetimes: CacheWriteLifetime[];
  /** Null = its tiers cannot be read as tiers, or withheld. Empty = it states a price and no tier. */
  tiers: PriceTier[] | null;
  date: string | null;
  evidence_url: string | null;
}

/** Whose price `pricing` is, and every source's price beside it. The price itself is `pricing`, whole. */
export interface SafePrice {
  source: Exclude<ValueSource, "measured"> | null;
  date: string | null;
  agreement: Agreement;
  /** The parts on which two sources contradict each other, in the order of PRICE_PARTS. Empty unless `differ`. */
  differs: PricePart[];
  sources: PriceStatement[];
}

export interface SafeValues {
  input_window: SafeValue;
  max_output: SafeValue;
  cache_short: SafeValue;
  cache_long: SafeValue;
  price: SafePrice;
  /** The quantities whose agreement is `differ`, in the order of SAFE_QUANTITIES. Empty = no warning on the entry. */
  differing: SafeQuantity[];
}

// ---- which measurement counts (2.3)

/** The kinds whose measurements count on an entry, in order. An API-key entry (and one of unknown access): direct only. */
export function kindOrder(access: EntryAccess): readonly ClientKind[] {
  return access === "subscription" ? ["own_client", "direct", "proxy"] : ["direct"];
}

/**
 * The kind of client whose measurements give the measured statement of one quantity (2.3): the first kind of the
 * entry's order among the kinds that gave the quantity a value. Null = none of them did: no measured statement.
 */
export function countingKind(access: EntryAccess, kinds: Iterable<ClientKind | null>): ClientKind | null {
  const present = new Set(kinds);
  return kindOrder(access).find((kind) => present.has(kind)) ?? null;
}

const statement = (source: ValueSource, more: Partial<SourceValue>): SourceValue => ({
  source,
  value: null,
  withheld: false,
  at_least: false,
  below: null,
  scope: null,
  date: null,
  evidence_url: null,
  client: null,
  client_label: null,
  client_kind: null,
  evaluation_id: null,
  ...more,
});

/** The measured statement of the input window, and the counted evaluations that give it (`chosen`). */
export interface MeasuredWindow {
  statement: SourceValue;
  items: InputWindowMeasurement[];
}

/**
 * The measured statement of the input window, from the items of `measurements` that are `chosen`: the first of them,
 * which is the lowest (the order of `measurements`). Null = none is chosen.
 */
export function measuredWindow(measurements: readonly InputWindowMeasurement[]): MeasuredWindow | null {
  const items = measurements.filter((item) => item.chosen);
  const first = items[0];
  if (!first) return null;
  return {
    statement: statement("measured", {
      value: first.tokens,
      at_least: first.bound === "at_least",
      below: first.kind === "bracket" ? first.refused : null,
      scope: first.kind === "window" ? "window" : "input",
      date: first.date,
      evidence_url: first.source,
      client: first.client,
      client_label: first.client_label,
      client_kind: first.client_kind,
    }),
    items,
  };
}

/**
 * The measured statement of the maximum output: the lowest `output` above 0 of the limit evaluations of the kind that
 * counts, exact; among equals the first in the order of `limits.measured`. Null = none gives one.
 */
export function measuredOutput(access: EntryAccess, limits: readonly MeasuredLimit[]): SourceValue | null {
  const giving = limits.filter((limit) => typeof limit.output === "number" && limit.output > 0);
  const kind = countingKind(access, giving.map((limit) => limit.client_kind));
  const counted = giving.filter((limit) => kind !== null && limit.client_kind === kind);
  const lowest = counted.reduce<MeasuredLimit | null>((best, limit) => (best === null || limit.output! < best.output! ? limit : best), null);
  if (!lowest) return null;
  return statement("measured", {
    value: lowest.output,
    date: lowest.date,
    evidence_url: lowest.source,
    client: lowest.client,
    client_label: lowest.client_label,
    client_kind: lowest.client_kind,
  });
}

/**
 * The measured statement of one lifetime profile: the pooled lifetime (src/core/pooled.ts) of the entry's evaluations
 * of the profile, the value of the pool it rests on (`bindingPool`), never a lower bound; `below` that pool's youngest
 * age above the value (0 where its control fails, null where no older age was checked); `date` its newest member's.
 * It names the evaluation and its raw result where the pool has one run, and the client where it has one client; null
 * where it has more. `documentedOfKind` is the profile's documented lifetime (`SafeLifetime.documented_s`). Null = no
 * pool: no evaluation of the profile counts on the entry's `access`.
 */
export function measuredLifetime(evaluations: readonly CacheEvaluation[], profile: RetentionProfile, access: EntryAccess, documentedOfKind: number | null): SourceValue | null {
  const own = evaluations.filter((evaluation) => evaluation.retention_profile === profile);
  const binding = bindingPool(pooledLifetime(own, access, documentedOfKind).pools);
  if (binding === null) return null;
  const members = own.filter((evaluation) => binding.evaluation_ids.includes(evaluation.id));
  const run = binding.evaluation_ids.length === 1 ? members[0] : undefined;
  const client = binding.clients.length === 1 ? members.find((evaluation) => evaluation.client === binding.clients[0]) : undefined;
  return statement("measured", {
    value: binding.safe_s,
    below: binding.below_s,
    date: binding.date,
    evidence_url: run?.source ?? null,
    client: client?.client ?? null,
    client_label: client?.client_label ?? null,
    client_kind: client?.client_kind ?? null,
    evaluation_id: run?.id ?? null,
  });
}

// ---- what the two catalogs of the reference state (2.3): one reading of an entry, made twice

/** A price in the parts sources are compared on, and the rest of it (`other`), as plain data. */
export interface PriceParts {
  input: number | null;
  output: number | null;
  cache_read: number | null;
  cache_write: number | null;
  /** The cache-write prices keyed by lifetime. They are rules of `other` too, and compared there. */
  cache_write_lifetimes: CacheWriteLifetime[];
  tiers: PriceTier[] | null;
  /** Every rule of the price that is no base price and no tier of the four meters. Compared as a whole. */
  other: unknown[];
}

/** What one reading of an entry gives (2.3, the table of the reading). Null = it states nothing of the quantity. */
export interface EntryReading {
  input_window: { value: number; field: DocumentedField } | null;
  max_output: number | null;
  cache_short: number | null;
  cache_long: number | null;
  /** The price, and its rules whole, compared to tell the two readings apart. */
  price: { parts: PriceParts; rules: unknown } | null;
}

/** The date of a statement of providers.dev, and the evidence that gives it. */
export interface Dated {
  date: string | null;
  evidence_url: string | null;
}

/** Everything `safeValues` reads of one entry. Plain data, made by `resolve()`. */
export interface SafeFacts {
  access: EntryAccess;
  /**
   * The entry as imported from models.dev, read before any override. Every quantity null on an entry providers.dev
   * adds, except the price of a subscription entry, which is that of the API entry it refers to.
   */
  imported: EntryReading;
  /** The entry as published, read after every override. */
  published: EntryReading;
  /**
   * The entry as its provider's documentation states it (data/authored/provider-docs/). Null = no set has a record for
   * it. A quantity the record does not state states nothing (null), as on any reading. A subscription entry has the
   * documented price of the API entry it refers to, and no documented limit. Absent = null.
   */
  documented?: EntryReading | null;
  /** The page and the date of each quantity the documentation states. Absent with `documented`. */
  documented_at?: Record<SafeQuantity, Dated>;
  /** providers.dev's date and evidence for each quantity it states (2.3). */
  own: Record<SafeQuantity, Dated>;
  /** The date of the models.dev import. */
  imported_date: string | null;
  /**
   * The date of the models.dev record whose price is imported. On a subscription billed by reference this is the
   * referenced API entry, while the other imported facts retain the entry's own `imported_date`.
   */
  imported_price_date?: string | null;
  /**
   * Whether the published price is a list price providers.dev folded from an introductory price of models.dev's
   * (`pricing.introductory`): then the price is providers.dev's statement, and models.dev, which states the
   * introductory price, is not given as its source. Absent = false.
   */
  price_folded?: boolean;
  measured: {
    input_window: MeasuredWindow | null;
    max_output: SourceValue | null;
    cache_short: SourceValue | null;
    cache_long: SourceValue | null;
  };
  /** The entry's published `limit.context` above 0 that is not a measured value. Null = none. */
  context: number | null;
  /**
   * A number quantity providers.dev withholds on purpose where no correction of the entry does, with the evidence of
   * that decision: today the one usable input of an entry whose provider's documentation states the input cap by mode
   * only (`docsModeLimits`). Its item is withheld, like a correction's, and no later source fills it. Absent = none.
   */
  withheld?: Partial<Record<NumberQuantity, Dated>>;
}

type NumberQuantity = Exclude<SafeQuantity, "price">;

/**
 * Whether the safe value of a limit is unknown because providers.dev withholds it on purpose (its chosen item is
 * withheld). Nothing fills such a blank: no later source, and no provider's model listing in a reading or a row.
 */
export const withheldOnPurpose = (safe: Pick<SafeValue, "value" | "source" | "sources">): boolean =>
  safe.value === null && safe.sources.some((item) => item.withheld && item.source === safe.source);

const sameReading = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Deterministic JSON encoding with sorted object keys, omitting undefined object properties like JSON.stringify. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => (item === undefined ? "null" : canonicalJson(item))).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => byCharacters(a, b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Semantic keys for a rule in `other`, ignoring generated `id` and `source_path` metadata and `resulting_rates` order. */
function otherRuleKeys(rule: unknown): { order: string; value: string } {
  if (rule === null || typeof rule !== "object" || Array.isArray(rule)) {
    const value = canonicalJson(rule);
    return { order: value, value };
  }
  const { id: _id, source_path: _sourcePath, ...rest } = rule as Record<string, unknown>;
  const semantic = Array.isArray(rest.resulting_rates)
    ? { ...rest, resulting_rates: [...rest.resulting_rates].sort((a, b) => byCharacters(canonicalJson(a), canonicalJson(b))) }
    : rest;
  const value = canonicalJson(semantic);
  if (semantic.operation === "set") {
    const { amount: _amount, ...scope } = semantic;
    return { order: canonicalJson(scope), value };
  }
  return { order: value, value };
}

/**
 * Compare `other` rule lists by semantic fields, ignoring generated `id`/`source_path` and listing order when rules do
 * not compete on the same `set` scope (same-scope `set` rules keep their relative listed order via stable sorting).
 */
function sameOtherRules(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a.length !== b.length) return false;
  const normalize = (items: readonly unknown[]): string[] =>
    items.map(otherRuleKeys).sort((x, y) => byCharacters(x.order, y.order)).map((entry) => entry.value);
  const left = normalize(a);
  const right = normalize(b);
  return left.every((key, index) => key === right[index]);
}

/** The statements of providers.dev, the provider's documentation and models.dev of one number quantity, from the readings (2.3). */
function catalogStatements(facts: SafeFacts, quantity: NumberQuantity): SourceValue[] {
  const read = (reading: EntryReading): { value: number; scope: "input" | "window" | null } | null => {
    if (quantity === "input_window") {
      const window = reading.input_window;
      return window ? { value: window.value, scope: window.field === "limit.input" ? "input" : "window" } : null;
    }
    const value = reading[quantity];
    return value === null ? null : { value, scope: null };
  };
  const imported = read(facts.imported);
  const published = read(facts.published);
  const out: SourceValue[] = [];
  const decided = facts.withheld?.[quantity];
  if (!sameReading(imported, published)) {
    const own = facts.own[quantity];
    out.push(
      published
        ? statement("providers.dev", { value: published.value, scope: published.scope, date: own.date, evidence_url: own.evidence_url })
        : statement("providers.dev", { withheld: true, date: own.date, evidence_url: own.evidence_url }),
    );
  } else if (decided) {
    out.push(statement("providers.dev", { withheld: true, date: decided.date, evidence_url: decided.evidence_url }));
  }
  const documented = facts.documented ? read(facts.documented) : null;
  if (documented) {
    const at = facts.documented_at?.[quantity] ?? { date: null, evidence_url: null };
    out.push(statement("provider-docs", { value: documented.value, scope: documented.scope, date: at.date, evidence_url: at.evidence_url }));
  }
  if (imported) out.push(statement("models.dev", { value: imported.value, scope: imported.scope, date: facts.imported_date }));
  return out;
}

/**
 * The quantities on which the provider's documentation and models.dev both state a value and the two differ: the
 * numbers where they are not equal, the price where any part contradicts (as two prices are compared). The build warns
 * of each (`provider-docs-differs`); the safe value is the documentation's all the same. Empty where either states nothing.
 */
export function docsDiffer(facts: Pick<SafeFacts, "documented" | "imported">): SafeQuantity[] {
  const documented = facts.documented;
  if (!documented) return [];
  const out: SafeQuantity[] = [];
  const window = (reading: EntryReading): string | null => (reading.input_window ? JSON.stringify([reading.input_window.value, reading.input_window.field]) : null);
  const a = window(documented);
  const b = window(facts.imported);
  if (a !== null && b !== null && a !== b) out.push("input_window");
  for (const quantity of ["max_output", "cache_short", "cache_long"] as const) {
    const x = documented[quantity];
    const y = facts.imported[quantity];
    if (x !== null && y !== null && x !== y) out.push(quantity);
  }
  const p = documented.price?.parts;
  const q = facts.imported.price?.parts;
  if (p && q) {
    const item = (source: PriceStatement["source"], parts: PriceParts) => ({ source, withheld: false, ...parts, date: null, evidence_url: null });
    if (priceClash(item("provider-docs", p), item("models.dev", q)).length > 0) out.push("price");
  }
  return out;
}

// ---- the rule (2.4) and agreement (2.5)

/** Whether two statements of one number quantity contradict each other (2.5). `a` comes before `b` in the order. */
function contradicts(quantity: NumberQuantity, a: SourceValue, b: SourceValue, chosen: readonly InputWindowMeasurement[]): boolean {
  if (a.withheld || b.withheld) {
    // Withholding contradicts every later stated value; a measurement does not contradict a withheld one.
    const withheld = a.withheld ? a : b;
    const other = a.withheld ? b : a;
    return other.source !== "measured" && !other.withheld && withheld === a;
  }
  const x = a.value!;
  const y = b.value!;
  if (quantity === "input_window") {
    const measured = a.source === "measured" ? a : b.source === "measured" ? b : null;
    if (measured) {
      const stated = measured === a ? b : a;
      const field: DocumentedField = stated.scope === "input" ? "limit.input" : "limit.context";
      return chosen.some((item) => windowContradicts(item, stated.value!, field));
    }
    if (a.scope === b.scope) return x !== y;
    // A cap and a window: the cap contradicts only where it is above the window.
    const cap = a.scope === "input" ? x : y;
    const window = a.scope === "input" ? y : x;
    return cap > window;
  }
  if (quantity === "cache_short" || quantity === "cache_long") {
    const measured = a.source === "measured" ? a : b.source === "measured" ? b : null;
    if (measured) {
      const stated = (measured === a ? b : a).value!;
      const m = measured.value!;
      const f = measured.below;
      return stated < m || (f !== null && stated >= f);
    }
  }
  return x !== y;
}

function agreementOf<T>(items: readonly T[], clash: (a: T, b: T) => boolean): Agreement {
  if (items.length === 0) return "none";
  if (items.length === 1) return "single";
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) if (clash(items[i]!, items[j]!)) return "differ";
  }
  return "agree";
}

/**
 * The safe value of one number quantity from its statements, in the order of the sources (2.4, 2.5). `chosen`: for a
 * measured input window, the counted evaluations of the kind that counts, which the test of agreement reads.
 */
export function safeNumber(quantity: NumberQuantity, sources: readonly SourceValue[], chosen: readonly InputWindowMeasurement[] = [], context: number | null = null): SafeValue {
  const list = [...sources].sort((a, b) => VALUE_SOURCES.indexOf(a.source) - VALUE_SOURCES.indexOf(b.source));
  let picked = list[0];
  // The refinement (2.4): a window first, and a later cap that is not above it: the cap.
  if (quantity === "input_window" && picked && !picked.withheld && picked.scope === "window") {
    const window = picked.value!;
    picked = list.slice(1).find((item) => !item.withheld && item.scope === "input" && item.value! <= window) ?? picked;
  }
  const value = picked && !picked.withheld ? picked.value : null;
  return {
    value,
    unit: quantity === "cache_short" || quantity === "cache_long" ? "seconds" : "tokens",
    at_least: value !== null && picked!.at_least,
    scope: value !== null ? picked!.scope : null,
    window_tokens: quantity === "input_window" && value !== null && context !== null && context > value ? context : null,
    source: picked?.source ?? null,
    date: picked?.date ?? null,
    agreement: agreementOf(list, (a, b) => contradicts(quantity, a, b, chosen)),
    sources: list,
    unknown_reason: null,
  };
}

// ---- the price (2.4, 2.6)

/** A cache-write price's lifetime as one key: its seconds, else the source's own word. */
const lifetimeId = (rate: CacheWriteLifetime): string => (rate.lifetime_s !== null ? `s:${rate.lifetime_s}` : `v:${rate.lifetime_value ?? ""}`);

/**
 * The price of the default write of a list keyed by lifetime: the shortest lifetime (the first listed where none is in
 * seconds), the write a request that asks for no lifetime makes, as `priceParts` gives a tier's `cache_write`. Null for
 * an empty list.
 */
export function defaultWriteOf(rates: readonly CacheWriteLifetime[]): CacheWriteLifetime | null {
  const timed = rates.filter((rate) => rate.lifetime_s !== null);
  return (timed.length > 0 ? timed.reduce((a, b) => (b.lifetime_s! < a.lifetime_s! ? b : a)) : rates[0]) ?? null;
}

/**
 * Whether two statements of the cache write contradict (2.6). A plain price is compared with a plain price; prices
 * keyed by lifetime are compared lifetime by lifetime, where both state the lifetime. Where one side states a single
 * plain price and the other only prices keyed by lifetime, the single price stands for the default write, the shortest
 * lifetime (`defaultWriteOf`), and is compared with that lifetime's price. A lifetime only one side states is an
 * addition, never a contradiction (`priceAdditions`).
 */
export function writesClash(a: Pick<PriceTier, "cache_write" | "cache_write_lifetimes">, b: Pick<PriceTier, "cache_write" | "cache_write_lifetimes">, plainA = a.cache_write, plainB = b.cache_write): boolean {
  const keyedA = a.cache_write_lifetimes;
  const keyedB = b.cache_write_lifetimes;
  if (keyedA.length > 0 && keyedB.length > 0) {
    const prices = new Map(keyedA.map((rate) => [lifetimeId(rate), rate.price]));
    if (keyedB.some((rate) => prices.has(lifetimeId(rate)) && prices.get(lifetimeId(rate)) !== rate.price)) return true;
    return plainA !== null && plainB !== null && plainA !== plainB;
  }
  if (plainA !== null && plainB !== null) return plainA !== plainB;
  // One single price against prices by lifetime only: the single price is the default write.
  const single = plainA ?? plainB;
  const keyed = plainA === null ? keyedA : keyedB;
  const stands = defaultWriteOf(keyed);
  return single !== null && stands !== null && single !== stands.price;
}

/** The parts of two prices that contradict, in the order of PRICE_PARTS (2.6). */
export function priceClash(a: PriceStatement & { other: unknown[] | null }, b: PriceStatement & { other: unknown[] | null }): PricePart[] {
  if (a.withheld || b.withheld) {
    const stated = a.withheld ? b : a;
    const out: PricePart[] = [];
    for (const part of ["input", "output", "cache_read", "cache_write"] as const) {
      if (stated[part] !== null || (part === "cache_write" && stated.cache_write_lifetimes.length > 0)) out.push(part);
    }
    if (stated.tiers !== null && stated.tiers.length > 0) out.push("tiers");
    if (stated.other !== null && stated.other.length > 0) out.push("other");
    return out;
  }
  const out: PricePart[] = [];
  for (const part of ["input", "output", "cache_read"] as const) {
    if (a[part] !== null && b[part] !== null && a[part] !== b[part]) out.push(part);
  }
  if (writesClash(a, b)) out.push("cache_write");
  if (a.tiers !== null && b.tiers !== null && !tiersAgree(a.tiers, b.tiers)) out.push("tiers");
  if (a.other !== null && b.other !== null && !sameOtherRules(a.other, b.other)) out.push("other");
  return out;
}

/**
 * Two lists of tiers agree: the same thresholds, and every price both state equal; the cache writes as `writesClash`
 * compares them. A tier keyed by lifetime has the default write as its `cache_write` (1.17.0), so its plain price is
 * not compared where both tiers key their writes.
 */
export function tiersAgree(a: readonly PriceTier[], b: readonly PriceTier[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((tier, index) => {
    const other = b[index]!;
    if (tier.input_tokens_above !== other.input_tokens_above) return false;
    if (!(["input", "output", "cache_read"] as const).every((part) => tier[part] === null || other[part] === null || tier[part] === other[part])) return false;
    const keyedA = tier.cache_write_lifetimes.length > 0;
    const keyedB = other.cache_write_lifetimes.length > 0;
    // A keyed tier's cache_write is derived: the plain price it compares is that of the tier that keys none.
    return !writesClash(tier, other, keyedA ? null : tier.cache_write, keyedB ? null : other.cache_write);
  });
}

/** A value providers.dev states of the price that no other source states, while they agree on what they both state. */
export interface PriceAddition {
  part: "input" | "output" | "cache_read" | "cache_write";
  /** The price, US dollars per million tokens. */
  price: number;
  /** A cache write keyed by lifetime: that lifetime. Null for a plain price. */
  lifetime_s: number | null;
  lifetime_value: string | null;
  /** The tier's size where the price is a tier's (`input_tokens_above`); null for a base price. */
  above: number | null;
}

type Writes = Pick<PriceTier, "cache_write" | "cache_write_lifetimes">;

/**
 * The lifetimes of `own` no item of `others` states, where a single plain write of an item that keys none stands for
 * the default lifetime (`writesClash`). `ownPlain` is own's plain price (null where its `cache_write` is derived).
 */
function addedLifetimes(own: Writes, ownPlain: number | null, others: readonly Writes[], above: number | null): PriceAddition[] {
  // Where no other item states a cache write, every lifetime of own's is new.
  const writes = others.filter((item) => item.cache_write !== null || item.cache_write_lifetimes.length > 0);
  const fallback = ownPlain === null ? defaultWriteOf(own.cache_write_lifetimes) : null;
  return own.cache_write_lifetimes
    .filter((rate) => {
      const id = lifetimeId(rate);
      return !writes.some((item) => item.cache_write_lifetimes.some((theirs) => lifetimeId(theirs) === id) || (item.cache_write_lifetimes.length === 0 && fallback !== null && lifetimeId(fallback) === id));
    })
    .map((rate) => ({ part: "cache_write" as const, price: rate.price, lifetime_s: rate.lifetime_s, lifetime_value: rate.lifetime_value, above }));
}

/**
 * What providers.dev's statement of the price adds to the other sources: a base price (input, output, cache read,
 * cache write) none of them states, and a cache write keyed by a lifetime none of them states, in the base price and
 * in a tier the others state too, where a single plain cache write of another source counts as stating the default
 * lifetime (`writesClash`). Only where providers.dev's statement comes first and at least one other source states a
 * price. Empty elsewhere. Pure; it reads `sources` alone.
 */
export function priceAdditions(price: Pick<SafePrice, "sources">): PriceAddition[] {
  const [own, ...rest] = price.sources;
  const others = rest.filter((item) => !item.withheld);
  if (!own || own.source !== "providers.dev" || own.withheld || others.length === 0) return [];
  const out: PriceAddition[] = [];
  for (const part of ["input", "output", "cache_read", "cache_write"] as const) {
    const value = own[part];
    if (value === null) continue;
    const stated = others.some((item) => item[part] !== null || (part === "cache_write" && item.cache_write_lifetimes.length > 0));
    if (!stated) out.push({ part, price: value, lifetime_s: null, lifetime_value: null, above: null });
  }
  out.push(...addedLifetimes(own, own.cache_write, others, null));
  for (const tier of own.tiers ?? []) {
    const theirs = others.flatMap((item) => (item.tiers ?? []).filter((other) => other.input_tokens_above === tier.input_tokens_above));
    // The tier's cache_write is the default write where it keys its writes (1.17.0): no plain price of its own.
    const plain = (item: PriceTier): PriceTier => (item.cache_write_lifetimes.length > 0 ? { ...item, cache_write: null } : item);
    if (theirs.length > 0) out.push(...addedLifetimes(tier, tier.cache_write_lifetimes.length > 0 ? null : tier.cache_write, theirs.map(plain), tier.input_tokens_above));
  }
  return out;
}

function safePrice(facts: SafeFacts): SafePrice {
  const imported = facts.imported.price;
  const published = facts.published.price;
  const of = (source: PriceStatement["source"], parts: PriceParts | null, dated: Dated): PriceStatement & { other: unknown[] | null } => ({
    source,
    withheld: parts === null,
    input: parts?.input ?? null,
    output: parts?.output ?? null,
    cache_read: parts?.cache_read ?? null,
    cache_write: parts?.cache_write ?? null,
    cache_write_lifetimes: parts ? parts.cache_write_lifetimes.map((item) => ({ ...item })) : [],
    tiers: parts ? parts.tiers : null,
    date: dated.date,
    evidence_url: dated.evidence_url,
    other: parts?.other ?? null,
  });
  const items: (PriceStatement & { other: unknown[] | null })[] = [];
  const same = sameReading(imported?.rules ?? null, published?.rules ?? null);
  // A list price folded from an introductory price is providers.dev's: models.dev states the introductory price,
  // and a fold alone is no disagreement with it (the owner's word, 2026-11-30), so models.dev is not listed beside it.
  // Where providers.dev also corrects the price otherwise, models.dev's price with the same fold stands beside it.
  if (facts.price_folded && same) return settlePrice([of("providers.dev", published?.parts ?? null, facts.own.price)], false);
  if (!same) items.push(of("providers.dev", published?.parts ?? null, facts.own.price));
  const documented = facts.documented?.price;
  if (documented) items.push(of("provider-docs", documented.parts, facts.documented_at?.price ?? { date: null, evidence_url: null }));
  if (imported) items.push(of("models.dev", imported.parts, { date: facts.imported_price_date ?? facts.imported_date, evidence_url: null }));
  return settlePrice(items, false);
}

/**
 * The safe price of its statements, in the order of the sources: whose price it is, and which parts contradict.
 * `other` is compared where the items carry it (providers.dev and models.dev, when `safeValues` reads them); where
 * they do not (a published statement), `keepOther` says whether the two catalogs contradicted on it.
 */
function settlePrice(items: (PriceStatement & { other?: unknown[] | null })[], keepOther: boolean): SafePrice {
  const differs = new Set<PricePart>(keepOther ? ["other"] : []);
  const withOther = items.map((item) => ({ ...item, other: item.other ?? null }));
  for (let i = 0; i < withOther.length; i += 1) {
    for (let j = i + 1; j < withOther.length; j += 1) for (const part of priceClash(withOther[i]!, withOther[j]!)) differs.add(part);
  }
  const first = items[0];
  return {
    source: first?.source ?? null,
    date: first?.date ?? null,
    agreement: items.length === 0 ? "none" : items.length === 1 ? "single" : differs.size > 0 ? "differ" : "agree",
    differs: PRICE_PARTS.filter((part) => differs.has(part)),
    sources: items.map(({ other: _other, ...item }) => item),
  };
}

/**
 * The safe values of one entry (2.3 to 2.6), from the three sources of the reference: what providers.dev measured,
 * what it states of its own, and models.dev. pi's statements are laid over them after the fence (section 4).
 */
export function safeValues(facts: SafeFacts): SafeValues {
  const numbers = (quantity: NumberQuantity): SafeValue => {
    const measured = quantity === "input_window" ? facts.measured.input_window?.statement ?? null : facts.measured[quantity];
    const sources = [...(measured ? [measured] : []), ...catalogStatements(facts, quantity)];
    return safeNumber(quantity, sources, facts.measured.input_window?.items ?? [], quantity === "input_window" ? facts.context : null);
  };
  const safe = {
    input_window: numbers("input_window"),
    max_output: numbers("max_output"),
    cache_short: numbers("cache_short"),
    cache_long: numbers("cache_long"),
    price: safePrice(facts),
  };
  return { ...safe, differing: SAFE_QUANTITIES.filter((quantity) => safe[quantity].agreement === "differ") };
}

// ---- pi, the last source (section 4): its statements, read after the fence, and laid over the settled values

/** What pi states of the five quantities, read from a checked block (2.3). Plain data; it crosses the fence. */
export interface PiStatements {
  /** The day of pi's snapshot. */
  date: string | null;
  input_window: number | null;
  max_output: number | null;
  cache_short: number | null;
  cache_long: number | null;
  /** Null = pi states no price (neither input nor output above 0). A part of 0 is null. */
  price: { input: number | null; output: number | null; cache_read: number | null; cache_write: number | null; tiers: PriceTier[] } | null;
}

const above0 = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);

/**
 * What pi states, from a checked block (2.3): pi's numbers, never its standing. The limits and the lifetimes are the
 * block's own fields (`context_window`, `max_tokens`, `prompt_cache`), the numbers its `values` items carry, read
 * where the contract makes them whole numbers. A limit or a price of 0 states nothing, a lifetime of 0 does; pi states
 * a price where its input or its output price is above 0, with its tiers (a price of 0 in a tier states nothing
 * either). Total: any block the contract accepts gives a result. Whether pi's price counts on the entry (never on a
 * subscription) is `layPi`'s to say.
 */
export function piStatements(block: PiBlock, date: string | null): PiStatements {
  const lifetime = (value: number | null | undefined): number | null => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null);
  const whole = (value: number): number | null => (Number.isInteger(value) && value > 0 ? value : null);
  const input = above0(block.cost.input);
  const output = above0(block.cost.output);
  return {
    date,
    input_window: whole(block.context_window),
    max_output: whole(block.max_tokens),
    cache_short: lifetime(block.prompt_cache?.short_s),
    cache_long: lifetime(block.prompt_cache?.long_s),
    price: input === null && output === null ? null : {
      input,
      output,
      cache_read: above0(block.cost.cache_read),
      cache_write: above0(block.cost.cache_write),
      tiers: [...block.cost.tiers]
        .sort((a, b) => a.input_tokens_above - b.input_tokens_above)
        .map((tier) => ({ input_tokens_above: tier.input_tokens_above, input: above0(tier.input), output: above0(tier.output), cache_read: above0(tier.cache_read), cache_write: above0(tier.cache_write), cache_write_lifetimes: [] })),
    },
  };
}

/** What `layPi` and `withoutPi` read of the entry besides `safe`. */
export interface PiLayFacts {
  /** providers_dev.access of the entry: pi's price counts on no subscription entry. */
  access: EntryAccess;
  /** The items of limits.input_window.measurements that are `chosen`: the test of agreement of a measured input window reads them. */
  chosen: readonly InputWindowMeasurement[];
}

/**
 * The safe values with pi's item added or taken off. Where pi's item is, or was, the only statement, the quantity is
 * settled by the one rule (pi gives the value, or nothing does). Everywhere else the value, its source and its date
 * are kept as they are, and only `sources` and the agreement change: pi's statement never touches a value another
 * source states.
 */
function resettle(safe: SafeValues, numbers: Record<NumberQuantity, SourceValue[]>, price: PriceStatement[], facts: PiLayFacts): SafeValues {
  const again = (quantity: NumberQuantity): SafeValue => {
    const old = safe[quantity];
    // providers.dev's statement of why the value is unknown stays as it was: pi's item does not touch it.
    const settled = { ...safeNumber(quantity, numbers[quantity], facts.chosen), unknown_reason: old.unknown_reason };
    const others = numbers[quantity].filter((item) => item.source !== "pi.dev");
    if (old.source === "pi.dev" || others.length === 0) return settled;
    return { ...old, sources: settled.sources, agreement: settled.agreement };
  };
  const oldPrice = safe.price;
  const settledPrice = settlePrice(price, oldPrice.differs.includes("other"));
  const out = {
    input_window: again("input_window"),
    max_output: again("max_output"),
    cache_short: again("cache_short"),
    cache_long: again("cache_long"),
    price: oldPrice.source === "pi.dev" || price.every((item) => item.source === "pi.dev") ? settledPrice : { ...oldPrice, agreement: settledPrice.agreement, differs: settledPrice.differs, sources: settledPrice.sources },
  };
  return { ...out, differing: SAFE_QUANTITIES.filter((quantity) => out[quantity].agreement === "differ") };
}

const NUMBER_QUANTITIES = ["input_window", "max_output", "cache_short", "cache_long"] as const;

/**
 * The quantities pi.dev is a source of. Not the cache lifetimes (the truth standard, 2026-12-11): no client is given a
 * lifetime pi.dev alone states (the v3 projection selects no such profile), so a page shows none either. pi's
 * `prompt_cache` stays in its statements and its pi values (`evidence.pi_values`, the profile's `documented.pi` in v3),
 * where it is compared with the value, and is never the value nor a statement of it.
 */
const PI_QUANTITIES: readonly NumberQuantity[] = ["input_window", "max_output"];

/**
 * pi's statements laid over the safe values of an entry (section 4): pi's item appended to `sources`, last, and each
 * quantity settled again by the one rule. So the value changes only where no other source states anything, and
 * agreement only moves towards `differ`. pi states no price on a subscription entry, and no cache lifetime anywhere
 * (`PI_QUANTITIES`). Pure; returns a new object.
 */
export function layPi(safe: SafeValues, statements: PiStatements, facts: PiLayFacts): SafeValues {
  const numbers = Object.fromEntries(NUMBER_QUANTITIES.map((quantity) => {
    const own = safe[quantity].sources.filter((item) => item.source !== "pi.dev");
    const pi = PI_QUANTITIES.includes(quantity) ? statements[quantity] : null;
    return [quantity, pi === null ? own : [...own, statement("pi.dev", { value: pi, scope: quantity === "input_window" ? "window" : null, date: statements.date })]];
  })) as Record<NumberQuantity, SourceValue[]>;
  const price = safe.price.sources.filter((item) => item.source !== "pi.dev");
  if (statements.price !== null && facts.access !== "subscription") {
    const { input, output, cache_read, cache_write, tiers } = statements.price;
    price.push({ source: "pi.dev", withheld: false, input, output, cache_read, cache_write, cache_write_lifetimes: [], tiers: tiers.map((tier) => ({ ...tier })), date: statements.date, evidence_url: null });
  }
  return resettle(safe, numbers, price, facts);
}

/** The inverse of `layPi`: pi's items taken off, and each quantity settled again. `withoutPi(layPi(x, s, f), f)` is x. */
export function withoutPi(safe: SafeValues, facts: PiLayFacts): SafeValues {
  const numbers = Object.fromEntries(NUMBER_QUANTITIES.map((quantity) => [quantity, safe[quantity].sources.filter((item) => item.source !== "pi.dev")])) as Record<NumberQuantity, SourceValue[]>;
  return resettle(safe, numbers, safe.price.sources.filter((item) => item.source !== "pi.dev"), facts);
}

/** Strictly eligible missing limit and complete API price fills from LiteLLM (lowest priority, never cache TTLs). */
export interface LitellmStatements {
  date: string | null;
  input_window?: number | null;
  max_output?: number | null;
  price?: { input: number; output: number; cache_read: number | null; cache_write: number | null } | null;
}

/**
 * Lay strictly eligible missing LiteLLM statements over `safe`.
 * Never overrides or appends onto a quantity that any higher source states or explicitly withholds, never fills cache
 * lifetimes, and never writes a price onto a non-API entry. Pure; returns a new object when any field fills.
 */
export function layLitellm(safe: SafeValues, statements: LitellmStatements, access: EntryAccess): SafeValues {
  let input_window = safe.input_window;
  if (
    typeof statements.input_window === "number" &&
    Number.isSafeInteger(statements.input_window) &&
    statements.input_window > 0 &&
    safe.input_window.value === null &&
    safe.input_window.sources.length === 0 &&
    !withheldOnPurpose(safe.input_window)
  ) {
    input_window = {
      ...safeNumber("input_window", [statement("litellm", { value: statements.input_window, scope: "input", date: statements.date })], [], safe.input_window.window_tokens),
      unknown_reason: safe.input_window.unknown_reason,
    };
  }

  let max_output = safe.max_output;
  if (
    typeof statements.max_output === "number" &&
    Number.isSafeInteger(statements.max_output) &&
    statements.max_output > 0 &&
    safe.max_output.value === null &&
    safe.max_output.sources.length === 0 &&
    !withheldOnPurpose(safe.max_output)
  ) {
    max_output = {
      ...safeNumber("max_output", [statement("litellm", { value: statements.max_output, scope: null, date: statements.date })]),
      unknown_reason: safe.max_output.unknown_reason,
    };
  }

  let price = safe.price;
  if (
    access === "api" &&
    statements.price !== undefined &&
    statements.price !== null &&
    safe.price.source === null &&
    safe.price.sources.length === 0
  ) {
    price = settlePrice(
      [
        {
          source: "litellm",
          withheld: false,
          input: statements.price.input,
          output: statements.price.output,
          cache_read: statements.price.cache_read,
          cache_write: statements.price.cache_write,
          cache_write_lifetimes: [],
          tiers: [],
          date: statements.date,
          evidence_url: null,
        },
      ],
      false,
    );
  }

  const out = { input_window, max_output, cache_short: safe.cache_short, cache_long: safe.cache_long, price };
  return { ...out, differing: SAFE_QUANTITIES.filter((quantity) => out[quantity].agreement === "differ") };
}

// ---- the copies (5.2)

const basisOf = (safe: SafeValue): "measured" | "documented" | "none" => (safe.value === null ? "none" : safe.source === "measured" ? "measured" : "documented");
const recordSource = (safe: SafeValue): Exclude<ValueSource, "measured"> | null =>
  safe.value === null || safe.source === null ? null : safe.source === "measured" ? "providers.dev" : safe.source;

/**
 * Copy the safe values of an entry into the records that carried them (5.2): the input window, the two lifetime
 * profiles, and `pricing` where the price is pi's (`pricingOfPi`); a price of providers.dev or models.dev is already
 * `pricing`. Nothing else writes these keys. Returns the same object.
 */
export function mirror(extension: ModelExtension): ModelExtension {
  const { safe } = extension;
  const window = extension.limits.input_window;
  const input = safe.input_window;
  window.tokens = input.value;
  window.basis = basisOf(input);
  window.bound = input.value === null ? null : input.at_least ? "at_least" : "limit";
  window.scope = input.value === null ? null : input.scope;
  window.source = recordSource(input);
  window.date = input.value === null ? null : input.date;
  for (const [profile, key] of [["short", "cache_short"], ["long", "cache_long"]] as const) {
    const record = extension.cache.lifetime[profile];
    const value = safe[key];
    record.safe_s = value.value;
    record.basis = basisOf(value);
    record.source = recordSource(value);
    record.date = value.value === null ? null : value.date;
  }
  if (safe.price.source === "pi.dev" && safe.price.sources[0]) {
    extension.pricing = pricingOfPi(safe.price.sources[0], extension.access);
  } else if (safe.price.source === "litellm" && safe.price.sources[0]) {
    extension.pricing = pricingOfLitellm(safe.price.sources[0], extension.access);
  }
  return extension;
}

/** The safe values of an entry no source states anything about. */
export function emptySafeValues(): SafeValues {
  const none = (unit: SafeValue["unit"]): SafeValue => ({ value: null, unit, at_least: false, scope: null, window_tokens: null, source: null, date: null, agreement: "none", sources: [], unknown_reason: null });
  return {
    input_window: none("tokens"),
    max_output: none("tokens"),
    cache_short: none("seconds"),
    cache_long: none("seconds"),
    price: { source: null, date: null, agreement: "none", differs: [], sources: [] },
    differing: [],
  };
}
