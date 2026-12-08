/** Pure HTML renderers for the calculator: results, search matches, chosen entries, options. Every external string passes escapeHtml. */
import type { CaveatCode, Evaluation, Lifetime, Note, StrategyId, StrategyResult, UnknownCode, Workload } from "./calc.ts";
import { parseUsd, shown, subtractUsd } from "./calc-decimal.ts";
import type { EntryJSON, SummaryJSON } from "./v2/contract.ts";

// The calculator's script is one file (docs/design/cache-calculator.md, section 6.1). A module the catalog's script
// imports too is lifted by the bundler into a file of its own, so the four formatters the view needs are written here
// and not imported from ./format.ts; tests/calc-view.test.ts holds each equal to format.ts's (`duration` but for
// the one case its comment names).
/** As `escapeHtml` of src/core/format.ts. */
export function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] as string);
}
/** As `exact` of src/core/format.ts: 1048576 -> "1,048,576". */
export const exact = (value: number): string => value.toLocaleString("en-US");
/**
 * As `duration` of src/core/format.ts (300 -> "5 min"), but for a time above an hour that is no whole number of
 * minutes: a point of the map can be one (a ping interval is nine tenths of a lifetime), and it reads as
 * "14 h 1.5 min", not as "841.5 min".
 */
export function duration(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  if (seconds % 86400 === 0) return `${seconds / 86400} d`;
  const hours = Math.floor(seconds / 3600), minutes = Number((seconds % 3600 / 60).toFixed(1));
  return hours ? minutes ? `${hours} h ${minutes} min` : `${hours} h` : `${minutes} min`;
}
/** As `entryHref` of src/core/format.ts: the page of an entry, each part of the id encoded. */
export const entryHref = (ref: string): string => `/entries/${ref.split("/").map(encodeURIComponent).join("/")}`;

const e = escapeHtml, NA = "not applicable", UK = "unknown";
const NO_LIFE = "no cache lifetime is published", noPrice = (meter: string) => `no ${meter} price is published`;
/** Why a strategy has no total, in words. `$` is the note's field or text. */
const WHY: Record<UnknownCode, string> = {
  unreadable_data: "the entry's data could not be read ($)",
  no_text_rates: "no text rates are published",
  fact_needed: "choose a $ under Request",
  no_rate_for_request: "no published rate applies to this request",
  rate_withheld: "the $ rate is withheld",
  input_price_unknown: noPrice("input"),
  output_price_unknown: noPrice("output"),
  cache_read_price_unknown: noPrice("cache read"),
  cache_write_price_unknown: `${noPrice("cache write")} for $`,
  cache_write_below_input: "cache write price for $ is below input (likely a storage surcharge excluding base input, not a total write price)",
  no_cache_profile: NO_LIFE,
  profile_not_requestable: "no published request setting gives this lifetime",
  lifetime_unknown: NO_LIFE,
  no_documented_lifetime: "no documented lifetime is published",
  keepwarm_interval_too_short: "a ping would be due more than twice a minute ($)",
};
/** What rides on a priced strategy, in words; a caveat without words is said elsewhere (the heading, a line above the table). */
const NOTE: Partial<Record<CaveatCode, string>> = {
  lifetime_zero: "a lifetime of 0 s: every turn is a miss",
  assumes_refresh_on_read: "assumes a read restarts the lifetime",
  tier_crossed: "requests fall on more than one price row",
  write_below_input: "a cache write costs less than plain input",
  read_not_below_input: "a cached token costs no less than a new one",
  zero_price: "a price is published as 0",
  nothing_to_cache: "nothing to cache",
};
const FACT: Record<string, string> = { service_tier: "service tier", billing_mode: "billing mode", request_option: "request option" };

/** One chosen entry as the page shows it: loaded and evaluated, or why it is not. */
export interface EvaluatedEntry {
  id: string;
  /** Without an evaluation: still loading, not in the publication (404), or the request failed. */
  state?: "loading" | "missing" | "failed";
  entry?: EntryJSON; evaluation?: Evaluation;
  /** The instant this entry was evaluated at (clamped to meta.generated_at when behind). */
  at?: string;
  /** The same scenario on the other basis, where the entry's measured lifetime is below the documented one. */
  alternate?: Evaluation | null;
  /** The reader's settings this entry's tables do not name, as `parameter=value`. */
  unused?: readonly string[];
}
export interface ResultsViewState {
  basis: "measured" | "documented"; at: string; workload: Workload;
  notices?: readonly string[]; stale?: boolean;
}
type Priced = EvaluatedEntry & { evaluation: Evaluation };

const sLabel = (id: StrategyId) => id === "none" ? "No cache" : `${id[0] === "c" ? "Cache" : "Keep warm"} (${id.slice(id.indexOf(":") + 1)})`;
const tHead = (b: Evaluation["billing"]) => b === "included" ? "API-equivalent estimate" : b === "per_use" ? "Cost estimate" : "Estimate";
const usdEl = (v: string) => `<span title="$${e(v)}">${e(shown(v))}</span>`;
const badge = (t: string, c = "") => ` <span class="badge${c}">${e(t)}</span>`;
const pEl = (c: string, h: string) => `<p class="${c}">${h}</p>`;
const ul = (xs: readonly string[]) => `<ul class="calc-list">${xs.map((x) => `<li>${x}</li>`).join("")}</ul>`;
const cap = (t: string) => t[0]!.toUpperCase() + t.slice(1);
/** The colour of a strategy: grey without a cache, else one hue per lifetime, a tint of it for keep warm. */
const hue = (ev: Evaluation, id: StrategyId) => id === "none" ? "s-n" : `s-${id[0]}${Math.min(2, ev.strategies.findIndex((s) => s.profile === id.slice(id.indexOf(":") + 1)) - 1)}`;
const key = (ev: Evaluation, id: StrategyId) => `<i class="calc-key ${hue(ev, id)}" aria-hidden="true"></i>${e(sLabel(id))}`;

/**
 * An accessible table inside `.scroll`. A column name ending in `#` is numeric; what follows a `|` in it is a second
 * line under the name; a cell that is an array spans the rest of its row.
 */
function tbl(caption: string, cls: string, cols: readonly string[], rows: readonly (readonly [string, readonly (string | readonly [string])[]])[]): string {
  const name = (c: string) => c.replace(/#$/, "").replace("|", ": "), num = (c: string) => c.endsWith("#") ? ' class="num"' : "";
  const col = (c: string) => { const [a, b] = c.replace(/#$/, "").split("|"); return e(a) + (b ? `<span class="hint">${e(b)}</span>` : ""); };
  return `<div class="scroll"><table class="facts ${cls}"><caption class="sr-only">${e(caption)}</caption><thead><tr>${cols.map((c) => `<th scope="col"${num(c)}>${col(c)}</th>`).join("")}</tr></thead><tbody>${rows.map(([head, cells]) =>
    `<tr><th scope="row">${head}</th>${cells.map((v, i) => typeof v === "string" ? `<td${num(cols[i + 1]!)} data-label="${e(name(cols[i + 1]!))}">${v}</td>` : `<td colspan="${cols.length - 1 - i}" class="calc-why">${v[0]}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}

const why = ({ code, field, text }: Note<UnknownCode>) =>
  WHY[code].replace("$", code === "fact_needed" ? FACT[field!] ?? field! : code === "rate_withheld" || code === "unreadable_data" ? field ?? "" : text ?? "");
const whys = (s: StrategyResult) => `${cap(s.state === UK ? UK : NA)}: ${e(s.unknown.map(why).join("; "))}.`;

const lifeText = (l: Lifetime | null, ping: boolean) => !l ? UK : `${duration(l.seconds)}, ${
  l.basis === "documented" ? "documented" : l.through ? `through ${l.through}`
    : l.source === "measured" ? `measured${l.date ? ` ${l.date}` : ""}` : `stated by ${l.source}, not measured`
}${ping && l.ping_every_s ? `; a ping every ${duration(l.ping_every_s)}` : ""}`;

/** The idle gaps of the map, 10 s to 7 d, on a logarithmic line: where a gap sits, in percent. */
const at = (s: number) => s <= 10 ? 0 : Math.round((Math.log10(s) - 1) * 2091.35) / 100;
const TICKS = [10, 60, 300, 3600, 86400, 604800];
/** The map as a bar: one stretch per cheapest strategy, the session's own gap marked. The table under it says the same in words. */
function bar(ev: Evaluation, runs: readonly Stretch[], gap: number | null): string {
  return `<svg class="calc-bar" role="img" aria-label="Cheapest strategy by idle gap, 10 seconds to 7 days">${runs.map(([from, to, best]) =>
    `<rect class="${best.length ? hue(ev, best[0]!) : "s-u"}" x="${at(from)}%" width="${Math.round((at(to) - at(from)) * 100) / 100}%" height="16"/>`).join("")}${
    gap === null ? "" : `<line class="calc-you" x1="${at(gap)}%" x2="${at(gap)}%" y1="0" y2="22"/>`}${TICKS.map((t) => `<text x="${at(t)}%" y="36">${duration(t)}</text>`).join("")}</svg>`;
}
type Stretch = [from: number, to: number, best: StrategyId[], lowest: string | null, highest: string | null];
/** The map's stretches, neighbours with the same cheapest strategies joined: from, to, the strategies, the lowest and highest total. */
function stretches(ev: Evaluation): Stretch[] {
  const out: Stretch[] = [];
  for (const s of ev.map) {
    const p = out.at(-1);
    if (p && `${p[2]}` === `${s.best}`) { p[1] = s.to_s; if (s.total !== null) { p[3] ??= s.total; p[4] = s.total; } }
    else out.push([s.from_s, s.to_s, [...s.best], s.total, s.total]);
  }
  return out;
}

const has = (ev: Evaluation, c: CaveatCode) => ev.caveats.some((x) => x.code === c);
/**
 * What is read before an entry's amounts: the sentence of an included plan, which is the model's own
 * (SUBSCRIPTION_DISCLAIMER, carried by its caveat), or that a billing mode is still to choose. `lead` names the entry
 * where the line stands outside its block.
 */
function first(ev: Evaluation, lead = ""): string {
  const plan = ev.caveats.find((c) => c.code === "included_in_plan")?.text;
  return plan ? pEl("calc-plan", `${lead}${e(plan)}${ev.reference ? ` Rates of <a href="${e(entryHref(ev.reference))}">${e(ev.reference)}</a>.` : ""}`)
    : has(ev, "billing_mode_needed") ? pEl("calc-warn", `${lead}Choose a billing mode under Request: until then this is neither a cost nor a plan estimate.`) : "";
}
/** Beside an entry's id where its amounts stand among other entries': they are no fee of a plan, or not yet of a known kind. */
const kind = (ev: Evaluation) => ev.billing === "included" ? "API-equivalent" : has(ev, "billing_mode_needed") ? "billing mode not chosen" : "";
const CONFLICT: Record<string, string> = { price: "price", cache_short: "short cache lifetime", cache_long: "long cache lifetime" };

function entryBlock(it: EvaluatedEntry, st: ResultsViewState): string {
  const { id, entry, evaluation: ev } = it, link = `<a href="${e(entryHref(id))}">${e(entry?.name || id)}</a>`;
  const remove = `<button type="button" class="button" data-remove="${e(id)}">Remove</button>`;
  if (!ev) {
    return `<article class="calc-entry"><h3><code>${e(id)}</code></h3>${it.state === "loading" ? pEl("muted", "Loading.")
      : it.state === "missing" ? pEl("calc-warn", `No entry <code>${e(id)}</code> in the current publication.`) + remove
        : `${pEl("calc-warn", "The entry could not be loaded.")}<button type="button" class="button" data-retry="${e(id)}">Try again</button> ${remove}`}</article>`;
  }
  const { strategies, best, unpriced, caveats, closed } = ev, hd = tHead(ev.billing);
  const out = [`<article class="calc-entry"><h3>${link} <code>${e(id)}</code>${entry?.status ? badge(entry.status) : ""}</h3>`, first(ev)];

  const aff = new Set<string>();
  for (const c of caveats) {
    const p = c.code === "measured_below_documented" && c.field ? entry?.cache.profiles[c.field] : null;
    if (!p || p.rely_on_s === null || p.documented.documented === null) continue;
    aff.add(c.field!);
    out.push(pEl("calc-warn", `Measured ${e(duration(p.rely_on_s))}${e(p.stamp.date ? ` on ${p.stamp.date}` : "")}; the documentation says ${e(duration(p.documented.documented))}. Totals use the ${e(st.basis)} value.`));
  }

  const kn = strategies.filter((s) => s.state === "known").length, up = unpriced.length;
  const none = strategies.find((s) => s.id === "none"), top = strategies.find((s) => s.id === best[0]);
  const less = top?.total && none?.total && !best.includes("none") && top.lifetime?.seconds !== 0 ? subtractUsd(none.total, top.total) : null;
  const tail = [...(less ? [`${e(shown(less))} less than no cache`] : []), ...(up ? [`${exact(up)} could not be priced`] : [])].join("; ");
  out.push(pEl("calc-answer", !top?.total ? `<strong>No strategy could be priced</strong>`
    : `<span>${up ? `Cheapest of ${exact(kn)} priced` : "Cheapest"}</span> <strong>${e(best.map(sLabel).join(" / "))}</strong> <b>${usdEl(top.total)}</b>${tail ? ` <span>${tail}</span>` : ""}`));

  const api = Object.values(entry?.apis ?? {})[0], min = api?.cache.explicit.min_tokens ?? api?.cache.implicit.min_tokens ?? null;
  const notes = [
    ...ev.unknown.map((u) => `${e(cap(why(u)))}${u.code === "no_cache_profile" ? ", so no cache strategy can be priced" : ""}.`),
    ...(entry?.cache.support === "no" ? ["It states that it does not cache: only the cost without a cache is shown."] : []),
    ...(it.unused?.length ? [`Not used for ${e(id)}: ${e(it.unused.join(", "))}.`] : []),
    ...(min !== null && st.workload.prompt < min ? [`The prefix is under the ${e(exact(min))} tokens it caches at least.`] : []),
    ...(has(ev, "source_conflict") ? [`Its sources disagree on the ${e([...new Set(caveats.flatMap((c) => c.code === "source_conflict" && c.field ? [CONFLICT[c.field] ?? c.field] : []))].join(", the "))}. The estimate uses the published value; <a href="${e(entryHref(id))}">its page</a> has the warning.`] : []),
    ...(has(ev, "time_dependent_rates") ? [`Rates depend on the hour or the date: priced as of ${e(it.at ?? st.at)}.`] : []),
    ...(has(ev, "implicit_cache") ? ["It caches without being asked: no cache is a comparison, not a setting."] : []),
    ...caveats.flatMap((c) => c.code === "price_conditions" && c.text ? [`A price condition, not applied: ${e(c.text)}`] : []),
  ];
  if (notes.length) out.push(ul(notes));

  const altOn = Boolean(it.alternate && aff.size);
  const cols = ["Strategy", "Lifetime", `${hd}#`, ...(altOn ? [`${st.basis === "measured" ? "Documented" : "Measured"} basis#`] : []), "Against no cache#", "Misses#", "Hits#", "Pings#"];
  out.push(tbl(`Strategies for ${id}`, "stack-tablet calc-table", cols, strategies.map((s) => {
    const cn = s.counts, said = [...new Set(s.caveats.flatMap((c) => NOTE[c.code] ? [NOTE[c.code]!] : []))].join("; ");
    const head = `${key(ev, s.id)}${best.includes(s.id) ? badge("cheapest", " calc-best") : ""}${said ? `<span class="hint">${e(cap(said))}.</span>` : ""}`;
    const life = e(s.id === "none" ? NA : lifeText(s.lifetime, s.id[0] === "k"));
    if (s.total === null || !cn) return [head, [life, [whys(s)]]];
    const altS = altOn && s.profile && aff.has(s.profile) ? it.alternate!.strategies.find((x) => x.id === s.id) : null;
    const d = s.id !== "none" && none?.total ? subtractUsd(s.total, none.total) : null, v = d ? parseUsd(d) : null;
    return [head, [
      life, usdEl(s.total),
      ...(altOn ? [altS ? (altS.total !== null ? usdEl(altS.total) : whys(altS)) : "same"] : []),
      s.id === "none" ? "baseline" : d === null || v === null ? UK : !v ? "same" : `<span title="${e(v > 0n ? `+$${d}` : `-$${d.slice(1)}`)}">${e((v > 0n ? "+" : "") + shown(d))}</span>`,
      e(exact(cn.misses)), e(exact(cn.hits)), e(exact(cn.pings)),
    ]];
  })));

  const w = st.workload, gap = w.turns > w.burst ? w.gap_s : null;
  // With one strategy priced or zero inter-burst idle gaps there is nothing to change at any gap.
  if (kn > 1 && ev.map.length && gap !== null) {
    const runs = stretches(ev);
    out.push(`<h4>Cheapest by idle gap</h4>${bar(ev, runs, gap)}`, tbl(`Cheapest strategy by idle gap for ${id}`, "stack-phone", ["Idle gap", "Cheapest", `${hd}#`], runs.map(([f, t, b, lo, hi]) => [
      e(f ? `${duration(f)} to ${duration(t)}` : `up to ${duration(t)}`) + (gap !== null && (gap || 1) > f && gap <= t ? badge("your gap") : ""),
      [b.length ? b.map((x) => key(ev, x)).join(" / ") : UK, lo === null ? UK : lo === hi ? usdEl(lo) : `<span title="$${e(lo)} to $${e(hi!)}">${e(shown(lo))} to ${e(shown(hi!))}</span>`],
    ])));
    // The closed forms, as a check on the map: the turns after which a cache repays its write, the pings a gap can hold.
    const li = closed.why ? [] : closed.profiles.flatMap((p) => [
      // The turns are (write - read) / (input - read), and the cache is ahead once the session has more turns than that:
      // under 1 (a write below the input price, down to a write at the read price or under it, where the quotient is 0
      // or negative) it is ahead on the first turn; at exactly 1 (a write at the input price) the first turn is a tie.
      ...(p.turns_to_repay !== null ? [`Cache (${e(p.profile)}) ${/^[-0]/.test(p.turns_to_repay) ? "saves from turn 1: its write costs less than plain input"
        : p.turns_to_repay === "1" ? "has no write surcharge: its write costs what plain input costs, and it saves from turn 2" : `repays its write after ${e(p.turns_to_repay)} turns`}.`] : []),
      ...(p.pings_that_pay !== null ? [`Keep warm (${e(p.profile)}) pays up to ${e(exact(p.pings_that_pay))} pings a gap${p.gap_that_pays_s !== null ? `, a gap of ${e(duration(p.gap_that_pays_s))}` : ""}.`] : []),
    ]);
    out.push(closed.why ? pEl("hint", "No closed forms hold for this session. The map is exact.") : li.length ? ul(li) : "");
  }

  // The rates each strategy was priced at, one row per price row it used, with the conditions of that row as published.
  const rate = (v: number | null) => v === null ? UK : `$${v}`;
  const rows = strategies.flatMap((s) => s.cards.map((c): [string, string[]] => [e(sLabel(s.id)), [
      Object.entries(c.when).map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : String(v)}`).join(", ") || "any request",
      rate(c.input), rate(c.output), rate(c.cache_read), s.profile ? rate(c.cache_write) : NA, exact(c.turns), exact(c.pings),
    ].map(e)]));
  if (rows.length) out.push(`<details><summary>Rates used</summary>${tbl(`Rates used for ${id}, US dollars per million tokens`, "stack-tablet", ["Strategy", "When", "Input#", "Output#", "Cache read#", "Cache write#", "Turns#", "Pings#"], rows)}</details>`);
  return [...out, pEl("hint", `From <code>${e(`GET /api/v2${entryHref(id)}`)}</code>.`), "</article>"].join("");
}

/** The entries side by side: each strategy's total per entry, and the entry it is lowest at where every entry has one. */
function compare(its: readonly Priced[]): string {
  const ids = [...new Set(its.flatMap((it) => it.evaluation.strategies.map((s) => s.id)))];
  /** The lowest of the totals, named only when every entry has one. */
  const lowest = (totals: readonly (string | null)[]): string => {
    let min: bigint | null = null, wins: string[] = [], ok = true;
    totals.forEach((t, i) => {
      const v = t === null ? null : parseUsd(t);
      if (v === null) ok = false;
      else if (min === null || v < min) { min = v; wins = [named(its[i]!)]; } else if (v === min) wins.push(named(its[i]!));
    });
    return ok && wins.length ? e(wins.join(" / ")) : "not compared";
  };
  // An amount of a plan's entry is no fee of the plan: its column says so under the id, and the entry named lowest beside it.
  const named = (it: Priced, k = kind(it.evaluation)) => it.id + (k ? ` (${k})` : "");
  return `<section class="calc-compare" id="calc-side"><h3>Side by side</h3>${tbl("Totals by strategy and entry", "stack-phone calc-side", ["Strategy", ...its.map((it) => { const k = kind(it.evaluation); return `${it.id}${k ? `|${k[0] === "A" ? `${k} estimate` : cap(k)}` : ""}#`; }), "Lowest"], ids.map((sid) => {
    const ss = its.map((it) => it.evaluation.strategies.find((x) => x.id === sid));
    return [e(sLabel(sid)), [...ss.map((s, i) => !s ? "no such lifetime" : s.total !== null ? usdEl(s.total) + (its[i]!.evaluation.best[0] === sid ? badge("cheapest", " calc-best") : "") : s.state === UK ? UK : NA), lowest(ss.map((s) => s?.total ?? null))]];
  }))}</section>`;
}

/** Render calculator results HTML for 0 to 3 chosen entries. Every external value is escaped via escapeHtml. */
export function resultsHtml(items: readonly EvaluatedEntry[], state: ResultsViewState): string {
  const priced = items.filter((it): it is Priced => !!it.evaluation);
  return [
    ...(state.notices?.length ? [pEl("calc-warn", `Not used: ${state.notices.map((n) => `<code>${e(n)}</code>`).join(", ")}. The defaults stand.`)] : []),
    ...(state.stale ? [pEl("calc-warn", "A field is not valid. The estimate is for the previous values.")] : []),
    ...(!items.length ? [pEl("calc-empty", "Choose an entry to estimate totals from published rates.")] : []),
    // No amount stands before the sentence of a plan it belongs to: each entry opens with its own, an entry that is
    // not the first has it here as well, over every entry, and the table of all entries comes after them.
    ...items.slice(1).map((it) => it.evaluation ? first(it.evaluation, `<code>${e(it.id)}</code>: `) : ""),
    ...(priced.length > 1 ? [pEl("hint", `Each entry in full, then <a href="#calc-side">side by side</a>.`)] : []),
    ...items.map((it) => entryBlock(it, state)),
    ...(priced.length > 1 ? [compare(priced)] : []),
  ].join("");
}

/** What changed, in a few words, for the status line: how many strategies have a total and how many have none. */
export function statusText(items: readonly EvaluatedEntry[]): string {
  const all = items.flatMap((it) => it.evaluation?.strategies ?? []), kn = all.filter((s) => s.total !== null).length;
  return all.length ? `Strategies priced: ${exact(kn)} of ${exact(all.length)}.` : "";
}

/** Render search matches as native buttons with escaped name, id and cache badge; one already chosen cannot be chosen again, and none once three are. */
export function searchHtml(rows: readonly Pick<SummaryJSON, "provider" | "model" | "name" | "cache">[], chosen: readonly string[] = []): string {
  return rows.length ? `<ul>${rows.map((r) => {
    const id = `${r.provider}/${r.model}`;
    return `<li><button type="button" data-entry="${e(id)}"${chosen.length > 2 || chosen.includes(id) ? " disabled" : ""}><span>${e(r.name)}</span> <code>${e(id)}</code>${badge(`cache: ${r.cache}`)}</button></li>`;
  }).join("")}</ul>` : "";
}

/** What a search found, for the status line over the matches: how many are listed of how many, and how to see the others. */
export const matchText = (listed: number, total: number): string =>
  !total ? "No matching entries." : `${exact(listed)} of ${exact(total)} entries.${total > listed ? " Name the provider first to narrow the list." : ""}`;

/** The chosen entries, each with the button that removes it. */
export function chosenHtml(ids: readonly string[]): string {
  return ids.length ? `<ul aria-label="Chosen entries">${ids.map((id) => `<li><code>${e(id)}</code><button type="button" class="copy" data-remove="${e(id)}" aria-label="Remove ${e(id)}">Remove</button></li>`).join("")}</ul>` : "";
}

/** The options of a select: an empty first choice where `none` names one, then the values, the chosen one selected. */
export function optionsHtml(values: readonly (readonly [value: string, label: string])[], selected: string, none: string | null): string {
  return (none === null ? "" : `<option value="">${e(none)}</option>`) + values.map(([v, l]) => `<option value="${e(v)}"${v === selected ? " selected" : ""}>${e(l)}</option>`).join("");
}
