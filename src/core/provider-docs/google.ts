// Gemini Developer API Markdown with HTML tables. Read only the paid token columns in the named model and tier.
// The checker can withdraw an authored quantity, never supply a replacement value from the network.
import { millionths, type DocsRecord, type ProviderDocsFile, type ProviderDocsSetCheck } from "../provider-docs.ts";
import { cleanText, parseTokenSize } from "./page-text.ts";
import { checkMarkdownSet, unique, words, type Compare, type MarkdownInput } from "./markdown.ts";

interface Section { title: string; id: string; body: string }
// A heading's text and its id, where it has one.
const HEADING = /^(.*?)(?:\s+{#([^{}\s]+)})?\s*$/;
type Schedule = NonNullable<NonNullable<DocsRecord["price"]>["scheduled_cache_write"]>;

// The caching page corroborates the non-Batch write schedule in one section and two of its subsections. Elsewhere on
// the page, the warning callout and the implicit caching paragraph restate it.
const CHANGES = "gemini-4-caching-pricing-changes";
const WHAT_CHANGES = "caching-changes-jan-2027";
const UNCHANGED = "caching-unchanged-jan-2027";
const OPT_OUT_SECTION = "opt-out-cache-writes";
// The authored quote is the first sentence of the Batch bullet. The reader pins the rest so the complete bullet must stand.
const BATCH_LATER = "Batch API support for the updated caching model will follow in a future update.";
// A factor of a rate: 1.25x, or a percentage of a rate or a number of times a rate (150% of the base input rate, one and
// a half times the base input rate). A discount in percent and a rate limit are not rates.
const FACTOR = "\\b(?:\\d+(?:\\.\\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)(?: and (?:a )?(?:half|quarter))? ?";
const RATES = new RegExp("\\b\\d+(?:\\.\\d+)? ?[x×](?![\\p{L}\\p{N}])|" + FACTOR +
  "(?:(?:%|percent\\b) of|times\\b) (?:the |your )?(?:[\\p{L}'’-]+ ){0,3}?(?:rates?|prices?)\\b(?![\\s-]+limits?\\b)", "gu");
const CACHE_WRITES = /\bcache[- ]writes?\b/i;
const rates = (text: string) => [...text.matchAll(RATES)].length;
// A heading in scope is a label or a statement. A label is a topic, one of the listed questions, or the instruction to
// turn cache writes off, and states nothing. Any other heading states something and must be supported like prose, so an
// attached clause, an unlisted wording or a synonym holds the schedule rather than renewing it.
// A topic is phrases of topic words joined by and, or, by, for, per, of, in, on or a comma. A plural that can read as a
// verb ends its phrase, a number is only a Gemini version, and input and output name a topic only as a pair.
const TOPIC_WORD = "(?:upcoming|gemini \\d+(?:\\.\\d+)?|cach(?:e|ed|ing)|pric(?:e|ing)|billing|cost|rate|limit|change|update|impact|" +
  "workloads?|read|discount|storage|overview|summary|details|timeline|input and output)";
const TOPIC_END = "(?:costs|rates|limits|changes|updates|prices|charges|reads|discounts)";
const PHRASE = `(?:${TOPIC_WORD}(?: ${TOPIC_WORD})*(?: ${TOPIC_END})?|${TOPIC_END})`;
const TOPIC = new RegExp(`^${PHRASE}(?:(?:,| (?:and|or|by|for|per|of|in|on))+ ${PHRASE})*$`, "i");
const QUESTION = new RegExp("^what (?:changes|will change|stays the same|remains the same|remains unchanged|does not change|" +
  "doesn['’]t change|is not covered here|gets billed|is billed)(?: on (?:\\p{L}+ \\d{1,2}, \\d{4}|\\d{4}-\\d{2}-\\d{2}))?$", "iu");
// The instruction names the writes as the page does: cache writes, new cache writes or paid cache writes.
const OPT_OUT = /^(?:how to )?(?:opt(?:ing)? out of|turn(?:ing)? off|disabl(?:e|ing)) (?:(?:new|paid) ){0,2}cache writes$/i;
const label = (heading: string) => TOPIC.test(heading) || QUESTION.test(heading) || OPT_OUT.test(heading);
// Outside the changes section, a heading or prose can name a charge or describe the write it bills.
const CACHE_CHARGE = /\bcach(?:e|ing)[- ](?:charges?|costs?|fees?|surcharges?)\b/i;
const WRITE_ACTION = /\b(?:add|writ)\w* (?:[\p{L}-]+ )?(?:to|into) the cache\b|\bcaching (?:[\p{L}-]+ ){0,2}tokens\b/iu;
// A charge qualified only by a request population can name a topic or instruction ("Reducing caching costs
// for ... requests"). A predicate before or after the qualifier makes a claim, regardless of its verb.
const REQUEST_TOPIC = new RegExp("^(?:[\\p{L}-]+ing |how to [\\p{L}-]+ )?(?:the )?" + CACHE_CHARGE.source +
  " (?:for|per|on|by) (?:[\\p{L}\\p{N}'’-]+ )*requests?[.!?]?$", "iu");
const EXEMPTION = new RegExp("\\b(?:free|exempt\\w*|exclu(?:de[ds]?|ding|sion)|waive[ds]?|unaffected|unbilled|uncharged)\\b|" +
  "\\b(?:no|not|never|none|nothing|zero|without|\\w+n['’]t)[\\s-]+(?:[^\\s-]+[\\s-]+){0,3}?" +
  "(?:charg\\w*|cost\\w*|bill\\w*|fees?|surcharges?|pa(?:y\\w*|id)|pric\\w*|rates?|affected|part of|appl(?:y|ies)|subject to)\\b", "i");
const BASIS = /\b(?:base|input|output)[\s-]+(?:[\p{L}'’]+[\s-]+)?(?:rates?|prices?|priced)\b(?![\s-]+limits?\b)|\bas (?:input|output)\b/iu;
const AMOUNT = new RegExp(FACTOR + "(?:[x×](?![\\p{L}\\p{N}])|%|percent\\b|times\\b)(?! (?:read discount|discount on (?:cached )?reads)\\b)|[$€£] ?\\d", "u");
const sentences = (text: string) => text.split(/(?<=[.!?]) +/);
function charged(sentence: string): boolean {
  const named = CACHE_CHARGE.test(sentence);
  if (!named && !WRITE_ACTION.test(sentence)) return false;
  if (EXEMPTION.test(sentence) || BASIS.test(sentence) || AMOUNT.test(sentence)) return true;
  return named && (/\bzero\b/i.test(sentence) || /\brequests?\b/i.test(sentence) && !REQUEST_TOPIC.test(sentence));
}
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// The supported statements, sentence by sentence, each sentence complete. {date} is the start in its long or ISO form,
// {rate} the write multiplier in at most six places, {a|b} one of the listed wordings. {label} on a bullet stating no
// rate, {title} and {see} (an optional reference) are free wording that may not name cache writes or state a
// multiplier. The first five stand once each in the changes section, the paid write rule whole under What changes, and
// with the next six they are the only statements the section may hold. The last two are the warning callout and the
// implicit caching paragraph, which restate the schedule.
const SLOTS: Record<string, string> = {
  "{date}": "(?<date>.+?)", "{rate}": "(?<rate>\\d+(?:\\.\\d{1,6})?)x", "{version}": "\\d+(?:\\.\\d+)?",
  "{label}": "(?<free>[^:]+)", "{title}": "(?<free>.+)", "{see}": "(?: \\(see (?<free>[^()]+)\\))?",
  "{when}": "(?: (?:ahead of time|in advance|before then|before that date|at any time|on any request))?",
};
const compileShape = (shape: readonly string[]) => shape.map((text) => ({
  pattern: new RegExp("^" + text.split(/({[^{}]*})/).map((part) => SLOTS[part] ??
    (/^{.*\|.*}$/.test(part) ? "(?:" + part.slice(1, -1).split("|").map(escape).join("|") + ")" : escape(part))).join("") + "$"),
  rates: rates(text.replace("{rate}", "1x")),
}));
const SUPPORTED = [
  ["Paid cache writes: Tokens written to the cache are billed at {rate} your service tier's base input rate.",
    "You can turn off cache writes on any request."],
  ["Automatic caching: Caching stays enabled by default.",
    "Without any request changes, eligible context is written to the cache with a 5-minute TTL at the {rate} write rate."],
  ["Cache read pricing: Cached reads remain at a 95% discount (0.05x of your service tier's base input rate)."],
  ["Single-turn or unique-prompt workloads that rarely repeat context will pay {rate} on cacheable input tokens starting " +
    "{date}, unless you turn off cache writes."],
  ["For workloads that do not benefit from caching, disable new cache writes on a request to pay your service tier's base " +
    "input rate (1.0x) instead of {rate}.", "Opting out {disables|stops} new cache writes for that turn " +
    "{while still allowing cached-read lookups for prefixes already in the cache|but still reads prefixes that are already cached}."],
  ["Starting {date}, prompt caching behavior and pricing will update for all Gemini 4 models on the Gemini API."],
  ["{label}: Once context is written to the cache, it stays eligible for the 95% read discount for a default minimum window " +
    "(TTL) of 5 minutes.", "This improves cache-hit predictability for workloads that repeat prefixes, such as agent loops."],
  ["{label}: Caching behavior and pricing do not change for Gemini 3 or earlier models."],
  ["Workloads that reuse prefixes across turns, such as chats, coding assistants, and agent loops, continue to get the 95% " +
    "discount on cached reads as the cache lifetime refreshes."],
  ["You can add {`cache_control`|cache_control} to your requests{when}.", "It takes effect when paid cache writes begin on {date}."],
  ["On the Interactions API, {`cache_control`|cache_control} is input-only and {is not|not} stored or inherited across " +
    "{`previous_interaction_id`|previous_interaction_id} turns.", "Pass it on every turn where you want to disable cache writes."],
  ["Starting {date}, cache writes on all Gemini 4 models cost {rate} your service tier's base input rate.",
    "In exchange, prompt caching becomes more predictable with a default minimum 5-minute TTL for the 95% read discount (0.05x).",
    "You can {opt out of|turn off|disable} cache writes{when}.", "See {title}."],
  ["Implicit caching is enabled by default on all Gemini {version} and newer models.",
    "When a request matches a cached prefix above the model's token floor, the API bills those tokens at the cached input rate.",
    "{You pay no|There are no} storage fees.", "Cache writes have no surcharge today.",
    "Starting {date}, cache writes on all Gemini 4 models cost {rate} your service tier's base input rate{see}."],
].map(compileShape);
// The opt-out note reminding callers that Batch API rejects cache_control and uses implicit caching only.
// It names Batch API without contradicting the exemption, so it is the one other Batch statement allowed in the section.
const BATCH_OPT_OUT = compileShape([
  "Do not pass {`cache_control`|cache_control} in Batch API requests.",
  "Batch API rejects {`cache_control`|cache_control} with HTTP {`400`|400} ({`INVALID_ARGUMENT`|INVALID_ARGUMENT}) " +
    "because it only supports automatic implicit caching (and explicit {`cached_content`|cached_content} on supported " +
    "Gemini 3 and Gemini 2.5 models via {`generateContent`|generateContent}).",
]);
type Shape = (typeof SUPPORTED)[number];

// The slots of a statement that has the shape, sentence for sentence, with no other multiplier; undefined otherwise.
function fit(shape: Shape, text: string): Record<string, string>[] | undefined {
  const parts = sentences(text);
  if (parts.length !== shape.length) return undefined;
  const slots: Record<string, string>[] = [];
  for (const [index, sentence] of shape.entries()) {
    const part = parts[index]!;
    const match = sentence.pattern.exec(part);
    if (!match || rates(part) !== sentence.rates || CACHE_WRITES.test(match.groups?.free ?? "")) return undefined;
    slots.push({ ...match.groups });
  }
  return slots;
}
// Any month name or numeric date. Only the start in its long or ISO form may remain.
const DATE_LIKE = new RegExp("\\b(?:January|February|March|April|May|June|July|August|September|October|November|December|" +
  "Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\\b|\\b\\d{1,4}[/.-]\\d{1,2}[/.-]\\d{1,4}\\b");
// A dated statement on caching that names the scheduled family dates the change.
const FAMILY = /\bGemini 4(?![.\d])/;

// A callout is a quote whose first line names its kind. That line opens the callout and states nothing.
const CALLOUT = /^\*\*(?:Caution|Important|Info|Note|Warning):\*\*$/;
// A code tab is its language alone in the paragraph above the code.
const CODE_TAB = /^(?:Python|JavaScript|REST)$/;

// `fresh` marks a statement that starts a block: after a heading, code, or the line that opens a callout.
interface Statement { section: string; under: string; text: string; item: boolean; heading?: boolean; fresh?: boolean }

// A page's statements outside code: headings, paragraphs, and list items in any marker or indentation, each with its
// `##` section and `###` subsection. A list item keeps its lazy continuation lines, its deeper lines, and indented
// lines after a blank line. A quote is read like the rest of the page, as blocks of its own: it ends at a blank line
// outside it, with any code open in it, and its headings start no section.
function statements(body: string): Statement[] {
  const found: Statement[] = [];
  let section = "";
  let under = "";
  let open: { indent: number; item: boolean; lines: string[]; fresh: boolean } | undefined;
  let fence: { mark: string; quoted: boolean } | undefined;
  let quoted = false;
  let blank = false;
  let fresh = true;
  const close = () => {
    if (open) found.push({ section, under, text: words(open.lines.join("\n")), item: open.item, fresh: open.fresh });
    open = undefined;
  };
  for (const raw of body.split(/\r?\n/)) {
    const quote = /^(?: {0,3}>)+ ?/.exec(raw)?.[0] ?? "";
    const line = raw.slice(quote.length);
    if (fence && (quote || !fence.quoted)) {
      if ((fence.quoted ? line : raw).trim().startsWith(fence.mark)) fence = undefined;
      continue;
    }
    fence = undefined;
    const opens: boolean = !!quote && !quoted;
    if (opens || quoted && !raw.trim()) {
      close();
      blank = false;
      quoted = opens;
    }
    if (opens && CALLOUT.test(line.trim())) {
      fresh = true;
      continue;
    }
    const indent = line.length - line.trimStart().length;
    const code = /^\s*(`{3,}|~{3,})/.exec(line);
    const heading = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line);
    const bullet = /^\s*(?:[*+-]|\d{1,9}[.)])\s+(.*)$/.exec(line);
    if (code || heading) {
      close();
      blank = false;
      fresh = true;
      if (code) {
        fence = { mark: code[1]!, quoted: !!quote };
        const tab = found.at(-1);
        if (tab && !tab.heading && !tab.item && CODE_TAB.test(tab.text)) found.pop();
      }
      if (heading) {
        const [, title, id = words(title!)] = HEADING.exec(heading[2]!)!;
        if (heading[1] === "##" && !quote) [section, under] = [id, ""];
        if (heading[1] === "###" && !quote) under = id;
        found.push({ section, under, text: words(title!), item: false, heading: true });
      }
    } else if (!line.trim()) {
      blank = true;
      if (!open?.item) close();
    } else {
      const continues = open && (blank ? indent >= open.indent + 2 : open.item ? !bullet || indent > open.indent : !bullet);
      if (continues) open!.lines.push(line);
      else {
        close();
        open = { indent, item: !!bullet, lines: [bullet ? bullet[1]! : line], fresh };
        fresh = false;
      }
      blank = false;
    }
  }
  close();
  return found;
}

// The authored schedule fields the caching page does not support completely. Any gap or contradiction holds the price
// on its last date; the caching page never withdraws it. The scope is the changes section and the restatements beside
// it (see checkGoogleDocsSet). In it, the exemption must be the one complete Batch statement under its subsection, What
// changes must list the paid write rule and one other item only, the first five supported statements must stand once
// each, and the section may hold no other statement apart from headings. Every statement stating a multiplier, naming
// cache writes or restating the write charge, and every heading in scope other than a label, must have a supported shape
// at the start and multiplier.
// No statement may name Batch outside the exemption, any other service tier, or a model with this schedule, and every
// date must be the start.
function unsupported(
  said: Statement[] | undefined, restated: Statement[], quote: string | undefined, price: NonNullable<DocsRecord["price"]>,
  models: RegExp, pricing: Set<Statement>,
): [string, string][] {
  const schedule: Schedule = price.scheduled_cache_write!;
  if (!said || !quote) return [["exclude_batch", "true"]];
  const start = new Date(schedule.from + "T00:00:00Z").toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" });
  const scope = [...said, ...restated];
  const tiers = new RegExp(`\\b(?:${["standard", ...(price.service_tiers ?? []).map((t) => t.tier)].join("|")})\\b`, "i");
  const exemption = said.filter((s) => s.item && s.under === UNCHANGED && s.text === words(quote) + " " + BATCH_LATER);
  const batchNote = said.filter((s) => !s.heading && !s.item && s.under === OPT_OUT_SECTION && !!fit(BATCH_OPT_OUT, s.text));
  const batch = exemption.length !== 1 || batchNote.length > 1 ||
    scope.some((s) => s !== exemption[0] && s !== batchNote[0] && /batch/i.test(s.text));
  const dated = (text: string) => DATE_LIKE.test(text.replaceAll(start, "").replaceAll(schedule.from, ""));
  let from = !said.some((s) => s.text.includes(start) || s.text.includes(schedule.from)) || scope.some((s) => dated(s.text));
  const paid = unique(said.filter((s) => s.item && s.under === WHAT_CHANGES && s.text.startsWith("Paid cache writes:")));
  const changes = said.filter((s) => s.under === WHAT_CHANGES);
  let input = !paid || !fit(SUPPORTED[0]!, paid.text) || changes.length !== 3 || changes.filter((s) => s.item).length !== 2 ||
    said.some((s) => !s.heading && s !== exemption[0] && s !== batchNote[0] && !SUPPORTED.slice(0, 11).some((shape) => fit(shape, s.text))) ||
    scope.some((s) => tiers.test(s.text) || models.test(s.text)) ||
    SUPPORTED.slice(0, 5).some((shape) => said.filter((s) => fit(shape, s.text)).length !== 1);
  const priced = (s: Statement) => s !== exemption[0] && s !== batchNote[0] && (s.heading ? !label(s.text) : pricing.has(s));
  for (const { text } of scope.filter(priced)) {
    const slots = SUPPORTED.map((shape) => fit(shape, text)).find(Boolean);
    if (!slots) input = true;
    for (const { date, rate } of slots ?? []) {
      if (date !== undefined && date !== start && date !== schedule.from) from = true;
      if (rate !== undefined && millionths(rate) !== millionths(schedule.input_factor)) input = true;
    }
  }
  return [
    ...(batch ? [["exclude_batch", "true"] as [string, string]] : []),
    ...(from ? [["from", start] as [string, string]] : []),
    ...(input ? [["input_factor", schedule.input_factor] as [string, string]] : []),
  ];
}

function sections(body: string): Section[] {
  return body.split(/^## /m).slice(1).flatMap((section) => {
    const line = section.split("\n")[0]!;
    const [, title, id] = HEADING.exec(line)!;
    return id ? [{ title: words(title!).replace(/ 🍌$/, ""), id, body: section.slice(line.length) }] : [];
  });
}

const TABLE_TAG = /(<\/?(?:table|thead|tbody|tr|th|td)\b[^>]*>)/i;

// The rows under the header of the one table in the text. Google serves one shape: tags without attributes, a header
// row, and body rows of as many filled cells. It puts the first body row in header cells too. Any other table tag in
// the text, or text between the cells, leaves the table unread.
function table(text: string, header: readonly string[]): string[][] {
  const parts = text.split(TABLE_TAG).slice(1, -1).map((part) => part.trim());
  const shape = parts.map((part, index) => index % 2 && part ? "*" : part).join("");
  const row = (cell: string) => `<tr>(?:<${cell}>\\*</${cell}>){${header.length}}</tr>`;
  const served = new RegExp(`^<table><thead>${row("th")}</thead><tbody>(?:${row("th")}|${row("td")})(?:${row("td")})*</tbody></table>$`);
  if (!served.test(shape)) return [];
  const cells = parts.filter((part, index) => index % 2 && part);
  const rows = Array.from({ length: cells.length / header.length }, (_, index) => cells.slice(index * header.length, (index + 1) * header.length));
  return rows[0]!.every((cell, index) => cell === header[index]) ? rows.slice(1) : [];
}

// A section's price tabs. A tab is its name, one word alone in a paragraph, directly above its table. Only the
// Contributor tab has a callout between them. A table without a name, a name without a table, or a table in another
// shape leaves every tab unread.
function priceTabs(text: string): { name: string; body: string }[] {
  const parts = text.split(/^(<table>\n[\s\S]*?\n<\/table>)$/m);
  const prose = parts.filter((_, index) => index % 2 === 0);
  const names = prose.flatMap((part) => part.match(/(?<=\n\n)[A-Z][a-z]+(?=\n\n)/g) ?? []);
  const tabs = prose.slice(0, -1).flatMap((part, index) => {
    const name = /\n\n([A-Z][a-z]+)\n\n(?:(?<=\nContributor\n\n)(?:>.*\n)+\n)?$/.exec(part)?.[1];
    return name ? [{ name: name.toLowerCase(), body: parts[index * 2 + 1]! }] : [];
  });
  return tabs.length === prose.length - 1 && tabs.length === names.length && !prose.some((part) => TABLE_TAG.test(part)) ? tabs : [];
}

function limitsOf(page: Section[], id: string): { input?: string; output?: string } {
  const model = unique(page.filter((s) => s.title === id && s.id === id));
  // The model's properties stand above any subsection. Gemini Omni Flash has its price table in one.
  const rows = table(model?.body.split(/^### /m)[0] ?? "", ["Property", "Description"]);
  const code = unique(rows.filter(([label]) => label === "Model code"))?.[1];
  if (!code || words(code).replace(/^Gemini API /, "") !== "`" + id + "`") return {};
  const raw = unique(rows.filter(([label]) => /^(?:Token (?:and (?:session|audio) )?limits|Limits)(?:\[\[\*\]\]\(\/docs\/tokens\))?$/.test(label!)))?.[1];
  if (!raw) return {};
  // Each limit is a paragraph: its name, and its size on the next line.
  const limits = raw.split(/\n\s*\n/).map(words);
  const size = (label: RegExp): string | undefined => {
    const line = unique(limits.filter((text) => label.test(text)));
    if (!line) return undefined;
    const tokens = line.replace(label, "").replace(/ tokens$/, "")
      .replace(/ \(default synchronous\) \/ up to [\d,]+ \(with long decode\)$/, "")
      .replace(/ \(default per request\) \/ up to [\d,]+ \(shared across the unified 1M-token context window\)$/, "");
    return parseTokenSize(tokens + " tokens")?.toString();
  };
  return {
    input: size(/^(?:Context window \(unified input and output token limit\)|Input token limit) /),
    output: size(/^(?:Max output|Output token limit) /),
  };
}

function checkPrice(
  page: Section[], pageWords: string, id: string, record: DocsRecord, quotes: ProviderDocsFile["quotes"], compare: Compare,
): void {
  const price = record.price!;
  const section = unique(page.filter((item) => item.title === record.row));
  const text = section?.body ?? "";
  const tabs = priceTabs(text);
  const transcription = id === "gemini-transcribe-1" || id === "gemini-transcribe-live-1";
  const decision = id === "gemini-decision-1" || id === "gemini-decision-2";
  const headingMatches = section?.id === (id === "gemini-decision-1" ? "gemini-decision" : id) && text.includes("[`" + id + "`]");
  const tiers = [
    { name: "standard", rows: price.rows },
    ...(price.batch ? [{ name: "batch", rows: price.batch }] : []),
    ...(price.service_tiers ?? []).map((tier) => ({ name: tier.tier, rows: tier.rows })),
  ];
  if (price.us_only || price.regional || price.fast ||
      price.service_tiers?.some((tier) => tier.from || tier.before || tier.label) ||
      tiers.some((tier) => tier.rows.some((row) => row.cache_write || row.prompt_over || row.prompt_up_to)) ||
      price.rows.some((row) => row.cache_write_5m || row.cache_write_1h)) {
    compare("pricing layout", "single-band token rates", undefined);
    return;
  }
  // Contributor pricing requires a separate data-sharing agreement and is not an API service tier.
  const available = tabs.map((tab) => tab.name).filter((name) => name !== "contributor");
  if (!headingMatches || available.sort().join(",") !== tiers.map(({ name }) => name).sort().join(",")) {
    compare("model and service tiers", record.row, undefined);
    return;
  }
  for (const { name, rows } of tiers) {
    const body = unique(tabs.filter((tab) => tab.name === name))?.body;
    const cells = table(body ?? "", ["Feature", "Free Tier", "Paid Tier, per 1M tokens in USD"]);
    const paid = (label: RegExp): string | undefined => {
      const row = unique(cells.filter(([key]) => label.test(key!)));
      return row ? words(row[2]!) : undefined;
    };
    const rate = (cell: string | undefined, modality?: string): string | undefined => {
      if (!cell) return undefined;
      if (transcription) {
        const match = /^\$(\d+(?:\.\d{1,6})?) or \$\d+(?:\.\d+)?\/min\* \((audio|text)\)$/.exec(cell);
        return match && match[2] === modality ? match[1] : undefined;
      }
      return /^\$(\d+(?:\.\d{1,6})?)$/.exec(cell)?.[1];
    };
    const row = unique(rows);
    if (!row) {
      compare(name + ".rows", "one price band", undefined);
      continue;
    }
    const input = paid(/^Input price(?: \(text, image, video, audio, PDF\))?$/);
    const output = paid(/^Output price(?: \(including thinking tokens\))?$/);
    compare(name + ".input", row.input, rate(input, "audio"), true);
    compare(name + ".output", row.output, decision && output === "Not applicable (0 output tokens)" ? "0" : rate(output, "text"), true);
    const cache = paid(/^Context caching price$/);
    if (row.cache_read !== undefined) {
      const read = cache?.replace(/ Implicit caching only \(explicit caching is not supported\)\.$/, "");
      compare(name + ".cache_read", row.cache_read, rate(read), true);
    } else if (cache && cache !== "Not available") {
      compare(name + ".cache_read", "no cache price", undefined);
    }
    if (price.web_search_per_1000 && (name === "standard" || name === "priority")) {
      const search = paid(/^Grounding with Google Search\*$/);
      const cost = /then \$(\d+(?:\.\d{1,6})?) per 1,000 search queries\b/.exec(search ?? "")?.[1];
      compare(name + ".web_search_per_1000", price.web_search_per_1000, cost, true);
    }
  }
  const schedule = price.scheduled_cache_write;
  if (schedule) {
    const match = unique([...pageWords.matchAll(/Starting ([A-Za-z]+ \d+, \d{4}), cache writes on all Gemini 4 models cost (\d+(?:\.\d{1,6})?)x your service tier's base input rate\./g)]);
    const start = new Date(schedule.from + "T00:00:00Z").toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" });
    compare("scheduled_cache_write.from", start, match?.[1]);
    compare("scheduled_cache_write.input_factor", schedule.input_factor, match?.[2], true);
  }
  if (price.audio_input && !transcription) {
    const quote = unique(quotes.filter((q) => q.states === "audio_input"));
    if (!quote || !words(text).includes(quote.text)) compare("audio_input", price.audio_input, undefined);
  }
}

export function checkGoogleDocsSet(input: MarkdownInput): ProviderDocsSetCheck {
  return checkMarkdownSet(input, ({ file, body, text, pageId, page, quotes, check }) => {
    const parts = sections(body);
    const all = pageId === "caching" ? statements(body) : [];
    const said = unique(parts.filter((s) => s.id === CHANGES)) && all.filter((s) => s.section === CHANGES);
    // Select pricing statements once for both scope and validation across all scheduled models. A rate restatement
    // outside the section also keeps the prose after it up to a heading, code, another callout or a table.
    const pricing = new Set<Statement>();
    for (const [index, restatement] of all.entries()) {
      const { text } = restatement;
      const rate = rates(text) > 0;
      if (rate || CACHE_WRITES.test(text) || sentences(text).some(charged)) pricing.add(restatement);
      if (restatement.section === CHANGES || restatement.heading || !rate) continue;
      for (const next of all.slice(index + 1)) {
        if (next.heading || next.fresh || /^(?:\||<table>)/.test(next.text)) break;
        pricing.add(next);
      }
    }
    // Outside the section, the scope is every statement naming cache writes or a factor of a rate, every heading or prose
    // restating the write charge, the prose kept by a restatement, and every dated statement on the scheduled family's caching.
    const restated = all.filter((s) => s.section !== CHANGES && (pricing.has(s) ||
      DATE_LIKE.test(s.text) && FAMILY.test(s.text) && /\bcach/i.test(s.text)));
    // The schedule covers all Gemini 4 models, so a statement naming one of the scheduled models may limit it.
    const scheduled = Object.entries(file.models).filter(([, record]) => record.price?.scheduled_cache_write);
    const models = new RegExp(`\\b(?:${scheduled.flatMap(([id, record]) => [id, record.row]).map(escape).join("|")})\\b`, "i");
    if (body && pageId === "pricing") {
      const expected = new Set([...Object.values(file.models).map((model) => model.row), ...file.not_taken.flatMap((group) => group.rows)]);
      const headings = new Set(parts.filter((s) => !["pricing-for-tools", "pricing-for-agents", "notes"].includes(s.id)).map((s) => s.title));
      for (const row of headings) if (!expected.has(row)) page.warnings.push("new on the page: " + cleanText(row));
      for (const row of expected) if (!headings.has(row)) page.warnings.push("gone from the page: " + row);
    }

    for (const [id, record] of Object.entries(file.models)) {
      if (record.limits?.page === pageId) {
        const { context_window, max_output } = record.limits;
        const limits = limitsOf(parts, id);
        if (context_window !== undefined) check(id, "input_window", (compare) => compare("input_window", String(context_window), limits.input));
        if (max_output !== undefined) check(id, "max_output", (compare) => compare("max_output", String(max_output), limits.output));
      }
      if (record.effort?.page === pageId) {
        const expected = record.effort.default;
        check(id, "default_effort", (compare) => {
          const line = unique(body.split("\n").filter((line) => line.startsWith("| " + id + " |")));
          const level = pageId === id
            ? /Fast default mode \(omit `thinking_level` or set `([A-Za-z]+)`\)/.exec(text)?.[1]?.toLowerCase()
            : /^\| [^|]+ \| On \(([a-z]+)\) \|/.exec(line ?? "")?.[1];
          compare("default_effort", expected, level);
        });
      }
      if (record.price?.page === pageId) {
        check(id, "price", (compare) => {
          checkPrice(parts, text, id, record, quotes, compare);
          for (const quote of quotes) {
            if (quote.states === "tier_schedule" && record.price!.scheduled_cache_write ||
                quote.states === "audio_input" && record.price!.audio_input ||
                quote.states === "web_search_per_1000" && record.price!.web_search_per_1000) {
              if (!text.includes(quote.text)) compare(quote.states, quote.text, undefined);
            }
          }
        });
      }
      if (record.price?.scheduled_cache_write && pageId === "caching") {
        const price = record.price;
        check(id, "price", (compare) => {
          const quote = unique(quotes.filter((q) => q.states === "tier_schedule"));
          for (const [field, expected] of unsupported(said, restated, quote?.text, price, models, pricing)) {
            compare("scheduled_cache_write." + field, expected, undefined);
          }
        }, record.price.page);
      }
    }
  });
}
