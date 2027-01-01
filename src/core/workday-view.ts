// The pages of the working-day benchmark (src/core/workday.ts) behind its own page (workday-page.ts): the list of its
// runs, a run, and its methodology. Each is a view of what /api/v1/benchmarks/working-day answers: a page prints the
// answer's fields, formatted, and works nothing out. A total, a percentage, a verdict's word, the cost of a miss,
// `latest`, `holds`: each is a field. What is made here is drawing only: where a mark sits on a chart, how long a bar
// is, which colour an arm has.
//
// An arm keeps one colour on every page and in every run: its place among the scenario's own arms (a settings variant
// takes its parent's colour and a dashed line; an arm through Provimux is dashed too). Amber is kept for a cold cache.
import { dayText, duration, entryHref, escapeHtml as e, exact, plural, withCode } from "./format.ts";
import type { Documentation } from "./resources.ts";
import { minutesInWords, minutesText } from "./workday-day.ts";
import { setupName, WORKDAY_FILES, type WorkdayBenchmark, type WorkdayRun, type WorkdayScenario } from "./workday.ts";

/** The benchmark's addresses. */
export const WORKDAY = "/benchmarks/working-day/";
export const WORKDAY_RUNS = `${WORKDAY}runs/`;
export const WORKDAY_METHOD = `${WORKDAY}methodology/`;
export const workdayRunHref = (run: string): string => `${WORKDAY_RUNS}${encodeURIComponent(run)}/`;
/** The reference document that holds the methodology's text. */
export const WORKDAY_DOCUMENT = "working-day";

/** A model's and a provider's own names, where the catalog has them (an entry's summary, the facets): else the id is printed. */
export interface WorkdayNames {
  /** By entry ref (`provider/model`): the entry's name. Only entries the catalog holds. */
  models: ReadonlyMap<string, string>;
  /** By provider id. */
  providers: ReadonlyMap<string, string>;
}

type Row = WorkdayBenchmark["index"][number];
type Arm = WorkdayRun["arms"][number];
type Verdict = "less" | "more" | "not_told_apart";

// ---- words and numbers

/** Dollars of a day or of a request: cents from a dollar up, a tenth of a cent under it; nothing spent is $0. */
function money(value: number): string {
  if (value === 0) return "$0";
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: Math.abs(value) >= 1 ? 2 : 3, maximumFractionDigits: Math.abs(value) >= 1 ? 2 : 3 })}`;
}
/** A list price per million tokens: cents, and more digits only where the price has them. */
const rate = (value: number): string => `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
/** Settings as JSON on one line that can break at its spaces. */
const settingsText = (settings: unknown): string => JSON.stringify(settings, null, 1).replace(/\n\s*/g, " ");
/** A sentence's end: the text with one full stop. */
const stop = (text: string): string => `${text.replace(/[.\s]+$/, "")}.`;
/** A difference in dollars or per cent, with its sign. */
const signed = (value: number, text: string): string => `${value > 0 ? "+" : value < 0 ? "−" : ""}${text}`;
const percent = (value: number): string => signed(value, `${Math.abs(value).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`);
const share = (value: number): string => `${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
/** A stretch of time as it was measured: "44 s", "20 min 44 s", "2 h 15 min". */
function span(seconds: number): string {
  const whole = Math.round(seconds);
  if (whole < 60) return `${whole} s`;
  if (whole < 3600) return `${Math.floor(whole / 60)} min${whole % 60 ? ` ${whole % 60} s` : ""}`;
  const minutes = Math.round(whole / 60);
  return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
}
/** An instant on the run's own clock: "13:36". */
function clockOf(instant: string, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(instant));
  } catch {
    return `${instant.slice(11, 16)} UTC`;
  }
}
const UNKNOWN = '<span class="unknown">Unknown</span>';
const or = (value: number | null, write: (value: number) => string): string => (value === null ? UNKNOWN : write(value));

const VERDICT: Readonly<Record<Verdict, string>> = { less: "Less", more: "More", not_told_apart: "Not told apart" };
const STATUS: Readonly<Record<Arm["status"], string>> = { ran: "Ran", partial: "Partial", failed: "Failed", not_run: "Did not run" };
const OUTCOME: Readonly<Record<Arm["breaks"][number]["first_request"], string>> = { hit: "Warm", miss: "Cold", rewrite: "New context", not_reported: "Not reported", not_sent: "Not sent" };
const EXPECTED: Readonly<Record<Arm["breaks"][number]["expected"], string>> = { warm: "warm", cold: "cold", edge: "at the edge", unknown: "unknown" };
const ROUTE_KIND: Readonly<Record<Row["route_kind"], string>> = { key: "API key", subscription: "subscription" };
const KIND: Readonly<Record<WorkdayRun["kind"], string>> = { benchmark: "Benchmark run", calibration: "Calibration run", pilot: "Pilot" };
const BASIS: Readonly<Record<WorkdayRun["noise"]["basis"], string>> = { provisional: "provisional, until a calibration run exists", calibration: "from the calibration runs' spread" };
const RECALL: Readonly<Record<NonNullable<Arm["recall"]>["answers"][number]["outcome"], string>> = { right: "Right", wrong: "Wrong", declined: "Declined", not_asked: "Not asked" };
const METER: Readonly<Record<string, string>> = { input: "Input", cache_read: "Cache read", cache_write: "Cache write", output: "Output" };

// ---- an arm's colour

interface Mark { slot: number; dashed: boolean }
type ScenarioArm = { id: string; variant_of: string | null };
/**
 * Each arm's mark, by its letters: its place among the scenario's own arms (1 to 5; the first is the plain grey), a
 * variant with its parent's. An arm the scenario does not name, or one past the fifth, is drawn in the neutral slot 0.
 */
function marksOf(arms: readonly ScenarioArm[]): (profile: string, through?: Arm["through"]) => Mark {
  const own = arms.filter((arm) => arm.variant_of === null).map((arm) => arm.id);
  return (profile, through) => {
    const arm = arms.find((one) => one.id === profile);
    const at = own.indexOf(arm?.variant_of ?? profile);
    return { slot: at >= 0 && at < 5 ? at + 1 : 0, dashed: through === "provimux" || (arm?.variant_of ?? null) !== null };
  };
}
const markClass = (mark: Mark): string => `wd-s${mark.slot}${mark.dashed ? " wd-dash" : ""}`;
/** Some arms, under the names the pages have for them. */
const named = <T extends { label: string }>(arms: readonly T[]): T[] => arms.map((arm) => ({ ...arm, label: setupName(arm.label) }));
/** An arm's letters on its colour, as every table and the chart's legend name it. */
const armChip = (id: string, mark: Mark): string => `<span class="wd-arm ${markClass(mark)}"><i aria-hidden="true"></i><b>${e(id)}</b></span>`;

export function modelName(names: WorkdayNames, provider: string, model: string): { text: string; href: string | null } {
  const ref = `${provider}/${model}`;
  const name = names.models.get(ref);
  return name === undefined ? { text: model, href: null } : { text: name, href: entryHref(ref) };
}
const providerName = (names: WorkdayNames, id: string): string => names.providers.get(id) ?? id;
export const routeWords = (names: WorkdayNames, row: { provider: string; route_kind: Row["route_kind"] }): string => `${e(providerName(names, row.provider))}, ${ROUTE_KIND[row.route_kind]}`;

/**
 * What stands beside every result of the comparison through Provimux where the main session's cache does not live as long
 * in both setups: the gateway is then not all that differs. The record has the two lifetimes and not what set them, so
 * the words name no cause. Nothing where the lifetimes are the same, or where one is not known.
 */
export function lifetimeCaveat({ arms, through_provimux: check }: WorkdayRun): string {
  // The main session by its id, as groundtruth's runner finds it: both sessions can run on one model.
  const lifetime = (id: string | undefined): number | null => arms.find((arm) => arm.id === id)?.sessions.find(({ session }) => session === "main")?.lifetime_s ?? null;
  const [direct, through] = [lifetime(check?.against), lifetime(check?.arm)];
  if (!direct || !through || direct === through) return "";
  return `The two setups also differ in how long the cache lives: ${minutesInWords(direct / 60)} directly, ${minutesInWords(through / 60)} through Provimux. So this comparison does not show the effect of the gateway alone.`;
}

/** A bar as long as `value` is of `most`. A drawing: the number stands beside it. */
const bar = (value: number, most: number): string => `<span class="wd-bar" aria-hidden="true"><i style="width:${most > 0 ? Math.max(0, (value / most) * 100).toFixed(2) : "0"}%"></i></span>`;

// ---- the runs

function verdictCell(arm: Row["arms"][number], row: Row): string {
  if (arm.status === "not_run" || arm.usd === null) return "";
  if (arm.id === row.baseline) return '<span class="hint">The baseline</span>';
  if (arm.pct === null || arm.verdict === null) return '<span class="hint">Not compared</span>';
  return `<span class="wd-pct">${percent(arm.pct)}</span> <span class="wd-verdict wd-${arm.verdict}">${VERDICT[arm.verdict]}</span>`;
}

function latestCard(row: Row, record: WorkdayRun | null, names: WorkdayNames, mark: (profile: string) => Mark, noise: WorkdayBenchmark["noise"]): string {
  const model = modelName(names, row.provider, row.model);
  const caveat = record && lifetimeCaveat(record);
  const most = Math.max(...row.arms.map((arm) => arm.usd ?? 0), 0);
  const margin = noise.find((item) => String(item.scenario_major) === row.scenario.split(".")[0]);
  const rows = row.arms.map((arm) => {
    const name = `<th scope="row" data-label="Setup">${armChip(arm.id, mark(arm.id))} <span class="wd-label">${e(arm.label)}</span></th>`;
    if (arm.usd === null) return `<tr class="wd-out">${name}<td colspan="4" class="span-row"><span class="wd-status">${STATUS[arm.status]}</span></td></tr>`;
    return `<tr>${name}
      <td class="wd-cost ${markClass(mark(arm.id))}" data-label="The day's cost"><span class="wd-usd">${money(arm.usd)}</span>${bar(arm.usd, most)}${arm.status === "ran" ? "" : ` <span class="wd-status">${STATUS[arm.status]}</span>`}</td>
      <td data-label="Against the baseline">${verdictCell(arm, row)}</td>
      <td class="num" data-label="Cold after a break">${arm.misses_at_breaks === null ? UNKNOWN : arm.misses_at_breaks === 0 ? "0" : `<span class="wd-cold">${exact(arm.misses_at_breaks)}</span>`}</td>
      <td class="num" data-label="Recall">${arm.recall_right === null || arm.recall_asked === null ? UNKNOWN : `${exact(arm.recall_right)} of ${exact(arm.recall_asked)}`}</td></tr>`;
  }).join("");
  return `<article class="wd-card">
    <header class="wd-card-head">
      <h3><a href="${e(workdayRunHref(row.run))}">${e(model.text)}</a></h3>
      <p class="hint">${routeWords(names, row)} · <time datetime="${e(row.date)}">${e(dayText(row.date))}</time> · scenario ${e(row.scenario)} · one run</p>
    </header>
    <div class="scroll"><table class="facts stack-phone wd-arms"><thead><tr><th>Setup</th><th>The day's cost, at list prices</th><th>Against the baseline</th><th class="num">Cold after a break</th><th class="num">Recall</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="hint wd-card-foot">${margin ? `Two setups differ when their totals are more than ${share(margin.margin_pct)} apart (${BASIS[margin.basis]}). ` : ""}${row.through_provimux_holds === null ? "" : `Through Provimux, no worse than direct: <strong>${row.through_provimux_holds ? "holds" : "does not hold"}</strong>. ${caveat ? `${e(caveat)} ` : ""}`}<a href="${e(workdayRunHref(row.run))}">The run, with its timeline</a></p>
  </article>`;
}

/**
 * The list of the runs: the newest that counts per model and route, then each one, and why some are in no comparison.
 * `records` has the runs' own records by id, for what a row of the index does not hold.
 */
export function workdayRunsHtml(benchmark: WorkdayBenchmark, names: WorkdayNames, records: ReadonlyMap<string, WorkdayRun | null>): string {
  const { noise, scenarios, source } = benchmark;
  const index = benchmark.index.map((row) => ({ ...row, arms: named(row.arms) }));
  const marks = new Map(scenarios.map((scenario) => [scenario.version, marksOf(scenario.arms)]));
  const markFor = (version: string) => marks.get(version) ?? marksOf([]);
  const head = `<header class="wd-head">
    <p class="crumbs"><a href="${WORKDAY}">The working-day benchmark</a> / All runs</p>
    <h1>All runs</h1>
    <p class="lead">Every day the benchmark was run, on its model and route: what the day cost in each setup, and whether the run counts in a comparison.</p>
    <p class="facts-line"><a href="${WORKDAY_METHOD}">Methodology</a><a href="${WORKDAY_FILES.benchmark}">The data, as JSON</a>${source.built_from ? `<span>Built ${e(dayText((source.generated_at ?? "").slice(0, 10)))} from <a href="${e(`${source.built_from.repository}/commit/${source.built_from.commit}`)}" rel="noopener">groundtruth <code>${e(source.built_from.commit.slice(0, 7))}</code></a></span>` : ""}</p>
  </header>`;
  if (index.length === 0) {
    return `${head}<section class="wd-empty"><p><strong>No run is published yet.</strong> A run is listed here once its record is published: each setup's cost along the day, its breaks, its recall and the raw files behind them.</p><p class="hint">The <a href="${WORKDAY_METHOD}">methodology</a> says how a day is run and scored.</p></section>`;
  }
  const latest = index.filter((row) => row.latest);
  const majors = [...new Set(index.map((row) => row.scenario.split(".")[0]!))];
  const everyRun = majors.map((major) => {
    const rows = index.filter((row) => row.scenario.split(".")[0] === major).map((row) => {
      const model = modelName(names, row.provider, row.model);
      const mark = markFor(row.scenario);
      const arms = row.arms.map((arm) => `<span class="wd-mini">${armChip(arm.id, mark(arm.id))} ${arm.usd === null ? `<span class="wd-status">${STATUS[arm.status]}</span>` : `<span class="wd-usd">${money(arm.usd)}</span>${arm.status === "ran" ? "" : ` <span class="wd-status">${STATUS[arm.status]}</span>`}`}</span>`).join(" ");
      const record = row.counts ? null : records.get(row.run);
      const notes = [
        row.counts ? (row.latest ? "The newest that counts" : "Counts") : "<strong>In no comparison</strong>",
        row.caveats ? `<a href="${e(workdayRunHref(row.run))}#caveats">${plural(row.caveats, "caveat")}</a>` : "",
        row.not_run ? `<a href="${e(workdayRunHref(row.run))}#not-run">${exact(row.not_run)} not run</a>` : "",
      ].filter(Boolean).join(" · ");
      // Why a run is in no comparison, in the run's own words: folded, since one run's caveats can outweigh the whole list.
      const reasons = record ? [...record.caveats.map((item) => item.text), ...record.not_run.map((item) => `${item.what}: ${item.reason}`)] : [];
      const why = reasons.length ? `<details class="wd-fold"><summary>Why it is in no comparison</summary><ul class="wd-why">${reasons.map((text) => `<li>${withCode(text)}</li>`).join("")}</ul></details>` : "";
      return `<tr><th scope="row" data-label="Run"><a href="${e(workdayRunHref(row.run))}"><time datetime="${e(row.date)}">${e(dayText(row.date))}</time></a><div class="hint">${row.kind === "calibration" ? "Calibration" : "Benchmark"} · scenario ${e(row.scenario)}</div></th>
        <td data-label="Model and route">${e(model.text)}<div class="hint">${routeWords(names, row)}</div></td>
        <td class="span-row" data-label="The day's cost per setup"><div class="wd-minis">${arms}</div></td>
        <td class="span-row" data-label="In the comparisons">${notes}${why}</td></tr>`;
    }).join("");
    return `<h3 id="scenario-${e(major)}">Scenario ${e(major)}.x</h3><div class="scroll"><table class="facts stack-phone wd-runs"><thead><tr><th>Run</th><th>Model and route</th><th>The day's cost per setup</th><th>In the comparisons</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }).join("");
  return `${head}
  <section><h2 id="latest">The newest run per model and route</h2>
    ${latest.length ? `<p class="wd-intro">"Cold after a break" counts how often a setup's cache was gone after one of the day's named breaks, like lunch, in both sessions: the main one and the short second one. <a href="${WORKDAY}">The benchmark's page</a> counts every pause, but of the main session only, so its numbers can differ.</p>
    <div class="wd-cards">${latest.map((row) => latestCard(row, records.get(row.run) ?? null, names, markFor(row.scenario), noise)).join("")}</div>` : '<p class="note">No run counts yet: every run so far is in no comparison. They are listed under <a href="#runs">Every run</a>, each with why.</p>'}
  </section>
  <section><h2 id="runs">Every run</h2>
    <p class="wd-intro">Newest first. Runs are compared only inside one scenario version: a change to what a setup is sent, or to how it is scored, starts a new one, and its totals are never set beside the old ones.</p>
    ${everyRun}
  </section>`;
}

// ---- a run: the day's chart

interface Drawn {
  arm: Arm;
  mark: Mark;
  /** The arm's steps that were sent, in the order they left. */
  steps: { step: string; at: number; before: number; settled: number; usd: number }[];
}

function drawnArms(run: WorkdayRun, scenario: WorkdayScenario | null, mark: (profile: string, through?: Arm["through"]) => Mark): Drawn[] {
  const pointAfter = new Map(scenario?.points.map((point) => [point.after_step, point.id]));
  return run.arms.map((arm) => {
    const sent = arm.steps.flatMap((step) => (step.sent === null ? [] : [{ ...step, at: Date.parse(step.sent) }])).sort((a, b) => a.at - b.at);
    const steps = sent.map((step, i) => {
      // running_usd includes the gap up to the next send. Only a named point tells us how much of
      // idle_usd had already been spent by the time the reply finished, e.g. on a refresh.
      const id = pointAfter.get(step.step);
      const point = arm.points.find((item) => item.point === id);
      const before = sent[i - 1]?.running_usd ?? 0;
      const settled = point?.at ? Date.parse(point.at) : step.at + (step.settled_s ?? 0) * 1000;
      const usd = point?.usd ?? step.running_usd - step.idle_usd;
      return { step: step.step, at: step.at, before, settled, usd };
    });
    return { arm, mark: mark(arm.profile, arm.through), steps };
  });
}

/** A round top for the cost axis and the dollars between its lines. */
function axisOf(most: number): { top: number; step: number } {
  const step = [0.1, 0.2, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50, 100, 200, 500].find((size) => most / size <= 5) ?? 1000;
  return { top: Math.max(step, Math.ceil(most / step - 1e-9) * step), step };
}

/**
 * The day as a chart, drawn for one width: time across, each arm's running cost up, the main session's breaks as
 * bands, and under the plot one lane per arm that says, break by break, whether its cache came back warm or cold (the
 * side session's break on a thin track of its own). A drawing of the tables beside it: every number it shows is there.
 */
function dayChart(run: WorkdayRun, scenario: WorkdayScenario | null, drawn: readonly Drawn[], wide: boolean): string {
  const ran = drawn.filter((one) => one.steps.length > 0);
  if (ran.length === 0) return "";
  const reference = ran.find((one) => scenario?.arms.find((arm) => arm.id === one.arm.profile)?.baseline) ?? ran[0]!;
  const t0 = Math.min(...ran.map((one) => one.steps[0]!.at));
  const t1 = Math.max(...ran.map((one) => one.steps.at(-1)!.settled));
  const { top, step } = axisOf(Math.max(...ran.map((one) => one.arm.totals?.usd ?? one.steps.at(-1)!.usd)));
  const W = wide ? 1180 : 400;
  const left = wide ? 46 : 34;
  const right = wide ? 96 : 34;
  const labels = wide ? 34 : 20;
  const plotH = wide ? 290 : 190;
  const lane = wide ? 17 : 15;
  const plotTop = labels + 6;
  const axisH = 22;
  const lanesTop = plotTop + plotH + axisH + 10;
  const H = lanesTop + ran.length * lane + 4;
  const plotW = W - left - right;
  const x = (t: number): number => left + ((t - t0) / Math.max(1, t1 - t0)) * plotW;
  const y = (usd: number): number => plotTop + plotH - (usd / top) * plotH;
  const n = (value: number): string => value.toFixed(1);

  // The breaks, each from the reference arm's own steps: from the settling of the step before it to the sending of the step after.
  const bands = (scenario?.breaks ?? []).flatMap((item, at) => {
    const from = reference.steps.find((one) => one.step === item.after_step);
    const to = reference.steps.find((one) => one.step === item.before_step);
    return from && to ? [{ ...item, number: at + 1, x0: x(from.settled), x1: x(to.at), side: scenario?.sessions.find((session) => session.id === item.session)?.role === "side" }] : [];
  });
  const mainBands = bands.filter((band) => !band.side);
  const bandRects = mainBands.map((band) => `<rect class="wd-band" x="${n(band.x0)}" y="${plotTop}" width="${n(Math.max(1, band.x1 - band.x0))}" height="${plotH}"/>`).join("");
  // Their names over the plot, on two lines where two would touch; on a phone their numbers, as the table below lists them.
  const rows: number[] = [];
  const bandLabels = mainBands.map((band) => {
    const text = wide ? band.label : String(band.number);
    const half = (text.length * (wide ? 5.6 : 6.5)) / 2 + 5;
    const centre = Math.min(W - half, Math.max(half, (band.x0 + band.x1) / 2));
    let row = rows.findIndex((end) => end <= centre - half);
    if (row === -1) row = rows.length;
    rows[row] = centre + half;
    const line = wide ? Math.min(row, 1) : 0;
    const baseline = labels - 6 - line * 14;
    return `<text class="wd-band-label" x="${n(centre)}" y="${baseline}" text-anchor="middle">${e(text)}</text><line class="wd-band-tick" x1="${n((band.x0 + band.x1) / 2)}" y1="${baseline + 3}" x2="${n((band.x0 + band.x1) / 2)}" y2="${plotTop}"/>`;
  }).join("");

  // The cost axis and the clock.
  const grid: string[] = [];
  for (let usd = 0; usd <= top + 1e-9; usd += step) {
    grid.push(`<line class="${usd === 0 ? "wd-axis" : "wd-grid"}" x1="${left}" y1="${n(y(usd))}" x2="${n(left + plotW)}" y2="${n(y(usd))}"/><text class="wd-tick" x="${left - 7}" y="${n(y(usd) + 3.5)}" text-anchor="end">$${Number(usd.toFixed(2))}</text>`);
  }
  const zone = run.clock.timezone;
  const minuteOfHour = (t: number): number => {
    try {
      const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, minute: "2-digit", second: "2-digit" }).formatToParts(new Date(t));
      return Number(parts.find((part) => part.type === "minute")?.value ?? 0) * 60 + Number(parts.find((part) => part.type === "second")?.value ?? 0);
    } catch {
      return (t / 1000) % 3600;
    }
  };
  const hours: string[] = [];
  const firstHour = t0 + ((3600 - minuteOfHour(t0)) % 3600) * 1000 - (t0 % 1000);
  let count = 0;
  for (let t = firstHour; t <= t1 + 1000; t += 3600_000, count++) {
    const every = wide ? 1 : 2;
    hours.push(`<line class="wd-hour" x1="${n(x(t))}" y1="${plotTop + plotH}" x2="${n(x(t))}" y2="${plotTop + plotH + 4}"/>${count % every === 0 ? `<text class="wd-tick" x="${n(x(t))}" y="${plotTop + plotH + 17}" text-anchor="middle">${e(clockOf(new Date(t).toISOString(), zone))}</text>` : ""}`);
  }

  // Connect each reply to the next send, then draw the cost of that message separately.
  const lines = ran.map((one) => {
    let path = `M${n(x(t0))} ${n(y(0))}`;
    for (const item of one.steps) {
      path += ` L${n(x(item.at))} ${n(y(item.before))} L${n(x(item.settled))} ${n(y(item.usd))}`;
    }
    return `<path class="wd-line ${markClass(one.mark)}" d="${path}"/>`;
  }).join("");
  // Where an arm came back cold: a mark on its line at the first message after the break.
  const cold = ran.flatMap((one) => one.arm.breaks.flatMap((pause) => {
    if (pause.first_request !== "miss") return [];
    const before = scenario?.breaks.find((item) => item.id === pause.break)?.before_step;
    const back = one.steps.find((item) => item.step === before);
    if (!back) return [];
    return [`<circle class="wd-cold-dot" cx="${n(x(back.at))}" cy="${n(y(back.before))}" r="${wide ? 4.5 : 4}"/>`];
  })).join("");
  // The arm's letters at the end of its line, with its total where there is room; set apart where two ends meet.
  const ends = ran.map((one) => ({ one, at: y(one.steps.at(-1)!.usd) })).sort((a, b) => a.at - b.at);
  const gap = wide ? 15 : 13;
  for (let at = 1; at < ends.length; at++) if (ends[at]!.at - ends[at - 1]!.at < gap) ends[at]!.at = ends[at - 1]!.at + gap;
  const over = ends.length ? Math.max(0, ends.at(-1)!.at - (plotTop + plotH)) : 0;
  const endLabels = ends.map(({ one, at }) => {
    const base = at - over;
    const end = x(one.steps.at(-1)!.settled);
    return `<line class="wd-lead ${markClass(one.mark)}" x1="${n(end + 2)}" y1="${n(y(one.steps.at(-1)!.usd))}" x2="${n(end + 9)}" y2="${n(base)}"/><text class="wd-end" x="${n(end + 12)}" y="${n(base + 4)}"><tspan class="wd-end-id">${e(one.arm.id)}</tspan>${wide && one.arm.totals ? `<tspan class="wd-end-usd" dx="6">${e(money(one.arm.totals.usd))}</tspan>` : ""}</text>`;
  }).join("");

  // The lanes: one per arm, a cell under each break.
  const lanes = ran.map((one, at) => {
    const yLane = lanesTop + at * lane;
    const cells = bands.map((band) => {
      const pause = one.arm.breaks.find((item) => item.break === band.id);
      if (!pause) return "";
      const kind = pause.first_request;
      const box = band.side ? { y: yLane + lane - 6, h: 3 } : { y: yLane + 1, h: lane - 9 };
      return `<rect class="wd-cell wd-${kind}" x="${n(band.x0)}" y="${box.y}" width="${n(Math.max(2, band.x1 - band.x0))}" height="${box.h}" rx="1.5"/>`;
    }).join("");
    return `<text class="wd-lane-id" x="${left - 7}" y="${yLane + lane - 7}" text-anchor="end">${e(one.arm.id)}</text><line class="wd-lane-line" x1="${left}" y1="${yLane + lane - 1.5}" x2="${n(left + plotW)}" y2="${yLane + lane - 1.5}"/>${cells}`;
  }).join("");

  return `<svg class="wd-chart ${wide ? "wd-chart-wide" : "wd-chart-narrow"}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true" focusable="false">${bandRects}${grid.join("")}${hours.join("")}${bandLabels}${lines}${cold}${endLabels}${lanes}</svg>`;
}

// ---- a run: its sections

function totalsSection(run: WorkdayRun, drawn: readonly Drawn[], baseline: string | null): string {
  const most = Math.max(...run.arms.map((arm) => arm.totals?.usd ?? 0), 0);
  const tiles = drawn.map(({ arm, mark }) => {
    const head = `<p class="wd-tile-name">${armChip(arm.id, mark)} <span>${e(arm.label)}</span></p>`;
    if (!arm.totals) return `<div class="tile wd-tile wd-tile-out">${head}<p class="value small">${STATUS[arm.status]}</p>${arm.reason ? `<p class="hint">${e(stop(arm.reason))} <a href="#not-run">Why</a></p>` : ""}</div>`;
    const against = run.comparisons.filter((item) => item.arm === arm.id);
    const compared = arm.id === baseline
      ? '<p class="wd-against"><span class="hint">The baseline</span></p>'
      : against.length
        ? against.map((item) => `<p class="wd-against"><span class="wd-pct">${percent(item.pct)}</span> <span class="wd-verdict wd-${item.verdict}">${VERDICT[item.verdict]}</span> <span class="hint">${signed(item.usd, money(Math.abs(item.usd)))} against ${e(item.against)}</span></p>`).join("")
        : '<p class="wd-against"><span class="hint">In no comparison</span></p>';
    return `<div class="tile wd-tile ${markClass(mark)}">${head}
      <p class="value">${money(arm.totals.usd)}${arm.status === "ran" ? "" : ` <span class="wd-status">${STATUS[arm.status]}</span>`}</p>${bar(arm.totals.usd, most)}
      ${compared}
      <p class="wd-tile-facts"><span>${arm.totals.misses_at_breaks === 0 ? "No break came back cold" : `<span class="wd-cold">${plural(arm.totals.misses_at_breaks, "break")} came back cold</span>`}</span><span>${arm.recall ? `Recall ${exact(arm.recall.right)} of ${exact(arm.recall.asked)}` : "Recall not asked"}</span></p>
    </div>`;
  }).join("");
  return `<section><h2 id="totals">What the day cost</h2>
    <div class="wd-tiles">${tiles}</div>
    <p class="hint wd-under">US dollars at list prices, as providers.dev had them on the day (<a href="#prices">the prices used</a>). Two setups differ when their totals are more than ${share(run.noise.margin_pct)} apart: the margin is ${BASIS[run.noise.basis]} (<a href="${WORKDAY_METHOD}#margin">how it is made</a>). The breaks counted are the named ones, like lunch, in both sessions. One run, one day.</p>
  </section>`;
}

function timelineSection(run: WorkdayRun, scenario: WorkdayScenario | null, drawn: readonly Drawn[]): string {
  const ran = drawn.filter((one) => one.arm.totals !== null);
  if (ran.length === 0) return "";
  const zone = run.clock.timezone;
  const most = Math.max(...ran.flatMap((one) => one.arm.points.map((point) => point.usd ?? 0)), 0.01);
  const width = (value: number): string => `${Math.max(0, (value / most) * 100).toFixed(2)}%`;
  const reference = ran.find((one) => scenario?.arms.find((arm) => arm.id === one.arm.profile)?.baseline) ?? ran[0]!;
  const pointIds = scenario?.points.map((point) => point.id) ?? reference.arm.points.map((point) => point.point);
  const before = new Map<string, number>();
  const rows = pointIds.map((id) => {
    const point = scenario?.points.find((one) => one.id === id);
    const pause = scenario?.breaks.find((item) => item.before_step === point?.after_step);
    const at = reference.arm.points.find((one) => one.point === id)?.at ?? null;
    const cells = ran.map((one) => {
      const here = one.arm.points.find((item) => item.point === id);
      const was = before.get(one.arm.id) ?? 0;
      if (!here || here.usd === null) return `<td class="day-cost ${markClass(one.mark)}"><span class="day-name" aria-hidden="true">${e(one.arm.id)}</span><span class="unknown">Not reached</span></td>`;
      before.set(one.arm.id, here.usd);
      const came = pause ? one.arm.breaks.find((item) => item.break === pause.id) : undefined;
      const coldHere = came?.first_request === "miss";
      return `<td class="day-cost ${markClass(one.mark)}${coldHere ? " day-flag" : ""}"><span class="day-name" aria-hidden="true">${e(one.arm.id)}</span><span class="day-total">${money(here.usd)}</span>
        <span class="day-bar" aria-hidden="true"><i style="width:${width(Math.min(was, here.usd))}"></i><i style="width:${width(Math.max(0, here.usd - was))}"></i></span>
        ${here.context_tokens === null ? "" : `<span class="day-said">${exact(here.context_tokens)} tokens of context</span>`}${came ? `<span class="${coldHere ? "day-why" : "day-said"}">${OUTCOME[came.first_request]}</span>` : ""}</td>`;
    }).join("");
    return `<tr class="day-row ${pause ? "day-idle" : "day-work"}"><th scope="row" class="day-time">${at ? `<time datetime="${e(at)}">${e(clockOf(at, zone))}</time>` : ""}</th>
      <td class="day-what"><strong>${e(point?.label ?? id)}</strong>${pause ? ` <span class="day-long">${minutesText(pause.planned_min)} planned</span>` : ""}</td>${cells}</tr>`;
  }).join("");
  const legend = `<ul class="wd-legend">${ran.map((one) => `<li>${armChip(one.arm.id, one.mark)} ${e(one.arm.label)}</li>`).join("")}</ul>
    <ul class="wd-legend wd-keys" aria-hidden="true"><li><i class="wd-key wd-key-band"></i>A break</li><li><i class="wd-key wd-hit"></i>Came back warm</li><li><i class="wd-key wd-miss"></i>Came back cold</li><li><i class="wd-key wd-rewrite"></i>New context: compacted in the break</li><li><i class="wd-key wd-key-side"></i>The side session's break, on the thin track</li></ul>`;
  const numbered = scenario ? `<ol class="wd-numbers">${scenario.breaks.filter((item) => scenario.sessions.find((session) => session.id === item.session)?.role !== "side").map((item) => `<li value="${scenario.breaks.indexOf(item) + 1}">${e(item.label)}</li>`).join("")}</ol>` : "";
  return `<section><h2 id="timeline">The day, and each setup's cost along it</h2>
    <figure class="wd-figure">
      <div class="wd-plot">${dayChart(run, scenario, drawn, true)}${dayChart(run, scenario, drawn, false)}</div>
      ${legend}<div class="wd-numbers-wrap" aria-hidden="true">${numbered}</div>
      <figcaption class="hint">Each line shows the running total for both sessions on the run’s clock (${e(zone)}). A rise across a break shows how much the setup spent during that break. The line doesn’t show the exact time of each charge. Circles mark the first message back when the cache was cold.</figcaption>
    </figure>
    <div class="scroll wd-ledger"><table class="day day-of-${Math.min(4, ran.length)}"><thead><tr><th scope="col">Time</th><th scope="col">The day</th>${ran.map((one) => `<th scope="col" class="day-series ${markClass(one.mark)}">${e(one.arm.id)} <span class="wd-th-label">${e(one.arm.label)}</span></th>`).join("")}</tr></thead>
      <tbody>${rows}</tbody></table></div>
    <p class="hint wd-under">Each row is a named point of the day and what a setup had spent by then; the bar's bright end is what it spent since the row above. The time is arm ${e(reference.arm.id)}'s: a setup that answers longer reaches a point later.</p>
  </section>`;
}

function breaksSection(scenario: WorkdayScenario | null, drawn: readonly Drawn[]): string {
  const ran = drawn.filter((one) => one.arm.breaks.length > 0);
  if (ran.length === 0) return "";
  const ids = scenario?.breaks.map((item) => item.id) ?? ran[0]!.arm.breaks.map((item) => item.break);
  const label = (id: string): string => scenario?.breaks.find((item) => item.id === id)?.label ?? id;
  const rows = ids.map((id, at) => {
    const item = scenario?.breaks.find((one) => one.id === id);
    const side = scenario?.sessions.find((session) => session.id === item?.session)?.role === "side";
    const cells = ran.map((one) => {
      const pause = one.arm.breaks.find((entry) => entry.break === id);
      if (!pause) return `<td data-label="${e(one.arm.id)}">${UNKNOWN}</td>`;
      const during = [pause.kept_warm ? `kept warm ${exact(pause.kept_warm)} ${pause.kept_warm === 1 ? "time" : "times"}` : "", pause.compactions ? plural(pause.compactions, "compaction") : ""].filter(Boolean).join(", ");
      return `<td class="wd-came wd-came-${pause.first_request}" data-label="${e(one.arm.id)}: ${e(one.arm.label)}"><span class="wd-outcome wd-${pause.first_request}">${OUTCOME[pause.first_request]}</span>
        ${pause.first_message_usd === null ? "" : `<span class="wd-first"><span class="wd-usd">${money(pause.first_message_usd)}</span> first message</span>`}
        ${during ? `<span class="wd-during">In the break: ${during}, ${money(pause.spent_usd)}</span>` : ""}
        <span class="wd-alone">Left alone: ${EXPECTED[pause.expected]}</span></td>`;
    }).join("");
    return `<tr><th scope="row" data-label="Break"><span class="wd-n" aria-hidden="true">${at + 1}</span> ${e(label(id))}<div class="hint">${item ? `${minutesText(item.planned_min)} planned` : ""}${side ? " · the side session" : ""}</div></th>${cells}</tr>`;
  }).join("");
  const exactRows = ids.flatMap((id) => ran.map((one) => {
    const pause = one.arm.breaks.find((entry) => entry.break === id);
    if (!pause) return "";
    return `<tr><th scope="row" data-label="Break">${e(label(id))}</th><td data-label="Setup">${armChip(one.arm.id, one.mark)}</td>
      <td class="num" data-label="Idle">${or(pause.idle_s, span)}</td><td class="num" data-label="Cache lifetime">${or(pause.lifetime_s, duration)}</td><td data-label="Left alone">${EXPECTED[pause.expected]}</td>
      <td class="num" data-label="Kept warm">${exact(pause.kept_warm)}</td><td class="num" data-label="Compactions">${exact(pause.compactions)}</td><td class="num" data-label="Spent in the break">${money(pause.spent_usd)}</td>
      <td data-label="Came back">${OUTCOME[pause.first_request]}</td><td class="num" data-label="Prompt tokens">${or(pause.prompt_tokens, exact)}</td><td class="num" data-label="Read from the cache">${or(pause.read_tokens, exact)}</td>
      <td class="num" data-label="First message">${or(pause.first_message_usd, money)}</td><td class="num" data-label="First answer after">${or(pause.first_answer_s, (value) => `${value.toFixed(1)} s`)}</td><td class="num" data-label="Over a warm return">${pause.miss_usd === null ? '<span class="unknown">Not judged</span>' : money(pause.miss_usd)}</td></tr>`;
  })).join("");
  return `<section><h2 id="breaks">The breaks: who came back warm</h2>
    <p class="wd-intro">A break's outcome is that of the first message after it. <strong>Warm</strong>: the message read the conversation from the provider's cache. <strong>Cold</strong>: the cache was gone and the conversation was paid for again. "Left alone" is what the idle time and the cache lifetime alone would give, with nothing keeping the cache warm.</p>
    <div class="scroll"><table class="facts stack-phone wd-breaks"><thead><tr><th>Break</th>${ran.map((one) => `<th>${armChip(one.arm.id, one.mark)} <span class="wd-th-label">${e(one.arm.label)}</span></th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>
    <details class="wd-fold"><summary>Every break in figures: idle time, lifetime, tokens, cost</summary>
      <div class="scroll"><table class="facts stack-tablet wd-exact"><thead><tr><th>Break</th><th>Setup</th><th class="num">Idle</th><th class="num">Cache lifetime</th><th>Left alone</th><th class="num">Kept warm</th><th class="num">Compactions</th><th class="num">Spent in the break</th><th>Came back</th><th class="num">Prompt tokens</th><th class="num">Read from the cache</th><th class="num">First message</th><th class="num">First answer after</th><th class="num">Over a warm return</th></tr></thead><tbody>${exactRows}</tbody></table></div>
    </details>
  </section>`;
}

function missesSection(run: WorkdayRun, scenario: WorkdayScenario | null, drawn: readonly Drawn[]): string {
  const zone = run.clock.timezone;
  const ran = drawn.filter((one) => one.arm.totals !== null);
  if (ran.length === 0) return "";
  const rows = ran.flatMap((one) => one.arm.misses.map((miss) => ({ one, miss }))).sort((a, b) => a.miss.at.localeCompare(b.miss.at)).map(({ one, miss }) => `<tr${miss.explained ? "" : ' class="wd-unexplained"'}>
    <th scope="row" data-label="Time"><time datetime="${e(miss.at)}">${e(clockOf(miss.at, zone))}</time></th><td data-label="Setup">${armChip(one.arm.id, one.mark)}</td>
    <td data-label="Where">${miss.break ? `After: ${e(scenario?.breaks.find((item) => item.id === miss.break)?.label ?? miss.break)}` : "During work"}<div class="hint">${e(miss.session)} session${miss.step ? `, step <code>${e(miss.step)}</code>` : ""}</div></td>
    <td class="num" data-label="Idle">${span(miss.idle_s)}</td><td class="num" data-label="Cache lifetime">${or(miss.lifetime_s, duration)}</td>
    <td class="num" data-label="Read from the cache">${exact(miss.read_tokens)} of ${exact(miss.prompt_tokens)}</td><td class="num" data-label="Over a warm return">${money(miss.usd_over_hit)}</td>
    <td data-label="Explained">${miss.explained ? "Explained: idle longer than the lifetime" : '<strong class="wd-cold">Unexplained</strong>: idle inside the lifetime'}${miss.note ? `<div class="hint">${e(miss.note)}</div>` : ""}</td></tr>`).join("");
  const sums = ran.map((one) => `<tr><th scope="row" data-label="Setup">${armChip(one.arm.id, one.mark)} <span class="wd-label">${e(one.arm.label)}</span></th>
    <td class="num" data-label="After a break">${exact(one.arm.totals!.misses_at_breaks)}</td><td class="num" data-label="During work">${exact(one.arm.totals!.misses_at_work)}</td><td class="num" data-label="Unexplained">${one.arm.totals!.unexplained_misses ? `<strong class="wd-cold">${exact(one.arm.totals!.unexplained_misses)}</strong>` : "0"}</td><td class="num" data-label="Paid over warm returns">${money(one.arm.totals!.miss_usd)}</td></tr>`).join("");
  return `<section><h2 id="misses">Every cache miss</h2>
    <p class="wd-intro">A miss is a request that read less than half of what its session had just sent. It is explained when the idle time before it was longer than the cache lifetime in effect; one inside the lifetime is unexplained.</p>
    <div class="scroll"><table class="facts stack-phone"><thead><tr><th>Setup</th><th class="num">After a break</th><th class="num">During work</th><th class="num">Unexplained</th><th class="num">Paid over warm returns</th></tr></thead><tbody>${sums}</tbody></table></div>
    ${rows ? `<div class="scroll wd-gap"><table class="facts stack-tablet"><thead><tr><th>Time</th><th>Setup</th><th>Where</th><th class="num">Idle</th><th class="num">Cache lifetime</th><th class="num">Read from the cache, tokens</th><th class="num">Over a warm return</th><th>Explained</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="note">No setup had a cache miss.</p>'}
  </section>`;
}

function eventsSection(run: WorkdayRun, drawn: readonly Drawn[]): string {
  const zone = run.clock.timezone;
  const ran = drawn.filter((one) => one.arm.totals !== null);
  if (ran.length === 0) return "";
  const sums = ran.map((one) => {
    const totals = one.arm.totals!;
    return `<tr><th scope="row" data-label="Setup">${armChip(one.arm.id, one.mark)} <span class="wd-label">${e(one.arm.label)}</span></th>
      <td class="num" data-label="Keep-warm requests">${exact(totals.keep_warm_count)}</td><td class="num" data-label="They cost">${money(totals.keep_warm_usd)}</td>
      <td class="num" data-label="Compactions">${exact(totals.compaction_count)}</td><td class="num" data-label="They cost">${money(totals.compaction_usd)}</td>
      <td class="num" data-label="Recall asked again after a compaction">${money(totals.after_compaction_recall_usd)}</td>
      <td class="num" data-label="Requests in all">${exact(totals.requests)}</td></tr>`;
  }).join("");
  const events = ran.flatMap((one) => one.arm.events.map((event) => ({ one, event }))).sort((a, b) => a.event.at.localeCompare(b.event.at));
  const rows = events.map(({ one, event }) => `<tr><th scope="row" data-label="Time"><time datetime="${e(event.at)}">${e(clockOf(event.at, zone))}</time></th><td data-label="Setup">${armChip(one.arm.id, one.mark)}</td>
    <td data-label="What">${event.kind === "compaction" ? "Compaction" : "Keep-warm"}<div class="hint">${e(event.session)} session, by the ${event.by === "extension" ? "extension" : "client"}${event.trigger ? `, trigger <code>${e(event.trigger)}</code>` : ""}</div></td>
    <td data-label="The request">${event.verdict === null ? UNKNOWN : event.verdict === "hit" ? "Read from the cache" : '<span class="wd-cold">Missed the cache</span>'}</td>
    <td class="num" data-label="Cost">${or(event.usd, money)}</td>
    <td class="num" data-label="Context before">${or(event.context_before, exact)}</td><td class="num" data-label="Context after">${or(event.context_after, exact)}</td>
    <td class="num" data-label="Tokens: uncached, read, written, output">${event.tokens ? `${exact(event.tokens.uncached)} · ${exact(event.tokens.cache_read)} · ${exact(event.tokens.cache_write)} · ${exact(event.tokens.output)}` : UNKNOWN}</td></tr>`).join("");
  return `<section><h2 id="idle">Keep-warm requests and compactions</h2>
    <p class="wd-intro">What a setup sent by itself, beside the day's messages: requests that keep the cache from expiring, and compactions that replace a long conversation by its summary.</p>
    <div class="scroll"><table class="facts stack-phone"><thead><tr><th>Setup</th><th class="num">Keep-warm requests</th><th class="num">They cost</th><th class="num">Compactions</th><th class="num">They cost</th><th class="num">Recall asked again after a compaction</th><th class="num">Requests in all</th></tr></thead><tbody>${sums}</tbody></table></div>
    ${events.length ? `<details class="wd-fold"><summary>Each of the ${exact(events.length)}, in the order they were sent</summary><div class="scroll"><table class="facts stack-tablet"><thead><tr><th>Time</th><th>Setup</th><th>What</th><th>The request</th><th class="num">Cost</th><th class="num">Context before</th><th class="num">Context after</th><th class="num">Tokens: uncached, read, written, output</th></tr></thead><tbody>${rows}</tbody></table></div></details>` : ""}
  </section>`;
}

function recallSection(run: WorkdayRun, scenario: WorkdayScenario | null, drawn: readonly Drawn[]): string {
  const asked = drawn.filter((one) => one.arm.recall !== null);
  if (asked.length === 0) return "";
  const sums = asked.map((one) => {
    const recall = one.arm.recall!;
    return `<tr><th scope="row" data-label="Setup">${armChip(one.arm.id, one.mark)} <span class="wd-label">${e(one.arm.label)}</span></th>
      <td class="num" data-label="Right"><strong>${exact(recall.right)}</strong> of ${exact(recall.asked)}</td><td class="num" data-label="Wrong">${exact(recall.wrong)}</td><td class="num" data-label="Declined">${exact(recall.declined)}</td>
      <td class="num" data-label="Asked again after a compaction">${recall.extra_asked ? `${exact(recall.extra_right)} of ${exact(recall.extra_asked)} right` : "Not asked again"}</td></tr>`;
  }).join("");
  // The day's questions in the order they were asked (the scenario's steps), then those asked again after a compaction.
  const steps = scenario?.steps.filter((step) => step.kind === "recall").map((step) => step.id) ?? [...new Set(asked.flatMap((one) => one.arm.recall!.answers.filter((answer) => !answer.extra).map((answer) => answer.step)))];
  const question = (id: string) => scenario?.recall.questions.find((one) => one.id === id);
  const mark = (outcome: keyof typeof RECALL): string => `<span class="wd-answer wd-answer-${outcome}">${RECALL[outcome]}</span>`;
  const one = (step: string): string => {
    const first = asked.flatMap((arm) => arm.arm.recall!.answers.filter((answer) => answer.step === step && !answer.extra))[0];
    const asks = question(first?.question ?? scenario?.steps.find((item) => item.id === step)?.question ?? "");
    const answers = asked.map((arm) => {
      const answer = arm.arm.recall!.answers.find((item) => item.step === step && !item.extra);
      if (!answer) return "";
      return `<tr><th scope="row" data-label="Setup">${armChip(arm.arm.id, arm.mark)}</th><td data-label="Score">${mark(answer.outcome)}<div class="hint">${answer.by === null ? "" : answer.by === "rule" ? "Scored by rule" : "Scored by hand"}</div></td>
        <td class="span-row wd-said" data-label="The answer">${answer.answer === null ? '<span class="unknown">No answer</span>' : `<q>${e(answer.answer)}</q>`}${answer.key ? `<div class="hint">Scored against: ${e(answer.key)}</div>` : ""}${answer.note ? `<div class="hint">${e(answer.note)}</div>` : ""}</td></tr>`;
    }).join("");
    const cells = asked.map((arm) => {
      const answer = arm.arm.recall!.answers.find((item) => item.step === step && !item.extra);
      return `<span class="wd-mini">${armChip(arm.arm.id, arm.mark)} ${answer ? mark(answer.outcome) : mark("not_asked")}</span>`;
    }).join(" ");
    // When it was asked, on the clock of the first setup that was sent it.
    const sent = asked.flatMap((arm) => arm.arm.steps.filter((item) => item.step === step && item.sent !== null).map((item) => item.sent!))[0];
    return `<details class="wd-question"><summary><span class="wd-q">${e(asks?.text ?? first?.question ?? step)}${sent ? ` <span class="hint">Asked at <time datetime="${e(sent)}">${e(clockOf(sent, run.clock.timezone))}</time></span>` : ""}</span> <span class="wd-minis">${cells}</span></summary>
      ${asks ? `<p class="hint">${asks.key.kind === "fixed" ? `The answer: ${e(asks.key.answer ?? "")}.` : e(asks.key.from_arm ?? "")} Where it lies: ${e(asks.key.where)}.${asks.control ? " A control: it lies where a compaction can still see it." : ""}</p>` : ""}
      <div class="scroll"><table class="facts stack-phone"><thead><tr><th>Setup</th><th>Score</th><th>The answer</th></tr></thead><tbody>${answers}</tbody></table></div></details>`;
  };
  const extras = asked.flatMap((arm) => arm.arm.recall!.answers.filter((answer) => answer.extra).map((answer) => ({ arm, answer })));
  const extraRows = extras.map(({ arm, answer }) => `<tr><th scope="row" data-label="Setup">${armChip(arm.arm.id, arm.mark)}</th><td data-label="Question">${e(question(answer.question)?.text ?? answer.question)}<div class="hint">Step <code>${e(answer.step)}</code></div></td>
    <td data-label="Score">${mark(answer.outcome)}<div class="hint">${answer.by === null ? "" : answer.by === "rule" ? "Scored by rule" : "Scored by hand"}</div></td>
    <td class="span-row wd-said" data-label="The answer">${answer.answer === null ? '<span class="unknown">No answer</span>' : `<q>${e(answer.answer)}</q>`}${answer.key ? `<div class="hint">Scored against: ${e(answer.key)}</div>` : ""}${answer.note ? `<div class="hint">${e(answer.note)}</div>` : ""}</td></tr>`).join("");
  return `<section><h2 id="recall">Recall: what each setup still remembered</h2>
    <p class="wd-intro">Questions asked from memory, without tools, about facts met earlier in the day. Each answer is right, wrong or declined. Two setups differ on recall only by two questions or more.</p>
    <div class="scroll"><table class="facts stack-phone"><thead><tr><th>Setup</th><th class="num">Right</th><th class="num">Wrong</th><th class="num">Declined</th><th class="num">Asked again after a compaction</th></tr></thead><tbody>${sums}</tbody></table></div>
    <h3>Every answer</h3>
    <div class="wd-questions">${steps.map(one).join("")}</div>
    ${extras.length ? `<details class="wd-fold"><summary>Asked again after a compaction: ${plural(extras.length, "answer")}</summary><div class="scroll"><table class="facts stack-phone"><thead><tr><th>Setup</th><th>Question</th><th>Score</th><th>The answer</th></tr></thead><tbody>${extraRows}</tbody></table></div></details>` : ""}
    <p class="hint wd-under">An answer is cut at 1,000 characters here; the raw files have it whole.</p>
  </section>`;
}

function provimuxSection(run: WorkdayRun, scenario: WorkdayScenario | null, drawn: readonly Drawn[]): string {
  const check = run.through_provimux;
  if (!check) return "";
  const chip = (id: string): string => { const one = drawn.find((item) => item.arm.id === id); return one ? armChip(id, one.mark) : `<b>${e(id)}</b>`; };
  const total = (id: string): string => { const usd = run.arms.find((arm) => arm.id === id)?.totals?.usd; return usd === undefined ? "" : ` ${money(usd)}`; };
  const row = (passes: boolean, title: string, text: string): string => `<li class="${passes ? "wd-pass" : "wd-fail"}"><span class="wd-check">${passes ? "Passes" : "Fails"}</span><div><strong>${title}</strong><p>${text}</p></div></li>`;
  const caveat = lifetimeCaveat(run);
  const colder = check.colder_breaks.map((id) => e(scenario?.breaks.find((item) => item.id === id)?.label ?? id));
  return `<section><h2 id="provimux">Through Provimux, no worse than direct</h2>
    <p class="wd-intro">The same setup twice: ${chip(check.against)} talks to the provider directly, ${chip(check.arm)} through the gateway. ${caveat && `${e(caveat)} `}Three checks, and one word for the three.</p>
    <div class="wd-holds ${check.holds ? "wd-pass" : "wd-fail"}">
      <p class="wd-word">${check.holds ? "Holds" : "Does not hold"}</p>
      <ol>
        ${row(check.within_margin, "The total", `${chip(check.arm)}${total(check.arm)} against ${chip(check.against)}${total(check.against)}: ${signed(check.usd, money(Math.abs(check.usd)))}, ${percent(check.pct)}. Passes if the cost through Provimux is at most ${share(run.noise.margin_pct)} above the direct cost.`)}
        ${row(check.colder_breaks.length === 0, "The breaks", check.colder_breaks.length === 0 ? "No break after which the gateway setup came back cold and the direct one warm." : `Cold through the gateway, warm directly, after ${plural(colder.length, "break")}: ${colder.join("; ")}.`)}
        ${row(check.unexplained_misses === 0, "The misses", check.unexplained_misses === 0 ? "No unexplained miss through the gateway." : `${exact(check.unexplained_misses)} unexplained ${check.unexplained_misses === 1 ? "miss" : "misses"} through the gateway: a miss inside the cache lifetime.`)}
      </ol>
    </div>
  </section>`;
}

function notRunSection(run: WorkdayRun): string {
  const arms = run.arms.filter((arm) => arm.status !== "ran");
  if (run.not_run.length === 0 && arms.length === 0) return `<section><h2 id="not-run">What did not run</h2><p class="note">Everything the run planned ran.</p></section>`;
  const quote = (text: string | null): string => (text ? `<blockquote class="wd-quote">${e(text)}</blockquote>` : "");
  const items = [
    ...run.not_run.map((item) => `<li><strong>${e(item.what)}</strong><p>${e(stop(item.reason))}</p>${quote(item.evidence)}</li>`),
    // An arm's own words are quoted unless a planned part above already quotes them.
    ...arms.filter((arm) => arm.reason !== null).map((arm) => `<li><strong>Arm ${e(arm.id)} (${e(arm.label)}): ${STATUS[arm.status].toLowerCase()}</strong><p>${e(stop(arm.reason ?? ""))}</p>${run.not_run.some((item) => item.evidence !== null && arm.evidence !== null && item.evidence.slice(0, 80) === arm.evidence.slice(0, 80)) ? "" : quote(arm.evidence)}</li>`),
  ];
  return `<section><h2 id="not-run">What did not run</h2><ul class="wd-list">${items.join("")}</ul><p class="hint wd-under">A run is never mended: no setup is run later and added, and no message is sent again. A second run is a new run.</p></section>`;
}

function caveatsSection(run: WorkdayRun): string {
  return `<section><h2 id="caveats">Before comparing this run with another</h2>${run.caveats.length ? `<ol class="wd-list wd-caveats">${run.caveats.map((item) => `<li id="caveat-${e(item.id)}"><p>${withCode(item.text)}</p></li>`).join("")}</ol>` : '<p class="note">The run has no caveat.</p>'}</section>`;
}

function setupSection(run: WorkdayRun, scenario: WorkdayScenario | null, drawn: readonly Drawn[], names: WorkdayNames): string {
  const zone = run.clock.timezone;
  const arms = drawn.map(({ arm, mark }) => {
    const intent = scenario?.arms.find((one) => one.id === arm.profile)?.intent;
    return `<tr><th scope="row" data-label="Setup">${armChip(arm.id, mark)} <span class="wd-label">${e(arm.label)}</span>${intent ? `<div class="hint">${e(intent)}</div>` : ""}${arm.variant_of ? `<div class="hint">A settings variant of ${e(arm.variant_of)}</div>` : ""}</th>
      <td data-label="Client and packages">${e(arm.client.name)} ${arm.client.version ? e(arm.client.version) : '<span class="unknown">version not recorded</span>'}${arm.packages.map((item) => `<div>${e(item.name)} ${e(item.version)}</div>`).join("")}</td>
      <td data-label="Reaches the provider">${arm.through === "provimux" ? "Through Provimux" : "Directly"}</td>
      <td class="span-row" data-label="Settings, beside the defaults"><code class="wd-json">${e(settingsText(arm.settings))}</code></td>
      <td data-label="Status">${STATUS[arm.status]}${arm.totals ? `<div class="hint">${exact(arm.totals.steps_sent)} messages sent, ${exact(arm.totals.steps_skipped)} skipped</div>` : ""}</td></tr>`;
  }).join("");
  const changed = drawn.flatMap(({ arm, mark }) => arm.settings_changed.map((item) => `<li>${armChip(arm.id, mark)} <time datetime="${e(item.at)}">${e(clockOf(item.at, zone))}</time>: ${e(stop(item.what))} <span class="hint">Why: ${e(stop(item.why))}</span></li>`));
  const sessions = drawn.flatMap(({ arm, mark }) => arm.sessions.map((session) => {
    const name = session.entry ? names.models.get(session.entry) : undefined;
    return `<tr><th scope="row" data-label="Setup">${armChip(arm.id, mark)}</th><td data-label="Session">${e(session.session)}</td>
      <td data-label="Model">${session.entry && name !== undefined ? `<a href="${e(entryHref(session.entry))}">${e(name)}</a>` : `<code>${e(session.model)}</code>`}</td>
      <td data-label="Asked of the cache">${session.cache_asked ? `<code>${e(session.cache_asked)}</code>` : "Nothing"}<div class="hint">${session.one_level ? "The same on every request" : "Not the same on every request"}</div></td>
      <td class="num" data-label="Cache lifetime">${or(session.lifetime_s, duration)}</td><td class="num" data-label="Window the client worked with">${or(session.window_tokens, exact)}</td>
      <td data-label="Cached tokens">${session.cached_reported ? "Reported" : "Not reported"}</td></tr>`;
  })).join("");
  const pins = run.pins.map((pin) => `<tr><th scope="row" data-label="Package"><code>${e(pin.name)}</code></th><td data-label="Version">${e(pin.version)}</td><td data-label="Kind">${pin.kind === "npm" ? "npm package" : pin.kind === "binary" ? "Released binary" : "Client"}</td>
    <td data-label="Used by">${pin.used_by.map(e).join(", ")}</td><td class="span-row" data-label="Integrity">${pin.integrity ? `<code class="wd-json">${e(pin.integrity)}</code>` : '<span class="unknown">None stated</span>'}</td></tr>`).join("");
  return `<section><h2 id="setups">The setups, their versions and settings</h2>
    <div class="scroll"><table class="facts stack-tablet wd-setups"><thead><tr><th>Setup</th><th>Client and packages</th><th>Reaches the provider</th><th>Settings, beside the defaults</th><th>Status</th></tr></thead><tbody>${arms}</tbody></table></div>
    ${changed.length ? `<h3>Settings changed during the day</h3><ul class="wd-list">${changed.join("")}</ul>` : ""}
    <details class="wd-fold"><summary>Sessions: model, cache and window per setup</summary><div class="scroll"><table class="facts stack-phone"><thead><tr><th>Setup</th><th>Session</th><th>Model</th><th>Asked of the cache</th><th class="num">Cache lifetime</th><th class="num">Window the client worked with</th><th>Cached tokens</th></tr></thead><tbody>${sessions}</tbody></table></div></details>
    ${pins ? `<details class="wd-fold"><summary>The pinned versions: ${plural(run.pins.length, "package")}</summary><div class="scroll"><table class="facts stack-phone"><thead><tr><th>Package</th><th>Version</th><th>Kind</th><th>Used by</th><th>Integrity</th></tr></thead><tbody>${pins}</tbody></table></div></details>` : ""}
  </section>`;
}

function pricesSection(run: WorkdayRun, names: WorkdayNames): string {
  const { prices } = run;
  const charge = (item: { meter: string; lifetime_s: number | null }): string => `${METER[item.meter] ?? item.meter}${item.lifetime_s === null ? "" : `, ${duration(item.lifetime_s)}`}`;
  const entries = prices.entries.map((entry) => {
    const name = names.models.get(entry.ref);
    const rows = entry.rates.map((item) => `<tr><th scope="row" data-label="Charge">${charge(item)}</th><td class="num" data-label="Per million tokens">${rate(item.usd_per_million)}</td>${entry.tiers.map((tier) => {
      const over = tier.rates.find((one) => one.meter === item.meter && one.lifetime_s === item.lifetime_s);
      return `<td class="num" data-label="Above ${exact(tier.input_tokens_above)} input tokens">${over ? rate(over.usd_per_million) : '<span class="hint">As below it</span>'}</td>`;
    }).join("")}</tr>`).join("");
    const more = [
      entry.billing === "reference" ? `A reference price: the API list price of ${e(entry.price_from ?? "another entry")}, never what the plan costs.` : "",
      `Safe cache lifetime on the day: short ${or(entry.cache_short_s, duration)}, long ${or(entry.cache_long_s, duration)}.`,
      entry.next_change ? `A price change was scheduled for ${e(entry.next_change.at.slice(0, 16).replace("T", " "))} UTC.` : "",
      entry.introductory ? `An introductory price was in effect until ${e(dayText(entry.introductory.list_from))}.` : "",
      entry.service_tiers.length ? `Service tiers with a price of their own: ${entry.service_tiers.map((tier) => e(tier.value)).join(", ")}.` : "",
      entry.retention ? `Cache retention options: ${entry.retention.options.map((option) => `${e(option.value)}${option.retention_s === null ? "" : ` (${duration(option.retention_s)})`}`).join(", ")}${entry.retention.default ? `; default ${e(entry.retention.default)}` : ""}.` : "",
    ].filter(Boolean).join(" ");
    return `<h3>${name !== undefined ? `<a href="${e(entryHref(entry.ref))}">${e(name)}</a>` : `<code>${e(entry.ref)}</code>`}</h3>
      <div class="scroll"><table class="facts stack-phone wd-rates"><thead><tr><th>Charge</th><th class="num">Per million tokens</th>${entry.tiers.map((tier) => `<th class="num">Above ${exact(tier.input_tokens_above)} input tokens</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div><p class="hint wd-under">${more}</p>`;
  }).join("");
  const sourceLink = /\/api\/v[12]\//.test(prices.source)
    ? `providers.dev's API (<code>${e(prices.source)}</code>)`
    : `<a href="${e(prices.source)}">providers.dev's API</a>`;
  return `<section><h2 id="prices">The prices used</h2>
    <p class="wd-intro">List prices read from ${sourceLink} at ${e(clockOf(prices.read_at, run.clock.timezone))} on the day, dataset <code>${e(prices.dataset_version)}</code>, and kept with the run: its dollars are never worked out again from later prices.${prices.reader ? ` Each request was priced by ${e(prices.reader.package)} ${e(prices.reader.version)}.` : ""}</p>
    ${entries}
  </section>`;
}

function rawSection(run: WorkdayRun, drawn: readonly Drawn[]): string {
  const files = drawn.filter((one) => one.arm.files.length > 0).map(({ arm, mark }) => `<li>${armChip(arm.id, mark)} ${arm.files.map((file) => `<code>${e(file)}</code>`).join(" ")}</li>`).join("");
  return `<section><h2 id="raw">The raw data</h2>
    <ul class="wd-list wd-raw">
      <li><a href="${e(run.raw.url)}" rel="noopener">The run's folder in groundtruth</a> <span class="hint"><code>${e(run.raw.folder)}</code>: every request's cache fields and usage, every step, the settings, the notes.</span></li>
      <li><a href="${e(WORKDAY_FILES.run(encodeURIComponent(run.id)))}">This run's record, as JSON</a> <span class="hint">Everything on this page, from the published benchmark JSON.</span></li>
      <li><a href="${e(WORKDAY_FILES.scenario(run.scenario.version))}">Scenario ${e(run.scenario.version)}, as JSON</a> <span class="hint">Every message, break, question and key. Its sha256: <code class="wd-json">${e(run.scenario.sha256)}</code></span></li>
    </ul>
    ${files ? `<details class="wd-fold"><summary>The files of each setup, in the run's folder</summary><ul class="wd-list wd-files">${files}</ul></details>` : ""}
  </section>`;
}

/** A run's page: the setups' totals, the day's timeline, the breaks, the misses, recall, the Provimux checks, what did not run, the caveats, the setups, the prices and the raw data. */
export function workdayRunHtml(record: WorkdayRun, scenario: WorkdayScenario | null, names: WorkdayNames): string {
  const run = { ...record, arms: named(record.arms) };
  const mark = marksOf(scenario?.arms ?? run.arms.map((arm) => ({ id: arm.profile, variant_of: null })));
  const drawn = drawnArms(run, scenario, mark);
  const baseline = scenario?.arms.find((arm) => arm.baseline)?.id ?? null;
  const model = modelName(names, run.route.provider, run.models.main);
  const side = modelName(names, run.route.provider, run.models.side);
  const zone = run.clock.timezone;
  const facts = [
    `<span>${KIND[run.kind]}</span>`,
    `<span>Scenario <a href="${WORKDAY_METHOD}#scenario-${e(run.scenario.version.replace(".", "-"))}">${e(run.scenario.version)}</a></span>`,
    `<span>${e(providerName(names, run.route.provider))}, ${ROUTE_KIND[run.route.kind]}${run.route.plan ? ` (${e(run.route.plan)})` : ""}</span>`,
    `<span>Side session on ${e(side.text)}</span>`,
    run.clock.first_request && run.clock.last_request ? `<span>${e(clockOf(run.clock.first_request, zone))} to ${e(clockOf(run.clock.last_request, zone))}, ${e(zone)}</span>` : `<span>Started ${e(run.clock.start)}, ${e(zone)}</span>`,
    `<span>Thinking: ${e(run.thinking)}</span>`,
  ].join("");
  const warnings = [
    run.counts ? "" : "<strong>This run is in no comparison.</strong> It is listed, and nothing is compared with it.",
    run.caveats.length ? `<a href="#caveats">${plural(run.caveats.length, "caveat")}</a> to read before comparing this run with another.` : "",
    run.not_run.length ? `<a href="#not-run">${exact(run.not_run.length)} planned ${run.not_run.length === 1 ? "part" : "parts"} did not run.</a>` : "",
  ].filter(Boolean);
  return `<header class="wd-head">
    <p class="crumbs"><a href="${WORKDAY}">The working-day benchmark</a> / <a href="${WORKDAY_RUNS}">All runs</a> / Run</p>
    <h1>${e(model.text)}, <time datetime="${e(run.date)}">${e(dayText(run.date))}</time></h1>
    <p class="lead">One scripted working day, run in ${plural(run.arms.filter((arm) => arm.status !== "not_run").length, "setup")} side by side on one clock and one credential.${model.href ? ` The model: <a href="${e(model.href)}">${e(model.text)}</a>.` : ""}</p>
    <p class="facts-line">${facts}</p>
    ${warnings.length ? `<p class="note wd-warn">${warnings.join(" ")}</p>` : ""}
  </header>
  ${totalsSection(run, drawn, baseline)}
  ${timelineSection(run, scenario, drawn)}
  ${breaksSection(scenario, drawn)}
  ${missesSection(run, scenario, drawn)}
  ${eventsSection(run, drawn)}
  ${recallSection(run, scenario, drawn)}
  ${provimuxSection(run, scenario, drawn)}
  ${notRunSection(run)}
  ${caveatsSection(run)}
  ${setupSection(run, scenario, drawn, names)}
  ${pricesSection(run, names)}
  ${rawSection(run, drawn)}`;
}

// ---- the methodology

/** A scenario as published: its clock, work, breaks, arms, questions and messages. */
function scenarioHtml(scenario: WorkdayScenario): string {
  const mark = marksOf(scenario.arms);
  const breaks = scenario.breaks.map((item, at) => `<tr><th scope="row" data-label="Break"><span class="wd-n" aria-hidden="true">${at + 1}</span> ${e(item.label)}</th><td class="num" data-label="Planned">${minutesText(item.planned_min)}</td><td data-label="Session">${e(item.session)}</td><td data-label="Between the steps"><code>${e(item.after_step)}</code> and <code>${e(item.before_step)}</code></td></tr>`).join("");
  const arms = named(scenario.arms).map((arm) => `<tr><th scope="row" data-label="Arm">${armChip(arm.id, mark(arm.id, arm.through))} <span class="wd-label">${e(arm.label)}</span>${arm.baseline ? '<div class="hint">The baseline</div>' : ""}${arm.variant_of ? `<div class="hint">A settings variant of ${e(arm.variant_of)}</div>` : ""}</th>
    <td data-label="Installs">${arm.client === "pi" ? "Pi" : "The vendor's own client"}${arm.packages.map((name) => `<div><code class="wd-package">${e(name)}</code></div>`).join("")}</td>
    <td data-label="Reaches the provider">${arm.through === "provimux" ? "Through Provimux" : "Directly"}</td>
    <td class="span-row" data-label="What it is for">${e(arm.intent)}${arm.tests ? `<div class="hint">${e(arm.tests)}</div>` : ""}</td>
    <td class="span-row" data-label="Settings, beside the defaults">${Object.keys(arm.settings).length ? `<code class="wd-json">${e(settingsText(arm.settings))}</code>` : "Nothing changed"}</td></tr>`).join("");
  const questions = scenario.recall.questions.map((item) => `<tr><th scope="row" data-label="Question">${e(item.text)}${item.control ? '<div class="hint">A control</div>' : ""}${scenario.recall.after_compaction.includes(item.id) ? '<div class="hint">Asked again after a compaction</div>' : ""}</th>
    <td data-label="Scored">${item.key.kind === "fixed" ? `By rule, against: ${e(item.key.answer ?? "")}` : `By hand. ${e(item.key.from_arm ?? "")}`}</td><td class="span-row" data-label="Where the answer lies">${e(item.key.where)}</td></tr>`).join("");
  const steps = scenario.steps.map((step) => `<tr><th scope="row" data-label="Step"><code>${e(step.id)}</code></th><td class="num" data-label="At, from the first">${minutesText(step.at_min)}</td><td data-label="Session">${e(step.session)}</td>
    <td class="span-row" data-label="The message">${step.kind === "compact" ? "<em>The client's own compact command, no message.</em>" : e(step.text ?? "")}</td></tr>`).join("");
  const id = `scenario-${scenario.version.replace(".", "-")}`;
  return `<section class="wd-scenario"><h3 id="${e(id)}">Scenario ${e(scenario.version)}: ${e(scenario.title)}</h3>
    <dl class="wd-facts">
      <div><dt>The work</dt><dd>${e(scenario.work.task)}</dd></div>
      <div><dt>The repository</dt><dd><a href="${e(scenario.work.repository)}" rel="noopener">${e(scenario.work.repository.replace(/^https:\/\//, ""))}</a> at <code>${e(scenario.work.commit.slice(0, 7))}</code>, prepared with ${scenario.work.prepare.map((command) => `<code>${e(command)}</code>`).join(", ")}</dd></div>
      <div><dt>The clock</dt><dd>${e(scenario.clock.timezone)}. Starts between ${e(scenario.clock.earliest_start)} and ${e(scenario.clock.latest_start)}, by default at ${e(scenario.clock.default_start)}. The last message is ${minutesText(scenario.clock.last_step_min)} after the first; nothing is sent after ${minutesText(scenario.clock.end_min)}.</dd></div>
      <div><dt>The sessions</dt><dd>${scenario.sessions.map((one) => `<strong>${e(one.id)}</strong>: ${e(one.note)}`).join(" ")}</dd></div>
      <div><dt>Thinking and compaction</dt><dd>Thinking level ${e(scenario.thinking)}. An arm that compacts when full does so at ${exact(scenario.compact_at_tokens)} tokens of context.</dd></div>
      <div><dt>First run</dt><dd><time datetime="${e(scenario.first_run)}">${e(dayText(scenario.first_run))}</time></dd></div>
    </dl>
    <h4>The breaks</h4><div class="scroll"><table class="facts stack-phone"><thead><tr><th>Break</th><th class="num">Planned</th><th>Session</th><th>Between the steps</th></tr></thead><tbody>${breaks}</tbody></table></div>
    <h4>The arms</h4><div class="scroll"><table class="facts stack-tablet"><thead><tr><th>Arm</th><th>Installs</th><th>Reaches the provider</th><th>What it is for</th><th>Settings, beside the defaults</th></tr></thead><tbody>${arms}</tbody></table></div>
    <h4>The recall questions</h4><div class="scroll"><table class="facts stack-phone"><thead><tr><th>Question</th><th>Scored</th><th>Where the answer lies</th></tr></thead><tbody>${questions}</tbody></table></div>
    <details class="wd-fold"><summary>The day's ${exact(scenario.steps.length)} steps, each message whole</summary><div class="scroll"><table class="facts stack-phone wd-steps"><thead><tr><th>Step</th><th class="num">At, from the first</th><th>Session</th><th>The message</th></tr></thead><tbody>${steps}</tbody></table></div></details>
    <p class="hint wd-under"><a href="${e(WORKDAY_FILES.scenario(scenario.version))}">Scenario ${e(scenario.version)} as JSON</a>: the same, with each question's accepted answers.</p>
  </section>`;
}

const runLinks = (ids: readonly string[], words: (id: string) => string): string => ids.map((id) => `<a href="${e(workdayRunHref(id))}">${e(words(id))}</a>`).join(", ");

/** The margin in force per scenario major, and the calibration runs it rests on. */
function marginHtml({ noise }: WorkdayBenchmark): string {
  if (noise.length === 0) return '<p class="note">No margin is published yet: no scenario has a run.</p>';
  const rows = noise.map((item) => `<tr><th scope="row" data-label="Scenario">${exact(item.scenario_major)}.x</th><td class="num" data-label="Margin in force">${share(item.margin_pct)}</td>
    <td data-label="Rests on">${item.basis === "calibration" ? `Calibration: ${runLinks(item.calibration_runs, (id) => id)}${item.arms === null ? "" : `, ${plural(item.arms, "identical arm")}`}` : "Provisional: no calibration run yet"}</td>
    <td class="num" data-label="Spread of identical arms">${item.spread_pct === null ? '<span class="unknown">Not measured yet</span>' : share(item.spread_pct)}</td></tr>`).join("");
  return `<div class="scroll"><table class="facts stack-phone"><thead><tr><th>Scenario</th><th class="num">Margin in force</th><th>Rests on</th><th class="num">Spread of identical arms</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

/** The standing differences: those that two runs or more have shown. */
function standingHtml({ standing, index, scenarios }: WorkdayBenchmark, names: WorkdayNames): string {
  if (standing.length === 0) return '<p class="note"><strong>No difference stands yet.</strong> Until two runs agree, each run speaks for one day.</p>';
  const rows = standing.map((item) => {
    const row = index.find((one) => one.route === item.route && one.model === item.model);
    const model = modelName(names, row?.provider ?? "", item.model);
    const mark = marksOf(scenarios.find((scenario) => scenario.version === index.find((one) => item.runs.includes(one.run))?.scenario)?.arms ?? []);
    return `<tr><th scope="row" data-label="Model and route">${model.href ? `<a href="${e(model.href)}">${e(model.text)}</a>` : e(model.text)} <span class="hint">${e(item.route)}</span></th>
      <td data-label="Setup">${armChip(item.arm, mark(item.arm))} against ${armChip(item.against, mark(item.against))}</td>
      <td data-label="Difference"><span class="wd-verdict wd-${item.verdict}">${VERDICT[item.verdict]}</span> <span class="wd-pct">${percent(item.pct_low)} to ${percent(item.pct_high)}</span></td>
      <td data-label="Runs">${runLinks(item.runs, (id) => id.slice(0, 10))}</td>
      <td data-label="Scenario">${exact(item.scenario_major)}.x</td></tr>`;
  }).join("");
  return `<div class="scroll"><table class="facts stack-phone"><thead><tr><th>Model and route</th><th>Setup</th><th>Difference</th><th>Runs</th><th>Scenario</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

/** The methodology's document, with what it prints of the API where its text names a slot (`<div data-workday="margin"></div>`). */
export function fillWorkdaySlots(document: Documentation, benchmark: WorkdayBenchmark, scenarios: readonly WorkdayScenario[], names: WorkdayNames): Documentation {
  const slots: Readonly<Record<string, string>> = {
    margin: marginHtml(benchmark),
    standing: standingHtml(benchmark, names),
    scenarios: scenarios.length ? scenarios.map(scenarioHtml).join("") : '<p class="note">No scenario is published yet.</p>',
  };
  return { ...document, body_html: document.body_html.replace(/<div data-workday="([a-z]+)"><\/div>/g, (slot, name: string) => (name in slots ? `<div data-workday="${name}">${slots[name]}</div>` : slot)) };
}

/** The methodology's page: the document, under the benchmark's own crumbs. */
export function workdayMethodHtml(document: Documentation): string {
  const links = document.toc.map((item) => `<a href="#${e(item.id)}">${e(item.label)}</a>`).join("");
  return `<div class="grid gap-10 lg:grid-cols-[13rem_minmax(0,1fr)]"><aside class="hidden lg:block"><nav class="toc" aria-label="On this page"><p>On this page</p>${links}</nav></aside><article class="min-w-0 wd-method"><header class="prose"><p class="crumbs"><a href="${WORKDAY}">The working-day benchmark</a> / Methodology</p><h1>${e(document.title)}</h1><p class="lead !mt-3">${e(document.lead)}</p></header><nav class="toc toc-inline lg:hidden" aria-label="On this page"><p>On this page</p>${links}</nav>${document.body_html}</article></div>`;
}
