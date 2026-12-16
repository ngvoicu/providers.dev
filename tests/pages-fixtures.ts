import { join } from "node:path";
import { expect } from "vitest";
import { loadProofDataset } from "../scripts/lib/proof-dataset.ts";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { MARK } from "../src/core/page-shell.ts";
import type { PageDeps } from "../src/core/pages.ts";
import { askApi, builtPage, depsFrom, type Deps, fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";

export const shell = `<html><head><title>${MARK.title}</title><meta name="description" content="${MARK.description}">${MARK.head}</head><body><nav>${MARK.nav}</nav><main>${MARK.html}</main><footer>${MARK.dataset}</footer></body></html>`;
export const now = () => new Date("2026-11-14T12:00:00Z");

export interface PagesFixture {
  dataDir: string;
  deps: Deps;
  api: (path: string) => Promise<Response>;
  pageDeps: (read?: (path: string) => Promise<Response>) => PageDeps;
  page: (path: string, read?: (path: string) => Promise<Response>) => Promise<Response>;
}

export async function initPagesFixture(): Promise<PagesFixture> {
  const dataDir = tempDataDir();
  await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
  writeAuthored(dataDir);
  expect(publish({ dataDir, rootDir: ROOT, now, v3: true }).errors).toEqual([]);
  const published = join(dataDir, "published");
  const deps = depsFrom(published);
  const api = (path: string) => askApi(path, deps);
  const pageDeps = (read = api): PageDeps => ({
    api: read,
    shell: async () => new Response(shell),
    site: "https://providers.dev",
    now,
    withheld: deps.withheld,
    proofDataset: async () => loadProofDataset(published),
  });
  const page = (path: string, read = api) => builtPage(path, pageDeps(read));
  return { dataDir, deps, api, pageDeps, page };
}
