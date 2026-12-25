// The commit the live site was deployed from, as Cloudflare states it: the message of the one Worker version that
// serves everything (scripts/lib/deploy-gate.ts, `deployMessage`). Needs the job's Cloudflare credentials.
import { execFileSync } from "node:child_process";
import { commitOfMessage } from "./deploy-gate.ts";

const wrangler = (...args: string[]): unknown => JSON.parse(execFileSync("npx", ["wrangler", ...args, "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 60_000 }));

/** Null = not known: nothing readable, several versions live, or a version deployed without its commit in the message. */
export function readLiveCommit(): string | null {
  try {
    const status = wrangler("deployments", "status") as { versions?: { version_id: string; percentage: number }[] };
    const versions = status.versions ?? [];
    if (versions.length !== 1) return null;
    const version = wrangler("versions", "view", versions[0]!.version_id) as { annotations?: Record<string, unknown> };
    return commitOfMessage(version.annotations?.["workers/message"]);
  } catch (error) {
    console.log(`The live Worker version could not be read: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
    return null;
  }
}
