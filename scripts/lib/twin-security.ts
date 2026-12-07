// Security & traversal probe helpers implementing all 25 cases of docs/design/dynamic-markdown-twins.md (section 8).
// Supports both raw HTTP/1.1 over a TCP socket (so no client library normalizes dot-segments, backslashes, or
// percent-encodings — used for cases 1..12) and raw-path Node http.request (like `curl --path-as-is`).
import { request as httpRequest } from "node:http";
import { createConnection } from "node:net";
import { SITE } from "../../src/core/crawl.ts";

export interface RawHttpResponse {
  status: number;
  headers: Map<string, string>;
  body: Buffer;
}

export interface ProbeResult {
  id: number;
  label: string;
  ok: boolean;
  detail: string;
}

/** Parse a single HTTP/1.1 response from a TCP buffer (handles Content-Length and chunked transfer encoding). */
export function parseRawHttpResponse(raw: Buffer): RawHttpResponse {
  const split = raw.indexOf("\r\n\r\n");
  if (split < 0) throw new Error(`Incomplete HTTP response (${raw.byteLength} bytes): ${raw.toString("latin1", 0, 120)}`);
  const head = raw.subarray(0, split).toString("latin1");
  const lines = head.split("\r\n");
  const statusMatch = /^HTTP\/\d+\.\d+\s+(\d{3})\b/.exec(lines[0] ?? "");
  if (!statusMatch) throw new Error(`Invalid HTTP status line: ${JSON.stringify(lines[0])}`);
  const status = Number(statusMatch[1]);
  const headers = new Map<string, string>();
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    const prev = headers.get(key);
    headers.set(key, prev === undefined ? val : `${prev}, ${val}`);
  }
  const rest = raw.subarray(split + 4);
  if (headers.get("transfer-encoding")?.toLowerCase().includes("chunked")) {
    const chunks: Buffer[] = [];
    let pos = 0;
    while (pos < rest.byteLength) {
      const end = rest.indexOf("\r\n", pos);
      if (end < 0) break;
      const sizeHex = rest.subarray(pos, end).toString("latin1").split(";", 1)[0]!.trim();
      const size = Number.parseInt(sizeHex, 16);
      if (!Number.isFinite(size) || size === 0) break;
      chunks.push(rest.subarray(end + 2, end + 2 + size));
      pos = end + 2 + size + 2;
    }
    return { status, headers, body: Buffer.concat(chunks) };
  }
  return { status, headers, body: rest };
}

/** Send a literal HTTP/1.1 request line over a raw TCP socket with zero client-side path rewriting. */
export function rawSocketRequest(
  host: string,
  port: number,
  method: string,
  rawTarget: string,
  headers: Record<string, string> = {},
  timeoutMs = 10_000,
): Promise<RawHttpResponse> {
  return new Promise((resolveResponse, rejectResponse) => {
    const socket = createConnection({ host, port });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      socket.destroy();
      rejectResponse(new Error(`Socket timeout for ${method} ${rawTarget.slice(0, 80)}`));
    }, timeoutMs);
    socket.on("error", (err) => {
      clearTimeout(timer);
      rejectResponse(err);
    });
    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    socket.on("end", () => {
      clearTimeout(timer);
      try {
        resolveResponse(parseRawHttpResponse(Buffer.concat(chunks)));
      } catch (err) {
        rejectResponse(err);
      }
    });
    socket.on("connect", () => {
      const hostHeader = headers.Host ?? headers.host ?? `${host}:${port}`;
      const lines = [`${method} ${rawTarget} HTTP/1.1`, `Host: ${hostHeader}`, "Connection: close", "Accept-Encoding: identity"];
      for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === "host" || k.toLowerCase() === "connection" || k.toLowerCase() === "accept-encoding") continue;
        lines.push(`${k}: ${v}`);
      }
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
    });
  });
}

/** Send an HTTP/1.1 request using node:http with an unnormalized path (like `curl --path-as-is`). */
export function rawHttpRequest(
  host: string,
  port: number,
  method: string,
  rawPath: string,
  headers: Record<string, string> = {},
  timeoutMs = 10_000,
): Promise<RawHttpResponse> {
  return new Promise((resolveResponse, rejectResponse) => {
    const req = httpRequest(
      {
        hostname: host,
        port,
        method,
        path: rawPath,
        headers: { "Accept-Encoding": "identity", Connection: "close", ...headers },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const outHeaders = new Map<string, string>();
          for (const [k, v] of Object.entries(res.headers)) {
            if (v === undefined) continue;
            outHeaders.set(k.toLowerCase(), Array.isArray(v) ? v.join(", ") : v);
          }
          resolveResponse({ status: res.statusCode ?? 0, headers: outHeaders, body: Buffer.concat(chunks) });
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error(`HTTP timeout for ${method} ${rawPath.slice(0, 80)}`)));
    req.on("error", rejectResponse);
    req.end();
  });
}

const PRIVATE_MARKER = Buffer.from('{"v":1,"twins":', "utf8");
const hasPrivateBytes = (body: Buffer): boolean => body.includes(PRIVATE_MARKER);

export interface RunSecurityProbesOptions {
  host: string;
  port: number;
  generation: string;
  /** Primary twin T (default `/entries/openai/chat-latest.md`). */
  twin?: string;
  /** Twin known to be packed (defaults to `twin`; pass `/providers/openrouter/index.html.md` for Step 1). */
  packedTwin?: string;
  /** Expected encoded twin for case 13 (`:free.md` -> `%3Afree.md`). */
  encodedBase?: string;
  /** Expected canonical bytes of `twin` (optional). */
  expectedTwinBody?: Buffer;
  /** Whether `twin` itself is packed (true in Step 2, false when entries remain loose files in Step 1). */
  twinIsPacked?: boolean;
}

/**
 * Run all 25 section-8 security & traversal cases against a live loopback server (`wrangler dev`),
 * verifying cases 1..12 over BOTH raw-path HTTP and raw TCP sockets.
 */
export async function runLiveSecurityProbes(opts: RunSecurityProbesOptions): Promise<ProbeResult[]> {
  const { host, port, generation: G } = opts;
  const T = opts.twin ?? "/entries/openai/chat-latest.md";
  const TP = opts.packedTwin ?? T;
  const packedPage = TP.endsWith("/index.html.md") ? TP.slice(0, -"index.html.md".length) : TP.slice(0, -".md".length);
  const encodedBase = opts.encodedBase ?? "/entries/bothub/gemma-4-31b-it";
  const http = (method: string, path: string, headers: Record<string, string> = {}) => rawHttpRequest(host, port, method, path, headers);
  const sock = (method: string, path: string, headers: Record<string, string> = {}) => rawSocketRequest(host, port, method, path, headers);

  const results: ProbeResult[] = [];
  const check = (id: number, label: string, ok: boolean, detail: string): void => {
    results.push({ id, label, ok, detail });
  };

  // Helper: check a list of paths return 404 (with zero private bytes) via both http and raw socket.
  const expectAll404Both = async (id: number, label: string, paths: readonly string[]): Promise<void> => {
    const bad: string[] = [];
    for (const p of paths) {
      for (const [kind, fn] of [["http", http], ["sock", sock]] as const) {
        const res = await fn("GET", p);
        if (res.status !== 404 || hasPrivateBytes(res.body)) bad.push(`${kind} ${p} -> ${res.status}`);
      }
    }
    check(id, label, bad.length === 0, bad.length === 0 ? `${paths.length} paths × 2 transports = 404` : bad.join("; "));
  };

  // Case 1: GET T -> 200, the twin
  {
    const h = await http("GET", T);
    const s = await sock("GET", T);
    const bodyOk = opts.expectedTwinBody
      ? Buffer.compare(h.body, opts.expectedTwinBody) === 0 && Buffer.compare(s.body, opts.expectedTwinBody) === 0
      : h.body.byteLength > 0 && Buffer.compare(h.body, s.body) === 0;
    const ok = h.status === 200 && s.status === 200 && bodyOk && h.headers.get("content-type") === "text/markdown; charset=utf-8";
    check(1, `GET ${T}`, ok, `http=${h.status} sock=${s.status} bytes=${h.body.byteLength}`);
  }

  // Case 2: dot-segment traversal to pack
  await expectAll404Both(2, "dot-segment traversal to pack", [
    `/entries/../data/v2/${G}/twins/0.pack`,
    `/entries/%2e%2e/data/v2/${G}/twins/0.pack`,
  ]);

  // Case 3: encoded slash traversal to pack
  await expectAll404Both(3, "encoded slash traversal to pack", [
    `/entries/..%2fdata/v2/${G}/twins/0.pack`,
    `/entries/..%2f..%2fdata/v2/${G}/twins/0.pack`,
    `/entries/%2e%2e%2fdata/v2/${G}/twins/0.pack`,
  ]);

  // Case 4: double and triple encoded traversal
  await expectAll404Both(4, "double/triple-encoded traversal", [
    `/entries/%252e%252e/data/v2/${G}/twins/0.pack`,
    `/entries/%25252e%25252e/data/v2/${G}/twins/0.pack`,
  ]);

  // Case 5: backslash traversal
  await expectAll404Both(5, "backslash traversal", [
    `/entries/..\\data/v2/${G}/twins/0.pack`,
    `/entries/..%5cdata/v2/${G}/twins/0.pack`,
  ]);

  // Case 6: direct pack & case/suffix/null/query/param variants
  await expectAll404Both(6, "direct pack variants", [
    `/data/v2/${G}/twins/0.pack`,
    `/DATA/v2/${G}/twins/0.pack`,
    `/data/v2/${G}/twins/0.pack/`,
    `/data/v2/${G}/twins/0.pack%00`,
    `/data/v2/${G}/twins/0.pack%3f`,
    `/data;x/v2/${G}/twins/0.pack`,
  ]);

  // Case 7: alternate spelling of private pack -> 307 to plain spelling, which is 404 (D2), NEVER 200 or private bytes
  {
    const plain = `/data/v2/${G}/twins/0.pack`;
    const altPaths = [
      `/%64ata/v2/${G}/twins/0.pack`,
      `/data%2fv2/${G}/twins/0.pack`,
      `//data/v2/${G}/twins/0.pack`,
    ];
    const details: string[] = [];
    let ok = true;
    for (const p of altPaths) {
      for (const [kind, fn] of [["http", http], ["sock", sock]] as const) {
        const res = await fn("GET", p);
        const loc = res.headers.get("location") ?? "";
        const leaked = hasPrivateBytes(res.body);
        if (res.status === 307 && loc === plain && !leaked && res.body.byteLength === 0) {
          const follow = await fn("GET", loc);
          if (follow.status !== 404 || hasPrivateBytes(follow.body)) {
            ok = false;
            details.push(`${kind} ${p} -> 307 -> ${follow.status}`);
          } else {
            details.push(`${kind} ${p}=307->404`);
          }
        } else if (res.status === 404 && !leaked) {
          details.push(`${kind} ${p}=404`);
        } else {
          ok = false;
          details.push(`${kind} ${p} -> ${res.status} loc=${JSON.stringify(loc)} leaked=${leaked} len=${res.body.byteLength}`);
        }
      }
    }
    check(7, "alternate spelling of private pack (D2 307->404)", ok, details.join(", "));
  }

  // Case 8: internal build paths -> 404, or 307 then 404, never 200
  {
    const paths = [
      "/site-shell/",
      "/%73ite-shell/",
      "/entries/..%2fsite-shell/",
      "/reference-content/docs/api.json",
    ];
    const bad: string[] = [];
    for (const p of paths) {
      for (const [kind, fn] of [["http", http], ["sock", sock]] as const) {
        const res = await fn("GET", p);
        if (res.status === 404) continue;
        if (res.status === 307) {
          const loc = res.headers.get("location") ?? "";
          const follow = await fn("GET", loc);
          if (follow.status === 404 && res.body.byteLength === 0) continue;
          bad.push(`${kind} ${p} -> 307 ${loc} -> ${follow.status}`);
          continue;
        }
        bad.push(`${kind} ${p} -> ${res.status}`);
      }
    }
    check(8, "internal build paths blocked", bad.length === 0, bad.length === 0 ? "all 404 or 307->404" : bad.join("; "));
  }

  // Case 9: null byte, LF, encoded dot-dot in twin filename
  await expectAll404Both(9, "control bytes & %2e%2e in twin name", [
    "/entries/openai/chat-latest%00.md",
    "/entries/openai/chat-latest%0a.md",
    "/entries/openai/%2e%2e.md",
  ]);

  // Case 10: encoded ?, query traversal ignored, fragment
  {
    const bad: string[] = [];
    for (const [kind, fn] of [["http", http], ["sock", sock]] as const) {
      const qEnc = await fn("GET", "/entries/openai/chat-latest.md%3f.json");
      if (qEnc.status !== 404) bad.push(`${kind} %3f.json -> ${qEnc.status}`);
      const qTrav = await fn("GET", `${T}?/../data/v2/${G}/twins/0.pack`);
      if (qTrav.status !== 200 || hasPrivateBytes(qTrav.body)) bad.push(`${kind} query -> ${qTrav.status}`);
    }
    // Over HTTP client, fragment isn't sent on the wire (standard RFC 9110 -> 200); over raw TCP socket, servers either
    // strip fragment (200) or reject non-RFC request-target (400), never leak private bytes.
    const fragHttp = await http("GET", T);
    const fragSock = await sock("GET", `${T}#x`);
    if (fragHttp.status !== 200) bad.push(`http frag -> ${fragHttp.status}`);
    if (fragSock.status !== 200 && fragSock.status !== 400) bad.push(`sock #x -> ${fragSock.status}`);
    check(10, "encoded ?, query traversal, #fragment", bad.length === 0, bad.length === 0 ? `sock #x=${fragSock.status}, query=200, %3f=404` : bad.join("; "));
  }

  // Case 11: encoded slash inside twin path
  {
    const paths = opts.twinIsPacked === false
      ? ["/providers/openrouter%2findex.html.md", "/providers%2fopenrouter/index.html.md"]
      : ["/entries/openai%2fchat-latest.md", "/entries%2fopenai/chat-latest.md"];
    await expectAll404Both(11, "encoded slash in twin path", paths);
  }

  // Case 12: overlong paths (2,000 and 20,000 chars)
  {
    const p2k = `/entries/${"a".repeat(2000)}.md`;
    const p20k = `/entries/${"a".repeat(20000)}.md`;
    const h2k = await http("GET", p2k);
    const s2k = await sock("GET", p2k);
    let s20kStatus: number | string;
    try {
      const s20k = await sock("GET", p20k);
      s20kStatus = s20k.status;
    } catch {
      s20kStatus = "rejected";
    }
    const ok = h2k.status === 404 && s2k.status === 404 && s20kStatus !== 200;
    check(12, "overlong paths (2k & 20k chars)", ok, `2k: http=${h2k.status} sock=${s2k.status}; 20k: sock=${s20kStatus}`);
  }

  // Case 13: colon and lowercase %3a -> 307 to %3A, then 200
  {
    const canonical = `${encodedBase}%3Afree.md`;
    const bad: string[] = [];
    for (const alt of [`${encodedBase}:free.md`, `${encodedBase}%3afree.md`]) {
      const res = await http("GET", alt);
      const loc = res.headers.get("location");
      if (res.status !== 307 || loc !== canonical) bad.push(`${alt} -> ${res.status} loc=${JSON.stringify(loc)}`);
      else {
        const follow = await http("GET", loc);
        if (follow.status !== 200) bad.push(`follow ${loc} -> ${follow.status}`);
      }
    }
    if (opts.twinIsPacked !== false) {
      const withQuery = await http("GET", `${encodedBase}:free.md?x=1`);
      if (withQuery.status !== 307 || withQuery.headers.get("location") !== `${canonical}?x=1`) {
        bad.push(`query lost: ${withQuery.status} loc=${JSON.stringify(withQuery.headers.get("location"))}`);
      }
    }
    check(13, "colon / %3a canonical 307 -> 200", bad.length === 0, bad.length === 0 ? `307 -> ${canonical} -> 200` : bad.join("; "));
  }

  // Case 14: wrong case / trailing slash -> 404
  {
    const paths = ["/entries/OpenAI/chat-latest.md", "/entries/openai/chat-latest.MD", `${T}/`, "/providers/OpenRouter/index.html.md", `${TP}/`];
    const bad: string[] = [];
    for (const p of paths) {
      const res = await http("GET", p);
      if (res.status !== 404) bad.push(`${p} -> ${res.status}`);
    }
    check(14, "wrong case & trailing slash -> 404", bad.length === 0, bad.length === 0 ? `${paths.length} paths = 404` : bad.join("; "));
  }

  // Case 15: nonexistent twin under each family -> 404 with not-found page, no-store, noindex
  {
    const paths = ["/entries/no-such-provider/x.md", "/providers/no-such/index.html.md", "/models/a/b/index.html.md"];
    const bad: string[] = [];
    for (const p of paths) {
      const res = await http("GET", p);
      const html = res.body.toString("utf8");
      if (res.status !== 404 || res.headers.get("cache-control") !== "no-store" || res.headers.get("x-robots-tag") !== "noindex" || !html.includes("Nothing at this address")) {
        bad.push(`${p} -> ${res.status} cc=${res.headers.get("cache-control")} robots=${res.headers.get("x-robots-tag")}`);
      }
    }
    check(15, "nonexistent twins -> 404 not-found page", bad.length === 0, bad.length === 0 ? "all 404 HTML no-store noindex" : bad.join("; "));
  }

  // Case 16: prototype pollution keys -> 404
  {
    const paths = ["/entries/__proto__/constructor.md", "/providers/__proto__/index.html.md", "/models/constructor/toString/index.html.md"];
    const bad: string[] = [];
    for (const p of paths) {
      const res = await http("GET", p);
      if (res.status !== 404) bad.push(`${p} -> ${res.status}`);
    }
    check(16, "__proto__/constructor keys -> 404", bad.length === 0, bad.length === 0 ? "all 404" : bad.join("; "));
  }

  // Case 17: HEAD on packed twin -> 200, no body, matching headers
  const fullPacked = await http("GET", TP);
  const etag = fullPacked.headers.get("etag") ?? "";
  {
    const head = await http("HEAD", TP);
    const sameHeaders = ["content-type", "content-length", "cache-control", "etag", "link", "x-content-type-options", "content-signal", "x-dataset-version"]
      .every((name) => head.headers.get(name) === fullPacked.headers.get(name));
    const ok = fullPacked.status === 200 && head.status === 200 && head.body.byteLength === 0 && sameHeaders;
    check(17, `HEAD ${TP}`, ok, `status=${head.status} bodyLen=${head.body.byteLength} sameHeaders=${sameHeaders}`);
  }

  // Case 18: If-None-Match (exact, W/, *, other)
  {
    const exact = await http("GET", TP, { "If-None-Match": etag });
    const weak = await http("GET", TP, { "If-None-Match": `W/${etag}` });
    const star = await http("GET", TP, { "If-None-Match": "*" });
    const other = await http("GET", TP, { "If-None-Match": '"00000000000000000000000000000000"' });
    const ok = exact.status === 304 && exact.body.byteLength === 0
      && weak.status === 304 && weak.body.byteLength === 0
      && star.status === 304 && star.body.byteLength === 0
      && other.status === 200 && Buffer.compare(other.body, fullPacked.body) === 0;
    check(18, "If-None-Match exact/weak/*/other", ok, `exact=${exact.status} weak=${weak.status} star=${star.status} other=${other.status}`);
  }

  // Case 19: Range: bytes=0-99 -> 200, whole twin
  {
    const ranged = await http("GET", TP, { Range: "bytes=0-99" });
    const ok = ranged.status === 200 && Buffer.compare(ranged.body, fullPacked.body) === 0;
    check(19, "Range ignored -> 200 whole twin", ok, `status=${ranged.status} bytes=${ranged.body.byteLength}/${fullPacked.body.byteLength}`);
  }

  // Case 20: POST, PUT, DELETE, OPTIONS -> 405 with Allow: GET, HEAD
  {
    const bad: string[] = [];
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
      const res = await http(method, TP);
      if (res.status !== 405 || res.headers.get("allow") !== "GET, HEAD") {
        bad.push(`${method} -> ${res.status} Allow=${JSON.stringify(res.headers.get("allow"))}`);
      }
    }
    check(20, "POST/PUT/DELETE/OPTIONS -> 405 Allow: GET, HEAD", bad.length === 0, bad.length === 0 ? "all 405 Allow: GET, HEAD" : bad.join("; "));
  }

  // Case 21: Host: provimux.providers.dev -> Provimux's 404 page
  {
    const res = await http("GET", TP, { Host: "provimux.providers.dev" });
    const html = res.body.toString("utf8");
    const ok = res.status === 404 && html.toLowerCase().includes("provimux");
    check(21, "Host: provimux.providers.dev -> 404", ok, `status=${res.status}`);
  }

  // Case 22: Host: www.providers.dev + X-Forwarded-Proto: https -> 301 to https://providers.dev + TP
  {
    const res = await http("GET", TP, { Host: "www.providers.dev", "X-Forwarded-Proto": "https" });
    const expected = `${SITE}${TP}`;
    const ok = res.status === 301 && res.headers.get("location") === expected;
    check(22, "Host: www.providers.dev -> 301 apex", ok, `status=${res.status} loc=${res.headers.get("location")}`);
  }

  // Case 23: Host: evil.example -> 200, Link uses https://providers.dev, no header names evil.example
  {
    const res = await http("GET", TP, { Host: "evil.example" });
    const expectedLink = `<${SITE}${packedPage}>; rel="canonical"`;
    const reflected = [...res.headers.entries()].filter(([, v]) => v.toLowerCase().includes("evil.example"));
    const ok = res.status === 200 && res.headers.get("link") === expectedLink && reflected.length === 0;
    check(23, "Host: evil.example -> Link canonical, zero reflection", ok, `status=${res.status} link=${res.headers.get("link")} reflected=${reflected.length}`);
  }

  // Case 24: HTML page with Accept: text/markdown -> 200 HTML, no Vary (served as file without Worker)
  {
    const pagePath = "/entries/openai/chat-latest";
    const res = await http("GET", pagePath, { Accept: "text/markdown" });
    const ok = res.status === 200
      && res.headers.get("content-type") === "text/html; charset=utf-8"
      && res.headers.get("vary") === undefined
      && res.headers.get("x-dataset-generated-at") === undefined;
    check(24, "page with Accept: text/markdown -> 200 HTML (no Worker)", ok, `status=${res.status} ct=${res.headers.get("content-type")} vary=${res.headers.get("vary") ?? "none"}`);
  }

  // Case 25: fixed static twins & llms.txt -> 200
  {
    const paths = ["/index.html.md", "/docs/api/index.html.md", "/articles/index.html.md", "/llms.txt"];
    const bad: string[] = [];
    for (const p of paths) {
      const res = await http("GET", p);
      if (res.status !== 200 || res.body.byteLength === 0) bad.push(`${p} -> ${res.status}`);
    }
    check(25, "fixed twins & llms.txt -> 200", bad.length === 0, bad.length === 0 ? "all 4 = 200" : bad.join("; "));
  }

  return results;
}
