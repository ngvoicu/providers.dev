import { ext, type PublishedModel } from "../schema.ts";
import type { LitellmMatch } from "./matching.ts";
import type { Comparison } from "./report.ts";
import type { LitellmPriceCard } from "./types.ts";
import { priceParts } from "../policies.ts";
import { perTokenToPerMillion, pricesClose, isBogusZeroBasePrice, isBogusZeroCacheWrite } from "./matching.ts";

const NON_TEXT_PRICE_KINDS: ReadonlySet<string> = new Set([
  "embedding",
  "rerank",
  "reranking",
  "audio_speech",
  "audio_transcription",
  "speech",
  "transcription",
  "audio",
  "music",
  "image",
  "image_generation",
  "image_edit",
  "video",
  "video_generation",
  "ocr",
  "decision",
  "decisions",
  "moderation",
]);

function classifyPriceConflict(v3Price: number, llPrice: number, v3Source: string | null): string {
  if (v3Source === "providers.dev" || v3Source === "provider-docs") return `v3_verified_${v3Source}`;
  if (v3Price > 0) {
    const ratio = llPrice / v3Price;
    if (ratio >= 0.99 && ratio <= 1.01) return "tiny_rounding_under_1pct";
    if ((ratio >= 1.09 && ratio <= 1.11) || (ratio >= 0.9 && ratio <= 0.92)) return "approx_10pct_regional_or_fx";
    if (Math.abs(ratio - 0.5) < 0.02 || Math.abs(ratio - 2.0) < 0.02) return "2x_or_half_tier_or_cut";
  }
  return llPrice > v3Price ? "litellm_higher_stale_or_markup" : "litellm_lower_promo_or_v3_stale";
}

function extractTierInputRate(model: PublishedModel, predicate: (when: NonNullable<ReturnType<typeof ext>["pricing"]["rules"]>[number]["when"]) => boolean): number | null {
  const rules = ext(model).pricing.rules;
  if (!rules) return null;
  let rate: number | null = null;
  for (const rule of rules) {
    if (rule.when === null || !predicate(rule.when)) continue;
    if (rule.operation === "set" && rule.meter === "text.input" && rule.currency === "USD" && rule.unit?.name === "token" && rule.unit.quantity === 1_000_000) {
      rate = rule.amount;
    } else if (rule.operation === "multiply" && (rule.meter === "*" || rule.meter === "text.*" || rule.meter === "text.input")) {
      const derived = rule.resulting_rates?.find((item) => item.meter === "text.input");
      if (derived) rate = derived.amount;
    }
  }
  return rate;
}

const isSingleEqPredicate = (when: NonNullable<ReturnType<typeof ext>["pricing"]["rules"]>[number]["when"], field: string, expected: string | boolean): boolean =>
  when !== null && when.kind === "predicate" && when.field === field && when.op === "eq" && when.value === expected;

export interface PriceComparisonResult {
  tiers: string[];
  wholeCard: LitellmPriceCard | null;
}

export function comparePrices(stats: Comparison, match: LitellmMatch, model: PublishedModel): PriceComparisonResult {
  const x = ext(model);
  const rec = match.record;
  const modelType = typeof model.type === "string" ? model.type : null;
  const mode = typeof rec.mode === "string" ? rec.mode : null;

  const scale = (raw: unknown): number | null => {
    const result = perTokenToPerMillion(raw);
    if (result.floatDriftFixed) stats.floatDriftNormalized += 1;
    if (result.unitAnomaly) stats.unitAnomalies += 1;
    return result.value;
  };

  // PRICING (strictly API-only complete price cards; never overwrite higher sources or explicit withholding)
  const llInPrice = scale(rec.input_cost_per_token);
  const llOutPrice = scale(rec.output_cost_per_token);
  const llCacheRead = scale(rec.cache_read_input_token_cost);
  const llCacheWrite = scale(rec.cache_creation_input_token_cost);
  const llCacheWrite1h = scale(rec.cache_creation_input_token_cost_above_1hr);
  const llCacheWrite12h = scale(rec.cache_creation_input_token_cost_above_12hr);
  const llBatchIn = scale(rec.input_cost_per_token_batches);
  const llPriorityIn = scale(rec.input_cost_per_token_priority);
  const llFlexIn = scale(rec.input_cost_per_token_flex);

  let wholeCard: LitellmPriceCard | null = null;

  if (match.access !== "api") {
    if (llInPrice !== null || llOutPrice !== null) stats.subscriptionPricesExcluded += 1;
  } else {
    const parts = priceParts(x.pricing);
    const v3PriceSource = x.safe.price.source;
    const bogusBase = isBogusZeroBasePrice(match.model, modelType, mode, llInPrice, llOutPrice);
    if (bogusBase) stats.zeroBasePriceTraps += 1;

    const nonTextKind =
      (mode !== null && NON_TEXT_PRICE_KINDS.has(mode)) ||
      (modelType !== null && NON_TEXT_PRICE_KINDS.has(modelType));

    if (
      parts === null &&
      x.safe.price.source === null &&
      x.safe.price.sources.length === 0 &&
      (x.pricing.rules?.length ?? 0) === 0 &&
      llInPrice !== null &&
      llOutPrice !== null &&
      !bogusBase &&
      !nonTextKind
    ) {
      const cacheAllowed = x.cache.documented.support !== "unsupported";
      wholeCard = {
        input: llInPrice,
        output: llOutPrice,
        cache_read: cacheAllowed && llCacheRead !== null ? llCacheRead : null,
        cache_write: cacheAllowed && llCacheWrite !== null && !isBogusZeroCacheWrite(llCacheWrite, llInPrice) ? llCacheWrite : null,
      };
    }

    const v3InRate = parts?.input ?? null;
    const v3OutRate = parts?.output ?? null;
    const v3ReadRate = parts?.cache_read ?? null;

    if (v3InRate !== null && llInPrice !== null && !pricesClose(v3InRate, llInPrice)) {
      stats.priceConflicts.push({
        ref: match.ref,
        field: "input",
        v3_value: v3InRate,
        v3_source: v3PriceSource,
        litellm_value: llInPrice,
        litellm_key: match.litellmKey,
        date: match.date,
        cause: classifyPriceConflict(v3InRate, llInPrice, v3PriceSource),
      });
    }
    if (v3OutRate !== null && llOutPrice !== null && !pricesClose(v3OutRate, llOutPrice)) {
      stats.priceConflicts.push({
        ref: match.ref,
        field: "output",
        v3_value: v3OutRate,
        v3_source: v3PriceSource,
        litellm_value: llOutPrice,
        litellm_key: match.litellmKey,
        date: match.date,
        cause: classifyPriceConflict(v3OutRate, llOutPrice, v3PriceSource),
      });
    }
    if (llCacheRead !== null) {
      if (v3ReadRate === null && x.cache.documented.support !== "unsupported") {
        stats.candidateFills.push({
          ref: match.ref,
          field: "price.cache_read",
          value: llCacheRead,
          litellm_key: match.litellmKey,
          date: match.date,
          reason_not_emitted_phase0: "Single-source price card rule & Phase 0 released-client compatibility.",
        });
      } else if (v3ReadRate !== null && !pricesClose(v3ReadRate, llCacheRead)) {
        stats.priceConflicts.push({
          ref: match.ref,
          field: "cache_read",
          v3_value: v3ReadRate,
          v3_source: v3PriceSource,
          litellm_value: llCacheRead,
          litellm_key: match.litellmKey,
          date: match.date,
          cause: classifyPriceConflict(v3ReadRate, llCacheRead, v3PriceSource),
        });
      }
    }

    // Cache write base: reject $0 "no surcharge" trap (DeepSeek/Nova/ZAI).
    if (llCacheWrite !== null) {
      if (isBogusZeroCacheWrite(llCacheWrite, llInPrice)) {
        stats.zeroCacheWriteTraps += 1;
      } else {
        const v3WriteBase = parts?.cache_write ?? parts?.cache_write_lifetimes.find((item) => item.lifetime_s === 300 || item.lifetime_s === 1800)?.price ?? null;
        if (v3WriteBase !== null && !pricesClose(v3WriteBase, llCacheWrite)) {
          stats.priceConflicts.push({
            ref: match.ref,
            field: "cache_write_base",
            v3_value: v3WriteBase,
            v3_source: v3PriceSource,
            litellm_value: llCacheWrite,
            litellm_key: match.litellmKey,
            date: match.date,
            cause: classifyPriceConflict(v3WriteBase, llCacheWrite, v3PriceSource),
          });
        }
      }
    }
    if (llCacheWrite1h !== null) {
      const v3Write1h = parts?.cache_write_lifetimes.find((item) => item.lifetime_s === 3600)?.price ?? null;
      if (v3Write1h !== null && !pricesClose(v3Write1h, llCacheWrite1h)) {
        stats.priceConflicts.push({
          ref: match.ref,
          field: "cache_write_1h",
          v3_value: v3Write1h,
          v3_source: v3PriceSource,
          litellm_value: llCacheWrite1h,
          litellm_key: match.litellmKey,
          date: match.date,
          cause: classifyPriceConflict(v3Write1h, llCacheWrite1h, v3PriceSource),
        });
      }
    }
    if (llCacheWrite12h !== null) {
      const v3Write12h = parts?.cache_write_lifetimes.find((item) => item.lifetime_s === 43_200)?.price ?? null;
      if (v3Write12h !== null && !pricesClose(v3Write12h, llCacheWrite12h)) {
        stats.priceConflicts.push({
          ref: match.ref,
          field: "cache_write_12h",
          v3_value: v3Write12h,
          v3_source: v3PriceSource,
          litellm_value: llCacheWrite12h,
          litellm_key: match.litellmKey,
          date: match.date,
          cause: classifyPriceConflict(v3Write12h, llCacheWrite12h, v3PriceSource),
        });
      }
    }

    // Long-context tiers (`input_cost_per_token_above_<N>k_tokens`).
    const llLongContext: Record<string, number> = {};
    for (const [field, rawVal] of Object.entries(rec)) {
      const hit = /^input_cost_per_token_above_(\d+)k_tokens$/.exec(field);
      if (!hit) continue;
      const scaledRate = scale(rawVal);
      if (scaledRate !== null) llLongContext[String(Number.parseInt(hit[1]!, 10) * 1000)] = scaledRate;
    }
    if (Object.keys(llLongContext).length > 0) {
      const v3LongContext: Record<string, number> = {};
      for (const tier of parts?.tiers ?? []) {
        if (tier.input !== null) v3LongContext[String(tier.input_tokens_above)] = tier.input;
      }
      if (Object.keys(v3LongContext).length === 0) {
        stats.candidateFills.push({
          ref: match.ref,
          field: "price.long_context",
          value: llLongContext,
          litellm_key: match.litellmKey,
          date: match.date,
          reason_not_emitted_phase0: "Single-source price card rule & Phase 0 released-client compatibility.",
        });
      } else {
        const sameKeys = Object.keys(llLongContext).length === Object.keys(v3LongContext).length &&
          Object.keys(llLongContext).every((k) => Object.hasOwn(v3LongContext, k) && pricesClose(v3LongContext[k]!, llLongContext[k]!));
        if (!sameKeys) {
          stats.priceConflicts.push({
            ref: match.ref,
            field: "long_context",
            v3_value: v3LongContext,
            v3_source: v3PriceSource,
            litellm_value: llLongContext,
            litellm_key: match.litellmKey,
            date: match.date,
            cause: "long_context_threshold_or_rate_mismatch",
          });
        }
      }
    }

    // Tier pricing comparisons (batch, priority, flex).
    const tierChecks: Array<{
      field: "batch" | "priority" | "flex";
      llRate: number | null;
      v3Rate: number | null;
    }> = [
      { field: "batch", llRate: llBatchIn, v3Rate: extractTierInputRate(model, (when) => isSingleEqPredicate(when, "request.batch", true)) },
      { field: "priority", llRate: llPriorityIn, v3Rate: extractTierInputRate(model, (when) => isSingleEqPredicate(when, "request.service_tier", "priority")) },
      { field: "flex", llRate: llFlexIn, v3Rate: extractTierInputRate(model, (when) => isSingleEqPredicate(when, "request.service_tier", "flex")) },
    ];
    for (const { field, llRate, v3Rate } of tierChecks) {
      if (llRate === null) continue;
      if (v3Rate === null) {
        stats.candidateFills.push({
          ref: match.ref,
          field: `price.${field}`,
          value: llRate,
          litellm_key: match.litellmKey,
          date: match.date,
          reason_not_emitted_phase0: "Single-source price card rule & Phase 0 released-client compatibility.",
        });
      } else if (!pricesClose(v3Rate, llRate)) {
        stats.priceConflicts.push({
          ref: match.ref,
          field,
          v3_value: v3Rate,
          v3_source: v3PriceSource,
          litellm_value: llRate,
          litellm_key: match.litellmKey,
          date: match.date,
          cause: classifyPriceConflict(v3Rate, llRate, v3PriceSource),
        });
      }
    }
  }

  const llTiers: string[] = [];
  if (llFlexIn !== null) llTiers.push("flex");
  if (llPriorityIn !== null) llTiers.push("priority");
  return { tiers: llTiers, wholeCard };
}
