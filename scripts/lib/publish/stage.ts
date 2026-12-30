// Staged output writing, verification, and atomic publication directory replacement.
// Reports and snapshots are written to a staging directory only after all facts are validated,
// verified on disk, and swapped into data/published/ only when every step succeeds.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { Index } from "../../../src/core/entries.ts";
import type { PromotionNote } from "../../../src/core/introductory.ts";
import type { Listing } from "../../../src/core/listings.ts";
import type { PiModelRoute } from "../../../src/core/pi.ts";
import type { PiProvider } from "../../../src/core/pi-providers.ts";
import type { Catalog, IntroductoryFold, Issue, Meta, ObservedFile, UpstreamCatalog } from "../../../src/core/schema.ts";
import type { RequestFactsJSON } from "../../../src/core/v3/contract.ts";
import { WORKDAY_FILES, type WorkdayPublication } from "../../../src/core/workday.ts";
import { fenced } from "../fenced.ts";
import { swapDir } from "../files.ts";
import { assetRoot, BUILD_FILES, buildRoot } from "../publication.ts";
import { writeV3Snapshot } from "../publish-v3.ts";
import { verifyPublication } from "./verify.ts";

const compact = (value: unknown): string => JSON.stringify(value);

export type StagePublishResult =
  | { ok: true; meta: Meta }
  | { ok: false; errors: string[] };

/**
 * Write build-only private reports beside the published data (never under assets/: never placed, served or part of the
 * API). Pi's report goes through the guard before meta.json is assembled so a write failure is recorded as a warning
 * while the dataset still publishes as usual.
 */
function writePrivateReports(
  nextDir: string,
  piReport: string | null,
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
}

/** The build's own files, each in one piece (BUILD_FILES of scripts/lib/publication.ts). No step serves or places them. */
function writeBuildFiles(dir: string, files: Record<keyof typeof BUILD_FILES, unknown>): void {
  mkdirSync(buildRoot(dir), { recursive: true });
  for (const [name, file] of Object.entries(BUILD_FILES)) writeFileSync(join(dir, file), compact(files[name as keyof typeof BUILD_FILES]));
}

/**
 * The files the site serves as they are, at their own addresses: the licences and the working-day benchmark, which is
 * written also with no run (every list empty), with each run and each scenario in a file of its own. None names the
 * publication: two builds of the same data give the same files. scripts/lib/build-pages.ts places them in dist/.
 */
function writeAssets(dir: string, workday: WorkdayPublication, rootDir: string): void {
  const write = (path: string, content: string): void => {
    const file = join(assetRoot(dir), path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  write("data/LICENSE-models.dev.txt", readFileSync(join(rootDir, "LICENSES", "models.dev-MIT.txt"), "utf8"));
  write("data/LICENSE-pi.txt", readFileSync(join(rootDir, "LICENSES", "pi-MIT.txt"), "utf8"));
  write(WORKDAY_FILES.benchmark, compact(workday.benchmark));
  for (const run of workday.runs) write(WORKDAY_FILES.run(run.id), compact(run));
  for (const scenario of workday.scenarios) write(WORKDAY_FILES.scenario(scenario.version), compact(scenario));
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
  piModelRoutes: readonly PiModelRoute[];
  workday: WorkdayPublication;
  upstreamCatalog: UpstreamCatalog;
  requestBlocks: ReadonlyMap<string, Record<string, RequestFactsJSON>>;
  promotionNotes?: readonly PromotionNote[];
  observed?: ObservedFile;
  introductoryFolds?: readonly IntroductoryFold[];
  promotionalRefs: ReadonlySet<string>;
  piReport: string | null;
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
    piModelRoutes,
    workday,
    upstreamCatalog,
    requestBlocks,
    promotionNotes,
    observed,
    introductoryFolds,
    promotionalRefs,
    piReport,
    apiKeyHosts,
  } = params;

  const next = `${join(dataDir, "published")}.tmp-${process.pid}`;
  rmSync(next, { recursive: true, force: true });
  let meta: Meta;
  try {
    writePrivateReports(next, piReport, issues);
    meta = buildMeta(issues);
    const replacedBy = new Map((observed?.cache ?? []).flatMap((run) => (typeof run.replaced_by === "string" && run.replaced_by.length > 0 ? [[run.id, run.replaced_by] as const] : [])));
    if (v3) {
      const cacheManagement = writeV3Snapshot(
        join(next, "v3"),
        catalog,
        index,
        meta,
        listings,
        piProviderList,
        piModelRoutes,
        upstreamCatalog,
        requestBlocks,
        promotionNotes,
        replacedBy,
        introductoryFolds,
        promotionalRefs,
        apiKeyHosts,
      );
      for (const summary of index.entries) summary.cache_management = cacheManagement.get(summary.ref)!;
    }
    writeBuildFiles(next, { catalog, index, meta, listings });
    writeAssets(next, workday, rootDir);
    verifyPublication(next, v3 === true);
    const examples = join(dataDir, "examples/examples.json");
    if (v3 && existsSync(examples)) copyFileSync(examples, join(next, "v3/examples.json"));
  } catch (error) {
    rmSync(next, { recursive: true, force: true });
    return { ok: false, errors: [`Writing the snapshot failed: ${error instanceof Error ? error.message : String(error)}`] };
  }
  swapDir(next, join(dataDir, "published"));
  return { ok: true, meta };
}
