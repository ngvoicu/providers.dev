// The page at /docs/proof/, "How we know" (RP-06), and its markdown twin: what `npm run build` writes into dist/, held
// against the report it is made from. Every row, cell, status, date and link on the page is the report's; no status is
// shown as a better one; the report made from the API's answers is the one made from the published folder; the page
// says nothing about plan allowances; and nothing of it reaches the Worker.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { publishedApi } from "../scripts/lib/build-pages.ts";
import { loadProofDataset } from "../scripts/lib/proof-dataset.ts";
import { FIXED_PAGES, SITE } from "../src/core/crawl.ts";
import { entryHref, escapeHtml } from "../src/core/format.ts";
import { renderPage } from "../src/core/pages.ts";
import { PROOF, proofHtml } from "../src/core/proof-view.ts";
import { ObservedFile, type ObservedRun } from "../src/core/schema/observed.ts";
import { WORKER_PAGES } from "../src/core/served-pages.ts";
import { buildProofReport, CELL_STATUSES, DEFAULT_PROOF_SCOPE, PROOF_QUANTITIES, scopeProviders, type CellStatus, type ProofCell, type ProofReport, type ProofRow } from "../src/core/v3/proof-report.ts";
import { ROOT } from "./helpers.ts";
import { htmlText, markdownText } from "./page-text.ts";

/** No word about what a plan allows or how much of it is used. */
const FORBIDDEN_WORDS = /\b(quota|rate[- ]?limit\w*|utili[sz]\w*|exhaust\w*|reset\w*)\b/i;
// Meta puts "rate-limits" in its pricing address. Exempt only the two exact evidence links
// printed in each format, so prose, other addresses and attributes still get checked.
const metaPricing = "https://dev.meta.ai/docs/pricing-rate-limits";
const htmlProse = (html: string) => html
  .replaceAll(`<a class="plong" href="${metaPricing}" rel="noopener">${metaPricing}</a>`, " dev.meta.ai ")
  .replaceAll(`<a href="${metaPricing}" rel="noopener">dev.meta.ai</a>`, " dev.meta.ai ");
const markdownProse = (markdown: string) => markdown
  .replaceAll(`[${metaPricing}](${metaPricing})`, " dev.meta.ai ")
  .replaceAll(`[dev.meta.ai](${metaPricing})`, " dev.meta.ai ");

it("only exempts Meta's exact evidence links from the plan wording check", () => {
  const link = `<a class="plong" href="${metaPricing}" rel="noopener">${metaPricing}</a>`;
  const markdown = `[${metaPricing}](${metaPricing})`;
  expect(htmlProse(link)).not.toMatch(FORBIDDEN_WORDS);
  expect(markdownProse(markdown)).not.toMatch(FORBIDDEN_WORDS);
  for (const suffix of ["-extra", "/other", "?other"]) {
    expect(htmlProse(link.replaceAll(metaPricing, metaPricing + suffix))).toMatch(FORBIDDEN_WORDS);
    expect(markdownProse(markdown.replaceAll(metaPricing, metaPricing + suffix))).toMatch(FORBIDDEN_WORDS);
  }
  expect(markdownProse(markdown.replaceAll("dev.meta.ai", "other.example"))).toMatch(FORBIDDEN_WORDS);
  expect(htmlProse(`<p title="Plan rate limits">${link}</p>`)).toMatch(FORBIDDEN_WORDS);
  expect(htmlProse(link.replace("<a ", '<a title="Plan rate-limits" '))).toMatch(FORBIDDEN_WORDS);
  expect(htmlProse(`${link} quota`)).toMatch(FORBIDDEN_WORDS);
  expect(markdownProse(`Rate limits ${markdown}`)).toMatch(FORBIDDEN_WORDS);
  expect(markdownProse(`[Rate limits](${metaPricing})`)).toMatch(FORBIDDEN_WORDS);
  expect(htmlProse(`<span title="${metaPricing}">source</span>`)).toMatch(FORBIDDEN_WORDS);
  expect(markdownProse(metaPricing)).toMatch(FORBIDDEN_WORDS);
});

const dist = join(ROOT, "dist");
const published = join(ROOT, "data/published");
const dataset = loadProofDataset(published, { providers: scopeProviders(DEFAULT_PROOF_SCOPE) });
const report = buildProofReport(dataset, DEFAULT_PROOF_SCOPE);
const rows = report.groups.flatMap((group) => group.rows);
const cellsOf = (row: ProofRow): ProofCell[] => PROOF_QUANTITIES.map((quantity) => row.cells[quantity]);
const cells = rows.flatMap(cellsOf);
/** A route note of a group, by its label. */
const openNote = (group: string, label: string): ProofReport["groups"][number]["route_notes"][number] => {
  const found = report.groups.find((item) => item.id === group)?.route_notes.find((note) => note.route_label === label);
  if (!found) throw new Error(`The group "${group}" has no note "${label}".`);
  return found;
};

const main = (html: string): string => html.slice(html.indexOf("<main"), html.lastIndexOf("</main>"));
/** A row of the page, from its `<tr>` to the end of it. */
const rowHtml = (html: string, ref: string): string => {
  const from = html.indexOf(`<tr class="proof-row" id="${escapeHtml(ref)}"`);
  return from === -1 ? "" : html.slice(from, html.indexOf("</tr>", from));
};
/** The cells of a row of the page, in the order of the quantities. */
const cellHtmls = (row: string): string[] => row.split("<td ").slice(1);
const count = (text: string, part: string): number => text.split(part).length - 1;

describe("the report behind the page", () => {
  it("is the same through publishedApi's build-time proofDataset loader as direct loadProofDataset", async () => {
    const { proofDataset } = publishedApi(published, dist);
    const viaLoader = buildProofReport(await proofDataset(), DEFAULT_PROOF_SCOPE);
    expect(viaLoader).toEqual(report);
  });

  it("names the entries the publication lacks instead of failing or leaving them out", () => {
    // A dataset with meta and no entries: every pinned entry is a row, none is proved.
    const bare = buildProofReport({ meta: dataset.meta, entries: [] }, DEFAULT_PROOF_SCOPE);
    const pins = DEFAULT_PROOF_SCOPE.groups.flatMap((group) => group.entries).length;
    expect(bare.summary.total_rows).toBe(pins);
    expect(bare.summary.missing_scope_rows).toBe(pins);
    expect(bare.summary.cells_by_status.proved).toBe(0);
    const html = proofHtml(bare);
    expect(count(html, '<tr class="proof-row"')).toBe(pins);
    expect(html).not.toContain('data-s="proved"');
    expect(count(html, "not in the dataset")).toBe(pins);
  });

  it("answers 503 when the proofDataset loader rejects", async () => {
    const { api } = publishedApi(published, dist);
    const res = await renderPage(PROOF, {
      api,
      proofDataset: () => Promise.reject(new Error("proof dataset unavailable")),
      shell: () => Promise.resolve(new Response("<html><head><title></title></head><body><main></main></body></html>")),
      site: SITE,
      now: () => new Date(),
    });
    expect(res.status).toBe(503);
  });

  it("retires the stale Muse 24h pending-publication note and reports the published measured long runs directly", () => {
    for (const note of DEFAULT_PROOF_SCOPE.pending_notes) {
      expect(note.note).not.toMatch(/pending publication/i);
      expect(note.refs?.some((ref) => ref.startsWith("meta-subscription/")) ?? false).toBe(false);
    }
    const metaRows = report.groups.find((group) => group.id === "meta")!.rows;
    expect(metaRows.map((row) => row.ref)).toEqual([
      "meta-subscription/muse-spark-1.3",
      "meta-subscription/muse-ember-1.0",
      "meta-subscription/muse-wonder-1.0",
    ]);
    for (const row of metaRows) {
      const cell = row.cells.cache_long;
      expect(cell.status, row.ref).toBe("explained");
      expect(cell.source, row.ref).toBe("measured");
      expect(cell.lifetime_s, row.ref).not.toBeNull();
      expect(cell.pending_note, row.ref).toBeNull();
      expect(cell.summary, row.ref).not.toMatch(/pending publication/i);
      expect(cell.proof?.met, row.ref).toBe(false);
    }
  });
});

describe("a status on the page", () => {
  /** The report with one cell given a status, so that every status is seen on a page whatever the data holds today. */
  const withStatus = (status: CellStatus): { html: string; ref: string } => {
    const copy = structuredClone(report) as ProofReport;
    const row = copy.groups.flatMap((group) => group.rows).find((candidate) => candidate.cells.max_output.status === "proved")!;
    row.cells.max_output.status = status;
    return { html: proofHtml(copy), ref: row.ref };
  };

  it.each(CELL_STATUSES.map((status) => [status]))("%s is named and marked as itself", (status) => {
    const { html, ref } = withStatus(status);
    const cell = cellHtmls(rowHtml(html, ref))[2]!;
    expect(cell).toContain(`data-s="${status}"`);
    expect(count(cell, 'class="pmark ')).toBe(1);
    expect(cell).toContain(`class="pmark ${status}"`);
    if (status !== "proved") expect(cell).not.toContain("pmark proved");
    // The legend explains every status, whether or not a cell has it today.
    expect(html).toContain(`<dt><span class="pmark ${status}">`);
  });

  it("shows a warning on a proved cell whose sources differ, and keeps the cell's own status", () => {
    const copy = structuredClone(report) as ProofReport;
    const row = copy.groups.flatMap((group) => group.rows).find((candidate) => candidate.cells.cache_short.status === "proved")!;
    row.cells.cache_short.agreement = "differ";
    row.cells.cache_short.disagreement_note = "Sources disagree: measured: 4 min; providers.dev: 5 min.";
    row.has_disagreement_warning = true;
    const cell = cellHtmls(rowHtml(proofHtml(copy), row.ref))[3]!;
    expect(cell).toContain('data-s="proved" data-conflict');
    expect(cell).toContain('<p class="pwarn"><strong>Sources differ.</strong> Measured: 4 min; providers.dev: 5 min.</p>');
  });

  it("is never told by a hardcoded number: the page of another report has that report's counts", () => {
    const copy = structuredClone(report) as ProofReport;
    copy.summary.green_rows = 123456;
    copy.summary.provider_docs_pages.confirmed = 234567;
    copy.client_consistency.command = "npm run something-else";
    copy.client_consistency.offline_command = "npm run something-else -- --offline";
    const html = proofHtml(copy);
    expect(html.includes("<dd>123,456<small>")).toBe(true);
    expect(html.includes("<b>234,567</b> of ")).toBe(true);
    expect(html.includes('data-copy="npm run something-else"')).toBe(true);
    expect(html.includes('data-copy="npm run something-else -- --offline"')).toBe(true);
    expect(html.includes("npm run check:clients")).toBe(false);
  });

  it("renders non-HTTP(S) URLs as inline code instead of links across cell evidence and provider-docs checks", () => {
    const copy = structuredClone(report) as ProofReport;
    const priceRow = copy.groups.flatMap((group) => group.rows).find((candidate) => candidate.cells.price.provider_docs_page !== null)!;
    priceRow.cells.price.evidence_url = "javascript:alert(1)";
    priceRow.cells.price.provider_docs_page!.url = "data:text/html,<script>x</script>";
    const cacheRow = copy.groups.flatMap((group) => group.rows).find((candidate) => candidate.cells.cache_short.proof !== null)!;
    cacheRow.cells.cache_short.evidence_url = "vbscript:msgbox(1)";
    cacheRow.cells.cache_short.proof!.evidence_urls = ["file:///etc/passwd"];
    copy.provider_docs[0]!.pages[0]!.url = "javascript:void(0)";
    copy.devin_check = { source_url: "javascript:alert(2)", status: "confirmed", checked_at: "2026-12-09", as_of: "2026-11-09", checked: 1, matched: 1, differences: 0, fresh: true, stale: false };
    const html = proofHtml(copy);
    expect(html).not.toMatch(/href="(?:javascript|data|vbscript|file):/i);
    expect(html).toContain("<code>javascript:alert(1)</code>");
    expect(html).toContain("<code>data:text/html,&lt;script&gt;x&lt;/script&gt;</code>");
    expect(html).toContain("<code>vbscript:msgbox(1)</code>");
    expect(html).toContain("<code>file:///etc/passwd</code>");
    expect(html).toContain("<code>javascript:void(0)</code>");
    expect(html).toContain("<code>javascript:alert(2)</code>");
  });

  it("shows a pending note alongside a secondary cell without upgrading its badge", () => {
    const copy = structuredClone(report) as ProofReport;
    const row = copy.groups.flatMap((group) => group.rows).find((candidate) => candidate.cells.cache_short.status === "secondary")!;
    row.cells.cache_short.pending_note = { note: "Not measured yet on a paid API key; the documented value is shown.", scheduled_for: null };
    const cell = cellHtmls(rowHtml(proofHtml(copy), row.ref))[3]!;
    expect(cell).toContain('data-s="secondary"');
    expect(cell).toContain('<span class="pmark secondary">Secondary</span>');
    expect(cell).toContain('<p class="pwhy">Not measured yet on a paid API key; the documented value is shown.</p>');
  });
});

describe.skipIf(!existsSync(join(dist, "docs/proof/index.html")))("the page built in dist/", () => {
  const html = existsSync(join(dist, "docs/proof/index.html")) ? readFileSync(join(dist, "docs/proof/index.html"), "utf8") : "";
  const markdown = existsSync(join(dist, "docs/proof/index.html.md")) ? readFileSync(join(dist, "docs/proof/index.html.md"), "utf8") : "";
  const page = main(html);

  it("is the page this report makes, and its twin is that page as markdown", async () => {
    // Compared as a yes or no: a difference in a page this long would print the whole page.
    expect(page.includes(proofHtml(report))).toBe(true);
    const { api, withheld, proofDataset } = publishedApi(published, dist);
    const shell = readFileSync(join(dist, "site-shell/index.html"), "utf8");
    const made = await renderPage(PROOF, { api, withheld, proofDataset, shell: () => Promise.resolve(new Response(shell)), site: SITE, now: () => new Date() });
    expect(made.status).toBe(200);
    expect(made.markdown === markdown).toBe(true);
    // What the page says, the twin says: the words outside tables, and each table cell by cell.
    const said = htmlText(html);
    const twin = markdownText(markdown);
    expect(twin.tables.length).toBe(said.tables.length);
    expect(twin.tables).toEqual(said.tables);
    expect(twin.text).toBe(said.text);
  });

  it("has a row for every model and route in scope, each with its five cells and a link to its entry", () => {
    expect(rows.length).toBeGreaterThanOrEqual(60);
    expect(count(page, '<tr class="proof-row"')).toBe(rows.length);
    expect(report.summary.total_rows).toBe(rows.length);
    for (const row of rows) {
      const built = rowHtml(page, row.ref);
      expect(built, row.ref).not.toBe("");
      expect(cellHtmls(built).map((cell) => /data-s="([a-z_]+)"/.exec(cell)?.[1]), row.ref).toEqual(cellsOf(row).map((cell) => cell.status));
      if (row.present) expect(built, row.ref).toContain(`<a href="${escapeHtml(entryHref(row.ref))}">${escapeHtml(row.name)}</a>`);
      expect(markdown, row.ref).toContain(`\`${row.ref}\``);
      if (row.present) expect(markdown, row.ref).toContain(`](${SITE}${entryHref(row.ref)})`);
    }
    // The 37 Devin rows are there, under their own headings.
    const devin = report.groups.find((group) => group.id === "devin")!;
    expect(devin.rows.length).toBeGreaterThan(0);
    for (const label of new Set(devin.rows.map((row) => row.subgroup_label))) expect(page).toContain(`<h4>${escapeHtml(label ?? "")} `);
    for (const group of report.groups) expect(page).toContain(`<section class="proof-group" id="${group.id}"`);
  });

  it("counts each status as the report does, and never shows more proved cells than it has", () => {
    for (const status of CELL_STATUSES) expect([status, count(page, `<td data-label="`) && count(page, ` data-s="${status}"`)]).toEqual([status, report.summary.cells_by_status[status]]);
    expect(count(page, " data-s=")).toBe(report.summary.total_cells);
    expect(count(page, " data-conflict")).toBe(report.summary.disagreement_warnings);
    expect(count(page, " data-drift")).toBe(report.summary.client_drift_cells);
    // The choices that narrow the table say how many rows each leaves.
    for (const status of CELL_STATUSES) {
      const left = rows.filter((row) => cellsOf(row).some((cell) => cell.status === status)).length;
      if (left === 0) expect(page).not.toContain(`id="pf-${status}"`);
      else expect(page).toMatch(new RegExp(`id="pf-${status}"><span><span class="pmark ${status}">[^<]+</span> <b>${left}</b>`));
    }
    expect(page).toContain(`<dt>Rows in scope</dt><dd>${rows.length}<small>`);
    expect(markdown).toContain(`- Rows in scope: ${rows.length} of them ${report.summary.present_rows} in the dataset, ${report.summary.missing_scope_rows} not found`);
  });

  it("gives each cell its evidence: the address, the day it was read, confirmed or measured, and the proof of a cache lifetime", () => {
    let addresses = 0;
    let confirmed = 0;
    for (const row of rows) {
      const built = cellHtmls(rowHtml(page, row.ref));
      cellsOf(row).forEach((cell, at) => {
        const where = `${row.ref} ${cell.quantity}`;
        const shown = built[at]!;
        if (cell.evidence_url !== null) {
          addresses += 1;
          expect(shown, where).toContain(`href="${escapeHtml(cell.evidence_url)}"`);
          expect(markdown, where).toContain(`](${cell.evidence_url})`);
        }
        if (cell.provider_docs_page?.confirmed) {
          confirmed += 1;
          expect(shown, where).toContain(`confirmed <span class="date">${cell.provider_docs_page.confirmed}</span>`);
          expect(shown, where).toContain(`<dt>Read</dt><dd><span class="date">${cell.provider_docs_page.read}</span></dd>`);
        } else if (cell.date !== null && cell.source !== null) expect(shown, where).toContain(`<span class="date">${cell.date}</span>`);
        if (cell.quantity === "price" && cell.price_from !== null) expect(shown, where).toContain(`<a href="${escapeHtml(entryHref(cell.price_from))}#price">`);
        if (cell.disagreement_note !== null) expect(shown, where).toContain('<p class="pwarn"><strong>Sources differ.</strong>');
        if (cell.client_drift) expect(shown, where).toContain("pi.dev differs");
        if (cell.pending_note !== null) expect(shown, where).toContain(escapeHtml(cell.pending_note.note));
        if ((cell.quantity === "cache_short" || cell.quantity === "cache_long") && cell.proof !== null) {
          for (const url of cell.proof.evidence_urls) expect(shown, where).toContain(`href="${escapeHtml(url)}"`);
          for (const tokens of cell.proof.prompt_tokens) expect(shown, where).toContain(tokens.toLocaleString("en-US"));
          for (const client of [...cell.proof.clients_present, ...cell.proof.clients_missing]) expect(shown, where).toContain(escapeHtml(client.label));
          for (const reason of cell.proof.unmet_reasons) expect(shown.toLowerCase(), where).toContain(escapeHtml(reason).toLowerCase());
          // A lifetime whose proof is not met is never shown as proved.
          if (!cell.proof.met) expect(shown, where).not.toContain("pmark proved");
        }
      });
      if (row.override_notice !== null) expect(rowHtml(page, row.ref), row.ref).toContain(escapeHtml(row.override_notice.slice(1)));
    }
    expect(addresses).toBeGreaterThan(50);
    expect(confirmed).toBeGreaterThan(0);
    // The warning the owner asked to see: a proved lifetime whose measurement and documentation differ.
    const warned = cells.filter((cell) => cell.status === "proved" && cell.disagreement_note !== null);
    for (const cell of warned) expect(page).toContain(escapeHtml(cell.disagreement_note!.replace(/^Sources disagree:\s*/, "").slice(1)));
    expect(page).not.toContain("Long-cache client measurement is pending publication.");
    expect(markdown).not.toContain("Long-cache client measurement is pending publication.");
  });

  it("explains the subscription measurements still open above their group's table, on the page and in its twin", () => {
    for (const [group, label] of [["openai", "GPT-6.1 Terra, short cache"], ["openai", "Codex CLI limits"], ["devin", "SWE-2.1, short cache"]] as const) {
      const { route, note } = openNote(group, label);
      const section = page.slice(page.indexOf(`<section class="proof-group" id="${group}"`));
      expect(section.slice(0, section.indexOf("<table")), label).toContain(`<li><strong>${label}</strong> <code>${route}</code> ${escapeHtml(note)}</li>`);
      expect(markdown, label).toContain(`**${label}** \`${route}\` ${note}`);
    }
  });

  it("shows the checks behind the table from the report: the providers' pages, the clients' command, what is postponed", () => {
    const pages = report.summary.provider_docs_pages;
    expect(page).toContain(`<b>${pages.confirmed}</b> of ${pages.total} ${pages.total === 1 ? "page" : "pages"} confirmed against the live page`);
    for (const set of report.provider_docs) {
      expect(page).toContain(`<code>${set.id}</code>`);
      for (const docs of set.pages) {
        expect(page, docs.url).toContain(`href="${escapeHtml(docs.url)}"`);
        if (docs.confirmed !== null) expect(markdown, docs.url).toContain(`| ${docs.read} | ${docs.confirmed} | Confirmed |`);
      }
    }
    expect(page).toContain(`data-copy="${report.client_consistency.command}"`);
    expect(page).toContain(`data-copy="${report.client_consistency.offline_command}"`);
    for (const client of report.client_consistency.clients) expect(page).toContain(`<code>${client}</code>`);
    expect(report.client_consistency.examples_sha256).not.toBeNull();
    expect(page).toContain(report.client_consistency.examples_sha256!);
    expect(page).toContain(`${report.client_consistency.examples_case_count} cases`);
    expect(report.postponed.length).toBeGreaterThan(0);
    for (const item of report.postponed) expect(page).toContain(escapeHtml(item.note));
    for (const note of report.groups.flatMap((group) => group.route_notes)) expect(page).toContain(escapeHtml(note.note));
  });

  it("prints the dataset's version and no publication time, so that the file changes only with the data", () => {
    expect(page).toContain(`Dataset <code>${report.dataset_version}</code>`);
    expect(html).not.toContain(report.generated_at);
    expect(markdown).not.toContain(report.generated_at);
    expect(page).toContain(`<a href="${PROOF}index.html.md">This page as markdown</a>`);
    expect(html).toContain(`<link rel="canonical" href="${SITE}${PROOF}">`);
    expect(html).toContain(`<link rel="alternate" type="text/markdown" href="${SITE}${PROOF}index.html.md">`);
    expect(markdown.startsWith("---\ntitle: ")).toBe(true);
    expect(markdown).toContain(`canonical: ${SITE}${PROOF}`);
  });

  it("says nothing about what a plan allows, on the page or in its twin", () => {
    const checked = htmlProse(page);
    const text = checked.replace(/<[^>]+>/g, " ");
    expect(FORBIDDEN_WORDS.exec(text)?.[0]).toBeUndefined();
    expect(FORBIDDEN_WORDS.exec(markdownProse(markdown))?.[0]).toBeUndefined();
    // Attributes are read aloud and copied too.
    expect(FORBIDDEN_WORDS.exec(checked)?.[0]).toBeUndefined();
    expect(page).not.toMatch(/\bcredits\b/i);
    expect(markdown).not.toMatch(/\bcredits\b/i);
  });

  it("loads its standalone hashed proof.css after global.css without bloating other pages, keeping mobile context readable and :target rows visible", () => {
    const globalMatch = /href="(\/_astro\/global\.[\w-]{8}\.css)"/.exec(html);
    const proofMatch = /href="(\/_astro\/proof\.[\w-]{8}\.css)"/.exec(html);
    expect(globalMatch).not.toBeNull();
    expect(proofMatch).not.toBeNull();
    expect(html.indexOf(proofMatch![0])).toBeGreaterThan(html.indexOf(globalMatch![0]));
    expect(existsSync(join(dist, proofMatch![1]!))).toBe(true);
    expect(readFileSync(join(dist, "site-shell/index.html"), "utf8")).not.toContain(proofMatch![1]!);
    expect(readFileSync(join(dist, "index.html"), "utf8")).not.toContain(proofMatch![1]!);
    const globalCss = readFileSync(join(dist, globalMatch![1]!), "utf8");
    expect(globalCss).not.toContain(".proof-table");
    expect(globalCss).not.toContain(".proof-filter");
    const proofCss = readFileSync(join(dist, proofMatch![1]!), "utf8");
    expect(proofCss).toContain(".proof-row:target");
    expect(proofCss).not.toMatch(/details\.pev:not\(\[open\]\)[^>]*\.pbasis/);
    expect(proofCss).not.toMatch(/details\.pev:not\(\[open\]\)[^>]*\.pwhy/);
  });

  it("is well formed: unique ids, a name on every fold, the filter in a form the twin leaves out, no script of its own", () => {
    const ids = [...page.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
    expect(ids.length).toBe(new Set(ids).size);
    expect(count(page, "<details class=\"pev\"><summary aria-label=\"Evidence: ")).toBe(count(page, '<details class="pev">'));
    expect(count(page, "<form ")).toBe(1);
    expect(page.slice(page.indexOf("<form "), page.indexOf("</form>"))).toContain('name="proof-show" id="pf-all" checked');
    expect(markdown).not.toContain("Any status");
    expect(page).not.toContain("<script");
    expect(count(page, '<th scope="row">')).toBeGreaterThanOrEqual(rows.length);
  });

  it("is linked from the methodology, listed for agents and crawlers, and passed through by the Worker", () => {
    const methodology = readFileSync(join(dist, "docs/methodology/index.html"), "utf8");
    expect(count(main(methodology), `<a href="${PROOF}">How we know</a>`)).toBe(2);
    expect(readFileSync(join(dist, "docs/methodology/index.html.md"), "utf8")).toContain(`[How we know](${SITE}${PROOF})`);
    expect(html).toContain(`<a href="${PROOF}">How we know</a>`);
    expect(html).toMatch(/<a href="\/docs\/methodology\/" aria-current="page"[^>]*>Methodology<\/a>/);
    expect(FIXED_PAGES).toContain(PROOF);
    expect(WORKER_PAGES.has(PROOF)).toBe(true);
    expect(readFileSync(join(dist, "sitemap-pages.xml"), "utf8")).toContain(`<loc>${SITE}${PROOF}</loc>`);
    expect(readFileSync(join(dist, "llms.txt"), "utf8")).toContain(`- [How we know](${SITE}${PROOF}index.html.md): `);
  });
});

describe("the notes on the subscription measurements still open", () => {
  // A note's words are put together here from the runs it quotes, each looked up by its id, so that a date or a figure
  // that is not the run's fails. Nothing is said of other runs: one registered later must not stop a scheduled Publish.
  const observed = ObservedFile.parse(JSON.parse(readFileSync(join(ROOT, "data/sources/observed.json"), "utf8")));
  const runOf = (id: string, sentBy: Pick<ObservedRun, "route" | "client" | "model">): ObservedRun => {
    const run = observed.cache.find((item) => item.id === id);
    expect(run, id).toMatchObject(sentBy);
    return run!;
  };
  const day = (date: string): string => new Date(date).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
  const minutes = (seconds: number | null): number => seconds! / 60;

  it("change no row, status or count of the report", () => {
    const bare = buildProofReport(dataset, { ...DEFAULT_PROOF_SCOPE, groups: DEFAULT_PROOF_SCOPE.groups.map((group) => ({ ...group, route_notes: [] })) });
    expect(bare.summary).toEqual(report.summary);
    expect(bare.groups.flatMap((group) => group.rows)).toEqual(rows);
  });

  it("quote the runs of GPT-6.1 Terra on the Codex login as they are recorded", () => {
    const { note } = openNote("openai", "GPT-6.1 Terra, short cache");
    const terra = { route: "codex-subscription", model: "gpt-6.1-terra" };
    const latest = runOf("own-clients-2026-11-23/CX4", { ...terra, client: "codex-cli" });
    const within = [latest.control!, ...latest.checks!.filter((check) => check.age_s <= 1800)];
    const sum = (part: "warm" | "total"): number => within.reduce((total, check) => total + check[part], 0);
    expect(note).toContain(`one run of the Codex CLI, on ${day(latest.date)}: every check hit through ${minutes(latest.all_warm_through_s)} minutes, and ${sum("warm")} of ${sum("total")} up to 30 minutes.`);

    const earlier = runOf("harness-2026-11-07/H3", { ...terra, client: "codex-cli" });
    const pi = runOf("harness-2026-11-07/H4", { ...terra, client: "pi+cliproxyapi" });
    expect(pi.date).toBe(earlier.date);
    expect(pi.tools).toMatchObject({ cliproxyapi: "8.0.53", provimux: null });
    expect(note).toContain(`On ${day(earlier.date)} the Codex CLI had hit on every check through ${minutes(earlier.all_warm_through_s)} minutes, and Pi, through CLIProxyAPI (the gateway used before Provimux), through ${minutes(pi.all_warm_through_s)} minutes.`);

    const probe = ["cpa-codex-long-2026-11-06/X2", "cpa-codex-long-2026-11-06/X2b", "logins-2026-11-17/LC2", "logins-long-2026-11-17/CL2"].map((id) => runOf(id, { ...terra, client: "cliproxyapi" }));
    const days = [...new Set(probe.map((run) => run.date))].sort();
    const misses = probe.map((run) => minutes(run.first_miss_s));
    expect(days).toHaveLength(2);
    expect(note).toContain(`through CLIProxyAPI on ${Number(days[0]!.slice(8))} and ${day(days[1]!)}, already missed at ${Math.min(...misses)} to ${Math.max(...misses)} minutes`);

    const since = latest.proof!.reasons.map((reason) => /^before_(\d{4}-\d{2}-\d{2}):/.exec(reason)?.[1]).find((date) => date !== undefined);
    expect(note).toContain(`The proof bar asks for runs from ${day(since!)} on`);
  });

  it("say of the Codex login's limits that the probe alone measured them, and only the input", () => {
    const { note } = openNote("openai", "Codex CLI limits");
    const asOf = "2026-12-15";
    expect(note).toContain(`Up to ${day(asOf)} ${asOf.slice(0, 4)} `);
    const limits = observed.limits.filter((row) => row.route === "codex-subscription" && (row.date ?? "") <= asOf);
    expect(limits.length).toBeGreaterThan(0);
    for (const row of limits) expect([row.client, row.output ?? null, row.output_accepted ?? null], row.model).toEqual(["cliproxyapi", null, null]);
  });

  it("quote the run of SWE-2.1 on Devin as it is recorded", () => {
    const { note } = openNote("devin", "SWE-2.1, short cache");
    const run = runOf("devin-swe-2-1-2026-11-27/W1", { route: "devin", client: "pi+cliproxyapi", model: "swe-2-1" });
    const [first, second, third, ...older] = run.checks!;
    expect(run.control).toEqual({ warm: 1, total: 1 });
    expect([third!, ...older].map((check) => check.warm)).toEqual([0, 0, 0]);
    expect(note).toContain(`made with Pi through Provimux on ${day(run.date)}. The immediate re-send hit, but at ${minutes(first!.age_s)} minutes only ${first!.warm} of ${first!.total} checks did, at ${minutes(second!.age_s)} minutes again ${second!.warm} of ${second!.total}, and from ${minutes(third!.age_s)} minutes on none.`);
    expect(note).toContain(`its prompt was small (${run.prompt_tokens!.toLocaleString("en-US")} tokens) and its Provimux, ${run.tools!.provimux}, is older than the bar asks for.`);
    expect(note).toContain(`shows the ${day(run.date)} run with its notes.`);
  });
});

describe("the Worker", () => {
  /** Every file a file imports, followed from file to file: the relative imports and re-exports of TypeScript sources. */
  const reached = (starts: readonly string[]): Set<string> => {
    const seen = new Set<string>();
    const walk = (file: string): void => {
      if (seen.has(file) || !existsSync(file)) return;
      seen.add(file);
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(/(?:import|export)\s[^;]*?from\s+["'](\.[^"']+)["']|import\(\s*["'](\.[^"']+)["']\s*\)|import\s+["'](\.[^"']+)["']/g)) {
        const target = resolve(dirname(file), (match[1] ?? match[2] ?? match[3])!);
        if (target.endsWith(".ts")) walk(target);
      }
    };
    for (const start of starts) walk(start);
    return seen;
  };

  it("bundles nothing of the proof report or its page, through any import", () => {
    const starts = [
      ...readdirSync(join(ROOT, "worker")).filter((file) => file.endsWith(".ts")).map((file) => join(ROOT, "worker", file)),
      join(ROOT, "src/core/v3/api.ts"),
      join(ROOT, "src/core/v3/routes.ts"),
      join(ROOT, "src/core/v3/worker-index.ts"),
    ];
    const files = [...reached(starts)].map((file) => file.slice(ROOT.length + 1));
    expect(files).toContain("worker/index.ts");
    expect(files).toContain("src/core/served-pages.ts");
    expect(files.filter((file) => /proof-|\/pages\.ts$|scripts\//.test(file))).toEqual([]);
    for (const start of starts) expect(readFileSync(start, "utf8"), start).not.toMatch(/proof-(report|scope|dataset|api|view)/);
  });
});
