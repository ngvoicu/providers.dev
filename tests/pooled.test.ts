// The pooled cache lifetime (src/core/pooled.ts): which published runs pool, the monotone fit, the value an age
// qualifies for, the binding pool, the inside hit rate and the side-by-side gate. Built evaluations test each rule on
// its own; tests/fixtures/pooled/ holds every published evaluation of one retention kind of seven real entries, as
// built from observed.json on 2026-12-11, and pins the values they give.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cacheResult, type CacheEvaluation, type RetentionProfile } from "../src/core/cache.ts";
import type { JsonObject } from "../src/core/merge.ts";
import {
  activePool,
  bindingPool,
  compareCodePoints,
  degradedClients,
  fisherLess,
  fisherLessExact,
  hitRateInside,
  isotonic,
  POOL,
  poolDocumentedS,
  poolKey,
  pooledLifetime,
  poolValue,
  type Pool,
  type PoolAge,
} from "../src/core/pooled.ts";
import type { EntryAccess } from "../src/core/safe.ts";

/** [age_s, hits, checks]; age 0 is the control. */
type Row = readonly [number, number, number];

const ages = (rows: readonly Row[]): PoolAge[] => rows.map(([age_s, hits, checks]) => ({ age_s, hits, checks }));

/** A counted evaluation: direct, from 2026-12-01, 24,000 tokens, no proof, unless `more` says otherwise. */
function run(id: string, rows: readonly Row[], more: Partial<CacheEvaluation> = {}): CacheEvaluation {
  return {
    id,
    route: "route",
    route_label: "A route",
    client: "direct",
    client_label: "Requests sent straight to the provider",
    date: "2026-12-01",
    request_settings: {},
    retention_profile: "short",
    parameter: null,
    value: null,
    asked_by: null,
    results: rows.map(([age, hits, checks]) => cacheResult(age === 0 ? "control" : "timed", age, hits, checks)),
    late_excluded: 0,
    note: null,
    source: `https://example.test/results/${id}.jsonl`,
    client_kind: "direct",
    tools: { probe: null, client: null, pi: null, pi_extension: null, pi_provimux: null, provimux: null, cliproxyapi: null, transport: null, cache_warming: null },
    counts: true,
    lifetime_s: 0,
    first_miss_s: null,
    tested_from_s: null,
    why_not: null,
    thin_ages_s: [],
    unchecked_documented_age_s: null,
    unchecked_between_s: null,
    setting_id: "000000000000",
    stands: true,
    added_by_proxy: {},
    prompt_tokens: 24_000,
    proof: null,
    ...more,
  };
}

/** A pool for the tie-break: only the fields `bindingPool` reads are meaningful. */
function pool(key: string, safe_s: number, hits_within: number, checks_within: number): Pool {
  return {
    key,
    retention_profile: "short",
    parameter: null,
    value: null,
    evaluation_ids: [key],
    clients: ["direct"],
    date: "2026-12-01",
    ages: [],
    strict_s: 0,
    safe_s,
    below_s: null,
    first_miss_s: null,
    hits_within,
    checks_within,
    hits: hits_within,
    checks: checks_within,
  };
}

const ids = (runs: readonly { id: string }[]): string[] => runs.map((item) => item.id);
const stale = (by: string) => ({ met: false, reasons: [`stale: through Provimux 8.1.7-pmx.3, older than 8.1.8; ${by} replaces it`] });

describe("POOL", () => {
  it("states the rule's numbers once", () => {
    expect(POOL).toEqual({
      threshold: 0.8,
      min_checks: 2,
      min_checks_far: 6,
      far_s: 1800,
      small_tokens: 10_000,
      realistic_tokens: 12_000,
      modern_since: "2026-11-22",
      parity_p: 0.01,
      parity_drop: 0.2,
    });
  });
});

describe("isotonic (pool adjacent violators)", () => {
  it("leaves a rate that already falls with age as it is", () => {
    expect(isotonic(ages([[0, 1, 1], [150, 2, 3], [300, 1, 3]]))).toEqual([1, 2 / 3, 1 / 3]);
  });

  it("merges a block with a later, higher one, weighting by checks", () => {
    expect(isotonic(ages([[0, 1, 2], [150, 3, 3]]))).toEqual([0.8, 0.8]);
  });

  it("cascades: a merge that makes the block higher than the one before merges again, and stops where it no longer is", () => {
    // 3/3 | 2/4 | 1/4, then 4/4 merges with 1/4 (5/8), which is above 2/4 and merges (7/12), which is below 3/3: stop.
    expect(isotonic(ages([[0, 3, 3], [150, 2, 4], [300, 1, 4], [450, 4, 4]]))).toEqual([1, 7 / 12, 7 / 12, 7 / 12]);
  });

  it("merges two separate violations in scan order, then joins them when the second lifts the first", () => {
    // 1/1 | 0/2 + 2/2 -> 2/4 | 0/2 + 4/4 -> 4/6 lifts above 2/4 -> 6/10; 1/1 stays above it.
    expect(isotonic(ages([[0, 1, 1], [150, 0, 2], [300, 2, 2], [450, 0, 2], [600, 4, 4]]))).toEqual([1, 0.6, 0.6, 0.6, 0.6]);
  });

  it("does not merge blocks of equal rate (strict comparison, exact in whole numbers)", () => {
    // 1/3 and 2/6 are the same rate: no violation. The fit is the same either way, and never rises.
    expect(isotonic(ages([[0, 1, 3], [150, 2, 6], [300, 1, 3]]))).toEqual([1 / 3, 1 / 3, 1 / 3]);
  });

  it("equals the min-max formula of the antitonic regression on generated inputs, and never rises", () => {
    let seed = 7;
    const next = (bound: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % bound;
    };
    for (let round = 0; round < 300; round += 1) {
      const rows: Row[] = Array.from({ length: 1 + next(9) }, (_, at) => {
        const checks = 1 + next(12);
        return [at * 150, next(checks + 1), checks];
      });
      const got = isotonic(ages(rows));
      // f(i) = min over j <= i of max over k >= i of the mean of rows j..k.
      const mean = (j: number, k: number) => rows.slice(j, k + 1).reduce((s, r) => s + r[1], 0) / rows.slice(j, k + 1).reduce((s, r) => s + r[2], 0);
      const want = rows.map((_, i) => Math.min(...rows.slice(0, i + 1).map((__, j) => Math.max(...rows.slice(i).map((___, d) => mean(j, i + d))))));
      got.forEach((value, i) => expect(value).toBeCloseTo(want[i]!, 12));
      for (let i = 1; i < got.length; i += 1) expect(got[i]!).toBeLessThanOrEqual(got[i - 1]! + 1e-15);
    }
  });

  it("compares rates exactly past 2^53: 99,999,999/100,000,000 is below 100,000,000/100,000,001 and merges", () => {
    // 99,999,999 · 100,000,001 = 9,999,999,999,999,999 rounds to 10^16 in floating point: the rates would look equal.
    expect(99_999_999 * 100_000_001).toBe(100_000_000 * 100_000_000);
    const fit = isotonic(ages([[0, 99_999_999, 100_000_000], [150, 100_000_000, 100_000_001]]));
    expect(fit).toEqual([199_999_999 / 200_000_001, 199_999_999 / 200_000_001]);
    expect(fit[0]!).toBeGreaterThanOrEqual(fit[1]!);
  });
});

describe("poolValue", () => {
  it("is the oldest qualifying age, with the counters of the ages up to it", () => {
    expect(poolValue(ages([[0, 1, 1], [150, 3, 3], [300, 3, 3], [450, 1, 3]]), null)).toEqual({
      strict_s: 300,
      safe_s: 300,
      below_s: 450,
      first_miss_s: 450,
      hits_within: 7,
      checks_within: 7,
      hits: 8,
      checks: 10,
    });
  });

  it("takes the ages in any order", () => {
    const rows: Row[] = [[0, 1, 1], [150, 3, 3], [300, 3, 3], [450, 1, 3]];
    expect(poolValue(ages([...rows].reverse()), null)).toEqual(poolValue(ages(rows), null));
  });

  it("qualifies a fitted rate of exactly 80 % and not 79 %", () => {
    expect(poolValue(ages([[0, 1, 1], [150, 4, 4], [300, 4, 5]]), null).safe_s).toBe(300);
    expect(poolValue(ages([[0, 1, 1], [150, 2, 2], [300, 79, 100]]), null).safe_s).toBe(150);
    // Exactly 80 % in the fit (the control merges with 150: 4/5) and inside (4/5).
    const exact = poolValue(ages([[0, 0, 1], [150, 4, 4]]), null);
    expect(exact).toMatchObject({ safe_s: 150, below_s: null, strict_s: 0, first_miss_s: 0, hits_within: 4, checks_within: 5 });
    expect(hitRateInside(pool("a", exact.safe_s, exact.hits_within, exact.checks_within))).toBe(0.8);
  });

  it("keeps the 80 % gate exact past 2^53: 5 · hits = 4 · checks − 1 does not qualify", () => {
    const hits = 7_205_759_403_792_791;
    const checks = 9_007_199_254_740_989;
    // Both products round to the same double.
    expect(hits * 5).toBe(checks * 4);
    expect(BigInt(hits) * 5n).toBe(BigInt(checks) * 4n - 1n);
    expect(poolValue(ages([[0, 1, 1], [150, hits, checks]]), null)).toMatchObject({ safe_s: 0, below_s: 150 });
  });

  it("needs at least 2 checks at the age itself, even where the fit and the inside rate pass", () => {
    expect(poolValue(ages([[0, 1, 1], [150, 1, 1]]), null)).toMatchObject({ safe_s: 0, below_s: 150 });
    expect(poolValue(ages([[0, 1, 1], [150, 2, 2]]), null)).toMatchObject({ safe_s: 150, below_s: null });
  });

  it("can skip an age that does not qualify and take an older one that does", () => {
    // 150 is 3/4 inside (0.75); 1800 qualifies at 5/6 inside with the merged fit 4/5.
    const value = poolValue(ages([[0, 1, 1], [150, 2, 3], [1800, 2, 2]]), null);
    expect(value).toMatchObject({ strict_s: 0, safe_s: 1800, first_miss_s: 150, hits_within: 5, checks_within: 6 });
  });

  describe("need(): the checks an age needs", () => {
    // strict_s 150, first miss at 300 (5/6); the fit at 300 merges with the older age and stays at 80 % or more.
    const base: Row[] = [[0, 1, 1], [150, 3, 3], [300, 5, 6]];

    it("2 at an age up to far_s (1800), documented or not", () => {
      expect(poolValue(ages([...base, [1800, 2, 2]]), null).safe_s).toBe(1800);
      expect(poolValue(ages([...base, [1800, 1, 1]]), null).safe_s).toBe(300);
    });

    it("2 above far_s where the age is within the documented lifetime", () => {
      expect(poolValue(ages([...base, [3600, 2, 2]]), 3600).safe_s).toBe(3600);
      expect(poolValue(ages([...base, [3600, 2, 2]]), 7200).safe_s).toBe(3600);
    });

    it("6 above far_s where the age is above the documented lifetime, or none is documented, and past the first miss", () => {
      expect(poolValue(ages([...base, [3600, 2, 2]]), 1800).safe_s).toBe(300);
      expect(poolValue(ages([...base, [3600, 2, 2]]), null).safe_s).toBe(300);
      expect(poolValue(ages([...base, [3600, 5, 5]]), null).safe_s).toBe(300);
      expect(poolValue(ages([...base, [3600, 6, 6]]), null).safe_s).toBe(3600);
    });

    it("2 above far_s, undocumented, where every check hit up to the age (age <= strict_s)", () => {
      // strict_s 2400: 2400 needs 2; 3600 is past the first miss but its fit (1/2) already fails.
      const value = poolValue(ages([[0, 1, 1], [150, 2, 2], [2400, 2, 2], [3600, 1, 2]]), null);
      expect(value).toMatchObject({ strict_s: 2400, safe_s: 2400, below_s: 3600, first_miss_s: 3600 });
      // Past strict_s the same 2 checks are not enough.
      expect(poolValue(ages([[0, 1, 1], [150, 3, 3], [300, 5, 6], [2400, 5, 5]]), null).safe_s).toBe(300);
      expect(poolValue(ages([[0, 1, 1], [150, 3, 3], [300, 5, 6], [2400, 6, 6]]), null).safe_s).toBe(2400);
    });
  });

  it("keeps the inside rate at 80 % or more: 0: 1/1, 1800: 15/20, 2400: 5/5 gives no lifetime", () => {
    const rows = ages([[0, 1, 1], [1800, 15, 20], [2400, 5, 5]]);
    // The fit at 1800 is 20/25 = 0.8 and 1800 has its checks, but only 16/21 = 0.7619 of the checks up to it hit;
    // 2400 is gated out (5 checks, it needs 6), so it cannot carry 1800.
    expect(isotonic(rows)).toEqual([1, 0.8, 0.8]);
    const value = poolValue(rows, null);
    expect(value).toEqual({ strict_s: 0, safe_s: 0, below_s: 1800, first_miss_s: 1800, hits_within: 1, checks_within: 1, hits: 21, checks: 26 });
    // With a sixth check at 2400 the far age qualifies on its own: 22/27 inside.
    expect(poolValue(ages([[0, 1, 1], [1800, 15, 20], [2400, 6, 6]]), null)).toMatchObject({ safe_s: 2400, hits_within: 22, checks_within: 27 });
  });

  describe("below_s", () => {
    it("is 0 when the control's fitted rate fails", () => {
      expect(poolValue(ages([[0, 0, 1], [150, 3, 3]]), null)).toMatchObject({ safe_s: 0, below_s: 0, first_miss_s: 0, strict_s: 0 });
      expect(poolValue(ages([[0, 1, 2]]), null)).toMatchObject({ safe_s: 0, below_s: 0, hits_within: 1, checks_within: 2 });
    });

    it("is the youngest age above 0 when the control passes and no age qualifies", () => {
      expect(poolValue(ages([[0, 1, 1], [150, 1, 3], [300, 0, 3]]), null)).toMatchObject({ safe_s: 0, below_s: 150, hits_within: 1, checks_within: 1 });
    });

    it("is the youngest pooled age above safe_s, not the first miss", () => {
      expect(poolValue(ages([[0, 1, 1], [150, 2, 3], [300, 3, 3], [450, 0, 3]]), null)).toMatchObject({ safe_s: 300, below_s: 450, first_miss_s: 150 });
    });

    it("is null when no older age was tested", () => {
      expect(poolValue(ages([[0, 1, 1], [150, 3, 3], [300, 3, 3]]), null)).toMatchObject({ safe_s: 300, below_s: null, first_miss_s: null });
    });

    it("is not 0 when no control was pooled", () => {
      expect(poolValue(ages([[150, 0, 3], [300, 0, 3]]), null)).toMatchObject({ safe_s: 0, below_s: 150, strict_s: 0, hits_within: 0, checks_within: 0 });
    });
  });
});

describe("activePool: eligibility and retirement", () => {
  it("drops a run that does not count, or has no lifetime, as not_counted", () => {
    const { active, retired } = activePool([run("a", [[0, 1, 1]], { counts: false, lifetime_s: null }), run("b", [[0, 1, 1]], { lifetime_s: null }), run("c", [[0, 1, 1]])], "api");
    expect(ids(active)).toEqual(["c"]);
    expect(retired).toEqual([{ id: "a", why: "not_counted" }, { id: "b", why: "not_counted" }]);
  });

  it("keeps own client, direct and proxy on a login; direct only on an API key or unknown access; never a run without a kind", () => {
    const runs = [
      run("own", [[0, 1, 1]], { client: "codex-cli", client_kind: "own_client" }),
      run("direct", [[0, 1, 1]]),
      run("proxy", [[0, 1, 1]], { client: "agent+cliproxyapi", client_kind: "proxy" }),
      run("none", [[0, 1, 1]], { client: "probe", client_kind: null }),
    ];
    expect(ids(activePool(runs, "subscription").active)).toEqual(["direct", "own", "proxy"]);
    expect(activePool(runs, "subscription").retired).toEqual([{ id: "none", why: "kind" }]);
    for (const access of ["api", "unknown"] as EntryAccess[]) {
      expect(ids(activePool(runs, access).active)).toEqual(["direct"]);
      expect(activePool(runs, access).retired).toEqual([{ id: "none", why: "kind" }, { id: "own", why: "kind" }, { id: "proxy", why: "kind" }]);
    }
  });

  it("retires a replaced run first, so a replaced modern run does not make the pool modern", () => {
    const runs = [
      run("new", [[0, 1, 1]], { date: "2026-12-01", prompt_tokens: 24_000, proof: stale("other") }),
      run("small", [[0, 1, 1]], { date: "2026-11-10", prompt_tokens: 3_000 }),
      run("old-gw", [[0, 1, 1]], { date: "2026-11-10", client_kind: "proxy", prompt_tokens: null }),
    ];
    const { active, retired } = activePool(runs, "subscription");
    expect(ids(active)).toEqual(["old-gw", "small"]);
    expect(retired).toEqual([{ id: "new", why: "replaced" }]);
  });

  it("reads the replacement from a stale: proof reason only", () => {
    const notStale = { met: false, reasons: ["old_gateway: through Provimux 8.1.7-pmx.3, older than 8.1.8", "not_standing: another run of its setting gives the value"] };
    expect(activePool([run("a", [[0, 1, 1]], { proof: notStale }), run("b", [[0, 1, 1]], { proof: null })], "api").retired).toEqual([]);
  });

  it("is modern only with a run from 2026-11-22 on AND 12,000 tokens or more", () => {
    const small = run("small", [[0, 1, 1]], { date: "2026-11-10", prompt_tokens: 9_999 });
    const modernIf = (more: Partial<CacheEvaluation>) => activePool([small, run("m", [[0, 1, 1]], more)], "api").retired.length > 0;
    expect(modernIf({ date: "2026-11-22", prompt_tokens: 12_000 })).toBe(true);
    expect(modernIf({ date: "2026-12-11", prompt_tokens: 24_000 })).toBe(true);
    expect(modernIf({ date: "2026-11-21", prompt_tokens: 24_000 })).toBe(false);
    expect(modernIf({ date: "2026-11-22", prompt_tokens: 11_999 })).toBe(false);
    expect(modernIf({ date: "2026-12-01", prompt_tokens: null })).toBe(false);
  });

  it("once modern, retires a prompt below 10,000 tokens; 10,000 and an unknown size stay", () => {
    const runs = [
      run("modern", [[0, 1, 1]], { date: "2026-12-01", prompt_tokens: 24_000 }),
      run("p9999", [[0, 1, 1]], { date: "2026-12-02", prompt_tokens: 9_999 }),
      run("p10000", [[0, 1, 1]], { date: "2026-12-02", prompt_tokens: 10_000 }),
      run("pnull", [[0, 1, 1]], { date: "2026-11-01", prompt_tokens: null }),
    ];
    const { active, retired } = activePool(runs, "api");
    expect(ids(active)).toEqual(["modern", "p10000", "pnull"]);
    expect(retired).toEqual([{ id: "p9999", why: "small_prompt" }]);
  });

  it("once modern, retires a gateway run from before 2026-11-22 (old_proxy); other kinds and later gateway runs stay", () => {
    const runs = [
      run("modern", [[0, 1, 1]], { client: "codex-cli", client_kind: "own_client", date: "2026-11-23", prompt_tokens: 24_314 }),
      run("gw-old", [[0, 1, 1]], { client: "cliproxyapi", client_kind: "proxy", date: "2026-11-21", prompt_tokens: null }),
      run("gw-new", [[0, 1, 1]], { client: "agent+cliproxyapi", client_kind: "proxy", date: "2026-11-22", prompt_tokens: 24_000 }),
      run("own-old", [[0, 1, 1]], { client: "codex-cli", client_kind: "own_client", date: "2026-11-07", prompt_tokens: null }),
      run("small-gw-old", [[0, 1, 1]], { client: "cliproxyapi", client_kind: "proxy", date: "2026-11-04", prompt_tokens: 2_879 }),
    ];
    const { active, retired } = activePool(runs, "subscription");
    expect(ids(active)).toEqual(["gw-new", "modern", "own-old"]);
    // A run that is both small and an old gateway run is retired as small_prompt: that test comes first.
    expect(retired).toEqual([{ id: "gw-old", why: "old_proxy" }, { id: "small-gw-old", why: "small_prompt" }]);
  });

  it("retires nothing for size or age when no run is modern", () => {
    const runs = [
      run("gw-old", [[0, 1, 1]], { client_kind: "proxy", date: "2026-11-04", prompt_tokens: 2_879 }),
      run("unknown", [[0, 1, 1]], { date: "2026-12-01", prompt_tokens: null }),
    ];
    expect(activePool(runs, "subscription")).toEqual({ active: runs, retired: [] });
  });

  it("sorts both lists by id in character order", () => {
    const runs = ["b", "B", "a"].map((id) => run(id, [[0, 1, 1]]));
    expect(ids(activePool(runs, "api").active)).toEqual(["B", "a", "b"]);
    const dropped = ["b", "B", "a"].map((id) => run(id, [[0, 1, 1]], { counts: false, lifetime_s: null }));
    expect(ids(activePool(dropped, "api").retired)).toEqual(["B", "a", "b"]);
  });

  it("sorts by code point: U+E000 before U+10000", () => {
    const runs = ["\u{10000}", "\uE000"].map((id) => run(id, [[0, 1, 1]]));
    expect(ids(activePool(runs, "api").active)).toEqual(["\uE000", "\u{10000}"]);
    const dropped = ["\u{10000}", "\uE000"].map((id) => run(id, [[0, 1, 1]], { counts: false, lifetime_s: null }));
    expect(ids(activePool(dropped, "api").retired)).toEqual(["\uE000", "\u{10000}"]);
  });
});

describe("pooledLifetime: pools", () => {
  it("pools runs of one request, whatever the order of its settings' keys, and sums their checks per age", () => {
    const one = run("r1", [[0, 1, 1], [150, 3, 3], [300, 1, 3]], { request_settings: { reasoning: "low", text: { format: "x", verbosity: "low" } }, client: "pi", date: "2026-11-30" });
    const two = run("r2", [[0, 1, 1], [150, 3, 3], [300, 3, 3]], { request_settings: { text: { verbosity: "low", format: "x" }, reasoning: "low" }, client: "codex-cli", client_kind: "own_client", date: "2026-12-02" });
    const three = run("r3", [[0, 1, 1], [150, 1, 3]], { request_settings: {}, date: "2026-12-03" });
    const { pools, retired } = pooledLifetime([three, two, one], "subscription", null);
    expect(retired).toEqual([]);
    expect(pools.map((item) => item.key)).toEqual(['["short",null,null,{"reasoning":"low","text":{"format":"x","verbosity":"low"}}]', '["short",null,null,{}]']);
    expect(pools[0]).toMatchObject({
      evaluation_ids: ["r1", "r2"],
      clients: ["codex-cli", "pi"],
      date: "2026-12-02",
      ages: [{ age_s: 0, hits: 2, checks: 2 }, { age_s: 150, hits: 6, checks: 6 }, { age_s: 300, hits: 4, checks: 6 }],
      strict_s: 150,
      safe_s: 150,
      below_s: 300,
      hits_within: 8,
      checks_within: 8,
    });
    expect(pools[1]).toMatchObject({ evaluation_ids: ["r3"], safe_s: 0, below_s: 150 });
  });

  it("keeps the retention kind, the parameter and the value apart", () => {
    const settings: JsonObject = { reasoning: "low" };
    const keyOf = (retention_profile: RetentionProfile, parameter: string | null, value: string | null) => poolKey({ retention_profile, parameter, value, request_settings: settings });
    const keys = new Set([keyOf("short", null, null), keyOf("long", null, null), keyOf("long", "prompt_cache_retention", "24h"), keyOf("long", "ttl", "24h"), keyOf("long", "ttl", "86400s")]);
    expect(keys.size).toBe(5);
    expect(keyOf("long", "ttl", "24h")).toBe('["long","ttl","24h",{"reasoning":"low"}]');
  });

  it("documents a pool by the value it asked for, else by the kind's documented lifetime", () => {
    expect(poolDocumentedS("1h", null)).toBe(3600);
    expect(poolDocumentedS("1h", 300)).toBe(3600);
    expect(poolDocumentedS(null, 1800)).toBe(1800);
    expect(poolDocumentedS("in_memory", 1800)).toBe(1800);
    expect(poolDocumentedS("in_memory", null)).toBeNull();
    // Through need(): 3600 with 2 checks qualifies in a pool that asked for 1h, not in one that asked for nothing.
    const rows: Row[] = [[0, 1, 1], [150, 3, 3], [300, 2, 3], [3600, 2, 2]];
    const asked = run("asked", rows, { retention_profile: "long", parameter: "ttl", value: "1h" });
    const plain = run("plain", rows, { retention_profile: "long" });
    expect(pooledLifetime([asked], "api", null).pools[0]!.safe_s).toBe(3600);
    expect(pooledLifetime([plain], "api", null).pools[0]!.safe_s).toBe(300);
    expect(pooledLifetime([plain], "api", 3600).pools[0]!.safe_s).toBe(3600);
  });

  it("sorts evaluation ids, clients, settings keys and pools by code point", () => {
    const one = run("\u{10000}", [[0, 1, 1]], { client: "\u{10000}", request_settings: { "\u{10000}": 1, "\uE000": 2 } });
    const two = run("\uE000", [[0, 1, 1]], { client: "\uE000", request_settings: { "\u{10000}": 1, "\uE000": 2 } });
    const three = run("x", [[0, 1, 1]], { request_settings: { "\u{10000}": 3 } });
    const { pools } = pooledLifetime([one, three, two], "api", null);
    expect(pools.map((item) => item.key)).toEqual(['["short",null,null,{"\uE000":2,"\u{10000}":1}]', '["short",null,null,{"\u{10000}":3}]']);
    expect(pools[0]).toMatchObject({ evaluation_ids: ["\uE000", "\u{10000}"], clients: ["\uE000", "\u{10000}"] });
  });

  it("gives no pool when no run is eligible", () => {
    const gateway = run("gw", [[0, 1, 1], [150, 3, 3]], { client_kind: "proxy" });
    expect(pooledLifetime([gateway], "api", 3600)).toEqual({ pools: [], retired: [{ id: "gw", why: "kind" }] });
    expect(bindingPool([])).toBeNull();
    expect(hitRateInside(bindingPool([]))).toBeNull();
  });
});

describe("bindingPool", () => {
  it("takes the lowest safe_s, whatever the rates", () => {
    expect(bindingPool([pool("a", 1800, 20, 20), pool("b", 300, 7, 7), pool("c", 600, 9, 11)])!.key).toBe("b");
  });

  it("on equal safe_s, takes the lowest inside rate, compared exactly", () => {
    expect(bindingPool([pool("a", 1800, 20, 20), pool("b", 1800, 83, 100), pool("c", 1800, 88, 101)])!.key).toBe("b");
    // 2/3 and 4/6 are equal: the key decides.
    expect(bindingPool([pool("z", 300, 4, 6), pool("y", 300, 2, 3)])!.key).toBe("y");
  });

  it("compares inside rates exactly past 2^53, whatever the input order", () => {
    // 99,999,999/100,000,000 is the strictly lower rate; in floating point both cross products are 10^16 and the key
    // would decide.
    const lower = pool("b", 300, 99_999_999, 100_000_000);
    const higher = pool("a", 300, 100_000_000, 100_000_001);
    expect(bindingPool([higher, lower])!.key).toBe("b");
    expect(bindingPool([lower, higher])!.key).toBe("b");
  });

  it("counts a pool with no check inside as a rate of 1", () => {
    expect(bindingPool([pool("a", 0, 0, 0), pool("b", 0, 9, 10)])!.key).toBe("b");
    expect(bindingPool([pool("b", 0, 0, 0), pool("a", 0, 1, 1)])!.key).toBe("a");
    expect(bindingPool([pool("a", 0, 0, 0), pool("b", 0, 1, 1)])!.key).toBe("a");
  });

  it("breaks a full tie by the lowest key in character order, whatever the input order", () => {
    const pools = [pool("b", 300, 7, 7), pool("B", 300, 7, 7), pool("a", 300, 7, 7)];
    for (const order of [pools, [...pools].reverse(), [pools[2]!, pools[0]!, pools[1]!]]) expect(bindingPool(order)!.key).toBe("B");
  });

  it("breaks a full tie by code point: U+E000 binds before U+10000", () => {
    // In UTF-16 code units U+10000 is 0xD800 0xDC00 and would sort first.
    expect("\u{10000}" < "\uE000").toBe(true);
    const pools = [pool("\u{10000}", 300, 7, 7), pool("\uE000", 300, 7, 7)];
    for (const order of [pools, [...pools].reverse()]) expect(bindingPool(order)!.key).toBe("\uE000");
  });
});

describe("compareCodePoints", () => {
  it("orders by Unicode code point, not by UTF-16 code unit", () => {
    expect(compareCodePoints("\uE000", "\u{10000}")).toBe(-1);
    expect(compareCodePoints("\u{10000}", "\uE000")).toBe(1);
    expect(compareCodePoints("\uFFFF", "\u{10000}")).toBe(-1);
    expect(compareCodePoints("\u{10000}", "\u{10001}")).toBe(-1);
    expect(compareCodePoints("a\u{1F600}b", "a\u{1F600}b")).toBe(0);
    expect(compareCodePoints("a\u{1F600}", "a\u{1F600}b")).toBe(-1);
    expect(compareCodePoints("ab", "a")).toBe(1);
    expect(compareCodePoints("", "")).toBe(0);
    expect(["\u{10000}", "z", "\uE000", "B", "a"].sort(compareCodePoints)).toEqual(["B", "a", "z", "\uE000", "\u{10000}"]);
  });
});

describe("hitRateInside", () => {
  it("is null without a pool, at safe_s 0 (a control-only 1/1 included) and without a check inside", () => {
    expect(hitRateInside(null)).toBeNull();
    expect(hitRateInside(pool("a", 0, 1, 1))).toBeNull();
    expect(hitRateInside(pool("a", 300, 0, 0))).toBeNull();
  });

  it("rounds hits_within / checks_within to 4 decimals", () => {
    expect(hitRateInside(pool("a", 1800, 83, 100))).toBe(0.83);
    expect(hitRateInside(pool("a", 1800, 88, 101))).toBe(0.8713);
    expect(hitRateInside(pool("a", 1500, 18, 22))).toBe(0.8182);
    expect(hitRateInside(pool("a", 1800, 25, 25))).toBe(1);
  });

  it("rounds half up exactly: 16139 / 20000 = 0.80695 is 0.807, where floating point reads 8069.4999… ten-thousandths", () => {
    expect((16139 / 20000) * 10000).toBeLessThan(8069.5);
    const binding = bindingPool(pooledLifetime([run("r", [[0, 1, 1], [150, 16138, 19999]])], "api", null).pools)!;
    expect(binding).toMatchObject({ safe_s: 150, hits_within: 16139, checks_within: 20000 });
    expect(hitRateInside(binding)).toBe(0.807);
    expect(hitRateInside(pool("a", 150, 16139, 20000))).toBe(0.807);
    // Just below the midpoint stays down.
    expect(hitRateInside(pool("a", 150, 80_694_999, 100_000_000))).toBe(0.8069);
  });
});

describe("fisherLess", () => {
  it("gives the exact one-sided hypergeometric tail", () => {
    // Exact fractions, from big-integer sums of C(n, x) · C(N, K − x) / C(n + N, K).
    expect(fisherLess(20, 24, 47, 48)).toBeCloseTo(143 / 3621, 12);
    expect(Math.abs(fisherLess(20, 24, 47, 48) - 0.0395)).toBeLessThan(1e-4);
    expect(fisherLess(3, 10, 9, 10)).toBeCloseTo(83 / 8398, 12);
    expect(fisherLess(5, 10, 5, 10)).toBeCloseTo(62065 / 92378, 12);
    expect(fisherLess(8, 12, 10, 12)).toBeCloseTo(1959 / 6118, 12);
    expect(fisherLess(10, 12, 20, 24)).toBeCloseTo(4231 / 6324, 12);
    expect(fisherLess(0, 5, 5, 5)).toBeCloseTo(1 / 252, 14);
    expect(fisherLess(1, 3, 2, 2)).toBeCloseTo(0.3, 14);
  });

  it("is exact at the gate: 1/3 against 22/22 is 3/300 = 0.01, and 1/3 against 23/23 is 3/325", () => {
    expect(fisherLess(1, 3, 22, 22)).toBe(0.01);
    const gate = fisherLessExact(1, 3, 22, 22)!;
    expect(gate.num * 100n).toBe(gate.den);
    expect(fisherLess(1, 3, 23, 23)).toBe(3 / 325);
    const below = fisherLessExact(1, 3, 23, 23)!;
    expect(below.num * 325n).toBe(below.den * 3n);
    const sol = fisherLessExact(20, 24, 47, 48)!;
    expect(sol.num * 3621n).toBe(sol.den * 143n);
    expect(fisherLess(20, 24, 47, 48)).toBe(143 / 3621);
  });

  it("stays exact on skewed tables of huge counts: no large logarithms are subtracted", () => {
    // C(1, 0) · C(N, H) / C(N + 1, H) = (N + 1 − H) / (N + 1) = 2·10^13 / 10^15.
    expect(fisherLessExact(0, 1, 980_000_000_000_000, 999_999_999_999_999)).toEqual({ num: 20_000_000_000_000n, den: 1_000_000_000_000_000n });
    expect(Math.abs(fisherLess(0, 1, 980_000_000_000_000, 999_999_999_999_999) - 0.02)).toBeLessThan(1e-12);
    // Every margin above 500 (summed in floating point), against exact fractions from big-integer binomial sums.
    expect(fisherLessExact(960, 1000, 980_000_000_000_000, 999_999_999_999_999)).toBeNull();
    expect(fisherLess(960, 1000, 980_000_000_000_000, 999_999_999_999_999) / 4.3398758947903235e-5).toBeCloseTo(1, 12);
    expect(fisherLess(930, 1000, 980_000_000_000_000, 999_999_999_999_999) / 7.837662914522942e-19).toBeCloseTo(1, 12);
  });

  it("is exact where the smallest margin (either side's checks, all hits, all misses) is at most 500", () => {
    expect(fisherLessExact(24, 30, 48, 48)).not.toBeNull();
    expect(fisherLessExact(250, 500, 400, 1000)).not.toBeNull();
    expect(fisherLessExact(250, 501, 400, 1000)).toBeNull();
    expect(fisherLessExact(600, 1000, 900, 1000)).not.toBeNull();
    expect(fisherLessExact(599, 1000, 900, 1000)).toBeNull();
    expect(fisherLessExact(400, 1000, 500, 1000)).toBeNull();
    expect(fisherLessExact(0, 0, 3, 5)).toEqual({ num: 1n, den: 1n });
    const exact = fisherLessExact(24, 30, 48, 48)!;
    expect(exact.num * 564_509n).toBe(exact.den * 1305n);
  });

  it("agrees with exact big-integer sums on generated tables, on both sides of the 500 margin", () => {
    const fact: bigint[] = [1n];
    const choose = (n: number, k: number): bigint => {
      for (let i = fact.length; i <= n; i += 1) fact.push(fact[i - 1]! * BigInt(i));
      return fact[n]! / (fact[k]! * fact[n - k]!);
    };
    let seed = 11;
    const next = (bound: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % bound;
    };
    for (let round = 0; round < 60; round += 1) {
      const n = 1 + next(1200);
      const N = 1 + next(1200);
      const h = next(n + 1);
      const H = next(N + 1);
      const K = h + H;
      let num = 0n;
      for (let x = Math.max(0, K - N); x <= h; x += 1) num += choose(n, x) * choose(N, K - x);
      const den = choose(n + N, K);
      const exact = fisherLessExact(h, n, H, N);
      if (exact !== null) expect(exact.num * den).toBe(num * exact.den);
      // A 60-bit quotient of the exact fraction, as a reference double.
      const shift = 60 + den.toString(2).length - (num === 0n ? 0 : num.toString(2).length);
      const want = num === 0n ? 0 : Number((num << BigInt(shift)) / den) * 2 ** -60 * 2 ** (60 - shift);
      const got = fisherLess(h, n, H, N);
      if (want < 1e-300) expect(got).toBeLessThan(1e-300);
      else expect(got / want).toBeCloseTo(1, 12);
    }
  });

  it("is significant for 0/12 against 12/12", () => {
    const p = fisherLess(0, 12, 12, 12);
    expect(p).toBeLessThan(0.0001);
    expect(p / (1 / 2704156)).toBeCloseTo(1, 10);
  });

  it("is 1 where the arm cannot be lower, or a side has no check", () => {
    expect(fisherLess(10, 10, 0, 10)).toBe(1);
    expect(fisherLess(7, 7, 7, 7)).toBe(1);
    expect(fisherLess(0, 0, 3, 5)).toBe(1);
    expect(fisherLess(2, 5, 0, 0)).toBe(1);
    expect(fisherLess(0, 1, 0, 1)).toBe(1);
  });

  it("does not overflow on large counts", () => {
    // C(2000, 900) is far above Number.MAX_VALUE.
    expect(fisherLess(400, 1000, 500, 1000) / 4.226859837242821e-6).toBeCloseTo(1, 9);
    expect(fisherLess(3000, 10000, 3200, 10000) / 0.00117236832684524).toBeCloseTo(1, 9);
    for (const p of [fisherLess(450_000, 1_000_000, 455_000, 1_000_000), fisherLess(500_000, 1_000_000, 500_000, 1_000_000), fisherLess(1, 2_000_000, 1_999_999, 2_000_000)]) {
      expect(Number.isFinite(p)).toBe(true);
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(1);
    }
    expect(fisherLess(450_000, 1_000_000, 455_000, 1_000_000)).toBeLessThan(0.001);
    expect(fisherLess(500_000, 1_000_000, 500_000, 1_000_000)).toBeGreaterThan(0.5);
  });

  it("refuses counts that are not whole, negative or above their checks", () => {
    expect(() => fisherLess(1.5, 3, 1, 3)).toThrow(RangeError);
    expect(() => fisherLess(-1, 3, 1, 3)).toThrow(RangeError);
    expect(() => fisherLess(4, 3, 1, 3)).toThrow(RangeError);
    expect(() => fisherLess(1, 3, 4, 3)).toThrow(RangeError);
  });
});

describe("degradedClients", () => {
  const window = "https://example.test/results/parity/window.jsonl";
  const arm = (id: string, client: string, rows: readonly Row[], more: Partial<CacheEvaluation> = {}) => run(id, rows, { client, source: window, client_kind: client === "pi" ? "direct" : "proxy", ...more });
  const degraded = (runs: readonly CacheEvaluation[], documentedS: number | null = null) => {
    const pooled = pooledLifetime(runs, "subscription", null);
    const binding = bindingPool(pooled.pools)!;
    return degradedClients(activePool(runs, "subscription").active, binding, documentedS);
  };
  /**
   * A run of another client from another raw result, in the same pool: no window of its own (one client), it only holds
   * the pool's lifetime above the lower arm's own, which a client's value must be below to be published.
   */
  const lift = (rows: readonly Row[]) => run("other/lift", rows, { client: "direct", source: "https://example.test/results/other/lift.jsonl" });

  it("names a client one window proves lower (p < 0.01 and a drop of 0.2 or more), with its own pooled lifetime", () => {
    const runs = [arm("w/gw", "agent+cliproxyapi", [[0, 1, 1], [150, 6, 6], [300, 0, 6]]), arm("w/pi", "pi", [[0, 1, 1], [150, 6, 6], [300, 6, 6]]), lift([[0, 1, 1], [300, 24, 24]])];
    // At 150 and 300: 6/12 against 12/12, p = 0.0069, drop 0.5. The pool holds through 300 (30 of 36 at 300), the
    // gateway's own runs through 150.
    expect(fisherLess(6, 12, 12, 12)).toBeLessThan(0.01);
    expect(bindingPool(pooledLifetime(runs, "subscription", null).pools)!.safe_s).toBe(300);
    expect(degraded(runs)).toEqual({ "agent+cliproxyapi": 150 });
  });

  it("publishes only a lifetime strictly below the pool's: a client proven lower whose own runs hold as long or longer gets none", () => {
    // Pi hits every check to 5 min and misses every one after; the gateway misses at 5 min and hits every one after.
    // Over the five shared timed ages Pi is lower (12/30 against 24/30, p = 0.001665, drop 0.4), but the pool holds only
    // to 2.5 min (6 of 12 at each older age) and Pi's own runs to 5 min: through.pi = 300 would rely on more than the
    // route's 150.
    const ages = [0, 150, 300, 450, 600, 900];
    const rows = (hits: readonly number[]): Row[] => ages.map((age, at) => [age, hits[at]!, age === 0 ? 1 : 6]);
    const pi = arm("w/pi", "pi", rows([1, 6, 6, 0, 0, 0]));
    const gw = arm("w/gw", "gateway", rows([1, 6, 0, 6, 6, 6]));
    const binding = bindingPool(pooledLifetime([pi, gw], "subscription", null).pools)!;
    expect(binding.safe_s).toBe(150);
    expect(fisherLess(12, 30, 24, 30)).toBeCloseTo(0.001665, 6);
    expect(poolValue(ages.map((age_s, at) => ({ age_s, hits: [1, 6, 6, 0, 0, 0][at]!, checks: age_s === 0 ? 1 : 6 })), null).safe_s).toBe(300);
    expect(degradedClients(activePool([pi, gw], "subscription").active, binding, null)).toEqual({});
    // A client whose own runs hold less than the pool is published: Pi misses from 2.5 min on, the pool holds to 15 min.
    const shorter = [arm("w/pi", "pi", rows([1, 0, 0, 0, 0, 0])), arm("w/gw", "gateway", rows([1, 6, 6, 6, 6, 6])), lift(ages.map((age) => [age, age === 0 ? 1 : 24, age === 0 ? 1 : 24]))];
    expect(bindingPool(pooledLifetime(shorter, "subscription", null).pools)!.safe_s).toBe(900);
    expect(degraded(shorter)).toEqual({ pi: 0 });
  });

  it("needs the arms to share one source", () => {
    const runs = [arm("w/gw", "agent+cliproxyapi", [[0, 1, 1], [150, 6, 6], [300, 0, 6]], { source: "https://example.test/a.jsonl" }), arm("w/pi", "pi", [[0, 1, 1], [150, 6, 6], [300, 6, 6]], { source: "https://example.test/b.jsonl" })];
    expect(degraded(runs)).toEqual({});
  });

  it("needs two clients in the window: two runs of one client are no window", () => {
    const runs = [arm("w/pi-1", "pi", [[0, 1, 1], [150, 6, 6], [300, 0, 6]]), arm("w/pi-2", "pi", [[0, 1, 1], [150, 6, 6], [300, 6, 6]])];
    expect(degraded(runs)).toEqual({});
  });

  it("compares only the timed ages every client of the window checked", () => {
    // The gateway's misses at 450 are at an age pi never checked; at 150 and 300 both hit every check.
    const runs = [arm("w/gw", "agent+cliproxyapi", [[0, 1, 1], [150, 6, 6], [300, 6, 6], [450, 0, 12]]), arm("w/pi", "pi", [[0, 1, 1], [150, 6, 6], [300, 6, 6]])];
    expect(degraded(runs)).toEqual({});
    // A control miss is not compared either.
    const control = [arm("w/gw", "agent+cliproxyapi", [[0, 0, 12], [150, 6, 6]]), arm("w/pi", "pi", [[0, 12, 12], [150, 6, 6]])];
    expect(degraded(control)).toEqual({});
  });

  it("needs both the p and the drop", () => {
    // p < 0.01 with a drop of 0.1: not lower.
    expect(fisherLess(850, 1000, 950, 1000)).toBeLessThan(0.01);
    expect(degraded([arm("w/gw", "agent+cliproxyapi", [[0, 1, 1], [150, 850, 1000]]), arm("w/pi", "pi", [[0, 1, 1], [150, 950, 1000]])])).toEqual({});
    // A drop of 0.5 with p = 0.21: not lower.
    expect(fisherLess(2, 4, 4, 4)).toBeGreaterThan(0.01);
    expect(degraded([arm("w/gw", "agent+cliproxyapi", [[0, 1, 1], [150, 2, 4]]), arm("w/pi", "pi", [[0, 1, 1], [150, 4, 4]])])).toEqual({});
  });

  it("takes a drop of exactly 0.2 in whole numbers (0.6 − 0.4 is 0.19999999999999996 in floating point)", () => {
    expect(0.6 - 0.4).toBeLessThan(0.2);
    expect(fisherLess(400, 1000, 600, 1000)).toBeLessThan(0.01);
    const runs = [arm("w/gw", "agent+cliproxyapi", [[0, 1, 1], [150, 400, 1000]]), arm("w/pi", "pi", [[0, 1, 1], [150, 600, 1000]]), lift([[0, 1, 1], [150, 8000, 8000]])];
    expect(degraded(runs)).toEqual({ "agent+cliproxyapi": 0 });
  });

  it("holds the gate strictly and exactly: p = 0.01 is not lower (1/3 against 22/22), p = 3/325 is (1/3 against 23/23)", () => {
    // In floating point the old sum of logarithms gave 0.009999999999999978 for 3/300.
    expect(degraded([arm("w/c1", "c1", [[0, 1, 1], [150, 1, 3]]), arm("w/pi", "pi", [[0, 1, 1], [150, 22, 22]])])).toEqual({});
    expect(degraded([arm("w/c1", "c1", [[0, 1, 1], [150, 1, 3]]), arm("w/pi", "pi", [[0, 1, 1], [150, 23, 23]])])).toEqual({ c1: 0 });
  });

  it("compares only the timed ages every run of the window checked, not those of each client's runs together", () => {
    // a's second run never checked 300, so only 150 is common: 24/24 against 12/12. Taken per client, 300 would count
    // too: 24/30 against 48/48, a drop of exactly 0.2 at p = 1305/564509.
    const a1 = arm("w/a1", "a", [[0, 1, 1], [150, 12, 12], [300, 0, 6]]);
    const b = arm("w/b", "b", [[0, 1, 1], [150, 12, 12], [300, 36, 36]]);
    const held = lift([[0, 1, 1], [300, 30, 30]]);
    expect(fisherLess(24, 30, 48, 48)).toBeLessThan(0.01);
    expect(degraded([a1, arm("w/a2", "a", [[0, 1, 1], [150, 12, 12]]), b, held])).toEqual({});
    // Once a2 checks 300 too, 300 is common: 24/36 against 48/48, p 1.1e-5. The pool holds through 300, a through 150.
    expect(degraded([a1, arm("w/a2", "a", [[0, 1, 1], [150, 12, 12], [300, 0, 6]]), b, held])).toEqual({ a: 150 });
  });

  it("keeps the drop exact past 2^53: 71,285,715/100,000,001 against 91,285,843/100,000,141 drops just under 0.2", () => {
    const [h, n, H, N] = [71_285_715, 100_000_001, 91_285_843, 100_000_141];
    // 5 · (H·n − h·N) = N·n − 1, which floating point rounds up to N·n.
    expect(5n * (BigInt(H) * BigInt(n) - BigInt(h) * BigInt(N))).toBe(BigInt(N) * BigInt(n) - 1n);
    expect(5 * (H * n - h * N) >= N * n).toBe(true);
    expect(fisherLess(h, n, H, N)).toBeLessThan(0.01);
    expect(degraded([arm("w/gw", "agent+cliproxyapi", [[0, 1, 1], [150, h, n]]), arm("w/pi", "pi", [[0, 1, 1], [150, H, N]])])).toEqual({});
  });

  it("looks only at the binding pool's active runs", () => {
    const runs = [
      arm("w/gw", "agent+cliproxyapi", [[0, 1, 1], [150, 6, 6], [300, 0, 6]]),
      arm("w/pi", "pi", [[0, 1, 1], [150, 6, 6], [300, 6, 6]]),
    ];
    const lone = pooledLifetime([runs[1]!], "subscription", null).pools[0]!;
    expect(degradedClients(runs, lone, null)).toEqual({});
  });
});

// ---- Real pools: every published evaluation of one retention kind of an entry, as built on 2026-12-11.

interface Fixture {
  entry: string;
  profile: string;
  retention_profile: RetentionProfile;
  access: EntryAccess;
  documented_of_kind: number | null;
  evaluations: CacheEvaluation[];
}
const FIXTURES = join(import.meta.dirname, "fixtures", "pooled");
const fixtures = new Map(
  readdirSync(FIXTURES)
    .filter((file) => file.endsWith(".json"))
    .map((file) => JSON.parse(readFileSync(join(FIXTURES, file), "utf8")) as Fixture)
    .map((fixture) => [fixture.entry, fixture] as const),
);

const REAL: {
  entry: string;
  safe_s: number;
  rate: number | null;
  within: [number, number];
  all: [number, number];
  strict_s: number;
  below_s: number | null;
  pool: string[];
  pools: number;
  retired: { id: string; why: string }[];
}[] = [
  {
    entry: "openai-codex/gpt-6.2-sol",
    safe_s: 1800,
    rate: 0.83,
    within: [83, 100],
    all: [91, 127],
    strict_s: 150,
    below_s: 2400,
    pool: ["own-clients-2026-11-24/CX1", "parity-2026-12-03-codex-sol-gw/sol-gw", "parity-2026-12-03-codex-sol-gw/sol-own", "parity-2026-12-03-codex-sol-gw/sol-pi"],
    pools: 1,
    retired: [{ id: "agent-gateway-2026-11-27/S2", why: "replaced" }, { id: "logins-gpt-6-2-2026-11-17/GS1", why: "old_proxy" }],
  },
  {
    entry: "openai-codex/gpt-6-luna",
    safe_s: 1800,
    rate: 0.8713,
    within: [88, 101],
    all: [93, 128],
    strict_s: 0,
    below_s: 2400,
    pool: ["own-clients-2026-11-24/CX6", "parity-2026-12-02-codex/luna-gw", "parity-2026-12-02-codex/luna-own", "parity-2026-12-02-codex/luna-pi"],
    pools: 1,
    retired: [{ id: "gpt6-2026-11-11/G2", why: "replaced" }, { id: "logins-long-2026-11-17/CL4", why: "old_proxy" }],
  },
  {
    entry: "openai-codex/gpt-6.2-astra",
    safe_s: 1800,
    rate: 0.96,
    within: [24, 25],
    all: [38, 52],
    strict_s: 1200,
    below_s: 2400,
    pool: ["own-clients-2026-11-23/CX2"],
    pools: 1,
    retired: [{ id: "agent-gateway-2026-11-27/A2", why: "small_prompt" }, { id: "logins-gpt-6-2-2026-11-17/GA1", why: "old_proxy" }],
  },
  {
    entry: "devin/kimi-k3",
    safe_s: 3000,
    rate: 1,
    within: [31, 31],
    all: [38, 43],
    strict_s: 3000,
    below_s: 3600,
    pool: ["own-clients-2026-11-23/DV15"],
    pools: 1,
    retired: [{ id: "cpa-8.0.53/D6", why: "old_proxy" }],
  },
  {
    entry: "meta-subscription/muse-wonder-1.0",
    safe_s: 14400,
    rate: 1,
    within: [4, 4],
    all: [4, 10],
    strict_s: 14400,
    below_s: 43200,
    pool: ["meta-24h-2026-11-10/M2"],
    pools: 2,
    retired: [],
  },
  {
    entry: "openrouter/motif-technologies/motif-3",
    safe_s: 1800,
    rate: 0.92,
    within: [23, 25],
    all: [41, 43],
    strict_s: 0,
    below_s: 2400,
    pool: ["openrouter-2026-11-18/motif-technologies--motif-3"],
    pools: 1,
    retired: [],
  },
  {
    entry: "devin/deepseek-v4-1-flash-1017",
    safe_s: 0,
    rate: null,
    within: [1, 1],
    all: [28, 52],
    strict_s: 0,
    below_s: 150,
    pool: ["own-clients-2026-11-23/DV8"],
    pools: 1,
    retired: [{ id: "devin-repeat-2026-11-10/D8r", why: "old_proxy" }],
  },
];

describe("real pools (tests/fixtures/pooled)", () => {
  it("has a fixture for every pinned entry and no other", () => {
    expect([...fixtures.keys()].sort()).toEqual(REAL.map((row) => row.entry).sort());
  });

  for (const row of REAL) {
    it(`${row.entry}: ${row.safe_s} s, hit_rate_inside ${row.rate}`, () => {
      const fixture = fixtures.get(row.entry)!;
      expect(fixture.evaluations.every((evaluation) => evaluation.retention_profile === fixture.retention_profile)).toBe(true);
      const pooled = pooledLifetime(fixture.evaluations, fixture.access, fixture.documented_of_kind);
      const binding = bindingPool(pooled.pools)!;
      expect(binding.safe_s).toBe(row.safe_s);
      expect(hitRateInside(binding)).toBe(row.rate);
      expect([binding.hits_within, binding.checks_within]).toEqual(row.within);
      expect([binding.hits, binding.checks]).toEqual(row.all);
      expect(binding.strict_s).toBe(row.strict_s);
      expect(binding.below_s).toBe(row.below_s);
      expect(binding.evaluation_ids).toEqual(row.pool);
      expect(pooled.pools).toHaveLength(row.pools);
      expect(pooled.retired).toEqual(row.retired);
      // Every input run is in exactly one pool or retired.
      const placed = [...pooled.pools.flatMap((item) => item.evaluation_ids), ...pooled.retired.map((item) => item.id)].sort();
      expect(placed).toEqual(fixture.evaluations.map((evaluation) => evaluation.id).sort());
      // The fit never rises; no client is proven lower on today's data.
      const fit = isotonic(binding.ages);
      for (let i = 1; i < fit.length; i += 1) expect(fit[i]!).toBeLessThanOrEqual(fit[i - 1]!);
      const documentedS = poolDocumentedS(binding.value, fixture.documented_of_kind);
      expect(degradedClients(activePool(fixture.evaluations, fixture.access).active, binding, documentedS)).toEqual({});
    });
  }

  it("gpt-6-luna: 2400 s is 3/3 but needs 6 checks (undocumented, past the first miss at the control)", () => {
    const fixture = fixtures.get("openai-codex/gpt-6-luna")!;
    const binding = bindingPool(pooledLifetime(fixture.evaluations, fixture.access, fixture.documented_of_kind).pools)!;
    expect(binding.first_miss_s).toBe(0);
    expect(binding.ages.find((age) => age.age_s === 2400)).toEqual({ age_s: 2400, hits: 3, checks: 3 });
    // The one parity arm test close to the gate: the Codex CLI at 20/24 against 47/48, p 0.0395, drop 0.146.
    expect(fisherLess(20, 24, 47, 48)).toBeGreaterThan(POOL.parity_p);
  });

  it("muse-wonder-1.0 [long]: two settings tie at 14400 s and an inside rate of 1; the lower key binds", () => {
    const fixture = fixtures.get("meta-subscription/muse-wonder-1.0")!;
    const pooled = pooledLifetime(fixture.evaluations, fixture.access, fixture.documented_of_kind);
    expect(pooled.pools.map((item) => [item.key, item.safe_s, item.hits_within, item.checks_within])).toEqual([
      ['["long","prompt_cache_retention","24h",{"prompt_cache_retention":"24h","reasoning":"low"}]', 14400, 4, 4],
      ['["long","prompt_cache_retention","24h",{"prompt_cache_retention":"24h"}]', 14400, 56, 56],
    ]);
    expect(bindingPool(pooled.pools)!.clients).toEqual(["agent+cliproxyapi"]);
  });
});
