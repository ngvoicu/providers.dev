// Resolution and validated fact assembly for the dataset build: baseline catalog resolution,
// Pi and LiteLLM catalog enrichment, listings, workday benchmark, request facts, and API-key host validation.
// All facts are validated in memory before any report or snapshot file is written.
import { applyLitellmCatalogFills, matchLitellmSnapshot, planLitellmPhase0, type LitellmPhase0Plan } from "../../../src/core/litellm.ts";
import { buildListings, type Listing } from "../../../src/core/listings.ts";
import { piProviders, type PiProvider } from "../../../src/core/pi-providers.ts";
import { layCounted } from "../../../src/core/reference.ts";
import { resolve, type ResolveResult } from "../../../src/core/resolve.ts";
import { layPi, mirror } from "../../../src/core/safe.ts";
import { ext, ListedSyncRecord, OTHER_CLIENT, type Catalog, type Issue, type MetaListings, type PublishedModel } from "../../../src/core/schema.ts";
import { resolveApiKeyHosts } from "../../../src/core/v3/api-key-hosts.ts";
import type { RequestFactsJSON } from "../../../src/core/v3/contract.ts";
import type { LitellmSourceHealth } from "../../../src/core/v3/meta.ts";
import { requestBlocks } from "../../../src/core/v3/request.ts";
import type { WorkdayPublication } from "../../../src/core/workday.ts";
import { isLitellmReason, storedLitellm } from "../litellm-sync.ts";
import type { PiOfBuild } from "../pi-fence.ts";
import { isDocsReason } from "../provider-docs-check.ts";
import { isListedReason, type SyncStatus } from "../sync.ts";
import { loadWorkdaySource, type PublishInputs } from "./inputs.ts";

export type BaselineResolution =
  | { ok: true; resolved: ResolveResult }
  | { ok: false; errors: string[]; issues: Issue[] };

export interface LitellmAssembly {
  plan?: LitellmPhase0Plan;
  effort: Map<string, string>;
  health: LitellmSourceHealth;
  issues: Issue[];
}

export interface AssembledFacts {
  issues: Issue[];
  piProviderList: PiProvider[];
  listings: Listing[];
  listedSync: MetaListings["sync"];
  workday: WorkdayPublication;
  requestBlocks: Map<string, Record<string, RequestFactsJSON>>;
  apiKeyHosts: ReadonlyMap<string, readonly string[]>;
}

export type AssembleFactsResult =
  | { ok: true; facts: AssembledFacts }
  | { ok: false; errors: string[]; issues: Issue[] };

/** The dataset, complete without pi: every entry and summary has `pi: null`. */
export function resolveBaselineCatalog(inputs: PublishInputs): BaselineResolution {
  const result = resolve({
    upstream: inputs.upstream.catalog,
    additions: inputs.additions,
    overrides: inputs.overrides,
    access: inputs.access,
    routes: inputs.routes,
    upstreamDate: inputs.upstream.meta.fetched_at.slice(0, 10),
    ...(inputs.upstreamChanged ? { upstreamChanged: inputs.upstreamChanged } : {}),
    ...(inputs.labels ? { labels: inputs.labels } : {}),
    ...(inputs.catalogRules ? { catalogRules: inputs.catalogRules } : {}),
    ...(inputs.introductory ? { introductory: inputs.introductory } : {}),
    ...(inputs.noReference ? { noReference: inputs.noReference } : {}),
    ...(inputs.retiredObservations ? { retiredObservations: inputs.retiredObservations } : {}),
    providerDocs: inputs.providerDocs,
    ...(inputs.providerDocsCheck ? { providerDocsCheck: inputs.providerDocsCheck } : {}),
    ...(inputs.observed ? { observed: inputs.observed } : {}),
    ...(inputs.listed ? { listed: Object.fromEntries(Object.entries(inputs.listed.providers).map(([id, part]) => [id, part.models.map((model) => model.id)])) } : {}),
  });
  // An error or an empty catalog ends the build here, before anything of pi's is touched.
  const errors: string[] = [];
  for (const issue of result.issues) if (issue.level === "error") errors.push(`${issue.target}: ${issue.message}`);
  if (errors.length > 0) return { ok: false, errors, issues: result.issues };
  if (Object.keys(result.catalog).length === 0 || Object.values(result.catalog).every((provider) => Object.keys(provider.models).length === 0)) {
    return { ok: false, errors: ["The resolved catalog is empty."], issues: result.issues };
  }
  return { ok: true, resolved: result };
}

/**
 * Lay each Pi block on its entry, and Pi's statements over the entry's safe values, by the reference's own code
 * (design/sources-side-by-side.md, section 4): Pi's item is added last, and fills only what no other source states.
 */
export function applyPiToCatalog(catalog: Catalog, pi: PiOfBuild): void {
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
}

/**
 * LiteLLM supplementary catalog (Phase 0): strictly optional, lowest priority, sourceless wire fills only
 * (cache.support "yes", API service_tiers, effort_default), zero cache TTLs, zero `source: "litellm"` on V3
 * limits/price/profiles, plus build-only comparison/conflict report (`data/published/litellm-report.json`).
 */
export function applyLitellmCatalog(dataDir: string, status: Partial<SyncStatus> | undefined, catalog: Catalog): LitellmAssembly {
  const litellmStored = storedLitellm(dataDir);
  const litellmRecord = ListedSyncRecord.safeParse((status as { litellm?: unknown } | undefined)?.litellm);
  const litellmSyncError =
    litellmRecord.success && litellmRecord.data.status === "failed"
      ? (isLitellmReason(litellmRecord.data.error) ? litellmRecord.data.error : "litellm.json: refused")
      : null;
  const issues: Issue[] = [];
  if (litellmStored.state === "unusable") {
    issues.push({
      level: "warning",
      code: "litellm-sync-failed",
      target: "data/sources/litellm.json",
      message: `The stored LiteLLM snapshot does not read (${litellmStored.why}). The dataset is built without it.`,
    });
  }
  if (litellmSyncError !== null) {
    issues.push({
      level: "warning",
      code: "litellm-sync-failed",
      target: "data/sources/litellm.json",
      message: `The last attempt to fetch LiteLLM's catalog failed (${litellmSyncError}). The last good copy is used${litellmStored.state === "usable" ? "" : "; there is none"}.`,
    });
  }
  const health: LitellmSourceHealth = {
    ok: litellmStored.state !== "unusable" && litellmSyncError === null,
    fetched_at: litellmStored.state === "usable" ? litellmStored.meta.fetched_at : null,
    checked_at: litellmStored.state === "usable" ? litellmStored.meta.checked_at : null,
    ...(litellmStored.state === "usable" && litellmStored.meta.commit ? { commit: litellmStored.meta.commit } : {}),
  };
  let plan: LitellmPhase0Plan | undefined;
  const effort = new Map<string, string>();
  if (litellmStored.state === "usable") {
    const matches = matchLitellmSnapshot(
      litellmStored.snapshot,
      catalog,
      litellmStored.changed,
      litellmStored.meta.fetched_at.slice(0, 10),
    );
    plan = planLitellmPhase0(matches, catalog, {
      fetched_at: litellmStored.meta.fetched_at,
      checked_at: litellmStored.meta.checked_at,
      sha256: litellmStored.meta.sha256,
      providers: litellmStored.meta.providers,
      models: litellmStored.meta.models,
    });
    applyLitellmCatalogFills(catalog, plan);
    if (plan.price.size > 0) layCounted(catalog);
    for (const [ref, item] of plan.effortDefault) effort.set(ref, item.value);
  }
  return { ...(plan ? { plan } : {}), effort, health, issues };
}

export function assembleFacts(params: {
  dataDir: string;
  inputs: PublishInputs;
  resolved: ResolveResult;
  status: Partial<SyncStatus> | undefined;
  pi: PiOfBuild;
  litellm: LitellmAssembly;
}): AssembleFactsResult {
  const { dataDir, inputs, resolved, status, pi, litellm } = params;
  const { catalog, exclusions, before, ruledOut, documented } = resolved;

  // Each of Pi's providers with the providers.dev providers it is, from data/authored/pi-providers.yaml: Pi's catalog
  // as the fence let it through only says which of its providers the file has no line for. Nothing of it is written
  // into an entry.
  const piTable = piProviders({ facts: pi.providers, file: inputs.piProvidersFile, catalog: new Set(Object.keys(catalog)) });
  const issues = [...resolved.issues, ...pi.issues, ...piTable.issues, ...litellm.issues];

  // The listings: every model a provider offers, measured or not (src/core/listings.ts). Built from the catalog as
  // published, after pi's blocks were laid on it; nothing of a listing is written back into an entry.
  const leftOut = ruledOut.flatMap(({ ref }) => {
    const slash = ref.indexOf("/");
    const model = inputs.upstream.catalog[ref.slice(0, slash)]?.models[ref.slice(slash + 1)];
    return model ? [{ ref, model: model as unknown as PublishedModel }] : [];
  });
  if (inputs.docsCheckUnread) issues.push(inputs.docsCheckUnread);
  const docsSyncRecord = ListedSyncRecord.safeParse((status as { docs?: unknown } | undefined)?.docs);
  const docsSyncError = docsSyncRecord.success && docsSyncRecord.data.status === "failed" ? (isDocsReason(docsSyncRecord.data.error) ? docsSyncRecord.data.error : "provider-docs: check snapshot could not be written") : null;
  if (docsSyncError !== null) {
    issues.push({ level: "warning", code: "provider-docs-unreadable", target: "data/sources/provider-docs.json", message: `The last attempt to check provider documentation failed (${docsSyncError}). The last stored check snapshot is used${inputs.providerDocsCheck ? "" : "; there is none"}.` });
  }
  // groundtruth's discovery file, read before resolve(): a file that does not read is left out with this warning.
  if (inputs.listedUnread) issues.push(inputs.listedUnread);
  const listedRecord = ListedSyncRecord.safeParse((status as { listed?: unknown } | undefined)?.listed);
  // The recorded reason is published only where it is one of the sync's fixed texts.
  const listedError = listedRecord.success && listedRecord.data.status === "failed" ? (isListedReason(listedRecord.data.error) ? listedRecord.data.error : "listed.json: refused") : null;
  if (listedError !== null) {
    issues.push({ level: "warning", code: "listed-sync-failed", target: "data/sources/listed.json", message: `The last attempt to fetch the discovery file failed (${listedError}). The last good copy is used${inputs.listed ? "" : "; there is none"}.` });
  }
  const listedSync: MetaListings["sync"] = listedRecord.success
    ? { last_attempt_at: listedRecord.data.last_attempt_at, last_attempt_ok: listedRecord.data.status !== "failed", last_error: listedError }
    : { last_attempt_at: null, last_attempt_ok: null, last_error: null };

  const unmapped = new Set<string>();
  const client = (raw: string): { id: string; label: string } => {
    const named = inputs.labels?.clients[raw];
    if (named) return named;
    unmapped.add(raw);
    return { id: OTHER_CLIENT.id, label: OTHER_CLIENT.label };
  };
  const built = buildListings({
    catalog,
    upstreamDate: inputs.upstream.meta.fetched_at.slice(0, 10),
    ...(inputs.upstreamChanged ? { upstreamChanged: inputs.upstreamChanged } : {}),
    upstreamSource: inputs.upstream.meta.source,
    authored: inputs.authoredListings,
    ruledOut: leftOut,
    excluded: exclusions.filter((item) => item.kind === "entry").map((item) => item.target),
    pi: pi.lists,
    client,
    ...(inputs.listed ? { listed: { providers: inputs.listed.providers } } : {}),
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

  const workdaySource = loadWorkdaySource(dataDir, status);
  issues.push(...workdaySource.issues);

  // What each checked provider API accepts in a request, per reading of /api/v3. Its facts reach no entry, so the
  // version covers them on their own. Nothing of Pi's reaches them (src/core/v3/request.ts).
  const request = requestBlocks({ apis: inputs.requestApis ?? {}, catalog, upstream: inputs.upstream.catalog, listings, docs: inputs.providerDocs, documented });
  const errors: string[] = [];
  for (const issue of request.issues) if (issue.level === "error") errors.push(`${issue.target}: ${issue.message}`);
  if (errors.length > 0) return { ok: false, errors, issues: [...issues, ...request.issues] };
  issues.push(...request.issues);

  // Reviewed generic API-key host assignments (`meta.providers[].api_key_hosts`), validated once across raw upstream,
  // pre-exclusion, and final effective catalogs before deriving `dataset_version`.
  const directoryProviders = new Set([...Object.keys(catalog), ...listings.map(({ provider }) => provider)]);
  const resolvedApiKeyHosts = resolveApiKeyHosts({
    assignments: inputs.apiKeyHostsFile,
    upstream: inputs.upstream.catalog,
    before,
    catalog,
    directoryProviders,
  });
  if (resolvedApiKeyHosts.errors.length > 0) {
    errors.push(...resolvedApiKeyHosts.errors);
    return { ok: false, errors, issues };
  }

  return {
    ok: true,
    facts: {
      issues,
      piProviderList: piTable.providers,
      listings,
      listedSync,
      workday: workdaySource.workday,
      requestBlocks: request.blocks,
      apiKeyHosts: resolvedApiKeyHosts.hosts,
    },
  };
}
