// A lifetime the live page contradicts is withdrawn on its own profile: the other lifetime keeps its profile, its
// documented value and its date, and the withdrawn one falls back to the next source (D7), through the safe values,
// the cache record, the v3 profiles and evaluated quotes, and back again once the page confirms it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as yaml } from "yaml";
import { applyDocsCheck, mergeDocsCheckFile, parseDocsYaml, ProviderDocsFile, ProviderDocsSetCheck, type ProviderDocsCheckFile } from "../src/core/provider-docs.ts";
import { checkTableDocsSet } from "../src/core/provider-docs/model-tables.ts";
import type { FetchedDocPage } from "../src/core/provider-docs/page-text.ts";
import { resolve } from "../src/core/resolve.ts";
import { AccessRules, ext, OverrideFile, type OverrideRule, type UpstreamCatalog } from "../src/core/schema.ts";
import { entryBuilder } from "../src/core/v3/entries.ts";
import { projectReading } from "../src/core/v3/projection.ts";
import { evaluateReading } from "../src/core/v3/readings.ts";
import { ROOT } from "./helpers.ts";

const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const file = ProviderDocsFile.parse(parseDocsYaml(read("data/authored/provider-docs/alibaba.yaml")));
const overrides = OverrideFile.parse(yaml(read("data/authored/overrides/alibaba.yaml")));
const upstream: UpstreamCatalog = { alibaba: JSON.parse(read("data/upstream/providers/alibaba.json")) };
const access = AccessRules.parse(yaml(read("data/authored/access.yaml")));
const TTL = "TTL can only be `5m` or `1h`.";
const IMPORTED = "2026-12-11";
const READ = file.pages["ali-cache"]!.read;

/** The Alibaba set checked on the saved pages, with the TTL sentence of the cache page as given. */
function checked(today: string, sentence = TTL): ProviderDocsCheckFile {
  const fetched: Record<string, FetchedDocPage> = {};
  for (const [id, page] of Object.entries(file.pages)) {
    const url = page.url + ".md";
    let body = read("tests/fixtures/provider-docs/alibaba/" + (id === "qwen-pricing" ? "singapore" : id) + ".md");
    if (id === "ali-cache") {
      expect(body).toContain(TTL);
      body = body.replace(TTL, sentence);
    }
    fetched[id] = { ok: true, fetchUrl: url, finalUrl: url, redirected: false, httpStatus: 200, contentType: "text/markdown", format: "markdown", body };
  }
  return { schema: 1, sets: { [file.id]: ProviderDocsSetCheck.parse(checkTableDocsSet({ file, today, fetched })) } };
}

function build(stored: ProviderDocsCheckFile | undefined, rules = overrides, docs = [file]) {
  const { catalog, issues } = resolve({ upstream, access, overrides: [rules], providerDocs: docs, ...(stored ? { providerDocsCheck: stored } : {}), additions: [], routes: {}, upstreamDate: IMPORTED });
  const at = "2027-01-09T12:00:00Z";
  const make = entryBuilder(catalog, { generated_at: at, contract_version: 3, dataset_version: "test" }, upstream);
  return {
    issues,
    model: (id: string) => ext(catalog.alibaba!.models[id]!),
    entry: (id: string) => make({ provider: "alibaba", model: catalog.alibaba!.models[id]!, listing: null }).data,
    at,
  };
}

const models = [
  { id: "qwen4-max", writes: { "5m": 1.875, "1h": 3 } },
  { id: "qwen4-35b-a3b", writes: { "5m": 0.075, "1h": 0.12 } },
];
const changes = [
  { label: "the short lifetime", sentence: "TTL can only be `10m` or `1h`.", withdrawn: ["cache_short"] },
  { label: "the long lifetime", sentence: "TTL can only be `5m` or `2h`.", withdrawn: ["cache_long"] },
  { label: "both lifetimes", sentence: "TTL can only be `10m` or `2h`.", withdrawn: ["cache_short", "cache_long"] },
];

describe.each(changes)("withdrawing $label", ({ sentence, withdrawn }) => {
  const stored = checked("2027-01-09", sentence);
  const built = build(stored);
  const of = (quantity: string) => withdrawn.includes(quantity)
    ? { value: quantity === "cache_short" ? 300 : 3600, source: "models.dev", date: IMPORTED }
    : { value: quantity === "cache_short" ? 300 : 3600, source: "provider-docs", date: "2027-01-09" };

  it.each(models)("keeps each lifetime on its own profile for $id", ({ id, writes }) => {
    const set = stored.sets[file.id]!;
    expect(set.pages["qwen-pricing"]!.status).toBe("confirmed");
    expect(set.pages["ali-cache"]!.status).toBe("differs");
    const applied = applyDocsCheck(file, id, file.models[id]!, set);
    expect(applied.withdrawn.map((item) => item.quantity)).toEqual(withdrawn);
    expect(applied.lifetimes).toEqual({ short: withdrawn.includes("cache_short") ? null : "5m", long: withdrawn.includes("cache_long") ? null : "1h" });

    // Resolution and provenance: the safe value, its source and date, and the record that carries it.
    const model = built.model(id);
    for (const [quantity, profile] of [["cache_short", "short"], ["cache_long", "long"]] as const) {
      const want = of(quantity);
      expect(model.safe[quantity], quantity).toMatchObject(want);
      const docs = model.safe[quantity].sources.filter((item) => item.source === "provider-docs");
      expect(docs, quantity).toEqual(withdrawn.includes(quantity) ? [] : [expect.objectContaining({ value: want.value, date: "2027-01-09", evidence_url: file.pages["ali-cache"]!.url })]);
      expect(model.cache.lifetime[profile], quantity).toMatchObject({ safe_s: want.value, source: want.source, date: want.date });
    }
    const ref = "alibaba/" + id;
    expect(built.issues.filter((issue) => issue.code === "provider-docs-withdrawn" && issue.target.startsWith(ref + "#")).map((issue) => issue.target))
      .toEqual(withdrawn.map((quantity) => ref + "#" + quantity));
    expect(built.issues.filter((issue) => issue.target === ref + "#safe.cache_short" || issue.target === ref + "#safe.cache_long")).toEqual([]);

    // v3: each profile relies on no more than it retains, and writes at its own price.
    const entry = built.entry(id);
    const reading = projectReading({ ...entry, offers: [], entry: true }, false);
    expect(entry.cache.profiles["5m"]).toMatchObject({ retention_s: 300, rely_on_s: 300, stamp: { source: of("cache_short").source } });
    expect(entry.cache.profiles["1h"]).toMatchObject({ retention_s: 3600, rely_on_s: 3600, stamp: { source: of("cache_long").source } });
    for (const api of ["messages", "responses", "chat-completions"]) {
      for (const [cache_hint, seconds, write] of [["none", 300, writes["5m"]], ["5m", 300, writes["5m"]], ["1h", 3600, writes["1h"]]] as const) {
        const quote = evaluateReading(reading, { api, cache_hint, request_option: "cache:explicit", at: built.at }, built.at);
        expect([quote.retention_s, quote.rely_on_s, quote.price.at(-1)], `${api} ${cache_hint}`).toEqual([seconds, seconds, write]);
      }
    }
  });

  it("publishes both documented lifetimes again once the page states them", () => {
    const merged = mergeDocsCheckFile(checked("2027-01-02", sentence), checked("2027-01-09"), "2027-01-09").file;
    const recovered = build(merged);
    for (const { id } of models) {
      expect(applyDocsCheck(file, id, file.models[id]!, merged.sets[file.id]!).withdrawn).toEqual([]);
      const model = recovered.model(id);
      expect(model.safe.cache_short).toMatchObject({ value: 300, source: "provider-docs", date: "2027-01-09" });
      expect(model.safe.cache_long).toMatchObject({ value: 3600, source: "provider-docs", date: "2027-01-09" });
      expect(recovered.entry(id).cache.profiles["5m"]).toMatchObject({ retention_s: 300, rely_on_s: 300, stamp: { source: "provider-docs", date: "2027-01-09" } });
    }
    expect(recovered.issues.filter((issue) => issue.code === "provider-docs-withdrawn")).toEqual([]);
  });

  it("leaves an entry with a hand correction as published without the documentation", () => {
    const id = "qwen4-35b-a3b";
    const rule: OverrideRule = { models: [id], set: { limit: { output: 65536 } }, reason: "A hand correction for this test.", evidence: [{ kind: "documented", url: "https://example.com/qwen", date: "2026-12-01" }] };
    const corrected = { ...overrides, rules: [...overrides.rules, rule] };
    const withDocs = build(stored, corrected).model(id);
    const without = build(undefined, corrected, []).model(id);
    expect(withDocs.safe.cache_short).toEqual(without.safe.cache_short);
    expect(withDocs.safe.cache_long).toEqual(without.safe.cache_long);
    expect(withDocs.cache.lifetime).toEqual(without.cache.lifetime);
  });
});

it("dates a lifetime the page still states, and an unread page keeps both (D6)", () => {
  const unread = build(checked("2027-01-09", "TTL can be any value.")).model("qwen4-max");
  expect(unread.safe.cache_short).toMatchObject({ value: 300, source: "provider-docs", date: READ });
  expect(unread.safe.cache_long).toMatchObject({ value: 3600, source: "provider-docs", date: READ });
});
