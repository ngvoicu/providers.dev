import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { handleApi } from "../src/core/api.ts";
import { EntryDetailSchema, one } from "../src/core/contract.ts";
import type { Summary } from "../src/core/entries.ts";
import { isObject } from "../src/core/merge.ts";
import type { ProviderReadings } from "../src/core/readings.ts";
import type { Catalog, PublishedModel } from "../src/core/schema.ts";
import { depsFrom, fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";

const limitFields = ["context", "input", "output"] as const;
const nonPositive = (value: unknown): boolean => typeof value === "number" && value <= 0;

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
  flash: ["google/gemini-3.8-flash-tts", "google-vertex/gemini-3.8-flash-tts", "cloudflare-ai-gateway/google/gemini-3.8-flash-tts", "vercel/google/gemini-3.8-flash-tts"],
  // https://aistudio.google.com/docs/models/gemini-3.8-flash-lite-tts
  // https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/3-8-flash-lite-tts
  // https://developers.cloudflare.com/ai/models/google/gemini-3.8-flash-lite-tts/ (8,192, routes to Google AI Studio)
  // https://vercel.com/changelog/gemini-3-8-text-to-speech-models-now-available-on-ai-gateway (Google speech route)
  lite: ["google/gemini-3.8-flash-lite-tts", "google-vertex/gemini-3.8-flash-lite-tts", "cloudflare-ai-gateway/google/gemini-3.8-flash-lite-tts", "vercel/google/gemini-3.8-flash-lite-tts"],
};

// Checked on 2026-12-04. The limits are 131,072 input and 260,640 output for video-capable routes.
// https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/omni-1-2-flash
// https://ai-gateway.vercel.sh/v1/models (context_window and max_tokens for google/gemini-omni-1.2-flash)
// https://vercel.com/changelog/gemini-omni-1-2-flash-now-available-on-ai-gateway (video with native audio)
const omniRefs = new Set(["google-vertex/gemini-omni-1.2-flash", "vercel/google/gemini-omni-1.2-flash"]);

describe("the published catalog's data hygiene", () => {
  const get = api(join(ROOT, "data", "published"));

  it("publishes only positive numeric limits and providers with at least one entry", async () => {
    const { data: catalog } = await get<{ data: Catalog }>("/api/v1/catalog");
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

  it("allows output above context only for the documented modalities and exact limits", async () => {
    const { data: catalog } = await get<{ data: Catalog }>("/api/v1/catalog");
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

  it("publishes OpenRouter's prompt cap separately and withholds unverified Kenari token limits", async () => {
    const { data: openRouter } = await get<{ data: ProviderReadings }>("/api/v1/readings/openrouter");
    const { data: kenari } = await get<{ data: ProviderReadings }>("/api/v1/readings/kenari");
    for (const model of ["gemini-3.1-flash-tts-preview", "gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts"]) {
      expect(openRouter.readings.find((row) => row.model === `google/${model}`), model).toMatchObject({
        window: { value: 8192, from: "safe" }, max_output: { value: 16384, from: "safe" },
      });
    }
    expect(kenari.readings.find((row) => row.model === "gemini-3-8-flash-lite-tts")).toMatchObject({
      window: { value: null, unknown_reason: expect.stringContaining("2,500 characters") }, max_output: { value: null },
    });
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
  const report = publish({ dataDir, rootDir: ROOT });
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
  const { data: readings } = await get<{ data: ProviderReadings }>("/api/v1/readings/limits");
  expect(readings.readings.map((row) => [row.model, row.window.value, row.max_output.value]).sort()).toEqual([
    ["input-only", 4500, null], ["unknown", null, null],
  ]);
});
