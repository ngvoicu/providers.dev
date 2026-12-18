import { z } from "zod";
import { HttpUrl } from "../http-url.ts";
import type { ProviderDocsFile, Quoted } from "./file.ts";
import { isoDate, pageId } from "./file.ts";

/** What a check of the live page last found (the /api/v3/meta contract enum). Until the check runs, every page is `unchecked`. */
export const PAGE_STATUSES = ["confirmed", "differs", "unreadable", "unchecked"] as const;

export type PageStatus = (typeof PAGE_STATUSES)[number];

/** Detailed per-page check outcome stored in data/sources/provider-docs.json (maps into PAGE_STATUSES for /api/v3/meta). */
export const PAGE_OUTCOMES = ["confirmed", "changed", "fetch_failed", "unreadable", "unchecked"] as const;

export type PageOutcome = (typeof PAGE_OUTCOMES)[number];

/** Quantities a live-page check tracks per model record, each withdrawable independently on `differs`. */
export const CHECK_QUANTITIES = [
  "input_window",
  "max_output",
  "price",
  "cache_short",
  "cache_long",
  "min_tokens",
  "max_breakpoints",
  "default_effort",
] as const;

export type CheckQuantity = (typeof CHECK_QUANTITIES)[number];

const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);

export const DocsDifference = z.strictObject({
  target: z.string().min(1),
  field: z.string().min(1),
  expected: z.string(),
  actual: z.string(),
  message: z.string().min(1),
});

export type DocsDifference = z.infer<typeof DocsDifference>;

export const DocsUnreadable = z.strictObject({
  target: z.string().min(1),
  reason: z.string().min(1),
  control: z.string().min(1).optional(),
});

export type DocsUnreadable = z.infer<typeof DocsUnreadable>;

export const ProviderDocsPageCheck = z.strictObject({
  url: HttpUrl,
  fetch_url: HttpUrl,
  final_url: HttpUrl.nullable(),
  redirected: z.boolean(),
  read: isoDate,
  checked: isoDate,
  confirmed: isoDate.nullable(),
  status: z.enum(PAGE_STATUSES),
  outcome: z.enum(PAGE_OUTCOMES),
  http_status: z.int().min(0).max(999).nullable(),
  content_type: z.string().nullable(),
  format: z.enum(["markdown", "html"]).nullable(),
  content_sha256: sha256Hex.nullable(),
  authored_sha256: sha256Hex,
  matched_facts: z.int().min(0),
  total_facts: z.int().min(0),
  differences: z.array(DocsDifference),
  unreadable: z.array(DocsUnreadable),
  warnings: z.array(z.string()),
});

export type ProviderDocsPageCheck = z.infer<typeof ProviderDocsPageCheck>;

export const ProviderDocsValueCheck = z.strictObject({
  page: pageId,
  status: z.enum(PAGE_STATUSES),
  confirmed: isoDate.nullable(),
  detail: z.string().optional(),
});

export type ProviderDocsValueCheck = z.infer<typeof ProviderDocsValueCheck>;

export const ProviderDocsSetCheck = z.strictObject({
  id: z.string().min(1),
  pages: z.record(pageId, ProviderDocsPageCheck),
  values: z.record(z.string().min(1), z.partialRecord(z.enum(CHECK_QUANTITIES), ProviderDocsValueCheck)),
});

export type ProviderDocsSetCheck = z.infer<typeof ProviderDocsSetCheck>;

/** Stored live-page check snapshot (`data/sources/provider-docs.json`). Built statically with no network fetch. */
export const ProviderDocsCheckFile = z.strictObject({
  schema: z.literal(1),
  sets: z.record(z.string().min(1), ProviderDocsSetCheck),
});

export type ProviderDocsCheckFile = z.infer<typeof ProviderDocsCheckFile>;

/** Number of days between two `confirmed` writes when nothing else changed (design section 4). */
export const DOCS_CONFIRM_INTERVAL_DAYS = 7;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Pure UTF-8 SHA-256 hex digest (no `node:crypto` import, so `src/core` stays portable). */
export function pureSha256(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const bitLen = bytes.length * 8;
  const total = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(total);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(total - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(total - 4, bitLen >>> 0, false);
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < total; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, "0")).join("");
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/**
 * Deterministic SHA-256 fingerprint of the authored facts tied to one page of a set. Any edit to the page's URL,
 * `read` date, quotes, model values referencing that page (or `not_taken` for a pricing page) changes the digest so a
 * person's update immediately supersedes an older `differs` withdrawal without waiting for the next sync.
 */
export function authoredPageSha256(file: ProviderDocsFile, id: string): string {
  const page = file.pages[id];
  const models: Record<string, unknown> = {};
  let hasPricing = false;
  for (const modelId of Object.keys(file.models).sort()) {
    const record = file.models[modelId]!;
    const slice: Record<string, unknown> = {};
    // A changed supporting page or quote also invalidates the dependent withdrawal and confirmation.
    const support = (key: string, states?: Quoted) => ({
      page: file.pages[key], quotes: file.quotes.filter((quote) => quote.page === key && (!states || quote.states === states)),
    });
    if (record.limits?.page === id || record.limits?.max_output_page === id) {
      slice.limits = record.limits;
      if (record.limits.max_output_page) slice.maximum = support(record.limits.max_output_page);
    }
    if (record.retention?.page === id) slice.retention = record.retention;
    if (record.price?.page === id || record.price?.web_search_page === id) {
      if (record.price.web_search_page) slice.search = support(record.price.web_search_page);
      if (record.price.scheduled_cache_write) slice.batchExemption = support("caching", "tier_schedule");
      slice.price = record.price;
      hasPricing = true;
    }
    if (record.cache?.page === id) slice.cache = record.cache;
    if (record.effort?.page === id) slice.effort = record.effort;
    if (Object.keys(slice).length > 0) models[modelId] = { row: record.row, ...slice };
  }
  const quotes = file.quotes.filter((quote) => quote.page === id);
  // What the page states of requests: only where it states some, so that every other page keeps its fingerprint.
  const request = Object.fromEntries(Object.entries(file.request ?? {}).filter(([, section]) => section.page === id));
  return pureSha256(canonicalJson({
    id: file.id,
    page: id,
    url: page?.url ?? null,
    read: page?.read ?? null,
    models,
    quotes,
    ...(hasPricing ? { not_taken: file.not_taken } : {}),
    ...(Object.keys(request).length > 0 ? { request } : {}),
  }));
}

/**
 * A page's markdown in the words a reader sees: a link as its text, no bold marks. A quote is kept in these words, so
 * that it is found on the page as it is served.
 */
export function pageText(markdown: string): string {
  return markdown.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*\*/g, "");
}
