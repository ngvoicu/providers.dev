import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { bundleData, bundleDir, loadWorkerBundle, placeBundle } from "../scripts/lib/bundle-files.ts";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { BUNDLE_FILES, fromWorkerBundle, type BundleData, type BundleRow } from "../src/core/bundle.ts";
import { SITE } from "../src/core/site.ts";
import { handleCatalogEntries, handleV3, readingDirectory } from "../src/core/v3/api.ts";
import { readWorkerIndex, WORKER_INDEX_FILE, writeWorkerIndex, type V3Index, type WorkerIndex } from "../src/core/v3/worker-index.ts";
import { fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";

function verifyPublication(published: string): void {
  const generated = join(tempDataDir(), "generated");
  placeBundle(published, generated);

  // Only the 4 unified Worker modules are placed; rows.txt, providers.txt and v3-index.txt are gone.
  expect(readdirSync(generated).sort()).toEqual([BUNDLE_FILES.meta, BUNDLE_FILES.summaries, WORKER_INDEX_FILE, "v3-meta.txt"].sort());

  const v3Meta = readFileSync(join(published, "v3", "meta.json"), "utf8");
  const v3IndexText = readFileSync(join(published, "v3", "index.json"), "utf8");
  const v3Index = JSON.parse(v3IndexText) as V3Index;
  const legacyBundle = bundleData(published);
  const legacyCatalog = readingDirectory(v3Meta, v3IndexText).catalog(legacyBundle)!;

  const workerText = readFileSync(join(generated, WORKER_INDEX_FILE), "utf8");
  const unified = readWorkerIndex(workerText);
  const { bundle: workerBundle, directory: workerDir } = loadWorkerBundle(generated);
  const viaDir = workerDir.catalog(workerBundle)!;

  expect(unified.rows).toHaveLength(legacyCatalog.rows.length);
  expect(viaDir.rows).toHaveLength(v3Index.entries.length);

  // Every entry's summary JSON and QueryRow fields match v3/index.json + rows.txt byte-for-byte.
  for (let i = 0; i < legacyCatalog.rows.length; i++) {
    const a = legacyCatalog.rows[i]!;
    const b = unified.rows[i]!;
    expect(JSON.stringify(b.summary), a.ref).toBe(JSON.stringify(a.summary));
    expect({
      ref: b.ref, provider: b.provider, model: b.model, name: b.name, family: b.family,
      canonical_id: b.canonical_id, type: b.type, access: b.access, origin: b.origin,
      cache: b.cache, cache_modes: b.cache_modes, context: b.context, max_output: b.max_output,
      evaluation_count: b.evaluation_count, release_date: b.release_date,
      price_in: b.price_in, price_out: b.price_out, verified: b.verified, changed: b.changed, shard: b.shard,
      cache_lifetime: b.cache_lifetime, safe: b.safe,
    }, a.ref).toEqual({
      ref: a.ref, provider: a.provider, model: a.model, name: a.name, family: a.family,
      canonical_id: a.canonical_id, type: a.type, access: a.access, origin: a.origin,
      cache: a.cache, cache_modes: a.cache_modes, context: a.context, max_output: a.max_output,
      evaluation_count: a.evaluation_count, release_date: a.release_date,
      price_in: a.price_in, price_out: a.price_out, verified: a.verified, changed: a.changed, shard: a.shard,
      cache_lifetime: a.cache_lifetime, safe: a.safe,
    });
    expect(workerBundle.summary(viaDir.rows[i]!.bundleRow).byteLength, a.ref).toBeGreaterThan(2);
  }
}

describe("unified WorkerIndex (worker/generated/index.txt)", () => {
  it("round-trips a fixture publication and rejects corrupt indexes or mismatched snapshots", async () => {
    const dataDir = tempDataDir();
    await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    writeAuthored(dataDir);
    expect(publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-11-22T12:00:00Z"), v3: true }).errors).toEqual([]);
    const published = join(dataDir, "published");
    verifyPublication(published);

    const rows = JSON.parse(readFileSync(join(bundleDir(published), BUNDLE_FILES.rows), "utf8")) as BundleRow[];
    const v3Index = JSON.parse(readFileSync(join(published, "v3", "index.json"), "utf8")) as V3Index;
    const serialized = writeWorkerIndex(v3Index, rows);

    const upstream = v3Index.entries.find((entry) => entry.origin === "upstream")!;
    const incompleteRows = bundleData(published).rows.map((row) =>
      row.ref === `${upstream.provider}/${upstream.model}` ? { ...row, changed: undefined as never } : row,
    );
    const fromSummary = readingDirectory(
      readFileSync(join(published, "v3", "meta.json"), "utf8"),
      readFileSync(join(published, "v3", "index.json"), "utf8"),
    ).catalog({ ...bundleData(published), rows: incompleteRows })!;
    expect(fromSummary.byRef.get(`${upstream.provider}/${upstream.model}`)!.changed).toEqual(upstream.changed);

    const badLen = JSON.parse(serialized) as { extra: unknown[] };
    badLen.extra.pop();
    expect(() => readWorkerIndex(JSON.stringify(badLen))).toThrow(/length mismatch/);

    const wrongMeta = JSON.parse(serialized) as { meta: { dataset_version: string } };
    wrongMeta.meta.dataset_version = "other-version";
    const v3Meta = readFileSync(join(published, "v3", "meta.json"), "utf8");
    const staleDir = readingDirectory(v3Meta, JSON.stringify(wrongMeta));
    expect(staleDir.catalog(bundleData(published))).toBeNull();
  }, 60_000);

  it("returns non-cacheable 503 across catalog endpoints when the Worker index is unrecognised", async () => {
    const dataDir = tempDataDir();
    await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    writeAuthored(dataDir);
    expect(publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-11-22T12:00:00Z"), v3: true }).errors).toEqual([]);
    const published = join(dataDir, "published");
    const generated = join(tempDataDir(), "generated");
    placeBundle(published, generated);

    const { bundle: workerBundle } = loadWorkerBundle(generated);
    const apiData = { ...workerBundle, asset: async () => null };
    const v3Meta = readFileSync(join(generated, "v3-meta.txt"), "utf8");
    const baseIndex = JSON.parse(readFileSync(join(generated, WORKER_INDEX_FILE), "utf8")) as WorkerIndex;
    const routes = [
      "/api/v3/entries",
      "/_catalog/entries",
    ];

    const v3Future = { ...baseIndex, v: 2 };
    const { extra: _droppedExtra, ...missingExtra } = baseIndex;
    const { v: _droppedV, ...missingV } = baseIndex;

    for (const [label, payload] of [
      ["v: 2", v3Future],
      ["v: 1 missing extra", missingExtra],
      ["missing v", missingV],
    ] as const) {
      const directory = readingDirectory(v3Meta, JSON.stringify(payload));
      expect(directory.catalog(workerBundle), label).toBeNull();
      for (const route of routes) {
        const request = new Request(`https://providers.dev${route}`);
        const response = route === "/_catalog/entries"
          ? await handleCatalogEntries(request, apiData, directory)
          : await handleV3(request, apiData, directory);
        expect(response.status, `${label} -> ${route}`).toBe(503);
        expect(response.headers.get("Cache-Control"), `${label} -> ${route}`).toBe("no-store");
        expect(await response.json(), `${label} -> ${route}`).toMatchObject({ error: { code: "snapshot_incomplete" } });
      }
    }

    // Versioned bad indexes are also rejected even against a legacy populated bundle, while unversioned V3Index keeps working.
    const legacyBundle = bundleData(published);
    expect(readingDirectory(v3Meta, JSON.stringify(v3Future)).catalog(legacyBundle)).toBeNull();
    expect(readingDirectory(v3Meta, JSON.stringify(missingExtra)).catalog(legacyBundle)).toBeNull();
    const legacyV3Index = readFileSync(join(published, "v3", "index.json"), "utf8");
    expect(readingDirectory(v3Meta, legacyV3Index).catalog(legacyBundle)?.rows.length).toBe(baseIndex.entries.length);
  }, 60_000);

  it("returns non-cacheable 503 on /_catalog/entries when a summaries.bin slice is truncated", async () => {
    const dataDir = tempDataDir();
    await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    writeAuthored(dataDir);
    expect(publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-11-22T12:00:00Z"), v3: true }).errors).toEqual([]);
    const published = join(dataDir, "published");
    const generated = join(tempDataDir(), "generated");
    placeBundle(published, generated);

    const metaText = readFileSync(join(generated, BUNDLE_FILES.meta), "utf8");
    const fullSummaries = readFileSync(join(generated, BUNDLE_FILES.summaries));
    const v3Meta = readFileSync(join(generated, "v3-meta.txt"), "utf8");
    const workerIndexText = readFileSync(join(generated, WORKER_INDEX_FILE), "utf8");
    const directory = readingDirectory(v3Meta, workerIndexText);
    const full = new Uint8Array(fullSummaries.buffer, fullSummaries.byteOffset, fullSummaries.byteLength);

    // Truncate the slab partway through the first entry so raw subarray() would be non-empty yet incomplete.
    const firstBytes = (JSON.parse(workerIndexText) as WorkerIndex).extra[0]![7];
    expect(firstBytes).toBeGreaterThan(5);
    const truncated = fromWorkerBundle({ meta: metaText, summaries: full.subarray(0, 5) });
    const row0 = directory.catalog(truncated)!.rows[0]!.bundleRow;
    expect(truncated.summary(row0).byteLength).toBe(0);

    const fromSlab = await handleCatalogEntries(
      new Request("https://providers.dev/_catalog/entries?limit=1"),
      { ...truncated, asset: async () => null },
      directory,
    );
    expect(fromSlab.status).toBe(503);
    expect(fromSlab.headers.get("Cache-Control")).toBe("no-store");

    // Also guard inside handleCatalogEntries if a custom summary() returns a short non-empty slice.
    const shortCustom = await handleCatalogEntries(
      new Request("https://providers.dev/_catalog/entries?limit=1"),
      { ...truncated, summary: () => full.subarray(0, 5), asset: async () => null },
      directory,
    );
    expect(shortCustom.status).toBe(503);
    expect(shortCustom.headers.get("Cache-Control")).toBe("no-store");
  }, 60_000);

  const livePublished = join(ROOT, "data", "published");
  it.skipIf(!existsSync(join(livePublished, "bundle", BUNDLE_FILES.rows)) || !existsSync(join(livePublished, "v3", "index.json")))(
    "matches every summary JSON and QueryRow field on data/published/",
    () => {
      verifyPublication(livePublished);
    },
    60_000,
  );
});

describe("readingDirectory.catalog() failure memoization", () => {
  const published = join(ROOT, "data", "published");
  const metaText = readFileSync(join(published, "v3", "meta.json"), "utf8");
  const meta = JSON.parse(metaText) as { contract_version: 3; dataset_version: string; generated_at: string };
  const emptyBundle = {
    meta: {
      dataset_version: meta.dataset_version,
      generated_at: meta.generated_at,
      upstream: { fetched_at: meta.generated_at },
    },
    rows: [],
    providers: [],
    summary: () => new Uint8Array(),
  } as unknown as BundleData;

  it.each([
    ["malformed JSON", "{not-json"],
    ["unrecognised WorkerIndex version", JSON.stringify({ v: 2, meta: { contract_version: 3, dataset_version: meta.dataset_version, generated_at: meta.generated_at } })],
    ["throwing WorkerIndex decode", JSON.stringify({ v: 1, meta: { contract_version: 3, dataset_version: meta.dataset_version, generated_at: meta.generated_at }, entries: [], extra: [1] })],
  ])("parses %s only once and returns 503 on subsequent requests", async (_label, badIndex) => {
    const dir = readingDirectory(metaText, badIndex);
    const spy = vi.spyOn(JSON, "parse");
    try {
      const indexParses = () => spy.mock.calls.filter(([arg]) => arg === badIndex).length;
      expect(dir.catalog(emptyBundle)).toBeNull();
      expect(dir.catalog(emptyBundle)).toBeNull();
      expect(dir.catalog({ ...emptyBundle })).toBeNull();
      expect(indexParses()).toBe(1);

      const apiData = { ...emptyBundle, asset: async () => null };
      const res = await handleV3(new Request(`${SITE}/api/v3/entries`), apiData, dir);
      expect(res.status).toBe(503);
      expect(indexParses()).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("memoizes browseIndex throws per BundleData without re-parsing raw V3Index", () => {
    const raw = JSON.stringify({
      meta: { contract_version: 3, dataset_version: meta.dataset_version, generated_at: meta.generated_at },
      entries: [{ provider: "missing", model: "m" }],
    });
    const brokenBundle: BundleData = {
      ...emptyBundle,
      rows: [],
    };
    const dir = readingDirectory(metaText, raw);
    const spy = vi.spyOn(JSON, "parse");
    try {
      expect(dir.catalog(brokenBundle)).toBeNull();
      expect(dir.catalog(brokenBundle)).toBeNull();
      expect(spy.mock.calls.filter(([arg]) => arg === raw)).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });
});
