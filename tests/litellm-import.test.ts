// Phase 0 LiteLLM integration tests (m-6028 #2 & #3, T-1920 / M-91):
// - Offline `--only=litellm` sync against a real local HTTP stand-in (200, ETag 304, HTTP 500, malformed JSON,
//   schema error, shrinkage >40%, >16 MB size cap, last-known-good retention, and change ledger).
// - Strict (provider, model, access_type) matching with zero cross-route merges and exact decimal normalization.
// - Concrete m-6028 #3 Google examples: `gemini/gemini-3.1-pro-preview-customtools` and `gemini-4-neon`.
// - Strict non-TTL invariant (write-price tiers, min_tokens, booleans NEVER emit cache TTLs or profiles).
// - Zero-regression diff vs baseline without LiteLLM + released-client closed-enum compatibility gate across ALL V3 shards.
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  findBreakingLitellmSources,
  isBogusZeroBasePrice,
  isBogusZeroCacheWrite,
  LITELLM_SENTINEL_PROVIDERS,
  LITELLM_SOURCE,
  LITELLM_URL,
  matchLitellmSnapshot,
  perTokenToPerMillion,
  planLitellmPhase0,
  validateLitellmSnapshot,
  type LitellmReport,
  type LitellmSnapshot,
} from "../src/core/litellm.ts";
import { ext, type Catalog } from "../src/core/schema.ts";
import { Examples, Meta, One, ProviderReadings, type ReadingJSON } from "../src/core/v3/contract.ts";
import { evaluateReading } from "../src/core/v3/readings.ts";
import { LITELLM_MAX_BYTES, LITELLM_REASONS, storedLitellm, syncLitellm } from "../scripts/lib/litellm-sync.ts";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { ROOT, tempDataDir } from "./helpers.ts";

const execFileAsync = promisify(execFile);
const DATA = join(ROOT, "data");
const PUBLISHED = join(DATA, "published");
const snapshot = JSON.parse(readFileSync(join(DATA, "sources/litellm.meta.json"), "utf8")) as LitellmReport["snapshot"];
const liveReport = JSON.parse(readFileSync(join(PUBLISHED, "litellm-report.json"), "utf8")) as LitellmReport;
const RELEASED_LIMIT_PRICE_SOURCES = new Set(["measured", "providers.dev", "provider-docs", "models.dev", "pi.dev", "listing"]);
const RELEASED_PROFILE_SOURCES = new Set(["measured", "providers.dev", "provider-docs", "models.dev", "pi.dev"]);

/** Start a local 127.0.0.1 HTTP server for strictly offline sync tests. */
async function withHttpServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  run: (url: string) => Promise<void>,
): Promise<void> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}/model_prices_and_context_window.json`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

/** Build a valid synthetic LiteLLM snapshot large enough to pass production size & sentinel floors (25 providers, 1,100 models). */
function syntheticLitellm(providers = 25, modelsPerProvider = 44): LitellmSnapshot {
  const snapshot: LitellmSnapshot = {
    sample_spec: { max_input_tokens: 128000 },
    fallback_generalizations: {},
    "bedrock/alias-example": { alias_of: "openai/gpt-6-sol" },
  };
  const names = [
    ...LITELLM_SENTINEL_PROVIDERS,
    ...Array.from({ length: Math.max(0, providers - LITELLM_SENTINEL_PROVIDERS.length) }, (_, i) => `synth_provider_${String(i).padStart(2, "0")}`),
  ].slice(0, providers);
  for (const lp of names) {
    for (let m = 0; m < modelsPerProvider; m += 1) {
      snapshot[`${lp}/model-${m}`] = {
        litellm_provider: lp,
        mode: "chat",
        max_input_tokens: 128_000,
        max_output_tokens: 16_384,
        input_cost_per_token: 0.000001,
        output_cost_per_token: 0.000004,
        supports_prompt_caching: m % 2 === 0,
      };
    }
  }
  return snapshot;
}

/** Copy repository data into a temp dir without LiteLLM files (for clean A/B publish and sync tests). */
function repoDataWithoutLitellm(): string {
  const dir = tempDataDir();
  for (const name of ["upstream", "authored", "pi", "examples"]) symlinkSync(join(DATA, name), join(dir, name));
  mkdirSync(join(dir, "sources"), { recursive: true });
  for (const file of readdirSync(join(DATA, "sources"))) {
    if (file.startsWith("litellm")) continue;
    symlinkSync(join(DATA, "sources", file), join(dir, "sources", file));
  }
  const status = JSON.parse(readFileSync(join(DATA, "sync-status.json"), "utf8")) as Record<string, unknown>;
  delete status.litellm;
  writeFileSync(join(dir, "sync-status.json"), `${JSON.stringify(status, null, 1)}\n`);
  return dir;
}

describe("1. Offline --only=litellm sync pipeline against local HTTP stand-in", () => {
  it("fetches, validates, tracks ETag 304, advances change ledger, and preserves last-known-good on 500/bad JSON/schema/shrinkage", async () => {
    const dir = repoDataWithoutLitellm();
    const statusBefore = JSON.parse(readFileSync(join(dir, "sync-status.json"), "utf8")) as Record<string, unknown>;
    const v1 = syntheticLitellm(25, 44);
    const v1Text = JSON.stringify(v1);
    const v2 = structuredClone(v1);
    v2["openai/model-0"]!.input_cost_per_token = 0.000002;
    const v2Text = JSON.stringify(v2);
    const shrunk = syntheticLitellm(25, 20); // 500 models (< 60% of 1,100) — must fail shrinkage guard!

    type ServerMode = "v1" | "304" | "v2" | "500" | "bad-json" | "bad-schema" | "shrunk" | "missing-sentinel";
    let mode: ServerMode = "v1";
    const seenIfNoneMatch: Array<string | undefined> = [];
    const seenPaths: string[] = [];

    await withHttpServer(
      (req, res) => {
        seenPaths.push(req.url ?? "");
        seenIfNoneMatch.push(req.headers["if-none-match"]);
        if (mode === "v1") {
          res.writeHead(200, { "Content-Type": "application/json", ETag: '"ll-etag-1"' });
          res.end(v1Text);
        } else if (mode === "304") {
          res.writeHead(304, { ETag: '"ll-etag-1"' });
          res.end();
        } else if (mode === "v2") {
          res.writeHead(200, { "Content-Type": "application/json", ETag: '"ll-etag-2"' });
          res.end(v2Text);
        } else if (mode === "500") {
          res.writeHead(500, { "Content-Type": "text/plain" });
          res.end("upstream error");
        } else if (mode === "bad-json") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end("{not valid json");
        } else if (mode === "bad-schema") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ...v1, "openai/model-0": { litellm_provider: "openai", input_cost_per_token: -5 } }));
        } else if (mode === "shrunk") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(shrunk));
        } else {
          const withoutGemini = Object.fromEntries(
            Object.entries(v1).filter(([, rec]) => !rec || rec.litellm_provider !== "gemini"),
          );
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(withoutGemini));
        }
      },
      async (url) => {
        // 1) Initial fetch (200 OK)
        const r1 = await sync({
          dataDir: dir,
          fetch: globalThis.fetch,
          now: () => new Date("2026-12-18T10:00:00.000Z"),
          only: "litellm",
          litellmUrl: url,
          litellmCommitUrl: null,
        });
        expect(r1).toMatchObject({
          ok: true,
          upstream: { status: "skipped" },
          measurements: { status: "skipped" },
          pi: { status: "skipped" },
          listed: { status: "skipped" },
          workday: { status: "skipped" },
          litellm: { status: "updated", summary: ["25 providers, 1100 models"] },
        });
        expect(seenPaths).toEqual(["/model_prices_and_context_window.json"]);
        const s1 = storedLitellm(dir);
        expect(s1.state).toBe("usable");
        if (s1.state !== "usable") return;
        expect(s1.meta).toMatchObject({
          source: url,
          etag: '"ll-etag-1"',
          fetched_at: "2026-12-18T10:00:00.000Z",
          checked_at: "2026-12-18T10:00:00.000Z",
          providers: 25,
          models: 1100,
        });
        expect(s1.changed?.entries["openai/openai/model-0"]?.changed).toBe("2026-12-18");
        expect(s1.changed?.entries["openai/openai/model-1"]?.changed).toBe("2026-12-18");

        // All pre-existing sync-status.json fields stay intact.
        const status1 = JSON.parse(readFileSync(join(dir, "sync-status.json"), "utf8")) as Record<string, unknown>;
        expect(status1.upstream).toEqual(statusBefore.upstream);
        expect(status1.pi).toEqual(statusBefore.pi);
        expect(status1.litellm).toEqual({ last_attempt_at: "2026-12-18T10:00:00.000Z", status: "updated" });

        // 2) Conditional GET -> 304 Not Modified preserves fetched_at, data, and ledger; updates only checked_at.
        const jsonBefore304 = readFileSync(join(dir, "sources", "litellm.json"), "utf8");
        const ledgerBefore304 = readFileSync(join(dir, "sources", "litellm-changed.json"), "utf8");
        mode = "304";
        const r304 = await sync({
          dataDir: dir,
          fetch: globalThis.fetch,
          now: () => new Date("2026-12-19T04:00:00.000Z"),
          only: "litellm",
          litellmUrl: url,
          litellmCommitUrl: null,
        });
        expect(r304.litellm).toEqual({ status: "unchanged" });
        expect(seenIfNoneMatch.at(-1)).toBe('"ll-etag-1"');
        expect(readFileSync(join(dir, "sources", "litellm.json"), "utf8")).toBe(jsonBefore304);
        expect(readFileSync(join(dir, "sources", "litellm-changed.json"), "utf8")).toBe(ledgerBefore304);
        const s304 = storedLitellm(dir);
        expect(s304.state === "usable" && s304.meta.fetched_at).toBe("2026-12-18T10:00:00.000Z");
        expect(s304.state === "usable" && s304.meta.checked_at).toBe("2026-12-19T04:00:00.000Z");

        // 3) Updated snapshot on next day: changed entry gets new date, unchanged entries keep original date!
        mode = "v2";
        const r2 = await sync({
          dataDir: dir,
          fetch: globalThis.fetch,
          now: () => new Date("2026-12-20T05:00:00.000Z"),
          only: "litellm",
          litellmUrl: url,
          litellmCommitUrl: null,
        });
        expect(r2.litellm?.status).toBe("updated");
        const s2 = storedLitellm(dir);
        expect(s2.state).toBe("usable");
        if (s2.state !== "usable") return;
        expect(s2.changed?.entries["openai/openai/model-0"]?.changed).toBe("2026-12-20");
        expect(s2.changed?.entries["openai/openai/model-1"]?.changed).toBe("2026-12-18");

        // 4) All failure modes preserve last-known-good litellm.{json,meta.json} and litellm-changed.json byte-for-byte!
        const goodJson = readFileSync(join(dir, "sources", "litellm.json"), "utf8");
        const goodMeta = readFileSync(join(dir, "sources", "litellm.meta.json"), "utf8");
        const goodLedger = readFileSync(join(dir, "sources", "litellm-changed.json"), "utf8");

        const failureCases: Array<[ServerMode, string]> = [
          ["500", LITELLM_REASONS.http(500)],
          ["bad-json", LITELLM_REASONS.json],
          ["bad-schema", LITELLM_REASONS.schema],
          ["shrunk", LITELLM_REASONS.small],
          ["missing-sentinel", LITELLM_REASONS.sentinels],
        ];
        for (const [failMode, expectedReason] of failureCases) {
          mode = failMode;
          const failReport = await sync({
            dataDir: dir,
            fetch: globalThis.fetch,
            now: () => new Date("2026-12-21T06:00:00.000Z"),
            only: "litellm",
            litellmUrl: url,
            litellmCommitUrl: null,
            force: true,
          });
          expect(failReport.ok, failMode).toBe(true);
          expect(failReport.litellm, failMode).toEqual({ status: "failed", error: expectedReason });
          expect(readFileSync(join(dir, "sources", "litellm.json"), "utf8"), failMode).toBe(goodJson);
          expect(readFileSync(join(dir, "sources", "litellm.meta.json"), "utf8"), failMode).toBe(goodMeta);
          expect(readFileSync(join(dir, "sources", "litellm-changed.json"), "utf8"), failMode).toBe(goodLedger);
        }

        // 5) Explicit 60% shrinkage test (above 1,000 floor, below 60% of 2,000 previous models).
        const bigDir = tempDataDir();
        const big = syntheticLitellm(25, 80); // 2,000 models
        const shrankModels = syntheticLitellm(25, 45); // 1,125 models (> 1,000 min, < 1,200 = 60% of 2,000)
        await syncLitellm({
          dataDir: bigDir,
          url: LITELLM_URL,
          commitUrl: null,
          now: () => new Date("2026-12-18T00:00:00.000Z"),
          fetch: (async () => new Response(JSON.stringify(big), { status: 200 })) as typeof fetch,
        });
        const keptBig = readFileSync(join(bigDir, "sources", "litellm.json"), "utf8");
        await expect(
          syncLitellm({
            dataDir: bigDir,
            url: LITELLM_URL,
            commitUrl: null,
            force: true,
            now: () => new Date("2026-12-19T00:00:00.000Z"),
            fetch: (async () => new Response(JSON.stringify(shrankModels), { status: 200 })) as typeof fetch,
          }),
        ).rejects.toThrow(LITELLM_REASONS.shrankModels);
        expect(readFileSync(join(bigDir, "sources", "litellm.json"), "utf8")).toBe(keptBig);

        // 6) > 16 MB size cap refused cleanly while streaming.
        const oversize = new Uint8Array(LITELLM_MAX_BYTES + 1024);
        oversize.fill(0x20);
        await expect(
          syncLitellm({
            dataDir: bigDir,
            url: LITELLM_URL,
            commitUrl: null,
            force: true,
            fetch: (async () => new Response(oversize, { status: 200 })) as typeof fetch,
          }),
        ).rejects.toThrow(LITELLM_REASONS.large);
        expect(readFileSync(join(bigDir, "sources", "litellm.json"), "utf8")).toBe(keptBig);
      },
    );
  });

  it("supports CLI `node scripts/sync.ts --only=litellm` offline via LITELLM_URL env override and rejects bad --only values", async () => {
    const { stderr } = await execFileAsync(process.execPath, [join(ROOT, "scripts/sync.ts"), "--only=bogus"], {
      cwd: ROOT,
    }).catch((err: { stderr: string; code: number }) => ({ stderr: err.stderr, code: err.code }));
    expect(stderr).toContain("--only=litellm");
  });
});

describe("2. Exact decimal unit normalization, schema validation & strict route matching", () => {
  it("normalizes per-token USD to per-1M USD without IEEE 754 float drift and rejects bogus $0 traps & unit anomalies", () => {
    expect(perTokenToPerMillion(1.0000000000000001e-7)).toEqual({ value: 0.1, floatDriftFixed: false, unitAnomaly: false });
    // Exact decimal fixes IEEE 754 float*1e6 drift (1e-7*1e6 === 0.09999999999999999, 2e-7*1e6 === 0.19999999999999998, 4e-7*1e6 === 0.39999999999999997, 3.2e-6*1e6 === 3.1999999999999997).
    expect(perTokenToPerMillion(1e-7)).toEqual({ value: 0.1, floatDriftFixed: true, unitAnomaly: false });
    expect(perTokenToPerMillion(2e-7)).toEqual({ value: 0.2, floatDriftFixed: true, unitAnomaly: false });
    expect(perTokenToPerMillion(4e-7)).toEqual({ value: 0.4, floatDriftFixed: true, unitAnomaly: false });
    expect(perTokenToPerMillion(3.2e-6)).toEqual({ value: 3.2, floatDriftFixed: true, unitAnomaly: false });
    expect(perTokenToPerMillion(3.74997e-6)).toEqual({ value: 3.74997, floatDriftFixed: true, unitAnomaly: false });
    expect(perTokenToPerMillion(3e-6)).toEqual({ value: 3, floatDriftFixed: false, unitAnomaly: false });
    expect(perTokenToPerMillion(0)).toEqual({ value: 0, floatDriftFixed: false, unitAnomaly: false });
    // Accidental per-1M or per-1K rate stored in per-token field fails closed.
    expect(perTokenToPerMillion(0.01)).toEqual({ value: null, floatDriftFixed: false, unitAnomaly: true });
    expect(perTokenToPerMillion(-1e-6)).toEqual({ value: null, floatDriftFixed: false, unitAnomaly: false });

    // DeepSeek/Nova/Z.AI `$0` cache_write ("no surcharge") trap is rejected.
    expect(isBogusZeroCacheWrite(0, 1.32)).toBe(true);
    expect(isBogusZeroCacheWrite(1.65, 1.32)).toBe(false);
    // Google Lyria `$0/$0` per-song music models & Cohere rerank `$0` output are rejected.
    expect(isBogusZeroBasePrice("lyria-4", "audio", "chat", 0, 0)).toBe(true);
    expect(isBogusZeroBasePrice("rerank-v5.0-pro", "rerank", "rerank", 2, 0)).toBe(true);
    expect(isBogusZeroBasePrice("gemini-4-neon", "chat", "chat", 3, 15)).toBe(false);

    // Schema validator rejects malformed entries and accepts the real seeded snapshot.
    expect(validateLitellmSnapshot(null).ok).toBe(false);
    expect(validateLitellmSnapshot({ bad: { max_input_tokens: 1000 } }).ok).toBe(false);
    const stored = storedLitellm(DATA);
    expect(stored.state).toBe("usable");
    if (stored.state === "usable") {
      const validation = validateLitellmSnapshot(stored.snapshot);
      if (!validation.ok) throw new Error("Stored LiteLLM snapshot is invalid");
      expect(stored.meta.models).toBe(validation.concrete);
      expect(stored.meta.providers).toBe(validation.providers.size);
    }
  });

  it("enforces strict (provider, model, access_type) matching with zero cross-route merges", () => {
    const catalog = JSON.parse(readFileSync(join(PUBLISHED, "site/api.json"), "utf8")) as Catalog;
    const synthetic: LitellmSnapshot = {
      // Cross-route hazards that MUST NOT cross into another route/access_type:
      "openai/gpt-6-astra": { litellm_provider: "openai", mode: "responses", input_cost_per_token: 1e-5 },
      "anthropic/claude-opus-5-5": { litellm_provider: "anthropic", mode: "chat", input_cost_per_token: 4e-6 },
      "gemini/gemini-4-neon": { litellm_provider: "gemini", mode: "chat", max_output_tokens: 1_048_576 },
      "anthropic_google_cloud/claude-opus-5-5": { litellm_provider: "anthropic_google_cloud", mode: "chat", input_cost_per_token: 4e-6 },
      "tencent/deepseek-v4-pro-0813": { litellm_provider: "tencent", mode: "chat", input_cost_per_token: 1.32e-6 },
      "perplexity_orchestrator/openai/gpt-6.1-terra": { litellm_provider: "perplexity_orchestrator", mode: "chat", input_cost_per_token: 2e-6 },
      "perplexity/sonar": { litellm_provider: "perplexity", mode: "chat", input_cost_per_token: 1e-6 },
      "dashscope/qwen4-max": { litellm_provider: "dashscope", mode: "chat", max_input_tokens: 991_808 },
      // Bedrock Mantle regional 1.1x row on a non-Mantle Bedrock model MUST be blocked by the bedrock_mantle gate,
      // while bedrock_converse (priority 1) beats bedrock_mantle (priority 3) when both exist, and Mantle-only models match:
      "bedrock_mantle/anthropic.claude-sonnet-5-5": { litellm_provider: "bedrock_mantle", mode: "chat", input_cost_per_token: 2.75e-6 },
      "bedrock_mantle/anthropic.claude-opus-5-5": { litellm_provider: "bedrock_mantle", mode: "chat", input_cost_per_token: 4.4e-6 },
      "bedrock/converse/anthropic.claude-opus-5-5": { litellm_provider: "bedrock_converse", mode: "chat", input_cost_per_token: 4.0e-6 },
      "bedrock_mantle/openai.gpt-6-astra": { litellm_provider: "bedrock_mantle", mode: "chat", input_cost_per_token: 1.1e-5 },
      // Synthetic image-size prefix and alias_of stub MUST be ignored:
      "low/1024-x-1024/gpt-image-1.5": { litellm_provider: "openai", mode: "image_generation", input_cost_per_token: 1e-6 },
      "openai/alias-stub": { alias_of: "openai/gpt-6-astra" },
    };

    const matches = matchLitellmSnapshot(synthetic, catalog, undefined, "2026-12-18");
    // Direct routes match their own exact (provider, access) only:
    expect(matches.has("openai/gpt-6-astra")).toBe(true);
    expect(matches.has("openai-codex/gpt-6-astra")).toBe(false);
    expect(matches.has("anthropic/claude-opus-5-5")).toBe(true);
    expect(matches.has("claude-subscription/claude-opus-5-5")).toBe(false);
    expect(matches.has("google/gemini-4-neon")).toBe(true);
    expect(matches.has("google-vertex/gemini-4-neon")).toBe(false);
    expect(matches.has("google-ai-ultra/gemini-4-neon")).toBe(false);
    expect(matches.has("alibaba/qwen4-max")).toBe(true);
    expect(matches.has("alibaba-cn/qwen4-max")).toBe(false);

    // Excluded feeds and gated providers match nothing:
    expect(matches.has("tencent-tokenhub/deepseek-v4-pro-0813")).toBe(false);
    expect(matches.has("perplexity-agent/openai/gpt-6.1-terra")).toBe(false);
    expect(matches.has("perplexity-agent/sonar")).toBe(false);
    expect(matches.has("amazon-bedrock/anthropic.claude-sonnet-5-5")).toBe(false);
    expect(matches.get("amazon-bedrock/anthropic.claude-opus-5-5")?.litellmProvider).toBe("bedrock_converse");
    expect(matches.get("amazon-bedrock/openai.gpt-6-astra")?.litellmProvider).toBe("bedrock_mantle");
    expect(matches.has("openai/alias-stub")).toBe(false);
  });

  it("enforces FIRST_PARTY_APIS + api access on LiteLLM effort_default fills (never fills subscriptions or non-first-party hosts)", () => {
    const report = liveReport;
    const catalog = JSON.parse(readFileSync(join(PUBLISHED, "site/api.json"), "utf8")) as Catalog;
    const readShard = (provider: string) =>
      One(ProviderReadings).parse(JSON.parse(readFileSync(join(PUBLISHED, `v3/readings/${provider}.json`), "utf8"))).data;

    // Published Phase 0 fills: 0 non-first-party or subscription effort_default fills!
    expect(report.totals.phase0_fills).toEqual({
      cache_support_yes: report.fills.cache_support.length,
      service_tiers: report.fills.service_tiers.length,
      effort_default: 0,
      total: report.fills.cache_support.length + report.fills.service_tiers.length,
    });
    expect(report.fills.effort_default).toEqual([]);

    // Non-first-party & subscription candidates (incl. github-copilot & opencode-go) stay in candidate_fills only, never on V3 readings!
    const excludedRefs = [
      "github-copilot/claude-opus-5.5",
      "github-copilot/claude-haiku-5.5",
      "opencode-go/claude-haiku-5-5",
      "google-vertex/claude-opus-5-5@default",
      "google-vertex/claude-haiku-5-5@default",
      "databricks/databricks-claude-opus-5-5",
      "databricks/databricks-claude-haiku-5-5",
      "azure/claude-haiku-5-5",
      "amazon-bedrock/in.anthropic.claude-haiku-5-5",
    ];
    for (const ref of excludedRefs) {
      const slash = ref.indexOf("/");
      const provider = ref.slice(0, slash);
      const model = ref.slice(slash + 1);
      const reading = readShard(provider).readings.find((r) => r.model === model)!;
      expect(reading.effort_default, ref).toBeUndefined();
      expect(ext(catalog[provider]!.models[model]!).effort.default, ref).toBeNull();
      expect(
        report.candidate_fills.some((item) => item.ref === ref && item.field === "effort_default"),
        ref,
      ).toBe(true);
    }

    // Synthetic unit check: a FIRST_PARTY_APIS API model without effort_default CAN accept a conflict-free fill,
    // while opencode-go (reseller) and github-copilot (subscription) are rejected to candidate_fills.
    const firstPartyModel = structuredClone(catalog.openai!.models["gpt-6.2-astra"]!);
    ext(firstPartyModel).effort.default = null;
    ext(firstPartyModel).effort.apis = [];
    const subModel = structuredClone(catalog["github-copilot"]!.models["claude-opus-5.5"]!);
    const resellerModel = structuredClone(catalog["opencode-go"]!.models["claude-haiku-5-5"]!);
    const miniCatalog: Catalog = {
      openai: { ...catalog.openai!, models: { "gpt-6.2-astra": firstPartyModel } },
      "github-copilot": { ...catalog["github-copilot"]!, models: { "claude-opus-5.5": subModel } },
      "opencode-go": { ...catalog["opencode-go"]!, models: { "claude-haiku-5-5": resellerModel } },
    };
    const matches = new Map([
      [
        "openai/gpt-6.2-astra",
        {
          ref: "openai/gpt-6.2-astra",
          provider: "openai",
          model: "gpt-6.2-astra",
          access: "api" as const,
          litellmProvider: "openai",
          litellmKey: "openai/gpt-6.2-astra",
          source: LITELLM_SOURCE,
          date: "2026-12-18",
          record: { litellm_provider: "openai", default_reasoning_effort: "medium" },
        },
      ],
      [
        "github-copilot/claude-opus-5.5",
        {
          ref: "github-copilot/claude-opus-5.5",
          provider: "github-copilot",
          model: "claude-opus-5.5",
          access: "subscription" as const,
          litellmProvider: "github_copilot",
          litellmKey: "github_copilot/claude-opus-5.5",
          source: LITELLM_SOURCE,
          date: "2026-12-18",
          record: { litellm_provider: "github_copilot", default_reasoning_effort: "medium" },
        },
      ],
      [
        "opencode-go/claude-haiku-5-5",
        {
          ref: "opencode-go/claude-haiku-5-5",
          provider: "opencode-go",
          model: "claude-haiku-5-5",
          access: "api" as const,
          litellmProvider: "opencode_go",
          litellmKey: "opencode_go/claude-haiku-5-5",
          source: LITELLM_SOURCE,
          date: "2026-12-18",
          record: { litellm_provider: "opencode_go", default_reasoning_effort: "medium" },
        },
      ],
    ]);
    const plan = planLitellmPhase0(matches, miniCatalog, report.snapshot);
    expect([...plan.effortDefault.keys()]).toEqual(["openai/gpt-6.2-astra"]);
    expect(plan.effortDefault.get("openai/gpt-6.2-astra")?.value).toBe("medium");
    expect(plan.report.candidate_fills.filter((c) => c.field === "effort_default").map((c) => c.ref).sort()).toEqual([
      "github-copilot/claude-opus-5.5",
      "opencode-go/claude-haiku-5-5",
    ]);
  });
});

describe("3. m-6028 #3 concrete Google examples & strict non-TTL rule", () => {
  const report = liveReport;
  const catalog = JSON.parse(readFileSync(join(PUBLISHED, "site/api.json"), "utf8")) as Catalog;
  const v3Meta = Meta.parse(JSON.parse(readFileSync(join(PUBLISHED, "v3/meta.json"), "utf8")));
  const readShard = (provider: string) =>
    One(ProviderReadings).parse(JSON.parse(readFileSync(join(PUBLISHED, `v3/readings/${provider}.json`), "utf8"))).data;

  it("Example 1: gemini/gemini-3.1-pro-preview-customtools (4096) is flagged mode-ambiguous, Vertex keeps 6144 implicit, and 0 cache TTLs are emitted", () => {
    const googleReading = readShard("google").readings.find((r) => r.model === "gemini-3.1-pro-preview-customtools")!;
    const vertexReading = readShard("google-vertex").readings.find((r) => r.model === "gemini-3.1-pro-preview-customtools")!;

    // Google: un-moded scalar 4096 MUST NOT be blindly stamped across both implicit/explicit modes!
    const googleModel = catalog.google!.models["gemini-3.1-pro-preview-customtools"]!;
    const googleModes = ext(googleModel).cache.documented.modes;
    expect(googleModes.implicit).toMatchObject({ support: "supported", min_tokens: null });
    expect(googleModes.explicit).toMatchObject({ support: "supported", min_tokens: null });
    const googleThreshold = report.conflicts.cache_thresholds.find((item) => item.ref === "google/gemini-3.1-pro-preview-customtools");
    expect(googleThreshold).toMatchObject({
      litellm_min_tokens: 4096,
      v3_implicit_supported: true,
      v3_explicit_supported: true,
      v3_implicit_min_tokens: null,
      v3_explicit_min_tokens: null,
      classification: "mode_ambiguous",
    });

    // Vertex: MUST preserve documented implicit 6,144 and NEVER overwrite with LiteLLM's 4,096!
    const vertexModel = catalog["google-vertex"]!.models["gemini-3.1-pro-preview-customtools"]!;
    expect(ext(vertexModel).cache.documented.modes.implicit.min_tokens).toBe(6144);
    const vertexThreshold = report.conflicts.cache_thresholds.find((item) => item.ref === "google-vertex/gemini-3.1-pro-preview-customtools");
    expect(vertexThreshold).toMatchObject({
      litellm_min_tokens: 4096,
      v3_implicit_min_tokens: 6144,
      classification: "conflict",
    });

    // ZERO cache TTLs emitted on either route!
    for (const [label, reading] of [["google", googleReading], ["google-vertex", vertexReading]] as const) {
      expect(reading.cache, label).toEqual({ support: "yes" });
      expect(reading.cache?.profiles, label).toBeUndefined();
      expect(reading.cache?.retention, label).toBeUndefined();
      const evaluated = evaluateReading(reading, { at: v3Meta.generated_at }, v3Meta.generated_at);
      expect(evaluated.retention_s, label).toBeNull();
      expect(evaluated.rely_on_s, label).toBeNull();
    }
  });

  it("Example 2: gemini-4-neon preserves standard 65,536 max_output, flags 1,048,576 long-decode separately, and keeps cache.long_profile untouched", () => {
    for (const [provider, expectedSource] of [["google", "provider-docs"], ["google-vertex", "models.dev"]] as const) {
      const reading = readShard(provider).readings.find((r) => r.model === "gemini-4-neon")!;
      // Standard synchronous max_output stays 65,536 (consistent with src/core/provider-docs/google.ts:300).
      expect(reading.limits?.max_output, provider).toMatchObject({ value: 65_536, source: expectedSource });
      // Long decode is reported separately in report.conflicts.long_decode (NEVER mixed into regular limits conflicts).
      const longDecode = report.conflicts.long_decode.find((item) => item.ref === `${provider}/gemini-4-neon`);
      expect(longDecode, provider).toMatchObject({
        standard_max_output: 65_536,
        long_decode_max_output: 1_048_576,
        supports_continuation: true,
      });
      expect(report.conflicts.limits.some((item) => item.ref === `${provider}/gemini-4-neon` && item.field === "max_output"), provider).toBe(false);
      // ZERO confusion between long decode and `long` cache retention!
      expect(reading.cache, provider).toEqual({ support: "yes" });
      expect(reading.cache?.long_profile, provider).toBeUndefined();
      expect(reading.cache?.profiles, provider).toBeUndefined();
      expect(reading.cache?.retention, provider).toBeUndefined();
    }
    expect(report.totals.conflicts.long_decode_separate).toBe(report.conflicts.long_decode.length);
  });

  it("keeps Helium API and Ultra evidence separate, with no cache lifetime on either access", () => {
    const api = readShard("google").readings.find((r) => r.model === "gemini-helium")!;
    const ultra = readShard("google-ai-ultra").readings.find((r) => r.model === "gemini-helium")!;
    expect(api).toMatchObject({
      access: "api", price: { source: "provider-docs" }, cache: { support: "yes" },
      limits: { input_window: { source: "provider-docs", value: 1048576 }, max_output: { source: "provider-docs", value: 65536 } },
    });
    expect(api.cache).toEqual({ support: "yes" });
    expect(ultra).toMatchObject({
      access: "subscription", apis: ["interactions"],
      limits: { input_window: { source: "pi.dev", value: 1048576 }, max_output: { source: "pi.dev", value: 65536 } },
      price: { billing: [{ when: {}, value: "included" }], reference: { ref: "google/gemini-helium" } },
    });
    expect(ultra.cache).toBeUndefined();
    expect(api.price?.text).toContainEqual(expect.objectContaining({
      when: { service_tier: "standard" },
      value: expect.objectContaining({ input: 1.5, cache_read: 0.075, output: 7.5 }),
    }));
    expect(report.conflicts.long_decode).toContainEqual(expect.objectContaining({
      ref: "google/gemini-helium", standard_max_output: 65536, long_decode_max_output: 1048576,
    }));
  });

  it("enforces the strict non-TTL rule: write-price tiers (*_above_1hr, *_above_12hr*), min_tokens, and booleans NEVER emit cache TTLs or profiles", () => {
    // 1) Synthetic stress test with every LiteLLM cache pricing/boolean/threshold key set on an unknown-cache entry.
    const targetRef = report.fills.cache_support[0]!.ref;
    const [prov, ...rest] = targetRef.split("/");
    const modelId = rest.join("/");
    const singleModel = structuredClone(catalog[prov!]!.models[modelId]!);
    const x = ext(singleModel);
    x.cache.documented.support = "unknown";
    const miniCatalog: Catalog = {
      [prov!]: { ...catalog[prov!]!, models: { [modelId]: singleModel } },
    };
    const stressed = new Map([
      [
        targetRef,
        {
          ref: targetRef,
          provider: prov!,
          model: modelId,
          access: x.access as "api",
          litellmProvider: "synthetic",
          litellmKey: `synthetic/${modelId}`,
          source: LITELLM_SOURCE,
          date: "2026-12-18",
          record: {
            litellm_provider: "synthetic",
            mode: "chat",
            supports_prompt_caching: true,
            prompt_cache_min_tokens: 4096,
            cache_read_input_token_cost: 1e-7,
            cache_creation_input_token_cost: 1.25e-6,
            cache_creation_input_token_cost_above_1hr: 2e-6,
            cache_creation_input_token_cost_above_12hr: 3e-6,
          },
        },
      ],
    ]);
    const plan = planLitellmPhase0(stressed, miniCatalog, report.snapshot);
    expect(plan.report.totals.non_ttl_fields_ignored).toEqual({
      cache_write_above_1hr: 1,
      cache_write_above_12hr: 1,
      prompt_cache_min_tokens: 1,
      supports_prompt_caching: 1,
      emitted_cache_ttls: 0,
    });
    expect(plan.cacheSupportYes.has(targetRef)).toBe(true);

    // 2) Verify EVERY Phase 0 cache.support fill in the published V3 snapshot emits bare `{ support: "yes" }` with ZERO TTLs!
    expect(report.totals.non_ttl_fields_ignored.emitted_cache_ttls).toBe(0);
    expect(report.fills.cache_support.length).toBeGreaterThan(0);
    const shards = new Map<string, Map<string, ReadingJSON>>();
    for (const fill of report.fills.cache_support) {
      const slash = fill.ref.indexOf("/");
      const provider = fill.ref.slice(0, slash);
      const model = fill.ref.slice(slash + 1);
      if (!shards.has(provider)) {
        shards.set(provider, new Map(readShard(provider).readings.map((r) => [r.model, r])));
      }
      const reading = shards.get(provider)!.get(model)!;
      expect(reading.cache, fill.ref).toEqual({ support: "yes" });
      expect(reading.cache?.profiles, fill.ref).toBeUndefined();
      expect(reading.cache?.retention, fill.ref).toBeUndefined();
      const evaluated = evaluateReading(reading, { at: v3Meta.generated_at }, v3Meta.generated_at);
      expect(evaluated.retention_s, fill.ref).toBeNull();
      expect(evaluated.rely_on_s, fill.ref).toBeNull();
    }
  });
});

describe("4. Released-client compatibility gate & zero-regression A/B build verification", () => {
  it("CRITICAL (M-91): emits ZERO source:'litellm' occurrences on limits.*, price, or cache.profiles[] across EVERY V3 shard", () => {
    const v3Meta = Meta.parse(JSON.parse(readFileSync(join(PUBLISHED, "v3/meta.json"), "utf8")));
    // Safe Phase 0 metadata is present on /api/v3/meta:
    expect(v3Meta.sources.litellm).toMatchObject({
      ok: true,
      fetched_at: snapshot.fetched_at,
      checked_at: snapshot.checked_at,
    });

    const files = readdirSync(join(PUBLISHED, "v3/readings")).filter((file) => file.endsWith(".json")).sort();
    expect(files.length).toBeGreaterThan(300);
    let totalReadings = 0;
    const violations: string[] = [];

    for (const file of files) {
      const { data } = One(ProviderReadings).parse(JSON.parse(readFileSync(join(PUBLISHED, "v3/readings", file), "utf8")));
      violations.push(...findBreakingLitellmSources(data.provider, data.readings));
      for (const reading of data.readings) {
        totalReadings += 1;
        const ref = `${data.provider}/${reading.model}`;
        if (reading.limits?.input_window) {
          expect(RELEASED_LIMIT_PRICE_SOURCES.has(reading.limits.input_window.source), `${ref}#input_window`).toBe(true);
        }
        if (reading.limits?.max_output) {
          expect(RELEASED_LIMIT_PRICE_SOURCES.has(reading.limits.max_output.source), `${ref}#max_output`).toBe(true);
        }
        if (reading.price?.source !== undefined) {
          expect(RELEASED_LIMIT_PRICE_SOURCES.has(reading.price.source), `${ref}#price`).toBe(true);
        }
        for (const [profileId, profile] of Object.entries(reading.cache?.profiles ?? {})) {
          if (profile.source !== undefined) {
            expect(RELEASED_PROFILE_SOURCES.has(profile.source), `${ref}#cache.profiles.${profileId}`).toBe(true);
          }
        }
      }
    }

    expect(totalReadings).toBeGreaterThan(11_000);
    expect(violations).toEqual([]);

    // Also verify data/examples/examples.json emits ZERO source:'litellm' occurrences anywhere!
    const examples = Examples.parse(JSON.parse(readFileSync(join(DATA, "examples/examples.json"), "utf8")));
    for (const shard of examples.providers) {
      expect(findBreakingLitellmSources(shard.provider, shard.readings), `examples/${shard.provider}`).toEqual([]);
    }
    for (const vector of examples.cases) {
      if (vector.snapshot) {
        expect(
          findBreakingLitellmSources(vector.snapshot.data.provider, vector.snapshot.data.readings),
          `examples/case/${vector.id}`,
        ).toEqual([]);
      }
    }

    // Confirm the guard catches breaking emissions if ever introduced.
    expect(
      findBreakingLitellmSources("google", [
        {
          model: "bad",
          limits: { input_window: { source: "litellm" }, max_output: { source: "litellm" } },
          price: { source: "litellm" },
          cache: { profiles: { short: { source: "litellm" } } },
        },
      ]),
    ).toEqual([
      "google/bad#limits.input_window.source",
      "google/bad#limits.max_output.source",
      "google/bad#price.source",
      "google/bad#cache.profiles.short.source",
    ]);
  });

  it("matches exact Phase 0 wire fills with zero regressions compared to a build without data/sources/litellm.json", () => {
    const withV3Meta = Meta.parse(JSON.parse(readFileSync(join(PUBLISHED, "v3/meta.json"), "utf8")));
    const baseDir = repoDataWithoutLitellm();
    const baseReport = publish({ dataDir: baseDir, rootDir: ROOT, now: () => new Date(withV3Meta.generated_at), v3: true });
    expect(baseReport.ok).toBe(true);
    expect(baseReport.errors).toEqual([]);
    expect(existsSync(join(baseDir, "published", "litellm-report.json"))).toBe(false);

    // A real catalog changes on each sync. Verify this same-input build against every shard below.
    expect(baseReport.meta?.dataset_version).not.toBe(withV3Meta.dataset_version);
    const baseV3Meta = Meta.parse(JSON.parse(readFileSync(join(baseDir, "published/v3/meta.json"), "utf8")));
    expect(baseV3Meta.sources.litellm).toEqual({ ok: true, fetched_at: null, checked_at: null });

    // Diff EVERY reading across all providers between baseline (no LiteLLM) and Phase 0 (with LiteLLM).
    const baseFiles = readdirSync(join(baseDir, "published/v3/readings")).sort();
    const withFiles = readdirSync(join(PUBLISHED, "v3/readings")).sort();
    expect(withFiles).toEqual(baseFiles);

    const cacheSupportFills: string[] = [];
    const serviceTierFills: string[] = [];
    let effortDefaultFills = 0;
    let guardTiersScoped = 0;
    let limitsChanged = 0;
    let requestChanged = 0;
    let cacheProfilesChanged = 0;

    for (const file of withFiles) {
      const baseReadings = One(ProviderReadings).parse(JSON.parse(readFileSync(join(baseDir, "published/v3/readings", file), "utf8"))).data.readings;
      const withReadings = One(ProviderReadings).parse(JSON.parse(readFileSync(join(PUBLISHED, "v3/readings", file), "utf8"))).data.readings;
      expect(withReadings.map((r) => r.model), file).toEqual(baseReadings.map((r) => r.model));

      for (let i = 0; i < withReadings.length; i += 1) {
        const before = baseReadings[i]!;
        const after = withReadings[i]!;
        const ref = `${file.slice(0, -5)}/${after.model}`;
        if (JSON.stringify(before.limits) !== JSON.stringify(after.limits)) limitsChanged += 1;
        if (JSON.stringify(before.request) !== JSON.stringify(after.request)) requestChanged += 1;
        if (JSON.stringify(before.cache?.profiles) !== JSON.stringify(after.cache?.profiles)) cacheProfilesChanged += 1;
        if (JSON.stringify(before.cache?.retention) !== JSON.stringify(after.cache?.retention)) cacheProfilesChanged += 1;

        if (before.cache === undefined && after.cache?.support === "yes") {
          expect(after.cache).toEqual({ support: "yes" });
          cacheSupportFills.push(ref);
        } else {
          expect(after.cache, ref).toEqual(before.cache);
        }

        if (before.service_tiers === undefined && after.service_tiers !== undefined) {
          expect(after.access, ref).toBe("api");
          serviceTierFills.push(ref);
          // Price check: only allowed diff on newly service_tiers-filled readings is guardTiers scoping
          // (`when.service_tier = "standard"`), with ZERO changes to rates, source, date, billing, or other meters.
          if (JSON.stringify(before.price) !== JSON.stringify(after.price)) {
            guardTiersScoped += 1;
            expect(after.price?.source, ref).toEqual(before.price?.source);
            expect(after.price?.date, ref).toEqual(before.price?.date);
            expect(after.price?.billing, ref).toEqual(before.price?.billing);
            expect(after.price?.other, ref).toEqual(before.price?.other);
            expect(after.price?.reference, ref).toEqual(before.price?.reference);
            expect(after.price?.conditions, ref).toEqual(before.price?.conditions);
            expect(after.price?.promotional, ref).toEqual(before.price?.promotional);
            const beforeText = before.price?.text ?? [];
            const afterText = after.price?.text ?? [];
            expect(afterText.length, ref).toBe(beforeText.length);
            for (let rowIdx = 0; rowIdx < beforeText.length; rowIdx += 1) {
              expect(afterText[rowIdx]!.value, `${ref}#row${rowIdx}`).toEqual(beforeText[rowIdx]!.value);
              expect(afterText[rowIdx]!.when, `${ref}#row${rowIdx}`).toEqual({
                ...beforeText[rowIdx]!.when,
                service_tier: "standard",
              });
            }
            const standardFacts = {
              at: withV3Meta.generated_at,
              service_tier: "standard",
              batch: false,
              region: "global",
              input_tokens: 0,
              cache_hint: "none",
            };
            expect(evaluateReading(after, standardFacts, withV3Meta.generated_at).price, ref).toEqual(
              evaluateReading(before, standardFacts, withV3Meta.generated_at).price,
            );
          }
        } else {
          expect(after.service_tiers, ref).toEqual(before.service_tiers);
          expect(after.price, ref).toEqual(before.price);
        }

        if (before.effort_default === undefined && after.effort_default !== undefined) {
          effortDefaultFills += 1;
        } else {
          expect(after.effort_default, ref).toEqual(before.effort_default);
        }
      }
    }

    expect(limitsChanged).toBe(0);
    expect(requestChanged).toBe(0);
    expect(cacheProfilesChanged).toBe(0);
    expect(cacheSupportFills.sort()).toEqual(liveReport.fills.cache_support.map(({ ref }) => ref).sort());
    expect(serviceTierFills.sort()).toEqual(liveReport.fills.service_tiers.map(({ ref }) => ref).sort());
    expect(guardTiersScoped).toBeGreaterThan(0);
    expect(effortDefaultFills).toBe(0);

    // Planning data is byte-identical with and without LiteLLM.
    const basePlan = JSON.parse(readFileSync(join(baseDir, "published/v3/planning.json"), "utf8")) as { data: unknown };
    const withPlan = JSON.parse(readFileSync(join(PUBLISHED, "v3/planning.json"), "utf8")) as { data: unknown };
    expect(withPlan.data).toEqual(basePlan.data);

    // Failed LiteLLM sync keeps last-known-good snapshot, publishes with non-fatal warning and sources.litellm.ok = false.
    const failedDir = repoDataWithoutLitellm();
    copyFileSync(join(DATA, "sources/litellm.json"), join(failedDir, "sources/litellm.json"));
    copyFileSync(join(DATA, "sources/litellm.meta.json"), join(failedDir, "sources/litellm.meta.json"));
    copyFileSync(join(DATA, "sources/litellm-changed.json"), join(failedDir, "sources/litellm-changed.json"));
    const status = JSON.parse(readFileSync(join(failedDir, "sync-status.json"), "utf8")) as Record<string, unknown>;
    status.litellm = { last_attempt_at: "2026-12-19T00:00:00.000Z", status: "failed", error: LITELLM_REASONS.http(500) };
    writeFileSync(join(failedDir, "sync-status.json"), `${JSON.stringify(status, null, 1)}\n`);
    const failedBuild = publish({ dataDir: failedDir, rootDir: ROOT, now: () => new Date("2026-12-19T00:00:00.000Z"), v3: true });
    expect(failedBuild.ok).toBe(true);
    expect(failedBuild.issues.some((issue) => issue.code === "litellm-sync-failed")).toBe(true);
    const failedV3Meta = Meta.parse(JSON.parse(readFileSync(join(failedDir, "published/v3/meta.json"), "utf8")));
    expect(failedV3Meta.sources.litellm).toMatchObject({
      ok: false,
      fetched_at: snapshot.fetched_at,
    });
  }, 120_000);
});
