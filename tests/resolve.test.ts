import { describe, expect, it } from "vitest";
import { emptyCacheLifetime } from "../src/core/cache.ts";
import { CacheLifetimeRecordSchema } from "../src/core/contract.ts";
import { clone, type Json, type JsonObject } from "../src/core/merge.ts";
import { summarize } from "../src/core/entries.ts";
import { emptyInputWindow } from "../src/core/limits.ts";
import { listsPrice, resolve, type ResolveInput } from "../src/core/resolve.ts";
import { COUNTING_RULES, inputWindowRuleBreaks, lifetimeRuleBreaks, observedRun, settingIdOf } from "./helpers.ts";
import { MeasurementLabels, ObservedFile as ObservedFileSchema, OverrideFile as OverrideFileSchema, ext, providerExt, type AccessRules, type AuthoredProvider, type Evidence, type ObservedFile, type OverrideFile, type UpstreamCatalog } from "../src/core/schema.ts";

/** The publication time a summary is made at (generated_at); nothing in these tests has a price that changes by date. */
const PUBLISHED = "2026-11-14T00:00:00Z";

const evidence: Evidence[] = [{ kind: "documented", url: "https://example.com/docs", date: "2026-11-01" }];

const access: AccessRules = {
  default: "api",
  default_basis: "default",
  patterns: [{ match: "-coding-plan$", access: "subscription", basis: "by name" }],
  providers: {},
};

function upstream(): UpstreamCatalog {
  return {
    lab: {
      id: "lab",
      name: "Lab",
      models: {
        "model-a": {
          id: "model-a",
          name: "Model A",
          family: "a",
          limit: { context: 200000, output: 64000 },
          capabilities: { temperature: true },
        },
        "model-b": { id: "model-b", name: "Model B", limit: { context: 100000, output: 8000 } },
      },
    },
    "lab-coding-plan": { id: "lab-coding-plan", name: "Lab plan", models: { "model-a": { id: "model-a", name: "Model A" } } },
  };
}

function input(overrides: OverrideFile[] = [], more: Partial<ResolveInput> = {}): ResolveInput {
  return { upstream: upstream(), additions: [], overrides, access, routes: {}, ...more };
}

const contextOverride: OverrideFile = {
  provider: "lab",
  rules: [{ models: ["model-a"], set: { limit: { context: 1000000 } }, reason: "documented higher", evidence }],
};

describe("resolve: overrides", () => {
  it("keeps authored and override sources for unsupported caching", () => {
    const added: AuthoredProvider = {
      id: "added", name: "Added", access: "api", access_basis: "Fixture", evidence,
      models: [{ id: "model-a", fields: { capabilities: { cache: false } }, evidence }],
    };
    const override: OverrideFile = { provider: "lab", rules: [{ models: ["model-a"], set: { capabilities: { cache: { implicit: false, explicit: false } } }, reason: "Explicitly unsupported", evidence }] };
    const { catalog } = resolve(input([override], { additions: [added], upstreamDate: "2026-11-13" }));
    const authored = ext(catalog.added!.models["model-a"]!).cache.retention;
    expect(authored).toMatchObject({ support: "unsupported", evidence: [{ url: evidence[0]!.url, date: evidence[0]!.date }] });
    expect(authored.evidence.some((source) => source.url === "https://models.dev")).toBe(false);
    const corrected = ext(catalog.lab!.models["model-a"]!).cache.retention;
    expect(corrected.support).toBe("unsupported");
    expect(corrected.evidence.some((source) => source.url === evidence[0]!.url)).toBe(true);
    expect(corrected.evidence.some((source) => source.note.includes("capabilities.cache is false"))).toBe(false);
  });

  it("publishes sourced retention declarations only on the named entry", () => {
    const declaration = {
      support: "supported", parameter: { name: "cache_control.ttl", location: "Cache marker" },
      accepted_values: ["5m", "1h"], default: "5m", profiles: [{ profile: "short", value: "5m" }, { profile: "long", value: "1h" }],
      conditions: ["Fixture protocol only"], evidence: [{ kind: "documented", url: "https://example.com/retention", date: "2026-11-14", note: "The fixture documentation confirms this parameter and these values." }],
    };
    const override = OverrideFileSchema.parse({ provider: "lab", rules: [{ models: ["model-a"], cache_retention: declaration, reason: "Confirmed parameter", evidence }] });
    const { catalog } = resolve(input([override]));
    const model = catalog.lab!.models["model-a"]!;
    expect(ext(model).cache.retention).toEqual(declaration);
    expect(summarize("lab", model, 0, PUBLISHED)).toMatchObject({ cache_retention: "supported", origin: "modified", verified: "2026-11-14" });
    expect(ext(catalog.lab!.models["model-b"]!).cache.retention.support).toBe("unknown");
    expect(ext(catalog["lab-coding-plan"]!.models["model-a"]!).cache.retention.support).toBe("unknown");
    const withoutEvidence = { ...declaration, evidence: [] };
    expect(OverrideFileSchema.safeParse({ provider: "lab", rules: [{ models: ["model-a"], cache_retention: withoutEvidence, reason: "No source", evidence }] }).success).toBe(false);
  });

  it("applies a provider-wide control to every entry that documents the lifetimes, without marking them", () => {
    const source = { kind: "documented" as const, url: "https://example.com/api-reference", date: "2026-11-14", note: "The reference names the field and its values." };
    const control = {
      id: "cache.retention", support: "supported", when: null,
      bindings: [{ location: "body", path: "/cache_control/ttl", scope: "content_block" }],
      options: [
        // Leaving the field out is the short profile here: the source documents no value for it.
        { value: null, attributes: { retention_s: 300, profile: "short" }, settings: [{ location: "body", path: "/cache_control/type", scope: "content_block", value: "ephemeral" }], when: null },
        { value: "1h", attributes: { retention_s: 3600, profile: "long" }, settings: null, when: null },
      ],
      default: { value: "5m" }, conditions: [], evidence: [source],
    };
    const documented = upstream();
    documented.lab!.models["model-a"]!.capabilities = { cache: { explicit: { ttl: ["5m", "1h"] } } };
    documented.lab!.models["model-b"]!.capabilities = { cache: { explicit: { ttl: ["5m"] } } };
    documented.lab!.models["model-c"] = { id: "model-c", name: "Model C", capabilities: { cache: { implicit: { ttl: ["5m", "1h"] } } } };
    const rule = { select: { cache_mode: "explicit", cache_ttl: ["5m", "1h"] }, request_controls: [control], reason: "The provider documents the field", evidence };
    const { catalog, issues } = resolve(input([OverrideFileSchema.parse({ provider: "lab", rules: [rule] })], { upstream: documented }));
    const a = catalog.lab!.models["model-a"]!;
    // The entry that documents both lifetimes for that mode gets the control, and the flat cache record says the same.
    expect(ext(a).request_controls.items.find((item) => item.id === "cache.retention")).toMatchObject({ support: "supported", bindings: control.bindings, evidence: [source] });
    expect(ext(a).cache.retention).toEqual({
      support: "supported", parameter: { name: "cache_control.ttl", location: "Request body, on a content block" }, accepted_values: ["1h"], default: "5m",
      profiles: [{ profile: "short", value: null }, { profile: "long", value: "1h" }], conditions: [], evidence: [source],
    });
    // It is a statement about the provider's API, not evidence about the entry: the entry stays as imported.
    expect(summarize("lab", a, 0, PUBLISHED)).toMatchObject({ cache_retention: "supported", origin: "upstream", verified: null });
    expect(ext(a).evidence).toEqual([]);
    // One lifetime only, the lifetimes under the other mode, or another provider: not selected.
    for (const model of [catalog.lab!.models["model-b"]!, catalog.lab!.models["model-c"]!, catalog["lab-coding-plan"]!.models["model-a"]!]) expect(ext(model).cache.retention.support).toBe("unknown");
    expect(issues).toEqual([]);

    // A rule that names the entry wins over the selection, and that one is evidence about the entry.
    const own = { ...control, options: [{ value: "5m", attributes: { profile: "short" }, settings: null, when: null }], default: { value: "5m" } };
    const both = resolve(input([OverrideFileSchema.parse({ provider: "lab", rules: [rule, { models: ["model-a"], request_controls: [own], reason: "Checked for this model", evidence }] })], { upstream: documented }));
    expect(ext(both.catalog.lab!.models["model-a"]!).cache.retention.accepted_values).toEqual(["5m"]);
    expect(summarize("lab", both.catalog.lab!.models["model-a"]!, 0, PUBLISHED)).toMatchObject({ origin: "modified", verified: "2026-11-14" });
    // The same source is listed once.
    expect(ext(both.catalog.lab!.models["model-a"]!).evidence).toEqual([source]);

    // A selection that finds nothing is reported, so that a stale rule is seen.
    const none = resolve(input([OverrideFileSchema.parse({ provider: "lab", rules: [{ ...rule, select: { cache_mode: "explicit", cache_ttl: ["30m", "12h"] } }] })], { upstream: documented }));
    expect(none.issues).toEqual([expect.objectContaining({ level: "warning", code: "orphan-override", target: "lab#select" })]);

    // A selection can be narrowed to the models the provider's page names. It is still not evidence about the entry,
    // and a named model it does not reach is reported.
    const wider = upstream();
    for (const id of ["model-a", "model-b"]) wider.lab!.models[id]!.capabilities = { cache: { explicit: { ttl: ["5m", "1h"] } } };
    const narrowed = resolve(input([OverrideFileSchema.parse({ provider: "lab", rules: [{ ...rule, select: { ...rule.select, models: ["model-a", "model-gone"] } }] })], { upstream: wider }));
    expect(ext(narrowed.catalog.lab!.models["model-a"]!).cache.retention.support).toBe("supported");
    expect(summarize("lab", narrowed.catalog.lab!.models["model-a"]!, 0, PUBLISHED)).toMatchObject({ origin: "upstream", verified: null });
    expect(ext(narrowed.catalog.lab!.models["model-b"]!).cache.retention.support).toBe("unknown");
    expect(narrowed.issues).toEqual([expect.objectContaining({ level: "warning", code: "orphan-override", target: "lab/model-gone" })]);

    // A selection declares controls and nothing else, and a rule has `models` or `select`, never both or neither.
    const invalid = (more: object) => OverrideFileSchema.safeParse({ provider: "lab", rules: [{ reason: "r", evidence, ...more }] }).success;
    expect(invalid({ select: rule.select, request_controls: [control] })).toBe(true);
    expect(invalid({ select: rule.select, request_controls: [control], set: { limit: { context: 1 } } })).toBe(false);
    expect(invalid({ select: rule.select })).toBe(false);
    expect(invalid({ select: rule.select, models: ["model-a"], request_controls: [control] })).toBe(false);
    expect(invalid({ request_controls: [control] })).toBe(false);
  });

  it("says why a blank is blank where an override states it, and warns where a value has come since", () => {
    const override: OverrideFile = {
      provider: "lab",
      rules: [{
        models: ["model-a"],
        unknown: {
          cache_long: { kind: "not_published", text: "The lab documents no cache lifetime." },
          max_output: { kind: "not_evaluated", text: "Not tested yet." },
        },
        reason: "The lab's page states no lifetime.",
        evidence,
      }],
    };
    const { catalog, issues } = resolve(input([override]));
    const safe = ext(catalog.lab!.models["model-a"]!).safe;
    expect(safe.cache_long.value).toBeNull();
    expect(safe.cache_long.unknown_reason).toEqual({ kind: "not_published", text: "The lab documents no cache lifetime.", date: "2026-11-01", evidence_url: "https://example.com/docs" });
    // models.dev gives the output limit: the statement is not published, and the build says so.
    expect(safe.max_output.value).toBe(64000);
    expect(safe.max_output.unknown_reason).toBeNull();
    expect(issues.some((issue) => issue.code === "unknown-reason-unused" && issue.target === "lab/model-a#safe.max_output")).toBe(true);
    // Nothing stated: null on every quantity of the other entry.
    const other = ext(catalog.lab!.models["model-b"]!).safe;
    expect([other.input_window, other.max_output, other.cache_short, other.cache_long].map((value) => value.unknown_reason)).toEqual([null, null, null, null]);
    // A selection says nothing of blanks: `unknown` names its entries.
    expect(OverrideFileSchema.safeParse({ provider: "lab", rules: [{ select: { cache_mode: "implicit" }, unknown: { cache_long: { kind: "not_published", text: "x" } }, request_controls: [], reason: "r", evidence }] }).success).toBe(false);
  });

  it("publishes our value for an overridden field and upstream for the rest", () => {
    const { catalog } = resolve(input([contextOverride]));
    const model = catalog.lab?.models["model-a"];
    expect(model?.limit).toEqual({ context: 1000000, output: 64000 });
    // A published correction has every key, and so has its evidence: the note is null where none was written.
    expect(ext(model!).provenance).toEqual([
      { path: "limit.context", op: "set", had_upstream: true, upstream: 200000, value: 1000000, reason: "documented higher", evidence: evidence.map((source) => ({ ...source, note: null })) },
    ]);
    expect(catalog.lab?.models["model-b"]?.limit).toEqual({ context: 100000, output: 8000 });
    expect(ext(catalog.lab!.models["model-b"]!).provenance).toEqual([]);
  });

  it("keeps our value when upstream changes that field, and follows upstream on the others", () => {
    const changed = upstream();
    changed.lab!.models["model-a"]!.limit = { context: 400000, output: 128000 };
    const { catalog } = resolve({ ...input([contextOverride]), upstream: changed });
    expect(catalog.lab?.models["model-a"]?.limit).toEqual({ context: 1000000, output: 128000 });
    expect(ext(catalog.lab!.models["model-a"]!).provenance?.[0]?.upstream).toBe(400000);
  });

  it("shows upstream again when the override is removed", () => {
    const { catalog } = resolve(input([]));
    expect(catalog.lab?.models["model-a"]?.limit).toEqual({ context: 200000, output: 64000 });
    expect(ext(catalog.lab!.models["model-a"]!).provenance).toEqual([]);
  });

  it("publishes false, marks unknown token limits, and records deletions", () => {
    const { catalog } = resolve(
      input([
        {
          provider: "lab",
          rules: [
            { models: ["model-a"], set: { capabilities: { temperature: false }, limit: { output: 0, context: null } }, reason: "r", evidence },
            { models: ["model-b"], set: { limit: { output: "$delete" } }, reason: "r", evidence },
          ],
        },
      ]),
    );
    const a = catalog.lab!.models["model-a"]!;
    expect(a.capabilities).toEqual({ temperature: false });
    expect(a.limit).toEqual({});
    expect(ext(a).provenance?.map((change) => [change.path, change.op])).toEqual([
      ["capabilities.temperature", "set"],
      ["limit.output", "unknown"],
      ["limit.context", "unknown"],
    ]);
    const b = catalog.lab!.models["model-b"]!;
    expect(b.limit).toEqual({ context: 100000 });
    expect(ext(b).provenance?.[0]).toMatchObject({ path: "limit.output", op: "delete", upstream: 8000 });
  });

  it("flags an override whose entry disappeared upstream and does not recreate the entry", () => {
    const gone = upstream();
    delete gone.lab!.models["model-a"];
    const { catalog, issues } = resolve({ ...input([contextOverride]), upstream: gone });
    expect(catalog.lab?.models["model-a"]).toBeUndefined();
    expect(issues).toEqual([expect.objectContaining({ level: "warning", code: "orphan-override", target: "lab/model-a" })]);

    const noProvider = resolve({ ...input([{ provider: "vanished", rules: [] }]) });
    expect(noProvider.catalog.vanished).toBeUndefined();
    expect(noProvider.issues[0]).toMatchObject({ code: "orphan-override", target: "vanished" });
  });

  it("reports an override that upstream has caught up with", () => {
    const { catalog, issues } = resolve(
      input([{ provider: "lab", rules: [{ models: ["model-a"], set: { limit: { context: 200000 } }, reason: "r", evidence }] }]),
    );
    expect(issues).toEqual([expect.objectContaining({ level: "notice", code: "redundant-override", target: "lab/model-a#limit.context" })]);
    expect(ext(catalog.lab!.models["model-a"]!).provenance).toEqual([]);
  });

  it("removes excluded models and providers and lists them", () => {
    const { catalog, exclusions } = resolve(
      input([
        { provider: "lab", rules: [{ models: ["model-b"], exclude: true, reason: "retired", evidence }] },
        { provider: "lab-coding-plan", exclude: { reason: "closed", evidence }, rules: [] },
      ]),
    );
    expect(Object.keys(catalog)).toEqual(["lab"]);
    expect(Object.keys(catalog.lab!.models)).toEqual(["model-a"]);
    expect(exclusions.map((item) => item.target)).toEqual(["lab/model-b", "lab-coding-plan"]);
    expect(exclusions.map((item) => [item.kind, item.leaves_out, item.date, item.evidence.length, item.entries])).toEqual([["entry", null, null, 1, 1], ["provider", null, null, 1, 1]]);
  });

  it("refuses to override reserved fields", () => {
    const { issues } = resolve(input([{ provider: "lab", rules: [{ models: ["model-a"], set: { id: "other" }, reason: "r", evidence }] }]));
    expect(issues[0]).toMatchObject({ level: "error", code: "reserved-field" });
  });

  it("is deterministic and leaves its input untouched", () => {
    const first = input([contextOverride]);
    const snapshot = JSON.stringify(first);
    expect(JSON.stringify(resolve(first))).toBe(JSON.stringify(resolve(clone(first))));
    expect(JSON.stringify(first)).toBe(snapshot);
  });
});

describe("resolve: access and additions", () => {
  it("classifies access by name, pattern, then default, and never calls a default reviewed", () => {
    const { catalog } = resolve(input());
    expect(providerExt(catalog.lab!)).toMatchObject({ origin: "upstream", access: "api", access_reviewed: false });
    expect(providerExt(catalog["lab-coding-plan"]!)).toMatchObject({ access: "subscription", access_reviewed: false });
    expect(ext(catalog["lab-coding-plan"]!.models["model-a"]!).access).toBe("subscription");
  });

  it("adds a provider and inherits identity only", () => {
    const { catalog } = resolve(
      input([], {
        additions: [
          {
            id: "lab-login",
            name: "Lab login",
            access: "subscription",
            access_basis: "a login",
            evidence,
            // Evaluated on the login: an entry on a subscription needs that, or the vendor's list and price.
            models: [{ id: "a", inherits: "lab/model-a", evidence: [{ ...evidence[0]!, kind: "measured" as const }] }],
          },
        ],
      }),
    );
    const model = catalog["lab-login"]!.models.a!;
    expect(model).toMatchObject({ id: "a", name: "Model A", family: "a", canonical_id: "lab/model-a" });
    expect(model.limit).toBeUndefined();
    expect(model.capabilities).toBeUndefined();
    expect(ext(model)).toMatchObject({ origin: "added", access: "subscription", inherited: { from: "lab/model-a" }, verified: "2026-11-01" });
  });

  it("gives an added subscription entry the API list price, marked as inherited", () => {
    const cost = { text: { input: { price: 4, cache: { read: 0.4 } }, output: { price: 20 } } };
    const priced = upstream();
    priced.lab!.models["model-a"]!.cost = cost;
    priced["lab-coding-plan"]!.models["model-a"]!.cost = { text: { input: { price: 0 }, output: { price: 0 } } };
    // Each evaluated on the login: an entry on a subscription needs that, or the vendor's list and price.
    const measured = [{ ...evidence[0]!, kind: "measured" as const }];
    const login = (accessMethod: "subscription" | "api", models: AuthoredProvider["models"]): AuthoredProvider => ({
      id: `lab-${accessMethod}`,
      name: "Lab other",
      access: accessMethod,
      access_basis: "stated",
      evidence,
      models,
    });
    const { catalog } = resolve(
      input(
        // A correction to the API price is carried too: the price is taken after the overrides.
        [{ provider: "lab", rules: [{ models: ["model-a"], set: { cost: { text: { output: { price: 25 } } } }, reason: "price list", evidence }] }],
        {
          upstream: priced,
          additions: [
            login("subscription", [
              { id: "a", inherits: "lab/model-a", evidence: measured },
              { id: "own", inherits: "lab/model-a", fields: { cost: { text: { input: { price: 1 }, output: { price: 2 } } } }, evidence: measured },
              { id: "from-plan", inherits: "lab-coding-plan/model-a", evidence: measured },
              { id: "unpriced", inherits: "lab/model-b", evidence: measured },
              { id: "alone", evidence: measured },
            ]),
            login("api", [{ id: "a", inherits: "lab/model-a", evidence }]),
          ],
        },
      ),
    );
    const models = catalog["lab-subscription"]!.models;
    expect(models.a!.cost).toEqual({ text: { input: { price: 4, cache: { read: 0.4 } }, output: { price: 25 } } });
    expect(ext(models.a!).inherited?.fields).toContain("cost");
    expect(summarize("lab-subscription", models.a!, 0, PUBLISHED)).toMatchObject({ price_in: 4, price_out: 25, price_from: "lab/model-a", access: "subscription" });
    // A price of its own is kept and is not marked.
    expect(models.own!.cost).toEqual({ text: { input: { price: 1 }, output: { price: 2 } } });
    expect(summarize("lab-subscription", models.own!, 0, PUBLISHED).price_from).toBeNull();
    // Nothing is taken from another plan, from an entry without a price, or without a named entry.
    for (const id of ["from-plan", "unpriced", "alone"]) {
      expect(models[id]!.cost).toBeUndefined();
      expect(ext(models[id]!).inherited?.fields ?? []).not.toContain("cost");
    }
    // An API entry we add has a price of its own to find: it does not take the lab's.
    expect(catalog["lab-api"]!.models.a!.cost).toBeUndefined();
    // The entries it was taken from are untouched.
    expect(ext(catalog.lab!.models["model-a"]!).inherited).toBeNull();
    expect(catalog["lab-coding-plan"]!.models["model-a"]!.cost).toBeUndefined();
  });

  it("publishes the same API list cost and reference pricing on an imported plan entry", () => {
    const priced = upstream();
    priced.lab!.models["model-a"] = { ...priced.lab!.models["model-a"]!, canonical_id: "lab/model-a", cost: { text: { input: { price: 4, overrides: [{ when: { context: { gt: 200000 } }, price: 8 }] }, output: { price: 20 } } } };
    // A dated copy of the same model comes first by id; the entry with the canonical id itself is the reference.
    priced.lab!.models["model-a-0101"] = { id: "model-a-0101", name: "Model A 0101", canonical_id: "lab/model-a", cost: { text: { input: { price: 9 }, output: { price: 9 } } } };
    const zero = { text: { input: { price: 0 }, output: { price: 0 } } };
    priced["lab-coding-plan"]!.models = {
      "model-a": { id: "model-a", name: "Model A", canonical_id: "lab/model-a", cost: zero },
      listed: { id: "listed", name: "Listed", canonical_id: "elsewhere/model-x", cost: { text: { input: { price: 0.2 }, output: { price: 1.2 } } } },
      free: { id: "free", name: "Free", cost: zero },
    };
    const { catalog } = resolve(input([], { upstream: priced }));
    const plan = catalog["lab-coding-plan"]!.models;
    // The cost field carries the same rates as the reference record, including the conditional rates.
    expect(plan["model-a"]!.cost).toEqual(priced.lab!.models["model-a"]!.cost);
    expect(priced["lab-coding-plan"]!.models["model-a"]!.cost).toEqual(zero);
    expect(ext(plan["model-a"]!).inherited).toBeNull();
    expect(ext(plan["model-a"]!).pricing).toMatchObject({ billing: "reference", reference_ref: "lab/model-a", rule_order: "listed" });
    expect(summarize("lab-coding-plan", plan["model-a"]!, 0, PUBLISHED)).toMatchObject({ price_in: 4, price_out: 20, price_from: "lab/model-a", origin: "upstream" });
    // The conditional rates come with it: base prices first, then the override.
    expect(ext(plan["model-a"]!).pricing.rules!.map((rule) => rule.amount)).toEqual([4, 20, 8]);
    // An entry without an API reference publishes no normalized rates and omits an all-zero plan placeholder.
    expect(ext(plan.listed!).pricing).toMatchObject({ billing: "not_applicable", coverage: "not_applicable", reference_ref: null, rules: null });
    expect(plan.listed!.cost).toEqual({ text: { input: { price: 0.2 }, output: { price: 1.2 } } });
    expect(summarize("lab-coding-plan", plan.listed!, 0, PUBLISHED)).toMatchObject({ price_in: null, price_out: null, price_from: null });
    expect(plan.free!.cost).toBeUndefined();
    expect(ext(plan.free!).pricing).toMatchObject({ billing: "not_applicable", coverage: "not_applicable", rules: null });
    expect(summarize("lab-coding-plan", plan.free!, 0, PUBLISHED)).toMatchObject({ price_in: null, price_out: null, price_from: null });
    // The API entries are billed by their own rates and refer to nothing.
    expect(ext(catalog.lab!.models["model-a"]!).pricing).toMatchObject({ billing: "per_use", reference_ref: null });
    expect(summarize("lab", catalog.lab!.models["model-a-0101"]!, 0, PUBLISHED)).toMatchObject({ price_in: 9, price_from: null });
  });

  it("flags an addition that upstream now has too", () => {
    const { issues } = resolve(
      input([], { additions: [{ id: "lab", name: "Lab", access: "api", access_basis: "b", evidence, models: [] }] }),
    );
    expect(issues[0]).toMatchObject({ level: "warning", code: "addition-collides", target: "lab" });
  });
});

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

describe("resolve: an entry added to a subscription has a basis", () => {
  // The rule since 2026-11-29: an entry on a subscription exists because the model was evaluated there, or because the
  // vendor's own list names it and the vendor's own page states its price. Listed alone is not enough.
  const page = "https://docs.vendor.ai/models";
  const price = (url = page) => ({
    coverage: "partial" as const, billing: "per_use" as const, reference_ref: null, rule_order: "listed" as const, unparsed: [],
    rules: [
      { id: "input", when: null, meter: "text.input", operation: "set" as const, amount: 8, currency: "USD", unit: { name: "token", quantity: 1000000 }, applies_to: "all_usage" as const, source_path: null },
      { id: "output", when: null, meter: "text.output", operation: "set" as const, amount: 40, currency: "USD", unit: { name: "token", quantity: 1000000 }, applies_to: "all_usage" as const, source_path: null },
    ],
    evidence: [{ kind: "documented" as const, url, date: "2026-11-29", note: "Input $8.00, output $40.00 per 1M tokens." }],
  });
  const listedEvidence: Evidence[] = [{ kind: "listed", url: "https://github.com/ngvoicu/groundtruth/blob/main/listed.json", date: "2026-11-28" }];
  const vendor = (models: AuthoredProvider["models"], accessMethod: "subscription" | "api" = "subscription"): AuthoredProvider => ({
    id: "vendor", name: "Vendor", doc: "https://docs.vendor.ai", access: accessMethod, access_basis: "a login", evidence, models,
  });
  const listed = { vendor: ["priced", "unpriced", "elsewhere"] };

  it("adds a model the vendor lists with the vendor's own price: the price is the entry's, the lab's model is its reference model", () => {
    const { catalog, issues } = resolve(input([], { listed, additions: [vendor([{ id: "priced", inherits: "lab/model-a", pricing: price(), evidence: listedEvidence }])] }));
    const model = catalog.vendor!.models.priced!;
    expect(issues.filter((issue) => issue.target.startsWith("vendor/"))).toEqual([]);
    expect(model).toMatchObject({ name: "Model A", canonical_id: "lab/model-a" });
    expect(ext(model).pricing).toMatchObject({ billing: "per_use", reference_ref: null });
    expect(model.cost).toEqual({ text: { input: { price: 8 }, output: { price: 40 } } });
    expect(ext(model).inherited?.fields).not.toContain("cost");
    expect(summarize("vendor", model, 0, PUBLISHED)).toMatchObject({ price_in: 8, price_out: 40, price_from: null });
    expect(ext(model).safe.price).toMatchObject({ source: "providers.dev", agreement: "single" });
  });

  it("gives no entry to a model the vendor lists without a price on its own page, and fails the build", () => {
    for (const authored of [
      { id: "unpriced", inherits: "lab/model-a", evidence: listedEvidence },
      { id: "elsewhere", inherits: "lab/model-a", pricing: price("https://example.com/someone-elses-prices"), evidence: listedEvidence },
    ]) {
      const { catalog, issues } = resolve(input([], { listed, additions: [vendor([authored])] }));
      expect(catalog.vendor!.models[authored.id]).toBeUndefined();
      expect(issues).toContainEqual(expect.objectContaining({ level: "error", code: "entry-without-basis", target: `vendor/${authored.id}` }));
    }
  });

  it("leaves out a priced model the vendor's list does not name, with a warning", () => {
    for (const lists of [listed, undefined]) {
      const { catalog, issues } = resolve(input([], { ...(lists ? { listed: lists } : {}), additions: [vendor([{ id: "gone", inherits: "lab/model-a", pricing: price(), evidence: listedEvidence }])] }));
      expect(catalog.vendor!.models.gone).toBeUndefined();
      expect(issues).toContainEqual(expect.objectContaining({ level: "warning", code: "entry-not-listed", target: "vendor/gone" }));
    }
  });

  it("keeps an entry evaluated on the subscription without a price, and does not judge an API provider's", () => {
    const evaluated = resolve(input([], { additions: [vendor([{ id: "run", inherits: "lab/model-a", evidence: [{ ...evidence[0]!, kind: "measured" }] }])] }));
    expect(evaluated.catalog.vendor!.models.run).toBeDefined();
    const api = resolve(input([], { additions: [vendor([{ id: "a", inherits: "lab/model-a", evidence }], "api")] }));
    expect(api.catalog.vendor!.models.a).toBeDefined();
    expect(api.issues.filter((issue) => issue.code === "entry-without-basis" || issue.code === "entry-not-listed")).toEqual([]);
  });
});

describe("resolve: the base model of a measured entry, and the lab's price it refers to", () => {
  // A made-up lab whose API entry names its canonical model by a dated id no entry has, and a lab whose every price is 0.
  const labs = (): UpstreamCatalog => ({
    ...upstream(),
    lab: {
      id: "lab",
      name: "Lab",
      models: {
        "lab-flash": { id: "lab-flash", name: "Lab Flash", canonical_id: "lab/lab-v2-flash-1017", cost: { text: { input: { price: 0.15, cache: { read: 0.003 } }, output: { price: 0.6 } } } },
        "lab-v2-flash": { id: "lab-v2-flash", name: "Lab V2 Flash", canonical_id: "lab/lab-v2-flash-1017", cost: { text: { input: { price: 0.15 }, output: { price: 0.6 } } } },
      },
    },
    trial: { id: "trial", name: "Trial", models: { "free-model": { id: "free-model", name: "Free model", canonical_id: "trial/free-model-120b", cost: { text: { input: { price: 0 }, output: { price: 0 } } } } } },
  });
  const run = (id: string, model: string, base: string) => observedRun({ id, route: "lab-login", client: "direct", model, base_model: base, date: "2026-11-06", source: `results/${id}.json`, latest: true });
  const observed: ObservedFile = {
    schema: 1,
    repository: "https://github.com/example/probe",
    routes: { "lab-login": "Lab login" },
    clients: { direct: "plain requests" },
    counting_rules: COUNTING_RULES,
    cache: [run("r1", "flash", "lab/lab-v2-flash-1017"), run("r2", "ghost", "lab/nothing-like-it"), run("r3", "free", "trial/free-model-120b")],
    limits: [],
    known: [],
  };
  const login = { id: "lab-login", name: "Lab login", access: "subscription" as const, access_basis: "a login", evidence, models: [] };
  const labels = { clients: { direct: { id: "direct", label: "Straight to the provider", kind: "direct" as const } }, omit_note_parts_mentioning: [] };
  const resolved = () => resolve(input([], { upstream: labs(), observed, routes: { "lab-login": { provider: "lab-login" } }, labels, additions: [login] }));

  it("takes a measured model's base model from any of its rows, where its first names none", () => {
    // The newest run comes first in the file and names no base model; an older one names it.
    const first = { ...observed, cache: [{ ...observed.cache[0]!, id: "r0", base_model: undefined, date: "2026-11-30" }, ...observed.cache] } as ObservedFile;
    const { catalog } = resolve(input([], { upstream: labs(), observed: first, routes: { "lab-login": { provider: "lab-login" } }, labels, additions: [login] }));
    const flash = catalog["lab-login"]!.models.flash!;
    expect(flash.canonical_id).toBe("lab/lab-v2-flash-1017");
    expect(ext(flash).pricing).toMatchObject({ billing: "reference", reference_ref: "lab/lab-flash" });
    expect(ext(flash).cache.evaluations.map((one) => one.id).sort()).toEqual(["r0", "r1"]);
  });

  it("finds the lab's entry by its canonical id where the base model is no entry, and refers to its price", () => {
    const { catalog } = resolved();
    const flash = catalog["lab-login"]!.models.flash!;
    expect(flash.canonical_id).toBe("lab/lab-v2-flash-1017");
    // Nothing else is taken from the lab's entry: it is not inherited from.
    expect(ext(flash).inherited).toBeNull();
    // No entry has the dated id itself: the first by id serves it.
    expect(ext(flash).pricing).toMatchObject({ billing: "reference", reference_ref: "lab/lab-flash" });
    expect(summarize("lab-login", flash, 0, PUBLISHED)).toMatchObject({ price_in: 0.15, price_out: 0.6, price_from: "lab/lab-flash" });
  });

  it("warns where the base model is neither an entry nor a canonical id, and refers to no price", () => {
    const { catalog, issues } = resolved();
    expect(issues.filter((issue) => issue.code === "base-model-unmatched")).toEqual([
      expect.objectContaining({ level: "warning", target: "lab-login/ghost", message: expect.stringContaining('"lab/nothing-like-it"') }),
    ]);
    const ghost = catalog["lab-login"]!.models.ghost!;
    expect(ghost.canonical_id).toBeUndefined();
    expect(ext(ghost).pricing).toMatchObject({ billing: "not_applicable", reference_ref: null, rules: null });
  });

  it("takes no lab entry whose every price is 0 as a reference: the entry stays not applicable", () => {
    const { catalog } = resolved();
    const free = catalog["lab-login"]!.models.free!;
    expect(free.canonical_id).toBe("trial/free-model-120b");
    expect(ext(free).pricing).toMatchObject({ coverage: "not_applicable", billing: "not_applicable", reference_ref: null, rules: null });
    expect(summarize("lab-login", free, 0, PUBLISHED)).toMatchObject({ price_in: null, price_out: null, price_from: null });
  });

  it("reads a cost as listing a price where any price in it is above 0; conditions and factors are no prices", () => {
    expect(listsPrice({ text: { input: { price: 0 }, output: { price: 0 } } })).toBe(false);
    expect(listsPrice({ text: { input: { price: 0, cache: { read: 0 } }, output: { price: 0 } }, multipliers: [{ when: { utc_hours: { gte: 16 } }, factor: 0.5 }] })).toBe(false);
    expect(listsPrice({ text: { input: { price: 0, overrides: [{ when: { context: { gt: 200000 } }, price: 0 }] }, output: { price: 0 } } })).toBe(false);
    expect(listsPrice({})).toBe(false);
    expect(listsPrice({ text: { input: { price: 0, cache: { read: 0.1 } }, output: { price: 0 } } })).toBe(true);
    expect(listsPrice({ text: { input: { price: 0.15 }, output: { price: 0.6 } } })).toBe(true);
  });
});

describe("resolve: measurements", () => {
  /** A run as the tests write it; `observedRun` adds what groundtruth's counting rules give it. */
  const RUN_1 = {
    id: "run-1",
    route: "lab-api",
    client: "direct",
    model: "model-a",
    models_dev: "lab/model-a",
    date: "2026-11-05",
    source: "results/run-1.json",
    checks: [{ age_s: 300, warm: 3, total: 3 }],
    last_warm_s: 300,
    first_all_cold_s: null,
    latest: true,
  };
  const observed: ObservedFile = {
    schema: 1,
    repository: "https://github.com/example/probe",
    routes: { "lab-api": "Lab API key", "lab-login": "Lab login" },
    clients: { direct: "plain requests", "tool-x": "internal tool" },
    counting_rules: COUNTING_RULES,
    cache: [
      RUN_1,
      { id: "old", route: "lab-api", client: "direct", model: "model-a", models_dev: "lab/model-a", date: "2026-10-01", source: "results/old.json" },
      { id: "run-2", route: "lab-login", client: "direct", model: "a", base_model: "lab/model-a", date: "2026-11-06", source: "results/run-2.json", latest: true },
      { id: "run-3", route: "nowhere", client: "direct", model: "x", date: "2026-11-06", source: "results/run-3.json", latest: true },
    ].map(observedRun),
    limits: [],
    known: [],
  };
  const login = { id: "lab-login", name: "Lab login", access: "subscription" as const, access_basis: "a login", evidence, models: [] };
  const routes = { "lab-api": { provider: "lab" }, "lab-login": { provider: "lab-login" } };
  const directLabel = { clients: { direct: { id: "direct", label: "Straight to the provider", kind: "direct" as const } }, omit_note_parts_mentioning: [] };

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

    it("reads groundtruth's reading of each run and walks no check of its own: there is one number, and no lifetime-differs", () => {
      const runs: ObservedFile = {
        ...observed,
        cache: [
          // The checks alone would give 600; groundtruth's 300 is what is published.
          run("read", [{ age_s: 300, warm: 3, total: 3 }, { age_s: 600, warm: 3, total: 3 }], { all_warm_through_s: 300, first_miss_s: null }),
          // A run that does not count gives no lifetime, whatever its checks.
          run("held", [{ age_s: 300, warm: 3, total: 3 }], { counts: false, all_warm_through_s: null, why_not: "thin", thin_ages_s: [300], stands: false, options: { reasoning: "low" } }),
        ],
      };
      const { catalog, issues } = resolve(input([], { observed: runs, routes, labels: directLabel, additions: [login] }));
      const cache = ext(catalog.lab!.models["model-a"]!).cache;
      expect(cache.lifetime.lifetimes.map((item) => [item.evaluation_ids, item.lifetime_s])).toEqual([[["read"], 300]]);
      expect(cache.lifetime.short).toMatchObject({ safe_s: 300, evaluations: 1 });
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
      // A2: 0, first miss at once; the entry stays CX2's 20 minutes.
      expect(items("astra")).toEqual([["agent-gateway-2026-11-27/A2", 0, 0, false], ["own-clients-2026-11-23/CX2", 1200, 1500, true]]);
      expect(value("astra")).toEqual([1200, "own-clients-2026-11-23/CX2"]);
      // DV13 and DV16: 0, first miss at once, the entry's value.
      expect(value("argon")).toEqual([0, "own-clients-2026-11-24/DV13"]);
      expect(items("wonder")).toEqual([["own-clients-2026-11-24/DV16", 0, 0, true]]);
      // CL4: 0 at once, for comparison; CX6 gives 2.5 min.
      expect(items("luna")).toEqual([["logins-long-2026-11-17/CL4", 0, 0, false], ["own-clients-2026-11-24/CX6", 150, 300, true]]);
      expect(value("luna")).toEqual([150, "own-clients-2026-11-24/CX6"]);
      // Sol: CX3 held back and published; H1 of 2026-11-07 stands: 5 min, first miss 15 min.
      expect(entry("sol").cache.evaluations.map((run) => [run.id, run.counts, run.stands, run.why_not])).toEqual([
        ["own-clients-2026-11-24/CX3", false, false, "thin"],
        ["harness-2026-11-07/H1", true, true, null],
      ]);
      expect(items("sol")).toEqual([["harness-2026-11-07/H1", 300, 900, true]]);
      expect(value("sol")).toEqual([300, "harness-2026-11-07/H1"]);
      expect(entry("sol").cache.lifetime.short).toMatchObject({ safe_s: 300, date: "2026-11-07", first_miss_s: 900 });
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
      expect(records(forward)["lab/model-c"]!.short).toMatchObject({ documented_s: 60, measured_s: 0, safe_s: 0, clients: 2 });
      expect(records(backward)).toEqual(records(forward));
      expect(records(otherLocale)).toEqual(records(forward));
    });
  });
});
