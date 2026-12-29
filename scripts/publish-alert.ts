// node scripts/publish-alert.ts: the Publish workflow's `alert` job. PUBLISH_RESULT is the result of its `publish` job:
// `success` closes the open alert, anything else opens one (scripts/lib/publish-alert.ts). Every other variable but
// GITHUB_TOKEN and PUBLISH_COMMIT is one GitHub sets in every step.
import { reportFailure, reportSuccess } from "./lib/publish-alert.ts";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const repository = required("GITHUB_REPOSITORY");
const run_id = required("GITHUB_RUN_ID");
const attempt = required("GITHUB_RUN_ATTEMPT");
const run = {
  repository,
  run_id,
  attempt,
  url: `${required("GITHUB_SERVER_URL")}/${repository}/actions/runs/${run_id}/attempts/${attempt}`,
  // The commit the job built, which can be newer than the one the run was queued on; none if it failed before the checkout.
  commit: process.env.PUBLISH_COMMIT || required("GITHUB_SHA"),
  date: `${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`,
};
const report = required("PUBLISH_RESULT") === "success" ? reportSuccess : reportFailure;
console.log(await report({ fetch, api: required("GITHUB_API_URL"), token: required("GITHUB_TOKEN") }, run));
