// resolve(): upstream snapshot + our additions + our overrides + our measurements -> the published catalog.
// Pure: no files, no network, no clock. The same inputs always give the same output.
import {
  cacheLifetime,
  cacheResult,
  byCharacters,
  documentedCaching,
  documentedItems,
  lifetimeAsked,
  lifetimeAskedBy,
  lifetimeSeconds,
  profileOf,
  retentionOf,
  type CacheEvaluation,
  type CacheFinding,
  type CacheFindingRun,
  type CacheMode,
  type CacheProof,
  type EvaluationTools,
  type ProofClient,
  type CacheRetention,
  type EntryCache,
  type LifetimeSource,
  type RetentionEvidence,
} from "./cache.ts";
import { documentedInput, inputWindow, positiveLimit, windowMeasurement, type DocumentedField, type LimitSource } from "./limits.ts";
import { clone, declaredTextCost, isObject, mergePatch, normalizeLimits, type Change, type Json, type JsonObject } from "./merge.ts";
import { controlsOf, priceParts, pricingOf, retentionFromControl } from "./policies.ts";
import { foldIntroductory, introductoryNote, introductoryPrice } from "./introductory.ts";
import { layCounted, layReferences } from "./reference.ts";
import type { Pricing } from "./policy-contract.ts";
import { docsDiffer, measuredLifetime, measuredOutput, measuredWindow, mirror, SAFE_QUANTITIES, safeValues, type ClientKind, type Dated, type EntryReading, type SafeQuantity } from "./safe.ts";
import { activePageCheck, applyDocsCheck, docsDates, docsEffort, docsEntry, type DocsRecord, type ProviderDocsCheckFile, type ProviderDocsFile, type ProviderDocsSetCheck } from "./provider-docs.ts";
import { defaultOf, effortOf, type StatedEffort } from "./effort.ts";
import type { ChangedLedger } from "./changed.ts";
import {
  NS,
  type AccessRules,
  type NoReference,
  type AuthoredModel,
  type AuthoredProvider,
  type Catalog,
  type CatalogRules,
  type IntroductoryFold,
  type IntroductoryPrices,
  type FamilyExclusion,
  type ReleaseExclusion,
  type DraftProvenance,
  type Evidence,
  type UnknownStatement,
  type Exclusion,
  type Issue,
  type MeasuredLimit,
  type MeasurementLabels,
  type ModelExtension,
  type ObservedFile,
  type ObservedProof,
  type OverrideFile,
  type ProviderExtension,
  type Provenance,
  type PublishedEvidence,
  type PublishedModel,
  type PublishedProvider,
  type RetiredObservations,
  type RouteMap,
  type UpstreamCatalog,
  OTHER_CLIENT,
} from "./schema.ts";

export interface ResolveInput {
  upstream: UpstreamCatalog;
  additions: AuthoredProvider[];
  overrides: OverrideFile[];
  access: AccessRules;
  routes: RouteMap;
  labels?: MeasurementLabels;
  observed?: ObservedFile;
  /** Rules over the whole catalog (data/authored/catalog-rules.yaml). */
  catalogRules?: CatalogRules;
  /** The introductory prices of imported entries that are folded (data/authored/introductory-prices.yaml). */
  introductory?: IntroductoryPrices;
  /** The date of the models.dev import (YYYY-MM-DD): the date of what is taken from its documentation. */
  upstreamDate?: string;
  /** Per-entry models.dev last-changed dates. Missing rows fall back to `upstreamDate`. */
  upstreamChanged?: ChangedLedger;
  /**
   * The model ids of each vendor's own model list, by provider (groundtruth's listed.json, as `npm run sync` kept it).
   * Read only to decide whether an entry providers.dev adds to a subscription has a basis (`entryBasis`).
   */
  listed?: Record<string, readonly string[]>;
  /** Why a subscription entry has no reference price, where the catalog cannot say it (data/authored/no-reference.yaml). */
  noReference?: NoReference;
  /** Known delisted catalog targets whose historical measurements remain in observed.json (data/authored/retired-observations.yaml). */
  retiredObservations?: RetiredObservations;
  /** What the providers' own documentation states (data/authored/provider-docs/, src/core/provider-docs.ts). */
  providerDocs?: readonly ProviderDocsFile[];
  /** Stored live-page check snapshot (data/sources/provider-docs.json): withdraws contradicted values and updates confirmed dates. */
  providerDocsCheck?: ProviderDocsCheckFile;
}

/** One entry as it stood before any exclusion: plain facts for a part of the build that comes after resolve(). */
export interface EntryBefore {
  provider: string;
  model: string;
  /** The `base_url` of each endpoint of the entry's `api` that has one as a string, in the order of its keys. */
  base_urls: string[];
}

/** The catalog as it stood then. A provider without an entry is in `providers` and has no row in `entries`. */
export interface CatalogBefore {
  /** Every provider id, in the catalog's order. */
  providers: string[];
  /** In the catalog's order: providers, then their models. */
  entries: EntryBefore[];
}

export interface ResolveResult {
  catalog: Catalog;
  issues: Issue[];
  exclusions: Exclusion[];
  /** The catalog after step 3, before any exclusion (design/pi-source.md, section k): what pi's part is matched against. */
  before: CatalogBefore;
  /** Every entry a catalog rule left out, with the rule's id. */
  ruledOut: { ref: string; rule: string }[];
}

/**
 * What an entry we add may take from the upstream entry it names: who the model is, never how this access behaves.
 * A subscription can also take the API list price (`cost`) when its price reference is resolved in step 6.
 */
export const IDENTITY_FIELDS = [
  "name",
  "description",
  "family",
  "type",
  "open_weights",
  "knowledge",
  "release_date",
  "last_updated",
  "canonical_id",
] as const;

const RESERVED = new Set(["id", "models", NS]);

/**
 * The providers_dev records while the catalog is being put together: only the classification is there from the
 * start, and the steps below add to it. Step 6 publishes each record with every key (`publishModel`, `publishProvider`).
 */
type DraftModel = Pick<ModelExtension, "origin" | "access"> & {
  provenance?: DraftProvenance[];
  inherited?: { from: string; fields: string[] };
  limits?: { measured?: MeasuredLimit[]; from_measurement?: ("context" | "output")[] };
  evidence?: Evidence[];
};
type DraftProvider = Pick<ProviderExtension, "origin" | "access" | "access_basis" | "access_reviewed"> & {
  access_source?: string;
  note?: string;
  evidence?: Evidence[];
  provenance?: DraftProvenance[];
};

function modelExt(model: JsonObject): DraftModel {
  return model[NS] as unknown as DraftModel;
}
function provExt(provider: JsonObject): DraftProvider {
  return provider[NS] as unknown as DraftProvider;
}

/** Published evidence always has its note, null where none was written. */
function publishEvidence(items: readonly Evidence[] | undefined): PublishedEvidence[] {
  return (items ?? []).map((item) => ({ kind: item.kind, url: item.url, date: item.date, note: item.note ?? null }));
}

/** A published correction always has `value` and `upstream`: null where the operation or models.dev has none. */
function publishProvenance(items: readonly DraftProvenance[] | undefined): Provenance[] {
  return (items ?? []).map((change) => ({
    path: change.path,
    op: change.op,
    value: change.value ?? null,
    had_upstream: change.had_upstream,
    upstream: change.upstream ?? null,
    reason: change.reason,
    evidence: publishEvidence(change.evidence),
  }));
}

/** `provider/model`: provider ids never contain a slash, model ids often do. */
export function splitRef(ref: string): { provider: string; model: string } | null {
  const at = ref.indexOf("/");
  if (at <= 0 || at === ref.length - 1) return null;
  return { provider: ref.slice(0, at), model: ref.slice(at + 1) };
}

function classify(id: string, rules: AccessRules): Pick<DraftProvider, "access" | "access_basis" | "access_reviewed" | "access_source"> {
  const named = rules.providers[id];
  if (named) {
    return { access: named.access, access_basis: named.basis, access_reviewed: true, ...(named.source ? { access_source: named.source } : {}) };
  }
  for (const pattern of rules.patterns) {
    if (new RegExp(pattern.match).test(id)) return { access: pattern.access, access_basis: pattern.basis, access_reviewed: false };
  }
  return { access: rules.default, access_basis: rules.default_basis, access_reviewed: false };
}

function sortKeys<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.keys(record).sort().map((key) => [key, record[key] as T]));
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The version written next to `word` in a model id, a canonical id or a name, as [major, minor] (minor 0 when none
 * is written). Read on either side of the word: claude-opus-4-1, opus4-7, Claude Opus 4.1, claude-3-7-sonnet,
 * claude-4.5-sonnet, duo-chat-sonnet-5. A date is not a version: claude-opus-4-20250514 is 4, claude-3-opus-20240229 is 3.
 * A letter after the number is not read (gpt-4o is 4). With `joined`, two digits written together right after the word
 * are major and minor (gpt-56-sol is 5.6). Where several places have a number, the one written first counts.
 * Null = no version is written there.
 */
export function versionNextTo(text: string | null | undefined, words: string | readonly string[], joined = false): [number, number] | null {
  if (!text) return null;
  const lower = text.toLowerCase();
  const found: { index: number; version: [number, number] }[] = [];
  for (const word of typeof words === "string" ? [words] : words) {
    const w = escapeRegExp(word);
    const pair = joined ? new RegExp(`(?<![a-z])${w}[-_ .]?(\\d)(\\d)(?!\\d)`).exec(lower) : null;
    const after = new RegExp(`(?<![a-z])${w}[-_ .]?(\\d{1,2})(?!\\d)(?:[-_.](\\d)(?![a-z\\d]))?`).exec(lower);
    const before = new RegExp(`(?<![a-z\\d.])(\\d{1,2})(?:[-_.](\\d))?[-_ .]?${w}(?![a-z])`).exec(lower);
    // Two digits together are read where the word's first number is, never further on.
    for (const match of [pair && pair.index === after?.index ? pair : after, before]) {
      if (match) found.push({ index: match.index, version: [Number(match[1]), Number(match[2] ?? 0)] });
    }
  }
  return found.sort((a, b) => a.index - b.index)[0]?.version ?? null;
}

type FamilyRule = Pick<FamilyExclusion, "family" | "word" | "before" | "aliases"> & Partial<Pick<FamilyExclusion, "read" | "joined_digits" | "no_version">>;

/** Whether a rule covers an entry's family. */
export function ruleCovers(rule: Pick<FamilyExclusion, "family">, family: unknown): boolean {
  return typeof family === "string" && (typeof rule.family === "string" ? rule.family === family : rule.family.includes(family));
}

/**
 * Whether an entry falls under a family rule: "out" (an earlier version), "kept", or "unread" (no version where the
 * rule reads, and the rule asks for a report). Null = the rule does not cover the entry's family.
 */
export function familyRuleVerdict(model: { id: string; name?: unknown; family?: unknown; canonical_id?: unknown }, rule: FamilyRule): "out" | "kept" | "unread" | null {
  if (!ruleCovers(rule, model.family)) return null;
  const words = typeof rule.word === "string" ? [rule.word] : rule.word;
  const id = model.id.toLowerCase();
  if (rule.aliases.some((alias) => words.some((word) => new RegExp(`(?<![a-z])${escapeRegExp(word)}[-_ .]?${escapeRegExp(alias)}(?![a-z])`).test(id)))) return "kept";
  const places = { id: model.id, canonical_id: model.canonical_id, name: model.name };
  // By default the entry's own id first, then the canonical model it names, then its display name.
  let version: [number, number] | null = null;
  for (const place of rule.read ?? ["id", "canonical_id", "name"]) {
    const text = places[place];
    version = versionNextTo(typeof text === "string" ? text : null, words, rule.joined_digits ?? false);
    if (version) break;
  }
  if (!version) return (rule.no_version ?? "report") === "keep" ? "kept" : "unread";
  const [major, minor] = rule.before.split(".").map(Number) as [number, number | undefined];
  return version[0] < major || (version[0] === major && version[1] < (minor ?? 0)) ? "out" : "kept";
}

/**
 * Whether an entry falls under a release rule: "out" (its release date is in the span), "kept" (outside it, no date,
 * or a placeholder date), or "unread" (a release date that is not YYYY-MM-DD or YYYY-MM). A date given to the month
 * counts as the first day of that month.
 */
export function releaseRuleVerdict(releaseDate: unknown, rule: Pick<ReleaseExclusion, "from" | "before">, placeholders: readonly string[] = []): "out" | "kept" | "unread" {
  if (releaseDate === undefined || releaseDate === null || releaseDate === "") return "kept";
  if (typeof releaseDate !== "string" || !/^\d{4}-\d{2}(-\d{2})?$/.test(releaseDate)) return "unread";
  if (placeholders.includes(releaseDate)) return "kept";
  const day = releaseDate.length === 7 ? `${releaseDate}-01` : releaseDate;
  return (rule.from === undefined || day >= rule.from) && (rule.before === undefined || day < rule.before) ? "out" : "kept";
}

/** The day a limits row was measured: its `date`, else the date in the folder name of its `source`. */
function limitDate(limit: { date?: string | null; source: string }): string | undefined {
  return limit.date ?? /(\d{4}-\d{2}-\d{2})/.exec(limit.source)?.[1];
}

/**
 * Whether a models.dev `cost` lists a price above 0: some number in it, other than the conditions (`when`) and the
 * factors (`multipliers`), is not 0. A cost whose every price is 0 lists none.
 */
export function listsPrice(cost: Json): boolean {
  if (typeof cost === "number") return cost !== 0;
  if (Array.isArray(cost)) return cost.some(listsPrice);
  if (!isObject(cost)) return false;
  return Object.entries(cost).some(([key, value]) => key !== "when" && key !== "multipliers" && listsPrice(value));
}

/** The site a page is on, by its last two host labels (`docs.devin.ai` and `devin.ai` are one site). Null = no URL. */
export function siteOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase().split(".").slice(-2).join(".");
  } catch {
    return null;
  }
}

/**
 * Whether an entry providers.dev adds by hand to a subscription provider may exist, and why not. One rule:
 * an entry on a subscription is there because the model was evaluated on it (an evaluation of this provider and id in
 * the measurement file, or `measured` evidence of its own), or because the vendor's own model list names it and the
 * vendor's own page states its price: a `pricing` declaration billed `per_use`, with rules, and `documented` evidence
 * on the site of the provider's `doc`. A model the vendor lists without a price on its own page has no entry; it stays
 * in the listing. Null = the entry may exist. An API provider's added entries are not judged here.
 */
export function entryBasis(
  addition: Pick<AuthoredProvider, "id" | "access" | "doc">,
  model: Pick<AuthoredModel, "id" | "pricing" | "evidence">,
  context: { evaluated: boolean; listed: readonly string[] | undefined },
): { level: "error" | "warning"; code: "entry-without-basis" | "entry-not-listed"; message: string } | null {
  if (addition.access !== "subscription") return null;
  if (context.evaluated || model.evidence.some((item) => item.kind === "measured")) return null;
  const site = siteOf(addition.doc);
  const pricing = model.pricing;
  const priced = pricing?.billing === "per_use" && (pricing.rules?.length ?? 0) > 0;
  const ownPage = site !== null && (pricing?.evidence ?? []).some((item) => item.kind === "documented" && siteOf(item.url) === site);
  if (!priced || !ownPage) {
    return {
      level: "error",
      code: "entry-without-basis",
      message: `${addition.id}/${model.id} was not evaluated, so it needs the vendor's own price: a pricing declaration billed per_use, with rules, and documented evidence on ${site ?? "the site of the provider's doc page"}.`,
    };
  }
  if (!context.listed?.includes(model.id)) {
    return {
      level: "warning",
      code: "entry-not-listed",
      message: `${addition.id}/${model.id} was not evaluated and the vendor's own model list does not name it${context.listed ? "" : " (there is no list of this provider)"}: the entry is left out.`,
    };
  }
  return null;
}

/**
 * A cache run is published where it is the newest of its access method, client, model and setting (`latest`), or the
 * one that gives the setting's value (`stands`, groundtruth's counting rules: the newest that counts, where the newest
 * is held back), and was not taken with a client that lacked what the route needs.
 */
const published = (run: ObservedFile["cache"][number]): boolean => (run.latest === true || run.stands) && !run.lacks;

function newestDate(dates: (string | undefined)[]): string | undefined {
  return dates.filter((date): date is string => Boolean(date)).sort().at(-1);
}

export function resolve(input: ResolveInput): ResolveResult {
  const issues: Issue[] = [];
  const exclusions: Exclusion[] = [];
  const catalog: Catalog = {};
  const retentionDeclarations = new Map<PublishedModel, CacheRetention>();
  const pricingDeclarations = new Map<PublishedModel, NonNullable<AuthoredModel["pricing"]>>();
  /** What an override states of a price that no rule can say (`price_conditions`), with the rule's evidence. */
  const priceConditions = new Map<PublishedModel, { texts: string[]; evidence: Evidence[] }>();
  const controlDeclarations = new Map<PublishedModel, NonNullable<AuthoredModel["request_controls"]>>();
  /** providers.dev's statements of why a quantity has no value (an override's `unknown`), with the rule's evidence. */
  /** An override's statement of the default effort (`default_effort`), with its rule's evidence. */
  const effortStatements = new Map<PublishedModel, StatedEffort>();
  const unknownDeclarations = new Map<PublishedModel, Partial<Record<Exclude<SafeQuantity, "price">, { statement: UnknownStatement; evidence: readonly Evidence[] }>>>();

  // 1. The upstream baseline, untouched except for our namespaced block.
  for (const [id, upstream] of Object.entries(input.upstream)) {
    const provider = clone(upstream) as unknown as PublishedProvider;
    const access = classify(id, input.access);
    provider[NS] = { origin: "upstream", ...access } as unknown as Json;
    for (const model of Object.values(provider.models)) {
      model[NS] = { origin: "upstream", access: access.access } as unknown as Json;
    }
    catalog[id] = provider;
  }

  const lookup = (ref: string | null | undefined): PublishedModel | undefined => {
    const parts = ref ? splitRef(ref) : null;
    return parts ? catalog[parts.provider]?.models[parts.model] : undefined;
  };
  const upstreamChangedDate = (ref: string): string | null => input.upstreamChanged?.entries[ref]?.changed ?? input.upstreamDate ?? null;

  const inherit = (model: PublishedModel, from: string, target: string): void => {
    const source = lookup(from);
    if (!source) {
      issues.push({ level: "warning", code: "inherit-target-missing", target, message: `Nothing to inherit: ${from} is not in the catalog.` });
      return;
    }
    const fields: string[] = [];
    for (const field of IDENTITY_FIELDS) {
      if (source[field] !== undefined && model[field] === undefined) {
        (model as JsonObject)[field] = clone(source[field] as Json);
        fields.push(field);
      }
    }
    // An upstream entry at the lab itself is its own canonical model.
    if (model.canonical_id === undefined && source.canonical_id === undefined) {
      model.canonical_id = from;
      fields.push("canonical_id");
    }
    modelExt(model).inherited = { from, fields };
  };

  // 2. Providers and models we add.
  for (const addition of input.additions) {
    const access = {
      access: addition.access,
      access_basis: addition.access_basis,
      access_reviewed: true,
    };
    let provider = catalog[addition.id];
    if (provider) {
      issues.push({
        level: "warning",
        code: "addition-collides",
        target: addition.id,
        message: `Upstream now has a provider "${addition.id}". Our entry was merged over it; review and turn it into an override or rename it.`,
      });
      provider.name = addition.name;
      if (addition.doc) provider.doc = addition.doc;
      Object.assign(provExt(provider), access);
    } else {
      provider = { id: addition.id, name: addition.name, ...(addition.doc ? { doc: addition.doc } : {}), models: {} } as PublishedProvider;
      provider[NS] = { origin: "added", ...access } as unknown as Json;
      catalog[addition.id] = provider;
    }
    const extension = provExt(provider);
    extension.evidence = addition.evidence;
    if (addition.note) extension.note = addition.note;

    for (const authored of addition.models) {
      const target = `${addition.id}/${authored.id}`;
      const evaluated = Boolean(input.observed && [...input.observed.cache.filter((run) => published(run)), ...input.observed.limits].some((row) => row.model === authored.id && input.routes[row.route]?.provider === addition.id));
      const basis = entryBasis(addition, authored, { evaluated, listed: input.listed?.[addition.id] });
      if (basis) {
        issues.push({ ...basis, target });
        continue;
      }
      const reserved = Object.keys(authored.fields ?? {}).filter((key) => RESERVED.has(key));
      if (reserved.length > 0) {
        issues.push({ level: "error", code: "reserved-field", target, message: `Fields ${reserved.join(", ")} cannot be set by hand.` });
        continue;
      }
      const model = { id: authored.id, ...(clone(authored.fields ?? {}) as JsonObject) } as PublishedModel;
      if (authored.name) model.name = authored.name;
      model[NS] = { origin: "added", access: addition.access, evidence: authored.evidence } as unknown as Json;
      if (authored.inherits) inherit(model, authored.inherits, target);
      if (!model.name) model.name = authored.id;
      provider.models[authored.id] = model;
      if (authored.cache_retention) retentionDeclarations.set(model, authored.cache_retention);
      if (authored.pricing) pricingDeclarations.set(model, authored.pricing);
      if (authored.request_controls) controlDeclarations.set(model, authored.request_controls);
    }
  }

  // 3. Models that exist only because we measured them on a route upstream does not list.
  const observed = input.observed;
  const sourceUrl = (path: string): string => (observed ? `${observed.repository}/blob/main/${path}` : path);
  const unmapped = new Set<string>();
  const ensureMeasuredModel = (route: string, id: string, base: string | null | undefined, evidence: Evidence): string | null => {
    const mapped = input.routes[route];
    const provider = mapped ? catalog[mapped.provider] : undefined;
    if (!mapped || !provider) {
      if (!unmapped.has(route)) {
        unmapped.add(route);
        issues.push({
          level: "warning",
          code: "unmapped-route",
          target: route,
          message: `Measurements on route "${route}" have no provider to land on. Add it to data/authored/routes.yaml and data/authored/providers/.`,
        });
      }
      return null;
    }
    const ref = `${mapped.provider}/${id}`;
    if (!provider.models[id]) {
      const model = { id } as PublishedModel;
      model[NS] = { origin: "added", access: provExt(provider).access, evidence: [evidence] } as unknown as Json;
      if (base && lookup(base)) inherit(model, base, ref);
      else if (base) {
        // The measurement may name the canonical model rather than an entry: the lab's own entry is then found by its
        // canonical id (labEntry), and nothing else is taken from it.
        const canonical = Object.values(catalog).some((item) => Object.values(item.models).some((entry) => entry.canonical_id === base));
        if (canonical) model.canonical_id = base;
        else {
          issues.push({
            level: "warning",
            code: "base-model-unmatched",
            target: ref,
            message: `The base model "${base}" of ${ref} is neither an entry nor the canonical id of one: the entry has no canonical model and no reference price.`,
          });
        }
      }
      if (!model.name) model.name = id;
      provider.models[id] = model;
    }
    return ref;
  };

  if (observed) {
    // The base model of a measured model is the first any of its rows names, cache runs then limit evaluations: a
    // row with none (a later run's raw result may not carry it) does not leave the entry without its model.
    const baseOf = new Map<string, string>();
    for (const row of [...observed.cache.filter((run) => published(run) && !run.models_dev), ...observed.limits.filter((limit) => !limit.models_dev)]) {
      if (!row.base_model) continue;
      const key = `${row.route}/${row.model}`;
      const named = baseOf.get(key);
      if (named === undefined) baseOf.set(key, row.base_model);
      else if (named !== row.base_model) {
        issues.push({ level: "warning", code: "base-model-differs", target: key, message: `The measurements of ${row.model} on route ${row.route} name two base models, ${named} and ${row.base_model}. The first is used.` });
      }
    }
    for (const run of observed.cache) {
      if (!published(run) || run.models_dev) continue;
      ensureMeasuredModel(run.route, run.model, run.base_model || baseOf.get(`${run.route}/${run.model}`), { kind: "measured", url: sourceUrl(run.source), date: run.date });
    }
    for (const limit of observed.limits) {
      if (limit.models_dev) continue;
      const date = limitDate(limit);
      if (date) ensureMeasuredModel(limit.route, limit.model, limit.base_model || baseOf.get(`${limit.route}/${limit.model}`), { kind: "measured", url: sourceUrl(limit.source), date });
    }
  }

  // 3b. The catalog as it stands now, before any exclusion, recorded as plain rows for a part of the build that comes
  // after resolve() (design/pi-source.md, section k): pi's catalog is matched against it.
  const before: CatalogBefore = { providers: Object.keys(catalog), entries: [] };
  for (const [providerId, provider] of Object.entries(catalog)) {
    for (const [modelId, model] of Object.entries(provider.models)) {
      const api = model.api;
      const endpoints = typeof api === "object" && api !== null && !Array.isArray(api) ? Object.values(api) : [];
      const baseUrls = endpoints.flatMap((endpoint) => {
        if (typeof endpoint !== "object" || endpoint === null || Array.isArray(endpoint)) return [];
        const url = (endpoint as Record<string, unknown>).base_url;
        return typeof url === "string" ? [url] : [];
      });
      before.entries.push({ provider: providerId, model: modelId, base_urls: baseUrls });
    }
  }

  // 4. Our overrides and tombstones.
  for (const file of input.overrides) {
    const provider = catalog[file.provider];
    if (!provider) {
      issues.push({
        level: "warning",
        code: "orphan-override",
        target: file.provider,
        message: `Overrides for provider "${file.provider}" were not applied: it is not in the upstream snapshot or our additions.`,
      });
      continue;
    }
    if (file.exclude) {
      delete catalog[file.provider];
      exclusions.push({ kind: "provider", target: file.provider, leaves_out: null, reason: file.exclude.reason, date: null, evidence: publishEvidence(file.exclude.evidence), entries: Object.keys(provider.models).length });
      continue;
    }
    if (file.set) {
      const reserved = Object.keys(file.set).filter((key) => RESERVED.has(key));
      if (reserved.length > 0 || !file.set_reason || !file.set_evidence?.length) {
        issues.push({
          level: "error",
          code: reserved.length > 0 ? "reserved-field" : "invalid-authored",
          target: file.provider,
          message: reserved.length > 0 ? `Fields ${reserved.join(", ")} cannot be overridden.` : "A provider-level `set` needs `set_reason` and `set_evidence`.",
        });
      } else {
        applyPatch(provider, file.set as JsonObject, file.set_reason, file.set_evidence, file.provider, provExt(provider), issues);
      }
    }
    for (const rule of file.rules) {
      for (const id of rule.models ?? []) {
        const target = `${file.provider}/${id}`;
        const model = provider.models[id];
        if (!model) {
          issues.push({
            level: "warning",
            code: "orphan-override",
            target,
            message: `An override for ${target} was not applied: the entry is not in the upstream snapshot. Reason on file: ${rule.reason}`,
          });
          continue;
        }
        if (rule.exclude) {
          delete provider.models[id];
          exclusions.push({ kind: "entry", target, leaves_out: null, reason: rule.reason, date: null, evidence: publishEvidence(rule.evidence), entries: 1 });
          continue;
        }
        if (rule.cache_retention) retentionDeclarations.set(model, rule.cache_retention);
        if (rule.pricing) pricingDeclarations.set(model, rule.pricing);
        if (rule.price_conditions) {
          const stated = priceConditions.get(model) ?? { texts: [], evidence: [] };
          priceConditions.set(model, { texts: [...stated.texts, ...rule.price_conditions], evidence: [...stated.evidence, ...rule.evidence] });
        }
        if (rule.request_controls) controlDeclarations.set(model, [...new Map([...(controlDeclarations.get(model) ?? []), ...rule.request_controls].map((control) => [control.id, control])).values()]);
        if (rule.default_effort) effortStatements.set(model, { value: rule.default_effort, evidence: rule.evidence });
        if (rule.unknown) {
          const stated = { ...(unknownDeclarations.get(model) ?? {}) };
          for (const [quantity, statement] of Object.entries(rule.unknown) as [Exclude<SafeQuantity, "price">, UnknownStatement | undefined][]) if (statement) stated[quantity] = { statement, evidence: rule.evidence };
          unknownDeclarations.set(model, stated);
        }
        if (!rule.set) continue;
        const reserved = Object.keys(rule.set).filter((key) => RESERVED.has(key));
        if (reserved.length > 0) {
          issues.push({ level: "error", code: "reserved-field", target, message: `Fields ${reserved.join(", ")} cannot be overridden.` });
          continue;
        }
        applyPatch(model, rule.set as JsonObject, rule.reason, rule.evidence, target, modelExt(model), issues);
      }
    }
  }

  // 4a. Introductory prices of imported entries: the entry shows the price that follows (the owner's word,
  // 2026-11-30). Only the rules data/authored/introductory-prices.yaml names are folded, each as a correction of the
  // entry's cost with its reason and one evidence sentence. A named rule the import no longer has as written is not
  // folded: a warning, and the entry is published as models.dev gives it.
  // The folds applied, by entry: the comparison with models.dev reads models.dev's price with the same folds, since
  // the two agree on the price after the introduction (the owner's word, 2026-11-30).
  const foldedOf = new Map<string, IntroductoryFold[]>();
  // models.dev's cost before the first fold, by entry: the introductory price `pricing.introductory` states.
  const introductoryCost = new Map<string, Json>();
  for (const fold of input.introductory?.folds ?? []) {
    const slash = fold.entry.indexOf("/");
    const model = catalog[fold.entry.slice(0, slash)]?.models[fold.entry.slice(slash + 1)];
    const unmatched = (why: string): void => {
      issues.push({ level: "warning", code: "introductory-price-unmatched", target: fold.entry, message: `The introductory price data/authored/introductory-prices.yaml names for ${fold.entry} (${JSON.stringify(fold.when)}) was not folded: ${why}. The entry is published with models.dev's price as it is; review the fold.` });
    };
    if (!model || modelExt(model).origin !== "upstream") { unmatched("the entry is not in the models.dev import"); continue; }
    const folded = foldIntroductory(model.cost, fold);
    if ("problem" in folded) { unmatched(folded.problem); continue; }
    // This is providers.dev's correction, so its evidence date is when we wrote or reviewed the fold, not the
    // changing models.dev import date.
    const date = fold.date;
    // One correction of the whole cost, so that the entry's evidence has the sentence once.
    (modelExt(model).provenance ??= []).push({ path: "cost", op: "set", had_upstream: true, upstream: clone(model.cost as Json), value: clone(folded.cost), reason: fold.reason, evidence: [{ kind: "documented", url: "https://models.dev", date, note: introductoryNote(fold) }] });
    if (!foldedOf.has(fold.entry)) introductoryCost.set(fold.entry, clone(model.cost as Json));
    model.cost = folded.cost;
    foldedOf.set(fold.entry, [...(foldedOf.get(fold.entry) ?? []), fold]);
  }

  // 4b. Rules that select their entries by what is documented for them, after every correction is in. Such a rule
  // is a statement about the provider's API ("a request sets the cache lifetime with this field"), applied to each
  // entry that documents the lifetimes. It is not evidence about any one entry: the control carries its source, and
  // the entry is not marked as corrected or evaluated because of it. An entry named by a rule of its own keeps that.
  const providerWide = new Map<PublishedModel, Set<string>>();
  for (const file of input.overrides) {
    const provider = catalog[file.provider];
    if (!provider) continue;
    for (const rule of file.rules) {
      const select = rule.select;
      if (!select || !rule.request_controls) continue;
      const documents = (model: PublishedModel): boolean => {
        const caching = documentedCaching(model);
        const texts = caching.ttl[select.cache_mode];
        return caching.documented.modes[select.cache_mode].support === "supported" && (select.cache_ttl ?? []).every((ttl) => texts?.includes(ttl));
      };
      const matched = Object.entries(provider.models).filter(([id, model]) => (!select.models || select.models.includes(id)) && documents(model)).map(([, model]) => model);
      // A model the rule names and the selection does not reach is reported: gone from the catalog, or no longer documented so.
      for (const id of select.models ?? []) {
        const model = provider.models[id];
        if (model && documents(model)) continue;
        issues.push({
          level: "warning",
          code: "orphan-override",
          target: `${file.provider}/${id}`,
          message: `A rule for ${file.provider} names ${id}, which ${model ? `does not document ${select.cache_mode} caching${select.cache_ttl ? ` with ${select.cache_ttl.join(", ")}` : ""}` : "is not in the upstream snapshot"}. Reason on file: ${rule.reason}`,
        });
      }
      if (matched.length === 0 && !select.models) {
        issues.push({
          level: "warning",
          code: "orphan-override",
          target: `${file.provider}#select`,
          message: `A rule for ${file.provider} selects no entry (${select.cache_mode} caching${select.cache_ttl ? ` with ${select.cache_ttl.join(", ")}` : ""}). Reason on file: ${rule.reason}`,
        });
      }
      for (const model of matched) {
        const named = controlDeclarations.get(model) ?? [];
        const fresh = rule.request_controls.filter((control) => !named.some((item) => item.id === control.id));
        if (fresh.length === 0) continue;
        controlDeclarations.set(model, [...named, ...fresh]);
        const wide = providerWide.get(model) ?? providerWide.set(model, new Set()).get(model)!;
        for (const control of fresh) wide.add(control.id);
      }
    }
  }

  // 4c. Rules over the whole catalog, after every override: an override may correct what a rule reads (family, ids),
  // and an override that names an entry a rule leaves out stays valid. The rule removes entries at every provider,
  // imported, added or measured. An entry of the family with no version written anywhere is reported, not guessed.
  const ruledOut = new Map<string, string>();
  for (const rule of input.catalogRules?.exclude ?? []) {
    let removed = 0;
    for (const [providerId, provider] of Object.entries(catalog)) {
      for (const [id, model] of Object.entries(provider.models)) {
        const verdict = familyRuleVerdict(model, rule);
        const ref = `${providerId}/${id}`;
        if (verdict === "unread") {
          issues.push({
            level: "warning",
            code: "rule-version-unread",
            target: ref,
            message: `${ref} is of family ${String(model.family)}, but no version can be read next to "${[rule.word].flat().join('" or "')}" in its ${rule.read.join(", ")}, so the rule ${rule.id} cannot tell whether to leave it out. It is published. Correct its canonical_id with an override, or add the word it uses to the rule's aliases.`,
          });
        }
        if (verdict !== "out") continue;
        delete provider.models[id];
        ruledOut.set(ref, rule.id);
        removed += 1;
      }
    }
    exclusions.push({ kind: "rule", target: rule.id, leaves_out: rule.leaves_out, reason: rule.reason, date: rule.date, evidence: [], entries: removed });
  }
  // Rules by release date, after every family rule: they count only what is still there, so an entry is counted once.
  const unreadDates = new Set<string>();
  for (const rule of input.catalogRules?.exclude_released ?? []) {
    let removed = 0;
    for (const [providerId, provider] of Object.entries(catalog)) {
      for (const [id, model] of Object.entries(provider.models)) {
        const ref = `${providerId}/${id}`;
        const verdict = releaseRuleVerdict(model.release_date, rule, input.catalogRules?.placeholder_release_dates ?? []);
        if (verdict === "unread" && !unreadDates.has(ref)) {
          unreadDates.add(ref);
          issues.push({
            level: "warning",
            code: "rule-date-unread",
            target: ref,
            message: `The release_date of ${ref}, ${JSON.stringify(model.release_date)}, is not a day (YYYY-MM-DD) or a month (YYYY-MM), so the release rules cannot place it. It is published. Correct it with an override.`,
          });
        }
        if (verdict !== "out") continue;
        delete provider.models[id];
        ruledOut.set(ref, rule.id);
        removed += 1;
      }
    }
    exclusions.push({ kind: "rule", target: rule.id, leaves_out: rule.leaves_out, reason: rule.reason, date: rule.date, evidence: [], entries: removed });
  }
  // What an override said of an entry a rule then left out is moot, not a problem with the override.
  for (let index = issues.length - 1; index >= 0; index -= 1) {
    const issue = issues[index] as Issue;
    if ((issue.code === "orphan-override" || issue.code === "redundant-override" || issue.code === "introductory-price-unmatched") && ruledOut.has(issue.target.split("#")[0] as string)) issues.splice(index, 1);
  }

  // A richer cache control is also the source for the legacy cache representation and evaluation profiles.
  for (const [model, controls] of controlDeclarations) {
    const cache = controls.find((control) => control.id === "cache.retention");
    if (cache) retentionDeclarations.set(model, retentionFromControl(cache));
  }

  // 5. Measurements land on the entry they were taken on. They never replace a documented value.
  const evaluations = new Map<PublishedModel, CacheEvaluation[]>();
  // The proof of each published run (build only): the lifetime record publishes it per value.
  const runProofs = new Map<CacheEvaluation, CacheProof>();
  const findings = new Map<PublishedModel, CacheFinding[]>();
  if (observed) {
    const routeLabel = (route: string): string => observed.routes[route] ?? route;
    const unknownClients = new Set<string>();
    const clientOf = (client: string): { client: string; client_label: string } => {
      const named = input.labels?.clients[client];
      if (named) return { client: named.id, client_label: named.label };
      if (!unknownClients.has(client)) {
        unknownClients.add(client);
        issues.push({
          level: "warning",
          code: "unmapped-client",
          target: client,
          message: `Measurements name a client "${client}" that data/authored/measurement-labels.yaml does not describe. It is published as "other".`,
        });
      }
      return { client: OTHER_CLIENT.id, client_label: OTHER_CLIENT.label };
    };
    // The kind of a client (design/sources-side-by-side.md, 2.3): the measurements file's, where it states one (in
    // `client_kinds`, or as `kind` of the client's object in `clients`), else the labels file's. Where both state one
    // and they differ, the file's counts and the build says so. Null = neither states one: its evaluations feed nothing.
    const kindsSaid = new Set<string>();
    const clientKind = (client: string): ClientKind | null => {
      const described = observed.clients[client];
      const fromFile = observed.client_kinds?.[client] ?? (typeof described === "object" ? described.kind : undefined) ?? null;
      const fromLabels = input.labels?.clients[client]?.kind ?? null;
      if (fromFile !== null && fromLabels !== null && fromFile !== fromLabels && !kindsSaid.has(client)) {
        kindsSaid.add(client);
        issues.push({
          level: "warning",
          code: "client-kind-differs",
          target: client,
          message: `The measurements file gives client "${client}" the kind ${fromFile}; data/authored/measurement-labels.yaml gives it ${fromLabels}. The measurements file's kind is published and counts.`,
        });
      }
      return fromFile ?? fromLabels;
    };
    const omit = (input.labels?.omit_note_parts_mentioning ?? []).map((word) => word.toLowerCase());
    const publicNote = (note: string | undefined): string | undefined => {
      if (!note) return undefined;
      const kept = note
        .split(";")
        .map((part) => part.trim())
        .filter((part) => part && !omit.some((word) => part.toLowerCase().includes(word)));
      return kept.length > 0 ? kept.join("; ") : undefined;
    };
    const targetOf = (record: { route: string; model: string; models_dev?: string | null }): { ref: string; model?: PublishedModel } => {
      const mapped = input.routes[record.route];
      const ref = record.models_dev ?? (mapped ? `${mapped.provider}/${record.model}` : `${record.route}/${record.model}`);
      return { ref, model: lookup(ref) };
    };
    const orphaned = new Set<string>();
    const retiredTargets = new Set((input.retiredObservations?.entries ?? []).map((item) => item.entry));
    const orphan = (ref: string, route: string): void => {
      if (unmapped.has(route) || orphaned.has(ref)) return;
      orphaned.add(ref);
      const rule = ruledOut.get(ref);
      if (rule) {
        issues.push({
          level: "warning",
          code: "excluded-observation",
          target: ref,
          message: `Measurements for ${ref} were not published: the catalog rule ${rule} leaves the entry out.`,
        });
        return;
      }
      if (retiredTargets.has(ref)) return;
      issues.push({
        level: "warning",
        code: "orphan-observation",
        target: ref,
        message: `Measurements for ${ref} were not published: the entry is no longer in the catalog.`,
      });
    };

    // What sent a run's requests, with versions: the measurements file's, every key present, null where it gives none.
    const toolsOf = (tools: Record<string, string | null> | undefined): EvaluationTools => {
      const one = (key: keyof EvaluationTools): string | null => tools?.[key] ?? null;
      return { probe: one("probe"), client: one("client"), pi: one("pi"), pi_extension: one("pi_extension"), pi_provimux: one("pi_provimux"), provimux: one("provimux"), cliproxyapi: one("cliproxyapi"), transport: one("transport"), cache_warming: one("cache_warming") };
    };

    // A run's proof as the measurements file gives it, its clients named by their public ids and labels. The lifetime
    // record publishes the clients per value (`proofs`); each evaluation carries its own label and reasons (`proof`).
    const proofOf = (proof: ObservedProof): CacheProof => {
      const named = (client: string): ProofClient => clientOf(client);
      return {
        met: proof.met,
        clients_present: proof.clients_present.map(named),
        clients_missing: proof.clients_missing.map(named),
        not_applicable: Object.entries(proof.not_applicable ?? {}).map(([client, why]) => ({ ...named(client), why })),
        reasons: [...proof.reasons],
      };
    };

    for (const run of observed.cache) {
      // A run taken with a client that lacked what the route needs says nothing about the provider. The runs published
      // are the newest of each setting and the one that gives the setting's value (`stands`), where they differ.
      if (!published(run)) continue;
      const { ref, model } = targetOf(run);
      if (!model) {
        orphan(ref, run.route);
        continue;
      }
      const note = publicNote(run.note);
      const settings = (run.options ?? {}) as JsonObject;
      const asked = lifetimeAsked(settings);
      const declared = retentionDeclarations.get(model);
      const declaredProfile = (!asked || declared?.parameter?.name === asked.parameter)
        ? declared?.profiles.find((profile) => profile.value === (asked?.value ?? null))?.profile
        : undefined;
      const evaluation: CacheEvaluation = {
        id: run.id,
        route: run.route,
        route_label: routeLabel(run.route),
        ...clientOf(run.client),
        date: run.date,
        request_settings: settings,
        retention_profile: declaredProfile ?? profileOf(asked?.value ?? null, model),
        parameter: asked?.parameter ?? null,
        value: asked?.value ?? null,
        asked_by: lifetimeAskedBy(settings, run.added_by_proxy as JsonObject | undefined),
        // One result per exact age, the control first. An age with no check made has no result.
        results: [
          ...(run.control && run.control.total > 0 ? [cacheResult("control", 0, run.control.warm, run.control.total)] : []),
          ...(run.checks ?? []).filter((c) => c.total > 0).sort((a, b) => a.age_s - b.age_s).map((c) => cacheResult("timed", c.age_s, c.warm, c.total)),
        ],
        late_excluded: typeof run.late_excluded === "number" ? run.late_excluded : null,
        note: note ?? null,
        source: sourceUrl(run.source),
        client_kind: clientKind(run.client),
        tools: toolsOf(run.tools),
        // How the run counts is groundtruth's (its counting rules), read as it is: the site walks no check of its own.
        counts: run.counts,
        lifetime_s: run.all_warm_through_s,
        first_miss_s: run.first_miss_s,
        tested_from_s: run.tested_from_s,
        why_not: run.why_not,
        thin_ages_s: [...run.thin_ages_s],
        unchecked_documented_age_s: run.unchecked_documented_age_s,
        unchecked_between_s: run.unchecked_between_s ? [...run.unchecked_between_s] : null,
        setting_id: run.setting_id,
        stands: run.stands,
        added_by_proxy: (run.added_by_proxy ?? {}) as JsonObject,
        prompt_tokens: typeof run.prompt_tokens === "number" ? run.prompt_tokens : null,
        proof: run.proof ? { met: run.proof.met, reasons: [...run.proof.reasons] } : null,
      };
      if (run.proof) runProofs.set(evaluation, proofOf(run.proof));
      (evaluations.get(model) ?? evaluations.set(model, []).get(model)!).push(evaluation);
    }

    for (const limit of observed.limits) {
      const { ref, model } = targetOf(limit);
      if (!model) {
        orphan(ref, limit.route);
        continue;
      }
      const date = limitDate(limit);
      const limitNote = publicNote(limit.note);
      const tokens = (value: number | null | undefined): number | null => (typeof value === "number" ? value : null);
      const measured: MeasuredLimit = {
        route: limit.route,
        route_label: routeLabel(limit.route),
        ...clientOf(limit.client),
        context: positiveLimit(limit.context),
        output: positiveLimit(limit.output),
        input_accepted: tokens(limit.input_accepted),
        input_refused: tokens(limit.input_refused),
        input_read: tokens(limit.input_read),
        output_accepted: tokens(limit.output_accepted),
        note: limitNote ?? null,
        date: date ?? null,
        source: sourceUrl(limit.source),
        client_kind: clientKind(limit.client),
      };
      const extension = modelExt(model);
      extension.limits ??= {};
      (extension.limits.measured ??= []).push(measured);
      // On an entry we add there is no documented limit to keep apart from the measurement: the measured value is
      // the published one, and it is marked as measured. On an upstream entry the documented value stays.
      if (extension.origin === "added") {
        const limits = (isObject(model.limit) ? model.limit : (model.limit = {})) as JsonObject;
        for (const field of ["context", "output"] as const) {
          const value = measured[field];
          if (value === null || limits[field] !== undefined) continue;
          limits[field] = value;
          (extension.limits.from_measurement ??= []).push(field);
        }
        if (Object.keys(limits).length === 0) delete model.limit;
      }
    }

    // What the measurements file states of an entry's cache beyond its evaluations, in its words (since 1.14.0): the
    // runs of a vendor's own client that reported no cached token (left out of `cache`, marked in `excluded`), one
    // finding per client and mark; and the one lifetime a provider serves a model with (`served`), from runs of `cache`.
    const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
    const findingRun = (run: { id: string; date?: string; client?: string; source?: string }): CacheFindingRun => ({
      id: run.id, date: run.date as string, ...clientOf(run.client as string), source: sourceUrl(run.source as string),
    });
    const newestFirst = (a: CacheFindingRun, b: CacheFindingRun): number => byCharacters(b.date, a.date) || byCharacters(a.id, b.id);
    const add = (model: PublishedModel, finding: CacheFinding): void => {
      (findings.get(model) ?? findings.set(model, []).get(model)!).push(finding);
    };
    const silent = new Map<PublishedModel, Map<string, CacheFinding>>();
    for (const item of observed.excluded ?? []) {
      if (!item.no_cached_tokens) continue;
      const { ref, model } = targetOf(item as { route: string; model: string; models_dev?: string | null });
      if (!model) {
        orphan(ref, item.route as string);
        continue;
      }
      const run = findingRun(item);
      const key = JSON.stringify([run.client, item.mark]);
      const byKey = silent.get(model) ?? silent.set(model, new Map()).get(model)!;
      const finding = byKey.get(key);
      if (finding) finding.runs.push(run);
      else {
        const created: CacheFinding = { kind: "no_cached_tokens", retention_profile: profileOf(null, model), text: capital(item.mark as string), lifetime_s: null, client: run.client, client_label: run.client_label, runs: [run] };
        byKey.set(key, created);
        add(model, created);
      }
    }
    for (const item of observed.served ?? []) {
      const { ref, model } = targetOf(item);
      if (!model) {
        orphan(ref, item.route);
        continue;
      }
      const runs = item.runs.map((id) => observed.cache.find((run) => run.id === id && run.route === item.route && run.model === item.model));
      if (runs.some((run) => run === undefined)) {
        issues.push({
          level: "warning",
          code: "served-run-missing",
          target: ref,
          message: `The measurements file says of ${ref} "${item.text}" from runs of which ${item.runs.filter((_, at) => runs[at] === undefined).join(", ")} are not among its cache runs of that route and model. The statement is not published.`,
        });
        continue;
      }
      add(model, { kind: "served_lifetime", retention_profile: profileOf(null, model), text: capital(item.text), lifetime_s: item.ttl_s, client: null, client_label: null, runs: runs.map((run) => findingRun(run!)) });
    }
    for (const list of findings.values()) {
      for (const finding of list) finding.runs.sort(newestFirst);
      list.sort((a, b) => (a.kind === b.kind ? byCharacters(a.text, b.text) : a.kind === "no_cached_tokens" ? -1 : 1));
    }
  }

  /**
   * The API entry of a lab's own provider for the canonical model of `model`: the entry with that very id, else the
   * first by id whose canonical model it is. Null where the lab is not in the catalog, is not reached by API key, or lists no price for it. An
   * entry whose every listed price is 0 (a free trial, say) is no list price, and is not taken.
   */
  const labEntry = (model: PublishedModel): string | null => {
    const canonical = typeof model.canonical_id === "string" ? model.canonical_id : null;
    const parts = canonical ? splitRef(canonical) : null;
    const provider = parts ? catalog[parts.provider] : undefined;
    if (!parts || !provider || provExt(provider).access !== "api") return null;
    // The entry of that very id counts whatever canonical model it names itself.
    const serving = Object.values(provider.models).filter((item) => item !== model && isObject(item.cost) && listsPrice(item.cost) && (item.id === parts.model || (typeof item.canonical_id === "string" ? item.canonical_id : `${parts.provider}/${item.id}`) === canonical));
    const chosen = serving.find((item) => item.id === parts.model) ?? serving.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0];
    return chosen ? `${parts.provider}/${chosen.id}` : null;
  };

  // The draft record of every entry as it stands before step 6 publishes them: step 6 reads the corrections and the
  // evidence of the entry whose price a subscription entry refers to, whichever of the two is published first.
  const drafts = new Map<PublishedModel, DraftModel>();
  for (const provider of Object.values(catalog)) {
    for (const model of Object.values(provider.models)) {
      normalizeLimits(model);
      drafts.set(model, modelExt(model));
    }
  }
  /** The newest of dated sources, and its URL; the first listed among equals. */
  const newestSource = (sources: readonly { date?: string | null; url: string }[]): Dated => {
    let best: Dated = { date: null, evidence_url: null };
    for (const source of sources) if (source.date && (best.date === null || source.date > best.date)) best = { date: source.date, evidence_url: source.url };
    return best;
  };
  /** One reading of an entry (design/sources-side-by-side.md, 2.3). Without an entry, every quantity states nothing. */
  const readingOf = (model: JsonObject | undefined, fromMeasurement: readonly string[], pricing: Pricing | null): EntryReading => {
    const limit = model && isObject(model.limit) ? model.limit : {};
    const window = model ? documentedInput(limit, fromMeasurement) : null;
    const output = fromMeasurement.includes("output") ? null : positiveLimit(limit.output);
    const items = model ? documentedItems(documentedCaching(model), () => ({ source: "models.dev", date: null })) : [];
    const lowestOf = (profile: "short" | "long"): number | null => {
      const values = items.filter((item) => item.retention_profile === profile).map((item) => item.lifetime_s);
      return values.length > 0 ? Math.min(...values) : null;
    };
    const parts = pricing ? priceParts(pricing) : null;
    return {
      input_window: window ? { value: window.tokens, field: window.field } : null,
      max_output: output,
      cache_short: lowestOf("short"),
      cache_long: lowestOf("long"),
      price: parts && pricing ? { parts, rules: pricing.rules } : null,
    };
  };
  /** The entry as models.dev has it, before any override. Undefined on an entry providers.dev adds. */
  const importedOf = (providerId: string, model: PublishedModel): JsonObject | undefined =>
    drafts.get(model)?.origin === "upstream" ? (input.upstream[providerId]?.models[model.id] as JsonObject | undefined) : undefined;

  // What the providers' own documentation states (docs/design/provider-docs-source.md): each record of a set compiled
  // once into an entry of the models.dev v2 shape, read by `readingOf` like the imported and the published entry. A
  // record whose price `docsCost` refuses fails the build, naming the model. A set speaks for its own providers only.
  // The one rule beside a hand correction: the documentation speaks only for an entry no one corrected by hand. Where
  // the overrides hold anything at all for an entry (a rule that names it, whatever the rule says), the documentation
  // states nothing of it: no value, no source, no cache field, no price for the entries that refer to its price. It is
  // decided from the override files as written (`input.overrides`), never from what a merge made of them; a `select`
  // rule names no entry and declares a request control only. The build prints one notice for such an entry instead.
  interface Documented { file: ProviderDocsFile; modelId: string; authored: DocsRecord; record: DocsRecord; entry: JsonObject; check?: ProviderDocsSetCheck; withdrawn?: ReturnType<typeof applyDocsCheck>["withdrawn"] }
  const documentedBy = new Map<string, Documented>();
  const handCorrected = new Set(input.overrides.flatMap((file) => file.rules.flatMap((rule) => (rule.models ?? []).map((modelId) => `${file.provider}/${modelId}`))));
  const notApplied = new Map<string, Documented>();
  for (const file of input.providerDocs ?? []) {
    const setCheck = input.providerDocsCheck?.sets[file.id];
    for (const [pageId, page] of Object.entries(file.pages)) {
      const checked = activePageCheck(file, pageId, setCheck);
      if (!checked) continue;
      if (checked.status === "unreadable") {
        const controls = [...new Set(checked.unreadable.map((item) => item.control).filter((value): value is string => Boolean(value)))];
        const first = checked.unreadable[0]?.reason ?? (checked.outcome === "fetch_failed" ? "could not be fetched" : "could not be read");
        const extra = checked.unreadable.length > 1 ? ` (+${checked.unreadable.length - 1} more)` : "";
        const controlNote = controls.length > 0 ? ` Controls affected: ${controls.join(", ")}.` : "";
        const label = checked.outcome === "fetch_failed" ? "could not be fetched" : "could not be read without doubt";
        issues.push({
          level: "warning",
          code: "provider-docs-unreadable",
          target: `${file.id}#${pageId}`,
          message: `${file.name} page ${page.url} ${label} (${first}${extra}).${controlNote} Existing authored values stand with their last confirmed/read date.`,
        });
      }
    }
    const modelEntries = Object.entries(file.models);
    for (const [modelId, authoredRecord] of modelEntries) {
      const compiledAuthored = docsEntry(authoredRecord);
      if (compiledAuthored.error !== null) {
        issues.push({ level: "error", code: "provider-docs-refused", target: `data/authored/provider-docs (${file.id})#${modelId}`, message: `The price of ${modelId} in ${file.id} cannot be read as a price: ${compiledAuthored.error}.` });
        continue;
      }
      const checked = applyDocsCheck(file, modelId, authoredRecord, setCheck);
      const compiled = checked.withdrawn.length > 0 ? docsEntry(checked.record) : compiledAuthored;
      for (const provider of file.providers) {
        const ref = `${provider}/${modelId}`;
        if (!catalog[provider]?.models[modelId]) {
          issues.push({ level: "warning", code: "provider-docs-orphan", target: ref, message: `${file.id} has a record for ${modelId}, and ${provider} has no such entry. Remove the record, or name its rows under not_taken.` });
        } else if (handCorrected.has(ref)) {
          notApplied.set(ref, { file, modelId, authored: authoredRecord, record: authoredRecord, entry: compiledAuthored.entry, withdrawn: checked.withdrawn, ...(setCheck ? { check: setCheck } : {}) });
          for (const dropped of checked.withdrawn) {
            issues.push({
              level: "warning",
              code: "provider-docs-withdrawn",
              target: `${ref}#${dropped.quantity}`,
              message: `${file.name} ${dropped.quantity} for ${ref} differs on the live page (${dropped.detail}; ${dropped.url}). A hand override governs the published entry; review both the override and ${file.id}.`,
            });
          }
        } else {
          documentedBy.set(ref, { file, modelId, authored: authoredRecord, record: checked.record, entry: compiled.entry, ...(setCheck ? { check: setCheck } : {}) });
          for (const dropped of checked.withdrawn) {
            issues.push({
              level: "warning",
              code: "provider-docs-withdrawn",
              target: `${ref}#${dropped.quantity}`,
              message: `${file.name} ${dropped.quantity} for ${ref} was withdrawn because the live page differs (${dropped.detail}; ${dropped.url}). The next source supplies the value until ${file.id} is updated.`,
            });
          }
        }
      }
    }
    // Quote-only sets (e.g. claude-code-docs) guard override sentences and intentionally declare no model records.
    if (modelEntries.length > 0) {
      for (const provider of file.providers) {
        for (const modelId of Object.keys(catalog[provider]?.models ?? {}).sort()) {
          if (!Object.hasOwn(file.models, modelId) && !Object.hasOwn(file.unrecorded, modelId)) {
            issues.push({ level: "warning", code: "provider-docs-unrecorded", target: `${provider}/${modelId}`, message: `${provider}/${modelId} is an entry of a provider ${file.id} speaks for, and the file has no record of it. Read its pages into the file.` });
          }
        }
      }
    }
    for (const modelId of Object.keys(file.unrecorded).sort()) {
      for (const provider of file.providers) {
        const providerModels = catalog[provider]?.models;
        if (!providerModels || !Object.hasOwn(providerModels, modelId)) {
          issues.push({ level: "notice", code: "provider-docs-unrecorded-orphan", target: `${provider}/${modelId}`, message: `${file.id} lists ${modelId} under unrecorded, and ${provider} has no such entry. Remove it from unrecorded.` });
        }
      }
    }
  }
  /** The note of the price where the documentation gives it. */
  const docsNote = (documented: Documented, reference: string | null): string =>
    reference
      ? `The price ${documented.file.name} states for ${reference}: the API list price this subscription entry refers to. Rules are in the order models.dev applies them.`
      : `The price ${documented.file.name} states for this entry. Rules are in the order models.dev applies them: base prices, overrides in their order, then multipliers.`;

  // 6. Deterministic order, and every record published with all of its keys.
  const sorted: Catalog = {};
  for (const id of Object.keys(catalog).sort()) {
    const provider = catalog[id] as PublishedProvider;
    for (const model of Object.values(provider.models)) {
      const extension = modelExt(model);
      // Every entry gets the same cache record: what a request can ask for, the lifetime record, and the evaluations
      // under it. The sums and percentages are made here, once; pages and API answers only pass them on. The
      // evaluations are listed newest first, then by id, in plain character order (never the locale's).
      const own = (evaluations.get(model) ?? []).sort((a, b) => byCharacters(b.date, a.date) || byCharacters(a.id, b.id));
      const declaration = retentionDeclarations.get(model);
      const caching = documentedCaching(model);
      const documented = caching.documented;
      const ref = `${id}/${model.id}`;
      const importedDate = extension.origin === "upstream" ? upstreamChangedDate(ref) : null;
      // The minimum and the breakpoints of the explicit cache are the provider's documentation's where it states them
      // (D5): they are no safe quantity, so the record has one value each, and a difference with the entry is a warning.
      const docsOwn = documentedBy.get(ref);
      const docsCache = docsOwn?.record.cache;
      if (docsCache) {
        const explicit = documented.modes.explicit;
        for (const key of ["min_tokens", "max_breakpoints"] as const) {
          const stated = docsCache[key];
          if (stated === undefined) continue;
          if (explicit[key] !== null && explicit[key] !== stated) {
            issues.push({ level: "warning", code: "provider-docs-differs", target: `${ref}#cache.${key}`, message: `${docsOwn.file.name} states ${key} ${stated} for ${ref}; the entry has ${explicit[key]}. The documentation's value is published.` });
          }
          explicit[key] = stated;
        }
      }
      const cacheSources = [
        ...(extension.origin === "added" ? extension.evidence ?? [] : []),
        ...(extension.provenance ?? []).filter((change) => change.path === "capabilities" || change.path === "capabilities.cache" || change.path.startsWith("capabilities.cache.")).flatMap((change) => change.evidence),
      ];
      const cacheEvidence: RetentionEvidence[] = cacheSources.flatMap((source) => source.kind === "listed" ? [] : [{ ...source, kind: source.kind, note: source.note ?? "Source for this entry's cache capabilities." }]);
      if (extension.origin === "upstream") cacheEvidence.unshift({ kind: "documented", url: "https://models.dev", date: importedDate, note: "Cache capabilities imported from models.dev; any corrections are recorded in provenance." });
      const retention = retentionOf(documented, cacheEvidence, declaration);
      /** Where a field of `owner` comes from: the models.dev import, or providers.dev's own sources for it. */
      const sourcesOf = (owner: PublishedModel, ownerRef: string, field: string, imported: string, except: (path: string) => boolean = () => false): RetentionEvidence[] => {
        const ownerExtension = modelExt(owner);
        const sources: RetentionEvidence[] = [
          ...(ownerExtension.origin === "added" ? ownerExtension.evidence ?? [] : []),
          ...(ownerExtension.provenance ?? []).filter((change) => !except(change.path) && (change.path === field || change.path.startsWith(`${field}.`) || field.startsWith(`${change.path}.`))).flatMap((change) => change.evidence),
        ].flatMap((source) => source.kind === "listed" ? [] : [{ kind: source.kind, url: source.url, date: source.date, note: source.note ?? `Source for ${field}.` }]);
        if (ownerExtension.origin === "upstream") sources.unshift({ kind: "documented", url: "https://models.dev", date: upstreamChangedDate(ownerRef), note: imported });
        return sources;
      };
      // Plan access and billing are independent. Unless the entry has its vendor's own price, its rates are
      // the named API entry's list price or the lab's API price for its canonical model.
      const declaredPrice = pricingDeclarations.get(model);
      const ownPrice = declaredPrice?.billing === "per_use" || (extension.origin === "added" && model.cost !== undefined);
      const named = extension.inherited?.from;
      const namedModel = lookup(named);
      const namedReference = namedModel && modelExt(namedModel).access === "api" && isObject(namedModel.cost) && listsPrice(namedModel.cost) ? named : null;
      const reference = extension.access !== "subscription" || ownPrice ? null : namedReference ?? labEntry(model);
      const priced = (reference ? lookup(reference) : undefined) ?? model;
      const pricedRef = reference ?? ref;
      if (reference && priced.cost !== undefined) {
        model.cost = clone(priced.cost);
        if (extension.inherited?.from === reference) extension.inherited.fields.push("cost");
      }
      const sourceDeclaration = reference ? pricingDeclarations.get(priced) : undefined;
      const priceDeclaration = declaredPrice ?? (sourceDeclaration ? { ...sourceDeclaration, billing: "reference" as const, reference_ref: reference } : undefined);
      const priceNote = reference
        ? `The cost models.dev records for ${reference}: the API list price this subscription entry refers to. Rules are in the order models.dev applies them.`
        : "The cost models.dev records for this entry. Rules are in the order models.dev applies them: base prices, overrides in their order, then multipliers.";
      const pricing = pricingOf(priced, extension.access, reference, sourcesOf(priced, pricedRef, "cost", priceNote), priceDeclaration, ownPrice);
      if (extension.access === "subscription" && extension.origin === "added" && declaredPrice?.billing === "per_use" && model.cost === undefined) {
        const cost = declaredTextCost(priceParts(pricing));
        if (cost !== undefined) model.cost = cost;
      }
      // An all-zero import on an unpriced plan is a placeholder for the plan, not a rate.
      if (pricing.billing === "not_applicable" && extension.access === "subscription" && isObject(model.cost) && !listsPrice(model.cost)) delete model.cost;
      // What the source states of the price beyond its rules: the priced entry's, so a reference carries those of the
      // API entry it refers to, then what its own provider states of that price for the entry (a subscription's
      // terms: when its tokens are billed at those rates). Its evidence is the price's evidence too.
      const ownConditions = priced === model ? undefined : priceConditions.get(model);
      const pricedConditions = priceConditions.get(priced);
      const conditions = ownConditions && pricedConditions
        ? { texts: [...pricedConditions.texts, ...ownConditions.texts], evidence: [...pricedConditions.evidence, ...ownConditions.evidence] }
        : ownConditions ?? pricedConditions;
      /** A price with what providers.dev states of it beyond its rules (`price_conditions`), and their evidence. */
      const withConditions = (stated: Pricing, from: Pricing | null = null): Pricing => {
        if (from) stated.introductory = from.introductory;
        if (!conditions || stated.rules === null) return stated;
        stated.conditions = [...conditions.texts];
        for (const source of conditions.evidence) {
          if (!stated.evidence.some((item) => item.kind === source.kind && item.url === source.url && item.date === source.date && item.note === (source.note ?? ""))) stated.evidence.push({ kind: source.kind, url: source.url, date: source.date, note: source.note ?? "" });
        }
        return stated;
      };
      withConditions(pricing);
      // The introductory price the rates follow, where providers.dev folded one into the priced entry's cost (step
      // 4a): from which day the rates are the price, and the text price until then. A reference carries that of the
      // API entry it refers to. A declared price folds nothing.
      const folds = priceDeclaration ? undefined : foldedOf.get(pricedRef);
      if (folds && pricing.rules !== null) pricing.introductory = introductoryPrice(folds, introductoryCost.get(pricedRef));
      // A correction of the default effort is the evidence of providers_dev.effort, and of no request control.
      const requestControls = controlsOf(model, retention, sourcesOf(model, ref, "capabilities", "Imported capabilities; corrections are recorded in providers_dev.provenance.", (path) => path === "capabilities.reasoning.default" || path.startsWith("capabilities.reasoning.default.")), controlDeclarations.get(model));
      // A declaration made for this entry by name is evidence about the entry. One that reached it through a
      // provider-wide selection is not: its source stays with the control.
      const wide = providerWide.get(model);
      const declared = [
        ...(declaration && !wide?.has("cache.retention") ? declaration.evidence : []),
        ...(pricingDeclarations.get(model)?.evidence ?? []),
        ...(controlDeclarations.get(model) ?? []).filter((control) => !wide?.has(control.id)).flatMap((control) => control.evidence),
      ].flatMap((source): Evidence[] => (source.date === null ? [] : [{ kind: source.kind, url: source.url, date: source.date, note: source.note }]));
      const evidence: Evidence[] = [...(extension.evidence ?? [])];
      for (const source of declared) {
        if (!evidence.some((item) => item.kind === source.kind && item.url === source.url && item.date === source.date && (item.note ?? null) === (source.note ?? null))) evidence.push(source);
      }
      // Where a documented lifetime comes from: a providers.dev correction of the cache capabilities, an entry
      // providers.dev added (its evidence, with that of the declarations made for it by name), or the models.dev
      // import. Null = the "does not cache" item.
      const lifetimeSource = (mode: CacheMode | null): { source: LifetimeSource; date: string | null } => {
        const field = mode ? `capabilities.cache.${mode}.ttl` : null;
        const corrections = (extension.provenance ?? []).filter((change) =>
          field
            ? change.path === field || change.path.startsWith(`${field}.`) || ["capabilities", "capabilities.cache", `capabilities.cache.${mode}`].includes(change.path)
            : change.path === "capabilities" || change.path === "capabilities.cache" || change.path.startsWith("capabilities.cache."),
        );
        if (corrections.length > 0) return { source: "providers.dev", date: newestDate(corrections.flatMap((change) => change.evidence.map((source) => source.date))) ?? null };
        if (extension.origin === "added") return { source: "providers.dev", date: newestDate(evidence.filter((source) => source.kind !== "listed").map((source) => source.date)) ?? null };
        return { source: "models.dev", date: importedDate };
      };
      for (const mode of ["implicit", "explicit"] as const) {
        for (const text of caching.ttl[mode] ?? []) {
          if (lifetimeSeconds(text) !== undefined) continue;
          issues.push({
            level: "notice",
            code: "unparsed-lifetime",
            target: `${ref}#capabilities.cache.${mode}.ttl`,
            message: `"${text}" in capabilities.cache.${mode}.ttl of ${ref} is not a whole number of seconds above 0 written as one number and one unit. It is published as imported and is no documented lifetime.`,
          });
        }
      }
      const cache: EntryCache = {
        documented,
        retention,
        lifetime: cacheLifetime(caching, own, lifetimeSource, extension.access, (evaluation) => runProofs.get(evaluation) ?? null),
        evaluations: own,
        findings: findings.get(model) ?? [],
      };
      // The lifetime an option of the retention control asks for is kept equal to the documented lifetime of its profile.
      for (const control of requestControls.items.filter((item) => item.id === "cache.retention")) {
        for (const option of control.options ?? []) {
          const asked = option.attributes?.retention_s;
          const profile = option.attributes?.profile;
          if (typeof asked !== "number" || (profile !== "short" && profile !== "long")) continue;
          const documentedS = cache.lifetime[profile].documented_s;
          if (asked === documentedS) continue;
          issues.push({
            level: "notice",
            code: "retention-lifetime-differs",
            target: `${ref}#request_controls.cache.retention`,
            message: `The ${profile} option ${JSON.stringify(option.value)} of the cache.retention control of ${ref} has retention_s ${asked}; the documented ${profile} lifetime is ${documentedS ?? "not documented"}. Correct one of the two with an override.`,
          });
        }
      }
      // The documentation's authored lifetimes and default are checked against the entry's retention control, which stays
      // the override it is (D5): where the two part, the build fails, naming both. Checked before live-page withdrawal so
      // a withdrawn lifetime never breaks the deploy.
      const authoredDocsCache = docsOwn?.authored.cache;
      if (authoredDocsCache && (authoredDocsCache.lifetimes || authoredDocsCache.default)) {
        for (const control of requestControls.items.filter((item) => item.id === "cache.retention")) {
          const options = (control.options ?? []).map((option) => option.value);
          const parts: string[] = [];
          if (authoredDocsCache.lifetimes && JSON.stringify([...authoredDocsCache.lifetimes].sort()) !== JSON.stringify([...options].map(String).sort())) parts.push(`lifetimes ${authoredDocsCache.lifetimes.join(", ")} against the options ${options.map(String).join(", ")}`);
          if (authoredDocsCache.default && control.default?.value !== authoredDocsCache.default) parts.push(`default ${authoredDocsCache.default} against ${String(control.default?.value ?? "none")}`);
          if (parts.length > 0) issues.push({ level: "error", code: "provider-docs-control", target: `${ref}#request_controls.cache.retention`, message: `${docsOwn!.file.id} and the cache.retention control of ${ref} part: ${parts.join("; ")}. Correct one of the two.` });
        }
      }
      // The input window: the documented input unless a counted limit evaluation clearly contradicts it, else the
      // measured value, else null (design/usable-input-window.md). Where a documented value comes from: a providers.dev
      // correction of the field read or of the whole limit, an entry providers.dev added (the newest of its published
      // evidence, of any kind), or the models.dev import.
      const measuredLimits = extension.limits?.measured ?? [];
      const fromMeasurement = extension.limits?.from_measurement ?? [];
      const limitSource = (field: DocumentedField): { source: LimitSource; date: string | null } => {
        const corrections = (extension.provenance ?? []).filter((change) => change.path === field || change.path === "limit");
        if (corrections.length > 0) return { source: "providers.dev", date: newestDate(corrections.flatMap((change) => change.evidence.map((source) => source.date))) ?? null };
        if (extension.origin === "added") return { source: "providers.dev", date: newestDate(evidence.map((source) => source.date)) ?? null };
        return { source: "models.dev", date: importedDate };
      };
      const entryWindow = inputWindow(model.limit, fromMeasurement, measuredLimits, limitSource, extension.access);
      for (const limit of measuredLimits) {
        if ((limit.input_accepted === null && limit.input_refused === null) || windowMeasurement(limit) !== null) continue;
        const stated = [limit.input_accepted !== null ? `input_accepted ${limit.input_accepted}` : null, limit.input_refused !== null ? `input_refused ${limit.input_refused}` : null, limit.context !== null ? `context ${limit.context}` : null].filter(Boolean).join(", ");
        issues.push({
          level: "notice",
          code: "limit-not-counted",
          target: `${ref}#limits`,
          message: `The limit evaluation of ${ref} by ${limit.client} on ${limit.route}${limit.date ? ` (${limit.date})` : ""} states ${stated}, and gives no input window: no input accepted below a refusal, no window named by the route, no input read to the end. It is published in limits.measured and counts for nothing.`,
        });
      }
      const verified = newestDate([
        ...evidence.map((e) => e.date),
        ...(extension.provenance ?? []).flatMap((p) => p.evidence.map((e) => e.date)),
        ...own.map((m) => m.date),
        ...(extension.limits?.measured ?? []).map((m) => m.date ?? undefined),
      ]);
      // The safe values (design/sources-side-by-side.md): what providers.dev measured, what it states of its own and
      // models.dev, each read from the entry; what models.dev states is read from the entry as imported, before any override.
      const draftOwn = drafts.get(model)!;
      const correctionsOf = (owner: DraftModel, touches: (path: string) => boolean): Dated =>
        newestSource((owner.provenance ?? []).filter((change) => touches(change.path)).flatMap((change) => change.evidence));
      const addedOwn = (owner: DraftModel, listed: boolean): Dated =>
        newestSource([...(owner.evidence ?? []), ...declared].filter((source) => listed || source.kind !== "listed"));
      // A correction of the field comes first, on an added entry too (as `lifetimeSource` and `limitSource` read it):
      // its evidence is what the value rests on. An added entry with no correction of the field: its own evidence.
      const ownOf = (touches: (path: string) => boolean, listed: boolean): Dated => {
        const corrected = correctionsOf(draftOwn, touches);
        return extension.origin === "added" && corrected.date === null ? addedOwn(draftOwn, listed) : corrected;
      };
      // The price is the entry's whose price it is: on a subscription entry, the API entry it refers to (2.4).
      const priceDraft = drafts.get(priced);
      const ownerParts = priced === model ? { provider: id, model: model.id } : splitRef(reference ?? "");
      const importedOwner = ownerParts && priceDraft?.origin === "upstream" ? (input.upstream[ownerParts.provider]?.models[ownerParts.model] as JsonObject | undefined) : undefined;
      const priceOwn: Dated = (() => {
        const declaration = pricingDeclarations.get(priced)?.evidence ?? [];
        if (!priceDraft) return { date: null, evidence_url: null };
        if (priceDraft.origin === "added") return newestSource([...(priceDraft.evidence ?? []), ...declaration].filter((source) => source.kind !== "listed"));
        return newestSource([...(priceDraft.provenance ?? []).filter((change) => change.path === "cost" || change.path.startsWith("cost.")).flatMap((change) => change.evidence), ...declaration]);
      })();
      const ownDates: Record<SafeQuantity, Dated> = {
        input_window: ownOf((path) => ["limit", "limit.input", "limit.context"].includes(path), true),
        max_output: ownOf((path) => ["limit", "limit.output"].includes(path), true),
        cache_short: ownOf((path) => path === "capabilities" || path === "capabilities.cache" || path.startsWith("capabilities.cache."), false),
        cache_long: ownOf((path) => path === "capabilities" || path === "capabilities.cache" || path.startsWith("capabilities.cache."), false),
        price: priceOwn,
      };
      const imported = importedOf(id, model);
      // models.dev's price after the introductory rules providers.dev folds (step 4a), so that a fold alone is no
      // disagreement; any other difference still is one.
      const importedPriced = ((): JsonObject | undefined => {
        const applied = ownerParts ? foldedOf.get(`${ownerParts.provider}/${ownerParts.model}`) : undefined;
        if (!importedOwner || !applied) return importedOwner;
        let cost: Json | undefined = importedOwner.cost;
        for (const fold of applied) {
          const folded = foldIntroductory(cost, fold);
          if ("cost" in folded) cost = folded.cost;
        }
        return { ...importedOwner, cost: cost as Json };
      })();
      const importedPrice = importedPriced ? pricingOf(importedPriced, extension.access, reference, [], undefined, ownPrice) : null;
      const contextOf = isObject(model.limit) && !fromMeasurement.includes("context") ? positiveLimit(model.limit.context) : null;
      const kindOf = (profile: "short" | "long"): ClientKind | null => cache.lifetime.lifetimes.find((item) => item.retention_profile === profile && item.chosen)?.client_kind ?? null;
      // The entry as its provider's documentation states it (D3): its own record for the limits and the lifetimes; for
      // the price, the record of the entry whose price it is, so a subscription entry has the documented price of the
      // API entry it refers to and no documented limit. An entry with its own price declared gets none.
      const docsPriced = ownerParts && !ownPrice ? documentedBy.get(`${ownerParts.provider}/${ownerParts.model}`) : undefined;
      const docsPriceAt = docsPriced ? docsDates(docsPriced.file, docsPriced.record, docsPriced.check, docsPriced.modelId).price : null;
      const docsPricing = docsPriced && docsPriceAt?.evidence_url && docsPriced.entry.cost !== undefined
        ? pricingOf(docsPriced.entry, extension.access, reference, [{ kind: "documented", url: docsPriceAt.evidence_url, date: docsPriceAt.date, note: docsNote(docsPriced, reference) }])
        : null;
      const ownReading = docsOwn && extension.access !== "subscription" ? readingOf(docsOwn.entry, [], null) : null;
      const documentedReading: EntryReading | null =
        ownReading || docsPricing
          ? {
              input_window: ownReading?.input_window ?? null,
              max_output: ownReading?.max_output ?? null,
              cache_short: ownReading?.cache_short ?? null,
              cache_long: ownReading?.cache_long ?? null,
              price: docsPricing ? readingOf(undefined, [], docsPricing).price : null,
            }
          : null;
      const noDate: Dated = { date: null, evidence_url: null };
      const ownAt = docsOwn ? docsDates(docsOwn.file, docsOwn.record, docsOwn.check, docsOwn.modelId) : null;
      const documentedAt: Record<SafeQuantity, Dated> = {
        input_window: ownAt?.input_window ?? noDate,
        max_output: ownAt?.max_output ?? noDate,
        cache_short: ownAt?.cache_short ?? noDate,
        cache_long: ownAt?.cache_long ?? noDate,
        price: docsPriceAt ?? noDate,
      };
      const importedReading: EntryReading = { ...readingOf(imported, [], null), price: readingOf(undefined, [], importedPrice).price };
      for (const quantity of docsDiffer({ documented: documentedReading, imported: importedReading })) {
        issues.push({ level: "warning", code: "provider-docs-differs", target: `${ref}#safe.${quantity}`, message: `${(docsOwn ?? docsPriced)!.file.name} and models.dev state another ${quantity} for ${ref} (${documentedAt[quantity].evidence_url ?? "no page"}). The documentation's value is published.` });
      }
      // The documentation of an entry corrected by hand: not applied, and said once, with each value where it and the
      // published entry differ. Its value is never published.
      const silenced = notApplied.get(ref);
      if (silenced) {
        const docsReading = readingOf(silenced.entry, [], null);
        const docsPrice = silenced.entry.cost !== undefined ? readingOf(undefined, [], pricingOf(silenced.entry, extension.access, null, [])).price : null;
        const publishedReading = readingOf(model, fromMeasurement, pricing);
        const shown: Record<SafeQuantity, (reading: EntryReading) => string> = {
          input_window: (reading) => (reading.input_window ? String(reading.input_window.value) : "unknown"),
          max_output: (reading) => String(reading.max_output ?? "unknown"),
          cache_short: (reading) => (reading.cache_short === null ? "unknown" : `${reading.cache_short} s`),
          cache_long: (reading) => (reading.cache_long === null ? "unknown" : `${reading.cache_long} s`),
          price: (reading) => {
            const parts = reading.price?.parts;
            if (!parts) return "unknown";
            const each = (["input", "output", "cache_read", "cache_write"] as const).filter((part) => parts[part] !== null).map((part) => `${part} ${parts[part]}`);
            return `${each.join(", ")}${parts.tiers?.length || parts.other.length ? ", with its other rules" : ""}`;
          },
        };
        const documentedOf: EntryReading = { ...docsReading, price: docsPrice };
        const differs = new Set(docsDiffer({ documented: documentedOf, imported: publishedReading }));
        for (const quantity of SAFE_QUANTITIES) if (documentedOf[quantity] !== null && publishedReading[quantity] === null) differs.add(quantity);
        const values = SAFE_QUANTITIES.filter((quantity) => differs.has(quantity)).map((quantity) => `${quantity}: the documentation ${shown[quantity](documentedOf)}, the entry ${shown[quantity](publishedReading)}`);
        for (const key of ["min_tokens", "max_breakpoints"] as const) {
          const stated = silenced.record.cache?.[key];
          const entryHas = documented.modes.explicit[key];
          if (stated !== undefined && stated !== entryHas) values.push(`${key}: the documentation ${stated}, the entry ${entryHas ?? "unknown"}`);
        }
        const withdrawnDetails = (silenced.withdrawn ?? []).map((dropped) => `${dropped.quantity} (${dropped.detail})`);
        const comparison = values.length > 0
          ? `Where ${silenced.file.name} and the published entry differ: ${values.join("; ")}.${withdrawnDetails.length > 0 ? ` The live page also differs from ${silenced.file.id} on ${withdrawnDetails.join("; ")}.` : ""}`
          : withdrawnDetails.length > 0
            ? `The authored record in ${silenced.file.id} matches the published entry, but the live page differs on ${withdrawnDetails.join("; ")}.`
            : `${silenced.file.name} and the published entry state the same values.`;
        issues.push({
          level: "notice",
          code: "provider-docs-not-applied",
          target: ref,
          message: `provider-docs not applied to ${ref}: it has a hand override. ${comparison}`,
        });
      }
      const safe = safeValues({
        access: extension.access,
        imported: importedReading,
        published: readingOf(model, fromMeasurement, pricing),
        documented: documentedReading,
        documented_at: documentedAt,
        own: ownDates,
        imported_date: importedDate,
        imported_price_date: importedOwner ? upstreamChangedDate(pricedRef) : null,
        price_folded: pricing.introductory !== null,
        measured: {
          input_window: measuredWindow(entryWindow.measurements),
          max_output: measuredOutput(extension.access, measuredLimits),
          cache_short: measuredLifetime(own, "short", kindOf("short")),
          cache_long: measuredLifetime(own, "long", kindOf("long")),
        },
        context: contextOf,
      });
      // Why a quantity has no value, where providers.dev states it: beside the blank on the page. A statement on a
      // quantity some source gives a value is not published, and the build says so: the value has come since.
      for (const [quantity, declared] of Object.entries(unknownDeclarations.get(model) ?? {}) as [Exclude<SafeQuantity, "price">, { statement: UnknownStatement; evidence: readonly Evidence[] }][]) {
        if (safe[quantity].value !== null) {
          issues.push({ level: "warning", code: "unknown-reason-unused", target: `${ref}#safe.${quantity}`, message: `An override says why ${quantity} of ${ref} is unknown ("${declared.statement.text}"), but a source now gives it a value. Remove the statement.` });
          continue;
        }
        const source = newestSource(declared.evidence);
        safe[quantity].unknown_reason = { kind: declared.statement.kind, text: declared.statement.text, date: source.date, evidence_url: source.evidence_url };
      }
      // The effort (src/core/effort.ts): the switch as the entry states it; the default by a hand correction, the
      // provider's documentation, models.dev. Where the documentation and the entry state two defaults, the
      // documentation's is published and the build says so. A documentation not applied (a hand override) states none.
      const statedEffort = effortStatements.get(model) ?? null;
      const effortMade = effortOf({ model, provenance: extension.provenance ?? [], origin: extension.origin, importedDate, documented: docsOwn ? docsEffort(docsOwn.file, docsOwn.record, docsOwn.check, docsOwn.modelId) : null, provider: id, modelId: model.id, stated: statedEffort });
      const ownDefault = defaultOf(model.capabilities);
      if (statedEffort && ownDefault !== null && ownDefault !== statedEffort.value) issues.push({ level: "warning", code: "effort-statement-differs", target: `${ref}#effort.default`, message: `An override states the default effort ${statedEffort.value} for ${ref}; the entry has ${ownDefault} (capabilities.reasoning.default). The statement is published in effort.default; correct capabilities too, or the statement.` });
      if (effortMade.differs) issues.push({ level: "warning", code: "provider-docs-differs", target: `${ref}#effort.default`, message: `${docsOwn!.file.name} states the default effort ${effortMade.differs.documented} for ${ref}; the entry has ${effortMade.differs.entry} (capabilities.reasoning.default). The documentation's value is published in effort.default.` });
      if (silenced?.record.effort) {
        const stated = docsEffort(silenced.file, silenced.record)?.value;
        if (stated !== undefined && stated !== effortMade.effort.default) issues.push({ level: "notice", code: "provider-docs-not-applied", target: `${ref}#effort.default`, message: `provider-docs not applied to ${ref}: it has a hand override. ${silenced.file.name} states the default effort ${stated}; the entry has ${effortMade.effort.default ?? "none"}.` });
      }
      // One fixed set of keys, in one order, on every entry.
      const published: ModelExtension = {
        origin: extension.origin,
        access: extension.access,
        provenance: publishProvenance(extension.provenance),
        inherited: extension.inherited ?? null,
        cache,
        // The price itself is the price of its source, whole (D5): where that is the provider's documentation, the
        // documented price, with the conditions providers.dev states beside it and their evidence.
        pricing: safe.price.source === "provider-docs" && docsPricing ? withConditions(docsPricing, pricing) : pricing,
        // The deprecated mirrors of the reference price, laid once the whole catalog is published (src/core/reference.ts).
        api_twin: null,
        api_twin_unknown_reason: null,
        counted_price: null,
        request_controls: requestControls,
        limits: { measured: measuredLimits, from_measurement: fromMeasurement, input_window: entryWindow },
        safe,
        effort: effortMade.effort,
        evidence: publishEvidence(evidence),
        verified: verified ?? null,
        changed: {
          "models.dev": importedDate,
          "providers.dev": verified ?? null,
          "pi.dev": null,
        },
        // What pi's catalog states for the entry: null here, always. The build lays pi's checked part over the finished
        // dataset afterwards (scripts/lib/pi-fence.ts).
        pi: null,
      };
      model[NS] = mirror(published) as unknown as Json;
    }
    const draft = provExt(provider);
    const publishedProvider: ProviderExtension = {
      origin: draft.origin,
      access: draft.access,
      access_basis: draft.access_basis,
      access_reviewed: draft.access_reviewed,
      access_source: draft.access_source ?? null,
      note: draft.note ?? null,
      evidence: publishEvidence(draft.evidence),
      provenance: publishProvenance(draft.provenance),
    };
    provider[NS] = publishedProvider as unknown as Json;
    provider.models = sortKeys(provider.models);
    sorted[id] = provider;
  }

  for (const [id, provider] of Object.entries(sorted)) {
    if (provider.id !== id) issues.push({ level: "error", code: "invalid-authored", target: id, message: `Provider key "${id}" does not match its id "${provider.id}".` });
    for (const [modelId, model] of Object.entries(provider.models)) {
      if (model.id !== modelId || typeof model.name !== "string" || !model.name) {
        issues.push({ level: "error", code: "invalid-authored", target: `${id}/${modelId}`, message: "Every entry needs an id that matches its key and a name." });
      }
    }
  }

  // 7. Why a subscription entry has no reference price, and the deprecated mirrors of the reference price.
  issues.push(
    ...layReferences({
      catalog: sorted,
      statements: input.noReference,
      ruledOut,
      excluded: new Map(exclusions.filter((item) => item.kind === "entry").map((item) => [item.target, item.reason])),
      upstreamDate: input.upstreamDate ?? null,
    }),
  );
  layCounted(sorted);

  return { catalog: sorted, issues, exclusions, before, ruledOut: [...ruledOut].map(([ref, rule]) => ({ ref, rule })) };
}

function applyPatch(
  target: JsonObject,
  patch: JsonObject,
  reason: string,
  evidence: Evidence[],
  ref: string,
  extension: { provenance?: DraftProvenance[] },
  issues: Issue[],
): void {
  const changes: Change[] = [];
  for (const [key, value] of Object.entries(patch)) {
    const merged = mergePatch(target[key], value, changes, key);
    if (merged === undefined) delete target[key];
    else target[key] = merged;
  }
  for (const change of changes) {
    if (change.redundant) {
      issues.push({
        level: "notice",
        code: "redundant-override",
        target: `${ref}#${change.path}`,
        message: `Upstream now agrees with our override of ${change.path} on ${ref}. The override can be removed.`,
      });
      continue;
    }
    (extension.provenance ??= []).push({ ...change, reason, evidence });
  }
}

export { isObject };
