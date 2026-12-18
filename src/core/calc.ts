/** Pure prompt-cache & break-even calculation engine over v3 readings (zero DOM, zero node:*, zero zod, zero clock). */
import type { Predicate, ReadingJSON, SelectionFacts } from "./v3/contract.ts";
import {
  FACT_KEYS, REQUEST_OPTIONS, expandCache, instantKey, isInstant, match, normalizeFacts, price,
  representatives, select, structuralKey, testsFact, writePrice, type ExpandedCache, type Rule, type TextCard,
} from "./v3/select.ts";
import { fractionDecimal, scaled, usd, type Usd } from "./calc-decimal.ts";

export { REQUEST_OPTIONS };
export type { Usd };

export const CALC_MODEL = 1;
export const BOUNDS = {
  prompt: [0, 10_000_000], fresh: [0, 10_000_000], output: [0, 10_000_000],
  turns: [1, 10_000], burst: [1, 10_000], gap_s: [0, 604_800], within_s: [0, 604_800],
} as const;
export const PING = { extra_input_tokens: 0, output_tokens: 1 } as const;
export const KEEPWARM_MIN_INTERVAL_S = 30;
export const MAP_HORIZON_S = 604_800;
export const SUBSCRIPTION_DISCLAIMER = "Estimated at API twin rate; included plan usage has no per-token fee.";

export type Basis = "measured" | "documented";
export type Growth = "fixed" | "append";
export interface Workload {
  prompt: number; fresh: number; output: number; turns: number;
  burst: number; within_s: number; gap_s: number; growth: Growth;
}
/** Only what the reader chose. A key left out is not a fact. */
export interface Chosen {
  service_tier?: string; batch?: boolean; region?: string; billing_mode?: string; request_option?: string;
}
export interface Scenario { workload: Workload; chosen: Chosen; basis: Basis; through: string | null; at: string }
export type StrategyId = "none" | `cache:${string}` | `keepwarm:${string}`;
export type UnknownCode =
  | "unreadable_data" | "no_text_rates" | "fact_needed" | "no_rate_for_request"
  | "input_price_unknown" | "output_price_unknown" | "cache_read_price_unknown" | "cache_write_price_unknown" | "cache_write_below_input"
  | "no_cache_profile" | "profile_not_requestable" | "lifetime_unknown" | "no_documented_lifetime"
  | "keepwarm_interval_too_short";
export type CaveatCode =
  | "lifetime_not_measured" | "measured_below_documented" | "lifetime_zero"
  | "through_client" | "assumes_refresh_on_read" | "implicit_cache" | "included_in_plan" | "billing_mode_needed"
  | "price_conditions" | "time_dependent_rates" | "tier_crossed" | "write_below_input"
  | "read_not_below_input" | "zero_price" | "nothing_to_cache";
export interface Note<Code> { code: Code; field: string | null; text: string | null }
export interface Lifetime { seconds: number; basis: Basis; source: string; date: string | null; through: string | null; ping_every_s: number | null }
export interface CardUse { when: Record<string, unknown>; input: number | null; output: number | null; cache_read: number | null; cache_write: number | null; turns: number; pings: number }
export interface StrategyResult {
  id: StrategyId; profile: string | null; state: "known" | "unknown" | "not_applicable";
  total: Usd | null;
  parts: { input: Usd; cache_write: Usd; cache_read: Usd; output: Usd; pings: Usd } | null;
  counts: { misses: number; hits: number; pings: number } | null;
  unknown: Note<UnknownCode>[]; caveats: Note<CaveatCode>[];
  lifetime: Lifetime | null; facts: Record<string, unknown>; cards: CardUse[];
}
export interface Span { from_s: number; to_s: number; best: StrategyId[]; total: Usd | null }
export interface ClosedForms {
  why: "tier_crossed" | "append_growth" | "bursts" | null;
  profiles: { profile: string; turns_to_repay: string | null; pings_that_pay: number | null; gap_that_pays_s: number | null; reason: UnknownCode | "read_not_below_input" | null }[];
  pairs: { short: string; long: string; turns_for_long: string | null; keepwarm_short_pings: number | null }[];
}
export interface Evaluation {
  model: typeof CALC_MODEL; entry: { provider: string; model: string };
  billing: "per_use" | "included" | null; reference: string | null;
  strategies: StrategyResult[]; best: StrategyId[]; unpriced: StrategyId[];
  map: Span[]; closed: ClosedForms; caveats: Note<CaveatCode>[]; unknown: Note<UnknownCode>[];
}
export interface EntryFrame {
  choices: { key: keyof Chosen; values: (string | boolean)[]; initial: string | boolean | null }[];
  profiles: { id: string; measured_s: number | null; documented_s: number | null; source: string; requestable: boolean }[];
  through: string[]; cache: "yes" | "no" | "unknown";
}

type Fact = keyof SelectionFacts;
type Diag = string | Set<Fact>;
type Slot = readonly [number | null, bigint | null, Diag | null];
type Bracket = readonly [string, Record<string, unknown>, readonly Slot[], () => Diag, boolean];
type MapRow = readonly [StrategyId, 0 | 1 | 2, number, number | null, boolean, boolean, bigint | null, bigint | null, bigint | null, bigint | null];

const SCALARS = FACT_KEYS.slice(0, 7) as readonly ("billing_mode" | "api" | "service_tier" | "batch" | "region" | "cache_hint" | "request_option")[];
const CHOICES: readonly (keyof Chosen)[] = ["service_tier", "batch", "region", "billing_mode", "request_option"];
const WKEYS = new Set<string>([...SCALARS, "context_tokens_gt", "utc_window", "date_range"]);
const METERS = ["input", "output", "cache_read", "cache_write"] as const;
const meterCode = (j: number) => `${METERS[j]!}_price_unknown` as UnknownCode;
const MAX_I = BigInt(Number.MAX_SAFE_INTEGER);
const TEXT_F = "price.text", UNK = "unknown", KNOWN = "known", MEAS = "measured", DOC = "documented";

const isO = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isN = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isS = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isM = (v: unknown): boolean => v === null || (typeof v === "number" && scaled(v) !== null);
const isA = (v: unknown, f: (x: unknown) => boolean): boolean => Array.isArray(v) && v.every(f);
const addO = (a: bigint | null, b: bigint | null) => a === null || b === null ? null : a + b;
const maxLT = (num: bigint, den: bigint) => num > 0n && den > 0n && (num - 1n) / den <= MAX_I ? Number((num - 1n) / den) : null;
const isW = (v: unknown): v is Predicate => isO(v) && Object.keys(v).every((k) => WKEYS.has(k)) &&
  (!v.utc_window || (isO(v.utc_window) && isA(v.utc_window.days, isN) && isN(v.utc_window.start) && isN(v.utc_window.end))) &&
  (!v.date_range || isO(v.date_range));
const isTbl = (r: unknown, f: (v: unknown) => boolean) => isA(r, (x) => isO(x) && isW(x.when) && f(x.value));

/** Pi's keep-warm cadence (D5): `min(floor(0.9 * L), L - 10)`, null when below 30 s (`L < 40`). */
export const pingInterval = (L: number): number | null => {
  const i = isN(L) ? Math.min(Math.floor((L * 9) / 10), L - 10) : -1;
  return i < KEEPWARM_MIN_INTERVAL_S ? null : i;
};

/** Pings sent inside a single idle gap: `ceil(gap / interval) - 1`, 0 when `gap <= interval`. */
export const pingsInGap = (gapS: number, intervalS: number): number =>
  gapS <= intervalS ? 0 : Math.floor((gapS - 1) / intervalS);

function badReading(provider: string, e: unknown): string | null {
  if (!isS(provider) || !isO(e) || !isS(e.model)) return "reading";
  const str = (x: unknown) => typeof x === "string";
  if (e.apis !== undefined && !isA(e.apis, isS)) return "apis";
  if (e.price !== undefined) {
    const p = e.price;
    if (!isO(p)) return "price";
    if (p.text !== undefined && !isTbl(p.text, (v) => v === null || (
      isO(v) &&
      (v.cache_write === undefined || (isO(v.cache_write) && Object.values(v.cache_write).every(isM))) &&
      [v.input, v.output, v.cache_read].every(isM)
    ))) return TEXT_F;
    if (p.billing !== undefined && !isTbl(p.billing, (v) => v === null || v === "per_use" || v === "included")) return "price";
    if (p.conditions !== undefined && !isA(p.conditions, str)) return "price";
    if (p.promotional !== undefined && p.promotional !== true) return "price";
    if (p.reference !== undefined && (!isO(p.reference) || (p.reference.status === KNOWN ? !isS(p.reference.ref) : p.reference.status !== UNK))) return "price.reference";
  }
  if (e.cache !== undefined) {
    const c = e.cache;
    if (!isO(c) || !["yes", "no", UNK].includes(c.support as string)) return "cache";
    if (c.regimes !== undefined && !isTbl(c.regimes, (v) => v === null || isS(v))) return "cache";
    if (c.profiles !== undefined) {
      if (!isO(c.profiles)) return "cache";
      for (const [id, pr] of Object.entries(c.profiles)) {
        if (
          !isO(pr) ||
          (pr.rely_on_s !== undefined && !isN(pr.rely_on_s)) ||
          (pr.retention_s !== undefined && !isN(pr.retention_s)) ||
          (pr.source !== undefined && !isS(pr.source)) ||
          (pr.date !== undefined && !isS(pr.date)) ||
          (pr.through !== undefined && (!isO(pr.through) || !Object.values(pr.through).every((t) => isO(t) && isN(t.rely_on_s))))
        ) return `cache.profiles.${id}`;
      }
    }
  }
  return null;
}

function checkScenario(s: Scenario): void {
  const w = isO(s) ? s.workload : null;
  if (!isO(w) || !isO(s.chosen) || w.burst > w.turns || (w.growth !== "fixed" && w.growth !== "append") ||
    (s.basis !== MEAS && s.basis !== DOC) || (s.through !== null && !isS(s.through)) || !isInstant(s.at) ||
    (Object.entries(BOUNDS) as [keyof typeof BOUNDS, readonly [number, number]][]).some(([k, [lo, hi]]) => !isN(w[k]) || w[k] < lo || w[k] > hi)) {
    throw new RangeError("Invalid scenario");
  }
}

function bag<C extends string>() {
  const list: Note<C>[] = [], seen = new Set<string>();
  return {
    list,
    add(code: C, field: string | null = null, text: string | null = null) {
      const k = `${code}\0${field}\0${text}`;
      if (!seen.has(k)) { seen.add(k); list.push({ code, field, text }); }
    },
  };
}

const profileOrder = ({ short_profile, long_profile, profiles }: ExpandedCache) => {
  const h = [short_profile, long_profile].filter((x, i, a): x is string => !!x && Object.hasOwn(profiles, x) && a.indexOf(x) === i);
  return [...h, ...Object.keys(profiles).filter((k) => !h.includes(k)).sort((a, b) => ((profiles[a]?.rely_on_s ?? Infinity) - (profiles[b]?.rely_on_s ?? Infinity)) || (a < b ? -1 : 1))];
};

function regimeOf(recApi: string | null, cache: ExpandedCache, id: string, cf: Record<string, unknown>, at?: string) {
  const probe = normalizeFacts(at ? { ...cf, at } : cf);
  for (const row of cache.regimes) {
    if (row.value !== id || match(row.when, probe) === false) continue;
    const facts: Record<string, unknown> = { ...(recApi ? { api: recApi } : {}), ...cf };
    for (const k of SCALARS) if (row.when[k] !== undefined) facts[k] = row.when[k];
    if (select(cache.regimes, at ? { ...facts, at } : facts) === id) {
      return { facts, imp: row.when.cache_hint === undefined && row.when.request_option === undefined };
    }
  }
  return null;
}

/** Extract what the form needs for a v3 reading before any number is entered. */
export function frame(reading: ReadingJSON): EntryFrame {
  const cache = expandCache(reading.cache);
  const recApi = reading.apis?.[0] ?? null;
  const ws = [...(reading.price?.text ?? []), ...(reading.price?.billing ?? []), ...cache.regimes].map((r) => r.when);
  const choices: EntryFrame["choices"] = CHOICES.flatMap((key): EntryFrame["choices"] => {
    if (key === "batch") {
      const t = ws.some((w) => w.batch === true), f = ws.some((w) => w.batch === false);
      if (!t && !f) return [];
      const values = t ? (f || ws.some((w) => w.batch === undefined) ? [false, true] : [true]) : [false];
      return [{ key, values, initial: values.includes(false) ? false : null }];
    }
    const values = [...new Set(ws.flatMap((w) => typeof w[key] === "string" ? [w[key]] : []))];
    if (!values.length) return [];
    const pref = key === "service_tier" ? "standard" : key === "region" ? "global" : null;
    if (pref && values.includes(pref)) values.unshift(...values.splice(values.indexOf(pref), 1));
    return [{ key, values, initial: pref && values.includes(pref) ? pref : null }];
  });
  const ids = profileOrder(cache);
  return {
    choices,
    cache: cache.support,
    through: [...new Set(ids.flatMap((id) => Object.keys(cache.profiles[id]!.through ?? {})))].sort(),
    profiles: ids.map((id) => {
      const p = cache.profiles[id]!;
      return {
        id,
        measured_s: p.rely_on_s ?? null,
        documented_s: p.retention_s ?? null,
        source: p.source ?? UNK,
        requestable: cache.support !== "no" && !!regimeOf(recApi, cache, id, {}),
      };
    }),
  };
}

/** Apply an entry's `frame()` defaults and report any user-chosen values not named by this entry. */
export function resolveChosen(ef: EntryFrame, chosen: Chosen): { chosen: Chosen; unused: (keyof Chosen)[] } {
  const out: Record<string, string | boolean> = {}, unused: (keyof Chosen)[] = [];
  for (const k of CHOICES) {
    const v = chosen[k], sp = ef.choices.find((c) => c.key === k);
    if (v !== undefined && sp?.values.includes(v)) out[k] = v;
    else { if (v !== undefined) unused.push(k); if (sp && sp.initial !== null) out[k] = sp.initial; }
  }
  return { chosen: out as Chosen, unused };
}

function diag<T, U>(tbl: readonly Rule<T>[], i: number, f: SelectionFacts, proj: (v: T) => U | null): Diag {
  for (; i < tbl.length; i++) {
    const { when, value } = tbl[i]!, r = match(when, f);
    if (r === false) continue;
    if (r === true) return value === null ? "n" : proj(value) === null ? "m" : `v:${structuralKey(proj(value))}`;
    const k = FACT_KEYS.find((x) => f[x] === undefined && testsFact(when, x))!;
    const outs = [...representatives(k, tbl.slice(i).map((x) => x.when))].map((rep) => diag(tbl, i, { ...f, [k]: rep }, proj));
    const ks = new Set<Fact>(outs.flatMap((o) => o instanceof Set ? [...o] : []));
    const sigs = new Set(outs.map((o) => o instanceof Set ? `f:${[...o].sort()}` : o));
    if (sigs.size === 1 && !ks.size) return outs[0]!;
    if (sigs.size > 1) ks.add(k);
    return ks.size ? ks : "m";
  }
  return "n";
}

function resolverOf(rates: readonly Rule<TextCard | null>[], sf: Record<string, unknown>, at: string, genAt: string, pid: string | null) {
  const ts = [...new Set(rates.flatMap((r) => r.when.context_tokens_gt === undefined ? [] : [r.when.context_tokens_gt]))];
  const memo = new Map<number, Bracket>(), early = instantKey(at) < instantKey(genAt);
  return (n: number): Bracket => {
    const bi = ts.filter((t) => n > t).length, hit = memo.get(bi);
    if (hit) return hit;
    const rf = { ...sf, input_tokens: n, at }, nf = normalizeFacts(rf);
    const sl: Slot[] = METERS.map((mt) => {
      if (mt === "cache_write" && !pid) return [null, null, null];
      if (early) return [null, null, "n"];
      const pr = (c: TextCard | null) => c ? (mt === "cache_write" ? writePrice(c, pid) : c[mt]) : null;
      const v = price(rates, rf, genAt, pr);
      return v !== null ? [v, scaled(v), null] : [null, null, diag(rates, 0, nf, pr)];
    });
    const hits: Predicate[] = [];
    for (const row of rates) {
      const r = match(row.when, nf);
      if (r !== false) { hits.push(row.when); if (r === true) break; }
    }
    const when = hits.length ? Object.fromEntries(Object.entries(hits[0]!).filter(([k, v]) =>
      v !== undefined && hits.every((w) => structuralKey((w as Record<string, unknown>)[k]) === structuralKey(v)),
    )) : {};
    const b: Bracket = [structuralKey([when, ...sl.map((x) => x[0])]), when, sl, () => early ? "n" : diag(rates, 0, nf, (c) => c ? 1 : null), early];
    memo.set(bi, b);
    return b;
  };
}

function slotUnk([r, s, d]: Slot, j: number, pid: string | null, early: boolean, add: ReturnType<typeof bag<UnknownCode>>["add"]): void {
  if (s !== null) return;
  const mf = `text.${METERS[j]!}`;
  if (early) add("no_rate_for_request", "at");
  else if (r !== null) add("unreadable_data", mf);
  else if (!d || d === "n") add("no_rate_for_request", TEXT_F);
  else if (d instanceof Set) FACT_KEYS.forEach((f) => { if (d.has(f)) add("fact_needed", f); });
  else add(meterCode(j), mf, j === 3 ? pid : null);
}

const inAt = (w: Workload, i: number) => w.growth === "fixed" ? w.prompt + w.fresh : w.prompt + i * (w.fresh + w.output) + w.fresh;
const tokAt = (w: Workload, i: number, m: 0 | 1 | 2): readonly [number, number, number, number] =>
  !m ? [inAt(w, i), w.output, 0, 0]
    : w.growth === "fixed" ? (m === 1 ? [w.fresh, w.output, 0, w.prompt] : [w.fresh, w.output, w.prompt, 0])
      : m === 1 ? [0, w.output, 0, inAt(w, i)] : [0, w.output, inAt(w, i - 1), w.fresh + w.output];

function buildMap(rows: readonly MapRow[]): Span[] {
  const pts = new Set([0, MAP_HORIZON_S]);
  for (const [, k, L, I, inter, noP, base, , , ping] of rows) {
    if (!inter || base === null) continue;
    if (k === 1 && L > 0 && L < MAP_HORIZON_S) pts.add(L);
    else if (k === 2 && I && !noP) {
      if (ping === null) { if (I < MAP_HORIZON_S) pts.add(I); }
      else if (ping > 0n) for (let t = I; t < MAP_HORIZON_S; t += I) pts.add(t);
    }
  }
  const xs = [...pts].sort((a, b) => a - b), out: Span[] = [];
  const hasNone = rows.some((r) => !r[1] && r[6] !== null);
  for (let i = 0; i + 1 < xs.length; i++) {
    const from_s = xs[i]!, to_s = xs[i + 1]!;
    let min: bigint | null = null, best: StrategyId[] = [];
    for (const [id, k, L, I, inter, noP, base, hit, miss, ping] of rows) {
      // A 0 s lifetime never produces a cache hit at any gap and cannot beat no cache.
      if (hasNone && k && !L) continue;
      const n = k === 2 && I && !noP ? pingsInGap(to_s, I) : 0;
      const c = base === null ? null : !k || !inter ? base
        : k === 1 ? addO(base, L > 0 && to_s <= L ? hit : miss)
          : hit === null || !I ? null : !n ? base + hit : ping === null ? null : base + hit + BigInt(n) * ping;
      if (c === null) continue;
      if (min === null || c < min) { min = c; best = [id]; } else if (c === min) best.push(id);
    }
    const total = min === null ? null : usd(min), p = out.at(-1);
    if (p && p.total === total && `${p.best}` === `${best}`) p.to_s = to_s; else out.push({ from_s, to_s, best, total });
  }
  return out;
}

/** Build an unreadable_data evaluation. */
export function unreadableEvaluation(ref = { provider: "", model: "" }, field: string | null = null, text: string | null = null): Evaluation {
  const n: Note<UnknownCode> = { code: "unreadable_data", field, text };
  return {
    model: CALC_MODEL, entry: ref, billing: null, reference: null,
    strategies: [{ id: "none", profile: null, state: UNK, total: null, parts: null, counts: null, unknown: [n], caveats: [], lifetime: null, facts: {}, cards: [] }],
    best: [], unpriced: ["none"], map: [], closed: { why: null, profiles: [], pairs: [] }, caveats: [], unknown: [n],
  };
}

/** Validate a `/api/v3/readings/{provider}` envelope (`contract_version === 3`) and evaluate one model from it. */
export function evaluateResponse(env: unknown, scenario: Scenario, expected: { provider: string; model: string }): Evaluation {
  checkScenario(scenario);
  if (!isO(env) || !isO(env.meta) || !isO(env.data)) return unreadableEvaluation(expected, "envelope");
  if (env.meta.contract_version !== 3) return unreadableEvaluation(expected, "meta.contract_version", String(env.meta.contract_version));
  if (!isInstant(env.meta.generated_at)) return unreadableEvaluation(expected, "meta.generated_at");
  if (env.data.provider !== expected.provider || !Array.isArray(env.data.readings)) return unreadableEvaluation(expected, "data", "mismatch");
  const found = (env.data.readings as unknown[]).find((r) => isO(r) && r.model === expected.model && r.listing_only !== true);
  if (!found) return unreadableEvaluation(expected, "data", "mismatch");
  return evaluate(expected.provider, found as unknown as ReadingJSON, env.meta.generated_at, scenario);
}

/** Evaluate all strategies, exact break-even gap map, and closed forms for one v3 reading and scenario. */
export function evaluate(provider: string, reading: ReadingJSON, generatedAt: string, scenario: Scenario): Evaluation {
  checkScenario(scenario);
  const ref = { provider: isS(provider) ? provider : "", model: isO(reading) && isS(reading.model) ? reading.model : "" };
  const bad = isInstant(generatedAt) ? badReading(provider, reading) : "meta.generated_at";
  if (bad) return unreadableEvaluation(ref, bad);

  const { workload: w, chosen, basis, through, at } = scenario;
  const { prompt: P, fresh: U, output: O, turns: T, burst: B, gap_s: G, within_s: g, growth } = w;
  const fixed = growth === "fixed", isDoc = basis === DOC;
  const cache = expandCache(reading.cache);
  const recApi = reading.apis?.[0] ?? null;
  const rates = reading.price?.text ?? [];
  const billingTable = reading.price?.billing ?? [];
  const conditions = reading.price?.conditions ?? [];
  const noText = !rates.length;
  const cf = Object.fromEntries(CHOICES.flatMap((k) => chosen[k] !== undefined ? [[k, chosen[k]]] : []));
  const eCav = bag<CaveatCode>(), eUnk = bag<UnknownCode>();

  conditions.forEach((s) => eCav.add("price_conditions", "price.conditions", s));

  const billing = select(billingTable, cf);
  if (billing === "included") eCav.add("included_in_plan", "price.billing", SUBSCRIPTION_DISCLAIMER);
  else if (!billing && billingTable.length) {
    const bd = diag(billingTable, 0, normalizeFacts(cf), (v) => v);
    if (bd instanceof Set && bd.has("billing_mode")) eCav.add("billing_mode_needed", "billing_mode");
  }
  const reference = reading.price?.reference?.status === KNOWN ? reading.price.reference.ref : null;
  if (noText) eUnk.add("no_text_rates", TEXT_F);

  const pIds = cache.support !== "no" ? profileOrder(cache) : [];
  if (cache.support !== "no" && !pIds.length) eUnk.add("no_cache_profile", "cache.profiles");

  const base = { ...(recApi ? { api: recApi } : {}), ...cf };
  const noTok = fixed ? !P : !P && !U && !O;
  const pMeta = pIds.map((id) => {
    const pr = cache.profiles[id]!;
    const rely = pr.rely_on_s ?? null;
    const docS = pr.retention_s ?? null;
    const src = pr.source ?? null;
    const dt = pr.date ?? null;
    const thr = pr.through ?? {};
    const reg = regimeOf(recApi, cache, id, cf, at);
    const via = !isDoc && through !== null && Object.hasOwn(thr, through);
    const sec = isDoc ? docS : via ? thr[through]!.rely_on_s : rely;
    const life: Lifetime | null = sec === null ? null : {
      seconds: sec,
      basis,
      source: isDoc ? DOC : src ?? UNK,
      date: isDoc ? null : dt,
      through: via ? through : null,
      ping_every_s: pingInterval(sec),
    };
    const pc = bag<CaveatCode>();
    const both = (c: CaveatCode, t: string | null = null) => { pc.add(c, id, t); eCav.add(c, id, t); };
    if (life) {
      if (!isDoc && !via && src !== MEAS) pc.add("lifetime_not_measured", id, src);
      if (via && through) pc.add("through_client", id, through);
      if (!sec) pc.add("lifetime_zero", id);
    }
    if (src === MEAS && rely !== null && docS !== null && rely < docS) both("measured_below_documented", dt);
    if (reg?.imp) both("implicit_cache");
    if (noTok) pc.add("nothing_to_cache", "prompt");
    const facts: Record<string, unknown> = { ...(reg ? reg.facts : base), at };
    return { id, reg, life, cavs: pc.list, facts, res: resolverOf(rates, facts, at, generatedAt, id) };
  });

  const hasInter = T > B, isInter = (i: number) => i > 0 && i % B === 0;
  const noneFacts = { ...base, at }, noneRes = resolverOf(rates, noneFacts, at, generatedAt, null);
  const strategies: StrategyResult[] = [], mapRows: MapRow[] = [], totals = new Map<StrategyId, bigint>();

  const score = (b: Bracket, cnt: readonly [number, number, number, number], pid: string | null, unk?: ReturnType<typeof bag<UnknownCode>>["add"], cav?: ReturnType<typeof bag<CaveatCode>>["add"]) => {
    const [, , sl, getCd, early] = b;
    if (cnt.every((x) => !x)) {
      const cd = getCd();
      if (early || cd === "n") { unk?.("no_rate_for_request", early ? "at" : TEXT_F); return null; }
      if (cd instanceof Set) { FACT_KEYS.forEach((f) => { if (cd.has(f)) unk?.("fact_needed", f); }); return null; }
      return [0n, 0n, 0n, 0n];
    }
    let ok = true;
    const out = [0n, 0n, 0n, 0n];
    for (let j = 0; j < 4; j++) if (cnt[j]) {
      const v = sl[j]![1];
      if (v === null) { if (unk) slotUnk(sl[j]!, j, pid, early, unk); ok = false; }
      else { if (!v) cav?.("zero_price", `text.${METERS[j]!}`); out[j] = BigInt(cnt[j]!) * v; }
    }
    if (!ok) return null;
    // A positive cache_write strictly below input is typically a storage surcharge excluding base input tokens
    // or an unscaled tier rate, not a total per-write price: withhold honestly rather than billing below input.
    if (cnt[3] && sl[0]![1] !== null && sl[3]![1] !== null && sl[3]![1] > 0n && sl[3]![1] < sl[0]![1]) {
      unk?.("cache_write_below_input", "text.cache_write", pid);
      if (pid) cav?.("write_below_input", pid);
      return null;
    }
    if (cav && pid && sl[0]![1] !== null) {
      if (cnt[3] && sl[3]![1] !== null && sl[3]![1] < sl[0]![1]) cav("write_below_input", pid);
      if (sl[2]![1] !== null && sl[2]![1] >= sl[0]![1]) cav("read_not_below_input", pid);
    }
    return out;
  };
  const sum = (xs: readonly bigint[] | null) => xs ? xs[0]! + xs[1]! + xs[2]! + xs[3]! : null;
  const pCntOf = (cp: number): readonly [number, number, number, number] => [PING.extra_input_tokens, PING.output_tokens, cp, 0];

  const run = (k: 0 | 1 | 2, pm: (typeof pMeta)[number] | null): void => {
    const pid = pm?.id ?? null, id: StrategyId = !k ? "none" : `${k === 1 ? "cache" : "keepwarm"}:${pid!}`;
    const facts = pm ? pm.facts : noneFacts, res = pm ? pm.res : noneRes, life = pm?.life ?? null;
    const unk = bag<UnknownCode>(), cav = bag<CaveatCode>();
    const stop = (state: "unknown" | "not_applicable") =>
      void strategies.push({ id, profile: pid, state, total: null, parts: null, counts: null, unknown: unk.list, caveats: cav.list, lifetime: life, facts, cards: [] });

    const nf = normalizeFacts(facts); delete nf.at;
    if (rates.some((r) => (r.when.utc_window || r.when.date_range) && match(r.when, nf) !== false)) {
      cav.add("time_dependent_rates", "at", at); eCav.add("time_dependent_rates", "at", at);
    }
    if (!k && pMeta.some((p) => p.reg?.imp)) cav.add("implicit_cache");
    pm?.cavs.forEach((n) => cav.add(n.code, n.field, n.text));

    if (pm && !pm.reg) { if (noText) unk.add("no_text_rates", TEXT_F); unk.add("profile_not_requestable", pid); return stop(UNK); }
    const L = life?.seconds ?? 0, I = life?.ping_every_s ?? null;
    if (k === 2 && life && I === null) {
      unk.add("keepwarm_interval_too_short", pid, L ? `lifetime ${L} s is below 40 s` : "lifetime is 0 s");
      return stop("not_applicable");
    }
    if (noText) unk.add("no_text_rates", TEXT_F);
    if (pm && !life) {
      unk.add(isDoc ? "no_documented_lifetime" : "lifetime_unknown", pid);
      if (!noText) {
        score(res(inAt(w, 0)), tokAt(w, 0, 1), pid, unk.add, cav.add);
        if (T > 1) {
          score(res(inAt(w, 1)), tokAt(w, 1, 2), pid, unk.add, cav.add);
          const cp = fixed ? P : inAt(w, 0);
          if (k === 2 && cp > 0) score(res(cp), pCntOf(cp), pid, unk.add, cav.add);
        }
      }
    }
    if (unk.list.length) return stop(UNK);

    const cards = new Map<string, CardUse>(), sums = [0n, 0n, 0n, 0n, 0n];
    const use = ([key, when, sl]: Bracket, t: number, p: number) => {
      const ex = cards.get(key);
      if (ex) { ex.turns += t; ex.pings += p; }
      else cards.set(key, { when, input: sl[0]![0], output: sl[1]![0], cache_read: sl[2]![0], cache_write: sl[3]![0], turns: t, pings: p });
    };
    let misses = 0, hits = 0, pings = 0, elapsed = 0, refresh = false, ok = true, noP = true;
    let mBase: bigint | null = 0n, mHit: bigint | null = 0n, mMiss: bigint | null = 0n, mPing: bigint | null = 0n;

    for (let i = 0; i < T; i++) {
      const inter = isInter(i), gap = i ? (inter ? G : g) : 0;
      const mode: 0 | 1 | 2 = !k ? 0 : !i ? 1 : k === 2 || (L > 0 && gap <= L) ? 2 : 1;
      const b = res(inAt(w, i)), ps = score(b, tokAt(w, i, mode), pid, unk.add, cav.add), ct = sum(ps);
      if (!ps) ok = false; else { ps.forEach((v, j) => { sums[j]! += v; }); use(b, 1, 0); }
      if (mode === 2) { hits++; elapsed += gap; if (elapsed > L) refresh = true; } else if (mode === 1) { misses++; elapsed = 0; }
      let wp: bigint | null = 0n;
      if (k === 2 && i > 0) {
        const cp = fixed ? P : inAt(w, i - 1), pc = pCntOf(cp), np = cp > 0 ? pingsInGap(gap, I!) : 0;
        if (np > 0) {
          refresh = true; pings += np;
          const pb = res(cp), one = sum(score(pb, pc, pid, unk.add, cav.add));
          if (one === null) { ok = false; wp = null; } else { wp = BigInt(np) * one; sums[4]! += wp; use(pb, 0, np); }
        }
        if (inter && cp > 0) { noP = false; mPing = addO(mPing, sum(score(res(cp), pc, null))); }
      }
      if (k) {
        if (!inter) mBase = addO(addO(mBase, ct), wp);
        else if (k === 2) mHit = addO(mHit, ct);
        else { mHit = addO(mHit, L > 0 ? sum(score(b, tokAt(w, i, 2), null)) : null); mMiss = addO(mMiss, sum(score(b, tokAt(w, i, 1), null))); }
      }
    }
    if (k === 1 && mBase !== null && (!hasInter || mHit !== null || mMiss !== null)) mapRows.push([id, 1, L, null, hasInter, true, mBase, mHit, mMiss, 0n]);
    else if (k === 2 && mBase !== null && (!hasInter || mHit !== null)) mapRows.push([id, 2, L, I, hasInter, noP, mBase, mHit, null, mPing]);
    if (!ok) return stop(UNK);
    if (refresh) cav.add("assumes_refresh_on_read", pid);
    const cardList = [...cards.values()];
    if (cardList.length > 1) cav.add("tier_crossed", "input_tokens");
    const total = sums[0]! + sums[1]! + sums[2]! + sums[3]! + sums[4]!;
    totals.set(id, total);
    if (!k) mapRows.push([id, 0, 0, null, false, true, total, 0n, 0n, 0n]);
    strategies.push({
      id, profile: pid, state: KNOWN, total: usd(total),
      parts: { input: usd(sums[0]!), output: usd(sums[1]!), cache_read: usd(sums[2]!), cache_write: usd(sums[3]!), pings: usd(sums[4]!) },
      counts: { misses, hits, pings }, unknown: [], caveats: cav.list, lifetime: life, facts, cards: cardList,
    });
  };

  run(0, null);
  pMeta.forEach((p) => run(1, p));
  pMeta.forEach((p) => run(2, p));

  const zeroLife = new Set(strategies.filter((s) => s.id !== "none" && s.lifetime?.seconds === 0).map((s) => s.id));
  const hasNone = totals.has("none");
  let min: bigint | null = null, best: StrategyId[] = [];
  for (const [id, t] of totals) {
    if (hasNone && zeroLife.has(id)) continue;
    if (min === null || t < min) { min = t; best = [id]; } else if (t === min) best.push(id);
  }

  const tn = P + U;
  const why: ClosedForms["why"] = !fixed ? "append_growth" : B > 1 ? "bursts"
    : strategies.some((s) => s.cards.length > 1) || (!noText && pMeta.some((p) => {
      if (!p.reg) return false;
      const tb = p.res(tn), nt = noneRes(tn);
      return (P > 0 && U > 0 && p.life?.ping_every_s != null && tb[0] !== p.res(P)[0]) || tb[2][0]![0] !== nt[2][0]![0] || tb[2][1]![0] !== nt[2][1]![0];
    })) ? "tier_crossed" : null;

  const profiles: ClosedForms["profiles"] = [], pairs: ClosedForms["pairs"] = [];
  if (!why) {
    const pb = BigInt(P), priced: { id: string; L: number; I: number | null; r: bigint; w: bigint; out: bigint | null }[] = [];
    const code = (b: Bracket, j: number, pid: string) => { const t = bag<UnknownCode>(); slotUnk(b[2][j]!, j, pid, b[4], t.add); return t.list[0]?.code ?? meterCode(j); };
    for (const { id, reg, life, res } of pMeta) {
      if (noText || !reg) { profiles.push({ profile: id, turns_to_repay: null, pings_that_pay: null, gap_that_pays_s: null, reason: noText ? "no_text_rates" : "profile_not_requestable" }); continue; }
      const b = res(tn), [pin, pout, pr, pw] = b[2].map((x) => x[1]) as [bigint | null, bigint | null, bigint | null, bigint | null];
      const L = life?.seconds ?? null, I = life?.ping_every_s ?? null;
      const lowWrite = pin !== null && pw !== null && pw > 0n && pw < pin;
      let reason: UnknownCode | "read_not_below_input" | null = L === null ? (isDoc ? "no_documented_lifetime" : "lifetime_unknown")
        : pin === null ? code(b, 0, id) : pw === null ? code(b, 3, id) : lowWrite ? "cache_write_below_input" : pr === null ? code(b, 2, id) : null;
      let turns: string | null = null;
      if (!reason && L! > 0 && P > 0) { if (pr! >= pin!) reason = "read_not_below_input"; else turns = fractionDecimal(pw! - pr!, pin! - pr!); }
      let pings: number | null = null, gapS: number | null = null;
      if (L !== null && I === null) reason ??= "keepwarm_interval_too_short";
      else if (L !== null && I !== null && !lowWrite && P > 0 && pw !== null && pr !== null && pout !== null) {
        pings = maxLT(pb * (pw - pr), pb * pr + pout);
        if (pings && BigInt(pings + 1) * BigInt(I) <= MAX_I) gapS = (pings + 1) * I;
      } else if (L !== null && I !== null && !lowWrite && pout === null) reason ??= code(b, 1, id);
      profiles.push({ profile: id, turns_to_repay: turns, pings_that_pay: pings, gap_that_pays_s: gapS, reason });
      if (L !== null && !lowWrite && pw !== null && pr !== null) priced.push({ id, L, I, r: pr, w: pw, out: pout });
    }
    for (let i = 0; i < priced.length; i++) for (let j = i + 1; j < priced.length; j++) {
      const [s, l] = priced[i]!.L <= priced[j]!.L ? [priced[i]!, priced[j]!] : [priced[j]!, priced[i]!];
      const ok = s.L < l.L && P > 0 && s.r === l.r;
      pairs.push({
        short: s.id, long: l.id,
        turns_for_long: ok && s.w > s.r ? fractionDecimal(l.w - s.r, s.w - s.r) : null,
        keepwarm_short_pings: ok && T > 1 && s.I !== null && s.out !== null ? maxLT(pb * (l.w - s.w), BigInt(T - 1) * (pb * s.r + s.out)) : null,
      });
    }
  }

  return {
    model: CALC_MODEL, entry: ref, billing, reference, strategies, best,
    unpriced: strategies.filter((s) => s.state === UNK).map((s) => s.id),
    map: buildMap(mapRows), closed: { why, profiles, pairs }, caveats: eCav.list, unknown: eUnk.list,
  };
}
