import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { bundleData } from "../scripts/lib/bundle-files.ts";
import type { Envelope } from "../src/core/catalog-view.ts";
import { SITE } from "../src/core/crawl.ts";
import type { Summary } from "../src/core/entries.ts";
import { escapeHtml, type Today } from "../src/core/format.ts";
import type { AssetBinding } from "../src/core/http.ts";
import { SITE_DEFAULT } from "../src/core/query.ts";
import { rowHtml } from "../src/core/render/row.ts";
import { workerFirst } from "../src/core/served-pages.ts";
import { readingDirectory, RETIRED_V1_BODY } from "../src/core/v3/api.ts";
import type { SummaryJSON } from "../src/core/v3/contract.ts";
import { INTERNAL_CATALOG_ENTRIES, publicDataAsset, v3Generation } from "../src/core/v3/routes.ts";
import { siteWorker } from "../worker/app.ts";
import { ROOT } from "./helpers.ts";

const RETIRED_PATHS = [
  "/api/v1",
  "/api/v1/",
  "/api/v1/meta",
  "/api/v1/entries",
  "/api/v1/entries?limit=5&provider=openai",
  "/api/v1/entries/openai/gpt-6.2-astra",
  "/api/v1/entries/openai/%ZZ",
  "/api/v1/providers",
  "/api/v1/providers/openai",
  "/api/v1/models",
  "/api/v1/models/openai/gpt-6.2-astra",
  "/api/v1/listings",
  "/api/v1/listings/openai",
  "/api/v1/readings/openai",
  "/api/v1/facets",
  "/api/v1/corrections",
  "/api/v1/evaluations/cache",
  "/api/v1/evaluations/limits",
  "/api/v1/pi-providers",
  "/api/v1/catalog",
  "/api/v1/openapi.json",
  "/api/v1/docs/methodology",
  "/api/v1/docs/support",
  "/api/v1/docs/working-day",
  "/api/v1/benchmarks/working-day",
  "/api/%76%31/meta",
  "/api.json",
  "/api.json/",
  "/data/catalog.json",
  "/data/catalog.json.gz",
  "/data/index.json",
  "/data/index.json.gz",
  "/data/meta.json",
  "/data/listings.json",
  "/data/listings",
  "/data/listings/openai.json",
  "/data/readings",
  "/data/readings/openai.json",
  "/data/entries",
  "/data/entries/openai/0.json",
  "/data/provider-models",
  "/data/provider-models/openai.json",
  "/data/corrections.json",
  "/data/evaluations.json",
  "/data/facets.json",
  "/data/openapi.json",
  "/data/pi-providers.json",
  "/data/%69ndex.json",
] as const;

const PRIVATE_AND_ELIMINATED_PATHS = [
  "/api/v2",
  "/api/v2/",
  "/api/v2/meta",
  "/api/v2/entries",
  "/api/v2/entries/openai/gpt-6.2-astra",
  "/api/v2/providers",
  "/api/v2/providers/openai",
  "/api/v2/readings/openai",
  "/api/v2/docs/api",
  "/api/v2/openapi.json",
  "/api/v2/examples.json",
  "/api/%76%32/meta",
  "/data/v3",
  "/data/v3/",
  "/data/v3/meta.json",
  "/data/v3/examples.json",
  "/data/V3/examples.json",
  "/data/%76%33/examples.json",
  "/data/benchmarks/../v3/examples.json",
  "/data/benchmarks/%252e%252e/v3/examples.json",
  "/data/benchmarks/%25252e%25252e/v3/examples.json",
  "/data/benchmarks/%252e%252e/v3/gen/openapi.json%3F.json",
  "/data/benchmarks/working-day/runs/..%2f..%2f..%2fv3/meta.json",
  "/data/benchmarks/..\\v3\\examples.json",
  "/data/v3/%ZZ",
  "/data/benchmarks/%252e%252e/v3/gen/%ZZ",
  "/data/v2",
  "/data/v2/meta.json",
  "/data/%76%32/examples.json",
] as const;

describe("retired API v1 and legacy /data/* routes", () => {
  it("answers every retired path with 410 Gone, required headers, exact body, zero asset reads, and without loading the bundle", async () => {
    const reads: string[] = [];
    const assets: AssetBinding = {
      async fetch(request) {
        reads.push(typeof request === "string" ? request : request.url);
        return new Response("unexpected", { status: 200 });
      },
    };
    const worker = siteWorker(() => {
      throw new Error("Retired route must not read the bundle.");
    });

    for (const path of RETIRED_PATHS) {
      const response = await worker.fetch(new Request(`${SITE}${path}`), { ASSETS: assets });
      expect([path, response.status]).toEqual([path, 410]);
      expect(response.headers.get("Content-Type"), path).toBe("application/json; charset=utf-8");
      expect(response.headers.get("Cache-Control"), path).toBe("public, max-age=3600");
      expect(response.headers.get("Link"), path).toBe(`<${SITE}/api/v3/openapi.json>; rel="describedby"`);
      expect(response.headers.get("Access-Control-Allow-Origin"), path).toBe("*");
      expect(response.headers.get("X-Content-Type-Options"), path).toBe("nosniff");
      const text = await response.text();
      expect(text, path).toBe(RETIRED_V1_BODY);
      expect(JSON.parse(text), path).toEqual({
        error: {
          code: "api_v1_retired",
          message: `API v1 has been retired. Use /api/v3/ (see ${SITE}/docs/api/ and ${SITE}/api/v3/openapi.json).`,
        },
      });

      const head = await worker.fetch(new Request(`${SITE}${path}`, { method: "HEAD" }), { ASSETS: assets });
      expect([path, head.status, await head.text()]).toEqual([path, 410, ""]);

      const markdown = await worker.fetch(new Request(`${SITE}${path}`, { headers: { Accept: "text/markdown" } }), { ASSETS: assets });
      expect([path, markdown.status, markdown.headers.get("Content-Type"), await markdown.text()]).toEqual([path, 410, "application/json; charset=utf-8", RETIRED_V1_BODY]);
    }

    const preflight = await worker.fetch(new Request(`${SITE}/api/v1/entries`, { method: "OPTIONS" }), { ASSETS: assets });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(preflight.headers.get("Access-Control-Max-Age")).toBe("86400");
    expect(await preflight.text()).toBe("");

    // Retired v1 worked examples fixture is deleted from public/ and answers 410 with successor-version Link.
    expect(existsSync(join(ROOT, "public", "reading-examples.json"))).toBe(false);
    const retiredExamples = await worker.fetch(new Request(`${SITE}/reading-examples.json`), { ASSETS: assets });
    expect(retiredExamples.status).toBe(410);
    expect(retiredExamples.headers.get("Link")).toBe(`<${SITE}/api/v3/examples.json>; rel="successor-version", <${SITE}/api/v3/openapi.json>; rel="describedby"`);
    expect(await retiredExamples.text()).toBe(RETIRED_V1_BODY);
    const retiredExamplesHead = await worker.fetch(new Request(`${SITE}/reading-examples.json`, { method: "HEAD" }), { ASSETS: assets });
    expect([retiredExamplesHead.status, await retiredExamplesHead.text()]).toEqual([410, ""]);
    expect(reads).toEqual([]);
  });

  it("keeps eliminated /api/v2/** and private /data/v3/** & /data/v2/** returning 404 with zero asset reads, even under traversal or malformed encoding", async () => {
    const reads: string[] = [];
    const assets: AssetBinding = {
      async fetch(request) {
        reads.push(typeof request === "string" ? request : request.url);
        return new Response("secret", { status: 200 });
      },
    };
    const worker = siteWorker(() => {
      throw new Error("Private v3 / eliminated v2 guard must not read the bundle.");
    });

    for (const path of PRIVATE_AND_ELIMINATED_PATHS) {
      const response = await worker.fetch(new Request(`${SITE}${path}`), { ASSETS: assets });
      expect([path, response.status]).toEqual([path, 404]);
      const head = await worker.fetch(new Request(`${SITE}${path}`, { method: "HEAD" }), { ASSETS: assets });
      expect([path, head.status, await head.text()]).toEqual([path, 404, ""]);
    }
    expect(reads).toEqual([]);
  });

  it("restricts publicDataAsset() strictly to allowlisted licences, NOTICE.txt, and working-day benchmark paths", () => {
    expect(publicDataAsset("/data/NOTICE.txt")).toEqual({ kind: "notice" });
    expect(publicDataAsset("/data/LICENSE-models.dev.txt")).toEqual({ kind: "license", path: "/data/LICENSE-models.dev.txt" });
    expect(publicDataAsset("/data/LICENSE-pi.txt")).toEqual({ kind: "license", path: "/data/LICENSE-pi.txt" });
    expect(publicDataAsset("/data/benchmarks/working-day.json")).toEqual({ kind: "benchmark", path: "/data/benchmarks/working-day.json" });
    expect(publicDataAsset("/data/benchmarks/working-day/runs/2026-12-01-openai-api-gpt-6.2-astra.json")).toEqual({
      kind: "benchmark",
      path: "/data/benchmarks/working-day/runs/2026-12-01-openai-api-gpt-6.2-astra.json",
    });
    expect(publicDataAsset("/data/benchmarks/working-day/scenarios/1.0.json")).toEqual({
      kind: "benchmark",
      path: "/data/benchmarks/working-day/scenarios/1.0.json",
    });
    for (const rejected of [
      "/data/benchmarks/other.json",
      "/data/benchmarks/working-day/extra/file.json",
      "/data/benchmarks/working-day/runs/..json",
      "/data/benchmarks/working-day/runs/...json",
      "/data/benchmarks/working-day/runs/..%2f..%2fworking-day.json",
      "/data/benchmarks/working-day/runs/a%2fb.json",
      "/data/benchmarks/working-day/runs/a\\b.json",
      "/data/benchmarks/working-day/runs/a%5cb.json",
      "/data/benchmarks/%252e%252e/%252e%252e/site-shell/index.html%3F.json",
      "/data/benchmarks/working-day.json%3Ffoo=1",
      "/data/benchmarks/working-day.json%23frag",
      "/data/benchmarks/x/../working-day.json",
    ]) {
      expect(publicDataAsset(rejected), rejected).toBeNull();
    }
  });
});

const published = join(ROOT, "data", "published");
const dist = join(ROOT, "dist");
const builtReady = existsSync(join(published, "v3", "meta.json"))
  && existsSync(join(published, "v3", "index.json"))
  && existsSync(join(published, "bundle"))
  && existsSync(join(dist, "index.html"));

const unescapeAttr = (value: string): string =>
  value.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

const stripTags = (html: string): string =>
  html.replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

describe.skipIf(!builtReady)("public /data/* assets, traversal hardening, /_catalog/entries, and rich homepage parity on dist/", () => {
  function liveWorker() {
    const bundle = bundleData(published);
    const directory = readingDirectory(
      readFileSync(join(published, "v3", "meta.json"), "utf8"),
      readFileSync(join(published, "v3", "index.json"), "utf8"),
    );
    const worker = siteWorker(() => bundle, directory);
    const reads: string[] = [];
    const assets: AssetBinding = {
      async fetch(input) {
        // Mirror Cloudflare asset URL normalization via WHATWG URL resolution.
        const resolved = new URL(typeof input === "string" ? input : input.url);
        const pathname = decodeURIComponent(resolved.pathname);
        reads.push(pathname);
        const file = join(dist, pathname.endsWith("/") ? `${pathname}index.html` : pathname);
        return existsSync(file) ? new Response(readFileSync(file)) : new Response(null, { status: 404 });
      },
    };
    const ask = (path: string, init?: RequestInit) => worker.fetch(new Request(`${SITE}${path}`, init), { ASSETS: assets });
    return { bundle, directory, ask, reads };
  }

  it("blocks double/triple-encoded traversal, query smuggling, backslashes, and encoded internal paths with 404 and zero asset reads", async () => {
    expect(existsSync(join(dist, "reading-examples.json"))).toBe(false);
    const { bundle, ask, reads } = liveWorker();
    const generation = v3Generation(bundle.meta);
    const attacks = [
      `/data/benchmarks/%252e%252e/v3/${generation}/readings/openai.json`,
      `/data/benchmarks/%252e%252e/v3/${generation}/planning.json`,
      `/data/benchmarks/%252e%252e/v3/${generation}/openapi.json`,
      `/data/benchmarks/%25252e%25252e/v3/${generation}/readings/openai.json`,
      `/data/benchmarks/%252e%252e/%252e%252e/site-shell/index.html%3F.json`,
      `/data/benchmarks/working-day/runs/..%2f..%2fworking-day.json`,
      `/data/benchmarks/working-day/runs/..%5c..%5cworking-day.json`,
      `/data/benchmarks/working-day/runs/..%252f..%252fworking-day.json`,
      `/data/benchmarks/working-day/scenarios/..%2f..%2fworking-day.json`,
      `/%72eference-content/docs/methodology.json`,
      `/%73ite-shell/index.html%3F.txt`,
      `/site-shell/index.html`,
      `/reference-content/docs/methodology.json`,
      `/api.json.deflate`,
      `/data/index.json.deflate`,
      `/data/catalog.json.deflate`,
      `/data/nonexistent.json`,
      `/data/v3/${generation}/openapi.json`,
      `/data/v3/${generation}/planning.json`,
      `/api/v2/meta`,
    ];

    for (const path of attacks) {
      for (const method of ["GET", "HEAD"] as const) {
        const res = await ask(path, { method });
        expect([method, path, res.status]).toEqual([method, path, 404]);
        if (method === "HEAD") expect(await res.text(), path).toBe("");
      }
    }
    expect(reads).toEqual([]);
  });

  it("serves retained public licences, NOTICE.txt, and working-day benchmark JSON (GET & HEAD) cleanly", async () => {
    const { ask } = liveWorker();
    for (const [path, contentType] of [
      ["/data/LICENSE-models.dev.txt", "text/plain; charset=utf-8"],
      ["/data/LICENSE-pi.txt", "text/plain; charset=utf-8"],
      ["/data/NOTICE.txt", "text/plain; charset=utf-8"],
      ["/data/benchmarks/working-day.json", "application/json; charset=utf-8"],
    ] as const) {
      const res = await ask(path);
      expect([path, res.status, res.headers.get("Content-Type")]).toEqual([path, 200, contentType]);
      expect((await res.text()).length, path).toBeGreaterThan(0);
      const head = await ask(path, { method: "HEAD" });
      expect([path, head.status, await head.text()]).toEqual([path, 200, ""]);
    }

    expect((await ask("/data/benchmarks/working-day/runs/missing.json")).status).toBe(404);
    expect((await ask("/data/LICENSE-pi.txt", { method: "POST" })).status).toBe(405);
  });

  it("enforces /_catalog/entries internal same-origin contract, headers, methods, 304, 503, and non-discoverability", async () => {
    expect(workerFirst(INTERNAL_CATALOG_ENTRIES)).toBe(true);
    const { bundle, directory, ask, reads } = liveWorker();

    const res = await ask(`${INTERNAL_CATALOG_ENTRIES}?limit=5&sort=verified&order=desc`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("X-Robots-Tag")).toBe("noindex");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
    const etag = res.headers.get("ETag")!;
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
    const body = await res.json() as Envelope<Summary>;
    expect(body.meta).toEqual({
      dataset_version: bundle.meta.dataset_version,
      generated_at: bundle.meta.generated_at,
      upstream_fetched_at: bundle.meta.upstream.fetched_at,
    });
    expect(body.data).toHaveLength(5);

    const head = await ask(`${INTERNAL_CATALOG_ENTRIES}?limit=5&sort=verified&order=desc`, { method: "HEAD" });
    expect([head.status, head.headers.get("ETag"), head.headers.get("X-Robots-Tag"), await head.text()]).toEqual([200, etag, "noindex", ""]);

    const notModified = await ask(`${INTERNAL_CATALOG_ENTRIES}?limit=5&sort=verified&order=desc`, { headers: { "If-None-Match": etag } });
    expect([notModified.status, await notModified.text()]).toEqual([304, ""]);

    const markdown = await ask(`${INTERNAL_CATALOG_ENTRIES}?limit=5&sort=verified&order=desc`, { headers: { Accept: "text/markdown" } });
    expect([markdown.status, markdown.headers.get("Content-Type")]).toEqual([200, "application/json; charset=utf-8"]);

    for (const method of ["POST", "PUT", "DELETE", "OPTIONS"] as const) {
      const denied = await ask(INTERNAL_CATALOG_ENTRIES, { method });
      expect([method, denied.status, denied.headers.get("Allow"), denied.headers.get("X-Robots-Tag")]).toEqual([method, 405, "GET, HEAD", "noindex"]);
    }

    const bad = await ask(`${INTERNAL_CATALOG_ENTRIES}?limit=0`);
    expect([bad.status, bad.headers.get("Cache-Control"), bad.headers.get("X-Robots-Tag")]).toEqual([400, "no-store", "noindex"]);
    expect(reads).toEqual([]);

    // Empty summaries slab fails closed with 503 + Retry-After.
    const emptySummaries = siteWorker(() => ({ ...bundle, summary: () => new Uint8Array(0) }), directory);
    const broken = await emptySummaries.fetch(new Request(`${SITE}${INTERNAL_CATALOG_ENTRIES}?limit=1`), {
      ASSETS: { async fetch() { return new Response(null, { status: 404 }); } },
    });
    expect([broken.status, broken.headers.get("Cache-Control"), broken.headers.get("X-Robots-Tag")]).toEqual([503, "no-store", "noindex"]);
    expect(broken.headers.get("Retry-After")).toBeTruthy();

    // Must never be listed in OpenAPI, /docs/api/, llms.txt, or sitemaps.
    expect(readFileSync(join(published, "v3", "openapi.json"), "utf8")).not.toContain("_catalog");
    expect(readFileSync(join(dist, "docs", "api", "index.html"), "utf8")).not.toContain("_catalog");
    expect(readFileSync(join(dist, "llms.txt"), "utf8")).not.toContain("_catalog");
    for (const name of readdirSync(dist).filter((f) => f.startsWith("sitemap") && f.endsWith(".xml"))) {
      expect(readFileSync(join(dist, name), "utf8"), name).not.toContain("_catalog");
    }
  });

  it("matches dist/index.html SSR rich rows byte-for-byte with rowHtml over /_catalog/entries, and keeps all rich columns intact", async () => {
    const { bundle, ask } = liveWorker();
    const html = readFileSync(join(dist, "index.html"), "utf8");
    const tableTag = /<table[^>]*id="entries"[^>]*>/.exec(html)![0];
    const attr = (name: string) => unescapeAttr(new RegExp(`${name}="([^"]*)"`).exec(tableTag)![1]!);
    const today: Today = {
      date: new Date(attr("data-now")),
      stale_after_days: Number(attr("data-stale-after-days")),
      docs: JSON.parse(attr("data-docs")) as Today["docs"],
    };
    const providerNames = Object.fromEntries(bundle.providers.map((provider) => [provider.id, provider.name]));

    const expectedHref = `/api/v3/entries?${SITE_DEFAULT}`;
    const escapedHref = escapeHtml(expectedHref);
    expect(html).toContain(`<a id="api-link" class="min-w-0 break-all sm:truncate" href="${escapedHref}"><code>${escapedHref}</code></a>`);
    expect(html).toContain(`<button type="button" id="api-copy" class="copy" data-copy="${escapedHref}">Copy</button>`);

    const response = await ask(`${INTERNAL_CATALOG_ENTRIES}?${SITE_DEFAULT}`);
    expect(response.status).toBe(200);
    const page = await response.json() as Envelope<Summary>;
    const expectedRows = page.data.map((entry) => rowHtml(entry, { today, providerNames })).join("");
    const ssrRows = /<tbody id="rows">([\s\S]*?)<\/tbody>/.exec(html)![1]!;
    expect(ssrRows).toBe(expectedRows);

    // Rich row spot-checks via /_catalog/entries (same Summary hydration explorer.ts renders).
    const renderOne = async (provider: string, model: string): Promise<string> => {
      const res = await ask(`${INTERNAL_CATALOG_ENTRIES}?provider=${encodeURIComponent(provider)}&q=${encodeURIComponent(model)}&limit=50`);
      expect(res.status, `${provider}/${model}`).toBe(200);
      const payload = await res.json() as Envelope<Summary>;
      const entry = payload.data.find((item) => item.ref === `${provider}/${model}`);
      expect(entry, `${provider}/${model}`).toBeDefined();
      return rowHtml(entry!, { today, providerNames });
    };

    const qwenImage = stripTags(await renderOne("alibaba", "qwen-image-2.0"));
    expect(qwenImage).toContain("$0.035 / image");

    const kimiPlan = stripTags(await renderOne("alibaba-coding-plan", "kimi-k2.5"));
    expect(kimiPlan).toContain("In plan");

    const haiku = stripTags(await renderOne("devin", "claude-haiku-5-5"));
    expect(haiku).toContain("≥ 999K");
    expect(haiku).not.toContain("1000K");

    const astraHtml = await renderOne("openai-codex", "gpt-6-astra");
    const astraText = stripTags(astraHtml);
    expect(astraText).toContain("≥ 921K");
    expect(astraText).not.toContain("922K");
    // Pi's catalog is not imported: no row carries a mark of a difference from it, and astra's only warning was one.
    expect(astraHtml).not.toContain('class="origin pi"');
    expect(astraHtml).not.toContain('class="warn-sign"');
    expect(await renderOne("alibaba-token-plan", "qwen4-max")).toContain('class="warn-sign"');
    expect(astraText).toContain("Conditional rates");

    const fable = stripTags(await renderOne("devin", "claude-fable-5-2"));
    expect(fable).toContain("Short 5 min");

    const intro = stripTags(await renderOne("antigravity", "gemini-3.8-flash-high"));
    expect(intro).toContain("Introductory $0.75 / $3.75 until 31 Dec 2026");
  });

  it("keeps /_catalog/entries and /api/v3/entries identical across 42 filters/sorts, renders rich rows, and handles singular entry count", async () => {
    const { bundle, ask } = liveWorker();
    const makeEl = () => {
      const attributes = new Map<string, string>();
      return {
        dataset: {} as Record<string, string>,
        hidden: false,
        innerHTML: "",
        textContent: "",
        href: "",
        value: "",
        elements: { namedItem: () => null },
        setAttribute: (name: string, value: string) => void attributes.set(name, value),
        removeAttribute: (name: string) => void attributes.delete(name),
        hasAttribute: (name: string) => attributes.has(name),
        addEventListener: () => undefined,
        querySelector: () => null,
        focus: () => undefined,
        scrollIntoView: () => undefined,
      };
    };

    const docs = JSON.stringify(bundle.meta.provider_docs.map((set) => ({ name: set.name, pages: set.pages.map((p) => ({ url: p.url })) })));
    const pi = JSON.stringify(bundle.meta.pi);

    const open = async (search: string) => {
      const elements = new Map<string, ReturnType<typeof makeEl>>();
      const byId = (id: string) => elements.get(id) ?? elements.set(id, makeEl()).get(id)!;
      Object.assign(byId("entries").dataset, {
        now: bundle.meta.generated_at.slice(0, 10),
        staleAfterDays: String(bundle.meta.stale_after_days),
        version: bundle.meta.dataset_version,
        publication: bundle.meta.generated_at,
        pi,
        docs,
      });
      const fetched: string[] = [];
      const globals = {
        document: { getElementById: byId, querySelectorAll: () => [], addEventListener: () => undefined },
        window: { addEventListener: () => undefined, setTimeout },
        location: { search, pathname: "/", reload: () => { throw new Error("unexpected reload"); } },
        history: { replaceState: () => undefined },
        fetch: async (path: string) => { fetched.push(path); return ask(path); },
      };
      for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
      vi.resetModules();
      try {
        await import("../src/client/explorer.ts");
        for (let i = 0; i < 20; i++) await new Promise((done) => setTimeout(done, 0));
      } finally {
        vi.unstubAllGlobals();
      }
      return {
        fetched,
        rows: byId("rows").innerHTML,
        count: byId("count").textContent,
        apiHref: byId("api-link").href,
        apiText: byId("api-link").textContent,
        apiCopy: byId("api-copy").dataset.copy ?? "",
      };
    };

    const queries = [
      "?disagree=true",
      "?disagree=false",
      "?evaluated=true",
      "?evaluated=false",
      "?provider=openai",
      "?access=subscription",
      "?access=unknown",
      "?type=chat",
      "?type=embedding",
      "?origin=modified,added",
      "?origin=added",
      "?origin=upstream",
      "?cache=yes",
      "?cache=no",
      "?cache=unknown",
      "?cache_mode=implicit",
      "?cache_mode=explicit",
      "?min_input_window=200000",
      "?min_output=64000",
      "?max_age_months=6",
      "?q=gpt",
      "?provider=openai&cache=yes&sort=price_in&order=asc&limit=20",
      "?disagree=true&evaluated=true&sort=verified&order=desc",
      "?sort=verified&order=asc",
      "?sort=provider&order=asc",
      "?sort=provider&order=desc",
      "?sort=model&order=asc",
      "?sort=model&order=desc",
      "?sort=name&order=asc",
      "?sort=name&order=desc",
      "?sort=price_in&order=asc",
      "?sort=price_in&order=desc",
      "?sort=price_out&order=asc",
      "?sort=price_out&order=desc",
      "?sort=context&order=asc",
      "?sort=context&order=desc",
      "?sort=input_window&order=asc",
      "?sort=input_window&order=desc",
      "?sort=max_output&order=asc",
      "?sort=max_output&order=desc",
      "?sort=release_date&order=asc",
      "?sort=release_date&order=desc",
    ];

    for (const search of queries) {
      const view = await open(search);
      expect(view.fetched, search).toHaveLength(1);
      const internalTarget = view.fetched[0]!;
      expect(internalTarget, search).toMatch(/^\/_catalog\/entries(?:\?|$)/);
      const expectedPublic = internalTarget.replace(/^\/_catalog\/entries/, "/api/v3/entries");
      expect(view.apiHref, search).toBe(expectedPublic);
      expect(view.apiText, search).toBe(expectedPublic);
      expect(view.apiCopy, search).toBe(expectedPublic);

      const [internalRes, v3Res] = await Promise.all([ask(internalTarget), ask(expectedPublic)]);
      expect([internalRes.status, v3Res.status], search).toEqual([200, 200]);
      const internalBody = await internalRes.json() as Envelope<Summary>;
      const v3Body = await v3Res.json() as { total: number; limit: number; offset: number; next_offset: number | null; data: SummaryJSON[] };
      expect([internalBody.total, internalBody.limit, internalBody.offset, internalBody.next_offset], search).toEqual([
        v3Body.total, v3Body.limit, v3Body.offset, v3Body.next_offset,
      ]);
      const v3Refs = v3Body.data.map((item) => `${item.provider}/${item.model}`);
      expect(internalBody.data.map((item) => item.ref), search).toEqual(v3Refs);

      const renderedRefs = [...view.rows.matchAll(/data-copy="([^"]+)" aria-label="Copy entry id"/g)].map((match) => match[1]);
      expect(renderedRefs, search).toEqual(v3Refs);
      const expectedCount = `${v3Body.total.toLocaleString("en-US")} ${v3Body.total === 1 ? "entry" : "entries"}`;
      expect(view.count, search).toBe(expectedCount);
      for (const [, , inner] of view.rows.matchAll(/<(td|th)\b[^>]*>([\s\S]*?)<\/\1>/g)) {
        const plain = inner!.replace(/<code\b[^>]*>[\s\S]*?<\/code>/g, "").replace(/<[^>]*>/g, " ").trim();
        expect(plain, `${search}: ${plain}`).not.toMatch(/\b(undefined|null|NaN)\b/);
      }
    }

    // Confirm singular "1 entry" formatting.
    const single = await open("?provider=alibaba&q=qwen-image-2.0");
    if (single.count.startsWith("1 ")) expect(single.count).toBe("1 entry");
    else {
      const exactSingle = await open("?provider=devin&q=claude-fable-5-2");
      expect(exactSingle.count).toBe("1 entry");
    }

    // Confirm /api/v3/meta evaluated_entries matches /api/v3/entries?evaluated=true and /_catalog/entries?evaluated=true.
    const [metaRes, v3EvalRes, catEvalRes] = await Promise.all([
      ask("/api/v3/meta"),
      ask("/api/v3/entries?evaluated=true&limit=1"),
      ask("/_catalog/entries?evaluated=true&limit=1"),
    ]);
    const metaBody = await metaRes.json() as { counts: { evaluated_entries: number } };
    const v3EvalBody = await v3EvalRes.json() as { total: number };
    const catEvalBody = await catEvalRes.json() as { total: number };
    expect(metaBody.counts.evaluated_entries).toBe(v3EvalBody.total);
    expect(catEvalBody.total).toBe(v3EvalBody.total);
    // Confirm explorer.ts forwards table.dataset.publication to Today.generated_at for intraday dated price terms.
    expect(readFileSync(join(ROOT, "src/client/explorer.ts"), "utf8")).toContain("generated_at: table.dataset.publication");
  }, 120_000);
});
