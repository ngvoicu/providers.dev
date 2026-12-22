// The pooled cache lifetime: the value an entry's measured cache lifetime rests on, worked out across runs. One run's
// own lifetime (`lifetime_s`, every check hit, the control first) is groundtruth's and is not decided again here; this
// file decides which published runs pool together, adds their checks up age by age and reads one value off the sums:
// the oldest age whose monotone hit rate stays at 80 % or more with enough checks behind it.
// Pure: no file, no network, no clock. The only place the pooled rule lives; every reader takes its numbers from here.
import { lifetimeSeconds, staleReplacement, type CacheEvaluation, type RetentionProfile } from "./cache.ts";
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
  /** Sorted by code point. */
  evaluation_ids: string[];
  /** Sorted by code point, distinct. */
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

/** Hits of checks: an age, a block of the fit, a pool's inside or an arm of a window. */
interface Counts {
  hits: number;
  checks: number;
}

/**
 * Unicode code point order, the same on every machine whatever its locale. Plain `<` compares UTF-16 code units and
 * puts a character from U+10000 on (a surrogate pair, 0xD800 to 0xDBFF first) before U+E000 to U+FFFF; this does not.
 */
export function compareCodePoints(a: string, b: string): number {
  // Equal code points take as many code units on both sides, so one index walks both strings.
  let at = 0;
  while (at < a.length && at < b.length) {
    const left = a.codePointAt(at)!;
    const right = b.codePointAt(at)!;
    if (left !== right) return left < right ? -1 : 1;
    at += left > 0xffff ? 2 : 1;
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
}

/** The sign of `a.hits / a.checks − b.hits / b.checks`, cross-multiplied in BigInt: no product rounds past 2^53. */
function compareRates(a: Counts, b: Counts): number {
  const left = BigInt(a.hits) * BigInt(b.checks);
  const right = BigInt(b.hits) * BigInt(a.checks);
  return left < right ? -1 : left > right ? 1 : 0;
}

/** At least 80 % (`POOL.threshold`), in whole numbers (BigInt): no rounding decides a boundary. */
const meetsThreshold = (hits: number, checks: number): boolean => BigInt(hits) * 5n >= BigInt(checks) * 4n;

const byId = (a: { id: string }, b: { id: string }): number => compareCodePoints(a.id, b.id);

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
 * compared exactly (`prev.hits * last.checks < last.hits * prev.checks`, in BigInt). The block's rate never rises
 * with age.
 */
function fitBlocks(ages: readonly PoolAge[]): Counts[] {
  const blocks: { hits: number; checks: number; size: number }[] = [];
  for (const age of ages) {
    blocks.push({ hits: age.hits, checks: age.checks, size: 1 });
    while (blocks.length > 1) {
      const last = blocks[blocks.length - 1]!;
      const prev = blocks[blocks.length - 2]!;
      if (compareRates(prev, last) >= 0) break;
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
  return Object.fromEntries(Object.keys(value).sort(compareCodePoints).map((key) => [key, sortedKeys(value[key]!)]));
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
      evaluation_ids: runs.map((run) => run.id).sort(compareCodePoints),
      clients: [...new Set(runs.map((run) => run.client))].sort(compareCodePoints),
      date: runs.map((run) => run.date).sort(compareCodePoints).at(-1) ?? null,
      ages,
      ...poolValue(ages, poolDocumentedS(first.value, documentedOfKind)),
    };
  });
  return { pools: pools.sort((a, b) => compareCodePoints(a.key, b.key)), retired };
}

/** `hits_within / checks_within` as a pair to compare exactly; a pool with no check inside counts as 1. */
const insideRate = (pool: Pool): Counts => (pool.checks_within === 0 ? { hits: 1, checks: 1 } : { hits: pool.hits_within, checks: pool.checks_within });

/**
 * Step 6: the pool the value rests on. Lowest `safe_s`; then lowest inside rate (compared exactly); then lowest key
 * in code point order. Null = `pools` is empty.
 */
export function bindingPool(pools: readonly Pool[]): Pool | null {
  let best: Pool | null = null;
  for (const pool of pools) {
    if (best === null) {
      best = pool;
      continue;
    }
    const order = pool.safe_s - best.safe_s || compareRates(insideRate(pool), insideRate(best)) || compareCodePoints(pool.key, best.key);
    if (order < 0) best = pool;
  }
  return best;
}

/**
 * `hits_within / checks_within` rounded half up to 4 decimals, in whole numbers (`16139 / 20000` = 0.80695 is 0.807,
 * where binary floating point reads 8069.4999… ten-thousandths); null when there is no pool, `safe_s === 0` or no
 * check inside.
 */
export function hitRateInside(pool: Pool | null): number | null {
  if (pool === null || pool.safe_s === 0 || pool.checks_within === 0) return null;
  const checks = BigInt(pool.checks_within);
  // floor(hits · 10^4 / checks + 1/2) = floor((2 · hits · 10^4 + checks) / (2 · checks)).
  return Number((2n * BigInt(pool.hits_within) * 10_000n + checks) / (2n * checks)) / 10_000;
}

/**
 * Whether a pool tested only the immediate control (no timed ages above 0) and missed it (`safe_s === 0`, `hits === 0`).
 * Inconclusive: the immediate replay missed with no timed checks to establish a lifetime or rule out timed caching.
 */
export function isControlOnlyPool(pool: Pick<Pool, "safe_s" | "hits" | "checks" | "ages"> | null): boolean {
  return pool !== null && pool.safe_s === 0 && pool.checks > 0 && pool.hits === 0 && !pool.ages.some((age) => age.age_s > 0);
}

// ---- Step 7: a client a side-by-side window proves lower.

/** A one-sided Fisher p as an exact fraction `num / den`, not reduced. */
export interface Fraction {
  num: bigint;
  den: bigint;
}

/** `fisherLessExact` sums exactly where the table's smallest margin is at most this: 501 terms at most. */
const EXACT_MARGIN = 500;
/** A term below this share of the sum it joins ends that side of the floating sum. */
const NEGLIGIBLE = 2 ** -64;

function checkCounts(hits: number, checks: number, restHits: number, restChecks: number): void {
  for (const count of [hits, checks, restHits, restChecks]) {
    if (!Number.isSafeInteger(count) || count < 0) throw new RangeError(`fisherLess: counts must be whole numbers >= 0, got ${count}`);
  }
  if (hits > checks || restHits > restChecks) throw new RangeError(`fisherLess: hits above checks (${hits}/${checks}, ${restHits}/${restChecks})`);
}

/**
 * The smallest margin of the 2 × 2 table: the arm's checks, the rest's, all hits, all misses. The tail's support,
 * `max(0, K − N)` to `min(n, K)`, has at most this many terms plus one.
 */
const smallestMargin = (hits: number, checks: number, restHits: number, restChecks: number): number =>
  Math.min(checks, restChecks, hits + restHits, checks - hits + (restChecks - restHits));

/**
 * The tail `P(X <= hits)` of the hypergeometric `X` (`n = checks` drawn from `n + N`, `N = restChecks`, with
 * `K = hits + restHits` hits in all) as an exact fraction. No binomial is built: each term `w(x) = C(n, x) · C(N, K − x)`
 * is taken relative to the support's first, `x0 = max(0, K − N)`, through the ratios
 * `w(x + 1) / w(x) = (n − x)(K − x) / ((x + 1)(N − K + x + 1))` over one common denominator, and the sum through `hits`
 * is divided by the whole support's sum. So a count of 10^15 against a margin of 1 costs one ratio:
 * `fisherLessExact(0, 1, H, N)` is `(N + 1 − H) / (N + 1)`.
 */
function hypergeometricTail(hits: number, checks: number, restHits: number, restChecks: number): Fraction {
  const n = BigInt(checks);
  const N = BigInt(restChecks);
  const K = BigInt(hits) + BigInt(restHits);
  const at = BigInt(hits);
  const first = K > N ? K - N : 0n;
  const last = n < K ? n : K;
  let term = 1n; // w(x) / w(x0) = term / scale
  let scale = 1n;
  let sum = 1n; // Σ w(y) / w(x0) for x0 <= y <= x, = sum / scale
  let tail: Fraction = { num: 1n, den: 1n }; // the same sum through `hits`
  for (let x = first; x < last; x += 1n) {
    const up = (n - x) * (K - x);
    const down = (x + 1n) * (N - K + x + 1n);
    term *= up;
    scale *= down;
    sum = sum * down + term;
    if (x + 1n === at) tail = { num: sum, den: scale };
  }
  // (tail.num / tail.den) / (sum / scale)
  return { num: tail.num * scale, den: tail.den * sum };
}

const bitLength = (value: bigint): number => value.toString(2).length;

/** `num / den` (num >= 0, den > 0) rounded once to the nearest double: a quotient of 64 bits or more, a sticky bit, Number. */
function fractionToNumber({ num, den }: Fraction): number {
  if (num === 0n) return 0;
  const shift = 64 + bitLength(den) - bitLength(num);
  const top = shift >= 0 ? num << BigInt(shift) : num;
  const bottom = shift >= 0 ? den : den << BigInt(-shift);
  let quotient = top / bottom; // 2^63 <= quotient < 2^65
  // A remainder sets the lowest bit, far below the 53 kept: the value is then off any rounding tie the right way.
  if (quotient * bottom !== top) quotient |= 1n;
  return Number(quotient) * 2 ** -64 * 2 ** (64 - shift);
}

/**
 * The same tail in floating point, for a table too large to sum exactly (every margin above `EXACT_MARGIN`). The terms
 * are built by the same ratios outward from the mode, the largest term, taken as 1: nothing overflows, no two large
 * logarithms are subtracted (a ln-factorial near 10^15 is off by whole units), and each side stops once its terms no
 * longer count: above the mode against the whole sum, below `hits` against the tail.
 */
function hypergeometricTailFloat(hits: number, checks: number, restHits: number, restChecks: number): number {
  const n = checks;
  const N = restChecks;
  const K = hits + restHits;
  const first = Math.max(0, K - N);
  const last = Math.min(n, K);
  const ratio = (x: number): number => ((n - x) * (K - x)) / ((x + 1) * (N - K + x + 1)); // w(x + 1) / w(x)
  const mode = Math.min(last, Math.max(first, Math.floor(((n + 1) * (K + 1)) / (n + N + 2))));
  let all = 1;
  let tail = mode <= hits ? 1 : 0;
  let term = 1;
  for (let x = mode + 1; x <= last; x += 1) {
    term *= ratio(x - 1);
    all += term;
    if (x <= hits) tail += term;
    if (term < all * NEGLIGIBLE) break;
  }
  term = 1;
  for (let x = mode - 1; x >= first; x -= 1) {
    term /= ratio(x);
    all += term;
    if (x <= hits) {
      tail += term;
      if (term < tail * NEGLIGIBLE) break;
    } else if (term === 0) break; // every term through `hits` is below the smallest double: p is 0
  }
  return tail / all;
}

/**
 * One-sided Fisher exact p that an arm with `hits` of `checks` is lower than the rest (`restHits` of `restChecks`):
 * the hypergeometric probability of `hits` or fewer, `Σ_{x = max(0, K−N)}^{hits} C(n, x) · C(N, K−x) / C(n+N, K)` with
 * `K = hits + restHits`. Exact where the table's smallest margin is at most 500 (`fisherLessExact`, rounded once to the
 * nearest double), else summed in floating point from the mode; large counts never overflow. 1 when either side has
 * no check.
 */
export function fisherLess(hits: number, checks: number, restHits: number, restChecks: number): number {
  const exact = fisherLessExact(hits, checks, restHits, restChecks);
  const p = exact === null ? hypergeometricTailFloat(hits, checks, restHits, restChecks) : fractionToNumber(exact);
  return Math.min(1, Math.max(0, p));
}

/**
 * `fisherLess` as an exact fraction `num / den` (not reduced), where the table's smallest margin (the arm's checks, the
 * rest's, all hits, all misses) is at most 500; null on a larger table. `fisherLessExact(1, 3, 22, 22)` is 1/100.
 */
export function fisherLessExact(hits: number, checks: number, restHits: number, restChecks: number): Fraction | null {
  checkCounts(hits, checks, restHits, restChecks);
  return smallestMargin(hits, checks, restHits, restChecks) <= EXACT_MARGIN ? hypergeometricTail(hits, checks, restHits, restChecks) : null;
}

/**
 * p < `POOL.parity_p` (1/100) for an arm that already dropped `parity_drop` (0.2) or more below the rest of its window:
 * exactly, `num · 100 < den` in BigInt, where `fisherLessExact` applies. Past 500 on every margin no exact sum is
 * needed: the drop alone holds p at or below e^-10 (Hoeffding, sampling without replacement: P(X <= E[X] − t) <=
 * exp(−2t²/n) with t >= 0.2 · n · N / (n + N), and the same from the rest's side with N), far below the gate, and the
 * floating p is off by about 1e-15 of itself.
 */
function belowParity(own: Counts, rest: Counts): boolean {
  const exact = fisherLessExact(own.hits, own.checks, rest.hits, rest.checks);
  return exact === null ? fisherLess(own.hits, own.checks, rest.hits, rest.checks) < POOL.parity_p : exact.num * 100n < exact.den;
}

/** The rest's hit rate is `POOL.parity_drop` (0.2) or more above the arm's, in whole numbers (BigInt): 5 · (H·n − h·N) >= N·n. */
const droppedBy = (own: Counts, rest: Counts): boolean =>
  5n * (BigInt(rest.hits) * BigInt(own.checks) - BigInt(own.hits) * BigInt(rest.checks)) >= BigInt(rest.checks) * BigInt(own.checks);

/**
 * Step 7. A window = the binding pool's active runs that share one raw result (`source`) and come from two or more
 * clients. Per window: the timed ages every run of the window checked (an age one run skipped is not common, even where
 * another run of the same client checked it); per client, its hits and checks over those ages against the other
 * clients'. A client is proven lower where one window gives p < `parity_p` and a drop of `parity_drop` or more; its
 * value is then the pooled lifetime of its own runs in the pool, published only where it is below the pool's own
 * (`safe_s`): a client proven lower is never given a lifetime as long as the route's or longer, so a reader that takes
 * a client's own value never relies on more than the route's. Client id -> that value, keys in code point order; {}
 * = no client is proven lower with a lifetime of its own below the pool's.
 */
/**
 * Step 7, returning each degraded client's full `PoolValue` (its own `safe_s`, `hits_within`, `checks_within`, etc.)
 * computed over its own runs in `pool`. Keys in code point order; `{}` when no client is strictly below `pool.safe_s`.
 */
export function degradedClientPools(active: readonly CacheEvaluation[], pool: Pool, documentedS: number | null): Record<string, PoolValue> {
  const ids = new Set(pool.evaluation_ids);
  const members = active.filter((run) => ids.has(run.id));
  const windows = new Map<string, CacheEvaluation[]>();
  for (const run of members) windows.set(run.source, [...(windows.get(run.source) ?? []), run]);
  const lower = new Set<string>();
  for (const runs of windows.values()) {
    const clients = [...new Set(runs.map((run) => run.client))].sort(compareCodePoints);
    if (clients.length < 2) continue;
    const [first, ...others] = runs.map((run) => new Set(run.results.filter((result) => result.age_s > 0 && result.checks > 0).map((result) => result.age_s)));
    const shared = new Set([...first!].filter((age) => others.every((ages) => ages.has(age))));
    const sums = (client: string, same: boolean): Counts => {
      let hits = 0;
      let checks = 0;
      for (const run of runs) {
        if ((run.client === client) !== same) continue;
        for (const result of run.results) {
          if (!shared.has(result.age_s)) continue;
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
      if (droppedBy(own, rest) && belowParity(own, rest)) lower.add(client);
    }
  }
  const out: Record<string, PoolValue> = {};
  for (const client of [...lower].sort(compareCodePoints)) {
    const clientValue = poolValue(pooledAges(members.filter((run) => run.client === client)), documentedS);
    // Only a strictly shorter lifetime: one at or above the pool's would let the "lower" client rely on more.
    if (clientValue.safe_s < pool.safe_s) out[client] = clientValue;
  }
  return out;
}

export function degradedClients(active: readonly CacheEvaluation[], pool: Pool, documentedS: number | null): Record<string, number> {
  return Object.fromEntries(Object.entries(degradedClientPools(active, pool, documentedS)).map(([client, value]) => [client, value.safe_s]));
}
