import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { bundleData } from "../scripts/lib/bundle-files.ts";
import { brief } from "../src/core/api.ts";
import { SITE } from "../src/core/crawl.ts";
import type { Index } from "../src/core/entries.ts";
import type { Listing } from "../src/core/listings.ts";
import type { JsonObject } from "../src/core/merge.ts";
import { resolve } from "../src/core/resolve.ts";
import { ext, IntroductoryPrices, type Catalog, type Meta as PublishedMeta, type UpstreamCatalog } from "../src/core/schema.ts";
import { readingDirectory } from "../src/core/v2/api.ts";
import {
  Cache, Controls, Entry, EntrySummary, Evidence, Evaluations, Meta, One, Page, Pricing,
  ProviderDetail, ProviderHeader, ProviderReadings, Reading, Snapshot, When,
} from "../src/core/v2/contract.ts";
import { cacheOf } from "../src/core/v2/cache.ts";
import { entryBuilder, expandEntry, offerOf, parseExpand, piInput, registration } from "../src/core/v2/entries.ts";
import type { RawPrice } from "../src/core/v2/pricing.ts";
import { writePrice } from "../src/core/v2/pricing.ts";
import { v2Generation } from "../src/core/v2/routes.ts";
import { price, select, structuralKey } from "../src/core/v2/rules.ts";
import { flagsOf } from "../src/core/v2/safe.ts";
import { siteWorker } from "../worker/app.ts";
import { ROOT } from "./helpers.ts";

const published = join(ROOT, "data/published");
const read = <T>(path: string): T => JSON.parse(readFileSync(join(published, path), "utf8")) as T;
const index = z.strictObject({ meta: Snapshot, providers: z.array(ProviderHeader), entries: z.array(EntrySummary) }).parse(read("v2/index.json"));
const catalog = read<Catalog>("site/api.json");
const meta = index.meta;
const pin = "e055e6d6ed7313ee";
const astra = "openai/gpt-6.2-astra";
const entryFiles = new Map<string, Record<string, z.infer<typeof Entry>>>();
const evidenceFiles = new Map<string, Record<string, z.infer<typeof Evidence>>>();
const evaluationFiles = new Map<string, Record<string, z.infer<typeof Evaluations>>>();
function take<T>(files: Map<string, Record<string, T>>, part: string, provider: string): Record<string, T> {
  const folder = `v2/${part}/${provider}`;
  const found = files.get(provider) ?? Object.assign({}, ...readdirSync(join(published, folder)).map((file) => read<Record<string, T>>(`${folder}/${file}`)));
  files.set(provider, found);
  return found;
}
const entries = (provider: string) => take(entryFiles, "entries", provider);
const evidence = (provider: string) => take(evidenceFiles, "evidence", provider);
const evaluations = (provider: string) => take(evaluationFiles, "evaluations", provider);

function get(ref: string) {
  const slash = ref.indexOf("/");
  const provider = ref.slice(0, slash);
  return entries(provider)[ref.slice(slash + 1)]!;
}
const at = (latest: string) => Date.parse(latest) > Date.parse(meta.generated_at) ? latest : meta.generated_at;
const defaultFacts = {
  at: at("2026-12-05T12:00:00Z"), region: "global", service_tier: "standard",
  batch: false, input_tokens: 1000, cache_hint: "none",
};
type Facts = Readonly<Record<string, unknown>>;
type Built = z.infer<typeof Entry>;

function quote(entry: Built, observed: Facts = {}, generatedAt = meta.generated_at) {
  const facts = { ...defaultFacts, ...observed };
  const id = select(entry.cache.regimes, facts);
  const profile = id === null ? null : entry.cache.profiles[id] ?? null;
  const text = entry.pricing.rates.text;
  return {
    billing: select(entry.pricing.billing, facts),
    rates: [
      ...(["input", "output", "cache_read"] as const).map((meter) => price(text, facts, generatedAt, (card) => card?.[meter] ?? null)),
      price(text, facts, generatedAt, (card) => writePrice(card, id)),
    ],
    retention: profile?.retention_s ?? null, rely: profile?.rely_on_s ?? null,
  };
}

describe("v2 snapshot schemas", () => {
  it("validates all published core, summary, meta and expansion rows", () => {
    const direct = Meta.parse(read("v2/meta.json"));
    expect(direct).toMatchObject(meta);
    expect(direct.counts.entries).toBe(index.entries.length);
    expect(direct.counts.evaluated_entries).toBe(index.entries.filter(({ evaluation_count }) => evaluation_count > 0).length);
    expect(direct).not.toHaveProperty("api_version");
    expect(direct).not.toHaveProperty("upstream_schema");
    expect(direct).not.toHaveProperty("meta");
    const listingHeaders = read<Listing[]>("site/data/listings.json");
    expect(direct.directory.providers).toEqual([...new Set([...Object.keys(catalog), ...listingHeaders.map(({ provider }) => provider)])].sort());
    expect(direct.directory.pi_routes.some(({ api_key, login }) => api_key === null || login === null)).toBe(true);
    expect(direct.directory.pi_routes.some(({ api_key, login }) => api_key?.length === 0 || login?.length === 0)).toBe(true);
    const detailSchema = One(Entry);
    const entryBatch = z.record(z.string(), Entry);
    const evidenceBatch = z.record(z.string(), Evidence);
    const evaluationBatch = z.record(z.string(), Evaluations);
    for (const { id } of index.providers) {
      expect(entryBatch.safeParse(entries(id)).success, id).toBe(true);
      expect(evidenceBatch.safeParse(evidence(id)).success, id).toBe(true);
      expect(evaluationBatch.safeParse(evaluations(id)).success, id).toBe(true);
    }
    const example = index.entries.find(({ provider, model }) => `${provider}/${model}` === astra)!;
    expect(detailSchema.safeParse({ meta, data: get(astra) }).success).toBe(true);
    expect(detailSchema.safeParse({ meta, data: { ...get(astra), summary: example } }).success).toBe(false);
    expect(EntrySummary.safeParse({ ...example, limits: { ...example.limits, context: undefined } }).success).toBe(false);
    expect(EntrySummary.safeParse({ ...example, cache: {} }).success).toBe(false);
    expect(Pricing.safeParse({ ...get(astra).pricing, reference: { status: "unknown", ref: null } }).success).toBe(false);
    expect(Cache.safeParse({ ...get(astra).cache, regimes: [{ when: { extra: true }, value: "30m" }] }).success).toBe(false);
    expect(Controls.safeParse({ ...get(astra).controls, other: {} }).success).toBe(false);

    const data = index.entries.slice(0, 50);
    expect(Page(EntrySummary).safeParse({ meta, data, total: index.entries.length, limit: 50, offset: 0, next_offset: 50 }).success).toBe(true);
    expect(Page(EntrySummary).safeParse({ meta, data, total: index.entries.length, limit: 201, offset: 0, next_offset: 50 }).success).toBe(false);
    const provider = index.providers.find(({ id }) => id === "openai")!;
    expect(ProviderDetail.safeParse({ provider, entries: [example] }).success).toBe(true);
    const { description: _description, status: _status, origin: _origin, verified: _verified, changed: _changed, evaluation_count: _count, ...model } = get(astra);
    const comparison = { documented: 922000, status: "not_contradicted", pi: 272000, pi_standing: "differs" };
    const reading = { ...model, entry: true, offers: [], pi: [], comparison: { input_window: comparison, max_output: comparison } };
    expect(Reading.safeParse(reading).success).toBe(true);
    expect(ProviderReadings.safeParse({ provider: "openai", listing: null, readings: [reading] }).success).toBe(true);
    expect(ProviderReadings.safeParse({ provider: "openai", readings: [reading] }).success).toBe(false);
  });

  it("keeps source dates fixed, aligned with origin and verified, and aligned with Pi blocks", () => {
    const summaries = new Map(index.entries.map((entry) => [`${entry.provider}/${entry.model}`, entry]));
    for (const [provider, item] of Object.entries(catalog)) {
      for (const [model, raw] of Object.entries(item.models)) {
        const ref = `${provider}/${model}`;
        const summary = summaries.get(ref)!;
        const changed = summary.changed;
        expect(Object.keys(changed), ref).toEqual(["models.dev", "providers.dev", "pi.dev"]);
        expect((changed["models.dev"] !== null) === (summary.origin !== "added"), ref).toBe(true);
        expect(changed["providers.dev"], ref).toBe(summary.verified);
        expect((changed["providers.dev"] !== null) === (summary.origin !== "upstream"), ref).toBe(true);
        expect((changed["pi.dev"] !== null) === (ext(raw).pi !== null), ref).toBe(true);
      }
    }
  });

  it("publishes the independently changed dates of Gemini Flash", () => {
    const summary = index.entries.find(({ provider, model }) => provider === "google" && model === "gemini-3.8-flash")!;
    expect({ changed: summary.changed, verified: summary.verified }).toEqual({
      changed: { "models.dev": "2026-12-01", "providers.dev": "2026-11-30", "pi.dev": "2026-11-20" },
      verified: "2026-11-30",
    });
    expect(get("google/gemini-3.8-flash").changed).toEqual(summary.changed);
  });

  it("produces requested expansions only and canonicalizes the expansion set", () => {
    expect(parseExpand([])).toEqual([]);
    expect(parseExpand(["evaluations,evidence"])).toEqual(["evaluations", "evidence"]);
    expect(parseExpand(["evidence,evaluations"])).toEqual(["evaluations", "evidence"]);
    for (const bad of [[""], ["evaluations,"], [",evidence"], ["both"], ["evidence,evidence"], ["evidence", "evaluations"]]) {
      expect(parseExpand(bad)).toBeNull();
    }
    const model = catalog.openai!.models["gpt-6.2-astra"]!;
    const expanded = expandEntry(get(astra), ext(model), [], meta.generated_at, ["evaluations"]);
    expect(expanded).not.toHaveProperty("evidence");
    expect(expanded.evaluations).toEqual(evaluations("openai")[model.id]);
    expect(expandEntry(get(astra), ext(model), [], meta.generated_at, ["evidence"]).evidence).toEqual(evidence("openai")[model.id]);
  });

  it("retains Groundtruth's chosen and unchosen measured groups, including zero and all run kinds", () => {
    let count = 0;
    let zero = 0;
    const kinds = new Set<string | null>();
    for (const { id } of index.providers) {
      for (const row of Object.values(evaluations(id))) {
        const cache = new Map(row.cache.map((run) => [run.id, run]));
        for (const item of row.cache_selections) {
          expect(item.evaluation_ids.every((id) => cache.has(id))).toBe(true);
          item.evaluation_ids.forEach((id) => kinds.add(cache.get(id)!.client_kind));
          count++;
          if (item.lifetime_s === 0) zero++;
        }
      }
    }
    if (meta.dataset_version === pin) expect(count).toBe(209);
    expect(zero).toBeGreaterThan(0);
    expect(kinds).toEqual(new Set(["direct", "own_client", "proxy"]));
    const codex = evaluations("openai-codex")["gpt-6-astra"]!;
    expect(codex.cache_selections.some(({ chosen }) => chosen)).toBe(true);
    expect(codex.cache_selections.some(({ chosen }) => !chosen)).toBe(true);
  });
});

describe("v2 selected pricing, controls and limits", () => {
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
    const build = (generated_at: string) => entryBuilder(catalog, { ...meta, generated_at })({ provider: "openai", model, listing: null, listedAt: null });
    const quick = { api: "responses", service_tier: "ultrafast", cache_hint: "30m" };
    const first = build(before);
    expect(quote(first.data, { at: before, ...quick }, before).rates).toEqual([24, 120, 1.2, 30]);
    expect(quote(first.data, { at: boundary, ...quick }, before).rates).toEqual([48, 240, 2.4, 60]);
    for (const date of [boundary, noon]) {
      const current = build(date);
      expect(quote(current.data, { at: date, ...quick }, date).rates).toEqual([48, 240, 2.4, 60]);
      expect(quote(current.data, { at: date, api: "responses", cache_hint: "30m" }, date).rates).toEqual([8, 40, 0.4, 10]);
      expect(JSON.stringify(expandEntry(current.data, ext(model), current.raw, date, ["evidence"]))).not.toContain("2027-03-01");
    }
    expect(quote(build(noon).data, { at: "2027-03-01T11:59:59.999Z", ...quick }, noon).rates).toEqual([null, null, null, null]);
  });

  it("preserves a shared scalar cache read when Gemini's batch fact is missing", () => {
    const model = get("google/gemini-3.1-pro-preview");
    expect(quote(model, { input_tokens: 200000, batch: null }).rates).toEqual([null, null, 0.2, null]);
    expect(quote(model, { input_tokens: 200001, service_tier: "flex" }).rates).toEqual([2, 9, 0.4, null]);
    expect(quote(model, { input_tokens: 200001, batch: true }).rates).toEqual([2, 9, 0.4, null]);
    expect(model.pricing.rates.text.filter(({ when }) => when.service_tier === "standard").map(({ when }) => when.batch))
      .toEqual([true, undefined, true, undefined]);
  });

  it("restricts the Codex tier to its advertised options while retaining its full equivalent", () => {
    const codex = get("openai-codex/gpt-6-astra");
    const api = get("openai/gpt-6-astra");
    expect(codex.apis.responses?.effort_updates).toBe(true);
    expect(codex.pricing.reference).toEqual({ status: "known", ref: "openai/gpt-6-astra", rates: api.pricing.rates });
    expect(quote(codex, { api: "responses" })).toEqual({ billing: "included", rates: [10, 50, 1, 12.5], retention: null, rely: 300 });
    expect(codex.cache.profiles.implicit?.through["agent+cliproxyapi"]).toBe(7200);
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
    expect(model.controls["cache.retention"].options?.[0]?.settings.map(({ path, value }) => [path, value])).toEqual([["/caching", "auto"], ["/cache_ttl", "1h"]]);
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
    const { data: model } = entryBuilder(catalog, { ...meta, generated_at })({ provider: "deepseek", model: source, listing: null, listedAt: null });
    for (const [at, expected] of [
      ["2026-12-06T02:00:00Z", [0.66, 1.98, 0.022, null]],
      ["2026-12-07T00:59:00Z", [0.66, 1.98, 0.022, null]],
      ["2026-12-07T01:00:00Z", [null, null, null, null]],
      ["2026-12-07T04:00:00Z", [0.66, 1.98, 0.022, null]],
      ["2026-12-07T06:00:00Z", [null, null, null, null]],
      ["2026-12-07T10:00:00Z", [0.66, 1.98, 0.022, null]],
    ] as const) expect(quote(model, { at }, generated_at).rates).toEqual(expected);
  });

  it("keeps Vertex's introductory and separately dated native tariffs scoped", () => {
    const provider = "google-vertex";
    const generated_at = "2026-12-05T00:00:00Z";
    const build = entryBuilder(catalog, { ...meta, generated_at });
    const load = (id: string) => build({ provider, model: catalog[provider]!.models[id]!, listedAt: null, listing: null }).data;
    const intro = load("gemini-3.8-flash");
    expect(quote(intro, { at: "2026-12-31T23:59:59Z" }, generated_at).rates).toEqual([0.75, 3.75, 0.075, null]);
    expect(quote(intro, { at: "2027-01-01T00:00:00Z" }, generated_at).rates.slice(0, 3)).toEqual([1.5, 7.5, 0.15]);
    const neon = load("gemini-4-neon");
    expect(quote(neon, { at: "2027-01-11T23:59:59Z" }, generated_at).rates[3]).toBeNull();
    for (const [service_tier, region, write] of [["standard", "global", 3.75], ["standard", "regional", 4.125], ["priority", "global", 6.75]] as const) {
      expect(quote(neon, { at: "2027-01-12T00:00:00Z", service_tier, region }, generated_at).rates[3]).toBe(write);
    }
    const search = get(astra).pricing.rates.other.find(({ meter }) => meter === "web_search")!;
    expect(search).toMatchObject({ currency: "USD", unit: "search", per: 1000 });
    expect(select(search.rates, { ...defaultFacts, batch: true })).toBe(10);
  });

  it("keeps Muse's two retention options and Kimi's request-level controls", () => {
    const muse = get("meta/muse-ember-1.0");
    for (const cache_hint of ["in_memory", "24h"]) {
      expect(quote(muse, { api: "responses", cache_hint, input_tokens: 200000 }).rates[2]).toBe(0.004);
      expect(quote(muse, { api: "responses", cache_hint, input_tokens: 200001 }).rates[2]).toBe(0.012);
    }
    const kimi = get("moonshotai/kimi-k3.1-pro");
    for (const api of ["messages", "responses", "chat-completions"]) {
      const hour = kimi.controls["cache.retention"].options?.find((option) => option.when.api === api && option.value === "1h");
      expect(hour?.settings.map(({ scope, path }) => [scope, path])).toEqual(api === "messages"
        ? [["request", "/cache_control/type"], ["request", "/cache_control/ttl"]]
        : [["request", "/prompt_cache_options/mode"], ["request", "/prompt_cache_options/ttl"]]);
      const quoteHour = quote(kimi, { api, cache_hint: "1h" });
      expect([quoteHour.retention, quoteHour.rates[3]]).toEqual([3600, 4]);
    }
    const nestedOnly = quote(kimi, { api: "messages", cache_hint: "none" });
    expect([nestedOnly.retention, nestedOnly.rates[3]]).toEqual([300, 2]);
  });

  it("keeps independent Gemini modality limits and the Healthcare source qualification", () => {
    const tts = get("google/gemini-3.1-flash-tts-preview");
    expect(tts.limits).toEqual({ context: 8192, input_cap: null, input_window: 8192, max_output: 16384 });
    expect(tts.modalities.output).toEqual(["audio"]);
    const video = get("google-vertex/gemini-omni-1.2-flash");
    expect(video.limits).toEqual({ context: 131072, input_cap: null, input_window: 131072, max_output: 260640 });
    expect(video.modalities.output).toEqual(["video"]);
    const medical = get("openai/gpt-6-astra-healthcare");
    expect(quote(medical, { api: "responses", cache_hint: "12h" }).rates[3]).toBeNull();
    expect(medical.pricing.conditions.join(" ")).toContain("at least through December 31");
  });
});

describe("v2 claims and catalog coverage", () => {
  it("withholds the affected meters on all 167 non-temporal unsupported entries and retains their source subtrees", () => {
    let count = 0;
    let calendars = 0;
    for (const { id } of index.providers) for (const model of Object.values(entries(id))) {
      const { withheld } = model.pricing.rates;
      const raw: RawPrice[] = evidence(id)[model.model]!.raw_prices;
      if (withheld.some(({ fields }) => fields.some((field) => field !== "holiday"))) count++;
      if (withheld.some(({ fields }) => fields.includes("holiday"))) calendars++;
      for (const item of withheld) {
        expect(When.safeParse(item.when).success, model.model).toBe(true);
        expect(raw.some((source) => source.meter === item.meter && source.pointer.startsWith("/") && source.original !== null), model.model).toBe(true);
      }
    }
    if (meta.dataset_version === pin) expect({ count, calendars }).toEqual({ count: 167, calendars: 29 });
    const ref = "decisionmodels/s1-vision";
    expect(quote(get(ref)).rates).toEqual([null, 0, null, null]);
    expect(get(ref).pricing.rates.withheld).toEqual([{ meter: "text.input", when: {}, reason: "unsupported_condition", fields: ["input_images"] }]);
    expect(evidence("decisionmodels")["s1-vision"]!.raw_prices[0]).toMatchObject({
      meter: "text.input", pointer: "/cost/text/input",
      original: { price: 0.043, overrides: [{ when: { input_images: { gt: 0 } }, price: 0.217 }] },
    });
  });

  it("keeps primary conflicts separate from comparably scoped Pi drift", () => {
    const openAI = get(astra);
    expect(openAI.source_conflicts).toEqual([]);
    expect(openAI.client_drift).toEqual(["input_window"]);
    expect(openAI.limits).toEqual({ context: 1050000, input_cap: 922000, input_window: 921299, max_output: 128000 });
    expect(openAI.apis.responses).toMatchObject({ effort_updates: true, effort_default: null, effort_levels: ["low", "medium", "high", "xhigh", "max"] });
    expect(openAI.apis["chat-completions"]).toMatchObject({ effort_updates: false, effort_default: null, effort_levels: ["low", "medium", "high", "xhigh", "max"] });
    expect(index.entries.find((row) => row.provider === "openai" && row.model === openAI.model)).toMatchObject({
      price: { input: 8, output: 40, basis: "per_use", conditional: true }, evaluation_count: 6, recommended_api: "responses",
    });
    expect(index.entries.some(({ source_conflicts }) => source_conflicts.length > 0)).toBe(true);
    expect(index.entries.some(({ source_conflicts, client_drift }) => source_conflicts.some((quantity) => client_drift.includes(quantity)))).toBe(true);
  });

  it("validates access, billing and reference independently on the full subscription cohort", () => {
    const counts = { reference: 0, per_use: 0, not_applicable: 0 };
    let ownWithExactReference = 0;
    for (const row of index.entries) {
      const ref = `${row.provider}/${row.model}`;
      const entry = entries(row.provider)[row.model]!;
      const old = ext(catalog[row.provider]!.models[row.model]!);
      const reference = entry.pricing.reference;
      if (old.access !== "subscription") {
        expect(reference, ref).toBeNull();
        continue;
      }
      expect(entry.access, ref).toBe("subscription");
      expect(reference, ref).not.toBeNull();
      const billing = old.pricing.billing;
      const included = select(entry.pricing.billing, { billing_mode: "included" });
      if (billing !== "unknown") counts[billing]++;
      if (billing === "reference") expect(reference?.status, ref).toBe("known");
      if (billing === "not_applicable") {
        expect(reference, ref).toEqual({ status: "unknown", ref: null, reason: expect.any(String) });
        expect(quote(entry).rates, ref).toEqual([null, null, null, null]);
      }
      expect(included, ref).toBe(billing === "per_use" ? "per_use" : billing === "unknown" ? null : "included");
      if (reference?.status === "known") {
        expect(get(reference.ref).access, ref).toBe("api");
        expect(get(reference.ref).pricing.reference, ref).toBeNull();
        if (billing === "per_use" && entry.canonical_id === reference.ref) ownWithExactReference++;
      }
    }
    if (meta.dataset_version === pin) {
      expect(counts).toEqual({ reference: 219, per_use: 39, not_applicable: 45 });
      expect(ownWithExactReference).toBe(23);
      expect(get("devin/deepseek-v4-1-flash-1017").pricing.reference).toMatchObject({ status: "known", ref: "deepseek/deepseek-flash" });
      expect(get("devin/deepseek-v4-flash").pricing.reference).toEqual({ status: "unknown", ref: null, reason: "not_established" });
    }
    const devin = get("devin/swe-2-1-lightning");
    expect(quote(devin).rates).toEqual([5, 25, 0.5, null]);
    expect(devin.pricing.reference).toEqual({ status: "unknown", ref: null, reason: "no_api_model" });
    const router = get("stepfun-step-plan/step-router-v1");
    expect(router.pricing.reference).toEqual({ status: "unknown", ref: null, reason: "no_api_model" });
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
    expect(model.cache.profiles["1h"]?.through["agent+cliproxyapi"]).toBe(3600);
    expect(model.cache.profiles["1h"]?.rely_on_s).toBe(3600);
  });

  it("drops an older non-qualifying item in through only when a strictly newer qualifying item has no contradicting miss", () => {
    const base = structuredClone(ext(catalog["claude-subscription"]!.models["claude-fable-5-2"]!));
    const hour = (patch: (x: typeof base) => void) => {
      const clone = structuredClone(base);
      patch(clone);
      return cacheOf("claude-subscription", "claude-fable-5-2", clone, ["messages"], meta.generated_at).cache.profiles["1h"]!.through["agent+cliproxyapi"];
    };
    const gwItem = (
      id: string,
      date: string | null,
      lifetime_s: number,
      first_miss_s: number | null,
      proof: { met: boolean; reasons: string[] } | null,
    ) => {
      const templateItem = base.cache.lifetime.lifetimes.find((item) => item.basis === "measured" && item.retention_profile === "long" && item.client === "agent+cliproxyapi")!;
      const templateRun = base.cache.evaluations.find((run) => run.id === templateItem.evaluation_ids[0])!;
      return {
        item: { ...structuredClone(templateItem), date, lifetime_s, first_miss_s, setting_id: `setting-${id}`, evaluation_ids: [id] },
        run: { ...structuredClone(templateRun), id, date: date ?? "", lifetime_s, first_miss_s, setting_id: `setting-${id}`, proof },
      };
    };
    const withGw = (pairs: ReturnType<typeof gwItem>[]) => hour((x) => {
      x.cache.lifetime.lifetimes = [
        ...x.cache.lifetime.lifetimes.filter((item) => !(item.basis === "measured" && item.retention_profile === "long" && item.client === "agent+cliproxyapi")),
        ...pairs.map((pair) => pair.item),
      ];
      x.cache.evaluations = [
        ...x.cache.evaluations.filter((run) => !(run.retention_profile === "long" && run.client === "agent+cliproxyapi")),
        ...pairs.map((pair) => pair.run),
      ];
    });
    // Fable 1h: older non-qualifying 3300s (first_miss_s 3900 > 3600) + newer met 3600s -> 3600.
    expect(withGw([
      gwItem("old", "2026-11-27", 3300, 3900, { met: false, reasons: ["old_gateway: old", "size_below_realistic: 7k", "documented_age_unchecked: 1h"] }),
      gwItem("new", "2026-12-05", 3600, 3900, { met: true, reasons: [] }),
    ])).toBe(3600);
    // Individually qualifying (client_missing only) supersedes older non-qualifying item with positive lifetime and no miss.
    expect(withGw([
      gwItem("old", "2026-11-18", 600, null, { met: false, reasons: ["before_2026-11-24: old"] }),
      gwItem("new", "2026-12-05", 3600, 3900, { met: false, reasons: ["client_missing: other client"] }),
    ])).toBe(3600);
    // Case A: older met 3600s + newer non-qualifying 300s (miss at 600s) -> 300.
    expect(withGw([
      gwItem("older-met", "2026-11-27", 3600, 3900, { met: true, reasons: [] }),
      gwItem("newer-miss", "2026-12-05", 300, 600, { met: false, reasons: ["size_above_realistic: 35k"] }),
    ])).toBe(300);
    // Case B: 300s marked `stale: ... replaces it` whose replacer does not stand + other old-gateway 3600s -> 300.
    expect(withGw([
      gwItem("replaced-orphan", "2026-11-11", 300, 3900, { met: false, reasons: ["stale: old; missing-run replaces it", "before_2026-11-24: old"] }),
      gwItem("other-old-gw", "2026-11-27", 3600, 3900, { met: false, reasons: ["old_gateway: old"] }),
    ])).toBe(300);
    // Case C: met 3600s + proof: null 300s -> 300 (never silently drop unlabelled proof: null runs).
    expect(withGw([
      gwItem("unlabelled", "2026-11-27", 300, 3900, null),
      gwItem("newer-met", "2026-12-05", 3600, 3900, { met: true, reasons: [] }),
    ])).toBe(300);
    // Case D: stale 0s control miss + newer non-stale, non-qualifying 43200s -> 0.
    expect(withGw([
      gwItem("cold-control", "2026-11-09", 0, 0, { met: false, reasons: ["before_2026-11-24: old"] }),
      gwItem("newer-nonqual", "2026-12-03", 43200, null, { met: false, reasons: ["size_above_realistic: 35k"] }),
    ])).toBe(0);
    // Case E: two met runs (3300s and 3600s) -> 3300.
    expect(withGw([
      gwItem("met-a", "2026-11-27", 3300, 3900, { met: true, reasons: [] }),
      gwItem("met-b", "2026-12-05", 3600, 3900, { met: true, reasons: [] }),
    ])).toBe(3300);
    // Equal-date tie: keep conservative minimum.
    expect(withGw([
      gwItem("same-day-old", "2026-12-05", 3300, 3900, { met: false, reasons: ["old_gateway: old"] }),
      gwItem("same-day-met", "2026-12-05", 3600, 3900, { met: true, reasons: [] }),
    ])).toBe(3300);
    // Missing or invalid ISO dates: never drop; keep conservative minimum.
    expect(withGw([
      gwItem("no-date", null, 3300, 3900, { met: false, reasons: ["old_gateway: old"] }),
      gwItem("met", "2026-12-05", 3600, 3900, { met: true, reasons: [] }),
    ])).toBe(3300);
    expect(withGw([
      gwItem("bad-date", "2026-02-30", 3300, 3900, { met: false, reasons: ["old_gateway: old"] }),
      gwItem("met", "2026-12-05", 3600, 3900, { met: true, reasons: [] }),
    ])).toBe(3300);
    expect(withGw([
      gwItem("old", "2026-11-27", 3300, 3900, { met: false, reasons: ["old_gateway: old"] }),
      gwItem("met-no-date", null, 3600, 3900, { met: true, reasons: [] }),
    ])).toBe(3300);
    // 0s item with null first_miss_s: never drop; keep 0.
    expect(withGw([
      gwItem("zero-null-miss", "2026-11-27", 0, null, { met: false, reasons: ["old_gateway: old"] }),
      gwItem("met", "2026-12-05", 3600, 3900, { met: true, reasons: [] }),
    ])).toBe(0);
    // Older non-qualifying item with a miss at or below q.lifetime_s (3600 <= 3600): keep conservative minimum.
    expect(withGw([
      gwItem("miss-at-3600", "2026-11-27", 3300, 3600, { met: false, reasons: ["old_gateway: old"] }),
      gwItem("met", "2026-12-05", 3600, 3900, { met: true, reasons: [] }),
    ])).toBe(3300);
    // Older non-qualifying item with no recorded evaluations: keep conservative minimum.
    expect(hour((x) => {
      const older = gwItem("empty-evals", "2026-11-27", 3300, 3900, { met: false, reasons: ["old_gateway: old"] });
      older.item.evaluation_ids = [];
      const newer = gwItem("met", "2026-12-05", 3600, 3900, { met: true, reasons: [] });
      x.cache.lifetime.lifetimes = [
        ...x.cache.lifetime.lifetimes.filter((item) => !(item.basis === "measured" && item.retention_profile === "long" && item.client === "agent+cliproxyapi")),
        older.item,
        newer.item,
      ];
      x.cache.evaluations = [
        ...x.cache.evaluations.filter((run) => !(run.retention_profile === "long" && run.client === "agent+cliproxyapi")),
        newer.run,
      ];
    })).toBe(3300);
  });

  it("falls back to the exact listing for the 37 models without an API map", () => {
    let count = 0;
    const listings = new Set(read<Listing[]>("site/data/listings.json").map(({ provider }) => provider));
    for (const { id } of index.providers) {
      if (!listings.has(id)) continue;
      const offers = read<Listing>(`site/data/listings/${id}.json`).models?.map(offerOf) ?? [];
      for (const model of Object.values(entries(id))) {
        if (Object.keys(model.apis).length > 0) continue;
        const result = registration(model, offers, null);
        expect([result.effort_updates, result.effort_default]).toEqual([null, null]);
        if (result.effort_levels?.length) count++;
        if (id === "devin" && model.model === "claude-fable-5-2") {
          expect(result.effort_levels).toEqual(["low", "medium", "high", "xhigh", "max"]);
          expect(piInput(result.input_kinds)).toEqual(["text", "image"]);
          expect(quote(model).rates).toEqual([8, 40, 0.2, 10]);
        }
      }
    }
    if (meta.dataset_version === pin) expect(count).toBe(37);
    expect(piInput(["image/jpeg", "application/pdf", "TEXT/CSV", "image", "audio"])).toEqual(["image", "text"]);
    expect(piInput(["application/pdf"])).toEqual(["text"]);
  });

  it("measures every returned row and matched detail in UTF-8 bytes", () => {
    const v1Index = read<Index>("site/data/index.json");
    const v1Meta = brief(read<PublishedMeta>("site/data/meta.json"));
    const v1Providers = new Map(v1Index.providers.map((provider) => [provider.id, provider]));
    const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");
    const n = index.entries.length;
    expect(n).toBe(v1Index.entries.length);
    let summaryBytes = 0;
    let pageBytes = 0;
    let providerBytes = 0;
    let oldBytes = 0;
    let newBytes = 0;
    const misses: string[] = [];
    let named = "";
    const old = new Map(v1Index.entries.map((row) => [row.ref, row]));
    for (const row of index.entries) {
      const { provider, model } = row;
      const ref = `${provider}/${model}`;
      const original = bytes({ meta: v1Meta, data: { provider: v1Providers.get(provider), summary: old.get(ref), entry: catalog[provider]!.models[model] } });
      const detail = bytes({ meta, data: entries(provider)[model] });
      if (ref === astra) named = `${original} B → ${detail} B`;
      if (detail > original * 0.4) misses.push(`${ref}: ${original} B → ${detail} B`);
      oldBytes += original;
      newBytes += detail;
      summaryBytes += bytes(row);
    }
    for (let offset = 0; offset < n; offset += 50) {
      pageBytes += bytes({ meta, total: n, limit: 50, offset, next_offset: offset + 50 < n ? offset + 50 : null, data: index.entries.slice(offset, offset + 50) });
    }
    const rowsByProvider = new Map<string, z.infer<typeof EntrySummary>[]>();
    for (const row of index.entries) (rowsByProvider.get(row.provider) ?? rowsByProvider.set(row.provider, []).get(row.provider)!).push(row);
    for (const provider of index.providers) providerBytes += bytes({ meta, data: { provider, entries: rowsByProvider.get(provider.id) } });
    const reduction = (1 - newBytes / oldBytes) * 100;
    console.log(`v2 payloads over ${n} entries: row avg ${(summaryBytes / n).toFixed(2)} B, page avg ${(pageBytes / n).toFixed(2)} B, provider avg ${(providerBytes / n).toFixed(2)} B. Astra ${named}. Catalog ${oldBytes} B → ${newBytes} B (${reduction.toFixed(2)}% reduction; ${misses.length} misses).`);
    expect(Math.max(summaryBytes, pageBytes, providerBytes) / n).toBeLessThanOrEqual(2500);
    expect(reduction).toBeGreaterThanOrEqual(60);
    expect(misses).toEqual([]);
  });

  it("emits unique ordered rows and keeps v2 data in one generation", () => {
    for (const { provider, model } of index.entries) {
      const entry = entries(provider)[model]!;
      for (const table of [entry.pricing.rates.text, entry.pricing.billing, entry.cache.regimes, ...entry.pricing.rates.other.map(({ rates }) => rates)]) {
        const guards = table.map(({ when }) => structuralKey(when));
        expect(new Set(guards).size, `${provider}/${model}`).toBe(guards.length);
        expect(guards.indexOf("{}"), `${provider}/${model}`).toBe(guards.includes("{}") ? guards.length - 1 : -1);
      }
    }
  });
});

describe("v2 source_conflicts on folded introductory prices", () => {
  const baseUpstream = (): UpstreamCatalog => ({
    acme: {
      id: "acme",
      name: "Acme",
      models: {
        flash: {
          id: "flash",
          name: "Flash",
          cost: {
            text: { input: { price: 0.75, cache: { read: 0.075 } }, output: { price: 3.75 } },
            audio: { output: { price: 9 } },
            multipliers: [{ when: { date: { gte: "2027-01-01" } }, factor: 2 }],
          },
        },
      },
    },
  });
  const folds = IntroductoryPrices.parse({
    folds: [{
      entry: "acme/flash",
      date: "2026-12-08",
      when: { date: { gte: "2027-01-01" } },
      factor: 2,
      reason: "Doubles on 2027-01-01.",
    }],
  });
  const access = { default: "api" as const, default_basis: "test", patterns: [], providers: { acme: { access: "api" as const, basis: "test" } }, models: {} };

  it("does not emit a false price conflict for a pure gte introductory fold", () => {
    const up = baseUpstream();
    const res = resolve({ upstream: up, additions: [], overrides: [], access, routes: {}, upstreamDate: "2026-12-08", introductory: folds });
    const x = ext(res.catalog.acme!.models.flash!);
    const raw = up.acme!.models.flash as JsonObject;
    expect(flagsOf(x, raw).source_conflicts).toEqual([]);
    expect(flagsOf(x, raw, folds.folds).source_conflicts).toEqual([]);
  });

  it("still emits a price conflict when a hand override changes a rate beyond the fold", () => {
    const up = baseUpstream();
    const res = resolve({
      upstream: up,
      additions: [],
      overrides: [{
        provider: "acme",
        rules: [{
          models: ["flash"],
          reason: "Fix audio rate",
          evidence: [{ kind: "documented", url: "https://example.com/pricing", date: "2026-12-08", note: "Higher audio" }],
          set: { cost: { audio: { output: { price: 10 } } } },
        }],
      }],
      access,
      routes: {},
      upstreamDate: "2026-12-08",
      introductory: folds,
    });
    const x = ext(res.catalog.acme!.models.flash!);
    expect(flagsOf(x, up.acme!.models.flash as JsonObject, folds.folds).source_conflicts).toContain("price");
  });

  it("does not false-positive when an additive non-conflicting meter accompanies a fold", () => {
    const up = baseUpstream();
    const res = resolve({
      upstream: up,
      additions: [],
      overrides: [{
        provider: "acme",
        rules: [{
          models: ["flash"],
          reason: "Add web search price",
          evidence: [{ kind: "documented", url: "https://example.com/pricing", date: "2026-12-08", note: "Search" }],
          set: { cost: { web_search: { price: 14 } } },
        }],
      }],
      access,
      routes: {},
      upstreamDate: "2026-12-08",
      introductory: folds,
    });
    const x = ext(res.catalog.acme!.models.flash!);
    expect(flagsOf(x, up.acme!.models.flash as JsonObject, folds.folds).source_conflicts).toEqual([]);
  });

  it("removes false price conflicts from all folded Gemini entries in the published v2 snapshot", () => {
    const index = JSON.parse(readFileSync(join(published, "v2", "index.json"), "utf8")) as {
      entries: { provider: string; model: string; source_conflicts: string[] }[];
    };
    const introYaml = IntroductoryPrices.parse(parseYaml(readFileSync(join(ROOT, "data/authored/introductory-prices.yaml"), "utf8")));
    const foldedRefs = new Set(introYaml.folds.map((f) => f.entry));
    const priceConflicts = index.entries.filter((e) => e.source_conflicts.includes("price")).map((e) => `${e.provider}/${e.model}`);
    expect(priceConflicts.filter((ref) => foldedRefs.has(ref))).toEqual([]);
    expect(priceConflicts).toContain("azure/claude-sonnet-5-5");
    expect(priceConflicts).toContain("openrouter/google/gemini-3.8-flash");
  });
});

describe("expandEntry promotionNotes and servedPage canonical redirect", () => {
  it("forwards optional promotionNotes in expandEntry", () => {
    const model = catalog.devin!.models["swe-2-1"]!;
    const snap = { contract_version: meta.contract_version, dataset_version: meta.dataset_version, generated_at: meta.generated_at };
    const { data, raw } = entryBuilder(catalog, { ...snap, generated_at: "2027-05-18T00:00:00Z" })({
      provider: "devin", model, listing: null, listedAt: null,
    });
    const promo = [{
      url: ext(model).pricing.evidence[0]!.url,
      starts_with: [ext(model).pricing.evidence[0]!.note.slice(0, 12)],
      after: [{ at: "2027-01-01T00:00:00Z", note: "Custom expired note." }],
    }];
    const expanded = expandEntry(data, ext(model), raw, "2027-05-18T00:00:00Z", ["evidence"], undefined, promo);
    expect(JSON.stringify(expanded.evidence)).toContain("Custom expired note.");
  });
});

it("partitions the entire v2 catalog by source conflicts", async () => {
  const bundle = bundleData(published);
  const readV2 = (file: string) => readFileSync(join(published, "v2", file), "utf8");
  const worker = siteWorker(() => bundle, readingDirectory(readV2("meta.json"), readV2("index.json")));
  const generation = `/data/v2/${v2Generation(bundle.meta)}/`;
  const ask = async (path: string): Promise<unknown> => {
    const response = await worker.fetch(new Request(new URL(path, SITE)), {
      ASSETS: { async fetch(input) {
        const { pathname } = new URL(input instanceof Request ? input.url : input);
        const file = pathname.startsWith(generation)
          ? join(published, "v2", pathname.slice(generation.length))
          : join(published, "site", pathname);
        return existsSync(file) ? new Response(readFileSync(file)) : new Response(null, { status: 404 });
      } },
    });
    expect(response.status, path).toBe(200);
    return response.json();
  };
  const browseResponse = Page(EntrySummary);
  const found = new Set<string>();
  for (const disagree of [true, false]) {
    let offset: number | null = 0;
    let count = 0;
    let total = 0;
    while (offset !== null) {
      const page = browseResponse.parse(await ask(`/api/v2/entries?disagree=${disagree}&limit=200&offset=${offset}`));
      total = page.total;
      expect(page.data.filter(({ source_conflicts }) => (source_conflicts.length > 0) !== disagree)).toEqual([]);
      for (const { provider, model } of page.data) found.add(`${provider}/${model}`);
      count += page.data.length;
      offset = page.next_offset;
    }
    expect(count).toBe(total);
    expect(count).toBeGreaterThan(0);
  }
  expect(found.size).toBe(bundle.rows.length);
});
