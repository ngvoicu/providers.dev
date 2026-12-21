// node scripts/deploy-gate.ts: the Publish workflow's step "Decide whether to deploy". It verifies that the built
// commit matches repository HEAD (failing closed on any mismatch or post-build rebase), writes deploy=true|false,
// built=<sha>, and outcome=... to GITHUB_OUTPUT, and says why (scripts/lib/deploy-gate.ts). It reads the live site
// only for a scheduled run that found nothing new; any error while reading means deploy.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import type { PromotionNote } from "../src/core/introductory.ts";
import { readJsonIfExists } from "./lib/files.ts";
import { commitOfMessage, datasetOf, deployDecision, generatedAtOf, liveImportsOf, shouldReadLiveState, verifyBuiltCommit, type GateInput } from "./lib/deploy-gate.ts";

const env = process.env;

function failClosed(title: string, message: string): never {
  console.error(`Deploy blocked: ${message}.`);
  if (env.GITHUB_ACTIONS === "true") console.log(`::error title=${title}::${message}`);
  if (env.GITHUB_STEP_SUMMARY) {
    appendFileSync(env.GITHUB_STEP_SUMMARY, `### Deploy\n\n- **Outcome:** \`blocked\` — ${message}.\n\n`);
  }
  process.exit(1);
}

const parts: Record<string, string> = {};
for (const part of ["upstream", "measurements", "pi", "listed", "workday", "docs", "litellm"]) {
  const value = env[`PART_${part.toUpperCase()}`];
  if (value) parts[part] = value;
}

let head: string;
try {
  head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
} catch (error) {
  failClosed("Git HEAD unreadable", `could not read git rev-parse HEAD: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
}

const builtCommitEnv = env.BUILT_COMMIT?.trim() ?? "";
const builtAliasEnv = env.BUILT?.trim() ?? "";
if (builtCommitEnv && builtAliasEnv && builtCommitEnv !== builtAliasEnv) {
  failClosed("Build commit mismatch", `BUILT_COMMIT (${builtCommitEnv}) does not match BUILT (${builtAliasEnv})`);
}
const builtEnv = builtCommitEnv || builtAliasEnv;
const committed = env.COMMITTED === "true";
const checkout = env.CHECKOUT_COMMIT?.trim() ?? "";

let headParent: string | undefined;
if (committed && checkout) {
  try {
    headParent = execFileSync("git", ["rev-parse", "HEAD^"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (error) {
    failClosed("Git parent unreadable", `could not read git rev-parse HEAD^ for committed snapshot: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
  }
}

const verified = verifyBuiltCommit({
  head,
  built: builtEnv || undefined,
  committed,
  checkout: checkout || undefined,
  headParent,
});
if (!verified.ok) failClosed("Build commit mismatch", verified.reason);
const built = verified.commit;

// The dataset this run built: the same commit and data give another dataset where a price changes on a date.
let builtDataset: string | null = null;
let promotionNotes: GateInput["promotionNotes"];
try {
  const meta = JSON.parse(readFileSync("data/published/v3/meta.json", "utf8")) as { generated_at: string };
  builtDataset = datasetOf(meta);
  const notes = readJsonIfExists<PromotionNote[]>("data/published/v3/promotion-notes.json") ?? [];
  promotionNotes = { builtAt: Date.parse(meta.generated_at), changes: notes.flatMap(({ after }) => after.map(({ at }) => Date.parse(at))) };
} catch (error) {
  console.log(`The build's dataset version could not be read: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
}
const today = new Date().toISOString().slice(0, 10);
const input: GateInput = { event: env.EVENT ?? "", syncOutcome: env.SYNC_OUTCOME ?? "", parts, committed, built, liveCommit: null, liveImports: null, builtDataset, liveDataset: null, liveGeneratedAt: null, promotionNotes, today };

const wrangler = (...args: string[]): unknown => JSON.parse(execFileSync("npx", ["wrangler", ...args, "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 60_000 }));

// Only a run that could skip reads the live state.
if (shouldReadLiveState(input)) {
  try {
    const status = wrangler("deployments", "status") as { versions?: { version_id: string; percentage: number }[] };
    const versions = status.versions ?? [];
    // One version serves everything: its message names the commit it was built from.
    if (versions.length === 1) {
      const version = wrangler("versions", "view", versions[0]!.version_id) as { annotations?: Record<string, unknown> };
      input.liveCommit = commitOfMessage(version.annotations?.["workers/message"]);
    }
  } catch (error) {
    console.log(`The live Worker version could not be read: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
  }
  try {
    const response = await fetch(env.SITE_META_URL ?? "https://providers.dev/api/v3/meta", { signal: AbortSignal.timeout(20_000) });
    if (response.ok) {
      const body = await response.json();
      input.liveImports = liveImportsOf(body);
      input.liveDataset = datasetOf(body);
      input.liveGeneratedAt = generatedAtOf(body);
    }
  } catch (error) {
    console.log(`The live /api/v3/meta could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const decision = deployDecision(input);
const outcome = decision.deploy ? "deploy" : "skipped-up-to-date";
console.log(`${decision.deploy ? "Deploy" : "No deploy"}: ${decision.reason}.`);
if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `deploy=${decision.deploy}\nbuilt=${built}\noutcome=${outcome}\n`);
if (!decision.deploy && env.GITHUB_STEP_SUMMARY) {
  appendFileSync(env.GITHUB_STEP_SUMMARY, `### Deploy\n\n- **Outcome:** \`${outcome}\` — ${decision.reason}.\n- **Commit:** \`${built}\`\n\n`);
}
