// One run of the working-day benchmark, read pause by pause and message by message for its page and its drawing
// (workday-page.ts, workday-timeline.ts): what every message of the main session cost in each setup, and what became of
// the setup's cache in the pause before it.
//
// The run's record has the steps, the requests a setup sent by itself and the cache misses, each with its time and its
// dollars. This sets the three side by side, and is the one place where the site adds up a run's numbers. A total, a
// difference, a verdict and a cache's lifetime are the record's own.
import { plural } from "./format.ts";
import { setupName, type WorkdayRun, type WorkdayScenario } from "./workday.ts";

type Arm = WorkdayRun["arms"][number];

/** Every time here is in minutes from the day's first message. */
export interface Stretch { from: number; to: number }

export type BreakIcon = "cup" | "people" | "door" | "meal" | "speech" | "phone";
/** The breaks in the few words that fit over them, with their picture. Any other break has its label and no picture. */
const BREAKS: Readonly<Record<string, { short: string; icon: BreakIcon }>> = {
  coffee: { short: "Coffee", icon: "cup" },
  "stand-up": { short: "Stand-up", icon: "people" },
  bathroom: { short: "Bathroom", icon: "door" },
  lunch: { short: "Lunch", icon: "meal" },
  teammate: { short: "Teammate", icon: "speech" },
  "client-call": { short: "Client call", icon: "phone" },
  "last-coffee": { short: "Coffee", icon: "cup" },
};
/** A pinned package's name where the one it is published under is not the one people know. */
const PACKAGES: Readonly<Record<string, string>> = { "@earendil-works/pi-coding-agent": "Pi", "@openai/codex": "Codex CLI", "@anthropic-ai/claude-code": "Claude Code", provimux: "Provimux" };

/** The time between two messages, as the script sets it. */
export interface Pause extends Stretch {
  min: number;
  /** The break it is, by the scenario's name for it; null for an ordinary gap between two messages. */
  break: { label: string; short: string; icon: BreakIcon | null } | null;
}

/** What is sent without a pause in between: one message, or a few recall questions right after each other. */
export interface Message {
  steps: string[];
  at: number;
  /** The pause it ended. Null for the day's first message, and for the questions only a compacted setup is asked. */
  pause: Pause | null;
  kind: "message" | "recall" | "after-compaction";
}

interface Tally { count: number; usd: number }
/** What a setup sent by itself over a stretch of the day. `unnamed` is money the record files under no kind of request. */
export interface Sent { refreshes: Tally; compactions: Tally; unnamed: number }
export const sentUsd = (sent: Sent): number => sent.refreshes.usd + sent.compactions.usd + sent.unnamed;

/** A cache that was gone when a request needed it. */
export interface Loss extends Stretch {
  /** Minutes since the cache was last used. */
  idle: number;
  /** Whether its lifetime had run out. If not, it was lost for no known reason, at some point of the idle time. */
  expired: boolean;
  /** What the request cost extra. Nothing where the conversation had just been compacted: little was left to send again. */
  usd: number;
}

/** What one pause was for one setup: the requests that it sent by itself, and the cache where it did not last. */
export interface PauseCost { sent: Sent; lost: Loss | null }

/** What one message cost in one setup. `normal` and `extra` add up to `usd`: with its cache alive, and because it was gone. */
export interface MessageCost extends Stretch {
  usd: number;
  normal: number;
  extra: number;
  /** What the setup sent by itself while the message ran, and since the answer before it where no pause lies between the two. */
  during: Sent;
  /** The caches that ran out while it ran, behind a long tool call. */
  waits: Loss[];
}

export interface Setup {
  id: string;
  name: string;
  baseline: boolean;
  /** Not every step was sent. The record compares such a setup with nothing. */
  partial: boolean;
  /** How long its cache lives without use, in minutes. */
  lifetime: number | null;
  versions: { name: string; version: string }[];
  packages: string[];
  /** For how long pi-cache-keeper keeps the cache alive in a pause, in minutes, as it was set; null without it. */
  keepWarm: number | null;
  /** One item per message and per pause of the day; null where the setup was not sent the message, or the one after the pause. */
  costs: (MessageCost | null)[];
  pauses: (PauseCost | null)[];
  /** What it still sent after its last message. */
  after: Sent;
  /** When its cache was gone, and when a refresh was sent, over the main session. */
  gone: Stretch[];
  refreshes: number[];
  compactions: { at: number; before: number | null; after: number | null; usd: number }[];
  /** From its first message to the end of its last answer. */
  first: number;
  last: number;
  /** The most context it carried, in tokens. */
  largest: number;
  /** What its second session cost. */
  side: number;
  /** The whole day, both sessions: `parts` add up to `usd`. */
  usd: number;
  parts: { normal: number; extra: number; refreshes: number; compactions: number; unnamed: number };
  against: WorkdayRun["comparisons"][number] | null;
  recall: Arm["recall"];
}

export interface Day {
  date: string;
  /** The models' names, and the main one's id. */
  model: string;
  modelId: string;
  side: string;
  /** The day's clock: "13:36" for a minute of the day. */
  clock: (minute: number) => string;
  startsAt: number;
  end: number;
  pauses: Pause[];
  messages: Message[];
  setups: Setup[];
  /** The setups that were planned and left no day to show. */
  missing: string[];
  /** The shortest lifetime among the setups' caches, in minutes. */
  life: number | null;
  /** The most that one message cost. */
  dearest: number;
  margin: number;
  through: WorkdayRun["through_provimux"];
  /** The list price of the main model. */
  price: WorkdayRun["prices"]["entries"][number] | null;
  /** All setups reported uncached input and no cache writes. */
  noCacheWrites: boolean;
}

export const sum = <T>(rows: readonly T[], amount: (row: T) => number): number => rows.reduce((total, row) => total + amount(row), 0);

/** The session's messages and the pauses between them. Steps the script sends at the same minute are one message. */
function script(scenario: WorkdayScenario, arms: readonly Arm[], session: string, minute: (at: string) => number): { pauses: Pause[]; messages: Message[] } {
  const sent = arms.flatMap((arm) => arm.steps.flatMap((step) => (step.session === session && step.sent !== null ? [{ id: step.step, extra: step.extra, at: minute(step.sent) }] : [])));
  const messages: Omit<Message, "at">[] = [];
  const steps = scenario.steps.filter((step) => step.session === session);
  for (const [i, step] of steps.entries()) {
    const from = steps[i - 1]?.at_min;
    if (from === step.at_min) {
      messages.at(-1)!.steps.push(step.id);
      continue;
    }
    const rest = scenario.breaks.find((item) => item.before_step === step.id);
    const pause = from === undefined ? null : { from, to: step.at_min, min: step.at_min - from, break: rest ? { label: rest.label, ...(BREAKS[rest.id] ?? { short: rest.label, icon: null }) } : null };
    messages.push({ steps: [step.id], pause, kind: step.kind === "recall" ? "recall" : "message" });
  }
  // What a setup is asked again after its compaction, together per step it follows: "r-cmp-1@after-b2-08".
  const after = new Map<string, Set<string>>();
  for (const { id } of sent.filter((step) => step.extra)) {
    const place = id.slice(id.indexOf("@"));
    after.set(place, (after.get(place) ?? new Set()).add(id));
  }
  for (const ids of after.values()) messages.push({ steps: [...ids], pause: null, kind: "after-compaction" });
  return {
    pauses: messages.flatMap((message) => message.pause ?? []),
    messages: messages
      .map((message) => ({ ...message, at: Math.min(...sent.filter((step) => message.steps.includes(step.id)).map((step) => step.at)) }))
      .filter((message) => Number.isFinite(message.at))
      .sort((a, b) => a.at - b.at),
  };
}

/** A request this soon before a step was sent, or after it was answered, is still the step's (groundtruth's own rule). */
const SENT_GRACE = 0.5 / 60;
const ANSWER_GRACE = 5 / 60;
/** A cache that is gone this soon after a message was sent was gone when it was sent. */
const AT_ONCE = 0.1;
/** Money that prints as nothing. */
const NOTHING = 0.0005;

/**
 * The money between the messages that the record files under no kind of request, by the time the step before it was
 * answered. Where groundtruth's report does not tell Pi's own refreshes from the session's work, they are in here.
 */
function unnamedCosts(arm: Arm, minute: (at: string) => number): { at: number; usd: number }[] {
  const steps = arm.steps.flatMap((step) => (step.sent === null ? [] : [{ from: minute(step.sent), to: minute(step.sent) + (step.settled_s ?? 0) / 60, idle: step.idle_usd }])).sort((a, b) => a.from - b.from);
  return steps.map(({ from, to, idle }, i) => {
    const until = steps[i + 1]?.from ?? Infinity;
    const named = arm.events.filter((event) => minute(event.at) >= from - SENT_GRACE && minute(event.at) < until - SENT_GRACE);
    return { at: to, usd: idle - sum(named, (event) => event.usd ?? 0) };
  }).filter(({ usd }) => usd >= NOTHING);
}

function sessionPrice(run: WorkdayRun, arm: Arm | undefined, session: string): Day["price"] {
  const entry = arm?.sessions.find((item) => item.session === session)?.entry;
  return run.prices.entries.find((item) => item.ref === entry) ?? null;
}

const noCacheWrites = (arm: Arm): boolean => arm.totals?.tokens.cache_write === 0 && arm.totals.tokens.uncached > 0;

/**
 * The record estimates misses at the write rate. With no writes reported, the day's total priced the uncached
 * tokens as input. Charge only the difference from a read, at this session's rates for this prompt size.
 */
function extraOf(run: WorkdayRun, arm: Arm, miss: Arm["misses"][number]): number {
  const step = arm.steps.find((step) => step.step === miss.step);
  if (!step) return 0;
  let extra = miss.usd_over_hit;
  const price = noCacheWrites(arm) && sessionPrice(run, arm, miss.session);
  if (price) {
    const rates = [...price.rates, ...price.tiers.flatMap((tier) => miss.prompt_tokens > tier.input_tokens_above ? tier.rates : [])];
    const input = rates.findLast((rate) => rate.meter === "input")?.usd_per_million;
    const read = rates.findLast((rate) => rate.meter === "cache_read")?.usd_per_million;
    if (input !== undefined && read !== undefined) {
      const unread = miss.prompt_tokens - miss.read_tokens;
      extra = Math.max(0, unread * (input - read) / 1_000_000);
    }
  }
  return Math.min(extra, step.usd);
}

function readSetup(run: WorkdayRun, arm: Arm, day: { pauses: Pause[]; messages: Message[] }, session: string, baseline: string | null, minute: (at: string) => number): Setup {
  const own = <T extends { session: string }>(rows: readonly T[]): T[] => rows.filter((row) => row.session === session);
  const totals = arm.totals!;
  const lifetime_s = arm.sessions.find((item) => item.session === session)?.lifetime_s ?? null;
  const lifetime = lifetime_s === null ? null : lifetime_s / 60;
  const steps = new Map(own(arm.steps).flatMap((step) => (step.sent === null ? [] : [[step.step, { from: minute(step.sent), to: minute(step.sent) + (step.settled_s ?? 0) / 60, usd: step.usd }] as const])));
  const events = own(arm.events).map((event) => ({ ...event, minute: minute(event.at), usd: event.usd ?? 0 }));
  const unnamed = unnamedCosts(arm, minute);
  const sentIn = ({ from, to }: Stretch): Sent => {
    const within = (at: number): boolean => at >= from && at < to;
    const tally = (kind: "keep-warm" | "compaction"): Tally => {
      const rows = events.filter((event) => event.kind === kind && within(event.minute));
      return { count: rows.length, usd: sum(rows, (row) => row.usd) };
    };
    return { refreshes: tally("keep-warm"), compactions: tally("compaction"), unnamed: sum(unnamed.filter((item) => within(item.at)), (item) => item.usd) };
  };
  const misses = own(arm.misses).map((miss) => {
    const to = minute(miss.at);
    const idle = miss.idle_s / 60;
    return { step: miss.step, at: miss.at, from: to - idle + (miss.explained ? (miss.lifetime_s ?? 0) / 60 : 0), to, idle, expired: miss.explained, usd: extraOf(run, arm, miss) };
  });
  // A refresh that came too late is a miss as well. Its cost is the refresh's own, and no message's.
  const refreshed = new Set(arm.events.map((event) => event.at));

  /** When the last answer ended. */
  let end = 0;
  const pauses = day.pauses.map((): PauseCost | null => null);
  const costs = day.messages.map((message): MessageCost | null => {
    const ran = message.steps.flatMap((id) => steps.get(id) ?? []);
    if (ran.length === 0) return null;
    const [from, to] = [ran[0]!.from, ran.at(-1)!.to];
    const missed = misses.filter((miss) => miss.step !== null && message.steps.includes(miss.step) && !refreshed.has(miss.at) && miss.to >= from - SENT_GRACE && miss.to <= to + ANSWER_GRACE);
    let lost: Loss | null = null;
    if (message.pause) {
      const pause = { from: end, to: from };
      const sent = sentIn(pause);
      lost = missed.find((miss) => miss.to - from <= AT_ONCE) ?? null;
      if (!lost && sent.compactions.count > 0 && lifetime !== null) {
        // Compacted in the pause and then left alone: the record has no miss, because the conversation was a new one.
        const used = Math.max(...events.filter((event) => event.minute >= pause.from && event.minute < pause.to).map((event) => event.minute));
        if (from - used > lifetime) lost = { from: used + lifetime, to: from, idle: from - used, expired: true, usd: 0 };
      }
      pauses[day.pauses.indexOf(message.pause)] = { sent, lost };
    }
    const during = sentIn({ from: message.pause ? from : end, to });
    end = to;
    const usd = sum(ran, (step) => step.usd);
    const extra = Math.min(usd, sum(missed, (miss) => miss.usd));
    return { from, to, usd, normal: usd - extra, extra, during, waits: missed.filter((miss) => miss !== lost) };
  });

  const sideMisses = arm.misses.filter((miss) => miss.session !== session && !refreshed.has(miss.at));
  const extra = sum(costs, (cost) => cost?.extra ?? 0) + sum(sideMisses, (miss) => extraOf(run, arm, miss));
  const between = sum(unnamed, (item) => item.usd);
  return {
    id: arm.id,
    name: setupName(arm.label),
    baseline: arm.id === baseline,
    partial: arm.status === "partial",
    lifetime,
    versions: run.pins.filter((pin) => pin.used_by.includes(arm.id)).map((pin) => ({ name: PACKAGES[pin.name] ?? pin.name, version: pin.version })),
    packages: arm.packages.map((item) => item.name),
    keepWarm: (arm.settings as { cacheKeeper?: { keepWarmMinutes?: number } }).cacheKeeper?.keepWarmMinutes ?? null,
    costs,
    pauses,
    after: sentIn({ from: end, to: Infinity }),
    gone: [...new Set<Stretch>([...misses, ...pauses.flatMap((pause) => pause?.lost ?? [])])],
    refreshes: events.filter((event) => event.kind === "keep-warm").map((event) => event.minute),
    compactions: events.filter((event) => event.kind === "compaction").map((event) => ({ at: event.minute, before: event.context_before, after: event.context_after, usd: event.usd })),
    first: Math.min(...[...steps.values()].map((step) => step.from)),
    last: Math.max(...[...steps.values()].map((step) => step.to)),
    largest: Math.max(...own(arm.steps).map((step) => step.context_tokens ?? 0)),
    side: sum([...arm.steps, ...arm.events].filter((row) => row.session !== session), (row) => row.usd ?? 0),
    usd: totals.usd,
    parts: { normal: totals.usd - extra - totals.keep_warm_usd - totals.compaction_usd - between, extra, refreshes: totals.keep_warm_usd, compactions: totals.compaction_usd, unnamed: between },
    against: run.comparisons.find((item) => item.arm === arm.id && item.against === baseline) ?? null,
    recall: arm.recall,
  };
}

/** A run with its scenario, as the page shows it. `names` are its two models' names. */
export function readDay(run: WorkdayRun, scenario: WorkdayScenario, names: { main: string; side: string }): Day {
  const session = scenario.sessions.find((item) => item.role === "main")!.id;
  const arms = run.arms.filter((arm) => arm.totals !== null && arm.steps.some((step) => step.session === session && step.sent !== null));
  const first = Math.min(...arms.flatMap((arm) => arm.steps.flatMap((step) => (step.sent === null ? [] : [Date.parse(step.sent)]))));
  const minute = (at: string): number => (Date.parse(at) - first) / 60_000;
  const day = script(scenario, arms, session, minute);
  const profile = scenario.arms.find((arm) => arm.baseline)?.id;
  const baseline = arms.find((arm) => arm.profile === profile && arm.variant_of === null) ?? null;
  const setups = arms.map((arm) => readSetup(run, arm, day, session, baseline?.id ?? null, minute));
  const [hours, minutes] = run.clock.start.split(":").map(Number) as [number, number];
  const startsAt = hours * 60 + minutes;
  const lifetimes = setups.flatMap((setup) => setup.lifetime ?? []);
  return {
    ...day,
    date: run.date,
    model: names.main,
    modelId: run.models.main,
    side: names.side,
    clock: (at) => {
      const time = Math.round(startsAt + at) % (24 * 60);
      return `${String(Math.floor(time / 60)).padStart(2, "0")}:${String(time % 60).padStart(2, "0")}`;
    },
    startsAt,
    end: Math.max(scenario.clock.last_step_min, ...setups.map((setup) => setup.last)),
    setups,
    missing: run.arms.filter((arm) => !arms.includes(arm)).map((arm) => setupName(arm.label)),
    life: lifetimes.length ? Math.min(...lifetimes) : null,
    dearest: Math.max(...setups.flatMap((setup) => setup.costs.map((cost) => cost?.usd ?? 0))),
    margin: run.noise.margin_pct,
    through: run.through_provimux,
    price: sessionPrice(run, baseline ?? arms[0], session),
    noCacheWrites: arms.every(noCacheWrites),
  };
}

// ---- how the page and the drawing write a day's numbers

export const cents = (usd: number): string => `$${usd.toFixed(2)}`;
/** What is left of an amount without some of its parts, in whole cents: the parts as printed then add up to it. */
export const remainder = (usd: number, ...parts: number[]): number => parts.reduce((left, part) => left - Math.round(Number(part.toFixed(2)) * 100), Math.round(Number(usd.toFixed(2)) * 100)) / 100;
export const thousands = (tokens: number): string => `${Math.round(tokens / 1000)}k`;
export const refreshes = (count: number): string => `${count} ${count === 1 ? "refresh" : "refreshes"}`;
/** 21 min, 1 h, 2 h 16 min */
export const minutesText = (minutes: number): string => (minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`);
/** The same in a sentence: 21 minutes, 1 hour, 136 minutes */
export const minutesInWords = (minutes: number): string => (minutes % 60 ? plural(minutes, "minute") : plural(minutes / 60, "hour"));
/** What a cache is called by its lifetime: 5-minute, 1-hour */
export const lifetimeName = (minutes: number): string => (minutes < 60 ? `${Math.round(minutes)}-minute` : `${Math.round(minutes / 60)}-hour`);
