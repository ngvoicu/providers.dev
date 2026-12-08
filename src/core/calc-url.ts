/** Strict shareable URL query-parameter parser, serializer, and presets (section 6.3). */
import { BOUNDS, REQUEST_OPTIONS, type Basis, type Chosen, type Growth, type Scenario, type Workload } from "./calc.ts";

export type PresetId = "coding" | "break" | "hourly" | "overnight";
export interface Preset { id: PresetId; label: string; workload: Workload }
export type QueryScenario = Omit<Scenario, "at">;
export interface QueryState { entries: readonly string[]; preset?: PresetId | null; scenario: QueryScenario }
export interface ParsedQuery { entries: string[]; preset: PresetId | null; scenario: QueryScenario; notices: string[] }

const wl = (prompt: number, fresh: number, output: number, turns: number, burst: number, within_s: number, gap_s: number, growth: Growth = "fixed"): Workload =>
  ({ prompt, fresh, output, turns, burst, within_s, gap_s, growth });

export const DEFAULT_WORKLOAD: Workload = wl(100_000, 2_000, 1_000, 10, 1, 60, 600);
export const DEFAULT_BASIS: Basis = "measured";
export const PRESETS: readonly Preset[] = [
  { id: "coding", label: "A coding session, a turn a minute", workload: wl(50_000, 2_000, 1_000, 40, 1, 60, 60, "append") },
  { id: "break", label: "Two bursts with a 45-minute break", workload: wl(150_000, 2_000, 1_000, 10, 5, 60, 2_700) },
  { id: "hourly", label: "A check every hour", workload: wl(100_000, 1_000, 500, 8, 1, 60, 3_600) },
  { id: "overnight", label: "An evening and the next morning", workload: wl(150_000, 2_000, 1_000, 10, 5, 120, 57_600) },
];

const PROV = /^[a-z0-9][a-z0-9.-]{0,39}$/, MOD = /^[A-Za-z0-9._:@~/-]{1,128}$/;
const INT = /^(0|[1-9][0-9]{0,7})$/, TOK = /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,63}$/;
const NUMS = [["prompt", "prompt"], ["new", "fresh"], ["out", "output"], ["turns", "turns"], ["gap", "gap_s"], ["burst", "burst"], ["within", "within_s"]] as const;
const STRS = [["tier", "service_tier", "standard"], ["region", "region", "global"], ["billing", "billing_mode", ""]] as const;
const KNOWN = new Set(["entry", "compare", "preset", "growth", "basis", "through", "option", "batch", ...NUMS.map((x) => x[0]), ...STRS.map((x) => x[0])]);
const findPreset = (id: string | null | undefined) => PRESETS.find((p) => p.id === id) ?? null;
const isOpt = (v: string) => (REQUEST_OPTIONS as readonly string[]).includes(v);

/** Strictly validate an `{provider}/{model}` entry id (section 6.3). Never trims or repairs. */
export function parseEntryId(raw: string): { provider: string; model: string } | null {
  const s = raw.indexOf("/"), provider = raw.slice(0, s), model = raw.slice(s + 1);
  return s > 0 && PROV.test(provider) && MOD.test(model) && model.split("/").every((p) => p && p !== "." && p !== "..")
    ? { provider, model } : null;
}

/** The words of a search as typed: lower case, parted at spaces and at `/`, so `openai/gpt-6.2-sol` reads as `openai gpt-6.2-sol`. */
export const searchWords = (text: string): string[] => text.toLowerCase().split(/[\s/]+/).filter(Boolean);

/** The most matches the page lists, and the most one request asks for. */
export const SEARCH_LIMIT = 50;

/** Single-word provider ids whose own entries are crowded past page 1 of `q=<id>` by resellers. */
const CROWDED_PROVIDERS = new Set([
  "anthropic", "deepseek", "google", "meta", "minimax", "moonshotai", "nan",
  "nvidia", "openai", "thinkingmachines", "xai", "xiaomi", "zai", "zhipuai",
]);

/**
 * The requests of one search. The API lists entries in the order of their provider ids, and one page of the words'
 * matches can end before the provider the reader named (`openai gpt-6.2-sol` matches every reseller of the model, by
 * its canonical id). So the first word is also asked as a provider id when another word follows (or when the lone word
 * is a provider crowded out by resellers); single model words like `claude` or `opus` send one request.
 */
export function searchPaths(text: string): string[] {
  const [first, ...rest] = searchWords(text), base = `/api/v2/entries?limit=${SEARCH_LIMIT}`;
  if (first === undefined) return [];
  const byProvider = PROV.test(first) && (rest.length > 0 || CROWDED_PROVIDERS.has(first));
  return [
    `${base}&q=${encodeURIComponent([first, ...rest].join(" "))}`,
    ...(byProvider ? [`${base}&provider=${first}${rest.length ? `&q=${encodeURIComponent(rest.join(" "))}` : ""}`] : []),
  ];
}

/**
 * The matches of a search's requests (`pages`, in the order of `searchPaths`), each entry once, the nearest to what was
 * typed first: the entry of that very id, then the entries of the provider named first, then a model at its own maker
 * (the entry its canonical id names), then the providers whose id begins as typed, then the rest. Inside each, the
 * API's order.
 */
export function rankMatches<Row extends { provider: string; model: string; canonical_id: string | null }>(text: string, pages: readonly (readonly Row[])[]): Row[] {
  const words = searchWords(text), typed = words.join("/"), seen = new Set<string>();
  const id = (row: Row) => `${row.provider}/${row.model}`;
  const rank = (row: Row) => id(row).toLowerCase() === typed ? 0 : row.provider === words[0] ? 1 : row.canonical_id === id(row) ? 2 : row.provider.startsWith(words[0] ?? " ") ? 3 : 4;
  return [...pages].reverse().flat().filter((row) => !seen.has(id(row)) && seen.add(id(row))).sort((a, b) => rank(a) - rank(b));
}

/** Build the safe same-origin `/api/v2/entries/{provider}/{model}` request path, or null if invalid. */
export function entryApiPath(id: string): string | null {
  const p = parseEntryId(id);
  return p ? `/api/v2/entries/${encodeURIComponent(p.provider)}/${p.model.split("/").map(encodeURIComponent).join("/")}` : null;
}

/** Parse and strictly validate calculator query parameters. Invalid/repeated/unknown params are refused in `notices`. */
export function parseQuery(search: string): ParsedQuery {
  const notices: string[] = [], grp = new Map<string, string[]>();
  const ref = (k: string, v: string) => notices.push(`${k}=${v}`);
  for (const [k, v] of new URLSearchParams(search[0] === "?" ? search.slice(1) : search)) {
    if (KNOWN.has(k)) (grp.get(k) ?? grp.set(k, []).get(k)!).push(v); else ref(k, v);
  }
  const one = (k: string, ok?: (v: string) => boolean): string | undefined => {
    const l = grp.get(k);
    if (!l) return;
    if (l.length > 1) { l.forEach((v) => ref(k, v)); return; }
    if (!ok || ok(l[0]!)) return l[0];
    ref(k, l[0]!);
  };

  const entries: string[] = [], e0 = one("entry", (v) => !!parseEntryId(v));
  if (e0) entries.push(e0);
  let cmp = 0;
  for (const v of grp.get("compare") ?? []) {
    if (cmp < 2 && parseEntryId(v) && !entries.includes(v)) { entries.push(v); cmp++; } else ref("compare", v);
  }
  const found = findPreset(one("preset", (v) => !!findPreset(v)));
  const base = found?.workload ?? DEFAULT_WORKLOAD, workload: Workload = { ...base };
  let hadBurst = false;
  for (const [p, f] of NUMS) {
    const [lo, hi] = BOUNDS[f], raw = one(p, (v) => INT.test(v) && +v >= lo && +v <= hi);
    if (raw !== undefined) { workload[f] = +raw; if (p === "burst") hadBurst = true; }
  }
  if (workload.burst > workload.turns) {
    ref("burst", String(workload.burst));
    workload.burst = hadBurst && base.burst <= workload.turns ? base.burst : 1;
  }
  const g = one("growth", (v) => v === "fixed" || v === "append");
  if (g) workload.growth = g as Growth;
  const basis = (one("basis", (v) => v === "measured" || v === "documented") ?? DEFAULT_BASIS) as Basis;
  const through = one("through", (v) => TOK.test(v)) ?? null;
  const chosen: Chosen = {};
  for (const [p, k] of STRS) { const v = one(p, (x) => TOK.test(x)); if (v) chosen[k] = v; }
  const opt = one("option", isOpt);
  if (opt) chosen.request_option = opt;
  const ba = one("batch", (v) => v === "1" || v === "0");
  if (ba) chosen.batch = ba === "1";

  return { entries, preset: found?.id ?? null, scenario: { workload, chosen, basis, through }, notices };
}

/** Serialize calculator state into canonical query parameters (no leading `?`, defaults omitted, fixed order). */
export function toQuery(state: QueryState): string {
  const out = new URLSearchParams(), ids: string[] = [];
  for (const id of state.entries) if (ids.length < 3 && !ids.includes(id) && parseEntryId(id)) ids.push(id);
  ids.forEach((id, i) => out.append(i ? "compare" : "entry", id));
  const found = findPreset(state.preset);
  if (found) out.set("preset", found.id);
  const base = found?.workload ?? DEFAULT_WORKLOAD, { workload: w, chosen: c, basis, through } = state.scenario;
  for (const [p, f] of NUMS) if (w[f] !== base[f]) out.set(p, String(w[f]));
  if (w.growth !== base.growth) out.set("growth", w.growth);
  if (basis !== DEFAULT_BASIS) out.set("basis", basis);
  if (through && TOK.test(through)) out.set("through", through);
  for (const [p, k, def] of STRS) { const v = c[k]; if (v && v !== def && TOK.test(v)) out.set(p, v); }
  if (c.request_option && isOpt(c.request_option)) out.set("option", c.request_option);
  if (c.batch === true) out.set("batch", "1");
  return out.toString();
}
