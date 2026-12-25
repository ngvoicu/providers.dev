import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bundleData } from "../scripts/lib/bundle-files.ts";
import { SITE } from "../src/core/crawl.ts";
import type { Listing } from "../src/core/listings.ts";
import type { JsonObject } from "../src/core/merge.ts";
import { resolve } from "../src/core/resolve.ts";
import { ext, IntroductoryPrices, NoReference, type UpstreamCatalog } from "../src/core/schema.ts";
import { readingDirectory } from "../src/core/v3/api.ts";
import { Cache, EntrySummary, Meta, Page, Price, Reading, When } from "../src/core/v3/contract.ts";
import { entryBuilder } from "../src/core/v3/entries.ts";
import { projectPrice } from "../src/core/v3/projection.ts";
import { v3Generation } from "../src/core/v3/routes.ts";
import { select, structuralKey } from "../src/core/v3/rules.ts";
import { flagsOf } from "../src/core/v3/safe.ts";
import { expandCache } from "../src/core/v3/select.ts";
import { siteWorker } from "../worker/app.ts";
import { catalog, get, index, meta, published, quote, read, withheldAll } from "./v3-published.ts";

describe("v3 snapshot schemas", () => {
  it("validates meta, index, and every reading shard against strict v3 schemas", () => {
    const direct = Meta.parse(read("v3/meta.json"));
    expect(direct).toMatchObject(meta);
    expect(direct.counts.entries).toBe(index.entries.length);
    expect(direct.counts.evaluated_entries).toBe(index.entries.filter(({ evaluation_count }) => evaluation_count > 0).length);
    expect(direct).not.toHaveProperty("api_version");
    expect(direct).not.toHaveProperty("upstream_schema");
    expect(direct).not.toHaveProperty("meta");
    const listingHeaders = read<Listing[]>("site/data/listings.json");
    expect(direct.directory.providers).toEqual([...new Set([...Object.keys(catalog), ...listingHeaders.map(({ provider }) => provider)])].sort());
    expect(direct.directory.pi_routes.some(({ api_key, login }) => api_key === null || login === null)).toBe(true);
    expect(direct.directory.pi_routes.some(({ api_key, login }) => api_key?.length === 0 || login?.length === 0)).toBe(true);
    expect(direct.providers.map(({ id }) => id)).toEqual(Object.keys(catalog).sort());

    const example = index.entries.find(({ provider, model }) => {
      const { price, cache } = get(`${provider}/${model}`);
      return price && cache;
    })!;
    const reading = get(`${example.provider}/${example.model}`);
    expect(EntrySummary.safeParse({ ...example, limits: { ...example.limits, context: undefined } }).success).toBe(false);
    expect(EntrySummary.safeParse({ ...example, cache: {} }).success).toBe(false);
    expect(Price.safeParse({ ...reading.price, reference: { status: "unknown" } }).success).toBe(false);
    expect(Cache.safeParse({ ...reading.cache, regimes: [{ when: { extra: true }, value: "30m" }] }).success).toBe(false);

    const data = index.entries.slice(0, 50);
    expect(Page(EntrySummary).safeParse({ meta, data, total: index.entries.length, limit: 50, offset: 0, next_offset: 50 }).success).toBe(true);
    expect(Page(EntrySummary).safeParse({ meta, data, total: index.entries.length, limit: 201, offset: 0, next_offset: 50 }).success).toBe(false);
    expect(Reading.safeParse(reading).success).toBe(true);
    expect(Reading.safeParse({ ...reading, extra: 1 }).success).toBe(false);
  });

  it("keeps source dates fixed, aligned with origin and verified, and aligned with Pi blocks", () => {
    const summaries = new Map(index.entries.map((entry) => [`${entry.provider}/${entry.model}`, entry]));
    for (const [provider, item] of Object.entries(catalog)) {
      for (const [model, raw] of Object.entries(item.models)) {
        const ref = `${provider}/${model}`;
        const summary = summaries.get(ref)!;
        const changed = summary.changed;
        expect(Object.keys(changed), ref).toEqual(["models.dev", "providers.dev", "pi.dev"]);
        expect((changed["models.dev"] !== null) === (summary.origin !== "added"), ref).toBe(true);
        expect(changed["providers.dev"], ref).toBe(summary.verified);
        expect((changed["providers.dev"] !== null) === (summary.origin !== "upstream"), ref).toBe(true);
        expect((changed["pi.dev"] !== null) === (ext(raw).pi !== null), ref).toBe(true);
      }
    }
  });
});

describe("v3 claims and catalog coverage", () => {
  it("states every withheld meter's condition in the contract's terms", () => {
    for (const [ref, items] of Object.entries(withheldAll)) {
      for (const item of items) expect(When.safeParse(item.when).success, ref).toBe(true);
    }
  });

  it("validates access, billing, and reference independently on the full subscription cohort", () => {
    for (const row of index.entries) {
      const ref = `${row.provider}/${row.model}`;
      const reading = get(ref);
      const old = ext(catalog[row.provider]!.models[row.model]!);
      const reference = reading.price?.reference;
      if (old.access !== "subscription") {
        expect(reference, ref).toBeUndefined();
        continue;
      }
      expect(reading.access, ref).toBe("subscription");
      expect(reference, ref).toBeDefined();
      const billing = old.pricing.billing;
      const included = select(reading.price?.billing ?? [], { billing_mode: "included" });
      if (billing === "reference") expect(reference?.status, ref).toBe("known");
      if (billing === "not_applicable") {
        // The reason the entry is published with. A maker's API entry that is listed without a price is "unpriced".
        const stated = old.api_twin_unknown_reason!.kind;
        expect(reference, ref).toEqual({ status: "unknown", reason: stated === "not_listed" ? expect.stringMatching(/^(not_listed|unpriced)$/) : stated });
        expect(quote(reading).rates, ref).toEqual([null, null, null, null]);
      }
      expect(included, ref).toBe(billing === "per_use" ? "per_use" : billing === "unknown" ? null : "included");
      if (reference?.status === "known") {
        expect(get(reference.ref).access, ref).toBe("api");
        expect(get(reference.ref).price?.reference, ref).toBeUndefined();
      }
    }
  });

  it("gives a plan's own model the reason stated for it, and a model with no statement not_established", () => {
    const noReference = NoReference.parse({ entries: [{
      entry: "plan/router", unknown: { kind: "no_api_model", text: "Only the plan has the router." }, reason: "The router picks a model per request.",
      evidence: [{ kind: "documented", url: "https://example.com/router", date: "2026-12-04" }],
    }] });
    const plan = resolve({
      upstream: { plan: { id: "plan", name: "Plan", models: { router: { id: "router", name: "Router" }, other: { id: "other", name: "Other" } } } },
      additions: [], overrides: [], access: { default: "subscription", default_basis: "test", patterns: [], providers: {} }, routes: {}, upstreamDate: "2026-12-08", noReference,
    }).catalog;
    const reference = (id: string) => projectPrice(entryBuilder(plan, meta)({ provider: "plan", model: plan.plan!.models[id]!, listing: null }).data)?.reference;
    expect(reference("router")).toEqual({ status: "unknown", reason: "no_api_model" });
    expect(reference("other")).toEqual({ status: "unknown", reason: "not_established" });
  });

  it("emits unique ordered rows across all v3 reading tables", () => {
    for (const { provider, model } of index.entries) {
      const reading = get(`${provider}/${model}`);
      const cache = expandCache(reading.cache);
      for (const table of [
        reading.price?.text ?? [],
        reading.price?.billing ?? [],
        cache.regimes,
        ...(reading.price?.other ?? []).map(({ rates }) => rates),
      ]) {
        const guards = table.map(({ when }) => structuralKey(when));
        expect(new Set(guards).size, `${provider}/${model}`).toBe(guards.length);
        expect(guards.indexOf("{}"), `${provider}/${model}`).toBe(guards.includes("{}") ? guards.length - 1 : -1);
      }
    }
  });
});

describe("v3 source_conflicts on folded introductory prices", () => {
  const baseUpstream = (): UpstreamCatalog => ({
    acme: {
      id: "acme",
      name: "Acme",
      models: {
        flash: {
          id: "flash",
          name: "Flash",
          cost: {
            text: { input: { price: 0.75, cache: { read: 0.075 } }, output: { price: 3.75 } },
            audio: { output: { price: 9 } },
            multipliers: [{ when: { date: { gte: "2027-01-01" } }, factor: 2 }],
          },
        },
      },
    },
  });
  const folds = IntroductoryPrices.parse({
    folds: [{
      entry: "acme/flash",
      date: "2026-12-08",
      when: { date: { gte: "2027-01-01" } },
      factor: 2,
      reason: "Doubles on 2027-01-01.",
    }],
  });
  const access = { default: "api" as const, default_basis: "test", patterns: [], providers: { acme: { access: "api" as const, basis: "test" } }, models: {} };

  it("does not emit a false price conflict for a pure gte introductory fold", () => {
    const up = baseUpstream();
    const res = resolve({ upstream: up, additions: [], overrides: [], access, routes: {}, upstreamDate: "2026-12-08", introductory: folds });
    const x = ext(res.catalog.acme!.models.flash!);
    const raw = up.acme!.models.flash as JsonObject;
    expect(flagsOf(x, raw).source_conflicts).toEqual([]);
    expect(flagsOf(x, raw, folds.folds).source_conflicts).toEqual([]);
  });

  it("still emits a price conflict when a hand override changes a rate beyond the fold", () => {
    const up = baseUpstream();
    const res = resolve({
      upstream: up,
      additions: [],
      overrides: [{
        provider: "acme",
        rules: [{
          models: ["flash"],
          reason: "Fix audio rate",
          evidence: [{ kind: "documented", url: "https://example.com/pricing", date: "2026-12-08", note: "Higher audio" }],
          set: { cost: { audio: { output: { price: 10 } } } },
        }],
      }],
      access,
      routes: {},
      upstreamDate: "2026-12-08",
      introductory: folds,
    });
    const x = ext(res.catalog.acme!.models.flash!);
    expect(flagsOf(x, up.acme!.models.flash as JsonObject, folds.folds).source_conflicts).toContain("price");
  });
});

it("partitions the entire v3 catalog by source conflicts", async () => {
  const bundle = bundleData(published);
  const readV3 = (file: string) => readFileSync(join(published, "v3", file), "utf8");
  const worker = siteWorker(() => bundle, readingDirectory(readV3("meta.json"), readV3("index.json")));
  const generation = `/data/v3/${v3Generation(bundle.meta)}/`;
  const ask = async (path: string): Promise<unknown> => {
    const response = await worker.fetch(new Request(new URL(path, SITE)), {
      ASSETS: { async fetch(input) {
        const { pathname } = new URL(input instanceof Request ? input.url : input);
        const file = pathname.startsWith(generation)
          ? join(published, "v3", pathname.slice(generation.length))
          : join(published, "site", pathname);
        return existsSync(file) ? new Response(readFileSync(file)) : new Response(null, { status: 404 });
      } },
    });
    expect(response.status, path).toBe(200);
    return response.json();
  };
  const browseResponse = Page(EntrySummary);
  const found = new Set<string>();
  for (const disagree of [true, false]) {
    let offset: number | null = 0;
    let count = 0;
    let total = 0;
    while (offset !== null) {
      const page = browseResponse.parse(await ask(`/api/v3/entries?disagree=${disagree}&limit=200&offset=${offset}`));
      total = page.total;
      expect(page.data.filter(({ source_conflicts }) => (source_conflicts.length > 0) !== disagree)).toEqual([]);
      for (const { provider, model } of page.data) found.add(`${provider}/${model}`);
      count += page.data.length;
      offset = page.next_offset;
    }
    expect(count).toBe(total);
    expect(count).toBeGreaterThan(0);
  }
  expect(found.size).toBe(bundle.rows.length);
});
