// The provider's own documentation as a source (docs/design/provider-docs-source.md): a hand-kept, dated file per set
// of pages (data/authored/provider-docs/<set>.yaml), what a person read off the provider's pages in their own rows,
// each value with its page and the day it was read. It is the source `provider-docs`, between providers.dev and
// models.dev in the one order of the safe values. Here: the file's schema, and the one function that turns a record's
// price into models.dev's `cost` shape (`docsCost`), so that a price is read in one form only. Pure: no file, no
// network, no clock.
import { isMap, isScalar, isSeq, parseDocument } from "yaml";
import { z } from "zod";
import { HttpUrl } from "./http-url.ts";
import { durationSeconds } from "./cache.ts";
import type { Json, JsonObject } from "./merge.ts";
import { product } from "./policies.ts";
import type { Dated, SafeQuantity } from "./safe.ts";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-02");
const isoDateOrInstant = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)?$/, "Use a date like 2027-03-01 or a UTC instant like 2027-03-01T08:00:00Z");
const ttlKey = z.string().regex(/^\d+[mh]$/, "A lifetime as the request control writes it: 5m, 1h, 30m, 12h");
const nonEmptyModelKey = z.string().refine((text) => text.length > 0 && text === text.trim(), "A model id must be non-empty without leading or trailing whitespace");
const nonEmptyReason = z.string().refine((text) => text.trim().length > 0, "A reason must be a non-empty string");
const boundMs = (value: string): number => {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?Z)?$/.exec(value);
  if (!match) return Number.NaN;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = match[4] === undefined ? 0 : Number(match[4]);
  const minute = match[5] === undefined ? 0 : Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return Number.NaN;
  const ms = Date.parse(value.length === 10 ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(ms)) return Number.NaN;
  const date = new Date(ms);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? ms : Number.NaN;
};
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
const PriceRow = z
  .strictObject({
    prompt_up_to: size.optional(),
    prompt_over: size.optional(),
    input: price,
    output: price,
    cache_write_5m: price.optional(),
    cache_write_1h: price.optional(),
    cache_write: z.record(ttlKey, price).optional(),
    cache_read: price.optional(),
  })
  .superRefine((row, ctx) => {
    const hasLegacy = row.cache_write_5m !== undefined || row.cache_write_1h !== undefined;
    if (hasLegacy && row.cache_write !== undefined) {
      ctx.addIssue({ code: "custom", path: ["cache_write"], message: "Use either cache_write_5m/cache_write_1h or cache_write, not both." });
    }
    if ((row.cache_write_5m !== undefined) !== (row.cache_write_1h !== undefined)) {
      ctx.addIssue({ code: "custom", message: "cache_write_5m and cache_write_1h must both be given when used." });
    }
    if (row.cache_write !== undefined && Object.keys(row.cache_write).length === 0) {
      ctx.addIssue({ code: "custom", path: ["cache_write"], message: "cache_write must name at least one lifetime (omit when the page prints none)." });
    }
  });
const TierPriceRow = z
  .strictObject({
    prompt_up_to: size.optional(),
    prompt_over: size.optional(),
    input: price,
    output: price,
    cache_read: price.optional(),
    cache_write: z.record(ttlKey, price).optional(),
  })
  .superRefine((row, ctx) => {
    if (row.cache_write !== undefined && Object.keys(row.cache_write).length === 0) {
      ctx.addIssue({ code: "custom", path: ["cache_write"], message: "cache_write must name at least one lifetime (omit when the page prints none)." });
    }
  });
const BatchRow = TierPriceRow;
const ServiceTier = z.strictObject({
  /** The service tier as a request names it (`request.service_tier`): priority, ultrafast, flex, fast. */
  tier: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/, "A service tier id is lower case, digits, hyphens and underscores"),
  /** Optional table qualifier when a page separates two tables for the same tier (e.g. "promotion", "list"). */
  label: z.string().min(1).optional(),
  /** Exclusive upper date/instant bound (`request.date < before`). */
  before: isoDateOrInstant.optional(),
  /** Inclusive lower date/instant bound (`request.date >= from`). */
  from: isoDateOrInstant.optional(),
  rows: z.array(TierPriceRow).min(1),
});

/** The values a page states in a sentence and not in a table: each needs its quote. */
export const QUOTED = [
  "us_only",
  "regional",
  "web_search_per_1000",
  "context_tier",
  "tier_schedule",
  "background_discount",
  "min_tokens",
  "max_breakpoints",
  "default",
  "lifetimes",
  "default_effort",
  "client_defaults",
  "cache_control",
] as const;
export type Quoted = (typeof QUOTED)[number];

const DocsRecord = z.strictObject({
  /** The model's name in the pages' tables. */
  row: z.string().min(1),
  limits: z
    .strictObject({
      page: pageId,
      context_window: z.int().positive().optional(),
      max_input: z.int().positive().optional(),
      max_output: z.int().positive().optional(),
    })
    .optional(),
  price: z
    .strictObject({
      page: pageId,
      rows: z.array(PriceRow).min(1),
      fast: z.strictObject({ input: price, output: price }).optional(),
      service_tiers: z.array(ServiceTier).min(1).optional(),
      batch: z.array(BatchRow).min(1).optional(),
      us_only: price.refine((text) => Number(text) > 0, "the US-only factor is above 0").optional(),
      regional: price.refine((text) => Number(text) > 0, "the regional factor is above 0").optional(),
      web_search_per_1000: price.optional(),
    })
    .optional(),
  cache: z
    .strictObject({
      page: pageId,
      min_tokens: z.int().positive().optional(),
      max_breakpoints: z.int().positive().optional(),
      lifetimes: z.array(ttlKey).min(1).optional(),
      default: ttlKey.optional(),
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
    pages: z.record(pageId, z.strictObject({ url: HttpUrl, read: isoDate })),
    /** One record per published entry of the set's providers, by its model id. */
    models: z.record(z.string().min(1), DocsRecord).default({}),
    /** Published entries of the set's providers intentionally left out of `models`, mapped `<model_id> -> reason`. */
    unrecorded: z.record(nonEmptyModelKey, nonEmptyReason).default({}),
    /** What a page says in a sentence, word for word: a link as its text, no bold marks. Optional `control` names the override/request control guarded by the sentence. */
    quotes: z.array(z.strictObject({ page: pageId, states: z.enum(QUOTED), text: z.string().min(1), control: z.string().min(1).optional() })).default([]),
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
    for (const id of Object.keys(file.unrecorded)) {
      if (Object.hasOwn(file.models, id)) {
        ctx.addIssue({ code: "custom", path: ["unrecorded", id], message: `Model "${id}" cannot appear in both models and unrecorded.` });
      }
    }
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
        needs(record.price.regional, "regional", record.price.page, at("price", "regional"));
        needs(record.price.web_search_per_1000, "web_search_per_1000", record.price.page, at("price", "web_search_per_1000"));
        if (record.price.service_tiers?.some((tier) => tier.before !== undefined || tier.from !== undefined)) {
          needs(true, "tier_schedule", record.price.page, at("price", "service_tiers"));
        }
        if (record.price.fast && record.price.service_tiers?.some((tier) => tier.tier === "fast")) {
          ctx.addIssue({ code: "custom", path: at("price", "service_tiers"), message: 'Use either price.fast or a service_tiers entry with tier "fast", not both.' });
        }
        const byTier = new Map<string, { index: number; start: number; end: number }[]>();
        (record.price.service_tiers ?? []).forEach((tier, index) => {
          const start = tier.from === undefined ? -Infinity : boundMs(tier.from);
          const end = tier.before === undefined ? Infinity : boundMs(tier.before);
          if (Number.isNaN(start)) {
            ctx.addIssue({ code: "custom", path: at("price", "service_tiers", index, "from"), message: `Invalid date "${tier.from}".` });
            return;
          }
          if (Number.isNaN(end)) {
            ctx.addIssue({ code: "custom", path: at("price", "service_tiers", index, "before"), message: `Invalid date "${tier.before}".` });
            return;
          }
          if (start >= end) {
            ctx.addIssue({ code: "custom", path: at("price", "service_tiers", index), message: `service_tiers "${tier.tier}" has from (${tier.from}) on or after before (${tier.before}).` });
            return;
          }
          const seen = byTier.get(tier.tier) ?? [];
          for (const prev of seen) {
            if (start < prev.end && prev.start < end) {
              ctx.addIssue({
                code: "custom",
                path: at("price", "service_tiers", index),
                message: `Overlapping service_tiers entries for "${tier.tier}" (entries ${prev.index + 1} and ${index + 1}) would compound multipliers.`,
              });
              break;
            }
          }
          seen.push({ index, start, end });
          byTier.set(tier.tier, seen);
        });
        if (file.id === "anthropic-docs") {
          record.price.rows.forEach((row, rowIndex) => {
            const has5m = row.cache_write_5m !== undefined || (row.cache_write !== undefined && Object.hasOwn(row.cache_write, "5m"));
            const has1h = row.cache_write_1h !== undefined || (row.cache_write !== undefined && Object.hasOwn(row.cache_write, "1h"));
            if (!has5m) {
              ctx.addIssue({ code: "custom", path: at("price", "rows", rowIndex, "cache_write_5m"), message: "anthropic-docs price rows must specify 5m cache write (cache_write_5m or cache_write.5m)." });
            }
            if (!has1h) {
              ctx.addIssue({ code: "custom", path: at("price", "rows", rowIndex, "cache_write_1h"), message: "anthropic-docs price rows must specify 1h cache write (cache_write_1h or cache_write.1h)." });
            }
            if (row.cache_read === undefined) {
              ctx.addIssue({ code: "custom", path: at("price", "rows", rowIndex, "cache_read"), message: "anthropic-docs price rows must specify cache_read." });
            }
          });
        }
      }
    }
  });
export type ProviderDocsFile = z.infer<typeof ProviderDocsFile>;

/** The keys under a record's `price` that hold no price: the page, prompt sizes, and service-tier metadata. */
const NOT_PRICES = new Set(["page", "prompt_up_to", "prompt_over", "tier", "label", "before", "from"]);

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
export const millionths = (text: string): bigint => {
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
  const writeMap = (row: (typeof rows)[number]): Record<string, string> | undefined => {
    if (row.cache_write) return row.cache_write;
    if (row.cache_write_5m !== undefined && row.cache_write_1h !== undefined) {
      return { "5m": row.cache_write_5m, "1h": row.cache_write_1h };
    }
    return undefined;
  };
  const cacheObj = (row: (typeof rows)[number]): JsonObject | undefined => {
    const writes = writeMap(row);
    const out: JsonObject = {};
    if (row.cache_read !== undefined) out.read = n(row.cache_read);
    if (writes !== undefined) {
      const numeric: JsonObject = {};
      for (const [ttl, amount] of Object.entries(writes)) numeric[ttl] = n(amount);
      out.write = numeric;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  };
  const tierPairs = (
    tierRows: readonly z.infer<typeof TierPriceRow>[],
    label: string,
  ): { pairs: { base: string; price: string }[] } | { error: string } => {
    if (tierRows.length !== rows.length || tierRows.some((row, index) => row.prompt_up_to !== rows[index]!.prompt_up_to || row.prompt_over !== rows[index]!.prompt_over)) {
      return { error: `the ${label} rows are not the price's rows, size for size` };
    }
    const pairs: { base: string; price: string }[] = [];
    for (let index = 0; index < tierRows.length; index += 1) {
      const baseRow = rows[index]!;
      const tierRow = tierRows[index]!;
      pairs.push({ base: baseRow.input, price: tierRow.input }, { base: baseRow.output, price: tierRow.output });
      if (tierRow.cache_read !== undefined) {
        if (baseRow.cache_read === undefined) return { error: `the ${label} row ${index + 1} states cache_read with no base cache_read` };
        pairs.push({ base: baseRow.cache_read, price: tierRow.cache_read });
      }
      if (tierRow.cache_write !== undefined) {
        const baseWrites = writeMap(baseRow);
        for (const [ttl, amount] of Object.entries(tierRow.cache_write)) {
          const baseWrite = baseWrites?.[ttl];
          if (baseWrite === undefined) return { error: `the ${label} row ${index + 1} states cache_write.${ttl} with no base cache_write.${ttl}` };
          pairs.push({ base: baseWrite, price: amount });
        }
      }
    }
    return { pairs };
  };
  const base = rows[0]!;
  const larger = rows.slice(1);
  const baseCache = cacheObj(base);
  const input: JsonObject = { price: n(base.input), ...(baseCache ? { cache: baseCache } : {}) };
  const output: JsonObject = { price: n(base.output) };
  if (larger.length > 0) {
    input.overrides = larger.map((row) => {
      const rowCache = cacheObj(row);
      return { when: { context: { gt: row.prompt_over! } }, price: n(row.input), ...(rowCache ? { cache: rowCache } : {}) };
    });
    output.overrides = larger.map((row) => ({ when: { context: { gt: row.prompt_over! } }, price: n(row.output) }));
  }
  const multipliers: Json[] = [];
  if (price.fast) {
    if (rows.length > 1) return { error: `one fast price (${price.fast.input} / ${price.fast.output}) for a price in ${rows.length} bands: the page states no fast price for the other bands` };
    const factor = exactFactor([{ base: base.input, price: price.fast.input }, { base: base.output, price: price.fast.output }]);
    if (factor === null) return { error: `the fast price (${price.fast.input} / ${price.fast.output}) is not one factor of the base price (${base.input} / ${base.output})` };
    multipliers.push({ when: { service_tier: { equals: "fast" } }, factor: { text: factor } });
  }
  for (const st of price.service_tiers ?? []) {
    const collected = tierPairs(st.rows, st.label ? `${st.tier} (${st.label})` : st.tier);
    if ("error" in collected) return collected;
    const factor = exactFactor(collected.pairs);
    if (factor === null) {
      const name = st.label ? `${st.tier} (${st.label})` : st.tier;
      return { error: `the ${name} prices (${st.rows.map((row) => `${row.input} / ${row.output}`).join(", ")}) are not one factor of the base prices` };
    }
    const when: JsonObject = { service_tier: { equals: st.tier } };
    if (st.before !== undefined || st.from !== undefined) {
      const date: JsonObject = {};
      if (st.before !== undefined) date.lt = st.before;
      if (st.from !== undefined) date.gte = st.from;
      when.date = date;
    }
    multipliers.push({ when, factor: { text: factor } });
  }
  if (price.us_only !== undefined) multipliers.push({ when: { region: { equals: "us" } }, factor: { text: n(price.us_only) } });
  if (price.regional !== undefined) multipliers.push({ when: { not: { region: { equals: "global" } } }, factor: { text: n(price.regional) } });
  if (price.batch) {
    const collected = tierPairs(price.batch, "batch");
    if ("error" in collected) return collected;
    const factor = exactFactor(collected.pairs);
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
  if (record.limits?.max_input !== undefined) limit.input = record.limits.max_input;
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

/** What a check of the live page last found (the /api/v2/meta contract enum). Until the check runs, every page is `unchecked`. */
export const PAGE_STATUSES = ["confirmed", "differs", "unreadable", "unchecked"] as const;
export type PageStatus = (typeof PAGE_STATUSES)[number];

/** Detailed per-page check outcome stored in data/sources/provider-docs.json (maps into PAGE_STATUSES for /api/v2/meta). */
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

function canonicalJson(value: unknown): string {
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
    if (record.limits?.page === id) slice.limits = record.limits;
    if (record.price?.page === id) {
      slice.price = record.price;
      hasPricing = true;
    }
    if (record.cache?.page === id) slice.cache = record.cache;
    if (record.effort?.page === id) slice.effort = record.effort;
    if (Object.keys(slice).length > 0) models[modelId] = { row: record.row, ...slice };
  }
  const quotes = file.quotes.filter((quote) => quote.page === id);
  return pureSha256(canonicalJson({
    id: file.id,
    page: id,
    url: page?.url ?? null,
    read: page?.read ?? null,
    models,
    quotes,
    ...(hasPricing ? { not_taken: file.not_taken } : {}),
  }));
}

/**
 * A stored page check applies only while it still speaks of the current authored page (same URL, same authored
 * fingerprint, and `read` not newer than the day the check ran).
 */
export function activePageCheck(file: ProviderDocsFile, id: string, setCheck?: ProviderDocsSetCheck): ProviderDocsPageCheck | null {
  const page = file.pages[id];
  const stored = setCheck?.pages[id];
  if (!page || !stored) return null;
  if (stored.url !== page.url) return null;
  if (page.read > stored.checked) return null;
  if (stored.authored_sha256 !== authoredPageSha256(file, id)) return null;
  return stored;
}

/** Effective date of a quantity (D6): last confirmed day if active and `>= page.read`, else the page's `read`. */
function effectiveDate(file: ProviderDocsFile, id: string | undefined, valueCheck?: ProviderDocsValueCheck, setCheck?: ProviderDocsSetCheck): Dated {
  const page = id === undefined ? undefined : file.pages[id];
  if (!page || id === undefined) return { date: null, evidence_url: null };
  const active = activePageCheck(file, id, setCheck);
  const confirmed = active ? (valueCheck?.page === id ? valueCheck.confirmed : active.confirmed) : null;
  const date = confirmed !== null && confirmed >= page.read ? confirmed : page.read;
  return { date, evidence_url: page.url };
}

/**
 * The page and the date of each quantity a record states (D6): the model's page for the limits, the prompt caching
 * page for the lifetimes, the pricing page for the price. Uses the last confirmed day where an active live-page check
 * confirmed the value, else the page's `read`.
 */
export function docsDates(file: ProviderDocsFile, record: DocsRecord, setCheck?: ProviderDocsSetCheck, modelId?: string): Record<SafeQuantity, Dated> {
  const values = modelId ? setCheck?.values[modelId] : undefined;
  return {
    input_window: effectiveDate(file, record.limits?.page, values?.input_window, setCheck),
    max_output: effectiveDate(file, record.limits?.page, values?.max_output, setCheck),
    cache_short: effectiveDate(file, record.cache?.page, values?.cache_short, setCheck),
    cache_long: effectiveDate(file, record.cache?.page, values?.cache_long, setCheck),
    price: effectiveDate(file, record.price?.page, values?.price, setCheck),
  };
}

/** The default effort a record states, with its page and effective date (confirmed if active, else `read`). Null = states none. */
export function docsEffort(file: ProviderDocsFile, record: DocsRecord, setCheck?: ProviderDocsSetCheck, modelId?: string): { value: string; date: string; evidence_url: string } | null {
  if (!record.effort) return null;
  const at = effectiveDate(file, record.effort.page, modelId ? setCheck?.values[modelId]?.default_effort : undefined, setCheck);
  return at.date && at.evidence_url ? { value: record.effort.default, date: at.date, evidence_url: at.evidence_url } : null;
}

export interface WithdrawnQuantity {
  quantity: CheckQuantity;
  page: string;
  url: string;
  detail: string;
}

/**
 * Apply an active live-page check to one authored model record (D7): any quantity whose live page unambiguously states
 * another value (`differs`) is withdrawn so the next source (models.dev) takes over until a person updates the file.
 * `unreadable` (including fetch errors) and `unchecked` leave every authored value intact.
 */
export function applyDocsCheck(
  file: ProviderDocsFile,
  modelId: string,
  record: DocsRecord,
  setCheck?: ProviderDocsSetCheck,
): { record: DocsRecord; withdrawn: WithdrawnQuantity[] } {
  const values = setCheck?.values[modelId];
  if (!values) return { record, withdrawn: [] };
  const isDiffers = (quantity: CheckQuantity, page: string | undefined): ProviderDocsValueCheck | null => {
    if (!page) return null;
    const item = values[quantity];
    if (!item || item.page !== page || item.status !== "differs") return null;
    return activePageCheck(file, page, setCheck) ? item : null;
  };
  const withdrawn: WithdrawnQuantity[] = [];
  const note = (quantity: CheckQuantity, page: string, item: ProviderDocsValueCheck): void => {
    withdrawn.push({
      quantity,
      page,
      url: file.pages[page]?.url ?? "",
      detail: item.detail ?? `${quantity} differs on the live page`,
    });
  };
  let next: DocsRecord = record;
  const clone = (): DocsRecord => (next === record ? { ...record } : next);

  if (record.limits) {
    let limits = record.limits;
    const dropWindow =
      record.limits.context_window !== undefined || record.limits.max_input !== undefined
        ? isDiffers("input_window", record.limits.page)
        : null;
    const dropOutput = record.limits.max_output !== undefined ? isDiffers("max_output", record.limits.page) : null;
    if (dropWindow) {
      note("input_window", record.limits.page, dropWindow);
      const { context_window: _w, max_input: _i, ...rest } = limits;
      limits = rest;
    }
    if (dropOutput) {
      note("max_output", record.limits.page, dropOutput);
      const { max_output: _o, ...rest } = limits;
      limits = rest;
    }
    if (limits !== record.limits) {
      next = clone();
      if (limits.context_window === undefined && limits.max_input === undefined && limits.max_output === undefined) delete next.limits;
      else next.limits = limits;
    }
  }

  if (record.price) {
    const dropPrice = isDiffers("price", record.price.page);
    if (dropPrice) {
      note("price", record.price.page, dropPrice);
      next = clone();
      delete next.price;
    }
  }

  if (record.cache) {
    let cache = record.cache;
    const dropMin = record.cache.min_tokens !== undefined ? isDiffers("min_tokens", record.cache.page) : null;
    const dropBp = record.cache.max_breakpoints !== undefined ? isDiffers("max_breakpoints", record.cache.page) : null;
    const sortedTtls = [...(record.cache.lifetimes ?? [])].sort((a, b) => (durationSeconds(a) ?? 0) - (durationSeconds(b) ?? 0));
    const shortTtl = sortedTtls[0];
    const longTtl = sortedTtls.length > 1 ? sortedTtls.at(-1) : undefined;
    const dropShort = shortTtl ? isDiffers("cache_short", record.cache.page) : null;
    const dropLong = longTtl ? isDiffers("cache_long", record.cache.page) : null;
    if (dropMin) {
      note("min_tokens", record.cache.page, dropMin);
      const { min_tokens: _m, ...rest } = cache;
      cache = rest;
    }
    if (dropBp) {
      note("max_breakpoints", record.cache.page, dropBp);
      const { max_breakpoints: _b, ...rest } = cache;
      cache = rest;
    }
    if (dropShort || dropLong) {
      if (dropShort) note("cache_short", record.cache.page, dropShort);
      if (dropLong) note("cache_long", record.cache.page, dropLong);
      const remaining = (cache.lifetimes ?? []).filter((ttl) => !((dropShort && ttl === shortTtl) || (dropLong && ttl === longTtl)));
      const { lifetimes: _l, ...rest } = cache;
      cache = remaining.length > 0 ? { ...rest, lifetimes: remaining } : rest;
    }
    if (cache !== record.cache) {
      next = clone();
      if (cache.min_tokens === undefined && cache.max_breakpoints === undefined && cache.lifetimes === undefined && cache.default === undefined) delete next.cache;
      else next.cache = cache;
    }
  }

  if (record.effort) {
    const dropEffort = isDiffers("default_effort", record.effort.page);
    if (dropEffort) {
      note("default_effort", record.effort.page, dropEffort);
      next = clone();
      delete next.effort;
    }
  }

  return { record: next, withdrawn };
}

/** Whole UTC calendar days from `earlier` to `later` (`YYYY-MM-DD`). */
export function daysBetween(earlier: string, later: string): number {
  const ms = (iso: string): number => {
    const [y, m, d] = iso.split("-").map(Number);
    return Date.UTC(y!, m! - 1, d!);
  };
  return Math.round((ms(later) - ms(earlier)) / 86_400_000);
}

/**
 * Merge a freshly computed check snapshot with the previous stored snapshot (design section 4):
 * - Preserves an active `differs` withdrawal across `unreadable` (including `fetch_failed`) and `unchecked` re-checks
 *   while the authored page (`url` + `authored_sha256`) is unchanged, both at page level and per model/quantity. Only
 *   a clean fresh read (`confirmed`, or a new `differs`) or an authored edit (`authored_sha256` change) clears it.
 * - Preserves the last `confirmed` day on `unreadable` (including `fetch_failed`) and `differs` so transient errors
 *   never wipe out the prior confirmation date.
 * - Keeps any set named in `options.preserveSets` verbatim from `previous` (never re-dating `confirmed` or clearing
 *   `differs`, even after `intervalDays` or with `force: true`), so partial runs (`--set=<id>`), unsupported sets,
 *   and unparseable authored YAML files never mutate or drop unread sets.
 * - Keeps the previous page entry untouched when status/diagnostics/authored fingerprint are unchanged and (for
 *   `confirmed`) the stored `confirmed` day is less than 7 days old — unless `force` is true — so daily "still the
 *   same" sync runs do not produce empty commits.
 */
export function mergeDocsCheckFile(
  previous: ProviderDocsCheckFile | undefined,
  next: ProviderDocsCheckFile,
  today: string,
  options: { force?: boolean; intervalDays?: number; preserveSets?: readonly string[] | ReadonlySet<string> } = {},
): { file: ProviderDocsCheckFile; changed: boolean } {
  const force = options.force === true;
  const intervalDays = options.intervalDays ?? DOCS_CONFIRM_INTERVAL_DAYS;
  const preserved = new Set(options.preserveSets ?? []);
  const sets: Record<string, ProviderDocsSetCheck> = {};
  const isInconclusive = (status: PageStatus): boolean => status === "unreadable" || status === "unchecked";
  const setIds = new Set(Object.keys(next.sets));
  if (previous) {
    for (const setId of preserved) {
      if (Object.hasOwn(previous.sets, setId)) setIds.add(setId);
    }
  }

  for (const setId of [...setIds].sort()) {
    const prevSet = previous?.sets[setId];
    if (preserved.has(setId) && prevSet !== undefined) {
      sets[setId] = prevSet;
      continue;
    }
    const nextSet = next.sets[setId]!;
    const pages: Record<string, ProviderDocsPageCheck> = {};
    const keptPages = new Set<string>();
    const stuckPages = new Set<string>();
    const sameAuthoredPage = new Map<string, boolean>();

    for (const pid of Object.keys(nextSet.pages).sort()) {
      const fresh = nextSet.pages[pid]!;
      const prev = prevSet?.pages[pid];
      const sameAuthored = prev !== undefined && prev.url === fresh.url && prev.authored_sha256 === fresh.authored_sha256;
      sameAuthoredPage.set(pid, sameAuthored);
      // D7 withdrawal stickiness: never let a failed/unreadable re-check clear an active page-level `differs`.
      if (sameAuthored && prev.status === "differs" && isInconclusive(fresh.status)) {
        pages[pid] = prev;
        keptPages.add(pid);
        stuckPages.add(pid);
      }
    }

    // Detect per-model/per-quantity `differs` values that became unreadable/absent on a readable re-check.
    const stickyDiffTargets = new Map<string, Set<string>>();
    const modelIds = [...new Set([...Object.keys(nextSet.values), ...Object.keys(prevSet?.values ?? {})])].sort();
    for (const modelId of modelIds) {
      const nextModel = nextSet.values[modelId];
      const prevModel = prevSet?.values[modelId];
      if (!prevModel) continue;
      for (const quantity of CHECK_QUANTITIES) {
        const prev = prevModel[quantity];
        if (!prev || prev.status !== "differs") continue;
        if (stuckPages.has(prev.page) || !sameAuthoredPage.get(prev.page)) continue;
        const fresh = nextModel?.[quantity];
        if (fresh === undefined || (fresh.page === prev.page && isInconclusive(fresh.status))) {
          let targets = stickyDiffTargets.get(prev.page);
          if (!targets) {
            targets = new Set();
            stickyDiffTargets.set(prev.page, targets);
          }
          targets.add(`${modelId}#${quantity}`);
        }
      }
    }

    for (const pid of Object.keys(nextSet.pages).sort()) {
      if (stuckPages.has(pid)) continue;
      const fresh = nextSet.pages[pid]!;
      const prev = prevSet?.pages[pid];
      const sameAuthored = sameAuthoredPage.get(pid) === true;
      const stickyTargets = stickyDiffTargets.get(pid);
      let candidate = fresh;
      if (sameAuthored && prev && stickyTargets && stickyTargets.size > 0) {
        const existingKeys = new Set(fresh.differences.map((d) => canonicalJson(d)));
        const carriedDiffs = prev.differences.filter((d) => stickyTargets.has(d.target) && !existingKeys.has(canonicalJson(d)));
        candidate = {
          ...fresh,
          status: "differs",
          outcome: "changed",
          confirmed: prev.confirmed,
          differences: [...fresh.differences, ...carriedDiffs],
        };
      }
      const carried: ProviderDocsPageCheck =
        candidate.status === "confirmed"
          ? { ...candidate, confirmed: today }
          : { ...candidate, confirmed: sameAuthored ? prev!.confirmed : candidate.confirmed };
      const sameOutcome =
        sameAuthored &&
        prev!.status === carried.status &&
        prev!.outcome === carried.outcome &&
        prev!.final_url === carried.final_url &&
        prev!.redirected === carried.redirected &&
        prev!.matched_facts === carried.matched_facts &&
        prev!.total_facts === carried.total_facts &&
        prev!.http_status === carried.http_status &&
        prev!.format === carried.format &&
        canonicalJson(prev!.differences) === canonicalJson(carried.differences) &&
        canonicalJson(prev!.unreadable) === canonicalJson(carried.unreadable) &&
        canonicalJson(prev!.warnings) === canonicalJson(carried.warnings);

      if (!force && sameOutcome) {
        if (carried.status === "confirmed" && prev!.confirmed !== null) {
          const age = daysBetween(prev!.confirmed, today);
          if (age >= 0 && age < intervalDays) {
            pages[pid] = prev!;
            keptPages.add(pid);
            continue;
          }
        } else if (carried.status !== "confirmed") {
          pages[pid] = prev!;
          keptPages.add(pid);
          continue;
        }
      }
      pages[pid] = carried;
    }

    const values: ProviderDocsSetCheck["values"] = {};
    for (const modelId of modelIds) {
      const nextModel = nextSet.values[modelId];
      const prevModel = prevSet?.values[modelId];
      const mergedModel: Partial<Record<CheckQuantity, ProviderDocsValueCheck>> = {};
      for (const quantity of CHECK_QUANTITIES) {
        const fresh = nextModel?.[quantity];
        const prev = prevModel?.[quantity];
        const pageId = fresh?.page ?? prev?.page;
        if (!pageId || !Object.hasOwn(nextSet.pages, pageId)) continue;
        const sameAuthored = prev !== undefined && prev.page === pageId && sameAuthoredPage.get(pageId) === true;
        if (stuckPages.has(pageId) && sameAuthored) {
          mergedModel[quantity] = prev;
        } else if (sameAuthored && prev.status === "differs" && (fresh === undefined || isInconclusive(fresh.status))) {
          mergedModel[quantity] = prev;
        } else if (!fresh) {
          continue;
        } else if (
          keptPages.has(fresh.page) &&
          sameAuthored &&
          prev.status === fresh.status &&
          prev.detail === fresh.detail &&
          (fresh.status !== "confirmed" ||
            (prev.confirmed !== null &&
              daysBetween(prev.confirmed, today) >= 0 &&
              daysBetween(prev.confirmed, today) < intervalDays))
        ) {
          mergedModel[quantity] = prev;
        } else if (fresh.status === "confirmed") {
          mergedModel[quantity] = { ...fresh, confirmed: today };
        } else {
          mergedModel[quantity] = { ...fresh, confirmed: sameAuthored ? prev.confirmed : fresh.confirmed };
        }
      }
      if (Object.keys(mergedModel).length > 0) values[modelId] = mergedModel;
    }

    sets[setId] = { id: nextSet.id, pages, values };
  }

  const file: ProviderDocsCheckFile = { schema: 1, sets };
  const changed = previous === undefined || canonicalJson(previous) !== canonicalJson(file);
  return { file, changed };
}

/** A set as /api/v2/meta lists it (`provider_docs`). Every key always present; exact contract shape. */
export interface ProviderDocsMeta {
  id: string;
  name: string;
  providers: string[];
  pages: { url: string; read: string; confirmed: string | null; status: PageStatus }[];
}

export function docsMeta(file: ProviderDocsFile, setCheck?: ProviderDocsSetCheck): ProviderDocsMeta {
  return {
    id: file.id,
    name: file.name,
    providers: [...file.providers],
    pages: Object.entries(file.pages).map(([id, page]) => {
      const active = activePageCheck(file, id, setCheck);
      return active
        ? { url: page.url, read: page.read, confirmed: active.confirmed, status: active.status }
        : { url: page.url, read: page.read, confirmed: null, status: "unchecked" as const };
    }),
  };
}

/**
 * A page's markdown in the words a reader sees: a link as its text, no bold marks. A quote is kept in these words, so
 * that it is found on the page as it is served.
 */
export function pageText(markdown: string): string {
  return markdown.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*\*/g, "");
}

