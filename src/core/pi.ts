// The shapes of the Pi block of an entry (providers_dev.pi) and its summary, kept in the published contract. Pi's model
// catalog is no longer imported: every entry and summary has `pi: null`.
import type { Json } from "./merge.ts";

/** One price tier by size of request. Null only on a tier read from the entry's own cost, where the entry states none. */
export interface PiCostTier {
  input_tokens_above: number;
  input: number | null;
  output: number | null;
  cache_read: number | null;
  cache_write: number | null;
}

/** pi's prices, in US dollars per million tokens. 0 stands for "no charge" and for "no price recorded" alike. */
export interface PiCost {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  tiers: PiCostTier[];
}

export const PI_DIFFERENCE_FIELDS = ["context_window", "max_tokens", "cost.input", "cost.output", "cost.cache_read", "cost.cache_write", "cost.tiers"] as const;
export type PiDifferenceField = (typeof PI_DIFFERENCE_FIELDS)[number];

/** One value that pi's catalog states otherwise than the entry publishes it. */
export interface PiDifference {
  field: PiDifferenceField;
  entry_field: string;
  unit: "tokens" | "usd_per_million_tokens";
  pi: number | null;
  published: number | null;
  pi_tiers: PiCostTier[] | null;
  published_tiers: PiCostTier[] | null;
}

export const PI_VALUE_FIELDS = [...PI_DIFFERENCE_FIELDS, "prompt_cache.short", "prompt_cache.long"] as const;
export type PiValueField = (typeof PI_VALUE_FIELDS)[number];

/** Where pi's catalog stands beside one value of the entry (design/pi-merged.md, section 2). */
export interface PiValue {
  field: PiValueField;
  entry_field: string;
  unit: "tokens" | "usd_per_million_tokens" | "seconds";
  standing: "agrees" | "differs" | "only" | "not_compared" | "silent";
  pi: number | null;
  pi_tiers: PiCostTier[] | null;
}

/** What pi's catalog states for an entry: `providers_dev.pi`. */
export interface PiBlock {
  ref: string;
  provider: string;
  model: string;
  match: "id" | "alias";
  name: string;
  type: string;
  api: string;
  base_url: string | null;
  reasoning: boolean;
  input: string[];
  context_window: number;
  max_tokens: number;
  cost: PiCost;
  thinking_level_map: Record<string, string | null> | null;
  compat: Record<string, Json> | null;
  prompt_cache: { short_s: number | null; long_s: number | null } | null;
  input_limits: { max_request_bytes: number | null; max_images_per_request: number | null; max_images_per_message: number | null };
  differences: PiDifference[];
  values: PiValue[];
}

/** The pi block of an entry in short: `pi` of a summary. */
export interface PiSummary {
  ref: string;
  api: string;
  match: "id" | "alias";
  difference_count: number;
}
