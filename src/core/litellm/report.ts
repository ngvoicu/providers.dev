import { LITELLM_SOURCE, type LitellmMatch } from "./matching.ts";
import type {
  LitellmCacheThresholdItem,
  LitellmCandidateFill,
  LitellmCapabilityConflict,
  LitellmLimitConflict,
  LitellmLongDecodeCondition,
  LitellmPhase0Plan,
  LitellmPriceConflict,
  LitellmReport,
} from "./types.ts";

export function createComparison() {
  return {
    matchedProviders: new Set<string>(),
    matchedApi: 0,
    matchedSubscription: 0,
    subscriptionPricesExcluded: 0,
    zeroCacheWriteTraps: 0,
    zeroBasePriceTraps: 0,
    withheldLimitsPreserved: 0,
    nonGenerativeOutputRejected: 0,
    cacheSupportNoWithheld: 0,
    floatDriftNormalized: 0,
    unitAnomalies: 0,
    ignored1h: 0,
    ignored12h: 0,
    ignoredMinTokens: 0,
    ignoredSupportCaching: 0,
    limitConflicts: [] as LitellmLimitConflict[],
    longDecodeConditions: [] as LitellmLongDecodeCondition[],
    priceConflicts: [] as LitellmPriceConflict[],
    cacheThresholds: [] as LitellmCacheThresholdItem[],
    capabilityConflicts: [] as LitellmCapabilityConflict[],
    candidateFills: [] as LitellmCandidateFill[],
  };
}

export type Comparison = ReturnType<typeof createComparison>;

export function countMatch(stats: Comparison, match: LitellmMatch): void {
  stats.matchedProviders.add(match.provider);
  if (match.access === "api") stats.matchedApi += 1;
  else stats.matchedSubscription += 1;

  const rec = match.record;
  // Count non-TTL fields present in LiteLLM that MUST NEVER produce cache TTLs or profiles.
  if (rec.cache_creation_input_token_cost_above_1hr !== undefined && rec.cache_creation_input_token_cost_above_1hr !== null) stats.ignored1h += 1;
  if (
    (rec.cache_creation_input_token_cost_above_12hr !== undefined && rec.cache_creation_input_token_cost_above_12hr !== null) ||
    Object.keys(rec).some((key) => key.includes("_above_12hr") && rec[key] !== null && rec[key] !== undefined)
  ) {
    stats.ignored12h += 1;
  }
  if (typeof rec.prompt_cache_min_tokens === "number" && rec.prompt_cache_min_tokens > 0) stats.ignoredMinTokens += 1;
  if (typeof rec.supports_prompt_caching === "boolean") stats.ignoredSupportCaching += 1;
}

export function buildReport(
  stats: Comparison,
  matchedEntries: number,
  snapshotMeta: LitellmReport["snapshot"],
  { cacheSupportYes, serviceTiers, effortDefault, inputWindow, maxOutput, price }: Omit<LitellmPhase0Plan, "report" | "approvedSources">,
): LitellmReport {
  return {
    schema: 1,
    source: LITELLM_SOURCE,
    snapshot: snapshotMeta,
    totals: {
      matched_entries: matchedEntries,
      matched_api: stats.matchedApi,
      matched_subscription: stats.matchedSubscription,
      matched_providers: stats.matchedProviders.size,
      phase0_fills: {
        cache_support_yes: cacheSupportYes.size,
        service_tiers: serviceTiers.size,
        effort_default: effortDefault.size,
        total: cacheSupportYes.size + serviceTiers.size + effortDefault.size,
      },
      phase1_fills: {
        input_window: inputWindow.size,
        max_output: maxOutput.size,
        price: price.size,
        total: inputWindow.size + maxOutput.size + price.size,
      },
      conflicts: {
        input_window: stats.limitConflicts.filter((item) => item.field === "input_window").length,
        max_output: stats.limitConflicts.filter((item) => item.field === "max_output").length,
        long_decode_separate: stats.longDecodeConditions.length,
        price_input: stats.priceConflicts.filter((item) => item.field === "input").length,
        price_output: stats.priceConflicts.filter((item) => item.field === "output").length,
        price_cache_read: stats.priceConflicts.filter((item) => item.field === "cache_read").length,
        price_cache_write: stats.priceConflicts.filter((item) => item.field.startsWith("cache_write")).length,
        price_tiers: stats.priceConflicts.filter((item) => item.field === "long_context" || item.field === "batch" || item.field === "priority" || item.field === "flex").length,
        cache_thresholds_ambiguous_or_conflict: stats.cacheThresholds.filter((item) => item.classification !== "unambiguous_candidate").length,
        capabilities: stats.capabilityConflicts.length,
      },
      rejected_traps: {
        subscription_prices_excluded: stats.subscriptionPricesExcluded,
        zero_cache_write_traps: stats.zeroCacheWriteTraps,
        zero_base_price_traps: stats.zeroBasePriceTraps,
        withheld_limits_preserved: stats.withheldLimitsPreserved,
        non_generative_output_limits_rejected: stats.nonGenerativeOutputRejected,
        cache_support_no_withheld: stats.cacheSupportNoWithheld,
        float_drift_normalized: stats.floatDriftNormalized,
        unit_anomalies: stats.unitAnomalies,
      },
      non_ttl_fields_ignored: {
        cache_write_above_1hr: stats.ignored1h,
        cache_write_above_12hr: stats.ignored12h,
        prompt_cache_min_tokens: stats.ignoredMinTokens,
        supports_prompt_caching: stats.ignoredSupportCaching,
        emitted_cache_ttls: 0,
      },
    },
    fills: {
      cache_support: [...cacheSupportYes.values()],
      service_tiers: [...serviceTiers.values()],
      effort_default: [...effortDefault.values()],
      input_window: [...inputWindow.values()],
      max_output: [...maxOutput.values()],
      price: [...price.values()],
    },
    conflicts: {
      limits: stats.limitConflicts,
      long_decode: stats.longDecodeConditions,
      pricing: stats.priceConflicts,
      cache_thresholds: stats.cacheThresholds,
      capabilities: stats.capabilityConflicts,
    },
    candidate_fills: stats.candidateFills,
  };
}
