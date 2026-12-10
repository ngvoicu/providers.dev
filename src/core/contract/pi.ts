import { z } from "zod";
import type { PiBlock, PiCost, PiCostTier, PiDifference, PiSummary, PiValue } from "../pi.ts";
import type { PiProvider, PiProviderAccess } from "../pi-providers.ts";
import { json, EvidenceSchema } from "./common.ts";

// ---- pi's model catalog, the second imported source (design/pi-source.md, section d). Since 1.2.0.
export const PiCostTierSchema = z
  .strictObject({
    input_tokens_above: z.int().min(0).describe("The tier prices the whole request once its input tokens (input, cache reads and cache writes together) are above this number."),
    input: z.number().min(0).nullable().describe("US dollars per million input tokens. Null only on a tier read from the entry's own cost, where the entry states none."),
    output: z.number().min(0).nullable(),
    cache_read: z.number().min(0).nullable(),
    cache_write: z.number().min(0).nullable(),
  })
  .describe("One price tier by size of request.") satisfies z.ZodType<PiCostTier>;

export const PiCostSchema = z
  .strictObject({
    input: z.number().min(0).describe("US dollars per million input tokens, as Pi's catalog states it."),
    output: z.number().min(0),
    cache_read: z.number().min(0),
    cache_write: z.number().min(0).describe("The price of a cache write of the short lifetime."),
    tiers: z.array(PiCostTierSchema).describe("Tiers by size of request, ascending. Empty = Pi states none."),
  })
  .describe("Pi's prices. In Pi's catalog a price is always a number: 0 stands for no charge and for no price recorded alike, so a 0 here is not a statement that the provider charges nothing.") satisfies z.ZodType<PiCost>;

export const PiDifferenceSchema = z
  .strictObject({
    field: z.enum(["context_window", "max_tokens", "cost.input", "cost.output", "cost.cache_read", "cost.cache_write", "cost.tiers"]).describe("The field of the Pi block that differs."),
    entry_field: z.string().describe("The field of the entry it was compared with: limit.context, limit.output, cost.text.input.price, cost.text.output.price, cost.text.input.cache.read, cost.text.input.cache.write, or cost.text for the tiers."),
    unit: z.enum(["tokens", "usd_per_million_tokens"]),
    pi: z.number().nullable().describe("Pi's value. Null for cost.tiers."),
    published: z.number().nullable().describe("The entry's value, as published. Null for cost.tiers."),
    pi_tiers: z.array(PiCostTierSchema).nullable().describe("For cost.tiers: Pi's tiers. Null otherwise."),
    published_tiers: z.array(PiCostTierSchema).nullable().describe("For cost.tiers: the entry's tiers by size of request, read from its cost. Null otherwise."),
  })
  .describe("One value that Pi's catalog states otherwise than the entry publishes it. No price and no tiers are listed on a subscription entry.") satisfies z.ZodType<PiDifference>;

export const PiValueSchema = z
  .strictObject({
    // The list of PI_VALUE_FIELDS in src/core/pi.ts, spelled out: the contract imports only types from pi's modules.
    field: z.enum(["context_window", "max_tokens", "cost.input", "cost.output", "cost.cache_read", "cost.cache_write", "cost.tiers", "prompt_cache.short", "prompt_cache.long"]).describe("The value of Pi's catalog the item speaks of."),
    entry_field: z.string().describe("The field of the entry it stands beside: limit.context, limit.output, cost.text.input.price, cost.text.output.price, cost.text.input.cache.read, cost.text.input.cache.write, cost.text for the tiers, providers_dev.cache.lifetime.short.documented_s, providers_dev.cache.lifetime.long.documented_s."),
    unit: z.enum(["tokens", "usd_per_million_tokens", "seconds"]),
    standing: z.enum(["agrees", "differs", "only", "not_compared", "silent"]).describe("agrees = Pi and the entry state the same value. differs = they state different values: the entry's is published in its own field, Pi's is here. only = Pi states a value and the entry states none: Pi's value is here and in no field of the entry. not_compared = Pi states a value that is not compared with the entry's: a price on a subscription entry, a price in another unit, a cache-write price the entry keys by lifetime, tiers that cannot be read as tiers, or a field providers.dev publishes as unknown. silent = Pi states no value: a limit or a price of 0 in Pi's catalog is no statement."),
    pi: z.number().min(0).nullable().describe("Pi's value, where Pi states one. Null with silent, and for cost.tiers."),
    pi_tiers: z.array(PiCostTierSchema).nullable().describe("For cost.tiers, where the standing is not silent: Pi's tiers, ascending; an empty list = Pi states none. Null otherwise."),
  })
  .describe("Where Pi's catalog stands beside one value of the entry. providers.dev's own value comes first, then models.dev's, then Pi's: Pi's value never replaces the entry's.") satisfies z.ZodType<PiValue>;

export const PiBlockSchema = z
  .strictObject({
    ref: z.string().describe("provider/model in Pi's catalog: Pi's provider id, then Pi's model id. They can be spelled otherwise than the entry's."),
    provider: z.string().describe("Pi's provider id."),
    model: z.string().describe("Pi's model id."),
    match: z.enum(["id", "alias"]).describe("How the entry and Pi's model belong together. id = Pi's provider id and model id are the entry's. alias = providers.dev paired the provider id, the model id or both by hand, because Pi spells them otherwise."),
    name: z.string(),
    type: z.string().describe("As Pi states it, for example chat."),
    api: z.string().describe("The request format Pi uses for the model, in Pi's words: openai-completions, openai-responses, azure-openai-responses, openai-codex-responses, anthropic-messages, bedrock-converse-stream, google-generative-ai, google-vertex, mistral-conversations, pi-messages. Other values may be added."),
    base_url: z.string().nullable().describe("The address Pi sends requests to, as stated, placeholders such as {CLOUDFLARE_ACCOUNT_ID} included. Null = Pi states none."),
    reasoning: z.boolean().describe("Whether Pi treats the model as one that reasons."),
    input: z.array(z.string()).describe("The kinds of input Pi sends: text, image."),
    context_window: z.int().min(0).describe("Tokens."),
    max_tokens: z.int().min(0).describe("Tokens: the most Pi asks for in one response."),
    cost: PiCostSchema,
    thinking_level_map: z.record(z.string(), z.string().nullable()).nullable().describe("Pi's thinking levels (off, minimal, low, medium, high, xhigh, max) and the value Pi sends for each. A level whose value is null is one Pi marks as not supported. A level that is not named follows Pi's own default for the request format, which is not published here. Null = Pi states no map."),
    compat: z.record(z.string(), json).nullable().describe("Pi's compatibility flags for the model, names and values exactly as Pi's catalog states them (supportsLongCacheRetention, cacheControlFormat, forceAdaptiveThinking, thinkingFormat, supportsStrictTools and others; the set grows with Pi). Only what the catalog states: a flag that is not here follows Pi's own default for the request format, which lives in Pi's code and is not published. Null = Pi states none."),
    prompt_cache: z.strictObject({ short_s: z.int().min(0).nullable(), long_s: z.int().min(0).nullable() }).nullable().describe("The cache lifetimes Pi reckons with, in seconds, for its short and its long retention. Null = Pi states none, which Pi reads as: the provider's cache behaviour is not known. Not part of providers_dev.cache."),
    input_limits: z
      .strictObject({
        max_request_bytes: z.int().min(0).nullable(),
        max_images_per_request: z.int().min(0).nullable(),
        max_images_per_message: z.int().min(0).nullable(),
      })
      .describe("The provider's limits on a request as Pi states them. Each is null where Pi states none."),
    differences: z.array(PiDifferenceSchema).describe("Where Pi's price, context window or output limit is not the entry's published value, in a fixed order: context_window, max_tokens, cost.input, cost.output, cost.cache_read, cost.cache_write, cost.tiers. Empty = they agree wherever both state a value."),
    values: z.array(PiValueSchema).length(9).describe("One item for each value Pi's catalog can state of an entry, in a fixed order: context_window, max_tokens, cost.input, cost.output, cost.cache_read, cost.cache_write, cost.tiers, prompt_cache.short, prompt_cache.long. Since 1.3.0."),
  })
  .describe("What Pi's model catalog (https://pi.dev/api/models) states for this entry. Imported, not checked by providers.dev, and never merged into the entry's own fields: models.dev stays the reference.") satisfies z.ZodType<PiBlock>;

export const PiSummarySchema = z
  .strictObject({
    ref: z.string().describe("providers_dev.pi.ref of the full entry."),
    api: z.string().describe("providers_dev.pi.api of the full entry."),
    match: z.enum(["id", "alias"]).describe("providers_dev.pi.match of the full entry."),
    difference_count: z.int().min(0).describe("How many items providers_dev.pi.differences of the full entry has."),
  })
  .describe("The Pi block of an entry in short.") satisfies z.ZodType<PiSummary>;

export const PiProviderAccessSchema = z
  .strictObject({
    providers: z.array(z.string()).describe("The providers.dev providers this way in is, by id, as in /api/v1/providers/{provider}. One: it is that provider. Several: it is one of them, and which one is not known from Pi's side (the same key or sign-in reaches either): a reader chooses among their readings by step 5 (R8) of the API guide's Reading the data as a client. Empty: it is not on providers.dev, and reason says why."),
    match: z.enum(["same_id", "alias", "authored", "none"]).describe("How it is known. same_id: providers.dev has a provider with Pi's id, and the Pi import pairs them. alias: the Pi import pairs the two by hand, on an address both catalogs or the provider state (data/authored/pi-aliases.yaml). authored: providers.dev states it, with a reason and evidence, where the import has no pair, a wrong one, or none for a login. none: nothing pairs it, and providers is empty. Other values may be added."),
    reason: z.string().nullable().describe("Why, in words. Null where nothing is said."),
    evidence: z.array(EvidenceSchema).describe("The sources: Pi's catalog (listed), Pi's code or the provider's documentation (documented). Empty for same_id, and where nothing pairs it."),
  })
  .describe("One way into a provider of Pi's catalog, and the providers.dev providers it is. Since 1.11.0.") satisfies z.ZodType<PiProviderAccess>;

export const PiProviderSchema = z
  .strictObject({
    pi_provider: z.string().describe("Pi's provider id, as in Pi's catalog and Pi's --provider option."),
    base_urls: z.array(z.string()).describe("The base URLs Pi's catalog gives the provider's models, each once. Empty where Pi's catalog was not imported into this dataset, or states none."),
    models: z.int().min(0).nullable().describe("How many models Pi's catalog lists for the provider. Null where Pi's catalog was not imported into this dataset."),
    reviewed: z.boolean().describe("True where providers.dev has checked the match (data/authored/pi-providers.yaml has a line for the provider). False for a provider new to Pi's catalog: its api_key is then the Pi import's match, unchecked, and login is null."),
    api_key: PiProviderAccessSchema.nullable().describe("Pi with an API key, or with a sign-in Pi does not mark as a subscription (one that gives a key or a gateway token). Null: Pi offers no API key for the provider."),
    login: PiProviderAccessSchema.nullable().describe("Pi with a sign-in Pi marks as a subscription (an OAuth login to a plan). Null: Pi has no such sign-in for the provider."),
  })
  .describe("A provider of Pi's catalog, and which providers.dev provider it is with each way Pi signs in. Since 1.11.0.") satisfies z.ZodType<PiProvider>;
