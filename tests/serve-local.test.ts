import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FORBIDDEN_PORTS, parseServeArgs, startLocalServer } from "../scripts/serve-local.ts";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { readBuildMeta } from "../scripts/lib/publication.ts";
import { noticeText } from "../src/core/notice.ts";
import { fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";

const SCRIPT = join(ROOT, "scripts", "serve-local.ts");

function runCli(args: readonly string[]) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 10_000,
  });
}

async function freePort(): Promise<number> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const port = await new Promise<number>((resolvePort, rejectPort) => {
      const probe = createServer();
      probe.once("error", rejectPort);
      probe.listen(0, "127.0.0.1", () => {
        const address = probe.address();
        if (!address || typeof address === "string") {
          probe.close(() => rejectPort(new Error("Expected TCP address")));
          return;
        }
        const chosen = address.port;
        probe.close((error) => (error ? rejectPort(error) : resolvePort(chosen)));
      });
    });
    if (!FORBIDDEN_PORTS.has(port)) return port;
  }
  throw new Error("Could not allocate an allowed ephemeral port.");
}

async function spawnCliServer(port: number, extraArgs: readonly string[] = []): Promise<{
  url: string;
  stop(signal?: NodeJS.Signals): Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}> {
  const child = spawn(process.execPath, [SCRIPT, "--port", String(port), ...extraArgs], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  const url = await new Promise<string>((resolveUrl, rejectUrl) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      rejectUrl(new Error(`Timed out waiting for readiness line.\nstdout: ${stdout}\nstderr: ${stderr}`));
    }, 10_000);
    const fail = (reason: string): void => {
      clearTimeout(timer);
      rejectUrl(new Error(`${reason}\nstdout: ${stdout}\nstderr: ${stderr}`));
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      const newline = stdout.indexOf("\n");
      if (newline === -1) return;
      const line = stdout.slice(0, newline).trim();
      const match = /^LISTENING (http:\/\/\S+)$/.exec(line);
      if (!match) {
        fail(`Unexpected readiness line: ${JSON.stringify(line)}`);
        return;
      }
      clearTimeout(timer);
      resolveUrl(match[1]!);
    });
    child.once("error", (error) => fail(error.message));
    child.once("exit", (code, signal) => fail(`Exited early with code=${code} signal=${signal}`));
  });

  const stop = (signal: NodeJS.Signals = "SIGTERM") => new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolveExit({ code: child.exitCode, signal: child.signalCode });
      return;
    }
    const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    child.once("exit", (code, exitSignal) => {
      clearTimeout(timer);
      resolveExit({ code, signal: exitSignal });
    });
    child.kill(signal);
  });

  return { url, stop };
}

describe("scripts/serve-local.ts", () => {
  it("refuses missing --port, forbidden ports 8317 and 8787, and invalid port values without binding", async () => {
    for (const [label, args, pattern] of [
      ["missing --port", [], /--port .*required/i],
      ["port 8317", ["--port", "8317"], /8317/],
      ["port 8787", ["--port", "8787"], /8787/],
      ["port 0", ["--port", "0"], /positive integer|1\.\.65535/i],
      ["port 65536", ["--port", "65536"], /1\.\.65535/],
      ["non-integer", ["--port", "12.5"], /positive integer/i],
      ["non-numeric", ["--port", "abc"], /positive integer/i],
    ] as const) {
      const result = runCli(args);
      expect(result.status, label).not.toBe(0);
      expect(result.stdout, label).toBe("");
      expect(result.stderr, label).toMatch(pattern);
    }

    expect(() => parseServeArgs(["--port", "-1"])).toThrow();
    expect(() => parseServeArgs(["--port=-1"])).toThrow(/positive integer/i);
    expect(() => parseServeArgs(["--port", "08317"])).toThrow(/positive integer/i);
    expect(() => parseServeArgs(["--port", "18501", "--host", ""])).toThrow(/--host/i);
    await expect(startLocalServer({ port: 8317 })).rejects.toThrow(/8317/);
    await expect(startLocalServer({ port: 8787 })).rejects.toThrow(/8787/);
  });

  it("serves real Worker v3 responses, conditional 304, HEAD, error codes, and exits cleanly on SIGTERM", async () => {
    const port = await freePort();
    const server = await spawnCliServer(port);
    try {
      expect(server.url).toBe(`http://127.0.0.1:${port}`);

      const metaRes = await fetch(`${server.url}/api/v3/meta`);
      expect(metaRes.status).toBe(200);
      expect(metaRes.headers.get("content-type")).toContain("application/json");
      expect(metaRes.headers.get("cache-control")).toBeTruthy();
      const etag = metaRes.headers.get("etag");
      expect(etag).toBeTruthy();
      const datasetVersion = metaRes.headers.get("x-dataset-version");
      const datasetGeneratedAt = metaRes.headers.get("x-dataset-generated-at");
      expect(datasetVersion).toBeTruthy();
      expect(datasetGeneratedAt).toBeTruthy();
      const metaBody = await metaRes.json() as { contract_version: number; dataset_version: string; generated_at: string };
      expect(metaBody.contract_version).toBe(3);
      expect(metaBody.dataset_version).toBe(datasetVersion);
      expect(metaBody.generated_at).toBe(datasetGeneratedAt);

      const notModified = await fetch(`${server.url}/api/v3/meta`, {
        headers: { "If-None-Match": etag! },
      });
      expect(notModified.status).toBe(304);
      expect(notModified.headers.get("etag")).toBe(etag);
      expect(await notModified.text()).toBe("");

      const expectedReading = readFileSync(join(ROOT, "data", "published", "v3", "readings", "openai.json"), "utf8");
      const readingRes = await fetch(`${server.url}/api/v3/readings/openai`);
      expect(readingRes.status).toBe(200);
      expect(readingRes.headers.get("content-type")).toContain("application/json");
      const readingEtag = readingRes.headers.get("etag");
      expect(readingEtag).toBeTruthy();
      const readingText = await readingRes.text();
      expect(readingText).toBe(expectedReading);
      const readingBody = JSON.parse(readingText) as {
        meta: { contract_version: number; dataset_version: string; generated_at: string };
        data: { provider: string; readings: unknown[] };
      };
      expect(readingBody.meta.contract_version).toBe(3);
      expect(readingBody.data.provider).toBe("openai");
      expect(readingBody.data.readings.length).toBeGreaterThan(0);

      const headRes = await fetch(`${server.url}/api/v3/readings/openai`, { method: "HEAD" });
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get("content-type")).toBe(readingRes.headers.get("content-type"));
      expect(headRes.headers.get("etag")).toBe(readingEtag);
      expect(headRes.headers.get("x-dataset-version")).toBe(datasetVersion);
      expect(await headRes.text()).toBe("");

      const missingApi = await fetch(`${server.url}/api/v3/does-not-exist`);
      expect(missingApi.status).toBe(404);
      expect((await missingApi.json() as { error: { code: string } }).error.code).toBe("not_found");

      const eliminatedV2 = await fetch(`${server.url}/api/v2/meta`);
      expect(eliminatedV2.status).toBe(404);

      const missingPage = await fetch(`${server.url}/no-such-route-for-serve-local`);
      expect(missingPage.status).toBe(404);

      const badQuery = await fetch(`${server.url}/api/v3/meta?unexpected=1`);
      expect(badQuery.status).toBe(400);
      expect((await badQuery.json() as { error: { code: string } }).error.code).toBe("invalid_parameters");

      const badMethod = await fetch(`${server.url}/api/v3/meta`, { method: "POST" });
      expect(badMethod.status).toBe(405);
      expect(badMethod.headers.get("allow")).toContain("GET");

      for (const retiredPath of ["/api/v1/meta", "/api.json", "/data/index.json"]) {
        const retiredRes = await fetch(`${server.url}${retiredPath}`);
        expect(retiredRes.status, retiredPath).toBe(410);
        expect((await retiredRes.json() as { error: { code: string } }).error.code, retiredPath).toBe("api_v1_retired");
      }

      const privateV3 = await fetch(`${server.url}/data/v3/meta.json`);
      expect(privateV3.status).toBe(404);

      for (const publicData of ["/data/LICENSE-models.dev.txt", "/data/NOTICE.txt", "/data/benchmarks/working-day.json"]) {
        const res = await fetch(`${server.url}${publicData}`);
        expect(res.status, publicData).toBe(200);
      }
    } finally {
      const exit = await server.stop("SIGTERM");
      expect(exit.code).toBe(0);
    }
  });

  it("serves a publication on its own, read-only, from its files alone", async () => {
    const dataDir = tempDataDir();
    await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    writeAuthored(dataDir);
    expect(publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-11-22T12:00:00Z"), v3: true }).errors).toEqual([]);
    const root = join(dataDir, "published");
    const folders = [root, ...readdirSync(root, { recursive: true, withFileTypes: true }).filter((item) => item.isDirectory()).map((item) => join(item.parentPath, item.name))];
    const setMode = (mode: number) => { for (const folder of folders) chmodSync(folder, mode); };
    setMode(0o555);
    try {
      const running = await startLocalServer({ port: 0, root });
      try {
        const file = (path: string) => readFileSync(join(root, path), "utf8");
        const answer = async (path: string) => {
          const response = await fetch(`${running.url}${path}`);
          expect(response.status, path).toBe(200);
          return response.text();
        };
        expect(await answer("/api/v3/meta")).toBe(file("v3/meta.json"));
        expect(await answer("/api/v3/readings/provider-02")).toBe(file("v3/readings/provider-02.json"));
        expect(await answer("/data/NOTICE.txt")).toBe(noticeText(readBuildMeta(root)));
        const total = (JSON.parse(file("v3/index.json")) as { entries: unknown[] }).entries.length;
        for (const path of ["/api/v3/entries", "/_catalog/entries"]) expect(JSON.parse(await answer(path)), path).toMatchObject({ total });
      } finally {
        await running.close();
      }
    } finally {
      setMode(0o755);
    }
  }, 60_000);

  it("says what is missing where the root holds no publication, or one that is not whole", async () => {
    const root = mkdtempSync(join(tmpdir(), "providers-dev-serve-local-"));
    try {
      await expect(startLocalServer({ port: 0, root })).rejects.toThrow(`No published dataset found under ${root}`);
      const published = join(root, "data", "published");
      mkdirSync(join(published, "v3"), { recursive: true });
      for (const part of ["build", "assets"]) symlinkSync(join(ROOT, "data", "published", part), join(published, part), "dir");
      copyFileSync(join(ROOT, "data", "published", "v3", "meta.json"), join(published, "v3", "meta.json"));
      await expect(startLocalServer({ port: 0, root })).rejects.toThrow("v3/index.json, which is not there.");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("returns 503 with Retry-After when a required published v3 asset is missing, also beside another publication's", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "providers-dev-serve-local-"));
    const published = join(tempRoot, "data", "published");
    const v3Dir = join(published, "v3");
    mkdirSync(v3Dir, { recursive: true });
    for (const part of ["build", "assets"]) symlinkSync(join(ROOT, "data", "published", part), join(published, part), "dir");
    copyFileSync(join(ROOT, "data", "published", "v3", "meta.json"), join(v3Dir, "meta.json"));
    copyFileSync(join(ROOT, "data", "published", "v3", "index.json"), join(v3Dir, "index.json"));
    const earlier = join(tempRoot, "dist", "data", "v3", "0000000000000000-20260101T000000000Z", "readings");
    mkdirSync(earlier, { recursive: true });
    copyFileSync(join(ROOT, "data", "published", "v3", "readings", "openai.json"), join(earlier, "openai.json"));

    const running = await startLocalServer({ port: 0, root: tempRoot });
    try {
      const res = await fetch(`${running.url}/api/v3/readings/openai`);
      expect(res.status).toBe(503);
      expect(res.headers.get("retry-after")).toBeTruthy();
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect((await res.json() as { error: { code: string } }).error.code).toBe("snapshot_incomplete");
    } finally {
      await running.close();
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
