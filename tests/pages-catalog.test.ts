import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { handleApi } from "../src/core/api.ts";
import { LIFETIME_KNOWN, lifetimeChoice, lifetimeOptions } from "../src/core/catalog-filters.ts";
import { catalogHtml, type Envelope } from "../src/core/catalog-view.ts";
import { WORKDAY_LISTED } from "../src/core/crawl.ts";
import { CorrectionSchema, DocumentationSchema, FacetsSchema, one, pageOf } from "../src/core/contract.ts";
import type { Summary } from "../src/core/entries.ts";
import { escapeHtml, modelHref, providerHref } from "../src/core/format.ts";
import { renderPage } from "../src/core/pages.ts";
import { fillShell, MARK } from "../src/core/page-shell.ts";
import { DEFAULT_LIMIT, parseQuery, serializeQuery, SITE_DEFAULT } from "../src/core/query.ts";
import { INTERNAL_CATALOG_ENTRIES } from "../src/core/v3/routes.ts";
import { edge, fileLayer } from "./edge.ts";
import type { Meta } from "../src/core/schema.ts";
import { TEAM_OFFER } from "../src/core/owner.ts";
import { buildSite, depsFrom, type Deps, fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";
import { initPagesFixture, now, shell, type PagesFixture } from "./pages-fixtures.ts";

let fixture: PagesFixture;
let deps: Deps;
let dataDir: string;

beforeAll(async () => {
  fixture = await initPagesFixture();
  ({ deps, dataDir } = fixture);
});

const api = (path: string) => fixture.api(path);
const page = (path: string, read = api) => fixture.page(path, read);

describe("API response boundary", () => {
  it("serves filter options, grouped corrections, provider search and reference content through documented contracts", async () => {
    const facets = one(FacetsSchema).parse(await (await api("/api/v1/facets")).json()).data;
    expect(facets.providers).toHaveLength(31);
    expect(facets.types).toEqual(["chat", "embedding"]);
    const corrections = pageOf(CorrectionSchema).parse(await (await api("/api/v1/corrections?provider=provider-01")).json());
    expect(corrections.data[0]?.entry_refs).toEqual(["provider-01/model-1"]);
    expect(corrections.data[0]?.change.value).toBe(5000000);
    expect((await (await api("/api/v1/providers?q=Provider%202&limit=200")).json() as { data: { id: string }[] }).data.every((item) => item.id.includes("2"))).toBe(true);
    one(DocumentationSchema).parse(await (await api("/api/v1/docs/methodology")).json());
    one(DocumentationSchema).parse(await (await api("/api/v1/docs/contributing")).json());
    expect((await api("/api/v1/docs/missing")).status).toBe(404);
    expect((await api("/api/v1/corrections?limit=0")).status).toBe(400);
  });

  it("renders every public page family from API responses, without access to an index or catalog", async () => {
    const routes = [
      ["/", "/_catalog/entries?"],
      ["/providers/", "/api/v1/providers?"],
      ["/providers/provider-02/", "/api/v1/providers/provider-02"],
      ["/models/", "/api/v1/models?"],
      ["/models/lab/model-4/", "/api/v1/models/lab/model-4"],
      ["/entries/provider-02/lab/model-4", "/api/v1/entries/provider-02/lab/model-4"],
      ["/evidence/", "/api/v1/corrections?"],
      ["/docs/api/", "/api/v3/openapi.json"],
      ["/docs/methodology/", "/api/v1/docs/methodology"],
      ["/docs/licensing/", "/api/v1/docs/licensing"],
      ["/docs/contributing/", "/api/v1/docs/contributing"],
    ];
    for (const [path, endpoint] of routes) {
      const calls: string[] = [];
      const response = await page(path!, async (path) => { calls.push(path); return api(path); });
      expect(response.status, path).toBe(200);
      const html = await response.text();
      expect(html).not.toContain("%%PAGE_");
      // The dataset version is on the home page only (docs/design/static-at-deploy.md, D3).
      if (path === "/") expect(html).toContain(deps.meta.dataset_version);
      else expect(html, path).not.toContain(deps.meta.dataset_version);
      expect(calls.some((call) => call.startsWith(endpoint!)), path).toBe(true);
      expect(calls.every((call) => call.startsWith("/api/v1/") || call.startsWith("/api/v3/") || call.startsWith("/_catalog/"))).toBe(true);
    }
  });

  it("prints a provider's models from /api/v1/providers/{provider} and /api/v1/listings/{provider}, as the API answers them, in one table", async () => {
    const calls: string[] = [];
    const listing = {
      provider: "provider-02", basis: "listed", listed_at: "2026-11-13", client: "provimux", client_label: "API response only", model_count: 2,
      lists: { listed: { listed_at: "2026-11-13", model_count: 1 }, "providers.dev": null, "models.dev": { listed_at: "2026-11-12", model_count: 1 }, "pi.dev": null },
      evidence: [{ kind: "listed", url: "https://example.com/listed.json", date: "2026-11-13", note: null }],
      models: [
        { id: "lab/model-4", name: "Model four", entry: { provider: "provider-02", model: "lab/model-4" }, listed_by: ["models.dev"] },
        { id: "not-an-entry", name: "Not an entry", entry: null, plans: ["pro"], listed_by: ["listed"] },
      ].map((model) => ({
        owner: null, canonical: null, released: null, context_window: 2000000, max_input: null, max_output: null, input_modalities: null, output_modalities: null, reasoning: null,
        web_search: null, aliases: [], variants: [], plans: [], hidden: null,
        changed: { "models.dev": "2026-11-12", "pi.dev": null },
        sources: { name: "listed", owner: null, released: null, context_window: "listed", max_input: null, max_output: null, input_modalities: null, output_modalities: null, reasoning: { supported: null, levels: null, budget_min: null, budget_max: null, can_disable: null, dynamic: null, disable_with: null }, web_search: null, aliases: null, variants: null, plans: null, hidden: null },
        ...model,
      })),
    };
    const html = await (await page("/providers/provider-02/", async (path) => {
      calls.push(path);
      if (path === "/api/v1/listings/provider-02") return Response.json({ meta: { dataset_version: deps.meta.dataset_version }, data: listing });
      return api(path);
    })).text();
    expect(calls).toContain("/api/v1/listings/provider-02");
    // Each list in the facts with its date; one table of models, the entry with a row of its own, the listed model folded under it.
    expect(html).toContain('<dt class="muted">Model lists</dt><dd><span class="sources side"><span class="badge listed" title="The vendor&#39;s own model list, read through API response only: 1 model.">vendor list</span><span class="muted date" title="The day the vendor&#39;s list was read.">2026-11-13</span><span class="origin upstream" title="models.dev&#39;s list of this provider: 1 model.">models.dev</span><span class="muted date" title="models.dev&#39;s list of this provider last changed on this date.">2026-11-12</span></span>');
    expect(html.split("Read from one account&#39;s model list on that date; other plans may offer more or fewer models.").length - 1).toBe(1);
    expect(html).toContain("<div class=\"hint mt-1\">The vendor's list, 2026-11-13. Read from one account&#39;s model list");
    expect(html.split("<table").length - 1).toBe(1);
    expect(html).not.toContain("Model list</h2>");
    expect(html).toContain('<code>lab/model-4</code>');
    expect(html).toContain('<span class="count">1 more model</span>');
    expect(html).toContain('<span class="listed-name">Not an entry</span>');
    expect(html).toContain(">Not evaluated</span>");
    expect(html).toContain(">Plans: pro</div>");
    expect(html).toContain('<span title="2,000,000 tokens. From the vendor&#39;s own list.">2M</span>');
    // As published: the fixture's provider has models.dev's list of it, whose every model has its entry.
    const published = await (await page("/providers/provider-02/")).text();
    expect(published).toContain('<span class="origin upstream" title="models.dev&#39;s list of this provider: ');
    expect(published).toContain('<a href="/api/v3/readings/provider-02"><code>GET /api/v3/readings/provider-02</code></a>');
  });

  it("says a provider has no model list where the API has none for it, and fails where the API cannot answer", async () => {
    expect((await api("/api/v1/listings/added-login")).status).toBe(404);
    const response = await page("/providers/added-login/");
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("<dt class=\"muted\">Model lists</dt><dd><span class=\"muted\">None yet: no source gives a list of this provider's models.</span></dd>");
    expect(html).not.toContain("more-models");
    expect(html).not.toContain("/api/v3/readings/added-login");
    // A listing the API cannot serve is not "no list": the page is unavailable, as for any other answer it lacks.
    const failed = await page("/providers/provider-02/", async (path) => path.startsWith("/api/v1/listings/") ? new Response(null, { status: 503 }) : api(path));
    expect(failed.status).toBe(503);
  });

  it("uses response values even when they differ from internal dataset objects", async () => {
    const response = await page("/models/lab/model-4/", async (path) => {
      const response = await api(path);
      const body = await response.json() as { data: { name: string; entry_count: number; generated_at: string } };
      if (path === "/api/v1/models/lab/model-4") { body.data.name = "API response only"; body.data.entry_count = 12345; }
      if (path === "/api/v1/meta") (body.data as unknown as Meta).upstream.fetched_at = "2030-01-02T03:04:00Z";
      return Response.json(body);
    });
    const html = await response.text();
    expect(html).toContain("<h1>API response only</h1>");
    expect(html).toContain("12,345");
    expect(html).toContain('<li><a href="/#dataset">Version and publication</a></li>');
    expect(html).not.toContain("2030-01-02");
  });

  it("prints cache lifetimes from safe, and the lifetime each client held under them", async () => {
    // Documented lifetimes, caching with no lifetime, does not cache, nothing known; and the lists.
    const paths = ["/?provider=provider-02&limit=8", "/providers/provider-02/", "/models/lab/model-4/", "/entries/provider-02/lab/model-4", "/entries/provider-02/model-1", "/entries/provider-02/lab/model-2", "/entries/provider-02/model-3"];
    for (const path of paths) {
      const response = await page(path);
      expect(response.status, path).toBe(200);
      const html = await response.text();
      expect(html, path).not.toContain("Cache, measured");
    }
    // model-4 documents 5m and 1h: the two values, and no documented lifetime listed under them.
    const entry = await (await page("/entries/provider-02/lab/model-4")).text();
    expect(entry).toContain("<h3>Cache evaluations</h3>");
    expect(entry).not.toContain('<tbody class="item documented">');
    expect(entry).toContain('<th scope="rowgroup" title="Short retention: the cache a request gets without asking for a lifetime, or with the provider\'s shortest setting.">Short retention</th>');
    // The values, without the Source cell beside each.
    expect(entry.replace(/<td class="origin-cell[\s\S]*?<\/td>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).toContain("Cache lifetime, short Without asking for a lifetime, or with the shortest one 5 min Cache lifetime, long When the request asks for a longer lifetime 1 h");
    const catalog = await (await page("/?provider=provider-02&limit=8")).text();
    expect(catalog).toContain('<td class="life-col" data-label="Cache lifetime"><span class="lifes">');
    expect(catalog).toContain('<a class="plain" href="/entries/provider-02/lab/model-4#cache" title="300 s.">5 min</a>');
  });

  it("prints the context window from safe.input_window of the API's answer, on the lists and on the entry page", async () => {
    // A value that is in no entry of the fixture: whatever the pages print of it, they read from the answer.
    const value = {
      value: 1047604, unit: "tokens", at_least: true, scope: "input", window_tokens: 1050000, source: "measured", date: "2026-11-10", agreement: "single",
      sources: [{ source: "measured", value: 1047604, withheld: false, at_least: true, below: 1050000, scope: "input", date: "2026-11-10", evidence_url: "https://example.com/limits.jsonl", client: "cliproxyapi", client_label: "Requests sent through Provimux", client_kind: "proxy", evaluation_id: null }],
    };
    type Answer = { data: unknown };
    const swapped = async (path: string): Promise<Response> => {
      const response = await api(path);
      if (!/^\/(?:_catalog\/entries|api\/v1\/(?:entries|providers\/|models\/))/.test(path)) return response;
      const answer = await response.json() as Answer;
      const swap = (inner: unknown, key = ""): unknown => {
        if (Array.isArray(inner)) return inner.map((item) => swap(item));
        if (inner === null || typeof inner !== "object") return inner;
        return Object.fromEntries(Object.entries(inner).map(([name, item]) => [name, key === "safe" && name === "input_window" ? value : swap(item, name)]));
      };
      return Response.json({ ...answer, data: swap(answer.data) });
    };
    for (const path of ["/?provider=provider-02&limit=8", "/providers/provider-02/", "/models/lab/model-4/"]) {
      const html = await (await page(path, swapped)).text();
      expect(html, path).toContain('title="At least 1,047,604 tokens. 1,050,000 including the response.">≥ 1.04M</a>');
      // As published, the fixture's own value.
      const published = await (await page(path)).text();
      expect(published, path).not.toContain("≥ 1.04M");
      expect(published, path).not.toMatch(/class="basis|>documented<|>measured</);
    }
    const entry = await (await page("/entries/provider-02/lab/model-4", swapped)).text();
    expect(entry).toContain('<span class="safe-cell"><span class="bound">at least</span> 1,047,604 <span class="unit">tokens</span></span>');
    expect(entry.split("1,050,000 including the response")).toHaveLength(3);
    const published = await (await page("/entries/provider-02/lab/model-4")).text();
    expect(published).toContain('<h2 id="limits">Limits</h2>');
    expect(published).not.toContain("1,047,604");
  });


  it("is page one of the catalog in the site's order, and says that filters need JavaScript", async () => {
    const plain = await (await page("/")).text();
    const result = await (await api(`/api/v3/entries?${SITE_DEFAULT}`)).json() as { total: number; data: { provider: string; model: string }[] };
    expect([...plain.matchAll(/data-copy="([^"]+)" aria-label="Copy entry id"/g)].map((match) => match[1])).toEqual(result.data.map((item) => `${item.provider}/${item.model}`));
    expect(plain).toContain(`<code>/api/v3/entries?${escapeHtml(SITE_DEFAULT)}</code>`);
    expect(plain).toContain(`Page 1 of ${Math.ceil(result.total / 50)}`);
    expect(plain).toContain("<noscript><p class=\"note mt-3\">Filters, sorting and further pages need JavaScript. Without it, this page lists the first 50 entries; each provider's page lists all of its entries.</p></noscript>");
  });


  it("the home page's lead names no count, and its facts line carries the counts from /api/v1/meta and the facets", async () => {
    const { data: meta } = (await (await api("/api/v1/meta")).json()) as { data: Meta };
    expect(meta.pi.snapshot).toBeNull();
    const facets = one(FacetsSchema).parse(await (await api("/api/v1/facets")).json()).data;
    const html = await (await page("/")).text();
    const lead = html.match(/<p class="lead">([\s\S]*?)<\/p>/)![1]!;
    expect(lead).toBe('Context window, maximum output, price and prompt caching for every model, at every provider and for each way in. Built on <a href="https://models.dev">models.dev</a>, with our own <a href="/?origin=modified,added">corrections and measurements</a> on top. Each quantity has one value; <a href="/docs/methodology/#safe-values">a warning</a> marks where its sources disagree.');
    const facts = html.match(/<p class="facts-line muted">([\s\S]*?)<\/p>/)![1]!;
    const n = (value: number) => value.toLocaleString("en-US");
    expect(facts).toBe(`<span>${n(meta.counts.entries)} entries</span><span><a href="/?origin=modified,added">${n(facets.evidence_entries)} corrected or evaluated</a></span><span>${n(meta.counts.providers)} providers, <a href="/?access=subscription">${n(facets.subscription_providers)} by subscription</a></span><span><a href="/models/">${n(meta.counts.models)} models</a></span><span><a href="/evidence/#cache">${n(meta.counts.cache_evaluations)} cache evaluations</a></span>${WORKDAY_LISTED ? '<span><a href="/benchmarks/working-day/">Working-day benchmark</a></span>' : ""}<span>Updated ${meta.generated_at.slice(0, 10)}</span>`);
    // Under the facts, on the first screen: what the owner offers teams, by the one address and label of
    // src/core/owner.ts. GitHub Sponsors is in the footer, beside Contributing.
    expect(TEAM_OFFER).toEqual({ href: "https://ngvoicu.dev/consulting/", label: "Setup and workshops for teams" });
    expect(html).toContain('<p class="offer-line muted">From Gabriel Voicu, who maintains providers.dev: <a href="https://ngvoicu.dev/consulting/">Setup and workshops for teams</a>.</p></header>');
    expect(html.indexOf('<p class="offer-line muted">')).toBeLessThan(html.indexOf('<form id="filters"'));
  });

  it("has a control in the catalog's form for each filter a visitor sets, and carries the site's order", async () => {
    const html = (await (await page("/")).text()).match(/<form id="filters"[\s\S]*?<\/form>/)?.[0] ?? "";
    const names = [...html.matchAll(/<(?:input|select)\b[^>]*\bname="([^"]+)"/g)].map((match) => match[1]);
    expect(names).toEqual(["q", "provider", "access", "type", "cache", "cache_mode", "lifetime_basis", "origin", "evaluated", "min_input_window", "min_output", "max_age_months", "cache_management", "disagree", "sort", "order", "limit"]);
  });

  // The page a build writes is the site's own view; a view with a filter is the same function over that query.
  const catalog = async (search: string): Promise<{ html: string; api: string; total: number }> => {
    const parsed = parseQuery(new URLSearchParams(search));
    if (!parsed.ok) throw new Error(`not a valid query: ${search}`);
    const result = await (await api(`${INTERNAL_CATALOG_ENTRIES}?${serializeQuery(parsed.query)}`)).json() as Envelope<Summary>;
    const facets = one(FacetsSchema).parse(await (await api("/api/v1/facets")).json()).data;
    const { data: meta } = (await (await api("/api/v1/meta")).json()) as { data: Meta };
    const html = catalogHtml(result, parsed.query, facets, meta, new URL(`/?${search}`, "https://providers.dev"), { date: now(), generated_at: meta.generated_at, stale_after_days: meta.stale_after_days, docs: meta.provider_docs });
    return { html, api: `/api/v3/entries?${serializeQuery(parsed.query)}`, total: result.total };
  };
  const lifetimeList = (html: string): string => html.match(/<select name="lifetime_basis">[\s\S]*?<\/select>/)?.[0] ?? "";

  it("offers Cache lifetime as Any or Has data, and Has data is both bases of lifetime_basis in either order", async () => {
    expect(LIFETIME_KNOWN).toBe("measured,documented");
    expect([lifetimeChoice(undefined), lifetimeChoice([]), lifetimeChoice(["measured", "documented"]), lifetimeChoice(["documented", "measured"]), lifetimeChoice(["measured"]), lifetimeChoice(["documented"])])
      .toEqual(["", "", LIFETIME_KNOWN, LIFETIME_KNOWN, "measured", "documented"]);
    expect(lifetimeOptions("")).toEqual([[LIFETIME_KNOWN, "Has data"]]);
    expect(lifetimeOptions(LIFETIME_KNOWN)).toEqual([[LIFETIME_KNOWN, "Has data"]]);

    const plain = (await catalog(SITE_DEFAULT)).html;
    expect(plain).toContain(`Cache lifetime<select name="lifetime_basis"><option value="">Any</option><option value="measured,documented">Has data</option></select>`);
    // Between the two other cache filters and the source, beside Evaluated: a control of its own.
    expect(plain.indexOf('name="cache_mode"')).toBeLessThan(plain.indexOf('name="lifetime_basis"'));
    expect(plain.indexOf('name="lifetime_basis"')).toBeLessThan(plain.indexOf('name="origin"'));

    const both = await catalog("lifetime_basis=measured,documented");
    const reversed = await catalog("lifetime_basis=documented,measured");
    for (const view of [both, reversed]) {
      expect(lifetimeList(view.html)).toBe('<select name="lifetime_basis"><option value="">Any</option><option value="measured,documented" selected>Has data</option></select>');
      // One control carries the parameter: no hidden input repeats it.
      expect(view.html.split('name="lifetime_basis"')).toHaveLength(2);
      expect(view.html).toContain(`<a id="api-link" class="min-w-0 break-all sm:truncate" href="${escapeHtml(view.api)}"><code>${escapeHtml(view.api)}</code></a><button type="button" id="api-copy" class="copy" data-copy="${escapeHtml(view.api)}">Copy</button>`);
    }
    // The address keeps the order it came in; the rows are the same either way.
    expect(both.api).toBe("/api/v3/entries?lifetime_basis=measured%2Cdocumented");
    expect(reversed.api).toBe("/api/v3/entries?lifetime_basis=documented%2Cmeasured");
    expect(reversed.total).toBe(both.total);
    expect(both.total).toBeGreaterThan(0);
    expect(both.total).toBeLessThan((await catalog(SITE_DEFAULT)).total);
  });

  it("hides the Cache management column until it is asked for, and shows it in every view filtered by it", async () => {
    const plain = (await catalog(SITE_DEFAULT)).html;
    expect(plain).toContain('<table class="entries stack-tablet" id="entries"');
    expect(plain).toContain('<label class="column-toggle"><input type="checkbox" id="show-cache-management" autocomplete="off">Cache management column</label>');
    // The control only shows a column: it is no part of the form, whose controls filter.
    expect(plain.indexOf('id="show-cache-management"')).toBeGreaterThan(plain.indexOf("</form>"));
    expect(plain.split('class="cache-management-col"')).toHaveLength(plain.split("<tr>").length);

    const filtered = await catalog("cache_management=any");
    expect(filtered.api).toBe("/api/v3/entries?cache_management=any");
    expect(filtered.html).toContain('<table class="entries stack-tablet show-cache-management" id="entries"');
    expect(filtered.html).toContain('id="show-cache-management" autocomplete="off" checked disabled>');
    expect(filtered.html).toContain('<option value="any" selected>Supported</option>');
    expect((await api("/api/v3/entries?cache_management=yes")).status).toBe(400);
  });

  it("shows a shared link's one lifetime basis as its own option, and keeps it in the JSON link and the pages", async () => {
    for (const [basis, label] of [["measured", "Measured"], ["documented", "Documented"]] as const) {
      expect(lifetimeOptions(basis), basis).toEqual([[LIFETIME_KNOWN, "Has data"], [basis, label]]);
      const view = await catalog(`lifetime_basis=${basis}&limit=1`);
      expect(lifetimeList(view.html), basis).toBe(`<select name="lifetime_basis"><option value="">Any</option><option value="measured,documented">Has data</option><option value="${basis}" selected>${label}</option></select>`);
      expect(view.html.split('name="lifetime_basis"'), basis).toHaveLength(2);
      expect(view.api, basis).toBe(`/api/v3/entries?lifetime_basis=${basis}&limit=1`);
      expect(view.html, basis).toContain(`href="${escapeHtml(view.api)}"><code>${escapeHtml(view.api)}</code></a><button type="button" id="api-copy" class="copy" data-copy="${escapeHtml(view.api)}">Copy</button>`);
      // The next page asks for the same basis; a view of one page has no link to follow.
      expect(view.html, basis).toContain(view.total > 1 ? `<a id="next" class="button" href="/?lifetime_basis=${basis}&amp;limit=1&amp;offset=1">Next</a>` : '<a id="next" class="button" aria-disabled="true">Next</a>');
    }
    // The fixture has documented lifetimes on more than one entry, so the link above was one to follow.
    const second = await catalog("lifetime_basis=documented&limit=1&offset=1");
    expect(second.total).toBeGreaterThan(1);
    expect(second.html).toContain('<a id="prev" class="button" href="/?lifetime_basis=documented&amp;limit=1&amp;offset=0">Previous</a>');
    // The form never carries the page: a new filter starts at the first one.
    expect(second.html).not.toContain('name="offset"');
  });


  it("takes the age columns of results by age from the published meta, on the entry page and the evidence page", async () => {
    // A publication whose ages are 10 minutes and 1 h 5: every table of results by age has those columns, after the control.
    const twoAges = async (path: string): Promise<Response> => {
      if (path !== "/api/v1/meta") return api(path);
      const answer = await (await api(path)).json() as { meta: unknown; data: { cache_ages_s: number[] } };
      return Response.json({ ...answer, data: { ...answer.data, cache_ages_s: [600, 3900] } });
    };
    const entry = await (await page("/entries/provider-02/lab/model-4", twoAges)).text();
    expect([...entry.matchAll(/<th scope="col" class="age"[^>]*>([^<]+)<\/th>/g)].map((match) => match[1])).toEqual(["At once", "10 min", "1 h 5"]);
    expect(entry).toContain('<th scope="colgroup" colspan="3" class="span"><span class="sr-only">Time since the prompt was cached');
    const strip = '<span class="strip"><span class="control">once</span><span>10m</span><span>65m</span></span>';
    const evidence = await (await page("/evidence/", twoAges)).text();
    expect(evidence).toContain(`<span class="heat-strip strip-head" aria-hidden="true"><span></span>${strip}`);
    expect(evidence).not.toContain("<span>2.5m</span>");
    // As published, the ladder of the build.
    const published = await (await page("/evidence/")).text();
    expect(published).toContain("<span>2.5m</span>");
  });


  it("fails visibly on API errors (including missing v3 readings or meta) and never silently degrades entry pages", async () => {
    const response = await page("/providers/", async (path) => path === "/api/v1/meta" ? api(path) : new Response(null, { status: 503 }));
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("Provider 2");
    expect((await page("/models/no-such/model")).status).toBe(404);
    // Entry pages MUST fail loudly with 503 when /api/v3/readings/{provider}, /api/v3/meta, or the model reading is missing.
    const noReading = await renderPage("/entries/provider-02/lab/model-4", fixture.pageDeps(async (path) =>
      path === "/api/v3/readings/provider-02" ? new Response(null, { status: 404 }) : api(path),
    ));
    expect(noReading.status).toBe(503);
    const noV3Meta = await renderPage("/entries/provider-02/lab/model-4", fixture.pageDeps(async (path) =>
      path === "/api/v3/meta" ? new Response(null, { status: 503 }) : api(path),
    ));
    expect(noV3Meta.status).toBe(503);
    const missingModel = await renderPage("/entries/provider-02/lab/model-4", fixture.pageDeps(async (path) => {
      if (path !== "/api/v3/readings/provider-02") return api(path);
      const body = await (await api(path)).json() as { meta: unknown; data: { provider: string; readings: { model: string }[] } };
      return Response.json({ ...body, data: { ...body.data, readings: body.data.readings.filter((r) => r.model !== "lab/model-4") } });
    }));
    expect(missingModel.status).toBe(503);
    // Withheld rate explanations from build-time withheld metadata render in both HTML and Markdown.
    const withHeld = await renderPage("/entries/provider-02/lab/model-4", {
      ...fixture.pageDeps(),
      withheld: { "provider-02/lab/model-4": [{ meter: "text.input", when: {}, reason: "unsupported_condition", fields: ["holiday"] }] },
    });
    expect(withHeld.status).toBe(200);
    expect(withHeld.html).toContain("Withheld for unsupported conditions.");
    expect(withHeld.markdown).toContain("Withheld for unsupported conditions.");
    const result = fillShell(`${MARK.title}${MARK.html}`, { title: MARK.html, html: "actual content", description: "", head: "", dataset: "", nav: "" });
    expect(result).toBe(`${MARK.html}actual content`);
  });

  it("invalidates response validators on publication changes and does not reuse them across queries", async () => {
    const first = await api("/api/v1/entries?limit=1");
    const request = new Request("https://providers.dev/api/v1/entries?limit=1", { headers: { "If-None-Match": first.headers.get("etag")! } });
    expect((await handleApi(request, { ...deps, meta: { ...deps.meta, generated_at: "2030-01-01T00:00:00Z" } })).status).toBe(200);
    const other = await handleApi(new Request("https://providers.dev/api/v1/entries?limit=2", { headers: request.headers }), deps);
    expect(other.status).toBe(200);
  });
});

// A deploy puts the Worker and its files live together, so nothing is pinned: the data is placed at /data/, with no
// snapshot folder and no pointer, and the next request reads what is there (docs/design/static-at-deploy.md, section 3).
it("publishes new data without rebuilding the shell: the next request reads the new publication from /data/ and the pages", async () => {
  const destination = tempDataDir();
  mkdirSync(join(destination, "site-shell"));
  writeFileSync(join(destination, "site-shell", "index.html"), shell);
  await buildSite(join(dataDir, "published"), destination);
  const site = edge(destination);
  const before = depsFrom(join(dataDir, "published"));
  // Legacy v1 index exports are retired and absent from dist/data/; private v3 assets live under /data/v3/.
  const placed = join(destination, "data");
  expect([existsSync(join(placed, "index.json")), existsSync(join(placed, "index.json.deflate")), existsSync(join(destination, "api.json.deflate")), existsSync(join(destination, "current.json")), existsSync(join(destination, "snapshots"))]).toEqual([false, false, false, false, false]);
  expect((await site.fetch(new Request("https://providers.dev/data/index.json"))).status).toBe(410);
  expect((await site.fetch(new Request("https://providers.dev/api/v1/entries"))).status).toBe(410);
  const first = await site.fetch(new Request("https://providers.dev/providers/provider-02/"));
  const etag = first.headers.get("etag")!;
  expect(first.status).toBe(200);
  const changed = fixtureUpstream();
  changed["provider-02"]!.name = "Updated by data publication";
  changed["provider-02"]!.models["lab/model-4"]!.name = "Updated data entry";
  await sync({ dataDir, fetch: fetchReturning(JSON.stringify(changed), { headers: { etag: '"next"' } }) });
  expect(publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-11-15T00:00:00Z"), v3: true }).ok).toBe(true);
  await buildSite(join(dataDir, "published"), destination);
  const current = depsFrom(join(dataDir, "published"));
  expect(current.meta.dataset_version).not.toBe(before.meta.dataset_version);
  const shard = await (await site.fetch(new Request("https://providers.dev/api/v3/readings/provider-02"))).json() as { data: { readings: { model: string; name: string }[] } };
  expect(shard.data.readings.find((r) => r.model === "lab/model-4")?.name).toBe("Updated data entry");
  const second = await site.fetch(new Request("https://providers.dev/providers/provider-02/", { headers: { "If-None-Match": etag } }));
  expect(second.status).toBe(200);
  const html = await second.text();
  expect(html).toContain("<h1>Updated by data publication</h1>");
  expect(html).toContain("Updated data entry");
  expect(readFileSync(join(destination, "site-shell", "index.html"), "utf8")).toBe(shell);
  expect((await site.fetch(new Request("https://providers.dev/current.json"))).status).toBe(404);
  expect((await site.fetch(new Request("https://providers.dev/api/v3/entries"))).headers.get("X-Dataset-Version")).toBe(current.meta.dataset_version);
});

it("sends www and plain http at the edge to https://providers.dev in one step, and serves a local preview and any other host as they come", async () => {
  const destination = tempDataDir();
  mkdirSync(join(destination, "site-shell"));
  writeFileSync(join(destination, "site-shell", "index.html"), shell);
  await buildSite(join(dataDir, "published"), destination);
  let reads = 0;
  const files = fileLayer(destination);
  const site = edge(destination, (request) => { reads += 1; return files(request); });
  // At the edge Cloudflare sets X-Forwarded-Proto to the protocol the visitor used.
  const get = (url: string, proto?: string) => site.fetch(new Request(url, { headers: proto ? { "X-Forwarded-Proto": proto } : {} }));
  for (const path of ["/some/path?x=1", "/", "/api/v3/entries?limit=1&offset=2", "/api/v1/entries?limit=1&offset=2", "/favicon.svg"]) {
    for (const [origin, proto] of [["http://providers.dev", "http"], ["https://www.providers.dev", "https"], ["http://www.providers.dev", "http"]] as const) {
      const redirect = await get(`${origin}${path}`, proto);
      // One step: www over http goes straight to the https apex, not to https://www first.
      expect([origin, redirect.status, redirect.headers.get("Location")]).toEqual([origin, 301, `https://providers.dev${path}`]);
    }
  }
  // A path that looks like another host stays a path on providers.dev.
  expect((await get("https://www.providers.dev//evil.example/x?y=1", "https")).headers.get("Location")).toBe("https://providers.dev//evil.example/x?y=1");
  expect((await get("http://providers.dev//evil.example/x", "http")).headers.get("Location")).toBe("https://providers.dev//evil.example/x");
  // The redirect comes before anything else: no asset is read for it.
  expect(reads).toBe(0);
  const served: [string, string | undefined][] = [
    ["https://providers.dev", "https"],
    // wrangler dev with `routes` in wrangler.jsonc: the local Worker sees the production host over http, no header.
    ["http://providers.dev", undefined],
    ["http://localhost:8787", undefined],
    ["http://localhost:8787", "http"],
    ["http://127.0.0.1:8788", undefined],
    ["http://providers-dev.example.workers.dev", "http"],
    ["https://other.providers.dev", "https"],
    // A local preview never sees an edge header, whatever host it is given.
    ["http://www.providers.dev", undefined],
  ];
  for (const [origin, proto] of served) {
    const page = await get(`${origin}/providers/provider-02/`, proto);
    const api = await get(`${origin}/api/v3/entries?limit=1`, proto);
    expect([origin, proto, page.status, page.headers.get("Location"), api.status, api.headers.get("Location")]).toEqual([origin, proto, 200, null, 200, null]);
  }
});

it("keeps listing-only providers in listings and readings after pruning them from the catalog and pages", async () => {
  const emptied = tempDataDir();
  const upstream = fixtureUpstream();
  upstream["old-router"] = { id: "old-router", name: "Old router", doc: "https://example.com", models: { "oldfam-1": { id: "oldfam-1", name: "Oldfam 1", family: "oldfam" }, "oldfam-1.5": { id: "oldfam-1.5", name: "Oldfam 1.5", family: "oldfam" } } };
  upstream["empty-router"] = { id: "empty-router", name: "Empty router", models: {} };
  await sync({ dataDir: emptied, fetch: fetchReturning(JSON.stringify(upstream)) });
  writeAuthored(emptied);
  writeFileSync(join(emptied, "authored", "catalog-rules.yaml"), "exclude:\n  - { id: oldfam-before-2, family: oldfam, word: oldfam, before: \"2\", leaves_out: Oldfam before 2, reason: Editorial choice., date: \"2026-11-16\" }\n");
  const report = publish({ dataDir: emptied, rootDir: ROOT, now, v3: true });
  expect([report.errors, report.issues, report.meta?.counts.providers, report.meta?.exclusions[0]?.entries]).toEqual([[], [], 31, 2]);
  const destination = tempDataDir();
  mkdirSync(join(destination, "site-shell"));
  writeFileSync(join(destination, "site-shell", "index.html"), shell);
  await buildSite(join(emptied, "published"), destination, { now });
  const site = edge(destination);
  const get = (path: string) => site.fetch(new Request(`https://providers.dev${path}`));
  for (const id of ["old-router", "empty-router"]) {
    expect((await get(`/providers/${id}/`)).status).toBe(404);
  }
  const entries = await (await get("/api/v3/entries?provider=old-router&q=oldfam")).json() as { total: number; data: unknown[] };
  expect([entries.total, entries.data]).toEqual([0, []]);
  const metaBody = await (await get("/api/v3/meta")).json() as { providers: { id: string; entry_count: number }[]; directory: { providers: string[] } };
  expect(metaBody.providers).toHaveLength(31);
  expect(metaBody.providers.every((row) => row.entry_count > 0)).toBe(true);
  expect(metaBody.directory.providers).toContain("old-router");
  expect(metaBody.directory.providers).not.toContain("empty-router");
  const readings = await get("/api/v3/readings/old-router");
  expect(readings.status).toBe(200);
  const { data } = await readings.json() as { data: { provider: string; readings: { model: string; listing_only?: true }[] } };
  expect(data.readings.map((row) => [`${data.provider}/${row.model}`, row.listing_only === true])).toEqual([["old-router/oldfam-1", true], ["old-router/oldfam-1.5", true]]);
  expect((await get("/api/v3/readings/empty-router")).status).toBe(404);
  for (const retired of ["/api/v1/catalog", "/api.json", "/api/v1/facets", "/api/v1/listings/old-router", "/api/v1/readings/old-router"]) {
    expect([retired, (await get(retired)).status]).toEqual([retired, 410]);
  }
  expect((await get("/")).status).toBe(200);
  const providersPage = await get("/providers/");
  expect(providersPage.status).toBe(200);
  expect(await providersPage.text()).not.toContain('href="/providers/old-router/"');
});

// The lists are built whole (docs/design/static-at-deploy.md, D2): the page reads every page of the API's list, here
// three items at a time so that it must follow next_offset many times, and shows every row with no page links.
describe("the lists, whole", () => {
  const small = (path: string) => api(path.replace("limit=200", "limit=3"));
  const rows = (html: string): string[] => [...html.matchAll(/<tr><th scope="row"><a href="([^"]+)"/g)].map((match) => match[1]!);
  const all = async <T>(path: string): Promise<T[]> => (await (await api(`${path}${path.includes("?") ? "&" : "?"}limit=200`)).json() as { data: T[] }).data;

  it("/providers/ and /models/ have every row, in the API's order", async () => {
    const providers = await all<{ id: string }>("/api/v1/providers");
    const models = await all<{ id: string }>("/api/v1/models");
    expect(providers.length).toBeGreaterThan(3);
    const providersPage = await (await page("/providers/", small)).text();
    expect(rows(providersPage)).toEqual(providers.map((provider) => providerHref(provider.id)));
    const modelsPage = await (await page("/models/", small)).text();
    expect(rows(modelsPage)).toEqual(models.map((model) => modelHref(model.id)));
    for (const html of [providersPage, modelsPage]) expect(html).not.toMatch(/aria-label="Pages"|Page \d+ of|<form/);
  });

  it("/evidence/ has every correction and every evaluation", async () => {
    const html = await (await page("/evidence/", small)).text();
    const corrections = await all<{ change: { reason: string } }>("/api/v1/corrections");
    const cache = await all<{ entry_ref: string }>("/api/v1/evaluations/cache");
    const limits = await all<{ entry_ref: string }>("/api/v1/evaluations/limits");
    // The fixture has few; tests/render.test.ts shows 250 of each on one page.
    expect(corrections.length + cache.length + limits.length).toBeGreaterThan(0);
    expect(html.split('<div class="change !max-w-none">').length - 1).toBe(corrections.length);
    expect(html.split("#cache\">").length - 1).toBe(cache.length);
    expect(html.split("#limits\">").length - 1).toBe(limits.length);
    expect(html).not.toMatch(/aria-label="Pages"|Page \d+ of|_offset=/);
  });
});

// The home page's script (src/client/explorer.ts), run over a stand-in for the page: the built page is page one of the
// catalog in the site's order, so an address that asks for another view is shown from the API when the page opens.
// The stand-in's form is the one the page wrote, with the few things of a browser's form that the script uses.
describe("the home page's script", () => {
  type Listener = (event: { preventDefault: () => void }) => void;
  /** An element of the stand-in page: what the script reads and writes, and nothing more. */
  const element = () => {
    const attributes = new Map<string, string>();
    const listeners = new Map<string, Listener[]>();
    const made = {
      dataset: {} as Record<string, string>, hidden: false, innerHTML: "", textContent: "", value: "", checked: false, disabled: false,
      classes: new Set<string>(),
      classList: { toggle(name: string, on: boolean): void { if (on) made.classes.add(name); else made.classes.delete(name); } },
      elements: { namedItem: (_name: string): unknown => null },
      // A link's address is its href attribute, as in a browser.
      get href(): string { return attributes.get("href") ?? ""; },
      set href(to: string) { attributes.set("href", to); },
      setAttribute: (name: string, value: string) => void attributes.set(name, value),
      removeAttribute: (name: string) => void attributes.delete(name),
      hasAttribute: (name: string) => attributes.has(name),
      addEventListener: (type: string, listener: Listener) => void listeners.set(type, [...(listeners.get(type) ?? []), listener]),
      fire: (type: string) => { for (const listener of listeners.get(type) ?? []) listener({ preventDefault: () => undefined }); },
      reset: () => undefined,
      querySelector: () => null, focus: () => undefined, scrollIntoView: () => undefined,
    };
    return made;
  };
  /** An option of a list of the stand-in form. */
  class Choice {
    list: List | null = null;
    readonly text: string;
    readonly value: string;
    constructor(text: string, value: string) { this.text = text; this.value = value; }
    remove(): void { if (this.list) this.list.options = this.list.options.filter((option) => option !== this); }
  }
  /** A list of the stand-in form. It shows only what it offers, as a browser's does. */
  class List {
    options: Choice[] = [];
    #value = "";
    get value(): string { return this.#value; }
    set value(to: string) { this.#value = this.options.some((option) => option.value === to) ? to : ""; }
    add(option: Choice): void { option.list = this; this.options.push(option); }
    setAttribute(): void {}
    removeAttribute(): void {}
    focus(): void {}
  }
  type Field = List | { value: string; setAttribute: () => void; removeAttribute: () => void; focus: () => void };
  /** The controls of the page's form by name, each with the value the page gave it. */
  const controlsOf = (html: string): Map<string, { field: Field; initial: string }> => {
    const controls = new Map<string, { field: Field; initial: string }>();
    const nameOf = (attributes: string): string => /\bname="([^"]+)"/.exec(attributes)![1]!;
    for (const [, attributes] of html.matchAll(/<input\b([^>]*)>/g)) {
      const initial = /\bvalue="([^"]*)"/.exec(attributes!)?.[1] ?? "";
      controls.set(nameOf(attributes!), { field: { value: initial, setAttribute: () => undefined, removeAttribute: () => undefined, focus: () => undefined }, initial });
    }
    for (const [, attributes, body] of html.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/g)) {
      const list = new List();
      let initial = "";
      for (const [, value, selected, text] of body!.matchAll(/<option value="([^"]*)"( selected)?>([^<]*)<\/option>/g)) {
        list.add(new Choice(text!, value!));
        if (selected) initial = value!;
      }
      list.value = initial;
      controls.set(nameOf(attributes!), { field: list, initial });
    }
    return controls;
  };
  /** The page while the script runs: what a visitor does to it, and what it shows then. */
  interface Stage {
    /** Chooses a value in a control of the form, as a visitor does. */
    choose: (name: string, value: string) => Promise<void>;
    /** Clicks the element of that id. */
    click: (id: string) => Promise<void>;
    /** Presses the form's "Clear filters". */
    clear: () => Promise<void>;
    /** Ticks or unticks "Cache management column". */
    tick: (on: boolean) => Promise<void>;
    view: () => View;
  }
  /** What the page shows at one moment; `values` and `options` are the form's, by the name of a control. */
  interface View { fetched: string[]; rows: string; count: string; address: string; apiHref: string; apiText: string; apiCopy: string; next: string; prev: string; empty: boolean; column: { shown: boolean; ticked: boolean; fixed: boolean }; values: Record<string, string>; options: Record<string, [string, string][]> }
  /** A browser that refuses its storage. */
  const NO_STORAGE: Pick<Storage, "getItem" | "setItem"> = { getItem: () => { throw new Error("refused"); }, setItem: () => { throw new Error("refused"); } };
  const open = async (search: string, act?: (stage: Stage) => Promise<void>, storage = NO_STORAGE): Promise<View> => {
    const elements = new Map<string, ReturnType<typeof element>>();
    const byId = (id: string) => elements.get(id) ?? elements.set(id, element()).get(id)!;
    Object.assign(byId("entries").dataset, { now: "2026-11-14", staleAfterDays: "90", version: deps.meta.dataset_version, publication: deps.meta.generated_at, pi: JSON.stringify(deps.meta.pi), docs: JSON.stringify(deps.meta.provider_docs.map((set) => ({ name: set.name, pages: set.pages.map((p) => ({ url: p.url })) }))) });
    const controls = controlsOf((await (await page("/")).text()).match(/<form id="filters"[\s\S]*?<\/form>/)![0]);
    const form = byId("filters");
    form.elements.namedItem = (name) => controls.get(name)?.field ?? null;
    // A browser tells the form of a reset, then gives each control the value the page wrote.
    form.reset = () => { form.fire("reset"); for (const { field, initial } of controls.values()) field.value = initial; };
    const fetched: string[] = [];
    let address = `/${search}`;
    const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((done) => setTimeout(done, 0)); };
    const view = (): View => ({
      fetched: [...fetched], rows: byId("rows").innerHTML, count: byId("count").textContent, address, apiHref: byId("api-link").href, apiText: byId("api-link").textContent, apiCopy: byId("api-copy").dataset.copy ?? "",
      column: { shown: byId("entries").classes.has("show-cache-management"), ticked: byId("show-cache-management").checked, fixed: byId("show-cache-management").disabled },
      next: byId("next").href, prev: byId("prev").href, empty: !byId("empty").hidden,
      values: Object.fromEntries([...controls].map(([name, { field }]) => [name, field.value])),
      options: Object.fromEntries([...controls].flatMap(([name, { field }]) => (field instanceof List ? [[name, field.options.map((option): [string, string] => [option.value, option.text])]] : []))),
    });
    const globals = {
      document: { getElementById: byId, querySelectorAll: () => [], addEventListener: () => undefined },
      // The script waits a moment after a keystroke; the stand-in does not.
      window: { addEventListener: () => undefined, setTimeout: (run: () => void) => setTimeout(run, 0) },
      location: { search, pathname: "/", reload: () => { throw new Error("reloaded"); } },
      history: { replaceState: (_: unknown, __: string, to: string) => { address = to; } },
      fetch: async (path: string) => { fetched.push(path); return api(path); },
      localStorage: storage,
      HTMLSelectElement: List,
      Option: Choice,
    };
    for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
    vi.resetModules();
    try {
      await import("../src/client/explorer.ts");
      await settle();
      await act?.({
        choose: async (name, value) => { controls.get(name)!.field.value = value; form.fire("input"); await settle(); },
        click: async (id) => { byId(id).fire("click"); await settle(); },
        clear: async () => { form.reset(); await settle(); },
        tick: async (on) => { byId("show-cache-management").checked = on; byId("show-cache-management").fire("change"); await settle(); },
        view,
      });
    } finally {
      vi.unstubAllGlobals();
    }
    return view();
  };

  it("asks /_catalog/entries for rich rows while pointing JSON links to the matching /api/v3/entries query", async () => {
    const view = await open("?provider=provider-02&limit=2&offset=2&sort=model");
    expect(view.fetched).toEqual(["/_catalog/entries?provider=provider-02&sort=model&limit=2&offset=2"]);
    expect(view.apiHref).toBe("/api/v3/entries?provider=provider-02&sort=model&limit=2&offset=2");
    expect(view.apiText).toBe("/api/v3/entries?provider=provider-02&sort=model&limit=2&offset=2");
    expect(view.apiCopy).toBe("/api/v3/entries?provider=provider-02&sort=model&limit=2&offset=2");
    const answer = await (await api(view.fetched[0]!)).json() as { total: number; data: { ref: string }[] };
    const v3Answer = await (await api(view.apiHref)).json() as { total: number; data: { provider: string; model: string }[] };
    expect(answer.total).toBe(v3Answer.total);
    expect(answer.data.map((item) => item.ref)).toEqual(v3Answer.data.map((item) => `${item.provider}/${item.model}`));
    expect([...view.rows.matchAll(/data-copy="([^"]+)" aria-label="Copy entry id"/g)].map((match) => match[1])).toEqual(answer.data.map((item) => item.ref));
    expect(view.count).toBe(`${answer.total} ${answer.total === 1 ? "entry" : "entries"}`);
    expect(view.address).toBe("?provider=provider-02&sort=model&limit=2&offset=2");
  });

  it("keeps the JSON link and copy button aligned with the exact same v3 query parameters fetched from /_catalog/entries", async () => {
    for (const search of ["?disagree=true", "?disagree=false", "?evaluated=true", "?sort=price_in", "?sort=price_out", "?lifetime_basis=measured,documented", "?lifetime_basis=documented"]) {
      const view = await open(search);
      expect(view.fetched, search).toHaveLength(1);
      const target = view.fetched[0]!;
      expect(target, search).toMatch(/^\/_catalog\/entries\?/);
      const expectedPublic = target.replace(/^\/_catalog\/entries/, "/api/v3/entries");
      expect(view.apiHref, search).toBe(expectedPublic);
      expect(view.apiText, search).toBe(expectedPublic);
      expect(view.apiCopy, search).toBe(expectedPublic);
    }
  });

  it("asks nothing at the plain address, nor where the address carries only what is not a filter", async () => {
    for (const search of ["", "?utm_source=chatgpt.com"]) expect((await open(search)).fetched, search).toEqual([]);
  });

  const HAS_DATA: [string, string][] = [["", "Any"], [LIFETIME_KNOWN, "Has data"]];
  const SITE = "sort=verified&order=desc";

  it("keeps the Cache management column hidden until the visitor asks for it, and remembers the choice", async () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
    const HIDDEN = { shown: false, ticked: false, fixed: false };
    const SHOWN = { shown: true, ticked: true, fixed: false };
    expect((await open("", undefined, storage)).column).toEqual(HIDDEN);
    const asked = await open("", ({ tick }) => tick(true), storage);
    expect(asked.column).toEqual(SHOWN);
    // The rows of the page already have the column: nothing is asked for again, and the address says nothing of it.
    expect([asked.fetched, asked.address]).toEqual([[], "/"]);
    expect((await open("?provider=provider-02", undefined, storage)).column).toEqual(SHOWN);
    expect((await open("", ({ tick }) => tick(false), storage)).column).toEqual(HIDDEN);
    expect((await open("", undefined, storage)).column).toEqual(HIDDEN);
    // A browser that refuses storage still shows it, for as long as the page is open.
    expect((await open("", ({ tick }) => tick(true))).column).toEqual(SHOWN);
  });

  it("shows the Cache management column while the view is filtered by it, whatever was chosen, and then as before", async () => {
    const views: View["column"][] = [];
    const last = await open("?cache_management=any", async ({ choose, view }) => {
      views.push(view().column);
      await choose("cache_management", "");
      views.push(view().column);
      await choose("cache_management", "direct");
    });
    expect(views).toEqual([{ shown: true, ticked: true, fixed: true }, { shown: false, ticked: false, fixed: false }]);
    expect(last.column).toEqual({ shown: true, ticked: true, fixed: true });
    expect([last.address, last.apiHref]).toEqual(["?cache_management=direct", expect.stringContaining("/api/v3/entries?cache_management=direct")]);
  });

  it("filters the whole catalog by Cache lifetime through lifetime_basis, on its own and with Caching and Evaluated", async () => {
    let chosen: View, narrowed: View, widened: View;
    const view = await open("", async (stage) => {
      expect(stage.view().options.lifetime_basis).toEqual(HAS_DATA);
      await stage.choose("lifetime_basis", LIFETIME_KNOWN);
      chosen = stage.view();
      await stage.choose("cache", "yes");
      await stage.choose("evaluated", "false");
      narrowed = stage.view();
      // Back to Any: the two other filters stay as they are.
      await stage.choose("lifetime_basis", "");
      widened = stage.view();
    });
    expect(chosen!.fetched).toEqual([`/_catalog/entries?lifetime_basis=measured%2Cdocumented&${SITE}`]);
    expect(chosen!.address).toBe("?lifetime_basis=measured%2Cdocumented");
    for (const link of [chosen!.apiHref, chosen!.apiText, chosen!.apiCopy]) expect(link).toBe(`/api/v3/entries?lifetime_basis=measured%2Cdocumented&${SITE}`);
    expect(narrowed!.fetched.at(-1)).toBe(`/_catalog/entries?cache=yes&lifetime_basis=measured%2Cdocumented&evaluated=false&${SITE}`);
    expect(narrowed!.address).toBe("?cache=yes&lifetime_basis=measured%2Cdocumented&evaluated=false");
    expect(narrowed!.apiCopy).toBe(`/api/v3/entries?cache=yes&lifetime_basis=measured%2Cdocumented&evaluated=false&${SITE}`);
    expect([narrowed!.values.cache, narrowed!.values.lifetime_basis, narrowed!.values.evaluated]).toEqual(["yes", LIFETIME_KNOWN, "false"]);
    expect(widened!.fetched.at(-1)).toBe(`/_catalog/entries?cache=yes&evaluated=false&${SITE}`);
    expect(widened!.address).toBe("?cache=yes&evaluated=false");
    expect([view.values.cache, view.values.lifetime_basis, view.values.evaluated]).toEqual(["yes", "", "false"]);
    // The count is the full catalog's, as the API counts it for the same query: no page of rows is filtered here.
    const total = async (path: string): Promise<number> => ((await (await api(path)).json()) as { total: number }).total;
    const known = await total(`/api/v3/entries?lifetime_basis=${LIFETIME_KNOWN}`);
    expect(chosen!.rows.split('aria-label="Copy entry id"')).toHaveLength(DEFAULT_LIMIT + 1);
    expect(known).toBeGreaterThan(DEFAULT_LIMIT);
    expect(known).toBeLessThan(await total("/api/v3/entries"));
    expect(chosen!.count).toBe(`${known} entries`);
    expect(narrowed!.count).toBe(`${await total(`/api/v3/entries?cache=yes&evaluated=false&lifetime_basis=${LIFETIME_KNOWN}`)} entries`);
  });

  it("opens a link with both lifetime bases, in either order, on Has data and adds no option for it", async () => {
    for (const given of ["measured,documented", "documented,measured"]) {
      const sent = given.replace(",", "%2C");
      let later: View;
      const view = await open(`?lifetime_basis=${given}&limit=2`, async (stage) => {
        expect(stage.view().values.lifetime_basis, given).toBe(LIFETIME_KNOWN);
        expect(stage.view().options.lifetime_basis, given).toEqual(HAS_DATA);
        // The link's own order goes to the API, to the address and to the next page.
        expect(stage.view().fetched, given).toEqual([`/_catalog/entries?lifetime_basis=${sent}&${SITE}&limit=2`]);
        expect(stage.view().address, given).toBe(`?lifetime_basis=${sent}&limit=2`);
        expect(stage.view().apiCopy, given).toBe(`/api/v3/entries?lifetime_basis=${sent}&${SITE}&limit=2`);
        expect(stage.view().next, given).toBe(`?lifetime_basis=${sent}&${SITE}&limit=2&offset=2`);
        await stage.click("next");
        later = stage.view();
        // Another filter reads the form: Has data is still chosen, now in the list's own order.
        await stage.choose("cache", "yes");
      });
      expect(later!.fetched.at(-1), given).toBe(`/_catalog/entries?lifetime_basis=${sent}&${SITE}&limit=2&offset=2`);
      expect(later!.address, given).toBe(`?lifetime_basis=${sent}&limit=2&offset=2`);
      expect(later!.prev, given).toBe(`?lifetime_basis=${sent}&${SITE}&limit=2`);
      expect(view.fetched.at(-1), given).toBe(`/_catalog/entries?cache=yes&lifetime_basis=measured%2Cdocumented&${SITE}&limit=2`);
      expect(view.values.lifetime_basis, given).toBe(LIFETIME_KNOWN);
      expect(view.options.lifetime_basis, given).toEqual(HAS_DATA);
    }
  });

  it("keeps a link's one lifetime basis through a filter, a sort order and a page, under its own option, until Clear filters", async () => {
    for (const [basis, label] of [["documented", "Documented"], ["measured", "Measured"]] as const) {
      const offered: [string, string][] = [...HAS_DATA, [basis, label]];
      const { total } = (await (await api(`/api/v3/entries?lifetime_basis=${basis}`)).json()) as { total: number };
      let opened: View, paged: View, filtered: View;
      const view = await open(`?lifetime_basis=${basis}&sort=model&limit=1`, async (stage) => {
        opened = stage.view();
        if (total > 1) await stage.click("next");
        paged = stage.view();
        await stage.choose("access", "api");
        filtered = stage.view();
        // The one basis leaves with "Clear filters": by the form's button where there are rows, by the empty view's where there are none.
        await (stage.view().empty ? stage.click("empty-reset") : stage.clear());
      });
      expect(opened!.values.lifetime_basis, basis).toBe(basis);
      expect(opened!.options.lifetime_basis, basis).toEqual(offered);
      expect(opened!.fetched, basis).toEqual([`/_catalog/entries?lifetime_basis=${basis}&sort=model&limit=1`]);
      expect(opened!.address, basis).toBe(`?lifetime_basis=${basis}&sort=model&limit=1`);
      expect(opened!.apiCopy, basis).toBe(`/api/v3/entries?lifetime_basis=${basis}&sort=model&limit=1`);
      expect(opened!.count, basis).toBe(`${total} ${total === 1 ? "entry" : "entries"}`);
      expect(opened!.empty, basis).toBe(total === 0);
      expect(opened!.next, basis).toBe(total > 1 ? `?lifetime_basis=${basis}&sort=model&limit=1&offset=1` : "");
      if (total > 1) {
        expect(paged!.fetched.at(-1), basis).toBe(`/_catalog/entries?lifetime_basis=${basis}&sort=model&limit=1&offset=1`);
        expect(paged!.address, basis).toBe(`?lifetime_basis=${basis}&sort=model&limit=1&offset=1`);
        expect(paged!.prev, basis).toBe(`?lifetime_basis=${basis}&sort=model&limit=1`);
      }
      expect(filtered!.fetched.at(-1), basis).toBe(`/_catalog/entries?access=api&lifetime_basis=${basis}&sort=model&limit=1`);
      expect(filtered!.values.lifetime_basis, basis).toBe(basis);
      expect(filtered!.options.lifetime_basis, basis).toEqual(offered);
      // Cleared: Any, the page's own two options, the site's own view at the plain address.
      expect(view.values.lifetime_basis, basis).toBe("");
      expect(view.options.lifetime_basis, basis).toEqual(HAS_DATA);
      expect(view.values.access, basis).toBe("");
      expect(view.fetched.at(-1), basis).toBe(`/_catalog/entries?${SITE}`);
      expect(view.address, basis).toBe("/");
      expect(view.apiCopy, basis).toBe(`/api/v3/entries?${SITE}`);
    }
    // Both ways of clearing were taken: the fixture has documented lifetimes and no measured one.
    const totals = await Promise.all(["documented", "measured"].map(async (basis) => ((await (await api(`/api/v3/entries?lifetime_basis=${basis}`)).json()) as { total: number }).total));
    expect(totals[0]).toBeGreaterThan(1);
    expect(totals[1]).toBe(0);
  });

  it("gives a link's own number of months its option the same way, and takes it away with Clear filters", async () => {
    let opened: View;
    const view = await open("?max_age_months=7", async (stage) => {
      opened = stage.view();
      await stage.clear();
    });
    const offered = opened!.options.max_age_months!;
    expect(opened!.values.max_age_months).toBe("7");
    expect(offered.at(-1)).toEqual(["7", "Last 7 months"]);
    expect(view.values.max_age_months).toBe("");
    expect(view.options.max_age_months).toEqual(offered.slice(0, -1));
    expect(view.address).toBe("/");
  });
});
