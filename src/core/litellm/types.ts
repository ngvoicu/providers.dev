import type { LITELLM_SOURCE } from "./matching.ts";

export interface LitellmPriceCard {
  input: number;
  output: number;
  cache_read: number | null;
  cache_write: number | null;
}

export interface LitellmApprovedSource {
  /** Exact V3 reading field path: `<provider>/<model>#limits.input_window` | `#limits.max_output` | `#price`. */
  path: string;
  ref: string;
  field: "limits.input_window" | "limits.max_output" | "price";
  value: number | LitellmPriceCard;
  date: string;
  litellm_key: string;
}

export interface LitellmFillItem<T> {
  ref: string;
  litellm_key: string;
  source: typeof LITELLM_SOURCE;
  date: string;
  value: T;
}

export interface LitellmLimitConflict {
  ref: string;
  field: "input_window" | "max_output";
  v3_value: number;
  v3_source: string | null;
  litellm_value: number;
  litellm_key: string;
  date: string;
  cause: string;
}

export interface LitellmLongDecodeCondition {
  ref: string;
  standard_max_output: number;
  standard_source: string | null;
  long_decode_max_output: number;
  supports_continuation: boolean;
  litellm_key: string;
  date: string;
  note: string;
}

export interface LitellmPriceConflict {
  ref: string;
  field: "input" | "output" | "cache_read" | "cache_write_base" | "cache_write_1h" | "cache_write_12h" | "long_context" | "batch" | "priority" | "flex";
  v3_value: number | Record<string, number>;
  v3_source: string | null;
  litellm_value: number | Record<string, number>;
  litellm_key: string;
  date: string;
  cause: string;
}

export interface LitellmCacheThresholdItem {
  ref: string;
  litellm_min_tokens: number;
  v3_implicit_supported: boolean;
  v3_explicit_supported: boolean;
  v3_implicit_min_tokens: number | null;
  v3_explicit_min_tokens: number | null;
  classification: "mode_ambiguous" | "matches_one_conflicts_other" | "conflict" | "unambiguous_candidate";
  litellm_key: string;
  date: string;
  note: string;
}

export interface LitellmCapabilityConflict {
  ref: string;
  field: "cache.support" | "effort_levels" | "effort_default" | "service_tiers" | "structured_output";
  v3_value: unknown;
  litellm_value: unknown;
  litellm_key: string;
  date: string;
}

export interface LitellmCandidateFill {
  ref: string;
  field: string;
  value: unknown;
  litellm_key: string;
  date: string;
  reason_not_emitted_phase0: string;
}

export interface LitellmReport {
  schema: 1;
  source: typeof LITELLM_SOURCE;
  snapshot: {
    fetched_at: string;
    checked_at: string;
    sha256: string;
    providers: number;
    models: number;
  };
  totals: {
    matched_entries: number;
    matched_api: number;
    matched_subscription: number;
    matched_providers: number;
    phase0_fills: {
      cache_support_yes: number;
      service_tiers: number;
      effort_default: number;
      total: number;
    };
    phase1_fills: {
      input_window: number;
      max_output: number;
      price: number;
      total: number;
    };
    conflicts: {
      input_window: number;
      max_output: number;
      long_decode_separate: number;
      price_input: number;
      price_output: number;
      price_cache_read: number;
      price_cache_write: number;
      price_tiers: number;
      cache_thresholds_ambiguous_or_conflict: number;
      capabilities: number;
    };
    rejected_traps: {
      subscription_prices_excluded: number;
      zero_cache_write_traps: number;
      zero_base_price_traps: number;
      withheld_limits_preserved: number;
      non_generative_output_limits_rejected: number;
      cache_support_no_withheld: number;
      float_drift_normalized: number;
      unit_anomalies: number;
    };
    non_ttl_fields_ignored: {
      cache_write_above_1hr: number;
      cache_write_above_12hr: number;
      prompt_cache_min_tokens: number;
      supports_prompt_caching: number;
      emitted_cache_ttls: 0;
    };
  };
  fills: {
    cache_support: LitellmFillItem<"yes">[];
    service_tiers: LitellmFillItem<string[]>[];
    effort_default: LitellmFillItem<string>[];
    input_window: LitellmFillItem<number>[];
    max_output: LitellmFillItem<number>[];
    price: LitellmFillItem<LitellmPriceCard>[];
  };
  conflicts: {
    limits: LitellmLimitConflict[];
    long_decode: LitellmLongDecodeCondition[];
    pricing: LitellmPriceConflict[];
    cache_thresholds: LitellmCacheThresholdItem[];
    capabilities: LitellmCapabilityConflict[];
  };
  candidate_fills: LitellmCandidateFill[];
}

export interface LitellmPhase0Plan {
  /** Sourceless `cache.support: "yes"` fills (bare `{ support: "yes" }`, ZERO TTLs). */
  cacheSupportYes: Map<string, LitellmFillItem<"yes">>;
  /** Sourceless `service_tiers` fills (API entries only, conflict-free). */
  serviceTiers: Map<string, LitellmFillItem<string[]>>;
  /** Sourceless `effort_default` fills (within known `effort_levels`, non-empty `apis`, conflict-free). */
  effortDefault: Map<string, LitellmFillItem<string>>;
  /** Strictly eligible missing `limits.input_window` fills (preserves source `"litellm"`, date, and route). */
  inputWindow: Map<string, LitellmFillItem<number>>;
  /** Strictly eligible missing `limits.max_output` fills (generative outputs only, never opt-in long-decode ceilings). */
  maxOutput: Map<string, LitellmFillItem<number>>;
  /** Strictly eligible missing complete API-only price cards (`input` + `output`, optional non-bogus cache rates). */
  price: Map<string, LitellmFillItem<LitellmPriceCard>>;
  /** Reviewed field-level manifest of every approved `"litellm"` V3 source emission for publication auditing. */
  approvedSources: Map<string, LitellmApprovedSource>;
  /** Complete structured internal report (never served publicly under /api/v3). */
  report: LitellmReport;
}
