import {
  authoredPageSha256, millionths, pageText, pureSha256,
  type CheckQuantity, type ProviderDocsFile, type ProviderDocsPageCheck, type ProviderDocsSetCheck,
} from "../provider-docs.ts";
import { canonicalDocUrl, cleanText, detectBotChallenge, looksLikeHtml, parseFrontMatter, type FetchedDocPage } from "./page-text.ts";

export const words = (text: string): string => pageText(text).replace(/\s+/g, " ").trim();
export const unique = <T>(items: T[]): T | undefined => items.length === 1 ? items[0] : undefined;

export type Compare = (field: string, expected: string, actual: string | undefined, decimal?: boolean) => void;

export interface MarkdownInput {
  file: ProviderDocsFile;
  fetched: Readonly<Record<string, FetchedDocPage>>;
  today: string;
}

export interface MarkdownPage {
  file: ProviderDocsFile;
  pageId: string;
  body: string;
  text: string;
  quotes: ProviderDocsFile["quotes"];
  page: ProviderDocsPageCheck;
  check: (id: string, quantity: CheckQuantity, read: (compare: Compare) => void, primary?: string) => void;
}

/** Check authored facts only. A network response can withdraw one value, never supply its replacement. */
export function checkMarkdownSet(input: MarkdownInput, readPage: (context: MarkdownPage) => void): ProviderDocsSetCheck {
  const { file, fetched, today } = input;
  const pages: ProviderDocsSetCheck["pages"] = {};
  const values: ProviderDocsSetCheck["values"] = {};
  for (const [pageId, authored] of Object.entries(file.pages)) {
    const source = fetched[pageId];
    const redirected = !!(source?.redirected && source.finalUrl && canonicalDocUrl(source.finalUrl) !== canonicalDocUrl(authored.url));
    const page: ProviderDocsPageCheck = {
      ...authored, checked: today, confirmed: null, status: "unchecked", outcome: "unchecked",
      fetch_url: source?.fetchUrl ?? authored.url, final_url: source?.finalUrl ?? null, redirected,
      http_status: source?.httpStatus ?? null, content_type: source?.contentType ?? null,
      format: source?.ok ? source.format : null, content_sha256: source?.ok ? source.contentSha256 ?? pureSha256(source.body) : null,
      authored_sha256: authoredPageSha256(file, pageId), matched_facts: 0, total_facts: 0, differences: [], unreadable: [], warnings: [],
    };
    pages[pageId] = page;
    if (!source) continue;
    if (redirected) page.warnings.push("moved to " + cleanText(source.finalUrl!));
    const challenge = source.ok && detectBotChallenge(source.body);
    const failed = !source.ok || !!challenge;
    let failure: string | null = null;
    let body = "";
    if (!source.ok) failure = cleanText(source.error);
    else if (challenge) failure = "blocked by " + challenge;
    else if (source.format !== "markdown") failure = "expected a Markdown page";
    else {
      // Some providers supply only agent metadata, or no front matter. A named page must be ours.
      const parsed = parseFrontMatter(source.body);
      if (parsed.error) failure = parsed.error;
      else if (parsed.url && canonicalDocUrl(parsed.url) !== canonicalDocUrl(authored.url) &&
          (!redirected || canonicalDocUrl(parsed.url) !== canonicalDocUrl(source.finalUrl))) {
        failure = "front matter names another page (" + cleanText(parsed.url, 160) + ")";
      } else if (looksLikeHtml(parsed.body) || !parsed.body.trim()) failure = "expected a Markdown page";
      else body = parsed.body;
    }
    const text = words(body);
    const quotes = file.quotes.filter((quote) => quote.page === pageId);
    if (failure) page.unreadable.push({ target: pageId, reason: failure });
    else for (const quote of quotes) {
      page.total_facts++;
      if (text.includes(quote.text.replace(/\s+/g, " ").trim())) page.matched_facts++;
      else {
        const reason = "quote missing or reworded for " + quote.states + ": " + cleanText(quote.text, 90);
        page.unreadable.push({ target: pageId + "#quote." + quote.states, reason, ...(quote.control ? { control: quote.control } : {}) });
        if (quote.control) page.warnings.push(quote.control + ": " + reason);
      }
    }

    const check: MarkdownPage["check"] = (id, quantity, read, primary = pageId) => {
      const target = id + "#" + quantity;
      const before = page.differences.length;
      const missing = page.unreadable.length;
      if (!failure) read((field, expected, actual, decimal = false) => {
        page.total_facts++;
        if (actual === undefined) {
          page.unreadable.push({ target, reason: "missing or ambiguous " + id + " " + field });
        } else if (decimal ? millionths(expected) === millionths(actual) : expected === actual) {
          page.matched_facts++;
        } else {
          const message = id + " " + field + ": authored " + expected + ", live " + actual;
          page.differences.push({ target, field, expected, actual, message });
        }
      });
      const difference = page.differences[before];
      const reason = failure ?? page.unreadable[missing]?.reason;
      const status = difference ? "differs" : reason ? "unreadable" : "confirmed";
      // A quantity may require corroboration on a second page. Either contradiction withdraws it,
      // and both pages must be readable to refresh its confirmation. Keep its original page key.
      const prior = values[id]?.[quantity];
      if (prior?.status === "differs" || (prior?.status === "unreadable" && status !== "differs")) return;
      (values[id] ??= {})[quantity] = {
        page: primary, status, confirmed: status === "confirmed" ? today : null,
        ...(difference || reason ? { detail: difference?.message ?? reason } : {}),
      };
    };
    readPage({ file, pageId, body, text, page, quotes, check });

    if (!failure && !page.total_facts) page.unreadable.push({ target: pageId, reason: "no authored facts or quotes reference this page" });
    page.status = page.differences.length ? "differs" : page.unreadable.length ? "unreadable" : "confirmed";
    page.outcome = failed ? "fetch_failed" : page.status === "differs" ? "changed" : page.status;
    if (page.status === "confirmed") page.confirmed = today;
  }
  for (const [id, record] of Object.entries(file.models)) {
    const required = {
      max_output: record.limits?.max_output_page,
      price: record.price?.scheduled_cache_write ? "caching" : record.price?.web_search_page,
    };
    for (const quantity of ["max_output", "price"] as const) {
      const other = required[quantity];
      const checked = values[id]?.[quantity];
      // Missing corroboration prevents renewal. A clear contradiction on the available page still stands.
      if (checked?.status === "confirmed" && other && (!fetched[other] || !fetched[checked.page])) {
        checked.status = "unchecked";
        checked.confirmed = null;
      }
    }
  }
  return { id: file.id, pages, values };
}
