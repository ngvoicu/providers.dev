import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Listing } from "../../src/core/listings.ts";
import type { PiProvider } from "../../src/core/pi-providers.ts";
import { ext, type Catalog, type Meta, type UpstreamCatalog } from "../../src/core/schema.ts";
import { entryBuilder, evidenceOf, evaluationsOf, matchingListing, providerHeader, summarizeEntry } from "../../src/core/v2/entries.ts";
import { buildMeta } from "../../src/core/v2/meta.ts";

export function writeV2Snapshot(directory: string, catalog: Catalog, meta: Meta, listings: readonly Listing[], pi: readonly PiProvider[], upstream: UpstreamCatalog): void {
  const snapshot = { contract_version: 2 as const, dataset_version: meta.dataset_version, generated_at: meta.generated_at };
  const publish = entryBuilder(catalog, snapshot, upstream);
  const listingsByProvider = new Map(listings.map((item) => [item.provider, item]));
  const write = (places: string[], data: unknown) => writeFileSync(join(directory, ...places), JSON.stringify(data));
  for (const part of ["entries", "evidence", "evaluations"]) mkdirSync(join(directory, part), { recursive: true });
  const providers = Object.values(catalog).map(providerHeader);
  const entries = [];
  for (const provider of Object.values(catalog)) {
    const listing = listingsByProvider.get(provider.id);
    const rows = listing?.models ?? [];
    const detail = [];
    const evidence = [];
    const evaluations = [];
    for (const model of Object.values(provider.models)) {
      const { data, raw } = publish({
        provider: provider.id, model,
        listing: matchingListing(rows, provider.id, model.id), listedAt: listing?.listed_at ?? null,
      });
      const extension = ext(model);
      detail.push([model.id, data]);
      evidence.push([model.id, evidenceOf(extension, raw, snapshot.generated_at)]);
      evaluations.push([model.id, evaluationsOf(extension)]);
      entries.push(summarizeEntry(data, snapshot.generated_at));
    }
    const filename = `${provider.id}.json`;
    write(["entries", filename], Object.fromEntries(detail));
    write(["evidence", filename], Object.fromEntries(evidence));
    write(["evaluations", filename], Object.fromEntries(evaluations));
  }
  write(["index.json"], { meta: snapshot, providers, entries });
  write(["meta.json"], buildMeta(meta, Object.keys(catalog), listings, pi));
}
