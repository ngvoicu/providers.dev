// LiteLLM model catalog (BerriAI/litellm `model_prices_and_context_window.json`) Phase 0 integration:
// strict (provider, model, access_type) matching, exact decimal unit normalization, sourceless Phase 0 V3 wire fills,
// and structured internal conflict / candidate-fill reporting.
//
// Publication invariants:
// 1. NEVER emit `source: "litellm"` on any V3 wire `limits.*.source`, `price.source`, or `cache.profiles[].source`
//    (released Go Provimux v8.1.25-pmx.3 and pi-provimux@105.1.7 / pi-cache-keeper@0.14.0 enforce a closed 6-value
//    enum and abort the entire catalog refresh atomically on unknown sources).
// 2. NEVER synthesize cache TTLs (`retention_s`, `rely_on_s`, `cache.profiles[]`) from LiteLLM write-price tiers
//    (`*_above_1hr`, `*_above_12hr*`), `prompt_cache_min_tokens`, or `supports_prompt_caching`.
// 3. NEVER merge across access routes (`openai` != `openai-codex`, `anthropic` != `claude-subscription`,
//    `gemini` != `google-vertex`/`google-ai-ultra`, etc.) or import per-use pricing onto `subscription` entries.
// 4. NEVER overwrite V3 limits or pricing — especially standard Google synchronous `max_output: 65536` on Gemini 4
//    models where LiteLLM publishes the opt-in multi-hop long-decode ceiling `1,048,576`.

export * from "./litellm/matching.ts";
export * from "./litellm/types.ts";
export * from "./litellm/phase0.ts";
