// Offline Node loader for a locally built publication (`data/published`, or `data/published/v3`).
// Build-time / CLI / test helper only: never sends network requests and never imported by `worker/`.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DevinPageCheckSnapshot } from "../../src/core/devin-check.ts";
import type { PromotionNote } from "../../src/core/introductory.ts";
import type { Listing } from "../../src/core/listings.ts";
import { ext, type Catalog, type Meta as PublishedMeta } from "../../src/core/schema.ts";
import { Examples, Meta } from "../../src/core/v3/contract.ts";
import { entryBuilder, evaluationsOf, evidenceOf, matchingListing } from "../../src/core/v3/entries.ts";
import { groupOffers } from "../../src/core/v3/readings.ts";
import type { ExpandedEntry, ProofDataset, ProofMeta } from "../../src/core/v3/proof-report.ts";
import type { V3Index } from "../../src/core/v3/worker-index.ts";
import { loadDevinPageCheck } from "./devin-check.ts";
import { readJsonIfExists } from "./files.ts";
import { loadCacheReasons } from "./proof-cache.ts";
import { REPLACED_BY_FILE } from "./publish-v3.ts";

function resolvePublishedRoot(dir: string): { root: string; v3Dir: string } {
  const full = resolve(dir);
  if (existsSync(join(full, "site", "api.json")) && existsSync(join(full, "v3", "meta.json"))) {
    return { root: full, v3Dir: join(full, "v3") };
  }
  const parent = resolve(full, "..");
  if (existsSync(join(parent, "site", "api.json")) && existsSync(join(full, "meta.json"))) {
    return { root: parent, v3Dir: full };
  }
  throw new Error(`No built publication found at ${full} (expected site/api.json and v3/meta.json). Run \`npm run data\` first.`);
}

/**
 * Load a built publication (`data/published` or `data/published/v3`) into the pure `ProofDataset` structure
 * directly from build artifacts (`site/api.json`, `site/data/meta.json`, `site/data/listings/`, and `v3/`).
 * Optionally restrict provider loading via `providers` (defaults to every catalog provider present). A caller that has
 * this publication's `catalog` or `v3Index` parsed already gives it, so that the build never holds two of them.
 */
export function loadProofDataset(
  publishedDir: string,
  options: { providers?: readonly string[]; devinCheck?: DevinPageCheckSnapshot | null; catalog?: Catalog; v3Index?: V3Index } = {},
): ProofDataset {
  const { root, v3Dir } = resolvePublishedRoot(publishedDir);
  const siteDir = join(root, "site");

  const v3Meta = Meta.parse(JSON.parse(readFileSync(join(v3Dir, "meta.json"), "utf8")));
  const publishedMeta = JSON.parse(readFileSync(join(siteDir, "data", "meta.json"), "utf8")) as PublishedMeta;
  const catalog = options.catalog ?? (JSON.parse(readFileSync(join(siteDir, "api.json"), "utf8")) as Catalog);

  const meta: ProofMeta = {
    contract_version: v3Meta.contract_version,
    dataset_version: v3Meta.dataset_version,
    generated_at: v3Meta.generated_at,
    stale_after_days: publishedMeta.stale_after_days,
    provider_docs: publishedMeta.provider_docs,
    issues: publishedMeta.issues,
  };

  const v3Index = options.v3Index ?? readJsonIfExists<V3Index>(join(v3Dir, "index.json"));
  const summaryByRef = new Map((v3Index?.entries ?? []).map((item) => [`${item.provider}/${item.model}`, item]));

  const promotionNotes = readJsonIfExists<PromotionNote[]>(join(v3Dir, "promotion-notes.json")) ?? [];
  const cacheReasons = loadCacheReasons(v3Dir);
  const replacedByRaw = readJsonIfExists<Record<string, string>>(join(v3Dir, REPLACED_BY_FILE)) ?? {};
  const replacedBy = new Map(Object.entries(replacedByRaw));

  const availableProviders = Object.keys(catalog).sort();
  const targetProviders = options.providers
    ? [...new Set(options.providers)].filter((p) => Object.hasOwn(catalog, p)).sort()
    : availableProviders;

  const snapshot = {
    contract_version: 3 as const,
    dataset_version: v3Meta.dataset_version,
    generated_at: v3Meta.generated_at,
  };
  const buildEntry = entryBuilder(catalog, snapshot);

  const entries = new Map<string, ExpandedEntry>();
  const listings = new Map<string, Listing>();
  for (const provider of targetProviders) {
    const listing = readJsonIfExists<Listing>(join(siteDir, "data", "listings", `${provider}.json`)) ?? null;
    if (listing) listings.set(provider, listing);
    const models = Object.values(catalog[provider]!.models);
    const offers = groupOffers(provider, new Set(models.map(({ id }) => id)), listing ?? undefined);
    for (const model of models) {
      const ref = `${provider}/${model.id}`;
      const { data, raw } = buildEntry({
        provider,
        model,
        listing: matchingListing(offers.get(model.id) ?? [], provider, model.id),
      });
      // Reuse exact upstream/introductory conflict and drift flags computed during publish().
      const summary = summaryByRef.get(ref);
      const entry = summary
        ? { ...data, source_conflicts: summary.source_conflicts, client_drift: summary.client_drift }
        : data;
      const extension = ext(model);
      entries.set(ref, {
        entry,
        cache_reasons: cacheReasons[ref],
        evidence: evidenceOf(extension, raw, snapshot.generated_at, promotionNotes),
        evaluations: evaluationsOf(extension, replacedBy),
      });
    }
  }

  const examplesPath = join(v3Dir, "examples.json");
  let examples: ProofDataset["examples"];
  if (existsSync(examplesPath)) {
    const bytes = readFileSync(examplesPath);
    const parsed = Examples.parse(JSON.parse(bytes.toString("utf8")));
    examples = {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      case_count: parsed.cases.length,
    };
  }

  const devinCheck = options.devinCheck !== undefined ? options.devinCheck : loadDevinPageCheck(resolve(root, ".."));
  return {
    meta,
    entries,
    providers: v3Meta.providers,
    listings,
    ...(examples ? { examples } : {}),
    ...(devinCheck ? { devin_check: devinCheck } : {}),
  };
}
