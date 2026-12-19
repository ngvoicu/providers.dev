import type { JsonObject } from "../../src/core/merge.ts";
import type { AccountForecast } from "../../src/core/v3/contract.ts";
import type { z } from "zod";

export const FIXTURE_DATASET_VERSION = "ae57dc5cfefd7fa6";
export const FIXTURE_GENERATED_AT = "2026-12-05T00:00:00.000Z";
export const standardFacts = {
  at: "2026-12-05T12:00:00Z",
  api: null,
  region: "global",
  service_tier: "standard",
  batch: false,
  input_tokens: 1000,
  cache_hint: "none",
  billing_mode: null,
  request_option: null,
};
const unknownPrice = [null, null, null, null];
const unknownReference = { status: "unknown", reason: "no_api_model" };
const levels = ["low", "medium", "high", "xhigh", "max"];
const claude = "claude-subscription/claude-fable-5-2";
const astra = "openai/gpt-6.2-astra";
const astra6 = "openai/gpt-6-astra";
const codex = "openai-codex/gpt-6-astra";
const gemini = "google/gemini-3.1-pro-preview";
const vercel = "vercel/anthropic/claude-fable-5.2";
const deepseek = "deepseek/deepseek-v4-pro";
// What Google's model pages list as each Gemini model's inputs (data/authored/providers/google-ai-ultra.yaml).
const ultraKinds = ["text", "image", "video", "audio", "pdf"];
const before = "2027-02-28T23:59:59Z";
const boundary = "2027-03-01T00:00:00Z";
const noon = "2027-03-01T12:00:00Z";

const opus45Request = {
  source: "providers.dev",
  sources: {
    thinking_types: "provider-docs",
    temperature: "provider-docs",
    tools_strict: "models.dev",
    tools_updates: "models.dev",
    tools_search: "models.dev",
    cache_rules: "models.dev",
  },
  api_version: "2023-06-01",
  thinking_types: { adaptive: false, enabled: true, between_tools: false, disabled: true },
  temperature: true,
  tools_strict: true,
  tools_updates: [],
  tools_search: true,
  cache_rules: { explicit: { min_tokens: 4096, max_breakpoints: 4, targets: ["tools", "system", "messages"] } },
};

const body5m = { cache_control: { type: "ephemeral", ttl: "5m" } };
const bodyMixed = { cache_control: { type: "ephemeral", ttl: "1h" }, messages: [{ content: [body5m] }] };
const forecast: z.infer<typeof AccountForecast> = {
  gateway_protocol: 3,
  account: "claude-account",
  model: "claude-fable-5-2",
  answered: [],
  expected: claude,
  adds: { "cache.retention": "1h" },
  billing_mode: "included",
};
const answer = { request_id: "request", attempt_id: "answer", account: forecast.account, entry: claude };

function example(id: string, ref: string, facts: JsonObject, expect: JsonObject, extra: JsonObject = {}) {
  const slash = ref.indexOf("/");
  return {
    id,
    route: { provider: ref.slice(0, slash), model: ref.slice(slash + 1) },
    facts: { ...standardFacts, ...facts },
    expect,
    ...extra,
  } as {
    id: string;
    route: { provider: string; model: string };
    facts: JsonObject;
    expect: JsonObject;
    publication?: string;
  } & JsonObject;
}

const quote = (id: string, ref: string, facts: JsonObject, price: (number | null)[], expected: JsonObject = {}, extra: JsonObject = {}) =>
  example(id, ref, facts, { price, ...expected }, extra);
const claudeClient = (cache_hint: string, billing_mode: string | null) => ({ api: "messages", cache_hint, billing_mode });
const openai = (facts: JsonObject) => ({ api: "responses", ...facts });
const forecastBlock = { ttl: "5m", preserved: true, eligible: true, client_default: null };
const replay = (
  body: JsonObject,
  status: string | null,
  overage: string | null,
  write_tokens: { "5m": number | null; "1h": number | null } | null,
  total: number | null,
) => ({
  forecast,
  answer,
  observed_attempt: { ...answer, api: "messages", write_tokens },
  observation: { body, status, overage, credential_attributed: true },
  total,
});

export const cases = [
  quote("claude-quota-hour", claude, claudeClient("claude:plan-default", "included"), [8, 40, 0.2, 16], {
    billing: "included",
    retention_s: 3600,
    rely_on_s: 3600,
    promotional: false,
    conditions: [
      "On usage credits, once the plan's included usage is used up, Anthropic bills each token at its standard API rates, which are these rates (Anthropic's help page on usage credits, https://support.claude.com/en/articles/12429409-manage-usage-credits-for-paid-claude-plans).",
      "On a Pro plan, Claude Fable is paid with usage credits: every token is billed at these rates (Anthropic's plans page, https://claude.com/pricing).",
    ],
  }),
  quote("claude-quota-provimux", claude, claudeClient("claude:plan-default", "included"), [8, 40, 0.2, 16], { rely_on_s: 3600 }, { client: "agent+cliproxyapi" }),
  quote("claude-quota-through-override", claude, claudeClient("claude:plan-default", "included"), [8, 40, 0.2, 16], { rely_on_s: 3300 }, { client: "agent+cliproxyapi", publication: "fixture_client_through" }),
  quote("claude-paid-five-minutes", claude, claudeClient("claude:plan-default", "usage_credits"), [8, 40, 0.2, 10], { billing: "per_use", retention_s: 300, rely_on_s: 300 }),
  quote("claude-plan-mode-unobserved", claude, claudeClient("claude:plan-default", null), [8, 40, 0.2, null], { billing: null, rely_on_s: null }),
  quote("claude-subagent-default", claude, claudeClient("claude:subagent-default", null), [8, 40, 0.2, 10], { billing: null, retention_s: 300, rely_on_s: 300 }),
  quote("claude-explicit-five-under-hour-forecast", claude, claudeClient("5m", "included"), [8, 40, 0.2, 10], { retention_s: 300 }, { forecast, forecast_block: forecastBlock }),
  quote("claude-unknown-rewrite", claude, claudeClient("5m", "included"), [8, 40, 0.2, null], { retention_s: null }, {
    forecast: { ...forecast, adds: null },
    forecast_block: { ...forecastBlock, preserved: false },
  }),
  example("claude-top-level-only-five", claude, claudeClient("5m", "included"),
    { settled_mode: "included", block_ttls: ["5m"], write_tokens: { "5m": 100000, "1h": 0 }, write_usd: 1 },
    replay(body5m, "allowed", null, null, 100000)),
  example("claude-mixed-reported-buckets", claude, claudeClient("1h", "included"),
    { settled_mode: "included", block_ttls: ["1h", "5m"], write_tokens: { "5m": 100000, "1h": 250000 }, write_usd: 5 },
    replay(bodyMixed, "allowed_warning", null, { "5m": 100000, "1h": 250000 }, null)),
  example("claude-mixed-unsplit-usage", claude, claudeClient("1h", null),
    { settled_mode: null, block_ttls: ["1h", "5m"], write_tokens: null, write_usd: null }, replay(bodyMixed, null, null, null, 350000)),
  example("claude-answered-credits", claude, claudeClient("5m", "usage_credits"),
    { settled_mode: "usage_credits", billing: "per_use", write_usd: 1 }, replay(body5m, "rejected", "allowed_warning", null, 100000)),
  example("claude-answered-without-billing", claude, claudeClient("5m", null),
    { settled_mode: null, billing: null, write_usd: 1 }, replay(body5m, null, null, null, 100000)),
  example("claude-other-attempt", claude, claudeClient("5m", null), { settled_mode: null, write_usd: null },
    { ...replay(body5m, "allowed", null, null, 100000), answer: { ...answer, attempt_id: "retry" } }),

  quote("astra-272k-short", astra, openai({ input_tokens: 272000, cache_hint: "30m" }), [8, 40, 0.4, 10],
    { rely_on_s: 1800, recommended_api: "responses", registration: { effort_levels: levels, effort_updates: true, effort_default: null } }),
  quote("astra-long-context-long-retention", astra, openai({ input_tokens: 272001, cache_hint: "12h" }), [16, 60, 0.8, 40], { rely_on_s: 43200 },
    { body: { prompt_cache_options: { ttl: "12h" } } }),
  quote("astra-breakpoint-overrides-request", astra, openai({ cache_hint: "30m" }), [8, 40, 0.4, 10], {},
    { body: { prompt_cache_options: { ttl: "12h" } }, block: { prompt_cache_breakpoint: { ttl: "30m" } } }),
  quote("astra-chat-no-long", astra, { api: "chat-completions", cache_hint: "12h" }, [8, 40, 0.4, null],
    { rely_on_s: null, registration: { effort_levels: levels, effort_updates: false, effort_default: null } }),
  quote("astra-priority-long", astra, openai({ input_tokens: 272001, service_tier: "priority", cache_hint: "12h" }), [32, 120, 1.6, 80]),
  quote("astra-batch-short", astra, openai({ batch: true, cache_hint: "30m" }), [4, 20, 0.2, 5]),
  quote("astra-flex-unpriced", astra, openai({ service_tier: "flex" }), unknownPrice),
  quote("astra-fast-unknown", astra, openai({ service_tier: "fast" }), unknownPrice),
  quote("astra-ultrafast-last-promo-second", astra, openai({ service_tier: "ultrafast", at: before }), [24, 120, 1.2, 30], {}, { publication: "before" }),
  quote("astra-ultrafast-first-new-second", astra, openai({ service_tier: "ultrafast", at: boundary }), [48, 240, 2.4, 60], {}, { publication: "before" }),
  quote("astra-boundary-rebuild", astra, openai({ service_tier: "ultrafast", at: boundary }), [48, 240, 2.4, 60], {}, { publication: "boundary" }),
  quote("astra-noon-rebuild", astra, openai({ service_tier: "ultrafast", at: noon }), [48, 240, 2.4, 60], {}, { publication: "noon" }),
  quote("astra-before-held-noon", astra, openai({ service_tier: "ultrafast", at: "2027-03-01T11:59:59.999Z" }), unknownPrice, {}, { publication: "noon" }),
  quote("astra-standard-after-pruning", astra, openai({ at: noon }), [8, 40, 0.4, 10], {}, { publication: "noon" }),
  quote("gpt6-astra-short", astra6, openai({ input_tokens: 272000 }), [10, 50, 1, 12.5]),
  quote("gpt6-astra-long", astra6, openai({ input_tokens: 272001, cache_hint: "12h" }), [20, 75, 2, 50]),
  quote("gpt6-astra-priority", astra6, openai({ service_tier: "priority", input_tokens: 272001, cache_hint: "12h" }), [40, 150, 4, 100]),
  quote("gpt6-astra-ultrafast", astra6, openai({ service_tier: "ultrafast", input_tokens: 272001, cache_hint: "12h" }), [120, 450, 12, 300]),
  quote("gpt6-astra-flex", astra6, openai({ service_tier: "flex", input_tokens: 272001, cache_hint: "30m" }), [10, 37.5, 1, 12.5], { billing: "per_use" }),
  quote("gpt6-astra-batch", astra6, openai({ batch: true, input_tokens: 272001, cache_hint: "12h" }), [10, 37.5, 1, 25]),
  quote("gpt6-astra-flex-batch-unknown", astra6, openai({ service_tier: "flex", batch: true }), unknownPrice),
  quote("healthcare-unknown-write", "openai/gpt-6-astra-healthcare", openai({ cache_hint: "12h" }), [10, 50, 1, null], { promotional: true }),
  quote("healthcare-no-dated-successor", "openai/gpt-6-astra-healthcare", openai({ cache_hint: "12h", at: "2027-01-01T00:00:00Z" }),
    [10, 50, 1, null], {
      promotional: true,
      conditions: ["OpenAI calls this price promotional, available at least through December 31, 2026. It states no price for after that."],
    }),
  quote("codex-ordinary-reference", codex, openai({}), [10, 50, 1, 12.5], {
    billing: "included",
    reference_ref: astra6,
    rely_on_s: 1200,
    registration: { effort_updates: true },
  }),
  quote("codex-observed-client", codex, openai({}), [10, 50, 1, 12.5], { rely_on_s: 1200 }, { client: "agent+cliproxyapi" }),
  quote("codex-priority-advertised", codex, openai({ service_tier: "priority", input_tokens: 272001 }), [40, 150, 4, 50]),
  quote("codex-ultrafast-advertised", codex, openai({ service_tier: "ultrafast", input_tokens: 272001 }), [120, 450, 12, 150]),
  quote("codex-flex-unadvertised", codex, openai({ service_tier: "flex", input_tokens: 272001 }), unknownPrice, { billing: "included" }),
  quote("devin-fable-listing-effort", "devin/claude-fable-5-2", {}, [8, 40, 0.2, 10], {
    access: "subscription",
    billing: "per_use",
    rely_on_s: 300,
    recommended_api: null,
    registration: { input_kinds: ["text", "image"], effort_levels: levels, effort_updates: null, effort_default: null },
  }),
  quote("devin-haiku-at-least-and-variants", "devin/claude-haiku-5-5", {}, [0.1, 0.5, 0.01, 0.125], {
    access: "subscription",
    billing: "per_use",
    rely_on_s: 300,
    limits: { input_window: 999500, max_output: 128000 },
  }),
  quote("devin-own-metered", "devin/swe-2-1-lightning", {}, [5, 25, 0.5, null], { access: "subscription", billing: "per_use", reference: unknownReference }),
  quote("devin-own-metered-unsupported-tier", "devin/swe-2-1-lightning", { service_tier: "flex" }, unknownPrice, { billing: "per_use", reference: unknownReference }),
  quote("codex-batch-unestablished", codex, openai({ batch: true }), unknownPrice, { billing: "included" }),
  quote("step-router-in-plan", "stepfun-step-plan/step-router-v1", {}, unknownPrice, { access: "subscription", billing: "included", reference: unknownReference }),

  ...["responses", "messages", "chat-completions", null].flatMap((api) => ["caching:auto", "caching:other", null].flatMap((request_option) =>
    ["1h", "none", null].map((cache_hint) => {
      const values = [api, request_option, cache_hint];
      const hour = ["responses", "caching:auto", "1h"];
      const short = values.some((fact, i) => fact !== null && fact !== hour[i]);
      const seconds = short ? 300 : values.includes(null) ? null : 3600;
      const body = request_option === null || cache_hint === null ? null : {
        ...(request_option === "caching:auto" ? { caching: "auto" } : {}),
        ...(cache_hint === "1h" ? { cache_ttl: "1h" } : {}),
      };
      return quote(`vercel-matrix-${values.map((fact) => fact ?? "unobserved").join("-")}`, vercel, { api, request_option, cache_hint },
        [8, 40, 0.2, seconds === 300 ? 10 : seconds === 3600 ? 16 : null], { retention_s: seconds }, body === null ? {} : { body });
    }))),
  quote("vercel-nested-option-does-not-apply", vercel, { api: "responses", request_option: "caching:other", cache_hint: "1h" }, [8, 40, 0.2, 10],
    { retention_s: 300 }, { body: { providerOptions: { gateway: { caching: "auto" } }, cache_ttl: "1h" } }),
  quote("vercel-invalid-ttl-advisory", vercel, { api: "responses", request_option: "caching:auto", cache_hint: "nonsense" }, [8, 40, 0.2, 10],
    { retention_s: 300 }, { body: { caching: "auto", cache_ttl: "nonsense" } }),

  quote("fable-no-200k-step", "anthropic/claude-fable-5-2", { api: "messages", input_tokens: 200000, cache_hint: "5m" }, [8, 40, 0.2, 10], { retention_s: 300, rely_on_s: 300 }),
  quote("fable-no-200k-step-hour", "anthropic/claude-fable-5-2", { api: "messages", input_tokens: 200001, cache_hint: "1h" }, [8, 40, 0.2, 16], { retention_s: 3600 }),
  quote("fable-fast", "anthropic/claude-fable-5-2", { api: "messages", service_tier: "fast", cache_hint: "1h" }, [16, 80, 0.4, 32]),
  quote("digitalocean-short", "digitalocean/anthropic-claude-opus-5.5", { input_tokens: 200000, cache_hint: "5m" }, [4, 20, 0.2, 5]),
  quote("digitalocean-long", "digitalocean/anthropic-claude-opus-5.5", { input_tokens: 200001, cache_hint: "5m" }, [8, 30, 0.4, 10]),
  quote("gemini-200k", gemini, { input_tokens: 200000 }, [2, 12, 0.2, null]),
  quote("gemini-flex-200001", gemini, { input_tokens: 200001, service_tier: "flex" }, [2, 9, 0.4, null]),
  quote("gemini-batch-200k", gemini, { input_tokens: 200000, batch: true }, [1, 6, 0.2, null]),
  quote("gemini-batch-200001", gemini, { input_tokens: 200001, batch: true }, [2, 9, 0.4, null]),
  quote("gemini-batch-unknown-200k", gemini, { input_tokens: 200000, batch: null }, [null, null, 0.2, null]),
  quote("gemini-batch-unknown-200001", gemini, { input_tokens: 200001, batch: null }, [null, null, 0.4, null]),
  quote("gemini-batch-and-size-unknown", gemini, { input_tokens: null, batch: null }, unknownPrice),
  example("gemini-tts-modality", "google/gemini-3.1-flash-tts-preview", {}, { limits: { input_window: 8192, max_output: 16384 }, output_kinds: ["audio"] }),
  example("gemini-omni-modality", "google-vertex/gemini-omni-1.2-flash", {}, { limits: { input_window: 131072, max_output: 260640 }, output_kinds: ["video"] }),

  ...[
    ["off-peak-before", "2026-12-07T00:59:00Z", false], ["peak-start", "2026-12-07T01:00:00Z", true],
    ["off-peak-first-end", "2026-12-07T04:00:00Z", false], ["peak-second-start", "2026-12-07T06:00:00Z", true],
    ["off-peak-second-end", "2026-12-07T10:00:00Z", false], ["fixture-holiday", "2026-12-08T02:00:00Z", false],
    ["weekend", "2026-12-06T02:00:00Z", false], ["uncovered-monday", "2026-12-14T02:00:00Z", null],
  ].map(([label, at, peak]) => quote(`deepseek-${label}`, deepseek, { at: at as string },
    peak === true ? [1.32, 3.96, 0.044, null] : peak === false ? [0.66, 1.98, 0.022, null] : unknownPrice, {}, { publication: "fixture_deepseek_calendar" })),
  quote("deepseek-live-withheld-calendar", deepseek, { at: "2026-12-07T02:00:00Z" }, unknownPrice, {
    promotional: false,
    conditions: ["These are DeepSeek's off-peak rates. At peak hours, 01:00 to 04:00 and 06:00 to 10:00 UTC, Monday through Friday, excluding Chinese public holidays, every rate is twice these."],
  }),
  quote("deepseek-live-known-off-peak", deepseek, { at: "2026-12-07T04:00:00Z" }, [0.66, 1.98, 0.022, null]),
  quote("vertex-fable-global", "google-vertex/claude-fable-5-2@default", { cache_hint: "1h" }, [8, 40, 0.2, 16]),
  quote("vertex-fable-regional", "google-vertex/claude-fable-5-2@default", { region: "regional", cache_hint: "1h" }, [8.8, 44, 0.22, 17.6]),
  quote("vertex-fable-region-unknown", "google-vertex/claude-fable-5-2@default", { region: null, cache_hint: "1h" }, unknownPrice),
  quote("bedrock-sol-global", "amazon-bedrock/global.openai.gpt-6.1-sol", {}, [2, 10, 0.1, 2.5]),
  quote("bedrock-sol-us", "amazon-bedrock/us.openai.gpt-6.1-sol", {}, [2.2, 11, 0.11, 2.75]),
  quote("vertex-flash-intro", "google-vertex/gemini-3.8-flash", { at: "2026-12-31T23:59:59Z" }, [0.75, 3.75, 0.075, null]),
  example("vertex-flash-list", "google-vertex/gemini-3.8-flash", { at: "2027-01-01T00:00:00Z" }, { input: 1.5, output: 7.5 }),
  ...([["standard", "global", 3.75], ["standard", "regional", 4.125], ["priority", "global", 6.75]] as const).map(([service_tier, region, cache_write]) =>
    example(`vertex-neon-write-${service_tier}-${region}`, "google-vertex/gemini-4-neon", { at: "2027-01-12T00:00:00Z", service_tier, region }, { cache_write })),
  example("vertex-neon-before-write", "google-vertex/gemini-4-neon", { at: "2027-01-11T23:59:59.999Z" }, { cache_write: null }),
  ...["in_memory", "24h"].flatMap((cache_hint) => [200000, 200001].map((input_tokens) =>
    example(`muse-ember-${cache_hint}-${input_tokens}`, "meta/muse-ember-1.0", { api: "responses", cache_hint, input_tokens },
      { cache_read: input_tokens === 200000 ? 0.004 : 0.012 }))),
  ...[32000, 32001].flatMap((input_tokens) => ["cache:explicit", "cache:implicit", null].map((request_option) => {
    const high = input_tokens === 32001;
    return quote(`alibaba-${input_tokens}-${request_option ?? "mode-unknown"}`, "alibaba-cn/glm-5.1", { input_tokens, request_option },
      [high ? 1.1 : 0.825, high ? 3.851 : 3.301,
        request_option === "cache:explicit" ? high ? 0.11 : 0.0825 : request_option === "cache:implicit" ? high ? 0.22 : 0.165 : null,
        request_option === "cache:explicit" ? high ? 1.375 : 1.03125 : null]);
  })),
  ...["responses", "chat-completions", "messages"].map((api) =>
    example(`kimi-${api}-request-setting`, "moonshotai/kimi-k3.1-pro", { api, cache_hint: "1h" }, { retention_s: 3600, cache_write: 4 }, {
      body: api === "messages" ? { cache_control: { type: "ephemeral", ttl: "1h" } } : { prompt_cache_options: { mode: "implicit", ttl: "1h" } },
    })),
  example("kimi-nested-only-default", "moonshotai/kimi-k3.1-pro", { api: "messages" }, { retention_s: 300, cache_write: 2 },
    { body: { messages: [{ role: "user", content: [{ type: "text", text: "test", cache_control: { type: "ephemeral", ttl: "1h" } }] }] } }),
  quote("unsupported-image-condition", "decisionmodels/s1-vision", {}, [null, 0, null, null]),

  // ---- v3 wire shorthands, retention.default: null, withheld null limits, and listing-only readings ----
  quote("v3-retention-default-null-qwen4-max-unselected", "alibaba/qwen4-max", { api: "chat-completions" }, [1.5, 4.5, 0.075, null], {
    retention_s: null,
    rely_on_s: null,
    limits: { input_window: null, max_output: 262144 },
    registration: { effort_levels: ["none", "low", "high", "xhigh"], effort_default: "high", effort_updates: false },
  }),
  quote("v3-retention-default-null-qwen4-max-explicit", "alibaba/qwen4-max", { api: "chat-completions", request_option: "cache:explicit", cache_hint: "5m" }, [1.5, 4.5, 0.075, 1.875], {
    retention_s: 300,
    rely_on_s: 300,
  }),
  quote("v3-retention-default-null-qwen4-max-cn-implicit", "alibaba-cn/qwen4-max", { api: "chat-completions", request_option: "cache:implicit" }, [1.497163, 4.491489, 0.074858, null], {
    retention_s: 300,
    rely_on_s: 300,
    limits: { input_window: 1000000, max_output: 262144 },
  }),
  quote("v3-retention-default-null-aimlapi-short", "aimlapi/anthropic/claude-opus-5.5", {}, [4, 20, 0.2, 5], { retention_s: 300, rely_on_s: 300 }),
  quote("v3-retention-default-null-aimlapi-hour", "aimlapi/anthropic/claude-opus-5.5", { cache_hint: "1h" }, [4, 20, 0.2, 8], { retention_s: 3600, rely_on_s: 3600 }),
  quote("v3-cache-shorthand-no", "aigrow/gpt-6.2-astra", {}, [2, 10, null, null], { retention_s: null, rely_on_s: null }),
  quote("v3-cache-shorthand-bare-yes", "abliteratedllm/deepseek-v4.1-flash-1017", {}, [0.27, 1.08, 0.0054, null], { retention_s: null, rely_on_s: null }),
  quote("v3-listing-only-limits", "google/gemini-2.5-flash", {}, unknownPrice, {
    access: null,
    billing: null,
    limits: { input_window: 1048576, max_output: 65536 },
  }),
  quote("v3-listing-only-variants", "antigravity/gemini-4-neon", {}, unknownPrice, {
    access: null,
    billing: null,
    limits: { input_window: null, max_output: null },
    registration: { input_kinds: null, effort_levels: ["low", "medium", "high", "xhigh"], effort_default: null, effort_updates: null },
  }),

  // ---- Google AI Ultra identity cohort (4 cases) + Gemini 2027-01-12 partial-price cohort (10 cases) ----
  quote("google-ai-ultra-flash-lite-identity", "google-ai-ultra/gemini-3.5-flash-lite", { api: "interactions" }, [0.3, 2.5, 0.03, null], {
    access: "subscription",
    billing: "included",
    reference_ref: "google/gemini-3.5-flash-lite",
    recommended_api: "interactions",
    // Google's page for the plan states no limit: Pi's catalog gives both, marked pi.dev.
    limits: { input_window: 1048576, max_output: 65536 },
    registration: { input_kinds: ultraKinds, effort_levels: ["minimal", "low", "medium", "high"], effort_default: null, effort_updates: null },
  }),
  quote("google-ai-ultra-carbon-identity", "google-ai-ultra/gemini-4-carbon", { api: "interactions" }, [4, 20, 0.2, null], {
    access: "subscription",
    billing: "included",
    reference_ref: "google/gemini-4-carbon",
    recommended_api: "interactions",
    registration: { input_kinds: ultraKinds, effort_levels: ["low", "medium", "high"], effort_default: null, effort_updates: null },
  }),
  quote("google-ai-ultra-hydrogen-identity", "google-ai-ultra/gemini-4-hydrogen", { api: "interactions" }, [1.5, 7.5, 0.075, null], {
    access: "subscription",
    billing: "included",
    reference_ref: "google/gemini-4-hydrogen",
    recommended_api: "interactions",
    registration: { input_kinds: ultraKinds, effort_levels: ["low", "medium", "high", "xhigh"], effort_default: null, effort_updates: null },
  }),
  quote("google-ai-ultra-neon-identity", "google-ai-ultra/gemini-4-neon", { api: "interactions" }, [3, 15, 0.15, null], {
    access: "subscription",
    billing: "included",
    reference_ref: "google/gemini-4-neon",
    recommended_api: "interactions",
    registration: { input_kinds: ultraKinds, effort_levels: ["low", "medium", "high", "xhigh"], effort_default: null, effort_updates: null },
  }),
  ...([
    ["google", "gemini-4-argon", 20],
    ["google", "gemini-4-carbon", 20],
    ["google", "gemini-4-hydrogen", 7.5],
    ["google", "gemini-4-neon", 15],
    ["github-copilot", "gemini-4-carbon", 20],
    ["github-copilot", "gemini-4-hydrogen", 7.5],
    ["github-copilot", "gemini-4-neon", 15],
    ["google-ai-ultra", "gemini-4-carbon", 20],
    ["google-ai-ultra", "gemini-4-hydrogen", 7.5],
    ["google-ai-ultra", "gemini-4-neon", 15],
  ] as const).map(([provider, model, output]) =>
    quote(`gemini-2027-partial-${provider}-${model}`, `${provider}/${model}`, { at: "2027-01-12T00:00:00Z" }, [null, output, null, null], {
      output,
    })),

  // ---- What an API accepts in a request (registration.request, the reading's request block for facts.api) ----
  // Claude Opus 4.5 and 4.6 look the same in models.dev; Anthropic's Thinking page says 4.5 refuses adaptive thinking.
  example("v3-request-messages-opus-4-5", "claude-subscription/claude-opus-4-5-20251101", { api: "messages" }, {
    registration: { request: opus45Request },
  }),
  example("v3-request-messages-opus-4-6", "claude-subscription/claude-opus-4-6", { api: "messages" }, {
    registration: { request: { ...opus45Request, thinking_types: { adaptive: true, enabled: true, between_tools: false, disabled: true } } },
  }),
  example("v3-request-responses", astra6, openai({}), {
    registration: {
      request: {
        source: "models.dev",
        temperature: false,
        tools_strict: true,
        tools_updates: ["add", "remove", "replace"],
        tools_freeform: ["text", "lark", "regex"],
        tools_search: true,
        cache_rules: { explicit: { min_tokens: 1024, max_breakpoints: 4 }, implicit: { min_tokens: 1024 } },
      },
    },
  }),
  example("v3-request-no-block", astra6, { api: "chat-completions" }, { registration: { request: null } }),
  // A withheld fact (sources of the same rank disagree) is null; synthetic, never applied to the live reading.
  example("v3-request-thinking-withheld", "claude-subscription/claude-opus-4-5-20251101", { api: "messages" }, {
    registration: { request: { ...opus45Request, thinking_types: null } },
  }, { publication: "fixture_request_withheld" }),
];

export const dates = { before, boundary, noon };
