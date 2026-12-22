// The build that writes the pages (scripts/lib/build-pages.ts, src/core/site-files.ts; docs/design/static-at-deploy.md,
// task 3), on the fixture: the data placed at /data/ with no snapshot folder and no pointer; every page and its twin,
// each answered at its address with its file; the not-found page, the sitemaps, llms.txt and _headers; a page whose address
// another has, left out and listed in /api/v1/meta; and two builds of one dataset at two instants, the same page files.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { headersFile } from "../scripts/lib/build-pages.ts";
import { deadEntryLinks, linkAddress } from "../scripts/lib/entry-links.ts";
import { withoutPublication, withPublication } from "../src/core/llms.ts";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { ARTICLES_FEED } from "../src/core/articles.ts";
import { FIXED_PAGES, SITE, WORKDAY_LISTED } from "../src/core/crawl.ts";
import type { Index } from "../src/core/entries.ts";
import type { Meta } from "../src/core/schema.ts";
import { pageFiles, sitePages, takenIssues } from "../src/core/site-files.ts";
import { v3Generation } from "../src/core/v3/routes.ts";
import { WORKDAY, WORKDAY_METHOD, WORKDAY_RUNS } from "../src/core/workday-view.ts";
import { edge } from "./edge.ts";
import { buildSite, fetchReturning, summaryOf, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";

/** Every file under a folder, by its path in it. */
function files(dir: string, at = dir): string[] {
  return readdirSync(at).flatMap((name) => {
    const path = join(at, name);
    return statSync(path).isDirectory() ? files(dir, path) : [relative(dir, path)];
  });
}

/**
 * The fixture, with three entries whose files would have another's address: `lab/model-0.md` (its page has the address
 * of the twin of lab/model-0), `model-1.html` (its page has the address of model-1's file) and `Model-3` (the same
 * file as model-3 on a disk that does not keep case; it comes first, so model-3 is the one left out).
 */
async function published(now: string): Promise<string> {
  const dataDir = tempDataDir();
  const upstream = fixtureUpstream();
  const models = upstream["provider-00"]!.models;
  models["lab/model-0.md"] = { ...models["lab/model-0"]!, id: "lab/model-0.md", name: "Model 0 notes" };
  models["model-1.html"] = { ...models["model-1"]!, id: "model-1.html", name: "Model 1 page" };
  models["Model-3"] = { ...models["model-3"]!, id: "Model-3", name: "Model 3 shouting" };
  await sync({ dataDir, fetch: fetchReturning(JSON.stringify(upstream)) });
  writeAuthored(dataDir);
  expect(publish({ dataDir, rootDir: ROOT, now: () => new Date(now), v3: true }).errors).toEqual([]);
  return join(dataDir, "published");
}

const FIRST = "2026-11-22T04:17:12.000Z";
const SECOND = "2026-11-22T22:51:40.000Z";
let site: string;
let index: Index;
let meta: Meta;

let first: string;

beforeAll(async () => {
  first = await published(FIRST);
  site = tempDataDir();
  const report = await buildSite(first, site, { now: () => new Date(FIRST) });
  expect(report.seconds).toBeGreaterThan(0);
  expect(report.peak_mb).toBeGreaterThan(0);
  index = JSON.parse(readFileSync(join(first, "site", "data", "index.json"), "utf8")) as Index;
  meta = JSON.parse(readFileSync(join(first, "site", "data", "meta.json"), "utf8")) as Meta;
}, 120_000);

describe("the files of a page", () => {
  it("are a folder's index.html and index.html.md, or an entry's {address}.html and .md, with ids unencoded", () => {
    expect(pageFiles("/")).toEqual({ page: { address: "/", file: "index.html" }, twin: { address: "/index.html.md", file: "index.html.md" } });
    expect(pageFiles("/providers/a%40b/")).toEqual({ page: { address: "/providers/a%40b/", file: "providers/a@b/index.html" }, twin: { address: "/providers/a%40b/index.html.md", file: "providers/a@b/index.html.md" } });
    expect(pageFiles("/entries/p/claude-opus-5-5%40eu")).toEqual({ page: { address: "/entries/p/claude-opus-5-5%40eu", file: "entries/p/claude-opus-5-5@eu.html" }, twin: { address: "/entries/p/claude-opus-5-5%40eu.md", file: "entries/p/claude-opus-5-5@eu.md" } });
  });
});

describe("a page whose address another page has", () => {
  it("is left out, the page that came first is built, and /api/v1/meta says so", () => {
    const { taken } = sitePages(index);
    // In the order of the index (provider, then model id as a string: upper case first), pages before twins.
    expect(taken.map(({ kind, address, by }) => [kind, address, by])).toEqual([
      ["page", "/entries/provider-00/model-1.html", "/entries/provider-00/model-1"],
      ["page", "/entries/provider-00/model-3", "/entries/provider-00/Model-3"],
      ["twin", "/entries/provider-00/lab/model-0.md", "/entries/provider-00/lab/model-0.md"],
    ]);
    const issues = meta.issues.filter((issue) => issue.code === "page-address-taken");
    expect(issues.map((issue) => [issue.level, issue.target]).sort()).toEqual(taken.map((item) => ["warning", item.address]).sort());
    expect(issues.find((issue) => issue.target === "/entries/provider-00/lab/model-0.md")?.message).toBe("The markdown version of a page at /entries/provider-00/lab/model-0.md is not built: the page /entries/provider-00/lab/model-0.md has the same address. The page itself is built.");
  });

  it("leaves no file of its own, keeps the page that owns the address, and is not in the sitemaps", () => {
    // The entry whose id ends in .md has its page; the entry whose twin that address would be has its page alone.
    expect(existsSync(join(site, "entries/provider-00/lab/model-0.md.html"))).toBe(true);
    expect(existsSync(join(site, "entries/provider-00/lab/model-0.html"))).toBe(true);
    expect(existsSync(join(site, "entries/provider-00/lab/model-0.md"))).toBe(false);
    expect(existsSync(join(site, "entries/provider-00/lab/model-0.md.md"))).toBe(true);
    expect(existsSync(join(site, "entries/provider-00/model-1.html.html"))).toBe(false);
    expect(readFileSync(join(site, "entries/provider-00/model-1.html"), "utf8")).not.toContain("Model 1 page");
    expect(readFileSync(join(site, "entries/provider-00/Model-3.html"), "utf8")).toContain("Model 3 shouting");
    const listed = readdirSync(site).filter((name) => name.startsWith("sitemap-entries-")).map((name) => readFileSync(join(site, name), "utf8")).join("");
    expect(listed).not.toContain("/entries/provider-00/model-1.html<");
    expect(listed).not.toContain("/entries/provider-00/model-3<");
    expect(listed).toContain("/entries/provider-00/lab/model-0.md<");
  });
});

describe("a page in a folder spelled as an earlier one in another case", () => {
  it("is left out, with the folder named: a disk that does not keep case would write both into the first", () => {
    const entries = ["p/LAB/x", "p/lab/y", "p/lab", "p/other/z"].map((ref) => summaryOf({ ref, provider: "p", model: ref.slice(2) }));
    const { pages, taken } = sitePages({ dataset_version: "v", generated_at: "t", upstream_fetched_at: "t", providers: [], entries } as unknown as Index);
    expect(pages.filter((page) => page.address.startsWith("/entries/")).map((page) => page.file)).toEqual(["entries/p/LAB/x.html", "entries/p/lab.html", "entries/p/other/z.html"]);
    expect(taken).toEqual([{ kind: "page", reason: "folder", by: "/entries/p/LAB/", address: "/entries/p/lab/y", file: "entries/p/lab/y.html" }]);
    expect(takenIssues(taken)[0]!.message).toBe("The page at /entries/p/lab/y is not built: its folder is /entries/p/LAB/ spelled in another case, and a disk that does not keep case would write them as one. Its entry stays in the API.");
  });
});

describe("the built site", () => {
  it("holds only v3 private assets, licences and benchmarks under /data/, with all retired v1 and eliminated v2 files absent", () => {
    for (const file of [
      "data/LICENSE-models.dev.txt",
      "data/LICENSE-pi.txt",
      "data/benchmarks/working-day.json",
      `data/v3/${v3Generation(meta)}/openapi.json`,
      `data/v3/${v3Generation(meta)}/planning.json`,
    ]) expect([file, existsSync(join(site, file))]).toEqual([file, true]);
    for (const file of [
      "snapshots", "current.json", "api.json", "api.json.deflate", "data/v2",
      "data/index.json", "data/index.json.deflate", "data/catalog.json", "data/catalog.json.deflate",
      "data/listings.json", "data/listings", "data/readings", "data/entries", "data/provider-models",
      "data/corrections.json", "data/evaluations.json", "data/facets.json", "data/openapi.json", "data/pi-providers.json",
      "data/sitemaps", "data/meta.json", "data/NOTICE.txt", "data/index-parts", "data/providers", "bundle",
    ]) expect([file, existsSync(join(site, file))]).toEqual([file, false]);
  });

  it("answers every page and twin at its address with its file, as Cloudflare serves the site, and has as many as the publication counts", async () => {
    const { pages, taken } = sitePages(index);
    expect(pages.length).toBe(FIXED_PAGES.length + meta.counts.providers + meta.counts.models + meta.counts.entries - taken.filter((item) => item.kind === "page").length);
    const served = edge(site);
    const differ: string[] = [];
    for (const page of pages) {
      for (const file of page.twin ? [page, page.twin] : [page]) {
        const answer = await served.fetch(new Request(`https://providers.dev${file.address}`));
        if (answer.status !== 200 || await answer.text() !== readFileSync(join(site, file.file), "utf8")) differ.push(`${file.address}: ${answer.status}`);
      }
    }
    expect(differ).toEqual([]);
  }, 120_000);

  it("has the not-found page, llms.txt as the Worker answers it, and _headers for the families", async () => {
    const missing = readFileSync(join(site, "404.html"), "utf8");
    expect(missing).toContain("<h1>Nothing at this address</h1>");
    expect(missing).toContain('<meta name="robots" content="noindex">');
    expect(missing).not.toContain('rel="canonical"');
    const llms = await edge(site).fetch(new Request("https://providers.dev/llms.txt"));
    // Stored without the publication's time; the Worker writes it in.
    const stored = readFileSync(join(site, "llms.txt"), "utf8");
    expect(stored).not.toContain(meta.generated_at);
    expect(stored).toContain(`Dataset ${meta.dataset_version}: `);
    expect(await llms.text()).toBe(withPublication(stored, meta));
    expect(withoutPublication(withPublication(stored, meta), meta)).toBe(stored);
    const headers = readFileSync(join(site, "_headers"), "utf8");
    // The fixture's entry lab/model-0.md has its page at an address the twin rule matches: a rule gives it back its type.
    expect(headers).toBe(headersFile(meta, SITE, [], WORKDAY_LISTED, ["/entries/provider-00/lab/model-0.md"]));
    expect(headers).toContain(`/entries/*\n  Cache-Control: public, max-age=300, stale-while-revalidate=3600\n  X-Dataset-Version: ${meta.dataset_version}\n/`);
    expect(headers).not.toContain("X-Dataset-Generated-At");
    expect(headers).toContain('/entries/*.md\n  Link: <https://providers.dev/entries/:splat>; rel="canonical"\n');
    // Every markdown twin served as a file says its charset (RFC 7763), in the feed's form: each of the eleven twin rules
    // carries the line. The fixture's entry lab/model-0.md has its page at an address the twin rule matches: a rule of its
    // own, after the twin rule, gives the page back its type. No other rule sends a type but the feed's.
    const rules = headers.split(/\n(?=\/)/).map((block) => block.split("\n"));
    const page = "/entries/provider-00/lab/model-0.md";
    const twins = rules.filter(([path]) => path!.endsWith(".md") && path !== page);
    expect(twins.map(([path]) => path)).toEqual([
      "/entries/*.md", "/providers/index.html.md", "/models/index.html.md", "/providers/:id/index.html.md", "/models/:lab/:model/index.html.md",
      "/articles/index.html.md", "/articles/:slug/index.html.md", `${WORKDAY}index.html.md`, `${WORKDAY_METHOD}index.html.md`, `${WORKDAY_RUNS}index.html.md`, `${WORKDAY_RUNS}:run/index.html.md`,
    ]);
    for (const [path, ...lines] of twins) expect([path, lines.filter((line) => line.startsWith("  Content-Type:"))]).toEqual([path, ["  Content-Type: text/markdown; charset=utf-8"]]);
    expect(rules.filter(([path]) => path === page)).toEqual([[page, "  ! Content-Type", "  Content-Type: text/html; charset=utf-8"]]);
    expect(headers.indexOf(`\n${page}\n`)).toBeGreaterThan(headers.indexOf("\n/entries/*.md\n"));
    expect(rules.filter(([path, ...lines]) => !path!.endsWith(".md") && lines.some((line) => line.startsWith("  Content-Type:"))).map(([path]) => path)).toEqual([ARTICLES_FEED]);
    // As Cloudflare's file layer applies the rules (tests/edge.ts): the page at a .md address is HTML, a twin markdown.
    const served = edge(site);
    for (const [path, type] of [[page, "text/html; charset=utf-8"], [`${page}.md`, "text/markdown; charset=utf-8"], ["/entries/provider-00/lab/model-2.md", "text/markdown; charset=utf-8"]]) {
      const answer = await served.fetch(new Request(`https://providers.dev${path}`));
      expect([path, answer.status, answer.headers.get("Content-Type")]).toEqual([path, 200, type]);
    }
    expect(headers).toContain('/entries/*.md\n  Link: <https://providers.dev/entries/:splat>; rel="canonical"\n  Content-Type: text/markdown; charset=utf-8\n/providers/index.html.md\n');
    expect(headers.split("\n").filter((line) => line.startsWith("/")).length).toBeLessThanOrEqual(100);
  });

  // docs/design/static-at-deploy.md, section 6, "What stays after the switch": the same data built at two instants of
  // one day gives the same files; only the home page and its twin differ, which name the publication.
  it("gives every file byte-equal when the same data is built at another instant, but the home page's and v3's timestamped folder", async () => {
    const again = tempDataDir();
    await buildSite(await published(SECOND), again, { now: () => new Date(SECOND) });
    const stable = (dir: string) => files(dir).filter((file) => !file.startsWith("data/v3/"));
    const ours = stable(site);
    expect(stable(again).sort()).toEqual([...ours].sort());
    const differing = ours.filter((file) => !readFileSync(join(site, file)).equals(readFileSync(join(again, file))));
    // _headers and public data files stay byte-equal: the publication time is on the home page, /api/v3/meta, and data/v3/<generation>/.
    expect(ours).toEqual(expect.arrayContaining(["_headers", "llms.txt", "data/LICENSE-models.dev.txt", "data/LICENSE-pi.txt", "data/benchmarks/working-day.json"]));
    expect(differing.sort()).toEqual(["index.html", "index.html.md"]);
  }, 120_000);
});

it("keeps every untouched entry, provider, and model page plus twin byte-stable across a UTC-day one-entry sync", async () => {
  const firstNow = () => new Date("2026-11-22T04:17:12.000Z");
  const secondNow = () => new Date("2026-11-23T04:17:12.000Z");
  const dataDir = tempDataDir();
  const upstream = fixtureUpstream();
  const reference = upstream["provider-00"]!.models["lab/model-2"]!;
  reference.canonical_id = "provider-00/lab/model-2";
  reference.cost = { text: { input: { price: 1 }, output: { price: 2 } } };
  upstream.openai = {
    id: "openai",
    name: "OpenAI",
    doc: "https://example.com/openai",
    models: {
      "gpt-stable": {
        id: "gpt-stable",
        name: "GPT stable",
        type: "chat",
        family: "gpt",
        canonical_id: "openai/gpt-stable",
        release_date: "2026-11-01",
        limit: { context: 128000, output: 4096 },
        capabilities: { reasoning: { default: { type: "effort", value: "high" } } },
      },
    },
  };

  await sync({ dataDir, fetch: fetchReturning(JSON.stringify(upstream), { headers: { etag: '"first"' } }), now: firstNow });
  writeAuthored(dataDir);
  mkdirSync(join(dataDir, "authored", "listings"), { recursive: true });
  writeFileSync(
    join(dataDir, "authored", "listings", "added-login.yaml"),
    JSON.stringify({
      provider: "added-login",
      list: {
        models: ["lab/model-2"],
        reason: "Fixture subscription list.",
        evidence: [{ kind: "documented", url: "https://example.com/added-login/models", date: "2026-11-22" }],
      },
    }),
  );
  expect(publish({ dataDir, rootDir: ROOT, now: firstNow, v3: true }).errors).toEqual([]);
  const firstPublished = join(dataDir, "published");
  const firstSite = tempDataDir();
  await buildSite(firstPublished, firstSite, { now: firstNow });
  const firstIndex = JSON.parse(readFileSync(join(firstPublished, "site", "data", "index.json"), "utf8")) as Index;

  const entry = (index: Index, ref: string) => index.entries.find((item) => item.ref === ref)!;
  expect(entry(firstIndex, "openai/gpt-stable").effort.default_from).toEqual({ source: "models.dev", date: "2026-11-22", evidence_url: "https://models.dev" });
  expect(entry(firstIndex, "added-login/lab/model-2").pricing.billing).toBe("reference");
  const inherited = JSON.parse(readFileSync(join(firstPublished, "site", "data", "listings", "added-login.json"), "utf8")) as { evidence: { date: string; note: string | null }[] };
  expect(inherited.evidence).toContainEqual(expect.objectContaining({ date: "2026-11-22", note: expect.stringContaining("lab/model-2 from provider-00/lab/model-2") }));

  const changed = structuredClone(upstream);
  changed["provider-02"]!.models["lab/model-4"]!.name = "Changed upstream model";
  await sync({ dataDir, fetch: fetchReturning(JSON.stringify(changed), { headers: { etag: '"second"' } }), now: secondNow });
  expect(publish({ dataDir, rootDir: ROOT, now: secondNow, v3: true }).errors).toEqual([]);
  const secondPublished = join(dataDir, "published");
  const secondSite = tempDataDir();
  await buildSite(secondPublished, secondSite, { now: secondNow });
  const secondIndex = JSON.parse(readFileSync(join(secondPublished, "site", "data", "index.json"), "utf8")) as Index;

  expect(entry(secondIndex, "provider-02/lab/model-4").changed["models.dev"]).toBe("2026-11-23");
  expect(entry(secondIndex, "openai/gpt-stable").effort.default_from).toEqual(entry(firstIndex, "openai/gpt-stable").effort.default_from);
  expect(entry(secondIndex, "added-login/lab/model-2").pricing.billing).toBe("reference");

  const pages = sitePages(firstIndex).pages;
  expect(sitePages(secondIndex).pages.map((page) => page.address).sort()).toEqual(pages.map((page) => page.address).sort());
  const changedPages = new Set(["/entries/provider-02/lab/model-4", "/providers/provider-02/", "/models/lab/model-4/"]);
  const familyPages = pages.filter((page) => page.address.startsWith("/entries/") || page.address.startsWith("/providers/") || page.address.startsWith("/models/"));
  const htmlChanged: string[] = [];
  const twinChanged: string[] = [];
  for (const page of familyPages) {
    const htmlDiffers = !readFileSync(join(firstSite, page.file)).equals(readFileSync(join(secondSite, page.file)));
    if (htmlDiffers) htmlChanged.push(page.address);
    expect(htmlDiffers, page.address).toBe(changedPages.has(page.address));
    if (!page.twin) continue;
    const twinsDiffer = !readFileSync(join(firstSite, page.twin.file)).equals(readFileSync(join(secondSite, page.twin.file)));
    if (twinsDiffer) twinChanged.push(page.twin.address);
    expect(twinsDiffer, page.twin.address).toBe(changedPages.has(page.address));
  }
  expect(htmlChanged.sort()).toEqual([...changedPages].sort());
  expect(twinChanged.sort()).toEqual(familyPages.filter((page) => changedPages.has(page.address)).map((page) => page.twin!.address).sort());

  expect(readFileSync(join(firstSite, "index.html")).equals(readFileSync(join(secondSite, "index.html")))).toBe(false);
  expect(readFileSync(join(firstSite, "index.html.md")).equals(readFileSync(join(secondSite, "index.html.md")))).toBe(false);
}, 120_000);

// The build's check (scripts/lib/entry-links.ts): no file of the built site links an entry page that is not built, an
// address that answers 404. It reads every page and twin, links in HTML and in markdown, the site's address in full or not.
describe("the links to entry pages", () => {
  it("finds each link to an entry no file answers, in a page and in a twin, and passes the built ones", () => {
    const dist = tempDataDir();
    const put = (file: string, text: string): void => {
      mkdirSync(dirname(join(dist, file)), { recursive: true });
      writeFileSync(join(dist, file), text);
    };
    for (const file of ["entries/p/lab/model.html", "entries/p/lab/model.md", "entries/p/it's.html", "entries/p/a (b).html", "models/lab/model/index.html"]) put(file, "");
    put("index.html", [
      '<a href="/entries/p/lab/model">built</a>', '<a href="/entries/p/lab/model?format=markdown#price">built</a>',
      '<link rel="alternate" href="https://providers.dev/entries/p/lab/model.md">', '<a href="/entries/p/it&#39;s">built</a>',
      '<a href="/models/lab/model/">a model</a>', '<a href="/api/v3/readings/p">the API</a>',
      '<a href="/entries/p/gone">not built</a>', '<a href="/entries/p/LAB/model">not built: another case</a>', '<a href="/entries/p/gone">twice</a>',
    ].join(""));
    put("index.html.md", "[built](https://providers.dev/entries/p/lab/model) [built](<https://providers.dev/entries/p/a%20(b)>) [not built](https://providers.dev/entries/p/gone.md) [not built](</entries/p/c (d)>) `GET /api/v3/readings/p`");
    put("data/x.json", '{"href":"/entries/p/gone"}');
    expect(deadEntryLinks(dist)).toEqual([
      { file: "index.html", href: "/entries/p/gone" },
      { file: "index.html", href: "/entries/p/LAB/model" },
      { file: "index.html.md", href: "https://providers.dev/entries/p/gone.md" },
      { file: "index.html.md", href: "/entries/p/c (d)" },
    ]);
  });

  it("passes the built site but for the page left out, and stops a build where a file links any other entry page that is not built", async () => {
    // model-3's page is left out (Model-3 has its file on a disk that does not keep case): the build warns of it, and
    // the pages that list the entry still link it. Nothing else.
    expect(sitePages(index).taken.filter((item) => item.kind === "page").map((item) => item.address)).toEqual(["/entries/provider-00/model-1.html", "/entries/provider-00/model-3"]);
    expect([...new Set(deadEntryLinks(site).map((link) => linkAddress(link.href)))]).toEqual(["/entries/provider-00/model-3"]);
    expect(readFileSync(join(site, "entries", "added-login", "lab", "model-2.html"), "utf8")).toContain('<a href="/entries/provider-00/lab/model-2"><code>provider-00/lab/model-2</code></a>');
    const planted = tempDataDir();
    mkdirSync(join(planted, "docs", "planted"), { recursive: true });
    writeFileSync(join(planted, "docs", "planted", "index.html"), '<a href="/entries/provider-00/lab/gone">gone</a>');
    await expect(buildSite(first, planted, { now: () => new Date(FIRST) })).rejects.toThrow("1 link to an entry page that is not built: /entries/provider-00/lab/gone in docs/planted/index.html");
  }, 120_000);
});
