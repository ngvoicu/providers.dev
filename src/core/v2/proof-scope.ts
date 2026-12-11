// Typed scope and pending-measurement notes for the reliability proof report (RP-06).
// Pure build-time configuration: defines ONLY which models/routes are in scope, postponed groups,
// and scheduled/pending measurement explanations. Holds zero numeric values, prices, limits, or pass labels.
// Pending notes are automatically retired whenever the live v2 dataset records any measurement for that (ref, quantity).
import { z } from "zod";
import { Day, Provider, Quantity, Ref, S } from "./contract.ts";

export const ProofQuantitySchema = Quantity;
export type ProofQuantity = z.infer<typeof ProofQuantitySchema>;

export const PROOF_QUANTITIES: readonly ProofQuantity[] = [
  "price",
  "input_window",
  "max_output",
  "cache_short",
  "cache_long",
] as const;

export const PinnedEntrySchema = z.strictObject({
  ref: Ref,
  /** Optional display label override for grouping/sorting; the entry's live name is always read from the dataset. */
  model_label: S.optional(),
  /** Optional subgroup key and label within the group. */
  subgroup: S.optional(),
  subgroup_label: S.optional(),
  /** When set, a missing entry in the dataset is treated as intentionally unlisted (`explained`) rather than broken. */
  unlisted_reason: S.optional(),
});
export type PinnedEntry = z.infer<typeof PinnedEntrySchema>;

export const ActiveProviderSelectorSchema = z.strictObject({
  provider: Provider,
  /** Entry `status` values considered inactive and excluded (default: deprecated, retired). */
  exclude_statuses: z.array(S).default(["deprecated", "retired"]),
  /** Exclude entries whose listing offers all carry a non-null `removed_on` date. */
  exclude_removed_offers: z.boolean().default(true),
  /** Optional subgroup strategy applied dynamically to matched entries. */
  subgroup_by: z.enum(["none", "devin_family"]).default("none"),
});
export type ActiveProviderSelector = z.infer<typeof ActiveProviderSelectorSchema>;

export const RouteNoteSchema = z.strictObject({
  route: Provider,
  route_label: S,
  status: z.enum(["explained", "postponed", "info"]),
  note: S,
});
export type RouteNote = z.infer<typeof RouteNoteSchema>;

export const ProofGroupConfigSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  title: S,
  description: S.optional(),
  entries: z.array(PinnedEntrySchema).default([]),
  active_providers: z.array(ActiveProviderSelectorSchema).default([]),
  route_notes: z.array(RouteNoteSchema).default([]),
});
export type ProofGroupConfig = z.infer<typeof ProofGroupConfigSchema>;

export const RecentReleasesConfigSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/).default("recent"),
  title: S.default("Recent releases"),
  since: Day,
  providers: z.array(Provider).min(1),
});
export type RecentReleasesConfig = z.infer<typeof RecentReleasesConfigSchema>;

export const PostponedNoticeSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  title: S,
  providers: z.array(Provider).min(1),
  note: S,
});
export type PostponedNotice = z.infer<typeof PostponedNoticeSchema>;

export const PendingNoteConfigSchema = z
  .strictObject({
    /** Match a single `provider/model` entry. */
    ref: Ref.optional(),
    /** Match an explicit list of `provider/model` entries. */
    refs: z.array(Ref).min(1).optional(),
    /** Match every entry under a provider. */
    provider: Provider.optional(),
    quantities: z.array(ProofQuantitySchema).min(1),
    note: S,
    scheduled_for: Day.nullable().default(null),
  })
  .refine(
    (item) =>
      Number(item.ref !== undefined) + Number(item.refs !== undefined) + Number(item.provider !== undefined) === 1,
    {
      message: "Set exactly one of `ref`, `refs`, or `provider` on a pending note.",
    },
  );
export type PendingNoteConfig = z.infer<typeof PendingNoteConfigSchema>;

export const ProofScopeSchema = z.strictObject({
  groups: z.array(ProofGroupConfigSchema).min(1),
  recent_releases: RecentReleasesConfigSchema.nullable().default(null),
  postponed: z.array(PostponedNoticeSchema).default([]),
  pending_notes: z.array(PendingNoteConfigSchema).default([]),
});
export type ProofScope = z.infer<typeof ProofScopeSchema>;

/** Route labels used for display; falls back to the provider's v2 header name or provider ID. */
export const DEFAULT_ROUTE_LABELS: Readonly<Record<string, string>> = {
  anthropic: "Anthropic API",
  "claude-subscription": "Claude subscription",
  "amazon-bedrock": "Amazon Bedrock",
  "google-vertex": "Google Vertex AI",
  openai: "OpenAI API",
  "openai-codex": "OpenAI Codex login",
  "meta-subscription": "Meta subscription (Muse)",
  meta: "Meta API",
  devin: "Devin",
  google: "Gemini API",
  antigravity: "Antigravity",
  "google-ai-ultra": "Google AI Ultra plan",
};

/** Default reliability proof scope covering core labs, active Devin entries, and recent releases. */
export const DEFAULT_PROOF_SCOPE: ProofScope = ProofScopeSchema.parse({
  groups: [
    {
      id: "claude",
      title: "Claude",
      description: "Opus 5.5, Fable 5.2, Sonnet 5.5, and Haiku 5.5 across Anthropic API, Claude subscription, Amazon Bedrock, and Google Vertex AI.",
      entries: [
        // Anthropic API
        { ref: "anthropic/claude-opus-5-5", subgroup: "anthropic", subgroup_label: "Anthropic API" },
        { ref: "anthropic/claude-fable-5-2", subgroup: "anthropic", subgroup_label: "Anthropic API" },
        { ref: "anthropic/claude-sonnet-5-5", subgroup: "anthropic", subgroup_label: "Anthropic API" },
        { ref: "anthropic/claude-haiku-5-5", subgroup: "anthropic", subgroup_label: "Anthropic API" },
        // Claude subscription
        { ref: "claude-subscription/claude-opus-5-5", subgroup: "claude-subscription", subgroup_label: "Claude subscription" },
        { ref: "claude-subscription/claude-fable-5-2", subgroup: "claude-subscription", subgroup_label: "Claude subscription" },
        { ref: "claude-subscription/claude-sonnet-5-5", subgroup: "claude-subscription", subgroup_label: "Claude subscription" },
        { ref: "claude-subscription/claude-haiku-5-5", subgroup: "claude-subscription", subgroup_label: "Claude subscription" },
        // Amazon Bedrock (base regional model IDs; global/us/eu/au/ca/jp inference profiles are noted below)
        { ref: "amazon-bedrock/anthropic.claude-opus-5-5", subgroup: "amazon-bedrock", subgroup_label: "Amazon Bedrock" },
        { ref: "amazon-bedrock/anthropic.claude-fable-5-2", subgroup: "amazon-bedrock", subgroup_label: "Amazon Bedrock" },
        { ref: "amazon-bedrock/anthropic.claude-sonnet-5-5", subgroup: "amazon-bedrock", subgroup_label: "Amazon Bedrock" },
        { ref: "amazon-bedrock/anthropic.claude-haiku-5-5", subgroup: "amazon-bedrock", subgroup_label: "Amazon Bedrock" },
        // Google Vertex AI
        { ref: "google-vertex/claude-opus-5-5@default", subgroup: "google-vertex", subgroup_label: "Google Vertex AI" },
        { ref: "google-vertex/claude-fable-5-2@default", subgroup: "google-vertex", subgroup_label: "Google Vertex AI" },
        { ref: "google-vertex/claude-sonnet-5-5@default", subgroup: "google-vertex", subgroup_label: "Google Vertex AI" },
        { ref: "google-vertex/claude-haiku-5-5@default", subgroup: "google-vertex", subgroup_label: "Google Vertex AI" },
      ],
      route_notes: [
        {
          route: "amazon-bedrock",
          route_label: "Amazon Bedrock",
          status: "info",
          note: "Tracks base anthropic.claude-* IDs; cross-region inference profiles (global., us., eu., au., ca., jp.) are separate catalog entries with global pricing distinct from regional pricing.",
        },
      ],
    },
    {
      id: "openai",
      title: "OpenAI",
      description: "GPT-6.2 Sol, GPT-6.2 Astra, GPT-6.1 Terra, and GPT-6 Luna across OpenAI API and OpenAI Codex login.",
      entries: [
        // OpenAI API
        { ref: "openai/gpt-6.2-sol", subgroup: "openai", subgroup_label: "OpenAI API" },
        { ref: "openai/gpt-6.2-astra", subgroup: "openai", subgroup_label: "OpenAI API" },
        { ref: "openai/gpt-6.1-terra", subgroup: "openai", subgroup_label: "OpenAI API" },
        { ref: "openai/gpt-6-luna", subgroup: "openai", subgroup_label: "OpenAI API" },
        // OpenAI Codex login
        { ref: "openai-codex/gpt-6.2-sol", subgroup: "openai-codex", subgroup_label: "OpenAI Codex login" },
        { ref: "openai-codex/gpt-6.2-astra", subgroup: "openai-codex", subgroup_label: "OpenAI Codex login" },
        { ref: "openai-codex/gpt-6.1-terra", subgroup: "openai-codex", subgroup_label: "OpenAI Codex login" },
        { ref: "openai-codex/gpt-6-luna", subgroup: "openai-codex", subgroup_label: "OpenAI Codex login" },
      ],
    },
    {
      id: "meta",
      title: "Meta (Muse)",
      description: "Muse models on the Meta subscription login.",
      entries: [
        { ref: "meta-subscription/muse-spark-1.3" },
        { ref: "meta-subscription/muse-ember-1.0" },
        { ref: "meta-subscription/muse-wonder-1.0" },
      ],
      route_notes: [
        {
          route: "meta",
          route_label: "Meta API",
          status: "explained",
          note: "No Meta API key — direct Meta API route is not measured.",
        },
      ],
    },
    {
      id: "devin",
      title: "Devin",
      description: "Active devin/* catalog entries, grouped with SWE-2.1 and major labs first.",
      active_providers: [
        {
          provider: "devin",
          exclude_statuses: ["deprecated", "retired"],
          exclude_removed_offers: true,
          subgroup_by: "devin_family",
        },
      ],
    },
  ],
  recent_releases: {
    id: "recent",
    title: "Recent releases (since 2026-11-01)",
    since: "2026-11-01",
    providers: [
      "anthropic",
      "openai",
      "claude-subscription",
      "openai-codex",
      "meta-subscription",
      "devin",
    ],
  },
  postponed: [
    {
      id: "google",
      title: "Google",
      providers: ["google", "antigravity", "google-ai-ultra"],
      note: "Postponed by owner — Gemini API, Antigravity, and Google AI Ultra cells do not block green.",
    },
  ],
  pending_notes: [
    {
      refs: [
        "anthropic/claude-opus-5-5",
        "anthropic/claude-fable-5-2",
        "anthropic/claude-sonnet-5-5",
        "anthropic/claude-haiku-5-5",
      ],
      quantities: ["cache_short", "cache_long"],
      scheduled_for: null,
      note: "Not measured yet on a paid API key; the documented value is shown.",
    },
    {
      refs: [
        "openai/gpt-6.2-sol",
        "openai/gpt-6.2-astra",
        "openai/gpt-6.1-terra",
        "openai/gpt-6-luna",
      ],
      quantities: ["cache_short", "cache_long"],
      scheduled_for: null,
      note: "Not measured yet on a paid API key; the documented value is shown.",
    },
    {
      refs: [
        "meta-subscription/muse-spark-1.3",
        "meta-subscription/muse-ember-1.0",
        "meta-subscription/muse-wonder-1.0",
      ],
      quantities: ["cache_long"],
      scheduled_for: null,
      note: "Long-cache client measurement is pending publication.",
    },
  ],
});
