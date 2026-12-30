// Pure dataset-facts builder and version hashing (scripts/lib/publish.ts):
// verifies exact baseline key order and hash identity, deterministic ASCII sorting of map/host inputs,
// omission of empty optional maps, and stable host-only versioning.
import { describe, expect, it } from "vitest";
import { buildDatasetFacts, datasetVersionOf, type DatasetFactsInput } from "../scripts/lib/publish.ts";
import { sha256 } from "../scripts/lib/files.ts";
import type { RequestFactsJSON } from "../src/core/v3/contract.ts";

const requestBlock = (operation: string): Record<string, RequestFactsJSON> => ({
  [operation]: {
    source: "provider-docs",
    temperature: true,
  },
});

const baseInput = (): DatasetFactsInput => ({
  catalog: {},
  exclusions: [],
  providers: [],
  entries: [],
  listings: [],
  requestBlocks: new Map([
    ["openai/gpt-5", requestBlock("responses")],
    ["anthropic/claude-opus-4-6", requestBlock("messages")],
  ]),
});

describe("buildDatasetFacts and datasetVersionOf", () => {
  it("gives known facts their known version: the same data keeps its version, its ETags and its addresses from build to build", () => {
    const entry = { ref: "p/m", provider: "p", model: "m", shard: 0, name: "Modèle" } as unknown as DatasetFactsInput["entries"][number];
    const version = (shard: number): string => datasetVersionOf(buildDatasetFacts({ ...baseInput(), entries: [{ ...entry, shard }] }));
    expect(version(0)).toBe("31dbef6084fb1133");
    // The shard of an entry is part of the facts, though no file is cut by it any more.
    expect(version(1)).not.toBe(version(0));
  });

  it("preserves exact baseline key order, omits empty optional maps, and matches the raw JSON SHA-256 prefix", () => {
    const input = baseInput();
    const facts = buildDatasetFacts(input);
    expect(Object.keys(facts)).toEqual(["catalog", "exclusions", "providers", "entries", "listings", "request"]);
    expect(Object.keys(facts.request)).toEqual(["anthropic/claude-opus-4-6", "openai/gpt-5"]);
    expect("apiKeyHosts" in facts).toBe(false);

    const expectedRaw = JSON.stringify({
      catalog: input.catalog,
      exclusions: input.exclusions,
      providers: input.providers,
      entries: input.entries,
      listings: input.listings,
      request: {
        "anthropic/claude-opus-4-6": requestBlock("messages"),
        "openai/gpt-5": requestBlock("responses"),
      },
    });
    expect(JSON.stringify(facts)).toBe(expectedRaw);
    expect(datasetVersionOf(facts)).toBe(sha256(expectedRaw).slice(0, 16));

    // Empty optional maps produce the exact same baseline facts and hash.
    const withEmptyOptionals = buildDatasetFacts({
      ...input,
      apiKeyHosts: new Map([["togetherai", []]]),
    });
    expect(JSON.stringify(withEmptyOptionals)).toBe(expectedRaw);
    expect(datasetVersionOf(withEmptyOptionals)).toBe(datasetVersionOf(facts));
  });

  it("produces identical hashes regardless of insertion order in requestBlocks", () => {
    const a = buildDatasetFacts({
      ...baseInput(),
      requestBlocks: new Map([
        ["z-provider/m", requestBlock("chat")],
        ["a-provider/m", requestBlock("chat")],
      ]),
    });
    const b = buildDatasetFacts({
      ...baseInput(),
      requestBlocks: new Map([
        ["a-provider/m", requestBlock("chat")],
        ["z-provider/m", requestBlock("chat")],
      ]),
    });
    expect(Object.keys(a)).toEqual(["catalog", "exclusions", "providers", "entries", "listings", "request"]);
    expect(Object.keys(a.request)).toEqual(["a-provider/m", "z-provider/m"]);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(datasetVersionOf(a)).toBe(datasetVersionOf(b));
  });

  it("supports stable host-only versioning independent of owner/host order and sensitive to any host edit", () => {
    const baseline = datasetVersionOf(buildDatasetFacts(baseInput()));

    const mapOrderA = buildDatasetFacts({
      ...baseInput(),
      apiKeyHosts: new Map([
        ["togetherai", ["api.together.xyz", "api.together.ai"]],
        ["deepseek", ["api.deepseek.com"]],
      ]),
    });
    const mapOrderB = buildDatasetFacts({
      ...baseInput(),
      apiKeyHosts: new Map([
        ["deepseek", ["api.deepseek.com"]],
        ["togetherai", ["api.together.ai", "api.together.xyz"]],
      ]),
    });
    const recordForm = buildDatasetFacts({
      ...baseInput(),
      apiKeyHosts: {
        togetherai: ["api.together.xyz", "api.together.ai"],
        deepseek: ["api.deepseek.com"],
        empty: [],
      },
    });

    expect(mapOrderA.apiKeyHosts).toEqual({
      deepseek: ["api.deepseek.com"],
      togetherai: ["api.together.ai", "api.together.xyz"],
    });
    expect(Object.keys(mapOrderA.apiKeyHosts!)).toEqual(["deepseek", "togetherai"]);
    expect(JSON.stringify(mapOrderA)).toBe(JSON.stringify(mapOrderB));
    expect(JSON.stringify(mapOrderA)).toBe(JSON.stringify(recordForm));

    const withBothAliases = datasetVersionOf(mapOrderA);
    expect(withBothAliases).toBe(datasetVersionOf(mapOrderB));
    expect(withBothAliases).toBe(datasetVersionOf(recordForm));
    expect(withBothAliases).not.toBe(baseline);

    // Host-only change (removing or replacing a single host) produces a distinct dataset version.
    const singleTogetherHost = datasetVersionOf(buildDatasetFacts({
      ...baseInput(),
      apiKeyHosts: {
        deepseek: ["api.deepseek.com"],
        togetherai: ["api.together.xyz"],
      },
    }));
    expect(singleTogetherHost).not.toBe(withBothAliases);
    expect(singleTogetherHost).not.toBe(baseline);
  });
});
