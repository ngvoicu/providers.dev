// Cases of a rule beside the worked examples, over the examples' dataset: the edges of R4's introductory price and of
// R8's accounts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Dataset, GatewayAccount, Route, Situation } from "../src/index.ts";
import { file, reading, testing } from "./under-test.ts";

const { entriesOf, read, UNKNOWN } = reading;

describe(`R4: an introductory price before list_from, on ${testing}`, () => {
  const flash = (file.dataset.summaries as Array<{ ref: string }>).find((one) => one.ref === "google/gemini-3.8-flash")!;
  const route: Route = { kind: "pi_key", pi_provider: "google", pi_model: "gemini-3.8-flash" };
  const at = (when: string, more: Partial<Situation> = {}): Situation => ({ input_tokens: 0, lifetime: null, service_tier: null, at: when, ...more });

  it("Gemini 3.8 Flash has a worked example on each side of list_from", () => {
    const days = file.examples.filter((one) => one.route.kind === "pi_key" && one.route.pi_model === "gemini-3.8-flash" && one.situation.service_tier === null).map((one) => one.situation.at.slice(0, 10));
    assert.deepEqual(days, ["2026-12-01", "2027-01-01"]);
  });

  it("the last instant before list_from is introductory, list_from itself is the list price", () => {
    assert.deepEqual(read(file.dataset, route, at("2026-12-31T23:59:59.999Z")).price, { input: 0.75, output: 3.75, cache_read: null, cache_write: null });
    assert.equal(read(file.dataset, route, at("2027-01-01T00:00:00.000Z")).price.input, 1.5);
  });

  it("above a tier's size before list_from, the whole price is unknown", () => {
    const tiered = structuredClone(flash) as unknown as { price_at_publication: { tiers: unknown[] } };
    tiered.price_at_publication.tiers = [{ input_tokens_above: 200000, input: 3, output: 15, cache_read: 0.3, cache_write: null, cache_write_lifetimes: [] }];
    const data: Dataset = { ...file.dataset, summaries: [tiered] };
    assert.deepEqual(read(data, route, at("2026-12-01T12:00:00.000Z", { input_tokens: 200001 })).price, { input: null, output: null, cache_read: null, cache_write: null });
    assert.equal(read(data, route, at("2026-12-01T12:00:00.000Z", { input_tokens: 200000 })).price.input, 0.75);
  });

  it("a copy without introductory (before 1.21.0) reads the list price", () => {
    const old = structuredClone(flash) as unknown as { pricing: Record<string, unknown> };
    delete old.pricing.introductory;
    assert.equal(read({ ...file.dataset, summaries: [old] }, route, at("2026-12-01T12:00:00.000Z")).price.input, 1.5);
  });
});

describe(`R8: an account that names no entry, on ${testing}`, () => {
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
        assert.deepEqual({ ...values, entries: [] }, { ...UNKNOWN, price: { input: null, output: null, cache_read: null, cache_write: null } });
        assert.deepEqual(values.entries, entriesOf(file.dataset, route));
      }
    });
  }
});

describe(`R8: one entry named on two accounts, on ${testing}`, () => {
  const login = { access: "login" as const, answered: [], expected: "acme/acme-large", adds: { "cache.retention": "1h" } };
  const key = { access: "key" as const, answered: [], expected: "acme/acme-large", adds: {} };
  const at = { input_tokens: 0, lifetime: null, service_tier: null, at: "2027-01-10T06:00:00.000Z" };
  const routeOf = (accounts: GatewayAccount[]): Route => ({ kind: "provimux", model: "acme-large", accounts });

  it("combines over each account's adds, in either order: the smallest lifetime, the dearest write", () => {
    for (const accounts of [[login, key], [key, login]]) {
      const values = read(file.dataset, routeOf(accounts), at);
      assert.deepEqual(values.entries, ["acme/acme-large"]);
      assert.equal(values.lifetime_s, 240);
      assert.equal(values.price.cache_write, 4);
    }
  });

  it("lists the entry once", () => {
    assert.deepEqual(entriesOf(file.dataset, routeOf([login, key])), ["acme/acme-large"]);
  });

  it("two accounts that add the same read as one", () => {
    assert.deepEqual(read(file.dataset, routeOf([login, { ...key, adds: login.adds }]), at), read(file.dataset, routeOf([login]), at));
    assert.deepEqual(read(file.dataset, routeOf([key, { ...login, adds: {} }]), at), read(file.dataset, routeOf([key]), at));
  });
});
