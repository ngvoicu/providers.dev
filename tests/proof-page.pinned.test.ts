// What the proof page says of named routes today: Meta's measured long lifetimes, and the notes on the subscription
// measurements still open, held against the runs they quote.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ObservedFile, type ObservedRun } from "../src/core/schema/observed.ts";
import { DEFAULT_PROOF_SCOPE } from "../src/core/v3/proof-report.ts";
import { ROOT } from "./helpers.ts";
import { openNote, report } from "./published-proof.ts";

it("retires the stale Muse 24h pending-publication note and reports the published measured long runs directly", () => {
  for (const note of DEFAULT_PROOF_SCOPE.pending_notes) {
    expect(note.note).not.toMatch(/pending publication/i);
    expect(note.refs?.some((ref) => ref.startsWith("meta-subscription/")) ?? false).toBe(false);
  }
  const metaRows = report.groups.find((group) => group.id === "meta")!.rows;
  expect(metaRows.map((row) => row.ref)).toEqual([
    "meta-subscription/muse-spark-1.3",
    "meta-subscription/muse-ember-1.0",
    "meta-subscription/muse-wonder-1.0",
  ]);
  for (const row of metaRows) {
    const cell = row.cells.cache_long;
    expect(cell.status, row.ref).toBe("explained");
    expect(cell.source, row.ref).toBe("measured");
    expect(cell.lifetime_s, row.ref).not.toBeNull();
    expect(cell.pending_note, row.ref).toBeNull();
    expect(cell.summary, row.ref).not.toMatch(/pending publication/i);
    expect(cell.proof?.met, row.ref).toBe(false);
  }
});

describe("the notes on the subscription measurements still open", () => {
  // A note's words are put together here from the runs it quotes, each looked up by its id, so that a date or a figure
  // that is not the run's fails. Nothing is said of other runs: one registered later must not stop a scheduled Publish.
  const observed = ObservedFile.parse(JSON.parse(readFileSync(join(ROOT, "data/sources/observed.json"), "utf8")));
  const runOf = (id: string, sentBy: Pick<ObservedRun, "route" | "client" | "model">): ObservedRun => {
    const run = observed.cache.find((item) => item.id === id);
    expect(run, id).toMatchObject(sentBy);
    return run!;
  };
  const day = (date: string): string => new Date(date).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
  const minutes = (seconds: number | null): number => seconds! / 60;

  it("quote the runs of GPT-6.1 Terra on the Codex login as they are recorded", () => {
    const { note } = openNote("openai", "GPT-6.1 Terra, short cache");
    const terra = { route: "codex-subscription", model: "gpt-6.1-terra" };
    const latest = runOf("own-clients-2026-11-23/CX4", { ...terra, client: "codex-cli" });
    const within = [latest.control!, ...latest.checks!.filter((check) => check.age_s <= 1800)];
    const sum = (part: "warm" | "total"): number => within.reduce((total, check) => total + check[part], 0);
    expect(note).toContain(`one run of the Codex CLI, on ${day(latest.date)}: every check hit through ${minutes(latest.all_warm_through_s)} minutes, and ${sum("warm")} of ${sum("total")} up to 30 minutes.`);

    const earlier = runOf("harness-2026-11-07/H3", { ...terra, client: "codex-cli" });
    const pi = runOf("harness-2026-11-07/H4", { ...terra, client: "pi+cliproxyapi" });
    expect(pi.date).toBe(earlier.date);
    expect(pi.tools).toMatchObject({ cliproxyapi: "8.0.53", provimux: null });
    expect(note).toContain(`On ${day(earlier.date)} the Codex CLI had hit on every check through ${minutes(earlier.all_warm_through_s)} minutes, and Pi, through CLIProxyAPI (the gateway used before Provimux), through ${minutes(pi.all_warm_through_s)} minutes.`);

    const probe = ["cpa-codex-long-2026-11-06/X2", "cpa-codex-long-2026-11-06/X2b", "logins-2026-11-17/LC2", "logins-long-2026-11-17/CL2"].map((id) => runOf(id, { ...terra, client: "cliproxyapi" }));
    const days = [...new Set(probe.map((run) => run.date))].sort();
    const misses = probe.map((run) => minutes(run.first_miss_s));
    expect(days).toHaveLength(2);
    expect(note).toContain(`through CLIProxyAPI on ${Number(days[0]!.slice(8))} and ${day(days[1]!)}, already missed at ${Math.min(...misses)} to ${Math.max(...misses)} minutes`);

    const since = latest.proof!.reasons.map((reason) => /^before_(\d{4}-\d{2}-\d{2}):/.exec(reason)?.[1]).find((date) => date !== undefined);
    expect(note).toContain(`The proof bar asks for runs from ${day(since!)} on`);
  });

  it("say of the Codex login's limits that the probe alone measured them, and only the input", () => {
    const { note } = openNote("openai", "Codex CLI limits");
    const asOf = "2026-12-15";
    expect(note).toContain(`Up to ${day(asOf)} ${asOf.slice(0, 4)} `);
    const limits = observed.limits.filter((row) => row.route === "codex-subscription" && (row.date ?? "") <= asOf);
    expect(limits.length).toBeGreaterThan(0);
    for (const row of limits) expect([row.client, row.output ?? null, row.output_accepted ?? null], row.model).toEqual(["cliproxyapi", null, null]);
  });

  it("quote the run of SWE-2.1 on Devin as it is recorded", () => {
    const { note } = openNote("devin", "SWE-2.1, short cache");
    const run = runOf("devin-swe-2-1-2026-11-27/W1", { route: "devin", client: "pi+cliproxyapi", model: "swe-2-1" });
    const [first, second, third, ...older] = run.checks!;
    expect(run.control).toEqual({ warm: 1, total: 1 });
    expect([third!, ...older].map((check) => check.warm)).toEqual([0, 0, 0]);
    expect(note).toContain(`made with Pi through Provimux on ${day(run.date)}. The immediate re-send hit, but at ${minutes(first!.age_s)} minutes only ${first!.warm} of ${first!.total} checks did, at ${minutes(second!.age_s)} minutes again ${second!.warm} of ${second!.total}, and from ${minutes(third!.age_s)} minutes on none.`);
    expect(note).toContain(`its prompt was small (${run.prompt_tokens!.toLocaleString("en-US")} tokens) and its Provimux, ${run.tools!.provimux}, is older than the bar asks for.`);
    expect(note).toContain(`shows the ${day(run.date)} run with its notes.`);
  });
});
