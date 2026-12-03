// The provider's own documentation as a source (docs/design/provider-docs-source.md): a hand-kept, dated file per set
// of pages (data/authored/provider-docs/<set>.yaml), what a person read off the provider's pages in their own rows,
// each value with its page and the day it was read. It is the source `provider-docs`, between providers.dev and
// models.dev in the one order of the safe values. Here: the file's schema, and the one function that turns a record's
// price into models.dev's `cost` shape (`docsCost`), so that a price is read in one form only. Pure: no file, no
// network, no clock.
import { isMap, isScalar, isSeq, parseDocument } from "yaml";
import { z } from "zod";
import type { Json, JsonObject } from "./merge.ts";
import { product } from "./policies.ts";
import type { Dated, SafeQuantity } from "./safe.ts";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-02");
/**
 * A price as written in the file: a plain decimal of US dollars with at most six places, the precision the site
 * publishes. It is read from its text (`parseDocsYaml`), never from the float a YAML parser makes of it, so a price with
 * more places, or one that is not a plain decimal (1e1, .5, 1_000), stops the build at its row.
 */
const DECIMAL = /^(0|[1-9][0-9]*)(\.[0-9]{1,6})?$/;
const price = z.string({ error: "a price is read from its text in the file (parseDocsYaml): a plain decimal such as 0.20" }).superRefine((text, ctx) => {
  if (!DECIMAL.test(text)) ctx.addIssue({ code: "custom", message: `the price ${JSON.stringify(text)} is not a plain decimal of US dollars with at most six places` });
});
const pageId = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "A page id is lower case, digits and hyphens");
/** A prompt size the page names a row by: "for prompts up to 100,000 tokens", "for prompts over 100,000 tokens". */
const size = z.int().positive();

/** One row of the page's table of model prices, US dollars per million tokens. */
const PriceRow = z.strictObject({
  prompt_up_to: size.optional(),
  prompt_over: size.optional(),
  input: price,
  output: price,
  cache_write_5m: price,
  cache_write_1h: price,
  cache_read: price,
});
const BatchRow = z.strictObject({ prompt_up_to: size.optional(), prompt_over: size.optional(), input: price, output: price });

/** The values a page states in a sentence and not in a table: each needs its quote. */
export const QUOTED = ["us_only", "web_search_per_1000", "min_tokens", "max_breakpoints", "default", "lifetimes", "default_effort"] as const;
export type Quoted = (typeof QUOTED)[number];

const DocsRecord = z.strictObject({
  /** The model's name in the pages' tables. */
  row: z.string().min(1),
  limits: z
    .strictObject({ page: pageId, context_window: z.int().positive().optional(), max_output: z.int().positive().optional() })
    .optional(),
  price: z
    .strictObject({
      page: pageId,
      rows: z.array(PriceRow).min(1),
      fast: z.strictObject({ input: price, output: price }).optional(),
      batch: z.array(BatchRow).min(1).optional(),
      us_only: price.refine((text) => Number(text) > 0, "the US-only factor is above 0").optional(),
      web_search_per_1000: price.optional(),
    })
    .optional(),
  cache: z
    .strictObject({
      page: pageId,
      min_tokens: z.int().positive().optional(),
      max_breakpoints: z.int().positive().optional(),
      lifetimes: z.array(z.string().regex(/^\d+[mh]$/, "A lifetime as the request control writes it: 5m, 1h")).min(1).optional(),
      default: z.string().regex(/^\d+[mh]$/, "A lifetime as the request control writes it: 5m, 1h").optional(),
    })
    .optional(),
  /**
   * The effort a request gets when it names none, as the page says it in a sentence (since 1.28.0): an effort level as
   * a request writes it (low, medium, high). It rests on its quote, `default_effort` under quotes.
   */
  effort: z
    .strictObject({ page: pageId, default: z.string().regex(/^[a-z]+$/, "An effort level as a request writes it: low, medium, high") })
    .optional(),
});
export type DocsRecord = z.infer<typeof DocsRecord>;

export const ProviderDocsFile = z
  .strictObject({
    /** The set's id, `<file name>-docs`: shown in /api/v1/meta. */
    id: z.string().regex(/^[a-z0-9][a-z0-9-]*-docs$/, "The id is the file's name followed by -docs"),
    /** The set's name, as a page names the source: "Anthropic's documentation". */
    name: z.string().min(1),
    /** The providers whose entries the set speaks for. Never a reseller. */
    providers: z.array(z.string().min(1)).min(1),
    pages: z.record(pageId, z.strictObject({ url: z.url(), read: isoDate })),
    /** One record per published entry of the set's providers, by its model id. */
    models: z.record(z.string().min(1), DocsRecord).default({}),
    /** What a page says in a sentence, word for word: a link as its text, no bold marks. */
    quotes: z.array(z.strictObject({ page: pageId, states: z.enum(QUOTED), text: z.string().min(1) })).default([]),
    /** Rows of the pages' tables that have no record, each with its reason. */
    not_taken: z.array(z.strictObject({ rows: z.array(z.string().min(1)).min(1), reason: z.string().min(1) })).default([]),
  })
  .superRefine((file, ctx) => {
    const page = (id: string, path: (string | number)[]): void => {
      if (!(id in file.pages)) ctx.addIssue({ code: "custom", path, message: `No page "${id}" under pages.` });
    };
    const quoted = new Map<Quoted, Set<string>>();
    file.quotes.forEach((quote, index) => {
      page(quote.page, ["quotes", index, "page"]);
      quoted.set(quote.states, (quoted.get(quote.states) ?? new Set()).add(quote.page));
    });
    const needs = (value: unknown, states: Quoted, on: string, path: (string | number)[]): void => {
      if (value === undefined) return;
      if (!quoted.get(states)?.has(on)) ctx.addIssue({ code: "custom", path, message: `${states} rests on a sentence of the page "${on}": it needs its quote under quotes.` });
    };
    for (const [id, record] of Object.entries(file.models)) {
      const at = (...rest: (string | number)[]): (string | number)[] => ["models", id, ...rest];
      if (record.limits) page(record.limits.page, at("limits", "page"));
      if (record.cache) {
        page(record.cache.page, at("cache", "page"));
        for (const key of ["min_tokens", "max_breakpoints", "default", "lifetimes"] as const) needs(record.cache[key], key, record.cache.page, at("cache", key));
      }
      if (record.effort) {
        page(record.effort.page, at("effort", "page"));
        needs(record.effort.default, "default_effort", record.effort.page, at("effort", "default"));
      }
      if (record.price) {
        page(record.price.page, at("price", "page"));
        needs(record.price.us_only, "us_only", record.price.page, at("price", "us_only"));
        needs(record.price.web_search_per_1000, "web_search_per_1000", record.price.page, at("price", "web_search_per_1000"));
      }
    }
  });
export type ProviderDocsFile = z.infer<typeof ProviderDocsFile>;

/** The keys under a record's `price` that hold no price: the page, and the prompt sizes of a band. */
const NOT_PRICES = new Set(["page", "prompt_up_to", "prompt_over"]);

/**
 * A provider-docs file's YAML, with every price under a record's `price` kept as the text it is written as (the
 * scalar's source), so that `ProviderDocsFile` reads the decimal as written, never the float the parser makes of it.
 * Every other value is parsed as YAML parses it. Throws on a YAML error, as `parse` does.
 */
export function parseDocsYaml(text: string): unknown {
  const document = parseDocument(text);
  if (document.errors.length > 0) throw document.errors[0]!;
  const asText = (node: unknown): void => {
    if (isScalar(node)) {
      if (typeof node.value === "number") node.value = node.source ?? String(node.value);
    } else if (isMap(node)) {
      for (const pair of node.items) if (!(isScalar(pair.key) && NOT_PRICES.has(String(pair.key.value)))) asText(pair.value);
    } else if (isSeq(node)) {
      for (const item of node.items) asText(item);
    }
  };
  const models = document.get("models", true);
  if (isMap(models)) for (const pair of models.items) if (isMap(pair.value)) asText(pair.value.get("price", true));
  return document.toJS();
}

// ---- the record's price as models.dev's `cost` (D4)

/** A price as its text in the file, in whole millionths of a dollar: exact. */
const millionths = (text: string): bigint => {
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole!) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
};

/**
 * The one factor that turns every base price into the page's price for it, exactly. The arithmetic is in whole
 * millionths of a dollar, as the prices are written: the factor is the first price over its base, as a decimal of at
 * most twelve places (null where there is none), and it is accepted only where it gives every other price exactly,
 * and where the amount published for each, `product(base, factor)`, is the authored price, digit for digit.
 */
function exactFactor(pairs: readonly { base: string; price: string }[]): number | null {
  const first = pairs[0];
  if (!first) return null;
  const base = millionths(first.base);
  const price = millionths(first.price);
  if (base === 0n) return null;
  let factor: { digits: bigint; scale: number } | null = null;
  for (let places = 0; places <= 12 && factor === null; places += 1) {
    const scaled = price * 10n ** BigInt(places);
    if (scaled % base === 0n) factor = { digits: scaled / base, scale: places };
  }
  if (factor === null) return null;
  const { digits, scale } = factor;
  if (pairs.some((pair) => digits * millionths(pair.base) !== millionths(pair.price) * 10n ** BigInt(scale))) return null;
  const text = digits.toString().padStart(scale + 1, "0");
  const number = Number(scale === 0 ? text : `${text.slice(0, -scale)}.${text.slice(-scale)}`);
  return pairs.every((pair) => product(Number(pair.base), number) === Number(pair.price)) ? number : null;
}

/**
 * A record's price in models.dev's `cost` shape, so that `pricingOf`, `priceParts` and the comparison of prices read
 * one form of a price. It refuses rather than guesses:
 * - bands by prompt size that do not rise: a row over N follows a row up to N, a row's upper size is above its lower
 *   one, the first row has no lower size and the last no upper size;
 * - a fast price for a model priced in several bands: the page's one fast row would make a second one the page does
 *   not state;
 * - a fast or batch price that is not one factor of the base price, exactly in millionths of a dollar, for every part
 *   and every band it applies to (`exactFactor`), or batch rows that are not the price's rows.
 * Every price is the text of the file (`DocsPrice`); the cost holds it as the number it writes.
 * The multipliers are written in the order models.dev uses: fast, region, batch. The pages give the fast and batch
 * prices of input and output only, and say in words that the cache multipliers apply on top: a factor on every text
 * price says exactly that.
 */
export function docsCost(price: NonNullable<DocsRecord["price"]>): { cost: JsonObject } | { error: string } {
  const rows = price.rows;
  const n = Number;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    const before = rows[index - 1];
    if (index === 0 && row.prompt_over !== undefined) return { error: "the first price row is a row over a size" };
    if (before && (before.prompt_up_to === undefined || row.prompt_over !== before.prompt_up_to)) return { error: `price row ${index + 1} does not follow the row before it (over ${row.prompt_over ?? "no size"}, after up to ${before.prompt_up_to ?? "no size"})` };
    if (row.prompt_over !== undefined && row.prompt_up_to !== undefined && row.prompt_up_to <= row.prompt_over) return { error: `price row ${index + 1} is for prompts over ${row.prompt_over} and up to ${row.prompt_up_to}: its upper size must be above its lower one` };
    if (index === rows.length - 1 && row.prompt_up_to !== undefined) return { error: "the last price row has an upper size" };
  }
  const base = rows[0]!;
  const write = (row: (typeof rows)[number]): JsonObject => ({ "5m": n(row.cache_write_5m), "1h": n(row.cache_write_1h) });
  const larger = rows.slice(1);
  const input: JsonObject = { price: n(base.input), cache: { read: n(base.cache_read), write: write(base) } };
  const output: JsonObject = { price: n(base.output) };
  if (larger.length > 0) {
    input.overrides = larger.map((row) => ({ when: { context: { gt: row.prompt_over! } }, price: n(row.input), cache: { read: n(row.cache_read), write: write(row) } }));
    output.overrides = larger.map((row) => ({ when: { context: { gt: row.prompt_over! } }, price: n(row.output) }));
  }
  const multipliers: Json[] = [];
  if (price.fast) {
    if (rows.length > 1) return { error: `one fast price (${price.fast.input} / ${price.fast.output}) for a price in ${rows.length} bands: the page states no fast price for the other bands` };
    const factor = exactFactor([{ base: base.input, price: price.fast.input }, { base: base.output, price: price.fast.output }]);
    if (factor === null) return { error: `the fast price (${price.fast.input} / ${price.fast.output}) is not one factor of the base price (${base.input} / ${base.output})` };
    multipliers.push({ when: { service_tier: { equals: "fast" } }, factor: { text: factor } });
  }
  if (price.us_only !== undefined) multipliers.push({ when: { region: { equals: "us" } }, factor: { text: n(price.us_only) } });
  if (price.batch) {
    if (price.batch.length !== rows.length || price.batch.some((row, index) => row.prompt_up_to !== rows[index]!.prompt_up_to || row.prompt_over !== rows[index]!.prompt_over)) {
      return { error: "the batch rows are not the price's rows, size for size" };
    }
    const factor = exactFactor(price.batch.flatMap((row, index) => [{ base: rows[index]!.input, price: row.input }, { base: rows[index]!.output, price: row.output }]));
    if (factor === null) return { error: `the batch prices (${price.batch.map((row) => `${row.input} / ${row.output}`).join(", ")}) are not one factor of the base prices` };
    multipliers.push({ when: { batch: { equals: true } }, factor: { text: factor } });
  }
  const cost: JsonObject = { text: { input, output } };
  if (multipliers.length > 0) cost.multipliers = multipliers;
  if (price.web_search_per_1000 !== undefined) cost.web_search = { price: n(price.web_search_per_1000) };
  return { cost };
}

/**
 * A record as an entry in the models.dev v2 shape, with what it states only: `limit` (context, output),
 * `capabilities.cache.explicit` (the lifetimes, the minimum and the breakpoints) and `cost`. It is read by the same
 * code as an imported or a published entry. No `cost` where the record states no price, or where `docsCost` refuses it
 * (`error`).
 */
export function docsEntry(record: DocsRecord): { entry: JsonObject; error: string | null } {
  const entry: JsonObject = {};
  const limit: JsonObject = {};
  if (record.limits?.context_window !== undefined) limit.context = record.limits.context_window;
  if (record.limits?.max_output !== undefined) limit.output = record.limits.max_output;
  if (Object.keys(limit).length > 0) entry.limit = limit;
  if (record.cache) {
    const explicit: JsonObject = {};
    if (record.cache.lifetimes) explicit.ttl = [...record.cache.lifetimes];
    if (record.cache.min_tokens !== undefined) explicit.min_tokens = record.cache.min_tokens;
    if (record.cache.max_breakpoints !== undefined) explicit.max_breakpoints = record.cache.max_breakpoints;
    if (Object.keys(explicit).length > 0) entry.capabilities = { cache: { explicit } };
  }
  if (!record.price) return { entry, error: null };
  const made = docsCost(record.price);
  if ("error" in made) return { entry, error: made.error };
  entry.cost = made.cost;
  return { entry, error: null };
}

/**
 * The page and the date of each quantity a record states (D6): the model's page for the limits, the prompt caching
 * page for the lifetimes, the pricing page for the price. The date is the page's `read`; the check of the live pages,
 * which will move it to the last day it found the page stating the value, is not built yet.
 */
export function docsDates(file: ProviderDocsFile, record: DocsRecord): Record<SafeQuantity, Dated> {
  const of = (page: string | undefined): Dated => {
    const found = page === undefined ? undefined : file.pages[page];
    return found ? { date: found.read, evidence_url: found.url } : { date: null, evidence_url: null };
  };
  return {
    input_window: of(record.limits?.page),
    max_output: of(record.limits?.page),
    cache_short: of(record.cache?.page),
    cache_long: of(record.cache?.page),
    price: of(record.price?.page),
  };
}

/** The default effort a record states, with its page and the day it was read. Null = it states none. */
export function docsEffort(file: ProviderDocsFile, record: DocsRecord): { value: string; date: string; evidence_url: string } | null {
  const page = record.effort ? file.pages[record.effort.page] : undefined;
  return record.effort && page ? { value: record.effort.default, date: page.read, evidence_url: page.url } : null;
}

/** What a check of the live page last found. Until the check runs, every page is `unchecked`. */
export const PAGE_STATUSES = ["confirmed", "differs", "unreadable", "unchecked"] as const;

/** A set as /api/v1/meta lists it (`provider_docs`). Every key always present. */
export interface ProviderDocsMeta {
  id: string;
  name: string;
  providers: string[];
  pages: { url: string; read: string; confirmed: string | null; status: (typeof PAGE_STATUSES)[number] }[];
}

export function docsMeta(file: ProviderDocsFile): ProviderDocsMeta {
  return {
    id: file.id,
    name: file.name,
    providers: [...file.providers],
    pages: Object.values(file.pages).map((page) => ({ url: page.url, read: page.read, confirmed: null, status: "unchecked" as const })),
  };
}

/**
 * A page's markdown in the words a reader sees: a link as its text, no bold marks. A quote is kept in these words, so
 * that it is found on the page as it is served.
 */
export function pageText(markdown: string): string {
  return markdown.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*\*/g, "");
}

