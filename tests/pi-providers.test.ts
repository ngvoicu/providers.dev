// meta.directory.pi_routes of /api/v3/meta: which providers.dev provider each of Pi's
// providers is, from data/authored/pi-providers.yaml. A Pi provider is published exactly when the file has a line for it,
// and no route changes with Pi's catalog, which gives the base URLs and model counts and is read for warnings only.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stringify } from "yaml";
import { describe, expect, it } from "vitest";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { PiProviderSchema } from "../src/core/contract.ts";
import { piProviders, type PiProvidersInput } from "../src/core/pi-providers.ts";
import { PiProvidersFile, type PiProvidersFile as PiProvidersFileType } from "../src/core/schema.ts";
import { Meta as V3Meta } from "../src/core/v3/contract.ts";
import { fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";
import { repositoryPiProviders } from "./repository-pi-providers.ts";

describe("the repository's Pi providers", () => {
  const input = repositoryPiProviders();
  const { providers } = piProviders(input);

  it("publishes one route per line of the file, in Pi's id order, every one reviewed, whatever Pi's catalog has", () => {
    expect(providers.map((provider) => provider.pi_provider)).toEqual(Object.keys(input.file!.providers).sort());
    const inPi = new Map(input.facts!.map((fact) => [fact.pi_provider, fact.models]));
    for (const provider of providers) {
      expect(provider.reviewed).toBe(true);
      expect(provider.models, provider.pi_provider).toBe(inPi.get(provider.pi_provider) ?? null);
    }
  });

  it("gives the same routes without Pi's catalog: only the base URLs and model counts come from it", () => {
    const without = piProviders({ ...input, facts: null });
    expect(without.providers.map(({ pi_provider, reviewed, api_key, login }) => ({ pi_provider, reviewed, api_key, login })))
      .toEqual(providers.map(({ pi_provider, reviewed, api_key, login }) => ({ pi_provider, reviewed, api_key, login })));
    for (const provider of without.providers) expect(provider).toMatchObject({ base_urls: [], models: null });
  });

  it("names, for each way in, providers of the catalog, or none with a reason and evidence", () => {
    for (const provider of providers) {
      const ways = [provider.api_key, provider.login].filter((way) => way !== null);
      expect(ways.length, `${provider.pi_provider} has no way in`).toBeGreaterThan(0);
      for (const way of ways) {
        expect(way.match).not.toBe("alias");
        for (const id of way.providers) expect(input.catalog.has(id), `${provider.pi_provider} names ${id}`).toBe(true);
        if (way.match === "authored") {
          expect(way.reason, `${provider.pi_provider}: no reason`).toBeTruthy();
          expect(way.evidence.length).toBeGreaterThan(0);
        }
      }
    }
  });
});

describe("piProviders", () => {
  const evidence = [{ kind: "documented" as const, url: "https://example.com/docs", date: "2026-11-29" }];
  const input = (file: PiProvidersFileType["providers"]): PiProvidersInput => ({ facts: null, file: { providers: file }, catalog: new Set(["same", "other"]) });

  it("same_id is the provider with Pi's id; one the catalog does not have is published as not on providers.dev, with a warning", () => {
    const { providers, issues } = piProviders(input({ same: { api_key: "same_id" }, gone: { api_key: "same_id" } }));
    expect(providers.map((item) => [item.pi_provider, item.api_key?.match, item.api_key?.providers])).toEqual([
      ["gone", "none", []],
      ["same", "same_id", ["same"]],
    ]);
    expect(issues.map((issue) => [issue.level, issue.code, issue.target])).toEqual([["warning", "pi-provider-unmatched", "pi/gone"]]);
  });

  it("an authored line keeps the providers the catalog has, with its reason and evidence, and warns of the others", () => {
    const { providers, issues } = piProviders(input({
      paired: { api_key: { providers: ["other", "missing"], reason: "The plan's address.", evidence }, login: "same_id" },
      keyless: { api_key: "none", login: { providers: [], reason: "No such provider.", evidence } },
    }));
    expect(providers.find((item) => item.pi_provider === "paired")).toMatchObject({
      api_key: { providers: ["other"], match: "authored", reason: "The plan's address.", evidence: [{ ...evidence[0], note: null }] },
      login: { providers: [], match: "none" },
    });
    expect(providers.find((item) => item.pi_provider === "keyless")).toMatchObject({ api_key: null, login: { providers: [], match: "authored" } });
    expect(issues.map((issue) => [issue.code, issue.target])).toEqual([["pi-provider-unknown", "pi/paired"], ["pi-provider-unmatched", "pi/paired"]]);
  });

  it("warns of a provider of Pi's catalog the file has no line for, and of a line Pi's catalog no longer has, and publishes only the lines", () => {
    const facts = [{ pi_provider: "same", base_urls: ["https://api.same.example/v1"], models: 3 }, { pi_provider: "new-pi", base_urls: [], models: 1 }];
    const { providers, issues } = piProviders({ ...input({ same: { api_key: "same_id" }, gone: { api_key: "none", login: "same_id" } }), facts });
    expect(providers.map((item) => [item.pi_provider, item.base_urls, item.models])).toEqual([["gone", [], null], ["same", ["https://api.same.example/v1"], 3]]);
    expect(issues.map((issue) => [issue.code, issue.target])).toEqual([["pi-provider-unreviewed", "pi/new-pi"], ["pi-provider-orphan", "pi/gone"], ["pi-provider-unmatched", "pi/gone"]]);
  });

  it("publishes nothing without the file, and refuses a login line of none or a pairing without evidence", () => {
    expect(piProviders({ facts: [{ pi_provider: "same", base_urls: [], models: 1 }], file: undefined, catalog: new Set() })).toEqual({ providers: [], issues: [] });
    expect(PiProvidersFile.safeParse({ providers: { same: { api_key: "same_id", login: "none" } } }).success).toBe(false);
    expect(PiProvidersFile.safeParse({ providers: { same: { api_key: { providers: [], reason: "x", evidence: [] } } } }).success).toBe(false);
    expect(PiProvidersFile.safeParse({ providers: { same: { api_key: "import" } } }).success).toBe(false);
  });
});

describe("meta.directory.pi_routes in published v3", () => {
  it("is built into v3/meta.json, and in no file of its own; the dataset version does not cover it", async () => {
    const dir = tempDataDir();
    await sync({ dataDir: dir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    writeAuthored(dir);
    const now = () => new Date("2026-11-29T00:00:00Z");
    const before = publish({ dataDir: dir, rootDir: ROOT, now, v3: true });
    expect(before.ok).toBe(true);
    const ownFile = () => readdirSync(join(dir, "published"), { recursive: true }).map(String).filter((path) => path.includes("pi-providers"));
    expect(ownFile()).toEqual([]);
    const evidence = [{ kind: "documented" as const, url: "https://example.com/pi", date: "2026-11-29" }];
    const authored = { providers: { "provider-00": { api_key: "same_id" as const }, "pi-only": { api_key: { providers: [], reason: "Pi's own.", evidence } } } };
    writeFileSync(join(dir, "authored", "pi-providers.yaml"), stringify(authored));
    const after = publish({ dataDir: dir, rootDir: ROOT, now, v3: true });
    expect(after.ok).toBe(true);
    expect(ownFile()).toEqual([]);
    // The version covers the catalog, the summaries, the listings and the request facts: a reader of this list asks for it again.
    expect(after.meta!.dataset_version).toBe(before.meta!.dataset_version);
    const v3Meta = V3Meta.parse(JSON.parse(readFileSync(join(dir, "published", "v3", "meta.json"), "utf8")));
    expect(v3Meta.directory.pi_routes).toEqual([
      { pi_provider: "pi-only", api_key: [], login: null },
      { pi_provider: "provider-00", api_key: ["provider-00"], login: null },
    ]);
    for (const item of piProviders({ facts: null, file: authored, catalog: new Set(["provider-00"]) }).providers) {
      expect(PiProviderSchema.safeParse(item).success).toBe(true);
    }
  });
});
