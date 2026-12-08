import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bundleData, bundleDir, loadWorkerBundle, placeBundle } from "../scripts/lib/bundle-files.ts";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { BUNDLE_FILES, type BundleRow } from "../src/core/bundle.ts";
import type { ProviderSummary } from "../src/core/entries.ts";
import { readingDirectory } from "../src/core/v2/api.ts";
import { readWorkerIndex, WORKER_INDEX_FILE, writeWorkerIndex, type V2Index, type WorkerIndex } from "../src/core/v2/worker-index.ts";
import { fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";

function verifyPublication(published: string): void {
  const generated = join(tempDataDir(), "generated");
  placeBundle(published, generated);

  // Only the 4 unified Worker modules are placed; rows.txt, providers.txt and v2-index.txt are gone.
  expect(readdirSync(generated).sort()).toEqual([BUNDLE_FILES.meta, BUNDLE_FILES.summaries, WORKER_INDEX_FILE, "v2-meta.txt"].sort());

  const v2Meta = readFileSync(join(published, "v2", "meta.json"), "utf8");
  const v2IndexText = readFileSync(join(published, "v2", "index.json"), "utf8");
  const v2Index = JSON.parse(v2IndexText) as V2Index;
  const legacyBundle = bundleData(published);
  const legacyCatalog = readingDirectory(v2Meta, v2IndexText).catalog(legacyBundle)!;

  const workerText = readFileSync(join(generated, WORKER_INDEX_FILE), "utf8");
  const unified = readWorkerIndex(workerText);
  const { bundle: workerBundle, directory: workerDir } = loadWorkerBundle(generated);
  const viaDir = workerDir.catalog(workerBundle)!;

  expect(unified.providers).toHaveLength(legacyCatalog.providers.length);
  expect(viaDir.rows).toHaveLength(v2Index.entries.length);

  // Every provider header JSON is byte-identical (no leaked origin property).
  for (let i = 0; i < legacyCatalog.providers.length; i++) {
    const a = legacyCatalog.providers[i]!;
    const b = unified.providers[i]!;
    expect(b.id).toBe(a.id);
    expect(b.name).toBe(a.name);
    expect(b.access).toBe(a.access);
    expect(b.origin).toBe(a.origin);
    expect(JSON.stringify(b.header), a.id).toBe(JSON.stringify(a.header));
    expect(Object.hasOwn(b.header, "origin"), a.id).toBe(false);
  }

  // Every entry's summary JSON and QueryRow fields match v2-index.txt + rows.txt byte-for-byte.
  for (let i = 0; i < legacyCatalog.rows.length; i++) {
    const a = legacyCatalog.rows[i]!;
    const b = unified.rows[i]!;
    expect(JSON.stringify(b.summary), a.ref).toBe(JSON.stringify(a.summary));
    expect({
      ref: b.ref, provider: b.provider, model: b.model, name: b.name, family: b.family,
      canonical_id: b.canonical_id, type: b.type, access: b.access, origin: b.origin,
      cache: b.cache, cache_modes: b.cache_modes, context: b.context, max_output: b.max_output,
      evaluation_count: b.evaluation_count, release_date: b.release_date,
      price_in: b.price_in, price_out: b.price_out, verified: b.verified, shard: b.shard,
      cache_lifetime: b.cache_lifetime, safe: b.safe,
    }, a.ref).toEqual({
      ref: a.ref, provider: a.provider, model: a.model, name: a.name, family: a.family,
      canonical_id: a.canonical_id, type: a.type, access: a.access, origin: a.origin,
      cache: a.cache, cache_modes: a.cache_modes, context: a.context, max_output: a.max_output,
      evaluation_count: a.evaluation_count, release_date: a.release_date,
      price_in: a.price_in, price_out: a.price_out, verified: a.verified, shard: a.shard,
      cache_lifetime: a.cache_lifetime, safe: a.safe,
    });
    expect(workerBundle.summary(viaDir.rows[i]!.bundleRow).byteLength, a.ref).toBeGreaterThan(2);
  }

  // Every provider's entry list order matches en-US localeCompare byte-for-byte.
  const collator = new Intl.Collator("en-US");
  for (const header of v2Index.providers) {
    const got = unified.byProvider.get(header.id) ?? [];
    const expected = [...(legacyCatalog.byProvider.get(header.id) ?? [])].sort(
      (a, b) => collator.compare(a.name, b.name) || collator.compare(a.model, b.model),
    );
    expect(got.map((e) => e.model), header.id).toEqual(expected.map((e) => e.model));
    expect(JSON.stringify(got), header.id).toBe(JSON.stringify(expected));
  }
}

describe("unified WorkerIndex (worker/generated/index.txt)", () => {
  it("round-trips a fixture publication and rejects corrupt indexes or mismatched snapshots", async () => {
    const dataDir = tempDataDir();
    await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    writeAuthored(dataDir);
    expect(publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-11-22T12:00:00Z"), v2: true }).errors).toEqual([]);
    const published = join(dataDir, "published");
    verifyPublication(published);

    const rows = JSON.parse(readFileSync(join(bundleDir(published), BUNDLE_FILES.rows), "utf8")) as BundleRow[];
    const providers = JSON.parse(readFileSync(join(bundleDir(published), BUNDLE_FILES.providers), "utf8")) as ProviderSummary[];
    const v2Index = JSON.parse(readFileSync(join(published, "v2", "index.json"), "utf8")) as V2Index;
    const serialized = writeWorkerIndex(v2Index, rows, providers);

    const badRank = JSON.parse(serialized) as { v: 1; meta: V2Index["meta"]; providers: WorkerIndex["providers"]; entries: WorkerIndex["entries"]; extra: unknown[][] };
    badRank.extra[0]![6] = 999999;
    expect(() => readWorkerIndex(JSON.stringify(badRank))).toThrow(/Invalid provider rank/);

    const badLen = JSON.parse(serialized) as { extra: unknown[] };
    badLen.extra.pop();
    expect(() => readWorkerIndex(JSON.stringify(badLen))).toThrow(/length mismatch/);

    const wrongMeta = JSON.parse(serialized) as { meta: { dataset_version: string } };
    wrongMeta.meta.dataset_version = "other-version";
    const v2Meta = readFileSync(join(published, "v2", "meta.json"), "utf8");
    const staleDir = readingDirectory(v2Meta, JSON.stringify(wrongMeta));
    expect(staleDir.catalog(bundleData(published))).toBeNull();
  }, 60_000);

  const livePublished = join(ROOT, "data", "published");
  it.skipIf(!existsSync(join(livePublished, "bundle", BUNDLE_FILES.rows)) || !existsSync(join(livePublished, "v2", "index.json")))(
    "matches every summary JSON, QueryRow field, and all 318 provider entry orders on data/published/",
    () => {
      verifyPublication(livePublished);
    },
    60_000,
  );
});
