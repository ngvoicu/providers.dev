// Strict, pure live-page reader and comparator for OpenAI documentation (`data/authored/provider-docs/openai.yaml`).
//
// Rules:
// - Never publishes a number: returns structured check results that confirm, warn, or withdraw contradicted values.
// - Zero tolerance on table cells and model bullets: a price cell is `$8.00` (plain decimal up to 6 places, or exact
//   `-` where no write price is stated), a token count is a comma-grouped positive integer (`1,050,000`, `922,000`).
//   Anything else is `unreadable` — never repaired or guessed.
// - Quotes are matched word for word against `pageText(body)` with collapsed whitespace; any missing/reworded quote is
//   `unreadable` and names the guarded control when declared.
// - Pure: no file IO, no network calls, no clock.
import {
  authoredPageSha256,
  millionths,
  pageText,
  pureSha256,
  type CheckQuantity,
  type DocsDifference,
  type DocsRecord,
  type DocsUnreadable,
  type PageOutcome,
  type PageStatus,
  type ProviderDocsFile,
  type ProviderDocsPageCheck,
  type ProviderDocsSetCheck,
  type ProviderDocsValueCheck,
} from "../provider-docs.ts";
import { canonicalDocUrl, detectBotChallenge, htmlToMarkdown, looksLikeHtml, type FetchedDocPage } from "./page-text.ts";

export interface ExtractedMarkdownTable {
  heading: string | null;
  header: string[];
  rows: string[][];
}

const FLAGSHIP_11_HEADER = [
  "Model",
  "Short context input",
  "Short context output",
  "Short context cached input",
  "Short context 30m write",
  "Short context 12h write",
  "Long context input",
  "Long context output",
  "Long context cached input",
  "Long context 30m write",
  "Long context 12h write",
] as const;

const FLAGSHIP_4_HEADER = ["Model", "Input", "Output", "Cached input"] as const;
const SPECIALIZED_STD_HEADER = ["Category", "Model", "Input", "Output", "Cached input", "30m write", "12h write"] as const;
const SPECIALIZED_FAST_HEADER = ["Category", "Model", "Input", "Output", "Cached input"] as const;
const AUDIO_UNDERSTANDING_HEADER = ["Model", "Modality", "Input", "Cached input"] as const;
const MODEL_TEXT_TOKENS_HEADER = ["Metric", "Price", "Unit"] as const;

const PLAIN_DOLLAR = /^\$(0|[1-9][0-9]*)(?:\.([0-9]{1,6}))?$/;
const COMMA_INT = /^[1-9][0-9]{0,2}(?:,[0-9]{3})*$|^[1-9][0-9]*$/;

function cleanText(text: string, maxLen = 180): string {
  const collapsed = text.replace(/[\r\n\t]+/g, " ").replace(/[^\x20-\x7E\u00A0-\uFFFF]/g, "").replace(/\s+/g, " ").trim();
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 1)}…` : collapsed;
}

/** Parse a strict plain OpenAI dollar cell (`$8.00`, `$0.125`, `$0`, `$10`). Returns decimal string or null. */
export function parseOpenAiDollars(cell: string): string | null {
  const match = PLAIN_DOLLAR.exec(cell.trim());
  if (!match) return null;
  return match[2] !== undefined ? `${match[1]}.${match[2]}` : match[1]!;
}

/** True when a table cell is an explicit dash (`-`) indicating no price is stated. */
export function isOpenAiDash(cell: string): boolean {
  return cell.trim() === "-";
}

/** Parse a strict positive integer token count (`1,050,000`, `922,000`, `128000`). */
export function parseOpenAiCommaInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!COMMA_INT.test(trimmed)) return null;
  const value = Number(trimmed.replace(/,/g, ""));
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

const sameDollars = (a: string, b: string): boolean => millionths(a) === millionths(b);
const formatDollar = (decimal: string): string => `$${decimal}`;
const sameHeader = (actual: readonly string[], expected: readonly string[]): boolean =>
  actual.length === expected.length && actual.every((cell, i) => cell.trim().toLowerCase() === expected[i]!.toLowerCase());

function splitPipeRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|")) return null;
  const inner = trimmed.endsWith("|") ? trimmed.slice(1, -1) : trimmed.slice(1);
  return inner.split("|").map((cell) => cell.trim());
}

const isSeparatorRow = (cells: readonly string[]): boolean =>
  cells.length > 0 && cells.every((cell) => /^:?-{1,}:?$/.test(cell.replace(/\s+/g, "")));

/**
 * Extract every markdown pipe table along with the most recent markdown heading before it.
 * Ignores fenced code blocks and returns an error string if a table has a ragged row.
 */
export function extractAllMarkdownTables(
  markdown: string,
): { tables: ExtractedMarkdownTable[]; ragged: { heading: string | null; reason: string }[] } {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const tables: ExtractedMarkdownTable[] = [];
  const ragged: { heading: string | null; reason: string }[] = [];
  let heading: string | null = null;
  let inFence = false;
  let fenceChar = "";
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const ch = fenceMatch[1]![0]!;
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
      } else if (ch === fenceChar) {
        inFence = false;
        fenceChar = "";
      }
      i += 1;
      continue;
    }
    if (inFence) {
      i += 1;
      continue;
    }
    const headingMatch = /^#{1,6}\s+(.+?)\s*#*$/.exec(trimmed);
    if (headingMatch) {
      heading = headingMatch[1]!.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*\*/g, "").trim();
      i += 1;
      continue;
    }
    if (trimmed.startsWith("|") && i + 1 < lines.length) {
      const header = splitPipeRow(line);
      const sep = splitPipeRow(lines[i + 1]!);
      if (header && sep && header.length === sep.length && isSeparatorRow(sep)) {
        const rows: string[][] = [];
        let broken: string | null = null;
        let j = i + 2;
        while (j < lines.length && lines[j]!.trim().startsWith("|")) {
          const cells = splitPipeRow(lines[j]!);
          if (!cells || cells.length !== header.length) {
            broken = `table row ${rows.length + 1} under "${heading ?? "(top)"}" has ${cells?.length ?? 0} cells, expected ${header.length}`;
          } else {
            rows.push(cells);
          }
          j += 1;
        }
        if (broken) ragged.push({ heading, reason: broken });
        else tables.push({ heading, header, rows });
        i = j;
        continue;
      }
    }
    i += 1;
  }
  return { tables, ragged };
}

/** Extract list items under a given heading (`## Model details`); in HTML-converted output accept plain lines. */
function extractSectionBullets(markdown: string, targetHeading: string, format: "markdown" | "html"): string[] | null {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let inFence = false;
  let fenceChar = "";
  let inSection = false;
  let sectionLevel = 0;
  const bullets: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const ch = fenceMatch[1]![0]!;
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
      } else if (ch === fenceChar) {
        inFence = false;
        fenceChar = "";
      }
      continue;
    }
    if (inFence) continue;
    const hMatch = /^(#{1,6})\s+(.+?)\s*#*$/.exec(trimmed);
    if (hMatch) {
      const level = hMatch[1]!.length;
      const text = hMatch[2]!.trim();
      if (inSection && level <= sectionLevel) break;
      if (!inSection && text.toLowerCase() === targetHeading.toLowerCase()) {
        inSection = true;
        sectionLevel = level;
      }
      continue;
    }
    if (!inSection || trimmed.length === 0) continue;
    if (trimmed.startsWith("- ")) {
      bullets.push(trimmed.slice(2).trim());
    } else if (format === "html" && !trimmed.startsWith("|")) {
      bullets.push(trimmed);
    }
  }
  return inSection ? bullets : null;
}

const stripRowSuffix = (raw: string): string =>
  raw
    .replace(/\s*\(<272K context length\)\s*$/i, "")
    .replace(/\s*\((?:short|long) context\)\s*$/i, "")
    .trim();

type MutableValues = Record<string, Partial<Record<CheckQuantity, ProviderDocsValueCheck>>>;
type PartStatus = "confirmed" | "differs" | "unreadable";

function setValue(
  values: MutableValues,
  modelId: string,
  quantity: CheckQuantity,
  pageId: string,
  status: PageStatus,
  today: string,
  detail?: string,
): void {
  const bag = (values[modelId] ??= {});
  bag[quantity] = {
    page: pageId,
    status,
    confirmed: status === "confirmed" ? today : null,
    ...(detail ? { detail: cleanText(detail, 240) } : {}),
  };
}

function combineParts(parts: readonly PartStatus[]): PageStatus {
  if (parts.length === 0) return "unreadable";
  if (parts.includes("differs")) return "differs";
  if (parts.includes("unreadable")) return "unreadable";
  return "confirmed";
}

function pageFail(
  authored: ProviderDocsFile["pages"][string],
  fetched: Extract<FetchedDocPage, { ok: true }>,
  redirected: boolean,
  today: string,
  contentSha256: string,
  authoredHash: string,
  unreadable: DocsUnreadable[],
  warnings: string[],
): ProviderDocsPageCheck {
  return {
    url: authored.url,
    fetch_url: fetched.fetchUrl,
    final_url: fetched.finalUrl,
    redirected,
    read: authored.read,
    checked: today,
    confirmed: null,
    status: "unreadable",
    outcome: "unreadable",
    http_status: fetched.httpStatus,
    content_type: fetched.contentType,
    format: fetched.format,
    content_sha256: contentSha256,
    authored_sha256: authoredHash,
    matched_facts: 0,
    total_facts: 0,
    differences: [],
    unreadable,
    warnings,
  };
}

function markPageModelsUnreadable(
  file: ProviderDocsFile,
  pageId: string,
  values: MutableValues,
  today: string,
  detail: string,
): void {
  for (const [modelId, record] of Object.entries(file.models)) {
    if (record.limits?.page === pageId) {
      if (record.limits.context_window !== undefined || record.limits.max_input !== undefined) {
        setValue(values, modelId, "input_window", pageId, "unreadable", today, detail);
      }
      if (record.limits.max_output !== undefined) {
        setValue(values, modelId, "max_output", pageId, "unreadable", today, detail);
      }
    }
    if (record.price?.page === pageId) {
      setValue(values, modelId, "price", pageId, "unreadable", today, detail);
    }
    if (record.cache?.page === pageId) {
      if (record.cache.min_tokens !== undefined) setValue(values, modelId, "min_tokens", pageId, "unreadable", today, detail);
      if (record.cache.max_breakpoints !== undefined) setValue(values, modelId, "max_breakpoints", pageId, "unreadable", today, detail);
      if (record.cache.lifetimes && record.cache.lifetimes.length >= 1) setValue(values, modelId, "cache_short", pageId, "unreadable", today, detail);
      if (record.cache.lifetimes && record.cache.lifetimes.length >= 2) setValue(values, modelId, "cache_long", pageId, "unreadable", today, detail);
    }
    if (record.effort?.page === pageId) {
      setValue(values, modelId, "default_effort", pageId, "unreadable", today, detail);
    }
  }
}

function flagshipTierHeading(tier: string, label?: string): string | null {
  if (tier === "priority") return "Fast pricing data";
  if (tier === "flex") return "Flex pricing data";
  if (tier === "ultrafast") {
    if (label === "promotion") return "Ultrafast promotion pricing data";
    if (label === "list") return "Ultrafast list pricing data";
    if (label === undefined) return "Ultrafast pricing data";
  }
  return null;
}

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"] as const;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function ttlPattern(ttl: string): RegExp {
  const match = /^(\d+)([mh])$/.exec(ttl);
  if (!match) return new RegExp(`\\b${escapeRegExp(ttl)}\\b`, "i");
  const count = match[1]!;
  const unit = match[2] === "m" ? "minute" : "hour";
  return new RegExp(`(?:["'\`]${escapeRegExp(ttl)}["'\`]|\\b${escapeRegExp(ttl)}\\b|\\b${escapeRegExp(count)}[-\\s]${unit}s?\\b)`, "i");
}

function quoteMatchesAuthored(pageId: string, quote: ProviderDocsFile["quotes"][number], pageModels: readonly [string, DocsRecord][]): string | null {
  const normalized = quote.text.replace(/\s+/g, " ").trim();
  if (quote.states === "regional") {
    for (const [modelId, record] of pageModels) {
      if (record.price?.page === pageId && record.price.regional !== undefined) {
        const upliftPct = Number(((Number(record.price.regional) - 1) * 100).toPrecision(12));
        const pct = escapeRegExp(String(upliftPct));
        const pctMatch = upliftPct > 0 && new RegExp(`(?:\\b${pct}%\\s+uplift\\b|\\badds\\s+${pct}%)`, "i").test(normalized);
        const factorMatch = new RegExp(`\\b${escapeRegExp(record.price.regional)}[x×]`, "i").test(normalized);
        if (!pctMatch && !factorMatch) {
          return `quote for regional does not match ${record.price.regional}x (${upliftPct}% uplift) (${modelId})`;
        }
      }
    }
  } else if (quote.states === "web_search_per_1000") {
    const match = /\$([0-9]+(?:\.[0-9]+)?)\s*(?:\/\s*1k\b|(?:USD\s+)?per\s+1,000\b)/i.exec(normalized);
    for (const [modelId, record] of pageModels) {
      if (record.price?.page === pageId && record.price.web_search_per_1000 !== undefined) {
        if (!match || !sameDollars(match[1]!, record.price.web_search_per_1000)) {
          return `quote for web_search_per_1000 does not match $${record.price.web_search_per_1000} per 1,000 calls (${modelId})`;
        }
      }
    }
  } else if (quote.states === "min_tokens") {
    for (const [modelId, record] of pageModels) {
      if (record.cache?.page === pageId && record.cache.min_tokens !== undefined) {
        const n = record.cache.min_tokens;
        const grouped = n.toLocaleString("en-US");
        if (!new RegExp(`\\b(?:${escapeRegExp(String(n))}|${escapeRegExp(grouped)})\\s+tokens\\b`, "i").test(normalized)) {
          return `quote for min_tokens does not state ${grouped} tokens (${modelId})`;
        }
      }
    }
  } else if (quote.states === "max_breakpoints") {
    for (const [modelId, record] of pageModels) {
      if (record.cache?.page === pageId && record.cache.max_breakpoints !== undefined) {
        const n = record.cache.max_breakpoints;
        const word = NUMBER_WORDS[n];
        const token = word ? `(?:${n}|${word})` : String(n);
        if (!new RegExp(`\\bup to ${token} cache (?:writes|breakpoints)\\b`, "i").test(normalized)) {
          return `quote for max_breakpoints does not state up to ${n} cache writes/breakpoints (${modelId})`;
        }
      }
    }
  } else if (quote.states === "default") {
    for (const [modelId, record] of pageModels) {
      if (record.cache?.page === pageId && record.cache.default !== undefined) {
        if (!/\bdefault\b/i.test(normalized) || !ttlPattern(record.cache.default).test(normalized)) {
          return `quote for default cache lifetime does not state ${record.cache.default} (${modelId})`;
        }
      }
    }
  } else if (quote.states === "lifetimes") {
    for (const [modelId, record] of pageModels) {
      if (record.cache?.page === pageId && record.cache.lifetimes !== undefined) {
        for (const ttl of record.cache.lifetimes) {
          if (!ttlPattern(ttl).test(normalized)) {
            return `quote for lifetimes does not state ${ttl} (${modelId})`;
          }
        }
      }
    }
  } else if (quote.states === "default_effort") {
    for (const [modelId, record] of pageModels) {
      if (record.effort?.page === pageId) {
        const effort = escapeRegExp(record.effort.default);
        const matches = new RegExp(`(?:defaults?\\s+to\\s+[\`"']?${effort}[\`"']?\\b|[\`"']?${effort}[\`"']?\\s*\\(default\\))`, "i").test(normalized);
        if (!matches) {
          return `quote for default_effort does not state default ${record.effort.default} (${modelId})`;
        }
      }
    }
  }
  return null;
}

function checkOpenAiPage(input: {
  file: ProviderDocsFile;
  pageId: string;
  fetched: FetchedDocPage;
  today: string;
  values: MutableValues;
}): ProviderDocsPageCheck {
  const { file, pageId, fetched, today, values } = input;
  const authored = file.pages[pageId]!;
  const authoredHash = authoredPageSha256(file, pageId);

  if (!fetched.ok) {
    const reason = cleanText(fetched.error);
    markPageModelsUnreadable(file, pageId, values, today, reason);
    return {
      url: authored.url,
      fetch_url: fetched.fetchUrl,
      final_url: fetched.finalUrl,
      redirected: fetched.redirected,
      read: authored.read,
      checked: today,
      confirmed: null,
      status: "unreadable",
      outcome: "fetch_failed",
      http_status: fetched.httpStatus,
      content_type: fetched.contentType,
      format: null,
      content_sha256: null,
      authored_sha256: authoredHash,
      matched_facts: 0,
      total_facts: 0,
      differences: [],
      unreadable: [{ target: pageId, reason }],
      warnings: [],
    };
  }

  const contentSha256 = fetched.contentSha256 ?? pureSha256(fetched.body);
  const warnings: string[] = [];
  const differences: DocsDifference[] = [];
  const unreadable: DocsUnreadable[] = [];

  const expectedCanon = canonicalDocUrl(authored.url);
  const finalCanon = canonicalDocUrl(fetched.finalUrl);
  const redirected = fetched.redirected || finalCanon !== expectedCanon;
  const bot = detectBotChallenge(fetched.body);
  if (bot) {
    const reason = `blocked by ${bot}`;
    markPageModelsUnreadable(file, pageId, values, today, reason);
    return pageFail(authored, fetched, redirected, today, contentSha256, authoredHash, [{ target: `${file.id}#${pageId}`, reason }], warnings);
  }
  if (finalCanon !== expectedCanon) {
    warnings.push(`moved to ${cleanText(finalCanon, 140)}`);
  }

  let body: string;
  if (fetched.format === "markdown") {
    if (looksLikeHtml(fetched.body)) {
      const reason = "markdown endpoint returned HTML, not markdown";
      markPageModelsUnreadable(file, pageId, values, today, reason);
      return pageFail(authored, fetched, redirected, today, contentSha256, authoredHash, [{ target: pageId, reason }], warnings);
    }
    body = fetched.body;
  } else {
    const converted = htmlToMarkdown(fetched.body);
    if (converted.canonicalUrl) {
      const htmlCanon = canonicalDocUrl(converted.canonicalUrl);
      if (htmlCanon !== expectedCanon && htmlCanon !== finalCanon) {
        const reason = `HTML canonical names another page (${cleanText(converted.canonicalUrl, 120)})`;
        markPageModelsUnreadable(file, pageId, values, today, reason);
        return pageFail(authored, fetched, redirected, today, contentSha256, authoredHash, [{ target: pageId, reason }], warnings);
      }
      if (htmlCanon !== expectedCanon && !warnings.some((w) => w.startsWith("moved to "))) {
        warnings.push(`moved to ${cleanText(htmlCanon, 140)}`);
      }
    }
    body = converted.markdown;
  }

  if (body.trim().length === 0) {
    const reason = "page body is empty";
    markPageModelsUnreadable(file, pageId, values, today, reason);
    return pageFail(authored, fetched, redirected, today, contentSha256, authoredHash, [{ target: pageId, reason }], warnings);
  }

  const normalizedWords = pageText(body).replace(/\s+/g, " ");
  let totalFacts = 0;
  let matchedFacts = 0;

  // 1. Verbatim quotes anchored on this page.
  const allModels = Object.entries(file.models);
  const pageQuotes = file.quotes.filter((quote) => quote.page === pageId);
  const quoteMatched = new Map<number, boolean>();
  for (const [idx, quote] of pageQuotes.entries()) {
    totalFacts += 1;
    const needle = quote.text.replace(/\s+/g, " ").trim();
    const ok = normalizedWords.includes(needle);
    if (!ok) {
      quoteMatched.set(idx, false);
      const preview = cleanText(needle, 90);
      unreadable.push({
        target: `${pageId}#quote.${quote.states}`,
        reason: `quote missing or reworded for ${quote.states}: "${preview}"`,
        ...(quote.control ? { control: quote.control } : {}),
      });
      if (quote.control) {
        warnings.push(`quote missing or reworded for ${quote.states} (check ${quote.control})`);
      }
      continue;
    }
    const authoredMismatch = quoteMatchesAuthored(pageId, quote, allModels);
    if (authoredMismatch) {
      quoteMatched.set(idx, false);
      unreadable.push({
        target: `${pageId}#quote.${quote.states}`,
        reason: authoredMismatch,
        ...(quote.control ? { control: quote.control } : {}),
      });
      if (quote.control) {
        warnings.push(`${authoredMismatch} (check ${quote.control})`);
      }
      continue;
    }
    quoteMatched.set(idx, true);
    matchedFacts += 1;
  }
  const quotesOkForState = (state: ProviderDocsFile["quotes"][number]["states"]): boolean | null => {
    const indices = pageQuotes.map((q, idx) => (q.states === state ? idx : -1)).filter((idx) => idx >= 0);
    if (indices.length === 0) return null;
    return indices.every((idx) => quoteMatched.get(idx) === true);
  };

  // 2. Pricing page tables.
  const pricingModels = Object.entries(file.models).filter(([, record]) => record.price?.page === pageId);
  if (pricingModels.length > 0) {
    const { tables, ragged } = extractAllMarkdownTables(body);
    const findUniqueByHeadingAndHeader = (
      heading: string,
      header: readonly string[],
    ): { table: ExtractedMarkdownTable } | { error: string } => {
      const bad = ragged.find((item) => item.heading?.toLowerCase() === heading.toLowerCase());
      if (bad) return { error: bad.reason };
      const underHeading = tables.filter((t) => t.heading?.toLowerCase() === heading.toLowerCase());
      if (underHeading.length === 0) return { error: `missing table under heading "${heading}"` };
      const matching = underHeading.filter((t) => sameHeader(t.header, header));
      if (matching.length === 0) return { error: `unexpected header row under "${heading}": ${cleanText(underHeading[0]!.header.join(" | "), 120)}` };
      if (matching.length > 1) return { error: `multiple matching tables (${matching.length}) under "${heading}"` };
      return { table: matching[0]! };
    };
    const findUniqueByHeader = (
      label: string,
      header: readonly string[],
    ): { table: ExtractedMarkdownTable } | { error: string } => {
      const matching = tables.filter((t) => sameHeader(t.header, header));
      if (matching.length === 0) {
        const groupedBad = ragged.find((item) => item.heading?.toLowerCase() === "grouped pricing table data");
        return { error: groupedBad ? groupedBad.reason : `missing ${label} table` };
      }
      if (matching.length > 1) return { error: `multiple matching ${label} tables (${matching.length})` };
      return { table: matching[0]! };
    };

    // A table under its own heading, else under the next heading the page has put it under (since 2026-12-11 the page
    // gives Batch and Flex one heading, "Batch pricing data", with a sub-heading each, and one Ultrafast table that
    // holds the promotional rates). The label in every message stays the first heading's.
    const findUnderFirstHeading = (headings: readonly string[], header: readonly string[]): { table: ExtractedMarkdownTable } | { error: string } => {
      const first = findUniqueByHeadingAndHeader(headings[0]!, header);
      if ("table" in first || !first.error.startsWith("missing table under heading")) return first;
      for (const heading of headings.slice(1)) {
        if (!tables.some((t) => t.heading?.toLowerCase() === heading.toLowerCase()) && !ragged.some((item) => item.heading?.toLowerCase() === heading.toLowerCase())) continue;
        return findUniqueByHeadingAndHeader(heading, header);
      }
      return first;
    };
    const std11 = findUniqueByHeadingAndHeader("Standard pricing data", FLAGSHIP_11_HEADER);
    const std4 = findUniqueByHeadingAndHeader("Standard pricing data", FLAGSHIP_4_HEADER);
    const batch11 = findUnderFirstHeading(["Batch pricing data", "Batch"], FLAGSHIP_11_HEADER);
    const flex11 = findUnderFirstHeading(["Flex pricing data", "Flex"], FLAGSHIP_11_HEADER);
    const fast11 = findUniqueByHeadingAndHeader("Fast pricing data", FLAGSHIP_11_HEADER);
    const ultra11 = findUniqueByHeadingAndHeader("Ultrafast pricing data", FLAGSHIP_11_HEADER);
    const ultraPromo11 = findUnderFirstHeading(["Ultrafast promotion pricing data", "Ultrafast pricing data"], FLAGSHIP_11_HEADER);
    const ultraList11 = findUniqueByHeadingAndHeader("Ultrafast list pricing data", FLAGSHIP_11_HEADER);
    const specStd = findUniqueByHeader("Specialized Standard pricing", SPECIALIZED_STD_HEADER);
    const specFast = findUniqueByHeader("Specialized Fast pricing", SPECIALIZED_FAST_HEADER);
    const audioUnderstanding = findUniqueByHeader("Audio understanding pricing", AUDIO_UNDERSTANDING_HEADER);
    // The factor of Standard a dated tier with no table of its own costs, as the page's matched tier_schedule sentence
    // states it ("Starting March 1, Ultrafast costs 6× the Standard rate"): the last such factor the sentences give.
    const scheduledFactor = ((): string | null => {
      let found: string | null = null;
      pageQuotes.forEach((quote, idx) => {
        if (quote.states !== "tier_schedule" || quoteMatched.get(idx) !== true) return;
        for (const match of quote.text.replace(/\s+/g, " ").matchAll(/\b([0-9]+(?:\.[0-9]+)?)\s*(?:×|x|times)\s+the Standard rate\b/gi)) found = match[1]!;
      });
      return found;
    })();

    if ("error" in std11) unreadable.push({ target: `${pageId}#Standard pricing data`, reason: std11.error });
    if ("error" in specStd) unreadable.push({ target: `${pageId}#Specialized Standard pricing`, reason: specStd.error });

    const flagshipTableOf = (heading: string): { table: ExtractedMarkdownTable } | { error: string } => {
      switch (heading) {
        case "Fast pricing data":
          return fast11;
        case "Flex pricing data":
          return flex11;
        case "Ultrafast pricing data":
          return ultra11;
        case "Ultrafast promotion pricing data":
          return ultraPromo11;
        case "Ultrafast list pricing data":
          return ultraList11;
        default:
          return { error: `unsupported tier table "${heading}"` };
      }
    };

    const recordedTierErrors = new Set<string>();
    const flagshipRowSet = new Set(
      "table" in std11 ? std11.table.rows.map((row) => stripRowSuffix(row[0]!)) : [],
    );

    for (const [modelId, record] of pricingModels) {
      const price = record.price!;
      const parts: PartStatus[] = [];
      const diffNotes: string[] = [];
      const unreadNotes: string[] = [];

      const checkDollar = (tableLabel: string, field: string, rawCell: string, authoredDecimal: string): void => {
        totalFacts += 1;
        const parsed = parseOpenAiDollars(rawCell);
        if (parsed === null) {
          parts.push("unreadable");
          const reason = `unreadable price cell for ${modelId} ${field} in "${tableLabel}": ${cleanText(rawCell, 60)}`;
          unreadable.push({ target: `${modelId}#price.${field}`, reason });
          unreadNotes.push(reason);
          return;
        }
        if (sameDollars(parsed, authoredDecimal)) {
          matchedFacts += 1;
          parts.push("confirmed");
        } else {
          parts.push("differs");
          const message = `${modelId} ${field} (${tableLabel}): authored ${formatDollar(authoredDecimal)}, live ${formatDollar(parsed)}`;
          differences.push({ target: `${modelId}#price`, field, expected: authoredDecimal, actual: parsed, message });
          diffNotes.push(message);
        }
      };

      const checkDashOrDollar = (tableLabel: string, field: string, rawCell: string, authoredDecimal: string | undefined): void => {
        if (authoredDecimal !== undefined) {
          checkDollar(tableLabel, field, rawCell, authoredDecimal);
          return;
        }
        totalFacts += 1;
        if (isOpenAiDash(rawCell)) {
          matchedFacts += 1;
          parts.push("confirmed");
          return;
        }
        const parsed = parseOpenAiDollars(rawCell);
        if (parsed !== null) {
          parts.push("differs");
          const message = `${modelId} ${field} (${tableLabel}): authored unstated (-), live ${formatDollar(parsed)}`;
          differences.push({ target: `${modelId}#price`, field, expected: "-", actual: parsed, message });
          diffNotes.push(message);
          return;
        }
        parts.push("unreadable");
        const reason = `unreadable price cell for ${modelId} ${field} in "${tableLabel}": ${cleanText(rawCell, 60)}`;
        unreadable.push({ target: `${modelId}#price.${field}`, reason });
        unreadNotes.push(reason);
      };

      const check11ColRow = (
        tableLabel: string,
        prefix: string,
        tableRes: { table: ExtractedMarkdownTable } | { error: string },
        rows: readonly {
          input: string;
          output: string;
          cache_read?: string;
          cache_write?: Record<string, string>;
        }[],
      ): void => {
        if ("error" in tableRes) {
          totalFacts += 10;
          parts.push("unreadable");
          if (!recordedTierErrors.has(tableLabel)) {
            recordedTierErrors.add(tableLabel);
            unreadable.push({ target: `${pageId}#${tableLabel}`, reason: tableRes.error });
          }
          unreadNotes.push(tableRes.error);
          return;
        }
        const matches = tableRes.table.rows.filter((row) => row[0]!.trim() === record.row);
        if (matches.length !== 1) {
          totalFacts += 10;
          parts.push("unreadable");
          const reason =
            matches.length === 0
              ? `gone from the page: "${record.row}" (${tableLabel})`
              : `duplicate rows (${matches.length}) for "${record.row}" (${tableLabel})`;
          unreadable.push({ target: `${modelId}#price.${prefix}`, reason });
          if (matches.length === 0) warnings.push(reason);
          unreadNotes.push(reason);
          return;
        }
        if (rows.length !== 2) {
          totalFacts += 1;
          parts.push("unreadable");
          const reason = `${modelId} expected 2 context bands for 11-column table "${tableLabel}", found ${rows.length}`;
          unreadable.push({ target: `${modelId}#price.${prefix}`, reason });
          unreadNotes.push(reason);
          return;
        }
        const cells = matches[0]!;
        const [shortRow, longRow] = rows as [typeof rows[number], typeof rows[number]];
        checkDollar(tableLabel, `${prefix}.short.input`, cells[1]!, shortRow.input);
        checkDollar(tableLabel, `${prefix}.short.output`, cells[2]!, shortRow.output);
        checkDashOrDollar(tableLabel, `${prefix}.short.cache_read`, cells[3]!, shortRow.cache_read);
        checkDashOrDollar(tableLabel, `${prefix}.short.cache_write.30m`, cells[4]!, shortRow.cache_write?.["30m"]);
        checkDashOrDollar(tableLabel, `${prefix}.short.cache_write.12h`, cells[5]!, shortRow.cache_write?.["12h"]);
        checkDollar(tableLabel, `${prefix}.long.input`, cells[6]!, longRow.input);
        checkDollar(tableLabel, `${prefix}.long.output`, cells[7]!, longRow.output);
        checkDashOrDollar(tableLabel, `${prefix}.long.cache_read`, cells[8]!, longRow.cache_read);
        checkDashOrDollar(tableLabel, `${prefix}.long.cache_write.30m`, cells[9]!, longRow.cache_write?.["30m"]);
        checkDashOrDollar(tableLabel, `${prefix}.long.cache_write.12h`, cells[10]!, longRow.cache_write?.["12h"]);
      };

      // A dated tier whose table the page no longer prints, at the one factor of Standard its sentence states: each
      // authored price must be that factor of the Standard price of its band, exactly in millionths of a dollar.
      const checkScheduledRows = (tableLabel: string, prefix: string, rows: readonly { input: string; output: string; cache_read?: string; cache_write?: Record<string, string> }[]): boolean => {
        if (scheduledFactor === null || rows.length !== price.rows.length) return false;
        const times = (base: string): string => {
          const scaled = millionths(base) * millionths(scheduledFactor);
          const whole = scaled / 1_000_000_000_000n;
          const fraction = (scaled % 1_000_000_000_000n).toString().padStart(12, "0").slice(0, 6).replace(/0+$/, "").padEnd(2, "0");
          return `${whole}.${fraction}`;
        };
        const label = `${tableLabel} (${scheduledFactor}× Standard, as the page states)`;
        for (const [index, row] of rows.entries()) {
          const base = price.rows[index]!;
          const band = rows.length === 1 ? "" : index === 0 ? ".short" : ".long";
          checkDollar(label, `${prefix}${band}.input`, formatDollar(times(base.input)), row.input);
          checkDollar(label, `${prefix}${band}.output`, formatDollar(times(base.output)), row.output);
          if (row.cache_read !== undefined && base.cache_read !== undefined) checkDollar(label, `${prefix}${band}.cache_read`, formatDollar(times(base.cache_read)), row.cache_read);
          for (const [ttl, amount] of Object.entries(row.cache_write ?? {})) {
            const baseWrite = base.cache_write?.[ttl];
            if (baseWrite !== undefined) checkDollar(label, `${prefix}${band}.cache_write.${ttl}`, formatDollar(times(baseWrite)), amount);
          }
        }
        return true;
      };

      const isFlagship = flagshipRowSet.has(record.row);
      const isSpecialized =
        "table" in specStd &&
        specStd.table.rows.some((row) => stripRowSuffix(row[1]!) === record.row);

      if (isFlagship) {
        check11ColRow("Standard pricing data", "standard", std11, price.rows);
        if (price.batch) {
          check11ColRow("Batch pricing data", "batch", batch11, price.batch);
        }
        for (const st of price.service_tiers ?? []) {
          const heading = flagshipTierHeading(st.tier, st.label);
          const prefix = st.label ? `${st.tier}.${st.label}` : st.tier;
          if (!heading) {
            totalFacts += 1;
            parts.push("unreadable");
            const reason = `unsupported OpenAI service tier "${prefix}" on ${modelId}`;
            unreadable.push({ target: `${modelId}#price.${prefix}`, reason });
            unreadNotes.push(reason);
            continue;
          }
          const tableRes = flagshipTableOf(heading);
          if ("error" in tableRes && tableRes.error.startsWith("missing table under heading") && st.from !== undefined && checkScheduledRows(heading, prefix, st.rows)) continue;
          check11ColRow(heading, prefix, tableRes, st.rows);
        }
        // Warn if a flagship model newly appears in Flex or Ultrafast without an authored tier.
        const authoredTiers = new Set((price.service_tiers ?? []).map((st) => st.tier));
        if (!authoredTiers.has("flex") && "table" in flex11 && flex11.table.rows.some((r) => r[0]!.trim() === record.row)) {
          warnings.push(`new tier on the page: "${record.row}" (Flex pricing data)`);
        }
        if (
          !authoredTiers.has("ultrafast") &&
          (("table" in ultra11 && ultra11.table.rows.some((r) => r[0]!.trim() === record.row)) ||
            ("table" in ultraPromo11 && ultraPromo11.table.rows.some((r) => r[0]!.trim() === record.row)) ||
            ("table" in ultraList11 && ultraList11.table.rows.some((r) => r[0]!.trim() === record.row)))
        ) {
          warnings.push(`new tier on the page: "${record.row}" (Ultrafast pricing data)`);
        }
      } else if (isSpecialized && "table" in specStd) {
        const expectedRowNames =
          price.rows.length === 1
            ? [record.row]
            : [`${record.row} (short context)`, `${record.row} (long context)`];
        for (const [bandIndex, band] of price.rows.entries()) {
          const wantName = expectedRowNames[bandIndex]!;
          const bandTag = price.rows.length === 1 ? "standard" : bandIndex === 0 ? "standard.short" : "standard.long";
          const matches = specStd.table.rows.filter((row) => row[1]!.trim() === wantName);
          if (matches.length !== 1) {
            totalFacts += 5;
            parts.push("unreadable");
            const reason =
              matches.length === 0
                ? `gone from the page: "${wantName}" (Specialized Standard pricing)`
                : `duplicate rows (${matches.length}) for "${wantName}" (Specialized Standard pricing)`;
            unreadable.push({ target: `${modelId}#price.${bandTag}`, reason });
            if (matches.length === 0) warnings.push(reason);
            unreadNotes.push(reason);
            continue;
          }
          const cells = matches[0]!;
          checkDollar("Specialized Standard pricing", `${bandTag}.input`, cells[2]!, band.input);
          checkDollar("Specialized Standard pricing", `${bandTag}.output`, cells[3]!, band.output);
          checkDashOrDollar("Specialized Standard pricing", `${bandTag}.cache_read`, cells[4]!, band.cache_read);
          checkDashOrDollar("Specialized Standard pricing", `${bandTag}.cache_write.30m`, cells[5]!, band.cache_write?.["30m"]);
          checkDashOrDollar("Specialized Standard pricing", `${bandTag}.cache_write.12h`, cells[6]!, band.cache_write?.["12h"]);
        }
        for (const st of price.service_tiers ?? []) {
          if (st.tier !== "priority") {
            totalFacts += 1;
            parts.push("unreadable");
            const reason = `unsupported specialized service tier "${st.tier}" on ${modelId}`;
            unreadable.push({ target: `${modelId}#price.${st.tier}`, reason });
            unreadNotes.push(reason);
            continue;
          }
          if ("error" in specFast) {
            totalFacts += st.rows.length * 3;
            parts.push("unreadable");
            if (!recordedTierErrors.has("Specialized Fast pricing")) {
              recordedTierErrors.add("Specialized Fast pricing");
              unreadable.push({ target: `${pageId}#Specialized Fast pricing`, reason: specFast.error });
            }
            unreadNotes.push(specFast.error);
            continue;
          }
          for (const [bandIndex, band] of st.rows.entries()) {
            const wantName = st.rows.length === 1 ? record.row : bandIndex === 0 ? `${record.row} (short context)` : `${record.row} (long context)`;
            const bandTag = st.rows.length === 1 ? "priority" : bandIndex === 0 ? "priority.short" : "priority.long";
            const matches = specFast.table.rows.filter((row) => row[1]!.trim() === wantName);
            if (matches.length !== 1) {
              totalFacts += 3;
              parts.push("unreadable");
              const reason =
                matches.length === 0
                  ? `gone from the page: "${wantName}" (Specialized Fast pricing)`
                  : `duplicate rows (${matches.length}) for "${wantName}" (Specialized Fast pricing)`;
              unreadable.push({ target: `${modelId}#price.${bandTag}`, reason });
              if (matches.length === 0) warnings.push(reason);
              unreadNotes.push(reason);
              continue;
            }
            const cells = matches[0]!;
            checkDollar("Specialized Fast pricing", `${bandTag}.input`, cells[2]!, band.input);
            checkDollar("Specialized Fast pricing", `${bandTag}.output`, cells[3]!, band.output);
            checkDashOrDollar("Specialized Fast pricing", `${bandTag}.cache_read`, cells[4]!, band.cache_read);
          }
        }
      } else {
        totalFacts += 1;
        parts.push("unreadable");
        const reason = `gone from the page: "${record.row}" (Standard / Specialized pricing)`;
        unreadable.push({ target: `${modelId}#price`, reason });
        warnings.push(reason);
        unreadNotes.push(reason);
      }

      // Audio input: the page's audio row states the first band's input and cached input ("Prices are per 1M tokens
      // at the Standard rate for short context"), the two audio rates the record publishes (`short_context`).
      if (price.audio_input !== undefined) {
        if ("error" in audioUnderstanding) {
          totalFacts += 1;
          parts.push("unreadable");
          if (!recordedTierErrors.has("Audio understanding pricing")) {
            recordedTierErrors.add("Audio understanding pricing");
            unreadable.push({ target: `${pageId}#Audio understanding pricing`, reason: audioUnderstanding.error });
          }
          unreadNotes.push(audioUnderstanding.error);
        } else {
          const matches = audioUnderstanding.table.rows.filter((row) => row[0]!.trim() === record.row && row[1]!.trim().toLowerCase() === "audio");
          if (matches.length !== 1) {
            totalFacts += 2;
            parts.push("unreadable");
            const reason = matches.length === 0 ? `gone from the page: "${record.row}" (Audio understanding pricing)` : `duplicate rows (${matches.length}) for "${record.row}" (Audio understanding pricing)`;
            unreadable.push({ target: `${modelId}#price.audio`, reason });
            if (matches.length === 0) warnings.push(reason);
            unreadNotes.push(reason);
          } else {
            const base = price.rows[0]!;
            checkDollar("Audio understanding pricing", "audio.input", matches[0]![2]!, base.input);
            checkDashOrDollar("Audio understanding pricing", "audio.cache_read", matches[0]![3]!, base.cache_read);
          }
        }
        if (quotesOkForState("audio_input") === false) {
          parts.push("unreadable");
          unreadNotes.push("audio input quote missing or reworded");
        }
      }

      // Sentences tied to this model's pricing block.
      if (price.regional !== undefined && quotesOkForState("regional") === false) {
        parts.push("unreadable");
        unreadNotes.push("regional uplift quote missing or reworded");
      }
      if (price.web_search_per_1000 !== undefined && quotesOkForState("web_search_per_1000") === false) {
        parts.push("unreadable");
        unreadNotes.push("web search quote missing or reworded");
      }
      if (price.rows.length > 1 && quotesOkForState("context_tier") === false) {
        parts.push("unreadable");
        unreadNotes.push("context tier threshold quote missing or reworded");
      }
      if (price.service_tiers?.some((st) => st.before !== undefined || st.from !== undefined) && quotesOkForState("tier_schedule") === false) {
        parts.push("unreadable");
        unreadNotes.push("tier schedule quote missing or reworded");
      }

      const status = combineParts(parts);
      const detail = status === "differs" ? diffNotes.join("; ") : status === "unreadable" ? unreadNotes.join("; ") : undefined;
      setValue(values, modelId, "price", pageId, status, today, detail);
    }

    // Track new / gone model rows across Flagship Standard (11-col + 4-col) and Specialized Standard tables.
    if ("table" in std11 && "table" in specStd) {
      const known = new Set<string>([
        ...pricingModels.map(([, r]) => r.row),
        ...file.not_taken.flatMap((entry) => entry.rows),
      ]);
      const seen = new Set<string>();
      for (const row of std11.table.rows) {
        const name = stripRowSuffix(row[0]!);
        seen.add(name);
        if (!known.has(name)) warnings.push(`new on the page: "${cleanText(name, 80)}" (Standard pricing data)`);
      }
      if ("table" in std4) {
        for (const row of std4.table.rows) {
          const name = stripRowSuffix(row[0]!);
          seen.add(name);
          if (!known.has(name)) warnings.push(`new on the page: "${cleanText(name, 80)}" (Standard pricing data)`);
        }
      }
      for (const row of specStd.table.rows) {
        const name = stripRowSuffix(row[1]!);
        seen.add(name);
        if (!known.has(name)) warnings.push(`new on the page: "${cleanText(name, 80)}" (Specialized Standard pricing)`);
      }
      for (const entry of file.not_taken) {
        for (const rowName of entry.rows) {
          if (!seen.has(rowName)) warnings.push(`gone from the page: "${cleanText(rowName, 80)}" (pricing)`);
        }
      }
    }
  }

  // 3. Individual OpenAI model pages (`Model ID: \`<id>\``, `## Model details` bullets, `### Text tokens` cross-check).
  const limitModels = Object.entries(file.models).filter(([, record]) => record.limits?.page === pageId);
  for (const [modelId, record] of limitModels) {
    const limits = record.limits!;
    const idLinePattern = new RegExp(`(?:^|\\n)Model ID:\\s*\`${modelId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\`\\s*(?:\\n|$)`);
    totalFacts += 1;
    if (!idLinePattern.test(body)) {
      const reason = `missing Model ID: \`${modelId}\` line on page`;
      unreadable.push({ target: `${modelId}#model_id`, reason });
      if (limits.context_window !== undefined || limits.max_input !== undefined) {
        setValue(values, modelId, "input_window", pageId, "unreadable", today, reason);
      }
      if (limits.max_output !== undefined) {
        setValue(values, modelId, "max_output", pageId, "unreadable", today, reason);
      }
      continue;
    }
    matchedFacts += 1;

    const bullets = extractSectionBullets(body, "Model details", fetched.format);
    if (!bullets) {
      const reason = 'missing heading "Model details"';
      unreadable.push({ target: `${modelId}#limits`, reason });
      if (limits.context_window !== undefined || limits.max_input !== undefined) {
        setValue(values, modelId, "input_window", pageId, "unreadable", today, reason);
      }
      if (limits.max_output !== undefined) {
        setValue(values, modelId, "max_output", pageId, "unreadable", today, reason);
      }
      continue;
    }

    const checkBulletInt = (
      label: string,
      quantity: "input_window" | "max_output",
      field: string,
      expected: number,
      candidatePredicate: (b: string) => boolean,
      exactRegex: RegExp,
    ): { status: PartStatus; note?: string } => {
      totalFacts += 1;
      const candidates = bullets.filter(candidatePredicate);
      if (candidates.length !== 1) {
        const reason =
          candidates.length === 0
            ? `missing "${label}" bullet under "Model details"`
            : `duplicate "${label}" bullets (${candidates.length}) under "Model details"`;
        unreadable.push({ target: `${modelId}#${field}`, reason });
        return { status: "unreadable", note: reason };
      }
      const raw = candidates[0]!;
      const match = exactRegex.exec(raw);
      const parsed = match ? parseOpenAiCommaInt(match[1]!) : null;
      if (parsed === null) {
        const reason = `unreadable ${label} bullet: "${cleanText(raw, 80)}"`;
        unreadable.push({ target: `${modelId}#${field}`, reason });
        return { status: "unreadable", note: reason };
      }
      if (parsed === expected) {
        matchedFacts += 1;
        return { status: "confirmed" };
      }
      const message = `${modelId} ${field}: authored ${expected.toLocaleString("en-US")}, live ${parsed.toLocaleString("en-US")}`;
      differences.push({ target: `${modelId}#${quantity}`, field, expected: String(expected), actual: String(parsed), message });
      return { status: "differs", note: message };
    };

    const windowParts: PartStatus[] = [];
    const windowDiffs: string[] = [];
    const windowUnread: string[] = [];
    if (limits.context_window !== undefined) {
      const r = checkBulletInt(
        "context window",
        "input_window",
        "context_window",
        limits.context_window,
        (b) => /context window/i.test(b),
        /^([0-9,]+)\s+context window$/,
      );
      windowParts.push(r.status);
      if (r.status === "differs" && r.note) windowDiffs.push(r.note);
      if (r.status === "unreadable" && r.note) windowUnread.push(r.note);
    }
    if (limits.max_input !== undefined) {
      const r = checkBulletInt(
        "Maximum input tokens",
        "input_window",
        "max_input",
        limits.max_input,
        (b) => /^Maximum input tokens:/i.test(b),
        /^Maximum input tokens:\s*([0-9,]+)$/,
      );
      windowParts.push(r.status);
      if (r.status === "differs" && r.note) windowDiffs.push(r.note);
      if (r.status === "unreadable" && r.note) windowUnread.push(r.note);
    }
    if (windowParts.length > 0) {
      const st = combineParts(windowParts);
      setValue(
        values,
        modelId,
        "input_window",
        pageId,
        st,
        today,
        st === "differs" ? windowDiffs.join("; ") : st === "unreadable" ? windowUnread.join("; ") : undefined,
      );
    }

    if (limits.max_output !== undefined) {
      const r = checkBulletInt(
        "max output tokens",
        "max_output",
        "max_output",
        limits.max_output,
        (b) => /max output tokens/i.test(b),
        /^([0-9,]+)\s+max output tokens$/,
      );
      setValue(values, modelId, "max_output", pageId, r.status, today, r.note);
    }

    // F4 cross-check (warnings only): compare model page `### Text tokens` table with short-context row from pricing.
    if (record.price && record.price.rows.length >= 1) {
      const base = record.price.rows[0]!;
      const { tables } = extractAllMarkdownTables(body);
      const textTokens = tables.find(
        (t) => t.heading?.toLowerCase() === "text tokens" && sameHeader(t.header, MODEL_TEXT_TOKENS_HEADER),
      );
      if (textTokens) {
        const checks: [string, string][] = [
          ["Input", base.input],
          ["Output", base.output],
          ...(base.cache_read !== undefined ? ([["Cached input", base.cache_read]] as [string, string][]) : []),
          ...(base.cache_write?.["30m"] !== undefined ? ([["Cache writes", base.cache_write["30m"]]] as [string, string][]) : []),
        ];
        for (const [metric, authoredDecimal] of checks) {
          const found = textTokens.rows.filter((r) => r[0]!.trim() === metric && r[2]!.trim() === "1M tokens");
          if (found.length === 1) {
            const live = parseOpenAiDollars(found[0]![1]!);
            if (live !== null && !sameDollars(live, authoredDecimal)) {
              warnings.push(`cross-check: ${pageId} Text tokens ${metric} is ${formatDollar(live)}, authored ${formatDollar(authoredDecimal)}`);
            }
          }
        }
      }
    }
  }

  // 4. Cache rules (`prompt-caching` quotes → per-model cache quantities).
  const cacheModels = Object.entries(file.models).filter(([, record]) => record.cache?.page === pageId);
  for (const [modelId, record] of cacheModels) {
    const cache = record.cache!;
    const checkStates = (quantity: CheckQuantity, states: ProviderDocsFile["quotes"][number]["states"][]): void => {
      const results = states.map(quotesOkForState).filter((v): v is boolean => v !== null);
      if (results.length > 0 && results.every(Boolean)) {
        setValue(values, modelId, quantity, pageId, "confirmed", today);
      } else {
        setValue(values, modelId, quantity, pageId, "unreadable", today, `quote missing or reworded for ${states.join(", ")}`);
      }
    };
    if (cache.min_tokens !== undefined) checkStates("min_tokens", ["min_tokens"]);
    if (cache.max_breakpoints !== undefined) checkStates("max_breakpoints", ["max_breakpoints"]);
    if (cache.lifetimes && cache.lifetimes.length >= 1) checkStates("cache_short", ["default", "lifetimes"]);
    if (cache.lifetimes && cache.lifetimes.length >= 2) checkStates("cache_long", ["lifetimes"]);
  }

  // 5. Default effort quotes anchored on this page (model page or reasoning guide).
  const effortModels = Object.entries(file.models).filter(([, record]) => record.effort?.page === pageId);
  for (const [modelId] of effortModels) {
    const ok = quotesOkForState("default_effort");
    if (ok === true) {
      setValue(values, modelId, "default_effort", pageId, "confirmed", today);
    } else {
      setValue(values, modelId, "default_effort", pageId, "unreadable", today, "default_effort quote missing or reworded");
    }
  }

  const status: PageStatus =
    differences.length > 0 ? "differs" : unreadable.length > 0 || totalFacts === 0 ? "unreadable" : "confirmed";
  const outcome: PageOutcome = status === "differs" ? "changed" : status;

  return {
    url: authored.url,
    fetch_url: fetched.fetchUrl,
    final_url: fetched.finalUrl,
    redirected,
    read: authored.read,
    checked: today,
    confirmed: status === "confirmed" ? today : null,
    status,
    outcome,
    http_status: fetched.httpStatus,
    content_type: fetched.contentType,
    format: fetched.format,
    content_sha256: contentSha256,
    authored_sha256: authoredHash,
    matched_facts: matchedFacts,
    total_facts: totalFacts,
    differences,
    unreadable,
    warnings,
  };
}

/** Check every page of `openai-docs` against its fetched copies (pure, deterministic). */
export function checkOpenAiDocsSet(input: {
  file: ProviderDocsFile;
  fetched: Readonly<Record<string, FetchedDocPage>>;
  today: string;
}): ProviderDocsSetCheck {
  const { file, fetched, today } = input;
  const pages: Record<string, ProviderDocsPageCheck> = {};
  const values: MutableValues = {};
  for (const pageId of Object.keys(file.pages).sort()) {
    const page = file.pages[pageId]!;
    const item = fetched[pageId];
    if (!item) {
      pages[pageId] = {
        url: page.url,
        fetch_url: page.url,
        final_url: null,
        redirected: false,
        read: page.read,
        checked: today,
        confirmed: null,
        status: "unchecked",
        outcome: "unchecked",
        http_status: null,
        content_type: null,
        format: null,
        content_sha256: null,
        authored_sha256: authoredPageSha256(file, pageId),
        matched_facts: 0,
        total_facts: 0,
        differences: [],
        unreadable: [],
        warnings: [],
      };
      continue;
    }
    pages[pageId] = checkOpenAiPage({ file, pageId, fetched: item, today, values });
  }
  return { id: file.id, pages, values };
}

/** Whether this reader handles the given provider-docs set. */
export function supportsOpenAiDocsSet(file: ProviderDocsFile): boolean {
  return file.id === "openai-docs";
}
