# The providers.dev client contract

**Proposed for coordinated release.** A reading answers three questions about a specific route and request. What can this model accept? Which price applies, and is it a charge or an API-equivalent valuation? How long can this client rely on the cache? The site resolves source precedence, aliases, limits, rate arithmetic and control bindings once per publication. Readers supply facts about the request they actually send. The same bytes drive cost estimates, registration, cache warming and measurement planning.

The baseline is site `21b0c0d5648f1745090b1ba52f82168223eba28a`, dataset `e055e6d6ed7313ee`. The URLs stay under `/api/v1`. The clean contract has its own major version, `2`. Release the site, Provimux, both Pi extensions and groundtruth against it together. The list projection averages 523 bytes per model. The projected default GPT‑6.2 Astra response is 7.8 KB, down from 66.8 KB. The open data decision concerns 45 subscription entries without an established API-equivalent price.

## Wire resources

All sizes below are uncompressed UTF-8 bytes. Data is JSON. The following Zod 4 definitions specify both the JSON objects and their TypeScript types (`z.infer<typeof Schema>`). Code blocks in the schema sections form one module. Names imported from the pinned contract denote those exact component shapes. Objects are closed, arrays preserve order, and missing nullable fields are invalid unless marked optional. `null` means unknown. A numeric zero requires a source that actually states zero. A known empty set is `[]`.

| GET under `/api/v1` | Successful body | Selection |
|---|---|---|
| `/entries` | `Page(EntrySummary)` | Existing `query.ts` filters, ordering and tie-breaks. `limit` defaults to 50, maximum 200. `offset` starts at 0. |
| `/providers/{provider}` | `One(ProviderDetail)` | Header and all slim summaries, ordered by name then model ID. No `view` switch. |
| `/entries/{provider}/{model}` | `One(Entry)` | `data` is the entry. Split the provider at the first slash. Decode model segments once and retain embedded slashes. |
| `/readings/{provider}` | `One(ProviderReadings)` | Whole provider, including listing-only models. One asset, one GET, zero paging or per-model requests. |
| `/meta` | `Meta` | Direct object. The directory discovers reading files, including providers with only a listing. It contains no model values. |
| `/openapi.json` | OpenAPI 3.1 document | Direct object. Root `externalDocs.url` points to `https://providers.dev/api/v1/docs/api`. |

Only entry detail accepts `expand`. Omit it for core fields. Accept one comma-separated list from `{evidence,evaluations}`, in either order. Reject repeated parameter names, empty items, duplicate items, unknown names and invalid query parameters with `400 invalid_parameters`. An unrequested property is absent. A requested property is present even when its arrays are empty. Both expansions come from the same publication as the core. Keep the existing `ErrorSchema` for 400, 404, 405 and 503. Distinguish an unknown identifier (404) from a missing asset of a known snapshot (503). List `total` counts all matches before paging. HEAD, conditional GET and 304 use the GET representation's headers. Canonicalize the expansion set in the ETag input, which includes contract revision, dataset, generation, path, filters and page. Two different expansions cannot share a validator.

```ts
import { z } from 'zod'
import { MetaSchema as OldMeta, EvidenceSchema, ProvenanceSchema, CacheEvaluationSchema,
  MeasuredLimitSchema, ListingModelSchema, PiValueSchema, SourceValueSchema,
  PriceStatementSchema } from './contract.ts'

const O = z.strictObject, S = z.string().min(1), N = z.int().nonnegative()
const Money = z.number().nonnegative().nullable(), Num = N.nullable()
const Day = z.iso.date(), Instant = z.iso.datetime(), Str = S.nullable()
const Provider = z.string().regex(/^[a-z0-9][a-z0-9._-]*$/)
const Ref = z.string().regex(/^[a-z0-9][a-z0-9._-]*\/.+$/)
const Snapshot = O({ contract_version: z.literal(2), dataset_version: S, generated_at: Instant })
const One = <T extends z.ZodType>(data: T) => O({ meta: Snapshot, data })
const Page = <T extends z.ZodType>(row: T) => O({ meta: Snapshot, total: N,
  limit: z.int().min(1).max(200), offset: N, next_offset: Num, data: z.array(row) })
const Access = z.enum(['api','subscription']).nullable()
const Basis = z.enum(['per_use','reference']).nullable()
const Quantity = z.enum(['input_window','max_output','cache_short','cache_long','price'])
const Flags = { source_conflicts: z.array(Quantity), client_drift: z.array(Quantity) }
const TokenLimit = z.int().positive().nullable()
const Limits = O({ context: TokenLimit, input_cap: TokenLimit, input_window: TokenLimit, max_output: TokenLimit })
const Identity = { provider: Provider, model: S, name: S, canonical_id: Str, type: Str,
  release_date: Str, access: Access }
const Badge = z.enum(['yes','no','unknown'])
const EntrySummary = O({ ...Identity, family: Str, status: Str, origin: z.enum(['upstream','modified','added']),
  limits: Limits, cache: Badge, recommended_api: Str, price: O({ input: Money, output: Money,
    basis: Basis, conditional: z.boolean() }), evaluation_count: N, verified: Day.nullable(), ...Flags })
const ProviderHeader = O({ id: Provider, name: S, doc: Str, access: Access, entry_count: N })
const ProviderDetail = O({ provider: ProviderHeader, entries: z.array(EntrySummary) })
const PiWay = O({ pi_provider: S, api_key: z.array(Provider).nullable(), login: z.array(Provider).nullable() })
const Directory = O({ providers: z.array(Provider), pi_routes: z.array(PiWay) })
const Meta = O({ ...OldMeta.omit({ api_version:true, upstream_schema:true, dataset_version:true,
  generated_at:true }).shape, ...Snapshot.shape, directory: Directory })
type SummaryJSON = z.infer<typeof EntrySummary>
```

`limits.context` is the declared combined context, `input_cap` the declared input-only cap, `input_window` the safe usable input and `max_output` the safe maximum response. Never subtract output from input a second time. Missing values stay null. Summary `price` previews standard synchronous text, at publication, base context (zero input tokens), ordinary global/default endpoint, with the documented default cache setting. Use the reference valuation for included quota. If the applicable preview cannot be established, the affected fields are null. `conditional` is true if the billing basis or any price depends on a request fact. The summary contains no rules, histograms, proofs or source histories. `evaluation_count` counts cache and limit runs. Detail and readings each expose the underlying values once. They do not embed this preview.

`Meta` keeps the pinned counts, source sync status, measurement and listing metadata, counting rules, issues, exclusions and licensing. `upstream.schema` is the sole upstream schema label. `generated_at` and `dataset_version` occur once in this response. In other data responses they live only in `meta`. `directory.providers` is the sorted union of catalog and listing provider IDs. For a Pi provider, null means the sign-in method does not exist and `[]` means it exists but has no known mapping. The directory permits provider-level fetches even when Pi and site IDs differ. It can be cached or distributed with the same snapshot. `/readings/{provider}` alone supplies every model-level decision.

## Rules and request facts

A rule is a conjunction of equality tests, an exclusive lower token bound and optional time bounds. An array is an ordered decision table. Use multiple rows for alternatives. There is no expression interpreter, numeric multiplier on the wire, heuristic specificity score or client-side merge of two prices.

```ts
const DateRange = O({ from: Day.nullable(), until: Day.nullable() })
const UtcWindow = O({ days: z.array(z.int().min(1).max(7)).nonempty(),
  start: z.int().min(0).max(1439), end: z.int().min(1).max(1440) })
const When = O({ billing_mode: S.optional(), api: S.optional(), service_tier: S.optional(),
  batch: z.boolean().optional(), context_tokens_gt: N.optional(), region: S.optional(),
  cache_hint: S.optional(), cache_mode: z.enum(['implicit','explicit']).optional(),
  caching: S.optional(), request_class: z.enum(['claude_main','claude_helper','claude_other']).optional(),
  utc_window: UtcWindow.optional(), date_range: DateRange.optional() })
const Table = <T extends z.ZodType>(value: T) => z.array(O({ when: When, value }))
type Predicate = z.infer<typeof When>
const Facts = O({ ...When.pick({ billing_mode:true, api:true, service_tier:true, batch:true,
  region:true, cache_hint:true, cache_mode:true, caching:true, request_class:true }).shape,
  input_tokens: N.optional(), at: Instant.optional() })
type RequestFacts = z.infer<typeof Facts>
```

| Fact | Meaning and normalization |
|---|---|
| `billing_mode` | Provider's active account mode at dispatch. Claude `included` and `usage_credits` are distinct. A login alone cannot identify it. A newly documented mode needs only another string and row. |
| `api` | Actual upstream format, e.g. `responses`, `messages`, `chat-completions`. A configured front-door protocol can differ. `recommended_api` is only a choice for a new request. |
| `context_tokens_gt` | Compare the total input to the whole request, including cache reads and writes exactly once. Use `>` in tokens. At equality the lower bracket applies. Do not compare context capacity, output tokens or uncached input alone. |
| `service_tier`, `batch` | Actual wire tier, `standard` for confirmed ordinary service. A UI label such as Fast maps to the route's supported wire tier. `batch` is independently true for a batch job, false for synchronous execution. A discounted batch job is not a request with `service_tier:"batch"`. |
| `region` | Effective billing scope from the endpoint/profile or a documented data-residency setting. E.g. `global`/`regional` for Vertex Fable, `us` for Anthropic US-only inference. Give a named region its own value where the price schedule distinguishes it. Machine locale supplies no region fact. |
| `cache_mode`, `cache_hint` | Mechanism actually used, and effective request selection (e.g. `1h`, `12h`, `24h`, `in_memory`). Reserved `none` = inspected wire request omitted the TTL. `client_default` = a known unmodified documented client default before serialization. An unknown final payload has neither fact. A known explicit marker can select explicit pricing even when it omits TTL. |
| `caching` | Exact value of the top-level request-body member `/caching`. Use `none` for confirmed absence. Inspecting only SDK options is insufficient. Vercel's `/providerOptions/gateway/caching` never satisfies `caching:"auto"`. |
| `request_class` | Only for a known Claude Code default. Distinguish main conversation, provider-controlled helper and other/subagent. An observed explicit TTL takes precedence over a client default. A generic Messages client gets no Claude Code default. |
| `utc_window`, `date_range` | Both read the supplied instant in UTC. ISO weekday is Mon=1 through Sun=7. Minute range is `[start,end)`. Split a midnight crossing into two rows, advancing weekdays on the second. UTC dates use `[from,until)`, either end may be open. Both null, empty ranges and repeated weekdays are invalid. No device clock in the evaluator. |

Normalize explicit nulls to absent keys at the adapter boundary, then validate the partial object against `Facts`. `at` is an RFC 3339 UTC instant ending in Z. Missing/null means unknown, while `none`, `false` and 0 are observable values. Invalid fact types yield unknown for that fact. The site validates all tables before publication. Keys, strings and comparisons are case-sensitive, with no coercion. No rule refers to an arbitrary JSON path. Client-local adapters inspect the final body/account once to produce these facts. Store them with a completed turn and the snapshot used for its valuation.

**Selection.** Walk in wire order. A known-false conjunct excludes the whole row even when another conjunct is unknown. A possible earlier match with missing inputs blocks a later result unless *all* still-possible first matches give the same value. Compare JSON structurally (object key order is immaterial, array order matters). Null/no matching row is an outcome. This preserves unconditional data with incomplete inputs without guessing a cheaper price or a longer TTL. A table may end with `{}` only for a documented catch-all. Identical predicates in one table are a build error, unconditional rows must be last. Overlapping rows require a build fixture showing the winner. The client never reorders them.

```text
match(when, facts):
    uncertain = false
    for key, test in when:
        if key == 'context_tokens_gt':
            v = facts.input_tokens
            ok = UNKNOWN if missing(v) else v > test
        else if key == 'utc_window' or key == 'date_range':
            t = facts.at
            if missing(t): ok = UNKNOWN
            else if key == 'utc_window':
                ok = weekdayUTC(t) in test.days and test.start <= minuteUTC(t) < test.end
            else:
                d = dateUTC(t)
                ok = (test.from is null or test.from <= d) and (test.until is null or d < test.until)
        else:
            v = facts[key]
            ok = UNKNOWN if missing(v) else v == test
        if ok == false: return FALSE
        if ok == UNKNOWN: uncertain = true
    return UNKNOWN if uncertain else TRUE

select(table, facts, project = identity):
    possible = empty set of structural JSON values
    for row in table:
        m = match(row.when, facts)
        if m == FALSE: continue
        add project(row.value) to possible
        if size(possible) > 1: return null
        if m == TRUE: return sole value in possible
    add null to possible                    # falling off the table
    return sole value if size(possible) == 1 else null
```

Use a scalar projection of the selected card for each displayed price, so an indeterminate write does not hide known input/output. For fully known inputs every field comes from the same first matching card. The site compiles a documented factor or separate tariff into absolute rates for its actual intersections (tier × size × region × date where applicable). Emit exceptions before a more general row, then coalesce identical outcomes. Distinct supported tiers with unpublished rates get null. Guard standard and other *known* tiers explicitly wherever an unrecognized tier would otherwise fall through to a price. Apply the same discipline to billing modes and regions. For unsupported or unresolved source conditions, publish null for the affected meter/scope and retain the evidence. Never discard a condition and publish its result unconditionally.

## Shared entry and reading schemas

```ts
const Source = z.enum(['measured','providers.dev','provider-docs','models.dev','pi.dev','listing'])
const Stamp = O({ source: Source.nullable(), date: Day.nullable() })
const LimitNote = Stamp.extend({ at_least: z.boolean(), reason: Str })
const LimitNotes = O({ input_window: LimitNote, max_output: LimitNote })
const Card = O({ input: Money, output: Money, cache_read: Money, cache_write: z.record(S, Money) })
const Meter = O({ meter: S, currency: Str, unit: Str, per: z.number().positive().nullable(),
  rates: Table(Money) })
const Rates = O({ text: Table(Card.nullable()), other: z.array(Meter) })
const Reference = z.union([
  O({ ref: Ref, rates: Rates.optional() }),
  O({ ref: z.null(), reason: z.enum(['not_listed','no_api_model','not_established','unpriced']) })
])
const Pricing = O({ rates: Rates, billing: Table(Basis), reference: Reference.nullable(),
  stamp: Stamp, conditions: z.array(S) })
const Status = z.enum(['contradicted','not_contradicted','unavailable']).nullable()
const Standing = z.enum(['agrees','differs','only','not_compared','silent']).nullable()
const Comparison = O({ documented: Num, status: Status, pi: Num, pi_standing: Standing })
const Check = O({ client: S, label: Str, kind: z.enum(['proxy','direct','own_client']).nullable(),
  date: Day.nullable(), seconds: N, counts: z.boolean(), checks: N, hits: N, first_miss_s: Num,
  asked: O({ parameter: S, value: S }).nullable() })
const Profile = O({ retention_s: Num, rely_on_s: Num, evaluation_count: N, stamp: Stamp,
  documented: Comparison, measured_with: z.array(O({ client:S, label:Str,
    kind:z.enum(['proxy','direct','own_client']).nullable() })), through: z.record(S, N), checks: z.array(Check) })
const Cache = O({ support: Badge, short_profile: Str, long_profile: Str, profiles: z.record(S, Profile), regimes: Table(Str) })
const Mode = O({ supported: z.boolean().nullable(), min_tokens: Num, max_breakpoints: Num,
  targets: z.array(S).nullable() })
const Api = O({ effort_default: Str, effort_updates: z.boolean().nullable(), effort_levels: z.array(S).nullable(),
  cache: O({ implicit: Mode, explicit: Mode }) })
const Setting = O({ location: z.enum(['header','body','query']), path: S,
  scope: z.enum(['request','content_block']), value: z.json() })
const Option = O({ value: S, when: When, settings: z.array(Setting), profile: Str })
const Control = O({ support: z.enum(['supported','unsupported','unknown']), default: Table(Str),
  options: z.array(Option).nullable() })
const Controls = O({ 'cache.retention': Control, service_tier: Control })
const Model = O({ ...Identity, family: Str, limits: Limits, limit_notes: LimitNotes,
  modalities: O({ input: z.array(S).nullable(), output: z.array(S).nullable() }),
  recommended_api: Str, apis: z.record(S, Api), controls: Controls, pricing: Pricing, cache: Cache, ...Flags })
const Evidence = O({ sources: z.array(O({ path:z.string(), when:When, citations:z.array(EvidenceSchema) })), changes: z.array(ProvenanceSchema),
  statements: z.array(O({ quantity: Quantity, when: When, statement: z.union([SourceValueSchema, PriceStatementSchema]) })),
  pi_values: z.array(PiValueSchema) })
const Evaluations = O({ cache: z.array(CacheEvaluationSchema), limits: z.array(MeasuredLimitSchema) })
const Entry = Model.extend({ description: Str, status: Str, origin: EntrySummary.shape.origin,
  verified: Day.nullable(), evaluation_count: N, evidence: Evidence.optional(), evaluations: Evaluations.optional() })
const Offer = ListingModelSchema.pick({ id:true, name:true, owner:true, canonical:true, released:true,
  context_window:true, max_input:true, max_output:true, aliases:true, variants:true, input_modalities:true,
  output_modalities:true, reasoning:true, web_search:true, plans:true, hidden:true, removed_on:true }).extend({ position:N })
const Pair = O({ provider: S, sign_in: z.enum(['api_key','login']), model: S })
const Reading = Model.extend({ entry: z.boolean(), offers: z.array(Offer), pi: z.array(Pair),
  comparison: O({ input_window: Comparison, max_output: Comparison }) })
const ProviderReadings = O({ provider: Provider, listing: O({ basis:S, listed_at:Day.nullable() }).nullable(),
  readings: z.array(Reading) })
type EntryJSON = z.infer<typeof Entry>
type ReadingJSON = z.infer<typeof ProviderReadings>
```

**Price and charge.** `pricing.rates.text` prices the four text meters in USD per million tokens. A card is complete for its scope. Null means missing price, including in an explicitly withheld row. `cache_write` maps a *selected cache profile ID* to its rate. `"*"` is legal only for a documented unkeyed write rate. Look up the selected ID, then `"*"` if the ID has no key. An explicit null is decisive. A request whose final retention may have been rewritten (`adds:null`) has unknown write price and lifetime. `rates.other` preserves the non-text, storage, reasoning and tool meters in their native currency, unit and scale (e.g. `web_search`, `USD`, `search`, `1000`). Never scale a search fee by a token multiplier. Unknown scale or currency cannot yield a money estimate. `conditions` contains short source qualifications such as a promotion with no priced successor. All computable conditions live in tables. For a known condition with an independently stated tariff (for example Batch), prefer the provider’s exact published amount over a derived multiplier. Preserve null meters in partial published tariffs unless the same source explicitly includes them in its multiplier. A request dated before the held snapshot's `generated_at` has no historical price in that snapshot. For savings on prior turns use the readings held at dispatch or the recorded resolved card.

`billing` selects `reference` (included use valued at API rates) or `per_use` (tokens billed by the provider). Unknown charging status permits a known valuation, but no claim about the invoice. The chargeable amount for included quota is outside this token schedule. Do not write `$0/$0` to a client's cost record. The reference object gives the API entry used to value a subscription. Build from the same publication, resolve the whole tariff with units, size, tier, time and cache-write distinctions, and materialize it on the login. A client never fetches the twin. Restrict tariff choices to what the login can actually request. The login keeps its own limits, cache behavior, APIs and control settings. An inherited tariff supplies none of those.

For a subscription using the API schedule for both valuation and credits, `reference:{"ref":"…"}` means the rates are already in `pricing.rates`. For a metered login with its own tariff, `pricing.rates` contains that tariff, `billing` is `per_use`, and `reference.rates` holds the independent API-equivalent tariff if it differs. Savings on charges use the metered schedule. An explicitly labelled API-equivalent comparison uses the reference schedule. For a direct API entry `reference:null`. For every subscription entry `reference` is required and non-null. Build validation rejects missing references, cycles, a different canonical model and fabricated zero prices. A resolved non-text model carries its native reference meters even when text input/output are null.

At the pin, 303 subscription-access entries comprise 219 reference, 39 own `per_use` (36 Devin, 3 Copilot) and 45 with no established API price. Resolve the 45 against documented equivalents before cutover. Some cannot have a static twin, e.g. Step Plan's `step-router-v1`, which chooses the model each turn. The proposed explicit `{ "ref":null, "reason":"no_api_model" }` records that fact, with unknown numeric rates until an answer names a priced entry. A genuinely free *metered* SKU may have a documented zero. It must never become the reference for an unrelated subscription. The release report must enumerate unresolved refs and their evidence. If numeric rates on every subscription are a release condition, their evidence or the owner's decision on excluding unpriceable models is a prerequisite.

**Cache.** `cache.regimes` selects one opaque profile ID scoped to this entry. `profiles[id].retention_s` is the nominal lifetime, `rely_on_s` the safe value for this route. Apply `through[actual_client]` when present, including zero, otherwise use `rely_on_s`. Compute the lowest counted measurement per client/profile at build time (newest date on equal values). A probe is never evidence for a different client. `checks` are compact summaries per measured proxy run used for provenance displays, with no age buckets or proof bodies. `measured_with` retains the IDs, labels and kinds of the clients behind the safe value. `evaluation_count` includes all runs for the profile, including direct runs with no proxy check. `short_profile` and `long_profile` point to the source's named reporting profiles, including Pi-only observations. Null means none is known. Only `regimes` chooses a request's actual profile. `documented` separates a quoted TTL and its standing from a reached TTL. A profile can have a known write price with unknown elapsed seconds. If no profile matches, no TTL or keyed write price can be asserted. `support` describes the entry overall. Per-format mode support, minimum cacheable prefix, explicit targets and breakpoint maximum live in `apis[format].cache`. Emit a condition on `api` for a profile that only one format supports. `false` (unsupported) takes precedence over any entry-wide capability. Empty `apis` means no format was established.

**Effort and controls.** Enumerate *every* format in the entry, even when it overrides nothing. For each field use a supported API-specific statement first, then an applicable entry-wide statement, else null. Keep the existing default-effort source restrictions in `effort.ts` (the provider's own documentation, an evidenced correction or supported first-party import). A single established format receives its entry's supported levels and update flag. `recommended_api` is an actual map key, null if ambiguous, or the sole format when there is exactly one. Unknown requested format yields unknown format-specific capabilities. `effort_levels:[]` means explicitly unsupported. There is no global effort switch. An offer's source-declared *listing* reasoning budget remains available even when its transport is unknown.

`controls` gives the provider's wire choices. `options:null` means no accepted choices stated, `[]` means none accepted. Multiple options can encode the same value on different APIs. `when` on an option expresses prerequisites *before writing*. All `settings` are sent together. A body path is a JSON Pointer relative to its specified scope, a header/query path is the literal field name. No confirmed encoding means `settings:[]` and no automatic write. `profile` links a retention option to its nominal profile, null for a service tier. `default` uses the same table and describes a known default selection. Write options only on an established API/scope when every prerequisite is true. For OpenAI, a breakpoint's explicit TTL overrides the request-level TTL for that breakpoint. Evaluate per written bucket when a request mixes lifetimes. After all gateway additions and user rewrites, evaluate cache and rates against the actual wire facts. An accepted control, an observed capability and a priced service are distinct facts.

**Listings and planning.** Preserve one reading per entry plus one per listing ID with no entry. Attach *all* listing rows reaching a reading (exact entry link first, exact ID second), retaining each row's original ID and zero-based vendor order in `offers[].position`. The `(provider,position)` pairs reconstruct the offered list exactly, including listings with no models. Entry-only rows have empty `offers`. Listing-only rows set `entry:false`, use listing facts, and give unknown prices, unasserted controls and empty API map unless the listing establishes a format. Pi lookup is exact on `(pi.provider,sign_in,model)` within directory candidates, including aliases and competing providers. Preserve the existing `readings.ts:addPi` rule that entries outrank listing-only hits. A display alias or variant is never sufficient evidence of a billed identity. A reading's ref is `provider + '/' + model`.

Choose `limits.input_window` from the existing safe resolver, then listing `max_input`, then listing `context_window`. Choose `max_output` from safe then listing. Keep the winning source, date, lower-bound flag and withheld reason in `limit_notes`. The output comparison uses `status:"unavailable"` when the source supplies no output verdict. A null status means the comparison exists but has no conclusion. The limits inside `offers` are the provider's own advertised registry fields, used when serving that listing verbatim. `comparison` preserves the planner's documented value/status and the paired Pi value/standing, including silence, `only` and `not_compared`. A safe measured lower bound alone cannot answer whether a lab published a value. Include source links/correction history in expanded evidence, and raw run results and proofs only in expanded evaluations. For the evidence expansion use the existing limit/price source-statement components. `quantity` and the exact predicate identify the comparison. Group original citations for pricing, controls and capabilities by canonical JSON Pointer and predicate in `evidence.sources`. Preserve quote, URL and date. Use the root pointer (empty string) for entry-wide citations.

## Worked requests

The JSON below gives actual wire subtrees or fixture vectors. In the vectors `expect` is a projection for inspection. Prices are `[input,output,cache_read,selected_write]` in USD/MTok. Unless a case overrides them, the request facts are `at=2026-12-05T12:00:00Z`, `region=global`, `service_tier=standard`, `batch=false`, `input_tokens=1000`, `cache_hint=none`, no gateway rewrite, no proxy-specific observation. Each example uses its named entry only. The site should ship the complete readings and explicit facts in `examples.json`.

### Claude subscription and paid usage credits

For `claude-subscription/claude-fable-5-2`, this is the complete `pricing.billing` table. The schedule for both modes is materialized from `anthropic/claude-fable-5-2`.

```json
[{"when":{"billing_mode":"included"},"value":"reference"},
 {"when":{"billing_mode":"usage_credits"},"value":"per_use"}]
```

The Messages cache table below is in wire order. `client_default` means a known client/version using its documented defaults, with no user override. If an inspected final cache-control block omits TTL, it selects five minutes even on a subscription. An announced gateway addition of `1h` selects the explicit row. A response's reported write buckets price that answer only.

```json
[{"when":{"api":"messages","cache_hint":"1h"},"value":"1h"},
 {"when":{"api":"messages","cache_hint":"5m"},"value":"5m"},
 {"when":{"api":"messages","cache_hint":"none"},"value":"5m"},
 {"when":{"api":"messages","cache_hint":"client_default","billing_mode":"included","request_class":"claude_main"},"value":"1h"},
 {"when":{"api":"messages","cache_hint":"client_default","billing_mode":"included","request_class":"claude_helper"},"value":"1h"},
 {"when":{"api":"messages","cache_hint":"client_default","billing_mode":"included","request_class":"claude_other"},"value":"5m"},
 {"when":{"api":"messages","cache_hint":"client_default","billing_mode":"usage_credits"},"value":"5m"}]
```

```json
[{"facts":{"api":"messages","request_class":"claude_main","cache_hint":"client_default","billing_mode":"included"},"expect":{"billing":"reference","price":[8,40,0.2,16],"retention_s":3600,"rely_on_s":3600}},
 {"facts":{"api":"messages","request_class":"claude_main","cache_hint":"client_default","billing_mode":"usage_credits"},"expect":{"billing":"per_use","price":[8,40,0.2,10],"retention_s":300,"rely_on_s":300}},
 {"facts":{"api":"messages","request_class":"claude_main","cache_hint":"client_default","billing_mode":null},"expect":{"billing":null,"price":[8,40,0.2,null],"rely_on_s":null}}]
```

On the selected hour profile, `through["agent+cliproxyapi"]` at the pin is 3,300 seconds. A nominal 3,600-second setting and this measured lifetime serve different purposes. A Pro Fable request known to require credits selects `usage_credits`. An account that later returns to included quota supplies the new mode at dispatch. [Pinned Claude subscription policy](../../data/authored/overrides/claude-subscription.yaml)

### OpenAI context size, speed, batch and retention

`openai/gpt-6.2-astra` exposes `responses` and `chat-completions`, recommends `responses`, and has `effort_updates` true/false respectively. Both defaults are null. Both formats inherit the supported levels `low,medium,high,xhigh,max`. A sole `responses` format on `openai-codex/gpt-6-astra` gets `effort_updates:true` even though the old `effort.apis` array was empty. These rules settle the contradictory top-level cases without teaching consumers exceptions.

Actual `rates.text` rows below show the global synchronous Priority intersection. Emit the upper bracket first. The ordinary service rows use the same structure with `service_tier:"standard"`. There are separate rows for batch, regional pricing and the dated UltraFast price. The `12h` option is enabled only on Responses and sends `/prompt_cache_options/ttl` at request scope. The `30m` default needs no request setting. A priced 12-hour write alone never enables the option on Chat Completions.

```json
[{"when":{"service_tier":"priority","batch":false,"region":"global","context_tokens_gt":272000},"value":{"input":32,"output":120,"cache_read":1.6,"cache_write":{"30m":40,"12h":80}}},
 {"when":{"service_tier":"priority","batch":false,"region":"global"},"value":{"input":16,"output":80,"cache_read":0.8,"cache_write":{"30m":20,"12h":40}}}]
```

```json
[{"facts":{"api":"responses","input_tokens":272000,"cache_hint":"30m"},"expect":{"price":[8,40,0.4,10],"rely_on_s":1800}},
 {"facts":{"api":"responses","input_tokens":272001,"cache_hint":"12h"},"expect":{"price":[16,60,0.8,40],"rely_on_s":43200}},
 {"facts":{"api":"responses","service_tier":"priority","input_tokens":272001,"cache_hint":"12h"},"expect":{"price":[32,120,1.6,80]}},
 {"facts":{"api":"responses","batch":true,"cache_hint":"30m"},"expect":{"price":[4,20,0.2,5]}},
 {"facts":{"api":"responses","service_tier":"ultrafast","at":"2027-03-01T00:00:00Z"},"expect":{"price":[48,240,2.4,60]}},
 {"facts":{"api":"responses","service_tier":"flex"},"expect":{"price":[null,null,null,null]}},
 {"facts":{"api":"responses","service_tier":"fast"},"expect":{"price":[null,null,null,null]}}]
```

At this pin the Astra 6.2 speed labels on the wire are **priority** and **ultrafast**. Fast is the Anthropic wire tier. Flex has an actual rate on GPT‑6 Astra and Gemini 3.1 Pro. The build obtains Astra's batch ×0.5 and regional ×1.1 from `cost.multipliers`. These dimensions were lost in the legacy readings. In the short bracket, UltraFast changes from ×3 to ×6 on March 1. Treat a combined tier as priced only where the source establishes its scope and composition. [Pinned OpenAI import](../../data/upstream/providers/openai.json) · [Cache controls and Healthcare terms](../../data/authored/overrides/openai.yaml)

### Codex and Devin logins

The first vector uses `openai-codex/gpt-6-astra`. It inherits the API tariff, including the long-context and Flex rates. The login has implicit caching. Price its ordinary write using the published reference default ($12.50 below the threshold), even though this login exposes no 12-hour request setting. At publication the route's safe lifetime is 300 seconds, while the actual Pi-through-Provimux measurement is 7,200 seconds. Its profile ID can be `implicit` with the applicable write rate keyed to that profile. An API twin's nominal TTL supplies no evidence for login retention.

```json
[{"ref":"openai-codex/gpt-6-astra","facts":{"api":"responses"},"expect":{"billing":"reference","reference_ref":"openai/gpt-6-astra","price":[10,50,1,12.5],"rely_on_s":300}},
 {"ref":"openai-codex/gpt-6-astra","facts":{"api":"responses","service_tier":"flex","input_tokens":272001},"expect":{"billing":"reference","price":[10,37.5,1,12.5]}},
 {"ref":"devin/claude-fable-5-2","facts":{},"expect":{"access":"subscription","billing":"per_use","price":[8,40,0.2,10],"rely_on_s":300,"recommended_api":null}}]
```

Devin publishes an unkeyed write rate. Preserve it in its own card (`"cache_write":{"*":10}`) and keep the independent Anthropic reference tariff, with its keyed writes, available for API-equivalent valuation. Devin login never implies free tokens, Claude quota defaults or support for Anthropic's effort controls. [Devin policy](../../data/authored/overrides/devin.yaml)

### Vercel AI Gateway

For `vercel/anthropic/claude-fable-5.2` the effective cache choice and write price share one decision. Here are `cache.regimes`, the standard text card and the one-hour request option respectively.

```json
{"regimes":[{"when":{"api":"responses","caching":"auto","cache_hint":"1h"},"value":"1h"},{"when":{},"value":"5m"}],
 "card":{"input":8,"output":40,"cache_read":0.2,"cache_write":{"5m":10,"1h":16}},
 "option":{"value":"1h","profile":"1h","when":{"api":"responses"},"settings":[{"location":"body","path":"/caching","scope":"request","value":"auto"},{"location":"body","path":"/cache_ttl","scope":"request","value":"1h"}]}}
```

```json
[{"api":"responses","body":{"caching":"auto","cache_ttl":"1h"},"expect":[3600,16]},
 {"api":"responses","body":{"caching":"auto"},"expect":[300,10]},
 {"api":"responses","body":{"providerOptions":{"gateway":{"caching":"auto"}},"cache_ttl":"1h"},"expect":[300,10]},
 {"api":"messages","body":{"caching":"auto","cache_ttl":"1h"},"expect":[300,10]},
 {"api":"chat-completions","body":{"caching":"auto","cache_ttl":"1h"},"expect":[300,10]},
 {"api":"responses","facts":{"caching":null,"cache_hint":"1h"},"expect":[null,null]}]
```

The pair is nominal seconds and USD/MTok written. Top-level auto alone is insufficient. Vercel explicitly treats invalid hints as advisory, so a *known* unsupported string takes the five-minute default. A missing observation of the body leaves the conditional outcome unknown. The pin deliberately withheld the hour. The proposed row incorporates the owner's conditional $16 rate and the provider's documented wire settings. [Vercel evidence and withheld rate](../../data/authored/overrides/vercel.yaml)

### Anthropic and Gemini at 200K

`anthropic/claude-fable-5-2` has a single standard price through its 1M context. The correct boundary test has the same price on both sides of 200,000. The five-minute and one-hour writes are explicitly priced. On Messages the hour sets `cache_control.type=ephemeral` and `cache_control.ttl=1h` on the selected block. Without a marked cacheable prefix, do not claim a write occurred. Global ordinary, Fast and Batch are separate cards. US-only inference is ×1.1 on token meters. A documented search fee stays in its own unit.

```json
[{"ref":"anthropic/claude-fable-5-2","facts":{"api":"messages","input_tokens":200000,"cache_hint":"5m"},"expect":{"price":[8,40,0.2,10],"retention_s":300}},
 {"ref":"anthropic/claude-fable-5-2","facts":{"api":"messages","input_tokens":200001,"cache_hint":"1h"},"expect":{"price":[8,40,0.2,16],"retention_s":3600}},
 {"ref":"anthropic/claude-fable-5-2","facts":{"api":"messages","service_tier":"fast","cache_hint":"1h"},"expect":{"price":[16,80,0.4,32]}},
 {"ref":"digitalocean/anthropic-claude-opus-5.5","facts":{"input_tokens":200000,"cache_hint":"5m"},"expect":{"price":[4,20,0.2,5]}},
 {"ref":"digitalocean/anthropic-claude-opus-5.5","facts":{"input_tokens":200001,"cache_hint":"5m"},"expect":{"price":[8,30,0.4,10]}},
 {"ref":"google/gemini-3.1-pro-preview","facts":{"input_tokens":200000},"expect":{"price":[2,12,0.2,null]}},
 {"ref":"google/gemini-3.1-pro-preview","facts":{"input_tokens":200001,"service_tier":"flex"},"expect":{"price":[2,9,0.2,null]}}]
```

The DigitalOcean rows are a real Anthropic-model 200K tariff on that provider. First-party Haiku 5.5 instead steps at 100,000. Each keeps its own threshold. [Anthropic's quoted rates](../../data/authored/provider-docs/anthropic.yaml) · [DigitalOcean import](../../data/upstream/providers/digitalocean.json) · [Gemini import](../../data/upstream/providers/google.json)

### DeepSeek peak hours and regional rates

For `deepseek/deepseek-v4-pro`, off-peak is `[0.66,1.98,0.022,null]`, peak is `[1.32,3.96,0.044,null]`. Peak covers Mon–Fri 01:00–04:00 and 06:00–10:00 UTC, excluding Chinese public holidays. The publisher compiles verified holiday dates for the provider's stated calendar into dated exceptions before the two weekly windows. Keep the calendar source and its covered interval with the evidence. Within that interval list holiday dates as off-peak first, then the weekly peak rows. Outside verified coverage publish unknown for potential weekday peak windows, and the known off-peak card for other times. This needs no holiday library in three languages. If the build lacks calendar evidence, it can still price weekends and hours outside the windows.

```json
[{"when":{"date_range":{"from":"2026-12-07","until":"2026-12-08"},"utc_window":{"days":[1,2,3,4,5],"start":60,"end":240}},"value":{"input":1.32,"output":3.96,"cache_read":0.044,"cache_write":{}}},
 {"when":{"date_range":{"from":"2026-12-07","until":"2026-12-08"},"utc_window":{"days":[1,2,3,4,5],"start":360,"end":600}},"value":{"input":1.32,"output":3.96,"cache_read":0.044,"cache_write":{}}}]
```

These two rows show a fixture with calendar coverage of one ordinary Monday. The fixture asserts 00:59 off-peak, 01:00 peak, 04:00 off-peak, 06:00 peak and 10:00 off-peak, plus a covered holiday, a weekend, and an uncovered Monday at 02:00 with unknown price. No calendar is needed for the following Vertex example. A billing scope of `regional` on Fable selects the absolute ×1.1 row. A Bedrock cross-region model ID is a separate profile wherever the catalog identifies one. A global Vertex multiplier cannot be applied to Bedrock without a Bedrock tariff.

```json
[{"ref":"google-vertex/claude-fable-5-2@default","facts":{"region":"global","cache_hint":"1h"},"expect":{"price":[8,40,0.2,16]}},
 {"ref":"google-vertex/claude-fable-5-2@default","facts":{"region":"regional","cache_hint":"1h"},"expect":{"price":[8.8,44,0.22,17.6]}},
 {"ref":"google-vertex/claude-fable-5-2@default","facts":{"region":null,"cache_hint":"1h"},"expect":{"price":[null,null,null,null]}}]
```

[DeepSeek's pricing conditions](../../data/authored/overrides/deepseek.yaml) · [Vertex import](../../data/upstream/providers/google-vertex.json) · [Bedrock profiles](../../data/authored/overrides/amazon-bedrock.yaml)

**Other fixtures required for release.** At `2027-01-01T00:00:00Z`, `google-vertex/gemini-3.8-flash` moves from introductory `$0.75/$3.75` to `$1.50/$7.50`. During the introductory period an unquoted write stays null. For Vertex Gemini 4 Neon the standard global write starts at $3.75 on January 12, 2027, regional at $4.125 and global Priority at $6.75. An OpenAI Healthcare promotion guaranteed *at least through* December 31 has no established end date or replacement price. Preserve the qualification without manufacturing a January increase. For Meta Muse Ember, exercise both `in_memory` and `24h` with the same cache-read rate ($0.004 up to 200K, $0.012 above). For `alibaba-cn/glm-5.1` at 32,000 tokens, implicit read is $0.165 while explicit read/write are $0.0825/$1.03125. Above the boundary those three figures are $0.22, $0.11 and $1.375. Unknown mode cannot select the explicit discount. For Bedrock GPT-6.1 Sol below its 272K threshold, assert distinct entries: `global.openai.gpt-6.1-sol` gives $2 input/$2.50 short write and `us.openai.gpt-6.1-sol` gives $2.20/$2.75. A measured hit, a zero-dollar charge, and an unpublished write meter are three different observations. [Introductory schedule](../../data/authored/introductory-prices.yaml) · [Dated Vertex writes](../../data/authored/overrides/google-vertex.yaml)

## Source conflicts and client drift

Build two **independent** sets in `safe.ts` before projecting any view. First compare measured, provider documentation and models.dev statements in like units, scopes and predicates using the existing `contradicts`, `windowContradicts` and price-part comparisons. An evidenced providers.dev correction belongs to its underlying primary claim. Compare it once, even when it quotes the same provider-docs row. Flag a price conflict only when two sources quote incompatible amounts for the same charge in the same regime. Exclude client catalogs from this pass. Then compare a paired Pi statement to the published primary evidence using the same scope/bound semantics. Omit a drift flag for silence, incomparable statements, subscription zero placeholders or Pi as the sole source. Preserve a Pi-only safe fallback with its `pi.dev` source where the current resolver permits it. A quantity may appear in both sets. Emit unique flags in `input_window,max_output,cache_short,cache_long,price` order.

For `openai/gpt-6.2-astra`, groundtruth saw 921,299 tokens accepted and 922,276 refused. models.dev's 922,000 input cap is inside the bracket. Pi's 272,000-token window cannot contain the accepted input. The safe input is the measured lower bound of 921,299. This is a complete example of the list row.

```json
{"provider":"openai","model":"gpt-6.2-astra","name":"GPT-6.2 Astra","canonical_id":"openai/gpt-6.2-astra","type":"chat","release_date":"2026-11-17","access":"api","family":"gpt-astra","status":null,"origin":"modified","limits":{"context":1050000,"input_cap":922000,"input_window":921299,"max_output":128000},"cache":"yes","recommended_api":"responses","price":{"input":8,"output":40,"basis":"per_use","conditional":true},"evaluation_count":6,"verified":"2026-12-02","source_conflicts":[],"client_drift":["input_window"]}
```

A client can show the warning category without a source join. Expanded evidence carries the comparable statements, accepted/refused bounds, underlying URLs and dates. Groundtruth can continue to distinguish "given by a source", "measured", "no verdict available" and "disagrees" without fetching that expansion.

## Consumer field audit

The checkout heads inspected were Provimux `f10b1453f`, pi-provimux `a556f61`, pi-cache-keeper `1b4e4f9` and groundtruth `2e00b84`. The table covers the catalog inputs used for production reading, registration, figures and measurement planning. Paths below `readings[]` are relative to one row. For the `offers` fields the contract retains each original listing value, including nulls. Shared execution uses the same decision tables across the four clients in three languages.

| Reader and current code | Every input for that behavior in the clean response | Work it replaces |
|---|---|---|
| All four, identity and freshness | `meta.contract_version,dataset_version,generated_at`, HTTP `ETag`, `data.provider`, `readings[].provider,model,name,entry,access,canonical_id`. Entry URL is `/entries/` plus separately encoded path segments. | No full model loads, cross-snapshot joins, provider guesses or lookups of a twin. |
| Provimux `internal/provimux/modellists/published.go`, `sdk/cliproxy/provimux_published_lists.go` | `listing.basis,listed_at`, `offers[].position,id,name,context_window,max_input,max_output,input_modalities,output_modalities,aliases,variants,web_search`, `offers[].reasoning.{supported,levels,budget_min,budget_max,can_disable,dynamic,disable_with}`. Empty listing and absent listing remain distinguishable. | Replaces `/listings?view=full` fetch/page decoder. Gateway/live registry precedence stays local. |
| Provimux `modellists/figures.go`, `figures_view.go`, `internal/provimux/savings/{record,prices,query}.go` | `limits.input_window,max_output`, corresponding `limit_notes.{source,date,at_least,reason}`, `pricing.{billing,reference,rates,stamp,conditions}`, all meters/units, tier bounds/UTC dates and keyed writes, `source_conflicts,client_drift`, `cache.support,regimes,profiles`, `controls['cache.retention'].support`, profile `retention_s,rely_on_s,stamp,documented.{documented,status},measured_with,through,checks`. Each check gives `client,label,kind,counts,date,seconds,checks,hits,first_miss_s,asked.{parameter,value}`. | Replaces `/entries` paging, tier parsing, figure rebuilding and fallback model-price matching for the covered route. Source/date for the winning proxy value come from the corresponding counted check. For supplied prices or fallback lifetimes use the respective stamp. `other` meters, conditional rows and stated qualifications identify pricing beyond the base text card. |
| pi-provimux `extensions/{providers-dev,reading,registered,fast,lifetimes}.ts` | `provider,model,entry,name,access`, `pi[].{provider,sign_in,model}`, `offers[].{id,aliases,variants}`, `limits.{input_window,max_output}`, both `limit_notes.source`, `modalities.input`, `recommended_api`, `apis[api].{effort_levels,effort_default,effort_updates,cache}`, `controls.{service_tier,'cache.retention'}.{support,default,options}`, `options[].{when,value,profile,settings}`, `cache.{regimes,profiles}`, `profiles[id].{retention_s,rely_on_s,through}`, `pricing.{rates,billing,reference}`. Size boundaries for Pi's static tier list are the distinct `context_tokens_gt` values in applicable text price rows. | Replaces `/providers/{p}?view=full`, `/listings/{p}`, summary price/effort extraction and parsing `next_change`. Project Pi registration for the actual format and active service. Re-evaluate the exact request for accounting. |
| pi-cache-keeper `reading.ts`, `model-data.ts`, `dispatch.ts`, `lifetime-evidence.ts` | Exact `(pi provider,sign_in,model)` or gateway `(provider,model)`, `entry,access`, `limits.input_window,max_output`, `limit_notes.source`, `pricing.{rates,billing,reference}`, `cache.{profiles,regimes}`, profile `retention_s,rely_on_s,through`, `controls['cache.retention'].{support,default,options}` with **every** option's settings and write price, `apis[api].cache.{implicit,explicit}`. `cache_mode` selects Alibaba's explicit write only when appropriate. | Replaces per-provider summary paging, full listing fetch and repeated tariff/TTL resolution. Retain the user's override ownership, eligibility and pre-dispatch/returned-write checks. A partial tariff never authorizes an unpriced paid refresh. |
| groundtruth `harness/weekly.py:World` and `harness/plan.py:summarize_entry,listing_rows,site_from,verdict` | `type,release_date,canonical_id,provider,model,entry`, `offers[].{position,id,released,canonical,owner}`, `limits.{context,input_cap,input_window,max_output}`, `comparison.{input_window,max_output}.{documented,status,pi,pi_standing}`, short profile `documented.{documented,status,pi,pi_standing}`, `pricing.rates.text` input/output/write for the planned request, `pricing.billing,reference`, and `meta.dataset_version`. Use `cache.short_profile` to read the documented short comparison independently of the TTL selected for today's request. A planner must not substitute `rely_on_s` for a documented number. | Replaces downloading `/data/index.json`, provider entry shards for Pi/write facts, and listing files. Preserve vendor order for date fallback. Keep local observed runs, counting rules for the experiment, last night's records and API/key discovery as independent experiment inputs. |
| groundtruth archived OpenRouter plan (`results/openrouter-2026-11-18/plan.py`), if rerun | `family,type,name,release_date,canonical_id`, ref from `provider/model`, `limits.context,input_cap`, selected input/output rates, `cache.support,short_profile,long_profile`, and each profile's `evaluation_count,documented.documented`. | Its filter selects recent chat entries with zero short and long cache evaluations. Its report reads the quoted short TTL. The original captured JSON remains the source for reproducing the historical result. |

**Coverage outcome.** Each traced catalog input has a producer and a typed field or deterministic projection above. The listing's advertised limits and reasoning budget, groundtruth's comparison states, and the proxy measurement distinctions are why a readings row needs more than four token prices and two window sizes. Runtime traffic is the source of the remaining inputs: actual route/account, signer, `answered`/`expected` ref, gateway `adds`, mode, counts, timestamp, endpoint and actual cache settings. The catalog cannot tell a caller which of two accounts served a turn. In particular, groundtruth's own discovery uploads must still be based on independent observations. The audit found zero unmapped catalog inputs in the traced behaviors. The four production-path fixture suites must establish equivalent runtime behavior at implementation.

**Multiple accounts.** Resolve candidates before evaluating rules. On Pi, match the exact sign-in tuple on every provider of that way in, in directory order. On a gateway, take each account's answered refs newest first, otherwise its unambiguous expected ref, otherwise an unknown candidate. Evaluate each candidate with its own mode and `adds`, even if two refs are equal. A known gateway addition sets the field after the client choice, `{}` means nothing added, `null` makes affected final wire fields unknown. A response's explicit receipt applies to the counts of that response only, including mixed retention buckets. Price each bucket at its applicable write rate. Do not infer the next request's TTL from the last reply.

Retain the pinned `src/core/reading.ts:combine` rules. Take the smallest limit/lifetime, or null if any candidate lacks it. Choose the **whole** most expensive card by descending input, then descending output (null last), ascending ref in Unicode code-point order, then descending write with unknown write first on an otherwise tied ref. A candidate lacking an input price makes the route price unknown. Keep the winner's basis and reference with the chosen card. If candidate charge bases differ, the actual billing basis before dispatch is unknown. For exact ties use candidate order. Intersect supported levels and input kinds in first-candidate order, with unknown on a missing list or a disjoint intersection, `[]` if all explicitly unsupported. Other scalar capabilities and transport settings require agreement. For exact accounting after dispatch use the identified candidate. If the route is still ambiguous, label the conservative result an estimate.

**Deletion budget.** The three product briefs estimate 1,666 + 1,021 + 1,243 = **3,930 lines** in replaceable reader/fetcher areas. At the inspected heads, `wc -l` gives 1,662 in Go `figures.go` (1,036), `published.go` (402) and `cache.go` (224), 1,004 in pi-provimux `extensions/reading.ts` (668) and `providers-dev.ts` (336), and 1,254 in pi-cache-keeper `reading.ts` (511) and `model-data.ts` (743). That is **3,920 gross lines in scope**. The Go checkout has no `summaries.go`. At 250 replacement lines per product the gross opportunity is about 3,170 lines net before accounting for code that must survive elsewhere (atomic disk writes, user-edit ownership, route events). Actual net deletions depend on how much code moves into the new adapter. Record actual deleted, added, moved and shared-module lines separately. The client-side predicate kernel above is about 30 lines independent of HTTP, disk state, route selection and UI.

## Publication, size and validation

Keep `schema.ts` as the input boundary. `merge.ts` retains source values and normalizes invalid limits. `resolve.ts` establishes identity, evidenced corrections, API references and withholding. `policies.ts` and `conditions.ts` compile known source conditions, units and rounding at build time (use the existing 12-significant-digit `product` for documented factors). `safe.ts` supplies selected values and the two independent comparison results. `readings.ts` builds the common model plus offer/route and planning facts. `entries.ts` projects browse rows and detail from that common model. Static detail, evidence and evaluation assets can share an existing shard index. `api.ts` loads expansions only when requested. Generate the site, Markdown, OpenAPI and worker assets from the same atomic publication. No worker request recomputes pricing or reconstructs a summary by parsing raw evaluations.

The legacy `packages/reading/src/read.ts` inspected in the older checkout consumed summaries, price rules and listings. It was removed at `1515572`, before the design pin. At the pin the five-step reference interpreter is `src/core/reading.ts`, the published vectors are `public/reading-examples.json` version 4, and the differential harness is `scripts/compare-readings.ts`. The semantic unit to share now is `select(table,facts)` plus fixtures. There is no dependency on a published npm reader.

**OpenAPI.** In `openapi.ts`, collect the named Zod objects in one registry and emit a 2020-12 schema graph once. Use names for shared objects (`Snapshot`, `When`, `Card`, `Pricing`, `Cache`, `Api`, `Controls`, `EntrySummary`, `Entry`, `Reading`, `Offer`, `ProviderReadings`, expansion and envelope types). Emit primitive types inline. Operations reference named envelopes via `#/components/schemas/...`. Hoist shared/recursive definitions once, rewriting each pointer against its actual component. Keep strict objects and nullable JSON Schema types. Do not retain both a per-root `$defs` copy and a hoisted component. Root `openapi` is `3.1.0`, `info.version` is `2.0.0` at cutover. Move the guide text into the existing API document served by `/api/v1/docs/api`, with standard **root-level** `externalDocs`. `info.externalDocs` is not a valid placement. Check the complete document, including unaffected routes, status/error schemas, recursion and all internal references, with a strict 3.1 validator. Validate examples against resolved response schemas as a second check.

| Resource | Measured baseline at the pin | Projection and release gate |
|---|---|---|
| List row | 6,735 entries average **5,987 B**. The seven named examples (DeepSeek as seventh) average **17,950 B**. The brief's roughly 19 KB describes heavy entries. | A compact projection of the 6,735 rows through the proposed field list averaged **523 B** (95th percentile 565 B). It uses the old comparison flags to approximate the new arrays. Allow **≤2,500 B average** across all pages and provider responses. |
| Default entry detail | Mean **13,522 B** over all entries, including the old envelope/provider/summary. GPT‑6.2 Astra **66,782 B**, Claude subscription Fable **85,383 B**, Vercel Fable **23,622 B**. | A schema-checked estimate for GPT‑6.2 Astra with 20 size/service/date/region cards, two APIs, controls and measured profiles is **7,805 B** (about **88% smaller**). Expect roughly 2–5 KB for ordinary entries. Require **≥60% reduction** on matched unexpanded detail responses. Report every miss and the aggregate, including small entries and longest schedules. Expanded bytes are a separate measurement. |
| OpenAPI | **1,405,966 B**. `x-guide` alone is 92,847 B and most bytes are repeated component graphs. | A registry size probe using old route shapes and both old and proposed components needed about **175 KB** for structure and paths with prose removed. Project **150–195 KB** after replacing old components and adding concise operation descriptions. Gate the actual, valid full document at **≤200,000 B**. |

Reproduce the baseline by building the pinned archive with `npm run data` and checking `meta.dataset_version`. Count `Buffer.byteLength(JSON.stringify(value),'utf8')`, without pretty printing, a trailing newline or compression. For summary projections count a row once, then also divide returned page bytes (including framing) by the total returned rows across the full traversal. For detail, compare the same ref and envelope on the two builds. For the OpenAPI check use the whole response body. The size gates apply to the generated release candidate. Track readings bytes by provider and maximum card count separately, especially when source regimes intersect. Factor arithmetic on publication keeps readers small but can enlarge a highly tiered provider's file.

## Lockstep rollout

1. **Approve semantics and pin fixtures.** Site owns `data/examples/examples.json`. Publish a byte-identical copy as `/examples.json` and vendor that same file (or pin its content digest) for offline conformance in all four repositories. The fixture object is `{contract_version:2, dataset_version, generated_at, directory, providers, cases}`. `providers` is an array of complete `ProviderReadings` objects. Every case has a unique `id`, a route, complete normalized request facts (null for unknown), source wire settings where they matter, and explicit expected outputs. No reader may generate its own expected values. Two TypeScript clients may share the pure selector source, but run tests through both public adapters. Keep previous worked examples as behavioral cases where semantics survive, with an explicit reason for each changed expected value.
2. **Build the site candidate and exercise real assets.** Compile the schemas, generate readings and the three browse projections, update the OpenAPI registry, guide, `structure/api-v1.json`, Astro/Markdown views and `check:clients`. Publish all candidate assets to a test origin. Validate every entry/reading, every linked profile, ref and offer position, and distinguish listing-only 200, 404 and asset-missing 503. Check the full reference coverage ledger and the per-format effort map, all source flags, both expansion orders, 400s, ETags/304s, HEAD, pagination, slash-containing model IDs, direct meta and byte gates. Reject ambiguous overlapping imported rules unless their ordering is evidenced. Report unknown touches separately from incorrect known prices.
3. **Stage four adapters on that same snapshot.** Go reads the single provider file for listings, account figures and Savings. Persist the actual selected ref, facts, snapshot and valuation/charge basis per recorded turn. pi-provimux reads one file per provider for registration and shares a versioned in-memory snapshot with pi-cache-keeper when available. Keeper's standalone path reads identical bytes. Scope held data by profile/session where required. Preserve user-owned overrides and route history. Python loads the directory once, then the provider files needed for the plan, with an offline mirror of that same shape. An archived experiment keeps its original source capture. An experiment rerun against the new contract uses the new adapter. Existing account bindings, receipts and independent observations stay with their respective clients.
4. **Prove lockstep before switching traffic.** Run each client's fixture suite, including requests where one fact is missing, a conjunction has a known-false member, or evidence changes mid-session. Run read-only catalog replay over the whole pin and compare old/new results. Account for intentional differences (credits, conditional Vercel hour, batch/region/time, conflict/drift and per-format effort). Exercise the actual Go registry/Savings, Pi registration/paid-refresh and Python planning paths on the same fixtures, with a failed fetch halfway, a 304, an offline restart and an old disk-cache version. A failed or partial refresh keeps the last complete **same-contract** generation. If none exists, serve unknowns. Keep edits, observed history and saved cost receipts when invalidating the old derived cache. Do not combine old and new tariff files or retry by reading legacy endpoints.
5. **Cut over as a release set.** Stage client artifacts and worker/static assets before the switch. New clients verify `contract_version` and ignore incompatible cached catalog data. Coordinate the worker/site deployment, gateway restart, both Pi extension releases and the groundtruth job configuration in the same window. Check the served meta version and fixture digest, one real catalog fetch per product, representative decision outputs and the production response sizes. Catalog requests suffice. Retain the previous worker/assets and four client versions as a single rollback set. Roll back the whole set if checks fail. No parallel legacy API or permanent decoder is needed.

**Owner decisions before implementation.** Approve explicit unknown-with-reason for subscriptions whose API-equivalent model or tariff cannot be identified, or require those entries to be resolved/excluded before release. Approve preserving published specificity in the fixtures (flat Fable at 200K, no Flex on Astra 6.2, actual Flex/200K on the named neighboring models). The proposed contract favors absolute price cards and a conservative unknown on an unobserved request dimension. This shifts intersection size to the publisher and avoids three independent implementations of billing arithmetic. A dedicated release gate makes that cost visible.
