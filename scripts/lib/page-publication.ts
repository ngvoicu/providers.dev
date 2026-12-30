// A built publication as its entry pages read it, for the Page-API checks (scripts/lib/page-api-parity.ts): the
// summaries the pages print, the readings of /api/v3/readings, the entries the pages are made from, what each of them
// compiles to, and each entry page as the build renders it (src/core/render/entry.ts), with its section Used by over a
// given reading.
import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import type { Summary } from "../../src/core/entries.ts";
import { entryHref } from "../../src/core/format.ts";
import { htmlToMarkdown } from "../../src/core/markdown.ts";
import { SITE } from "../../src/core/site.ts";
import { byProviderAndModel } from "../../src/core/query.ts";
import { entryHtml } from "../../src/core/render/entry.ts";
import type { Catalog } from "../../src/core/schema.ts";
import type { ProviderReadingsJSON, ReadingJSON } from "../../src/core/v3/contract.ts";
import type { WithheldJSON } from "../../src/core/v3/internal-contract.ts";
import { derivePiPairs } from "../../src/core/v3/projection.ts";
import type { ParityOptions, PageSummary } from "./page-api-parity.ts";
import { pageTables } from "./price-parity.ts";
import { BUILD_FILES, readBuildMeta, readCatalog, readIndex, readRequired, readV3Meta, readV3Readings, requireSamePublication, requireSameV3Snapshot, v3Root } from "./publication.ts";
import { WITHHELD_FILE } from "./publish-v3.ts";

type Reading = ReadingJSON;

export interface PagePublication {
  /** The publication's dataset and time, as /api/v3/meta says them. */
  dataset_version: string;
  generated_at: string;
  summaries: Map<string, Summary>;
  readings: ProviderReadingsJSON[];
  /** The entries the pages are made from, by provider. */
  catalog: Catalog;
  /** The price compared rate by rate: the publication time, what each entry compiles to, and each entry page. */
  options: Required<ParityOptions>;
}

/** What the entry pages are made from, beside the readings of each provider. */
const PAGE_INPUTS = [BUILD_FILES.catalog, BUILD_FILES.index, BUILD_FILES.meta, "v3/meta.json", "v3/readings", `v3/${WITHHELD_FILE}`];

/** The inputs of the entry pages that `published` does not hold: none where it is a complete publication. */
export const missingPageInputs = (published: string): string[] => PAGE_INPUTS.filter((part) => !existsSync(join(published, part)));

/** A built publication (`data/published`, or a fixture's) as its entry pages read it. */
export function readPagePublication(published: string): PagePublication {
  const index = readIndex(published);
  const buildMeta = readBuildMeta(published);
  const v3Meta = readV3Meta(published);
  requireSamePublication("the index", index, buildMeta);
  requireSameV3Snapshot("the v3 meta", v3Meta, buildMeta);
  const summaries = new Map([...index.entries].sort(byProviderAndModel).map((summary) => [summary.ref, summary]));
  const readings = readdirSync(join(v3Root(published), "readings")).sort().map((file) => readV3Readings(published, basename(file, ".json")).data);
  const withheld = new Map(Object.entries(readRequired<Record<string, WithheldJSON[]>>(join(v3Root(published), WITHHELD_FILE))));
  const piPairs = derivePiPairs(readings, v3Meta.directory.pi_routes);
  const catalog = readCatalog(published);
  const providers = new Map(index.providers.map((provider) => [provider.id, provider]));
  // The page as the build makes it on the day of the publication: its dated prices read at the publication time.
  const today = { date: new Date(`${v3Meta.generated_at.slice(0, 10)}T00:00:00Z`), generated_at: v3Meta.generated_at, stale_after_days: buildMeta.stale_after_days };
  const page = (summary: PageSummary, reading: Reading): string | null => {
    const full = summary as Summary;
    const provider = providers.get(full.provider);
    const model = catalog[full.provider]?.models[full.model];
    return provider && model
      ? entryHtml({ summary: full, provider, model, today, cache_ages_s: buildMeta.cache_ages_s, usedBy: { reading, pi: piPairs.get(full.ref) ?? [], withheld: withheld.get(full.ref) ?? [] } })
      : null;
  };
  // Same main content and converter as pageMarkdown in src/core/pages.ts. Exclude the folded raw entry.
  const markdown = (summary: PageSummary, reading: Reading, html = page(summary, reading)): string | null =>
    html && htmlToMarkdown(html, { base: SITE + entryHref(summary.ref), omit: (title) => title === "Show the full entry as published" });
  return {
    dataset_version: v3Meta.dataset_version,
    generated_at: v3Meta.generated_at,
    summaries,
    readings,
    catalog,
    options: { generatedAt: v3Meta.generated_at, ...pageTables(catalog, v3Meta.generated_at, v3Meta.dataset_version), withheld, page, markdown },
  };
}
