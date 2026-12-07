// Local HTTP server wrapping the real Cloudflare Worker (worker/app.ts) over a data/published directory
// (and optional built dist/ assets) for local inspection and cross-repo E2E tests.
// Usage: node scripts/serve-local.ts --port <N> [--host 127.0.0.1] [--root <dir>]
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { etagMatches, type AssetBinding } from "../src/core/api.ts";
import { BUNDLE_FILES } from "../src/core/bundle.ts";
import { readingDirectory } from "../src/core/v2/api.ts";
import { V2_ASSETS, v2Generation } from "../src/core/v2/routes.ts";
import { siteWorker } from "../worker/app.ts";
import { bundleData } from "./lib/bundle-files.ts";
import { ROOT } from "./lib/files.ts";

export const DEFAULT_HOST = "127.0.0.1";
export const FORBIDDEN_PORTS: ReadonlySet<number> = new Set([8317, 8787]);

const CONTENT_TYPES: Record<string, string> = {
  css: "text/css; charset=utf-8",
  gz: "application/gzip",
  html: "text/html; charset=utf-8",
  ico: "image/x-icon",
  js: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  png: "image/png",
  svg: "image/svg+xml",
  txt: "text/plain; charset=utf-8",
  webp: "image/webp",
  woff2: "font/woff2",
  xml: "application/xml; charset=utf-8",
};

export interface ServeOptions {
  port: number;
  host: string;
  root: string;
}

export interface RunningLocalServer {
  server: Server;
  host: string;
  port: number;
  url: string;
  close(): Promise<void>;
}

function assertAllowedPort(port: number, allowZero: boolean): void {
  const min = allowZero ? 0 : 1;
  if (!Number.isInteger(port) || port < min || port > 65535) {
    throw new Error(`Invalid port "${port}": expected an integer in ${min}..65535.`);
  }
  if (FORBIDDEN_PORTS.has(port)) {
    throw new Error(`Refusing to bind reserved port ${port}.`);
  }
}

export function parseServeArgs(argv: readonly string[]): ServeOptions {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      port: { type: "string" },
      host: { type: "string" },
      root: { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });

  if (values.port === undefined) {
    throw new Error("--port <N> is required (integer in 1..65535; ports 8317 and 8787 are forbidden).");
  }
  if (!/^[1-9]\d*$/.test(values.port)) {
    throw new Error(`Invalid --port "${values.port}": expected a positive integer in 1..65535.`);
  }
  const port = Number(values.port);
  assertAllowedPort(port, false);

  const host = values.host ?? DEFAULT_HOST;
  if (host.trim() === "") {
    throw new Error("--host must not be empty.");
  }

  const root = resolve(values.root ?? ROOT);
  return { port, host, root };
}

function formatHost(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

function resolveRoots(root: string): { published: string; dist: string | null } {
  const candidate = join(root, "data", "published");
  const published = existsSync(candidate) ? candidate : existsSync(join(root, "bundle")) ? root : null;
  if (!published) {
    throw new Error(`No published dataset found under ${root} (expected data/published/bundle). Run "npm run data" first or pass --root.`);
  }
  const metaFile = join(published, "bundle", BUNDLE_FILES.meta);
  if (!existsSync(metaFile)) {
    throw new Error(`Missing bundle metadata at ${metaFile}. Run "npm run data" first.`);
  }
  const distCandidate = join(root, "dist");
  const dist = published === candidate && existsSync(distCandidate) ? distCandidate : null;
  return { published, dist };
}

function safeFile(base: string, relativePath: string): string | null {
  const trimmed = relativePath.replace(/^\/+/, "");
  if (!trimmed) return null;
  const target = resolve(base, trimmed);
  if (!target.startsWith(`${base}${sep}`)) return null;
  return existsSync(target) && statSync(target).isFile() ? target : null;
}

function createAssetBinding(published: string, dist: string | null, generation: string): AssetBinding {
  const v2Dir = resolve(published, "v2");
  const siteDir = resolve(published, "site");
  const distDir = dist ? resolve(dist) : null;

  return {
    async fetch(input) {
      const request = input instanceof Request ? input : new Request(input);
      const { pathname } = new URL(request.url);
      let decoded: string;
      try {
        decoded = pathname.split("/").map(decodeURIComponent).join("/");
      } catch {
        return new Response(null, { status: 404 });
      }

      let file: string | null;
      if (decoded.startsWith(generation)) {
        file = safeFile(v2Dir, decoded.slice(generation.length)) ?? (distDir ? safeFile(distDir, decoded) : null);
      } else if (decoded === `${V2_ASSETS}/examples.json`) {
        file = safeFile(v2Dir, "examples.json");
      } else {
        file = safeFile(siteDir, decoded);
        if (!file && distDir) {
          file = safeFile(distDir, decoded)
            ?? (decoded.endsWith("/") ? safeFile(distDir, `${decoded}index.html`) : safeFile(distDir, `${decoded}.html`));
        }
      }

      if (!file) return new Response(null, { status: 404 });
      const bytes = readFileSync(file);
      const etag = `"${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}"`;
      const ext = file.split(".").at(-1)?.toLowerCase() ?? "";
      const headers = new Headers({ ETag: etag });
      const contentType = CONTENT_TYPES[ext];
      if (contentType) headers.set("Content-Type", contentType);
      if (etagMatches(request, etag)) {
        return new Response(null, { status: 304, headers });
      }
      return new Response(request.method === "HEAD" ? null : bytes, { status: 200, headers });
    },
  };
}

function toWebRequest(req: IncomingMessage, fallbackHost: string): Request {
  const hostHeader = req.headers.host ?? fallbackHost;
  const rawTarget = req.url ?? "/";
  const url = rawTarget.startsWith("http://") || rawTarget.startsWith("https://")
    ? new URL(rawTarget)
    : new URL(`http://${hostHeader}${rawTarget.startsWith("/") ? rawTarget : `/${rawTarget}`}`);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
    } else {
      headers.set(name, value);
    }
  }
  const method = (req.method ?? "GET").toUpperCase();
  return new Request(url, { method, headers });
}

async function writeWebResponse(res: ServerResponse, method: string, response: Response): Promise<void> {
  res.statusCode = response.status;
  for (const [name, value] of response.headers) {
    res.appendHeader(name, value);
  }
  if (method === "HEAD" || response.status === 204 || response.status === 304 || response.body === null) {
    await response.body?.cancel();
    res.end();
    return;
  }
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(value)) {
        await new Promise<void>((resolveWrite, rejectWrite) => {
          const cleanup = (): void => {
            res.off("drain", onDone);
            res.off("close", onDone);
            res.off("error", onError);
          };
          const onDone = (): void => { cleanup(); resolveWrite(); };
          const onError = (error: Error): void => { cleanup(); rejectWrite(error); };
          res.once("drain", onDone);
          res.once("close", onDone);
          res.once("error", onError);
        });
      }
      if (res.destroyed) {
        await reader.cancel();
        return;
      }
    }
    res.end();
  } catch {
    await reader.cancel().catch(() => undefined);
    if (!res.destroyed) res.destroy();
  }
}

export async function startLocalServer(options: { port: number; host?: string; root?: string }): Promise<RunningLocalServer> {
  assertAllowedPort(options.port, true);
  const host = options.host ?? DEFAULT_HOST;
  if (host.trim() === "") throw new Error("host must not be empty.");
  const root = resolve(options.root ?? ROOT);

  const { published, dist } = resolveRoots(root);
  const bundle = bundleData(published);
  const v2MetaPath = join(published, "v2", "meta.json");
  const v2IndexPath = join(published, "v2", "index.json");
  const directory = existsSync(v2MetaPath)
    ? readingDirectory(readFileSync(v2MetaPath, "utf8"), existsSync(v2IndexPath) ? readFileSync(v2IndexPath, "utf8") : undefined)
    : undefined;
  if (directory) {
    try {
      directory.catalog(bundle);
    } catch {
      // Allow the Worker to serve 503 for incomplete or incompatible v2 snapshots.
    }
  }
  const worker = siteWorker(() => bundle, directory);
  const generation = `${V2_ASSETS}/${v2Generation(bundle.meta)}/`;
  const assets = createAssetBinding(published, dist, generation);

  let fallbackHost = `${formatHost(host)}:${options.port}`;
  const server = createServer((req, res) => {
    void (async () => {
      req.resume();
      let request: Request;
      try {
        request = toWebRequest(req, fallbackHost);
      } catch {
        res.statusCode = 400;
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end("Bad Request");
        return;
      }
      const response = await worker.fetch(request, { ASSETS: assets });
      await writeWebResponse(res, request.method, response);
    })().catch((error: unknown) => {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end("Internal Server Error");
      } else if (!res.destroyed) {
        res.destroy();
      }
      console.error(error);
    });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      rejectListen(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolveListen();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(options.port, host);
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Expected TCP server address.");
  }
  if (FORBIDDEN_PORTS.has(address.port)) {
    server.close();
    throw new Error(`Refusing to serve on reserved port ${address.port}.`);
  }
  const boundPort = address.port;
  fallbackHost = `${formatHost(host)}:${boundPort}`;
  const url = `http://${fallbackHost}`;

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closing) return closing;
    closing = new Promise<void>((resolveClose, rejectClose) => {
      server.close((error) => {
        if (error) rejectClose(error);
        else resolveClose();
      });
      server.closeIdleConnections();
    });
    return closing;
  };

  return { server, host, port: boundPort, url, close };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(entry));
  } catch {
    return fileURLToPath(import.meta.url) === resolve(entry);
  }
}

if (isMainModule()) {
  try {
    const options = parseServeArgs(process.argv.slice(2));
    const running = await startLocalServer(options);
    process.stdout.write(`LISTENING ${running.url}\n`);

    let shuttingDown = false;
    const shutdown = (): void => {
      if (shuttingDown) return;
      shuttingDown = true;
      const timer = setTimeout(() => {
        running.server.closeAllConnections();
        process.exit(0);
      }, 2000);
      timer.unref();
      void running.close().then(
        () => process.exit(0),
        (error: unknown) => {
          console.error(error);
          process.exit(1);
        },
      );
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exit(1);
  }
}
