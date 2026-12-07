// node scripts/probe-twins.ts --url <http://127.0.0.1:port> [--step1] [--baseline <dist-dir>] [--timing]
// Start local `wrangler dev` with `--infer-origin-from-routes=false` on a spare loopback port (never 8317 or 8787)
// so Wrangler preserves `Host: provimux.providers.dev`, `www.providers.dev`, `evil.example` and canonical `Link` headers.
// Runs all 25 section-8 security & traversal regression cases (first 12 over both raw-path HTTP and raw TCP sockets)
// against a local `wrangler dev` instance on a spare loopback port (never 8317 or 8787).
// With --timing, also reports cold and warm local lookup timings for a sample entry, openrouter, and 500 twins.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { Index } from "../src/core/entries.ts";
import { sitePages } from "../src/core/site-files.ts";
import { v2Generation } from "../src/core/v2/routes.ts";
import { ROOT } from "./lib/files.ts";
import { rawHttpRequest, runLiveSecurityProbes } from "./lib/twin-security.ts";

const FORBIDDEN_PORTS = new Set([8317, 8787]);

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      url: { type: "string" },
      step1: { type: "boolean", default: false },
      baseline: { type: "string" },
      timing: { type: "boolean", default: false },
      index: { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });
  if (!values.url) {
    throw new Error("Usage: node scripts/probe-twins.ts --url <http://127.0.0.1:port> [--step1] [--baseline <dist-dir>] [--timing]");
  }
  const parsed = new URL(values.url);
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new Error(`Refusing non-loopback host "${parsed.hostname}".`);
  }
  const port = parsed.port ? Number(parsed.port) : 80;
  if (FORBIDDEN_PORTS.has(port)) throw new Error(`Refusing forbidden port ${port}.`);

  const indexPath = resolve(values.index ?? join(ROOT, "data", "published", "site", "data", "index.json"));
  const index = JSON.parse(readFileSync(indexPath, "utf8")) as Index;
  const generation = v2Generation(index);
  const twin = "/entries/openai/chat-latest.md";
  const packedTwin = values.step1 ? "/providers/openrouter/index.html.md" : twin;

  const expectedTwinBody = values.baseline
    ? readFileSync(join(resolve(values.baseline), "entries/openai/chat-latest.md"))
    : undefined;

  if (values.timing) {
    const samplePaths = ["/entries/openai/chat-latest.md", "/providers/openrouter/index.html.md"];
    for (const path of samplePaths) {
      const tCold = performance.now();
      const cold = await rawHttpRequest(parsed.hostname, port, "GET", path);
      const coldMs = performance.now() - tCold;
      const warmRuns: number[] = [];
      for (let i = 0; i < 20; i++) {
        const t0 = performance.now();
        const r = await rawHttpRequest(parsed.hostname, port, "GET", path);
        warmRuns.push(performance.now() - t0);
        if (r.status !== 200) throw new Error(`Timing probe ${path} returned ${r.status}`);
      }
      warmRuns.sort((a, b) => a - b);
      console.log(
        `TIMING ${path}: status=${cold.status} bytes=${cold.body.byteLength} `
        + `first=${coldMs.toFixed(2)}ms warm_min=${warmRuns[0]!.toFixed(2)}ms `
        + `warm_p50=${percentile(warmRuns, 50).toFixed(2)}ms warm_p95=${percentile(warmRuns, 95).toFixed(2)}ms`,
      );
    }
    const { pages } = sitePages(index);
    const pool = pages
      .filter((p) => p.twin && (values.step1 ? p.twin.address.startsWith("/providers/") || p.twin.address.startsWith("/models/") : p.twin.address.startsWith("/entries/")))
      .slice(0, 500)
      .map((p) => p.twin!.address);
    const batchMs: number[] = [];
    for (const path of pool) {
      const t0 = performance.now();
      const r = await rawHttpRequest(parsed.hostname, port, "GET", path);
      batchMs.push(performance.now() - t0);
      if (r.status !== 200) throw new Error(`500-twin probe ${path} returned ${r.status}`);
    }
    const sorted = [...batchMs].sort((a, b) => a - b);
    console.log(
      `TIMING batch(${pool.length}): first=${batchMs[0]!.toFixed(2)}ms `
      + `min=${sorted[0]!.toFixed(2)}ms p50=${percentile(sorted, 50).toFixed(2)}ms `
      + `p95=${percentile(sorted, 95).toFixed(2)}ms p99=${percentile(sorted, 99).toFixed(2)}ms max=${sorted.at(-1)!.toFixed(2)}ms`,
    );
  }

  const results = await runLiveSecurityProbes({
    host: parsed.hostname,
    port,
    generation,
    twin,
    packedTwin,
    ...(expectedTwinBody ? { expectedTwinBody } : {}),
    twinIsPacked: !values.step1,
  });

  let passed = 0;
  for (const r of results) {
    const mark = r.ok ? "PASS" : "FAIL";
    console.log(`${mark} #${String(r.id).padStart(2, "0")} ${r.label}: ${r.detail}`);
    if (r.ok) passed++;
  }
  console.log(`Security probes: ${passed}/${results.length} passed (mode=${values.step1 ? "step1" : "step2"}, generation=${generation}).`);
  if (passed !== results.length) process.exitCode = 1;
}

await main();
