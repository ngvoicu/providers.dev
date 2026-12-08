// Reading the data as a client: the guide's five steps over the readings (src/core/openapi.ts, section `reading`), the
// steps as the site's code (src/core/reading.ts), and the worked examples of version 4 (public/reading-examples.json,
// served at /reading-examples.json), every client's conformance test. While the reference reader and its examples of
// version 1 are kept (tests/fixtures/reading-examples-v1.json), the same ids give the same values in both, but one,
// asserted: the kinds of r8-a-name-on-two-accounts (CHANGED_FROM_V1); version 4 adds the two effort values to each.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PiProviderSchema, ProviderReadingsSchema } from "../src/core/contract.ts";
import { API_VERSION, openapi } from "../src/core/openapi.ts";
import { heldOf, readFromReadings, type Route, type Situation, type Values } from "../src/core/reading.ts";
import type { ProviderReadings } from "../src/core/readings.ts";
import { ROOT } from "./helpers.ts";

interface Example { id: string; steps: number[]; says: string; route: Route; situation: Situation; values: Values }
interface ExamplesFile {
  about: string;
  version: number;
  api: string;
  shapes: Record<string, string>;
  dataset: { meta: { dataset_version: string; generated_at: string }; readings: ProviderReadings[]; pi_providers: unknown[] };
  examples: Example[];
}

const EXAMPLES = join(ROOT, "tests", "fixtures", "reading-examples-v4.json");
const file = JSON.parse(readFileSync(EXAMPLES, "utf8")) as ExamplesFile;
const v1 = JSON.parse(readFileSync(join(ROOT, "tests", "fixtures", "reading-examples-v1.json"), "utf8")) as { version: number; examples: Array<{ id: string; values: Values }> };
const held = heldOf(file.dataset.meta.generated_at, file.dataset.readings, file.dataset.pi_providers);
const guide = openapi()["x-guide"] as Array<{ id: string; title: string; paragraphs: string[] }>;
const text = (id: string) => guide.find((one) => one.id === id)!.paragraphs.join("\n");

/** The sentences both clients carry word for word. */
const R5 = "Where the gateway states that what it adds is unknown (`adds` null), the value the request carries is unknown: no lifetime and no write price, whatever the client sent.";
const R8 = "When two accounts name the same entry, an unknown write price ranks as the dearest (never priced at the known one).";
/** Step 5 since 1.27.2 (version 3): the two lists, item by item; the service tiers not. */
const LISTS = [
  "The kinds of input and the reasoning levels are lists, read item by item: an item is stated where every one of them lists it, in the order the first lists them, so thinking can be turned off (none) only where every one of them lists none.",
  "Where one of them states no list, or they have no item in common, the list is unknown; where every one of them states an empty list, it is empty.",
  "The order of the items never makes a list unknown: the same items in another order are those items, in the first one's order.",
  "The first is the first in step 1's order: Pi's providers in the order /api/v1/pi-providers lists them; a gateway's accounts in the order it tries them, and within an account the entries its answers named, newest first, each once.",
  "The order of the kinds of input carries no meaning, and a client must not depend on it.",
  "The service tiers are not part of this item-by-item reading: a request's tier is priced from the whole row above, as before.",
];
/** Version 4 (1.28.0): the effort of a request's format, and of several readings. */
const EFFORT_EXAMPLES = ["effort-the-format-has-its-own", "effort-a-format-with-no-item", "r8-effort-the-one-they-all-state", "r8-effort-one-states-none"];
/** Step 5's sentence of the effort, in the guide, the site's code and the reference reader alike. */
const EFFORT_STEP5 = "Whether the effort may change mid-conversation and the default effort are no lists: each is the one they all state, and unknown where two differ or one of them states none.";
/** The values as versions 1 to 3 had them: without the two values version 4 adds. */
const before4 = (values: Values | undefined): Omit<Values, "effort_updates" | "default_effort"> | undefined => {
  if (!values) return values;
  const { effort_updates: _updates, default_effort: _default, ...rest } = values;
  return rest;
};
const LIST_EXAMPLES = ["r8-kinds-item-by-item", "r8-levels-item-by-item", "r8-a-list-not-stated", "r8-no-item-in-common", "r8-same-items-other-order", "r8-empty-beside-not-stated", "r8-only-none-in-common", "r8-same-ref-twice-in-one-account", "r8-order-of-pi-providers"];
/** The one value of the archived version 1 that the rule of version 3 changes. */
const CHANGED_FROM_V1 = { id: "r8-a-name-on-two-accounts", field: "input_kinds", was: null, now: ["text"] } as const;
const summaries = JSON.parse(readFileSync(join(ROOT, "tests", "fixtures", "reading-examples-summaries.json"), "utf8")) as { version: number; examples: Array<{ id: string; values: Values }> };
const NEXT_REQUEST = "An answer's own report of its cache writes by lifetime prices that answer's writes, but says nothing about the next request.";
const BEFORE_FIRST = "A reading keeps no past periods: an instant before the first period is unknown, not the first period's price.";

describe("the worked examples, version 4", () => {
  for (const example of file.examples) {
    it(`${example.id}: ${example.says}`, () => {
      expect(readFromReadings(held, example.route, example.situation)).toEqual(example.values);
    });
  }

  it("is version 4 of this API, over readings of the contract's shape and Pi's providers cut to its keys", () => {
    expect(file.version).toBe(4);
    expect(file.api).toBe(API_VERSION);
    expect(Object.keys(file.dataset).sort()).toEqual(["meta", "pi_providers", "readings"]);
    for (const one of file.dataset.readings) expect(ProviderReadingsSchema.safeParse(one).error, one.provider).toBeUndefined();
    const piKeys = new Set(Object.keys(PiProviderSchema.shape));
    for (const one of file.dataset.pi_providers as Array<Record<string, unknown>>) for (const key of Object.keys(one)) expect(piKeys.has(key), `pi-providers key ${key}`).toBe(true);
  });

  it("every step has an example, every example names the steps it shows, and the ids are unique", () => {
    for (const step of [1, 2, 3, 4, 5]) expect(file.examples.some((one) => one.steps.includes(step)), `step ${step}`).toBe(true);
    for (const one of file.examples) expect(one.steps.length > 0 && one.steps.every((step) => [1, 2, 3, 4, 5].includes(step)), one.id).toBe(true);
    expect(new Set(file.examples.map((one) => one.id)).size).toBe(file.examples.length);
  });

  it("has the examples of version 1 with the same values but one, the instant before the first period, the nine of the lists and the four of the effort", () => {
    expect(v1.version).toBe(1);
    const byId = new Map(file.examples.map((one) => [one.id, one]));
    for (const old of v1.examples) {
      const now = before4(byId.get(old.id)?.values);
      if (old.id !== CHANGED_FROM_V1.id) expect(now, old.id).toEqual(old.values);
      else {
        // The one exception, asserted: version 1 read the kinds whole (unknown), version 3 item by item (text).
        expect(old.values[CHANGED_FROM_V1.field]).toEqual(CHANGED_FROM_V1.was);
        expect(now?.[CHANGED_FROM_V1.field]).toEqual(CHANGED_FROM_V1.now);
        expect({ ...now, [CHANGED_FROM_V1.field]: null }).toEqual({ ...old.values, [CHANGED_FROM_V1.field]: null });
      }
    }
    expect(file.examples.map((one) => one.id).filter((id) => !v1.examples.some((old) => old.id === id))).toEqual([...LIST_EXAMPLES, "step3-before-the-first-period", ...EFFORT_EXAMPLES]);
  });

  it("against version 2, the one example it added to version 1 keeps the values version 2 gave", () => {
    // Version 2 (API 1.25.1 to 1.27.1) is version 1's examples, asserted above, and this one; its values as served then.
    const VERSION_2 = {"entries": ["acme/acme-large"], "access": "api", "billing": "per_use", "price_from": null, "price": {"input": null, "output": null, "cache_read": null, "cache_write": null}, "window": 400000, "max_output": 64000, "lifetime_s": 300, "long_retention": {"value": "1h"}, "reasoning_levels": ["low", "medium", "high"], "input_kinds": ["text", "image"], "from_listing": []};
    expect(before4(file.examples.find((one) => one.id === "step3-before-the-first-period")?.values)).toEqual(VERSION_2);
  });

  it("the summaries reader's examples of version 4 give the same values under every id they share with this file", () => {
    expect(summaries.version).toBe(4);
    const byId = new Map(file.examples.map((one) => [one.id, one]));
    const shared = summaries.examples.filter((one) => byId.has(one.id));
    for (const one of shared) expect(one.values, one.id).toEqual(byId.get(one.id)!.values);
    expect(summaries.examples.map((one) => one.id)).toEqual([...v1.examples.map((one) => one.id), ...LIST_EXAMPLES, ...EFFORT_EXAMPLES]);
    expect(shared.length).toBe(summaries.examples.length);
  });

  it("step 5 reads the two lists item by item: each case has its example, and one example of version 2 changed", () => {
    const values = (id: string) => file.examples.find((one) => one.id === id)!.values;
    for (const id of LIST_EXAMPLES) expect(file.examples.find((one) => one.id === id)?.steps, id).toEqual([1, 5]);
    // text, image against text, image, pdf; the levels of a login (low to max) against an API (none to max).
    expect(values("r8-kinds-item-by-item").input_kinds).toEqual(["text", "image"]);
    expect(values("r8-kinds-item-by-item").reasoning_levels).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(values("r8-levels-item-by-item").reasoning_levels).toEqual(["low", "medium", "high", "xhigh", "max"]);
    // One states no list; no item in common; every one states none.
    expect([values("r8-a-list-not-stated").input_kinds, values("r8-a-list-not-stated").reasoning_levels]).toEqual([null, null]);
    expect([values("r8-no-item-in-common").input_kinds, values("r8-no-item-in-common").reasoning_levels]).toEqual([null, []]);
    // The same items in another order: those items, in the first one's order (version 2 gave unknown).
    expect([values("r8-same-items-other-order").input_kinds, values("r8-same-items-other-order").reasoning_levels]).toEqual([["text", "image"], ["low", "medium", "high"]]);
    // An empty list beside a list not stated; only none in common; one ref twice in one account; Pi's providers' order.
    expect([values("r8-empty-beside-not-stated").input_kinds, values("r8-empty-beside-not-stated").reasoning_levels]).toEqual([null, null]);
    expect([values("r8-only-none-in-common").input_kinds, values("r8-only-none-in-common").reasoning_levels]).toEqual([["text"], ["none"]]);
    expect(values("r8-same-ref-twice-in-one-account").entries).toEqual(["acme/acme-sight"]);
    expect([values("r8-same-ref-twice-in-one-account").input_kinds, values("r8-same-ref-twice-in-one-account").reasoning_levels]).toEqual([["image", "text"], ["high", "low", "medium"]]);
    expect(values("r8-order-of-pi-providers").entries).toEqual(["acme-plan/acme-sight", "acme/acme-sight"]);
    expect([values("r8-order-of-pi-providers").input_kinds, values("r8-order-of-pi-providers").reasoning_levels]).toEqual([["text", "image"], ["low", "medium", "high"]]);
    // Version 2 gave unknown kinds here: text, image against text.
    expect(values("r8-a-name-on-two-accounts").input_kinds).toEqual(["text"]);
    expect(values("r8-a-name-on-two-accounts").reasoning_levels).toBeNull();
    // Whole values stay whole: access and the long option are still unknown where they differ.
    expect([values("r8-kinds-item-by-item").access, values("r8-kinds-item-by-item").long_retention]).toEqual([null, null]);
  });

  it("the effort: the item of the request's format, else the reading's own; several readings, the one they all state", () => {
    const values = (id: string) => file.examples.find((one) => one.id === id)!.values;
    const effort = (id: string) => [values(id).effort_updates, values(id).default_effort];
    for (const id of EFFORT_EXAMPLES) expect(file.examples.find((one) => one.id === id)?.steps, id).toEqual(id.startsWith("r8-") ? [1, 5] : [1]);
    // acme/acme-vision: false and medium, its Responses API true and medium.
    expect(effort("effort-the-format-has-its-own")).toEqual([true, "medium"]);
    expect(effort("effort-a-format-with-no-item")).toEqual([false, "medium"]);
    const example = file.examples.find((one) => one.id === "effort-a-format-with-no-item")!;
    expect([readFromReadings(held, example.route, { ...example.situation, api: null }).effort_updates, readFromReadings(held, example.route, { ...example.situation, api: undefined }).effort_updates]).toEqual([false, false]);
    // Two that state the same; one that states no default beside one that does.
    expect(effort("r8-effort-the-one-they-all-state")).toEqual([true, "high"]);
    expect(effort("r8-effort-one-states-none")).toEqual([true, null]);
    // In another format the key's switch is its own false beside the login's true: unknown.
    const two = file.examples.find((one) => one.id === "r8-effort-one-states-none")!;
    expect(readFromReadings(held, two.route, { ...two.situation, api: null }).effort_updates).toBeNull();
    // A listed model and an account that names nothing state neither.
    expect(effort("r2-gateway-names-no-entry")).toEqual([null, null]);
    // Real values of 3 December 2026: the Claude login's default and no switch; the Codex login's switch and no default.
    expect(effort("r5-claude-login-adds-unknown")).toEqual([null, "medium"]);
    expect(effort("r5-codex-login-adds-nothing")).toEqual([true, null]);
  });

  it("the order of the items is the first reading's, and none stays only where every one lists it", () => {
    const route = (refs: string[]): Route => ({ kind: "provimux", model: "acme-vision", accounts: refs.map((ref) => ({ access: "key" as const, answered: [ref], expected: null, adds: {} })) });
    const situation = file.examples[0]!.situation;
    expect(readFromReadings(held, route(["acme/acme-vision", "acme/acme-vision"]), situation).reasoning_levels).toEqual(["none", "low", "medium", "high", "xhigh", "max"]);
    expect(readFromReadings(held, route(["acme/acme-vision", "acme-plan/acme-vision"]), situation).input_kinds).toEqual(["text", "image"]);
    expect(readFromReadings(held, route(["acme-plan/acme-vision", "acme/acme-vision"]), situation).reasoning_levels).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });

  it("before the first period the price is unknown, from generated_at on the first period's", () => {
    const before = file.examples.find((one) => one.id === "step3-before-the-first-period")!;
    expect(Date.parse(before.situation.at)).toBeLessThan(Date.parse(file.dataset.meta.generated_at));
    expect(before.values.price).toEqual({ input: null, output: null, cache_read: null, cache_write: null });
    const at = readFromReadings(held, before.route, { ...before.situation, at: file.dataset.meta.generated_at });
    expect(at.price.input).toBe(2);
    // An introductory first period is no different: before generated_at, unknown.
    const flash = file.examples.find((one) => one.id === "r4-introductory-before-list-from")!;
    expect(readFromReadings(held, flash.route, { ...flash.situation, at: "2026-12-01T05:59:59.999Z" }).price.input).toBeNull();
  });

  it("the client never changes the answers it reads", () => {
    const before = JSON.stringify(file.dataset);
    for (const one of file.examples) readFromReadings(held, one.route, one.situation);
    expect(JSON.stringify(file.dataset)).toBe(before);
  });
});

describe("the five steps in the API guide", () => {
  const section = guide.find((one) => one.id === "reading")!;

  it("has the section, each step once in order, the examples file and no package", () => {
    expect(section.title).toBe("Reading the data as a client");
    const starts = ["1. Which reading.", "2. Which price row.", "3. Which period holds the instant.", "4. Which lifetime value.", "5. Several readings (R8)"];
    const at = starts.map((start) => section.paragraphs.findIndex((one) => one.startsWith(start)));
    expect(at.every((one) => one >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    for (const rule of ["R1.", "R2.", "R3.", "R4.", "R5.", "R6.", "R7."]) expect(text("reading")).not.toContain(rule);
    expect(text("reading")).toContain("https://providers.dev/reading-examples.json, version 4");
    expect(text("reading")).not.toContain("npm package");
  });

  it("R5 and R8 keep the words both clients carry, in the guide and in the site's code", () => {
    const code = readFileSync(join(ROOT, "src", "core", "reading.ts"), "utf8");
    for (const sentence of [R5, R8]) {
      expect(text("reading")).toContain(sentence);
      expect(code).toContain(sentence);
    }
  });

  it("step 5 says the two lists alike in the guide, the site's code and the reference reader, and keeps the sentence of the rest", () => {
    const step5 = section.paragraphs.find((one) => one.startsWith("5. "))!;
    const code = readFileSync(join(ROOT, "src", "core", "reading.ts"), "utf8");
    const reference = readFileSync(join(ROOT, "scripts", "lib", "reference-reader.ts"), "utf8");
    for (const sentence of LISTS) {
      expect(step5).toContain(sentence);
      expect(code).toContain(sentence);
      expect(reference).toContain(sentence);
    }
    expect(step5).toContain("Any other value is the one they all state, and unknown where two differ.");
    // The effort (1.28.0): no list, the one they all state.
    expect(step5).toContain(EFFORT_STEP5);
    expect(code).toContain("whether the effort may change mid-conversation and the default");
    expect(reference).toContain("whether the effort may change mid-conversation and the default");
    expect(step5.indexOf(LISTS[0]!)).toBeLessThan(step5.indexOf("Any other value is the one they all state"));
  });

  it("step 3: before the first period is unknown; step 4: an answer's report is about that answer only", () => {
    const step = (n: number) => section.paragraphs.find((one) => one.startsWith(`${n}. `))!;
    expect(step(3)).toContain(BEFORE_FIRST);
    expect(step(3)).toContain("The first period's from is null: it begins at generated_at of the answer.");
    expect(step(4)).toContain(NEXT_REQUEST);
    expect(step(4)).toContain("A client that cannot tell a reported split of the cache writes by lifetime from a missing one");
    expect(step(4)).toContain("takes the next source");
  });

  it("Pi's providers point to step 5 (R8) for a way in with several providers", () => {
    const schemas = (openapi().components as { schemas: Record<string, { properties: Record<string, { description?: string }> }> }).schemas;
    const description = String(schemas.PiProviderAccess?.properties.providers?.description);
    expect(description).toContain("step 5 (R8)");
    expect(description).not.toContain("the smaller value");
  });

  it("the reference reader is the site's own: no package and no publish workflow", () => {
    expect(existsSync(join(ROOT, "packages"))).toBe(false);
    expect(existsSync(join(ROOT, ".github", "workflows", "publish-reading.yml"))).toBe(false);
    const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(JSON.stringify(manifest.scripts)).not.toContain("packages/");
  });
});
