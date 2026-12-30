import { join } from "node:path";
import { expect } from "vitest";
import { loadProofDataset } from "../scripts/lib/proof-dataset.ts";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { MARK } from "../src/core/page-shell.ts";
import type { PageData, PageDeps } from "../src/core/pages.ts";
import { askApi, builtPage, depsFrom, type Deps, fetchReturning, fixtureUpstream, pageDataFrom, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";

export const shell = `<html><head><title>${MARK.title}</title><meta name="description" content="${MARK.description}">${MARK.head}</head><body><nav>${MARK.nav}</nav><main>${MARK.html}</main><footer>${MARK.dataset}</footer></body></html>`;
export const now = () => new Date("2026-11-14T12:00:00Z");

export interface PagesFixture {
  dataDir: string;
  deps: Deps;
  /** What the API answers over the publication. */
  api: (path: string) => Promise<Response>;
  /** What the pages are made from; a test hands `page` the same with some of it replaced. */
  data: ReturnType<typeof pageDataFrom>;
  pageDeps: (data?: PageData) => PageDeps;
  page: (path: string, data?: PageData) => Promise<Response>;
}

export async function initPagesFixture(): Promise<PagesFixture> {
  const dataDir = tempDataDir();
  await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
  writeAuthored(dataDir);
  expect(publish({ dataDir, rootDir: ROOT, now, v3: true }).errors).toEqual([]);
  const published = join(dataDir, "published");
  const deps = depsFrom(published);
  const api = (path: string) => askApi(path, deps);
  const data = pageDataFrom(published);
  const pageDeps = (from: PageData = data): PageDeps => ({
    data: from,
    shell: async () => new Response(shell),
    site: "https://providers.dev",
    now,
    withheld: deps.withheld,
    proofDataset: async () => loadProofDataset(published),
  });
  const page = (path: string, from?: PageData) => builtPage(path, pageDeps(from));
  return { dataDir, deps, api, data, pageDeps, page };
}
