import { describe, expect, it } from "vitest";
import { CACHE_AGES_S } from "../src/core/cache.ts";
import { type Summary } from "../src/core/entries.ts";
import { rowHtml } from "../src/core/render/row.ts";
import { DOCUMENTS_FOLD_TITLE, evidenceHtml, modelsTableHtml, providerHtml } from "../src/core/detail-view.ts";
import { modelsHtml, providersHtml } from "../src/core/catalog-view.ts";
import type { ProviderSummary } from "../src/core/entries.ts";
import type { Listing, ListingLists, ListingModel, ListingReasoning, ListingSource, ListingSources } from "../src/core/listings.ts";
import { type CacheEvaluationRecord, type CanonicalModel, type Correction, type LimitEvaluationRecord } from "../src/core/resources.ts";
import { limitOf, summaryOf } from "./helpers.ts";
import type { Meta } from "../src/core/schema.ts";
import { emptySafeValues, type SafeValue } from "../src/core/safe.ts";

import { count, run } from "./render-fixtures.ts";

describe("the models of a provider", () => {
  const today = { date: new Date("2026-11-22T00:00:00Z"), stale_after_days: 30 };
  const provider = (access: "api" | "subscription" = "subscription"): ProviderSummary => ({
    id: "devin", name: "Devin", origin: "added", doc: null, env: [], entry_count: 1, evidence_entry_count: 1,
    providers_dev: { access, access_basis: "Signed in with a plan.", access_source: null, note: null, evidence: [] },
  }) as unknown as ProviderSummary;
  const sources = (source: ListingSource | null): ListingSources => ({
    name: source, owner: source, released: source, context_window: source, max_input: null, max_output: source, input_modalities: source, output_modalities: source,
    reasoning: { supported: source, levels: source, budget_min: null, budget_max: null, can_disable: null, dynamic: null, disable_with: null },
    web_search: null, aliases: null, variants: null, plans: null, hidden: null, removed_on: null,
  });
  const reasoning = (more: Partial<ListingReasoning>): ListingReasoning => ({ supported: null, levels: null, budget_min: null, budget_max: null, can_disable: null, dynamic: null, disable_with: null, ...more });
  const model = (more: Partial<ListingModel>): ListingModel => ({
    id: "gemini-4-neon", name: "Gemini 4 Neon", owner: "google", entry: null, canonical: null, released: "2026-11-01", context_window: 1048576, max_input: null, max_output: 65536,
    input_modalities: ["text", "image"], output_modalities: ["text"], reasoning: reasoning({ supported: true, levels: ["low", "medium", "high"] }), web_search: null,
    aliases: [], variants: [], plans: [], hidden: null, removed_on: null, listed_by: ["listed"], changed: { "models.dev": null, "pi.dev": null }, sources: sources("listed"), ...more,
  });
  // One source's list, as basis says, unless the test gives lists.
  const listing = (models: ListingModel[], more: Partial<Listing> = {}): Listing => {
    const basis = more.basis ?? "listed";
    const listedAt = more.listed_at ?? "2026-11-22";
    const lists: ListingLists = { listed: null, "providers.dev": null, "models.dev": null, "pi.dev": null, [basis]: { listed_at: listedAt, model_count: models.length } };
    return {
      provider: "devin", basis, listed_at: listedAt, lists, client: "provimux", client_label: "Provimux, a proxy built on CLIProxyAPI",
      evidence: [{ kind: "listed", url: "https://github.com/ngvoicu/groundtruth/blob/main/listed.json", date: "2026-11-22", note: null }], model_count: models.length, models, ...more,
    };
  };
  const entry = (model: string, name: string): Summary => summaryOf({ ref: `devin/${model}`, provider: "devin", model, name });
  const table = (entries: Summary[], value: Listing | null, access: "api" | "subscription" = "subscription", day = today): string => modelsTableHtml(provider(access), entries, value, day);
  const rowOf = (html: string, id: string): string => html.split("<tr").find((part) => part.includes(`<code>${id}</code>`)) ?? "";

  it("prints one table: the entries first, then the models a list names without an entry, folded behind one line that counts them", () => {
    const html = table([entry("swe-2", "SWE-2")], listing([model({ id: "swe-2", name: "SWE-2", entry: { provider: "devin", model: "swe-2" } }), model({})]));
    expect(count(html, "<table")).toBe(1);
    expect(html).toContain('<h2 id="models" class="!m-0">Models</h2>');
    expect(html).not.toContain("Model list</h2>");
    expect(html).toContain('<a href="/api/v3/entries?provider=devin"><code>GET /api/v3/entries?provider=devin</code></a> · <a href="/api/v3/readings/devin"><code>GET /api/v3/readings/devin</code></a>');
    // The entry is printed once, as an entry, before the fold; the model without one comes after it, quieter, with no link.
    expect(count(html, "<code>swe-2</code>")).toBe(1);
    expect(html.indexOf("<code>swe-2</code>")).toBeLessThan(html.indexOf('<tbody class="more-models"'));
    expect(html).toContain('<tbody class="more-models" id="model-list"><tr class="fold"><td colspan="8"><details class="more-models"><summary><span class="count">1 more model</span> <span class="said">known from model lists only: no entry, so no price or cache data</span></summary></details></td></tr><tr class="listed-only">');
    const without = rowOf(html, "gemini-4-neon");
    expect(without).toContain('<span class="listed-name">Gemini 4 Neon</span>');
    expect(without).not.toContain("<a ");
    expect(without).toContain(">Not evaluated</span>");
    expect(without).toContain('data-label="Price in / out"><span class="muted" title="providers.dev has no entry for this model at this provider, so no price.">–</span>');
  });

  it("opens the fold and does not say more where the provider has no entries; with nothing at all, says so", () => {
    const html = table([], listing([model({}), model({ id: "other" })]));
    expect(html).toContain('<details class="more-models" open><summary><span class="count">2 models</span>');
    expect(html).not.toContain("<tbody></tbody>");
    // Every model of the list has its entry: no fold.
    expect(table([entry("swe-2", "SWE-2")], listing([model({ id: "swe-2", entry: { provider: "devin", model: "swe-2" } })]))).not.toContain("more-models");
    const none = table([], null);
    expect(none).toContain("No models are listed for this provider.");
    expect(none).not.toContain("<table");
    expect(none).not.toContain("/api/v3/readings");
  });

  it("prints what the lists state of a model without an entry, its source in the hover text, and Unknown where none states it", () => {
    const html = table([], listing([model({ sources: { ...sources("listed"), max_output: "models.dev" } }), model({ id: "bare", name: null, released: null, context_window: null, max_output: null, sources: sources(null) }), model({ id: "same-as-id", name: "same-as-id" })]));
    const full = rowOf(html, "gemini-4-neon");
    expect(full).toContain('<span title="1,048,576 tokens. From the vendor&#39;s own list.">1.05M</span>');
    expect(full).toContain('<span title="65,536 tokens. From models.dev.">65.54K</span>');
    expect(full).toContain('<span class="muted date" title="Release date. From the vendor&#39;s own list.">2026-11-01</span>');
    // A model no source names is printed by its id, once, at the size of a name.
    for (const id of ["bare", "same-as-id"]) {
      const bare = rowOf(html, id);
      expect(bare).toContain(`<th scope="row"><div class="id alone"><code>${id}</code>`);
      expect(bare).not.toContain("listed-name");
      expect(count(bare, `<code>${id}</code>`)).toBe(1);
    }
    expect(count(rowOf(html, "bare"), ">Unknown</span>")).toBe(3);
  });

  it("marks each list that names a model with the list's date: subscription where the vendor's list was read through a login, vendor list otherwise", () => {
    const lists: ListingLists = { listed: { listed_at: "2026-11-22", model_count: 1 }, "providers.dev": null, "models.dev": { listed_at: "2026-11-21", model_count: 1 }, "pi.dev": { listed_at: "2026-11-20", model_count: 1 } };
    const all = listing([model({ listed_by: ["listed", "models.dev", "pi.dev"], changed: { "models.dev": "2026-11-19", "pi.dev": "2026-11-21" } })], { lists });
    expect(rowOf(table([], all), "gemini-4-neon")).toContain('<span class="sources"><span class="badge listed" title="On the vendor&#39;s own model list, read on a subscription login through Provimux, a proxy built on CLIProxyAPI.">subscription</span><span class="muted date" title="The day the vendor&#39;s list was read.">2026-11-22</span><span class="origin upstream" title="On models.dev&#39;s list of this provider.">models.dev</span><span class="muted date" title="Last changed in models.dev on this date.">2026-11-19</span><span class="origin pi" title="On Pi&#39;s catalog of this provider.">pi.dev</span><span class="muted date" title="Last changed in Pi&#39;s catalog on this date.">2026-11-21</span></span>');
    expect(rowOf(table([], all, "api"), "gemini-4-neon")).toContain('title="On the vendor&#39;s own model list, read through Provimux, a proxy built on CLIProxyAPI.">vendor list</span>');
    // Only the lists that name it.
    const pi = rowOf(table([], listing([model({ listed_by: ["pi.dev"] })], { lists })), "gemini-4-neon");
    expect(pi).toContain(">pi.dev</span>");
    expect(pi).not.toContain("models.dev</span>");
    expect(pi).not.toContain("subscription</span>");
  });

  it("marks a list read by the discovery or stated by providers.dev stale by the threshold it is given, and an import never", () => {
    const old = listing([model({})], { listed_at: "2026-10-01" });
    expect(table([], old)).toContain('<span class="stale" title="The day the vendor&#39;s list was read. More than 30 days ago.">2026-10-01 · stale</span>');
    expect(table([], old, "subscription", { ...today, stale_after_days: 90 })).not.toContain("· stale");
    expect(table([], listing([model({ listed_by: ["models.dev"] })], { basis: "models.dev", listed_at: "2026-10-01" }))).not.toContain("· stale");
  });

  it("adds to an entry's row the plan names and the vendor's own list where it names the entry, and nothing where it does not", () => {
    const lists: ListingLists = { listed: { listed_at: "2026-11-22", model_count: 1 }, "providers.dev": null, "models.dev": { listed_at: "2026-11-21", model_count: 1 }, "pi.dev": null };
    const html = table([entry("swe-2", "SWE-2"), entry("swe-1", "SWE-1")], listing([
      model({ id: "swe-2", entry: { provider: "devin", model: "swe-2" }, plans: ["pro"] }),
      model({ id: "swe-1", entry: { provider: "devin", model: "swe-1" }, listed_by: ["models.dev"], sources: sources("models.dev") }),
    ], { lists }));
    const listed = rowOf(html, "swe-2");
    expect(listed).toContain('<div class="hint" title="Plan names the vendor&#39;s list attaches to the model, as it writes them.">Plans: pro</div></th>');
    expect(listed).toContain('<td class="nowrap source-col" data-label="Source"><span class="sources"><span class="badge listed" title="On the vendor&#39;s own model list, read on a subscription login through Provimux, a proxy built on CLIProxyAPI.">subscription</span><span class="muted date" title="The day the vendor&#39;s list was read.">2026-11-22</span><span class="origin upstream"');
    const imported = rowOf(html, "swe-1");
    expect(imported).not.toContain("badge listed");
    expect(imported).not.toContain("Plans:");
    expect(html).not.toContain("more-models");
  });

  it("shows the plan names the vendor's list attaches, as it writes them, and a model hidden in its picker", () => {
    const html = table([], listing([model({ plans: ["plus", "pro"], hidden: true }), model({ id: "other", hidden: false })]));
    expect(rowOf(html, "gemini-4-neon")).toContain(">Plans: plus, pro</div>");
    expect(rowOf(html, "gemini-4-neon")).toContain(">Hidden in the vendor's picker</div>");
    expect(rowOf(html, "other")).not.toContain("Plans:");
    expect(rowOf(html, "other")).not.toContain("Hidden");
  });

  it("prints the day the provider gives for a model's removal, under its id, and nothing where it gives none", () => {
    const html = table([], listing([model({ removed_on: "2026-11-30", sources: { ...sources("listed"), removed_on: "providers.dev" } }), model({ id: "other" })]));
    expect(rowOf(html, "gemini-4-neon")).toContain('title="The provider&#39;s own page gives this day for the model&#39;s removal. From providers.dev.">Removed on November 30, 2026</div>');
    expect(rowOf(html, "other")).not.toContain("Removed on");
  });

  it("gives each list in the page's facts, with its date and, in the hover text, how many models it names; and says when there is none", () => {
    const lists: ListingLists = { listed: { listed_at: "2026-11-22", model_count: 6 }, "providers.dev": null, "models.dev": { listed_at: "2026-11-21", model_count: 2 }, "pi.dev": null };
    const html = providerHtml(provider(), [], listing([model({})], { lists }), today);
    expect(html).toContain('<dt class="muted">Model lists</dt><dd><span class="sources side"><span class="badge listed" title="The vendor&#39;s own model list, read on a subscription login through Provimux, a proxy built on CLIProxyAPI: 6 models.">subscription</span><span class="muted date" title="The day the vendor&#39;s list was read.">2026-11-22</span><span class="origin upstream" title="models.dev&#39;s list of this provider: 2 models.">models.dev</span><span class="muted date" title="models.dev&#39;s list of this provider last changed on this date.">2026-11-21</span></span><div class="hint mt-1">The vendor\'s list, 2026-11-22. Read from one account&#39;s model list on that date; other plans may offer more or fewer models.</div><div class="hint mt-1"><a href="/docs/methodology/#listings">How the lists are joined</a> · Source: <a href="https://github.com/ngvoicu/groundtruth/blob/main/listed.json">the vendor&#39;s list as read, 2026-11-22</a></div></dd>');
    expect(html.split("Read from one account&#39;s model list on that date").length).toBe(2);
    const imported = providerHtml(provider(), [], listing([model({ listed_by: ["models.dev"] })], { lists: { listed: null, "providers.dev": null, "models.dev": { listed_at: "2026-11-21", model_count: 1 }, "pi.dev": null } }), today);
    expect(imported).not.toContain("one account");
    const none = providerHtml(provider(), [], null, today);
    expect(none).toContain("<dt class=\"muted\">Model lists</dt><dd><span class=\"muted\">None yet: no source gives a list of this provider's models.</span></dd>");
  });

  it("shows in an entry's row the listing's context window and max output where the entry has none, with the list's mark", () => {
    const measured: SafeValue = { ...emptySafeValues().input_window, value: 999000, at_least: true, scope: "input", source: "measured", agreement: "single" };
    const own: SafeValue = { ...emptySafeValues().max_output, value: 64000, source: "models.dev", agreement: "single" };
    const neon = { ...entry("gemini-4-neon", "Gemini 4 Neon") };
    const opus = { ...entry("claude-opus-5-5", "Claude Opus 5.5"), safe: { ...emptySafeValues(), input_window: measured, max_output: own } };
    const html = table([neon, opus], listing([
      model({ entry: { provider: "devin", model: "gemini-4-neon" }, context_window: 1048576, max_output: 1000000 }),
      // A model whose entry has a measured window: the listing states no window for it (API 1.6.1), only its output.
      model({ id: "claude-opus-5-5", entry: { provider: "devin", model: "claude-opus-5-5" }, context_window: null, max_output: 128000, sources: { ...sources("listed"), context_window: null } }),
    ]));
    const filled = rowOf(html, "gemini-4-neon");
    expect(filled).toContain('<td class="num window-col" data-label="Context window"><span class="safe-cell listed-fill"><span class="listed-figure" title="1,048,576 tokens, as stated in the vendor&#39;s own model list, read on a subscription login through Provimux, a proxy built on CLIProxyAPI on 2026-11-22. The entry states no value of its own and providers.dev has not measured it."><span>1.05M</span><span class="badge listed">vendor list</span></span></span></td>');
    expect(filled).toContain('<td class="num" data-label="Max output"><span class="safe-cell listed-fill"><span class="listed-figure" title="1,000,000 tokens, as stated in');
    expect(filled).toContain("<span>1M</span>");
    // The entry's own values come first: the measured window stays, and so does a stated max output.
    const kept = rowOf(html, "claude-opus-5-5");
    expect(kept).toContain("≥ 999K");
    expect(kept).not.toContain("listed-figure");
    expect(kept).not.toContain("128K");
    // A listing that states nothing leaves Unknown; no listing at all changes nothing.
    const bare = rowOf(table([neon], listing([model({ entry: { provider: "devin", model: "gemini-4-neon" }, context_window: null, max_output: null, sources: sources(null) })])), "gemini-4-neon");
    expect(count(bare, ">Unknown</span>")).toBeGreaterThanOrEqual(2);
    expect(bare).not.toContain("listed-figure");
    expect(rowOf(table([neon], null), "gemini-4-neon")).not.toContain("listed-figure");
    // Another list's figure carries that list's mark.
    const pi = rowOf(table([neon], listing([model({ entry: { provider: "devin", model: "gemini-4-neon" }, sources: { ...sources("pi.dev") } })])), "gemini-4-neon");
    expect(pi).toContain('<span class="origin pi">pi.dev</span>');
    // The catalog's rows, which have no listing, are as before.
    expect(rowHtml(neon, { today })).not.toContain("listed-figure");
  });

  it("names each source of the model lists once, by what it is", () => {
    const groundtruth = { kind: "listed" as const, url: "https://github.com/ngvoicu/groundtruth/blob/main/listed.json", date: "2026-11-25", note: null };
    const inherited = { kind: "listed" as const, url: "https://models.dev/experimental/v2.0/api.json?include=openai-codex", date: "2026-11-25", note: "models.dev's records of the models an added entry inherits name, owner and released from: kimi-k3 from moonshotai/kimi-k3." };
    const line = (evidence: Listing["evidence"]): string => {
      const html = providerHtml(provider(), [], listing([model({})], { evidence }), today);
      const start = html.indexOf("How the lists are joined");
      return html.slice(start, html.indexOf("</div></dd>", start));
    };
    const devin = line([groundtruth, inherited]);
    expect(devin).toBe('How the lists are joined</a> · Sources: <a href="https://github.com/ngvoicu/groundtruth/blob/main/listed.json">the vendor&#39;s list as read, 2026-11-25</a> · <a href="https://models.dev/experimental/v2.0/api.json?include=openai-codex" title="models.dev&#39;s records of the models an added entry inherits name, owner and released from: kimi-k3 from moonshotai/kimi-k3.">models.dev&#39;s records, 2026-11-25</a>');
    expect(devin).not.toContain("listed, 2026");
    // The same address twice is one link; several evaluations are one group, numbered.
    const runs = [1, 2, 3].map((at) => ({ kind: "measured" as const, url: `https://github.com/ngvoicu/groundtruth/blob/main/results/r${at}.json`, date: at === 3 ? "2026-11-18" : "2026-11-17", note: `Run ${at}.` }));
    const codex = line([groundtruth, groundtruth, ...runs, { kind: "documented", url: "https://www.example.com/models", date: "2026-11-20", note: null }]);
    expect(count(codex, "listed.json")).toBe(1);
    expect(codex).toContain(' · 3 evaluations, 2026-11-17 to 2026-11-18: <a href="https://github.com/ngvoicu/groundtruth/blob/main/results/r1.json" title="Run 1.">1</a> <a ');
    expect(codex).toContain('>a document at example.com, 2026-11-20</a>');
    expect(line([])).toBe("How the lists are joined</a>");
    // Documents are folded behind one item with their count, after the lists and evaluations; open, the same groups.
    expect(codex).toContain('<details class="evidence-fold"><summary title="');
    expect(codex).toContain('>1 document</summary> <a href="https://www.example.com/models">a document at example.com, 2026-11-20</a></details>');
    const doc = (host: string, at: number) => ({ kind: "documented" as const, url: `https://${host}/m${at}`, date: "2026-11-25", note: `"Released ${at}."` });
    const many = line([groundtruth, inherited, ...[1, 2, 3].map((at) => doc("platform.claude.com", at)), doc("cognition.com", 1), doc("cognition.com", 1)]);
    expect(many).toBe(
      'How the lists are joined</a> · Sources: <a href="https://github.com/ngvoicu/groundtruth/blob/main/listed.json">the vendor&#39;s list as read, 2026-11-25</a> · ' +
        '<a href="https://models.dev/experimental/v2.0/api.json?include=openai-codex" title="models.dev&#39;s records of the models an added entry inherits name, owner and released from: kimi-k3 from moonshotai/kimi-k3.">models.dev&#39;s records, 2026-11-25</a> · ' +
        `<details class="evidence-fold"><summary title="${DOCUMENTS_FOLD_TITLE.replaceAll("'", "&#39;")}">4 documents</summary> ` +
        '3 documents at platform.claude.com, 2026-11-25: <a href="https://platform.claude.com/m1" title="&quot;Released 1.&quot;">1</a> <a href="https://platform.claude.com/m2" title="&quot;Released 2.&quot;">2</a> <a href="https://platform.claude.com/m3" title="&quot;Released 3.&quot;">3</a> · ' +
        '<a href="https://cognition.com/m1" title="&quot;Released 1.&quot;">a document at cognition.com, 2026-11-25</a></details>',
    );
  });

  it("puts in the fold, linked to its entry, a model of the list whose entry the page has no row for", () => {
    const html = table([], listing([model({ id: "swe-3", name: "SWE-3", entry: { provider: "devin", model: "swe-3" } })]));
    expect(rowOf(html, "swe-3")).toContain('<a href="/entries/devin/swe-3">SWE-3</a>');
  });
});

// The lists are built whole (docs/design/static-at-deploy.md, D2): every row on one page, no page links, no search form,
// and the API named at its plain address. More rows than one page of the API holds (200), to show nothing pages them.
describe("the lists, whole", () => {
  const MANY = 250;
  const ids = Array.from({ length: MANY }, (_, i) => `p-${String(i).padStart(3, "0")}`);
  const rowsOf = (html: string): string[] => [...html.matchAll(/<tr><th scope="row"><a href="([^"]+)"/g)].map((match) => match[1]!);
  const noPaging = (html: string): void => {
    expect(html).not.toMatch(/aria-label="Pages"|Page \d+ of|offset=|id="prev"|id="next"/);
    expect(html).not.toContain("<form");
  };

  it("lists every provider, in the order given, with the API at its plain address", () => {
    const providers = ids.map((id, at) => ({ id, name: `Provider ${at}`, access: at % 3 === 0 ? "subscription" : "api", access_reviewed: true, entry_count: at, evidence_entry_count: 0, origin: at % 5 === 0 ? "added" : "upstream" }) as unknown as ProviderSummary);
    const html = providersHtml(providers);
    expect(rowsOf(html)).toEqual(ids.map((id) => `/providers/${id}/`));
    expect(html).toContain('<p class="lead mt-3">250 providers. Access describes how each provider is reached.</p>');
    expect(html).toContain('<a href="/api/v3/meta"><code>GET /api/v3/meta</code></a>');
    noPaging(html);
    expect(providersHtml([])).toContain('<p class="empty">No providers.</p>');
  });

  it("lists every canonical model, in the order given, with the API at its plain address", () => {
    const models = ids.map((id, at) => ({ id: `lab/${id}`, name: `Model ${at}`, entry_count: 2, subscription_entry_count: 1, evidence_entry_count: 0 }) as unknown as CanonicalModel);
    const html = modelsHtml(models);
    expect(rowsOf(html)).toEqual(ids.map((id) => `/models/lab/${id}/`));
    expect(html).toContain("250 canonical models.");
    expect(html).toContain('<a href="/api/v3/entries"><code>GET /api/v3/entries</code></a>');
    noPaging(html);
  });

  it("lists every correction and every evaluation on the evidence page, the cache evaluations folded as before", () => {
    const meta = { counts: { corrected_entries: MANY, added_providers: 0, cache_evaluations: MANY, limit_evaluations: MANY }, cache_ages_s: CACHE_AGES_S, issues: [], exclusions: [] } as unknown as Meta;
    const corrections = ids.map((id) => ({ provider: id, entry_refs: [`${id}/m`], change: { path: "limit.context", op: "set", value: 1000, had_upstream: false, upstream: null, reason: `Reason ${id}`, evidence: [] } }) as Correction);
    const of = (id: string) => ({ entry_ref: `${id}/m`, entry_name: `M ${id}` });
    const cache = ids.map((id) => ({ kind: "cache", ...of(id), ...run(`run-${id}`, "direct", "short", [[0, 1, 1], [300, 3, 3]]) }) as unknown as CacheEvaluationRecord);
    const limits = ids.map((id) => ({ kind: "limit", ...of(id), ...limitOf({ context: 1000, date: "2026-11-04" }) }) as unknown as LimitEvaluationRecord);
    const html = evidenceHtml(meta, corrections, [], cache, limits, { date: new Date("2026-11-14T00:00:00Z"), stale_after_days: 90 });
    for (const id of ids) {
      expect(html).toContain(`Reason ${id}`);
      expect(html).toContain(`<a href="/entries/${id}/m#cache">`);
      expect(html).toContain(`<a href="/entries/${id}/m#limits">`);
    }
    expect(html).toContain("<details><summary>250 cache evaluations</summary>");
    for (const path of ["/api/v3/entries?origin=modified,added", "/api/v3/entries?evaluated=true", "/api/v3/meta"]) expect(html).toContain(`<a href="${path}"><code>GET ${path}</code></a>`);
    noPaging(html);
    expect(evidenceHtml(meta, [], [], [], [], { date: new Date("2026-11-14T00:00:00Z"), stale_after_days: 90 })).toContain('<p class="muted">No corrections.</p>');
  });
});
