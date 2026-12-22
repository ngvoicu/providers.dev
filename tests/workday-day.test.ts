// What the working-day benchmark's own page says of a day (src/core/workday-day.ts, workday-timeline.ts and
// workday-page.ts): of run 1 as groundtruth published it, four setups on GPT-6.2 Astra (tests/fixtures/workday.json), and
// of a made-up day on Claude, three setups with the refreshes that Pi sends by itself (tests/workday-claude.ts), once
// with those refreshes named in the record and once not. Its sums are held to the record's own totals, and its words to
// its markdown version, its drawing and its readout.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { htmlToMarkdown } from "../src/core/markdown.ts";
import { cents, minutesText, readDay, remainder, sentUsd, sum, type Day, type Setup } from "../src/core/workday-day.ts";
import { newestRun, readout, workdayHtml } from "../src/core/workday-page.ts";
import { describe as inWords, timelineHtml } from "../src/core/workday-timeline.ts";
import { WORKDAY, WORKDAY_METHOD, WORKDAY_RUNS, workdayRunHref, type WorkdayNames } from "../src/core/workday-view.ts";
import type { WorkdayBenchmark, WorkdayFile, WorkdayRun } from "../src/core/workday.ts";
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
/** The steps, or the breaks, after which a setup's cache was gone. */
const lostSteps = (day: Day, setup: Setup): string[] => day.messages.flatMap((message) => (message.pause && setup.pauses[day.pauses.indexOf(message.pause)]?.lost ? [message.steps[0]!] : []));

const RUN_1 = published.runs[0]!;
const named = claudeDay(scenario, { named: true }), unnamed = claudeDay(scenario, { named: false });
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
      const costs = setup.costs.flatMap((cost) => cost ?? []), pauses = setup.pauses.flatMap((pause) => pause ?? []);
      for (const cost of costs) {
        expect(cost.normal + cost.extra).toBeCloseTo(cost.usd, 6);
        expect(Math.min(cost.normal, cost.extra)).toBeGreaterThanOrEqual(0);
      }
      const itself = sum(pauses, (pause) => sentUsd(pause.sent)) + sum(costs, (cost) => sentUsd(cost.during)) + sentUsd(setup.after);
      expect(sum(costs, (cost) => cost.usd) + itself + setup.side, setup.id).toBeCloseTo(arms[i]!.totals!.usd, 4);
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
    const drawings = timelineHtml(day).split(/(?=<svg class="wt-(?:wide|tall)")/);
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
    expect(text).toContain("from a script written in advance; part of the difference is that default Pi paid for the whole conversation again after 2 of the 43 pauses, once its 30-minute cache had run out.");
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

describe("a day that did not go by the script", () => {
  const change = (id: string, edit: (arm: WorkdayRun["arms"][number], run: WorkdayRun) => void): WorkdayRun => {
    const run = structuredClone(named.run);
    edit(run.arms.find((arm) => arm.id === id)!, run);
    return run;
  };

  /** A minute of the day as the record writes it. */
  const at = (minute: number): string => new Date(Date.parse(named.run.arms[0]!.steps[0]!.sent!) + minute * 60_000).toISOString();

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
    expect(text).toContain("not reached");
    expect(text.slice(0, text.indexOf("Why the breaks matter"))).not.toContain("through Provimux");
    expect(readout(day).messages.at(-1)!.costs.map((cost) => cost === null)).toEqual([false, false, true]);
    expect(html).not.toMatch(/NaN|Infinity|undefined/);
  });
});

describe("the run the page shows", () => {
  const row = (run: string, more: Partial<WorkdayBenchmark["index"][number]> = {}): WorkdayBenchmark["index"][number] => ({ ...published.index[0]!, run, ...more });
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
