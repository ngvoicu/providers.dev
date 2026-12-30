// What the Worker carries beside its index (worker-index.ts), from two files of worker/generated/ that `npm run data`
// writes (scripts/lib/bundle-files.ts): publication.txt, which publication this is and its notice, and catalog.bin, the
// rows of the homepage's table, each as the JSON of its CatalogRow, one after another in the default order.
import type { PublicationMeta } from "../http.ts";

/** publication.txt. */
export interface Publication {
  meta: PublicationMeta;
  /** The text of /data/NOTICE.txt. */
  notice: string;
}

/** Where the row of an entry is in catalog.bin. */
export interface ByteRange {
  at: number;
  bytes: number;
}

export interface WorkerData extends Publication {
  /** The bytes of a row, or null where catalog.bin does not hold all of them. */
  slice(range: ByteRange): Uint8Array | null;
}

/** What a request is answered from: the Worker's own data and the files of the build. */
export interface RequestData extends WorkerData {
  /** A file of the build, such as /data/v3/… or /data/benchmarks/working-day.json. Null when missing. */
  asset(path: string): Promise<Response | null>;
}

/** The Worker's data of its two files; catalog.bin stays bytes, never parsed. */
export function workerData(publication: string, catalog: Uint8Array): WorkerData {
  return {
    ...(JSON.parse(publication) as Publication),
    slice({ at, bytes }) {
      const whole = Number.isSafeInteger(at) && Number.isSafeInteger(bytes) && at >= 0 && bytes > 0 && at + bytes <= catalog.byteLength;
      return whole ? catalog.subarray(at, at + bytes) : null;
    },
  };
}
