// The review of the source provider-docs (docs/design/provider-docs-source.md), its four cases, each through
// publish(): a small data folder with models.dev's real Anthropic import, the real Anthropic override and the real
// data/authored/provider-docs/anthropic.yaml, changed as each case says.
// 1. A hand correction always comes before the documentation, decided from the override's presence, never from a
//    difference between the import and the published entry: a field set to null where the import has none (A), and
//    a field set to what the import already says (B).
//    (Case B's price also differs in "other": the fast and batch rates a factor makes of another input price.)
// 2. The documentation's cache minimum and breakpoints never overwrite a hand correction.
// 3. docsCost refuses bands by prompt size that do not rise.
// 4. docsCost accepts a fast or batch factor only where it gives every authored price exactly, as decimals.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml, stringify } from "yaml";
import { describe, expect, it } from "vitest";
import { publish } from "../scripts/lib/publish.ts";
import type { Index } from "../src/core/entries.ts";
import type { ProviderReadings } from "../src/core/readings.ts";
import type { Meta, ModelExtension } from "../src/core/schema.ts";
import { ROOT, tempDataDir } from "./helpers.ts";

const OPUS = "claude-opus-5-5";
const REF = `anthropic/${OPUS}`;
type Json = Record<string, unknown>;
const read = (path: string): Json => JSON.parse(readFileSync(join(ROOT, path), "utf8")) as Json;
const readYaml = (path: string): Json => parseYaml(readFileSync(join(ROOT, path), "utf8")) as Json;
const evidence = [{ kind: "documented", url: "https://example.com/opus", date: "2026-12-02", note: "A hand correction for the test." }];

interface Case {
  /** Change models.dev's Opus 5.5 as imported. */
  imported?: (opus: Json) => void;
  /** More rules of data/authored/overrides/anthropic.yaml, for Opus 5.5. */
  rules?: Json[];
  /** Change the documentation's file. */
  docs?: (file: Json) => void;
}

/** Publish the small data folder of a case; the published Opus 5.5, its reading and the build's report. */
function built(change: Case) {
  const dataDir = tempDataDir();
  mkdirSync(join(dataDir, "upstream", "providers"), { recursive: true });
  mkdirSync(join(dataDir, "authored", "overrides"), { recursive: true });
  mkdirSync(join(dataDir, "authored", "provider-docs"), { recursive: true });
  copyFileSync(join(ROOT, "data/upstream/meta.json"), join(dataDir, "upstream/meta.json"));
  const anthropic = read("data/upstream/providers/anthropic.json");
  change.imported?.((anthropic.models as Record<string, Json>)[OPUS]!);
  writeFileSync(join(dataDir, "upstream/providers/anthropic.json"), JSON.stringify(anthropic));
  for (const file of ["access.yaml", "routes.yaml", "catalog-rules.yaml"]) copyFileSync(join(ROOT, "data/authored", file), join(dataDir, "authored", file));
  const override = readYaml("data/authored/overrides/anthropic.yaml");
  override.rules = [...(override.rules as Json[]), ...(change.rules ?? []).map((rule) => ({ models: [OPUS], reason: "A hand correction for the test.", evidence, ...rule }))];
  writeFileSync(join(dataDir, "authored/overrides/anthropic.yaml"), stringify(override));
  const docs = readYaml("data/authored/provider-docs/anthropic.yaml");
  change.docs?.(docs);
  writeFileSync(join(dataDir, "authored/provider-docs/anthropic.yaml"), stringify(docs));
  const report = publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-12-02T08:00:00Z") });
  if (!report.ok) return { report, summary: undefined, reading: undefined, meta: undefined, entry: undefined };
  const site = join(dataDir, "published", "site", "data");
  const index = JSON.parse(readFileSync(join(site, "index.json"), "utf8")) as Index;
  const readings = JSON.parse(readFileSync(join(site, "readings", "anthropic.json"), "utf8")) as ProviderReadings;
  const meta = JSON.parse(readFileSync(join(site, "meta.json"), "utf8")) as Meta | { data: Meta };
  const entries = JSON.parse(readFileSync(join(site, "entries", "anthropic", "0.json"), "utf8")) as Record<string, { providers_dev: ModelExtension }>;
  return {
    entry: entries[OPUS]!.providers_dev,
    report,
    summary: index.entries.find((entry) => entry.ref === REF)!,
    reading: readings.readings.find((reading) => reading.ref === REF)!,
    meta: "data" in meta ? meta.data : meta,
  };
}
const opusPrice = (file: Json): Json => ((file.models as Record<string, Json>)[OPUS]!.price as Json);
const haikuPrice = (file: Json): Json => ((file.models as Record<string, Json>)["claude-haiku-5-5"]!.price as Json);

describe("1. a hand correction comes before the documentation, from the override's presence", () => {
  it("A: Opus's price and output limit absent from the import and set to null by hand are unknown, not the documentation's $4 and 128,000", () => {
    const { report, summary, reading } = built({
      imported: (opus) => {
        delete opus.cost;
        delete (opus.limit as Json).output;
      },
      rules: [{ set: { cost: null, limit: { output: null } } }],
    });
    expect(report.errors).toEqual([]);
    expect(reading!.max_output.value).toBeNull();
    expect(reading!.prices).toEqual([]);
    expect(summary!.safe.max_output).toMatchObject({ value: null, source: "providers.dev" });
    expect(summary!.safe.max_output.sources.map((item) => [item.source, item.withheld, item.value])).toEqual([["providers.dev", true, null], ["provider-docs", false, 128000]]);
    expect(summary!.safe.price).toMatchObject({ source: "providers.dev", agreement: "differ" });
    expect(summary!.safe.price.sources[0]).toMatchObject({ source: "providers.dev", withheld: true });
  });

  it("B: an override that says what the import says ($3, 64,000) stays the value, with the documentation as a differing source", () => {
    const { report, summary, reading } = built({
      imported: (opus) => {
        ((((opus.cost as Json).text as Json).input as Json).price as number) = 3;
        (opus.limit as Json).output = 64000;
      },
      rules: [{ set: { cost: { text: { input: { price: 3 } } }, limit: { output: 64000 } } }],
    });
    expect(report.errors).toEqual([]);
    expect(reading!.max_output.value).toBe(64000);
    expect(reading!.prices[0]!.rows[0]).toMatchObject({ service_tier: null, input: 3, output: 20 });
    expect(summary!.safe.max_output).toMatchObject({ value: 64000, source: "providers.dev", agreement: "differ" });
    expect(summary!.safe.max_output.sources.map((item) => [item.source, item.value])).toEqual([["providers.dev", 64000], ["provider-docs", 128000], ["models.dev", 64000]]);
    expect(summary!.safe.price).toMatchObject({ source: "providers.dev", agreement: "differ", differs: ["input", "other"] });
    expect(summary!.safe.price.sources.map((item) => [item.source, item.input])).toEqual([["providers.dev", 3], ["provider-docs", 4], ["models.dev", 3]]);
    expect(summary!.pricing.evidence.map((item) => item.url)).not.toContain("https://platform.claude.com/docs/en/about-claude/pricing");
  });
});

describe("2. the documentation's cache minimum and breakpoints never overwrite a hand correction", () => {
  it("keeps Opus's 1,024 and 2 set by hand, and warns of the documentation's 512 and 4", () => {
    const { report, entry, meta } = built({ rules: [{ set: { capabilities: { cache: { explicit: { min_tokens: 1024, max_breakpoints: 2 } } } } }] });
    expect(report.errors).toEqual([]);
    expect(entry!.cache.documented.modes.explicit).toMatchObject({ min_tokens: 1024, max_breakpoints: 2 });
    const warned = meta!.issues.filter((issue) => issue.code === "provider-docs-differs" && issue.target.startsWith(REF)).map((issue) => [issue.target, issue.message]);
    expect(warned).toEqual([
      [`${REF}#cache.min_tokens`, expect.stringContaining("states min_tokens 512")],
      [`${REF}#cache.max_breakpoints`, expect.stringContaining("states max_breakpoints 4")],
    ]);
  });
});

describe("3. bands by prompt size must rise", () => {
  it("refuses Haiku's rows up to 100,000; over 100,000 up to 50,000; over 50,000: the build stops", () => {
    const { report } = built({
      docs: (file) => {
        const row = { input: 0.5, output: 2.5, cache_write_5m: 0.625, cache_write_1h: 1, cache_read: 0.05 };
        const price = haikuPrice(file);
        price.rows = [{ ...(price.rows as Json[])[0]!, prompt_up_to: 100000 }, { ...row, prompt_over: 100000, prompt_up_to: 50000 }, { ...row, prompt_over: 50000 }];
        price.batch = [{ prompt_up_to: 100000, input: 0.05, output: 0.25 }, { prompt_over: 100000, prompt_up_to: 50000, input: 0.25, output: 1.25 }, { prompt_over: 50000, input: 0.25, output: 1.25 }];
      },
    });
    expect(report.ok).toBe(false);
    expect(report.errors.join("\n")).toMatch(/claude-haiku-5-5.*upper size must be above its lower one/);
  });
});

describe("4. a factor must give every authored price exactly", () => {
  const refused = (docs: (file: Json) => void, model: string, words: RegExp): void => {
    const { report } = built({ docs });
    expect(report.ok).toBe(false);
    expect(report.errors.join("\n")).toMatch(new RegExp(`${model}.*${words.source}`));
  };
  it("refuses one fast price for Haiku's two bands, which would make a fast row the page does not state", () => {
    refused((file) => {
      haikuPrice(file).fast = { input: 0.2, output: 1 };
    }, "claude-haiku-5-5", /one fast price .* in 2 bands/);
  });
  it("refuses Opus's fast output of 40.00000000002", () => {
    refused((file) => {
      opusPrice(file).fast = { input: 8, output: 40.00000000002 };
    }, OPUS, /fast price .* is not one factor/);
  });
  it("refuses Opus's batch output of 10.000000000004", () => {
    refused((file) => {
      opusPrice(file).batch = [{ input: 2, output: 10.000000000004 }];
    }, OPUS, /batch prices .* are not one factor/);
  });
  it("accepts the file as it is", () => {
    const { report, summary } = built({});
    expect(report.errors).toEqual([]);
    expect(summary!.safe.price.source).toBe("provider-docs");
  });
});
