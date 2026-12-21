// LiteLLM model catalog (BerriAI/litellm `model_prices_and_context_window.json`) integration:
// strict (provider, model, access_type) matching, exact decimal unit normalization, sourceless wire fills,
// strictly eligible missing limit & complete API-only price-card fills, manifest auditing, and conflict reporting.
//
// Publication invariants:
// 1. Emit `source: "litellm"` ONLY on reviewed, strictly eligible missing limits (`limits.input_window`,
//    `limits.max_output` on generative models) and complete API-only price cards (`price`), verified against the
//    approved field-level manifest; NEVER emit `cache.profiles[].source: "litellm"` or `request.*.source: "litellm"`.
// 2. NEVER synthesize cache TTLs (`retention_s`, `rely_on_s`, `cache.profiles[]`) from LiteLLM write-price tiers
//    (`*_above_1hr`, `*_above_12hr*`), `prompt_cache_min_tokens`, or `supports_prompt_caching`.
// 3. NEVER merge across access routes (`openai` != `openai-codex`, `anthropic` != `claude-subscription`,
//    `gemini` != `google-vertex`/`google-ai-ultra`, etc.) or import per-use pricing onto `subscription` entries.
// 4. NEVER overwrite existing measured, documented, withheld, or Pi facts — especially standard Google synchronous
//    `max_output: 65536` on Gemini 4 / Helium models where LiteLLM publishes the opt-in long-decode ceiling `1,048,576`.

export * from "./litellm/matching.ts";
export * from "./litellm/types.ts";
export * from "./litellm/phase0.ts";
