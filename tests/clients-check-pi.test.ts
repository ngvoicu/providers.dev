// The two Pi columns of check:clients: providers.dev's own expectation (scripts/lib/clients-check/pi-expected.ts),
// how a column's values are read and compared (pi-columns.ts), how each client is called (client-runner.ts, with
// stand-ins for the clients: no checkout is read here) and how the report states what ran (report.ts). The readings
// are made from one committed example (data/examples/examples.json) with the prices, limits and lists each test needs.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Examples, type ProviderReadingsJSON, type ReadingJSON } from "../src/core/v3/contract.ts";
import type { V3Answers, V3Snapshot } from "../scripts/lib/clients-check/answers.ts";
import { MANAGEMENT_MODULES } from "../scripts/lib/clients-check/cache-management.ts";
import { clientFile } from "../scripts/lib/clients-check/client-files.ts";
import { accountMarker, catalogOf, CLIENT_MODULES, importClient, keeperCells, piProvimuxCells } from "../scripts/lib/clients-check/client-runner.ts";
import { emptyCounts, reportText, type PiHeader, type Report } from "../scripts/lib/clients-check/report.ts";
import { GROUPS } from "../scripts/lib/clients-check/routes.ts";
import {
  assertUniqueCases,
  checkCells,
  COLUMN_FIELDS,
  countCase,
  coverageProblems,
  differencesOf,
  emptyCoverage,
  expectedCells,
  isCell,
  readResults,
  SetupError,
  type Cells,
  type PiCase,
} from "../scripts/lib/clients-check/pi-columns.ts";
import {
  candidatesOf,
  chosenCard,
  codePointOrder,
  expectedOf,
  factsOf,
  GATEWAY_CLIENT,
  piProjection,
  readingIndex,
  requestOf,
  sharedItems,
  type PiAccount,
  type PiRequest,
  type PiRoute,
  type ScopedReading,
} from "../scripts/lib/clients-check/pi-expected.ts";
import { ROOT } from "./helpers.ts";

const examples = Examples.parse(JSON.parse(readFileSync(join(ROOT, "data", "examples", "examples.json"), "utf8")));
const BASE = examples.providers.find((one) => one.provider === "claude-subscription")!.readings.find((one) => one.model === "claude-fable-5-2")!;
const AT = "2026-12-05T00:00:00.000Z";

type Card = { input: number | null; output: number | null; read?: number | null; write?: number | null; write1h?: number | null };
type More = { window?: number | null; max_output?: number | null; levels?: string[] | null; kinds?: string[] | null; variants?: string[]; entry?: boolean; access?: "api" | "subscription" | null; noLongControl?: boolean };

/** A v3 reading of the example's shape: one price card for every request, its own limits and lists, a short (5m) and a long (1h) lifetime. */
function made(provider: string, model: string, card: Card, more: More = {}): ScopedReading {
  const one = structuredClone(BASE) as ReadingJSON;
  one.model = model;
  if (more.entry === false) one.listing_only = true;
  else delete one.listing_only;
  if (more.access === null) delete one.access;
  else one.access = more.access ?? "subscription";
  if (more.variants && more.variants.length > 0) one.variants = [...more.variants];
  else delete one.variants;
  one.price = {
    ...one.price,
    text: [{ when: {}, value: { input: card.input, output: card.output, cache_read: card.read ?? null, cache_write: { "5m": card.write ?? null, "1h": card.write1h ?? null } } }],
  };
  const window = more.window === undefined ? 100_000 : more.window;
  const maxOutput = more.max_output === undefined ? 8_000 : more.max_output;
  one.limits = {
    ...(window !== null ? { input_window: { value: window, source: "providers.dev" } } : {}),
    ...(maxOutput !== null ? { max_output: { value: maxOutput, source: "providers.dev" } } : {}),
  };
  one.apis = ["messages"];
  if (more.levels === null) delete one.effort_levels;
  else one.effort_levels = more.levels ?? ["low", "high"];
  if (more.kinds === null) delete one.modalities;
  else one.modalities = { input: more.kinds ?? ["text", "image"] };
  one.cache = {
    ...one.cache!,
    profiles: {
      ...one.cache!.profiles,
      "5m": { rely_on_s: 300, retention_s: 300 },
      "1h": { rely_on_s: 3600, retention_s: 3600, through: { [GATEWAY_CLIENT]: { rely_on_s: 3000 } } },
    },
  };
  if (more.noLongControl) delete one.cache.retention;
  return { provider, reading: one };
}

function indexOf(readings: ScopedReading[], piRoutes: Array<{ pi_provider: string; api_key: string[] | null; login: string[] | null }> = []) {
  const byProvider = new Map<string, ReadingJSON[]>();
  for (const one of readings) byProvider.set(one.provider, [...(byProvider.get(one.provider) ?? []), one.reading]);
  const providers: ProviderReadingsJSON[] = [...byProvider].map(([provider, list]) => ({ provider, readings: list }));
  return readingIndex({ generated_at: AT, directory: { pi_routes: piRoutes } }, providers);
}

const account = (ref: string | null, adds: PiAccount["adds"] = {}, more: Partial<PiAccount> = {}): PiAccount => ({ access: "login", answered: ref === null ? [] : [ref], expected: null, adds, billing_mode: null, ...more });
const gateway = (...accounts: PiAccount[]): PiRoute => ({ kind: "provimux", model: "m", accounts });
const request = (over: Partial<PiRequest> = {}): PiRequest => ({ at: AT, input_tokens: 0, service_tier: "standard", lifetime: null, api: "messages", region: "global", request_option: null, claude_block: null, ...over });

describe("providers.dev's expectation: the candidates of a route", () => {
  const a = made("fx-a", "m", { input: 3, output: 15 });
  const b = made("fx-b", "m", { input: 5, output: 10 });

  it("takes an account's answered entries, each once, before its expected one; two accounts naming one entry are two candidates", () => {
    const index = indexOf([a, b]);
    expect(candidatesOf(index, gateway(account(null, {}, { answered: ["fx-a/m", "fx-a/m"], expected: "fx-b/m" }))).candidates.map((one) => one.ref)).toEqual(["fx-a/m"]);
    expect(candidatesOf(index, gateway(account(null, {}, { expected: "fx-b/m" }))).candidates.map((one) => one.ref)).toEqual(["fx-b/m"]);
    const twice = expectedOf(index, gateway(account("fx-a/m"), account("fx-a/m", {}, { access: "key" })), request());
    expect([twice.shape, twice.candidates, twice.entries]).toEqual(["several", 2, ["fx-a/m"]]);
  });

  it("leaves every value unknown beside an account that names nothing or an entry the publication does not hold", () => {
    const index = indexOf([a, b]);
    for (const route of [gateway(account("fx-a/m"), account(null)), gateway(account("fx-a/m"), account("fx-gone/m"))]) {
      const expected = expectedOf(index, route, request());
      expect(expected.shape).toBe("unknown");
      expect([expected.price, expected.window, expected.max_output, expected.lifetime_s, expected.reasoning_levels, expected.input_kinds, expected.access]).toEqual([[null, null, null, null], null, null, null, null, null, null]);
    }
  });

  it("reads Pi's own provider by derived pair, entries before listing-only readings, in the order of the way's providers", () => {
    const index = indexOf(
      [
        made("fx-a", "m", { input: 3, output: 15 }, { variants: ["pm"] }),
        made("fx-b", "m", { input: 5, output: 10 }, { variants: ["pm"] }),
        made("fx-c", "m", { input: 9, output: 9 }, { variants: ["pm"] }),
        made("fx-a", "listed", { input: null, output: null }, { variants: ["pm"], entry: false }),
        made("fx-a", "only", { input: null, output: null }, { variants: ["po"], entry: false, window: 50_000, max_output: 4_000 }),
        made("fx-b", "only", { input: null, output: null }, { variants: ["po"], entry: false, window: 40_000, max_output: null }),
      ],
      [{ pi_provider: "pp", api_key: ["fx-b", "fx-a"], login: null }],
    );
    const route = (model: string): PiRoute => ({ kind: "pi_key", pi_provider: "pp", pi_model: model });
    expect(candidatesOf(index, route("pm")).candidates.map((one) => one.ref)).toEqual(["fx-b/m", "fx-a/m"]);
    const listing = expectedOf(index, route("po"), request());
    expect([listing.shape, listing.window, listing.max_output, listing.price]).toEqual(["listing", 40_000, null, [null, null, null, null]]);
    expect(expectedOf(index, route("nothing"), request()).shape).toBe("none");
    expect(expectedOf(index, { kind: "pi_login", pi_provider: "pp", pi_model: "pm" }, request()).shape).toBe("none");
  });
});

describe("providers.dev's expectation: one candidate and several (R8)", () => {
  it("keeps every meter one candidate states, an unknown input included", () => {
    const index = indexOf([made("fx-a", "m", { input: null, output: 15, read: null, write: 2 })]);
    expect(expectedOf(index, gateway(account("fx-a/m")), request()).price).toEqual([null, 15, null, 2]);
  });

  it("gives the whole card of the dearest input, never a mix of cards", () => {
    const index = indexOf([made("fx-a", "m", { input: 3, output: 15, read: 0.3, write: 4 }), made("fx-b", "m", { input: 5, output: 10, read: null, write: 6 })]);
    expect(expectedOf(index, gateway(account("fx-a/m"), account("fx-b/m")), request()).price).toEqual([5, 10, null, 6]);
  });

  it("breaks an input tie by output (unknown last), then the ref in code-point order, then the write (unknown first), then candidate order", () => {
    expect(chosenCard([{ ref: "z/m", price: [5, null, 1, 1] }, { ref: "y/m", price: [5, 8, 2, 2] }])).toEqual([5, 8, 2, 2]);
    expect(chosenCard([{ ref: "fx-b/m", price: [5, 10, 9, 9] }, { ref: "fx-a/m", price: [5, 10, 1, 2] }])).toEqual([5, 10, 1, 2]);
    expect(chosenCard([{ ref: "x/m", price: [5, 10, 1, 16] }, { ref: "x/m", price: [5, 10, 1, null] }])).toEqual([5, 10, 1, null]);
    expect(chosenCard([{ ref: "x/m", price: [5, 10, 1, 10] }, { ref: "x/m", price: [5, 10, 1, 16] }])).toEqual([5, 10, 1, 16]);
    expect(chosenCard([{ ref: "x/m", price: [5, 10, 1, 2] }, { ref: "x/m", price: [5, 10, 3, 2] }])).toEqual([5, 10, 1, 2]);
    // U+FFFF sorts before U+1F600 by code point, after it by UTF-16 unit.
    expect(codePointOrder("\uffff", "\u{1F600}")).toBeLessThan(0);
    expect(chosenCard([{ ref: "\u{1F600}", price: [5, 10, 1, 1] }, { ref: "\uffff", price: [5, 10, 2, 2] }])).toEqual([5, 10, 2, 2]);
  });

  it("gives no card where one of several inputs is unknown", () => {
    const index = indexOf([made("fx-a", "m", { input: null, output: 15 }), made("fx-b", "m", { input: 5, output: 10 })]);
    expect(expectedOf(index, gateway(account("fx-a/m"), account("fx-b/m")), request()).price).toEqual([null, null, null, null]);
    expect(chosenCard([{ ref: "x/m", price: [5, 10, 1, 1] }, { ref: null, price: null }])).toEqual([null, null, null, null]);
  });

  it("takes the smallest limit, unknown where one candidate has none, and the access all agree on", () => {
    const index = indexOf([made("fx-a", "m", { input: 3, output: 15 }, { window: 200_000, max_output: 8_000 }), made("fx-b", "m", { input: 5, output: 10 }, { window: 100_000, max_output: null }), made("fx-c", "m", { input: 1, output: 1 }, { access: "api" })]);
    const two = expectedOf(index, gateway(account("fx-a/m"), account("fx-b/m")), request());
    expect([two.window, two.max_output, two.access]).toEqual([100_000, null, "subscription"]);
    expect(expectedOf(index, gateway(account("fx-a/m"), account("fx-c/m")), request()).access).toBeNull();
  });

  it("shares list items in the first list's order: unknown where one is or nothing is shared, [] where every list is []", () => {
    expect(sharedItems([["high", "low", "medium"], ["low", "high"]])).toEqual(["high", "low"]);
    expect(sharedItems([["low"], null])).toBeNull();
    expect(sharedItems([["low"], ["high"]])).toBeNull();
    expect(sharedItems([[], ["low"]])).toBeNull();
    expect(sharedItems([[], []])).toEqual([]);
    const index = indexOf([made("fx-a", "m", { input: 3, output: 15 }, { levels: ["high", "low", "medium"], kinds: ["text", "image", "pdf"] }), made("fx-b", "m", { input: 5, output: 10 }, { levels: ["low", "high"], kinds: ["image", "text"] })]);
    const expected = expectedOf(index, gateway(account("fx-a/m"), account("fx-b/m")), request());
    expect([expected.reasoning_levels, expected.input_kinds]).toEqual([["high", "low"], ["text", "image"]]);
  });
});

describe("providers.dev's expectation: the cache write of the model registered in Pi", () => {
  type Row = NonNullable<NonNullable<ReadingJSON["price"]>["text"]>[number];
  const OTHER = { api: "chat-completions" };
  const row = (input: number | null, cache_write: Record<string, number | null> = {}, when: Row["when"] = {}): Row => ({ when, value: { input, output: 30, cache_read: 0.5, cache_write } });
  /** <provider>/m priced by these rows, the first that matches a request. */
  function priced(provider: string, ...text: Row[]): ScopedReading {
    const one = made(provider, "m", { input: null, output: null });
    one.reading.price = { ...one.reading.price, text };
    return one;
  }
  /** The published cache write of a route over these readings, then the registered model's. */
  function writesOf(readings: ScopedReading[], over: Partial<PiRequest> = OTHER, adds: PiAccount["adds"] = {}): Array<number | null> {
    const expected = expectedOf(indexOf(readings), gateway(...readings.map((one) => account(`${one.provider}/m`, adds))), request(over));
    return [expected.price[3], expected.model_cache_write];
  }

  it("is the input rate where no price states a cache-write rate, whatever the gateway may add", () => {
    const unstated: Array<Record<string, number | null>> = [{}, { "*": null }, { "5m": null, "1h": null }];
    for (const none of unstated) {
      expect(writesOf([priced("fx-a", row(5, none))])).toEqual([null, 5]);
      expect(writesOf([priced("fx-a", row(5, none))], OTHER, null)).toEqual([null, 5]);
      expect(writesOf([priced("fx-a", row(5, none))], { api: null })).toEqual([null, 5]);
    }
  });

  it("is the input rate of the request's size and service tier", () => {
    const sized = priced("fx-a", row(9, {}, { service_tier: "priority" }), row(4, {}, { context_tokens_gt: 200_000 }), row(2));
    expect([200_000, 200_001].map((input_tokens) => writesOf([sized], { ...OTHER, input_tokens })[1])).toEqual([2, 4]);
    expect(writesOf([sized], { ...OTHER, service_tier: "priority" })).toEqual([null, 9]);
  });

  it("is the published rate where there is one, 0 included", () => {
    expect(writesOf([priced("fx-a", row(5, { "*": 6 }))])).toEqual([6, 6]);
    expect(writesOf([priced("fx-a", row(5, { "*": 0 }))])).toEqual([0, 0]);
  });

  it("stays unknown on the Messages API, whose writes are priced by lifetime", () => {
    expect(writesOf([priced("fx-a", row(5))], { api: "messages" })).toEqual([null, null]);
    expect(writesOf([priced("fx-a", row(5, { "5m": 6 }))], { api: "messages" })).toEqual([6, 6]);
  });

  it("stays unknown where a rate is stated for other requests only, or the gateway may change the lifetime", () => {
    expect(writesOf([priced("fx-a", row(2, { "*": 2.5 }, { request_option: "cache:explicit" }), row(2, { "*": null }))])).toEqual([null, null]);
    expect(writesOf([priced("fx-a", row(4, { "*": 5 }, { context_tokens_gt: 200_000 }), row(2))])).toEqual([null, null]);
    expect(writesOf([priced("fx-a", row(5, { "1h": 0 }))])).toEqual([null, null]);
    expect(writesOf([priced("fx-a", row(5, { "*": 6 }))], OTHER, null)).toEqual([null, null]);
  });

  it("stays unknown with no input price, no price or no reading", () => {
    expect(writesOf([priced("fx-a", row(null))])).toEqual([null, null]);
    expect(writesOf([priced("fx-a")])).toEqual([null, null]);
    expect(writesOf([priced("fx-a", { when: {}, value: null })])).toEqual([null, null]);
    expect(expectedOf(indexOf([priced("fx-a", row(5))]), gateway(account("fx-a/m"), account(null)), request(OTHER)).model_cache_write).toBeNull();
  });

  it("follows the dearest of several entries, unknown where any of them states a write rate", () => {
    expect(writesOf([priced("fx-a", row(3)), priced("fx-b", row(5))])).toEqual([null, 5]);
    expect(writesOf([priced("fx-a", row(3, { "5m": 4 })), priced("fx-b", row(5))])).toEqual([null, null]);
    expect(writesOf([priced("fx-a", row(null)), priced("fx-b", row(5))])).toEqual([null, null]);
  });

  it("is asked of the registered model only: both clients' own prices keep an unpublished write unknown", () => {
    const expected = expectedOf(indexOf([priced("fx-a", row(5))]), gateway(account("fx-a/m")), request(OTHER));
    const want = expectedCells("pi_provimux", expected);
    expect([want["price.cache_write"], want["model.cost.cacheWrite"]]).toEqual([null, 5]);
    expect(expectedCells("pi_cache_keeper", expected)["price.cache_write"]).toBeNull();
    const differences = (got: Cells) => differencesOf("pi_provimux", want, { ...want, ...got }).map((one) => `${one.field} ${one.kind}`);
    expect(differences({ "model.cost.cacheWrite": 0 })).toEqual(["model.cost.cacheWrite missing"]);
    expect(differences({ "model.cost.cacheWrite": 6 })).toEqual(["model.cost.cacheWrite differs"]);
    expect(differences({ "price.cache_write": 5 })).toEqual(["price.cache_write guessed"]);
  });
});

describe("providers.dev's expectation: what each account adds", () => {
  const index = indexOf([made("fx-a", "m", { input: 8, output: 40, read: 0.2, write: 10, write1h: 16 })]);

  it("{} adds nothing, a cache.retention fills an absent hint, null leaves the write and the lifetime unknown", () => {
    const plain = expectedOf(index, gateway(account("fx-a/m", {})), request());
    expect([plain.price, plain.lifetime_s]).toEqual([[8, 40, 0.2, 10], 300]);
    const long = expectedOf(index, gateway(account("fx-a/m", { "cache.retention": "1h" })), request());
    expect([long.price, long.lifetime_s]).toEqual([[8, 40, 0.2, 16], 3000]);
    const unknown = expectedOf(index, gateway(account("fx-a/m", null)), request());
    expect([unknown.price, unknown.lifetime_s]).toEqual([[8, 40, 0.2, null], null]);
  });

  it("measures a lifetime through the gateway on a gateway's route and as published on Pi's own provider", () => {
    const direct = indexOf([made("fx-a", "m", { input: 8, output: 40, write1h: 16 }, { variants: ["pm"] })], [{ pi_provider: "pp", api_key: null, login: ["fx-a"] }]);
    expect(expectedOf(direct, { kind: "pi_login", pi_provider: "pp", pi_model: "pm" }, request({ lifetime: "1h" })).lifetime_s).toBe(3600);
    expect(expectedOf(index, gateway(account("fx-a/m")), request({ lifetime: "1h" })).lifetime_s).toBe(3000);
  });

  it("lets a preserved Claude block decide on the Messages API, over the account's adds", () => {
    const block = { ttl: "5m" as const, preserved: true, eligible: true, client_default: null };
    for (const adds of [null, { "cache.retention": "1h" }]) {
      const expected = expectedOf(index, gateway(account("fx-a/m", adds)), request({ lifetime: "5m", claude_block: block }));
      expect([expected.price, expected.lifetime_s]).toEqual([[8, 40, 0.2, 10], 300]);
    }
  });

  it("ranks one entry on two accounts by its write: unknown first, else the dearer", () => {
    const mixed = expectedOf(index, gateway(account("fx-a/m", { "cache.retention": "1h" }), account("fx-a/m", null)), request());
    expect([mixed.shape, mixed.price, mixed.lifetime_s]).toEqual(["several", [8, 40, 0.2, null], null]);
    const both = expectedOf(index, gateway(account("fx-a/m", {}), account("fx-a/m", { "cache.retention": "1h" })), request());
    expect([both.price, both.lifetime_s]).toEqual([[8, 40, 0.2, 16], 300]);
  });

  it("names the long cache option only where every reading supports it for the API and it lasts longer", () => {
    const two = indexOf([made("fx-a", "m", { input: 1, output: 1 }), made("fx-b", "m", { input: 1, output: 1 }, { noLongControl: true })]);
    expect(expectedOf(two, gateway(account("fx-a/m")), request()).long_retention).toBe("1h");
    expect(expectedOf(two, gateway(account("fx-a/m")), request({ api: "chat-completions" })).long_retention).toBeNull();
    expect(expectedOf(two, gateway(account("fx-a/m"), account("fx-b/m")), request()).long_retention).toBeNull();
  });
});

describe("providers.dev's expectation: the long cache option only where it lasts longer (pi-cache-keeper's choice)", () => {
  /** A profile's lifetime: as published (`rely_on_s`, null where unknown) and, where measured, the gateway's own. */
  type Lifetime = { published: number | null; gateway?: number };
  const PRICED: Card = { input: 8, output: 40, read: 0.2, write: 10, write1h: 16 };

  /** fx-<name>/m with these short (5m) and long (1h) lifetimes, on Pi's own provider too. */
  function lasting(name: string, short: Lifetime, long: Lifetime, card: Card = PRICED): ScopedReading {
    const one = made(`fx-${name}`, "m", card, { variants: ["pm"] });
    for (const [id, lifetime] of [["5m", short], ["1h", long]] as const) {
      one.reading.cache!.profiles![id] = {
        ...(lifetime.published !== null ? { rely_on_s: lifetime.published } : {}),
        ...(lifetime.gateway !== undefined ? { through: { [GATEWAY_CLIENT]: { rely_on_s: lifetime.gateway } } } : {}),
      };
    }
    return one;
  }

  /** The long option one reading gives on a gateway's route and on Pi's own provider, in that order. */
  function longOf(short: Lifetime, long: Lifetime): Array<string | null> {
    const index = indexOf([lasting("a", short, long)], [{ pi_provider: "pp", api_key: null, login: ["fx-a"] }]);
    const routes: PiRoute[] = [gateway(account("fx-a/m")), { kind: "pi_login", pi_provider: "pp", pi_model: "pm" }];
    return routes.map((route) => expectedOf(index, route, request()).long_retention);
  }

  it("names it where the long lifetime is greater", () => {
    expect(longOf({ published: 300 }, { published: 3600 })).toEqual(["1h", "1h"]);
    expect(longOf({ published: 300 }, { published: 301 })).toEqual(["1h", "1h"]);
  });

  it("names none where the long lifetime is the same or shorter: a published long option alone lasts no longer", () => {
    expect(longOf({ published: 300 }, { published: 300 })).toEqual([null, null]);
    expect(longOf({ published: 300 }, { published: 200 })).toEqual([null, null]);
    expect(longOf({ published: 0 }, { published: 0 })).toEqual([null, null]);
  });

  it("names none where the short or the long lifetime is unknown, or both are (Meta's readings)", () => {
    expect(longOf({ published: null }, { published: 3600 })).toEqual([null, null]);
    expect(longOf({ published: 300 }, { published: null })).toEqual([null, null]);
    expect(longOf({ published: null }, { published: null })).toEqual([null, null]);
  });

  it("compares the gateway's own lifetimes on a gateway's route, 0 included, and the published ones on Pi's own provider", () => {
    expect(longOf({ published: 300 }, { published: 3600, gateway: 300 })).toEqual([null, "1h"]);
    expect(longOf({ published: 300 }, { published: 300, gateway: 3000 })).toEqual(["1h", null]);
    expect(longOf({ published: 300, gateway: 4000 }, { published: 3600 })).toEqual([null, "1h"]);
    expect(longOf({ published: 300 }, { published: null, gateway: 3000 })).toEqual(["1h", null]);
    // 0 through the gateway is a lifetime: it is compared, never replaced by the published one.
    expect(longOf({ published: 300 }, { published: 3600, gateway: 0 })).toEqual([null, "1h"]);
    expect(longOf({ published: 300, gateway: 0 }, { published: 200 })).toEqual(["1h", null]);
    expect(longOf({ published: null, gateway: 0 }, { published: 3600 })).toEqual(["1h", null]);
  });

  it("names none where one of several readings gains nothing, and the option all name where each gains", () => {
    const index = indexOf([lasting("a", { published: 300 }, { published: 3600 }), lasting("b", { published: 300 }, { published: 300 }), lasting("c", { published: 600 }, { published: 7200 })]);
    expect(expectedOf(index, gateway(account("fx-a/m"), account("fx-b/m")), request()).long_retention).toBeNull();
    expect(expectedOf(index, gateway(account("fx-a/m"), account("fx-c/m")), request()).long_retention).toBe("1h");
  });

  it("tells an option not offered from a price that is unknown", () => {
    const asked = (reading: ScopedReading) => expectedOf(indexOf([reading]), gateway(account("fx-a/m")), request({ lifetime: "1h" }));
    // No gain: no option, while the price, the long write included, and the lifetime stay known.
    const none = asked(lasting("a", { published: 300 }, { published: 300 }));
    expect([none.shape, none.long_retention, none.price, none.lifetime_s]).toEqual(["sole", null, [8, 40, 0.2, 16], 300]);
    // A gain with unknown prices: the option is named, the prices stay unknown.
    const unpriced = asked(lasting("a", { published: 300 }, { published: 3600 }, { ...PRICED, input: null, write1h: null }));
    expect([unpriced.shape, unpriced.long_retention, unpriced.price, unpriced.lifetime_s]).toEqual(["sole", "1h", [null, 40, 0.2, null], 3600]);
  });
});

describe("providers.dev's expectation: the request and Pi's registration", () => {
  it("states every fact, leaving out only those that are null", () => {
    expect(factsOf(request({ api: null, region: null }))).toEqual({ at: AT, batch: false, input_tokens: 0, service_tier: "standard", cache_hint: "none" });
    expect(factsOf(request({ lifetime: "1h", request_option: "cache:implicit" }))).toEqual({ at: AT, batch: false, input_tokens: 0, service_tier: "standard", cache_hint: "1h", api: "messages", region: "global", request_option: "cache:implicit" });
  });

  it("asks for the API all candidates recommend and the implicit cache only where every candidate is Alibaba's", () => {
    const index = indexOf([made("alibaba", "m", { input: 1, output: 1 }), made("alibaba-cn", "m", { input: 1, output: 1 }), made("fx-a", "m", { input: 1, output: 1 })]);
    const situation = { at: AT, input_tokens: 0, service_tier: null, lifetime: null };
    const on = { region: "global", alibabaImplicitCache: true };
    expect(requestOf(index, gateway(account("alibaba/m"), account("alibaba-cn/m")), situation, on)).toMatchObject({ api: "messages", region: "global", request_option: "cache:implicit", service_tier: "standard" });
    expect(requestOf(index, gateway(account("alibaba/m"), account("fx-a/m")), situation, on).request_option).toBeNull();
    expect(requestOf(index, gateway(account("alibaba/m")), situation, { region: null, alibabaImplicitCache: false })).toMatchObject({ region: null, request_option: null });
    expect(requestOf(index, gateway(account("alibaba/m")), { ...situation, api: "chat-completions" }, on).api).toBe("chat-completions");
  });

  it("registers Pi's levels only and its kinds of input, none where the levels are unknown", () => {
    expect(piProjection({ reasoning_levels: ["none", "low", "ultra", "max"], input_kinds: ["text", "image", "pdf"] })).toEqual({ levels: ["none", "low", "max"], input: ["text", "image"] });
    expect(piProjection({ reasoning_levels: null, input_kinds: null })).toEqual({ levels: [], input: ["text"] });
  });
});

const gatewayCase = (id: string, label = "base"): PiCase => ({ id, group: "provimux_login", label, route: gateway(account("fx-a/m")), request: request() });
const directCase = (id: string, label = "base"): PiCase => ({ id, group: "pi_key", label, route: { kind: "pi_key", pi_provider: "pp", pi_model: "pm" }, request: request() });
const cellsOf = (column: "pi_provimux" | "pi_cache_keeper", value: Cells[string] = null): Cells => Object.fromEntries(COLUMN_FIELDS[column].map((field) => [field, value]));

describe("a column's values: exactly its fields, each a value", () => {
  it("refuses a case twice and a route id in two groups", () => {
    expect(() => assertUniqueCases([gatewayCase("r"), gatewayCase("r")])).toThrow(SetupError);
    expect(() => assertUniqueCases([gatewayCase("r"), directCase("r", "other")])).toThrow(/in two groups/);
    expect(() => assertUniqueCases([gatewayCase("r"), gatewayCase("r", "at 2027-01-12T00:00:00Z")])).not.toThrow();
  });

  it("takes null, numbers, strings and lists of strings as values, nothing else", () => {
    for (const value of [null, 0, 1.5, "x", [], ["a"]]) expect(isCell(value)).toBe(true);
    for (const value of [undefined, Number.NaN, Number.POSITIVE_INFINITY, {}, [1], true]) expect(isCell(value)).toBe(false);
  });

  it("names a missing field, a field the column has none of and a value that is not one", () => {
    const { window: _, ...missing } = cellsOf("pi_cache_keeper");
    expect(() => checkCells("pi_cache_keeper", missing, "here")).toThrow("here: pi_cache_keeper gave no window");
    expect(() => checkCells("pi_cache_keeper", { ...cellsOf("pi_cache_keeper"), extra: 1 }, "here")).toThrow("fields it has none of (extra)");
    expect(() => checkCells("pi_provimux", { ...cellsOf("pi_provimux"), "model.contextWindow": Number.NaN }, "here")).toThrow("model.contextWindow is not a value");
    expect(() => checkCells("pi_provimux", null, "here")).toThrow("gave no values");
  });

  it("reads one result per case in order, a column only on the routes it reads", () => {
    const cases = [gatewayCase("g"), directCase("d")];
    const good = { results: [{ key: "provimux_login · g · base", pi_provimux: cellsOf("pi_provimux"), pi_cache_keeper: cellsOf("pi_cache_keeper") }, { key: "pi_key · d · base", pi_provimux: null, pi_cache_keeper: cellsOf("pi_cache_keeper") }] };
    expect(readResults(cases, good).map((one) => one.pi_provimux === null)).toEqual([false, true]);
    expect(() => readResults(cases, {})).toThrow("wrote no results");
    expect(() => readResults(cases, { results: good.results.slice(0, 1) })).toThrow("gave 1 results for 2 cases");
    expect(() => readResults(cases, { results: [...good.results].reverse() })).toThrow(/not of the case/);
    expect(() => readResults(cases, { results: [good.results[0], { ...good.results[1], pi_provimux: cellsOf("pi_provimux") }] })).toThrow("a route it does not read");
    expect(() => readResults(cases, { results: [{ ...good.results[0], pi_provimux: null }, good.results[1]] })).toThrow("pi_provimux gave no values");
  });
});

describe("comparing a column with providers.dev", () => {
  const expected = { entries: ["fx-a/m"], shape: "sole" as const, candidates: 1, access: "subscription", price: [null, 15, 0, null] as const, model_cache_write: null, window: 100_000, max_output: null, lifetime_s: 300, long_retention: null, reasoning_levels: [] as string[], input_kinds: ["text"] };

  it("counts 0 as unknown only in the six numbers of pi-provimux's Pi model; null, [] and 0 stay apart elsewhere", () => {
    const want = expectedCells("pi_provimux", expected);
    expect(Object.keys(want).sort()).toEqual([...COLUMN_FIELDS.pi_provimux].sort());
    const got = { ...want, "model.cost.input": 0, "model.cost.cacheWrite": 0, "model.maxTokens": 0 };
    expect(differencesOf("pi_provimux", want, got)).toEqual([]);
    const wrong = { ...want, "price.input": 0, "model.cost.output": 0, "price.cache_read": null, reasoning_levels: null, "model.thinkingLevelMap": ["low"] };
    expect(differencesOf("pi_provimux", want, wrong).map((one) => `${one.field} ${one.kind}`)).toEqual([
      "price.input guessed",
      "price.cache_read missing",
      "reasoning_levels missing",
      "model.cost.output missing",
      "model.thinkingLevelMap differs",
    ]);
    const keeper = expectedCells("pi_cache_keeper", expected);
    expect(Object.keys(keeper).sort()).toEqual([...COLUMN_FIELDS.pi_cache_keeper].sort());
    expect(differencesOf("pi_cache_keeper", keeper, { ...keeper, max_output: 0, "price.cache_read": null }).map((one) => `${one.field} ${one.kind}`)).toEqual(["price.cache_read missing", "max_output guessed"]);
  });

  it("names the entries a client read even where every price agrees", () => {
    const keeper = expectedCells("pi_cache_keeper", expected);
    expect(differencesOf("pi_cache_keeper", keeper, { ...keeper, entries: ["fx-b/m"] })).toEqual([{ field: "entries", kind: "differs", expected: ["fx-a/m"], got: ["fx-b/m"] }]);
  });

  it("fails a full run whose column compared no case, fewer cases than in scope, or no positive anchor", () => {
    const want = expectedCells("pi_cache_keeper", { ...expected, price: [3, 15, 0.3, 4] });
    const coverage = emptyCoverage("compared", 2);
    countCase(coverage, "pi_cache_keeper", { ...expected, price: [3, 15, 0.3, 4] }, want, want, []);
    expect(coverage).toMatchObject({ cases: 1, cells: 10, positive: 6, agreeing_positive: 6, shapes: { sole: 1 } });
    expect(coverageProblems("pi_cache_keeper", coverage, true)).toEqual(["1 of 2 cases compared"]);
    coverage.expected_cases = 1;
    expect(coverageProblems("pi_cache_keeper", coverage, true)).toEqual([]);
    const allUnknown = emptyCoverage("compared", 1);
    countCase(allUnknown, "pi_cache_keeper", expected, want, { ...want, "price.input": null, window: 7, lifetime_s: null }, differencesOf("pi_cache_keeper", want, { ...want, "price.input": null, window: 7, lifetime_s: null }));
    expect(coverageProblems("pi_cache_keeper", allUnknown, true)).toEqual(["no positive price.input agreed", "no positive window agreed", "no positive lifetime_s agreed"]);
    expect(coverageProblems("pi_cache_keeper", allUnknown, false)).toEqual([]);
    expect(coverageProblems("pi_provimux", emptyCoverage("compared", 0), true)).toContain("no case compared");
    expect(coverageProblems("pi_provimux", emptyCoverage("not run", 5), true)).toEqual([]);
  });
});

describe("calling the clients", () => {
  const dir = mkdtempSync(join(tmpdir(), "check-clients-pi-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("names the file of a missing or unloadable function", async () => {
    mkdirSync(join(dir, "k", "readings"), { recursive: true });
    mkdirSync(join(dir, "k", "src"), { recursive: true });
    writeFileSync(join(dir, "k", "readings", "index.ts"), "export const parseMeta = () => 1; export const parseProviderReadings = () => 1; export const createReadingsCatalog = () => 1;\n");
    writeFileSync(join(dir, "k", "src", "shown.ts"), "export const shownValuesRenamed = () => 1;\n");
    await expect(importClient(join(dir, "k"), CLIENT_MODULES.pi_cache_keeper)).rejects.toThrow(`${join(dir, "k", "src", "shown.ts")} exports no function shownValues`);
    await expect(importClient(join(dir, "none"), CLIENT_MODULES.pi_cache_keeper)).rejects.toThrow(/readings\/index\.ts cannot be imported/);
  });

  it("reads pi-cache-keeper with its modules in src/ as on main, or at the root as in its releases up to 0.18.0", async () => {
    // Each function answers the file it is in.
    const MODULES = [CLIENT_MODULES.pi_cache_keeper, MANAGEMENT_MODULES.pi_cache_keeper] as Record<string, readonly string[]>[];
    const checkout = (name: string, places: (file: string) => string[]) => {
      for (const file of new Set(MODULES.flatMap(Object.keys))) for (const place of places(file)) {
        const functions = new Set(MODULES.flatMap((modules) => modules[file] ?? []));
        mkdirSync(dirname(join(dir, name, place)), { recursive: true });
        writeFileSync(join(dir, name, place), [...functions].map((one) => `export const ${one} = () => ${JSON.stringify(place)};\n`).join(""));
      }
      return join(dir, name);
    };
    const atRoot = (file: string) => file.replace("src/", "");
    const main = checkout("main", (file) => [file]);
    const released = checkout("released", (file) => [atRoot(file)]);
    const both = checkout("both", (file) => [file, atRoot(file)]);
    for (const modules of MODULES) {
      const [inMain, inRelease, inBoth] = [await importClient(main, modules), await importClient(released, modules), await importClient(both, modules)];
      for (const [file, names] of Object.entries(modules)) for (const name of names) {
        expect([inMain[name]!(), inRelease[name]!(), inBoth[name]!()], name).toEqual([file, atRoot(file), file]);
      }
    }
    // In neither place: named where main has it.
    expect(clientFile(join(dir, "none"), "src/shown.ts")).toBe(join(dir, "none", "src", "shown.ts"));
    expect(clientFile(released, "readings/index.ts")).toBe(join(released, "readings", "index.ts"));
  });

  const snapshot: V3Snapshot = { contract_version: 3, dataset_version: "0123456789abcdef", generated_at: AT };
  const answers = (providers: string[], shards: string[]) => ({ meta: { directory: { providers } }, readings: shards.map((provider) => ({ provider })) }) as unknown as V3Answers;
  const client = (made: { snapshot: unknown; has?: (id: string) => boolean }) => ({
    parseMeta: (meta: unknown) => meta,
    parseProviderReadings: (shard: unknown) => shard,
    createReadingsCatalog: () => ({ snapshot: made.snapshot, hasProvider: made.has ?? (() => true) }),
  });

  it("builds each client's catalog with its own code, of the saved snapshot, with every provider", () => {
    expect(catalogOf("k", client({ snapshot }), answers(["b", "a"], ["a", "b"]), snapshot).snapshot).toEqual(snapshot);
    expect(() => catalogOf("k", client({ snapshot }), answers(["a", "b"], ["b", "a"]), snapshot)).toThrow("not one per directory provider");
    expect(() => catalogOf("k", client({ snapshot: { ...snapshot, generated_at: "2026-12-06T00:00:00.000Z" } }), answers(["a"], ["a"]), snapshot)).toThrow(/its catalog is of/);
    expect(() => catalogOf("k", client({ snapshot, has: (id) => id !== "b" }), answers(["a", "b"], ["a", "b"]), snapshot)).toThrow("its catalog holds no b (1 of 2 providers)");
    expect(() => catalogOf("k", { ...client({ snapshot }), parseMeta: () => { throw new Error("contract 2"); } }, answers(["a"], ["a"]), snapshot)).toThrow("refused the answers: contract 2");
  });

  const catalog = { snapshot, hasProvider: () => true };
  const shown = { entries: ["fx-a/m"], access: "subscription", price: { input: 8, output: 40, cache_read: 0.2, cache_write: null }, window: 100_000, max_output: 8_000, lifetime_s: 300, long_retention: { value: "1h", settings: [] } };

  it("gives Keeper the route and every stated fact, a null region as none, and reads its values as they are", () => {
    const seen: unknown[] = [];
    const one: PiCase = { ...gatewayCase("g"), route: gateway(account("fx-a/m", null, { billing_mode: "included" })), request: request({ region: null, api: null }) };
    const cells = keeperCells((...args: unknown[]) => (seen.push(args), shown), catalog, one);
    expect(cells).toEqual({ entries: ["fx-a/m"], access: "subscription", "price.input": 8, "price.output": 40, "price.cache_read": 0.2, "price.cache_write": null, window: 100_000, max_output: 8_000, lifetime_s: 300, long_retention: "1h" });
    const [, route, situation] = seen[0] as [unknown, { accounts: Array<Record<string, unknown>> }, Record<string, unknown>];
    expect(route.accounts[0]).toEqual({ access: "login", account: accountMarker(0), answered: ["fx-a/m"], expected: null, adds: null, billing_mode: "included" });
    expect(situation).toEqual({ input_tokens: 0, lifetime: null, service_tier: "standard", at: AT, region: null });
    expect(() => keeperCells(() => ({ ...shown, window: undefined }), catalog, one)).toThrow("window is undefined");
    expect(() => keeperCells(() => ({ ...shown, long_retention: "1h" }), catalog, one)).toThrow("long_retention is neither null nor an option");
  });

  const estimate = { entries: ["fx-a/m"], price: [8, 40, 0.2, null], input_window: 1_000_000, max_output: null, effort_levels: ["none", "high"], input_kinds: ["text"] };
  const baseCost = { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 0 };
  const step = { input: 16, output: 60, cacheRead: 0.4, cacheWrite: 0, inputTokensAbove: 200_000 };
  const model = { contextWindow: 1_000_000, maxTokens: 0, input: ["text"], reasoning: true, thinkingLevelMap: { off: "none", minimal: null, low: null, medium: null, high: "high" } };
  const pp = {
    parseAccountForecast: (forecast: unknown) => forecast,
    combineRoute: () => estimate,
    piCostOf: () => ({ ...baseCost, tiers: [step] }),
    toPiModel: (_model: unknown, _estimate: unknown, cost: unknown) => ({ ...model, cost }),
  };
  const at = (input_tokens: number): PiCase => ({ ...gatewayCase("g"), request: request({ input_tokens, lifetime: "1h" }) });
  const expectedPi = (levels: string[] | null, one = at(0)) => {
    const scoped = made("fx-a", "m", { input: 8, output: 40, read: 0.2 }, { levels, kinds: ["text"], window: 1_000_000, max_output: null });
    scoped.reading.price!.text!.unshift({ when: { context_tokens_gt: 200_000 }, value: { input: 16, output: 60, cache_read: 0.4, cache_write: { "1h": null } } });
    return expectedCells("pi_provimux", expectedOf(indexOf([scoped]), one.route, one.request));
  };

  it("uses the case's facts for the estimate and changes only the input size for registration", () => {
    const calls: unknown[][] = [];
    const one = at(200_000);
    const claudeBlock = { ttl: "1h" as const, preserved: true, eligible: true, client_default: null };
    one.request = request({ ...one.request, service_tier: "priority", request_option: "cache:explicit", claude_block: claudeBlock });
    const got = piProvimuxCells({
      ...pp,
      combineRoute: (...args) => (calls.push(args), estimate),
      piCostOf: (...args) => (calls.push(args), pp.piCostOf()),
    }, catalog, one);
    const facts = factsOf(one.request);
    const base = { facts: { ...facts, input_tokens: 0 }, claudeBlock };
    expect(calls.map((args) => args[2])).toEqual([{ facts, client: GATEWAY_CLIENT, claudeBlock }, { ...base, client: GATEWAY_CLIENT }, base]);
    for (const [, accounts] of calls) expect(accounts).toMatchObject([{ kind: "oauth", priority: 0, forecast: { gateway_protocol: 3, account: accountMarker(0), model: "m", answered: ["fx-a/m"], expected: null, adds: {}, billing_mode: null } }]);
    expect([got["model.cost.input"], got["model.maxTokens"], got["price.cache_write"], got["model.cost.cacheWrite"]]).toEqual([8, 0, null, 0]);
  });

  it("takes the highest threshold strictly below the request size in either order", () => {
    const higher = { input: 24, output: 90, cacheRead: 0.6, cacheWrite: 0, inputTokensAbove: 400_000 };
    for (const tiers of [[step, higher], [higher, step]]) {
      const client = { ...pp, piCostOf: () => ({ ...baseCost, tiers }) };
      expect([200_000, 200_001, 400_000, 400_001].map((size) => piProvimuxCells(client, catalog, at(size))["model.cost.input"])).toEqual([8, 16, 16, 24]);
    }
    const fromOne = { ...pp, piCostOf: () => ({ ...baseCost, tiers: [{ ...step, inputTokensAbove: 0 }] }) };
    expect([0, 1].map((size) => piProvimuxCells(fromOne, catalog, at(size))["model.cost.input"])).toEqual([8, 16]);
  });

  it("rejects a missing piCostOf result before toPiModel can supply its default", () => {
    let registered = false;
    const client = {
      ...pp,
      piCostOf: () => undefined,
      toPiModel: (_model: unknown, _estimate: unknown, cost: unknown = baseCost) => {
        registered = true;
        return { ...model, cost };
      },
    };
    expect(() => piProvimuxCells(client, catalog, at(0))).toThrow("piCostOf is not a cost");
    expect(registered).toBe(false);
  });

  it("detects lost tiers even when the estimate prices the request correctly and the model falls back to that estimate", () => {
    const priced = {
      ...pp,
      combineRoute: (_catalog: unknown, _accounts: unknown, options: unknown) =>
        (options as { facts: { input_tokens: number } }).facts.input_tokens > 200_000 ? { ...estimate, price: [16, 60, 0.4, null] } : estimate,
    };
    const flat = { ...priced, piCostOf: () => baseCost };
    const fallback = {
      ...priced,
      toPiModel: (_model: unknown, values: unknown) => {
        const [input, output, cacheRead] = (values as typeof estimate).price;
        return { ...model, cost: { input, output, cacheRead, cacheWrite: 0 } };
      },
    };
    const compare = (client: Parameters<typeof piProvimuxCells>[0], one: PiCase) =>
      differencesOf("pi_provimux", expectedPi(estimate.effort_levels, one), piProvimuxCells(client, catalog, one));
    expect(compare(priced, at(200_000))).toEqual([]);
    expect(compare(priced, at(200_001))).toEqual([]);
    for (const client of [flat, fallback]) {
      expect(compare(client, at(200_000))).toEqual([]);
      expect(compare(client, at(200_001))).toEqual([
        { field: "model.cost.input", kind: "differs", expected: 16, got: 8 },
        { field: "model.cost.output", kind: "differs", expected: 60, got: 40 },
        { field: "model.cost.cacheRead", kind: "differs", expected: 0.4, got: 0.2 },
      ]);
    }
  });

  it("checks both costs, including every unused tier", () => {
    for (const cost of [
      undefined, { ...baseCost, cacheRead: null }, { ...baseCost, tiers: null },
      { ...baseCost, tiers: [{ ...step, output: NaN }] },
      ...[undefined, NaN, Infinity, -1, 0.5].map((inputTokensAbove) => ({ ...baseCost, tiers: [{ ...step, inputTokensAbove }] })),
    ]) {
      expect(() => piProvimuxCells({ ...pp, piCostOf: () => cost, toPiModel: () => ({ ...model, cost: baseCost }) }, catalog, at(0))).toThrow("piCostOf");
      expect(() => piProvimuxCells({ ...pp, toPiModel: () => ({ ...model, cost }) }, catalog, at(0))).toThrow("model.cost");
    }
  });

  const registeredLevels = (effort_levels: string[] | null, reasoning: unknown, thinkingLevelMap?: unknown) => piProvimuxCells({
    ...pp,
    combineRoute: () => ({ ...estimate, effort_levels }),
    toPiModel: () => ({ ...model, cost: baseCost, reasoning, thinkingLevelMap }),
  }, catalog, at(0));

  it("keeps unknown, empty and explicit none separate when Pi offers only off", () => {
    for (const raw of [null, [], ["none"]]) {
      const got = registeredLevels(raw, false, raw?.length ? { off: "none" } : undefined);
      expect(got.reasoning_levels).toEqual(raw);
      expect(got["model.thinkingLevels"]).toEqual(["none"]);
      expect(got["model.thinkingLevelMap"]).toEqual(raw?.length ? ["off=none"] : []);
      expect(differencesOf("pi_provimux", expectedPi(raw), got)).toEqual([]);
    }
    const onlyOff = { minimal: null, low: null, medium: null, high: null };
    expect(differencesOf("pi_provimux", expectedPi(null), registeredLevels(null, true, onlyOff)).map((item) => item.field)).toEqual(["model.reasoning"]);
  });

  it("offers ordinary absent keys by default, excludes nulls and requires an explicit xhigh or max", () => {
    expect(registeredLevels(null, true)["model.thinkingLevels"]).toEqual(["none", "minimal", "low", "medium", "high"]);
    const levels = ["low", "high", "xhigh", "max"];
    const map = { minimal: null, low: "low", medium: null, high: "high", xhigh: "xhigh", max: "max" };
    const want = expectedPi(levels);
    const enabled = { ...map, off: null };
    expect(differencesOf("pi_provimux", want, registeredLevels(levels, true, enabled))).toEqual([]);
    expect(differencesOf("pi_provimux", want, registeredLevels(levels, true, map))).toEqual([
      { field: "model.thinkingLevels", kind: "differs", expected: levels, got: ["none", ...levels] },
    ]);
    expect(differencesOf("pi_provimux", want, registeredLevels(levels, false, enabled))).toEqual([
      { field: "model.reasoning", kind: "differs", expected: "true", got: "false" },
      { field: "model.thinkingLevels", kind: "differs", expected: levels, got: ["none"] },
    ]);
    expect(registeredLevels(levels, true, { ...enabled, xhigh: null, max: null })["model.thinkingLevels"]).toEqual(["low", "high"]);
    expect(registeredLevels(levels, true, { ...enabled, xhigh: null })["model.thinkingLevels"]).toEqual(["low", "high", "max"]);
    expect(registeredLevels(levels, true, { ...enabled, max: null })["model.thinkingLevels"]).toEqual(["low", "high", "xhigh"]);
  });

  it("compares the bindings even when the same keys and values are present", () => {
    const levels = ["none", "high"];
    const want = expectedPi(levels);
    expect(differencesOf("pi_provimux", want, registeredLevels(levels, true, model.thinkingLevelMap))).toEqual([]);
    for (const map of [{ off: "high", high: "none" }, { off: "off", high: "high" }]) {
      const got = registeredLevels(levels, true, { ...model.thinkingLevelMap, ...map });
      expect(differencesOf("pi_provimux", want, got).map((item) => item.field)).toEqual(["model.thinkingLevelMap"]);
    }
  });

  it("refuses a missing or malformed flag, map, or estimate and a direct route", () => {
    for (const flag of [undefined, null, "true", 0]) expect(() => registeredLevels(null, flag)).toThrow("model.reasoning");
    for (const map of [null, [], new Map(), { low: false }, { low: "" }]) expect(() => registeredLevels(null, false, map)).toThrow("model.thinkingLevelMap");
    expect(() => piProvimuxCells({ ...pp, combineRoute: () => ({ ...estimate, price: [8, 40] }) }, catalog, at(0))).toThrow("combineRoute gave no price of four rates");
    expect(() => piProvimuxCells({ ...pp, combineRoute: () => ({ ...estimate, effort_levels: undefined }) }, catalog, at(0))).toThrow("combineRoute effort_levels is undefined");
    expect(() => piProvimuxCells(pp, catalog, directCase("d"))).toThrow("reads a gateway's routes only");
  });
});

describe("what the report says ran", () => {
  const coverage = (state: "compared" | "not run" | "no case in scope", problems: string[] = []) => ({ ...emptyCoverage(state, 4), ...(state === "compared" ? { cases: 4, cells: 40, positive: 9, agreeing_positive: 9, shapes: { sole: 3, several: 1, listing: 0, none: 0, unknown: 0 } } : {}), problems });
  const synthetic = { cases: 4, region: { global: 4 }, request_option: { none: 3, "cache:implicit": 1 }, api: { messages: 4 }, billing_mode_stated: 0, gateway_accounts: 2, claude_block: 0 };
  const reportOf = (pi: PiHeader): Report => ({
    header: { api_version: "3.0.0", contract_version: 3, dataset_version: "0123456789abcdef", generated_at: AT, provimux: "saved answer", gateway: { state: "not read", reason: "metadata only", protocol: null, source: null, served_sha256: null, rows: null, unrouted: null }, pi_provimux: "c4c5262", pi_cache_keeper: "aa0c17b", examples_sha256: { site: "a".repeat(64), provimux: null, pi_provimux: null, pi_cache_keeper: null }, adds_null: null, run_at: AT, pi },
    table: Object.fromEntries(GROUPS.map((group) => [group, { routes: 1, cases: 1, columns: { provimux: null, pi_provimux: group.startsWith("pi_") ? null : 0, pi_cache_keeper: 0 } }])) as Report["table"],
    counts: emptyCounts(),
    unreached_subscription_entries: [],
    differences: [],
    notes: [],
  });

  it("states each column's coverage, the facts it was given and the cases at a later price", () => {
    const text = reportText(reportOf({ scope: null, columns: { pi_provimux: coverage("compared"), pi_cache_keeper: coverage("compared", ["no positive window agreed"]) }, synthetic, tracked: [{ label: "at 2027-01-12T00:00:00Z", cases: 2, failing: { pi_provimux: 0, pi_cache_keeper: 1 } }], catalogs: { pi_provimux: { snapshot: { contract_version: 3, dataset_version: "0123456789abcdef", generated_at: AT }, providers: 3 }, pi_cache_keeper: { snapshot: { contract_version: 3, dataset_version: "0123456789abcdef", generated_at: AT }, providers: 3 } } }), new Map());
    expect(text).toContain("pi-provimux     compared: 4 of 4 cases · 40 cells · 9 of 9 positive values agree · candidates listing 0, none 0, several 1, sole 3, unknown 0 · its catalog of dataset 0123456789abcdef");
    expect(text).toContain("FAILS, coverage: no positive window agreed");
    expect(text).toContain("request_option cache:implicit 1, none 3");
    expect(text).toContain("tracked         at 2027-01-12T00:00:00Z: 2 cases · failing pi-provimux 0 · pi-cache-keeper 1");
  });

  it("shows a column --header-only did not run as unread, and one --only gave no case as such", () => {
    const notRun = reportText(reportOf({ scope: null, columns: { pi_provimux: coverage("not run"), pi_cache_keeper: coverage("not run") }, synthetic, tracked: [], catalogs: null }), new Map());
    expect(notRun).toContain("pi-provimux     not run (--header-only): 4 cases in scope, none compared");
    expect(notRun.split("\n").find((line) => line.startsWith("no entry"))).toMatch(/unread\s+unread$/);
    const none = reportText(reportOf({ scope: "amazon-bedrock", columns: { pi_provimux: coverage("no case in scope"), pi_cache_keeper: coverage("compared") }, synthetic, tracked: [], catalogs: null }), new Map());
    expect(none).toContain("pi-provimux     no case in scope (--only amazon-bedrock): no selected route is one it reads");
    expect(none.split("\n").find((line) => line.startsWith("no entry"))).toMatch(/no case\s+0$/);
  });
});
