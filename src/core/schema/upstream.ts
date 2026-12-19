import { z } from "zod";
import { LimitSchema, ModelMetadataShape } from "../metadata-contract.ts";

export const UPSTREAM_SCHEMA = "models.dev v2 (experimental)";

/** Everything we add to a provider or model lives under this one key. */
export const NS = "providers_dev";

export const PROVIDER_ID = /^[a-z0-9][a-z0-9._-]*$/;

export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-11-13");

// ---- upstream (models.dev v2). Lenient on purpose: we check identity and the fields we read, and keep the rest.
// The import can use non-positive numbers or null for unknown limits. The published v1 keys remain optional numbers.
const upstreamTokenLimit = z.number().nullish();

export const UpstreamModel = z.looseObject({
  ...ModelMetadataShape,
  limit: LimitSchema.extend({ context: upstreamTokenLimit, input: upstreamTokenLimit, output: upstreamTokenLimit }).optional(),
});

export const UpstreamProvider = z.looseObject({
  id: z.string().regex(PROVIDER_ID),
  name: z.string().min(1),
  doc: z.string().optional(),
  env: z.array(z.string()).optional(),
  models: z.record(z.string(), UpstreamModel),
});

export const UpstreamCatalog = z.record(z.string(), UpstreamProvider);

export type UpstreamCatalog = z.infer<typeof UpstreamCatalog>;

export interface UpstreamMeta {
  source: string;
  schema: string;
  fetched_at: string;
  checked_at: string;
  etag?: string;
  commit?: string;
  commit_date?: string;
  sha256: string;
  providers: number;
  models: number;
}

/** pi's model catalog, the second imported source (design/pi-source.md). */
export const PI_URL = "https://pi.dev/api/models";

/**
 * data/pi/meta.json: where the pi snapshot came from and when (design/pi-source.md, section a). One definition, checked
 * on what the sync writes and on what it and the build read back: a stored meta that does not fit it is not usable.
 */
export const PiMeta = z.strictObject({
  source: z.string(), // PI_URL, the address the snapshot was read from
  fetched_at: z.string(), // ISO time of the import that wrote the snapshot
  checked_at: z.string(), // ISO time of the last request that confirmed it (a 304 or an equal digest)
  etag: z.string().optional(), // the response's ETag
  last_modified: z.string().optional(), // the response's Last-Modified, as sent
  revision: z.string().optional(), // the response's x-pi-model-catalog-revision, as sent
  sha256: z.string(), // of the response body
  providers: z.int().min(0), // provider keys in the feed
  models: z.int().min(0), // models in the feed
});

export type PiMeta = z.infer<typeof PiMeta>;

/**
 * The `pi` key of data/sync-status.json: the last attempt to import pi's catalog. One definition, checked on what the
 * sync writes and on what the build reads: a record that does not fit counts as no attempt recorded.
 */
export const PiSyncRecord = z.strictObject({
  last_attempt_at: z.string(),
  status: z.enum(["updated", "unchanged", "failed"]),
  error: z.string().optional(),
});

export type PiSyncRecord = z.infer<typeof PiSyncRecord>;

/** LiteLLM's model catalog (`model_prices_and_context_window.json`), optional supplementary source (Phase 0). */
export const LITELLM_URL = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";

/** data/sources/litellm.meta.json: provenance, digest, and counts of the stored LiteLLM snapshot. */
export const LitellmMeta = z.strictObject({
  source: z.string(),
  fetched_at: z.string(),
  checked_at: z.string(),
  etag: z.string().optional(),
  commit: z.string().optional(),
  commit_date: z.string().optional(),
  sha256: z.string(),
  providers: z.int().min(0),
  models: z.int().min(0),
});

export type LitellmMeta = z.infer<typeof LitellmMeta>;
