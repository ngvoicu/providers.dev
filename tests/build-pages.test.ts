// The build that writes the pages (scripts/lib/build-pages.ts, src/core/site-files.ts; docs/design/static-at-deploy.md,
// task 3), on the fixture: the data placed at /data/ with no snapshot folder and no pointer; every page and its twin,
// each answered at its address with its file; the not-found page, the sitemaps, llms.txt and _headers; a page whose address
// another has, left out and listed in /api/v1/meta; and two builds of one dataset at two instants, the same page files.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { headersFile } from "../scripts/lib/build-pages.ts";
import { withoutPublication, withPublication } from "../src/core/llms.ts";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { FIXED_PAGES } from "../src/core/crawl.ts";
import type { Index } from "../src/core/entries.ts";
import type { Meta } from "../src/core/schema.ts";
import { pageFiles, sitePages, takenIssues } from "../src/core/site-files.ts";
import { isPacked, packOf, packPath, readTwin, TWIN_PACKS } from "../src/core/twin-packs.ts";
import { v2Generation } from "../src/core/v2/routes.ts";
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
  expect(publish({ dataDir, rootDir: ROOT, now: () => new Date(now), v2: true }).errors).toEqual([]);
  return join(dataDir, "published");
}

const FIRST = "2026-11-22T04:17:12.000Z";
const SECOND = "2026-11-22T22:51:40.000Z";
let site: string;
let index: Index;
let meta: Meta;

beforeAll(async () => {
  const first = await published(FIRST);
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
  it("holds only v2 private assets, licences and benchmarks under /data/, with all retired v1 files absent", () => {
    for (const file of [
      "data/LICENSE-models.dev.txt",
      "data/LICENSE-pi.txt",
      "data/benchmarks/working-day.json",
      `data/v2/${v2Generation(meta)}/openapi.json`,
    ]) expect([file, existsSync(join(site, file))]).toEqual([file, true]);
    for (const file of [
      "snapshots", "current.json", "api.json", "api.json.deflate",
      "data/index.json", "data/index.json.deflate", "data/catalog.json", "data/catalog.json.deflate",
      "data/listings.json", "data/listings", "data/readings", "data/entries", "data/provider-models",
      "data/corrections.json", "data/evaluations.json", "data/facets.json", "data/openapi.json", "data/pi-providers.json",
      "data/sitemaps", "data/meta.json", "data/NOTICE.txt", "data/index-parts", "data/providers", "bundle",
    ]) expect([file, existsSync(join(site, file))]).toEqual([file, false]);
  });

  it("answers every page and twin at its address with its file or packed bytes, as Cloudflare serves the site, and has as many as the publication counts", async () => {
    const { pages, taken } = sitePages(index);
    expect(pages.length).toBe(FIXED_PAGES.length + meta.counts.providers + meta.counts.models + meta.counts.entries - taken.filter((item) => item.kind === "page").length);
    const served = edge(site);
    const generation = v2Generation(meta);
    const packCache = new Map<number, Uint8Array>();
    const loadPack = (n: number): Uint8Array => {
      let bytes = packCache.get(n);
      if (!bytes) {
        bytes = readFileSync(join(site, packPath(generation, n)));
        packCache.set(n, bytes);
      }
      return bytes;
    };
    const differ: string[] = [];
    for (const page of pages) {
      const answer = await served.fetch(new Request(`https://providers.dev${page.address}`));
      if (answer.status !== 200 || await answer.text() !== readFileSync(join(site, page.file), "utf8")) differ.push(`${page.address}: ${answer.status}`);
      if (page.twin) {
        const twinAnswer = await served.fetch(new Request(`https://providers.dev${page.twin.address}`));
        const expected = isPacked(page.twin.address)
          ? Buffer.from(readTwin(loadPack(packOf(page.twin.address)), page.twin.address)!.markdown).toString("utf8")
          : readFileSync(join(site, page.twin.file), "utf8");
        if (isPacked(page.twin.address) && existsSync(join(site, page.twin.file))) differ.push(`${page.twin.address}: packed twin also written as file`);
        if (twinAnswer.status !== 200 || await twinAnswer.text() !== expected) differ.push(`${page.twin.address}: ${twinAnswer.status}`);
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
    expect(headers).toBe(headersFile(meta));
    expect(headers).toContain(`/entries/*\n  Cache-Control: public, max-age=300, stale-while-revalidate=3600\n  X-Dataset-Version: ${meta.dataset_version}\n/`);
    expect(headers).not.toContain("X-Dataset-Generated-At");
    expect(headers).toContain('/entries/*.md\n  Link: <https://providers.dev/entries/:splat>; rel="canonical"\n');
    expect(headers.split("\n").filter((line) => line.startsWith("/")).length).toBeLessThanOrEqual(100);
  });

  // docs/design/static-at-deploy.md, section 6, "What stays after the switch": the same data built at two instants of
  // one day gives the same files; only the home page and its twin differ, which name the publication.
  it("gives every file byte-equal when the same data is built at another instant, including twin pack contents, except the home page", async () => {
    const secondPub = await published(SECOND);
    const again = tempDataDir();
    await buildSite(secondPub, again, { now: () => new Date(SECOND) });
    const stable = (dir: string) => files(dir).filter((file) => !file.startsWith("data/v2/"));
    const ours = stable(site);
    expect(stable(again).sort()).toEqual([...ours].sort());
    const differing = ours.filter((file) => !readFileSync(join(site, file)).equals(readFileSync(join(again, file))));
    // _headers and public data files stay byte-equal: the publication time is on the home page, /api/v2/meta, and data/v2/<generation>/.
    expect(ours).toEqual(expect.arrayContaining(["_headers", "llms.txt", "data/LICENSE-models.dev.txt", "data/LICENSE-pi.txt", "data/benchmarks/working-day.json"]));
    expect(differing.sort()).toEqual(["index.html", "index.html.md"]);
    // The 128 twin packs carry identical bytes across instants even under a new v2 generation folder.
    const secondMeta = JSON.parse(readFileSync(join(secondPub, "site", "data", "meta.json"), "utf8")) as Meta;
    const genA = v2Generation(meta);
    const genB = v2Generation(secondMeta);
    for (let n = 0; n < TWIN_PACKS; n++) {
      expect(readFileSync(join(site, packPath(genA, n))).equals(readFileSync(join(again, packPath(genB, n)))), `pack ${n}`).toBe(true);
    }
  }, 120_000);

  it("writes 128 packs with empty indexes for unused buckets and matches loose twin files byte-for-byte across all three families", async () => {
    const pub = await published(FIRST);
    const looseDir = tempDataDir();
    await buildSite(pub, looseDir, { now: () => new Date(FIRST), packedTwins: [] });
    const packedDir = tempDataDir();
    const allFamilies = ["/entries/", "/providers/", "/models/"];
    const report = await buildSite(pub, packedDir, { now: () => new Date(FIRST), packedTwins: allFamilies });
    const { pages } = sitePages(index);
    const expectedPacked = pages.filter((page) => page.twin && isPacked(page.twin.address, allFamilies));
    const expectedFiles = pages.filter((page) => page.twin && !isPacked(page.twin.address, allFamilies));
    expect(report.packed).toBe(expectedPacked.length);
    expect(report.twins).toBe(expectedFiles.length);
    expect(report.largest_pack).toBeGreaterThan(0);

    const generation = v2Generation(meta);
    for (let n = 0; n < TWIN_PACKS; n++) {
      expect(existsSync(join(packedDir, packPath(generation, n))), `pack ${n}`).toBe(true);
    }
    for (const page of expectedPacked) {
      expect(existsSync(join(packedDir, page.twin!.file)), page.twin!.file).toBe(false);
      const pack = readFileSync(join(packedDir, packPath(generation, packOf(page.twin!.address))));
      const found = readTwin(pack, page.twin!.address);
      expect(found, page.twin!.address).not.toBeNull();
      expect(Buffer.compare(found!.markdown, readFileSync(join(looseDir, page.twin!.file)))).toBe(0);
    }
    // Taken twin (/entries/provider-00/lab/model-0.md) is owned by another entry's HTML page and never enters a pack.
    const takenAddr = "/entries/provider-00/lab/model-0.md";
    expect(readTwin(readFileSync(join(packedDir, packPath(generation, packOf(takenAddr)))), takenAddr)).toBeNull();
    // That entry's own twin (.md.md) IS in its pack.
    const ownTwin = "/entries/provider-00/lab/model-0.md.md";
    expect(readTwin(readFileSync(join(packedDir, packPath(generation, packOf(ownTwin)))), ownTwin)).not.toBeNull();
    for (const page of expectedFiles) {
      expect(existsSync(join(packedDir, page.twin!.file)), page.twin!.file).toBe(true);
    }
  }, 120_000);
});
