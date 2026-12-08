// The worker-first build gate (scripts/lib/worker-first.ts): fails the build whenever an uploaded file in dist/
// outside FILES_FIRST answers at an address no WORKER_FIRST pattern matches (replacing fail-closed "/*").
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fileAddresses, uncoveredFiles, uncoveredMessage } from "../scripts/lib/worker-first.ts";
import { ROOT, tempDataDir } from "./helpers.ts";

const write = (dir: string, path: string, content = "x"): void => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), content);
};

describe("worker-first routing gate", () => {
  it("expands files to every address auto-trailing-slash answers at", () => {
    expect(fileAddresses("index.html").sort()).toEqual(["/", "/index.html"]);
    expect(fileAddresses("404.html").sort()).toEqual(["/404", "/404.html"]);
    expect(fileAddresses("docs/api/index.html").sort()).toEqual(["/docs/api", "/docs/api/", "/docs/api/index.html"]);
    expect(fileAddresses("robots.txt")).toEqual(["/robots.txt"]);
    expect(fileAddresses("data/v2/gen/twins/0.pack")).toEqual(["/data/v2/gen/twins/0.pack"]);
  });

  it("passes when every file outside FILES_FIRST is covered by WORKER_FIRST and ignores _headers/.assetsignore", () => {
    const dir = join(tempDataDir(), "dist");
    write(dir, "_headers");
    write(dir, "_redirects");
    write(dir, ".assetsignore", "*.map\n/ignored/\n");
    write(dir, "ignored/secret.txt");
    write(dir, "extra.map");
    write(dir, "index.html");
    write(dir, "index.html.md");
    write(dir, "404.html");
    write(dir, "robots.txt");
    write(dir, "sitemap.xml");
    write(dir, "sitemap-entries-1.xml");
    write(dir, "docs/api/index.html");
    write(dir, "evidence/index.html");
    write(dir, "calculator/index.html");
    write(dir, "calculator/index.html.md");
    write(dir, "data/v2/gen/twins/0.pack");
    write(dir, "provimux/index.html");
    write(dir, "site-shell/index.html");
    write(dir, "reference-content/docs/api/index.html");
    // Inside FILES_FIRST: allowed around the Worker.
    write(dir, "entries/openai/chat-latest.html");
    write(dir, "providers/openrouter/index.html");
    write(dir, "models/openai/gpt/index.html");
    write(dir, "articles/index.html");
    write(dir, "benchmarks/working-day/index.html");
    write(dir, "_astro/app.12345678.css");
    expect(uncoveredFiles(dir)).toEqual([]);
  });

  it("rejects any symlink under dist/ and fails count-files.ts", () => {
    const dir = join(tempDataDir(), "dist");
    write(dir, "robots.txt");
    symlinkSync(join(dir, "robots.txt"), join(dir, "uncovered-link.txt"));
    expect(() => uncoveredFiles(dir)).toThrow(/Symlink.*uncovered-link\.txt/);

    const run = spawnSync(process.execPath, [join(ROOT, "scripts", "count-files.ts"), "--dist", dir, "--no-bundle"], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_ACTIONS: "true" },
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("uncovered-link.txt");
  });

  it("reports any uploaded file outside FILES_FIRST that WORKER_FIRST does not cover and fails count-files.ts", () => {
    const dir = join(tempDataDir(), "dist");
    write(dir, "index.html");
    write(dir, "secret/index.html");
    write(dir, "public-extra.json");
    write(dir, "notes.html");
    expect(uncoveredFiles(dir)).toEqual(["notes.html", "public-extra.json", "secret/index.html"]);
    expect(uncoveredMessage(["secret/index.html"])).toContain("secret/index.html");
    expect(uncoveredMessage(["secret/index.html"])).toContain("Add a pattern");

    const run = spawnSync(process.execPath, [join(ROOT, "scripts", "count-files.ts"), "--dist", dir, "--no-bundle"], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_ACTIONS: "true" },
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("secret/index.html");
    expect(run.stderr).toContain("Add a pattern");
    expect(run.stdout).toContain("::error title=Worker-first routing::");
  });

  it.skipIf(!existsSync(join(ROOT, "dist", "index.html")))("covers every uploaded file outside FILES_FIRST in the real dist/ build", () => {
    expect(uncoveredFiles(join(ROOT, "dist"))).toEqual([]);
  });
});
