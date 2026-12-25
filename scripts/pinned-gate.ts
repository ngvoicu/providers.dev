// node scripts/pinned-gate.ts: the Publish workflow's step "Compare the code with the live site", for a run that
// imported. It writes warn_only=true to GITHUB_OUTPUT only where nothing but imported data differs between the commit
// the live site was deployed from and HEAD: a pinned test that fails then fails on a fact of the data. Any other HEAD
// may be a push that failed on those tests and was never deployed, so they stop the run; so they do where the live
// commit is not known or cannot be compared. The two trees are compared, not their histories.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { readLiveCommit } from "./lib/live-commit.ts";

/** What an import writes: the paths the step "Keep the new snapshot" commits. */
const IMPORTED = ["data/upstream", "data/sources", "data/sync-status.json", "data/pi"];

const git = (...args: string[]): string => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 }).trim();

/** The files outside the imported data that differ between `commit` and HEAD. The job's checkout holds HEAD alone. */
function codeChangedSince(commit: string): string[] {
  if (commit !== git("rev-parse", "HEAD")) git("fetch", "--quiet", "--no-tags", "--depth=1", "origin", commit);
  const names = git("diff", "--name-only", "--no-renames", commit, "HEAD", "--", ".", ...IMPORTED.map((path) => `:(exclude)${path}`));
  return names === "" ? [] : names.split("\n");
}

/** Why the pinned tests must hold in this run; null = they may only warn. */
function whyPinnedMustHold(live: string | null): string | null {
  if (live === null) return "the commit of the live site is not known";
  try {
    const changed = codeChangedSince(live);
    if (changed.length === 0) return null;
    return `more than imported data differs from the live site's commit ${live.slice(0, 7)} (${changed.length === 1 ? changed[0] : `${changed[0]} and ${changed.length - 1} more`})`;
  } catch (error) {
    return `the live site's commit ${live.slice(0, 7)} could not be compared (${error instanceof Error ? error.message.split("\n")[0] : String(error)})`;
  }
}

const reason = whyPinnedMustHold(readLiveCommit());
if (reason === null) {
  console.log("A pinned test that fails only warns: nothing but imported data differs from the live site's commit.");
} else {
  const annotation = process.env.GITHUB_ACTIONS === "true" ? "::notice title=The pinned facts must hold in this run::" : "";
  console.log(`${annotation}A pinned test that fails stops this run: ${reason}.`);
}
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `warn_only=${reason === null}\n`);
