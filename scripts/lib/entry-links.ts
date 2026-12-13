// The links to entry pages in a built site, each checked against the files the build wrote: an `/entries/…` address
// with no file answers 404. Every page and markdown twin under dist/ is read, whoever made it (the pages of the data,
// the articles, the template build's pages): a link in HTML (`href="/entries/…"`, or the site's address in full) and
// a link in markdown (`](https://providers.dev/entries/…)`, or `](<…>)` where the address has a space or a bracket,
// src/core/markdown.ts). scripts/lib/build-pages.ts stops the build on any such link, but one to a page left out
// because another page has its address, which the build warns of (src/core/site-files.ts, page-address-taken).
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { SITE } from "../../src/core/crawl.ts";

/** A link to an entry page that is not built: the file it is in, under dist/, and the address as the file writes it. */
export interface DeadLink { file: string; href: string }

const site = SITE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The link targets of a page: an attribute href, HTML-escaped. */
const HTML_LINK = new RegExp(`href="((?:${site})?/entries/[^"]*)"`, "g");
/** The link targets of a twin: plain, or in angle brackets (src/core/markdown.ts, linkTarget). */
const MARKDOWN_LINK = new RegExp(`\\]\\((?:<((?:${site})?/entries/[^>]*)>|((?:${site})?/entries/[^)\\s]*))\\)`, "g");

const unescape = (text: string): string =>
  text.replace(/&(?:#39|quot|lt|gt|amp);/g, (entity) => ({ "&#39;": "'", "&quot;": '"', "&lt;": "<", "&gt;": ">", "&amp;": "&" })[entity]!);

/** The address a link names, as the site's links write it: no origin, query or fragment. */
export const linkAddress = (href: string): string => href.replace(/^https?:\/\/[^/]+/, "").replace(/[?#].*$/, "");

/** The files an address answers with, under dist/: the file itself, or its `.html` (a folder's address, its index.html). */
function filesOf(href: string): string[] {
  const path = linkAddress(href);
  let decoded: string;
  try {
    decoded = path.slice(1).split("/").map(decodeURIComponent).join("/");
  } catch {
    return [];
  }
  return path.endsWith("/") ? [`${decoded}index.html`] : [decoded, `${decoded}.html`];
}

/** Every link to an entry page in the built site at `dist` that no built file answers. Names are compared as written: Cloudflare's file layer keeps case. */
export function deadEntryLinks(dist: string): DeadLink[] {
  const files = new Set<string>();
  const pages: string[] = [];
  for (const item of readdirSync(dist, { recursive: true, withFileTypes: true })) {
    if (!item.isFile()) continue;
    const file = relative(dist, join(item.parentPath, item.name)).split(sep).join("/");
    files.add(file);
    if (file.endsWith(".html") || file.endsWith(".md")) pages.push(file);
  }
  const dead: DeadLink[] = [];
  for (const file of pages.sort()) {
    const text = readFileSync(join(dist, file), "utf8");
    if (!text.includes("/entries/")) continue;
    const hrefs = file.endsWith(".md")
      ? [...text.matchAll(MARKDOWN_LINK)].map((match) => (match[1] ?? match[2])!)
      : [...text.matchAll(HTML_LINK)].map((match) => unescape(match[1]!));
    for (const href of new Set(hrefs)) if (!filesOf(href).some((candidate) => files.has(candidate))) dead.push({ file, href });
  }
  return dead;
}
