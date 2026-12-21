import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Index } from "../../src/core/entries.ts";
import type { PromotionNote } from "../../src/core/introductory.ts";
import type { Listing } from "../../src/core/listings.ts";
import type { PiProvider } from "../../src/core/pi-providers.ts";
import { ext, type Catalog, type IntroductoryFold, type Meta, type UpstreamCatalog } from "../../src/core/schema.ts";
import { One, ProviderReadings, type ProviderReadingsJSON, type RequestFactsJSON } from "../../src/core/v3/contract.ts";
import type { WithheldJSON } from "../../src/core/v3/internal-contract.ts";
import { FIRST_PARTY_APIS } from "../../src/core/effort.ts";
import { findUnapprovedLitellmSources, type LitellmApprovedSource } from "../../src/core/litellm.ts";
import { entryBuilder, matchingListing, providerHeader, summarizeEntry } from "../../src/core/v3/entries.ts";
import { buildMeta, type LitellmSourceHealth } from "../../src/core/v3/meta.ts";
import { buildPlanning } from "../../src/core/v3/planning.ts";
import { assertPiParity, projectProviderReadings } from "../../src/core/v3/projection.ts";
import { addPiPairs, buildReadings, groupOffers, type InternalProviderReading } from "../../src/core/v3/readings.ts";
import { openapiBytes } from "./openapi-v3.ts";
import { CACHE_REASONS_FILE, cacheReasonsOf } from "./proof-cache.ts";

/** Build-only file storing withheld pricing conditions per entry for static entry page rendering (`used-by.ts`). */
export const WITHHELD_FILE = "withheld.json";
/** Build-only file mapping superseded cache evaluation run ids to their replacements for `/docs/proof/`. */
export const REPLACED_BY_FILE = "replaced-by.json";

export function writeV3Snapshot(
  directory: string,
  catalog: Catalog,
  index: Index,
  meta: Meta,
  listings: readonly Listing[],
  pi: readonly PiProvider[],
  upstream: UpstreamCatalog,
  request: ReadonlyMap<string, Record<string, RequestFactsJSON>>,
  promotionNotes: readonly PromotionNote[] = [],
  replacedBy?: ReadonlyMap<string, string>,
  introductoryFolds: readonly IntroductoryFold[] = [],
  promotionalRefs?: ReadonlySet<string>,
  litellmEffort?: ReadonlyMap<string, string>,
  litellmHealth?: LitellmSourceHealth,
  approvedLitellmSources: ReadonlyMap<string, LitellmApprovedSource> = new Map(),
  apiKeyHosts?: ReadonlyMap<string, readonly string[]>,
): void {
  const snapshot = { contract_version: 3 as const, dataset_version: meta.dataset_version, generated_at: meta.generated_at };
  const publish = entryBuilder(catalog, snapshot, upstream, introductoryFolds, promotionalRefs);
  const listingsByProvider = new Map(listings.map((item) => [item.provider, item]));
  const write = (places: string[], data: unknown) => writeFileSync(join(directory, ...places), JSON.stringify(data));
  mkdirSync(join(directory, "readings"), { recursive: true });

  const providers = Object.values(catalog).map((provider) => providerHeader(provider, apiKeyHosts?.get(provider.id)));
  const entries = [];
  const withheld: Record<string, WithheldJSON[]> = {};
  const providerIds = [...new Set([...Object.keys(catalog), ...listings.map(({ provider }) => provider)])].sort();
  const internalReadings: InternalProviderReading[] = [];

  for (const id of providerIds) {
    const provider = catalog[id];
    const listing = listingsByProvider.get(id);
    const models = Object.values(provider?.models ?? {});
    const offers = groupOffers(id, new Set(models.map(({ id: modelId }) => modelId)), listing);
    const built = [];
    for (const model of models) {
      const { data } = publish({
        provider: id,
        model,
        listing: matchingListing(offers.get(model.id) ?? [], id, model.id),
      });
      const extension = ext(model);
      built.push([data, extension] as const);
      if (data.pricing.rates.withheld.length > 0) {
        withheld[`${id}/${model.id}`] = data.pricing.rates.withheld;
      }
      entries.push(summarizeEntry(data, snapshot.generated_at));
    }
    internalReadings.push(buildReadings(id, built, listing, offers));
  }
  // Each reading's request blocks (src/core/v3/request.ts), made from the same readings: every block finds its reading.
  let placed = 0;
  for (const { provider, readings } of internalReadings) {
    for (const reading of readings) {
      const blocks = request.get(`${provider}/${reading.model}`);
      if (blocks === undefined) continue;
      reading.request = blocks;
      placed += 1;
    }
  }
  if (placed !== request.size) throw new Error(`v3 request blocks: ${request.size - placed} without a reading`);

  // Phase 0 sourceless LiteLLM `effort_default` fills: strictly gated to FIRST_PARTY_APIS + api access
  // (matching `src/core/effort.ts`), only when the reading has APIs and no existing default.
  if (litellmEffort && litellmEffort.size > 0) {
    for (const { provider, readings } of internalReadings) {
      if (!FIRST_PARTY_APIS.has(provider)) continue;
      for (const reading of readings) {
        if (!reading.entry || reading.access !== "api") continue;
        const fill = litellmEffort.get(`${provider}/${reading.model}`);
        if (fill === undefined) continue;
        const specs = Object.values(reading.apis);
        if (specs.length === 0 || specs.some((spec) => spec.effort_default !== null)) continue;
        for (const spec of specs) spec.effort_default = fill;
      }
    }
  }

  addPiPairs(internalReadings, pi);
  const direct = buildMeta(
    meta,
    Object.keys(catalog),
    listings,
    pi,
    providers,
    entries.filter((entry) => entry.evaluation_count > 0).length,
    litellmHealth,
  );

  const projected: ProviderReadingsJSON[] = internalReadings.map(projectProviderReadings);
  // Halt loudly if v3 derived Pi pairs ever diverge from build-time addPiPairs.
  assertPiParity(internalReadings, projected, direct.directory.pi_routes);

  const response = One(ProviderReadings);
  for (const data of projected) {
    const violations = findUnapprovedLitellmSources(data.provider, data.readings, approvedLitellmSources);
    if (violations.length > 0) {
      throw new Error(`v3 LiteLLM manifest violation: unapproved source "litellm" emitted on ${violations.join(", ")}`);
    }
    write(["readings", `${data.provider}.json`], response.parse({ meta: snapshot, data }));
  }

  // Single atomic planning payload for groundtruth/harness/plan.py & weekly.py.
  write(["planning.json"], buildPlanning(snapshot, internalReadings));
  writeFileSync(join(directory, "openapi.json"), openapiBytes());

  // Build-only artifacts (never copied to dist/data/v3/**):
  write(["meta.json"], direct);
  write(["index.json"], { meta: snapshot, entries });
  write([WITHHELD_FILE], withheld);
  write(["promotion-notes.json"], promotionNotes);
  write([CACHE_REASONS_FILE], cacheReasonsOf(index));
  write([REPLACED_BY_FILE], Object.fromEntries(replacedBy ?? []));
}
