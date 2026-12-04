# The providers.dev client contract

**Proposed for coordinated release.** A reading answers three questions about a specific route and request. What can this model accept? Which price applies, and is it a charge or an API-equivalent valuation? How long can this client rely on the cache? The site resolves source precedence, aliases, limits, rate arithmetic and control bindings once per publication. Readers supply facts about the request they actually send. The same bytes drive cost estimates, registration, cache warming and measurement planning.

The baseline is site `21b0c0d5648f1745090b1ba52f82168223eba28a`, dataset `e055e6d6ed7313ee`. Publish this contract under `/api/v2/` with `contract_version:2`. Deploy v2 alongside v1, ship the four consumers, then retire v1. The list projection averages 523 bytes per model. The projected default GPT‑6.2 Astra response is 7.8 KB, down from 66.8 KB. Subscription access, the charge for a turn and availability of an API-equivalent comparison are independent facts. Every missing equivalent carries a reason.

## Wire resources

All sizes below are uncompressed UTF-8 bytes. Data is JSON. The following Zod 4 definitions specify both the JSON objects and their TypeScript types (`z.infer<typeof Schema>`). Code blocks in the schema sections form one module. Names imported from the pinned contract denote those exact component shapes. Objects are closed, arrays preserve order, and missing nullable fields are invalid unless marked optional. `null` means unknown. A numeric zero requires a source that actually states zero. A known empty set is `[]`.

| GET under `/api/v2` | Successful body | Selection |
|---|---|---|
| `/entries` | `Page(EntrySummary)` | Existing `query.ts` filters, ordering and tie-breaks. `limit` defaults to 50, maximum 200. `offset` starts at 0. |
| `/providers` | `Page(ProviderHeader)` | Catalog providers with entry counts, using the existing provider filters and pagination. Discovery of listing-only providers uses `/meta`. |
| `/providers/{provider}` | `One(ProviderDetail)` | Header and all slim summaries, ordered by name then model ID. No `view` switch. |
| `/entries/{provider}/{model}` | `One(Entry)` | `data` is the entry. Split the provider at the first slash. Decode model segments once and retain embedded slashes. |
| `/readings/{provider}` | `One(ProviderReadings)` | Whole provider, including listing-only models. One asset, one GET, zero paging or per-model requests. |
| `/meta` | `Meta` | Direct object. The directory discovers reading files, including providers with only a listing. It contains no model values. |
| `/openapi.json` | OpenAPI 3.1 document | Direct object. Root `externalDocs.url` points to `https://providers.dev/api/v2/docs/api`. |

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
const Basis = z.enum(['per_use','reference']).nullable() // basis of a quoted summary amount
const Billing = z.enum(['per_use','included']).nullable() // whether this use is charged per token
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

`limits.context` is the declared context capacity in tokens (a modality-specific input capacity on the documented Gemini TTS/video models), `input_cap` the declared input-only cap, `input_window` the safe usable input and `max_output` the safe maximum response. Input and output bounds are independent. Retain the published values even when output exceeds context. Never clamp output to context, subtract output a second time, or convert a character limit into tokens. Missing values stay null. Summary `price` previews standard synchronous text, at publication, base context (zero input tokens), ordinary global/default endpoint, with the documented default cache setting. Use the reference valuation for included quota. If the applicable preview cannot be established, the affected fields are null. `conditional` is true if the billing basis or any price depends on a request fact. The summary contains no rules, histograms, proofs or source histories. `evaluation_count` counts cache and limit runs. Detail and readings each expose the underlying values once. They do not embed this preview.

`Meta` keeps the pinned counts, source sync status, measurement and listing metadata, counting rules, issues, exclusions and licensing. `upstream.schema` is the sole upstream schema label. `generated_at` and `dataset_version` occur once in this response. In other data responses they live only in `meta`. `directory.providers` is the sorted union of catalog and listing provider IDs. For a Pi provider, null means the sign-in method does not exist and `[]` means it exists but has no known mapping. The directory permits provider-level fetches even when Pi and site IDs differ. It can be cached or distributed with the same snapshot. `/readings/{provider}` supplies runtime and planner decisions. A diagnostic that reports which measured runs gave a value reads entry detail with expanded evaluations.

## Rules and request facts

Only the fields of `When` below are executable. A rule is a conjunction of equality tests, an exclusive lower token bound and optional time bounds. An array is an ordered decision table. Use multiple rows for alternatives. There is no expression interpreter, numeric multiplier on the wire, heuristic specificity score or client-side merge of two prices.

```ts
const DateRange = O({ from: Day.nullable(), until: Day.nullable() })
const UtcWindow = O({ days: z.array(z.int().min(1).max(7)).nonempty(),
  start: z.int().min(0).max(1439), end: z.int().min(1).max(1440) })
const When = O({ billing_mode: S.optional(), api: S.optional(), service_tier: S.optional(),
  batch: z.boolean().optional(), context_tokens_gt: N.optional(), region: S.optional(),
  cache_hint: S.optional(),
  request_option: z.enum(['caching:auto','caching:other','cache:explicit','cache:implicit']).optional(),
  utc_window: UtcWindow.optional(), date_range: DateRange.optional() })
const Table = <T extends z.ZodType>(value: T) => z.array(O({ when: When, value }))
type Predicate = z.infer<typeof When>
const Facts = O({ ...When.pick({ billing_mode:true, api:true, service_tier:true, batch:true,
  region:true, cache_hint:true, request_option:true }).shape,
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
| `cache_hint` | Effective TTL of the relevant cacheable block/prefix, e.g. `5m`, `1h`, `12h`, `24h`, `in_memory`. `none` means the *observed final wire* omitted TTL. During forecast, `claude:plan-default` identifies a confirmed unmodified Claude Code main or server-controlled helper default. `claude:subagent-default` identifies its unmodified ordinary subagent default. These reserved values are never sent to a provider. Unknown client configuration or unobservable final payload leaves the fact unknown. |
| `request_option` | Fixed request settings with provider-documented meaning. At Vercel, normalize top-level `/caching` equal to `"auto"` to `caching:auto`, and an observed absence or any other observed value to `caching:other`. Nested SDK options cannot set it. On Alibaba, normalize a provider-recognized explicit breakpoint or enabled automatic explicit caching to `cache:explicit`, or confirmed implicit caching to `cache:implicit`. Inspect the provider-facing request after SDK/gateway translation. Unknown wire settings leave the fact unknown. |
| `utc_window`, `date_range` | Both read the supplied instant in UTC. ISO weekday is Mon=1 through Sun=7. Minute range is `[start,end)`. Split a midnight crossing into two rows, advancing weekdays on the second. UTC dates use `[from,until)`, either end may be open. Both null, empty ranges and repeated weekdays are invalid. No device clock in the evaluator. |

Normalize explicit nulls to absent keys at the adapter boundary, then validate the partial object against `Facts`. `at` is an RFC 3339 UTC instant ending in Z. Missing/null means unknown, while `none`, `false` and 0 are observable values. Invalid fact types yield unknown for that fact. The site validates all tables before publication. Keys, strings and comparisons are case-sensitive, with no coercion. No rule refers to an arbitrary JSON path. Client-local adapters inspect the final body/account once to produce these facts. Store them with a completed turn and the snapshot used for its valuation.

**Selection.** Walk in wire order. A known-false conjunct excludes the whole row even when another conjunct is unknown. A possible earlier match with missing inputs blocks a later result unless *all* still-possible first matches give the same value. Compare JSON structurally (object key order is immaterial, array order matters). Null/no matching row is an outcome. This preserves unconditional data with incomplete inputs without guessing a cheaper price or a longer TTL. A table may end with `{}` only for a documented catch-all. Identical predicates in one table are a build error, unconditional rows must be last. Overlapping rows require a build fixture showing the winner. The client never reorders them. The publisher compiles exhaustive finite partitions into exceptions followed by a scoped ordinary row. For example, emit `when:{service_tier:"standard",batch:true}` followed by `when:{service_tier:"standard"}` when both batch states have tariffs. The latter is the `false` case after the override. Retain all other guards (size, region, date or tier) needed to establish that the domain is covered. Apply this reduction from the innermost partition out. Keep an explicit unknown branch or an uncovered scope wherever a value really can be unsupported. An open string such as `billing_mode` is not exhausted by two known names.

This normal form is a producer invariant. The generator verifies each scalar projection for omitted dimensions against the supported source partitions. At each fully covered Boolean split, emit the exceptional subtree under its guard, then the ordinary subtree under the parent guard at that position. At a size threshold emit the upper bracket first and the ordinary bracket within its parent scope last. Do not elide a guard if its opposite lacks source coverage. In particular, a table of only `batch:true` and `batch:false` rows in the same scope fails validation even if all fully observed examples pass. With the scoped fallback both Boolean assignments reach a priced row and an ordinary request needs only the base row after the exception. If another scope can be reached, its result still participates.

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
    for i, row in enumerate(table):
        m = match(row.when, facts)
        if m == FALSE: continue
        if m == TRUE: return project(row.value)
        # Bind one missing fact consistently in every remaining row.
        k = first unknown fact tested by row.when, in Facts schema order
        outcomes = empty set of structural JSON values
        for v in representatives(k, table[i:]):
            add select(table[i:], facts with k = v, project) to outcomes
            if size(outcomes) > 1: return null
        return sole value in outcomes
    return null                             # actually uncovered assignment

price(table, facts, generated_at, meter):
    if missing(facts.at) or instant(facts.at) < instant(generated_at): return null
    return select(table, facts, project = meter)
```

`representatives` returns one value for each distinct outcome of the remaining tests of that fact. For open strings use the tested literals plus one untested value. For the closed request-option enum use the tested literals plus one valid untested member if one exists. For batch use both Booleans, and for tokens use zero and each tested threshold plus one within the valid integer domain. For an absent instant in a non-price selection, split UTC dates at the finite date bounds, including the two unbounded ends. In each interval use one date for each weekday that occurs and minute 0 plus each time-window boundary below 1440. Use the resulting UTC instants. Without time tests there is no calendar work. These are comparison representatives, never inferred request facts. Each recursive step binds one missing fact. Fully observed requests take a single ordered scan. For incomplete inputs, generate representatives only for a fact needed by a reachable row and stop as soon as two attainable scalar outcomes differ. This also handles a size and batch fact both missing without counting an ordinary row already excluded by the same assignment.

Use a scalar projection of the selected card for each displayed price, so an indeterminate write does not hide known input/output. For fully known inputs every field comes from the same first matching card. The site compiles a documented factor or separate tariff into absolute rates for its actual intersections (tier × size × region × date where applicable). Emit exceptions before a more general row, then coalesce identical outcomes. Distinct supported tiers with unpublished rates get null. Guard standard and other *known* tiers explicitly wherever an unrecognized tier would otherwise fall through to a price. Apply the same discipline to billing modes and regions. For unsupported or unresolved source conditions, publish null for the affected meter/scope and retain the evidence. Never discard a condition and publish its result unconditionally.

**Exhaustive-partition fixture.** These global Gemini 3.1 Pro cards cover both size brackets. The pinned Batch multiplier discounts input/output and leaves the Standard cache-read rate in place. At exactly 200,000 tokens an unknown batch state gives two possible charges for input/output and one price for cache reads.

```json
{"text":[
 {"when":{"region":"global","service_tier":"standard","context_tokens_gt":200000,"batch":true},"value":{"input":2,"output":9,"cache_read":0.4,"cache_write":{}}},
 {"when":{"region":"global","service_tier":"standard","context_tokens_gt":200000},"value":{"input":4,"output":18,"cache_read":0.4,"cache_write":{}}},
 {"when":{"region":"global","service_tier":"standard","batch":true},"value":{"input":1,"output":6,"cache_read":0.2,"cache_write":{}}},
 {"when":{"region":"global","service_tier":"standard"},"value":{"input":2,"output":12,"cache_read":0.2,"cache_write":{}}}],
 "facts":{"region":"global","service_tier":"standard","input_tokens":200000,"batch":null,"at":"2026-12-05T12:00:00Z"},
 "expect":{"price":[null,null,0.2,null]}}
```

**Prune dates at publication.** On every `build-data` run, including scheduled rebuilds without an import change, use the new snapshot's exact UTC `generated_at` as the lower bound. Interpret a date endpoint as midnight UTC. Intersect each rule with `[generated_at,+∞)` before compiling cards, cache regimes or controls. Drop an empty intersection (`until <= generated_at`), erase any `from <= generated_at`, preserve a future `until` and preserve future starts. When both bounds disappear, fold the row into its ordinary rate **under all remaining guards** at the same precedence. Coalesce equal results, remove fully shadowed rows, and recompute summaries, next changes, UI price displays and validators from the pruned tables. Crossing a price boundary changes the published data and its cache validators even when the source revisions are identical. Never promote a dated Priority rate into Standard. Provenance for an expired tariff can cite the archived source revision without re-emitting its obsolete price or “until/before” label in any v2 representation, including expanded evidence and UI. Retain the full original condition of a still-applicable unsupported tariff in the evidence expansion. Open-ended qualifications (“at least through”) do not establish an expiry.

Test the same source on two builds across the OpenAI UltraFast change. At `2027-02-28T23:59:59Z`, retain ×3 before March 1 and ×6 thereafter. At `2027-03-01T00:00:00Z` and at noon, only the ×6 tariff remains for UltraFast, with no March 1 date predicate or past deadline in the page, summary or v2 asset. An instant one millisecond before the *noon snapshot* cannot be priced from it even though it falls on the same UTC date. Saved receipts and the previous snapshot retain their historical values.

The build fixture below projects the short-context, global synchronous UltraFast input meter in USD/MTok at the scope already selected. Rebuilding at or after the boundary leaves one scoped tariff.

```json
{"ref":"openai/gpt-6.2-astra","source":[
 {"when":{"service_tier":"ultrafast","date_range":{"from":null,"until":"2027-03-01"}},"value":24},
 {"when":{"service_tier":"ultrafast","date_range":{"from":"2027-03-01","until":null}},"value":48}],
 "before":"2027-02-28T23:59:59Z","at_boundary":"2027-03-01T00:00:00Z","after":"2027-03-01T12:00:00Z",
 "expect_at_and_after":[{"when":{"service_tier":"ultrafast"},"value":48}]}
```

## Shared entry and reading schemas

```ts
const Source = z.enum(['measured','providers.dev','provider-docs','models.dev','pi.dev','listing'])
const Stamp = O({ source: Source.nullable(), date: Day.nullable() })
const LimitNote = Stamp.extend({ at_least: z.boolean(), reason: Str })
const LimitNotes = O({ input_window: LimitNote, max_output: LimitNote })
const Card = O({ input: Money, output: Money, cache_read: Money, cache_write: z.record(S, Money) })
const Meter = O({ meter: S, currency: Str, unit: Str, per: z.number().positive().nullable(),
  rates: Table(Money) })
const Withheld = O({ meter:S, when:When, reason:z.literal('unsupported_condition'), fields:z.array(S).nonempty() })
const Rates = O({ text: Table(Card.nullable()), other: z.array(Meter), withheld:z.array(Withheld) })
const Reference = z.discriminatedUnion('status',[
  O({ status:z.literal('known'), ref: Ref, rates: Rates.optional() }),
  O({ status:z.literal('unknown'), ref: z.null(), reason: z.enum(['not_listed','no_api_model','not_established','unpriced']) })
])
const Pricing = O({ rates: Rates, billing: Table(Billing), reference: Reference.nullable(),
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
  raw_prices:z.array(O({ meter:S, source:Source, pointer:S, original:z.json(), citations:z.array(EvidenceSchema) })),
  pi_values: z.array(PiValueSchema) })
const CacheSelection = O({ retention_profile:z.enum(['short','long']), evaluation_ids:z.array(S).nonempty(),
  chosen:z.boolean(), lifetime_s:N, safe_s:Num, basis:z.enum(['measured','documented','none']) })
const Evaluations = O({ cache: z.array(CacheEvaluationSchema), limits: z.array(MeasuredLimitSchema),
  cache_selections:z.array(CacheSelection) })
const Entry = Model.extend({ description: Str, status: Str, origin: EntrySummary.shape.origin,
  verified: Day.nullable(), evaluation_count: N, evidence: Evidence.optional(), evaluations: Evaluations.optional() })
const Offer = ListingModelSchema.pick({ id:true, entry:true, name:true, owner:true, canonical:true, released:true,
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

**Price and charge.** `pricing.rates.text` prices the four text meters in USD per million tokens. A card is complete for its scope. Null means missing price, including in an explicitly withheld row. `cache_write` maps a *selected cache profile ID* to its rate. `"*"` is legal only for a documented unkeyed write rate. Look up the selected ID, then `"*"` if the ID has no key. An explicit null is decisive. An unknown rewrite (`adds:null`) leaves the forecast write price and lifetime unknown until an observed final wire or receipt can establish them. `rates.other` preserves the non-text, storage, reasoning and tool meters in their native currency, unit and scale (e.g. `web_search`, `USD`, `search`, `1000`). Never scale a search fee by a token multiplier. Unknown scale or currency cannot yield a money estimate. `conditions` contains short source qualifications such as a promotion with no priced successor. Only conditions expressible in `When` enter executable tables. At the pin, 167 entries have at least one source pricing dimension outside that set (including image presence, resolution or duration). For each such condition mark the affected meter null throughout the smallest representable enclosing scope in which its value might change. Keep independent meters and unaffected scopes. Publish the machine-readable reason in `rates.withheld` and build an inventory by `(provider,model,meter,scope,fields)`. Include a matching `evidence.raw_prices` item with the source JSON Pointer, original JSON subtree containing the base amount, original predicates, units/amounts and source citations. `original` uses the source's JSON grammar independently of `When`. Apply scope/unit comparisons to the underlying primary statements when judging conflicts. Withholding alone is no conflict. For a known condition with an independently stated tariff (for example Batch), prefer the provider’s exact published amount over a derived multiplier. Preserve null meters in partial published tariffs unless the same source explicitly includes them in its multiplier. A request dated before the held snapshot's `generated_at` has no historical price in that snapshot. For savings on prior turns use the readings held at dispatch or the recorded resolved card.

`access` describes how this route is sold or reached. `pricing.billing` selects `included` when this turn incurs no per-token charge, `per_use` when it does, and null when charging is unknown. A subscription may use a plan-specific key. Evidence for the mode can vary per account, model and attempt. `pricing.rates` contains the executable amounts for that route, its own metered tariff where present, or API-equivalent amounts for included usage. Value savings using the applicable materialized rates and label the basis. `price.basis` in browse is `reference` for a quoted included-use valuation, `per_use` for a quoted charge and null if its basis is unknown. Never insert zero to fill an unknown meter.

**Reference availability.** A direct API entry has `pricing.reference:null`. Each subscription has a reference object. A known equivalent is `{ "status":"known", "ref":"anthropic/claude-fable-5-2" }` when its rates are already materialized in `pricing.rates`. Include `reference.rates` when the independent API schedule differs from the route's executable schedule. An unknown equivalent has `{ "status":"unknown", "ref":null, "reason":"no_api_model" }` or another enumerated reason. Build references from the same publication, using resolved model identity (a direct lab ID may identify itself with no `canonical_id`). Reject cycles, dangling known refs, unrelated models and fabricated zero rates. Preserve native units on non-text equivalents. Clients never fetch a twin. The API's effort settings, cache behavior, regions and selectable service tiers require independent evidence on the login. For a named tier, require an advertised option from the login's controls before selecting a rate. An unsupported or unestablished tier returns unknown prices on that route even if the corresponding API advertises it.

| Pinned subscription-access cohort | Billing and executable price | Reference obligation |
|---|---|---|
| 219 inherited tariffs | Included uses the materialized API-equivalent prices. An established credits regime can charge them per use. | Identify the priced API ref and preserve its tariff, independently of the login's eligible choices. |
| 39 own `per_use` tariffs (36 Devin, 3 Copilot) | Keep the provider's own charged amounts, even if an equivalent is missing. | 23 have an immediately priced direct entry at `canonical_id`. Resolve the other 16 individually against evidence or publish unknown with a reason. |
| 45 previously `not_applicable` | For included use publish `billing:"included"`. Executable valuation meters are null wherever no equivalent is established. | Publish unknown with reason for each unresolved model. For Step Router an answering backend may establish a price for that turn. |

Validate all 303 rows independently on access, actual billing and reference status. Unknown-with-reason is a valid publication outcome. A documented zero on an actually free metered SKU remains zero.

**Keeper display.** With `included` and a known reference, show “counted at …, API list price” and state that the turn incurs no per-token charge. With `included` and no reference, show “no per-token price” and mark API-equivalent savings unknown. With `per_use` and a known own tariff, show the charged amounts even when `reference.status` is unknown. With `per_use` and missing rates, show “price unknown”. With null billing, show known amounts as listed with “billing not established”, or “price unknown” if none are known. Apply the same distinctions in `shown.ts` and `footer.ts`. A known charge and missing comparison can coexist in one receipt.

**Cache.** `cache.regimes` selects one opaque profile ID scoped to this entry. `profiles[id].retention_s` is the nominal lifetime, `rely_on_s` the safe value for this route. Apply `through[actual_client]` when present, including zero, otherwise use `rely_on_s`. Compute the lowest counted measurement per client/profile at build time (newest date on equal values). A probe is never evidence for a different client. `checks` are compact summaries per measured proxy run used for provenance displays, with no age buckets or proof bodies. `measured_with` retains the IDs, labels and kinds of the clients behind the safe value. `evaluation_count` includes all runs for the profile, including direct runs with no proxy check. `short_profile` and `long_profile` point to the source's named reporting profiles, including Pi-only observations. Null means none is known. Only `regimes` chooses a request's actual profile. `documented` separates a quoted TTL and its standing from a reached TTL. A profile can have a known write price with unknown elapsed seconds. If no profile matches, no TTL or keyed write price can be asserted. `support` describes the entry overall. Per-format mode support, minimum cacheable prefix, explicit targets and breakpoint maximum live in `apis[format].cache`. Emit a condition on `api` for a profile that only one format supports. `false` (unsupported) takes precedence over any entry-wide capability. Empty `apis` means no format was established.

**Effort and controls.** Enumerate *every* format in the entry, even when it overrides nothing. For each field use a supported API-specific statement first, then an applicable entry-wide statement, else null. Keep the existing default-effort source restrictions in `effort.ts` (the provider's own documentation, an evidenced correction or supported first-party import). A single established format receives its entry's supported levels and update flag. `recommended_api` is an actual map key, null if ambiguous, or the sole format when there is exactly one. Unknown requested format yields unknown format-specific capabilities. `effort_levels:[]` means explicitly unsupported. There is no global effort switch. An offer's source-declared *listing* reasoning budget remains available even when its transport is unknown.

`controls` gives the provider's wire choices. `options:null` means no accepted choices stated, `[]` means none accepted. Multiple options can encode the same value on different APIs. `when` on an option expresses prerequisites *before writing*. All `settings` are sent together. A body path is a JSON Pointer relative to its specified scope, a header/query path is the literal field name. No confirmed encoding means `settings:[]` and no automatic write. `profile` links a retention option to its nominal profile, null for a service tier. `default` uses the same table and describes a known default selection. Write options only on an established API/scope when every prerequisite is true. For OpenAI, a breakpoint's explicit TTL overrides the request-level TTL for that breakpoint. Evaluate per written bucket when a request mixes lifetimes. After all gateway additions and user rewrites, evaluate cache and rates against the actual wire facts. An accepted control, an observed capability and a priced service are distinct facts.

**Listings and planning.** Preserve one reading per entry plus one per listing ID with no entry. Attach *all* listing rows reaching a reading (exact entry link first, exact ID second), retaining each row's original ID and zero-based vendor order in `offers[].position`. The `(provider,position)` pairs reconstruct the offered list exactly, including listings with no models. Entry-only rows have empty `offers`. Listing-only rows set `entry:false`, use listing facts, and give unknown prices, unasserted controls and empty API map unless the listing establishes a format. Pi lookup is exact on `(pi.provider,sign_in,model)` within directory candidates, including aliases and competing providers. Preserve the existing `readings.ts:addPi` rule that entries outrank listing-only hits. An exact advertised ID/alias/effort variant with an explicit same-provider `offers[].entry` resolves to that link as in `summaries.go:ListedEntryOf`. An unlinked variant or a display-name resemblance cannot establish a billed entry. A reading's ref is `provider + '/' + model`.

Choose `limits.input_window` from the existing safe resolver, then listing `max_input`, then listing `context_window`. Choose `max_output` from safe then listing. Keep the winning source, date, lower-bound flag and withheld reason in `limit_notes`. The output comparison uses `status:"unavailable"` when the source supplies no output verdict. A null status means the comparison exists but has no conclusion. The limits inside `offers` are the provider's own advertised registry fields, used when serving that listing verbatim. `comparison` preserves the planner's documented value/status and the paired Pi value/standing, including silence, `only` and `not_compared`. A safe measured lower bound alone cannot answer whether a lab published a value. Include source links/correction history in expanded evidence, and raw run results and proofs only in expanded evaluations. For the evidence expansion use the existing limit/price source-statement components. `quantity` and the exact predicate identify the comparison. Group original citations for pricing, controls and capabilities by canonical JSON Pointer and predicate in `evidence.sources`. Preserve quote, URL and date. Use the root pointer (empty string) for entry-wide citations.

**Registration with a partial catalog.** For a named entry, take the first offer by vendor `position` explicitly linking to that `(provider,model)`, otherwise the first offer whose ID is the model ID. Publish `modalities` as canonical kinds. For registration, use the matching offer's non-null `input_modalities` when present, otherwise the model's normalized `modalities.input`. Use the actual API's `effort_levels` if stated (an explicit `[]` is decisive), otherwise use the offer's `reasoning`: `supported:false` gives `[]`, otherwise take non-null `levels`, otherwise null. This offer fallback also applies when `apis:{}`. No format inference is required to register listing capabilities. `effort_updates` and `effort_default` remain null without an established format and statement. Intersect candidate lists before projecting into Pi's narrower vocabulary.

Use the site's `listings.ts:kinds` for both model and offer modalities. Compare in lowercase, map `application/pdf` to `pdf`, and map a bare kind or MIME major type `text`, `image`, `audio`, `video` to that lowercase kind (`image/jpeg` → `image`, `text/csv` → `text`). Preserve other strings as supplied. Deduplicate in first-seen order. Pi registration keeps only exact `text` and `image`. If neither remains, its adapter uses `["text"]`. This last default is local to Pi. Go and the reading preserve an explicitly empty list and an unknown list independently. Among 37 entries at the pin with listing effort levels and no `apis` map, Devin Fable registers five levels and both input kinds. Its update flag and default still remain unknown.

**Groundtruth run diagnostic.** `scripts/documented_age_gaps.py:site_view` looks up the row's mapped provider and exact model. Fetch `/api/v2/entries/{provider}/{model}?expand=evaluations` (or its same-snapshot offline capture). In `data.evaluations.cache_selections[]`, match `row.id` by membership in `evaluation_ids`. Print `retention_profile`, this client's measured `lifetime_s` (zero is meaningful), `chosen`, and the profile's `safe_s` and `basis`. The build groups evaluation IDs with their original measured lifetime item and copies the corresponding short/long safe value and basis from the same publication. The pin yields 209 measured selection items with run IDs. Include direct, own-client and proxy items, whether chosen or unchosen. `counts` describes run eligibility, whereas `chosen` records selection into the profile. A missing entry and an existing entry with no matching run yield different diagnostic messages. `evaluations.cache[].id` addresses the raw run if details are requested. Ordinary planning and runtime readers need none of these run links.

## Worked requests

The JSON below gives actual wire subtrees or fixture vectors. In the vectors `expect` is a projection for inspection. Prices are `[input,output,cache_read,selected_write]` in USD/MTok. Unless a case overrides them, the request facts are `at=2026-12-05T12:00:00Z`, `region=global`, `service_tier=standard`, `batch=false`, `input_tokens=1000`, `cache_hint=none`, no gateway rewrite, no proxy-specific observation. Each example uses its named entry only. The site should ship the complete readings and explicit facts in `examples.json`.

### Claude subscription and paid usage credits

For `claude-subscription/claude-fable-5-2`, the same materialized API-equivalent tariff values included usage and prices usage credits. The following tables are `pricing.billing` and `cache.regimes`, respectively.

```json
[{"when":{"billing_mode":"included"},"value":"included"},
 {"when":{"billing_mode":"usage_credits"},"value":"per_use"}]
```

```json
[{"when":{"api":"messages","cache_hint":"1h"},"value":"1h"},
 {"when":{"api":"messages","cache_hint":"5m"},"value":"5m"},
 {"when":{"api":"messages","cache_hint":"none"},"value":"5m"},
 {"when":{"api":"messages","cache_hint":"claude:subagent-default"},"value":"5m"},
 {"when":{"api":"messages","cache_hint":"claude:plan-default","billing_mode":"included"},"value":"1h"},
 {"when":{"api":"messages","cache_hint":"claude:plan-default","billing_mode":"usage_credits"},"value":"5m"}]
```

```json
[{"facts":{"api":"messages","cache_hint":"claude:plan-default","billing_mode":"included"},"expect":{"billing":"included","price":[8,40,0.2,16],"retention_s":3600,"rely_on_s":3600}},
 {"facts":{"api":"messages","cache_hint":"claude:plan-default","billing_mode":"usage_credits"},"expect":{"billing":"per_use","price":[8,40,0.2,10],"retention_s":300,"rely_on_s":300}},
 {"facts":{"api":"messages","cache_hint":"claude:plan-default","billing_mode":null},"expect":{"billing":null,"price":[8,40,0.2,null],"rely_on_s":null}},
 {"facts":{"api":"messages","cache_hint":"claude:subagent-default","billing_mode":null},"expect":{"billing":null,"price":[8,40,0.2,10],"retention_s":300,"rely_on_s":300}}]
```

On the hour profile `through["agent+cliproxyapi"]` at the pin is 3,300 seconds. A Pro Fable request known to require credits selects `usage_credits`. The ordinary Claude Code subagent default is five minutes with **any** billing state. Only the documented main/helper default branches on billing. Apply these defaults when the client/version and unmodified configuration are known. A final wire block or explicit user setting takes precedence. [Claude subscription policy](../../data/authored/overrides/claude-subscription.yaml)

**Gateway–Keeper boundary.** Use a negotiated revision of the gateway account metadata and Pi bridge (proposed `gateway_protocol:3`, separate from the catalog's `contract_version:2`). Carry the following public facts via the negotiated account view and the request-scoped answering-attempt event. The account field is the gateway's opaque account marker. No credential, prompt content or unfiltered headers cross this boundary.

```ts
const GatewayMode = S.nullable() // included, usage_credits, or another documented mode
const Additions = O({ 'cache.retention': z.enum(['5m','1h']).optional() }).nullable()
const AccountForecast = O({ gateway_protocol:z.literal(3), account:S, model:S,
  answered:z.array(Ref), expected:Ref.nullable(), adds:Additions, billing_mode:GatewayMode })
const AnsweredAttempt = O({ gateway_protocol:z.literal(3), request_id:S, attempt_id:S, account:S,
  entry:Ref.nullable(), api:Str, billing_mode:GatewayMode,
  block_ttls:z.array(z.enum(['5m','1h']).nullable()).nullable(),
  write_tokens:O({ '5m':Num, '1h':Num }).nullable() })
```

1. **Forecast.** Provimux publishes `adds` and last affirmatively observed mode per credential/account and applicable model. Replacement of the credential invalidates that forecast. `{}` means no gateway default, `null` means a payload rewrite or unavailable observation prevents prediction. `{"cache.retention":"1h"}` defaults *eligible missing TTLs* on a cloaked ordinary request. Respect the executor's actual gating, including placement ownership, subagent/probe handling and CLIProxyAPI v8.1.15's `cloak.cache-ttl` setting (`5m`, `1h`, or unset). For an explicit caller `5m` or `1h` on a preserved block use that choice first. If eligibility or final rewrites cannot be predicted, withhold that block's TTL/write quote. The forecast never proves a charge.
2. **Dispatch.** After placement, TTL normalization and the final payload rules, capture the actual Claude cache markers in top-level `cache_control` (if present, counted once) → tools → system → messages order for *each attempt*. Record the effective TTL per block: explicit `5m`/`1h`, wire-default `5m` on a bare ephemeral marker, null where unobservable. `[]` means no cache marker and null means the final block list was unavailable. A request with zero nested markers and one surviving top-level `cache_control` with `ttl:"5m"` records `block_ttls:["5m"]`, so an unsplit write total uses the known five-minute write rate. A preceding forecast can be superseded. In the release executor's ordinary preserved-block case (`claude_executor_execute.go:193`), caller `5m` stays five minutes despite an account forecast of `1h`.
3. **Settlement.** Attach the receipt only to the attempt whose answer supplied usage, keyed by request, attempt, opaque account and actual backend. On a served Claude response, normalized `Anthropic-Ratelimit-Unified-Status` of `allowed` or `allowed_warning` establishes `included`. `rejected` plus `Anthropic-Ratelimit-Unified-Overage-Status` of `allowed` or `allowed_warning` establishes `usage_credits`. Missing/unrecognized headers, an unattributed credential, or a rejected overage establish neither. A retry or failed attempt cannot settle its successor. Preserve the last affirmative state only for subsequent forecasts. An initially false “on credits” Boolean is insufficient evidence of included usage. On the answering attempt with no affirmative evidence, keep actual mode null even if the forecast named a mode. Never infer billing from a TTL. The product may still report a known API-equivalent valuation.
4. **Meter the answer.** Use reported creation-token counts for each retention bucket. A null count means unavailable, zero is reported zero. Never apply the first/longest block's rate to all writes. An exactly known total and a single established effective TTL may identify one bucket. Mixed or unknown TTLs and an unsplit total leave the affected write cost unknown. Keep actual token counts and the chosen snapshot with the receipt. Keeper uses a pre-dispatch forecast for eligibility and the answering receipt for settlement. Paid actions requiring a quote stay disabled if a required fact or compatible bridge is missing.

```json
[{"adds":{"cache.retention":"1h"},"caller_ttls":["5m"],"final_block_ttls":["5m"],"expect":{"retention_s":300,"write_usd_per_mtok":10}},
 {"case":"mixed_write_settlement_from_observed_buckets","adds":{"cache.retention":"1h"},"caller_ttls":["1h","5m"],"final_block_ttls":["1h","5m"],"write_tokens":{"5m":100000,"1h":250000},"expect":{"write_usd":5}},
 {"forecast_mode":"included","answered_attempt_status":"rejected","answered_attempt_overage":"allowed_warning","expect":{"settled_mode":"usage_credits"}},
 {"forecast_mode":"included","answered_attempt_status":null,"answered_attempt_overage":null,"expect":{"settled_mode":null}}]
```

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

The first vector uses `openai-codex/gpt-6-astra`. It inherits the long-context API rates for its own advertised tiers, Priority and UltraFast. Flex belongs to `openai/gpt-6-astra` alone in this pair. Keep the full API comparison in `reference.rates` when it differs from the login’s effective schedule. The login has implicit caching. Price its ordinary write using the published reference default ($12.50 below the threshold), even though this login exposes no 12-hour request setting. At publication the route's safe lifetime is 300 seconds, while the actual Pi-through-Provimux measurement is 7,200 seconds. Its profile ID can be `implicit` with the applicable write rate keyed to that profile. An API twin's nominal TTL supplies no evidence for login retention.

```json
[{"ref":"openai-codex/gpt-6-astra","facts":{"api":"responses"},"expect":{"billing":"included","reference_ref":"openai/gpt-6-astra","price":[10,50,1,12.5],"rely_on_s":300}},
 {"ref":"openai-codex/gpt-6-astra","facts":{"api":"responses","service_tier":"flex","input_tokens":272001},"expect":{"billing":"included","price":[null,null,null,null]}},
 {"ref":"openai/gpt-6-astra","facts":{"api":"responses","service_tier":"flex","input_tokens":272001,"cache_hint":"30m"},"expect":{"billing":"per_use","price":[10,37.5,1,12.5]}},
 {"ref":"devin/claude-fable-5-2","facts":{},"expect":{"access":"subscription","billing":"per_use","price":[8,40,0.2,10],"rely_on_s":300,"recommended_api":null,"registration":{"effort_levels":["low","medium","high","xhigh","max"],"input_kinds":["text","image"],"effort_updates":null,"effort_default":null}}},
 {"ref":"devin/swe-2-1-lightning","facts":{},"expect":{"access":"subscription","billing":"per_use","price":[5,25,0.5,null],"reference":{"status":"unknown","ref":null,"reason":"no_api_model"}}},
 {"ref":"stepfun-step-plan/step-router-v1","facts":{},"expect":{"access":"subscription","billing":"included","price":[null,null,null,null],"reference":{"status":"unknown","ref":null,"reason":"no_api_model"}}}]
```

Devin publishes an unkeyed write rate. Preserve it in its own card (`"cache_write":{"*":10}`) and keep the independent Anthropic reference tariff, with its keyed writes, available for API-equivalent valuation. Devin login never implies free tokens, Claude quota defaults or support for Anthropic's effort controls. [Devin policy](../../data/authored/overrides/devin.yaml)

### Vercel AI Gateway

For `vercel/anthropic/claude-fable-5.2` the effective cache choice and write price share one decision. Here are `cache.regimes`, the standard text card and the one-hour request option respectively.

```json
{"regimes":[{"when":{"api":"responses","request_option":"caching:auto","cache_hint":"1h"},"value":"1h"},{"when":{},"value":"5m"}],
 "card":{"input":8,"output":40,"cache_read":0.2,"cache_write":{"5m":10,"1h":16}},
 "option":{"value":"1h","profile":"1h","when":{"api":"responses"},"settings":[{"location":"body","path":"/caching","scope":"request","value":"auto"},{"location":"body","path":"/cache_ttl","scope":"request","value":"1h"}]}}
```

```json
[{"api":"responses","body":{"caching":"auto","cache_ttl":"1h"},"expect":[3600,16]},
 {"api":"responses","body":{"caching":"auto"},"expect":[300,10]},
 {"api":"responses","body":{"providerOptions":{"gateway":{"caching":"auto"}},"cache_ttl":"1h"},"expect":[300,10]},
 {"api":"messages","body":{"caching":"auto","cache_ttl":"1h"},"expect":[300,10]},
 {"api":"chat-completions","body":{"caching":"auto","cache_ttl":"1h"},"expect":[300,10]},
 {"api":"responses","facts":{"request_option":null,"cache_hint":"1h"},"expect":[null,null]}]
```

Across the complete 36-case fixture (four API observations × three top-level option observations × three TTL observations), exactly one selects the hour, 28 select five minutes and seven are unknown. The pair is nominal seconds and USD/MTok written. Top-level auto alone is insufficient. Vercel explicitly treats invalid hints as advisory, so a *known* unsupported string takes the five-minute default. A missing observation of the body leaves the conditional outcome unknown. The pin deliberately withheld the hour. The proposed row incorporates the owner's conditional $16 rate and the provider's documented wire settings. [Vercel evidence and withheld rate](../../data/authored/overrides/vercel.yaml)

### Anthropic and Gemini at 200K

`anthropic/claude-fable-5-2` has a single standard price through its 1M context. The correct boundary test has the same price on both sides of 200,000. The five-minute and one-hour writes are explicitly priced. On Messages the hour sets `cache_control.type=ephemeral` and `cache_control.ttl=1h` on the selected block. Without a marked cacheable prefix, do not claim a write occurred. Global ordinary, Fast and Batch are separate cards. US-only inference is ×1.1 on token meters. A documented search fee stays in its own unit.

```json
[{"ref":"anthropic/claude-fable-5-2","facts":{"api":"messages","input_tokens":200000,"cache_hint":"5m"},"expect":{"price":[8,40,0.2,10],"retention_s":300}},
 {"ref":"anthropic/claude-fable-5-2","facts":{"api":"messages","input_tokens":200001,"cache_hint":"1h"},"expect":{"price":[8,40,0.2,16],"retention_s":3600}},
 {"ref":"anthropic/claude-fable-5-2","facts":{"api":"messages","service_tier":"fast","cache_hint":"1h"},"expect":{"price":[16,80,0.4,32]}},
 {"ref":"digitalocean/anthropic-claude-opus-5.5","facts":{"input_tokens":200000,"cache_hint":"5m"},"expect":{"price":[4,20,0.2,5]}},
 {"ref":"digitalocean/anthropic-claude-opus-5.5","facts":{"input_tokens":200001,"cache_hint":"5m"},"expect":{"price":[8,30,0.4,10]}},
 {"ref":"google/gemini-3.1-pro-preview","facts":{"input_tokens":200000},"expect":{"price":[2,12,0.2,null]}},
 {"ref":"google/gemini-3.1-pro-preview","facts":{"input_tokens":200001,"service_tier":"flex"},"expect":{"price":[2,9,0.4,null]}}]
```

At 200,001 tokens Gemini Flex halves input/output and retains the Standard $0.40 cache-read rate. [Google pricing evidence](../../data/authored/overrides/google.yaml)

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

**Modality, Healthcare and Kimi fixtures.** Keep independently stated input and output maxima even where a non-text output uses more tokens than the declared input context. A Healthcare dash means unknown write price. Kimi requires request-level settings on the actual API. These projections use the same snapshot as the other cases.

```json
[{"ref":"google/gemini-3.1-flash-tts-preview","expect":{"context":8192,"input_window":8192,"max_output":16384,"output_kinds":["audio"]}},
 {"ref":"google-vertex/gemini-omni-1.2-flash","expect":{"context":131072,"input_window":131072,"max_output":260640,"output_kinds":["video"]}},
 {"ref":"openai/gpt-6-astra-healthcare","facts":{"api":"responses","cache_hint":"12h"},"expect":{"cache_write":null}},
 {"ref":"moonshotai/kimi-k3.1-pro","api":"responses","body":{"prompt_cache_options":{"mode":"implicit","ttl":"1h"}},"expect":{"retention_s":3600,"cache_write":4}},
 {"ref":"moonshotai/kimi-k3.1-pro","api":"chat-completions","body":{"prompt_cache_options":{"mode":"implicit","ttl":"1h"}},"expect":{"retention_s":3600,"cache_write":4}},
 {"ref":"moonshotai/kimi-k3.1-pro","api":"messages","body":{"cache_control":{"type":"ephemeral","ttl":"1h"}},"expect":{"retention_s":3600,"cache_write":4}},
 {"ref":"moonshotai/kimi-k3.1-pro","api":"messages","body":{"messages":[{"role":"user","content":[{"type":"text","text":"test","cache_control":{"type":"ephemeral","ttl":"1h"}}]}]},"expect":{"retention_s":300,"cache_write":2}}]
```

[Gemini modality cases](../../tests/data-hygiene.test.ts) · [Healthcare writes](../../data/authored/overrides/openai.yaml) · [Kimi bindings](../../data/authored/overrides/moonshotai.yaml)

**Unsupported pricing scope.** `decisionmodels/s1-vision` has a text input meter of $0.043 for ordinary text and $0.217 with any input image. Emit null for that input meter, even on a fully observed request, and keep the independently stated zero output charge. This example shows the projected rate, withholding record and expanded original source subtree.

```json
{"ref":"decisionmodels/s1-vision","card":{"input":null,"output":0,"cache_read":null,"cache_write":{}},
 "withheld":[{"meter":"text.input","when":{},"reason":"unsupported_condition","fields":["input_images"]}],
 "original":{"price":0.043,"overrides":[{"when":{"input_images":{"gt":0}},"price":0.217}]}}
```

## Source conflicts and client drift

Build two **independent** sets in `safe.ts` before projecting any view. First compare measured, provider documentation and models.dev statements in like units, scopes and predicates using the existing `contradicts`, `windowContradicts` and price-part comparisons. An evidenced providers.dev correction belongs to its underlying primary claim. Compare it once, even when it quotes the same provider-docs row. Flag a price conflict only when two sources quote incompatible amounts for the same charge in the same regime. Exclude client catalogs from this pass. Then compare a paired Pi statement to the published primary evidence using the same scope/bound semantics. Omit a drift flag for silence, incomparable statements, subscription zero placeholders or Pi as the sole source. Preserve a Pi-only safe fallback with its `pi.dev` source where the current resolver permits it. A quantity may appear in both sets. Emit unique flags in `input_window,max_output,cache_short,cache_long,price` order.

For `openai/gpt-6.2-astra`, groundtruth saw 921,299 tokens accepted and 922,276 refused. models.dev's 922,000 input cap is inside the bracket. Pi's 272,000-token window cannot contain the accepted input. The safe input is the measured lower bound of 921,299. This is a complete example of the list row.

```json
{"provider":"openai","model":"gpt-6.2-astra","name":"GPT-6.2 Astra","canonical_id":"openai/gpt-6.2-astra","type":"chat","release_date":"2026-11-17","access":"api","family":"gpt-astra","status":null,"origin":"modified","limits":{"context":1050000,"input_cap":922000,"input_window":921299,"max_output":128000},"cache":"yes","recommended_api":"responses","price":{"input":8,"output":40,"basis":"per_use","conditional":true},"evaluation_count":6,"verified":"2026-12-02","source_conflicts":[],"client_drift":["input_window"]}
```

A client can show the warning category without a source join. Expanded evidence carries the comparable statements, accepted/refused bounds, underlying URLs and dates. Groundtruth can continue to distinguish "given by a source", "measured", "no verdict available" and "disagrees" without fetching that expansion.

## Consumer field audit

The audited release trees are Provimux `560537929`, pi-provimux `669916d`, pi-cache-keeper `f48448c` and groundtruth `96f7af8`. The table covers the catalog inputs used for production reading, registration, figures and measurement planning. Paths below `readings[]` are relative to one row. For the `offers` fields the contract retains each original listing value, including nulls. Shared execution uses the same decision tables across the four clients in three languages.

| Reader and current code | Every input for that behavior in the clean response | Work it replaces |
|---|---|---|
| All four, identity and freshness | `meta.contract_version,dataset_version,generated_at`, HTTP `ETag`, `data.provider`, `readings[].provider,model,name,entry,access,canonical_id`. Entry URL is `/entries/` plus separately encoded path segments. | No full model loads, cross-snapshot joins, provider guesses or lookups of a twin. |
| Provimux `internal/provimux/modellists/published.go`, `sdk/cliproxy/provimux_published_lists.go` | `listing.basis,listed_at`, `offers[].position,id,entry,name,context_window,max_input,max_output,input_modalities,output_modalities,aliases,variants,web_search`, `offers[].reasoning.{supported,levels,budget_min,budget_max,can_disable,dynamic,disable_with}`. Empty listing and absent listing remain distinguishable. | Replaces `/listings?view=full` fetch/page decoder. Gateway/live registry precedence stays local. |
| Provimux `internal/provimux/modellists/{figures,summaries,cache}.go`, `internal/provimux/savings/{day,record,query}.go` | `entry,provider,model,access`, linked `offers[].{id,entry,aliases,variants,position,reasoning,input_modalities}`, `limits.{input_window,max_output}`, `limit_notes.source` for listed fallbacks, and `pricing.{billing,rates,reference,stamp,conditions}` for entry prices and future change boundaries. `summaries.go` resolves linked offers before IDs and uses exact offered aliases/variants for the named entry. `pricing.billing` and reference status distinguish included usage, a known charge and a missing tariff. `rates.withheld` records unexecutable meters. | Replace `/entries` paging, raw-summary decoding and reconstruction of price periods. Use the same versioned readings for Savings, account figures and model registration. Keep the date/price already stored on historical rows. |
| pi-provimux `extensions/{providers-dev,reading,registered,fast,lifetimes}.ts` | `provider,model,entry,name,access`, `pi[].{provider,sign_in,model}`, `offers[].{id,entry,position,aliases,variants,input_modalities,reasoning.supported,reasoning.levels}`, `limits.{input_window,max_output}`, both `limit_notes.source`, `modalities.input`, `recommended_api`, `apis[api].{effort_levels,effort_default,effort_updates,cache}`, `controls.{service_tier,'cache.retention'}.{support,default,options}`, `options[].{when,value,profile,settings}`, `cache.{regimes,profiles}`, `profiles[id].{retention_s,rely_on_s,through}`, `pricing.{rates,billing,reference}`. Size boundaries for Pi's static tier list are the distinct `context_tokens_gt` values in applicable text price rows. | Replaces `/providers/{p}?view=full`, `/listings/{p}`, summary price/effort extraction and parsing `next_change`. Project registration using the matching offer fallback and MIME normalization above, including the 37 entries without a model API map. Re-evaluate the exact request for accounting. |
| pi-cache-keeper `reading.ts`, `model-data.ts`, `dispatch.ts`, `lifetime-evidence.ts` | Exact `(pi provider,sign_in,model)` or gateway `(provider,model)`, `entry,access`, `limits.input_window,max_output`, `limit_notes.source`, `pricing.{rates,billing,reference}`, `cache.{profiles,regimes}`, profile `retention_s,rely_on_s,through`, `controls['cache.retention'].{support,default,options}` with **every** option's settings and write price, `apis[api].cache.{implicit,explicit}`. The observed `request_option` selects Alibaba's explicit write. The negotiated forecast and answering receipt carry the account-specific inputs described above. | Replaces per-provider summary paging, full listing fetch and repeated tariff/TTL resolution. Retain the user's override ownership, eligibility and pre-dispatch/returned-write checks. A partial tariff never authorizes an unpriced paid refresh. |
| groundtruth `harness/weekly.py:World` and `harness/plan.py:summarize_entry,read_site,listing_rows,site_from,verdict` | `type,release_date,canonical_id,provider,model,entry`, `offers[].{position,id,released,canonical,owner}`, `limits.{context,input_cap,input_window,max_output}`, `comparison.{input_window,max_output}.{documented,status,pi,pi_standing}`, short profile `documented.{documented,status,pi,pi_standing}`, `pricing.rates.text` input/output/write for the planned request, `pricing.billing,reference`, and `meta.dataset_version`. Use `cache.short_profile` to read the documented short comparison independently of the TTL selected for today's request. A planner must not substitute `rely_on_s` for a documented number. | Replaces downloading `/data/index.json`, provider entry shards for Pi/write facts, and listing files. Preserve vendor order for date fallback. Keep local observed runs, counting rules for the experiment, last night's records and API/key discovery as independent experiment inputs. |
| groundtruth `scripts/documented_age_gaps.py:site_view` | **Expanded evaluations** on the exact provider/model, then `cache_selections[].{evaluation_ids,chosen,retention_profile,lifetime_s,safe_s,basis}` for the matching observed run. All client kinds are included. | Load only for the run diagnostic. It can use the offline copy of the expanded response. The ordinary readings feed carries no run-membership index. |
| groundtruth archived OpenRouter plan (`results/openrouter-2026-11-18/plan.py`), if rerun | `family,type,name,release_date,canonical_id`, ref from `provider/model`, `limits.context,input_cap`, selected input/output rates, `cache.support,short_profile,long_profile`, and each profile's `evaluation_count,documented.documented`. | Its filter selects recent chat entries with zero short and long cache evaluations. Its report reads the quoted short TTL. The original captured JSON remains the source for reproducing the historical result. |

**Snapshot boundary.** Runtime and planning use v2 readings. Run selection diagnostics use expanded v2 entry evaluations. Groundtruth `read_site` must reject a missing expected provider/file, a missing generation marker or inconsistent `(contract_version,dataset_version,generated_at)` across the directory, required readings and any requested expansions. Retry the *whole* set once against refreshed metadata. A complete matching held set can serve an offline plan. Otherwise report an inconsistent/unavailable snapshot and do not schedule from a partial set. A known absent listing (`listing:null`) or model is ordinary data. Private experiment inputs (receipts, runs and discovery) remain local.

**Multiple accounts.** Resolve candidates before evaluating rules. On Pi, match the exact sign-in tuple on every provider of that way in, in directory order. On a gateway, take each account's answered refs newest first, otherwise its unambiguous expected ref, otherwise an unknown candidate. Evaluate each candidate with its own mode and `adds`, even if two refs are equal. Use each addition only as a default for eligible missing fields. An explicit preserved TTL takes precedence. `{}` adds nothing and `null` leaves a possible rewrite unknown until observed on the wire. Unknown settled billing and a known lifetime can coexist. A response's explicit receipt applies to the counts of that response only, including mixed retention buckets. Price each bucket at its applicable write rate. Do not infer the next request's TTL from the last reply.

Retain the pinned `src/core/reading.ts:combine` rules. Take the smallest limit/lifetime, or null if any candidate lacks it. Choose the **whole** most expensive card by descending input, then descending output (null last), ascending ref in Unicode code-point order, then descending write with unknown write first on an otherwise tied ref. A candidate lacking an input price makes the route price unknown. Keep the winner's basis and reference with the chosen card. If candidate charge bases differ, the actual billing basis before dispatch is unknown. For exact ties use candidate order. Intersect supported levels and input kinds in first-candidate order, with unknown on a missing list or a disjoint intersection, `[]` if all explicitly unsupported. Other scalar capabilities and transport settings require agreement. For exact accounting after dispatch use the identified candidate. If the route is still ambiguous, label the conservative result an estimate.

**Deletion budget.** The audited release files contain **3,930 gross reader/fetcher lines** (`wc -l`). Go contributes 1,666 across `figures.go` (522), `summaries.go` (498), `published.go` (422) and `cache.go` (224). pi-provimux contributes 1,021 across `extensions/reading.ts` (668) and `extensions/providers-dev.ts` (353). Keeper contributes 1,243 across `reading.ts` (511) and `model-data.ts` (732). A target of 250 replacement lines per product gives an upper estimate of 3,180 net lines removed before accounting for moved code. Retain disk atomicity, user-edit ownership, receipts and route events. Report actual deleted, added, shared and relocated lines after migration. The selector kernel is roughly 40 lines plus comparison representatives, fact normalization, compilation, I/O and routing.

## Publication, size and validation

Keep `schema.ts` as the input boundary. `merge.ts` retains source values and normalizes invalid limits. `resolve.ts` establishes identity, evidenced corrections, API references and withholding. `policies.ts` and `conditions.ts` compile known source conditions, units and rounding at build time (use the existing 12-significant-digit `product` for documented factors). `safe.ts` supplies selected values and the two independent comparison results. `readings.ts` builds the common model plus offer/route and planning facts. `entries.ts` projects browse rows and detail from that common model. Static detail, evidence and evaluation assets can share an existing shard index. `api.ts` loads expansions only when requested. Generate the site, Markdown, OpenAPI and worker assets from the same atomic publication. No worker request recomputes pricing or reconstructs a summary by parsing raw evaluations.

The legacy `packages/reading/src/read.ts` inspected in the older checkout consumed summaries, price rules and listings. It was removed at `1515572`, before the design pin. At the pin the five-step reference interpreter is `src/core/reading.ts`, the published vectors are `public/reading-examples.json` version 4, and the differential harness is `scripts/compare-readings.ts`. The semantic unit to share now is `select(table,facts)` plus fixtures. There is no dependency on a published npm reader.

**OpenAPI.** In `openapi.ts`, collect the named Zod objects in one registry and emit a 2020-12 schema graph once. Use names for shared objects (`Snapshot`, `When`, `Card`, `Pricing`, `Cache`, `Api`, `Controls`, `EntrySummary`, `Entry`, `Reading`, `Offer`, `ProviderReadings`, expansion and envelope types). Emit primitive types inline. Operations reference named envelopes via `#/components/schemas/...`. Hoist shared/recursive definitions once, rewriting each pointer against its actual component. Keep strict objects and nullable JSON Schema types. Do not retain both a per-root `$defs` copy and a hoisted component. Root `openapi` is `3.1.0`, `info.version` is `2.0.0` at cutover. Move the guide text into the existing API document served by `/api/v2/docs/api`, with standard **root-level** `externalDocs`. `info.externalDocs` is not a valid placement. Check the complete document, including unaffected routes, status/error schemas, recursion and all internal references, with a strict 3.1 validator. Validate examples against resolved response schemas as a second check.

| Resource | Measured baseline at the pin | Projection and release gate |
|---|---|---|
| List row | 6,735 entries average **5,987 B**. The seven named examples (DeepSeek as seventh) average **17,950 B**. The brief's roughly 19 KB describes heavy entries. | A compact projection of the 6,735 rows through the proposed field list averaged **523 B** (independent projection p95 566 B). These projections approximate the new warning arrays. Allow **≤2,500 B average** across all pages and provider responses. |
| Default entry detail | Mean **13,522 B** over all entries, including the old envelope/provider/summary. GPT‑6.2 Astra **66,782 B**, Claude subscription Fable **85,383 B**, Vercel Fable **23,622 B**. | The independent pre-revision prototype measured **7,720 B** for Astra with 20 cards (88.4% smaller), and **10,134 B** with 32 cards. Recheck the revised shape on actual emitted assets. Expect roughly 2–5 KB for ordinary entries. Require **≥60% reduction** on matched unexpanded detail responses. Report every miss and the aggregate, including small entries and longest schedules. Expanded bytes are a separate measurement. |
| OpenAPI | **1,405,966 B**. `x-guide` alone is 92,847 B and most bytes are repeated component graphs. | The independent pre-revision prototype used **173,312 B** for 22 paths with 215 deduplicated components and zero dangling component refs. Project **150–195 KB** after replacing old components and adding concise operation descriptions. Gate the actual, valid full document at **≤200,000 B**. |

Reproduce the baseline by building the pinned archive with `npm run data` and checking `meta.dataset_version`. Count `Buffer.byteLength(JSON.stringify(value),'utf8')`, without pretty printing, a trailing newline or compression. For summary projections count a row once, then also divide returned page bytes (including framing) by the total returned rows across the full traversal. For detail, compare the same ref and envelope on the two builds. For the OpenAPI check use the whole response body. The size gates apply to the generated release candidate. Track readings bytes by provider and maximum card count separately, especially when source regimes intersect. Factor arithmetic on publication keeps readers small but can enlarge a highly tiered provider's file.

## Versioned rollout

Site owns `data/examples/examples.json`. Serve a byte-identical versioned copy at `/api/v2/examples.json`. Pin its digest in Go, both Pi extensions and Python for offline tests through their real adapters. Its object is `{contract_version:2, dataset_version, generated_at, directory, providers, cases}`. `providers` contains complete `ProviderReadings`. Each case identifies its route, normalized facts, relevant wire or billing evidence, and independently specified expected outputs. Keep prior worked cases with explanations for intentional changes.

1. **Ship the site first.** Deploy the clean `/api/v2/entries`, `/api/v2/entries/{provider}/{model}`, `/api/v2/providers`, `/api/v2/providers/{provider}`, `/api/v2/readings/{provider}`, `/api/v2/meta` and `/api/v2/openapi.json` with the guide and fixture. The worker serves the existing v1 schema only at `/api/v1/` during migration. Use separate versioned schema registries, cache keys, validators, structures and asset namespaces. Do not redirect v1 to v2 or share representation bytes. Probe a released v1 Keeper and Go reader through their normal entry points: both must still see complete v1 rows. They silently filter or skip slim rows. Also validate the v2 projection, all linked references/offer positions, dates and size gates, `expand`, 400/404/503, paging, ETags, 304s and HEAD. Version the UI's publication with its data.
2. **Ship the four consumers.** Move Provimux first, then pi-provimux and pi-cache-keeper (including standalone Keeper), then groundtruth's planner and diagnostic. Record a released artifact and a successful production-path v2 catalog read for each. Read `/api/v2/meta`, require version 2 and a consistent snapshot. New derived disk caches have separate namespaces. The gateway, Pi bridge and Keeper negotiate the account/attempt protocol before enabling actions that require it. Exercise old/new gateway–extension combinations, two accounts, explicit and mixed TTLs, retries and missing billing evidence. An older bridge may display unknowns, but cannot authorize a paid refresh from an unverified quote. Scope registration, data exchange and events to the appropriate session/profile.

   Existing Savings buckets already aggregate by day, ref and price period. Preserve their recorded amounts, units, dates and grouping. Never replay them at a new tariff or invent lost per-request context, tier or mode. Append v2 receipts with their distinct identity, snapshot, attempt facts and stored valuation. Verify old totals alone, new totals alone, combined totals and restart/rollback, with each receipt counted once. Preserve Pi users' overrides and Keeper's record of which fields it owns. Upgrade and downgrade tests must retain a user edit, partial overrides and route history. A failed refresh keeps a complete same-contract snapshot, or yields unknowns. Run the Python job across a generation switch and prove it retries consistently or fails explicitly. No product falls back from v2 to v1 to fill a missing field.
3. **Retire v1 after all four ship.** Keep v1 available through the mixed-version rollout and verify the four release receipts, fixture parity, gateway/extension negotiation and data preservation first. Then remove v1 routes and temporary publication assets together. An unupgraded process receives an explicit unavailable endpoint (404/410), never a success containing v2 rows. Rollback during migration uses the still-served v1 for an old client. After retirement, a rollback that needs v1 restores the archived v1 site artifacts first, then the matching client versions. Preserve v2 receipts and user overrides in either direction. The v2 implementation has no permanent v1 decoder or compatibility shape.
