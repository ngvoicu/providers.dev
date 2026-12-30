// The files of a publication (data/published/, written by scripts/lib/publish/stage.ts) by what they hold: where each
// is, and its type. A reader takes a whole file, and fails where the file is missing or is no JSON, so that a build
// never takes a broken publication for one that has less in it. What is read together is scripts/lib/page-data.ts's.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import type { OpenApiDocument } from "../../src/core/docs-view.ts";
import type { Index } from "../../src/core/entries.ts";
import type { Listing } from "../../src/core/listings.ts";
import type { Catalog, Meta } from "../../src/core/schema.ts";
import type { Meta as V3Meta, PlanningResponseJSON, ProviderReadingResponseJSON } from "../../src/core/v3/contract.ts";
import { CONTRACT_VERSION } from "../../src/core/v3/routes.ts";
import type { PublishedSnapshot, V3Index } from "../../src/core/v3/worker-index.ts";
import { readJson } from "./files.ts";

type V3MetaJSON = z.infer<typeof V3Meta>;

/** The build's own files, each in one piece: read by the steps after `npm run data` and by the checks, never served. */
export const BUILD_FILES = { catalog: "build/catalog.json", index: "build/index.json", meta: "build/meta.json", listings: "build/listings.json" } as const;

/** The folder of BUILD_FILES. */
export const buildRoot = (published: string): string => join(published, "build");

/** The folder of the files the site serves as they are, each at its own address (`/data/…`). */
export const assetRoot = (published: string): string => join(published, "assets");

/** The folder of the v3 API's files. */
export const v3Root = (published: string): string => join(published, "v3");

/** The publication of a folder: a checkout's data/published/, or the folder itself. Null where neither holds one. */
export function publicationRoot(dir: string): string | null {
  const holdsOne = (candidate: string): boolean => existsSync(join(candidate, BUILD_FILES.index)) && existsSync(join(v3Root(candidate), "meta.json"));
  return [join(dir, "data/published"), dir].find(holdsOne) ?? null;
}

/** A file that must be there, parsed. */
export function readRequired<T>(file: string): T {
  if (!existsSync(file)) throw new Error(`The build needs ${file}, which is not there. Run \`npm run data\`.`);
  try {
    return readJson<T>(file);
  } catch (error) {
    throw new Error(`The build needs ${file}, which is not valid JSON.`, { cause: error });
  }
}

type Stamp = Pick<PublishedSnapshot, "dataset_version" | "generated_at">;

/** Files of two publications beside each other contradict each other: nothing is made of them. */
export function requireSamePublication(what: string, stamp: Stamp, meta: Stamp): void {
  if (stamp.dataset_version !== meta.dataset_version || stamp.generated_at !== meta.generated_at) {
    throw new Error(`The publication is mixed: ${what} is of ${stamp.dataset_version} at ${stamp.generated_at}, the build's meta of ${meta.dataset_version} at ${meta.generated_at}. Run \`npm run data\` again.`);
  }
}

/** The same for a v3 file, which also says the contract it is written to. */
export function requireSameV3Snapshot(what: string, snapshot: PublishedSnapshot, meta: Stamp): void {
  requireSamePublication(what, snapshot, meta);
  if (snapshot.contract_version !== CONTRACT_VERSION) throw new Error(`The publication is mixed: ${what} is of contract ${String(snapshot.contract_version)}, not ${CONTRACT_VERSION}.`);
}

/** The build's own facts: counts, issues, sources, Pi's import. The public ones are in readV3Meta. */
export const readBuildMeta = (published: string): Meta => readRequired(join(published, BUILD_FILES.meta));

/** The index in full: every provider and every entry's full summary. */
export const readIndex = (published: string): Index => readRequired(join(published, BUILD_FILES.index));

/** The resolved catalog: every entry in full, by provider and model id. The largest file of the publication. */
export const readCatalog = (published: string): Catalog => readRequired(join(published, BUILD_FILES.catalog));

/** Every listing with its models, in the publication's order: also of a provider that has no entry. */
export const readListings = (published: string): Listing[] => readRequired(join(published, BUILD_FILES.listings));
export const listingsByProvider = (published: string): Map<string, Listing> => new Map(readListings(published).map((listing) => [listing.provider, listing]));

export const readV3Meta = (published: string): V3MetaJSON => readRequired(join(v3Root(published), "meta.json"));
export const readV3Index = (published: string): V3Index => readRequired(join(v3Root(published), "index.json"));
export const readV3Planning = (published: string): PlanningResponseJSON => readRequired(join(v3Root(published), "planning.json"));
export const readV3Openapi = (published: string): OpenApiDocument => readRequired(join(v3Root(published), "openapi.json"));
export const readV3Readings = (published: string, provider: string): ProviderReadingResponseJSON => readRequired(join(v3Root(published), "readings", `${provider}.json`));
