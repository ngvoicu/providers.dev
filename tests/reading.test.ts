// The reference reader (src/core/reading.ts) against the worked examples every client copies into its tests
// (public/reading-examples.json, published at /reading-examples.json), and the guide section that states the rules.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EntrySummarySchema, ListingModelSchema, PiProviderSchema } from "../src/core/contract.ts";
import { openapi } from "../src/core/openapi.ts";
import { read, type Dataset, type Route, type Situation, type Values } from "../src/core/reading.ts";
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
