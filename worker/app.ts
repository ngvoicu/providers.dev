// The Worker serves the API and /data/, redirects, product sites, Worker-first pages (passed through from built
// files), and packed markdown twins read out of 128 private shard files under /data/v2/<generation>/twins/
// (docs/design/static-at-deploy.md; docs/design/dynamic-markdown-twins.md). Cloudflare serves existing files under the
// six file-first folders directly without invoking the Worker; missing addresses fall through to the Worker
// (`not_found_handling: "none"`). It renders no page.
//
// The API answers from the index in the Worker's own bundle (src/core/bundle.ts), loaded when the isolate starts
// (worker/index.ts), and from the build's files, read through ASSETS. siteWorker is the Worker over any such bundle: the
// tests give it one read from a published folder.
import { API_CATALOG_TYPE, apiCatalog, CONTENT_SIGNAL, linkHeader, MARKDOWN_TYPE, markdownHref, prefersMarkdown } from "../src/core/agents.ts";
import type { BundleData } from "../src/core/bundle.ts";
import { PUBLICATION_CACHE } from "../src/core/cache-control.ts";
import { SITE, SITEMAP_PATH } from "../src/core/crawl.ts";
import { etagMatches, type ApiData, type AssetBinding } from "../src/core/http.ts";
import { withPublication } from "../src/core/llms.ts";
import { isPage, RETRY_AFTER_S } from "../src/core/pages.ts";
import { movedToPiCacheKeeper, PI_CACHE_KEEPER } from "../src/core/pi-cache-keeper-site.ts";
import { isSitePage, siteRoute, type ProductSite } from "../src/core/product-site.ts";
import { movedToProvimux, PROVIMUX } from "../src/core/provimux-site.ts";
import { pageRoute } from "../src/core/served-pages.ts";
import { movedToTeamVsSolo, TEAMVSSOLO } from "../src/core/teamvssolo-site.ts";
import { isPacked, packOf, packPath, readTwin, twinAddress } from "../src/core/twin-packs.ts";
import { handleCatalogEntries, handlePublicData, handleV2, isV2, retiredV1Response, type readingDirectory } from "../src/core/v2/api.ts";
import { INTERNAL_CATALOG_ENTRIES, isPrivateV2Asset, isRetiredV1, normalizeAssetPath, v2Generation } from "../src/core/v2/routes.ts";
import type { Meta } from "../src/core/schema.ts";

export interface Env { ASSETS: AssetBinding }
const SITE_HOST = new URL(SITE).hostname;
const WWW_HOST = `www.${SITE_HOST}`;

/** The products' own sites, each on its own subdomain (src/core/product-site.ts). */
const PRODUCT_SITES: readonly ProductSite[] = [PROVIMUX, PI_CACHE_KEEPER, TEAMVSSOLO];

/**
 * Where a request at Cloudflare's edge must go instead, or null to serve it. The site has one address, SITE, and each
 * product's site one, its subdomain (PRODUCT_SITES):
 * - www.providers.dev, over http or https, goes to SITE with the same path and query, in one step;
 * - providers.dev and the products' subdomains over plain http go to https, same host, path and query.
 * Only at the edge: Cloudflare sets X-Forwarded-Proto to the visitor's protocol (and overwrites any value the
 * client sent). That header is what tells the edge from `wrangler dev`: with `routes` in wrangler.jsonc a local
 * preview also sees http://providers.dev/… as the request URL and Host, but no X-Forwarded-Proto, so it is never
 * redirected. Any other host is served as it comes.
 */
export function canonicalLocation(request: Request): string | null {
  const proto = request.headers.get("X-Forwarded-Proto")?.toLowerCase();
  if (proto !== "http" && proto !== "https") return null;
  const url = new URL(request.url);
  const www = url.hostname === WWW_HOST;
  const product = PRODUCT_SITES.find((site) => site.host === url.hostname);
  const plain = (url.hostname === SITE_HOST || product !== undefined) && url.protocol === "http:" && proto === "http";
  if (!www && !plain) return null;
  // Path and query are set on SITE, never resolved against it: a path such as //other.host stays a path.
  const target = new URL(product?.site ?? SITE);
  target.pathname = url.pathname;
  target.search = url.search;
  return target.toString();
}

/**
 * A product's subdomain: its static pages and files from the build (src/core/product-site.ts), nothing else. No API,
 * no dataset, no providers.dev page. Each page has its markdown version beside it (`index.html.md`, written by
 * scripts/finalize-site.ts from the built page), also given at the page's own address to an Accept header that asks for
 * markdown; the site's llms.txt names them.
 */
async function productSite(request: Request, env: Env, site: ProductSite): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  const url = new URL(request.url);
  const route = siteRoute(site, url.pathname);
  if ("redirect" in route) {
    const target = new URL(route.redirect, url.origin);
    target.search = url.search;
    return new Response(null, { status: 301, headers: { Location: target.toString() } });
  }
  const page = route.status === 200 && isSitePage(site, url.pathname);
  const markdown = page && prefersMarkdown(request.headers.get("Accept"));
  const asset = markdown ? `${route.asset}index.html.md` : route.asset;
  const response = await env.ASSETS.fetch(new Request(new URL(asset, url.origin), request));
  if (route.status === 200 && (response.ok || response.status === 304)) {
    const headers = new Headers(response.headers);
    headers.set("Content-Signal", CONTENT_SIGNAL);
    if (page) {
      headers.set("Vary", "Accept");
      headers.set("Link", markdown ? linkHeader(site.site, [{ href: url.pathname, rel: "canonical" }]) : linkHeader(site.site, [{ href: markdownHref(url.pathname), rel: "alternate", type: "text/markdown" }, { href: "/llms.txt", rel: "describedby" }]));
    }
    // A markdown version names its page as the one to show in search results.
    const of = /^(.*\/)index\.html\.md$/.exec(url.pathname)?.[1];
    if (of !== undefined && isSitePage(site, of)) headers.set("Link", linkHeader(site.site, [{ href: of, rel: "canonical" }]));
    if (markdown || url.pathname.endsWith(".md")) headers.set("Content-Type", MARKDOWN_TYPE);
    else if (url.pathname.endsWith(".txt")) headers.set("Content-Type", "text/plain; charset=utf-8");
    // Astro's /_astro/ never reaches the Worker (wrangler.jsonc): _headers gives it its year on every host.
    return new Response(response.body, { status: response.status, headers });
  }
  // An address the site does not have, or a file it lacks: the site's own page for it, with status 404.
  const missing = route.status === 404 && response.ok ? response : await env.ASSETS.fetch(new Request(new URL(site.notFound, url.origin)));
  return new Response(request.method === "HEAD" || !missing.ok ? null : missing.body, { status: 404, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

/**
 * A page of providers.dev that reaches the Worker (src/core/served-pages.ts): its built file passed through with the
 * headers the Worker gave it when it rendered it, a redirect, or the not-found page with status 404. The file layer's
 * ETag is the page's, and a request that holds it gets 304.
 */
async function servedPage(request: Request, env: Env, meta: Meta): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  const url = new URL(request.url);
  const route = pageRoute(url.pathname, url.searchParams, request.headers.get("Accept"));
  const vary: Record<string, string> = route.negotiated ? { Vary: "Accept" } : {};
  if ("redirect" in route) {
    const location = new URL(route.redirect, url.origin);
    if (route.keepQuery) location.search = url.search;
    return new Response(null, { status: 301, headers: { Location: location.toString(), ...vary } });
  }
  const dataset = { "X-Dataset-Version": meta.dataset_version, "X-Dataset-Generated-At": meta.generated_at };
  // The file is asked for by its own name: a request's conditional headers come with it, its query does not.
  const ask = (path: string): Promise<Response> => env.ASSETS.fetch(new Request(new URL(path, url.origin), { method: request.method, headers: request.headers }));
  if ("missing" in route) {
    // 404.html by the address the file layer serves it at without a redirect (`/404.html` would be sent to `/404`).
    const missing = await env.ASSETS.fetch(new Request(new URL("/404", url.origin)));
    return new Response(request.method === "HEAD" || !missing.ok ? null : missing.body, { status: 404, headers: { "Content-Type": "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", "Content-Signal": CONTENT_SIGNAL, "X-Robots-Tag": "noindex", ...vary, ...dataset } });
  }
  const file = await ask(route.file);
  if (!file.ok && file.status !== 304) throw new Error(`The built page ${route.file} answered ${file.status}.`);
  const headers = new Headers({ "Content-Type": route.markdown ? MARKDOWN_TYPE : "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": PUBLICATION_CACHE, "Content-Signal": CONTENT_SIGNAL, ...vary, ...dataset });
  const etag = file.headers.get("ETag");
  if (etag) headers.set("ETag", etag);
  // The markdown names its page as the one to show in search results; the page names its markdown and llms.txt.
  headers.set("Link", route.markdown
    ? linkHeader(SITE, [{ href: route.canonical, rel: "canonical" }])
    : linkHeader(SITE, [{ href: markdownHref(route.canonical), rel: "alternate", type: "text/markdown" }, { href: "/llms.txt", rel: "describedby" }, ...route.links]));
  return new Response(request.method === "HEAD" || file.status === 304 ? null : file.body, { status: file.status, headers });
}

/**
 * A packed markdown twin's answer (docs/design/dynamic-markdown-twins.md, section 6), or null where the path names
 * none so the caller goes on to `servedPage`. The pack path is built strictly from the bundle's generation and an
 * integer `0..TWIN_PACKS-1` (never visitor text). No Worker cache (`caches.default`) is used.
 */
async function packedTwin(request: Request, data: ApiData): Promise<Response | null> {
  const url = new URL(request.url);
  const twin = twinAddress(url.pathname);
  if (!twin || !isPacked(twin.address)) return null;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const path = packPath(v2Generation(data.meta), packOf(twin.address));
  const asset = await data.asset(path);
  if (!asset) throw new Error(`Missing twin pack ${path}.`);
  const found = readTwin(new Uint8Array(await asset.arrayBuffer()), twin.address);
  if (!found) return null;
  if (url.pathname !== twin.address) {
    return new Response(null, { status: 307, headers: { Location: `${twin.address}${url.search}` } });
  }
  const etag = `"${found.etag}"`;
  const headers = new Headers({
    "Content-Type": MARKDOWN_TYPE,
    "Content-Length": String(found.markdown.byteLength),
    "Cache-Control": PUBLICATION_CACHE,
    ETag: etag,
    Link: linkHeader(SITE, [{ href: twin.page, rel: "canonical" }]),
    "X-Content-Type-Options": "nosniff",
    "Content-Signal": CONTENT_SIGNAL,
    "X-Dataset-Version": data.meta.dataset_version,
  });
  if (etagMatches(request, etag)) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : found.markdown, { status: 200, headers });
}

/**
 * The API's data for one request: the bundle, and the build's files through ASSETS. A file missing is null; a read
 * that fails otherwise is an error, answered 503 below.
 */
// eslint-disable-next-line no-control-regex
const UNSAFE_INTERNAL_ASSET_PATH = /[%?#\\\x00-\x1f\x7f]/;

function isInternalBuildPath(path: string): boolean {
  return path === "/site-shell" || path.startsWith("/site-shell/")
    || path === "/reference-content" || path.startsWith("/reference-content/")
    || path === "/snapshots" || path.startsWith("/snapshots/")
    || path === "/current.json";
}

function apiData(bundle: BundleData, env: Env, origin: string): ApiData {
  return {
    ...bundle,
    async asset(path) {
      // Defense in depth: reject any encoded, query, fragment, backslash, control, or non-canonical path.
      if (!path.startsWith("/") || UNSAFE_INTERNAL_ASSET_PATH.test(path)) return null;
      const target = new URL(path, origin);
      if (target.origin !== origin || target.pathname !== path || target.search !== "" || target.hash !== "") return null;
      const response = await env.ASSETS.fetch(new Request(target));
      if (response.ok) return response;
      if (response.status === 404) return null;
      throw new Error(`ASSETS answered ${response.status} for ${path}.`);
    },
  };
}

/** The Worker over a bundle, which `bundle` gives the first time a request needs it. */
export function siteWorker(bundle: () => BundleData, directory?: ReturnType<typeof readingDirectory>): { fetch(request: Request, env: Env): Promise<Response> } {
  return { fetch: (request, env) => answer(request, env, bundle, directory) };
}

async function answer(request: Request, env: Env, bundle: () => BundleData, directory?: ReturnType<typeof readingDirectory>): Promise<Response> {
  const url = new URL(request.url);
  // The zone redirects nothing; the Worker sends www and plain http to https, before anything else.
  const location = canonicalLocation(request);
  if (location) return new Response(null, { status: 301, headers: { Location: location } });
  const product = PRODUCT_SITES.find((site) => site.host === url.hostname);
  if (product) return productSite(request, env, product);
  // The support page and anything of a product site's build live on that site's subdomain only.
  const moved = movedToProvimux(url) ?? movedToPiCacheKeeper(url) ?? movedToTeamVsSolo(url);
  if (moved) return new Response(null, { status: 301, headers: { Location: moved } });
  // Implementation assets are internal: private /data/v2/** always answers 404, never 410 or 200.
  if (isPrivateV2Asset(url.pathname)) return new Response(null, { status: 404 });
  if (isRetiredV1(url.pathname)) return retiredV1Response(request);
  const v2 = isV2(url.pathname);
  const catalog = url.pathname === INTERNAL_CATALOG_ENTRIES;
  const data = url.pathname.startsWith("/data/");
  const page = isPage(url.pathname);
  // The sitemaps, written by the build at the root of the site (src/core/crawl.ts), with the publication's headers.
  const sitemap = SITEMAP_PATH.test(url.pathname);
  // What agents read first: /llms.txt, from the publication, and the API catalogue (src/core/agents.ts).
  const agents = url.pathname === "/llms.txt" || url.pathname === "/.well-known/api-catalog";
  const normalizedPath = normalizeAssetPath(url.pathname);
  if (isInternalBuildPath(url.pathname) || (normalizedPath !== null && isInternalBuildPath(normalizedPath))) {
    return new Response(request.method === "HEAD" ? null : "Not found", { status: 404 });
  }
  if (!v2 && !catalog && !data && !page && !sitemap && !agents && /\.[a-z0-9]+$/i.test(url.pathname)) {
    // A file of the site's root (robots.txt, the icons). Build-internal files (.html, .gz, .deflate) and encoded/traversal
    // paths are not addresses of the site; a missing file gets an empty 404, as before the pages were files.
    if (normalizedPath === null || /\.(html|gz|deflate)$/i.test(url.pathname) || /\.(html|gz|deflate)$/i.test(normalizedPath)) {
      return new Response(null, { status: 404 });
    }
    const file = await env.ASSETS.fetch(request);
    return file.status === 404 ? new Response(null, { status: 404 }) : file;
  }
  if (url.pathname === "/.well-known/api-catalog") {
    if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    return new Response(request.method === "HEAD" ? null : apiCatalog(SITE), { headers: { "Content-Type": API_CATALOG_TYPE, "Cache-Control": "public, max-age=3600", "Access-Control-Allow-Origin": "*", Link: linkHeader(SITE, [{ href: "/.well-known/api-catalog", rel: "api-catalog" }]) } });
  }
  try {
    const snapshot = apiData(bundle(), env, url.origin);
    if (v2) return await handleV2(request, snapshot, directory);
    if (catalog) return await handleCatalogEntries(request, snapshot, directory);
    if (url.pathname === "/llms.txt" || sitemap) {
      if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
      // Written by the build (scripts/lib/build-pages.ts), passed through with the publication's headers.
      const asset = await snapshot.asset(url.pathname);
      if (!asset) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
      const headers: Record<string, string> = url.pathname === "/llms.txt"
        ? { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": PUBLICATION_CACHE, "Content-Signal": CONTENT_SIGNAL, "X-Dataset-Version": snapshot.meta.dataset_version }
        : { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": PUBLICATION_CACHE, "X-Dataset-Version": snapshot.meta.dataset_version };
      // llms.txt is stored without the publication's time, written in here (src/core/llms.ts).
      const body = url.pathname === "/llms.txt" ? withPublication(await asset.text(), snapshot.meta) : asset.body;
      return new Response(request.method === "HEAD" ? null : body, { headers });
    }
    if (data) return await handlePublicData(request, snapshot);
    const twin = await packedTwin(request, snapshot);
    if (twin) return twin;
    return await servedPage(request, env, snapshot.meta);
  } catch {
    // A temporary failure: 503 with Retry-After, never cached.
    const jsonError = v2 || catalog;
    const headers: Record<string, string> = {
      "Cache-Control": "no-store",
      "Retry-After": String(RETRY_AFTER_S),
      "Content-Type": jsonError ? "application/json; charset=utf-8" : "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      ...(catalog ? { "X-Robots-Tag": "noindex" } : { "Access-Control-Allow-Origin": "*" }),
    };
    return new Response(request.method === "HEAD" ? null : jsonError ? JSON.stringify({ error: { code: "snapshot_incomplete", message: "The published snapshot is unavailable. Try again shortly." } }) : "The published snapshot is unavailable. Try again shortly.", { status: 503, headers });
  }
}
