// The security & traversal regression cases of docs/design/dynamic-markdown-twins.md (section 8) that apply to the
// markdown twins as plain static files: verified in-process against the simulated Cloudflare edge (tests/edge.ts) and
// Worker, plus raw TCP socket HTTP/1.1 framing tests over a loopback server (never binding forbidden ports 8317 or
// 8787). The private target is a real file of the build under /data/v3/<generation>/, which must never be served.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { bundleData } from "../scripts/lib/bundle-files.ts";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { parseRawHttpResponse, rawSocketRequest } from "../scripts/lib/twin-security.ts";
import { startLocalServer } from "../scripts/serve-local.ts";
import { CONTENT_SIGNAL, MARKDOWN_TYPE } from "../src/core/agents.ts";
import { PUBLICATION_CACHE } from "../src/core/cache-control.ts";
import { SITE } from "../src/core/crawl.ts";
import type { Meta } from "../src/core/schema.ts";
import { readingDirectory } from "../src/core/v3/api.ts";
import { v3Generation } from "../src/core/v3/routes.ts";
import { siteWorker } from "../worker/app.ts";
import { edge, fileLayer } from "./edge.ts";
import { buildSite, fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";

const NOW = "2026-12-07T12:00:00Z";

let root: string;
let generation: string;
let meta: Meta;
/** A private file of the build (/data/v3/<generation>/openapi.json), and the first bytes of it no answer may hold. */
let PRIVATE: string;
let PRIVATE_MARKER: string;

beforeAll(async () => {
  const dataDir = tempDataDir();
  const upstream = fixtureUpstream();
  // Add an entry with `:free` to exercise canonical 307 redirects (:free.md and %3afree.md -> %3Afree.md).
  upstream["provider-00"]!.models["model:free"] = {
    ...upstream["provider-00"]!.models["model-1"]!,
    id: "model:free",
    name: "Model Free",
  };
  const synced = await sync({ dataDir, fetch: fetchReturning(JSON.stringify(upstream)) });
  expect(synced.upstream.status).toBe("updated");
  writeAuthored(dataDir);
  expect(publish({ dataDir, rootDir: ROOT, now: () => new Date(NOW), v3: true }).errors).toEqual([]);
  root = tempDataDir();
  // Provimux not-found page for case 21 (Host: provimux.providers.dev, an address with no file).
  mkdirSync(join(root, "provimux", "not-found"), { recursive: true });
  writeFileSync(join(root, "provimux", "not-found", "index.html"), "<html><body><h1>Provimux not found</h1></body></html>");
  await buildSite(join(dataDir, "published"), root, { now: () => new Date(NOW) });
  meta = JSON.parse(readFileSync(join(dataDir, "published", "site", "data", "meta.json"), "utf8")) as Meta;
  generation = v3Generation(meta);
  PRIVATE = `/data/v3/${generation}/openapi.json`;
  PRIVATE_MARKER = readFileSync(join(root, PRIVATE), "utf8").slice(0, 48);
}, 120_000);

describe("section 8 security & traversal regression suite, on static markdown twins", () => {
  const ask = (path: string, headers: Record<string, string> = {}, method = "GET", host = "providers.dev"): Promise<Response> =>
    edge(root).fetch(new Request(`https://${host}${path}`, { method, headers }));

  const T = "/entries/provider-00/model-1.md";
  const TP = "/providers/provider-00/index.html.md";

  it("cases 1–6: serves valid twins and blocks direct, dot-segment, encoded-slash, double/triple-encoded, backslash, and variant private requests", async () => {
    // Case 1
    const ok = await ask(T);
    expect([ok.status, ok.headers.get("Content-Type")]).toEqual([200, MARKDOWN_TYPE]);
    const okProvider = await ask(TP);
    expect([okProvider.status, okProvider.headers.get("Content-Type")]).toEqual([200, MARKDOWN_TYPE]);

    const rest = PRIVATE.slice("/data/".length);
    const blocked = [
      // Case 2
      `/entries/..${PRIVATE}`,
      `/entries/%2e%2e${PRIVATE}`,
      // Case 3
      `/entries/..%2fdata/${rest}`,
      `/entries/..%2f..%2fdata/${rest}`,
      `/entries/%2e%2e%2fdata/${rest}`,
      // Case 4
      `/entries/%252e%252e${PRIVATE}`,
      `/entries/%25252e%25252e${PRIVATE}`,
      // Case 5
      `/entries/..\\data/${rest}`,
      `/entries/..%5cdata/${rest}`,
      // Case 6
      PRIVATE,
      `/DATA/${rest}`,
      `${PRIVATE}/`,
      `${PRIVATE}%00`,
      `${PRIVATE}%3f`,
      `/data;x/${rest}`,
    ];
    for (const path of blocked) {
      const res = await ask(path);
      const text = await res.text();
      expect(text, path).not.toContain(PRIVATE_MARKER);
      if (res.status === 307) {
        const follow = await ask(res.headers.get("Location")!);
        expect([path, follow.status], path).toEqual([path, 404]);
        expect(await follow.text(), path).not.toContain(PRIVATE_MARKER);
      } else {
        expect([path, res.status]).toEqual([path, 404]);
      }
    }
  });

  it("cases 7–8: alternate spellings of private files and internal build paths return 307->404 or 404 with zero private bytes leaked", async () => {
    const plain = PRIVATE;
    const rest = PRIVATE.slice("/data/v3/".length);
    // Case 7 (D2): /%64ata/v3/..., /data%2fv3/..., //data/v3/...
    for (const alt of [`/%64ata/v3/${rest}`, `/data%2fv3/${rest}`, `//data/v3/${rest}`]) {
      const res = await ask(alt);
      const body = await res.text();
      expect(body, alt).toBe("");
      expect(body, alt).not.toContain(PRIVATE_MARKER);
      expect([alt, res.status, res.headers.get("Location")]).toEqual([alt, 307, plain]);
      const follow = await ask(res.headers.get("Location")!);
      expect([alt, follow.status, await follow.text()]).toEqual([alt, 404, ""]);
    }
    // Case 8: internal build paths
    for (const path of ["/site-shell/", "/%73ite-shell/", "/entries/..%2fsite-shell/", "/reference-content/docs/api.json"]) {
      const res = await ask(path);
      expect(res.status, path).not.toBe(200);
      if (res.status === 307) {
        expect(await res.text(), path).toBe("");
        const follow = await ask(res.headers.get("Location")!);
        expect([path, follow.status]).toEqual([path, 404]);
      } else {
        expect([path, res.status]).toEqual([path, 404]);
      }
    }
  });

  it("cases 9–12: rejects control bytes, encoded ?, encoded slashes, and overlong paths while ignoring query strings", async () => {
    // Case 9
    for (const path of ["/entries/provider-00/model-1%00.md", "/entries/provider-00/model-1%0a.md", "/entries/provider-00/%2e%2e.md", "/providers/provider-00%00/index.html.md"]) {
      expect([path, (await ask(path)).status]).toEqual([path, 404]);
    }
    // Case 10
    expect((await ask("/entries/provider-00/model-1.md%3f.json")).status).toBe(404);
    const withQuery = await ask(`${TP}?/..${PRIVATE}`);
    expect(withQuery.status).toBe(200);
    expect(await withQuery.text()).not.toContain(PRIVATE_MARKER);
    expect((await ask(`${TP}#x`)).status).toBe(200);
    // Case 11: an encoded slash spells the path of the twin's own file another way: the file layer sends it to the
    // plain spelling (307, tests/edge.ts), never to another file.
    for (const [path, plainTwin] of [["/providers/provider-00%2findex.html.md", TP], ["/providers%2fprovider-00/index.html.md", TP], ["/entries/provider-00%2fmodel-1.md", T], ["/entries%2fprovider-00/model-1.md", T]] as const) {
      const res = await ask(path);
      expect([path, res.status, res.headers.get("Location"), await res.text()]).toEqual([path, 307, plainTwin, ""]);
    }
    // Case 12
    expect((await ask(`/entries/${"a".repeat(2000)}.md`)).status).toBe(404);
    expect((await ask(`/providers/${"a".repeat(2000)}/index.html.md`)).status).toBe(404);
    expect((await ask(`/entries/${"a".repeat(20000)}.md`)).status).toBe(404);
  });

  it("cases 13–16: canonical 307 preserves query, wrong case/trailing slash/missing/__proto__ return 404", async () => {
    // Case 13 on a provider twin: another spelling goes to the plain one (307, the file layer's), its query kept.
    const providerAlt = await ask("/providers/%70rovider-00/index.html.md?keep=1");
    expect([providerAlt.status, providerAlt.headers.get("Location")]).toEqual([307, "/providers/provider-00/index.html.md?keep=1"]);
    expect((await ask(providerAlt.headers.get("Location")!)).status).toBe(200);
    // Case 13 on entry :free twin.
    for (const alt of ["/entries/provider-00/model:free.md", "/entries/provider-00/model%3afree.md"]) {
      const res = await ask(alt);
      expect([alt, res.status, res.headers.get("Location")]).toEqual([alt, 307, "/entries/provider-00/model%3Afree.md"]);
      const follow = await ask(res.headers.get("Location")!);
      expect([alt, follow.status]).toEqual([alt, 200]);
    }
    // Case 14
    for (const path of ["/entries/Provider-00/model-1.md", "/entries/provider-00/model-1.MD", `${T}/`, "/providers/Provider-00/index.html.md", `${TP}/`]) {
      expect([path, (await ask(path)).status]).toEqual([path, 404]);
    }
    // Case 15
    for (const path of ["/entries/no-such-provider/x.md", "/providers/no-such/index.html.md", "/models/a/b/index.html.md"]) {
      const res = await ask(path);
      expect([path, res.status, res.headers.get("Cache-Control"), res.headers.get("X-Robots-Tag")]).toEqual([path, 404, "no-store", "noindex"]);
      expect(await res.text(), path).toContain("Nothing at this address");
    }
    // Case 16
    for (const path of ["/entries/__proto__/constructor.md", "/providers/__proto__/index.html.md", "/models/constructor/toString/index.html.md"]) {
      expect([path, (await ask(path)).status]).toEqual([path, 404]);
    }
  });

  it("cases 17–25: HEAD, If-None-Match, 405, host isolation, no-Worker HTML page, and fixed twins", async () => {
    const full = await ask(TP);
    const body = Buffer.from(await full.arrayBuffer());
    expect(body.equals(readFileSync(join(root, "providers", "provider-00", "index.html.md")))).toBe(true);
    const etag = full.headers.get("ETag")!;
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect([
      full.headers.get("Content-Type"),
      full.headers.get("Cache-Control"),
      full.headers.get("Link"),
      full.headers.get("X-Content-Type-Options"),
      full.headers.get("Content-Signal"),
      full.headers.get("X-Dataset-Version"),
    ]).toEqual([
      MARKDOWN_TYPE,
      PUBLICATION_CACHE,
      `<${SITE}/providers/provider-00/>; rel="canonical"`,
      "nosniff",
      CONTENT_SIGNAL,
      meta.dataset_version,
    ]);

    // Case 17: HEAD
    const head = await ask(TP, {}, "HEAD");
    expect([head.status, (await head.arrayBuffer()).byteLength, head.headers.get("ETag")]).toEqual([200, 0, etag]);

    // Case 18: If-None-Match
    for (const [val, status] of [[etag, 304], ['"00000000000000000000000000000000"', 200]] as const) {
      const res = await ask(TP, { "If-None-Match": val });
      expect([val, res.status]).toEqual([val, status]);
      if (status === 304) expect((await res.arrayBuffer()).byteLength).toBe(0);
    }

    // Case 20: non-GET/HEAD -> 405
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
      const res = await ask(TP, {}, method);
      expect([method, res.status]).toEqual([method, 405]);
    }

    // Case 21: Host: provimux.providers.dev -> the twin is a file on every host (canonical to providers.dev); an address
    // with no file reaches the Worker and gets that site's 404.
    const pmx = await ask(TP, {}, "GET", "provimux.providers.dev");
    expect([pmx.status, pmx.headers.get("Link")]).toEqual([200, `<${SITE}/providers/provider-00/>; rel="canonical"`]);
    const pmxMissing = await ask("/providers/no-such/index.html.md", {}, "GET", "provimux.providers.dev");
    expect(pmxMissing.status).toBe(404);
    expect(await pmxMissing.text()).toContain("Provimux not found");

    // Case 22: Host: www.providers.dev + X-Forwarded-Proto: https -> the file, canonical to the apex; an address with no
    // file reaches the Worker and goes to the apex (301).
    const www = await ask(TP, { "X-Forwarded-Proto": "https" }, "GET", "www.providers.dev");
    expect([www.status, www.headers.get("Link")]).toEqual([200, `<${SITE}/providers/provider-00/>; rel="canonical"`]);
    const wwwMissing = await ask("/providers/no-such/index.html.md", { "X-Forwarded-Proto": "https" }, "GET", "www.providers.dev");
    expect([wwwMissing.status, wwwMissing.headers.get("Location")]).toEqual([301, `${SITE}/providers/no-such/index.html.md`]);

    // Case 23: Host: evil.example -> 200 with canonical Link and zero reflection
    const evil = await ask(TP, {}, "GET", "evil.example");
    expect([evil.status, evil.headers.get("Link")]).toEqual([200, `<${SITE}/providers/provider-00/>; rel="canonical"`]);
    for (const [, v] of evil.headers) expect(v).not.toContain("evil.example");

    // Case 24: HTML page with Accept: text/markdown served directly by file layer without Worker
    let fileReads = 0;
    const files = fileLayer(root);
    const traced = edge(root, (req) => { fileReads++; return files(req); });
    const htmlRes = await traced.fetch(new Request(`${SITE}/entries/provider-00/model-1`, { headers: { Accept: "text/markdown" } }));
    expect([htmlRes.status, htmlRes.headers.get("Content-Type"), htmlRes.headers.get("Vary"), htmlRes.headers.get("X-Dataset-Generated-At"), fileReads]).toEqual([200, "text/html; charset=utf-8", null, null, 1]);

    // Case 25: fixed twins & llms.txt -> 200
    for (const path of ["/index.html.md", "/docs/api/index.html.md", "/articles/index.html.md", "/llms.txt"]) {
      const res = await ask(path);
      expect([path, res.status]).toEqual([path, 200]);
    }
  });
});

describe("raw TCP socket probe helper", () => {
  it("parses Content-Length and chunked HTTP/1.1 responses and rejects private traversal over raw TCP", async () => {
    const chunked = Buffer.from("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Type: text/plain\r\n\r\n5\r\nhello\r\n0\r\n\r\n", "latin1");
    const parsed = parseRawHttpResponse(chunked);
    expect([parsed.status, parsed.body.toString("utf8"), parsed.headers.get("content-type")]).toEqual([200, "hello", "text/plain"]);

    const server = await startLocalServer({ port: 0, root: ROOT });
    try {
      const privateRes = await rawSocketRequest(server.host, server.port, "GET", `/entries/%2e%2e${PRIVATE}`);
      expect(privateRes.status).toBe(404);
      expect(privateRes.body.toString("utf8")).not.toContain(PRIVATE_MARKER);
      const dbl = await rawSocketRequest(server.host, server.port, "GET", `/entries/%252e%252e${PRIVATE}`);
      expect(dbl.status).toBe(404);
    } finally {
      await server.close();
    }
  });
});

it("keeps /data/v3/<generation>/ private and /api/v2/** 404, and reads nothing but /404 for a twin address that reaches the Worker", async () => {
  const published = join(ROOT, "data", "published");
  const bundle = bundleData(published);
  const read = (file: string) => readFileSync(join(published, "v3", file), "utf8");
  const worker = siteWorker(() => bundle, readingDirectory(read("meta.json"), read("index.json")));
  const gen = v3Generation(bundle.meta);
  const reads: string[] = [];
  const env = {
    ASSETS: {
      async fetch(input: Request | string) {
        const { pathname } = new URL(input instanceof Request ? input.url : input);
        reads.push(pathname);
        if (pathname === "/404") return new Response("<h1>Not found</h1>", { status: 200 });
        return new Response(null, { status: 404 });
      },
    },
  };

  // Private paths and eliminated v2 routes under every traversal/encoding/case trick return 404 with zero ASSETS reads.
  const privatePaths = [
    `/data/v3/${gen}/openapi.json`,
    `/DATA/v3/${gen}/openapi.json`,
    `/data/v3/${gen}/openapi.json/`,
    `/data/v3/${gen}/openapi.json%00`,
    `/data/v3/${gen}/openapi.json%3f`,
    `/%64ata/v3/${gen}/openapi.json`,
    `/data%2fv3/${gen}/openapi.json`,
    `//data/v3/${gen}/openapi.json`,
    `/entries/../data/v3/${gen}/openapi.json`,
    `/entries/%2e%2e/data/v3/${gen}/openapi.json`,
    `/entries/..%2fdata/v3/${gen}/openapi.json`,
    `/entries/..%2f..%2fdata/v3/${gen}/openapi.json`,
    `/entries/%2e%2e%2fdata/v3/${gen}/openapi.json`,
    `/entries/%252e%252e/data/v3/${gen}/openapi.json`,
    `/entries/%25252e%25252e/data/v3/${gen}/openapi.json`,
    `/entries/..\\data/v3/${gen}/openapi.json`,
    `/entries/..%5cdata/v3/${gen}/openapi.json`,
    `/data/v2/examples.json`,
    `/api/v2/meta`,
    `/api/%76%32/meta`,
  ];
  for (const path of privatePaths) {
    const res = await worker.fetch(new Request(`https://providers.dev${path}`), env);
    expect([path, res.status]).toEqual([path, 404]);
  }
  expect(reads).toEqual([]);

  // A twin address reaches the Worker only where the file layer has no file: hostile or not, the Worker answers the
  // not-found page and asks ASSETS for /404 alone, never for a path made of the visitor's text.
  const twinPaths = [
    "/providers/openrouter/index.html.md",
    "/providers/%6fpenrouter/index.html.md",
    "/entries/openai/chat-latest.md",
    "/providers/__proto__/index.html.md",
    "/providers/constructor/index.html.md",
    "/providers/%252e%252e/index.html.md",
    "/providers/a%00b/index.html.md",
    "/providers/a%0ab/index.html.md",
    "/providers/a%2fb/index.html.md",
    "/providers/a%5cb/index.html.md",
    "/models/__proto__/constructor/index.html.md",
    `/providers/${"x".repeat(2000)}/index.html.md`,
    "/entries/__proto__/constructor.md",
    "/entries/openai/chat-latest%00.md",
    "/entries/openai/%2e%2e.md",
    "/entries/openai%2fchat-latest.md",
    `/entries/${"y".repeat(2000)}.md`,
  ];
  for (const path of twinPaths) {
    reads.length = 0;
    const res = await worker.fetch(new Request(`https://providers.dev${path}`), env);
    expect([path, res.status, reads]).toEqual([path, 404, ["/404"]]);
  }
});
