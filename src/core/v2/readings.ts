import type { z } from "zod";
import type { Listing } from "../listings.ts";
import type { PiProvider } from "../pi-providers.ts";
import type { ModelExtension } from "../schema.ts";
import { registration, offerOf, type EntryJSON } from "./entries.ts";
import { type Offer, type Reading, type ProviderReadings } from "./contract.ts";
import { emptyRates, writePrice } from "./pricing.ts";
import { price, select } from "./rules.ts";

export type ProviderReading = z.infer<typeof ProviderReadings>;
export type ModelReading = z.infer<typeof Reading>;
type OfferJSON = z.infer<typeof Offer>;

export function groupOffers(provider: string, models: ReadonlySet<string>, listing: Listing | undefined): Map<string, OfferJSON[]> {
  const groups = new Map<string, OfferJSON[]>();
  for (const [position, row] of (listing?.models ?? []).entries()) {
    const model = row.entry?.provider === provider && models.has(row.entry.model) ? row.entry.model : row.id;
    const group = groups.get(model) ?? [];
    group.push(offerOf(row, position));
    groups.set(model, group);
  }
  return groups;
}

function entryReading(entry: EntryJSON, x: ModelExtension, offers: OfferJSON[]): ModelReading {
  const { description: _description, status: _status, origin: _origin, verified: _verified, changed: _changed,
    evaluation_count: _count, evidence: _evidence, evaluations: _evaluations, ...model } = entry;
  const window = x.limits.input_window;
  const pi = (field: "context_window" | "max_tokens") => x.pi?.values.find((item) => item.field === field);
  const windowPi = pi("context_window");
  const outputPi = pi("max_tokens");
  const documentedOutput = x.safe.max_output.sources.find(({ source, withheld, value }) =>
    source !== "measured" && source !== "pi.dev" && !withheld && value !== null);
  return {
    ...model, entry: true, offers, pi: [],
    comparison: {
      input_window: { documented: window.documented_tokens, status: window.documented_status, pi: windowPi?.pi ?? null, pi_standing: windowPi?.standing ?? "silent" },
      max_output: { documented: documentedOutput?.value ?? null, status: "unavailable", pi: outputPi?.pi ?? null, pi_standing: outputPi?.standing ?? "silent" },
    },
  };
}

function listedReading(provider: string, model: string, offers: OfferJSON[], date: string | null): ModelReading {
  const row = offers[0]!;
  const unasserted = { support: "unknown" as const, default: [], options: null };
  const note = (value: number | null): ModelReading["limit_notes"]["input_window"] => ({
    source: value === null ? null : "listing", date: value === null ? null : date, at_least: false, reason: null,
  });
  const input_window = row.max_input ?? row.context_window;
  return {
    provider, model, name: row.name ?? model, canonical_id: row.canonical, type: null, family: null,
    release_date: row.released, access: null, entry: false, offers, pi: [],
    limits: { context: row.context_window, input_cap: row.max_input, input_window, max_output: row.max_output },
    limit_notes: { input_window: note(input_window), max_output: note(row.max_output) },
    modalities: { input: row.input_modalities, output: row.output_modalities },
    recommended_api: null, apis: {}, controls: { "cache.retention": unasserted, service_tier: unasserted },
    pricing: { rates: emptyRates(), billing: [], reference: null, stamp: { source: null, date: null }, conditions: [] },
    cache: { support: "unknown", short_profile: null, long_profile: null, profiles: {}, regimes: [] },
    source_conflicts: [], client_drift: [],
    comparison: {
      input_window: { documented: null, status: null, pi: null, pi_standing: "silent" },
      max_output: { documented: null, status: "unavailable", pi: null, pi_standing: "silent" },
    },
  };
}

export function buildReadings(provider: string, entries: Iterable<readonly [EntryJSON, ModelExtension]>,
  listing: Listing | undefined, offers: ReadonlyMap<string, OfferJSON[]>): ProviderReading {
  const named = new Set<string>();
  const readings = Array.from(entries, ([entry, extension]) => {
    named.add(entry.model);
    return entryReading(entry, extension, offers.get(entry.model) ?? []);
  });
  for (const [model, rows] of offers) {
    if (!named.has(model)) readings.push(listedReading(provider, model, rows, listing?.listed_at ?? null));
  }
  return { provider, listing: listing ? { basis: listing.basis, listed_at: listing.listed_at } : null, readings };
}

export function addPiPairs(providers: Iterable<ProviderReading>, piProviders: readonly PiProvider[], piRefs: ReadonlyMap<ModelReading, string>): void {
  const byProvider = new Map(Array.from(providers, (provider) => [provider.provider, provider.readings]));
  type Candidate = { reading: ModelReading; priority: number };
  for (const pi of piProviders) {
    for (const [sign_in, way] of [["api_key", pi.api_key], ["login", pi.login]] as const) {
      if (!way) continue;
      const candidates = new Map<string, Map<string, Candidate[]>>();
      for (const provider of way.providers) {
        const register = (id: string, reading: ModelReading, priority: number) => {
          const across = candidates.get(id) ?? new Map<string, Candidate[]>();
          const local = across.get(provider) ?? [];
          const best = local[0]?.priority ?? -1;
          if (best < priority) across.set(provider, [{ reading, priority }]);
          else if (best === priority && !local.some((item) => item.reading === reading)) local.push({ reading, priority });
          candidates.set(id, across);
        };
        for (const reading of byProvider.get(provider) ?? []) {
          register(reading.model, reading, reading.entry ? 1 : 0);
          const ref = piRefs.get(reading);
          if (ref?.startsWith(`${pi.pi_provider}/`)) register(ref.slice(pi.pi_provider.length + 1), reading, 3);
          for (const offer of reading.offers) {
            const linked = offer.entry?.provider === provider && offer.entry.model === reading.model;
            if (reading.entry && !linked) continue;
            for (const id of [offer.id, ...offer.aliases, ...offer.variants]) register(id, reading, reading.entry ? 2 : 0);
          }
        }
      }
      for (const [model, across] of candidates) {
        const hits = [...across.values()].flat();
        const hasEntry = hits.some(({ reading }) => reading.entry);
        for (const { reading } of hits) {
          if (reading.entry || !hasEntry) reading.pi.push({ provider: pi.pi_provider, sign_in, model });
        }
      }
    }
  }
}

export function evaluateReading(reading: ModelReading, facts: Readonly<Record<string, unknown>>, generatedAt: string,
  client: string | null = null, unknownRewrite = false) {
  const profileId = unknownRewrite ? null : select(reading.cache.regimes, facts);
  const profile = profileId === null ? undefined : reading.cache.profiles[profileId];
  const rates = reading.pricing.rates.text;
  const api = typeof facts.api === "string" && Object.hasOwn(reading.apis, facts.api) ? facts.api : null;
  return {
    access: reading.access,
    billing: select(reading.pricing.billing, facts),
    reference: reading.pricing.reference,
    reference_ref: reading.pricing.reference?.ref ?? null,
    price: [
      ...(["input", "output", "cache_read"] as const).map((meter) => price(rates, facts, generatedAt, (card) => card?.[meter] ?? null)),
      unknownRewrite ? null : price(rates, facts, generatedAt, (card) => profileId === null ? card?.cache_write["*"] ?? null : writePrice(card, profileId)),
    ],
    retention_s: profile?.retention_s ?? null,
    rely_on_s: (client === null || !profile || !Object.hasOwn(profile.through, client) ? null : profile.through[client]) ?? profile?.rely_on_s ?? null,
    recommended_api: reading.recommended_api,
    registration: registration(reading, reading.offers, api),
    limits: reading.limits,
    output_kinds: reading.modalities.output,
    withheld: reading.pricing.rates.withheld,
    conditions: reading.pricing.conditions,
  };
}
