// The step of the Publish workflow that commits the imported data, run as GitHub runs it (bash -e) in a scratch
// repository with a bare remote. git commit and git push are real; nothing leaves the temporary folder.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { ROOT, tempDataDir } from "./helpers.ts";

type Step = { name?: string; id?: string; if?: string; run?: string; uses?: string; with?: Record<string, string>; env?: Record<string, string> };
const workflow = parse(readFileSync(join(ROOT, ".github", "workflows", "publish.yml"), "utf8")) as { jobs: { publish: { steps: Step[] } } };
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

/** A checkout like the job's, with data/upstream, data/sources and data/sync-status.json committed. */
function checkout(): string {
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
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  git(dir, "remote", "add", "origin", remote);
  git(dir, "push", "-q", "-u", "origin", "main");
  return dir;
}

/** The step as GitHub runs it. */
const runKeep = (dir: string) => {
  const env: Record<string, string | undefined> = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  return spawnSync("bash", ["-e", "-c", keep], { cwd: dir, encoding: "utf8", env });
};

describe("Keep the new snapshot (release review, blocker 3)", () => {
  it("commits a changed models.dev", () => {
    const dir = checkout();
    write(dir, "data/upstream/providers/a.json", '{"changed":true}\n');
    const result = runKeep(dir);
    expect(result.stderr).not.toContain("fatal");
    expect(result.status).toBe(0);
    expect(git(dir, "log", "-1", "--format=%s").trim()).toBe("sync: models.dev e06a33e");
    expect(git(dir, "status", "--porcelain")).toBe("");
    expect(git(dir, "rev-parse", "HEAD")).toBe(git(dir, "rev-parse", "origin/main"));
  });

  it("commits nothing of Pi's: a file under data/pi/ is no snapshot, and the step takes no Pi output", () => {
    const dir = checkout();
    write(dir, "data/pi/providers/p.json", '{"changed":true}\n');
    expect(runKeep(dir).status).toBe(0);
    expect(git(dir, "log", "-1", "--format=%s").trim()).toBe("start");
    expect(git(dir, "status", "--porcelain")).toBe("?? data/pi/\n");
    expect(keepStep.env).toBeUndefined();
    expect(keep).not.toMatch(/data\/pi|PI_|\bpi\b/);
  });

  it("commits a new or changed discovery file, data/sources/listed.json, as sync: listed; a changed measurements file stays sync: measurements", () => {
    const dir = checkout();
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

  it("includes measurements (with short sha when available) alongside models.dev", () => {
    const dir = checkout();
    write(dir, "data/upstream/providers/a.json", '{"changed":true}\n');
    write(dir, "data/sources/observed.json", '{"changed":true}\n');
    write(dir, "data/sources/observed.meta.json", JSON.stringify({ sha256: "74bf8af5bb3c8e53" }));
    const combined = runKeep(dir);
    expect(combined.status, combined.stderr).toBe(0);
    expect(git(dir, "log", "-1", "--format=%s").trim()).toBe("sync: models.dev e06a33e, measurements 74bf8af");

    const plain = checkout();
    write(plain, "data/upstream/providers/a.json", '{"changed":true}\n');
    write(plain, "data/sources/observed.json", '{"changed":true}\n');
    const withoutMeta = runKeep(plain);
    expect(withoutMeta.status, withoutMeta.stderr).toBe(0);
    expect(git(plain, "log", "-1", "--format=%s").trim()).toBe("sync: models.dev e06a33e, measurements");
  });

  it("commits a new or changed provider-docs check snapshot as sync: provider-docs, ignores meta-only updates, and keeps sync: workday", () => {
    const dir = checkout();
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
    const dir = checkout();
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

describe("Pi's catalog in the workflow", () => {
  it("has no step, output or warning of Pi's data: its catalog is not imported", () => {
    const text = readFileSync(join(ROOT, ".github", "workflows", "publish.yml"), "utf8");
    expect(text).not.toMatch(/\bpi\b|\bpi_|data\/pi/i);
    const build = steps.findIndex((step) => step.name === "Build the dataset and the site");
    expect(steps[build]!.id).toBe("build");
  });
});

describe("a run that finds nothing new", () => {
  const withOutput = (dir: string) => {
    const output = join(dir, "..", "github-output");
    writeFileSync(output, "");
    const env: Record<string, string | undefined> = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", PI_REVISION7: "", GITHUB_OUTPUT: output };
    return { output, run: () => spawnSync("bash", ["-e", "-c", keep], { cwd: dir, encoding: "utf8", env }) };
  };

  it("commits nothing and says so in its outputs; a run that commits gives the commit it built", () => {
    const dir = checkout();
    const { output, run } = withOutput(dir);
    write(dir, "data/sync-status.json", '{"last_attempt_at":"later"}\n');
    expect(run().status).toBe(0);
    expect(readFileSync(output, "utf8")).toBe("committed=false\n");
    expect(git(dir, "log", "-1", "--format=%s").trim()).toBe("start");
    write(dir, "data/upstream/providers/a.json", '{"changed":true}\n');
    expect(run().status).toBe(0);
    expect(readFileSync(output, "utf8")).toContain(`built=${git(dir, "rev-parse", "HEAD").trim()}\ncommitted=true\n`);
  });

  it("puts its snapshot on top of a commit that reached main after the checkout, and pushes", () => {
    const dir = checkout();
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
    write(dir, "data/upstream/providers/a.json", '{"changed":true}\n');
    const result = withOutput(dir).run();
    expect(result.status, result.stderr).toBe(0);
    expect(git(dir, "log", "-3", "--format=%s").trim().split("\n")).toEqual(["sync: models.dev e06a33e", "code", "start"]);
    expect(git(dir, "rev-parse", "HEAD")).toBe(git(dir, "rev-parse", "origin/main"));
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

  it("checks out main as it is when the run starts, and deploys only as the gate says, naming the commit it built", () => {
    expect(steps[0]).toMatchObject({ uses: "actions/checkout@v7", with: { ref: "${{ github.ref }}" } });
    expect(steps[1]).toMatchObject({ uses: "actions/setup-node@v7" });
    const deploy = steps.find((step) => step.name === "Deploy to Cloudflare")!;
    expect(deploy.if).toBe("steps.gate.outputs.deploy == 'true'");
    expect(deploy.run).toContain('npx wrangler deploy --message "commit $BUILT"');
    const gate = steps.findIndex((step) => step.name === "Decide whether to deploy");
    expect(steps[gate + 1]).toBe(deploy);
    expect(steps[gate]!.run).toBe("node scripts/deploy-gate.ts");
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
    for (const later of ["Lint, type-check and test", "Keep the new snapshot", "Decide whether to deploy", "Deploy to Cloudflare"]) {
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
