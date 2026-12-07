// The crawl surface of providers.dev as the build writes it: the canonical each page states, the not-found page, and
// the sitemaps that list every page at the address the page states as canonical. How the files are served (the
// redirects, the not-found answers) is in tests/served.test.ts.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import type { AssetBinding } from "../src/core/api.ts";
import { PUBLICATION_CACHE } from "../src/core/cache-control.ts";
import { BENCHMARKS_SITEMAP, FIXED_PAGES, listedFixedPages, SITEMAP_ENTRIES, SITEMAP_PATH, sitemapFiles, WORKDAY_LISTED } from "../src/core/crawl.ts";
import type { Index } from "../src/core/entries.ts";
import { MARK } from "../src/core/page-shell.ts";
import type { PageDeps } from "../src/core/pages.ts";
import type { Meta } from "../src/core/schema.ts";
import { siteWorker } from "../worker/app.ts";
import { bundleData } from "../scripts/lib/bundle-files.ts";
import { askApi, buildSite, builtPage, depsFrom, type Deps, fetchReturning, fixtureUpstream, ROOT, runPagesOfBuild, tempDataDir, writeAuthored } from "./helpers.ts";
import { pageFiles } from "../src/core/site-files.ts";
import { isPacked, packOf, packPath, readTwin } from "../src/core/twin-packs.ts";
import { v2Generation } from "../src/core/v2/routes.ts";

const shell = `<html><head><title>${MARK.title}</title>${MARK.head}</head><body><nav>${MARK.nav}</nav><main>${MARK.html}</main><footer>${MARK.dataset}</footer></body></html>`;
const now = () => new Date("2026-11-14T12:00:00Z");
let deps: Deps;
/** The Worker over the bundle of the test's publication. */
const worker = siteWorker(() => deps);
let dataDir: string;

beforeAll(async () => {
  dataDir = tempDataDir();
  await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
  writeAuthored(dataDir);
  expect(publish({ dataDir, rootDir: ROOT, now, v2: true }).errors).toEqual([]);
  deps = depsFrom(join(dataDir, "published"));
});

const api = (path: string) => askApi(path, deps);
const pageDeps = (read = api): PageDeps => ({ api: read, shell: async () => new Response(shell), site: "https://providers.dev", now });
const page = (path: string, read = api) => builtPage(path, pageDeps(read));
/** The canonical link and the robots meta a page states, null where it has none. */
async function head(path: string): Promise<{ status: number; canonical: string | null; robots: string | null }> {
  const response = await page(path);
  const html = await response.text();
  return {
    status: response.status,
    canonical: /<link rel="canonical" href="([^"]*)">/.exec(html)?.[1]?.replace(/&amp;/g, "&") ?? null,
    robots: /<meta name="robots" content="([^"]*)">/.exec(html)?.[1] ?? null,
  };
}

describe("the address of a page", () => {
  it("is the not-found page where it is no page", async () => {
    for (const path of ["/providers/nobody", "/models/lab/nothing", "/entries/provider-02/none/", "/docs/nothing", "/docs/support"]) {
      expect([path, (await page(path)).status]).toEqual([path, 404]);
    }
  });

  it("states as canonical the address built from the ids the API returns, never the address asked", async () => {
    expect(await head("/providers/%70rovider-02/")).toEqual({ status: 200, canonical: "https://providers.dev/providers/provider-02/", robots: null });
    expect(await head("/models/lab%2Fmodel-3/")).toEqual({ status: 200, canonical: "https://providers.dev/models/lab/model-3/", robots: null });
    expect(await head("/entries/provider-02/lab%2Fmodel-4")).toEqual({ status: 200, canonical: "https://providers.dev/entries/provider-02/lab/model-4", robots: null });
    // The working-day benchmark's pages say noindex while it is not listed (WORKDAY_LISTED); every other page never does.
    const listed = listedFixedPages();
    for (const path of FIXED_PAGES) expect([path, await head(path)]).toEqual([path, { status: 200, canonical: `https://providers.dev${path}`, robots: listed.includes(path) ? null : "noindex" }]);
  });
});

describe("error pages", () => {
  it("answers an address that is no page with a real 404, not indexed and with no canonical", async () => {
    for (const path of ["/nope", "/entries/nope/nope", "/providers/nope/"]) {
      const response = await page(path);
      const html = await response.text();
      expect([path, response.status]).toEqual([path, 404]);
      expect(html).not.toContain('rel="canonical"');
      expect(html).toContain('<meta name="robots" content="noindex">');
    }
  });

  it("makes a page whose API answer failed a 503 page, not indexed, and no page without the shell", async () => {
    const failing = async () => new Response("{}", { status: 500 });
    const response = await page("/providers/", failing);
    expect(response.status).toBe(503);
    expect(await response.text()).toContain('<meta name="robots" content="noindex">');
    await expect(builtPage("/providers/", { ...pageDeps(), shell: async () => null })).rejects.toThrow("Page template unavailable");
  });
});

/** The addresses of a urlset, after a strict check of its form: the XML declaration, the namespace, one loc a url. */
function locs(text: string): string[] {
  expect(text).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">\n(<url><loc>[^<>&]*(&(amp|lt|gt|quot|apos);[^<>&]*)*<\/loc><\/url>\n)*<\/urlset>\n$/);
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return [...text.matchAll(/<loc>([^<]*)<\/loc>/g)].map((match) => match[1]!.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => entities[name]!));
}
function sitemapNames(text: string): string[] {
  expect(text).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>\n<sitemapindex xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">\n(<sitemap><loc>https:\/\/providers\.dev\/sitemap-[a-z0-9-]+\.xml<\/loc><\/sitemap>\n)+<\/sitemapindex>\n$/);
  return [...text.matchAll(/<loc>https:\/\/providers\.dev\/([^<]*)<\/loc>/g)].map((match) => match[1]!);
}
const xmllint = (() => { try { execFileSync("xmllint", ["--version"], { stdio: "ignore" }); return true; } catch { return false; } })();

/** Checks a publication's sitemaps against its own meta: every page once, nothing else. */
function checkSitemaps(files: Map<string, string>, meta: Meta, models: number, runs = 0): string[] {
  const names = sitemapNames(files.get("sitemap.xml")!);
  expect(new Set(names)).toEqual(new Set([...files.keys()].filter((name) => name !== "sitemap.xml")));
  for (const name of names) expect(SITEMAP_PATH.test(`/${name}`)).toBe(true);
  const all = names.flatMap((name) => locs(files.get(name)!));
  const count = (name: string) => locs(files.get(name)!).length;
  // The working-day benchmark's pages are in a sitemap only once it is listed (WORKDAY_LISTED).
  const fixed = listedFixedPages().length;
  expect(FIXED_PAGES.length - fixed).toBe(WORKDAY_LISTED ? 0 : 2);
  expect(count("sitemap-pages.xml")).toBe(fixed);
  expect(count("sitemap-providers.xml")).toBe(meta.counts.providers);
  expect(count("sitemap-models.xml")).toBe(models);
  const entryFiles = names.filter((name) => name.startsWith("sitemap-entries-"));
  expect(entryFiles.map((name) => count(name)).every((n) => n <= SITEMAP_ENTRIES)).toBe(true);
  expect(entryFiles.reduce((sum, name) => sum + count(name), 0)).toBe(meta.counts.entries);
  // The runs of the working-day benchmark have a sitemap of their own, and only where there is a run.
  const listedRuns = WORKDAY_LISTED ? runs : 0;
  expect(files.has(BENCHMARKS_SITEMAP) ? count(BENCHMARKS_SITEMAP) : 0).toBe(listedRuns);
  expect(all.length).toBe(fixed + listedRuns + meta.counts.providers + models + meta.counts.entries);
  expect(new Set(all).size).toBe(all.length);
  expect(all.every((loc) => loc.startsWith("https://providers.dev/"))).toBe(true);
  expect(all.some((loc) => loc.includes("?"))).toBe(false);
  for (const text of files.values()) expect(text).not.toMatch(/lastmod|priority|changefreq/);
  return all;
}

/** The sitemaps a build wrote at the root of its folder. */
const read = (dir: string) => new Map(readdirSync(dir).filter((name) => SITEMAP_PATH.test(`/${name}`)).map((name) => [name, readFileSync(join(dir, name), "utf8")]));
/** Every address the sitemaps name that has no page file, or no markdown twin (in its pack when packed, or as a file). */
const unbuilt = (dir: string, meta: Meta, addresses: readonly string[]): string[] => {
  const generation = v2Generation(meta);
  const packs = new Map<number, Uint8Array | null>();
  const hasPackedTwin = (address: string): boolean => {
    const n = packOf(address);
    let pack = packs.get(n);
    if (pack === undefined) {
      const file = join(dir, packPath(generation, n));
      pack = existsSync(file) ? readFileSync(file) : null;
      packs.set(n, pack);
    }
    return pack !== null && readTwin(pack, address) !== null;
  };
  return addresses.flatMap((loc) => {
    const { page, twin } = pageFiles(loc.slice("https://providers.dev".length));
    const missing: string[] = [];
    if (!existsSync(join(dir, page.file))) missing.push(page.address);
    const twinBuilt = isPacked(twin.address)
      ? !existsSync(join(dir, twin.file)) && hasPackedTwin(twin.address)
      : existsSync(join(dir, twin.file));
    if (!twinBuilt) missing.push(twin.address);
    return missing;
  });
};

describe("sitemaps", () => {
  let site: string;
  beforeAll(async () => {
    site = tempDataDir();
    await buildSite(join(dataDir, "published"), site, { shell, now });
  }, 120_000);

  it("list every page of the publication once, at the canonical address the page itself states, each built with its twin", async () => {
    const files = read(site);
    expect(files).toEqual(sitemapFiles(deps.index as Index));
    expect(unbuilt(site, deps.meta, [...files.values()].flatMap((text) => (text.includes("<urlset") ? locs(text) : [])))).toEqual([]);
    const models = (await (await api("/api/v1/models?limit=1")).json() as { total: number }).total;
    const all = checkSitemaps(files, deps.meta, models);
    // Every address answers 200 with itself as canonical, and is indexed.
    for (const loc of all) {
      const path = loc.slice("https://providers.dev".length);
      expect([path, await head(path)]).toEqual([path, { status: 200, canonical: loc, robots: null }]);
    }
  }, 120_000);

  it.skipIf(!xmllint)("are well-formed XML (xmllint)", () => {
    for (const name of read(site).keys()) execFileSync("xmllint", ["--noout", join(site, name)]);
  });

  it("escape what XML needs escaped and split the entries at the most a file holds", () => {
    const index = { ...(deps.index as Index), entries: Array.from({ length: SITEMAP_ENTRIES + 1 }, (_, i) => ({ ...deps.index.entries[0]!, ref: `p/m&${i}<'x'>` })) };
    const files = sitemapFiles(index as Index);
    expect([...files.keys()].filter((name) => name.startsWith("sitemap-entries-"))).toEqual(["sitemap-entries-1.xml", "sitemap-entries-2.xml"]);
    expect(locs(files.get("sitemap-entries-2.xml")!)).toEqual([`https://providers.dev/entries/p/m%26${SITEMAP_ENTRIES}%3C'x'%3E`]);
    expect(files.get("sitemap-entries-2.xml")).toContain("%3C&apos;x&apos;%3E");
  });

  it("are served at the root of providers.dev from the current publication, and not on the product sites", async () => {
    const destination = site;
    mkdirSync(join(destination, "provimux"), { recursive: true });
    writeFileSync(join(destination, "provimux", "sitemap.xml"), "provimux's own");
    const assets: AssetBinding = { async fetch(request) {
      const path = new URL(typeof request === "string" ? request : request.url).pathname;
      const file = join(destination, path.endsWith("/") ? `${path}index.html` : path);
      return existsSync(file) ? new Response(readFileSync(file)) : new Response(null, { status: 404 });
    } };
    const get = (url: string, method = "GET") => worker.fetch(new Request(url, { method }), { ASSETS: assets });
    for (const name of read(site).keys()) {
      const response = await get(`https://providers.dev/${name}`);
      expect([name, response.status, response.headers.get("Content-Type"), response.headers.get("Cache-Control")]).toEqual([name, 200, "application/xml; charset=utf-8", PUBLICATION_CACHE]);
      expect(await response.text()).toBe(readFileSync(join(site, name), "utf8"));
      const headOnly = await get(`https://providers.dev/${name}`, "HEAD");
      expect([headOnly.status, await headOnly.text()]).toEqual([200, ""]);
    }
    for (const path of ["/sitemap-nothing.xml", "/sitemap-entries-99.xml"]) expect([path, (await get(`https://providers.dev${path}`)).status]).toEqual([path, 404]);
    expect((await get("https://providers.dev/sitemap.xml", "POST")).status).toBe(405);
    expect(await (await get("https://provimux.providers.dev/sitemap.xml")).text()).toBe("provimux's own");
  });

  // The publication `npm run build` made: the real counts.
  const built = join(ROOT, "dist");
  it.skipIf(!existsSync(join(built, "sitemap.xml")))("list every page of the publication in dist/, each built with its twin, as many as meta counts", () => {
    const meta = JSON.parse(readFileSync(join(ROOT, "data", "published", "site", "data", "meta.json"), "utf8")) as Meta;
    expect(meta.counts.models).toBeGreaterThan(0);
    const files = read(built);
    const all = checkSitemaps(files, meta, meta.counts.models, runPagesOfBuild(built).length);
    expect(unbuilt(built, meta, all)).toEqual([]);
    if (xmllint) for (const name of files.keys()) execFileSync("xmllint", ["--noout", join(built, name)]);
  });
});

describe("robots.txt", () => {
  const hosts = [["providers.dev", "public/robots.txt"], ["provimux.providers.dev", "public/provimux/robots.txt"], ["pi-cache-keeper.providers.dev", "public/pi-cache-keeper/robots.txt"], ["teamvssolo.providers.dev", "public/teamvssolo/robots.txt"]] as const;

  it("allows every crawler everything, says the owner's content signals and names the host's sitemap, on every host", () => {
    for (const [host, file] of hosts) {
      const rules = readFileSync(join(ROOT, file), "utf8").split("\n").map((line) => line.replace(/#.*/, "").trim()).filter(Boolean);
      // One group for every user agent, none for a crawler apart, and no Disallow: nothing is kept from any crawler.
      expect([host, rules]).toEqual([host, ["User-agent: *", "Content-Signal: search=yes, ai-input=yes, ai-train=yes", "Allow: /", `Sitemap: https://${host}/sitemap.xml`]]);
    }
  });

  // The build: each host's robots.txt is served on that host, and the sitemap it names answers there.
  const built = join(ROOT, "dist");
  it.skipIf(!existsSync(join(built, "sitemap.xml")))("is served on each host from the build, and the sitemap it names answers", async () => {
    const assets: AssetBinding = { async fetch(request) {
      const path = new URL(typeof request === "string" ? request : request.url).pathname;
      const file = join(built, path.endsWith("/") ? `${path}index.html` : path);
      return existsSync(file) ? new Response(readFileSync(file)) : new Response(null, { status: 404 });
    } };
    for (const [host, file] of hosts) {
      const built = siteWorker(() => bundleData(join(ROOT, "data", "published")));
      const robots = await built.fetch(new Request(`https://${host}/robots.txt`), { ASSETS: assets });
      const text = await robots.text();
      expect([host, robots.status, text]).toEqual([host, 200, readFileSync(join(ROOT, file), "utf8")]);
      const sitemap = /^Sitemap: (\S+)$/m.exec(text)![1]!;
      const answer = await built.fetch(new Request(sitemap), { ASSETS: assets });
      expect([sitemap, answer.status]).toEqual([sitemap, 200]);
      expect(await answer.text()).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>\n<(urlset|sitemapindex) xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
    }
  });
});
