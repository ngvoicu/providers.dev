import type { z } from "zod";
import { staleReplacement } from "../cache.ts";
import { CapabilitiesSchema } from "../metadata-contract.ts";
import { pricingCitationView, type PromotionNote } from "../introductory.ts";
import { kinds, type Listing, type ListingModel, type ListingSource } from "../listings.ts";
import { isObject, type JsonObject } from "../merge.ts";
import { ext, type Catalog, type IntroductoryFold, type ModelExtension, type PublishedModel, type UpstreamCatalog } from "../schema.ts";
import { cacheOf, projectControl } from "./cache.ts";
import { EntrySummary, ProviderHeader, type CacheManagementJSON, type EntryDefaultsJSON, type Predicate, type Snapshot, type SummaryJSON } from "./contract.ts";
import {
  Evaluations,
  Evidence,
  InternalEntry,
  Offer,
  type Api,
  type EvidenceJSON,
  type InternalEntryJSON,
  type InternalPricing,
  type Mode,
  type OfferJSON,
} from "./internal-contract.ts";
import { compileRates, currentOriginal, defaultWriteId, type RawPrice, type RateTables } from "./pricing.ts";
import { SAFE_QUANTITIES, withheldOnPurpose } from "../safe.ts";
import { flagsOf } from "./safe.ts";
import { price, select, structuralKey } from "./rules.ts";

export type { InternalEntryJSON, SummaryJSON };
type SnapshotJSON = z.infer<typeof Snapshot>;

const string = (value: unknown) => typeof value === "string" && value !== "" ? value : null;
const tokens = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
const list = (value: unknown) => Array.isArray(value) && value.every((item) => typeof item === "string" && item !== "") ? value as string[] : null;
const modalities = (value: unknown) => {
  const items = list(value);
  return items === null ? null : kinds(items);
};

export function matchingListing<T extends Pick<ListingModel, "entry" | "id">>(rows: readonly T[], provider: string, model: string): T | null {
  return rows.find((row) => row.entry?.provider === provider && row.entry.model === model) ??
    rows.find((row) => row.id === model) ?? null;
}

/**
 * One row of a provider's listing as an offer of a reading, with where each of its limits is from: Pi's catalog keeps
 * its own name and date (the day Pi last changed the model, else the day of Pi's list), so a limit only Pi states is
 * never published as the listing's.
 */
export function offerOf(row: ListingModel, position: number, listing: Pick<Listing, "listed_at" | "lists">): OfferJSON {
  const { changed, sources, ...offer } = row;
  const stamp = (value: number | null, source: ListingSource | null): OfferJSON["limit_stamps"]["input_window"] =>
    value === null || source === null ? { source: null, date: null }
      : source === "pi.dev" ? { source: "pi.dev", date: changed["pi.dev"] ?? listing.lists["pi.dev"]?.listed_at ?? null }
        : { source: "listing", date: listing.listed_at };
  const limit_stamps = {
    input_window: row.max_input !== null ? stamp(row.max_input, sources.max_input) : stamp(row.context_window, sources.context_window),
    max_output: stamp(row.max_output, sources.max_output),
  };
  return Offer.parse({ ...offer, input_modalities: modalities(offer.input_modalities), output_modalities: modalities(offer.output_modalities), position, limit_stamps });
}

export function registration(entry: Pick<InternalEntryJSON, "provider" | "model" | "apis" | "modalities">, offers: readonly OfferJSON[], api: string | null) {
  const listing = matchingListing([...offers].sort((a, b) => a.position - b.position), entry.provider, entry.model);
  const spec = api === null ? undefined : entry.apis[api];
  const reasoning = listing?.reasoning;
  return {
    input_kinds: listing?.input_modalities ?? entry.modalities.input,
    effort_levels: spec?.effort_levels ?? (reasoning?.supported === false ? [] : reasoning?.levels ?? null),
    effort_default: spec?.effort_default ?? null,
    effort_updates: spec?.effort_updates ?? null,
  };
}

export function piInput(input: readonly string[] | null): string[] {
  const accepted = input === null ? [] : kinds(input).filter((kind) => kind === "text" || kind === "image");
  return accepted.length > 0 ? accepted : ["text"];
}

function effortLevelsOf(caps: z.infer<typeof CapabilitiesSchema> | undefined): string[] | null {
  return caps?.reasoning?.supported === false ? [] : caps?.reasoning?.effort ?? null;
}

function apiMap(model: PublishedModel, x: ModelExtension, rootLevels: string[] | null): Record<string, z.infer<typeof Api>> {
  const endpoints = isObject(model.api) ? model.api : {};
  return Object.fromEntries(Object.entries(endpoints).map(([name, endpoint]) => {
    const caps = CapabilitiesSchema.safeParse(isObject(endpoint) ? endpoint.capabilities : undefined).data;
    const effort = x.effort.apis.find(({ api }) => api === name);
    const mode = (kind: "implicit" | "explicit"): z.infer<typeof Mode> => {
      const provided = caps?.cache === false ? false : caps?.cache?.[kind];
      const inherited = x.cache.documented.modes[kind];
      if (provided === false) return { supported: false, min_tokens: null, max_breakpoints: null, targets: null };
      const own = isObject(provided) ? provided : {};
      return {
        supported: provided !== undefined ? true : inherited.support === "unknown" ? null : inherited.support === "supported",
        min_tokens: tokens(own.min_tokens) ?? inherited.min_tokens,
        max_breakpoints: tokens(own.max_breakpoints) ?? inherited.max_breakpoints,
        targets: list(own.targets) ?? inherited.targets,
      };
    };
    return [name, {
      effort_default: effort?.default ?? x.effort.default,
      effort_updates: effort?.updates ?? x.effort.updates,
      effort_levels: effortLevelsOf(caps) ?? rootLevels,
      cache: { implicit: mode("implicit"), explicit: mode("explicit") },
    }];
  }));
}

export interface EntrySource {
  provider: string;
  model: PublishedModel;
  /** The entry's row of its provider's listing (`matchingListing`), whose limits fill a limit no safe value states. */
  listing: Pick<OfferJSON, "max_input" | "context_window" | "max_output" | "limit_stamps"> | null;
}
interface PriceRecord { rates: RateTables; raw: RawPrice[] }

export function modelAt(catalog: Catalog, ref: string): PublishedModel | undefined {
  const slash = ref.indexOf("/");
  return slash > 0 ? catalog[ref.slice(0, slash)]?.models[ref.slice(slash + 1)] : undefined;
}

function referenceOf(catalog: Catalog, ref: string, model: PublishedModel): { ref: string; model: PublishedModel } | null {
  const x = ext(model);
  const declared = x.pricing.reference_ref;
  const canonical = string(model.canonical_id);
  const lab = canonical?.split("/")[0];
  const aliases = lab && catalog[lab] ? Object.values(catalog[lab].models)
    .filter((item) => item.canonical_id === canonical).map(({ id }) => `${lab}/${id}`).sort() : [];
  const candidates = [...new Set([declared, canonical, x.inherited?.from ?? null, ...aliases])];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const twin = modelAt(catalog, candidate);
    const valid = candidate !== ref && twin && ext(twin).access === "api" && ext(twin).pricing.reference_ref === null;
    const related = canonical === candidate || (canonical !== null && canonical === string(twin?.canonical_id)) || x.inherited?.from === candidate;
    if (!valid || !related) {
      if (candidate === declared) throw new Error(`${ref}: invalid or unrelated API reference ${candidate}`);
      continue;
    }
    if (ext(twin).pricing.rules?.some(({ operation, amount }) => operation === "set" && amount > 0)) {
      return { ref: candidate, model: twin };
    }
  }
  return null;
}

export function entryBuilder(
  catalog: Catalog,
  snapshot: SnapshotJSON,
  upstream?: UpstreamCatalog,
  introductoryFolds: readonly IntroductoryFold[] = [],
  promotionalRefs?: ReadonlySet<string>,
) {
  const generatedAt = snapshot.generated_at;
  const foldsByRef = new Map<string, IntroductoryFold[]>();
  for (const fold of introductoryFolds) {
    const existing = foldsByRef.get(fold.entry);
    if (existing) existing.push(fold);
    else foldsByRef.set(fold.entry, [fold]);
  }
  const direct = new Map<string, PriceRecord>();
  const ratesOf = (ref: string, model: PublishedModel): PriceRecord => {
    const existing = direct.get(ref);
    if (existing) return existing;
    const x = ext(model);
    const service = x.request_controls.items.find((item) => item.id === "service_tier");
    const apis = Object.keys(isObject(model.api) ? model.api : {});
    const loginTiers = x.access === "subscription" ? projectControl(service, apis, generatedAt).options ?? [] : null;
    const compiled = compileRates({
      model, sourceModel: model, generatedAt, loginTiers,
      globalScope: ref === "google/gemini-3.1-pro-preview",
    });
    direct.set(ref, compiled);
    return compiled;
  };
  return (source: EntrySource) => {
    const { provider, model, listing } = source;
    const ref = `${provider}/${model.id}`;
    const x = ext(model);
    const effort_levels = effortLevelsOf(CapabilitiesSchema.safeParse(model.capabilities).data);
    const apis = apiMap(model, x, effort_levels);
    const names = Object.keys(apis);
    const advised = string(model.recommended_api);
    const recommended_api = advised && Object.hasOwn(apis, advised) ? advised : names.length === 1 ? names[0]! : null;
    const { cache, controls: retention } = cacheOf(provider, model.id, x, names, generatedAt);
    const service = projectControl(x.request_controls.items.find((item) => item.id === "service_tier"), names, generatedAt);
    const twin = x.access === "subscription" ? referenceOf(catalog, ref, model) : null;
    const billing = x.pricing.billing;
    const ownRates = billing === "not_applicable" || billing === "reference" ? { rates: { text: [], other: [], withheld: [] }, raw: [] } : ratesOf(ref, model);
    const referenceRates = twin ? ratesOf(twin.ref, twin.model) : null;
    let active = ownRates;
    if (billing === "reference" && twin) {
      const writes = new Map(Object.keys(cache.profiles).map((id) => [id, id]));
      const profile = cache.short_profile;
      const defaultWrite = defaultWriteId(twin.model);
      if (profile === "implicit" && defaultWrite) writes.set(defaultWrite, profile);
      active = compileRates({
        model, sourceModel: twin.model, generatedAt,
        loginTiers: service.options ?? [], writes,
      });
    }
    const reference: z.infer<typeof InternalPricing>["reference"] = x.access !== "subscription" ? null : twin && referenceRates ? {
      status: "known", ref: twin.ref,
      ...(structuralKey(active.rates) !== structuralKey(referenceRates.rates) ? { rates: referenceRates.rates } : {}),
    } : {
      status: "unknown", ref: null,
      reason: (x.api_twin_unknown_reason?.kind === "not_listed" && typeof model.canonical_id === "string" && modelAt(catalog, model.canonical_id)
        ? "unpriced" : x.api_twin_unknown_reason?.kind) ?? (provider === "devin" && model.id.startsWith("swe-") ? "no_api_model" :
        typeof model.canonical_id === "string" ? modelAt(catalog, model.canonical_id) ? "unpriced" : "not_listed" : "not_established"),
    };
    const mode: z.infer<typeof InternalPricing>["billing"] = provider === "claude-subscription" && billing === "reference"
      ? [{ when: { billing_mode: "included" }, value: "included" }, { when: { billing_mode: "usage_credits" }, value: "per_use" }]
      : [{ when: {}, value: billing === "per_use" ? "per_use" : billing === "reference" || billing === "not_applicable" ? "included" : null }];
    const limit = isObject(model.limit) ? model.limit : {};
    const window = x.safe.input_window;
    const output = x.safe.max_output;
    // The listing fills a limit no safe value states, never one providers.dev withholds, and never with Pi's figure:
    // Pi's values reach an entry only as statements of its safe values (layPi), as the entry's page shows them.
    const stamps = listing?.limit_stamps;
    const listedInput = withheldOnPurpose(window) || stamps?.input_window.source === "pi.dev" ? null : tokens(listing?.max_input) ?? tokens(listing?.context_window);
    const listedOutput = withheldOnPurpose(output) || stamps?.max_output.source === "pi.dev" ? null : tokens(listing?.max_output);
    const note = (safe: typeof window, fallback: number | null, stamp: OfferJSON["limit_stamps"]["input_window"] | undefined): InternalEntryJSON["limit_notes"]["input_window"] => ({
      source: safe.value === null && fallback !== null ? "listing" : safe.source,
      date: safe.value === null && fallback !== null ? stamp?.date ?? null : safe.date,
      at_least: safe.value === null && fallback !== null ? false : safe.at_least,
      reason: safe.unknown_reason?.text ?? null,
    });
    const promotional = Boolean(promotionalRefs?.has(ref) || (billing === "reference" && twin && promotionalRefs?.has(twin.ref)));
    const data = InternalEntry.parse({
      provider, model: model.id, name: model.name, canonical_id: string(model.canonical_id), type: string(model.type),
      family: string(model.family), release_date: string(model.release_date), access: x.access === "unknown" ? null : x.access,
      limits: {
        context: tokens(limit.context), input_cap: tokens(limit.input),
        input_window: tokens(window.value) ?? listedInput, max_output: tokens(output.value) ?? listedOutput,
      },
      limit_notes: { input_window: note(window, listedInput, stamps?.input_window), max_output: note(output, listedOutput, stamps?.max_output) },
      modalities: { input: modalities(isObject(model.modalities) ? model.modalities.input : null), output: modalities(isObject(model.modalities) ? model.modalities.output : null) },
      effort_levels,
      recommended_api, apis, controls: { "cache.retention": retention, service_tier: service },
      pricing: {
        rates: active.rates, billing: mode, reference, stamp: { source: x.safe.price.source, date: x.safe.price.date },
        conditions: x.pricing.conditions, promotional,
      },
      cache, ...flagsOf(x, upstream?.[provider]?.models[model.id] as JsonObject | undefined, foldsByRef.get(ref)),
      description: string(model.description), status: string(model.status),
      origin: x.origin === "added" ? "added" : (x.provenance.length || x.evidence.length || x.cache.evaluations.length || x.limits.measured.length) ? "modified" : "upstream",
      verified: x.verified, changed: x.changed, evaluation_count: x.cache.evaluations.length + x.limits.measured.length,
    });
    return { data, raw: [...active.raw, ...(reference?.status === "known" && reference.rates ? referenceRates?.raw ?? [] : [])] };
  };
}

export function summarizeEntry(entry: InternalEntryJSON, generatedAt: string, cache_management: CacheManagementJSON): SummaryJSON {
  const { provider, model, name, canonical_id, type, release_date, access, family, status, origin, limits,
    limit_notes, recommended_api, evaluation_count, verified, changed, source_conflicts, client_drift } = entry;
  const { rates, billing } = entry.pricing;
  const facts = {
    at: generatedAt, api: recommended_api ?? undefined, service_tier: "standard", batch: false,
    input_tokens: 0, region: "global", cache_hint: "none", billing_mode: access === "subscription" ? "included" : undefined,
    ...(provider === "alibaba" || provider === "alibaba-cn" ? { request_option: "cache:implicit" } : {}),
  };
  const input = price(rates.text, facts, generatedAt, (card) => card?.input ?? null);
  const output = price(rates.text, facts, generatedAt, (card) => card?.output ?? null);
  const basis = select(billing, facts);
  const conditional = [...billing, ...rates.text, ...rates.other.flatMap(({ rates }) => rates)].some(({ when }) => Object.keys(when).length > 0);
  const defaults: EntryDefaultsJSON = {};
  if (rates.text.length > 0) {
    defaults.input = input;
    defaults.output = output;
    defaults.cache_read = price(rates.text, facts, generatedAt, (card) => card?.cache_read ?? null);
    const writes = [...new Set(rates.text.flatMap(({ value }) => Object.keys(value?.cache_write ?? {})))];
    if (writes.length > 0) {
      defaults.cache_write = Object.fromEntries(writes.map((key) => [
        key,
        price(rates.text, facts, generatedAt, (card) => {
          const writeRates = card?.cache_write ?? {};
          return Object.hasOwn(writeRates, key) ? (writeRates[key] ?? null) : (writeRates["*"] ?? null);
        }),
      ]));
    }
  }
  if (billing.length > 0) defaults.billing = basis;
  if (conditional) defaults.conditional = true;
  const shortS = entry.cache.support === "no" ? 0
    : entry.cache.short_profile !== null ? (entry.cache.profiles[entry.cache.short_profile]?.rely_on_s ?? null) : null;
  const longS = entry.cache.support === "no" ? 0
    : entry.cache.long_profile !== null ? (entry.cache.profiles[entry.cache.long_profile]?.rely_on_s ?? null) : null;
  if (shortS !== null) defaults.short_s = shortS;
  if (longS !== null) defaults.long_s = longS;
  const statedLimit = (value: number | null, note: InternalEntryJSON["limit_notes"]["input_window"]): boolean =>
    value !== null || note.source !== null || note.date !== null || note.at_least;
  if (statedLimit(limits.input_window, limit_notes.input_window)) defaults.input_window = limits.input_window;
  if (statedLimit(limits.max_output, limit_notes.max_output)) defaults.max_output = limits.max_output;
  return EntrySummary.parse({
    provider, model, name, canonical_id, type, release_date, access, family, status, origin, limits,
    cache: entry.cache.support, recommended_api,
    price: {
      input, output, basis: input === null && output === null ? null : basis === "included" ? "reference" : basis,
      conditional,
    },
    defaults,
    evaluation_count, verified, changed, source_conflicts, client_drift, cache_management,
  });
}

const pointer = (path: string) => path === "" ? "" : "/" + path.replaceAll("[", ".").replaceAll("]", "")
  .split(".").map((part) => part.replaceAll("~", "~0").replaceAll("/", "~1")).join("/");

export function evidenceOf(x: ModelExtension, raw: RawPrice[], generatedAt: string, promotionNotes: readonly PromotionNote[] = []): EvidenceJSON {
  const sources = new Map<string, EvidenceJSON["sources"][number]>();
  const visibleCitation = pricingCitationView(Date.parse(generatedAt), promotionNotes);
  const add = (path: string, when: Predicate, items: readonly (Omit<EvidenceJSON["sources"][number]["citations"][number], "date"> & { date: string | null })[]): void => {
    const citations = items.flatMap((item) => item.date === null ? [] : [visibleCitation({ ...item, date: item.date })]);
    if (citations.length === 0) return;
    const key = structuralKey([path, when]);
    const old = sources.get(key);
    const unique = new Map([...(old?.citations ?? []), ...citations].map((item) => [structuralKey(item), item]));
    sources.set(key, { path, when, citations: [...unique.values()] });
  };
  add("", {}, x.evidence);
  add("/pricing", {}, x.pricing.evidence);
  add("/cache", {}, x.cache.retention.evidence);
  for (const control of x.request_controls.items) {
    const clientEvidence = control.client_defaults.flatMap((client) => [
      ...client.evidence, ...client.gateways.flatMap((gateway) => gateway.evidence),
    ]);
    add(`/controls/${control.id}`, {}, [...control.evidence, ...clientEvidence]);
  }
  const changes = x.provenance.map((change) => {
    add(pointer(change.path), {}, change.evidence);
    const evidence = change.evidence.map(visibleCitation);
    const archived = evidence.some((note, index) => note !== change.evidence[index]);
    return {
      ...change, value: currentOriginal(change.value, generatedAt), upstream: archived ? null : currentOriginal(change.upstream, generatedAt),
      reason: archived ? "The list rate follows an introductory tariff." : change.reason,
      evidence,
    };
  });
  const statements = SAFE_QUANTITIES.flatMap((quantity) => x.safe[quantity].sources.map((statement) => ({ quantity, when: {}, statement })));
  const raw_prices = raw.map((item) => ({ ...item, citations: item.citations.map(visibleCitation) }));
  return Evidence.parse({ sources: [...sources.values()], statements, changes, raw_prices, pi_values: x.pi?.values ?? [] });
}

export function evaluationsOf(x: ModelExtension, replacedBy?: ReadonlyMap<string, string>): z.infer<typeof Evaluations> {
  const { evaluations, lifetime } = x.cache;
  const cache = evaluations.map((run) => ({
    ...run,
    replaced_by: replacedBy?.get(run.id) ?? staleReplacement(run.proof?.reasons),
  }));
  return Evaluations.parse({
    cache,
    limits: x.limits.measured,
    cache_selections: lifetime.lifetimes.filter((item) => item.basis === "measured" && item.evaluation_ids.length > 0).map((item) => {
      const safe = lifetime[item.retention_profile];
      return {
        retention_profile: item.retention_profile, evaluation_ids: item.evaluation_ids, chosen: item.chosen,
        lifetime_s: item.lifetime_s, safe_s: safe.safe_s, basis: safe.basis,
      };
    }),
    cache_proofs: lifetime.proofs,
  });
}

export function providerHeader(
  provider: Catalog[string],
  apiKeyHosts?: readonly string[],
): z.infer<typeof ProviderHeader> {
  const x = provider.providers_dev;
  const access = isObject(x) && (x.access === "api" || x.access === "subscription" || x.access === "unknown") ? x.access : "unknown";
  const doc = string(provider.doc);
  return ProviderHeader.parse({
    id: provider.id,
    name: provider.name,
    access,
    entry_count: Object.keys(provider.models).length,
    ...(doc !== null ? { doc } : {}),
    ...(apiKeyHosts && apiKeyHosts.length > 0 ? { api_key_hosts: [...apiKeyHosts] } : {}),
  });
}
