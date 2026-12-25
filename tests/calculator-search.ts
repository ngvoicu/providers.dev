// The calculator's search over the published dataset.
import { join } from "node:path";
import { SEARCH_LIMIT, rankMatches, searchPaths } from "../src/core/calc-url.ts";
import type { SummaryJSON } from "../src/core/v3/contract.ts";
import { ROOT, askApi, depsFrom } from "./helpers.ts";

const deps = depsFrom(join(ROOT, "data", "published"));

/** One answer of the published API. */
export const ask = async (path: string): Promise<{ data: SummaryJSON[]; total: number }> => {
  const response = await askApi(path, deps);
  if (response.status !== 200) throw new Error(`${path}: ${response.status}`);
  return await response.json() as { data: SummaryJSON[]; total: number };
};

/** The search as the page's script runs it: the requests of searchPaths, answered by the API's own code, in rankMatches' order. */
export const search = async (typed: string): Promise<{ ids: string[]; total: number }> => {
  const pages = await Promise.all(searchPaths(typed).map(ask));
  return { ids: rankMatches(typed, pages.map((page) => page.data)).slice(0, SEARCH_LIMIT).map((row) => `${row.provider}/${row.model}`), total: pages[0]!.total };
};
