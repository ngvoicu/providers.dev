import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { handleApi } from "../src/core/api.ts";
import { EntryDetailSchema, one } from "../src/core/contract.ts";
import type { Index, Summary } from "../src/core/entries.ts";
import { isObject } from "../src/core/merge.ts";
import { priceParts, pricingOf } from "../src/core/policies.ts";
import { splitRef } from "../src/core/resolve.ts";
import { RetiredObservations, type Catalog, type Issue, type ModelExtension, type PublishedModel, type ProviderExtension } from "../src/core/schema.ts";
import { One, ProviderReadings } from "../src/core/v3/contract.ts";
import { evaluateReading, type ReadingJSON } from "../src/core/v3/readings.ts";
import { depsFrom, fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";

const limitFields = ["context", "input", "output"] as const;
const nonPositive = (value: unknown): boolean => typeof value === "number" && value <= 0;

/** Stale-rule issues that fail data hygiene. Scheduled/sync Publish sets ALLOW_REDUNDANT_OVERRIDE=1 so an upstream catch-up notice never blocks live deploys. */
function staleMetaIssues(issues: readonly Issue[], env: NodeJS.ProcessEnv = process.env): Issue[] {
  const stale = new Set([
    "introductory-price-unmatched",
    "unknown-reason-unused",
    ...(env.ALLOW_REDUNDANT_OVERRIDE === "1" ? [] : ["redundant-override"]),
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

// Checked on 2026-12-04. Google documents 8,192 text input tokens and 16,384 audio output tokens.
const ttsBySource = {
  // https://aistudio.google.com/docs/models/gemini-3.1-flash-tts-preview
  // https://docs.cloud.google.com/text-to-speech/docs/gemini-tts (same limits for the Google Cloud route)
  // https://developers.cloudflare.com/ai/models/google/gemini-3.1-flash-tts/ (routes to Google Vertex AI)
  preview: ["google/gemini-3.1-flash-tts-preview", "cloudflare-ai-gateway/google/gemini-3.1-flash-tts"],
  // https://aistudio.google.com/docs/models/gemini-3.8-flash-tts
  // https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/3-8-flash-tts
  // https://developers.cloudflare.com/ai/models/google/gemini-3.8-flash-tts/ (8,192, routes to Google AI Studio)
  // https://vercel.com/changelog/gemini-3-8-text-to-speech-models-now-available-on-ai-gateway (Google speech route)
  // https://opencode.ai/zen/v1/models (checked 2026-12-13: context 8,192, output 16,384, canonical_id google/…)
  flash: ["google/gemini-3.8-flash-tts", "google-vertex/gemini-3.8-flash-tts", "cloudflare-ai-gateway/google/gemini-3.8-flash-tts", "vercel/google/gemini-3.8-flash-tts", "opencode/gemini-3.8-flash-tts"],
  // https://aistudio.google.com/docs/models/gemini-3.8-flash-lite-tts
  // https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/3-8-flash-lite-tts
  // https://developers.cloudflare.com/ai/models/google/gemini-3.8-flash-lite-tts/ (8,192, routes to Google AI Studio)
  // https://vercel.com/changelog/gemini-3-8-text-to-speech-models-now-available-on-ai-gateway (Google speech route)
  // https://opencode.ai/zen/v1/models (checked 2026-12-13: context 8,192, output 16,384, canonical_id google/…)
  lite: ["google/gemini-3.8-flash-lite-tts", "google-vertex/gemini-3.8-flash-lite-tts", "cloudflare-ai-gateway/google/gemini-3.8-flash-lite-tts", "vercel/google/gemini-3.8-flash-lite-tts", "opencode/gemini-3.8-flash-lite-tts"],
};

// Checked on 2026-12-04. The limits are 131,072 input and 260,640 output for video-capable routes.
// https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/omni-1-2-flash
// https://ai-gateway.vercel.sh/v1/models (context_window and max_tokens for google/gemini-omni-1.2-flash)
// https://vercel.com/changelog/gemini-omni-1-2-flash-now-available-on-ai-gateway (video with native audio)
const omniRefs = new Set(["google-vertex/gemini-omni-1.2-flash", "vercel/google/gemini-omni-1.2-flash"]);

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
      if (id === "muse-wonder-1-0") {
        expect(extension.pricing, id).toMatchObject({ billing: "reference", reference_ref: "meta/muse-wonder-1.0" });
        continue;
      }
      expect(extension.pricing, id).toMatchObject({ billing: "per_use", reference_ref: null });
      expect(extension.api_twin, id).toBeNull();
      expect(extension.counted_price, id).toBeNull();
      const parts = priceParts(extension.pricing);
      expect(parts, id).not.toBeNull();
      expect(priceParts(pricingOf(model, "api", null, [])), id).toEqual(parts);
      const { input, output, cache_read, cache_write, tiers } = parts!;
      expect(extension.safe.price, id).toMatchObject({ source: "providers.dev", sources: [
        { source: "providers.dev", input, output, cache_read, cache_write, tiers, evidence_url: "https://docs.devin.ai/desktop/models" },
      ] });
    }
  });

  it("classifies the ten reviewed plan providers and all of their entries as subscriptions", async () => {
    const catalog = readCatalog();
    for (const id of [
      "alibaba-token-plan", "alibaba-token-plan-cn", "scnet-token-plan", "stepfun-ai-step-plan", "stepfun-step-plan",
      "tencent-token-plan", "tencent-token-plan-intl", "xiaomi-token-plan-ams", "xiaomi-token-plan-cn", "xiaomi-token-plan-sgp",
    ]) {
      const provider = catalog[id]!;
      const access = provider.providers_dev as unknown as ProviderExtension;
      expect(access, id).toMatchObject({ access: "subscription", access_reviewed: true, access_source: expect.stringMatching(/^https:/) });
      for (const model of Object.values(provider.models)) {
        expect((model.providers_dev as unknown as ModelExtension).access, `${id}/${model.id}`).toBe("subscription");
      }
    }
  });

  it("has no stale introductory rules, redundant overrides, unused unknown reasons, or acknowledged retired orphans in meta", async () => {
    const { data: meta } = await get<{ data: { issues: Issue[] } }>("/api/v1/meta");
    expect(staleMetaIssues(meta.issues)).toEqual([]);
    const retired = RetiredObservations.parse(parseYaml(readFileSync(join(ROOT, "data", "authored", "retired-observations.yaml"), "utf8")));
    const retiredTargets = new Set(retired.entries.map((item) => item.entry));
    expect(meta.issues.filter(({ code, target }) => code === "orphan-observation" && retiredTargets.has(target))).toEqual([]);
  });

  it("allows redundant-override only when ALLOW_REDUNDANT_OVERRIDE=1 while keeping other stale-rule codes strict", () => {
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
    expect(staleMetaIssues(sample, { ALLOW_REDUNDANT_OVERRIDE: "" }).map(({ code }) => code)).toEqual([
      "redundant-override",
      "introductory-price-unmatched",
      "unknown-reason-unused",
    ]);
    expect(staleMetaIssues(sample, { ALLOW_REDUNDANT_OVERRIDE: "1" }).map(({ code }) => code)).toEqual([
      "introductory-price-unmatched",
      "unknown-reason-unused",
    ]);
  });

  it("publishes Fable 5.2's five-minute write rate without an unconditional one-hour reading on Vercel", () => {
    const { meta, data: vercel } = JSON.parse(readFileSync(join(ROOT, "data", "published", "v3", "readings", "vercel.json"), "utf8")) as {
      meta: { generated_at: string };
      data: { readings: ReadingJSON[] };
    };
    const row = vercel.readings.find((reading) => reading.model === "anthropic/claude-fable-5.2")!;
    expect(row.cache?.regimes?.filter((regime) => regime.value === "1h")).toEqual([
      { when: { api: "responses", cache_hint: "1h", request_option: "caching:auto" }, value: "1h" },
    ]);
    for (const api of ["responses", "chat-completions", "messages"]) {
      const request = { api, at: meta.generated_at, batch: false, input_tokens: 2048, service_tier: null };
      const withHour = evaluateReading(row, { ...request, cache_hint: "1h", request_option: api === "responses" ? "caching:other" : null }, meta.generated_at);
      expect(withHour, `${api} 1h`).toMatchObject({
        retention_s: 300,
        price: [expect.anything(), expect.anything(), expect.anything(), 10],
        registration: { effort_default: "high" },
      });
      if (api === "responses") {
        expect(evaluateReading(row, { ...request, cache_hint: "1h", request_option: null }, meta.generated_at), "responses 1h unknown option").toMatchObject({
          retention_s: null,
          price: [expect.anything(), expect.anything(), expect.anything(), null],
          registration: { effort_default: "high" },
        });
      }
      expect(evaluateReading(row, { ...request, cache_hint: "none" }, meta.generated_at), `${api} default`).toMatchObject({
        retention_s: 300,
        price: [expect.anything(), expect.anything(), expect.anything(), 10],
        registration: { effort_default: "high" },
      });
    }
  });

  it("allows output above context only for the documented modalities and exact limits", async () => {
    const catalog = readCatalog();
    const tts = new Set(Object.values(ttsBySource).flat());
    const unexpected: string[] = [];
    for (const [providerId, provider] of Object.entries(catalog)) {
      for (const [id, model] of Object.entries(provider.models)) {
        const limit = isObject(model.limit) ? model.limit : {};
        const { context, output } = limit;
        if (typeof context !== "number" || context <= 0 || typeof output !== "number" || output <= context) continue;
        const ref = `${providerId}/${id}`;
        const modalities = isObject(model.modalities) ? model.modalities : {};
        const outputs = Array.isArray(modalities.output) ? modalities.output : [];
        if (tts.has(ref)) {
          expect([context, output, modalities.input], ref).toEqual([8192, 16384, ["text"]]);
          expect(outputs.some((kind) => typeof kind === "string" && kind.startsWith("audio/")), ref).toBe(true);
        } else if (omniRefs.has(ref)) {
          expect([context, output], ref).toEqual([131072, 260640]);
          expect(outputs.some((kind) => typeof kind === "string" && (kind === "video" || kind.startsWith("video/"))), ref).toBe(true);
        } else unexpected.push(ref);
      }
    }
    expect(unexpected).toEqual([]);
  });

  it("publishes OpenRouter's prompt cap separately and withholds unverified Kenari token limits", () => {
    const openRouter = One(ProviderReadings).parse(JSON.parse(readFileSync(join(publishedDir, "v3", "readings", "openrouter.json"), "utf8"))).data;
    const kenari = One(ProviderReadings).parse(JSON.parse(readFileSync(join(publishedDir, "v3", "readings", "kenari.json"), "utf8"))).data;
    for (const model of ["gemini-3.1-flash-tts-preview", "gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts"]) {
      const limits = openRouter.readings.find((row) => row.model === `google/${model}`)?.limits;
      expect(limits, model).toMatchObject({
        input_window: { value: 8192, source: "providers.dev" },
        max_output: { value: 16384, source: "models.dev" },
      });
      expect(limits?.input_window?.source, model).not.toBe("listing");
      expect(limits?.max_output?.source, model).not.toBe("listing");
    }
    expect(kenari.readings.find((row) => row.model === "gemini-3-8-flash-lite-tts")?.limits).toMatchObject({
      input_window: { value: null, source: "providers.dev" }, max_output: { value: null, source: "providers.dev" },
    });
    const index = JSON.parse(readFileSync(join(publishedDir, "site", "data", "index.json"), "utf8")) as Index;
    expect(index.entries.find((entry) => entry.ref === "kenari/gemini-3-8-flash-lite-tts")?.safe.input_window.unknown_reason?.text).toContain("2,500 characters");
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
