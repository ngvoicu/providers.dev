import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openBundle, packBundle } from "../scripts/lib/bundle-files.ts";
import { readBuildMeta, readIndex } from "../scripts/lib/publication.ts";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { CATALOG_ROW_FIELDS, type CatalogRow } from "../src/core/catalog-row.ts";
import { rowHtml, type RowOptions } from "../src/core/render/row.ts";
import { fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";

/** The entries whose row the Worker's `catalog.bin` gives other fields than the 18, or `rowHtml` draws otherwise than of the full Summary. */
function differingRows(published: string): string[] {
  const { generated_at, stale_after_days, provider_docs } = readBuildMeta(published);
  const index = readIndex(published);
  const options: RowOptions = {
    today: {
      date: new Date(`${generated_at.slice(0, 10)}T00:00:00Z`),
      generated_at,
      stale_after_days,
      docs: provider_docs.map((set) => ({ name: set.name, pages: set.pages.map((page) => ({ url: page.url })) })),
    },
    providerNames: Object.fromEntries(index.providers.map((provider) => [provider.id, provider.name])),
    cacheManagement: true,
  };
  const { data, directory } = openBundle(packBundle(published));
  const rows = new Map(directory.catalog()!.rows.map((row) => [row.ref, row]));
  expect(rows.size).toBe(index.entries.length);
  const decoder = new TextDecoder();
  return index.entries.filter((summary) => {
    const row = JSON.parse(decoder.decode(data.slice(rows.get(summary.ref)!)!)) as CatalogRow;
    return Object.keys(row).join() !== CATALOG_ROW_FIELDS.join()
      || [false, true].some((hideProvider) => rowHtml(row, { ...options, hideProvider }) !== rowHtml(summary, { ...options, hideProvider }));
  }).map((summary) => summary.ref);
}

describe("the rows of the Worker's catalog.bin", () => {
  it("have strictly the 18 fields read by rowHtml, which draws them as the full summaries", async () => {
    expect(CATALOG_ROW_FIELDS).toHaveLength(18);
    const dataDir = tempDataDir();
    await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    writeAuthored(dataDir);
    expect(publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-11-22T12:00:00Z"), v3: true }).errors).toEqual([]);
    expect(differingRows(join(dataDir, "published"))).toEqual([]);
  }, 60_000);

  const livePublished = join(ROOT, "data", "published");
  it.skipIf(!existsSync(join(livePublished, "v3", "index.json")))("are drawn as the full summaries across every entry of data/published/", () => {
    expect(differingRows(livePublished)).toEqual([]);
  }, 60_000);
});
