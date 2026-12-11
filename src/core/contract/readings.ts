import { z } from "zod";
import { RequestSettingSchema } from "../policy-contract.ts";
import type { Correction, Documentation, Facets } from "../resources.ts";
import type { PricePeriod, PriceRow, ProviderReadings, Reading, ReadingLifetime, ReadingLimit } from "../readings.ts";
import { ProvenanceSchema } from "./common.ts";

export const FacetsSchema = z.strictObject({
  providers: z.array(z.strictObject({ id: z.string(), name: z.string() })).describe("Provider options, ordered by name then id."),
  types: z.array(z.string()).describe("Known entry types, sorted alphabetically."),
  evidence_entries: z.int().min(0),
  subscription_providers: z.int().min(0),
}).describe("Catalog filter options and counts, calculated by the API.") satisfies z.ZodType<Facets>;

// ---- readings (since 1.25.0)
export const ReadingLimitSchema = z
  .strictObject({
    value: z.number().min(0).nullable().describe("Tokens. Null = unknown."),
    from: z.enum(["safe", "listing"]).nullable().describe("safe = the entry's safe value (safe.input_window or safe.max_output). listing = the model's row of the provider's listing, where the entry has no safe value or the model has no entry (max_input, else context_window, for the window; max_output): shown as listed, not as a safe value. Null exactly where value is null."),
    at_least: z.boolean().describe("The value is a measured lower bound: the real limit is this or more. False on a value from the listing."),
    unknown_reason: z.string().nullable().describe("Where the entry has no safe value: why, as safe.<quantity>.unknown_reason.text gives it. Null where providers.dev states nothing, and where the safe value is known."),
  })
  .describe("A limit of a reading: the value to use and where it is from. Since 1.25.0.") satisfies z.ZodType<ReadingLimit>;

export const ReadingLifetimeSchema = z
  .strictObject({
    value: z.string().nullable().describe("The value of the cache.retention control a request carries (5m, 1h, 24h), as options[].value. Null = the item of a request that carries none."),
    retention_s: z.number().nullable().describe("What the provider is asked to keep, in seconds: the option's retention_s; on the item of null, that of the control's default option. Null = not stated, or the request carries none and the control has no default."),
    profile: z.enum(["short", "long"]).nullable().describe("The option's profile; on the item of null, the default option's, else short (no lifetime asked). Null = the option states none, or the default names no option: then no lifetime and no write price."),
    rely_on_s: z.number().min(0).nullable().describe("The seconds to rely on: safe.cache_short.value or safe.cache_long.value by profile; measured, the pooled lifetime. 0 is a value. Null = unknown."),
    through: z.array(z.strictObject({ client: z.string().describe("A client providers.dev measures with, as the measured items of cache_lifetime.lifetimes name it: agent+cliproxyapi is Pi with pi-provimux through Provimux."), rely_on_s: z.number().min(0).describe("That client's own lifetime of the profile.") })).describe("R6: for a reader that is one of these clients, the seconds to rely on in place of rely_on_s. [] = none: the measured lifetime is pooled over every client that counts, and no client's own lifetime is published apart, so every reader relies on rely_on_s."),
    ask: z.array(z.strictObject({
      endpoints: z.array(z.string()).nullable().describe("The request endpoints the option holds for (its when). Null = every endpoint."),
      settings: z.array(RequestSettingSchema).describe("What a request sends to ask for this value: the option's settings, else its value at each of the control's bindings."),
    })).describe("How a request asks for this value, one item per option of the value. [] = a client asks for nothing: the control is not supported, its support is stated in words only (conditions), the option holds under a condition other than the endpoint, or the item is that of null."),
  })
  .describe("One value a request can carry for the cache lifetime, and the item of a request that carries none: what it asks the provider to keep, the lifetime to rely on, and how to ask for it. The write price of each is the item of cache_write of a price row with the same value. Since 1.25.0.") satisfies z.ZodType<ReadingLifetime>;

export const PriceRowSchema = z
  .strictObject({
    service_tier: z.string().nullable().describe("The service tier a request names for this row, as request.service_tier of the rules. Null = a request that names none."),
    input_tokens_up_to: z.number().nullable().describe("The largest request the row prices, in input tokens with cached ones included. Null = any size above the row before it. A request takes the first row of its service tier whose input_tokens_up_to is null or not below its input tokens."),
    input: z.number().min(0).nullable().describe("US dollars per million input tokens. Null = not known."),
    output: z.number().min(0).nullable(),
    cache_read: z.number().min(0).nullable(),
    cache_write: z.array(z.strictObject({ lifetime: z.string().nullable().describe("The value of an item of lifetimes."), price: z.number().min(0).nullable().describe("US dollars per million tokens written to the cache with that lifetime. Null = not known.") })).describe("One item per item of lifetimes, by the same value, in the same order."),
  })
  .describe("One whole price: every part filled as a request of that service tier and size pays it, the dated rules, the tier's rules and the price by size already applied. Since 1.25.0.") satisfies z.ZodType<PriceRow>;

export const PricePeriodSchema = z
  .strictObject({
    from: z.iso.datetime().nullable().describe("The instant in UTC the period begins. Null on the first period: in effect from generated_at. A reading keeps no past periods: an instant before generated_at is in no period, and its price is unknown."),
    until: z.iso.datetime().nullable().describe("The instant it ends, not included: the next dated change of the base price or of any service tier. Null = no later change is known."),
    introductory: z.boolean().describe("An introductory price (pricing.introductory, before its list_from): only the row of no service tier below the first size has a price, its text input and output; every other part and row is null."),
    rows: z.array(PriceRowSchema).describe("The rows of a request that names no service tier, by size, then those of each service tier the rules name, each by size. A request that names a tier with no row has no price."),
  })
  .describe("The price over one span between two dated changes. Since 1.25.0.") satisfies z.ZodType<PricePeriod>;

export const ReadingSchema = z
  .strictObject({
    ref: z.string().describe("provider/model."),
    provider: z.string(),
    model: z.string().describe("The model's id at this provider."),
    entry: z.boolean().describe("true = an entry (/api/v1/entries/{provider}/{model}). false = a model the provider's listing has and providers.dev has no entry for: its limits and what it accepts, from the listing, and nothing else."),
    name: z.string(),
    names: z.array(z.string()).describe("Every id a request may name it by at this provider: the model id, its listing row's id, the row's aliases and variants."),
    pi: z.array(z.strictObject({
      provider: z.string().describe("Pi's provider id, as in /api/v1/pi-providers."),
      sign_in: z.enum(["api_key", "login"]).describe("How Pi signed in: api_key or login, as the ways of /api/v1/pi-providers."),
      model: z.string().describe("The model id Pi sends."),
    })).describe("What Pi calls it (R1): one item per Pi provider, sign-in and model id that reaches this reading. A model Pi names reaches the entry whose pi.ref is Pi's provider/model at a provider of that way, else the entry with Pi's id; a model with no entry at any provider of the way reaches the listed model with that id. Where Pi's name reaches several readings (a sign-in that is one of several providers), a reader takes them all (R8). [] = Pi does not reach it."),
    access: z.enum(["subscription", "api"]).nullable().describe("Null on a listed model, and where the access is unknown."),
    billing: z.enum(["per_use", "reference", "not_applicable", "unknown"]).nullable().describe("pricing.billing of the entry. Null on a listed model."),
    price_from: z.string().nullable().describe("On a subscription entry counted at an API list price, the ref of that API entry. Null = the price is the entry's own."),
    price_conditions: z.array(z.string()).describe("pricing.conditions: what the source says of the price in words. Shown beside a price; changes no rate. [] = none."),
    window: ReadingLimitSchema.describe("Tokens of input a request can carry."),
    max_output: ReadingLimitSchema.describe("The most tokens one response can hold."),
    reasoning_levels: z.array(z.string()).nullable().describe("The reasoning levels of the listing's row; [] = the model does not reason. Null = not stated."),
    input_kinds: z.array(z.string()).nullable().describe("What a request may carry (text, image, pdf and so on), from the listing's row. Null = not stated."),
    service_tiers: z.array(z.string()).nullable().describe("The values of the entry's service_tier control a request may name. [] = the control is not supported. Null = not stated, and on a listed model."),
    effort_updates: z.boolean().nullable().describe("Whether the reasoning effort may change mid-conversation, for a request format with no item in effort_by_api: effort.updates of the entry. Null = not stated, and on a listed model. Since 1.28.0."),
    default_effort: z.string().nullable().describe("The effort a request gets when it names none, for a request format with no item in effort_by_api: effort.default of the entry. Null = nobody states it, and on a listed model. Since 1.28.0."),
    effort_by_api: z.array(z.strictObject({
      api: z.string().describe("The key of the API in the entry's api: the request format (responses, messages, chat-completions)."),
      effort_updates: z.boolean().nullable().describe("For a request sent in that format. Null = not stated."),
      default_effort: z.string().nullable().describe("For a request sent in that format. Null = nobody states it."),
    })).describe("One item per API of the entry that states its own switch or default (effort.apis): a request sent in that format reads its item, any other the two values above. [] = none does, and on a listed model. Since 1.28.0."),
    lifetimes: z.array(ReadingLifetimeSchema).describe("The item of a request that carries no lifetime (value null) first, then one per value of the entry's cache.retention options, in their order. [] on a listed model."),
    prices: z.array(PricePeriodSchema).describe("The price from generated_at on, period by period, every dated change the rules know a period of its own. [] = no per-token price is known (billing not_applicable, a listed model, no rate)."),
  })
  .describe("One model at one provider, as a client reads it: every value chosen when the data is built, by the rules of Reading the data as a client that need nothing of a request. A client picks the period, the row and the lifetime of its request. Every key is always present: null is unknown, [] is none. Since 1.25.0.") satisfies z.ZodType<Reading>;

export const ProviderReadingsSchema = z
  .strictObject({
    provider: z.string().describe("The provider id."),
    readings: z.array(ReadingSchema).describe("One per entry of the provider, in the order of the entries, then one per model of its listing with no entry, in the listing's order. [] = the provider has neither."),
  })
  .describe("The readings of one provider. Since 1.25.0.") satisfies z.ZodType<ProviderReadings>;

export const CorrectionSchema = z.strictObject({
  provider: z.string(),
  change: ProvenanceSchema,
  entry_refs: z.array(z.string()).describe("Entries with this exact correction, original value and evidence."),
}).describe("An identical correction grouped across entries.") satisfies z.ZodType<Correction>;

export const DocumentationSchema = z.strictObject({
  title: z.string(), description: z.string(), lead: z.string(),
  toc: z.array(z.strictObject({ id: z.string(), label: z.string() })),
  body_html: z.string().describe("Authored reference content as an HTML fragment, compiled with the site templates. It contains no dataset values."),
}).describe("The reference text displayed by the website.") satisfies z.ZodType<Documentation>;
