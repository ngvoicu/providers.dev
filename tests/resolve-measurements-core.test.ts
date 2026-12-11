import { describe, expect, it } from "vitest";
import { CacheLifetimeRecordSchema } from "../src/core/contract.ts";
import { emptyInputWindow } from "../src/core/limits.ts";
import { resolve } from "../src/core/resolve.ts";
import { ObservedFile as ObservedFileSchema, ext, type AuthoredProvider, type Evidence, type ObservedFile, type OverrideFile, type UpstreamCatalog } from "../src/core/schema.ts";
import { COUNTING_RULES, inputWindowRuleBreaks, observedRun } from "./helpers.ts";
import { RUN_1, directLabel, evidence, input, login, observed, routes, upstream } from "./resolve-fixtures.ts";

/**
 * What resolve published for the entries of the input window fixture before the input window existed (commit 355b308,
 * the same fixture): limit, limits.measured, limits.from_measurement, verified and origin. The record adds a key and
 * changes none of these.
 */
const BEFORE_INPUT_WINDOW = {
  "added/x": {"limit":{"context":64000},"measured":[],"from_measurement":[],"verified":"2026-11-07","origin":"added"},
  "lab/model-a": {"limit":{"context":200000,"output":64000},"measured":[{"route":"lab-api","route_label":"Lab API key","client":"direct","client_label":"Straight to the provider","context":null,"output":null,"input_accepted":930000,"input_refused":null,"input_read":null,"output_accepted":null,"note":null,"date":"2026-11-09","source":"https://github.com/example/probe/blob/main/results/limits-2026-11-09/l.jsonl"}],"from_measurement":[],"verified":"2026-11-09","origin":"upstream"},
  "lab/model-b": {"limit":{"context":120000,"output":8000},"measured":[],"from_measurement":[],"verified":"2026-11-04","origin":"upstream"},
  "lab/model-c": {"limit":{"context":300000,"input":260000,"output":8000},"measured":[],"from_measurement":[],"verified":"2026-11-03","origin":"upstream"},
  "lab/model-d": {"limit":{"context":0,"output":0},"measured":[],"from_measurement":[],"verified":null,"origin":"upstream"},
  "lab/model-e": {"limit":{"context":600000,"input":400000},"measured":[],"from_measurement":[],"verified":"2026-11-05","origin":"upstream"},
  "lab-coding-plan/model-a": {"limit":null,"measured":[],"from_measurement":[],"verified":null,"origin":"upstream"},
  "lab-login/m1": {"limit":null,"measured":[{"route":"lab-login","route_label":"Lab login","client":"direct","client_label":"Straight to the provider","context":null,"output":null,"input_accepted":190000,"input_refused":195000,"input_read":null,"output_accepted":null,"note":null,"date":"2026-11-08","source":"https://github.com/example/probe/blob/main/results/limits-2026-11-08/l.jsonl"}],"from_measurement":[],"verified":"2026-11-08","origin":"added"},
  "lab-login/m2": {"limit":{"context":1000000,"output":32000},"measured":[{"route":"lab-login","route_label":"Lab login","client":"direct","client_label":"Straight to the provider","context":1000000,"output":32000,"input_accepted":null,"input_refused":null,"input_read":null,"output_accepted":null,"note":null,"date":"2026-11-08","source":"https://github.com/example/probe/blob/main/results/limits-2026-11-08/l.jsonl"}],"from_measurement":["context","output"],"verified":"2026-11-08","origin":"added"},
};

describe("resolve: measurements", () => {
  it("puts a measurement next to the documented value without replacing it", () => {
    const { catalog } = resolve(input([], { observed, routes, labels: directLabel, additions: [login] }));
    const model = catalog.lab!.models["model-a"]!;
    expect(model.limit).toEqual({ context: 200000, output: 64000 });
    expect(ext(model).cache.evaluations).toEqual([
      expect.objectContaining({
        id: "run-1",
        client: "direct",
        route_label: "Lab API key",
        retention_profile: "short",
        parameter: null,
        value: null,
        results: [{ kind: "timed", age_s: 300, hits: 3, checks: 3, hit_rate_pct: 100 }],
        source: "https://github.com/example/probe/blob/main/results/run-1.json",
      }),
    ]);
    // The results by age are made here, once: a short measured item with the result, and nothing measured for long.
    expect(ext(model).cache.lifetime.lifetimes).toEqual([
      expect.objectContaining({ retention_profile: "short", basis: "measured", evaluations: 1, evaluation_ids: ["run-1"], results: [{ kind: "timed", age_s: 300, hits: 3, checks: 3, hit_rate_pct: 100 }] }),
    ]);
    expect(ext(model).cache.lifetime.long.evaluations).toBe(0);
    // Every entry has the same cache record, also one nobody evaluated.
    expect(ext(catalog.lab!.models["model-b"] ?? Object.values(catalog.lab!.models).find((item) => item.id !== "model-a")!).cache).toMatchObject({ lifetime: { lifetimes: [] }, evaluations: [] });
    expect(ext(model).verified).toBe("2026-11-05");
    expect(ext(model).provenance).toEqual([]);
  });

  it("carries what sent the requests, with versions, every key on every evaluation, null where the file gives none", () => {
    const tools = { pi: "1.6.0", pi_extension: "pi-provimux", pi_provimux: "105.0.7", provimux: "8.1.7-pmx.3", transport: "sse", cache_warming: "off" };
    const withTools: ObservedFile = { ...observed, cache: observed.cache.map((run) => run.id === "run-1" ? { ...run, tools } : run) };
    const { catalog } = resolve(input([], { observed: withTools, routes, labels: directLabel, additions: [login] }));
    expect(ext(catalog.lab!.models["model-a"]!).cache.evaluations[0]!.tools).toEqual({ probe: null, client: null, cliproxyapi: null, ...tools });
    expect(ext(catalog["lab-login"]!.models.a!).cache.evaluations[0]!.tools).toEqual({ probe: null, client: null, pi: null, pi_extension: null, pi_provimux: null, provimux: null, cliproxyapi: null, transport: null, cache_warming: null });
  });

  it("carries each run's prompt size and its own label and reasons, and publishes the proof of each value on the lifetime record, its clients by their public ids and labels (1.29.0)", () => {
    const labels = { clients: { ...directLabel.clients, "pi+cliproxyapi": { id: "agent+cliproxyapi", label: "Pi with pi-provimux, through Provimux", kind: "proxy" as const }, pi: { id: "pi", label: "Pi, straight to the provider", kind: "direct" as const } }, omit_note_parts_mentioning: [] };
    const run = (id: string, client: string, date: string, proof: object, more: object = {}) => observedRun({ ...RUN_1, id, client, date, source: `results/${id}.json`, prompt_tokens: 24000, proof, ...more });
    const missing = { met: false, clients_present: ["pi"], clients_missing: ["pi+cliproxyapi"], reasons: ["size_not_recorded: the run records no prompt size", "client_missing: no run through pi+cliproxyapi meets the bar"] };
    const met = { met: true, clients_present: ["pi", "pi+cliproxyapi"], clients_missing: [], reasons: [] };
    // The default lifetime: no run through Pi via Provimux meets the bar. One hour: Pi's run meets it, the probe's does not.
    const file: ObservedFile = {
      ...observed,
      cache: [
        run("pi-short", "pi", "2026-11-30", missing, { prompt_tokens: null }),
        run("pi-long", "pi", "2026-11-30", met, { options: { ttl: "1h" } }),
        run("probe-long", "direct", "2026-11-29", { met: false, clients_present: ["pi", "pi+cliproxyapi"], clients_missing: [], reasons: ["not_a_client_people_use: direct is not a client people use on lab-api"], not_applicable: { "pi+cliproxyapi": "a reason" } }, { options: { ttl: "1h" } }),
        observed.cache[2]!,
      ],
    };
    const { catalog } = resolve(input([], { observed: file, routes, labels, additions: [login] }));
    const cache = ext(catalog.lab!.models["model-a"]!).cache;
    expect(Object.fromEntries(cache.evaluations.map((item) => [item.id, item.prompt_tokens]))).toEqual({ "pi-short": null, "pi-long": 24000, "probe-long": 24000 });
    // Each evaluation carries its own run's label and reasons, as the file gives them.
    expect(Object.fromEntries(cache.evaluations.map((item) => [item.id, item.proof]))).toEqual({
      "pi-short": { met: false, reasons: missing.reasons },
      "pi-long": { met: true, reasons: [] },
      "probe-long": { met: false, reasons: ["not_a_client_people_use: direct is not a client people use on lab-api"] },
    });
    const pi = { client: "pi", client_label: "Pi, straight to the provider" };
    const gateway = { client: "agent+cliproxyapi", client_label: "Pi with pi-provimux, through Provimux" };
    expect(cache.lifetime.proofs).toEqual([
      { retention_profile: "short", route: "lab-api", route_label: "Lab API key", parameter: null, value: null, met: false, met_by: [], clients_present: [pi], clients_missing: [gateway], not_applicable: [], evaluation_ids: ["pi-short"] },
      { retention_profile: "long", route: "lab-api", route_label: "Lab API key", parameter: "cache_control.ttl", value: "1h", met: true, met_by: ["pi-long"], clients_present: [pi, gateway], clients_missing: [], not_applicable: [], evaluation_ids: ["pi-long", "probe-long"] },
    ]);
    expect(CacheLifetimeRecordSchema.safeParse(cache.lifetime).success).toBe(true);
    // An entry whose runs carry no proof (a file written before groundtruth added it) has none.
    expect(ext(catalog["lab-login"]!.models.a!).cache.lifetime.proofs).toEqual([]);
    // A proof that contradicts itself is refused.
    const base = { schema: 1, repository: "https://github.com/example/probe", routes: {}, clients: {}, counting_rules: COUNTING_RULES };
    expect(ObservedFileSchema.safeParse({ ...base, cache: [file.cache[0]] }).success).toBe(true);
    expect(ObservedFileSchema.safeParse({ ...base, cache: [{ ...file.cache[0], proof: { ...missing, met: true } }] }).success).toBe(false);
    expect(ObservedFileSchema.safeParse({ ...base, cache: [{ ...file.cache[0], proof: { ...missing, reasons: [] } }] }).success).toBe(false);
    expect(ObservedFileSchema.safeParse({ ...base, cache: [{ ...file.cache[0], proof: { ...met, clients_missing: ["pi"] } }] }).success).toBe(false);
  });

  it("files a run by the lifetime that reached the provider, and says where the proxy asked for it (added_by_proxy)", () => {
    const one = observed.cache[0]!;
    const asked = (id: string, more: Partial<ObservedFile["cache"][number]>) => observedRun({ ...RUN_1, id, source: `results/${id}.json`, options: { format: "messages", ttl: "1h" }, ...more });
    const file: ObservedFile = { ...observed, cache: [asked("by-proxy", { added_by_proxy: { ttl: "1h" } }), asked("by-client", {}), one] };
    const { catalog } = resolve(input([], { observed: file, routes, labels: directLabel, additions: [login] }));
    const cache = ext(catalog.lab!.models["model-a"]!).cache;
    const byId = Object.fromEntries(cache.evaluations.map((run) => [run.id, run]));
    expect(byId["by-proxy"]).toMatchObject({ retention_profile: "long", parameter: "cache_control.ttl", value: "1h", asked_by: "proxy", request_settings: { format: "messages", ttl: "1h" } });
    expect(byId["by-client"]).toMatchObject({ retention_profile: "long", parameter: "cache_control.ttl", value: "1h", asked_by: "client" });
    expect(byId["run-1"]).toMatchObject({ retention_profile: "short", parameter: null, value: null, asked_by: null });
    // One lifetime each: the proxy's and the client's are not added together.
    const long = cache.lifetime.lifetimes.filter((item) => item.retention_profile === "long" && item.basis === "measured");
    expect(long.map((item) => [item.asked_by, item.evaluation_ids])).toEqual([["client", ["by-client"]], ["proxy", ["by-proxy"]]]);
  });

  it("publishes the file's findings on the entry: an own client's runs that reported no cached token, and the lifetime the provider serves (1.14.0)", () => {
    // As groundtruth publishes Devin from 2026-11-29: the Devin CLI's runs on a GPT model in excluded, marked; Devin's
    // 5-minute cache on Claude in served, from runs of cache, an older one of a client (not latest) included.
    const labels = { clients: { ...directLabel.clients, "vendor-cli": { id: "vendor-cli", label: "The vendor's CLI", kind: "own_client" as const } }, omit_note_parts_mentioning: [] };
    const silent = (id: string, date: string, model = "model-a") => ({ id, reason: "every read was zero", route: "lab-api", client: "vendor-cli", model, date, source: `results/${id}.jsonl`, no_cached_tokens: true as const, mark: "the vendor's CLI reported no cached tokens" });
    const file: ObservedFile = {
      ...observed,
      excluded: [silent("night-1/V0", "2026-11-07"), { id: "late-run", reason: "ran late" }, silent("night-2/V1", "2026-11-23"), silent("night-2/Z1", "2026-11-23", "model-z")],
      served: [
        { route: "lab-api", model: "model-a", ttl_s: 300, text: "Lab serves the 5-minute cache", runs: ["old", "run-1"] },
        { route: "lab-api", model: "model-a", ttl_s: 3600, text: "Lab serves the 1-hour cache", runs: ["run-1", "elsewhere"] },
      ],
    };
    const { catalog, issues } = resolve(input([], { observed: file, routes, labels, additions: [login] }));
    const url = (path: string): string => `https://github.com/example/probe/blob/main/${path}`;
    expect(ext(catalog.lab!.models["model-a"]!).cache.findings).toEqual([
      {
        kind: "no_cached_tokens", retention_profile: "short", text: "The vendor's CLI reported no cached tokens", lifetime_s: null, client: "vendor-cli", client_label: "The vendor's CLI",
        runs: [
          { id: "night-2/V1", date: "2026-11-23", client: "vendor-cli", client_label: "The vendor's CLI", source: url("results/night-2/V1.jsonl") },
          { id: "night-1/V0", date: "2026-11-07", client: "vendor-cli", client_label: "The vendor's CLI", source: url("results/night-1/V0.jsonl") },
        ],
      },
      {
        kind: "served_lifetime", retention_profile: "short", text: "Lab serves the 5-minute cache", lifetime_s: 300, client: null, client_label: null,
        runs: [
          { id: "run-1", date: "2026-11-05", client: "direct", client_label: "Straight to the provider", source: url("results/run-1.json") },
          { id: "old", date: "2026-10-01", client: "direct", client_label: "Straight to the provider", source: url("results/old.json") },
        ],
      },
    ]);
    // The runs that measured nothing are no evaluation: nothing of them is in the lifetimes or the evaluations.
    expect(ext(catalog.lab!.models["model-a"]!).cache.evaluations.map((run) => run.id)).toEqual(["run-1"]);
    // A statement whose runs are not all in the file is not published, and says so; a run of an entry not in the catalog
    // is reported as any measurement of it.
    expect(issues).toContainEqual(expect.objectContaining({ code: "served-run-missing", target: "lab/model-a", message: expect.stringContaining("elsewhere") }));
    expect(issues).toContainEqual(expect.objectContaining({ code: "orphan-observation", target: "lab/model-z" }));
    // Every other entry has the key, empty; a file without either list gives none.
    expect(ext(catalog["lab-login"]!.models.a!).cache.findings).toEqual([]);
    expect(ext(resolve(input([], { observed, routes, labels, additions: [login] })).catalog.lab!.models["model-a"]!).cache.findings).toEqual([]);
  });

  it("refuses an excluded run marked no_cached_tokens that does not say what a page needs", () => {
    const base = { schema: 1, repository: "https://github.com/example/probe", routes: {}, clients: {}, counting_rules: COUNTING_RULES, cache: [] };
    const marked = { id: "night/V1", reason: "r", route: "lab-api", client: "vendor-cli", model: "m", date: "2026-11-23", source: "results/V1.jsonl", no_cached_tokens: true, mark: "the vendor's CLI reported no cached tokens" };
    expect(ObservedFileSchema.safeParse({ ...base, excluded: [marked, { id: "x", reason: "r" }] }).success).toBe(true);
    expect(ObservedFileSchema.safeParse({ ...base, excluded: [{ ...marked, mark: undefined }] }).success).toBe(false);
    expect(ObservedFileSchema.safeParse({ ...base, excluded: [{ ...marked, no_cached_tokens: false }] }).success).toBe(false);
    expect(ObservedFileSchema.safeParse({ ...base, served: [{ route: "r", model: "m", ttl_s: 300, text: "Lab serves the 5-minute cache", runs: [] }] }).success).toBe(false);
  });

  it("creates an entry for a route upstream does not list, and reports routes it cannot place", () => {
    const { catalog, issues } = resolve(input([], { observed, routes, labels: directLabel, additions: [login] }));
    const added = catalog["lab-login"]!.models.a!;
    expect(added).toMatchObject({ name: "Model A", canonical_id: "lab/model-a" });
    expect(added.limit).toBeUndefined();
    expect(ext(added)).toMatchObject({ origin: "added", access: "subscription" });
    expect(ext(added).cache.evaluations).toHaveLength(1);
    expect(issues).toEqual([expect.objectContaining({ code: "unmapped-route", target: "nowhere" })]);
  });

  it("publishes a measured limit as the limit only on an entry we add", () => {
    const withLimits: ObservedFile = {
      ...observed,
      limits: [
        { route: "lab-login", client: "direct", model: "a", base_model: "lab/model-a", context: 900000, output: 32000, source: "results/limits-2026-11-08/l.jsonl" },
        { route: "lab-api", client: "direct", model: "model-a", models_dev: "lab/model-a", context: 150000, source: "results/limits-2026-11-08/l.jsonl" },
      ],
    };
    const { catalog } = resolve(input([], { observed: withLimits, routes, labels: directLabel, additions: [login] }));
    const added = catalog["lab-login"]!.models.a!;
    expect(added.limit).toEqual({ context: 900000, output: 32000 });
    expect(ext(added).limits).toMatchObject({ from_measurement: ["context", "output"], measured: [expect.objectContaining({ context: 900000, date: "2026-11-08" })] });
    // The upstream entry keeps its documented window; the measurement sits next to it.
    const imported = catalog.lab!.models["model-a"]!;
    expect(imported.limit).toEqual({ context: 200000, output: 64000 });
    expect(ext(imported).limits.from_measurement).toEqual([]);
    // A limit evaluation has every field: what it did not measure is null, never left out.
    expect(ext(imported).limits.measured[0]).toMatchObject({ context: 150000, output: null, input_accepted: null, input_refused: null, output_accepted: null, note: null });
  });

  it("publishes the date of a limits row, else the date of its folder, and input_read, null where absent", () => {
    const rows: ObservedFile = {
      ...observed,
      limits: [
        // Today's shape: no date, no input_read.
        { route: "lab-api", client: "direct", model: "model-a", models_dev: "lab/model-a", input_accepted: 150000, input_refused: 160000, source: "results/limits-2026-11-08/l.jsonl" },
        // The new shape: its own date, and an input read to the end.
        { route: "lab-api", client: "tool-x", model: "model-a", models_dev: "lab/model-a", input_accepted: 120000, input_read: 110000, date: "2026-11-12", source: "results/limits-2026-11-08/l.jsonl" },
        // A date of its own on a row whose folder has none; null is the same as absent.
        { route: "lab-api", client: "other-tool", model: "model-b", models_dev: "lab/model-b", context: 100000, input_read: null, date: "2026-11-14", source: "results/limits/l.jsonl" },
        { route: "lab-api", client: "direct", model: "model-b", models_dev: "lab/model-b", context: 100000, date: null, source: "results/limits/l.jsonl" },
        // On a route upstream does not list: the entry is created with the row's own date as its evidence date.
        { route: "lab-login", client: "direct", model: "c", base_model: "lab/model-a", input_accepted: 900000, input_refused: 910000, date: "2026-11-12", source: "results/limits-2026-11-08/l.jsonl" },
      ],
    };
    const labels = { clients: { direct: { id: "direct", label: "Direct", kind: "direct" as const }, "tool-x": { id: "tool-x", label: "Tool X", kind: "direct" as const }, "other-tool": { id: "other-tool", label: "Other tool", kind: "direct" as const } }, omit_note_parts_mentioning: [] };
    const { catalog } = resolve(input([], { observed: rows, routes, labels, additions: [login] }));
    const measured = (ref: [string, string]) => ext(catalog[ref[0]]!.models[ref[1]]!).limits.measured.map((item) => [item.client, item.date, item.input_accepted, item.input_read]);
    expect(measured(["lab", "model-a"])).toEqual([["direct", "2026-11-08", 150000, null], ["tool-x", "2026-11-12", 120000, 110000]]);
    expect(measured(["lab", "model-b"])).toEqual([["other-tool", "2026-11-14", null, null], ["direct", null, null, null]]);
    expect(measured(["lab-login", "c"])).toEqual([["direct", "2026-11-12", 900000, null]]);
    expect(ext(catalog["lab-login"]!.models.c!).evidence.map((item) => item.date)).toEqual(["2026-11-12"]);
    // Every limit evaluation has the same keys, input_read among them.
    const keys = new Set(Object.values(catalog).flatMap((provider) => Object.values(provider.models).flatMap((model) => ext(model).limits.measured.map((item) => Object.keys(item).join(",")))));
    expect([...keys]).toEqual(["route,route_label,client,client_label,context,output,input_accepted,input_refused,input_read,output_accepted,note,date,source,client_kind"]);
  });

  it("names clients by their public label, drops note parts on the omit list and skips runs marked as lacking", () => {
    const labelled: ObservedFile = {
      ...observed,
      cache: [
        { ...RUN_1, id: "runs-1.0/R7", client: "tool-x", note: "ToolX 1.0 with patch 12; 5 samples per age", control: { warm: 1, total: 1 }, options: { ttl: "1h" } },
        { ...RUN_1, id: "runs-1.0/R8", lacks: "patch 12" },
        { ...RUN_1, id: "other/R9", client: "mystery" },
      ].map(observedRun),
    };
    const labels = { clients: { "tool-x": { id: "gateway", label: "Through a gateway", kind: "direct" as const } }, omit_note_parts_mentioning: ["toolx"] };
    const { catalog, issues } = resolve(input([], { observed: labelled, routes, labels, additions: [login] }));
    const cache = ext(catalog.lab!.models["model-a"]!).cache;
    const runs = cache.evaluations;
    expect(runs.map((run) => [run.id, run.client, run.client_label, run.note])).toEqual([
      ["other/R9", "other", "Another client", null],
      ["runs-1.0/R7", "gateway", "Through a gateway", "5 samples per age"],
    ]);
    // The run that sent a lifetime is the long line, with the request field it stands for; the control comes first.
    expect(runs[1]).toMatchObject({ retention_profile: "long", parameter: "cache_control.ttl", value: "1h", request_settings: { ttl: "1h" } });
    expect(runs[1]!.results.map((item) => [item.kind, item.age_s])).toEqual([["control", 0], ["timed", 300]]);
    expect(cache.lifetime.lifetimes.filter((item) => item.basis === "measured").map((item) => [item.retention_profile, item.value, item.evaluations])).toEqual([["short", null, 1], ["long", "1h", 1]]);
    // Sending the value and getting a cache hit cannot prove the parameter was recognized.
    expect(cache.retention).toMatchObject({ support: "unknown", parameter: null, accepted_values: null });
    expect(JSON.stringify(runs)).not.toMatch(/tool-x|ToolX/);
    expect(issues).toContainEqual(expect.objectContaining({ code: "unmapped-client", target: "mystery" }));
  });

  it("flags measurements whose entry disappeared upstream", () => {
    const gone = upstream();
    delete gone.lab!.models["model-a"];
    const { issues } = resolve({ ...input([], { observed, routes, labels: directLabel, additions: [login] }), upstream: gone });
    expect(issues).toContainEqual(expect.objectContaining({ code: "orphan-observation", target: "lab/model-a" }));
  });

  it("suppresses orphan-observation only for acknowledged retired targets and resumes publishing if one returns", () => {
    const retiredObservations = {
      entries: [{ entry: "lab/model-a", delisted: "2026-12-01", reason: "Delisted upstream; historical run retained." }],
    };
    const withTypo: ObservedFile = {
      ...observed,
      cache: [...observed.cache, observedRun({ ...RUN_1, id: "runs/typo", model: "model-typo", models_dev: "lab/model-typo" })],
    };
    const gone = upstream();
    delete gone.lab!.models["model-a"];
    const suppressed = resolve({ ...input([], { observed: withTypo, routes, labels: directLabel, additions: [login] }), upstream: gone, retiredObservations });
    expect(suppressed.issues.filter((issue) => issue.code === "orphan-observation").map((issue) => issue.target)).toEqual(["lab/model-typo"]);
    // When the retired target returns upstream, its measurement publishes normally again.
    const returned = resolve({ ...input([], { observed, routes, labels: directLabel, additions: [login] }), retiredObservations });
    expect(ext(returned.catalog.lab!.models["model-a"]!).cache.evaluations).toHaveLength(1);
    expect(returned.issues.filter((issue) => issue.code === "orphan-observation")).toEqual([]);
  });

  describe("the input window", () => {
    const listed: Evidence = { kind: "listed", url: "https://example.com/models", date: "2026-11-07" };
    const windowUpstream = (): UpstreamCatalog => {
      const catalog = upstream();
      catalog.lab!.models["model-c"] = { id: "model-c", name: "Model C", limit: { context: 300000, input: 250000, output: 8000 } };
      catalog.lab!.models["model-d"] = { id: "model-d", name: "Model D", type: "image", limit: { context: 0, output: 0 } };
      catalog.lab!.models["model-e"] = { id: "model-e", name: "Model E", limit: { context: 500000, input: 400000 } };
      return catalog;
    };
    const dated = (date: string): Evidence[] => [{ kind: "documented", url: "https://example.com/limits", date }];
    const corrections: OverrideFile = {
      provider: "lab",
      rules: [
        { models: ["model-b"], set: { limit: { context: 120000 } }, reason: "documented higher", evidence: dated("2026-11-04") },
        { models: ["model-c"], set: { limit: { input: 260000 } }, reason: "documented higher", evidence: dated("2026-11-03") },
        { models: ["model-e"], set: { limit: { context: 600000 } }, reason: "documented higher", evidence: dated("2026-11-05") },
      ],
    };
    const added: AuthoredProvider = { id: "added", name: "Added", access: "api", access_basis: "b", evidence, models: [{ id: "x", fields: { limit: { context: 64000 } }, evidence: [...evidence, listed] }] };
    const limits: ObservedFile = {
      ...observed,
      cache: [],
      limits: [
        // Created by the measurement, inheriting from lab/model-a (200,000 documented there): a bracket, nothing documented here.
        { route: "lab-login", client: "direct", model: "m1", base_model: "lab/model-a", input_accepted: 190000, input_refused: 195000, source: "results/limits-2026-11-08/l.jsonl" },
        // A window the route names, on an entry providers.dev added: measured, not documented.
        { route: "lab-login", client: "direct", model: "m2", base_model: "lab/model-a", context: 1000000, output: 32000, source: "results/limits-2026-11-08/l.jsonl" },
        // An accepted size with no refusal, no named window and no read check: it does not count.
        { route: "lab-api", client: "direct", model: "model-a", models_dev: "lab/model-a", input_accepted: 930000, source: "results/limits-2026-11-09/l.jsonl" },
      ],
    };
    const resolved = () => resolve(input([corrections], { upstream: windowUpstream(), observed: limits, routes, labels: directLabel, additions: [login, added], upstreamDate: "2026-11-15" }));
    const windowOf = (catalog: ReturnType<typeof resolve>["catalog"], provider: string, model: string) => ext(catalog[provider]!.models[model]!).limits.input_window;

    it("takes source and date from the import, a correction of the field read, or the entry providers.dev added", () => {
      const { catalog } = resolved();
      const brief = (provider: string, model: string) => {
        const w = windowOf(catalog, provider, model);
        return [w.tokens, w.basis, w.scope, w.documented_field, w.source, w.date];
      };
      // Imported, nothing corrected: models.dev and the import date.
      expect(brief("lab", "model-a")).toEqual([200000, "documented", "window", "limit.context", "models.dev", "2026-11-15"]);
      // A correction of the field read: providers.dev and the date of its evidence.
      expect(brief("lab", "model-b")).toEqual([120000, "documented", "window", "limit.context", "providers.dev", "2026-11-04"]);
      expect(brief("lab", "model-c")).toEqual([260000, "documented", "input", "limit.input", "providers.dev", "2026-11-03"]);
      // A correction of limit.context where limit.input is the field read: still the import's.
      expect(brief("lab", "model-e")).toEqual([400000, "documented", "input", "limit.input", "models.dev", "2026-11-15"]);
      // An entry providers.dev added whose file states a limit: the newest of its evidence, of any kind.
      expect(brief("added", "x")).toEqual([64000, "documented", "window", "limit.context", "providers.dev", "2026-11-07"]);
      // A window of 0 on an image model, and an entry with no limit: nothing known.
      expect(windowOf(catalog, "lab", "model-d")).toEqual(emptyInputWindow());
      expect(windowOf(catalog, "lab-coding-plan", "model-a")).toEqual(emptyInputWindow());
      // Without an import date, none is published.
      const undated = resolve(input([], { upstream: windowUpstream() }));
      expect(windowOf(undated.catalog, "lab", "model-a")).toMatchObject({ source: "models.dev", date: null, documented_date: null });
    });

    it("takes nothing from the entry an added entry inherits from, and reads a measured window as a measurement", () => {
      const { catalog } = resolved();
      const m1 = catalog["lab-login"]!.models.m1!;
      expect(ext(m1).inherited?.from).toBe("lab/model-a");
      expect(m1.limit).toBeUndefined();
      expect(windowOf(catalog, "lab-login", "m1")).toMatchObject({ tokens: 190000, basis: "measured", bound: "at_least", scope: "input", source: "providers.dev", date: "2026-11-08", documented_tokens: null, measured_refused: 195000, evaluations: 1 });
      const m2 = catalog["lab-login"]!.models.m2!;
      expect([m2.limit, ext(m2).limits.from_measurement]).toEqual([{ context: 1000000, output: 32000 }, ["context", "output"]]);
      expect(windowOf(catalog, "lab-login", "m2")).toMatchObject({ tokens: 1000000, basis: "measured", bound: "limit", scope: "window", documented_tokens: null, documented_status: null, measured_kind: "window" });
    });

    it("keeps a row that does not count in limits.measured, in no item, and reports it once", () => {
      const { catalog, issues } = resolved();
      const model = catalog.lab!.models["model-a"]!;
      expect(ext(model).limits.measured).toEqual([expect.objectContaining({ input_accepted: 930000, input_refused: null, context: null, input_read: null })]);
      expect(ext(model).limits.input_window).toMatchObject({ basis: "documented", tokens: 200000, documented_status: null, evaluations: 0, measurements: [] });
      expect(issues.filter((issue) => issue.code === "limit-not-counted")).toEqual([
        { level: "notice", code: "limit-not-counted", target: "lab/model-a#limits", message: expect.stringMatching(/^The limit evaluation of lab\/model-a by direct on lab-api \(2026-11-09\) states input_accepted 930000, and gives no input window/) },
      ]);
      // An evaluation of the output alone is not reported.
      const output: ObservedFile = { ...limits, limits: [{ route: "lab-api", client: "direct", model: "model-b", models_dev: "lab/model-b", output: 8000, source: "results/limits-2026-11-09/l.jsonl" }] };
      expect(resolve(input([], { observed: output, routes, labels: directLabel })).issues.filter((issue) => issue.code === "limit-not-counted")).toEqual([]);
    });

    it("keeps the rules of 2.6 on every entry", () => {
      const { catalog } = resolved();
      for (const provider of Object.values(catalog)) {
        for (const model of Object.values(provider.models)) {
          const limits = ext(model).limits;
          expect(inputWindowRuleBreaks(limits.input_window, model.limit, limits.from_measurement, limits.measured), `${provider.id}/${model.id}`).toEqual([]);
        }
      }
    });

    it("keeps the previous limits and evidence after clearing non-positive token limits", () => {
      const { catalog } = resolved();
      const now = Object.fromEntries(Object.values(catalog).flatMap((provider) => Object.values(provider.models).map((model) => {
        const extension = ext(model);
        // Since 1.4.0 a limit evaluation also names its client's kind; every other key is as it was.
        expect(extension.limits.measured.every((item) => item.client_kind === "direct")).toBe(true);
        const measured = extension.limits.measured.map(({ client_kind: _kind, ...item }) => item);
        return [`${provider.id}/${model.id}`, { limit: model.limit ?? null, measured, from_measurement: extension.limits.from_measurement, verified: extension.verified, origin: extension.origin }];
      })));
      expect(now).toEqual({ ...BEFORE_INPUT_WINDOW, "lab/model-d": { ...BEFORE_INPUT_WINDOW["lab/model-d"], limit: {} } });
    });
  });
});
