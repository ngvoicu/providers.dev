// The flat view of the catalog: one summary per provider-model entry.
// The website's tables, the publication's index and the Worker's all use these summaries, built once by buildIndex().
import type { Effort } from "./effort.ts";
import { NO_CACHE_MANAGEMENT } from "./cache-management.ts";
import { cacheFacts, type CacheLifetimeRecord, type CacheMode, type CacheRetention, type CacheSupport, type Support } from "./cache.ts";
import { positiveLimit, type InputWindow } from "./limits.ts";
import { isObject, type JsonObject } from "./merge.ts";
import type { PiSummary } from "./pi.ts";
import type { SafePrice, SafeValues } from "./safe.ts";
import type { Pricing, RequestControls } from "./policy-contract.ts";
import { priceAt, priceAtPublication, type PriceAtPublication } from "./price-at.ts";
import type { CacheManagementJSON } from "./v3/contract.ts";
import { NS, type Access, type ApiTwin, type ApiTwinUnknown, type Catalog, type ModelExtension, type ProviderExtension, type SourceDates } from "./schema.ts";

export { cacheFacts, durationSeconds } from "./cache.ts";
export type { CacheMode, CacheSupport } from "./cache.ts";
export type Origin = "upstream" | "modified" | "added";

/**
 * One entry in short. Every summary has every field: a value no source gives is null, never left out, so that a
 * client can read any field of any entry without checking that it is there.
 */
export interface Summary {
  /** `provider/model`. Provider ids never contain a slash, so the first slash ends the provider. */
  ref: string;
  provider: string;
  model: string;
  name: string;
  type: string | null;
  family: string | null;
  canonical_id: string | null;
  status: string | null;
  release_date: string | null;
  access: Access;
  /** upstream = as imported; modified = an upstream entry with our overrides or measurements; added = an entry models.dev does not have. */
  origin: Origin;
  /** limit.context: the context window this provider exposes for the model, in tokens. Null = unknown. */
  context: number | null;
  /** limit.input: the largest input this provider accepts, where it is lower than the context window. Null = not stated. */
  input: number | null;
  /** The safe maximum output, `safe.max_output.value`: the most tokens one response can hold. A maximum, not a default. Null = unknown. */
  max_output: number | null;
  /** How much input a request can carry on this entry: the same object as `providers_dev.limits.input_window` of the full entry. */
  input_window: InputWindow;
  /** The safe values of the entry: the same object as `providers_dev.safe` of the full entry. */
  safe: SafeValues;
  cache: CacheSupport;
  cache_modes: CacheMode[];
  cache_mode_support: Record<CacheMode, Support>;
  /** Whether a request can ask for a cache lifetime on this entry: `providers_dev.cache.retention.support` of the full entry. */
  cache_retention: CacheRetention["support"];
  /** Every cache lifetime of this entry and the safe value of each profile: the same object as `providers_dev.cache.lifetime` of the full entry. */
  cache_lifetime: CacheLifetimeRecord;
  /** How many cache evaluations this entry has. */
  evaluation_count: number;
  /** The base price of text input, in US dollars per million tokens, before any conditional rate. Null = unknown, or priced in another unit. */
  price_in: number | null;
  /** The same for output. */
  price_out: number | null;
  /** The ref of the API entry whose list price this is, on a subscription entry. Null = the price is the entry's own. */
  price_from: string | null;
  /**
   * The price at the publication time, of every charge: the rates in effect then, whether each rule on the date alone
   * holds then, and the next dated change. Worked out with price_in and price_out (src/core/price-at.ts). Since 1.12.0.
   */
  price_at_publication: PriceAtPublication;
  /** Deprecated: pricing.reference_ref where billing is reference (src/core/reference.ts). Since 1.18.0. */
  api_twin: ApiTwin | null;
  /** Why a subscription entry has no price (billing not_applicable). Null on every other entry. Deprecated. Since 1.18.0. */
  api_twin_unknown_reason: ApiTwinUnknown | null;
  /** Deprecated: safe.price of the entry pricing.reference_ref names, copied. Since 1.18.0. */
  counted_price: SafePrice | null;
  pricing: Pricing;
  request_controls: RequestControls;
  /** Whether the effort may change mid-conversation, and the effort of a request that names none: the same object as `providers_dev.effort` of the full entry. Since 1.28.0. */
  effort: Effort;
  /** The largest input an evaluation saw accepted on this entry, in tokens. The real limit is at least this. Null = not measured. */
  measured_input_accepted: number | null;
  /** The smallest input an evaluation saw refused. The real limit is below this. Null = not measured. */
  measured_input_refused: number | null;
  /** How many limit evaluations this entry has. */
  measured_limit_count: number;
  overridden_fields: string[];
  /** Newest date of our own evidence for this entry. Null = it has none. */
  verified: string | null;
  /** Last-changed day of the data each source contributes to this entry. */
  changed: SourceDates;
  /** Its shard among the provider's entries (shardsOf): no file's any more, but part of what `dataset_version` hashes. */
  shard: number;
  /** The pi block of the entry in short. Null = pi's catalog does not list the entry. */
  pi: PiSummary | null;
  /** Whether pi-cache-keeper keeps the entry's cache warm or compacts before it expires: the same as in /api/v3/entries. */
  cache_management: CacheManagementJSON;
}

export interface ProviderSummary {
  id: string;
  name: string;
  /** The provider's documentation. Null = models.dev records none. */
  doc: string | null;
  /** The environment variables a client reads the key from, as models.dev records them. */
  env: string[];
  access: Access;
  access_reviewed: boolean;
  origin: "upstream" | "added";
  /** How many entries the provider has. */
  entry_count: number;
  /** How many of them have providers.dev corrections or evaluations. */
  evidence_entry_count: number;
  /** How the provider is reached and why it is classified so, with evidence where providers.dev added it. */
  providers_dev: ProviderExtension;
}

export interface Index {
  dataset_version: string;
  generated_at: string;
  /** When the models.dev part of this dataset was imported. */
  upstream_fetched_at: string;
  providers: ProviderSummary[];
  entries: Summary[];
}

/**
 * The most entries and the most bytes of one shard. No file is cut by them any more, but every summary's `shard` is
 * hashed into `dataset_version`, which names the publication in each address and ETag: another limit, another way to
 * count the bytes or another place of the key among the summary's would rename every publication whose data did not change.
 */
export const SHARD_SIZE = 40;
export const SHARD_BYTES = 256 * 1024;

const utf8 = new TextEncoder();

/**
 * The shard of each of a provider's models, in their order, by their size as members of `{"id":model,…}`. A shard closes
 * at SHARD_SIZE entries or SHARD_BYTES, whichever comes first; an entry larger than that alone is a shard of its own.
 */
export function shardsOf(models: readonly (readonly [string, unknown])[]): number[] {
  const shards: number[] = [];
  let shard = 0;
  let count = 0;
  // The bytes of the file so far: the braces, the members and the commas between them.
  let bytes = 2;
  for (const [id, model] of models) {
    const size = utf8.encode(`${JSON.stringify(id)}:${JSON.stringify(model)}`).length;
    if (count > 0 && (count === SHARD_SIZE || bytes + 1 + size > SHARD_BYTES)) {
      shard += 1;
      count = 0;
      bytes = 2;
    }
    bytes += (count > 0 ? 1 : 0) + size;
    count += 1;
    shards.push(shard);
  }
  return shards;
}

const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

/** The base price of one side of `cost.text`. A price in another unit (per character) is not a price per token. */
export function basePrice(pricing: Pricing, side: "input" | "output"): number | null {
  return priceAt(pricing, side, null);
}

/**
 * The instant a summary's price is read at: the publication time (`generated_at` of the index and of the build's meta).
 * Null where it is not a time, and then the base rates.
 */
export function publicationInstant(generatedAt: string): number | null {
  const at = Date.parse(generatedAt);
  return Number.isNaN(at) ? null : at;
}

/**
 * The summary of an entry, as published at `generatedAt`, the publication time: price_in and price_out are the text
 * prices in effect then, the base rates with the rules on the date of the request that hold at it applied
 * (src/core/price-at.ts). The time is required, so that a summary made again from a published entry, by a test or a
 * script, is the summary the index holds: one function, one instant.
 */
export function summarize(providerId: string, model: JsonObject, shard: number, generatedAt: string): Summary {
  const at = publicationInstant(generatedAt);
  const extension = model[NS] as unknown as ModelExtension;
  const limit = isObject(model.limit) ? model.limit : {};
  const runs = extension.cache.evaluations;
  const overridden = extension.provenance.map((change) => change.path);
  const measuredLimits = extension.limits.measured;
  const accepted = measuredLimits.map((item) => item.input_accepted).filter((value): value is number => typeof value === "number");
  const refused = measuredLimits.map((item) => item.input_refused).filter((value): value is number => typeof value === "number");
  const touched = overridden.length > 0 || runs.length > 0 || extension.evidence.length > 0 || measuredLimits.length > 0;
  // One fixed order of keys, the same on every entry.
  return {
    ref: `${providerId}/${String(model.id)}`,
    provider: providerId,
    model: String(model.id),
    name: String(model.name),
    type: text(model.type),
    family: text(model.family),
    canonical_id: text(model.canonical_id),
    status: text(model.status),
    release_date: text(model.release_date),
    access: extension.access,
    origin: extension.origin === "added" ? "added" : touched ? "modified" : "upstream",
    context: positiveLimit(limit.context),
    input: positiveLimit(limit.input),
    max_output: extension.safe.max_output.value,
    input_window: extension.limits.input_window,
    safe: extension.safe,
    ...cacheFacts(extension.cache.documented),
    cache_retention: extension.cache.retention.support,
    cache_lifetime: extension.cache.lifetime,
    evaluation_count: runs.length,
    price_in: priceAt(extension.pricing, "input", at),
    price_out: priceAt(extension.pricing, "output", at),
    price_from: extension.pricing.billing === "reference" ? extension.pricing.reference_ref : null,
    price_at_publication: priceAtPublication(extension.pricing, at),
    api_twin: extension.api_twin,
    api_twin_unknown_reason: extension.api_twin_unknown_reason,
    counted_price: extension.counted_price,
    pricing: extension.pricing,
    request_controls: extension.request_controls,
    effort: extension.effort,
    measured_input_accepted: accepted.length > 0 ? Math.max(...accepted) : null,
    measured_input_refused: refused.length > 0 ? Math.min(...refused) : null,
    measured_limit_count: measuredLimits.length,
    overridden_fields: overridden,
    verified: extension.verified,
    changed: extension.changed,
    shard,
    // The pi block in short: null here, always. The build writes it from the checked block (scripts/lib/pi-fence.ts).
    pi: null,
    // Worked out with the v3 readings (src/core/v3/cache-management.ts); the build writes it (scripts/lib/publish/stage.ts).
    cache_management: NO_CACHE_MANAGEMENT,
  };
}

export function buildIndex(catalog: Catalog, datasetVersion: string, generatedAt: string, upstreamFetchedAt: string): Index {
  const providers: ProviderSummary[] = [];
  const entries: Summary[] = [];
  for (const [id, provider] of Object.entries(catalog)) {
    const extension = provider[NS] as unknown as ProviderExtension;
    const models = Object.values(provider.models);
    const shards = shardsOf(Object.entries(provider.models));
    let with_evidence = 0;
    models.forEach((model, position) => {
      const summary = summarize(id, model, shards[position]!, generatedAt);
      if (summary.origin !== "upstream") with_evidence += 1;
      entries.push(summary);
    });
    providers.push({
      id,
      name: provider.name,
      doc: typeof provider.doc === "string" ? provider.doc : null,
      env: Array.isArray(provider.env) ? provider.env.filter((name): name is string => typeof name === "string") : [],
      access: extension.access,
      access_reviewed: extension.access_reviewed,
      origin: extension.origin,
      entry_count: models.length,
      evidence_entry_count: with_evidence,
      providers_dev: extension,
    });
  }
  return { dataset_version: datasetVersion, generated_at: generatedAt, upstream_fetched_at: upstreamFetchedAt, providers, entries };
}
