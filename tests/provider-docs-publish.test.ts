// The source provider-docs beside a hand correction, and its prices, each case through publish(): a small data folder
// with models.dev's real Anthropic import, the real Anthropic override and the real
// data/authored/provider-docs/anthropic.yaml, changed as each case says (docs/design/provider-docs-source.md, "As built").
// 1. The one rule: the documentation speaks only for an entry no one corrected by hand. An entry the overrides correct
//    gets nothing from it (no value, no source, no cache field), and the build prints one notice for it.
// 2. Which source states a value is decided as before the documentation came (0b2bf2a): the inputs of the second
//    review, on an entry the documentation does not speak for, give what that code gave.
// 3. A price of the file is read from its text, at most six places, and a fast or batch factor must give every
//    authored price exactly, in whole millionths; bands by prompt size must rise.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml, stringify } from "yaml";
import { describe, expect, it } from "vitest";
import { publish } from "../scripts/lib/publish.ts";
import { product } from "../src/core/policies.ts";
import { parseDocsYaml } from "../src/core/provider-docs.ts";
import type { Index } from "../src/core/entries.ts";
import type { Meta, ModelExtension } from "../src/core/schema.ts";
import { One, ProviderReadings } from "../src/core/v3/contract.ts";
import { evaluateReading } from "../src/core/v3/readings.ts";
import { ROOT, tempDataDir } from "./helpers.ts";

const OPUS = "claude-opus-5-5";
const HAIKU = "claude-haiku-5-5";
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
  /** Change the documentation's file: its prices are the text the file holds ("40.000000000000001"). */
  docs?: (file: Json) => void;
  /** No documentation file at all. */
  noDocs?: boolean;
  /** Skip v3 projection for synthetic fixtures that intentionally violate v3 retention invariants. */
  v3?: boolean;
}

/** The file as YAML, with each price written plain, as a person writes it: never quoted. */
const docsYaml = (file: Json): string => stringify(file).replace(/(["'])(\d+(?:\.\d+)?)\1/g, "$2");

/** Publish the small data folder of a case; the published Opus 5.5, its reading and the build's report. */
function built(change: Case, ref = REF) {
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
  if (!change.noDocs) {
    const docs = parseDocsYaml(readFileSync(join(ROOT, "data/authored/provider-docs/anthropic.yaml"), "utf8")) as Json;
    change.docs?.(docs);
    writeFileSync(join(dataDir, "authored/provider-docs/anthropic.yaml"), docsYaml(docs));
  }
  const withV3 = change.v3 !== false;
  const report = publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-12-02T08:00:00Z"), ...(withV3 ? { v3: true } : {}) });
  if (!report.ok) return { report, summary: undefined, reading: undefined, meta: undefined, entry: undefined };
  const site = join(dataDir, "published", "site", "data");
  const index = JSON.parse(readFileSync(join(site, "index.json"), "utf8")) as Index;
  const readings = withV3 ? One(ProviderReadings).parse(JSON.parse(readFileSync(join(dataDir, "published", "v3", "readings", "anthropic.json"), "utf8"))).data : undefined;
  const meta = JSON.parse(readFileSync(join(site, "meta.json"), "utf8")) as Meta | { data: Meta };
  const entries = JSON.parse(readFileSync(join(site, "entries", "anthropic", "0.json"), "utf8")) as Record<string, { providers_dev: ModelExtension }>;
  const model = ref.slice(ref.indexOf("/") + 1);
  return {
    entry: entries[model]!.providers_dev,
    report,
    summary: index.entries.find((entry) => entry.ref === ref)!,
    reading: readings?.readings.find((reading) => reading.model === model),
    meta: "data" in meta ? meta.data : meta,
  };
}
const priceOf = (file: Json, model: string): Json => (file.models as Record<string, Json>)[model]!.price as Json;
type Built = ReturnType<typeof built>;
/** Every source each safe quantity lists, as [source, value]. */
const sourcesOf = (summary: NonNullable<Built["summary"]>) =>
  Object.fromEntries((["input_window", "max_output", "cache_short", "cache_long"] as const).map((quantity) => [quantity, summary.safe[quantity].sources.map((item) => [item.source, item.value])]));
/** The build's notices that the documentation was not applied. */
const notApplied = (meta: Built["meta"]) => meta!.issues.filter((issue) => issue.code === "provider-docs-not-applied");
/** Nothing of the documentation on the entry: no source of a safe value, no page among the price's evidence. */
function silent(summary: NonNullable<Built["summary"]>, entry: NonNullable<Built["entry"]>): void {
  for (const quantity of ["input_window", "max_output", "cache_short", "cache_long", "price"] as const) {
    expect(summary.safe[quantity].sources.map((item) => item.source), quantity).not.toContain("provider-docs");
  }
  expect(JSON.stringify(entry.pricing.evidence)).not.toContain("platform.claude.com");
}

describe("1. the documentation speaks only for an entry no one corrected by hand", () => {
  it("Opus's price and output limit, absent from the import and null in an override, are unknown: not $4 and 128,000", () => {
    const { report, summary, reading, entry, meta } = built({
      imported: (opus) => {
        delete opus.cost;
        delete (opus.limit as Json).output;
      },
      rules: [{ set: { cost: null, limit: { output: null } } }],
    });
    expect(report.errors).toEqual([]);
    expect(reading!.limits?.max_output?.value ?? null).toBeNull();
    expect(reading!.price?.text ?? []).toEqual([]);
    expect(summary!.safe.max_output).toMatchObject({ value: null });
    expect(summary!.safe.price).toMatchObject({ source: null });
    silent(summary!, entry!);
    const notices = notApplied(meta);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ level: "notice", target: REF });
    expect(notices[0]!.message).toMatch(new RegExp(`^provider-docs not applied to ${REF}: it has a hand override\\. `));
    expect(notices[0]!.message).toContain("max_output: the documentation 128000, the entry unknown");
    expect(notices[0]!.message).toContain("price: the documentation input 4, output 20");
    expect(notices[0]!.message).not.toContain("is published");
  });

  it("an override and an import both at $3 and 64,000: stays $3 and 64,000", () => {
    const { report, summary, reading, entry, meta } = built({
      imported: (opus) => {
        ((((opus.cost as Json).text as Json).input as Json).price as number) = 3;
        (opus.limit as Json).output = 64000;
      },
      rules: [{ set: { cost: { text: { input: { price: 3 } } }, limit: { output: 64000 } } }],
    });
    expect(report.errors).toEqual([]);
    expect(reading!.limits?.max_output?.value).toBe(64000);
    const evaluated = evaluateReading(reading!, { at: "2026-12-02T08:00:00Z", service_tier: "standard", batch: false, input_tokens: 1000, region: "global", cache_hint: "none" }, "2026-12-02T08:00:00Z");
    expect(evaluated.price.slice(0, 2)).toEqual([3, 20]);
    expect(summary!.safe.max_output).toMatchObject({ value: 64000 });
    expect(summary!.safe.price.sources.map((item) => [item.source, item.input])).toEqual([["models.dev", 3]]);
    silent(summary!, entry!);
    expect(notApplied(meta)[0]!.message).toContain("max_output: the documentation 128000, the entry 64000");
  });

  it("the cache minimum and breakpoints set by hand to 1,024 and 2 are published as 1,024 and 2", () => {
    const { report, summary, entry, meta } = built({ rules: [{ set: { capabilities: { cache: { explicit: { min_tokens: 1024, max_breakpoints: 2 } } } } }] });
    expect(report.errors).toEqual([]);
    expect(entry!.cache.documented.modes.explicit).toMatchObject({ min_tokens: 1024, max_breakpoints: 2 });
    silent(summary!, entry!);
    expect(meta!.issues.filter((issue) => issue.code === "provider-docs-differs" && issue.target.startsWith(REF))).toEqual([]);
    const message = notApplied(meta)[0]!.message;
    expect(message).toContain("min_tokens: the documentation 512, the entry 1024");
    expect(message).toContain("max_breakpoints: the documentation 4, the entry 2");
  });

  it("the same correction written as an object with min_tokens: null and max_breakpoints: null is published as written, not 512 and 4", () => {
    const { report, summary, entry, meta } = built({ rules: [{ set: { capabilities: { cache: { explicit: { min_tokens: null, max_breakpoints: null } } } } }] });
    expect(report.errors).toEqual([]);
    expect(entry!.cache.documented.modes.explicit).toMatchObject({ min_tokens: null, max_breakpoints: null });
    silent(summary!, entry!);
    expect(notApplied(meta)[0]!.message).toContain("min_tokens: the documentation 512, the entry unknown");
  });

  it("a price condition stays beside the documented price, with its own evidence", () => {
    const { report, summary, entry, meta } = built({ rules: [{ price_conditions: ["A sentence the test states."] }] });
    expect(report.errors).toEqual([]);
    expect(summary!.safe.price.source).toBe("provider-docs");
    expect(entry!.pricing.conditions).toEqual(["A sentence the test states."]);
    expect(entry!.pricing.evidence.map((item) => item.url)).toContain(evidence[0]!.url);
    expect(notApplied(meta)).toEqual([]);
  });

  it("an entry with no override gets the documentation as before, and no notice", () => {
    const { report, summary, entry, meta } = built({});
    expect(report.errors).toEqual([]);
    for (const quantity of ["input_window", "max_output", "cache_short", "cache_long", "price"] as const) expect(summary!.safe[quantity].source, quantity).toBe("provider-docs");
    expect(entry!.pricing.evidence.map((item) => item.url)).toEqual(["https://platform.claude.com/docs/en/about-claude/pricing"]);
    expect(notApplied(meta)).toEqual([]);
  });
});

describe("1b. an entry with a hand override is published exactly as without its documentation record", () => {
  // The invariant of the one rule: value for value and source for source, the entry, its summary and its reading equal
  // the build whose documentation file has no record of the entry; the one difference is the build's notice.
  const cases: Record<string, Case> = {
    "a separate price note cannot cancel a date correction": {
      rules: [{ price_conditions: ["Subject to an offer."] }, { set: { release_date: "2026-09-03" } }],
    },
    "a price note in the same rule as a corrected rate": {
      rules: [{ price_conditions: ["Introductory."], promotional: true, set: { cost: { text: { input: { price: 3 } } } } }],
    },
    "price and output null by hand, absent from the import": {
      imported: (opus) => {
        delete opus.cost;
        delete (opus.limit as Json).output;
      },
      rules: [{ set: { cost: null, limit: { output: null } } }],
    },
    "$3 and 64,000 in the import and the override": {
      imported: (opus) => {
        ((((opus.cost as Json).text as Json).input as Json).price as number) = 3;
        (opus.limit as Json).output = 64000;
      },
      rules: [{ set: { cost: { text: { input: { price: 3 } } }, limit: { output: 64000 } } }],
    },
    "cache minimum and breakpoints 1,024 and 2": { rules: [{ set: { capabilities: { cache: { explicit: { min_tokens: 1024, max_breakpoints: 2 } } } } }] },
    "cache minimum and breakpoints null": { rules: [{ set: { capabilities: { cache: { explicit: { min_tokens: null, max_breakpoints: null } } } } }] },
    "[5m, 1h] restated beside a 2-minute implicit lifetime": {
      v3: false,
      imported: (opus) => {
        ((opus.capabilities as Json).cache as Json).implicit = { ttl: ["2m"] };
      },
      rules: [{ set: { capabilities: { cache: { explicit: { ttl: ["5m", "1h"] } } } } }],
    },
    "limit.output corrected beside an imported limit: null": {
      imported: (opus) => {
        opus.limit = null;
      },
      rules: [{ set: { limit: { output: 64000 } } }],
    },
  };
  for (const [name, change] of Object.entries(cases)) {
    it(name, () => {
      const withDocs = built(change);
      const withoutRecord = built({
        ...change,
        docs: (file) => {
          delete (file.models as Record<string, Json>)[OPUS];
        },
      });
      expect(withDocs.report.errors).toEqual([]);
      expect(withoutRecord.report.errors).toEqual([]);
      expect(withDocs.entry).toEqual(withoutRecord.entry);
      expect(withDocs.summary).toEqual(withoutRecord.summary);
      expect(withDocs.reading).toEqual(withoutRecord.reading);
      expect(notApplied(withDocs.meta).map((issue) => issue.target)).toEqual([REF]);
      expect(notApplied(withoutRecord.meta)).toEqual([]);
    });
  }
});

describe("2. the second review's inputs give what 0b2bf2a gave", () => {
  // Each on an entry the documentation does not speak for (no file), so that what is checked is the code that decides
  // whether providers.dev states a value. The expected values are 0b2bf2a's on the same inputs; f49d016 gave
  // providers.dev a statement in each. With the file, the documentation is not applied to Opus (part 1).
  it("restating the [5m, 1h] list beside an imported 2-minute implicit lifetime states nothing: models.dev's lifetimes stand alone", () => {
    const { report, summary } = built({
      noDocs: true,
      v3: false,
      imported: (opus) => {
        ((opus.capabilities as Json).cache as Json).implicit = { ttl: ["2m"] };
      },
      rules: [{ set: { capabilities: { cache: { explicit: { ttl: ["5m", "1h"] } } } } }],
    });
    expect(report.errors).toEqual([]);
    expect(sourcesOf(summary!)).toMatchObject({ cache_short: [["models.dev", 120]], cache_long: [["models.dev", 300]] });
  });

  it("replacing [5m, 1h] with [5m] withholds the hour: providers.dev states it unknown, before models.dev's 3,600", () => {
    const { report, summary } = built({ noDocs: true, rules: [{ set: { capabilities: { cache: { explicit: { ttl: ["5m"] } } } } }] });
    expect(report.errors).toEqual([]);
    expect(summary!.safe.cache_long).toMatchObject({ value: null, source: "providers.dev" });
    expect(summary!.safe.cache_long.sources.map((item) => [item.source, item.value, item.withheld])).toEqual([["providers.dev", null, true], ["models.dev", 3600, false]]);
    expect(sourcesOf(summary!).cache_short).toEqual([["models.dev", 300]]);
  });

  it("with an imported limit: null, correcting limit.output alone states nothing of the window", () => {
    const { report, summary } = built({
      noDocs: true,
      imported: (opus) => {
        opus.limit = null;
      },
      rules: [{ set: { limit: { output: 64000 } } }],
    });
    expect(report.errors).toEqual([]);
    expect(summary!.safe.input_window).toMatchObject({ value: null, source: null, sources: [] });
    expect(sourcesOf(summary!).max_output).toEqual([["providers.dev", 64000]]);
  });
});

describe("3. a price of the file is exact, or the build stops", () => {
  const refused = (docs: (file: Json) => void, words: RegExp): void => {
    const { report } = built({ docs });
    expect(report.ok).toBe(false);
    expect(report.errors.join("\n")).toMatch(words);
  };
  it("refuses 8 / 40.000000000000001, naming the row", () => {
    refused((file) => {
      priceOf(file, OPUS).fast = { input: "8", output: "40.000000000000001" };
    }, /models\.claude-opus-5-5\.price\.fast\.output: the price "40\.000000000000001" is not a plain decimal of US dollars with at most six places/);
  });
  it("refuses 8.000000000004 / 40.00000000002", () => {
    refused((file) => {
      priceOf(file, OPUS).fast = { input: "8.000000000004", output: "40.00000000002" };
    }, /models\.claude-opus-5-5\.price\.fast\.input: the price "8\.000000000004"/);
  });
  it("refuses Opus's fast output 40.00000000002", () => {
    refused((file) => {
      priceOf(file, OPUS).fast = { input: "8", output: "40.00000000002" };
    }, /models\.claude-opus-5-5\.price\.fast\.output: the price "40\.00000000002"/);
  });
  it("refuses Opus's batch output 10.000000000004", () => {
    refused((file) => {
      priceOf(file, OPUS).batch = [{ input: "2", output: "10.000000000004" }];
    }, /models\.claude-opus-5-5\.price\.batch\.0\.output: the price "10\.000000000004"/);
  });
  it("refuses a price that is no plain decimal: 4e0", () => {
    refused((file) => {
      ((priceOf(file, OPUS).rows as Json[])[0]!).input = "4e0";
    }, /models\.claude-opus-5-5\.price\.rows\.0\.input: the price "4e0"/);
  });
  it("refuses a factor that misses an authored price by one millionth: 8 / 40.000001", () => {
    refused((file) => {
      priceOf(file, OPUS).fast = { input: "8", output: "40.000001" };
    }, /claude-opus-5-5.*the fast price \(8 \/ 40\.000001\) is not one factor/);
  });
  it("refuses one fast price for a model priced in two bands", () => {
    refused((file) => {
      priceOf(file, HAIKU).fast = { input: "0.2", output: "1" };
    }, /claude-haiku-5-5.*one fast price .* in 2 bands/);
  });
  it("refuses bands whose bounds descend", () => {
    refused((file) => {
      const price = priceOf(file, HAIKU);
      const [first, last] = price.rows as Json[];
      price.rows = [first, { ...last, prompt_up_to: 50000 }, { ...last, prompt_over: 50000 }];
      delete price.batch;
    }, /claude-haiku-5-5.*price row 2 is for prompts over 100000 and up to 50000: its upper size must be above its lower one/);
  });
  it("refuses bands whose bounds are equal", () => {
    refused((file) => {
      const price = priceOf(file, HAIKU);
      const [first, last] = price.rows as Json[];
      price.rows = [first, { ...last, prompt_up_to: 100000 }, last];
      delete price.batch;
    }, /claude-haiku-5-5.*price row 2 is for prompts over 100000 and up to 100000/);
  });
  it("publishes a valid three-band file's three rates, and its batch rates, digit for digit", () => {
    const { report, reading, entry } = built(
      {
        docs: (file) => {
          const price = priceOf(file, HAIKU);
          const [first, last] = price.rows as Json[];
          const third = { prompt_over: 200000, input: "1.234566", output: "6.172834", cache_write_5m: "1.543208", cache_write_1h: "2.469132", cache_read: "0.123457" };
          price.rows = [first, { ...last, prompt_up_to: 200000 }, third];
          price.batch = [
            { prompt_up_to: 100000, input: "0.05", output: "0.25" },
            { prompt_over: 100000, prompt_up_to: 200000, input: "0.25", output: "1.25" },
            { prompt_over: 200000, input: "0.617283", output: "3.086417" },
          ];
        },
      },
      `anthropic/${HAIKU}`,
    );
    expect(report.errors).toEqual([]);
    const evalBand = (input_tokens: number, cache_hint: string, batch = false) =>
      evaluateReading(reading!, { at: "2026-12-02T08:00:00Z", api: "messages", service_tier: "standard", batch, input_tokens, region: "global", cache_hint }, "2026-12-02T08:00:00Z").price;
    const rows = [
      evalBand(100000, "5m"),
      evalBand(200000, "5m"),
      evalBand(200001, "5m"),
    ];
    expect(rows.map(([input, output, cache_read]) => [input, output, cache_read])).toEqual([
      [0.1, 0.5, 0.01],
      [0.5, 2.5, 0.05],
      [1.234566, 6.172834, 0.123457],
    ]);
    expect([rows[2]![3], evalBand(200001, "1h")[3]]).toEqual([1.543208, 2.469132]);
    // The batch price is published as one factor; the amount of each band is that factor on the band's rate, as the
    // site works it out (`product`), and it is the authored amount for every band.
    const batch = entry!.pricing.rules!.filter((rule) => JSON.stringify(rule.when).includes("batch"));
    expect(batch.map((rule) => [rule.operation, rule.amount])).toEqual([["multiply", 0.5]]);
    expect(batch[0]!.resulting_rates!.filter((rate) => rate.meter !== "text.cache_read").map((rate) => [rate.meter, rate.amount])).toEqual([["text.input", 0.05], ["text.output", 0.25]]);
    expect(rows.map(([input, output]) => [product(input!, 0.5), product(output!, 0.5)])).toEqual([[0.05, 0.25], [0.25, 1.25], [0.617283, 3.086417]]);
    expect([evalBand(100000, "none", true).slice(0, 2), evalBand(200000, "none", true).slice(0, 2), evalBand(200001, "none", true).slice(0, 2)]).toEqual([
      [0.05, 0.25],
      [0.25, 1.25],
      [0.617283, 3.086417],
    ]);
  });
});
