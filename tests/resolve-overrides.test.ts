import { describe, expect, it } from "vitest";
import { summarize } from "../src/core/entries.ts";
import { clone } from "../src/core/merge.ts";
import { resolve } from "../src/core/resolve.ts";
import { OverrideFile as OverrideFileSchema, ext, type AuthoredProvider, type OverrideFile } from "../src/core/schema.ts";
import { PUBLISHED, evidence, input, upstream } from "./resolve-fixtures.ts";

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

    // A statement about a request field that is not the cache's selects the models the page names, with no cache
    // mode: the control reaches them, and the entry is still neither corrected nor evaluated by it.
    const persistent = { ...control, id: "reasoning.persistent", bindings: [{ location: "body", path: "/reasoning/experimental/persistent/deadline", scope: "request" }], options: [{ value: "24h", attributes: null, settings: null, when: null }], default: { value: null } };
    const byName = resolve(input([OverrideFileSchema.parse({ provider: "lab", rules: [{ select: { models: ["model-a", "model-gone"] }, request_controls: [persistent], reason: "The page names model-a", evidence }] })]));
    expect(ext(byName.catalog.lab!.models["model-a"]!).request_controls.items.map((item) => item.id)).toEqual(["cache.retention", "reasoning.persistent", "service_tier"]);
    expect(summarize("lab", byName.catalog.lab!.models["model-a"]!, 0, PUBLISHED)).toMatchObject({ origin: "upstream", verified: null });
    expect(ext(byName.catalog.lab!.models["model-b"]!).request_controls.items.map((item) => item.id)).toEqual(["cache.retention", "service_tier"]);
    expect(byName.issues).toEqual([expect.objectContaining({ level: "warning", code: "orphan-override", target: "lab/model-gone" })]);
    // With no cache mode, a selection names its models, and selects no lifetimes.
    expect(invalid({ select: {}, request_controls: [control] })).toBe(false);
    expect(invalid({ select: { cache_ttl: ["5m"], models: ["model-a"] }, request_controls: [control] })).toBe(false);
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

  it("keeps an entry exclusion active after upstream drops the model so listings cannot re-introduce it", () => {
    const gone = upstream();
    delete gone.lab!.models["model-b"];
    const { catalog, exclusions, issues } = resolve({
      ...input([{ provider: "lab", rules: [{ models: ["model-b"], exclude: true, reason: "retired", evidence }] }]),
      upstream: gone,
    });
    expect(Object.keys(catalog.lab!.models)).toEqual(["model-a"]);
    expect(issues).toEqual([]);
    expect(exclusions).toEqual([
      { kind: "entry", target: "lab/model-b", leaves_out: null, reason: "retired", date: null, evidence: evidence.map((source) => ({ ...source, note: null })), entries: 0 },
    ]);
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
