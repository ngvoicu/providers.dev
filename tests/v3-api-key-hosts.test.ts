// V3 meta.providers[].api_key_hosts contract, pre-normalization raw origin validation, cross-catalog ownership,
// 9-pair golden parity, and host-only dataset_version hashing tests.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import {
  collectCrossCatalogHostOwners,
  isProtectedNativeHost,
  isPublicApiKeyHost,
  parseStrictHttpsOrigin,
  resolveApiKeyHosts,
} from "../src/core/v3/api-key-hosts.ts";
import {
  ApiKeyHosts,
  Directory,
  Meta,
  One,
  PiWay,
  ProviderHeader,
  ProviderReadings,
  Reading,
  Snapshot,
} from "../src/core/v3/contract.ts";
import { PI_CACHE_KEEPER_RELEASES } from "../src/core/v3/cache-management.ts";
import { openapi } from "../src/core/v3/openapi.ts";
import { ApiKeyHostsFile, type Catalog } from "../src/core/schema.ts";
import { publish } from "../scripts/lib/publish.ts";
import { loadUpstream } from "../scripts/lib/sync.ts";
import { ROOT, tempDataDir } from "./helpers.ts";

const DATA = join(ROOT, "data");
const PUBLISHED = join(DATA, "published");

/** Independent golden parity table of the 9 exact generic API-key host pairs across 8 API providers. */
const EXPECTED_GOLDEN_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["api.cerebras.ai", "cerebras"],
  ["api.deepseek.com", "deepseek"],
  ["api.fireworks.ai", "fireworks-ai"],
  ["api.groq.com", "groq"],
  ["api.mistral.ai", "mistral"],
  ["api.moonshot.ai", "moonshotai"],
  ["api.together.ai", "togetherai"],
  ["api.together.xyz", "togetherai"],
  ["openrouter.ai", "openrouter"],
];

/** All 16 observed shared host collisions across the catalog that must never be assigned as a generic API-key host. */
const OBSERVED_SHARED_COLLISIONS = [
  "api.anthropic.com",
  "127.0.0.1",
  "api.cloudflare.com",
  "generativelanguage.googleapis.com",
  "api.llmgateway.io",
  "api.minimax.cn",
  "api.minimax.io",
  "opencode.ai",
  "api.perplexity.ai",
  "api.stepfun.ai",
  "api.stepfun.com",
  "tokenhub.tencentmaas.com",
  "api.code.umans.ai",
  "ark.cn-beijing.volces.com",
  "api.z.ai",
  "open.bigmodel.cn",
] as const;

describe("1. ProviderHeader and Meta strict schema validation for api_key_hosts", () => {
  const baseHeader = { id: "togetherai", name: "Together AI", access: "api" as const, entry_count: 22 };
  const baseMeta = () => ({
    contract_version: 3 as const,
    dataset_version: "1234567890abcdef",
    generated_at: "2026-12-21T00:00:00.000Z",
    counts: {
      entries: 2,
      providers: 2,
      models: 2,
      evaluated_entries: 0,
      corrected_entries: 0,
      added_providers: 0,
      cache_evaluations: 0,
      limit_evaluations: 0,
    },
    sources: {
      models: { ok: true },
      pi: { ok: true },
      listed: { ok: true },
      measurements: { ok: true },
      workday: { ok: true },
      provider_docs: { ok: true },
    },
    directory: {
      providers: ["deepseek", "togetherai"],
      pi_routes: [],
    },
    providers: [
      { id: "deepseek", name: "DeepSeek", access: "api" as const, entry_count: 2, api_key_hosts: ["api.deepseek.com"] },
      { ...baseHeader, api_key_hosts: ["api.together.ai", "api.together.xyz"] },
    ],
    cache_management: { pi_cache_keeper: PI_CACHE_KEEPER_RELEASES },
  });

  it("accepts omitted api_key_hosts and valid sorted unique public lowercase hosts on access:'api'", () => {
    expect(ProviderHeader.parse(baseHeader)).toEqual(baseHeader);
    expect(ProviderHeader.parse({ ...baseHeader, api_key_hosts: ["api.together.ai", "api.together.xyz"] })).toMatchObject({
      id: "togetherai",
      api_key_hosts: ["api.together.ai", "api.together.xyz"],
    });
    expect(Meta.parse(baseMeta()).contract_version).toBe(3);

    // OpenAPI schema emits the exact expected JSON Schema fragment on ProviderHeader.
    const doc = openapi();
    const headerProps = (doc.components.schemas.ProviderHeader as { properties: Record<string, unknown> }).properties;
    expect(headerProps.api_key_hosts).toEqual({
      type: "array",
      minItems: 1,
      uniqueItems: true,
      items: {
        type: "string",
        maxLength: 253,
        pattern: "^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$",
      },
    });
  });

  it("rejects null, empty, unsorted, duplicate, non-api access, extra properties, and invalid/private/reserved/IDN/native hosts", () => {
    expect(ProviderHeader.safeParse({ ...baseHeader, api_key_hosts: null }).success).toBe(false);
    expect(ProviderHeader.safeParse({ ...baseHeader, api_key_hosts: [] }).success).toBe(false);
    expect(ProviderHeader.safeParse({ ...baseHeader, api_key_hosts: ["api.together.xyz", "api.together.ai"] }).success).toBe(false);
    expect(ProviderHeader.safeParse({ ...baseHeader, api_key_hosts: ["api.together.ai", "api.together.ai"] }).success).toBe(false);
    expect(ProviderHeader.safeParse({ ...baseHeader, access: "subscription", api_key_hosts: ["api.together.ai"] }).success).toBe(false);
    expect(ProviderHeader.safeParse({ ...baseHeader, access: "unknown", api_key_hosts: ["api.together.ai"] }).success).toBe(false);

    const invalidHosts = [
      "",
      " api.deepseek.com",
      "api.deepseek.com ",
      "API.DEEPSEEK.COM",
      "https://api.deepseek.com",
      "api.deepseek.com/v1",
      "api.deepseek.com:443",
      "api.deepseek.com:8443",
      "user@api.deepseek.com",
      "api.deepseek.com?a=1",
      "api.deepseek.com.",
      "*.deepseek.com",
      "localhost",
      "api.localhost",
      "api.local",
      "api.internal",
      "api.example.com",
      "example.org",
      "api.invalid",
      "api.test",
      "127.0.0.1",
      "10.0.0.1",
      "[::1]",
      "-bad.example.io",
      "bad-.example.io",
      "a..b.com",
      `${"a".repeat(64)}.com`,
      `${"a.".repeat(127)}com`,
      "xn--deepseek.com",
      "api.xn--bcher-kva.de",
      // Protected native signer families:
      "api.anthropic.com",
      "api.openai.com",
      "chatgpt.com",
      "api.githubcopilot.com",
      "enterprise.githubcopilot.com",
      "cloudcode-pa.googleapis.com",
      "daily-cloudcode-pa.googleapis.com",
      "daily-cloudcode-pa.sandbox.googleapis.com",
      "server.codeium.com",
      "api.meta.ai",
      "api.x.ai",
      "generativelanguage.googleapis.com",
      "aiplatform.googleapis.com",
      "us-central1-aiplatform.googleapis.com",
      "europe.aiplatform.googleapis.com",
      "aiplatform.us-central1.rep.googleapis.com",
    ];
    for (const bad of invalidHosts) {
      expect(isPublicApiKeyHost(bad), bad).toBe(false);
      expect(ApiKeyHosts.safeParse([bad]).success, bad).toBe(false);
    }

    expect(isProtectedNativeHost("generativelanguage.googleapis.com")).toBe(true);
    expect(isProtectedNativeHost("us-central1-aiplatform.googleapis.com")).toBe(true);
    expect(isProtectedNativeHost("api.together.ai")).toBe(false);

    // Cross-owner duplicate host and missing directory membership fail Meta.parse.
    const dupOwner = baseMeta();
    dupOwner.providers[0]!.api_key_hosts = ["api.together.ai"];
    expect(Meta.safeParse(dupOwner).success).toBe(false);

    const missingDir = baseMeta();
    missingDir.directory.providers = ["deepseek"];
    expect(Meta.safeParse(missingDir).success).toBe(false);

    // api_key_hosts is forbidden on Reading, Directory, PiWay, and Snapshot.
    expect(Reading.safeParse({ model: "m", name: "M", api_key_hosts: ["api.deepseek.com"] }).success).toBe(false);
    expect(Directory.safeParse({ providers: ["deepseek"], pi_routes: [], api_key_hosts: ["api.deepseek.com"] }).success).toBe(false);
    expect(PiWay.safeParse({ pi_provider: "deepseek", api_key: ["deepseek"], login: null, api_key_hosts: ["api.deepseek.com"] }).success).toBe(false);
    expect(Snapshot.safeParse({ contract_version: 3, dataset_version: "1234567890abcdef", generated_at: "2026-12-21T00:00:00.000Z", api_key_hosts: ["api.deepseek.com"] }).success).toBe(false);
  });
});

describe("2. Pre-normalization raw origin validation & cross-catalog collision detection", () => {
  it("validates raw HTTPS origins before URL normalization, explicitly rejecting :443, HTTP, userinfo, and casing", () => {
    expect(parseStrictHttpsOrigin("https://api.deepseek.com")).toEqual({ ok: true, host: "api.deepseek.com" });
    expect(parseStrictHttpsOrigin("https://api.deepseek.com/v1")).toEqual({ ok: true, host: "api.deepseek.com" });
    expect(parseStrictHttpsOrigin("https://api.fireworks.ai/inference/v1")).toEqual({ ok: true, host: "api.fireworks.ai" });
    expect(parseStrictHttpsOrigin("https://openrouter.ai/api/v1")).toEqual({ ok: true, host: "openrouter.ai" });

    for (const badOrigin of [
      "https://api.deepseek.com:443/v1",
      "https://api.deepseek.com:8443/v1",
      "http://api.deepseek.com/v1",
      "HTTPS://api.deepseek.com/v1",
      "https://API.DEEPSEEK.COM/v1",
      "https://user:pass@api.deepseek.com/v1",
      "https://api.deepseek.com./v1",
      "https://api.deepseek.com/v1?key=1",
      "https://api.deepseek.com/v1#frag",
      " https://api.deepseek.com/v1",
      "https://127.0.0.1/v1",
      "https://api.anthropic.com/v1",
      "https://generativelanguage.googleapis.com/v1beta",
    ]) {
      expect(parseStrictHttpsOrigin(badOrigin).ok, badOrigin).toBe(false);
    }
  });

  it("detects all 16 observed shared host collisions in the repo catalog and fails closed on conflict, protected host, or lost evidence", () => {
    const upstream = loadUpstream(DATA)!.catalog;
    const catalog = JSON.parse(readFileSync(join(PUBLISHED, "site/api.json"), "utf8")) as Catalog;
    const before = {
      providers: Object.keys(catalog),
      entries: Object.entries(catalog).flatMap(([provider, p]) =>
        Object.entries(p.models).map(([model, m]) => ({
          provider,
          model,
          base_urls:
            m.api && typeof m.api === "object"
              ? Object.values(m.api as Record<string, { base_url?: string }>).flatMap((ep) =>
                  typeof ep?.base_url === "string" ? [ep.base_url] : [],
                )
              : [],
        })),
      ),
    };
    const directoryProviders = new Set(Object.keys(catalog));

    const ownership = collectCrossCatalogHostOwners({ upstream, before, catalog });
    for (const sharedHost of OBSERVED_SHARED_COLLISIONS) {
      const owners = ownership.allOwners.get(sharedHost);
      expect(owners && owners.size >= 2, `expected collision on ${sharedHost}, got ${JSON.stringify([...(owners ?? [])])}`).toBe(true);
    }
    expect([...ownership.allOwners.get("api.z.ai")!]).toEqual(expect.arrayContaining(["zai", "zai-coding-plan"]));
    expect([...ownership.allOwners.get("generativelanguage.googleapis.com")!]).toEqual(expect.arrayContaining(["google", "google-ai-ultra"]));

    // Assigning a shared collision (api.z.ai) fails closed.
    const zaiCollision = resolveApiKeyHosts({
      assignments: ApiKeyHostsFile.parse({ zai: { hosts: [{ host: "api.z.ai", reason: "test collision" }] } }),
      upstream,
      before,
      catalog,
      directoryProviders,
    });
    expect(zaiCollision.errors.some((e) => e.includes("api.z.ai") && e.includes("conflicts"))).toBe(true);

    // Assigning a native protected host (generativelanguage.googleapis.com) fails closed.
    const googleNative = resolveApiKeyHosts({
      assignments: ApiKeyHostsFile.parse({
        google: { hosts: [{ host: "generativelanguage.googleapis.com", reason: "test native" }] },
      }),
      upstream,
      before,
      catalog,
      directoryProviders,
    });
    expect(googleNative.errors.some((e) => e.includes("generativelanguage.googleapis.com") && e.includes("protected"))).toBe(true);

    // Pre-exclusion collision (another provider in `before` even if absent from final `catalog`) fails closed.
    const preExclusionConflict = resolveApiKeyHosts({
      assignments: ApiKeyHostsFile.parse({ deepseek: { hosts: [{ host: "api.deepseek.com", reason: "test" }] } }),
      upstream,
      before: {
        providers: [...before.providers, "inactive-clash"],
        entries: [...before.entries, { provider: "inactive-clash", model: "m", base_urls: ["https://api.deepseek.com/v1"] }],
      },
      catalog,
      directoryProviders,
    });
    expect(preExclusionConflict.errors.some((e) => e.includes("api.deepseek.com") && e.includes("inactive-clash"))).toBe(true);

    // Lost effective evidence (non-alias host absent from effective catalog) fails closed.
    const lostEvidence = resolveApiKeyHosts({
      assignments: ApiKeyHostsFile.parse({
        deepseek: { hosts: [{ host: "missing.deepseek.com", reason: "lost evidence" }] },
      }),
      upstream,
      before,
      catalog,
      directoryProviders,
    });
    expect(lostEvidence.errors.some((e) => e.includes("missing.deepseek.com") && e.includes("lacks valid public HTTPS key-operation evidence"))).toBe(true);

    // Effective catalog origin downgraded to explicit `:443` fails closed BEFORE URL normalization.
    const port443Catalog = structuredClone(catalog);
    for (const model of Object.values(port443Catalog.deepseek!.models)) {
      if (model.api && typeof model.api === "object") {
        for (const ep of Object.values(model.api as Record<string, { base_url?: string }>)) {
          if (ep?.base_url) ep.base_url = "https://api.deepseek.com:443/v1";
        }
      }
    }
    const explicitPort = resolveApiKeyHosts({
      assignments: ApiKeyHostsFile.parse({ deepseek: { hosts: [{ host: "api.deepseek.com", reason: "test" }] } }),
      upstream,
      before,
      catalog: port443Catalog,
      directoryProviders,
    });
    expect(explicitPort.errors.some((e) => e.includes("api.deepseek.com") && e.includes(":443"))).toBe(true);

    // Reviewed alias without explicit evidence is rejected at schema parse time.
    expect(
      ApiKeyHostsFile.safeParse({
        togetherai: { hosts: [{ host: "api.together.ai", alias: true, reason: "missing evidence" }] },
      }).success,
    ).toBe(false);
  });
});

describe("3. Live published V3 9-pair golden parity, determinism & host-only dataset_version change", () => {
  it("publishes the exact 9 reviewed pairs across 8 access:'api' headers, omits unmapped/unreviewed hosts, and keeps all envelopes consistent", () => {
    const meta = Meta.parse(JSON.parse(readFileSync(join(PUBLISHED, "v3/meta.json"), "utf8")));
    expect(meta.contract_version).toBe(3);

    const mapped = meta.providers.filter((p) => p.api_key_hosts !== undefined);
    expect(mapped).toHaveLength(8);
    for (const header of mapped) {
      expect(header.access, header.id).toBe("api");
      expect(meta.directory.providers, header.id).toContain(header.id);
    }

    const actualPairs = mapped
      .flatMap((p) => p.api_key_hosts!.map((host) => [host, p.id] as const))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    expect(actualPairs).toEqual(EXPECTED_GOLDEN_PAIRS);

    // Together carries both hosts in ascending ASCII order; Fireworks omits unreviewed regional us.api.fireworks.ai.
    expect(meta.providers.find((p) => p.id === "togetherai")?.api_key_hosts).toEqual(["api.together.ai", "api.together.xyz"]);
    expect(meta.providers.find((p) => p.id === "fireworks-ai")?.api_key_hosts).toEqual(["api.fireworks.ai"]);

    // Unmapped providers omit api_key_hosts completely (never null or empty array).
    const unmapped = meta.providers.filter((p) => p.api_key_hosts === undefined);
    expect(unmapped.length).toBeGreaterThan(300);
    for (const p of unmapped) expect("api_key_hosts" in p).toBe(false);

    // Every published reading shard matches the exact snapshot version/timestamp and carries zero api_key_hosts fields.
    const shardFiles = readdirSync(join(PUBLISHED, "v3/readings")).filter((f) => f.endsWith(".json")).sort();
    expect(shardFiles.length).toBe(meta.directory.providers.length);
    for (const file of shardFiles) {
      const env = One(ProviderReadings).parse(JSON.parse(readFileSync(join(PUBLISHED, "v3/readings", file), "utf8")));
      expect(env.meta.contract_version, file).toBe(3);
      expect(env.meta.dataset_version, file).toBe(meta.dataset_version);
      expect(env.meta.generated_at, file).toBe(meta.generated_at);
    }
  });

  it("produces deterministic repeated builds and changes dataset_version on a host-only edit", () => {
    const makeCopy = (mutateHosts?: (doc: Record<string, { hosts: Array<{ host: string; alias?: true; reason: string; evidence?: unknown[] }> }>) => void) => {
      const dir = tempDataDir();
      for (const name of ["upstream", "sources", "pi", "examples", "sync-status.json"]) {
        symlinkSync(join(DATA, name), join(dir, name));
      }
      mkdirSync(join(dir, "authored"), { recursive: true });
      for (const name of readdirSync(join(DATA, "authored"))) {
        if (name === "api-key-hosts.yaml") continue;
        symlinkSync(join(DATA, "authored", name), join(dir, "authored", name));
      }
      if (mutateHosts) {
        const parsed = parseYaml(readFileSync(join(DATA, "authored/api-key-hosts.yaml"), "utf8")) as Record<
          string,
          { hosts: Array<{ host: string; alias?: true; reason: string; evidence?: unknown[] }> }
        >;
        mutateHosts(parsed);
        writeFileSync(join(dir, "authored/api-key-hosts.yaml"), stringifyYaml(parsed));
      } else {
        copyFileSync(join(DATA, "authored/api-key-hosts.yaml"), join(dir, "authored/api-key-hosts.yaml"));
      }
      return dir;
    };

    const at = "2026-12-21T16:00:00.000Z";
    const dir1 = makeCopy();
    const run1 = publish({ dataDir: dir1, rootDir: ROOT, now: () => new Date(at), v3: true });
    expect(run1.ok, run1.errors.join("; ")).toBe(true);
    const meta1Bytes = readFileSync(join(dir1, "published/v3/meta.json"), "utf8");
    const meta1 = Meta.parse(JSON.parse(meta1Bytes));

    // Repeated publication at same timestamp is byte-identical.
    const run1Repeat = publish({ dataDir: dir1, rootDir: ROOT, now: () => new Date(at), v3: true });
    expect(run1Repeat.ok).toBe(true);
    expect(readFileSync(join(dir1, "published/v3/meta.json"), "utf8")).toBe(meta1Bytes);

    // Host-only edit (dropping api.together.ai alias) changes dataset_version while keeping directory and readings data unchanged.
    const dir2 = makeCopy((doc) => {
      doc.togetherai!.hosts = doc.togetherai!.hosts.filter((h) => h.host !== "api.together.ai");
    });
    const run2 = publish({ dataDir: dir2, rootDir: ROOT, now: () => new Date(at), v3: true });
    expect(run2.ok, run2.errors.join("; ")).toBe(true);
    const meta2 = Meta.parse(JSON.parse(readFileSync(join(dir2, "published/v3/meta.json"), "utf8")));

    expect(meta2.dataset_version).not.toBe(meta1.dataset_version);
    expect(meta2.directory).toEqual(meta1.directory);
    expect(meta2.counts).toEqual(meta1.counts);
    expect(meta2.providers.find((p) => p.id === "togetherai")?.api_key_hosts).toEqual(["api.together.xyz"]);

    const together1 = One(ProviderReadings).parse(JSON.parse(readFileSync(join(dir1, "published/v3/readings/togetherai.json"), "utf8")));
    const together2 = One(ProviderReadings).parse(JSON.parse(readFileSync(join(dir2, "published/v3/readings/togetherai.json"), "utf8")));
    expect(together2.meta.dataset_version).toBe(meta2.dataset_version);
    expect(together2.data).toEqual(together1.data);
  }, 120_000);

  it("reports request warnings once on host-validation failure while keeping the earlier request-error branch intact", () => {
    const makeMinimalData = (opts: { requestError?: boolean }) => {
      const dir = tempDataDir();
      mkdirSync(join(dir, "upstream", "providers"), { recursive: true });
      mkdirSync(join(dir, "authored", "provider-docs"), { recursive: true });
      copyFileSync(join(DATA, "upstream/meta.json"), join(dir, "upstream/meta.json"));
      copyFileSync(join(DATA, "upstream/providers/deepseek.json"), join(dir, "upstream/providers/deepseek.json"));
      for (const file of ["access.yaml", "routes.yaml", "catalog-rules.yaml"]) {
        copyFileSync(join(DATA, "authored", file), join(dir, "authored", file));
      }
      // Unmatched provider-docs request entry triggers a request warning (`provider-docs-orphan`).
      writeFileSync(
        join(dir, "authored/provider-docs/deepseek-test.yaml"),
        stringifyYaml({
          id: "deepseek-test-docs",
          name: "DeepSeek test docs",
          providers: ["deepseek"],
          pages: {
            thinking: { url: "https://api-docs.deepseek.com/guides/reasoning_model", read: "2026-12-21" },
          },
          models: {},
          request: {
            "chat-completions": {
              page: "thinking",
              api_version: "v1",
              models: {
                "nonexistent-model": { row: "Nonexistent Model", thinking_types: { adaptive: true } },
              },
            },
          },
        }),
      );
      // Host assignment without catalog evidence triggers resolveApiKeyHosts failure.
      writeFileSync(
        join(dir, "authored/api-key-hosts.yaml"),
        stringifyYaml({
          deepseek: {
            hosts: [{ host: "missing.deepseek.com", reason: "regression test host validation failure" }],
          },
        }),
      );
      if (opts.requestError) {
        writeFileSync(
          join(dir, "authored/request-apis.yaml"),
          stringifyYaml({
            "ghost-provider": {
              "chat-completions": {
                api_version: "v1",
                reason: "regression test request-api-orphan error",
                evidence: [{ kind: "documented", url: "https://api-docs.deepseek.com/", date: "2026-12-21", note: "test" }],
              },
            },
          }),
        );
      }
      return dir;
    };

    const at = () => new Date("2026-12-21T16:00:00.000Z");

    // Combined request warning + host validation failure: warning must appear exactly once.
    const hostFailure = publish({ dataDir: makeMinimalData({}), rootDir: ROOT, now: at, v3: true });
    expect(hostFailure.ok).toBe(false);
    expect(hostFailure.errors.some((e) => e.includes("missing.deepseek.com"))).toBe(true);
    const orphanWarnings = hostFailure.issues.filter(
      (issue) => issue.code === "provider-docs-orphan" && issue.target === "deepseek-test-docs#request.chat-completions.nonexistent-model",
    );
    expect(orphanWarnings).toHaveLength(1);

    // Earlier request-error branch still stops before host validation and returns request issues once.
    const requestFailure = publish({ dataDir: makeMinimalData({ requestError: true }), rootDir: ROOT, now: at, v3: true });
    expect(requestFailure.ok).toBe(false);
    expect(requestFailure.errors.some((e) => e.includes("request-apis.yaml#ghost-provider"))).toBe(true);
    expect(requestFailure.errors.some((e) => e.includes("missing.deepseek.com"))).toBe(false);
    expect(
      requestFailure.issues.filter(
        (issue) => issue.code === "provider-docs-orphan" && issue.target === "deepseek-test-docs#request.chat-completions.nonexistent-model",
      ),
    ).toHaveLength(1);
    expect(requestFailure.issues.filter((issue) => issue.code === "request-api-orphan")).toHaveLength(1);
  });
});
