// How long what the site answers may be kept (src/core/cache-control.ts, the _headers the build writes), served as
// Cloudflare serves it (tests/edge.ts). Astro's folder is kept a year on all three hosts and nothing else is: not a
// redirect, not a host's own icon or picture. What is made from the publication (pages, markdown, sitemaps, llms.txt)
// has the pages' five minutes, a missing page of the three families too, any other error none, and a new publication
// is what the next request gets: the Worker keeps no answer.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { IMMUTABLE_CACHE, PUBLICATION_CACHE } from "../src/core/cache-control.ts";
import { MARK } from "../src/core/page-shell.ts";
import { edge, FILE_CACHE } from "./edge.ts";
import { buildSite, fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored, builtFrom } from "./helpers.ts";

const shell = `<html><head><title>${MARK.title}</title>${MARK.head}</head><body><nav>${MARK.nav}</nav><main>${MARK.html}</main><footer>${MARK.dataset}</footer></body></html>`;
const HOSTS = ["providers.dev", "provimux.providers.dev", "pi-cache-keeper.providers.dev"] as const;
const CSS = "/_astro/global.BbArlyj9.css";
const FONT = "/_astro/geist-mono-latin-wght-normal.XN7g48iV.woff2";
/** A name Vite gives a file it emits: `{name}.{hash}.{ext}`, the hash 8 characters of the content. */
const HASHED = /^\/_astro\/[\w.-]+\.[\w-]{8}\.[a-z0-9]+$/i;

/** A publication of the fixture, `providers` providers wide, made at `now`. */
async function publication(providers: number, now: string): Promise<string> {
  const dataDir = tempDataDir();
  await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream(providers))) });
  writeAuthored(dataDir);
  expect(publish({ dataDir, rootDir: ROOT, now: () => new Date(now), v2: true }).errors).toEqual([]);
  return join(dataDir, "published");
}

/** The files a build has beside the pages: Astro's, the root's, and the product sites'. Each host's own icon has its own bytes. */
function build(destination: string): void {
  const files: Record<string, string> = {
    [CSS.slice(1)]: "body{}",
    [FONT.slice(1)]: "font",
    "_astro/unhashed.css": "a{}",
    "site-shell/index.html": shell,
    "favicon.ico": "providers.dev icon",
    "og.png": "providers.dev card",
    "robots.txt": "User-agent: *",
    "provimux/index.html": "<h1>Provimux</h1>",
    "provimux/index.html.md": "# Provimux",
    "provimux/support/index.html": "<h1>Support</h1>",
    "provimux/support/index.html.md": "# Support",
    "provimux/not-found/index.html": "<h1>Nothing at this address</h1>",
    "provimux/favicon.ico": "provimux icon",
    "provimux/og.png": "provimux card",
    "provimux/robots.txt": "User-agent: *",
    "provimux/llms.txt": "# Provimux",
    "pi-cache-keeper/index.html": "<h1>pi-cache-keeper</h1>",
    "pi-cache-keeper/index.html.md": "# pi-cache-keeper",
    "pi-cache-keeper/not-found/index.html": "<h1>Nothing at this address</h1>",
    "pi-cache-keeper/favicon.ico": "pi-cache-keeper icon",
    "pi-cache-keeper/og.png": "pi-cache-keeper card",
    "pi-cache-keeper/robots.txt": "User-agent: *",
    "pi-cache-keeper/llms.txt": "# pi-cache-keeper",
  };
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(destination, path)), { recursive: true });
    writeFileSync(join(destination, path), body);
  }
}

let first: string;
let second: string;
beforeAll(async () => {
  // The second publication drops a provider: what an import that removes entries looks like.
  first = await publication(30, "2026-11-14T12:00:00Z");
  second = await publication(29, "2026-11-15T12:00:00Z");
}, 120_000);

async function site(published = first) {
  const destination = tempDataDir();
  build(destination);
  await buildSite(published, destination);
  // Served as Cloudflare serves it: the file layer first for the families and /_astro/, the Worker for the rest.
  const served = edge(destination);
  const get = (url: string, init: RequestInit = {}) => served.fetch(new Request(url, init));
  return { destination, get };
}

describe("Astro's hashed files", () => {
  it("are kept a year, immutable, on all three hosts, for GET, HEAD and a 304, with the file's own bytes", async () => {
    const { get } = await site();
    for (const host of HOSTS) {
      for (const path of [CSS, FONT]) {
        const response = await get(`https://${host}${path}`);
        expect([host, path, response.status, response.headers.get("Cache-Control")]).toEqual([host, path, 200, IMMUTABLE_CACHE]);
        expect(await response.text()).toBe(path === CSS ? "body{}" : "font");
        const head = await get(`https://${host}${path}`, { method: "HEAD" });
        expect([host, path, head.status, head.headers.get("Cache-Control")]).toEqual([host, path, 200, IMMUTABLE_CACHE]);
        const etag = response.headers.get("ETag")!;
        const again = await get(`https://${host}${path}`, { headers: { "If-None-Match": etag } });
        expect([host, path, again.status, again.headers.get("Cache-Control"), again.headers.get("ETag")]).toEqual([host, path, 304, IMMUTABLE_CACHE, etag]);
      }
    }
  });

  it("give the whole folder a year, a missing name too, and nothing else: a redirect, a host's own files", async () => {
    const { get } = await site();
    for (const host of HOSTS) {
      // One rule of _headers covers the folder (docs/design/static-at-deploy.md, section 4): a missing name is the
      // not-found page with the year, which a hashed name allows, since it never comes back with other bytes.
      const missing = await get(`https://${host}/_astro/global.Zzzzzzzz.css`);
      expect([host, missing.status, missing.headers.get("Cache-Control")]).toEqual([host, 404, IMMUTABLE_CACHE]);
      const unhashed = await get(`https://${host}/_astro/unhashed.css`);
      expect([host, unhashed.status, unhashed.headers.get("Cache-Control")]).toEqual([host, 200, IMMUTABLE_CACHE]);
      // Icons, cards and robots.txt differ per host and keep their names: revalidated, and each host's own.
      for (const path of ["/favicon.ico", "/og.png", "/robots.txt"]) {
        const response = await get(`https://${host}${path}`);
        expect([host, path, response.status, response.headers.get("Cache-Control")]).toEqual([host, path, 200, FILE_CACHE]);
      }
      const name = host === "providers.dev" ? "providers.dev" : host.split(".")[0];
      expect(await (await get(`https://${host}/favicon.ico`)).text()).toBe(`${name} icon`);
    }
    // The file layer answers /_astro/ before the Worker: on www and plain http too, with the file (as the families, D4).
    for (const [url, proto] of [[`https://www.providers.dev${CSS}`, "https"], [`http://providers.dev${CSS}`, "http"], [`http://provimux.providers.dev${CSS}`, "http"]] as const) {
      const response = await get(url, { headers: { "X-Forwarded-Proto": proto } });
      expect([url, response.status, response.headers.get("Cache-Control")]).toEqual([url, 200, IMMUTABLE_CACHE]);
    }
    // Everything else on www and plain http still goes to https first, without a lifetime.
    for (const [url, proto, to] of [["https://www.providers.dev/robots.txt", "https", "https://providers.dev/robots.txt"], ["http://provimux.providers.dev/robots.txt", "http", "https://provimux.providers.dev/robots.txt"]] as const) {
      const response = await get(url, { headers: { "X-Forwarded-Proto": proto } });
      expect([url, response.status, response.headers.get("Location"), response.headers.get("Cache-Control")]).toEqual([url, 301, to, null]);
    }
  });

  it("are Astro's only: every file of /_astro/ in the build is named by a hash of its content, and public/ writes none there", () => {
    expect(existsSync(join(ROOT, "public", "_astro"))).toBe(false);
    const built = join(ROOT, "dist", "_astro");
    if (existsSync(built)) for (const name of readdirSync(built)) expect([name, HASHED.test(`/_astro/${name}`)]).toEqual([name, true]);
  });

  // The build: every /_astro/ address a built page names is a hashed file there, so a page never names one that changes.
  it.skipIf(!existsSync(join(ROOT, "dist", "site-shell", "index.html")))("are what the built pages link, and each is there", () => {
    const pages = [join("site-shell", "index.html"), join("provimux", "index.html"), join("provimux", "support", "index.html"), join("pi-cache-keeper", "index.html")];
    const named = new Set<string>();
    for (const page of pages) for (const match of readFileSync(join(ROOT, "dist", page), "utf8").matchAll(/\/_astro\/[^"')\s]+/g)) named.add(match[0]);
    expect(named.size).toBeGreaterThan(0);
    for (const path of named) {
      expect([path, HASHED.test(path)]).toEqual([path, true]);
      expect([path, existsSync(join(ROOT, "dist", path))]).toEqual([path, true]);
    }
  });
});

describe("what is made from the publication", () => {
  it("has the pages' lifetime, varies by Accept where the address answers both, and errors are never kept", async () => {
    const { get } = await site();
    for (const path of ["/", "/providers/provider-01/", "/entries/provider-01/lab/model-2", "/entries/provider-01/lab/model-2.md", "/providers/index.html.md", "/sitemap.xml", "/sitemap-entries-1.xml", "/llms.txt"]) {
      const response = await get(`https://providers.dev${path}`);
      expect([path, response.status, response.headers.get("Cache-Control")]).toEqual([path, 200, PUBLICATION_CACHE]);
    }
    // The pages the Worker answers both ways vary by Accept; an entry's page is HTML only (D1) and varies by nothing.
    for (const accept of ["text/html", "text/markdown"]) {
      const response = await get("https://providers.dev/evidence/", { headers: { Accept: accept } });
      expect([accept, response.headers.get("Vary"), response.headers.get("Content-Type")?.split(";")[0]]).toEqual([accept, "Accept", accept]);
      const revalidated = await get("https://providers.dev/evidence/", { headers: { Accept: accept, "If-None-Match": response.headers.get("ETag")! } });
      expect([accept, revalidated.status, revalidated.headers.get("Vary"), revalidated.headers.get("Cache-Control")]).toEqual([accept, 304, "Accept", PUBLICATION_CACHE]);
      const entry = await get("https://providers.dev/entries/provider-01/lab/model-2", { headers: { Accept: accept } });
      expect([accept, entry.headers.get("Vary"), entry.headers.get("Content-Type")]).toEqual([accept, null, "text/html; charset=utf-8"]);
      const held = await get("https://providers.dev/entries/provider-01/lab/model-2", { headers: { "If-None-Match": entry.headers.get("ETag")! } });
      expect([accept, held.status, held.headers.get("Cache-Control")]).toEqual([accept, 304, PUBLICATION_CACHE]);
    }
    // A missing page of the three families is the file layer's 404.html, with the family's lifetime; any other
    // missing address the Worker's, never kept.
    for (const path of ["/entries/nope/nope", "/entries/nope/nope.md", "/providers/nope/", "/models/nope/nope/"]) {
      const response = await get(`https://providers.dev${path}`);
      expect([path, response.status, response.headers.get("Cache-Control")]).toEqual([path, 404, PUBLICATION_CACHE]);
    }
    for (const path of ["/sitemap-entries-99.xml", "/nope", "/evidence/nope"]) {
      const response = await get(`https://providers.dev${path}`);
      expect([path, response.status, response.headers.get("Cache-Control")]).toEqual([path, 404, "no-store"]);
    }
    // Retired API v1 endpoints answer 410 Gone with a public 1-hour lifetime without reading the bundle.
    for (const path of ["/api/v1/meta", "/api.json", "/data/index.json"]) {
      const response = await get(`https://providers.dev${path}`);
      expect([path, response.status, response.headers.get("Cache-Control")]).toEqual([path, 410, "public, max-age=3600"]);
    }
    // A bundle that cannot be read: 503, never kept.
    const empty = await site();
    builtFrom.set(empty.destination, tempDataDir());
    for (const path of ["/", "/llms.txt", "/sitemap.xml", "/api/v2/meta"]) {
      const response = await empty.get(`https://providers.dev${path}`);
      expect([path, response.status, response.headers.get("Cache-Control")]).toEqual([path, 503, "no-store"]);
    }
  });

  it("is the new publication's on the next request after an import: the Worker keeps no answer", async () => {
    const { destination, get } = await site(first);
    const before = { sitemap: await (await get("https://providers.dev/sitemap-providers.xml")).text(), llms: await get("https://providers.dev/llms.txt"), page: await get("https://providers.dev/providers/provider-29/") };
    expect(before.sitemap).toContain("/providers/provider-29/");
    expect(before.page.status).toBe(200);
    await buildSite(second, destination);
    const sitemap = await (await get("https://providers.dev/sitemap-providers.xml")).text();
    expect(sitemap).not.toContain("/providers/provider-29/");
    expect(sitemap).toBe(readFileSync(join(destination, "sitemap-providers.xml"), "utf8"));
    const llms = await get("https://providers.dev/llms.txt");
    expect(llms.headers.get("X-Dataset-Version")).not.toBe(before.llms.headers.get("X-Dataset-Version"));
    const meta = JSON.parse(readFileSync(join(second, "site", "data", "meta.json"), "utf8")) as { dataset_version: string; generated_at: string };
    expect(await llms.text()).toContain(`Dataset ${meta.dataset_version}, published ${meta.generated_at}: `);
    const gone = await get("https://providers.dev/providers/provider-29/");
    expect([gone.status, gone.headers.get("Cache-Control")]).toEqual([404, PUBLICATION_CACHE]);
  }, 60_000);
});
