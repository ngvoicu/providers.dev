import { lifetimeSeconds, lifetimeSettingPath, RETENTION_PROFILES, settingsText, toolsText, type CacheEvaluation, type CacheFinding, type CacheLifetimeItem, type CacheResult, type EntryCache, type LifetimeProof, type RetentionProfile } from "../cache.ts";
import type { Summary } from "../entries.ts";
import { escapeHtml as e, exact, isStale, plural, shortAge, type Today } from "../format.ts";
import { isObject, type Json, type JsonObject } from "../merge.ts";
import { bindingPool, isControlOnlyPool, pooledLifetime, POOL, type Pool, type Pooled, type RetiredWhy } from "../pooled.ts";
import type { SafeValue, SourceValue } from "../safe.ts";
import { allAgesDetail, CONTROL_ONLY_WORDS, lifetimeWords, measuredInsideSummary, span } from "../safe-view.ts";
import { PROFILE_WORD, PROFILE_TITLE, ageText, CONTROL_TITLE, level, said, type CacheAges, type Column, columnsOf, inColumn, andList, valueFrom } from "./words.ts";
import { promptText, proofLine, runLabel, findingLine } from "./run-reasons.ts";

/** A column's heading in the table of lifetimes, also repeated by each of its cells where the table is stacked. */
const heatLabel = (column: Column): string => (column.kind === "control" ? "At once" : shortAge(column.age_s));

/** One cell of results by age: the hit rate in percent, rounded, with hits/checks under it; the exact rate is in the title. */
function heatCell(result: CacheResult | undefined, column: Column): string {
  const label = ` data-label="${heatLabel(column)}"`;
  if (!result) return `<td class="heat unchecked"${label}><span class="skip" title="${column.kind === "control" ? "At once" : `After ${ageText(column.age_s)}`}: not checked">·</span></td>`;
  return `<td class="heat"${label}><span class="${level(result)}" title="${e(said(result))}">${Math.round(result.hit_rate_pct)}<small>${result.hits}/${result.checks}</small></span></td>`;
}

/** The headings of the age columns, each saying in its hover text what its age is. */
const heatHead = (columns: readonly Column[]): string =>
  columns.map((column) => `<th scope="col" class="age" title="${column.kind === "control" ? CONTROL_TITLE : `The prompt sent again ${ageText(column.age_s)} after it was cached.`}">${heatLabel(column)}</th>`).join("");

/** The cells of one row of results by age, one per column. */
const heatCells = (results: readonly CacheResult[], columns: readonly Column[]): string => columns.map((column) => heatCell(inColumn(results, column), column)).join("");

/** Results at ages without a column, in words. Nothing an evaluation checked is left out of the page. */
function otherAges(results: readonly CacheResult[], columns: readonly Column[]): string {
  const others = results.filter((result) => !columns.some((column) => column.kind === result.kind && column.age_s === result.age_s));
  if (others.length === 0) return "";
  return `Also checked: ${others.map((result) => `${ageText(result.age_s)} ${Math.round(result.hit_rate_pct)}% (${result.hits}/${result.checks})`).join(", ")}`;
}

const POOLED_LINK = '<a href="/docs/methodology/#pooled-lifetime">How the pooled lifetime is worked out</a>';

/**
 * What a measured lifetime rests on, in fixed words: the measured statement of the safe value (`sources` of
 * `safe.cache_short` or `safe.cache_long`), its value, and the counts of the pool it rests on (`bindingPool` of
 * src/core/pooled.ts). Where every pooled check hit up to the value: that, and the pool's first miss. Where some
 * missed: how many of the pooled checks hit up to it, over how many evaluations, and up to which age every one hit
 * (`strict_s`, left out at 0), with a link to the rule. At 0: the pool's first miss (noting when the immediate control
 * warmed before missing at the first timed age, so the safe lifetime is under that age). Nothing is compared or worked
 * out here: the counts are the pool's, and a percentage is rounded down, so that it never reads above the rate.
 */
function restsOn(measured: SourceValue, pool: Pool | null): string {
  const value = measured.value ?? 0;
  const miss = pool ? pool.first_miss_s : measured.below;
  if (value === 0) {
    if (isControlOnlyPool(pool)) return `${CONTROL_ONLY_WORDS}.`;
    if (miss === null) return "No tested age up to which every check hit.";
    if (miss === 0) return "A check missed when the prompt was sent again at once.";
    const control = pool?.ages.find((age) => age.age_s === 0);
    if (control && control.hits > 0 && control.hits === control.checks) {
      return `Cache warmed immediately, but already missed at ${span(miss)} (safe lifetime under ${span(miss)}).`;
    }
    return `A check already missed at ${span(miss)}.`;
  }
  const inside = pool ? measuredInsideSummary(value, pool.hits_within, pool.checks_within) : null;
  const allAges = pool ? allAgesDetail(pool.hits, pool.checks, pool.checks_within) : null;
  const allAgesNote = allAges ? ` <span class="all-ages">(${e(allAges)})</span>` : "";
  if (pool === null || pool.hits_within === pool.checks_within) {
    const detail = inside ? ` (${e(inside)})` : "";
    return `Every check hit up to ${span(value)}${detail}. ${miss === null ? "No check missed." : `The first miss came at ${span(miss)}.`}${allAgesNote}`;
  }
  const strict = pool.strict_s > 0 ? ` Every check hit up to ${span(pool.strict_s)}.` : "";
  return `${e(inside!)}, pooled over ${plural(pool.evaluation_ids.length, "evaluation")}.${strict} ${POOLED_LINK}${allAgesNote}`;
}

/** A lifetime's request setting: the fields its evaluations sent, what the proxy added, and who asked for the lifetime. */
type Setting = Pick<CacheLifetimeItem, "request_settings" | "added_by_proxy" | "parameter" | "asked_by">;

/**
 * A request setting in words, as a row's label gives it, from the whole setting (`request_settings` and
 * `added_by_proxy`): "reasoning medium"; a nested field by its path, "devin.process_model client default (daemon)".
 * The field that asked for the lifetime says who asked ("ttl 1h asked by Provimux", "ttl 1h asked by the client"),
 * another field the proxy added says so. "no request setting" where the requests recorded none.
 */
export function settingWords(setting: Setting): string {
  const lifetimePath = lifetimeSettingPath(setting.parameter)?.join(".") ?? null;
  const added = (path: readonly string[], value: Json): boolean => {
    let at: Json | undefined = setting.added_by_proxy ?? {};
    for (const key of path) at = isObject(at) ? at[key] : undefined;
    return at !== undefined && JSON.stringify(at) === JSON.stringify(value);
  };
  const words = (path: readonly string[], object: JsonObject): string[] =>
    Object.entries(object).flatMap(([key, value]: [string, Json]) => {
      const at = [...path, key];
      if (isObject(value) && Object.keys(value).length > 0) return words(at, value);
      const said = `${at.join(".")} ${typeof value === "string" ? value : JSON.stringify(value)}`;
      if (at.join(".") === lifetimePath && setting.asked_by !== null) return [`${said} asked by ${setting.asked_by === "proxy" ? "Provimux" : "the client"}`];
      return [added(at, value) ? `${said} added by Provimux` : said];
    });
  const all = words([], setting.request_settings ?? {});
  return all.length > 0 ? all.join(", ") : "no request setting";
}

/**
 * The request setting of a pool, as `settingWords` reads it: the request settings its runs share (they pool by them);
 * what the proxy added, and who asked for the lifetime, only where every run of the pool says the same.
 */
function poolSetting(pool: Pool, evaluations: readonly CacheEvaluation[]): Setting {
  const members = evaluations.filter((run) => pool.evaluation_ids.includes(run.id));
  const first = members[0];
  const same = (read: (run: CacheEvaluation) => Json | undefined): boolean => members.every((run) => JSON.stringify(read(run)) === JSON.stringify(read(first!)));
  return {
    request_settings: first?.request_settings ?? {},
    parameter: pool.parameter,
    added_by_proxy: first && same((run) => run.added_by_proxy) ? first.added_by_proxy : {},
    asked_by: first && same((run) => run.asked_by) ? first.asked_by : null,
  };
}

/** The settings of a client's measured items, each once, by groundtruth's `setting_id`: more than one, and its rows name their setting. */
const settingsOfClient = (items: readonly CacheLifetimeItem[], client: string | null): Set<string | null> =>
  new Set(items.filter((item) => item.client === client).map((item) => item.setting_id));

/** The on-time checks an evaluation made at each of some ages, where every one of them had the same number; else null. */
function sameChecks(run: CacheEvaluation, ages: readonly number[]): number | null {
  const counts = new Set(ages.map((age) => run.results.find((result) => result.kind === "timed" && result.age_s === age)?.checks ?? 0));
  return counts.size === 1 ? [...counts][0]! : null;
}

const checksWord = (count: number): string => (count === 1 ? "one check" : `${exact(count)} checks`);

const perAge = (count: number): string => `${checksWord(count)} per age ${count === 1 ? "is" : "are"} not enough`;

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** Why an evaluation is held back (`why_not: "thin"`), in fixed words from its `thin_ages_s` and its results there. */
export function heldBackText(run: CacheEvaluation): string {
  const ages = andList(run.thin_ages_s.map(span));
  const count = sameChecks(run, run.thin_ages_s);
  if (count === null) return `Held back: too few checks were on time at ${ages} to count.`;
  return `Held back: only ${checksWord(count)} ${count === 1 ? "was" : "were"} on time at ${ages}. ${capital(perAge(count))}.`;
}

/** A held-back evaluation whose client and setting have no lifetime, on the band: who, when, and why. */
function heldBackBand(run: CacheEvaluation): string {
  const count = sameChecks(run, run.thin_ages_s);
  return `${e(run.client_label)} was evaluated on ${e(run.date)} and is held back: ${count === null ? "too few checks per age were on time" : perAge(count)}.`;
}

/**
 * What a lifetime's evaluations say of the ages that were not checked, or too thinly, in fixed words: the thin ages
 * after its lifetime (`thin_ages_s`), a documented lifetime not checked (`unchecked_documented_age_s`) and a jump
 * (`unchecked_between_s`). Each sentence once.
 */
export function uncheckedTexts(runs: readonly CacheEvaluation[]): string[] {
  const lines = runs.flatMap((run) => {
    const out: string[] = [];
    if (run.thin_ages_s.length > 0) {
      const count = sameChecks(run, run.thin_ages_s);
      const each = run.thin_ages_s.length > 1 ? " each" : "";
      const had = count === null ? "too few on-time checks" : count === 1 ? `one on-time check${each}` : `${exact(count)} on-time checks${each}`;
      out.push(`${andList(run.thin_ages_s.map(span))} had ${had}, which is not enough to count.`);
    }
    if (run.unchecked_documented_age_s !== null) out.push(`${span(run.unchecked_documented_age_s)} was not checked.`);
    if (run.unchecked_between_s !== null) out.push(`Nothing was checked between ${span(run.unchecked_between_s[0]!)} and ${span(run.unchecked_between_s[1]!)}.`);
    return out;
  });
  return [...new Set(lines)];
}

/** The evaluations held back (`why_not: "thin"`) of a client and setting: newer than the one that stands, where one does. */
const heldBackOf = (evaluations: readonly CacheEvaluation[], profile: RetentionProfile, client: string | null, setting: string | null): CacheEvaluation[] =>
  evaluations.filter((run) => run.why_not === "thin" && run.retention_profile === profile && run.client === client && run.setting_id === setting);

/**
 * A retention profile in the table of cache evaluations: its name, then what its value rests on where a measurement
 * gives it (the measured statement of `safe` and the counts of the pool it rests on, `pooled`: what the checks did, the
 * client or how many evaluations and clients were pooled, and the date), and how many clients and settings were
 * evaluated. With no evaluation, or none that counts, it says so.
 */
function profileRow(profile: RetentionProfile, items: readonly CacheLifetimeItem[], evaluations: readonly CacheEvaluation[], safe: SafeValue, access: Summary["access"], columns: readonly Column[], today: Today, pooled: Pooled, findings: readonly CacheFinding[] = [], proofs: readonly LifetimeProof[] = []): string {
  const measured = safe.source === "measured" ? safe.sources.find((item) => item.source === "measured" && item.value !== null) : undefined;
  const count = `<div class="profile-count">${items.length === 1 ? "1 client and setting" : `${exact(items.length)} clients and settings`}</div>`;
  // An evaluation held back whose client and setting have no lifetime: no evaluation of that setting counts.
  const orphans = evaluations.filter((run) => run.why_not === "thin" && run.retention_profile === profile && !items.some((item) => item.client === run.client && item.setting_id === run.setting_id));
  const held = orphans.map((run) => `<div class="rests-on no-count held-back">${heldBackBand(run)}</div>`).join("");
  const said = findings.map((finding) => findingLine(finding, today)).join("") + proofs.map(proofLine).join("");
  let facts: string;
  if (items.length === 0) facts = held || said ? `<div class="profile-line"><div class="rests">${held || '<div class="rests-on no-count">No evaluation</div>'}${said}</div></div>` : '<span class="muted">No evaluation</span>';
  else if (measured) {
    const pool = bindingPool(pooled.pools);
    // More than one request setting pooled apart: the value is the lowest of them, and says which.
    const lowest = pool && pooled.pools.length > 1 ? ` The lowest of ${exact(pooled.pools.length)} settings: ${e(settingWords(poolSetting(pool, evaluations)))}.` : "";
    // One client: its name. Several: how many evaluations of how many clients the value is pooled over.
    const by = pool && pool.clients.length > 1
      ? `pooled over ${plural(pool.evaluation_ids.length, "evaluation")} from ${exact(pool.clients.length)} clients`
      : e(measured.client_label ?? measured.client ?? "Client unknown");
    const date = measured.date === null
      ? "Date unknown"
      : isStale(measured.date, today)
        ? `<span class="stale" title="More than ${plural(today.stale_after_days, "day")} ago.">${e(measured.date)} · stale</span>`
        : `<span class="date">${e(measured.date)}</span>`;
    facts = `<div class="profile-line"><div class="rests"><div class="rests-on">${restsOn(measured, pool)}${lowest}</div><div class="rests-by"><span class="rests-source">Measured</span> · ${by} · ${date}</div>${held}${said}</div>${count}</div>`;
  } else {
    // Evaluations, and none of a kind that counts on this entry: the value above is not from them, and why.
    const none = items.some((item) => item.chosen) ? "" : `<div class="rests-on no-count">${noneSetsValue(access)}</div>`;
    facts = `<div class="profile-line">${none || held || said ? `<div class="rests">${none}${held}${said}</div>` : ""}${count}</div>`;
  }
  return `<tbody class="profile"><tr><th scope="rowgroup" title="${PROFILE_TITLE[profile]}">${PROFILE_WORD[profile]} retention</th><td class="profile-facts" colspan="${1 + columns.length}">${facts}</td></tr></tbody>`;
}

/**
 * The lifetime one client held, and the date of its newest evaluation: the first cell of each lifetime. Where a newer
 * evaluation of the same client and setting is held back, it says so under the date: the lifetime is the older one's.
 */
function lifetimeHead(item: CacheLifetimeItem, newer: readonly CacheEvaluation[], today: Today): string {
  const date = item.date === null
    ? '<span class="muted date">Date unknown</span>'
    : isStale(item.date, today)
      ? `<span class="stale" title="The newest evaluation, more than ${plural(today.stale_after_days, "day")} ago.">${e(item.date)} · stale</span>`
      : `<span class="muted date" title="The date of the newest evaluation.">${e(item.date)}</span>`;
  const held = newer.map((run) => `<span class="hint held-back">A newer evaluation of ${e(run.date)} is held back.</span>`).join("");
  const controlOnly = item.basis === "measured" && item.lifetime_s === 0 && item.tested_from_s === null && item.hits === 0 && item.checks > 0;
  return `<td class="life" data-label="Lifetime"><span class="life-value" title="${exact(item.lifetime_s)} s: the oldest age through which every check hit.">${lifetimeWords(item.lifetime_s, item.basis === "measured" ? "measured" : item.source, controlOnly)}</span>${date}${held}</td>`;
}

/**
 * Where the proxy, not the client, asked for an evaluation's lifetime (`asked_by: "proxy"`), in words: "Provimux asked for
 * 1 h". Null where the client asked for it or none was asked for. The proxies of the evaluations are Provimux.
 */
export function proxyAskedText(run: Pick<CacheEvaluation, "parameter" | "value" | "asked_by">): string | null {
  if (run.asked_by !== "proxy" || run.value === null) return null;
  const seconds = lifetimeSeconds(run.value);
  return `Provimux asked for ${seconds === undefined ? run.value : span(seconds)}`;
}

const HELD_BACK_TITLE = "An age counts only with enough on-time checks. This evaluation has too few at its youngest ages, so it gives no lifetime, not 0. The methodology says how many.";

const PROXY_ASKED_TITLE = "The client sent no lifetime; Provimux, which the requests went through, asked the provider for this one. The evaluation is filed by the lifetime that reached the provider.";

/** The note of an evaluation, on a row of its own under the evaluation, as wide as the table. */
const noteRow = (run: CacheEvaluation, columns: readonly Column[]): string =>
  run.note ? `<tr class="run-text"><td colspan="${2 + columns.length}"><p class="run-note"><b>Note</b> ${e(run.note)}</p></td></tr>` : "";

/**
 * One evaluation under its lifetime: the run, its settings, the raw result, and its own results by age; then its note,
 * on a row of its own. Both are out of sight until the lifetime is opened; an evaluation in no lifetime is always shown,
 * and marked Counts where it is in the pool the value is read from all the same (`chip`).
 */
function runRow(run: CacheEvaluation, today: Today, columns: readonly Column[], chip = ""): string {
  const settings = settingsText(run.request_settings);
  const other = otherAges(run.results, columns);
  const date = isStale(run.date, today) ? `<span class="stale" title="Evaluated more than ${plural(today.stale_after_days, "day")} ago.">${e(run.date)} · stale</span>` : `<span class="muted date" title="The date of this evaluation.">${e(run.date)}</span>`;
  const proxy = proxyAskedText(run);
  // An evaluation held back says why, in its own line: it is "Held back", never "Not counted".
  const held = run.why_not === "thin" ? `<div class="held-back" title="${HELD_BACK_TITLE}">${e(heldBackText(run))}</div>` : "";
  return `<tr class="run"><td class="run-head" colspan="2"><code>${e(run.id)}</code> ${date}${chip ? ` ${chip}` : ""}${held}${runLabel(run)}<div class="hint">${e(run.route_label)} · ${e(toolsText(run.tools))} · ${e(promptText(run.prompt_tokens))}${settings ? ` · <code>${e(settings)}</code>` : ""}${proxy ? ` · <span title="${PROXY_ASKED_TITLE}">${e(proxy)}</span>` : ""}${other ? ` · ${e(other)}` : ""}</div><a href="${e(run.source)}" rel="noopener">Raw result</a></td>${heatCells(run.results, columns)}</tr>${noteRow(run, columns)}`;
}

/**
 * Why no evaluation of a retention profile counts toward its value, in one line: on an entry not reached by login only
 * plain requests sent straight to the provider can (`kindOrder`), and the profile has none. The page applies no rule:
 * it says this only where the API marks no item `chosen`.
 */
function noneSetsValue(access: Summary["access"]): string {
  if (access === "subscription") return "No evaluation counts toward the value on this entry";
  return `No evaluation sets the value: on ${access === "api" ? "an API-key entry" : "an entry of unknown access"} only requests sent straight to the provider do, and none was made`;
}

const COUNTS = '<span class="chip counted" title="One of the evaluations the value is pooled from.">Counts</span>';

/** Why a published run is not in the pool its profile's value is worked out from (`retired` of `pooledLifetime`), in words. */
function retiredWords(why: RetiredWhy, access: Summary["access"]): string {
  switch (why) {
    case "replaced":
      return "replaced by a newer run";
    case "small_prompt":
      return `prompt below ${exact(POOL.small_tokens)} tokens`;
    case "old_proxy":
      return "gateway run from before 22 November 2026";
    case "kind":
      return access === "subscription" ? "sent through a client of no known kind" : "not sent straight to the provider";
    case "not_counted":
      return "not counted under the counting rules";
  }
}

/** The title of a row whose evaluations are pooled, under another request setting than the one the value comes from. */
const OTHER_SETTING_TITLE = "Another request setting with a higher pooled lifetime; the lowest setting gives the value.";

/** The same, where that setting's pooled lifetime equals the value: the tie went to the setting the band names. */
const SAME_SETTING_TITLE = "Another request setting with the same pooled lifetime; the value comes from one setting, the one named above.";

/**
 * The chip of a row shown for comparison, none of whose evaluations is in the pool the value is read from (`binding`):
 * where one of them is in another pool of the profile (another request setting, pooled on its own), its title says
 * so; else it names why none is pooled (`retired` of `pooledLifetime`). The page decides nothing: it reads the pools
 * and the reasons `pooledLifetime` gives.
 */
function forComparison(ids: readonly string[], pooled: Pooled, binding: Pool | null, access: Summary["access"]): string {
  const other = pooled.pools.find((pool) => pool !== binding && pool.evaluation_ids.some((id) => ids.includes(id)));
  if (other) {
    const title = binding !== null && other.safe_s === binding.safe_s ? SAME_SETTING_TITLE : OTHER_SETTING_TITLE;
    return `<span class="chip not-counted" title="${e(title)}">For comparison</span>`;
  }
  const whys = [...new Set(pooled.retired.filter((run) => ids.includes(run.id)).map((run) => retiredWords(run.why, access)))];
  const title = `Shown for comparison, not pooled into the value${whys.length > 0 ? `: ${andList(whys)}` : ""}.`;
  return `<span class="chip not-counted" title="${e(title)}">For comparison</span>`;
}

export const FOR_COMPARISON_LIMIT = '<span class="chip not-counted" title="Published for comparison: on this entry another kind of client sets the context window. The methodology says which kind counts.">For comparison</span>';

/** What a row of a retention profile is told: the pool its value is worked out from, and what sets it, for those not in it. */
interface ProfileValue {
  /** The profile's pools and the runs left out of them (`pooledLifetime`). */
  pooled: Pooled;
  /** The pool the value is read from (`bindingPool` of `pooled.pools`): the lowest of them. Null = none. */
  binding: Pool | null;
  /** The entry's access, which says why a run's kind is left out. */
  access: Summary["access"];
  /** The line under an evaluation shown for comparison. */
  from: string;
}

/** Whether one of a row's evaluations is in the pool the value is read from: the row is then marked Counts. */
const inBinding = (ids: readonly string[], binding: Pool | null): boolean => binding !== null && ids.some((id) => binding.evaluation_ids.includes(id));

/**
 * The lifetime one client held with one request setting, on one row: the lifetime and its date, the client and whether
 * it counts (one of its evaluations is in the pool the value is read from: Counts; else For comparison, and why: another
 * request setting pooled on its own, or why it is not pooled; `chosen` is true on both kinds of pooled row), the setting
 * where one was sent, the first miss and the checks, and its results by age. The row opens onto the rest, out of sight until then: the ages it was tested from and those without a column, then each
 * evaluation with its settings, raw result, own results by age and note.
 */
function itemRows(item: CacheLifetimeItem, siblings: readonly CacheLifetimeItem[], evaluations: readonly CacheEvaluation[], value: ProfileValue, today: Today, columns: readonly Column[]): string {
  const runs = item.evaluation_ids.flatMap((id) => evaluations.filter((run) => run.id === id));
  // A client with more than one setting in the profile: each of its rows names its setting.
  const setting = settingsOfClient(siblings, item.client).size > 1 ? ` <span class="setting">· ${e(settingWords(item))}</span>` : "";
  const unchecked = uncheckedTexts(runs).map((line) => `<div class="hint unchecked-ages">${e(line)}</div>`).join("");
  const newer = heldBackOf(evaluations, item.retention_profile, item.client, item.setting_id);
  const proxy = proxyAskedText(item);
  const sent = !(item.parameter && item.value) ? "" : proxy
    ? `<span title="${PROXY_ASKED_TITLE}">${e(proxy)}: <code>${e(item.parameter)}=${e(item.value)}</code></span>`
    : `Sent <code>${e(item.parameter)}=${e(item.value)}</code>`;
  const miss = item.first_miss_s === null ? "No miss" : `First miss ${ageText(item.first_miss_s)}`;
  const checks = `<span title="Re-sends served from the cache, of those made, the control included.">${exact(item.hits)} of ${exact(item.checks)} checks hit</span>`;
  const other = item.results ? otherAges(item.results, columns) : "";
  const more = [sent ? "" : "No lifetime asked for", item.tested_from_s === null ? "No timed check" : `Tested from ${span(item.tested_from_s)}`, e(other)].filter(Boolean).join(" · ");
  const notes = runs.filter((run) => run.note).length;
  const opens = `${plural(item.evaluations, "evaluation")} · ${notes === 0 ? "" : notes === 1 ? "note and " : "notes and "}raw result${runs.length > 1 ? "s" : ""}`;
  const counts = inBinding(item.evaluation_ids, value.binding);
  const chip = counts ? COUNTS : forComparison(item.evaluation_ids, value.pooled, value.binding, value.access);
  const from = counts ? "" : `<div class="hint value-from">${value.from}</div>`;
  const what = `<strong class="client">${e(item.client_label ?? item.client ?? "")}</strong>${setting} ${chip}${from}<div class="hint">${[sent, miss, checks].filter(Boolean).join(" · ")}</div>${unchecked}<details class="runs"><summary>${opens}</summary></details>`;
  const results = item.results ?? [];
  return `<tbody class="item measured${counts ? " counted" : " not-counted"}"><tr>${lifetimeHead(item, newer, today)}<td class="through" data-label="Client">${what}</td>${heatCells(results, columns)}</tr><tr class="run-more"><td colspan="${2 + columns.length}">${more}</td></tr>${runs.map((run) => runRow(run, today, columns)).join("")}</tbody>`;
}

/**
 * The cache evaluations of an entry, one table for all. Per retention profile: first what its value rests on, where a
 * measurement gives it; then the lifetime each client held with each request setting, one short row each, those with an
 * evaluation in the pool the value is read from (`bindingPool`) first, marked Counts, then the others marked For
 * comparison, with why (another request setting with a pooled lifetime of its own, or why they are not pooled) and what
 * sets the value instead, and drawn quieter. `chosen` is wider: it is true on every row with an evaluation in any pool
 * of the profile. The pools are `pooledLifetime`'s (src/core/pooled.ts), read for display only: the value they rest on
 * is the API's. A row opens onto its evaluations, their notes and raw results; an evaluation in no row that is in the
 * pool the value is read from all the same is marked Counts under Other evaluations. Both profiles on every entry. The age columns are the published ones (`cache_ages_s` of /api/v1/meta). What the ages and the cells are is said to a screen reader by the heading over
 * the ages, and in sight by the legend under the table: one sample cell and its words.
 */
export function evaluationsTable(cache: EntryCache, safe: Record<RetentionProfile, SafeValue>, access: Summary["access"], today: Today, ages: CacheAges): string {
  const record = cache.lifetime;
  const columns = columnsOf(ages);
  // Every evaluation in the pool either profile's value is read from: under Other evaluations, such a one is marked Counts.
  const inPool = new Set<string>();
  const body = RETENTION_PROFILES.map((profile) => {
    const measured = record.lifetimes.filter((item) => item.retention_profile === profile && item.basis === "measured");
    const pooled = pooledLifetime(cache.evaluations.filter((run) => run.retention_profile === profile), access, record[profile].documented_s);
    const binding = bindingPool(pooled.pools);
    for (const id of binding?.evaluation_ids ?? []) inPool.add(id);
    const counts = (item: CacheLifetimeItem): boolean => inBinding(item.evaluation_ids, binding);
    const ordered = [...measured.filter(counts), ...measured.filter((item) => !counts(item))];
    const value: ProfileValue = { pooled, binding, access, from: valueFrom(safe[profile], "The value", today) };
    const findings = cache.findings.filter((finding) => finding.retention_profile === profile);
    const proofs = record.proofs.filter((proof) => proof.retention_profile === profile);
    return profileRow(profile, ordered, cache.evaluations, safe[profile], access, columns, today, pooled, findings, proofs) + ordered.map((item) => itemRows(item, measured, cache.evaluations, value, today, columns)).join("");
  }).join("");
  // An evaluation that is in no lifetime (no timed result and a control that hit, or one that is pooled without
  // standing for its setting) is still on the page; one that is pooled is marked so.
  const named = new Set(record.lifetimes.flatMap((item) => item.evaluation_ids));
  const others = cache.evaluations.filter((run) => !named.has(run.id));
  const rest = others.length
    ? `<tbody class="profile"><tr><th scope="rowgroup">Other evaluations</th><td class="profile-facts" colspan="${1 + columns.length}"><span class="muted">In no lifetime</span></td></tr></tbody><tbody class="item others">${others.map((run) => runRow(run, today, columns, inPool.has(run.id) ? COUNTS : "")).join("")}</tbody>`
    : "";
  return `<div class="scroll"><table class="facts heat lifetimes stack-tablet"><caption class="sr-only">The cache evaluations of this entry, by retention</caption><thead><tr><th scope="col" rowspan="2">Lifetime</th><th scope="col" rowspan="2">Client</th><th scope="colgroup" colspan="${columns.length}" class="span"><span class="sr-only">Time since the prompt was cached · served from the cache, in percent, with hits/checks</span></th></tr><tr>${heatHead(columns)}</tr></thead>${body}${rest}</table></div>
<p class="legend"><span class="legend-head"><span class="heat-key most" aria-hidden="true">67<small>2/3</small></span> Checks served from the cache, in percent and as hits/checks, by time since the prompt was cached</span><span><span class="heat-key all">100</span> All</span><span><span class="heat-key most">67</span> Half or more</span><span><span class="heat-key few">33</span> Fewer</span><span><span class="heat-key none">0</span> None</span><span><span class="heat-key skip">·</span> Not checked at that age</span><span><a href="/docs/methodology/#evaluations">Methodology</a></span></p>`;
}
