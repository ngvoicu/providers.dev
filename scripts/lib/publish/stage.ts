// Staged output writing, verification, and atomic publication directory replacement.
// Reports and snapshots are written to a staging directory only after all facts are validated,
// verified on disk, and swapped into data/published/ only when every step succeeds.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { BUNDLE_FILES, bundleParts } from "../../../src/core/bundle.ts";
import { shardsOf, type Index } from "../../../src/core/entries.ts";
import type { PromotionNote } from "../../../src/core/introductory.ts";
import type { Listing } from "../../../src/core/listings.ts";
import type { LitellmPhase0Plan } from "../../../src/core/litellm.ts";
import type { PiProvider } from "../../../src/core/pi-providers.ts";
import { facets, listCorrections, listEvaluations } from "../../../src/core/resources.ts";
import type { Catalog, IntroductoryFold, Issue, Meta, ObservedFile, UpstreamCatalog } from "../../../src/core/schema.ts";
import type { RequestFactsJSON } from "../../../src/core/v3/contract.ts";
import type { LitellmSourceHealth } from "../../../src/core/v3/meta.ts";
import { WORKDAY_FILES, type WorkdayPublication } from "../../../src/core/workday.ts";
import { bundleDir } from "../bundle-files.ts";
import { fenced } from "../fenced.ts";
import { swapDir } from "../files.ts";
import { writeV3Snapshot } from "../publish-v3.ts";

const compact = (value: unknown): string => JSON.stringify(value);

export type StagePublishResult =
  | { ok: true; meta: Meta }
  | { ok: false; errors: string[] };

/**
 * Write build-only private reports beside the published data (never under site/: never staged, served or part of the
 * API). Pi's report goes through the guard before meta.json is assembled so a write failure is recorded as a warning
 * while the dataset still publishes as usual.
 */
function writePrivateReports(
  nextDir: string,
  piReport: string | null,
  litellmPlan: LitellmPhase0Plan | undefined,
  issues: Issue[],
): void {
  if (piReport !== null) {
    const written = fenced(() => {
      mkdirSync(nextDir, { recursive: true });
      try {
        writeFileSync(join(nextDir, "pi-report.json"), piReport);
      } catch (error) {
        rmSync(join(nextDir, "pi-report.json"), { force: true });
        throw error;
      }
      return true as const;
    }, z.literal(true));
    if (!written.ok) {
      issues.push({ level: "warning", code: "pi-snapshot-unreadable", target: "data/published/pi-report.json", message: `Pi's report could not be written (${written.why}). The dataset is published with Pi's data as usual; only data/published/pi-report.json is missing.` });
    }
  }
  if (litellmPlan) {
    mkdirSync(nextDir, { recursive: true });
    writeFileSync(join(nextDir, "litellm-report.json"), `${JSON.stringify(litellmPlan.report, null, 1)}\n`);
  }
}

/**
 * The publication's files. site/ is what the build places in dist/ (scripts/lib/build-pages.ts), but for the raw copies
 * of what is stored as gzip and the meta, which the Worker has from its bundle; bundle/ is the Worker's own
 * (src/core/bundle.ts). No file of site/ names the publication (its time, or anything else that changes when the data
 * does not): the Worker writes the envelope `{ meta, data }` around a stored list or listing, the head of an export,
 * /data/meta.json and /data/NOTICE.txt (src/core/api.ts). Two builds of the same data give the same files.
 */
function writeSnapshot(dir: string, catalog: Catalog, index: Index, meta: Meta, listings: Listing[], workday: WorkdayPublication, rootDir: string): void {
  const site = join(dir, "site");
  const data = join(site, "data");
  mkdirSync(data, { recursive: true });

  // Not placed: the export and the index in full, and the meta, for the scripts and the tests that read them.
  writeFileSync(join(site, "api.json"), compact(catalog));
  writeFileSync(join(data, "index.json"), compact(index));
  writeFileSync(join(data, "meta.json"), compact(meta));
  // Every evaluation with the entry it was made on: what build-time pages and checks answer from.
  writeFileSync(join(data, "evaluations.json"), compact(listEvaluations(catalog, index)));
  writeFileSync(join(data, "corrections.json"), compact(listCorrections(catalog, index)));
  // What every page reads during static site build.
  writeFileSync(join(data, "facets.json"), compact(facets(index)));
  // The listings: every one without its models in one file, and each one in full in a file of its own, so that no
  // answer reads more than the listings it gives (all of them in full are some 10 MB).
  writeFileSync(join(data, "listings.json"), compact(listings.map((listing) => ({ ...listing, models: null }))));
  mkdirSync(join(data, "listings"), { recursive: true });
  for (const listing of listings) writeFileSync(join(data, "listings", `${listing.provider}.json`), compact(listing));
  // The working-day benchmark: the benchmark, written also with no run (every list empty), each run and each scenario
  // in a file of its own, placed under dist/data/benchmarks/ and read by build-time pages.
  mkdirSync(join(site, "data", "benchmarks", "working-day", "runs"), { recursive: true });
  mkdirSync(join(site, "data", "benchmarks", "working-day", "scenarios"), { recursive: true });
  writeFileSync(join(site, WORKDAY_FILES.benchmark), compact(workday.benchmark));
  for (const run of workday.runs) writeFileSync(join(site, WORKDAY_FILES.run(run.id)), compact(run));
  for (const scenario of workday.scenarios) writeFileSync(join(site, WORKDAY_FILES.scenario(scenario.version)), compact(scenario));
  mkdirSync(join(data, "provider-models"), { recursive: true });
  for (const [id, provider] of Object.entries(catalog)) {
    // The provider's entries in full, alone: read by drift checks and build-time snapshot tests.
    writeFileSync(join(data, "provider-models", `${id}.json`), compact(provider.models));
    // Its entries in shards of at most SHARD_SIZE entries or SHARD_BYTES, as each summary's `shard` names them.
    const models = Object.entries(provider.models);
    const shards = shardsOf(models);
    mkdirSync(join(data, "entries", id), { recursive: true });
    for (let start = 0; start < models.length;) {
      let end = start;
      while (end < models.length && shards[end] === shards[start]) end += 1;
      writeFileSync(join(data, "entries", id, `${shards[start]}.json`), compact(Object.fromEntries(models.slice(start, end))));
      start = end;
    }
  }

  writeFileSync(join(data, "LICENSE-models.dev.txt"), readFileSync(join(rootDir, "LICENSES", "models.dev-MIT.txt"), "utf8"));
  writeFileSync(join(data, "LICENSE-pi.txt"), readFileSync(join(rootDir, "LICENSES", "pi-MIT.txt"), "utf8"));

  // The Worker's bundle: the index and the meta, in the parts it imports.
  const parts = bundleParts(index, meta);
  mkdirSync(bundleDir(dir), { recursive: true });
  for (const [part, name] of Object.entries(BUNDLE_FILES)) writeFileSync(join(bundleDir(dir), name), parts[part as keyof typeof parts]);
}

/** Read the snapshot back the way a client would: every entry of the index must be found in its file. */
function verifySnapshot(dir: string, index: Index): void {
  const site = join(dir, "site");
  const exported = JSON.parse(readFileSync(join(site, "api.json"), "utf8")) as Catalog;
  const shards = new Map<string, Record<string, unknown>>();
  for (const entry of index.entries) {
    const key = `${entry.provider}/${entry.shard}`;
    let shard = shards.get(key);
    if (!shard) {
      shard = JSON.parse(readFileSync(join(site, "data", "entries", entry.provider, `${entry.shard}.json`), "utf8")) as Record<string, unknown>;
      shards.set(key, shard);
    }
    if (!shard[entry.model] || !exported[entry.provider]?.models[entry.model]) {
      throw new Error(`entry ${entry.ref} is in the index but not in the written files`);
    }
  }
}

export function stageAndPublishSnapshot(params: {
  dataDir: string;
  rootDir: string;
  v3?: boolean;
  catalog: Catalog;
  index: Index;
  buildMeta: (issues: Issue[]) => Meta;
  issues: Issue[];
  listings: Listing[];
  piProviderList: PiProvider[];
  workday: WorkdayPublication;
  upstreamCatalog: UpstreamCatalog;
  requestBlocks: ReadonlyMap<string, Record<string, RequestFactsJSON>>;
  promotionNotes?: readonly PromotionNote[];
  observed?: ObservedFile;
  introductoryFolds?: readonly IntroductoryFold[];
  promotionalRefs: ReadonlySet<string>;
  piReport: string | null;
  litellmPlan?: LitellmPhase0Plan;
  litellmEffort: ReadonlyMap<string, string>;
  litellmHealth: LitellmSourceHealth;
  apiKeyHosts: ReadonlyMap<string, readonly string[]>;
}): StagePublishResult {
  const {
    dataDir,
    rootDir,
    v3,
    catalog,
    index,
    buildMeta,
    issues,
    listings,
    piProviderList,
    workday,
    upstreamCatalog,
    requestBlocks,
    promotionNotes,
    observed,
    introductoryFolds,
    promotionalRefs,
    piReport,
    litellmPlan,
    litellmEffort,
    litellmHealth,
    apiKeyHosts,
  } = params;

  const next = `${join(dataDir, "published")}.tmp-${process.pid}`;
  rmSync(next, { recursive: true, force: true });
  let meta: Meta;
  try {
    writePrivateReports(next, piReport, litellmPlan, issues);
    meta = buildMeta(issues);
    writeSnapshot(next, catalog, index, meta, listings, workday, rootDir);
    verifySnapshot(next, index);
    const replacedBy = new Map((observed?.cache ?? []).flatMap((run) => (typeof run.replaced_by === "string" && run.replaced_by.length > 0 ? [[run.id, run.replaced_by] as const] : [])));
    if (v3) {
      writeV3Snapshot(
        join(next, "v3"),
        catalog,
        index,
        meta,
        listings,
        piProviderList,
        upstreamCatalog,
        requestBlocks,
        promotionNotes,
        replacedBy,
        introductoryFolds,
        promotionalRefs,
        litellmEffort,
        litellmHealth,
        litellmPlan?.approvedSources,
        apiKeyHosts,
      );
    }
    const examples = join(dataDir, "examples/examples.json");
    if (v3 && existsSync(examples)) copyFileSync(examples, join(next, "v3/examples.json"));
  } catch (error) {
    rmSync(next, { recursive: true, force: true });
    return { ok: false, errors: [`Writing the snapshot failed: ${error instanceof Error ? error.message : String(error)}`] };
  }
  swapDir(next, join(dataDir, "published"));
  return { ok: true, meta };
}
