import type { ChangedLedger } from "../changed.ts";
import { canonicalPiModel } from "../changed.ts";
import { isObject } from "../merge.ts";
import { ext, type Catalog, type PublishedModel } from "../schema.ts";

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
