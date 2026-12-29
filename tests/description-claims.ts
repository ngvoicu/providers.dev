// What an entry's description says against the entry itself. An entry that names another one (`inherits`) takes that
// entry's description, and the lab's text can state what only the lab's API offers: a window, a kind of input or a
// thinking mode the plan does not have. Only plain claims are read, and only against what the entry publishes; no price
// is read.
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
const MILLIONS = /(?<!(?:\bper|\/) ?(?:(?:[\d.]+|a|one)[- ])?)\b(?:(?<short>\d+(?:\.\d+)?) ?M|(?:(?<count>\d+(?:\.\d+)?)[- ])?million|(?<tokens>\d{1,3}(?:,\d{3}){2}))[- ](?:(?:input|context)[- ])?(?:tokens?|context|window)\b/i;

const KIND = "(?:text|image|audio|video|pdf)s?";
/** A claim the text does not deny: "no image input" and "without text or image input" claim nothing. */
const claim = (words: string) => new RegExp(`(?<!\\b(?:no|not|non|without|lacks?)[- ](?:(?:support|accept|take|any|native|and|or|${KIND}),?[ /])*)\\b(?:${words})\\b`, "gi");
const MULTIMODAL = claim("multimodal");
const VISION = claim("vision|visual understanding");
const NATIVE = claim("native (?:image|audio|video)");
const TAKES = claim(`(?:${KIND}(?:,? and |,? or |, |/))*${KIND}[- ]inputs?`);
const NON_THINKING = claim("non-(?:thinking|reasoning)");
const COUNTS = ["one", "two", "three", "four", "five", "six", "seven", "eight"];
const LEVEL_COUNT = new RegExp(`\\b(${COUNTS.join("|")}|[1-8]) (?:thinking|reasoning)(?: effort)? levels?\\b`, "i");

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

  const millions = MILLIONS.exec(description);
  if (millions) {
    const { short, count, tokens } = millions.groups!;
    const claimed = tokens ? Number(tokens.replaceAll(",", "")) : Number(short ?? count ?? 1) * 1_000_000;
    if (window === null || window < ROUNDED * claimed) report([millions[0]], `the window is ${window ?? "not stated"}`);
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
  const counted = LEVEL_COUNT.exec(description);
  if (counted && stated) {
    const claimed = COUNTS.indexOf(counted[1]!.toLowerCase()) + 1 || Number(counted[1]);
    // "none" is a value a request can name: a text may count it as a level or not.
    if (claimed !== levels.length && claimed !== levels.filter((level) => level !== "none").length) report([counted[0]], fact);
  }
  return found;
}

/** The contradictions of every published entry that names another one, in the text it took from there or in its own. */
export function wrongDescriptions(): string[] {
  return Object.entries(catalog).flatMap(([provider, { models }]) => Object.values(models).flatMap((model) => {
    if (!ext(model).inherited || typeof model.description !== "string") return [];
    const ref = `${provider}/${model.id}`;
    return contradictions(model.description, entryFacts(model, get(ref))).map((wrong) => `${ref}: ${wrong}`);
  }));
}
