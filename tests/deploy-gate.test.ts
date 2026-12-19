import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { commitOfMessage, datasetOf, deployDecision, deployMessage, generatedAtOf, liveImportsOf, shouldReadLiveState, type GateInput } from "../scripts/lib/deploy-gate.ts";
import { ROOT, tempDataDir } from "./helpers.ts";

const execFileAsync = promisify(execFile);

const sha = "a".repeat(40);
const quiet: GateInput = {
  event: "schedule", syncOutcome: "success", parts: { upstream: "unchanged", measurements: "unchanged", pi: "unchanged", listed: "unchanged" },
  committed: false, built: sha, liveCommit: sha, liveImports: { models: true, pi: true, listed: true }, builtDataset: "c4ba0d69186e72ed", liveDataset: "c4ba0d69186e72ed",
  liveGeneratedAt: "2026-11-29T04:19:03.000Z", today: "2026-11-29",
};

describe("whether a run deploys", () => {
  it("skips only a scheduled run that found nothing new, with the live site built from the same commit, the same day, and no failed import", () => {
    expect(deployDecision(quiet)).toEqual({ deploy: false, reason: "nothing new: the live site is aaaaaaa with the same data" });
  });

  it("deploys every other run", () => {
    const cases: Partial<GateInput>[] = [
      { event: "push" },
      { event: "workflow_dispatch" },
      { syncOutcome: "failure" },
      { parts: { ...quiet.parts, pi: "failed" } },
      { parts: { ...quiet.parts, listed: "failed" } },
      { committed: true },
      { liveCommit: null },
      { liveCommit: "b".repeat(40) },
      { liveImports: null },
      { liveImports: { models: false, pi: true, listed: true } },
      { liveImports: { models: null, pi: true, listed: true } },
      { liveImports: { models: true, pi: false, listed: true } },
      { liveImports: { models: true, pi: true, listed: false } },
      // The same commit and data, built on the day a dated price took effect: another dataset.
      { builtDataset: "308cbacc536b4ce8" },
      { builtDataset: null },
      { liveDataset: null },
      // The live pages were built yesterday: their stale marks are yesterday's (docs/design/static-at-deploy.md, section 1).
      { liveGeneratedAt: "2026-11-28T22:51:40.000Z" },
      { liveGeneratedAt: null },
    ];
    for (const change of cases) expect(deployDecision({ ...quiet, ...change }).deploy, JSON.stringify(change)).toBe(true);
    expect(deployDecision({ ...quiet, liveGeneratedAt: "2026-11-28T22:51:40.000Z" }).reason).toBe("the live pages were built on 2026-11-28, before 2026-11-29: their stale marks are by the day of the build");
    // Built earlier the same UTC day: nothing changes on the pages.
    expect(deployDecision({ ...quiet, liveGeneratedAt: "2026-11-29T00:00:00.000Z" }).deploy).toBe(false);
    // pi or the discovery file never imported: nothing to report, no reason to deploy.
    expect(deployDecision({ ...quiet, liveImports: { models: true, pi: null, listed: null } }).deploy).toBe(false);
  });

  it("deploys a same-day build at a promotion-note transition even when the v1 dataset is unchanged", () => {
    const change = Date.parse("2026-12-09T08:00:00Z");
    const day = { ...quiet, today: "2026-12-09" };
    const afterExpiry = { builtAt: Date.parse("2026-12-09T10:43:00Z"), changes: [change] };
    const laterSameDay = { builtAt: Date.parse("2026-12-09T16:29:00Z"), changes: [change] };
    // Pre-check must still read live state when a same-day expiry occurred, instead of assuming midnight UTC.
    expect(shouldReadLiveState({ ...day, liveCommit: null, liveImports: null, liveDataset: null, liveGeneratedAt: null, promotionNotes: laterSameDay })).toBe(true);
    expect(shouldReadLiveState({ ...day, event: "push", liveCommit: null, promotionNotes: laterSameDay })).toBe(false);
    expect(shouldReadLiveState({ ...day, committed: true, liveCommit: null, promotionNotes: laterSameDay })).toBe(false);
    // Pre-expiry live build -> post-expiry build must deploy.
    expect(deployDecision({ ...day, liveGeneratedAt: "2026-12-09T04:17:00Z", promotionNotes: afterExpiry })).toEqual({ deploy: true, reason: "the display of a promotion changed since the live build" });
    expect(deployDecision({ ...day, liveGeneratedAt: "2026-12-09T04:17:00Z", promotionNotes: { builtAt: change - 1, changes: [change] } }).deploy).toBe(false);
    // Post-expiry already live -> later unchanged same-day build skips deploy.
    expect(deployDecision({ ...day, liveGeneratedAt: "2026-12-09T08:00:00Z", promotionNotes: afterExpiry }).deploy).toBe(false);
    expect(deployDecision({ ...day, liveGeneratedAt: "2026-12-09T10:43:00Z", promotionNotes: laterSameDay })).toEqual({ deploy: false, reason: "nothing new: the live site is aaaaaaa with the same data" });
    // Unparseable live timestamp fails closed to deploy.
    expect(deployDecision({ ...day, liveGeneratedAt: "2026-12-09T99:99:99Z", promotionNotes: laterSameDay })).toEqual({ deploy: true, reason: "the publication time of the live site is not known" });
  });

  it("reads live state in scripts/deploy-gate.ts after a same-day expiry: deploys pre-expiry, skips when already live", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const dataset = "c4ba0d69186e72ed";
    const expiry = `${today}T08:00:00Z`;
    const runGate = async (builtAt: string, liveGeneratedAt: string) => {
      const work = tempDataDir();
      mkdirSync(join(work, "data/published/v3"), { recursive: true });
      mkdirSync(join(work, "bin"), { recursive: true });
      writeFileSync(join(work, "data/published/v3/meta.json"), JSON.stringify({ dataset_version: dataset, generated_at: builtAt }));
      writeFileSync(join(work, "data/published/v3/promotion-notes.json"), JSON.stringify([{ url: "https://example.com/promo", quote: "before", after: [{ at: expiry, quote: "after" }] }]));
      const npx = join(work, "bin/npx");
      writeFileSync(npx, [
        "#!/bin/sh",
        'if [ "$2" = "deployments" ]; then printf \'{"versions":[{"version_id":"v1","percentage":100}]}\\n\';',
        `else printf '{"annotations":{"workers/message":"commit ${sha}"}}\\n'; fi`,
      ].join("\n"));
      chmodSync(npx, 0o755);
      const outputFile = join(work, "github-output.txt");
      let metaReads = 0;
      const server = createServer((_req, res) => {
        metaReads += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          dataset_version: dataset,
          generated_at: liveGeneratedAt,
          sources: {
            models: { ok: true },
            pi: { ok: true },
            listed: { ok: true },
            workday: { ok: true },
            provider_docs: { ok: true },
          },
        }));
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;
      try {
        const { stdout } = await execFileAsync(process.execPath, [join(ROOT, "scripts/deploy-gate.ts")], {
          cwd: work,
          env: {
            ...process.env,
            PATH: `${join(work, "bin")}:${process.env.PATH ?? ""}`,
            EVENT: "schedule",
            SYNC_OUTCOME: "success",
            PART_UPSTREAM: "unchanged",
            PART_MEASUREMENTS: "unchanged",
            PART_PI: "unchanged",
            PART_LISTED: "unchanged",
            COMMITTED: "false",
            BUILT: sha,
            SITE_META_URL: `http://127.0.0.1:${port}/api/v3/meta`,
            GITHUB_OUTPUT: outputFile,
          },
        });
        return { stdout: stdout.trim(), output: readFileSync(outputFile, "utf8"), metaReads };
      } finally {
        await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
      }
    };

    const deployNeeded = await runGate(`${today}T10:43:00.000Z`, `${today}T04:17:00.000Z`);
    expect(deployNeeded.metaReads).toBe(1);
    expect(deployNeeded.output).toContain("deploy=true\n");
    expect(deployNeeded.stdout).toBe("Deploy: the display of a promotion changed since the live build.");

    const alreadyLive = await runGate(`${today}T16:29:00.000Z`, `${today}T10:43:00.000Z`);
    expect(alreadyLive.metaReads).toBe(1);
    expect(alreadyLive.output).toContain("deploy=false\n");
    expect(alreadyLive.stdout).toBe("No deploy: nothing new: the live site is aaaaaaa with the same data.");
  });

  it("reads the commit back from the version's message, and the imports from /api/v3/meta", () => {
    expect(commitOfMessage(deployMessage(sha))).toBe(sha);
    for (const message of [undefined, "", "commit abc", `commit ${sha} more`]) expect(commitOfMessage(message)).toBeNull();
    expect(liveImportsOf({ sources: { models: { ok: true }, pi: { ok: false }, listed: { ok: true } } })).toEqual({ models: true, pi: false, listed: true });
    expect(liveImportsOf({ data: { sources: { models: { ok: true }, pi: { ok: false }, listed: { ok: true } } } })).toEqual({ models: true, pi: false, listed: true });
    expect(liveImportsOf({ sources: {} })).toEqual({ models: null, pi: null, listed: null });
    expect(liveImportsOf({ data: { sources: {} } })).toEqual({ models: null, pi: null, listed: null });
    expect(liveImportsOf(null)).toBeNull();
    expect(datasetOf({ data: { dataset_version: "c4ba0d69186e72ed" } })).toBe("c4ba0d69186e72ed");
    expect(datasetOf({ dataset_version: "c4ba0d69186e72ed" })).toBe("c4ba0d69186e72ed");
    for (const body of [null, {}, { dataset_version: "" }, { dataset_version: 1 }, { data: { dataset_version: "" } }, { data: { dataset_version: 1 } }]) expect(datasetOf(body)).toBeNull();
    expect(liveImportsOf({ error: "x" })).toBeNull();
    expect(generatedAtOf({ generated_at: "2026-11-29T04:19:03.000Z" })).toBe("2026-11-29T04:19:03.000Z");
    expect(generatedAtOf({ data: { generated_at: "2026-11-29T04:19:03.000Z" } })).toBe("2026-11-29T04:19:03.000Z");
    for (const body of [null, {}, { data: {} }, { generated_at: "" }, { generated_at: 1 }, { data: { generated_at: "" } }, { data: { generated_at: 1 } }, { error: "x" }]) expect(generatedAtOf(body)).toBeNull();
  });
});

describe("deploy-gate workday and docs failure + recovery", () => {
  const gateSha = "a".repeat(40);
  const gateQuiet: GateInput = {
    event: "schedule",
    syncOutcome: "success",
    parts: { upstream: "unchanged", measurements: "unchanged", pi: "unchanged", listed: "unchanged", workday: "unchanged", docs: "unchanged" },
    committed: false,
    built: gateSha,
    liveCommit: gateSha,
    liveImports: { models: true, pi: true, listed: true, workday: true, docs: true },
    builtDataset: "c4ba0d69186e72ed",
    liveDataset: "c4ba0d69186e72ed",
    liveGeneratedAt: "2026-12-08T04:17:00.000Z",
    today: "2026-12-08",
  };

  it("deploys on PART_DOCS=failed and recovers when live /api/v3/meta reports workday or provider_docs ok: false", () => {
    expect(deployDecision({ ...gateQuiet, parts: { ...gateQuiet.parts, docs: "failed" } }).deploy).toBe(true);

    const workdayFailedMeta = liveImportsOf({
      sources: { models: { ok: true }, pi: { ok: true }, listed: { ok: true }, workday: { ok: false }, provider_docs: { ok: true } },
    });
    expect(workdayFailedMeta).toEqual({ models: true, pi: true, listed: true, workday: false });
    expect(deployDecision({ ...gateQuiet, liveImports: workdayFailedMeta }).deploy).toBe(true);

    const docsFailedMeta = liveImportsOf({
      sources: { models: { ok: true }, pi: { ok: true }, listed: { ok: true }, workday: { ok: true }, provider_docs: { ok: false } },
    });
    expect(docsFailedMeta).toEqual({ models: true, pi: true, listed: true, docs: false });
    expect(deployDecision({ ...gateQuiet, liveImports: docsFailedMeta }).deploy).toBe(true);

    const allHealthyMeta = liveImportsOf({
      sources: { models: { ok: true }, pi: { ok: true }, listed: { ok: true }, workday: { ok: true }, provider_docs: { ok: true }, litellm: { ok: true } },
    });
    expect(allHealthyMeta).toEqual({ models: true, pi: true, listed: true });
    expect(deployDecision({ ...gateQuiet, liveImports: allHealthyMeta }).deploy).toBe(false);

    // LiteLLM failure and recovery
    expect(deployDecision({ ...gateQuiet, parts: { ...gateQuiet.parts, litellm: "failed" } }).deploy).toBe(true);
    const litellmFailedMeta = liveImportsOf({
      sources: { models: { ok: true }, pi: { ok: true }, listed: { ok: true }, workday: { ok: true }, provider_docs: { ok: true }, litellm: { ok: false } },
    });
    expect(litellmFailedMeta).toEqual({ models: true, pi: true, listed: true, litellm: false });
    expect(deployDecision({ ...gateQuiet, liveImports: litellmFailedMeta }).deploy).toBe(true);
  });

  it("evaluates PART_LITELLM=failed in scripts/deploy-gate.ts and deploys without querying live state", async () => {
    const work = tempDataDir();
    mkdirSync(join(work, "data/published/v3"), { recursive: true });
    const today = new Date().toISOString().slice(0, 10);
    writeFileSync(join(work, "data/published/v3/meta.json"), JSON.stringify({ dataset_version: "ae57dc5cfefd7fa6", generated_at: `${today}T10:00:00.000Z` }));
    const outputFile = join(work, "github-output.txt");
    const { stdout } = await execFileAsync(process.execPath, [join(ROOT, "scripts/deploy-gate.ts")], {
      cwd: work,
      env: {
        ...process.env,
        EVENT: "schedule",
        SYNC_OUTCOME: "success",
        PART_UPSTREAM: "unchanged",
        PART_MEASUREMENTS: "unchanged",
        PART_PI: "unchanged",
        PART_LISTED: "unchanged",
        PART_WORKDAY: "unchanged",
        PART_DOCS: "unchanged",
        PART_LITELLM: "failed",
        COMMITTED: "false",
        BUILT: gateSha,
        GITHUB_OUTPUT: outputFile,
      },
    });
    expect(stdout.trim()).toBe("Deploy: a part of the import failed (litellm): the site must say so.");
    expect(readFileSync(outputFile, "utf8")).toContain("deploy=true\n");
  });
});
