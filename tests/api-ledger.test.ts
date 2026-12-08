import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { differences, ledgerRequests, parseLedger, record, serializeLedger, type Fetcher, type LedgerLine } from "../scripts/lib/api-ledger.ts";
import { tempDataDir } from "./helpers.ts";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

function stubWorker(routes: Record<string, { status?: number; headers?: Record<string, string>; body?: string }>): Fetcher {
  return {
    async fetch(request) {
      const url = new URL(request.url);
      const key = `${request.method} ${url.pathname}${url.search}`;
      const entry = routes[key] ?? routes[`${url.pathname}${url.search}`];
      if (!entry) return new Response("not found", { status: 404, headers: { "Content-Type": "text/plain" } });
      const etag = entry.headers?.ETag ?? entry.headers?.etag;
      if (request.method === "GET" && etag && request.headers.get("If-None-Match") === etag) {
        return new Response(null, { status: 304, headers: entry.headers });
      }
      return new Response(request.method === "HEAD" ? null : (entry.body ?? ""), {
        status: entry.status ?? 200,
        headers: entry.headers,
      });
    },
  };
}

describe("api-ledger", () => {
  it("records status, selected headers, bytes, sha256, and matching If-None-Match 304 responses", async () => {
    const worker = stubWorker({
      "/api/v2/meta": {
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "public, max-age=300",
          ETag: '"abc123"',
          "Access-Control-Allow-Origin": "*",
          "X-Dataset-Version": "d1",
          Date: "Tue, 08 Dec 2026 00:00:00 GMT",
        },
        body: '{"ok":true}',
      },
      "HEAD /api/v2/meta": {
        headers: { "Content-Type": "application/json; charset=utf-8", ETag: '"abc123"' },
      },
    });
    const lines = await record(worker, ["/api/v2/meta", "HEAD /api/v2/meta", "/missing"]);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toEqual({
      request: "/api/v2/meta",
      status: 200,
      headers: {
        "access-control-allow-origin": "*",
        "cache-control": "public, max-age=300",
        "content-type": "application/json; charset=utf-8",
        etag: '"abc123"',
        "x-dataset-version": "d1",
      },
      bytes: 11,
      sha256: sha('{"ok":true}'),
    });
    expect(lines[1]).toMatchObject({ request: "/api/v2/meta [If-None-Match]", status: 304, bytes: 0 });
    expect(lines[2]).toMatchObject({ request: "HEAD /api/v2/meta", status: 200, bytes: 0 });
    expect(lines[3]).toMatchObject({ request: "/missing", status: 404 });
    expect(parseLedger(serializeLedger(lines))).toEqual(lines);
  });

  it("fails on a changed body byte, header, status, or missing/extra request, and honors allowed prefixes", () => {
    const base: LedgerLine[] = [
      { request: "/api/v2/meta", status: 200, headers: { "content-type": "application/json", etag: '"a"' }, sha256: sha("one"), bytes: 3 },
      { request: "/_catalog/entries?limit=50", status: 200, headers: { "content-type": "application/json", etag: '"b"' }, sha256: sha("full"), bytes: 4 },
      { request: "/_catalog/entries?limit=50 [If-None-Match]", status: 304, headers: { etag: '"b"' }, sha256: sha(""), bytes: 0 },
      { request: "/_catalog/entries-other", status: 200, headers: {}, sha256: sha("x"), bytes: 1 },
    ];
    expect(differences(base, base)).toEqual([]);

    const bodyDiff = structuredClone(base);
    bodyDiff[0]!.sha256 = sha("two");
    expect(differences(base, bodyDiff)).toEqual([`SHA256 /api/v2/meta: ${sha("one")} -> ${sha("two")}`]);

    const headerDiff = structuredClone(base);
    headerDiff[0]!.headers.etag = '"z"';
    expect(differences(base, headerDiff)).toEqual(['HEADER /api/v2/meta [etag]: "\\"a\\"" -> "\\"z\\""']);

    const statusDiff = structuredClone(base);
    statusDiff[0]!.status = 503;
    expect(differences(base, statusDiff)).toEqual(["STATUS /api/v2/meta: 200 -> 503"]);

    const catalogDiff = structuredClone(base);
    catalogDiff[1]!.sha256 = sha("trim");
    catalogDiff[1]!.bytes = 4;
    catalogDiff[2]!.headers.etag = '"b2"';
    expect(differences(base, catalogDiff).length).toBe(2);
    expect(differences(base, catalogDiff, ["/_catalog/entries"])).toEqual([]);

    // Prefix matching must not hide sibling paths like /_catalog/entries-other.
    const siblingDiff = structuredClone(base);
    siblingDiff[3]!.sha256 = sha("y");
    expect(differences(base, siblingDiff, ["/_catalog/entries"])).toHaveLength(1);

    // Missing and extra requests fail.
    expect(differences(base, base.slice(1))).toEqual(["MISSING /api/v2/meta"]);
    expect(differences(base.slice(1), base)).toEqual(["EXTRA /api/v2/meta"]);
  });

  it("enumerates every provider, reading, entry, malformed query, private path, and sitemap from a publication", () => {
    const dir = tempDataDir();
    const dist = join(dir, "dist");
    const published = join(dir, "published");
    mkdirSync(join(published, "v2"), { recursive: true });
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(published, "v2", "meta.json"), JSON.stringify({
      dataset_version: "abcd1234",
      generated_at: "2026-12-08T00:00:00.000Z",
      directory: { providers: ["acme", "only-listing"] },
    }));
    writeFileSync(join(published, "v2", "index.json"), JSON.stringify({
      providers: [{ id: "acme" }],
      entries: [
        { provider: "acme", model: "alpha" },
        { provider: "acme", model: "vendor/beta:free" },
      ],
    }));
    writeFileSync(join(dist, "sitemap.xml"), "<sitemapindex/>");
    writeFileSync(join(dist, "sitemap-entries-1.xml"), "<urlset/>");

    const reqs = ledgerRequests(published, dist);
    expect(reqs).toEqual(expect.arrayContaining([
      "/api/v2/meta",
      "/api/v2/openapi.json",
      "/api/v2/docs/api",
      "/api/v2/examples.json",
      "/api/v2/providers/acme",
      "/api/v2/readings/acme",
      "/api/v2/readings/only-listing",
      "/api/v2/entries/acme/alpha",
      "/api/v2/entries/acme/vendor/beta%3Afree",
      "/api/v2/entries/acme/vendor%2Fbeta%3Afree",
      "/api/v2/entries?q=a&sort=name&limit=200",
      "/api/v2/entries?limit=201",
      "/data/v2/abcd1234-2026-12-08T000000.000Z/twins/0.pack",
      "/api/v1/meta",
      "/llms.txt",
      "/data/NOTICE.txt",
      "/sitemap.xml",
      "/sitemap-entries-1.xml",
      "/_catalog/entries",
    ]));
    expect(new Set(reqs).size).toBe(reqs.length);
  });
});
