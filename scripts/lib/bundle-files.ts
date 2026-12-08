// The files of a publication that the Worker does not read as files: the stored exports (an export's text after the
// head that names the publication, src/core/gzip-export.ts) and the parts of its bundle (src/core/bundle.ts),
// written into data/published/bundle/ and placed in worker/generated/, from where the Worker imports them.
import { constants, crc32, deflateRawSync } from "node:zlib";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ApiData } from "../../src/core/api.ts";
import { BUNDLE_FILES, fromBundle, type BundleData, type BundleParts } from "../../src/core/bundle.ts";
import { exportFrame, type ExportFrame } from "../../src/core/gzip-export.ts";
import { readingDirectory } from "../../src/core/v2/api.ts";

/**
 * An export's stored file and its frame (src/core/gzip-export.ts): the deflate data of the text after `head`, ending
 * with a sync flush, and the prefix and trailer the Worker sends around it, made of the head and of the whole text's
 * CRC-32 and length. The same text gives the same file.
 */
export function storedExport(text: string, head: string): { stored: Buffer; frame: ExportFrame } {
  if (!text.startsWith(head)) throw new Error("The export does not begin with the head the Worker writes.");
  const whole = Buffer.from(text, "utf8");
  const stored = deflateRawSync(Buffer.from(text.slice(head.length), "utf8"), { level: 9, finishFlush: constants.Z_SYNC_FLUSH });
  return { stored, frame: exportFrame(head, crc32(whole), whole.length) };
}

/** The folder of the bundle's parts in a published folder. */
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

/** The bundle files imported by worker/bundle.ts and worker/index.ts (legacy v1 models/exports are excluded). */
const WORKER_BUNDLE_FILES = [BUNDLE_FILES.meta, BUNDLE_FILES.rows, BUNDLE_FILES.providers, BUNDLE_FILES.summaries] as const;

/** The bundle of a published folder into the Worker's folder of generated modules (worker/generated/), whole or not at all. */
export function placeBundle(published: string, generated: string): void {
  const next = `${generated}.tmp-${process.pid}`;
  rmSync(next, { recursive: true, force: true });
  mkdirSync(next, { recursive: true });
  for (const name of WORKER_BUNDLE_FILES) copyFileSync(join(bundleDir(published), name), join(next, name));
  for (const part of ["meta", "index"]) copyFileSync(join(published, `v2/${part}.json`), join(next, `v2-${part}.txt`));
  rmSync(generated, { recursive: true, force: true });
  renameSync(next, generated);
}

/** Load the Worker's bundle and v2 directory directly from a placed `worker/generated/` folder. */
export function loadWorkerBundle(generated: string): { bundle: BundleData; directory: ReturnType<typeof readingDirectory> } {
  const summaries = readFileSync(join(generated, BUNDLE_FILES.summaries));
  const bundle = fromBundle({
    meta: readFileSync(join(generated, BUNDLE_FILES.meta), "utf8"),
    rows: readFileSync(join(generated, BUNDLE_FILES.rows), "utf8"),
    providers: readFileSync(join(generated, BUNDLE_FILES.providers), "utf8"),
    models: "[]",
    exports: "{}",
    summaries: new Uint8Array(summaries.buffer, summaries.byteOffset, summaries.byteLength),
  });
  const directory = readingDirectory(
    readFileSync(join(generated, "v2-meta.txt"), "utf8"),
    readFileSync(join(generated, "v2-index.txt"), "utf8"),
  );
  return { bundle, directory };
}
