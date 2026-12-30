// The consistency check's own parts (scripts/check-clients.ts, scripts/lib/clients-check/): the ports it refuses,
// what counts as a difference, the routes and cases it works out from the data, and the Provimux column (what it names,
// read from the gateway's protocol-3 list, or a contract-2 answer of a gateway older than it), and the clients' job
// folder a run removes (the CLI on stand-in checkouts). The check itself needs the other repositories and a gateway,
// and is run by hand; it is not part of `npm run check` nor of Publish.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { collectExamplesChecksums, fetchV3Answers, loadV3Published, sha256Hex } from "../scripts/lib/clients-check/answers.ts";
import { CLIENT_MODULES } from "../scripts/lib/clients-check/client-runner.ts";
import { COLUMNS, differenceOf, FAILING, KINDS, NO_EXPECTED, NOT_LISTED } from "../scripts/lib/clients-check/compare.ts";
import {
  assertPortAllowed,
  freePort,
  isProtocol3List,
  loadGatewayAnswers,
  PROVIMUX_READINGS_PROVIDERS,
  readContract2Answer,
  readForecast,
  readProtocol3List,
  readScratchGateway,
  REFUSED_PORTS,
  SCRATCH_ACCOUNTS,
  SCRATCH_GOOGLE_ULTRA_CLIENT,
  TOGETHER_ALIAS_BASE_URL,
  TOGETHER_PRIMARY_BASE_URL,
  savedAnswer,
  scratchAccountsWithTogetherAlias,
  scratchConfig,
  scratchKeys,
  scratchLogins,
  scratchOffering,
  scratchReadingsCache,
  sourceText,
  type GatewayAnswers,
  type GatewayList,
} from "../scripts/lib/clients-check/gateway.ts";
import { accountMarkerProblems, addsNullRows, gatewayDifferences, gatewayNamesOf, gatewayRows, provimuxColumn, provimuxEntryOf, rowCounts, unroutedRows, UNNAMED_TYPES, type RowOf } from "../scripts/lib/clients-check/provimux-names.ts";
import { emptyCounts, reportText, type Report } from "../scripts/lib/clients-check/report.ts";
import { GROUPS, PROVIMUX_KEY_PROVIDERS, PROVIMUX_LOGIN_PROVIDERS, routesOf, UNLISTED_PI_MODEL, unreachedSubscriptions } from "../scripts/lib/clients-check/routes.ts";
import { entriesOf, type Dataset } from "../scripts/lib/reference-reader.ts";
import { ROOT, tempDataDir } from "./helpers.ts";

const examples = JSON.parse(readFileSync(join(ROOT, "tests", "fixtures", "reading-examples-v1.json"), "utf8")) as { dataset: Dataset };

describe("the scratch gateway", () => {
  it("never uses 8317 or 8787", async () => {
    expect([...REFUSED_PORTS].sort()).toEqual([8317, 8787]);
    for (const port of [8317, 8787]) {
      expect(() => assertPortAllowed(port)).toThrow(/refused/);
      expect(() => scratchConfig({ port, folder: "/tmp/x", clientKey: "c" })).toThrow(/refused/);
    }
    const port = await freePort();
    expect(REFUSED_PORTS.has(port)).toBe(false);
  });

  it("is configured with a client key made for the run, answered-by on and no management key, on 127.0.0.1", () => {
    const config = scratchConfig({ port: 41234, folder: "/tmp/check", clientKey: "made-for-the-run" });
    expect(config).toContain('host: "127.0.0.1"');
    expect(config).toContain("port: 41234");
    expect(config).toContain('    - "made-for-the-run"');
    expect(config).not.toContain("secret-key");
    expect(config).toContain("published-lists: true");
    expect(config).toContain("answered-by: true");
    expect(config).toContain('auth-dir: "/tmp/check/auths"');
    expect(config).not.toMatch(/api-keys:\n\s+(claude|codex|gemini):/);
    // The Google AI Ultra login's executor is off without an OAuth client: a made-up one, as made up as the accounts.
    expect(config).toContain(["  providers:", "    google-ultra:", '      client-id: "check-clients-not-a-credential"', '      client-secret: "check-clients-not-a-credential"', '      client-version: "check-clients-not-a-client"'].join("\n"));
    expect(SCRATCH_GOOGLE_ULTRA_CLIENT).toEqual({ "client-id": "check-clients-not-a-credential", "client-secret": "check-clients-not-a-credential", "client-version": "check-clients-not-a-client" });
    const offline = scratchConfig({ port: 41234, folder: "/tmp/check", clientKey: "made-for-the-run", proxyUrl: "http://127.0.0.1:41235" });
    expect(offline).toContain('requests:\n  proxy-url: "http://127.0.0.1:41235"');
  });

  it("seeds Provimux's format-2 readings cache from a verified v3 publication", () => {
    expect(PROVIMUX_READINGS_PROVIDERS).toContain("kimi-code-plan-global");
    expect(PROVIMUX_READINGS_PROVIDERS).toContain("google-ai-ultra");
    expect(PROVIMUX_READINGS_PROVIDERS).toHaveLength(Object.keys(SCRATCH_ACCOUNTS).length + 1);
    const meta = {
      contract_version: 3,
      dataset_version: "1234567890abcdef",
      generated_at: "2026-12-16T07:43:44.020Z",
      directory: { providers: ["anthropic", "deepseek", "other-provider"] },
    };
    const cache = JSON.parse(
      scratchReadingsCache(meta, [
        { provider: "anthropic", readings: [{ model: "claude-opus-5-5" }] },
        { provider: "deepseek", readings: [] },
        { provider: "other-provider", readings: [] },
      ]),
    ) as {
      format: number;
      checked_at: string;
      meta: { etag: null; body: typeof meta };
      providers: Record<string, { etag: null; body: { meta: Record<string, unknown>; data: { provider: string; readings: unknown[] } } }>;
    };
    expect(cache.format).toBe(2);
    expect(cache.checked_at).toBe(meta.generated_at);
    expect(cache.meta).toEqual({ etag: null, body: meta });
    expect(Object.keys(cache.providers).sort()).toEqual(["anthropic", "deepseek"]);
    expect(cache.providers.anthropic?.body).toEqual({
      meta: { contract_version: 3, dataset_version: meta.dataset_version, generated_at: meta.generated_at },
      data: { provider: "anthropic", readings: [{ model: "claude-opus-5-5" }] },
    });
    expect(() => scratchReadingsCache(meta, [{ provider: "anthropic", readings: [] }])).toThrow(/missing readings shard for Provimux provider deepseek/);
  });

  it("its accounts are made up, and every one sends through the sink", () => {
    const sink = "http://127.0.0.1:18542";
    const logins = scratchLogins(sink);
    expect(Object.keys(logins).sort()).toEqual(["antigravity.json", "claude.json", "codex.json", "copilot.json", "devin.json", "google-ultra.json", "meta.json"]);
    for (const [name, text] of Object.entries(logins)) {
      const login = JSON.parse(text) as Record<string, string>;
      expect(`${login.type}.json`).toBe(name);
      expect(login.proxy_url).toBe(sink);
      expect(login.access_token).toMatch(/^check-clients-(sk-ant-oat-)?not-a-credential$/);
      expect(login.expired).toBe("2099-01-01T00:00:00Z");
    }
    // What Provimux knows a Claude login and a ChatGPT workspace by; without them it adds no lifetime and pins nothing.
    expect(JSON.parse(logins["claude.json"]!)).toMatchObject({ access_token: expect.stringContaining("sk-ant-oat") as string });
    expect(JSON.parse(logins["codex.json"]!)).toHaveProperty("account_id");
    const keys = scratchKeys(sink, { deepseek: ["deepseek-chat"], google: ["gemini-x"] });
    const credentials = [...keys.matchAll(/api-key: "([^"]+)"/g)].map((one) => one[1]);
    const proxies = [...keys.matchAll(/proxy-url: "([^"]+)"/g)].map((one) => one[1]);
    expect(credentials.length).toBeGreaterThan(0);
    expect(new Set(credentials)).toEqual(new Set(["check-clients-not-a-credential"]));
    expect(proxies).toEqual(credentials.map(() => sink));
    // Every key offers exactly the models written for it; one with none is left out: its list would be the vendor's.
    expect(keys).toContain('name: "deepseek"');
    expect(keys).toContain(["gemini:", '    - name: "check-clients-gemini"', "      fixed-models: true", "      models:", '        - name: "gemini-x"'].join("\n"));
    expect(keys).not.toContain('name: "openrouter"');
    expect(keys).not.toContain("check-clients-claude");
    // Every provider the request map names has its account.
    expect(Object.keys(SCRATCH_ACCOUNTS).sort()).toEqual(["anthropic", "antigravity", "cerebras", "claude-subscription", "deepseek", "devin", "fireworks-ai", "github-copilot", "google", "google-ai-ultra", "google-vertex", "groq", "meta-subscription", "mistral", "moonshotai", "openai", "openai-codex", "openrouter", "togetherai", "xai"]);
    // Google AI Ultra is the gateway's google-ultra login, a Gemini key stays google's gemini key.
    expect(SCRATCH_ACCOUNTS["google-ai-ultra"]).toEqual({ row: { provider: "google-ultra", kind: "oauth" }, login: "google-ultra" });
    expect(SCRATCH_ACCOUNTS.google).toEqual({ row: { provider: "gemini", kind: "apikey" }, key: { group: "gemini" } });
  });

  it("its list has settled once every account that offers a model has its rows: no login whose list is only the vendor's, no key with no model", () => {
    expect(scratchOffering({ deepseek: ["deepseek-chat"], google: [] })).toEqual([
      { provider: "claude", kind: "oauth" },
      { provider: "codex", kind: "oauth" },
      { provider: "devin", kind: "oauth" },
      { provider: "meta", kind: "oauth" },
      { provider: "google-ultra", kind: "oauth" },
      { provider: "openai-compatible-deepseek", kind: "apikey" },
    ]);
  });

  it("swaps Together's base URL cleanly to api.together.ai in an isolated fixture with the same model set and zero pool ambiguity", () => {
    const sink = "http://127.0.0.1:18542";
    const models = {
      deepseek: ["deepseek-chat"],
      togetherai: ["deepseek-ai/DeepSeek-V3", "meta-llama/Llama-3.3-70B-Instruct-Turbo"],
    };
    const aliasAccounts = scratchAccountsWithTogetherAlias();
    // Exact same 20 providers in the same order, identical row identity, only togetherai's base URL changed.
    expect(Object.keys(aliasAccounts)).toEqual(Object.keys(SCRATCH_ACCOUNTS));
    expect(SCRATCH_ACCOUNTS.togetherai?.key?.base).toBe(TOGETHER_PRIMARY_BASE_URL);
    expect(aliasAccounts.togetherai?.key?.base).toBe(TOGETHER_ALIAS_BASE_URL);
    expect(aliasAccounts.togetherai?.row).toEqual(SCRATCH_ACCOUNTS.togetherai?.row);
    for (const [provider, account] of Object.entries(SCRATCH_ACCOUNTS)) {
      if (provider === "togetherai") continue;
      expect(aliasAccounts[provider]).toEqual(account);
    }
    // Mutating the isolated copy never leaks back into SCRATCH_ACCOUNTS.
    aliasAccounts.togetherai!.row.provider = "mutated";
    expect(SCRATCH_ACCOUNTS.togetherai?.row.provider).toBe("openai-compatible-togetherai");

    const cleanAlias = scratchAccountsWithTogetherAlias();
    const primaryKeys = scratchKeys(sink, models);
    const aliasKeys = scratchKeys(sink, models, cleanAlias);
    expect(primaryKeys).toContain(`base-url: "${TOGETHER_PRIMARY_BASE_URL}"`);
    expect(primaryKeys).not.toContain(TOGETHER_ALIAS_BASE_URL);
    expect(aliasKeys).toContain(`base-url: "${TOGETHER_ALIAS_BASE_URL}"`);
    expect(aliasKeys).not.toContain(TOGETHER_PRIMARY_BASE_URL);
    // Swapping back the single base-url line reproduces the primary fixture byte-for-byte (same models, single account block).
    expect(aliasKeys.replace(TOGETHER_ALIAS_BASE_URL, TOGETHER_PRIMARY_BASE_URL)).toBe(primaryKeys);
    expect(aliasKeys.match(/name: "togetherai"/g)).toHaveLength(1);
    expect(scratchLogins(sink, cleanAlias)).toEqual(scratchLogins(sink));
    expect(scratchOffering(models, cleanAlias)).toEqual(scratchOffering(models));
    expect(() => scratchAccountsWithTogetherAlias({ anthropic: SCRATCH_ACCOUNTS.anthropic! })).toThrow(/no togetherai key account/);
  });

  it("keeps routes.ts as an independent inventory of seven login and 13 key providers", () => {
    expect(PROVIMUX_LOGIN_PROVIDERS).toHaveLength(7);
    expect(PROVIMUX_KEY_PROVIDERS).toHaveLength(13);
    const overlap = PROVIMUX_LOGIN_PROVIDERS.filter((provider) => (PROVIMUX_KEY_PROVIDERS as readonly string[]).includes(provider));
    expect(overlap).toEqual([]);
    expect([...PROVIMUX_LOGIN_PROVIDERS, ...PROVIMUX_KEY_PROVIDERS].sort()).toEqual(Object.keys(SCRATCH_ACCOUNTS).sort());
    // routes.ts must stay strictly independent of gateway fixtures, subprocess control, and generated actuals.
    const routesSource = readFileSync(join(ROOT, "scripts", "lib", "clients-check", "routes.ts"), "utf8");
    expect(routesSource).not.toMatch(/from\s+["']\.\/gateway/);
    expect(routesSource).not.toContain("does not ask for yet");
  });
});

describe("what counts as a difference", () => {
  it("guessed, missing, differs, and agreement", () => {
    expect(differenceOf(null, 4)).toBe("guessed");
    expect(differenceOf(4, null)).toBe("missing");
    expect(differenceOf(4, 5)).toBe("differs");
    expect(differenceOf(4, 4)).toBeUndefined();
    expect(differenceOf(null, null)).toBeUndefined();
    expect(differenceOf(["high", "low"], ["low", "high"])).toBeUndefined();
    expect(differenceOf("api", "subscription")).toBe("differs");
  });

  it("three columns, and no kind of contract 1", () => {
    expect(COLUMNS).toEqual(["provimux", "pi_provimux", "pi_cache_keeper"]);
    expect(KINDS).toEqual(["guessed", "differs", "missing", "not held", NO_EXPECTED, NOT_LISTED]);
    expect([...FAILING]).toEqual(["guessed", "differs", "missing", "not held"]);
  });

  it("a client's 0 is unknown or 0, never a value it guessed", () => {
    expect(differenceOf(null, 0, true)).toBeUndefined();
    expect(differenceOf(0, 0, true)).toBeUndefined();
    expect(differenceOf(2, 0, true)).toBe("missing");
    expect(differenceOf(null, 0)).toBe("guessed");
  });
});

describe("the routes and their cases, from the data", () => {
  const routes = routesOf(examples.dataset);
  const byId = new Map(routes.map((one) => [one.id, one]));

  it("Pi's routes with a key and with a login", () => {
    expect(byId.get("acme/acme-large (key)")?.group).toBe("pi_key");
    expect(byId.get("acme/mini (key)")?.route).toEqual({ kind: "pi_key", pi_provider: "acme", pi_model: "mini" });
    expect(byId.get("acme/acme-large (login)")?.group).toBe("pi_login");
  });

  it("the unlisted case of every Pi route and way in is the made-up model, which reaches no entry and no listed model", () => {
    const unlisted = routes.filter((one) => one.group === "no_entry" && one.route.kind !== "provimux");
    expect(unlisted.map((one) => [one.id, one.route])).toEqual([
      [`acme/${UNLISTED_PI_MODEL} (key, no entry)`, { kind: "pi_key", pi_provider: "acme", pi_model: UNLISTED_PI_MODEL }],
      [`acme/${UNLISTED_PI_MODEL} (login, no entry)`, { kind: "pi_login", pi_provider: "acme", pi_model: UNLISTED_PI_MODEL }],
      [`other/${UNLISTED_PI_MODEL} (key, no entry)`, { kind: "pi_key", pi_provider: "other", pi_model: UNLISTED_PI_MODEL }],
      [`google/${UNLISTED_PI_MODEL} (key, no entry)`, { kind: "pi_key", pi_provider: "google", pi_model: UNLISTED_PI_MODEL }],
    ]);
    for (const one of unlisted) expect(entriesOf(examples.dataset, one.route), one.id).toEqual([]);
  });

  it("stops where the made-up model is any entry's id, or a Pi route to it reaches an entry or a listed model", () => {
    const summaries = examples.dataset.summaries as Array<{ ref: string; provider: string; model: string; pi: unknown }>;
    const large = summaries.find((one) => one.ref === "acme/acme-large")!;
    // An entry with the id, on a provider of a Pi route or of none.
    for (const provider of ["acme", "nobody"]) {
      const entry = { ...examples.dataset, summaries: [...summaries, { ...large, ref: `${provider}/${UNLISTED_PI_MODEL}`, provider, model: UNLISTED_PI_MODEL, pi: null }] };
      expect(() => routesOf(entry), provider).toThrow(`the entry ${provider}/${UNLISTED_PI_MODEL} has the unlisted Pi model's id: it must be one no entry or listed model has`);
    }
    // An entry Pi names by the id, under another of its own.
    const alias = { ...examples.dataset, summaries: summaries.map((one) => (one === large ? { ...one, pi: { ref: `acme/${UNLISTED_PI_MODEL}` } } : one)) };
    expect(() => routesOf(alias)).toThrow(`acme/${UNLISTED_PI_MODEL} (pi_key) reaches acme/acme-large: the unlisted Pi model's id must be one no entry or listed model has`);
    const listings = (examples.dataset.listings as Array<{ provider: string; models: unknown[] }>).map((one) => (one.provider === "acme-plan" ? { ...one, models: [...one.models, { id: UNLISTED_PI_MODEL, entry: null }] } : one));
    const listed = { ...examples.dataset, listings };
    expect(() => routesOf(listed)).toThrow(`acme/${UNLISTED_PI_MODEL} (pi_login) reaches acme-plan/${UNLISTED_PI_MODEL}`);
  });

  it("each fact the entry's data distinguishes varied alone, then each threshold at its edge with no option and with each option", () => {
    const large = byId.get("acme/acme-large (key)")!.cases;
    expect(large.map((one) => one.label)).toEqual([
      "base",
      "input > 200000",
      "lifetime 5m",
      "lifetime 1h",
      "at 2027-02-01T00:00:00Z",
      "input = 200000",
      "lifetime 5m, input = 200000",
      "lifetime 5m, input > 200000",
      "lifetime 1h, input = 200000",
      "lifetime 1h, input > 200000",
    ]);
    expect(large.find((one) => one.label === "lifetime 1h, input = 200000")!.situation).toEqual({ input_tokens: 200000, lifetime: "1h", service_tier: null, at: large[0]!.situation.at });
    expect(large.find((one) => one.label === "lifetime 1h, input > 200000")!.situation).toEqual({ input_tokens: 200001, lifetime: "1h", service_tier: null, at: large[0]!.situation.at });
    expect(byId.get("acme/acme-fast (key)")!.cases.map((one) => one.label)).toEqual(["base", "input > 100000", "tier priority", "input = 100000", "tier priority, input = 100000", "tier priority, input > 100000"]);
  });

  it("says which subscription entries no route reaches", () => {
    // acme-plan is no provider Provimux names, and Pi's login reaches both of its entries.
    expect(unreachedSubscriptions(examples.dataset, routes)).toEqual([]);
    expect(unreachedSubscriptions(examples.dataset, routes.filter((one) => one.group !== "pi_login"))).toEqual(["acme-plan/acme-large", "acme-plan/acme-old", "acme-plan/acme-pro"]);
  });

  it("--only keeps the routes of a provider or a ref", () => {
    const only = routesOf(examples.dataset, "acme-plan");
    expect(only.map((one) => one.id).sort()).toEqual(["acme/acme-large (login)", "acme/acme-old (login)", "acme/acme-pro (login)"]);
  });
});

describe("the cases of a route whose two entries state thresholds and options", () => {
  // A login entry and the API entry its price_from names, one name on two accounts. Between them: thresholds 0, 1000
  // (stated by both, out of order, one from the safe price's statement) and 1001, a lifetime both offer, a service tier
  // offered twice, a control that is neither, and a next change.
  const at = "2026-12-01T00:00:00Z";
  const change = "2027-03-01T00:00:00Z";
  const entry = (ref: string, access: string, priceFrom: string | null, price: object, statement: object, items: object[]) => {
    const [provider, model] = ref.split("/");
    return { ref, provider, model, access, price_from: priceFrom, pi: null, price_at_publication: price, safe: { price: statement }, request_controls: { items } };
  };
  const dataset: Dataset = {
    meta: { generated_at: at },
    summaries: [
      entry("anthropic/m", "api", null, { next_change: { at: change }, tiers: [{ input_tokens_above: 1000 }, { input_tokens_above: 0 }] }, { source: null, sources: [] }, [
        { id: "cache.retention", options: [{ value: null }, { value: "5m" }, { value: "1h" }] },
      ]),
      entry("claude-subscription/m", "subscription", "anthropic/m", { next_change: null }, { source: "docs", sources: [{ source: "docs", tiers: [{ input_tokens_above: 1001 }, { input_tokens_above: 1000 }] }] }, [
        { id: "cache.retention", options: [{ value: "1h" }] },
        { id: "service_tier", options: [{ value: null }, { value: "priority" }, { value: "priority" }] },
        { id: "effort", options: [{ value: "high" }] },
      ]),
    ],
    listings: [],
    pi_providers: [],
  };
  const routes = routesOf(dataset);
  const factsOf = (id: string) => routes.find((one) => one.id === id)!.cases.map(({ label, situation }) => [label, situation.input_tokens, situation.lifetime, situation.service_tier, situation.at] as const);

  it("each fact alone first, as before; then each threshold at it and one above, alone and with each option alone; every request once", () => {
    const cases = factsOf("claude-subscription/m + anthropic/m");
    expect(cases).toEqual([
      ["base", 0, null, null, at],
      ["input > 1000", 1001, null, null, at],
      ["input > 1001", 1002, null, null, at],
      ["lifetime 1h", 0, "1h", null, at],
      ["tier priority", 0, null, "priority", at],
      ["input > 0", 1, null, null, at],
      ["lifetime 5m", 0, "5m", null, at],
      [`at ${change}`, 0, null, null, change],
      // 0 at the threshold is the base case, and 1001 is one above 1000: neither is asked twice.
      ["input = 1000", 1000, null, null, at],
      ["lifetime 1h, input > 0", 1, "1h", null, at],
      ["lifetime 1h, input = 1000", 1000, "1h", null, at],
      ["lifetime 1h, input > 1000", 1001, "1h", null, at],
      ["lifetime 1h, input > 1001", 1002, "1h", null, at],
      ["tier priority, input > 0", 1, null, "priority", at],
      ["tier priority, input = 1000", 1000, null, "priority", at],
      ["tier priority, input > 1000", 1001, null, "priority", at],
      ["tier priority, input > 1001", 1002, null, "priority", at],
      ["lifetime 5m, input > 0", 1, "5m", null, at],
      ["lifetime 5m, input = 1000", 1000, "5m", null, at],
      ["lifetime 5m, input > 1000", 1001, "5m", null, at],
      ["lifetime 5m, input > 1001", 1002, "5m", null, at],
    ]);
    // Distinct labels and distinct request facts; every threshold at it and one above under every option.
    expect(new Set(cases.map(([label]) => label)).size).toBe(cases.length);
    expect(new Set(cases.map(([, ...facts]) => JSON.stringify(facts))).size).toBe(cases.length);
    for (const [lifetime, tier] of [[null, null], ["1h", null], [null, "priority"], ["5m", null]]) {
      for (const size of [0, 1, 1000, 1001, 1002]) expect(cases.some(([, input, l, t, when]) => input === size && l === lifetime && t === tier && when === at), `${size} ${lifetime} ${tier}`).toBe(true);
    }
    // Never a lifetime and a service tier together, nor a date with a size or an option.
    expect(cases.filter(([, , lifetime, tier]) => lifetime !== null && tier !== null)).toEqual([]);
    expect(cases.filter(([, input, lifetime, tier, when]) => when !== at && (input !== 0 || lifetime !== null || tier !== null))).toEqual([]);
  });

  it("each route its own entries' thresholds and options; a route with none, the base case only", () => {
    expect(factsOf("anthropic/m").map(([label]) => label)).toEqual([
      "base",
      "input > 0",
      "input > 1000",
      "lifetime 5m",
      "lifetime 1h",
      `at ${change}`,
      "input = 1000",
      "lifetime 5m, input > 0",
      "lifetime 5m, input = 1000",
      "lifetime 5m, input > 1000",
      "lifetime 1h, input > 0",
      "lifetime 1h, input = 1000",
      "lifetime 1h, input > 1000",
    ]);
    expect(factsOf("claude-subscription/m").map(([label]) => label)).toEqual([
      "base",
      "input > 1000",
      "input > 1001",
      "lifetime 1h",
      "tier priority",
      "input = 1000",
      "lifetime 1h, input = 1000",
      "lifetime 1h, input > 1000",
      "lifetime 1h, input > 1001",
      "tier priority, input = 1000",
      "tier priority, input > 1000",
      "tier priority, input > 1001",
    ]);
    expect(factsOf("m on a anthropic key that names no entry")).toEqual([["base", 0, null, null, at]]);
  });
});

describe("the Provimux column on a contract-2 answer (a gateway older than protocol 3), read as before", () => {
  const dataset: Dataset = {
    meta: {},
    summaries: [
      { ref: "anthropic/claude-x", provider: "anthropic", model: "claude-x", request_controls: { items: [{ id: "cache.retention", options: [{ value: null }, { value: "5m" }, { value: "1h" }] }] } },
      { ref: "anthropic/claude-y", provider: "anthropic", model: "claude-y", request_controls: { items: [] } },
    ],
    listings: [{ provider: "anthropic", models: [{ id: "claude-x-latest", aliases: ["claude-x-alias"], variants: ["claude-x-high"], entry: { provider: "anthropic", model: "claude-x" } }] }],
    pi_providers: [],
  };
  const row = (expected: string | null, adds: Record<string, string> = {}) => ({ provider: "claude", kind: "apikey", account: "a.x", answered: [], expected, adds });
  const answer: GatewayList = readContract2Answer({
    contract: 2,
    data: [
      { id: "claude-x", accounts: [row("anthropic/claude-x", { "cache.retention": "1h" }), { provider: "claude", kind: "oauth", expected: "claude-subscription/claude-x" }] },
      { id: "claude-x-high", accounts: [row(null)] },
      { id: "claude-x-alias", accounts: [row("anthropic/claude-z", { "cache.retention": "2h" })] },
      { id: "claude-y", accounts: [row("anthropic/claude-y", { "cache.retention": "1h" })] },
    ],
  });
  // A contract-2 row, as the legacy reader gives it.
  const stated = (answered: Array<string | null>, expected: string | null = null): RowOf["row"] => ({ provider: "claude", kind: "apikey", forecast: { account: null, answered, expected, adds: {}, billing_mode: null } });

  it("an entry's names: its model id and its listing row's id, aliases and variants", () => {
    expect([...gatewayNamesOf(dataset, "anthropic/claude-x")].sort()).toEqual(["claude-x", "claude-x-alias", "claude-x-high", "claude-x-latest"]);
  });

  it("the rows of the made-up account of the entry's provider, under its names; none where it lists none", () => {
    expect(gatewayRows(dataset, answer, "anthropic/claude-x").map((one) => one.model)).toEqual(["claude-x", "claude-x-high", "claude-x-alias"]);
    expect(gatewayRows(dataset, answer, "anthropic/claude-w")).toEqual([]);
    expect(gatewayRows(dataset, answer, "acme/acme-large")).toEqual([]);
  });

  it("the entry expected against the entry itself, and what it adds against the control's options", () => {
    const x = gatewayDifferences(dataset, "anthropic/claude-x", gatewayRows(dataset, answer, "anthropic/claude-x"));
    expect(x).toEqual([
      { kind: "missing", case: "as claude-x-high", field: "entry", expected: "anthropic/claude-x", got: null },
      { kind: "differs", case: "as claude-x-alias", field: "entry", expected: "anthropic/claude-x", got: "anthropic/claude-z" },
      { kind: "differs", case: "as claude-x-alias", field: "adds.cache.retention", expected: ["5m", "1h"], got: "2h" },
    ]);
    const y = gatewayDifferences(dataset, "anthropic/claude-y", gatewayRows(dataset, answer, "anthropic/claude-y"));
    expect(y).toEqual([{ kind: "guessed", case: "as claude-y", field: "adds.cache.retention", expected: null, got: "1h" }]);
  });

  it("where the routing leaves a choice, no expected entry does not fail; an answer that names another still does", () => {
    const rows = (answered: Array<string | null>) => [{ model: "claude-x", row: stated(answered) }];
    expect(gatewayDifferences(dataset, "anthropic/claude-x", rows([]), true)).toEqual([{ kind: NO_EXPECTED, case: "as claude-x", field: "entry", expected: "anthropic/claude-x", got: null }]);
    expect(gatewayDifferences(dataset, "anthropic/claude-x", rows([]), false)[0]?.kind).toBe("missing");
    expect(gatewayDifferences(dataset, "anthropic/claude-x", rows(["anthropic/claude-x"]), true)).toEqual([]);
    expect(gatewayDifferences(dataset, "anthropic/claude-x", rows(["anthropic/claude-z"]), true)).toEqual([{ kind: "differs", case: "as claude-x, answered", field: "entry", expected: "anthropic/claude-x", got: "anthropic/claude-z" }]);
    expect(gatewayDifferences(dataset, "anthropic/claude-x", rows([null]), true)[0]?.kind).toBe("missing");
    expect(FAILING.has(NO_EXPECTED)).toBe(false);
    expect(FAILING.has(NOT_LISTED)).toBe(false);
    for (const [provider, account] of Object.entries(SCRATCH_ACCOUNTS)) {
      expect([provider, account.choice === true]).toEqual([provider, ["antigravity", "devin", "github-copilot", "meta-subscription", "google-vertex"].includes(provider)]);
      expect([provider, account.vendorList === true]).toEqual([provider, ["antigravity", "github-copilot"].includes(provider)]);
    }
  });

  it("a request kind whose answer names no entry (xAI's text-to-speech): no expected entry does not fail", () => {
    const speech: Dataset = { ...dataset, summaries: [{ ref: "xai/grok-tts", provider: "xai", model: "grok-tts", type: "speech" }, { ref: "xai/grok-5", provider: "xai", model: "grok-5", type: "chat" }] };
    const rows = (model: string, answered: string[]) => [{ model, row: { provider: "xai", kind: "apikey", forecast: { account: null, answered, expected: null, adds: {}, billing_mode: null } } }];
    expect(gatewayDifferences(speech, "xai/grok-tts", rows("grok-tts", []))).toEqual([{ kind: NO_EXPECTED, case: "as grok-tts", field: "entry", expected: "xai/grok-tts", got: null }]);
    expect(gatewayDifferences(speech, "xai/grok-tts", rows("grok-tts", ["xai/grok-5"]))[0]?.kind).toBe("differs");
    expect(gatewayDifferences(speech, "xai/grok-5", rows("grok-5", []))[0]?.kind).toBe("missing");
    expect([...UNNAMED_TYPES].sort()).toEqual(["audio", "image", "speech"]);
  });

  it("reports gateway rows with adds: null instead of skipping them silently", () => {
    const withNull = readContract2Answer({
      contract: 2,
      data: [
        {
          id: "claude-x",
          accounts: [
            { provider: "claude", kind: "oauth", account: "sub-1", expected: "claude-subscription/claude-x", adds: null },
            { provider: "claude", kind: "apikey", account: "key-1", expected: "anthropic/claude-x", adds: {} },
          ],
        },
        {
          id: "muse-ember",
          accounts: [
            { provider: "meta", kind: "oauth", expected: "meta-subscription/muse-ember-1.0", adds: null },
          ],
        },
      ],
    });
    expect(addsNullRows(withNull)).toEqual({
      rows: 2,
      total_rows: 3,
      sample: ["claude-x (claude:oauth:sub-1)", "muse-ember (meta:oauth)"],
    });
  });

  it("a contract-2 answer is read as contract 2, never as protocol 3, and the other way round", () => {
    expect(isProtocol3List({ contract: 2, data: [] })).toBe(false);
    expect(() => readProtocol3List({ contract: 2, data: [] })).toThrow(/not a protocol-3 list/);
    expect(() => readContract2Answer({ object: "list", gateway_protocol: 3, data: [] })).toThrow(/not a contract-2 answer/);
  });
});

// The rows a scratch build of the reviewed Provimux (7bab217: made-up accounts, no network) served on its negotiated
// protocol-3 list, verbatim: the four Google AI Ultra models and the login's alias gemini-flash-lite-latest (its Gemini
// key, Ultra login and Vertex rows), and one model of each other login that offers one.
type RawForecast = { gateway_protocol: number; account: string; model: string; answered: string[]; expected: string | null; adds: Record<string, string> | null; billing_mode: string | null };
type RawAccount = { provider: string; kind: string; priority: number; host: string | null; forecast: RawForecast | null };
type RawModel = { id: string; object: string; created?: number; owned_by: string; accounts: RawAccount[] };
const RAW_ULTRA: RawModel[] = [
  {"accounts":[{"provider":"gemini","kind":"apikey","priority":0,"host":null,"forecast":{"gateway_protocol":3,"account":"a.oqwlrlgym3uvs7dwhxl4","model":"gemini-3.5-flash-lite","answered":[],"expected":"google/gemini-3.5-flash-lite","adds":{},"billing_mode":null}},{"provider":"google-ultra","kind":"oauth","priority":0,"host":null,"forecast":{"gateway_protocol":3,"account":"s.azmadv3l2xrsfe4z7fzd","model":"gemini-3.5-flash-lite","answered":[],"expected":"google-ai-ultra/gemini-3.5-flash-lite","adds":{},"billing_mode":null}},{"provider":"vertex","kind":"apikey","priority":0,"host":null,"forecast":{"gateway_protocol":3,"account":"a.sy45af554tcu4ay3g7vj","model":"gemini-3.5-flash-lite","answered":[],"expected":null,"adds":{},"billing_mode":null}}],"created":1797080733,"id":"gemini-3.5-flash-lite","object":"model","owned_by":"google"},
  {"accounts":[{"provider":"gemini","kind":"apikey","priority":0,"host":null,"forecast":{"gateway_protocol":3,"account":"a.oqwlrlgym3uvs7dwhxl4","model":"gemini-4-carbon","answered":[],"expected":"google/gemini-4-carbon","adds":{},"billing_mode":null}},{"provider":"google-ultra","kind":"oauth","priority":0,"host":null,"forecast":{"gateway_protocol":3,"account":"s.azmadv3l2xrsfe4z7fzd","model":"gemini-4-carbon","answered":[],"expected":"google-ai-ultra/gemini-4-carbon","adds":{},"billing_mode":null}},{"provider":"vertex","kind":"apikey","priority":0,"host":null,"forecast":{"gateway_protocol":3,"account":"a.sy45af554tcu4ay3g7vj","model":"gemini-4-carbon","answered":[],"expected":null,"adds":{},"billing_mode":null}}],"created":1797080733,"id":"gemini-4-carbon","object":"model","owned_by":"google"},
  {"accounts":[{"provider":"gemini","kind":"apikey","priority":0,"host":null,"forecast":{"gateway_protocol":3,"account":"a.oqwlrlgym3uvs7dwhxl4","model":"gemini-4-hydrogen","answered":[],"expected":"google/gemini-4-hydrogen","adds":{},"billing_mode":null}},{"provider":"google-ultra","kind":"oauth","priority":0,"host":null,"forecast":{"gateway_protocol":3,"account":"s.azmadv3l2xrsfe4z7fzd","model":"gemini-4-hydrogen","answered":[],"expected":"google-ai-ultra/gemini-4-hydrogen","adds":{},"billing_mode":null}},{"provider":"vertex","kind":"apikey","priority":0,"host":null,"forecast":{"gateway_protocol":3,"account":"a.sy45af554tcu4ay3g7vj","model":"gemini-4-hydrogen","answered":[],"expected":null,"adds":{},"billing_mode":null}}],"created":1797080733,"id":"gemini-4-hydrogen","object":"model","owned_by":"google"},
  {"accounts":[{"provider":"gemini","kind":"apikey","priority":0,"host":null,"forecast":{"gateway_protocol":3,"account":"a.oqwlrlgym3uvs7dwhxl4","model":"gemini-4-neon","answered":[],"expected":"google/gemini-4-neon","adds":{},"billing_mode":null}},{"provider":"google-ultra","kind":"oauth","priority":0,"host":null,"forecast":{"gateway_protocol":3,"account":"s.azmadv3l2xrsfe4z7fzd","model":"gemini-4-neon","answered":[],"expected":"google-ai-ultra/gemini-4-neon","adds":{},"billing_mode":null}},{"provider":"vertex","kind":"apikey","priority":0,"host":null,"forecast":{"gateway_protocol":3,"account":"a.sy45af554tcu4ay3g7vj","model":"gemini-4-neon","answered":[],"expected":null,"adds":{},"billing_mode":null}}],"created":1797080733,"id":"gemini-4-neon","object":"model","owned_by":"google"},
  {"accounts":[{"provider":"gemini","kind":"apikey","priority":0,"host":null,"forecast":{"gateway_protocol":3,"account":"a.oqwlrlgym3uvs7dwhxl4","model":"gemini-flash-lite-latest","answered":[],"expected":"google/gemini-flash-lite-latest","adds":{},"billing_mode":null}},{"provider":"google-ultra","kind":"oauth","priority":0,"host":null,"forecast":{"gateway_protocol":3,"account":"s.azmadv3l2xrsfe4z7fzd","model":"gemini-flash-lite-latest","answered":[],"expected":"google-ai-ultra/gemini-flash-lite-latest","adds":{},"billing_mode":null}}],"created":1782864000,"id":"gemini-flash-lite-latest","object":"model","owned_by":"google"},
];
const RAW_LOGINS: RawModel[] = [
  {"accounts":[{"provider":"claude","kind":"oauth","priority":0,"host":null,"forecast":{"gateway_protocol":3,"account":"s.z5r7xxnvvliztmnkltoz","model":"claude-opus-4-5-20251101","answered":[],"expected":"claude-subscription/claude-opus-4-5-20251101","adds":{},"billing_mode":null}}],"created":1761955200,"id":"claude-opus-4-5-20251101","object":"model","owned_by":"anthropic"},
  {"accounts":[{"provider":"codex","kind":"oauth","priority":0,"host":null,"forecast":{"gateway_protocol":3,"account":"s.fxatnir2j2o2fzypu6df","model":"gpt-5.6-sol","answered":[],"expected":"openai-codex/gpt-5.6-sol","adds":{},"billing_mode":null}}],"created":1783616400,"id":"gpt-5.6-sol","object":"model","owned_by":"openai"},
  {"accounts":[{"provider":"devin","kind":"oauth","priority":0,"host":null,"forecast":{"gateway_protocol":3,"account":"s.6yhagjl7lh26q2nagckj","model":"devin/claude-sonnet-4-6-1m","answered":[],"expected":null,"adds":{},"billing_mode":null}}],"id":"devin/claude-sonnet-4-6-1m","object":"model","owned_by":"anthropic"},
  {"accounts":[{"provider":"meta","kind":"oauth","priority":0,"host":null,"forecast":{"gateway_protocol":3,"account":"a.pz2ypj4otu573mi7qwuh","model":"muse-spark-1.1","answered":[],"expected":null,"adds":{},"billing_mode":null}}],"created":1783555200,"id":"muse-spark-1.1","object":"model","owned_by":"meta"},
];
/** A protocol-3 list of these models, as served; `change` alters each account row (its forecast is a copy). */
const protocol3 = (models: RawModel[] = RAW_ULTRA, change: (account: RawAccount, model: string) => void = () => {}) => {
  const data = structuredClone(models);
  for (const model of data) for (const account of model.accounts) change(account, model.id);
  return { object: "list", gateway_protocol: 3, data };
};

describe("Google AI Ultra on gateway protocol 3: the login's routes, and the entry the gateway names on it", () => {
  // The four models providers.dev publishes on the login, each priced from Google's key entry of the same model, with
  // the controls and next price change their summaries carry; those key entries, Vertex's, and the key's alias entry.
  const ULTRA = ["gemini-3.5-flash-lite", "gemini-4-carbon", "gemini-4-hydrogen", "gemini-4-neon"];
  const summary = (provider: string, model: string) => ({
    ref: `${provider}/${model}`,
    provider,
    model,
    type: "chat",
    access: provider === "google-ai-ultra" ? "subscription" : "api",
    price_from: provider === "google-ai-ultra" ? `google/${model}` : null,
    pi: provider === "google-ai-ultra" ? { ref: `${provider}/${model}` } : null,
    price_at_publication: { next_change: model === "gemini-3.5-flash-lite" || model === "gemini-flash-lite-latest" ? null : { at: "2027-01-12T00:00:00Z" }, tiers: [] },
    safe: { price: { source: null, sources: [] } },
    request_controls: { items: [{ id: "cache.retention", options: [{ value: null }] }, { id: "service_tier", options: [{ value: null }] }] },
  });
  const dataset: Dataset = {
    meta: { generated_at: "2026-12-12T12:30:25.058Z" },
    summaries: [...ULTRA.map((model) => summary("google-ai-ultra", model)), ...ULTRA.map((model) => summary("google", model)), ...ULTRA.map((model) => summary("google-vertex", model)), summary("google", "gemini-flash-lite-latest")],
    listings: [{ provider: "google-ai-ultra", models: ULTRA.map((id) => ({ id, aliases: [], variants: [], entry: { provider: "google-ai-ultra", model: id } })) }],
    pi_providers: [{ pi_provider: "google-ai-ultra", api_key: null, login: { providers: ["google-ai-ultra"] } }],
  };
  const routes = routesOf(dataset);
  const byId = new Map(routes.map((one) => [one.id, one]));
  const ultra = SCRATCH_ACCOUNTS["google-ai-ultra"]!;
  const differencesOf = (list: GatewayList, ref: string) => gatewayDifferences(dataset, ref, gatewayRows(dataset, list, ref), SCRATCH_ACCOUNTS[ref.split("/")[0]!]!.choice === true, accountMarkerProblems(list));
  /** The rows the routes read, as check:clients collects them. */
  const readBy = (list: GatewayList) => new Set(routes.flatMap((one) => {
    const ref = provimuxEntryOf(one.route);
    return ref ? gatewayRows(dataset, list, ref).map((row) => row.row) : [];
  }));
  const PROVIDERS = new Set(["google-ai-ultra", "google", "google-vertex"]);
  const login = (change: (forecast: RawForecast, model: string, account: RawAccount) => void) => protocol3(RAW_ULTRA, (account, model) => {
    if (account.provider === "google-ultra") change(account.forecast!, model, account);
  });

  it("each entry of the login is a Provimux login route with its own cases, and a login route to the key entry it is priced from", () => {
    for (const model of ULTRA) {
      const ref = `google-ai-ultra/${model}`;
      expect(byId.get(ref)).toEqual({ id: ref, group: "provimux_login", route: { kind: "provimux", model, accounts: [{ access: "login", answered: [ref], expected: null, adds: {} }] }, cases: expect.any(Array) });
      expect(byId.get(ref)!.cases.map((one) => one.label)).toEqual(model === "gemini-3.5-flash-lite" ? ["base"] : ["base", "at 2027-01-12T00:00:00Z"]);
      expect(byId.get(`google-ai-ultra/${model} (login)`)?.group).toBe("pi_login");
      expect(byId.get(`google/${model}`)?.group).toBe("provimux_key");
      expect(byId.get(`${ref} + google/${model}`)?.route).toEqual({ kind: "provimux", model, accounts: [{ access: "login", answered: [ref], expected: null, adds: {} }, { access: "key", answered: [`google/${model}`], expected: null, adds: {} }] });
    }
    expect(byId.get("gemini-3.5-flash-lite on a google-ai-ultra login that names no entry")?.route).toEqual({ kind: "provimux", model: "gemini-3.5-flash-lite", accounts: [{ access: "login", answered: [], expected: null, adds: {} }] });
    // Provimux's login routes reach every entry of the login without Pi's.
    expect(unreachedSubscriptions(dataset, routes.filter((one) => one.group !== "pi_login"))).toEqual([]);
  });

  it("the login's account is listed from the gateway's catalog and states its entry: no choice, not the vendor's list only", () => {
    expect(ultra.choice).toBeUndefined();
    expect(ultra.vendorList).toBeUndefined();
    expect(scratchOffering({})).toContainEqual({ provider: "google-ultra", kind: "oauth" });
  });

  it("the reviewed gateway's own rows (verbatim): google-ai-ultra/<model> on the login, google/<model> on the key, Vertex leaves a choice", () => {
    const list = readProtocol3List(protocol3());
    expect(accountMarkerProblems(list).size).toBe(0);
    expect(rowCounts(list)).toEqual({ total: 14, forecast_null: 0, unreadable: 0 });
    for (const model of ULTRA) {
      const ref = `google-ai-ultra/${model}`;
      expect(gatewayRows(dataset, list, ref)).toEqual([{ model, row: { provider: "google-ultra", kind: "oauth", forecast: { account: "s.azmadv3l2xrsfe4z7fzd", answered: [], expected: ref, adds: {}, billing_mode: null } } }]);
      expect(differencesOf(list, ref)).toEqual([]);
      expect(gatewayRows(dataset, list, `google/${model}`).map((one) => [one.row.provider, one.row.forecast?.account])).toEqual([["gemini", "a.oqwlrlgym3uvs7dwhxl4"]]);
      expect(differencesOf(list, `google/${model}`)).toEqual([]);
      // Vertex: its own row only, which names no entry, the routing leaving a choice: listed, not failing.
      expect(gatewayRows(dataset, list, `google-vertex/${model}`).map((one) => one.row.provider)).toEqual(["vertex"]);
      expect(differencesOf(list, `google-vertex/${model}`)).toEqual([{ kind: NO_EXPECTED, case: `as ${model}`, field: "entry", expected: `google-vertex/${model}`, got: null }]);
    }
  });

  it("fails where the login names no entry or withholds its forecast (missing), or names the key's entry (differs)", () => {
    const all = (body: unknown) => {
      const list = readProtocol3List(body);
      return ULTRA.map((model) => differencesOf(list, `google-ai-ultra/${model}`));
    };
    const each = (kind: string, got: (model: string) => string | null, suffix: (model: string) => string = () => "") => ULTRA.map((model) => [{ kind, case: `as ${model}${suffix(model)}`, field: "entry", expected: `google-ai-ultra/${model}`, got: got(model) }]);
    // Before the mapping: the login's rows expect nothing. Missing, not "no expected": the login leaves no choice.
    expect(all(login((forecast) => (forecast.expected = null)))).toEqual(each("missing", () => null));
    // The forecast withheld: nothing is stated, and nothing is read into it.
    expect(all(login((_forecast, _model, account) => (account.forecast = null)))).toEqual(each("missing", () => null, () => ", forecast withheld"));
    // The key's entry, expected or answered.
    expect(all(login((forecast, model) => (forecast.expected = `google/${model}`)))).toEqual(each("differs", (model) => `google/${model}`));
    expect(all(login((forecast, model) => (forecast.answered = [`google/${model}`])))).toEqual(each("differs", (model) => `google/${model}`, () => ", answered"));
    // An answer that names no entry is no ref: protocol 3 has none, so the forecast cannot be read.
    expect(all(login((forecast) => (forecast.answered = [null as unknown as string])))).toEqual(each("missing", () => null, () => ", forecast unreadable: answered [null]"));
    // A forecast of another model, or of a shape protocol 3 does not have, cannot be read: missing, with why.
    expect(all(login((forecast) => (forecast.model = "gemini-other")))).toEqual(each("missing", () => null, (model) => `, forecast unreadable: model "gemini-other" on the list's ${model}`));
    expect(all(login((forecast) => (forecast.adds = { service_tier: "priority" })))).toEqual(each("missing", () => null, () => ', forecast unreadable: adds {"service_tier":"priority"}'));
    expect(FAILING.has("missing") && FAILING.has("differs")).toBe(true);
    // No row for the login: nothing to compare, which the check counts as "not held" (failing), since the login's list
    // is not the vendor's alone.
    const removed = readProtocol3List(protocol3(RAW_ULTRA.map((model) => ({ ...model, accounts: model.accounts.filter((account) => account.provider !== "google-ultra") }))));
    for (const model of ULTRA) expect(gatewayRows(dataset, removed, `google-ai-ultra/${model}`)).toEqual([]);
    expect(FAILING.has("not held")).toBe(true);
  });

  it("each account is read from its own rows, all of them: a second row, another account's marker, a key naming the login's entry", () => {
    // A second row of the login on one model, naming the key's entry: compared too (the first alone would pass).
    const twice = protocol3();
    const neon = twice.data.find((model) => model.id === "gemini-4-neon")!;
    const own = neon.accounts.find((account) => account.provider === "google-ultra")!;
    neon.accounts.push({ ...structuredClone(own), forecast: { ...own.forecast!, expected: "google/gemini-4-neon" } });
    expect(differencesOf(readProtocol3List(twice), "google-ai-ultra/gemini-4-neon")).toEqual([{ kind: "differs", case: "as gemini-4-neon", field: "entry", expected: "google-ai-ultra/gemini-4-neon", got: "google/gemini-4-neon" }]);
    // The login's rows carrying the Gemini key's marker: the forecast is another account's, on both.
    const shared = readProtocol3List(login((forecast) => (forecast.account = "a.oqwlrlgym3uvs7dwhxl4")));
    expect(differencesOf(shared, "google-ai-ultra/gemini-4-neon")).toEqual([{ kind: "differs", case: "as gemini-4-neon", field: "account", expected: "google-ultra:oauth, one account", got: "marker a.oqwlrlgym3uvs7dwhxl4, also on gemini:apikey" }]);
    expect(differencesOf(shared, "google/gemini-4-neon")).toEqual([{ kind: "differs", case: "as gemini-4-neon", field: "account", expected: "gemini:apikey, one account", got: "marker a.oqwlrlgym3uvs7dwhxl4, also on google-ultra:oauth" }]);
    // A Gemini key that names the login's entry differs on the key's own entry.
    const crossed = readProtocol3List(protocol3(RAW_ULTRA, (account, model) => {
      if (account.provider === "gemini" && model === "gemini-4-neon") account.forecast!.expected = "google-ai-ultra/gemini-4-neon";
    }));
    expect(differencesOf(crossed, "google/gemini-4-neon")).toEqual([{ kind: "differs", case: "as gemini-4-neon", field: "entry", expected: "google/gemini-4-neon", got: "google-ai-ultra/gemini-4-neon" }]);
    expect(differencesOf(crossed, "google-ai-ultra/gemini-4-neon")).toEqual([]);
    // Vertex's forecast withheld: missing, not "no expected", though its routing leaves a choice.
    const vertex = readProtocol3List(protocol3(RAW_ULTRA, (account) => {
      if (account.provider === "vertex") account.forecast = null;
    }));
    expect(differencesOf(vertex, "google-vertex/gemini-4-neon")).toEqual([{ kind: "missing", case: "as gemini-4-neon, forecast withheld", field: "entry", expected: "google-vertex/gemini-4-neon", got: null }]);
  });

  it("the login's alias, gemini-flash-lite-latest: no route reads it, it names its own unpublished entry, and borrowing the key's entry fails", () => {
    const list = readProtocol3List(protocol3());
    const read = readBy(list);
    const alias = list.data.find((model) => model.id === "gemini-flash-lite-latest")!.accounts.find((account) => account.provider === "google-ultra")!;
    expect(read.has(alias)).toBe(false);
    // It is never read as one of the four entries (the Ultra listing gives them no alias).
    for (const model of ULTRA) expect(gatewayRows(dataset, list, `google-ai-ultra/${model}`).map((one) => one.model)).toEqual([model]);
    // As served: counted and shown, not failing; no value is read for it.
    const honest = unroutedRows(dataset, list, read, PROVIDERS);
    expect(honest).toEqual({ summary: { rows: 1, other_provider: 0, unpublished: 1, published: 0, none: 0, unpublished_rows: ["gemini-flash-lite-latest on google-ultra:oauth names google-ai-ultra/gemini-flash-lite-latest"] }, differences: [] });
    // Named as the key's entry (which has a price), expected or answered: a failing difference.
    for (const answered of [false, true]) {
      const borrowed = readProtocol3List(login((forecast, model) => {
        if (model !== "gemini-flash-lite-latest") return;
        if (answered) forecast.answered = ["google/gemini-flash-lite-latest"];
        else forecast.expected = "google/gemini-flash-lite-latest";
      }));
      const out = unroutedRows(dataset, borrowed, readBy(borrowed), PROVIDERS);
      expect(out.summary).toMatchObject({ rows: 1, other_provider: 1, unpublished: 0 });
      expect(out.differences).toEqual([{ kind: "differs", group: "provimux_login", route: "gemini-flash-lite-latest on the google-ai-ultra login, read by no route", case: `as gemini-flash-lite-latest${answered ? ", answered" : ""}`, field: "entry", expected: "google-ai-ultra/…", got: "google/gemini-flash-lite-latest" }]);
    }
    expect(FAILING.has("differs")).toBe(true);
  });
});

describe("gateway protocol 3: the list as a gateway serves it, read strictly", () => {
  const forecast = { gateway_protocol: 3, account: "s.azmadv3l2xrsfe4z7fzd", model: "gemini-4-neon", answered: [], expected: "google-ai-ultra/gemini-4-neon", adds: {}, billing_mode: null };
  const problem = (change: Record<string, unknown>, model = "gemini-4-neon") => {
    const read = readForecast({ ...forecast, ...change }, model);
    return "problem" in read ? read.problem : null;
  };

  it("a forecast is the closed object of its model, with an account marker; anything else says why not", () => {
    expect(readForecast(forecast, "gemini-4-neon")).toEqual({ forecast: { account: "s.azmadv3l2xrsfe4z7fzd", answered: [], expected: "google-ai-ultra/gemini-4-neon", adds: {}, billing_mode: null } });
    expect(readForecast({ ...forecast, answered: ["google-ai-ultra/gemini-4-neon"], expected: null, adds: null, billing_mode: "included" }, "gemini-4-neon")).toEqual({ forecast: { account: "s.azmadv3l2xrsfe4z7fzd", answered: ["google-ai-ultra/gemini-4-neon"], expected: null, adds: null, billing_mode: "included" } });
    expect(readForecast({ ...forecast, adds: { "cache.retention": "1h" } }, "gemini-4-neon")).toMatchObject({ forecast: { adds: { "cache.retention": "1h" } } });
    expect(problem({ gateway_protocol: 2 })).toBe("gateway_protocol 2");
    expect(problem({ account: "a.example" })).toBe('account "a.example" is no account marker');
    expect(problem({}, "gemini-4-carbon")).toBe('model "gemini-4-neon" on the list\'s gemini-4-carbon');
    // Contract 2's answers ([{entry}]) are not protocol 3's (refs).
    expect(problem({ answered: [{ entry: "google-ai-ultra/gemini-4-neon" }] })).toBe('answered [{"entry":"google-ai-ultra/gemini-4-neon"}]');
    expect(problem({ expected: "gemini-4-neon" })).toBe('expected "gemini-4-neon"');
    expect(problem({ adds: { service_tier: "priority" } })).toBe('adds {"service_tier":"priority"}');
    expect(problem({ adds: { "cache.retention": "2h" } })).toBe('adds {"cache.retention":"2h"}');
    expect(problem({ billing_mode: 1 })).toBe("billing_mode 1");
    expect(problem({ extra: true })).toBe("fields account,adds,answered,billing_mode,expected,extra,gateway_protocol,model");
    expect(readForecast(null, "gemini-4-neon")).toEqual({ problem: "not an object" });
  });

  it("a row whose forecast is null stays a row with none; a row with no forecast field says so; a list it cannot read throws", () => {
    const body = { object: "list", gateway_protocol: 3, data: [{ id: "gemini-4-neon", accounts: [{ provider: "google-ultra", kind: "oauth", priority: 0, host: null, forecast: null }, { provider: "gemini", kind: "apikey", priority: 0, host: null }] }, { id: "other", accounts: [] }] };
    const list = readProtocol3List(body);
    expect(list).toEqual({ data: [{ id: "gemini-4-neon", accounts: [{ provider: "google-ultra", kind: "oauth", forecast: null }, { provider: "gemini", kind: "apikey", forecast: null, problem: "no forecast field" }] }, { id: "other", accounts: [] }] });
    expect(rowCounts(list)).toEqual({ total: 2, forecast_null: 1, unreadable: 1 });
    // adds: null is counted on a stated forecast only.
    expect(addsNullRows(list)).toEqual({ rows: 0, total_rows: 2, sample: [] });
    expect(addsNullRows(readProtocol3List(protocol3(RAW_ULTRA.slice(0, 1), (account) => (account.forecast!.adds = null))))).toEqual({ rows: 3, total_rows: 3, sample: ["gemini-3.5-flash-lite (gemini:apikey:a.oqwlrlgym3uvs7dwhxl4)", "gemini-3.5-flash-lite (google-ultra:oauth:s.azmadv3l2xrsfe4z7fzd)", "gemini-3.5-flash-lite (vertex:apikey:a.sy45af554tcu4ay3g7vj)"] });
    expect(isProtocol3List({ object: "list", data: [] })).toBe(false);
    expect(isProtocol3List({ object: "list", gateway_protocol: 2, data: [] })).toBe(false);
    expect(() => readProtocol3List({ object: "list", gateway_protocol: 3, data: [{ accounts: [] }] })).toThrow(/a model with no id/);
    expect(() => readProtocol3List({ object: "list", gateway_protocol: 3, data: [{ id: "x" }] })).toThrow(/x: no accounts list/);
    expect(() => readProtocol3List({ object: "list", gateway_protocol: 3, data: [{ id: "x", accounts: [{ kind: "oauth" }] }] })).toThrow(/an account with no provider or kind/);
  });
});

describe("saved answers (--gateway-answers): what they hold, and where they come from", () => {
  const save = (name: string, value: unknown) => {
    const path = join(tempDataDir(), name);
    writeFileSync(path, typeof value === "string" ? value : `${JSON.stringify(value)}\n`);
    return path;
  };

  it("a protocol-3 list as served is read as protocol 3, with the file's SHA-256; saved again, it reads back the same", () => {
    const body = protocol3();
    const path = save("protocol3-raw.json", body);
    const sha = sha256Hex(readFileSync(path));
    const loaded = loadGatewayAnswers(path);
    expect(loaded).toEqual({ list: readProtocol3List(body), protocol: "protocol 3", unavailable: null, source: { kind: "saved", path, sha256: sha, form: "protocol-3 list", read: null }, gateway: { version: null, commit: null }, served: body, served_sha256: sha });
    expect(sourceText(loaded)).toBe(`saved ${path} (protocol-3 list, sha256 ${sha.slice(0, 12)})`);
    // What check:clients writes to provimux-entries.json, and reads back.
    const again = save("provimux-entries.json", savedAnswer({ ...loaded, gateway: { version: "8.1.20-pmx.2-test-7bab217", commit: "7bab217ab429113f07830cdd49c7ce3a10cb7f98" } }));
    const reloaded = loadGatewayAnswers(again);
    expect(reloaded.list).toEqual(loaded.list);
    expect([reloaded.protocol, reloaded.source.kind === "saved" && reloaded.source.form, reloaded.gateway.commit, reloaded.served_sha256]).toEqual(["protocol 3", "check:clients answer", "7bab217ab429113f07830cdd49c7ce3a10cb7f98", sha]);
    expect(reloaded.source.kind === "saved" && reloaded.source.read).toBe(`saved ${path} (protocol-3 list, sha256 ${sha.slice(0, 12)})`);
  });

  it("a contract-2 answer saved before protocol 3 is read as contract 2, as it states", () => {
    const entries = { contract: 2, data: [{ id: "gemini-4-neon", accounts: [{ provider: "google-ultra", kind: "oauth", account: "s.login", answered: [], expected: "google-ai-ultra/gemini-4-neon", adds: {} }] }] };
    const loaded = loadGatewayAnswers(save("gateway-answers.json", { entries_answer: entries, gateway: { version: "8.1.20-pmx.2-test-7bab217", commit: "7bab217" } }));
    expect([loaded.protocol, loaded.source.kind === "saved" && loaded.source.form, loaded.gateway]).toEqual(["contract 2", "contract-2 answer", { version: "8.1.20-pmx.2-test-7bab217", commit: "7bab217" }]);
    expect(loaded.list).toEqual(readContract2Answer(entries));
    expect(() => loadGatewayAnswers(save("c3.json", { entries_answer: { contract: 3, data: [] } }))).toThrow(/contract 3, not 2/);
  });

  it("a saved answer with no list makes the column unavailable; one that is no answer at all throws", () => {
    const reason = (path: string) => loadGatewayAnswers(path).unavailable;
    expect(reason(save("old-none.json", { entries_answer: null, gateway: { version: null, commit: null } }))).toBe("the saved answer states the gateway served no contract 2");
    expect(reason(save("stock.json", { object: "list", data: [{ id: "gemini-4-neon", object: "model", owned_by: "google" }] }))).toBe("the saved list is a model list with no accounts: neither protocol 3 (gateway_protocol: 3) nor contract 2");
    expect(reason(save("refused.json", { saved_by: "check:clients", protocol: null, unavailable: "the gateway refused protocol 3 (HTTP 406 to GET /v1/models with X-Provimux-Protocol: 3)", served: null }))).toBe("the saved run read no list: the gateway refused protocol 3 (HTTP 406 to GET /v1/models with X-Provimux-Protocol: 3)");
    expect(reason(save("broken.json", { object: "list", gateway_protocol: 3, data: [{ id: "x" }] }))).toBe("the saved protocol 3 list cannot be read: x: no accounts list");
    for (const loaded of [save("a.json", {}), save("b.json", { saved_by: "check:clients", protocol: null })].map((path) => () => loadGatewayAnswers(path))) expect(loaded).toThrow();
  });
});

describe("the column's state: a gateway given that serves no list, or of which nothing is compared, fails the run", () => {
  const answers = (list: GatewayList | null, unavailable: string | null = null): GatewayAnswers => ({ list, protocol: list ? "protocol 3" : null, unavailable, source: { kind: "direct", binary: "/scratch/provimux", settled: true }, gateway: { version: null, commit: null }, served: null, served_sha256: null });
  const one = readProtocol3List(protocol3());

  it("not read without a gateway (metadata only, deliberately); compared where a route read a row; else unavailable or empty, failing", () => {
    expect(provimuxColumn(null, { routes: 9, rowsRead: 0 })).toEqual({ state: "not read", reason: "no gateway given (--provimux or --gateway-answers): metadata only", fails: false });
    expect(provimuxColumn(answers(one), { routes: 9, rowsRead: 4 })).toEqual({ state: "compared", reason: null, fails: false });
    expect(provimuxColumn(answers(null, "the gateway refused protocol 3"), { routes: 9, rowsRead: 0 })).toEqual({ state: "unavailable", reason: "the gateway refused protocol 3", fails: true });
    expect(provimuxColumn(answers({ data: [{ id: "gemini-4-neon", accounts: [] }] }), { routes: 9, rowsRead: 0 })).toEqual({ state: "empty", reason: "the gateway's list has no account row", fails: true });
    expect(provimuxColumn(answers(one), { routes: 0, rowsRead: 0 })).toEqual({ state: "empty", reason: "no Provimux route in scope", fails: true });
    expect(provimuxColumn(answers(one), { routes: 9, rowsRead: 0 })).toEqual({ state: "empty", reason: "no Provimux route in scope found a row of its account", fails: true });
  });
});

describe("a scratch gateway read directly: a loopback stand-in for the binary", () => {
  // The stand-in is a Node script started as the binary: it reads its port from the configuration the check writes,
  // prints a version line that says it is a stand-in, logs each request it gets, and answers GET /v1/models as its
  // mode says. It listens on 127.0.0.1 only and sends nothing.
  const V3 = protocol3([...RAW_ULTRA, ...RAW_LOGINS]);
  const CONTRACT2 = { contract: 2, data: [{ id: "gemini-4-neon", accounts: [{ provider: "google-ultra", kind: "oauth", account: "s.login", answered: [], expected: "google-ai-ultra/gemini-4-neon", adds: {} }, ...["claude", "codex", "devin", "meta"].map((provider) => ({ provider, kind: "oauth", account: `s.${provider}`, expected: null, adds: {} }))] }] };
  const standIn = (mode: "v3" | "refuse" | "stock" | "legacy" | "empty" | "error", served: unknown = V3) => {
    const dir = tempDataDir();
    const log = join(dir, "requests.log");
    writeFileSync(log, "");
    const file = join(dir, `stand-in-${mode}.mjs`);
    writeFileSync(file, [
      "#!/usr/bin/env node",
      'import { createServer } from "node:http";',
      'import { appendFileSync, readFileSync } from "node:fs";',
      `const MODE = ${JSON.stringify(mode)}, V3 = ${JSON.stringify(served)}, CONTRACT2 = ${JSON.stringify(CONTRACT2)}, LOG = ${JSON.stringify(log)};`,
      'const port = Number(/\\n  port: (\\d+)\\n/.exec(readFileSync(process.argv[process.argv.indexOf("-config") + 1], "utf8"))[1]);',
      'console.log("Provimux Version: check-clients-stand-in (not a gateway), Commit: stand-in, BuiltAt: test");',
      "const stock = { object: \"list\", data: V3.data.map(({ id, object, owned_by }) => ({ id, object, owned_by })) };",
      'const send = (res, status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };',
      "createServer((req, res) => {",
      '  appendFileSync(LOG, `${req.method} ${req.url} ${req.headers["x-provimux-protocol"] ?? "-"}\\n`);',
      '  if (MODE === "error") return send(res, 500, {});',
      '  if (req.url === "/v1/models" && req.headers["x-provimux-protocol"] === "3") {',
      '    if (MODE === "refuse") return send(res, 406, { error: { code: "unsupported_protocol" } });',
      '    if (MODE === "v3") return send(res, 200, V3);',
      '    if (MODE === "empty") return send(res, 200, { ...V3, data: V3.data.map((model) => ({ ...model, accounts: [] })) });',
      "  }",
      '  if (req.url === "/v1/models?include=entries" && MODE === "legacy") return send(res, 200, CONTRACT2);',
      '  if (req.url.startsWith("/v1/models")) return send(res, 200, stock);',
      "  send(res, 404, {});",
      '}).listen(port, "127.0.0.1");',
      "",
    ].join("\n"));
    chmodSync(file, 0o755);
    return { file, requests: () => readFileSync(log, "utf8").trim().split("\n") };
  };
  const read = (file: string, timeoutMs = 10_000) => readScratchGateway(file, () => {}, { timeoutMs, pollMs: 25 });

  it("asks GET /v1/models with X-Provimux-Protocol: 3, reads the list as served once settled, and says where it comes from", async () => {
    const { file, requests } = standIn("v3");
    const answers = await read(file);
    expect([answers.protocol, answers.unavailable, answers.source, answers.gateway]).toEqual(["protocol 3", null, { kind: "direct", binary: file, settled: true }, { version: "check-clients-stand-in", commit: "stand-in" }]);
    expect(answers.list).toEqual(readProtocol3List(V3));
    expect(answers.served).toEqual(V3);
    expect(answers.served_sha256).toBe(sha256Hex(JSON.stringify(V3)));
    // Twice alike, every read negotiated; no ?include=entries is asked of a gateway that serves protocol 3.
    expect(requests().length).toBeGreaterThanOrEqual(2);
    expect(new Set(requests())).toEqual(new Set(["GET /v1/models 3"]));
  });

  it("a 406, or the stock list only, is no list: the column is unavailable, and the run fails", async () => {
    const refused = await read(standIn("refuse").file);
    expect([refused.list, refused.protocol, refused.unavailable]).toEqual([null, null, "the gateway refused protocol 3 (HTTP 406 to GET /v1/models with X-Provimux-Protocol: 3)"]);
    expect(provimuxColumn(refused, { routes: 9, rowsRead: 0 }).fails).toBe(true);
    const stock = standIn("stock");
    const answers = await read(stock.file);
    expect([answers.list, answers.unavailable]).toEqual([null, "the gateway serves the stock model list only: no protocol 3 (X-Provimux-Protocol: 3) and no contract 2 (?include=entries)"]);
    expect(stock.requests().slice(0, 2)).toEqual(["GET /v1/models 3", "GET /v1/models?include=entries -"]);
    expect(provimuxColumn(answers, { routes: 9, rowsRead: 0 }).fails).toBe(true);
  });

  it("a gateway older than protocol 3 is read as contract 2, and called so", async () => {
    const answers = await read(standIn("legacy").file);
    expect([answers.protocol, answers.unavailable, answers.list]).toEqual(["contract 2", null, readContract2Answer(CONTRACT2)]);
  });

  it("a list with no account row never settles: the list as last read is compared, which is empty; no list in time is unavailable", async () => {
    const empty = await read(standIn("empty").file, 3000);
    expect([empty.protocol, empty.source]).toEqual(["protocol 3", { kind: "direct", binary: expect.any(String), settled: false }]);
    expect(provimuxColumn(empty, { routes: 9, rowsRead: 0 })).toEqual({ state: "empty", reason: "the gateway's list has no account row", fails: true });
    const none = await read(standIn("error").file, 3000);
    expect([none.list, none.unavailable]).toEqual([null, "the gateway answered no model list in 3 s (last: HTTP 500)"]);
  });

  it("writes the isolated Together alias config when passed scratchAccountsWithTogetherAlias", async () => {
    const dir = tempDataDir();
    const captured = join(dir, "captured-config.yaml");
    const file = join(dir, "stand-in-together-alias.mjs");
    const togetherModel = "meta-llama/Llama-3.3-70B-Instruct-Turbo";
    const served = protocol3([
      ...RAW_ULTRA,
      ...RAW_LOGINS,
      {
        id: togetherModel,
        object: "model",
        owned_by: "together",
        accounts: [
          {
            provider: "openai-compatible-togetherai",
            kind: "apikey",
            priority: 0,
            host: "api.together.ai",
            forecast: {
              gateway_protocol: 3,
              account: "a.t5g4e3t2h3e4r5a6i7b2",
              model: togetherModel,
              answered: [],
              expected: `togetherai/${togetherModel}`,
              adds: {},
              billing_mode: null,
            },
          },
        ],
      },
    ]);
    writeFileSync(file, [
      "#!/usr/bin/env node",
      'import { createServer } from "node:http";',
      'import { readFileSync, writeFileSync } from "node:fs";',
      `const SERVED = ${JSON.stringify(served)}, CAPTURED = ${JSON.stringify(captured)};`,
      'const cfg = readFileSync(process.argv[process.argv.indexOf("-config") + 1], "utf8");',
      "writeFileSync(CAPTURED, cfg);",
      'const port = Number(/\\n  port: (\\d+)\\n/.exec(cfg)[1]);',
      'console.log("Provimux Version: check-clients-stand-in, Commit: alias-test, BuiltAt: test");',
      'createServer((req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(SERVED)); }).listen(port, "127.0.0.1");',
      "",
    ].join("\n"));
    chmodSync(file, 0o755);
    const answers = await readScratchGateway(file, () => {}, {
      keyModels: { togetherai: [togetherModel] },
      accounts: scratchAccountsWithTogetherAlias(),
      timeoutMs: 10_000,
      pollMs: 25,
    });
    expect([answers.protocol, answers.unavailable, answers.source.kind === "direct" && answers.source.settled]).toEqual(["protocol 3", null, true]);
    const written = readFileSync(captured, "utf8");
    expect(written).toContain(`base-url: "${TOGETHER_ALIAS_BASE_URL}"`);
    expect(written).not.toContain(TOGETHER_PRIMARY_BASE_URL);
    expect(written.match(/name: "togetherai"/g)).toHaveLength(1);
    expect(written).toContain(`- name: ${JSON.stringify(togetherModel)}`);
  });

  it("cleans up its temp folder and sink on early exit, missing readings shard, nonexistent binary, and refused port", async () => {
    const isolatedTmp = tempDataDir();
    writeFileSync(join(isolatedTmp, "keep.txt"), "untouched\n");
    const crashDir = tempDataDir();
    const crashBin = join(crashDir, "crash.mjs");
    writeFileSync(crashBin, '#!/usr/bin/env node\nconsole.error("boom-on-start");\nprocess.exit(7);\n');
    chmodSync(crashBin, 0o755);
    const previousTmp = process.env.TMPDIR;
    process.env.TMPDIR = isolatedTmp;
    try {
      // 1. Refused port (and port whose sink would land on 8317): fails before creating any temp folder.
      await expect(readScratchGateway("/nonexistent", () => {}, { port: 8317 })).rejects.toThrow(/refused/);
      await expect(readScratchGateway("/nonexistent", () => {}, { port: 8316 })).rejects.toThrow(/refused/);
      expect(readdirSync(isolatedTmp)).toEqual(["keep.txt"]);

      // 2. Missing readings shard fails during setup: temp folder and sink are cleaned up.
      await expect(
        readScratchGateway("/nonexistent", () => {}, {
          readings: {
            meta: { contract_version: 3, dataset_version: "1234567890abcdef", generated_at: "2026-12-20T16:11:16.816Z", directory: { providers: ["anthropic"] } },
            readings: [],
          },
        }),
      ).rejects.toThrow(/missing readings shard for Provimux provider anthropic/);
      expect(readdirSync(isolatedTmp)).toEqual(["keep.txt"]);

      // 3. Binary exits non-zero immediately: throws and removes temp folder.
      await expect(readScratchGateway(crashBin, () => {}, { timeoutMs: 5_000, pollMs: 25 })).rejects.toThrow(/the gateway stopped:.*boom-on-start/);
      expect(readdirSync(isolatedTmp)).toEqual(["keep.txt"]);

      // 4. Nonexistent binary fails cleanly without hanging or leaking its temp folder.
      await expect(readScratchGateway(join(crashDir, "missing-binary"), () => {}, { timeoutMs: 5_000, pollMs: 25 })).rejects.toThrow(/the gateway could not start:/);
      expect(readdirSync(isolatedTmp)).toEqual(["keep.txt"]);
    } finally {
      if (previousTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previousTmp;
    }
  });
});

describe("v3 CLI answers, examples checksums, and report header", () => {
  it("fetches only /api/v3/* endpoints with Cache-Control: no-cache and zero query params on non-paged routes", async () => {
    const v3Dir = join(ROOT, "data", "published", "v3");
    const metaText = readFileSync(join(v3Dir, "meta.json"), "utf8");
    const metaObj = JSON.parse(metaText) as { dataset_version: string; generated_at: string; contract_version: 3; directory: { providers: string[] }; providers: Array<{ id: string }> };
    const tinyProvider = metaObj.directory.providers[0]!;
    const tinyMeta = {
      ...metaObj,
      directory: { ...metaObj.directory, providers: [tinyProvider] },
      providers: metaObj.providers.filter((provider) => provider.id === tinyProvider),
    };
    const openapiText = readFileSync(join(v3Dir, "openapi.json"), "utf8");
    const examplesText = readFileSync(join(v3Dir, "examples.json"), "utf8");
    const readingText = readFileSync(join(v3Dir, "readings", `${tinyProvider}.json`), "utf8");
    const index = JSON.parse(readFileSync(join(v3Dir, "index.json"), "utf8")) as { meta: unknown; entries: Array<{ provider: string }> };
    const tinyEntries = index.entries.filter((entry) => entry.provider === tinyProvider);

    const seen: Array<{ url: string; cacheControl: string | undefined }> = [];
    const answers = await fetchV3Answers({
      baseUrl: "https://providers.dev/api/v3",
      fetcher: async (url, init) => {
        const headers = init.headers as Record<string, string>;
        seen.push({ url, cacheControl: headers["cache-control"] });
        const parsed = new URL(url);
        expect(parsed.pathname.startsWith("/api/v3/"), url).toBe(true);
        if (parsed.pathname !== "/api/v3/entries") expect(parsed.search, url).toBe("");
        else expect([...parsed.searchParams.keys()].sort(), url).toEqual(["limit", "offset"]);
        if (parsed.pathname === "/api/v3/meta") return { ok: true, status: 200, text: async () => JSON.stringify(tinyMeta) };
        if (parsed.pathname === "/api/v3/openapi.json") return { ok: true, status: 200, text: async () => openapiText };
        if (parsed.pathname === "/api/v3/examples.json") return { ok: true, status: 200, text: async () => examplesText };
        if (parsed.pathname === "/api/v3/entries") {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ meta: index.meta, total: tinyEntries.length, limit: 200, offset: 0, next_offset: null, data: tinyEntries }),
          };
        }
        if (parsed.pathname === `/api/v3/readings/${tinyProvider}`) return { ok: true, status: 200, text: async () => readingText };
        return { ok: false, status: 404, text: async () => "" };
      },
    });
    expect(seen.every((item) => item.cacheControl === "no-cache")).toBe(true);
    expect(answers.api_version).toMatch(/^3\./);
    expect(answers.examples_sha256).toBe(sha256Hex(examplesText));
    expect(answers.readings).toHaveLength(1);
    const local = loadV3Published(v3Dir);
    expect(local.examples_sha256).toBe(answers.examples_sha256);
    expect(local.meta.contract_version).toBe(3);
  });

  // The column as a run with a gateway's list states it, before any of its rows is read.
  const COMPARED: Report["header"]["gateway"] = { state: "compared", reason: null, protocol: "protocol 3", source: "saved /scratch/protocol3-raw.json (protocol-3 list, sha256 d37c8f9fa718)", served_sha256: "d37c8f9fa7189e3593bef54e4b631f666f7aa0c7975e763bacdc26c8982d8ffc", rows: { total: 802, forecast_null: 0, unreadable: 0, read_by_routes: 743 }, unrouted: { rows: 59, other_provider: 0, unpublished: 1, published: 0, none: 58, unpublished_rows: ["gemini-flash-lite-latest on google-ultra:oauth names google-ai-ultra/gemini-flash-lite-latest"] } };
  const reportOf = (gateway: Report["header"]["gateway"], provimuxDifferences = 0): Report => ({
    header: { api_version: "3.0.0", contract_version: 3, dataset_version: "8637e273401e0f4a", generated_at: "2026-12-12T14:23:58.692Z", provimux: "saved answer", gateway, pi_provimux: "6e40cdf", pi_cache_keeper: "3277dbd", examples_sha256: { site: "a".repeat(64), provimux: null, pi_provimux: null, pi_cache_keeper: null }, adds_null: null, run_at: "2026-12-12T15:00:00.000Z" },
    table: Object.fromEntries(GROUPS.map((group) => [group, { routes: 1, cases: 1, columns: { provimux: group.startsWith("provimux") ? provimuxDifferences : null, pi_provimux: 0, pi_cache_keeper: 0 } }])) as Report["table"],
    counts: emptyCounts(),
    unreached_subscription_entries: [],
    differences: [],
    notes: [],
  });

  it("names the providers.dev API contract and the gateway's protocol apart, with where the list comes from", () => {
    const text = reportText(reportOf(COMPARED), new Map());
    expect(text).toContain("providers.dev API v3.0.0 (contract 3) · dataset 8637e273401e0f4a");
    expect(text).toContain("Provimux saved answer (gateway protocol 3)");
    expect(text).toContain("Provimux names  compared: 743 of 802 account rows read by routes · forecast null 0 · unreadable 0 · saved /scratch/protocol3-raw.json (protocol-3 list, sha256 d37c8f9fa718)");
    expect(text).toContain("rows no route reads  59: 0 name another provider's entry (failing) · 1 an unpublished entry of their own provider (listed below; no value is read for it) · 0 a published entry under another name · 58 none");
    expect(text).toContain("Rows no route reads that name an unpublished entry of their own provider (1), not failing:\n  gemini-flash-lite-latest on google-ultra:oauth names google-ai-ultra/gemini-flash-lite-latest");
    expect(text).not.toMatch(/\bunread\b/);
    expect(text).not.toContain("the run fails, whatever the counts");
    const legacy = reportText(reportOf({ ...COMPARED, protocol: "contract 2" }), new Map());
    expect(legacy).toContain("Provimux saved answer (contract 2: a gateway older than protocol 3)");
  });

  it("a column not read (metadata only) says so; one unavailable or empty fails, and its cells are unread, never 0", () => {
    const notRead = reportText(reportOf({ state: "not read", reason: "no gateway given (--provimux or --gateway-answers): metadata only", protocol: null, source: null, served_sha256: null, rows: null, unrouted: null }), new Map());
    expect(notRead).toContain("(not read)");
    expect(notRead).toContain("Provimux names  not read: no gateway given (--provimux or --gateway-answers): metadata only");
    expect(notRead).toMatch(/Provimux, login\s+1\s+1\s+unread/);
    expect(notRead).not.toContain("the run fails");
    const unavailable = reportText(reportOf({ state: "unavailable", reason: "the gateway refused protocol 3 (HTTP 406 to GET /v1/models with X-Provimux-Protocol: 3)", protocol: null, source: "read from /scratch/provimux", served_sha256: null, rows: null, unrouted: null }), new Map());
    expect(unavailable).toContain("(no list)");
    expect(unavailable).toContain("Provimux names  UNAVAILABLE, the run fails: the gateway refused protocol 3 (HTTP 406 to GET /v1/models with X-Provimux-Protocol: 3) · read from /scratch/provimux");
    expect(unavailable).toContain("The Provimux names column is unavailable (the gateway refused protocol 3 (HTTP 406 to GET /v1/models with X-Provimux-Protocol: 3)): the run fails, whatever the counts.");
    expect(unavailable).toMatch(/Provimux, login\s+1\s+1\s+unread/);
    const empty = reportText(reportOf({ ...COMPARED, state: "empty", reason: "the gateway's list has no account row", rows: { total: 0, forecast_null: 0, unreadable: 0, read_by_routes: 0 }, unrouted: null }), new Map());
    expect(empty).toContain("Provimux names  EMPTY, the run fails: the gateway's list has no account row");
    expect(empty).toContain("The Provimux names column is empty");
  });

  it("prints API version, each client's examples.json checksum status, and adds: null in the report header", () => {
    const dir = mkdtempSync(join(tmpdir(), "check-clients-sha-"));
    try {
      const siteBytes = '{"site":true}\n';
      const siteSha = sha256Hex(siteBytes);
      const otherSha = sha256Hex('{"other":true}\n');
      mkdirSync(join(dir, "provimux/internal/provimux/readings/testdata"), { recursive: true });
      mkdirSync(join(dir, "pi-provimux/test/fixtures"), { recursive: true });
      writeFileSync(join(dir, "provimux/internal/provimux/readings/testdata/examples.json"), siteBytes);
      writeFileSync(join(dir, "pi-provimux/test/fixtures/examples.json"), '{"other":true}\n');
      const checksums = collectExamplesChecksums(siteSha, {
        provimux: join(dir, "provimux"),
        piProvimux: join(dir, "pi-provimux"),
        piCacheKeeper: join(dir, "pi-cache-keeper-missing"),
      });
      expect(checksums).toEqual({ site: siteSha, provimux: siteSha, pi_provimux: otherSha, pi_cache_keeper: null });
      const report: Report = {
        header: {
          api_version: "3.0.0",
          contract_version: 3,
          dataset_version: "be096f7f658800d1",
          generated_at: "2026-12-07T14:00:00.000Z",
          provimux: "v8.1.17-pmx.1",
          gateway: COMPARED,
          pi_provimux: "6e40cdf",
          pi_cache_keeper: "3277dbd",
          examples_sha256: checksums,
          adds_null: { rows: 1, total_rows: 4, sample: ["claude-fable-5-2 (claude:oauth)"] },
          run_at: "2026-12-07T15:00:00.000Z",
        },
        table: Object.fromEntries(GROUPS.map((group) => [group, { routes: 0, cases: 0, columns: { provimux: 0, pi_provimux: 0, pi_cache_keeper: 0 } }])) as Report["table"],
        counts: emptyCounts(),
        unreached_subscription_entries: [],
        differences: [],
        notes: [],
      };
      const text = reportText(report, new Map());
      expect(text).toContain("API v3.0.0 (contract 3)");
      expect(text).toContain(`site ${siteSha.slice(0, 12)}`);
      expect(text).toContain(`Provimux ${siteSha.slice(0, 12)} (match)`);
      expect(text).toContain(`pi-provimux ${otherSha.slice(0, 12)} (MISMATCH)`);
      expect(text).toContain("pi-cache-keeper missing");
      expect(text).toContain("adds: null      1 of 4 account rows (claude-fable-5-2 (claude:oauth))");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the clients' job folder: the run's own, removed however the run ends, and nothing else", () => {
  // The CLI as `npm run check:clients` starts it, on the built publication, with stand-in checkouts: the module the
  // clients' process imports first records the job folder it runs in (outside TMPDIR), then exits 9 (a failed
  // process), or writes a result that is not JSON, one with a field missing, or every field of every case as null (a
  // result that is read and compared). No real client, gateway, port or request; HOME, Pi's folder and TMPDIR are the
  // test's own, and TMPDIR also holds another job's folder of the same prefix and a file of its own.
  type Mode = "failed" | "malformed" | "incomplete" | "read";
  const columns = pathToFileURL(join(ROOT, "scripts", "lib", "clients-check", "pi-columns.ts")).href;
  const run = (mode: Mode, place = (file: string) => file) => {
    const base = tempDataDir();
    for (const [checkout, modules] of [["pi-provimux", CLIENT_MODULES.pi_provimux], ["pi-cache-keeper", CLIENT_MODULES.pi_cache_keeper]] as const) {
      mkdirSync(join(base, checkout, "node_modules"), { recursive: true });
      for (const file of Object.keys(modules).map(place)) {
        mkdirSync(dirname(join(base, checkout, file)), { recursive: true });
        writeFileSync(join(base, checkout, file), "export {};\n");
      }
    }
    const seen = join(base, "seen.json");
    // pi-provimux's readings module is the first the clients' process imports (after reading the saved answers).
    writeFileSync(join(base, "pi-provimux", "extensions", "readings", "index.ts"), [
      'import { readdirSync, readFileSync, writeFileSync } from "node:fs";',
      'import { dirname } from "node:path";',
      `import { appliesTo, caseKey, COLUMN_FIELDS } from ${JSON.stringify(columns)};`,
      `const MODE = ${JSON.stringify(mode)};`,
      'const job = JSON.parse(readFileSync(process.argv[2], "utf8"));',
      "const folder = dirname(process.argv[2]);",
      `writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ folder, tmpdir: process.env.TMPDIR, home: process.env.HOME, files: readdirSync(folder).sort() }));`,
      'if (MODE === "failed") process.exit(9);',
      "const cells = (column) => Object.fromEntries(COLUMN_FIELDS[column].map((field) => [field, null]));",
      'const results = job.cases.map((one) => ({ key: caseKey(one), pi_provimux: appliesTo(one.route, "pi_provimux") ? cells("pi_provimux") : null, pi_cache_keeper: cells("pi_cache_keeper") }));',
      'if (MODE === "incomplete") delete results[0].pi_cache_keeper["price.cache_write"];',
      "const text = JSON.stringify({ results, catalogs: { pi_provimux: { snapshot: job.snapshot, providers: 0 }, pi_cache_keeper: { snapshot: job.snapshot, providers: 0 } } });",
      'writeFileSync(job.out, MODE === "malformed" ? text.slice(0, 100) : text);',
      "process.exit(0);",
      "",
    ].join("\n"));
    const gateway = join(base, "gateway.json");
    writeFileSync(gateway, JSON.stringify({ saved_by: "check:clients", protocol: null, unavailable: "no gateway in this test", served: null }));
    const tmp = join(base, "tmp");
    mkdirSync(join(tmp, "check-clients-pi-other"), { recursive: true });
    writeFileSync(join(tmp, "check-clients-pi-other", "job.json"), "another job\n");
    writeFileSync(join(tmp, "keep.txt"), "TMPDIR\n");
    const out = join(base, "out");
    mkdirSync(out);
    writeFileSync(join(out, "prior.txt"), "an earlier run\n");
    for (const dir of ["home", "agent"]) mkdirSync(join(base, dir));
    const repos = ["--provimux-repo", join(base, "provimux"), "--pi-provimux", join(base, "pi-provimux"), "--pi-cache-keeper", join(base, "pi-cache-keeper")];
    const cli = spawnSync(process.execPath, ["--no-warnings", join(ROOT, "scripts", "check-clients.ts"), "--published", join(ROOT, "data", "published", "v3"), "--gateway-answers", gateway, ...repos, "--out", out, "--only", "anthropic"], {
      cwd: ROOT,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HOME: join(base, "home"), PI_CODING_AGENT_DIR: join(base, "agent"), TMPDIR: tmp },
    });
    const job = existsSync(seen) ? (JSON.parse(readFileSync(seen, "utf8")) as { folder: string; tmpdir: string; home: string; files: string[] }) : null;
    return { status: cli.status, stderr: cli.stderr, job, tmp, out };
  };
  /** The job folder was made in TMPDIR and handed to the clients' process, and is gone; TMPDIR's other things and --out are not. */
  const onlyTheJobRemoved = ({ job, tmp, out }: ReturnType<typeof run>) => {
    expect(job).not.toBeNull();
    expect(job!.folder.startsWith(join(tmp, "check-clients-pi-"))).toBe(true);
    expect([job!.tmpdir, job!.home, job!.files]).toEqual([job!.folder, join(job!.folder, "home"), ["agent", "home", "job.json"]]);
    expect(existsSync(job!.folder)).toBe(false);
    expect(readdirSync(tmp).sort()).toEqual(["check-clients-pi-other", "keep.txt"]);
    expect([readFileSync(join(tmp, "check-clients-pi-other", "job.json"), "utf8"), readFileSync(join(tmp, "keep.txt"), "utf8")]).toEqual(["another job\n", "TMPDIR\n"]);
    expect(readFileSync(join(out, "prior.txt"), "utf8")).toBe("an earlier run\n");
    expect(existsSync(join(out, "providers.dev", "meta.json")) && existsSync(join(out, "provimux-entries.json"))).toBe(true);
  };

  it("a clients' process that fails: exit 2 with its status, and its folder removed", { timeout: 120_000 }, () => {
    const done = run("failed");
    expect([done.status, done.stderr]).toEqual([2, expect.stringContaining("check:clients: the clients' process failed (9)\n")]);
    onlyTheJobRemoved(done);
  });

  it("a pi-cache-keeper with its modules at the root, as released: taken as a checkout like main's", { timeout: 120_000 }, () => {
    const done = run("failed", (file) => file.replace("src/", ""));
    expect([done.status, done.stderr]).toEqual([2, expect.stringContaining("check:clients: the clients' process failed (9)\n")]);
  });

  it("a result that is not JSON: exit 2 with the parse error, and its folder removed", { timeout: 120_000 }, () => {
    const done = run("malformed");
    expect([done.status, done.stderr]).toEqual([2, expect.stringMatching(/\ncheck:clients: [^\n]*JSON[^\n]*\n$/)]);
    onlyTheJobRemoved(done);
  });

  it("a result with a field missing: exit 2 naming it, and its folder removed", { timeout: 120_000 }, () => {
    const done = run("incomplete");
    expect([done.status, done.stderr]).toEqual([2, expect.stringMatching(/\ncheck:clients: [^\n]*: pi_cache_keeper gave no price\.cache_write\n$/)]);
    onlyTheJobRemoved(done);
  });

  it("a result read and compared: the report is written, and the folder removed", { timeout: 120_000 }, () => {
    const done = run("read");
    // Exit 1: every value is null, and the saved gateway answer holds no list.
    expect(done.status).toBe(1);
    expect(done.stderr).not.toContain("check:clients:");
    onlyTheJobRemoved(done);
    expect(readdirSync(done.out).sort()).toEqual(["prior.txt", "providers.dev", "provimux-entries.json", "report.json", "report.txt"]);
    const report = JSON.parse(readFileSync(join(done.out, "report.json"), "utf8")) as Report;
    const keeper = report.header.pi!.columns.pi_cache_keeper;
    expect([keeper.state, keeper.cases > 0, keeper.cases]).toEqual(["compared", true, keeper.expected_cases]);
  });
});

describe("where the check runs", () => {
  it("by hand only: not in npm run check, not in Publish", () => {
    const scripts = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
    expect(scripts["check:clients"]).toBe("node scripts/check-clients.ts");
    for (const name of ["check", "test", "build"]) expect(scripts[name]).not.toContain("check-clients");
    for (const workflow of ["publish.yml", "check.yml"]) expect(readFileSync(join(ROOT, ".github", "workflows", workflow), "utf8")).not.toContain("check:clients");
  });
});
