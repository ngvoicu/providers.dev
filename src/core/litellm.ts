// LiteLLM model catalog (BerriAI/litellm `model_prices_and_context_window.json`) Phase 0 integration:
// strict (provider, model, access_type) matching, exact decimal unit normalization, sourceless Phase 0 V3 wire fills,
// and structured internal conflict / candidate-fill reporting.
//
// HARD INVARIANTS (m-6028 #2 & #3, T-1920 / M-91):
// 1. NEVER emit `source: "litellm"` on any V3 wire `limits.*.source`, `price.source`, or `cache.profiles[].source`
//    (released Go Provimux v8.1.25-pmx.3 and pi-provimux@105.1.7 / pi-cache-keeper@0.14.0 enforce a closed 6-value
//    enum and abort the entire catalog refresh atomically on unknown sources).
// 2. NEVER synthesize cache TTLs (`retention_s`, `rely_on_s`, `cache.profiles[]`) from LiteLLM write-price tiers
//    (`*_above_1hr`, `*_above_12hr*`), `prompt_cache_min_tokens`, or `supports_prompt_caching`.
// 3. NEVER merge across access routes (`openai` != `openai-codex`, `anthropic` != `claude-subscription`,
//    `gemini` != `google-vertex`/`google-ai-ultra`, etc.) or import per-use pricing onto `subscription` entries.
// 4. NEVER overwrite V3 limits or pricing — especially standard Google synchronous `max_output: 65536` on Gemini 4
//    models where LiteLLM publishes the opt-in multi-hop long-decode ceiling `1,048,576`.

import type { ChangedLedger } from "./changed.ts";
import { canonicalPiModel } from "./changed.ts";
import { FIRST_PARTY_APIS } from "./effort.ts";
import { isObject } from "./merge.ts";
import { priceParts } from "./policies.ts";
import { ext, type Catalog, type PublishedModel } from "./schema.ts";

export const LITELLM_SOURCE = "litellm" as const;
export const LITELLM_URL = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
export const LITELLM_COMMIT_URL = "https://api.github.com/repos/BerriAI/litellm/commits/main";
export const LITELLM_SENTINEL_PROVIDERS = ["openai", "anthropic", "gemini", "vertex_ai", "bedrock_converse"] as const;
export const LITELLM_MAX_TOKEN_PRICE_PER_MILLION = 5000;

const NON_MODEL_KEYS: ReadonlySet<string> = new Set(["sample_spec", "fallback_generalizations"]);

/** Reject synthetic image-size / quality prefixed keys (e.g. `low/1024-x-1024/gpt-image-1.5`). */
const SYNTHETIC_PREFIXES = [
  "low/", "medium/", "high/", "standard/", "hd/", "auto/",
  "256-x-256/", "512-x-512/", "1024-x-1024/", "1024-x-1536/",
  "1536-x-1024/", "1024-x-1792/", "1792-x-1024/", "1k/", "2k/", "4k/",
] as const;

export interface LitellmRecord {
  litellm_provider?: string;
  alias_of?: string;
  mode?: string | null;
  source?: string | null;
  max_input_tokens?: number | null;
  max_output_tokens?: number | null;
  input_cost_per_token?: number | null;
  output_cost_per_token?: number | null;
  cache_read_input_token_cost?: number | null;
  cache_creation_input_token_cost?: number | null;
  cache_creation_input_token_cost_above_1hr?: number | null;
  cache_creation_input_token_cost_above_12hr?: number | null;
  input_cost_per_token_batches?: number | null;
  input_cost_per_token_priority?: number | null;
  input_cost_per_token_flex?: number | null;
  supports_prompt_caching?: boolean | null;
  prompt_cache_min_tokens?: number | null;
  supports_continuation?: boolean | null;
  supports_reasoning?: boolean | null;
  supports_function_calling?: boolean | null;
  supports_response_schema?: boolean | null;
  supports_native_structured_output?: boolean | null;
  default_reasoning_effort?: string | null;
  reasoning_effort_levels?: string[] | null;
  [key: string]: unknown;
}

export type LitellmSnapshot = Record<string, LitellmRecord>;

export interface LitellmProviderRule {
  provider: string;
  access: "api" | "subscription";
  stripPrefixes: readonly string[];
  priority: number;
  allowBare: boolean;
  gate?: "bedrock_mantle" | "perplexity_agent";
}

/**
 * Explicit allowlist from `litellm_provider` to `(v3_provider, required_access, strip_prefixes, priority, allow_bare)`.
 * Deliberately excluded to prevent cross-route / cross-product corruption:
 * - `anthropic_google_cloud` (Anthropic-managed GCP != `anthropic` != `google-vertex`)
 * - `tencent` (Tencent Cloud LKEAP != `tencent-tokenhub`, 2x price divergences)
 * - `qwen_ai_platform` / `qwencloud` (mixed domestic/intl feeds; only `dashscope` -> `alibaba` intl USD is mapped)
 * - `perplexity_orchestrator` (different Orchestrator product != `perplexity-agent`)
 * - Cross-route bans: `openai` != `openai-codex`, `anthropic` != `claude-subscription`,
 *   `gemini` != `google-vertex`/`google-ai-ultra`, `vertex_ai*` != `google`,
 *   `dashscope` != `alibaba-cn`, `moonshot` != `moonshotai-cn`/`kimi-code-plan-global`,
 *   `minimax` != `minimax-cn`/`minimax-coding-plan`.
 */
export const LITELLM_PROVIDER_MAP: Readonly<Record<string, LitellmProviderRule>> = {
  // Direct frontier labs (API)
  openai: { provider: "openai", access: "api", stripPrefixes: ["openai"], priority: 1, allowBare: true },
  "text-completion-openai": { provider: "openai", access: "api", stripPrefixes: ["text-completion-openai"], priority: 3, allowBare: true },
  anthropic: { provider: "anthropic", access: "api", stripPrefixes: ["anthropic"], priority: 1, allowBare: true },
  gemini: { provider: "google", access: "api", stripPrefixes: ["gemini"], priority: 1, allowBare: true },
  deepseek: { provider: "deepseek", access: "api", stripPrefixes: ["deepseek"], priority: 1, allowBare: true },
  mistral: { provider: "mistral", access: "api", stripPrefixes: ["mistral"], priority: 1, allowBare: false },
  xai: { provider: "xai", access: "api", stripPrefixes: ["xai"], priority: 1, allowBare: false },
  cohere_chat: { provider: "cohere", access: "api", stripPrefixes: ["cohere_chat", "cohere"], priority: 1, allowBare: true },
  cohere: { provider: "cohere", access: "api", stripPrefixes: ["cohere"], priority: 2, allowBare: true },
  moonshot: { provider: "moonshotai", access: "api", stripPrefixes: ["moonshot"], priority: 1, allowBare: false },
  minimax: { provider: "minimax", access: "api", stripPrefixes: ["minimax"], priority: 1, allowBare: false },
  zai: { provider: "zai", access: "api", stripPrefixes: ["zai"], priority: 1, allowBare: false },
  bigmodel: { provider: "zhipuai", access: "api", stripPrefixes: ["bigmodel"], priority: 1, allowBare: false },
  meta: { provider: "meta", access: "api", stripPrefixes: ["meta"], priority: 1, allowBare: false },
  xiaomi_mimo: { provider: "xiaomi", access: "api", stripPrefixes: ["xiaomi_mimo"], priority: 1, allowBare: false },
  dashscope: { provider: "alibaba", access: "api", stripPrefixes: ["dashscope"], priority: 1, allowBare: false },
  elevenlabs: { provider: "elevenlabs", access: "api", stripPrefixes: ["elevenlabs"], priority: 1, allowBare: false },
  inception: { provider: "inception", access: "api", stripPrefixes: ["inception"], priority: 1, allowBare: false },
  sarvam: { provider: "sarvam", access: "api", stripPrefixes: ["sarvam"], priority: 1, allowBare: false },

  // Cloud platforms (API)
  vertex_ai: { provider: "google-vertex", access: "api", stripPrefixes: ["vertex_ai"], priority: 1, allowBare: false },
  "vertex_ai-language-models": { provider: "google-vertex", access: "api", stripPrefixes: ["vertex_ai"], priority: 2, allowBare: true },
  "vertex_ai-anthropic_models": { provider: "google-vertex", access: "api", stripPrefixes: ["vertex_ai"], priority: 1, allowBare: false },
  "vertex_ai-mistral_models": { provider: "google-vertex", access: "api", stripPrefixes: ["vertex_ai"], priority: 1, allowBare: false },
  "vertex_ai-llama_models": { provider: "google-vertex", access: "api", stripPrefixes: ["vertex_ai"], priority: 1, allowBare: false },
  "vertex_ai-deepseek_models": { provider: "google-vertex", access: "api", stripPrefixes: ["vertex_ai"], priority: 1, allowBare: false },
  "vertex_ai-qwen_models": { provider: "google-vertex", access: "api", stripPrefixes: ["vertex_ai"], priority: 1, allowBare: false },
  "vertex_ai-zai_models": { provider: "google-vertex", access: "api", stripPrefixes: ["vertex_ai"], priority: 1, allowBare: false },
  "vertex_ai-openai_models": { provider: "google-vertex", access: "api", stripPrefixes: ["vertex_ai"], priority: 1, allowBare: false },
  "vertex_ai-minimax_models": { provider: "google-vertex", access: "api", stripPrefixes: ["vertex_ai"], priority: 1, allowBare: false },
  "vertex_ai-moonshot_models": { provider: "google-vertex", access: "api", stripPrefixes: ["vertex_ai"], priority: 1, allowBare: false },
  "vertex_ai-embedding-models": { provider: "google-vertex", access: "api", stripPrefixes: ["vertex_ai"], priority: 2, allowBare: true },
  "vertex_ai-video-models": { provider: "google-vertex", access: "api", stripPrefixes: ["vertex_ai"], priority: 1, allowBare: false },
  "vertex_ai-text-models": { provider: "google-vertex", access: "api", stripPrefixes: ["vertex_ai"], priority: 2, allowBare: true },
  bedrock_converse: { provider: "amazon-bedrock", access: "api", stripPrefixes: ["bedrock/converse", "bedrock"], priority: 1, allowBare: true },
  bedrock: { provider: "amazon-bedrock", access: "api", stripPrefixes: ["bedrock"], priority: 2, allowBare: true },
  bedrock_mantle: { provider: "amazon-bedrock", access: "api", stripPrefixes: ["bedrock_mantle"], priority: 3, allowBare: false, gate: "bedrock_mantle" },
  azure: { provider: "azure", access: "api", stripPrefixes: ["azure"], priority: 1, allowBare: false },
  azure_ai: { provider: "azure", access: "api", stripPrefixes: ["azure_ai"], priority: 2, allowBare: false },
  azure_text: { provider: "azure", access: "api", stripPrefixes: ["azure"], priority: 3, allowBare: false },
  databricks: { provider: "databricks", access: "api", stripPrefixes: ["databricks"], priority: 1, allowBare: false },
  cloudflare: { provider: "cloudflare-workers-ai", access: "api", stripPrefixes: ["cloudflare"], priority: 1, allowBare: false },
  oci: { provider: "oci", access: "api", stripPrefixes: ["oci"], priority: 1, allowBare: false },
  snowflake: { provider: "snowflake-cortex", access: "api", stripPrefixes: ["snowflake"], priority: 1, allowBare: false },
  volcengine: { provider: "volcengine", access: "api", stripPrefixes: ["volcengine"], priority: 1, allowBare: true },
  huawei_maas: { provider: "huawei-maas", access: "api", stripPrefixes: ["huawei_maas"], priority: 1, allowBare: false },

  // Gateways / inference hosts (API)
  openrouter: { provider: "openrouter", access: "api", stripPrefixes: ["openrouter"], priority: 1, allowBare: false },
  vercel_ai_gateway: { provider: "vercel", access: "api", stripPrefixes: ["vercel_ai_gateway"], priority: 1, allowBare: false },
  together_ai: { provider: "togetherai", access: "api", stripPrefixes: ["together_ai"], priority: 1, allowBare: true },
  fireworks_ai: { provider: "fireworks-ai", access: "api", stripPrefixes: ["fireworks_ai"], priority: 1, allowBare: true },
  deepinfra: { provider: "deepinfra", access: "api", stripPrefixes: ["deepinfra"], priority: 1, allowBare: false },
  groq: { provider: "groq", access: "api", stripPrefixes: ["groq"], priority: 1, allowBare: false },
  cerebras: { provider: "cerebras", access: "api", stripPrefixes: ["cerebras"], priority: 1, allowBare: false },
  novita: { provider: "novita-ai", access: "api", stripPrefixes: ["novita"], priority: 1, allowBare: false },
  nvidia_nim: { provider: "nvidia", access: "api", stripPrefixes: ["nvidia_nim"], priority: 1, allowBare: false },
  baseten: { provider: "baseten", access: "api", stripPrefixes: ["baseten"], priority: 1, allowBare: false },
  nebius: { provider: "nebius", access: "api", stripPrefixes: ["nebius"], priority: 1, allowBare: false },
  sambanova: { provider: "sambanova", access: "api", stripPrefixes: ["sambanova"], priority: 1, allowBare: false },
  perplexity: { provider: "perplexity-agent", access: "api", stripPrefixes: ["perplexity"], priority: 1, allowBare: false, gate: "perplexity_agent" },
  aihubmix: { provider: "aihubmix", access: "api", stripPrefixes: ["aihubmix"], priority: 1, allowBare: false },
  empiriolabs: { provider: "empiriolabs", access: "api", stripPrefixes: ["empiriolabs"], priority: 1, allowBare: false },
  inferenceapis: { provider: "inferenceapis", access: "api", stripPrefixes: ["inferenceapis"], priority: 1, allowBare: false },
  wandb: { provider: "wandb", access: "api", stripPrefixes: ["wandb"], priority: 1, allowBare: false },
  crusoe: { provider: "crusoe", access: "api", stripPrefixes: ["crusoe"], priority: 1, allowBare: false },
  aiand: { provider: "aiand", access: "api", stripPrefixes: ["aiand"], priority: 1, allowBare: false },
  ovhcloud: { provider: "ovhcloud", access: "api", stripPrefixes: ["ovhcloud"], priority: 1, allowBare: false },
  scaleway: { provider: "scaleway", access: "api", stripPrefixes: ["scaleway"], priority: 1, allowBare: false },
  lyceum: { provider: "lyceum", access: "api", stripPrefixes: ["lyceum"], priority: 1, allowBare: false },
  zerogpu: { provider: "zerogpu", access: "api", stripPrefixes: ["zerogpu"], priority: 1, allowBare: false },
  morph: { provider: "morph", access: "api", stripPrefixes: ["morph"], priority: 1, allowBare: false },
  wally: { provider: "wally", access: "api", stripPrefixes: ["wally"], priority: 1, allowBare: false },
  coralbricks: { provider: "coralbricks", access: "api", stripPrefixes: ["coralbricks"], priority: 1, allowBare: false },
  "scx-ai": { provider: "scx-ai", access: "api", stripPrefixes: ["scx-ai"], priority: 1, allowBare: false },
  friendliai: { provider: "friendli", access: "api", stripPrefixes: ["friendliai"], priority: 1, allowBare: false },
  typesafe: { provider: "typesafe", access: "api", stripPrefixes: ["typesafe"], priority: 1, allowBare: false },
  refuseless: { provider: "refuseless", access: "api", stripPrefixes: ["refuseless"], priority: 1, allowBare: false },
  gnani: { provider: "gnani", access: "api", stripPrefixes: ["gnani"], priority: 1, allowBare: false },
  hostinger_router: { provider: "hostinger-router", access: "api", stripPrefixes: ["hostinger_router"], priority: 1, allowBare: false },
  gmi: { provider: "gmicloud", access: "api", stripPrefixes: ["gmi"], priority: 1, allowBare: false },
  opencode_go: { provider: "opencode-go", access: "api", stripPrefixes: ["opencode_go"], priority: 1, allowBare: false },
  abliteration: { provider: "abliteration-ai", access: "api", stripPrefixes: ["abliteration"], priority: 1, allowBare: false },

  // Subscriptions (strictly access="subscription" — NEVER import per-use pricing!)
  github_copilot: { provider: "github-copilot", access: "subscription", stripPrefixes: ["github_copilot"], priority: 1, allowBare: false },
  chatgpt: { provider: "openai-codex", access: "subscription", stripPrefixes: ["chatgpt"], priority: 1, allowBare: false },
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isNonNegativeNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

const isPositiveInt = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

const TOKEN_COST_KEY = /(?:_cost_per_token|token_cost)(?:$|_)/;

export type LitellmValidation =
  | { ok: true; concrete: number; aliasStubs: number; providers: Set<string>; snapshot: LitellmSnapshot }
  | { ok: false; reason: string };

/**
 * Validate a parsed LiteLLM `model_prices_and_context_window.json` snapshot before accepting or storing it.
 * Lenient on unknown provider-specific keys while enforcing structure and numeric/boolean invariants on every
 * key the matcher, normalizer, or analyzer inspects.
 */
export function validateLitellmSnapshot(raw: unknown): LitellmValidation {
  if (!isPlainObject(raw)) return { ok: false, reason: "root is not a JSON object" };
  if (Object.hasOwn(raw, "__proto__")) return { ok: false, reason: "forbidden key __proto__" };

  let concrete = 0;
  let aliasStubs = 0;
  const providers = new Set<string>();

  for (const [key, entry] of Object.entries(raw)) {
    if (!isPlainObject(entry)) return { ok: false, reason: `${key}: entry is not an object` };
    if (NON_MODEL_KEYS.has(key)) continue;
    if (Object.hasOwn(entry, "alias_of")) {
      if (typeof entry.alias_of !== "string" || entry.alias_of.length === 0) {
        return { ok: false, reason: `${key}: alias_of must be a non-empty string` };
      }
      aliasStubs += 1;
      continue;
    }
    const provider = entry.litellm_provider;
    if (typeof provider !== "string" || provider.length === 0) {
      return { ok: false, reason: `${key}: missing litellm_provider` };
    }
    for (const numKey of ["max_input_tokens", "max_output_tokens", "prompt_cache_min_tokens"] as const) {
      const value = entry[numKey];
      if (value !== undefined && value !== null && !isNonNegativeNumber(value)) {
        return { ok: false, reason: `${key}.${numKey}: expected non-negative finite number` };
      }
    }
    for (const boolKey of [
      "supports_prompt_caching",
      "supports_continuation",
      "supports_reasoning",
      "supports_function_calling",
      "supports_response_schema",
      "supports_native_structured_output",
    ] as const) {
      const value = entry[boolKey];
      if (value !== undefined && value !== null && typeof value !== "boolean") {
        return { ok: false, reason: `${key}.${boolKey}: expected boolean` };
      }
    }
    if (entry.default_reasoning_effort !== undefined && entry.default_reasoning_effort !== null && typeof entry.default_reasoning_effort !== "string") {
      return { ok: false, reason: `${key}.default_reasoning_effort: expected string` };
    }
    if (
      entry.reasoning_effort_levels !== undefined &&
      entry.reasoning_effort_levels !== null &&
      (!Array.isArray(entry.reasoning_effort_levels) || !entry.reasoning_effort_levels.every((item) => typeof item === "string"))
    ) {
      return { ok: false, reason: `${key}.reasoning_effort_levels: expected string[]` };
    }
    for (const [field, value] of Object.entries(entry)) {
      if (value === undefined || value === null) continue;
      if (TOKEN_COST_KEY.test(field) && !isNonNegativeNumber(value)) {
        return { ok: false, reason: `${key}.${field}: expected non-negative finite token cost` };
      }
    }
    concrete += 1;
    providers.add(provider);
  }

  return { ok: true, concrete, aliasStubs, providers, snapshot: raw as LitellmSnapshot };
}

/** Deterministic key-sorted canonical JSON for `advanceChangedLedger`. */
export function canonicalLitellmModel(record: unknown): string {
  return canonicalPiModel(record);
}

/** Group concrete LiteLLM records by `litellm_provider -> { [rawKey]: record }` for the change ledger. */
export function litellmModelsByProvider(snapshot: LitellmSnapshot): Record<string, Record<string, LitellmRecord>> {
  const byProvider: Record<string, Record<string, LitellmRecord>> = {};
  for (const [rawKey, record] of Object.entries(snapshot)) {
    if (NON_MODEL_KEYS.has(rawKey) || !isPlainObject(record) || Object.hasOwn(record, "alias_of")) continue;
    const provider = record.litellm_provider;
    if (typeof provider !== "string" || provider.length === 0) continue;
    const bucket = byProvider[provider] ?? (byProvider[provider] = {});
    bucket[rawKey] = record;
  }
  return byProvider;
}

/** Shift a decimal string (possibly scientific notation) right by 6 decimal places using exact digit arithmetic. */
function shiftDecimalRight6(decimalText: string): number {
  const [mantissaRaw = "0", expRaw] = decimalText.toLowerCase().split("e");
  const exp = expRaw ? Number.parseInt(expRaw, 10) : 0;
  const dot = mantissaRaw.indexOf(".");
  const fracLen = dot === -1 ? 0 : mantissaRaw.length - dot - 1;
  let digits = (dot === -1 ? mantissaRaw : mantissaRaw.slice(0, dot) + mantissaRaw.slice(dot + 1)).replace(/^0+/, "");
  if (digits.length === 0) return 0;
  let shift = exp - fracLen + 6;
  while (digits.endsWith("0")) {
    digits = digits.slice(0, -1);
    shift += 1;
  }
  if (shift >= 0) return Number(digits + "0".repeat(shift));
  const splitAt = digits.length + shift;
  if (splitAt > 0) return Number(`${digits.slice(0, splitAt)}.${digits.slice(splitAt)}`);
  return Number(`0.${"0".repeat(-splitAt)}${digits}`);
}

export interface ScaledPrice {
  value: number | null;
  floatDriftFixed: boolean;
  unitAnomaly: boolean;
}

/**
 * Convert a LiteLLM per-token USD price to USD per 1,000,000 tokens via exact decimal scaling, avoiding IEEE 754
 * float multiplication drift (e.g. `1.0000000000000001e-7` -> `0.1`, `3e-7` -> `0.3`).
 * Rejects non-finite, negative, or unit-anomalous values (> $5,000 / 1M tokens).
 */
export function perTokenToPerMillion(value: unknown): ScaledPrice {
  if (!isNonNegativeNumber(value)) return { value: null, floatDriftFixed: false, unitAnomaly: false };
  if (value === 0) return { value: 0, floatDriftFixed: false, unitAnomaly: false };
  const scaled = shiftDecimalRight6(value.toPrecision(12));
  if (!Number.isFinite(scaled) || scaled > LITELLM_MAX_TOKEN_PRICE_PER_MILLION) {
    return { value: null, floatDriftFixed: false, unitAnomaly: true };
  }
  const naive = value * 1_000_000;
  return { value: scaled, floatDriftFixed: String(naive) !== String(scaled), unitAnomaly: false };
}

/** True when two USD-per-1M prices match within tight comparison tolerance. */
export function pricesClose(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(1e-6, 1e-6 * Math.max(Math.abs(a), Math.abs(b)));
}

/**
 * Reject LiteLLM's `$0.00` cache-write semantic trap (DeepSeek, Nova, Z.AI set `cache_creation_input_token_cost: 0.0`
 * to mean "no extra write surcharge above base input", which would corrupt V3's total cache-write rate).
 */
export function isBogusZeroCacheWrite(cacheWritePerMillion: number | null, inputPerMillion: number | null): boolean {
  return cacheWritePerMillion === 0 && inputPerMillion !== null && inputPerMillion > 0;
}

const NON_TEXT_PRICE_MODES: ReadonlySet<string> = new Set([
  "embedding",
  "rerank",
  "audio_speech",
  "audio_transcription",
  "image_generation",
  "image_edit",
  "video_generation",
]);

/**
 * Reject dummy `$0/$0` per-token placeholders on per-song / non-text models (e.g. `google/lyria-*` music models)
 * and `$0` output placeholders on non-generative models (embeddings, rerankers).
 */
export function isBogusZeroBasePrice(
  modelId: string,
  modelType: string | null,
  mode: string | null,
  inputPerMillion: number | null,
  outputPerMillion: number | null,
): boolean {
  if (inputPerMillion === 0 && outputPerMillion === 0 && (/^lyria\b/i.test(modelId) || modelType === "audio" || modelType === "music")) {
    return true;
  }
  if (outputPerMillion === 0 && ((mode !== null && NON_TEXT_PRICE_MODES.has(mode)) || modelType === "embedding" || modelType === "rerank")) {
    return true;
  }
  return false;
}

function extractModelId(rawKey: string, stripPrefixes: readonly string[], allowBare: boolean): { modelId: string; isBare: boolean } | null {
  const lower = rawKey.toLowerCase();
  if (SYNTHETIC_PREFIXES.some((prefix) => lower.startsWith(prefix))) return null;
  for (const prefix of stripPrefixes) {
    if (rawKey.startsWith(`${prefix}/`)) return { modelId: rawKey.slice(prefix.length + 1), isBare: false };
  }
  if (!rawKey.includes("/") && allowBare) return { modelId: rawKey, isBare: true };
  return null;
}

function usesBedrockMantle(model: PublishedModel): boolean {
  if (!isObject(model.api)) return false;
  return Object.values(model.api).some((endpoint) => isObject(endpoint) && typeof endpoint.base_url === "string" && endpoint.base_url.includes("bedrock-mantle"));
}

export interface LitellmMatch {
  ref: string;
  provider: string;
  model: string;
  access: "api" | "subscription";
  litellmProvider: string;
  litellmKey: string;
  source: typeof LITELLM_SOURCE;
  date: string;
  record: LitellmRecord;
}

/**
 * Strictly match LiteLLM records to catalog entries by `(provider, model, access_type)`.
 * Deterministic tie-breaking: `(provider priority ASC, prefixed before bare, raw_key ASC)`.
 */
export function matchLitellmSnapshot(
  snapshot: LitellmSnapshot,
  catalog: Catalog,
  changedLedger: ChangedLedger | undefined,
  snapshotDate: string,
): Map<string, LitellmMatch> {
  interface Candidate {
    priority: number;
    isBare: number;
    rawKey: string;
    litellmProvider: string;
    provider: string;
    modelId: string;
    access: "api" | "subscription";
    record: LitellmRecord;
  }
  const byRef = new Map<string, Candidate[]>();

  for (const [rawKey, record] of Object.entries(snapshot)) {
    if (NON_MODEL_KEYS.has(rawKey) || !isPlainObject(record) || Object.hasOwn(record, "alias_of")) continue;
    const lp = record.litellm_provider;
    if (typeof lp !== "string" || !Object.hasOwn(LITELLM_PROVIDER_MAP, lp)) continue;
    const rule = LITELLM_PROVIDER_MAP[lp]!;
    const providerObj = catalog[rule.provider];
    if (!providerObj) continue;
    const extracted = extractModelId(rawKey, rule.stripPrefixes, rule.allowBare);
    if (!extracted) continue;
    const model = providerObj.models[extracted.modelId];
    if (!model) continue;
    const modelAccess = ext(model).access;
    // Strict access-type gate: never merge API <-> subscription.
    if (modelAccess !== rule.access) continue;
    // Route-specific gates preventing cross-product or regional 1.1x contamination.
    if (rule.gate === "bedrock_mantle" && !usesBedrockMantle(model)) continue;
    if (rule.gate === "perplexity_agent" && record.mode === "chat") continue;

    const ref = `${rule.provider}/${extracted.modelId}`;
    const list = byRef.get(ref) ?? [];
    list.push({
      priority: rule.priority,
      isBare: extracted.isBare ? 1 : 0,
      rawKey,
      litellmProvider: lp,
      provider: rule.provider,
      modelId: extracted.modelId,
      access: rule.access,
      record,
    });
    byRef.set(ref, list);
  }

  const matched = new Map<string, LitellmMatch>();
  for (const ref of [...byRef.keys()].sort()) {
    const candidates = byRef.get(ref)!;
    candidates.sort((a, b) => a.priority - b.priority || a.isBare - b.isBare || (a.rawKey < b.rawKey ? -1 : a.rawKey > b.rawKey ? 1 : 0));
    const winner = candidates[0]!;
    const date = changedLedger?.entries[`${winner.litellmProvider}/${winner.rawKey}`]?.changed ?? snapshotDate;
    matched.set(ref, {
      ref,
      provider: winner.provider,
      model: winner.modelId,
      access: winner.access,
      litellmProvider: winner.litellmProvider,
      litellmKey: winner.rawKey,
      source: LITELLM_SOURCE,
      date,
      record: winner.record,
    });
  }
  return matched;
}

// ---- Phase 0 fills & structured comparison / conflict report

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
  /** Complete structured internal report (never served publicly under /api/v3). */
  report: LitellmReport;
}

function effortLevelsOf(model: PublishedModel): string[] | null {
  const read = (caps: unknown): string[] | null => {
    if (!isObject(caps) || !isObject(caps.reasoning)) return null;
    if (caps.reasoning.supported === false) return [];
    const effort = caps.reasoning.effort;
    return Array.isArray(effort) && effort.every((item): item is string => typeof item === "string" && item.length > 0) ? effort : null;
  };
  if (isObject(model.api)) {
    for (const endpoint of Object.values(model.api)) {
      if (!isObject(endpoint)) continue;
      const levels = read(endpoint.capabilities);
      if (levels !== null) return levels;
    }
  }
  return read(model.capabilities);
}

function hasAnyEffortDefault(model: PublishedModel): boolean {
  const effort = ext(model).effort;
  if (effort.default !== null) return true;
  return effort.apis.some((item) => item.default !== null);
}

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

/**
 * Analyze all strictly matched LiteLLM records against the resolved catalog:
 * - Selects ONLY verified, conflict-free, sourceless Phase 0 wire fills (`cache.support: "yes"`, `service_tiers`, `effort_default`).
 * - Produces a structured internal comparison & conflict report separating limits, Google Gemini 4 long-decode ceiling,
 *   pricing, cache thresholds, capabilities, and rejected traps.
 * - Guarantees ZERO cache TTLs and ZERO `"litellm"` source stamps on V3 wire fields.
 */
export function planLitellmPhase0(
  matches: ReadonlyMap<string, LitellmMatch>,
  catalog: Catalog,
  snapshotMeta: LitellmReport["snapshot"],
): LitellmPhase0Plan {
  const cacheSupportYes = new Map<string, LitellmFillItem<"yes">>();
  const serviceTiers = new Map<string, LitellmFillItem<string[]>>();
  const effortDefault = new Map<string, LitellmFillItem<string>>();

  const limitConflicts: LitellmLimitConflict[] = [];
  const longDecodeConditions: LitellmLongDecodeCondition[] = [];
  const priceConflicts: LitellmPriceConflict[] = [];
  const cacheThresholds: LitellmCacheThresholdItem[] = [];
  const capabilityConflicts: LitellmCapabilityConflict[] = [];
  const candidateFills: LitellmCandidateFill[] = [];

  const matchedProviders = new Set<string>();
  let matchedApi = 0;
  let matchedSubscription = 0;
  let subscriptionPricesExcluded = 0;
  let zeroCacheWriteTraps = 0;
  let zeroBasePriceTraps = 0;
  let withheldLimitsPreserved = 0;
  let nonGenerativeOutputRejected = 0;
  let cacheSupportNoWithheld = 0;
  let floatDriftNormalized = 0;
  let unitAnomalies = 0;
  let ignored1h = 0;
  let ignored12h = 0;
  let ignoredMinTokens = 0;
  let ignoredSupportCaching = 0;

  const scale = (raw: unknown): number | null => {
    const result = perTokenToPerMillion(raw);
    if (result.floatDriftFixed) floatDriftNormalized += 1;
    if (result.unitAnomaly) unitAnomalies += 1;
    return result.value;
  };

  for (const match of matches.values()) {
    const model = catalog[match.provider]?.models[match.model];
    if (!model) continue;
    const x = ext(model);
    matchedProviders.add(match.provider);
    if (match.access === "api") matchedApi += 1;
    else matchedSubscription += 1;

    const rec = match.record;
    const modelType = typeof model.type === "string" ? model.type : null;
    const mode = typeof rec.mode === "string" ? rec.mode : null;

    // Count non-TTL fields present in LiteLLM that MUST NEVER produce cache TTLs or profiles.
    if (rec.cache_creation_input_token_cost_above_1hr !== undefined && rec.cache_creation_input_token_cost_above_1hr !== null) ignored1h += 1;
    if (
      (rec.cache_creation_input_token_cost_above_12hr !== undefined && rec.cache_creation_input_token_cost_above_12hr !== null) ||
      Object.keys(rec).some((key) => key.includes("_above_12hr") && rec[key] !== null && rec[key] !== undefined)
    ) {
      ignored12h += 1;
    }
    if (typeof rec.prompt_cache_min_tokens === "number" && rec.prompt_cache_min_tokens > 0) ignoredMinTokens += 1;
    if (typeof rec.supports_prompt_caching === "boolean") ignoredSupportCaching += 1;

    // ---- 1. LIMITS (report only in Phase 0; NEVER emit source: "litellm" on V3 limits!)
    const v3In = x.safe.input_window.value;
    const v3InSource = x.safe.input_window.source;
    const v3Out = x.safe.max_output.value;
    const v3OutSource = x.safe.max_output.source;
    const llIn = isPositiveInt(rec.max_input_tokens) ? rec.max_input_tokens : null;
    const llOut = isPositiveInt(rec.max_output_tokens) ? rec.max_output_tokens : null;

    if (v3In === null && llIn !== null) {
      const withheld = x.safe.input_window.sources.some((s) => s.withheld && s.source === x.safe.input_window.source);
      if (withheld) {
        withheldLimitsPreserved += 1;
      } else {
        candidateFills.push({
          ref: match.ref,
          field: "limits.input_window",
          value: llIn,
          litellm_key: match.litellmKey,
          date: match.date,
          reason_not_emitted_phase0: "Phase 0 never emits source:'litellm' on V3 limits (released-client compatibility).",
        });
      }
    } else if (v3In !== null && llIn !== null && v3In !== llIn) {
      limitConflicts.push({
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
        nonGenerativeOutputRejected += 1;
      } else {
        candidateFills.push({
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
        longDecodeConditions.push({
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
        limitConflicts.push({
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

    // ---- 2. PRICING (strictly API-only comparison & candidate analysis; NEVER emitted on V3 price in Phase 0!)
    const llInPrice = scale(rec.input_cost_per_token);
    const llOutPrice = scale(rec.output_cost_per_token);
    const llCacheRead = scale(rec.cache_read_input_token_cost);
    const llCacheWrite = scale(rec.cache_creation_input_token_cost);
    const llCacheWrite1h = scale(rec.cache_creation_input_token_cost_above_1hr);
    const llCacheWrite12h = scale(rec.cache_creation_input_token_cost_above_12hr);
    const llBatchIn = scale(rec.input_cost_per_token_batches);
    const llPriorityIn = scale(rec.input_cost_per_token_priority);
    const llFlexIn = scale(rec.input_cost_per_token_flex);

    if (match.access !== "api") {
      if (llInPrice !== null || llOutPrice !== null) subscriptionPricesExcluded += 1;
    } else {
      const parts = priceParts(x.pricing);
      const v3PriceSource = x.safe.price.source;
      const bogusBase = isBogusZeroBasePrice(match.model, modelType, mode, llInPrice, llOutPrice);
      if (bogusBase) zeroBasePriceTraps += 1;

      if (parts === null && llInPrice !== null && llOutPrice !== null && !bogusBase) {
        candidateFills.push({
          ref: match.ref,
          field: "price.whole_card",
          value: { input: llInPrice, output: llOutPrice, ...(llCacheRead !== null ? { cache_read: llCacheRead } : {}) },
          litellm_key: match.litellmKey,
          date: match.date,
          reason_not_emitted_phase0: "Phase 0 never emits source:'litellm' on V3 price (released-client compatibility).",
        });
      }

      const v3InRate = parts?.input ?? null;
      const v3OutRate = parts?.output ?? null;
      const v3ReadRate = parts?.cache_read ?? null;

      if (v3InRate !== null && llInPrice !== null && !pricesClose(v3InRate, llInPrice)) {
        priceConflicts.push({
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
        priceConflicts.push({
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
          candidateFills.push({
            ref: match.ref,
            field: "price.cache_read",
            value: llCacheRead,
            litellm_key: match.litellmKey,
            date: match.date,
            reason_not_emitted_phase0: "Single-source price card rule & Phase 0 released-client compatibility.",
          });
        } else if (v3ReadRate !== null && !pricesClose(v3ReadRate, llCacheRead)) {
          priceConflicts.push({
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
          zeroCacheWriteTraps += 1;
        } else {
          const v3WriteBase = parts?.cache_write ?? parts?.cache_write_lifetimes.find((item) => item.lifetime_s === 300 || item.lifetime_s === 1800)?.price ?? null;
          if (v3WriteBase !== null && !pricesClose(v3WriteBase, llCacheWrite)) {
            priceConflicts.push({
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
          priceConflicts.push({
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
          priceConflicts.push({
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
          candidateFills.push({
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
            priceConflicts.push({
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
          candidateFills.push({
            ref: match.ref,
            field: `price.${field}`,
            value: llRate,
            litellm_key: match.litellmKey,
            date: match.date,
            reason_not_emitted_phase0: "Single-source price card rule & Phase 0 released-client compatibility.",
          });
        } else if (!pricesClose(v3Rate, llRate)) {
          priceConflicts.push({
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

    // ---- 3. PHASE 0 SOURCELESS V3 WIRE FILLS & CAPABILITY / THRESHOLD REPORTING

    // 3a. `cache.support`: fill ONLY `"yes"` when V3 is `"unknown"` and has zero lifetimes/profiles (ZERO TTLs!).
    // `supports_prompt_caching: false` is withheld from Phase 0 because V3 `{ support: "no" }` expands to
    // 0-second lifetimes (`expandCache` -> `rely_on_s: 0, retention_s: 0`) and collides with authored `unknown_reason`.
    const v3CacheSupport = x.cache.documented.support === "supported" ? "yes" : x.cache.documented.support === "unsupported" ? "no" : "unknown";
    if (typeof rec.supports_prompt_caching === "boolean") {
      const llBadge = rec.supports_prompt_caching ? "yes" : "no";
      if (v3CacheSupport === "unknown") {
        if (
          llBadge === "yes" &&
          x.safe.cache_short.value === null &&
          x.safe.cache_long.value === null &&
          x.cache.lifetime.lifetimes.length === 0
        ) {
          cacheSupportYes.set(match.ref, {
            ref: match.ref,
            litellm_key: match.litellmKey,
            source: LITELLM_SOURCE,
            date: match.date,
            value: "yes",
          });
        } else if (llBadge === "no") {
          cacheSupportNoWithheld += 1;
          candidateFills.push({
            ref: match.ref,
            field: "cache.support",
            value: "no",
            litellm_key: match.litellmKey,
            date: match.date,
            reason_not_emitted_phase0: "V3 cache.support:'no' expands to 0s cache lifetimes (requires verified source; never synthesized from LiteLLM).",
          });
        }
      } else if (v3CacheSupport !== llBadge) {
        capabilityConflicts.push({
          ref: match.ref,
          field: "cache.support",
          v3_value: v3CacheSupport,
          litellm_value: llBadge,
          litellm_key: match.litellmKey,
          date: match.date,
        });
      }
    }

    // 3b. `prompt_cache_min_tokens`: mode-ambiguous scalar — NEVER auto-applied across implicit/explicit, NEVER creates TTLs!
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
            cacheThresholds.push({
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
          cacheThresholds.push({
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
        cacheThresholds.push({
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
        cacheThresholds.push({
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

    // 3c. `service_tiers`: sourceless, conflict-free API-only fill inferred from LiteLLM priority/flex tier keys.
    const llTiers: string[] = [];
    if (llFlexIn !== null) llTiers.push("flex");
    if (llPriorityIn !== null) llTiers.push("priority");
    if (llTiers.length > 0 && match.access === "api") {
      const control = x.request_controls.items.find((item) => item.id === "service_tier");
      const existing = control?.support === "supported"
        ? (control.options ?? []).map((item) => item.value).filter((value): value is string => typeof value === "string")
        : [];
      if (control?.support === "unknown" && existing.length === 0) {
        serviceTiers.set(match.ref, {
          ref: match.ref,
          litellm_key: match.litellmKey,
          source: LITELLM_SOURCE,
          date: match.date,
          value: llTiers,
        });
      } else if (existing.length > 0 && llTiers.some((tier) => !existing.includes(tier))) {
        capabilityConflicts.push({
          ref: match.ref,
          field: "service_tiers",
          v3_value: existing,
          litellm_value: llTiers,
          litellm_key: match.litellmKey,
          date: match.date,
        });
      }
    }

    // 3d. `effort_default`: sourceless, conflict-free fill ONLY on first-party lab APIs (`FIRST_PARTY_APIS` +
    // `access === "api"`), matching `src/core/effort.ts` and `src/core/openapi.ts`. Non-first-party clouds, resellers,
    // gateways, and subscriptions stay reported as candidates in `litellm-report.json` only (never emitted to V3).
    const llEffortDefault = typeof rec.default_reasoning_effort === "string" && rec.default_reasoning_effort.length > 0
      ? rec.default_reasoning_effort
      : null;
    const v3EffortDefault = x.effort.default;
    const v3EffortLevels = effortLevelsOf(model);
    const hasApis = isObject(model.api) && Object.keys(model.api).length > 0;
    if (llEffortDefault !== null) {
      if (!hasAnyEffortDefault(model)) {
        if (match.access === "api" && FIRST_PARTY_APIS.has(match.provider)) {
          if (hasApis && v3EffortLevels !== null && v3EffortLevels.includes(llEffortDefault)) {
            effortDefault.set(match.ref, {
              ref: match.ref,
              litellm_key: match.litellmKey,
              source: LITELLM_SOURCE,
              date: match.date,
              value: llEffortDefault,
            });
          }
        } else {
          candidateFills.push({
            ref: match.ref,
            field: "effort_default",
            value: llEffortDefault,
            litellm_key: match.litellmKey,
            date: match.date,
            reason_not_emitted_phase0:
              match.access !== "api"
                ? "Subscription route excluded from imported effort_default (src/core/effort.ts FIRST_PARTY_APIS policy)."
                : "Non-first-party host/reseller excluded from imported effort_default (src/core/effort.ts FIRST_PARTY_APIS policy).",
          });
        }
      } else if (v3EffortDefault !== null && v3EffortDefault !== llEffortDefault) {
        capabilityConflicts.push({
          ref: match.ref,
          field: "effort_default",
          v3_value: v3EffortDefault,
          litellm_value: llEffortDefault,
          litellm_key: match.litellmKey,
          date: match.date,
        });
      }
    }

    // 3e. `effort_levels` and internal `structured_output`: comparison/conflict reporting only (never overwrite V3!).
    if (Array.isArray(rec.reasoning_effort_levels) && rec.reasoning_effort_levels.length > 0 && v3EffortLevels !== null) {
      const a = new Set(v3EffortLevels);
      const b = new Set(rec.reasoning_effort_levels);
      if (a.size !== b.size || [...a].some((level) => !b.has(level))) {
        capabilityConflicts.push({
          ref: match.ref,
          field: "effort_levels",
          v3_value: v3EffortLevels,
          litellm_value: rec.reasoning_effort_levels,
          litellm_key: match.litellmKey,
          date: match.date,
        });
      }
    }
    const llStructured = typeof rec.supports_response_schema === "boolean"
      ? rec.supports_response_schema
      : typeof rec.supports_native_structured_output === "boolean"
        ? rec.supports_native_structured_output
        : null;
    const v3Structured = isObject(model.capabilities) && typeof model.capabilities.structured_output === "boolean"
      ? model.capabilities.structured_output
      : null;
    if (llStructured !== null) {
      if (v3Structured === null) {
        candidateFills.push({
          ref: match.ref,
          field: "internal.capabilities.structured_output",
          value: llStructured,
          litellm_key: match.litellmKey,
          date: match.date,
          reason_not_emitted_phase0: "Internal models.dev/site metadata only (not on public V3 Reading wire).",
        });
      } else if (v3Structured !== llStructured) {
        capabilityConflicts.push({
          ref: match.ref,
          field: "structured_output",
          v3_value: v3Structured,
          litellm_value: llStructured,
          litellm_key: match.litellmKey,
          date: match.date,
        });
      }
    }
  }

  const report: LitellmReport = {
    schema: 1,
    source: LITELLM_SOURCE,
    snapshot: snapshotMeta,
    totals: {
      matched_entries: matches.size,
      matched_api: matchedApi,
      matched_subscription: matchedSubscription,
      matched_providers: matchedProviders.size,
      phase0_fills: {
        cache_support_yes: cacheSupportYes.size,
        service_tiers: serviceTiers.size,
        effort_default: effortDefault.size,
        total: cacheSupportYes.size + serviceTiers.size + effortDefault.size,
      },
      conflicts: {
        input_window: limitConflicts.filter((item) => item.field === "input_window").length,
        max_output: limitConflicts.filter((item) => item.field === "max_output").length,
        long_decode_separate: longDecodeConditions.length,
        price_input: priceConflicts.filter((item) => item.field === "input").length,
        price_output: priceConflicts.filter((item) => item.field === "output").length,
        price_cache_read: priceConflicts.filter((item) => item.field === "cache_read").length,
        price_cache_write: priceConflicts.filter((item) => item.field.startsWith("cache_write")).length,
        price_tiers: priceConflicts.filter((item) => item.field === "long_context" || item.field === "batch" || item.field === "priority" || item.field === "flex").length,
        cache_thresholds_ambiguous_or_conflict: cacheThresholds.filter((item) => item.classification !== "unambiguous_candidate").length,
        capabilities: capabilityConflicts.length,
      },
      rejected_traps: {
        subscription_prices_excluded: subscriptionPricesExcluded,
        zero_cache_write_traps: zeroCacheWriteTraps,
        zero_base_price_traps: zeroBasePriceTraps,
        withheld_limits_preserved: withheldLimitsPreserved,
        non_generative_output_limits_rejected: nonGenerativeOutputRejected,
        cache_support_no_withheld: cacheSupportNoWithheld,
        float_drift_normalized: floatDriftNormalized,
        unit_anomalies: unitAnomalies,
      },
      non_ttl_fields_ignored: {
        cache_write_above_1hr: ignored1h,
        cache_write_above_12hr: ignored12h,
        prompt_cache_min_tokens: ignoredMinTokens,
        supports_prompt_caching: ignoredSupportCaching,
        emitted_cache_ttls: 0,
      },
    },
    fills: {
      cache_support: [...cacheSupportYes.values()],
      service_tiers: [...serviceTiers.values()],
      effort_default: [...effortDefault.values()],
    },
    conflicts: {
      limits: limitConflicts,
      long_decode: longDecodeConditions,
      pricing: priceConflicts,
      cache_thresholds: cacheThresholds,
      capabilities: capabilityConflicts,
    },
    candidate_fills: candidateFills,
  };

  return { cacheSupportYes, serviceTiers, effortDefault, report };
}

/**
 * Apply Phase 0 sourceless fills (`cache.support: "yes"` and API `service_tiers`) directly to the resolved catalog
 * so entry pages, `pageTables`, `/api/v3/entries`, and `/api/v3/readings` stay in 100% parity.
 * NEVER touches `safe.*`, `limits`, `pricing`, `cache.lifetime`, or `cache.retention` (ZERO TTLs, ZERO `"litellm"` sources).
 */
export function applyLitellmCatalogFills(catalog: Catalog, plan: Pick<LitellmPhase0Plan, "cacheSupportYes" | "serviceTiers">): void {
  for (const item of plan.cacheSupportYes.values()) {
    const slash = item.ref.indexOf("/");
    const model = catalog[item.ref.slice(0, slash)]?.models[item.ref.slice(slash + 1)];
    if (!model) continue;
    const x = ext(model);
    if (x.cache.documented.support === "unknown" && x.safe.cache_short.value === null && x.safe.cache_long.value === null && x.cache.lifetime.lifetimes.length === 0) {
      x.cache.documented.support = "supported";
    }
  }
  for (const item of plan.serviceTiers.values()) {
    const slash = item.ref.indexOf("/");
    const model = catalog[item.ref.slice(0, slash)]?.models[item.ref.slice(slash + 1)];
    if (!model) continue;
    const x = ext(model);
    if (x.access !== "api") continue;
    const control = x.request_controls.items.find((candidate) => candidate.id === "service_tier");
    if (!control || control.support !== "unknown") continue;
    control.support = "supported";
    control.options = item.value.map((value) => ({ value, attributes: null, settings: null, when: null }));
    control.evidence = [{
      kind: "documented",
      url: LITELLM_URL,
      date: item.date,
      note: "Service tiers inferred from LiteLLM tier pricing keys (Phase 0 sourceless fill).",
    }];
    x.request_controls.coverage = "partial";
  }
}

/**
 * Check if any V3 reading shard emits `source: "litellm"` on any released-client breaking field
 * (`limits.input_window.source`, `limits.max_output.source`, `price.source`, or `cache.profiles[].source`).
 * Returns offending field paths; empty array means 100% compatible with released Go & TS clients.
 */
export function findBreakingLitellmSources(
  provider: string,
  readings: readonly {
    model: string;
    limits?: { input_window?: { source?: string }; max_output?: { source?: string } };
    price?: { source?: string };
    cache?: { profiles?: Record<string, { source?: string }> };
  }[],
): string[] {
  const violations: string[] = [];
  for (const reading of readings) {
    const ref = `${provider}/${reading.model}`;
    if (reading.limits?.input_window?.source === LITELLM_SOURCE) violations.push(`${ref}#limits.input_window.source`);
    if (reading.limits?.max_output?.source === LITELLM_SOURCE) violations.push(`${ref}#limits.max_output.source`);
    if (reading.price?.source === LITELLM_SOURCE) violations.push(`${ref}#price.source`);
    for (const [profileId, profile] of Object.entries(reading.cache?.profiles ?? {})) {
      if (profile.source === LITELLM_SOURCE) violations.push(`${ref}#cache.profiles.${profileId}.source`);
    }
  }
  return violations;
}
