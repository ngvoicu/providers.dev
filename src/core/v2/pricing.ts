import type { z } from "zod";
import { durationSeconds } from "../cache.ts";
import { isIntroEvidence } from "../introductory.ts";
import { isObject, type Json, type JsonObject } from "../merge.ts";
import { conditionOf as sourceCondition, pricingOf, product } from "../policies.ts";
import { ConditionSchema, type PricingRule } from "../policy-contract.ts";
import type { PublishedModel } from "../schema.ts";
import { ext } from "../schema.ts";
import { type Evidence, Rates, type Card, type Option, type Predicate, type Source } from "./contract.ts";
import { durationId, meterMatches, scopesOf, writeMatches, type Scope } from "./conditions.ts";
import { compactTable, intersect, normalizeBatch, pruneDate, structuralKey, type Rule } from "./rules.ts";
import { isInstant } from "./select.ts";

export type RateTables = z.infer<typeof Rates>;
export type RawPrice = z.infer<typeof Evidence>["raw_prices"][number];
type TextCard = z.infer<typeof Card>;
type SourceName = z.infer<typeof Source>;
type Slot = { meter: string; currency: string | null; unit: string | null; per: number | null; write?: string };
type Update = { rule: PricingRule; scopes: Scope[] };
type LoginTier = Pick<z.infer<typeof Option>, "value" | "when">;

export const emptyRates = (): RateTables => ({ text: [], other: [], withheld: [] });
const emptyCard = (): TextCard => ({ input: null, output: null, cache_read: null, cache_write: {} });

const textKeys = ["input", "output", "cache_read", "cache_write"] as const;
const isText = (slot: Slot): boolean => textKeys.some((key) => slot.meter === `text.${key}`) &&
  slot.currency === "USD" && slot.unit === "token" && slot.per === 1_000_000;
const slotOf = (rule: PricingRule) => ({
  meter: rule.meter, currency: rule.currency, unit: rule.unit?.name ?? null, per: rule.unit?.quantity ?? null,
});

type Values = (number | null)[];
function materialize(slots: Slot[], updates: Update[], options: CompilePriceOptions, guardTiers = false): Rule<Values>[] {
  if (slots.length === 0) return [];
  const active = updates.filter(({ rule }) => slots.some((slot) => meterMatches(rule.meter, slot.meter)));
  const guards = active.flatMap(({ scopes }) => scopes.map((item) => item.when));
  const named = new Set(guards.flatMap(({ service_tier }) => service_tier === undefined ? [] : [service_tier]));
  const inherited = options.sourceModel !== options.model;
  const regional = !inherited && (options.globalScope || guards.some(({ region }) => region !== undefined));
  const regions = regional ? [...new Set(["global", ...guards.flatMap(({ region }) => region === undefined ? [] : [region])])] : [];
  const batch = guards.some((when) => when.batch !== undefined);
  const scopeTier = (service_tier: string): Predicate => ({
    service_tier,
    ...(batch && (inherited || (service_tier !== "standard" && !guards.some((guard) =>
      guard.service_tier === service_tier && guard.batch === true))) ? { batch: false } : {}),
  });
  // Named tiers are available on a login only where its own controls establish the choice.
  const tierScopes: Predicate[] = options.loginTiers !== null ? [scopeTier("standard"), ...options.loginTiers.flatMap(({ value, when }) => {
    if (value === "standard" || !named.has(value)) return [];
    const scope = intersect(scopeTier(value), when);
    return scope ? [scope] : [];
  })] : named.size > 0 || guardTiers ? [...new Set(["standard", ...named])].map(scopeTier) : [{}];
  const partitions = regions.length > 0
    ? tierScopes.flatMap((when) => regions.map((region) => ({ ...when, region })))
    : tierScopes;

  let table: Rule<Values>[] = partitions.map((when) => ({ when, value: slots.map(() => null) }));
  for (const { rule, scopes } of active) {
    const patches = scopes.flatMap(({ when, fields, write }) => {
      if (inherited && (when.batch === true || (when.region !== undefined && when.region !== "global"))) return [];
      const guard = { ...when };
      if (inherited) delete guard.region;
      return table.flatMap((row) => {
        const overlap = intersect(row.when, guard);
        if (!overlap) return [];
        const value = row.value.map((amount, i) => {
          const slot = slots[i]!;
          if (!meterMatches(rule.meter, slot.meter) || !writeMatches(slot.write ?? "*", write)) return amount;
          // Absolute overrides replace one meter within their own unit. Multipliers operate only on established prices.
          if (rule.operation === "set" && structuralKey(slotOf(rule)) !== structuralKey(slotOfSlot(slot))) return amount;
          if (fields.length > 0 || rule.applies_to !== "all_usage") return null;
          if (rule.operation === "set") return rule.amount;
          return amount === null ? null : product(amount, rule.amount);
        });
        return [{ when: overlap, value }];
      });
    });
    table = compactTable([...patches, ...table]);
  }
  return partitions.flatMap((partition) => normalizeBatch(table.filter(({ when }) =>
    structuralKey(intersect(when, partition)) === structuralKey(when))));
}
const slotOfSlot = ({ meter, currency, unit, per }: Slot): Omit<Slot, "write"> => ({ meter, currency, unit, per });

function textCard(slots: Slot[], values: Values, writes: ReadonlyMap<string, string> | undefined): TextCard {
  const result = emptyCard();
  slots.forEach((slot, i) => {
    const key = slot.meter.slice(5) as (typeof textKeys)[number];
    if (key !== "cache_write") result[key] = values[i]!;
    else if (!writes || slot.write === "*" || writes.has(slot.write!)) {
      result.cache_write[writes?.get(slot.write!) ?? slot.write!] = values[i]!;
    }
  });
  return result;
}

function sourceAt(model: PublishedModel, path: string): Json | undefined {
  let value: Json | undefined = model;
  for (const part of path.split("/").slice(1)) {
    const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
    value = Array.isArray(value) ? value[Number(key)] : isObject(value) ? value[key] : undefined;
  }
  return value;
}

function pointerOf(rule: PricingRule): string {
  if (!rule.source_path) return "/providers_dev/pricing/rules";
  if (rule.source_path.startsWith("cost.multipliers")) {
    return "/cost";
  }
  const parts = rule.source_path.split(".");
  // The meter's original subtree contains the ordinary amount, predicates and all its overrides.
  return "/" + parts.slice(0, parts[1] === "web_search" ? 2 : 3).join("/");
}

function startPassed(op: string, value: string, generatedAt: string): boolean {
  if (isInstant(value) && isInstant(generatedAt)) {
    const valMs = Date.parse(value);
    const genMs = Date.parse(generatedAt);
    return (op === "gte" && valMs <= genMs) || (op === "gt" && valMs < genMs);
  }
  const day = generatedAt.slice(0, 10);
  return (op === "gte" && value <= day) || (op === "gt" && value < day);
}

function pastStart(raw: Json, generatedAt: string): boolean {
  if (!isObject(raw)) return false;
  const { field, op, value } = raw;
  return field === "request.date" && typeof op === "string" && typeof value === "string" && startPassed(op, value, generatedAt);
}

function foldStart(raw: Json, generatedAt: string): Json {
  if (!isObject(raw)) return raw;
  if (pastStart(raw, generatedAt)) return {};
  const out = { ...raw };
  if (isObject(raw.date)) {
    const { gt, gte, ...bounds } = raw.date;
    if (gte !== undefined && (typeof gte !== "string" || !startPassed("gte", gte, generatedAt))) bounds.gte = gte;
    if (gt !== undefined && (typeof gt !== "string" || !startPassed("gt", gt, generatedAt))) bounds.gt = gt;
    if (Object.keys(bounds).length === 0) delete out.date;
    else out.date = bounds;
  }
  for (const group of ["all", "any"] as const) {
    const items = raw[group];
    if (!Array.isArray(items)) continue;
    const folded = items.map((item) => foldStart(item, generatedAt));
    const remaining = folded.filter((item) => !isObject(item) || Object.keys(item).length !== 0);
    if (remaining.length === 0 || (group === "any" && remaining.length !== items.length)) delete out[group];
    else out[group] = remaining;
  }
  return out;
}

/** Preserve a still-applicable unsupported source predicate verbatim. Archive executable dates that have passed. */
export function currentOriginal(value: Json, generatedAt: string): Json {
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      if (!isObject(item) || !isObject(item.when)) return [currentOriginal(item, generatedAt)];
      const { when, ...rest } = item;
      const normalized = ConditionSchema.safeParse(when);
      const scopes = scopesOf(normalized.success ? normalized.data : sourceCondition(when), [], generatedAt);
      const active = scopes.filter(({ when }) => pruneDate(when, generatedAt));
      if (active.length === 0) return [];
      if (active.some(({ fields }) => fields.length !== 0)) return [currentOriginal(item, generatedAt)];
      const current = foldStart(when, generatedAt);
      return [currentOriginal({ ...rest, when: isObject(current) && Object.keys(current).length === 0 ? (normalized.success ? null : {}) : current }, generatedAt)];
    });
  }
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, currentOriginal(child, generatedAt)]));
}


export interface CompilePriceOptions {
  model: PublishedModel;
  sourceModel: PublishedModel;
  generatedAt: string;
  loginTiers: readonly LoginTier[] | null;
  writes?: ReadonlyMap<string, string>;
  vercelFable?: boolean;
  globalScope?: boolean;
}

type DateBounds = { from: string | null; until: string | null };

function clipRange<T>(rows: readonly Rule<T>[], date_range: DateBounds): Rule<T>[] {
  return rows.flatMap(({ when, value }) => {
    const scoped = intersect(when, { date_range });
    return scoped ? [{ when: scoped, value }] : [];
  });
}

function mergeIntro<T>(pre: readonly Rule<T>[], post: readonly Rule<T>[], listFrom: string): Rule<T>[] {
  if (structuralKey(pre) === structuralKey(post)) return compactTable(post);
  return compactTable([
    ...clipRange(pre, { from: null, until: listFrom }),
    ...clipRange(post, { from: listFrom, until: null }),
  ]);
}

function unfoldedIntroCost(model: PublishedModel): JsonObject | undefined {
  const change = ext(model).provenance.find((item) =>
    item.path === "cost" && item.op === "set" && item.had_upstream && isObject(item.upstream) &&
    item.evidence.some((citation) => isIntroEvidence(citation.note)));
  return change && isObject(change.upstream) ? change.upstream : undefined;
}

function compileRuleSet(
  rules: readonly PricingRule[],
  options: CompilePriceOptions,
  rawSource: PublishedModel,
  apis: readonly string[],
  source: SourceName,
  citations: RawPrice["citations"],
  guardTiers: boolean,
) {
  const { generatedAt, writes } = options;
  const slots = new Map<string, Slot>();
  const updates: Update[] = [];
  const raw = new Map<string, RawPrice>();
  const withheld = new Map<string, RateTables["withheld"][number]>();

  for (const rule of rules) {
    const scopes = scopesOf(rule.when, apis, generatedAt).flatMap(({ when, fields, write }) => {
      const current = pruneDate(when, generatedAt);
      return current ? [{ when: current, fields, ...(write ? { write } : {}) }] : [];
    });
    if (scopes.length === 0) continue;
    if (rule.operation === "set") {
      for (const { write } of scopes) {
        const slot = { ...slotOf(rule), ...(rule.meter.endsWith(".cache_write") ? { write: write ?? "*" } : {}) };
        slots.set(structuralKey(slot), slot);
      }
    }
    updates.push({ rule, scopes });
    if (scopes.some(({ fields }) => fields.length > 0) || rule.applies_to !== "all_usage") {
      const pointer = pointerOf(rule);
      const original = currentOriginal(sourceAt(rawSource, pointer) ?? (rule as unknown as Json), generatedAt);
      raw.set(structuralKey([rule.meter, pointer]), { meter: rule.meter, source, pointer, original, citations });
    }
  }
  for (const { rule, scopes } of updates) {
    for (const { when, fields, write } of scopes) {
      const unresolved = rule.applies_to === "all_usage" ? fields : [...fields, "applies_to"];
      if (unresolved.length === 0) continue;
      for (const meter of new Set([...slots.values()].map((slot) => slot.meter))) {
        if (!meterMatches(rule.meter, meter)) continue;
        const item = { meter, when: write ? { ...when, cache_hint: write } : when, reason: "unsupported_condition" as const, fields: unresolved };
        withheld.set(structuralKey(item), item);
        const pointer = pointerOf(rule);
        const sourceRaw = raw.get(structuralKey([rule.meter, pointer]));
        if (sourceRaw) raw.set(structuralKey([meter, pointer]), { ...sourceRaw, meter });
      }
    }
  }

  const textSlots = [...slots.values()].filter(isText);
  let text = materialize(textSlots, updates, options, guardTiers).map(({ when, value }) => ({ when, value: textCard(textSlots, value, writes) }));
  if (options.vercelFable) {
    // The approved contract adds the independently stated hour rate to the route's five-minute quote.
    text = text.map(({ when, value }) => ({ when, value: { ...value, cache_write: { ...value.cache_write, "1h": when.batch === true ? null : 16 } } }));
  }
  const group = new Map<string, Slot[]>();
  for (const slot of slots.values()) {
    if (isText(slot)) continue;
    const key = structuralKey(slotOfSlot(slot));
    (group.get(key) ?? group.set(key, []).get(key)!).push(slot);
  }
  const other = new Map([...group.entries()].map(([key, items]) => [key, {
    slot: slotOfSlot(items[0]!),
    rates: compactTable(materialize(items, updates, { ...options, globalScope: false }).flatMap(({ when, value }) => items.map((slot, i) => ({
      when: slot.write && slot.write !== "*" ? { ...when, cache_hint: slot.write } : when,
      value: value[i]!,
    })))),
  }]));
  return { text, other, withheld, raw };
}

export function compileRates(options: CompilePriceOptions): { rates: RateTables; raw: RawPrice[] } {
  const { model, sourceModel, generatedAt } = options;
  const x = ext(model);
  const source: SourceName = x.safe.price.source ?? "models.dev";
  const citations = x.pricing.evidence.flatMap((item) => item.date === null ? [] : [{ ...item, date: item.date }]);
  const apis = Object.keys(isObject(model.api) ? model.api : {});
  const declaredTiers = x.request_controls.items.find((item) => item.id === "service_tier")?.options;
  const guardTiers = declaredTiers?.some(({ value }) => typeof value === "string" && value !== "standard") ?? false;

  const post = compileRuleSet(x.pricing.rules ?? [], options, sourceModel, apis, source, citations, guardTiers);
  let text = post.text;
  let other = [...post.other.values()].map(({ slot, rates }) => ({ ...slot, rates }));
  let withheld = [...post.withheld.values()];
  const raw = new Map(post.raw);

  const intro = x.pricing.introductory;
  if (intro && intro.list_from > generatedAt.slice(0, 10)) {
    const before: DateBounds = { from: null, until: intro.list_from };
    const after: DateBounds = { from: intro.list_from, until: null };
    const unfolded = unfoldedIntroCost(sourceModel);
    if (unfolded) {
      const preRules = pricingOf({ cost: unfolded }, "api", null, []).rules ?? [];
      const pre = compileRuleSet(preRules, options, { ...sourceModel, cost: unfolded }, apis, source, citations, guardTiers);
      text = mergeIntro(pre.text, post.text, intro.list_from);
      other = [...new Set([...post.other.keys(), ...pre.other.keys()])].flatMap((key) => {
        const preMeter = pre.other.get(key);
        const postMeter = post.other.get(key);
        const slot = (postMeter ?? preMeter)!.slot;
        const rates = preMeter && postMeter
          ? mergeIntro(preMeter.rates, postMeter.rates, intro.list_from)
          : preMeter ? clipRange(preMeter.rates, before) : clipRange(postMeter!.rates, after);
        return rates.length > 0 ? [{ ...slot, rates }] : [];
      });
      if (structuralKey([...pre.withheld.values()]) !== structuralKey([...post.withheld.values()])) {
        const merged = new Map<string, RateTables["withheld"][number]>();
        for (const [items, bounds] of [[pre.withheld.values(), before], [post.withheld.values(), after]] as const) {
          for (const item of items) {
            const when = intersect(item.when, { date_range: bounds });
            if (!when) continue;
            const next = { ...item, when };
            merged.set(structuralKey(next), next);
          }
        }
        withheld = [...merged.values()];
      }
      for (const [key, value] of pre.raw) {
        if (!raw.has(key)) raw.set(key, value);
      }
    } else {
      text = [
        ...text.flatMap(({ when }) => {
          const scoped = intersect(when, { date_range: before });
          if (!scoped) return [];
          return [{
            when: scoped,
            value: (when.service_tier === undefined || when.service_tier === "standard") && when.batch !== true && when.region !== "regional"
              ? { ...emptyCard(), input: intro.price_in, output: intro.price_out } : emptyCard(),
          }];
        }),
        ...clipRange(text, after),
      ];
    }
  }
  return {
    rates: Rates.parse({ text: compactTable(text), other, withheld }),
    raw: [...raw.values()],
  };
}

export { writePrice } from "./select.ts";

export function defaultWriteId(model: PublishedModel): string | null {
  const x = ext(model);
  const control = x.request_controls.items.find((item) => item.id === "cache.retention");
  const value = control?.default?.value;
  if (typeof value === "string") {
    const seconds = durationSeconds(value);
    return seconds === undefined ? value : durationId(seconds);
  }
  const writes = x.pricing.rules?.flatMap((rule) => rule.meter === "text.cache_write"
    ? scopesOf(rule.when).flatMap(({ write }) => write ? [write] : []) : []) ?? [];
  return [...new Set(writes)].sort((a, b) => (durationSeconds(a) ?? Infinity) - (durationSeconds(b) ?? Infinity))[0] ?? null;
}
