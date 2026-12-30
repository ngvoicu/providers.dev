import { z } from "zod";
import { HttpUrl } from "../http-url.ts";
import { CacheRetentionSchema, SupportSchema } from "../cache-contract.ts";
import { ModelMetadataShape } from "../metadata-contract.ts";
import { BillingUnitSchema, PricingSchema, RequestControlsSchema } from "../policy-contract.ts";
import type { ProviderSummary, Summary } from "../entries.ts";
import type { NextPriceChange, PriceAtPublication, RateInEffect, ServiceTierPrice } from "../price-at.ts";
import type { CanonicalModel, CanonicalModelDetail, ModelInputWindowEnd } from "../resources.ts";
import { EFFORT_SOURCES, type Effort, type EffortFrom, type EffortOfApi } from "../effort.ts";
import { Access, type ApiTwin, type ApiTwinUnknown, type ModelExtension, type ProviderExtension } from "../schema.ts";
import { date, SourceDatesSchema, EvidenceSchema, ProvenanceSchema } from "./common.ts";
import { CacheEvaluationSchema, CacheLifetimeRecordSchema, EntryCacheSchema } from "./cache.ts";
import { MeasuredLimitSchema, windowBound, tokens, InputWindowSchema, PriceTierSchema, SafePriceSchema, SafeValuesSchema } from "./values.ts";
import { PiBlockSchema, PiSummarySchema } from "./pi.ts";
import { CacheManagement } from "../v3/contract.ts";

// ---- deprecated mirrors of a subscription entry's reference price (added in 1.18.0, deprecated in the same release)
const DEPRECATED = "Deprecated: the same as the entry's reference price (billing reference, price_from); clients read those; removed in v2.";

export const ApiTwinSchema = z
  .strictObject({
    id: z.string().describe("pricing.reference_ref of the entry: the API entry of the same model whose price the entry carries."),
    basis: z.enum(["canonical_id", "authored"]).describe("canonical_id = the entry's canonical model names that entry. authored = the entry providers.dev added inherits from it."),
    source: HttpUrl.nullable().describe("The evidence of the entry's canonical model where providers.dev set it. Null on a canonical model as models.dev imports it."),
    date: date.nullable().describe("The day of that evidence; for a canonical model imported from models.dev, that source record's last-changed date."),
  })
  .meta({ deprecated: true })
  .describe(`${DEPRECATED} The entry pricing.reference_ref names, named again. Since 1.18.0.`) satisfies z.ZodType<ApiTwin>;

export const ApiTwinUnknownSchema = z
  .strictObject({
    kind: z.enum(["no_api_model", "not_established", "not_listed"]).describe("no_api_model = the maker offers the model only in its own products. not_established = which model the entry is is not established (an Auto model that picks one per request). not_listed = the API entry of the entry's model is not in the catalog, or lists no price. Other values may be added."),
    text: z.string().min(1).describe("Why, in one or two short sentences, as the entry's page prints it."),
    date: date.nullable().describe("The day of the evidence the statement rests on. Null where it rests on the catalog itself."),
    evidence_url: HttpUrl.nullable().describe("That evidence."),
  })
  .meta({ deprecated: true })
  .describe(`${DEPRECATED} Why a subscription entry has no price: billing not_applicable, with no reference_ref and no price of its own. Since 1.18.0.`) satisfies z.ZodType<ApiTwinUnknown>;

const apiTwin = ApiTwinSchema.nullable().meta({ deprecated: true }).describe(`${DEPRECATED} On a subscription entry with billing reference: pricing.reference_ref, named again. Null on every other entry. Since 1.18.0.`);

const apiTwinUnknown = ApiTwinUnknownSchema.nullable().meta({ deprecated: true }).describe(`${DEPRECATED} On a subscription entry with billing not_applicable: why it has no price. Null on every other entry. Since 1.18.0.`);

const countedPrice = SafePriceSchema.nullable().meta({ deprecated: true }).describe(`${DEPRECATED} safe.price of the entry pricing.reference_ref names, copied when the data is built. Null where reference_ref is null. Since 1.18.0.`);

// ---- the effort of an entry (since 1.28.0, src/core/effort.ts)
export const EffortFromSchema = z
  .strictObject({
    source: z.enum(EFFORT_SOURCES).describe("providers.dev = a hand correction set it, or an override states it (a plan's page), with its evidence: the item whose address names the model, else the first of the newest. provider-docs = the entry's own provider's documentation states it, read by a person into a dated file. models.dev = the imported capabilities.reasoning.default. The first of these that states a default gives it."),
    date: date.nullable().describe("The day of the evidence: the correction's newest evidence, the day the page was read, or the models.dev record's last-changed date. Null = none recorded."),
    evidence_url: HttpUrl.nullable().describe("The page that states it; https://models.dev for models.dev. Null = none recorded."),
  })
  .describe("Where a default effort is from, with the page and the day. Since 1.28.0.") satisfies z.ZodType<EffortFrom>;

export const EffortOfApiSchema = z
  .strictObject({
    api: z.string().describe("The key of the API in the entry's api: responses, messages, chat-completions and so on, the request format a request is sent in."),
    updates: z.boolean().nullable().describe("The API's own capabilities.effort_updates, else the entry's. Null = not stated."),
    default: z.string().nullable().describe("The API's own default effort, else the entry's. Null = not stated."),
    default_from: EffortFromSchema.nullable().describe("Where default is from. Null where default is null."),
  })
  .describe("The effort of one API of the entry that states its own switch or default. Since 1.28.0.") satisfies z.ZodType<EffortOfApi>;

export const EffortSchema = z
  .strictObject({
    updates: z.boolean().nullable().describe("Whether the reasoning effort may change mid-conversation (a configuration_update between responses, a per-message output_config) and keep the cached prefix: capabilities.effort_updates of the entry, for a request format with no item in apis. Null = not stated; providers.dev never fills it."),
    default: z.string().nullable().describe("The effort a request gets when it names none (low, medium, high and so on), for a request format with no item in apis: by the order providers.dev (a hand correction), provider-docs, models.dev, the first that states it. models.dev's only on a lab's own API (anthropic, openai, google, xai, meta, moonshotai, moonshotai-cn, deepseek, mistral, alibaba, alibaba-cn, zai, zhipuai, minimax, minimax-cn, cohere, inception); on any other provider (a reseller, a gateway, a cloud, a subscription, a plan) only what a hand correction or that plan's or client's own page states. A reasoning default that is no effort (a toggle, a budget of tokens) states none. Null = nobody states it."),
    default_from: EffortFromSchema.nullable().describe("Where default is from. Null where default is null."),
    apis: z.array(EffortOfApiSchema).describe("One item per API of the entry that states its own switch or default, in the entry's order: a request sent in that format reads its item, any other format updates and default. [] = none does."),
  })
  .describe("Whether the effort may change mid-conversation, and the effort of a request that names none, for the entry and for each API that states its own. Worked out once when the data is built. Since 1.28.0.") satisfies z.ZodType<Effort>;

// ---- the providers_dev record of an entry and of a provider
export const EntryExtensionSchema = z
  .strictObject({
    origin: z.enum(["upstream", "added"]).describe("upstream = the entry is imported from models.dev. added = models.dev has no entry for this access method."),
    access: Access,
    provenance: z.array(ProvenanceSchema).describe("Corrections to imported fields. Empty = none."),
    inherited: z
      .strictObject({ from: z.string(), fields: z.array(z.string()) })
      .nullable()
      .describe("Fields an added entry takes from another entry: identity, and cost where a subscription entry carries the API list price. Null = nothing is inherited."),
    cache: EntryCacheSchema,
    pricing: PricingSchema,
    api_twin: apiTwin,
    api_twin_unknown_reason: apiTwinUnknown,
    counted_price: countedPrice,
    request_controls: RequestControlsSchema,
    limits: z.strictObject({
      measured: z.array(MeasuredLimitSchema).describe("Limit evaluations on this entry. Empty = none."),
      from_measurement: z.array(z.enum(["context", "output"])).describe("On an added entry: which of limit.context and limit.output are measured values. Empty = none."),
      input_window: InputWindowSchema,
    }),
    safe: SafeValuesSchema,
    effort: EffortSchema.describe("Whether the effort may change mid-conversation, and the effort of a request that names none. Since 1.28.0."),
    evidence: z.array(EvidenceSchema).describe("Sources for an added entry and for authored declarations. Empty = none."),
    verified: date.nullable().describe("The newest date of providers.dev evidence or evaluations for this entry. Null = it has none."),
    changed: SourceDatesSchema,
    pi: PiBlockSchema.nullable().describe("What Pi's catalog states for this entry. Null = Pi does not list it."),
  })
  .describe("Everything providers.dev adds to an entry. The same keys on every entry.") satisfies z.ZodType<ModelExtension>;

export const ProviderExtensionSchema = z
  .strictObject({
    origin: z.enum(["upstream", "added"]),
    access: Access,
    access_basis: z.string().describe("Why the provider is classified this way."),
    access_reviewed: z.boolean().describe("False = classified by a general rule, not looked at one by one."),
    access_source: HttpUrl.nullable().describe("The source of the classification. Null = none recorded."),
    note: z.string().nullable(),
    evidence: z.array(EvidenceSchema).describe("Sources for a provider that providers.dev added. Empty = none."),
    provenance: z.array(ProvenanceSchema).describe("Corrections to the provider's imported fields. Empty = none."),
  })
  .describe("Everything providers.dev adds to a provider. The same keys on every provider.") satisfies z.ZodType<ProviderExtension>;

// ---- the price at the publication time (since 1.12.0)
export const RateInEffectSchema = z
  .strictObject({
    meter: z.string().min(1).describe("The charge, as in a pricing rule: text.input, text.output, text.reasoning_output, text.cache_read, text.cache_write, audio.input, web_search and so on."),
    lifetime_s: z.number().nullable().describe("Where the rate is a cache-write price keyed by the cache lifetime a request asks for (a rule whose one condition is cache.retention_s equal to a value): that lifetime in seconds. Null = not keyed by a lifetime in seconds."),
    lifetime_value: z.string().nullable().describe("The same where the source keys the price by its own word for the lifetime (cache.retention_value). Null = not keyed so. Both null = the charge's own rate."),
    amount: z.number().nonnegative().describe("The price in effect, in currency per unit. Zero is a known zero."),
    currency: z.string().nullable(),
    unit: BillingUnitSchema.nullable(),
  })
  .describe("The rate of one charge in effect at an instant: the base rate (for a lifetime, the rate keyed by it), with every rule whose condition is the date of the request alone (request.date) and holds then applied in listed order (a set in the same currency and unit replaces it, a multiply scales it). Rules that read anything else (service tier, context size, region, the hour) are conditional rates and stay out, as in price_in.") satisfies z.ZodType<RateInEffect>;

export const PriceChangeSchema = z
  .strictObject({
    at: z.iso.datetime().describe("The instant in UTC from which the rates in effect change."),
    rates: z.array(RateInEffectSchema).describe("The rate of every charge in effect from that instant, as rates of price_at_publication."),
    begins: z.array(z.string()).describe("The ids of the rules on the date alone that begin to hold at that instant."),
    ends: z.array(z.string()).describe("The ids of the rules on the date alone that stop holding at that instant. In an item of service_tiers, the ids of every rule that reads the date and stops holding then for a request that names its tier."),
    tiers: z.array(PriceTierSchema).describe("The price by size of request from that instant, as tiers of price_at_publication: every part filled. Empty = the rules state no tier. Since 1.20.0."),
  })
  .describe("The next dated change of an entry's price after generated_at: of its rates, or since 1.20.0 of its price by size.") satisfies z.ZodType<NextPriceChange>;

export const ServiceTierPriceSchema = z
  .strictObject({
    value: z.string().min(1).describe("The service tier as a request names it (request.service_tier of a rule): priority, ultrafast, flex, fast and so on."),
    rates: z.array(RateInEffectSchema).describe("The rate of every charge in effect at generated_at for a request that names this tier, as rates of price_at_publication, with the rules that read the tier applied in listed order with the others: a multiplier of the tier scales the rates it covers (Ultra Fast 6 times), a set of the tier replaces one. A charge the tier's rules do not touch keeps its rate (a web search)."),
    tiers: z.array(PriceTierSchema).describe("The same by size of request, every part filled, as tiers of price_at_publication. Empty = the rules state no tier."),
    next_change: PriceChangeSchema.nullable().describe("The next dated change of this tier's price after generated_at, with its rates and tiers from then; begins and ends name every rule that reads the date and begins or stops holding then for a request that names this tier (Ultra Fast 3 times the price before a date, 6 times from it). Null = none. It does not move next_change of price_at_publication."),
  })
  .describe("The price of a request that names one service tier, worked out from pricing.rules when the data is built: what a client reads for a Fast or Ultra Fast request, with no multiplier to apply. Since 1.20.0.") satisfies z.ZodType<ServiceTierPrice>;

export const PriceAtPublicationSchema = z
  .strictObject({
    rates: z.array(RateInEffectSchema).describe("The rate of every charge in effect at generated_at, in the order of the rules: input, output, reasoning output, cache read, cache write and the cache-write prices keyed by lifetime, and every other charge, each in its own unit. text.input and text.output per million tokens in US dollars are price_in and price_out. Where rule_order is null, the base rates alone. Empty = no rate is known."),
    date_rules: z.array(z.strictObject({
      id: z.string().describe("The id of the rule in pricing.rules."),
      holds: z.boolean().describe("Whether the rule holds at generated_at."),
      sets_rate: z.boolean().describe("Whether the rule sets a rate in effect at generated_at: it holds, and for at least one charge no rule listed after it has replaced the rate it set (a multiply that holds sets the rate it scales, unless a later set replaced that rate). False on a rule that holds = a later rule has replaced every rate it set, for example a price from one date after the price from a later date began: it is no longer what a request pays. False on every rule where rule_order is null. Since 1.13.0."),
    })).describe("Every rule of pricing whose condition is the date of the request alone (request.date), in the order of the rules, whether it holds at generated_at, and whether it sets a rate in effect then. Empty = the entry has none."),
    next_change: PriceChangeSchema.nullable().describe("The first instant after generated_at at which the rates in effect change (since 1.20.0, or the price by size), and the rates and tiers from then. Null = no dated rule changes them after generated_at, or rule_order is null. A service tier's own change does not move it: that is next_change of its item of service_tiers."),
    tiers: z.array(PriceTierSchema).describe("The price by size of request in effect at generated_at: one tier per size at which the price changes, ascending, each the price of a request just above input_tokens_above, with every rule on the date alone that holds then applied, as in rates. Every part is filled: a part the rules do not set at a size keeps the rate in effect below it. cache_write_lifetimes as in safe.price (1.17.0); cache_write is the plain write price, else that of the shortest lifetime. Empty = the rules state no tier, or rule_order is null. Since 1.20.0."),
    service_tiers: z.array(ServiceTierPriceSchema).describe("One item per value of request.service_tier the entry's rules name, in the order of the rules: the price of a request that names that tier. Empty = the rules name none, or rule_order is null. A request that names a tier with no item has no published price. Since 1.20.0."),
  })
  .describe("The price of an entry at the publication time, generated_at, worked out once when the data is built, as price_in and price_out are: what a page prints as the rates in effect, so that it compares no date. Two publications between the same two dated changes give the same object. One exception: where pricing.introductory is set (since 1.21.0), the rates are the list price from introductory.list_from, which can be after generated_at; before that day the introductory price applies. Since 1.12.0.") satisfies z.ZodType<PriceAtPublication>;

// ---- summaries
export const EntrySummarySchema = z
  .strictObject({
    ref: z.string().describe("provider/model. Provider ids never contain a slash, so the first slash ends the provider."),
    provider: z.string(),
    model: z.string().describe("The model's id at this provider."),
    name: z.string(),
    type: z.string().nullable().describe("chat, embedding, image and so on, as models.dev records it. Null = unknown."),
    family: z.string().nullable(),
    canonical_id: z.string().nullable().describe("The canonical model this entry serves, as in /api/v1/models. Null = none is recorded."),
    status: z.string().nullable().describe("alpha, beta or deprecated. Null = none of these."),
    release_date: z.string().nullable().describe("When the model was released, as models.dev records it. Null = unknown."),
    access: Access,
    origin: z.enum(["upstream", "modified", "added"]).describe("upstream = as imported. modified = imported, with providers.dev corrections or evaluations. added = an entry models.dev does not have."),
    context: z.number().nullable().describe("limit.context in tokens: the window this provider exposes for the model. Null = unknown."),
    input: z.number().nullable().describe("limit.input in tokens, stated where the input limit is lower than the window. Null = not stated."),
    max_output: z.number().nullable().describe("The most tokens one response can hold: the safe value, safe.max_output.value. A maximum, not a default. Null = unknown; a limit of 0 states nothing. Since 1.4.0; before, limit.output as published."),
    input_window: InputWindowSchema.describe("How much input a request can carry on this entry, and what that rests on: the same object as providers_dev.limits.input_window of the full entry. context and input beside it are limit as published, unchanged."),
    safe: SafeValuesSchema.describe("The safe values of the entry: the same object as providers_dev.safe of the full entry. Since 1.4.0."),
    cache: z.enum(["yes", "no", "unknown"]).describe("Prompt caching as documented. unknown = the source says nothing, which is not the same as no."),
    cache_modes: z.array(z.enum(["implicit", "explicit"])).describe("implicit = the provider caches on its own. explicit = the request marks what to cache."),
    cache_mode_support: z.strictObject({ implicit: SupportSchema, explicit: SupportSchema }).describe("Support for each mode, from providers_dev.cache.documented.modes. An omitted mode stays unknown."),
    cache_retention: CacheRetentionSchema.shape.support.describe("Whether a request can ask for a cache lifetime: providers_dev.cache.retention.support of the full entry."),
    cache_lifetime: CacheLifetimeRecordSchema.describe("Every cache lifetime of the entry, documented and measured, and the safe value of each retention profile: the same object as providers_dev.cache.lifetime of the full entry."),
    evaluation_count: z.int().min(0).describe("How many cache evaluations this entry has."),
    price_in: z.number().nullable().describe("The price of text input in US dollars per million tokens in effect at generated_at: the base rate, with every rule whose condition is the date of the request alone (request.date) and holds at generated_at applied (a set replaces it, a multiply scales it), and no other conditional rate. It moves when a dated change is passed, at the next publication. On a subscription entry it is the API reference price named by price_from, or, where price_from is null and pricing.billing is per_use, the price the provider documents for the entry itself. Where pricing.introductory is set (since 1.21.0), the list price from its list_from, which can be after generated_at; the introductory price until then is pricing.introductory.price_in. Null = unknown, or priced in another unit."),
    price_out: z.number().nullable().describe("The same for output."),
    price_from: z.string().nullable().describe("On a subscription entry: the ref of the API entry whose list price this is. The entry itself is not paid per token. Null = the price is the entry's own."),
    price_at_publication: PriceAtPublicationSchema.describe("The price at generated_at of every charge, which rule on the date alone holds then, and the next dated change. Since 1.12.0; since 1.20.0 also the price by size of request (tiers) and by service tier (service_tiers)."),
    api_twin: apiTwin.describe(`${DEPRECATED} providers_dev.api_twin of the full entry. Since 1.18.0.`),
    api_twin_unknown_reason: apiTwinUnknown.describe(`${DEPRECATED} providers_dev.api_twin_unknown_reason of the full entry. Since 1.18.0.`),
    counted_price: countedPrice.describe(`${DEPRECATED} providers_dev.counted_price of the full entry. Since 1.18.0.`),
    pricing: PricingSchema.describe("The same normalized pricing record as providers_dev.pricing on the full entry, including all conditions and unparsed source fields."),
    request_controls: RequestControlsSchema.describe("The same controls as providers_dev.request_controls on the full entry. Unknown and unsupported are distinct."),
    effort: EffortSchema.describe("Whether the effort may change mid-conversation, and the effort of a request that names none: the same object as providers_dev.effort of the full entry. Since 1.28.0."),
    measured_input_accepted: z.number().nullable().describe("Tokens: the largest input a limit evaluation saw accepted. The real limit is at least this. Null = not measured."),
    measured_input_refused: z.number().nullable().describe("Tokens: the smallest input a limit evaluation saw refused. The real limit is below this. Null = not measured."),
    measured_limit_count: z.int().min(0).describe("How many limit evaluations this entry has."),
    overridden_fields: z.array(z.string()).describe("The imported fields providers.dev corrected."),
    verified: date.nullable().describe("The newest date of providers.dev evidence. Null = the entry has none."),
    changed: SourceDatesSchema,
    shard: z.int().min(0).describe("The entry's shard among its provider's entries. Part of what dataset_version hashes; no file is named by it."),
    pi: PiSummarySchema.nullable().describe("The Pi block of the entry in short: providers_dev.pi of the full entry. Null = Pi's catalog does not list the entry. Since 1.2.0."),
    cache_management: CacheManagement,
  })
  .describe("One provider-model entry in short: what the lists return and what the tables of the website show. Every summary has every field; a value no source gives is null.") satisfies z.ZodType<Summary>;

export const ProviderSummarySchema = z
  .strictObject({
    id: z.string(),
    name: z.string(),
    doc: z.string().nullable().describe("The provider's documentation. Null = none recorded."),
    env: z.array(z.string()).describe("The environment variables a client reads the key from."),
    access: Access,
    access_reviewed: z.boolean(),
    origin: z.enum(["upstream", "added"]),
    entry_count: z.int().min(0),
    evidence_entry_count: z.int().min(0).describe("Entries with providers.dev corrections or evaluations."),
    providers_dev: ProviderExtensionSchema,
  })
  .describe("One provider.") satisfies z.ZodType<ProviderSummary>;

export const ModelInputWindowEndSchema = z
  .strictObject({
    entry_ref: z.string().describe("The entry this input window is on, provider/model: its page is /entries/{entry_ref}."),
    tokens: tokens.describe("input_window.tokens of that entry."),
    bound: windowBound.describe("input_window.bound of that entry: limit, or at_least where the value is the largest input seen accepted and the real limit is this or more."),
    basis: z.enum(["documented", "measured"]).describe("input_window.basis of that entry."),
    scope: z.enum(["input", "window"]).describe("input_window.scope of that entry: input alone, or a window that input and output share."),
  })
  .describe("One end of the input windows of a model's entries: an entry and its input_window, as its summary has it.") satisfies z.ZodType<ModelInputWindowEnd>;

const canonicalModel = {
  id: z.string().describe("lab/model: the canonical_id of its entries."),
  name: z.string(),
  lab: z.string(),
  reference_ref: z.string().nullable().describe("The entry at the lab's own provider, where the catalog has one."),
  entry_count: z.int().min(1),
  subscription_entry_count: z.int().min(0),
  evidence_entry_count: z.int().min(0),
  context_min: z.number().nullable().describe("The smallest context window among its entries, in tokens. Null = no entry states one."),
  context_max: z.number().nullable(),
  max_output_min: z.number().nullable().describe("The smallest max_output among its entries: the safe maximum output of each summary since 1.4.0 (null and so left out where unknown, possibly pi.dev's figure), before that limit.output as published. Null = no entry has one."),
  max_output_max: z.number().nullable().describe("The largest max_output among its entries, read the same way. Null = no entry has one."),
  input_window_min: ModelInputWindowEndSchema.nullable().describe("The smallest input window among its entries (input_window of each), with the entry it is on. At an equal number of tokens a value that is not a lower bound counts as the smaller. Null = no entry has one. Since 1.1.0."),
  input_window_max: ModelInputWindowEndSchema.nullable().describe("The largest input window among its entries, with the entry it is on. At an equal number of tokens a lower bound (bound at_least) counts as the larger: the real limit there can be more. Null = no entry has one. Since 1.1.0."),
  input_window_unknown_count: z.int().min(0).describe("Entries with no input window (input_window.tokens null). Since 1.1.0."),
  input_window_reference: ModelInputWindowEndSchema.nullable().describe("The input window of the reference entry (reference_ref, the lab's own), with its scope: what the lab itself gives. Null where there is no reference entry, or where its input window is not known. Since 1.1.0."),
};

export const CanonicalModelSchema = z.strictObject(canonicalModel).describe("A model as its lab names it, and how its entries compare.") satisfies z.ZodType<CanonicalModel>;

export const CanonicalModelDetailSchema = z
  .strictObject({ ...canonicalModel, entries: z.array(EntrySummarySchema).describe("Every entry for the model: the lab's own API first, then subscriptions, then the rest by provider.") })
  .describe("A canonical model with every entry that serves it.") satisfies z.ZodType<CanonicalModelDetail>;

// ---- full objects. The part that comes from models.dev is theirs and grows with it, so unknown fields are allowed there.
export const EntrySchema = z
  .looseObject({
    ...ModelMetadataShape,
    providers_dev: EntryExtensionSchema,
  })
  .describe("One entry in full: the models.dev record of the model at this provider, with providers_dev added. Fields not listed here are passed on from models.dev unchanged.");

export const ProviderSchema = z
  .looseObject({
    id: z.string(),
    name: z.string(),
    doc: z.string().optional(),
    env: z.array(z.string()).optional(),
    models: z.record(z.string(), EntrySchema).describe("The provider's entries in full, by model id."),
    providers_dev: ProviderExtensionSchema,
  })
  .describe("One provider in full, in the models.dev structure.");

// ---- evaluations as a list
const ofEntry = { entry_ref: z.string().describe("The entry the evaluation was made on."), entry_name: z.string(), access: Access };

export const CacheEvaluationRecordSchema = z
  .strictObject({ kind: z.literal("cache"), ...ofEntry, ...CacheEvaluationSchema.omit({ proof: true }).shape })
  .describe("One cache evaluation with the entry it was made on.");

export const LimitEvaluationRecordSchema = z
  .strictObject({ kind: z.literal("limit"), ...ofEntry, ...MeasuredLimitSchema.shape })
  .describe("One limit evaluation with the entry it was made on.");

export const EntryDetailSchema = z
  .strictObject({ provider: ProviderSummarySchema, summary: EntrySummarySchema, entry: EntrySchema })
  .describe("One entry: its provider, its summary as in the lists, and the entry in full.");

export const ProviderDetailSchema = z
  .strictObject({
    provider: ProviderSummarySchema,
    entries: z.array(EntrySummarySchema).describe("The provider's entries, by name."),
    models: z.record(z.string(), EntrySchema).nullable().describe("With view=full: the entries in full, by model id. Null with view=summary, so that the answer has the same keys in both views."),
  })
  .describe("One provider with its entries.");
