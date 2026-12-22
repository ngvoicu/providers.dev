// Build-time internal schemas for compiling v3 readings, entries, planning, and the reliability proof report.
// Never exposed over public HTTP routes and never imported by the Worker bundle.
import { z } from "zod";
import {
  CacheEvaluationSchema,
  EvidenceSchema,
  LifetimeProofSchema,
  ListingModelSchema,
  MeasuredLimitSchema,
  PiValueSchema,
  PriceStatementSchema,
  ProvenanceSchema,
  SourceValueSchema,
} from "../contract.ts";
import {
  Badge,
  Billing,
  Day,
  EntrySummary,
  Flags,
  Identity,
  Limits,
  Meter,
  Money,
  N,
  Num,
  O,
  Provider,
  Quantity,
  Ref,
  RequestFacts,
  S,
  Setting,
  Source,
  SourceDates,
  Status,
  Str,
  Table,
  When,
} from "./contract.ts";

export const Stamp = O({ source: Source.nullable(), date: Day.nullable() });
export const LimitNote = Stamp.extend({ at_least: z.boolean(), reason: Str });
export const LimitNotes = O({ input_window: LimitNote, max_output: LimitNote });
export const InternalCard = O({ input: Money, output: Money, cache_read: Money, cache_write: z.record(S, Money) });
export const Withheld = O({
  meter: S,
  when: When,
  reason: z.literal("unsupported_condition"),
  fields: z.array(S).nonempty(),
});
export const InternalRates = O({
  text: Table(InternalCard.nullable()),
  other: z.array(Meter),
  withheld: z.array(Withheld),
});
export const InternalReference = z.discriminatedUnion("status", [
  O({ status: z.literal("known"), ref: Ref, rates: InternalRates.optional() }),
  O({ status: z.literal("unknown"), ref: z.null(), reason: z.enum(["not_listed", "no_api_model", "not_established", "unpriced"]) }),
]);
export const InternalPricing = O({
  rates: InternalRates,
  billing: Table(Billing),
  reference: InternalReference.nullable(),
  stamp: Stamp,
  conditions: z.array(S),
  promotional: z.boolean(),
});

export const Comparison = O({
  documented: Num,
  status: Status.nullable(),
});
export const Check = O({
  client: S,
  label: Str,
  kind: z.enum(["proxy", "direct", "own_client"]).nullable(),
  date: Day.nullable(),
  seconds: N,
  counts: z.boolean(),
  checks: N,
  hits: N,
  first_miss_s: Num,
  asked: O({ parameter: S, value: S }).nullable(),
});
export const InternalProfile = O({
  retention_s: Num,
  rely_on_s: Num,
  evaluation_count: N,
  stamp: Stamp,
  documented: Comparison,
  measured_with: z.array(O({ client: S, label: Str, kind: z.enum(["proxy", "direct", "own_client"]).nullable() })),
  through: z.record(S, N),
  through_inside: z.record(S, O({ hits: N, checks: N })).optional(),
  checks: z.array(Check),
  hit_rate_inside: z.number().min(0).max(1).nullable().optional(),
  hits_inside: Num.optional(),
  checks_inside: Num.optional(),
  control_only: z.boolean().optional(),
});
export const InternalCache = O({
  support: Badge,
  short_profile: Str,
  long_profile: Str,
  profiles: z.record(S, InternalProfile),
  regimes: Table(Str),
});

export const Mode = O({
  supported: z.boolean().nullable(),
  min_tokens: Num,
  max_breakpoints: Num,
  targets: z.array(S).nullable(),
});
export const Api = O({
  effort_default: Str,
  effort_updates: z.boolean().nullable(),
  effort_levels: z.array(S).nullable(),
  cache: O({ implicit: Mode, explicit: Mode }),
});
export const Option = O({ value: S, when: When, settings: z.array(Setting), profile: Str });
export const Control = O({
  support: z.enum(["supported", "unsupported", "unknown"]),
  default: Table(Str),
  options: z.array(Option).nullable(),
});
export const Controls = O({ "cache.retention": Control, service_tier: Control });

export const InternalModel = O({
  ...Identity,
  family: Str,
  limits: Limits,
  limit_notes: LimitNotes,
  modalities: O({ input: z.array(S).nullable(), output: z.array(S).nullable() }),
  effort_levels: z.array(S).nullable(),
  recommended_api: Str,
  apis: z.record(S, Api),
  controls: Controls,
  pricing: InternalPricing,
  cache: InternalCache,
  ...Flags,
});
export const Evidence = O({
  sources: z.array(O({ path: z.string(), when: When, citations: z.array(EvidenceSchema) })),
  changes: z.array(ProvenanceSchema),
  statements: z.array(O({ quantity: Quantity, when: When, statement: z.union([SourceValueSchema, PriceStatementSchema]) })),
  raw_prices: z.array(O({ meter: S, source: Source, pointer: S, original: z.json(), citations: z.array(EvidenceSchema) })),
  pi_values: z.array(PiValueSchema),
});
export const CacheSelection = O({
  retention_profile: z.enum(["short", "long"]),
  evaluation_ids: z.array(S).nonempty(),
  chosen: z.boolean(),
  lifetime_s: N,
  safe_s: Num,
  basis: z.enum(["measured", "documented", "none"]),
});
export const CacheEvaluation = O({
  ...CacheEvaluationSchema.shape,
  replaced_by: Str,
});
export const Evaluations = O({
  cache: z.array(CacheEvaluation),
  limits: z.array(MeasuredLimitSchema),
  cache_selections: z.array(CacheSelection),
  cache_proofs: z.array(LifetimeProofSchema),
});
export const InternalEntry = InternalModel.extend({
  description: Str,
  status: Str,
  origin: EntrySummary.shape.origin,
  verified: Day.nullable(),
  changed: SourceDates,
  evaluation_count: N,
  evidence: Evidence.optional(),
  evaluations: Evaluations.optional(),
});
export const Offer = ListingModelSchema.pick({
  id: true,
  entry: true,
  name: true,
  owner: true,
  canonical: true,
  released: true,
  context_window: true,
  max_input: true,
  max_output: true,
  aliases: true,
  variants: true,
  input_modalities: true,
  output_modalities: true,
  reasoning: true,
  web_search: true,
  plans: true,
  hidden: true,
  removed_on: true,
  listed_by: true,
}).extend({
  position: N,
  /**
   * Where each of the row's limits is from, as a reading states it: pi.dev with Pi's date where Pi's catalog gave the
   * listing the value, else listing with the listing's date. Null where the row states none. Build-only.
   */
  limit_stamps: O({ input_window: Stamp, max_output: Stamp }),
});
export const Pair = O({ provider: S, sign_in: z.enum(["api_key", "login"]), model: S });
export const InternalReading = InternalModel.extend({
  entry: z.boolean(),
  offers: z.array(Offer),
  pi: z.array(Pair),
  comparison: O({ input_window: Comparison, max_output: Comparison }),
  /** What each checked API accepts in a request (src/core/v3/request.ts). Absent: no checked API serves the model. */
  request: z.record(S, RequestFacts).optional(),
});
export const InternalProviderReadings = O({
  provider: Provider,
  listing: O({ basis: S, listed_at: Day.nullable() }).nullable(),
  readings: z.array(InternalReading),
});

export type InternalEntryJSON = z.infer<typeof InternalEntry>;
export type InternalReadingJSON = z.infer<typeof InternalReading>;
export type InternalProviderReadingsJSON = z.infer<typeof InternalProviderReadings>;
export type OfferJSON = z.infer<typeof Offer>;
export type EvidenceJSON = z.infer<typeof Evidence>;
export type EvaluationsJSON = z.infer<typeof Evaluations>;
export type WithheldJSON = z.infer<typeof Withheld>;
export type PairJSON = z.infer<typeof Pair>;
