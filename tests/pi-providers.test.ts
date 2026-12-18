// meta.directory.pi_routes of /api/v3/meta and /api/v1/pi-providers: which providers.dev provider each of Pi's
// providers is, from data/authored/pi-providers.yaml. A Pi provider is published exactly when the file has a line for it,
// and no route changes with Pi's catalog, which gives the base URLs and model counts and is read for warnings only.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml, stringify } from "yaml";
import { describe, expect, it } from "vitest";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { handleApi } from "../src/core/api.ts";
import { PiProviderSchema } from "../src/core/contract.ts";
import { piProviderFacts } from "../src/core/pi.ts";
import { piProviders, type PiProvider, type PiProvidersInput } from "../src/core/pi-providers.ts";
import { storedPi } from "../scripts/lib/pi-sync.ts";
import { AuthoredProvider, PiProvidersFile, type PiProvidersFile as PiProvidersFileType } from "../src/core/schema.ts";
import { depsFrom, fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";

const DATA = join(ROOT, "data");
const yaml = (path: string): unknown => parseYaml(readFileSync(path, "utf8"));

/** The repository's file and Pi snapshot, and a catalog of every provider models.dev or providers.dev has. */
function repository(): PiProvidersInput {
  const stored = storedPi(DATA);
  if (stored.state !== "usable") throw new Error("the repository's Pi snapshot does not read");
  const upstream = readdirSync(join(DATA, "upstream", "providers")).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -".json".length));
  const added = readdirSync(join(DATA, "authored", "providers")).filter((name) => name.endsWith(".yaml")).map((name) => AuthoredProvider.parse(yaml(join(DATA, "authored", "providers", name))).id);
  return { facts: piProviderFacts(stored.catalog), file: PiProvidersFile.parse(yaml(join(DATA, "authored", "pi-providers.yaml"))), catalog: new Set([...upstream, ...added]) };
}

describe("the repository's Pi providers", () => {
  const input = repository();
  const { providers, issues } = piProviders(input);

  it("publishes one route per line of the file, in Pi's id order, every one reviewed, a line for each of Pi's providers, with no warning", () => {
    expect(providers.map((provider) => provider.pi_provider)).toEqual(Object.keys(input.file!.providers).sort());
    expect(providers.map((provider) => provider.pi_provider)).toEqual(input.facts!.map((fact) => fact.pi_provider));
    expect(providers).toHaveLength(44);
    expect(issues).toEqual([]);
    for (const provider of providers) {
      expect(provider.reviewed).toBe(true);
      expect(provider.models, provider.pi_provider).not.toBeNull();
    }
  });

  it("gives the same routes without Pi's catalog: only the base URLs and model counts come from it", () => {
    const without = piProviders({ ...input, facts: null });
    expect(without.issues).toEqual([]);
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

  it("writes the eight pairings Pi's ids do not give as authored lines", () => {
    const route = (id: string) => providers.find((provider) => provider.pi_provider === id)!.api_key;
    expect(Object.fromEntries(["fireworks", "together", "vercel-ai-gateway", "kimi-coding", "zai-coding-cn", "ant-ling", "qwen-token-plan", "qwen-token-plan-cn"]
      .map((id) => [id, [route(id)?.match, route(id)?.providers]]))).toEqual({
      fireworks: ["authored", ["fireworks-ai"]],
      together: ["authored", ["togetherai"]],
      "vercel-ai-gateway": ["authored", ["vercel"]],
      "kimi-coding": ["authored", ["kimi-code-plan-cn"]],
      "zai-coding-cn": ["authored", ["zhipuai-coding-plan"]],
      "ant-ling": ["authored", ["bailing"]],
      "qwen-token-plan": ["authored", ["alibaba-token-plan"]],
      "qwen-token-plan-cn": ["authored", ["alibaba-token-plan-cn"]],
    });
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

describe("/api/v1/pi-providers", () => {
  it("is built into the dataset, answered as a page and filtered by Pi's id; the dataset version does not cover it", async () => {
    const dir = tempDataDir();
    await sync({ dataDir: dir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    writeAuthored(dir);
    const now = () => new Date("2026-11-29T00:00:00Z");
    const before = publish({ dataDir: dir, rootDir: ROOT, now });
    expect(before.ok).toBe(true);
    const file = join(dir, "published", "site", "data", "pi-providers.json");
    expect(existsSync(file)).toBe(true);
    const evidence = [{ kind: "documented", url: "https://example.com/pi", date: "2026-11-29" }];
    writeFileSync(join(dir, "authored", "pi-providers.yaml"), stringify({ providers: { "provider-00": { api_key: "same_id" }, "pi-only": { api_key: { providers: [], reason: "Pi's own.", evidence } } } }));
    const after = publish({ dataDir: dir, rootDir: ROOT, now });
    expect(after.ok).toBe(true);
    // The version covers the catalog, the summaries, the listings and the request facts: a reader of this list asks for it again.
    expect(after.meta!.dataset_version).toBe(before.meta!.dataset_version);
    const deps = depsFrom(join(dir, "published"));
    const ask = async (path: string) => handleApi(new Request(`https://providers.dev${path}`), deps);
    const all = (await (await ask("/api/v1/pi-providers")).json()) as { total: number; data: PiProvider[] };
    expect(all.total).toBe(2);
    for (const item of all.data) expect(PiProviderSchema.safeParse(item).success).toBe(true);
    expect(all.data.map((item) => [item.pi_provider, item.reviewed, item.api_key?.providers])).toEqual([["pi-only", true, []], ["provider-00", true, ["provider-00"]]]);
    const one = (await (await ask("/api/v1/pi-providers?pi_provider=provider-00,nobody")).json()) as { total: number };
    expect(one.total).toBe(1);
    expect((await ask("/api/v1/pi-providers?limit=0")).status).toBe(400);
  });
});
