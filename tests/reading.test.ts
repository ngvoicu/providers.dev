// The reference reader (src/core/reading.ts) against the worked examples every client copies into its tests
// (public/reading-examples.json, published at /reading-examples.json), and the guide section that states the rules.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EntrySummarySchema, ListingModelSchema, PiProviderSchema } from "../src/core/contract.ts";
import { openapi } from "../src/core/openapi.ts";
import { entriesOf, read, UNKNOWN, type Dataset, type GatewayAccount, type Route, type Situation, type Values } from "../src/core/reading.ts";
import { ROOT } from "./helpers.ts";

interface Example { id: string; rules: string[]; says: string; route: Route; situation: Situation; values: Values }
const file = JSON.parse(readFileSync(join(ROOT, "public", "reading-examples.json"), "utf8")) as { dataset: Dataset; examples: Example[] };
const RULES = ["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8"];

describe("the worked examples", () => {
  for (const example of file.examples) {
    it(`${example.id}: ${example.says}`, () => {
      expect(read(file.dataset, example.route, example.situation)).toEqual(example.values);
    });
  }

  it("every rule has an example, and every example names the rules it shows", () => {
    for (const rule of RULES) expect(file.examples.some((example) => example.rules.includes(rule)), rule).toBe(true);
    for (const example of file.examples) expect(example.rules.every((rule) => RULES.includes(rule)), example.id).toBe(true);
    expect(new Set(file.examples.map((example) => example.id)).size).toBe(file.examples.length);
  });

  it("the examples' answers are cut from the contract's shapes: no key the API does not publish", () => {
    const summaryKeys = new Set(Object.keys(EntrySummarySchema.shape));
    for (const summary of file.dataset.summaries as Array<Record<string, unknown>>) {
      for (const key of Object.keys(summary)) expect(summaryKeys.has(key), `summary key ${key}`).toBe(true);
    }
    const rowKeys = new Set(Object.keys(ListingModelSchema.shape));
    for (const listing of file.dataset.listings as Array<{ models: Array<Record<string, unknown>> }>) {
      for (const row of listing.models) for (const key of Object.keys(row)) expect(rowKeys.has(key), `listing key ${key}`).toBe(true);
    }
    const piKeys = new Set(Object.keys(PiProviderSchema.shape));
    for (const one of file.dataset.pi_providers as Array<Record<string, unknown>>) {
      for (const key of Object.keys(one)) expect(piKeys.has(key), `pi-providers key ${key}`).toBe(true);
    }
  });

  it("the reader never changes the answers it reads", () => {
    const before = JSON.stringify(file.dataset);
    for (const example of file.examples) read(file.dataset, example.route, example.situation);
    expect(JSON.stringify(file.dataset)).toBe(before);
  });
});

describe("the rules in the API guide", () => {
  const guide = (openapi()["x-guide"] as Array<{ id: string; title: string; paragraphs: string[] }>);
  const section = guide.find((one) => one.id === "reading");

  it("has the section, every rule once, and the file of worked examples", () => {
    expect(section?.title).toBe("Reading the data as a client");
    const text = section!.paragraphs.join("\n");
    for (const rule of RULES) expect(text.match(new RegExp(`\\b${rule}\\.`, "g"))?.length, rule).toBe(1);
    expect(text).toContain("https://providers.dev/reading-examples.json");
    expect(text).toContain("src/core/reading.ts");
  });

  it("Pi's providers point to R8 for a way in with several providers", () => {
    const schemas = (openapi().components as { schemas: Record<string, { properties: Record<string, { description?: string }> }> }).schemas;
    const description = String(schemas.PiProviderAccess?.properties.providers?.description);
    expect(description).toContain("R8");
    expect(description).not.toContain("the smaller value");
  });
});

describe("R4: an introductory price before list_from", () => {
  const guide = (openapi()["x-guide"] as Array<{ id: string; paragraphs: string[] }>);
  const text = (id: string) => guide.find((one) => one.id === id)!.paragraphs.join("\n");
  const flash = (file.dataset.summaries as Array<{ ref: string }>).find((one) => one.ref === "google/gemini-3.8-flash")!;
  const route: Route = { kind: "pi_key", pi_provider: "google", pi_model: "gemini-3.8-flash" };
  const at = (when: string, more: Partial<Situation> = {}): Situation => ({ input_tokens: 0, lifetime: null, service_tier: null, at: when, ...more });

  it("Gemini 3.8 Flash has a worked example on each side of list_from", () => {
    const days = file.examples.filter((one) => one.route.kind === "pi_key" && one.route.pi_model === "gemini-3.8-flash" && one.situation.service_tier === null).map((one) => one.situation.at.slice(0, 10));
    expect(days).toEqual(["2026-12-01", "2027-01-01"]);
  });

  it("the guide says what applies before list_from, cache and tiers included", () => {
    expect(text("reading")).toContain("before that day the introductory price applies: introductory.price_in and price_out for input and output, and no other part is known");
    expect(text("pricing-rules")).toContain("introductory states the text input and output price only: before list_from, a request's cache-read and cache-write prices are unknown");
  });

  it("the last instant before list_from is introductory, list_from itself is the list price", () => {
    expect(read(file.dataset, route, at("2026-12-31T23:59:59.999Z")).price).toEqual({ input: 0.75, output: 3.75, cache_read: null, cache_write: null });
    expect(read(file.dataset, route, at("2027-01-01T00:00:00.000Z")).price.input).toBe(1.5);
  });

  it("above a tier's size before list_from, the whole price is unknown", () => {
    const tiered = structuredClone(flash) as unknown as { price_at_publication: { tiers: unknown[] } };
    tiered.price_at_publication.tiers = [{ input_tokens_above: 200000, input: 3, output: 15, cache_read: 0.3, cache_write: null, cache_write_lifetimes: [] }];
    const data: Dataset = { ...file.dataset, summaries: [tiered] };
    expect(read(data, route, at("2026-12-01T12:00:00.000Z", { input_tokens: 200001 })).price).toEqual({ input: null, output: null, cache_read: null, cache_write: null });
    expect(read(data, route, at("2026-12-01T12:00:00.000Z", { input_tokens: 200000 })).price.input).toBe(0.75);
  });

  it("a copy without introductory (before 1.21.0) reads the list price", () => {
    const old = structuredClone(flash) as unknown as { pricing: Record<string, unknown> };
    delete old.pricing.introductory;
    expect(read({ ...file.dataset, summaries: [old] }, route, at("2026-12-01T12:00:00.000Z")).price.input).toBe(1.5);
  });
});

describe("R5: a split the client cannot tell from a missing one", () => {
  it("the guide sends the client to the next source", () => {
    const guide = (openapi()["x-guide"] as Array<{ id: string; paragraphs: string[] }>);
    const r5 = guide.find((one) => one.id === "reading")!.paragraphs.find((one) => one.startsWith("R5."))!;
    expect(r5).toContain("A client that cannot tell a reported split of the cache writes by lifetime from a missing one");
    expect(r5).toContain("takes the next source");
  });
});

describe("R8: an account that names no entry", () => {
  const none = { access: "key" as const, answered: [], expected: null, adds: {} };
  const login = { access: "login" as const, answered: ["acme-plan/acme-large"], expected: null, adds: {} };
  const key = { access: "key" as const, answered: [], expected: "acme/acme-large", adds: { "cache.retention": "1h" } };
  const at = { input_tokens: 0, lifetime: null, service_tier: null, at: "2027-01-10T06:00:00.000Z" };
  const routes: Record<string, GatewayAccount[]> = {
    "first of the accounts": [none, login],
    "after two that name entries": [login, key, none],
    "with what the gateway adds": [key, { ...none, adds: { "cache.retention": "1h" } }],
    "alone": [none],
  };
  for (const [name, accounts] of Object.entries(routes)) {
    it(`makes every value unknown, limits, lifetime and price included: ${name}`, () => {
      const route: Route = { kind: "provimux", model: "acme-large", accounts };
      for (const situation of [at, { ...at, input_tokens: 300000, lifetime: "1h" }]) {
        const values = read(file.dataset, route, situation);
        expect({ ...values, entries: [] }).toEqual({ ...UNKNOWN, price: { input: null, output: null, cache_read: null, cache_write: null } });
        expect(values.entries).toEqual(entriesOf(file.dataset, route));
      }
    });
  }
});

describe("R8: one entry named on two accounts", () => {
  const login = { access: "login" as const, answered: [], expected: "acme/acme-large", adds: { "cache.retention": "1h" } };
  const key = { access: "key" as const, answered: [], expected: "acme/acme-large", adds: {} };
  const at = { input_tokens: 0, lifetime: null, service_tier: null, at: "2027-01-10T06:00:00.000Z" };
  const routeOf = (accounts: GatewayAccount[]): Route => ({ kind: "provimux", model: "acme-large", accounts });

  it("combines over each account's adds, in either order: the smallest lifetime, the dearest write", () => {
    for (const accounts of [[login, key], [key, login]]) {
      const values = read(file.dataset, routeOf(accounts), at);
      expect(values.entries).toEqual(["acme/acme-large"]);
      expect(values.lifetime_s).toBe(240);
      expect(values.price.cache_write).toBe(4);
    }
  });

  it("lists the entry once", () => {
    expect(entriesOf(file.dataset, routeOf([login, key]))).toEqual(["acme/acme-large"]);
  });

  it("two accounts that add the same read as one", () => {
    expect(read(file.dataset, routeOf([login, { ...key, adds: login.adds }]), at)).toEqual(read(file.dataset, routeOf([login]), at));
    expect(read(file.dataset, routeOf([key, { ...login, adds: {} }]), at)).toEqual(read(file.dataset, routeOf([key]), at));
  });
});
