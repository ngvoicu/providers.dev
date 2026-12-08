// npm run data
// Resolve upstream + our additions + our overrides + our measurements into data/published/, and place the Worker's
// bundle of it (the index and the meta, src/core/bundle.ts) in worker/generated/, from where the Worker imports it.
import { join } from "node:path";
import { placeBundle } from "./lib/bundle-files.ts";
import { openapi } from "../src/core/v2/openapi.ts";
import { validateV2Openapi } from "./lib/openapi-v2.ts";
import { DATA, ROOT } from "./lib/files.ts";
import { publish, writeBuildOutputs } from "./lib/publish.ts";

await validateV2Openapi(openapi());
const report = publish({ dataDir: DATA, rootDir: ROOT, v2: true });
// For the Publish workflow: whether pi's data is in this dataset (its warning step reads it).
if (process.env.GITHUB_OUTPUT) writeBuildOutputs(report, process.env.GITHUB_OUTPUT);
const escapeWorkflowData = (text: string): string => text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escapeWorkflowProp = (text: string): string => escapeWorkflowData(text).replace(/:/g, "%3A").replace(/,/g, "%2C");

for (const issue of report.issues) {
  console.log(`${issue.level}: [${issue.code}] ${issue.message}`);
  if (issue.level === "warning" && process.env.GITHUB_ACTIONS === "true") {
    console.log(`::warning title=${escapeWorkflowProp(issue.code)}::${escapeWorkflowData(issue.message)}`);
  }
}
if (!report.ok || !report.meta) {
  for (const error of report.errors) console.error(`error: ${error}`);
  console.error("Nothing was published. data/published/ still holds the last good snapshot.");
  process.exit(1);
}
placeBundle(join(DATA, "published"), join(ROOT, "worker", "generated"));
const { counts, dataset_version } = report.meta;
console.log(
  `published ${dataset_version}: ${counts.providers} providers, ${counts.entries} entries ` +
    `(${counts.added_providers} providers and ${counts.added_entries} entries added, ${counts.corrected_entries} corrected, ${counts.evaluated_entries} evaluated)`,
);
const pi = report.meta.pi.counts;
console.log(`pi: ${pi.entries_with_block} entries with a pi block, ${pi.left_out_models} pi models left out, ${pi.unmatched_models} unmatched`);
