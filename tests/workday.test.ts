// The working-day benchmark (src/core/workday.ts, API 1.23.0): the schema that mirrors groundtruth's, the sync of its
// workday.json, the build's three kinds of file, and the three paths of the API. tests/fixtures/workday.json is
// groundtruth's published file as its commit cde9805 built it, run 1 (2026-12-01, GPT-6.2 Astra on the OpenAI key) and
// scenario 1.0; tests/fixtures/workday-schema/ holds that commit's schemas of the file, a run and a scenario. Both are
// copied again from groundtruth when its format changes.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { publish } from "../scripts/lib/publish.ts";
import { sync, WORKDAY_REASONS } from "../scripts/lib/sync.ts";
import { handleApi } from "../src/core/api.ts";
import { one } from "../src/core/contract.ts";
import { ARM_REASON, FAILURE, quotaKeys, STEP_REASON, WORKDAY_URL, WorkdayBenchmarkSchema, WorkdayFile, workdayProblems, WorkdayRunSchema, WorkdayScenarioSchema, type WorkdayBenchmark, type WorkdayRun } from "../src/core/workday.ts";
import { depsFrom, fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";

const FIXTURES = join(ROOT, "tests", "fixtures");
const fixtureText = readFileSync(join(FIXTURES, "workday.json"), "utf8");
const fixture = (): WorkdayFile => JSON.parse(fixtureText) as WorkdayFile;

type Schema = Record<string, unknown>;
/** A schema reduced to its structure: what the two statements must share, descriptions aside. */
interface Shape { type: string; nullable: boolean; enum?: unknown[]; const?: unknown; pattern?: string; minimum?: number; minItems?: number; properties?: Record<string, Shape>; required?: string[]; closed?: boolean; items?: Shape }

/** One schema of either statement as a Shape; `resolve` follows a $ref. */
function shape(node: Schema, resolve: (ref: string, from: Schema) => [Schema, Schema], root: Schema): Shape {
  if (typeof node.$ref === "string") {
    const [target, base] = resolve(node.$ref, root);
    return shape(target, resolve, base);
  }
  if (Array.isArray(node.anyOf)) {
    const options = node.anyOf as Schema[];
    const others = options.filter((option) => option.type !== "null");
    expect(others.length).toBe(1);
    return { ...shape(others[0]!, resolve, root), nullable: options.length > others.length };
  }
  const types = (Array.isArray(node.type) ? node.type : node.type === undefined ? [] : [node.type]) as string[];
  const nonNull = types.filter((type) => type !== "null");
  const values = (node.enum as unknown[] | undefined) ?? (node.const !== undefined ? [node.const] : undefined);
  const type = nonNull[0] ?? (values ? typeof values[0] : "any");
  const out: Shape = { type, nullable: types.includes("null") };
  if (node.enum) out.enum = [...(node.enum as unknown[])].sort();
  if (node.const !== undefined) out.const = node.const;
  if (typeof node.pattern === "string") out.pattern = node.pattern;
  if (typeof node.minimum === "number" && node.minimum !== Number.MIN_SAFE_INTEGER) out.minimum = node.minimum;
  if (typeof node.minItems === "number") out.minItems = node.minItems;
  if (type === "array" && node.items) out.items = shape(node.items as Schema, resolve, root);
  if (type === "object") {
    // A closed object lists its keys; any other object (a settings file) is open, whatever its values.
    out.closed = node.additionalProperties === false;
    if (out.closed) {
      out.properties = Object.fromEntries(Object.entries((node.properties ?? {}) as Record<string, Schema>).map(([key, value]) => [key, shape(value, resolve, root)]));
      out.required = [...((node.required as string[] | undefined) ?? [])].sort();
    }
  }
  return out;
}

describe("the schema of workday.json", () => {
  it("is groundtruth's, key for key: every object closed, the same keys all required, the same types, nulls, values, patterns and bounds", () => {
    const files: Record<string, Schema> = Object.fromEntries(["workday.schema.json", "workday-run.schema.json", "workday-scenario.schema.json"].map((name) => [name, JSON.parse(readFileSync(join(FIXTURES, "workday-schema", name), "utf8")) as Schema]));
    const theirs = (ref: string, from: Schema): [Schema, Schema] => {
      const [file, pointer] = ref.split("#") as [string, string | undefined];
      const base = file ? files[file]! : from;
      const target = (pointer ?? "").split("/").filter(Boolean).reduce<Schema>((node, key) => node[key] as Schema, base);
      return [target, base];
    };
    const ours = z.toJSONSchema(WorkdayFile, { target: "draft-2020-12", unrepresentable: "any", io: "output" }) as Schema;
    const local = (ref: string, from: Schema): [Schema, Schema] => [(ref.slice(2).split("/").reduce<Schema>((node, key) => node[key] as Schema, from)), from];
    expect(shape(ours, local, ours)).toEqual(shape(files["workday.schema.json"]!, theirs, files["workday.schema.json"]!));
  });

  it("takes the fixture, which holds groundtruth's scenario 1.0 as written, and finds nothing wrong in it", () => {
    const checked = WorkdayFile.safeParse(fixture());
    expect(checked.success).toBe(true);
    expect(workdayProblems(checked.data!)).toEqual([]);
    expect(checked.data!.scenarios[0]!.steps).toHaveLength(56);
  });

  it("refuses a key it does not know, anywhere, and says what no schema can: a duplicate id, an index row or a run that names what the file lacks", () => {
    const extra = fixture();
    (extra.runs[0]!.arms[0] as Record<string, unknown>).account_email = "someone@example.com";
    expect(WorkdayFile.safeParse(extra).success).toBe(false);
    const twice = fixture();
    twice.runs.push(twice.runs[0]!);
    expect(workdayProblems(twice)).toEqual(["two runs have the same id"]);
    const orphan = fixture();
    orphan.index[0]!.run = "2026-12-03-elsewhere";
    orphan.runs[0]!.scenario.version = "9.9";
    expect(workdayProblems(orphan)).toEqual(["an index row names a run the file does not hold", "a run names a scenario the file does not hold"]);
  });

  it("accepts client_exited (without an HTTP status) across failure, arm, step and not_run fields", () => {
    expect([FAILURE.test("client_exited"), ARM_REASON.test("client_exited"), STEP_REASON.test("client_exited"), STEP_REASON.test("refused by the client: client_exited")]).toEqual([true, true, true, true]);
    const cases: [string, (file: WorkdayFile) => void][] = [
      ["arm reason", (file) => { file.runs[0]!.arms[4]!.reason = "client_exited"; }],
      ["arm evidence", (file) => { file.runs[0]!.arms[4]!.evidence = "client_exited"; }],
      ["step reason", (file) => { Object.assign(file.runs[0]!.arms[0]!.steps[0]!, { status: "failed", reason: "client_exited" }); }],
      ["step refusal", (file) => { Object.assign(file.runs[0]!.arms[0]!.steps[0]!, { status: "failed", reason: "refused by the client: client_exited" }); }],
      ["not_run reason", (file) => { file.runs[0]!.not_run[0]!.reason = "client_exited"; }],
      ["not_run evidence", (file) => { file.runs[0]!.not_run[0]!.evidence = "client_exited"; }],
    ];
    for (const [name, edit] of cases) {
      const file = fixture();
      edit(file);
      expect(WorkdayFile.safeParse(file).success, name).toBe(true);
    }
  });

  it("still rejects arbitrary uncategorized failure strings", () => {
    for (const bad of ["client exited", "client_exited (SIGKILL)", "pi exited with code 137", "broken pipe", "unknown_category"]) {
      expect([FAILURE.test(bad), ARM_REASON.test(bad), STEP_REASON.test(bad)], bad).toEqual([false, false, false]);
      const step = fixture();
      Object.assign(step.runs[0]!.arms[0]!.steps[0]!, { status: "failed", reason: bad });
      expect(WorkdayFile.safeParse(step).success, `step ${bad}`).toBe(false);
      const arm = fixture();
      arm.runs[0]!.arms[4]!.reason = bad;
      expect(WorkdayFile.safeParse(arm).success, `arm ${bad}`).toBe(false);
      const notRun = fixture();
      notRun.runs[0]!.not_run[0]!.evidence = bad;
      expect(WorkdayFile.safeParse(notRun).success, `not_run ${bad}`).toBe(false);
    }
  });
});

/** A fetch that answers workday.json with `answer()` and everything else as the other tests' fixture does. */
function withWorkday(answer: () => Response, seen: { etag?: string | undefined } = {}): typeof fetch {
  const others = fetchReturning(JSON.stringify(fixtureUpstream()));
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === WORKDAY_URL) {
      seen.etag = (init?.headers as Record<string, string> | undefined)?.["If-None-Match"];
      return answer();
    }
    return others(input, init);
  }) as typeof fetch;
}
const status = (dataDir: string): Record<string, unknown> => JSON.parse(readFileSync(join(dataDir, "sync-status.json"), "utf8")) as Record<string, unknown>;

describe("the sync of workday.json", () => {
  it("records a missing file as absent and writes nothing", async () => {
    const dataDir = tempDataDir();
    const report = await sync({ dataDir, fetch: withWorkday(() => new Response("not found", { status: 404 })), now: () => new Date("2026-12-02T06:00:00Z") });
    // ok speaks of models.dev and the measurements only (the fixture has no measurements file).
    expect(report.ok).toBe(report.upstream.status !== "failed" && report.measurements.status !== "failed");
    expect(report.workday).toEqual({ status: "unchanged", summary: ["no benchmark file yet"] });
    expect(existsSync(join(dataDir, "sources", "workday.json"))).toBe(false);
    expect(status(dataDir).workday).toEqual({ last_attempt_at: "2026-12-02T06:00:00.000Z", status: "absent" });
  });

  it("keeps a good file as it came, sends its ETag after, and refuses one that lost a run, keeping the last good copy; never changes ok", async () => {
    const dataDir = tempDataDir();
    const first = await sync({ dataDir, fetch: withWorkday(() => new Response(fixtureText, { headers: { etag: '"w1"' } })) });
    expect(first.workday).toEqual({ status: "updated", summary: ["1 scenarios, 1 runs"] });
    expect(readFileSync(join(dataDir, "sources", "workday.json"), "utf8")).toBe(fixtureText);
    const seen: { etag?: string | undefined } = {};
    expect((await sync({ dataDir, fetch: withWorkday(() => new Response(null, { status: 304 }), seen) })).workday.status).toBe("unchanged");
    expect(seen.etag).toBe('"w1"');
    const shrunk = { ...fixture(), index: [], runs: [] };
    const refused = await sync({ dataDir, fetch: withWorkday(() => new Response(JSON.stringify(shrunk))) });
    expect(refused.ok).toBe(first.ok);
    expect(refused.workday).toEqual({ status: "failed", error: WORKDAY_REASONS.lostRun });
    expect(readFileSync(join(dataDir, "sources", "workday.json"), "utf8")).toBe(fixtureText);
    expect(status(dataDir).workday).toMatchObject({ status: "failed", error: WORKDAY_REASONS.lostRun });
  });

  it("refuses with a fixed reason a file that is not JSON, does not fit the schema, or answers an error", async () => {
    for (const [answer, reason] of [
      [() => new Response("{"), WORKDAY_REASONS.json],
      [() => new Response(JSON.stringify({ ...fixture(), schema: "workday-2" })), WORKDAY_REASONS.schema],
      [() => new Response("x", { status: 500 }), WORKDAY_REASONS.http(500)],
    ] as const) {
      const dataDir = tempDataDir();
      expect((await sync({ dataDir, fetch: withWorkday(answer) })).workday).toEqual({ status: "failed", error: reason });
      expect(existsSync(join(dataDir, "sources", "workday.json"))).toBe(false);
    }
  });
});

/** A publication of the fixture catalog, with `file` as data/sources/workday.json (none where undefined). */
async function published(file?: unknown, record?: object): Promise<{ dir: string; issues: { code: string; message: string }[] }> {
  const dataDir = tempDataDir();
  await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
  writeAuthored(dataDir);
  if (file !== undefined) {
    mkdirSync(join(dataDir, "sources"), { recursive: true });
    writeFileSync(join(dataDir, "sources", "workday.json"), typeof file === "string" ? file : JSON.stringify(file));
    writeFileSync(join(dataDir, "sources", "workday.meta.json"), JSON.stringify({ source: WORKDAY_URL, fetched_at: "2026-12-02T06:05:00.000Z", checked_at: "2026-12-02T06:05:00.000Z", sha256: "0" }));
  }
  if (record) writeFileSync(join(dataDir, "sync-status.json"), JSON.stringify({ ...status(dataDir), workday: record }));
  const report = publish({ dataDir, rootDir: ROOT });
  expect(report.errors).toEqual([]);
  return { dir: join(dataDir, "published"), issues: report.issues };
}

describe("/api/v1/benchmarks/working-day", () => {
  let full: string;
  let empty: string;
  beforeAll(async () => {
    full = (await published(fixture())).dir;
    empty = (await published()).dir;
  }, 120_000);
  const ask = (dir: string, path: string, init?: RequestInit): Promise<Response> => handleApi(new Request(`https://providers.dev${path}`, init), depsFrom(dir));

  it("serves an empty benchmark while no file is published: every list empty, no error", async () => {
    const answer = await ask(empty, "/api/v1/benchmarks/working-day");
    expect(answer.status).toBe(200);
    const body = (await answer.json()) as { data: WorkdayBenchmark };
    expect(one(WorkdayBenchmarkSchema).safeParse(body).success).toBe(true);
    expect(body.data).toMatchObject({ benchmark: { id: "working-day", title: null, design: null }, source: { url: WORKDAY_URL, generated_at: null, built_from: null, fetched_at: null }, scenarios: [], noise: [], index: [], standing: [] });
    expect((await ask(empty, "/api/v1/benchmarks/working-day/scenarios/1.0")).status).toBe(404);
  });

  it("serves the file's benchmark, the scenarios in short and its rows as they are, with where it came from", async () => {
    const body = (await (await ask(full, "/api/v1/benchmarks/working-day")).json()) as { data: WorkdayBenchmark };
    expect(one(WorkdayBenchmarkSchema).safeParse(body).success).toBe(true);
    const file = fixture();
    expect(body.data.benchmark).toEqual(file.benchmark);
    expect(body.data.source).toEqual({ url: WORKDAY_URL, generated_at: file.generated_at, built_from: file.built_from, fetched_at: "2026-12-02T06:05:00.000Z" });
    expect(body.data.index).toEqual(file.index);
    expect(body.data.noise).toEqual(file.noise);
    expect(body.data.standing).toEqual(file.standing);
    expect(body.data.scenarios).toEqual([{ id: "working-day", version: "1.0", title: file.scenarios[0]!.title, first_run: "2026-12-01", arms: file.scenarios[0]!.arms.map(({ id, label, baseline, variant_of }) => ({ id, label, baseline, variant_of })) }]);
  });

  it("gives run 1's totals as groundtruth published them, to the cent, and C as not run", async () => {
    const body = (await (await ask(full, "/api/v1/benchmarks/working-day")).json()) as { data: WorkdayBenchmark };
    const row = body.data.index[0]!;
    expect([row.run, row.latest, row.through_provimux_holds]).toEqual(["2026-12-01-openai-api-gpt-6.2-astra", true, false]);
    expect(row.arms.map((arm) => [arm.id, arm.usd === null ? null : Math.round(arm.usd * 100) / 100, arm.status])).toEqual([["A", 12.74, "ran"], ["N", 8.59, "ran"], ["K", 7.39, "ran"], ["KP", 8.91, "ran"], ["C", null, "not_run"]]);
  });

  it("serves a run whole and a scenario whole by their ids; anything else is 404 with its own code", async () => {
    const file = fixture();
    const run = (await (await ask(full, `/api/v1/benchmarks/working-day/runs/${file.runs[0]!.id}`)).json()) as { data: WorkdayRun };
    expect(one(WorkdayRunSchema).safeParse(run).success).toBe(true);
    expect(run.data).toEqual(file.runs[0]);
    const scenario = (await (await ask(full, "/api/v1/benchmarks/working-day/scenarios/1.0")).json()) as { data: unknown };
    expect(one(WorkdayScenarioSchema).safeParse(scenario).success).toBe(true);
    expect(scenario.data).toEqual(file.scenarios[0]);
    for (const [path, code] of [
      ["/api/v1/benchmarks/working-day/runs/2026-12-09-nothing-here", "run_not_found"],
      ["/api/v1/benchmarks/working-day/runs/..%2Fworking-day", "run_not_found"],
      ["/api/v1/benchmarks/working-day/scenarios/2.0", "scenario_not_found"],
      ["/api/v1/benchmarks/working-day/scenarios/latest", "scenario_not_found"],
    ] as const) {
      const answer = await ask(full, path);
      expect([path, answer.status, ((await answer.json()) as { error: { code: string } }).error.code]).toEqual([path, 404, code]);
    }
    expect((await ask(full, "/api/v1/benchmarks/working-day?x=1")).status).toBe(400);
  });

  it("answers 304 to its own ETag and HEAD with no body", async () => {
    const path = `/api/v1/benchmarks/working-day/runs/${fixture().runs[0]!.id}`;
    const etag = (await ask(full, path)).headers.get("etag")!;
    expect((await ask(full, path, { headers: { "If-None-Match": etag } })).status).toBe(304);
    expect(await (await ask(full, path, { method: "HEAD" })).text()).toBe("");
  });

  it("has no field for a plan's quota: a file whose run carries a meter reading, even null, is refused whole", async () => {
    for (const meter of [null, { unit: "percent of the week", before: 10, after: 14 }]) {
      const file = { ...fixture(), runs: [{ ...fixture().runs[0]!, meter }] };
      expect(WorkdayFile.safeParse(file).success).toBe(false);
      const dataDir = tempDataDir();
      expect((await sync({ dataDir, fetch: withWorkday(() => new Response(JSON.stringify(file))) })).workday).toEqual({ status: "failed", error: WORKDAY_REASONS.schema });
    }
    const run = (await (await ask(full, `/api/v1/benchmarks/working-day/runs/${fixture().runs[0]!.id}`)).json()) as { data: Record<string, unknown> };
    expect(Object.keys(run.data)).not.toContain("meter");
    expect(Object.keys(WorkdayRunSchema.shape)).not.toContain("meter");
  });

  it("has no plan quota by any name, settings included: a weekly rate_limit_info with a numeric utilization in an arm's settings is refused whole", async () => {
    const review = { rate_limit_info: { rateLimitType: "seven_day", utilization: 0.42, resetsAt: 1797000000 } };
    const file = fixture();
    file.runs[0]!.arms[0]!.settings = { ...file.runs[0]!.arms[0]!.settings, "pi-cache-keeper": review };
    const checked = WorkdayFile.safeParse(file);
    expect(checked.success).toBe(false);
    expect(checked.error!.issues.map((issue) => issue.path.join("."))).toContain("runs.0.arms.0.settings.pi-cache-keeper.rate_limit_info");
    const dataDir = tempDataDir();
    expect((await sync({ dataDir, fetch: withWorkday(() => new Response(JSON.stringify(file))) })).workday).toEqual({ status: "failed", error: WORKDAY_REASONS.schema });
    for (const key of ["rate_limit", "rateLimitType", "x-ratelimit-remaining-tokens", "anthropic-ratelimit-unified-status", "utilization", "quotaLeft", "weekly_usage", "seven_day", "five_hour", "usage_5h", "7d", "used_percent"]) {
      const scenario = fixture();
      scenario.scenarios[0]!.arms[0]!.settings = { nested: [{ [key]: 1 }] };
      expect(WorkdayFile.safeParse(scenario).success, key).toBe(false);
    }
    expect(quotaKeys(fixture())).toEqual([]);
    expect(workdayProblems(fixture())).toEqual([]);
  });

  it("carries no provider's words, only a failure's category: the review's refusal in an arm's reason or evidence, a step's reason or not_run is refused whole", async () => {
    const words = "5-hour limit: 73% used";
    const cases: [string, (file: WorkdayFile) => void][] = [
      ["arm reason", (file) => { file.runs[0]!.arms[4]!.reason = words; }],
      ["arm evidence", (file) => { file.runs[0]!.arms[4]!.evidence = words; }],
      ["step reason", (file) => { Object.assign(file.runs[0]!.arms[0]!.steps[0]!, { status: "failed", reason: words }); }],
      ["a refusal's words", (file) => { file.runs[0]!.arms[0]!.steps[0]!.reason = `refused by the client: ${words}`; }],
      ["not_run reason", (file) => { file.runs[0]!.not_run[0]!.reason = words; }],
      ["not_run evidence", (file) => { file.runs[0]!.not_run[0]!.evidence = words; }],
    ];
    for (const [name, change] of cases) {
      const file = fixture();
      change(file);
      expect(WorkdayFile.safeParse(file).success, name).toBe(false);
    }
    const file = fixture();
    file.runs[0]!.arms[4]!.reason = words;
    const dataDir = tempDataDir();
    expect((await sync({ dataDir, fetch: withWorkday(() => new Response(JSON.stringify(file))) })).workday).toEqual({ status: "failed", error: WORKDAY_REASONS.schema });
    // run 1's Codex refusal, as groundtruth now publishes it: a category and OpenAI's error code
    const c = fixture().runs[0]!.arms.find((arm) => arm.id === "C")!;
    expect([c.reason, c.evidence]).toEqual(["auth", "auth: codex_byok_restricted_by_api_credit_promo"]);
    expect(fixtureText).not.toContain("This organization cannot be used");
    for (const ok of ["rate_limited (HTTP 429)", "plan_limit", "provider_error (HTTP 529)"]) {
      const good = fixture();
      Object.assign(good.runs[0]!.arms[0]!.steps[0]!, { status: "failed", reason: ok });
      expect(WorkdayFile.safeParse(good).success, ok).toBe(true);
    }
  });

  it("publishes a stored file that does not read as an empty benchmark with a warning, and a failed fetch with its fixed reason", async () => {
    const broken = await published("{");
    expect(broken.issues.find((issue) => issue.code === "workday-sync-failed")?.message).toBe("The stored benchmark file does not read (not JSON). The working-day benchmark is published without runs.");
    const body = (await (await ask(broken.dir, "/api/v1/benchmarks/working-day")).json()) as { data: WorkdayBenchmark };
    expect(body.data.index).toEqual([]);
    const failed = await published(fixture(), { last_attempt_at: "2026-12-02T06:00:00.000Z", status: "failed", error: "something the file said" });
    expect(failed.issues.find((issue) => issue.code === "workday-sync-failed")?.message).toBe("The last attempt to fetch the benchmark file failed (workday.json: refused). The last good copy is used.");
    const kept = (await (await ask(failed.dir, "/api/v1/benchmarks/working-day")).json()) as { data: WorkdayBenchmark };
    expect(kept.data.index).toHaveLength(1);
  });
});
