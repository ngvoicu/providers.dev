import { describe, expect, it } from "vitest";
import { emptyCacheLifetime } from "../src/core/cache.ts";
import { CacheLifetimeRecordSchema } from "../src/core/contract.ts";
import { summarize } from "../src/core/entries.ts";
import type { Json, JsonObject } from "../src/core/merge.ts";
import { resolve } from "../src/core/resolve.ts";
import { MeasurementLabels, ObservedFile as ObservedFileSchema, OverrideFile as OverrideFileSchema, ext, type AuthoredProvider, type ObservedFile, type OverrideFile, type UpstreamCatalog } from "../src/core/schema.ts";
import { lifetimeRuleBreaks, observedRun, settingIdOf } from "./helpers.ts";
import { PUBLISHED, directLabel, evidence, input, login, observed, routes, upstream } from "./resolve-fixtures.ts";

describe("resolve: measurements", () => {
  describe("the cache lifetime record", () => {
    const documentedUpstream = (): UpstreamCatalog => {
      const catalog = upstream();
      catalog.lab!.models["model-a"]!.capabilities = { cache: { explicit: { ttl: ["5m", "1h"] } } };
      catalog.lab!.models["model-b"]!.capabilities = { cache: false };
      catalog.lab!.models["model-c"] = { id: "model-c", name: "Model C", capabilities: { cache: { implicit: { ttl: ["30m"] } } } };
      return catalog;
    };
    const run = (id: string, checks: { age_s: number; warm: number; total: number }[], more: Partial<ObservedFile["cache"][number]> = {}) => observedRun({
      id, route: "lab-api", client: "direct", model: "model-a", models_dev: "lab/model-a", date: "2026-11-07", source: `results/${id}.json`, control: { warm: 1, total: 1 }, checks, latest: true, ...more,
    });

    it("gives the measured entry a measured item and its two profiles, and the others the empty record", () => {
      const { catalog, issues } = resolve(input([], { observed, routes, labels: directLabel, additions: [login], upstreamDate: "2026-11-15" }));
      const lifetime = ext(catalog.lab!.models["model-a"]!).cache.lifetime;
      expect(lifetime.lifetimes).toEqual([
        {
          retention_profile: "short", basis: "measured", source: "providers.dev", date: "2026-11-05", lifetime_s: 300, mode: null, documented_as: null,
          client: "direct", client_label: "Straight to the provider", parameter: null, value: null, asked_by: null, setting_id: settingIdOf({}), request_settings: {}, added_by_proxy: {}, evaluations: 1, evaluation_ids: ["run-1"], checks: 3, hits: 3,
          tested_from_s: 300, first_miss_s: null, results: [{ kind: "timed", age_s: 300, hits: 3, checks: 3, hit_rate_pct: 100 }],
          client_kind: "direct", chosen: true,
        },
      ]);
      expect(lifetime.short).toEqual({ safe_s: 300, basis: "measured", source: "providers.dev", date: "2026-11-05", documented_s: null, measured_s: 300, documented_status: null, clients: 1, evaluations: 1, checks: 3, hits: 3, checks_inside: null, hits_inside: null, tested_from_s: 300, first_miss_s: null });
      expect(lifetime.long).toEqual(emptyCacheLifetime().long);
      // Nobody evaluated it and nothing is documented: the record of an entry nothing is known about.
      expect(ext(catalog.lab!.models["model-b"]!).cache.lifetime).toEqual(emptyCacheLifetime());
      // The run on the login route has no result: it stays in the evaluations of the added entry and counts for no lifetime.
      expect(ext(catalog["lab-login"]!.models.a!).cache.evaluations.map((item) => item.id)).toEqual(["run-2"]);
      expect(ext(catalog["lab-login"]!.models.a!).cache.lifetime).toEqual(emptyCacheLifetime());
      // The cache record has five keys (findings since 1.14.0); verified and origin are as they were.
      const model = catalog.lab!.models["model-a"]!;
      expect(Object.keys(ext(model).cache)).toEqual(["documented", "retention", "lifetime", "evaluations", "findings"]);
      expect(ext(model).verified).toBe("2026-11-05");
      expect(summarize("lab", model, 0, PUBLISHED).origin).toBe("modified");
      expect(issues.filter((issue) => ["lifetime-differs", "unparsed-lifetime", "retention-lifetime-differs"].includes(issue.code))).toEqual([]);
    });

    it("names models.dev and the import date on a documented lifetime, and makes two items of 0 for an entry that does not cache", () => {
      const { catalog, issues } = resolve(input([], { upstream: documentedUpstream(), upstreamDate: "2026-11-15" }));
      const a = catalog.lab!.models["model-a"]!;
      const lifetime = ext(a).cache.lifetime;
      expect(lifetime.lifetimes.map((item) => [item.retention_profile, item.basis, item.source, item.date, item.lifetime_s, item.mode, item.documented_as])).toEqual([
        ["short", "documented", "models.dev", "2026-11-15", 300, "explicit", "5m"],
        ["long", "documented", "models.dev", "2026-11-15", 3600, "explicit", "1h"],
      ]);
      expect(lifetime.short).toMatchObject({ safe_s: 300, basis: "documented", source: "models.dev", date: "2026-11-15" });
      expect(lifetime.long).toMatchObject({ safe_s: 3600, basis: "documented", source: "models.dev", date: "2026-11-15" });
      // A documented lifetime is not providers.dev's evidence: the entry stays as imported.
      expect(summarize("lab", a, 0, PUBLISHED)).toMatchObject({ origin: "upstream", verified: null });
      const b = ext(catalog.lab!.models["model-b"]!).cache.lifetime;
      expect(b.lifetimes.map((item) => [item.retention_profile, item.lifetime_s, item.mode, item.documented_as, item.source])).toEqual([["short", 0, null, null, "models.dev"], ["long", 0, null, null, "models.dev"]]);
      expect([b.short.safe_s, b.short.basis, b.long.safe_s, b.long.basis]).toEqual([0, "documented", 0, "documented"]);
      expect(issues).toEqual([]);
    });

    it("names providers.dev and the evidence date where a correction sets the lifetime or the cache", () => {
      const corrections: OverrideFile = {
        provider: "lab",
        rules: [
          { models: ["model-a"], set: { capabilities: { cache: { explicit: { ttl: ["5m", "2h"] } } } }, reason: "documented lifetimes", evidence: [{ kind: "documented", url: "https://example.com/cache", date: "2026-11-09" }] },
          { models: ["model-c"], set: { capabilities: { cache: false } }, reason: "does not cache", evidence: [{ kind: "documented", url: "https://example.com/none", date: "2026-11-10" }] },
        ],
      };
      const { catalog } = resolve(input([corrections], { upstream: documentedUpstream(), upstreamDate: "2026-11-15" }));
      expect(ext(catalog.lab!.models["model-a"]!).provenance.map((change) => change.path)).toEqual(["capabilities.cache.explicit.ttl"]);
      expect(ext(catalog.lab!.models["model-a"]!).cache.lifetime.lifetimes.map((item) => [item.lifetime_s, item.source, item.date])).toEqual([[300, "providers.dev", "2026-11-09"], [7200, "providers.dev", "2026-11-09"]]);
      expect(ext(catalog.lab!.models["model-a"]!).cache.lifetime.long).toMatchObject({ safe_s: 7200, basis: "documented", source: "providers.dev", date: "2026-11-09" });
      const c = ext(catalog.lab!.models["model-c"]!).cache.lifetime;
      expect(c.lifetimes.map((item) => [item.retention_profile, item.lifetime_s, item.source, item.date])).toEqual([["short", 0, "providers.dev", "2026-11-10"], ["long", 0, "providers.dev", "2026-11-10"]]);
      // A correction of another field of the cache does not move the source of the lifetimes.
      const minTokens: OverrideFile = { provider: "lab", rules: [{ models: ["model-a"], set: { capabilities: { cache: { explicit: { min_tokens: 2048 } } } }, reason: "minimum", evidence }] };
      const other = resolve(input([minTokens], { upstream: documentedUpstream(), upstreamDate: "2026-11-15" }));
      expect(ext(other.catalog.lab!.models["model-a"]!).cache.lifetime.lifetimes.map((item) => item.source)).toEqual(["models.dev", "models.dev"]);
    });

    it("names providers.dev on an added entry that documents a lifetime, and gives none to one that names an upstream entry", () => {
      const added: AuthoredProvider = {
        id: "lab-login", name: "Lab login", access: "subscription", access_basis: "a login", evidence,
        models: [
          { id: "own", fields: { capabilities: { cache: { implicit: { ttl: ["1h"] } } } }, evidence: [{ kind: "documented", url: "https://example.com/login", date: "2026-11-12" }, { kind: "listed", url: "https://example.com/list", date: "2026-11-14" }, { kind: "measured", url: "https://example.com/run", date: "2026-11-12" }] },
          { id: "named", inherits: "lab/model-a", evidence: [{ ...evidence[0]!, kind: "measured" as const }] },
        ],
      };
      const { catalog } = resolve(input([], { upstream: documentedUpstream(), additions: [added], upstreamDate: "2026-11-15" }));
      const own = ext(catalog["lab-login"]!.models.own!).cache.lifetime;
      expect(own.lifetimes.map((item) => [item.retention_profile, item.lifetime_s, item.mode, item.source, item.date])).toEqual([["short", 3600, "implicit", "providers.dev", "2026-11-12"]]);
      expect(own.short).toMatchObject({ safe_s: 3600, basis: "documented", source: "providers.dev", date: "2026-11-12" });
      // lab/model-a documents 5m and 1h; the added entry takes its identity only, never its cache behaviour.
      expect(ext(catalog["lab-login"]!.models.named!).cache.lifetime).toEqual(emptyCacheLifetime());
    });

    it("leaves a run marked as lacking, or one that is neither the latest nor the one that stands, out of every item", () => {
      const runs: ObservedFile = {
        ...observed,
        cache: [run("kept", [{ age_s: 300, warm: 3, total: 3 }]), run("lacking", [{ age_s: 150, warm: 0, total: 3 }], { lacks: "patch" }), run("older", [{ age_s: 150, warm: 0, total: 3 }], { latest: false, stands: false })],
      };
      const { catalog } = resolve(input([], { observed: runs, routes, labels: directLabel, additions: [login] }));
      const lifetime = ext(catalog.lab!.models["model-a"]!).cache.lifetime;
      expect(lifetime.lifetimes.flatMap((item) => item.evaluation_ids)).toEqual(["kept"]);
      expect(lifetime.short).toMatchObject({ safe_s: 300, evaluations: 1 });
    });

    it("reads groundtruth's reading of each run for its item, and the pooled lifetime off the checks: no lifetime-differs", () => {
      const runs: ObservedFile = {
        ...observed,
        cache: [
          // The checks alone give 600: the pooled lifetime. groundtruth's 300 is the run's own, published on its item.
          run("read", [{ age_s: 300, warm: 3, total: 3 }, { age_s: 600, warm: 3, total: 3 }], { all_warm_through_s: 300, first_miss_s: null }),
          // A run that does not count gives no lifetime, whatever its checks.
          run("held", [{ age_s: 300, warm: 3, total: 3 }], { counts: false, all_warm_through_s: null, why_not: "thin", thin_ages_s: [300], stands: false, options: { reasoning: "low" } }),
        ],
      };
      const { catalog, issues } = resolve(input([], { observed: runs, routes, labels: directLabel, additions: [login] }));
      const cache = ext(catalog.lab!.models["model-a"]!).cache;
      expect(cache.lifetime.lifetimes.map((item) => [item.evaluation_ids, item.lifetime_s])).toEqual([[["read"], 300]]);
      expect(cache.lifetime.short).toMatchObject({ safe_s: 600, evaluations: 1 });
      expect(cache.evaluations.find((item) => item.id === "held")).toMatchObject({ counts: false, lifetime_s: null, why_not: "thin", thin_ages_s: [300], stands: false });
      expect(issues.filter((issue) => (issue.code as string) === "lifetime-differs")).toEqual([]);
    });

    it("reports a lifetime that is not a whole number of seconds, makes no item of it, and keeps the record valid", () => {
      const catalog = documentedUpstream();
      catalog.lab!.models["model-c"]!.capabilities = { cache: { explicit: { ttl: ["500ms"] } } };
      const result = resolve(input([], { upstream: catalog }));
      expect(result.issues).toEqual([expect.objectContaining({ level: "notice", code: "unparsed-lifetime", target: "lab/model-c#capabilities.cache.explicit.ttl" })]);
      const lifetime = ext(result.catalog.lab!.models["model-c"]!).cache.lifetime;
      expect(lifetime).toEqual(emptyCacheLifetime());
      expect(CacheLifetimeRecordSchema.safeParse(lifetime).success).toBe(true);
      // The text stays readable where models.dev wrote it.
      expect(result.catalog.lab!.models["model-c"]!.capabilities).toEqual({ cache: { explicit: { ttl: ["500ms"] } } });
    });

    it("dates a documented lifetime of an added entry by its newest evidence, a declaration made for it included", () => {
      const dated = (date: string) => ({ kind: "documented" as const, url: `https://example.com/docs/${date}`, date });
      const declaration = {
        support: "supported" as const, parameter: { name: "cache_control.ttl", location: "Cache marker" }, accepted_values: ["5m", "1h"], default: "5m",
        profiles: [{ profile: "short" as const, value: "5m" }, { profile: "long" as const, value: "1h" }], conditions: [], evidence: [{ ...dated("2026-11-14"), note: "The documented request field." }],
      };
      const added: AuthoredProvider = {
        id: "added", name: "Added", access: "api", access_basis: "fixture", evidence: [dated("2026-11-01")],
        models: [{ id: "m", fields: { capabilities: { cache: { explicit: { ttl: ["5m", "1h"] } } } }, evidence: [dated("2026-11-01")], cache_retention: declaration }],
      };
      const { catalog } = resolve(input([], { additions: [added] }));
      const extension = ext(catalog.added!.models.m!);
      expect(extension.evidence.map((source) => source.date)).toEqual(["2026-11-01", "2026-11-14"]);
      expect(extension.cache.lifetime.lifetimes.map((item) => [item.lifetime_s, item.source, item.date])).toEqual([[300, "providers.dev", "2026-11-14"], [3600, "providers.dev", "2026-11-14"]]);
      expect([extension.cache.lifetime.short.date, extension.cache.lifetime.long.date]).toEqual(["2026-11-14", "2026-11-14"]);
    });

    it("refuses a run that contradicts itself, and one without the counting fields", () => {
      const file = (cache: object[]) => ({ ...observed, cache });
      const good = run("good", [{ age_s: 300, warm: 3, total: 3 }, { age_s: 600, warm: 1, total: 3 }]);
      expect(ObservedFileSchema.safeParse(file([good])).success).toBe(true);
      const refused = (more: object): string[] => {
        const parsed = ObservedFileSchema.safeParse(file([{ ...good, ...more }]));
        return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
      };
      // A number on a run that does not count; no number on one that counts.
      expect(refused({ counts: false, why_not: "thin", stands: false })).toEqual([expect.stringMatching(/does not count and has all_warm_through_s 300/)]);
      expect(refused({ all_warm_through_s: null })).toEqual([expect.stringMatching(/counts and has no all_warm_through_s/)]);
      // A value above 0 that is not below its first miss.
      expect(refused({ first_miss_s: 300 })).toEqual([expect.stringMatching(/all_warm_through_s 300, not below its first_miss_s 300/)]);
      // stands on a run that does not count.
      expect(refused({ counts: false, all_warm_through_s: null, why_not: "thin", stands: true })).toEqual([expect.stringMatching(/stands and does not count/)]);
      // why_not exactly where the run does not count.
      expect(refused({ why_not: "thin" })).toEqual([expect.stringMatching(/counts and says why not/)]);
      // A value of 0 with its first miss at once is a run that counts.
      expect(refused({ all_warm_through_s: 0, first_miss_s: 0 })).toEqual([]);
      // groundtruth's fields are required: a file without them is refused, so the sync keeps the last good one.
      const { counts: _counts, ...without } = good;
      expect(ObservedFileSchema.safeParse(file([without])).success).toBe(false);
      const { counting_rules: _rules, ...noRules } = file([good]);
      expect(ObservedFileSchema.safeParse(noRules).success).toBe(false);
    });

    // The seven runs of groundtruth's design (docs/counting-rules.md, section 3), with their checks and the fields its
    // builder wrote for them on its counting-rules branch (fe8a5e7), on entries of an added login.
    it("publishes the seven runs of section 3 as groundtruth reads them", () => {
      type Checks = [number, number, number][];
      const made = (id: string, client: string, model: string, date: string, control: [number, number], checks: Checks, fields: Partial<ObservedFile["cache"][number]>, options: JsonObject = { reasoning: "low" }) => ({
        id, route: "lab-login", client, model, base_model: "lab/model-a", date, source: `results/${id}.json`, options, latest: true,
        control: { warm: control[0], total: control[1] }, checks: checks.map(([age_s, warm, total]) => ({ age_s, warm, total })), unchecked_documented_age_s: null, ...fields,
      });
      const counted = (value: number, miss: number | null, from: number | null, more: Partial<ObservedFile["cache"][number]> = {}) => ({ counts: true, all_warm_through_s: value, first_miss_s: miss, tested_from_s: from, why_not: null, thin_ages_s: [], unchecked_between_s: null, stands: true, ...more });
      const runs = [
        // A2: a cold first control, one warm control in a fresh session (with A1): 0, first miss at once.
        made("agent-gateway-2026-11-27/A2", "pi+cliproxyapi", "astra", "2026-11-27", [1, 2], [[1500, 3, 3], [2100, 1, 3], [3300, 3, 3], [3900, 1, 3], [7200, 2, 3]], counted(0, 0, 1500)),
        made("own-clients-2026-11-23/CX2", "codex-cli", "astra", "2026-11-23", [1, 1], [[150, 3, 3], [300, 3, 3], [450, 3, 3], [600, 3, 3], [900, 3, 3], [1200, 3, 3], [1500, 2, 3], [1800, 3, 3]], counted(1200, 1500, 150)),
        // DV13 and DV16: the own client's own run, 1 of 2 at once: 0, the entry's value.
        made("own-clients-2026-11-24/DV13", "devin-cli", "argon", "2026-11-24", [1, 2], [[150, 3, 3], [300, 3, 3], [450, 0, 3]], counted(0, 0, 150)),
        made("own-clients-2026-11-24/DV16", "devin-cli", "wonder", "2026-11-24", [1, 2], [[150, 2, 3], [300, 0, 3]], counted(0, 0, 150)),
        // CL4: the probe through Provimux, 1 of 2 at once: 0; the entry is CX6's 2.5 min.
        made("logins-long-2026-11-17/CL4", "cliproxyapi", "luna", "2026-11-17", [1, 2], [[150, 1, 3], [300, 3, 3]], counted(0, 0, 150), {}),
        made("own-clients-2026-11-24/CX6", "codex-cli", "luna", "2026-11-24", [1, 1], [[150, 3, 3], [300, 2, 3]], counted(150, 300, 150)),
        // CX3 is held back (one on-time check at 2.5, 5 and 7.5 min); H1, older, of the same setting, stands.
        made("own-clients-2026-11-24/CX3", "codex-cli", "sol", "2026-11-24", [1, 1], [[150, 1, 1], [300, 1, 1], [450, 1, 1], [600, 1, 3], [900, 1, 1]], { counts: false, all_warm_through_s: null, first_miss_s: 600, tested_from_s: 150, why_not: "thin", thin_ages_s: [150, 300, 450], unchecked_between_s: null, stands: false }),
        made("harness-2026-11-07/H1", "codex-cli", "sol", "2026-11-07", [1, 1], [[300, 3, 3], [900, 2, 3], [1800, 3, 3]], counted(300, 900, 300, { latest: false })),
        // N1c and DV11: two settings of the Devin CLI on one entry, two rows; the lowest is the value.
        made("devin-cache-investigation-2026-11-09/N1c", "devin-cli", "nemotron", "2026-11-09", [0, 1], [[120, 0, 2]], counted(0, 0, 120), { reasoning: "medium" }),
        made("own-clients-2026-11-23/DV11", "devin-cli", "nemotron", "2026-11-23", [1, 1], [[150, 3, 3], [300, 3, 3], [43200, 3, 3]], counted(43200, null, 150), { reasoning: "none" }),
        // M3 and LM2: Spark with 24 h asked by Provimux; M3 checked nothing between 5 min and 1 h.
        made("meta-24h-2026-11-10/M3", "pi+cliproxyapi", "spark", "2026-11-10", [1, 1], [[300, 3, 3], [3600, 0, 3], [14400, 0, 3]], counted(300, 3600, 300, { unchecked_between_s: [300, 3600], added_by_proxy: { prompt_cache_retention: "24h" } }), { prompt_cache_retention: "24h", reasoning: "low" }),
        made("logins-2026-11-17/LM2", "cliproxyapi", "spark", "2026-11-17", [1, 1], [[150, 3, 3], [300, 3, 3], [450, 3, 3], [600, 3, 3], [900, 2, 3], [1800, 0, 3]], counted(600, 900, 150, { added_by_proxy: { prompt_cache_retention: "24h" } }), { prompt_cache_retention: "24h" }),
      ].map(observedRun);
      // Each is what groundtruth's builder wrote; the tests' own reading of the rules gives the same.
      const file = ObservedFileSchema.parse({ ...observed, cache: runs });
      const labels = {
        clients: {
          "codex-cli": { id: "codex-cli", label: "Codex CLI", kind: "own_client" as const },
          "devin-cli": { id: "devin-cli", label: "Devin CLI", kind: "own_client" as const },
          cliproxyapi: { id: "cliproxyapi", label: "the probe, through Provimux", kind: "proxy" as const },
          "pi+cliproxyapi": { id: "agent+cliproxyapi", label: "Pi, through Provimux", kind: "proxy" as const },
        },
        omit_note_parts_mentioning: [],
      };
      const { catalog, issues } = resolve(input([], { observed: file, routes, labels, additions: [login] }));
      expect(issues.filter((issue) => (issue.code as string) === "lifetime-differs")).toEqual([]);
      const entry = (model: string) => ext(catalog["lab-login"]!.models[model]!);
      const value = (model: string, profile: "cache_short" | "cache_long" = "cache_short") => {
        const safe = entry(model).safe[profile];
        return [safe.value, safe.sources.find((item) => item.source === "measured")?.evaluation_id ?? null];
      };
      const items = (model: string) => entry(model).cache.lifetime.lifetimes.filter((item) => item.basis === "measured").map((item) => [item.evaluation_ids.join(), item.lifetime_s, item.first_miss_s, item.chosen]);
      for (const model of ["astra", "argon", "wonder", "luna", "sol", "nemotron", "spark"]) {
        const cache = entry(model).cache;
        expect(lifetimeRuleBreaks(cache.lifetime, cache.evaluations, cache.documented, "subscription"), model).toEqual([]);
      }
      // A2: 0, first miss at once; on a login it pools with CX2 (one setting): 2 of 3 at once, then 20 of 21 to 20
      // minutes and 8 of 9 at 25 and 30: 30 minutes, from no single evaluation.
      expect(items("astra")).toEqual([["agent-gateway-2026-11-27/A2", 0, 0, true], ["own-clients-2026-11-23/CX2", 1200, 1500, true]]);
      expect(value("astra")).toEqual([1800, null]);
      expect(entry("astra").cache.lifetime.short).toMatchObject({ safe_s: 1800, clients: 2, evaluations: 2, date: "2026-11-27", first_miss_s: 0 });
      // DV13: 0 on its own (1 of 2 at once); pooled, 4 of 5 to 2.5 minutes and 7 of 8 to 5: 5 minutes. DV16: 0 either way.
      expect(value("argon")).toEqual([300, "own-clients-2026-11-24/DV13"]);
      expect(items("wonder")).toEqual([["own-clients-2026-11-24/DV16", 0, 0, true]]);
      expect(value("wonder")).toEqual([0, "own-clients-2026-11-24/DV16"]);
      // CL4 (no options) and CX6 (reasoning low) are two settings, each pooled alone: CL4's 5 of 8 gives 0, the lower.
      expect(items("luna")).toEqual([["logins-long-2026-11-17/CL4", 0, 0, true], ["own-clients-2026-11-24/CX6", 150, 300, true]]);
      expect(value("luna")).toEqual([0, "logins-long-2026-11-17/CL4"]);
      // Sol: CX3 held back and published; H1 of 2026-11-07 stands and pools alone: 5 of 6 from 15 to 30 minutes, 30 min.
      expect(entry("sol").cache.evaluations.map((run) => [run.id, run.counts, run.stands, run.why_not])).toEqual([
        ["own-clients-2026-11-24/CX3", false, false, "thin"],
        ["harness-2026-11-07/H1", true, true, null],
      ]);
      expect(items("sol")).toEqual([["harness-2026-11-07/H1", 300, 900, true]]);
      expect(value("sol")).toEqual([1800, "harness-2026-11-07/H1"]);
      expect(entry("sol").cache.lifetime.short).toMatchObject({ safe_s: 1800, date: "2026-11-07", first_miss_s: 900 });
      // Nemotron: two rows of the Devin CLI, one per setting; the lowest (reasoning medium) is the value.
      const nemotron = entry("nemotron").cache.lifetime.lifetimes.filter((item) => item.basis === "measured");
      expect(nemotron.map((item) => [item.request_settings, item.lifetime_s, item.chosen]).sort((a, b) => Number(a[1]) - Number(b[1]))).toEqual([[{ reasoning: "medium" }, 0, true], [{ reasoning: "none" }, 43200, true]]);
      expect(new Set(nemotron.map((item) => item.setting_id)).size).toBe(2);
      expect(value("nemotron")).toEqual([0, "devin-cache-investigation-2026-11-09/N1c"]);
      // Spark, long: 5 min from M3, marked; LM2 10 min, no mark.
      expect(value("spark", "cache_long")).toEqual([300, "meta-24h-2026-11-10/M3"]);
      expect(entry("spark").cache.evaluations.map((run) => [run.id, run.unchecked_between_s])).toEqual([["logins-2026-11-17/LM2", null], ["meta-24h-2026-11-10/M3", [300, 3600]]]);
    });

    it("reports a documented lifetime that is not a duration, and does not make an item of it", () => {
      const catalog = documentedUpstream();
      catalog.lab!.models["model-c"]!.capabilities = { cache: { implicit: { ttl: ["5m-10m", "1h"] }, explicit: { ttl: ["about an hour"] } } };
      const result = resolve(input([], { upstream: catalog }));
      expect(result.issues).toEqual([
        expect.objectContaining({ level: "notice", code: "unparsed-lifetime", target: "lab/model-c#capabilities.cache.implicit.ttl" }),
        expect.objectContaining({ level: "notice", code: "unparsed-lifetime", target: "lab/model-c#capabilities.cache.explicit.ttl" }),
      ]);
      expect(ext(result.catalog.lab!.models["model-c"]!).cache.lifetime.lifetimes.map((item) => item.documented_as)).toEqual(["1h"]);
    });

    it("reports a retention option whose lifetime is not the documented lifetime of its profile", () => {
      const source = { kind: "documented" as const, url: "https://example.com/api-reference", date: "2026-11-14", note: "The reference names the field and its values." };
      const control = (longSeconds: number) => ({
        id: "cache.retention", support: "supported", when: null,
        bindings: [{ location: "body", path: "/cache_control/ttl", scope: "content_block" }],
        options: [
          { value: null, attributes: { retention_s: 300, profile: "short" }, settings: null, when: null },
          { value: "1h", attributes: { retention_s: longSeconds, profile: "long" }, settings: null, when: null },
        ],
        default: { value: "5m" }, conditions: [], evidence: [source],
      });
      const file = (longSeconds: number) => OverrideFileSchema.parse({ provider: "lab", rules: [{ models: ["model-a"], request_controls: [control(longSeconds)], reason: "The provider documents the field", evidence }] });
      expect(resolve(input([file(3600)], { upstream: documentedUpstream() })).issues).toEqual([]);
      expect(resolve(input([file(7200)], { upstream: documentedUpstream() })).issues).toEqual([
        expect.objectContaining({ level: "notice", code: "retention-lifetime-differs", target: "lab/model-a#request_controls.cache.retention" }),
      ]);
    });

    const documenting = (ttl: string[]): UpstreamCatalog => {
      const catalog = upstream();
      catalog.lab!.models["model-a"]!.capabilities = { cache: { explicit: { ttl } } };
      return catalog;
    };

    it("puts an evaluation in short by the seconds of the shortest documented lifetime the record counts, not by its first text", () => {
      // 500ms is no documented lifetime (whole seconds only): the shortest is 5m, and an evaluation that asked for 5m is short.
      const runs: ObservedFile = {
        ...observed,
        cache: [
          run("asks-5m", [{ age_s: 150, warm: 0, total: 1 }], { options: { ttl: "5m" } }),
          run("asks-500ms", [{ age_s: 150, warm: 3, total: 3 }], { options: { ttl: "500ms" } }),
        ],
      };
      const { catalog, issues } = resolve(input([], { upstream: documenting(["500ms", "5m"]), observed: runs, routes, labels: directLabel, additions: [login] }));
      const cache = ext(catalog.lab!.models["model-a"]!).cache;
      // A lifetime asked for that does not come to whole seconds is long.
      expect(cache.evaluations.map((item) => [item.id, item.retention_profile])).toEqual([["asks-500ms", "long"], ["asks-5m", "short"]]);
      // Its miss at 150 s, inside 300 s, contradicts the documented lifetime.
      expect(cache.lifetime.short).toEqual({
        safe_s: 0, basis: "measured", source: "providers.dev", date: "2026-11-07", documented_s: 300, measured_s: 0, documented_status: "contradicted",
        clients: 1, evaluations: 1, checks: 2, hits: 1, checks_inside: 2, hits_inside: 1, tested_from_s: 150, first_miss_s: 150,
      });
      expect(cache.lifetime.long).toMatchObject({ safe_s: 150, basis: "measured", documented_s: null, measured_s: 150, evaluations: 1 });
      expect(issues.map((issue) => issue.code)).toEqual(["unparsed-lifetime"]);
    });

    it("puts an evaluation in short when its lifetime is the shortest one in seconds, however either is written and in whatever order", () => {
      const runs: ObservedFile = { ...observed, cache: [run("asks-1m", [{ age_s: 30, warm: 0, total: 1 }], { options: { ttl: "1m" } })] };
      const record = (ttl: string[], overrides: OverrideFile[] = []) => ext(resolve(input(overrides, { upstream: documenting(ttl), observed: runs, routes, labels: directLabel, additions: [login] })).catalog.lab!.models["model-a"]!).cache;
      const first = record(["60s", "1m"]);
      const reversed = record(["1m", "60s"]);
      expect(first.evaluations[0]!.retention_profile).toBe("short");
      expect(reversed.evaluations[0]!.retention_profile).toBe("short");
      expect(first.lifetime.short).toMatchObject({ safe_s: 0, basis: "measured", documented_s: 60, measured_s: 0, checks_inside: 2, hits_inside: 1 });
      expect(first.lifetime.lifetimes.map((item) => [item.retention_profile, item.basis, item.documented_as ?? item.value])).toEqual([["short", "documented", "1m"], ["short", "documented", "60s"], ["short", "measured", "1m"]]);
      expect(reversed.lifetime).toEqual(first.lifetime);
      // A profile declared on the entry's retention option still decides first.
      const declaration = {
        support: "supported", parameter: { name: "cache_control.ttl", location: "Cache marker" }, accepted_values: ["1m"], default: null,
        profiles: [{ profile: "long", value: "1m" }], conditions: [], evidence: [{ kind: "documented", url: "https://example.com/retention", date: "2026-11-14", note: "The fixture documentation." }],
      };
      const declared = OverrideFileSchema.parse({ provider: "lab", rules: [{ models: ["model-a"], cache_retention: declaration, reason: "Declared", evidence }] });
      expect(record(["60s", "1m"], [declared]).evaluations[0]!.retention_profile).toBe("long");
    });

    // OpenAI's minimum cache lifetime for a request, sent as {"prompt_cache_options": {"ttl": "12h"}}: the run of
    // groundtruth 8dec117 on openai/gpt-6.1-sol, warm through 12 hours and cold at 24, on an entry documenting 30m and 12h.
    const twelveHours = [{ age_s: 1800, warm: 3, total: 3 }, { age_s: 21600, warm: 3, total: 3 }, { age_s: 43200, warm: 3, total: 3 }, { age_s: 86400, warm: 0, total: 3 }];
    const openai = (options: JsonObject, overrides: OverrideFile[] = []) => {
      const runs: ObservedFile = { ...observed, cache: [run("sol-12h", twelveHours, { options })] };
      return ext(resolve(input(overrides, { upstream: documenting(["30m", "12h"]), observed: runs, routes, labels: directLabel, additions: [login] })).catalog.lab!.models["model-a"]!).cache;
    };
    const asked = (cache: ReturnType<typeof openai>) => cache.evaluations.map((item) => [item.retention_profile, item.parameter, item.value]);

    it("puts an evaluation that sent prompt_cache_options.ttl=12h in long, beside the documented 12 hours, with the field it sent", () => {
      const cache = openai({ prompt_cache_options: { ttl: "12h" } });
      expect(asked(cache)).toEqual([["long", "prompt_cache_options.ttl", "12h"]]);
      expect(cache.evaluations[0]!.request_settings).toEqual({ prompt_cache_options: { ttl: "12h" } });
      expect(cache.lifetime.long).toMatchObject({ safe_s: 43200, basis: "measured", documented_s: 43200, measured_s: 43200, documented_status: "not_contradicted", evaluations: 1 });
      expect(cache.lifetime.short).toMatchObject({ safe_s: 1800, basis: "documented", documented_s: 1800, measured_s: null, evaluations: 0 });
      expect(cache.lifetime.lifetimes.filter((item) => item.basis === "measured").map((item) => [item.retention_profile, item.parameter, item.value, item.lifetime_s, item.first_miss_s]))
        .toEqual([["long", "prompt_cache_options.ttl", "12h", 43200, 86400]]);
      // The shortest documented lifetime asked for by the same field is short, as with the other two fields.
      expect(asked(openai({ prompt_cache_options: { ttl: "30m" } }))).toEqual([["short", "prompt_cache_options.ttl", "30m"]]);
      expect(asked(openai({ ttl: "12h" }))).toEqual([["long", "cache_control.ttl", "12h"]]);
      expect(asked(openai({ prompt_cache_retention: "12h" }))).toEqual([["long", "prompt_cache_retention", "12h"]]);
    });

    it("puts the same run with empty options in short, beside the documented 30 minutes: the measurement, which contradicts it", () => {
      const cache = openai({});
      expect(asked(cache)).toEqual([["short", null, null]]);
      expect(cache.lifetime.short).toMatchObject({ safe_s: 43200, basis: "measured", documented_s: 1800, measured_s: 43200, documented_status: "contradicted", evaluations: 1 });
      expect(cache.lifetime.long).toMatchObject({ safe_s: 43200, basis: "documented", measured_s: null, evaluations: 0 });
      // prompt_cache_options without a ttl asks for nothing either.
      expect(asked(openai({ prompt_cache_options: {} }))).toEqual([["short", null, null]]);
    });

    it("reads a malformed prompt_cache_options.ttl as it reads a malformed ttl", () => {
      // Not a string (or an empty one, or no object to hold it): no lifetime asked, short, as for ttl.
      for (const [value, ttl] of [[43200, 43200], [true, true], [null, null], ["", ""], [["12h"], ["12h"]], [{ seconds: 43200 }, { seconds: 43200 }]] as [Json, Json][]) {
        expect(asked(openai({ prompt_cache_options: { ttl: value } }))).toEqual([["short", null, null]]);
        expect(asked(openai({ ttl }))).toEqual([["short", null, null]]);
      }
      expect(asked(openai({ prompt_cache_options: "12h" }))).toEqual([["short", null, null]]);
      expect(asked(openai({ prompt_cache_options: ["12h"] }))).toEqual([["short", null, null]]);
      // A string that is not a duration: asked, and long, as for ttl.
      for (const value of ["twelve hours", "500ms", "12h-24h"]) {
        expect(asked(openai({ prompt_cache_options: { ttl: value } }))).toEqual([["long", "prompt_cache_options.ttl", value]]);
        expect(asked(openai({ ttl: value }))).toEqual([["long", "cache_control.ttl", value]]);
      }
    });

    it("lets a retention declaration on prompt_cache_options.ttl decide the profile of the evaluations that sent it", () => {
      const source = { kind: "documented" as const, url: "https://example.com/prompt-caching", date: "2026-11-14", note: "The guide names the field and its values." };
      const declared = (profile12h: "short" | "long") => OverrideFileSchema.parse({
        provider: "lab",
        rules: [{
          models: ["model-a"], reason: "The provider documents the field", evidence,
          request_controls: [{
            id: "cache.retention", support: "supported", when: null,
            bindings: [{ location: "body", path: "/prompt_cache_options/ttl", scope: "request" }],
            options: [
              { value: "30m", attributes: { retention_s: 1800, profile: "short" }, settings: null, when: null },
              { value: "12h", attributes: { retention_s: 43200, profile: profile12h }, settings: null, when: null },
            ],
            default: { value: "30m" }, conditions: [], evidence: [source],
          }],
        }],
      });
      expect(asked(openai({ prompt_cache_options: { ttl: "12h" } }, [declared("long")]))).toEqual([["long", "prompt_cache_options.ttl", "12h"]]);
      // The declaration is read for the field it names: a profile declared there decides first.
      expect(asked(openai({ prompt_cache_options: { ttl: "12h" } }, [declared("short")]))).toEqual([["short", "prompt_cache_options.ttl", "12h"]]);
      // The same value sent by another field is not what the declaration speaks of: decided in seconds.
      expect(asked(openai({ ttl: "12h" }, [declared("short")]))).toEqual([["long", "cache_control.ttl", "12h"]]);
    });

    it("makes the same lifetime record of every entry from inputs in reverse order, and whatever the locale's order of text", () => {
      const catalog = upstream();
      catalog.lab!.models["model-a"]!.capabilities = { cache: { implicit: { ttl: ["1h", "5m"] }, explicit: { ttl: ["300s", "1h", "60m", "500ms"] } } };
      catalog.lab!.models["model-b"]!.capabilities = { cache: false };
      catalog.lab!.models["model-c"] = { id: "model-c", name: "Model C", capabilities: { cache: { explicit: { ttl: ["60s", "1m", "2h"] } } } };
      // Two raw clients share a public id, with its one label.
      const labels = MeasurementLabels.parse({
        clients: { direct: { id: "direct", label: "Straight to the provider", kind: "direct" as const }, "direct-2": { id: "direct", label: "Straight to the provider", kind: "direct" as const }, "tool-x": { id: "gateway", label: "Through a gateway", kind: "direct" as const } },
      });
      const at = (model: string) => ({ model, models_dev: `lab/${model}` });
      const runs: ObservedFile = {
        ...observed,
        cache: [
          run("z", [{ age_s: 300, warm: 3, total: 3 }, { age_s: 150, warm: 3, total: 3 }, { age_s: 600, warm: 1, total: 3 }]),
          run("ä", [{ age_s: 150, warm: 3, total: 3 }, { age_s: 300, warm: 2, total: 3 }], { client: "direct-2" }),
          run("Z2", [{ age_s: 1800, warm: 3, total: 3 }, { age_s: 600, warm: 3, total: 3 }], { client: "tool-x", date: "2026-11-06", options: { ttl: "1h" } }),
          run("b", [{ age_s: 600, warm: 2, total: 3 }], { client: "tool-x", date: "2026-11-08", options: { ttl: "60m" } }),
          run("f", [{ age_s: 900, warm: 3, total: 3 }], { client: "tool-x", options: { prompt_cache_retention: "1h" } }),
          run("c", [{ age_s: 150, warm: 1, total: 3 }], { options: { ttl: "5m" } }),
          run("d", [{ age_s: 300, warm: 3, total: 3 }], { date: "2026-11-05", options: { ttl: "300s" } }),
          run("e", [{ age_s: 150, warm: 3, total: 3 }], { options: { ttl: "500ms" } }),
          run("g", [{ age_s: 30, warm: 0, total: 3 }], { ...at("model-c"), options: { ttl: "1m" } }),
          run("h", [{ age_s: 60, warm: 3, total: 3 }], { ...at("model-c"), client: "tool-x", options: { ttl: "60s" } }),
          run("i", [{ age_s: 600, warm: 3, total: 3 }, { age_s: 7200, warm: 0, total: 3 }], { ...at("model-c"), client: "direct-2", options: { ttl: "2h" } }),
          run("j", [{ age_s: 300, warm: 3, total: 3 }], { ...at("model-b") }),
          run("k", [{ age_s: 300, warm: 3, total: 3 }], { client: "tool-x", date: "2026-11-04" }),
        ],
      };
      const given = input([], { upstream: catalog, observed: runs, routes, labels, additions: [login], upstreamDate: "2026-11-15" });
      /** Every list of the input in reverse order, and every object with its keys in reverse order. */
      const reversed = <T>(value: T): T =>
        (Array.isArray(value) ? value.map(reversed).reverse() : value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reversed(item)])) : value) as T;
      const records = (result: ReturnType<typeof resolve>) =>
        Object.fromEntries(Object.values(result.catalog).flatMap((provider) => Object.values(provider.models).map((model) => [`${provider.id}/${model.id}`, ext(model).cache.lifetime])));
      const forward = resolve(given);
      const backward = resolve(reversed(given));
      const original = String.prototype.localeCompare;
      let otherLocale: ReturnType<typeof resolve>;
      try {
        // Another collation: every comparison by the locale the other way round.
        String.prototype.localeCompare = function (this: string, that: string) { return -original.call(this, that); } as typeof original;
        otherLocale = resolve(given);
      } finally {
        String.prototype.localeCompare = original;
      }
      // The evaluations as published are newest first, then by id in plain character order ("z" before "ä"), whatever the locale.
      const published = (result: ReturnType<typeof resolve>) => ext(result.catalog.lab!.models["model-a"]!).cache.evaluations;
      const order = published(forward).map((item) => [item.date, item.id] as const);
      expect(order).toEqual([...order].sort((x, y) => (x[0] === y[0] ? (x[1] < y[1] ? -1 : 1) : x[0] > y[0] ? -1 : 1)));
      expect(order.map(([, id]) => id).filter((id) => id === "z" || id === "ä")).toEqual(["z", "ä"]);
      expect(published(otherLocale).map((item) => item.id)).toEqual(published(forward).map((item) => item.id));
      expect(published(backward).map((item) => item.id)).toEqual(published(forward).map((item) => item.id));
      const a = records(forward)["lab/model-a"]!;
      expect(a.lifetimes.map((item) => [item.retention_profile, item.basis, item.documented_as ?? item.value, item.client, item.parameter])).toEqual([
        ["short", "documented", "5m", null, null],
        ["short", "documented", "300s", null, null],
        ["short", "measured", null, "direct", null],
        ["short", "measured", null, "gateway", null],
        ["short", "measured", "300s", "direct", "cache_control.ttl"],
        ["short", "measured", "5m", "direct", "cache_control.ttl"],
        ["long", "documented", "1h", null, null],
        ["long", "documented", "1h", null, null],
        ["long", "documented", "60m", null, null],
        ["long", "measured", "500ms", "direct", "cache_control.ttl"],
        ["long", "measured", "1h", "gateway", "cache_control.ttl"],
        ["long", "measured", "1h", "gateway", "prompt_cache_retention"],
        ["long", "measured", "60m", "gateway", "cache_control.ttl"],
      ]);
      expect(a.lifetimes[2]).toMatchObject({ client_label: "Straight to the provider", evaluation_ids: ["z", "ä"], lifetime_s: 150 });
      // 1m and 60s are two values asked, each pooled alone; the lower pool, g's (cold at 30 s), gives the value.
      expect(records(forward)["lab/model-c"]!.short).toMatchObject({ documented_s: 60, measured_s: 0, safe_s: 0, clients: 1 });
      expect(records(backward)).toEqual(records(forward));
      expect(records(otherLocale)).toEqual(records(forward));
    });
  });
});
