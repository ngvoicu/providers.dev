// What the published catalog says of named providers and models today: Devin's own prices, the reviewed plan providers,
// Vercel's Fable, the few entries whose limits are not of the usual shape, the entries ours inherit from, and the
// descriptions we answer for: of the entries we add, and those an override sets.
import { expect, it } from "vitest";
import { readBuildMeta } from "../scripts/lib/publication.ts";
import { isObject } from "../src/core/merge.ts";
import type { ModelExtension, ProviderExtension } from "../src/core/schema.ts";
import { evaluateReading } from "../src/core/v3/readings.ts";
import { wrongDescriptions } from "./description-claims.ts";
import { summaries } from "./published-rows.ts";
import { catalog, get, meta, published } from "./v3-published.ts";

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

// Checked on 2027-01-01. Google documents 16,384 audio input tokens and 32,768 audio/text output tokens.
// https://aistudio.google.com/docs/models/gemini-4-live-translate
// https://docs.cloud.google.com/gemini/platform/models/gemini/4-live-translate (Last updated 2026-12-25 UTC)
const liveTranslateRefs = new Set(["google/gemini-4-live-translate", "google-vertex/gemini-4-live-translate"]);

it("prices every Devin entry from Devin's models page, except Muse Wonder, which refers to Meta's API", () => {
  for (const [id, model] of Object.entries(catalog.devin!.models)) {
    const { pricing, safe } = model.providers_dev as unknown as ModelExtension;
    if (id === "muse-wonder-1-0") expect(pricing, id).toMatchObject({ billing: "reference", reference_ref: "meta/muse-wonder-1.0" });
    else {
      expect(pricing.billing, id).toBe("per_use");
      expect(safe.price.sources.map(({ evidence_url }) => evidence_url), id).toEqual(["https://docs.devin.ai/desktop/models"]);
    }
  }
});

it("classifies the ten reviewed plan providers and all of their entries as subscriptions", () => {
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

it("publishes Fable 5.2's five-minute write rate without an unconditional one-hour reading on Vercel", () => {
  const row = get("vercel/anthropic/claude-fable-5.2");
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

it("allows output above context only for the documented modalities and exact limits", () => {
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
      } else if (liveTranslateRefs.has(ref)) {
        expect([context, output, modalities.input], ref).toEqual([16384, 32768, ["audio/pcm"]]);
        expect(outputs.some((kind) => typeof kind === "string" && kind.startsWith("audio/")), ref).toBe(true);
      } else unexpected.push(ref);
    }
  }
  expect(unexpected).toEqual([]);
});

it("publishes OpenRouter's prompt cap separately and withholds unverified Kenari token limits", () => {
  for (const model of ["gemini-3.1-flash-tts-preview", "gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts"]) {
    const limits = get(`openrouter/google/${model}`).limits;
    expect(limits, model).toMatchObject({
      input_window: { value: 8192, source: "providers.dev" },
      max_output: { value: 16384, source: "models.dev" },
    });
    expect(limits?.input_window?.source, model).not.toBe("listing");
    expect(limits?.max_output?.source, model).not.toBe("listing");
  }
  expect(get("kenari/gemini-3-8-flash-lite-tts").limits).toMatchObject({
    input_window: { value: null, source: "providers.dev" }, max_output: { value: null, source: "providers.dev" },
  });
  expect(summaries.get("kenari/gemini-3-8-flash-lite-tts")?.safe.input_window.unknown_reason?.text).toContain("2,500 characters");
});

// Pinned: models.dev removes an entry when its provider retires the model, and ours that names it in `inherits` then
// loses its name, family, dates and canonical model. Name another entry of the model, or write its `fields` out
// (data/authored/providers/devin.yaml, kimi-k2-6).
it("finds every entry that one of ours inherits from", () => {
  const missing = readBuildMeta(published).issues.filter(({ code }) => code === "inherit-target-missing");
  expect(missing.map(({ target, message }) => `${target}: ${message}`)).toEqual([]);
});

// Pinned, not an invariant: an import can bring another text of the lab's, and another window, input or level to hold
// it against, and a sentence must not hold back every price. A wrong text needs one of its own: `description` in the
// `fields` of the model we add (data/authored/providers/), or in an override. The price stays the lab's reference.
it("describes no entry of ours in words its own window, input or thinking levels contradict", () => {
  expect(wrongDescriptions()).toEqual([]);
});
