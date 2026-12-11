import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bundleData } from "../scripts/lib/bundle-files.ts";
import { responseValidators, validateV2Openapi, type V2Document } from "../scripts/lib/openapi-v2.ts";
import { cacheLifetime, cacheResult, documentedCaching, staleReplacement, type CacheEvaluation, type CacheProof, type EvaluationTools } from "../src/core/cache.ts";
import { MeasuredLimitSchema } from "../src/core/contract.ts";
import { SITE } from "../src/core/crawl.ts";
import { resolve } from "../src/core/resolve.ts";
import type { EntryAccess } from "../src/core/safe.ts";
import { ext, ObservedFile, type Catalog, type MeasuredLimit, type ObservedFile as ObservedFileType } from "../src/core/schema.ts";
import { readingDirectory } from "../src/core/v2/api.ts";
import { cacheOf } from "../src/core/v2/cache.ts";
import { Entry, Evaluations, Examples, One, Profile } from "../src/core/v2/contract.ts";
import { evaluationsOf } from "../src/core/v2/entries.ts";
import { openapi, OPENAPI_BUDGET } from "../src/core/v2/openapi.ts";
import { V2_PATHS, v2Generation } from "../src/core/v2/routes.ts";
import { siteWorker } from "../worker/app.ts";
import { COUNTING_RULES, NO_CACHE, ROOT, countedEvaluation, extensionOf, observedRun } from "./helpers.ts";

const EMPTY_TOOLS: EvaluationTools = {
  probe: null,
  client: null,
  pi: null,
  pi_extension: null,
  pi_provimux: null,
  provimux: null,
  cliproxyapi: null,
  transport: null,
  cache_warming: null,
};

function makeRun(id: string, more: Partial<CacheEvaluation> = {}): CacheEvaluation {
  return countedEvaluation({
    id,
    route: "lab-api",
    route_label: "Lab API key",
    client: "pi",
    client_label: "Pi, straight to the provider",
    client_kind: "direct",
    date: "2026-12-05",
    request_settings: {},
    retention_profile: "short",
    parameter: null,
    value: null,
    asked_by: null,
    results: [cacheResult("control", 0, 1, 1), cacheResult("timed", 300, 4, 4), cacheResult("timed", 600, 0, 4)],
    late_excluded: null,
    note: null,
    source: `https://example.com/results/${id}.json`,
    tools: EMPTY_TOOLS,
    ...more,
  });
}

const SAMPLE_LIMIT: MeasuredLimit = {
  route: "lab-api",
  route_label: "Lab API key",
  client: "pi",
  client_label: "Pi, straight to the provider",
  client_kind: "direct",
  context: 200000,
  output: 64000,
  input_accepted: 199000,
  input_refused: 201000,
  input_read: null,
  output_accepted: 64000,
  note: null,
  date: "2026-12-05",
  source: "https://example.com/limits/1.json",
};

const published = join(ROOT, "data/published");
const dist = join(ROOT, "dist");
const readV2 = (file: string): string => readFileSync(join(published, "v2", file), "utf8");
const v2Doc = JSON.parse(readV2("openapi.json")) as V2Document;
const v2Meta = JSON.parse(readV2("meta.json")) as { dataset_version: string };
const pin = "be096f7f658800d1";
const observed = ObservedFile.parse(JSON.parse(readFileSync(join(ROOT, "data/sources/observed.json"), "utf8")));

function makeWorker() {
  const bundle = bundleData(published);
  const directory = readingDirectory(readV2("meta.json"), readV2("index.json"));
  const worker = siteWorker(() => bundle, directory);
  const generation = `/data/v2/${v2Generation(bundle.meta)}/`;
  const ask = (path: string) =>
    worker.fetch(new Request(new URL(path, SITE)), {
      ASSETS: {
        async fetch(input) {
          const { pathname } = new URL(input instanceof Request ? input.url : input);
          const file = pathname.startsWith(generation)
            ? join(published, "v2", pathname.slice(generation.length))
            : pathname === "/data/v2/examples.json"
              ? join(published, "v2/examples.json")
              : join(published, "site", pathname);
          return existsSync(file) ? new Response(readFileSync(file)) : new Response(null, { status: 404 });
        },
      },
    });
  return { ask };
}

describe("v2 cache proof projection (API 2.2.0)", () => {
  it("extracts superseding run IDs from stale reasons via staleReplacement", () => {
    expect(staleReplacement(undefined)).toBeNull();
    expect(staleReplacement([])).toBeNull();
    expect(staleReplacement(["before_2026-11-24: measured on 2026-11-11"])).toBeNull();
    expect(staleReplacement(["stale: measured on 2026-11-11, before 2026-11-24"])).toBeNull();
    expect(staleReplacement(["stale: measured on 2026-11-11, before 2026-11-24; parity-2026-12-02-codex/luna-gw replaces it"])).toBe("parity-2026-12-02-codex/luna-gw");
    expect(staleReplacement(["client_missing: no run through pi meets the bar", "stale: older gateway; batch/newer-run replaces it  "])).toBe("batch/newer-run");
  });

  it("projects met: true, client_missing, stale/replaced_by, not_applicable, and present/null prompt_tokens", () => {
    const piClient = { client: "pi", client_label: "Pi, straight to the provider" };
    const gwClient = { client: "agent+cliproxyapi", client_label: "Pi with pi-provimux, through Provimux" };
    const cliClient = { client: "devin-cli", client_label: "The Devin CLI" };

    const metRun = makeRun("batch/met-short", {
      prompt_tokens: 24000,
      proof: { met: true, reasons: [] },
    });
    const missingClientRun = makeRun("batch/missing-long", {
      retention_profile: "long",
      parameter: "cache_control.ttl",
      value: "1h",
      prompt_tokens: null,
      proof: { met: false, reasons: ["client_missing: no run through pi+cliproxyapi meets the bar"] },
    });
    const staleParsedRun = makeRun("batch/stale-parsed", {
      date: "2026-11-11",
      prompt_tokens: 11651,
      proof: { met: false, reasons: ["stale: measured on 2026-11-11, before 2026-11-24; batch/met-short replaces it"] },
    });
    const staleMappedRun = makeRun("batch/stale-mapped", {
      date: "2026-11-12",
      prompt_tokens: null,
      proof: { met: false, reasons: ["stale: superseded without inline id"] },
    });

    const proofMap = new Map<CacheEvaluation, CacheProof>([
      [metRun, { met: true, clients_present: [piClient, gwClient], clients_missing: [], not_applicable: [], reasons: [] }],
      [missingClientRun, { met: false, clients_present: [piClient], clients_missing: [gwClient], not_applicable: [{ ...cliClient, why: "reports no cached tokens" }], reasons: missingClientRun.proof!.reasons }],
      [staleParsedRun, { met: false, clients_present: [piClient, gwClient], clients_missing: [], not_applicable: [], reasons: staleParsedRun.proof!.reasons }],
      [staleMappedRun, { met: false, clients_present: [piClient, gwClient], clients_missing: [], not_applicable: [], reasons: staleMappedRun.proof!.reasons }],
    ]);
    const runs = [metRun, missingClientRun, staleParsedRun, staleMappedRun];
    const lifetime = cacheLifetime(documentedCaching({}), runs, () => ({ source: "models.dev", date: "2026-12-01" }), "api", (run) => proofMap.get(run) ?? null);
    const x = extensionOf({
      cache: { ...NO_CACHE, evaluations: runs, lifetime },
      limits: { measured: [SAMPLE_LIMIT], from_measurement: [], input_window: extensionOf().limits.input_window },
    });

    const result = evaluationsOf(x, new Map([["batch/stale-mapped", "batch/from-observed-field"]]));
    const byId = new Map(result.cache.map((run) => [run.id, run]));

    expect(byId.get("batch/met-short")).toMatchObject({ prompt_tokens: 24000, proof: { met: true, reasons: [] }, replaced_by: null });
    expect(byId.get("batch/missing-long")).toMatchObject({
      prompt_tokens: null,
      proof: { met: false, reasons: ["client_missing: no run through pi+cliproxyapi meets the bar"] },
      replaced_by: null,
    });
    expect(byId.get("batch/stale-parsed")!.replaced_by).toBe("batch/met-short");
    expect(byId.get("batch/stale-mapped")!.replaced_by).toBe("batch/from-observed-field");

    expect(result.cache_proofs).toHaveLength(2);
    expect(result.cache_proofs[0]).toMatchObject({
      retention_profile: "short",
      value: null,
      met: true,
      met_by: ["batch/met-short"],
      clients_present: [piClient, gwClient],
      clients_missing: [],
      not_applicable: [],
    });
    expect(result.cache_proofs[1]).toMatchObject({
      retention_profile: "long",
      parameter: "cache_control.ttl",
      value: "1h",
      met: false,
      met_by: [],
      clients_present: [piClient],
      clients_missing: [gwClient],
      not_applicable: [{ ...cliClient, why: "reports no cached tokens" }],
      evaluation_ids: ["batch/missing-long"],
    });
    for (const proof of result.cache_proofs) expect(proof).not.toHaveProperty("reasons");

    // Limits never carry proof, and strict schema rejects it.
    expect(result.limits).toHaveLength(1);
    expect(result.limits[0]).not.toHaveProperty("proof");
    expect(MeasuredLimitSchema.safeParse({ ...SAMPLE_LIMIT, proof: { met: true, reasons: [] } }).success).toBe(false);
    expect(Evaluations.safeParse({ ...result, limits: [{ ...SAMPLE_LIMIT, proof: { met: true, reasons: [] } }] }).success).toBe(false);
  });

  it("handles a measurements file without proof cleanly (null per-run proof, empty cache_proofs, null replaced_by)", () => {
    const file: ObservedFileType = {
      schema: 1,
      repository: "https://github.com/example/probe",
      routes: { "lab-api": "Lab API key" },
      clients: { pi: { label: "Pi, straight to the provider", kind: "direct" } },
      counting_rules: COUNTING_RULES,
      cache: [
        observedRun({
          id: "bare/run-1",
          route: "lab-api",
          model: "model-a",
          client: "pi",
          date: "2026-12-01",
          control: { warm: 1, total: 1 },
          checks: [{ age_s: 300, warm: 2, total: 2 }, { age_s: 600, warm: 0, total: 2 }],
          source: "results/bare.json",
        }),
      ],
      limits: [],
      known: [],
    };
    const { catalog } = resolve({
      upstream: { lab: { id: "lab", name: "Lab", models: { "model-a": { id: "model-a", name: "Model A" } } } },
      additions: [],
      overrides: [],
      access: { default: "api", default_basis: "API key", patterns: [], providers: {} },
      routes: { "lab-api": { provider: "lab" } },
      upstreamDate: "2026-12-01",
      labels: { clients: { pi: { id: "pi", label: "Pi, straight to the provider", kind: "direct" } }, omit_note_parts_mentioning: [] },
      observed: file,
    });
    const out = evaluationsOf(ext(catalog.lab!.models["model-a"]!));
    expect(out.cache_proofs).toEqual([]);
    expect(out.cache).toHaveLength(1);
    expect(out.cache[0]!.prompt_tokens).toBeNull();
    expect(out.cache[0]!.proof).toBeNull();
    expect(out.cache[0]!.replaced_by).toBeNull();
  });
});

describe("v2 cache profile on the pooled lifetime (API 2.3.0)", () => {
  const WINDOW = "https://example.com/results/window.json";
  /** The implicit profile cacheOf gives an entry with these runs, checked against the strict Profile schema. */
  function implicitProfile(runs: CacheEvaluation[], access: EntryAccess) {
    const lifetime = cacheLifetime(documentedCaching({}), runs, () => ({ source: "models.dev", date: "2026-12-01" }), access);
    const x = extensionOf({ access, cache: { ...NO_CACHE, documented: { ...NO_CACHE.documented, support: "supported" }, evaluations: runs, lifetime } });
    const profile = cacheOf("lab", "model-a", x, ["responses"], "2026-12-11T00:00:00Z").cache.profiles.implicit!;
    expect(Object.hasOwn(profile, "hit_rate_inside")).toBe(true);
    return Profile.parse(profile);
  }
  const own = (id: string, more: Partial<CacheEvaluation>) =>
    makeRun(id, { client: "codex", client_label: "The Codex CLI", client_kind: "own_client", prompt_tokens: 24000, ...more });
  const gateway = (id: string, more: Partial<CacheEvaluation>) =>
    makeRun(id, { client: "gw", client_label: "Pi through a gateway", client_kind: "proxy", prompt_tokens: 24000, ...more });
  const ladder = (...ages: [number, number, number][]) => [cacheResult("control", 0, 1, 1), ...ages.map(([age, hits, checks]) => cacheResult("timed", age, hits, checks))];

  it("rests rely_on_s, hit_rate_inside, stamp and measured_with on the binding pool, across clients", () => {
    // Each run alone holds 300 s (a miss at 600 s); pooled, 600 s has 18 of 20 (0.9) and 0 to 600 s 40 of 42 (0.9524).
    const runs = [
      own("w/own", { source: WINDOW, results: ladder([300, 10, 10], [600, 9, 10], [900, 2, 10]) }),
      makeRun("w/pi", { source: WINDOW, prompt_tokens: 24000, results: ladder([300, 10, 10], [600, 9, 10], [900, 3, 10]) }),
      gateway("old/gw", { date: "2026-11-10", prompt_tokens: null, results: ladder([300, 4, 4], [600, 4, 4], [900, 4, 4], [1200, 0, 4]) }),
    ];
    expect(runs.map((run) => run.lifetime_s)).toEqual([300, 300, 900]);
    const profile = implicitProfile(runs, "subscription");
    expect(profile).toMatchObject({
      rely_on_s: 600,
      hit_rate_inside: 0.9524,
      evaluation_count: 3,
      stamp: { source: "measured", date: "2026-12-05" },
      through: {},
      measured_with: [
        { client: "codex", label: "The Codex CLI", kind: "own_client" },
        { client: "pi", label: "Pi, straight to the provider", kind: "direct" },
      ],
    });
  });

  it("publishes a checks row for every run with a lifetime, whatever its client kind, counts marking the binding pool's runs", () => {
    const runs = [
      own("w/own", { source: WINDOW, results: ladder([300, 10, 10], [600, 9, 10], [900, 2, 10]) }),
      makeRun("w/pi", { source: WINDOW, prompt_tokens: 24000, results: ladder([300, 10, 10], [600, 9, 10], [900, 3, 10]) }),
      // Retired: a gateway run from before 2026-11-22 once a modern run exists.
      gateway("old/gw", { date: "2026-11-10", prompt_tokens: null, results: ladder([300, 4, 4], [600, 4, 4], [900, 4, 4], [1200, 0, 4]) }),
      // No lifetime (no timed check): no row.
      makeRun("w/bare", { results: [cacheResult("control", 0, 1, 1)] }),
    ];
    expect(runs[3]!.lifetime_s).toBeNull();
    const rows = implicitProfile(runs, "subscription").checks;
    expect(rows.map(({ client, kind, seconds, counts, hits, checks }) => ({ client, kind, seconds, counts, hits, checks }))).toEqual([
      { client: "codex", kind: "own_client", seconds: 300, counts: true, hits: 22, checks: 31 },
      { client: "pi", kind: "direct", seconds: 300, counts: true, hits: 23, checks: 31 },
      { client: "gw", kind: "proxy", seconds: 900, counts: false, hits: 13, checks: 17 },
    ]);

    // Two request settings pool apart; the lower one binds, and only its run counts.
    const settings = [
      makeRun("s/plain", { results: ladder([300, 4, 4], [600, 4, 4]) }),
      makeRun("s/keyed", { request_settings: { prompt_cache_key: "k" }, results: ladder([300, 4, 4], [600, 0, 4]) }),
    ];
    const split = implicitProfile(settings, "api");
    expect(split).toMatchObject({ rely_on_s: 300, hit_rate_inside: 1, measured_with: [{ client: "pi" }] });
    expect(split.checks.map(({ seconds, counts }) => ({ seconds, counts }))).toEqual([{ seconds: 600, counts: false }, { seconds: 300, counts: true }]);
  });

  it("keeps through empty unless a side-by-side window proves a client lower", () => {
    const window = (gw: [number, number, number][]) => [
      own("p/own", { source: WINDOW, results: ladder([300, 20, 20], [600, 20, 20]) }),
      makeRun("p/pi", { source: WINDOW, prompt_tokens: 24000, results: ladder([300, 10, 10], [600, 10, 10]) }),
      gateway("p/gw", { source: WINDOW, results: ladder(...gw) }),
    ];
    // Same window, no drop: nobody is proven lower.
    expect(implicitProfile(window([[300, 10, 10], [600, 9, 10]]), "subscription").through).toEqual({});
    // 6 of 20 against 60 of 60 in one window (p far below 0.01, a drop of 0.7): the gateway gets its own lifetime, 0.
    const degraded = implicitProfile(window([[300, 4, 10], [600, 2, 10]]), "subscription");
    expect(degraded.through).toEqual({ gw: 0 });
    // The pooled value still rests on all three: 0 to 600 s, 69 of 83.
    expect(degraded).toMatchObject({ rely_on_s: 600, hit_rate_inside: 0.8313 });
    // Apart, in separate raw results, the same runs form no window.
    const apart = window([[300, 4, 10], [600, 2, 10]]).map((run) => ({ ...run, source: `https://example.com/results/${run.id}.json` }));
    expect(implicitProfile(apart, "subscription").through).toEqual({});
  });

  it("gives hit_rate_inside null where the pooled lifetime is 0 or nothing is measured", () => {
    const zero = implicitProfile([makeRun("z/pi", { results: ladder([300, 0, 4], [600, 0, 4]) })], "api");
    expect(zero).toMatchObject({ rely_on_s: 0, hit_rate_inside: null, stamp: { source: "measured" }, through: {} });
    expect(zero.checks.map(({ seconds, counts }) => ({ seconds, counts }))).toEqual([{ seconds: 0, counts: true }]);

    // An API-key entry with only a gateway run: no pool, nothing measured; the run keeps its row, not counted.
    const unpooled = implicitProfile([gateway("u/gw", { results: ladder([300, 4, 4], [600, 4, 4]) })], "api");
    expect(unpooled).toMatchObject({ rely_on_s: null, hit_rate_inside: null, stamp: { source: null, date: null }, measured_with: [], through: {} });
    expect(unpooled.checks.map(({ client, counts }) => ({ client, counts }))).toEqual([{ client: "gw", counts: false }]);

    expect(implicitProfile([], "api")).toMatchObject({ rely_on_s: null, hit_rate_inside: null, evaluation_count: 0, checks: [], through: {} });
  });
});

describe("published /api/v2/ cache proofs, OpenAPI 3.1 schema, and compatibility", () => {
  it("exposes named LifetimeProof and EvaluationProof components in OpenAPI 3.1 without widening Reading or EntrySummary", async () => {
    const generated = openapi();
    await validateV2Openapi(generated);
    expect(generated.info.version).toBe("2.3.0");
    expect(v2Doc.info.version).toBe("2.3.0");
    expect(Buffer.byteLength(JSON.stringify(generated), "utf8")).toBeLessThanOrEqual(OPENAPI_BUDGET);

    const schemas = v2Doc.components.schemas as Record<string, { properties?: Record<string, unknown>; required?: string[] }>;
    expect(schemas.LifetimeProof).toBeDefined();
    expect(schemas.EvaluationProof).toBeDefined();
    expect(Object.keys(schemas.LifetimeProof!.properties!)).toEqual([
      "retention_profile",
      "route",
      "route_label",
      "parameter",
      "value",
      "met",
      "met_by",
      "clients_present",
      "clients_missing",
      "not_applicable",
      "evaluation_ids",
    ]);
    expect(schemas.LifetimeProof!.properties).not.toHaveProperty("reasons");
    expect(Object.keys(schemas.EvaluationProof!.properties!)).toEqual(["met", "reasons"]);
    expect(schemas.Evaluations!.properties).toHaveProperty("cache_proofs");
    expect(schemas.Evaluations!.required).toContain("cache_proofs");
    expect(schemas.CacheEvaluation!.properties).toHaveProperty("prompt_tokens");
    expect(schemas.CacheEvaluation!.properties).toHaveProperty("proof");
    expect(schemas.CacheEvaluation!.properties).toHaveProperty("replaced_by");
    expect(schemas.CacheEvaluation!.properties!.proof).toMatchObject({
      anyOf: [{ $ref: "#/components/schemas/EvaluationProof" }, { type: "null" }],
    });
    // Cache only: limits carry no proof.
    expect(schemas.MeasuredLimit!.properties).not.toHaveProperty("proof");
    // Slim summaries and client readings stay unchanged for released clients.
    expect(schemas.EntrySummary!.properties).not.toHaveProperty("proof");
    expect(schemas.EntrySummary!.properties).not.toHaveProperty("cache_proofs");
    expect(schemas.Reading!.properties).not.toHaveProperty("cache_proofs");
    expect(schemas.Profile!.properties).not.toHaveProperty("proof");
    expect(schemas.Profile!.properties).not.toHaveProperty("proofs");
    // 2.3.0 adds one optional key to Profile, and nothing else anywhere.
    expect(schemas.Profile!.properties).toHaveProperty("hit_rate_inside");
    expect(schemas.Profile!.required).not.toContain("hit_rate_inside");
  });

  it("says on CacheSelection.chosen that an active pool is chosen and the binding pool alone gives rely_on_s (2.3.0)", () => {
    type Schemas = Record<string, { properties?: Record<string, { type?: unknown; description?: string }> }>;
    const generated = openapi();
    expect(generated.info.version).toBe("2.3.0");
    expect(v2Doc.info.version).toBe("2.3.0");
    const built = (generated.components.schemas as Schemas).CacheSelection!.properties!.chosen!;
    const served = (v2Doc.components.schemas as Schemas).CacheSelection!.properties!.chosen!;
    // The published document is the one the generator writes, description included.
    expect(served).toEqual(built);
    expect(served.type).toBe("boolean");
    const words = served.description!;
    expect(words).toBe(
      "True when one of the item's evaluations is in an active (non-retired) pool of its retention kind. The published rely_on_s comes from the lowest-value (binding) pool among active settings, so another active setting can also carry chosen: true without contributing checks to rely_on_s; check profile.checks[].counts for binding-pool membership.",
    );
    // Membership of any active pool, against the binding pool that alone gives the value.
    expect(words).toContain("active (non-retired) pool");
    expect(words).toContain("lowest-value (binding) pool");
    expect(words).toContain("without contributing checks to rely_on_s");
    expect(words).toContain("profile.checks[].counts");
  });

  it("matches all 26 proof.met runs and replaced_by links across the published v2 snapshot with zero limit proofs", () => {
    const observedMet = observed.cache.filter((run) => run.proof?.met).map((run) => run.id).sort();
    const observedById = new Map(observed.cache.map((run) => [run.id, run]));
    const publishedMet: string[] = [];
    let totalRuns = 0;
    let totalProofs = 0;
    let provenLifetimes = 0;
    let entriesWithProofs = 0;
    let entriesWithProven = 0;
    let staleCount = 0;
    let limitCount = 0;

    for (const provider of readdirSync(join(published, "v2/evaluations")).sort()) {
      const folder = join(published, "v2/evaluations", provider);
      for (const file of readdirSync(folder).sort()) {
        const shard = JSON.parse(readFileSync(join(folder, file), "utf8")) as Record<string, unknown>;
        for (const [model, raw] of Object.entries(shard)) {
          const parsed = Evaluations.parse(raw);
          const ref = `${provider}/${model}`;
          const byId = new Map(parsed.cache.map((run) => [run.id, run]));
          totalRuns += parsed.cache.length;
          for (const run of parsed.cache) {
            if (run.proof?.met) {
              expect(run.proof.reasons, `${ref} ${run.id}`).toEqual([]);
              publishedMet.push(run.id);
            }
            const source = observedById.get(run.id);
            const expectedReplaced = (source?.replaced_by && source.replaced_by.length > 0 ? source.replaced_by : null) ?? staleReplacement(source?.proof?.reasons);
            expect(run.replaced_by, `${ref} ${run.id}`).toBe(expectedReplaced);
            if (run.replaced_by !== null) staleCount++;
          }
          if (parsed.cache_proofs.length > 0) {
            entriesWithProofs++;
            totalProofs += parsed.cache_proofs.length;
            const metHere = parsed.cache_proofs.filter((proof) => proof.met).length;
            provenLifetimes += metHere;
            if (metHere > 0) entriesWithProven++;
          }
          for (const proof of parsed.cache_proofs) {
            expect(proof, ref).not.toHaveProperty("reasons");
            expect(proof.met, ref).toBe(proof.met_by.length > 0);
            if (proof.met) expect(proof.clients_missing, ref).toEqual([]);
            for (const id of proof.evaluation_ids) expect(byId.has(id), `${ref} ${id}`).toBe(true);
            for (const id of proof.met_by) expect(byId.get(id)?.proof?.met, `${ref} ${id}`).toBe(true);
          }
          for (const limit of parsed.limits) {
            expect(limit, ref).not.toHaveProperty("proof");
            limitCount++;
          }
        }
      }
    }

    expect(totalRuns).toBeGreaterThan(0);
    expect(totalProofs).toBeGreaterThanOrEqual(provenLifetimes);
    expect(entriesWithProofs).toBeGreaterThan(0);
    expect(limitCount).toBeGreaterThan(0);
    if (v2Meta.dataset_version === pin) {
      expect(publishedMet.sort()).toEqual(observedMet);
      expect(publishedMet).toHaveLength(26);
      expect(provenLifetimes).toBe(11);
      expect(entriesWithProven).toBe(7);
      expect(totalProofs).toBe(141);
      expect(entriesWithProofs).toBe(125);
      expect(staleCount).toBe(7);
    } else {
      for (const id of publishedMet) expect(observedMet).toContain(id);
    }
  });

  it("serves schema-valid expanded evaluations for Claude, OpenAI, Devin, and Codex entries through the Worker", async () => {
    const { ask } = makeWorker();
    const validate = responseValidators(v2Doc).get("EntryResponse")!;
    const fetchExpanded = async (ref: string) => {
      const response = await ask(`${V2_PATHS.entries}/${ref}?expand=evaluations`);
      expect(response.status, ref).toBe(200);
      const body = await response.json();
      expect(validate(body), `${ref}: ${JSON.stringify(validate.errors)}`).toBe(true);
      return One(Entry).parse(body).data.evaluations!;
    };

    for (const model of ["claude-opus-5-5", "claude-fable-5-2", "claude-haiku-5-5", "claude-sonnet-5-5"]) {
      const ev = await fetchExpanded(`claude-subscription/${model}`);
      if (v2Meta.dataset_version === pin) {
        const short = ev.cache_proofs.find((p) => p.retention_profile === "short" && p.value === "5m");
        const long = ev.cache_proofs.find((p) => p.retention_profile === "long" && p.value === "1h");
        expect(short, `${model} 5m`).toBeDefined();
        expect(long, `${model} 1h`).toBeDefined();
        expect(short!.met, `${model} 5m`).toBe(true);
        expect(short!.not_applicable.map((c) => c.client), `${model} 5m n/a`).toEqual(["agent+cliproxyapi"]);
        expect(long!.met, `${model} 1h`).toBe(true);
        expect(long!.clients_present.map((c) => c.client), `${model} 1h clients`).toEqual(["claude-code", "pi", "agent+cliproxyapi"]);
        expect(ev.cache.filter((r) => r.proof?.met).every((r) => r.prompt_tokens === 32000), model).toBe(true);
      }
    }

    const sol = await fetchExpanded("openai/gpt-6.2-sol");
    expect(sol.cache_proofs.length).toBeGreaterThan(0);
    if (v2Meta.dataset_version === pin) {
      expect(sol.cache_proofs.find((p) => p.value === null)?.met).toBe(true);
      const solLong = sol.cache_proofs.find((p) => p.value === "12h")!;
      expect(solLong.met).toBe(false);
      expect(solLong.clients_missing.map((c) => c.client)).toEqual(["agent+cliproxyapi"]);
      expect(sol.cache.find((r) => r.id === "parity-2026-12-01-openai-key-12h/sol-pi")?.proof).toEqual({
        met: false,
        reasons: ["client_missing: no run through pi+cliproxyapi meets the bar"],
      });
    }

    const devin = await fetchExpanded("devin/gpt-6-1-sol");
    if (v2Meta.dataset_version === pin) {
      expect(devin.cache_proofs[0]?.not_applicable.map((c) => c.client)).toEqual(["devin-cli"]);
      expect(devin.cache_proofs[0]?.met).toBe(false);
      expect(devin.cache.some((r) => r.prompt_tokens === null)).toBe(true);
    }

    const luna = await fetchExpanded("openai-codex/gpt-6-luna");
    if (v2Meta.dataset_version === pin) {
      expect(luna.cache.find((r) => r.id === "gpt6-2026-11-11/G2")?.replaced_by).toBe("parity-2026-12-02-codex/luna-gw");
    }
  });

  it("keeps pinned examples.json (346 worked cases) untouched and compatible", () => {
    const bytes = readFileSync(join(ROOT, "data/examples/examples.json"));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe("1dd9f9abdd5982848c42a9da0c39e0ea74bf5631688770bef1063aafdfc4c4a1");
    const fixture = Examples.parse(JSON.parse(bytes.toString("utf8")));
    expect(fixture.contract_version).toBe(2);
    expect(fixture.cases).toHaveLength(346);
    // Written before 2.3.0: no profile has hit_rate_inside, and the strict Profile still takes every one of them.
    const profiles = fixture.providers.flatMap(({ readings }) => readings.flatMap(({ cache }) => Object.values(cache.profiles)));
    expect(profiles.length).toBeGreaterThan(0);
    expect(profiles.filter((profile) => Object.hasOwn(profile, "hit_rate_inside"))).toEqual([]);
  });

  it("renders v2 proof paths on the methodology page and plain-word proof lines in built HTML and .md twins", () => {
    const methodHtml = readFileSync(join(dist, "docs/methodology/index.html"), "utf8");
    expect(methodHtml).toContain('id="proven"');
    expect(methodHtml).toContain("evaluations.cache_proofs");
    expect(methodHtml).toContain("prompt_tokens");
    expect(methodHtml).toContain("replaced_by");
    expect(methodHtml).toContain("Measured limits carry no proof.");
    expect(methodHtml).toContain("This run is good on its own. The lifetime stays unproven until every required client has a run like it.");
    expect(methodHtml).not.toContain("in the lifetime record of every entry");

    const methodMd = readFileSync(join(dist, "docs/methodology/index.html.md"), "utf8");
    expect(methodMd).toContain("`evaluations.cache_proofs`");

    if (v2Meta.dataset_version === pin) {
      const solHtml = readFileSync(join(dist, "entries/openai/gpt-6.2-sol.html"), "utf8");
      const solMd = readFileSync(join(dist, "entries/openai/gpt-6.2-sol.md"), "utf8");
      for (const content of [solHtml, solMd]) {
        expect(content).toContain("This run is good on its own. The lifetime stays unproven until every required client has a run like it.");
        expect(content).toContain("24,000-token prompt");
        expect(content).toContain("Prompt size not established");
      }

      const lunaHtml = readFileSync(join(dist, "entries/openai-codex/gpt-6-luna.html"), "utf8");
      expect(lunaHtml).toContain("replaced by the newer run parity-2026-12-02-codex/luna-gw");
    }
  });
});

it("retains complete cache client-default and gateway citations on each Claude subscription entry", async () => {
  const bundle = bundleData(published);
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
  const entryResponse = One(Entry);
  const catalog = JSON.parse(readFileSync(join(published, "site", "api.json"), "utf8")) as Catalog;
  const claude = ["claude-fable-5-2", "claude-haiku-5-5", "claude-opus-5-5", "claude-sonnet-5-5"];
  let records = 0;
  for (const model of claude) {
    const ref = `claude-subscription/${model}`;
    const sourceEntry = catalog["claude-subscription"]!.models[model]!;
    const control = ext(sourceEntry).request_controls.items.find(({ id }) => id === "cache.retention")!;
    const expected = control.client_defaults.flatMap((client) => [
      ...client.evidence, ...client.gateways.flatMap((gateway) => gateway.evidence),
    ]);
    expect(expected).toHaveLength(4);
    records += expected.length;
    const v2 = entryResponse.parse(await ask(`/api/v2/entries/${ref}?expand=evidence`));
    const citations = v2.data.evidence!.sources.find(({ path }) => path === "/controls/cache.retention")!.citations;
    expect(citations).toEqual(expect.arrayContaining([...control.evidence, ...expected]));
    expect(new Set(citations.map((citation) => JSON.stringify(citation))).size).toBe(citations.length);
  }
  expect(records).toBe(16);
});
