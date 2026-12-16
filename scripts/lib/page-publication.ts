// A built publication as its entry pages read it, for the Page-API checks (scripts/lib/page-api-parity.ts): the
// summaries the pages print (the bundle), the readings of /api/v3/readings, the entries the pages are made from
// (under site/data/entries), what each of them compiles to, and each entry page as the build
// renders it (src/core/render/entry.ts), with its section Used by over a given reading.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BUNDLE_FILES, fromBundle, summariesOf } from "../../src/core/bundle.ts";
import type { ProviderSummary, Summary } from "../../src/core/entries.ts";
import { entryHref } from "../../src/core/format.ts";
import { htmlToMarkdown } from "../../src/core/markdown.ts";
import { SITE } from "../../src/core/site.ts";
import type { JsonObject } from "../../src/core/merge.ts";
import { entryHtml } from "../../src/core/render/entry.ts";
import type { Catalog } from "../../src/core/schema.ts";
import type { Meta, ProviderReadingsJSON, ReadingJSON } from "../../src/core/v3/contract.ts";
import type { WithheldJSON } from "../../src/core/v3/internal-contract.ts";
import { derivePiPairs } from "../../src/core/v3/projection.ts";
import { readBundle } from "./bundle-files.ts";
import type { ParityOptions, PageSummary } from "./page-api-parity.ts";
import { pageTables } from "./price-parity.ts";
import type { z } from "zod";

type Reading = ReadingJSON;

export interface PagePublication {
  /** The publication's dataset and time, as /api/v3/meta says them. */
  dataset_version: string;
  generated_at: string;
  summaries: Map<string, Summary>;
  readings: ProviderReadingsJSON[];
  /** The entries the pages are made from, by provider. */
  catalog: Record<string, { models: Record<string, JsonObject> }>;
  /** The price compared rate by rate: the publication time, what each entry compiles to, and each entry page. */
  options: Required<ParityOptions>;
}

/** Whether `published` holds what the entry pages are made from: the bundle, the v3 readings and the entries. */
export const isPagePublication = (published: string): boolean =>
  ["bundle", ...Object.values(BUNDLE_FILES).map((name) => join("bundle", name)), join("v3", "readings"), join("v3", "meta.json"), join("site", "data", "entries"), join("site", "data", "index.json")].every((part) => existsSync(join(published, part)));

/** A built publication (`data/published`, or a fixture's) as its entry pages read it. */
export function readPagePublication(published: string): PagePublication {
  const summaries = new Map(summariesOf(fromBundle(readBundle(published))).map((summary) => [summary.ref, summary]));
  const dir = join(published, "v3", "readings");
  const readings = readdirSync(dir).sort().map((file) => (JSON.parse(readFileSync(join(dir, file), "utf8")) as { data: ProviderReadingsJSON }).data);
  const v3Meta = JSON.parse(readFileSync(join(published, "v3", "meta.json"), "utf8")) as z.infer<typeof Meta>;
  const siteMetaPath = join(published, "site", "data", "meta.json");
  const siteMeta = existsSync(siteMetaPath)
    ? (JSON.parse(readFileSync(siteMetaPath, "utf8")) as { stale_after_days?: number; cache_ages_s?: number[] })
    : {};
  const staleAfterDays = siteMeta.stale_after_days ?? 90;
  const cacheAgesS = siteMeta.cache_ages_s ?? [];
  const withheldPath = join(published, "v3", "withheld.json");
  const withheldRaw = existsSync(withheldPath)
    ? (JSON.parse(readFileSync(withheldPath, "utf8")) as Record<string, WithheldJSON[]>)
    : {};
  const withheld = new Map<string, readonly WithheldJSON[]>(Object.entries(withheldRaw));
  const piPairs = derivePiPairs(readings, v3Meta.directory.pi_routes);
  const site = join(published, "site", "data");
  const catalog: PagePublication["catalog"] = {};
  for (const provider of readdirSync(join(site, "entries")).sort()) {
    const models: Record<string, JsonObject> = {};
    for (const file of readdirSync(join(site, "entries", provider)).sort((a, b) => parseInt(a) - parseInt(b))) Object.assign(models, JSON.parse(readFileSync(join(site, "entries", provider, file), "utf8")));
    catalog[provider] = { models };
  }
  const providers = new Map((JSON.parse(readFileSync(join(site, "index.json"), "utf8")) as { providers: ProviderSummary[] }).providers.map((provider) => [provider.id, provider]));
  // The page as the build makes it on the day of the publication: its dated prices read at the publication time.
  const today = { date: new Date(`${v3Meta.generated_at.slice(0, 10)}T00:00:00Z`), generated_at: v3Meta.generated_at, stale_after_days: staleAfterDays };
  const page = (summary: PageSummary, reading: Reading): string | null => {
    const full = summary as Summary;
    const provider = providers.get(full.provider);
    const model = catalog[full.provider]?.models[full.model];
    return provider && model
      ? entryHtml({ summary: full, provider, model, today, cache_ages_s: cacheAgesS, usedBy: { reading, pi: piPairs.get(full.ref) ?? [], withheld: withheld.get(full.ref) ?? [] } })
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
    options: { generatedAt: v3Meta.generated_at, ...pageTables(catalog as unknown as Catalog, v3Meta.generated_at, v3Meta.dataset_version), withheld, page, markdown },
  };
}
