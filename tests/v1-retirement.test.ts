import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { bundleData } from "../scripts/lib/bundle-files.ts";
import { SITE } from "../src/core/crawl.ts";
import { escapeHtml } from "../src/core/format.ts";
import type { AssetBinding } from "../src/core/http.ts";
import { SITE_DEFAULT } from "../src/core/query.ts";
import { readingDirectory, RETIRED_V1_BODY } from "../src/core/v2/api.ts";
import { catalogRowHtml } from "../src/core/v2/catalog-rows.ts";
import type { SummaryJSON } from "../src/core/v2/contract.ts";
import { v2Generation } from "../src/core/v2/routes.ts";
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

const PRIVATE_V2_PATHS = [
  "/data/v2",
  "/data/v2/",
  "/data/v2/meta.json",
  "/data/v2/examples.json",
  "/data/%76%32/examples.json",
  "/data/benchmarks/../v2/examples.json",
  "/data/v2/%ZZ",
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
      expect(response.headers.get("Link"), path).toBe(`<${SITE}/api/v2/openapi.json>; rel="describedby"`);
      expect(response.headers.get("Access-Control-Allow-Origin"), path).toBe("*");
      expect(response.headers.get("X-Content-Type-Options"), path).toBe("nosniff");
      const text = await response.text();
      expect(text, path).toBe(RETIRED_V1_BODY);
      expect(JSON.parse(text), path).toEqual({
        error: {
          code: "api_v1_retired",
          message: `API v1 has been retired. Use /api/v2/ (see ${SITE}/docs/api/ and ${SITE}/api/v2/openapi.json).`,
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
    expect(reads).toEqual([]);
  });

  it("keeps private /data/v2/** returning 404 with zero asset reads, even under traversal or malformed encoding", async () => {
    const reads: string[] = [];
    const assets: AssetBinding = {
      async fetch(request) {
        reads.push(typeof request === "string" ? request : request.url);
        return new Response("secret", { status: 200 });
      },
    };
    const worker = siteWorker(() => {
      throw new Error("Private v2 guard must not read the bundle.");
    });

    for (const path of PRIVATE_V2_PATHS) {
      const response = await worker.fetch(new Request(`${SITE}${path}`), { ASSETS: assets });
      expect([path, response.status]).toEqual([path, 404]);
    }
    expect(reads).toEqual([]);
  });
});

const published = join(ROOT, "data", "published");
const dist = join(ROOT, "dist");
const builtReady = existsSync(join(published, "v2", "meta.json"))
  && existsSync(join(published, "v2", "index.json"))
  && existsSync(join(published, "bundle"))
  && existsSync(join(dist, "index.html"));

describe.skipIf(!builtReady)("public /data/* assets and explorer v2 parity on the built site", () => {
  function liveWorker() {
    const bundle = bundleData(published);
    const directory = readingDirectory(
      readFileSync(join(published, "v2", "meta.json"), "utf8"),
      readFileSync(join(published, "v2", "index.json"), "utf8"),
    );
    const worker = siteWorker(() => bundle, directory);
    const assets: AssetBinding = {
      async fetch(input) {
        const pathname = decodeURIComponent(new URL(typeof input === "string" ? input : input.url).pathname);
        const file = join(dist, pathname.endsWith("/") ? `${pathname}index.html` : pathname);
        return existsSync(file) ? new Response(readFileSync(file)) : new Response(null, { status: 404 });
      },
    };
    const ask = (path: string, init?: RequestInit) => worker.fetch(new Request(`${SITE}${path}`, init), { ASSETS: assets });
    return { bundle, ask };
  }

  it("serves retained public licences, NOTICE.txt, and benchmarks, and returns 404 on .deflate or unknown /data/* files", async () => {
    const { bundle, ask } = liveWorker();
    const generation = v2Generation(bundle.meta);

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

    for (const missing of [
      "/api.json.deflate",
      "/data/index.json.deflate",
      "/data/catalog.json.deflate",
      "/data/nonexistent.json",
      `/data/v2/${generation}/openapi.json`,
      `/data/v2/${generation}/docs-api.txt`,
    ]) {
      expect([missing, (await ask(missing)).status]).toEqual([missing, 404]);
    }
  });

  it("matches dist/index.html SSR rows and API link byte-for-byte with /api/v2/entries", async () => {
    const { bundle, ask } = liveWorker();
    const html = readFileSync(join(dist, "index.html"), "utf8");
    const tableTag = /<table[^>]*id="entries"[^>]*>/.exec(html)![0];
    const attr = (name: string) => new RegExp(`${name}="([^"]*)"`).exec(tableTag)![1]!;
    const today = { date: new Date(`${attr("data-now")}T00:00:00Z`), stale_after_days: Number(attr("data-stale-after-days")) };
    const imported = attr("data-imported");
    const providerNames = Object.fromEntries(bundle.providers.map((provider) => [provider.id, provider.name]));

    const expectedHref = `/api/v2/entries?${SITE_DEFAULT}`;
    const escapedHref = escapeHtml(expectedHref);
    expect(html).toContain(`<a id="api-link" class="min-w-0 break-all sm:truncate" href="${escapedHref}"><code>${escapedHref}</code></a>`);
    expect(html).toContain(`<button type="button" id="api-copy" class="copy" data-copy="${escapedHref}">Copy</button>`);

    const response = await ask(expectedHref);
    expect(response.status).toBe(200);
    const page = await response.json() as { total: number; data: SummaryJSON[] };
    const expectedRows = page.data.map((entry) => catalogRowHtml(entry, { today, imported, providerNames })).join("");
    const ssrRows = /<tbody id="rows">([\s\S]*?)<\/tbody>/.exec(html)![1]!;
    expect(ssrRows).toBe(expectedRows);
  });

  it("keeps explorer.ts fetch URL, copied URL, total count, row refs and rendered cells 100% in sync with /api/v2/entries across filters and sorts", async () => {
    const { bundle, ask } = liveWorker();
    const imported = bundle.meta.upstream.fetched_at.slice(0, 10);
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

    const open = async (search: string) => {
      const elements = new Map<string, ReturnType<typeof makeEl>>();
      const byId = (id: string) => elements.get(id) ?? elements.set(id, makeEl()).get(id)!;
      Object.assign(byId("entries").dataset, {
        now: bundle.meta.generated_at.slice(0, 10),
        staleAfterDays: String(bundle.meta.stale_after_days),
        imported,
        version: bundle.meta.dataset_version,
        publication: bundle.meta.generated_at,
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
      const target = view.fetched[0]!;
      expect(target, search).toMatch(/^\/api\/v2\/entries(?:\?|$)/);
      expect(view.apiHref, search).toBe(target);
      expect(view.apiText, search).toBe(target);
      expect(view.apiCopy, search).toBe(target);

      const res = await ask(target);
      expect(res.status, target).toBe(200);
      const body = await res.json() as { total: number; data: SummaryJSON[] };
      const renderedRefs = [...view.rows.matchAll(/data-copy="([^"]+)" aria-label="Copy entry id"/g)].map((match) => match[1]);
      expect(renderedRefs, search).toEqual(body.data.map((item) => `${item.provider}/${item.model}`));
      const expectedCount = `${body.total.toLocaleString("en-US")} ${body.total === 1 ? "entry" : "entries"}`;
      expect(view.count, search).toBe(expectedCount);
      for (const [, , inner] of view.rows.matchAll(/<(td|th)\b[^>]*>([\s\S]*?)<\/\1>/g)) {
        const plain = inner!.replace(/<code\b[^>]*>[\s\S]*?<\/code>/g, "").replace(/<[^>]*>/g, " ").trim();
        expect(plain, `${search}: ${plain}`).not.toMatch(/\b(undefined|null|NaN)\b/);
      }
    }
  }, 120_000);
});
