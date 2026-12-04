import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { bundleData } from "../scripts/lib/bundle-files.ts";
import type { Listing } from "../src/core/listings.ts";
import { ext, type Catalog } from "../src/core/schema.ts";
import { readingDirectory } from "../src/core/v2/api.ts";
import { captureBlockTtls, forecastClaudeBlock, observeClaudeAnswer, settleClaudeWrite, type Attempt } from "../src/core/v2/claude.ts";
import { AccountForecast, AnsweredAttempt, ClaudeTtl, Directory, Facts, Meta, One, ProviderReadings, Snapshot } from "../src/core/v2/contract.ts";
import { piInput, registration } from "../src/core/v2/entries.ts";
import { evaluateReading, type ModelReading } from "../src/core/v2/readings.ts";
import { match, normalizeFacts } from "../src/core/v2/rules.ts";
import { observeCacheBody } from "../src/core/v2/wire-facts.ts";
import { siteWorker } from "../worker/app.ts";
import { ROOT } from "./helpers.ts";

const published = join(ROOT, "data/published");
const read = (file: string): string => readFileSync(join(published, file), "utf8");
const metaText = read("v2/meta.json");
const meta = Meta.parse(JSON.parse(metaText));
const providerSchema = One(ProviderReadings);
const pin = "e055e6d6ed7313ee";
const json = z.record(z.string(), z.json());
const key = AnsweredAttempt.pick({ request_id: true, attempt_id: true, account: true, entry: true });
const wireAttempt = AnsweredAttempt.pick({ request_id: true, attempt_id: true, account: true, entry: true, api: true, write_tokens: true });
const caseSchema = z.strictObject({
  id: z.string().min(1), route: z.strictObject({ provider: z.string(), model: z.string() }), facts: json, expect: json,
  client: z.string().optional(), body: json.optional(), block: json.optional(),
  snapshot: providerSchema.optional(), snapshot_case: z.string().optional(),
  forecast: AccountForecast.optional(), forecast_block: z.strictObject({
    ttl: ClaudeTtl.nullable(), preserved: z.boolean(), eligible: z.boolean().nullable(),
    client_default: z.enum(["claude:plan-default", "claude:subagent-default"]).nullable(),
  }).optional(),
  answer: key.optional(), observed_attempt: wireAttempt.optional(),
  observation: z.strictObject({ body: json.nullable(), status: z.string().nullable(), overage: z.string().nullable(), credential_attributed: z.boolean() }).optional(),
  total: z.int().nonnegative().nullable().optional(),
});
const fixtureFile = readFileSync(join(ROOT, "data/examples/examples.json"), "utf8");
const fixture = Snapshot.extend({ directory: Directory, providers: z.array(ProviderReadings), cases: z.array(caseSchema) }).parse(JSON.parse(fixtureFile));
const providers = new Map(fixture.providers.map(({ provider, readings }) => [provider, new Map(readings.map((row) => [row.model, row]))]));
const byId = new Map(fixture.cases.map((vector) => [vector.id, vector]));

function findFixture(vector: z.infer<typeof caseSchema>): { generatedAt: string; reading: ModelReading } {
  const { provider, model } = vector.route;
  const alternate = vector.snapshot ?? (vector.snapshot_case ? byId.get(vector.snapshot_case)?.snapshot : undefined);
  if ((vector.snapshot_case && !alternate) || (alternate && alternate.data.provider !== provider)) throw new Error(vector.id);
  const reading = alternate ? alternate.data.readings.find((row) => row.model === model) : providers.get(provider)?.get(model);
  if (!reading) throw new Error(`Missing fixture route ${provider}/${model}`);
  return { reading, generatedAt: alternate?.meta.generated_at ?? fixture.generated_at };
}

describe("v2 worked readings", () => {
  it("includes each complete provider once and the pinned cohort and matrix inventories", () => {
    expect([...providers.keys()]).toEqual(fixture.directory.providers);
    expect(byId.size).toBe(fixture.cases.length);
    expect(fixture.cases.filter(({ id }) => id.startsWith("included-")).length).toBe(45);
    expect(fixture.cases.filter(({ id }) => id.startsWith("withheld-")).length).toBe(167);
    const histogram = new Map<string, number>();
    for (const { id, expect: outcome } of fixture.cases) {
      if (!id.startsWith("vercel-matrix-")) continue;
      const seconds = String(outcome.retention_s);
      histogram.set(seconds, (histogram.get(seconds) ?? 0) + 1);
    }
    expect(Object.fromEntries(histogram)).toEqual({ 3600: 1, 300: 28, null: 7 });
    if (fixture.dataset_version === meta.dataset_version) {
      for (const data of fixture.providers) {
        expect(data.readings.map(({ model }) => model)).toEqual(providerSchema.parse(JSON.parse(read(`v2/readings/${data.provider}.json`))).data.readings.map(({ model }) => model));
      }
    }
  });

  it.each(fixture.cases)("evaluates $id", (vector) => {
    const { reading, generatedAt } = findFixture(vector);
    const facts = normalizeFacts(vector.facts);
    for (const [name, value] of Object.entries(vector.facts)) {
      expect(Facts.keyof().safeParse(name).success).toBe(true);
      if (value !== null) expect(facts[name as keyof typeof facts]).toEqual(value);
    }
    if (vector.body) expect(facts).toMatchObject(observeCacheBody(reading, facts, vector.body, vector.block));
    if (vector.observation && vector.observed_attempt && vector.answer) {
      const attempt = observeClaudeAnswer(vector.observed_attempt, vector.observation);
      expect(AnsweredAttempt.safeParse(attempt).success).toBe(true);
      expect(settleClaudeWrite(reading, facts, generatedAt, vector.answer, attempt, vector.total ?? null)).toMatchObject(vector.expect);
      return;
    }
    let unknown = false;
    if (vector.forecast && vector.forecast_block) {
      const forecast = forecastClaudeBlock(vector.forecast, vector.forecast_block);
      unknown = forecast.unknown_rewrite;
      if (!unknown) expect(forecast.cache_hint).toBe(facts.cache_hint);
    }
    const result = evaluateReading(reading, facts, generatedAt, vector.client, unknown);
    const [input, output, cache_read, cache_write] = result.price;
    expect({ ...result, input, output, cache_read, cache_write }).toMatchObject(vector.expect);
  });

  it("contains only the active UltraFast rows in snapshots built at the UTC boundary and at noon", () => {
    for (const id of ["astra-boundary-rebuild", "astra-noon-rebuild"]) {
      const { reading } = findFixture(byId.get(id)!);
      const rows = reading.pricing.rates.text.filter(({ when }) => when.service_tier === "ultrafast");
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every(({ when }) => !when.date_range && when.batch === false)).toBe(true);
      expect(JSON.stringify(reading)).not.toContain("2027-03-01");
    }
  });

  it("captures top-level, tools, system and message markers in order and preserves observed zero and unavailable counts", () => {
    const short = { cache_control: { type: "ephemeral" } };
    const hour = { cache_control: { type: "ephemeral", ttl: "1h" } };
    const unobservable = { cache_control: { type: "ephemeral", ttl: "unknown" } };
    expect(captureBlockTtls({ ...short, tools: [hour, {}], system: [unobservable], messages: [{ content: [hour, short] }] }))
      .toEqual(["5m", "1h", null, "1h", "5m"]);
    expect(captureBlockTtls(null)).toBeNull();
    expect(captureBlockTtls({})).toEqual([]);
    const vector = byId.get("claude-top-level-only-five")!;
    const { reading, generatedAt } = findFixture(vector);
    const attempt = observeClaudeAnswer(vector.observed_attempt!, { ...vector.observation!, credential_attributed: false });
    const settled = (change: Partial<Attempt>, total: number | null) => settleClaudeWrite(reading, vector.facts, generatedAt, vector.answer!, { ...attempt, ...change }, total);
    expect(settled({ write_tokens: { "5m": 0, "1h": 0 }, block_ttls: null }, null)).toMatchObject({ settled_mode: null, write_usd: 0 });
    expect(settled({ write_tokens: { "5m": 0, "1h": null }, block_ttls: null }, null)).toMatchObject({ settled_mode: null, write_usd: null });
    expect(settled({ account: "different" }, 100000).write_usd).toBeNull();
  });
});

it("validates every emitted provider, matching offers, billing and independent reference schedules", () => {
  const catalog = JSON.parse(read("site/api.json")) as Catalog;
  const files = readdirSync(join(published, "v2/readings")).map((file) => file.slice(0, -5)).sort();
  expect(files).toEqual(meta.directory.providers);
  let entries = 0;
  let listingEffort = 0;
  let subscriptions = 0;
  let unknownEquivalent = 0;
  let unsupported = 0;
  const listings = new Set((JSON.parse(read("site/data/listings.json")) as Listing[]).map(({ provider }) => provider));
  const snapshot = Snapshot.parse({ contract_version: meta.contract_version, dataset_version: meta.dataset_version, generated_at: meta.generated_at });
  const all = new Map(files.map((file) => {
    const result = providerSchema.parse(JSON.parse(read(`v2/readings/${file}.json`)));
    expect(result.meta).toEqual(snapshot);
    expect(file).toBe(result.data.provider);
    return [result.data.provider, result.data] as const;
  }));
  const pi = new Map(meta.directory.pi_routes.map((way) => [way.pi_provider, way]));
  const pairs = new Map<string, Set<boolean>>();
  for (const [provider, data] of all) {
    const listing = listings.has(provider) ? JSON.parse(read(`site/data/listings/${provider}.json`)) as Listing : null;
    expect(data.listing).toEqual(listing ? { basis: listing.basis, listed_at: listing.listed_at } : null);
    const entriesByModel = new Map(data.readings.map((row) => [row.model, row]));
    expect(entriesByModel.size, provider).toBe(data.readings.length);
    const restoredOffers = data.readings.flatMap(({ model, offers }) => offers.map((offer) => ({ model, offer }))).sort((a, b) => a.offer.position - b.offer.position);
    expect(restoredOffers.map(({ offer }) => [offer.position, offer.id])).toEqual((listing?.models ?? []).map(({ id }, index) => [index, id]));
    for (const { model, offer } of restoredOffers) {
      const linked = offer.entry?.provider === provider && entriesByModel.get(offer.entry.model)?.entry;
      expect(model).toBe(linked ? offer.entry!.model : offer.id);
    }
    for (const row of data.readings) {
      expect(row.provider).toBe(provider);
      expect(new Set(row.pi.map((pair) => JSON.stringify(pair))).size).toBe(row.pi.length);
      for (const pair of row.pi) {
        expect(pi.get(pair.provider)?.[pair.sign_in]).toContain(provider);
        const tuple = JSON.stringify(pair);
        const kinds = pairs.get(tuple) ?? new Set<boolean>();
        kinds.add(row.entry);
        pairs.set(tuple, kinds);
      }
      if (!row.entry) {
        expect(row.pricing.rates.text).toEqual([]);
        expect(row.offers.length).toBeGreaterThan(0);
        continue;
      }
      entries++;
      const model = catalog[provider]!.models[row.model]!;
      const x = ext(model);
      expect(row.recommended_api === null || Object.hasOwn(row.apis, row.recommended_api)).toBe(true);
      const profiles = Object.keys(row.cache.profiles);
      for (const id of [row.cache.short_profile, row.cache.long_profile, ...row.cache.regimes.map(({ value }) => value)]) {
        if (id !== null) expect(profiles).toContain(id);
      }
      if (Object.keys(row.apis).length === 0) {
        const result = registration(row, row.offers, null);
        expect([result.effort_updates, result.effort_default]).toEqual([null, null]);
        if (result.effort_levels?.length) {
          expect(piInput(result.input_kinds).every((kind) => kind === "image" || kind === "text")).toBe(true);
          listingEffort++;
        }
      }
      const reference = row.pricing.reference;
      const facts = { at: snapshot.generated_at, api: row.recommended_api, region: "global", service_tier: "standard", batch: false,
        input_tokens: 0, cache_hint: "none", billing_mode: "included" };
      const evaluated = evaluateReading(row, facts, snapshot.generated_at);
      expect(evaluated.price.every((value) => value === null || Number.isFinite(value) && value >= 0)).toBe(true);
      if (row.pricing.rates.withheld.some(({ fields }) => fields.some((field) => field !== "holiday"))) unsupported++;
      if (row.access !== "subscription") {
        expect(reference).toBeNull();
        continue;
      }
      subscriptions++;
      expect(reference).not.toBeNull();
      expect(evaluated.billing).toBe(x.pricing.billing === "per_use" ? "per_use" : "included");
      if (reference?.status === "known") {
        const slash = reference.ref.indexOf("/");
        const twin = all.get(reference.ref.slice(0, slash))?.readings.find(({ model }) => model === reference.ref.slice(slash + 1));
        expect(twin).toMatchObject({ entry: true, access: "api", pricing: { reference: null } });
        expect(reference.rates ?? row.pricing.rates).toEqual(twin?.pricing.rates);
      }
      if (x.pricing.billing === "not_applicable") {
        unknownEquivalent++;
        expect(reference).toMatchObject({ status: "unknown", ref: null, reason: expect.any(String) });
        expect(evaluated.price).toEqual([null, null, null, null]);
      }
    }
  }
  for (const kind of pairs.values()) expect(kind.size).toBe(1);
  expect(entries).toBe(meta.counts.entries);
  if (meta.dataset_version === pin) expect({ files: files.length, entries, listingEffort, subscriptions, unknownEquivalent, unsupported })
    .toEqual({ files: 336, entries: 6735, listingEffort: 37, subscriptions: 303, unknownEquivalent: 45, unsupported: 167 });
  expect(piInput(["image/jpeg", "application/pdf", "TEXT/CSV", "image", "audio"])).toEqual(["image", "text"]);
  const openai = all.get("openai")!.readings.find(({ model }) => model === "gpt-6.2-astra")!;
  expect(openai.comparison).toEqual({
    input_window: { documented: 922000, status: "not_contradicted", pi: 272000, pi_standing: "differs" },
    max_output: { documented: 128000, status: "unavailable", pi: 128000, pi_standing: "agrees" },
  });
  const codex = all.get("openai-codex")!.readings.find(({ model }) => model === "gpt-6-astra")!;
  expect(codex.pi).toContainEqual({ provider: "openai-codex", sign_in: "login", model: codex.model });
  const kimi = all.get("moonshotai")!.readings.find(({ model }) => model === "kimi-k3.1-pro")!;
  const options = kimi.controls["cache.retention"].options!.filter(({ value }) => value === "1h");
  expect(options.filter(({ when }) => match(when, { api: "responses" }) === true).map(({ settings }) => settings.map(({ path }) => path)))
    .toEqual([["/prompt_cache_options/mode", "/prompt_cache_options/ttl"]]);
});

it("serves v2 reading, metadata and byte-identical examples through the Worker", async () => {
  const bundle = bundleData(published);
  const worker = siteWorker(() => bundle, readingDirectory(metaText));
  const fetched: string[] = [];
  let miss = false;
  const send = (path: string, init?: RequestInit) => worker.fetch(new Request(`https://providers.dev${path}`, init), { ASSETS: {
    async fetch(input) {
      const url = new URL(input instanceof Request ? input.url : input);
      fetched.push(url.pathname);
      if (miss || !url.pathname.startsWith("/data/v2/")) return new Response(null, { status: 404 });
      return new Response(read(url.pathname.replace("/data/", "")));
    },
  } });
  const path = "/api/v2/readings/openai";
  const response = await send(path);
  expect(response.status).toBe(200);
  expect(fetched).toEqual(["/data/v2/readings/openai.json"]);
  expect(await response.text()).toEqual(read("v2/readings/openai.json"));
  const etag = response.headers.get("ETag")!;
  const head = await send(path, { method: "HEAD" });
  expect(head.status).toBe(200);
  expect(head.headers.get("ETag")).toBe(etag);
  expect(await head.text()).toBe("");
  expect((await send(path, { headers: { "If-None-Match": `W/${etag}` } })).status).toBe(304);
  expect((await send(`${path}?expand=evidence`)).status).toBe(400);
  expect((await send(path, { method: "POST" })).status).toBe(405);
  expect((await send("/api/v2/readings/no-such-provider")).status).toBe(404);
  expect((await send("/api/v2/readings/openai%2Fcodex")).status).toBe(404);
  expect((await send("/data/v2/readings/openai.json")).status).toBe(404);
  expect(await (await send("/api/v2/meta")).text()).toBe(metaText);
  expect(await (await send("/api/v2/examples.json")).text()).toBe(fixtureFile);
  miss = true;
  expect((await send(path, { headers: { "If-None-Match": "*" } })).status).toBe(503);
});
