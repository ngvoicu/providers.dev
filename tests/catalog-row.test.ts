import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bundleDir, loadWorkerBundle, placeBundle, readBundle } from "../scripts/lib/bundle-files.ts";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { BUNDLE_FILES, fromBundle, summariesOf } from "../src/core/bundle.ts";
import { CATALOG_ROW_FIELDS, catalogRow, type CatalogRow } from "../src/core/catalog-row.ts";
import type { Today } from "../src/core/format.ts";
import { rowHtml, type RowOptions } from "../src/core/render.ts";
import { fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";

const allowedFields = new Set<string>(CATALOG_ROW_FIELDS);
const sha = (buf: Uint8Array): string => createHash("sha256").update(buf).digest("hex");

function rowOptionsFor(published: string): RowOptions {
  const full = fromBundle(readBundle(published));
  const today: Today = {
    date: new Date(`${full.meta.generated_at.slice(0, 10)}T00:00:00Z`),
    generated_at: full.meta.generated_at,
    stale_after_days: full.meta.stale_after_days,
    docs: full.meta.provider_docs.map((set) => ({ name: set.name, pages: set.pages.map((page) => ({ url: page.url })) })),
  };
  const providerNames = Object.fromEntries(full.providers.map((provider) => [provider.id, provider.name]));
  return {
    today,
    providerNames,
    imported: full.meta.upstream.fetched_at.slice(0, 10),
    pi: full.meta.pi,
  };
}

describe("catalogRow and trimmed Worker summaries.bin", () => {
  it("has strictly the 16 fields read by rowHtml and keeps fixture rows byte-identical with untouched data/published/", async () => {
    expect(CATALOG_ROW_FIELDS).toHaveLength(16);
    const dataDir = tempDataDir();
    await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    writeAuthored(dataDir);
    expect(publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-11-22T12:00:00Z"), v2: true }).errors).toEqual([]);

    const published = join(dataDir, "published");
    const origSummaries = readFileSync(join(bundleDir(published), BUNDLE_FILES.summaries));
    const origRows = readFileSync(join(bundleDir(published), BUNDLE_FILES.rows));
    const generated = join(tempDataDir(), "generated");
    placeBundle(published, generated);

    // data/published/bundle/ stays untouched.
    expect(sha(readFileSync(join(bundleDir(published), BUNDLE_FILES.summaries)))).toBe(sha(origSummaries));
    expect(sha(readFileSync(join(bundleDir(published), BUNDLE_FILES.rows)))).toBe(sha(origRows));

    const placedSummaries = readFileSync(join(generated, BUNDLE_FILES.summaries));
    expect(placedSummaries.byteLength).toBeLessThan(origSummaries.byteLength);

    const full = fromBundle(readBundle(published));
    const summaries = summariesOf(full);
    const { bundle: placed, directory } = loadWorkerBundle(generated);
    const catalog = directory.catalog(placed)!;
    const decoder = new TextDecoder();
    const options = rowOptionsFor(published);

    expect(catalog.rows).toHaveLength(summaries.length);
    for (let i = 0; i < summaries.length; i++) {
      const whole = summaries[i]!;
      const direct = catalogRow(whole);
      const fromSlab = JSON.parse(decoder.decode(placed.summary(catalog.rows[i]!.bundleRow))) as CatalogRow;
      expect(fromSlab).toEqual(direct);
      expect(Object.keys(fromSlab).every((key) => allowedFields.has(key)), whole.ref).toBe(true);
      expect(Object.keys(fromSlab)).toHaveLength(16);
      expect(rowHtml(fromSlab, options), whole.ref).toBe(rowHtml(whole, options));
      expect(rowHtml(fromSlab, { ...options, hideProvider: true }), `${whole.ref} hideProvider`).toBe(rowHtml(whole, { ...options, hideProvider: true }));
    }
  }, 60_000);

  const livePublished = join(ROOT, "data", "published");
  it.skipIf(!existsSync(join(livePublished, "bundle", BUNDLE_FILES.summaries)) || !existsSync(join(livePublished, "v2", "index.json")))(
    "renders byte-identical rowHtml across every entry of data/published/ when placed in worker/generated/",
    () => {
      const full = fromBundle(readBundle(livePublished));
      const summaries = summariesOf(full);
      const generated = join(tempDataDir(), "generated");
      placeBundle(livePublished, generated);
      const { bundle: placed, directory } = loadWorkerBundle(generated);
      const catalog = directory.catalog(placed)!;
      const decoder = new TextDecoder();
      const options = rowOptionsFor(livePublished);

      expect(catalog.rows).toHaveLength(summaries.length);
      let mismatches = 0;
      for (let i = 0; i < summaries.length; i++) {
        const whole = summaries[i]!;
        const trimmed = JSON.parse(decoder.decode(placed.summary(catalog.rows[i]!.bundleRow))) as CatalogRow;
        expect(Object.keys(trimmed).length, whole.ref).toBe(16);
        if (rowHtml(trimmed, options) !== rowHtml(whole, options)) mismatches++;
      }
      expect(mismatches).toBe(0);
    },
    60_000,
  );
});
