// What a publication holds: the catalog, the index of summaries, the lists made from them, and the contract they all fit.
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { stringify } from "yaml";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import { indexViews } from "../scripts/lib/page-data.ts";
import { BUILD_FILES, readBuildMeta, readCatalog, readIndex, readListings, readRequired } from "../scripts/lib/publication.ts";
import { publish } from "../scripts/lib/publish.ts";
import { loadUpstream, sync } from "../scripts/lib/sync.ts";
import { MeasuredLimitSchema } from "../src/core/contract.ts";
import { emptyCacheLifetime, lifetimeSeconds } from "../src/core/cache.ts";
import { NO_CACHE_MANAGEMENT } from "../src/core/cache-management.ts";
import { summarize, type Summary } from "../src/core/entries.ts";
import type { SummaryJSON } from "../src/core/v3/contract.ts";
import { isObject } from "../src/core/merge.ts";
import type { Page } from "../src/core/page.ts";
import { MARK } from "../src/core/page-shell.ts";
import type { PageData } from "../src/core/pages.ts";
import { filterProviders, monthsBefore, parseQuery, runQuery } from "../src/core/query.ts";
import { canonicalModels, inputWindowRange, listEvaluations, modelsFor, withoutEntries } from "../src/core/resources.ts";
import { listsPrice, splitRef } from "../src/core/resolve.ts";
import { ext, type Catalog, type ModelExtension } from "../src/core/schema.ts";
import { COUNTING_RULES, builtPage, depsFrom, type Deps, fetchReturning, fixturePi, fixtureUpstream, contractProblems, inputWindowRuleBreaks, lifetimeRuleBreaks, pageDataFrom, piShort, ROOT, safeBreaks, summaryOf, tempDataDir, writeAuthored, writePiSnapshot } from "./helpers.ts";

let deps: Deps;
let published: string;

beforeAll(async () => {
  const dataDir = tempDataDir();
  await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
  writeAuthored(dataDir);
  writeFixtureLimits(dataDir);
  // The working-day benchmark: run 1 as groundtruth published it (tests/workday.test.ts).
  copyFileSync(join(ROOT, "tests", "fixtures", "workday.json"), join(dataDir, "sources", "workday.json"));
  const report = publish({ dataDir, rootDir: ROOT, v3: true });
  expect(report.errors).toEqual([]);
  published = join(dataDir, "published");
  deps = depsFrom(published);
});

/**
 * Limit evaluations for the fixture, all on the one added entry (added-login/lab/model-2, whose provider file states
 * limit.context 900,000), so that no other entry and no count of the fixture changes: a window named equal to the
 * documented one, with a date of its own; a bracket from a folder date, well under it; an accepted size read to the
 * end; and an accepted size with nothing else, which does not count.
 */
function writeFixtureLimits(dataDir: string): void {
  const row = { route: "login", model: "lab/model-2", models_dev: "added-login/lab/model-2", source: "results/limits-2026-11-09/limits.jsonl" };
  mkdirSync(join(dataDir, "sources"), { recursive: true });
  writeFileSync(join(dataDir, "sources", "observed.json"), JSON.stringify({
    schema: 1, repository: "https://github.com/example/probe", routes: { login: "The added login" }, clients: {}, counting_rules: COUNTING_RULES, cache: [],
    limits: [
      { ...row, client: "direct", context: 900000, date: "2026-11-10" },
      { ...row, client: "proxy", input_accepted: 850000, input_refused: 880000 },
      { ...row, client: "agent", input_accepted: 600000, input_read: 600000, date: "2026-11-11" },
      { ...row, client: "cli", input_accepted: 990000, note: "answered; not checked that it was read" },
    ],
  }));
  const kinds: Record<string, string> = { direct: "direct", proxy: "proxy", agent: "proxy", cli: "own-client" };
  writeFileSync(join(dataDir, "authored", "measurement-labels.yaml"), stringify({ clients: Object.fromEntries(["direct", "proxy", "agent", "cli"].map((id) => [id, { id, label: `Client ${id}`, kind: kinds[id] }])) }));
}

/** A search over the fixture's entries, as the site and the API run it. */
function search(params: string): Page<Summary> {
  const parsed = parseQuery(new URLSearchParams(params));
  if (!parsed.ok) throw new Error(`not a valid query: ${params}`);
  return runQuery(deps.index.entries, parsed.query);
}
/** The parameters a search refuses, sorted; none where it is valid. */
function refused(params: string): string[] {
  const parsed = parseQuery(new URLSearchParams(params));
  return parsed.ok ? [] : parsed.errors.map((error) => error.param).sort();
}
const extensionIn = (catalog: Catalog, ref: string): ModelExtension => {
  const { provider, model } = splitRef(ref)!;
  return ext(catalog[provider]!.models[model]!);
};

describe("the entries", () => {
  /** An entry's summary in each list that holds it: the index, a search, and its canonical model. */
  const summariesEverywhere = (ref: string): Summary[] => {
    const summary = deps.index.entries.find((entry) => entry.ref === ref)!;
    const lists = [search(`provider=${summary.provider}&limit=200`).data, modelsFor(deps.index).find((model) => model.id === summary.canonical_id)!.entries];
    return [summary, ...lists.map((entries) => entries.find((entry) => entry.ref === ref)!)];
  };

  it("have the same pricing and controls in every list and in the catalog", () => {
    const expected = extensionIn(readCatalog(published), "provider-02/lab/model-4");
    for (const summary of summariesEverywhere("provider-02/lab/model-4")) {
      expect(summary.pricing).toEqual(expected.pricing);
      expect(summary.request_controls).toEqual(expected.request_controls);
    }
  });

  it("have the same cache lifetime record in every list and in the catalog", () => {
    const catalog = readCatalog(published);
    for (const ref of ["provider-02/lab/model-4", "provider-02/lab/model-2", "provider-03/model-1"]) {
      for (const summary of summariesEverywhere(ref)) expect(summary.cache_lifetime, ref).toEqual(extensionIn(catalog, ref).cache.lifetime);
    }
    // The fixture's three kinds: lifetimes documented (5m, 1h), documented as not caching, caching without a lifetime.
    const lifetimes = (ref: string) => deps.index.entries.find((entry) => entry.ref === ref)!.cache_lifetime;
    expect([lifetimes("provider-02/lab/model-4").short.safe_s, lifetimes("provider-02/lab/model-4").long.safe_s]).toEqual([300, 3600]);
    expect([lifetimes("provider-02/lab/model-2").short.safe_s, lifetimes("provider-02/lab/model-2").short.basis]).toEqual([0, "documented"]);
    expect([lifetimes("provider-03/model-1").short.safe_s, lifetimes("provider-03/model-1").short.basis]).toEqual([null, "none"]);
  });

  it("keeps every required summary key in its published order", () => {
    expect(Object.keys(deps.index.entries[0]!)).toEqual([
      "ref", "provider", "model", "name", "type", "family", "canonical_id", "status", "release_date", "access", "origin", "context", "input", "max_output", "input_window", "safe",
      "cache", "cache_modes", "cache_mode_support", "cache_retention", "cache_lifetime", "evaluation_count",
      "price_in", "price_out", "price_from", "price_at_publication", "api_twin", "api_twin_unknown_reason", "counted_price", "pricing", "request_controls", "effort", "measured_input_accepted", "measured_input_refused", "measured_limit_count", "overridden_fields", "verified", "changed", "shard", "pi", "cache_management",
    ]);
    // No other key of a summary depends on the lifetime record.
    const exported = readCatalog(published);
    for (const entry of deps.index.entries) {
      const model = structuredClone(exported[entry.provider]!.models[entry.model]!);
      delete (model.providers_dev as unknown as { cache: Partial<ModelExtension["cache"]> }).cache.lifetime;
      const { cache_lifetime: _without, ...rest } = summarize(entry.provider, model, entry.shard, deps.index.generated_at);
      const { cache_lifetime: _with, ...published } = entry;
      expect(rest).toEqual(published);
    }
  });

  it("have the same input window record in every list and in the catalog", () => {
    const catalog = readCatalog(published);
    for (const ref of ["added-login/lab/model-2", "provider-02/lab/model-4", "provider-03/model-7"]) {
      for (const summary of summariesEverywhere(ref)) expect(summary.input_window, ref).toEqual(extensionIn(catalog, ref).limits.input_window);
    }
    // The fixture's three kinds: measured (the direct window on the login, the proxy's lower values not counted),
    // documented, nothing known (model-7 has no limit).
    const basis = (ref: string) => deps.index.entries.find((entry) => entry.ref === ref)!.input_window;
    expect([basis("added-login/lab/model-2").basis, basis("added-login/lab/model-2").tokens]).toEqual(["measured", 900000]);
    expect([basis("provider-02/lab/model-4").basis, basis("provider-02/lab/model-4").tokens, basis("provider-02/lab/model-4").source]).toEqual(["documented", 500000, "models.dev"]);
    expect([basis("provider-03/model-7").basis, basis("provider-03/model-7").tokens]).toEqual(["none", null]);
  });

  it("adds input_window to a summary and leaves every other key as it was", () => {
    const exported = readCatalog(published);
    for (const entry of deps.index.entries) {
      const model = structuredClone(exported[entry.provider]!.models[entry.model]!);
      delete (model.providers_dev as unknown as { limits: Partial<ModelExtension["limits"]> }).limits.input_window;
      const { input_window: _without, ...rest } = summarize(entry.provider, model, entry.shard, deps.index.generated_at);
      const { input_window: _with, ...published } = entry;
      expect(rest).toEqual(published);
    }
  });

  it("pages through every entry once, in a fixed order", () => {
    const seen: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const page: Page<Summary> = search(`limit=200&offset=${offset}`);
      expect(page.total).toBe(601);
      seen.push(...page.data.map((entry) => entry.ref));
      offset = page.next_offset;
    }
    expect(seen).toHaveLength(601);
    expect(new Set(seen).size).toBe(601);
    expect(seen).toEqual([...seen].sort((a, b) => (a < b ? -1 : 1)));
    expect(search("limit=200").data.map((entry) => entry.ref)).toEqual(seen.slice(0, 200));
  });

  it("defaults to 50 and refuses more than 200", () => {
    expect(search("").data).toHaveLength(50);
    expect(refused("limit=201")).toEqual(["limit"]);
    expect(refused("limit=0")).toEqual(["limit"]);
  });

  it("keeps only the models released in the last N months", () => {
    expect(monthsBefore("2026-11-13", 6)).toBe("2026-05-13");
    expect(monthsBefore("2026-01-13", 3)).toBe("2025-10-13");
    expect(monthsBefore("2026-05-31", 3)).toBe("2026-02-28");
    expect(monthsBefore("2026-11-13", 24)).toBe("2024-11-13");

    const entry = (ref: string, release_date: string | null = null) => summaryOf({ ref, provider: "p", model: ref, release_date });
    const entries = [entry("old", "2026-05-12"), entry("edge", "2026-05-13"), entry("new", "2026-10-01"), entry("month", "2026-05"), entry("old-month", "2026-04"), entry("undated")];
    const run = (months: string) => {
      const parsed = parseQuery(new URLSearchParams(`max_age_months=${months}`));
      if (!parsed.ok) throw new Error("not a valid query");
      return runQuery(entries, parsed.query, "2026-11-13").data.map((item) => item.ref);
    };
    // Six months back from 13 November is 13 May. A date known only to the month counts when the month is in range. No date, no match.
    expect(run("6")).toEqual(["edge", "month", "new"]);
    expect(run("1")).toEqual([]);
    expect(run("600")).toEqual(["edge", "month", "new", "old", "old-month"]);

    expect(refused("max_age_months=0")).toEqual(["max_age_months"]);
    expect(refused("max_age_months=601")).toEqual(["max_age_months"]);
    // Every entry of the fixture has a date except the added one, which takes its date from the entry it names.
    expect(search("max_age_months=600&limit=1").total).toBe(601);
  });

  it("filters by provider, access, origin and type", async () => {
    const byProvider = search("provider=provider-03,provider-04&limit=200");
    expect(byProvider.total).toBe(40);
    expect(new Set(byProvider.data.map((entry) => entry.provider))).toEqual(new Set(["provider-03", "provider-04"]));
    const subscription = search("access=subscription");
    expect(subscription.data.map((entry) => entry.ref)).toEqual(["added-login/lab/model-2"]);
    expect(search("origin=added").total).toBe(1);
    expect(search("origin=modified").data.map((entry) => entry.ref)).toEqual(["provider-01/model-1"]);
    expect(search("type=embedding").total).toBe(30);
  });

  it("treats min_context and min_output as lower bounds and leaves out unknown values", async () => {
    const context = search("min_context=1900000&limit=200");
    expect(context.data.every((entry) => (entry.context ?? 0) >= 1900000)).toBe(true);
    // 30 x model-18 and model-19 (1.9M and 2M), plus the overridden provider-01/model-1 (5M).
    expect(context.total).toBe(61);
    const zero = search("min_context=0&limit=1");
    // model-7 has no limit at all: unknown is not zero.
    expect(zero.total).toBe(601 - 30);
    // max_output is the safe maximum output: a limit of 0 (model-0) states nothing, and is unknown.
    const output = search("min_output=0&provider=provider-00&limit=200");
    expect(output.data.some((entry) => entry.max_output === 0)).toBe(false);
    expect(output.total).toBe(18);
    const model0 = search("provider=provider-00&q=model-0&limit=200").data.find((entry) => entry.model === "lab/model-0")!;
    expect([model0.max_output, model0.safe.max_output.agreement]).toEqual([null, "none"]);
  });

  it("sorts by the safe input window, filters by it and by disagreement (since 1.4.0)", async () => {
    const all = search("limit=200&sort=input_window&order=desc&provider=provider-00,added-login").data;
    const values = all.map((entry) => entry.safe.input_window.value);
    const known = values.filter((value): value is number => value !== null);
    expect(known).toEqual([...known].sort((a, b) => b - a));
    expect(values.slice(known.length).every((value) => value === null)).toBe(true);
    expect(values.indexOf(null)).toBe(known.length);
    const atLeast = search("min_input_window=1900000&limit=200");
    expect(atLeast.data.every((entry) => entry.safe.input_window.value !== null && entry.safe.input_window.value >= 1900000)).toBe(true);
    expect(atLeast.total).toBe(deps.index.entries.filter((entry) => (entry.safe.input_window.value ?? 0) >= 1900000).length);
    const differ = search("disagree=true&limit=200");
    const agree = search("disagree=false&limit=1");
    expect(differ.data.every((entry) => entry.safe.differing.length > 0)).toBe(true);
    expect(differ.total + agree.total).toBe(deps.index.entries.length);
    expect(differ.total).toBe(deps.index.entries.filter((entry) => entry.safe.differing.length > 0).length);
    expect(refused("disagree=maybe")).toEqual(["disagree"]);
  });

  it("tells unsupported caching from unknown caching", async () => {
    const page = (cache: string) => search(`provider=provider-00&cache=${cache}`);
    expect(page("yes").total).toBe(10);
    expect(page("no").total).toBe(5);
    expect(page("unknown").total).toBe(5);
    const explicit = search("provider=provider-00&cache_mode=explicit");
    expect(explicit.total).toBe(5);
    expect(explicit.data[0]?.cache_lifetime.lifetimes.map((item) => [item.mode, item.lifetime_s])).toEqual([["explicit", 300], ["explicit", 3600]]);
  });

  it("searches across ids and names, every word required", async () => {
    expect(search("q=provider-05%20model-18").data.map((entry) => entry.ref)).toEqual(["provider-05/lab/model-18"]);
    expect(search("q=nothing-like-this").total).toBe(0);
    expect(search("canonical_id=lab/model-3").total).toBe(30);
  });

  it("sorts numbers numerically, with unknown last in both directions", async () => {
    const descending = search("provider=provider-00&sort=context&order=desc&limit=200");
    const values = descending.data.map((entry) => entry.context);
    expect(values[0]).toBe(2000000);
    expect(values.at(-1)).toBeNull();
    const ascending = search("provider=provider-00&sort=context&order=asc&limit=200");
    expect(ascending.data[0]?.context).toBe(100000);
    expect(ascending.data.at(-1)?.context).toBeNull();
  });

  it("sorts by the safe cache lifetime, 0 a value and unknown last, and filters by its basis", async () => {
    type Basis = "documented" | "measured" | "none";
    // An entry by its short and long safe lifetime: [safe_s, basis] each.
    const entry = (ref: string, short: [number | null, Basis], long: [number | null, Basis]) => {
      const lifetime = emptyCacheLifetime();
      Object.assign(lifetime.short, { safe_s: short[0], basis: short[1] });
      Object.assign(lifetime.long, { safe_s: long[0], basis: long[1] });
      const [provider, model] = ref.split("/") as [string, string];
      return summaryOf({ ref, provider, model, cache_lifetime: lifetime });
    };
    const entries = [
      entry("b/hour", [300, "documented"], [3600, "documented"]),
      entry("a/zero", [0, "measured"], [null, "none"]),
      entry("c/unknown", [null, "none"], [null, "none"]),
      entry("a/hour", [600, "measured"], [3600, "documented"]),
      entry("a/day", [null, "none"], [86400, "measured"]),
      entry("a/none", [0, "documented"], [0, "documented"]),
    ];
    const run = (search: string): string[] => {
      const parsed = parseQuery(new URLSearchParams(search));
      if (!parsed.ok) throw new Error(`not a valid query: ${search}`);
      return runQuery(entries, parsed.query).data.map((item) => item.ref);
    };
    // 0 is a value and sorts before every lifetime; null comes last in either order; a tie goes by provider, then model.
    expect(run("sort=cache_short")).toEqual(["a/none", "a/zero", "b/hour", "a/hour", "a/day", "c/unknown"]);
    expect(run("sort=cache_short&order=desc")).toEqual(["a/hour", "b/hour", "a/none", "a/zero", "a/day", "c/unknown"]);
    expect(run("sort=cache_long")).toEqual(["a/none", "a/hour", "b/hour", "a/day", "a/zero", "c/unknown"]);
    expect(run("sort=cache_long&order=desc")).toEqual(["a/day", "a/hour", "b/hour", "a/none", "a/zero", "c/unknown"]);
    // The basis of the short or of the long profile; an entry with neither known matches neither value.
    expect(run("lifetime_basis=documented")).toEqual(["a/hour", "a/none", "b/hour"]);
    expect(run("lifetime_basis=measured")).toEqual(["a/day", "a/hour", "a/zero"]);
    expect(run("lifetime_basis=documented,measured")).toEqual(["a/day", "a/hour", "a/none", "a/zero", "b/hour"]);
    expect(refused("lifetime_basis=none")).toEqual(["lifetime_basis"]);
    expect(refused("sort=cache")).toEqual(["sort"]);
    // Through the API, on the fixture: unknown last in both orders.
    for (const order of ["asc", "desc"]) {
      const page = search(`sort=cache_long&order=${order}&limit=200`);
      const values = page.data.map((item) => item.cache_lifetime.long.safe_s);
      const known = values.filter((value) => value !== null);
      expect(values.slice(0, known.length)).toEqual(known);
      expect(known).toEqual([...known].sort((a, b) => (order === "asc" ? a - b : b - a)));
    }
    // The fixture has documented lifetimes and no measured one.
    const documented = search("lifetime_basis=documented&limit=200");
    expect(documented.total).toBeGreaterThan(0);
    expect(documented.data.every((item) => item.cache_lifetime.short.basis === "documented" || item.cache_lifetime.long.basis === "documented")).toBe(true);
    expect(search("lifetime_basis=measured").total).toBe(0);
  });

  it("rejects unknown, malformed and repeated parameters, naming each", () => {
    expect(refused("acess=api&min_context=big&cache=maybe&provider=a&provider=b")).toEqual(["acess", "cache", "min_context", "provider"]);
    // pi is a source of values, not an origin of entries.
    expect(refused("origin=pi")).toEqual(["origin"]);
    expect(refused("origin=modified,pi")).toEqual(["origin"]);
  });
});

describe("the lists made from the index", () => {
  it("counts the providers, each with its entries", () => {
    const providers = deps.index.providers;
    expect(providers).toHaveLength(31);
    expect(filterProviders(providers, { access: ["subscription"] }).map((provider) => provider.id)).toEqual(["added-login"]);
    expect(providers.find((provider) => provider.id === "provider-01")!.entry_count).toBe(20);
    expect(search("provider=provider-01").total).toBe(20);
  });

  it("groups the entries into canonical models, and lists the evaluations", () => {
    // Twenty canonical models, each served by thirty providers; lab/model-2 also by the added login.
    const models = modelsFor(deps.index);
    expect(models).toHaveLength(20);
    expect(models[0]).toMatchObject({ id: "lab/model-2", entry_count: 31, subscription_entry_count: 1, context_min: 300000, context_max: 900000 });
    expect(models.find((model) => model.id === "lab/model-7")).toMatchObject({ context_min: null, context_max: null });
    const model = models.find((item) => item.id === "lab/model-2")!;
    expect(model.entries).toHaveLength(31);
    // No provider is called "lab", so there is no reference entry; the subscription comes first.
    expect(model.reference_ref).toBeNull();
    expect(model.entries[0]?.ref).toBe("added-login/lab/model-2");

    const evaluations = listEvaluations(readCatalog(published), deps.index);
    expect(evaluations.map((item) => [item.kind, item.entry_ref])).toEqual(Array(4).fill(["limit", "added-login/lab/model-2"]));
  });

  it("have the metadata of the catalog they are made from", () => {
    expect(Object.keys(readCatalog(published))).toHaveLength(31);
    const meta = deps.meta;
    expect(meta.dataset_version).toBe(deps.index.dataset_version);
    expect(meta.counts.entries).toBe(601);
    // No schema_version: an integer that was always 1 and that no client could act on, removed before 1.0.0.
    expect(Object.keys(meta).slice(0, 2)).toEqual(["upstream_schema", "dataset_version"]);
    // No api_version either: it named the retired /api/v1/.
    expect(meta).not.toHaveProperty("api_version");
    expect(meta).not.toHaveProperty("schema_version");
    expect(meta.counts.models).toBe(20);
    expect(meta.cache_ages_s.slice(0, 4)).toEqual([150, 300, 450, 600]);
    // The age after which providers.dev evidence is shown as stale: published once, read by every page.
    expect(meta.stale_after_days).toBe(90);
    expect(meta.upstream.commit).toBe("abc123");
    expect(meta.listings.source).toBe("https://raw.githubusercontent.com/ngvoicu/groundtruth/main/listed.json");
  });
});

describe("pi's catalog in the publication (docs/design/pi-source.md, section d)", () => {
  it("puts the key pi on every entry summary and every full entry, null where pi's catalog has nothing for the entry", async () => {
    // The fixture is built without a pi snapshot: every entry has the key, and it is null.
    expect(deps.index.entries.length).toBeGreaterThan(0);
    for (const entry of deps.index.entries) expect(entry).toHaveProperty("pi", null);
    const exported = readCatalog(published);
    for (const provider of Object.values(exported)) {
      for (const model of Object.values(provider.models)) expect(model.providers_dev).toHaveProperty("pi", null);
    }
    expect(Object.keys(extensionIn(exported, deps.index.entries[0]!.ref)).at(-1)).toBe("pi");
  });

  it("gives the metadata a pi key with no snapshot and every count 0, and two licence keys", () => {
    const { meta } = deps;
    expect(meta.pi).toEqual({
      source: "https://pi.dev/api/models",
      snapshot: null,
      // The fixture's sync asked pi for its catalog and got models.dev's body: a failed pi attempt is recorded.
      sync: { last_attempt_at: expect.any(String), last_attempt_ok: false, last_error: expect.stringMatching(/^the pi feed/) },
      counts: { entries_with_block: 0, left_out_models: 0, unmatched_models: 0 },
    });
    expect(meta.license.pi).toBe("Pi (https://github.com/earendil-works/pi), MIT License, Copyright (c) 2025 Mario Zechner");
    expect(meta.license.pi_notice).toBe("The Pi block of an entry (providers_dev.pi) is imported from https://pi.dev/api/models. providers.dev is not affiliated with or endorsed by Pi.");
    expect(meta.license.data).toBe("MIT");
    // A failed pi attempt does not touch the top-level sync, which speaks of models.dev and the measurements.
    expect(meta.sync.last_error ?? "").not.toMatch(/pi/);
  });

  it("gives every entry's pi block values with nine items (1.3.0)", async () => {
    const dataDir = tempDataDir();
    await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    writeAuthored(dataDir);
    writePiSnapshot(dataDir, fixturePi());
    expect(publish({ dataDir, rootDir: ROOT }).pi).toBe("published");
    const dir = join(dataDir, "published");
    expect(contractProblems(dir)).toEqual([]);
    const catalog = readCatalog(dir);
    const listed = readIndex(dir).entries.filter((entry) => entry.pi !== null);
    expect(listed.length).toBeGreaterThan(100);
    for (const summary of listed) {
      const { values } = extensionIn(catalog, summary.ref).pi!;
      expect(values.map((item) => item.field), summary.ref).toEqual(["context_window", "max_tokens", "cost.input", "cost.output", "cost.cache_read", "cost.cache_write", "cost.tiers", "prompt_cache.short", "prompt_cache.long"]);
    }
  });
});

describe("the input window of a model", () => {
  const known = (tokens: number, bound: "limit" | "at_least", scope: "input" | "window" = "window") =>
    ({ ...summaryOf().input_window, tokens, bound, scope, basis: bound === "at_least" ? "measured" : "documented" }) as Summary["input_window"];
  const entries = (windows: [string, Summary["input_window"]][]): Summary[] => windows.map(([ref, input_window]) => summaryOf({ ref, input_window }));

  it("gives the smallest and the largest input_window among its entries, each with its entry, and counts those with none", () => {
    expect(inputWindowRange(entries([["a/m", known(1000000, "limit")], ["b/m", summaryOf().input_window], ["c/m", known(850000, "limit", "input")], ["d/m", known(921500, "at_least", "input")]]))).toEqual({
      input_window_min: { entry_ref: "c/m", tokens: 850000, bound: "limit", basis: "documented", scope: "input" },
      input_window_max: { entry_ref: "a/m", tokens: 1000000, bound: "limit", basis: "documented", scope: "window" },
      input_window_unknown_count: 1,
    });
    expect(inputWindowRange(entries([["a/m", summaryOf().input_window], ["b/m", summaryOf().input_window]]))).toEqual({ input_window_min: null, input_window_max: null, input_window_unknown_count: 2 });
    expect(inputWindowRange([])).toEqual({ input_window_min: null, input_window_max: null, input_window_unknown_count: 0 });
  });

  it("counts a lower bound as the larger at an equal number, and takes the first in the model's order where records rank the same", () => {
    const tie = inputWindowRange(entries([["a/m", known(1000000, "limit")], ["b/m", known(1000000, "at_least", "input")], ["c/m", known(1000000, "limit")]]));
    expect([tie.input_window_min?.entry_ref, tie.input_window_min?.bound, tie.input_window_max?.entry_ref, tie.input_window_max?.bound]).toEqual(["a/m", "limit", "b/m", "at_least"]);
    const low = inputWindowRange(entries([["a/m", known(922000, "limit", "input")], ["b/m", known(921500, "at_least", "input")], ["c/m", known(1050000, "limit", "input")]]));
    expect([low.input_window_min?.entry_ref, low.input_window_min?.bound, low.input_window_max?.entry_ref]).toEqual(["b/m", "at_least", "c/m"]);
  });

  it("gives the input window of the reference entry, the lab's own, and null where there is none or it is not known", () => {
    const model = (windows: [string, Summary["input_window"]][]) => canonicalModels(windows.map(([provider, input_window]) => summaryOf({ ref: `${provider}/m`, provider, model: "m", canonical_id: "lab/m", input_window })))[0]!;
    expect(model([["p", known(850000, "limit", "input")], ["lab", known(1000000, "limit")]])).toMatchObject({ reference_ref: "lab/m", input_window_reference: { entry_ref: "lab/m", tokens: 1000000, bound: "limit", basis: "documented", scope: "window" } });
    expect(model([["p", known(850000, "limit", "input")], ["lab", summaryOf().input_window]])).toMatchObject({ reference_ref: "lab/m", input_window_reference: null });
    expect(model([["p", known(850000, "limit", "input")], ["q", known(1000000, "limit")]])).toMatchObject({ reference_ref: null, input_window_reference: null });
  });

  it("is on every model, always with the four keys, as the entries under it say", () => {
    for (const model of modelsFor(deps.index)) {
      for (const key of ["input_window_min", "input_window_max", "input_window_unknown_count", "input_window_reference"]) expect(model, `${model.id} ${key}`).toHaveProperty(key);
      expect(model, model.id).toMatchObject(inputWindowRange(model.entries));
    }
    expect(modelsFor(deps.index).find((model) => model.id === "lab/model-2")!.input_window_min).not.toBeNull();
  });
});

describe("the contract", () => {
  /** Everything of the publication is checked against the schemas of src/core/contract.ts, and against the rules of the design. */
  const holds = (dir: string): void => {
    const index = readIndex(dir);
    expect(contractProblems(dir)).toEqual([]);
    const exported = readCatalog(dir);

    // One structure. Everything providers.dev publishes of its own has the same keys on every object of its kind:
    // what is not known is null, what is empty is an empty list, and nothing is left out.
    const shapes = (items: readonly object[]): string[] => [...new Set(items.map((item) => Object.keys(item).sort().join(",")))];
    const same = (items: readonly object[], what: string): void => expect(shapes(items).length, `${what}: ${shapes(items).slice(0, 2).join(" | ")}`).toBeLessThanOrEqual(1);
    same(index.entries, "entry summaries");
    same(index.entries.map((entry) => entry.input_window), "input_window of a summary");
    // context, input and the three measured_* keys of every summary are what they were (limit as published, max_output
    // the safe maximum output since 1.4.0):
    // and the widest accepted, the narrowest refused and the number of limit evaluations, whether they count or not.
    const asBefore: string[] = [];
    for (const entry of index.entries) {
      const full = exported[entry.provider]!.models[entry.model]!;
      const limit = (typeof full.limit === "object" && full.limit !== null ? full.limit : {}) as Record<string, unknown>;
      const number = (value: unknown) => (typeof value === "number" ? value : null);
      const measured = (full.providers_dev as unknown as ModelExtension).limits.measured;
      const accepted = measured.flatMap((item) => (item.input_accepted === null ? [] : [item.input_accepted]));
      const refused = measured.flatMap((item) => (item.input_refused === null ? [] : [item.input_refused]));
      const safe = (full.providers_dev as unknown as ModelExtension).safe;
      // max_output is the safe maximum output since 1.4.0; a published limit.output above 0 that no measurement wrote is
      // models.dev's or providers.dev's statement, and the safe value where nothing was measured and no page of the
      // provider's documentation says otherwise.
      const output = number(limit.output);
      if (output !== null && output > 0 && !(full.providers_dev as unknown as ModelExtension).limits.from_measurement.includes("output") && safe.max_output.source !== "provider-docs" && safe.max_output.sources.every((item) => item.source !== "measured") && safe.max_output.value !== output) asBefore.push(`${entry.ref} max_output`);
      if (!isDeepStrictEqual(entry.safe, safe)) asBefore.push(`${entry.ref} safe`);
      const expected = {
        context: number(limit.context), input: number(limit.input), max_output: safe.max_output.value,
        measured_input_accepted: accepted.length > 0 ? Math.max(...accepted) : null, measured_input_refused: refused.length > 0 ? Math.min(...refused) : null, measured_limit_count: measured.length,
      };
      const actual = { context: entry.context, input: entry.input, max_output: entry.max_output, measured_input_accepted: entry.measured_input_accepted, measured_input_refused: entry.measured_input_refused, measured_limit_count: entry.measured_limit_count };
      if (!isDeepStrictEqual(actual, expected)) asBefore.push(entry.ref);
      if (!isDeepStrictEqual(entry.input_window, (full.providers_dev as unknown as ModelExtension).limits.input_window)) asBefore.push(`${entry.ref} input_window`);
    }
    expect(asBefore).toEqual([]);
    // The summaries also list their keys in one order.
    expect(new Set(index.entries.map((entry) => Object.keys(entry).join(","))).size).toBe(1);
    same(index.providers, "provider summaries");
    same(index.providers.map((provider) => provider.providers_dev), "providers_dev of a provider");
    const extensions = Object.values(exported).flatMap((provider) => Object.values(provider.models).map((entry) => entry.providers_dev as unknown as ModelExtension));
    same(extensions, "providers_dev of an entry");
    same(extensions.map((extension) => extension.limits), "limits");
    same(extensions.map((extension) => extension.cache), "cache");
    same(extensions.map((extension) => extension.cache.retention), "cache.retention");
    same(extensions.map((extension) => extension.cache.lifetime), "cache.lifetime");
    same(extensions.flatMap((extension) => [extension.cache.lifetime.short, extension.cache.lifetime.long]), "cache.lifetime.short and long");
    same(extensions.flatMap((extension) => extension.cache.lifetime.lifetimes), "cache.lifetime.lifetimes");
    same(extensions.map((extension) => extension.pricing), "pricing");
    same(extensions.flatMap((extension) => extension.pricing.rules ?? []), "pricing rules");
    same(extensions.flatMap((extension) => extension.request_controls.items), "request controls");
    same(extensions.flatMap((extension) => extension.cache.evaluations), "cache evaluations");
    same(extensions.flatMap((extension) => extension.cache.evaluations.flatMap((evaluation) => evaluation.results)), "cache results");
    same(extensions.flatMap((extension) => extension.limits.measured), "limit evaluations");
    same(extensions.map((extension) => extension.limits.input_window), "limits.input_window");
    same(extensions.flatMap((extension) => extension.limits.input_window.measurements), "limits.input_window.measurements");
    same(extensions.map((extension) => extension.safe), "safe");
    same(extensions.flatMap((extension) => [extension.safe.input_window, extension.safe.max_output, extension.safe.cache_short, extension.safe.cache_long]), "a safe value");
    same(extensions.flatMap((extension) => [extension.safe.input_window, extension.safe.max_output, extension.safe.cache_short, extension.safe.cache_long].flatMap((value) => value.sources)), "a source's value");
    same(extensions.flatMap((extension) => extension.safe.price.sources), "a source's price");
    expect(safeBreaks(exported)).toEqual([]);
    expect(Object.keys(extensions[0]!.limits)).toEqual(["measured", "from_measurement", "input_window"]);
    // Every limit evaluation has every key of the contract, input_read among them, on the entry and in the list.
    const limitKeys = Object.keys(MeasuredLimitSchema.shape);
    expect(limitKeys).toContain("input_read");
    const measuredLimits = extensions.flatMap((extension) => extension.limits.measured);
    expect(measuredLimits.length).toBeGreaterThan(0);
    for (const item of measuredLimits) expect(Object.keys(item)).toEqual(limitKeys);
    const evaluations = listEvaluations(exported, index);
    const limitList = evaluations.filter((item) => item.kind === "limit");
    expect(limitList).toHaveLength(measuredLimits.length);
    for (const item of limitList) expect(Object.keys(item)).toEqual(["kind", "entry_ref", "entry_name", "access", ...limitKeys]);
    same(extensions.flatMap((extension) => extension.provenance), "corrections");
    same(extensions.flatMap((extension) => [...extension.evidence, ...extension.provenance.flatMap((change) => change.evidence)]), "evidence");
    for (const kind of ["cache", "limit"]) same(evaluations.filter((item) => item.kind === kind), `the list of ${kind} evaluations`);
    same(modelsFor(index).map(withoutEntries), "canonical models");
    // The listings: every listing, model, reasoning record and sources record has the same keys.
    const listings = readListings(dir);
    expect(listings.length).toBeGreaterThan(0);
    same(listings, "listings");
    const listed = listings.flatMap((listing) => listing.models ?? []);
    same(listed, "listed models");
    same(listed.flatMap((model) => (model.reasoning ? [model.reasoning] : [])), "reasoning of a listed model");
    same(listed.map((model) => model.sources), "sources of a listed model");
    same(listed.map((model) => model.sources.reasoning), "sources.reasoning of a listed model");
    same(listings.flatMap((listing) => listing.evidence), "evidence of a listing");

    // The cache lifetime record of every entry keeps the rules of section 2.6 of docs/design/safe-cache-lifetime.md, and its
    // safe value is the documented lifetime exactly where no counted evaluation contradicts it, redone from evaluations[].
    const broken = Object.entries(exported).flatMap(([id, provider]) =>
      Object.entries(provider.models).flatMap(([modelId, entry]) => {
        const cache = (entry.providers_dev as unknown as ModelExtension).cache;
        const extension = entry.providers_dev as unknown as ModelExtension;
        return lifetimeRuleBreaks(cache.lifetime, cache.evaluations, cache.documented, extension.access).map((rule) => `${id}/${modelId}: ${rule}`);
      }),
    );
    expect(broken).toEqual([]);

    // The input window record of every entry keeps the rules of section 2.6 of docs/design/usable-input-window.md, redone
    // from the published entry alone: its limit, limits.from_measurement, limits.measured and safe.input_window (which
    // the record copies, which holds the documented statement, and from which alone a withholding is read).
    const windowBreaks = Object.entries(exported).flatMap(([id, provider]) =>
      Object.entries(provider.models).flatMap(([modelId, entry]) => {
        const extension = entry.providers_dev as unknown as ModelExtension;
        const limits = extension.limits;
        return inputWindowRuleBreaks(limits.input_window, (entry as { limit?: unknown }).limit, limits.from_measurement, limits.measured, extension.access, extension.safe.input_window).map((rule) => `${id}/${modelId}: ${rule}`);
      }),
    );
    expect(windowBreaks).toEqual([]);

    // Nothing of the deleted fields is lost: every documented lifetime text and every counted result is in exactly one
    // place of the record. Each text of capabilities.cache.<mode>.ttl (as published) that is a duration is the
    // documented_as of one documented item of that mode, as many times as it is listed; each counted evaluation is
    // named by exactly one measured item, and each result of it is added into that item's results and no other.
    const lost: string[] = [];
    const key = (result: { kind: string; age_s: number }): string => `${result.kind}:${result.age_s}`;
    for (const [id, provider] of Object.entries(exported)) {
      for (const [modelId, entry] of Object.entries(provider.models)) {
        const ref = `${id}/${modelId}`;
        const cache = (entry.providers_dev as unknown as ModelExtension).cache;
        const capabilities = (entry as { capabilities?: { cache?: unknown } }).capabilities;
        const imported = capabilities && typeof capabilities.cache === "object" && capabilities.cache !== null ? (capabilities.cache as Record<string, unknown>) : {};
        for (const mode of ["implicit", "explicit"] as const) {
          const detail = imported[mode] as { ttl?: unknown } | undefined;
          const texts = (typeof detail === "object" && detail !== null && Array.isArray(detail.ttl) ? detail.ttl : []).filter((text): text is string => typeof text === "string" && lifetimeSeconds(text) !== undefined);
          const items = cache.lifetime.lifetimes.filter((item) => item.basis === "documented" && item.mode === mode).map((item) => item.documented_as);
          if (JSON.stringify([...texts].sort()) !== JSON.stringify([...items].sort())) lost.push(`${ref} ${mode}: ttl ${JSON.stringify(texts)}, items ${JSON.stringify(items)}`);
        }
        const measured = cache.lifetime.lifetimes.filter((item) => item.basis === "measured");
        const sums = new Map<string, { hits: number; checks: number }>();
        const add = (result: { kind: string; age_s: number; hits: number; checks: number }, sign: number): void => {
          const sum = sums.get(key(result)) ?? { hits: 0, checks: 0 };
          sums.set(key(result), { hits: sum.hits + sign * result.hits, checks: sum.checks + sign * result.checks });
        };
        for (const evaluation of cache.evaluations) {
          // In exactly one item where it counts and stands (groundtruth's counting rules); held back, or of no lifetime, in none.
          const counted = evaluation.counts && evaluation.stands;
          const holders = measured.filter((item) => item.evaluation_ids.includes(evaluation.id));
          if (holders.length !== (counted ? 1 : 0)) lost.push(`${ref} ${evaluation.id}: in ${holders.length} items`);
          if (counted) for (const result of evaluation.results) add(result, 1);
        }
        for (const item of measured) {
          const own = new Map<string, { hits: number; checks: number }>();
          for (const evaluation of cache.evaluations.filter((run) => item.evaluation_ids.includes(run.id))) {
            for (const result of evaluation.results) {
              const sum = own.get(key(result)) ?? { hits: 0, checks: 0 };
              own.set(key(result), { hits: sum.hits + result.hits, checks: sum.checks + result.checks });
            }
          }
          const published = new Map((item.results ?? []).map((result) => [key(result), { hits: result.hits, checks: result.checks }]));
          if (!isDeepStrictEqual(own, published)) lost.push(`${ref} item ${item.client} ${item.value}: results are not those of its evaluations`);
          for (const result of item.results ?? []) add(result, -1);
        }
        if ([...sums.values()].some((sum) => sum.hits !== 0 || sum.checks !== 0)) lost.push(`${ref}: the items' results do not add up to the counted evaluations' results`);
      }
    }
    expect(lost).toEqual([]);

    // An uncorrected entry preserves the imported fields after normalizing limits and resolving plan prices.
    const upstream = loadUpstream(join(dir, ".."))!.catalog;
    const changed: string[] = [];
    let compared = 0;
    for (const [id, provider] of Object.entries(exported)) {
      for (const [modelId, entry] of Object.entries(provider.models)) {
        const extension = entry.providers_dev as unknown as ModelExtension;
        if (extension.origin !== "upstream" || extension.provenance.length > 0) continue;
        const { providers_dev: _ours, ...imported } = entry;
        const source = upstream[id]?.models[modelId];
        const expected: Record<string, unknown> | undefined = source ? { ...source } : undefined;
        if (expected && source?.limit) {
          expected.limit = Object.fromEntries(Object.entries(source.limit).filter(([field, value]) =>
            !["context", "input", "output"].includes(field) || (typeof value === "number" && value > 0),
          ));
        }
        if (expected && extension.access === "subscription") {
          const { billing, reference_ref } = extension.pricing;
          const ref = reference_ref ? splitRef(reference_ref) : null;
          if (billing === "reference" && ref) {
            expected.cost = exported[ref.provider]?.models[ref.model]?.cost;
          } else if (billing === "not_applicable" && isObject(expected.cost) && !listsPrice(expected.cost)) {
            delete expected.cost;
          }
        }
        compared += 1;
        if (!isDeepStrictEqual(imported, expected)) changed.push(`${id}/${modelId}`);
      }
    }
    expect(compared).toBeGreaterThan(0);
    expect(changed).toEqual([]);
  };

  it("holds for the fixture", () => {
    holds(published);
  });

  const real = join(ROOT, "data", "published");
  it.skipIf(!existsSync(join(real, BUILD_FILES.catalog)))("holds for the real published snapshot", () => {
    holds(real);
  }, 120_000);

  it("gives the fixture's added login the window measured directly; the proxy's lower values are evidence and count for nothing", () => {
    const window = deps.index.entries.find((entry) => entry.ref === "added-login/lab/model-2")!;
    const extension = extensionIn(readCatalog(published), "added-login/lab/model-2");
    const record = extension.limits.input_window;
    expect(window.measured_limit_count).toBe(4);
    // On a login the vendor's own client counts first; it measured nothing that counts, so direct does: the named window.
    expect(record).toMatchObject({ tokens: 900000, basis: "measured", bound: "limit", scope: "window", documented_tokens: 900000, documented_field: "limit.context", documented_source: "providers.dev", documented_date: "2026-11-01", documented_status: "not_contradicted", measured_kind: "window", measured_date: "2026-11-10", clients: 1, evaluations: 1 });
    expect(record.measurements.map((item) => [item.client, item.kind, item.tokens, item.client_kind, item.chosen])).toEqual([["agent", "accepted", 600000, "proxy", false], ["proxy", "bracket", 850000, "proxy", false], ["direct", "window", 900000, "direct", true]]);
    // providers.dev's figure from the entry's file beside it agrees.
    expect(extension.safe.input_window).toMatchObject({ value: 900000, source: "measured", agreement: "agree", sources: [{ source: "measured", client: "direct", client_kind: "direct" }, { source: "providers.dev", value: 900000, scope: "window", date: "2026-11-01" }] });
    expect(deps.meta.issues.filter((issue) => issue.code === "limit-not-counted").map((issue) => issue.target)).toEqual(["added-login/lab/model-2#limits"]);
  });

  // The counts of section 7 of docs/design/usable-input-window.md were taken on the dataset built from the models.dev
  // import c18a3cf and the measurements file 4ce313b6. Checked where the real snapshot is built from those two.
  const realMeta = existsSync(join(real, BUILD_FILES.meta)) ? readBuildMeta(real) : null;
  const designInputs = realMeta?.upstream.commit?.startsWith("c18a3cf") === true && realMeta.measurements?.sha256.startsWith("4ce313b6") === true;
  it.skipIf(!designInputs)("gives the counts of the design on the real published snapshot built from its inputs", () => {
    const index = readIndex(real);
    const exported = readCatalog(real);
    const window = (entry: Summary) => (exported[entry.provider]!.models[entry.model]!.providers_dev as unknown as ModelExtension).limits.input_window;
    const count = (keep: (entry: Summary) => boolean) => index.entries.filter(keep).length;
    expect([count((entry) => window(entry).basis === "documented"), count((entry) => window(entry).basis === "measured"), count((entry) => window(entry).basis === "none")]).toEqual([5744, 7, 354]);
    expect([count((entry) => window(entry).documented_field === "limit.input" && window(entry).basis === "documented"), count((entry) => window(entry).documented_field === "limit.context" && window(entry).basis === "documented")]).toEqual([813, 4931]);
    expect(count((entry) => window(entry).basis === "documented" && window(entry).evaluations > 0)).toBe(10);
    expect(count((entry) => window(entry).documented_status === "contradicted")).toBe(0);
    expect([count((entry) => window(entry).basis === "measured" && window(entry).bound === "limit"), count((entry) => window(entry).basis === "measured" && window(entry).bound === "at_least")]).toEqual([4, 3]);
    expect([count((entry) => window(entry).basis === "none" && entry.context === 0), count((entry) => window(entry).basis === "none" && entry.origin === "added")]).toEqual([335, 19]);
  });
});

describe("entry pages", () => {
  const shell = `<html><head><title>${MARK.title}</title><meta name="description" content="${MARK.description}">${MARK.head}</head><body><div id="entry">${MARK.html}</div></body></html>`;
  let data: PageData;
  beforeAll(() => { data = pageDataFrom(deps.publishedDir!); });
  const page = (path: string, pageShell = shell, index = deps.index): Promise<Response> =>
    builtPage(path, {
      data: { ...data, ...indexViews(index) },
      site: "https://providers.dev",
      now: () => new Date("2026-11-13T12:00:00Z"),
      shell: async () => new Response(pageShell),
      withheld: deps.withheld,
    });

  it("marks For comparison the limit evaluations whose item the catalog publishes with chosen false, and no other", async () => {
    // added-login/lab/model-2, a login: the direct window counts; the proxy's bracket and the agent's read size do not;
    // the vendor's client gave no window, so it has no item to say anything of.
    const html = await (await page("/entries/added-login/lab/model-2")).text();
    const rows = [...html.slice(html.indexOf("<h3>Limit evaluations")).matchAll(/<tr( class="not-counted")?><td data-label="Date">[\s\S]*?<div class="hint">([^<]*)(<span class="chip not-counted")?/g)].map((match) => [match[2]!.trim(), Boolean(match[1]) && Boolean(match[3])]);
    expect(rows.sort()).toEqual([["Client agent", true], ["Client cli", false], ["Client direct", false], ["Client proxy", true]]);
    const record = extensionIn(readCatalog(published), "added-login/lab/model-2").limits.input_window.measurements;
    expect(record.filter((item) => !item.chosen).map((item) => item.client).sort()).toEqual(["agent", "proxy"]);
  });

  it("gives every entry its own page, title, description and canonical address", async () => {
    const response = await page("/entries/provider-02/lab/model-4");
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/html");
    const html = await response.text();
    // The id is the name after its lab's id, so the title leaves it out; the description keeps it in the entry's ref.
    expect(html).toContain("<title>Model 4 at Provider 2 · providers.dev</title>");
    expect(html).toContain("Model 4 at Provider 2 (provider-02/lab/model-4)");
    expect(html).toContain('<link rel="canonical" href="https://providers.dev/entries/provider-02/lab/model-4">');
    expect(html).toContain("context window 500,000 tokens");
    expect(html).toContain("<h1>Model 4</h1>");
    expect(html).not.toContain("%%PAGE");
    // The page is the API's entry, drawn: the address of the same provider readings in the API is on it.
    expect(html).toContain("/api/v3/readings/provider-02");
  });

  it("makes the not-found page for an entry that does not exist", async () => {
    expect((await page("/entries/provider-02/nope")).status).toBe(404);
    expect((await page("/entries/provider-02")).status).toBe(404);
  });

  it("is made again from the shell and the data of the build: a new shell or new data changes the page", async () => {
    const path = "/entries/provider-02/lab/model-4";
    const first = await (await page(path)).text();
    const changedShell = shell.replace("</head>", '<link rel="stylesheet" href="/new-build.css"></head>');
    const rebuilt = await (await page(path, changedShell)).text();
    expect(rebuilt).not.toBe(first);
    expect(rebuilt).toContain("/new-build.css");
    const index = structuredClone(deps.index);
    index.entries.find((entry) => entry.ref === "provider-02/lab/model-4")!.name = "New presentation";
    expect(await (await page(path, shell, index)).text()).toContain("New presentation");
  });
});

describe("one dataset in the catalog and in the index", () => {
  const check = (dir: string): void => {
    const index = readIndex(dir);
    const exported = readCatalog(dir);
    const v3 = join(dir, "v3", "index.json");
    const managed = existsSync(v3) ? new Map(readRequired<{ entries: SummaryJSON[] }>(v3).entries.map((row) => [`${row.provider}/${row.model}`, row.cache_management])) : null;
    // Every summary is exactly what the catalog says about that entry.
    const refs = new Set<string>();
    for (const entry of index.entries) {
      refs.add(entry.ref);
      const model = exported[entry.provider]!.models[entry.model]!;
      // summarize() writes pi null and that no cache is managed; the build writes the block in short from the entry's
      // checked block, and the answers of the v3 rules (tests/v3-cache-management.test.ts), as /api/v3/entries has them.
      expect({ ...summarize(entry.provider, model, entry.shard, index.generated_at), pi: piShort(ext(model).pi), cache_management: managed?.get(entry.ref) ?? NO_CACHE_MANAGEMENT }).toEqual(entry);
    }
    const total = Object.values(exported).reduce((sum, provider) => sum + Object.keys(provider.models).length, 0);
    expect(refs.size).toBe(total);
  };

  it("holds for the fixture", () => {
    check(published);
    expect(readCatalog(published)["provider-01"]!.models["model-1"]!.limit).toMatchObject({ context: 5000000 });
  });

  const real = join(ROOT, "data", "published");
  it.skipIf(!existsSync(join(real, BUILD_FILES.catalog)))("holds for the real published snapshot", () => {
    check(real);
  });
});
