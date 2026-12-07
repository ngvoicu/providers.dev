// node scripts/compare-twins.ts --before <dist-dir> --url <http://127.0.0.1:port> [--index <path>] [--concurrency <N>] [--packed-only] [--all-packed] [--timing]
// Start local `wrangler dev` with `--infer-origin-from-routes=false` on a spare loopback port (never 8317 or 8787)
// so Wrangler's dev proxy preserves real `Host` headers and does not rewrite canonical `Link` headers to 127.0.0.1.
// Compares all dataset markdown twins (/entries/, /providers/, /models/ = 7,697 addresses) served by a running local
// `wrangler dev` instance against the loose twin files of a baseline build (docs/design/dynamic-markdown-twins.md,
// section 9). Checks byte-for-byte body equality and every header in section 6's table. Exits 0 only on zero diffs.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { CONTENT_SIGNAL, MARKDOWN_TYPE } from "../src/core/agents.ts";
import { PUBLICATION_CACHE } from "../src/core/cache-control.ts";
import { SITE } from "../src/core/crawl.ts";
import type { Index } from "../src/core/entries.ts";
import { sitePages } from "../src/core/site-files.ts";
import { isPacked, PACKED_TWINS } from "../src/core/twin-packs.ts";
import { ROOT } from "./lib/files.ts";

const FORBIDDEN_PORTS = new Set([8317, 8787]);
const DATASET_FAMILIES = ["/entries/", "/providers/", "/models/"] as const;
const ABSENT_HEADERS = ["vary", "x-robots-tag", "x-dataset-generated-at", "access-control-allow-origin"] as const;
const ETAG_RE = /^"[0-9a-f]{32}"$/;

interface Options {
  before: string;
  url: string;
  index: string;
  concurrency: number;
  packedOnly: boolean;
  timing: boolean;
  checkBuildEtag: boolean;
}

function parseCli(argv: readonly string[]): Options {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      before: { type: "string" },
      url: { type: "string" },
      index: { type: "string" },
      concurrency: { type: "string" },
      "packed-only": { type: "boolean", default: false },
      timing: { type: "boolean", default: false },
      "all-packed": { type: "boolean", default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  if (!values.before || !values.url) {
    throw new Error("Usage: node scripts/compare-twins.ts --before <baseline-dist> --url <http://127.0.0.1:port> [--index <index.json>] [--concurrency 16] [--packed-only] [--all-packed] [--timing]");
  }
  const parsed = new URL(values.url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
  }
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost" && parsed.hostname !== "::1") {
    throw new Error(`Refusing non-loopback target host "${parsed.hostname}" in compare-twins.ts.`);
  }
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
  if (FORBIDDEN_PORTS.has(port)) {
    throw new Error(`Refusing forbidden port ${port}.`);
  }
  const concurrency = values.concurrency ? Number(values.concurrency) : 16;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 128) {
    throw new Error(`Invalid --concurrency "${values.concurrency}": expected integer in 1..128.`);
  }
  return {
    before: resolve(values.before),
    url: values.url.replace(/\/+$/, ""),
    index: resolve(values.index ?? join(ROOT, "data", "published", "site", "data", "index.json")),
    concurrency,
    packedOnly: values["packed-only"],
    timing: values.timing,
    checkBuildEtag: values["all-packed"],
  };
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx]!;
}

async function main(): Promise<void> {
  const opts = parseCli(process.argv.slice(2));
  const index = JSON.parse(readFileSync(opts.index, "utf8")) as Index;
  const { pages } = sitePages(index);
  const targets = pages.filter((page) => {
    if (!page.twin) return false;
    const addr = page.twin.address;
    if (!DATASET_FAMILIES.some((prefix) => addr.startsWith(prefix))) return false;
    if (opts.packedOnly && !isPacked(addr)) return false;
    return true;
  });

  const stats = { entries: 0, providers: 0, models: 0, encoded: 0, colons: 0, atSigns: 0, multiSlashEntries: 0 };
  for (const page of targets) {
    const addr = page.twin!.address;
    if (addr.startsWith("/entries/")) {
      stats.entries++;
      if (addr.slice("/entries/".length).split("/").length > 2) stats.multiSlashEntries++;
    } else if (addr.startsWith("/providers/")) stats.providers++;
    else if (addr.startsWith("/models/")) stats.models++;
    if (addr.includes("%")) stats.encoded++;
    if (addr.includes("%3A")) stats.colons++;
    if (addr.includes("%40")) stats.atSigns++;
  }

  const diffs: string[] = [];
  const timings: number[] = [];
  let cursor = 0;
  let checked = 0;
  let byteIdentical = 0;
  const started = performance.now();

  const worker = async (): Promise<void> => {
    for (;;) {
      const at = cursor++;
      if (at >= targets.length) return;
      const page = targets[at]!;
      const twin = page.twin!;
      const baselineFile = join(opts.before, twin.file);
      if (!existsSync(baselineFile)) {
        diffs.push(`${twin.address}: missing baseline file ${twin.file}`);
        continue;
      }
      const expected = readFileSync(baselineFile);
      const t0 = performance.now();
      const res = await fetch(`${opts.url}${twin.address}`, {
        headers: { "Accept-Encoding": "identity" },
        redirect: "manual",
      });
      const got = Buffer.from(await res.arrayBuffer());
      timings.push(performance.now() - t0);
      checked++;

      if (res.status !== 200) {
        diffs.push(`${twin.address}: status ${res.status} (expected 200)`);
        continue;
      }
      if (Buffer.compare(got, expected) !== 0) {
        diffs.push(`${twin.address}: body mismatch (expected ${expected.byteLength} bytes, got ${got.byteLength} bytes)`);
        continue;
      }
      byteIdentical++;

      const expectPacked = opts.checkBuildEtag || isPacked(twin.address, PACKED_TWINS);
      const problems: string[] = [];
      const ct = res.headers.get("content-type");
      if (ct !== MARKDOWN_TYPE) problems.push(`Content-Type=${JSON.stringify(ct)}`);
      const cl = res.headers.get("content-length");
      if (cl !== null && cl !== String(expected.byteLength)) problems.push(`Content-Length=${cl} (expected ${expected.byteLength})`);
      if (expectPacked && cl !== String(expected.byteLength)) problems.push(`missing/wrong Content-Length=${JSON.stringify(cl)}`);
      const cc = res.headers.get("cache-control");
      if (cc !== PUBLICATION_CACHE) problems.push(`Cache-Control=${JSON.stringify(cc)}`);
      const etag = res.headers.get("etag");
      const buildEtag = `"${createHash("sha256").update(expected).digest("hex").slice(0, 32)}"`;
      if (expectPacked) {
        if (etag !== buildEtag) problems.push(`ETag=${JSON.stringify(etag)} (expected ${buildEtag})`);
      } else if (!etag || !ETAG_RE.test(etag)) {
        problems.push(`ETag=${JSON.stringify(etag)}`);
      }
      const link = res.headers.get("link");
      const expectedLink = `<${SITE}${page.address}>; rel="canonical"`;
      if (link !== expectedLink) problems.push(`Link=${JSON.stringify(link)} (expected ${expectedLink})`);
      const xcto = res.headers.get("x-content-type-options");
      if (xcto !== "nosniff") problems.push(`X-Content-Type-Options=${JSON.stringify(xcto)}`);
      const cs = res.headers.get("content-signal");
      if (cs !== CONTENT_SIGNAL) problems.push(`Content-Signal=${JSON.stringify(cs)}`);
      const dv = res.headers.get("x-dataset-version");
      if (dv !== index.dataset_version) problems.push(`X-Dataset-Version=${JSON.stringify(dv)} (expected ${index.dataset_version})`);
      for (const name of ABSENT_HEADERS) {
        const value = res.headers.get(name);
        if (value !== null) problems.push(`unexpected ${name}=${JSON.stringify(value)}`);
      }
      if (problems.length > 0) diffs.push(`${twin.address}: ${problems.join(", ")}`);
    }
  };

  await Promise.all(Array.from({ length: opts.concurrency }, worker));
  const elapsedS = (performance.now() - started) / 1000;

  console.log(
    `Compared ${checked.toLocaleString("en-US")} / ${targets.length.toLocaleString("en-US")} twins `
    + `(entries ${stats.entries.toLocaleString("en-US")}, providers ${stats.providers.toLocaleString("en-US")}, models ${stats.models.toLocaleString("en-US")}; `
    + `encoded ${stats.encoded}, colons ${stats.colons}, @ ${stats.atSigns}, multi-slash entries ${stats.multiSlashEntries.toLocaleString("en-US")}) `
    + `in ${elapsedS.toFixed(2)} s.`,
  );
  console.log(`Byte-identical: ${byteIdentical.toLocaleString("en-US")} / ${targets.length.toLocaleString("en-US")}; unexpected diffs: ${diffs.length}.`);
  if (opts.timing && timings.length > 0) {
    const sorted = [...timings].sort((a, b) => a - b);
    console.log(
      `HTTP latency (ms, concurrency=${opts.concurrency}): min=${sorted[0]!.toFixed(2)} `
      + `p50=${percentile(sorted, 50).toFixed(2)} p95=${percentile(sorted, 95).toFixed(2)} `
      + `p99=${percentile(sorted, 99).toFixed(2)} max=${sorted.at(-1)!.toFixed(2)}.`,
    );
  }
  if (diffs.length > 0) {
    for (const diff of diffs.slice(0, 20)) console.error(`DIFF: ${diff}`);
    if (diffs.length > 20) console.error(`... and ${diffs.length - 20} more.`);
    process.exitCode = 1;
  }
}

await main();
