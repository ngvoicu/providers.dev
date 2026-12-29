// The step of the Publish workflow that commits the imported data, run as GitHub runs it (bash -e) in a scratch
// repository with a bare remote. git commit and git push are real; nothing leaves the temporary folder.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { ROOT, tempDataDir } from "./helpers.ts";

type Step = { name?: string; id?: string; if?: string; run?: string; uses?: string; with?: Record<string, string>; env?: Record<string, string> };
type Job = { steps: Step[]; outputs?: Record<string, string>; permissions?: Record<string, string>; needs?: string; if?: string; "continue-on-error"?: boolean };
const workflow = parse(readFileSync(join(ROOT, ".github", "workflows", "publish.yml"), "utf8")) as { permissions: Record<string, string>; jobs: { publish: Job; alert: Job } };
const steps = workflow.jobs.publish.steps;
const keepStep = steps.find((step) => step.name === "Keep the new snapshot")!;
const keep = keepStep.run!;

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
}
const write = (dir: string, path: string, content: string) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), content);
};

/** A checkout like the job's, with data/upstream, data/sources and data/sync-status.json committed, and data/pi if asked. */
function checkout(withPi: boolean): string {
  const root = tempDataDir();
  const remote = join(root, "remote.git");
  const dir = join(root, "work");
  execFileSync("git", ["init", "--bare", "-q", "-b", "main", remote]);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "test");
  git(dir, "config", "user.email", "test");
  git(dir, "config", "commit.gpgsign", "false");
  write(dir, "data/upstream/meta.json", JSON.stringify({ commit: "e06a33eb4d" }));
  write(dir, "data/upstream/providers/a.json", "{}\n");
  write(dir, "data/sources/observed.json", "{}\n");
  write(dir, "data/sync-status.json", "{}\n");
  if (withPi) {
    write(dir, "data/pi/meta.json", JSON.stringify({ revision: "sha256-dd93eb2741d05a80" }));
    write(dir, "data/pi/providers/p.json", "{}\n");
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  git(dir, "remote", "add", "origin", remote);
  git(dir, "push", "-q", "-u", "origin", "main");
  return dir;
}

/** The step as GitHub runs it; `revision7` is the import step's output pi_revision7, absent where it gave none. */
const runKeep = (dir: string, revision7?: string) => {
  const env: Record<string, string | undefined> = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", PI_REVISION7: revision7 ?? "" };
  return spawnSync("bash", ["-e", "-c", keep], { cwd: dir, encoding: "utf8", env });
};

describe("Keep the new snapshot (release review, blocker 3)", () => {
  it("commits a changed models.dev in a repository that never held data/pi/", () => {
    const dir = checkout(false);
    write(dir, "data/upstream/providers/a.json", '{"changed":true}\n');
    write(dir, "data/sync-status.json", '{"pi":{"status":"failed"}}\n');
    const result = runKeep(dir);
    expect(result.stderr).not.toContain("fatal");
    expect(result.status).toBe(0);
    expect(git(dir, "log", "-1", "--format=%s").trim()).toBe("sync: models.dev e06a33e");
    expect(git(dir, "status", "--porcelain")).toBe("");
    expect(git(dir, "rev-parse", "HEAD")).toBe(git(dir, "rev-parse", "origin/main"));
  });

  it("still commits data/pi/ where it exists, and names what changed from the import step's output", () => {
    const dir = checkout(true);
    write(dir, "data/pi/providers/p.json", '{"changed":true}\n');
    const result = runKeep(dir, "dd93eb2");
    expect(result.status).toBe(0);
    expect(git(dir, "log", "-1", "--format=%s").trim()).toBe("sync: pi dd93eb2");
    expect(git(dir, "status", "--porcelain")).toBe("");
  });

  it("without the step output the message says snapshot, whatever data/pi/meta.json holds", () => {
    const dir = checkout(true);
    write(dir, "data/pi/providers/p.json", '{"changed":true}\n');
    const result = runKeep(dir);
    expect(result.status).toBe(0);
    expect(git(dir, "log", "-1", "--format=%s").trim()).toBe("sync: pi snapshot");
  });

  it("reads no file of pi's: no path under data/pi/ but in git status and git add; the revision from the import step", () => {
    expect(keepStep.env).toEqual({ PI_REVISION7: "${{ steps.sync.outputs.pi_revision7 }}" });
    expect(keep).toContain('revision7="${PI_REVISION7:-snapshot}"');
    expect(keep).not.toContain("node -p \"require('./data/pi");
    // Comments read nothing.
    const named = keep.split("\n").filter((line) => /data\/pi\//.test(line) && !line.trim().startsWith("#"));
    expect(named.length).toBeGreaterThan(0);
    for (const line of named) expect(line, line).toMatch(/git (status|add)\b/);
  });

  it("commits a new or changed discovery file, data/sources/listed.json, as sync: listed; a changed measurements file stays sync: measurements", () => {
    const dir = checkout(false);
    write(dir, "data/sources/listed.json", '{"schema":1}\n');
    write(dir, "data/sources/listed.meta.json", '{"fetched_at":"now"}\n');
    const result = runKeep(dir);
    expect(result.status).toBe(0);
    expect(git(dir, "log", "-1", "--format=%s").trim()).toBe("sync: listed");
    expect(git(dir, "status", "--porcelain")).toBe("");
    write(dir, "data/sources/observed.json", '{"changed":true}\n');
    write(dir, "data/sources/listed.json", '{"schema":1,"changed":true}\n');
    expect(runKeep(dir).status).toBe(0);
    expect(git(dir, "log", "-1", "--format=%s").trim()).toBe("sync: measurements");
  });

  it("includes measurements (with short sha when available) alongside models.dev and pi", () => {
    const dir = checkout(true);
    write(dir, "data/upstream/providers/a.json", '{"changed":true}\n');
    write(dir, "data/pi/providers/p.json", '{"changed":true}\n');
    write(dir, "data/sources/observed.json", '{"changed":true}\n');
    write(dir, "data/sources/observed.meta.json", JSON.stringify({ sha256: "74bf8af5bb3c8e53" }));
    const combined = runKeep(dir, "dd93eb2");
    expect(combined.status, combined.stderr).toBe(0);
    expect(git(dir, "log", "-1", "--format=%s").trim()).toBe("sync: models.dev e06a33e, pi dd93eb2, measurements 74bf8af");

    const plain = checkout(false);
    write(plain, "data/upstream/providers/a.json", '{"changed":true}\n');
    write(plain, "data/sources/observed.json", '{"changed":true}\n');
    const withoutMeta = runKeep(plain);
    expect(withoutMeta.status, withoutMeta.stderr).toBe(0);
    expect(git(plain, "log", "-1", "--format=%s").trim()).toBe("sync: models.dev e06a33e, measurements");
  });

  it("commits a new or changed provider-docs check snapshot as sync: provider-docs, ignores meta-only updates, and keeps sync: workday", () => {
    const dir = checkout(false);
    write(dir, "data/sources/provider-docs.meta.json", '{"checked_at":"now"}\n');
    expect(runKeep(dir).status).toBe(0);
    expect(git(dir, "log", "-1", "--format=%s").trim()).toBe("start");
    write(dir, "data/sources/provider-docs.json", '{"schema":1}\n');
    const docsOnly = runKeep(dir);
    expect(docsOnly.status, docsOnly.stderr).toBe(0);
    expect(git(dir, "log", "-1", "--format=%s").trim()).toBe("sync: provider-docs");
    expect(git(dir, "status", "--porcelain")).toBe("");
    write(dir, "data/sources/workday.json", '{"schema":1}\n');
    write(dir, "data/sources/provider-docs.json", '{"schema":1,"changed":true}\n');
    const withWorkday = runKeep(dir);
    expect(withWorkday.status, withWorkday.stderr).toBe(0);
    expect(git(dir, "log", "-1", "--format=%s").trim()).toBe("sync: workday");
    expect(git(dir, "status", "--porcelain")).toBe("");
    write(dir, "data/sources/devin-page-check.json", '{"schema":1}\n');
    const devinOnly = runKeep(dir);
    expect(devinOnly.status, devinOnly.stderr).toBe(0);
    expect(git(dir, "log", "-1", "--format=%s").trim()).toBe("sync: devin-page-check");
    expect(git(dir, "status", "--porcelain")).toBe("");
  });

  it("commits nothing when only a time moved", () => {
    const dir = checkout(false);
    write(dir, "data/upstream/meta.json", JSON.stringify({ commit: "e06a33eb4d", checked_at: "later" }));
    expect(runKeep(dir).status).toBe(0);
    expect(git(dir, "log", "-1", "--format=%s").trim()).toBe("start");
  });
});

describe("the warning about an unreadable discovery file", () => {
  it("follows the import step's listed output, with fixed text", () => {
    const step = steps.find((item) => item.name === "Warn about an unreadable discovery file")!;
    expect(step.if).toBe("steps.sync.outputs.listed == 'failed'");
    expect(step.run).toMatch(/^echo "::warning title=The discovery file could not be read::[^"$`]*"$/);
  });
});

describe("the warning about a failed provider-docs check", () => {
  it("follows the benchmark warning with fixed text and feeds PART_DOCS into the deploy gate", () => {
    const benchmark = steps.findIndex((item) => item.name === "Warn about an unreadable benchmark file");
    const step = steps[benchmark + 1]!;
    expect(step.name).toBe("Warn about a failed provider-docs check");
    expect(step.if).toBe("steps.sync.outputs.docs == 'failed'");
    expect(step.run).toMatch(/^echo "::warning title=Provider docs check failed::[^"$`]*"$/);
    const gate = steps.find((item) => item.name === "Decide whether to deploy")!;
    expect(gate.env?.PART_DOCS).toBe("${{ steps.sync.outputs.docs }}");
  });
});

describe("the warning about pi data missing from the build", () => {
  it("stands directly after the build step, which has the id build, with its condition", () => {
    const build = steps.findIndex((step) => step.name === "Build the dataset and the site");
    expect(steps[build]!.id).toBe("build");
    expect(steps[build + 1]).toMatchObject({ name: "Warn about pi data missing from the build", if: "steps.build.outputs.pi == 'turned_away' || steps.build.outputs.pi == 'published_without_blocks'" });
    // Fixed text: nothing that came from pi is printed as a workflow command.
    expect(steps[build + 1]!.run).toBe(`echo "::warning title=pi data missing from the build::The dataset is built and deployed without pi's data, with pi's data but no pi block on any entry, or without the record of the last pi import. /api/v3/meta reports sources.pi.ok = false (pi-snapshot-unreadable, pi-no-blocks). The models.dev part is as usual; the safe values only pi states are published as unknown."`);
  });
});

describe("the warning about Pi providers not matched yet", () => {
  it("follows the warning about pi data, before the check, on the build's output, in fixed text: the data still deploys", () => {
    const build = steps.findIndex((step) => step.name === "Build the dataset and the site");
    const check = steps.findIndex((step) => step.name?.startsWith("Lint, type-check and test"));
    expect(steps[build + 2]).toMatchObject({ name: "Warn about Pi providers not matched yet", if: "steps.build.outputs.pi_unmatched == 'true'" });
    expect(build + 2).toBeLessThan(check);
    expect(steps[build + 2]!.run).toMatch(/^echo "::warning title=Pi providers not matched yet::[^"$`]*"$/);
  });
});

describe("a run that finds nothing new", () => {
  const withOutput = (dir: string) => {
    const output = join(dir, "..", "github-output");
    const summary = join(dir, "..", "github-summary.md");
    writeFileSync(output, "");
    writeFileSync(summary, "");
    const env: Record<string, string | undefined> = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", PI_REVISION7: "", GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary };
    return { output, summary, run: () => spawnSync("bash", ["-e", "-c", keep], { cwd: dir, encoding: "utf8", env }) };
  };

  it("commits nothing and says so in its outputs; a run that commits gives the commit it built", () => {
    const dir = checkout(false);
    const { output, run } = withOutput(dir);
    write(dir, "data/sync-status.json", '{"last_attempt_at":"later"}\n');
    expect(run().status).toBe(0);
    expect(readFileSync(output, "utf8")).toBe("committed=false\n");
    expect(git(dir, "log", "-1", "--format=%s").trim()).toBe("start");
    write(dir, "data/upstream/providers/a.json", '{"changed":true}\n');
    expect(run().status).toBe(0);
    expect(readFileSync(output, "utf8")).toContain(`built=${git(dir, "rev-parse", "HEAD").trim()}\ncommitted=true\n`);
  });

  it("fails closed without rebasing, pushing, or recording built when a newer commit reached main after checkout", () => {
    const dir = checkout(false);
    // Another clone pushes a commit to main meanwhile.
    const other = join(dir, "..", "other");
    execFileSync("git", ["clone", "-q", join(dir, "..", "remote.git"), other]);
    git(other, "config", "user.name", "test");
    git(other, "config", "user.email", "test");
    git(other, "config", "commit.gpgsign", "false");
    write(other, "README.md", "code\n");
    git(other, "add", "-A");
    git(other, "commit", "-q", "-m", "code");
    git(other, "push", "-q", "origin", "main");
    const remoteBefore = git(other, "rev-parse", "HEAD").trim();

    write(dir, "data/upstream/providers/a.json", '{"changed":true}\n');
    const { output, summary, run } = withOutput(dir);
    const result = run();
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("::error title=Snapshot push failed::");
    expect(result.stdout).toContain("zero deploy occurred");
    expect(readFileSync(output, "utf8")).toBe("");
    const summaryText = readFileSync(summary, "utf8");
    expect(summaryText).toContain("`blocked`");
    expect(summaryText).toContain("Inspect Git's error output");
    expect(summaryText).not.toContain("because `main` changed");
    // Remote main is untouched (still at the intervening commit) and local HEAD was never rebased onto it.
    expect(git(other, "ls-remote", "origin", "refs/heads/main").split(/\s+/)[0]).toBe(remoteBefore);
    expect(git(dir, "log", "-2", "--format=%s").trim().split("\n")).toEqual(["sync: models.dev e06a33e", "start"]);
  });

  it("reports a generic push-failure message without claiming main advanced when the remote is unreachable", () => {
    const dir = checkout(false);
    git(dir, "remote", "set-url", "origin", join(dir, "..", "missing-remote.git"));
    write(dir, "data/upstream/providers/a.json", '{"changed":true}\n');
    const { output, summary, run } = withOutput(dir);
    const result = run();
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("::error title=Snapshot push failed::");
    expect(result.stdout).not.toContain("main changed");
    expect(result.stdout).not.toContain("main advanced");
    expect(readFileSync(output, "utf8")).toBe("");
    const summaryText = readFileSync(summary, "utf8");
    expect(summaryText).toContain("`blocked`");
    expect(summaryText).toContain("Inspect Git's error output");
    expect(summaryText).not.toContain("main changed");
    expect(summaryText).not.toContain("main advanced");
  });
});

describe("the schedule", () => {
  const on = parse(readFileSync(join(ROOT, ".github", "workflows", "publish.yml"), "utf8")).on as { schedule: { cron: string }[] };
  it("has four slots a day at uneven minutes, about six hours apart, and one at 00:07 UTC for the dated prices", () => {
    const all = on.schedule.map(({ cron }) => {
      const [minute, hour, ...rest] = cron.split(" ");
      expect(rest).toEqual(["*", "*", "*"]);
      return Number(hour) * 60 + Number(minute);
    }).sort((a, b) => a - b);
    expect(all).toHaveLength(5);
    // Every dated change in the data is at 00:00 UTC: the day's first run puts it in the headline minutes after.
    expect(all[0]).toBe(7);
    const slots = all.slice(1);
    for (const slot of all) expect([0, 15, 30, 45]).not.toContain(slot % 60);
    const gaps = slots.map((slot, at) => ((slots[(at + 1) % 4]! - slot + 1440) % 1440));
    for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(5 * 60);
  });

  it("restricts Publish to refs/heads/main before checkout, checks out main, and deploys only as the gate says", () => {
    expect(steps[0]).toMatchObject({ name: "Require main branch", env: { TARGET_REF: "${{ github.ref }}" } });
    expect(steps[1]).toMatchObject({ uses: "actions/checkout@v7", id: "checkout", with: { ref: "refs/heads/main" } });
    expect(steps[2]).toMatchObject({ uses: "actions/setup-node@v7" });
    const deploy = steps.find((step) => step.name === "Deploy to Cloudflare")!;
    expect(deploy.if).toBe("steps.gate.outputs.deploy == 'true'");
    expect(deploy.run).toContain('npx wrangler deploy --message "commit $BUILT"');
    const gate = steps.findIndex((step) => step.name === "Decide whether to deploy");
    expect(steps[gate + 1]).toBe(deploy);
    expect(steps[gate]!.run).toBe("node scripts/deploy-gate.ts");
  });
});

describe("the alert about failing scheduled runs", () => {
  const { publish, alert } = workflow.jobs;

  it("runs after Publish: on every scheduled run, and on a manual one that succeeded; never on a push or a cancelled run", () => {
    expect(alert.needs).toBe("publish");
    expect(alert.if).toBe("!cancelled() && github.server_url == 'https://github.com' && (github.event_name == 'schedule' || (github.event_name == 'workflow_dispatch' && needs.publish.result == 'success'))");
    expect(alert.steps.at(-1)).toEqual({
      name: "Open or close the alert issue", run: "node scripts/publish-alert.ts",
      env: { GITHUB_TOKEN: "${{ github.token }}", PUBLISH_RESULT: "${{ needs.publish.result }}", PUBLISH_COMMIT: "${{ needs.publish.outputs.commit }}" },
    });
    // The commit that is deployed: the snapshot's where the run pushed one ("Keep the new snapshot" gives `built` only then).
    expect(publish.outputs).toEqual({ commit: "${{ steps.keep.outputs.built || steps.checkout.outputs.commit }}" });
  });

  it("alone may write issues, and cannot fail Publish", () => {
    expect(workflow.permissions).toEqual({ contents: "write" });
    expect(publish.permissions).toBeUndefined();
    expect(alert.permissions).toEqual({ contents: "read", actions: "read", issues: "write" });
    expect(alert["continue-on-error"]).toBe(true);
  });
});

describe("the checks before the snapshot is kept", () => {
  const push = steps.findIndex((step) => step.name === "Lint, type-check and test");
  const [all, invariants, code, pinned, warn, next] = steps.slice(push, push + 6);

  it("run every test on a push, strictly", () => {
    expect(all).toEqual({ name: "Lint, type-check and test", if: "github.event_name == 'push'", run: "npm run check" });
  });

  it("stop a run that imported on what any data must keep, and on the pinned facts unless the code is the live site's", () => {
    expect(invariants).toEqual({
      name: "Lint, type-check and test what any import must keep", if: "github.event_name != 'push'",
      env: { ALLOW_REDUNDANT_OVERRIDE: "1", ALLOW_UNMATCHED_INTRODUCTORY: "1" },
      run: "npm run lint && npm run typecheck && npm run test:invariants",
    });
    expect(code).toEqual({
      name: "Compare the code with the live site", id: "code", if: "github.event_name != 'push'", run: "node scripts/pinned-gate.ts",
      env: { CLOUDFLARE_API_TOKEN: "${{ secrets.CLOUDFLARE_API_TOKEN }}", CLOUDFLARE_ACCOUNT_ID: "${{ secrets.CLOUDFLARE_ACCOUNT_ID }}" },
    });
    expect(pinned).toMatchObject({ id: "pinned", if: "github.event_name != 'push'", "continue-on-error": "${{ steps.code.outputs.warn_only == 'true' }}" });
    expect(pinned!.run).toMatch(/^npm run test:pinned -- /);
    expect(warn!.if).toBe("steps.pinned.outcome == 'failure'");
    expect(next!.name).toBe("Keep the new snapshot");
  });

  const warning = (report: object | null) => {
    const dir = tempDataDir();
    const summary = join(dir, "summary.md");
    if (report) writeFileSync(join(dir, "pinned.json"), JSON.stringify(report));
    const result = spawnSync("bash", ["-e", "-c", warn!.run!], { encoding: "utf8", env: { ...process.env, RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: summary } });
    expect(result.status, result.stderr).toBe(0);
    return { log: result.stdout, summary: readFileSync(summary, "utf8") };
  };

  it("name every failed test, and a file that failed before its tests, in the job summary", () => {
    const { log, summary } = warning({ testResults: [
      { name: "/home/runner/work/site/tests/a.pinned.test.ts", status: "failed", assertionResults: [{ status: "passed", fullName: "a holds" }, { status: "failed", fullName: "a costs $3" }, { status: "failed", fullName: "a ends\n  in May" }] },
      { name: "/home/runner/work/site/tests/b.pinned.test.ts", status: "failed", assertionResults: [] },
      { name: "/home/runner/work/site/tests/c.pinned.test.ts", status: "passed", assertionResults: [{ status: "passed", fullName: "c holds" }] },
    ] });
    expect(log).toMatch(/^::warning title=Pinned facts no longer hold::[^\n]*: 3 failed\.[^\n]*\n$/);
    expect(summary).toContain("### Pinned facts no longer hold\n");
    expect(summary.match(/^- .*$/gm)).toEqual(["- `tests/a.pinned.test.ts`: a costs $3", "- `tests/a.pinned.test.ts`: a ends in May", "- `tests/b.pinned.test.ts`: the file itself"]);
  });

  it("say so when the tests left no report", () => {
    const { log, summary } = warning(null);
    expect(log).toContain("::warning title=Pinned facts no longer hold::");
    expect(log).toContain("they did not finish");
    expect(summary).toContain("- The tests did not finish. See the `Test the pinned facts` step.");
  });
});

describe("whether a pinned test that fails only warns (scripts/pinned-gate.ts)", () => {
  /** A checkout like checkout(true), with one source file: the commit the live site was deployed from. */
  const live = () => {
    const dir = checkout(true);
    return { dir, commit: commit(dir, "src/page.ts") };
  };
  const commit = (dir: string, ...paths: string[]): string => {
    for (const path of paths) write(dir, path, `${git(dir, "rev-parse", "HEAD")}\n`);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", paths.join(", "));
    git(dir, "push", "-q", "origin", "main");
    return git(dir, "rev-parse", "HEAD").trim();
  };

  /** The gate in a new checkout of main as the job has it, HEAD alone; `message` is the live Worker version's, null where wrangler fails. */
  const gate = (dir: string, message: string | null) => {
    const root = tempDataDir();
    const job = join(root, "job");
    execFileSync("git", ["clone", "-q", "--depth=1", `file://${join(dir, "..", "remote.git")}`, job]);
    expect(git(job, "rev-list", "--count", "HEAD").trim()).toBe("1");
    // What the import wrote is not committed yet.
    write(job, "data/upstream/providers/a.json", '{"imported":true}\n');
    const npx = join(root, "npx");
    writeFileSync(npx, message === null ? "#!/bin/sh\nexit 1\n" : [
      "#!/bin/sh",
      'if [ "$2" = "deployments" ]; then echo \'{"versions":[{"version_id":"v1","percentage":100}]}\';',
      `else echo '${JSON.stringify({ annotations: { "workers/message": message } })}'; fi`,
    ].join("\n"));
    chmodSync(npx, 0o755);
    const output = join(root, "output");
    const result = spawnSync(process.execPath, [join(ROOT, "scripts/pinned-gate.ts")], {
      cwd: job, encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", PATH: `${root}:${process.env.PATH ?? ""}`, GITHUB_ACTIONS: "true", GITHUB_OUTPUT: output },
    });
    expect(result.status, result.stderr).toBe(0);
    return { log: result.stdout, output: readFileSync(output, "utf8") };
  };

  it("yes where main is the live commit, or differs from it only in what the snapshot step commits", () => {
    const { dir, commit: deployed } = live();
    expect(gate(dir, `commit ${deployed}`)).toEqual({ log: expect.stringMatching(/^A pinned test that fails only warns: /), output: "warn_only=true\n" });
    const imported = [...keep.matchAll(/git add (data\/[^\n;]*)/g)].flatMap((match) => match[1]!.split(" "));
    expect(imported).toEqual(["data/upstream", "data/sources", "data/sync-status.json", "data/pi"]);
    for (const path of imported) {
      commit(dir, path.endsWith(".json") ? path : `${path}/new.json`);
      expect(gate(dir, `commit ${deployed}`).output, path).toBe("warn_only=true\n");
    }
  });

  it("no where anything else differs, also under a later import: such a push may have failed and never been deployed", () => {
    for (const path of ["src/page.ts", "tests/a.pinned.test.ts", "data/authored/overrides/a.yaml", "data/sources.ts", "README.md"]) {
      const { dir, commit: deployed } = live();
      commit(dir, path);
      commit(dir, "data/upstream/providers/a.json");
      const { log, output } = gate(dir, `commit ${deployed}`);
      expect(output, path).toBe("warn_only=false\n");
      expect(log).toContain("::notice title=The pinned facts must hold in this run::A pinned test that fails stops this run: ");
      expect(log).toContain(`differs from the live site's commit ${deployed.slice(0, 7)} (${path})`);
    }
    // A file moved into the imported data left the code.
    const { dir, commit: deployed } = live();
    git(dir, "mv", "src/page.ts", "data/sources/page.ts");
    commit(dir, "data/sources/listed.json", "src/new.ts");
    expect(gate(dir, `commit ${deployed}`)).toEqual({ log: expect.stringContaining("(src/new.ts and 1 more)"), output: "warn_only=false\n" });
  });

  it("no where the live commit is not known, or origin does not have it", () => {
    const { dir } = live();
    for (const message of [null, "deployed by hand"]) {
      expect(gate(dir, message)).toEqual({ log: expect.stringContaining("the commit of the live site is not known"), output: "warn_only=false\n" });
    }
    expect(gate(dir, `commit ${"f".repeat(40)}`)).toEqual({ log: expect.stringContaining("the live site's commit fffffff could not be compared"), output: "warn_only=false\n" });
  });
});

describe("the file count", () => {
  const scripts = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
  const check = (parse(readFileSync(join(ROOT, ".github", "workflows", "check.yml"), "utf8")) as { jobs: { check: { steps: Step[] } } }).jobs.check.steps;

  it("is the last step of npm run build, so it runs in Publish, in Check and on a laptop alike", () => {
    expect(scripts.build!.split(" && ").at(-1)).toBe("node scripts/count-files.ts");
  });

  it("counts what the build wrote: the data, the check of Devin's models page, the templates, then the pages, then the count", () => {
    // The check of Devin's page only warns (tests/devin-check.test.ts): it never stops the build.
    expect(scripts.build!.split(" && ")).toEqual(["npm run data", "node scripts/devin-check.ts", "npm run build:site", "node scripts/build-pages.ts", "node scripts/count-files.ts"]);
    // No staging of a snapshot folder and its pointer any more, and no build of the data without the templates.
    expect(scripts.stage).toBeUndefined();
    expect(scripts["refresh:data"]).toBeUndefined();
  });

  it("runs in Publish's build step, before the checks, the commit of the snapshot and the deploy", () => {
    const build = steps.findIndex((step) => step.name === "Build the dataset and the site");
    expect(steps[build]!.run).toBe("npm run build");
    // No continue-on-error: a failed count stops the run.
    expect(steps[build]).not.toHaveProperty("continue-on-error");
    for (const later of ["Lint, type-check and test", "Lint, type-check and test what any import must keep", "Keep the new snapshot", "Decide whether to deploy", "Deploy to Cloudflare"]) {
      expect(steps.findIndex((step) => step.name === later), later).toBeGreaterThan(build);
    }
  });

  it("gives Publish half an hour: a day's first deploy with new data uploads every page", () => {
    expect((parse(readFileSync(join(ROOT, ".github", "workflows", "publish.yml"), "utf8")) as { jobs: { publish: { "timeout-minutes": number } } }).jobs.publish["timeout-minutes"]).toBe(30);
  });

  it("runs in Check's build step too, on Node-24-compatible actions", () => {
    expect(check[0]).toMatchObject({ uses: "actions/checkout@v7" });
    expect(check[1]).toMatchObject({ uses: "actions/setup-node@v7" });
    const build = check.findIndex((step) => step.name === "Build the dataset and the site");
    expect(check[build]!.run).toBe("npm run build");
    expect(check[build]).not.toHaveProperty("continue-on-error");
  });
});

describe("build-data.ts GitHub Actions warnings and check.yml offline flag", () => {
  it("configures SKIP_DEVIN_CHECK in check.yml and emits ::warning:: formatting in build-data.ts", () => {
    const checkYml = readFileSync(join(ROOT, ".github/workflows/check.yml"), "utf8");
    expect(checkYml).toContain('SKIP_DEVIN_CHECK: "1"');
    const buildData = readFileSync(join(ROOT, "scripts/build-data.ts"), "utf8");
    expect(buildData).toContain('issue.level === "warning" && process.env.GITHUB_ACTIONS === "true"');
    expect(buildData).toContain("::warning title=");
  });
});

describe("Publish workflow safety invariants and deploy outcomes", () => {
  const requireMainStep = steps.find((step) => step.name === "Require main branch")!;
  const deployStep = steps.find((step) => step.name === "Deploy to Cloudflare")!;
  const gateStep = steps.find((step) => step.name === "Decide whether to deploy")!;

  const runRequireMain = (targetRef: string) => {
    const root = tempDataDir();
    const summary = join(root, "require-main-summary.md");
    writeFileSync(summary, "");
    const result = spawnSync("bash", ["-e", "-c", requireMainStep.run!], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, TARGET_REF: targetRef, GITHUB_STEP_SUMMARY: summary },
    });
    return { result, summary: readFileSync(summary, "utf8") };
  };

  const runDeploy = (dir: string, extraEnv: Record<string, string>) => {
    const bin = join(dir, "..", "bin");
    mkdirSync(bin, { recursive: true });
    const marker = join(dir, "..", "wrangler-args.txt");
    const npx = join(bin, "npx");
    writeFileSync(npx, `#!/bin/sh\nprintf '%s\\n' "$*" > "${marker}"\n`);
    chmodSync(npx, 0o755);
    const output = join(dir, "..", "deploy-output");
    const summary = join(dir, "..", "deploy-summary.md");
    writeFileSync(output, "");
    writeFileSync(summary, "");
    const result = spawnSync("bash", ["-e", "-c", deployStep.run!], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        CLOUDFLARE_API_TOKEN: "",
        CLOUDFLARE_ACCOUNT_ID: "",
        SYNC_OUTCOME: "success",
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        ...extraEnv,
      },
    });
    return {
      result,
      output: readFileSync(output, "utf8"),
      summary: readFileSync(summary, "utf8"),
      wranglerArgs: existsSync(marker) ? readFileSync(marker, "utf8").trim() : null,
    };
  };

  it("allows refs/heads/main and fails closed on non-main branches, tags, or empty refs before checkout", () => {
    const mainRun = runRequireMain("refs/heads/main");
    expect(mainRun.result.status, mainRun.result.stderr).toBe(0);
    expect(mainRun.result.stdout).toBe("");
    expect(mainRun.summary).toBe("");

    for (const badRef of ["refs/heads/old-branch", "refs/heads/feat/test", "refs/tags/v1.0.0", ""]) {
      const blocked = runRequireMain(badRef);
      expect(blocked.result.status, badRef).not.toBe(0);
      expect(blocked.result.stdout, badRef).toContain("::error title=Publish restricted to main::");
      expect(blocked.result.stderr, badRef).toContain(badRef || "<empty>");
      expect(blocked.summary, badRef).toContain("`blocked`");
    }
  });

  it("never rebases or force-pushes in publish.yml, pushes strictly to refs/heads/main, wires BUILT_COMMIT and CHECKOUT_COMMIT into deploy-gate, and keeps check.yml PR-safe", () => {
    const publishText = readFileSync(join(ROOT, ".github/workflows/publish.yml"), "utf8");
    const executableLines = publishText.split("\n").filter((line) => !line.trim().startsWith("#")).join("\n");
    expect(executableLines).not.toMatch(/\bgit\s+pull\b/);
    expect(executableLines).not.toMatch(/\bgit\s+rebase\b/);
    expect(executableLines).not.toMatch(/\bgit\s+push\b[^\n]*(?:--force|-f\b)/);
    expect(executableLines).toContain("git push origin HEAD:refs/heads/main");
    expect(executableLines).not.toMatch(/[^'"]@\{u\}/);

    expect(steps[0]!.name).toBe("Require main branch");
    expect(steps[1]!.id).toBe("checkout");
    expect(gateStep.env?.BUILT_COMMIT).toBe("${{ steps.keep.outputs.built }}");
    expect(gateStep.env?.CHECKOUT_COMMIT).toBe("${{ steps.checkout.outputs.commit }}");

    const checkDoc = parse(readFileSync(join(ROOT, ".github/workflows/check.yml"), "utf8")) as {
      permissions?: Record<string, string>;
      jobs: { check: { steps: Step[] } };
    };
    expect(checkDoc.permissions).toEqual({ contents: "read" });
    expect(checkDoc.jobs.check.steps[0]?.with?.["persist-credentials"]).toBe(false);
    const checkRaw = readFileSync(join(ROOT, ".github/workflows/check.yml"), "utf8");
    expect(checkRaw).not.toContain("secrets.");
    expect(checkRaw).not.toContain("wrangler deploy");
    // A pull request runs every test, as a push does, and accepts no redundant override.
    expect(checkDoc.jobs.check.steps.at(-1)).toEqual({ name: "Lint, type-check and test", run: "npm run check" });
  });

  it("emits an explicit warning and distinct summary outcome when Cloudflare deploy credentials are absent (fork-safe)", () => {
    const dir = checkout(false);
    const head = git(dir, "rev-parse", "HEAD").trim();
    const { result, output, summary, wranglerArgs } = runDeploy(dir, { BUILT: head });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("::warning title=Deploy skipped (missing Cloudflare credentials)::");
    expect(result.stdout).toContain("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID");
    expect(output).toBe("outcome=skipped-missing-credentials\n");
    expect(summary).toContain("`skipped-missing-credentials`");
    expect(summary).toContain(head);
    expect(wranglerArgs).toBeNull();
  });

  it("refuses to deploy when BUILT != git rev-parse HEAD, even when credentials are present or absent", () => {
    const dir = checkout(false);
    const wrong = "f".repeat(40);
    const credentialSets: Record<string, string>[] = [{}, { CLOUDFLARE_API_TOKEN: "tok", CLOUDFLARE_ACCOUNT_ID: "acct" }];
    for (const creds of credentialSets) {
      const { result, summary, wranglerArgs } = runDeploy(dir, { BUILT: wrong, ...creds });
      expect(result.status).not.toBe(0);
      expect(result.stdout).toContain("::error title=Deploy commit mismatch::");
      expect(summary).toContain("`blocked`");
      expect(wranglerArgs).toBeNull();
    }
  });

  it("refuses to deploy when live origin refs/heads/main advanced past BUILT or cannot be queried", () => {
    const dir = checkout(false);
    const builtHead = git(dir, "rev-parse", "HEAD").trim();

    // Another clone advances origin/main during a no-push run (or after push) while local HEAD == BUILT stays behind.
    const other = join(dir, "..", "other");
    execFileSync("git", ["clone", "-q", join(dir, "..", "remote.git"), other]);
    git(other, "config", "user.name", "test");
    git(other, "config", "user.email", "test");
    git(other, "config", "commit.gpgsign", "false");
    write(other, "README.md", "newer main commit\n");
    git(other, "add", "-A");
    git(other, "commit", "-q", "-m", "newer");
    git(other, "push", "-q", "origin", "main");
    const advancedRemote = git(other, "rev-parse", "HEAD").trim();
    expect(advancedRemote).not.toBe(builtHead);

    const credentialSets: Record<string, string>[] = [{}, { CLOUDFLARE_API_TOKEN: "tok", CLOUDFLARE_ACCOUNT_ID: "acct" }];
    for (const creds of credentialSets) {
      const { result, summary, wranglerArgs } = runDeploy(dir, { BUILT: builtHead, ...creds });
      expect(result.status).not.toBe(0);
      expect(result.stdout).toContain("::error title=Remote main mismatch::");
      expect(result.stdout).toContain(advancedRemote);
      expect(summary).toContain("`blocked`");
      expect(summary).toContain(advancedRemote);
      expect(wranglerArgs).toBeNull();
    }

    // Unreachable remote also fails closed before deploy.
    git(dir, "remote", "set-url", "origin", join(dir, "..", "missing-remote.git"));
    const unreachable = runDeploy(dir, { BUILT: builtHead, CLOUDFLARE_API_TOKEN: "tok", CLOUDFLARE_ACCOUNT_ID: "acct" });
    expect(unreachable.result.status).not.toBe(0);
    expect(unreachable.result.stdout).toContain("::error title=Remote main check failed::");
    expect(unreachable.summary).toContain("`blocked`");
    expect(unreachable.wranglerArgs).toBeNull();
  });

  it("deploys matching HEAD and live origin/main with commit message and distinguishes deployed vs deployed-last-good outcomes", () => {
    const dir = checkout(false);
    const head = git(dir, "rev-parse", "HEAD").trim();

    const normal = runDeploy(dir, { BUILT: head, CLOUDFLARE_API_TOKEN: "tok", CLOUDFLARE_ACCOUNT_ID: "acct", SYNC_OUTCOME: "success" });
    expect(normal.result.status, normal.result.stderr).toBe(0);
    expect(normal.wranglerArgs).toBe(`wrangler deploy --message commit ${head}`);
    expect(normal.output).toBe("outcome=deployed\n");
    expect(normal.summary).toContain("`deployed`");

    const lastGood = runDeploy(dir, { BUILT: head, CLOUDFLARE_API_TOKEN: "tok", CLOUDFLARE_ACCOUNT_ID: "acct", SYNC_OUTCOME: "failure" });
    expect(lastGood.result.status, lastGood.result.stderr).toBe(0);
    expect(lastGood.wranglerArgs).toBe(`wrangler deploy --message commit ${head}`);
    expect(lastGood.output).toBe("outcome=deployed-last-good\n");
    expect(lastGood.summary).toContain("`deployed-last-good`");
  });
});
