import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { handleApi } from "../src/core/api.ts";
import { EntryDetailSchema, one } from "../src/core/contract.ts";
import type { Summary } from "../src/core/entries.ts";
import { isObject } from "../src/core/merge.ts";
import { priceParts, pricingOf } from "../src/core/policies.ts";
import { splitRef } from "../src/core/resolve.ts";
import { RetiredObservations, type Catalog, type Issue, type ModelExtension, type PublishedModel } from "../src/core/schema.ts";
import { One, ProviderReadings } from "../src/core/v3/contract.ts";
import { depsFrom, fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";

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

function api(dir: string) {
  const deps = depsFrom(dir);
  return async <T>(path: string): Promise<T> => {
    const response = await handleApi(new Request(`https://providers.dev${path}`), deps);
    expect(response.status, path).toBe(200);
    return response.json() as Promise<T>;
  };
}

describe("the published catalog's data hygiene", () => {
  const publishedDir = join(ROOT, "data", "published");
  const get = api(publishedDir);
  const readCatalog = (): Catalog => JSON.parse(readFileSync(join(publishedDir, "site", "api.json"), "utf8")) as Catalog;

  it("publishes only positive numeric limits and providers with at least one entry", async () => {
    const catalog = readCatalog();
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

    const indexed: string[] = [];
    for (let offset: number | null = 0; offset !== null;) {
      const page: { data: { id: string; entry_count: number }[]; next_offset: number | null } = await get(`/api/v1/providers?limit=200&offset=${offset}`);
      for (const provider of page.data) {
        expect(provider.entry_count, provider.id).toBeGreaterThan(0);
        expect(provider.entry_count, provider.id).toBe(Object.keys(catalog[provider.id]!.models).length);
        indexed.push(provider.id);
      }
      offset = page.next_offset;
    }
    expect(indexed.sort()).toEqual(Object.keys(catalog).sort());
  });

  it("publishes the API twin's entire cost for every subscription reference without a zero placeholder", async () => {
    const catalog = readCatalog();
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
    const catalog = readCatalog();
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
    const { data: meta } = await get<{ data: { issues: Issue[] } }>("/api/v1/meta");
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
  const get = api(join(dataDir, "published"));
  const unknown = one(EntryDetailSchema).parse(await get("/api/v1/entries/limits/unknown"));
  expect(unknown.data.entry.limit).toEqual({});
  expect(unknown.data.entry).toMatchObject({
    cost: { text: { input: { price: 0 } } },
    providers_dev: { limits: { input_window: { tokens: null } }, safe: { input_window: { value: null }, max_output: { value: null } } },
  });
  expect(unknown.data.summary).toMatchObject({ context: null, input: null, max_output: null, input_window: { tokens: null } });
  const inputOnly = await get<{ data: { entry: PublishedModel; summary: Summary } }>("/api/v1/entries/limits/input-only");
  expect(inputOnly.data.entry.limit).toEqual({ input: 4500 });
  expect(inputOnly.data.summary).toMatchObject({ context: null, input: 4500, max_output: null, input_window: { tokens: 4500, scope: "input" } });
  const readings = One(ProviderReadings).parse(JSON.parse(readFileSync(join(dataDir, "published", "v3", "readings", "limits.json"), "utf8"))).data;
  expect(readings.readings.map((row) => [row.model, row.limits?.input_window?.value ?? null, row.limits?.max_output?.value ?? null]).sort()).toEqual([
    ["input-only", 4500, null], ["unknown", null, null],
  ]);
});
