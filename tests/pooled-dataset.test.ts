// The published dataset against the pooled cache lifetime (src/core/pooled.ts): the safe value of each kind, the v3
// profiles, their build-time proofs and the side-by-side windows must agree. Reads data/published as `npm run data`
// writes it; the inputs (runs, access, documented lifetimes) come from the published catalog, the public profiles from
// `/api/v3/readings/{provider}`, and the internal checks/proofs from the v3 build helpers.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { durationSeconds, type RetentionProfile } from "../src/core/cache.ts";
import { activePool, bindingPool, degradedClients, hitRateInside, poolDocumentedS, pooledLifetime } from "../src/core/pooled.ts";
import { ext, type Catalog, type Meta as SiteMeta, type ModelExtension } from "../src/core/schema.ts";
import { durationId } from "../src/core/v3/conditions.ts";
import { Meta, One, ProviderReadings, type ProfileJSON, type ReadingJSON } from "../src/core/v3/contract.ts";
import { entryBuilder, evaluationsOf } from "../src/core/v3/entries.ts";
import type { InternalEntryJSON, EvaluationsJSON } from "../src/core/v3/internal-contract.ts";
import { expandCache, type ExpandedCache } from "../src/core/v3/select.ts";
import { ROOT } from "./helpers.ts";

const published = join(ROOT, "data/published");
const meta = Meta.parse(JSON.parse(readFileSync(join(published, "v3/meta.json"), "utf8")));
const siteMeta = JSON.parse(readFileSync(join(published, "site/data/meta.json"), "utf8")) as SiteMeta;
const catalog = JSON.parse(readFileSync(join(published, "site/api.json"), "utf8")) as Catalog;
const readingsEnvelope = One(ProviderReadings);
const snapshot = { contract_version: 3 as const, dataset_version: meta.dataset_version, generated_at: meta.generated_at };
const buildEntry = entryBuilder(catalog, snapshot);

/** The measurements file (data/sources/observed.json) the rows of the blueprint's table 1.4 were read from on 2026-12-11. */
const OBSERVED = "72f4a5da5ff1bda5567c8b83a2a07dd5ad5fc0cea5a4b9852baf91121c31d13d";
const verifiable = siteMeta.measurements?.sha256 === OBSERVED;

interface Row {
  ref: string;
  reading: ReadingJSON;
  cache: ExpandedCache;
  internal: InternalEntryJSON;
  x: ModelExtension;
  evaluations: EvaluationsJSON;
}
const rows: Row[] = readdirSync(join(published, "v3/readings")).filter((file) => file.endsWith(".json")).sort().flatMap((file) => {
  const shard = readingsEnvelope.parse(JSON.parse(readFileSync(join(published, "v3/readings", file), "utf8"))).data;
  const provider = shard.provider;
  return shard.readings
    .filter((reading) => !reading.listing_only)
    .map((reading) => {
      const model = catalog[provider]!.models[reading.model]!;
      const { data: internal } = buildEntry({ provider, model, listing: null, listedAt: null });
      return {
        ref: `${provider}/${reading.model}`,
        reading,
        cache: expandCache(reading.cache),
        internal,
        x: ext(model),
        evaluations: evaluationsOf(ext(model)),
      };
    });
});

/**
 * The measured profiles of that file's entries: 133 on the import of 2026-12-11, one fewer for each entry named here
 * (each had one) whose measurements the dataset reports as left out because models.dev has removed the entry.
 */
const REMOVED_SINCE = ["openrouter/inclusionai/ling-3.0-flash-vl"]; // models.dev be02bba, 2026-12-15
const measuredProfiles = 133 - siteMeta.issues.filter((issue) => issue.code === "orphan-observation" && REMOVED_SINCE.includes(issue.target ?? "")).length;

const hintId = (hint: string): string => {
  const seconds = durationSeconds(hint);
  return seconds === undefined ? hint : durationId(seconds);
};
const SAFE = { short: "cache_short", long: "cache_long" } as const;

/** The kind of a published profile: an entry publishes one profile per kind, `short_profile` and `long_profile`. */
function kindOf(cache: ExpandedCache, id: string): RetentionProfile {
  if (id === cache.short_profile) return "short";
  if (id === cache.long_profile) return "long";
  throw new Error(`profile ${id} is neither short_profile nor long_profile`);
}

/**
 * The profile a run, a pool or a proof of one kind and asked lifetime belongs to, as `cacheOf` (src/core/v3/cache.ts)
 * assigns it: the profile of the value asked; none asked, the default profile (short) or the long one; a value no
 * profile has, the long one. Null = none.
 */
function profileOf(cache: ExpandedCache, x: ModelExtension, kind: RetentionProfile, value: string | null): string | null {
  const id = kind === "short" ? cache.short_profile : cache.long_profile;
  if (id === null) return null;
  if (value !== null) return hintId(value) === id || (kind === "long" && !Object.hasOwn(cache.profiles, hintId(value))) ? id : null;
  if (kind === "long") return id;
  const fallback = x.request_controls.items.find((item) => item.id === "cache.retention")?.default?.value;
  return (typeof fallback === "string" ? hintId(fallback) : cache.short_profile) === id ? id : null;
}

const profilesOf = (row: Row): [string, ProfileJSON, RetentionProfile][] =>
  Object.entries(row.cache.profiles).map(([id, profile]) => [id, profile, kindOf(row.cache, id)]);

describe("the published dataset agrees with the pooled lifetime", () => {
  it("reads every published entry", () => {
    expect(rows.length).toBe(meta.counts.entries);
    expect(rows.some(({ x }) => x.cache.evaluations.length > 0)).toBe(true);
  });

  it("1. gives each measured safe value of a kind as the lowest measured rely_on_s of the v3 profiles of that kind", () => {
    let checked = 0;
    for (const row of rows) {
      for (const kind of ["short", "long"] as const) {
        const safe = row.x.safe[SAFE[kind]];
        if (safe.source !== "measured") continue;
        const measured = profilesOf(row).filter(([, profile, of]) => of === kind && profile.source === "measured").map(([, profile]) => profile.rely_on_s ?? null);
        expect(measured.length, `${row.ref} ${kind}`).toBeGreaterThan(0);
        expect(Math.min(...measured.map((value) => value ?? Number.POSITIVE_INFINITY)), `${row.ref} ${kind}`).toBe(safe.value);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
    if (verifiable) expect(checked).toBe(measuredProfiles);
  });

  it("2. gives hit_rate_inside 1 to every profile whose lifetime proofs are all met", () => {
    let proven = 0;
    for (const row of rows) {
      const proofs = row.evaluations.cache_proofs;
      for (const [id, profile, kind] of profilesOf(row)) {
        const own = proofs.filter((proof) => proof.retention_profile === kind && profileOf(row.cache, row.x, kind, proof.value) === id);
        if (own.length === 0 || !own.every((proof) => proof.met)) continue;
        expect(profile.hit_rate_inside, `${row.ref} [${id}]`).toBe(1);
        proven++;
      }
    }
    expect(proven).toBeGreaterThan(0);
    if (verifiable) expect(proven).toBe(11);
  });

  it("3. rests every profile on its binding pool: through names only a client degradedClients proves lower", () => {
    let measured = 0;
    let named = 0;
    for (const row of rows) {
      const { x } = row;
      for (const [id, profile, kind] of profilesOf(row)) {
        const where = `${row.ref} [${id}]`;
        const internalProfile = row.internal.cache.profiles[id]!;
        const runs = x.cache.evaluations.filter((run) => run.retention_profile === kind);
        const documentedS = x.cache.lifetime[kind].documented_s;
        const binding = bindingPool(pooledLifetime(runs, x.access, documentedS).pools.filter((pool) => profileOf(row.cache, x, kind, pool.value) === id));
        const through = binding ? degradedClients(activePool(runs, x.access).active, binding, poolDocumentedS(binding.value, documentedS)) : {};
        expect(profile.through ?? {}, where).toEqual(through);
        named += Object.keys(profile.through ?? {}).length;
        // Emitted when known: a number from 0.8 to 1 in 4 decimals; omitted when null on the v3 wire.
        expect(profile.hit_rate_inside ?? null, where).toBe(hitRateInside(binding));
        if (profile.hit_rate_inside != null) {
          expect(profile.hit_rate_inside, where).toBeGreaterThanOrEqual(0.8);
          expect(profile.hit_rate_inside, where).toBeLessThanOrEqual(1);
          expect(Math.round(profile.hit_rate_inside * 10_000) / 10_000, where).toBe(profile.hit_rate_inside);
        }
        if (binding === null) {
          expect(profile.source ?? null, where).not.toBe("measured");
          expect(internalProfile.checks.filter(({ counts }) => counts), where).toEqual([]);
          continue;
        }
        measured++;
        expect(profile.rely_on_s ?? null, where).toBe(binding.safe_s);
        expect({ source: profile.source ?? null, date: profile.date ?? null }, where).toEqual({ source: "measured", date: binding.date });
        expect(internalProfile.measured_with.map(({ client }) => client), where).toEqual(binding.clients);
        const counted = runs.filter((run) => run.lifetime_s !== null && binding.evaluation_ids.includes(run.id)).length;
        expect(internalProfile.checks.filter(({ counts }) => counts).length, where).toBe(counted);
      }
    }
    expect(measured).toBeGreaterThan(0);
    // On the measurements of 2026-12-11, no window proves a client lower (0 of 46 arm tests).
    if (verifiable) expect({ measured, named }).toEqual({ measured: measuredProfiles, named: 0 });
  });

  // Blueprint 1.4: [entry, profile, rely_on_s, hit_rate_inside].
  const VERIFIED: [string, string, number, number | null][] = [
    ["openai-codex/gpt-6.2-sol", "implicit", 1800, 0.83],
    ["openai-codex/gpt-6-luna", "implicit", 1800, 0.8713],
    ["openai-codex/gpt-6.2-astra", "implicit", 1800, 0.96],
    ["openai-codex/gpt-6-astra", "implicit", 1200, 0.9474],
    ["openai-codex/gpt-6.1-terra", "implicit", 1800, 0.96],
    ["openai-codex/gpt-6.1-sol", "implicit", 300, 0.8571],
    ["devin/deepseek-v4-1-flash-1017", "implicit", 0, null],
    ["anthropic/claude-opus-5-5", "5m", 300, 1],
    ["anthropic/claude-opus-5-5", "1h", 3600, 1],
    ["openai/gpt-6.2-sol", "30m", 1800, 1],
    ["openai/gpt-6.2-sol", "12h", 43200, 1],
    ["openrouter/motif-technologies/motif-3", "implicit", 1800, 0.92],
  ];

  it.skipIf(!verifiable)("4. publishes the 12 rows verified by hand on the measurements of 2026-12-11", () => {
    const byRef = new Map(rows.map((row) => [row.ref, row]));
    expect(VERIFIED).toHaveLength(12);
    for (const [ref, id, rely, rate] of VERIFIED) {
      const profile = byRef.get(ref)?.cache.profiles[id];
      expect(profile, `${ref} [${id}]`).toBeDefined();
      expect({ rely_on_s: profile!.rely_on_s ?? null, hit_rate_inside: profile!.hit_rate_inside ?? null, source: profile!.source ?? null, through: profile!.through ?? {} }, `${ref} [${id}]`)
        .toEqual({ rely_on_s: rely, hit_rate_inside: rate, source: "measured", through: {} });
    }
    // At 0 s the counted rows give the share that hit at every age: Pi's footer reads `hit 28/52`.
    const flash = byRef.get("devin/deepseek-v4-1-flash-1017")!.internal.cache.profiles.implicit!.checks.filter(({ counts }) => counts);
    expect(flash.reduce((sum, row) => [sum[0]! + row.hits, sum[1]! + row.checks], [0, 0])).toEqual([28, 52]);
  });
});
