import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { validateV3Openapi, type V3Document } from "../scripts/lib/openapi-v3.ts";
import { loadProofDataset } from "../scripts/lib/proof-dataset.ts";
import { cacheLifetime, cacheResult, documentedCaching, staleReplacement, type CacheEvaluation, type CacheProof, type EvaluationTools } from "../src/core/cache.ts";
import { MeasuredLimitSchema } from "../src/core/contract.ts";
import { resolve } from "../src/core/resolve.ts";
import type { EntryAccess } from "../src/core/safe.ts";
import { ext, ObservedFile, type Catalog, type MeasuredLimit, type ObservedFile as ObservedFileType } from "../src/core/schema.ts";
import { cacheOf } from "../src/core/v3/cache.ts";
import { Examples } from "../src/core/v3/contract.ts";
import { evaluationsOf } from "../src/core/v3/entries.ts";
import { Evaluations, InternalProfile } from "../src/core/v3/internal-contract.ts";
import { openapi, OPENAPI_BUDGET } from "../src/core/v3/openapi.ts";
import type { ExpandedEntry } from "../src/core/v3/proof-report.ts";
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
const readV3 = (file: string): string => readFileSync(join(published, "v3", file), "utf8");
const v3Doc = JSON.parse(readV3("openapi.json")) as V3Document;
const observed = ObservedFile.parse(JSON.parse(readFileSync(join(ROOT, "data/sources/observed.json"), "utf8")));

describe("build-time cache proof projection", () => {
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

    expect(result.limits).toHaveLength(1);
    expect(result.limits[0]).not.toHaveProperty("proof");
    expect(MeasuredLimitSchema.safeParse({ ...SAMPLE_LIMIT, proof: { met: true, reasons: [] } }).success).toBe(false);
    expect(Evaluations.safeParse({ ...result, limits: [{ ...SAMPLE_LIMIT, proof: { met: true, reasons: [] } }] }).success).toBe(false);
  });

  it("handles a measurements file without proof cleanly", () => {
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

describe("pooled cache profile internals", () => {
  const WINDOW = "https://example.com/results/window.json";
  function implicitProfile(runs: CacheEvaluation[], access: EntryAccess) {
    const lifetime = cacheLifetime(documentedCaching({}), runs, () => ({ source: "models.dev", date: "2026-12-01" }), access);
    const x = extensionOf({ access, cache: { ...NO_CACHE, documented: { ...NO_CACHE.documented, support: "supported" }, evaluations: runs, lifetime } });
    const profile = cacheOf("lab", "model-a", x, ["responses"], "2026-12-11T00:00:00Z").cache.profiles.implicit!;
    expect(Object.hasOwn(profile, "hit_rate_inside")).toBe(true);
    return InternalProfile.parse(profile);
  }
  const own = (id: string, more: Partial<CacheEvaluation>) =>
    makeRun(id, { client: "codex", client_label: "The Codex CLI", client_kind: "own_client", prompt_tokens: 24000, ...more });
  const gateway = (id: string, more: Partial<CacheEvaluation>) =>
    makeRun(id, { client: "gw", client_label: "Pi through a gateway", client_kind: "proxy", prompt_tokens: 24000, ...more });
  const ladder = (...ages: [number, number, number][]) => [cacheResult("control", 0, 1, 1), ...ages.map(([age, hits, checks]) => cacheResult("timed", age, hits, checks))];

  it("rests rely_on_s, hit_rate_inside, stamp and measured_with on the binding pool, across clients", () => {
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

  it("publishes a checks row for every run with a lifetime, counts marking the binding pool's runs", () => {
    const runs = [
      own("w/own", { source: WINDOW, results: ladder([300, 10, 10], [600, 9, 10], [900, 2, 10]) }),
      makeRun("w/pi", { source: WINDOW, prompt_tokens: 24000, results: ladder([300, 10, 10], [600, 9, 10], [900, 3, 10]) }),
      gateway("old/gw", { date: "2026-11-10", prompt_tokens: null, results: ladder([300, 4, 4], [600, 4, 4], [900, 4, 4], [1200, 0, 4]) }),
      makeRun("w/bare", { results: [cacheResult("control", 0, 1, 1)] }),
    ];
    expect(runs[3]!.lifetime_s).toBeNull();
    const rows = implicitProfile(runs, "subscription").checks;
    expect(rows.map(({ client, kind, seconds, counts, hits, checks }) => ({ client, kind, seconds, counts, hits, checks }))).toEqual([
      { client: "codex", kind: "own_client", seconds: 300, counts: true, hits: 22, checks: 31 },
      { client: "pi", kind: "direct", seconds: 300, counts: true, hits: 23, checks: 31 },
      { client: "gw", kind: "proxy", seconds: 900, counts: false, hits: 13, checks: 17 },
    ]);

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
    expect(implicitProfile(window([[300, 10, 10], [600, 9, 10]]), "subscription").through).toEqual({});
    const degraded = implicitProfile(window([[300, 4, 10], [600, 2, 10]]), "subscription");
    expect(degraded.through).toEqual({ gw: 0 });
    expect(degraded).toMatchObject({ rely_on_s: 600, hit_rate_inside: 0.8313 });
    const apart = window([[300, 4, 10], [600, 2, 10]]).map((run) => ({ ...run, source: `https://example.com/results/${run.id}.json` }));
    expect(implicitProfile(apart, "subscription").through).toEqual({});
  });

  it("gives hit_rate_inside null where the pooled lifetime is 0 or nothing is measured", () => {
    const zero = implicitProfile([makeRun("z/pi", { results: ladder([300, 0, 4], [600, 0, 4]) })], "api");
    expect(zero).toMatchObject({ rely_on_s: 0, hit_rate_inside: null, stamp: { source: "measured" }, through: {} });
    expect(zero.checks.map(({ seconds, counts }) => ({ seconds, counts }))).toEqual([{ seconds: 0, counts: true }]);

    const unpooled = implicitProfile([gateway("u/gw", { results: ladder([300, 4, 4], [600, 4, 4]) })], "api");
    expect(unpooled).toMatchObject({ rely_on_s: null, hit_rate_inside: null, stamp: { source: null, date: null }, measured_with: [], through: {} });
    expect(unpooled.checks.map(({ client, counts }) => ({ client, counts }))).toEqual([{ client: "gw", counts: false }]);

    expect(implicitProfile([], "api")).toMatchObject({ rely_on_s: null, hit_rate_inside: null, evaluation_count: 0, checks: [], through: {} });
  });
});

describe("published /api/v3/ OpenAPI, build-time proofs, and pinned examples.json", () => {
  it("keeps v3 OpenAPI 3.1 slim (no wire proofs, pre-summed Profile hits/checks, promotional & conditions on Price)", async () => {
    const generated = openapi();
    await validateV3Openapi(generated);
    expect(generated.info.version).toBe("3.0.0");
    expect(v3Doc.info.version).toBe("3.0.0");
    expect(Buffer.byteLength(JSON.stringify(generated), "utf8")).toBeLessThanOrEqual(OPENAPI_BUDGET);

    const schemas = v3Doc.components.schemas as Record<string, { properties?: Record<string, unknown>; required?: string[] }>;
    expect(schemas.EntrySummary!.properties).not.toHaveProperty("proof");
    expect(schemas.EntrySummary!.properties).not.toHaveProperty("cache_proofs");
    expect(schemas.Reading!.properties).not.toHaveProperty("cache_proofs");
    expect(schemas.Reading!.properties).not.toHaveProperty("pi");
    expect(schemas.Reading!.properties).not.toHaveProperty("offers");
    expect(schemas.Profile!.properties).not.toHaveProperty("proof");
    expect(schemas.Profile!.properties).toHaveProperty("hit_rate_inside");
    expect(schemas.Profile!.properties).toHaveProperty("hits");
    expect(schemas.Profile!.properties).toHaveProperty("checks");
    expect(schemas.Profile!.properties).toHaveProperty("through");
    expect(schemas.Price!.properties).toHaveProperty("promotional");
    expect(schemas.Price!.properties).toHaveProperty("conditions");
  });

  it("matches all proof.met runs, replaced_by links, and zero limit proofs in the build-time proof dataset", () => {
    const observedMet = new Set(observed.cache.filter((run) => run.proof?.met).map((run) => run.id));
    const observedById = new Map(observed.cache.map((run) => [run.id, run]));
    const dataset = loadProofDataset(published);
    const entries = dataset.entries as ReadonlyMap<string, ExpandedEntry>;
    const publishedMet: string[] = [];
    let totalRuns = 0;
    let totalProofs = 0;
    let limitCount = 0;

    for (const [ref, { evaluations }] of entries) {
      const parsed = Evaluations.parse(evaluations);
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
      }
      totalProofs += parsed.cache_proofs.length;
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

    expect(totalRuns).toBeGreaterThan(0);
    expect(totalProofs).toBeGreaterThan(0);
    expect(limitCount).toBeGreaterThan(0);
    for (const id of publishedMet) expect(observedMet.has(id)).toBe(true);
  });

  it("keeps pinned v3 examples.json (213 worked cases) valid and checksum-pinned", () => {
    const bytes = readFileSync(join(ROOT, "data/examples/examples.json"));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe("ec44ac1e9249369a85469e61e207cf39bf7c8035a2b34157ece66ec9b022b1a7");
    const fixture = Examples.parse(JSON.parse(bytes.toString("utf8")));
    expect(fixture.contract_version).toBe(3);
    expect(fixture.cases).toHaveLength(213);
    expect(fixture.providers).toHaveLength(40);
  });

  it("retains complete cache client-default and gateway citations in build-time evidence on Claude subscription entries", () => {
    const dataset = loadProofDataset(published, { providers: ["claude-subscription"] });
    const entries = dataset.entries as ReadonlyMap<string, ExpandedEntry>;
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
      const citations = entries.get(ref)!.evidence.sources.find(({ path }) => path === "/controls/cache.retention")!.citations;
      expect(citations).toEqual(expect.arrayContaining([...control.evidence, ...expected]));
      expect(new Set(citations.map((citation) => JSON.stringify(citation))).size).toBe(citations.length);
    }
    expect(records).toBe(16);
  });

  it.skipIf(!existsSync(join(dist, "docs/methodology/index.html")))("renders plain-word proof documentation on the methodology page and its .md twin", () => {
    const methodHtml = readFileSync(join(dist, "docs/methodology/index.html"), "utf8");
    expect(methodHtml).toContain('id="proven"');
    expect(methodHtml).toContain("Measured limits carry no proof.");
    expect(methodHtml).toContain("This run is good on its own. The lifetime stays unproven until every required client has a run like it.");
    expect(methodHtml).not.toContain("/api/v2/");
    const methodMd = readFileSync(join(dist, "docs/methodology/index.html.md"), "utf8");
    expect(methodMd).toContain("Measured limits carry no proof.");
    expect(methodMd).not.toContain("/api/v2/");
  });
});
