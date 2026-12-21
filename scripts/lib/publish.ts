// The data build: read the three kinds of input, resolve them, check the result, and publish it in one step.
// data/published/ is replaced only when everything succeeded; otherwise the last good publication stays.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { blockPairs } from "../../src/core/pi-providers.ts";
import type { Issue, Meta } from "../../src/core/schema.ts";
import { readJsonIfExists } from "./files.ts";
import { piOfBuild, type PiOfBuild } from "./pi-fence.ts";
import type { SyncStatus } from "./sync.ts";
import { applyLitellmCatalog, applyPiToCatalog, assembleFacts, resolveBaselineCatalog } from "./publish/assemble.ts";
import { loadPublishInputs } from "./publish/inputs.ts";
import { buildPublishedMeta, buildVersionedIndex } from "./publish/metadata.ts";
import { stageAndPublishSnapshot } from "./publish/stage.ts";

export { STALE_AFTER_DAYS, buildDatasetFacts, datasetVersionOf, type DatasetFacts, type DatasetFactsInput } from "./publish/metadata.ts";

export interface PublishOptions {
  dataDir: string;
  /** The folder holding LICENSES/models.dev-MIT.txt. */
  rootDir: string;
  now?: () => Date;
  v3?: boolean;
  log?: (line: string) => void;
}

export interface PublishReport {
  ok: boolean;
  errors: string[];
  issues: Issue[];
  meta?: Meta;
  /** What became of pi's part (scripts/lib/pi-fence.ts). Absent on every return before it was looked at. */
  pi?: PiOfBuild["state"];
}

export function publish(input: PublishOptions): PublishReport {
  const options = { now: () => new Date(), ...input };
  const { dataDir } = options;

  const loaded = loadPublishInputs(dataDir, { ...(options.v3 !== undefined ? { v3: options.v3 } : {}) });
  if (!loaded.ok) return { ok: false, errors: loaded.errors, issues: [] };
  const { inputs } = loaded;

  const baseline = resolveBaselineCatalog(inputs);
  if (!baseline.ok) return { ok: false, errors: baseline.errors, issues: baseline.issues };
  const { resolved } = baseline;
  const { catalog, exclusions, before, ruledOut, promotionalRefs } = resolved;

  const status = readJsonIfExists<Partial<SyncStatus>>(join(dataDir, "sync-status.json"));
  // pi's part, behind the fence: checked, plain data, or nothing and a warning that says why.
  // The Pi import pairs each Pi provider through the lines of data/authored/pi-providers.yaml, the Pi routes' own.
  const pairs = blockPairs({ file: inputs.piProvidersFile, catalog: new Set(Object.keys(catalog)) });
  const pi = piOfBuild({ dataDir, status, pairs, catalog, before, ruledOut });
  applyPiToCatalog(catalog, pi);

  const litellm = applyLitellmCatalog(dataDir, status, catalog);
  const assembled = assembleFacts({ dataDir, inputs, resolved, status, pi, litellm });
  if (!assembled.ok) return { ok: false, errors: assembled.errors, issues: assembled.issues, pi: pi.state };
  const { facts } = assembled;

  const generatedAt = options.now().toISOString();
  const { datasetVersion, index, pageTakenIssues } = buildVersionedIndex({
    catalog,
    exclusions,
    listings: facts.listings,
    requestBlocks: facts.requestBlocks,
    litellmEffort: litellm.effort,
    apiKeyHosts: facts.apiKeyHosts,
    pi,
    generatedAt,
    upstreamFetchedAt: inputs.upstream.meta.fetched_at,
  });
  const issues = [...facts.issues, ...pageTakenIssues];

  const staged = stageAndPublishSnapshot({
    dataDir,
    rootDir: options.rootDir,
    ...(options.v3 !== undefined ? { v3: options.v3 } : {}),
    catalog,
    index,
    buildMeta: (finalIssues) => buildPublishedMeta({
      dataDir,
      inputs,
      datasetVersion,
      generatedAt,
      index,
      status,
      exclusions,
      issues: finalIssues,
      pi,
      listings: facts.listings,
      listedSync: facts.listedSync,
    }),
    issues,
    listings: facts.listings,
    piProviderList: facts.piProviderList,
    workday: facts.workday,
    upstreamCatalog: inputs.upstream.catalog,
    requestBlocks: facts.requestBlocks,
    ...(inputs.promotionNotes ? { promotionNotes: inputs.promotionNotes } : {}),
    ...(inputs.observed ? { observed: inputs.observed } : {}),
    ...(inputs.introductory ? { introductoryFolds: inputs.introductory.folds } : {}),
    promotionalRefs,
    piReport: pi.report,
    ...(litellm.plan ? { litellmPlan: litellm.plan } : {}),
    litellmEffort: litellm.effort,
    litellmHealth: litellm.health,
    apiKeyHosts: facts.apiKeyHosts,
  });
  if (!staged.ok) return { ok: false, errors: staged.errors, issues, pi: pi.state };
  return { ok: true, errors: [], issues, meta: staged.meta, pi: pi.state };
}

/**
 * The step outputs of the build step of the Publish workflow, appended to the file GitHub names in GITHUB_OUTPUT:
 * `pi=<published|published_without_blocks|none|turned_away>`, no line where the report has no `pi` (the build ended
 * before pi was looked at); and `pi_unmatched=true` where Pi's catalog has a provider data/authored/pi-providers.yaml
 * has no line for (pi-provider-unreviewed), which the workflow turns into a warning. Nothing of Pi's is written.
 */
export function writeBuildOutputs(report: PublishReport, path: string): void {
  if (report.pi === undefined) return;
  appendFileSync(path, `pi=${report.pi}\n`);
  if (report.issues.some((issue) => issue.code === "pi-provider-unreviewed")) appendFileSync(path, "pi_unmatched=true\n");
}
