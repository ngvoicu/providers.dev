import { ext, type PublishedModel } from "../schema.ts";
import type { LitellmMatch } from "./matching.ts";
import type { Comparison } from "./report.ts";
import type { LitellmRecord } from "./matching.ts";

const isPositiveInt = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

function isGeminiLongDecode(modelId: string, v3MaxOutput: number, llMaxOutput: number, record: LitellmRecord): boolean {
  return (
    v3MaxOutput === 65_536 &&
    llMaxOutput === 1_048_576 &&
    (modelId.includes("gemini-4") || modelId.includes("gemini-helium") || record.supports_continuation === true)
  );
}

function classifyInputWindowConflict(v3In: number, llIn: number, v3Out: number | null, v3Source: string | null): string {
  if (v3Out !== null && llIn === v3In + v3Out) return "litellm_unified_vs_v3_input_cap";
  if (v3Out !== null && v3In === llIn + v3Out) return "v3_unified_vs_litellm_input_minus_output";
  if (Math.abs(v3In - llIn) / Math.max(v3In, llIn) <= 0.05 && (v3In % 1000 === 0) !== (llIn % 1000 === 0)) {
    return "decimal_vs_binary_k_rounding";
  }
  if (v3Source === "measured" || v3Source === "providers.dev" || v3Source === "provider-docs") {
    return `v3_verified_${v3Source}_overrides_litellm`;
  }
  return llIn > v3In ? "litellm_higher_than_v3" : "litellm_lower_than_v3";
}

function classifyMaxOutputConflict(v3Out: number, llOut: number, v3In: number | null, v3Source: string | null): string {
  if (v3In !== null && llOut === v3In && llOut > v3Out) return "litellm_sets_output_eq_context_window";
  if (v3Source === "measured" || v3Source === "providers.dev" || v3Source === "provider-docs") {
    return `v3_verified_${v3Source}_overrides_litellm`;
  }
  if (Math.abs(v3Out - llOut) / Math.max(v3Out, llOut) <= 0.05 && (v3Out % 1000 === 0) !== (llOut % 1000 === 0)) {
    return "decimal_vs_binary_k_rounding";
  }
  return llOut > v3Out ? "litellm_higher_than_v3" : "litellm_lower_than_v3";
}

export function compareLimits(stats: Comparison, match: LitellmMatch, model: PublishedModel): void {
  const x = ext(model);
  const rec = match.record;
  const modelType = typeof model.type === "string" ? model.type : null;
  const mode = typeof rec.mode === "string" ? rec.mode : null;

  // LIMITS (report only in Phase 0; NEVER emit source: "litellm" on V3 limits!)
  const v3In = x.safe.input_window.value;
  const v3InSource = x.safe.input_window.source;
  const v3Out = x.safe.max_output.value;
  const v3OutSource = x.safe.max_output.source;
  const llIn = isPositiveInt(rec.max_input_tokens) ? rec.max_input_tokens : null;
  const llOut = isPositiveInt(rec.max_output_tokens) ? rec.max_output_tokens : null;

  if (v3In === null && llIn !== null) {
    const withheld = x.safe.input_window.sources.some((s) => s.withheld && s.source === x.safe.input_window.source);
    if (withheld) {
      stats.withheldLimitsPreserved += 1;
    } else {
      stats.candidateFills.push({
        ref: match.ref,
        field: "limits.input_window",
        value: llIn,
        litellm_key: match.litellmKey,
        date: match.date,
        reason_not_emitted_phase0: "Phase 0 never emits source:'litellm' on V3 limits (released-client compatibility).",
      });
    }
  } else if (v3In !== null && llIn !== null && v3In !== llIn) {
    stats.limitConflicts.push({
      ref: match.ref,
      field: "input_window",
      v3_value: v3In,
      v3_source: v3InSource,
      litellm_value: llIn,
      litellm_key: match.litellmKey,
      date: match.date,
      cause: classifyInputWindowConflict(v3In, llIn, v3Out, v3InSource),
    });
  }

  if (v3Out === null && llOut !== null) {
    if (mode === "rerank" || mode === "embedding" || modelType === "rerank" || modelType === "embedding") {
      stats.nonGenerativeOutputRejected += 1;
    } else {
      stats.candidateFills.push({
        ref: match.ref,
        field: "limits.max_output",
        value: llOut,
        litellm_key: match.litellmKey,
        date: match.date,
        reason_not_emitted_phase0: "Phase 0 never emits source:'litellm' on V3 limits (released-client compatibility).",
      });
    }
  } else if (v3Out !== null && llOut !== null && v3Out !== llOut) {
    if (isGeminiLongDecode(match.model, v3Out, llOut, rec)) {
      stats.longDecodeConditions.push({
        ref: match.ref,
        standard_max_output: v3Out,
        standard_source: v3OutSource,
        long_decode_max_output: llOut,
        supports_continuation: rec.supports_continuation === true,
        litellm_key: match.litellmKey,
        date: match.date,
        note: "Opt-in multi-hop long-decode output ceiling within unified 1M context window; standard synchronous limits.max_output stays 65,536, and cache.long_profile / long cache retention is completely separate and untouched.",
      });
    } else {
      stats.limitConflicts.push({
        ref: match.ref,
        field: "max_output",
        v3_value: v3Out,
        v3_source: v3OutSource,
        litellm_value: llOut,
        litellm_key: match.litellmKey,
        date: match.date,
        cause: classifyMaxOutputConflict(v3Out, llOut, v3In, v3OutSource),
      });
    }
  }
}

export function compareCacheThreshold(stats: Comparison, match: LitellmMatch, model: PublishedModel): void {
  const x = ext(model);
  const rec = match.record;
  // `prompt_cache_min_tokens`: mode-ambiguous scalar — NEVER auto-applied across implicit/explicit, NEVER creates TTLs!
  if (typeof rec.prompt_cache_min_tokens === "number" && Number.isFinite(rec.prompt_cache_min_tokens) && rec.prompt_cache_min_tokens > 0) {
    const llMin = Math.round(rec.prompt_cache_min_tokens);
    const imp = x.cache.documented.modes.implicit;
    const exp = x.cache.documented.modes.explicit;
    const impMin = imp.min_tokens;
    const expMin = exp.min_tokens;
    const impOn = imp.support === "supported";
    const expOn = exp.support === "supported";

    if (impMin !== null || expMin !== null) {
      if (impMin === llMin || expMin === llMin) {
        if (impMin !== null && expMin !== null && impMin !== expMin) {
          stats.cacheThresholds.push({
            ref: match.ref,
            litellm_min_tokens: llMin,
            v3_implicit_supported: impOn,
            v3_explicit_supported: expOn,
            v3_implicit_min_tokens: impMin,
            v3_explicit_min_tokens: expMin,
            classification: "matches_one_conflicts_other",
            litellm_key: match.litellmKey,
            date: match.date,
            note: `Un-moded scalar ${llMin} matches one mode but conflicts with the other (implicit=${impMin}, explicit=${expMin}).`,
          });
        }
      } else {
        stats.cacheThresholds.push({
          ref: match.ref,
          litellm_min_tokens: llMin,
          v3_implicit_supported: impOn,
          v3_explicit_supported: expOn,
          v3_implicit_min_tokens: impMin,
          v3_explicit_min_tokens: expMin,
          classification: "conflict",
          litellm_key: match.litellmKey,
          date: match.date,
          note: `Preserved V3 threshold (implicit=${impMin ?? "none"}, explicit=${expMin ?? "none"}) over un-moded LiteLLM scalar ${llMin}.`,
        });
      }
    } else if (impOn && expOn) {
      stats.cacheThresholds.push({
        ref: match.ref,
        litellm_min_tokens: llMin,
        v3_implicit_supported: true,
        v3_explicit_supported: true,
        v3_implicit_min_tokens: null,
        v3_explicit_min_tokens: null,
        classification: "mode_ambiguous",
        litellm_key: match.litellmKey,
        date: match.date,
        note: `Both implicit and explicit caching are enabled without min_tokens; un-moded LiteLLM scalar ${llMin} is NOT blindly applied to either mode.`,
      });
    } else if (impOn !== expOn) {
      stats.cacheThresholds.push({
        ref: match.ref,
        litellm_min_tokens: llMin,
        v3_implicit_supported: impOn,
        v3_explicit_supported: expOn,
        v3_implicit_min_tokens: null,
        v3_explicit_min_tokens: null,
        classification: "unambiguous_candidate",
        litellm_key: match.litellmKey,
        date: match.date,
        note: `Single active mode (${impOn ? "implicit" : "explicit"}); recorded as candidate only (emits 0 cache TTLs).`,
      });
    }
  }
}
