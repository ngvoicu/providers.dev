// The pooled cache lifetime: the value an entry's measured cache lifetime rests on, worked out across runs. One run's
// own lifetime (`lifetime_s`, every check hit, the control first) is groundtruth's and is not decided again here; this
// file decides which published runs pool together, adds their checks up age by age and reads one value off the sums:
// the oldest age whose monotone hit rate stays at 80 % or more with enough checks behind it.
// Pure: no file, no network, no clock. The only place the pooled rule lives; every reader takes its numbers from here.
import { byCharacters, lifetimeSeconds, staleReplacement, type CacheEvaluation, type RetentionProfile } from "./cache.ts";
import { isObject, type Json } from "./merge.ts";
import { kindOrder, type EntryAccess } from "./safe.ts";

export const POOL = {
  /** The monotone hit rate an age must keep. Compared exactly, in whole numbers: `hits * 5 >= checks * 4`. */
  threshold: 0.8,
  /** The pooled checks an age needs. */
  min_checks: 2,
  /** ...when it is far (`far_s`), above its documented lifetime (or none is documented) and past the pool's first miss. */
  min_checks_far: 6,
  far_s: 1800,
  /** A prompt below this many tokens leaves the pool once a realistic modern run exists. */
  small_tokens: 10_000,
  /** A run from `modern_since` on with a prompt of at least this many tokens makes the pool modern. */
  realistic_tokens: 12_000,
  modern_since: "2026-11-22",
  /** A client is proven lower by a side-by-side window when p < `parity_p`... */
  parity_p: 0.01,
  /** ...and its hit rate is at least `parity_drop` below the other arms'. */
  parity_drop: 0.2,
} as const;

/**
 * Why a published run is not in the pool: `not_counted`, it gives no lifetime (`counts` false, or no `lifetime_s`);
 * `kind`, its client kind does not count on the entry's access; `replaced`, a newer run replaces it (`stale:` proof
 * reason); `small_prompt`, a prompt below `small_tokens`; `old_proxy`, a gateway run from before `modern_since`. The
 * last two only once a modern run exists.
 */
export type RetiredWhy = "not_counted" | "kind" | "replaced" | "small_prompt" | "old_proxy";

/** The pooled checks at one age, the control at age 0. */
export interface PoolAge {
  age_s: number;
  hits: number;
  checks: number;
}

/** The runs of one retention kind and one request that pool together, and the value their summed checks give. */
export interface Pool {
  /** JSON of `[retention_profile, parameter, value, request_settings with sorted keys]`. */
  key: string;
  retention_profile: RetentionProfile;
  parameter: string | null;
  value: string | null;
  /** Sorted by code unit. */
  evaluation_ids: string[];
  /** Sorted, distinct. */
  clients: string[];
  /** The newest member date. */
  date: string | null;
  /** Ascending; the control is age 0. */
  ages: PoolAge[];
  /** The oldest age through which every pooled check hit, from age 0 on. 0 = the first age missed. */
  strict_s: number;
  /** The pooled lifetime. 0 = none. */
  safe_s: number;
  /** The youngest pooled age above `safe_s`; 0 when the control itself fails; null = no older age was tested. */
  below_s: number | null;
  /** The youngest pooled age with a miss. Null = none. */
  first_miss_s: number | null;
  /** Hits and checks at ages 0 to `safe_s`, the control included. */
  hits_within: number;
  checks_within: number;
  /** Hits and checks at every pooled age, the control included. */
  hits: number;
  checks: number;
}

export interface Pooled {
  /** Sorted by key. */
  pools: Pool[];
  /** Every input run not in a pool, sorted by id. */
  retired: { id: string; why: RetiredWhy }[];
}

/** The value fields `poolValue` works out. */
export type PoolValue = Pick<Pool, "strict_s" | "safe_s" | "below_s" | "first_miss_s" | "hits_within" | "checks_within" | "hits" | "checks">;

/** At least 80 % (`POOL.threshold`), in whole numbers: no rounding decides a boundary. */
const meetsThreshold = (hits: number, checks: number): boolean => hits * 5 >= checks * 4;

const byId = (a: { id: string }, b: { id: string }): number => byCharacters(a.id, b.id);

/**
 * Steps 1 and 2. `evaluations` = the entry's published evaluations of ONE retention kind (short or long). A run is
 * eligible where it counts, has a lifetime and its client kind counts on the access (a login: own client, direct and
 * proxy; anything else: direct only). Of the eligible runs, one a newer run replaces leaves first; then, only when some
 * remaining run is modern (from `modern_since`, with a prompt of `realistic_tokens` or more), a run with a prompt below
 * `small_tokens` and a gateway run from before `modern_since` leave too. A prompt of unknown size is neither small nor
 * realistic. Both lists are sorted by id.
 */
export function activePool(evaluations: readonly CacheEvaluation[], access: EntryAccess): { active: CacheEvaluation[]; retired: Pooled["retired"] } {
  const kinds = kindOrder(access);
  const retired: Pooled["retired"] = [];
  const eligible: CacheEvaluation[] = [];
  for (const run of evaluations) {
    if (run.counts !== true || run.lifetime_s === null) retired.push({ id: run.id, why: "not_counted" });
    else if (run.client_kind === null || !kinds.includes(run.client_kind)) retired.push({ id: run.id, why: "kind" });
    else eligible.push(run);
  }
  const live: CacheEvaluation[] = [];
  for (const run of eligible) {
    if (staleReplacement(run.proof?.reasons) !== null) retired.push({ id: run.id, why: "replaced" });
    else live.push(run);
  }
  const modern = live.some((run) => run.date >= POOL.modern_since && run.prompt_tokens !== null && run.prompt_tokens >= POOL.realistic_tokens);
  const active: CacheEvaluation[] = [];
  for (const run of live) {
    if (modern && run.prompt_tokens !== null && run.prompt_tokens < POOL.small_tokens) retired.push({ id: run.id, why: "small_prompt" });
    else if (modern && run.client_kind === "proxy" && run.date < POOL.modern_since) retired.push({ id: run.id, why: "old_proxy" });
    else active.push(run);
  }
  return { active: active.sort(byId), retired: retired.sort(byId) };
}

/**
 * The blocks of a weighted decreasing isotonic fit (pool adjacent violators), one per age, in the ages' order: scanning
 * the ages ascending, a block whose rate is lower than the next one's merges with it, as often as needed. Rates are
 * compared exactly (`prev.hits * last.checks < last.hits * prev.checks`). The block's rate never rises with age.
 */
function fitBlocks(ages: readonly PoolAge[]): { hits: number; checks: number }[] {
  const blocks: { hits: number; checks: number; size: number }[] = [];
  for (const age of ages) {
    blocks.push({ hits: age.hits, checks: age.checks, size: 1 });
    while (blocks.length > 1) {
      const last = blocks[blocks.length - 1]!;
      const prev = blocks[blocks.length - 2]!;
      if (!(prev.hits * last.checks < last.hits * prev.checks)) break;
      blocks.pop();
      prev.hits += last.hits;
      prev.checks += last.checks;
      prev.size += last.size;
    }
  }
  return blocks.flatMap((block) => Array.from({ length: block.size }, () => ({ hits: block.hits, checks: block.checks })));
}

/** Weighted decreasing isotonic fit (pool adjacent violators). Returns the fitted rate per age, same order. Every age has checks. */
export function isotonic(ages: readonly PoolAge[]): number[] {
  return fitBlocks(ages).map((block) => block.hits / block.checks);
}

/**
 * Steps 3 to 5 for one pool's ages (ascending; the control at 0). `documentedS` = the lifetime the pool's request is
 * documented to get, or null. An age above 0 qualifies when its fitted rate is at least 80 %, it has the checks it
 * needs (2; 6 when it is above `far_s`, above `documentedS` or with none, and past the pool's first miss) and at least
 * 80 % of the checks at it and every younger age hit. The value is the oldest age that qualifies, else 0.
 */
export function poolValue(ages: readonly PoolAge[], documentedS: number | null): PoolValue {
  const sorted = [...ages].sort((a, b) => a.age_s - b.age_s);
  const blocks = fitBlocks(sorted);
  let strict = 0;
  for (const age of sorted) {
    if (age.hits !== age.checks) break;
    strict = age.age_s;
  }
  const firstMiss = sorted.find((age) => age.hits < age.checks)?.age_s ?? null;
  const need = (ageS: number): number =>
    ageS > POOL.far_s && (documentedS === null || ageS > documentedS) && ageS > strict ? POOL.min_checks_far : POOL.min_checks;
  let safe = 0;
  let withinHits = 0;
  let withinChecks = 0;
  sorted.forEach((age, at) => {
    withinHits += age.hits;
    withinChecks += age.checks;
    const block = blocks[at]!;
    if (age.age_s > 0 && meetsThreshold(block.hits, block.checks) && age.checks >= need(age.age_s) && meetsThreshold(withinHits, withinChecks)) safe = age.age_s;
  });
  const controlAt = sorted.findIndex((age) => age.age_s === 0);
  const controlFails = controlAt >= 0 && !meetsThreshold(blocks[controlAt]!.hits, blocks[controlAt]!.checks);
  const inside = sorted.filter((age) => age.age_s <= safe);
  return {
    strict_s: strict,
    safe_s: safe,
    below_s: safe === 0 && controlFails ? 0 : (sorted.find((age) => age.age_s > safe)?.age_s ?? null),
    first_miss_s: firstMiss,
    hits_within: inside.reduce((sum, age) => sum + age.hits, 0),
    checks_within: inside.reduce((sum, age) => sum + age.checks, 0),
    hits: sorted.reduce((sum, age) => sum + age.hits, 0),
    checks: sorted.reduce((sum, age) => sum + age.checks, 0),
  };
}

/** A JSON value with the keys of every object in plain character order: one request, one text. */
function sortedKeys(value: Json): Json {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.keys(value).sort(byCharacters).map((key) => [key, sortedKeys(value[key]!)]));
}

/** The key runs pool by: their retention kind, the lifetime parameter and value asked, and their request settings. */
export function poolKey(run: Pick<CacheEvaluation, "retention_profile" | "parameter" | "value" | "request_settings">): string {
  return JSON.stringify([run.retention_profile, run.parameter, run.value, sortedKeys(run.request_settings)]);
}

/** The lifetime a pool's request is documented to get: the value it asked for, where that is a duration, else the kind's. */
export function poolDocumentedS(value: string | null, documentedOfKind: number | null): number | null {
  return (value === null ? undefined : lifetimeSeconds(value)) ?? documentedOfKind;
}

/** The checks of runs added up per age, ascending. */
function pooledAges(runs: readonly CacheEvaluation[]): PoolAge[] {
  const sums = new Map<number, PoolAge>();
  for (const run of runs) {
    for (const result of run.results) {
      const sum = sums.get(result.age_s) ?? { age_s: result.age_s, hits: 0, checks: 0 };
      sum.hits += result.hits;
      sum.checks += result.checks;
      sums.set(result.age_s, sum);
    }
  }
  return [...sums.values()].filter((age) => age.checks > 0).sort((a, b) => a.age_s - b.age_s);
}

/** Steps 1 to 5 for one retention kind of one entry. `documentedOfKind` = `SafeLifetime.documented_s` of that kind. */
export function pooledLifetime(evaluations: readonly CacheEvaluation[], access: EntryAccess, documentedOfKind: number | null): Pooled {
  const { active, retired } = activePool(evaluations, access);
  const groups = new Map<string, CacheEvaluation[]>();
  for (const run of active) {
    const key = poolKey(run);
    groups.set(key, [...(groups.get(key) ?? []), run]);
  }
  const pools = [...groups].map(([key, runs]): Pool => {
    const first = runs[0]!;
    const ages = pooledAges(runs);
    return {
      key,
      retention_profile: first.retention_profile,
      parameter: first.parameter,
      value: first.value,
      evaluation_ids: runs.map((run) => run.id).sort(byCharacters),
      clients: [...new Set(runs.map((run) => run.client))].sort(byCharacters),
      date: runs.map((run) => run.date).sort(byCharacters).at(-1) ?? null,
      ages,
      ...poolValue(ages, poolDocumentedS(first.value, documentedOfKind)),
    };
  });
  return { pools: pools.sort((a, b) => byCharacters(a.key, b.key)), retired };
}

/** `hits_within / checks_within` as a pair to compare exactly; a pool with no check inside counts as 1. */
const insideRate = (pool: Pool): { hits: number; checks: number } => (pool.checks_within === 0 ? { hits: 1, checks: 1 } : { hits: pool.hits_within, checks: pool.checks_within });

/** Step 6: the pool the value rests on. Lowest `safe_s`; then lowest inside rate; then lowest key. Null = `pools` is empty. */
export function bindingPool(pools: readonly Pool[]): Pool | null {
  let best: Pool | null = null;
  for (const pool of pools) {
    if (best === null) {
      best = pool;
      continue;
    }
    const a = insideRate(pool);
    const b = insideRate(best);
    const order = pool.safe_s - best.safe_s || a.hits * b.checks - b.hits * a.checks || byCharacters(pool.key, best.key);
    if (order < 0) best = pool;
  }
  return best;
}

/** `hits_within / checks_within` rounded to 4 decimals; null when there is no pool, `safe_s === 0` or no check inside. */
export function hitRateInside(pool: Pool | null): number | null {
  if (pool === null || pool.safe_s === 0 || pool.checks_within === 0) return null;
  return Math.round((pool.hits_within / pool.checks_within) * 10000) / 10000;
}

// ---- Step 7: a client a side-by-side window proves lower.

const LN_FACTORIAL: number[] = [0];
/** ln(k!) for a whole k >= 0: summed exactly up to 256, Stirling's series beyond (error far below 1e-15 there). */
function lnFactorial(k: number): number {
  if (k < 256) {
    for (let i = LN_FACTORIAL.length; i <= k; i += 1) LN_FACTORIAL.push(LN_FACTORIAL[i - 1]! + Math.log(i));
    return LN_FACTORIAL[k]!;
  }
  const inv = 1 / k;
  const inv2 = inv * inv;
  return k * Math.log(k) - k + 0.5 * Math.log(2 * Math.PI * k) + inv * (1 / 12 - inv2 * (1 / 360 - inv2 * (1 / 1260 - inv2 / 1680)));
}
const lnChoose = (n: number, k: number): number => lnFactorial(n) - lnFactorial(k) - lnFactorial(n - k);

/**
 * One-sided Fisher exact p that an arm with `hits` of `checks` is lower than the rest (`restHits` of `restChecks`):
 * the hypergeometric probability of `hits` or fewer, `Σ_{x = max(0, K−N)}^{hits} C(n, x) · C(N, K−x) / C(n+N, K)` with
 * `K = hits + restHits`. Summed in logarithms, so large counts never overflow. 1 when either side has no check.
 */
export function fisherLess(hits: number, checks: number, restHits: number, restChecks: number): number {
  for (const count of [hits, checks, restHits, restChecks]) {
    if (!Number.isSafeInteger(count) || count < 0) throw new RangeError(`fisherLess: counts must be whole numbers >= 0, got ${count}`);
  }
  if (hits > checks || restHits > restChecks) throw new RangeError(`fisherLess: hits above checks (${hits}/${checks}, ${restHits}/${restChecks})`);
  const n = checks;
  const N = restChecks;
  const K = hits + restHits;
  const total = lnChoose(n + N, K);
  const logs: number[] = [];
  let top = -Infinity;
  for (let x = Math.max(0, K - N); x <= hits; x += 1) {
    const log = lnChoose(n, x) + lnChoose(N, K - x) - total;
    logs.push(log);
    if (log > top) top = log;
  }
  const p = Math.exp(top) * logs.reduce((sum, value) => sum + Math.exp(value - top), 0);
  return Math.min(1, Math.max(0, p));
}

/**
 * Step 7. A window = the binding pool's active runs that share one raw result (`source`) and come from two or more
 * clients. Per window and client: the timed ages every client of the window checked; the client's hits and checks over
 * them against the other clients'. A client is proven lower where one window gives p < `parity_p` and a drop of
 * `parity_drop` or more; its value is then the pooled lifetime of its own runs in the pool. Client id -> that value,
 * keys in order; {} = no client is proven lower.
 */
export function degradedClients(active: readonly CacheEvaluation[], pool: Pool, documentedS: number | null): Record<string, number> {
  const ids = new Set(pool.evaluation_ids);
  const members = active.filter((run) => ids.has(run.id));
  const windows = new Map<string, CacheEvaluation[]>();
  for (const run of members) windows.set(run.source, [...(windows.get(run.source) ?? []), run]);
  const lower = new Set<string>();
  for (const runs of windows.values()) {
    const clients = [...new Set(runs.map((run) => run.client))].sort(byCharacters);
    if (clients.length < 2) continue;
    const timedAges = (client: string): Set<number> =>
      new Set(runs.filter((run) => run.client === client).flatMap((run) => run.results.filter((result) => result.age_s > 0 && result.checks > 0).map((result) => result.age_s)));
    const perClient = clients.map(timedAges);
    const shared = [...perClient[0]!].filter((age) => perClient.every((ages) => ages.has(age)));
    const sums = (client: string, same: boolean): { hits: number; checks: number } => {
      let hits = 0;
      let checks = 0;
      for (const run of runs) {
        if ((run.client === client) !== same) continue;
        for (const result of run.results) {
          if (!shared.includes(result.age_s)) continue;
          hits += result.hits;
          checks += result.checks;
        }
      }
      return { hits, checks };
    };
    for (const client of clients) {
      const own = sums(client, true);
      const rest = sums(client, false);
      if (own.checks === 0 || rest.checks === 0) continue;
      // drop = rest rate − own rate >= parity_drop, in whole numbers: 5 · (H·n − h·N) >= N·n.
      const dropped = 5 * (rest.hits * own.checks - own.hits * rest.checks) >= rest.checks * own.checks;
      if (dropped && fisherLess(own.hits, own.checks, rest.hits, rest.checks) < POOL.parity_p) lower.add(client);
    }
  }
  return Object.fromEntries([...lower].sort(byCharacters).map((client) => [client, poolValue(pooledAges(members.filter((run) => run.client === client)), documentedS).safe_s]));
}
