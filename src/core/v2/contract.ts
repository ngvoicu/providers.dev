import { z } from "zod"
import { MetaSchema as OldMeta, EvidenceSchema, ProvenanceSchema, CacheEvaluationSchema,
  LifetimeProofSchema, MeasuredLimitSchema, ListingModelSchema, PiValueSchema, SourceValueSchema,
  PriceStatementSchema } from "../contract.ts"

export const O = z.strictObject
export const S = z.string().min(1)
export const N = z.int().nonnegative()
export const Money = z.number().nonnegative().nullable(), Num = N.nullable()
export const Day = z.iso.date(), Instant = z.iso.datetime().refine((value) => value[16] === ":"), Str = S.nullable()
export const Provider = z.string().regex(/^[a-z0-9][a-z0-9._-]*$/)
export const Ref = z.string().regex(/^[a-z0-9][a-z0-9._-]*\/.+$/)
export const Snapshot = O({ contract_version: z.literal(2), dataset_version: S, generated_at: Instant })
export const One = <T extends z.ZodType>(data: T) => O({ meta: Snapshot, data })
export const Page = <T extends z.ZodType>(row: T) => O({ meta: Snapshot, total: N,
  limit: z.int().min(1).max(200), offset: N, next_offset: Num, data: z.array(row) })
export const Access = z.enum(["api","subscription"]).nullable()
export const Basis = z.enum(["per_use","reference"]).nullable() // basis of a quoted summary amount
export const Billing = z.enum(["per_use","included"]).nullable() // whether this use is charged per token
export const Quantity = z.enum(["input_window","max_output","cache_short","cache_long","price"])
export const Flags = { source_conflicts: z.array(Quantity), client_drift: z.array(Quantity) }
export const TokenLimit = z.int().positive().nullable()
export const Limits = O({ context: TokenLimit, input_cap: TokenLimit, input_window: TokenLimit, max_output: TokenLimit })
export const Identity = { provider: Provider, model: S, name: S, canonical_id: Str, type: Str,
  release_date: Str, access: Access }
export const Badge = z.enum(["yes","no","unknown"])
export const SourceDates = O({
  "models.dev": Day.nullable(),
  "providers.dev": Day.nullable(),
  "pi.dev": Day.nullable(),
}).describe(
  "Since 2.2.0. Per-source last-changed dates (YYYY-MM-DD in UTC) for this entry. " +
  "Each key is null when that source does not list or contribute to the entry: " +
  "models.dev is null when origin is added; providers.dev equals verified (newest providers.dev evidence, correction or evaluation, null when origin is upstream); " +
  "pi.dev is null when Pi's catalog has no matched model for this entry (or Pi data is absent). " +
  "Recorded from 2026-11-13 for models.dev and 2026-11-20 for pi.dev (each source's first snapshot in providers.dev)."
)
export const EntrySummary = O({ ...Identity, family: Str, status: Str, origin: z.enum(["upstream","modified","added"]),
  limits: Limits, cache: Badge, recommended_api: Str, price: O({ input: Money, output: Money,
    basis: Basis, conditional: z.boolean() }), evaluation_count: N, verified: Day.nullable(), changed: SourceDates, ...Flags })
export const ProviderHeader = O({ id: Provider, name: S, doc: Str, access: Access, entry_count: N })
export const ProviderDetail = O({ provider: ProviderHeader, entries: z.array(EntrySummary) })
export const PiWay = O({ pi_provider: S, api_key: z.array(Provider).nullable(), login: z.array(Provider).nullable() })
export const Directory = O({ providers: z.array(Provider), pi_routes: z.array(PiWay) })
export const Meta = O({ ...OldMeta.omit({ api_version:true, upstream_schema:true, dataset_version:true,
  generated_at:true }).shape, ...Snapshot.shape, directory: Directory })
export type SummaryJSON = z.infer<typeof EntrySummary>

export const DateRange = O({ from: Day.nullable(), until: Day.nullable() })
  .refine(({ from, until }) => (from !== null || until !== null) && (from === null || until === null || from < until))
export const UtcWindow = O({ days: z.array(z.int().min(1).max(7)).nonempty(),
  start: z.int().min(0).max(1439), end: z.int().min(1).max(1440) })
  .refine(({ days, start, end }) => start < end && new Set(days).size === days.length)
export const When = O({ billing_mode: S.optional(), api: S.optional(), service_tier: S.optional(),
  batch: z.boolean().optional(), context_tokens_gt: N.optional(), region: S.optional(),
  cache_hint: S.optional(),
  request_option: z.enum(["caching:auto","caching:other","cache:explicit","cache:implicit"]).optional(),
  utc_window: UtcWindow.optional(), date_range: DateRange.optional() })
const predicateKey = (when: z.infer<typeof When>): string => JSON.stringify(when.utc_window
  ? { ...when, utc_window: { ...when.utc_window, days: [...when.utc_window.days].sort() } }
  : when);

export const Table = <T extends z.ZodType>(value: T) => z.array(O({ when: When, value })).superRefine((rows, ctx) => {
  const predicates = new Set<string>();
  const batchScopes = new Map<string, boolean>();
  for (const [index, { when }] of rows.entries()) {
    const key = predicateKey(when);
    const issue = (message: string) => ctx.addIssue({ code: "custom", path: [index, "when"], message });
    if (predicates.has(key)) issue("Duplicate rule predicate");
    if (key === "{}" && index !== rows.length - 1) issue("Unconditional rule must be last");
    predicates.add(key);
    const { batch, ...scope } = when;
    if (batch !== undefined) {
      const parent = predicateKey(scope);
      if (batchScopes.has(parent) && batchScopes.get(parent) !== batch) issue("Use a scoped fallback for an exhaustive batch partition");
      batchScopes.set(parent, batch);
    }
  }
});
export type Predicate = z.infer<typeof When>
export const Facts = O({ ...When.pick({ billing_mode:true, api:true, service_tier:true, batch:true,
  region:true, cache_hint:true, request_option:true }).shape,
  input_tokens: N.optional(), at: Instant.optional() })
export type RequestFacts = z.infer<typeof Facts>

export const Source = z.enum(["measured","providers.dev","provider-docs","models.dev","pi.dev","listing"])
export const Stamp = O({ source: Source.nullable(), date: Day.nullable() })
export const LimitNote = Stamp.extend({ at_least: z.boolean(), reason: Str })
export const LimitNotes = O({ input_window: LimitNote, max_output: LimitNote })
export const Card = O({ input: Money, output: Money, cache_read: Money, cache_write: z.record(S, Money) })
export const Meter = O({ meter: S, currency: Str, unit: Str, per: z.number().positive().nullable(),
  rates: Table(Money) })
export const Withheld = O({ meter:S, when:When, reason:z.literal("unsupported_condition"), fields:z.array(S).nonempty() })
export const Rates = O({ text: Table(Card.nullable()), other: z.array(Meter), withheld:z.array(Withheld) })
export const Reference = z.discriminatedUnion("status",[
  O({ status:z.literal("known"), ref: Ref, rates: Rates.optional() }),
  O({ status:z.literal("unknown"), ref: z.null(), reason: z.enum(["not_listed","no_api_model","not_established","unpriced"]) })
])
export const Pricing = O({ rates: Rates, billing: Table(Billing), reference: Reference.nullable(),
  stamp: Stamp, conditions: z.array(S) })
export const Status = z.enum(["contradicted","not_contradicted","unavailable"]).nullable()
export const Standing = z.enum(["agrees","differs","only","not_compared","silent"]).nullable()
export const Comparison = O({ documented: Num, status: Status, pi: Num, pi_standing: Standing })
export const Check = O({ client: S, label: Str, kind: z.enum(["proxy","direct","own_client"]).nullable(),
  date: Day.nullable(), seconds: N, counts: z.boolean(), checks: N, hits: N, first_miss_s: Num,
  asked: O({ parameter: S, value: S }).nullable() })
export const Profile = O({ retention_s: Num, rely_on_s: Num, evaluation_count: N, stamp: Stamp,
  documented: Comparison, measured_with: z.array(O({ client:S, label:Str,
    kind:z.enum(["proxy","direct","own_client"]).nullable() })), through: z.record(S, N), checks: z.array(Check),
  hit_rate_inside: z.number().min(0).max(1).nullable().optional()
    .describe("Since 2.3.0. Of the checks at ages up to rely_on_s in the evaluations the value is pooled from, the share that hit, the control included. 0.95 or more: every or nearly every check hit. Below 0.95: best effort. Null: the lifetime is not measured, or is 0.") })
export const Cache = O({ support: Badge, short_profile: Str, long_profile: Str, profiles: z.record(S, Profile), regimes: Table(Str) })
export const Mode = O({ supported: z.boolean().nullable(), min_tokens: Num, max_breakpoints: Num,
  targets: z.array(S).nullable() })
export const Api = O({ effort_default: Str, effort_updates: z.boolean().nullable(), effort_levels: z.array(S).nullable(),
  cache: O({ implicit: Mode, explicit: Mode }) })
export const Setting = O({ location: z.enum(["header","body","query"]), path: S,
  scope: z.enum(["request","content_block"]), value: z.json() })
export const Option = O({ value: S, when: When, settings: z.array(Setting), profile: Str })
export const Control = O({ support: z.enum(["supported","unsupported","unknown"]), default: Table(Str),
  options: z.array(Option).nullable() })
export const Controls = O({ "cache.retention": Control, service_tier: Control })
export const Model = O({ ...Identity, family: Str, limits: Limits, limit_notes: LimitNotes,
  modalities: O({ input: z.array(S).nullable(), output: z.array(S).nullable() }),
  recommended_api: Str, apis: z.record(S, Api), controls: Controls, pricing: Pricing, cache: Cache, ...Flags })
export const Evidence = O({ sources: z.array(O({ path:z.string(), when:When, citations:z.array(EvidenceSchema) })), changes: z.array(ProvenanceSchema),
  statements: z.array(O({ quantity: Quantity, when: When, statement: z.union([SourceValueSchema, PriceStatementSchema]) })),
  raw_prices:z.array(O({ meter:S, source:Source, pointer:S, original:z.json(), citations:z.array(EvidenceSchema) })),
  pi_values: z.array(PiValueSchema) })
export const CacheSelection = O({ retention_profile:z.enum(["short","long"]), evaluation_ids:z.array(S).nonempty(),
  chosen:z.boolean().describe("True when one of the item's evaluations is in an active (non-retired) pool of its retention kind. The published rely_on_s comes from the lowest-value (binding) pool among active settings, so another active setting can also carry chosen: true without contributing checks to rely_on_s; check profile.checks[].counts for binding-pool membership."), lifetime_s:N, safe_s:Num, basis:z.enum(["measured","documented","none"]) })
export const CacheEvaluation = O({
  ...CacheEvaluationSchema.shape,
  replaced_by: Str.describe("Since 2.1.0. The id of the newer current evaluation that replaces this stale one (groundtruth's replaced_by). Null when not replaced."),
}).describe("One cache evaluation: a fresh prompt cached once, then sent again at once and at set ages.")
export const Evaluations = O({
  cache: z.array(CacheEvaluation),
  limits: z.array(MeasuredLimitSchema),
  cache_selections: z.array(CacheSelection),
  cache_proofs: z.array(LifetimeProofSchema).describe("Since 2.1.0. Proof status of each measured cache lifetime on the entry, one item per access method and lifetime asked (short first, then default before explicit lifetimes by duration). Empty when nothing is measured or no proof is recorded. Measured limits carry no proof."),
})
export const Entry = Model.extend({ description: Str, status: Str, origin: EntrySummary.shape.origin,
  verified: Day.nullable(), changed: SourceDates, evaluation_count: N, evidence: Evidence.optional(), evaluations: Evaluations.optional() })
export const Offer = ListingModelSchema.pick({ id:true, entry:true, name:true, owner:true, canonical:true, released:true,
  context_window:true, max_input:true, max_output:true, aliases:true, variants:true, input_modalities:true,
  output_modalities:true, reasoning:true, web_search:true, plans:true, hidden:true, removed_on:true }).extend({ position:N })
export const Pair = O({ provider: S, sign_in: z.enum(["api_key","login"]), model: S })
export const Reading = Model.extend({ entry: z.boolean(), offers: z.array(Offer), pi: z.array(Pair),
  comparison: O({ input_window: Comparison, max_output: Comparison }) })
export const ProviderReadings = O({ provider: Provider, listing: O({ basis:S, listed_at:Day.nullable() }).nullable(),
  readings: z.array(Reading) })
export type EntryJSON = z.infer<typeof Entry>
export type ReadingJSON = z.infer<typeof ProviderReadings>

export const ClaudeTtl = z.enum(["5m", "1h"]);
const Additions = O({ "cache.retention": ClaudeTtl.optional() }).nullable();
export const AccountForecast = O({ gateway_protocol: z.literal(3), account: S, model: S,
  answered: z.array(Ref), expected: Ref.nullable(), adds: Additions, billing_mode: Str });
export const AnsweredAttempt = O({ gateway_protocol: z.literal(3), request_id: S, attempt_id: S, account: S,
  entry: Ref.nullable(), api: Str, billing_mode: Str, block_ttls: z.array(ClaudeTtl.nullable()).nullable(),
  write_tokens: O({ "5m": Num, "1h": Num }).nullable() });

const JsonObject = z.record(z.string(), z.json());
export const ProviderReadingResponse = One(ProviderReadings);
export const ExampleCase = O({
  id: S, route: O({ provider: S, model: S }), facts: JsonObject, expect: JsonObject,
  client: S.optional(), body: JsonObject.optional(), block: JsonObject.optional(),
  snapshot: ProviderReadingResponse.optional(), snapshot_case: S.optional(),
  forecast: AccountForecast.optional(), forecast_block: O({
    ttl: ClaudeTtl.nullable(), preserved: z.boolean(), eligible: z.boolean().nullable(),
    client_default: z.enum(["claude:plan-default", "claude:subagent-default"]).nullable(),
  }).optional(),
  answer: AnsweredAttempt.pick({ request_id: true, attempt_id: true, account: true, entry: true }).optional(),
  observed_attempt: AnsweredAttempt.pick({ request_id: true, attempt_id: true, account: true, entry: true, api: true, write_tokens: true }).optional(),
  observation: O({ body: JsonObject.nullable(), status: z.string().nullable(), overage: z.string().nullable(), credential_attributed: z.boolean() }).optional(),
  total: N.nullable().optional(),
});
export const Examples = Snapshot.extend({ directory: Directory, providers: z.array(ProviderReadings), cases: z.array(ExampleCase) });
