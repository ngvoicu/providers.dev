// The one GitHub issue that says the scheduled Publish is failing: opened on the first failed run, left as it is while
// runs keep failing, closed by the next scheduled or manual run that succeeds. The caller hands over `fetch`, so the
// tests run without a network.

export const ALERT_TITLE = "Publish: scheduled run failed";
/** Who the workflow's token writes as. The repository is public: an issue of the same title by anyone else is not the alert. */
export const ALERT_AUTHOR = "github-actions[bot]";

/** The run that ends in the alert job, and where it is. */
export interface PublishRun {
  /** `owner/name`. */
  repository: string;
  run_id: string;
  attempt: string;
  url: string;
  commit: string;
  date: string;
}

export interface GitHub {
  fetch: typeof fetch;
  api: string;
  token: string;
}

interface Issue {
  number: number;
  title: string;
  user: { login: string } | null;
  pull_request?: unknown;
}
interface Job {
  steps?: { name: string; conclusion: string | null }[];
}

const PER_PAGE = 100;

async function call<T>({ fetch, api, token }: GitHub, method: "GET" | "POST" | "PATCH", path: string, body?: object): Promise<T> {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28" },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`${method} ${path} answered HTTP ${response.status}`);
  return response.json() as Promise<T>;
}

/** The alert that is open now, or undefined. */
async function openAlert(github: GitHub, repository: string): Promise<Issue | undefined> {
  for (let page = 1; ; page++) {
    const issues = await call<Issue[]>(github, "GET", `/repos/${repository}/issues?state=open&per_page=${PER_PAGE}&page=${page}`);
    const alert = issues.find((issue) => issue.title === ALERT_TITLE && issue.user?.login === ALERT_AUTHOR && !issue.pull_request);
    if (alert || issues.length < PER_PAGE) return alert;
  }
}

/** The steps that stopped the run. A run past its time limit is cancelled in the middle of a step. */
async function failedSteps(github: GitHub, { repository, run_id, attempt }: PublishRun): Promise<string> {
  try {
    const { jobs } = await call<{ jobs: Job[] }>(github, "GET", `/repos/${repository}/actions/runs/${run_id}/attempts/${attempt}/jobs?per_page=${PER_PAGE}`);
    const steps = jobs.flatMap((job) => job.steps ?? []).filter(({ conclusion }) => conclusion === "failure" || conclusion === "cancelled");
    if (steps.length > 0) return steps.map(({ name, conclusion }) => `\`${name}\`${conclusion === "cancelled" ? " (cancelled)" : ""}`).join(", ");
  } catch (error) {
    // The alert matters more than this line of it.
    console.log(`The failed step could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  return "not known, see the run";
}

/** Opens the alert, unless one is open. Returns what it did. */
export async function reportFailure(github: GitHub, run: PublishRun): Promise<string> {
  const open = await openAlert(github, run.repository);
  if (open) return `Issue #${open.number} is open already.`;
  const body = [
    "A scheduled run of Publish failed. Until a run succeeds, the site may show older data.",
    "",
    `- **Run:** ${run.url}`,
    `- **Failed step:** ${await failedSteps(github, run)}`,
    `- **Commit:** ${run.commit}`,
    `- **Date:** ${run.date}`,
    "",
    "Later failed runs add nothing here. The next scheduled or manual run that succeeds closes this issue.",
  ].join("\n");
  const { number } = await call<Issue>(github, "POST", `/repos/${run.repository}/issues`, { title: ALERT_TITLE, body });
  return `Opened issue #${number}.`;
}

/** Closes the alert, if one is open, with a link to the run that succeeded. Returns what it did. */
export async function reportSuccess(github: GitHub, run: PublishRun): Promise<string> {
  const open = await openAlert(github, run.repository);
  if (!open) return "No alert is open.";
  const issue = `/repos/${run.repository}/issues/${open.number}`;
  await call(github, "POST", `${issue}/comments`, { body: `Publish succeeded again on ${run.date}: ${run.url} (commit ${run.commit}).` });
  await call(github, "PATCH", issue, { state: "closed", state_reason: "completed" });
  return `Closed issue #${open.number}.`;
}
