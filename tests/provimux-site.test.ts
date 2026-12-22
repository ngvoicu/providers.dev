// provimux.providers.dev: the third address of the Worker (src/core/provimux-site.ts). Its static pages and files on
// the subdomain, nothing else there; providers.dev's /support/ and anything under /provimux/ sent to it with a 301.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { movedToProvimux, PROVIMUX_PAGES, PROVIMUX_SITE, provimuxRoute } from "../src/core/provimux-site.ts";
import type { AssetBinding } from "../src/core/http.ts";
import { siteWorker } from "../worker/app.ts";

/** The Worker with no dataset at all: a request that read it would fail. */
const worker = siteWorker(() => { throw new Error("No dataset in a product site's test."); });
import { ROOT, tempDataDir } from "./helpers.ts";

/** A build with the subdomain's files only: no snapshot, so a request that read the dataset would fail. */
function assets() {
  const dist = tempDataDir();
  const files: Record<string, string> = {
    "provimux/index.html": "<h1>Provimux home</h1>",
    "provimux/support/index.html": "<h1>Provimux support</h1>",
    "provimux/not-found/index.html": "<h1>Nothing at this address</h1>",
    "provimux/media/console-models-light.webp": "webp",
    "provimux/robots.txt": "User-agent: *",
    "provimux/sitemap.xml": "<urlset/>",
    "provimux/favicon.svg": "<svg/>",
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

describe("provimux.providers.dev on the Worker", () => {
  it("serves its two pages and its files at the subdomain's root, from the build's provimux folder", async () => {
    const { binding, reads } = assets();
    for (const [path, body] of [["/", "Provimux home"], ["/support/", "Provimux support"]] as const) {
      const response = await get(binding, `https://provimux.providers.dev${path}`);
      expect([path, response.status]).toEqual([path, 200]);
      expect(await response.text()).toContain(body);
    }
    for (const path of ["/media/console-models-light.webp", "/robots.txt", "/sitemap.xml", "/favicon.svg", "/_astro/site.css"]) {
      expect([path, (await get(binding, `https://provimux.providers.dev${path}`)).status]).toEqual([path, 200]);
    }
    // Every file but Astro's shared stylesheets is the subdomain's own; the dataset is never read.
    expect(reads).toEqual(["/provimux/", "/provimux/support/", "/provimux/media/console-models-light.webp", "/provimux/robots.txt", "/provimux/sitemap.xml", "/provimux/favicon.svg", "/_astro/site.css"]);
  });

  it("answers anything else there with its own page and status 404: no API, no providers.dev page, no build folder by name", async () => {
    const { binding, reads } = assets();
    for (const path of ["/api/v1/meta", "/api.json", "/docs/methodology/", "/providers/", "/provimux/", "/provimux/support/", "/not-found/", "/index.html", "/support/index.html", "/site-shell/", "/media/missing.webp", "/media/", "/support/plans/"]) {
      const response = await get(binding, `https://provimux.providers.dev${path}`);
      expect([path, response.status, response.headers.get("Content-Type"), response.headers.get("Cache-Control")]).toEqual([path, 404, "text/html; charset=utf-8", "no-store"]);
      expect(await response.text(), path).toContain("Nothing at this address");
    }
    expect(reads.some((path) => path.startsWith("/snapshots/") || path === "/current.json" || path.startsWith("/site-shell"))).toBe(false);
    const head = await get(binding, "https://provimux.providers.dev/nothing", { method: "HEAD" });
    expect([head.status, await head.text()]).toEqual([404, ""]);
  });

  it("adds the slash to a page's address and keeps the query, answers GET and HEAD only, and sends plain http at the edge to https", async () => {
    const { binding } = assets();
    const slash = await get(binding, "https://provimux.providers.dev/support?from=readme");
    expect([slash.status, slash.headers.get("Location")]).toEqual([301, "https://provimux.providers.dev/support/?from=readme"]);
    expect((await get(binding, "https://provimux.providers.dev/", { method: "POST" })).status).toBe(405);
    expect((await get(binding, "https://provimux.providers.dev/support/", { method: "HEAD" })).status).toBe(200);
    for (const path of ["/", "/support/", "/media/console-models-light.webp?x=1"]) {
      const edge = await get(binding, `http://provimux.providers.dev${path}`, { headers: { "X-Forwarded-Proto": "http" } });
      expect([path, edge.status, edge.headers.get("Location")]).toEqual([path, 301, `https://provimux.providers.dev${path}`]);
    }
    // wrangler dev sees the host over plain http with no edge header: served as it comes.
    expect((await get(binding, "http://provimux.providers.dev/")).status).toBe(200);
    expect((await get(binding, "https://provimux.providers.dev/", { headers: { "X-Forwarded-Proto": "https" } })).status).toBe(200);
  });

  it("routes a path by the rules of src/core/provimux-site.ts", () => {
    expect(PROVIMUX_PAGES).toEqual(["/", "/support/"]);
    expect(provimuxRoute("/")).toEqual({ asset: "/provimux/", status: 200 });
    expect(provimuxRoute("/support")).toEqual({ redirect: "/support/" });
    expect(provimuxRoute("/og.png")).toEqual({ asset: "/provimux/og.png", status: 200 });
    for (const path of ["/support/index.html", "/media/", "/media/../og.png", "/support/plans", "//evil.example/x.png"]) expect(provimuxRoute(path), path).toEqual({ asset: "/provimux/not-found/", status: 404 });
  });
});

describe("providers.dev sends what moved to provimux.providers.dev with a 301, before reading anything", () => {
  it("sends the support page, at both of its old addresses, to https://provimux.providers.dev/support/ with the query", async () => {
    const { binding, reads } = assets();
    for (const [path, location] of [
      ["/support/", "https://provimux.providers.dev/support/"],
      ["/support", "https://provimux.providers.dev/support/"],
      ["/docs/support/", "https://provimux.providers.dev/support/"],
      ["/docs/support", "https://provimux.providers.dev/support/"],
      ["/support/?utm=sponsors", "https://provimux.providers.dev/support/?utm=sponsors"],
    ] as const) {
      for (const origin of ["https://providers.dev", "http://localhost:18791"]) {
        const response = await get(binding, `${origin}${path}`, origin.startsWith("https") ? { headers: { "X-Forwarded-Proto": "https" } } : {});
        expect([origin, path, response.status, response.headers.get("Location")]).toEqual([origin, path, 301, location]);
      }
    }
    expect(reads).toEqual([]);
  });

  it("sends anything under /provimux/ to the same path on the subdomain, so the build is never a stray page of providers.dev", async () => {
    const { binding, reads } = assets();
    for (const [path, location] of [
      ["/provimux", "https://provimux.providers.dev/"],
      ["/provimux/", "https://provimux.providers.dev/"],
      ["/provimux/support/", "https://provimux.providers.dev/support/"],
      ["/provimux/not-found/", "https://provimux.providers.dev/not-found/"],
      ["/provimux/media/console-models-light.webp", "https://provimux.providers.dev/media/console-models-light.webp"],
    ] as const) {
      const response = await get(binding, `https://providers.dev${path}`);
      expect([path, response.status, response.headers.get("Location")]).toEqual([path, 301, location]);
    }
    expect(reads).toEqual([]);
  });

  it("leaves every other address alone", () => {
    for (const path of ["/", "/supported/", "/support/plans/", "/docs/supports/", "/provimuxx/", "/docs/methodology/", "/api/v1/docs/support"]) {
      expect(movedToProvimux(new URL(`https://providers.dev${path}`)), path).toBeNull();
    }
    // A path that looks like another host stays a path on the subdomain.
    expect(movedToProvimux(new URL("https://providers.dev/provimux//evil.example/x"))).toBe("https://provimux.providers.dev//evil.example/x");
  });

  it("has the subdomain as a custom domain of the Worker, beside the apex, www, pi-cache-keeper's and Team vs Solo's", () => {
    const config = readFileSync(join(ROOT, "wrangler.jsonc"), "utf8");
    const patterns = [...config.matchAll(/\{ "pattern": "([^"]+)", "custom_domain": true \}/g)].map((match) => match[1]);
    expect(patterns).toEqual(["providers.dev", "www.providers.dev", "provimux.providers.dev", "pi-cache-keeper.providers.dev", "teamvssolo.providers.dev"]);
  });
});

describe("Provimux's pages", () => {
  const source = (...path: string[]) => readFileSync(join(ROOT, ...path), "utf8");
  const home = source("src", "pages", "provimux", "index.astro");
  const layout = source("src", "layouts", "Provimux.astro");
  const support = source("src", "pages", "provimux", "support", "index.astro");
  const body = source("src", "components", "provimux", "SupportBody.astro");
  const text = [home, layout, support, body, source("src", "pages", "provimux", "not-found", "index.astro")].join("\n").replace(/\s+/g, " ");

  it("lists its two pages in the sitemap and robots.txt at the subdomain's address, with canonical addresses there", () => {
    const sitemap = source("public", "provimux", "sitemap.xml");
    expect([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1])).toEqual(PROVIMUX_PAGES.map((path) => `${PROVIMUX_SITE}${path}`));
    expect(source("public", "provimux", "robots.txt")).toContain("Sitemap: https://provimux.providers.dev/sitemap.xml");
    expect(layout).toContain("const canonical = path === null ? null : new URL(path, PROVIMUX_SITE).toString();");
    expect(layout).toContain('<link rel="canonical" href={canonical} />');
    expect(layout).toContain('<meta name="robots" content="noindex" />');
    expect(home).toContain('const title = "Provimux · One key for every AI account";');
    expect(home).toContain('<Provimux title={title} description={description} path="/" jsonLd={jsonLd}>');
    expect(support).toContain('const title = "Support · Provimux";');
    expect(support).toContain('<Provimux title={title} description={SUPPORT.description} path="/support/" jsonLd={jsonLd}>');
  });

  it("shows the console with example data, in both themes and two sizes", () => {
    const media = readdirSync(join(ROOT, "public", "provimux", "media")).sort();
    expect(media).toEqual(["accounts", "models", "only-virtual-models-narrow", "only-virtual-models-wide", "savings-narrow", "savings-wide", "virtual-model-narrow", "virtual-model-wide"].flatMap((page) => ["dark", "light"].flatMap((scheme) => [`console-${page}-${scheme}-2x.webp`, `console-${page}-${scheme}.webp`])).sort());
    expect(home.match(/Example data\./g)).toHaveLength(5);
    expect(home).toContain("alex@example.com");
  });

  it("says how to install it, and names pi-provimux with its install line, npm page and repository", () => {
    for (const words of [
      "brew install ngvoicu/tap/provimux", "brew services start provimux", "ghcr.io/ngvoicu/provimux",
      "pi install npm:pi-provimux", "https://www.npmjs.com/package/pi-provimux", "https://github.com/ngvoicu/pi-provimux",
      "It needs Pi 1.8.0 or newer.", "This needs Provimux 8.1.1-pmx.1 or newer.",
      "https://github.com/ngvoicu/provimux", "https://providers.dev", 'href="/support/"',
    ]) expect(text, words).toContain(words);
  });

  it("describes account attribution via Protocol 3 receipts and graceful restarts", () => {
    for (const words of [
      "<code>X-Provimux-Protocol: 3</code>", "<code>X-Provimux-Request-Id</code>", "<code>provimux.answered_attempt</code>",
      "<code>models.answered-by: false</code> turns it off", "Nothing is sent in Home mode.",
      "<code>server.restart-drain-seconds</code> (0 to 30)", "for up to 25 seconds", "The Homebrew service allows 40 seconds to stop",
      "<code>stop_grace_period: 40s</code>",
    ]) expect(text, words).toContain(words);
  });

  it("says what v8.1.7-pmx.4 and provimux-ui v1.29.2-pmx.7 added, each where it belongs", () => {
    for (const words of [
      // Restarts: conversations keep their account.
      "A restart lets the answers being written finish, and conversations keep their account.",
      "After a restart or an upgrade, a conversation goes back to the account it was on, so the provider reads its prompt cache instead of writing it again.",
      "On whenever session affinity is on (<code>routing.session-affinity: true</code>)",
      // Cache: the second try on an overloaded provider, and sending a conversation back.
      "Provimux waits about a second and tries the same account once more; only if that fails too does the request move down the list.",
      "<code>routing.retry.same-account-retry: false</code> turns it off.",
      "A client can also see which account its conversation is bound to and release it, so that its next message goes to the first free account;",
      // The console's Restarts page, in the comparison and in the console's list.
      "Provimux's own pages Accounts, Models, Savings and Restarts.",
      "<li><strong>Restarts.</strong> What a stop, a restart or an upgrade does to the answers in flight and the conversations under way",
    ]) expect(text, words).toContain(words);
    // The section's pictures stay the released console's, with example data: no screen of the Restarts page.
    expect(home).not.toContain("console-restarts");
  });

  it("describes Protocol 3 entry receipts, keeper-pin, gateway V3 mirror, Ultra discovery, offline api_key_hosts, and automatic return", () => {
    for (const words of [
      // Clarity: Protocol 3 receipt on each answer, offline-pinned V3 api_key_hosts, gateway V3 readings mirror, Ultra discovery, keeper-pin.
      "When Provimux can map the request it sent, a negotiated <code>X-Provimux-Protocol: 3</code> answer pairs <code>X-Provimux-Request-Id</code> with a terminal <code>provimux.answered_attempt</code> receipt whose <code>entry</code> names the providers.dev entry of the model its account received, for example <code>anthropic/claude-opus-5-5</code>, so your tools can know the price and the cache lifetime of what really answered.",
      "host-to-provider attribution is generated offline from pinned providers.dev v3 <code>api_key_hosts</code> metadata (nine exact ASCII hosts across eight providers, including <code>api.together.ai</code> and <code>api.together.xyz</code>, rejecting non-ASCII hostnames).",
      "where it cannot map the request, the answer names its account and no entry.",
      "never guesses from the name you called",
      "<code>GET /v1/models</code> with header <code>X-Provimux-Protocol: 3</code> returns <code>gateway_protocol: 3</code>, gateway and per-account <code>keeper_pin</code> formats, and, per model and account under <code>accounts[].forecast</code>",
      "authenticated read-only mirror (<code>/v1/provimux/readings/v3/meta</code> and <code>/v1/provimux/readings/v3/readings/:provider</code>)",
      "discovers Google AI Ultra models such as <code>gemini-helium</code> from the held <code>google-ai-ultra</code> V3 plan",
      "<code>POST /v1/provimux/keeper/messages</code> and <code>POST /v1/provimux/keeper/responses</code> pin requests via <code>X-Provimux-Keeper-Pin</code>",
      "OpenRouter's public model list is no longer downloaded.",
      "A client that does not ask gets the list as before;",
      "<code>models.published-lists: false</code> stops it contacting providers.dev at all.",
      // Cache: back by itself, off until set, and the console's card.
      "A conversation that fell back can go back by itself: set <code>routing.session-affinity-return.cold-after</code>",
      "within that time it never moves a conversation, and it sends nothing to any provider. Off until set;",
      "<li><strong>Back to the first account.</strong> A card on the Routing page, under Session affinity",
      "It needs Provimux <span class=\"whitespace-nowrap\">8.1.7-pmx.5</span> or newer.",
      "<code>v8.1.7-pmx.5</code> is CLIProxyAPI 8.1.7 with Provimux build 5.",
    ]) expect(text, words).toContain(words);
    for (const retired of ["?include=accounts", "?include=figures", "X-Provimux-Entry", "downloads OpenRouter's public model list"]) {
      expect(home, retired).not.toContain(retired);
    }
    // What is not released: nothing in Provimux's rows counts a cache down or keeps it warm by these figures.
    const rows = home.slice(home.indexOf("const groups"), home.indexOf("/** The console screenshots")).toLowerCase();
    for (const words of ["countdown", "keep warm", "keeps warm", "warm", "expires"]) expect(rows, words).not.toContain(words);
    expect(home).not.toContain("v8.1.2-pmx.1");
  });

  it("says what pi-provimux 105.0.9 and pi-cache-keeper 0.10.9 add: /provimux-route, and the figures of what answered handed on and shown", () => {
    for (const words of [
      "in Pi, pi-provimux's <code>/provimux-route</code> does this and says what the move may cost first.",
      "<code>/provimux-route</code> shows which of your accounts this conversation is on",
      "<code>/provimux-route release</code> moves the conversation back: it first says what the move may cost",
      "with session affinity on.</li>",
      "<strong>The price, cache lifetimes and guarded pins of what really answered, for pi-cache-keeper:</strong>",
      "pi-cache-keeper (0.15.0 or newer) pairs with pi-provimux (105.1.8 or newer) over <code>provimux:bridge:v5</code>",
      "an answer with no entry has none, never a guess.",
      "saves them for the next Pi start and reports what changed without mutating the running session's models.",
      "which one answered, and the price and cache lifetimes of what answered.",
      "After a fallback, pi-cache-keeper can show the answering service's published cache lifetimes and price in its footer.",
      "pi's /model list with pi-provimux 105.0.9",
    ]) expect(text, words).toContain(words);
  });

  it("says what pi-provimux 105.0.8 and pi-cache-keeper 0.10.8 show: the pause in the footer, commands that say what they did, what answered by name", () => {
    for (const words of [
      "<code>/pause</code> holds each new request Pi sends, in every Pi window with pi-provimux, until <code>/continue</code>, and the footer says <code>paused · /continue</code> meanwhile.",
      "<code>/fast</code> and <code>/ultrafast</code> turn a faster service tier on or off", "and say what they turned on or off and which tier they ask for.",
      "<code>/provimux-refresh</code> fetches the live model list, Protocol 3 accounts and the gateway's <code>providers.dev</code> v3 readings", "https://github.com/ngvoicu/pi-provimux#slash-commands--ui-footers",
      "such as <code>⚠ answered by anthropic (API key)</code>",
    ]) expect(text, words).toContain(words);
    expect(text).not.toContain("answered by an API key");
  });

  it("does not help to move from CLIProxyAPI or run the two side by side, and keeps the comparison and the credit", () => {
    for (const words of [
      "An existing CLIProxyAPI setup works as it is", "works as it is", "in its place", "Coming from CLIProxyAPI", "brew services stop cliproxyapi",
      "cliproxyapi.conf", "docker-compose.yml", "with only the image name changed", "with CLIProxyAPI's paths",
    ]) expect(text, words).not.toContain(words);
    for (const words of [
      'Open source (MIT) · built on <a href={cliproxyapi}>CLIProxyAPI</a>', "What Provimux adds to CLIProxyAPI",
      "It reads the same <code>config.yaml</code>, auth folder (<code>~/.cli-proxy-api</code>) and port (8317).",
      'aria-label="What CLIProxyAPI does, and what Provimux does instead"', "Everything else is CLIProxyAPI's.", "Built on CLIProxyAPI",
      "<code>ghcr.io/ngvoicu/provimux</code>, linux/amd64 and linux/arm64.",
    ]) expect(text, words).toContain(words);
  });

  it("keeps to Provimux's public wording: CLIProxyAPI in full, no promises about logins, no other e-mail, no local paths", () => {
    // "CPA" only inside a header name such as X-CPA-AUTH-KIND.
    expect(text.replace(/X-CPA-[A-Z-]+/g, "")).not.toMatch(/\bCPA\b/);
    for (const words of ["compliant", "ToS-safe", "won't get you banned", "cheapest", "save 83", "works with Claude Code", "local endpoint", "partner of", "referral", "affiliate link", "/Users/", "security boundary", "access control"]) {
      expect(text.toLowerCase(), words).not.toContain(words.toLowerCase());
    }
    // office@providers.dev, and the screenshots' made-up accounts at example.com.
    for (const address of text.match(/[\w.+-]+@[\w-]+\.[\w.]+/g)!) expect(address).toMatch(/^(office@providers\.dev|[a-z]+@example\.com)$/);
    expect(layout).toContain("It is not affiliated with or endorsed by Anthropic or OpenAI.");
  });

  it("leads with API keys: the tagline, then one endpoint for every key and what it brings, and one sentence on subscription logins", () => {
    const flat = home.replace(/\s+/g, " ");
    const pitch = "One self-hosted, OpenAI-compatible endpoint for your AI API keys, with fallbacks, prompt caching, and cost estimates by model and client key.";
    expect(home).toContain("<h1>One key for every AI account.</h1>");
    expect(home).toContain(`  "${pitch}";`);
    expect(flat).toContain(`<p class="pmx-lead"> ${pitch} </p>`);
    expect(body.replace(/\s+/g, " ")).toContain("one OpenAI-compatible endpoint for your AI API keys, a client key per person, with fallbacks, prompt caching, and cost estimates by model and client key.");
    expect([home, body].join(" ")).not.toContain("open to everyone");
    // What you get, in the order the page then tells it: the endpoint, fallbacks, the cache, the cost, the models, a key per person.
    expect(flat).toContain('<h2 id="get-title">What you get with your API keys</h2>');
    expect([...home.matchAll(/^ {4}label: "([^"]+)",$/gm)].map((match) => match[1])).toEqual(["One endpoint", "Fallbacks", "Prompt cache", "Cost", "Models", "Team"]);
    expect([...home.matchAll(/^ {2}<section id="([^"]+)"/gm)].map((match) => match[1])).toEqual(["get", "install", "virtual-models", "savings", "only-virtual-models", "console", "adds", "pi", "cache-keeper", "support", "built-on"]);
    for (const [, href] of home.matchAll(/^ {4}href: "#([^"]+)",$/gm)) expect(home, href).toMatch(new RegExp(`id="${href}"|id: "${href}"`));
    for (const words of [
      "<h3 id=\"your-accounts\">Your API keys</h3>", "<topic>Model lists for API keys", "<code>fixed-models: true</code> keeps a key to its rows.",
      "X-CPA-AUTH-KIND: <span class=\"pmx-t-api\">apikey</span>", "answered: <span class=\"pmx-t-api\">OpenRouter api</span>",
      "<code>Claude Opus 5.5 · Anthropic api, fallback OpenRouter api</code>",
    ]) expect(flat.replace('topic: "Model lists', "<topic>Model lists"), words).toContain(words);
    // A subscription login: the owner's one sentence, where keys are added, linked to the README's section. Elsewhere only the pictures' alt texts, which say what the pictures show.
    expect(flat).toContain("Provimux can also use a <a href={`${github}#subscription-logins`}>subscription login</a> you own; whether a provider allows that is set by its terms, and you are responsible for following them.");
    const shown = home.split("\n").filter((line) => !/^\s*(\/\/|\/?\*|alt: "|const (accounts|models) = shot\()/.test(line)).join("\n");
    // Twice in that one sentence: its words, and the address of its link.
    expect(shown.match(/subscription/gi)).toHaveLength(2);
    for (const words of ["Devin", "oauth", " sub\"", " sub<", "your subscriptions"]) expect(shown, words).not.toContain(words);
    // The layout's one is the social image's alt text; the support text has none.
    expect(layout.match(/subscription/gi)).toHaveLength(1);
    expect(body).not.toMatch(/subscription/i);
    expect(body).toContain("Team support covers API keys and cloud accounts billed to the company.");
    // Not released, so not said: a budget or a limit per key or person, routing by price.
    for (const words of ["budget", "spend limit", "cheapest key", "routes by price"]) expect([shown, layout, body].join("\n").toLowerCase(), words).not.toContain(words);
    expect(flat).toContain("nothing is chosen by price or speed.");
  });

  it("states the released behaviour and the measured numbers a website review of 2026-12-01 found wrong", () => {
    const flat = home.replace(/\s+/g, " ");
    // pi-provimux 105.1.8: every limit/price comes from the gateway's providers.dev v3 readings mirror, never models.dev.
    expect(home.split("\n").filter((line) => !/^\s*\/\//.test(line)).join("\n")).not.toContain("models.dev");
    expect(flat).toContain('serves its held <a href="https://providers.dev">providers.dev</a> v3 readings over <code>/v1/provimux/readings/v3/*</code>;');
    expect(flat).toContain("On plain CLIProxyAPI (or older Provimux) there is no Protocol 3 negotiation: limits and prices register as 0 (unknown), Provimux-only footers stay quiet, and <code>/provimux-route</code> is unavailable.");
    expect(flat).toContain('Every limit, service tier, cache lifetime, native request format and price Pi counts with comes strictly from your gateway\'s authenticated v3 readings mirror (<code>/v1/provimux/readings/v3/meta</code> and <code>/v1/provimux/readings/v3/readings/{"{provider}"}</code>)');
    expect(flat).toContain("https://github.com/ngvoicu/pi-provimux#how-providersdev-apiv3-readings--pricing-work");
    for (const stale of ["works the same with plain CLIProxyAPI", "from the figures Provimux gives", "the server's prices and cache lifetimes", "pi-provimux#prices-in-pi-from-providersdev", "pi-provimux#commands", "Pi 1.6.0 or newer", "/api/v2/readings/", "apiv2-readings", "provimux:bridge:v3", "provimux:bridge:v4", "v2 readings", "0.13.0", "8.1.17-pmx.2"]) {
      expect(flat, stale).not.toContain(stale);
    }
    // v8.1.8-pmx.2: an OpenAI API key carries the client's identity, not Codex's, unless its own entry opts in.
    expect(flat).not.toContain("same client version");
    for (const words of [
      "except where a row above says otherwise and on OpenAI API keys, below. The version a request names is CLIProxyAPI's, never Provimux's.",
      "<strong>An OpenAI API key is not sent as Codex.</strong> Since <span class=\"whitespace-nowrap\">8.1.8-pmx.2</span>, a request on an OpenAI API key carries your client's own <code>User-Agent</code> and <code>Originator</code>, or the gateway's own <code>User-Agent</code> (<code>CLIProxyAPI/&lt;version&gt;</code>) and no <code>Originator</code> when your client sent none.",
      "A key whose own entry says <code>disable-codex-cloaking: false</code> is still sent as Codex, and so are Codex logins.",
      "Known limit: <code>/v1/alpha/search</code> on such a key still sends Codex's <code>Originator</code>.",
    ]) expect(flat, words).toContain(words);
    // pi-cache-keeper: its one measured session, as its docs/reference.md#measured-costs states it, and no figure for every chat.
    for (const words of ["about 99%", "sees all the tool output", "stops once refreshing has cost as much as one cache miss"]) expect(flat, words).not.toContain(words);
    for (const words of [
      "In our one measured session (642k tokens on Claude Opus 5.5, pi-cache-keeper 0.11.1, at Anthropic's list prices) the summary read 99.7% of its prompt from the cache and cost $0.224, against $0.796 for Pi's own compaction: 72% less.",
      "Pi's own compaction showed its summarizer 21% of that output. One session, not a figure for every chat.",
      "That is an estimate, not a spending cap: a refresh the provider does not serve from the cache costs a full write, and can take the total past it (the docs' example spends $2.43 against $2.07). Off until you set it.",
    ]) expect(flat, words).toContain(words);
    // The link preview says what "Your API keys" and "For a team" say, and its source is in the repository.
    expect(layout).not.toContain("everyone you choose");
    const card = source("scripts", "provimux-og-card.html");
    const words = "Your API keys behind one self-hosted endpoint, a client key per person. For a team, credentials billed to the company; a subscription login only as its provider's terms allow.";
    expect(card.replace(/&nbsp;/g, " ")).toContain(`<p>${words}</p>`);
    expect(layout).toContain(`<meta property="og:image:alt" content="Provimux by providers.dev: One key for every AI account. ${words}" />`);
  });

  it("links what the owner offers teams on the first screen, and GitHub Sponsors by the support plans, one line each", () => {
    const flat = home.replace(/\s+/g, " ");
    const hero = flat.slice(flat.indexOf('<section class="pmx-hero">'), flat.indexOf('<section id="get"'));
    expect(hero).toContain('<p class="hint pmx-offer">From Gabriel Voicu, who maintains Provimux: <a href={TEAM_OFFER.href}>{TEAM_OFFER.label}</a>.</p>');
    const support = flat.slice(flat.indexOf('<section id="support"'), flat.indexOf('<section id="built-on"'));
    expect(support).toContain('<p class="hint pmx-sponsor">To fund the open-source work without a plan, sponsor it on <a href={SPONSORS}>GitHub Sponsors</a>.</p>');
    // One address and one label for the offer, and one address for Sponsors, in src/core/owner.ts; each once on the page.
    expect(home).toContain('import { SPONSORS, TEAM_OFFER } from "../../core/owner.ts";');
    expect(source("src", "core", "owner.ts")).toContain('export const TEAM_OFFER = { href: "https://ngvoicu.dev/consulting/", label: "Setup and workshops for teams" } as const;');
    expect(source("src", "core", "owner.ts")).toContain('export const SPONSORS = "https://github.com/sponsors/ngvoicu";');
    expect(flat.match(/\{TEAM_OFFER\.href\}/g)).toHaveLength(1);
    expect(flat.match(/\{SPONSORS\}/g)).toHaveLength(1);
    // The page writes no offer of its own beside TEAM_OFFER: the footer's link is the layout's.
    expect(home).not.toContain("ngvoicu.dev/consulting");
    expect(home).not.toMatch(/cost audit/i);
    // The support text names the same offer, in one line, at the same address.
    expect(body.replace(/\s+/g, " ")).toContain("Setup and workshops for teams, with or without Provimux: <a href={TEAM_OFFER.href}>ngvoicu.dev/consulting</a>.");
    expect(body).not.toMatch(/cost audit|llm-cost-audit/i);
    expect(layout).toContain('<li><a href="https://github.com/sponsors/ngvoicu">Sponsor on GitHub</a></li>');
    expect(layout).toContain('<li><a href="https://providers.dev/benchmarks/working-day/">Working-day benchmark</a></li>');
    expect(home).toContain('<a href="https://providers.dev/benchmarks/working-day/">the working-day benchmark on providers.dev</a>');
  });

  it("promises what the product does: estimates, a cache the provider keeps, a refresh, and a management key before the first sign-in", () => {
    const flat = home.replace(/\s+/g, " ");
    const shown = home.split("\n").filter((line) => !/^\s*(\/\/|\/?\*)/.test(line)).join("\n").replace(/\s+/g, " ");
    // No bill per answer, no prompt paid for once, no model the day it is listed.
    for (const words of ["cost of every answer", "paid for once", "You pay for a prompt once", "the day the service", "appear by themselves", "what your keys cost", "what it cost", "a prompt cache that keeps being read", "Every answer names", "every response names", "each answer names", "names the key", "names its key"]) {
      expect([shown, body].join(" "), words).not.toContain(words);
    }
    // "every answer" is said once, of CLIProxyAPI: what a stop cuts.
    expect(shown.match(/every answer/gi)).toEqual(["every answer"]);
    expect(shown).toContain("a stop or restart cuts every answer still being written.");
    expect(body).not.toMatch(/every answer/i);
    for (const words of [
      'title: "Reuse a cached prompt while the provider keeps it."', 'promise: "Reuse a cached prompt while the provider keeps it."',
      'title: "Cost estimates by model and client key."',
      "Provimux identifies the answering account and, when it can map the upstream request, the model it sent;",
      "OpenRouter and other OpenAI-compatible entries can discover new models on refresh. Claude, OpenAI, xAI, Meta and Gemini keys with configured model rows can do this too. Vertex and Interactions keys are excluded.",
      "It is not a bill: two keys at one provider share a total, and a model without a price is counted and left out of the amounts.",
      "<span>After a fallback, pi-cache-keeper can show the answering service's published cache lifetimes and price in its footer.</span>",
    ]) expect(flat, words).toContain(words);
    expect(flat.split("can discover new models on refresh.")).toHaveLength(3);
    // The install, in order, as the README's quick start: the command, the management key and at least one client key (a fresh
    // install's config has neither), the start with the /v1/models request that proves the client key works, and the sign-in,
    // local by default.
    const steps = flat.slice(flat.indexOf('<ol class="pmx-steps">'), flat.indexOf("</ol>", flat.indexOf('<ol class="pmx-steps">')));
    const at = [
      "<pre><code>brew install ngvoicu/tap/provimux</code></pre>",
      "Open <code>$(brew --prefix)/etc/provimux.conf</code> and set <code>management.secret-key</code> to a secret you choose.",
      "add at least one client key of your own under <code>access.api-keys</code>",
      "<pre><code>{installKeys}</code></pre>",
      "<pre><code>{installCheck}</code></pre>",
      "means the gateway accepts your client key",
      "sign in with your management key. The console is local by default: from another machine the page opens, but the sign-in is refused until you set <code>management.allow-remote: true</code>",
    ].map((words) => steps.indexOf(words));
    expect(at.every((index) => index >= 0), String(at)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(home).toContain('const installCheck = `brew services start provimux\ncurl -fsS http://127.0.0.1:8317/v1/models -H "Authorization: Bearer a-long-random-key-of-your-own"`;');
    expect(home).toContain('  api-keys: ["a-long-random-key-of-your-own"]`;');
    // Claims kept to the code: "Working" is no recorded cooldown, the updater checks GitHub's SHA-256, the shipped price table
    // is empty, and support is GitHub issues (the repository has no Discussions).
    for (const words of ["whether it works now", "matches the release's <code>checksums.txt</code>.", "Provimux's own table for models it lacks;", "discussions", "from another machine, use the server's address"]) {
      expect([shown, body].join(" "), words).not.toContain(words);
    }
  });

  it("uses the virtual-models terminology across Provimux's pages, layout, stylesheet and media names (T1–T4)", () => {
    const retired: readonly [string, RegExp][] = [
      ["T1", /only-my-names|only_my_names|onlymynames|\/provimux\/names\b|provimuxNames\b/i],
      ["T2", /\b(my|your) names?\b|\bnames? you (made|chose)\b|\bnames? its owner set\b|\bnames? of your own\b|\bonly (my|the) names\b/i],
      ["T3", /\bpools?\b/i],
      ["T4", /\balias(es)?\b/i],
    ];
    const findRetiredTerms = (label: string, content: string): string[] => {
      const hits: string[] = [];
      for (const [index, rawLine] of content.split("\n").entries()) {
        for (const [rule, pattern] of retired) {
          let line = rawLine;
          if (rule === "T4") line = line.replaceAll("<code>alias</code>", "");
          if (pattern.test(line)) hits.push(`${rule} ${label}:${index + 1}: ${rawLine.trim()}`);
        }
      }
      return hits;
    };

    // Self-test: a fixture for every pattern class fails, while allowed phrasing passes.
    for (const [rule, sample] of [
      ["T1", "models.only-my-names"],
      ["T1", "only_my_names"],
      ["T1", "onlymynames"],
      ["T1", "OnlyMyNames"],
      ["T1", "GET /v8/management/provimux/names"],
      ["T1", "operationId: provimuxNames"],
      ["T2", "Serve only my names"],
      ["T2", "Under Your names"],
      ["T2", "opus, Your name"],
      ["T2", "only the names you chose"],
      ["T2", "names you made"],
      ["T2", "names its owner set"],
      ["T2", "a name of your own"],
      ["T3", "Make a pool in one save"],
      ["T3", "Pools"],
      ["T3", ".pmx-pool { display: grid; }"],
      ["T3", "console-pool-wide-light.webp"],
      ["T4", "An alias changes the model"],
      ["T4", "your aliases"],
    ] as const) {
      expect(findRetiredTerms("fixture", sample).some((hit) => hit.startsWith(`${rule} `)), `${rule}: ${sample}`).toBe(true);
    }
    for (const ok of [
      "kept under its own name",
      "the model's own name",
      "a model name you set",
      "CLIProxyAPI calls the name an <code>alias</code>; Provimux calls it a virtual model.",
    ]) {
      expect(findRetiredTerms("fixture", ok), ok).toEqual([]);
    }

    // Scoped strictly to Provimux's own files; providers.dev's own pages (where "alias" means e.g. claude-opus-latest) are untouched.
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = join(dir, entry.name);
        return entry.isDirectory() ? walk(full) : [full];
      });
    const pageFiles = walk(join(ROOT, "src", "pages", "provimux")).sort();
    const hits: string[] = [];
    for (const file of pageFiles) {
      const rel = file.slice(ROOT.length + 1);
      hits.push(...findRetiredTerms(rel, readFileSync(file, "utf8")));
    }
    hits.push(...findRetiredTerms("src/layouts/Provimux.astro", layout));
    hits.push(...findRetiredTerms("src/styles/provimux.css", source("src", "styles", "provimux.css")));
    for (const name of readdirSync(join(ROOT, "public", "provimux", "media")).sort()) {
      hits.push(...findRetiredTerms(`public/provimux/media/${name}`, name));
    }
    expect(hits).toEqual([]);

    // Pinned virtual-models nav, anchors, config key, shipped rename version, and README anchor.
    const flat = home.replace(/\s+/g, " ");
    expect(layout).toContain('["/#virtual-models", "Virtual models"]');
    for (const words of [
      'href: "#virtual-models"',
      'more: "Virtual models"',
      'href: "#only-virtual-models"',
      'more: "Model lists and virtual models"',
      '<p class="pmx-kicker">Virtual models</p>',
      "<strong>Made on the console's Models page:</strong> New virtual model, a model from each key, save.",
      "CLIProxyAPI calls the name an <code>alias</code>; Provimux calls it a virtual model",
      "<strong>Serve only virtual models.</strong>",
      "<code>models.only-virtual-models</code> (renamed in <span class=\"whitespace-nowrap\">Provimux 8.1.15-pmx.2</span>)",
      "href={`${github}#serve-only-virtual-models`}",
      "<li><strong>Virtual models.</strong> A short name for one model, or one name served by several keys. Saved in one action. <a href=\"#virtual-models\">More above</a>.</li>",
    ]) expect(flat, words).toContain(words);
    expect(home).not.toContain("8.1.8-pmx.5");
  });
});
