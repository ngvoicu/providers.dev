// One safe value per quantity (design/sources-side-by-side.md, section 11, cases 1 to 9): the rule.
// Every fixture is written out here; nothing is read from data/.
import { describe, expect, it } from "vitest";
import { buildIndex } from "../src/core/entries.ts";
import { priceAdditionsNote } from "../src/core/safe-view.ts";
import { windowMeasurement, type InputWindowMeasurement } from "../src/core/limits.ts";
import { priceParts, pricingOf } from "../src/core/policies.ts";
import { resolve, type ResolveInput } from "../src/core/resolve.ts";
import { countingKind, docsDiffer, priceAdditions, safeNumber, safeValues, tiersAgree, writesClash, type EntryReading, type SafeValues, type SourceValue } from "../src/core/safe.ts";
import { ext, MeasurementLabels, ObservedFile, type AccessRules, type AuthoredProvider, type Catalog, type Evidence, type OverrideFile, type UpstreamCatalog } from "../src/core/schema.ts";
import { COUNTING_RULES, limitOf, observedRun, safeBreaks } from "./helpers.ts";

const REPO = "https://github.com/example/probe";
const IMPORT_DATE = "2026-11-20";
const doc = (date: string, url = `https://example.com/docs/${date}`): Evidence => ({ kind: "documented", url, date });

/** lab/m: an API-key entry documenting everything. login/m: the same model on a login, with nothing of its own. */
function upstream(): UpstreamCatalog {
  return {
    lab: {
      id: "lab",
      name: "Lab",
      models: {
        m: {
          id: "m", name: "M", canonical_id: "lab/m",
          limit: { context: 1000000, input: 900000, output: 64000 },
          capabilities: { cache: { explicit: { ttl: ["5m", "1h"] } } },
          cost: { text: { input: { price: 3, cache: { read: 0.3 } }, output: { price: 15 } } },
        },
        bare: { id: "bare", name: "Bare" },
        zero: { id: "zero", name: "Zero", limit: { context: 0, output: 0 }, capabilities: { cache: false }, cost: { text: { input: { price: 0 }, output: { price: 0 } } } },
        nulls: { id: "nulls", name: "Nulls", limit: { context: 200000, output: null as unknown as number } },
      },
    },
    login: { id: "login", name: "Login", models: { m: { id: "m", name: "M", canonical_id: "lab/m", capabilities: { cache: { explicit: { ttl: ["5m"] } } } } } },
    unk: { id: "unk", name: "Unclassified", models: { m: { id: "m", name: "M", capabilities: { cache: { explicit: { ttl: ["5m"] } } } } } },
  };
}

const access: AccessRules = {
  default: "api",
  default_basis: "fixture",
  patterns: [],
  providers: { login: { access: "subscription", basis: "a login" }, unk: { access: "unknown", basis: "not classified" } },
};
const routes = { "lab-api": { provider: "lab" }, "lab-login": { provider: "login" }, "unk-api": { provider: "unk" } };
const LABELS = MeasurementLabels.parse({
  clients: {
    direct: { id: "direct", label: "Requests sent straight to the provider", kind: "direct" },
    "direct-b": { id: "direct-b", label: "Another direct probe", kind: "direct" },
    cliproxyapi: { id: "cliproxyapi", label: "Requests sent through Provimux", kind: "proxy" },
    "vendor-cli": { id: "vendor-cli", label: "The vendor's CLI", kind: "own-client" },
  },
});

type Run = ObservedFile["cache"][number];
type Limit = ObservedFile["limits"][number];
const ROUTE_OF: Record<string, string> = { lab: "lab-api", login: "lab-login", unk: "unk-api" };
/** A cache run on `ref`, its checks as [age, warm, total]; the control hit. */
const run = (id: string, ref: string, client: string, checks: [number, number, number][], more: Partial<Run> = {}): Run => {
  const [provider, model] = ref.split("/") as [string, string];
  return observedRun({ id, route: ROUTE_OF[provider]!, client, model, models_dev: ref, date: "2026-11-10", source: `results/${id}.json`, control: { warm: 1, total: 1 }, checks: checks.map(([age_s, warm, total]) => ({ age_s, warm, total })), latest: true, ...more });
};
const limit = (ref: string, client: string, more: Partial<Limit>): Limit => {
  const [provider, model] = ref.split("/") as [string, string];
  return { route: ROUTE_OF[provider]!, client, model, models_dev: ref, date: "2026-11-12", source: `results/limits-${client}.jsonl`, ...more };
};

/** Every catalog built here: case 9 checks the sentences of 5.1 on each. */
const built: Catalog[] = [];

function build(more: { cache?: Run[]; limits?: Limit[]; overrides?: OverrideFile[]; additions?: AuthoredProvider[]; observed?: Partial<ObservedFile>; upstream?: UpstreamCatalog } = {}): ReturnType<typeof resolve> & { safe: (ref: string) => SafeValues } {
  const observed: ObservedFile = {
    schema: 1, repository: REPO, routes: { "lab-api": "Lab API key", "lab-login": "Lab login", "unk-api": "Unclassified" },
    clients: {}, counting_rules: COUNTING_RULES, cache: more.cache ?? [], limits: more.limits ?? [], known: [], ...more.observed,
  };
  const input: ResolveInput = { upstream: more.upstream ?? upstream(), additions: more.additions ?? [], overrides: more.overrides ?? [], access, routes, labels: LABELS, observed, upstreamDate: IMPORT_DATE };
  const result = resolve(input);
  built.push(result.catalog);
  const safe = (ref: string): SafeValues => {
    const at = ref.indexOf("/");
    return ext(result.catalog[ref.slice(0, at)]!.models[ref.slice(at + 1)]!).safe;
  };
  return { ...result, safe };
}
const override = (models: string[], set: Record<string, unknown>, evidence: Evidence[] = [doc("2026-11-09")]): OverrideFile => ({ provider: "lab", rules: [{ models, set: set as never, reason: "a correction", evidence }] });
const brief = (items: SourceValue[]) => items.map((item) => [item.source, item.withheld ? "withheld" : item.value]);

describe("1. the first source that states a value gives it", () => {
  it("models.dev, where nothing else states one", () => {
    const { safe } = build();
    expect(safe("lab/m").input_window).toMatchObject({ value: 900000, unit: "tokens", scope: "input", source: "models.dev", date: IMPORT_DATE, agreement: "single", window_tokens: 1000000 });
    expect(safe("lab/m").max_output).toMatchObject({ value: 64000, source: "models.dev", scope: null, window_tokens: null });
    expect(safe("lab/m").cache_short).toMatchObject({ value: 300, unit: "seconds", source: "models.dev" });
    expect(safe("lab/m").cache_long).toMatchObject({ value: 3600, source: "models.dev" });
    expect(safe("lab/m").price).toMatchObject({ source: "models.dev", date: IMPORT_DATE, agreement: "single", differs: [], sources: [{ source: "models.dev", withheld: false, input: 3, output: 15, cache_read: 0.3, cache_write: null, tiers: [] }] });
  });

  it("providers.dev, before models.dev", () => {
    const { safe } = build({ overrides: [override(["m"], { limit: { input: 800000, output: 32000 }, cost: { text: { input: { price: 2 } } } })] });
    expect(safe("lab/m").input_window).toMatchObject({ value: 800000, source: "providers.dev", date: "2026-11-09", agreement: "differ" });
    expect(brief(safe("lab/m").input_window.sources)).toEqual([["providers.dev", 800000], ["models.dev", 900000]]);
    expect(safe("lab/m").max_output).toMatchObject({ value: 32000, source: "providers.dev", agreement: "differ" });
    expect(safe("lab/m").price).toMatchObject({ source: "providers.dev", agreement: "differ", differs: ["input"] });
  });

  it("measured, before every other", () => {
    const { safe } = build({ cache: [run("d1", "lab/m", "direct", [[300, 3, 3], [450, 0, 3]])], limits: [limit("lab/m", "direct", { input_accepted: 895000, input_refused: 905000, output: 60000 })] });
    expect(safe("lab/m").input_window).toMatchObject({ value: 895000, at_least: true, source: "measured", scope: "input", agreement: "agree" });
    expect(safe("lab/m").max_output).toMatchObject({ value: 60000, source: "measured", agreement: "differ" });
    expect(safe("lab/m").cache_short).toMatchObject({ value: 300, source: "measured", date: "2026-11-10", agreement: "agree" });
  });

  it("nothing: null, no source, none", () => {
    const { safe, catalog } = build();
    for (const quantity of ["input_window", "max_output", "cache_short", "cache_long"] as const) {
      expect(safe("lab/bare")[quantity]).toMatchObject({ value: null, source: null, date: null, agreement: "none", sources: [], at_least: false, scope: null, window_tokens: null });
    }
    expect(safe("lab/bare").price).toEqual({ source: null, date: null, agreement: "none", differs: [], sources: [] });
    expect(ext(catalog.lab!.models.bare!).pricing.rules).toBeNull();
    expect(safe("lab/bare").differing).toEqual([]);
  });
});

describe("2. what states nothing", () => {
  it("a limit of 0 and an absent or null field state nothing; a lifetime of 0 and a listed price of 0 are statements", () => {
    const { safe, catalog } = build();
    expect(safe("lab/zero").input_window).toMatchObject({ value: null, agreement: "none" });
    expect(safe("lab/zero").max_output).toMatchObject({ value: null, agreement: "none" });
    expect(safe("lab/nulls").max_output).toMatchObject({ value: null, agreement: "none" });
    expect(safe("lab/nulls").input_window).toMatchObject({ value: 200000, scope: "window" });
    expect([safe("lab/zero").cache_short.value, safe("lab/zero").cache_long.value, safe("lab/zero").cache_short.source]).toEqual([0, 0, "models.dev"]);
    expect(safe("lab/zero").price).toMatchObject({ source: "models.dev", sources: [{ input: 0, output: 0 }] });
    // The summary's max_output is the safe value: 0 states nothing.
    const index = buildIndex(catalog, "v", "2026-11-20T00:00:00Z", "2026-11-20T00:00:00Z");
    expect(index.entries.find((entry) => entry.ref === "lab/zero")!.max_output).toBeNull();
    expect(index.entries.find((entry) => entry.ref === "lab/m")!.max_output).toBe(64000);
  });
});

describe("3. which measurement counts", () => {
  const held = (minutes: number): [number, number, number][] => [[minutes * 60, 3, 3], [minutes * 60 + 150, 0, 3]];

  it("on an API-key entry, direct; a proxy beside it changes nothing; a proxy or an own client alone gives no measured value", () => {
    const both = build({ cache: [run("d", "lab/m", "direct", held(5)), run("p", "lab/m", "cliproxyapi", [[150, 0, 3]])], limits: [limit("lab/m", "direct", { input_accepted: 895000, input_refused: 905000 }), limit("lab/m", "cliproxyapi", { input_accepted: 500000, input_refused: 510000, output: 1000 })] });
    expect(both.safe("lab/m").cache_short).toMatchObject({ value: 300, source: "measured", sources: [{ client: "direct", client_kind: "direct" }, { source: "models.dev" }] });
    expect(both.safe("lab/m").input_window).toMatchObject({ value: 895000, source: "measured" });
    // An output only the proxy measured: not counted.
    expect(both.safe("lab/m").max_output).toMatchObject({ value: 64000, source: "models.dev" });
    for (const client of ["cliproxyapi", "vendor-cli"]) {
      const alone = build({ cache: [run("x", "lab/m", client, [[150, 0, 3]])], limits: [limit("lab/m", client, { input_accepted: 500000, input_refused: 510000 })] });
      expect(alone.safe("lab/m").cache_short).toMatchObject({ value: 300, source: "models.dev", agreement: "single" });
      expect(alone.safe("lab/m").input_window).toMatchObject({ value: 900000, source: "models.dev", agreement: "single" });
      const lifetime = ext(alone.catalog.lab!.models.m!).cache.lifetime;
      expect([lifetime.short.measured_s, lifetime.short.documented_status, lifetime.lifetimes.find((item) => item.basis === "measured")!.chosen]).toEqual([null, null, false]);
    }
  });

  it("reads access unknown as an API key", () => {
    const { safe } = build({ cache: [run("p", "unk/m", "cliproxyapi", [[150, 0, 3]])] });
    expect(safe("unk/m").cache_short).toMatchObject({ value: 300, source: "models.dev" });
  });

  it("on a login, the lifetimes pool every kind, per profile; the limits take the vendor's own client, else direct, else a proxy", () => {
    const own = build({ cache: [run("v", "login/m", "vendor-cli", [[1800, 3, 3]]), run("p", "login/m", "cliproxyapi", [[150, 0, 3]]), run("pl", "login/m", "cliproxyapi", [[3600, 3, 3]], { options: { ttl: "1h" } })] });
    // The vendor's CLI and the proxy pool: 0 2/2 · 150 0/3 · 1800 3/3, half after the control: 0, from two clients.
    expect(own.safe("login/m").cache_short).toMatchObject({ value: 0, source: "measured", sources: [{ client: null, client_kind: null, client_label: null, evaluation_id: null, below: 150 }, { source: "models.dev", value: 300 }] });
    // The long profile: only the proxy measured it, one run: named.
    expect(own.safe("login/m").cache_long).toMatchObject({ value: 3600, source: "measured", sources: [{ client: "cliproxyapi", client_kind: "proxy", evaluation_id: "pl" }] });
    const vendor = build({ cache: [run("v", "login/m", "vendor-cli", [[1800, 3, 3]])] });
    expect(vendor.safe("login/m").cache_short).toMatchObject({ value: 1800, sources: [{ client: "vendor-cli", client_kind: "own_client", client_label: "The vendor's CLI" }, { source: "models.dev" }] });
    const direct = build({ cache: [run("d", "login/m", "direct", held(10))], limits: [limit("login/m", "direct", { context: 900000 }), limit("login/m", "cliproxyapi", { context: 1000000, output: 32000 })] });
    expect(direct.safe("login/m").cache_short).toMatchObject({ value: 600, sources: [{ client_kind: "direct" }, { source: "models.dev" }] });
    expect(direct.safe("login/m").input_window).toMatchObject({ value: 900000, source: "measured", sources: [{ client_kind: "direct" }] });
    const proxy = build({ cache: [run("p", "login/m", "cliproxyapi", [[150, 0, 3]])], limits: [limit("login/m", "cliproxyapi", { context: 1000000, output: 32000 })] });
    expect(proxy.safe("login/m").cache_short).toMatchObject({ value: 0, sources: [{ client_kind: "proxy", below: 150 }, { source: "models.dev" }], agreement: "differ" });
    expect(proxy.safe("login/m").input_window).toMatchObject({ value: 1000000, scope: "window", source: "measured", sources: [{ client_kind: "proxy", evaluation_id: null }] });
    expect(proxy.safe("login/m").max_output).toMatchObject({ value: 32000, source: "measured", sources: [{ client_kind: "proxy" }] });
  });

  it("pools the evaluations of one setting; the statement names the evaluation where the pool has one, the client where it has one", () => {
    const measured = { source: "measured", withheld: false, at_least: false, scope: null };
    // 0 3/3 · 300 3/3 · 450 0/3 · 600 3/3 · 750 0/3 · 1200 3/3 · 1350 0/3: every check hit to 5 minutes, half after it.
    const { safe } = build({ cache: [run("a", "lab/m", "direct", held(10)), run("b", "lab/m", "direct-b", held(5), { date: "2026-11-08" }), run("c", "lab/m", "direct", held(20))] });
    expect(safe("lab/m").cache_short.sources[0]).toEqual({ ...measured, value: 300, below: 450, date: "2026-11-10", evidence_url: null, client: null, client_label: null, client_kind: null, evaluation_id: null });
    const one = build({ cache: [run("b", "lab/m", "direct-b", held(5), { date: "2026-11-08" })] });
    expect(one.safe("lab/m").cache_short.sources[0]).toEqual({
      ...measured, value: 300, below: 450, date: "2026-11-08",
      evidence_url: `${REPO}/blob/main/results/b.json`, client: "direct-b", client_label: "Another direct probe", client_kind: "direct", evaluation_id: "b",
    });
    // One client, two evaluations: 0 2/2 · 600 3/3 · 750 0/3 · 1200 3/3 · 1350 0/3: 600, the client named, no evaluation.
    const oneClient = build({ cache: [run("a", "lab/m", "direct", held(10)), run("c", "lab/m", "direct", held(20))] });
    expect(oneClient.safe("lab/m").cache_short.sources[0]).toEqual({ ...measured, value: 600, below: 750, date: "2026-11-10", evidence_url: null, client: "direct", client_label: "Requests sent straight to the provider", client_kind: "direct", evaluation_id: null });
  });

  it("dates a pooled statement by its newest evaluation", () => {
    const { safe } = build({ cache: [run("z", "lab/m", "direct", held(5), { date: "2026-11-01" }), run("y", "lab/m", "direct", held(5), { date: "2026-11-05" }), run("x", "lab/m", "direct", held(5), { date: "2026-11-05" })] });
    expect(safe("lab/m").cache_short.sources[0]).toMatchObject({ value: 300, evaluation_id: null, date: "2026-11-05" });
  });

  it("feeds nothing with a client that has no kind", () => {
    const { safe, issues, catalog } = build({ cache: [run("m", "lab/m", "mystery", [[150, 0, 3]])] });
    expect(safe("lab/m").cache_short).toMatchObject({ value: 300, source: "models.dev" });
    expect(ext(catalog.lab!.models.m!).cache.evaluations[0]).toMatchObject({ client: "other", client_kind: null });
    expect(issues).toContainEqual(expect.objectContaining({ code: "unmapped-client", target: "mystery" }));
  });

  it("a bracket gives at_least and below; a lower bound under a larger stated value is the safe value, and agrees", () => {
    const { safe } = build({ limits: [limit("lab/m", "direct", { input_accepted: 600000, input_refused: 1000000 })] });
    expect(safe("lab/m").input_window).toMatchObject({ value: 600000, at_least: true, scope: "input", source: "measured", agreement: "agree", window_tokens: 1000000 });
    expect(safe("lab/m").input_window.sources[0]).toMatchObject({ at_least: true, below: 1000000 });
  });

  it("countingKind: the first kind of the entry's order among those that gave a value", () => {
    expect(countingKind("api", ["proxy", "own_client"])).toBeNull();
    expect(countingKind("unknown", ["proxy", "direct"])).toBe("direct");
    expect(countingKind("subscription", ["proxy", "direct", "own_client"])).toBe("own_client");
    expect(countingKind("subscription", ["proxy", "direct", null])).toBe("direct");
    expect(countingKind("subscription", ["proxy", null])).toBe("proxy");
    expect(countingKind("subscription", [null])).toBeNull();
  });
});

describe("4. the refinement of the input window", () => {
  it("a named window above a stated cap gives the cap, models.dev, agree", () => {
    const { safe } = build({ limits: [limit("lab/m", "direct", { context: 1000000 })] });
    expect(safe("lab/m").input_window).toMatchObject({ value: 900000, scope: "input", source: "models.dev", agreement: "agree", window_tokens: 1000000 });
    expect(brief(safe("lab/m").input_window.sources)).toEqual([["measured", 1000000], ["models.dev", 900000]]);
  });

  it("a named window below a stated cap gives the window, differ", () => {
    const { safe } = build({ limits: [limit("lab/m", "direct", { context: 850000 })] });
    expect(safe("lab/m").input_window).toMatchObject({ value: 850000, scope: "window", source: "measured", agreement: "differ", window_tokens: 1000000 });
  });
});

describe("5. agreement, one case per row of 2.5, both ways", () => {
  const value = (source: SourceValue["source"], v: number | null, more: Partial<SourceValue> = {}): SourceValue => ({
    source, value: v, withheld: false, at_least: false, below: null, scope: null, date: null, evidence_url: null, client: null, client_label: null, client_kind: null, evaluation_id: null, ...more,
  });
  const agreement = (quantity: Parameters<typeof safeNumber>[0], items: SourceValue[], chosen: InputWindowMeasurement[] = []) => {
    const forward = safeNumber(quantity, items, chosen).agreement;
    expect(safeNumber(quantity, [...items].reverse(), chosen).agreement).toBe(forward);
    return forward;
  };
  const item = (more: Parameters<typeof limitOf>[0]): InputWindowMeasurement => ({ ...windowMeasurement(limitOf(more))!, chosen: true });

  it("two stated numbers: equal or not", () => {
    expect(agreement("max_output", [value("models.dev", 64000), value("providers.dev", 64000)])).toBe("agree");
    expect(agreement("max_output", [value("models.dev", 64000), value("providers.dev", 32000)])).toBe("differ");
    expect(agreement("max_output", [value("models.dev", 64000)])).toBe("single");
    expect(agreement("max_output", [])).toBe("none");
  });

  it("two windows of one scope; a cap and a window", () => {
    expect(agreement("input_window", [value("models.dev", 1000000, { scope: "window" }), value("providers.dev", 1048576, { scope: "window" })])).toBe("differ");
    expect(agreement("input_window", [value("models.dev", 922000, { scope: "input" }), value("providers.dev", 1050000, { scope: "window" })])).toBe("agree");
    expect(agreement("input_window", [value("models.dev", 1100000, { scope: "input" }), value("providers.dev", 1050000, { scope: "window" })])).toBe("differ");
  });

  it("a measured input window and a stated one: the test of 4.2, over the chosen evaluations", () => {
    const stated = value("models.dev", 922000, { scope: "input" });
    const measured = (chosen: InputWindowMeasurement) => value("measured", chosen.tokens, { scope: chosen.kind === "window" ? "window" : "input", at_least: chosen.bound === "at_least" });
    const below = item({ input_accepted: 600000, input_refused: 1000000 });
    expect(agreement("input_window", [measured(below), stated], [below])).toBe("agree");
    const refused = item({ input_accepted: 900000, input_refused: 912780 });
    expect(agreement("input_window", [measured(refused), stated], [refused])).toBe("differ");
    const accepted = item({ input_accepted: 931220, input_read: 931220 });
    expect(agreement("input_window", [measured(accepted), stated], [accepted])).toBe("differ");
    const named = item({ context: 900000 });
    expect(agreement("input_window", [measured(named), stated], [named])).toBe("differ");
    const other = item({ context: 1048576 });
    expect(agreement("input_window", [measured(other), value("models.dev", 1000000, { scope: "window" })], [other])).toBe("differ");
  });

  it("a measured lifetime m with first miss f and a stated S: S < m, S ≥ f contradict; m ≤ S < f and no miss above m do not", () => {
    const m = (v: number, f: number | null) => value("measured", v, { below: f });
    expect(agreement("cache_short", [m(600, 900), value("models.dev", 300)])).toBe("differ");
    expect(agreement("cache_short", [m(300, 450), value("models.dev", 1800)])).toBe("differ");
    expect(agreement("cache_short", [m(1800, 3900), value("models.dev", 3600)])).toBe("agree");
    expect(agreement("cache_short", [m(300, null), value("models.dev", 3600)])).toBe("agree");
    expect(agreement("cache_short", [m(300, null), value("models.dev", 300)])).toBe("agree");
    expect(agreement("cache_long", [m(0, 0), value("models.dev", 0)])).toBe("differ");
  });

  it("withholding contradicts every later stated value; a measurement contradicts no withheld one", () => {
    const withheld = value("providers.dev", null, { withheld: true });
    expect(agreement("cache_short", [withheld, value("models.dev", 300)])).toBe("differ");
    expect(agreement("cache_short", [value("measured", 300), withheld])).toBe("agree");
    expect(agreement("cache_short", [value("measured", 300), withheld, value("models.dev", 300)])).toBe("differ");
  });
});

describe("6. withheld", () => {
  for (const [name, ttl] of [["null", null], ['"$delete"', "$delete"]] as const) {
    it(`an override of ${name}: unknown on purpose, providers.dev, differ beside models.dev's value`, () => {
      const { safe } = build({ overrides: [override(["m"], { capabilities: { cache: { explicit: { ttl } } } }, [doc("2026-11-17", "https://example.com/retention")])] });
      for (const quantity of ["cache_short", "cache_long"] as const) {
        expect(safe("lab/m")[quantity]).toMatchObject({ value: null, source: "providers.dev", date: "2026-11-17", agreement: "differ" });
        expect(safe("lab/m")[quantity].sources[0]).toMatchObject({ source: "providers.dev", withheld: true, value: null, evidence_url: "https://example.com/retention" });
      }
      expect(safe("lab/m").differing).toEqual(["cache_short", "cache_long"]);
    });
  }

  it("with a measurement, the measurement is the safe value, and does not contradict the withheld one", () => {
    const { safe, catalog } = build({ cache: [run("d", "lab/m", "direct", [[300, 3, 3]])], overrides: [override(["m"], { capabilities: { cache: { explicit: { ttl: null } } } })] });
    expect(safe("lab/m").cache_short).toMatchObject({ value: 300, source: "measured", agreement: "differ" });
    expect(brief(safe("lab/m").cache_short.sources)).toEqual([["measured", 300], ["providers.dev", "withheld"], ["models.dev", 300]]);
    expect(ext(catalog.lab!.models.m!).cache.lifetime.short).toMatchObject({ safe_s: 300, basis: "measured", source: "providers.dev" });
    expect(ext(catalog.lab!.models.m!).cache.lifetime.long).toMatchObject({ safe_s: null, basis: "none", source: null });
  });

  it("a withheld price leaves pricing unknown", () => {
    const { safe, catalog } = build({ overrides: [override(["m"], { cost: null })] });
    expect(safe("lab/m").price).toMatchObject({ source: "providers.dev", agreement: "differ", sources: [{ source: "providers.dev", withheld: true, input: null }, { source: "models.dev", input: 3 }] });
    expect(ext(catalog.lab!.models.m!).pricing.rules).toBeNull();
  });
});

describe("7. what providers.dev states", () => {
  it("a correction that changes the reading states; one of another field or a redundant one states nothing", () => {
    const other = build({ overrides: [override(["m"], { limit: { output: 32000 } })] });
    expect(brief(other.safe("lab/m").input_window.sources)).toEqual([["models.dev", 900000]]);
    expect(brief(other.safe("lab/m").max_output.sources)).toEqual([["providers.dev", 32000], ["models.dev", 64000]]);
    const redundant = build({ overrides: [override(["m"], { limit: { input: 900000 } })] });
    expect(brief(redundant.safe("lab/m").input_window.sources)).toEqual([["models.dev", 900000]]);
    expect(redundant.issues).toContainEqual(expect.objectContaining({ code: "redundant-override" }));
    const ownCache = build({ overrides: [override(["m"], { capabilities: { cache: { explicit: { min_tokens: 1024 } } } })] });
    expect(brief(ownCache.safe("lab/m").cache_short.sources)).toEqual([["models.dev", 300]]);
  });

  it("dates a statement by the newest evidence of the corrections that touch the fields read, with its address", () => {
    const { safe } = build({ overrides: [
      override(["m"], { limit: { input: 800000 } }, [doc("2026-11-03", "https://example.com/a"), doc("2026-11-09", "https://example.com/b")]),
      override(["m"], { capabilities: { cache: { explicit: { ttl: ["10m", "1h"] } } } }, [doc("2026-11-11", "https://example.com/c")]),
    ] });
    expect(safe("lab/m").input_window.sources[0]).toMatchObject({ source: "providers.dev", value: 800000, date: "2026-11-09", evidence_url: "https://example.com/b" });
    expect(safe("lab/m").cache_short.sources[0]).toMatchObject({ source: "providers.dev", value: 600, date: "2026-11-11", evidence_url: "https://example.com/c" });
    expect(brief(safe("lab/m").cache_long.sources)).toEqual([["models.dev", 3600]]);
  });

  it("an entry providers.dev adds states its own values, dated by its evidence; models.dev states nothing of it", () => {
    const added: AuthoredProvider = {
      id: "added", name: "Added", access: "api", access_basis: "fixture", evidence: [doc("2026-11-01")],
      models: [{ id: "x", fields: { limit: { context: 64000, output: 8000 }, cost: { text: { input: { price: 1 }, output: { price: 2 } } } }, evidence: [doc("2026-11-05", "https://example.com/x"), { kind: "listed", url: "https://example.com/list", date: "2026-11-07" }] }],
    };
    const { safe } = build({ additions: [added] });
    expect(safe("added/x").input_window).toMatchObject({ value: 64000, scope: "window", source: "providers.dev", agreement: "single", date: "2026-11-07", sources: [{ evidence_url: "https://example.com/list" }] });
    expect(safe("added/x").max_output).toMatchObject({ value: 8000, source: "providers.dev" });
    // The price's evidence is what it rests on, never a model list.
    expect(safe("added/x").price).toMatchObject({ source: "providers.dev", date: "2026-11-05", sources: [{ input: 1, output: 2, evidence_url: "https://example.com/x" }] });
  });

  it("an added entry an override corrects is dated by the correction's evidence, as its lifetime record is", () => {
    const added: AuthoredProvider = {
      id: "added", name: "Added", access: "api", access_basis: "fixture", evidence: [doc("2026-11-01")],
      models: [{ id: "x", fields: { limit: { context: 64000 } }, evidence: [doc("2026-11-05", "https://example.com/x")] }],
    };
    const correction: OverrideFile = { provider: "added", rules: [{ models: ["x"], set: { capabilities: { cache: { explicit: { ttl: ["5m", "1h"] } } } } as never, reason: "a correction", evidence: [doc("2026-11-12", "https://example.com/ttl")] }] };
    const { safe, catalog } = build({ additions: [added], overrides: [correction] });
    expect(safe("added/x").cache_short).toMatchObject({ value: 300, source: "providers.dev", date: "2026-11-12", sources: [{ evidence_url: "https://example.com/ttl" }] });
    expect(ext(catalog.added!.models.x!).cache.lifetime.short).toMatchObject({ safe_s: 300, date: "2026-11-12" });
    // A field the override does not touch keeps the entry's own evidence.
    expect(safe("added/x").input_window).toMatchObject({ value: 64000, date: "2026-11-05" });
  });
});

describe("8. the price", () => {
  it("is taken whole from one source: a part it lacks is never filled from another", () => {
    const { safe, catalog } = build({ overrides: [override(["m"], { cost: { text: { input: { cache: "$delete" } } } })] });
    expect(safe("lab/m").price).toMatchObject({ source: "providers.dev", agreement: "agree", differs: [] });
    expect(safe("lab/m").price.sources.map((item) => [item.source, item.cache_read])).toEqual([["providers.dev", null], ["models.dev", 0.3]]);
    expect(ext(catalog.lab!.models.m!).pricing.rules!.some((rule) => rule.meter === "text.cache_read")).toBe(false);
  });

  it("a correction of one price: providers.dev's whole price, models.dev's uncorrected beside it, differs naming the part", () => {
    const { safe, catalog } = build({ overrides: [override(["m"], { cost: { text: { output: { price: 12 } } } })] });
    expect(safe("lab/m").price).toMatchObject({ source: "providers.dev", date: "2026-11-09", agreement: "differ", differs: ["output"] });
    expect(safe("lab/m").price.sources.map((item) => [item.source, item.input, item.output])).toEqual([["providers.dev", 3, 12], ["models.dev", 3, 15]]);
    expect(priceParts(ext(catalog.lab!.models.m!).pricing)).toMatchObject({ input: 3, output: 12 });
  });

  it("a subscription entry carries the statements of the API entry it refers to", () => {
    const plain = build();
    expect(ext(plain.catalog.login!.models.m!).pricing).toMatchObject({ billing: "reference", reference_ref: "lab/m" });
    expect(plain.safe("login/m").price).toEqual(plain.safe("lab/m").price);
    const corrected = build({ overrides: [override(["m"], { cost: { text: { output: { price: 12 } } } })] });
    expect(corrected.safe("login/m").price).toMatchObject({ source: "providers.dev", differs: ["output"] });
  });

  it("a subscription entry with no API entry to refer to has an unknown price, whatever it lists; its cost stays as imported", () => {
    // login/solo lists a price and names no canonical model of an API entry: nothing to refer to.
    const listing = upstream();
    const cost = { text: { input: { price: 0.5, cache: { read: 0.025 } }, output: { price: 2.5 } } };
    listing.login!.models.solo = { id: "solo", name: "Solo", cost };
    listing.login!.models.free = { id: "free", name: "Free", cost: { text: { input: { price: 0 }, output: { price: 0 } } } };
    const { safe, catalog } = build({ upstream: listing });
    for (const model of ["solo", "free"]) {
      expect(safe(`login/${model}`).price, model).toEqual({ source: null, date: null, agreement: "none", differs: [], sources: [] });
      expect(ext(catalog.login!.models[model]!).pricing, model).toMatchObject({ coverage: "not_applicable", billing: "not_applicable", reference_ref: null, rules: null });
    }
    expect(catalog.login!.models.solo!.cost).toEqual(cost);
    expect(ext(catalog.login!.models.solo!).pricing.evidence[0]!.note).toMatch(/no API entry of the same model to refer to: no price per token is published/);
    const summary = buildIndex(catalog, "v", "2026-11-20T00:00:00Z", "2026-11-20T00:00:00Z").entries.find((entry) => entry.ref === "login/solo")!;
    expect([summary.price_in, summary.price_out, summary.price_from, summary.safe.price.source]).toEqual([null, null, null, null]);
    // With an API entry to refer to (login/m, lab/m), the price is that entry's.
    expect(safe("login/m").price).toMatchObject({ source: "models.dev", sources: [{ input: 3 }] });
    // An entry providers.dev adds with a price of its own keeps it.
    const own: AuthoredProvider = { id: "own-login", name: "Own login", access: "subscription", access_basis: "fixture", evidence: [doc("2026-11-01")], models: [{ id: "x", fields: { cost }, evidence: [{ ...doc("2026-11-05"), kind: "measured" as const }] }] };
    expect(build({ upstream: listing, additions: [own] }).safe("own-login/x").price).toMatchObject({ source: "providers.dev", sources: [{ input: 0.5, output: 2.5 }] });
    // The rule holds on every entry built here (case 9 checks it again).
    expect(safeBreaks(catalog)).toEqual([]);
  });

  it("priceParts reads base prices, tiers and the rest", () => {
    const pricing = pricingOf({ cost: { text: {
      input: { price: 3, cache: { read: 0.3, write: { "5m": 3.75, "1h": 6 } }, overrides: [{ when: { context: { gt: 200000 } }, price: 6, cache: { read: 0.6 } }] },
      output: { price: 15, overrides: [{ when: { context: { gte: 200001 } }, price: 22.5 }, { when: { service_tier: { equals: "priority" } }, price: 30 }] },
    } } }, "api", null, []);
    const parts = priceParts(pricing)!;
    expect([parts.input, parts.output, parts.cache_read, parts.cache_write]).toEqual([3, 15, 0.3, null]);
    expect(parts.tiers).toEqual([{ input_tokens_above: 200000, input: 6, output: 22.5, cache_read: 0.6, cache_write: null, cache_write_lifetimes: [] }]);
    // The priority rate is the rest of the price; the write prices keyed by lifetime are compared as the cache write.
    expect((parts.other as { meter: string }[]).map((rule) => rule.meter)).toEqual(["text.output"]);
    // The write prices keyed by lifetime are also read out, in the order of the rules (since 1.10.0).
    expect(parts.cache_write_lifetimes).toEqual([{ lifetime_s: 300, lifetime_value: null, price: 3.75 }, { lifetime_s: 3600, lifetime_value: null, price: 6 }]);
    expect(priceParts(pricingOf({}, "api", null, []))).toBeNull();
    // A tier's write prices keyed by lifetime are its cache_write_lifetimes (since 1.17.0), compared with the tier;
    // its cache_write is the shortest lifetime's price, whatever the order, while the base cache_write stays null.
    const reversed = priceParts(pricingOf({ cost: { text: { input: { price: 1, cache: { write: { "1h": 2 } }, overrides: [{ when: { context: { gt: 100 } }, price: 2, cache: { write: { "1h": 4, "5m": 2.5 } } }] } } } }, "api", null, []))!;
    expect([reversed.cache_write, reversed.tiers![0]!.cache_write]).toEqual([null, 2.5]);
    const tiered = priceParts(pricingOf({ cost: { text: {
      input: { price: 2, cache: { read: 0.1, write: { "30m": 2.5, "12h": 5 } }, overrides: [{ when: { context: { gt: 272000 } }, price: 4, cache: { read: 0.2, write: { "30m": 5, "12h": 10 } } }] },
      output: { price: 10, overrides: [{ when: { context: { gt: 272000 } }, price: 15 }] },
    } } }, "api", null, []))!;
    expect(tiered.tiers).toEqual([{ input_tokens_above: 272000, input: 4, output: 15, cache_read: 0.2, cache_write: 5, cache_write_lifetimes: [{ lifetime_s: 1800, lifetime_value: null, price: 5 }, { lifetime_s: 43200, lifetime_value: null, price: 10 }] }]);
    expect(tiered.cache_write_lifetimes).toEqual([{ lifetime_s: 1800, lifetime_value: null, price: 2.5 }, { lifetime_s: 43200, lifetime_value: null, price: 5 }]);
    expect(tiered.other).toEqual([]);
    // A tier whose threshold is not a whole number cannot be read as tiers.
    expect(priceParts(pricingOf({ cost: { text: { input: { price: 1, overrides: [{ when: { context: { gt: 1.5 } }, price: 2 }] } } } }, "api", null, []))!.tiers).toBeNull();
  });

  it("ignores generated id, source_path and non-competing rule order when comparing other price rules", () => {
    const baseText = { input: { price: 4, cache: { read: 0.2 } }, output: { price: 20 } };
    const fast = { when: { service_tier: { equals: "fast" } }, factor: { text: 2 } };
    const region = { when: { region: { equals: "us" } }, factor: { text: 1.1 } };
    const batch = { when: { batch: { equals: true } }, factor: { text: 0.5 } };
    const readingOfCost = (cost: Record<string, unknown>): EntryReading => {
      const pricing = pricingOf({ cost: cost as never }, "api", null, []);
      return { input_window: null, max_output: null, cache_short: null, cache_long: null, price: { parts: priceParts(pricing)!, rules: pricing.rules } };
    };
    const readingWithOther = (other: unknown[]): EntryReading => ({
      input_window: null,
      max_output: null,
      cache_short: null,
      cache_long: null,
      price: { parts: { input: 4, output: 20, cache_read: 0.2, cache_write: null, cache_write_lifetimes: [], tiers: [], other }, rules: other },
    });
    const noDate = { date: null, evidence_url: null };
    const dates = { input_window: noDate, max_output: noDate, cache_short: noDate, cache_long: noDate, price: noDate };
    const compare = (documented: EntryReading, imported: EntryReading) => ({
      docs: docsDiffer({ documented, imported }),
      price: safeValues({ access: "api", imported, published: imported, documented, documented_at: dates, own: dates, imported_date: IMPORT_DATE, measured: { input_window: null, max_output: null, cache_short: null, cache_long: null }, context: null }).price,
    });

    const docsOrder = readingOfCost({ text: baseText, multipliers: [fast, region, batch] });
    const reordered = readingOfCost({ text: { output: baseText.output, input: baseText.input }, multipliers: [batch, fast, region] });
    expect(compare(docsOrder, reordered).docs).toEqual([]);
    expect(compare(docsOrder, reordered).price).toMatchObject({ agreement: "agree", differs: [] });

    // Distinct conditional set rules with differing id / source_path and swapped order agree.
    const setPriority = { when: { kind: "predicate", field: "request.service_tier", op: "eq", value: "priority" }, meter: "text.output", operation: "set", amount: 30, currency: "USD", unit: { name: "token", quantity: 1_000_000 }, applies_to: "all_usage", period: null, resulting_rates: null };
    const setFlex = { when: { kind: "predicate", field: "request.service_tier", op: "eq", value: "flex" }, meter: "text.output", operation: "set", amount: 10, currency: "USD", unit: { name: "token", quantity: 1_000_000 }, applies_to: "all_usage", period: null, resulting_rates: null };
    const setsA = readingWithOther([{ id: "r0", source_path: "cost.a[0]", ...setPriority }, { id: "r1", source_path: "cost.a[1]", ...setFlex }]);
    const setsB = readingWithOther([{ id: "m9", source_path: "cost.b[9]", ...setFlex }, { id: "m4", source_path: "cost.b[4]", ...setPriority }]);
    expect(compare(setsA, setsB).docs).toEqual([]);
    expect(compare(setsA, setsB).price).toMatchObject({ agreement: "agree", differs: [] });

    // Genuine rate, unit, currency, or condition differences still report a disagreement on "other".
    const diffRate = readingOfCost({ text: baseText, multipliers: [batch, fast, { ...region, factor: { text: 1.2 } }] });
    const diffCond = readingOfCost({ text: baseText, multipliers: [batch, fast, { when: { region: { equals: "eu" } }, factor: { text: 1.1 } }] });
    const diffUnit = readingWithOther([{ id: "r0", source_path: "cost.a[0]", ...setPriority, unit: { name: "character", quantity: 1_000_000 } }, { id: "r1", source_path: "cost.a[1]", ...setFlex }]);
    const diffCurrency = readingWithOther([{ id: "r0", source_path: "cost.a[0]", ...setPriority, currency: "EUR" }, { id: "r1", source_path: "cost.a[1]", ...setFlex }]);
    for (const [left, right] of [[docsOrder, diffRate], [docsOrder, diffCond], [setsA, diffUnit], [setsA, diffCurrency]] as const) {
      expect(compare(left, right).docs).toEqual(["price"]);
      expect(compare(left, right).price).toMatchObject({ agreement: "differ", differs: ["other"] });
    }

    // Reversed set rules competing on the exact same scope still disagree because listed order picks the last rule.
    const sameScopeA = readingWithOther([{ id: "a", source_path: null, ...setPriority, amount: 25 }, { id: "b", source_path: null, ...setPriority, amount: 30 }]);
    const sameScopeB = readingWithOther([{ id: "c", source_path: null, ...setPriority, amount: 30 }, { id: "d", source_path: null, ...setPriority, amount: 25 }]);
    expect(compare(sameScopeA, sameScopeB).docs).toEqual(["price"]);
    expect(compare(sameScopeA, sameScopeB).price).toMatchObject({ agreement: "differ", differs: ["other"] });
  });
});

describe("8b. cache-write prices keyed by lifetime, in every statement", () => {
  it("each source's statement gives them; a base write price and a withheld price give none", () => {
    const keyed = override(["m"], { cost: { text: { input: { cache: { write: { "5m": 3.75, "1h": 6 } } } } } });
    const { safe, catalog } = build({ overrides: [keyed] });
    const [own, imported] = safe("lab/m").price.sources;
    expect(own).toMatchObject({ source: "providers.dev", cache_write: null, cache_write_lifetimes: [{ lifetime_s: 300, lifetime_value: null, price: 3.75 }, { lifetime_s: 3600, lifetime_value: null, price: 6 }] });
    expect(imported).toMatchObject({ source: "models.dev", cache_write: null, cache_write_lifetimes: [] });
    // models.dev states no cache write: both lifetimes are additions of providers.dev, not a disagreement.
    expect(safe("lab/m").price).toMatchObject({ agreement: "agree", differs: [] });
    expect(priceAdditions(safe("lab/m").price).map((item) => [item.part, item.lifetime_s, item.price])).toEqual([["cache_write", 300, 3.75], ["cache_write", 3600, 6]]);
    // The summary carries the same statements.
    const summary = buildIndex(catalog, "v", "2026-11-20T00:00:00Z", "2026-11-20T00:00:00Z").entries.find((entry) => entry.ref === "lab/m")!;
    expect(summary.safe.price.sources[0]!.cache_write_lifetimes.map((item) => [item.lifetime_s, item.price])).toEqual([[300, 3.75], [3600, 6]]);
    // One base write price: none keyed.
    const flat = build({ overrides: [override(["m"], { cost: { text: { input: { cache: { write: 3.75 } } } } })] });
    expect(flat.safe("lab/m").price.sources[0]).toMatchObject({ cache_write: 3.75, cache_write_lifetimes: [] });
    // Withheld: nothing.
    const withheld = build({ overrides: [override(["m"], { cost: null })] });
    expect(withheld.safe("lab/m").price.sources[0]).toMatchObject({ withheld: true, cache_write_lifetimes: [] });
  });
});

describe("8c. one cache-write price against prices by lifetime", () => {
  /** lab/m with models.dev's one plain cache-write price. */
  const plainWrite = (price: number): UpstreamCatalog => {
    const catalog = upstream();
    catalog.lab!.models.m!.cost = { text: { input: { price: 3, cache: { read: 0.3, write: price } }, output: { price: 15 } } };
    return catalog;
  };
  const keyed = (short: number, long: number) => override(["m"], { cost: { text: { input: { cache: { write: { "5m": short, "1h": long } } } } } }, [doc("2026-11-09", "https://example.com/pricing#foundry")]);

  it("the single price stands for the default (shortest) lifetime; a lifetime only one source states is an addition", () => {
    const { safe } = build({ upstream: plainWrite(3.75), overrides: [keyed(3.75, 6)] });
    const price = safe("lab/m").price;
    expect(price.sources.map((item) => [item.source, item.cache_write, item.cache_write_lifetimes.length])).toEqual([["providers.dev", null, 2], ["models.dev", 3.75, 0]]);
    expect(price).toMatchObject({ source: "providers.dev", agreement: "agree", differs: [] });
    expect(safe("lab/m").differing).toEqual([]);
    expect(priceAdditions(price)).toEqual([{ part: "cache_write", price: 6, lifetime_s: 3600, lifetime_value: null, above: null }]);
    expect(priceAdditionsNote(price, "<a>the source</a>")).toBe('<p class="price-whose price-adds">Sources agree; providers.dev adds the 1-hour cache-write price ($6), from <a>the source</a>.</p>');
  });

  it("a different number for the default lifetime is still a disagreement, on the cache write", () => {
    const { safe } = build({ upstream: plainWrite(3.75), overrides: [keyed(4, 6)] });
    expect(safe("lab/m").price).toMatchObject({ agreement: "differ", differs: ["cache_write"] });
    // The addition is still named, beside the warning, without "Sources agree".
    expect(priceAdditionsNote(safe("lab/m").price, "")).toBe('<p class="price-whose price-adds">providers.dev adds the 1-hour cache-write price ($6).</p>');
  });

  it("writesClash: plain against plain, lifetime against the same lifetime, single price against the default write", () => {
    const at = (...rates: [number, number][]) => rates.map(([lifetime_s, price]) => ({ lifetime_s, lifetime_value: null, price }));
    expect(writesClash({ cache_write: 5, cache_write_lifetimes: [] }, { cache_write: null, cache_write_lifetimes: at([3600, 8], [300, 5]) })).toBe(false);
    expect(writesClash({ cache_write: null, cache_write_lifetimes: at([300, 5], [3600, 8]) }, { cache_write: 8, cache_write_lifetimes: [] })).toBe(true);
    // Both keyed: only the lifetimes both state are compared.
    expect(writesClash({ cache_write: null, cache_write_lifetimes: at([300, 5], [3600, 8]) }, { cache_write: null, cache_write_lifetimes: at([3600, 8]) })).toBe(false);
    expect(writesClash({ cache_write: null, cache_write_lifetimes: at([300, 5], [3600, 8]) }, { cache_write: null, cache_write_lifetimes: at([3600, 9]) })).toBe(true);
    expect(writesClash({ cache_write: 5, cache_write_lifetimes: [] }, { cache_write: 6, cache_write_lifetimes: [] })).toBe(true);
    expect(writesClash({ cache_write: null, cache_write_lifetimes: [] }, { cache_write: 6, cache_write_lifetimes: [] })).toBe(false);
  });

  it("in a tier: a keyed tier agrees with a plain tier at its default write, and adds its longer lifetime", () => {
    const tier = (cache_write: number | null, rates: [number, number][]) => ({ input_tokens_above: 100000, input: 0.5, output: 2.5, cache_read: 0.05, cache_write, cache_write_lifetimes: rates.map(([lifetime_s, price]) => ({ lifetime_s, lifetime_value: null, price })) });
    expect(tiersAgree([tier(0.625, [[300, 0.625], [3600, 1]])], [tier(0.625, [])])).toBe(true);
    expect(tiersAgree([tier(0.625, [[300, 0.625], [3600, 1]])], [tier(0.7, [])])).toBe(false);
    // Two keyed tiers whose default writes differ only because one states fewer lifetimes: no contradiction.
    expect(tiersAgree([tier(0.625, [[300, 0.625], [3600, 1]])], [tier(1, [[3600, 1]])])).toBe(true);
    const statement = (source: "providers.dev" | "models.dev", tiers: ReturnType<typeof tier>[], write: number | null, rates: [number, number][]) => ({
      source, withheld: false, input: 0.1, output: 0.5, cache_read: 0.01, cache_write: write, cache_write_lifetimes: rates.map(([lifetime_s, price]) => ({ lifetime_s, lifetime_value: null, price })), tiers, date: null, evidence_url: null,
    });
    const additions = priceAdditions({ sources: [statement("providers.dev", [tier(0.625, [[300, 0.625], [3600, 1]])], null, [[300, 0.125], [3600, 0.2]]), statement("models.dev", [tier(0.625, [])], 0.125, [])] });
    expect(additions.map((item) => [item.lifetime_s, item.above, item.price])).toEqual([[3600, null, 0.2], [3600, 100000, 1]]);
    expect(priceAdditionsNote({ source: "providers.dev", date: null, agreement: "agree", differs: [], sources: [statement("providers.dev", [tier(0.625, [[300, 0.625], [3600, 1]])], null, [[300, 0.125], [3600, 0.2]]), statement("models.dev", [tier(0.625, [])], 0.125, [])] }, ""))
      .toBe('<p class="price-whose price-adds">Sources agree; providers.dev adds the 1-hour cache-write price ($0.20) and the 1-hour cache-write price above 100,000 tokens ($1).</p>');
  });

  it("a single write price is compared with the default lifetime too", () => {
    const own = { source: "providers.dev" as const, withheld: false, input: 1, output: 5, cache_read: 0.05, cache_write: null, cache_write_lifetimes: [{ lifetime_s: 1800, lifetime_value: null, price: 1.25 }, { lifetime_s: 43200, lifetime_value: null, price: 2.5 }], tiers: [], date: null, evidence_url: null };
    expect(writesClash(own, { cache_write: 1.25, cache_write_lifetimes: [] })).toBe(false);
    expect(writesClash(own, { cache_write: 2.5, cache_write_lifetimes: [] })).toBe(true);
  });
});

describe("the kind of a client, from the measurements file or the labels file", () => {
  const cache = [run("c", "lab/m", "cliproxyapi", [[300, 3, 3], [450, 0, 3]])];

  it("takes the file's kind in client_kinds or in a client's object, and says where the labels file differs", () => {
    for (const observed of [{ client_kinds: { cliproxyapi: "direct" } }, { clients: { cliproxyapi: { kind: "direct", note: "plain requests" } } }] as Partial<ObservedFile>[]) {
      const { safe, issues, catalog } = build({ cache, observed });
      expect(ext(catalog.lab!.models.m!).cache.evaluations[0]!.client_kind).toBe("direct");
      expect(safe("lab/m").cache_short).toMatchObject({ value: 300, source: "measured", sources: [{ client: "cliproxyapi", client_kind: "direct" }, { source: "models.dev" }] });
      expect(issues.filter((issue) => issue.code === "client-kind-differs")).toEqual([expect.objectContaining({ level: "warning", target: "cliproxyapi" })]);
    }
  });

  it("is the labels file's where the measurements file states none, and no warning where both agree", () => {
    const agreeing = build({ cache, observed: { client_kinds: { cliproxyapi: "proxy" } } });
    expect(agreeing.issues.filter((issue) => issue.code === "client-kind-differs")).toEqual([]);
    expect(ext(agreeing.catalog.lab!.models.m!).cache.evaluations[0]!.client_kind).toBe("proxy");
    const silent = build({ cache, observed: { clients: { cliproxyapi: "plain requests through CLIProxyAPI" } } });
    expect(ext(silent.catalog.lab!.models.m!).cache.evaluations[0]!.client_kind).toBe("proxy");
  });

  it("reads both forms of the measurements file, own_client and own-client alike, and refuses another kind", () => {
    const base = { schema: 1, repository: REPO, routes: {}, counting_rules: COUNTING_RULES, cache: [] };
    expect(ObservedFile.safeParse({ ...base, clients: { a: "text" } }).success).toBe(true);
    const parsed = ObservedFile.parse({ ...base, clients: { a: { kind: "own-client" }, b: "text" }, client_kinds: { b: "own_client" }, route_kinds: { r: "login" } });
    expect([parsed.clients.a, parsed.client_kinds]).toEqual([{ kind: "own_client" }, { b: "own_client" }]);
    expect(ObservedFile.safeParse({ ...base, clients: {}, client_kinds: { a: "vendor" } }).success).toBe(false);
    expect(ObservedFile.safeParse({ ...base, clients: {}, route_kinds: { r: "token" } }).success).toBe(false);
  });

  it("is required in the labels file, one per public id", () => {
    expect(MeasurementLabels.safeParse({ clients: { a: { id: "a", label: "A" } } }).success).toBe(false);
    const two = MeasurementLabels.safeParse({ clients: { a: { id: "x", label: "X", kind: "direct" }, b: { id: "x", label: "X", kind: "proxy" } } });
    expect(two.success).toBe(false);
    expect(two.error!.issues[0]!.message).toMatch(/Public client id "x" has two kinds/);
    expect(MeasurementLabels.parse({ clients: { a: { id: "a", label: "A", kind: "own-client" } } }).clients.a!.kind).toBe("own_client");
  });
});

describe("9. what always holds, over every entry built here", () => {
  it("keeps the ten sentences of 5.1 and the copies of 5.2", () => {
    build({ cache: [run("d", "lab/m", "direct", [[300, 3, 3], [450, 0, 3]]), run("p", "login/m", "cliproxyapi", [[150, 0, 3]]), run("v", "login/m", "vendor-cli", [[1800, 3, 3]])], limits: [limit("lab/m", "direct", { context: 1000000, output: 60000 }), limit("login/m", "cliproxyapi", { input_accepted: 900000, input_refused: 910000 })] });
    expect(built.length).toBeGreaterThan(20);
    expect(built.flatMap((catalog) => safeBreaks(catalog))).toEqual([]);
  });

  it("finds a broken sentence", () => {
    const { catalog } = build({ cache: [run("d", "lab/m", "direct", [[300, 3, 3], [450, 0, 3]])] });
    const extension = ext(catalog.lab!.models.m!);
    extension.safe.cache_short.agreement = "differ";
    extension.cache.lifetime.short.safe_s = 301;
    extension.limits.input_window.measurements.forEach((item) => (item.chosen = true));
    expect(safeBreaks(catalog)).toEqual(expect.arrayContaining(["lab/m: cache_short 5 agreement", "lab/m: 5.2 short"]));
  });
});
