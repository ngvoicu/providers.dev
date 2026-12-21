// The data build: read the three kinds of input, resolve them, check the result, and publish it in one step.
// data/published/ is replaced only when everything succeeded; otherwise the last good publication stays.
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { z, type ZodType } from "zod";
import { CACHE_AGES_S } from "../../src/core/cache.ts";
import { ChangedLedger } from "../../src/core/changed.ts";
import { sitePages, takenIssues } from "../../src/core/site-files.ts";
import { buildIndex, shardsOf, type Index } from "../../src/core/entries.ts";
import { EXPORTS } from "../../src/core/api.ts";
import { BUNDLE_FILES, bundleParts } from "../../src/core/bundle.ts";
import { openapi } from "../../src/core/openapi.ts";
import { facets, listCorrections, listEvaluations } from "../../src/core/resources.ts";
import { resolve } from "../../src/core/resolve.ts";
import { layPi, mirror } from "../../src/core/safe.ts";
import { layCounted } from "../../src/core/reference.ts";
import {
  AccessRules,
  ApiKeyHostsFile,
  AuthoredListing,
  NoReference,
  AuthoredProvider,
  CatalogRules,
  IntroductoryPrices,
  ext,
  ListedFile,
  ListedSyncRecord,
  OTHER_CLIENT,
  MeasurementLabels,
  ObservedFile,
  OverrideFile,
  PiProvidersFile,
  RequestApisFile,
  RetiredObservations,
  RouteMap,
  UPSTREAM_SCHEMA,
  type Catalog,
  type Exclusion,
  type Issue,
  type Meta,
  type PublishedModel,
  type SourceMeta,
} from "../../src/core/schema.ts";
import { bundleDir, storedExport } from "./bundle-files.ts";
import type { ExportFrame } from "../../src/core/gzip-export.ts";
import { readJsonIfExists, sha256, swapDir } from "./files.ts";
import { fenced } from "./fenced.ts";
import { isLitellmReason, storedLitellm } from "./litellm-sync.ts";
import { piOfBuild, type PiOfBuild } from "./pi-fence.ts";
import { applyLitellmCatalogFills, matchLitellmSnapshot, planLitellmPhase0, type LitellmPhase0Plan } from "../../src/core/litellm.ts";
import type { LitellmSourceHealth } from "../../src/core/v3/meta.ts";
import { isListedReason, isWorkdayReason, LISTED_URL, loadUpstream, type SyncStatus } from "./sync.ts";
import { WORKDAY_FILES, WorkdayFile, workdayProblems, workdayPublication, type WorkdayPublication } from "../../src/core/workday.ts";
import { buildListings, type Listing } from "../../src/core/listings.ts";
import { blockPairs, piProviders, type PiProvider } from "../../src/core/pi-providers.ts";
import { readingsOf } from "../../src/core/readings.ts";
import { PromotionNotes } from "../../src/core/introductory.ts";
import { writeV3Snapshot } from "./publish-v3.ts";
import { resolveApiKeyHosts } from "../../src/core/v3/api-key-hosts.ts";
import type { RequestFactsJSON } from "../../src/core/v3/contract.ts";
import { requestBlocks } from "../../src/core/v3/request.ts";
import { docsMeta, parseDocsYaml, ProviderDocsFile, type ProviderDocsCheckFile } from "../../src/core/provider-docs.ts";
import { isDocsReason, loadProviderDocsCheck } from "./provider-docs-check.ts";

/**
 * providers.dev evidence (a correction, an evaluation, a measured lifetime) whose date is more than this many days before
 * today is shown as stale. Set here once and published as `stale_after_days` of /api/v1/meta: pages read it from there.
 */
export const STALE_AFTER_DAYS = 90;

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

function loadYamlDir<T>(dir: string, schema: ZodType<T>, errors: string[], idOf: (value: T) => string): T[] {
  if (!existsSync(dir)) return [];
  const out: T[] = [];
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith(".yaml")) continue;
    const loaded = loadYaml(join(dir, file), schema, errors);
    if (!loaded) continue;
    const expected = file.replace(/\.yaml$/, "");
    if (idOf(loaded) !== expected) errors.push(`${join(dir, file)}: the file name must be the provider id (${idOf(loaded)}.yaml).`);
    else out.push(loaded);
  }
  return out;
}

function loadYaml<T>(path: string, schema: ZodType<T>, errors: string[], parse: (text: string) => unknown = parseYaml): T | undefined {
  let raw: unknown;
  try {
    raw = parse(readFileSync(path, "utf8"));
  } catch (error) {
    errors.push(`${path}: not valid YAML (${error instanceof Error ? error.message : String(error)})`);
    return undefined;
  }
  const checked = schema.safeParse(raw);
  if (!checked.success) {
    for (const issue of checked.error.issues) errors.push(`${path}: ${issue.path.join(".") || "(file)"}: ${issue.message}`);
    return undefined;
  }
  return checked.data;
}

const compact = (value: unknown): string => JSON.stringify(value);
const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sortedRecord = <T>(entries: Iterable<readonly [string, T]>): Record<string, T> =>
  Object.fromEntries([...entries].sort(([a], [b]) => compareAscii(a, b)));
const isReadonlyMap = <T>(value: ReadonlyMap<string, T> | Readonly<Record<string, T>>): value is ReadonlyMap<string, T> => value instanceof Map;

export interface DatasetFactsInput {
  catalog: Catalog;
  exclusions: readonly Exclusion[];
  providers: Index["providers"];
  entries: Index["entries"];
  listings: readonly Listing[];
  requestBlocks: ReadonlyMap<string, Record<string, RequestFactsJSON>>;
  litellmEffort?: ReadonlyMap<string, string>;
  /** Ordered owner -> API-key hosts mapping; omitted from the facts object when absent or empty. */
  apiKeyHosts?: ReadonlyMap<string, readonly string[]> | Readonly<Record<string, readonly string[]>>;
}

export interface DatasetFacts {
  catalog: Catalog;
  exclusions: readonly Exclusion[];
  providers: Index["providers"];
  entries: Index["entries"];
  listings: readonly Listing[];
  request: Record<string, Record<string, RequestFactsJSON>>;
  litellmEffort?: Record<string, string>;
  apiKeyHosts?: Record<string, string[]>;
}

/**
 * Pure builder of the ordered, versioned dataset facts hashed into `dataset_version`.
 * Preserves exact baseline key order and omits optional maps when empty so hashes without optional facts remain
 * byte-identical, while supporting deterministic host-only versioning when owner-to-host mappings are supplied.
 */
export function buildDatasetFacts(input: DatasetFactsInput): DatasetFacts {
  const request = sortedRecord(input.requestBlocks);
  const litellmEffort = input.litellmEffort ? sortedRecord(input.litellmEffort) : {};
  const hostEntries: Array<[string, string[]]> = [];
  if (input.apiKeyHosts) {
    const rawEntries = isReadonlyMap(input.apiKeyHosts) ? [...input.apiKeyHosts.entries()] : Object.entries(input.apiKeyHosts);
    for (const [owner, hosts] of rawEntries) {
      if (hosts.length === 0) continue;
      hostEntries.push([owner, [...hosts].sort(compareAscii)]);
    }
  }
  const apiKeyHosts = sortedRecord(hostEntries);
  return {
    catalog: input.catalog,
    exclusions: input.exclusions,
    providers: input.providers,
    entries: input.entries,
    listings: input.listings,
    request,
    ...(Object.keys(litellmEffort).length > 0 ? { litellmEffort } : {}),
    ...(Object.keys(apiKeyHosts).length > 0 ? { apiKeyHosts } : {}),
  };
}

/** The 16-hex dataset version hash of the ordered dataset facts. */
export function datasetVersionOf(facts: DatasetFacts): string {
  return sha256(compact(facts)).slice(0, 16);
}

/** pi's project, licence and the copyright line of its LICENSE file (LICENSES/pi-MIT.txt). */
const PI_LICENSE = "Pi (https://github.com/earendil-works/pi), MIT License, Copyright (c) 2025 Mario Zechner";

export function publish(input: PublishOptions): PublishReport {
  const options = { now: () => new Date(), ...input };
  const { dataDir } = options;
  const errors: string[] = [];

  const upstream = loadUpstream(dataDir);
  if (!upstream) {
    return { ok: false, issues: [], errors: [`No upstream snapshot in ${join(dataDir, "upstream")}. Run \`npm run sync\` first.`] };
  }
  const upstreamChangedPath = join(dataDir, "upstream", "changed.json");
  // A present ledger is part of the source snapshot: reject corruption rather than silently dating every entry today.
  const upstreamChanged = existsSync(upstreamChangedPath) ? ChangedLedger.parse(JSON.parse(readFileSync(upstreamChangedPath, "utf8"))) : undefined;

  const authored = join(dataDir, "authored");
  const additions = loadYamlDir(join(authored, "providers"), AuthoredProvider, errors, (value) => value.id);
  const overrides = loadYamlDir(join(authored, "overrides"), OverrideFile, errors, (value) => value.provider);
  // What providers.dev states of a provider's model list (src/core/listings.ts). May be absent.
  const authoredListings = loadYamlDir(join(authored, "listings"), AuthoredListing, errors, (value) => value.provider);
  const access = loadYaml(join(authored, "access.yaml"), AccessRules, errors);
  const routes = loadYaml(join(authored, "routes.yaml"), RouteMap, errors);
  const labelsPath = join(authored, "measurement-labels.yaml");
  const labels = existsSync(labelsPath) ? loadYaml(labelsPath, MeasurementLabels, errors) : undefined;
  const rulesPath = join(authored, "catalog-rules.yaml");
  const catalogRules = existsSync(rulesPath) ? loadYaml(rulesPath, CatalogRules, errors) : undefined;
  // The introductory prices of imported entries that are folded into the price that follows. May be absent.
  const introductoryPath = join(authored, "introductory-prices.yaml");
  const introductory = existsSync(introductoryPath) ? loadYaml(introductoryPath, IntroductoryPrices, errors) : undefined;
  const promotionNotesPath = join(authored, "promotion-notes.yaml");
  const promotionNotes = options.v3 && existsSync(promotionNotesPath) ? loadYaml(promotionNotesPath, PromotionNotes, errors) : undefined;
  // Which providers.dev provider each of Pi's providers is (meta.directory.pi_routes of /api/v3/meta). May be absent.
  const piProvidersPath = join(authored, "pi-providers.yaml");
  const piProvidersFile = existsSync(piProvidersPath) ? loadYaml(piProvidersPath, PiProvidersFile, errors) : undefined;
  // The provider APIs whose request facts the readings publish (src/core/v3/request.ts). May be absent: then none.
  const requestApisPath = join(authored, "request-apis.yaml");
  const requestApis = existsSync(requestApisPath) ? loadYaml(requestApisPath, RequestApisFile, errors) : undefined;
  // Reviewed exact public HTTPS hostnames for generic API-key providers (src/core/v3/api-key-hosts.ts). May be absent.
  const apiKeyHostsPath = join(authored, "api-key-hosts.yaml");
  const apiKeyHostsFile = existsSync(apiKeyHostsPath) ? loadYaml(apiKeyHostsPath, ApiKeyHostsFile, errors) : undefined;
  // Why a subscription entry has no reference price, where the catalog cannot say it (src/core/reference.ts). May be absent.
  const noReferencePath = join(authored, "no-reference.yaml");
  const noReference = existsSync(noReferencePath) ? loadYaml(noReferencePath, NoReference, errors) : undefined;
  // Known delisted catalog targets whose historical measurements remain in observed.json. May be absent.
  const retiredPath = join(authored, "retired-observations.yaml");
  const retiredObservations = existsSync(retiredPath) ? loadYaml(retiredPath, RetiredObservations, errors) : undefined;
  // What the providers' own documentation states, one file per set of pages (src/core/provider-docs.ts). May be absent.
  const docsDir = join(authored, "provider-docs");
  const providerDocs: ProviderDocsFile[] = [];
  for (const file of existsSync(docsDir) ? readdirSync(docsDir).sort() : []) {
    if (!file.endsWith(".yaml")) continue;
    // Its prices are read from their text, never from the float a YAML parser makes of them.
    const loaded = loadYaml(join(docsDir, file), ProviderDocsFile, errors, parseDocsYaml);
    if (!loaded) continue;
    if (loaded.id !== `${file.replace(/\.yaml$/, "")}-docs`) errors.push(`${join(docsDir, file)}: the id must be the file's name followed by -docs (${file.replace(/\.yaml$/, "")}-docs).`);
    else providerDocs.push(loaded);
  }

  const observedPath = join(dataDir, "sources", "observed.json");
  let observed: ObservedFile | undefined;
  if (existsSync(observedPath)) {
    const checked = ObservedFile.safeParse(JSON.parse(readFileSync(observedPath, "utf8")));
    if (checked.success) observed = checked.data;
    else errors.push(`${observedPath}: ${checked.error.issues[0]?.message}`);
  }
  if (errors.length > 0 || !access || !routes) return { ok: false, errors, issues: [] };

  // groundtruth's discovery file, as the sync kept it. It is read before resolve(), which takes each vendor's list of
  // ids to judge the entries providers.dev adds to a subscription (`entryBasis`). A file that does not read is left
  // out with a warning: the listings are then built as if there were none.
  const listedPath = join(dataDir, "sources", "listed.json");
  const listedMeta = readJsonIfExists<SourceMeta>(join(dataDir, "sources", "listed.meta.json"));
  let listed: ListedFile | undefined;
  let listedUnread: Issue | undefined;
  if (existsSync(listedPath)) {
    let checked: ReturnType<typeof ListedFile.safeParse> | undefined;
    try {
      checked = ListedFile.safeParse(JSON.parse(readFileSync(listedPath, "utf8")));
    } catch {
      checked = undefined;
    }
    if (checked?.success) listed = checked.data;
    // A fixed text: nothing of the file reaches /api/v1/meta.
    else listedUnread = { level: "warning", code: "listed-sync-failed", target: "data/sources/listed.json", message: `The stored discovery file does not read (${checked ? "refused by its schema" : "not JSON"}). The listings are built without it.` };
  }


  // Stored live-page check snapshot (`data/sources/provider-docs.json`), if present. The build fetches nothing: a
  // missing file leaves every page `unchecked`, and a corrupt one is left out with a warning (never fails the build).
  const loadedDocsCheck = loadProviderDocsCheck(dataDir);
  const providerDocsCheck: ProviderDocsCheckFile | undefined = "data" in loadedDocsCheck ? loadedDocsCheck.data : undefined;
  const docsCheckUnread: Issue | undefined = "error" in loadedDocsCheck
    ? {
        level: "warning",
        code: "provider-docs-unreadable",
        target: "data/sources/provider-docs.json",
        message: `The stored provider-docs check file does not read (${loadedDocsCheck.error}). All documentation pages fall back to unchecked with their read dates.`,
      }
    : undefined;

  // The dataset, complete without pi: every entry and summary has `pi: null`.
  const { catalog, issues: resolved, exclusions, before, ruledOut, promotionalRefs, documented } = resolve({
    upstream: upstream.catalog,
    additions,
    overrides,
    access,
    routes,
    upstreamDate: upstream.meta.fetched_at.slice(0, 10),
    ...(upstreamChanged ? { upstreamChanged } : {}),
    ...(labels ? { labels } : {}),
    ...(catalogRules ? { catalogRules } : {}),
    ...(introductory ? { introductory } : {}),
    ...(noReference ? { noReference } : {}),
    ...(retiredObservations ? { retiredObservations } : {}),
    providerDocs,
    ...(providerDocsCheck ? { providerDocsCheck } : {}),
    ...(observed ? { observed } : {}),
    ...(listed ? { listed: Object.fromEntries(Object.entries(listed.providers).map(([id, part]) => [id, part.models.map((model) => model.id)])) } : {}),
  });
  // An error or an empty catalog ends the build here, before anything of pi's is touched.
  for (const issue of resolved) if (issue.level === "error") errors.push(`${issue.target}: ${issue.message}`);
  if (errors.length > 0) return { ok: false, errors, issues: resolved };
  if (Object.keys(catalog).length === 0 || Object.values(catalog).every((provider) => Object.keys(provider.models).length === 0)) {
    return { ok: false, errors: ["The resolved catalog is empty."], issues: resolved };
  }

  const status = readJsonIfExists<Partial<SyncStatus>>(join(dataDir, "sync-status.json"));
  // pi's part, behind the fence: checked, plain data, or nothing and a warning that says why.
  // The Pi import pairs each Pi provider through the lines of data/authored/pi-providers.yaml, the Pi routes' own.
  const pairs = blockPairs({ file: piProvidersFile, catalog: new Set(Object.keys(catalog)) });
  const pi = piOfBuild({ dataDir, status, pairs, catalog, before, ruledOut });
  // Each block laid on its entry, and pi's statements over the entry's safe values, by the reference's own code
  // (design/sources-side-by-side.md, section 4): pi's item is added last, and fills only what no other source states.
  for (const [providerId, provider] of Object.entries(catalog)) {
    for (const [modelId, model] of Object.entries(provider.models)) {
      const found = pi.entries.get(`${providerId}/${modelId}`);
      if (!found) continue;
      const extension = ext(model);
      extension.pi = found.block;
      extension.changed["pi.dev"] = found.changed;
      extension.safe = layPi(extension.safe, found.statements, { access: extension.access, chosen: extension.limits.input_window.measurements.filter((item) => item.chosen) });
      mirror(extension);
    }
  }
  // Pi's statements may have given a referenced entry its safe price: the deprecated counted prices are copied again.
  layCounted(catalog);

  // LiteLLM supplementary catalog (Phase 0): strictly optional, lowest priority, sourceless wire fills only
  // (cache.support "yes", API service_tiers, effort_default), zero cache TTLs, zero `source: "litellm"` on V3
  // limits/price/profiles, plus build-only comparison/conflict report (`data/published/litellm-report.json`).
  const litellmStored = storedLitellm(dataDir);
  const litellmRecord = ListedSyncRecord.safeParse((status as { litellm?: unknown } | undefined)?.litellm);
  const litellmSyncError =
    litellmRecord.success && litellmRecord.data.status === "failed"
      ? (isLitellmReason(litellmRecord.data.error) ? litellmRecord.data.error : "litellm.json: refused")
      : null;
  const litellmIssues: Issue[] = [];
  if (litellmStored.state === "unusable") {
    litellmIssues.push({
      level: "warning",
      code: "litellm-sync-failed",
      target: "data/sources/litellm.json",
      message: `The stored LiteLLM snapshot does not read (${litellmStored.why}). The dataset is built without it.`,
    });
  }
  if (litellmSyncError !== null) {
    litellmIssues.push({
      level: "warning",
      code: "litellm-sync-failed",
      target: "data/sources/litellm.json",
      message: `The last attempt to fetch LiteLLM's catalog failed (${litellmSyncError}). The last good copy is used${litellmStored.state === "usable" ? "" : "; there is none"}.`,
    });
  }
  const litellmHealth: LitellmSourceHealth = {
    ok: litellmStored.state !== "unusable" && litellmSyncError === null,
    fetched_at: litellmStored.state === "usable" ? litellmStored.meta.fetched_at : null,
    checked_at: litellmStored.state === "usable" ? litellmStored.meta.checked_at : null,
    ...(litellmStored.state === "usable" && litellmStored.meta.commit ? { commit: litellmStored.meta.commit } : {}),
  };
  let litellmPlan: LitellmPhase0Plan | undefined;
  const litellmEffort = new Map<string, string>();
  if (litellmStored.state === "usable") {
    const matches = matchLitellmSnapshot(
      litellmStored.snapshot,
      catalog,
      litellmStored.changed,
      litellmStored.meta.fetched_at.slice(0, 10),
    );
    litellmPlan = planLitellmPhase0(matches, catalog, {
      fetched_at: litellmStored.meta.fetched_at,
      checked_at: litellmStored.meta.checked_at,
      sha256: litellmStored.meta.sha256,
      providers: litellmStored.meta.providers,
      models: litellmStored.meta.models,
    });
    applyLitellmCatalogFills(catalog, litellmPlan);
    if (litellmPlan.price.size > 0) layCounted(catalog);
    for (const [ref, item] of litellmPlan.effortDefault) litellmEffort.set(ref, item.value);
  }

  const withPi = (index: Index): Index => {
    for (const summary of index.entries) {
      const found = pi.entries.get(summary.ref);
      if (found) summary.pi = found.summary;
    }
    return index;
  };
  // Each of Pi's providers with the providers.dev providers it is, from data/authored/pi-providers.yaml: Pi's catalog
  // as the fence let it through only says which of its providers the file has no line for. Nothing of it is written
  // into an entry.
  const piTable = piProviders({ facts: pi.providers, file: piProvidersFile, catalog: new Set(Object.keys(catalog)) });
  const issues = [...resolved, ...pi.issues, ...piTable.issues, ...litellmIssues];

  // The private report is pi's file, so its write goes through the guard, the one use of it in this module, and
  // before meta.json, so that a failure is a warning in it. Beside the published data, not under site/: never
  // staged, served or part of the API. A failure leaves the file out; the dataset is published as usual.
  const next = `${join(dataDir, "published")}.tmp-${process.pid}`;
  rmSync(next, { recursive: true, force: true });
  if (pi.report !== null) {
    const text = pi.report;
    const written = fenced(() => {
      mkdirSync(next, { recursive: true });
      try {
        writeFileSync(join(next, "pi-report.json"), text);
      } catch (error) {
        rmSync(join(next, "pi-report.json"), { force: true });
        throw error;
      }
      return true as const;
    }, z.literal(true));
    if (!written.ok) {
      issues.push({ level: "warning", code: "pi-snapshot-unreadable", target: "data/published/pi-report.json", message: `Pi's report could not be written (${written.why}). The dataset is published with Pi's data as usual; only data/published/pi-report.json is missing.` });
    }
  }
  if (litellmPlan) {
    mkdirSync(next, { recursive: true });
    writeFileSync(join(next, "litellm-report.json"), `${JSON.stringify(litellmPlan.report, null, 1)}\n`);
  }
  const generatedAt = options.now().toISOString();

  // The version covers everything a reader can get: the catalog and the summaries made from it. A new summary field
  // changes the version (and with it every ETag) also when the catalog itself did not change.
  // The listings: every model a provider offers, measured or not (src/core/listings.ts). Built from the catalog as
  // published, after pi's blocks were laid on it; nothing of a listing is written back into an entry.
  const leftOut = ruledOut.flatMap(({ ref }) => {
    const slash = ref.indexOf("/");
    const model = upstream.catalog[ref.slice(0, slash)]?.models[ref.slice(slash + 1)];
    return model ? [{ ref, model: model as unknown as PublishedModel }] : [];
  });
  if (docsCheckUnread) issues.push(docsCheckUnread);
  const docsSyncRecord = ListedSyncRecord.safeParse((status as { docs?: unknown } | undefined)?.docs);
  const docsSyncError = docsSyncRecord.success && docsSyncRecord.data.status === "failed" ? (isDocsReason(docsSyncRecord.data.error) ? docsSyncRecord.data.error : "provider-docs: check snapshot could not be written") : null;
  if (docsSyncError !== null) {
    issues.push({ level: "warning", code: "provider-docs-unreadable", target: "data/sources/provider-docs.json", message: `The last attempt to check provider documentation failed (${docsSyncError}). The last stored check snapshot is used${providerDocsCheck ? "" : "; there is none"}.` });
  }
  // groundtruth's discovery file, read before resolve(): a file that does not read is left out with this warning.
  if (listedUnread) issues.push(listedUnread);
  const listedRecord = ListedSyncRecord.safeParse((status as { listed?: unknown } | undefined)?.listed);
  // The recorded reason is published only where it is one of the sync's fixed texts.
  const listedError = listedRecord.success && listedRecord.data.status === "failed" ? (isListedReason(listedRecord.data.error) ? listedRecord.data.error : "listed.json: refused") : null;
  if (listedError !== null) {
    issues.push({ level: "warning", code: "listed-sync-failed", target: "data/sources/listed.json", message: `The last attempt to fetch the discovery file failed (${listedError}). The last good copy is used${listed ? "" : "; there is none"}.` });
  }
  const unmapped = new Set<string>();
  const client = (raw: string): { id: string; label: string } => {
    const named = labels?.clients[raw];
    if (named) return named;
    unmapped.add(raw);
    return { id: OTHER_CLIENT.id, label: OTHER_CLIENT.label };
  };
  const built = buildListings({
    catalog,
    upstreamDate: upstream.meta.fetched_at.slice(0, 10),
    ...(upstreamChanged ? { upstreamChanged } : {}),
    upstreamSource: upstream.meta.source,
    authored: authoredListings,
    ruledOut: leftOut,
    excluded: exclusions.filter((item) => item.kind === "entry").map((item) => item.target),
    pi: pi.lists,
    client,
    ...(listed ? { listed: { providers: listed.providers } } : {}),
  });
  const listings = built.listings;
  // Catalog rules can leave a provider with listings and no entries. Keep its lists and publish only providers with entries in the catalog.
  for (const [id, provider] of Object.entries(catalog)) {
    if (Object.keys(provider.models).length === 0) delete catalog[id];
  }
  issues.push(...built.issues);
  // Counted, not named: a name from the discovery file reaches /api/v1/meta only as a listing's published client.
  if (unmapped.size > 0) {
    issues.push({ level: "warning", code: "unmapped-listing-client", target: "listed", message: `The discovery file names ${unmapped.size} client${unmapped.size === 1 ? "" : "s"} that data/authored/measurement-labels.yaml does not describe. ${unmapped.size === 1 ? "It is" : "They are"} published as "other".` });
  }

  // groundtruth's working-day benchmark (src/core/workday.ts), as the sync kept it. A file that does not read is left
  // out with a warning: the benchmark is then published empty, as before its first run.
  const workdayPath = join(dataDir, "sources", "workday.json");
  const workdayMeta = readJsonIfExists<SourceMeta>(join(dataDir, "sources", "workday.meta.json"));
  let workdayFile: WorkdayFile | undefined;
  if (existsSync(workdayPath)) {
    let checked: ReturnType<typeof WorkdayFile.safeParse> | undefined;
    try {
      checked = WorkdayFile.safeParse(JSON.parse(readFileSync(workdayPath, "utf8")));
    } catch {
      checked = undefined;
    }
    const why = !checked ? "not JSON" : !checked.success ? "refused by its schema" : workdayProblems(checked.data)[0];
    if (checked?.success && why === undefined) workdayFile = checked.data;
    // A fixed text: nothing of the file reaches /api/v1/meta.
    else issues.push({ level: "warning", code: "workday-sync-failed", target: "data/sources/workday.json", message: `The stored benchmark file does not read (${why}). The working-day benchmark is published without runs.` });
  }
  const workdayRecord = ListedSyncRecord.safeParse((status as { workday?: unknown } | undefined)?.workday);
  const workdayError = workdayRecord.success && workdayRecord.data.status === "failed" ? (isWorkdayReason(workdayRecord.data.error) ? workdayRecord.data.error : "workday.json: refused") : null;
  if (workdayError !== null) {
    issues.push({ level: "warning", code: "workday-sync-failed", target: "data/sources/workday.json", message: `The last attempt to fetch the benchmark file failed (${workdayError}). The last good copy is used${workdayFile ? "" : "; there is none"}.` });
  }
  // Only what changes with the file: the time of the last attempt to fetch it is in no served file, and a failed one is
  // the warning above.
  const workday = workdayPublication(workdayFile, { fetched_at: workdayMeta?.fetched_at ?? null });

  // What each checked provider API accepts in a request, per reading of /api/v3. Its facts reach no entry, so the
  // version covers them on their own. Nothing of Pi's reaches them (src/core/v3/request.ts).
  const request = requestBlocks({ apis: requestApis ?? {}, catalog, upstream: upstream.catalog, listings, docs: providerDocs, documented });
  for (const issue of request.issues) if (issue.level === "error") errors.push(`${issue.target}: ${issue.message}`);
  if (errors.length > 0) return { ok: false, errors, issues: [...issues, ...request.issues], pi: pi.state };
  issues.push(...request.issues);
  // Reviewed generic API-key host assignments (`meta.providers[].api_key_hosts`), validated once across raw upstream,
  // pre-exclusion, and final effective catalogs before deriving `dataset_version`.
  const directoryProviders = new Set([...Object.keys(catalog), ...listings.map(({ provider }) => provider)]);
  const resolvedApiKeyHosts = resolveApiKeyHosts({
    assignments: apiKeyHostsFile,
    upstream: upstream.catalog,
    before,
    catalog,
    directoryProviders,
  });
  if (resolvedApiKeyHosts.errors.length > 0) {
    errors.push(...resolvedApiKeyHosts.errors);
    return { ok: false, errors, issues: [...issues, ...request.issues], pi: pi.state };
  }

  const draft = withPi(buildIndex(catalog, "", generatedAt, upstream.meta.fetched_at));
  const datasetVersion = datasetVersionOf(buildDatasetFacts({
    catalog,
    exclusions,
    providers: draft.providers,
    entries: draft.entries,
    listings,
    requestBlocks: request.blocks,
    litellmEffort,
    apiKeyHosts: resolvedApiKeyHosts.hosts,
  }));
  const index = withPi(buildIndex(catalog, datasetVersion, generatedAt, upstream.meta.fetched_at));
  // A page whose address another page has is not built (scripts/build-pages.ts); /api/v1/meta says which.
  issues.push(...takenIssues(sitePages(index).taken));
  const observedMeta = readJsonIfExists<SourceMeta>(join(dataDir, "sources", "observed.meta.json"));

  const meta: Meta = {
    api_version: "v1",
    upstream_schema: UPSTREAM_SCHEMA,
    dataset_version: datasetVersion,
    generated_at: generatedAt,
    counts: {
      providers: index.providers.length,
      entries: index.entries.length,
      models: new Set(index.entries.map((entry) => entry.canonical_id).filter(Boolean)).size,
      added_providers: index.providers.filter((provider) => provider.origin === "added").length,
      added_entries: index.entries.filter((entry) => entry.origin === "added").length,
      corrected_entries: index.entries.filter((entry) => entry.overridden_fields.length > 0).length,
      evaluated_entries: index.entries.filter((entry) => entry.evaluation_count > 0).length,
      cache_evaluations: index.entries.reduce((sum, entry) => sum + entry.evaluation_count, 0),
      limit_evaluations: index.entries.reduce((sum, entry) => sum + entry.measured_limit_count, 0),
    },
    cache_ages_s: [...CACHE_AGES_S],
    stale_after_days: STALE_AFTER_DAYS,
    // Every key is always there: what is not known is null.
    upstream: {
      source: upstream.meta.source,
      schema: upstream.meta.schema,
      fetched_at: upstream.meta.fetched_at,
      checked_at: upstream.meta.checked_at,
      etag: upstream.meta.etag ?? null,
      commit: upstream.meta.commit ?? null,
      commit_date: upstream.meta.commit_date ?? null,
      sha256: upstream.meta.sha256,
      providers: upstream.meta.providers,
      models: upstream.meta.models,
    },
    measurements:
      observed && observedMeta
        ? { source: observedMeta.source, fetched_at: observedMeta.fetched_at, checked_at: observedMeta.checked_at, etag: observedMeta.etag ?? null, sha256: observedMeta.sha256, repository: observed.repository }
        : null,
    // The rules the evaluations were counted by, as groundtruth gives them: the methodology prints them from here.
    counting_rules: observed
      ? {
          version: observed.counting_rules.version,
          control: observed.counting_rules.control,
          min_samples: observed.counting_rules.min_samples,
          sparse_ratio: observed.counting_rules.sparse_ratio,
          revive: observed.counting_rules.revive,
          doc: `${observed.repository}/blob/main/${observed.counting_rules.doc}`,
        }
      : null,
    sync: { last_attempt_at: status?.last_attempt_at ?? null, last_attempt_ok: status?.last_attempt_ok ?? null, last_error: status?.last_error ?? null },
    exclusions,
    issues,
    license: {
      data: "MIT",
      upstream: "models.dev, MIT License, Copyright (c) 2025 models.dev",
      notice: "Baseline imported from https://models.dev. providers.dev is not affiliated with or endorsed by models.dev.",
      pi: PI_LICENSE,
      pi_notice: "The Pi block of an entry (providers_dev.pi) is imported from https://pi.dev/api/models. providers.dev is not affiliated with or endorsed by Pi.",
    },
    pi: pi.meta,
    provider_docs: providerDocs.map((file) => docsMeta(file, providerDocsCheck?.sets[file.id])),
    listings: {
      count: listings.length,
      models: listings.reduce((sum, listing) => sum + listing.model_count, 0),
      by_basis: {
        listed: listings.filter((listing) => listing.basis === "listed").length,
        "providers.dev": listings.filter((listing) => listing.basis === "providers.dev").length,
        "models.dev": listings.filter((listing) => listing.basis === "models.dev").length,
        "pi.dev": listings.filter((listing) => listing.basis === "pi.dev").length,
      },
      source: LISTED_URL,
      fetched_at: listed ? (listedMeta?.fetched_at ?? null) : null,
      checked_at: listed ? (listedMeta?.checked_at ?? null) : null,
      listed_at: listed ? (Object.values(listed.providers).map((part) => part.date).sort().at(-1) ?? null) : null,
      sync: listedRecord.success
        ? { last_attempt_at: listedRecord.data.last_attempt_at, last_attempt_ok: listedRecord.data.status !== "failed", last_error: listedError }
        : { last_attempt_at: null, last_attempt_ok: null, last_error: null },
    },
  };

  try {
    writeSnapshot(next, catalog, index, meta, listings, piTable.providers, workday, options.rootDir);
    verifySnapshot(next, index);
    const replacedBy = new Map((observed?.cache ?? []).flatMap((run) => (typeof run.replaced_by === "string" && run.replaced_by.length > 0 ? [[run.id, run.replaced_by] as const] : [])));
    if (options.v3) {
      writeV3Snapshot(
        join(next, "v3"),
        catalog,
        index,
        meta,
        listings,
        piTable.providers,
        upstream.catalog,
        request.blocks,
        promotionNotes,
        replacedBy,
        introductory?.folds,
        promotionalRefs,
        litellmEffort,
        litellmHealth,
        litellmPlan?.approvedSources,
        resolvedApiKeyHosts.hosts,
      );
    }
    const examples = join(dataDir, "examples/examples.json");
    if (options.v3 && existsSync(examples)) copyFileSync(examples, join(next, "v3/examples.json"));
  } catch (error) {
    rmSync(next, { recursive: true, force: true });
    return { ok: false, errors: [`Writing the snapshot failed: ${error instanceof Error ? error.message : String(error)}`], issues, pi: pi.state };
  }
  swapDir(next, join(dataDir, "published"));
  return { ok: true, errors: [], issues, meta, pi: pi.state };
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

/**
 * The publication's files. site/ is what the build places in dist/ (scripts/lib/build-pages.ts), but for the raw copies
 * of what is stored as gzip and the meta, which the Worker has from its bundle; bundle/ is the Worker's own
 * (src/core/bundle.ts). No file of site/ names the publication (its time, or anything else that changes when the data
 * does not): the Worker writes the envelope `{ meta, data }` around a stored list or listing, the head of an export,
 * /data/meta.json and /data/NOTICE.txt (src/core/api.ts). Two builds of the same data give the same files.
 */
function writeSnapshot(dir: string, catalog: Catalog, index: Index, meta: Meta, listings: Listing[], piProviderList: PiProvider[], workday: WorkdayPublication, rootDir: string): void {
  const site = join(dir, "site");
  const data = join(site, "data");
  mkdirSync(data, { recursive: true });

  // Not placed: the export and the index in full, and the meta, for the scripts and the tests that read them.
  writeFileSync(join(site, "api.json"), compact(catalog));
  writeFileSync(join(data, "index.json"), compact(index));
  writeFileSync(join(data, "meta.json"), compact(meta));
  // The exports, stored as deflate data without the head that names the publication; the Worker sends them as gzip,
  // with the prefix and the trailer of each from its bundle (src/core/gzip-export.ts).
  const frames: Record<string, ExportFrame> = {};
  const stored = (path: string, text: string): void => {
    const { stored: bytes, frame } = storedExport(text, EXPORTS[path]!.head(meta));
    writeFileSync(join(site, EXPORTS[path]!.file), bytes);
    frames[path] = frame;
  };
  stored("/api.json", compact(catalog));
  stored("/data/catalog.json", compact({ meta: { dataset_version: meta.dataset_version, generated_at: meta.generated_at, upstream_fetched_at: meta.upstream.fetched_at }, data: catalog }));
  stored("/data/index.json", compact(index));
  // Every evaluation with the entry it was made on: what /api/v1/evaluations/cache and /limits answer from.
  writeFileSync(join(data, "evaluations.json"), compact(listEvaluations(catalog, index)));
  writeFileSync(join(data, "corrections.json"), compact(listCorrections(catalog, index)));
  // What every page reads, and the API's description: passed through by the Worker.
  writeFileSync(join(data, "facets.json"), compact(facets(index)));
  writeFileSync(join(data, "openapi.json"), compact(openapi()));
  // Which providers.dev provider each of Pi's providers is: what /api/v1/pi-providers answers from.
  writeFileSync(join(data, "pi-providers.json"), compact(piProviderList));
  // The listings: every one without its models in one file, and each one in full in a file of its own, so that no
  // answer reads more than the listings it gives (all of them in full are some 10 MB).
  writeFileSync(join(data, "listings.json"), compact(listings.map((listing) => ({ ...listing, models: null }))));
  mkdirSync(join(data, "listings"), { recursive: true });
  for (const listing of listings) writeFileSync(join(data, "listings", `${listing.provider}.json`), compact(listing));
  // The readings: every model of a provider as a client reads it, one file per catalog or listing provider.
  // What /api/v1/readings/{provider} passes through.
  mkdirSync(join(data, "readings"), { recursive: true });
  for (const one of readingsOf(index, listings, piProviderList)) writeFileSync(join(data, "readings", `${one.provider}.json`), compact(one));
  // The working-day benchmark: the benchmark, written also with no run (every list empty), each run and each scenario
  // in a file of its own, all passed through by the Worker (/api/v1/benchmarks/working-day/...).
  mkdirSync(join(site, "data", "benchmarks", "working-day", "runs"), { recursive: true });
  mkdirSync(join(site, "data", "benchmarks", "working-day", "scenarios"), { recursive: true });
  writeFileSync(join(site, WORKDAY_FILES.benchmark), compact(workday.benchmark));
  for (const run of workday.runs) writeFileSync(join(site, WORKDAY_FILES.run(run.id)), compact(run));
  for (const scenario of workday.scenarios) writeFileSync(join(site, WORKDAY_FILES.scenario(scenario.version)), compact(scenario));
  mkdirSync(join(data, "provider-models"), { recursive: true });
  for (const [id, provider] of Object.entries(catalog)) {
    // The provider's entries in full, alone: the Worker passes them into /api/v1/providers/{id}?view=full unparsed.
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

  // The Worker's bundle: the index, the meta and the exports' frames, in the parts it imports.
  const parts = bundleParts(index, meta, frames);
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
