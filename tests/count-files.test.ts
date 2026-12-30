// The file count of a build (scripts/lib/count-files.ts, scripts/count-files.ts) on made-up folders: what is counted,
// in which part, and the three ranges: stated only below 80,000, a warning from 80,000, a failed build at 95,000.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BUNDLE_CODE_STOP, BUNDLE_CODE_WARN, BUNDLE_GZIP_WARN,
  BUNDLE_LIMIT, BUNDLE_STOP, BUNDLE_WARN, bundleCheck, bundleFailureMessage, bundleLevel, bundleVerdictOf,
  bundleWarningCommand, countFiles, countLine, countSummary, FILES_LIMIT, FILES_STOP, FILES_WARN,
  foreignInputs, gzipOfModules, ignoredBy, measureBundleDir, stopMessage,
  verdictOf, warningCommand, type BundleSize,
} from "../scripts/lib/count-files.ts";
import { placeBundle } from "../scripts/lib/bundle-files.ts";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";

const write = (dir: string, path: string, content = "x") => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), content);
};

/** Adds files to a made-up build until it holds `total` entry pages, 1,000 to a folder. */
function fillTo(dir: string, from: number, total: number): void {
  for (let i = from; i < total; i++) {
    if (i % 1000 === 0) mkdirSync(join(dir, "entries", `p${i / 1000}`), { recursive: true });
    writeFileSync(join(dir, "entries", `p${Math.floor(i / 1000)}`, `m${i}.html`), "");
  }
}

/** The script as the build runs it, over a made-up folder, without the bundle and with a summary file. */
function run(dir: string): { status: number | null; stdout: string; stderr: string; summary: string } {
  const summary = join(dir, "..", `summary-${Math.random().toString(36).slice(2)}.md`);
  writeFileSync(summary, "");
  const result = spawnSync(process.execPath, [join(ROOT, "scripts", "count-files.ts"), "--dist", dir, "--no-bundle"], { encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: summary, GITHUB_ACTIONS: "true" } });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, summary: readFileSync(summary, "utf8") };
}

describe("the file count", () => {
  it("has its three numbers in one place", () => {
    expect([FILES_WARN, FILES_STOP, FILES_LIMIT]).toEqual([80_000, 95_000, 100_000]);
  });

  it("counts what a deploy uploads: not _headers, _redirects, .assetsignore or what it names, and no folder", () => {
    const dir = join(tempDataDir(), "dist");
    write(dir, "_headers");
    write(dir, "_redirects");
    write(dir, ".assetsignore", "# comment\n\n.DS_Store\n/private/\n*.map\n");
    write(dir, ".DS_Store");
    write(dir, "entries/p/.DS_Store");
    write(dir, "private/a.json");
    write(dir, "_astro/app.js");
    write(dir, "_astro/app.js.map");
    write(dir, "entries/p/m.html");
    write(dir, "entries/p/m.md");
    write(dir, "providers/p/index.html");
    write(dir, "providers/p/index.html.md");
    write(dir, "snapshots/abc/data/meta.json");
    write(dir, "current.json");
    write(dir, "data/listings/p.json");
    write(dir, "provimux/index.html");
    write(dir, "provimux/index.html.md");
    write(dir, "teamvssolo/llms.txt");
    write(dir, "pi-cache-keeper/sitemap.xml");
    write(dir, "robots.txt");
    mkdirSync(join(dir, "empty"));
    expect(countFiles(dir)).toEqual({ total: 13, parts: { pages: 2, twins: 2, data: 3, "product sites": 4, other: 2 } });
  });

  it("refuses any file or directory symlink under dist/", () => {
    const fileDir = join(tempDataDir(), "dist");
    write(fileDir, "robots.txt");
    symlinkSync(join(fileDir, "robots.txt"), join(fileDir, "link.txt"));
    expect(() => countFiles(fileDir)).toThrow(/Symlink.*link\.txt/);

    const dirLink = join(tempDataDir(), "dist");
    write(dirLink, "data/secret.json");
    symlinkSync(join(dirLink, "data"), join(dirLink, "leak"), "dir");
    expect(() => countFiles(dirLink)).toThrow(/Symlink.*leak/);
    expect(run(dirLink).status).toBe(1);
  });

  it("reads .assetsignore as Wrangler does: a name at any depth, a path from the top, a folder with what it holds", () => {
    expect(ignoredBy(".DS_Store", "a/b/.DS_Store")).toBe(true);
    expect(ignoredBy("/robots.txt", "robots.txt")).toBe(true);
    expect(ignoredBy("/robots.txt", "a/robots.txt")).toBe(false);
    expect(ignoredBy("site/", "site/x/y.html")).toBe(true);
    expect(ignoredBy("site/", "site")).toBe(false);
    expect(ignoredBy("a/b", "a/b/c")).toBe(true);
    expect(ignoredBy("a/b", "x/a/b")).toBe(false);
    expect(() => ignoredBy("!keep.json", "keep.json")).toThrow(/negated/);
  });

  it("states a count under 80,000 and nothing more; warns from 80,000; fails the build at 95,000 with the count and the owner's decision", { timeout: 120_000 }, () => {
    const dir = join(tempDataDir(), "dist");
    fillTo(dir, 0, FILES_WARN - 1);
    expect(verdictOf(countFiles(dir).total)).toBe("ok");
    let result = run(dir);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("File count: 79,999 files of 100,000, 20,001 left (pages 79,999, twins 0, data 0, product sites 0, other 0).");
    expect(result.stdout).not.toContain("::warning");
    expect(result.summary).toContain("**79,999 files** of Cloudflare's 100,000 per deploy: 20,001 left.");

    fillTo(dir, FILES_WARN - 1, FILES_WARN);
    result = run(dir);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("::warning title=File count::80,000 files of 100,000. The build stops at 95,000.");

    fillTo(dir, FILES_WARN, FILES_STOP - 1);
    result = run(dir);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("::warning title=File count::94,999 files of 100,000.");

    fillTo(dir, FILES_STOP - 1, FILES_STOP);
    result = run(dir);
    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain("::warning");
    expect(result.stderr).toContain("This build has 95,000 files. Cloudflare's Workers Paid plan takes 100,000 per deploy, and this build stops at 95,000. Nothing was deployed: the live site stays as it is. The owner must decide what to do (docs/design/static-at-deploy.md, \"The file count\").");
    expect(result.stdout).toContain(`::error title=File count::${stopMessage(FILES_STOP)}`);
    expect(result.summary).toContain(`> ${stopMessage(FILES_STOP)}`);
  });

  it("says the same in the log and the summary, the bundle included", () => {
    const count = { total: 1549, parts: { pages: 1, twins: 0, data: 1450, "product sites": 70, other: 28 } };
    const bundle: BundleSize = { bytes: 1_215_713, gzip: 231_150, code: 61_440, data: 1_154_273, foreign: [] };
    expect(countLine(count, bundle)).toBe("File count: 1,549 files of 100,000, 98,451 left (pages 1, twins 0, data 1,450, product sites 70, other 28). The Worker's bundle: 1,187 KiB of 65,536 (226 KiB gzipped, 60 KiB code).");
    expect(countSummary(count, bundle)).toContain("| **Total** | **1,549** |");
    expect(countSummary(count, "the dry run of wrangler deploy failed")).toContain("The Worker's bundle: not measured (the dry run of wrangler deploy failed).");
    expect(warningCommand(80_000)).toBe("::warning title=File count::80,000 files of 100,000. The build stops at 95,000.");
  });

  it("gates uncompressed (56/64 MiB), code (96/128 KiB), and node_modules, with soft-only gzip observability warnings", () => {
    expect([BUNDLE_WARN, BUNDLE_STOP, BUNDLE_LIMIT]).toEqual([56 * 1024 * 1024, 64 * 1024 * 1024, 64 * 1024 * 1024]);
    expect(BUNDLE_GZIP_WARN).toBe(1_536 * 1024);
    expect([BUNDLE_CODE_WARN, BUNDLE_CODE_STOP]).toEqual([96 * 1024, 128 * 1024]);
    expect(BUNDLE_WARN / 1024).toBe(57_344);
    expect(bundleVerdictOf(BUNDLE_WARN - 1)).toBe("ok");
    expect(bundleVerdictOf(BUNDLE_WARN)).toBe("warn");
    expect(bundleVerdictOf(BUNDLE_STOP - 1)).toBe("warn");
    expect(bundleVerdictOf(BUNDLE_STOP)).toBe("stop");

    const ok: BundleSize = { bytes: 27_000 * 1024, gzip: 980 * 1024, code: 71 * 1024, data: 26_929 * 1024, foreign: [] };
    expect(bundleLevel(ok, 7041)).toBe("ok");
    expect(bundleLevel({ ...ok, bytes: BUNDLE_WARN - 1 }, 7041)).toBe("ok");
    expect(bundleLevel({ ...ok, bytes: BUNDLE_WARN }, 7041)).toBe("warn");
    expect(bundleLevel({ ...ok, bytes: BUNDLE_STOP - 1 }, 7041)).toBe("warn");
    expect(bundleLevel({ ...ok, bytes: BUNDLE_STOP }, 7041)).toBe("stop");
    // Single-stream gzip is observability/soft-warning only (Cloudflare retired the 3 MiB compressed limit).
    expect(bundleLevel({ ...ok, gzip: BUNDLE_GZIP_WARN - 1 }, 7041)).toBe("ok");
    expect(bundleLevel({ ...ok, gzip: BUNDLE_GZIP_WARN }, 7041)).toBe("warn");
    expect(bundleLevel({ ...ok, gzip: 3 * 1024 * 1024 }, 7041)).toBe("warn");
    expect(bundleLevel({ ...ok, gzip: 10 * 1024 * 1024 }, 7041)).toBe("warn");
    expect(bundleLevel({ ...ok, code: BUNDLE_CODE_WARN - 1 }, 7041)).toBe("ok");
    expect(bundleLevel({ ...ok, code: BUNDLE_CODE_WARN }, 7041)).toBe("warn");
    expect(bundleLevel({ ...ok, code: BUNDLE_CODE_STOP - 1 }, 7041)).toBe("warn");
    expect(bundleLevel({ ...ok, code: BUNDLE_CODE_STOP }, 7041)).toBe("stop");
    expect(bundleLevel({ ...ok, foreign: ["node_modules/zod/v4/index.js"] }, 7041)).toBe("stop");

    const warnCheck = bundleCheck({ ...ok, bytes: BUNDLE_WARN }, 7041);
    expect(warnCheck.warnings[0]).toContain("57,344 KiB");
    expect(warnCheck.warnings[0]).toContain("owner must decide");
    expect(bundleWarningCommand(warnCheck.warnings[0]!)).toMatch(/^::warning title=Worker bundle::57,344 KiB/);

    const stopCheck = bundleCheck({ ...ok, bytes: BUNDLE_STOP }, 7041);
    expect(stopCheck.stops[0]).toContain("65,536 KiB");
    expect(stopCheck.stops[0]).toContain("owner must decide");

    const gzipWarn = bundleCheck({ ...ok, gzip: 3 * 1024 * 1024 }, 7041);
    expect(gzipWarn.level).toBe("warn");
    expect(gzipWarn.stops).toEqual([]);
    expect(gzipWarn.warnings[0]).toContain("retired the 3 MiB compressed limit");
    expect(gzipWarn.warnings[0]).toContain("65,536 KiB uncompressed");

    const foreignCheck = bundleCheck({ ...ok, foreign: ["node_modules/zod/v4/index.js"] }, 7041);
    expect(foreignCheck.stops[0]).toContain("node_modules/zod/v4/index.js");
    expect(foreignCheck.stops[0]).toContain("owner approve");
  });

  it("gzips all modules as a single stream and detects node_modules metafile inputs", () => {
    const repeated = Buffer.from("{\"provider\":\"openai\",\"model\":\"gpt-6\"}\n".repeat(200), "utf8");
    const singleStream = gzipOfModules([repeated, repeated]);
    const separateSum = gzipOfModules([repeated]) + gzipOfModules([repeated]);
    expect(singleStream).toBeLessThan(separateSum);

    expect(foreignInputs({
      inputs: {
        "worker/index.ts": {},
        "src/core/query.ts": {},
        "node_modules/zod/v4/core.js": {},
        "../node_modules/pkg/a.js": {},
        "src\\node_modules\\win\\b.js": {},
      },
    })).toEqual(["../node_modules/pkg/a.js", "node_modules/zod/v4/core.js", "src/node_modules/win/b.js"]);

    const dir = tempDataDir();
    const out = join(dir, "out");
    write(out, "index.js", "export default {};\n");
    write(out, "data.txt", repeated.toString("utf8"));
    write(out, "index.js.map", "ignored");
    write(out, "README.md", "ignored");
    const meta = join(dir, "meta.json");
    writeFileSync(meta, JSON.stringify({ inputs: { "worker/index.ts": {}, "node_modules/zod/index.js": {} } }));
    const measured = measureBundleDir(out, meta);
    expect(measured.code).toBe(Buffer.byteLength("export default {};\n"));
    expect(measured.data).toBe(repeated.byteLength);
    expect(measured.bytes).toBe(measured.code + measured.data);
    expect(measured.gzip).toBe(gzipOfModules([repeated, Buffer.from("export default {};\n")]));
    expect(measured.foreign).toEqual(["node_modules/zod/index.js"]);
  });

  it("fails closed when wrangler deploy --dry-run fails unless --no-bundle is passed", () => {
    const base = tempDataDir();
    const dir = join(base, "dist");
    const bin = join(base, "bin");
    const summary = join(base, "summary.md");
    write(dir, "robots.txt", "User-agent: *\n");
    write(bin, "npx", "#!/bin/sh\necho 'simulated dry-run failure' >&2\nexit 1\n");
    chmodSync(join(bin, "npx"), 0o755);
    writeFileSync(summary, "");

    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      GITHUB_STEP_SUMMARY: summary,
      GITHUB_ACTIONS: "true",
    };
    const failed = spawnSync(process.execPath, [join(ROOT, "scripts", "count-files.ts"), "--dist", dir], { encoding: "utf8", env });
    const expected = bundleFailureMessage("the dry run of wrangler deploy failed: simulated dry-run failure");
    expect(failed.status).toBe(1);
    expect(failed.stdout).toContain("The Worker's bundle: not measured (the dry run of wrangler deploy failed).");
    expect(failed.stderr).toContain(expected);
    expect(failed.stdout).toContain(`::error title=Worker bundle::${expected}`);
    expect(readFileSync(summary, "utf8")).toContain(`> ${expected}`);

    // Missing --metafile after a zero exit also fails closed so the node_modules gate cannot be bypassed.
    write(bin, "npx", "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "npx"), 0o755);
    const noMeta = spawnSync(process.execPath, [join(ROOT, "scripts", "count-files.ts"), "--dist", dir], { encoding: "utf8", env });
    expect(noMeta.status).toBe(1);
    expect(noMeta.stderr).toContain("wrangler deploy did not emit a metafile");

    // Explicit --no-bundle skips Wrangler and succeeds for offline file-count checks.
    const optedOut = spawnSync(process.execPath, [join(ROOT, "scripts", "count-files.ts"), "--dist", dir, "--no-bundle"], { encoding: "utf8", env });
    expect(optedOut.status).toBe(0);
  });

  it("fails where worker/generated/ is not of the publication in data/published/, so that no deploy mixes two", async () => {
    // A checkout of its own: the code by links, a publication and the Worker's modules of it beside them.
    const root = tempDataDir();
    for (const name of ["scripts", "src", "node_modules"]) symlinkSync(join(ROOT, name), join(root, name));
    const dataDir = join(root, "data");
    await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    writeAuthored(dataDir);
    const publishAt = (at: string) => expect(publish({ dataDir, rootDir: ROOT, now: () => new Date(at), v3: true }).errors).toEqual([]);
    write(join(root, "dist"), "robots.txt", "User-agent: *\n");
    write(join(root, "bin"), "npx", "#!/bin/sh\nexit 1\n");
    chmodSync(join(root, "bin", "npx"), 0o755);
    const script = (...args: string[]) => spawnSync(process.execPath, ["--preserve-symlinks", "--preserve-symlinks-main", join(root, "scripts", "count-files.ts"), ...args], {
      encoding: "utf8", env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`, GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: join(root, "summary.md") },
    });
    const generated = join(root, "worker", "generated");
    mkdirSync(join(root, "worker"));

    publishAt("2026-11-22T12:00:00Z");
    placeBundle(join(dataDir, "published"), generated);
    expect(script().stderr).not.toContain("was not placed from");

    // Published again without placing: the same data, at another time.
    publishAt("2026-11-23T12:00:00Z");
    const stale = script();
    expect(stale.status).toBe(1);
    const message = /^.* was not placed from the publication in .*2026-11-23T12:00:00\.000Z\): publication\.txt, index\.txt, v3-meta\.txt missing or of another one\..*$/m.exec(stale.stderr)?.[0];
    expect(message).toContain(generated);
    expect(stale.stdout).toContain(`::error title=Worker bundle::${message}`);
    expect(readFileSync(join(root, "summary.md"), "utf8")).toContain(`> ${message}`);
    expect(script("--no-bundle").status).toBe(0);
  }, 60_000);
});
