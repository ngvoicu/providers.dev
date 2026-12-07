// The consistency check's own parts (scripts/check-clients.ts, scripts/lib/clients-check/): the ports it refuses,
// what counts as a difference, the routes and cases it works out from the data, and the Provimux column (what it names,
// contract 2). The check itself
// needs the other repositories and a gateway, and is run by hand; it is not part of `npm run check` nor of Publish.
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { collectExamplesChecksums, fetchV2Answers, loadV2Published, sha256Hex } from "../scripts/lib/clients-check/answers.ts";
import { COLUMNS, differenceOf, FAILING, KINDS, NO_EXPECTED, NOT_LISTED } from "../scripts/lib/clients-check/compare.ts";
import { assertPortAllowed, freePort, REFUSED_PORTS, SCRATCH_ACCOUNTS, scratchConfig, scratchKeys, scratchLogins, scratchOffering, type EntriesAnswer } from "../scripts/lib/clients-check/gateway.ts";
import { addsNullRows, contract2Differences, contract2Rows, gatewayNamesOf, UNNAMED_TYPES } from "../scripts/lib/clients-check/provimux-names.ts";
import { emptyCounts, reportText, type Report } from "../scripts/lib/clients-check/report.ts";
import { GROUPS, routesOf, unreachedSubscriptions } from "../scripts/lib/clients-check/routes.ts";
import type { Dataset } from "../scripts/lib/reference-reader.ts";
import { ROOT } from "./helpers.ts";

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
  });

  it("its accounts are made up, and every one sends through the sink", () => {
    const sink = "http://127.0.0.1:18542";
    const logins = scratchLogins(sink);
    expect(Object.keys(logins).sort()).toEqual(["antigravity.json", "claude.json", "codex.json", "copilot.json", "devin.json", "meta.json"]);
    for (const text of Object.values(logins)) {
      const login = JSON.parse(text) as Record<string, string>;
      expect(login.proxy_url).toBe(sink);
      expect(login.access_token).toBe("check-clients-not-a-credential");
      expect(login.expired).toBe("2099-01-01T00:00:00Z");
    }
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
    expect(Object.keys(SCRATCH_ACCOUNTS).sort()).toEqual(["anthropic", "antigravity", "cerebras", "claude-subscription", "deepseek", "devin", "fireworks-ai", "github-copilot", "google", "google-vertex", "groq", "meta-subscription", "mistral", "moonshotai", "openai", "openai-codex", "openrouter", "togetherai", "xai"]);
  });

  it("its list has settled once every account that offers a model has its rows: no login whose list is only the vendor's, no key with no model", () => {
    expect(scratchOffering({ deepseek: ["deepseek-chat"], google: [] })).toEqual([
      { provider: "claude", kind: "oauth" },
      { provider: "codex", kind: "oauth" },
      { provider: "devin", kind: "oauth" },
      { provider: "meta", kind: "oauth" },
      { provider: "openai-compatible-deepseek", kind: "apikey" },
    ]);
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
  const piModels = { acme: { "acme-large": {}, "acme-unlisted": {} } };
  const routes = routesOf(examples.dataset, piModels);
  const byId = new Map(routes.map((one) => [one.id, one]));

  it("Pi's routes with a key and with a login, and a Pi model no entry is for", () => {
    expect(byId.get("acme/acme-large (key)")?.group).toBe("pi_key");
    expect(byId.get("acme/mini (key)")?.route).toEqual({ kind: "pi_key", pi_provider: "acme", pi_model: "mini" });
    expect(byId.get("acme/acme-large (login)")?.group).toBe("pi_login");
    expect(byId.get("acme/acme-unlisted (key, no entry)")?.group).toBe("no_entry");
  });

  it("each case the entry's data distinguishes, varied alone", () => {
    const labels = byId.get("acme/acme-large (key)")!.cases.map((one) => one.label);
    expect(labels).toEqual(["base", "input > 200000", "lifetime 5m", "lifetime 1h", "at 2027-02-01T00:00:00Z"]);
    expect(byId.get("acme/acme-fast (key)")!.cases.map((one) => one.label)).toEqual(["base", "input > 100000", "tier priority"]);
  });

  it("says which subscription entries no route reaches", () => {
    // acme-plan is no provider Provimux names, and Pi's login reaches both of its entries.
    expect(unreachedSubscriptions(examples.dataset, routes)).toEqual([]);
    expect(unreachedSubscriptions(examples.dataset, routes.filter((one) => one.group !== "pi_login"))).toEqual(["acme-plan/acme-large", "acme-plan/acme-old", "acme-plan/acme-pro"]);
  });

  it("--only keeps the routes of a provider or a ref", () => {
    const only = routesOf(examples.dataset, piModels, "acme-plan");
    expect(only.map((one) => one.id).sort()).toEqual(["acme/acme-large (login)", "acme/acme-old (login)", "acme/acme-pro (login)"]);
  });
});

describe("the Provimux column: what it names, contract 2", () => {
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
  const answer: EntriesAnswer = {
    contract: 2,
    data: [
      { id: "claude-x", accounts: [row("anthropic/claude-x", { "cache.retention": "1h" }), { provider: "claude", kind: "oauth", expected: "claude-subscription/claude-x" }] },
      { id: "claude-x-high", accounts: [row(null)] },
      { id: "claude-x-alias", accounts: [row("anthropic/claude-z", { "cache.retention": "2h" })] },
      { id: "claude-y", accounts: [row("anthropic/claude-y", { "cache.retention": "1h" })] },
    ],
  };

  it("an entry's names: its model id and its listing row's id, aliases and variants", () => {
    expect([...gatewayNamesOf(dataset, "anthropic/claude-x")].sort()).toEqual(["claude-x", "claude-x-alias", "claude-x-high", "claude-x-latest"]);
  });

  it("the rows of the made-up account of the entry's provider, under its names; none where it lists none", () => {
    expect(contract2Rows(dataset, answer, "anthropic/claude-x").map((one) => one.model)).toEqual(["claude-x", "claude-x-high", "claude-x-alias"]);
    expect(contract2Rows(dataset, answer, "anthropic/claude-w")).toEqual([]);
    expect(contract2Rows(dataset, answer, "acme/acme-large")).toEqual([]);
  });

  it("the entry expected against the entry itself, and what it adds against the control's options", () => {
    const x = contract2Differences(dataset, "anthropic/claude-x", contract2Rows(dataset, answer, "anthropic/claude-x"));
    expect(x).toEqual([
      { kind: "missing", case: "as claude-x-high", field: "entry", expected: "anthropic/claude-x", got: null },
      { kind: "differs", case: "as claude-x-alias", field: "entry", expected: "anthropic/claude-x", got: "anthropic/claude-z" },
      { kind: "differs", case: "as claude-x-alias", field: "adds.cache.retention", expected: ["5m", "1h"], got: "2h" },
    ]);
    const y = contract2Differences(dataset, "anthropic/claude-y", contract2Rows(dataset, answer, "anthropic/claude-y"));
    expect(y).toEqual([{ kind: "guessed", case: "as claude-y", field: "adds.cache.retention", expected: null, got: "1h" }]);
  });

  it("where the routing leaves a choice, no expected entry does not fail; an answer that names another still does", () => {
    const rows = (answered: Array<{ entry: string | null }>) => [{ model: "claude-x", row: { provider: "claude", kind: "apikey", answered, expected: null, adds: {} } }];
    expect(contract2Differences(dataset, "anthropic/claude-x", rows([]), true)).toEqual([{ kind: NO_EXPECTED, case: "as claude-x", field: "entry", expected: "anthropic/claude-x", got: null }]);
    expect(contract2Differences(dataset, "anthropic/claude-x", rows([]), false)[0]?.kind).toBe("missing");
    expect(contract2Differences(dataset, "anthropic/claude-x", rows([{ entry: "anthropic/claude-x" }]), true)).toEqual([]);
    expect(contract2Differences(dataset, "anthropic/claude-x", rows([{ entry: "anthropic/claude-z" }]), true)).toEqual([{ kind: "differs", case: "as claude-x, answered", field: "entry", expected: "anthropic/claude-x", got: "anthropic/claude-z" }]);
    expect(contract2Differences(dataset, "anthropic/claude-x", rows([{ entry: null }]), true)[0]?.kind).toBe("missing");
    expect(FAILING.has(NO_EXPECTED)).toBe(false);
    expect(FAILING.has(NOT_LISTED)).toBe(false);
    for (const [provider, account] of Object.entries(SCRATCH_ACCOUNTS)) {
      expect([provider, account.choice === true]).toEqual([provider, ["antigravity", "devin", "github-copilot", "meta-subscription", "google-vertex"].includes(provider)]);
      expect([provider, account.vendorList === true]).toEqual([provider, ["antigravity", "github-copilot"].includes(provider)]);
    }
  });

  it("a request kind whose answer names no entry (xAI's text-to-speech): no expected entry does not fail", () => {
    const speech: Dataset = { ...dataset, summaries: [{ ref: "xai/grok-tts", provider: "xai", model: "grok-tts", type: "speech" }, { ref: "xai/grok-5", provider: "xai", model: "grok-5", type: "chat" }] };
    const rows = (model: string, answered: Array<{ entry: string | null }>) => [{ model, row: { provider: "xai", kind: "apikey", answered, expected: null, adds: {} } }];
    expect(contract2Differences(speech, "xai/grok-tts", rows("grok-tts", []))).toEqual([{ kind: NO_EXPECTED, case: "as grok-tts", field: "entry", expected: "xai/grok-tts", got: null }]);
    expect(contract2Differences(speech, "xai/grok-tts", rows("grok-tts", [{ entry: "xai/grok-5" }]))[0]?.kind).toBe("differs");
    expect(contract2Differences(speech, "xai/grok-5", rows("grok-5", []))[0]?.kind).toBe("missing");
    expect([...UNNAMED_TYPES].sort()).toEqual(["audio", "image", "speech"]);
  });

  it("reports gateway rows with adds: null instead of skipping them silently", () => {
    const withNull: EntriesAnswer = {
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
    };
    expect(addsNullRows(withNull)).toEqual({
      rows: 2,
      total_rows: 3,
      sample: ["claude-x (claude:oauth:sub-1)", "muse-ember (meta:oauth)"],
    });
  });
});

describe("v2 CLI answers, examples checksums, and report header", () => {
  it("fetches only /api/v2/* endpoints with Cache-Control: no-cache and zero query params on non-paged routes", async () => {
    const v2Dir = join(ROOT, "data", "published", "v2");
    const metaText = readFileSync(join(v2Dir, "meta.json"), "utf8");
    const metaObj = JSON.parse(metaText) as { dataset_version: string; generated_at: string; contract_version: 2; directory: { providers: string[] } };
    const tinyProvider = metaObj.directory.providers[0]!;
    const tinyMeta = { ...metaObj, directory: { ...metaObj.directory, providers: [tinyProvider] } };
    const openapiText = readFileSync(join(v2Dir, "openapi.json"), "utf8");
    const examplesText = readFileSync(join(v2Dir, "examples.json"), "utf8");
    const readingText = readFileSync(join(v2Dir, "readings", `${tinyProvider}.json`), "utf8");
    const index = JSON.parse(readFileSync(join(v2Dir, "index.json"), "utf8")) as { meta: unknown; entries: Array<{ provider: string }> };
    const tinyEntries = index.entries.filter((entry) => entry.provider === tinyProvider);

    const seen: Array<{ url: string; cacheControl: string | undefined }> = [];
    const answers = await fetchV2Answers({
      baseUrl: "https://providers.dev/api/v2",
      fetcher: async (url, init) => {
        const headers = init.headers as Record<string, string>;
        seen.push({ url, cacheControl: headers["cache-control"] });
        const parsed = new URL(url);
        expect(parsed.pathname.startsWith("/api/v2/"), url).toBe(true);
        if (parsed.pathname !== "/api/v2/entries") expect(parsed.search, url).toBe("");
        else expect([...parsed.searchParams.keys()].sort(), url).toEqual(["limit", "offset"]);
        if (parsed.pathname === "/api/v2/meta") return { ok: true, status: 200, text: async () => JSON.stringify(tinyMeta) };
        if (parsed.pathname === "/api/v2/openapi.json") return { ok: true, status: 200, text: async () => openapiText };
        if (parsed.pathname === "/api/v2/examples.json") return { ok: true, status: 200, text: async () => examplesText };
        if (parsed.pathname === "/api/v2/entries") {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ meta: index.meta, total: tinyEntries.length, limit: 200, offset: 0, next_offset: null, data: tinyEntries }),
          };
        }
        if (parsed.pathname === `/api/v2/readings/${tinyProvider}`) return { ok: true, status: 200, text: async () => readingText };
        return { ok: false, status: 404, text: async () => "" };
      },
    });
    expect(seen.every((item) => item.cacheControl === "no-cache")).toBe(true);
    expect(answers.api_version).toMatch(/^2\./);
    expect(answers.examples_sha256).toBe(sha256Hex(examplesText));
    expect(answers.readings).toHaveLength(1);
    const local = loadV2Published(v2Dir);
    expect(local.examples_sha256).toBe(answers.examples_sha256);
    expect(local.meta.contract_version).toBe(2);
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
          api_version: "2.0.0",
          contract_version: 2,
          dataset_version: "be096f7f658800d1",
          generated_at: "2026-12-07T14:00:00.000Z",
          provimux: "v8.1.17-pmx.1",
          contract: 2,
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
      expect(text).toContain("API v2.0.0 (contract 2)");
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

describe("where the check runs", () => {
  it("by hand only: not in npm run check, not in Publish", () => {
    const scripts = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
    expect(scripts["check:clients"]).toBe("node scripts/check-clients.ts");
    for (const name of ["check", "test", "build"]) expect(scripts[name]).not.toContain("check-clients");
    for (const workflow of ["publish.yml", "check.yml"]) expect(readFileSync(join(ROOT, ".github", "workflows", workflow), "utf8")).not.toContain("check:clients");
  });
});
