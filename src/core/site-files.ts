// The pages of providers.dev as files (docs/design/static-at-deploy.md, section 1, "The files"): every page and its
// markdown twin, the address each answers at and the file under dist/ that holds it. Worked out from the index alone,
// once, by the data build (which lists an address taken twice in /api/v1/meta) and by the build that writes the files.
import { FIXED_PAGES } from "./crawl.ts";
import type { Index } from "./entries.ts";
import { entryHref, modelHref, providerHref } from "./format.ts";
import { modelsFor } from "./resources.ts";
import type { Issue } from "./schema.ts";

/** A file of the site: the address it answers at (as the site's links write it) and its path under dist/, unencoded. */
export interface SiteFile { address: string; file: string }
/** A page and its markdown twin; `twin` is null where its address is another page's. */
export interface SitePage extends SiteFile { twin: SiteFile | null }
/**
 * A file left out: an earlier file has its address (`by` is that page's address), or an earlier file's folder is the
 * same folder spelled in another case (`by` is that folder, as a path of the site ending in `/`).
 */
export interface TakenFile extends SiteFile { kind: "page" | "twin"; reason: "address" | "folder"; by: string }

/** A path of the site's address as a file holds it: each segment decoded, no leading slash. */
const decoded = (address: string): string => address.slice(1).split("/").map(decodeURIComponent).join("/");

/** The page at a canonical address (one ending in `/` is a folder's index.html; an entry's is `{address}.html`) and its twin. */
export function pageFiles(address: string): { page: SiteFile; twin: SiteFile } {
  if (address.endsWith("/")) {
    return { page: { address, file: `${decoded(address)}index.html` }, twin: { address: `${address}index.html.md`, file: `${decoded(address)}index.html.md` } };
  }
  return { page: { address, file: `${decoded(address)}.html` }, twin: { address: `${address}.md`, file: `${decoded(address)}.md` } };
}

/**
 * The names under which a file answers or would be overwritten: its address and its file, without the leading slash and
 * in lower case. Cloudflare's file layer keeps case, but a disk that does not (a Mac's) would write two such files as
 * one; and a request for `{x}.html` finds the page of `{x}`, so an entry whose id ends in `.html` or `.md` has the
 * address of another file.
 */
function names(file: SiteFile): string[] {
  const address = decoded(file.address.endsWith("/") ? `${file.address}index.html` : file.address);
  return [...new Set([address, file.file].map((name) => name.toLowerCase()))];
}

/**
 * Every page of the publication in the order of the sitemaps (the fixed pages, then `more`, the articles' addresses,
 * drafts included, then the providers, the models, the entries), each with its twin, and what is left out. The pages are placed first and the twins after them, so a page always
 * keeps its own address: where two files would answer at one address, the one that came second is left out.
 */
export function sitePages(index: Index, more: readonly string[] = []): { pages: SitePage[]; taken: TakenFile[] } {
  const addresses = [
    ...FIXED_PAGES,
    ...more,
    ...index.providers.map((provider) => providerHref(provider.id)),
    ...modelsFor(index).map((model) => modelHref(model.id)),
    ...index.entries.map((summary) => entryHref(summary.ref)),
  ];
  const owners = new Map<string, string>();
  /** Each folder a placed file is in, by its name in lower case: the folder as it is spelled. */
  const folders = new Map<string, string>();
  const taken: TakenFile[] = [];
  /**
   * Places a file where no earlier one has its names, and where no folder of its path is an earlier folder spelled in
   * another case (a disk that does not keep case would put it in that folder, under that spelling): true, or false and
   * the file listed as taken.
   */
  const place = (file: SiteFile, kind: TakenFile["kind"]): boolean => {
    const own = names(file);
    const parts = file.file.split("/").slice(0, -1);
    const dirs = parts.map((_, at) => parts.slice(0, at + 1).join("/"));
    const owner = own.map((name) => owners.get(name)).find((found) => found !== undefined);
    const folder = dirs.map((dir) => folders.get(dir.toLowerCase())).find((spelled, at) => spelled !== undefined && spelled !== dirs[at]);
    if (owner !== undefined || folder !== undefined) {
      taken.push({ ...file, kind, ...(owner !== undefined ? { reason: "address", by: owner } : { reason: "folder", by: `/${folder}/` }) });
      return false;
    }
    for (const name of own) owners.set(name, file.address);
    for (const dir of dirs) folders.set(dir.toLowerCase(), dir);
    return true;
  };
  const placed = addresses.flatMap((address) => {
    const { page, twin } = pageFiles(address);
    return place(page, "page") ? [{ page, twin }] : [];
  });
  const pages = placed.map(({ page, twin }) => ({ ...page, twin: place(twin, "twin") ? twin : null }));
  return { pages, taken };
}

/** What /api/v1/meta says of a file left out: one warning each, naming the address and the page that has it. */
export function takenIssues(taken: readonly TakenFile[]): Issue[] {
  return taken.map((item) => ({
    level: "warning",
    code: "page-address-taken",
    target: item.address,
    message: `${item.kind === "page" ? "The page" : "The markdown version of a page"} at ${item.address} is not built: ${item.reason === "address" ? `the page ${item.by} has the same address` : `its folder is ${item.by} spelled in another case, and a disk that does not keep case would write them as one`}. ${item.kind === "page" ? "Its entry stays in the API." : "The page itself is built."}`,
  }));
}
