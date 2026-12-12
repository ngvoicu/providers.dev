import { join } from "node:path";
import { z } from "zod";
import { UnknownReasonSchema } from "../../src/core/contract/values.ts";
import type { Index } from "../../src/core/entries.ts";
import type { CacheReasons } from "../../src/core/v2/proof-report/types.ts";
import { readJsonIfExists } from "./files.ts";

// Build input only, like promotion-notes.json. Neither entries nor readings in v2 carry these reasons.
export const CACHE_REASONS_FILE = "cache-reasons.json";

export function cacheReasonsOf(index: Index): Record<string, CacheReasons> {
  const reasons: Record<string, CacheReasons> = {};
  for (const { ref, safe } of index.entries) {
    const cache_short = safe.cache_short.value === null ? safe.cache_short.unknown_reason : null;
    const cache_long = safe.cache_long.value === null ? safe.cache_long.unknown_reason : null;
    if (cache_short || cache_long) reasons[ref] = { cache_short, cache_long };
  }
  return reasons;
}

const reasons = z.record(z.string(), z.strictObject({
  cache_short: UnknownReasonSchema.nullable(),
  cache_long: UnknownReasonSchema.nullable(),
}));

/** Older snapshots have no file and supply no explanations. */
export function loadCacheReasons(v2Dir: string): Record<string, CacheReasons> {
  const file = readJsonIfExists(join(v2Dir, CACHE_REASONS_FILE));
  return file === undefined ? {} : reasons.parse(file);
}
