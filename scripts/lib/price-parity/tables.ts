import { ext, type Catalog } from "../../../src/core/schema.ts";
import type { CardJSON as Card, Predicate, ReadingJSON as Reading } from "../../../src/core/v3/contract.ts";
import { entryBuilder } from "../../../src/core/v3/entries.ts";
import { projectCache, projectPrice } from "../../../src/core/v3/projection.ts";
import { structuralKey } from "../../../src/core/v3/select.ts";
import { ratesOf, type Rates, type ReadingPricing } from "./rates.ts";
import { said, whenText, type PriceDifference, type PricePage } from "./report.ts";

/**
 * The `price` /api/v3/readings must serve for each entry (plus build-time withheld meters), by ref: what the page's
 * own entry compiles to, as the publication compiles and projects it (src/core/v3/entries.ts + projection.ts).
 */
export function pageTables(catalog: Catalog, generatedAt: string, datasetVersion: string) {
  const build = entryBuilder(catalog, { contract_version: 3, dataset_version: datasetVersion, generated_at: generatedAt });
  const pricing = new Map<string, ReadingPricing>();
  const cache = new Map<string, Reading["cache"]>();
  const authored = new Map<string, PricePage["pricing"]>();
  for (const [provider, { models }] of Object.entries(catalog)) {
    for (const model of Object.values(models)) {
      const { data } = build({ provider, model, listing: null });
      const ref = `${provider}/${model.id}`;
      const projectedPrice = projectPrice(data);
      const projectedCache = projectCache(data);
      pricing.set(ref, {
        price: projectedPrice === undefined ? undefined : (JSON.parse(JSON.stringify(projectedPrice)) as Reading["price"]),
        withheld: data.pricing.rates.withheld,
      });
      cache.set(ref, projectedCache);
      authored.set(ref, ext(model).pricing);
    }
  }
  return { pricing, cache, authored };
}

type Row<T> = { when: Predicate; value: T };

/** The differences of two decision tables, row by row: its condition, then each part of its value. */
export function tableDifferences<T>(field: string, page: readonly Row<T>[], api: readonly Row<T>[], parts: (value: T) => Record<string, unknown>, push: (item: PriceDifference) => void): void {
  const pageKeys = page.map((row) => structuralKey(row.when));
  const apiKeys = api.map((row) => structuralKey(row.when));
  // The same rows in another order: the order is the meaning of a decision table (the first row that holds decides).
  if (pageKeys.length === apiKeys.length && pageKeys.join("\n") !== apiKeys.join("\n") && [...pageKeys].sort().join("\n") === [...apiKeys].sort().join("\n")) {
    push({ field: `${field}: rule order`, page: page.map((row) => whenText(row.when)).join(" → "), api: api.map((row) => whenText(row.when)).join(" → ") });
    return;
  }
  for (let i = 0; i < Math.max(page.length, api.length); i += 1) {
    const ours = page[i];
    const theirs = api[i];
    if (!ours || !theirs || structuralKey(ours.when) !== structuralKey(theirs.when)) {
      push({ field: `${field}[${i}] when`, page: ours ? whenText(ours.when) : "no row", api: theirs ? whenText(theirs.when) : "no row" });
      continue;
    }
    const a = parts(ours.value);
    const b = parts(theirs.value);
    for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])]) {
      if (structuralKey(a[key]) !== structuralKey(b[key])) push({ field: `${field}[${i}] ${whenText(ours.when)} ${key}`, page: said(a[key]), api: said(b[key]) });
    }
  }
}

const cardParts = (card: Card | null): Record<string, unknown> => (card === null ? { card: null } : {
  input: card.input, output: card.output, cache_read: card.cache_read,
  ...Object.fromEntries(Object.entries(card.cache_write ?? {}).map(([key, value]) => [`cache_write[${JSON.stringify(key)}]`, value])),
});
const meterKey = (meter: Rates["other"][number]): string => `${meter.meter} (${meter.currency ?? "no currency"} per ${meter.per ?? "?"} ${meter.unit ?? "unit unknown"})`;

function ratesDifferences(field: string, page: Rates, api: Rates, push: (item: PriceDifference) => void): void {
  tableDifferences(`${field}.text`, page.text, api.text, cardParts, push);
  for (const key of new Set([...page.other, ...api.other].map(meterKey))) {
    const ours = page.other.filter((meter) => meterKey(meter) === key);
    const theirs = api.other.filter((meter) => meterKey(meter) === key);
    if (ours.length !== 1 || theirs.length !== 1) {
      push({ field: `${field}.other ${key} meter count`, page: said(ours.length), api: said(theirs.length) });
      continue;
    }
    tableDifferences(`${field}.other ${key}`, ours[0]!.rates, theirs[0]!.rates, (value) => ({ value }), push);
  }
  const withheld = (rates: Rates) => rates.withheld.map(structuralKey).sort();
  const a = withheld(page);
  const b = withheld(api);
  if (structuralKey(a) !== structuralKey(b)) push({ field: `${field}.withheld`, page: said(page.withheld), api: said(api.withheld) });
}

/** Check 1: the differences of the served price from the price the page's own entry compiles to. */
export function pricingDifferences(page: ReadingPricing, api: ReadingPricing): PriceDifference[] {
  const found: PriceDifference[] = [];
  const push = (item: PriceDifference): void => void found.push(item);
  ratesDifferences("price", ratesOf(page.price, page.withheld), ratesOf(api.price, api.withheld), push);
  tableDifferences("price.billing", page.price?.billing ?? [], api.price?.billing ?? [], (value) => ({ value }), push);
  const ref = (p: Reading["price"]) => {
    const r = p?.reference;
    if (!r) return null;
    return r.status === "known" ? { status: r.status, ref: r.ref } : { status: r.status, reason: r.reason };
  };
  if (structuralKey(ref(page.price)) !== structuralKey(ref(api.price))) push({ field: "price.reference", page: said(ref(page.price)), api: said(ref(api.price)) });
  const refRates = (p: Reading["price"]): Rates | undefined => {
    const r = p?.reference;
    if (r?.status !== "known") return undefined;
    return (r.text?.length ?? 0) > 0 || (r.other?.length ?? 0) > 0 ? ratesOf(r) : undefined;
  };
  const pageRates = refRates(page.price);
  const apiRates = refRates(api.price);
  if (pageRates && apiRates) ratesDifferences("price.reference", pageRates, apiRates, push);
  else if (pageRates || apiRates) push({ field: "price.reference.rates", page: pageRates ? "the reference's own rates" : "none", api: apiRates ? "the reference's own rates" : "none" });
  const stamp = (p: Reading["price"]) => ({ source: p?.source ?? null, date: p?.date ?? null });
  if (structuralKey(stamp(page.price)) !== structuralKey(stamp(api.price))) push({ field: "price.stamp", page: said(stamp(page.price)), api: said(stamp(api.price)) });
  if (structuralKey(page.price?.conditions ?? []) !== structuralKey(api.price?.conditions ?? [])) push({ field: "price.conditions", page: said(page.price?.conditions ?? []), api: said(api.price?.conditions ?? []) });
  return found;
}
