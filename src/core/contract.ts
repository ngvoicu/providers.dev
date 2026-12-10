// The API contract: the shape of everything the API returns, written once. The OpenAPI document and the field tables
// of the documentation are generated from these definitions, and the tests check every published object against them.
// Each schema is tied to the TypeScript type the code uses (`satisfies`), so the two cannot drift apart.
// Build-time and server only: nothing in the browser imports this file.
//
// One rule for everything providers.dev publishes of its own: every object has all of its keys. A value that is not
// known is null and a list with nothing in it is empty; no key is left out. So none of these schemas has an optional
// field. Only the models.dev part of an entry or a provider keeps models.dev's shape, where a field can be absent.
import { z } from "zod";
import { HttpUrl } from "./http-url.ts";
export { HttpUrl } from "./http-url.ts";
import type { CacheEvaluation, CacheFinding, EvaluationProof, CacheFindingRun, CacheLifetimeItem, CacheLifetimeRecord, CacheResult, EntryCache, LifetimeProof, SafeLifetime } from "./cache.ts";
import { CacheDocumentationSchema, CacheModeDocumentationSchema, CacheRetentionSchema, RetentionProfileSchema, SupportSchema } from "./cache-contract.ts";
import { ApiEndpointSchema, CapabilitiesSchema, CachePriceSchema, CostSchema, DocumentedCacheSchema, ModelMetadataShape, PriceConditionSchema, TextPriceSchema } from "./metadata-contract.ts";
import { BillingUnitSchema, ConditionSchema, PolicyEvidenceSchema, PricingRuleSchema, PricingSchema, RequestBindingSchema, RequestControlSchema, RequestControlsSchema, RequestOptionSchema, RequestSettingSchema } from "./policy-contract.ts";
import type { ProviderSummary, Summary } from "./entries.ts";
import type { InputWindow, InputWindowMeasurement } from "./limits.ts";
import type { NextPriceChange, PriceAtPublication, RateInEffect, ServiceTierPrice } from "./price-at.ts";
import type { CanonicalModel, CanonicalModelDetail, Correction, Documentation, Facets, ModelInputWindowEnd } from "./resources.ts";
import type { PiBlock, PiCost, PiCostTier, PiDifference, PiSummary, PiValue } from "./pi.ts";
import type { PiProvider, PiProviderAccess } from "./pi-providers.ts";
import type { PricePeriod, PriceRow, ProviderReadings, Reading, ReadingLifetime, ReadingLimit } from "./readings.ts";
import type { Listing, ListingList, ListingLists, ListingModel, ListingReasoning, ListingReasoningSources, ListingSources } from "./listings.ts";
import { EFFORT_SOURCES, type Effort, type EffortFrom, type EffortOfApi } from "./effort.ts";
import type { CacheWriteLifetime, PiStatements, PriceStatement, PriceTier, SafePrice, SafeValue, SafeValues, SourceValue, UnknownReason } from "./safe.ts";
import { WorkdayBenchmarkSchema, WorkdayRunSchema, WorkdayScenarioSchema } from "./workday.ts";
import { Access, type ApiTwin, type ApiTwinUnknown, type Exclusion, type MeasuredLimit, type ModelExtension, type ProviderExtension, type Provenance, type PublishedEvidence, type SourceDates } from "./schema.ts";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const json = z.json();

export const SourceDatesSchema = z
  .strictObject({
    "models.dev": date.nullable(),
    "providers.dev": date.nullable(),
    "pi.dev": date.nullable(),
  })
  .describe("The per-source last-changed dates of one entry. A null key means that source has no record for the entry. Since 1.30.0.") satisfies z.ZodType<SourceDates>;

export const EvidenceSchema = z
  .strictObject({
    kind: z.enum(["documented", "measured", "listed"]).describe("documented = the provider says so. measured = providers.dev ran it. listed = the provider's own model list reports it."),
    url: HttpUrl,
    date: date.describe("When the source was read or the measurement taken."),
    note: z.string().nullable().describe("What the source says. Null = no note."),
  })
  .describe("A source for something providers.dev publishes.") satisfies z.ZodType<PublishedEvidence>;

/** The kind of a client (since 1.4.0). */
const clientKind = z
  .enum(["direct", "own_client", "proxy"])
  .nullable()
  .describe("How the client reaches the provider: direct = plain requests sent straight to the provider; own_client = the vendor's own client; proxy = requests through a proxy, plain (groundtruth's probe) or made by Pi with pi-provimux. Which kind counts for a safe value depends on the entry: on an API-key entry direct only; on a login own_client, else direct, else proxy. Null = the client has no kind, and its measurements feed no safe value. Since 1.4.0.");
const chosen = z
  .boolean()
  .describe("True where the item is of the kind of client that gives the measured value of its quantity (on an API-key entry direct; on a login own_client, else direct, else proxy). False on every other item, and on a documented one: an item that is not chosen is evidence and feeds nothing. Since 1.4.0.");

// ---- cache: results, evaluations, the lifetime record, retention
export { CacheRetentionSchema } from "./cache-contract.ts";

export const CacheResultSchema = z
  .strictObject({
    kind: z.enum(["control", "timed"]).describe("control = the prompt sent again at once, which shows it was cached at all. timed = sent again at age_s."),
    age_s: z.int().min(0).describe("Seconds since the prompt was cached. 0 for the control. Exact: 450 (7.5 minutes) is its own age, never folded into 600."),
    hits: z.int().min(0).describe("Re-sends served from the cache."),
    checks: z.int().min(1).describe("Re-sends made. An age nobody checked has no result at all."),
    hit_rate_pct: z.number().min(0).max(100).describe("hits / checks, in percent, two decimals."),
  })
  .describe("What was seen at one age.") satisfies z.ZodType<CacheResult>;

const askedBy = z.enum(["client", "proxy"]).nullable();

const retentionSetting = {
  retention_profile: RetentionProfileSchema,
  parameter: z.string().nullable().describe("The request field that asked for the lifetime, for example cache_control.ttl, prompt_cache_retention or prompt_cache_options.ttl. Null = no lifetime was asked for."),
  value: z.string().nullable().describe("The value sent in it, for example 1h. Null together with parameter."),
  asked_by: askedBy.describe("Since 1.8.0. Who put that lifetime into the requests that reached the provider: client = the client sent it; proxy = the proxy the requests went through added it, and the client sent none (on a Claude login, Provimux adds a 1-hour ttl to the cache markers that carry none, on a conversation's ordinary turns while it presents the request as Claude Code's, and from 8.1.8-pmx.4 not while the account draws on usage credits). An evaluation is filed by the lifetime that reached the provider, whoever asked. Null together with parameter."),
};

const proofClient = {
  client: z.string().describe("The public id of the client, as on the evaluations."),
  client_label: z.string(),
};

export const EvaluationProofSchema = z
  .strictObject({
    met: z.boolean().describe("The run meets the owner's bar, as the results repository labels it (its docs/proof.md): by itself, and with a run meeting it through each other client people use on the route. True exactly when reasons is empty."),
    reasons: z.array(z.string()).describe("Empty where met. Else why not, this run's own, in the measurements file's order and words, each code: words, for example old_gateway: through Provimux 8.1.7-pmx.3, older than 8.1.8, or stale: measured on 2026-11-11, before 2026-11-24; parity-2026-12-02-codex/luna-gw replaces it. client_missing: no run through pi meets the bar is about the value, not the run, and is the same on every run of it. The codes are not_measured, not_a_client_people_use, client_missing, before_2026-11-24, old_gateway, versions_not_recorded, size_not_recorded, size_not_established, size_below_realistic, size_above_realistic, counting_rules, not_standing, stale (a newer run replaces it, named in its words), thin_ages, ages_jump, documented_age_unchecked, documented_ages_missing and stopped_at_cold_control; a client reads the code and may show the words."),
  })
  .describe("Since 1.29.0. Whether one cache evaluation meets the owner's bar, and why not.") satisfies z.ZodType<EvaluationProof>;

export const LifetimeProofSchema = z
  .strictObject({
    retention_profile: RetentionProfileSchema,
    route: z.string().describe("The access method of the value's evaluations."),
    route_label: z.string(),
    parameter: z.string().nullable().describe("The request field that asked for the lifetime, as on the evaluations. Null = no lifetime was asked for: the value is the default."),
    value: z.string().nullable().describe("The value sent in it. Null together with parameter."),
    met: z.boolean().describe("The value is proven: an evaluation of it meets the owner's bar (met_by), as the results repository decides it (its docs/proof.md). The bar: measured; through each client people use on the route (on a login the vendor's own client, Pi straight to the provider where Pi has a provider for the login, and Pi with pi-provimux through Provimux; on an API key Pi straight to the provider and Pi through Provimux), each by itself; on or after 24 November 2026, through Provimux 8.1.8 or later where it went through a gateway, with the versions of what sent it recorded; at the realistic prompt size, 24,000 tokens (32,000 on the Claude subscription) within 3 %, with the size recorded; and by the counting rules, with each documented lifetime checked, and the age after it. False where no evaluation meets it."),
    met_by: z.array(z.string()).describe("The ids of the evaluations of the value that meet the bar. Empty = none."),
    clients_present: z.array(z.strictObject(proofClient)).describe("The clients people use on the route that have a run of the value meeting the bar by itself."),
    clients_missing: z.array(z.strictObject(proofClient)).describe("Those with none. Empty where met."),
    not_applicable: z.array(z.strictObject({ ...proofClient, why: z.string().describe("Why, in the measurements file's words.") })).describe("Clients the bar cannot ask for on this value (the Devin CLI on Devin's GPT models reports no cached tokens), and why. Empty = none."),
    evaluation_ids: z.array(z.string()).describe("The entry's evaluations of the value, newest first, then by id. Why one of them does not meet the bar is on that evaluation (proof), never here: a value is not proven where none of its evaluations meets the bar, and clients_missing names the clients with none."),
  })
  .describe("Since 1.29.0. The proof of one measured value of an entry: its access method and the lifetime its requests asked for, over the entry's evaluations of it.") satisfies z.ZodType<LifetimeProof>;

export const CacheEvaluationSchema = z
  .strictObject({
    id: z.string().describe("The id of the evaluation in the results repository."),
    route: z.string().describe("The access method the requests went through."),
    route_label: z.string(),
    client: z.string().describe("What sent the requests: direct and cliproxyapi are groundtruth's probe, straight to the provider and through Provimux; agent+cliproxyapi is Pi with pi-provimux, through Provimux; any other is the vendor's own client, such as codex-cli. client_label names it, tools gives the versions."),
    client_label: z.string(),
    date,
    request_settings: z.record(z.string(), json).describe("What the requests were sent with, as recorded: format, reasoning effort, lifetime and so on."),
    ...retentionSetting,
    results: z.array(CacheResultSchema).describe("One result per exact age, the control first."),
    late_excluded: z.int().min(0).nullable().describe("Checks left out because they ran too late for their age. Null = the evaluation does not record it."),
    note: z.string().nullable().describe("Null = no note."),
    source: HttpUrl.describe("The raw result."),
    client_kind: clientKind,
    tools: z
      .strictObject({
        probe: z.string().nullable().describe("The version of groundtruth's probe that sent plain requests, for example 0.3.4."),
        client: z.string().nullable().describe("Since 1.9.0. The version of the vendor's own client that sent the requests (client names it), for example 0.171.0 for codex-cli: the number alone."),
        pi: z.string().nullable().describe("Pi's version, for example 1.6.0."),
        pi_extension: z.string().nullable().describe("Since 1.9.0. The name of Pi's extension that took the requests to the proxy: pi-provimux, or before 22 November 2026 pi-cliproxyapi-provider, the extension pi-provimux was forked from."),
        pi_provimux: z.string().nullable().describe("The version of pi-provimux, Pi's extension for Provimux, for example 105.0.7."),
        provimux: z.string().nullable().describe("Provimux's version, for example 8.1.7-pmx.3."),
        cliproxyapi: z.string().nullable().describe("Since 1.9.0. CLIProxyAPI's version, where the proxy was CLIProxyAPI before it became Provimux on 22 November 2026, for example 8.0.53."),
        transport: z.string().nullable().describe("How Pi talked to Provimux, for example sse."),
        cache_warming: z.string().nullable().describe("Pi's cache warming setting, for example off: Pi kept no cache warm, and no extension that warms one was loaded."),
      })
      .describe("Since 1.7.0. What sent the requests, with versions, as the raw result records them. Every key is on every evaluation; null = not recorded. The probe records its version from 4 November 2026; the runs through Pi record theirs from 27 November 2026, and those of 7 to 11 November name Pi's extension and the proxy with no version of Pi; the vendors' own clients give theirs from the night of 23 November 2026 (since 1.9.0)."),
    counts: z.boolean().describe("Since 1.15.0. The evaluation gives a lifetime, 0 included, by the counting rules of the results repository (counting_rules of /api/v2/meta). false: it is held back, and why_not says why."),
    lifetime_s: z.int().min(0).nullable().describe("Since 1.15.0. Its lifetime in seconds: the oldest age up to which every check hit, from the immediate re-send on; an age with fewer than min_samples on-time checks, all served from the cache, neither holds nor ends it. 0 = a check missed at once or at the youngest age that holds. Null exactly when counts is false."),
    first_miss_s: z.int().min(0).nullable().describe("Since 1.15.0. The age of its first miss; 0 = the immediate re-send. Null = no check missed."),
    tested_from_s: z.int().min(0).nullable().describe("Since 1.15.0. The youngest timed age it checked on time. Null = none."),
    why_not: z.enum(["thin", "no_timed_check"]).nullable().describe("Since 1.15.0. Why it gives no lifetime. thin: held back, too few on-time checks at its youngest ages (thin_ages_s) and no age that holds before a miss. no_timed_check: its control hit and it checked no age, so it shows that the prompt was cached and nothing about how long. Null exactly when counts is true."),
    thin_ages_s: z.array(z.int().min(0)).describe("Since 1.15.0. Ages with fewer than min_samples on-time checks, all served from the cache: above its lifetime and below its first miss, where its lifetime may be short for them; on an evaluation held back, those it was held back for. Empty = none."),
    unchecked_documented_age_s: z.int().min(0).nullable().describe("Since 1.15.0. A documented lifetime it did not check: every check hit at each age below it and not at the first age above it. Null = none."),
    unchecked_between_s: z.array(z.int().min(0)).length(2).nullable().describe("Since 1.15.0. Two ages, [lifetime, next age checked] where the next age it checked after its lifetime is more than sparse_ratio times the lifetime: nothing was checked between the two, and the lifetime may be short for that. Null = no such gap."),
    setting_id: z.string().describe("Since 1.15.0. Its request setting (request_settings, and what a proxy added to it, whole) as 12 hexadecimal digits. Evaluations of one client with the same setting_id are one lifetime of the entry."),
    stands: z.boolean().describe("Since 1.15.0. It gives its setting's lifetime: the newest evaluation of its access method, client, model and setting that counts. Where the newest is held back an older one stands, and both are published."),
    added_by_proxy: z.record(z.string(), json).describe("Since 1.15.0. The fields of request_settings that the proxy the requests went through added, which the client did not send ({} = none), as the run's records show: for example cache_control.ttl=1h, which Provimux added on a Claude login to requests whose cache markers carried no ttl. request_settings and added_by_proxy are the whole setting that setting_id names."),
    prompt_tokens: z.int().min(0).nullable().describe("Since 1.29.0. The size of the prompt the evaluation cached, in tokens, as the results repository establishes it from the raw result. Null = not established: not recorded, or recorded for the control and the checks but not for the primings of the samples."),
    proof: EvaluationProofSchema.nullable().describe("Since 1.29.0. Whether this evaluation meets the owner's bar, and its own reasons where it does not, as the results repository labels the run. Null = the measurements file states none. Included on an entry's expanded evaluations (?expand=evaluations)."),
  })
  .describe("One cache evaluation: a fresh prompt cached once, then sent again at once and at set ages.") satisfies z.ZodType<CacheEvaluation>;

const lifetimeSource = z.enum(["providers.dev", "models.dev"]);
/** Who a safe value is from, as the records name it: a measured value is providers.dev's. */
const safeSource = z.enum(["providers.dev", "provider-docs", "models.dev", "pi.dev"]);

export const CacheLifetimeItemSchema = z
  .strictObject({
    retention_profile: RetentionProfileSchema.describe("Documented: short for the shortest lifetime the entry documents, long for every other. Measured: the profile of its evaluations."),
    basis: z.enum(["measured", "documented"]).describe("documented = a lifetime the source documents. measured = what the evaluations of one client with one retention setting showed. Says which of the keys below apply."),
    source: lifetimeSource.describe("Documented: models.dev, or providers.dev where the lifetime is a providers.dev correction or the entry is one providers.dev added. Measured: always providers.dev."),
    date: date.nullable().describe("Documented: models.dev's last-changed date for this entry, the newest evidence date for providers.dev. Measured: the newest of its evaluations. Null = the source has no date."),
    lifetime_s: z.int().min(0).describe("Documented: the lifetime in whole seconds; 0 only on the item that says the entry does not cache. A documented text that is not a whole number of seconds above 0 is no item. Measured: the oldest tested age through which every check of every one of its evaluations hit; 0 = no such age."),
    mode: z.enum(["implicit", "explicit"]).nullable().describe("Documented: the way of caching the lifetime is documented for. Null on the item that says the entry does not cache, and on a measured item."),
    documented_as: z.string().nullable().describe("Documented: the lifetime as the source writes it, for example 5m. Null on the item that says the entry does not cache, and on a measured item."),
    client: z.string().nullable().describe("Measured: the public id of the client the requests went through, as on the evaluations. Null on a documented item."),
    client_label: z.string().nullable().describe("Measured: its public label. Null on a documented item."),
    parameter: z.string().nullable().describe("Measured: the request field that asked for the lifetime, as on the evaluations. Null = no lifetime was asked for, and on a documented item."),
    value: z.string().nullable().describe("Measured: the value sent in it. Null together with parameter."),
    asked_by: askedBy.describe("Since 1.8.0. Measured: who asked for that lifetime, as on its evaluations (client or proxy); an item holds evaluations of one only. Null together with parameter, and on a documented item."),
    setting_id: z.string().nullable().describe("Since 1.15.0. Measured: the request setting of its evaluations (setting_id): an item is one client with one setting, reasoning included. Null on a documented item."),
    request_settings: z.record(z.string(), json).nullable().describe("Since 1.15.0. Measured: that setting, as the request_settings of its evaluations. Null on a documented item."),
    added_by_proxy: z.record(z.string(), json).nullable().describe("Since 1.15.0. Measured: what the proxy added to that setting, as the added_by_proxy of its evaluations ({} = nothing): with request_settings, the whole setting. Null on a documented item."),
    evaluations: z.int().min(0).describe("Measured: how many evaluations the item is made from, at least 1: those of its client and setting that stand (since 1.12.0; as a rule one). 0 on a documented item."),
    evaluation_ids: z.array(z.string()).describe("Measured: their ids, sorted, as in the entry's evaluations (?expand=evaluations). Empty on a documented item."),
    checks: z.int().min(0).describe("Measured: re-sends made in them, the control included. 0 on a documented item."),
    hits: z.int().min(0).describe("Measured: how many of those were served from the cache. 0 on a documented item."),
    tested_from_s: z.int().min(0).nullable().describe("Measured: the youngest timed age any of them checked; no younger age was checked. Null = none made a timed check, and on a documented item."),
    first_miss_s: z.int().min(0).nullable().describe("Measured: the youngest age at which any of them had a check that missed; 0 = the immediate re-send. Null = no miss, and on a documented item."),
    results: z.array(CacheResultSchema).nullable().describe("Measured: the results of its evaluations added up by exact age, the control first. lifetime_s is read from each evaluation on its own and the lowest taken, so on an item of several evaluations it can be below what these sums show. Null on a documented item."),
    client_kind: clientKind.describe("Measured: the kind of its client (direct, own_client, proxy). Null on a documented item, and for a client with no kind. Since 1.4.0."),
    chosen,
  })
  .describe("One lifetime of an entry: documented by a source, or measured for one client with one retention setting. One shape for both; the keys of the other kind are null, 0 or empty.") satisfies z.ZodType<CacheLifetimeItem>;

export const SafeLifetimeSchema = z
  .strictObject({
    safe_s: z.int().min(0).nullable().describe("Seconds a cached prompt can be relied on: the safe value of the profile, the same as safe.cache_short.value or safe.cache_long.value of the entry. It is the value of the first source that states one, in the order measured (the most direct measurement that exists), providers.dev, provider-docs (since 1.27.0), models.dev, pi.dev. A measured value is the safe value also where it is above or below what a source documents. 0 = no cache to rely on. Null = not known. Since 1.4.0 the rule of safe (see the guide, Safe values); before, the documented lifetime unless an evaluation contradicted it."),
    basis: z.enum(["measured", "documented", "none"]).describe("measured: safe_s is measured (safe's source is measured). documented: a source states it (providers.dev, provider-docs since 1.27.0, models.dev or, since 1.4.0, pi.dev; source says which). none: exactly when safe_s is null."),
    source: safeSource.nullable().describe("Who the value is from: providers.dev where it is measured or providers.dev's own; provider-docs (since 1.27.0) where the entry's own provider's documentation states it; models.dev; pi.dev (since 1.4.0) where no other source states one. Null with none."),
    date: date.nullable().describe("The date of safe's statement: of the evaluation that gives a measured value, of the evidence for providers.dev, the day the page was read for provider-docs (since 1.27.0), or when this entry's models.dev or Pi record last changed. Null with none, and where the source has no date."),
    documented_s: z.int().min(0).nullable().describe("The documented lifetime of the profile: the lowest lifetime_s of its documented items. 0 = the provider documents that it does not cache. Null = none is documented."),
    measured_s: z.int().min(0).nullable().describe("The measured lifetime of the profile: the lowest lifetime_s of its chosen measured items, those of the kind of client that counts on the entry (on an API-key entry direct; on a login own_client, else direct, else proxy). 0 = no age through which every check hit. Null = no client of a kind that counts measured it. Since 1.4.0 over the chosen items only; before, over every client."),
    documented_status: z.enum(["contradicted", "not_contradicted"]).nullable().describe("Whether the measurement that counts contradicts the documented lifetime, where a lifetime above 0 is documented and one is measured by a kind that counts. contradicted: every check of the chosen evaluations still hit after documented_s (documented_s below measured_s), or a check missed at an age documented_s covers (documented_s at or above first_miss_s). not_contradicted: neither; that is not the same as confirmed. It no longer says which of the two is the safe value. Null: nothing documented, nothing measured by a kind that counts, or documented_s 0."),
    clients: z.int().min(0).describe("How many clients of the kind that counts were measured. 0 = none."),
    evaluations: z.int().min(0).describe("How many evaluations of the chosen items were counted. 0 = none."),
    checks: z.int().min(0).describe("Re-sends made in them, the control included."),
    hits: z.int().min(0).describe("How many of those were served from the cache."),
    checks_inside: z.int().min(0).nullable().describe("Of checks, those at an age up to and including documented_s, the control included. Null where the profile is not both documented and measured by a kind that counts."),
    hits_inside: z.int().min(0).nullable().describe("How many of checks_inside were served from the cache. Null with checks_inside."),
    tested_from_s: z.int().min(0).nullable().describe("The youngest age, after the control, that any chosen evaluation checked. No age below it was checked. Null = not measured, or no timed check was made."),
    first_miss_s: z.int().min(0).nullable().describe("The youngest age at which any check of a chosen evaluation missed. 0 = the immediate re-send missed. Null = not measured, or no check missed."),
  })
  .describe("The safe lifetime of an entry for one retention profile, copied from safe, with the documented and the measured lifetime beside it and what was measured.") satisfies z.ZodType<SafeLifetime>;

export const CacheLifetimeRecordSchema = z
  .strictObject({
    short: SafeLifetimeSchema.describe("The short profile: no lifetime asked for, or the shortest documented one."),
    long: SafeLifetimeSchema.describe("The long profile: a longer lifetime asked for."),
    lifetimes: z.array(CacheLifetimeItemSchema).describe("Every lifetime known for the entry: short, then long; in each, the documented items by seconds, implicit before explicit, then by text; then the measured ones, the setting that asked for no lifetime first, then by seconds and value, then by client, then by parameter, then by setting_id. Text is compared in plain character order. Empty = none is known."),
    proofs: z.array(LifetimeProofSchema).describe("Since 1.29.0. Whether each value measured on the entry is proven: one item per access method and lifetime asked among its evaluations, short then long, the default (no lifetime asked) first, then by seconds and value. Empty = nothing measured, or the measurements file states no proof of it."),
  })
  .describe("Every cache lifetime of an entry in one list, and the safe value of each retention profile. Worked out once when the data is built. What the documentation says and what evaluations found on their dates, not a guarantee.") satisfies z.ZodType<CacheLifetimeRecord>;

export const CacheFindingRunSchema = z
  .strictObject({
    id: z.string().describe("The id of the run in the results repository. On a served_lifetime finding, a cache run of the entry's model on its route, which is one of its evaluations where it is the newest of its client and setting."),
    date,
    client: z.string().describe("What sent the requests, as on an evaluation."),
    client_label: z.string(),
    source: HttpUrl.describe("The raw result."),
  })
  .describe("Since 1.14.0. A run a cache finding rests on.") satisfies z.ZodType<CacheFindingRun>;

export const CacheFindingSchema = z
  .strictObject({
    kind: z.enum(["no_cached_tokens", "served_lifetime"]).describe("no_cached_tokens: the vendor's own client (client) reported no cached token on any reply of these runs: they measured nothing, so they are no evaluation and set no value (the measurements file leaves them out, and the value comes from another client). served_lifetime: the one cache lifetime (lifetime_s) the provider serves the model with, as these runs of the entry's model show: each hit at some age, none after lifetime_s, and each missed at every check of a later age."),
    retention_profile: RetentionProfileSchema.describe("The retention profile the runs are of: short, where they asked for no lifetime."),
    text: z.string().describe("The finding, in the measurements file's words, its first letter a capital: \"The Devin CLI reported no cached tokens\", \"Devin serves the 5-minute cache\"."),
    lifetime_s: z.int().min(1).nullable().describe("served_lifetime: the lifetime in whole seconds. Null on no_cached_tokens."),
    client: z.string().nullable().describe("no_cached_tokens: the public id of the client whose runs reported no cached token, as on the evaluations. Null on served_lifetime."),
    client_label: z.string().nullable().describe("Its name. Null together with client."),
    runs: z.array(CacheFindingRunSchema).min(1).describe("The runs it rests on, newest first, then by id in plain character order."),
  })
  .describe("Since 1.14.0. A statement of the measurements file about an entry's cache, with the runs it rests on.") satisfies z.ZodType<CacheFinding>;

export const EntryCacheSchema = z
  .strictObject({
    documented: CacheDocumentationSchema,
    retention: CacheRetentionSchema,
    lifetime: CacheLifetimeRecordSchema,
    evaluations: z.array(CacheEvaluationSchema).describe("Every published evaluation of the entry, each with its own results, newest first, then by id in plain character order. The measured items of lifetime name them by id."),
    findings: z.array(CacheFindingSchema).describe("Since 1.14.0. What the measurements file states of the entry's cache beyond its evaluations: no_cached_tokens findings first, then served_lifetime, each kind by text. Empty = none."),
  })
  .describe("Documented caching, confirmed retention controls and evaluations, shared by the website and API.") satisfies z.ZodType<EntryCache>;

// ---- limits, provenance
export const MeasuredLimitSchema = z
  .strictObject({
    route: z.string(),
    route_label: z.string(),
    client: z.string(),
    client_label: z.string(),
    context: z.number().nullable().describe("Tokens: the context window found. Null = this evaluation did not measure it."),
    output: z.number().nullable().describe("Tokens: the largest response found. Null = not measured."),
    input_accepted: z.number().nullable().describe("Tokens: the largest input seen accepted. The real limit is at least this. Null = not measured."),
    input_refused: z.number().nullable().describe("Tokens: the smallest input seen refused. The real limit is below this. Null = not measured."),
    input_read: z.number().nullable().describe("Tokens: the largest input for which the reply showed the route read it to the end (a word before the filler and one after it, both returned). Never above input_accepted. Null = not checked."),
    output_accepted: z.number().nullable().describe("Tokens: the largest requested output seen accepted. Null = not measured."),
    note: z.string().nullable().describe("Null = no note."),
    date: date.nullable().describe("The day the requests were sent: the evaluation's own date, else the date in the name of its results folder. Null = the result carries no date."),
    source: HttpUrl,
    client_kind: clientKind,
  })
  .describe("One limit evaluation. Every evaluation has every field; what it did not measure is null.") satisfies z.ZodType<MeasuredLimit>;

const windowBound = z.enum(["limit", "at_least"]);
const windowKind = z.enum(["window", "bracket", "accepted"]);
const tokens = z.int().positive();

export const InputWindowMeasurementSchema = z
  .strictObject({
    client: z.string().describe("The public id of the client the requests went through, as on the evaluation."),
    client_label: z.string(),
    route: z.string().describe("The access method the requests went through, as on the evaluation."),
    route_label: z.string(),
    date: date.nullable().describe("The day the requests were sent, as on the evaluation. Null = the result carries no date."),
    tokens: tokens.describe("The value this evaluation gives: named for kind window, accepted for bracket, read for accepted."),
    bound: windowBound.describe("limit for kind window: the route named its limit. at_least for bracket and accepted: the largest input seen accepted; the real limit is this or more."),
    kind: windowKind.describe("window: the route's own answer named its context window, and no smaller input was refused. bracket: an input was accepted and a larger one refused; the value is the accepted one. accepted: an input was accepted and the reply showed it was read to the end, nothing refused and no window named."),
    accepted: tokens.nullable().describe("input_accepted of the evaluation: the largest input seen accepted. Null = none recorded."),
    refused: tokens.nullable().describe("input_refused of the evaluation: the smallest input seen refused. Null = none."),
    named: tokens.nullable().describe("context of the evaluation: the window the route names. Null = it named none."),
    read: tokens.nullable().describe("input_read of the evaluation: the largest input the reply showed was read to the end. Null = not checked."),
    source: HttpUrl.describe("The raw result, as on the evaluation."),
    client_kind: clientKind.describe("The kind of its client, as on the evaluation. Since 1.4.0."),
    chosen,
  })
  .describe("One limit evaluation of the entry that counts for the input window, with the value it gives. One route, one client, one model.") satisfies z.ZodType<InputWindowMeasurement>;

const limitSource = z.enum(["providers.dev", "models.dev"]);

export const InputWindowSchema = z
  .strictObject({
    tokens: tokens.nullable().describe("The most input a request can carry on this entry, in tokens as the provider counts them, the client's own system prompt and tools included: the safe value, the same as safe.input_window.value. It is the value of the first source that states one, in the order measured (the most direct measurement that exists, a lower bound included), providers.dev, provider-docs (since 1.27.0), models.dev, pi.dev; where that is a window and a later source states a cap on the input not above it, the cap. Null = not known. Never 0. Since 1.4.0 the rule of safe (see the guide, Safe values); before, the documented value unless an evaluation clearly contradicted it."),
    basis: z.enum(["documented", "measured", "none"]).describe("measured: the value is measured (safe's source is measured). documented: a source states it (providers.dev, provider-docs since 1.27.0, models.dev or, since 1.4.0, pi.dev; source says which). none: exactly when tokens is null."),
    bound: windowBound.nullable().describe("limit: the value is the limit, as documented or as the route names it. at_least: the value is the largest input seen accepted, and the real limit is this or more; measured_refused, where set, is an input seen refused. A stated value is always limit. Null with none."),
    scope: z.enum(["input", "window"]).nullable().describe("input: a figure for the input alone (limit.input, or an input size seen accepted). window: a context window that input and output share (limit.context, or a window the route names): the response is counted against the same figure. Null with none."),
    source: safeSource.nullable().describe("Who the value is from: providers.dev where it is measured or providers.dev's own; provider-docs (since 1.27.0) where the entry's own provider's documentation states it; models.dev; pi.dev (since 1.4.0) where no other source states one. Null with none."),
    date: date.nullable().describe("The date of safe's statement: of the evaluation that gives a measured value, of the evidence for providers.dev, the day the page was read for provider-docs (since 1.27.0), or when this entry's models.dev or Pi record last changed. Null with none, and where the source has no date."),
    documented_tokens: tokens.nullable().describe("The documented input of the entry: limit.input where it is above 0, else limit.context where it is above 0 and not a measured value named in limits.from_measurement. 0 means none stated. Nothing is read from another entry. Null = none is documented."),
    documented_field: z.enum(["limit.input", "limit.context"]).nullable().describe("The field of the entry documented_tokens is read from. Null with documented_tokens."),
    documented_source: limitSource.nullable().describe("models.dev for an imported value; providers.dev for a correction of the field and for a value in an entry providers.dev added. Null with documented_tokens."),
    documented_date: date.nullable().describe("models.dev's last-changed date for this entry; the newest evidence date for providers.dev. Null = none is documented, or the source has no date."),
    documented_status: z.enum(["contradicted", "not_contradicted"]).nullable().describe("Whether the measurement that counts contradicts the documented value, where one is documented and a chosen item of measurements exists. contradicted: a chosen evaluation names a window below it, names another window than a documented limit.context, refused an input at or below 99 % of it, or accepted one at or above 101 % of it. not_contradicted: none does; that is not the same as confirmed. It no longer says which of the two is the safe value. Null in every other case."),
    measured_tokens: tokens.nullable().describe("The measured value of the entry: the lowest tokens of the chosen items of measurements, those of the kind of client that counts (on an API-key entry direct; on a login own_client, else direct, else proxy). Null = no evaluation of a kind that counts. Since 1.4.0 over the chosen items only; before, whatever the client."),
    measured_bound: windowBound.nullable().describe("The bound of the measurement that gives measured_tokens (the first chosen item). Null with measured_tokens."),
    measured_kind: windowKind.nullable().describe("Its kind. Null with measured_tokens."),
    measured_refused: tokens.nullable().describe("Its refused where its kind is bracket: the smallest input it saw refused; the limit is below this. Null otherwise."),
    measured_date: date.nullable().describe("Its date. Null with measured_tokens, and where the evaluation has no date."),
    clients: z.int().min(0).describe("How many different clients the chosen items of measurements have. 0 = none."),
    evaluations: z.int().min(0).describe("How many items of measurements are chosen. 0 = none."),
    measurements: z.array(InputWindowMeasurementSchema).describe("One item per counted limit evaluation, of every client, ordered by tokens, then limit before at_least, then by client, route, date and source in plain character order, null first. The first chosen item gives the measured_* keys. Empty = none counts. An evaluation that does not count (a refusal with nothing accepted, an accepted size with no refusal, no named window and no read check, the output alone) stays in limits.measured and is in no item."),
  })
  .describe("How much input a request can carry on this entry, and what that rests on: the safe value, copied from safe.input_window, the documented value and the measured one beside it. Worked out once when the data is built. What the documentation says and what evaluations found on their dates, not a guarantee.") satisfies z.ZodType<InputWindow>;

// ---- the safe values: one per quantity, and what every source states (since 1.4.0)
const valueSource = z.enum(["measured", "providers.dev", "provider-docs", "models.dev", "pi.dev"]);
const statedScope = z.enum(["input", "window"]).nullable();
const agreement = z
  .enum(["agree", "differ", "single", "none"])
  .describe("none = no source states anything. single = one does. agree = two or more, and no two contradict each other. differ = at least two contradict each other: the website shows a warning. Two numbers contradict where they are not equal, except: a cap on the input contradicts a window only where it is above it; a measured input window contradicts a stated one by the test of documented_status (a window named below it or other than a stated window, a refusal at or below 99 %, an input accepted at or above 101 %), so a lower bound below a larger stated value does not; a measured lifetime m with its first miss f contradicts a stated lifetime S where S is below m or S is at or above f; providers.dev withholding contradicts every later stated value, and a measurement contradicts no withheld one. Prices contradict per part.");

export const SourceValueSchema = z
  .strictObject({
    source: valueSource.describe("measured = providers.dev's own evaluations of the entry, the most direct that exist. providers.dev = a correction of the imported entry, or a value of an entry providers.dev adds, with evidence. provider-docs (since 1.27.0) = the documentation of the entry's own provider, read by providers.dev into a dated file, with the page in evidence_url; never a reseller's, and on a subscription entry only the price of the API entry it refers to; /api/v2/meta lists the sets of pages (provider_docs). models.dev = the entry as imported. pi.dev = Pi's catalog."),
    value: z.number().min(0).nullable().describe("The number the source states: tokens or seconds. 0 is a value for a lifetime (no cache to rely on). Null exactly where withheld."),
    withheld: z.boolean().describe("True on providers.dev where it publishes the value as unknown on purpose, against a value models.dev states. False on every other item."),
    at_least: z.boolean().describe("A measured lower bound: the real value is this or more. False on every other item."),
    below: z.number().min(0).nullable().describe("Measured: the smallest value seen to fail, an input refused or the youngest age with a cache miss. Null = none seen, and on every other source."),
    scope: statedScope.describe("Input window only: input = a cap on the input alone; window = a window input and output share. Null on every other quantity."),
    date: date.nullable().describe("measured: the day of the evaluation it names. providers.dev: the newest evidence of the corrections that touch the fields read, or of the entry it adds. provider-docs: the day the page was read (since 1.27.0). models.dev: when its record for this entry last changed. pi.dev: when Pi's record for this entry last changed. Null = no date."),
    evidence_url: HttpUrl.nullable().describe("providers.dev: the evidence that gives its date. provider-docs: the page that states the value (since 1.27.0). measured: the raw result of the evaluation it names. Null on the two catalogs."),
    client: z.string().nullable().describe("Measured: the public id of the client the evaluation went through. Null on every other source."),
    client_label: z.string().nullable().describe("Measured: its public label. Null on every other source."),
    client_kind: clientKind.describe("Measured: its kind. Null on every other source."),
    evaluation_id: z.string().nullable().describe("Measured: the id of the cache evaluation that gives the value, as in /evaluations/cache. Null for a limit evaluation, which has no id, and on every other source."),
  })
  .describe("What one source states of one quantity. Since 1.4.0.") satisfies z.ZodType<SourceValue>;

export const UnknownReasonSchema = z
  .strictObject({
    kind: z.enum(["not_published", "not_evaluated", "unsupported"]).describe("not_published = the provider publishes no value. not_evaluated = providers.dev has not measured it yet. unsupported = a request for it was refused (measured), so there is nothing to rely on: the website says Not supported in place of Unknown. Other values may be added."),
    text: z.string().min(1).describe("Why, in one or two short sentences, as the entry's page prints it beside the blank."),
    date: date.nullable().describe("The day of the newest evidence the statement rests on."),
    evidence_url: HttpUrl.nullable().describe("That evidence."),
  })
  .describe("providers.dev's statement of why a quantity has no value, with its evidence. Since 1.16.0.") satisfies z.ZodType<UnknownReason>;

export const SafeValueSchema = z
  .strictObject({
    value: z.number().min(0).nullable().describe("The safe value: the statement of the first source in sources (measured, providers.dev, provider-docs since 1.27.0, models.dev, pi.dev) that makes one. Input window only: where that is a window and a later source states a cap on the input not above it, the cap. Null = no source states one, or providers.dev withholds it."),
    unit: z.enum(["tokens", "seconds"]),
    at_least: z.boolean().describe("The value is a measured lower bound: the real value is this or more."),
    scope: statedScope.describe("Input window only: whether the value is a cap on the input or a window input and output share. Null on every other quantity, and with no value."),
    window_tokens: z.int().positive().nullable().describe("Input window only: the window input shares with the answer, where the entry states one above value (its published limit.context, not a measured one). Null where it states none or none larger, and on every other quantity."),
    source: valueSource.nullable().describe("The source whose statement the value is, an item of sources. Null exactly where sources is empty."),
    date: date.nullable().describe("The date of that statement."),
    agreement,
    sources: z.array(SourceValueSchema).describe("One item per source that states something, in the order measured, providers.dev, provider-docs, models.dev, pi.dev. Empty = none does."),
    unknown_reason: UnknownReasonSchema.nullable().describe("Since 1.16.0. Why the value is unknown, where providers.dev states it with evidence: the provider publishes none, it is not measured yet, or a request for it was refused. Null where providers.dev states nothing, and where measured, providers.dev, provider-docs or models.dev gives a value. A value from pi.dev leaves it as it is: the website prints it only where value is null."),
  })
  .describe("The safe value of one quantity and every statement it was chosen from. Since 1.4.0.") satisfies z.ZodType<SafeValue>;

export const CacheWriteLifetimeSchema = z
  .strictObject({
    lifetime_s: z.int().positive().nullable().describe("The cache lifetime the price is for, in seconds. Null where the source names it otherwise (lifetime_value)."),
    lifetime_value: z.string().nullable().describe("The lifetime as the source names it, where that is not a number of seconds. Null where lifetime_s gives it."),
    price: z.number().min(0).describe("US dollars per million tokens written to the cache with that lifetime."),
  })
  .describe("A cache-write price the source keys by the cache lifetime a request asks for, as the price table of the entry's page shows it beside the base rates. Since 1.10.0.") satisfies z.ZodType<CacheWriteLifetime>;

export const PriceTierSchema = z
  .strictObject({
    input_tokens_above: z.int().min(0).describe("The tier holds for a request whose context is above this many tokens."),
    input: z.number().min(0).nullable().describe("US dollars per million tokens. Null = the source states none in this tier."),
    output: z.number().min(0).nullable(),
    cache_read: z.number().min(0).nullable(),
    cache_write: z.number().min(0).nullable().describe("The tier's price of a cache write. Where the source keys the tier's writes by lifetime (cache_write_lifetimes) and states no other, since 1.17.0 the price of the shortest of those lifetimes, the default write (5 minutes at Anthropic, 30 minutes at OpenAI); the base cache_write of such a source stays null. Null where the source states none."),
    cache_write_lifetimes: z.array(CacheWriteLifetimeSchema).describe("The tier's cache-write prices the source keys by lifetime (a rule whose condition is request.context_tokens above the tier's size together with cache.retention_s or cache.retention_value equal to a value, in US dollars per million tokens), in the order of its rules. Empty = it keys none in this tier; Pi's catalog keys none. Compared with the other sources' tier as the cache write (since 1.21.1; before, as part of other): where the other tier states one plain write price, with the price of the shortest lifetime; a lifetime only one source states is an addition. Since 1.17.0."),
  })
  .describe("One price tier by size of request, as a source states it. Since 1.4.0.") satisfies z.ZodType<PriceTier>;

export const PriceStatementSchema = z
  .strictObject({
    source: z.enum(["providers.dev", "provider-docs", "models.dev", "pi.dev"]).describe("provider-docs since 1.27.0."),
    withheld: z.boolean().describe("True on providers.dev where it publishes the price as unknown on purpose. Every part is null then."),
    input: z.number().min(0).nullable().describe("The base price of text input, US dollars per million tokens. Null = the source states none."),
    output: z.number().min(0).nullable(),
    cache_read: z.number().min(0).nullable(),
    cache_write: z.number().min(0).nullable().describe("The base price of a cache write. Null where the source states none, or keys it by lifetime (cache_write_lifetimes)."),
    cache_write_lifetimes: z.array(CacheWriteLifetimeSchema).describe("The cache-write prices the source keys by lifetime (a rule whose one condition is cache.retention_s or cache.retention_value equal to a value, in US dollars per million tokens), in the order of its rules. Empty = it keys none, or withheld; Pi's catalog states one cache-write price and keys none. Compared as the part cache_write (since 1.21.1; before, as part of other): lifetime by lifetime with another source's prices by lifetime, and, where the other source states one plain cache_write, its shortest lifetime's price (the default write) with that price; a lifetime only one source states is an addition, not a contradiction. Since 1.10.0."),
    tiers: z.array(PriceTierSchema).nullable().describe("Tiers by size of request, ascending. Empty = the source states a price and no tier. Null = its tiers cannot be read as tiers, or withheld."),
    date: date.nullable(),
    evidence_url: HttpUrl.nullable().describe("providers.dev: the evidence that gives its date. provider-docs: the page that states the price (since 1.27.0). Null on the catalogs."),
  })
  .describe("What one source states of the price, in the parts sources are compared on. Since 1.4.0.") satisfies z.ZodType<PriceStatement>;

export const SafePriceSchema = z
  .strictObject({
    source: z.enum(["providers.dev", "provider-docs", "models.dev", "pi.dev"]).nullable().describe("Whose price pricing is, whole: the first of providers.dev, provider-docs (since 1.27.0), models.dev, pi.dev that states one. A part one source lacks is never filled from another. Null = none states a price."),
    date: date.nullable(),
    agreement,
    differs: z.array(z.enum(["input", "output", "cache_read", "cache_write", "tiers", "other"])).describe("The parts on which two sources contradict: a price both state that is not equal; tiers with other thresholds or a price both state in a tier that is not equal; other (every rule that is no base price and no tier), compared between providers.dev, provider-docs and models.dev only. Empty unless agreement is differ."),
    sources: z.array(PriceStatementSchema).describe("One item per source that states a price, in the order providers.dev, provider-docs, models.dev, pi.dev."),
  })
  .describe("Whose price pricing is, and every source's price beside it. The price itself is pricing. Since 1.4.0.") satisfies z.ZodType<SafePrice>;

export const SafeValuesSchema = z
  .strictObject({
    input_window: SafeValueSchema.describe("The most input one request can carry on the entry, in tokens. input_window.tokens of the record carries the same value."),
    max_output: SafeValueSchema.describe("The most tokens one response can hold. max_output of the summary carries the same value."),
    cache_short: SafeValueSchema.describe("Seconds a cached prompt can be relied on where the request asks for no lifetime or the shortest one. cache_lifetime.short.safe_s carries the same value."),
    cache_long: SafeValueSchema.describe("The same where the request asks for a longer lifetime. cache_lifetime.long.safe_s carries the same value."),
    price: SafePriceSchema,
    differing: z.array(z.enum(["input_window", "max_output", "cache_short", "cache_long", "price"])).describe("The quantities whose agreement is differ, in this order. Empty = no warning on the entry."),
  })
  .describe("The safe value of each quantity, its source, whether the sources agree, and what each source states. One rule for all: the first source in the order measured, providers.dev, provider-docs (since 1.27.0), models.dev, pi.dev that states a value gives it. Worked out once when the data is built; the records beside it copy it. Since 1.4.0.") satisfies z.ZodType<SafeValues>;

/** What pi states of one entry (`piStatements`), as plain data that crosses the fence (scripts/lib/pi-fence.ts). Never published: not a component. */
export const PiStatementsSchema = z.strictObject({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  input_window: z.int().positive().nullable(),
  max_output: z.int().positive().nullable(),
  cache_short: z.int().min(0).nullable(),
  cache_long: z.int().min(0).nullable(),
  price: z
    .strictObject({
      input: z.number().positive().nullable(),
      output: z.number().positive().nullable(),
      cache_read: z.number().positive().nullable(),
      cache_write: z.number().positive().nullable(),
      tiers: z.array(PriceTierSchema),
    })
    .nullable(),
}) satisfies z.ZodType<PiStatements>;
export const ProvenanceSchema = z
  .strictObject({
    path: z.string().describe("The field, for example limit.context."),
    op: z.enum(["set", "unknown", "delete"]).describe("set = a value is published; unknown = published as unknown on purpose; delete = removed."),
    value: json.describe("The published value. Null unless op is set."),
    had_upstream: z.boolean().describe("Whether models.dev has a value for the field."),
    upstream: json.describe("What models.dev says. Null unless had_upstream is true."),
    reason: z.string(),
    evidence: z.array(EvidenceSchema),
  })
  .describe("One correction by providers.dev to a field imported from models.dev.") satisfies z.ZodType<Provenance>;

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
    shard: z.int().min(0).describe("Which file under /data/entries/<provider>/ holds the full entry."),
    pi: PiSummarySchema.nullable().describe("The Pi block of the entry in short: providers_dev.pi of the full entry. Null = Pi's catalog does not list the entry. Since 1.2.0."),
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

// ---- listings: every model a provider and access method offers, measured or not. Since 1.5.0.
const listingSource = z.enum(["listed", "providers.dev", "models.dev", "pi.dev"]);
const fieldSource = listingSource.nullable();

export const ListingReasoningSchema = z
  .strictObject({
    supported: z.boolean().nullable().describe("The model reasons (thinks) at all. Null = no source says."),
    levels: z.array(z.string()).nullable().describe("The reasoning levels a request can ask for, in the source's order, for example low, medium, high. Null = no source states them. Empty = the source states none."),
    budget_min: z.int().min(0).nullable().describe("The smallest thinking budget, in tokens. Null = not stated."),
    budget_max: z.int().min(0).nullable().describe("The largest thinking budget, in tokens. Null = not stated."),
    can_disable: z.boolean().nullable().describe("Thinking can be turned off. Null = not stated."),
    dynamic: z.boolean().nullable().describe("The model may choose its own budget. Null = not stated."),
    disable_with: z.string().nullable().describe("The vendor's word for off, where it is not the usual one. Null = not stated."),
  })
  .describe("What the sources say of a listed model's reasoning. Each key from the first source that states it.") satisfies z.ZodType<ListingReasoning>;

export const ListingReasoningSourcesSchema = z
  .strictObject({
    supported: fieldSource,
    levels: fieldSource,
    budget_min: fieldSource,
    budget_max: fieldSource,
    can_disable: fieldSource,
    dynamic: fieldSource,
    disable_with: fieldSource,
  })
  .describe("Per key of reasoning, the source that gave it. Null = no source states it.") satisfies z.ZodType<ListingReasoningSources>;

export const ListingSourcesSchema = z
  .strictObject({
    name: fieldSource,
    owner: fieldSource,
    released: fieldSource,
    context_window: fieldSource,
    max_input: fieldSource,
    max_output: fieldSource,
    input_modalities: fieldSource,
    output_modalities: fieldSource,
    reasoning: ListingReasoningSourcesSchema,
    web_search: fieldSource,
    aliases: fieldSource,
    variants: fieldSource,
    plans: fieldSource,
    hidden: fieldSource,
    removed_on: fieldSource.describe("Since 1.16.0."),
  })
  .describe("Per field of a listed model, the source that gave it: listed (the vendor's own list as one signed-in account received it, through groundtruth's discovery; another plan's list may differ), providers.dev (an authored statement with evidence), models.dev, pi.dev. Null = no source states it. Other values may be added.") satisfies z.ZodType<ListingSources>;

export const ListingModelSchema = z
  .strictObject({
    id: z.string().min(1).describe("The id a request names on this access method."),
    name: z.string().nullable().describe("The name from the first source that states one; where none does, the id (its source is then the first of listed_by). Never taken from the vendor's list."),
    owner: z.string().nullable().describe("The lab that makes the model. Null = not stated."),
    entry: z.strictObject({ provider: z.string(), model: z.string() }).nullable().describe("The catalog entry for this model on this provider, as in /api/v2/entries/{provider}/{model}. Null = listed, not an entry of the catalog."),
    canonical: z.string().nullable().describe("canonical_id of that entry. Null without an entry, or where the entry names none."),
    released: z.string().nullable().describe("The release date as the source writes it. Null = not stated."),
    context_window: z.int().positive().nullable().describe("Tokens: the window input and output share. Null = not stated; never 0. Where the entry has a measured input window, never from listed or pi.dev (since 1.6.1)."),
    max_input: z.int().positive().nullable().describe("Tokens: the most input, where the source states it apart from the window. Null = not stated. Where the entry has a measured input window, never from listed or pi.dev (since 1.6.1)."),
    max_output: z.int().positive().nullable().describe("Tokens: the most one response can hold. A maximum, not a default. Null = not stated."),
    input_modalities: z.array(z.string()).nullable().describe("The kinds of input: text, image, audio, video, pdf, and others as the source names them. Null = not stated."),
    output_modalities: z.array(z.string()).nullable().describe("The kinds of output. Null = not stated."),
    reasoning: ListingReasoningSchema.nullable().describe("Null = no source says anything about reasoning."),
    web_search: z.boolean().nullable().describe("The access method runs the vendor's own web search for this model. Null = not stated."),
    aliases: z.array(z.string()).describe("Other ids the access method accepts for the model, from an authored statement. Empty = none stated. Never taken from the vendor's list."),
    variants: z.array(z.string()).describe("The vendor's own ids where it has one id per reasoning level (Devin), from an authored statement. Empty where id itself is what a request names. Never taken from the vendor's list."),
    plans: z.array(z.string()).describe("Plan names the vendor's own list attaches to the model, from a fixed list of single words (free, go, plus, pro, team, business, enterprise, edu, education, max), in lower case; any other name is left out. Empty = none. No prices, allowances or quotas."),
    hidden: z.boolean().nullable().describe("The vendor's list marks the model as not shown in pickers. Null = not stated."),
    removed_on: date.nullable().describe("Since 1.16.0. The day the provider's own page says the model is removed from its list (a removal it announces, or one past), from an authored statement with evidence. Null = none stated."),
    listed_by: z.array(listingSource).min(1).describe("The sources whose list of the provider names this model, in the fixed order listed, providers.dev, models.dev, pi.dev. listed: the vendor's own list as one signed-in account received it, read through a client by groundtruth's discovery (on a subscription login, the model is offered on that account's plan; another plan's list may differ). The others are public or authored lists. Never empty. The date of each list is in the listing's lists. Since 1.6.0. Other values may be added."),
    changed: z.strictObject({
      "models.dev": date.nullable(),
      "pi.dev": date.nullable(),
    }).describe("The last day models.dev or Pi changed this listed model. Null where that source has no matching model."),
    sources: ListingSourcesSchema,
  })
  .describe("One model of a listing: what the sources state of it on this access method. A listed model need not be an entry.") satisfies z.ZodType<ListingModel>;

export const ListingListSchema = z
  .strictObject({
    listed_at: date.nullable().describe("The day the source was read: the discovery's date for listed, the import's date for models.dev and pi.dev, the newest evidence date for providers.dev. Null = not known."),
    model_count: z.int().min(0).describe("How many models this source's list names for the provider, less any providers.dev leaves out with evidence."),
  })
  .describe("One source's list of a provider. Since 1.6.0.") satisfies z.ZodType<ListingList>;

export const ListingListsSchema = z
  .strictObject({ listed: ListingListSchema.nullable(), "providers.dev": ListingListSchema.nullable(), "models.dev": ListingListSchema.nullable(), "pi.dev": ListingListSchema.nullable() })
  .describe("Per source, its list of the provider, with its date and size. Null = the source has no list for it. At least one is not null: the one basis names. Since 1.6.0.") satisfies z.ZodType<ListingLists>;

export const ListingSchema = z
  .strictObject({
    provider: z.string().describe("The provider id, as in /api/v1/providers/{provider}."),
    basis: listingSource.describe("The highest-ranked source that has a list for the provider, of four in a fixed order: listed (the vendor's own list as one signed-in account received it, read by groundtruth's discovery; another plan's list may differ), providers.dev (an authored list), models.dev (the imported entries of the provider), pi.dev (Pi's models of the provider). Since 1.6.0 the listing's models are those of every source with a list (lists), not of basis alone: a model basis does not name can be in models, and listed_by says which lists name each. Until 1.5.1 the models were taken whole from basis. Other values may be added."),
    listed_at: date.nullable().describe("The day basis was read: the discovery's date for listed, the import's date for models.dev and pi.dev, the newest evidence date for providers.dev. Null = not known. The date of every source is in lists."),
    lists: ListingListsSchema,
    client: z.string().nullable().describe("For listed: the public id of the client that read the vendor's list, as in data/authored/measurement-labels.yaml. Null otherwise."),
    client_label: z.string().nullable().describe("Its public label. Null with client."),
    evidence: z.array(EvidenceSchema).describe("Where the lists come from: the discovery file for listed, the authored evidence for providers.dev. Nothing for an imported list, whose date is in lists."),
    model_count: z.int().min(0).describe("How many models the listing has: every model any source lists, each once."),
    models: z.array(ListingModelSchema).nullable().describe("Every model any source lists for the provider, each once: the models of basis first, in its order, then each next source's models not named before, in its order (since 1.6.0). Null in /api/v1/listings without view=full, so that the answer has the same keys in both views."),
  })
  .describe("The model list of one provider and access method: every model the vendor's own list (as one signed-in account received it, read on a date through a named client; another plan's list may differ), an authored list, models.dev and Pi name for it, each with the sources that list it, completed by sourced statements. Not an evaluation: a listed model need not be an entry, and nothing of a listing is written into an entry. Since 1.5.0.") satisfies z.ZodType<Listing>;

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

// ---- metadata, envelopes, errors
const issue = z.looseObject({ level: z.enum(["error", "warning", "notice"]), code: z.string(), target: z.string(), message: z.string() });
export const MetaSchema = z
  .looseObject({
    api_version: z.literal("v1"),
    upstream_schema: z.string(),
    dataset_version: z.string().describe("A hash of the catalog and summaries. It changes when their data changes. ETags identify each response representation separately."),
    generated_at: z.iso.datetime(),
    counts: z.strictObject({
      providers: z.int(),
      entries: z.int().describe("Provider-model entries."),
      models: z.int().describe("Canonical models."),
      added_providers: z.int(),
      added_entries: z.int(),
      corrected_entries: z.int(),
      evaluated_entries: z.int(),
      cache_evaluations: z.int(),
      limit_evaluations: z.int(),
    }),
    cache_ages_s: z.array(z.int()).describe("The ages, in seconds, that every table of cache results by age has a column for, after the control at age 0. Results at other ages are in the data at their exact age."),
    stale_after_days: z.int().positive().describe("providers.dev evidence (a correction, an evaluation, a measured lifetime) whose date is more than this many days before today is shown as stale. The API publishes the dates and this number, set once when the data is built; a reader applies it to its own date. Imported models.dev values carry no such date and are never stale."),
    upstream: z
      .strictObject({
        source: z.string(),
        schema: z.string(),
        fetched_at: z.string(),
        checked_at: z.string(),
        etag: z.string().nullable(),
        commit: z.string().nullable().describe("The models.dev commit of the import. Null = not known."),
        commit_date: z.string().nullable(),
        sha256: z.string(),
        providers: z.int(),
        models: z.int(),
      })
      .describe("The models.dev import this dataset is built on."),
    measurements: z
      .strictObject({ source: z.string(), fetched_at: z.string(), checked_at: z.string(), etag: z.string().nullable(), sha256: z.string(), repository: HttpUrl })
      .nullable()
      .describe("The results repository the evaluations come from. Null = the dataset has no evaluations file."),
    counting_rules: z
      .strictObject({
        version: z.int().min(1).describe("The version of the rules."),
        control: z.string().describe("What a control that missed does. walk: it is the first step of the walk, and ends the evaluation at once with a lifetime of 0."),
        min_samples: z.int().min(1).describe("The on-time checks an age needs to hold. An age with fewer, all served from the cache, says nothing: it neither holds nor ends the lifetime. One that missed is always a miss."),
        sparse_ratio: z.number().positive().describe("Where the next age checked after an evaluation's lifetime is more than this many times the lifetime, the evaluation says so (unchecked_between_s)."),
        revive: z.boolean().describe("true: where the newest evaluation of a client and setting is held back, the newest one that counts gives the value (stands)."),
        doc: HttpUrl.describe("The rules, written out, in the results repository."),
      })
      .nullable()
      .describe("Since 1.15.0. The rules the cache evaluations are counted by, as the results repository gives them: when an evaluation gives a lifetime, and which evaluation of a setting gives the value. Null = the dataset has no evaluations file."),
    sync: z
      .strictObject({ last_attempt_at: z.string().nullable(), last_attempt_ok: z.boolean().nullable(), last_error: z.string().nullable() })
      .describe("The last attempt to import. All null = no attempt is recorded."),
    exclusions: z
      .array(
        z.strictObject({
          kind: z.enum(["entry", "provider", "rule"]).describe("entry or provider: an override left it out, with its evidence. rule: a catalog-wide rule, an editorial choice of providers.dev, left out every entry it matches."),
          target: z.string().describe("The entry (provider/model), the provider id, or the rule id."),
          leaves_out: z.string().nullable().describe("What a rule leaves out, in words. Null for an entry or a provider."),
          reason: z.string(),
          date: z.string().nullable().describe("The day a rule was decided (YYYY-MM-DD). Null for an entry or a provider: its evidence carries the dates."),
          evidence: z.array(EvidenceSchema).describe("The sources for an entry or a provider. Empty for a rule: an editorial choice cites none."),
          entries: z.int().min(0).describe("How many entries it removed in this build."),
        }) satisfies z.ZodType<Exclusion>,
      )
      .describe("What is left out of the catalog: one item per excluded entry or provider, and one per catalog-wide rule, never a list of the entries a rule removed."),
    issues: z.array(issue).describe("Corrections and evaluations that no longer match an entry."),
    license: z.looseObject({
      data: z.string(),
      upstream: z.string(),
      notice: z.string(),
      pi: z.string().describe("Pi's catalog: its project, licence and copyright line. Since 1.2.0."),
      pi_notice: z.string().describe("Where the Pi block of an entry comes from, and that providers.dev is not affiliated with Pi. Since 1.2.0."),
    }),
    pi: z
      .strictObject({
        source: z.string().describe("The address Pi's catalog is imported from."),
        snapshot: z
          .strictObject({
            fetched_at: z.string().describe("When the Pi data of this dataset was imported."),
            checked_at: z.string().describe("When Pi last confirmed that it had not changed."),
            etag: z.string().nullable(),
            last_modified: z.string().nullable().describe("The Last-Modified of Pi's answer, as sent."),
            revision: z.string().nullable().describe("Pi's own revision of its catalog, as sent."),
            sha256: z.string(),
            providers: z.int().describe("Provider ids in Pi's catalog."),
            models: z.int().describe("Models in Pi's catalog."),
          })
          .nullable()
          .describe("The Pi import this dataset is built on. Null = it is built without Pi data: no entry has a Pi block."),
        sync: z
          .strictObject({ last_attempt_at: z.string().nullable(), last_attempt_ok: z.boolean().nullable(), last_error: z.string().nullable() })
          .describe("The last attempt to import Pi's catalog. All null = no attempt is recorded. A failed attempt leaves the snapshot above as it was. `sync` beside `upstream` speaks of models.dev and the evaluations only."),
        counts: z
          .strictObject({
            entries_with_block: z.int().describe("Entries with a Pi block."),
            left_out_models: z.int().describe("Pi models whose entry providers.dev leaves out (exclusions)."),
            unmatched_models: z.int().describe("Pi models that belong to no entry. Nothing of them is published."),
          })
          .describe("The three add up to snapshot.models."),
      })
      .describe("Pi's model catalog, the second imported source: where it came from, whether the last import worked, and how much of it is in this dataset. Since 1.2.0."),
    listings: z
      .strictObject({
        count: z.int().min(0).describe("Listings in this dataset."),
        models: z.int().min(0).describe("Models in them, all listings together."),
        by_basis: z
          .strictObject({ listed: z.int().min(0), "providers.dev": z.int().min(0), "models.dev": z.int().min(0), "pi.dev": z.int().min(0) })
          .describe("Listings by basis: the highest-ranked source that has a list for the provider."),
        source: z.string().describe("The address groundtruth's discovery file, listed.json, is fetched from."),
        fetched_at: z.string().nullable().describe("When the discovery file this dataset is built on was fetched. Null = there is none."),
        checked_at: z.string().nullable().describe("When it was last confirmed unchanged. Null = there is none."),
        listed_at: date.nullable().describe("The newest day a provider's list in that file was read. Null = there is none."),
        sync: z
          .strictObject({ last_attempt_at: z.string().nullable(), last_attempt_ok: z.boolean().nullable(), last_error: z.string().nullable() })
          .describe("The last attempt to fetch the discovery file. All null = none is recorded. A failed attempt keeps the last good file."),
      })
      .describe("The provider model lists (exposed via /api/v2/readings/{provider}) and the discovery file they read. Since 1.5.0."),
    provider_docs: z
      .array(
        z.strictObject({
          id: z.string().describe("The set's id, for example anthropic-docs."),
          name: z.string().describe("The set's name, as the website names the source provider-docs: for example Anthropic's documentation."),
          providers: z.array(z.string()).describe("The providers whose entries the set speaks for. Never a reseller."),
          pages: z
            .array(
              z.strictObject({
                url: HttpUrl.describe("The page, as evidence_url names it."),
                read: date.describe("The day a person read the page into the set."),
                confirmed: date.nullable().describe("The last day a check of the live page found it stating the set's values. Null = never checked."),
                status: z.enum(["confirmed", "differs", "unreadable", "unchecked"]).describe("What the last check of the live page found: confirmed (it states the set's values), differs (it states another value, which is then not published), unreadable (it could not be read without doubt), unchecked (no check has run)."),
              }),
            )
            .describe("The pages the set reads, each with its dates."),
        }),
      )
      .describe("Since 1.27.0. The sets of the providers' own documentation the source provider-docs reads (safe.<quantity>.sources): one item per set, every key always present. Empty = none."),
  })
  .describe("The dataset: its version, what it holds and where it comes from.");

export const BriefMetaSchema = z
  .strictObject({ dataset_version: z.string(), generated_at: z.string(), upstream_fetched_at: z.string() })
  .describe("Which dataset the answer is from.");

/** The envelope of every collection. */
export const pageOf = <T extends z.ZodType>(item: T) =>
  z.strictObject({
    meta: BriefMetaSchema,
    total: z.int().describe("How many items match."),
    limit: z.int(),
    offset: z.int(),
    next_offset: z.int().nullable().describe("The offset of the next page. Null on the last page."),
    data: z.array(item),
  });
/** The envelope of every single object. */
export const one = <T extends z.ZodType>(data: T) => z.strictObject({ meta: BriefMetaSchema, data });

export const ErrorSchema = z.strictObject({
  error: z.strictObject({
    code: z.string().describe("invalid_parameters, provider_not_found, entry_not_found, model_not_found, listing_not_found, run_not_found, scenario_not_found, method_not_allowed, not_found or snapshot_incomplete."),
    message: z.string(),
    details: json.optional(),
  }),
});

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

export const FacetsSchema = z.strictObject({
  providers: z.array(z.strictObject({ id: z.string(), name: z.string() })).describe("Provider options, ordered by name then id."),
  types: z.array(z.string()).describe("Known entry types, sorted alphabetically."),
  evidence_entries: z.int().min(0),
  subscription_providers: z.int().min(0),
}).describe("Catalog filter options and counts, calculated by the API.") satisfies z.ZodType<Facets>;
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
    rely_on_s: z.number().min(0).nullable().describe("The seconds to rely on: safe.cache_short.value or safe.cache_long.value by profile. 0 is a value. Null = unknown."),
    through: z.array(z.strictObject({ client: z.string().describe("A proxy client providers.dev measures with, as the measured items of cache_lifetime.lifetimes name it: agent+cliproxyapi is Pi with pi-provimux through Provimux."), rely_on_s: z.number().min(0).describe("The lowest lifetime_s of that client's measured items of the profile.") })).describe("R6: for a reader that is one of these clients, the seconds to rely on in place of rely_on_s. [] = no proxy client measured the profile."),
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

/** The named parts of the contract: the components of the OpenAPI document and the tables of the documentation. */
export const COMPONENTS = {
  Evidence: EvidenceSchema,
  Facets: FacetsSchema,
  PiProvider: PiProviderSchema,
  PiProviderAccess: PiProviderAccessSchema,
  Correction: CorrectionSchema,
  Documentation: DocumentationSchema,
  EntrySummary: EntrySummarySchema,
  Entry: EntrySchema,
  EntryExtension: EntryExtensionSchema,
  EntryCache: EntryCacheSchema,
  PiBlock: PiBlockSchema,
  PiCost: PiCostSchema,
  PiCostTier: PiCostTierSchema,
  PiDifference: PiDifferenceSchema,
  PiSummary: PiSummarySchema,
  PiValue: PiValueSchema,
  CacheDocumentation: CacheDocumentationSchema,
  CacheModeDocumentation: CacheModeDocumentationSchema,
  CacheRetention: CacheRetentionSchema,
  CacheLifetime: CacheLifetimeRecordSchema,
  SafeLifetime: SafeLifetimeSchema,
  CacheLifetimeItem: CacheLifetimeItemSchema,
  CacheResult: CacheResultSchema,
  CacheEvaluation: CacheEvaluationSchema,
  CacheFinding: CacheFindingSchema,
  CacheFindingRun: CacheFindingRunSchema,
  LifetimeProof: LifetimeProofSchema,
  EvaluationProof: EvaluationProofSchema,
  Capabilities: CapabilitiesSchema,
  DocumentedCache: DocumentedCacheSchema,
  Cost: CostSchema,
  TextPrice: TextPriceSchema,
  CachePrice: CachePriceSchema,
  PriceCondition: PriceConditionSchema,
  ApiEndpoint: ApiEndpointSchema,
  Condition: ConditionSchema,
  PolicyEvidence: PolicyEvidenceSchema,
  BillingUnit: BillingUnitSchema,
  PricingRule: PricingRuleSchema,
  Pricing: PricingSchema,
  PriceAtPublication: PriceAtPublicationSchema,
  RateInEffect: RateInEffectSchema,
  PriceChange: PriceChangeSchema,
  ServiceTierPrice: ServiceTierPriceSchema,
  RequestBinding: RequestBindingSchema,
  RequestSetting: RequestSettingSchema,
  RequestOption: RequestOptionSchema,
  RequestControl: RequestControlSchema,
  RequestControls: RequestControlsSchema,
  MeasuredLimit: MeasuredLimitSchema,
  SafeValues: SafeValuesSchema,
  SafeValue: SafeValueSchema,
  Effort: EffortSchema,
  EffortOfApi: EffortOfApiSchema,
  EffortFrom: EffortFromSchema,
  SourceValue: SourceValueSchema,
  SafePrice: SafePriceSchema,
  ApiTwin: ApiTwinSchema,
  ApiTwinUnknown: ApiTwinUnknownSchema,
  PriceStatement: PriceStatementSchema,
  CacheWriteLifetime: CacheWriteLifetimeSchema,
  PriceTier: PriceTierSchema,
  InputWindow: InputWindowSchema,
  InputWindowMeasurement: InputWindowMeasurementSchema,
  Provenance: ProvenanceSchema,
  ProviderSummary: ProviderSummarySchema,
  ProviderExtension: ProviderExtensionSchema,
  Provider: ProviderSchema,
  CanonicalModel: CanonicalModelSchema,
  CanonicalModelDetail: CanonicalModelDetailSchema,
  ModelInputWindowEnd: ModelInputWindowEndSchema,
  CacheEvaluationRecord: CacheEvaluationRecordSchema,
  LimitEvaluationRecord: LimitEvaluationRecordSchema,
  Meta: MetaSchema,
  Error: ErrorSchema,
  Listing: ListingSchema,
  ListingModel: ListingModelSchema,
  ListingReasoning: ListingReasoningSchema,
  ListingSources: ListingSourcesSchema,
  ListingReasoningSources: ListingReasoningSourcesSchema,
  ListingList: ListingListSchema,
  ListingLists: ListingListsSchema,
  WorkdayBenchmark: WorkdayBenchmarkSchema,
  WorkdayRun: WorkdayRunSchema,
  WorkdayScenario: WorkdayScenarioSchema,
  ProviderReadings: ProviderReadingsSchema,
  Reading: ReadingSchema,
  ReadingLimit: ReadingLimitSchema,
  ReadingLifetime: ReadingLifetimeSchema,
  PricePeriod: PricePeriodSchema,
  PriceRow: PriceRowSchema,
} as const;
