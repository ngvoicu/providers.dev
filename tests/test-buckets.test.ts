// Every test file is in exactly one of the two buckets of vitest.config.ts, so none can drop out of a run unseen.
import { globSync, readFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { expect, it } from "vitest";
import config from "../vitest.config.ts";
import { ROOT } from "./helpers.ts";

type Project = { test: { name: string; include: string[]; exclude?: string[] } };
const projects = (config as { test: { projects: Project[] } }).test.projects.map(({ test }) => test);
const files = globSync("**/*.{test,spec}.*", { cwd: ROOT, exclude: ["node_modules", "dist", ".git"] });

it("puts every test file in exactly one bucket: `invariants`, or `pinned` by its name", () => {
  const inAny = (file: string, globs: readonly string[] = []) => globs.some((glob) => matchesGlob(file, glob));
  const buckets = (file: string) => projects.filter(({ include, exclude }) => inAny(file, include) && !inAny(file, exclude)).map(({ name }) => name);
  expect(files.length).toBeGreaterThan(100);
  for (const file of files) expect(buckets(file), file).toEqual([file.endsWith(".pinned.test.ts") ? "pinned" : "invariants"]);
});

it("runs both buckets in `npm run check`, and each of them by its own script", () => {
  const { scripts } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
  expect(projects.map(({ name }) => name)).toEqual(["invariants", "pinned"]);
  expect(scripts.check).toBe("npm run lint && npm run typecheck && npm run test");
  expect(scripts.test).toBe("vitest run");
  for (const { name } of projects) expect(scripts[`test:${name}`]).toBe(`vitest run --project ${name}`);
});
