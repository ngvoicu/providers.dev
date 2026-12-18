import type { Listing } from "../listings.ts";
import type { PiProvider } from "../pi-providers.ts";
import type { ModelExtension } from "../schema.ts";
import type { ProviderReadingsJSON, ReadingJSON } from "./contract.ts";
import type { InternalEntryJSON, InternalProviderReadingsJSON, InternalReadingJSON, OfferJSON } from "./internal-contract.ts";
import { offerOf } from "./entries.ts";
import { emptyRates, writePrice } from "./pricing.ts";
import { expandCache, price, select } from "./select.ts";

export type { ProviderReadingsJSON, ReadingJSON };
export type InternalProviderReading = InternalProviderReadingsJSON;
export type InternalModelReading = InternalReadingJSON;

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

function entryReading(entry: InternalEntryJSON, x: ModelExtension, offers: OfferJSON[]): InternalReadingJSON {
  const { description: _description, status: _status, origin: _origin, verified: _verified, changed: _changed,
    evaluation_count: _count, evidence: _evidence, evaluations: _evaluations, ...model } = entry;
  const window = x.limits.input_window;
  const documentedOutput = x.safe.max_output.sources.find(({ source, withheld, value }) =>
    source !== "measured" && !withheld && value !== null);
  // Pi's catalog is not imported: `pi` and `pi_standing` keep their shapes in the published planning, always silent.
  return {
    ...model, entry: true, offers, pi: [],
    comparison: {
      input_window: { documented: window.documented_tokens, status: window.documented_status, pi: null, pi_standing: "silent" },
      max_output: { documented: documentedOutput?.value ?? null, status: "unavailable", pi: null, pi_standing: "silent" },
    },
  };
}

function listedReading(provider: string, model: string, offers: OfferJSON[], date: string | null): InternalReadingJSON {
  const row = offers[0]!;
  const unasserted = { support: "unknown" as const, default: [], options: null };
  const note = (value: number | null): InternalReadingJSON["limit_notes"]["input_window"] => ({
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
    pricing: { rates: emptyRates(), billing: [], reference: null, stamp: { source: null, date: null }, conditions: [], promotional: false },
    cache: { support: "unknown", short_profile: null, long_profile: null, profiles: {}, regimes: [] },
    source_conflicts: [], client_drift: [],
    comparison: {
      input_window: { documented: null, status: null, pi: null, pi_standing: "silent" },
      max_output: { documented: null, status: "unavailable", pi: null, pi_standing: "silent" },
    },
  };
}

export function buildReadings(
  provider: string,
  entries: Iterable<readonly [InternalEntryJSON, ModelExtension]>,
  listing: Listing | undefined,
  offers: ReadonlyMap<string, OfferJSON[]>,
): InternalProviderReadingsJSON {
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

/**
 * Which Pi provider's model ids reach each reading, from meta.directory.pi_routes alone: a reading's own id, and the ids
 * its listing rows give (their aliases and variants). Nothing of Pi's catalog takes part.
 */
export function addPiPairs(providers: Iterable<InternalProviderReadingsJSON>, piProviders: readonly PiProvider[]): void {
  const byProvider = new Map(Array.from(providers, (provider) => [provider.provider, provider.readings]));
  type Candidate = { reading: InternalReadingJSON; priority: number };
  for (const pi of piProviders) {
    for (const [sign_in, way] of [["api_key", pi.api_key], ["login", pi.login]] as const) {
      if (!way) continue;
      const candidates = new Map<string, Map<string, Candidate[]>>();
      for (const provider of way.providers) {
        const register = (id: string, reading: InternalReadingJSON, priority: number) => {
          const across = candidates.get(id) ?? new Map<string, Candidate[]>();
          const local = across.get(provider) ?? [];
          const best = local[0]?.priority ?? -1;
          if (best < priority) across.set(provider, [{ reading, priority }]);
          else if (best === priority && !local.some((item) => item.reading === reading)) local.push({ reading, priority });
          candidates.set(id, across);
        };
        for (const reading of byProvider.get(provider) ?? []) {
          register(reading.model, reading, reading.entry ? 1 : 0);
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

/**
 * Registration facts for a public v3 reading on an optional API. `request` is what the API accepts in a request for the
 * model (a listing-only reading has blocks without `apis`); null where no block is published for it.
 */
export function readingRegistration(reading: ReadingJSON, api: string | null) {
  const validApi = api !== null && (reading.apis?.includes(api) ?? false) ? api : null;
  const effortUpdates = validApi === null
    ? null
    : reading.effort_updates && Object.hasOwn(reading.effort_updates, validApi)
      ? reading.effort_updates[validApi]!
      : false;
  return {
    input_kinds: reading.modalities?.input ?? null,
    effort_levels: reading.effort_levels ?? null,
    effort_default: validApi === null ? null : (reading.effort_default ?? null),
    effort_updates: effortUpdates,
    request: api === null ? null : (reading.request?.[api] ?? null),
  };
}

/** Evaluate a public v3 `Reading` for concrete request facts at `generatedAt`. */
export function evaluateReading(
  reading: ReadingJSON,
  facts: Readonly<Record<string, unknown>>,
  generatedAt: string,
  client: string | null = null,
  unknownRewrite = false,
) {
  const cache = expandCache(reading.cache);
  const profileId = unknownRewrite ? null : select(cache.regimes, facts);
  const profile = profileId === null ? undefined : cache.profiles[profileId];
  const rates = reading.price?.text ?? [];
  const billing = reading.price?.billing ?? [];
  // readingRegistration checks the API against the reading's own: a listing-only reading has request blocks without apis.
  const api = typeof facts.api === "string" ? facts.api : null;
  const throughClient = client !== null && profile?.through && Object.hasOwn(profile.through, client)
    ? profile.through[client]!.rely_on_s
    : null;
  const ref = reading.price?.reference;
  return {
    access: reading.access ?? null,
    billing: select(billing, facts),
    reference: ref ?? null,
    reference_ref: ref?.status === "known" ? ref.ref : null,
    price: [
      ...(["input", "output", "cache_read"] as const).map((meter) => price(rates, facts, generatedAt, (card) => card?.[meter] ?? null)),
      unknownRewrite ? null : price(rates, facts, generatedAt, (card) => profileId === null ? card?.cache_write?.["*"] ?? null : writePrice(card, profileId)),
    ],
    retention_s: profile?.retention_s ?? null,
    rely_on_s: throughClient ?? profile?.rely_on_s ?? null,
    recommended_api: reading.apis?.[0] ?? null,
    registration: readingRegistration(reading, api),
    limits: {
      input_window: reading.limits?.input_window?.value ?? null,
      max_output: reading.limits?.max_output?.value ?? null,
    },
    output_kinds: reading.modalities?.output ?? null,
    conditions: reading.price?.conditions ?? [],
    promotional: reading.price?.promotional === true,
  };
}
