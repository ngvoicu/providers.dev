// The permanent guard of the truth standard (2026-12-11): what an entry's page prints is what /api/v3/readings gives
// the tools that read providers.dev (scripts/lib/page-api-parity.ts). Over a fixture's publication on every run, and
// over every entry of the published dataset where `npm run data` has run (as it has before `npm run check` in the
// build). The one difference allowed is labelled in the API itself: a limit the page leaves Unknown that the reading
// fills from the provider's model listing (`limits.<field>.source` "listing"). No entry is excepted by name.
//
// The price is the same rate by rate (scripts/lib/price-parity.ts, RRC-01/02), not only by its source and date: the
// reading's tables are what the page's own entry compiles to, the page's own rules give the API's price at every
// request, and the rendered entry page prints the API's figures. A rate changed in the API alone, a row moved, a tier,
// a region, a threshold, a cache rate or lifetime, a billing, a reference or a withheld meter that is not the page's,
// and a figure the page prints that is not the API's: each fails it, named (the mutations below).
import { spawnSync } from "node:child_process";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { pageApiParity, pageTables, type ParityDifference, type ParityOptions, type ParityReport } from "../scripts/lib/page-api-parity.ts";
import { isPagePublication, readPagePublication, type PagePublication } from "../scripts/lib/page-publication.ts";
import { priceValueDifferences, renderedPriceDifferences } from "../scripts/lib/price-parity.ts";
import { summarize, type Summary } from "../src/core/entries.ts";
import { derivePricing, pricingOf } from "../src/core/policies.ts";
import type { PricingRuleInput } from "../src/core/policy-contract.ts";
import { NS, type Catalog, type ModelExtension } from "../src/core/schema.ts";
import { Reading as ReadingSchema, type ProviderReadingsJSON, type ReadingJSON } from "../src/core/v3/contract.ts";
import { expandCache, structuralKey } from "../src/core/v3/select.ts";
import { ROOT } from "./helpers.ts";
import { initPagesFixture } from "./pages-fixtures.ts";

type Reading = ReadingJSON;
type Publication = PagePublication;

/** The report in a few lines, for the log and for a failing assertion's message. */
const summaryOf = (report: ParityReport): string =>
  `${report.entries} entries; the same on page and API: ${Object.entries(report.same).map(([quantity, count]) => `${quantity} ${count}`).join(", ")}; ` +
  `listing fallbacks ${report.listing.length} limits on ${new Set(report.listing.map((item) => item.ref)).size} entries (${[...new Set(report.listing.map((item) => item.ref))].join(", ") || "none"}); No cache ${report.no_cache}; ` +
  `price rate by rate: ${Object.entries(report.price).map(([key, count]) => `${key} ${JSON.stringify(count)}`).join(", ")}; differences ${report.differences.length}` +
  (report.differences.length ? `: ${report.differences.slice(0, 20).map((item) => `${item.ref} ${item.quantity}${item.field ? ` ${item.field}` : ""}: page ${item.page}, API ${item.api}`).join(" | ")}` : "");

/**
 * The parity of one entry with the reading of `ref` changed (a copy), and the page's summary of it
 * changed where `page` is given: the API changed alone, or the page alone. `options` {} is the check of the source
 * and date alone.
 */
function changed(data: Publication, ref: string, api: (reading: Reading) => void, page?: (summary: Summary) => void, options: ParityOptions = data.options): ParityReport & { found: ParityDifference[] } {
  const summary = data.summaries.get(ref)!;
  const served = data.readings.find((one) => one.provider === summary.provider)!;
  const copy = structuredClone(served.readings.find((one) => !one.listing_only && one.model === summary.model)!);
  api(copy);
  const mine = structuredClone(summary);
  page?.(mine);
  const report = pageApiParity(new Map([[ref, mine]]), [{ ...served, readings: [copy] }], options);
  return { ...report, found: report.differences.filter((item) => item.ref === ref) };
}

const fields = (found: readonly ParityDifference[]): string[] => found.map((item) => item.field ?? item.quantity);
const isRow = (when: object, expected: object): boolean => structuralKey(when) === structuralKey(expected);

describe("the page and the API on a fixture's publication", () => {
  let data: Publication;
  beforeAll(async () => {
    const fixture = await initPagesFixture();
    data = readPagePublication(join(fixture.dataDir, "published"));
  });

  it("requires the page bundle for --built even when the v3 publication is intact", async () => {
    const fixture = await initPagesFixture();
    const dir = join(fixture.dataDir, "published");
    expect(isPagePublication(dir)).toBe(true);
    renameSync(join(dir, "bundle"), join(dir, "missing-bundle"));
    const result = spawnSync(process.execPath, ["scripts/compare-readings.ts", "--built", "--dir", join(dir, "v3")], { cwd: ROOT, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("--built requires a complete page publication (bundle");
  });

  it("give every entry the same five values, with the same source and date", () => {
    const report = pageApiParity(data.summaries, data.readings);
    expect(report.entries).toBe(data.summaries.size);
    expect(report.differences, summaryOf(report)).toEqual([]);
    for (const quantity of ["price", "cache_short", "cache_long"] as const) expect(report.same[quantity], quantity).toBe(report.entries);
  });

  it("give every entry the same price rate by rate: its tables, its value at every request, its page's figures", () => {
    const report = pageApiParity(data.summaries, data.readings, data.options);
    expect(report.differences, summaryOf(report)).toEqual([]);
    expect(report.price.tables).toBe(report.entries);
    expect(report.price.rendered).toBe(report.entries);
    expect(report.price.requests).toBeGreaterThan(0);
    // This fixture has no prices. Every charge matches as a null.
    expect(report.price.nulls.same).toBe(report.price.requests);
    expect(report.price.numeric.same).toBe(0);
    expect(report.price.figures).toBeGreaterThan(0);
  });

  it("RRC-01 on every run: an entry priced as google/gemini-4-neon is, its batch output served as 15 where its page has 7.5, fails by row, request and printed figure", () => {
    // The fixture's entries have no price: one is priced here as google/gemini-4-neon is, input $3, output $15, cache
    // read $0.15, times 1.8 at the priority tier, 0.5 at the flex tier, 0.5 in a batch; compiled, read and rendered.
    const summary = [...data.summaries.values()].find((one) => one.access === "api")!;
    const ref = summary.ref;
    const usd = (id: string, meter: string, amount: number): PricingRuleInput => ({ id, when: null, meter, operation: "set", amount, currency: "USD", unit: { name: "token", quantity: 1_000_000 }, applies_to: "all_usage", source_path: null });
    const times = (id: string, field: string, value: string | boolean, amount: number): PricingRuleInput => ({ id, when: { kind: "predicate", field, op: "eq", value }, meter: "text.*", operation: "multiply", amount, currency: null, unit: null, applies_to: "all_usage", source_path: null });
    const model = structuredClone(data.catalog[summary.provider]!.models[summary.model]!);
    (model[NS] as unknown as ModelExtension).pricing = derivePricing({
      coverage: "partial", billing: "per_use", reference_ref: null, rule_order: "listed", unparsed: [], evidence: [],
      rules: [usd("in", "text.input", 3), usd("read", "text.cache_read", 0.15), usd("out", "text.output", 15), times("priority", "request.service_tier", "priority", 1.8), times("flex", "request.service_tier", "flex", 0.5), times("batch", "request.batch", true, 0.5)],
    });
    const fresh = summarize(summary.provider, model, summary.shard, data.options.generatedAt);
    const page = { ...summary, pricing: fresh.pricing, price_in: fresh.price_in, price_out: fresh.price_out, price_at_publication: fresh.price_at_publication };
    const tables = pageTables({ [summary.provider]: { models: { [summary.model]: model } } } as unknown as Catalog, data.options.generatedAt, "fixture");
    const served = data.readings.find((one) => one.provider === summary.provider)!;
    const reading: Reading = { ...served.readings.find((one) => !one.listing_only && one.model === summary.model)!, price: tables.pricing.get(ref)!.price };
    const at = reading.price!.text!.findIndex((row) => isRow(row.when, { service_tier: "standard", batch: true }));
    expect(reading.price!.text![at]!.value!.output).toBe(7.5);
    const options = { ...data.options, ...tables };
    const parity = (one: Reading, others: ParityOptions) => pageApiParity(new Map([[ref, page]]), [{ ...served, readings: [one] }], others);
    expect(parity(reading, options).differences, summaryOf(parity(reading, options))).toEqual([]);

    const mutated = structuredClone(reading);
    mutated.price!.text![at]!.value!.output = 15;
    expect(parity(mutated, {}).differences).toEqual([]);
    const found = parity(mutated, options).differences;
    expect(found).toEqual(expect.arrayContaining([
      { ref, quantity: "price", field: `price.text[${at}] {"service_tier":"standard","batch":true} output`, page: "7.5", api: "15" },
      { ref, quantity: "price", field: 'request {"service_tier":"standard","batch":true,"region":"global","input_tokens":0,"cache_hint":"none"} text.output', page: "7.5", api: "15" },
      { ref, quantity: "price", field: 'rendered conditional rate "Batch request" Output at {"service_tier":"standard","batch":true,"region":"global","input_tokens":0,"cache_hint":"none"}', page: "7.5", api: "15" },
    ]));
  });

  it("checks the list price separately from an active non-batch discount and probes a missing batch row", () => {
    const at = "2026-12-21T00:00:00Z";
    const summary = [...data.summaries.values()].find((one) => one.access === "api")!;
    const model = structuredClone(data.catalog[summary.provider]!.models[summary.model]!);
    (model[NS] as unknown as ModelExtension).pricing = pricingOf({ cost: {
      text: { input: { price: 4 } },
      multipliers: [
        { when: { date: { lt: "2027-01-01" }, not: { batch: { equals: true } } }, factor: 0.5 },
        { when: { not: { batch: { equals: false } } }, factor: 0.25 },
      ],
    } }, "api", null, []);
    const page = summarize(summary.provider, model, summary.shard, at);
    const reading: Reading = { model: summary.model, name: summary.name, price: { text: [
      { when: { batch: false, date_range: { from: null, until: "2027-01-01" } }, value: { input: 2, output: null, cache_read: null } },
      { when: { batch: true }, value: { input: 1, output: null, cache_read: null } },
      { when: {}, value: { input: 4, output: null, cache_read: null } },
    ] } };
    const html = data.options.page(page, reading)!;
    const rendered = () => renderedPriceDifferences(html, page, reading, [], at, () => {});
    expect(rendered()).toEqual([]);
    reading.price!.text![2]!.value!.input = 8;
    expect(rendered()).toContainEqual({ field: "rendered price tile input", page: "4", api: "8" });
    reading.price!.text!.splice(1, 1);
    expect(priceValueDifferences(page, reading, [], at, () => {})).toContainEqual({
      field: expect.stringContaining('"batch":true'), page: "1", api: "8",
    });
  });

  it("checks a wrapped weekly off-peak window across all seven days and detects a changed context rate inside and outside it", () => {
    const summary = [...data.summaries.values()].find((one) => one.access === "api")!;
    const ref = summary.ref;
    const model = structuredClone(data.catalog[summary.provider]!.models[summary.model]!);
    (model[NS] as unknown as ModelExtension).pricing = pricingOf({
      cost: {
        text: {
          input: {
            price: 0.33,
            cache: { read: 0.009 },
            overrides: [{ when: { context: { gt: 262144 } }, cache: { read: 0.036 } }],
          },
          output: { price: 1.32 },
        },
        multipliers: [{
          when: {
            any: [
              { utc_days: { in: ["fri", "sat"] } },
              { all: [{ utc_days: { in: ["thu"] } }, { utc_hours: { gte: "23:00" } }] },
              { all: [{ utc_days: { in: ["sun"] } }, { utc_hours: { lt: "23:00" } }] },
            ],
          },
          factor: 0.5,
        }],
      },
    }, "api", null, []);
    const fresh = summarize(summary.provider, model, summary.shard, data.options.generatedAt);
    const page = { ...summary, pricing: fresh.pricing, price_in: fresh.price_in, price_out: fresh.price_out, price_at_publication: fresh.price_at_publication };
    const tables = pageTables({ [summary.provider]: { models: { [summary.model]: model } } } as unknown as Catalog, data.options.generatedAt, "fixture");
    const served = data.readings.find((one) => one.provider === summary.provider)!;
    const reading: Reading = { ...served.readings.find((one) => !one.listing_only && one.model === summary.model)!, price: tables.pricing.get(ref)!.price };
    const html = data.options.page(page, reading)!;

    // Context rate checked inside and outside the Thu 23:00–Sun 23:00 UTC off-peak window.
    const mutatedContext = html.replace("$0.036", "$0.037");
    expect(mutatedContext).not.toBe(html);
    let expectedFigures: number | null = null;
    for (const at of ["2026-12-10T22:59:00Z", "2026-12-10T23:00:00Z", "2026-12-13T22:59:00Z", "2026-12-13T23:00:00Z"]) {
      let count = 0;
      expect(renderedPriceDifferences(html, page, reading, [], at, () => void (count += 1)), at).toEqual([]);
      const found = renderedPriceDifferences(mutatedContext, page, reading, [], at, () => {});
      expect(found, at).toEqual([{ field: expect.stringContaining('rendered conditional rate "Context above 262,144 tokens" Cache read'), page: "0.037", api: "0.036" }]);
      expectedFigures ??= count;
      expect(count, at).toBe(expectedFigures);
    }

    // Wrapped weekly off-peak rate checked at every UTC boundary across all seven days.
    const mutatedPage = structuredClone(page);
    const offPeak = mutatedPage.pricing.rules!.find(({ period }) => period === "off_peak")!;
    const input = offPeak.resulting_rates!.find(({ meter }) => meter === "text.input")!;
    expect(input.amount).toBe(0.165);
    input.amount = 88;
    const mutatedHtml = data.options.page(mutatedPage, reading)!;
    for (let day = 0; day < 7; day += 1) {
      for (const minute of [0, 1, 1379, 1380, 1381, 1439]) {
        const at = new Date(Date.UTC(2026, 11, 12 + day, 0, minute)).toISOString();
        const found = renderedPriceDifferences(mutatedHtml, mutatedPage, reading, [], at, () => {});
        expect(found, at).toEqual([{ field: expect.stringContaining('conditional rate "Thu 23:00–Sun 23:00 UTC" Input'), page: "88", api: "0.165" }]);
      }
    }
  });

  it("finds a hard-coded lifetime the page does not show, a lifetime from pi.dev, a limit with no label and a price of another source", () => {
    const [provider] = data.readings.filter((one) => one.readings.some((reading) => !reading.listing_only && expandCache(reading.cache).short_profile !== null));
    const reading = provider!.readings.find((one) => !one.listing_only && expandCache(one.cache).short_profile !== null)!;
    const ref = `${provider!.provider}/${reading.model}`;
    const edit = (change: (copy: Reading) => void): ProviderReadingsJSON[] => data.readings.map((one) => (one !== provider ? one : { ...one, readings: one.readings.map((item) => {
      if (item !== reading) return item;
      const copy = structuredClone(item);
      change(copy);
      return copy;
    }) }));
    const found = (readings: ProviderReadingsJSON[]) => pageApiParity(data.summaries, readings).differences.filter((item) => item.ref === ref).map((item) => item.quantity);
    // X2: an hour the projection adds that the page does not show.
    expect(found(edit((copy) => {
      const expanded = expandCache(copy.cache);
      const short = expanded.short_profile!;
      copy.cache = {
        support: expanded.support,
        short_profile: short,
        long_profile: "1h",
        profiles: {
          ...expanded.profiles,
          "1h": { ...expanded.profiles[short]!, retention_s: 3600, rely_on_s: 3600, source: "provider-docs", date: "2026-12-04" },
        },
        regimes: [...expanded.regimes],
      };
    }))).toContain("cache_long");
    // X3: a lifetime stamped pi.dev.
    expect(found(edit((copy) => {
      const expanded = expandCache(copy.cache);
      const short = expanded.short_profile!;
      copy.cache = {
        ...copy.cache,
        support: expanded.support,
        short_profile: short,
        profiles: { ...expanded.profiles, [short]: { ...expanded.profiles[short]!, source: "pi.dev", date: "2026-11-26" } },
      };
    }))).toContain("cache_short");
    // A limit the page does not show, with no `listing` label, is a difference; with it, the allowed fallback.
    const unlabelled = edit((copy) => void (copy.limits = { ...copy.limits, max_output: { value: 999, source: "models.dev" } }));
    expect(found(unlabelled)).toContain("max_output");
    // A price stamped with another source.
    expect(found(edit((copy) => void (copy.price = { ...copy.price, source: "pi.dev" })))).toContain("price");
    // An entry with no reading.
    expect(found(data.readings.map((one) => (one !== provider ? one : { ...one, readings: one.readings.filter((item) => item !== reading) })))).toEqual(["entry"]);
  });

  it("allows a limit the page leaves Unknown only where the reading labels it as the provider's listing", () => {
    const provider = data.readings.find((one) => one.readings.some((reading) => !reading.listing_only))!;
    const reading = provider.readings.find((one) => !one.listing_only)!;
    const ref = `${provider.provider}/${reading.model}`;
    const summary = data.summaries.get(ref)!;
    const blank = { ...summary, safe: { ...summary.safe, max_output: { ...summary.safe.max_output, value: null, source: null, date: null, sources: [] } } };
    const summaries = new Map(data.summaries).set(ref, blank);
    const labelled = data.readings.map((one) => (one !== provider ? one : { ...one, readings: one.readings.map((item) => (item !== reading ? item : { ...item, limits: { ...item.limits, max_output: { value: 4096, source: "listing" as const, date: "2026-11-29" } } })) }));
    const report = pageApiParity(summaries, labelled);
    expect(report.listing).toEqual([{ ref, quantity: "max_output", value: 4096, date: "2026-11-29" }]);
    expect(report.differences.filter((item) => item.ref === ref)).toEqual([]);
    const unlabelled = data.readings.map((one) => (one !== provider ? one : { ...one, readings: one.readings.map((item) => (item !== reading ? item : { ...item, limits: { ...item.limits, max_output: { value: 4096, source: "models.dev" as const } } })) }));
    expect(pageApiParity(summaries, unlabelled).differences.filter((item) => item.ref === ref).map((item) => item.quantity)).toEqual(["max_output"]);
  });

  it("never allows a listing figure for a limit providers.dev withholds on purpose, whichever limit, and allows the withholding left unknown", () => {
    const provider = data.readings.find((one) => one.readings.some((reading) => !reading.listing_only))!;
    const reading = provider.readings.find((one) => !one.listing_only)!;
    const ref = `${provider.provider}/${reading.model}`;
    const summary = data.summaries.get(ref)!;
    const withholding = { source: "providers.dev" as const, value: null, withheld: true, at_least: false, below: null, scope: null, date: "2026-12-12", evidence_url: "https://example.com/docs", client: null, client_label: null, client_kind: null, evaluation_id: null };
    const imported = { ...withholding, source: "models.dev" as const, value: 4096, withheld: false, date: "2026-12-11", evidence_url: null };
    for (const quantity of ["input_window", "max_output"] as const) {
      const withheld = { ...summary.safe[quantity], value: null, at_least: false, scope: null, source: "providers.dev" as const, date: "2026-12-12", agreement: "differ" as const, sources: [withholding, quantity === "input_window" ? { ...imported, scope: "window" as const } : imported] };
      const summaries = new Map(data.summaries).set(ref, { ...summary, safe: { ...summary.safe, [quantity]: withheld } });
      const served = (value: number | null, source: "listing" | "providers.dev" | null) => data.readings.map((one) => (one !== provider ? one : { ...one, readings: one.readings.map((item) => (item !== reading ? item : { ...item, limits: { ...item.limits, [quantity]: source ? { value, source, date: "2026-12-12" } : undefined } })) }));
      // Filled from the listing, labelled as such: a difference, and no allowed fallback.
      const refilled = pageApiParity(summaries, served(4096, "listing"));
      expect(refilled.listing.filter((item) => item.ref === ref), quantity).toEqual([]);
      expect(refilled.differences.filter((item) => item.ref === ref).map((item) => item.quantity), quantity).toEqual([quantity]);
      // Left unknown, as the page shows it: the same.
      const left = pageApiParity(summaries, served(null, "providers.dev"));
      expect(left.differences.filter((item) => item.ref === ref), quantity).toEqual([]);
      expect(left.same[quantity], quantity).toBe(left.entries);
      // A blank that is no selected withholding (the marker off, or another source's statement selected) keeps the fallback.
      for (const blank of [{ ...withheld, sources: [{ ...withholding, withheld: false }] }, { ...withheld, source: null, date: null, sources: [] }, { ...withheld, source: "models.dev" as const }]) {
        const report = pageApiParity(new Map(data.summaries).set(ref, { ...summary, safe: { ...summary.safe, [quantity]: blank } }), served(4096, "listing"));
        expect(report.listing, quantity).toEqual([{ ref, quantity, value: 4096, date: "2026-12-12" }]);
        expect(report.differences.filter((item) => item.ref === ref), quantity).toEqual([]);
      }
    }
  });
});

const published = join(ROOT, "data", "published");

describe.skipIf(!isPagePublication(published))("the page and the API on the published dataset", () => {
  const data = readPagePublication(published);
  const report = pageApiParity(data.summaries, data.readings, data.options);

  it("give every one of the dataset's entries the same five values, with the same source and date: no difference but the labelled listing fallback", () => {
    console.log(`Page-API parity: ${summaryOf(report)}`);
    expect(report.entries).toBe(data.summaries.size);
    expect(report.entries).toBeGreaterThan(7000);
    expect(report.differences, summaryOf(report)).toEqual([]);
    for (const quantity of ["price", "cache_short", "cache_long"] as const) expect(report.same[quantity], quantity).toBe(report.entries);
    for (const quantity of ["input_window", "max_output"] as const) expect(report.same[quantity] + report.listing.filter((item) => item.quantity === quantity).length, quantity).toBe(report.entries);
  });

  it("give every one of the dataset's entries the same price rate by rate: its tables, every request's price, every printed figure", () => {
    const { price } = report;
    expect(price.tables, summaryOf(report)).toBe(report.entries);
    expect(price.rendered).toBe(report.entries);
    expect(price.markdown).toBe(report.entries);
    expect(price.markdown_figures).toBeGreaterThan(40_000);
    expect(price.cache_writes).toBeGreaterThan(0);
    expect(price.null_writes).toBeGreaterThan(0);
    expect([...Object.values(price.numeric), ...Object.values(price.nulls)].reduce((a, b) => a + b, 0)).toBe(price.requests);
    expect((price.numeric.same + price.nulls.same) / price.requests).toBeGreaterThan(0.9);
    expect(price.requests).toBeGreaterThan(30_000);
    expect(price.figures).toBeGreaterThan(40_000);
  });

  it("checks the same total number of printed figures at every edge of the daily off-peak window", () => {
    // Keep the publication day fixed so a dated price change cannot affect the count.
    const times = ["12:59", "13:00", "23:59", "00:00"].map((time) => ({ at: `${data.generated_at.slice(0, 10)}T${time}:00Z`, figures: 0 }));
    for (const provider of data.readings) {
      for (const reading of provider.readings) {
        if (reading.listing_only) continue;
        const ref = `${provider.provider}/${reading.model}`;
        const summary = data.summaries.get(ref)!;
        const html = data.options.page(summary, reading)!;
        const withheld = data.options.withheld.get(ref) ?? [];
        for (const time of times) renderedPriceDifferences(html, summary, reading, withheld, time.at, () => void (time.figures += 1));
      }
    }
    for (const { at, figures } of times) expect(figures, at).toBe(report.price.figures);
  });

  it("labels the listing fallbacks of today's dataset: the two Devin GPT-6.2 entries, whose limits only Devin's own list states", () => {
    // A new fallback is allowed by the rule; this list says which ones there are, so that each is seen and explained.
    expect(report.listing.map((item) => `${item.ref} ${item.quantity}`)).toEqual([
      "devin/gpt-6-2-astra input_window", "devin/gpt-6-2-astra max_output",
      "devin/gpt-6-2-sol input_window", "devin/gpt-6-2-sol max_output",
    ]);
    for (const item of report.listing) expect(data.summaries.get(item.ref)!.safe[item.quantity].value, item.ref).toBeNull();
  });

  it("holds the three fixed cases: Vercel's Fable hour on the page, no lifetime from pi.dev on the GitHub Copilot Claude entries", () => {
    const fable = data.summaries.get("vercel/anthropic/claude-fable-5.2")!;
    expect([fable.safe.cache_long.value, fable.safe.cache_long.source, fable.safe.cache_long.date]).toEqual([3600, "providers.dev", "2026-12-04"]);
    const vercel = data.readings.find((one) => one.provider === "vercel")!.readings.find((one) => one.model === "anthropic/claude-fable-5.2")!;
    expect(vercel.cache?.profiles?.["1h"]).toMatchObject({ retention_s: 3600, rely_on_s: 3600, source: "providers.dev", date: "2026-12-04" });
    expect(vercel.cache?.regimes).toEqual([{ when: { api: "responses", cache_hint: "1h", request_option: "caching:auto" }, value: "1h" }, { when: {}, value: "5m" }]);
    const copilot = data.readings.find((one) => one.provider === "github-copilot")!;
    for (const model of ["claude-fable-5.2", "claude-haiku-5.5", "claude-opus-5.5", "claude-sonnet-5.5"]) {
      const summary = data.summaries.get(`github-copilot/${model}`)!;
      expect([summary.safe.cache_short.value, summary.safe.cache_long.value], model).toEqual([null, null]);
      const reading = copilot.readings.find((one) => one.model === model)!;
      const expanded = expandCache(reading.cache);
      expect([expanded.short_profile, expanded.long_profile, Object.keys(expanded.profiles)], model).toEqual([null, null, []]);
    }
  });

  describe("fails each price the API changes alone, or the page alone (RRC-01, RRC-02)", () => {
    const neon = "google/gemini-4-neon";
    const reading = (ref: string): Reading => {
      const slash = ref.indexOf("/");
      const prov = ref.slice(0, slash);
      const model = ref.slice(slash + 1);
      return data.readings.find((one) => one.provider === prov)!.readings.find((one) => !one.listing_only && one.model === model)!;
    };
    const row = (ref: string, when: object): number => (reading(ref).price?.text ?? []).findIndex((one) => isRow(one.when, when));
    const batch = { service_tier: "standard", batch: true };
    const claude = "claude-subscription/claude-opus-5-5";
    const image = "alibaba-cn/qwen-image-2.0";
    const introductory = "antigravity/gemini-3.8-flash-high";

    it("moves only actual nulls into the null counts for introductory and non-requestable charges", () => {
      // The subscription page lists US prices, which its login cannot request. Give the same entry an
      // introductory period to exercise both categories independently of the day the data was published.
      const intro = (summary: Summary) => {
        summary.pricing.introductory = { list_from: "2099-01-01", until: "2098-12-31", price_in: 4, price_out: 20 };
      };
      const options = { generatedAt: data.generated_at, withheld: data.options.withheld };
      const before = changed(data, claude, () => {}, intro, options).price;
      const after = changed(data, claude, (copy) => {
        for (const { value } of copy.price?.text ?? []) if (value) value.cache_read = null;
      }, intro, options).price;
      for (const category of ["not_requestable", "introductory"] as const) {
        const moved = before.numeric[category] - after.numeric[category];
        expect(moved).toBeGreaterThan(0);
        expect(after.nulls[category] - before.nulls[category]).toBe(moved);
      }
    });

    it("checks the profile, write and lifetime actually selected for the Messages API and one-hour hint", () => {
      const ref = "anthropic/claude-opus-5-5";
      const { found } = changed(data, ref, (copy) => {
        const regime = copy.cache!.regimes!.find(({ when }) => when.api === "messages" && when.cache_hint === "1h")!;
        expect(regime.value).toBe("1h");
        regime.value = "5m";
        ReadingSchema.parse(copy);
      });
      const request = 'evaluateReading {"service_tier":"standard","batch":false,"region":"global","input_tokens":0,"cache_hint":"1h","api":"messages"}';
      expect(found).toEqual(expect.arrayContaining([
        { ref, quantity: "price", field: 'cache.regimes[1] {"api":"messages","cache_hint":"1h"} profile', page: '"1h"', api: '"5m"' },
        { ref, quantity: "price", field: request + " text.cache_write", page: "8", api: "5" },
        { ref, quantity: "price", field: request + " retention_s", page: "3600", api: "300" },
        { ref, quantity: "price", field: request + " rely_on_s", page: "3600", api: "300" },
      ]));
    });

    it("exercises API-specific request options as well as a bare hint", () => {
      const { found } = changed(data, "vercel/anthropic/claude-fable-5.2", (copy) => {
        copy.cache!.regimes![0]!.when.request_option = "caching:other";
      });
      for (const option of ["caching:auto", "caching:other"]) {
        expect(found.some(({ field }) => field?.startsWith("evaluateReading ") && field.includes(option) && field.endsWith("rely_on_s"))).toBe(true);
      }
    });

    it.each([
      ["huawei-maas/glm-5.1", 0.629685, "From 13:00 UTC"],
    ] as const)("checks the wrapped off-peak input price for %s at every published UTC edge on all seven days", (ref, rate, label) => {
      const summary = structuredClone(data.summaries.get(ref)!);
      const rule = summary.pricing.rules!.find(({ period }) => period === "off_peak")!;
      const input = rule.resulting_rates!.find(({ meter }) => meter === "text.input")!;
      expect(input.amount).toBe(rate);
      input.amount = 88;
      const served = reading(ref);
      const html = data.options.page(summary, served)!;
      const withheld = data.options.withheld.get(ref) ?? [];
      const minutes = new Set([0, 1, 719, 779, 780, 781, 1379, 1380, 1381, 1439]);
      for (const provider of data.readings) for (const { price } of provider.readings) {
        for (const { when } of [...(price?.text ?? []), ...(price?.other ?? []).flatMap((other) => other.rates)]) {
          if (when.utc_window) for (const edge of [when.utc_window.start, when.utc_window.end]) {
            minutes.add((edge + 1439) % 1440);
            minutes.add(edge % 1440);
          }
        }
      }
      for (let day = 0; day < 7; day += 1) for (const minute of minutes) {
        const at = new Date(Date.UTC(2026, 11, 12 + day, 0, minute)).toISOString();
        const found = renderedPriceDifferences(html, summary, served, withheld, at, () => {});
        expect(found, at).toEqual([{ field: expect.stringContaining(`conditional rate "${label}" Input`), page: "88", api: String(rate) }]);
      }
    });

    it("reports conditional rows with missing labels, broken cells or missing charges", () => {
      const ref = "huawei-maas/glm-5.1";
      const summary = data.summaries.get(ref)!;
      const served = reading(ref);
      const html = data.options.page(summary, served)!;
      const withheld = data.options.withheld.get(ref) ?? [];
      for (const bad of [html.replace("From 13:00 UTC", "?"), html.replace("$0.629685", "?"), html.replace('class="rate-charge"', 'class="lost"')]) {
        expect(bad).not.toBe(html);
        const found = renderedPriceDifferences(bad, summary, served, withheld, data.generated_at, () => {});
        expect(found.some((item) => item.field.startsWith("rendered conditional rate"))).toBe(true);
      }
    });

    // Test the same bad publication in both formats together and in each alone. A comparison of
    // Markdown with HTML alone would miss a mistake the converter faithfully preserves.
    function rejectsPrice(ref: string, field: string, edit: (summary: Summary) => void, replace = (html: string) => html) {
      const source = data.summaries.get(ref)!;
      const served = reading(ref);
      const html = data.options.page(source, served)!;
      const markdown = data.options.markdown(source, served, html)!;
      const copy = structuredClone(source);
      edit(copy);
      const badHtml = replace(data.options.page(copy, served)!);
      const badMarkdown = data.options.markdown(copy, served, badHtml)!;
      expect(badHtml).not.toBe(html);
      expect(badMarkdown).not.toBe(markdown);
      for (const [pageBad, mdBad] of [[true, true], [true, false], [false, true]] as const) {
        const { found, same } = changed(data, ref, () => {}, edit, {
          ...data.options, page: () => pageBad ? badHtml : html, markdown: () => mdBad ? badMarkdown : markdown,
        });
        expect(same.price, JSON.stringify(found)).toBe(0);
        for (const format of [...(pageBad ? ["rendered"] : []), ...(mdBad ? ["Markdown"] : [])]) {
          expect(fields(found)).toContainEqual(expect.stringContaining(`${format} ${field}`));
        }
      }
    }

    const huawei = "huawei-maas/glm-5.1";
    const databricks = "databricks/databricks-gemini-3-1-flash-image";
    it.each(["quantity", "name", "currency"])("checks the off-peak input %s in each printed format", (part) => {
      rejectsPrice(huawei, 'conditional rate "From 13:00 UTC"', (summary) => {
        const rate = summary.pricing.rules!.find(({ period }) => period === "off_peak")!.resulting_rates!.find(({ meter }) => meter === "text.input")!;
        expect(rate).toMatchObject({ amount: 0.629685, currency: "USD", unit: { name: "token", quantity: 1_000_000 } });
        if (part === "quantity") rate.unit!.quantity = 1_000;
        if (part === "name") rate.unit!.name = "image";
        if (part === "currency") rate.currency = "EUR";
      });
    });

    it("checks the shared denominator of a line of rates", () => {
      rejectsPrice(huawei, 'conditional rate "From 13:00 UTC"', () => {}, (html) =>
        html.replace(/(From 13:00 UTC.*?class="rate-unit">)\/ 1M tokens/, "$1/ 1,000 tokens"));
    });

    it("checks the next price at the instant it changes", () => {
      rejectsPrice(databricks, "next_change", (summary) => {
        const next = summary.price_at_publication.next_change!;
        expect(next.at).toBe("2027-02-01T00:00:00.000Z");
        expect(next.rates[0]).toMatchObject({ meter: "text.input", amount: 0.625 });
        next.rates[0]!.amount = 9.625;
      });
    });

    it("checks the next price of a non-text meter and a missing change", () => {
      rejectsPrice(databricks, "next_change", (summary) => {
        summary.price_at_publication.next_change!.rates.find(({ meter }) => meter === "image.output")!.amount = 99;
      });
      rejectsPrice(databricks, "next_change", (summary) => void (summary.price_at_publication.next_change = null));
    });

    it("reads the API at the next change even when both printed prices agree with the entry", () => {
      const { found } = changed(data, databricks, (copy) => {
        const row = copy.price!.text!.find(({ when }) => when.region === "global" && !when.date_range)!;
        expect(row.value!.input).toBe(0.625);
        row.value!.input = 9.625;
      });
      for (const format of ["rendered", "Markdown"]) {
        expect(found).toContainEqual({ ref: databricks, quantity: "price", field: format + " next_change at 2027-02-01T00:00:00.000Z Input", page: "0.625", api: "9.625" });
      }
    });

    it.each([
      [neon, "Provenance", 'Price</th><td data-label="Value">$3 / $15'],
      ["302ai/MiniMax-M2.5", "Used by", '<td data-label="Received">Input $0.30'],
    ])("checks the %s %s price cell", (ref, field, before) => {
      rejectsPrice(ref, field, () => {}, (html) => html.replace(before, () => before.slice(0, before.lastIndexOf("$")) + "$99"));
    });

    it.each(["missing", "duplicate"])("rejects a %s cache write even when all remaining prices are correct", (kind) => {
      rejectsPrice(claude, "rates table Cache write", (summary) => {
        const rates = summary.price_at_publication.rates;
        const hour = rates.findIndex((rate) => rate.meter === "text.cache_write" && rate.lifetime_s === 3600);
        const short = rates.find((rate) => rate.meter === "text.cache_write" && rate.lifetime_s === 300)!;
        expect([rates[hour]!.amount, short.amount]).toEqual([8, 5]);
        if (kind === "missing") rates.splice(hour, 1);
        else rates[hour] = { ...short };
      });
    });

    // The subject is a published entry that prices audio writes at two lifetimes or more, a reference list first.
    // On the import of 2026-12-13 that is OpenCode's GPT-6.3 Astra alone (its models.dev entry): OpenAI's own entry
    // prices audio at its two printed rates only, so no reference list has an audio write. The text writes of a
    // reference list are the case above. Skipped, and counted as skipped, when no entry prices audio writes at two
    // lifetimes.
    it("requires all audio write lifetimes", (ctx) => {
      const lifetimes = (summary: Summary): number[] => [...new Set(summary.price_at_publication.rates
        .flatMap((rate) => (rate.meter === "audio.cache_write" && rate.lifetime_s !== null ? [rate.lifetime_s] : [])))]
        .sort((a, b) => a - b);
      const subjects = [...data.summaries].filter(([, summary]) => lifetimes(summary).length >= 2);
      ctx.skip(subjects.length === 0, "no published entry prices audio writes at two lifetimes");
      const [ref, summary] = subjects.find(([, item]) => item.pricing.billing === "reference") ?? subjects[0]!;
      const longest = lifetimes(summary).at(-1)!;
      rejectsPrice(ref, "rates table Audio cache write", (copy) => {
        const price = copy.price_at_publication;
        price.rates = price.rates.filter((rate) => rate.meter !== "audio.cache_write" || rate.lifetime_s !== longest);
      });
    });

    it("checks the US list price even though the login cannot choose a region", () => {
      const { found } = changed(data, claude, () => {}, (summary) => {
        summary.pricing.rules!.flatMap((rule) => rule.resulting_rates ?? []).find((rate) => rate.meter === "text.input" && rate.amount === 4.4)!.amount = 88;
      });
      expect(found).toContainEqual({ ref: claude, quantity: "price", field: expect.stringContaining('conditional rate "Region us" Input'), page: "88", api: "4.4" });
    });

    it("checks a withheld base price in the displayed answer and table against its authored amount", () => {
      const ref = "alibaba-cn/happyhorse-1.0-i2v";
      const { found } = changed(data, ref, () => {}, (summary) => {
        summary.price_at_publication.rates[0]!.amount = 88;
      });
      for (const field of ["price answer", "rates table"]) {
        expect(found).toContainEqual({ ref, quantity: "price", field: `rendered ${field} Video output / second (authored, withheld)`, page: "88", api: "0.2393" });
      }
    });

    it.each([
      [neon, "65,536 tokens", "65,537 tokens", "max_output", "tile"],
      [neon, "1,048,576 tokens", "1,048,577 tokens", "input_window", "tile"],
      [claude, "1 h", "2 h", "cache_long", "tile"],
      [claude, "5 min", "6 min", "cache_short", "tile"],
      [image, "$0.028671", "$9999", "price", "price tile"],
      [introductory, "introductory price: $0.75 input", "introductory price: $99 input", "price", "introductory answer"],
    ])("rejects HTML-only and Markdown-only edits to %s %s", (ref, before, after, quantity, field) => {
      const summary = data.summaries.get(ref)!;
      const served = reading(ref);
      const html = data.options.page(summary, served)!;
      const markdown = data.options.markdown(summary, served)!;
      const markup = (value: string) => value.replace(" tokens", ' <span class="unit">tokens').replace(/^(\d+ (?:h|min))$/, ">$1<");
      const badHtml = html.replace(markup(before), () => markup(after));
      const badMarkdown = markdown.replace(before, () => after);
      expect(badHtml).not.toBe(html);
      expect(badMarkdown).not.toBe(markdown);
      for (const md of [false, true]) {
        const options = { ...data.options, page: () => md ? html : badHtml, markdown: () => md ? badMarkdown : markdown };
        const { found } = changed(data, ref, () => {}, undefined, options);
        const format = md ? "Markdown" : quantity === "price" ? "rendered" : "HTML";
        expect(found).toContainEqual(expect.objectContaining({ ref, quantity, field: expect.stringContaining(`${format} ${field}`) }));
      }
    });

    it.each([
      [image, 'class="amount">$0.028671', 'class="amount">$9999', "rendered price answer"],
      [image, '/ image</span>', '/ second</span>', "rendered price tile"],
      [introductory, 'Introductory $0.75 /', 'Introductory $99 /', "rendered introductory tile"],
      [claude, 'title="3,600 s">1 h', 'title="7,200 s">1 h', "HTML tile seconds"],
    ])("checks the HTML answer, units, introductory tile and lifetime title independently (%s %s)", (ref, before, after, field) => {
      const { found } = changed(data, ref, () => {}, undefined, {
        ...data.options,
        page: (summary, served) => data.options.page(summary, served)!.replace(before, () => after),
        markdown: (summary, served) => data.options.markdown(summary, served),
      });
      expect(fields(found).some((item) => item.startsWith(field))).toBe(true);
    });

    it.each([
      [image, "$0.028671 / image Image output", "$9999 / image Image output", "price answer"],
      [image, "| Image output | $0.028671", "| Image output | $9999", "rates table"],
      [claude, "| Region us | Input $4.40", "| Region us | Input $88", "conditional rate"],
      [huawei, "From 13:00 UTC", "From 19:00 UTC", "conditional rate"],
      [claude, "| Region us |", "| Region eu |", "conditional rate"],
      [neon, "| Service tier priority |", "| Service tier flex |", "conditional rate"],
      [huawei, "| Context of 32,000 tokens or more |", "| Context of 33,000 tokens or more |", "conditional rate"],
      [neon, "| Batch request |", "| Non-batch request |", "conditional rate"],
      [neon, " | 65,536 tokens | ", " | 65,537 tokens | ", "table"],
    ])("reads the Markdown cells for %s even with correct HTML (%s)", (ref, before, after, field) => {
      const { found } = changed(data, ref, () => {}, undefined, {
        ...data.options,
        markdown: (summary, served) => data.options.markdown(summary, served)!.replace(before, () => after),
      });
      expect(fields(found).some((item) => item.startsWith("Markdown " + field))).toBe(true);
    });

    it("rejects a schema-valid duplicate before the correct last reference meter", () => {
      const ref = "alibaba-coding-plan-cn/qwen3.5-plus";
      const { found } = changed(data, ref, (copy) => {
        const reference = copy.price?.reference;
        if (reference?.status !== "known" || !reference.other) throw new Error("expected API list rates");
        const rates = reference.other;
        const duplicate = structuredClone(rates.find((item) => item.meter === "text.reasoning_output")!);
        expect(duplicate.rates[0]!.value).toBe(2.4);
        duplicate.rates[0]!.value = 99;
        rates.unshift(duplicate);
        ReadingSchema.parse(copy);
      });
      expect(found).toContainEqual({ ref, quantity: "price", field: "price.reference.other text.reasoning_output (USD per 1000000 token) meter count", page: "1", api: "2" });
    });

    it.each([
      {
        ref: "huawei-maas/glm-5.1", rate: "1.1994", changed: "1.2994", figures: 19,
        field: 'rendered conditional rate "Context of 32,000 tokens or more" Input',
        times: ["2026-12-12T12:59:00Z", "2026-12-12T13:00:00Z", "2026-12-12T23:59:00Z", "2026-12-13T00:00:00Z"],
      },
    ])("detects a changed context rate for $ref inside and outside off-peak hours", ({ ref, rate, changed, figures, field, times }) => {
      const summary = data.summaries.get(ref)!;
      const served = reading(ref);
      const html = data.options.page(summary, served)!;
      const withheld = data.options.withheld.get(ref) ?? [];
      const mutated = html.replace(`$${rate}`, `$${changed}`);
      for (const at of times) {
        let count = 0;
        expect(renderedPriceDifferences(html, summary, served, withheld, at, () => void (count += 1)), at).toEqual([]);
        const found = renderedPriceDifferences(mutated, summary, served, withheld, at, () => {});
        expect(found, at).toEqual([{ field: expect.stringContaining(field), page: changed, api: rate }]);
        expect(count, at).toBe(figures);
      }
    });

    it("RRC-01: google/gemini-4-neon's standard batch output served as 15 instead of 7.5 passed the check of source and date, and fails this one, named", () => {
      const at = row(neon, batch);
      expect(reading(neon).price!.text![at]!.value!.output).toBe(7.5);
      const change = (copy: Reading) => void (copy.price!.text![at]!.value!.output = 15);
      // Before (the price's source and date alone): no difference, and the price counted the same.
      const before = changed(data, neon, change, undefined, {});
      expect(before.found).toEqual([]);
      expect(before.same.price).toBe(before.entries);
      // Now: the row, the request and the page's printed batch rate each name the 7.5 the page has and the 15 the API serves.
      const { found } = changed(data, neon, change);
      expect(found).toContainEqual({ ref: neon, quantity: "price", field: `price.text[${at}] {"service_tier":"standard","batch":true} output`, page: "7.5", api: "15" });
      expect(found).toContainEqual({ ref: neon, quantity: "price", field: 'request {"service_tier":"standard","batch":true,"region":"global","input_tokens":0,"cache_hint":"none"} text.output', page: "7.5", api: "15" });
      expect(found).toContainEqual({ ref: neon, quantity: "price", field: 'rendered conditional rate "Batch request" Output at {"service_tier":"standard","batch":true,"region":"global","input_tokens":0,"cache_hint":"none"}', page: "7.5", api: "15" });
      expect(found.every((item) => item.quantity === "price" && (item.page === "7.5" || item.page.startsWith("7.5")) && item.api === "15"), JSON.stringify(found)).toBe(true);
    });

    it("(a) a rule order changed: the same rows, another order", () => {
      const { found } = changed(data, neon, (copy) => {
        copy.price!.text!.reverse();
      });
      expect(found.find((item) => item.field === "price.text: rule order"), JSON.stringify(found)).toMatchObject({ quantity: "price" });
    });

    it("(b) a service tier's, a region's and a context threshold's rate", () => {
      const priority = row(neon, { service_tier: "priority", batch: false });
      const tier = changed(data, neon, (copy) => void (copy.price!.text![priority]!.value!.output = 30)).found;
      expect(tier).toContainEqual({ ref: neon, quantity: "price", field: `price.text[${priority}] {"service_tier":"priority","batch":false} output`, page: "27", api: "30" });
      expect(fields(tier)).toContain('request {"service_tier":"priority","batch":false,"region":"global","input_tokens":0,"cache_hint":"none"} text.output');

      const regionalPair = data.readings.flatMap((one) => one.readings.map((r) => [one.provider, r] as const)).find(([, one]) => !one.listing_only && one.access === "api" && (one.price?.text ?? []).some((item) => item.when.region !== undefined && item.when.region !== "global" && item.value?.input))!;
      const [regProv, regional] = regionalPair;
      const ref = `${regProv}/${regional.model}`;
      const at = regional.price!.text!.findIndex((item) => item.when.region !== undefined && item.when.region !== "global" && item.value?.input);
      const region = changed(data, ref, (copy) => void (copy.price!.text![at]!.value!.input! *= 3)).found;
      expect(fields(region)).toContain(`price.text[${at}] ${JSON.stringify(regional.price!.text![at]!.when)} input`);
      expect(fields(region).some((field) => field.startsWith("request ") && field.includes(`"region":${JSON.stringify(regional.price!.text![at]!.when.region)}`))).toBe(true);

      const tieredPair = data.readings.flatMap((one) => one.readings.map((r) => [one.provider, r] as const)).find(([, one]) => !one.listing_only && one.access === "api" && (one.price?.text ?? []).some((item) => item.when.context_tokens_gt !== undefined))!;
      const [tierProv, tiered] = tieredPair;
      const above = tiered.price!.text!.findIndex((item) => item.when.context_tokens_gt !== undefined);
      const threshold = tiered.price!.text![above]!.when.context_tokens_gt!;
      const moved = changed(data, `${tierProv}/${tiered.model}`, (copy) => void (copy.price!.text![above]!.when.context_tokens_gt = threshold + 100_000)).found;
      expect(moved).toContainEqual(expect.objectContaining({ field: `price.text[${above}] when`, api: expect.stringContaining(`"context_tokens_gt":${threshold + 100_000}`) }));
      expect(fields(moved).some((field) => field.startsWith("request ") && field.includes(`"input_tokens":${threshold + 1}`))).toBe(true);
    });

    it("(c) a billing, a reference and a withheld meter", () => {
      const billing = changed(data, neon, (copy) => void (copy.price!.billing = [{ when: {}, value: "included" }])).found;
      expect(billing).toContainEqual({ ref: neon, quantity: "price", field: "price.billing", page: "billing per_use", api: '"included"' });
      expect(fields(billing)).toContain("price.billing[0] {} (every request) value");

      expect(reading(claude).price?.reference).toMatchObject({ status: "known", ref: "anthropic/claude-opus-5-5" });
      const reference = changed(data, claude, (copy) => void (copy.price!.reference = { status: "known", ref: "anthropic/claude-sonnet-5-5" })).found;
      expect(fields(reference)).toEqual(expect.arrayContaining(["price.reference", "rendered reference"]));

      const heldPair = data.readings.flatMap((one) => one.readings.map((r) => [one.provider, r] as const)).find(([prov, one]) => !one.listing_only && (data.options.withheld.get(`${prov}/${one.model}`)?.length ?? 0) > 0 && (one.price?.other ?? []).some((meter) => meter.rates.some((item) => item.value === null)))!;
      const [heldProv, held] = heldPair;
      const ref = `${heldProv}/${held.model}`;
      const dropped = changed(data, ref, () => {}, undefined, { ...data.options, withheld: new Map(data.options.withheld).set(ref, []) }).found;
      expect(fields(dropped)).toContain("price.withheld");
      expect(dropped.some((item) => item.field?.startsWith("rule ") && item.api.startsWith("no withheld meter"))).toBe(true);
      // A figure the page cannot state served as a number: the meter the API withholds, priced.
      const meter = held.price!.other!.findIndex((item) => item.rates.some((rate) => rate.value === null));
      const priced = changed(data, ref, (copy) => void copy.price!.other![meter]!.rates.forEach((rate) => void (rate.value ??= 1))).found;
      expect(priced.some((item) => item.field?.startsWith("request ") && item.api === "1"), JSON.stringify(priced)).toBe(true);
    });

    it("(d) a cache read rate, a cache write rate and a cache write lifetime", () => {
      const standard = row(neon, { service_tier: "standard" });
      const read = changed(data, neon, (copy) => void (copy.price!.text![standard]!.value!.cache_read = 0.3)).found;
      expect(read).toContainEqual({ ref: neon, quantity: "price", field: `price.text[${standard}] {"service_tier":"standard"} cache_read`, page: "0.15", api: "0.3" });
      expect(fields(read)).toEqual(expect.arrayContaining(["rendered rates table Cache read / 1M tokens", 'request {"service_tier":"standard","batch":false,"region":"global","input_tokens":0,"cache_hint":"none"} text.cache_read']));

      const opus = "anthropic/claude-opus-5-5";
      const rows = reading(opus).price!.text!;
      const first = rows.findIndex((item) => item.value?.cache_write?.["1h"] !== undefined && item.value.cache_write["1h"] !== null);
      const hour = rows[first]!.value!.cache_write!["1h"]!;
      const write = changed(data, opus, (copy) => void (copy.price!.text![first]!.value!.cache_write!["1h"] = hour + 1)).found;
      expect(write).toContainEqual(expect.objectContaining({ field: `price.text[${first}] ${JSON.stringify(rows[first]!.when)} cache_write["1h"]`, page: String(hour), api: String(hour + 1) }));
      expect(fields(write).some((field) => field.startsWith("request ") && field.endsWith("text.cache_write (1h)"))).toBe(true);
      // The lifetime renamed: an hour's write price served as two hours'.
      const renamed = changed(data, opus, (copy) => void copy.price!.text!.forEach((item) => {
        if (!item.value?.cache_write || !Object.hasOwn(item.value.cache_write, "1h")) return;
        item.value.cache_write["2h"] = item.value.cache_write["1h"]!;
        delete item.value.cache_write["1h"];
      })).found;
      expect(fields(renamed)).toEqual(expect.arrayContaining([`price.text[${first}] ${JSON.stringify(rows[first]!.when)} cache_write["1h"]`, "rendered rates table Cache write (1 h lifetime) / 1M tokens"]));
    });

    it("(e) a figure the page prints that is not the API's: the price answer, the table of rates and a conditional rate", () => {
      const answer = changed(data, neon, () => {}, (summary) => void (summary.price_out = 16));
      expect(answer.found).toEqual(expect.arrayContaining([
        { ref: neon, quantity: "price", field: "rendered price tile output", page: "16", api: "15" },
        { ref: neon, quantity: "price", field: "rendered price answer output", page: "16", api: "15" },
      ]));
      expect(changed(data, neon, () => {}, (summary) => void (summary.price_out = 16), {}).found).toEqual([]);

      const table = changed(data, neon, () => {}, (summary) => void (summary.price_at_publication.rates.find((rate) => rate.meter === "text.input")!.amount = 4)).found;
      expect(table).toContainEqual({ ref: neon, quantity: "price", field: "rendered rates table Input / 1M tokens", page: "4", api: "3" });

      const line = changed(data, neon, () => {}, (summary) => {
        const rule = summary.pricing.rules!.find((one) => one.id === "cost.multipliers[2].factor.text")!;
        rule.resulting_rates!.find((rate) => rate.meter === "text.output")!.amount = 15;
      }).found;
      expect(line).toContainEqual({ ref: neon, quantity: "price", field: 'rendered conditional rate "Batch request" Output at {"service_tier":"standard","batch":true,"region":"global","input_tokens":0,"cache_hint":"none"}', page: "15", api: "7.5" });
    });
  });
});
