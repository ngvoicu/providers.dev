// "Used by" on an entry's page: who reads the entry from providers.dev, and what they receive for it. Stock Pi never
// calls providers.dev. Three tools do, and only through `/api/v3/readings/<provider>`: pi-cache-keeper (it applies
// eligible values for available models of Pi's own providers), pi-provimux (it registers the models of Provimux in
// Pi) and Provimux (the gateway). The values are printed as that reading has them, each with its published stamp, and
// where one is not the value the page shows above, the row says so. Nothing here re-ranks a source or works out a value.
import type { Summary } from "../entries.ts";
import { duration, escapeHtml as e, exact, plural, usdUnrounded, type Today } from "../format.ts";
import { allAgesDetail, lifetimeWords, measuredInsideSummary, originCell, originOf, priceOriginOf, safeText, type Origin } from "../safe-view.ts";
import { VALUE_SOURCES, type SafeValue, type ValueSource } from "../safe.ts";
import type { Predicate, ReadingJSON } from "../v3/contract.ts";
import type { PairJSON, WithheldJSON } from "../v3/internal-contract.ts";
import { expandCache } from "../v3/select.ts";

/** One reading of `/api/v3/readings/<provider>`: an entry, or a listing-only model. */
export type Reading = ReadingJSON;
type Stamp = { source: string | null; date: string | null };

/** What the page knows of the entry's reading in `/api/v3/readings/<provider>`, plus derived Pi pairs and withheld explanations. */
export interface UsedBy {
  /** The entry's reading in `/api/v3/readings/<provider>`. */
  reading: Reading;
  /** Pi lookup pairs derived from `meta.directory.pi_routes` and `[reading.model, ...(reading.variants ?? [])]`. */
  pi: readonly PairJSON[];
  /** Build-time withheld rate explanations (not on the public v3 wire). */
  withheld?: readonly WithheldJSON[];
}

const SIGN_IN = { api_key: "API key", login: "login" } as const;

/** The three tools, what each reads of a reading and what it does with it. The same words on every entry. */
const TOOLS = [
  {
    name: "pi-cache-keeper",
    kind: "Pi extension, for Pi's own providers",
    does: "Can write the context window (<code>contextWindow</code>), maximum output (<code>maxTokens</code>), price (<code>cost</code>, where all four text rates are known) and cache lifetimes (<code>promptCache</code>) into Pi's <code>models.json</code>. Uses the readings for Pi's cache countdown, compaction and keep-warm.",
  },
  {
    name: "pi-provimux",
    kind: "Pi extension, for models through Provimux",
    does: "Registers each Provimux model in Pi from the entries it routes to: <code>limits</code>, <code>price</code>, the effort levels, the service tiers and the name, and <code>cache.profiles.*.rely_on_s</code> as <code>promptCache</code> only where the gateway adds that lifetime.",
  },
  {
    name: "Provimux",
    kind: "Gateway",
    does: "Records which entry answered a request, prices Savings receipts from <code>price</code> (keeping its source and date), shows <code>limits</code> in the Console's model routes, and keeps a copy of the readings for pi-provimux.",
  },
] as const;

/** Where the entry stands with Pi's own providers: the pairs derived for its reading, or none. */
function pairing(usedBy: UsedBy | undefined): string {
  if (!usedBy) return '<span class="muted">Not in this build\'s readings</span>';
  if (usedBy.pi.length === 0) return "<strong>No direct Pi pair.</strong> pi-cache-keeper writes nothing for this entry; it reaches Pi only as a Provimux model, through pi-provimux.";
  // One line per Pi model, with every way of signing in that reaches it.
  const models = new Map<string, { provider: string; model: string; ways: string[] }>();
  for (const pair of usedBy.pi) {
    const key = `${pair.provider}\n${pair.model}`;
    const item = models.get(key) ?? { provider: pair.provider, model: pair.model, ways: [] };
    item.ways.push(SIGN_IN[pair.sign_in]);
    models.set(key, item);
  }
  const lines = [...models.values()].map((item) => `Pi's <code>${e(item.provider)}</code> provider (${e(item.ways.join(", "))}), model <code>${e(item.model)}</code>`);
  return `<strong>Paired to Pi.</strong> ${lines.join("; ")}. When the model is available in Pi and pi-cache-keeper is enabled with model data, it applies eligible values from <code>/api/v3/readings</code>. If a sign-in route reaches several providers, it combines their readings conservatively. The table below shows this entry's own reading.`;
}

const LISTING = { name: "Provider's model listing", title: "Imported, not checked: the provider's own model listing, which is not a source of a safe value." };

/**
 * The Source cell of a value as the reading stamps it: a source of the page's, or the provider's model listing. `page`
 * is the origin of the page's own value: where the stamp names the same source, its evidence names the provider's
 * documentation as the page does ("Anthropic docs").
 */
function stampCell(stamp: Stamp, notes: readonly string[], today: Today, page?: Origin): string {
  if (stamp.source === "listing") {
    const date = stamp.date === null ? '<span class="date muted">date unknown</span>' : `<span class="date">${e(stamp.date)}</span>`;
    return `<td class="origin-cell span-row" data-label="Source"><div class="origin-main"><span class="origin-src">${LISTING.name}</span> · ${date}</div><div class="trust imported" title="${e(LISTING.title)}">Imported, not checked</div>${notes.length ? `<div class="origin-others">${notes.join(" · ")}</div>` : ""}</td>`;
  }
  const source = stamp.source !== null && (VALUE_SOURCES as readonly string[]).includes(stamp.source) ? (stamp.source as ValueSource) : null;
  const origin: Origin = { source, date: stamp.date, evidence_url: page && page.source === source ? page.evidence_url : null };
  if (source === null && notes.length) return `<td class="origin-cell span-row" data-label="Source"><span class="muted">—</span><div class="origin-others">${notes.join(" · ")}</div></td>`;
  return originCell(origin, notes, today);
}

/** A token limit as received: "1,048,576 tokens", "at least 921,511 tokens", Unknown. */
const tokens = (value: number | null, atLeast: boolean): string => (value === null ? '<span class="unknown">Unknown</span>' : `${atLeast ? '<span class="bound">at least</span> ' : ""}${exact(value)} <span class="unit">tokens</span>`);

/** Where a received value is not the value the page shows above: what the page shows. */
const notOnPage = (page: SafeValue): string => `<span class="differs">Not the value above: the page shows ${page.value === null ? "Unknown" : safeText(page).replace(/<[^>]+>/g, "")}</span>`;

/** The words of the request facts a price rule is keyed by. */
const FACT_WORDS: Readonly<Record<string, string>> = {
  billing_mode: "billing", api: "API", service_tier: "service tier", batch: "batch", context_tokens_gt: "context size", region: "region",
  cache_hint: "cache lifetime asked", request_option: "request option", utc_window: "time of day", date_range: "date",
};

/** A text rate card: "Input $3 · Output $15 · Cache read $0.15 · Cache write $0.083333", per 1M tokens. */
function card(value: NonNullable<NonNullable<NonNullable<Reading["price"]>["text"]>[number]["value"]>): string {
  const money = (amount: number | null): string => (amount === null ? "Unknown" : usdUnrounded(amount));
  const writes = Object.entries(value.cache_write ?? {});
  const write = writes.length === 0 ? "" : ` · Cache write ${writes.map(([key, amount]) => `${money(amount)}${key === "*" ? "" : ` (${e(key)})`}`).join(", ")}`;
  return `Input ${money(value.input)} · Output ${money(value.output)} · Cache read ${money(value.cache_read)}${write} <span class="unit">per 1M tokens</span>`;
}

/** A withheld rate may still be available outside its date range or UTC window. */
function withheldScope({ date_range, utc_window, context_tokens_gt, ...facts }: Predicate): string {
  const parts: string[] = [];
  if (date_range?.from) parts.push(`from ${date_range.from}`);
  if (date_range?.until) parts.push(`before ${date_range.until}`);
  if (utc_window) {
    const time = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
    const days = utc_window.days.map((day) => ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][day - 1]);
    parts.push(`${days.join(", ")} ${time(utc_window.start)}–${time(utc_window.end)} UTC`);
  }
  if (context_tokens_gt !== undefined) parts.push(`above ${exact(context_tokens_gt)} tokens`);
  for (const [key, value] of Object.entries(facts)) parts.push(`${FACT_WORDS[key] ?? key} = ${value}`);
  return parts.join(", ");
}

/** Group meters that are withheld under the same conditions, keeping the unsupported fields beside each meter. */
function withheldText(withheld: readonly WithheldJSON[]): string {
  const groups = new Map<string, string[]>();
  for (const { when, meter, fields } of withheld) {
    const scope = withheldScope(when);
    const meters = groups.get(scope) ?? [];
    meters.push(`<code>${e(meter)}</code> (${e(fields.join(", "))})`);
    groups.set(scope, meters);
  }
  return [...groups].map(([scope, meters]) =>
    `<div class="hint"><strong>Withheld for unsupported conditions.</strong> Clients receive <code>null</code> for ${meters.join(", ")}${scope ? ` — ${e(scope)}` : ""}.</div>`
  ).join("");
}

/** One unconditional text card or a count of the rules, followed by any other meters and withheld rates. */
function priceText(reading: Reading, withheld: readonly WithheldJSON[]): string {
  const text = reading.price?.text ?? [];
  const other = reading.price?.other ?? [];
  const keys = [...new Set(text.flatMap((rule) => Object.keys(rule.when)))].map((key) => FACT_WORDS[key] ?? key);
  const value = text[0]?.value;
  const rates = keys.length ? `${plural(text.length, "text rate rule")}, by ${e(keys.join(", "))}`
    : value ? card(value) : `<span class="unknown">${other.length ? "No text rate" : "No rate"}</span>`;
  const meters = other.length ? ` · ${plural(other.length, "other meter")}` : "";
  const note = withheld.length ? withheldText(withheld) : keys.length || other.length ? " · See Price above" : "";
  return rates + meters + note;
}

/** A cache profile as received: its lifetime, a client's own lifetime, and whether any request is given it. */
function lifetimeRow(reading: Reading, kind: "short" | "long", page: SafeValue, today: Today): string {
  const label = kind === "short" ? "Cache lifetime, short" : "Cache lifetime, long";
  const cache = expandCache(reading.cache);
  const id = kind === "short" ? cache.short_profile : cache.long_profile;
  const profile = id === null ? undefined : cache.profiles[id];
  const field = id === null ? `<code>cache.${kind}_profile</code>` : `<code>cache.profiles["${e(id)}"].rely_on_s</code>`;
  if (!profile) {
    const notes = page.value === null ? [] : [notOnPage(page)];
    return `<tr><th scope="row">${label}<div class="hint">${field}</div></th><td data-label="Received"><span class="unknown">Unknown</span></td>${stampCell({ source: null, date: null }, notes, today)}</tr>`;
  }
  const seconds = profile.rely_on_s ?? null;
  const stamp: Stamp = { source: profile.source ?? null, date: profile.date ?? null };
  const value = seconds === null ? '<span class="unknown">Unknown</span>' : `<span title="${exact(seconds)} s">${lifetimeWords(seconds, stamp.source, profile.control_only === true)}</span>`;
  const inside = measuredInsideSummary(seconds, profile.hits_inside, profile.checks_inside);
  const allAges = inside ? allAgesDetail(profile.hits, profile.checks, profile.checks_inside) : null;
  const evidence = (inside ? `<div class="hint">${e(inside)}</div>` : "") + (allAges ? `<div class="hint muted">${e(allAges)}</div>` : "");
  const through = Object.entries(profile.through ?? {}).map(([client, item]) => {
    const clientInside = measuredInsideSummary(item.rely_on_s, item.hits_inside, item.checks_inside);
    const clientAll = clientInside ? allAgesDetail(item.hits, item.checks, item.checks_inside) : null;
    const detail = clientInside ? ` (${e(clientInside)}${clientAll ? `; ${e(clientAll)}` : ""})` : "";
    return `<div class="hint">Through <code>${e(client)}</code>: ${e(duration(item.rely_on_s))}${detail}</div>`;
  }).join("");
  const notes: string[] = [];
  if (seconds !== null && seconds > 0 && !cache.regimes.some((rule) => rule.value === id)) notes.push('<span class="differs">No request is given this lifetime: no rule of <code>cache.regimes</code> selects it</span>');
  if (seconds !== page.value) notes.push(notOnPage(page));
  return `<tr><th scope="row">${label}<div class="hint">${field}</div></th><td data-label="Received">${value}${evidence}${through}</td>${stampCell(stamp, notes, today, originOf(page))}</tr>`;
}

/** Effort levels from the v3 reading. An explicit empty list rules out reasoning. */
function effortText(reading: Reading): string {
  const levels = reading.effort_levels;
  if (levels === undefined) return '<span class="unknown">None stated</span>';
  const value = levels.length ? levels.map((level) => `<code>${e(level)}</code>`).join(", ") : "Reasoning unsupported";
  return !reading.apis?.length ? `${value} · ${LISTING.name}` : value;
}

/** The values the three tools receive for the entry, as its reading has them. */
function valuesTable(reading: Reading, withheld: readonly WithheldJSON[], summary: Pick<Summary, "safe">, today: Today): string {
  const safe = summary.safe;
  const limit = (key: "input_window" | "max_output", label: string): string => {
    const item = reading.limits?.[key];
    const value = item?.value ?? null;
    const stamp: Stamp = { source: item?.source ?? null, date: item?.date ?? null };
    const atLeast = item?.at_least === true;
    // The one difference the API allows itself: a limit the page leaves Unknown, filled from the provider's own model
    // listing and labelled so (`limits.<field>.source` "listing"; tests/page-api-parity.test.ts).
    const listing = stamp.source === "listing" && safe[key].value === null && value !== null;
    const notes = listing
      ? [`<span class="differs">The page shows Unknown: no source of a safe value states one. Clients get the provider's own model listing's figure, labelled <code>listing</code>; a listing is not a source of a safe value</span>`]
      : value !== safe[key].value ? [notOnPage(safe[key])] : [];
    return `<tr><th scope="row">${label}<div class="hint"><code>limits.${key}</code></div></th><td data-label="Received">${tokens(value, atLeast)}</td>${stampCell(stamp, notes, today, originOf(safe[key]))}</tr>`;
  };
  const priceStamp: Stamp = { source: reading.price?.source ?? null, date: reading.price?.date ?? null };
  const priceNotes = priceStamp.source !== safe.price.source ? [`<span class="differs">Not the source above: the page's price is from ${e(safe.price.source ?? "no source")}</span>`] : [];
  const tiers = reading.service_tiers?.map((tier) => `<code>${e(tier)}</code>`).join(", ");
  const plain = (label: string, field: string, value: string): string => `<tr><th scope="row">${label}<div class="hint">${field}</div></th><td data-label="Received">${value}</td><td class="origin-cell span-row" data-label="Source"><span class="muted" title="One source, not one of the five safe values.">—</span></td></tr>`;
  return `<div class="scroll"><table class="facts safe-facts used-by-values stack-phone"><thead><tr><th scope="col">Value</th><th scope="col">Received</th><th scope="col" class="origin-head">Source</th></tr></thead><tbody>
${limit("input_window", "Context window")}
${limit("max_output", "Maximum output")}
<tr><th scope="row">Price<div class="hint"><code>price</code></div></th><td data-label="Received">${priceText(reading, withheld)}</td>${stampCell(priceStamp, priceNotes, today, priceOriginOf(safe.price))}</tr>
${lifetimeRow(reading, "short", safe.cache_short, today)}
${lifetimeRow(reading, "long", safe.cache_long, today)}
${plain("Effort levels", "<code>effort_levels</code>", effortText(reading))}
${plain("Service tiers", "<code>service_tiers</code>", tiers || '<span class="unknown">None stated</span>')}
${plain("Name", "<code>name</code>", e(reading.name))}
</tbody></table></div>`;
}

/**
 * The section Used by of an entry's page: that stock Pi does not read providers.dev; the three tools that do, what each
 * reads and does, and the entry's pairing with Pi's own providers; then the values they receive for the entry, from
 * `/api/v3/readings/<provider>`.
 */
export function usedBySection(summary: Pick<Summary, "safe">, provider: string, usedBy: UsedBy | undefined, today: Today): string {
  const path = `/api/v3/readings/${provider}`;
  const rows = TOOLS.map((tool, at) => `<tr><th scope="row">${tool.name}<div class="hint">${tool.kind}</div></th><td class="span-row" data-label="What it reads and does">${tool.does}</td><td class="span-row" data-label="For this entry">${at === 0 ? pairing(usedBy) : at === 1 ? "Where a Provimux model routes to this entry" : "Where it answers a request with this entry"}</td></tr>`).join("\n");
  return `<p class="used-by-lead">Stock Pi does not read providers.dev. Three tools do, from <a href="${e(path)}"><code>${e(path)}</code></a>, and only they pass these values on to Pi.</p>
<div class="scroll"><table class="facts used-by stack-phone"><thead><tr><th scope="col">Tool</th><th scope="col">What it reads and does</th><th scope="col">For this entry</th></tr></thead><tbody>
${rows}
</tbody></table></div>
${usedBy ? `<h3>What they receive for this entry</h3>
<p class="hint">Every value below comes from <code>${e(path)}</code>, as the tools read it, with its published source and date.</p>
${valuesTable(usedBy.reading, usedBy.withheld ?? [], summary, today)}` : ""}`;
}
