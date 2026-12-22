// A made-up day on Claude for the tests of the working-day benchmark's page. Nobody ran it: it is scenario 1.0 sent to
// three setups at round prices, by rules plain enough to say beforehand which pauses outlast a cache. It has what no
// published run has yet: refreshes that Pi sends by itself, and two cache lifetimes in one run.
import { WorkdayRunSchema, type WorkdayRun, type WorkdayScenario } from "../src/core/workday.ts";

type Arm = WorkdayRun["arms"][number];
type Session = "main" | "side";

/** Dollars, in the main session: a message, what it costs more after a lost cache, a refresh, a compaction. The second session costs a tenth. */
const MESSAGE = 0.05, LOST = 0.4, REFRESH = 0.02, COMPACTION = 0.06;
/** Minutes: how long an answer takes. And when the clock starts, at 08:30 in Bucharest. */
const ANSWER = 0.4, START = Date.parse("2026-12-31T06:30:00.000Z");
const at = (minute: number): string => new Date(START + Math.round(minute * 60_000)).toISOString();
const dollars = (value: number): number => Math.round(value * 1e6) / 1e6;
const sum = <T>(rows: readonly T[], amount: (row: T) => number): number => dollars(rows.reduce((total, row) => total + amount(row), 0));

interface Setup {
  id: string;
  label: string;
  packages: string[];
  /** Minutes: the cache's lifetime, how often it is refreshed, and for how long into a pause. */
  lifetime: number;
  every: number;
  covers: number;
  /** Who sends the refreshes, and from which minute of each session. */
  by: "client" | "extension";
  from: Record<Session, number>;
  /** The step after which the conversation is replaced by a summary. */
  compactsAfter: string | null;
}
const SETUPS: readonly Setup[] = [
  // Pi refreshes a long conversation only, and for 30 minutes at most.
  { id: "A", label: "Pi alone", packages: [], lifetime: 5, every: 4.5, covers: 30, by: "client", from: { main: 60, side: Infinity }, compactsAfter: null },
  // Set to 240 minutes, it stops after 90: twenty refreshes cost as much as the conversation written again.
  { id: "K", label: "Pi with pi-cache-keeper", packages: ["pi-cache-keeper"], lifetime: 5, every: 4.5, covers: 90, by: "extension", from: { main: 0, side: 0 }, compactsAfter: "b2-07" },
  { id: "KP", label: "Pi with pi-cache-keeper, through Provimux", packages: ["pi-cache-keeper", "pi-provimux"], lifetime: 60, every: 55, covers: 240, by: "extension", from: { main: 0, side: 0 }, compactsAfter: "b2-07" },
];
const VERSIONS: Readonly<Record<string, string>> = { "@earendil-works/pi-coding-agent": "1.11.0", "pi-cache-keeper": "0.16.0", "pi-provimux": "105.1.8", provimux: "8.1.33" };
const MODELS: Readonly<Record<Session, { id: string; input: number }>> = { main: { id: "claude-opus-5-6", input: 4 }, side: { id: "claude-sonnet-5-6", input: 2 } };

/** One setup's day: every step at its time, and in each pause its refreshes for as long as it sends any. `lost` are the steps that found the cache gone. */
function live(setup: Setup, scenario: WorkdayScenario, named: boolean): { arm: Arm; lost: string[] } {
  const steps: { id: string; session: Session; extra: boolean; from: number; usd: number }[] = [];
  const events: Arm["events"] = [];
  const misses: Arm["misses"] = [];
  const lost: string[] = [];
  for (const session of ["main", "side"] as const) {
    const share = session === "main" ? 1 : 0.1;
    /** When the last answer ended, and when the cache was last used. */
    let end: number | null = null, used = 0;
    const own = (kind: "keep-warm" | "compaction", minute: number, usd: number): void => {
      const [before, after] = kind === "compaction" ? [140_000, 30_000] : [null, null];
      events.push({ at: at(minute), session, kind, by: setup.by, trigger: kind === "compaction" ? "full" : "warm", usd: dollars(usd * share), tokens: null, verdict: "hit", context_before: before, context_after: after });
      used = minute;
    };
    const refreshUntil = (minute: number): void => {
      if (end !== null && end >= setup.from[session]) for (let next = used + setup.every; next < minute && next <= end + setup.covers; next += setup.every) own("keep-warm", next, REFRESH);
    };
    const send = (id: string, minute: number, extra: boolean): void => {
      const from: number = Math.max(minute, end ?? 0);
      refreshUntil(from);
      const gone = end !== null && from - used > setup.lifetime;
      if (gone) {
        const rest = scenario.breaks.find((item) => item.before_step === id)?.id ?? null;
        misses.push({ at: at(from), session, step: id, break: rest, during: rest ? "break" : "work", idle_s: (from - used) * 60, lifetime_s: setup.lifetime * 60, prompt_tokens: 100_000, read_tokens: 0, usd_over_hit: dollars(LOST * share), explained: true, note: null });
        if (session === "main") lost.push(id);
      }
      steps.push({ id, session, extra, from, usd: dollars((MESSAGE + (gone ? LOST : 0)) * share) });
      end = used = from + ANSWER;
    };
    for (const step of scenario.steps.filter((step) => step.session === session)) {
      send(step.id, step.at_min, false);
      if (step.id === setup.compactsAfter) own("compaction", end! + 2, COMPACTION);
      // A compacted setup is asked some of the recall questions again, after the message that follows.
      if (setup.compactsAfter && step.id === "b2-08") scenario.recall.after_compaction.forEach((_, i) => send(`r-cmp-${i + 1}@after-${step.id}`, end!, true));
    }
    refreshUntil(scenario.clock.end_min);
  }
  steps.sort((a, b) => a.from - b.from);
  /** What it sent by itself from each step to the next. The record has that money also where it has no name for the requests. */
  const idle = steps.map((step, i) => {
    const next = steps[i + 1];
    return sum(events.filter((event) => event.at >= at(step.from) && (!next || event.at < at(next.from))), (event) => event.usd!);
  });
  const told = named ? events : events.filter((event) => event.by === "extension");
  const of = (kind: "keep-warm" | "compaction"): Arm["events"] => told.filter((event) => event.kind === kind);
  const usd = dollars(sum(steps, (step) => step.usd) + sum(idle, (one) => one));
  let running = 0;
  const arm: Arm = {
    id: setup.id, profile: setup.id, label: setup.label, variant_of: null, status: "ran", reason: null, evidence: null,
    client: { name: "pi", version: VERSIONS["@earendil-works/pi-coding-agent"]! },
    packages: setup.packages.map((name) => ({ name, version: VERSIONS[name]! })),
    through: setup.packages.includes("pi-provimux") ? "provimux" : "direct",
    settings: setup.packages.length ? { cacheKeeper: { keepWarmMinutes: 240 } } : {}, settings_changed: [],
    sessions: (["main", "side"] as const).map((session) => ({ session, model: MODELS[session].id, entry: `claude-subscription/${MODELS[session].id}`, cache_asked: setup.lifetime === 60 ? "ttl=1h" : null, one_level: true, lifetime_s: setup.lifetime * 60, window_tokens: 1_000_000, cached_reported: true })),
    totals: {
      usd, requests: steps.length + events.length, steps_sent: steps.length, steps_skipped: 0, tokens: { uncached: 0, cache_read: 0, cache_write: 0, output: 0 },
      keep_warm_usd: sum(of("keep-warm"), (event) => event.usd!), keep_warm_count: of("keep-warm").length, compaction_usd: sum(of("compaction"), (event) => event.usd!), compaction_count: of("compaction").length,
      after_compaction_recall_usd: sum(steps.filter((step) => step.extra), (step) => step.usd),
      misses_at_breaks: misses.filter((miss) => miss.break).length, misses_at_work: misses.filter((miss) => !miss.break).length, unexplained_misses: 0, miss_usd: sum(misses, (miss) => miss.usd_over_hit), first_request_read_tokens: 0,
    },
    points: [], breaks: [], misses: misses.sort((a, b) => (a.at < b.at ? -1 : 1)), events: told.sort((a, b) => (a.at < b.at ? -1 : 1)),
    steps: steps.map((step, i) => ({ step: step.id, session: step.session, status: "sent", reason: null, extra: step.extra, sent: at(step.from), late_s: 0, first_answer_s: 2, settled_s: ANSWER * 60, requests: 1, usd: step.usd, idle_usd: idle[i]!, running_usd: dollars(running += step.usd + idle[i]!), context_tokens: 100_000 })),
    recall: { asked: 9, right: 9, wrong: 0, declined: 0, extra_asked: 0, extra_right: 0, answers: [] },
    files: [],
  };
  return { arm, lost };
}

/** The run, and per setup the steps of the main session that found its cache gone. Unnamed, the record has the money of Pi's own refreshes and no word of them. */
export function claudeDay(scenario: WorkdayScenario, { named }: { named: boolean }): { run: WorkdayRun; lost: Record<string, string[]> } {
  const days = SETUPS.map((setup) => live(setup, scenario, named));
  const arms = days.map(({ arm }) => arm);
  const compare = (id: string, against: string): { arm: string; against: string; usd: number; pct: number } => {
    const [one, other] = [id, against].map((name) => arms.find((arm) => arm.id === name)!.totals!.usd) as [number, number];
    return { arm: id, against, usd: dollars(one - other), pct: Math.round(((one - other) / other) * 10_000) / 100 };
  };
  const through = compare("KP", "K");
  const run: WorkdayRun = {
    schema: "workday-run-1", id: "2026-12-31-made-up-claude-opus-5-6", kind: "benchmark",
    scenario: { id: scenario.id, version: scenario.version, sha256: "0".repeat(64) },
    date: "2026-12-31", clock: { timezone: "Europe/Bucharest", start: "08:30", first_request: null, last_request: null },
    route: { id: "claude-subscription", kind: "subscription", provider: "claude-subscription", plan: null },
    models: { main: MODELS.main.id, side: MODELS.side.id }, thinking: "medium",
    prices: {
      source: "https://providers.dev/api/v3/readings/claude-subscription", dataset_version: "made-up", generated_at: null, read_at: at(-10), reader: null,
      entries: Object.values(MODELS).map(({ id, input }) => ({
        ref: `claude-subscription/${id}`, billing: "reference", price_from: `anthropic/${id}`,
        rates: [["input", null, 1], ["cache_read", null, 0.05], ["output", null, 5], ["cache_write", 300, 1.25], ["cache_write", 3600, 2]].map(([meter, lifetime_s, times]) => ({ meter, lifetime_s, usd_per_million: input * (times as number) })) as WorkdayRun["prices"]["entries"][number]["rates"],
        tiers: [], next_change: null, introductory: null, service_tiers: [], retention: null, cache_short_s: 300, cache_long_s: 3600,
      })),
    },
    pins: Object.entries(VERSIONS).map(([name, version]) => ({ name, version, kind: name === "provimux" ? "binary" : "npm", integrity: null, used_by: SETUPS.filter((setup) => name.startsWith("@") || setup.packages.includes(name) || (name === "provimux" && setup.id === "KP")).map((setup) => setup.id) })),
    arms,
    comparisons: ["K", "KP"].map((id) => ({ ...compare(id, "A"), verdict: "less", margin_pct: 10 })),
    through_provimux: { ...through, within_margin: through.pct <= 10, colder_breaks: [], unexplained_misses: 0, holds: through.pct <= 10 },
    noise: { margin_pct: 10, basis: "provisional", calibration_runs: [], spread_pct: null },
    account_free: null, not_run: [], caveats: [{ id: "made-up", text: "Nobody ran this day." }], counts: true,
    raw: { folder: "results/workday/made-up/", url: "https://github.com/ngvoicu/groundtruth" },
  };
  return { run: WorkdayRunSchema.parse(run), lost: Object.fromEntries(days.map(({ arm, lost }) => [arm.id, lost])) };
}
