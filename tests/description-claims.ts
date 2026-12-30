// What an entry's description says against the entry itself. An entry that names another one (`inherits`) takes that
// entry's description, and the lab's text can state what only the lab's API offers: a window, a kind of input or a
// thinking mode the plan does not have. A text of our own can go stale the same way. Only plain claims are read, and
// only against what the entry publishes; no price is read.
import { isObject } from "../src/core/merge.ts";
import { ext, type PublishedModel } from "../src/core/schema.ts";
import type { ReadingJSON } from "../src/core/v3/contract.ts";
import { catalog, get } from "./v3-published.ts";

/** What an entry publishes of the things a description may speak of. Null = not stated. */
export interface EntryFacts {
  /** The whole context window, input and output. */
  window: number | null;
  input: readonly string[] | null;
  output: readonly string[] | null;
  /** The reasoning levels a request can name, "none" among them where the entry has it. */
  levels: readonly string[] | null;
  /** Thinking has an off switch of its own, beside the levels. */
  canDisable: boolean | null;
}

/** An entry's facts: from its v3 reading, which also holds what only the vendor's own list states of it. */
export function entryFacts(model: PublishedModel, reading: Pick<ReadingJSON, "limits" | "modalities" | "effort_levels">): EntryFacts {
  const limit = isObject(model.limit) ? model.limit : {};
  const reasoning = isObject(model.capabilities) && isObject(model.capabilities.reasoning) ? model.capabilities.reasoning : {};
  const context = typeof limit.context === "number" ? limit.context : null;
  return {
    // A measurement counts first. The reading's window is only the input's share where the entry states both.
    window: ext(model).limits.input_window.measured_tokens ?? context ?? reading.limits?.input_window?.value ?? null,
    input: reading.modalities?.input ?? null,
    output: reading.modalities?.output ?? null,
    levels: reading.effort_levels ?? null,
    canDisable: typeof reasoning.toggle === "boolean" ? reasoning.toggle : null,
  };
}

/** 921,500 tokens is what a login takes of a million-token window, so a text may round that up. */
const ROUNDED = 0.9;
/** "1M-token", "2 million context window", "1M input tokens", "1,048,576-token". A price "per 1M tokens" or "/1M tokens" is none. */
const MILLIONS = /(?<!(?:\bper|\/) ?(?:(?:[\d.]+|a|one)[- ])?)\b(?:(?<short>\d+(?:\.\d+)?) ?M|(?:(?<count>\d+(?:\.\d+)?)[- ])?million|(?<tokens>\d{1,3}(?:,\d{3}){2}))[- ](?:(?:input|context)[- ])?(?:tokens?|context|window)\b/gi;
/** "200K", "262,144", at the end of a clause too; not a part of "1,048,576", and not a price's "per 200K" or "/200K". */
const THOUSANDS = "(?<!(?:\\bper|/) ?)(?<![\\d.,])(?:(?<short>\\d+(?:\\.\\d+)?) ?K|(?<tokens>\\d{1,3},\\d{3}))(?!\\d|,\\d)";
/**
 * "128K context", "a 200K-token context window", "256K input tokens", "200K input limit", "131,072-token inputs". Fewer
 * than a million tokens are as often an output, so the text must name the context, the window or the input beside them.
 */
const THOUSANDS_OF_WINDOW = new RegExp(`${THOUSANDS}[- ](?:tokens?[- ](?:of[- ])?(?:shared[- ])?(?:inputs?|context|window)|context|window|input[- ](?:tokens?|window|limit))\\b`, "gi");
/** "a context window of 200K tokens", "context is 262,144 tokens". */
const WINDOW_OF_THOUSANDS = new RegExp(`\\b(?:context(?:[- ](?:window|length))?|window) (?:of|is) (?:up to )?${THOUSANDS}\\b`, "gi");

const KIND = "(?:text|image|audio|video|pdf)s?";
/** A claim the text does not deny: "no image input" and "without text or image input" claim nothing. */
const claim = (words: string) => new RegExp(`(?<!\\b(?:no|not|non|without|lacks?)[- ](?:(?:support|accept|take|any|native|and|or|${KIND}),?[ /])*)\\b(?:${words})\\b`, "gi");
const MULTIMODAL = claim("multimodal");
const VISION = claim("vision|visual understanding");
const NATIVE = claim("native (?:image|audio|video)");
const TAKES = claim(`(?:${KIND}(?:,? and |,? or |, |/))*${KIND}[- ]inputs?`);
const NON_THINKING = claim("non-(?:thinking|reasoning)");
const COUNTS = ["one", "two", "three", "four", "five", "six", "seven", "eight"];
const LEVEL_COUNT = new RegExp(`\\b(${COUNTS.join("|")}|[1-8]) (?:thinking|reasoning)(?: effort)? levels?\\b`, "gi");

/** Every window a text claims, in tokens, by the words that claim it. */
function claimedWindows(description: string): Map<string, number> {
  const claimed = new Map<string, number>();
  for (const [pattern, unit] of [[MILLIONS, 1_000_000], [THOUSANDS_OF_WINDOW, 1_000], [WINDOW_OF_THOUSANDS, 1_000]] as const) {
    for (const { 0: text, groups } of description.matchAll(pattern)) {
      const { short, count, tokens } = groups!;
      claimed.set(text, tokens ? Number(tokens.replaceAll(",", "")) : Number(short ?? count ?? 1) * unit);
    }
  }
  return claimed;
}

/**
 * The claims of a description that its entry's facts contradict, each with the fact. What the entry leaves unknown
 * contradicts nothing, but for the window: an entry that states none may not have one in its text either.
 */
export function contradictions(description: string, { window, input, output, levels, canDisable }: EntryFacts): string[] {
  const found: string[] = [];
  const report = (claims: Iterable<string>, fact: string) => {
    for (const text of claims) found.push(`"${text}", but ${fact}`);
  };
  const claims = (pattern: RegExp) => [...new Set<string>(description.match(pattern))];

  for (const [text, claimed] of claimedWindows(description)) {
    if (window === null || window < ROUNDED * claimed) report([text], `the window is ${window ?? "not stated"}`);
  }

  if (input) {
    const fact = `the input is ${input.join(", ")}`;
    const lacks = (text: string) => (text.toLowerCase().match(/image|audio|video|pdf/g) ?? []).some((kind) => !input.includes(kind));
    // A model that makes media is multimodal by that, and its "native audio" is what it makes.
    if ((output ?? []).every((kind) => kind === "text")) {
      if (input.every((kind) => kind === "text")) report(claims(MULTIMODAL), fact);
      if (!input.includes("image") && !input.includes("video")) report(claims(VISION), fact);
      report(claims(NATIVE).filter(lacks), fact);
    }
    report(claims(TAKES).filter(lacks), fact);
  }

  const stated = levels !== null && levels.length > 0;
  const fact = stated ? `the levels are ${levels.join(", ")}` : "thinking has no off switch";
  if (!levels?.includes("none") && (canDisable === false || (canDisable === null && stated))) report(claims(NON_THINKING), fact);
  if (stated) {
    // "none" is a value a request can name: a text may count it as a level or not.
    const right = [levels.length, levels.filter((level) => level !== "none").length];
    const wrong = [...description.matchAll(LEVEL_COUNT)].filter(([, count]) => !right.includes(COUNTS.indexOf(count!.toLowerCase()) + 1 || Number(count)));
    report(new Set(wrong.map(([text]) => text)), fact);
  }
  return found;
}

/** The description is ours to keep right: of an entry we add, taken from another one or not, or set by an override. */
export function isOurs(model: PublishedModel): boolean {
  const { origin, provenance } = ext(model);
  return origin === "added" || provenance.some(({ path }) => path === "description");
}

/** The contradictions of every published entry whose description is ours. */
export function wrongDescriptions(): string[] {
  return Object.entries(catalog).flatMap(([provider, { models }]) => Object.values(models).flatMap((model) => {
    if (!isOurs(model) || typeof model.description !== "string") return [];
    const ref = `${provider}/${model.id}`;
    return contradictions(model.description, entryFacts(model, get(ref))).map((wrong) => `${ref}: ${wrong}`);
  }));
}
