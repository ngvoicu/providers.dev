// Cloudflare in front of the Worker, for the tests: what wrangler.jsonc's `assets` asks of it, over a built folder.
// - `run_worker_first`: positive pattern list (WORKER_FIRST, src/core/served-pages.ts). Any matching path is answered
//   by the Worker first; every other path checks the file layer first, and falls through to the Worker on a miss.
// - `html_handling: "auto-trailing-slash"`: `/a/b` is `a/b.html`, `/a/` is `a/index.html`, the other spelling of either
//   is a 307 to it, a name ending in `.html` is a 307 to the address without it, and another spelling of a file's path
//   (percent-encoding or duplicate slashes) is a 307 to the plain spelling.
// - `not_found_handling: "none"`: a missing address returns null / empty 404 from the file layer so the edge invokes
//   the Worker (`servedPage` fetches `/404` by name).
// - `_headers`: each rule whose path matches, in the file's order, removes the headers it names after `! ` and sets
//   its headers, `:name` and `:splat` filled in; a header an earlier rule set gets the value appended (miniflare's
//   attachCustomHeaders, the asset worker of workers-shared).
// A file's ETag is a hash of its bytes, and a request that holds it gets 304; a method other than GET and HEAD gets 405.
// Written from Cloudflare's pages on static assets and the file layer of Wrangler 4.161.0 (miniflare), not from a
// deploy (docs/design/static-at-deploy.md, docs/design/dynamic-markdown-twins.md, section 5).
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, resolve as resolvePath, sep } from "node:path";
import type { AssetBinding } from "../src/core/http.ts";
import { fromBundle } from "../src/core/bundle.ts";
import { workerFirst } from "../src/core/served-pages.ts";
import { bundleDir, readBundle } from "../scripts/lib/bundle-files.ts";
import { BUNDLE_FILES } from "../src/core/bundle.ts";
import { readingDirectory } from "../src/core/v3/api.ts";
import { siteWorker } from "../worker/app.ts";
import { builtFrom, ROOT } from "./helpers.ts";

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", md: "text/markdown; charset=utf-8", json: "application/json", xml: "application/xml",
  txt: "text/plain; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", svg: "image/svg+xml",
  png: "image/png", ico: "image/x-icon", webp: "image/webp", woff2: "font/woff2", gz: "application/gzip",
};
/** What the file layer gives a file that no rule of _headers gives a lifetime. */
export const FILE_CACHE = "public, max-age=0, must-revalidate";

interface Rule { path: RegExp; headers: [string, string][]; unset: string[] }
/** The rules of a _headers file: a path (with `*` and `:name`), then its headers, indented, and `! name` for one it removes. */
function headerRules(root: string): Rule[] {
  const file = join(root, "_headers");
  if (!existsSync(file)) return [];
  const rules: Rule[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      const source = line.trim().replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "(?<splat>.*)").replace(/:(\w+)/g, "(?<$1>[^/]+)");
      rules.push({ path: new RegExp(`^${source}$`), headers: [], unset: [] });
    } else if (line.trim().startsWith("! ")) {
      rules.at(-1)?.unset.push(line.trim().slice(2).trim());
    } else {
      const at = line.indexOf(":");
      rules.at(-1)?.headers.push([line.slice(0, at).trim(), line.slice(at + 1).trim()]);
    }
  }
  return rules;
}

type ResolvedAsset = { file: string; status: 200 } | { redirect: string } | null;

function collapseAssetPath(raw: string): string | null {
  let decoded: string;
  try {
    decoded = raw.split("/").map(decodeURIComponent).join("/");
  } catch {
    return null;
  }
  const trailing = decoded.endsWith("/");
  const segments: string[] = [];
  for (const part of decoded.replaceAll("\\", "/").split("/")) {
    if (part === "..") segments.pop();
    else if (part && part !== ".") segments.push(part);
  }
  if (segments.length === 0) return "/";
  return `/${segments.join("/")}${trailing ? "/" : ""}`;
}

function encodeAssetPath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** Whether `pathname` matches a built file or auto-trailing-slash redirect under `root` (case-sensitive even on macOS). */
function resolveAsset(root: string, pathname: string): ResolvedAsset {
  const path = collapseAssetPath(pathname);
  if (path === null) return null;
  const base = existsSync(root) ? realpathSync.native(root) : resolvePath(root);
  const isFile = (candidate: string): boolean => {
    const rel = candidate.replace(/^\/+/, "");
    if (!rel) return false;
    const target = resolvePath(base, rel);
    if (!target.startsWith(`${base}${sep}`)) return false;
    if (!existsSync(target) || !statSync(target).isFile()) return false;
    const exact = realpathSync.native(target);
    return exact === `${base}${sep}${rel.split("/").join(sep)}`;
  };
  const found = (file: string): ResolvedAsset => (pathname !== encodeAssetPath(path) ? { redirect: path } : { file, status: 200 });
  if (path.endsWith("/index.html") && isFile(path)) return { redirect: path.slice(0, -"index.html".length) };
  if (path.endsWith("/")) {
    if (isFile(`${path}index.html`)) return found(`${path}index.html`);
    if (path !== "/" && isFile(`${path.slice(0, -1)}.html`)) return { redirect: path.slice(0, -1) };
  } else if (path.endsWith(".html")) {
    if (isFile(path)) return { redirect: path.slice(0, -".html".length) };
    if (isFile(`${path.slice(0, -".html".length)}/index.html`)) return { redirect: `${path.slice(0, -".html".length)}/` };
  }
  if (!path.endsWith("/") && isFile(path)) return found(path);
  if (!path.endsWith("/") && isFile(`${path}.html`)) return found(`${path}.html`);
  if (!path.endsWith("/") && isFile(`${path}/index.html`)) return { redirect: `${path}/` };
  return null;
}

/** The file layer over a built folder, as Cloudflare's serves `assets` with `not_found_handling: "none"`. */
export function fileLayer(root: string): (request: Request) => Promise<Response> {
  return async (request) => {
    const url = new URL(request.url);
    const found = resolveAsset(root, url.pathname);
    const headers = new Headers();
    let status = 404;
    let body: BodyInit | null = null;
    if (found && request.method !== "GET" && request.method !== "HEAD") status = 405;
    else if (found && "redirect" in found) {
      status = 307;
      headers.set("Location", `${encodeAssetPath(found.redirect)}${url.search}`);
    } else if (found) {
      const bytes = readFileSync(join(root, found.file));
      const etag = `"${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}"`;
      headers.set("Content-Type", TYPES[found.file.split(".").at(-1)!.toLowerCase()] ?? "application/octet-stream");
      headers.set("Cache-Control", FILE_CACHE);
      headers.set("ETag", etag);
      status = found.status;
      if (status === 200 && request.headers.get("If-None-Match") === etag) status = 304;
      else body = bytes;
    }
    if (found) {
      // Read on every request: a build that writes the folder again is what the next request gets.
      const set = new Set<string>();
      for (const rule of headerRules(root)) {
        const match = rule.path.exec(url.pathname);
        if (!match) continue;
        for (const name of rule.unset) headers.delete(name);
        for (const [name, raw] of rule.headers) {
          const value = raw.replace(/:(\w+)/g, (all, key: string) => match.groups?.[key] ?? all);
          if (set.has(name.toLowerCase())) headers.append(name, value);
          else {
            headers.set(name, value);
            set.add(name.toLowerCase());
          }
        }
      }
    }
    return new Response(request.method === "HEAD" || status === 304 ? null : body, { status, headers });
  };
}

/**
 * The Worker over the published folder a built folder was made from (buildSite records it; the build in dist/
 * is of data/published/), reloaded when the publication changes, as a deploy would put the new one live.
 */
function workerOf(root: string): () => ReturnType<typeof siteWorker> {
  let kept: { meta: string; worker: ReturnType<typeof siteWorker> } | null = null;
  return () => {
    const published = builtFrom.get(root) ?? join(ROOT, "data", "published");
    const metaPath = join(bundleDir(published), BUNDLE_FILES.meta);
    if (!existsSync(metaPath)) {
      kept = null;
      return siteWorker(() => { throw new Error(`Missing bundle at ${metaPath}`); });
    }
    const meta = readFileSync(metaPath, "utf8");
    if (kept?.meta !== meta) {
      const data = fromBundle(readBundle(published));
      const v3Meta = join(published, "v3", "meta.json");
      const v3Index = join(published, "v3", "index.json");
      const directory = existsSync(v3Meta)
        ? readingDirectory(readFileSync(v3Meta, "utf8"), existsSync(v3Index) ? readFileSync(v3Index, "utf8") : undefined)
        : undefined;
      kept = { meta, worker: siteWorker(() => data, directory) };
    }
    return kept.worker;
  };
}

/** Cloudflare in front of the Worker over a built folder: `fetch` as a visitor's request reaches it. */
export function edge(root: string, files: (request: Request) => Promise<Response> = fileLayer(root)): { fetch(request: Request): Promise<Response>; assets: AssetBinding } {
  const assets: AssetBinding = { fetch: (request) => files(typeof request === "string" ? new Request(request) : request) };
  const worker = workerOf(root);
  return {
    assets,
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      if (workerFirst(pathname)) return worker().fetch(request, { ASSETS: assets });
      return resolveAsset(root, pathname) !== null ? files(request) : worker().fetch(request, { ASSETS: assets });
    },
  };
}
