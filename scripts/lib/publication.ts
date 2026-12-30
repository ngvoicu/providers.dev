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
import type { Meta as V3Meta, ProviderReadingResponseJSON } from "../../src/core/v3/contract.ts";
import type { V3Index } from "../../src/core/v3/worker-index.ts";
import { readJson } from "./files.ts";

type V3MetaJSON = z.infer<typeof V3Meta>;

/** The folder of the files the site serves as they are, each at its own address (`/data/…`). */
export const assetRoot = (published: string): string => join(published, "site");

/** The folder of the v3 API's files. */
export const v3Root = (published: string): string => join(published, "v3");

/** A file that must be there, parsed. */
export function readRequired<T>(file: string): T {
  if (!existsSync(file)) throw new Error(`The build needs ${file}, which is not there.`);
  try {
    return readJson<T>(file);
  } catch (error) {
    throw new Error(`The build needs ${file}, which is not valid JSON.`, { cause: error });
  }
}

/** The build's own facts: counts, issues, sources, Pi's import. The public ones are in readV3Meta. */
export const readBuildMeta = (published: string): Meta => readRequired(join(published, "site/data/meta.json"));

/** The index in full: every provider and every entry's full summary. */
export const readIndex = (published: string): Index => readRequired(join(published, "site/data/index.json"));

/** The resolved catalog: every entry in full, by provider and model id. The largest file of the publication. */
export const readCatalog = (published: string): Catalog => readRequired(join(published, "site/api.json"));

/** Every listing with its models, in the publication's order. */
export function readListings(published: string): Listing[] {
  const data = join(published, "site/data");
  return readRequired<Pick<Listing, "provider">[]>(join(data, "listings.json")).map(({ provider }) => readRequired<Listing>(join(data, "listings", `${provider}.json`)));
}

export const readV3Meta = (published: string): V3MetaJSON => readRequired(join(v3Root(published), "meta.json"));
export const readV3Index = (published: string): V3Index => readRequired(join(v3Root(published), "index.json"));
export const readV3Openapi = (published: string): OpenApiDocument => readRequired(join(v3Root(published), "openapi.json"));
export const readV3Readings = (published: string, provider: string): ProviderReadingResponseJSON => readRequired(join(v3Root(published), "readings", `${provider}.json`));
