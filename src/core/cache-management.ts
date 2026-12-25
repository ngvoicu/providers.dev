// The `cache_management` of an entry as the website and the query language read it. What is true of an entry is worked
// out once, by the build (src/core/v3/cache-management.ts).
import type { CacheManagementJSON } from "./v3/contract.ts";

const NEITHER = { keep_warm: false, compact_before_expiry: false };
export const NO_CACHE_MANAGEMENT: CacheManagementJSON = { pi_cache_keeper: { direct: NEITHER, provimux: NEITHER } };

/** The values of the query parameter `cache_management`, with what the catalog's form calls each. */
export const CACHE_MANAGEMENT_FILTERS = {
  any: "Supported",
  keep_warm: "Keep warm",
  compact_before_expiry: "Compact before expiry",
  direct: "Direct from Pi",
  provimux: "Through Provimux",
} as const;
export type CacheManagementFilter = keyof typeof CACHE_MANAGEMENT_FILTERS;

/** Whether at least one action works: any at all, the one named, or either of them on the way named. */
export function managesCache({ pi_cache_keeper: { direct, provimux } }: CacheManagementJSON, filter: CacheManagementFilter): boolean {
  switch (filter) {
    case "any":
      return direct.keep_warm || direct.compact_before_expiry || provimux.keep_warm || provimux.compact_before_expiry;
    case "keep_warm":
    case "compact_before_expiry":
      return direct[filter] || provimux[filter];
    case "direct":
      return direct.keep_warm || direct.compact_before_expiry;
    case "provimux":
      return provimux.keep_warm || provimux.compact_before_expiry;
  }
}
