// The page at /docs/proof/, "How we know" (RP-06): the reliability proof report as one table, a row per model on a
// route, a cell per quantity, each cell with its status, its value and what the value rests on. Presentation only:
// every value, date, link, count and status is a field of the report (`buildProofReport`, src/core/v3/proof-report.ts),
// built directly from the publication's build artifacts. Nothing here reads a dataset, and no sentence says
// how the report turned out: the words are the names of things, and the numbers are the report's.
//
// The rows can be narrowed without a script: the choice is a radio button, and the stylesheet hides what does not
// match (`.proof:has(#pf-…:checked)`, src/styles/proof.css). Each row, subgroup and group names what it holds in
// `data-has`, so that a rule needs no look inside it.
import { entryHref, escapeHtml as e, exact, usd } from "./format.ts";
import { lifetimeWords } from "./safe-view.ts";
import {
  CELL_STATUSES,
  PROOF_QUANTITIES,
  type CacheCell,
  type CellStatus,
  type DevinCheckReportSummary,
  type DocumentedEvidence,
  type LimitCell,
  type PriceCell,
  type ProofCell,
  type ProofGroupReport,
  type ProofQuantity,
  type ProofReport,
  type ProofRow,
  type ProviderDocsPageMatch,
  type StatusCounts,
} from "./v3/proof-report.ts";

export const PROOF = "/docs/proof/";
export const PROOF_TITLE = "How we know";
export const PROOF_DESCRIPTION = "The proof table of providers.dev: for each model and route in scope, the price, the context window, the maximum output and the cache lifetimes, each with its status, its source, its date and a link to the evidence.";

/** A status as the page names it, and what it means. The meaning is the rule, never a result. */
const STATUS: Readonly<Record<CellStatus, { label: string; meaning: string }>> = {
  proved: {
    label: "Proved",
    meaning: 'The value rests on evidence that meets the bar. A price or a limit: the provider\'s own page, confirmed against the live page within the staleness window. A cache lifetime: runs through every client the route requires, each meeting the <a href="/docs/methodology/#proven">proof bar</a>.',
  },
  explained: {
    label: "Explained",
    meaning: "Not proved, and the cell says why: a pending measurement, a cache run that does not meet the bar yet (its open points are listed), a probe-measured limit (measured limits carry no proof; see methodology), a hand-cited value not yet confirmed by an automated live-page check, a long cache option with none documented, a value the provider states nowhere, or a value providers.dev withholds.",
  },
  documented: {
    label: "Documented",
    meaning: "A cache lifetime nobody measured, stated by the provider's confirmed page within the staleness window or by a dated citation.",
  },
  documented_unchecked: {
    label: "Documented, unchecked",
    meaning: "Stated by a provider's page that the check of the live pages has not confirmed, or whose confirmation is older than the staleness window. The page and the day it was read are shown.",
  },
  secondary: {
    label: "Secondary",
    meaning: "Known second-hand only, from a catalog such as models.dev or pi.dev. providers.dev has neither read it on the provider's page nor measured it.",
  },
  disagrees: {
    label: "Disagrees",
    meaning: "Two sources state different values and nothing proves either, or the provider's live page no longer says what was read. The cell shows what each states.",
  },
  missing: {
    label: "Missing",
    meaning: "No source states a value, and nothing explains why.",
  },
  not_applicable: {
    label: "Not applicable",
    meaning: "The quantity does not exist for this model or on this route.",
  },
};

/** A quantity as its column names it; the API's name stands under it. */
const QUANTITY: Readonly<Record<ProofQuantity, string>> = {
  price: "Price",
  input_window: "Context window",
  max_output: "Max output",
  cache_short: "Cache, short",
  cache_long: "Cache, long",
};

const SCOPE_WORDS = { window: "The window the input and the response share", accepted_input: "The largest input a request was seen to accept", input_cap: "A cap on the input alone" } as const;
const SCOPE_SHORT = { window: "window", accepted_input: "accepted input", input_cap: "input cap" } as const;
const BASIS_WORDS = { reference: "The API list price of the same model, as a reference", in_plan: "In plan: no price per use" } as const;
const NO_REFERENCE_WORDS = { no_api_model: "None: the model has no API entry of its own", not_listed: "None: its API model is not in the catalog", unpriced: "None: its API entry has no price", not_established: "None: its API model is not established" } as const;
const CHECK_WORDS = { confirmed: "Confirmed", unchecked: "Unchecked", unreadable: "Unreadable", differs: "Differs" } as const;
const CONFLICT = "Sources differ";
const DRIFT = "pi.dev differs";

const mark = (status: CellStatus): string => `<span class="pmark ${status}">${STATUS[status].label}</span>`;
const day = (date: string): string => `<span class="date">${e(date)}</span>`;
const code = (text: string): string => `<code>${e(text)}</code>`;
const isSafeHttpUrl = (url: string): boolean => /^https?:\/\//i.test(url.trim());
const outside = (url: string, text: string, cls?: string): string => {
  const trimmed = url.trim();
  if (!isSafeHttpUrl(trimmed)) return code(url);
  return `<a${cls ? ` class="${cls}"` : ""} href="${e(trimmed)}" rel="noopener">${e(text)}</a>`;
};
const plural = (count: number, one: string, many: string): string => `${exact(count)} ${count === 1 ? one : many}`;
const andList = (items: readonly string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);
const upperFirst = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

/** The site a page is on, as its link reads; the whole address stands in the cell's fold. */
function host(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** The file a raw result is, as its link reads. */
const fileName = (url: string): string => url.split(/[?#]/)[0]!.split("/").filter(Boolean).at(-1) ?? url;

const entryLink = (ref: string, anchor = ""): string => `<a href="${e(entryHref(ref))}${anchor}">${code(ref)}</a>`;

/** When a page of a provider's documentation was confirmed, or what its check says instead. */
function docsDates(page: ProviderDocsPageMatch): string {
  if (page.page_status === "confirmed" && page.confirmed !== null) return `confirmed ${day(page.confirmed)}`;
  return `${e(CHECK_WORDS[page.page_status].toLowerCase())}, read ${day(page.read)}`;
}

type Fact = readonly [term: string, html: string];
const facts = (items: readonly Fact[]): string => (items.length === 0 ? "" : `<dl class="pfacts">${items.map(([term, html]) => `<div><dt>${e(term)}</dt><dd>${html}</dd></div>`).join("")}</dl>`);

/** The page of a provider's documentation behind a value: its address in full, and the days of its check. */
function docsFacts(page: ProviderDocsPageMatch): Fact[] {
  return [
    ["Page", outside(page.url, page.url, "plong")],
    ["Read", day(page.read)],
    ["Confirmed", page.confirmed === null ? "Not yet" : day(page.confirmed)],
    ["Check of the live page", CHECK_WORDS[page.page_status]],
  ];
}

/**
 * What a cell's value rests on: a provider's checked page with the days of its check, else the address in full and
 * its date. A value with no address has nothing to add to the line under it, which names the source and the day.
 */
function sourceFacts(cell: ProofCell): Fact[] {
  if (cell.provider_docs_page !== null) return docsFacts(cell.provider_docs_page);
  if (cell.evidence_url === null) return [];
  return [
    [cell.source === "measured" ? "Raw result" : "Page cited", outside(cell.evidence_url, cell.evidence_url, "plong")],
    ...(cell.date !== null ? [[cell.source === "measured" ? "Measured" : "Cited", day(cell.date)] as const] : []),
  ];
}

/** What another source states beside the cell's value, with where and when. */
function alsoStated(doc: DocumentedEvidence, unit: "tokens" | "seconds"): string {
  const value = unit === "seconds" ? `${lifetimeWords(doc.value, doc.source)} (${exact(doc.value)} s)` : `${exact(doc.value)} tokens${doc.scope ? `, ${SCOPE_SHORT[doc.scope]}` : ""}`;
  const where = doc.evidence_url !== null ? ` · ${outside(doc.evidence_url, host(doc.evidence_url))}` : "";
  const when = doc.provider_docs_page ? ` · ${docsDates(doc.provider_docs_page)}` : doc.date ? ` · ${day(doc.date)}` : "";
  return `${e(value)}, ${e(doc.source_label)}${where}${when}`;
}

/** The line under a value: the source by its name, a link to what it rests on, and its date. */
function basisLine(cell: ProofCell): string {
  if (cell.source === null) return "";
  const parts = [e(cell.source_label ?? cell.source)];
  if (cell.evidence_url !== null) parts.push(outside(cell.evidence_url, cell.source === "measured" ? "raw result" : host(cell.evidence_url)));
  if (cell.provider_docs_page !== null) parts.push(docsDates(cell.provider_docs_page));
  else if (cell.date !== null) parts.push(day(cell.date));
  return `<p class="pbasis">${parts.join(" · ")}</p>`;
}

const isCache = (cell: ProofCell): cell is CacheCell => cell.quantity === "cache_short" || cell.quantity === "cache_long";
const isLimit = (cell: ProofCell): cell is LimitCell => cell.quantity === "input_window" || cell.quantity === "max_output";

/**
 * Why a cell is not proved, in sight under its value: the measurement it waits for, the first open point of a run that
 * does not meet the bar (the others are in the fold), or the report's own sentence. A proved cell and one that is
 * known second-hand say nothing here: the line above names the source.
 */
function whyLine(cell: ProofCell): string {
  if (cell.status === "proved") return "";
  if (cell.status === "secondary" || cell.status === "disagrees") {
    return cell.pending_note !== null ? `<p class="pwhy">${e(sentence(cell.pending_note.note))}</p>` : "";
  }
  const lines: string[] = [];
  if (cell.pending_note !== null) lines.push(e(sentence(cell.pending_note.note)));
  if (isCache(cell) && cell.proof !== null && !cell.proof.met && cell.proof.unmet_reasons.length > 0) {
    const [first, ...rest] = cell.proof.unmet_reasons;
    lines.push(`Not proven: ${e(first!)}${rest.length > 0 ? `, and ${exact(rest.length)} more` : ""}.`);
  } else if (cell.pending_note === null) lines.push(e(sentence(cell.summary)));
  return lines.map((line) => `<p class="pwhy">${line}</p>`).join("");
}

function priceFacts(cell: PriceCell, ref: string): Fact[] {
  const rate = (label: string, value: number | null): string[] => (value === null ? [] : [`${label} ${usd(value)}`]);
  const writes = Object.entries(cell.cache_write).flatMap(([lifetime, value]) => (value === null ? [] : [`${usd(value)} (${lifetime})`]));
  const rates = [...rate("Input", cell.input), ...rate("Output", cell.output), ...rate("Cache read", cell.cache_read), ...(writes.length > 0 ? [`Cache write ${writes.join(", ")}`] : [])];
  return [
    ...(rates.length > 0 ? [["Rates, $ per 1M tokens", e(rates.join(" · "))] as const] : []),
    ...(cell.other_meters.length > 0 ? [["Other meters", cell.other_meters.map(code).join(", ")] as const] : []),
    ...(cell.conditional ? [["Conditional rates", `<a href="${e(entryHref(ref))}#price">On the entry's page</a>`] as const] : []),
    ...(cell.basis !== null && cell.basis !== "per_use" ? [["Whose price", BASIS_WORDS[cell.basis]] as const] : []),
    ...(cell.price_from !== null ? [["Price taken from", entryLink(cell.price_from, "#price")] as const] : []),
    ...(cell.api_reference !== null && cell.api_reference !== cell.price_from ? [["API model", entryLink(cell.api_reference)] as const] : []),
    ...(cell.reference_unknown_reason !== null ? [["API model", NO_REFERENCE_WORDS[cell.reference_unknown_reason]] as const] : []),
    ...sourceFacts(cell),
  ];
}

function limitFacts(cell: LimitCell): Fact[] {
  // A stated context below the measured input is what the provider lists; otherwise it is the window the input shares.
  const context = cell.context_window_tokens === null ? [] : [[cell.tokens !== null && cell.context_window_tokens < cell.tokens ? "Listed context" : "Shared window", `${exact(cell.context_window_tokens)} tokens`] as const];
  return [
    ...(cell.scope !== null ? [["What it counts", SCOPE_WORDS[cell.scope]] as const] : []),
    ...(cell.refused_tokens !== null ? [["Refused at", `${exact(cell.refused_tokens)} tokens`] as const] : []),
    ...context,
    ...(cell.measured_client !== null ? [["Measured through", e(cell.measured_client.label ?? cell.measured_client.client)] as const] : []),
    ...sourceFacts(cell),
    ...(cell.documented_evidence !== null ? [["Also stated", alsoStated(cell.documented_evidence, "tokens")] as const] : []),
  ];
}

function cacheFacts(cell: CacheCell): Fact[] {
  const { proof } = cell;
  const names = (clients: readonly { label: string }[]): string => e(andList(clients.map((client) => client.label)));
  const run: Fact[] = proof === null ? [] : [
    ...(proof.asked_parameter !== null ? [["Request setting", `${code(proof.asked_parameter)}${proof.asked_value !== null ? ` = ${code(proof.asked_value)}` : ""}`] as const] : []),
    ...(proof.prompt_tokens.length > 0 ? [["Prompt size", `${e(andList(proof.prompt_tokens.map(exact)))} tokens`] as const] : []),
    ...(proof.measured_date !== null ? [["Measured", day(proof.measured_date)] as const] : []),
    ...(proof.clients_present.length > 0 ? [[proof.met ? "Proven through" : "Meets the bar through", names(proof.clients_present)] as const] : []),
    ...(proof.clients_missing.length > 0 ? [["Not yet through", names(proof.clients_missing)] as const] : []),
    ...(proof.not_applicable.length > 0 ? [["Does not apply to", e(andList(proof.not_applicable.map((client) => `${client.label} (${client.why})`)))] as const] : []),
    ...(proof.unmet_reasons.length > 0 ? [["Open points", `<ul>${proof.unmet_reasons.map((reason) => `<li>${e(upperFirst(reason))}</li>`).join("")}</ul>`] as const] : []),
    ...(proof.evidence_urls.length > 0 ? [[proof.evidence_urls.length === 1 ? "Raw result" : "Raw results", proof.evidence_urls.map((url) => outside(url, fileName(url), "plong")).join(", ")] as const] : []),
  ];
  const stated = cell.documented_evidence;
  // What a source states beside a measured value; a value known from that source alone has it on its line already.
  const beside = stated !== null && (cell.source !== stated.source || stated.evidence_url !== cell.evidence_url) ? [["Also stated", alsoStated(stated, "seconds")] as const] : [];
  return [...run, ...(proof === null ? sourceFacts(cell) : []), ...beside];
}

/** A cell: its status in a word and a mark, its value, what the value rests on, and under a fold the rest of its evidence. */
function cellHtml(cell: ProofCell, row: ProofRow): string {
  const label = STATUS[cell.status].label;
  // A quantity that does not apply has no value: the status says so, and the line under it says why.
  const scope = isLimit(cell) && cell.scope !== null && cell.tokens !== null ? ` <span class="pscope">${SCOPE_SHORT[cell.scope]}</span>` : "";
  const value = cell.status === "not_applicable" || cell.display_value === label ? "" : `<p class="pv">${e(cell.display_value)}${scope}</p>`;
  // A login's price is the API's list price of the same model, shown as a reference: said in sight, with the entry it is from.
  const reference = cell.quantity === "price" && cell.price_from !== null ? `<p class="pbasis">API list price, as a reference, of ${entryLink(cell.price_from, "#price")}</p>` : cell.quantity === "price" && cell.basis === "in_plan" ? `<p class="pbasis">${BASIS_WORDS.in_plan}</p>` : "";
  const conflict = cell.disagreement_note !== null ? `<p class="pwarn"><strong>${CONFLICT}.</strong> ${e(sentence(upperFirst(cell.disagreement_note.replace(/^Sources disagree:\s*/, ""))))}</p>` : cell.agreement === "differ" ? `<p class="pwarn"><strong>${CONFLICT}.</strong></p>` : "";
  const drift = cell.client_drift ? `<p class="pflag"><span class="origin pi">${DRIFT}</span></p>` : "";
  const list = cell.quantity === "price" ? priceFacts(cell, row.ref) : isLimit(cell) ? limitFacts(cell) : cacheFacts(cell as CacheCell);
  const fold = list.length === 0 ? "" : `<details class="pev"><summary aria-label="Evidence: ${e(QUANTITY[cell.quantity])}, ${e(row.name)}, ${e(row.route_label)}"><span>Evidence</span></summary>${facts(list)}</details>`;
  const attrs = `${cell.agreement === "differ" ? " data-conflict" : ""}${cell.client_drift ? " data-drift" : ""}`;
  return `<td data-label="${e(QUANTITY[cell.quantity])}" data-s="${cell.status}"${attrs}><div class="phead">${mark(cell.status)}${value}</div>${reference}${basisLine(cell)}${conflict}${drift}${whyLine(cell)}${fold}</td>`;
}

/** What a row holds, as the stylesheet's rules for narrowing the table read it: each status of its cells, and its marks. */
function rowHas(row: ProofRow): string[] {
  const cells = PROOF_QUANTITIES.map((quantity) => row.cells[quantity]);
  return [...new Set([...cells.map((cell) => cell.status as string), ...(row.green ? ["green"] : []), ...(cells.some((cell) => cell.agreement === "differ") ? ["conflict"] : []), ...(cells.some((cell) => cell.client_drift) ? ["drift"] : [])])];
}
const hasOf = (rows: readonly ProofRow[]): string => [...new Set(rows.flatMap(rowHas))].join(" ");

function rowHtml(row: ProofRow, subgroupLabel: string | null): string {
  const name = row.present ? `<a href="${e(entryHref(row.ref))}">${e(row.name)}</a>` : e(row.name);
  const about = [
    ...(row.route_label !== subgroupLabel ? [e(row.route_label)] : []),
    ...(row.type !== null && row.type !== "chat" ? [e(row.type)] : []),
    ...(row.release_date !== null ? [`released ${day(row.release_date)}`] : []),
    ...(row.intentionally_unlisted ? ["not listed on purpose"] : !row.present ? ["not in the dataset"] : []),
  ];
  const flags = `${row.has_disagreement_warning && row.status !== "disagrees" ? ` <span class="pchip warn">${CONFLICT}</span>` : ""}${row.has_client_drift ? ` <span class="origin pi">${DRIFT}</span>` : ""}`;
  return `<tr class="proof-row" id="${e(row.ref)}" data-has="${rowHas(row).join(" ")}"><th scope="row">${name}<div class="id">${code(row.ref)}</div>${about.length > 0 ? `<div class="hint">${about.join(" · ")}</div>` : ""}<p class="prow"><span class="hint">Row</span> ${mark(row.status)}${flags}</p>${row.override_notice !== null ? `<p class="pnote">${e(sentence(upperFirst(row.override_notice)))}</p>` : ""}</th>${PROOF_QUANTITIES.map((quantity) => cellHtml(row.cells[quantity], row)).join("")}</tr>`;
}

const HEAD = `<thead><tr><th scope="col">Model and route</th>${PROOF_QUANTITIES.map((quantity) => `<th scope="col">${QUANTITY[quantity]} ${code(quantity)}</th>`).join("")}</tr></thead>`;

/** The statuses that have a cell anywhere in the report: those the tables of counts have a column for. */
const present = (counts: StatusCounts): CellStatus[] => CELL_STATUSES.filter((status) => counts[status] > 0);

/** Cells by status as a bar: each status a stretch as long as its count. Drawn for the eye; the numbers stand beside it. */
function bar(counts: StatusCounts, size = ""): string {
  const parts = present(counts).map((status) => `<i class="${status}" style="flex-grow:${counts[status]}"></i>`).join("");
  return `<span class="proof-bar${size}" aria-hidden="true">${parts}</span>`;
}

/** The rows of a group: under a heading for each subgroup where it has several, in the report's order. */
function subgroups(group: ProofGroupReport): { label: string | null; rows: ProofRow[] }[] {
  const labels = new Set(group.rows.map((row) => row.subgroup_label ?? ""));
  if (labels.size < 2 || labels.has("")) return group.rows.length > 0 ? [{ label: null, rows: group.rows }] : [];
  const out: { label: string | null; rows: ProofRow[] }[] = [];
  for (const row of group.rows) {
    const last = out.at(-1);
    if (last && last.label === row.subgroup_label) last.rows.push(row);
    else out.push({ label: row.subgroup_label, rows: [row] });
  }
  return out;
}

function groupHtml(group: ProofGroupReport): string {
  const { summary } = group;
  const notes = group.route_notes.length === 0 ? "" : `<ul class="proof-routes">${group.route_notes.map((note) => `<li><strong>${e(note.route_label)}</strong> ${code(note.route)} ${e(sentence(note.note))}</li>`).join("")}</ul>`;
  const tables = subgroups(group).map(({ label, rows }) => `<div class="proof-sub" data-has="${hasOf(rows)}">${label !== null ? `<h4>${e(label)} <span class="hint">${plural(rows.length, "row", "rows")}</span></h4>` : ""}<div class="scroll"><table class="facts proof-table stack-tablet">${HEAD}<tbody>${rows.map((row) => rowHtml(row, label)).join("")}</tbody></table></div></div>`).join("");
  return `<section class="proof-group" id="${e(group.id)}" data-has="${hasOf(group.rows)}"><div class="proof-group-head"><h3>${e(group.title)}</h3>${bar(summary.cells_by_status, " small")}</div>
<p class="hint">${plural(summary.rows, "row", "rows")} · ${exact(summary.green_rows)} proved in every cell · ${exact(summary.green_or_explained_rows)} proved or explained in every cell</p>
${group.description !== null ? `<p class="proof-about">${e(group.description)}</p>` : ""}${notes}
${group.rows.length === 0 ? '<p class="hint">No entries in this group.</p>' : `<p class="proof-none" data-none="No row of this group matches the choice above."></p>${tables}`}</section>`;
}

/** The choices that narrow the table, each with the number of rows it leaves: counted from the rows, as the stylesheet reads them. */
function filterHtml(report: ProofReport): string {
  const has = report.groups.flatMap((group) => group.rows).map(rowHas);
  const count = (what: string): number => has.filter((list) => list.includes(what)).length;
  const choice = (id: string, label: string, rows: number, checked = false): string => `<label><input type="radio" name="proof-show" id="pf-${id}"${checked ? " checked" : ""}><span>${label} <b>${exact(rows)}</b></span></label>`;
  const statuses = present(report.summary.cells_by_status).map((status) => choice(status, mark(status), count(status)));
  const marks = [
    ...(count("green") > 0 ? [choice("green", "Proved in every cell", count("green"))] : []),
    ...(count("conflict") > 0 ? [choice("conflict", CONFLICT, count("conflict"))] : []),
    ...(count("drift") > 0 ? [choice("drift", DRIFT, count("drift"))] : []),
  ];
  return `<form class="proof-filter" aria-label="Narrow the table"><fieldset><legend>Show the rows with a cell that is</legend><div class="proof-choices">${choice("all", "Any status", has.length, true)}${statuses.join("")}</div></fieldset>${marks.length > 0 ? `<fieldset><legend>Or the rows</legend><div class="proof-choices">${marks.join("")}</div></fieldset>` : ""}</form>`;
}

/** Counts of cells in a table: a row per quantity or per group, a column per status the report has a cell of. */
function countsTable(caption: string, first: string, statuses: readonly CellStatus[], rows: readonly { head: string; before?: readonly (readonly [string, number])[]; counts: StatusCounts }[], total: { counts: StatusCounts; cells: number } | null): string {
  const extra = rows[0]?.before?.map(([label]) => label) ?? [];
  const number = (value: number): string => (value === 0 ? '<span class="muted">0</span>' : exact(value));
  const sum = (counts: StatusCounts): number => CELL_STATUSES.reduce((all, status) => all + counts[status], 0);
  const body = rows.map((row) => `<tr><th scope="row">${row.head}${bar(row.counts, " small")}</th>${(row.before ?? []).map(([label, value]) => `<td class="num" data-label="${e(label)}">${number(value)}</td>`).join("")}${statuses.map((status) => `<td class="num" data-label="${STATUS[status].label}">${number(row.counts[status])}</td>`).join("")}<td class="num" data-label="Cells">${exact(sum(row.counts))}</td></tr>`).join("");
  const foot = total === null ? "" : `<tr class="ptotal"><th scope="row">All cells</th>${statuses.map((status) => `<td class="num" data-label="${STATUS[status].label}">${number(total.counts[status])}</td>`).join("")}<td class="num" data-label="Cells">${exact(total.cells)}</td></tr>`;
  return `<div><h3>${caption}</h3><div class="scroll"><table class="facts proof-counts stack-phone"><thead><tr><th scope="col">${first}</th>${extra.map((label) => `<th scope="col" class="num">${e(label)}</th>`).join("")}${statuses.map((status) => `<th scope="col" class="num">${STATUS[status].label}</th>`).join("")}<th scope="col" class="num">Cells</th></tr></thead><tbody>${body}${foot}</tbody></table></div></div>`;
}

function glanceHtml(report: ProofReport): string {
  const { summary } = report;
  const key = present(summary.cells_by_status).map((status) => `<li>${mark(status)} <b>${exact(summary.cells_by_status[status])}</b></li>`).join("");
  const statuses = present(summary.cells_by_status);
  const byQuantity = countsTable("Cells by quantity", "Quantity", statuses, PROOF_QUANTITIES.map((quantity) => ({ head: `${QUANTITY[quantity]} ${code(quantity)}`, counts: summary.by_quantity[quantity] })), { counts: summary.cells_by_status, cells: summary.total_cells });
  const byGroup = countsTable("Cells by group", "Group", statuses, summary.by_group.map((group) => ({ head: `<a href="#${e(group.id)}">${e(group.title)}</a>`, before: [["Rows", group.rows], ["Proved in every cell", group.green_rows], ["Proved or explained", group.green_or_explained_rows]] as const, counts: group.cells_by_status })), null);
  return `<section id="proof-glance"><h2>At a glance</h2>
<dl class="stats mt-4"><div><dt>Rows in scope</dt><dd>${exact(summary.total_rows)}<small>of them ${exact(summary.present_rows)} in the dataset, ${exact(summary.missing_scope_rows)} not found</small></dd></div><div><dt>Rows proved in every cell</dt><dd>${exact(summary.green_rows)}<small>of ${exact(summary.total_rows)}; a cell that does not apply aside</small></dd></div><div><dt>Rows proved or explained in every cell</dt><dd>${exact(summary.green_or_explained_rows)}<small>of ${exact(summary.total_rows)}</small></dd></div><div><dt>Cells proved</dt><dd>${exact(summary.cells_by_status.proved)}<small>of ${exact(summary.total_cells)}</small></dd></div></dl>
<div class="proof-all"><p class="hint">All ${exact(summary.total_cells)} cells, by status</p>${bar(summary.cells_by_status)}<ul class="proof-key">${key}</ul></div>
<p class="proof-marks">${CONFLICT} in ${plural(summary.disagreement_warnings, "cell", "cells")}, in ${plural(summary.rows_with_disagreement_warning, "row", "rows")}. ${DRIFT} in ${plural(summary.client_drift_cells, "cell", "cells")}, in ${plural(summary.rows_with_client_drift, "row", "rows")}.</p>
<div class="proof-two">${byQuantity}${byGroup}</div></section>`;
}

function devinCheckHtml(check: DevinCheckReportSummary | null): string {
  if (check === null) return "";
  const link = outside(check.source_url, host(check.source_url));
  if (check.status === "confirmed" && check.fresh) {
    return `<p class="hint mt-3">Devin price check (${link}): confirmed ${day(check.checked_at)} (${exact(check.matched)} of ${plural(check.checked, "entry", "entries")} matched).</p>`;
  }
  if (check.status === "differs" && check.fresh) {
    return `<p class="hint mt-3">Devin price check (${link}): differs on ${day(check.checked_at)} (${exact(check.matched)} of ${plural(check.checked, "entry", "entries")} matched).</p>`;
  }
  if (check.stale) {
    return `<p class="hint mt-3">Devin price check (${link}): stale check from ${day(check.checked_at)} (older than the staleness window).</p>`;
  }
  if (!check.fresh) {
    return `<p class="hint mt-3">Devin price check (${link}): check dated ${day(check.checked_at)} is ahead of this dataset.</p>`;
  }
  return `<p class="hint mt-3">Devin price check (${link}): unreadable on ${day(check.checked_at)}.</p>`;
}

function checksHtml(report: ProofReport): string {
  const { provider_docs_pages: pages } = report.summary;
  const check = report.client_consistency;
  const sets = report.provider_docs.map((set) => `<li>${e(set.name)} ${code(set.id)}, ${plural(set.pages.length, "page", "pages")}, for ${set.providers.map(code).join(", ")}</li>`).join("");
  const rows = report.provider_docs.flatMap((set) => set.pages.map((page) => `<tr><th scope="row">${outside(page.url, page.url, "plong")}</th><td data-label="Set">${e(set.name)}</td><td data-label="Read">${day(page.read)}</td><td data-label="Confirmed">${page.confirmed === null ? "Not yet" : day(page.confirmed)}</td><td data-label="Check">${CHECK_WORDS[page.status]}</td></tr>`)).join("");
  const docs = report.provider_docs.length === 0
    ? '<p class="hint">No set of a provider\'s documentation is registered.</p>'
    : `<p class="proof-figure"><b>${exact(pages.confirmed)}</b> of ${plural(pages.total, "page", "pages")} confirmed against the live page</p>
<p class="hint">Unchecked ${exact(pages.unchecked)} · Unreadable ${exact(pages.unreadable)} · Differs ${exact(pages.differs)}</p>
<ul class="proof-list">${sets}</ul>
<details class="proof-pages"><summary>Every page, with the days it was read and confirmed</summary><div class="scroll mt-3"><table class="facts stack-phone"><thead><tr><th scope="col">Page</th><th scope="col">Set</th><th scope="col">Read</th><th scope="col">Confirmed</th><th scope="col">Check</th></tr></thead><tbody>${rows}</tbody></table></div></details>`;
  const examples = check.examples_case_count === null ? "" : `<p class="hint">Worked examples every client is tested with: <a href="/api/v3/examples.json">${plural(check.examples_case_count, "case", "cases")}</a>${check.examples_sha256 !== null ? `, SHA-256 <code class="break">${e(check.examples_sha256)}</code>` : ""}</p>`;
  const command = (text: string): string => `<p class="proof-command">${code(text)}<button type="button" class="copy" data-copy="${e(text)}">Copy</button></p>`;
  const postponed = report.postponed.length === 0 ? "" : `<div class="proof-card"><h3>Not in the table</h3><ul class="proof-list">${report.postponed.map((item) => `<li><strong>${e(item.title)}</strong> ${item.providers.map(code).join(", ")}: ${e(sentence(item.note))}</li>`).join("")}</ul></div>`;
  return `<section id="proof-checks"><h2>The checks behind the table</h2><div class="proof-cards">
<div class="proof-card"><h3>The providers' own pages</h3><p class="hint">A value read off a provider's page counts as proved only while a look at the live page confirms it. <a href="/api/v3/meta"><code>/api/v3/meta</code></a> tracks <code>sources.provider_docs</code>.</p>${docs}${devinCheckHtml(report.devin_check)}</div>
<div class="proof-card"><h3>The clients read the same values</h3><p class="hint">One command checks that ${andList(["providers.dev", ...check.clients].map(code))} read the same values from this dataset. It is run on demand with the clients' checkouts, not when the site is built, so this page states no result for it.</p>${command(check.command)}<p class="hint">The dataset's headers only, against a local build:</p>${command(check.offline_command)}${examples}</div>
${postponed}</div></section>`;
}

function legendHtml(): string {
  return `<section id="proof-statuses"><h2>What each status means</h2>
<dl class="proof-legend">${CELL_STATUSES.map((status) => `<div><dt>${mark(status)}</dt><dd>${STATUS[status].meaning}</dd></div>`).join("")}<div><dt><span class="pchip warn">${CONFLICT}</span></dt><dd>A warning on a cell whose sources contradict each other. A proved value keeps its status and carries the warning, with what each source states.</dd></div><div><dt><span class="origin pi">${DRIFT}</span></dt><dd>Pi's catalog states another value than the one published here, so a client that reads Pi's catalog alone would use that one.</dd></div></dl>
<p class="hint mt-3">A row's own status is that of its weakest cell. A price is input / output, in US dollars per million tokens. How a value is chosen among its sources is in the <a href="/docs/methodology/#safe-values">methodology</a>.</p></section>`;
}

/** The page: what it is, the report's counts, the checks it rests on, the statuses, then the table, group by group. */
export function proofHtml(report: ProofReport): string {
  const contents = [["proof-glance", "At a glance"], ["proof-checks", "The checks behind the table"], ["proof-statuses", "What each status means"], ...report.groups.map((group) => [group.id, `${group.title} (${exact(group.rows.length)})`] as const)];
  return `<div class="proof"><header class="prose"><h1>${PROOF_TITLE}</h1>
<p class="lead !mt-3">One table: every model in scope on each of its routes, with its price, its limits and its cache lifetimes. Each cell gives the value, what it rests on, the day that was read, confirmed or measured, and a link to it. A cell is marked proved only where its evidence meets the bar; every other cell says what it is instead.</p>
<p>For a walkthrough of a disputed limit, a cache price and a measured lifetime, read <a href="/articles/how-we-know/">How providers.dev knows</a>.</p>
<p class="hint mt-3">Dataset <code>${e(report.dataset_version)}</code> · <a href="/#dataset">Version and publication</a> · <a href="${PROOF}index.html.md">This page as markdown</a> · Built from the same publication served by <a href="/docs/api/">the public API</a> (<code>/api/v3/</code>), together with build-time citations, evaluations, explanations for unknown cache lifetimes, and a stored comparison of Devin prices where available.</p></header>
<nav class="toc toc-inline" aria-label="On this page"><p>On this page</p>${contents.map(([id, label]) => `<a href="#${e(id)}">${e(label)}</a>`).join("")}</nav>
${glanceHtml(report)}
${checksHtml(report)}
${legendHtml()}
<section id="proof-table"><h2>The table</h2>${filterHtml(report)}
${report.groups.map(groupHtml).join("\n")}</section></div>`;
}
