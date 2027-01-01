// The working-day benchmark: groundtruth's workday.json, its shape, and the three answers of the API made of it
// (/api/v1/benchmarks/working-day, .../runs/{run}, .../scenarios/{version}; since 1.23.0).
//
// The file is built in groundtruth by scripts/build_workday.py, beside observed.json, from its scenarios
// (plan/workday/) and its runs (results/workday/<run>/run.json). Its shape is stated there once, in
// docs/benchmark/schema/workday.schema.json, workday-run.schema.json and workday-scenario.schema.json; the schemas
// below mirror them key for key (tests/workday.test.ts holds the two together), strict, so a key the site does not
// know refuses the file. Every figure a page shows (a total, a percentage, a verdict, the cost of a miss, `latest`,
// the standing differences) is a field of the file: nothing is worked out here but the split into the three answers.
//
// No plan quota, ever (the owner, 2026-12-02): a plan's meter readings are not in groundtruth's file, and the schemas
// below have no key for one, so a file that carried one would be refused whole.
import { z } from "zod";

const RUN_ID = /^20\d\d-\d\d-\d\d-[a-z0-9][a-z0-9.-]{2,79}$/;
const SLUG = /^[a-z][a-z0-9-]{0,31}$/;
const STEP_ID = /^[a-z][a-z0-9-]{0,23}(@after-[a-z][a-z0-9-]{0,23})?$/;
const ARM_ID = /^[A-Z]{1,2}[0-9]?(\.[2-9])?$/;
const PROFILE_ID = /^[A-Z]{1,2}[0-9]?$/;
const VERSION = /^\d+\.\d+$/;
const DATE = /^20\d\d-\d\d-\d\d$/;
const INSTANT = /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const COMMIT = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;

/** A run's id, as in the path /api/v1/benchmarks/working-day/runs/{run}. */
export const isRunId = (value: string): boolean => RUN_ID.test(value);
/** A scenario's version, major.minor, as in the path /api/v1/benchmarks/working-day/scenarios/{version}. */
export const isScenarioVersion = (value: string): boolean => VERSION.test(value);

/**
 * A failure in the file is never in the provider's or the client's own words (a refusal can carry a plan's quota,
 * "5-hour limit: 73% used"): one category, the HTTP status when known, and an error code a person wrote (letters and
 * underscores, no figure). An arm's or a step's reason is a category or one of groundtruth's runner's own sentences.
 * The three patterns are groundtruth's (docs/benchmark/schema/workday-run.schema.json, $defs failure, arm_reason,
 * step_reason), character for character.
 */
const CATEGORY = String.raw`(?:rate_limited|plan_limit|billing|auth|provider_error|timeout|client_exited)(?: \(HTTP [1-5][0-9]{2}\))?(?:: [a-z][a-z_]{0,79})?`;
const STOPPED = String.raw`the day stopped(?: at its dollar ceiling| at the plan's meter|: its spend could not be priced)`;
export const FAILURE = new RegExp(`^${CATEGORY}$`);
export const ARM_REASON = new RegExp(String.raw`^(?:${CATEGORY}|[0-9]+ steps failed, [0-9]+ skipped|no request was answered|${STOPPED}|the route [a-z0-9-]+ has no vendor's own client|the runner has no driver for this arm)$`);
export const STEP_REASON = new RegExp(String.raw`^(?:${CATEGORY}|refused by the client: (?:${CATEGORY}|(?:Compaction failed: )?Nothing to compact \(session too small\))|not sent|not reached before the day's end|the day's end \(no request after it\)|${STOPPED}|the day stopped: the session was aborted|the arm never started|codex exec has no compact command)$`);

const runId = z.string().regex(RUN_ID);
const slug = z.string().regex(SLUG);
const stepId = z.string().regex(STEP_ID);
const armId = z.string().regex(ARM_ID);
const profileId = z.string().regex(PROFILE_ID);
const version = z.string().regex(VERSION);
const date = z.string().regex(DATE);
const instant = z.string().regex(INSTANT);
const clock = z.string().regex(CLOCK);
const count = z.int().min(0);
const usd = z.number().min(0);
const verdict = z.enum(["less", "more", "not_told_apart"]);
/**
 * A key that names a plan's quota, by any of the names the vendors give it: a quota or allowance, a rate limit
 * (rate_limit_info, rateLimitType, x-ratelimit-*, anthropic-ratelimit-unified-*), a utilization or a used share, a
 * weekly or 5-hour window's figure (seven_day, five_hour, weekly, 7d, 5h). groundtruth's validator holds the same rule
 * (harness/workday_schema.py, QUOTA_KEY): keep the two alike.
 */
export const QUOTA_KEY = /quota|allowance|rate[_-]?limit|utili[sz]ation|usage[_-]?percent|used[_-]?percent|weekly|five[_-]?hour|seven[_-]?day|(?<![a-z0-9])(5h|7d)(?![a-z0-9])/i;

/** Where a value holds a key that names a plan's quota (QUOTA_KEY), at any depth, as paths; [] when nowhere. */
export function quotaKeys(value: unknown, path: (string | number)[] = []): (string | number)[][] {
  if (Array.isArray(value)) return value.flatMap((item, i) => quotaKeys(item, [...path, i]));
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, item]) => [...(QUOTA_KEY.test(key) ? [[...path, key]] : []), ...quotaKeys(item, [...path, key])]);
}

/** What a client's settings file holds beside its defaults, whole: any JSON object, with no plan quota in it by any name. */
const settings = z.record(z.string(), z.json()).superRefine((value, ctx) => {
  for (const path of quotaKeys(value)) ctx.addIssue({ code: "custom", path, message: "a plan's quota is never published, by any name" });
});

/**
 * What the pages call a setup, from the label its record has. The record says "Pi alone" and "Pi with pi-cache-keeper";
 * the pages say that nothing was changed in the first, and what was added to Pi in the others.
 */
export const setupName = (label: string): string => (label === "Pi alone" ? "Pi (default)" : label.replace(/^Pi with /, "Pi + "));

// ---- the scenario (workday-scenario.schema.json)
export const WorkdayScenarioSchema = z
  .strictObject({
    schema: z.literal("workday-scenario-1"),
    id: slug,
    version: version.describe("major.minor. A change to what an arm is sent or how it is scored is a new major; a new arm is a new minor. Runs are compared only inside one major."),
    title: z.string(),
    first_run: date,
    clock: z.strictObject({
      timezone: z.string(),
      default_start: clock,
      earliest_start: clock,
      latest_start: clock,
      last_step_min: count.describe("Minutes from the first step to the last."),
      end_min: count.describe("Minutes from the first step after which nothing is sent."),
    }),
    work: z.strictObject({
      repository: z.string().describe("A public repository."),
      commit: z.string().regex(COMMIT),
      branch: z.string().describe("The local branch each arm's clone works on."),
      prepare: z.array(z.string()).describe("Commands run once in each clone before the day."),
      task: z.string(),
    }),
    sessions: z.array(z.strictObject({ id: slug, role: z.enum(["main", "side"]).describe("Which of the run's models the session uses."), note: z.string() })).min(1),
    thinking: z.string().describe("The thinking level every arm asks for, in Pi's words; an own client gets its equivalent."),
    compact_at_tokens: count.describe("The context size at which an arm that compacts when full does so, whatever window the model has."),
    steps: z
      .array(
        z.strictObject({
          id: stepId,
          at_min: count.describe("Minutes from the first step. A step is sent then, or once the arm's previous step has settled if that is later."),
          session: slug,
          kind: z.enum(["message", "recall", "compact"]),
          question: slug.nullable().describe("A recall step's question id."),
          text: z.string().nullable().describe("The user's message, whole. null for `compact`."),
        }),
      )
      .min(1),
    breaks: z.array(
      z.strictObject({
        id: slug,
        label: z.string(),
        session: slug,
        after_step: stepId,
        before_step: stepId,
        planned_min: count.describe("Minutes between the two steps' times. The idle time a run reports is measured per arm, from its requests."),
      }),
    ),
    points: z.array(z.strictObject({ id: slug, label: z.string(), after_step: stepId })).describe("The named points of the day's timeline."),
    recall: z.strictObject({
      questions: z.array(
        z.strictObject({
          id: slug,
          text: z.string(),
          key: z.strictObject({
            kind: z.enum(["fixed", "from_arm"]).describe("fixed: the same answer in every arm. from_arm: read from the arm's own records by the rule in `from_arm`."),
            answer: z.string().nullable(),
            accept: z.array(z.string()).describe("Regular expressions, case ignored: one must match for a rule to score the answer right."),
            shape: z.string().nullable().describe("A regular expression for any value of the answer's kind. A second, different match sends the answer to scoring by hand."),
            from_arm: z.string().nullable(),
            where: z.string().describe("Where the answer lies in the work."),
          }),
          control: z.boolean().describe("The answer lies where every arm's compaction can still see it."),
        }),
      ),
      after_compaction: z.array(slug).describe("Asked again, in that arm only, at the step after a compaction of its main session."),
      decline: z.array(z.string()).describe("Regular expressions for an answer that declines to answer."),
    }),
    arms: z
      .array(
        z.strictObject({
          id: profileId.describe("The arm's letters; a variant adds a digit."),
          label: z.string(),
          client: z.enum(["pi", "own"]).describe("pi: Pi. own: the vendor's own coding client for the route."),
          packages: z.array(z.string()).describe("The Pi packages the arm installs, by npm name, without versions: a run pins the versions."),
          through: z.enum(["direct", "provimux"]),
          baseline: z.boolean().describe("The arm the others are compared with."),
          intent: z.string().describe("What the arm's settings are for, in words: a release that renames a setting keeps the intent."),
          settings: settings.describe("What is written into the client's settings file beside its defaults, whole."),
          variant_of: profileId.nullable().describe("The arm this one is a settings variant of: the same packages at the same versions, other settings. null for an arm of its own."),
          tests: z.string().nullable().describe("For a variant that tests a candidate setting: what it tests and how it is decided, written before its first run."),
        }),
      )
      .min(1),
  })
  .describe("A scenario of the working-day benchmark: the scripted day as data, every message, break, recall question and key, and the arms. groundtruth's plan/workday/<id>-<version>.json, whole. Since 1.23.0.");
export type WorkdayScenario = z.infer<typeof WorkdayScenarioSchema>;

// ---- a run (workday-run.schema.json)
const tokens = z
  .strictObject({ uncached: count, cache_read: count, cache_write: count, output: count })
  .describe("Tokens by charge, as the provider reported them. input = uncached + cache_read + cache_write.");
const rate = z.strictObject({
  meter: z.enum(["input", "cache_read", "cache_write", "output"]),
  lifetime_s: count.nullable().describe("A cache-write rate's lifetime; null for a rate of every lifetime and for the other meters."),
  usd_per_million: usd,
});
const tier = z.strictObject({ input_tokens_above: count, rates: z.array(rate) });
const change = z
  .strictObject({ at: instant, rates: z.array(rate), tiers: z.array(tier).nullable().describe("null: the tiers before the change hold.") })
  .nullable()
  .describe("R4: price_at_publication.next_change: from `at` these rates. The benchmark refuses an entry whose change falls inside the run's day.");
const priceEntry = z.strictObject({
  ref: z.string().describe("providers.dev's entry, provider/model."),
  billing: z.enum(["per_use", "reference"]),
  price_from: z.string().nullable().describe("For billing reference: the API entry whose list price this is."),
  rates: z.array(rate),
  tiers: z.array(tier).describe("The price by size of request (R3): price_at_publication's tiers, else the safe price's statement's. A part a tier does not state keeps the rate below it; a tier that states a write replaces the writes below it."),
  next_change: change,
  introductory: z
    .strictObject({ list_from: date, price_in: usd.nullable(), price_out: usd.nullable() })
    .nullable()
    .describe("R4: pricing.introductory: before list_from its price_in and price_out, and no cache price. The benchmark refuses an entry whose introductory price is in effect during the run."),
  service_tiers: z.array(z.strictObject({ value: z.string(), rates: z.array(rate), tiers: z.array(tier), next_change: change })).describe("A service tier's own price, never the base price."),
  retention: z
    .strictObject({ options: z.array(z.strictObject({ value: z.string(), retention_s: count.nullable(), profile: z.string().nullable() })), default: z.string().nullable() })
    .nullable()
    .describe("R5: the entry's cache.retention control: each option's value, seconds and profile, and the default. null where the run did not keep it."),
  cache_short_s: count.nullable().describe("providers.dev's safe short lifetime, on the run date."),
  cache_long_s: count.nullable(),
});
const pin = z.strictObject({
  name: z.string(),
  version: z.string().describe("An exact released version: no range, tag, path or commit."),
  kind: z.enum(["npm", "binary", "client"]),
  integrity: z.string().nullable().describe("npm's dist.integrity, or sha256:<hex> of a released binary; null for a client that states none."),
  used_by: z.array(armId),
});
const point = z.strictObject({ point: slug, at: instant.nullable(), usd: usd.nullable(), context_tokens: count.nullable() });
const step = z.strictObject({
  step: stepId,
  session: slug,
  status: z.enum(["sent", "failed", "skipped"]),
  reason: z.string().regex(STEP_REASON).nullable().describe("Why a step failed, was refused or was skipped: a failure's category, Pi's own `Nothing to compact`, or one of the runner's own sentences. Never a provider's or a client's words."),
  extra: z.boolean().describe("An after-compaction question: sent in this arm only."),
  sent: instant.nullable(),
  late_s: z.number().nullable().describe("Seconds after the step's time."),
  first_answer_s: z.number().min(0).nullable(),
  settled_s: z.number().min(0).nullable(),
  requests: count,
  usd: usd.describe("The step's own requests."),
  idle_usd: usd.describe("Other requests from this send up to the next, including refreshes while the step runs."),
  running_usd: usd.describe("Cumulative cost including idle_usd up to the next send."),
  context_tokens: count.nullable(),
});
const pause = z.strictObject({
  break: slug,
  idle_s: z.number().min(0).nullable().describe("From the session's last request of the day's script to its first after the break."),
  lifetime_s: count.nullable().describe("The cache lifetime in effect for the session, by reading rule R5."),
  expected: z.enum(["warm", "cold", "edge", "unknown"]).describe("From idle_s and lifetime_s alone, with no warming: warm under 90% of the lifetime, cold over 110%, edge between."),
  kept_warm: count.describe("Keep-warm requests during the break."),
  compactions: count,
  spent_usd: usd.describe("Everything sent during the break."),
  first_request: z.enum(["hit", "miss", "rewrite", "not_reported", "not_sent"]),
  prompt_tokens: count.nullable(),
  read_tokens: count.nullable(),
  first_message_usd: usd.nullable(),
  first_answer_s: z.number().min(0).nullable(),
  miss_usd: usd.nullable().describe("What the miss cost over a hit on the same request; 0 for a hit."),
});
const event = z.strictObject({
  at: instant,
  session: slug,
  kind: z.enum(["keep-warm", "compaction"]),
  by: z.enum(["extension", "client"]),
  trigger: z.string().nullable(),
  usd: usd.nullable(),
  tokens: tokens.nullable(),
  verdict: z.enum(["hit", "miss"]).nullable(),
  context_before: count.nullable(),
  context_after: count.nullable(),
});
const miss = z.strictObject({
  at: instant,
  session: slug,
  step: stepId.nullable(),
  break: slug.nullable(),
  during: z.enum(["break", "work"]),
  idle_s: z.number().min(0),
  lifetime_s: count.nullable(),
  prompt_tokens: count,
  read_tokens: count,
  usd_over_hit: usd,
  explained: z.boolean().describe("The idle time was longer than the lifetime in effect."),
  note: z.string().nullable(),
});
const answer = z.strictObject({
  step: stepId,
  question: slug,
  extra: z.boolean(),
  outcome: z.enum(["right", "wrong", "declined", "not_asked"]),
  by: z.enum(["rule", "hand"]).nullable(),
  key: z.string().nullable().describe("The answer scored against: the scenario's, or the one read from the arm's records."),
  note: z.string().nullable().describe("Why, for a score by hand."),
  answer: z.string().nullable().describe("The arm's answer, cut at 1,000 characters; whole in the arm's steps.jsonl."),
});
const arm = z.strictObject({
  id: armId,
  profile: profileId.describe("The scenario's arm."),
  label: z.string(),
  variant_of: armId.nullable().describe("The run's arm this one differs from by settings only."),
  status: z.enum(["ran", "partial", "failed", "not_run"]).describe("ran: every step sent. partial: some steps, with `reason`. failed: nothing usable. not_run: never started."),
  reason: z.string().regex(ARM_REASON).nullable().describe("Why an arm did not run, stopped or is partial: a failure's category, or one of the runner's own sentences."),
  evidence: z.string().regex(FAILURE).nullable().describe("A refusal, by its category and HTTP status; never the provider's or the client's words."),
  client: z.strictObject({ name: z.string(), version: z.string().nullable() }),
  packages: z.array(z.strictObject({ name: z.string(), version: z.string() })),
  through: z.enum(["direct", "provimux"]),
  settings,
  settings_changed: z.array(z.strictObject({ at: instant, what: z.string(), why: z.string() })).describe("Settings changed during the day."),
  sessions: z.array(
    z.strictObject({
      session: slug,
      model: z.string(),
      entry: z.string().nullable().describe("providers.dev's entry that priced the session."),
      cache_asked: z.string().nullable().describe("What the session's requests asked of the cache, as sent: for example prompt_cache_options.ttl=30m; null for nothing."),
      one_level: z.boolean().describe("Every request of the session asked the cache for the same thing. False leaves the arm out of every comparison."),
      lifetime_s: count.nullable(),
      window_tokens: count.nullable().describe("The window the client worked with."),
      cached_reported: z.boolean().describe("The answers report cached tokens."),
    }),
  ),
  totals: z
    .strictObject({
      usd,
      requests: count,
      steps_sent: count,
      steps_skipped: count,
      tokens,
      keep_warm_usd: usd,
      keep_warm_count: count,
      compaction_usd: usd,
      compaction_count: count,
      after_compaction_recall_usd: usd.describe("Inside usd: the extra questions' steps."),
      misses_at_breaks: count,
      misses_at_work: count,
      unexplained_misses: count,
      miss_usd: usd,
      first_request_read_tokens: count.describe("0 when no arm shares a cache with another."),
    })
    .nullable(),
  points: z.array(point),
  steps: z.array(step),
  breaks: z.array(pause),
  events: z.array(event),
  misses: z.array(miss),
  recall: z
    .strictObject({ asked: count, right: count, wrong: count, declined: count, extra_asked: count, extra_right: count, answers: z.array(answer) })
    .nullable(),
  files: z.array(z.string()).describe("The arm's raw files, relative to the run's folder."),
});
export const WorkdayRunSchema = z
  .strictObject({
    schema: z.literal("workday-run-1"),
    id: runId,
    kind: z.enum(["benchmark", "calibration", "pilot"]).describe("calibration: identical arms, for the noise. pilot: the day's first block only; never in the index."),
    scenario: z.strictObject({ id: slug, version, sha256: z.string().regex(SHA256) }),
    date,
    clock: z.strictObject({ timezone: z.string(), start: clock, first_request: instant.nullable(), last_request: instant.nullable() }),
    route: z.strictObject({
      id: slug.describe("groundtruth's route."),
      kind: z.enum(["key", "subscription"]),
      provider: z.string().describe("providers.dev's provider id."),
      plan: z.string().nullable().describe("The plan's public name, for a subscription."),
    }),
    models: z.strictObject({ main: z.string(), side: z.string() }),
    thinking: z.string(),
    prices: z.strictObject({
      source: z.string(),
      dataset_version: z.string(),
      generated_at: instant.nullable().describe("The dataset's own time, as the API answered it; null where the run did not keep it."),
      read_at: instant,
      reader: z.strictObject({ package: z.string(), version: z.string() }).nullable(),
      entries: z.array(priceEntry).min(1),
    }),
    pins: z.array(pin),
    arms: z.array(arm).min(1),
    comparisons: z.array(
      z.strictObject({
        arm: armId,
        against: armId.describe("The baseline, and for a variant also its parent."),
        usd: z.number().describe("arm minus against."),
        pct: z.number().describe("Of `against`'s total; negative is less."),
        verdict,
        margin_pct: z.number().min(0),
      }),
    ),
    through_provimux: z
      .strictObject({
        arm: armId,
        against: armId,
        usd: z.number(),
        pct: z.number(),
        within_margin: z.boolean(),
        colder_breaks: z.array(slug).describe("Breaks after which the gateway arm missed and the direct arm hit."),
        unexplained_misses: count,
        holds: z.boolean().describe("No dearer than the margin, no colder break, no unexplained miss."),
      })
      .nullable(),
    noise: z.strictObject({
      margin_pct: z.number().min(0),
      basis: z.enum(["provisional", "calibration"]),
      calibration_runs: z.array(runId),
      spread_pct: z.number().nullable().describe("A calibration run's own result: the standard deviation of its identical arms' totals, as a share of their mean."),
    }),
    account_free: z.string().nullable().describe("For a subscription: who said the account was free that day."),
    not_run: z.array(z.strictObject({ what: z.string(), reason: z.string().regex(ARM_REASON), evidence: z.string().regex(FAILURE).nullable() })).describe("What the run planned and did not do, each with why: a category, never the provider's words."),
    caveats: z.array(z.strictObject({ id: slug, text: z.string() })).describe("What a reader must know before comparing this run with another."),
    counts: z.boolean().describe("False for a pilot, a run stopped before the lunch break, or a run with a caveat that forbids comparison; the index then lists it and compares nothing."),
    raw: z.strictObject({ folder: z.string().describe("results/workday/<id>/ in groundtruth."), url: z.string() }),
  })
  .describe("One run of the working-day benchmark, its record whole: one scenario on one route and model on one day, its arms side by side. groundtruth's results/workday/<run>/run.json, built from the run's raw files. Every key is always present; null is not known, [] is none. Dollars are US dollars at list price from providers.dev on the run date. A plan's meter readings are never in it. Since 1.23.0.");
export type WorkdayRun = z.infer<typeof WorkdayRunSchema>;

// ---- the file (workday.schema.json)
const noise = z.strictObject({
  scenario_major: count,
  margin_pct: z.number().min(0),
  basis: z.enum(["provisional", "calibration"]),
  calibration_runs: z.array(runId),
  spread_pct: z.number().nullable(),
  arms: count.nullable().describe("Identical arms the spread rests on."),
});
const indexRow = z.strictObject({
  run: runId,
  date,
  kind: z.enum(["benchmark", "calibration"]),
  scenario: version,
  route: slug,
  route_kind: z.enum(["key", "subscription"]),
  provider: z.string(),
  model: z.string(),
  counts: z.boolean(),
  latest: z.boolean().describe("The newest run that counts of its scenario major, route and model."),
  baseline: armId.nullable(),
  baseline_usd: usd.nullable(),
  arms: z.array(
    z.strictObject({
      id: armId,
      label: z.string(),
      status: z.enum(["ran", "partial", "failed", "not_run"]),
      usd: usd.nullable(),
      pct: z.number().nullable().describe("Against the baseline; negative is less."),
      verdict: verdict.nullable(),
      misses_at_breaks: count.nullable(),
      recall_right: count.nullable(),
      recall_asked: count.nullable(),
    }),
  ),
  through_provimux_holds: z.boolean().nullable(),
  caveats: count,
  not_run: count,
});
const standing = z.strictObject({
  scenario_major: count,
  route: slug,
  model: z.string(),
  arm: armId,
  against: armId,
  verdict,
  runs: z.array(runId).min(2),
  pct_low: z.number(),
  pct_high: z.number(),
});
const builtFrom = z.strictObject({ repository: z.string(), commit: z.string().regex(COMMIT), dirty: z.boolean() });
export const WorkdayFile = z.strictObject({
  schema: z.literal("workday-1"),
  generated_at: instant,
  built_from: builtFrom,
  benchmark: z.strictObject({ id: z.literal("working-day"), title: z.string(), design: z.string() }),
  scenarios: z.array(WorkdayScenarioSchema),
  noise: z.array(noise),
  index: z.array(indexRow),
  standing: z.array(standing),
  runs: z.array(WorkdayRunSchema),
});
export type WorkdayFile = z.infer<typeof WorkdayFile>;

/**
 * What no schema can say, as fixed texts: the run ids and the scenario versions are each unique (each is an address),
 * every index row and every standing difference names a run of the file, and every run a scenario of it. Empty = none.
 */
export function workdayProblems(file: WorkdayFile): string[] {
  const problems: string[] = [];
  const runs = new Set(file.runs.map((run) => run.id));
  const versions = new Set(file.scenarios.map((scenario) => scenario.version));
  if (runs.size !== file.runs.length) problems.push("two runs have the same id");
  if (versions.size !== file.scenarios.length) problems.push("two scenarios have the same version");
  if (file.index.some((row) => !runs.has(row.run))) problems.push("an index row names a run the file does not hold");
  if (file.standing.some((item) => item.runs.some((id) => !runs.has(id)))) problems.push("a standing difference names a run the file does not hold");
  if (file.runs.some((run) => !versions.has(run.scenario.version))) problems.push("a run names a scenario the file does not hold");
  if (quotaKeys(file).length > 0) problems.push("a key names a plan's quota");
  return problems;
}

// ---- the API's answers
const scenarioBrief = z
  .strictObject({
    id: slug,
    version: version.describe("As in /api/v1/benchmarks/working-day/scenarios/{version}, which gives the scenario whole."),
    title: z.string(),
    first_run: date,
    arms: z.array(z.strictObject({ id: profileId, label: z.string(), baseline: z.boolean(), variant_of: profileId.nullable() })).describe("The scenario's arms, in its order."),
  })
  .describe("A scenario in short.");
export const WorkdayBenchmarkSchema = z
  .strictObject({
    benchmark: z
      .strictObject({
        id: z.literal("working-day"),
        title: z.string().nullable().describe("Null while no file is published."),
        design: z.string().nullable().describe("The methodology's source, a URL. Null while no file is published."),
      })
      .describe("The benchmark."),
    source: z
      .strictObject({
        url: z.string().describe("The address groundtruth's workday.json is fetched from."),
        generated_at: instant.nullable().describe("When groundtruth built the file this answer is made of. Null = no file is published yet: every list below is empty."),
        built_from: builtFrom.nullable().describe("The commit of groundtruth the file was built from. Null with generated_at."),
        fetched_at: z.string().nullable().describe("When providers.dev fetched the file. Null with generated_at."),
      })
      .describe("Where the data comes from. A failed attempt to fetch the file keeps the last good copy, and /api/v1/meta lists it under issues (workday-sync-failed)."),
    scenarios: z.array(scenarioBrief).describe("Every scenario, in short, in the file's order."),
    noise: z.array(noise).describe("The margin in force, one item per scenario major: margin_pct, provisional until a calibration run exists, then from the calibration runs' spread."),
    index: z.array(indexRow).describe("One row per run, newest first: each arm's total, its difference from the baseline with the verdict's word, its misses at breaks and its recall. A pilot has no row. /api/v1/benchmarks/working-day/runs/{run} gives the run whole."),
    standing: z.array(standing).describe("A difference seen in the same direction, beyond the margin, in two runs or more on different days."),
  })
  .describe("The working-day benchmark: one person's working day with a coding agent, scripted, run on several models and routes with its arms side by side. The margin per scenario major, the scenarios in short, one row per run and the standing differences. Every list is empty while no run is published. Since 1.23.0.");
export type WorkdayBenchmark = z.infer<typeof WorkdayBenchmarkSchema>;

/** The address the file is fetched from: at groundtruth's root, beside observed.json and listed.json. */
export const WORKDAY_URL = "https://raw.githubusercontent.com/ngvoicu/groundtruth/main/workday.json";

/** The three answers of a publication: the benchmark, each run whole and each scenario whole. */
export interface WorkdayPublication {
  benchmark: WorkdayBenchmark;
  runs: WorkdayRun[];
  scenarios: WorkdayScenario[];
}

/** The answers of a file, or of none (no file yet, or one that does not read): every list empty, nothing an error. */
export function workdayPublication(file: WorkdayFile | undefined, source: { fetched_at: string | null }): WorkdayPublication {
  const runs = file?.runs ?? [];
  return {
    benchmark: {
      benchmark: { id: "working-day", title: file?.benchmark.title ?? null, design: file?.benchmark.design ?? null },
      source: { url: WORKDAY_URL, generated_at: file?.generated_at ?? null, built_from: file?.built_from ?? null, fetched_at: file ? source.fetched_at : null },
      scenarios: (file?.scenarios ?? []).map((scenario) => ({
        id: scenario.id,
        version: scenario.version,
        title: scenario.title,
        first_run: scenario.first_run,
        arms: scenario.arms.map((item) => ({ id: item.id, label: item.label, baseline: item.baseline, variant_of: item.variant_of })),
      })),
      noise: file?.noise ?? [],
      index: file?.index ?? [],
      standing: file?.standing ?? [],
    },
    runs,
    scenarios: file?.scenarios ?? [],
  };
}

/** Where the build writes the answers, under the site's /data/: passed through by the API, never parsed. */
export const WORKDAY_FILES = {
  benchmark: "/data/benchmarks/working-day.json",
  run: (id: string): string => `/data/benchmarks/working-day/runs/${id}.json`,
  scenario: (version: string): string => `/data/benchmarks/working-day/scenarios/${version}.json`,
} as const;
