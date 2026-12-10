// The readings (/api/v1/readings/{provider}, since 1.25.0; src/core/readings.ts): what the build chooses, the answer,
// and the acceptance of docs/design/api-answers-first.md, section 2: read by the guide's lines
// (scripts/lib/readings-compare.ts), the readings of the build's whole dataset give exactly the values the reference
// reader gives over the summaries, the listings and Pi's providers they were made from. The same comparison runs over
// the live dataset with `npm run compare:readings`.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compareReadings } from "../scripts/lib/readings-compare.ts";
import { handleApi, handleData } from "../src/core/api.ts";
import { ProviderReadingsSchema } from "../src/core/contract.ts";
import type { Index, Summary } from "../src/core/entries.ts";
import type { Listing, ListingModel } from "../src/core/listings.ts";
import type { PiProvider } from "../src/core/pi-providers.ts";
import { derivePricing } from "../src/core/policies.ts";
import type { Condition, PricingInput, PricingRuleInput, RequestControl } from "../src/core/policy-contract.ts";
import { priceAtPublication } from "../src/core/price-at.ts";
import { MAX_PERIODS, readingsOf, type ProviderReadings, type Reading } from "../src/core/readings.ts";
import { depsFrom, ROOT, summaryOf } from "./helpers.ts";

const PUBLISHED = join(ROOT, "data", "published");
const DATA = join(PUBLISHED, "site", "data");
const json = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;

/** The build's dataset as the reference reader reads it, and the readings the build wrote of it. */
function built() {
  const index = json<Index>(join(DATA, "index.json"));
  const meta = json<{ dataset_version: string; generated_at: string }>(join(DATA, "meta.json"));
  const listings = json<Listing[]>(join(DATA, "listings.json")).map((one) => json<Listing>(join(DATA, "listings", `${one.provider}.json`)));
  const piProviders = json<PiProvider[]>(join(DATA, "pi-providers.json"));
  const readingProviders = new Set([...index.providers.map((one) => one.id), ...listings.map((one) => one.provider)]);
  const readings = [...readingProviders].map((id) => json<ProviderReadings>(join(DATA, "readings", `${id}.json`)));
  // Pi's own catalog, for the Pi models no entry is for: the snapshot the build read.
  const piDir = join(ROOT, "data", "pi", "providers");
  const piModels = existsSync(piDir) ? Object.fromEntries(readdirSync(piDir).map((file) => { const one = json<{ id: string; models: Record<string, unknown> }>(join(piDir, file)); return [one.id, one.models]; })) : {};
  return { index, meta, listings, piProviders, readings, piModels, dataset: { meta, summaries: index.entries, listings, pi_providers: piProviders } };
}

describe("the readings of the build's dataset", () => {
  const data = built();

  it("are one file per catalog or listing provider, each of the contract's shape and as the build makes it", () => {
    expect(readdirSync(join(DATA, "readings")).sort()).toEqual(data.readings.map((one) => `${one.provider}.json`).sort());
    for (const one of data.readings) expect(ProviderReadingsSchema.safeParse(one).success, one.provider).toBe(true);
    expect(data.readings).toEqual(JSON.parse(JSON.stringify(readingsOf(data.index, data.listings, data.piProviders))));
    const all = data.readings.flatMap((one) => one.readings);
    expect(all.filter((one) => one.entry)).toHaveLength(data.index.entries.length);
    const listed = data.listings.reduce((sum, listing) => sum + (listing.models ?? []).filter((row) => !data.index.entries.some((entry) => entry.provider === listing.provider && (entry.model === row.id || entry.model === row.entry?.model))).length, 0);
    expect(all.filter((one) => !one.entry)).toHaveLength(listed);
  });

  it("read by the guide's lines, give the values of the reference reader over the whole dataset, with no difference", () => {
    const result = compareReadings(data.dataset, data.readings, data.piModels);
    expect(result.first).toEqual([]);
    expect(result.differences).toBe(0);
    // Every entry is read, and each kind of route has cases.
    expect(result.by_kind.entry!.routes).toBeGreaterThanOrEqual(data.index.entries.length);
    for (const kind of ["entry", "listed", "pi", "check"]) expect(result.by_kind[kind]!.cases, kind).toBeGreaterThan(0);
  });

  it("a copy made before 1.28.0, with no effort in its summaries or readings, reads as nothing stated, and compares with no difference", () => {
    const kept = new Set(["anthropic", "claude-subscription", "openai", "openai-codex", "google", "kimi-code-plan-global"]);
    const summaries = data.index.entries.filter((one) => kept.has(one.provider)).map((one) => {
      const { effort: _effort, ...old } = one;
      return old as unknown as Summary;
    });
    const listings = data.listings.filter((one) => kept.has(one.provider));
    const readings = data.readings.filter((one) => kept.has(one.provider)).map((one) => ({ ...one, readings: one.readings.map((reading) => {
      const { effort_updates: _u, default_effort: _d, effort_by_api: _a, ...old } = reading;
      return old as unknown as Reading;
    }) }));
    // The build's function over the old summaries: every effort value unknown, the per-API list empty.
    const made = readingsOf({ generated_at: data.meta.generated_at, providers: [...kept].map((id) => ({ id })), entries: summaries }, listings, data.piProviders).flatMap((one) => one.readings);
    expect(made.length).toBeGreaterThan(0);
    for (const one of made) expect([one.effort_updates, one.default_effort, one.effort_by_api], one.ref).toEqual([null, null, []]);
    // Both readers over the old answers, read as served (no effort keys) and as made here.
    for (const held of [readings, readingsOf({ generated_at: data.meta.generated_at, providers: [...kept].map((id) => ({ id })), entries: summaries }, listings, data.piProviders)]) {
      const result = compareReadings({ ...data.dataset, summaries, listings }, held, {});
      expect(result.first).toEqual([]);
      expect(result.differences).toBe(0);
      expect(result.cases).toBeGreaterThan(0);
    }
  });

  it("a reading changed by one value is a difference", () => {
    const changed = structuredClone(data.readings);
    const priced = changed.flatMap((one) => one.readings).find((one) => one.prices[0]?.rows[0]?.input != null)!;
    priced.prices[0]!.rows[0]!.input! += 1;
    const result = compareReadings(data.dataset, changed, data.piModels);
    expect(result.differences).toBeGreaterThan(0);
    expect(result.first[0]!.route.startsWith(priced.ref)).toBe(true);
  });
});

// ---- what the build chooses

const unit = { name: "token", quantity: 1000000 };
const date = (op: "gte" | "lt", value: string): Condition => ({ kind: "predicate", field: "request.date", op, value });
const rule = (id: string, meter: string, amount: number, when: Condition | null): PricingRuleInput => ({ id, when, meter, operation: "set", amount, currency: "USD", unit, applies_to: "all_usage", source_path: null });
const pricing = (rules: PricingRuleInput[]) => derivePricing({ coverage: "partial", billing: "per_use", reference_ref: null, rule_order: "listed", unparsed: [], rules, evidence: [] } satisfies PricingInput);
const GENERATED = "2026-12-02T01:00:00.000Z";
const retention = (more: Partial<RequestControl>): RequestControl => ({
  id: "cache.retention", support: "supported", when: null, bindings: [{ location: "body", path: "/cache_control/ttl", scope: "content_block" }],
  options: [
    { value: "5m", attributes: { retention_s: 300, profile: "short" }, settings: null, when: null },
    { value: "1h", attributes: { retention_s: 3600, profile: "long" }, settings: null, when: null },
  ],
  default: { value: "5m" }, conditions: [], client_defaults: [], evidence: [], ...more,
});
function entry(more: Partial<Summary> = {}): Summary {
  const base = summaryOf({ ref: "p/m", provider: "p", model: "m", ...more });
  return { ...base, price_at_publication: priceAtPublication(base.pricing, Date.parse(GENERATED)) };
}
const row = (id: string, more: Partial<ListingModel> = {}): ListingModel => ({ id, name: id, owner: null, entry: null, canonical: null, released: null, context_window: 100000, max_input: null, max_output: 8000, input_modalities: ["text"], output_modalities: ["text"], reasoning: null, web_search: null, aliases: [], variants: [], plans: [], hidden: null, removed_on: null, listed_by: ["listed"], changed: { "models.dev": null, "pi.dev": null }, sources: {} as ListingModel["sources"], ...more });
const readingOf = (summary: Summary, listings: Listing[] = [], pi: PiProvider[] = []): Reading[] => readingsOf({ generated_at: GENERATED, providers: [{ id: summary.provider }], entries: [summary] }, listings, pi)[0]!.readings;

describe("a reading's price", () => {
  it("has a period for every dated change of the rules, not only the next, each a whole price", () => {
    const summary = entry({ pricing: pricing([rule("in", "text.input", 2, null), rule("out", "text.output", 10, null), rule("jan", "text.input", 3, date("gte", "2027-01-01")), rule("feb", "text.input", 4, date("gte", "2027-02-01"))]) });
    const [reading] = readingOf(summary);
    expect(reading!.prices.map((one) => [one.from, one.until, one.rows[0]!.input, one.rows[0]!.output])).toEqual([
      [null, "2027-01-01T00:00:00.000Z", 2, 10],
      ["2027-01-01T00:00:00.000Z", "2027-02-01T00:00:00.000Z", 3, 10],
      ["2027-02-01T00:00:00.000Z", null, 4, 10],
    ]);
    // The summary publishes the next change only: the second is the reading's alone.
    expect(summary.price_at_publication.next_change!.at).toBe("2027-01-01T00:00:00.000Z");
  });

  it("before an introductory price's list_from, is that price on the row of no service tier below the first size, and null elsewhere", () => {
    const rules = [rule("in", "text.input", 2, null), rule("out", "text.output", 10, null), rule("big", "text.input", 4, { kind: "predicate", field: "request.context_tokens", op: "gt", value: 200000 })];
    const summary = entry({ pricing: { ...pricing(rules), introductory: { list_from: "2027-01-01", until: "2026-12-31", price_in: 1, price_out: 5 } } });
    const [reading] = readingOf(summary);
    const [intro, list] = reading!.prices;
    expect(intro).toMatchObject({ from: null, until: "2027-01-01T00:00:00.000Z", introductory: true });
    expect(intro!.rows.map((one) => [one.input_tokens_up_to, one.input, one.output, one.cache_read])).toEqual([[200000, 1, 5, null], [null, null, null, null]]);
    expect(list).toMatchObject({ from: "2027-01-01T00:00:00.000Z", until: null, introductory: false });
    expect(list!.rows.map((one) => [one.input_tokens_up_to, one.input])).toEqual([[200000, 2], [null, 4]]);
  });

  it("is [] where billing is not_applicable, and where no part of any row is known", () => {
    expect(readingOf(entry({ pricing: { ...pricing([rule("in", "text.input", 2, null)]), billing: "not_applicable" } }))[0]!.prices).toEqual([]);
    expect(readingOf(entry())[0]!.prices).toEqual([]);
  });

  it("gives each lifetime its own write price: keyed by its seconds, the default's for a request that carries none", () => {
    const writes = [rule("w5", "text.cache_write", 2.5, { kind: "predicate", field: "cache.retention_s", op: "eq", value: 300 }), rule("w60", "text.cache_write", 4, { kind: "predicate", field: "cache.retention_s", op: "eq", value: 3600 })];
    const summary = entry({ pricing: pricing([rule("in", "text.input", 2, null), ...writes]), request_controls: { coverage: "partial", items: [retention({})] } });
    expect(readingOf(summary)[0]!.prices[0]!.rows[0]!.cache_write).toEqual([{ lifetime: null, price: 2.5 }, { lifetime: "5m", price: 2.5 }, { lifetime: "1h", price: 4 }]);
  });
});

describe("a reading's lifetimes", () => {
  it("are the default's item first, then one per value, with seconds, profile, the safe lifetime and how to ask", () => {
    const summary = entry({ request_controls: { coverage: "partial", items: [retention({})] } });
    summary.safe.cache_short.value = 300;
    summary.safe.cache_long.value = 3000;
    expect(readingOf(summary)[0]!.lifetimes).toEqual([
      { value: null, retention_s: 300, profile: "short", rely_on_s: 300, through: [], ask: [] },
      { value: "5m", retention_s: 300, profile: "short", rely_on_s: 300, through: [], ask: [{ endpoints: null, settings: [{ location: "body", path: "/cache_control/ttl", scope: "content_block", value: "5m" }] }] },
      { value: "1h", retention_s: 3600, profile: "long", rely_on_s: 3000, through: [], ask: [{ endpoints: null, settings: [{ location: "body", path: "/cache_control/ttl", scope: "content_block", value: "1h" }] }] },
    ]);
  });

  it("ask nothing where the control states its support in words, and name the endpoints an option holds for", () => {
    const words = entry({ request_controls: { coverage: "partial", items: [retention({ conditions: ["Only on some plans."] })] } });
    expect(readingOf(words)[0]!.lifetimes.map((one) => one.ask)).toEqual([[], [], []]);
    const when: Condition = { kind: "predicate", field: "request.endpoint", op: "eq", value: "/v1/messages" };
    const scoped = entry({ request_controls: { coverage: "partial", items: [retention({ options: [{ value: "1h", attributes: { retention_s: 3600, profile: "long" }, settings: null, when }], default: null })] } });
    const lifetimes = readingOf(scoped)[0]!.lifetimes;
    expect(lifetimes[0]).toEqual({ value: null, retention_s: null, profile: "short", rely_on_s: null, through: [], ask: [] });
    expect(lifetimes[1]!.ask).toEqual([{ endpoints: ["/v1/messages"], settings: [{ location: "body", path: "/cache_control/ttl", scope: "content_block", value: "1h" }] }]);
  });

  it("fail the build where two options of one value differ in seconds or profile", () => {
    const options = [{ value: "1h", attributes: { retention_s: 3600, profile: "long" }, settings: null, when: null }, { value: "1h", attributes: { retention_s: 1800, profile: "long" }, settings: null, when: null }];
    expect(() => readingOf(entry({ request_controls: { coverage: "partial", items: [retention({ options })] } }))).toThrow(/two options of cache.retention with the value 1h/);
  });

  it("bound the walk through the dated rules", () => {
    expect(MAX_PERIODS).toBeGreaterThan(10);
  });
});

describe("a reading's limits and Pi's names", () => {
  const listing = (rows: ListingModel[]): Listing => ({ provider: "p", basis: "listed", listed_at: null, model_count: rows.length, lists: {} as Listing["lists"], models: rows } as Listing);

  it("take a limit the entry lacks from its listing row, marked as listed, and give a listed model with no entry a reading of its own", () => {
    const summary = entry();
    const readings = readingOf(summary, [listing([row("m", { entry: { provider: "p", model: "m" } as ListingModel["entry"] }), row("other")])]);
    expect(readings.map((one) => [one.ref, one.entry])).toEqual([["p/m", true], ["p/other", false]]);
    expect(readings[0]!.window).toEqual({ value: 100000, from: "listing", at_least: false, unknown_reason: null });
    expect(readings[1]).toMatchObject({ access: null, billing: null, lifetimes: [], prices: [], max_output: { value: 8000, from: "listing" } });
  });

  it("name an entry by Pi's pi.ref, else by its own id, and a listed model only where no entry of the way has the id", () => {
    const pi: PiProvider[] = [{ pi_provider: "pp", base_urls: [], models: null, reviewed: true, api_key: { providers: ["p"], match: "same_id", reason: null, evidence: [] }, login: null }];
    const summary = entry({ pi: { ref: "pp/m-latest", api: "x", match: "alias", difference_count: 0 } });
    const readings = readingOf(summary, [listing([row("other")])], pi);
    expect(readings[0]!.pi).toEqual([{ provider: "pp", sign_in: "api_key", model: "m" }, { provider: "pp", sign_in: "api_key", model: "m-latest" }]);
    expect(readings[1]!.pi).toEqual([{ provider: "pp", sign_in: "api_key", model: "other" }]);
  });
});

describe("/api/v1/readings/{provider}", () => {
  const deps = depsFrom(PUBLISHED);
  const ask = (path: string, init?: RequestInit) => handleApi(new Request(`https://providers.dev${path}`, init), deps);

  it("passes the provider's file through in its envelope, and answers 304 to its validator", async () => {
    const provider = deps.index.providers[0]!.id;
    const response = await ask(`/api/v1/readings/${provider}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { meta: { dataset_version: string }; data: unknown };
    expect(body.meta.dataset_version).toBe(deps.meta.dataset_version);
    expect(body.data).toEqual(json(join(DATA, "readings", `${provider}.json`)));
    const again = await ask(`/api/v1/readings/${provider}`, { headers: { "If-None-Match": response.headers.get("ETag")! } });
    expect(again.status).toBe(304);
  });

  it("is 404 for a provider that does not exist, 400 for a parameter, and /data/readings/ is the same file", async () => {
    expect((await ask("/api/v1/readings/nobody")).status).toBe(404);
    expect(((await (await ask("/api/v1/readings/nobody")).json()) as { error: { code: string } }).error.code).toBe("provider_not_found");
    const provider = deps.index.providers[0]!.id;
    expect((await ask(`/api/v1/readings/${provider}?limit=1`)).status).toBe(400);
    expect((await ask("/api/v1/readings/%E0%A4%A")).status).toBe(400);
    const file = (await (await handleData(new Request(`https://providers.dev/data/readings/${provider}.json`), deps)).json()) as { data: unknown };
    expect(file.data).toEqual(json(join(DATA, "readings", `${provider}.json`)));
  });
});
