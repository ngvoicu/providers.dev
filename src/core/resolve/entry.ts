// Step 6 of resolve(): every entry published with all of its keys, in a deterministic order. One entry is made in ten
// parts, in this order and no other: several of them report issues, and the order of the issues is published.
import {
  byCharacters,
  documentedCaching,
  retentionOf,
  type CacheDocumentation,
  type CacheEvaluation,
  type CacheRetention,
  type DocumentedCaching,
  type RetentionEvidence,
} from "../cache.ts";
import { defaultOf, effortOf } from "../effort.ts";
import { inputWindow, windowMeasurement, type DocumentedField, type InputWindow, type LimitSource } from "../limits.ts";
import type { Json } from "../merge.ts";
import { controlsOf } from "../policies.ts";
import { docsEffort } from "../provider-docs.ts";
import { docsModeLimits } from "../provider-docs/apply-check.ts";
import { measuredLifetime, measuredOutput, measuredWindow, mirror, safeValues, type SafeQuantity, type SafeValues } from "../safe.ts";
import {
  NS,
  type Catalog,
  type Evidence,
  type MeasuredLimit,
  type ModelExtension,
  type ProviderExtension,
  type PublishedModel,
  type PublishedProvider,
  type UnknownStatement,
} from "../schema.ts";
import { entryCache, type EntryCacheParts } from "./entry-cache.ts";
import { entryOwnDates, entryPricing, type EntryPrice, type OwnDates, type SourcesOf } from "./entry-pricing.ts";
import { entryReadings, type EntryReadings } from "./entry-readings.ts";
import type { Evaluated } from "./evaluations.ts";
import type { IntroductoryFolds } from "./overrides.ts";
import { newestSource, readingOf, type Documented, type EntrySources } from "./sources.ts";
import { modelExt, newestDate, provExt, publishEvidence, publishProvenance, type DraftModel, type ResolveState } from "./state.ts";

/** What step 6 reads: the state, and what the steps before it made. */
export type EntryShared = ResolveState & Evaluated & IntroductoryFolds & EntrySources & { providerWide: ReadonlyMap<PublishedModel, ReadonlySet<string>> };

const PROMOTIONAL_PROSE = /\b(?:introductory|promotional)\b/i;

/** 6. Deterministic order, and every record published with all of its keys. */
export function publishCatalog(shared: EntryShared): Catalog {
  const { catalog, issues, controlDeclarations, effortStatements, pricePromotional, promotionalRefs } = shared;
  const sorted: Catalog = {};
  for (const id of Object.keys(catalog).sort()) {
    const provider = catalog[id] as PublishedProvider;
    for (const model of Object.values(provider.models)) {
      const { extension, own, declaration, caching, documented, ref, importedDate, docsOwn, retention, sourcesOf } = entryContext(shared, id, model);
      const { ownPrice, reference, priced, pricedRef, pricing, withConditions } = entryPricing(shared, { model, extension, ref, sourcesOf });
      // A correction of the default effort is the evidence of providers_dev.effort, and of no request control.
      const requestControls = controlsOf(model, retention, sourcesOf(model, ref, "capabilities", "Imported capabilities; corrections are recorded in providers_dev.provenance.", (path) => path === "capabilities.reasoning.default" || path.startsWith("capabilities.reasoning.default.")), controlDeclarations.get(model));
      const { declared, evidence, cache } = entryCache(shared, { model, declaration, extension, importedDate, caching, ref, documented, retention, own, requestControls, docsOwn });
      const { measuredLimits, fromMeasurement, entryWindow, verified } = entryLimits(shared, { model, extension, evidence, importedDate, ref, own });
      const { ownerParts, importedOwner, ownDates } = entryOwnDates(shared, { id, model, declared, extension, priced, reference });
      const { contextOf, docsPricing, documentedReading, documentedAt, importedReading, silenced } = entryReadings(shared, { id, model, ownerParts, importedOwner, extension, reference, ownPrice, fromMeasurement, cache, docsOwn, ref, pricing, documented });
      const documentedLifetimes = { short: cache.lifetime.short.documented_s, long: cache.lifetime.long.documented_s };
      const safe = entrySafe(shared, { model, extension, importedReading, fromMeasurement, pricing, documentedReading, documentedAt, ownDates, importedDate, importedOwner, pricedRef, entryWindow, measuredLimits, own, documentedLifetimes, contextOf, ref, docsOwn });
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
      const publishedPricing = safe.price.source === "provider-docs" && docsPricing ? withConditions(docsPricing, pricing) : pricing;
      const isPromotional = publishedPricing.rules !== null && (pricePromotional.has(model) || pricePromotional.has(priced));
      if (isPromotional) promotionalRefs.add(ref);
      if (pricePromotional.has(model) && publishedPricing.rules === null) {
        issues.push({
          level: "warning",
          code: "promotional-unused",
          target: `${ref}#pricing`,
          message: `An override marks ${ref} promotional, but the entry has no published price rules. Remove \`promotional: true\`.`,
        });
      }
      if (!isPromotional && publishedPricing.rules !== null && (publishedPricing.conditions ?? []).some((text) => PROMOTIONAL_PROSE.test(text))) {
        issues.push({
          level: "error",
          code: "promotional-unflagged",
          target: `${ref}#pricing`,
          message: `Price conditions for ${ref} describe promotional or introductory pricing without \`promotional: true\` on the override rule.`,
        });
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
        pricing: publishedPricing,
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

  return sorted;
}

/** Part 1: what every later part reads of the entry. */
interface EntryContext {
  extension: DraftModel;
  own: CacheEvaluation[];
  declaration: CacheRetention | undefined;
  caching: DocumentedCaching;
  documented: CacheDocumentation;
  ref: string;
  importedDate: string | null;
  docsOwn: Documented | undefined;
  retention: CacheRetention;
  sourcesOf: SourcesOf;
}

function entryContext(shared: Pick<EntryShared, "issues" | "evaluations" | "retentionDeclarations" | "upstreamChangedDate" | "documentedBy">, id: string, model: PublishedModel): EntryContext {
  const { issues, evaluations, retentionDeclarations, upstreamChangedDate, documentedBy } = shared;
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
  return { extension, own, declaration, caching, documented, ref, importedDate, docsOwn, retention, sourcesOf };
}

/** Part 5: the limits the entry was measured at, its input window, and the day it was last verified. */
interface EntryLimits {
  measuredLimits: MeasuredLimit[];
  fromMeasurement: ("context" | "output")[];
  entryWindow: InputWindow;
  verified: string | undefined;
}

function entryLimits(
  shared: Pick<EntryShared, "issues">,
  { model, extension, evidence, importedDate, ref, own }: Pick<EntryContext, "extension" | "importedDate" | "ref" | "own"> & Pick<EntryCacheParts, "evidence"> & { model: PublishedModel },
): EntryLimits {
  const { issues } = shared;
  // The input window: the documented input unless a counted limit evaluation clearly contradicts it, else the
  // measured value, else null (docs/design/usable-input-window.md). Where a documented value comes from: a providers.dev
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
    ...evidence.map((source) => source.date),
    ...(extension.provenance ?? []).flatMap((change) => change.evidence.map((source) => source.date)),
    ...own.map((evaluation) => evaluation.date),
    ...(extension.limits?.measured ?? []).map((limit) => limit.date ?? undefined),
  ]);
  return { measuredLimits, fromMeasurement, entryWindow, verified };
}

/** What part 8 reads of the parts before it. */
type SafeInputs = { model: PublishedModel }
  & Pick<EntryContext, "extension" | "importedDate" | "own" | "ref">
  & Pick<EntryPrice, "pricing" | "pricedRef">
  & Pick<EntryLimits, "fromMeasurement" | "entryWindow" | "measuredLimits">
  & Pick<OwnDates, "ownDates" | "importedOwner">
  & Pick<EntryReadings, "importedReading" | "documentedReading" | "documentedAt" | "contextOf">
  // The documented lifetime of each profile (part 4's `cache.lifetime`), for the pooled measured lifetime.
  & { documentedLifetimes: { short: number | null; long: number | null } }
  & Pick<EntryContext, "docsOwn">;

/** Part 8: the safe values of the entry, with why a quantity has no value where providers.dev states it. */
function entrySafe(
  shared: Pick<EntryShared, "issues" | "unknownDeclarations" | "upstreamChangedDate">,
  { model, extension, importedReading, fromMeasurement, pricing, documentedReading, documentedAt, ownDates, importedDate, importedOwner, pricedRef, entryWindow, measuredLimits, own, documentedLifetimes, contextOf, ref, docsOwn }: SafeInputs,
): SafeValues {
  const { issues, unknownDeclarations, upstreamChangedDate } = shared;
  // Where the provider's own page states the input cap by mode only, providers.dev withholds the one usable input,
  // with that page and its date, and says why (docsModeLimits). Never on a subscription entry: the API's pages state
  // none of its limits.
  const modes = docsOwn && extension.access !== "subscription"
    ? docsModeLimits(docsOwn.file, docsOwn.modelId, docsOwn.authored, docsOwn.withdrawn ?? [], docsOwn.check)
    : null;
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
      cache_short: measuredLifetime(own, "short", extension.access, documentedLifetimes.short),
      cache_long: measuredLifetime(own, "long", extension.access, documentedLifetimes.long),
    },
    context: contextOf,
    ...(modes ? { withheld: { input_window: { date: modes.date, evidence_url: modes.evidence_url } } } : {}),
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
  // The input withheld for want of one cap for every mode: the page publishes none (an override's reason comes first).
  if (modes && safe.input_window.value === null && safe.input_window.unknown_reason === null) {
    safe.input_window.unknown_reason = { kind: "not_published", text: modes.text, date: modes.date, evidence_url: modes.evidence_url };
  }
  return safe;
}


function sortKeys<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.keys(record).sort().map((key) => [key, record[key] as T]));
}
