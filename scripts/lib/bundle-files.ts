// The Worker's own modules: packed from the files of a publication, placed in worker/generated/, from where Wrangler
// takes them (worker/bundle.ts, worker/index.ts), and opened with the Worker's own readers, by the local server and the
// tests too. Below them is the older bundle of data/published/bundle/ (src/core/bundle.ts), which no Worker reads.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BUNDLE_FILES, fromBundle, type BundleData, type BundleParts } from "../../src/core/bundle.ts";
import { catalogRow } from "../../src/core/catalog-row.ts";
import { noticeText } from "../../src/core/notice.ts";
import { byProviderAndModel, queryRow } from "../../src/core/query.ts";
import type { Meta } from "../../src/core/schema.ts";
import { readingDirectory, type ReadingDirectory } from "../../src/core/v3/api.ts";
import { workerData, type Publication, type WorkerData } from "../../src/core/v3/worker-data.ts";
import { writeWorkerIndex } from "../../src/core/v3/worker-index.ts";
import { swapDir } from "./files.ts";
import { readBuildMeta, readIndex, readV3Index, readV3Meta, requireSamePublication, requireSameV3Snapshot, v3Root } from "./publication.ts";

/** The files of worker/generated/. */
export const WORKER_FILES = { publication: "publication.txt", catalog: "catalog.bin", index: "index.txt", v3Meta: "v3-meta.txt" } as const;

/** The same as Wrangler gives them to the Worker. */
export interface WorkerModules {
  publication: string;
  catalog: Uint8Array;
  index: string;
  /** The answer to /api/v3/meta, as the publication holds it. */
  v3Meta: string;
}

/** What the Worker answers from, as `siteWorker` (worker/app.ts) takes it. */
export interface WorkerBundle {
  data: WorkerData;
  directory: ReadingDirectory;
}

const readV3MetaText = (published: string): string => readFileSync(join(v3Root(published), "meta.json"), "utf8");

function publicationText(meta: Meta): string {
  const { dataset_version, generated_at, upstream: { fetched_at } } = meta;
  return JSON.stringify({ meta: { dataset_version, generated_at, upstream: { fetched_at } }, notice: noticeText(meta) } satisfies Publication);
}

/** The modules of a publication: of its index in full, its build meta and its v3 meta and index, all of one build. */
export function packBundle(published: string): WorkerModules {
  const meta = readBuildMeta(published);
  const index = readIndex(published);
  requireSamePublication("the index", index, meta);
  const v3Meta = readV3Meta(published);
  requireSameV3Snapshot("the v3 meta", v3Meta, meta);
  const v3Index = readV3Index(published);
  requireSameV3Snapshot("the v3 index", v3Index.meta, meta);
  for (const [what, fetchedAt] of [["the index", index.upstream_fetched_at], ["the v3 meta", v3Meta.sources.models.fetched_at]] as const) {
    if (fetchedAt !== meta.upstream.fetched_at) {
      throw new Error(`The publication is mixed: ${what} has the models.dev import of ${fetchedAt}, the build's meta that of ${meta.upstream.fetched_at}. Run \`npm run data\` again.`);
    }
  }

  let at = 0;
  const slices: Buffer[] = [];
  const rows = [...index.entries].sort(byProviderAndModel).map((summary) => {
    const slice = Buffer.from(JSON.stringify(catalogRow(summary)));
    const row = { ...queryRow(summary), at, bytes: slice.byteLength };
    slices.push(slice);
    at += slice.byteLength;
    return row;
  });
  return { publication: publicationText(meta), catalog: Buffer.concat(slices), index: writeWorkerIndex(v3Index, rows), v3Meta: readV3MetaText(published) };
}

/** The modules as the Worker opens them. */
export function openBundle({ publication, catalog, index, v3Meta }: WorkerModules): WorkerBundle {
  return { data: workerData(publication, catalog), directory: readingDirectory(v3Meta, index) };
}

function readModules(generated: string): WorkerModules {
  const text = (name: string): string => readFileSync(join(generated, name), "utf8");
  return {
    publication: text(WORKER_FILES.publication),
    catalog: readFileSync(join(generated, WORKER_FILES.catalog)),
    index: text(WORKER_FILES.index),
    v3Meta: text(WORKER_FILES.v3Meta),
  };
}

/** The Worker's bundle of a placed folder. */
export const loadWorkerBundle = (generated: string): WorkerBundle => openBundle(readModules(generated));

/** Fails where the Worker would not answer for every entry from these modules: its index, and each row where it says. */
export function verifyModules(modules: WorkerModules): void {
  const { data, directory } = openBundle(modules);
  requireSamePublication("the v3 meta", directory.snapshot, data.meta);
  const catalog = directory.catalog();
  if (!catalog) throw new Error("The Worker cannot read its own index.");
  const decoder = new TextDecoder();
  let end = 0;
  for (const row of catalog.rows) {
    const slice = row.at === end ? data.slice(row) : null;
    if (!slice || (JSON.parse(decoder.decode(slice)) as { ref: string }).ref !== row.ref) throw new Error(`The row of ${row.ref} is not where the Worker's index says.`);
    end += row.bytes;
  }
  if (end !== modules.catalog.byteLength) throw new Error(`The rows end at byte ${end}, their file at ${modules.catalog.byteLength}.`);
}

/** The modules of a publication into the Worker's folder of them (worker/generated/), checked, and whole or not at all. */
export function placeBundle(published: string, generated: string): void {
  const next = `${generated}.tmp-${process.pid}`;
  rmSync(next, { recursive: true, force: true });
  try {
    const modules = packBundle(published);
    mkdirSync(next, { recursive: true });
    for (const [module, name] of Object.entries(WORKER_FILES)) writeFileSync(join(next, name), modules[module as keyof WorkerModules]);
    verifyModules(readModules(next));
    swapDir(next, generated);
  } catch (error) {
    rmSync(next, { recursive: true, force: true });
    throw error;
  }
}

/** Why a placed folder is not of this publication, or null where it is: a deploy would serve the pages of one and the API of another. */
export function stalePlacement(published: string, generated: string): string | null {
  const meta = readBuildMeta(published);
  const expected = { [WORKER_FILES.publication]: publicationText(meta), [WORKER_FILES.v3Meta]: readV3MetaText(published) };
  const stale = Object.entries(expected).filter(([name, text]) => {
    const file = join(generated, name);
    return !existsSync(file) || readFileSync(file, "utf8") !== text;
  }).map(([name]) => name);
  if (stale.length === 0) return null;
  return `${generated} was not placed from the publication in ${published} (${meta.dataset_version} at ${meta.generated_at}): ${stale.join(" and ")} missing or of another one. Run \`npm run data\` again.`;
}

/** The folder of the older bundle's parts in a published folder. */
export const bundleDir = (published: string): string => join(published, "bundle");

/** The parts as a published folder holds them. */
export function readBundle(published: string): BundleParts {
  const dir = bundleDir(published);
  const text = (name: string): string => readFileSync(join(dir, name), "utf8");
  const summaries = readFileSync(join(dir, BUNDLE_FILES.summaries));
  return {
    meta: text(BUNDLE_FILES.meta),
    rows: text(BUNDLE_FILES.rows),
    providers: text(BUNDLE_FILES.providers),
    models: text(BUNDLE_FILES.models),
    exports: text(BUNDLE_FILES.exports),
    summaries: new Uint8Array(summaries.buffer, summaries.byteOffset, summaries.byteLength),
  };
}

/** The data of a published folder, as the older bundle gives it. */
export function bundleData(published: string): BundleData {
  return fromBundle(readBundle(published));
}
