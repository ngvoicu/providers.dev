import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { escapeHtml } from "../src/core/format.ts";
import type { PiCatalog } from "../src/core/pi.ts";
import type { Summary } from "../src/core/entries.ts";
import type { JsonObject } from "../src/core/merge.ts";
import type { Meta } from "../src/core/schema.ts";
import { askApi, builtPage, depsFrom, type Deps, fetchReturning, fixturePi, fixtureUpstream, ROOT, tempDataDir, writeAuthored, writePiSnapshot } from "./helpers.ts";
import { initPagesFixture, now, shell, type PagesFixture } from "./pages-fixtures.ts";

let fixture: PagesFixture;

beforeAll(async () => {
  fixture = await initPagesFixture();
});

const api = (path: string) => fixture.api(path);
const page = (path: string, read = api) => fixture.page(path, read);

// pi's catalog on the pages (docs/design/pi-source.md, section h; step 6). A data directory of its own, with a pi snapshot:
// at provider-02, lab/model-0 is listed by pi and agrees; lab/model-4 differs in its context window, output limit and
// input price (an override gives the entry a price); provider-03 is listed by pi as "pi-provider-03", paired in the alias file.
// provider-20 is not in pi's catalog at all.
describe("pi's catalog on the pages", () => {
  let piDeps: Deps;
  const piApi = (path: string) => askApi(path, piDeps);
  const piPage = async (path: string) => {
    const response = await builtPage(path, { api: piApi, shell: async () => new Response(shell), site: "https://providers.dev", now });
    expect(response.status, path).toBe(200);
    return response.text();
  };
  /** The pi section of an entry's page, and the header line with the entry's sources. */
  const parts = (html: string) => ({ section: html.split('<section aria-labelledby="pi">')[1]!.split("</section>")[0]!, head: html.split('<p class="id">')[1]!.split("</p>")[0]! });
  /** The row of the entry whose id is `ref`, in a table of entries (each row's copy button carries its entry id). */
  const rowOf = (html: string, ref: string) => html.split("<tr>").find((row) => row.includes(`data-copy="${ref}"`))!;

  beforeAll(async () => {
    const dir = tempDataDir();
    await sync({ dataDir: dir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    writeAuthored(dir);
    writeFileSync(join(dir, "authored", "overrides", "provider-02.yaml"), stringify({
      provider: "provider-02",
      rules: [{ models: ["lab/model-4"], set: { cost: { text: { input: { price: 2 }, output: { price: 16 } } } }, reason: "listed price", evidence: [{ kind: "documented", url: "https://example.com/prices", date: "2026-11-01" }] }],
    }));
    writeFileSync(join(dir, "authored", "pi-providers.yaml"), stringify({
      providers: {
        "pi-provider-03": {
          api_key: {
            providers: ["provider-03"],
            reason: "Same base URL.",
            evidence: [{ kind: "listed", url: "https://pi.dev/api/models", date: "2026-11-20" }],
          },
        },
      },
    }));
    const pi: PiCatalog = fixturePi(12, 30);
    const own = pi["provider-02"]!;
    own["lab/model-4"] = { ...own["lab/model-4"]!, contextWindow: 450000, maxTokens: 4000, compat: { supportsLongCacheRetention: false, thinkingFormat: "openai" }, thinkingLevelMap: { minimal: null, high: "high" } };
    const aliased = pi["provider-03"]!;
    pi["pi-provider-03"] = Object.fromEntries(
      Object.entries(aliased).map(([id, model]) => [
        id,
        { ...model, provider: "pi-provider-03", ...(id === "model-9" ? { name: "Model Nine" } : {}) },
      ]),
    );
    delete pi["provider-03"];
    writePiSnapshot(dir, pi);
    const report = publish({ dataDir: dir, rootDir: ROOT, now, v3: true });
    expect(report.errors).toEqual([]);
    piDeps = depsFrom(join(dir, "published"));
    expect(piDeps.meta.pi.snapshot?.fetched_at).toBe("2026-11-20T14:19:45.000Z");
  });

  it("an entry page with a block: the request format, the address, each stated flag and level, whose data it is and when its record last changed", async () => {
    const { entry, summary } = (await (await piApi("/api/v1/entries/provider-02/lab/model-0")).json() as { data: { entry: JsonObject; summary: Summary } }).data;
    const block = (entry.providers_dev as JsonObject).pi as JsonObject;
    expect(block).toMatchObject({ api: "anthropic-messages", base_url: "https://api.provider-02.example/v1", differences: [] });
    const html = await piPage("/entries/provider-02/lab/model-0");
    const { section, head } = parts(html);
    expect(section).toContain("Anthropic Messages<div class=\"id\"><code>anthropic-messages</code></div>");
    expect(section).toContain("<code class=\"break\">https://api.provider-02.example/v1</code>");
    // Each flag pi states, once, with pi's name and value; the provider's in words.
    for (const [name, value] of Object.entries(block.compat as JsonObject)) expect(section.split(`<code>${name}: ${escapeHtml(JSON.stringify(value))}</code>`).length - 1, name).toBe(1);
    expect(section).toContain("The <code>store</code> request field<div class=\"hint\"><code>supportsStore: false</code></div></dt><dd>Not accepted</dd>");
    for (const [level, value] of Object.entries(block.thinking_level_map as JsonObject)) expect(section).toContain(`<dt>${level}</dt><dd>${value === null ? '<span class="muted" title="Pi marks this level as not supported.">not supported</span>' : `<code>${value}</code>`}</dd>`);
    // Whose data it is, and when that entry's Pi record last changed. The feed-wide check is on the home page only.
    const changed = summary.changed["pi.dev"];
    expect(changed).not.toBeNull();
    expect(section).toContain(`Last changed <span class="date"`);
    expect(section).toContain(`>${changed}</span> in <a href="https://pi.dev/api/models"`);
    expect(html).not.toMatch(/Last checked|last checked|2026-11-21/);
    expect(section).toContain("Not verified by providers.dev");
    // The catalog's promptCache is comparison data only, even when Pi gives both lifetimes.
    expect(block.prompt_cache).toEqual({ short_s: 300, long_s: 3600 });
    expect(section).toContain("The Source column names pi.dev for limits and prices where they apply.");
    expect(section).toContain("Pi&#39;s cache lifetimes appear only in the API comparison and never set a safe lifetime.");
    expect(html).not.toContain("limit, price or cache lifetime");
    expect(html).not.toContain("last source of each value");
    expect(section).toContain('href="https://pi.dev/models?provider=provider-02"');
    expect(section).toContain("The same provider and model id as this entry.");
    expect(section).not.toContain("The last import");
    // The section holds only what pi alone returns.
    expect(section).not.toMatch(/id="pi-prices"|Limits and prices|>Cache lifetimes<|No difference/);
    // No difference: the mark in the heading says no more than pi.dev, and no value warns.
    expect(html).not.toContain("warn-sign");
    expect(head).toContain('<span class="origin pi" title="Pi&#39;s model catalog (pi.dev) also lists this entry. Imported, not verified by providers.dev. The Source column names pi.dev for limits and prices');
    expect(head).toContain("Pi&#39;s prices, including zero, never replace subscription reference prices.");
    // pi agrees on each value it states: the Source column says so.
    expect(html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).toMatch(/Context window The most input one request can carry, in tokens [\d,]+ tokens models\.dev · \d{4}-\d\d-\d\d Imported, not checked pi\.dev agrees/);
    expect(head).toMatch(/>pi\.dev<\/span><span class="muted date" title="[^"]*">2026-11-20<\/span>/);
    expect(head).not.toContain("differ<");
  });

  it("an entry page with differences: the entry's own value in each row, a warning on it, pi's figure in its list; pi's price of 0 states nothing, never free", async () => {
    const { entry, summary } = (await (await piApi("/api/v1/entries/provider-02/lab/model-4")).json() as { data: { entry: JsonObject; summary: Summary } }).data;
    const block = (entry.providers_dev as JsonObject).pi as JsonObject;
    const differences = block.differences as { field: string; pi: number; published: number }[];
    expect(differences.map((item) => [item.field, item.pi, item.published])).toEqual([["context_window", 450000, 500000], ["max_tokens", 4000, 5000], ["cost.input", 4, 2]]);
    expect(summary.safe.differing).toEqual(["input_window", "max_output", "price"]);
    const html = await piPage("/entries/provider-02/lab/model-4");
    const { section, head } = parts(html);
    expect(head).not.toMatch(/pi-differ|\d differ/);
    const text = (part: string): string => part.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const listOf = (id: string): string => { const at = html.indexOf(`<div class="warn-tip" id="${id}"`); return text(html.slice(at, html.indexOf("</div>", at))); };
    expect(listOf("warn-row-input_window")).toMatch(/^Not all sources agree Context window models\.dev 500,000 tokens \(the value on this page\) \d{4}-\d\d-\d\d pi\.dev 450,000 tokens 2026-11-20 How a value is chosen$/);
    expect(listOf("warn-row-max_output")).toMatch(/^Not all sources agree Maximum output models\.dev 5,000 tokens \(the value on this page\) \d{4}-\d\d-\d\d pi\.dev 4,000 tokens 2026-11-20 How a value is chosen$/);
    // The input price: providers.dev's, with its evidence, is the value (the fixture's models.dev lists none); pi's beside it.
    expect(listOf("warn-price-input")).toBe("Not all sources agree Input providers.dev $2 / 1M (the value on this page) 2026-11-01 Evidence pi.dev $4 / 1M 2026-11-20 How a value is chosen");
    expect([...html.matchAll(/popovertarget="warn-([^"]+)"/g)].map((match) => match[1])).toEqual(["tile-input_window", "tile-max_output", "tile-price", "row-input_window", "row-max_output", "answer-price", "price-input"]);
    // The values stay the entry's own; pi's cache write is 0, which is not a statement.
    expect(text(html.slice(html.indexOf('<div class="tiles'), html.indexOf("<h3>Limit evaluations")).replace(/<div class="warn-tip"[\s\S]*?<\/div>/g, ""))).toMatch(/^Context window 500,000 tokens models\.dev · \S+ · imported Maximum output 5,000 tokens models\.dev · \S+ · imported Price \$2 \/ \$16 Input \/ output, per 1M tokens providers\.dev · 2026-11-01/);
    // Beside each value, pi's other figure, which the value overrides.
    const read = text(html.replace(/<div class="warn-tip"[\s\S]*?<\/div>/g, ""));
    expect(read).toContain("500,000 tokens models.dev");
    expect(read).toContain("overrides pi.dev: 450,000 tokens");
    expect(read).toContain("Input $2 / 1M tokens providers.dev · 2026-11-01 Stated with evidence overrides pi.dev: $4 / 1M");
    expect(html).not.toContain('popovertarget="warn-price-cache_write"');
    expect(html.replace(/title="[^"]*"/g, "")).not.toMatch(/\bfree\b|pi (?:says|lists) \$0\b/i);
    for (const flag of ["supportsLongCacheRetention", "thinkingFormat"]) expect(section).toContain(`<code>${flag}: `);
  });

  it("every entry page with a block warns where safe.differing says so and nowhere else; a value only pi states is the value, with pi.dev as its source", async () => {
    const { data } = (await (await piApi("/api/v1/entries?provider=provider-02&limit=200")).json() as { data: Summary[] });
    const listed = data.filter((summary) => summary.pi !== null);
    expect(listed.length).toBeGreaterThan(10);
    for (const summary of listed) {
      const html = await piPage(`/entries/${summary.ref}`);
      const tiles = [...html.matchAll(/popovertarget="warn-tile-([^"]+)"/g)].map((match) => match[1]);
      expect(tiles, summary.ref).toEqual(summary.safe.differing);
      expect(html, summary.ref).not.toMatch(/pi-note|pi-line|pi-from|\bpi (?:agrees|says|lists)\b|pi states [$\d]/);
    }
    // model-7 states no limit: pi's 800,000 is its context window, shown like any value; without pi's data, Unknown.
    const sourced = (html: string): string => html.slice(html.indexOf('<div class="tiles'), html.indexOf("<h3>Limit evaluations")).replace(/<div class="warn-tip"[\s\S]*?<\/div>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const values = (html: string): string => sourced(html.replace(/<div class="origin-line[^"]*"[^>]*>[\s\S]*?<\/div>/g, "").replace(/<td class="origin-cell[\s\S]*?<\/td>/g, ""));
    const seven = await piPage("/entries/provider-02/model-7");
    const only = values(seven);
    expect(only).toMatch(/^Context window 800,000 tokens/);
    expect(only).not.toMatch(/pi\.dev|\bpi\b/);
    // Its source is named beside it, as any source is: pi.dev, its date, imported.
    expect(sourced(seven)).toMatch(/^Context window 800,000 tokens pi\.dev · 2026-11-20 · imported /);
    expect(values((await (await page("/entries/provider-02/model-7")).text()))).toMatch(/^Context window Unknown/);
    // model-0 publishes an output limit of 0, which is none stated: pi's 1,000 is the value.
    expect(values(await piPage("/entries/provider-02/lab/model-0"))).toContain("Maximum output 1,000 tokens");
  });

  it("a page built without pi's data says nothing of pi in any row, and its section is one line", async () => {
    for (const ref of ["provider-02/lab/model-0", "provider-02/lab/model-4", "provider-02/model-7"]) {
      const html = await (await page(`/entries/${ref}`)).text();
      expect(html, ref).not.toMatch(/class="pi-(?:note|only|line|tiers-line)"|pi-tiers-table|class="origin pi"|<span class="warn-src">pi\.dev<\/span>/);
      const { section } = parts(html);
      expect(section.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(), ref).toMatch(/^In Pi's catalog (?:This dataset is built without Pi's catalog|Pi's model catalog does not list this entry)/);
    }
  });

  it("an entry paired through the alias file shows pi's own spelling", async () => {
    const { section, head } = parts(await piPage("/entries/provider-03/model-9"));
    expect(section).toContain("<code>pi-provider-03/model-9</code>");
    expect(section).toContain("<strong>Model Nine</strong>");
    expect(section).toContain("Paired by providers.dev: Pi spells the provider or model id otherwise than this entry.");
    expect(head).toContain("as pi-provider-03/model-9");
  });

  it("an entry page without a block: one line, the same section, no mark", async () => {
    const { entry } = (await (await piApi("/api/v1/entries/provider-20/lab/model-4")).json() as { data: { entry: JsonObject } }).data;
    expect((entry.providers_dev as JsonObject).pi).toBeNull();
    const html = await piPage("/entries/provider-20/lab/model-4");
    const { section, head } = parts(html);
    expect(section).toContain("Pi's model catalog (<a href=\"https://pi.dev/api/models\"");
    expect(section).toContain("does not list this entry.");
    expect(section).not.toContain("Fetched");
    expect(section).not.toContain("<table");
    expect(head).not.toContain("pi.dev");
    expect(html).not.toContain('class="origin pi"');
  });

  it("a catalog row with a block has the pi.dev badge with its own source date and nothing about differences; a row without one has neither", async () => {
    const { snapshot } = (await (await piApi("/api/v1/meta")).json() as { data: Meta }).data.pi;
    const checked = snapshot!.checked_at.slice(0, 10);
    // The home page draws its rows with the same rowHtml, in the browser too (tests/render.test.ts).
    const { summary: sourceSummary } = (await (await piApi("/api/v1/entries/provider-02/lab/model-4")).json() as { data: { summary: Summary } }).data;
    const modelsChanged = sourceSummary.changed["models.dev"];
    const providersChanged = sourceSummary.changed["providers.dev"];
    const piChanged = sourceSummary.changed["pi.dev"];
    expect([modelsChanged, providersChanged, piChanged]).not.toContain(null);
    if (!modelsChanged || !providersChanged || !piChanged) throw new Error("Fixture entry must have all source dates.");
    expect(providersChanged).toBe(sourceSummary.verified);
    const modelsTitle = modelsChanged === "2026-11-13"
      ? "Unchanged in models.dev since 2026-11-13 (first import)."
      : "Last changed in models.dev on this date.";
    const piTitle = piChanged === "2026-11-20"
      ? "Unchanged in Pi&#39;s catalog since 2026-11-20 (first import)."
      : "Last changed in Pi&#39;s catalog on this date.";
    for (const path of ["/providers/provider-02/", "/models/lab/model-4/"]) {
      const html = await piPage(path);
      const listed = rowOf(html, "provider-02/lab/model-4");
      expect(listed, path).toContain('<span class="origin pi" title="Pi&#39;s model catalog (pi.dev) also lists this entry.');
      // Three sources, each a mark and its date, pi's last.
      const sources = listed.split('<td class="nowrap source-col" data-label="Source">')[1]!.split("</td>")[0]!;
      expect(sources.replace(/<[^>]+>/g, " ").trim().split(/\s+/), path).toEqual(["models.dev", modelsChanged, "providers.dev", providersChanged, "pi.dev", piChanged]);
      expect(sources, path).toContain(`>models.dev</span><span class="muted date" title="${modelsTitle}">${modelsChanged}</span>`);
      expect(sources, path).toContain(`>providers.dev</span><span class="muted date" title="Date of the newest providers.dev evidence.">${providersChanged}</span>`);
      expect(sources, path).toContain(`>pi.dev</span><span class="muted date" title="${piTitle}">${piChanged}</span></span>`);
      expect(listed).not.toMatch(/\d differs?|otherwise/i);
      expect(listed).not.toContain("pi-differ");
      // The pi.dev mark has that entry's source date, never the feed's later checked_at day.
      const mark = sources.indexOf('<span class="origin pi"');
      expect(mark, path).toBeGreaterThan(0);
      const piPart = sources.slice(mark);
      expect(piPart, path).toContain(`>${piChanged}<`);
      expect(piPart, path).not.toContain(`>${checked}<`);
      if (!path.startsWith("/providers/")) {
        const unlisted = rowOf(html, "provider-20/lab/model-4");
        expect(unlisted, path).not.toContain("pi.dev");
        expect(unlisted, path).not.toContain("Pi&#39;s catalog");
        // One source, one date: the entry's models.dev record.
        const own = unlisted.split('<td class="nowrap source-col" data-label="Source">')[1]!.split("</td>")[0]!;
        expect(own, path).toMatch(/^<span class="sources"><span class="origin upstream"[^>]*>models\.dev<\/span><span class="muted date" title="(?:Last changed in models\.dev on this date\.|Unchanged in models\.dev since 2026-11-13 \(first import\)\.)">\d{4}-\d\d-\d\d<\/span><\/span>$/);
      }
    }
  });

  it("the home page does not embed catalog-wide Pi metadata: each row carries its own Pi date", async () => {
    const html = await piPage("/");
    expect(html).not.toContain("data-pi=");
  });

  it("the home page's lead names pi's model catalog, with a link to the methodology, where a pi snapshot exists", async () => {
    const html = await piPage("/");
    const lead = html.match(/<p class="lead">([\s\S]*?)<\/p>/)![1]!;
    expect(lead).toContain('Built on <a href="https://models.dev">models.dev</a> and <a href="/docs/methodology/#pi">Pi\'s model catalog</a>, with our own <a href="/?origin=modified,added">corrections and measurements</a> on top.');
    expect(lead).not.toMatch(/\d/);
  });

  it("the home page says nothing about differences in anything about pi: not in a row, not in a column's title", async () => {
    for (const path of ["/"]) {
      const html = await piPage(path);
      // Every text and every attribute value of the page, and of them those that speak of pi.
      const aboutPi = html.split(/[<>"]/).filter((piece) => /\bpi\b|pi\.dev|Pi&#39;s/i.test(piece));
      expect(aboutPi.length, path).toBeGreaterThan(2);
      expect(aboutPi.filter((piece) => /differ/i.test(piece)), path).toEqual([]);
      expect(html, path).toContain("with the date each source&#39;s record of this entry last changed.");
    }
  });

  it("the pi.dev mark is a mark like the other sources, not a link, on rows and on the entry page", async () => {
    for (const path of ["/", "/providers/provider-02/", "/models/lab/model-4/", "/entries/provider-02/lab/model-4", "/entries/provider-02/lab/model-0"]) {
      const html = await piPage(path);
      expect(html, path).toContain('<span class="origin pi"');
      expect(html, path).not.toMatch(/<a [^>]*class="origin pi"|href="(?:\/entries\/[^"]*)?#pi"/);
    }
  });

  it("7. the home page's footer says \"last checked\" only after a check later than the fetch, and no last good snapshot without one", async () => {
    /** The pages read /api/v1/meta with `pi` replaced. */
    const withMeta = (pi: (meta: Meta["pi"]) => Meta["pi"]) => async (path: string) => {
      const response = await piApi(path);
      if (!path.startsWith("/api/v1/meta")) return response;
      const body = (await response.json()) as { meta: unknown; data: Meta };
      return new Response(JSON.stringify({ ...body, data: { ...body.data, pi: pi(body.data.pi) } }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const footer = async (read: (path: string) => Promise<Response>) => (await (await builtPage("/", { api: read, shell: async () => new Response(shell), site: "https://providers.dev", now })).text()).split("<footer>")[1]!;
    const fetchedOnly = await footer(withMeta((pi) => ({ ...pi, snapshot: { ...pi.snapshot!, checked_at: pi.snapshot!.fetched_at } })));
    expect(fetchedOnly).toContain("<li>Pi's catalog fetched 2026-11-20</li>");
    expect(fetchedOnly).not.toContain("last checked");
    const failedFirst = await footer(withMeta((pi) => ({ ...pi, snapshot: null, sync: { last_attempt_at: "2026-11-21T04:17:00.000Z", last_attempt_ok: false, last_error: "pi.dev answered HTTP 503" }, counts: { entries_with_block: 0, left_out_models: 0, unmatched_models: 0 } })));
    expect(failedFirst).toContain('<li class="stale">The last import of Pi\'s catalog failed. This dataset has no Pi data.</li>');
    expect(failedFirst).not.toContain("Its data is the last good snapshot");
    const failedLater = await footer(withMeta((pi) => ({ ...pi, sync: { last_attempt_at: "2026-11-21T04:17:00.000Z", last_attempt_ok: false, last_error: "pi.dev answered HTTP 503" } })));
    expect(failedLater).toContain("The last import of Pi's catalog failed. Its data is the last good snapshot.");
    // The second review: by time, not by spelling. The same instant, and an earlier one, spelled to sort later as text.
    for (const [fetched, checked] of [["2026-11-21T05:00:00.000Z", "2026-11-21T05:00:00Z"], ["2026-11-21T05:00:00.418Z", "2026-11-21T05:00:00Z"]]) {
      const html = await footer(withMeta((pi) => ({ ...pi, snapshot: { ...pi.snapshot!, fetched_at: fetched!, checked_at: checked! } })));
      expect(html).toContain("<li>Pi's catalog fetched 2026-11-21</li>");
    }
    const later = await footer(withMeta((pi) => ({ ...pi, snapshot: { ...pi.snapshot!, fetched_at: "2026-11-21T05:00:00.000Z", checked_at: "2026-11-22T05:00:00Z" } })));
    expect(later).toContain("<li>Pi's catalog fetched 2026-11-21, last checked 2026-11-22</li>");
  });

  it("keeps catalog-wide source times on the home footer only", async () => {
    const home = (await piPage("/")).split("<footer>")[1]!;
    expect(home).toContain("<li>Pi's catalog fetched 2026-11-20, last checked 2026-11-21</li>");
    expect(home).not.toContain("The last import of Pi's catalog failed");
    expect(home).not.toContain('href="/#dataset"');
    for (const path of ["/providers/", "/providers/provider-02/", "/models/lab/model-4/", "/entries/provider-02/lab/model-4", "/evidence/", "/docs/methodology/"]) {
      const footer = (await piPage(path)).split("<footer>")[1]!;
      expect(footer, path).toContain('<li><a href="/#dataset">Version and publication</a></li></footer>');
      expect(footer, path).not.toMatch(/models\.dev imported|Pi's catalog fetched/);
    }
    // A failed import is said on the home page and nowhere else in the footer.
    const failing = async (path: string) => {
      const response = await piApi(path);
      if (!path.startsWith("/api/v1/meta")) return response;
      const body = (await response.json()) as { meta: unknown; data: Meta };
      const data = { ...body.data, sync: { ...body.data.sync, last_attempt_ok: false }, pi: { ...body.data.pi, sync: { last_attempt_at: "2026-11-21T04:17:00.000Z", last_attempt_ok: false, last_error: "pi.dev answered HTTP 503" } } };
      return Response.json({ ...body, data });
    };
    const footerOf = async (path: string) => (await (await builtPage(path, { api: failing, shell: async () => new Response(shell), site: "https://providers.dev", now })).text()).split("<footer>")[1]!;
    expect(await footerOf("/")).toContain('<li class="stale">The last import failed. This is the last good snapshot.</li>');
    expect(await footerOf("/")).toContain("The last import of Pi's catalog failed. Its data is the last good snapshot.");
    expect(await footerOf("/providers/")).not.toMatch(/failed/);
  });
});
