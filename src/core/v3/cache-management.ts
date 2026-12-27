// `cache_management` of /api/v3/entries: whether pi-cache-keeper, once the feature is enabled and with every other
// setting at its default, keeps an entry's cache warm and compacts the session before that cache expires. The rules are
// those of the published releases named in PI_CACHE_KEEPER_RELEASES; `npm run check:clients` holds them to the clients' own code.
// Build-only and pure: it reads the public readings, the Pi routes and what Pi's catalog says of each model. Whatever
// it cannot decide is false.
import type { z } from "zod";
import type { PiModelRoute } from "../pi.ts";
import type { CacheActionsJSON, CacheManagementJSON, PiWay, ProviderReadingsJSON, ReadingJSON } from "./contract.ts";
import type { PairJSON } from "./internal-contract.ts";
import { derivePiPairs } from "./projection.ts";
import { evaluateReading } from "./readings.ts";
import { expandCache, match, select } from "./select.ts";

/** The releases the rules below are read from. */
export const PI_CACHE_KEEPER_RELEASES = { pi: "1.11.0", extension: "0.18.0", provimux: "8.1.39-pmx.1" } as const;

/** The extension's own limits, at its default settings. */
export const KEEPER_LIMITS = {
  /** A cache that lives shorter than this is not refreshed. */
  refreshed_lifetime_s: 60,
  /** A smaller session is not compacted before expiry. */
  compacted_session_tokens: 140_000,
  /** The output a summary must have left, and the room kept free beside it. */
  summary_output_tokens: 16_000,
  summary_margin_tokens: 4_000,
} as const;

/** The size of the session the actions are priced for, in tokens. */
const SESSION_TOKENS = KEEPER_LIMITS.compacted_session_tokens;

/** The sources of a lifetime that somebody checked. An imported lifetime (models.dev, pi.dev) never counts. */
const CHECKED_SOURCES: readonly (string | undefined)[] = ["measured", "provider-docs", "providers.dev"];

const NEITHER: CacheActionsJSON = { keep_warm: false, compact_before_expiry: false };

/** How a request reaches an entry: what the rules need to know beside the entry's own reading. */
interface Sending {
  /** The API of the reading that serves it. */
  api: string;
  region?: string | undefined;
  /** The cache lifetime the request reaches the provider with. */
  cache_hint?: string;
  billing_mode?: string;
  /** The client whose own measured lifetime counts (`cache.profiles.*.through`). */
  client?: string;
  /** Provimux translates the request to Chat Completions: it asks for no cache lifetime, and must be billed per use. */
  translated?: true;
  /** The one lifetime a refresh is allowed on, and only where a request that asks for none gets it. */
  default_lifetime?: { profile: string; retention_s: number };
  /** The request thinks on a token budget, which a refresh of one output token cannot carry. */
  thinksOnBudget: boolean;
}

/** The two actions for requests sent one way: a checked lifetime, a known window and output, and a complete price. */
function actionsOf(reading: ReadingJSON, sending: Sending, generatedAt: string): CacheActionsJSON {
  if (!reading.apis?.includes(sending.api)) return NEITHER;
  const { api, region, cache_hint = "none", billing_mode, client = null } = sending;
  const facts = { at: generatedAt, batch: false, input_tokens: SESSION_TOKENS, service_tier: "standard", api, region, cache_hint, billing_mode };
  const cache = expandCache(reading.cache);
  const profile = select(cache.regimes, facts);
  if (profile === null || !CHECKED_SOURCES.includes(cache.profiles[profile]?.source)) return NEITHER;

  const { rely_on_s: lifetime, retention_s, limits, billing, price } = evaluateReading(reading, facts, generatedAt, client);
  const only = sending.default_lifetime;
  if (only && (profile !== only.profile || cache.retention_default !== only.profile || retention_s !== only.retention_s)) return NEITHER;
  const [input, output, read, listedWrite] = price;
  if (!lifetime || !limits.input_window || !limits.max_output || input == null || output == null || read == null) return NEITHER;
  // Only Anthropic Messages reports what a request wrote: on any other API an entry without a write price bills a write as input.
  const write = api !== "messages" && !publishesWritePrice(reading) ? input : listedWrite;
  if (write == null) return NEITHER;
  if (sending.translated ? billing !== "per_use" : publishesWritePrice(reading) && !retentionPriced(reading, facts, generatedAt)) return NEITHER;

  // A refresh reads the session and answers one token; it must cost less than what a miss would add.
  const missCost = SESSION_TOKENS * (write - read);
  const refreshCost = SESSION_TOKENS * read + output;
  // The smallest session compacted must leave its summary room in the window.
  const windowLeft = limits.input_window - KEEPER_LIMITS.compacted_session_tokens - KEEPER_LIMITS.summary_margin_tokens;
  const summaryRoom = Math.min(limits.max_output, windowLeft);
  return {
    keep_warm: !sending.thinksOnBudget && lifetime >= KEEPER_LIMITS.refreshed_lifetime_s && missCost > refreshCost,
    compact_before_expiry: summaryRoom >= KEEPER_LIMITS.summary_output_tokens,
  };
}

const publishesWritePrice = (reading: ReadingJSON): boolean =>
  (reading.price?.text ?? []).some(({ value }) => Object.values(value?.cache_write ?? {}).some((rate) => rate !== null));

/** Whether every cache lifetime the entry offers on the request's API has a write price. */
function retentionPriced(reading: ReadingJSON, facts: Readonly<Record<string, unknown>> & { api: string }, generatedAt: string): boolean {
  return expandCache(reading.cache).retention_options
    .filter(({ when }) => match(when ?? {}, { api: facts.api }) !== false)
    .every(({ profile }) => evaluateReading(reading, { ...facts, cache_hint: profile }, generatedAt).price[3] !== null);
}

// ---- Direct: Pi's own providers

/** The Pi formats the extension sends its requests on, with the API of a reading each is. */
const DIRECT_APIS: Readonly<Record<string, string>> = {
  "anthropic-messages": "messages",
  "google-generative-ai": "generate-content",
  "google-interactions": "interactions",
  "google-vertex": "generate-content",
  "mistral-conversations": "chat-completions",
  "openai-codex-responses": "responses",
  "openai-completions": "chat-completions",
  "openai-responses": "responses",
};

/** The region each provider's own API host serves. */
const HOST_REGIONS: Readonly<Record<string, string>> = {
  "api.anthropic.com": "global",
  "api.eu.mistral.ai": "eu",
  "api.grok.com": "global",
  "api.mistral.ai": "global",
  "api.openai.com": "global",
  "api.us.mistral.ai": "us",
  "api.x.ai": "global",
  "generativelanguage.googleapis.com": "global",
  "us.api.grok.com": "us",
  "us.api.x.ai": "us",
};

function hostRegion(baseUrl: string): string | undefined {
  if (!URL.canParse(baseUrl)) return undefined;
  const { hostname, pathname } = new URL(baseUrl);
  if (hostname === "aiplatform.googleapis.com" && /\/locations\/global(\/|$)/.test(pathname)) return "global";
  if (hostname.endsWith("-aiplatform.googleapis.com")) return "regional";
  return HOST_REGIONS[hostname];
}

/** Whether Pi, at its default thinking level, gives the model a token budget to think on instead of an effort. */
function piThinksOnBudget(model: PiModelRoute): boolean {
  if (!model.reasoning) return false;
  if (model.api === "anthropic-messages") return !model.adaptive_thinking && !model.mid_conversation_effort;
  return model.api === "openai-completions" && (model.thinking_format === "deepseek" || model.thinking_format === "zai");
}

/**
 * On OpenRouter any of several companies may serve a session: a cache there is timed only where a write price is
 * published, and never for Google's models.
 */
const mayTime = (provider: string, reading: ReadingJSON): boolean =>
  provider !== "openrouter" || (publishesWritePrice(reading) && !/^~?google\//.test(reading.model));

/**
 * The actions through one Pi provider's sign-in. ChatGPT's sign-in to Pi's `openai` provider uses the Responses API of
 * api.openai.com, where Pi leaves out the output limit and the cache options: the extension leaves its cache to Pi.
 */
function directActions(provider: string, reading: ReadingJSON, pair: PairJSON, model: PiModelRoute | undefined, generatedAt: string): CacheActionsJSON {
  const api = model && DIRECT_APIS[model.api];
  if (!api || !mayTime(provider, reading) || (pair.sign_in === "login" && pair.provider === "openai")) return NEITHER;
  return actionsOf(reading, {
    api,
    region: hostRegion(model.base_url),
    ...(provider === "claude-subscription" ? { billing_mode: "included" } : {}),
    thinksOnBudget: piThinksOnBudget(model),
  }, generatedAt);
}

// ---- Through Provimux, with one standard account

/** The providers whose accounts Provimux holds a refresh or a summary to, and how it sends one there. */
const PROVIMUX_SENDINGS: Readonly<Record<string, Omit<Sending, "client" | "thinksOnBudget">>> = {
  anthropic: { api: "messages", region: "global" },
  // Provimux adds the 1-hour lifetime to a Claude login's requests.
  "claude-subscription": { api: "messages", cache_hint: "1h", billing_mode: "included" },
  google: { api: "generate-content", region: "global" },
  moonshotai: { api: "chat-completions", translated: true, default_lifetime: { profile: "5m", retention_s: 300 } },
  openai: { api: "responses", region: "global" },
  "openai-codex": { api: "responses" },
  openrouter: { api: "chat-completions", translated: true },
};

/** OpenRouter ids that name a router or a routing rule instead of one model. */
const isRouted = (model: string): boolean =>
  model === "auto" || model.startsWith("openrouter/") || model.includes("@preset/") || /:(nitro|floor|online)$/.test(model);

/**
 * How pi-provimux makes a Claude model think on Anthropic Messages, from the model's request facts; undefined where the
 * facts do not say, and the model stays on the Codex format, which Provimux does not hold to a Claude account.
 */
function claudeThinking(reading: ReadingJSON): "adaptive" | "budget" | "none" | undefined {
  const facts = reading.request?.messages;
  if (!facts) return undefined;
  const types = facts.thinking_types;
  if (!types) return reading.effort_levels?.length === 0 ? "none" : undefined;
  if (types.adaptive) return reading.effort_levels?.some((level) => level !== "none") ? "adaptive" : undefined;
  return types.enabled ? "budget" : "none";
}

/** The actions for an entry through Pi, pi-provimux and Provimux. */
export function provimuxActions(provider: string, reading: ReadingJSON, generatedAt: string): CacheActionsJSON {
  const sending = PROVIMUX_SENDINGS[provider];
  if (!sending || !mayTime(provider, reading) || (provider === "openrouter" && isRouted(reading.model))) return NEITHER;
  const thinking = sending.api === "messages" ? claudeThinking(reading) : "none";
  if (thinking === undefined) return NEITHER;
  const actions = actionsOf(reading, { ...sending, client: "agent+cliproxyapi", thinksOnBudget: thinking === "budget" }, generatedAt);
  // Provimux holds a refresh to a Moonshot account, not a summary.
  return provider === "moonshotai" ? { ...actions, compact_before_expiry: false } : actions;
}

// ---- Every entry

/** The `cache_management` of every catalog entry, by `provider/model`. */
export function cacheManagementOf(
  shards: readonly ProviderReadingsJSON[],
  piRoutes: readonly z.infer<typeof PiWay>[],
  piModels: readonly PiModelRoute[],
  generatedAt: string,
): Map<string, CacheManagementJSON> {
  const pairs = derivePiPairs(shards, piRoutes);
  const modelKey = (provider: string, model: string): string => JSON.stringify([provider, model]);
  const piModelOf = new Map(piModels.map((model) => [modelKey(model.pi_provider, model.model), model]));
  const entriesReached = new Map<string, number>();
  const pairKey = (pair: PairJSON): string => `${pair.sign_in} ${modelKey(pair.provider, pair.model)}`;
  for (const pair of [...pairs.values()].flat()) entriesReached.set(pairKey(pair), (entriesReached.get(pairKey(pair)) ?? 0) + 1);

  const managed = new Map<string, CacheManagementJSON>();
  for (const { provider, readings } of shards) {
    for (const reading of readings) {
      if (reading.listing_only) continue;
      const ref = `${provider}/${reading.model}`;
      const direct = pairs.get(ref)!
        // A Pi model that reaches several entries has no one price or lifetime.
        .filter((pair) => entriesReached.get(pairKey(pair)) === 1)
        .map((pair) => directActions(provider, reading, pair, piModelOf.get(modelKey(pair.provider, pair.model)), generatedAt));
      managed.set(ref, {
        pi_cache_keeper: {
          direct: {
            keep_warm: direct.some(({ keep_warm }) => keep_warm),
            compact_before_expiry: direct.some(({ compact_before_expiry }) => compact_before_expiry),
          },
          provimux: provimuxActions(provider, reading, generatedAt),
        },
      });
    }
  }
  return managed;
}
