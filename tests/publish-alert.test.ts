// The issue that says the scheduled Publish is failing (scripts/lib/publish-alert.ts), against a GitHub kept in memory:
// zero network requests. The job that calls it is checked in workflow.test.ts.
import { describe, expect, it } from "vitest";
import { ALERT_AUTHOR, ALERT_TITLE, reportFailure, reportSuccess, type GitHub, type PublishRun } from "../scripts/lib/publish-alert.ts";

interface Issue { number: number; title: string; body: string; state: string; user: { login: string }; pull_request?: object; comments: string[] }
type Step = { name: string; conclusion: string | null };

const STEPS: Step[] = [{ name: "Set up job", conclusion: "success" }, { name: "Build the dataset and the site", conclusion: "failure" }, { name: "Deploy to Cloudflare", conclusion: "skipped" }];

function gitHub(issues: Partial<Issue>[] = [], steps: Step[] | null = STEPS) {
  const all = issues.map((issue, at): Issue => ({ number: at + 1, title: ALERT_TITLE, body: "", state: "open", user: { login: ALERT_AUTHOR }, comments: [], ...issue }));
  const writes: string[] = [];
  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const fake = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const path = url.pathname.replace("/repos/owner/site", "");
    const sent = init.body ? JSON.parse(String(init.body)) as Record<string, string> : {};
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer secret");
    if (path === "/actions/runs/77/attempts/2/jobs") return steps ? answer({ jobs: [{ steps }, {}] }) : answer({}, 502);
    if (init.method === "GET" && path === "/issues") {
      const [size, page] = [Number(url.searchParams.get("per_page")), Number(url.searchParams.get("page"))];
      return answer(all.filter(({ state }) => state === url.searchParams.get("state")).slice((page - 1) * size, page * size));
    }
    writes.push(`${init.method} ${path}`);
    const issue = all.find(({ number }) => path === `/issues/${number}` || path === `/issues/${number}/comments`);
    if (init.method === "POST" && path === "/issues") {
      const made: Issue = { number: all.length + 1, title: sent.title!, body: sent.body!, state: "open", user: { login: ALERT_AUTHOR }, comments: [] };
      all.push(made);
      return answer(made, 201);
    }
    if (init.method === "POST" && issue) return answer({ id: issue.comments.push(sent.body!) }, 201);
    if (init.method === "PATCH" && issue) return answer(Object.assign(issue, sent));
    return answer({}, 404);
  };
  const github: GitHub = { fetch: fake, api: "https://api.example", token: "secret" };
  return { github, all, writes };
}

const run: PublishRun = { repository: "owner/site", run_id: "77", attempt: "2", url: "https://github.com/owner/site/actions/runs/77/attempts/2", commit: "b185ff77", date: "2026-12-29 04:20 UTC" };

describe("a scheduled run that failed", () => {
  it("opens one issue with the run, the failed step, the commit and the date", async () => {
    const { github, all, writes } = gitHub();
    expect(await reportFailure(github, run)).toBe("Opened issue #1.");
    expect(writes).toEqual(["POST /issues"]);
    expect(all[0]!.title).toBe("Publish: scheduled run failed");
    expect(all[0]!.body.split("\n").filter((line) => line.startsWith("- "))).toEqual([
      `- **Run:** ${run.url}`,
      "- **Failed step:** `Build the dataset and the site`",
      "- **Commit:** b185ff77",
      "- **Date:** 2026-12-29 04:20 UTC",
    ]);
  });

  it("writes nothing while that issue is open, and opens a new one after it was closed", async () => {
    const { github, all, writes } = gitHub();
    await reportFailure(github, run);
    expect(await reportFailure(github, { ...run, commit: "0cb0127d" })).toBe("Issue #1 is open already.");
    expect(writes).toEqual(["POST /issues"]);
    await reportSuccess(github, run);
    expect(await reportFailure(github, run)).toBe("Opened issue #2.");
    expect(all.map(({ state }) => state)).toEqual(["closed", "open"]);
  });

  it("names the step a time limit cut off, and still opens the issue where the steps cannot be read", async () => {
    const late = gitHub([], [{ name: "Deploy to Cloudflare", conclusion: "cancelled" }]);
    await reportFailure(late.github, run);
    expect(late.all[0]!.body).toContain("- **Failed step:** `Deploy to Cloudflare` (cancelled)\n");
    for (const steps of [null, []]) {
      const unread = gitHub([], steps);
      expect(await reportFailure(unread.github, run)).toBe("Opened issue #1.");
      expect(unread.all[0]!.body).toContain("- **Failed step:** not known, see the run\n");
    }
  });

  it("is not kept quiet by someone else's issue of the same title, or by a pull request", async () => {
    const { github } = gitHub([{ user: { login: "someone" } }, { pull_request: {} }, { title: "Publish: other" }]);
    expect(await reportFailure(github, run)).toBe("Opened issue #4.");
  });

  it("finds the open issue behind a full page of others", async () => {
    const { github } = gitHub([...Array.from({ length: 100 }, () => ({ title: "Another" })), {}]);
    expect(await reportFailure(github, run)).toBe("Issue #101 is open already.");
  });
});

describe("a run that succeeded", () => {
  it("closes the open issue with a link to itself", async () => {
    const { github, all, writes } = gitHub([{ title: "Another" }, {}]);
    expect(await reportSuccess(github, run)).toBe("Closed issue #2.");
    expect(writes).toEqual(["POST /issues/2/comments", "PATCH /issues/2"]);
    expect(all[1]).toMatchObject({ state: "closed", state_reason: "completed", comments: [`Publish succeeded again on 2026-12-29 04:20 UTC: ${run.url} (commit b185ff77).`] });
    expect(all[0]!.state).toBe("open");
  });

  it("writes nothing where no alert is open, and never closes someone else's issue", async () => {
    const { github, writes } = gitHub([{ user: { login: "someone" } }, { state: "closed" }]);
    expect(await reportSuccess(github, run)).toBe("No alert is open.");
    expect(writes).toEqual([]);
  });

  it("fails where GitHub refuses, and names the request without the token", async () => {
    const refusing: GitHub = { fetch: async () => new Response("{}", { status: 403 }), api: "https://api.example", token: "secret" };
    await expect(reportSuccess(refusing, run)).rejects.toThrow(/^GET \/repos\/owner\/site\/issues\?[^ ]* answered HTTP 403$/);
  });
});
