// Raw HTTP/1.1 over a TCP socket, so no client library normalizes dot-segments, backslashes, or percent-encodings:
// what tests/twin-security.test.ts sends to a loopback server to probe the security & traversal cases of
// docs/design/dynamic-markdown-twins.md (section 8).
import { createConnection } from "node:net";

export interface RawHttpResponse {
  status: number;
  headers: Map<string, string>;
  body: Buffer;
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
