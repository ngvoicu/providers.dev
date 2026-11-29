// /api/v1/pi-providers (since 1.11.0): which providers.dev provider each provider of Pi's catalog is, and the Pi
// import's pairing of Pi's providers through the same match. The first block holds the repository's own data. Nothing
// in it fails because Pi's catalog or models.dev changed: a provider new to Pi's catalog is published as not matched
// yet, with a warning (/api/v1/meta, and the Publish workflow's), and the data deploys.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml, stringify } from "yaml";
import { describe, expect, it } from "vitest";
import { storedPi } from "../scripts/lib/pi-sync.ts";
import { publish, writeBuildOutputs } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { handleApi } from "../src/core/api.ts";
import { PiProviderSchema } from "../src/core/contract.ts";
import { piProviderFacts, type PiCatalog, type PiModel } from "../src/core/pi.ts";
import { blockPairs, piProviders, type PiProvider, type PiProvidersInput } from "../src/core/pi-providers.ts";
import { AuthoredProvider, ext, PiAliases, PiProvidersFile, type Catalog, type PiProvidersFile as PiProvidersFileType } from "../src/core/schema.ts";
import { depsFrom, fetchReturning, fixturePi, fixtureUpstream, ROOT, tempDataDir, writeAuthored, writePiSnapshot } from "./helpers.ts";

const DATA = join(ROOT, "data");
const yaml = (path: string): unknown => parseYaml(readFileSync(path, "utf8"));

/** The repository's inputs, as the build reads them; the catalog also has every provider the two authored files name. */
function repository(): PiProvidersInput {
  const stored = storedPi(DATA);
  if (stored.state !== "usable") throw new Error(`the stored Pi snapshot is not usable (${stored.state})`);
  const upstream = readdirSync(join(DATA, "upstream", "providers")).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -".json".length));
  const added = readdirSync(join(DATA, "authored", "providers")).filter((name) => name.endsWith(".yaml")).map((name) => AuthoredProvider.parse(yaml(join(DATA, "authored", "providers", name))).id);
  const file = PiProvidersFile.parse(yaml(join(DATA, "authored", "pi-providers.yaml")));
  const aliases = PiAliases.parse(yaml(join(DATA, "authored", "pi-aliases.yaml")));
  const named = [
    ...Object.values(file.providers).flatMap((line) => [line.api_key, line.login].flatMap((way) => (typeof way === "object" ? way.providers : []))),
    ...Object.values(aliases.providers).flatMap((line) => (line.same_as ? [line.same_as] : [])),
  ];
  return { facts: piProviderFacts(stored.catalog), file, aliases, catalog: new Set([...upstream, ...added, ...named]) };
}

describe("every provider of Pi's catalog is matched, or listed as not on providers.dev with a reason, or warned as not matched yet", () => {
  const input = repository();
  const { providers, issues } = piProviders(input);

  it("lists each provider of the stored Pi snapshot once; one without a line is published as not matched yet and warned, never failed", () => {
    expect(providers.map((provider) => provider.pi_provider)).toEqual(input.facts!.map((fact) => fact.pi_provider));
    const unmatched = providers.filter((provider) => !provider.reviewed);
    expect(issues.filter((issue) => issue.code === "pi-provider-unreviewed").map((issue) => issue.target)).toEqual(unmatched.map((provider) => `pi/${provider.pi_provider}`));
    for (const provider of unmatched) expect(provider.api_key?.reason).toMatch(/^Not matched yet: /);
  });

  it("names, for each way in of a reviewed provider, providers of the catalog, or none with a reason", () => {
    for (const provider of providers.filter((item) => item.reviewed)) {
      const ways = [provider.api_key, provider.login].filter((way) => way !== null);
      expect(ways.length, `${provider.pi_provider} has no way in`).toBeGreaterThan(0);
      for (const way of ways) {
        for (const id of way.providers) expect(input.catalog.has(id), `${provider.pi_provider} names ${id}`).toBe(true);
        if (way.providers.length === 0) {
          expect(way.match, `${provider.pi_provider}: nothing pairs it`).toBe("authored");
          expect(way.reason, `${provider.pi_provider}: not on providers.dev, and no reason`).toBeTruthy();
          expect(way.evidence.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it("pairs the Pi import through the match where the file states one: zai on zai-coding-plan; one Pi provider per catalog provider", () => {
    const pairs = blockPairs(input);
    expect(pairs.zai).toBe("zai-coding-plan");
    // Either key at one address: the provider with Pi's id keeps the blocks, as before.
    expect(pairs.minimax).toBe("minimax");
    expect(pairs["minimax-cn"]).toBe("minimax-cn");
    // alibaba-token-plan has qwen-token-plan's blocks (the alias file): the Individual editions get none.
    expect(pairs["qwen-token-plan-individual"]).toBeNull();
    expect(pairs["qwen-token-plan-individual-cn"]).toBeNull();
    expect(pairs.radius).toBeNull();
    // A line of `import` is left to the import's own rule.
    expect(Object.hasOwn(pairs, "kimi-coding")).toBe(false);
    expect(Object.hasOwn(pairs, "anthropic")).toBe(false);
  });

  it("covers the providers the Pi import pairs with no provider of the same id, and the coding plans behind Pi's ids", () => {
    const of = (id: string): PiProvider => providers.find((provider) => provider.pi_provider === id)!;
    const api = (id: string) => of(id).api_key?.providers;
    expect(api("kimi-coding")).toEqual(["kimi-code-plan-cn"]);
    expect(of("kimi-coding").login?.providers).toEqual(["kimi-code-plan-cn"]);
    expect(api("qwen-token-plan")).toEqual(["alibaba-token-plan"]);
    expect(api("qwen-token-plan-cn")).toEqual(["alibaba-token-plan-cn"]);
    expect(api("qwen-token-plan-individual")).toEqual(["alibaba-token-plan"]);
    expect(api("qwen-token-plan-individual-cn")).toEqual(["alibaba-token-plan-cn"]);
    expect(api("zai-coding-cn")).toEqual(["zhipuai-coding-plan"]);
    expect(api("zai")).toEqual(["zai-coding-plan"]);
    expect(api("minimax")).toEqual(["minimax", "minimax-coding-plan"]);
    expect(api("minimax-cn")).toEqual(["minimax-cn", "minimax-cn-coding-plan"]);
    // The logins pi-cache-keeper knew before 1.11.0, and the ones it did not.
    expect(of("anthropic").login?.providers).toEqual(["claude-subscription"]);
    expect(of("meta").login?.providers).toEqual(["meta-subscription"]);
    expect(of("openai").login?.providers).toEqual(["openai-codex", "openai"]);
    expect(of("openai-codex")).toMatchObject({ api_key: null, login: { providers: ["openai-codex"], match: "same_id" } });
    expect(of("github-copilot").login?.providers).toEqual(["github-copilot"]);
    expect(of("xai").login).toMatchObject({ providers: [], match: "authored" });
    expect(of("radius").api_key).toMatchObject({ providers: [], match: "authored" });
  });
});

describe("piProviders", () => {
  const evidence = [{ kind: "documented" as const, url: "https://example.com/docs", date: "2026-11-29" }];
  const base = (file: PiProvidersFileType["providers"], more: Partial<PiProvidersInput> = {}): PiProvidersInput => ({
    facts: [
      { pi_provider: "same", base_urls: ["https://api.same.example/v1"], models: 2 },
      { pi_provider: "paired", base_urls: ["https://api.other.example/v1"], models: 1 },
      { pi_provider: "fresh", base_urls: [], models: 3 },
    ],
    file: { providers: file },
    aliases: { providers: { paired: { same_as: "other", reason: "Same base URL.", evidence, models: {} } } },
    catalog: new Set(["same", "other", "same-plan"]),
    ...more,
  });

  it("publishes a provider new to Pi's catalog with the import's match, not reviewed, and warns", () => {
    const { providers, issues } = piProviders(base({ same: { api_key: "import" }, paired: { api_key: "import" } }));
    expect(providers.map((item) => [item.pi_provider, item.reviewed, item.api_key?.match, item.api_key?.providers])).toEqual([
      ["fresh", false, "none", []],
      ["paired", true, "alias", ["other"]],
      ["same", true, "same_id", ["same"]],
    ]);
    expect(providers.find((item) => item.pi_provider === "paired")!.api_key).toMatchObject({ reason: "Same base URL.", evidence: [{ ...evidence[0], note: null }] });
    expect(issues.map((issue) => [issue.code, issue.target])).toEqual([["pi-provider-unreviewed", "pi/fresh"]]);
  });

  it("takes an authored line over the import, says where they part, and drops a provider the catalog does not have", () => {
    const { providers, issues } = piProviders(base({
      same: { api_key: { providers: ["same-plan", "gone"], reason: "The plan's address.", evidence }, login: "import" },
      paired: { api_key: "none", login: { providers: [], reason: "No such provider.", evidence } },
      fresh: { api_key: "import" },
    }));
    const same = providers.find((item) => item.pi_provider === "same")!;
    expect(same.api_key).toMatchObject({ providers: ["same-plan"], match: "authored", reason: "The plan's address." });
    expect(same.login).toMatchObject({ providers: ["same"], match: "same_id" });
    expect(providers.find((item) => item.pi_provider === "paired")).toMatchObject({ api_key: null, login: { providers: [], match: "authored" } });
    expect(issues.map((issue) => [issue.level, issue.code, issue.target])).toEqual([
      ["warning", "pi-provider-unmatched", "pi/fresh"],
      ["warning", "pi-provider-unknown", "pi/same"],
    ]);
  });

  it("warns of a line for a provider Pi's catalog no longer has, and publishes the lines alone without Pi's data", () => {
    const file = { same: { api_key: "import" as const }, gone: { api_key: "import" as const } };
    expect(piProviders(base(file)).issues.filter((issue) => issue.code === "pi-provider-orphan").map((issue) => issue.target)).toEqual(["pi/gone"]);
    const alone = piProviders(base(file, { facts: null }));
    expect(alone.providers.map((item) => [item.pi_provider, item.models, item.base_urls])).toEqual([["gone", null, []], ["same", null, []]]);
  });

  it("refuses a login line of none", () => {
    expect(PiProvidersFile.safeParse({ providers: { same: { api_key: "import", login: "none" } } }).success).toBe(false);
    expect(PiProvidersFile.safeParse({ providers: { same: { api_key: { providers: [], reason: "x", evidence: [] } } } }).success).toBe(false);
  });
});

describe("/api/v1/pi-providers", () => {
  it("is built into the dataset, answered as a page and filtered by Pi's id; the dataset version does not cover it", async () => {
    const dir = tempDataDir();
    await sync({ dataDir: dir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    writeAuthored(dir);
    writePiSnapshot(dir, { "provider-00": {}, "pi-only": {} });
    const now = () => new Date("2026-11-29T00:00:00Z");
    const before = publish({ dataDir: dir, rootDir: ROOT, now });
    expect(before.ok).toBe(true);
    const file = join(dir, "published", "site", "data", "pi-providers.json");
    expect(existsSync(file)).toBe(true);
    writeFileSync(join(dir, "authored", "pi-providers.yaml"), stringify({ providers: { "provider-00": { api_key: "import" }, "pi-only": { api_key: { providers: [], reason: "Pi's own.", evidence: [{ kind: "listed", url: "https://pi.dev/api/models", date: "2026-11-29" }] } } } }));
    const after = publish({ dataDir: dir, rootDir: ROOT, now });
    expect(after.ok).toBe(true);
    // The version covers the catalog, the summaries and the listings: a reader of this list asks for it again.
    expect(after.meta!.dataset_version).toBe(before.meta!.dataset_version);
    expect(readFileSync(file, "utf8")).toContain('"reviewed":true');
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

  it("moves a Pi provider's blocks to the provider the file states for it; a provider not matched yet warns, and the build publishes", async () => {
    const dir = tempDataDir();
    await sync({ dataDir: dir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    writeAuthored(dir);
    const pi: PiCatalog = { "provider-00": fixturePi(1, 30)["provider-00"] as Record<string, PiModel>, "pi-new": {} };
    writePiSnapshot(dir, pi);
    const evidence = [{ kind: "listed", url: "https://pi.dev/api/models", date: "2026-11-29" }];
    writeFileSync(join(dir, "authored", "pi-providers.yaml"), stringify({ providers: { "provider-00": { api_key: { providers: ["provider-01"], reason: "Pi's address is provider-01's.", evidence } } } }));
    const now = () => new Date("2026-11-29T00:00:00Z");
    const report = publish({ dataDir: dir, rootDir: ROOT, now });
    expect(report.ok).toBe(true);
    const catalog = JSON.parse(readFileSync(join(dir, "published", "site", "api.json"), "utf8")) as Catalog;
    const blocks = (provider: string) => Object.values(catalog[provider]!.models).map((model) => ext(model).pi).filter((block) => block !== null);
    expect(blocks("provider-00")).toEqual([]);
    expect(blocks("provider-01").length).toBeGreaterThan(0);
    for (const block of blocks("provider-01")) expect(block).toMatchObject({ provider: "provider-00", match: "alias" });
    // The provider new to Pi's catalog: a warning, published as not matched yet, and the workflow's output.
    expect(report.issues.filter((issue) => issue.code === "pi-provider-unreviewed")).toMatchObject([{ level: "warning", target: "pi/pi-new" }]);
    const listed = JSON.parse(readFileSync(join(dir, "published", "site", "data", "pi-providers.json"), "utf8")) as PiProvider[];
    expect(listed.find((item) => item.pi_provider === "pi-new")).toMatchObject({ reviewed: false, api_key: { providers: [], match: "none", reason: expect.stringMatching(/^Not matched yet: /) } });
    const meta = JSON.parse(readFileSync(join(dir, "published", "site", "data", "meta.json"), "utf8")) as { issues: { code: string; level: string }[] };
    expect(meta.issues.filter((issue) => issue.code === "pi-provider-unreviewed").map((issue) => issue.level)).toEqual(["warning"]);
    const output = join(dir, "github-output");
    writeFileSync(output, "");
    writeBuildOutputs(report, output);
    expect(readFileSync(output, "utf8")).toBe("pi=published\npi_unmatched=true\n");
  });
});
