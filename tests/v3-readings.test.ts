import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { bundleData } from "../scripts/lib/bundle-files.ts";
import type { Listing } from "../src/core/listings.ts";
import { resolve } from "../src/core/resolve.ts";
import { ext, type Catalog, type UpstreamCatalog } from "../src/core/schema.ts";
import { readingDirectory } from "../src/core/v3/api.ts";
import { captureBlockTtls, forecastClaudeBlock, observeClaudeAnswer, settleClaudeWrite, type Attempt } from "../src/core/v3/claude.ts";
import { AnsweredAttempt, Examples, Facts, Meta, One, PlanningResponse, ProviderReadings, Snapshot, type ExampleCase, type ReadingJSON } from "../src/core/v3/contract.ts";
import type { InternalProviderReadingsJSON, InternalReadingJSON } from "../src/core/v3/internal-contract.ts";
import { entryBuilder, piInput } from "../src/core/v3/entries.ts";
import { buildPlanning } from "../src/core/v3/planning.ts";
import { assertPiParity, derivePiPairs, projectProviderReadings, projectReading } from "../src/core/v3/projection.ts";
import { evaluateReading, readingRegistration } from "../src/core/v3/readings.ts";
import { v3Generation } from "../src/core/v3/routes.ts";
import { match, normalizeFacts } from "../src/core/v3/rules.ts";
import { expandCache } from "../src/core/v3/select.ts";
import { observeCacheBody } from "../src/core/v3/wire-facts.ts";
import { siteWorker } from "../worker/app.ts";
import { ROOT } from "./helpers.ts";

const published = join(ROOT, "data/published");
const read = (file: string): string => readFileSync(join(published, file), "utf8");
const metaText = read("v3/meta.json");
const meta = Meta.parse(JSON.parse(metaText));
const providerSchema = One(ProviderReadings);
const fixtureFile = readFileSync(join(ROOT, "data/examples/examples.json"), "utf8");
const fixture = Examples.parse(JSON.parse(fixtureFile));
const providers = new Map(fixture.providers.map(({ provider, readings }) => [provider, new Map(readings.map((row) => [row.model, row]))]));
const byId = new Map(fixture.cases.map((vector) => [vector.id, vector]));

function findFixture(vector: z.infer<typeof ExampleCase>): { provider: string; generatedAt: string; reading: ReadingJSON } {
  const { provider, model } = vector.route;
  const alternate = vector.snapshot ?? (vector.snapshot_case ? byId.get(vector.snapshot_case)?.snapshot : undefined);
  if ((vector.snapshot_case && !alternate) || (alternate && alternate.data.provider !== provider)) throw new Error(vector.id);
  const reading = alternate ? alternate.data.readings.find((row) => row.model === model) : providers.get(provider)?.get(model);
  if (!reading) throw new Error(`Missing fixture route ${provider}/${model}`);
  return { provider, reading, generatedAt: alternate?.meta.generated_at ?? fixture.generated_at };
}

describe("v3 worked readings", () => {
  it("includes each complete provider once and pins the v3 cohort, Vercel matrix, and Ultra/Gemini partial-price cases", () => {
    expect([...providers.keys()]).toEqual(fixture.directory.providers);
    expect(byId.size).toBe(fixture.cases.length);
    const histogram = new Map<string, number>();
    for (const { id, expect: outcome } of fixture.cases) {
      if (!id.startsWith("vercel-matrix-")) continue;
      const seconds = String(outcome.retention_s);
      histogram.set(seconds, (histogram.get(seconds) ?? 0) + 1);
    }
    expect(Object.fromEntries(histogram)).toEqual({ 3600: 1, 300: 28, null: 7 });
    // Pinned Google AI Ultra identities (4) + Gemini 2027-01-12 partial-price cases (10).
    expect(fixture.cases.filter(({ id }) => id.startsWith("google-ai-ultra-"))).toHaveLength(4);
    expect(fixture.cases.filter(({ id }) => id.startsWith("gemini-2027-partial-"))).toHaveLength(10);
    if (fixture.dataset_version === meta.dataset_version) {
      for (const data of fixture.providers) {
        expect(data.readings.map(({ model }) => model)).toEqual(
          providerSchema.parse(JSON.parse(read(`v3/readings/${data.provider}.json`))).data.readings.map(({ model }) => model),
        );
      }
    }
  });

  it.each(fixture.cases)("evaluates $id", (vector) => {
    const { provider, reading, generatedAt } = findFixture(vector);
    const facts = normalizeFacts(vector.facts);
    for (const [name, value] of Object.entries(vector.facts)) {
      expect(Facts.keyof().safeParse(name).success).toBe(true);
      if (value !== null) expect(facts[name as keyof typeof facts]).toEqual(value);
    }
    if (vector.body) expect(facts).toMatchObject(observeCacheBody(provider, reading, facts, vector.body, vector.block));
    if (vector.observation && vector.observed_attempt && vector.answer) {
      const attempt = observeClaudeAnswer(vector.observed_attempt, vector.observation);
      expect(AnsweredAttempt.safeParse(attempt).success).toBe(true);
      expect(settleClaudeWrite(provider, reading, facts, generatedAt, vector.answer, attempt, vector.total ?? null)).toMatchObject(vector.expect);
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
      const rows = (reading.price?.text ?? []).filter(({ when }) => when.service_tier === "ultrafast");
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
    const { provider, reading, generatedAt } = findFixture(vector);
    const attempt = observeClaudeAnswer(vector.observed_attempt!, { ...vector.observation!, credential_attributed: false });
    const settled = (change: Partial<Attempt>, total: number | null) => settleClaudeWrite(provider, reading, vector.facts, generatedAt, vector.answer!, { ...attempt, ...change }, total);
    expect(settled({ write_tokens: { "5m": 0, "1h": 0 }, block_ttls: null }, null)).toMatchObject({ settled_mode: null, write_usd: 0 });
    expect(settled({ write_tokens: { "5m": 0, "1h": null }, block_ttls: null }, null)).toMatchObject({ settled_mode: null, write_usd: null });
    expect(settled({ account: "different" }, 100000).write_usd).toBeNull();
  });
});

it("validates every emitted v3 provider shard, derived Pi pairs, promotional flags, retention.default: null, and planning.json", () => {
  const catalog = JSON.parse(read("site/api.json")) as Catalog;
  const files = readdirSync(join(published, "v3/readings")).map((file) => file.slice(0, -5)).sort();
  expect(files).toEqual(meta.directory.providers);
  let entries = 0;
  let listingOnly = 0;
  let subscriptions = 0;
  let unknownEquivalent = 0;
  let promotionalCount = 0;
  let conditionsCount = 0;
  let explicitNullRetentionDefault = 0;
  const listings = new Set((JSON.parse(read("site/data/listings.json")) as Listing[]).map(({ provider }) => provider));
  const snapshot = Snapshot.parse({ contract_version: meta.contract_version, dataset_version: meta.dataset_version, generated_at: meta.generated_at });
  const all = new Map(files.map((file) => {
    const result = providerSchema.parse(JSON.parse(read(`v3/readings/${file}.json`)));
    expect(result.meta).toEqual(snapshot);
    expect(file).toBe(result.data.provider);
    return [result.data.provider, result.data] as const;
  }));
  const piByRef = derivePiPairs(all.values(), meta.directory.pi_routes);
  const pi = new Map(meta.directory.pi_routes.map((way) => [way.pi_provider, way]));
  const pairs = new Map<string, Set<boolean>>();

  for (const [provider, data] of all) {
    const listing = listings.has(provider) ? JSON.parse(read(`site/data/listings/${provider}.json`)) as Listing : null;
    const entriesByModel = new Map(data.readings.map((row) => [row.model, row]));
    expect(entriesByModel.size, provider).toBe(data.readings.length);
    if (listing?.models) {
      expect(data.readings.map((row) => row.model)).toEqual(listing.models.map((item) => {
        const linked = item.entry?.provider === provider && !entriesByModel.get(item.entry.model)?.listing_only;
        return linked ? item.entry!.model : item.id;
      }));
    }
    for (const row of data.readings) {
      const ref = `${provider}/${row.model}`;
      const derived = piByRef.get(ref) ?? [];
      for (const pair of derived) {
        expect(pi.get(pair.provider)?.[pair.sign_in]).toContain(provider);
        const tuple = JSON.stringify(pair);
        const kinds = pairs.get(tuple) ?? new Set<boolean>();
        kinds.add(!row.listing_only);
        pairs.set(tuple, kinds);
      }
      if (row.price?.promotional) promotionalCount++;
      if (row.price?.conditions?.length) conditionsCount++;
      if (row.cache?.retention?.default === null) explicitNullRetentionDefault++;
      if (row.listing_only) {
        listingOnly++;
        expect(row.price?.text ?? []).toEqual([]);
        continue;
      }
      entries++;
      const model = catalog[provider]!.models[row.model]!;
      const x = ext(model);
      const cache = expandCache(row.cache);
      const profiles = Object.keys(cache.profiles);
      for (const id of [cache.short_profile, cache.long_profile, ...cache.regimes.map(({ value }) => value)]) {
        if (id !== null) expect(profiles).toContain(id);
      }
      if (!row.apis?.length) {
        const result = readingRegistration(row, null);
        expect([result.effort_updates, result.effort_default]).toEqual([null, null]);
        if (result.effort_levels?.length) {
          expect(piInput(result.input_kinds).every((kind) => kind === "image" || kind === "text")).toBe(true);
        }
      }
      const reference = row.price?.reference;
      const facts = {
        at: snapshot.generated_at,
        api: row.apis?.[0] ?? null,
        region: "global",
        service_tier: "standard",
        batch: false,
        input_tokens: 0,
        cache_hint: "none",
        billing_mode: "included",
      };
      const evaluated = evaluateReading(row, facts, snapshot.generated_at);
      expect(evaluated.price.every((value) => value === null || (Number.isFinite(value) && value >= 0))).toBe(true);
      if (row.access !== "subscription") {
        expect(reference).toBeUndefined();
        continue;
      }
      subscriptions++;
      expect(reference).toBeDefined();
      expect(evaluated.billing).toBe(x.pricing.billing === "per_use" ? "per_use" : "included");
      if (reference?.status === "known") {
        const slash = reference.ref.indexOf("/");
        const twin = all.get(reference.ref.slice(0, slash))?.readings.find(({ model: m }) => m === reference.ref.slice(slash + 1));
        expect(twin).toBeDefined();
        expect(twin!.listing_only).toBeUndefined();
        expect(twin!.access).toBe("api");
        expect(twin!.price?.reference).toBeUndefined();
      }
      if (x.pricing.billing === "not_applicable") {
        unknownEquivalent++;
        expect(reference).toMatchObject({ status: "unknown", reason: expect.any(String) });
        expect(evaluated.price).toEqual([null, null, null, null]);
      }
    }
  }

  for (const kind of pairs.values()) expect(kind.size).toBe(1);
  expect(entries).toBe(meta.counts.entries);
  expect(listingOnly).toBeGreaterThan(0);
  expect(subscriptions).toBeGreaterThan(0);
  expect(unknownEquivalent).toBeGreaterThan(0);
  expect(promotionalCount).toBe(7);
  expect(conditionsCount).toBeGreaterThanOrEqual(30);
  expect(explicitNullRetentionDefault).toBe(6);

  expect(piInput(["image/jpeg", "application/pdf", "TEXT/CSV", "image", "audio"])).toEqual(["image", "text"]);
  const codex = all.get("openai-codex")!.readings.find(({ model }) => model === "gpt-6-astra")!;
  expect(piByRef.get(`openai-codex/${codex.model}`)).toContainEqual({ provider: "openai-codex", sign_in: "login", model: codex.model });
  const kimi = all.get("moonshotai")!.readings.find(({ model }) => model === "kimi-k3.1-pro")!;
  const options = expandCache(kimi.cache).retention_options.filter(({ profile }) => profile === "1h");
  expect(options.filter(({ when }) => match(when ?? {}, { api: "responses" }) === true).map(({ settings }) => settings.map(({ path }) => path)))
    .toEqual([["/prompt_cache_options/mode", "/prompt_cache_options/ttl"]]);

  // Verify single atomic planning.json matches snapshot and carries comparisons.
  const planning = PlanningResponse.parse(JSON.parse(read("v3/planning.json")));
  expect(planning.meta).toEqual(snapshot);
  expect(planning.data.providers).toHaveLength(meta.directory.providers.length);
  const astraPlan = planning.data.providers.find((p) => p.provider === "openai")?.entries.find((e) => e.model === "gpt-6.2-astra");
  // Pi's catalog is not imported: a comparison holds no Pi field.
  expect(astraPlan?.window).toEqual({
    documented: 922000, status: "not_contradicted",
  });
  expect(astraPlan?.cache).toEqual({
    documented: 1800, status: "not_contradicted",
  });
});

describe("v3 publisher projection invariant halts", () => {
  const baseInternal = (): InternalReadingJSON => ({
    provider: "acme",
    model: "m1",
    name: "M1",
    canonical_id: null,
    type: "chat",
    family: null,
    release_date: null,
    access: "api",
    entry: true,
    limits: { context: 100000, input_cap: null, input_window: 100000, max_output: 8000 },
    limit_notes: {
      input_window: { source: "models.dev", date: "2026-12-01", at_least: false, reason: null },
      max_output: { source: "models.dev", date: "2026-12-01", at_least: false, reason: null },
    },
    modalities: { input: ["text"], output: ["text"] },
    effort_levels: null,
    recommended_api: null,
    apis: {},
    controls: {
      "cache.retention": { support: "unknown", default: [], options: null },
      service_tier: { support: "unknown", default: [], options: null },
    },
    pricing: {
      rates: { text: [{ when: {}, value: { input: 1, output: 2, cache_read: null, cache_write: {} } }], other: [], withheld: [] },
      billing: [{ when: {}, value: "per_use" }],
      reference: null,
      stamp: { source: "models.dev", date: "2026-12-01" },
      conditions: [],
      promotional: false,
    },
    cache: { support: "unknown", short_profile: null, long_profile: null, profiles: {}, regimes: [] },
    source_conflicts: [],
    client_drift: [],
    offers: [{
      id: "m1",
      entry: { provider: "acme", model: "m1" },
      name: "M1",
      owner: null,
      canonical: null,
      released: null,
      context_window: null,
      max_input: null,
      max_output: null,
      aliases: [],
      variants: [],
      input_modalities: null,
      output_modalities: null,
      reasoning: null,
      web_search: null,
      plans: [],
      hidden: false,
      removed_on: null,
      position: 0,
      limit_stamps: { input_window: { source: null, date: null }, max_output: { source: null, date: null } }, listed_by: ["listed"],
    }],
    pi: [],
    comparison: {
      input_window: { documented: null, status: null },
      max_output: { documented: null, status: "unavailable" },
    },
  });

  it("halts loudly on every eliminated v2 carry-over invariant violation", () => {
    expect(() => projectReading(baseInternal())).not.toThrow();

    const noOffers = baseInternal();
    noOffers.offers = [];
    expect(() => projectReading(noOffers)).toThrow(/offers\.length !== 1/);

    const withAlias = baseInternal();
    withAlias.offers[0]!.aliases = ["m1-alias"];
    expect(() => projectReading(withAlias)).toThrow(/offer\.aliases non-empty/);

    // Non-null offer.removed_on does NOT halt projection: omitted from public Reading, preserved in buildPlanning.
    const withRemoved = baseInternal();
    withRemoved.offers[0]!.removed_on = "2026-12-10";
    const projectedRemoved = projectReading(withRemoved);
    expect("removed_on" in projectedRemoved).toBe(false);
    const plannedRemoved = buildPlanning(
      { contract_version: 3, dataset_version: "test", generated_at: "2026-12-16T00:00:00Z" },
      [{ provider: "acme", listing: { basis: "models.dev", listed_at: "2026-12-01" }, readings: [withRemoved] }],
    );
    expect(plannedRemoved.data.providers[0]!.listing[0]!.removed_on).toBe("2026-12-10");

    // Implicit cache with unsupported cache.retention control cleanly omits cache.retention; invalid options/default halt.
    const unsupportedRetention = baseInternal();
    unsupportedRetention.cache = {
      support: "yes",
      short_profile: "implicit",
      long_profile: null,
      profiles: {
        implicit: {
          retention_s: null,
          rely_on_s: null,
          evaluation_count: 0,
          stamp: { source: null, date: null },
          documented: { documented: null, status: null },
          measured_with: [],
          hit_rate_inside: null,
          through: {},
          checks: [],
        },
      },
      regimes: [{ when: {}, value: "implicit" }],
    };
    unsupportedRetention.controls["cache.retention"] = { support: "unsupported", default: [], options: [] };
    expect(projectReading(unsupportedRetention).cache).toEqual({ support: "yes" });
    const badUnsupportedDefault = structuredClone(unsupportedRetention);
    badUnsupportedDefault.controls["cache.retention"].default = [{ when: {}, value: "implicit" }];
    expect(() => projectReading(badUnsupportedDefault)).toThrow(/retention default without supported retention/);
    const badUnsupportedOptions = structuredClone(unsupportedRetention);
    badUnsupportedOptions.controls["cache.retention"].options = [{ value: "5m", profile: "5m", when: {}, settings: [] }];
    expect(() => projectReading(badUnsupportedOptions)).toThrow(/retention support without options/);

    const withMaxAtLeast = baseInternal();
    withMaxAtLeast.limit_notes.max_output.at_least = true;
    expect(() => projectReading(withMaxAtLeast)).toThrow(/max_output with at_least/);

    const offersWithoutListing: InternalProviderReadingsJSON = { provider: "acme", listing: null, readings: [baseInternal()] };
    expect(() => projectProviderReadings(offersWithoutListing)).toThrow(/offers present without listing/);
    const unlistedInListedShard: InternalProviderReadingsJSON = {
      provider: "acme",
      listing: { basis: "models.dev", listed_at: "2026-12-01" },
      readings: [noOffers],
    };
    expect(() => projectProviderReadings(unlistedInListedShard)).toThrow(/offers\.length !== 1/);

    const mismatchInternal: InternalProviderReadingsJSON = {
      provider: "acme",
      listing: { basis: "models.dev", listed_at: "2026-12-01" },
      readings: [{ ...baseInternal(), pi: [{ provider: "pi-acme", sign_in: "api_key", model: "different-id" }] }],
    };
    const projected = projectProviderReadings(mismatchInternal);
    expect(() => assertPiParity([mismatchInternal], [projected], [{ pi_provider: "pi-acme", api_key: ["acme"], login: null }])).toThrow(/Pi derivation mismatch/);
  });

  it("halts on a request block that breaks its invariants, and orders the blocks by the reading's APIs", () => {
    const withRequest = (request: InternalReadingJSON["request"], apis?: string[]): InternalReadingJSON => {
      const reading = { ...baseInternal(), request };
      if (apis) {
        reading.recommended_api = apis[0]!;
        reading.apis = Object.fromEntries(apis.map((api) => [api, { effort_default: null, effort_updates: null, effort_levels: null, cache: { implicit: null, explicit: null } }])) as unknown as InternalReadingJSON["apis"];
      }
      return reading;
    };
    const block = { source: "models.dev" as const, temperature: true };
    // A listing-only reading has no APIs: its blocks are ordered by name.
    expect(Object.keys(projectReading(withRequest({ responses: block, messages: block })).request!)).toEqual(["messages", "responses"]);
    expect(Object.keys(projectReading(withRequest({ messages: block, responses: block }, ["responses", "messages"])).request!)).toEqual(["responses", "messages"]);
    expect(projectReading(withRequest(undefined))).not.toHaveProperty("request");
    expect(() => projectReading(withRequest({}))).toThrow(/empty request/);
    expect(() => projectReading(withRequest({ messages: block }, ["responses"]))).toThrow(/request API not among apis/);
    expect(() => projectReading(withRequest({ messages: { ...block, source: "pi.dev" as never } }))).toThrow(/request source pi\.dev, listing or litellm/);
    expect(() => projectReading(withRequest({ messages: { ...block, sources: { temperature: "listing" as never } } }))).toThrow(/request source pi\.dev, listing or litellm/);
    expect(() => projectReading(withRequest({ messages: { ...block, source: "litellm" as never } }))).toThrow(/request source pi\.dev, listing or litellm/);
    expect(() => projectReading(withRequest({ messages: { ...block, sources: { temperature: "litellm" as never } } }))).toThrow(/request source pi\.dev, listing or litellm/);
    expect(() => projectReading(withRequest({ messages: { ...block, sources: { temperature: "models.dev" } } }))).toThrow(/names a fact it need not/);
    expect(() => projectReading(withRequest({ messages: { ...block, sources: { tools_strict: "provider-docs" } } }))).toThrow(/names a fact it need not/);
    expect(() => projectReading(withRequest({ messages: { ...block, sources: {} } }))).toThrow(/empty request sources/);
    expect(() => projectReading(withRequest({ messages: { ...block, thinking_types: {} } }))).toThrow(/empty thinking_types/);
    // A withheld thinking_types is a value: null passes.
    expect(projectReading(withRequest({ messages: { ...block, thinking_types: null } })).request!.messages!.thinking_types).toBeNull();
  });

  it("projects model-wide effort_levels across per-API narrowing and wire tokens without leakage, and halts on guard violations", () => {
    const emptyCache = {
      implicit: { supported: null, min_tokens: null, max_breakpoints: null, targets: null },
      explicit: { supported: null, min_tokens: null, max_breakpoints: null, targets: null },
    };
    const apiSpec = (
      effort_levels: string[] | null,
      effort_default: string | null = null,
    ): InternalReadingJSON["apis"][string] => ({
      effort_default,
      effort_updates: null,
      effort_levels,
      cache: emptyCache,
    });
    const withEffort = (opts: {
      modelLevels: string[] | null;
      listingLevels?: string[] | null;
      listingSupported?: boolean;
      recommendedApi?: string | null;
      apis?: Record<string, InternalReadingJSON["apis"][string]>;
    }): InternalReadingJSON => {
      const reading = baseInternal();
      reading.effort_levels = opts.modelLevels;
      reading.recommended_api = opts.recommendedApi ?? null;
      reading.apis = opts.apis ?? {};
      if (opts.listingLevels !== undefined || opts.listingSupported !== undefined) {
        reading.offers[0]!.reasoning = {
          supported: opts.listingSupported ?? true,
          levels: opts.listingLevels ?? null,
          budget_min: null,
          budget_max: null,
          can_disable: null,
          dynamic: null,
          disable_with: null,
        };
      }
      return reading;
    };

    const full = ["low", "medium", "high", "xhigh", "max"];
    const narrowed = ["low", "medium", "high", "xhigh"];
    const withWireDisabled = [...full, "disabled"];

    // 1. Secondary API narrower than model (chat-completions omits "max"): projects model-wide list.
    const multiNarrow = projectReading(withEffort({
      modelLevels: full,
      listingLevels: full,
      recommendedApi: "responses",
      apis: {
        responses: apiSpec(full, "medium"),
        "chat-completions": apiSpec(narrowed, "medium"),
      },
    }));
    expect(multiNarrow.effort_levels).toEqual(full);
    expect(multiNarrow.effort_default).toBe("medium");

    // 2. API-only wire token ("disabled") on responses does NOT leak into Reading.effort_levels (both multi-API and single-API).
    const wireCases: InternalReadingJSON["apis"][] = [
      { responses: apiSpec(withWireDisabled), "chat-completions": apiSpec(narrowed) },
      { responses: apiSpec(withWireDisabled) },
    ];
    for (const apis of wireCases) {
      const projected = projectReading(withEffort({
        modelLevels: full,
        listingLevels: full,
        recommendedApi: "responses",
        apis,
      }));
      expect(projected.effort_levels).toEqual(full);
      expect(projected.effort_levels).not.toContain("disabled");
    }

    // 3. When root effort_levels is null, falls back to recommended_api, then listing.
    expect(projectReading(withEffort({
      modelLevels: null,
      recommendedApi: "responses",
      apis: { responses: apiSpec(["low", "high"]), "chat-completions": apiSpec(["low"]) },
    })).effort_levels).toEqual(["low", "high"]);
    expect(projectReading(withEffort({
      modelLevels: null,
      listingLevels: ["low", "high"],
      recommendedApi: "responses",
      apis: { responses: apiSpec(null) },
    })).effort_levels).toEqual(["low", "high"]);

    // 4. Empty model-wide effort_levels (reasoning unsupported) matches empty recommended_api and halts if recommended_api diverges.
    expect(projectReading(withEffort({
      modelLevels: [],
      listingLevels: null,
      listingSupported: false,
      recommendedApi: "responses",
      apis: { responses: apiSpec([]) },
    })).effort_levels).toEqual([]);
    expect(() => projectReading(withEffort({
      modelLevels: [],
      recommendedApi: "responses",
      apis: { responses: apiSpec(["low"]) },
    }))).toThrow(/recommended_api effort_levels diverges from model/);

    // 5. Halt on per-API effort_default divergence.
    expect(() => projectReading(withEffort({
      modelLevels: full,
      listingLevels: full,
      recommendedApi: "responses",
      apis: {
        responses: apiSpec(full, "medium"),
        "chat-completions": apiSpec(narrowed, "high"),
      },
    }))).toThrow(/per-API effort_default divergence/);

    // 6. Halt on recommended_api dropping a model-wide level (or missing effort_levels).
    expect(() => projectReading(withEffort({
      modelLevels: full,
      listingLevels: full,
      recommendedApi: "responses",
      apis: {
        responses: apiSpec(narrowed),
        "chat-completions": apiSpec(full),
      },
    }))).toThrow(/recommended_api effort_levels narrower than model/);
    expect(() => projectReading(withEffort({
      modelLevels: full,
      listingLevels: full,
      recommendedApi: "responses",
      apis: { responses: apiSpec(null) },
    }))).toThrow(/recommended_api effort_levels narrower than model/);

    // 7. Halt on listing-vs-model effort_levels mismatch (with APIs, without APIs, and root-null listing mismatch).
    expect(() => projectReading(withEffort({
      modelLevels: full,
      listingLevels: narrowed,
      recommendedApi: "responses",
      apis: { responses: apiSpec(full) },
    }))).toThrow(/listing effort_levels divergence/);
    expect(() => projectReading(withEffort({
      modelLevels: full,
      listingLevels: narrowed,
    }))).toThrow(/listing effort_levels divergence/);
    expect(() => projectReading(withEffort({
      modelLevels: null,
      listingLevels: narrowed,
      recommendedApi: "responses",
      apis: { responses: apiSpec(full) },
    }))).toThrow(/listing effort_levels divergence/);

    // 8. End-to-end entryBuilder -> projectReading wiring: root capabilities.reasoning populates model-wide effort_levels
    // while per-API capabilities stay internal on InternalEntry.apis.
    const upstream: UpstreamCatalog = {
      acme: {
        id: "acme",
        name: "Acme",
        models: {
          astra: {
            id: "astra",
            name: "Astra",
            recommended_api: "responses",
            capabilities: { reasoning: { supported: true, effort: full } },
            api: {
              responses: { capabilities: { reasoning: { supported: true, effort: withWireDisabled } } },
              "chat-completions": { capabilities: { reasoning: { supported: true, effort: narrowed } } },
            },
          },
        },
      },
    };
    const resolved = resolve({
      upstream,
      additions: [],
      overrides: [],
      access: { default: "api", default_basis: "test", patterns: [], providers: {} },
      routes: {},
      upstreamDate: "2026-12-21",
    });
    const built = entryBuilder(resolved.catalog, { contract_version: 3, dataset_version: "test", generated_at: "2026-12-21T00:00:00Z" })({
      provider: "acme",
      model: resolved.catalog.acme!.models.astra!,
      listing: null,
    }).data;
    expect(built.effort_levels).toEqual(full);
    expect(built.apis.responses!.effort_levels).toEqual(withWireDisabled);
    expect(built.apis["chat-completions"]!.effort_levels).toEqual(narrowed);
    const projectedEndToEnd = projectReading({ ...built, entry: true, offers: [] }, false);
    expect(projectedEndToEnd.effort_levels).toEqual(full);
    expect(projectedEndToEnd.effort_levels).not.toContain("disabled");
  });
});

it("serves v3 readings, planning, metadata, and byte-identical examples through the Worker", async () => {
  const bundle = bundleData(published);
  const worker = siteWorker(() => bundle, readingDirectory(metaText));
  const fetched: string[] = [];
  let miss = false;
  const assets = `/data/v3/${v3Generation(meta)}/`;
  const send = (path: string, init?: RequestInit) => worker.fetch(new Request(`https://providers.dev${path}`, init), { ASSETS: {
    async fetch(input) {
      const url = new URL(input instanceof Request ? input.url : input);
      fetched.push(url.pathname);
      if (miss || !url.pathname.startsWith("/data/v3/")) return new Response(null, { status: 404 });
      return new Response(read(url.pathname.replace(assets, "/data/v3/").replace("/data/", "")));
    },
  } });
  const path = "/api/v3/readings/openai";
  const response = await send(path);
  expect(response.status).toBe(200);
  expect(fetched).toEqual([`${assets}readings/openai.json`]);
  expect(await response.text()).toEqual(read("v3/readings/openai.json"));
  const etag = response.headers.get("ETag")!;
  const head = await send(path, { method: "HEAD" });
  expect(head.status).toBe(200);
  expect(head.headers.get("ETag")).toBe(etag);
  expect(await head.text()).toBe("");
  expect((await send(path, { headers: { "If-None-Match": `W/${etag}` } })).status).toBe(304);
  expect((await send(`${path}?expand=evidence`)).status).toBe(400);
  expect((await send(path, { method: "POST" })).status).toBe(405);
  expect((await send("/api/v3/readings/no-such-provider")).status).toBe(404);
  expect((await send("/api/v3/readings/openai%2Fcodex")).status).toBe(404);
  expect((await send("/data/v3/readings/openai.json")).status).toBe(404);
  expect((await send("/api/v2/readings/openai")).status).toBe(404);
  expect(await (await send("/api/v3/meta")).text()).toBe(metaText);
  expect(await (await send("/api/v3/planning")).text()).toBe(read("v3/planning.json"));
  expect(await (await send("/api/v3/examples.json")).text()).toBe(fixtureFile);
  miss = true;
  expect((await send(path, { headers: { "If-None-Match": "*" } })).status).toBe(503);
});
