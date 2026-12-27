// pi-cache-keeper.providers.dev: the fourth address of the Worker (src/core/pi-cache-keeper-site.ts). Its static page
// and files on the subdomain, nothing else there; anything under /pi-cache-keeper/ on providers.dev sent to it with a
// 301. The routing is the one every product site shares (src/core/product-site.ts).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { movedToPiCacheKeeper, PI_CACHE_KEEPER, PI_CACHE_KEEPER_PAGES, PI_CACHE_KEEPER_SITE } from "../src/core/pi-cache-keeper-site.ts";
import { WORKS_WITH } from "../src/core/pi-cache-keeper-works-with.ts";
import { siteRoute } from "../src/core/product-site.ts";
import type { AssetBinding } from "../src/core/http.ts";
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
    expect(home).toContain('const title = "pi-cache-keeper · Summarize long Pi chats for less";');
    expect(home).toContain('<PiCacheKeeper title={title} description={description} path="/" jsonLd={jsonLd}>');
    expect(missing).toContain("path={null}");
    expect(readdirSync(join(ROOT, "public", "pi-cache-keeper")).sort()).toEqual(["apple-touch-icon.png", "favicon.ico", "favicon.svg", "og.png", "robots.txt", "sitemap.xml"]);
  });

  it("says how to install it and what it needs, and links npm, GitHub and providers.dev", () => {
    for (const words of [
      "pi install npm:pi-cache-keeper", "/reload", "It needs Pi 1.8.0 or newer, and works as soon as it loads.", "Pi 1.8.0 or newer.", "pi update --extensions",
      "https://www.npmjs.com/package/pi-cache-keeper", "https://github.com/ngvoicu/pi-cache-keeper", "https://providers.dev",
    ]) expect(text, words).toContain(words);
    // The install line can be copied at the top and at the end.
    expect(home.match(/data-copy=\{install\}/g)).toHaveLength(2);
  });

  it("opens on what Pi does and what the extension changes, in plain words, on its own", () => {
    for (const words of [
      "<h1>Summarize long Pi chats for less.</h1>",
      "When a Pi chat gets long, Pi replaces older messages with a summary; Pi calls that compaction. On supported providers, pi-cache-keeper can lower the cost of that summary by reusing the conversation your provider has temporarily saved. It gives the summarizer the tool text the model saw during the chat, including long test logs.",
      "This fork also lets you choose how early to summarize and how long to keep the cache warm.",
      '"Pi can summarize long chats for less by reusing the conversation your provider saved. This fork of pi-cached-compaction adds early summaries and optional cache warming during breaks.";',
      "Four things first, each with its condition and where it shows in Pi. Then the rest.", 'marker: "optional, off by default"', "Its condition.",
      '["/#what", "What you get"]', '["/#numbers", "Numbers"]', '["/#works-with", "Works with"]', '["/#added", "What\'s added"]',
      // More tool output, not a better summary: what goes in was counted, the summaries were not compared.
      "Cached compaction uses the text already in the conversation, including the part past Pi's usual 2,000-character cut. That can include failures at the bottom of a log. Through pi-claude-bridge, Claude Code keeps a tool result over about 50 KB as a 2 KB preview, so the summary sees that preview.",
      '<a href="${docs}/reference.md#measured-costs">Nico Bailon\'s tool-output comparison</a>',
      // The cache-read price is the provider's, not a tenth; 99% stays with the run it was recorded in.
      "at its cache-read price", "Read from the cache, at your provider's cache-read price", "99.7% in our 642k run, from 76% in Nico's smaller ones",
    ]) expect(text, words).toContain(words);
    // What you get, in the order given: the four that lead, then the others, named as the package's README names them.
    const list = home.slice(home.indexOf("const lead:"), home.indexOf("const runs:"));
    expect([...list.matchAll(/^\s+(?:\{ )?name: "([^"]+)"/gm)].map((match) => match[1])).toEqual([
      "Keeps the cache warm during breaks", "Less to resend after a break", "Paid requests only on known values", "Compacts at a threshold you set",
      "More of your tool output reaches the summarizer", "A card with the cost of each summary", "Model data from providers.dev", "A countdown in the footer", "Settings per session",
    ]);
    expect(home.indexOf("{lead.map((item) => (")).toBeLessThan(home.indexOf("{rest.map((item) => ("));
    for (const words of [
      "Cheaper, better", "Better summaries", "a tenth", "0.1×", "~99%", "reads every tool result in full", "all the tool output", "all of it, from the cache", "sees all of it",
      "the warm prompt cache", "Make the prompt cache pay off",
    ]) expect([text, source("src", "core", "llms.ts")].join(" "), words).not.toContain(words);
    // Provimux is one link, in the group of what it serves under "Works with". On the page itself it is named only where
    // 0.15.0 pairs with pi-provimux/Provimux for guarded keeper-pin sends and route-split V3 readings. No Provimux
    // commands or unrelated proxy states leak here.
    expect(home.match(/provimux/gi)).toHaveLength(23);
    for (const words of [
      "Through Provimux, paid requests need pi-provimux 105.1.8 or later (<code>provimux:bridge:v5</code>) with Provimux 8.1.25-pmx.4 or later (8.1.39-pmx.1 latest) for guarded <code>keeper-pin</code> sends on Claude Messages, OpenAI Responses, Codex HTTP SSE, native Gemini API-key GenerateContent summaries (Provimux 8.1.33-pmx.1 or later), and OpenRouter API keys (Provimux 8.1.36-pmx.2 or later); until then its routes are left to Pi.",
      '{ name: "Through Provimux", cached: "With pi-provimux 105.1.8 or later (<code>provimux:bridge:v5</code>) and Provimux 8.1.25-pmx.4 or later (8.1.39-pmx.1 latest) for guarded <code>keeper-pin</code> on Claude Messages, OpenAI Responses, Codex HTTP SSE, native Gemini API-key GenerateContent summaries (Provimux 8.1.33-pmx.1+), and OpenRouter API keys (Provimux 8.1.36-pmx.2+); until then Pi\'s own"',
    ]) expect(home, words).toContain(words);
    expect(works.match(/https:\/\/provimux\.providers\.dev\//g)).toHaveLength(1);
    for (const words of ["answered by", "105.0.9", "105.0.13", "105.1.2", "8.1.17-pmx", "provimux:bridge:v4", "/provimux-refresh", "Works well with"]) expect([text, works].join(" "), words).not.toContain(words);
    // The site's footer lists providers.dev's other product, as every product site's footer does, plus the working-day benchmark.
    expect(layout).toContain('<li><a href="https://provimux.providers.dev/">Provimux</a></li>');
    expect(layout).toContain('<li><a href="https://providers.dev/benchmarks/working-day/">Working-day benchmark</a></li>');
    expect(home).toContain('<a href="https://providers.dev/benchmarks/working-day/">the working-day benchmark on providers.dev</a>');
    // GitHub Sponsors is one line in the footer.
    expect(layout).toContain('<li><a href="https://github.com/sponsors/ngvoicu">Sponsor on GitHub</a></li>');
  });

  it("says what a miss does and what the card shows, breaks and budgets as they are", () => {
    for (const words of [
      // The card: a comparison after a cached summary only.
      "A cached summary sends the conversation exactly as it was, plus one instruction, so the provider can read it at its cache-read price instead of the full input price. After a cached summary, the card compares its cost with an estimate for Pi's compaction. If price data is missing, it compares token counts.",
      "Where the cache can't be used for a manual or Pi's own size-triggered summary, Pi uses its usual summarizer. A summary attempted only to beat cache expiry is cancelled if the",
      "pi-cache-keeper sends a refresh or a summary only when every price and limit it needs is published by providers.dev, and checks them again at the moment the request leaves. Otherwise compaction and warming are Pi's own.",
      "When it takes over from this extension, Pi starts its lists of read and modified files over.",
      // A failed check, by what asked for the summary: only a manual or Pi's own size-triggered one goes on, to Pi.
      "what asked for the summary: a manual or Pi's own size-triggered summary goes on to Pi's usual summarizer; a compaction this extension started is cancelled.",
      "One turn can carry the chat past the threshold; the check after that turn can still produce a cached summary.",
      "Some input limits are the largest size tested. Missing figures stay unknown. The lookup sends only the names of the providers you have credentials for, nothing about your sessions.",
      "On direct, supported APIs, the extension checks that the start of the new request matches the previous one, and checks",
      "every price and limit again at the moment it is sent. Through pi-claude-bridge it can't, so it sends nothing there.",
      // A break: what can happen, and when it does not.
      "If Pi stays open and idle on a supported route, and the last answer confirms the cache, automatic compaction can summarize a large chat from the warm cache 20 s before any positive lifetime providers.dev publishes expires. Elsewhere Pi's own compaction runs.",
      "The default minimum is 140,000 tokens.",
      "A smaller chat, one whose cache lifetime is unknown, or a chat whose Pi was closed while you were away can pay to send everything again.",
      "With Pi's automatic compaction on, it checks after a turn and can summarize when the chat reaches 90% of the model's input capacity (the default), or a token cap you set.",
      // Keep-warm: optional, a count set at the start of each idle period; the stop is for new idle refreshes.
      "Shortly before the cache expires, it sends a small refresh, timed by any positive cache lifetime providers.dev publishes for the request (measured, documented or imported).",
      "It works on Anthropic Messages, OpenAI Responses, Azure OpenAI Responses, OpenAI Chat Completions, Mistral, and Google's Gemini API, Vertex AI and Interactions through Pi's own adapter; on direct <code>openai-codex</code>, on Pi's default WebSocket too since 0.18.0, once it has verified the last turn; and through Provimux on pinned routes. <code>pi-claude-bridge</code>, <code>pi-messages</code>, Bedrock, and <code>openai-codex</code> turns it can't verify stay left to Pi's own warmer. Imported lifetimes from <code>models.dev</code> or <code>pi.dev</code> are marked <code>(imported)</code> and kept warm like checked ones while staying out of <code>models.json</code>. At the start of each idle period it counts how many refreshes one cache miss pays for (a miss's cost divided by a refresh's, at providers.dev's prices) and sends at most that many; it also stops once its refreshes have written 10% of the context, or at a miss. A model without every price published gets no refresh.",
      // Settings & model data: 0.15.0 defaults (cacheRetention "short", 7 settings, retired opt-in, route-split readings, direct OpenAI 12h write-cost correction).
      '{ name: "cacheRetention", value: \'"short"\'',
      "Seven settings in all:",
      "<code>compactBeforeExpiryMeasured</code> is retired; unknown keys in <code>settings.json</code> are ignored with a warning and kept in the file.",
      "<strong>Route-split readings.</strong> Provimux models read the gateway's own V3 readings mirror through <code>pi-provimux</code> over <code>provimux:bridge:v5</code>",
      "&lt;agentDir&gt;/tmp/cache-keeper-readings.json",
      "<strong>Direct OpenAI write-cost correction.</strong>",
      'link: { href: `${docs}/keep-warm.md`, label: "Keeping the cache warm" }',
      "stops new idle refreshes in Pi windows that share this agent directory and have loaded the extension. Each window resumes after your next message there.",
      "A request already sent can still cost, and warming during a run goes on.",
    ]) expect(text, words).toContain(words);
    for (const words of [
      "both numbers every time", "runs as before", "No full-price restart", "while a summary still fits", "within the cost of one cache miss", "For as long as you choose",
      "it stops once refreshing has cost as much as one cache miss", "in every Pi window", "in every open Pi window", "byte for byte", "nothing is lost",
      "every time", "about 99%", "When the check fails, a fallback model you selected can try first", "One long turn can still pass the threshold",
      "fallback model", "fallbackCompactionModel", "which model can take over", "a model you can choose for fallback",
    ]) expect(text, words).not.toContain(words);
  });

  it("says which figures are looked up, which clock a countdown runs on, and where cached compaction works", () => {
    for (const words of [
      "For matching models of these logins and providers, the extension looks up available cache lifetimes, input limits and prices",
      "Some input limits are the largest size tested. Missing figures stay unknown.",
      "This list is about model data. Where cached compaction works is another list: <a href=\"#providers\">the providers table</a>.",
      '<th scope="col">Provider</th><th scope="col">Cached compaction</th><th scope="col">Countdown, and its clock</th><th scope="col">Compacting before expiry</th>',
      '{ name: "GPT-5.6, GPT-6 and Daybreak on <code>openai</code>", cached: "Yes", countdown: \'Published lifetime of the tier in force (<code>"short"</code>: 30m; <code>"long"</code>: 12h on GPT-6). Direct API-key replies with OpenAI\\\'s 30m/12h split and served tier get corrected write-cost estimates.\', early: "Yes, on the published lifetime when the last answer used the cache" }',
      '{ name: "Anthropic API", cached: "Yes", countdown: \'5m (1h on <code>"long"</code>)\', early: "Yes, on Pi\'s own adapter, where the cache write matches the lifetime in force" }',
      '{ name: "Claude via pi-claude-bridge", cached: "No, Pi\'s own: the extension can\'t check a request there at the moment it is sent", countdown: "1 hour", early: "Pi\'s own" }',
      `{ name: "OpenRouter", cached: "Yes", countdown: "With a published lifetime from providers.dev", early: "Only where providers.dev publishes a cache-write price and a lifetime, never for Google's models, when the last answer used the cache" }`,
      '{ name: "Azure OpenAI Responses, Mistral, and other Responses / Chat Completions APIs", cached: "Yes"',
      '{ name: "Google (Gemini API, Vertex AI, Interactions)", cached: "Yes"',
      String.raw`{ name: "<code>openai-codex</code> (ChatGPT sign-in)", cached: 'Yes, on Pi\'s default WebSocket since 0.18.0; explicit <code>transport: "sse"</code> works as before. Your turns keep their transport: the summary is one SSE request of its own to <code>chatgpt.com</code> that repeats the last verified turn. Through a proxy or an overridden provider, Pi\'s own', countdown: "With the lifetime providers.dev has for the model", early: "Yes, on the published lifetime after a verified turn that used the cache; otherwise Pi's own" }`,
      '{ name: "Through Provimux", cached: "With pi-provimux 105.1.8 or later (<code>provimux:bridge:v5</code>) and Provimux 8.1.25-pmx.4 or later (8.1.39-pmx.1 latest) for guarded <code>keeper-pin</code> on Claude Messages, OpenAI Responses, Codex HTTP SSE, native Gemini API-key GenerateContent summaries (Provimux 8.1.33-pmx.1+), and OpenRouter API keys (Provimux 8.1.36-pmx.2+); until then Pi\'s own", countdown: "With the lifetime providers.dev has for the entry that answered (from the gateway\'s V3 readings mirror); when the gateway reports <code>adds: null</code>, there is no countdown and no paid action", early: "With pi-provimux 105.1.8 or later and Provimux 8.1.25-pmx.4 or later, on pinned Claude Messages, OpenAI Responses, and Codex HTTP SSE routes; on OpenRouter with Provimux 8.1.36-pmx.2 or later, within the limits of the OpenRouter row" }',
      '{ name: "GPT-5.6 Luna and GPT-6 Luna on opencode-go"',
      '{ name: "Bedrock, <code>pi-messages</code>, and others", cached: "No, Pi\'s usual summarizer runs", countdown: "When lifetime and cache use are known", early: "Pi\'s own" }',
      "Through a gateway, the figures shown for the last answer can differ from the countdown, which follows the configured model.",
    ]) expect(text, words).toContain(words);
    expect(home).not.toContain('{ name: "cacheRetention", value: \'"long"\'');
    for (const words of [
      "The lookup follows the login where its model has a matching entry. For ChatGPT through Pi's OpenAI API route, the extension checks both possible entries.",
      "Through a gateway, the last answer's displayed figures can differ from the countdown.",
    ]) expect(works, words).toContain(words);
    for (const words of ["are those of the access you use", "not as the API", '"Yes, 30 minutes"']) expect([text, works].join(" "), words).not.toContain(words);
    // The "in full" links go to the matching docs page, not to the README's short tables.
    for (const words of [
      "const docs = `${github}/blob/main/docs`;", "<a href={`${docs}/reference.md#commands`}>Every command in full</a>", "<a href={`${docs}/reference.md#settings--retention`}>Every setting in full</a>",
      "<a href={`${docs}/reference.md#providers`}>Each provider in detail</a>",
    ]) expect(text, words).toContain(words);
    for (const words of ["${github}#commands`}", "${github}#settings`}", "${github}#providers`}", "/commands.md", "/settings.md", "/providers.md", "Pi 1.6.0 or newer"]) expect(home, words).not.toContain(words);
  });

  it("lists what it works with from one file, generated from providers.dev's match of Pi's providers", () => {
    // The logins and API keys are made by scripts/pi-cache-keeper-works-with.ts from /api/v1/pi-providers; the logins a
    // gateway serves are written in that script.
    expect(WORKS_WITH.generated).toBe(true);
    expect(WORKS_WITH.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(WORKS_WITH.groups.map((group) => [group.id, group.title, group.footer, group.more, group.link?.href ?? null])).toEqual([
      ["logins", "Subscription logins", "sub", null, null],
      ["api-keys", "API keys", "api", null, "https://github.com/ngvoicu/pi-cache-keeper#provider-support"],
      ["gateway", "Through Provimux", null, null, "https://provimux.providers.dev/"],
    ]);
    const items = (id: string) => WORKS_WITH.groups.find((group) => group.id === id)?.items ?? [];
    for (const name of ["Claude Code", "GitHub Copilot", "OpenAI Codex (ChatGPT plan)"]) expect(items("logins"), name).toContain(name);
    for (const name of ["Anthropic", "OpenAI", "Google", "OpenRouter"]) expect(items("api-keys"), name).toContain(name);
    expect(items("gateway")).toEqual(["Devin", "Antigravity"]);
    for (const group of WORKS_WITH.groups.slice(0, 2)) expect(group.items, group.id).toEqual([...new Set(group.items)].sort((a, b) => a.localeCompare(b, "en")));
    expect(works).toContain("GENERATED by scripts/pi-cache-keeper-works-with.ts");
    expect(works).not.toContain("WRITTEN BY HAND");
    // The page prints the list and names none of it itself, so a generated list needs no change of the page.
    for (const words of [
      'import { WORKS_WITH } from "../../core/pi-cache-keeper-works-with.ts";', '<section id="works-with"', '<h2 id="works-title">Works with</h2>',
      "{WORKS_WITH.groups.map((group) => (", "{!WORKS_WITH.generated && <Fragment>Listed by hand on {WORKS_WITH.asOf}.",
      '<a href="#providers">the providers table</a>',
    ]) expect(text, words).toContain(words);
    expect(home).toContain("{group.items.map((item) => <li>{item}</li>)}");
    for (const item of ["Claude Pro and Max", "ChatGPT and Codex", "GitHub Copilot", "Antigravity", "Devin"]) expect(home, item).not.toContain(item);
  });

  it("credits pi-cached-compaction as the README does, says what was added to it, and what changes when switching", () => {
    for (const words of [
      "https://github.com/nicobailon/pi-cached-compaction", "pi-cache-keeper is based on",
      "released under the MIT licence, starting from its 0.2.0 release.",
      "Compaction from the warm cache, the compaction card, the cache countdown, compacting before the cache expires and the longer cache are his work",
      "This is a separate project; it is not maintained by Nico Bailon.",
      "What it adds to pi-cached-compaction", "From pi-cached-compaction", "Added in pi-cache-keeper",
      // What was his already is not counted as new: automatic compaction near the limit, countdowns without a declared lifetime.
      "Compacting before the cache expires, and automatic compaction near Pi's limit",
      "The cache countdown, also where Pi declares no lifetime: from reported cache writes, OpenAI's minimum and Kimi's defaults",
      "The summary that stops at the first kept message, pi-claude-bridge support and the log",
      "Adds a configurable after-turn threshold (90% by default) and a token cap", "Adds countdowns for further models by looking up lifetimes on providers.dev",
      "Optional cache warming", "A settings menu", "Model data from providers.dev",
      "A footer line that says what it means for cost", "Compacting before expiry, tried again",
      "<a href={`${github}#compared-with-pi-cached-compaction-020`}>the README has the full comparison</a>",
      "<a href={`${original}#readme`}>Watch Nico Bailon's demo in the original README.</a>",
      // What the original does better is said too, and what a user of it has to do.
      "One thing is easier in the original: its <code>cache-flag</code> command",
      "<strong>When switching.</strong> Copy any settings you want from <code>cachedCompaction</code> to <code>cacheKeeper</code>. This fork uses Pi 1.8.0 or newer and displays its own compaction cards. Earlier cards from the original stay in the session file but no longer appear.",
    ]) expect(text, words).toContain(words);
    for (const words of ["Compacting when the context is full", "gives a countdown to models Pi declares no lifetime for", "user-attachments"]) expect(text, words).not.toContain(words);
    expect(layout.replace(/\s+/g, " ")).toContain("It is based on <a href=\"https://github.com/nicobailon/pi-cached-compaction\" class=\"underline\">pi-cached-compaction</a> by Nico Bailon.");
  });

  it("leads with our measured run, and gives Nico Bailon's figures as his: re-priced at API rates, against his estimate", () => {
    for (const words of [
      // The hero: our own run of 0.11.1, one session at list prices, linked to its live test.
      "is our own run of pi-cache-keeper 0.11.1 (docs/reference.md#measured-costs): one 642k-token Opus 5.5 session at",
      "Our run · pi-cache-keeper 0.11.1",
      "<strong>$0.224</strong>{\" \"}<span>to compact a 642k-token session 19 s before the cache expired, against $0.796 for Pi's own compaction</span>",
      "<dt>Pi's own compaction</dt>", "<dt>pi-cache-keeper</dt>", '<span style="width: 28.2%"></span>',
      "One real 642k-token session on Claude Opus 5.5, at Anthropic's list prices. pi-cache-keeper read 99.7% of it from the cache and cost 72% less than Pi's own compaction of the same session.",
      "<strong>84% less</strong> for the next message after an idle hour: $0.53 with the compaction, against $3.21 with plain Pi (its default 5-minute cache; computed from the measured tokens), or $5.14 if you ask for the 1-hour cache (90% less).",
      "<strong>21%</strong> of the tool output reached Pi's summarizer. It wrote \"about 50 failures\"; ours recorded \"438 of 488 pass and 50 fail\".",
      "One session, run on 2026-11-30. On small chats Pi's own compaction is often cheaper. <a href={`${docs}/reference.md#measured-costs`}>Our live test</a>",
      "Our run of pi-cache-keeper 0.11.1, one 642k-token Opus 5.5 session at Anthropic's list prices: $0.224 to compact, 99.7% from the cache, against $0.796 for Pi's own compaction (72% less); $0.53 to compact and send the next message after an idle hour, against $3.21 with plain Pi's default 5-minute cache (computed from the measured tokens; 84% less), or $5.14 if you ask for the 1-hour cache (90% less). The table is Nico Bailon's:",
      "In our 642k session, Pi's summarizer saw 21% of the tool output. In Nico's 11 chats",
      "Our run, with its raw usage: <a href={`${docs}/reference.md#measured-costs`}>Measured by us</a>.",
      // His figures, said to be his.
      "The table's dollar figures are Nico Bailon's, from his runs for pi-cached-compaction",
      "The first row is a reconstruction.", "The $0.19 is the recorded token use at Anthropic API rates. Pi's compaction did not run: the ~$1.40 is his estimate.",
      "In his tests the estimate of the tokens Pi would send came out 2–12% high, so the saving reads a few points better than the real one.",
      "counted over whole chats, recent messages included.", "The tests count what goes in; none compared the summaries.",
      "he ran these for pi-cached-compaction on 2026-10-21, with Pi 1.3.0, and pi-cache-keeper compacts from the cache the way his extension does. The two sessions where Pi's compaction cost less are in the table.",
      // His own pages, at the commit of his release.
      "const nico = `${original}/blob/e1e20de0a7e433070414602f1105cdcac258ef4f`;", "<a href={nicoCosts}>Nico's cost table</a>", "<a href={nicoTests}>Nico's live tests</a>",
      "<th scope=\"col\">pi-cached-compaction (Nico's run)</th>",
      // The card's own line, and the six sessions of his table, the two Pi's compaction won among them.
      // The hero's card is our run, as the extension's describeTrace and comparison print the logged record.
      "compact before expiry: cached, 99% of 642k from cache, 4k out, 35.8s, summary 9569 chars",
      "vs Pi's compaction: 70% less, $0.22 instead of ~$0.75 (it sends ~166k tokens, none from cache)",
      "saved, 642k tokens summarized", "sub, counted at $4/$20<span class=\"t-dim\"> per M</span>",
      'piSent: "~328k sent, estimated", piCost: "~$1.40", sent: "667k sent", share: "99% cached", cost: "$0.19 at API rates", less: "cache"',
      'piCost: "$0.00090", sent: "44k sent", share: "99% cached", cost: "$0.00097", less: "pi"',
      'piCost: "$0.00009", sent: "2.2k sent", share: "83% cached", cost: "$0.00035", less: "pi"',
    ]) expect(text, words).toContain(words);
    // Our figure leads, before Nico's table; the hero card is no longer his run.
    for (const words of ["86% less", "07:42:48", "summary 5791 chars", "drawn from Nico"]) expect(text, words).not.toContain(words);
    expect(home.indexOf("Our run of pi-cache-keeper 0.11.1")).toBeLessThan(home.indexOf("{runs.map((run) => ("));
    expect(home.match(/, less: "cache" \}/g)).toHaveLength(4);
    expect(home.match(/, less: "pi" \}/g)).toHaveLength(2);
    // No figure of a session nobody recorded; no invoice or bill; Nico's $0.19 never called ours or measured by us.
    for (const words of ["904k", "$0.59", "$2.4 ", "75% less", "Measured ·", "one measured session", "compacted for $0.19", "invoice", "our $0.19", "Nico Bailon's run · a reconstruction"]) expect(text, words).not.toContain(words);
  });

  it("says of each picture that it is drawn, and keeps to the public wording: no other e-mail, no local paths, no promises", () => {
    for (const words of [
      // The card was not the one the original displayed: its bridge card compared tokens.
      "This card is drawn from our recorded run on 2026-11-30, with the values its log recorded; the time of day is left out. It compares against Pi's estimate ($0.745); Pi's real compaction of the same session cost $0.796. The footer is drawn for claude-opus-5-5 on the 1 h cache.",
      "A compaction card drawn from our recorded run of 2026-11-30, with the values its log recorded.",
      "<em>pi · drawn from our recorded run</em>",
      "Illustration using a 40 KB text log", "What each compaction sends · an illustration", "Example footer with illustrative prices",
      "pi · the footer's last line, drawn examples", "A sample session, shortened.",
      // /cache-keeper's sample is the docs', cut to its start and its last entry.
      "next compaction: from the cache, as far as can be told now;", "This session (its latest 12 entries in the log, at most):",
    ]) expect(text, words).toContain(words);
    for (const words of ["as pi-cached-compaction showed it", "The card is the measured session's"]) expect(text, words).not.toContain(words);
    for (const words of ["/Users/", "cheapest", "guaranteed", "always cheaper", "referral", "affiliate"]) expect(text.toLowerCase(), words).not.toContain(words.toLowerCase());
    expect(text, "a task number").not.toMatch(/\bT-\d+\b/);
    for (const address of text.match(/[\w.+-]+@[\w-]+\.[\w.]+/g) ?? []) expect(address).toBe("office@providers.dev");
    // Where it is cheaper, the page says where it is not, under the claims and under the numbers.
    expect(text).toContain("On small chats, and on chats that mostly read big files, Pi's own compaction is often cheaper: it has little to send.");
    expect(text).toContain("On small sessions, Pi's is often cheaper.");
  });
});
