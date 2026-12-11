// The reference reader (scripts/lib/reference-reader.ts), kept for the site's own checks until every client reads the
// readings: its worked examples under the rule of version 4 (tests/fixtures/reading-examples-summaries.json: those of
// version 1, the file /reading-examples.json served until API 1.25.1 and kept as it was in
// tests/fixtures/reading-examples-v1.json, with the one value step 5's lists change, the nine of the lists and the four of
// the effort), and
// the edges of R4's introductory price, of R5's unknown adds and of R8's accounts. Since the measured lifetime is pooled
// (src/core/pooled.ts), R6 gives every client the safe value: the examples that read a client's own lifetime give it,
// asserted (R6_POOLED); the fixture keeps the values as they were served.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "vitest";
import * as reading from "../scripts/lib/reference-reader.ts";
import type { Dataset, GatewayAccount, Route, Situation, Values } from "../scripts/lib/reference-reader.ts";
import { ROOT } from "./helpers.ts";

interface ExampleV1 { id: string; rules: string[]; says: string; route: Route; situation: Situation; values: Values }
const file = JSON.parse(readFileSync(join(ROOT, "tests", "fixtures", "reading-examples-summaries.json"), "utf8")) as { version: number; dataset: Dataset; examples: ExampleV1[] };
const testing = "the reference reader";
const { entriesOf, read, UNKNOWN } = reading;
const RULES = ["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8"];
/**
 * The examples whose lifetime R6 read from the measured items of the reader's own client (Pi with pi-provimux, through
 * Provimux): the lifetime the fixture gives, and the profile's safe value the reader gives now that no client's own
 * lifetime is read. Every other value of them is unchanged.
 */
const R6_POOLED: Record<string, { was: number; now: number }> = {
  "r2-r6-answered-through-provimux": { was: 240, now: 300 },
  "r8-one-entry-on-two-accounts": { was: 240, now: 300 },
  "r8-one-entry-on-two-accounts-after-an-answer": { was: 240, now: 300 },
  "r5-codex-login-adds-nothing": { was: 0, now: 1200 },
  "r8-levels-item-by-item": { was: 240, now: 300 },
  "r8-same-items-other-order": { was: 240, now: 300 },
  "r8-only-none-in-common": { was: 240, now: 300 },
  "r8-same-ref-twice-in-one-account": { was: 240, now: 300 },
  "r8-effort-the-one-they-all-state": { was: 240, now: 300 },
  "r8-effort-one-states-none": { was: 240, now: 300 },
};

describe("the worked examples over the summaries, version 4", () => {
  for (const example of file.examples) {
    it(`${example.id}: ${example.says}`, () => {
      const pooled = R6_POOLED[example.id];
      if (pooled) assert.equal(example.values.lifetime_s, pooled.was);
      assert.deepEqual(read(file.dataset, example.route, example.situation), pooled ? { ...example.values, lifetime_s: pooled.now } : example.values);
    });
  }

  it("R6 reads no client's own lifetime: the examples it changes exist, and give the safe value whatever the client", () => {
    for (const id of Object.keys(R6_POOLED)) assert.ok(file.examples.some((example) => example.id === id), id);
    for (const example of file.examples) {
      for (const client of [null, "agent+cliproxyapi", "pi"]) assert.equal(read(file.dataset, example.route, example.situation, { client }).lifetime_s, read(file.dataset, example.route, example.situation).lifetime_s, `${example.id} ${client}`);
    }
  });

  it("every rule has an example, and every example names the rules it shows", () => {
    assert.equal(file.version, 4);
    for (const rule of RULES) assert.ok(file.examples.some((example) => example.rules.includes(rule)), rule);
    for (const example of file.examples) assert.ok(example.rules.every((rule) => RULES.includes(rule)), example.id);
    assert.equal(new Set(file.examples.map((example) => example.id)).size, file.examples.length);
  });

  it("the reader never changes the answers it reads", () => {
    const before = JSON.stringify(file.dataset);
    for (const example of file.examples) read(file.dataset, example.route, example.situation);
    assert.equal(JSON.stringify(file.dataset), before);
  });
});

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
      // The safe 300 s of the key's short profile against the login's 3600 s of the long.
      assert.equal(values.lifetime_s, 300);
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

describe(`R5: a gateway that cannot say what it adds (adds null), on ${testing}`, () => {
  const { askedLifetime } = reading;
  const at = (lifetime: string | null): Situation => ({ input_tokens: 50_000, lifetime, service_tier: null, at: "2027-01-10T06:00:00.000Z" });
  const claude = (adds: GatewayAccount["adds"]): Route => ({ kind: "provimux", model: "claude-opus-5-5", accounts: [{ access: "login", answered: ["claude-subscription/claude-opus-5-5"], expected: null, adds }] });
  const summary = (file.dataset.summaries as Array<{ ref: string }>).find((one) => one.ref === "claude-subscription/claude-opus-5-5")!;

  it("the lifetime asked is unknown whatever the client sends and whatever the default", () => {
    for (const lifetime of [null, "5m", "1h", "12h"]) {
      assert.deepEqual(askedLifetime(summary, { lifetime }, null), { value: null, selected: false, retention_s: null, profile: null });
      const values = read(file.dataset, claude(null), at(lifetime));
      assert.equal(values.lifetime_s, null, String(lifetime));
      assert.equal(values.price.cache_write, null, String(lifetime));
      assert.deepEqual([values.price.input, values.price.output, values.price.cache_read], [4, 20, 0.2]);
    }
  });

  it("{} is not null: the client's value, then the default, stand", () => {
    assert.equal(read(file.dataset, claude({}), at("1h")).price.cache_write, 8);
    assert.equal(read(file.dataset, claude({}), at(null)).price.cache_write, 5);
    assert.equal(read(file.dataset, claude({}), at(null)).lifetime_s, 300);
  });

  it("an account with adds null beside one that adds 1h, in either order: no lifetime and no write price", () => {
    const one = { access: "login" as const, answered: [], expected: "claude-subscription/claude-opus-5-5", adds: { "cache.retention": "1h" } };
    const unknown = { ...one, adds: null };
    for (const accounts of [[one, unknown], [unknown, one]]) {
      const values = read(file.dataset, { kind: "provimux", model: "claude-opus-5-5", accounts }, at(null));
      assert.equal(values.lifetime_s, null);
      assert.equal(values.price.cache_write, null);
      assert.equal(values.price.input, 4);
    }
  });
});
