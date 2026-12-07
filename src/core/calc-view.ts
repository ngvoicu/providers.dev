/** Pure HTML renderers for calculator results and search matches. Every external string passes escapeHtml. */
import type { CaveatCode, Evaluation, Lifetime, Note, StrategyId, StrategyResult, UnknownCode, Workload } from "./calc.ts";
import { parseUsd, shown, subtractUsd } from "./calc-decimal.ts";
import { duration, entryHref, escapeHtml, exact } from "./format.ts";
import type { SummaryJSON } from "./v2/contract.ts";

const e = escapeHtml, NA = "not applicable", UK = "unknown", enc = encodeURIComponent;
const SUB = "Estimated at API twin rate; included plan usage has no per-token fee.";
const WORDS: Partial<Record<UnknownCode | CaveatCode, string>> = {
  profile_not_requestable: "no request setting gives this lifetime",
  keepwarm_interval_too_short: "ping interval under 30 s",
  zero_price: "published as 0",
  assumes_refresh_on_read: "assumes read restarts TTL",
  lifetime_zero: "measured 0 s",
};
const say = (c: UnknownCode | CaveatCode) => WORDS[c] ?? c.replaceAll("_", " ");
const TAG_SKIP = new Set<CaveatCode>(["measured_below_documented", "documented_contradicted", "source_conflict", "time_dependent_rates"]);

export interface EvaluatedEntry {
  evaluation: Evaluation; alternate?: Evaluation | null; name?: string;
  cacheSupport?: "yes" | "no" | "unknown"; status?: string | null;
  documentedLifetimes?: Readonly<Record<string, { rely_on_s: number | null; documented_s: number | null; date: string | null }>>;
  minTokens?: number | null; unusedSettings?: readonly string[];
}
export interface ResultsViewState {
  basis: "measured" | "documented"; at: string; workload?: Pick<Workload, "prompt">;
  notices?: readonly string[]; queryHint?: string; stale?: boolean;
}

const idOf = ({ entry: { provider, model } }: Evaluation) => `${provider}/${model}`;
const sLabel = (id: StrategyId) => id === "none" ? "No cache (none)" : `${id[0] === "c" ? "Cache" : "Keep warm"} (${id.slice(id.indexOf(":") + 1)})`;
const tHead = (b: Evaluation["billing"]) => b === "included" ? "API-equivalent estimate" : b === "per_use" ? "Cost estimate" : "Estimate";
const usdEl = (v: string) => `<span title="$${e(v)}">${e(shown(v))}</span>`;
const badge = (t: string) => ` <span class="badge">${e(t)}</span>`;
const pEl = (c: string, h: string) => `<p class="${c}">${h}</p>`;
const ul = (xs: string[], c = "") => `<ul${c ? ` class="${c}"` : ""}>${xs.map((x) => `<li>${x}</li>`).join("")}</ul>`;

/** Build an accessible table inside `.scroll`; column names ending in `#` right-align as `.num`. */
function tbl(cap: string, cols: readonly string[], rows: readonly (readonly [string, readonly string[]])[]): string {
  const num = cols.slice(1).map((c) => c.endsWith("#"));
  const head = cols.map((c) => `<th scope="col"${c.endsWith("#") ? ' class="num"' : ""}>${e(c.replace(/#$/, ""))}</th>`).join("");
  const body = rows.map(([rh, cs]) => `<tr><th scope="row">${rh}</th>${cs.map((v, i) => `<td${num[i] ? ' class="num"' : ""}>${v}</td>`).join("")}</tr>`).join("");
  return `<div class="scroll"><table><caption>${e(cap)}</caption><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

const unkText = ({ code, field, text }: Note<UnknownCode>) =>
  code === "fact_needed" && field ? `choose ${field}`
    : code === "rate_withheld" && field ? `${field} withheld${text ? ` (${text})` : ""}`
      : code === "cache_write_price_unknown" && text ? `no write price for ${text}`
        : code === "keepwarm_interval_too_short" && text ? `${say(code)} (${text})`
          : code === "unreadable_data" && field ? `${say(code)} (${field})` : say(code);

const lifeText = (l: Lifetime | null) => !l ? UK : `${duration(l.seconds)} (${
  l.basis === "documented" ? "documented" : l.through ? `through ${l.through}`
    : l.source === "measured" ? (l.date ? `measured, ${l.date}` : "measured") : `not measured: as stated by ${l.source}`
})`;

const stateCell = (s: StrategyResult) =>
  s.state === "known" && s.total !== null ? usdEl(s.total) : `${s.state === "not_applicable" ? NA : UK} (${e(s.unknown.map(unkText).join("; "))})`;

function delta(s: StrategyResult, none?: StrategyResult): string {
  if (s.id === "none") return "baseline";
  if (s.state === "not_applicable") return NA;
  const d = s.state === "known" && s.total && none?.state === "known" && none.total ? subtractUsd(s.total, none.total) : null;
  const v = d ? parseUsd(d) : null;
  if (d === null || v === null) return UK;
  return !v ? `<span title="$0">same ($0)</span>` : `<span title="${e(v > 0n ? `+$${d}` : `-$${d.slice(1)}`)}">${e((v > 0n ? "+" : "") + shown(d))}</span>`;
}

function entryBlock(it: EvaluatedEntry, st: ResultsViewState): string {
  const ev = it.evaluation, { strategies, best, unpriced, caveats, closed } = ev, id = idOf(ev), hd = tHead(ev.billing);
  const out = [`<article><h3><a href="${e(entryHref(id))}">${e(it.name && it.name !== id ? `${it.name} (${id})` : id)}</a>${it.status ? badge(it.status) : ""}${it.cacheSupport === "no" ? badge("does not cache") : ""}</h3>`];
  if (it.unusedSettings?.length) out.push(pEl("hint", `Not used for ${e(id)}: ${e(it.unusedSettings.join(", "))}.`));
  if (ev.billing === "included") out.push(pEl("note", `${e(SUB)}${ev.reference ? ` Rates of <a href="${e(entryHref(ev.reference))}">${e(ev.reference)}</a>.` : ""}`));
  else if (caveats.some((c) => c.code === "billing_mode_needed")) out.push(pEl("note", "Choose a billing mode."));

  const aff = new Set<string>();
  for (const c of caveats) {
    if (c.code !== "measured_below_documented" || !c.field) continue;
    aff.add(c.field);
    const m = it.documentedLifetimes?.[c.field];
    if (m?.rely_on_s != null && m.documented_s != null) {
      out.push(pEl("note", `Measured ${e(duration(m.rely_on_s))}${e(m.date ? ` on ${m.date}` : "")}; the documentation says ${e(duration(m.documented_s))}. Totals use the ${e(st.basis)} value.`));
    }
  }
  if (it.minTokens != null && st.workload && st.workload.prompt < it.minTokens) out.push(pEl("hint", `Min cacheable prompt: ${e(exact(it.minTokens))} tokens.`));
  if (caveats.some((c) => c.code === "time_dependent_rates")) out.push(pEl("hint", `Rates as of ${e(st.at)} UTC.`));

  const kn = strategies.filter((s) => s.state === "known").length, up = unpriced.length, ws = best.map(sLabel).join(" / ");
  out.push(`<p><strong>${e(!best.length ? `No strategy priced${up ? `; ${exact(up)} ${UK}` : ""}.` : up ? `Cheapest of ${exact(kn)} priced: ${ws}; ${exact(up)} could not be priced.` : `${best.length > 1 ? "Tied for cheapest" : "Cheapest"}: ${ws}.`)}</strong></p>`);

  const altOn = Boolean(it.alternate && aff.size), altList = it.alternate?.strategies ?? [];
  const none = strategies.find((s) => s.id === "none");
  const cols = ["Strategy", "Lifetime", `${hd}#`, ...(altOn ? [`${st.basis === "measured" ? "Documented" : "Measured"} basis#`] : []), "vs none#", "Misses#", "Hits#", "Pings#", "Notes"];
  out.push(tbl(`Strategies for ${id}`, cols, strategies.map((s) => {
    const fb = s.state === "not_applicable" ? NA : UK, cn = s.counts;
    const altS = altOn && s.profile && aff.has(s.profile) ? altList.find((x) => x.id === s.id) : undefined;
    const alt = !altOn ? [] : [s.profile && aff.has(s.profile) ? (altS ? stateCell(altS) : UK) : "same basis"];
    const notes = [...new Set(s.caveats.flatMap((c) => c.code === "lifetime_not_measured" ? [c.text ? `stated by ${c.text}` : "not measured"] : c.code === "through_client" ? (c.text ? [`client: ${c.text}`] : []) : TAG_SKIP.has(c.code) ? [] : [say(c.code)]))].join("; ");
    return [
      e(sLabel(s.id)) + (best.includes(s.id) ? badge(best.length > 1 ? "tied cheapest" : "cheapest") : ""),
      [e(s.id === "none" ? NA : lifeText(s.lifetime)), stateCell(s), ...alt, delta(s, none), e(cn ? exact(cn.misses) : fb), e(cn ? exact(cn.hits) : fb), e(cn ? (s.id[0] === "k" && !cn.pings ? "0 (no ping needed)" : exact(cn.pings)) : fb), e(notes)],
    ];
  })));

  if (ev.map.length) {
    const gs: [number, number, StrategyId[], string | null, string | null][] = [];
    for (const s of ev.map) {
      const p = gs.at(-1);
      if (p && `${p[2]}` === `${s.best}`) { p[1] = s.to_s; if (s.total !== null) { p[3] ??= s.total; p[4] = s.total; } }
      else gs.push([s.from_s, s.to_s, [...s.best], s.total, s.total]);
    }
    out.push(tbl(`Break-even gaps${up ? ` (${exact(up)} unpriced)` : ""}`, ["Idle gap", "Cheapest", `${hd}#`], gs.map(([f, t, b, lo, hi]) => [
      e(`from ${duration(f)} to ${duration(t)}`),
      [e(b.length ? b.map(sLabel).join(" / ") : UK), lo === null ? UK : lo === hi ? usdEl(lo) : `<span title="$${e(lo)} to $${e(hi!)}">${e(shown(lo))} to ${e(shown(hi!))}</span>`],
    ])));
  }

  if (closed.why) out.push(pEl("hint", `Closed forms omitted (${e(closed.why.replace("_", " "))}).`));
  else {
    const li = [
      ...closed.profiles.flatMap((p) => {
        const b = [
          ...(p.turns_to_repay !== null ? [`repays > ${p.turns_to_repay} turns`] : p.reason ? [`repays: ${UK} (${say(p.reason)})`] : []),
          ...(p.pings_that_pay !== null ? [`keep-warm <= ${exact(p.pings_that_pay)} pings/gap${p.gap_that_pays_s !== null ? ` (${duration(p.gap_that_pays_s)})` : ""}`] : []),
        ];
        return b.length ? [`<strong>${e(p.profile)}:</strong> ${e(b.join("; "))}`] : [];
      }),
      ...closed.pairs.flatMap((p) => {
        const b = [...(p.turns_for_long !== null ? [`${p.long} > ${p.turns_for_long} turns`] : []), ...(p.keepwarm_short_pings !== null ? [`keep-warm ${p.short} <= ${exact(p.keepwarm_short_pings)} pings/gap`] : [])];
        return b.length ? [`<strong>${e(p.short)} vs ${e(p.long)}:</strong> ${e(b.join("; "))}`] : [];
      }),
    ];
    if (li.length) out.push(ul(li, "hint"));
  }

  const cRows: [string, string[]][] = [], miss = new Set<string>(), seen = new Set<string>();
  const rt = (v: number | null) => v === null ? UK : `$${v}`;
  for (const s of strategies) for (const c of s.cards) {
    if (s.profile && c.cache_read === null) miss.add(`${s.id}: cache_read price is not published (not used in this session)`);
    const wt = Object.entries(c.when).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${v && typeof v === "object" ? JSON.stringify(v) : String(v)}`).join(", ") || "default";
    const sig = `${s.id}|${wt}|${c.input}|${c.output}|${c.cache_read}|${c.cache_write}`;
    if (!seen.has(sig)) {
      seen.add(sig);
      cRows.push([e(sLabel(s.id)), [e(wt), e(rt(c.input)), e(rt(c.output)), e(rt(c.cache_read)), e(s.profile ? rt(c.cache_write) : NA), e(exact(c.turns)), e(exact(c.pings))]]);
    }
  }
  if (cRows.length) out.push(tbl("Rates ($/1M tokens)", ["Strategy", "When", "In#", "Out#", "Read#", "Write#", "Turns#", "Pings#"], cRows));

  const unks = [...ev.unknown.map((u) => e(unkText(u))), ...strategies.filter((s) => s.state === "unknown").map((s) => `<strong>${e(sLabel(s.id))}:</strong> ${e(s.unknown.map(unkText).join("; "))}`), ...[...miss].map(e)];
  if (unks.length) out.push(`<h4>Unknown or missing</h4>${ul(unks)}`);
  const conds = caveats.flatMap((c) => c.code === "price_conditions" && c.text ? [e(c.text)] : []);
  if (conds.length) out.push(`<h4>Published price conditions</h4>${ul(conds)}`);
  const confs = caveats.flatMap((c) => c.code === "source_conflict" && c.field ? [c.field] : []);
  if (confs.length) out.push(pEl("hint", `Source conflicts: ${e(confs.join(", "))}.`));

  return [...out, pEl("muted", `Sources: <code>${e(`/api/v2/entries/${enc(ev.entry.provider)}/${ev.entry.model.split("/").map(enc).join("/")}`)}</code> · <code>${e(`/api/v2/entries?q=${enc(st.queryHint || ev.entry.model)}&limit=20`)}</code>`), "</article>"].join("");
}

/** Render calculator results HTML for 0 to 3 evaluated entries. Every external value is escaped via escapeHtml. */
export function resultsHtml(evaluations: readonly EvaluatedEntry[], state: ResultsViewState): string {
  const out = [
    ...(state.notices?.length ? [pEl("hint", `Not used: ${e(state.notices.join(", "))}`)] : []),
    ...(state.stale ? [pEl("hint", "Shown for the previous valid values.")] : []),
  ];
  if (!evaluations.length) return [...out, pEl("muted", "Choose an entry to estimate totals from published rates.")].join("");
  if (evaluations.length > 1) {
    const sids = [...new Set(evaluations.flatMap((it) => it.evaluation.strategies.map((s) => s.id)))];
    out.push(tbl("Side-by-side comparison", ["Strategy", ...evaluations.map((it) => `${idOf(it.evaluation)}#`), "Cheapest"], sids.map((sid) => {
      let all = true, min: bigint | null = null, wins: string[] = [];
      const cs = evaluations.map((it) => {
        const s = it.evaluation.strategies.find((x) => x.id === sid);
        if (!s) { all = false; return "no such lifetime"; }
        if (s.state !== "known" || s.total === null) { all = false; return s.state === "not_applicable" ? NA : stateCell(s); }
        const v = parseUsd(s.total), id = idOf(it.evaluation);
        if (v !== null) { if (min === null || v < min) { min = v; wins = [id]; } else if (v === min) wins.push(id); }
        return usdEl(s.total);
      });
      return [e(sLabel(sid)), [...cs, all && wins.length ? e(wins.join(" / ")) : "not compared"]];
    })));
  }
  return [...out, ...evaluations.map((it) => entryBlock(it, state))].join("");
}

/** Render search matches as accessible native buttons with escaped name, id, and cache badge text. */
export function searchHtml(rows: readonly Pick<SummaryJSON, "provider" | "model" | "name" | "cache">[], total: number): string {
  if (!rows.length) return pEl("muted", "No matching entries.");
  return pEl("hint", `${e(exact(rows.length))} of ${e(exact(total))}`) + ul(rows.map((r) => {
    const id = `${r.provider}/${r.model}`;
    return `<button type="button" data-entry="${e(id)}"><span>${e(r.name)}</span> <code>${e(id)}</code>${badge(r.cache)}</button>`;
  }));
}
