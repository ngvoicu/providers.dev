// The day as a drawing (workday-day.ts has what it draws). One row per setup: a bar for what each message cost, on one
// dollar scale for all rows, and under the bars a strip that is full while the cache is alive and hollow while it is
// gone, with a tick for every refresh. The foot of a bar is the message's normal cost; the amber on top is what it cost
// extra because the cache was gone.
//
// Two layouts of the same marks: `wide` runs left to right, `tall` runs down and is for a phone. The colours are the
// stylesheet's (the wt- classes of global.css). Nothing here can measure a text: where its width matters, widthOf() says
// how much it takes at most.
import { escapeHtml as e } from "./format.ts";
import { cents, lifetimeName, minutesText, refreshes, thousands, type BreakIcon, type Day, type MessageCost, type Pause, type Setup, type Stretch } from "./workday-day.ts";

/** The breaks' pictures on a 24-unit grid, for a line of about 1.6 units. */
const ICONS: Readonly<Record<BreakIcon, string>> = {
  cup: '<path d="M4 9.5h12.5V15a4.5 4.5 0 0 1-4.5 4.5H8.5A4.5 4.5 0 0 1 4 15z"/><path d="M16.5 11h1.3a2.6 2.6 0 0 1 0 5.2h-1.6"/><path d="M8 3.5v2.8M12.3 3.5v2.8"/>',
  people: '<circle cx="12" cy="7" r="2.7"/><path d="M7.3 19.5v-2.3a4.7 4.7 0 0 1 9.4 0v2.3"/><circle cx="4.7" cy="9.3" r="1.9"/><path d="M1.5 18v-1.2a3.2 3.2 0 0 1 3-3.2"/><circle cx="19.3" cy="9.3" r="1.9"/><path d="M22.5 18v-1.2a3.2 3.2 0 0 0-3-3.2"/>',
  door: '<path d="M6.5 20.5v-16a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v16"/><path d="M3.5 20.5h17"/><path d="M14.2 11.5v1.8"/>',
  meal: '<path d="M7.5 3.5v17M4.5 3.5v4.3a3 3 0 0 0 6 0V3.5"/><path d="M17.5 20.5v-17c-2.4 1.3-3.7 4.3-3.7 7.4v2.6h3.7"/>',
  speech: '<path d="M5 4.5h14a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-7.5L7 20v-4H5a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2z"/><path d="M7.5 8.8h9M7.5 11.9h5.5"/>',
  phone: '<path d="M7.9 3.7H5.7a2 2 0 0 0-2 2.2A16.3 16.3 0 0 0 18.1 20.3a2 2 0 0 0 2.2-2v-2.2a1.5 1.5 0 0 0-1.1-1.4l-2.7-.8a1.5 1.5 0 0 0-1.5.4l-1 1.1a13 13 0 0 1-5.4-5.4l1.1-1a1.5 1.5 0 0 0 .4-1.5l-.8-2.7a1.5 1.5 0 0 0-1.4-1.1z"/>',
};
/** A break's picture. The break's name always stands beside it. */
export const breakIcon = (icon: BreakIcon | null, at = ""): string => (icon === null ? "" : `<svg class="wt-icon"${at} viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[icon]}</svg>`);

// ---- marks

const n = (value: number): number => Math.round(value * 10) / 10;
type Anchor = "start" | "middle" | "end";
const text = (x: number, y: number, words: string, cls = "", anchor: Anchor = "start"): string =>
  `<text x="${n(x)}" y="${n(y)}"${cls && ` class="${cls}"`}${anchor === "start" ? "" : ` text-anchor="${anchor}"`}>${e(words)}</text>`;
const lines = (x: number, y: number, step: number, rows: readonly string[], cls = "", anchor: Anchor = "start"): string => rows.map((row, i) => text(x, y + i * step, row, cls, anchor)).join("");
const rect = (cls: string, x: number, y: number, width: number, height: number, round = 0): string => `<rect class="${cls}" x="${n(x)}" y="${n(y)}" width="${n(width)}" height="${n(height)}"${round ? ` rx="${round}"` : ""}/>`;
/** A stretch without the cache: an outline inside its edges. */
const hollow = (x: number, y: number, width: number, height: number): string => rect("wt-gone", x + 0.5, y + 0.5, width - 1, height - 1);
const path = (cls: string, d: string): string => (d ? `<path class="${cls}" d="${d}"/>` : "");
/** The most that words of the drawing's usual size take from left to right. */
const widthOf = (words: string): number => words.length * 6.6;

/** Lines of at most `width` characters, broken where a browser would break them: at a space or after a hyphen. */
function wrap(words: string, width: number): string[] {
  const rows = [""];
  for (const part of words.split(/(?<=[ -])/)) {
    if ((rows.at(-1)! + part).trimEnd().length > width) rows.push("");
    rows[rows.length - 1] += part;
  }
  return rows.map((row) => row.trimEnd());
}

// ---- what the drawing says in words

const cacheName = (setup: Setup): string => (setup.lifetime === null ? "Cache" : `${lifetimeName(setup.lifetime)} cache`);

/** What a setup's cache did over the day. */
export function outcome(day: Day, setup: Setup): string {
  const pauses = day.pauses.filter((_, i) => setup.pauses[i]);
  const lost = day.pauses.filter((_, i) => setup.pauses[i]?.lost);
  if (lost.length === 0) return `${cacheName(setup)}, alive after all ${pauses.length} pauses`;
  const breaks = lost.filter((pause) => pause.break).length;
  const both = breaks > 1 && lost.length - breaks > 1 ? `: ${breaks} breaks and ${lost.length - breaks} ordinary gaps` : "";
  return `${cacheName(setup)}, gone after ${lost.length} of the ${pauses.length} pauses${both}`;
}

/** What kept the cache alive. Requests that the record gives no name to are only added up. */
const kept = ({ refreshes: sent, parts }: Setup): string[] => (sent.length ? [refreshes(sent.length)] : parts.unnamed >= 0.005 ? ["In pauses,", cents(parts.unnamed)] : ["No refreshes"]);

/** The longest pause, and in short lines what the cache did over it. */
function longest(day: Day, setup: Setup): { pause: Pause; words: string[] } | null {
  const pause = day.pauses.reduce((most, one) => (one.min > most.min ? one : most));
  const cost = setup.pauses[day.pauses.indexOf(pause)];
  if (!cost) return null;
  const { sent, lost } = cost;
  // Neither refreshed nor lost, though the pause is longer than the cache lives: the record does not say what became of it.
  if (!sent.refreshes.count && !lost && pause.min > (setup.lifetime ?? 0)) return null;
  const before = sent.refreshes.count ? [`${refreshes(sent.refreshes.count)},`] : [];
  const words = lost ? [before.length ? "then gone" : "Gone", lost.expired ? `at ${day.clock(lost.from)}` : "too early"] : [before.length ? "still alive" : "Still alive", `at ${day.clock(pause.to)}`];
  return { pause, words: [...before, ...words] };
}

/** What a compaction did: in full, and in short lines. */
function compacted({ before, after, usd }: Setup["compactions"][number]): { full: string; short: string[] } {
  const sizes = before === null || after === null ? "" : ` from ${thousands(before)} to ${thousands(after)} tokens`;
  return { full: `Compacted${sizes} for ${cents(usd)}`, short: ["Compacted", ...(after === null ? [] : [`to ${thousands(after)}`])] };
}

/** The drawing's name, and what it shows for someone who does not see it. The page's tables have the same numbers. */
export function describe(day: Day): { title: string; desc: string } {
  const setups = day.setups.map((setup) => {
    const costs = setup.costs.flatMap((cost) => cost?.usd ?? []);
    const extra = setup.parts.extra >= 0.005 ? `, ${cents(setup.parts.extra)} of it extra for a lost cache` : "";
    return `${setup.name}: ${outcome(day, setup)}. ${kept(setup).join(" ")}. A message cost ${cents(Math.min(...costs))} to ${cents(Math.max(...costs))}, the day ${cents(setup.usd)}${extra}.`;
  });
  return {
    title: `One working day on ${day.model} in ${day.setups.length} ${day.setups.length === 1 ? "setup" : "setups"}: what each message cost, and when the cache was alive`,
    desc: `From ${day.clock(0)} to ${day.clock(day.end)}. ${setups.join(" ")}`,
  };
}

// ---- where the marks stand

/** The bars that get their amount written beside them: the dearest that lost the cache, three at most and half an hour apart. */
function labelled(setup: Setup): MessageCost[] {
  const chosen: MessageCost[] = [];
  for (const cost of setup.costs.flatMap((one) => (one?.extra ? one : [])).sort((a, b) => b.usd - a.usd)) {
    if (chosen.length < 3 && chosen.every((one) => Math.abs(one.from - cost.from) >= 30)) chosen.push(cost);
  }
  return chosen;
}

/** A long wait inside a message that lost the cache, worth a note where the drawing is not full of losses. */
const waitOf = (setup: Setup, cost: MessageCost): number | null => (setup.gone.length <= 3 ? (cost.waits.find((wait) => wait.expired)?.idle ?? null) : null);

/** How long a bar is, and where its amber begins, with a hair of paper between the two. */
function barOf(cost: MessageCost, scale: number): { foot: number; amber: number; end: number } {
  const foot = cost.normal > 0 ? Math.max(cost.normal * scale, 1.5) : 0;
  const amber = foot ? foot + 1 : 0;
  return { foot, amber, end: cost.extra > 0 ? Math.max(foot + cost.extra * scale, amber + 1.5) : foot };
}

/** Where each bar begins: at its message's time, or right after the bar before it. */
function places(setup: Setup, along: (minute: number) => number, thick: number): (number | null)[] {
  let free = -Infinity;
  return setup.costs.map((cost) => {
    if (!cost) return null;
    const at = Math.max(along(cost.from), free);
    free = at + thick + 1;
    return at;
  });
}

/**
 * Each message's own stretch of the drawing, for the readout: from the bar before it to the end of its own. A slow setup
 * can still be at one message when the others are at the next: the stretch then ends where the next one's bar begins.
 */
function stretches(day: Day, along: (minute: number) => number, thick: number): Stretch[] {
  const starts = day.setups.map((setup) => places(setup, along, thick));
  const ends = day.messages.map((_, i) => Math.max(...starts.map((row) => row[i] ?? -Infinity)) + thick + 1);
  for (let i = ends.length - 1; i > 0; i--) ends[i - 1] = Math.min(ends[i - 1]!, ends[i]! - thick - 1);
  return ends.map((to, i) => ({ from: i ? ends[i - 1]! : along(0) - 4, to }));
}

/** Where the breaks' names stand: over the middle of the break, moved apart where two would touch. */
function names(day: Day, x: (minute: number) => number): { pause: Pause; middle: number }[] {
  const half = (pause: Pause): number => widthOf(pause.break!.short) / 2;
  const all = day.pauses.flatMap((pause) => (pause.break ? [{ pause, middle: x((pause.from + pause.to) / 2) }] : []));
  all.slice(1).forEach((one, i) => {
    const before = all[i]!;
    const shift = Math.max(0, before.middle + half(before.pause) + 10 - (one.middle - half(one.pause))) / 2;
    before.middle -= shift;
    one.middle += shift;
  });
  return all;
}

/** The place nearest to `wanted` where something fits, at most `reach` away. Where it fits nowhere, it stands where it was wanted. */
function nearest(wanted: number, reach: number, fits: (at: number) => boolean): number {
  for (let off = 0; off <= reach; off++) for (const at of [wanted + off, wanted - off]) if (fits(at)) return at;
  return wanted;
}

/** Words at the bars of the wide layout: they end at `x` or have their middle there, and stand `up` over the foot line. */
interface Note { x: number; up: number; words: string; anchor: "middle" | "end"; cls: string }
/** What a note takes of its row, from left to right and over the foot line. */
function boxOf({ x, up, words, anchor }: Note): { from: number; to: number; high: number } {
  const width = widthOf(words), from = anchor === "end" ? x - width : x - width / 2;
  return { from, to: from + width, high: up + 12 };
}

/** The round dollar steps up to the dearest message, two to four of them: on a phone the label of a single one would touch the zero's. None where it cost less than a cent. */
function dollars(day: Day): number[] {
  const step = [0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2].find((size) => day.dearest / size < 5) ?? 5;
  return Array.from({ length: Math.floor(day.dearest / step) }, (_, i) => (i + 1) * step);
}

/** The full hours, but for one so near the day's first or last minute that their labels would meet. */
function hours(day: Day): number[] {
  const all: number[] = [];
  for (let at = Math.ceil(day.startsAt / 60) * 60 - day.startsAt; at < day.end; at += 60) all.push(at);
  return all.filter((at) => at >= 20 && at <= day.end - 20);
}

function svg(day: Day, layout: "wide" | "tall", width: number, height: number, body: readonly string[]): string {
  const { title, desc } = describe(day);
  return `<svg class="wt-${layout}" viewBox="0 0 ${n(width)} ${n(height)}" role="img" aria-labelledby="day-${layout}-title" aria-describedby="day-${layout}-desc"><title id="day-${layout}-title">${e(title)}</title><desc id="day-${layout}-desc">${e(desc)}</desc>${body.join("")}</svg>`;
}
/** What the pointer finds: one area per message. Its empty title keeps the browser from showing the drawing's as a tooltip. */
const areas = (rects: readonly string[]): string => `<g><title></title>${rects.join("")}</g>`;

/** Left to right, for a container of about 1000 px and more. */
function wide(day: Day): string {
  const W = 1180, left = 40, right = 1036, aside = 1050, thick = 4, reach = 92, strip = 6;
  const top = 130, footAt = 128, gap = 36, bands = 94;
  const x = (minute: number): number => left + (minute / day.end) * (right - left);
  const scale = reach / day.dearest;
  const steps = dollars(day);
  const breaks = names(day, x);

  const out = [
    rect("wt-normal", 0, 1, 5, 13, 1), text(12, 13, "Normal cost"),
    rect("wt-extra", 100, 1, 5, 13, 1), text(112, 13, "Extra for a lost cache"),
    rect("wt-live", 256, 5, 22, strip, 2), text(285, 13, "Cache alive"),
    hollow(370, 5, 22, strip), text(399, 13, "Cache gone"),
    rect("wt-live", 484, 2, 22, strip, 2), path("wt-refresh", "M489 9.5v4M495 9.5v4M501 9.5v4"), text(513, 13, "Refresh"),
    ...breaks.map(({ pause, middle }) => breakIcon(pause.break!.icon, ` x="${n(middle - 10)}" y="36" width="20" height="20"`) + text(middle, 72, pause.break!.short, "wt-strong", "middle") + text(middle, 87, minutesText(pause.min), "", "middle")),
    path("wt-tick", [0, ...hours(day), day.end].map((at) => `M${n(x(at))} 97v5`).join("")),
    text(left, 116, day.clock(0)), ...hours(day).map((at) => text(x(at), 116, day.clock(at), "", "middle")), text(right, 116, day.clock(day.end), "", "end"),
    text(aside, 116, "The day's cost"),
  ];

  /** Where a row begins. */
  let y = top;
  for (const setup of day.setups) {
    const starts = places(setup, x, thick);
    const bars = setup.costs.flatMap((cost, at) => (cost ? [{ cost, at: starts[at]!, ...barOf(cost, scale) }] : []));
    const notes = labelled(setup).flatMap((cost): Note[] => {
      const bar = bars.find((one) => one.cost === cost)!, wait = waitOf(setup, cost), amount = { up: bar.end + 5, words: cents(cost.usd), cls: "wt-strong" };
      return [
        bar.at > right - 20 ? { ...amount, x: bar.at + thick, anchor: "end" } : { ...amount, x: bar.at + thick / 2, anchor: "middle" },
        ...(wait === null ? [] : [`a ${Math.round(wait)}-minute wait`, "inside this message"]).map((words, i): Note => ({ x: bar.at - 8, up: bar.end - 12 - i * 14, words, anchor: "end", cls: "" })),
      ];
    });
    const rest = longest(day, setup);
    if (rest) notes.push({ x: x((rest.pause.from + rest.pause.to) / 2), up: 9, words: rest.words.join(" "), anchor: "middle", cls: "wt-strong" });
    const standing = [...bars.map((bar) => ({ from: bar.at, to: bar.at + thick, high: bar.end })), ...notes.map(boxOf)];
    /** How high the bars and their words are between two places. */
    const highest = (from: number, to: number): number => Math.max(0, ...standing.filter((one) => one.to > from && one.from < to).map((one) => one.high));
    /** The compactions' words, each right of a line that leads down to the bars. One that begins where an earlier one still runs stands below it: no line then crosses words. */
    const labels: { at: number; to: number; under: number; words: string }[] = [];
    for (const compaction of setup.compactions) {
      const at = x(compaction.at), { full, short } = compacted(compaction), words = at + 8 + widthOf(full) > W ? short.join(" ") : full;
      labels.push({ at, to: at + 8 + widthOf(words), under: Math.max(39, ...labels.filter((one) => one.to > at).map((one) => one.under + 16)), words });
    }
    // Where something under these words is too high for them, the whole row is taller.
    const foot = y + Math.ceil(Math.max(footAt, ...labels.map(({ at, to, under }) => under + 8 + highest(at - 2, to)))), stripTop = foot + 4;
    out.push(
      `<text x="0" y="${y + 14}"><tspan class="wt-name">${e(setup.name)}</tspan><tspan class="wt-say" dx="12">${e(outcome(day, setup))}</tspan></text>`,
      path("wt-grid", steps.map((usd) => `M${left} ${n(foot - usd * scale)}H${right}`).join("")),
      path("wt-foot", `M${left} ${foot + 0.5}H${right}`),
      text(left - 7, foot + 4, "$0", "", "end"),
      ...steps.map((usd) => text(left - 7, foot - usd * scale + 4, cents(usd), "", "end")),
      ...bars.map((bar) => (bar.foot ? rect("wt-normal", bar.at, foot - bar.foot, thick, bar.foot, 1) : "") + (bar.end > bar.foot ? rect("wt-extra", bar.at, foot - bar.end, thick, bar.end - bar.amber, 1) : "")),
      rect("wt-live", x(setup.first), stripTop, x(setup.last) - x(setup.first), strip, 2),
      ...setup.gone.map((gone) => { const width = Math.max(2.5, x(gone.to) - x(gone.from)); return hollow(x(gone.to) - width, stripTop, width, strip); }),
      path("wt-refresh", setup.refreshes.map((at) => `M${n(x(at))} ${stripTop + strip + 1.5}v4`).join("")),
      ...notes.map((note) => text(note.x, foot - note.up, note.words, note.cls, note.anchor)),
      ...labels.map(({ at, under, words }) => path("wt-leader", `M${n(at + 2)} ${y + under - 9}V${n(foot - highest(at - 2, at + 4) - 3)}`) + text(at + 8, y + under, words)),
      text(aside, foot - 46, cents(setup.usd), "wt-total"),
      setup.parts.extra >= 0.005 ? rect("wt-extra", aside, foot - 36, 5, 9, 1) + text(aside + 12, foot - 27, `${cents(setup.parts.extra)} extra`) : "",
      setup.refreshes.length ? path("wt-refresh", `M${aside + 2.5} ${foot + 4}v5`) : "",
      text(aside + 12, foot + 11, kept(setup).join(" ")),
    );
    y = foot + gap;
  }
  const bottom = y - gap + 4 + strip + 6;
  return svg(day, "wide", W, bottom + 6, [
    ...breaks.map(({ pause }) => rect("wt-band", x(pause.from), bands, x(pause.to) - x(pause.from), bottom - bands + 6)),
    ...out,
    areas(stretches(day, x, thick).map(({ from, to }, i) => `<rect class="wt-area" data-message="${i}" x="${n(from)}" y="${bands}" width="${n(to - from)}" height="${bottom - bands + 6}"/>`)),
  ]);
}

/** Top to bottom, for a phone: the clock runs down, and a message's cost grows to the right. */
function tall(day: Day): string {
  const thick = 3.6, strip = 4, perMinute = 1.6, first = 76, top = 142;
  // A fourth setup takes a little width from the others: the drawing is made as wide as the phone, and its text with it.
  const [pitch, letters] = day.setups.length > 3 ? [80, 13] : [90, 15];
  const reach = pitch - 47;
  const W = first + pitch * day.setups.length + 2;
  const y = (minute: number): number => top + minute * perMinute;
  const scale = reach / day.dearest;
  const bottom = y(day.end), line = 12.5;
  const steps = dollars(day);
  const breaks = day.pauses.filter((pause) => pause.break);
  /** An hour is left out where a break's name stands. */
  const free = (at: number): boolean => !breaks.some((pause) => y(at) > y(pause.from) - 9 && y(at) < y(pause.from) + 33);

  const out = [
    ...breaks.map((pause) => rect("wt-band", 0, y(pause.from), W, y(pause.to) - y(pause.from))),
    rect("wt-normal", 0, 2, 5, 12, 1), text(11, 12, "Normal cost"),
    rect("wt-extra", 86, 2, 5, 12, 1), text(97, 12, "Extra for a lost cache"),
    rect("wt-live", 0, 24.5, 18, strip, 2), text(24, 31, "Cache alive"),
    hollow(97, 24.5, 18, strip), text(121, 31, "Cache gone"),
    rect("wt-live", 194, 22, 18, strip, 2), path("wt-refresh", "M198 28.5v3.5M203 28.5v3.5M208 28.5v3.5"), text(218, 31, "Refresh"),
    ...breaks.map((pause) => breakIcon(pause.break!.icon, ` x="0" y="${n(y(pause.from) + 3)}" width="16" height="16"`) + text(18, y(pause.from) + 11.5, pause.break!.short, "wt-strong") + text(18, y(pause.from) + 24, minutesText(pause.min))),
    ...[0, ...hours(day).filter(free), day.end].map((at) => text(18, y(at) + 4, day.clock(at))),
    lines(0, bottom + 27, line, ["The day's", "cost"]),
  ];

  day.setups.forEach((setup, i) => {
    const x = first + i * pitch, stripAt = x + 5, foot = stripAt + strip + 3;
    const name = wrap(setup.name, letters), cache = wrap(cacheName(setup), letters);
    const starts = places(setup, y, thick);
    const bars = setup.costs.flatMap((cost, at) => (cost ? [{ cost, at: starts[at]!, ...barOf(cost, scale) }] : []));
    /** The end of the longest bar between two places, for what is written beside them. */
    const farthest = (from: number, to: number): number => foot + Math.max(0, ...bars.filter((bar) => bar.at + thick > from && bar.at < to).map((bar) => bar.end));
    const lost = setup.pauses.filter((pause) => pause?.lost).length, pauses = setup.pauses.filter(Boolean).length;
    out.push(
      lines(stripAt, top - 23 - line * (name.length + cache.length - 1), line, name, "wt-name"),
      lines(stripAt, top - 22 - line * (cache.length - 1), line, cache),
      path("wt-grid", steps.map((usd) => `M${n(foot + usd * scale)} ${top}V${n(bottom)}`).join("")),
      path("wt-foot", `M${foot - 0.5} ${top}V${n(bottom)}`),
      text(foot, top - 6, "$0", "", "middle"), ...steps.slice(-1).map((usd) => text(foot + usd * scale, top - 6, cents(usd), "", "middle")),
      ...bars.map((bar) => (bar.foot ? rect("wt-normal", foot, bar.at, bar.foot, thick, 1) : "") + (bar.end > bar.foot ? rect("wt-extra", foot + bar.amber, bar.at, bar.end - bar.amber, thick, 1) : "")),
      rect("wt-live", stripAt, y(setup.first), strip, y(setup.last) - y(setup.first), 2),
      ...setup.gone.map((gone) => { const height = Math.max(2.5, y(gone.to) - y(gone.from)); return hollow(stripAt, y(gone.to) - height, strip, height); }),
      path("wt-refresh", setup.refreshes.map((at) => `M${stripAt - 1.5} ${n(y(at))}h-3.5`).join("")),
    );
    /** Where words stand beside the bars, line by line. */
    const written: number[] = [];
    const write = (left: number, at: number, rows: readonly string[], cls = ""): void => {
      out.push(lines(left, at, line, rows, cls));
      written.push(...rows.map((_, row) => at + row * line));
    };
    for (const cost of labelled(setup)) {
      const bar = bars.find((one) => one.cost === cost)!, wait = waitOf(setup, cost);
      write(foot + bar.end + 3.5, bar.at + 6, [cents(cost.usd)], "wt-strong");
      if (wait !== null) write(farthest(bar.at - 42, bar.at - 1) + 5, bar.at - 31, [`${Math.round(wait)} minutes'`, "wait inside", "a message"]);
    }
    const rest = longest(day, setup);
    // From the middle down: a 1-hour cache is refreshed just before it, and beside the words that tick would read as a dash.
    if (rest) write(foot + 5, y((rest.pause.from + rest.pause.to) / 2), rest.words, "wt-strong");
    // A compaction's words stand at its time, or as near to it as the bars, the other words and the day's end leave room for. Further than 20 minutes away they would tell the wrong time.
    for (const compaction of setup.compactions) {
      const { short } = compacted(compaction), beside = (at: number): number => farthest(at - 11, at + 15) + 3.5;
      const apart = (at: number): boolean => short.every((_, row) => written.every((other) => Math.abs(other - at - row * line) >= 14));
      const place = nearest(y(compaction.at) + 9, 20 * perMinute, (at) => at <= bottom - line && beside(at) + widthOf(short[0]!) <= x + pitch && apart(at));
      write(beside(place), place, short);
    }
    out.push(
      text(stripAt, bottom + 34, cents(setup.usd), "wt-total"),
      setup.parts.extra >= 0.005 ? rect("wt-extra", stripAt, bottom + 43, 5, 9, 1) + lines(stripAt + 10, bottom + 51, line, [cents(setup.parts.extra), "extra"]) : "",
      lines(stripAt, bottom + 86, line, lost ? ["Gone after", `${lost} of the ${pauses}`, "pauses"] : ["Alive after", `all ${pauses}`, "pauses"]),
      lines(stripAt, bottom + 130, line, kept(setup)),
    );
  });
  out.push(areas(stretches(day, y, thick).map(({ from, to }, i) => `<rect class="wt-area" data-message="${i}" x="0" y="${n(from)}" width="${W}" height="${n(to - from)}"/>`)));
  return svg(day, "tall", W, bottom + 148, out);
}

/** The day, drawn for a wide page and for a phone; the stylesheet shows one of the two. */
export const timelineHtml = (day: Day): string => `${wide(day)}${tall(day)}`;
