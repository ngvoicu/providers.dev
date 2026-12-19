// npm run sync [-- --force] [-- --only=pi | --only=docs | --only=litellm]
// Fetch models.dev, the measurements file, groundtruth's discovery file, its working-day benchmark file, provider
// docs live-page checks, LiteLLM's supplementary catalog, and pi's model catalog once each, check them, and replace
// the snapshots in data/. `--only=pi`, `--only=docs`, or `--only=litellm` runs that part alone. A failed optional
// part never fails a full run.
import { DATA } from "./lib/files.ts";
import { sync, SyncBusyError, writeStepOutputs, type PartReport } from "./lib/sync.ts";

const onlyArgument = process.argv.find((argument) => argument.startsWith("--only="));
const only = onlyArgument?.slice("--only=".length);
if (only !== undefined && only !== "pi" && only !== "docs" && only !== "litellm") {
  console.error(`Unknown part "${only}". Supported standalone parts: --only=pi, --only=docs, --only=litellm`);
  process.exit(1);
}

try {
  const litellmUrl = process.env.LITELLM_URL || undefined;
  const report = await sync({
    dataDir: DATA,
    fetch,
    force: process.argv.includes("--force"),
    only,
    ...(litellmUrl ? { litellmUrl, litellmCommitUrl: null } : {}),
    log: console.log,
  });
  const parts: [string, PartReport][] = [
    ["models.dev", report.upstream],
    ["measurements", report.measurements],
    ["discovery (listed.json)", report.listed],
    ["benchmark (workday.json)", report.workday],
    ...(report.docs ? ([["provider-docs (provider-docs.json)", report.docs]] as [string, PartReport][]) : []),
    ...(report.litellm ? ([["litellm (litellm.json)", report.litellm]] as [string, PartReport][]) : []),
    ["pi", report.pi],
  ];
  for (const [name, part] of parts) {
    if (part.status === "skipped") continue;
    console.log(`${name}: ${part.status}${part.error ? ` - ${part.error}` : ""}`);
    for (const line of part.summary ?? []) console.log(`  ${line}`);
  }
  if (process.env.GITHUB_OUTPUT) writeStepOutputs(report, process.env.GITHUB_OUTPUT);
  if (report.listed.status === "failed") {
    console.error("The discovery file could not be read. The last good copy is unchanged and is still what gets published.");
  }
  if (report.workday.status === "failed") {
    console.error("The benchmark file could not be read. The last good copy is unchanged and is still what gets published.");
  }
  if (report.docs?.status === "failed") {
    console.error("The provider-docs check could not be saved. The last good check snapshot is unchanged and is still what gets published.");
  }
  if (report.litellm?.status === "failed") {
    console.error("The LiteLLM import failed. The last good LiteLLM snapshot is unchanged and is still what gets published.");
  }
  if (report.pi.status === "failed") {
    console.error("The pi import failed. The last good pi snapshot is unchanged and is still what gets published.");
  }
  if (!report.ok) {
    console.error("The sync failed. The previous snapshot is unchanged and is still what gets published.");
    process.exit(1);
  }
  if (only === "pi" && report.pi.status === "failed") process.exit(1);
  if (only === "litellm" && report.litellm?.status === "failed") process.exit(1);
} catch (error) {
  console.error(error instanceof SyncBusyError ? error.message : error);
  process.exit(error instanceof SyncBusyError ? 2 : 1);
}
