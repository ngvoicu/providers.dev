// What the working-day benchmark's own page says of a day (src/core/workday-day.ts, workday-timeline.ts and
// workday-page.ts): of run 1 as groundtruth published it, four setups on GPT-6.2 Astra (tests/fixtures/workday.json), and
// of a made-up day on Claude, three setups with the refreshes that Pi sends by itself (tests/workday-claude.ts), once
// with those refreshes named in the record and once not. Its sums are held to the record's own totals, and its words to
// its markdown version, its drawing and its readout. What it says beside the result through Provimux is held to what a
// run's page and the list of all runs say there.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { htmlToMarkdown } from "../src/core/markdown.ts";
import { MARK } from "../src/core/page-shell.ts";
import { renderPage, type BuiltPage, type PageData } from "../src/core/pages.ts";
import { cents, minutesText, readDay, remainder, sentUsd, sum, type Day, type Setup } from "../src/core/workday-day.ts";
import { newestRun, readout, workdayHtml } from "../src/core/workday-page.ts";
import { describe as inWords, timelineHtml } from "../src/core/workday-timeline.ts";
import { WORKDAY, WORKDAY_METHOD, WORKDAY_RUNS, workdayRunHref, workdayRunHtml, type WorkdayNames } from "../src/core/workday-view.ts";
import { workdayPublication, WorkdayRunSchema, type WorkdayBenchmark, type WorkdayFile, type WorkdayRun } from "../src/core/workday.ts";
import { ROOT } from "./helpers.ts";
import { difference, htmlText, markdownText } from "./page-text.ts";
import { claudeDay } from "./workday-claude.ts";

const published = JSON.parse(readFileSync(join(ROOT, "tests", "fixtures", "workday.json"), "utf8")) as WorkdayFile;
const scenario = published.scenarios[0]!;
const names: WorkdayNames = {
  models: new Map([["openai/gpt-6.2-astra", "GPT-6.2 Astra"], ["openai/gpt-6.2-sol", "GPT-6.2 Sol"], ["claude-subscription/claude-opus-5-6", "Claude Opus 5.6"], ["claude-subscription/claude-sonnet-5-6", "Claude Sonnet 5.6"]]),
  providers: new Map([["openai", "OpenAI"], ["claude-subscription", "Claude subscription"]]),
};
const read = (run: WorkdayRun): Day => readDay(run, scenario, { main: "the main model", side: "the side model" });
const pageOf = (run: WorkdayRun): string => workdayHtml({ run, scenario }, names, 1);
/** A drawing without another one inside it: the breaks' pictures stand inside the day's. */
const DRAWING = /<svg\b(?:(?!<svg\b)[\s\S])*?<\/svg>/g;
/** What a reader reads of some HTML: its words, without the drawings and the script's data. */
const words = (html: string): string => html.replace(DRAWING, "").replace(DRAWING, "").replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").replace(/ ([.,])/g, "$1").trim();
const section = (html: string, from: string, to: string): string => html.slice(html.indexOf(`id="${from}"`), html.indexOf(`id="${to}"`));
const count = (html: string, piece: string): number => html.split(piece).length - 1;
/** What a setup's day cost by its messages, by what it sent by itself before, while and after they ran, and by its second session. */
function accounted(setup: Setup): number {
  const costs = setup.costs.flatMap((cost) => cost ?? []), pauses = setup.pauses.flatMap((pause) => pause ?? []);
  return sum(costs, (cost) => cost.usd + sentUsd(cost.during)) + sum(pauses, (pause) => sentUsd(pause.sent)) + sentUsd(setup.after) + setup.side;
}
/** The day's two layouts. */
const drawingsOf = (day: Day): string[] => timelineHtml(day).split(/(?=<svg class="wt-(?:wide|tall)")/);
/** Where the marks of one class lie along the day: from left to right in the wide layout, from top to bottom in the tall one. */
function along(drawing: string, mark: string): { from: number; to: number }[] {
  const [at, size] = drawing.startsWith('<svg class="wt-wide"') ? ["x", "width"] : ["y", "height"];
  return [...drawing.matchAll(new RegExp(`<rect class="${mark}"[^>]*? ${at}="([^"]+)"[^>]*? ${size}="([^"]+)"`, "g"))].map((match) => ({ from: Number(match[1]), to: Number(match[1]) + Number(match[2]) }));
}
/** In both layouts each message has an area for the pointer: wider than a bar, right after the area before it, and over a bar of its own. */
function expectAreas(day: Day): void {
  // The bars stand setup by setup, and in the messages' order in each.
  const owners = day.setups.flatMap((setup) => setup.costs.flatMap((cost, m) => (cost && cost.normal > 0 ? [m] : [])));
  for (const drawing of drawingsOf(day)) {
    const areas = along(drawing, "wt-area"), bars = along(drawing, "wt-normal").slice(1);
    expect([areas.length, bars.length]).toEqual([day.messages.length, owners.length]);
    const thick = bars[0]!.to - bars[0]!.from;
    for (const [m, area] of areas.entries()) {
      const what = `${day.messages[m]!.steps[0]}, ${drawing.slice(12, 19)}`;
      expect(area.to - area.from, what).toBeGreaterThan(thick);
      if (m > 0) expect(Math.abs(area.from - areas[m - 1]!.to), what).toBeLessThan(0.11);
      expect(bars.some((bar, b) => owners[b] === m && bar.from > area.from - 0.11 && bar.to < area.to + 0.11), what).toBe(true);
    }
  }
}
/** Words of a drawing, or the line that leads from them to a bar: where they stand, by the width and height that a letter takes at most. */
interface Box { words: string; left: number; right: number; top: number; bottom: number }
function wordsIn(drawing: string): Box[] {
  return [...drawing.matchAll(/<text x="([^"]+)" y="([^"]+)"(?: class="[^"]*")?(?: text-anchor="([^"]+)")?>(.*?)<\/text>/g)].map(([, x, y, anchor, inner]) => {
    const words = inner!.replace(/<[^>]+>/g, ""), width = words.length * 6.6, left = Number(x) - (anchor === "end" ? width : anchor === "middle" ? width / 2 : 0);
    return { words, left, right: left + width, top: Number(y) - 10, bottom: Number(y) + 3 };
  });
}
const leadersIn = (drawing: string): Box[] => [...drawing.matchAll(/class="wt-leader" d="M([\d.]+) ([\d.]+)V([\d.]+)"/g)].map(([, x, top, bottom]) => ({ words: "a line", left: Number(x) - 0.5, right: Number(x) + 0.5, top: Number(top), bottom: Number(bottom) }));
const touch = (one: Box, other: Box): boolean => one.left < other.right && other.left < one.right && one.top < other.bottom && other.top < one.bottom;
/** The steps, or the breaks, after which a setup's cache was gone. */
const lostSteps = (day: Day, setup: Setup): string[] => day.messages.flatMap((message) => (message.pause && setup.pauses[day.pauses.indexOf(message.pause)]?.lost ? [message.steps[0]!] : []));

const RUN_1 = published.runs[0]!;
const named = claudeDay(scenario, { named: true }), unnamed = claudeDay(scenario, { named: false });
/** The made-up day with something else in the record of one setup, or of the run. */
function change(id: string, edit: (arm: WorkdayRun["arms"][number], run: WorkdayRun) => void): WorkdayRun {
  const run = structuredClone(named.run);
  edit(run.arms.find((arm) => arm.id === id)!, run);
  return run;
}
/** Run 1's row of the index, as another run's. */
const row = (run: string, more: Partial<WorkdayBenchmark["index"][number]> = {}): WorkdayBenchmark["index"][number] => ({ ...published.index[0]!, run, ...more });
/** What each page says beside the result through Provimux where the cache does not live as long in both setups. */
const CAVEAT = "The two setups also differ in how long the cache lives";
/** A minute of the made-up day as its record writes it. */
const at = (minute: number): string => new Date(Date.parse(named.run.arms[0]!.steps[0]!.sent!) + minute * 60_000).toISOString();
const DAYS = [
  // The record's own word for each break: a miss, or for a conversation compacted in the break and then left alone, a rewrite.
  { what: "run 1, four setups on GPT", run: RUN_1, lost: { A: ["b4-01", "b6-01"], N: ["b4-01", "b6-01"], K: [], KP: ["b4-01", "b6-01", "r-end-1"] } as Record<string, string[]> },
  { what: "a made-up day on Claude", ...named },
  { what: "the same day, with Pi's refreshes not named in the record", ...unnamed },
];

describe.each(DAYS)("the page of $what", ({ run, lost }) => {
  const day = read(run), html = pageOf(run), arms = run.arms.filter((arm) => arm.totals !== null);

  it("accounts for every dollar of the record's totals, by message, by pause and by kind", () => {
    expect(day.setups.map((setup) => setup.id)).toEqual(arms.map((arm) => arm.id));
    for (const [i, setup] of day.setups.entries()) {
      for (const cost of setup.costs.flatMap((cost) => cost ?? [])) {
        expect(cost.normal + cost.extra).toBeCloseTo(cost.usd, 6);
        expect(Math.min(cost.normal, cost.extra)).toBeGreaterThanOrEqual(0);
      }
      expect(accounted(setup), setup.id).toBeCloseTo(arms[i]!.totals!.usd, 4);
      expect(sum(Object.values(setup.parts), (part) => part), setup.id).toBeCloseTo(arms[i]!.totals!.usd, 6);
      expect(Math.min(...Object.values(setup.parts)), setup.id).toBeGreaterThanOrEqual(0);
    }
    // Default Pi's losses are the record's, those of the second session too.
    expect(day.setups[0]!.parts.extra).toBeCloseTo(arms[0]!.totals!.miss_usd, 6);
  });

  it("finds each pause that a cache did not last, and since when it was gone", () => {
    expect(day.pauses.length).toBe(43);
    expect(sum(day.pauses, (pause) => pause.min)).toBe(scenario.clock.last_step_min);
    for (const setup of day.setups) {
      expect(lostSteps(day, setup), setup.id).toEqual(lost[setup.id]);
      for (const loss of setup.pauses.flatMap((pause) => pause?.lost ?? [])) if (loss.expired) expect(loss.to - loss.from, setup.id).toBeCloseTo(loss.idle - setup.lifetime!, 1);
    }
  });

  it("prints for each setup parts that add up to its printed total, to the cent, beside its versions", () => {
    const rows = [...section(html, "cost", "limits").matchAll(/<tr><th scope="row">([\s\S]*?)<\/tr>/g)].map((match) => match[1]!);
    expect(rows.length).toBe(day.setups.length);
    for (const [i, row] of rows.entries()) {
      const setup = day.setups[i]!, total = Number(/wt-day[^>]*>\$([\d.]+)/.exec(row)![1]);
      const parts = [...row.matchAll(/<\/i>\$([\d.]+) /g)].map((match) => Math.round(Number(match[1]) * 100));
      expect(row.startsWith(setup.name)).toBe(true);
      expect(total, setup.id).toBe(Number(arms[i]!.totals!.usd.toFixed(2)));
      expect(sum(parts, (part) => part), setup.id).toBe(Math.round(total * 100));
      for (const pin of run.pins.filter((pin) => pin.used_by.includes(setup.id))) expect(row, pin.name).toContain(pin.version);
      expect(words(row)).toContain(`${arms[i]!.recall!.right} of ${arms[i]!.recall!.asked} right`);
    }
  });

  it("says in its markdown version what it says as a page", () => {
    expect(difference(htmlText(html), markdownText(htmlToMarkdown(html, { base: `https://providers.dev${WORKDAY}` })))).toBeNull();
  });

  it("draws every message, every lost cache and every refresh in both layouts, and names them", () => {
    const drawings = drawingsOf(day);
    expect(drawings.length).toBe(2);
    const { title, desc } = inWords(day);
    const key = { normal: 1, extra: 1, live: 2, gone: 1 };
    for (const drawing of drawings) {
      const costs = day.setups.flatMap((setup) => setup.costs.flatMap((cost) => cost ?? []));
      const extras = day.setups.filter((setup) => setup.parts.extra >= 0.005).length;
      expect(count(drawing, 'class="wt-area"')).toBe(day.messages.length);
      expect(count(drawing, 'class="wt-normal"') - key.normal).toBe(costs.filter((cost) => cost.normal > 0).length);
      expect(count(drawing, 'class="wt-extra"') - key.extra - extras).toBe(costs.filter((cost) => cost.extra > 0).length);
      expect(count(drawing, 'class="wt-live"') - key.live).toBe(day.setups.length);
      expect(count(drawing, 'class="wt-gone"') - key.gone).toBe(sum(day.setups, (setup) => setup.gone.length));
      const ticks = [...drawing.matchAll(/class="wt-refresh" d="([^"]*)"/g)].map((match) => count(match[1]!, "M"));
      expect(ticks).toEqual(expect.arrayContaining(day.setups.flatMap((setup) => setup.refreshes.length || [])));
      for (const setup of day.setups) for (const text of [cents(setup.usd), `$0`]) expect(drawing, setup.id).toContain(`>${text}</text>`);
      expect(drawing).toContain(`${title}</title>`);
      expect(drawing).toContain(`${desc.replace(/'/g, "&#39;")}</desc>`);
      expect(drawing).not.toMatch(/NaN|Infinity|undefined|null/);
    }
    expectAreas(day);
    for (const setup of day.setups) expect(desc).toContain(`${setup.name}: `);
    // The two are on one page: an id is there once, and each name and description is found.
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]!);
    expect(new Set(ids).size).toBe(ids.length);
    for (const match of html.matchAll(/aria-(?:labelledby|describedby)="([^"]+)"/g)) expect(ids).toContain(match[1]);
  });

  it("has for the readout each message's cost in each setup, in parts that add up", () => {
    const data = JSON.parse(/<script type="application\/json">([\s\S]*?)<\/script>/.exec(html)![1]!) as ReturnType<typeof readout>;
    expect(data).toEqual(readout(readDay(run, scenario, { main: "", side: "" })));
    expect(data.setups).toEqual(day.setups.map((setup) => setup.name));
    expect(data.messages.length).toBe(day.messages.length);
    for (const [m, message] of data.messages.entries()) for (const [s, cost] of message.costs.entries()) {
      const record = day.setups[s]!.costs[m];
      expect(cost === null).toBe(record === null);
      if (!cost || !record) continue;
      const [usd, normal, extra] = cost.map((cell) => (cell === "none" ? 0 : Math.round(Number(cell.replace("$", "")) * 100))) as [number, number, number];
      expect([usd, normal + extra], message.what).toEqual([Math.round(Number(record.usd.toFixed(2)) * 100), usd]);
    }
  });

  it("leads to the run, to all runs and to the methodology, and calls no setup by the record's label", () => {
    for (const href of [workdayRunHref(run.id), WORKDAY_RUNS, WORKDAY_METHOD]) expect(html, href).toContain(`href="${href}"`);
    expect(html).not.toMatch(/Pi alone|Pi with /);
    for (const section of ["breaks", "messages", "pauses", "cost", "limits", "more"]) expect(html, section).toContain(`id="${section}"`);
  });
});

describe("what the page says of run 1", () => {
  const html = pageOf(RUN_1), text = words(html);

  it("starts from its costs and from why default Pi paid more", () => {
    expect(text).toContain("On GPT-6.2 Astra, the same working day with Pi, a coding agent, cost $12.74 in its default setup, $8.59 with pi-cached-compaction, $7.39 with pi-cache-keeper and $8.91 with pi-cache-keeper through Provimux.");
    expect(text).toContain("from a script written in advance; part of the difference is that default Pi paid for the whole conversation again after 2 of the 43 pauses, once its 30-minute cache had run out. Another part is that default Pi never compacted the conversation, which grew to 165k tokens.");
    expect(text).toContain("1 Dec 2026, 11:00 to 20:10");
  });

  it("has the pauses' costs in the setups' order", () => {
    const cells = (head: string): string[] => [...new RegExp(`${head}(?:<div[^>]*>[^<]*</div>)?</th>([\\s\\S]*?)</tr>`).exec(html)![1]!.matchAll(/>(\$[\d.]+)/g)].map((match) => match[1]!);
    expect(cells("Lunch")).toEqual(["$1.43", "$0.12", "$0.07", "$0.42"]);
    expect(cells("Call with a client")).toEqual(["$1.48", "$0.37", "$0.02", "$0.50"]);
    expect(cells("The main session together")).toEqual(["$2.91", "$0.50", "$0.25", "$1.57"]);
    // Lost with minutes to spare: no time is claimed for it.
    expect(text).toContain("$0.53 gone for no known reason");
    // No pause without a name is longer than this day's caches live.
    expect(html).not.toContain("ordinary gaps");
  });

  it("says what kept each cache, what was not run and what is not told apart", () => {
    expect(text).toContain("Pi sends refreshes by itself only on Claude, so on GPT-6.2 Astra default Pi sent none.");
    expect(text).toContain("Through Provimux the day cost 20.5% more than with pi-cache-keeper alone, which is more than the 10% by which two runs of one setup may differ.");
    expect(text).toContain("Planned as well, but not run: the vendor's own client ( why ).");
    expect(text).toContain("That Claude would show the same.");
    expect(text).toContain("In the Claude run on 23 December 2026, Pi stopped refreshing about 27 minutes into both lunch and the client call.");
    expect(text).not.toContain("the difference there may be smaller");
    expect(text).not.toContain("What a subscription costs.");
    // Pi's long setting gives GPT-6.2 Astra the 30 minutes that it has anyway.
    expect(text).not.toContain("Pi can also ask for");
  });
});

describe("what the page says of a day on Claude", () => {
  const html = pageOf(named.run), text = words(html);
  const [plain, keeper, through] = read(named.run).setups as [Setup, Setup, Setup];

  it("shows Pi's own refreshes as Pi's, and starts from why default Pi paid more", () => {
    expect([plain, keeper, through].map((setup) => setup.name)).toEqual(["Pi (default)", "Pi + pi-cache-keeper", "Pi + pi-cache-keeper, through Provimux"]);
    expect(text).toContain(`On Claude Opus 5.6, the same working day with Pi, a coding agent, cost ${cents(plain.usd)} in its default setup, ${cents(keeper.usd)} with pi-cache-keeper and ${cents(through.usd)} with pi-cache-keeper through Provimux.`);
    expect(text).toContain(`most of the difference is that default Pi paid for the whole conversation again after ${named.lost.A!.length} of the 43 pauses, once its 5-minute cache had run out.`);
    // Named only beside a cause that is not most of it.
    expect(text).not.toContain("Another part is");
    expect(plain.refreshes.length).toBeGreaterThan(20);
    expect(words(section(html, "cost", "limits"))).toContain(`${cents(plain.parts.refreshes)} refreshes`);
    expect(text).toContain("Pi sends refreshes by itself on Claude, but only in a long conversation, and for 30 minutes at most.");
  });

  it("sets the ordinary gaps beside the breaks, and says where each cache gives out", () => {
    const day = read(named.run), ordinary = day.pauses.filter((pause) => !pause.break && pause.min > 5);
    expect(text).toContain(`${ordinary.length} ordinary gaps`);
    expect(text).toContain("A 5-minute cache needs a refresh from here on");
    expect(text).toContain("A 1-hour cache needs a refresh from here on");
    expect(text).toContain("A 1-hour cache outlasts all but lunch.");
    expect(text).toContain("reads it for $0.20 per million tokens. Once the cache is gone, the same tokens cost $5.00, or $8.00 where they go into a 1-hour cache.");
    expect(text).toContain("A 1-hour cache costs more to write, which is part of the normal cost with pi-cache-keeper through Provimux.");
  });

  it("does not let the result stand for other providers' models, nor its dollars for a subscription's bill", () => {
    const limits = words(section(html, "limits", "more"));
    expect(limits).toContain("Pi refreshes a cache by itself only on Claude, because the catalog of Pi 1.11.0 has a cache lifetime only for Claude models. On another provider's model default Pi sends no refreshes, so this result does not carry over.");
    expect(limits).toContain("The dollars are what its tokens cost at list price, not an invoice.");
    expect(limits).toContain("It ran as installed, with a 5-minute cache. Pi can also ask for a 1-hour one, which this run did not test.");
  });

  it("counts Pi's refreshes at the same cost where the record does not name them, and does not call it a day without any", () => {
    const [same] = read(unnamed.run).setups as [Setup];
    expect(same.usd).toBeCloseTo(plain.usd, 6);
    expect([same.parts.unnamed, same.parts.extra, same.parts.normal].map((usd) => usd.toFixed(4))).toEqual([plain.parts.refreshes, plain.parts.extra, plain.parts.normal].map((usd) => usd.toFixed(4)));
    expect(same.pauses.map((pause) => pause && sentUsd(pause.sent).toFixed(4))).toEqual(plain.pauses.map((pause) => pause && sentUsd(pause.sent).toFixed(4)));
    expect(words(pageOf(unnamed.run))).toContain(`${cents(plain.parts.refreshes)} other requests`);
    expect(inWords(read(unnamed.run)).desc).toContain(`In pauses, ${cents(plain.parts.refreshes)}.`);
    expect(inWords(read(unnamed.run)).desc).not.toContain("No refreshes");
  });
});

describe("the comparison through Provimux", () => {
  /** The made-up day with other lifetimes, in seconds, for the main session's cache without the gateway and through it. The second session keeps its own. */
  const live = (direct: number | null, through: number | null): WorkdayRun => change("KP", (_, run) => {
    for (const [id, lifetime] of [["K", direct], ["KP", through]] as const) run.arms.find((arm) => arm.id === id)!.sessions.find(({ session }) => session === "main")!.lifetime_s = lifetime;
  });
  /** The page of all runs as the build makes it, from a publication that has these runs and, but for `without`, their records. */
  const listOf = async (runs: readonly WorkdayRun[], without?: string): Promise<BuiltPage> => {
    const index = runs.map((run) => row(run.id, { counts: run.counts, latest: run.counts, through_provimux_holds: run.through_provimux?.holds ?? null, caveats: run.caveats.length }));
    const data = {
      meta: { generated_at: "2026-12-31T20:00:00Z", stale_after_days: 30, provider_docs: [], upstream: { fetched_at: "2026-12-31T20:00:00Z" }, pi: { snapshot: null } },
      facets: { providers: [] },
      summaries: new Map(),
      benchmark: () => workdayPublication({ ...published, index }, { fetched_at: null }).benchmark,
      run: (id: string) => runs.find((run) => run.id === id && run.id !== without) ?? null,
    } as unknown as PageData;
    return renderPage(WORKDAY_RUNS, {
      data,
      shell: async () => new Response(`<html><head><title>${MARK.title}</title></head><body><main>${MARK.html}</main></body></html>`),
      site: "https://providers.dev", now: () => new Date("2026-12-31T21:00:00Z"),
    });
  };
  /** What the list says of its newest runs, on their cards. */
  const cardsOf = ({ html }: BuiltPage): string => words(section(html, "latest", "runs"));
  /**
   * What stands beside the result: under the table of the benchmark's page, over the checks of the run's own, and on the
   * run's card in the list of all runs. The caveat is there once, right after the result, or not at all.
   */
  const expectBeside = async (run: WorkdayRun, caveat = ""): Promise<void> => {
    const page = words(section(pageOf(run), "cost", "limits"));
    const checks = words(section(workdayRunHtml(run, scenario, names), "provimux", "not-run"));
    const card = cardsOf(await listOf([run]));
    const next = caveat && `${caveat} `;
    expect(page).toContain(`by which two runs of one setup may differ${caveat ? `. ${caveat}` : ""}`);
    expect(checks).toContain(`KP through the gateway. ${next}Three checks`);
    expect(card).toContain(`Through Provimux, no worse than direct: ${run.through_provimux!.holds ? "holds" : "does not hold"}. ${next}The run, with its timeline`);
    for (const text of [page, checks, card]) expect(count(text, CAVEAT)).toBe(caveat ? 1 : 0);
  };

  it.each([[300, 3600, "5 minutes directly, 1 hour through Provimux"], [3600, 300, "1 hour directly, 5 minutes through Provimux"], [1800, 86_400, "30 minutes directly, 24 hours through Provimux"]])("says beside its result, on each page that gives it, that the cache lives for another time too: %d s directly, %d s through the gateway", async (direct, through, lifetimes) => {
    await expectBeside(live(direct, through), `${CAVEAT}: ${lifetimes}. So this comparison does not show the effect of the gateway alone.`);
  });

  it("says nothing of the cache where it lives as long in both, or where a lifetime is not known", async () => {
    for (const run of [live(300, 300), live(1800, 1800), live(null, 3600), live(300, null), live(null, null), RUN_1]) await expectBeside(run);
  });

  it("goes by the main session, wherever its record stands and also where the second one runs on the same model", async () => {
    // The second session keeps 5 minutes directly and 1 hour through the gateway.
    const run = live(1800, 86_400);
    run.models.side = run.models.main;
    for (const { sessions } of run.arms) {
      for (const session of sessions) session.model = run.models.main;
      sessions.reverse();
    }
    await expectBeside(run, `${CAVEAT}: 30 minutes directly, 24 hours through Provimux. So this comparison does not show the effect of the gateway alone.`);
  });

  it("is on the card of its own run only, in the page as in its markdown version", async () => {
    const list = await listOf([live(300, 3600), RUN_1]);
    const [claude, gpt] = list.html.split('<article class="wd-card">').slice(1).map(words) as [string, string];
    expect(claude).toContain(`no worse than direct: holds. ${CAVEAT}: 5 minutes directly, 1 hour through Provimux.`);
    expect(gpt).toContain("no worse than direct: does not hold. The run, with its timeline");
    expect(difference(htmlText(list.html), markdownText(list.markdown))).toBeNull();
  });

  it("keeps the list, the card and its result where the API has no record of the run", async () => {
    const run = live(300, 3600), list = await listOf([run, RUN_1], run.id);
    expect(list.status).toBe(200);
    expect(cardsOf(list)).toContain("Through Provimux, no worse than direct: holds. The run, with its timeline");
  });

  it("leaves the list to say why a run is in no comparison, and only of such a run", async () => {
    const day = live(300, 3600), text = "Nobody ran this day: `counts` is false.";
    const left = { ...day, id: "2026-12-30-made-up-in-no-comparison", counts: false, caveats: day.caveats.map((caveat) => ({ ...caveat, text })) };
    const { html } = await listOf([named.run, left]);
    const rows = html.slice(html.indexOf('id="runs"')).split("<tr>").filter((one) => one.includes('<th scope="row"'));
    expect(rows.map((one) => one.includes(`href="${workdayRunHref(left.id)}"`))).toEqual([false, true]);
    expect(rows.map((one) => one.includes("<summary>Why it is in no comparison</summary>"))).toEqual([false, true]);
    expect(rows[1]).toContain("<li>Nobody ran this day: <code>counts</code> is false.</li>");
    expect(rows.map((one) => words(one).includes("1 caveat"))).toEqual([true, true]);
    expect(count(html, '<article class="wd-card">')).toBe(1);
  });
});

describe("Pi's own refreshes in the record", () => {
  it("are keep-warm requests by the client, with a trigger or without; under any other name the record is refused whole", () => {
    const { events } = named.run.arms[0]!;
    expect(new Set(events.map(({ kind, by }) => `${kind} by the ${by}`))).toEqual(new Set(["keep-warm by the client"]));
    expect(read(named.run).setups[0]!.refreshes).toHaveLength(events.length);
    const bare = change("A", (arm) => { for (const event of arm.events) event.trigger = null; });
    expect(WorkdayRunSchema.safeParse(bare).success).toBe(true);
    expect(pageOf(bare)).toBe(pageOf(named.run));
    for (const other of [{ kind: "cache_warm" }, { by: "pi" }, { warming: "warm" }]) {
      const run = change("A", (arm) => Object.assign(arm.events[0]!, other));
      expect(WorkdayRunSchema.safeParse(run).success, JSON.stringify(other)).toBe(false);
    }
  });

  it("are counted with pi-cache-keeper's where one setup has both, and named apart on the run's page", () => {
    // Pi refreshes once while b2-09 is being answered, and once in the second session.
    const run = change("K", (arm) => {
      for (const [session, minute, usd] of [["main", 170.2, 0.02], ["side", 400, 0.002]] as const) {
        const event = { ...arm.events[0]!, at: at(minute), session, by: "client" as const, trigger: null, usd };
        arm.events.push(event);
        arm.steps.filter((step) => step.sent! <= event.at).at(-1)!.idle_usd += usd;
        for (const total of ["usd", "keep_warm_usd"] as const) arm.totals![total] += usd;
        arm.totals!.keep_warm_count++;
      }
    });
    const day = read(run), m = day.messages.findIndex((message) => message.steps[0] === "b2-09");
    const [before, after] = [read(named.run), day].map((one) => one.setups.find((setup) => setup.id === "K")!) as [Setup, Setup];
    expect(after.refreshes.length).toBe(before.refreshes.length + 1);
    expect(after.costs[m]!.during.refreshes).toEqual({ count: 1, usd: 0.02 });
    expect(after.parts.refreshes - before.parts.refreshes).toBeCloseTo(0.022, 6);
    expect([after.parts.normal, after.parts.extra, after.parts.unnamed].map((usd) => usd.toFixed(4))).toEqual([before.parts.normal, before.parts.extra, before.parts.unnamed].map((usd) => usd.toFixed(4)));
    expect(accounted(after)).toBeCloseTo(after.usd, 4);
    const sent = words(section(workdayRunHtml(run, scenario, names), "idle", "recall"));
    for (const [who, count] of [["client", named.run.arms[0]!.events.length + 2], ["extension", run.arms.flatMap((arm) => arm.events).filter((event) => event.by === "extension").length]] as const) expect(sent.split(`by the ${who}`).length - 1, who).toBe(count);
  });
});

describe("the words of a compaction", () => {
  /** The made-up day with K compacting at these minutes, from 140k tokens to 20k, 21k and so on, and with whatever else is changed in its record. */
  const compacting = (minutes: readonly number[], edit: (arm: WorkdayRun["arms"][number]) => void = () => {}): string[] => drawingsOf(read(change("K", (arm) => {
    const { events } = arm, one = events.find((event) => event.kind === "compaction")!;
    arm.events = [...events.filter((event) => event !== one), ...minutes.map((minute, i) => ({ ...one, at: at(minute), context_after: 20_000 + i * 1000 }))].sort((a, b) => (a.at < b.at ? -1 : 1));
    edit(arm);
  })));
  /** No message costs as much that day as K's first after lunch: its bar is as high as one can be, with its amount over it. */
  const dearLunch = (arm: WorkdayRun["arms"][number]): void => {
    arm.steps.find((step) => step.step === "b4-01")!.usd = 1.5;
    arm.misses.push({ ...named.run.arms[0]!.misses.find((miss) => miss.step === "b4-01")!, usd_over_hit: 1.4 });
  };
  /** The message after a compaction costs nearly as much as the dearest, with the cache alive: a long bar without an amount beside it. */
  const dearNext = (arm: WorkdayRun["arms"][number]): void => { arm.steps.find((step) => step.step === "b1-05")!.usd = 0.4; };
  const DAYS: { what: string; minutes: number[]; edit?: (arm: WorkdayRun["arms"][number]) => void }[] = [
    { what: "twice in one morning, 34 minutes apart", minutes: [18, 52, 409] },
    { what: "twice within five minutes", minutes: [47, 52] },
    { what: "four times, each before the words of the one before end", minutes: [18, 52, 100, 170] },
    { what: "before a dear message that kept its cache", minutes: [18, 52], edit: dearNext },
    { what: "before a lunch that costs more than any other message", minutes: [150, 185, 210], edit: dearLunch },
    { what: "right after that message", minutes: [361, 380], edit: dearLunch },
    { what: "in the middle of lunch", minutes: [285, 300] },
    { what: "at the end of the day", minutes: [505, 545] },
  ];

  it.each(DAYS)("touch no other words, no line and no bar, and stay in the drawing: $what", ({ minutes, edit }) => {
    for (const drawing of compacting(minutes, edit)) {
      const layout = drawing.slice(12, 19), [, W, H] = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(drawing)!.map(Number) as [number, number, number];
      const texts = wordsIn(drawing), leaders = leadersIn(drawing);
      const labels = texts.flatMap((box, i) => (box.words.startsWith("Compacted") ? [layout === "wt-wide" ? box : { ...box, words: `Compacted ${texts[i + 1]!.words}`, bottom: texts[i + 1]!.bottom }] : [])).filter(({ words }) => !words.includes("30k"));
      expect(labels.map(({ words }) => /to (\d+k)/.exec(words)![1]), layout).toEqual(minutes.map((_, i) => `${20 + i}k`));
      const bars = [...drawing.matchAll(/<rect class="wt-(?:normal|extra)" x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/g)].map(([, x, y, width, height]) => ({ words: "a bar", left: Number(x), right: Number(x) + Number(width), top: Number(y), bottom: Number(y) + Number(height) }));
      for (const label of labels) {
        const others = [...labels, ...texts.filter(({ words }) => !/^(?:Compacted|to \d+k)/.test(words)), ...leaders, ...bars].filter((other) => other !== label);
        expect(others.filter((other) => touch(label, other)), `${layout}: ${label.words}`).toEqual([]);
        expect([label.left >= 0, label.right <= W, label.top >= 0, label.bottom <= H], `${layout}: ${label.words}`).toEqual([true, true, true, true]);
      }
      if (layout === "wt-wide") continue;
      // On a phone they stand in the order of the day, in the column of their own setup and beside its strip, not under it.
      const [, own, next] = along(drawing.replaceAll(/ x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/g, ' y="$1" x="$2" height="$3" width="$4"'), "wt-live").slice(2);
      const end = Math.max(...along(drawing, "wt-live").map(({ to }) => to));
      expect(labels.map(({ top }) => top)).toEqual(labels.map(({ top }) => top).sort((a, b) => a - b));
      for (const label of labels) expect([label.left > own!.to, label.right < next!.from, label.bottom < end + 4], label.words).toEqual([true, true, true]);
    }
  });

  it("take a second line only where an earlier one still runs, and more height only where a bar is too high for them", () => {
    const height = (drawing: string): number => Number(/viewBox="0 0 [\d.]+ ([\d.]+)"/.exec(drawing)![1]);
    const [alone] = compacting([18]) as [string, string], [close] = compacting([18, 52, 409]) as [string, string], [dear] = compacting([150, 185, 210], dearLunch) as [string, string];
    const lines = (drawing: string): number[] => wordsIn(drawing).filter(({ words }) => /^Compacted.* to 2\dk/.test(words)).map(({ bottom }) => bottom);
    const [first] = lines(alone) as [number];
    expect(lines(close)).toEqual([first, first + 16, first]);
    expect(height(close)).toBe(height(alone));
    expect(height(dear)).toBeGreaterThan(height(alone));
  });

  it("say it in full where there is room, and in short at the end of the day", () => {
    const [wide, tall] = compacting([18, 545]) as [string, string];
    expect(wide).toContain(">Compacted from 140k to 20k tokens for $0.06</text>");
    expect(wide).toContain(">Compacted to 21k</text>");
    expect(count(tall, ">Compacted</text>")).toBe(3);
  });
});

describe("a day that did not go by the script", () => {
  it("does not charge a message for a refresh that came too late, in a pause or while the message ran", () => {
    const run = change("K", (arm) => {
      // The first refresh at lunch finds the cache gone and writes it again. So does one in the middle of an answer.
      const late = arm.events.find((event) => event.kind === "keep-warm" && event.at > at(224))!;
      const inside = { ...late, at: at(170.2), usd: 0 };
      arm.events.push(inside);
      for (const [event, step] of [[late, "b3-04"], [inside, "b2-09"]] as const) {
        event.verdict = "miss";
        arm.misses.push({ ...arm.misses[0]!, at: event.at, session: "main", step, idle_s: 400, usd_over_hit: 0.4 });
      }
    });
    const [before, after] = [read(named.run), read(run)].map((day) => day.setups.find((setup) => setup.id === "K")!) as [Setup, Setup];
    expect(after.parts).toEqual(before.parts);
    expect(after.costs.map((cost) => cost?.extra)).toEqual(before.costs.map((cost) => cost?.extra));
    // But the drawing shows that it was gone until then.
    expect(after.gone.length).toBe(before.gone.length + 2);
  });

  it("sets a cache that ran out behind a long tool call against the message, not against the pause before it", () => {
    const run = change("KP", (arm) => {
      const long = arm.steps.find((step) => step.step === "b3-03")!;
      Object.assign(long, { settled_s: 480, usd: 0.25 });
      arm.totals!.usd += 0.2;
      arm.misses.push({ ...named.run.arms[0]!.misses[0]!, at: at(222), step: long.step, idle_s: 6.8 * 60, lifetime_s: 300, usd_over_hit: 0.2 });
    });
    const day = read(run), setup = day.setups.at(-1)!, m = day.messages.findIndex((message) => message.steps[0] === "b3-03");
    expect(setup.costs[m]!.waits.map((wait) => wait.usd)).toEqual([0.2]);
    expect([setup.costs[m]!.normal, setup.costs[m]!.extra].map((usd) => usd.toFixed(2))).toEqual(["0.05", "0.20"]);
    expect(lostSteps(day, setup)).toEqual([]);
    expect(words(pageOf(run))).toMatch(/Outside the pauses while a message ran, or after the last one \$[\d.]+ 1 refresh \$[\d.]+ 1 refresh \$0\.20 gone once/);
  });

  it("keeps an area for every message where a slow setup is still at one when the others are at the next", () => {
    const send = (arm: WorkdayRun["arms"][number], id: string, minute: number): void => { arm.steps.find((step) => step.step === id)!.sent = at(minute); };
    // Default Pi is sent b2-08 after the two others have answered it, and after what they are asked because they compacted.
    const late = change("A", (arm) => send(arm, "b2-08", 167));
    // The last setup is sent b3-01 after the others' b3-02, and then nothing more.
    const stopped = change("KP", (arm) => {
      send(arm, "b3-01", 212);
      arm.steps.splice(arm.steps.findIndex((step) => step.step === "b3-02"));
      Object.assign(arm, { status: "partial", recall: null });
    });
    for (const run of [late, stopped]) expectAreas(read(run));
  });

  it("counts what a setup sent by itself between an answer and the questions right after it", () => {
    // K answers b2-08 a few seconds before the questions, and its record has money in between without a request's name.
    const run = change("K", (arm) => {
      const before = arm.steps.find((step) => step.step === "b2-08")!;
      Object.assign(before, { settled_s: before.settled_s! - 6, idle_usd: before.idle_usd + 0.03 });
      arm.totals!.usd += 0.03;
    });
    const day = read(run), setup = day.setups.find((one) => one.id === "K")!, m = day.messages.findIndex((message) => message.kind === "after-compaction");
    expect(setup.parts.unnamed).toBeCloseTo(0.03, 6);
    expect(setup.costs[m]!.during.unnamed).toBeCloseTo(0.03, 6);
    expect(accounted(setup)).toBeCloseTo(setup.usd, 4);
    expect(readout(day).messages[m]!.costs[1]!.at(-1)).toBe("other requests\n$0.03");
  });

  it("never says that a message cost more extra than it cost", () => {
    const run = change("A", (arm) => { for (const miss of arm.misses) miss.usd_over_hit = 9; });
    const [setup] = read(run).setups as [Setup];
    for (const cost of setup.costs.flatMap((cost) => cost ?? [])) expect(cost.extra).toBeLessThanOrEqual(cost.usd);
    expect(setup.parts.normal).toBeGreaterThanOrEqual(0);
  });

  it("compares a setup that stopped halfway with nothing, and shows what it was sent", () => {
    const run = change("KP", (arm, run) => {
      const until = arm.steps.findIndex((step) => step.step === "b4-01");
      arm.steps.splice(until);
      Object.assign(arm, { status: "partial", recall: null });
      Object.assign(run, { through_provimux: null, comparisons: run.comparisons.filter((item) => item.arm !== "KP") });
    });
    const day = read(run), setup = day.setups.at(-1)!, html = pageOf(run), text = words(html);
    expect([setup.partial, setup.against, setup.costs.at(-1), setup.pauses.at(-1)]).toEqual([true, null, null, null]);
    expect(setup.costs[0]).not.toBeNull();
    expect(text).toContain("Partial");
    expect(text).toContain("Not compared Not asked");
    expect(text).not.toContain(CAVEAT);
    expect(text).toContain("not reached");
    expect(text.slice(0, text.indexOf("Why the breaks matter"))).not.toContain("through Provimux");
    expect(readout(day).messages.at(-1)!.costs.map((cost) => cost === null)).toEqual([false, false, true]);
    expect(html).not.toMatch(/NaN|Infinity|undefined/);
  });
});

describe("a day at other prices", () => {
  type Rate = WorkdayRun["prices"]["entries"][number]["rates"][number];

  it("uses the input rate for the cold starts when the provider reported no cache writes", () => {
    // The two cold requests of 26 December on Codex, with the fixture's Sol prices and script.
    const run = structuredClone(RUN_1), plain = run.arms[0]!;
    run.arms = [plain];
    plain.sessions[0]!.entry = "openai/gpt-6.2-sol";
    plain.totals!.tokens.cache_write = 0;
    plain.misses = plain.misses.filter((miss) => miss.session === "main");
    for (const [step, prompt_tokens, usd_over_hit, usd] of [["b4-01", 169106, 0.405586, 0.339522], ["b6-01", 176863, 0.424277, 0.398148]] as const) {
      Object.assign(plain.misses.find((miss) => miss.step === step)!, { prompt_tokens, usd_over_hit });
      plain.steps.find((item) => item.step === step)!.usd = usd;
    }
    const day = read(run), setup = day.setups[0]!;
    expect(setup.pauses.flatMap((pause) => pause?.lost ? [cents(pause.lost.usd)] : [])).toEqual(["$0.32", "$0.34"]);
    expect(setup.parts.extra).toBeCloseTo(0.6573411, 7);
    const cold = readout(day).messages.filter(({ costs }) => costs[0]![2] !== "none");
    expect(cold.map(({ costs }) => costs[0]!.slice(0, 3))).toEqual([
      ["$0.34", "$0.02", "$0.32"], ["$0.40", "$0.06", "$0.34"],
    ]);
    const text = words(pageOf(run));
    expect(text).toContain("$0.66 extra");
    expect(text).toContain("no cache writes");
    expect(text).toContain("$2.00 per million");
    expect(text).toContain("$2.50 write rate");
  });

  it("prices just the unread tokens at the side session's tier for the whole prompt", () => {
    const run = structuredClone(RUN_1), plain = run.arms[0]!;
    plain.totals!.tokens.cache_write = 0;
    const side = plain.misses.find((miss) => miss.session === "side")!;
    plain.misses = [side];
    side.read_tokens = side.prompt_tokens - 10_000;
    // The full 11,396 tokens cross the tier. It changes only the read rate, so input stays at $2.
    const sol = run.prices.entries.find((entry) => entry.ref === "openai/gpt-6.2-sol")!;
    sol.tiers = [{ input_tokens_above: 11_000, rates: [{ meter: "cache_read", lifetime_s: null, usd_per_million: 0.2 }] }];
    expect(read(run).setups[0]!.parts.extra).toBeCloseTo(0.018, 6);
  });

  it("has a price for the longer cache only where writing to it has a price of its own", () => {
    const written = (rates: Rate[]): string => words(pageOf(change("A", (_, run) => { for (const entry of run.prices.entries) entry.rates = [...entry.rates.filter((rate) => rate.meter !== "cache_write"), ...rates]; })));
    const none = written([]), same = written([{ meter: "cache_write", lifetime_s: null, usd_per_million: 5 }]);
    expect(none).toContain("Once the cache is gone, the same tokens cost $4.00. The clock starts again");
    expect(same).toContain("Once the cache is gone, the same tokens cost $5.00. The clock starts again");
    for (const text of [none, same]) {
      expect(text).toContain("A 1-hour cache outlasts all but lunch.");
      expect(text).not.toContain("costs more to write");
    }
  });

  it.each([[0.45, 4], [0.09, 4], [0.035, 3], [0.004, 0]])("fits its dollar scale to a dearest message of $%d, with %d lines on it", (dearest, steps) => {
    // The dearest message of the made-up day cost $0.45.
    const run = JSON.parse(JSON.stringify(named.run), (key, value: unknown) => (typeof value === "number" && /usd$/.test(key) ? (value * dearest) / 0.45 : value)) as WorkdayRun;
    const day = read(run);
    expect(day.dearest).toBeCloseTo(dearest, 6);
    for (const drawing of drawingsOf(day)) {
      const grids = [...drawing.matchAll(/class="wt-grid" d="([^"]*)"/g)].map((match) => count(match[1]!, "M"));
      expect(grids, drawing.slice(12, 19)).toEqual(steps ? day.setups.map(() => steps) : []);
      expect(count(drawing, ">$0</text>")).toBe(day.setups.length);
    }
    expect(pageOf(run)).not.toMatch(/NaN|Infinity|undefined/);
  });
});

describe("the run the page shows", () => {
  const index = (...rows: WorkdayBenchmark["index"]): WorkdayBenchmark => ({ index: rows }) as unknown as WorkdayBenchmark;

  it("is the newest one that counts and has a baseline, whatever its model and route", () => {
    expect(newestRun(index(row("not-counted", { counts: false }), row("no-baseline", { baseline_usd: null }), row("noise", { kind: "calibration" }), row("this-one"), row("older")))).toBe("this-one");
    expect(newestRun(index(row("not-counted", { counts: false })))).toBeNull();
    expect(newestRun(index())).toBeNull();
  });

  it("is none while none counts: the page says which of the two it is, and where to read on", () => {
    for (const [runs, says] of [[0, "No run is published yet."], [2, "No run counts yet."]] as const) {
      const html = workdayHtml(null, names, runs);
      expect(html).toContain("<h1>What does a day of AI coding cost?</h1>");
      expect(html).toContain(`<strong>${says}</strong>`);
      expect(html).toContain(`href="${WORKDAY_METHOD}"`);
      expect(html).not.toContain("<table");
      expect(difference(htmlText(html), markdownText(htmlToMarkdown(html, { base: `https://providers.dev${WORKDAY}` })))).toBeNull();
    }
  });
});

describe("how the numbers are written", () => {
  it("leaves of an amount what its printed parts leave of it", () => {
    // 0.115 prints as $0.12 and 1.115 as $1.11 (the floats lie on either side): what is printed adds up all the same.
    for (const [usd, ...parts] of [[12.738581, 2.936414], [1.115, 0.115, 0.115], [0.3, 0.1, 0.2]] as [number, ...number[]][]) {
      const left = remainder(usd, ...parts);
      expect((Number(cents(left).slice(1)) + sum(parts, (part) => Number(cents(part).slice(1)))).toFixed(2)).toBe(usd.toFixed(2));
    }
  });
  it("writes minutes as a clock would", () => {
    expect([1, 59, 60, 61, 136, 180].map(minutesText)).toEqual(["1 min", "59 min", "1 h", "1 h 1 min", "2 h 16 min", "3 h"]);
  });
});
