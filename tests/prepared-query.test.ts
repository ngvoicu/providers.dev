import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ENTRY_QUERIES } from "../scripts/lib/api-ledger.ts";
import { bundleData } from "../scripts/lib/bundle-files.ts";
import { NO_CACHE_MANAGEMENT } from "../src/core/cache-management.ts";
import { rankMatches, searchPaths } from "../src/core/calc-url.ts";
import { LIFETIME_KNOWN } from "../src/core/catalog-filters.ts";
import { prepare, runPrepared } from "../src/core/prepared-query.ts";
import { parseQuery, runQuery, SORT_KEYS, type Query, type QueryRow, type SortOrder } from "../src/core/query.ts";
import { readingDirectory } from "../src/core/v3/api.ts";
import { ROOT } from "./helpers.ts";

function makeRow(over: Partial<QueryRow> & { provider: string; model: string }): QueryRow {
  const { provider, model } = over;
  return {
    ref: `${provider}/${model}`,
    provider,
    model,
    name: over.name ?? model,
    family: over.family ?? null,
    canonical_id: over.canonical_id ?? null,
    type: over.type ?? "chat",
    access: over.access ?? "api",
    origin: over.origin ?? "upstream",
    cache: over.cache ?? "unknown",
    cache_modes: over.cache_modes ?? [],
    context: over.context ?? null,
    max_output: over.max_output ?? null,
    evaluation_count: over.evaluation_count ?? 0,
    release_date: over.release_date ?? null,
    price_in: over.price_in ?? null,
    price_out: over.price_out ?? null,
    verified: over.verified ?? null,
    changed: over.changed ?? { "models.dev": null, "providers.dev": null, "pi.dev": null },
    shard: over.shard ?? 0,
    cache_lifetime: over.cache_lifetime ?? { short: { basis: "none", safe_s: null }, long: { basis: "none", safe_s: null } },
    cache_management: over.cache_management ?? NO_CACHE_MANAGEMENT,
    safe: over.safe ?? { input_window: { value: null }, differing: [] },
  };
}

/** Deterministic xorshift32 PRNG for reproducible fuzz queries. */
function rng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x100000000;
  };
}

const pick = <T>(rand: () => number, items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;

function assertSameResult(rows: readonly QueryRow[], prepared: ReturnType<typeof prepare<QueryRow>>, query: Query, today: string, label: string): void {
  const expected = runQuery(rows, query, today);
  const actual = runPrepared(prepared, query, today);
  expect(
    { total: actual.total, limit: actual.limit, offset: actual.offset, next_offset: actual.next_offset, refs: actual.data.map((r) => r.ref) },
    label,
  ).toEqual(
    { total: expected.total, limit: expected.limit, offset: expected.offset, next_offset: expected.next_offset, refs: expected.data.map((r) => r.ref) },
  );
}

describe("prepare and runPrepared", () => {
  const today = "2026-12-08";

  it("sorts changed by the newest contributing source date, with null last and provider/model ties", () => {
    const rows = [
      makeRow({ provider: "z", model: "one", changed: { "models.dev": "2026-12-01", "providers.dev": null, "pi.dev": null } }),
      makeRow({ provider: "a", model: "two", changed: { "models.dev": "2026-11-20", "providers.dev": "2026-12-02", "pi.dev": "2026-11-20" } }),
      makeRow({ provider: "a", model: "one", changed: { "models.dev": null, "providers.dev": null, "pi.dev": "2026-12-02" } }),
      makeRow({ provider: "a", model: "none", changed: { "models.dev": null, "providers.dev": null, "pi.dev": null } }),
    ];
    const query = { sort: "changed", order: "desc", limit: 50, offset: 0 } as const;
    expect(runQuery(rows, query, today).data.map(({ ref }) => ref)).toEqual(["a/one", "a/two", "z/one", "a/none"]);
    expect(runPrepared(prepare(rows), query, today).data.map(({ ref }) => ref)).toEqual(["a/one", "a/two", "z/one", "a/none"]);
  });

  it("matches runQuery across shuffled edge-case rows with ties, zeros, nulls, month-only dates, and mixed case", () => {
    // Deliberately shuffled input order (not sorted by provider, model).
    const rows: QueryRow[] = [
      makeRow({ provider: "beta", model: "m2", name: "Alpha", price_in: 1, price_out: 2, context: 128_000, max_output: 8192, release_date: "2026-06", verified: "2026-11-01", access: "subscription", origin: "modified", cache: "yes", cache_modes: ["implicit"], evaluation_count: 2, family: "alpha", canonical_id: "lab/alpha", cache_lifetime: { short: { basis: "measured", safe_s: 300 }, long: { basis: "none", safe_s: null } }, safe: { input_window: { value: 128_000 }, differing: ["price"] } }),
      makeRow({ provider: "alpha", model: "z-model", name: "alpha", price_in: 0, price_out: 0, context: 200_000, max_output: 16384, release_date: "2026-06-08", verified: "2026-11-01", access: "api", origin: "added", cache: "yes", cache_modes: ["explicit", "implicit"], evaluation_count: 0, family: "alpha", canonical_id: "lab/alpha", type: null, cache_lifetime: { short: { basis: "measured", safe_s: 0 }, long: { basis: "documented", safe_s: 3600 } }, safe: { input_window: { value: 199_000 }, differing: [] } }),
      makeRow({ provider: "alpha", model: "a-model", name: "ALPHA", price_in: 1, price_out: null, context: null, max_output: 8192, release_date: "2025-12", verified: null, access: "unknown", origin: "upstream", cache: "no", type: "embedding", safe: { input_window: { value: null }, differing: ["input_window"] } }),
      makeRow({ provider: "gamma", model: "gpt-zero", name: "GPT Zero", price_in: null, price_out: 0, context: 200_000, max_output: null, release_date: null, verified: "2026-12-07", access: "api", origin: "modified", cache: "unknown", cache_modes: ["explicit"], evaluation_count: 1, cache_lifetime: { short: { basis: "none", safe_s: null }, long: { basis: "measured", safe_s: 3600 } }, safe: { input_window: { value: 128_000 }, differing: [] } }),
      makeRow({ provider: "alpha", model: "m-mid", name: "Beta 2", price_in: 1, price_out: 2, context: 128_000, max_output: 8192, release_date: "2026-06", verified: "2026-11-01", access: "api", origin: "upstream", cache: "yes", family: "beta", safe: { input_window: { value: 200_000 }, differing: [] } }),
      makeRow({ provider: "openrouter", model: "openai/gpt-6", name: "OpenAI: GPT-6", price_in: 5, price_out: 15, context: 1_000_000, max_output: 65536, release_date: "2026-10-15", verified: "2026-12-01", access: "api", origin: "upstream", cache: "yes", cache_modes: ["implicit"], canonical_id: "openai/gpt-6", safe: { input_window: { value: 900_000 }, differing: [] } }),
    ];
    const prepared = prepare(rows);

    for (const sort of SORT_KEYS) {
      for (const order of ["asc", "desc"] as const) {
        for (const offset of [0, 1, 3, 6, 99]) {
          assertSameResult(rows, prepared, { sort, order, limit: 2, offset }, today, `${sort}:${order}:${offset}`);
        }
        assertSameResult(rows, prepared, { provider: ["alpha"], sort, order, limit: 50, offset: 0 }, today, `alpha:${sort}:${order}`);
        assertSameResult(rows, prepared, { provider: ["missing"], sort, order, limit: 50, offset: 0 }, today, `missing:${sort}:${order}`);
        assertSameResult(rows, prepared, { provider: ["alpha", "gamma"], sort, order, limit: 50, offset: 0 }, today, `pair:${sort}:${order}`);
        assertSameResult(rows, prepared, { provider: ["alpha", "beta", "gamma", "openrouter"], sort, order, limit: 50, offset: 0 }, today, `set4:${sort}:${order}`);
      }
    }

    // 150 generated multi-filter queries.
    const rand = rng(0x5eed1234);
    const providers = ["alpha", "beta", "gamma", "openrouter", "absent"];
    const words = ["alpha", "gpt", "openrouter gpt", "lab alpha", "a b c", "nope"];
    for (let i = 0; i < 150; i++) {
      const q: Query = {
        sort: pick(rand, SORT_KEYS),
        order: pick(rand, ["asc", "desc"] as readonly SortOrder[]),
        limit: 1 + Math.floor(rand() * 10),
        offset: Math.floor(rand() * 8),
      };
      if (rand() < 0.35) q.q = pick(rand, words);
      if (rand() < 0.35) q.provider = [...new Set(Array.from({ length: 1 + Math.floor(rand() * 4) }, () => pick(rand, providers)))];
      if (rand() < 0.2) q.family = pick(rand, ["alpha", "beta", "none"]);
      if (rand() < 0.2) q.canonical_id = pick(rand, ["lab/alpha", "openai/gpt-6"]);
      if (rand() < 0.2) q.type = [pick(rand, ["chat", "embedding", ""])];
      if (rand() < 0.25) q.access = [pick(rand, ["api", "subscription", "unknown"])];
      if (rand() < 0.25) q.origin = [pick(rand, ["upstream", "modified", "added"])];
      if (rand() < 0.25) q.cache = [pick(rand, ["yes", "no", "unknown"])];
      if (rand() < 0.2) q.cache_mode = [pick(rand, ["implicit", "explicit"])];
      if (rand() < 0.2) q.lifetime_basis = [pick(rand, ["measured", "documented"])];
      if (rand() < 0.2) q.min_context = pick(rand, [0, 128_000, 200_000]);
      if (rand() < 0.2) q.min_output = pick(rand, [0, 8192, 32_000]);
      if (rand() < 0.2) q.min_input_window = pick(rand, [0, 128_000, 200_000]);
      if (rand() < 0.25) q.max_age_months = pick(rand, [1, 6, 12, 24]);
      if (rand() < 0.25) q.evaluated = rand() < 0.5;
      if (rand() < 0.25) q.disagree = rand() < 0.5;
      assertSameResult(rows, prepared, q, today, `fuzz#${i} ${JSON.stringify(q)}`);
    }
  });

  it("keeps, for the catalog's \"Has data\", a row with a safe lifetime in either profile, 0 included, and hides one with neither", () => {
    type Profile = QueryRow["cache_lifetime"]["short"];
    const none: Profile = { basis: "none", safe_s: null };
    const row = (model: string, short: Profile, long: Profile, over: Partial<QueryRow> = {}): QueryRow => makeRow({ provider: "p", model, cache_lifetime: { short, long }, ...over });
    const rows = [
      row("both-profiles", { basis: "measured", safe_s: 280 }, { basis: "documented", safe_s: 3600 }, { evaluation_count: 2, cache: "yes" }),
      row("short-only", { basis: "documented", safe_s: 300 }, none, { cache: "yes" }),
      row("long-only", none, { basis: "measured", safe_s: 86_400 }, { evaluation_count: 1, cache: "yes" }),
      // 0 is a result: measured it reads "No safe lifetime", stated by a source "No cache".
      row("no-safe-lifetime", { basis: "measured", safe_s: 0 }, none, { evaluation_count: 1, cache: "yes" }),
      row("no-cache", { basis: "documented", safe_s: 0 }, { basis: "documented", safe_s: 0 }, { cache: "no" }),
      // Unknown in both profiles, whatever else is known of the entry.
      row("unknown-evaluated", none, none, { evaluation_count: 3, cache: "yes" }),
      row("unknown", none, none),
    ];
    const prepared = prepare(rows);
    const models = (search: string): string[] => {
      const parsed = parseQuery(new URLSearchParams(search));
      if (!parsed.ok) throw new Error(`not a valid query: ${search}`);
      assertSameResult(rows, prepared, parsed.query, today, search);
      return runPrepared(prepared, parsed.query, today).data.map(({ model }) => model);
    };
    const known = ["both-profiles", "long-only", "no-cache", "no-safe-lifetime", "short-only"];
    expect(models(`lifetime_basis=${LIFETIME_KNOWN}`)).toEqual(known);
    expect(models("lifetime_basis=documented,measured")).toEqual(known);
    // One basis, as a shared link may ask: the profile that has it is enough.
    expect(models("lifetime_basis=measured")).toEqual(["both-profiles", "long-only", "no-safe-lifetime"]);
    expect(models("lifetime_basis=documented")).toEqual(["both-profiles", "no-cache", "short-only"]);
    // Evaluated and Caching are their own filters: each keeps what it keeps alone, of the rows with a lifetime.
    expect(models("evaluated=true")).toEqual(["both-profiles", "long-only", "no-safe-lifetime", "unknown-evaluated"]);
    expect(models("cache=yes")).toEqual(["both-profiles", "long-only", "no-safe-lifetime", "short-only", "unknown-evaluated"]);
    for (const other of ["evaluated=true", "evaluated=false", "cache=yes", "cache=no", "cache=unknown", "evaluated=true&cache=yes", "evaluated=false&cache=yes"]) {
      expect(models(`${other}&lifetime_basis=${LIFETIME_KNOWN}`), other).toEqual(models(other).filter((model) => known.includes(model)));
    }
    expect(models(`evaluated=false&cache=yes&lifetime_basis=${LIFETIME_KNOWN}`)).toEqual(["short-only"]);
  });

  const livePublished = join(ROOT, "data", "published");
  it.skipIf(!existsSync(join(livePublished, "v3", "index.json")) || !existsSync(join(livePublished, "bundle", "rows.txt")))(
    "matches runQuery on the full published catalog for the query matrix, calculator pairs, and 100 generated queries",
    () => {
      const bundle = bundleData(livePublished);
      const directory = readingDirectory(
        readFileSync(join(livePublished, "v3", "meta.json"), "utf8"),
        readFileSync(join(livePublished, "v3", "index.json"), "utf8"),
      );
      const catalog = directory.catalog(bundle)!;

      for (const qs of ENTRY_QUERIES) {
        const parsed = parseQuery(new URLSearchParams(qs));
        expect(parsed.ok, qs).toBe(true);
        if (!parsed.ok) continue;
        assertSameResult(catalog.rows, catalog.prepared, parsed.query, today, qs || "(empty)");
      }

      // Calculator dual parallel queries + rankMatches parity.
      for (const term of ["openrouter gpt", "openai gpt-6.2-astra", "anthropic claude", "google gemini", "claude-subscription fable", "gpt", "devin swe", "no-such-xyz"]) {
        const paths = searchPaths(term);
        const expectedPages = paths.map((path) => {
          const parsed = parseQuery(new URL(path, "https://providers.dev").searchParams);
          expect(parsed.ok, path).toBe(true);
          return runQuery(catalog.rows, parsed.ok ? parsed.query : { sort: "provider", order: "asc", limit: 50, offset: 0 }, today).data;
        });
        const actualPages = paths.map((path) => {
          const parsed = parseQuery(new URL(path, "https://providers.dev").searchParams);
          return runPrepared(catalog.prepared, parsed.ok ? parsed.query : { sort: "provider", order: "asc", limit: 50, offset: 0 }, today).data;
        });
        expect(actualPages.map((p) => p.map((r) => r.ref)), term).toEqual(expectedPages.map((p) => p.map((r) => r.ref)));
        expect(rankMatches(term, actualPages).map((r) => r.ref), `rank:${term}`).toEqual(rankMatches(term, expectedPages).map((r) => r.ref));
      }

      const rand = rng(0xcafebabe);
      const sampleProviders = ["openai", "anthropic", "openrouter", "google", "google-vertex", "devin", "claude-subscription", "absent-provider"];
      const sampleWords = ["gpt", "claude", "gemini", "a", "flash", "openai gpt", "opus 5.5", "free", "deepseek v4 pro"];
      for (let i = 0; i < 100; i++) {
        const q: Query = {
          sort: pick(rand, SORT_KEYS),
          order: pick(rand, ["asc", "desc"] as readonly SortOrder[]),
          limit: pick(rand, [1, 10, 20, 50, 200]),
          offset: pick(rand, [0, 1, 25, 50, 500, 7000, 99999]),
        };
        if (rand() < 0.4) q.q = pick(rand, sampleWords);
        if (rand() < 0.35) q.provider = [...new Set(Array.from({ length: 1 + Math.floor(rand() * 5) }, () => pick(rand, sampleProviders)))];
        if (rand() < 0.2) q.access = [pick(rand, ["api", "subscription", "unknown"])];
        if (rand() < 0.2) q.origin = [pick(rand, ["upstream", "modified", "added"])];
        if (rand() < 0.2) q.cache = [pick(rand, ["yes", "no", "unknown"])];
        if (rand() < 0.15) q.cache_mode = [pick(rand, ["implicit", "explicit"])];
        if (rand() < 0.15) q.lifetime_basis = [pick(rand, ["measured", "documented"])];
        if (rand() < 0.15) q.min_context = pick(rand, [32_000, 128_000, 200_000, 1_000_000]);
        if (rand() < 0.15) q.min_output = pick(rand, [4096, 16_384, 65_536]);
        if (rand() < 0.15) q.min_input_window = pick(rand, [100_000, 200_000]);
        if (rand() < 0.2) q.max_age_months = pick(rand, [1, 3, 6, 12, 24]);
        if (rand() < 0.2) q.evaluated = rand() < 0.5;
        if (rand() < 0.2) q.disagree = rand() < 0.5;
        assertSameResult(catalog.rows, catalog.prepared, q, today, `live-fuzz#${i} ${JSON.stringify(q)}`);
      }
    },
    60_000,
  );
});
