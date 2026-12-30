import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { EntrySchema, EntrySummarySchema } from "../src/core/contract.ts";
import { isObject } from "../src/core/merge.ts";
import { priceParts, pricingOf } from "../src/core/policies.ts";
import { splitRef } from "../src/core/resolve.ts";
import { RetiredObservations, type Issue, type ModelExtension } from "../src/core/schema.ts";
import { One, ProviderReadings } from "../src/core/v3/contract.ts";
import { fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";
import { readBuildMeta, readCatalog, readIndex } from "../scripts/lib/publication.ts";

const limitFields = ["context", "input", "output"] as const;
const nonPositive = (value: unknown): boolean => typeof value === "number" && value <= 0;

/** Stale-rule issues that fail data hygiene. Scheduled/sync Publish sets ALLOW_REDUNDANT_OVERRIDE=1 and ALLOW_UNMATCHED_INTRODUCTORY=1 so upstream catch-ups or ended introductory rules warn without blocking live deploys. */
function staleMetaIssues(issues: readonly Issue[], env: NodeJS.ProcessEnv = process.env): Issue[] {
  const stale = new Set([
    "unknown-reason-unused",
    ...(env.ALLOW_REDUNDANT_OVERRIDE === "1" ? [] : ["redundant-override"]),
    ...(env.ALLOW_UNMATCHED_INTRODUCTORY === "1" ? [] : ["introductory-price-unmatched"]),
  ]);
  return issues.filter(({ code }) => stale.has(code));
}

describe("the published catalog's data hygiene", () => {
  const publishedDir = join(ROOT, "data", "published");

  it("publishes only positive numeric limits and providers with at least one entry", async () => {
    const catalog = readCatalog(publishedDir);
    const empty: string[] = [];
    const invalid: string[] = [];
    for (const [id, provider] of Object.entries(catalog)) {
      if (Object.keys(provider.models).length === 0) empty.push(id);
      for (const [modelId, model] of Object.entries(provider.models)) {
        const limit = isObject(model.limit) ? model.limit : {};
        for (const field of limitFields) if (nonPositive(limit[field])) invalid.push(`${id}/${modelId}#${field}`);
      }
    }
    expect(invalid).toEqual([]);
    expect(empty).toEqual([]);

    const { providers } = readIndex(publishedDir);
    for (const provider of providers) {
      expect(provider.entry_count, provider.id).toBeGreaterThan(0);
      expect(provider.entry_count, provider.id).toBe(Object.keys(catalog[provider.id]!.models).length);
    }
    expect(providers.map(({ id }) => id).sort()).toEqual(Object.keys(catalog).sort());
  });

  it("publishes the API twin's entire cost for every subscription reference without a zero placeholder", async () => {
    const catalog = readCatalog(publishedDir);
    const placeholders: string[] = [];
    let references = 0;
    for (const [provider, entry] of Object.entries(catalog)) {
      for (const [id, model] of Object.entries(entry.models)) {
        const extension = model.providers_dev as unknown as ModelExtension;
        if (extension.access !== "subscription") continue;
        const ref = `${provider}/${id}`;
        const cost = isObject(model.cost) ? model.cost : {};
        const text = isObject(cost.text) ? cost.text : {};
        if (isObject(text.input) && isObject(text.output) && text.input.price === 0 && text.output.price === 0 &&
            extension.pricing.billing !== "per_use") placeholders.push(ref);
        if (!extension.api_twin && extension.pricing.billing !== "reference") continue;
        references++;
        expect(extension.pricing.billing, ref).toBe("reference");
        expect(extension.pricing.reference_ref, ref).toBe(extension.api_twin?.id);
        const twin = splitRef(extension.api_twin!.id)!;
        const source = catalog[twin.provider]?.models[twin.model];
        expect(source?.cost, ref).toBeDefined();
        expect(model.cost, ref).toEqual(source!.cost);
        expect(extension.counted_price, ref).toEqual((source!.providers_dev as unknown as ModelExtension).safe.price);
      }
    }
    expect(references).toBeGreaterThan(0);
    expect(placeholders).toEqual([]);
  });

  it("publishes Devin's own metered rates consistently across cost, billing and safe.price", async () => {
    const catalog = readCatalog(publishedDir);
    for (const [id, model] of Object.entries(catalog.devin!.models)) {
      const extension = model.providers_dev as unknown as ModelExtension;
      expect(extension.access, id).toBe("subscription");
      if (extension.pricing.billing !== "per_use") continue;
      expect(extension.pricing.reference_ref, id).toBeNull();
      expect(extension.api_twin, id).toBeNull();
      expect(extension.counted_price, id).toBeNull();
      const parts = priceParts(extension.pricing);
      expect(parts, id).not.toBeNull();
      expect(priceParts(pricingOf(model, "api", null, [])), id).toEqual(parts);
      const { input, output, cache_read, cache_write, tiers } = parts!;
      expect(extension.safe.price, id).toMatchObject({ source: "providers.dev", sources: [
        { source: "providers.dev", input, output, cache_read, cache_write, tiers },
      ] });
    }
  });

  it("has no stale introductory rules, redundant overrides, unused unknown reasons, or acknowledged retired orphans in meta", async () => {
    const meta = readBuildMeta(publishedDir);
    expect(staleMetaIssues(meta.issues)).toEqual([]);
    const retired = RetiredObservations.parse(parseYaml(readFileSync(join(ROOT, "data", "authored", "retired-observations.yaml"), "utf8")));
    const retiredTargets = new Set(retired.entries.map((item) => item.entry));
    expect(meta.issues.filter(({ code, target }) => code === "orphan-observation" && retiredTargets.has(target))).toEqual([]);
  });

  it("allows redundant-override and introductory-price-unmatched only when opted in, while keeping unknown-reason-unused strict", () => {
    const sample: Issue[] = [
      { level: "notice", code: "redundant-override", target: "openrouter/anthropic/claude-opus-5.6#cost.text.input.cache.write.5m", message: "redundant" },
      { level: "warning", code: "introductory-price-unmatched", target: "p/m", message: "unmatched" },
      { level: "warning", code: "unknown-reason-unused", target: "p/m#cache_short", message: "unused" },
      { level: "notice", code: "provider-docs-not-applied", target: "openai/gpt-6-astra", message: "other" },
    ];
    expect(staleMetaIssues(sample, {}).map(({ code }) => code)).toEqual([
      "redundant-override",
      "introductory-price-unmatched",
      "unknown-reason-unused",
    ]);
    expect(staleMetaIssues(sample, { ALLOW_REDUNDANT_OVERRIDE: "", ALLOW_UNMATCHED_INTRODUCTORY: "" }).map(({ code }) => code)).toEqual([
      "redundant-override",
      "introductory-price-unmatched",
      "unknown-reason-unused",
    ]);
    expect(staleMetaIssues(sample, { ALLOW_REDUNDANT_OVERRIDE: "1" }).map(({ code }) => code)).toEqual([
      "introductory-price-unmatched",
      "unknown-reason-unused",
    ]);
    expect(staleMetaIssues(sample, { ALLOW_UNMATCHED_INTRODUCTORY: "1" }).map(({ code }) => code)).toEqual([
      "redundant-override",
      "unknown-reason-unused",
    ]);
    expect(staleMetaIssues(sample, { ALLOW_REDUNDANT_OVERRIDE: "1", ALLOW_UNMATCHED_INTRODUCTORY: "1" }).map(({ code }) => code)).toEqual([
      "unknown-reason-unused",
    ]);
  });
});

it("keeps unknown limits optional on the full entry and serializes them as null in derived values", async () => {
  const dataDir = tempDataDir();
  const upstream = fixtureUpstream();
  upstream["limits"] = {
    id: "limits", name: "Limits", models: {
      unknown: { id: "unknown", name: "Unknown", limit: { context: 0, input: -1, output: 0 }, cost: { text: { input: { price: 0 } } } },
      "input-only": { id: "input-only", name: "Input only", limit: { context: -1, input: 4500, output: null } },
    },
  };
  await sync({ dataDir, fetch: fetchReturning(JSON.stringify(upstream)) });
  writeAuthored(dataDir);
  const report = publish({ dataDir, rootDir: ROOT, v3: true });
  expect(report.errors).toEqual([]);
  const published = join(dataDir, "published");
  const { models } = readCatalog(published)["limits"]!;
  const summaries = new Map(readIndex(published).entries.map((entry) => [entry.ref, entry]));
  const unknown = EntrySchema.parse(models["unknown"]);
  expect(unknown.limit).toEqual({});
  expect(unknown).toMatchObject({
    cost: { text: { input: { price: 0 } } },
    providers_dev: { limits: { input_window: { tokens: null } }, safe: { input_window: { value: null }, max_output: { value: null } } },
  });
  expect(EntrySummarySchema.parse(summaries.get("limits/unknown"))).toMatchObject({ context: null, input: null, max_output: null, input_window: { tokens: null } });
  expect(models["input-only"]!.limit).toEqual({ input: 4500 });
  expect(summaries.get("limits/input-only")).toMatchObject({ context: null, input: 4500, max_output: null, input_window: { tokens: 4500, scope: "input" } });
  const readings = One(ProviderReadings).parse(JSON.parse(readFileSync(join(dataDir, "published", "v3", "readings", "limits.json"), "utf8"))).data;
  expect(readings.readings.map((row) => [row.model, row.limits?.input_window?.value ?? null, row.limits?.max_output?.value ?? null]).sort()).toEqual([
    ["input-only", 4500, null], ["unknown", null, null],
  ]);
});
