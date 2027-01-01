// Primary-source Markdown and embedded tables. Match complete labels, never a nearby number or
// a neighbouring provider, deployment, plan or model. The saved pages exercise these same readers.
import type { DocsRecord, ProviderDocsSetCheck } from "../provider-docs.ts";
import { checkMarkdownSet, unique, words, type Compare, type MarkdownInput, type MarkdownPage } from "./markdown.ts";
import { extractTable, parseTokenSize } from "./page-text.ts";

export const tableDocsSets = new Set(["meta-docs", "alibaba-docs", "zai-docs", "zhipuai-docs"]);

function section(body: string, title: string): string {
  const sections = body.split(/(?=^#{2,4} )/m);
  return unique(sections.filter((s) => s.split("\n")[0]!.replace(/ <span id="[^"]+" \/>$/, "") === title)) ?? "";
}

const row = (rows: string[][], label: string) => unique(rows.filter(([name]) => name === label));
const tokens = (cell?: string) => cell && parseTokenSize(cell.endsWith(" tokens") ? cell : cell + " tokens")?.toString();
const decimal = (cell?: string) => /^((?:0|[1-9]\d*)(?:\.\d{1,6})?)$/.exec(cell ?? "")?.[1];
const dollars = (cell?: string) => decimal(/^\\?\$(.+)$/.exec(cell ?? "")?.[1]);

const sentences = (text: string): string[] => words(text).split(/(?<=[.!?])\s+/).filter(Boolean);
const FENCE = /^(`{3,}|~{3,})/;

/**
 * A Markdown table as Astro renders it: its header (null where it cannot be told), its rows (null where it is not a
 * strict table, so nothing is read from it), its lead, and its first and last line in the section.
 */
interface PipeTable { header: string[] | null; rows: string[][] | null; lead: string[]; start: number; end: number }
/** A paragraph of a section outside tables and fences (a heading is one of its own), by its lines and sentences. */
interface Paragraph { start: number; end: number; sentences: string[] }

/** A row's cells; the outer pipes are optional and `\|` is a pipe inside a cell. */
const cells = (line: string): string[] =>
  line.replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((cell) => words(cell.replace(/\\\|/g, "|")));
/** A separator row: dashes with optional colons in each cell, outer pipes optional, never a bare rule of dashes. */
const separator = (line: string | null): boolean =>
  !!line && /[|:]/.test(line) && /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/.test(line);

/**
 * Every table of a section outside code fences, in any form Markdown renders as a table: a header line right above a
 * separator row, then each line up to a blank line, a heading or a fence, with or without the outer pipes, quoted or
 * not. A table glued under another renders as its rows, so the line above any separator row starts a table, and a
 * pipe-led line outside every table counts as a table that cannot be told. A header that does not match its separator
 * renders as text and cannot be told either. Only a strict table is read: every line between outer pipes, one cell
 * count, no other separator row, not glued under another table. Its lead is the sentences of the paragraph right above
 * it: the table's own unit line. A table under a heading or another table has none. The section's other lines outside
 * fences are its paragraphs, with the raw text a reader sees (`raw`).
 */
function pipeTables(text: string): { tables: PipeTable[]; paragraphs: Paragraph[]; raw: string[] } {
  const raw = text.split("\n").map((line) => line.trim());
  // Fenced lines and fence marks are null. Quote markers are dropped to find tables, never to read one or its lead, and
  // never to find a fence: a quoted fence mark ends with its quote, so it must not hide the lines after it.
  let fence: string | null = null;
  const lines = raw.map((line) => {
    const mark = FENCE.exec(line)?.[1]![0];
    if (mark) fence = fence === null ? mark : fence === mark ? null : fence;
    return mark || fence !== null ? null : line.replace(/^(?:>\s?)+/, "").trim();
  });
  const ends = (i: number): boolean => !lines[i] || /^#{1,6} /.test(lines[i]!);
  const inTable = lines.map(() => false);
  const found: { start: number; end: number; glued: boolean }[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    if (ends(i - 1) || !separator(lines[i]!)) continue;
    let end = i;
    while (end + 1 < lines.length && !ends(end + 1)) end += 1;
    found.push({ start: i - 1, end, glued: inTable[i - 1]! });
    for (let j = i - 1; j <= end; j += 1) inTable[j] = true;
  }
  const tables: PipeTable[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (inTable[i] || !lines[i]?.startsWith("|")) continue;
    const start = i;
    for (; lines[i + 1]?.startsWith("|") && !inTable[i + 1]; i += 1) inTable[i] = true;
    inTable[i] = true;
    tables.push({ header: null, rows: null, lead: [], start, end: i });
  }
  for (const { start, end, glued } of found) {
    const block = raw.slice(start, end + 1);
    const header = cells(lines[start]!);
    const table = extractTable("# table\n" + block.join("\n"), "table");
    const rows = "error" in table || table.rows.length !== block.length - 2 ? null : table.rows;
    const strict = !glued && block.every((line) => line.startsWith("|") && /(?<!\\)\|$/.test(line)) && !lines.slice(start + 2, end + 1).some(separator);
    let above = start - 1;
    while (above >= 0 && lines[above] !== null && !raw[above]) above -= 1;
    const paragraph: string[] = [];
    for (; above >= 0 && lines[above] !== null && raw[above] && !/^#{1,6} /.test(raw[above]!) && !inTable[above]; above -= 1) paragraph.unshift(raw[above]!);
    tables.push({
      header: header.length === cells(lines[start + 1]!).length ? header : null,
      rows: strict && rows ? rows.map((r) => r.map(words)) : null,
      lead: sentences(paragraph.join(" ")),
      start,
      end,
    });
  }
  const paragraphs: Paragraph[] = [];
  const heading = (i: number) => /^#{1,6} /.test(raw[i]!);
  for (let i = 0; i < raw.length; i += 1) {
    if (lines[i] === null || inTable[i] || !raw[i]) continue;
    const start = i;
    while (!heading(i) && lines[i + 1] != null && !inTable[i + 1] && raw[i + 1] && !heading(i + 1)) i += 1;
    paragraphs.push({ start, end: i, sentences: sentences(raw.slice(start, i + 1).join(" ")) });
  }
  return { tables, paragraphs, raw };
}

/** The header of a table, where it is exactly `labels`. */
const headed = (table: PipeTable | undefined, labels: string[]): boolean =>
  table?.header?.length === labels.length && labels.every((label, i) => table.header![i] === label);

/**
 * The one table of a section a value is read from. Every table that could hold it (`candidate`, or any table that
 * cannot be told) must be that one, a strict table with exactly the expected header and its own unit line (`unit`)
 * right above it. Order and format never decide: two candidates in any form, a candidate that is not a strict table,
 * another header or a unit line that names another unit read nothing.
 */
function ownTable(text: string, labels: string[], candidate: (header: string[]) => boolean, unit: (lead: string[]) => boolean): string[][] {
  const table = unique(pipeTables(text).tables.filter(({ header }) => header === null || candidate(header)));
  return table?.rows && headed(table, labels) && unit(table.lead) ? table.rows : [];
}

/** The one sentence of a lead that names a price's unit or currency, where it is exactly one of `accepted`. */
const unitLine = (stated: RegExp, accepted: readonly string[]) => (lead: string[]): boolean => {
  const lines = lead.filter((sentence) => stated.test(sentence));
  return lines.length === 1 && accepted.includes(lines[0]!);
};

/**
 * The part of a page under one heading, its subheadings included: from the heading to the next heading of its level or
 * above, outside code fences and outside list items. A heading indented to the content of an open list item is in that
 * item, as Markdown renders it, so it ends nothing: the item, nested headings and all, stays in the part. An item is
 * open from its marker to a line indented less than its content after a blank line, or to a heading indented less (a
 * heading never continues an item lazily); the outermost open item decides. Empty where the page has the heading other
 * than once.
 */
function extent(body: string, title: string): string {
  const level = title.indexOf(" ");
  const lines = body.split("\n");
  let fence: string | null = null;
  let item = -1;
  let blank = true;
  const headings = lines.map((line) => {
    const open = fence;
    const mark = FENCE.exec(line.trim())?.[1]![0];
    if (mark) fence = fence === null ? mark : fence === mark ? null : fence;
    if (open !== null && mark !== open) return undefined;
    const text = line.replace(/\t/g, "    ");
    if (!text.trim()) {
      blank = true;
      return undefined;
    }
    const depth = mark ? undefined : /^ {0,3}(#{1,6})(?:\s|$)/.exec(line)?.[1]!.length;
    const nested = item >= 0 && text.length - text.trimStart().length >= item;
    if (!nested) {
      // A list marker opens an item whose content starts after the marker and up to four spaces, else one space.
      const marker = /^( {0,3}(?:[-*+]|\d{1,9}[.)]))( *)(\S?)/.exec(text);
      if (marker && (marker[2]!.length || !marker[3])) item = marker[1]!.length + (!marker[3] || marker[2]!.length > 4 ? 1 : marker[2]!.length);
      else if (blank || depth !== undefined) item = -1;
    }
    blank = false;
    return depth === undefined ? undefined : { depth, nested };
  });
  const start = unique(lines.flatMap((line, i) => headings[i]?.depth === level && line.trim().replace(/ <span id="[^"]+" \/>$/, "") === title ? [i] : []));
  if (start === undefined) return "";
  const end = headings.findIndex((heading, i) => i > start && heading !== undefined && !heading.nested && heading.depth <= level);
  return lines.slice(start, end < 0 ? undefined : end).join("\n");
}

const SINGAPORE = /Singapore|International/i;
/** What a price counts, in either number. A tool's name such as Web Search is one word of its own (`statesBasis`). */
const COUNTED = String.raw`(?:calls?|tokens?|requests?|quer(?:y|ies)|search(?:es)?|invocations?)`;
/** Words that pick out one of what a price counts. */
const SOME = String.raw`(?:each|every|single|individual|one|an?)`;
/**
 * Up to three words that describe what is counted ("individual", "successful", "input"), after an optional "of the",
 * and never a word that opens another phrase: "a fee for search" or "an overview of search" counts nothing.
 */
const DESCRIBED = String.raw`(?:of\s+(?:the\s+)?)?(?:(?!(?:for|of|to|in|on|at|by|with|from|into|per|and|or|but|than|as|is|are|was|were|be|been|has|have|had|that|which|who|this|these|those|it|its|their|your|our|the|you|we|they)\b)[\w-]+\s+){0,3}?`;
/** Nouns a word before them only describes ("a token limit", "every token price"): that word is not what is counted. */
const DESCRIBES = String.raw`(?:fees?|prices?|pricing|rates?|billing|tiers?|quotas?|limits?|discounts?|features?|tools?|pages?|examples?|engines?|guides?|tables?|rows?|columns?|amounts?)`;
/** What is counted, as the head of its phrase. */
const HEAD = String.raw`${COUNTED}\b(?![\s-]+${DESCRIBES}\b)`;
/** A numeric quantity, with optional scale and descriptors, including compact units ("1K tokens", "100-call fee"). */
const QUANTITY = String.raw`\d+(?:[.,]\d+)*(?:\s?[KMB])?(?:[\s-]+${DESCRIBED})?${COUNTED}\b`;
/** Explicit rate phrases and currencies stand on their own. A bare dollar amount or a quantity alone does not. */
const UNIT_WORDS = new RegExp([
  String.raw`\b(?:USD|CNY|RMB|SGD|EUR|AUD|HKD|JPY|GBP|CAD|NZD|CHF|KRW|INR|TWD|MYR|THB|IDR|VND|AED|SAR|BRL|MXN|ZAR)\b`,
  String.raw`\b(?:dollars?|yuan|renminbi|euros?|yen|pounds?|sterling|cents?|francs?|rupees?|ringgit|baht|rupiah|pesos?|currenc(?:y|ies))\b`,
  String.raw`[A-Z]\\?\$|\\?\$[A-Z]|(?!\$)\p{Sc}|[元円]`,
  String.raw`\b(?:per|thousand|million|billion|hundred|apiece)\b`,
  String.raw`\/\s*(?:${QUANTITY}|${COUNTED}\b)`,
  String.raw`\b(?:for\s+(?:${SOME}\s+)+|by\s+the\s+)${DESCRIBED}${HEAD}`,
  String.raw`\b(?:call|token|request|query|search|invocation)[- ]based\b`,
].join("|"), "iu");
/** An amount and what it is for, whatever the unit: a slash, each, every, per, apiece, a or an, for each, for a, for 100. */
const AMOUNT_FOR = /\\?\$\s?\d[\d,.]*\s*(?:[KMB]\b\s*)?(?:\/|(?:each|every|apiece|per)\b|for\s+(?:(?:each|every|single|individual|one|an?)\b|\d)|(?:an?|one)\s)/i;
/** "Rate" modifying "limit" names throughput. Other billing words in the sentence still count. */
const BILLING = /\$|\b(?:pric(?:e|es|ed|ing)|rates?(?![\s-]+limits?\b)|fees?|costs?|charge[sd]?|charging|bill(?:s|ed|ing)?|pay(?:s|ing)?|paid)\b/i;
/** A quota or usage amount, like an "amount of" something, is itself a quantity. */
const AMOUNT = /(?<!\b(?:quota|usage|limit)[\s-]+)\bamounts?\b(?!\s+of\b)/i;
/** A reference to the table's amount can state what it covers without repeating the price. */
const COVERAGE = /\b(?:covers?|covered|buys?|includes?|appl(?:y|ies)\s+to|(?:is|are)\s+for)\b/i;
/** Places, models and the like a price differs by, never what it counts ("each region", "every model", "each other"). */
const VARIANT = String.raw`(?:regions?|countr(?:y|ies)|locations?|areas?|zones?|deployments?|scopes?|endpoints?|models?|tools?|plans?|modes?|versions?|tabs?|sections?|cases?|others?)`;
/** Each, every, a single or an individual thing of any name, as the head of its phrase, but a variant or a price. */
const DISTRIBUTED = new RegExp(String.raw`\b(?:each|every|single|individual)\s+(?:of\s+(?:the\s+)?)?(?!(?:${VARIANT}|${DESCRIBES})\b(?![\s-]+${COUNTED}\b))[\w-]+\b(?![\s-]+${DESCRIBES}\b)`, "i");
/** A count in words or digits needs a billing claim in the same sentence, in either order. */
const COUNTING = new RegExp(String.raw`\b(?:${SOME}\s+${DESCRIBED}${HEAD}|${QUANTITY})`, "i");
/**
 * A rate or currency, an amount with its unit, or a billing claim about a counted quantity. A quota alone says
 * nothing about the price. Read inline markup as text and tool names as one word so "Web Search" alone never
 * counts a search, while "100 Web Search calls" still counts calls.
 */
const statesBasis = (sentence: string): boolean => {
  const text = sentence.replace(/[*_~`]/g, "").replace(/<[^>]*>|&nbsp;|&#160;/gi, " ").replace(/\b([A-Z][\w-]*)\s+Search\b/g, "$1Search");
  if (UNIT_WORDS.test(text) || AMOUNT_FOR.test(text)) return true;
  if (!DISTRIBUTED.test(text) && !COUNTING.test(text)) return false;
  return BILLING.test(text) || (AMOUNT.test(text) && COVERAGE.test(text));
};
/** The Beijing Batch table's header, and its caption: it names Batch, Beijing and only, and no Singapore price. */
const BATCH_HEADER = ["API", "Input", "Output"];
const batchCaption = ({ sentences: text }: Paragraph): boolean =>
  [/\bBatch\b/, /\bBeijing\b/, /\bonly\b/].every((word) => word.test(text.join(" "))) && !SINGAPORE.test(text.join(" "));

/**
 * The one Singapore table of a Qwen section (`labels`, its unit line in `accepted`), by a rule that fails closed.
 * Every table of the section competes, in any form and whatever its labels (a Singapore row as much as a Singapore
 * column, a raw HTML table, or a table that cannot be told), except the Beijing Batch table: under its caption (right
 * above it or above its unit line), with the Batch header, and naming no Singapore or International price in the
 * caption, its unit line or any line of the table. The one table left must be strict, with exactly `labels` and its own
 * unit line, and every sentence of the section outside tables, fences and the Batch table's caption and unit line that
 * states a unit or currency (`statesBasis`), in a paragraph, list, quote or heading alike, must be that unit line, once,
 * or a sentence the lead is known to have (`known`), once and in the lead. Two tables, a second unit or currency
 * anywhere in the section or anything unreadable read nothing, so the price keeps its date or its withdrawal.
 */
function singaporeTable(text: string, labels: string[], stated: RegExp, accepted: readonly string[], known: readonly string[] = []): string[][] {
  const { tables, paragraphs, raw } = pipeTables(text);
  const above = (line: number) => paragraphs.find(({ end }) => end < line && raw.slice(end + 1, line).every((between) => !between));
  const batch = new Set<Paragraph>();
  const competing = tables.filter((table) => {
    const lead = headed(table, BATCH_HEADER) ? above(table.start) : undefined;
    const caption = lead && (batchCaption(lead) ? lead : above(lead.start));
    if (!lead || !caption || !batchCaption(caption) || SINGAPORE.test(raw.slice(caption.start, table.end + 1).join("\n"))) return true;
    batch.add(lead).add(caption);
    return false;
  });
  const html = paragraphs.some(({ start, end }) => /<table\b/i.test(raw.slice(start, end + 1).join(" ")));
  const table = html ? undefined : unique(competing);
  const units = paragraphs.filter((paragraph) => !batch.has(paragraph))
    .flatMap(({ sentences: text }) => text.filter((sentence) => accepted.includes(sentence) || statesBasis(sentence)));
  const own = units.filter((sentence) => accepted.includes(sentence));
  const others = units.filter((sentence) => !accepted.includes(sentence));
  const read = own.length === 1 && !!table?.lead.includes(own[0]!) && new Set(others).size === others.length &&
    others.every((sentence) => known.includes(sentence) && table!.lead.includes(sentence));
  return table?.rows && headed(table, labels) && unitLine(stated, accepted)(table.lead) && read ? table.rows : [];
}

function pipeTable(text: string, labels: string[]): string[][] {
  const table = extractTable("# table\n" + text.replace(/^#{1,6} .*\n/, ""), "table");
  if ("error" in table || labels.length !== table.header.length || labels.some((label, i) => words(table.header[i]!) !== label)) return [];
  return table.rows.map((r) => r.map(words));
}

function htmlTable(text: string, labels: string[]): string[][] {
  const table = unique([...text.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)])?.[1] ?? "";
  const [header, ...rows] = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((tr) =>
    [...tr[1]!.matchAll(/<t[hd]\b[^>]*?\/>|<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((cell) =>
      words((cell[1] ?? "").replace(/<[^>]+>/g, " "))));
  if (labels.length !== header?.length || labels.some((label, i) => header[i] !== label)) return [];
  return rows.every((r) => r.length === labels.length) ? rows : [];
}

/**
 * The words that make Muse Ember 1.0's two rows a price for the whole request: the bound in the authored rows, the
 * input that sets the tier with cached tokens included, and the long-context rates on all of a larger request, never
 * only on the tokens past the bound. The paragraph must be exactly these sentences, so any other wording, threshold or
 * accounting is unreadable and confirms nothing. The page's token pricing notes state the bound once more, in the list
 * item on long-context rates (`note`). Undefined where the rows name no one bound in thousands.
 */
function emberTerms(label: string, price: NonNullable<DocsRecord["price"]>): { intro: string; paragraph: string[]; note: string[]; bound: string } | undefined {
  const limit = price.rows[0]?.prompt_up_to;
  if (price.rows.length !== 2 || limit === undefined || price.rows[0]!.prompt_over !== undefined || price.rows[1]!.prompt_over !== limit ||
      price.rows[1]!.prompt_up_to !== undefined || limit % 1000 !== 0) return undefined;
  const bound = limit / 1000 + "K";
  return {
    bound,
    intro: "Muse Ember 1.0 (`muse-ember-1.0`) bills requests with more than " + bound + " input tokens at higher long-context rates.",
    paragraph: [
      label + ", and the input tokens in your API request set the tier, cached tokens included.",
      "When a request continues a stored conversation with `previous_response_id`, its input includes that conversation.",
      "A request with up to " + bound + ' input tokens is billed at the rates in the "Up to ' + bound + ' input tokens" column.',
      "A request with more is billed at the long-context rates in full, not only for the tokens past " + bound + ".",
      "Your invoice and usage dashboard list the two tiers separately.",
    ],
    note: [
      "No long-context premium on Muse Wonder, Muse Spark, and Muse Ember 1.1: you pay the same rate whether your context window is mostly empty or almost full.",
      "Muse Ember 1.0 bills requests with more than " + bound + " input tokens at higher rates; see Muse Ember pricing.",
    ],
  };
}

/**
 * Words that state Muse Ember 1.0's tiers: its name, long context, a threshold, tier or higher rate, or a token count.
 * No token pricing note but its own may have them, even reworded in place.
 */
const TIER_WORDS = /Ember 1\.0|muse-ember-1\.0|long[- ]context|threshold|\btiers?\b|higher rates?|\b\d+ ?k\b|\b\d{1,3}(?:,\d{3})+ (?:input )?tokens\b/i;

/**
 * The cached-input note's two sentences in the forms the reader accepts: tokens matching a cached prefix pay the
 * cached-input rate, and `cached_tokens` in the response counts them. The note says how cached tokens are billed, which
 * bears on the column a request pays, so each sentence must have one of these forms whole.
 */
const CACHED_INPUT: readonly RegExp[] = [
  /^Cached input costs less: When part of your prompt matches a cached prefix, you pay the cached-input rate for those tokens(?:, at a lower price)?\.$/,
  /^(?:Check|Use) `cached_tokens` in the response to see how many were served from cache\.$/,
];

/**
 * The token pricing notes' other blocks as the page has them, by their opening words and either their number of
 * sentences or the forms of their sentences: the opening line, the cached-input, web search and code execution items,
 * and the Muse Image note under them.
 */
const OTHER_NOTES: readonly (readonly [opening: string, sentences: number | readonly RegExp[]])[] = [
  ["These apply to the reasoning models above.", 1],
  ["Cached input costs less:", CACHED_INPUT],
  ["Web search grounding:", 2],
  ["Code execution:", 2],
  ["NOTE: Muse Image 1 search is included", 2],
];

/** A block that is one of the other notes: its opening words, its sentences, and no words on the tiers. */
const otherNote = (block: string[], [opening, sentences]: (typeof OTHER_NOTES)[number]): boolean =>
  !!block[0]?.startsWith(opening) && !block.some((sentence) => TIER_WORDS.test(sentence)) && (typeof sentences === "number" ?
    block.length === sentences : block.length === sentences.length && sentences.every((form, i) => form.test(block[i]!)));

/**
 * A section's blocks as Markdown renders them, each as its sentences without its list marker and quote marks. A list
 * item keeps all it holds: wrapped and lazy lines, and the paragraphs and nested items indented into it after a blank
 * line. Outside an item, a list marker or a line after a blank line starts the next block.
 */
function blocks(text: string): string[][] {
  const found: string[][] = [];
  let item = -1;
  let blank = true;
  for (const line of text.replace(/\t/g, "    ").split("\n")) {
    if (!line.trim()) {
      blank = true;
      continue;
    }
    const marker = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?: +|$)/.exec(line)?.[0];
    if (item < 0 || line.length - line.trimStart().length < item) {
      if (marker || blank) found.push([]);
      if (marker) item = marker.length;
      else if (blank) item = -1;
    }
    found.at(-1)!.push(line.replace(/^ *(?:> ?)*/, ""));
    blank = false;
  }
  return found.map((lines) => sentences(lines.join("\n").replace(/^(?:[-*+]|\d{1,9}[.)]) +/, "")));
}

/**
 * The token pricing notes read whole, subheadings included: the authored note once, and every other block one of the
 * other notes (`otherNote`), each at most once. Any of them may be missing or move. The other notes but the
 * cached-input one may be reworded in place, but a sentence or paragraph added to one, or a block of its own, is a
 * statement the reader did not read.
 */
function notesRead(body: string, note: string[]): boolean {
  const notes = blocks(extent(body, "### Token pricing notes").replace(/^.*\n/, ""));
  const others = notes.filter((block) => block.join("\n") !== note.join("\n"));
  const known = others.map((block) => OTHER_NOTES.findIndex((other) => otherNote(block, other)));
  return notes.length - others.length === 1 && known.every((i) => i >= 0) && new Set(known).size === known.length;
}

function emberPrice({ body, text, quotes }: Pick<MarkdownPage, "body" | "text" | "quotes">, id: string, price: NonNullable<DocsRecord["price"]>, compare: Compare): void {
  const ember = section(body, "### Muse Ember");
  const tiered = id === "muse-ember-1.0";
  const label = tiered ? "Muse Ember 1.0 (`muse-ember-1.0`) has two price tiers" : "Muse Ember 1.1 (`muse-ember-1.1`) rates:";
  const [before, rates, extra] = ember.split(label);
  // Muse Ember 1.1's rows end where the next model's paragraph begins; Muse Ember 1.0's run to the end of the section,
  // so a sentence after its table is read too.
  const scope = before?.includes("in Standard mode only.") && !extra && rates ? tiered ? rates : rates.split(/\nMuse Ember /)[0]! : "";
  const terms = tiered ? emberTerms(label, price) : undefined;
  const headers = !tiered ? ["Standard mode (per 1M tokens)"] :
    terms ? ["Up to " + terms.bound + " input tokens (per 1M tokens)", "Over " + terms.bound + " input tokens (per 1M tokens)"] : [];
  const rows = headers.length ? ownTable(scope, ["Usage", ...headers], ([first]) => first === "Usage", () => true) : [];
  if (price.rows.length !== (tiered ? 2 : 1)) compare("price bands", id, undefined);
  if (tiered) {
    // Exactly the paragraph between the label and the table, nothing after the table, and the page's one other sentence
    // on Muse Ember 1.0 before the label. A quote the set keeps of the tiers must be on the page too, so an unreadable
    // tier sentence never refreshes the rate's date. The token pricing notes must be read whole (`notesRead`): a
    // changed, continued, added, second or missing note reads nothing either, wherever it stands.
    const lines = scope.split("\n");
    const start = lines.findIndex((line) => line.trim().startsWith("|"));
    let end = start;
    while (start >= 0 && lines[end + 1]?.trim().startsWith("|")) end += 1;
    const paragraph = sentences(label + lines.slice(0, Math.max(start, 0)).join("\n"));
    const tail = lines.slice(end + 1).join("\n").trim();
    const mentions = sentences((before ?? "").replace(/^#{1,6} .*\n/, "")).filter((sentence) => /Ember 1\.0|muse-ember-1\.0/.test(sentence));
    const quoted = quotes.filter((quote) => quote.states === "context_tier").every((quote) => text.includes(quote.text.replace(/\s+/g, " ").trim()));
    if (!terms || !quoted || start < 0 || tail || paragraph.join("\n") !== terms.paragraph.join("\n") ||
        mentions.join("\n") !== ["Models: `muse-ember-1.1` and `muse-ember-1.0`, in Standard mode only.", terms.intro].join("\n") ||
        !notesRead(body, terms.note)) {
      compare("price bands", id, undefined);
    }
  }
  for (const [i, expected] of price.rows.entries()) {
    compare("input", expected.input, dollars(row(rows, "Input")?.[i + 1]), true);
    compare("output", expected.output, dollars(row(rows, "Output")?.[i + 1]), true);
    compare("cache_read", expected.cache_read!, dollars(row(rows, "Cached input")?.[i + 1]), true);
  }
  const note = words(section(body, "### Token pricing notes"));
  const search = unique([...note.matchAll(/Web search grounding: (\$[\d.]+) per 1,000 search queries/g)]);
  compare("web_search_per_1000", price.web_search_per_1000!, dollars(search?.[1]), true);
}

function meta({ body, text, quotes, file, pageId, check }: MarkdownPage): void {
  const rows = pipeTable(section(body, "## At a glance"), ["", ""]);
  const ids = row(rows, "Standard mode model IDs")?.[1]?.split(", ");
  for (const [id, { limits, price }] of Object.entries(file.models)) {
    if (limits?.page === pageId) {
      const byId = ids?.includes("`" + id + "`") ? rows : [];
      check(id, "input_window", (compare) => compare("context_window", String(limits.context_window), tokens(row(byId, "Context window")?.[1])));
      check(id, "max_output", (compare) => compare("max_output", String(limits.max_output), tokens(row(byId, "Max output")?.[1])));
    }
    if (price?.page === pageId) check(id, "price", (compare) => emberPrice({ body, text, quotes }, id, price, compare));
  }
}

/** The real-time rate table: the Singapore column of the one table with this header, in US dollars per million tokens. */
const QWEN_RATES = ["Billing item", "Singapore (International)", "Beijing (China) / Global"];
const QWEN_TOOLS = ["Tool", "Singapore", "China North 2 (Beijing)", "Germany (Frankfurt)", "China (Hong Kong)", "Japan (Tokyo)", "US (Virginia)"];
/**
 * The tool table's lead introduces per-call fees before it states that prices are per 1,000 calls. It is read as the
 * page has it, in the lead; reworded, moved or repeated, it is a second basis.
 */
const QWEN_TOOLS_INTRO = ["Some built-in tools incur per-call fees in addition to model token costs."];

// The current layout states the unit in the row itself. Reject a second table, a conflicting
// unit in prose or a different deployment scope. The older layout states one unit in its lead.
function qwenSearchFee(text: string): string | undefined {
  const { tables, paragraphs } = pipeTables(text);
  const table = unique(tables);
  if (table && headed(table, ["Tool", "Billing unit", "Singapore (International)", "China North 2 (Beijing) or Global scope"])) {
    // Web extraction can trigger searches, without changing the table's price per thousand.
    const note = "You still pay for each web search triggered by web extraction.";
    if (/<table\b/i.test(text) || paragraphs.some(({ sentences }) => sentences.some((s) => s !== note && statesBasis(s)))) return undefined;
    const search = row(table.rows ?? [], "Web search");
    return search?.[1] === "1,000 searches" ? dollars(search[2]) : undefined;
  }
  const rows = singaporeTable(text, QWEN_TOOLS,
    /\bprices?\b|\b(?:USD|CNY|RMB|thousand|million)\b|\$|\b1,000\b/i, ["Prices are per 1,000 calls."], QWEN_TOOLS_INTRO);
  return dollars(row(rows, "Web Search")?.[1]);
}

function qwenMax(body: string, price: NonNullable<DocsRecord["price"]>, compare: Compare): void {
  // The Beijing Batch table of the section has its own unit line, which never stands for this table's.
  // Only the specific free-quota and US-only rate paragraphs can be ignored.
  const text = extent(body, "### Qwen4-Max prices")
    .replace(
      /^In Singapore, the \[Qwen4-Max price table\]\(\/developer-guides\/getting-started\/model-prices\) lists 1 million free tokens for the International scope\. It lists no free quota for the Global scope\.$/m,
      "",
    )
    .replace(
      /^The Global scope is available in Singapore, Germany \(Frankfurt\), China \(Hong Kong\), Japan \(Tokyo\), and US \(Virginia\)\. In US \(Virginia\), the US scope costs \\\$1\.5 per million input tokens and \\\$4\.5 per million output tokens for real-time inference\.$/m,
      "",
    );
  const rates = singaporeTable(text, QWEN_RATES,
    /\bper\b|\b(?:USD|CNY|RMB)\b|\$/, ["USD per million tokens.", "Real-time and cache prices are in USD per million tokens."]);
  const expected = price.rows[0]!;
  const amount = (name: string) => dollars(row(rates, name)?.[1]);
  compare("input", expected.input, amount("Input"), true);
  compare("output", expected.output, amount("Output (thinking + answer)"), true);
  compare("cache_read", expected.cache_read!, amount("Explicit / implicit cache read"), true);
  for (const ttl of ["5m", "1h"]) compare("cache_write." + ttl, expected.cache_write![ttl]!, amount("Cache write (" + ttl + ")"), true);
  compare("web_search_per_1000", price.web_search_per_1000!, qwenSearchFee(extent(body, "## Built-in tools")), true);
}

function studioPrice(body: string, id: string, price: NonNullable<DocsRecord["price"]>, compare: Compare): void {
  const tab = unique([...section(body, "## Model Price").matchAll(/<Tab title="Singapore">([\s\S]*?)<\/Tab>/g)])?.[1] ?? "";
  const qwen = id === "qwen4-35b-a3b";
  const scope = qwen ? "Deployment scope: International" : "Scope: International";
  const rows = tab.trim().split("\n")[0]?.trim() === scope ? htmlTable(tab, [qwen ? "Billing Item" : "Billing item", "Price (USD)", "Unit"]) : [];
  const rate = (name: string): string | undefined => {
    const cells = row(rows, name);
    return cells?.[2] === (qwen ? "Per 1M tokens" : "Per million tokens") ? decimal(cells[1]) : undefined;
  };
  const expected = price.rows[0]!;
  compare("input", expected.input, rate("Input"), true);
  compare("output", expected.output, rate("Output"), true);
  compare("cache_read", expected.cache_read!, rate("Input (cache hit)"), true);
  if (qwen) {
    compare("explicit.cache_read", expected.cache_read!, rate("Explicit cache hit"), true);
    for (const ttl of ["5m", "1h"]) compare("cache_write." + ttl, expected.cache_write![ttl]!, rate("Explicit cache creation (" + ttl + ")"), true);
  }
}

/** The Qwen4-Max page's row of each mode a record names: the plain row, and thinking mode's. Any other mode reads nothing. */
const MODE_ROW: Readonly<Record<string, string>> = { "non-thinking": "", thinking: " (thinking mode)" };

/**
 * The caps of one kind on the Qwen4-Max page ("Maximum Input", "Maximum Output", each mode's row): every cap row the
 * page has is one the record states, once, and each holds the record's value. With no modes, the record's one cap is
 * the plain row and the page has no other. A cap row the record leaves out is unreadable, so a window is never read as
 * the most input while the page states a cap apart from it.
 */
function modeCaps(rows: string[][], limits: NonNullable<DocsRecord["limits"]>, kind: "Input" | "Output", compare: Compare): void {
  const key = kind === "Input" ? "max_input" : "max_output";
  const name = "Maximum " + kind;
  const stated: [string | undefined, number][] = limits.modes
    ? Object.entries(limits.modes).map(([mode, caps]) => [Object.hasOwn(MODE_ROW, mode) ? name + MODE_ROW[mode] : undefined, caps[key]])
    : limits[key] === undefined ? [] : [[name, limits[key]]];
  const onPage = rows.map(([label]) => label ?? "").filter((label) => label === name || label.startsWith(name + " ("));
  const named = stated.map(([label]) => label);
  if (onPage.length !== named.length || onPage.some((label) => !named.includes(label)) || named.includes(undefined)) {
    compare(key + " rows", named.join(", "), undefined);
  }
  for (const [label, value] of stated) compare(label ?? key, String(value), tokens(label === undefined ? undefined : row(rows, label)?.[1]));
}

function alibaba({ file, body, pageId, check }: MarkdownPage): void {
  for (const [id, { limits, price, cache }] of Object.entries(file.models)) {
    const max = id === "qwen4-max";
    const matches = id === "glm-5.4" ? body.includes("The inference service provider for `glm-5.4` is Alibaba Cloud Model Studio.") :
      body.startsWith("# " + id + (max ? " (latest model)" : "") + "\n");
    if (limits?.page === pageId) {
      const unit = max ? "Token" : "Value";
      const table = htmlTable(matches ? section(body, max ? "## Rate Limit & Context" : "## Context Limits") : "", ["Parameter", unit, "Parameter", unit]);
      const rows = table.flatMap((r) => [r.slice(0, 2), r.slice(2)]);
      check(id, "input_window", (compare) => {
        compare("context_window", String(limits.context_window), tokens(row(rows, max ? "Context Length" : "Context Window")?.[1]));
        if (max) modeCaps(rows, limits, "Input", compare);
        else compare("max_input", String(limits.context_window), tokens(row(rows, "Max Input Length")?.[1]));
      });
      if (max && (limits.max_output || limits.modes)) check(id, "max_output", (compare) => modeCaps(rows, limits, "Output", compare));
      else if (limits.max_output) check(id, "max_output", (compare) =>
        compare("max_output", String(limits.max_output), tokens(row(rows, "Max Output Length")?.[1])));
    }
    if (price?.page === pageId) check(id, "price", (compare) =>
      max ? qwenMax(body, price, compare) : studioPrice(matches ? body : "", id, price, compare));
    if (price?.web_search_page === pageId) check(id, "price", (compare) => {
      const tools = htmlTable(section(body, "## Billing details"), ["Strategy or tool", "Where the price applies", "Price per 1,000 calls"]);
      const search = unique(tools.filter(([tool, scope]) => tool?.split(", ").includes("`web_search`") && scope === "International deployment scope: Singapore"));
      compare("web_search_per_1000", price.web_search_per_1000!, dollars(search?.[2]), true);
    }, price.page);
    if (cache?.page === pageId) {
      const text = section(body, "## Limits");
      const minimum = unique([...text.matchAll(/The cached prefix must contain at least ([\d,]+ tokens)\./g)]);
      const count = unique([...text.matchAll(/Each request keeps at most the last (\d+) valid breakpoints\./g)]);
      const ttl = unique([...text.matchAll(/TTL can only be `(\d+[mh])` or `(\d+[mh])`\./g)]);
      if (cache.min_tokens) check(id, "min_tokens", (compare) => compare("min_tokens", String(cache.min_tokens), tokens(minimum?.[1])));
      if (cache.max_breakpoints) check(id, "max_breakpoints", (compare) => compare("max_breakpoints", String(cache.max_breakpoints), count?.[1]));
      const [short, long] = cache.lifetimes ?? [];
      if (short) check(id, "cache_short", (compare) => compare("cache_short", short, ttl?.[1]));
      if (long) check(id, "cache_long", (compare) => compare("cache_long", long, ttl?.[2]));
    }
  }
}

// The API spec supplies the precise maximum. Require the exact model in the request enum,
// avoiding an example, a default, or another schema's max_tokens.
function apiMaximum(body: string, id: string): string | undefined {
  const request = unique(body.split(/^ *ChatCompletionLanguageRequest:\n/m).slice(1))?.split(/^ {4}\S/m)[0] ?? "";
  const property = (key: string) => unique(request.split("\n        " + key + ":\n").slice(1))?.split(/^ {8}\S/m)[0] ?? "";
  const list = property("model").split("          enum:\n")[1]?.split("\n");
  if (!list?.includes("            - " + id)) return undefined;
  return unique([...property("max_tokens").matchAll(/^ {10}maximum: (\d+)$/gm)])?.[1];
}

function glm({ file, body, pageId, check }: MarkdownPage): void {
  for (const [id, { limits, row: name }] of Object.entries(file.models)) {
    if (!limits) continue;
    if (limits.page === pageId) {
      const cn = file.id === "zhipuai-docs";
      const model = cn ? row(pipeTable(section(body, "## 推荐模型"), ["模型", "特点", "上下文", "最大输出"]), name) : undefined;
      const code = unique([...body.matchAll(/^\* \*\*Model Code\*\*：(.+)$/gm)])?.[1];
      const card = (label: string) => code?.split("/").includes("`" + id + "`") ?
        unique(body.split("> [card] " + label + "\n>\n> ").slice(1))?.split("\n")[0] : undefined;
      const context = cn ? model?.[2] : card("Context Length");
      const output = cn ? model?.[3] : card("Maximum Output Tokens");
      check(id, "input_window", (compare) => compare("context_window", String(limits.context_window), tokens(context)));
      // GLM uses binary K for output, decimal M for context.
      check(id, "max_output", (compare) => compare("max_output", String(limits.max_output),
        output && /^\d+K$/.test(output) ? String(Number(output.slice(0, -1)) * 1024) : tokens(output)));
    }
    if (limits.max_output_page === pageId) check(id, "max_output", (compare) =>
      compare("max_tokens.maximum", String(limits.max_output), apiMaximum(body, id)), limits.page);
  }
}

export function checkTableDocsSet(input: MarkdownInput): ProviderDocsSetCheck {
  const reader = input.file.id === "meta-docs" ? meta : input.file.id === "alibaba-docs" ? alibaba : glm;
  return checkMarkdownSet(input, reader);
}
