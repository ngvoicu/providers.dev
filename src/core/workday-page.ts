// The benchmark's own page, /benchmarks/working-day/: its newest run that counts, from the day's pauses to what the day
// cost. Every number is the run's (workday-day.ts). The sentences are written here and choose their words by the record,
// so the page of another day's run says what that day showed; what a run cannot show is `unproved`.
import { dayText, escapeHtml as e, plural } from "./format.ts";
import { cents, lifetimeName, minutesInWords, minutesText, readDay, refreshes, remainder, sentUsd, sum, thousands, type Day, type Loss, type Pause, type Sent, type Setup } from "./workday-day.ts";
import { breakIcon, timelineHtml } from "./workday-timeline.ts";
import { lifetimeCaveat, modelName, routeWords, WORKDAY_METHOD, WORKDAY_RUNS, workdayRunHref, type WorkdayNames } from "./workday-view.ts";
import type { WorkdayBenchmark, WorkdayRun, WorkdayScenario } from "./workday.ts";

/** The run the page shows: the newest that counts, so one with a baseline that ran whole. Null while there is none. */
export const newestRun = (benchmark: WorkdayBenchmark): string | null => benchmark.index.find((row) => row.counts && row.kind === "benchmark" && row.baseline_usd !== null)?.run ?? null;

/**
 * Whether the day ran on a Claude model. Two things about Pi are true only there. It refreshes the cache by itself, for 30
 * idle minutes at most, because its catalog says how long the cache lives: in Pi 1.11.0 that is so for 36 models, each of
 * them a Claude model. And it can ask for a longer cache: on GPT-5.6 and later its long setting asks for 30 minutes, which
 * is how long those models' caches live anyway.
 */
const onClaude = (day: Day): boolean => day.modelId.startsWith("claude-");
const PI_CATALOG = "Pi refreshes a cache by itself only on Claude, because the catalog of Pi 1.11.0 has a cache lifetime only for Claude models.";

const number = (count: number): string => ["none", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"][count] ?? String(count);
/** Words that stay on one line. */
const whole = (words: string): string => `<span class="wt-whole">${e(words)}</span>`;
const list = (items: readonly string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);
/** What a sentence calls a setup: "default Pi", "pi-cache-keeper through Provimux", "the vendor's own client". */
const PLAIN = "default Pi";
const inWords = (setup: Setup): string => (setup.baseline ? PLAIN : setup.name.replace(/^Pi \+ /, "").replace(",", "").replace(/^The /, "the "));
/** And a break: "lunch", "the client call". */
const breakInWords = (pause: Pause): string => { const name = pause.break!.short.toLowerCase(); return name === "lunch" || name === "coffee" ? name : `the ${name}`; };

const lostIn = (setup: Setup): Loss[] => setup.pauses.flatMap((pause) => pause?.lost ?? []);
const longerThan = (day: Day, lifetime: number): Pause[] => day.pauses.filter((pause) => pause.min > lifetime);
/** The longest cache lifetime, where the setups have more than one. */
function longestLife(day: Day): number | null {
  const longest = Math.max(...day.setups.map((setup) => setup.lifetime ?? 0));
  return day.life !== null && longest > day.life ? longest : null;
}

// ---- the first sentences

/** How much of what the baseline cost more it paid for lost caches; null where no setup cost less. */
function blame(day: Day, plain: Setup): "most" | "part" | null {
  const paid = (setup: Setup): number => sum(lostIn(setup), (loss) => loss.usd);
  const less = day.setups.filter((setup) => setup.against?.verdict === "less");
  if (less.length === 0 || paid(plain) === 0) return null;
  return less.every((setup) => paid(plain) - paid(setup) > (plain.usd - setup.usd) / 2) ? "most" : "part";
}

function lead(day: Day, plain: Setup): string {
  const others = day.setups.filter((setup) => !setup.baseline && !setup.partial);
  const costs = [`${cents(plain.usd)} in its default setup`, ...others.map((setup) => `${cents(setup.usd)} with ${inWords(setup)}`)];
  const lost = lostIn(plain), share = blame(day, plain);
  const why = share && plain.lifetime !== null
    ? `; ${share} of the difference is that ${PLAIN} paid for the whole conversation again after ${lost.length} of the ${day.pauses.length} pauses, ${lost.every((loss) => loss.expired) ? `once its ${lifetimeName(plain.lifetime)} cache had run out` : "because its cache was gone"}`
    : "";
  // Where the lost caches are not most of it, the other reason that the record shows.
  const longer = share === "part" && !plain.compactions.length && others.every((setup) => setup.compactions.length)
    ? ` Another part is that ${PLAIN} never compacted the conversation, which grew to ${thousands(plain.largest)} tokens.`
    : "";
  return e(`On ${day.model}, the same working day with Pi, a coding agent, cost ${list(costs)}. Every setup got the same messages at the same times, from a script written in advance${why}.${longer}`);
}

// ---- why the breaks matter

/** What a million tokens cost by the main model's list price: at a cache's own lifetime where the price has one. */
function rate(day: Day, meter: "input" | "cache_read" | "cache_write", lifetime = 0): string | null {
  const rates = (day.price?.rates ?? []).filter((item) => item.meter === meter);
  const found = rates.find((item) => item.lifetime_s === lifetime * 60) ?? rates[0];
  return found ? cents(found.usd_per_million) : null;
}

/** What a million tokens cost once their cache is gone, at the rate used in the day's totals. */
const sentAgain = (day: Day, lifetime: number): string | null => (day.noCacheWrites ? null : rate(day, "cache_write", lifetime)) ?? rate(day, "input");

function priceWords(day: Day, life: number, longer: number | null): string {
  const read = rate(day, "cache_read"), again = sentAgain(day, life), longWrite = longer && sentAgain(day, longer);
  if (!read || !again) return "";
  const warm = ` While the provider still has it in its cache, ${day.model} reads it for ${read} per million tokens.`;
  if (day.noCacheWrites) {
    const write = rate(day, "cache_write", life);
    return `${warm} The provider reported no cache writes, so the benchmark priced uncached input at ${again} per million tokens.${write && write !== again ? ` The run's separate estimate for a miss uses the ${write} write rate.` : ""}`;
  }
  return `${warm} Once the cache is gone, the same tokens cost ${again}${longer && longWrite && longWrite !== again ? `, or ${longWrite} where they go into a ${lifetimeName(longer)} cache` : ""}.`;
}

function pauseWords(day: Day, life: number, longer: number | null): string {
  const long = longerThan(day, life), named = long.filter((pause) => pause.break), ordinary = long.length - named.length;
  const which = ordinary
    ? `. Only ${number(named.length)} of those have a name, like lunch. The other ${number(ordinary)} are the ordinary gaps between one message and the next.`
    : named.length ? `: ${list(named.map(breakInWords))}.` : ".";
  const beyond = longer === null ? [] : longerThan(day, longer);
  const outlasts = longer === null ? "" : ` A ${lifetimeName(longer)} cache outlasts ${beyond.length === 0 ? "them all" : `all but ${beyond.every((pause) => pause.break) ? list(beyond.map(breakInWords)) : number(beyond.length)}`}.`;
  return `The clock starts again each time the cache is used, so what matters is how long a person stops. Of the day's ${day.pauses.length} pauses, ${number(long.length)} ${long.length < 2 ? "is" : "are"} longer than ${number(life)} minutes${which}${outlasts}`;
}

function refreshWords(day: Day): string {
  const has = (name: string): Setup | undefined => day.setups.find((setup) => setup.packages.includes(name));
  const covered = day.setups.find((setup) => setup.keepWarm)?.keepWarm;
  const through = has("pi-provimux");
  return [
    "A refresh repeats the last request just before the cache runs out, and the clock starts again.",
    onClaude(day) ? "Pi sends refreshes by itself on Claude, but only in a long conversation, and for 30 minutes at most." : `Pi sends refreshes by itself only on Claude, so on ${day.model} ${PLAIN} sent none.`,
    covered ? `pi-cache-keeper was set to cover pauses of up to ${minutesInWords(covered)}, and stops when its refreshes would cost more than writing the conversation again.${through && through.refreshes.length === 0 && through.parts.unnamed < 0.005 ? " Through Provimux it sent none in this run." : ""}` : "",
    has("pi-cached-compaction") ? "pi-cached-compaction sends no refreshes: just before the cache runs out it replaces the conversation by a summary." : "",
  ].filter(Boolean).join(" ");
}

/** Every pause of the day as a cell, in order of length, and where each cache gives out. */
function pauseLengths(day: Day, life: number): string {
  const lifetimes = [...new Set(day.setups.flatMap((setup) => setup.lifetime ?? []))];
  const limits = [...new Set([5, 9, 15, 60, ...lifetimes, Infinity])].sort((a, b) => a - b);
  const rows = limits.map((to, i) => {
    const pauses = day.pauses.filter((pause) => pause.min <= to && pause.min > (limits[i - 1] ?? 0)).sort((a, b) => a.min - b.min);
    const [least, most] = [pauses[0]?.min ?? 0, pauses.at(-1)?.min ?? 0];
    const length = i === 0 ? `${to} min or less` : least === most ? minutesText(least) : `${least} to ${most} min`;
    const named = [...new Set(pauses.flatMap((pause) => pause.break?.short.toLowerCase() ?? []))].map(whole).join(", ");
    const cells = pauses.map((pause) => `<i class="${pause.min > life ? "wt-long" : "wt-short"}">${breakIcon(pause.break?.icon ?? null)}</i>`).join("");
    const row = pauses.length ? `<tr><th scope="row">${length}${named && `<div class="hint">${named}</div>`}</th><td><div class="wt-count"><span class="wt-cells" aria-hidden="true">${cells}</span><span class="num">${pauses.length}</span></div></td></tr>` : "";
    const limit = lifetimes.includes(to) && longerThan(day, to).length ? `<tr class="wt-limit"><td colspan="2"><div>A ${lifetimeName(to)} cache needs a refresh from here on</div></td></tr>` : "";
    return row + limit;
  });
  return `<table class="wt-lengths"><caption>The day's ${day.pauses.length} pauses by length</caption><thead class="sr-only"><tr><th scope="col">Length</th><th scope="col">Pauses</th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
}

function whySection(day: Day, life: number): string {
  const longer = longestLife(day);
  return `<section><h2 id="breaks">Why the breaks matter</h2>
    <div class="wt-why"><div>
      <p>${e(`Every message sends the whole conversation again.${priceWords(day, life, longer)}`)}</p>
      <p>${e(pauseWords(day, life, longer))}</p>
      <p>${e(refreshWords(day))}</p>
    </div>${pauseLengths(day, life)}</div>
  </section>`;
}

// ---- what each message cost

const together = (all: readonly Sent[]): Sent => ({
  refreshes: { count: sum(all, (one) => one.refreshes.count), usd: sum(all, (one) => one.refreshes.usd) },
  compactions: { count: sum(all, (one) => one.compactions.count), usd: sum(all, (one) => one.compactions.usd) },
  unnamed: sum(all, (one) => one.unnamed),
});
/** What a setup sent by itself, a few words for each kind: "6 refreshes", "1 compaction". */
const sentWords = (sent: Sent): string[] => [
  sent.refreshes.count ? refreshes(sent.refreshes.count) : "",
  sent.compactions.count ? plural(sent.compactions.count, "compaction") : "",
  sent.unnamed >= 0.005 ? "other requests" : "",
].filter(Boolean);

/** What the drawing's readout says (src/client/workday.ts): per message, the pause before it, and per setup its cost, the two parts of the cost, and what the setup sent by itself since the message before. */
export interface Readout { setups: string[]; messages: { what: string; costs: (string[] | null)[] }[] }
export function readout(day: Day): Readout {
  return {
    setups: day.setups.map((setup) => setup.name),
    messages: day.messages.map(({ steps, at, pause, kind }, i) => {
      const asked = kind === "message" ? "one message" : steps.length === 1 ? "one recall question" : `${steps.length} recall questions`;
      const gap = pause && (pause.break?.label ?? (day.life !== null && pause.min > day.life ? "Ordinary gap" : "Short gap"));
      return {
        what: pause ? `${gap}, ${day.clock(pause.from)} to ${day.clock(at)}, then ${asked}` : `${day.clock(at)}, ${kind === "after-compaction" ? `${asked} after the compaction` : "the first message"}`,
        costs: day.setups.map((setup) => {
          const cost = setup.costs[i];
          if (!cost) return null;
          const before = pause && setup.pauses[day.pauses.indexOf(pause)];
          const sent = together([...(before ? [before.sent] : []), cost.during]), words = sentWords(sent);
          return [cents(cost.usd), cents(remainder(cost.usd, cost.extra)), cost.extra ? cents(cost.extra) : "none", words.length ? [...words, cents(sentUsd(sent))].join("\n") : "nothing"];
        }),
      };
    }),
  };
}

function timelineSection(day: Day): string {
  const shared = day.messages.some((message) => message.steps.length > 1) ? " Recall questions sent together share one bar." : "";
  return `<section><h2 id="messages">What each message cost across the day</h2>
    <p class="wd-intro">Each bar is what one message cost, on the same dollar scale in every row. The amber part is what it cost extra because the cache was gone.</p>
    <figure class="wt" aria-labelledby="messages" aria-describedby="messages-hint" data-readout>${timelineHtml(day)}
      <p class="hint wt-hint" id="messages-hint" aria-hidden="true">For the numbers of one message, point at it, tap it, or use the arrow keys.</p>
      <script type="application/json">${JSON.stringify(readout(day)).replace(/</g, "\\u003c")}</script>
      <figcaption class="hint">The bars show the main session.${shared} The day's cost also has what a setup sent by itself, and a second, shorter session on ${e(day.side)} (${list(day.setups.map((setup) => cents(setup.side)))}).</figcaption>
    </figure>
    ${day.life === null ? "" : pauseTable(day, day.life)}
  </section>`;
}

// ---- what each pause cost

/** What some pauses, or the messages themselves, cost one setup beside the messages' normal cost. */
interface Beside { usd: number; words: string; lost: boolean }

function overPauses(day: Day, setup: Setup, pauses: readonly Pause[]): Beside {
  const seen = pauses.flatMap((pause) => setup.pauses[day.pauses.indexOf(pause)] ?? []);
  const sent = together(seen.map((pause) => pause.sent)), lost = seen.flatMap((pause) => pause.lost ?? []);
  const paid = sum(lost, (loss) => loss.usd);
  const gone = lost.length === 0 ? "" : seen.length > 1 ? `gone after ${lost.length} of ${seen.length}` : lost[0]!.expired ? `gone at ${day.clock(lost[0]!.from)}` : "gone for no known reason";
  return { usd: sentUsd(sent) + paid, words: [...sentWords(sent), gone].filter(Boolean).join(", ") || (seen.length ? "alive" : "not reached"), lost: paid > 0 };
}
/** A long tool call inside a message can outlast a cache too, and the day goes on for a few minutes after its last message. */
function outsidePauses(setup: Setup): Beside {
  const costs = setup.costs.flatMap((cost) => cost ?? []), waits = costs.flatMap((cost) => cost.waits);
  const sent = together([...costs.map((cost) => cost.during), setup.after]);
  const gone = waits.length === 0 ? "" : waits.length === 1 ? "gone once" : `gone ${waits.length} times`;
  return { usd: sentUsd(sent) + sum(waits, (wait) => wait.usd), words: [...sentWords(sent), gone].filter(Boolean).join(", ") || "alive", lost: waits.length > 0 };
}

function pauseTable(day: Day, life: number): string {
  const row = (head: string, hint: string, answers: readonly Beside[], cls = ""): string =>
    `<tr${cls && ` class="${cls}"`}><th scope="row">${head}${hint && `<div class="hint">${hint}</div>`}</th>${answers.map((answer) => `<td class="num${answer.lost ? " wt-lost" : ""}">${cents(answer.usd)}${answer.words && `<div class="hint">${answer.words}</div>`}</td>`).join("")}</tr>`;
  const over = (pauses: readonly Pause[]): Beside[] => day.setups.map((setup) => overPauses(day, setup, pauses));
  const spread = (pauses: readonly Pause[]): string => {
    const [least, most] = [Math.min(...pauses.map((pause) => pause.min)), Math.max(...pauses.map((pause) => pause.min))];
    return least === most ? minutesText(least) : `${least} to ${most} min`;
  };
  const ordinary = longerThan(day, life).filter((pause) => !pause.break), short = day.pauses.filter((pause) => pause.min <= life && !pause.break);
  const parts = [ordinary.filter((pause) => pause.min < 10), ordinary.filter((pause) => pause.min >= 10)].filter((group) => group.length);
  const outside = day.setups.map(outsidePauses);
  const rows = [
    ordinary.length ? row(`${ordinary.length} ordinary gaps`, parts.map((group) => `${group.length} of ${spread(group)}`).join(", "), over(ordinary), "wt-ordinary") : "",
    ...day.pauses.filter((pause) => pause.break).map((pause) => row(`${breakIcon(pause.break!.icon)}${e(pause.break!.label)}`, minutesText(pause.min), over([pause]))),
    short.length ? row(`${short.length} gaps of ${life} minutes or less`, spread(short), over(short)) : "",
    outside.some((answer) => answer.usd >= 0.005) ? row("Outside the pauses", "while a message ran, or after the last one", outside) : "",
    row("The main session together", "", over(day.pauses).map((answer, i) => ({ usd: answer.usd + outside[i]!.usd, words: "", lost: false })), "wt-sum"),
  ];
  return `<h3 id="pauses">What each pause cost</h3>
    <p class="wd-intro">What a setup sent by itself in a pause, and what the next message cost extra because the cache was gone. Each amount is rounded, so a column can be a cent or two off its sum.</p>
    <div class="scroll"><table class="facts wt-pauses"><thead><tr><th scope="col">Pause</th>${day.setups.map((setup) => `<th scope="col" class="num">${e(setup.name)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
}

// ---- what the day cost

/** Where a setup's money went. The normal cost is what is left of the total as printed, so the parts add up to it. */
function partsOf(setup: Setup): { cls: string; usd: number; label: string }[] {
  const { extra, refreshes: warm, compactions, unnamed } = setup.parts;
  return [
    { cls: "wt-normal", usd: remainder(setup.usd, extra, warm, compactions, unnamed), label: "normal cost" },
    { cls: "wt-extra", usd: extra, label: "extra" },
    { cls: "wt-own", usd: warm, label: "refreshes" },
    { cls: "wt-own", usd: compactions, label: "compaction" },
    { cls: "wt-own", usd: unnamed, label: "other requests" },
  ].filter(({ usd }) => usd >= 0.005);
}

function against(day: Day, setup: Setup): string {
  if (setup.baseline) return "The baseline";
  if (!setup.against) return "Not compared";
  const words = `${Math.abs(setup.against.pct).toFixed(1)}% ${setup.against.pct < 0 ? "less" : "more"}`;
  return setup.against.verdict === "not_told_apart" ? `Not told apart<div class="hint">${words}, inside the ${day.margin}% margin</div>` : words;
}

/** Whether the day through the gateway cost what the same day cost directly. */
function verdict({ through, margin }: Day): string {
  if (!through) return "";
  return Math.abs(through.pct) > margin
    ? `Through Provimux the day cost ${Math.abs(through.pct).toFixed(1)}% ${through.pct < 0 ? "less" : "more"} than with pi-cache-keeper alone, which is more than the ${margin}% by which two runs of one setup may differ.`
    : `The two setups with pi-cache-keeper are ${cents(Math.abs(through.usd))} apart. That is inside the ${margin}% by which two runs of one setup may differ, so this run does not tell them apart.`;
}

function costSection(day: Day, run: WorkdayRun): string {
  const most = Math.max(...day.setups.map((setup) => setup.usd));
  const rows = day.setups.map((setup) => {
    const parts = partsOf(setup);
    return `<tr><th scope="row">${e(setup.name)}<div class="hint">${setup.versions.map((item) => whole(`${item.name} ${item.version}`)).join(", ")}</div></th>
      <td class="num wt-day" data-label="The day's cost">${cents(setup.usd)}${setup.partial ? '<div class="hint">Partial</div>' : ""}</td>
      <td class="wt-went" data-label="Where it went"><span class="wt-split" style="width:${((setup.usd / most) * 100).toFixed(2)}%" aria-hidden="true">${parts.map(({ cls, usd }) => `<i class="${cls}" style="flex-grow:${usd.toFixed(2)}"></i>`).join("")}</span>${parts.map(({ cls, usd, label }) => `<div class="hint wt-part"><i class="${cls}" aria-hidden="true"></i>${cents(usd)} ${label}</div>`).join("")}</td>
      <td data-label="Against Pi (default)">${against(day, setup)}</td>
      <td data-label="Recall questions">${setup.recall ? `${setup.recall.right} of ${setup.recall.asked} right` : "Not asked"}</td></tr>`;
  }).join("");
  const longer = longestLife(day);
  const notes = [
    e(verdict(day)),
    e(lifetimeCaveat(run)),
    longer === null || sentAgain(day, longer) === sentAgain(day, day.life!) ? "" : e(`A ${lifetimeName(longer)} cache costs more to write, which is part of the normal cost with ${list(day.setups.filter((setup) => setup.lifetime === longer).map(inWords))}.`),
    day.missing.length ? `Planned as well, but not run: ${e(list(day.missing.map((name) => name.replace(/^The /, "the "))))} (<a href="${e(workdayRunHref(run.id))}#not-run">why</a>).` : "",
  ].filter(Boolean).join(" ");
  return `<section><h2 id="cost">What the day cost</h2>
    <p class="wd-intro">The main session on ${e(day.model)} and a short second one on ${e(day.side)}, at the list prices of ${e(dayText(day.date))}.</p>
    <div class="scroll"><table class="facts stack-phone wt-results"><thead><tr><th scope="col">Setup</th><th scope="col" class="num">The day's cost</th><th scope="col">Where it went</th><th scope="col">Against Pi (default)</th><th scope="col">Recall questions</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${notes && `<p class="wd-intro">${notes}</p>`}
  </section>`;
}

// ---- what the run does not prove

/** The limits of one day: what a reader might take from it, and why it does not follow. */
function unproved(day: Day, run: WorkdayRun, plain: Setup): (readonly [claim: string, why: string])[] {
  const compacted = day.setups.filter((setup) => setup.compactions.length);
  const { before = null, after = null } = compacted[0]?.compactions[0] ?? {};
  const who = compacted.length === day.setups.length - 1 ? "Every other setup" : `The setup with ${list(compacted.map(inWords))}`;
  const longest = (day.price?.cache_long_s ?? 0) / 60;
  const claims: (readonly [string, string] | null)[] = [
    ["That you would save as much.", `This is one day, one account, one task and one person's pace. Someone who always answers within ${number(day.life ?? 5)} minutes, or who leaves for the afternoon, pays differently.`],
    onClaude(day)
      ? ["That other models would show the same.", `${PI_CATALOG} On another provider's model ${PLAIN} sends no refreshes, so this result does not carry over.`]
      : ["That Claude would show the same.", `${PI_CATALOG} On ${day.model} ${PLAIN} sent none. In the Claude run on 23 December 2026, Pi stopped refreshing about 27 minutes into both lunch and the client call. See the 23 December run under All runs.`],
    compacted.length && !plain.compactions.length
      ? ["That the live cache did all of it.", `${who} also compacted the conversation${before && after ? `, for example from about ${thousands(before)} tokens to ${thousands(after)}` : ""}. Default Pi carried up to ${thousands(plain.largest)} to the end, so every later message cost more, with or without its cache.`]
      : null,
    onClaude(day) && plain.lifetime !== null && longest > plain.lifetime ? [`That ${PLAIN} cannot do better.`, `It ran as installed, with a ${lifetimeName(plain.lifetime)} cache. Pi can also ask for a ${lifetimeName(longest)} one, which this run did not test.`] : null,
    run.route.kind === "subscription" ? ["What a subscription costs.", "The run used a subscription. The dollars are what its tokens cost at list price, not an invoice."] : null,
    ["That the work is as good.", "The code was not scored. The recall questions are the one check on what a shorter conversation forgot."],
  ];
  return claims.flatMap((claim) => (claim ? [claim] : []));
}

// ---- the page

const TITLE = "What does a day of AI coding cost?";

/** The page while no run counts: what the benchmark is, and where its method and its runs are. */
function emptyHtml(published: number): string {
  return `<header class="wd-head"><p class="crumbs">Benchmark</p><h1>${TITLE}</h1>
    <p class="lead">This benchmark answers with one working day. Pi, a coding agent, gets the same messages at the same times in several setups side by side, from a script written in advance.</p></header>
  <section class="wd-empty"><p>${published ? `<strong>No run counts yet.</strong> Every run so far is in no comparison. <a href="${WORKDAY_RUNS}">All runs</a> says why.` : "<strong>No run is published yet.</strong> The newest run that counts is shown here once its record is published."}</p><p class="hint">The <a href="${WORKDAY_METHOD}">methodology</a> says how a day is run and scored.</p></section>`;
}

/** The benchmark's page: the run it shows with the script of its day, or none, of `published` in all. */
export function workdayHtml(shown: { run: WorkdayRun; scenario: WorkdayScenario } | null, names: WorkdayNames, published: number): string {
  if (!shown) return emptyHtml(published);
  const { run, scenario } = shown;
  const { provider, kind } = run.route;
  const day = readDay(run, scenario, { main: modelName(names, provider, run.models.main).text, side: modelName(names, provider, run.models.side).text });
  const plain = day.setups.find((setup) => setup.baseline)!;
  const href = e(workdayRunHref(run.id));
  const caveats = run.caveats.length ? `<a href="${href}#caveats">${plural(run.caveats.length, "caveat")}</a>` : "";
  return `<header class="wd-head"><p class="crumbs">Benchmark</p><h1>${TITLE}</h1>
    <p class="lead">${lead(day, plain)}</p>
    <p class="facts-line"><span><time datetime="${e(day.date)}">${e(dayText(day.date))}</time>, ${day.clock(0)} to ${day.clock(day.end)}</span><span>${routeWords(names, { provider, route_kind: kind })}, at list prices</span>${caveats}<a href="${WORKDAY_METHOD}">Methodology</a><a href="${WORKDAY_RUNS}">All runs</a></p></header>
  ${day.life === null ? "" : whySection(day, day.life)}
  ${timelineSection(day)}
  ${costSection(day, run)}
  <section><h2 id="limits">What this does not prove</h2>
    <ul class="wt-limits">${unproved(day, run, plain).map(([claim, why]) => `<li><strong>${e(claim)}</strong> ${e(why)}</li>`).join("")}</ul>
  </section>
  <section><h2 id="more">More about the benchmark</h2>
    <ul class="wt-more">
      <li><a href="${href}">This run in full</a><span>Every break, every cache miss, the second session, the recall questions with their answers, and the raw data.</span></li>
      <li><a href="${WORKDAY_RUNS}">All runs</a><span>Each day that was run, by date, model and setup.</span></li>
      <li><a href="${WORKDAY_METHOD}">Methodology</a><span>How the day is scripted, how two setups are told apart, and which differences have held from one day to the next.</span></li>
      <li><a href="/articles/a-working-day-with-a-prompt-cache/">Codex and Claude</a><span>What the breaks cost and what Pi remembered after shortening the conversation on each day.</span></li>
    </ul>
  </section>`;
}
