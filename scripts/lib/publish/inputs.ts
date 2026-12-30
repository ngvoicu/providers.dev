// Input loading and validation for the dataset build: upstream snapshot, authored YAML files,
// observed measurements, and non-fatal stored discovery/documentation/benchmark snapshots.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import type { ZodType } from "zod";
import { ChangedLedger } from "../../../src/core/changed.ts";
import { PromotionNotes, type PromotionNote } from "../../../src/core/introductory.ts";
import { parseDocsYaml, ProviderDocsFile, type ProviderDocsCheckFile } from "../../../src/core/provider-docs.ts";
import {
  AccessRules,
  ApiKeyHostsFile,
  AuthoredListing,
  AuthoredProvider,
  CatalogRules,
  IntroductoryPrices,
  ListedFile,
  ListedSyncRecord,
  MeasurementLabels,
  NoReference,
  ObservedFile,
  OverrideFile,
  PiProvidersFile,
  RequestApisFile,
  RetiredObservations,
  RouteMap,
  type Issue,
  type SourceMeta,
} from "../../../src/core/schema.ts";
import { WorkdayFile, workdayProblems, workdayPublication, type WorkdayPublication } from "../../../src/core/workday.ts";
import { readJsonIfExists } from "../files.ts";
import { loadProviderDocsCheck } from "../provider-docs-check.ts";
import { isWorkdayReason, loadUpstream, type SyncStatus } from "../sync.ts";

export interface PublishInputs {
  upstream: NonNullable<ReturnType<typeof loadUpstream>>;
  upstreamChanged?: ChangedLedger;
  additions: AuthoredProvider[];
  overrides: OverrideFile[];
  authoredListings: AuthoredListing[];
  access: AccessRules;
  routes: RouteMap;
  labels?: MeasurementLabels;
  catalogRules?: CatalogRules;
  introductory?: IntroductoryPrices;
  promotionNotes?: PromotionNote[];
  piProvidersFile?: PiProvidersFile;
  requestApis?: RequestApisFile;
  apiKeyHostsFile?: ApiKeyHostsFile;
  noReference?: NoReference;
  retiredObservations?: RetiredObservations;
  providerDocs: ProviderDocsFile[];
  observed?: ObservedFile;
  listed?: ListedFile;
  listedMeta?: SourceMeta;
  listedUnread?: Issue;
  providerDocsCheck?: ProviderDocsCheckFile;
  docsCheckUnread?: Issue;
}

export type LoadPublishInputsResult =
  | { ok: true; inputs: PublishInputs }
  | { ok: false; errors: string[] };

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

export function loadPublishInputs(dataDir: string, options: { v3?: boolean }): LoadPublishInputsResult {
  const errors: string[] = [];

  const upstream = loadUpstream(dataDir);
  if (!upstream) {
    return { ok: false, errors: [`No upstream snapshot in ${join(dataDir, "upstream")}. Run \`npm run sync\` first.`] };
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
  if (errors.length > 0 || !access || !routes) return { ok: false, errors };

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
    // A fixed text: nothing of the file reaches the build's meta.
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

  return {
    ok: true,
    inputs: {
      upstream,
      ...(upstreamChanged ? { upstreamChanged } : {}),
      additions,
      overrides,
      authoredListings,
      access,
      routes,
      ...(labels ? { labels } : {}),
      ...(catalogRules ? { catalogRules } : {}),
      ...(introductory ? { introductory } : {}),
      ...(promotionNotes ? { promotionNotes } : {}),
      ...(piProvidersFile ? { piProvidersFile } : {}),
      ...(requestApis ? { requestApis } : {}),
      ...(apiKeyHostsFile ? { apiKeyHostsFile } : {}),
      ...(noReference ? { noReference } : {}),
      ...(retiredObservations ? { retiredObservations } : {}),
      providerDocs,
      ...(observed ? { observed } : {}),
      ...(listed ? { listed } : {}),
      ...(listedMeta ? { listedMeta } : {}),
      ...(listedUnread ? { listedUnread } : {}),
      ...(providerDocsCheck ? { providerDocsCheck } : {}),
      ...(docsCheckUnread ? { docsCheckUnread } : {}),
    },
  };
}

/**
 * groundtruth's working-day benchmark (src/core/workday.ts), as the sync kept it. A file that does not read is left
 * out with a warning: the benchmark is then published empty, as before its first run.
 */
export function loadWorkdaySource(dataDir: string, status: Partial<SyncStatus> | undefined): { workday: WorkdayPublication; issues: Issue[] } {
  const issues: Issue[] = [];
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
    // A fixed text: nothing of the file reaches the build's meta.
    else issues.push({ level: "warning", code: "workday-sync-failed", target: "data/sources/workday.json", message: `The stored benchmark file does not read (${why}). The working-day benchmark is published without runs.` });
  }
  const workdayRecord = ListedSyncRecord.safeParse((status as { workday?: unknown } | undefined)?.workday);
  const workdayError = workdayRecord.success && workdayRecord.data.status === "failed" ? (isWorkdayReason(workdayRecord.data.error) ? workdayRecord.data.error : "workday.json: refused") : null;
  if (workdayError !== null) {
    issues.push({ level: "warning", code: "workday-sync-failed", target: "data/sources/workday.json", message: `The last attempt to fetch the benchmark file failed (${workdayError}). The last good copy is used${workdayFile ? "" : "; there is none"}.` });
  }
  // Only what changes with the file: the time of the last attempt to fetch it is in no served file, and a failed one is
  // the warning above.
  return { workday: workdayPublication(workdayFile, { fetched_at: workdayMeta?.fetched_at ?? null }), issues };
}
