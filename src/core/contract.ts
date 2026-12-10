// The API contract: the shape of everything the API returns, written once. The OpenAPI document and the field tables
// of the documentation are generated from these definitions, and the tests check every published object against them.
// Each schema is tied to the TypeScript type the code uses (`satisfies`), so the two cannot drift apart.
// Build-time and server only: nothing in the browser imports this file.
//
// One rule for everything providers.dev publishes of its own: every object has all of its keys. A value that is not
// known is null and a list with nothing in it is empty; no key is left out. So none of these schemas has an optional
// field. Only the models.dev part of an entry or a provider keeps models.dev's shape, where a field can be absent.

import { CacheDocumentationSchema, CacheModeDocumentationSchema, CacheRetentionSchema } from "./cache-contract.ts";
import { ApiEndpointSchema, CapabilitiesSchema, CachePriceSchema, CostSchema, DocumentedCacheSchema, PriceConditionSchema, TextPriceSchema } from "./metadata-contract.ts";
import { BillingUnitSchema, ConditionSchema, PolicyEvidenceSchema, PricingRuleSchema, PricingSchema, RequestBindingSchema, RequestControlSchema, RequestControlsSchema, RequestOptionSchema, RequestSettingSchema } from "./policy-contract.ts";
import { WorkdayBenchmarkSchema, WorkdayRunSchema, WorkdayScenarioSchema } from "./workday.ts";
import { EvidenceSchema, ProvenanceSchema, ErrorSchema } from "./contract/common.ts";
import { CacheResultSchema, EvaluationProofSchema, LifetimeProofSchema, CacheEvaluationSchema, CacheLifetimeItemSchema, SafeLifetimeSchema, CacheLifetimeRecordSchema, CacheFindingRunSchema, CacheFindingSchema, EntryCacheSchema } from "./contract/cache.ts";
import { MeasuredLimitSchema, InputWindowMeasurementSchema, InputWindowSchema, SourceValueSchema, SafeValueSchema, CacheWriteLifetimeSchema, PriceTierSchema, PriceStatementSchema, SafePriceSchema, SafeValuesSchema } from "./contract/values.ts";
import { PiCostTierSchema, PiCostSchema, PiDifferenceSchema, PiValueSchema, PiBlockSchema, PiSummarySchema, PiProviderAccessSchema, PiProviderSchema } from "./contract/pi.ts";
import { ApiTwinSchema, ApiTwinUnknownSchema, EffortFromSchema, EffortOfApiSchema, EffortSchema, EntryExtensionSchema, ProviderExtensionSchema, RateInEffectSchema, PriceChangeSchema, ServiceTierPriceSchema, PriceAtPublicationSchema, EntrySummarySchema, ProviderSummarySchema, ModelInputWindowEndSchema, CanonicalModelSchema, CanonicalModelDetailSchema, EntrySchema, ProviderSchema, CacheEvaluationRecordSchema, LimitEvaluationRecordSchema } from "./contract/entry.ts";
import { ListingReasoningSchema, ListingReasoningSourcesSchema, ListingSourcesSchema, ListingModelSchema, ListingListSchema, ListingListsSchema, ListingSchema } from "./contract/listings.ts";
import { MetaSchema } from "./contract/meta.ts";
import { FacetsSchema, ReadingLimitSchema, ReadingLifetimeSchema, PriceRowSchema, PricePeriodSchema, ReadingSchema, ProviderReadingsSchema, CorrectionSchema, DocumentationSchema } from "./contract/readings.ts";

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

export { SourceDatesSchema, EvidenceSchema, ProvenanceSchema, BriefMetaSchema, pageOf, one, ErrorSchema } from "./contract/common.ts";
export { CacheResultSchema, EvaluationProofSchema, LifetimeProofSchema, CacheEvaluationSchema, CacheLifetimeItemSchema, SafeLifetimeSchema, CacheLifetimeRecordSchema, CacheFindingRunSchema, CacheFindingSchema, EntryCacheSchema } from "./contract/cache.ts";
export { MeasuredLimitSchema, InputWindowMeasurementSchema, InputWindowSchema, SourceValueSchema, UnknownReasonSchema, SafeValueSchema, CacheWriteLifetimeSchema, PriceTierSchema, PriceStatementSchema, SafePriceSchema, SafeValuesSchema, PiStatementsSchema } from "./contract/values.ts";
export { PiCostTierSchema, PiCostSchema, PiDifferenceSchema, PiValueSchema, PiBlockSchema, PiSummarySchema, PiProviderAccessSchema, PiProviderSchema } from "./contract/pi.ts";
export { ApiTwinSchema, ApiTwinUnknownSchema, EffortFromSchema, EffortOfApiSchema, EffortSchema, EntryExtensionSchema, ProviderExtensionSchema, RateInEffectSchema, PriceChangeSchema, ServiceTierPriceSchema, PriceAtPublicationSchema, EntrySummarySchema, ProviderSummarySchema, ModelInputWindowEndSchema, CanonicalModelSchema, CanonicalModelDetailSchema, EntrySchema, ProviderSchema, CacheEvaluationRecordSchema, LimitEvaluationRecordSchema, EntryDetailSchema, ProviderDetailSchema } from "./contract/entry.ts";
export { ListingReasoningSchema, ListingReasoningSourcesSchema, ListingSourcesSchema, ListingModelSchema, ListingListSchema, ListingListsSchema, ListingSchema } from "./contract/listings.ts";
export { MetaSchema } from "./contract/meta.ts";
export { FacetsSchema, ReadingLimitSchema, ReadingLifetimeSchema, PriceRowSchema, PricePeriodSchema, ReadingSchema, ProviderReadingsSchema, CorrectionSchema, DocumentationSchema } from "./contract/readings.ts";
export { HttpUrl } from "./http-url.ts";
export { CacheRetentionSchema } from "./cache-contract.ts";
