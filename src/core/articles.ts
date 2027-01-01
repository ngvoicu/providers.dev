// The articles of providers.dev: long pieces on measurements, prices and the products, at /articles/ and
// /articles/{slug}/. An article is authored text, like a product site's page: it reads no dataset and is not in the
// API. Writers link to sources in the text or a figure caption. This module lists them at the article’s end.
//
// Astro compiles each article (src/pages/reference-content/articles/{slug}.astro, src/layouts/Article.astro) into the
// record below; scripts/finalize-site.ts checks it and stores it as JSON; the build puts it into the site's shell with
// every other page (src/core/pages.ts) and writes the feed. Nothing here reads a file or a request.
import { z } from "zod";
import { dayText, escapeHtml as e } from "./format.ts";

/** The section's address, its feed, and the folder the compiled articles are in (never served). */
export const ARTICLES = "/articles/";
export const ARTICLES_FEED = "/articles/feed.xml";
export const ARTICLES_COMPILED = "/reference-content/articles";
/** The day the section opened: the feed's date while it has no article. */
const FEED_SINCE = "2026-12-02";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const Day = z.string().regex(DAY, "a day, as YYYY-MM-DD");

/** What an evidence link points at, in the site's own words for its sources. */
export const EVIDENCE_KINDS = {
  entry: { label: "providers.dev", what: "a page of providers.dev: an entry, the evidence, the methodology" },
  measured: { label: "Measured", what: "a measurement: its raw result or its write-up" },
  documented: { label: "Documented", what: "the provider's own page" },
} as const;
export type EvidenceKind = keyof typeof EVIDENCE_KINDS;

export const ArticleSchema = z.strictObject({
  slug: z.string().regex(SLUG, "lower-case words joined by hyphens"),
  title: z.string().min(1),
  /** One or two sentences, for the list, the feed and a search result. */
  description: z.string().min(1),
  /** The standfirst under the title. */
  lead: z.string().min(1),
  /** The day it was published. Null only on a draft. */
  published: Day.nullable(),
  /** The day its text last changed after that, or null. */
  updated: Day.nullable(),
  /**
   * A draft is never in the build that is deployed (scripts/lib/article-drafts.ts). A build made with drafts, for a
   * writer's own screen, has it at its address and nowhere else: not listed, not in the feed, the sitemap or llms.txt.
   */
  draft: z.boolean(),
  /** What changed after publication, newest first. */
  changes: z.array(z.strictObject({ date: Day, text: z.string().min(1) })),
  toc: z.array(z.strictObject({ id: z.string(), label: z.string() })),
  body_html: z.string(),
  words: z.number().int().nonnegative(),
  minutes: z.number().int().positive(),
  /** How many places its evidence links name. */
  sources: z.number().int().nonnegative(),
}).refine((article) => article.draft || article.published !== null, "A published article states the day it was published (published).")
  .refine((article) => article.updated === null || (article.published !== null && article.updated >= article.published), "updated is a day on or after published.");
export type Article = z.infer<typeof ArticleSchema>;

/** What the layout gives of an article: its front matter and its text as Astro rendered it. */
export interface ArticleSource {
  slug: string; title: string; description: string; lead: string;
  published?: string | null; updated?: string | null; draft?: boolean;
  changes?: { date: string; text: string }[];
  /** Articles that cite a whole figure can explain their source links in their own words. */
  evidenceIntro?: string;
  html: string;
}

/** An article's address. */
export const articleHref = (slug: string): string => `${ARTICLES}${slug}/`;

/** The articles a reader is shown: published ones, the newest first, then by title. */
export function publishedArticles(articles: readonly Article[]): Article[] {
  return articles.filter((article) => !article.draft && article.published !== null)
    .sort((a, b) => (a.published! < b.published! ? 1 : a.published! > b.published! ? -1 : a.title.localeCompare(b.title)));
}

// ---- an article's text, finished

const strip = (html: string): string => html.replace(/<[^>]*>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();
const idOf = (text: string): string => text.toLowerCase().replace(/&[a-z#0-9]+;/gi, " ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const attribute = (attrs: string, name: string): string | null => {
  const match = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs);
  return match ? match[1]! : null;
};
const unescape = (text: string): string => text.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

class ArticleError extends Error {
  constructor(slug: string, message: string) { super(`Article ${slug}: ${message}`); }
}

/**
 * An article as the site shows it, from its text as written. It works out what a writer should not have to keep in
 * step by hand, and refuses what would leave a number without its proof:
 * - every `h2` and `h3` gets an id (from its words, where it has none); the `h2`s are the contents;
 * - figures and tables are numbered in order ("Figure 1", "Table 1"), and a reference to one (`<Ref to="…" />`) is
 *   written with its number;
 * - every evidence link (`<Ev>`) is checked: the first link to a place names it and the day it was read; the places
 *   are listed at the end, "The evidence", each with its kind, that day and the numbers it backs.
 */
export function finishArticle(source: ArticleSource): Article {
  const fail = (message: string): never => { throw new ArticleError(source.slug, message); };
  let html = source.html;

  // Headings: an id on each, the h2s as the contents.
  const ids = new Set<string>();
  const toc: Article["toc"] = [];
  html = html.replace(/<h([23])((?:\s[^>]*)?)>([\s\S]*?)<\/h\1>/g, (_whole, level: string, attrs: string, inner: string) => {
    const label = unescape(strip(inner));
    const id = attribute(attrs, "id") ?? idOf(label);
    if (!id) return fail(`a heading has no words to make its id from: ${inner}`);
    if (ids.has(id)) return fail(`two headings have the id "${id}"; give one an id of its own.`);
    ids.add(id);
    if (level === "2") toc.push({ id, label });
    return `<h${level}${attribute(attrs, "id") === null ? ` id="${id}"${attrs}` : attrs}>${inner}</h${level}>`;
  });

  // Figures and tables: numbered in order, each kind by itself.
  const labels = new Map<string, string>();
  const counts = { figure: 0, table: 0 };
  const numbered: string[] = [];
  html = html.replace(/<figure((?:\s[^>]*)?\sdata-number="(figure|table)"[^>]*)>/g, (_whole, attrs: string, kind: "figure" | "table") => {
    counts[kind] += 1;
    const label = `${kind === "figure" ? "Figure" : "Table"} ${counts[kind]}`;
    const id = attribute(attrs, "id") ?? `${kind}-${counts[kind]}`;
    if (ids.has(id)) return fail(`the id "${id}" is used twice.`);
    ids.add(id);
    labels.set(id, label);
    numbered.push(label);
    return `<figure${attribute(attrs, "id") === null ? ` id="${id}"` : ""}${attrs.replace(/\sdata-number="[a-z]+"/, "")}>`;
  });
  let at = 0;
  html = html.replace(/<b data-n><\/b>/g, () => {
    const label = numbered[at++];
    return label ? `<b>${label}.</b>` : fail("a caption has no figure to number.");
  });
  if (at !== numbered.length) fail("a numbered figure has no caption.");
  html = html.replace(/<a data-ref="([^"]*)"><\/a>/g, (_whole, id: string) => {
    const label = labels.get(id);
    return label ? `<a href="#${e(id)}">${label}</a>` : fail(`<Ref to="${id}" /> names no figure or table of the article.`);
  });

  const words = strip(html).split(" ").filter(Boolean).length;

  // Evidence links: one place per address, named and dated by the first link to it.
  interface Place { href: string; kind: EvidenceKind; source: string | null; date: string | null; backs: string[] }
  const places = new Map<string, Place>();
  html = html.replace(/<a class="ev"([^>]*)>([\s\S]*?)<\/a>/g, (_whole, attrs: string, inner: string) => {
    const href = attribute(attrs, "href");
    const kind = attribute(attrs, "data-ev");
    if (!href) return fail(`an evidence link has no address: ${strip(inner)}`);
    if (!kind || !(kind in EVIDENCE_KINDS)) return fail(`the evidence link to ${href} has no kind (entry, measured or documented).`);
    const place = places.get(href) ?? { href, kind: kind as EvidenceKind, source: null, date: null, backs: [] };
    if (place.kind !== kind) return fail(`the evidence links to ${href} are of two kinds, ${place.kind} and ${kind}.`);
    place.source ??= attribute(attrs, "data-source");
    place.date ??= attribute(attrs, "data-date");
    const backs = attribute(attrs, "data-backs") ?? e(unescape(strip(inner)));
    if (backs && !place.backs.includes(backs)) place.backs.push(backs);
    places.set(href, place);
    return `<a class="ev ev-${kind}" href="${href}" data-place="${[...places.keys()].indexOf(href) + 1}">${inner}</a>`;
  });
  const listed = [...places.values()].map((place) => {
    if (!place.source) return fail(`no evidence link to ${place.href} says what the place is (source="…").`);
    if (!place.date || !DAY.test(place.date)) return fail(`no evidence link to ${place.href} says the day it was read (date="YYYY-MM-DD").`);
    return { ...place, source: place.source, date: place.date };
  });
  // The link says what it leads to where a pointer rests on it; the list at the end says it in words.
  html = html.replace(/<a class="ev ev-[a-z]+" href="[^"]*" data-place="(\d+)">/g, (open, number: string) => {
    const place = listed[Number(number) - 1]!;
    return open.replace(/ data-place="\d+"/, ` title="${EVIDENCE_KINDS[place.kind].label}: ${place.source}, read ${place.date}"`);
  });
  if (listed.length > 0) {
    if (ids.has("evidence")) fail('the id "evidence" is the list of evidence at the end; give the heading another.');
    toc.push({ id: "evidence", label: "The evidence" });
    html += evidenceHtml(listed, source.evidenceIntro);
  }

  return ArticleSchema.parse({
    slug: source.slug, title: source.title, description: source.description, lead: source.lead,
    published: source.published ?? null, updated: source.updated ?? null, draft: source.draft ?? false,
    changes: [...(source.changes ?? [])].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)),
    toc, body_html: html, words, minutes: Math.max(1, Math.round(words / 230)), sources: listed.length,
  });
}

/** "one place", "4 places": the places an article's evidence links lead to. */
const placesText = (count: number): string => (count === 1 ? "one place" : `${count} places`);

/** The badge of an evidence kind, in the classes the site's sources already wear. */
const KIND_BADGE: Record<EvidenceKind, string> = { entry: "origin added", measured: "badge measured", documented: "badge documented" };

/** "The evidence": every place the article's evidence links lead to, in the order they first appear. */
function evidenceHtml(places: readonly { href: string; kind: EvidenceKind; source: string; date: string; backs: string[] }[], intro?: string): string {
  const rows = places.map((place) => `<tr><th data-label="Where to check"><a href="${place.href}">${place.source}</a></th><td data-label="Kind"><span class="${KIND_BADGE[place.kind]}">${EVIDENCE_KINDS[place.kind].label}</span></td><td data-label="Read" class="date">${place.date}</td><td data-label="What it backs" class="span-row">${place.backs.join(", ")}</td></tr>`).join("");
  const explanation = intro ? e(intro) : `An underlined number links to where it can be checked: <span class="ev-sample ev-entry">a page of providers.dev</span>, <span class="ev-sample ev-measured">a measurement</span> or <span class="ev-sample ev-documented">the provider's own page</span>. This article rests on ${placesText(places.length)}, in the order they appear:`;
  return `<section class="art-evidence"><h2 id="evidence">The evidence</h2><p>${explanation}</p><div class="scroll"><table class="facts stack-phone"><thead><tr><th>Where to check</th><th>Kind</th><th>Read</th><th>What it backs</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
}

// ---- the pages

/** A day of an article, as people read it, with the day itself for machines. */
const day = (value: string): string => `<time datetime="${e(value)}">${e(dayText(value))}</time>`;
const minutes = (article: Pick<Article, "minutes">): string => `${article.minutes} min read`;

const FEED_LINE = `<p class="hint article-feed">New articles are in the <a href="${ARTICLES_FEED}">feed</a> (Atom).</p>`;

/** One article in a list: its day, its title (a heading of the level the list stands at), what it is about, how long it reads. */
function listItem(article: Article, level: 2 | 3): string {
  return `<li><p class="article-when">${day(article.published!)}</p><div><h${level}><a href="${e(articleHref(article.slug))}">${e(article.title)}</a></h${level}><p>${e(article.description)}</p><p class="hint">${minutes(article)}</p></div></li>`;
}

/** /articles/: every published article, the newest first; "No articles yet" until there is one. */
export function articlesHtml(articles: readonly Article[]): string {
  const list = publishedArticles(articles);
  const body = list.length > 0
    ? `<ol class="article-list">${list.map((one) => listItem(one, 2)).join("")}</ol>`
    : `<div class="article-none"><p>No articles yet.</p><p class="hint">Until the first one: the <a href="/evidence/">evidence</a> lists every correction and evaluation, and the <a href="/docs/methodology/">methodology</a> says where each value comes from.</p></div>`;
  return `<div class="articles"><header class="prose"><h1>Articles</h1><p class="lead !mt-3">What providers.dev measured, what it costs and how it is known, written up. Every number links to where it can be checked: an entry's page, a measurement or the provider's own documentation.</p></header>${body}${FEED_LINE}</div>`;
}

/** An article's page: its contents beside it, its head, its text, what changed since, and where to read on. */
export function articleHtml(article: Article, articles: readonly Article[]): string {
  const links = article.toc.map((item) => `<a href="#${e(item.id)}">${e(item.label)}</a>`);
  const contents = article.toc.length > 1;
  const dates = article.published
    ? `${day(article.published)}${article.updated && article.updated !== article.published ? ` · updated ${day(article.updated)}` : ""}`
    : "Not published";
  const draft = article.draft ? `<p class="article-draft"><strong>Draft.</strong> In a local build only: not deployed, not listed, not in the feed.</p>` : "";
  const changes = article.changes.length > 0
    ? `<section class="article-changes"><h2 id="changes">Changes since publication</h2><ul>${article.changes.map((change) => `<li>${day(change.date)} ${e(change.text)}</li>`).join("")}</ul></section>`
    : "";
  const others = publishedArticles(articles).filter((other) => other.slug !== article.slug).slice(0, 3);
  const more = `<div class="article-more">${others.length > 0 ? `<h2 id="more">More articles</h2><ol class="article-list">${others.map((one) => listItem(one, 3)).join("")}</ol>` : ""}<p class="article-all"><a class="button" href="${ARTICLES}">All articles</a> <a class="button" href="${ARTICLES_FEED}">Feed</a></p></div>`;
  // The contents sit beside the text where there is room. Where there is not, they are folded under the head, a tap
  // away, so that the text starts on the first screen: a details element, which needs no script.
  return `<div class="article-page grid gap-10 lg:grid-cols-[13rem_minmax(0,1fr)]">${contents ? `<aside class="hidden lg:block"><nav class="toc" aria-label="On this page"><p>On this page</p>${links.join("")}</nav></aside>` : '<div class="hidden lg:block"></div>'}<article class="article min-w-0"><header class="article-head"><p class="crumbs"><a href="${ARTICLES}">Articles</a></p>${draft}<h1>${e(article.title)}</h1><p class="lead">${e(article.lead)}</p><p class="article-meta">By <a href="https://ngvoicu.dev/" rel="author">Gabriel Voicu</a> · ${dates} · ${minutes(article)}${article.sources > 0 ? ` · <a href="#evidence">${article.sources} ${article.sources === 1 ? "source" : "sources"}</a>` : ""}</p></header>${contents ? `<details class="toc-fold lg:hidden"><summary>On this page</summary><nav aria-label="On this page"><ul>${links.map((link) => `<li>${link}</li>`).join("")}</ul></nav></details>` : ""}<div class="article-body">${article.body_html}</div>${changes}${more}</article></div>`;
}

/** What an article's page adds to its head: the feed, and what a link preview reads of an article. */
export function articleHead(site: string, article: Article | null): string {
  const feed = `<link rel="alternate" type="application/atom+xml" title="providers.dev articles" href="${e(new URL(ARTICLES_FEED, site).toString())}">`;
  if (!article || !article.published) return feed;
  return `${feed}<meta property="article:published_time" content="${e(article.published)}"><meta property="article:modified_time" content="${e(article.updated ?? article.published)}"><meta property="article:author" content="https://ngvoicu.dev/">`;
}

// ---- the feed

const xml = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const instant = (value: string): string => `${value}T00:00:00Z`;

/** A picker (src/components/articles/Picker.astro): hidden until its script runs, which no feed reader does. */
const PICKER = /<fieldset\b[^>]*\bdata-picker\b[^>]*>[\s\S]*?<\/fieldset>/g;

/** Without the site's theme styles a feed reader would show both copies of each picture. */
const DARK_PICTURE = /<img\b[^>]*\sclass="art-dark"[^>]*>/g;

/**
 * An article's text as a feed carries it: every address in full, since a reader shows it away from its page, and no
 * picker, since a reader may drop the `hidden` that keeps it out of sight.
 */
function feedContent(article: Article, site: string): string {
  const base = new URL(articleHref(article.slug), site).toString();
  return article.body_html.replace(PICKER, "").replace(DARK_PICTURE, "").replace(/\s(href|src)="([^"]*)"/g, (_whole, name: string, value: string) => {
    let address = value;
    try { address = new URL(unescape(value), base).toString(); } catch { /* left as written */ }
    return ` ${name}="${e(address)}"`;
  });
}

/**
 * The feed of the published articles (Atom 1.0), the newest first, each with its whole text. Its date is that of the
 * newest change among them, so the file changes only when an article does; with no article, the day the section opened.
 */
export function atomFeed(articles: readonly Article[], site: string): string {
  const list = publishedArticles(articles);
  const at = (path: string): string => new URL(path, site).toString();
  const changed = (article: Article): string => article.updated ?? article.published!;
  const updated = list.map(changed).sort().at(-1) ?? FEED_SINCE;
  const entries = list.map((article) => {
    const url = at(articleHref(article.slug));
    return `  <entry>\n    <title>${xml(article.title)}</title>\n    <id>${xml(url)}</id>\n    <link rel="alternate" type="text/html" href="${xml(url)}"/>\n    <published>${instant(article.published!)}</published>\n    <updated>${instant(changed(article))}</updated>\n    <summary>${xml(article.description)}</summary>\n    <content type="html" xml:base="${xml(url)}">${xml(feedContent(article, site))}</content>\n  </entry>\n`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en">\n  <title>providers.dev articles</title>\n  <subtitle>What providers.dev measured, what it costs and how it is known. Every number links to where it can be checked.</subtitle>\n  <id>${xml(at(ARTICLES))}</id>\n  <link rel="self" type="application/atom+xml" href="${xml(at(ARTICLES_FEED))}"/>\n  <link rel="alternate" type="text/html" href="${xml(at(ARTICLES))}"/>\n  <updated>${instant(updated)}</updated>\n  <author>\n    <name>Gabriel Voicu</name>\n    <uri>https://ngvoicu.dev/</uri>\n  </author>\n${entries}</feed>\n`;
}
