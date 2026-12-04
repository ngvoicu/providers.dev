import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Listing } from "../../src/core/listings.ts";
import type { PiProvider } from "../../src/core/pi-providers.ts";
import { ext, type Catalog, type Meta, type UpstreamCatalog } from "../../src/core/schema.ts";
import { entryBuilder, evidenceOf, evaluationsOf, matchingListing, providerHeader, summarizeEntry } from "../../src/core/v2/entries.ts";
import { addPiPairs, buildReadings, groupOffers, type ModelReading, type ProviderReading } from "../../src/core/v2/readings.ts";
import { One, ProviderReadings } from "../../src/core/v2/contract.ts";
import { buildMeta } from "../../src/core/v2/meta.ts";

export function writeV2Snapshot(directory: string, catalog: Catalog, meta: Meta, listings: readonly Listing[], pi: readonly PiProvider[], upstream: UpstreamCatalog): void {
  const snapshot = { contract_version: 2 as const, dataset_version: meta.dataset_version, generated_at: meta.generated_at };
  const publish = entryBuilder(catalog, snapshot, upstream);
  const listingsByProvider = new Map(listings.map((item) => [item.provider, item]));
  const write = (places: string[], data: unknown) => writeFileSync(join(directory, ...places), JSON.stringify(data));
  for (const part of ["entries", "evidence", "evaluations", "readings"]) mkdirSync(join(directory, part), { recursive: true });
  const providers = Object.values(catalog).map(providerHeader);
  const entries = [];
  const direct = buildMeta(meta, Object.keys(catalog), listings, pi);
  const readings: ProviderReading[] = [];
  const piRefs = new Map<ModelReading, string>();
  for (const id of direct.directory.providers) {
    const provider = catalog[id];
    const listing = listingsByProvider.get(id);
    const models = Object.values(provider?.models ?? {});
    const offers = groupOffers(id, new Set(models.map(({ id }) => id)), listing);
    const built = [];
    const detail = [];
    const evidence = [];
    const evaluations = [];
    for (const model of models) {
      const { data, raw } = publish({
        provider: id, model,
        listing: matchingListing(offers.get(model.id) ?? [], id, model.id), listedAt: listing?.listed_at ?? null,
      });
      const extension = ext(model);
      built.push([data, extension] as const);
      detail.push([model.id, data]);
      evidence.push([model.id, evidenceOf(extension, raw, snapshot.generated_at)]);
      evaluations.push([model.id, evaluationsOf(extension)]);
      entries.push(summarizeEntry(data, snapshot.generated_at));
    }
    const reading = buildReadings(id, built, listing, offers);
    for (const [index, [, extension]] of built.entries()) {
      if (extension.pi) piRefs.set(reading.readings[index]!, extension.pi.ref);
    }
    readings.push(reading);
    if (!provider) continue;
    const filename = `${id}.json`;
    write(["entries", filename], Object.fromEntries(detail));
    write(["evidence", filename], Object.fromEntries(evidence));
    write(["evaluations", filename], Object.fromEntries(evaluations));
  }
  write(["index.json"], { meta: snapshot, providers, entries });
  addPiPairs(readings, pi, piRefs);
  const response = One(ProviderReadings);
  for (const data of readings) write(["readings", `${data.provider}.json`], response.parse({ meta: snapshot, data }));
  write(["meta.json"], direct);
}
