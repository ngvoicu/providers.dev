import type { ApiDeps } from "./api.ts";
import { snapshotAsset } from "./assets.ts";
import type { Index } from "./entries.ts";
import type { Meta } from "./schema.ts";

export interface AssetBinding { fetch(request: Request | string): Promise<Response> }

/** The deps of one publication, with the index loaded only when a request reads it. */
export type SnapshotDeps = ApiDeps & { index: () => Promise<Index> };

interface Publication { key: string; meta: Meta; index: () => Promise<Index> }

/**
 * The publication the build placed in the site's files, under /data/ (scripts/build-pages.ts): no snapshot folder and
 * no pointer, since a deploy puts the Worker and its files live together. One parsed publication is kept per binding;
 * every request reads /data/meta.json, and a publication whose version or time differs from the one kept (a local
 * rebuild under `wrangler dev`) replaces it. Nothing a request makes is kept beside it.
 *
 * Every read of ASSETS is a subrequest, and a Worker invocation may make 50. The meta is read at once; the index
 * (its head and one file per part, 27 files today) only by the first request that reads it, so that a request that
 * needs none of it (the listings, /meta, the evaluations) does not pay for it in a fresh isolate. tests/subrequests.test.ts
 * holds every route to 45.
 */
const loaded = new WeakMap<AssetBinding, Publication>();

export async function readSnapshot(assets: AssetBinding, origin: string): Promise<SnapshotDeps> {
  const fetchAsset = (path: string): Promise<Response> => assets.fetch(new Request(new URL(path, origin)));
  const asset = (path: string): Promise<Response | null> => path.startsWith("/data/") || path === "/api.json"
    ? snapshotAsset(path, fetchAsset)
    : fetchAsset(path).then((response) => response.ok ? response : null);
  const metaFile = await asset("/data/meta.json");
  if (!metaFile) throw new Error("No published data.");
  const meta = await metaFile.json() as Meta;
  const key = `${meta.dataset_version}:${meta.generated_at}`;
  let cached = loaded.get(assets);
  if (!cached || cached.key !== key) {
    let index: Promise<Index> | null = null;
    const loadIndex = (): Promise<Index> => {
      index ??= (async (): Promise<Index> => {
        const headFile = await asset("/data/index-parts/head.json");
        if (!headFile) throw new Error("Incomplete publication.");
        // The index in parts, parsed one after another: the whole text of the index is never held at once.
        const { parts, ...head } = await headFile.json() as Omit<Index, "entries"> & { parts: number };
        const result: Index = { ...head, entries: [] };
        for (let part = 0; part < parts; part += 1) {
          const file = await asset(`/data/index-parts/${part}.json`);
          if (!file) throw new Error("Incomplete publication.");
          for (const summary of await file.json() as Index["entries"]) result.entries.push(summary);
        }
        if (result.dataset_version !== meta.dataset_version || result.generated_at !== meta.generated_at) throw new Error("Mixed publications.");
        return result;
      })();
      // A failed load is tried again by the next request that reads the index.
      const attempt = index;
      void attempt.catch(() => { if (index === attempt) index = null; });
      return attempt;
    };
    cached = { key, meta, index: loadIndex };
    loaded.set(assets, cached);
  }
  return { meta: cached.meta, index: cached.index, asset };
}
