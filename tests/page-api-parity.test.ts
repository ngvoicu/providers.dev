// The permanent guard of the truth standard (2026-12-11): what an entry's page prints is what /api/v2/readings gives
// the tools that read providers.dev (scripts/lib/page-api-parity.ts). Over a fixture's publication on every run, and
// over every entry of the published dataset where `npm run data` has run (as it has before `npm run check` in the
// build). The one difference allowed is labelled in the API itself: a limit the page leaves Unknown that the reading
// fills from the provider's model listing (`limit_notes.<field>.source` "listing"). No entry is excepted by name.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { readBundle } from "../scripts/lib/bundle-files.ts";
import { pageApiParity, type ParityReport } from "../scripts/lib/page-api-parity.ts";
import { fromBundle, summariesOf } from "../src/core/bundle.ts";
import type { Summary } from "../src/core/entries.ts";
import type { ReadingJSON } from "../src/core/v2/contract.ts";
import { ROOT } from "./helpers.ts";
import { initPagesFixture } from "./pages-fixtures.ts";

/** A publication's summaries, by ref, and its readings, as the page and the API read them. */
function publication(published: string): { summaries: Map<string, Summary>; readings: ReadingJSON[] } {
  const summaries = new Map(summariesOf(fromBundle(readBundle(published))).map((summary) => [summary.ref, summary]));
  const dir = join(published, "v2", "readings");
  const readings = readdirSync(dir).sort().map((file) => (JSON.parse(readFileSync(join(dir, file), "utf8")) as { data: ReadingJSON }).data);
  return { summaries, readings };
}

/** The report in a few lines, for the log and for a failing assertion's message. */
const summaryOf = (report: ParityReport): string =>
  `${report.entries} entries; the same on page and API: ${Object.entries(report.same).map(([quantity, count]) => `${quantity} ${count}`).join(", ")}; ` +
  `listing fallbacks ${report.listing.length} limits on ${new Set(report.listing.map((item) => item.ref)).size} entries (${[...new Set(report.listing.map((item) => item.ref))].join(", ") || "none"}); No cache ${report.no_cache}; differences ${report.differences.length}` +
  (report.differences.length ? `: ${report.differences.slice(0, 20).map((item) => `${item.ref} ${item.quantity}: page ${item.page}, API ${item.api}`).join(" | ")}` : "");

describe("the page and the API on a fixture's publication", () => {
  let data: ReturnType<typeof publication>;
  beforeAll(async () => {
    const fixture = await initPagesFixture();
    data = publication(join(fixture.dataDir, "published"));
  });

  it("give every entry the same five values, with the same source and date", () => {
    const report = pageApiParity(data.summaries, data.readings);
    expect(report.entries).toBe(data.summaries.size);
    expect(report.differences, summaryOf(report)).toEqual([]);
    for (const quantity of ["price", "cache_short", "cache_long"] as const) expect(report.same[quantity], quantity).toBe(report.entries);
  });

  it("finds a hard-coded lifetime the page does not show, a lifetime from pi.dev, a limit with no label and a price of another source", () => {
    const [provider] = data.readings.filter((one) => one.readings.some((reading) => reading.entry && reading.cache.short_profile !== null));
    const reading = provider!.readings.find((one) => one.entry && one.cache.short_profile !== null)!;
    const ref = `${reading.provider}/${reading.model}`;
    const edit = (change: (copy: typeof reading) => void): ReadingJSON[] => data.readings.map((one) => (one !== provider ? one : { ...one, readings: one.readings.map((item) => {
      if (item !== reading) return item;
      const copy = structuredClone(item);
      change(copy);
      return copy;
    }) }));
    const found = (readings: ReadingJSON[]) => pageApiParity(data.summaries, readings).differences.filter((item) => item.ref === ref).map((item) => item.quantity);
    // X2: an hour the projection adds that the page does not show.
    expect(found(edit((copy) => {
      copy.cache.long_profile = "1h";
      copy.cache.profiles["1h"] = { ...copy.cache.profiles[copy.cache.short_profile!]!, retention_s: 3600, rely_on_s: 3600, stamp: { source: "provider-docs", date: "2026-12-04" } };
    }))).toContain("cache_long");
    // X3: a lifetime stamped pi.dev.
    expect(found(edit((copy) => void (copy.cache.profiles[copy.cache.short_profile!]!.stamp = { source: "pi.dev", date: "2026-11-26" })))).toContain("cache_short");
    // A limit the page does not show, with no `listing` label, is a difference; with it, the allowed fallback.
    const unlabelled = edit((copy) => void (copy.limits.max_output = 999));
    expect(found(unlabelled)).toContain("max_output");
    // A price stamped with another source.
    expect(found(edit((copy) => void (copy.pricing.stamp = { source: "pi.dev", date: null })))).toContain("price");
    // An entry with no reading.
    expect(found(data.readings.map((one) => (one !== provider ? one : { ...one, readings: one.readings.filter((item) => item !== reading) })))).toEqual(["entry"]);
  });

  it("allows a limit the page leaves Unknown only where the reading labels it as the provider's listing", () => {
    const provider = data.readings.find((one) => one.readings.some((reading) => reading.entry))!;
    const reading = provider.readings.find((one) => one.entry)!;
    const ref = `${reading.provider}/${reading.model}`;
    const summary = data.summaries.get(ref)!;
    const blank = { ...summary, safe: { ...summary.safe, max_output: { ...summary.safe.max_output, value: null, source: null, date: null, sources: [] } } };
    const summaries = new Map(data.summaries).set(ref, blank);
    const labelled = data.readings.map((one) => (one !== provider ? one : { ...one, readings: one.readings.map((item) => (item !== reading ? item : { ...item, limits: { ...item.limits, max_output: 4096 }, limit_notes: { ...item.limit_notes, max_output: { source: "listing" as const, date: "2026-11-29", at_least: false, reason: null } } })) }));
    const report = pageApiParity(summaries, labelled);
    expect(report.listing).toEqual([{ ref, quantity: "max_output", value: 4096, date: "2026-11-29" }]);
    expect(report.differences.filter((item) => item.ref === ref)).toEqual([]);
    const unlabelled = data.readings.map((one) => (one !== provider ? one : { ...one, readings: one.readings.map((item) => (item !== reading ? item : { ...item, limits: { ...item.limits, max_output: 4096 } })) }));
    expect(pageApiParity(summaries, unlabelled).differences.filter((item) => item.ref === ref).map((item) => item.quantity)).toEqual(["max_output"]);
  });
});

const published = join(ROOT, "data", "published");

describe.skipIf(!existsSync(join(published, "bundle")) || !existsSync(join(published, "v2", "readings")))("the page and the API on the published dataset", () => {
  const data = publication(published);
  const report = pageApiParity(data.summaries, data.readings);

  it("give every one of the dataset's entries the same five values, with the same source and date: no difference but the labelled listing fallback", () => {
    console.log(`Page-API parity: ${summaryOf(report)}`);
    expect(report.entries).toBe(data.summaries.size);
    expect(report.entries).toBeGreaterThan(7000);
    expect(report.differences, summaryOf(report)).toEqual([]);
    for (const quantity of ["price", "cache_short", "cache_long"] as const) expect(report.same[quantity], quantity).toBe(report.entries);
    for (const quantity of ["input_window", "max_output"] as const) expect(report.same[quantity] + report.listing.filter((item) => item.quantity === quantity).length, quantity).toBe(report.entries);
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
    expect(vercel.cache.profiles["1h"]).toMatchObject({ retention_s: 3600, rely_on_s: 3600, stamp: { source: "providers.dev", date: "2026-12-04" } });
    expect(vercel.cache.regimes).toEqual([{ when: { api: "responses", cache_hint: "1h", request_option: "caching:auto" }, value: "1h" }, { when: {}, value: "5m" }]);
    const copilot = data.readings.find((one) => one.provider === "github-copilot")!;
    for (const model of ["claude-fable-5.2", "claude-haiku-5.5", "claude-opus-5.5", "claude-sonnet-5.5"]) {
      const summary = data.summaries.get(`github-copilot/${model}`)!;
      expect([summary.safe.cache_short.value, summary.safe.cache_long.value], model).toEqual([null, null]);
      const reading = copilot.readings.find((one) => one.model === model)!;
      expect([reading.cache.short_profile, reading.cache.long_profile, Object.keys(reading.cache.profiles)], model).toEqual([null, null, []]);
    }
  });
});
