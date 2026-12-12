import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Index } from "../../src/core/entries.ts";
import type { PromotionNote } from "../../src/core/introductory.ts";
import type { Listing } from "../../src/core/listings.ts";
import type { PiProvider } from "../../src/core/pi-providers.ts";
import { ext, type Catalog, type IntroductoryFold, type Meta, type UpstreamCatalog } from "../../src/core/schema.ts";
import { entryBuilder, evidenceOf, evaluationsOf, matchingListing, providerHeader, summarizeEntry } from "../../src/core/v2/entries.ts";
import { addPiPairs, buildReadings, groupOffers, type ModelReading, type ProviderReading } from "../../src/core/v2/readings.ts";
import { One, ProviderReadings, type EntryJSON } from "../../src/core/v2/contract.ts";
import { apiGuide } from "../../src/core/v2/api-guide.ts";
import { openapiBytes } from "./openapi-v2.ts";
import { buildMeta } from "../../src/core/v2/meta.ts";
import { CACHE_REASONS_FILE, cacheReasonsOf } from "./proof-cache.ts";

interface EntryAssets {
  entries: [string, EntryJSON][];
  evidence: [string, ReturnType<typeof evidenceOf>][];
  evaluations: [string, ReturnType<typeof evaluationsOf>][];
}

export function writeV2Snapshot(directory: string, catalog: Catalog, index: Index, meta: Meta, listings: readonly Listing[], pi: readonly PiProvider[], upstream: UpstreamCatalog, promotionNotes: readonly PromotionNote[] = [], replacedBy?: ReadonlyMap<string, string>, introductoryFolds: readonly IntroductoryFold[] = []): void {
  const snapshot = { contract_version: 2 as const, dataset_version: meta.dataset_version, generated_at: meta.generated_at };
  const publish = entryBuilder(catalog, snapshot, upstream, introductoryFolds);
  const shardsByRef = new Map(index.entries.map(({ ref, shard }) => [ref, shard]));
  const listingsByProvider = new Map(listings.map((item) => [item.provider, item]));
  const write = (places: string[], data: unknown) => writeFileSync(join(directory, ...places), JSON.stringify(data));
  for (const part of ["entries", "evidence", "evaluations", "readings"]) mkdirSync(join(directory, part), { recursive: true });
  const providers = Object.values(catalog).map(providerHeader);
  const entries = [];
  const providerIds = [...new Set([...Object.keys(catalog), ...listings.map(({ provider }) => provider)])].sort();
  const readings: ProviderReading[] = [];
  const piRefs = new Map<ModelReading, string>();
  for (const id of providerIds) {
    const provider = catalog[id];
    const listing = listingsByProvider.get(id);
    const models = Object.values(provider?.models ?? {});
    const offers = groupOffers(id, new Set(models.map(({ id }) => id)), listing);
    const built = [];
    const shards = new Map<number, EntryAssets>();
    for (const model of models) {
      const { data, raw } = publish({
        provider: id, model,
        listing: matchingListing(offers.get(model.id) ?? [], id, model.id), listedAt: listing?.listed_at ?? null,
      });
      const extension = ext(model);
      built.push([data, extension] as const);
      const ref = `${id}/${model.id}`;
      const shard = shardsByRef.get(ref);
      if (shard === undefined) throw new Error(`Missing shard for ${ref}.`);
      if (!shards.has(shard)) shards.set(shard, { entries: [], evidence: [], evaluations: [] });
      const assets = shards.get(shard)!;
      assets.entries.push([model.id, data]);
      assets.evidence.push([model.id, evidenceOf(extension, raw, snapshot.generated_at, promotionNotes)]);
      assets.evaluations.push([model.id, evaluationsOf(extension, replacedBy)]);
      entries.push(summarizeEntry(data, snapshot.generated_at));
    }
    const reading = buildReadings(id, built, listing, offers);
    for (const [position, [, extension]] of built.entries()) {
      if (extension.pi) piRefs.set(reading.readings[position]!, extension.pi.ref);
    }
    readings.push(reading);
    for (const [shard, assets] of shards) {
      for (const [part, models] of Object.entries(assets)) {
        mkdirSync(join(directory, part, id), { recursive: true });
        write([part, id, `${shard}.json`], Object.fromEntries(models));
      }
    }
  }
  write(["index.json"], { meta: snapshot, providers, entries });
  addPiPairs(readings, pi, piRefs);
  const response = One(ProviderReadings);
  for (const data of readings) write(["readings", `${data.provider}.json`], response.parse({ meta: snapshot, data }));
  const direct = buildMeta(meta, Object.keys(catalog), listings, pi, entries.filter((entry) => entry.evaluation_count > 0).length);
  write(["meta.json"], direct);
  write(["promotion-notes.json"], promotionNotes);
  write([CACHE_REASONS_FILE], cacheReasonsOf(index));
  writeFileSync(join(directory, "openapi.json"), openapiBytes());
  writeFileSync(join(directory, "docs-api.txt"), apiGuide());
}
