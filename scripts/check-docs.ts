// npm run check:docs [-- --write] [-- --force] [-- --json] [-- --set=<id>] [-- --strict]
// Check every authored provider-docs YAML set against its live URLs (preferring `<url>.md`).
// Prints the full per-URL comparison, exits 1 where a live page unambiguously contradicts an authored value (`differs`),
// and exits 0 when confirmed or transiently unreadable (use `--strict` to also fail on `unreadable` / `fetch_failed`).
// Pass `--write` to update `data/sources/provider-docs.json` and `data/sources/provider-docs.meta.json`.
import { DATA } from "./lib/files.ts";
import { runProviderDocsCheck } from "./lib/provider-docs-check.ts";

const args = process.argv.slice(2);
const write = args.includes("--write");
const force = args.includes("--force");
const json = args.includes("--json");
const strict = args.includes("--strict");
const setArg = args.find((arg) => arg.startsWith("--set="));
const onlySet = setArg?.slice("--set=".length);

const result = await runProviderDocsCheck({
  dataDir: DATA,
  fetch,
  write,
  force,
  ...(onlySet ? { onlySet } : {}),
  ...(process.env.GITHUB_ACTIONS === "true" && !json ? { log: console.log } : {}),
  env: process.env,
});

if (result.loadErrors.length > 0) {
  for (const err of result.loadErrors) console.error(`error: [provider-docs] ${err}`);
  process.exit(1);
}

if (result.checkedSets === 0) {
  console.log(onlySet ? `No supported provider-docs set matched "${onlySet}".` : "No supported provider-docs sets found.");
  process.exit(onlySet ? 1 : 0);
}

if (json) {
  console.log(JSON.stringify({ checked_at: result.meta.checked_at, changed: result.changed, fresh: result.fresh, merged: result.merged, warnings: result.warnings }, null, 2));
} else {
  for (const line of result.summary) console.log(line);
  console.log("");
  for (const setId of Object.keys(result.fresh.sets).sort()) {
    const setCheck = result.fresh.sets[setId]!;
    const mergedSet = result.merged.sets[setId]!;
    console.log(`[${setId}]`);
    for (const pageId of Object.keys(setCheck.pages).sort()) {
      const p = setCheck.pages[pageId]!;
      const m = mergedSet.pages[pageId]!;
      const http = p.http_status === null ? "err" : String(p.http_status);
      const ct = p.content_type ? p.content_type.split(";")[0]!.trim() : "-";
      const sha = p.content_sha256 ? p.content_sha256.slice(0, 12) : "-";
      console.log(
        `  ${pageId.padEnd(20)} HTTP ${http.padEnd(4)} ${ct.padEnd(18)} ${String(`${p.matched_facts}/${p.total_facts}`).padEnd(7)} status=${p.status.padEnd(10)} outcome=${p.outcome.padEnd(12)} confirmed=${m.confirmed ?? "null"} sha=${sha}`,
      );
      if (p.redirected && p.final_url) console.log(`    redirected -> ${p.final_url}`);
      for (const diff of p.differences) console.log(`    DIFF: ${diff.message}`);
      for (const item of p.unreadable) console.log(`    UNREADABLE${item.control ? ` [${item.control}]` : ""}: ${item.reason}`);
      for (const warn of p.warnings) console.log(`    WARN: ${warn}`);
    }
  }
  if (write) {
    console.log("");
    console.log(result.changed ? "Updated data/sources/provider-docs.json and data/sources/provider-docs.meta.json." : "data/sources/provider-docs.json unchanged (updated data/sources/provider-docs.meta.json).");
  }
}

if (result.hasDiffers) process.exit(1);
if (strict && result.hasUnreadable) process.exit(1);
