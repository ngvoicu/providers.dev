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
// and a figure the page prints that is not the API's: each fails it, named (the mutations of page-api-parity.pinned.test.ts).
import { spawnSync } from "node:child_process";
import { cpSync, renameSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { pageApiParity, pageTables, type ParityOptions } from "../scripts/lib/page-api-parity.ts";
import { missingPageInputs, readPagePublication, type PagePublication } from "../scripts/lib/page-publication.ts";
import { priceValueDifferences, renderedPriceDifferences } from "../scripts/lib/price-parity.ts";
import { BUILD_FILES } from "../scripts/lib/publication.ts";
import { summarize } from "../src/core/entries.ts";
import { derivePricing, pricingOf } from "../src/core/policies.ts";
import type { PricingRuleInput } from "../src/core/policy-contract.ts";
import { NS, type Catalog, type ModelExtension } from "../src/core/schema.ts";
import type { ProviderReadingsJSON } from "../src/core/v3/contract.ts";
import { expandCache } from "../src/core/v3/select.ts";
import { ROOT, tempDataDir } from "./helpers.ts";
import { isRow, summaryOf, type Reading } from "./page-api-parity-report.ts";
import { initPagesFixture } from "./pages-fixtures.ts";

describe("the page and the API on a fixture's publication", () => {
  let data: PagePublication;
  beforeAll(async () => {
    const fixture = await initPagesFixture();
    data = readPagePublication(join(fixture.dataDir, "published"));
  });

  it("needs a complete publication for --built, --page and a published --dir, and only the v3 files for a bare --dir", async () => {
    const dir = join((await initPagesFixture()).dataDir, "published");
    const compared = (...args: string[]) => spawnSync(process.execPath, ["scripts/compare-readings.ts", ...args], { cwd: ROOT, encoding: "utf8" });
    expect(missingPageInputs(dir)).toEqual([]);
    const v3 = join(dir, "v3");
    const bare = join(tempDataDir(), "v3");
    cpSync(v3, bare, { recursive: true });
    for (const file of [BUILD_FILES.catalog, BUILD_FILES.meta]) {
      const aside = join(dir, "aside.json");
      renameSync(join(dir, file), aside);
      expect(missingPageInputs(dir)).toEqual([file]);
      for (const args of [["--built", "--dir", v3], ["--page", dir, "--dir", bare], ["--dir", v3]]) {
        const result = compared(...args);
        expect([args[0], result.status], result.stderr).toEqual([args[0], 1]);
        expect(result.stderr).toMatch(new RegExp(`needs a complete publication at .*, which has no ${file}\\. Run \`npm run data\`\\.`));
      }
      renameSync(aside, join(dir, file));
    }
    const alone = compared("--dir", bare).stderr;
    expect(alone).not.toContain("needs a complete publication");
    expect(alone).toContain(`pages not compared: no build/ beside ${bare}\n`);
    expect(compared("--dir", v3).stderr).not.toContain("pages not compared");
  }, 60_000);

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

describe.skipIf(missingPageInputs(published).length > 0)("the page and the API on the published dataset", () => {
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

  it("checks the same total number of printed figures at every edge of the daily off-peak window", { timeout: 60_000 }, () => {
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
});
