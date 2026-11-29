// pi-cache-keeper.providers.dev: the fourth address of the Worker (src/core/pi-cache-keeper-site.ts). Its static page
// and files on the subdomain, nothing else there; anything under /pi-cache-keeper/ on providers.dev sent to it with a
// 301. The routing is the one every product site shares (src/core/product-site.ts).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { movedToPiCacheKeeper, PI_CACHE_KEEPER, PI_CACHE_KEEPER_PAGES, PI_CACHE_KEEPER_SITE } from "../src/core/pi-cache-keeper-site.ts";
import { WORKS_WITH } from "../src/core/pi-cache-keeper-works-with.ts";
import { siteRoute } from "../src/core/product-site.ts";
import type { AssetBinding } from "../src/core/api.ts";
import { siteWorker } from "../worker/app.ts";

/** The Worker with no dataset at all: a request that read it would fail. */
const worker = siteWorker(() => { throw new Error("No dataset in a product site's test."); });
import { ROOT, tempDataDir } from "./helpers.ts";

/** A build with the product sites' files only: no snapshot, so a request that read the dataset would fail. */
function assets() {
  const dist = tempDataDir();
  const files: Record<string, string> = {
    "pi-cache-keeper/index.html": "<h1>pi-cache-keeper home</h1>",
    "pi-cache-keeper/not-found/index.html": "<h1>Nothing at this address</h1>",
    "pi-cache-keeper/og.png": "png",
    "pi-cache-keeper/robots.txt": "User-agent: *",
    "pi-cache-keeper/sitemap.xml": "<urlset/>",
    "pi-cache-keeper/favicon.svg": "<svg/>",
    "provimux/index.html": "<h1>Provimux home</h1>",
    "provimux/support/index.html": "<h1>Provimux support</h1>",
    "provimux/og.png": "png",
    "_astro/site.css": "body{}",
    "site-shell/index.html": "providers.dev shell",
  };
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dist, path)), { recursive: true });
    writeFileSync(join(dist, path), body);
  }
  const reads: string[] = [];
  const binding: AssetBinding = { async fetch(request) {
    const path = new URL(typeof request === "string" ? request : request.url).pathname;
    reads.push(path);
    const file = join(dist, path.endsWith("/") ? `${path}index.html` : path);
    return existsSync(file) ? new Response(readFileSync(file)) : new Response(null, { status: 404 });
  } };
  return { binding, reads };
}

const get = (binding: AssetBinding, url: string, init: RequestInit = {}) => worker.fetch(new Request(url, init), { ASSETS: binding });
const HOST = "https://pi-cache-keeper.providers.dev";

describe("pi-cache-keeper.providers.dev on the Worker", () => {
  it("serves its page and its files at the subdomain's root, from the build's pi-cache-keeper folder", async () => {
    const { binding, reads } = assets();
    const home = await get(binding, `${HOST}/`);
    expect(home.status).toBe(200);
    expect(await home.text()).toContain("pi-cache-keeper home");
    for (const path of ["/og.png", "/robots.txt", "/sitemap.xml", "/favicon.svg", "/_astro/site.css"]) {
      expect([path, (await get(binding, `${HOST}${path}`)).status]).toEqual([path, 200]);
    }
    // Every file but Astro's shared stylesheets is the subdomain's own: never Provimux's, never the dataset.
    expect(reads).toEqual(["/pi-cache-keeper/", "/pi-cache-keeper/og.png", "/pi-cache-keeper/robots.txt", "/pi-cache-keeper/sitemap.xml", "/pi-cache-keeper/favicon.svg", "/_astro/site.css"]);
  });

  it("answers anything else there with its own page and status 404: no API, no providers.dev page, no Provimux page, no build folder by name", async () => {
    const { binding, reads } = assets();
    for (const path of ["/api/v1/meta", "/api.json", "/docs/methodology/", "/providers/", "/support/", "/pi-cache-keeper/", "/provimux/", "/not-found/", "/index.html", "/site-shell/", "/media/missing.png", "/install/"]) {
      const response = await get(binding, `${HOST}${path}`);
      expect([path, response.status, response.headers.get("Content-Type"), response.headers.get("Cache-Control")]).toEqual([path, 404, "text/html; charset=utf-8", "no-store"]);
      expect(await response.text(), path).toContain("Nothing at this address");
    }
    expect(reads.some((path) => path.startsWith("/snapshots/") || path === "/current.json" || path.startsWith("/site-shell") || path.startsWith("/provimux"))).toBe(false);
    const head = await get(binding, `${HOST}/nothing`, { method: "HEAD" });
    expect([head.status, await head.text()]).toEqual([404, ""]);
  });

  it("answers GET and HEAD only, and sends plain http at the edge to https on the same host", async () => {
    const { binding } = assets();
    expect((await get(binding, `${HOST}/`, { method: "POST" })).status).toBe(405);
    expect((await get(binding, `${HOST}/`, { method: "HEAD" })).status).toBe(200);
    for (const path of ["/", "/og.png?x=1", "/install/"]) {
      const edge = await get(binding, `http://pi-cache-keeper.providers.dev${path}`, { headers: { "X-Forwarded-Proto": "http" } });
      expect([path, edge.status, edge.headers.get("Location")]).toEqual([path, 301, `${HOST}${path}`]);
    }
    // wrangler dev sees the host over plain http with no edge header: served as it comes.
    expect((await get(binding, "http://pi-cache-keeper.providers.dev/")).status).toBe(200);
    expect((await get(binding, `${HOST}/`, { headers: { "X-Forwarded-Proto": "https" } })).status).toBe(200);
  });

  it("routes a path by the shared rules of src/core/product-site.ts", () => {
    expect(PI_CACHE_KEEPER_PAGES).toEqual(["/"]);
    expect(PI_CACHE_KEEPER).toEqual({ site: HOST, host: "pi-cache-keeper.providers.dev", assets: "/pi-cache-keeper", notFound: "/pi-cache-keeper/not-found/", pages: ["/"] });
    expect(siteRoute(PI_CACHE_KEEPER, "/")).toEqual({ asset: "/pi-cache-keeper/", status: 200 });
    expect(siteRoute(PI_CACHE_KEEPER, "/og.png")).toEqual({ asset: "/pi-cache-keeper/og.png", status: 200 });
    expect(siteRoute(PI_CACHE_KEEPER, "/_astro/a.css")).toEqual({ asset: "/_astro/a.css", status: 200 });
    for (const path of ["/index.html", "/media/", "/media/../og.png", "/support/", "//evil.example/x.png"]) expect(siteRoute(PI_CACHE_KEEPER, path), path).toEqual({ asset: "/pi-cache-keeper/not-found/", status: 404 });
  });
});

describe("providers.dev sends anything under /pi-cache-keeper/ to the subdomain with a 301, before reading anything", () => {
  it("sends the build's folder to the same path on the subdomain, with the query", async () => {
    const { binding, reads } = assets();
    for (const [path, location] of [
      ["/pi-cache-keeper", `${HOST}/`],
      ["/pi-cache-keeper/", `${HOST}/`],
      ["/pi-cache-keeper/?from=npm", `${HOST}/?from=npm`],
      ["/pi-cache-keeper/not-found/", `${HOST}/not-found/`],
      ["/pi-cache-keeper/og.png", `${HOST}/og.png`],
    ] as const) {
      for (const origin of ["https://providers.dev", "http://localhost:18791"]) {
        const response = await get(binding, `${origin}${path}`, origin.startsWith("https") ? { headers: { "X-Forwarded-Proto": "https" } } : {});
        expect([origin, path, response.status, response.headers.get("Location")]).toEqual([origin, path, 301, location]);
      }
    }
    expect(reads).toEqual([]);
  });

  it("leaves every other address alone", () => {
    for (const path of ["/", "/pi-cache-keeperx/", "/pi-cache/", "/docs/methodology/", "/providers/pi/"]) {
      expect(movedToPiCacheKeeper(new URL(`https://providers.dev${path}`)), path).toBeNull();
    }
    // A path that looks like another host stays a path on the subdomain.
    expect(movedToPiCacheKeeper(new URL("https://providers.dev/pi-cache-keeper//evil.example/x"))).toBe(`${HOST}//evil.example/x`);
  });

  it("has the subdomain as a custom domain of the Worker", () => {
    const config = readFileSync(join(ROOT, "wrangler.jsonc"), "utf8");
    expect(config).toContain('{ "pattern": "pi-cache-keeper.providers.dev", "custom_domain": true }');
  });
});

describe("pi-cache-keeper's page", () => {
  const source = (...path: string[]) => readFileSync(join(ROOT, ...path), "utf8");
  const home = source("src", "pages", "pi-cache-keeper", "index.astro");
  const layout = source("src", "layouts", "PiCacheKeeper.astro");
  const missing = source("src", "pages", "pi-cache-keeper", "not-found", "index.astro");
  const works = source("src", "core", "pi-cache-keeper-works-with.ts");
  const text = [home, layout, missing].join("\n").replace(/\s+/g, " ");

  it("lists its page in the sitemap and robots.txt at the subdomain's address, with a canonical address there", () => {
    const sitemap = source("public", "pi-cache-keeper", "sitemap.xml");
    expect([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1])).toEqual(PI_CACHE_KEEPER_PAGES.map((path) => `${PI_CACHE_KEEPER_SITE}${path}`));
    expect(source("public", "pi-cache-keeper", "robots.txt")).toContain("Sitemap: https://pi-cache-keeper.providers.dev/sitemap.xml");
    expect(layout).toContain("const canonical = path === null ? null : new URL(path, PI_CACHE_KEEPER_SITE).toString();");
    expect(layout).toContain('<link rel="canonical" href={canonical} />');
    expect(layout).toContain('<meta name="robots" content="noindex" />');
    expect(layout).toContain("<meta property=\"og:image\" content={`${PI_CACHE_KEEPER_SITE}/og.png`} />");
    expect(home).toContain('const title = "pi-cache-keeper · Cheaper, better compaction for Pi";');
    expect(home).toContain('<PiCacheKeeper title={title} description={description} path="/" jsonLd={jsonLd}>');
    expect(missing).toContain("path={null}");
    expect(readdirSync(join(ROOT, "public", "pi-cache-keeper")).sort()).toEqual(["apple-touch-icon.png", "favicon.ico", "favicon.svg", "og.png", "robots.txt", "sitemap.xml"]);
  });

  it("says how to install it and what it needs, and links npm, GitHub and providers.dev", () => {
    for (const words of [
      "pi install npm:pi-cache-keeper", "/reload", "It needs Pi 1.6.0 or newer, and works as soon as it loads.", "Pi 1.6.0 or newer.", "pi update --extensions",
      "https://www.npmjs.com/package/pi-cache-keeper", "https://github.com/ngvoicu/pi-cache-keeper", "https://providers.dev",
    ]) expect(text, words).toContain(words);
    // The install line can be copied at the top and at the end.
    expect(home.match(/data-copy=\{install\}/g)).toHaveLength(2);
  });

  it("leads with what a Pi user gets, on its own: Provimux is one link, with no version of another product", () => {
    expect(home).toContain("<h1>Cheaper, better compaction for Pi.</h1>");
    for (const words of [
      "Cheaper compaction on big sessions", "Better summaries", "No full-price restart after a break", "Compacts in time", "Knows your model",
      "A cheaper model when the cache is cold", "Keeps the cache warm through a break", "Off until you pick one", "Off until you set it",
      '["/#what", "What you get"]', '["/#numbers", "Numbers"]', '["/#works-with", "Works with"]', '["/#added", "What\'s added"]',
    ]) expect(text, words).toContain(words);
    // Provimux is one link, in the group of what it serves under "Works with"; the page itself never names it, and
    // nothing else of a proxy is here: no state, command or version of one.
    expect(home.match(/provimux/gi)).toBeNull();
    expect(works.match(/https:\/\/provimux\.providers\.dev\//g)).toHaveLength(1);
    for (const words of ["pi-provimux", "answered by", "-pmx", "105.0.9", "/provimux-refresh", "Works well with", "Make the prompt cache pay off"]) expect([text, works].join(" "), words).not.toContain(words);
    // The site's footer lists providers.dev's other product, as every product site's footer does.
    expect(layout).toContain('<li><a href="https://provimux.providers.dev/">Provimux</a></li>');
  });

  it("lists what it works with from one file, written by hand until the list is generated", () => {
    // Today's list, as it was given: four logins, four API providers and the rest by providers.dev's ids, two logins a gateway serves.
    expect(WORKS_WITH.generated).toBe(false);
    expect(WORKS_WITH.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(WORKS_WITH.groups.map((group) => [group.id, group.title, group.footer, group.items, group.more, group.link?.href ?? null])).toEqual([
      ["logins", "Subscription logins", "sub", ["Claude Pro and Max", "ChatGPT and Codex", "Meta", "GitHub Copilot"], null, null],
      ["api-keys", "API keys", "api", ["Anthropic", "OpenAI", "Google", "OpenRouter"], "and every other provider that providers.dev lists under the id Pi uses for it", "https://providers.dev/providers/"],
      ["gateway", "Through Provimux", null, ["Devin", "Antigravity"], null, "https://provimux.providers.dev/"],
    ]);
    expect(works).toContain("WRITTEN BY HAND, TO BE REPLACED.");
    // The page prints the list and names none of it itself, so a generated list needs no change of the page.
    for (const words of [
      'import { WORKS_WITH } from "../../core/pi-cache-keeper-works-with.ts";', '<section id="works-with"', '<h2 id="works-title">Works with</h2>',
      "{WORKS_WITH.groups.map((group) => (", "{!WORKS_WITH.generated && <Fragment>Listed by hand on {WORKS_WITH.asOf}.",
      "For a login or provider that is not here, Pi's own values stay in use.", '<a href="#providers">the providers table</a>',
    ]) expect(text, words).toContain(words);
    expect(home).toContain("{group.items.map((item) => <li>{item}</li>)}");
    for (const item of ["Claude Pro and Max", "ChatGPT and Codex", "GitHub Copilot", "Antigravity", "Devin"]) expect(home, item).not.toContain(item);
  });

  it("credits pi-cached-compaction as the README does, and says what was added to it", () => {
    for (const words of [
      "https://github.com/nicobailon/pi-cached-compaction", "pi-cache-keeper is based on",
      "released under the MIT licence, starting from its 0.2.0 release.",
      "Compaction from the warm cache, the compaction card, the cache countdown, compacting before the cache expires and the longer cache are his work",
      "This is a separate project; it is not maintained by Nico Bailon.",
      "What it adds to pi-cached-compaction", "From pi-cached-compaction", "Added in pi-cache-keeper",
      "Compacting when the context is full", "A fallback compaction model", "Keeping the cache warm", "A settings menu", "Model data from providers.dev",
      "A footer line that says what it means for cost", "Compacting before expiry, tried again",
      // What the original does better is said too.
      "One thing is easier in the original: its <code>cache-flag</code> command",
    ]) expect(text, words).toContain(words);
    expect(layout.replace(/\s+/g, " ")).toContain("It is based on <a href=\"https://github.com/nicobailon/pi-cached-compaction\" class=\"underline\">pi-cached-compaction</a> by Nico Bailon.");
  });

  it("gives every measured number with whose measurement it is, and the sessions where Pi's compaction cost less", () => {
    for (const words of [
      "README as released (0.10.9)", "Nico Bailon's runs for pi-cached-compaction (2026-10-21) and are said to be his",
      "Measured by <a href={author}>Nico Bailon</a> for <a href={original}>pi-cached-compaction</a>, which pi-cache-keeper is based on:",
      "2026-10-21, at Anthropic's API prices. Pi's side is the card's estimate.",
      "Measured by <a href={author}>Nico Bailon</a> for pi-cached-compaction on 2026-10-21, with Pi 1.3.0.",
      "the runs have not been made again with it. The two sessions where Pi's compaction cost less are in the table.",
      "In his tests that estimate came out 2–12% high, so the card's saving reads a few points better than the real one.",
      "The dollar figures and shares are from one measured session of the original extension;",
      "const liveTests = `${github}/blob/main/docs/live-tests.md`;", "<a href={liveTests}>Every run and how it was made</a>",
      "What pi-cache-keeper added since the fork has no live runs there yet.",
      // The card's own line, and the six sessions of the README's table, the two Pi's compaction won among them.
      "vs Pi's compaction: 86% less, $0.19 instead of ~$1.4 (it sends ~328k tokens, none from cache)",
      'piCost: "~$1.40", sent: "667k sent", share: "99% cached", cost: "$0.19", less: "cache"',
      'piCost: "$0.00090", sent: "44k sent", share: "99% cached", cost: "$0.00097", less: "pi"',
      'piCost: "$0.00009", sent: "2.2k sent", share: "83% cached", cost: "$0.00035", less: "pi"',
    ]) expect(text, words).toContain(words);
    expect(home.match(/, less: "cache" \}/g)).toHaveLength(4);
    expect(home.match(/, less: "pi" \}/g)).toHaveLength(2);
    // The sample numbers of the first page are gone: no figure of a session nobody measured.
    for (const words of ["904k", "$0.59", "$2.4 ", "75% less"]) expect(text, words).not.toContain(words);
  });

  it("says which picture is measured and which is drawn, and keeps to the public wording: no other e-mail, no local paths, no promises", () => {
    for (const words of [
      "The card is the measured session's, as pi-cached-compaction showed it; pi-cache-keeper keeps the card. The footer line is drawn.",
      "pi · the footer's last line, drawn", "A sample session, shortened.",
      // /cache-keeper's sample is the README's, cut to its start and its last entry.
      "next compaction: from the cache, as far as can be told now;", "This session (its latest 12 entries in the log, at most):",
    ]) expect(text, words).toContain(words);
    for (const words of ["/Users/", "cheapest", "guaranteed", "always cheaper", "referral", "affiliate"]) expect(text.toLowerCase(), words).not.toContain(words.toLowerCase());
    expect(text, "a task number").not.toMatch(/\bT-\d+\b/);
    for (const address of text.match(/[\w.+-]+@[\w-]+\.[\w.]+/g) ?? []) expect(address).toBe("office@providers.dev");
    // Where it is cheaper, the page says where it is not, under the claims and under the numbers.
    expect(text).toContain("On small sessions Pi's own compaction is often cheaper.");
    expect(text).toContain("On small sessions, Pi's is often cheaper.");
  });
});
