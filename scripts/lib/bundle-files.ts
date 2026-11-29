// The files of a publication that the Worker does not read as files: the stored exports (an export's text after the
// head that names the publication, src/core/gzip-export.ts) and the five parts of its bundle (src/core/bundle.ts),
// written into data/published/bundle/ and placed in worker/generated/, from where the Worker imports them.
import { constants, crc32, deflateRawSync } from "node:zlib";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ApiData } from "../../src/core/api.ts";
import { BUNDLE_FILES, fromBundle, type BundleData, type BundleParts } from "../../src/core/bundle.ts";

/**
 * An export's stored file: a gzip member of `text` whose deflate data ends with a sync flush before its final empty
 * block, so that the Worker can write a head in front of it and pass it on as it is (src/core/gzip-export.ts). Any gzip
 * reader reads it alone as `text`. The same text gives the same bytes.
 */
export function storedExport(text: string): Buffer {
  const bytes = Buffer.from(text, "utf8");
  const trailer = Buffer.alloc(8);
  trailer.writeUInt32LE(crc32(bytes), 0);
  trailer.writeUInt32LE(bytes.length >>> 0, 4);
  return Buffer.concat([
    Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff]),
    deflateRawSync(bytes, { level: 9, finishFlush: constants.Z_SYNC_FLUSH }),
    Buffer.from([1, 0, 0, 0xff, 0xff]),
    trailer,
  ]);
}

/** The folder of the bundle's parts in a published folder. */
export const bundleDir = (published: string): string => join(published, "bundle");

/** The five parts as a published folder holds them. */
export function readBundle(published: string): BundleParts {
  const dir = bundleDir(published);
  const text = (name: string): string => readFileSync(join(dir, name), "utf8");
  const summaries = readFileSync(join(dir, BUNDLE_FILES.summaries));
  return {
    meta: text(BUNDLE_FILES.meta),
    rows: text(BUNDLE_FILES.rows),
    providers: text(BUNDLE_FILES.providers),
    models: text(BUNDLE_FILES.models),
    summaries: new Uint8Array(summaries.buffer, summaries.byteOffset, summaries.byteLength),
  };
}

/** The data of a published folder, as the Worker has it from its bundle. */
export function bundleData(published: string): BundleData {
  return fromBundle(readBundle(published));
}

/** The API's data over a published folder: its bundle, and its files from the folder (or from `files`). */
export function publishedData(published: string, files: (path: string) => string | null = (path) => join(published, "site", path)): ApiData {
  return {
    ...bundleData(published),
    async asset(path) {
      const file = files(path);
      return file !== null && existsSync(file) ? new Response(readFileSync(file)) : null;
    },
  };
}

/** The bundle of a published folder into the Worker's folder of generated modules (worker/generated/), whole or not at all. */
export function placeBundle(published: string, generated: string): void {
  const next = `${generated}.tmp-${process.pid}`;
  rmSync(next, { recursive: true, force: true });
  mkdirSync(next, { recursive: true });
  for (const name of Object.values(BUNDLE_FILES)) copyFileSync(join(bundleDir(published), name), join(next, name));
  rmSync(generated, { recursive: true, force: true });
  renameSync(next, generated);
}
