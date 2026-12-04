import { describe, expect, it } from "vitest";
import { commitOfMessage, datasetOf, deployDecision, deployMessage, generatedAtOf, liveImportsOf, type GateInput } from "../scripts/lib/deploy-gate.ts";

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
    const change = Date.parse("2026-11-29T08:00:00Z");
    const promotionNotes = { builtAt: change, changes: [change] };
    expect(deployDecision({ ...quiet, promotionNotes })).toEqual({ deploy: true, reason: "the display of a promotion changed since the live build" });
    expect(deployDecision({ ...quiet, promotionNotes: { ...promotionNotes, builtAt: change - 1 } }).deploy).toBe(false);
    expect(deployDecision({ ...quiet, liveGeneratedAt: "2026-11-29T08:00:00Z", promotionNotes }).deploy).toBe(false);
  });

  it("reads the commit back from the version's message, and the imports from /api/v1/meta", () => {
    expect(commitOfMessage(deployMessage(sha))).toBe(sha);
    for (const message of [undefined, "", "commit abc", `commit ${sha} more`]) expect(commitOfMessage(message)).toBeNull();
    expect(liveImportsOf({ data: { sync: { last_attempt_ok: true }, pi: { sync: { last_attempt_ok: false } }, listings: { sync: { last_attempt_ok: true } } } })).toEqual({ models: true, pi: false, listed: true });
    expect(liveImportsOf({ data: { sync: {} } })).toEqual({ models: null, pi: null, listed: null });
    expect(liveImportsOf(null)).toBeNull();
    expect(datasetOf({ data: { dataset_version: "c4ba0d69186e72ed" } })).toBe("c4ba0d69186e72ed");
    expect(datasetOf({ dataset_version: "c4ba0d69186e72ed" })).toBe("c4ba0d69186e72ed");
    for (const body of [null, {}, { data: { dataset_version: "" } }, { data: { dataset_version: 1 } }]) expect(datasetOf(body)).toBeNull();
    expect(liveImportsOf({ error: "x" })).toBeNull();
    expect(generatedAtOf({ data: { generated_at: "2026-11-29T04:19:03.000Z" } })).toBe("2026-11-29T04:19:03.000Z");
    for (const body of [null, {}, { data: {} }, { data: { generated_at: "" } }, { data: { generated_at: 1 } }, { generated_at: "2026-11-29T04:19:03.000Z" }]) expect(generatedAtOf(body)).toBeNull();
  });
});
