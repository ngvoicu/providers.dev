// The read-back of a staged publication: every file the build made opened again with the readers of the steps that follow
// (scripts/lib/publication.ts) and held to the others, before it replaces the last publication.
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { PUBLIC_LICENSE_FILES } from "../../../src/core/v3/routes.ts";
import { WORKDAY_FILES, type WorkdayBenchmark, type WorkdayRun, type WorkdayScenario } from "../../../src/core/workday.ts";
import { assetRoot, readBuildMeta, readCatalog, readIndex, readListings, readRequired, readV3Index, readV3Meta, readV3Openapi, readV3Planning, readV3Readings, requireSamePublication, requireSameV3Snapshot, v3Root } from "../publication.ts";
import { CACHE_REASONS_FILE } from "../proof-cache.ts";
import { REPLACED_BY_FILE, WITHHELD_FILE } from "../publish-v3.ts";

/** Fails where two lists do not name the same things, each once. */
function requireSame(what: string, [here, left]: readonly [string, readonly string[]], [there, right]: readonly [string, readonly string[]]): void {
  for (const [name, ids, other, others] of [[here, left, there, new Set(right)], [there, right, here, new Set(left)]] as const) {
    const lone = ids.find((id) => !others.has(id));
    if (lone !== undefined) throw new Error(`The ${what} ${lone} is in ${name} and not in ${other}.`);
    if (new Set(ids).size !== ids.length) throw new Error(`${name} has the same ${what} twice.`);
  }
}

/** Fails where a publication's files are not whole or do not agree. `v3` says whether it was built with the v3 files. */
export function verifyPublication(published: string, v3: boolean): void {
  const meta = readBuildMeta(published);
  const index = readIndex(published);
  requireSamePublication("the index", index, meta);
  const catalog = readCatalog(published);
  const refs = index.entries.map(({ provider, model }) => `${provider}/${model}`);
  requireSame("provider", ["the catalog", Object.keys(catalog)], ["the index", index.providers.map(({ id }) => id)]);
  requireSame("entry", ["the catalog", Object.entries(catalog).flatMap(([id, { models }]) => Object.keys(models).map((model) => `${id}/${model}`))], ["the index", refs]);

  const listings = readListings(published);
  const broken = listings.find((listing) => listing.models?.length !== listing.model_count);
  if (broken) throw new Error(`The listing of ${broken.provider} says ${broken.model_count} models and holds ${broken.models?.length ?? "none"}.`);
  if (listings.length !== meta.listings.count) throw new Error(`The build's meta counts ${meta.listings.count} listings, their file holds ${listings.length}.`);

  verifyAssets(assetRoot(published));
  if (!v3) return;

  const v3Meta = readV3Meta(published);
  requireSameV3Snapshot("the v3 meta", v3Meta, meta);
  const v3Index = readV3Index(published);
  requireSameV3Snapshot("the v3 index", v3Index.meta, meta);
  requireSame("entry", ["the v3 index", v3Index.entries.map(({ provider, model }) => `${provider}/${model}`)], ["the index", refs]);
  // The readings are of every provider with an entry or a listing.
  requireSame("provider", ["the v3 directory", v3Meta.directory.providers], ["the catalog and the listings", [...new Set([...Object.keys(catalog), ...listings.map(({ provider }) => provider)])]]);
  for (const provider of v3Meta.directory.providers) requireSameV3Snapshot(`the file of ${provider}'s v3 readings`, readV3Readings(published, provider).meta, meta);
  requireSameV3Snapshot("the v3 planning file", readV3Planning(published).meta, meta);
  // These name no publication.
  readV3Openapi(published);
  for (const file of [WITHHELD_FILE, "promotion-notes.json", CACHE_REASONS_FILE, REPLACED_BY_FILE]) readRequired(join(v3Root(published), file));
}

/** The placed files: the licences, the benchmark and each run and scenario it names, and nothing else. */
function verifyAssets(assets: string): void {
  const benchmark = readRequired<WorkdayBenchmark>(join(assets, WORKDAY_FILES.benchmark));
  const named = [
    ...benchmark.index.map(({ run }) => [WORKDAY_FILES.run(run), (file: string) => readRequired<WorkdayRun>(file).id === run] as const),
    ...benchmark.scenarios.map(({ version }) => [WORKDAY_FILES.scenario(version), (file: string) => readRequired<WorkdayScenario>(file).version === version] as const),
  ];
  const files = readdirSync(assets, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => `/${relative(assets, join(entry.parentPath, entry.name))}`);
  requireSame("file", ["assets/", files], ["the list of what the site serves", [...PUBLIC_LICENSE_FILES, WORKDAY_FILES.benchmark, ...named.map(([path]) => path)]]);
  for (const [path, isItself] of named) if (!isItself(join(assets, path))) throw new Error(`The file ${path} is of another run or scenario.`);
}
