import { isMap, isScalar, isSeq, parseDocument } from "yaml";
import { z } from "zod";
import { HttpUrl } from "../http-url.ts";

export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-02");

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

export const pageId = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "A page id is lower case, digits and hyphens");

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

export const TierPriceRow = z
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
  "audio_input",
  "price_conditions",
  "max_output",
  "temperature",
] as const;

export type Quoted = (typeof QUOTED)[number];

const DocsRecord = z.strictObject({
  /** The model's name in the pages' tables. */
  row: z.string().min(1),
  /** Leave these fields entirely to the existing correction while sourcing other, disjoint quantities. */
  retain_overrides: z.array(z.enum(["max_output", "explicit_cache", "implicit_ttl"])).min(1).optional(),
  limits: z
    .strictObject({
      page: pageId,
      /** Numeric maximum corroborating the model card's rounded output limit. */
      max_output_page: pageId.optional(),
      context_window: z.int().positive().optional(),
      max_input: z.int().positive().optional(),
      max_output: z.int().positive().optional(),
      /**
       * The input and output caps a page states by request mode inside its context window (Qwen4-Max: the plain row
       * and thinking mode). Each is checked on the page. No cap holds for every request, so the record states no input
       * window, not these caps and not the context either, and providers.dev withholds the entry's one usable input
       * with the page as its evidence (`docsModeLimits`).
       */
      modes: z.record(z.string().regex(/^[a-z][a-z-]*$/, "A mode is lower case words joined by hyphens"),
        z.strictObject({ max_input: z.int().positive(), max_output: z.int().positive() })).optional(),
    })
    .optional(),
  price: z
    .strictObject({
      page: pageId,
      rows: z.array(PriceRow).min(1),
      fast: z.strictObject({ input: price, output: price }).optional(),
      service_tiers: z.array(ServiceTier).min(1).optional(),
      batch: z.array(BatchRow).min(1).optional(),
      /** Non-batch implicit cache writes as a multiple of the service tier's input price. */
      scheduled_cache_write: z.strictObject({
        from: isoDate.refine((value) => Number.isFinite(boundMs(value)), "Invalid cache-write start date"),
        input_factor: price.refine((text) => Number(text) > 0, "The cache-write multiplier must be positive"),
        exclude_batch: z.literal(true),
      }).optional(),
      us_only: price.refine((text) => Number(text) > 0, "the US-only factor is above 0").optional(),
      regional: price.refine((text) => Number(text) > 0, "the regional factor is above 0").optional(),
      web_search_per_1000: price.optional(),
      web_search_page: pageId.optional(),
      /** Both modes have the same read rate. Only explicit requests pay for writes. */
      explicit_cache: z.literal(true).optional(),
      /**
       * How the page prices audio input, and every multiplier holds for it as for text:
       * - `text`: audio input is billed as input tokens at the text input rates of each band (input, cached input,
       *   cache writes);
       * - `short_context`: the page prints an audio input and cached-input rate only, the first band's ("at the
       *   Standard rate for short context"): audio has those two rates, and no cache write and no larger band.
       * It rests on its quote (`audio_input`); the page's audio row, where it has one, is checked against the first band.
       */
      audio_input: z.enum(["text", "short_context"]).optional(),
    })
    .optional(),
  /** Request options are separate from cache lifetimes. A hint promises no duration. */
  retention: z.strictObject({
    page: pageId,
    endpoints: z.array(z.string().startsWith("/")).min(1),
    default: z.string().min(1).nullable(),
    explicit_default: ttlKey.optional(),
    hints: z.strictObject({ short: z.string().min(1), long: z.string().min(1) }).optional(),
  }).optional(),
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

/** The `thinking.type` values a request can send on Anthropic's Messages API. */
export const THINKING_TYPES = ["adaptive", "enabled", "between_tools", "disabled"] as const;
export type ThinkingType = (typeof THINKING_TYPES)[number];

/**
 * What one model accepts on one API, as a page states it: a row of the page's table, read cell by cell. A value the
 * page states only under a condition the fact cannot carry is left out (unknown), never written as true or false.
 */
const RequestRecord = z.strictObject({
  /** The row of the page's table that speaks of the model. */
  row: z.string().min(1),
  /** Per thinking.type value: true accepted, false rejected (a 400 error). */
  thinking_types: z.partialRecord(z.enum(THINKING_TYPES), z.boolean()).optional(),
  /** A non-default temperature is accepted on `api_version`. Rests on the page's `temperature` quotes. */
  temperature: z.boolean().optional(),
});
export type RequestRecord = z.infer<typeof RequestRecord>;

/** What the set's pages state of requests on one API: the page, the API version the facts hold for, and each model. */
const RequestSection = z.strictObject({
  page: pageId,
  api_version: z.string().min(1),
  models: z.record(nonEmptyModelKey, RequestRecord),
});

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
    /** What the pages state a request on an API accepts, per API and model id. Optional. */
    request: z.record(z.string().min(1), RequestSection).optional(),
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
      const modes = record.limits?.modes;
      if (modes) {
        const caps = Object.values(modes);
        const context = record.limits!.context_window;
        const output = record.limits!.max_output;
        if (file.id !== "alibaba-docs" || id !== "qwen4-max" || new Set(caps.map((cap) => cap.max_input)).size < 2 || context === undefined || record.limits!.max_input !== undefined ||
            caps.some((cap) => cap.max_input > context) || (output !== undefined && output !== Math.max(...caps.map((cap) => cap.max_output)))) {
          ctx.addIssue({ code: "custom", path: at("limits", "modes"), message: "Caps by mode sit inside a stated context window, with more than one input cap and none for every request; a maximum output is the largest mode's. Only the Qwen4-Max reader checks them." });
        }
      }
      if (record.limits?.max_output_page) {
        page(record.limits.max_output_page, at("limits", "max_output_page"));
        if (!record.limits.max_output || !["zai-docs", "zhipuai-docs"].includes(file.id)) {
          ctx.addIssue({ code: "custom", path: at("limits", "max_output_page"), message: "Only GLM output limits use a second numeric maximum." });
        }
      }
      if (record.retention) {
        page(record.retention.page, at("retention", "page"));
        needs(true, "cache_control", record.retention.page, at("retention"));
        if (record.retention.hints ? record.cache?.lifetimes || record.cache?.default : !record.cache?.lifetimes) {
          ctx.addIssue({ code: "custom", path: at("retention"), message: "State retention hints or numeric cache lifetimes, never both." });
        }
        const conditional = record.retention.explicit_default;
        if (conditional && (record.retention.default !== null || !record.cache?.lifetimes?.includes(conditional))) {
          ctx.addIssue({ code: "custom", path: at("retention"), message: "The explicit-only default needs a documented TTL and no unconditional default." });
        }
        if (conditional && !file.quotes.some((quote) => quote.page === record.retention?.page && quote.states === "cache_control" && quote.text.includes("The default is `" + conditional + "`."))) {
          ctx.addIssue({ code: "custom", path: at("retention"), message: "Quote the explicit cache's conditional default on its source page." });
        }
      }
      if (record.retain_overrides?.includes("max_output") && record.limits?.max_output !== undefined ||
          record.retain_overrides?.some((field) => field !== "max_output") && record.cache !== undefined) {
        ctx.addIssue({ code: "custom", path: at("retain_overrides"), message: "A retained override must be left out of the documentation record." });
      }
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
        if (file.id === "alibaba-docs" || file.id === "meta-docs") {
          const qwen = id.startsWith("qwen4-");
          const { rows, web_search_per_1000, web_search_page, explicit_cache, page: _page, ...unsupported } = record.price;
          if (Object.keys(unsupported).length || Boolean(explicit_cache) !== qwen ||
              Boolean(web_search_per_1000) !== (qwen || file.id === "meta-docs") ||
              Boolean(web_search_page) !== (id === "qwen4-35b-a3b") ||
              rows.length !== (id === "muse-ember-1.0" ? 2 : 1) ||
              rows.some((row) => row.cache_read === undefined || row.cache_write_5m !== undefined ||
                (qwen ? Object.keys(row.cache_write ?? {}).sort().join(",") !== "1h,5m" : row.cache_write !== undefined))) {
            ctx.addIssue({ code: "custom", path: at("price"), message: "The complete price must match the model's documented bands, cache modes, write lifetimes and search meter." });
          }
        }
        needs(record.price.us_only, "us_only", record.price.page, at("price", "us_only"));
        needs(record.price.regional, "regional", record.price.page, at("price", "regional"));
        const searchPage = record.price.web_search_page;
        if (searchPage) page(searchPage, at("price", "web_search_page"));
        if ((searchPage && !record.price.web_search_per_1000) || ((searchPage || record.price.explicit_cache) && file.id !== "alibaba-docs")) {
          ctx.addIssue({ code: "custom", path: at("price"), message: "Only Alibaba checks explicit cache pricing and a separate search rate page." });
        }
        needs(record.price.web_search_per_1000, "web_search_per_1000", searchPage ?? record.price.page, at("price", "web_search_per_1000"));
        needs(record.price.audio_input, "audio_input", record.price.page, at("price", "audio_input"));
        // OpenAI's page prints two audio rates, the short context's input and cached input; the other pages bill audio
        // at every text rate.
        if (record.price.audio_input !== undefined && (record.price.audio_input === "short_context") !== (file.id === "openai-docs")) {
          ctx.addIssue({ code: "custom", path: at("price", "audio_input"), message: "OpenAI's documentation prices audio input as short_context, every other set as text." });
        }
        needs(record.price.scheduled_cache_write, "tier_schedule", record.price.page, at("price", "scheduled_cache_write"));
        if (record.price.scheduled_cache_write) {
          if (file.id !== "google-docs") ctx.addIssue({ code: "custom", path: at("price", "scheduled_cache_write"), message: "Only the Gemini checker reads scheduled non-batch writes." });
          needs(true, "tier_schedule", "caching", at("price", "scheduled_cache_write", "exclude_batch"));
        }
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
    for (const [api, section] of Object.entries(file.request ?? {})) {
      page(section.page, ["request", api, "page"]);
      for (const [id, record] of Object.entries(section.models)) {
        needs(record.temperature, "temperature", section.page, ["request", api, "models", id, "temperature"]);
        if (record.thinking_types !== undefined && Object.keys(record.thinking_types).length === 0) {
          ctx.addIssue({ code: "custom", path: ["request", api, "models", id, "thinking_types"], message: "Leave thinking_types out where the page states no value; never write it empty." });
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
