// Strict, pure live-page reader and comparator for Anthropic documentation sets (docs/design/provider-docs-source.md,
// section 4, tasks A2 & A3). Also checks quote-only documentation sets such as `claude-code-docs`.
//
// Rules:
// - Never publishes a number: returns structured check results that confirm, warn, or withdraw contradicted values.
// - Zero tolerance on table cells: a price is `$4 / MTok` (optional `USD`, optional `<sup>N</sup>`), a size is
//   `1M tokens` or `128K tokens`. Anything else is `unreadable` — never repaired or guessed.
// - A quote is checked word for word against `pageText(body)` with collapsed whitespace; a missing/reworded quote is
//   `unreadable` and names the guarded control when declared.
// - Pure: no file IO, no network calls, no clock.

import { authoredPageSha256, millionths, pageText, pureSha256, type CheckQuantity, type DocsDifference, type DocsRecord, type DocsUnreadable, type PageOutcome, type PageStatus, type ProviderDocsFile, type ProviderDocsPageCheck, type ProviderDocsSetCheck, type ProviderDocsValueCheck } from "../provider-docs.ts";
import type { ThinkingType } from "./file.ts";
import { type FetchedDocPage, cleanText, canonicalDocUrl, detectBotChallenge, looksLikeHtml, htmlToMarkdown, parseFrontMatter, extractTable, parseDollars, parseTokenSize } from "./page-text.ts";

/** Strict backticked effort level cell: `` `high` ``, `` `medium` ``. */
export function parseEffortCell(cell: string): string | null {
  const match = /^`([a-z]+)`$/.exec(cell.trim());
  return match ? match[1]! : null;
}

const sameHeader = (actual: readonly string[], expected: readonly string[]): boolean =>
  actual.length === expected.length && actual.every((cell, i) => pageText(cell).replace(/\s+/g, " ").trim() === expected[i]);

const formatBandRowName = (record: DocsRecord, band: { prompt_up_to?: number; prompt_over?: number }): string => {
  if (band.prompt_over !== undefined && band.prompt_up_to !== undefined) {
    return `${record.row} (for prompts over ${band.prompt_over.toLocaleString("en-US")} and up to ${band.prompt_up_to.toLocaleString("en-US")} tokens)`;
  }
  if (band.prompt_up_to !== undefined) return `${record.row} (for prompts up to ${band.prompt_up_to.toLocaleString("en-US")} tokens)`;
  if (band.prompt_over !== undefined) return `${record.row} (for prompts over ${band.prompt_over.toLocaleString("en-US")} tokens)`;
  return record.row;
};

const words = (text: string): string => pageText(text).replace(/\s+/g, " ").trim();

const rowLabel = (cell: string): string => words(cell);

const baseModelName = (cell: string): string => rowLabel(cell).replace(/\s*\(.*$/, "").trim();

const formatDollar = (decimal: string): string => `$${decimal}`;

const sameDollars = (a: string, b: string): boolean => millionths(a) === millionths(b);

const MODEL_PRICING_HEADER = ["Model", "Base input tokens", "5m cache writes", "1h cache writes", "Cache hits and refreshes", "Output tokens"] as const;

const FAST_PRICING_HEADER = ["Model", "Input", "Output"] as const;

const BATCH_PRICING_HEADER = ["Model", "Batch input", "Batch output"] as const;

const MODEL_IDS_HEADER = ["Platform", "Model ID"] as const;

const CAPABILITIES_HEADER = ["Feature", "Value"] as const;

/** The cells of the Thinking page's table that state a value outright; any other wording is a condition, or new. */
const THINKING_ACCEPTED = new Set(["Adaptive", "Extended", "Extended, deprecated", "Off"]);

/**
 * What one cell of the Thinking page's table ("Thinking types by model") says of a thinking.type value: true accepted,
 * false rejected ("400 error"), undefined where the cell states a condition ("Thinking off at `high` effort or below")
 * or wording this reader does not know. A condition is never read as acceptance.
 */
export function thinkingCell(cell: string): boolean | undefined {
  const text = words(cell);
  if (text === "400 error") return false;
  return THINKING_ACCEPTED.has(text) ? true : undefined;
}

/** Per row of the Thinking page's table, by its model name: each thinking.type value the row states outright. */
export function thinkingMatrix(body: string): Map<string, Partial<Record<ThinkingType, boolean>>> | { error: string } {
  const table = extractTable(body, "Thinking types by model");
  if ("error" in table) return table;
  const columns = ["adaptive", "disabled", "enabled"] as const;
  if (!sameHeader(table.header, ["Model", "No `thinking` field", ...columns.map((type) => '`"' + type + '"`')])) {
    return { error: `unexpected header of the table under "Thinking types by model": ${cleanText(table.header.join(" | "), 160)}` };
  }
  // The fourth type is documented below the table. Reject wording changes instead of inferring a default.
  if (!words(body).includes('Only Claude Sonnet 5.5 accepts `"between_tools"`, which turns off up-front thinking at `high` or lower. Every other model returns a 400 error for it.')) {
    return { error: "missing or changed between_tools condition" };
  }
  const rows = new Map<string, Partial<Record<ThinkingType, boolean>>>();
  for (const cells of table.rows) {
    const name = "Claude " + rowLabel(cells[0]!);
    const stated: Partial<Record<ThinkingType, boolean>> = {};
    if (name !== "Claude Sonnet 5.5") stated.between_tools = false;
    columns.forEach((type, index) => {
      const value = thinkingCell(cells[index + 2]!);
      if (value !== undefined) stated[type] = value;
    });
    if (rows.has(name)) return { error: "duplicate thinking row " + name };
    rows.set(name, stated);
  }
  return rows;
}

/** An object's keys in order, so that two statements of the same values compare equal. */
const sortedKeys = (value: Readonly<Record<string, boolean>>): [string, boolean][] => Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/** The sampling rules for Messages before 2026-10-21 split the model families at Claude 4.7. */
function acceptsTemperature(row: string): boolean | undefined {
  const match = /^Claude (?:Opus|Sonnet|Haiku|Fable) (\d+)(?:\.(\d+))?$/.exec(row);
  if (!match) return undefined;
  const major = Number(match[1]);
  return major < 4 || (major === 4 && Number(match[2] ?? 0) < 7);
}

type MutableValues = Record<string, Partial<Record<CheckQuantity, ProviderDocsValueCheck>>>;

function setValue(values: MutableValues, modelId: string, quantity: CheckQuantity, check: ProviderDocsValueCheck): void {
  (values[modelId] ??= {})[quantity] = check;
}

/** Combine candidate statuses for one value (`differs` > `unreadable` > `confirmed`). */
function worstStatus(statuses: readonly ("confirmed" | "differs" | "unreadable")[]): "confirmed" | "differs" | "unreadable" {
  if (statuses.includes("differs")) return "differs";
  if (statuses.includes("unreadable")) return "unreadable";
  return "confirmed";
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function quoteMatchesAuthored(pageId: string, quote: ProviderDocsFile["quotes"][number], pageModels: readonly [string, DocsRecord][]): string | null {
  const normalized = quote.text.replace(/\s+/g, " ").trim();
  if (quote.states === "us_only") {
    for (const [modelId, record] of pageModels) {
      if (record.price?.page === pageId && record.price.us_only !== undefined) {
        if (!normalized.includes(`${record.price.us_only}x`)) {
          return `quote for us_only does not mention ${record.price.us_only}x (${modelId})`;
        }
      }
    }
  } else if (quote.states === "web_search_per_1000") {
    for (const [modelId, record] of pageModels) {
      if (record.price?.page === pageId && record.price.web_search_per_1000 !== undefined) {
        if (!normalized.includes(`$${record.price.web_search_per_1000} USD per 1,000 searches`)) {
          return `quote for web_search_per_1000 does not mention $${record.price.web_search_per_1000} USD per 1,000 searches (${modelId})`;
        }
      }
    }
  } else if (quote.states === "min_tokens") {
    for (const [modelId, record] of pageModels) {
      if (record.cache?.page === pageId && record.cache.min_tokens !== undefined) {
        const pattern = new RegExp(`^\\| ${record.cache.min_tokens} tokens \\| .*\\b${escapeRegExp(record.row)}\\b`);
        if (!pattern.test(normalized)) {
          return `quote for min_tokens does not state ${record.cache.min_tokens} tokens for ${record.row} (${modelId})`;
        }
      }
    }
  } else if (quote.states === "max_breakpoints") {
    for (const [modelId, record] of pageModels) {
      if (record.cache?.page === pageId && record.cache.max_breakpoints !== undefined) {
        if (!normalized.includes(`up to ${record.cache.max_breakpoints} cache breakpoints`)) {
          return `quote for max_breakpoints does not state up to ${record.cache.max_breakpoints} cache breakpoints (${modelId})`;
        }
      }
    }
  } else if (quote.states === "default") {
    for (const [modelId, record] of pageModels) {
      if (record.cache?.page === pageId && record.cache.default === "5m") {
        if (!normalized.toLowerCase().includes("5-minute lifetime")) {
          return `quote for default cache lifetime does not state 5-minute lifetime (${modelId})`;
        }
      }
    }
  } else if (quote.states === "lifetimes") {
    for (const [modelId, record] of pageModels) {
      if (record.cache?.page === pageId && record.cache.lifetimes?.includes("1h")) {
        if (!normalized.toLowerCase().includes("1-hour cache duration")) {
          return `quote for lifetimes does not state 1-hour cache duration (${modelId})`;
        }
      }
    }
  }
  return null;
}

/** Check all quantities attributed to a single page when the page could not be fetched or failed document validation. */
function markPageModelsUnreadable(
  file: ProviderDocsFile,
  pageId: string,
  values: MutableValues,
  reason: string,
): void {
  for (const [modelId, record] of Object.entries(file.models)) {
    if (record.limits?.page === pageId) {
      if (record.limits.context_window !== undefined) setValue(values, modelId, "input_window", { page: pageId, status: "unreadable", confirmed: null, detail: reason });
      if (record.limits.max_output !== undefined) setValue(values, modelId, "max_output", { page: pageId, status: "unreadable", confirmed: null, detail: reason });
    }
    if (record.price?.page === pageId) {
      setValue(values, modelId, "price", { page: pageId, status: "unreadable", confirmed: null, detail: reason });
    }
    if (record.cache?.page === pageId) {
      if (record.cache.lifetimes?.includes("5m")) setValue(values, modelId, "cache_short", { page: pageId, status: "unreadable", confirmed: null, detail: reason });
      if (record.cache.lifetimes?.includes("1h")) setValue(values, modelId, "cache_long", { page: pageId, status: "unreadable", confirmed: null, detail: reason });
      if (record.cache.min_tokens !== undefined) setValue(values, modelId, "min_tokens", { page: pageId, status: "unreadable", confirmed: null, detail: reason });
      if (record.cache.max_breakpoints !== undefined) setValue(values, modelId, "max_breakpoints", { page: pageId, status: "unreadable", confirmed: null, detail: reason });
    }
    if (record.effort?.page === pageId) {
      setValue(values, modelId, "default_effort", { page: pageId, status: "unreadable", confirmed: null, detail: reason });
    }
  }
}

/** Check one fetched page against all authored model fields and quotes pointing at `pageId`. */
export function checkAnthropicPage(input: {
  file: ProviderDocsFile;
  pageId: string;
  fetched: FetchedDocPage;
  today: string;
  values: MutableValues;
}): ProviderDocsPageCheck {
  const { file, pageId, fetched, today, values } = input;
  const authored = file.pages[pageId]!;
  const authoredHash = authoredPageSha256(file, pageId);
  const warnings: string[] = [];
  const differences: DocsDifference[] = [];
  const unreadable: DocsUnreadable[] = [];

  if (fetched.redirected && fetched.finalUrl) {
    const target = canonicalDocUrl(fetched.finalUrl);
    if (target !== canonicalDocUrl(authored.url)) {
      warnings.push(`moved to ${cleanText(target, 200)}`);
    }
  }

  if (!fetched.ok) {
    const reason = cleanText(fetched.error);
    unreadable.push({ target: `${file.id}#${pageId}`, reason });
    markPageModelsUnreadable(file, pageId, values, reason);
    return {
      url: authored.url,
      fetch_url: fetched.fetchUrl,
      final_url: fetched.finalUrl,
      redirected: fetched.redirected && fetched.finalUrl !== null && canonicalDocUrl(fetched.finalUrl) !== canonicalDocUrl(authored.url),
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
      differences,
      unreadable,
      warnings,
    };
  }

  const contentSha256 = fetched.contentSha256 ?? pureSha256(fetched.body);
  const redirected = fetched.redirected && canonicalDocUrl(fetched.finalUrl) !== canonicalDocUrl(authored.url);

  const bot = detectBotChallenge(fetched.body);
  if (bot) {
    const reason = `blocked by ${bot}`;
    unreadable.push({ target: `${file.id}#${pageId}`, reason });
    markPageModelsUnreadable(file, pageId, values, reason);
    return {
      url: authored.url,
      fetch_url: fetched.fetchUrl,
      final_url: fetched.finalUrl,
      redirected,
      read: authored.read,
      checked: today,
      confirmed: null,
      status: "unreadable",
      outcome: "fetch_failed",
      http_status: fetched.httpStatus,
      content_type: fetched.contentType,
      format: fetched.format,
      content_sha256: contentSha256,
      authored_sha256: authoredHash,
      matched_facts: 0,
      total_facts: 0,
      differences,
      unreadable,
      warnings,
    };
  }

  let body: string;
  if (fetched.format === "markdown") {
    if (looksLikeHtml(fetched.body)) {
      const reason = "response body is HTML, not markdown";
      unreadable.push({ target: `${file.id}#${pageId}`, reason });
      markPageModelsUnreadable(file, pageId, values, reason);
      return pageFail(authored, fetched, redirected, today, contentSha256, authoredHash, unreadable, warnings);
    }
    const fm = parseFrontMatter(fetched.body);
    if (fm.error) {
      unreadable.push({ target: `${file.id}#${pageId}`, reason: fm.error });
      markPageModelsUnreadable(file, pageId, values, fm.error);
      return pageFail(authored, fetched, redirected, today, contentSha256, authoredHash, unreadable, warnings);
    }
    const isPlatformClaude = authored.url.startsWith("https://platform.claude.com/");
    if (isPlatformClaude && !fm.present) {
      const reason = "missing YAML front matter on platform.claude.com markdown page";
      unreadable.push({ target: `${file.id}#${pageId}`, reason });
      markPageModelsUnreadable(file, pageId, values, reason);
      return pageFail(authored, fetched, redirected, today, contentSha256, authoredHash, unreadable, warnings);
    }
    if (fm.url && canonicalDocUrl(fm.url) !== canonicalDocUrl(authored.url)) {
      if (!redirected || canonicalDocUrl(fm.url) !== canonicalDocUrl(fetched.finalUrl)) {
        const reason = `front matter names another page (${cleanText(fm.url, 160)})`;
        unreadable.push({ target: `${file.id}#${pageId}`, reason });
        markPageModelsUnreadable(file, pageId, values, reason);
        return pageFail(authored, fetched, redirected, today, contentSha256, authoredHash, unreadable, warnings);
      }
    }
    body = fm.body;
  } else {
    const converted = htmlToMarkdown(fetched.body);
    if (converted.canonicalUrl && canonicalDocUrl(converted.canonicalUrl) !== canonicalDocUrl(authored.url)) {
      if (!redirected || canonicalDocUrl(converted.canonicalUrl) !== canonicalDocUrl(fetched.finalUrl)) {
        const reason = `HTML canonical link names another page (${cleanText(converted.canonicalUrl, 160)})`;
        unreadable.push({ target: `${file.id}#${pageId}`, reason });
        markPageModelsUnreadable(file, pageId, values, reason);
        return pageFail(authored, fetched, redirected, today, contentSha256, authoredHash, unreadable, warnings);
      }
    }
    body = converted.markdown;
  }

  if (body.trim().length === 0) {
    const reason = "page body is empty";
    unreadable.push({ target: `${file.id}#${pageId}`, reason });
    markPageModelsUnreadable(file, pageId, values, reason);
    return pageFail(authored, fetched, redirected, today, contentSha256, authoredHash, unreadable, warnings);
  }

  let matchedFacts = 0;
  let totalFacts = 0;

  const allModels = Object.entries(file.models).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const pricingModels = allModels.filter(([, record]) => record.price?.page === pageId);
  const limitsModels = allModels.filter(([, record]) => record.limits?.page === pageId);
  const cacheModels = allModels.filter(([, record]) => record.cache?.page === pageId);
  const effortModels = allModels.filter(([, record]) => record.effort?.page === pageId);
  const pageQuotes = file.quotes.filter((quote) => quote.page === pageId);
  const pageWords = words(body);

  // 1. Quotes on this page (word for word after `pageText` + whitespace collapse).
  const quoteOk = new Map<number, boolean>();
  const quoteReasons = new Map<number, string>();
  pageQuotes.forEach((quote, index) => {
    totalFacts += 1;
    const expected = quote.text.replace(/\s+/g, " ").trim();
    const label = quote.control ? `${quote.states} (${quote.control})` : quote.states;
    if (!pageWords.includes(expected)) {
      const reason = quote.control
        ? `quote missing or reworded for ${quote.control} (${quote.states}): "${cleanText(expected, 90)}"`
        : `quote missing or reworded for ${quote.states}: "${cleanText(expected, 90)}"`;
      unreadable.push({
        target: `${file.id}#${pageId}:quote[${index}]`,
        reason,
        ...(quote.control ? { control: quote.control } : {}),
      });
      if (quote.control) {
        warnings.push(`control ${quote.control}: sentence changed or missing on ${pageId}`);
      }
      quoteOk.set(index, false);
      quoteReasons.set(index, `quote missing for ${label}`);
      return;
    }
    const authoredMismatch = quoteMatchesAuthored(pageId, quote, allModels);
    if (authoredMismatch) {
      unreadable.push({
        target: `${file.id}#${pageId}:quote[${index}]`,
        reason: authoredMismatch,
        ...(quote.control ? { control: quote.control } : {}),
      });
      quoteOk.set(index, false);
      quoteReasons.set(index, authoredMismatch);
      return;
    }
    matchedFacts += 1;
    quoteOk.set(index, true);
  });

  const quotesForState = (states: ProviderDocsFile["quotes"][number]["states"]): number[] =>
    pageQuotes.flatMap((quote, index) => (quote.states === states ? [index] : []));

  // 2. Pricing tables (`Model pricing`, `Fast mode pricing`, `Batch processing`) + `not_taken` coverage.
  if (pricingModels.length > 0) {
    const modelTable = extractTable(body, "Model pricing");
    const fastNeeded = pricingModels.some(([, record]) => record.price!.fast !== undefined);
    const fastTable = extractTable(body, "Fast mode pricing");
    const batchNeeded = pricingModels.some(([, record]) => record.price!.batch !== undefined);
    const batchTable = batchNeeded ? extractTable(body, "Batch processing") : null;

    const validModelTable = !("error" in modelTable) && sameHeader(modelTable.header, MODEL_PRICING_HEADER) ? modelTable : null;
    if ("error" in modelTable) {
      unreadable.push({ target: `${file.id}#${pageId}:Model pricing`, reason: modelTable.error });
    } else if (!validModelTable) {
      unreadable.push({ target: `${file.id}#${pageId}:Model pricing`, reason: `unexpected header row: ${cleanText(modelTable.header.join(" | "))}` });
    }

    const validFastTable = !("error" in fastTable) && sameHeader(fastTable.header, FAST_PRICING_HEADER) ? fastTable : null;
    if (fastNeeded) {
      if ("error" in fastTable) {
        unreadable.push({ target: `${file.id}#${pageId}:Fast mode pricing`, reason: fastTable.error });
      } else if (!validFastTable) {
        unreadable.push({ target: `${file.id}#${pageId}:Fast mode pricing`, reason: `unexpected header row: ${cleanText(fastTable.header.join(" | "))}` });
      }
    }

    const validBatchTable = batchTable && !("error" in batchTable) && sameHeader(batchTable.header, BATCH_PRICING_HEADER) ? batchTable : null;
    if (batchTable) {
      if ("error" in batchTable) {
        unreadable.push({ target: `${file.id}#${pageId}:Batch processing`, reason: batchTable.error });
      } else if (!validBatchTable) {
        unreadable.push({ target: `${file.id}#${pageId}:Batch processing`, reason: `unexpected header row: ${cleanText(batchTable.header.join(" | "))}` });
      }
    }

    for (const [modelId, record] of pricingModels) {
      const price = record.price!;
      const parts: ("confirmed" | "differs" | "unreadable")[] = [];
      const diffNotes: string[] = [];
      const unreadNotes: string[] = [];

      const checkDollarCell = (tableLabel: string, field: string, rawCell: string, authoredDecimal: string): void => {
        totalFacts += 1;
        const parsed = parseDollars(rawCell);
        if (parsed === null) {
          parts.push("unreadable");
          const reason = `${modelId} ${tableLabel} ${field}: unreadable price cell "${cleanText(rawCell, 60)}"`;
          unreadable.push({ target: `${modelId}#price.${field}`, reason });
          unreadNotes.push(reason);
          return;
        }
        if (!sameDollars(parsed, authoredDecimal)) {
          parts.push("differs");
          const expected = formatDollar(authoredDecimal);
          const actual = formatDollar(parsed);
          differences.push({
            target: `${modelId}#price`,
            field,
            expected,
            actual,
            message: `${modelId} ${tableLabel} ${field}: authored ${expected}, live ${actual}`,
          });
          diffNotes.push(`${field}: authored ${expected}, live ${actual}`);
          return;
        }
        matchedFacts += 1;
        parts.push("confirmed");
      };

      // Base / banded price rows
      if (!validModelTable) {
        totalFacts += price.rows.length * 5;
        parts.push("unreadable");
        unreadNotes.push("Model pricing table unreadable");
      } else {
        for (const [bandIndex, band] of price.rows.entries()) {
          const wantName = formatBandRowName(record, band);
          const matches = validModelTable.rows.filter((row) => rowLabel(row[0]!) === wantName);
          if (matches.length !== 1) {
            totalFacts += 5;
            parts.push("unreadable");
            const reason = matches.length === 0 ? `gone from the page: "${wantName}" (Model pricing)` : `duplicate rows (${matches.length}) for "${wantName}" (Model pricing)`;
            unreadable.push({ target: `${modelId}#price.rows[${bandIndex}]`, reason });
            if (matches.length === 0) warnings.push(reason);
            unreadNotes.push(reason);
            continue;
          }
          const cells = matches[0]!;
          const prefix = price.rows.length > 1 ? `rows[${bandIndex}].` : "";
          const w5 = band.cache_write_5m ?? band.cache_write?.["5m"];
          const w1 = band.cache_write_1h ?? band.cache_write?.["1h"];
          const checkRequiredDollarCell = (field: string, rawCell: string, authoredDecimal: string | undefined): void => {
            if (authoredDecimal === undefined) {
              totalFacts += 1;
              parts.push("unreadable");
              const reason = `${modelId} Model pricing ${field}: authored price row omits ${field}`;
              unreadable.push({ target: `${modelId}#price.${field}`, reason });
              unreadNotes.push(reason);
              return;
            }
            checkDollarCell("Model pricing", field, rawCell, authoredDecimal);
          };
          checkDollarCell("Model pricing", `${prefix}input`, cells[1]!, band.input);
          checkRequiredDollarCell(`${prefix}cache_write_5m`, cells[2]!, w5);
          checkRequiredDollarCell(`${prefix}cache_write_1h`, cells[3]!, w1);
          checkRequiredDollarCell(`${prefix}cache_read`, cells[4]!, band.cache_read);
          checkDollarCell("Model pricing", `${prefix}output`, cells[5]!, band.output);
        }
      }

      // Fast mode table
      const googleCloudOnly = pageWords.includes(`For ${record.row}, these prices apply on Claude Models on Google Cloud (Anthropic managed).`);
      if (price.fast && googleCloudOnly) {
        totalFacts += 2;
        parts.push("differs");
        const message = `${record.row} fast pricing is scoped to Google Cloud`;
        differences.push({ target: `${modelId}#price`, field: "fast", expected: "Claude API", actual: "Google Cloud", message });
        diffNotes.push(message);
      } else if (price.fast) {
        if (!validFastTable) {
          totalFacts += 2;
          parts.push("unreadable");
          unreadNotes.push("Fast mode pricing table unreadable");
        } else {
          const matches = validFastTable.rows.filter((row) => rowLabel(row[0]!) === record.row);
          if (matches.length !== 1) {
            totalFacts += 2;
            parts.push("unreadable");
            const reason = matches.length === 0 ? `gone from the page: "${record.row}" (Fast mode pricing)` : `duplicate rows (${matches.length}) for "${record.row}" (Fast mode pricing)`;
            unreadable.push({ target: `${modelId}#price.fast`, reason });
            if (matches.length === 0) warnings.push(reason);
            unreadNotes.push(reason);
          } else {
            const cells = matches[0]!;
            checkDollarCell("Fast mode pricing", "fast.input", cells[1]!, price.fast.input);
            checkDollarCell("Fast mode pricing", "fast.output", cells[2]!, price.fast.output);
          }
        }
      } else if (validFastTable) {
        const unexpected = validFastTable.rows.filter((row) => baseModelName(row[0]!) === record.row);
        if (unexpected.length > 0 && !googleCloudOnly) {
          warnings.push(`new on the page: "${record.row}" (Fast mode pricing)`);
        }
      }

      // Batch processing table
      if (price.batch) {
        if (!validBatchTable) {
          totalFacts += price.batch.length * 2;
          parts.push("unreadable");
          unreadNotes.push("Batch processing table unreadable");
        } else {
          for (const [bandIndex, band] of price.batch.entries()) {
            const wantName = formatBandRowName(record, band);
            const matches = validBatchTable.rows.filter((row) => rowLabel(row[0]!) === wantName);
            if (matches.length !== 1) {
              totalFacts += 2;
              parts.push("unreadable");
              const reason = matches.length === 0 ? `gone from the page: "${wantName}" (Batch processing)` : `duplicate rows (${matches.length}) for "${wantName}" (Batch processing)`;
              unreadable.push({ target: `${modelId}#price.batch[${bandIndex}]`, reason });
              if (matches.length === 0) warnings.push(reason);
              unreadNotes.push(reason);
              continue;
            }
            const cells = matches[0]!;
            const prefix = price.batch.length > 1 ? `batch[${bandIndex}].` : "batch.";
            checkDollarCell("Batch processing", `${prefix}input`, cells[1]!, band.input);
            checkDollarCell("Batch processing", `${prefix}output`, cells[2]!, band.output);
          }
        }
      }

      // Quoted price modifiers on this page
      if (price.us_only !== undefined) {
        const indices = quotesForState("us_only");
        if (indices.length === 0 || indices.some((i) => !quoteOk.get(i))) {
          parts.push("unreadable");
          unreadNotes.push(indices.map((i) => quoteReasons.get(i)).filter(Boolean).join("; ") || "missing us_only quote");
        } else {
          parts.push("confirmed");
        }
      }
      if (price.web_search_per_1000 !== undefined) {
        const indices = quotesForState("web_search_per_1000");
        if (indices.length === 0 || indices.some((i) => !quoteOk.get(i))) {
          parts.push("unreadable");
          unreadNotes.push(indices.map((i) => quoteReasons.get(i)).filter(Boolean).join("; ") || "missing web_search_per_1000 quote");
        } else {
          parts.push("confirmed");
        }
      }

      const status = worstStatus(parts);
      const detail = status === "differs" ? diffNotes.join("; ") : status === "unreadable" ? unreadNotes[0] : undefined;
      setValue(values, modelId, "price", {
        page: pageId,
        status,
        confirmed: status === "confirmed" ? today : null,
        ...(detail ? { detail: cleanText(detail, 240) } : {}),
      });
    }

    // Check `not_taken` coverage on `Model pricing` (design section 4: warn on new/gone rows).
    if (validModelTable) {
      const seenNames = new Set(validModelTable.rows.map((row) => baseModelName(row[0]!)));
      const authoredNames = new Set(pricingModels.map(([, record]) => record.row));
      const notTakenNames = new Set(file.not_taken.flatMap((group) => group.rows));
      for (const name of seenNames) {
        if (name && !authoredNames.has(name) && !notTakenNames.has(name)) {
          warnings.push(`new on the page: "${cleanText(name, 80)}" (Model pricing)`);
        }
      }
      for (const name of notTakenNames) {
        if (!seenNames.has(name)) {
          warnings.push(`gone from the page: "${cleanText(name, 80)}" (Model pricing)`);
        }
      }
    }
  }

  // 3. Model overview pages (`Model IDs` + `Capabilities`, plus advisory F4 cross-checks).
  for (const [modelId, record] of limitsModels) {
    const limits = record.limits!;
    const idsTable = extractTable(body, "Model IDs");
    let idConfirmed = false;
    let idReason = "";
    totalFacts += 1;
    if ("error" in idsTable) {
      idReason = idsTable.error;
    } else if (!sameHeader(idsTable.header, MODEL_IDS_HEADER)) {
      idReason = `unexpected Model IDs header: ${cleanText(idsTable.header.join(" | "))}`;
    } else {
      const apiRows = idsTable.rows.filter((row) => rowLabel(row[0]!) === "Claude API");
      if (apiRows.length !== 1) {
        idReason = apiRows.length === 0 ? 'missing "Claude API" row in Model IDs' : 'duplicate "Claude API" rows in Model IDs';
      } else {
        const cell = apiRows[0]![1]!.trim();
        if (cell === `\`${modelId}\``) {
          idConfirmed = true;
          matchedFacts += 1;
        } else {
          idReason = `Model IDs "Claude API" cell is ${cleanText(cell, 80)}, expected \`${modelId}\``;
        }
      }
    }
    if (!idConfirmed) {
      unreadable.push({ target: `${modelId}#limits.model_id`, reason: idReason });
      if (limits.context_window !== undefined) {
        totalFacts += 1;
        setValue(values, modelId, "input_window", { page: pageId, status: "unreadable", confirmed: null, detail: idReason });
      }
      if (limits.max_output !== undefined) {
        totalFacts += 1;
        setValue(values, modelId, "max_output", { page: pageId, status: "unreadable", confirmed: null, detail: idReason });
      }
      continue;
    }

    const capTable = extractTable(body, "Capabilities");
    const validCap = !("error" in capTable) && sameHeader(capTable.header, CAPABILITIES_HEADER) ? capTable : null;
    if (!validCap) {
      const reason = "error" in capTable ? capTable.error : `unexpected Capabilities header: ${cleanText(capTable.header.join(" | "))}`;
      unreadable.push({ target: `${modelId}#limits.capabilities`, reason });
      if (limits.context_window !== undefined) {
        totalFacts += 1;
        setValue(values, modelId, "input_window", { page: pageId, status: "unreadable", confirmed: null, detail: reason });
      }
      if (limits.max_output !== undefined) {
        totalFacts += 1;
        setValue(values, modelId, "max_output", { page: pageId, status: "unreadable", confirmed: null, detail: reason });
      }
      continue;
    }

    const checkLimitRow = (quantity: "input_window" | "max_output", feature: string, expected: number): void => {
      totalFacts += 1;
      const matches = validCap.rows.filter((row) => rowLabel(row[0]!) === feature);
      if (matches.length !== 1) {
        const reason = matches.length === 0 ? `missing "${feature}" row in Capabilities` : `duplicate "${feature}" rows in Capabilities`;
        unreadable.push({ target: `${modelId}#${quantity}`, reason });
        setValue(values, modelId, quantity, { page: pageId, status: "unreadable", confirmed: null, detail: reason });
        return;
      }
      const rawCell = matches[0]![1]!.trim();
      const parsed = parseTokenSize(rawCell);
      if (parsed === null) {
        const reason = `${modelId} ${feature}: unreadable token size "${cleanText(rawCell, 60)}"`;
        unreadable.push({ target: `${modelId}#${quantity}`, reason });
        setValue(values, modelId, quantity, { page: pageId, status: "unreadable", confirmed: null, detail: reason });
        return;
      }
      if (parsed !== expected) {
        const detail = `${feature}: authored ${expected}, live ${parsed}`;
        differences.push({
          target: `${modelId}#${quantity}`,
          field: quantity,
          expected: String(expected),
          actual: String(parsed),
          message: `${modelId} ${detail}`,
        });
        setValue(values, modelId, quantity, { page: pageId, status: "differs", confirmed: null, detail });
        return;
      }
      matchedFacts += 1;
      setValue(values, modelId, quantity, { page: pageId, status: "confirmed", confirmed: today });
    };

    if (limits.context_window !== undefined) checkLimitRow("input_window", "Context window", limits.context_window);
    if (limits.max_output !== undefined) checkLimitRow("max_output", "Max output", limits.max_output);

    // Advisory cross-checks (design F4): warn if model page disagrees with effort/pricing pages.
    if (record.effort) {
      const effRows = validCap.rows.filter((row) => rowLabel(row[0]!) === "Default effort");
      if (effRows.length === 1) {
        const liveEffort = parseEffortCell(effRows[0]![1]!);
        if (liveEffort !== null && liveEffort !== record.effort.default) {
          warnings.push(`cross-check: ${pageId} Capabilities Default effort is \`${liveEffort}\`, authored \`${record.effort.default}\``);
        }
      }
    }
    if (record.price && record.price.rows.length === 1) {
      const single = record.price.rows[0]!;
      const modelPriceTable = extractTable(body, "Pricing");
      if (!("error" in modelPriceTable) && sameHeader(modelPriceTable.header, CAPABILITIES_HEADER)) {
        const w5 = single.cache_write_5m ?? single.cache_write?.["5m"];
        const w1 = single.cache_write_1h ?? single.cache_write?.["1h"];
        const pairs: [string, string][] = [
          ["Input", single.input],
          ["Output", single.output],
          ...(w5 !== undefined ? ([["5m cache write", w5]] as [string, string][]) : []),
          ...(w1 !== undefined ? ([["1h cache write", w1]] as [string, string][]) : []),
          ...(single.cache_read !== undefined ? ([["Cache read", single.cache_read]] as [string, string][]) : []),
        ];
        for (const [feature, authoredDecimal] of pairs) {
          const found = modelPriceTable.rows.filter((row) => rowLabel(row[0]!) === feature);
          if (found.length === 1) {
            const live = parseDollars(found[0]![1]!);
            if (live !== null && !sameDollars(live, authoredDecimal)) {
              warnings.push(`cross-check: ${pageId} Pricing ${feature} is ${formatDollar(live)}, authored ${formatDollar(authoredDecimal)}`);
            }
          }
        }
      }
    }
  }

  // 4. Cache rules (`prompt-caching` quotes → per-model cache quantities).
  for (const [modelId, record] of cacheModels) {
    const cache = record.cache!;
    const fromState = (quantity: CheckQuantity, states: ProviderDocsFile["quotes"][number]["states"][]): void => {
      const indices = states.flatMap(quotesForState);
      if (indices.length === 0 || indices.some((i) => !quoteOk.get(i))) {
        const detail = indices.map((i) => quoteReasons.get(i)).filter(Boolean).join("; ") || `missing quote for ${states.join(", ")}`;
        setValue(values, modelId, quantity, { page: pageId, status: "unreadable", confirmed: null, detail: cleanText(detail, 200) });
      } else {
        setValue(values, modelId, quantity, { page: pageId, status: "confirmed", confirmed: today });
      }
    };
    if (cache.min_tokens !== undefined) fromState("min_tokens", ["min_tokens"]);
    if (cache.max_breakpoints !== undefined) fromState("max_breakpoints", ["max_breakpoints"]);
    if (cache.lifetimes?.includes("5m")) fromState("cache_short", cache.default === "5m" ? ["default", "lifetimes"] : ["lifetimes"]);
    if (cache.lifetimes?.includes("1h")) fromState("cache_long", ["lifetimes"]);
  }

  // 5. Effort defaults (`effort` quotes → per-model `default_effort`).
  for (const [modelId, record] of effortModels) {
    const effort = record.effort!;
    const effortQuoteIndices = quotesForState("default_effort");
    const ownIndices = effortQuoteIndices.filter((i) => pageQuotes[i]!.text.replace(/\s+/g, " ").includes(record.row));
    const targetIndices = ownIndices.length > 0 ? ownIndices : effortQuoteIndices;
    const missing = targetIndices.length === 0 || targetIndices.some((i) => !quoteOk.get(i));
    if (missing) {
      const detail = targetIndices.map((i) => quoteReasons.get(i)).filter(Boolean).join("; ") || `missing default_effort quote for ${record.row}`;
      setValue(values, modelId, "default_effort", { page: pageId, status: "unreadable", confirmed: null, detail: cleanText(detail, 200) });
      continue;
    }
    const text = targetIndices.map((i) => pageQuotes[i]!.text.replace(/\s+/g, " ")).join(" ");
    if (!text.includes(`\`${effort.default}\``) && !new RegExp(`\\b${escapeRegExp(effort.default)}\\b`).test(text)) {
      const reason = `default_effort quote for ${record.row} does not mention "${effort.default}"`;
      unreadable.push({ target: `${modelId}#default_effort`, reason });
      setValue(values, modelId, "default_effort", { page: pageId, status: "unreadable", confirmed: null, detail: reason });
      continue;
    }
    setValue(values, modelId, "default_effort", { page: pageId, status: "confirmed", confirmed: today });
  }

  // 6. What a request accepts (`request`): each row of the Thinking table, and temperature from the sampling table.
  for (const [api, section] of Object.entries(file.request ?? {})) {
    if (section.page !== pageId) continue;
    const needsMatrix = Object.values(section.models).some((record) => record.thinking_types !== undefined);
    const matrix = needsMatrix ? thinkingMatrix(body) : new Map<string, Partial<Record<ThinkingType, boolean>>>();
    const temperatureQuotes = quotesForState("temperature");
    const sampling = extractTable(body, "Sampling parameters");
    const validSampling = !("error" in sampling) && sameHeader(sampling.header, ["API version", "Models", "`temperature`", "`top_p`", "`top_k`"]);
    for (const [modelId, record] of Object.entries(section.models).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (record.thinking_types !== undefined) {
        totalFacts += 1;
        const row = "error" in matrix ? undefined : matrix.get(record.row);
        if ("error" in matrix || row === undefined) {
          unreadable.push({ target: `${modelId}#request.${api}.thinking_types`, reason: "error" in matrix ? matrix.error : `no row "${cleanText(record.row, 80)}" in the table under "Thinking types by model"` });
        } else if (JSON.stringify(sortedKeys(row)) !== JSON.stringify(sortedKeys(record.thinking_types))) {
          differences.push({ target: modelId, field: `request.${api}.thinking_types`, expected: JSON.stringify(sortedKeys(record.thinking_types)), actual: JSON.stringify(sortedKeys(row)), message: `The Thinking table's row ${record.row} states other thinking.type values.` });
        } else {
          matchedFacts += 1;
        }
      }
      if (record.temperature !== undefined) {
        totalFacts += 1;
        const accepted = acceptsTemperature(record.row);
        if (accepted === undefined || section.api_version !== "2023-06-01" || !validSampling || temperatureQuotes.length !== 3 || temperatureQuotes.some((index) => !quoteOk.get(index))) {
          const detail = temperatureQuotes.map((index) => quoteReasons.get(index)).filter(Boolean).join("; ") || "missing or changed sampling table or temperature quote";
          unreadable.push({ target: `${modelId}#request.${api}.temperature`, reason: cleanText(detail, 200) });
          continue;
        }
        if (accepted !== record.temperature) {
          differences.push({ target: modelId, field: `request.${api}.temperature`, expected: String(record.temperature), actual: String(accepted), message: `The sampling rules for ${record.row} disagree with the recorded temperature setting.` });
        } else {
          matchedFacts += 1;
        }
      }
    }
  }

  if (totalFacts === 0) {
    unreadable.push({ target: `${file.id}#${pageId}`, reason: "no authored facts or quotes reference this page" });
  }

  let status: PageStatus;
  let outcome: PageOutcome;
  if (differences.length > 0) {
    status = "differs";
    outcome = "changed";
  } else if (unreadable.length > 0) {
    status = "unreadable";
    outcome = "unreadable";
  } else {
    status = "confirmed";
    outcome = "confirmed";
  }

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

/** Check every page of one provider-docs set against its fetched copies (pure, deterministic). */
export function checkProviderDocsSet(input: {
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
    pages[pageId] = checkAnthropicPage({ file, pageId, fetched: item, today, values });
  }
  return { id: file.id, pages, values };
}

/** Whether this checker knows how to verify a given set id (Anthropic tables + any quote-only set). */
export function supportsProviderDocsSet(file: ProviderDocsFile): boolean {
  return file.id === "anthropic-docs" || Object.keys(file.models).length === 0;
}
