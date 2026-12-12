import { parse as parseYaml } from "yaml";
import { HttpUrl } from "../http-url.ts";
import { pageText } from "../provider-docs.ts";

/** Input provided by the fetcher (`scripts/lib/provider-docs-check.ts`) or an offline test fixture. */
export type FetchedDocPage =
  | {
      ok: true;
      fetchUrl: string;
      finalUrl: string;
      redirected: boolean;
      httpStatus: number;
      contentType: string | null;
      format: "markdown" | "html";
      body: string;
      contentSha256?: string;
    }
  | {
      ok: false;
      fetchUrl: string;
      finalUrl: string | null;
      redirected: boolean;
      httpStatus: number | null;
      contentType: string | null;
      botBlocked?: boolean;
      error: string;
    };

/** Remove control chars, collapse whitespace, and cap length so remote text cannot corrupt logs or reports. */
export function cleanText(text: string, maxLen = 180): string {
  const collapsed = text.replace(/[\r\n\t]+/g, " ").replace(/[^\x20-\x7E\u00A0-\uFFFF]/g, "").replace(/\s+/g, " ").trim();
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 1)}…` : collapsed;
}

/** Normalize a doc URL for equality checks (strip hash, trailing `.md`, and trailing slash). */
export function canonicalDocUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    parsed.hash = "";
    let path = parsed.pathname.replace(/\.md$/i, "");
    if (path.length > 1) path = path.replace(/\/+$/, "");
    // URL encodes a native path with uppercase hex. Match already-escaped paths without decoding separators.
    parsed.pathname = path.replace(/%[\da-f]{2}/gi, (escape) => escape.toUpperCase());
    return parsed.toString();
  } catch {
    return raw.replace(/#.*$/, "").replace(/\.md$/i, "").replace(/\/+$/, "");
  }
}

const BOT_PATTERNS = [
  /<title>\s*Just a moment\.{0,3}\s*<\/title>/i,
  /Attention Required!\s*\|\s*Cloudflare/i,
  /\/cdn-cgi\/challenge-platform\//i,
  /cf-browser-verification/i,
  /Enable JavaScript and cookies to continue/i,
  /class=["'][^"']*\b(?:cf-turnstile|g-recaptcha|h-captcha)\b/i,
  /Verify you are human/i,
];

/** Detect Cloudflare or CAPTCHA/anti-bot challenge interstitials strictly for honest reporting (never bypassed). */
export function detectBotChallenge(body: string, headers?: { get(name: string): string | null }): string | null {
  const mitigated = headers?.get("cf-mitigated");
  if (mitigated && mitigated.toLowerCase().includes("challenge")) return "Cloudflare challenge header (cf-mitigated: challenge)";
  const sample = body.slice(0, 32_768);
  for (const pattern of BOT_PATTERNS) {
    if (pattern.test(sample)) return "anti-bot / CAPTCHA interstitial page";
  }
  return null;
}

/** Quick check whether a body begins like an HTML document rather than markdown. */
export function looksLikeHtml(body: string): boolean {
  const head = body.trimStart().slice(0, 256).toLowerCase();
  return head.startsWith("<!doctype html") || head.startsWith("<html") || head.startsWith("<head") || head.startsWith("<body");
}

function decodeHtmlEntities(text: string): string {
  const named: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
    ndash: "–",
    mdash: "—",
    rsquo: "’",
    lsquo: "‘",
    rdquo: "”",
    ldquo: "“",
    hellip: "…",
    rarr: "→",
    middot: "·",
  };
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (full, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith("#x")) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    if (lower.startsWith("#")) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    return named[lower] ?? full;
  });
}

function stripTagsInline(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<sup\b[^>]*>([\s\S]*?)<\/sup>/gi, (_, inner: string) => `<sup>${inner.replace(/<[^>]+>/g, "").trim()}</sup>`)
      .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner: string) => `\`${inner.replace(/<[^>]+>/g, "")}\``)
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Deterministic, safe HTML-to-markdown fallback converter (used only when a doc endpoint does not serve `.md`).
 * Converts headings (`h1`–`h6`) to ATX headings and `<table>` elements to pipe tables, preserving `<sup>` and `<code>`,
 * stripping scripts/styles/noscript. Any ambiguous layout fails strict table validation as `unreadable`.
 */
export function htmlToMarkdown(html: string): { markdown: string; canonicalUrl: string | null } {
  const canonicalMatch = /<link\b[^>]*\brel=["']canonical["'][^>]*\bhref=["']([^"']+)["'][^>]*>/i.exec(html)
    ?? /<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\brel=["']canonical["'][^>]*>/i.exec(html);
  const canonicalUrl = canonicalMatch ? decodeHtmlEntities(canonicalMatch[1]!).trim() : null;

  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi, "\n");

  const withTables = cleaned.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_, tableInner: string) => {
    const rows: string[][] = [];
    for (const rowMatch of tableInner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells: string[] = [];
      for (const cellMatch of rowMatch[1]!.matchAll(/<(t[hd])\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
        cells.push(stripTagsInline(cellMatch[2]!).replace(/\|/g, "\\|"));
      }
      if (cells.length > 0) rows.push(cells);
    }
    if (rows.length === 0) return "\n";
    const lines = rows.map((row) => `| ${row.join(" | ")} |`);
    if (rows.length >= 1) {
      lines.splice(1, 0, `| ${rows[0]!.map(() => "---").join(" | ")} |`);
    }
    return `\n\n${lines.join("\n")}\n\n`;
  });

  const withHeadings = withTables.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level: string, inner: string) => {
    const text = stripTagsInline(inner).replace(/<sup>[\s\S]*?<\/sup>/g, "").trim();
    return `\n\n${"#".repeat(Number(level))} ${text}\n\n`;
  });

  const withInline = withHeadings
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner: string) => `\`${decodeHtmlEntities(inner.replace(/<[^>]+>/g, ""))}\``)
    .replace(/<\/?(?:p|div|li|ul|ol|section|article|main|header|footer|aside|blockquote|tr|pre|hr|br)\b[^>]*>/gi, "\n")
    .replace(/<(?!\/?sup>)[^>]+>/gi, "");

  const markdown = decodeHtmlEntities(withInline)
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => (line.startsWith("|") ? line.trim() : line.replace(/[ \t]+/g, " ").trim()))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { markdown, canonicalUrl };
}

export interface ParsedFrontMatter {
  present: boolean;
  url: string | null;
  title: string | null;
  body: string;
  error: string | null;
}

/** Parse leading YAML front matter (`--- ... ---`), returning `body` without the front matter block. */
export function parseFrontMatter(raw: string): ParsedFrontMatter {
  const text = raw.replace(/\r\n?/g, "\n").replace(/^\s*---[ \t]*\n/, "---\n");
  if (!text.startsWith("---\n")) return { present: false, url: null, title: null, body: text, error: null };
  const close = text.indexOf("\n---", 4);
  if (close === -1) return { present: true, url: null, title: null, body: text, error: "unclosed markdown front matter" };
  const afterClose = text.slice(close + 4).replace(/^[ \t]+/, "");
  if (afterClose.length > 0 && !afterClose.startsWith("\n")) {
    return { present: true, url: null, title: null, body: text, error: "malformed markdown front matter delimiter" };
  }
  const block = text.slice(4, close);
  const body = afterClose.startsWith("\n") ? afterClose.slice(1) : afterClose;
  let data: unknown;
  try {
    data = parseYaml(block);
  } catch {
    return { present: true, url: null, title: null, body, error: "malformed YAML in markdown front matter" };
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return { present: true, url: null, title: null, body, error: "markdown front matter is not a mapping" };
  }
  const record = data as Record<string, unknown>;
  const url = typeof record.url === "string" ? record.url.trim() : null;
  if (Object.hasOwn(record, "url") && !HttpUrl.safeParse(url).success) {
    return { present: true, url: null, title: null, body, error: "invalid URL in markdown front matter" };
  }
  const title = typeof record.title === "string" ? record.title.trim() : null;
  return { present: true, url, title, body, error: null };
}

function splitPipeRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|") || trimmed.length < 2) return null;
  const inner = trimmed.slice(1, -1);
  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!;
    if (ch === "\\" && inner[i + 1] === "|") {
      current += "|";
      i += 1;
    } else if (ch === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

const isSeparatorRow = (cells: readonly string[]): boolean => cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell));

/**
 * Extract the first markdown pipe table under an exact ATX heading (ignoring fenced code blocks).
 * Strictly enforces uniform column count and a valid separator row.
 */
export function extractTable(markdown: string, heading: string): { header: string[]; rows: string[][] } | { error: string } {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let fence: string | null = null;
  let headingIndex = -1;
  const want = heading.replace(/\s+/g, " ").trim();

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const mark = fenceMatch[1]![0]!;
      if (fence === null) fence = mark;
      else if (fence === mark) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const match = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(trimmed);
    if (match && pageText(match[1]!).replace(/\s+/g, " ").trim() === want) {
      headingIndex = i;
      break;
    }
  }
  if (headingIndex === -1) return { error: `missing heading "${heading}"` };

  const tableLines: string[] = [];
  fence = null;
  for (let i = headingIndex + 1; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const mark = fenceMatch[1]![0]!;
      if (fence === null) fence = mark;
      else if (fence === mark) fence = null;
      if (tableLines.length > 0) break;
      continue;
    }
    if (fence !== null) continue;
    if (/^#{1,6}\s+/.test(trimmed)) break;
    if (trimmed.startsWith("|")) {
      tableLines.push(trimmed);
    } else if (tableLines.length > 0) {
      break;
    }
  }
  if (tableLines.length < 2) return { error: `missing pipe table under heading "${heading}"` };

  const header = splitPipeRow(tableLines[0]!);
  if (!header) return { error: `malformed table header row under "${heading}"` };
  const sep = splitPipeRow(tableLines[1]!);
  if (!sep || sep.length !== header.length || !isSeparatorRow(sep)) {
    return { error: `malformed table separator row under "${heading}"` };
  }
  const rows: string[][] = [];
  for (let i = 2; i < tableLines.length; i += 1) {
    const cells = splitPipeRow(tableLines[i]!);
    if (!cells) return { error: `malformed table row ${i - 1} under "${heading}"` };
    if (cells.length !== header.length) {
      return { error: `table row ${i - 1} under "${heading}" has ${cells.length} cells, expected ${header.length}` };
    }
    rows.push(cells);
  }
  return { header, rows };
}

/** Strict price cell: `$4 / MTok`, `$0.20 / MTok<sup>2</sup>`, `$16 USD / MTok`. Returns plain decimal text or null. */
export function parseDollars(cell: string): string | null {
  const match = /^\$(0|[1-9]\d*)(?:\.(\d{1,6}))?(?: USD)? \/ MTok(?:<sup>\d+<\/sup>)?$/.exec(cell.trim());
  if (!match) return null;
  return match[2] !== undefined ? `${match[1]!}.${match[2]}` : match[1]!;
}

/** Strict token size cell: `1M tokens`, `128K tokens`, `1,000,000 tokens`. Returns positive integer or null. */
export function parseTokenSize(cell: string): number | null {
  const trimmed = cell.trim();
  const unit = /^(0|[1-9]\d*)(?:\.(\d{1,6}))?(K|M) tokens$/.exec(trimmed);
  if (unit) {
    const whole = BigInt(unit[1]!);
    const frac = unit[2] ?? "";
    const scale = unit[3] === "M" ? 1_000_000n : 1_000n;
    const denom = 10n ** BigInt(frac.length);
    const num = (whole * denom + BigInt(frac || "0")) * scale;
    if (num <= 0n || num % denom !== 0n) return null;
    const value = Number(num / denom);
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  const plain = /^([1-9]\d{0,2}(?:,\d{3})+|[1-9]\d*) tokens$/.exec(trimmed);
  if (plain) {
    const value = Number(plain[1]!.replace(/,/g, ""));
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  return null;
}
