// Introductory prices on imported entries: an entry shows the price that follows an introductory or promotional
// price, not that price (the owner's word, 2026-11-30). Which dated rule of which entry is one is never guessed from
// its shape: data/authored/introductory-prices.yaml names each, and the build folds exactly those. Each fold carries
// the day providers.dev wrote or last reviewed it; a later sync that drops or changes the named rule is not folded,
// and the build says so (resolve(): introductory-price-unmatched).
import { z } from "zod";
import { HttpUrl } from "./http-url.ts";
import { clone, deepEqual, isObject, type Json, type JsonObject } from "./merge.ts";
import type { IntroductoryFold } from "./schema.ts";
import type { IntroductoryPrice } from "./policy-contract.ts";
import { pricingOf } from "./policies.ts";
import { priceAt } from "./price-at.ts";

/** A price times a factor, without the float's noise (0.075 × 1.1 is 0.0825, not 0.08250000000000002). */
const times = (price: number, factor: number): number => Number((price * factor).toPrecision(12));

/** Every price under `node` times `factor`: models.dev's "a plain number multiplies every price in the cost". */
function scaleAll(node: Json, factor: number): Json {
  if (typeof node === "number") return times(node, factor);
  if (Array.isArray(node)) return node.map((item) => scaleAll(item, factor));
  if (!isObject(node)) return node;
  return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, key === "when" ? clone(value) : scaleAll(value, factor)]));
}

/**
 * The prices under `node` times `factor`, as models.dev applies a multiplier: a number multiplies every price under
 * it, an object only the prices it names. A multiplier applies after the overrides, so an override's price of a
 * part the factor names is multiplied too.
 */
function scale(node: Json, factor: Json): Json {
  if (typeof factor === "number") return scaleAll(node, factor);
  if (!isObject(factor) || !isObject(node)) return clone(node);
  const out = clone(node);
  for (const [key, part] of Object.entries(factor)) if (out[key] !== undefined) out[key] = scale(out[key] as Json, part);
  if (Array.isArray(out.overrides) && !("overrides" in factor)) {
    out.overrides = out.overrides.map((override) => {
      if (!isObject(override)) return override;
      const { when, ...prices } = override;
      return { when: clone(when) as Json, ...(scale(prices, factor) as JsonObject) };
    });
  }
  return out;
}

function deepMerge(base: JsonObject, over: JsonObject): JsonObject {
  const out = clone(base);
  for (const [key, value] of Object.entries(over)) {
    const here = out[key];
    out[key] = isObject(here) && isObject(value) ? deepMerge(here, value) : clone(value);
  }
  return out;
}

/** Every override of the cost with the condition `when`, taken out of its list and laid on the prices it belongs to. */
function foldOverrides(node: JsonObject, when: Json): { node: JsonObject; prices: JsonObject } {
  let out = clone(node);
  const prices: JsonObject = {};
  if (Array.isArray(out.overrides)) {
    const kept: Json[] = [];
    for (const override of out.overrides) {
      if (isObject(override) && deepEqual(override.when, when)) {
        const { when: _when, ...set } = override;
        Object.assign(prices, deepMerge(prices, set));
      } else kept.push(override);
    }
    if (kept.length > 0) out.overrides = kept;
    else delete out.overrides;
    out = deepMerge(out, prices);
  }
  for (const [key, value] of Object.entries(out)) {
    if (key === "multipliers" || key === "overrides" || !isObject(value)) continue;
    const below = foldOverrides(value, when);
    out[key] = below.node;
    if (Object.keys(below.prices).length > 0) prices[key] = below.prices;
  }
  return { node: out, prices };
}

const compact = (value: unknown): string => JSON.stringify(value);

/**
 * The cost with the named rule folded: from a `gte` date, the price that day on (a multiplier's factor laid on the
 * prices, an override's prices laid over them); before an `lt` date, the price after it (the multiplier dropped).
 * `problem` when the cost no longer has that rule as the file names it: then nothing is folded.
 */
export function foldIntroductory(cost: Json | undefined, fold: Pick<IntroductoryFold, "when" | "factor" | "sets">): { cost: JsonObject } | { problem: string } {
  if (!isObject(cost)) return { problem: "the entry has no price" };
  const when = fold.when as unknown as Json;
  const from = "gte" in fold.when.date;
  if (fold.factor !== undefined) {
    const multipliers = Array.isArray(cost.multipliers) ? cost.multipliers : [];
    const found = multipliers.filter((item) => isObject(item) && deepEqual(item.when, when)) as JsonObject[];
    if (found.length === 0) return { problem: `models.dev no longer has a multiplier with the condition ${compact(when)}` };
    if (found.length > 1) return { problem: `models.dev has ${found.length} multipliers with the condition ${compact(when)}` };
    const [rule] = found as [JsonObject];
    const { when: _when, factor, ...rest } = rule;
    if (Object.keys(rest).length > 0) return { problem: `the multiplier with the condition ${compact(when)} now has ${Object.keys(rest).join(", ")} besides its factor` };
    if (!deepEqual(factor, fold.factor)) return { problem: `the multiplier with the condition ${compact(when)} now has the factor ${compact(factor)}, not ${compact(fold.factor)}` };
    const { multipliers: _all, ...prices } = cost;
    const left = multipliers.filter((item) => item !== rule);
    const folded = (from ? scale(prices, factor as Json) : clone(prices)) as JsonObject;
    return { cost: { ...folded, ...(left.length > 0 ? { multipliers: clone(left) } : {}) } };
  }
  const { node, prices } = foldOverrides(cost, when);
  if (Object.keys(prices).length === 0) return { problem: `models.dev no longer has an override with the condition ${compact(when)}` };
  if (!deepEqual(prices, fold.sets)) return { problem: `the overrides with the condition ${compact(when)} now set ${compact(prices)}, not ${compact(fold.sets)}` };
  return { cost: node };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const spoken = (day: Date): string => `${MONTHS[day.getUTCMonth()]} ${day.getUTCDate()}, ${day.getUTCFullYear()}`;

/** The evidence sentence of a folded entry: which price is not shown, and until when. */
export function introductoryNote(fold: Pick<IntroductoryFold, "when">): string {
  const change = "gte" in fold.when.date ? fold.when.date.gte : fold.when.date.lt;
  const first = new Date(`${change}T00:00:00Z`);
  const last = new Date(first.getTime() - 86_400_000);
  return `models.dev gives this entry an introductory price, ending ${spoken(last)}; it is not shown: the entry shows the price that follows it, from ${spoken(first)}.`;
}

const INTRO_EVIDENCE_RE = /^models\.dev gives this entry an introductory price, ending .+ from ([A-Z][a-z]+ \d{1,2}, \d{4})\.$/;

/** Identify the generated evidence note attached when resolve() folds an introductory rule. */
export function isIntroEvidence(note: string | null | undefined): boolean {
  return INTRO_EVIDENCE_RE.test(note ?? "");
}

/** Identify the generated evidence of a list price whose introductory period has ended. */
export function expiredIntroEvidence(note: string | null | undefined, at: number): boolean {
  const match = INTRO_EVIDENCE_RE.exec(note ?? "");
  return match !== null && Date.parse(`${match[1]} UTC`) <= at;
}

export const ARCHIVED_INTRO_EVIDENCE = "The archived models.dev import records the introductory tariff.";

export const PromotionNotes = z.array(z.strictObject({
  url: HttpUrl,
  starts_with: z.array(z.string().min(1)).min(1),
  after: z.array(z.strictObject({ at: z.iso.datetime(), note: z.string().min(1).optional() })).min(1)
    .refine((items) => items.every((item, index) => index === 0 || Date.parse(item.at) > Date.parse(items[index - 1]!.at)), "Display changes must be strictly ordered by instant."),
}));
export type PromotionNote = z.infer<typeof PromotionNotes>[number];

/** Retain the citation and show only terms still in scope at the publication time. */
export function pricingCitationView(at: number, promotions: readonly PromotionNote[] = []) {
  return <T extends { url: string; note: string | null }>(citation: T): T => {
    const { note } = citation;
    if (note === null) return citation;
    if (expiredIntroEvidence(note, at)) return { ...citation, note: ARCHIVED_INTRO_EVIDENCE };
    const change = promotions.find(({ url, starts_with }) => url === citation.url && starts_with.some((prefix) => note.startsWith(prefix)))?.after
      .findLast((item) => Date.parse(item.at) <= at);
    if (change === undefined) return citation;
    return { ...citation, note: change.note ?? "The linked source records the expired promotion." };
  };
}

/** The day a fold's list price begins: the day of a `gte` rule, the end of an `lt` one. */
const listFrom = (fold: Pick<IntroductoryFold, "when">): string => ("gte" in fold.when.date ? fold.when.date.gte : fold.when.date.lt);

/**
 * `pricing.introductory` of an entry whose cost the build folded: the first day of the list price it shows (the
 * latest of its folds), the last day of the introductory price, and the text price of models.dev's cost as imported
 * (`cost`, before any fold) on that last day, the price a request pays until then. Null without a cost.
 */
export function introductoryPrice(folds: readonly Pick<IntroductoryFold, "when">[], cost: Json | undefined): IntroductoryPrice | null {
  if (folds.length === 0 || !isObject(cost)) return null;
  const from = folds.map(listFrom).sort().at(-1)!;
  const first = Date.parse(`${from}T00:00:00Z`);
  const until = new Date(first - 86_400_000).toISOString().slice(0, 10);
  const pricing = pricingOf({ cost }, "api", null, []);
  // The last instant of the introductory price: every rule on the date alone read as it holds then.
  const at = first - 1;
  return { list_from: from, until, price_in: priceAt(pricing, "input", at), price_out: priceAt(pricing, "output", at) };
}
