// The shape of what the build makes of the dataset (data/published/build/), written once: the tests check every published
// object against these definitions, and the build what it takes from Pi (scripts/lib/pi-fence.ts). The v3 API has a
// contract of its own, src/core/v3/contract.ts. Each schema is tied to the TypeScript type the code uses (`satisfies`),
// so the two cannot drift apart. Build-time and server only: nothing in the browser imports this file.
//
// One rule for everything providers.dev publishes of its own: every object has all of its keys. A value that is not
// known is null and a list with nothing in it is empty; no key is left out. So none of these schemas has an optional
// field. Only the models.dev part of an entry or a provider keeps models.dev's shape, where a field can be absent.

export { SourceDatesSchema, EvidenceSchema, ProvenanceSchema, ErrorSchema } from "./contract/common.ts";
export { CacheResultSchema, EvaluationProofSchema, LifetimeProofSchema, CacheEvaluationSchema, CacheLifetimeItemSchema, SafeLifetimeSchema, CacheLifetimeRecordSchema, CacheFindingRunSchema, CacheFindingSchema, EntryCacheSchema } from "./contract/cache.ts";
export { MeasuredLimitSchema, InputWindowMeasurementSchema, InputWindowSchema, SourceValueSchema, UnknownReasonSchema, SafeValueSchema, CacheWriteLifetimeSchema, PriceTierSchema, PriceStatementSchema, SafePriceSchema, SafeValuesSchema, PiStatementsSchema } from "./contract/values.ts";
export { PiCostTierSchema, PiCostSchema, PiDifferenceSchema, PiValueSchema, PiBlockSchema, PiSummarySchema, PiProviderAccessSchema, PiProviderSchema } from "./contract/pi.ts";
export { ApiTwinSchema, ApiTwinUnknownSchema, EffortFromSchema, EffortOfApiSchema, EffortSchema, EntryExtensionSchema, ProviderExtensionSchema, RateInEffectSchema, PriceChangeSchema, ServiceTierPriceSchema, PriceAtPublicationSchema, EntrySummarySchema, ProviderSummarySchema, ModelInputWindowEndSchema, CanonicalModelSchema, EntrySchema, ProviderSchema, CacheEvaluationRecordSchema, LimitEvaluationRecordSchema } from "./contract/entry.ts";
export { ListingReasoningSchema, ListingReasoningSourcesSchema, ListingSourcesSchema, ListingModelSchema, ListingListSchema, ListingListsSchema, ListingSchema } from "./contract/listings.ts";
export { MetaSchema } from "./contract/meta.ts";
export { FacetsSchema, CorrectionSchema, DocumentationSchema } from "./contract/readings.ts";
