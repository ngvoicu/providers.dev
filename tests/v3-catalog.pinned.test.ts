// What the published v3 readings of named models are today: their rates by request, controls, limits and dates.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import type { Listing } from "../src/core/listings.ts";
import { ext, IntroductoryPrices } from "../src/core/schema.ts";
import type { ReadingJSON } from "../src/core/v3/contract.ts";
import { entryBuilder, evidenceOf, offerOf, piInput, registration } from "../src/core/v3/entries.ts";
import { projectPrice } from "../src/core/v3/projection.ts";
import { select } from "../src/core/v3/rules.ts";
import { expandCache } from "../src/core/v3/select.ts";
import { ROOT } from "./helpers.ts";
import { catalog, defaultFacts, get, index, meta, quote, read, withheldAll } from "./v3-published.ts";

const astra = "openai/gpt-6.2-astra";

it("records the synced catalogs and the reviewed fold for Gemini Flash", () => {
  const summary = index.entries.find(({ provider, model }) => provider === "google" && model === "gemini-3.8-flash")!;
  const changed = (source: string) => read<{ entries: Record<string, { changed: string }> }>(`../${source}/changed.json`).entries["google/gemini-3.8-flash"]!.changed;
  expect({ changed: summary.changed, verified: summary.verified }).toEqual({
    changed: { "models.dev": changed("upstream"), "providers.dev": "2026-12-20", "pi.dev": changed("pi") },
    verified: "2026-12-20",
  });
});

describe("v3 selected pricing, controls and limits", () => {
  it.each([
    [{ api: "responses", input_tokens: 272000, cache_hint: "30m" }, [8, 40, 0.4, 10]],
    [{ api: "responses", input_tokens: 272001, cache_hint: "12h" }, [16, 60, 0.8, 40]],
    [{ api: "responses", service_tier: "priority", input_tokens: 272001, cache_hint: "12h" }, [32, 120, 1.6, 80]],
    [{ api: "responses", batch: true, cache_hint: "30m" }, [4, 20, 0.2, 5]],
    [{ api: "responses", service_tier: "flex" }, [null, null, null, null]],
    [{ api: "responses", service_tier: "fast" }, [null, null, null, null]],
    [{ api: "chat-completions", cache_hint: "12h" }, [8, 40, 0.4, null]],
    [{ api: "responses", region: "regional", cache_hint: "30m" }, [8.8, 44, 0.44, 11]],
  ])("prices Astra at the scoped intersection %j", (facts, expected) => {
    expect(quote(get(astra), facts).rates).toEqual(expected);
  });

  it("rebuilds the same Astra source across the UltraFast UTC change", () => {
    const model = catalog.openai!.models["gpt-6.2-astra"]!;
    const before = "2027-02-28T23:59:59Z";
    const boundary = "2027-03-01T00:00:00Z";
    const noon = "2027-03-01T12:00:00Z";
    const build = (generated_at: string) => entryBuilder(catalog, { ...meta, generated_at })({ provider: "openai", model, listing: null });
    const quick = { api: "responses", service_tier: "ultrafast", cache_hint: "30m" };
    const first = build(before);
    expect(select(first.data.pricing.rates.text, { ...defaultFacts, at: before, ...quick })).toMatchObject({ input: 24, output: 120, cache_read: 1.2 });
    expect(select(first.data.pricing.rates.text, { ...defaultFacts, at: boundary, ...quick })).toMatchObject({ input: 48, output: 240, cache_read: 2.4 });
    for (const date of [boundary, noon]) {
      const current = build(date);
      expect(select(current.data.pricing.rates.text, { ...defaultFacts, at: date, ...quick })).toMatchObject({ input: 48, output: 240, cache_read: 2.4 });
      expect(JSON.stringify(evidenceOf(ext(model), current.raw, date))).not.toContain("2027-03-01");
    }
  });

  it("preserves a shared scalar cache read when Gemini's batch fact is missing", () => {
    const model = get("google/gemini-3.1-pro-preview");
    expect(quote(model, { input_tokens: 200000, batch: null }).rates).toEqual([null, null, 0.2, null]);
    expect(quote(model, { input_tokens: 200001, service_tier: "flex" }).rates).toEqual([2, 9, 0.4, null]);
    expect(quote(model, { input_tokens: 200001, batch: true }).rates).toEqual([2, 9, 0.4, null]);
    expect((model.price?.text ?? []).filter(({ when }) => when.service_tier === "standard").map(({ when }) => when.batch))
      .toEqual([true, undefined, true, undefined]);
  });

  it("restricts the Codex tier to its advertised options while retaining its full equivalent", () => {
    const codex = get("openai-codex/gpt-6-astra");
    const api = get("openai/gpt-6-astra");
    expect(codex.effort_updates?.responses).toBe(true);
    expect(codex.price?.reference).toMatchObject({ status: "known", ref: "openai/gpt-6-astra" });
    expect(quote(codex, { api: "responses" })).toEqual({ billing: "included", rates: [10, 50, 1, 12.5], retention: null, rely: 1200 });
    expect(codex.cache?.profiles?.implicit?.through).toBeUndefined();
    expect(quote(codex, { api: "responses", service_tier: "flex", input_tokens: 272001 }).rates).toEqual([null, null, null, null]);
    expect(quote(api, { api: "responses", service_tier: "flex", input_tokens: 272001, cache_hint: "30m" }).rates).toEqual([10, 37.5, 1, 12.5]);
  });

  it("keeps all 36 Vercel API × top-level cache option × TTL outcomes", () => {
    const model = get("vercel/anthropic/claude-fable-5.2");
    const totals = { hour: 0, short: 0, unknown: 0 };
    for (const api of ["responses", "messages", "chat-completions", null]) {
      for (const request_option of ["caching:auto", "caching:other", null]) {
        for (const cache_hint of ["1h", "none", null]) {
          const outcome = quote(model, { api, request_option, cache_hint });
          const necessary = [api, request_option, cache_hint];
          const target = ["responses", "caching:auto", "1h"];
          const excludesHour = necessary.some((fact, i) => fact !== null && fact !== target[i]);
          const allKnown = necessary.every((fact) => fact !== null);
          const expected = excludesHour ? [300, 10] : allKnown ? [3600, 16] : [null, null];
          expect([outcome.retention, outcome.rates[3]], JSON.stringify(necessary)).toEqual(expected);
          totals[excludesHour ? "short" : allKnown ? "hour" : "unknown"]++;
        }
      }
    }
    expect(totals).toEqual({ hour: 1, short: 28, unknown: 7 });
    expect(expandCache(model.cache).retention_options[0]?.settings.map(({ path, value }) => [path, value])).toEqual([["/caching", "auto"], ["/cache_ttl", "1h"]]);
  });

  it.each([
    ["anthropic/claude-fable-5-2", { api: "messages", input_tokens: 200000, cache_hint: "5m" }, [8, 40, 0.2, 10]],
    ["anthropic/claude-fable-5-2", { api: "messages", input_tokens: 200001, cache_hint: "1h" }, [8, 40, 0.2, 16]],
    ["anthropic/claude-fable-5-2", { api: "messages", service_tier: "fast", cache_hint: "1h" }, [16, 80, 0.4, 32]],
    ["digitalocean/anthropic-claude-opus-5.5", { input_tokens: 200000, cache_hint: "5m" }, [4, 20, 0.2, 5]],
    ["digitalocean/anthropic-claude-opus-5.5", { input_tokens: 200001, cache_hint: "5m" }, [8, 30, 0.4, 10]],
    ["google-vertex/claude-fable-5-2@default", { region: "regional", cache_hint: "1h" }, [8.8, 44, 0.22, 17.6]],
    ["google-vertex/claude-fable-5-2@default", { region: null, cache_hint: "1h" }, [null, null, null, null]],
    ["alibaba-cn/glm-5.1", { input_tokens: 32000, request_option: "cache:implicit" }, [0.825, 3.301, 0.165, null]],
    ["alibaba-cn/glm-5.1", { input_tokens: 32000, request_option: "cache:explicit" }, [0.825, 3.301, 0.0825, 1.03125]],
    ["alibaba-cn/glm-5.1", { input_tokens: 32001, request_option: "cache:explicit" }, [1.1, 3.851, 0.11, 1.375]],
    ["amazon-bedrock/global.openai.gpt-6.1-sol", {}, [2, 10, 0.1, 2.5]],
    ["amazon-bedrock/us.openai.gpt-6.1-sol", {}, [2.2, 11, 0.11, 2.75]],
  ])("prices %s at %j", (ref, facts, expected) => {
    expect(quote(get(ref), facts).rates).toEqual(expected);
  });

  it("keeps known off-peak DeepSeek prices and withholds hours that require calendar evidence", () => {
    const generated_at = "2026-12-05T00:00:00Z";
    const source = catalog.deepseek!.models["deepseek-v4-pro"]!;
    const { data: model } = entryBuilder(catalog, { ...meta, generated_at })({ provider: "deepseek", model: source, listing: null });
    const reading: ReadingJSON = { model: model.model, name: model.name, access: model.access!, price: projectPrice(model) };
    for (const [instant, expected] of [
      ["2026-12-06T02:00:00Z", [0.66, 1.98, 0.022, null]],
      ["2026-12-07T00:59:00Z", [0.66, 1.98, 0.022, null]],
      ["2026-12-07T01:00:00Z", [null, null, null, null]],
      ["2026-12-07T04:00:00Z", [0.66, 1.98, 0.022, null]],
      ["2026-12-07T06:00:00Z", [null, null, null, null]],
      ["2026-12-07T10:00:00Z", [0.66, 1.98, 0.022, null]],
    ] as const) {
      expect(quote(reading, { at: instant }, generated_at).rates).toEqual(expected);
    }
  });

  it("keeps Muse's two retention options, Kimi's request-level controls, Gemini modality limits, and Healthcare promotional flag + conditions", () => {
    const muse = get("meta/muse-ember-1.0");
    for (const cache_hint of ["in_memory", "24h"]) {
      expect(quote(muse, { api: "responses", cache_hint, input_tokens: 200000 }).rates[2]).toBe(0.004);
      expect(quote(muse, { api: "responses", cache_hint, input_tokens: 200001 }).rates[2]).toBe(0.012);
    }
    const kimi = get("moonshotai/kimi-k3.1-pro");
    for (const api of ["messages", "responses", "chat-completions"]) {
      const hour = expandCache(kimi.cache).retention_options.find((option) => option.when?.api === api && option.profile === "1h");
      expect(hour?.settings.map(({ scope, path }) => [scope, path])).toEqual(api === "messages"
        ? [["request", "/cache_control/type"], ["request", "/cache_control/ttl"]]
        : [["request", "/prompt_cache_options/mode"], ["request", "/prompt_cache_options/ttl"]]);
      const quoteHour = quote(kimi, { api, cache_hint: "1h" });
      expect([quoteHour.retention, quoteHour.rates[3]]).toEqual([3600, 4]);
    }
    const tts = get("google/gemini-3.1-flash-tts-preview");
    expect(tts.limits).toMatchObject({ input_window: { value: 8192 }, max_output: { value: 16384 } });
    expect(tts.modalities?.output).toEqual(["audio"]);
    const video = get("google-vertex/gemini-omni-1.2-flash");
    expect(video.limits).toMatchObject({ input_window: { value: 131072 }, max_output: { value: 260640 } });
    expect(video.modalities?.output).toEqual(["video"]);
    const medical = get("openai/gpt-6-astra-healthcare");
    expect(quote(medical, { api: "responses", cache_hint: "12h" }).rates[3]).toBeNull();
    expect(medical.price?.promotional).toBe(true);
    expect((medical.price?.conditions ?? []).join(" ")).toContain("at least through December 31");
  });
});

describe("v3 claims and catalog coverage", () => {
  it("withholds the text input of an entry priced by the image, with the condition it cannot state", () => {
    const ref = "decisionmodels/s1-vision";
    expect(quote(get(ref)).rates).toEqual([null, 0, null, null]);
    expect(withheldAll[ref]).toEqual([{ meter: "text.input", when: {}, reason: "unsupported_condition", fields: ["input_images"] }]);
  });

  it("keeps primary conflicts separate from comparably scoped Pi drift", () => {
    const summary = index.entries.find((row) => row.provider === "openai" && row.model === "gpt-6.2-astra")!;
    expect(summary.source_conflicts).toEqual([]);
    expect(summary.client_drift).toEqual(["input_window"]);
    expect(summary).toMatchObject({
      price: { input: 8, output: 40, basis: "per_use", conditional: true },
      evaluation_count: 6,
      recommended_api: "responses",
    });
    const openAI = get(astra);
    expect(openAI.limits).toMatchObject({ input_window: { value: 921299 }, max_output: { value: 128000 } });
    expect(openAI.apis).toEqual(["responses", "chat-completions"]);
    expect(openAI.effort_updates).toEqual({ responses: true });
    expect(openAI.effort_levels).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(index.entries.some(({ source_conflicts, client_drift }) => source_conflicts.some((quantity) => client_drift.includes(quantity)))).toBe(true);
  });

  it("prices a plan's own model with no API model to refer to", () => {
    const devin = get("devin/swe-2-1-lightning");
    expect(quote(devin).rates).toEqual([5, 25, 0.5, null]);
    expect(devin.price?.reference).toEqual({ status: "unknown", reason: "no_api_model" });
  });

  it("separates Claude billing from the explicit and client-default lifetime choices", () => {
    const model = get("claude-subscription/claude-fable-5-2");
    for (const [mode, billing, write, rely] of [
      ["included", "included", 16, 3600], ["usage_credits", "per_use", 10, 300], [null, null, null, null],
    ] as const) {
      expect(quote(model, { api: "messages", cache_hint: "claude:plan-default", billing_mode: mode })).toMatchObject({
        billing, rates: [8, 40, 0.2, write], rely,
      });
    }
    expect(quote(model, { api: "messages", cache_hint: "claude:subagent-default", billing_mode: null }).rates).toEqual([8, 40, 0.2, 10]);
    expect(model.cache?.profiles?.["1h"]?.through).toBeUndefined();
    expect(model.cache?.profiles?.["1h"]?.rely_on_s).toBe(3600);
    expect(model.cache?.profiles?.["1h"]?.hit_rate_inside).toBe(1);
    expect((model.price?.conditions ?? []).join(" ")).toContain("usage credits");
  });

  it("falls back to listing effort and modalities for models without an API map", () => {
    const devinFable = get("devin/claude-fable-5-2");
    expect(devinFable.effort_levels).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(piInput(devinFable.modalities?.input ?? null)).toEqual(["text", "image"]);
    expect(quote(devinFable).rates).toEqual([8, 40, 0.2, 10]);
    const listings = new Set(read<Listing[]>("site/data/listings.json").map(({ provider }) => provider));
    expect(listings.has("devin")).toBe(true);
    const devinListing = read<Listing>("site/data/listings/devin.json");
    const offers = devinListing.models?.map((row, position) => offerOf(row, position, devinListing)) ?? [];
    const built = entryBuilder(catalog, meta)({ provider: "devin", model: catalog.devin!.models["claude-fable-5-2"]!, listing: null }).data;
    expect(registration(built, offers, null).effort_levels).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });

  it("removes false price conflicts from all folded Gemini entries in the published v3 snapshot", () => {
    const introYaml = IntroductoryPrices.parse(parseYaml(readFileSync(join(ROOT, "data/authored/introductory-prices.yaml"), "utf8")));
    const foldedRefs = new Set(introYaml.folds.map((f) => f.entry));
    const priceConflicts = index.entries.filter((e) => e.source_conflicts.includes("price")).map((e) => `${e.provider}/${e.model}`);
    expect(priceConflicts.filter((ref) => foldedRefs.has(ref))).toEqual([]);
    expect(priceConflicts).not.toContain("azure/claude-sonnet-5-5");
    expect(priceConflicts).toContain("alibaba/qwen4-max");
    expect(priceConflicts).toContain("openrouter/google/gemini-3.8-flash");
  });
});
