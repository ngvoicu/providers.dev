// Lossless projection from build-time internal readings to the public /api/v3/readings/{provider} contract.
// Halts loudly on any invariant violation rather than silently dropping or rewriting data.
import { isDeepStrictEqual } from "node:util";
import {
  ProviderReadings,
  Reading,
  type Cache,
  type Card,
  type Limit,
  type PiWay,
  type Price,
  type Profile,
  type ProviderReadingsJSON,
  type ReadingJSON,
} from "./contract.ts";
import type {
  InternalCache,
  InternalCard,
  InternalProfile,
  InternalProviderReadingsJSON,
  InternalRates,
  InternalReadingJSON,
  PairJSON,
} from "./internal-contract.ts";
import { registration } from "./entries.ts";
import type { z } from "zod";

const some = (object: Record<string, unknown>): boolean => Object.keys(object).length > 0;
function halt(why: string, reading: Pick<InternalReadingJSON, "provider" | "model">): never {
  throw new Error(`v3 projection invariant violated (${why}): ${reading.provider}/${reading.model}`);
}

function totals(checks: readonly z.infer<typeof InternalProfile>["checks"][number][]): { hits: number; checks: number } {
  let hits = 0;
  let count = 0;
  for (const item of checks) {
    if (!item.counts) continue;
    hits += item.hits;
    count += item.checks;
  }
  return { hits, checks: count };
}

function projectCard(card: z.infer<typeof InternalCard> | null): z.infer<typeof Card> | null {
  if (card === null) return null;
  const { cache_write, ...rest } = card;
  return some(cache_write) ? { ...rest, cache_write } : rest;
}

function projectRates(rates: z.infer<typeof InternalRates>): Pick<z.infer<typeof Price>, "text" | "other"> {
  const out: Pick<z.infer<typeof Price>, "text" | "other"> = {};
  if (rates.text.length > 0) {
    out.text = rates.text.map(({ when, value }) => ({ when, value: projectCard(value) }));
  }
  if (rates.other.length > 0) {
    out.other = rates.other;
  }
  return out;
}

function projectLimit(
  value: number | null,
  note: InternalReadingJSON["limit_notes"]["input_window"],
  key: "input_window" | "max_output",
  reading: Pick<InternalReadingJSON, "provider" | "model">,
): z.infer<typeof Limit> | undefined {
  if (value === null && note.source === null && note.date === null && !note.at_least) return undefined;
  const source = note.source;
  if (source === null) halt(`limit ${key} has value without source`, reading);
  const out: z.infer<typeof Limit> = { value, source };
  if (note.date !== null) out.date = note.date;
  if (note.at_least) {
    if (key === "max_output") halt("max_output with at_least", reading);
    out.at_least = true;
  }
  return out;
}

export function projectPrice(reading: Pick<InternalReadingJSON, "provider" | "model" | "pricing">): z.infer<typeof Price> | undefined {
  const p = reading.pricing;
  const out: z.infer<typeof Price> = { ...projectRates(p.rates) };
  if (some(out)) {
    if (p.stamp.source !== null) out.source = p.stamp.source;
    if (p.stamp.date !== null) out.date = p.stamp.date;
  } else if (p.stamp.source !== null && p.rates.withheld.length === 0) {
    halt("price stamp with no price", reading);
  }
  if (p.promotional) out.promotional = true;
  if (p.conditions.length > 0) out.conditions = p.conditions;
  if (p.billing.length > 0) out.billing = p.billing;
  if (p.reference !== null) {
    if (p.reference.status === "known") {
      out.reference = {
        status: "known",
        ref: p.reference.ref,
        ...(p.reference.rates ? projectRates(p.reference.rates) : {}),
      };
    } else {
      out.reference = { status: "unknown", reason: p.reference.reason };
    }
  }
  return some(out) ? out : undefined;
}

function projectProfile(profile: z.infer<typeof InternalProfile>, reading: Pick<InternalReadingJSON, "provider" | "model">): z.infer<typeof Profile> {
  const out: z.infer<typeof Profile> = {};
  const t = totals(profile.checks);
  if (profile.rely_on_s !== null) out.rely_on_s = profile.rely_on_s;
  if (profile.retention_s !== null) out.retention_s = profile.retention_s;
  const source = profile.stamp.source;
  if (source !== null) {
    if (source === "listing") halt("cache profile sourced from listing", reading);
    out.source = source;
  }
  if (profile.stamp.date !== null) out.date = profile.stamp.date;
  const hitsInside = profile.hits_inside ?? null;
  const checksInside = profile.checks_inside ?? null;
  if ((hitsInside !== null) !== (checksInside !== null)) {
    halt("cache profile hits_inside and checks_inside must appear together", reading);
  }
  if (profile.control_only === true) {
    if (profile.rely_on_s !== 0 || (profile.hit_rate_inside ?? null) !== null || hitsInside !== null || checksInside !== null) {
      halt("cache profile control_only requires rely_on_s === 0 and no inside rate/counts", reading);
    }
    out.control_only = true;
  }
  if (profile.hit_rate_inside !== null && profile.hit_rate_inside !== undefined) out.hit_rate_inside = profile.hit_rate_inside;
  if (hitsInside !== null && checksInside !== null) {
    if (profile.rely_on_s === null || profile.rely_on_s === 0) {
      halt("cache profile hits_inside/checks_inside requires positive rely_on_s", reading);
    }
    if (hitsInside > checksInside || checksInside === 0) {
      halt("cache profile invalid hits_inside/checks_inside", reading);
    }
    if (out.hit_rate_inside !== undefined) {
      out.hits_inside = hitsInside;
      out.checks_inside = checksInside;
    }
  }
  if (t.checks > 0) {
    out.hits = t.hits;
    out.checks = t.checks;
  }
  if (some(profile.through)) {
    out.through = Object.fromEntries(
      Object.entries(profile.through).map(([client, rely_on_s]) => {
        const own = totals(profile.checks.filter((item) => item.client === client));
        const inside = rely_on_s > 0 ? profile.through_inside?.[client] : undefined;
        return [client, {
          rely_on_s,
          ...(own.checks > 0 ? own : {}),
          ...(inside && inside.checks > 0 ? { hits_inside: inside.hits, checks_inside: inside.checks } : {}),
        }];
      }),
    );
  }
  return out;
}

export function projectCache(reading: Pick<InternalReadingJSON, "provider" | "model" | "cache" | "controls">): z.infer<typeof Cache> | undefined {
  const c: z.infer<typeof InternalCache> = reading.cache;
  const k = reading.controls["cache.retention"];
  if (c.support === "unknown" && !some(c.profiles)) {
    if (c.regimes.length > 0 || (k.options?.length ?? 0) > 0) halt("regimes or options without profiles", reading);
    return undefined;
  }
  if (c.support === "no") {
    for (const profile of Object.values(c.profiles)) {
      if (profile.rely_on_s !== 0 || profile.retention_s !== 0 || profile.checks.length > 0) halt("lifetime on support:no", reading);
    }
    if (c.regimes.length > 0 || (k.options?.length ?? 0) > 0) halt("regimes/options on support:no", reading);
    return { support: "no" };
  }
  const alwaysShort = c.regimes.length === 1 && !some(c.regimes[0]!.when);
  if (alwaysShort && c.regimes[0]!.value !== c.short_profile) halt("unconditional regime != short_profile", reading);
  if (!alwaysShort && c.regimes.length === 0) halt("profiles without regimes", reading);

  const options = k.options ?? [];
  // Note: `k.support === "unsupported"` with empty `options`/`default` is valid when `c.support === "yes"`
  // (e.g. models with implicit caching only whose `cache.retention` request parameter is unsupported); v3
  // intentionally omits `cache.retention` in that case. Halt if `options` or `default` disagree with `k.support`.
  if ((k.support === "supported") !== (options.length > 0)) halt("retention support without options", reading);
  if (k.support !== "supported" && k.default.length > 0) halt("retention default without supported retention", reading);

  const builtProfiles = Object.fromEntries(
    Object.entries(c.profiles).map(([id, profile]) => [id, projectProfile(profile, reading)]),
  );
  const profileKeys = Object.keys(builtProfiles);
  if (
    c.support === "yes" &&
    alwaysShort &&
    profileKeys.length === 1 &&
    profileKeys[0] === "implicit" &&
    !some(builtProfiles.implicit!) &&
    c.long_profile === null &&
    options.length === 0
  ) {
    return { support: "yes" };
  }

  const out: z.infer<typeof Cache> = { support: c.support, profiles: builtProfiles };
  if (c.short_profile !== null) out.short_profile = c.short_profile;
  if (c.long_profile !== null) out.long_profile = c.long_profile;
  if (!alwaysShort) out.regimes = c.regimes;

  if (options.length > 0) {
    const defRows = k.default;
    let explicitNull = false;
    if (defRows.length === 0) {
      explicitNull = true;
    } else if (defRows.length === 1 && !some(defRows[0]!.when) && defRows[0]!.value === c.short_profile) {
      explicitNull = false;
    } else {
      halt("non-short or conditional retention default", reading);
    }
    out.retention = {
      ...(explicitNull ? { default: null } : {}),
      options: options.map((option) => {
        const profileId = option.profile;
        if (profileId === null || profileId !== option.value) halt("option value != profile", reading);
        return {
          profile: profileId,
          ...(some(option.when) ? { when: option.when } : {}),
          settings: option.settings,
        };
      }),
    };
  }
  return out;
}

/** Project one build-time reading into the clean public v3 Reading shape. */
export function projectReading(reading: Omit<InternalReadingJSON, "comparison" | "pi">, hasListing = true): ReadingJSON {
  const offer = reading.offers[0];
  if (hasListing) {
    if (reading.offers.length !== 1 || !offer) halt("offers.length !== 1", reading);
    if (offer.id !== reading.model) halt("offer.id !== reading.model", reading);
    if (offer.aliases.length > 0) halt("offer.aliases non-empty", reading);
    // Note: `offer.removed_on` stays build-time internal for planning, proof, and detail views; omit from Reading.
    const linked = offer.entry?.provider === reading.provider && offer.entry.model === reading.model;
    if (reading.entry !== linked) halt("unlinked entry mismatch", reading);
  } else {
    if (!reading.entry) halt("listing_only without listing", reading);
    if (reading.offers.length > 0) halt("offers present without listing", reading);
  }

  const out: ReadingJSON = { model: reading.model, name: reading.name };
  if (!reading.entry) out.listing_only = true;
  if (reading.access !== null) out.access = reading.access;
  const releaseDate = reading.release_date ?? offer?.released ?? null;
  if (releaseDate !== null) out.release_date = releaseDate;
  if (offer && offer.variants.length > 0) out.variants = offer.variants;

  const iw = projectLimit(reading.limits.input_window, reading.limit_notes.input_window, "input_window", reading);
  const mo = projectLimit(reading.limits.max_output, reading.limit_notes.max_output, "max_output", reading);
  if (iw || mo) {
    out.limits = {
      ...(iw ? { input_window: iw } : {}),
      ...(mo ? { max_output: mo } : {}),
    };
  }

  const reg = registration(reading, reading.offers, null);
  if (reg.input_kinds !== null || reading.modalities.output !== null) {
    out.modalities = {
      ...(reg.input_kinds !== null ? { input: reg.input_kinds } : {}),
      ...(reading.modalities.output !== null ? { output: reading.modalities.output } : {}),
    };
  }

  const ids = Object.keys(reading.apis);
  if ((reading.recommended_api === null) !== (ids.length === 0) || (reading.recommended_api !== null && !Object.hasOwn(reading.apis, reading.recommended_api))) {
    halt("APIs without recommended_api", reading);
  }
  const modelLevels = reading.effort_levels;
  let effortLevels: string[] | null = modelLevels ?? reg.effort_levels;
  if (ids.length > 0) {
    const defaults = ids.map((id) => reading.apis[id]!.effort_default);
    if (new Set(defaults).size > 1) {
      halt("per-API effort_default divergence", reading);
    }
    const recApiLevels = reading.apis[reading.recommended_api!]!.effort_levels;
    if (modelLevels !== null) {
      if (reg.effort_levels !== null && !isDeepStrictEqual(modelLevels, reg.effort_levels)) {
        halt("listing effort_levels divergence", reading);
      }
      if (modelLevels.length === 0) {
        if (!isDeepStrictEqual(recApiLevels, [])) {
          halt("recommended_api effort_levels diverges from model", reading);
        }
      }
      // The model's levels that the recommended API accepts: never one it rejects, nor one of its own ("disabled").
      effortLevels = modelLevels.filter((level) => recApiLevels?.includes(level));
      if (modelLevels.length > 0 && effortLevels.length === 0) {
        halt("recommended_api accepts none of the model's effort_levels", reading);
      }
      if (defaults[0] !== null && modelLevels.includes(defaults[0]!) && !effortLevels.includes(defaults[0]!)) {
        halt("recommended_api does not accept the default effort", reading);
      }
    } else {
      const recLevels = recApiLevels ?? reg.effort_levels;
      if (reg.effort_levels !== null && !isDeepStrictEqual(recLevels, reg.effort_levels)) {
        halt("listing effort_levels divergence", reading);
      }
      effortLevels = recLevels;
    }
    if (defaults[0] !== null) out.effort_default = defaults[0]!;
    const orderedApis = [reading.recommended_api!, ...ids.filter((id) => id !== reading.recommended_api)];
    out.apis = orderedApis;
    const updates: Record<string, true | null> = {};
    for (const id of orderedApis) {
      const value = reading.apis[id]!.effort_updates;
      if (value === true) updates[id] = true;
      else if (value === null) updates[id] = null;
    }
    if (some(updates)) out.effort_updates = updates;
  } else if (modelLevels !== null && reg.effort_levels !== null && !isDeepStrictEqual(modelLevels, reg.effort_levels)) {
    halt("listing effort_levels divergence", reading);
  }
  if (effortLevels !== null) out.effort_levels = effortLevels;

  const tier = reading.controls.service_tier;
  if (tier.support === "supported") {
    if (tier.default.length > 0 || (tier.options ?? []).some((item) => some(item.when) || item.settings.length > 0 || item.profile !== null)) {
      halt("conditional service_tier", reading);
    }
    const tiers = (tier.options ?? []).map((item) => item.value);
    if (tiers.length === 0) halt("service_tier supported without options", reading);
    out.service_tiers = tiers;
  } else if (tier.support !== "unknown") {
    halt("service_tier unsupported", reading);
  }

  const price = projectPrice(reading);
  if (price !== undefined) out.price = price;
  const cache = projectCache(reading);
  if (cache !== undefined) out.cache = cache;
  const request = projectRequest(reading, out.apis);
  if (request !== undefined) out.request = request;

  return Reading.parse(out);
}

/**
 * The request blocks, in the order of the reading's APIs (a listing-only reading's by name). A block's keys are a
 * subset of the reading's APIs; `sources` names only facts the block has, each from another source than `source`;
 * a stated `thinking_types` names at least one value; and nothing comes from Pi's catalog or a listing.
 */
function projectRequest(reading: Pick<InternalReadingJSON, "provider" | "model" | "request">, apis: readonly string[] | undefined): ReadingJSON["request"] {
  const blocks = reading.request;
  if (blocks === undefined) return undefined;
  const ids = Object.keys(blocks);
  if (ids.length === 0) halt("empty request", reading);
  if (apis !== undefined && ids.some((id) => !apis.includes(id))) halt("request API not among apis", reading);
  for (const block of Object.values(blocks)) {
    // The types already rule both out; the build data is checked all the same.
    const named: string[] = [block.source, ...Object.values(block.sources ?? {})];
    if (named.some((source) => source === "pi.dev" || source === "listing")) halt("request source pi.dev or listing", reading);
    for (const [fact, source] of Object.entries(block.sources ?? {})) {
      if (source === block.source || (block as Record<string, unknown>)[fact] === undefined) halt("request sources names a fact it need not", reading);
    }
    if (block.sources !== undefined && Object.keys(block.sources).length === 0) halt("empty request sources", reading);
    if (block.thinking_types !== undefined && block.thinking_types !== null && Object.keys(block.thinking_types).length === 0) halt("empty thinking_types", reading);
  }
  const order = apis ?? [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(order.filter((id) => Object.hasOwn(blocks, id)).map((id) => [id, blocks[id]!]));
}

/** Order readings strictly by offer position (when listed) and project a full provider shard. */
export function projectProviderReadings(doc: InternalProviderReadingsJSON): ProviderReadingsJSON {
  const hasListing = doc.listing !== null;
  const ordered = hasListing
    ? [...doc.readings].sort((a, b) => {
        if (a.offers.length !== 1) halt("offers.length !== 1", a);
        if (b.offers.length !== 1) halt("offers.length !== 1", b);
        return a.offers[0]!.position - b.offers[0]!.position;
      })
    : [...doc.readings];
  return ProviderReadings.parse({
    provider: doc.provider,
    readings: ordered.map((reading) => projectReading(reading, hasListing)),
  });
}

/**
 * Derive Pi lookup pairs purely from `meta.directory.pi_routes` and v3 shards (`[model, ...(variants ?? [])]`).
 * Returns a map keyed by `${provider}/${model}` with sorted `PairJSON[]` lists.
 */
export function derivePiPairs(
  shards: Iterable<ProviderReadingsJSON>,
  piRoutes: readonly z.infer<typeof PiWay>[],
): Map<string, PairJSON[]> {
  const byProvider = new Map<string, readonly ReadingJSON[]>();
  const pairsByRef = new Map<string, PairJSON[]>();
  for (const shard of shards) {
    byProvider.set(shard.provider, shard.readings);
    for (const reading of shard.readings) {
      pairsByRef.set(`${shard.provider}/${reading.model}`, []);
    }
  }
  for (const route of piRoutes) {
    for (const sign_in of ["api_key", "login"] as const) {
      const providers = route[sign_in];
      if (!providers) continue;
      const hits = new Map<string, { provider: string; reading: ReadingJSON }[]>();
      for (const provider of providers) {
        for (const reading of byProvider.get(provider) ?? []) {
          const ids = new Set([reading.model, ...(reading.variants ?? [])]);
          for (const id of ids) {
            const list = hits.get(id) ?? [];
            list.push({ provider, reading });
            hits.set(id, list);
          }
        }
      }
      for (const [model, rows] of hits) {
        const entries = rows.filter(({ reading }) => !reading.listing_only);
        for (const { provider, reading } of entries.length > 0 ? entries : rows) {
          pairsByRef.get(`${provider}/${reading.model}`)!.push({ provider: route.pi_provider, sign_in, model });
        }
      }
    }
  }
  return pairsByRef;
}

const pairKey = (pair: PairJSON): string => `${pair.provider}\0${pair.sign_in}\0${pair.model}`;

/** Halt build if derived v3 Pi pairs diverge from build-time `addPiPairs` on any reading. */
export function assertPiParity(
  internalShards: Iterable<InternalProviderReadingsJSON>,
  v3Shards: Iterable<ProviderReadingsJSON>,
  piRoutes: readonly z.infer<typeof PiWay>[],
): void {
  const derived = derivePiPairs(v3Shards, piRoutes);
  for (const shard of internalShards) {
    for (const reading of shard.readings) {
      const ref = `${shard.provider}/${reading.model}`;
      const want = [...new Set(reading.pi.map(pairKey))].sort();
      const got = [...new Set((derived.get(ref) ?? []).map(pairKey))].sort();
      if (!isDeepStrictEqual(want, got)) {
        throw new Error(`v3 Pi derivation mismatch on ${ref}: expected [${want.join(", ")}], derived [${got.join(", ")}]`);
      }
    }
  }
}
