import { z } from "zod";
import { HttpUrl } from "../http-url.ts";
import type { CacheEvaluation, CacheFinding, EvaluationProof, CacheFindingRun, CacheLifetimeItem, CacheLifetimeRecord, CacheResult, EntryCache, LifetimeProof, SafeLifetime } from "../cache.ts";
import { CacheDocumentationSchema, CacheRetentionSchema, RetentionProfileSchema } from "../cache-contract.ts";
import { date, json, clientKind, chosen } from "./common.ts";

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
    counts: z.boolean().describe("Since 1.15.0. The evaluation gives a lifetime, 0 included, by the counting rules of the results repository (counting_rules of /api/v3/meta). false: it is held back, and why_not says why."),
    lifetime_s: z.int().min(0).nullable().describe("Since 1.15.0. Its own lifetime in seconds, the strict one: the oldest age up to which every check hit, from the immediate re-send on; an age with fewer than min_samples on-time checks, all served from the cache, neither holds nor ends it. 0 = a check missed at once or at the youngest age that holds. Null exactly when counts is false. The entry's measured lifetime is not this: it is pooled over the evaluations that count (measured_s of cache_lifetime)."),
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
export const safeSource = z.enum(["providers.dev", "provider-docs", "models.dev", "pi.dev", "litellm"]);

export const CacheLifetimeItemSchema = z
  .strictObject({
    retention_profile: RetentionProfileSchema.describe("Documented: short for the shortest lifetime the entry documents, long for every other. Measured: the profile of its evaluations."),
    basis: z.enum(["measured", "documented"]).describe("documented = a lifetime the source documents. measured = what the evaluations of one client with one retention setting showed. Says which of the keys below apply."),
    source: lifetimeSource.describe("Documented: models.dev, or providers.dev where the lifetime is a providers.dev correction or the entry is one providers.dev added. Measured: always providers.dev."),
    date: date.nullable().describe("Documented: models.dev's last-changed date for this entry, the newest evidence date for providers.dev. Measured: the newest of its evaluations. Null = the source has no date."),
    lifetime_s: z.int().min(0).describe("Documented: the lifetime in whole seconds; 0 only on the item that says the entry does not cache. A documented text that is not a whole number of seconds above 0 is no item. Measured: the oldest tested age through which every check of every one of its evaluations hit; 0 = no such age. This client's own lifetime, shown beside the measured value, which is pooled (measured_s of the profile)."),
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
    tested_from_s: z.int().min(0).nullable().describe("Measured: the youngest timed age any of its evaluations checked; no younger age was checked. Null = none made a timed check, and on a documented item."),
    first_miss_s: z.int().min(0).nullable().describe("Measured: the youngest age at which any of its evaluations had a check that missed; 0 = the immediate re-send. One miss ends this item's own lifetime_s, not the pooled one. Null = no miss, and on a documented item."),
    results: z.array(CacheResultSchema).nullable().describe("Measured: the results of its evaluations added up by exact age, the control first. lifetime_s is read from each evaluation on its own and the lowest taken, so on an item of several evaluations it can be below what these sums show. Null on a documented item."),
    client_kind: clientKind.describe("Measured: the kind of its client (direct, own_client, proxy). Null on a documented item, and for a client with no kind. Since 1.4.0."),
    chosen,
  })
  .describe("One lifetime of an entry: documented by a source, or measured for one client with one retention setting. One shape for both; the keys of the other kind are null, 0 or empty.") satisfies z.ZodType<CacheLifetimeItem>;

export const SafeLifetimeSchema = z
  .strictObject({
    safe_s: z.int().min(0).nullable().describe("Seconds a cached prompt can be relied on: the safe value of the profile, the same as safe.cache_short.value or safe.cache_long.value of the entry. It is the value of the first source that states one, in the order measured (the pooled lifetime, measured_s), providers.dev, provider-docs (since 1.27.0), models.dev, pi.dev. A measured value is the safe value also where it is above or below what a source documents. 0 = no cache to rely on. Null = not known. Since 1.4.0 the rule of safe (see the guide, Safe values); before, the documented lifetime unless an evaluation contradicted it."),
    basis: z.enum(["measured", "documented", "none"]).describe("measured: safe_s is measured (safe's source is measured). documented: a source states it (providers.dev, provider-docs since 1.27.0, models.dev or, since 1.4.0, pi.dev; source says which). none: exactly when safe_s is null."),
    source: safeSource.nullable().describe("Who the value is from: providers.dev where it is measured or providers.dev's own; provider-docs (since 1.27.0) where the entry's own provider's documentation states it; models.dev; pi.dev (since 1.4.0) where no other source states one. Null with none."),
    date: date.nullable().describe("The date of safe's statement: of the newest evaluation pooled into a measured value, of the evidence for providers.dev, the day the page was read for provider-docs (since 1.27.0), or when this entry's models.dev or Pi record last changed. Null with none, and where the source has no date."),
    documented_s: z.int().min(0).nullable().describe("The documented lifetime of the profile: the lowest lifetime_s of its documented items. 0 = the provider documents that it does not cache. Null = none is documented."),
    measured_s: z.int().min(0).nullable().describe("The measured lifetime of the profile, pooled: the evaluations of the kind of client that counts on the entry (on an API-key entry direct; on a login own_client, direct and proxy alike) are pooled by request, their checks added up by age, and each pool's lifetime is the oldest age at which at least 80 % of its checks hit, the rate fitted never to rise with age, with at least 2 checks there (6 past 30 minutes where the documented lifetime does not cover it and a check already missed at it or a younger age) and at least 80 % of the checks up to it hit; the lowest pool's lifetime is this value. A run a newer one replaces leaves the pool, and once a run from 22 November 2026 on with a prompt of 12,000 tokens or more exists, so do runs with a prompt under 10,000 tokens and gateway runs from before 22 November 2026. 0 = no pooled age holds. Null = no evaluation of a kind that counts measured it. Since 1.4.0 over the kind that counts only; before, over every client."),
    documented_status: z.enum(["contradicted", "not_contradicted"]).nullable().describe("Whether the measurement that counts contradicts the documented lifetime, where a lifetime above 0 is documented and one is measured by a kind that counts. contradicted: the pooled lifetime is above documented_s (documented_s below measured_s), or documented_s reaches the youngest pooled age above measured_s, which the pool does not hold. not_contradicted: neither; that is not the same as confirmed. It no longer says which of the two is the safe value. Null: nothing documented, nothing measured by a kind that counts, or documented_s 0."),
    clients: z.int().min(0).describe("How many clients the pool measured_s rests on holds. 0 = none."),
    evaluations: z.int().min(0).describe("How many evaluations that pool holds. 0 = none."),
    checks: z.int().min(0).describe("Re-sends made in them, the control included: the pooled checks at every age."),
    hits: z.int().min(0).describe("How many of those were served from the cache."),
    checks_inside: z.int().min(0).nullable().describe("Of the pooled checks, those at an age up to and including documented_s, the control included. Null where the profile is not both documented and measured by a kind that counts."),
    hits_inside: z.int().min(0).nullable().describe("How many of checks_inside were served from the cache. Null with checks_inside."),
    tested_from_s: z.int().min(0).nullable().describe("The youngest age, after the control, that the pool checked. No age below it was checked. Null = not measured, or no timed check was made."),
    first_miss_s: z.int().min(0).nullable().describe("The youngest age at which a pooled check missed. 0 = the immediate re-send missed. One miss does not end the pooled lifetime: it holds where 80 % of the checks hit. Null = not measured, or no check missed."),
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
