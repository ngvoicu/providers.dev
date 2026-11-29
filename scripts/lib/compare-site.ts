// The comparison of the switch (docs/design/static-at-deploy.md, section 6): the addresses asked of the site before and
// after, and what may differ between the two answers. The running of it is scripts/compare-site.ts; everything here
// is pure, over the answers and the published index.
import { isDeepStrictEqual } from "node:util";
import { gunzipSync } from "node:zlib";
import { modelsFor } from "../../src/core/api.ts";
import type { Index } from "../../src/core/entries.ts";
import { entryHref, modelHref, providerHref } from "../../src/core/format.ts";
import { CACHE_EVALUATION_PARAMS, CORRECTION_PARAMS, LIMIT_EVALUATION_PARAMS, LISTING_PARAMS, MODEL_PARAMS, PARAMS, PROVIDER_PARAMS, SORT_KEYS, type ParamDoc } from "../../src/core/query.ts";
import { DOCUMENTS } from "../../src/core/resources.ts";
import { servedWithoutWorker } from "../../src/core/served-pages.ts";
import { sitePages } from "../../src/core/site-files.ts";

export const SITE_HOST = "providers.dev";

/** The families of section 6's table, in the order they are asked. */
export const FAMILIES = ["pages", "twins", "api-object", "api-lists", "programs", "exports", "crawlers", "redirects", "products"] as const;
export type Family = (typeof FAMILIES)[number];

/** One request: asked of both sites alike. `proto` is what the edge would say in X-Forwarded-Proto. */
export interface Ask {
  family: Family;
  path: string;
  host?: string;
  method?: string;
  headers?: Record<string, string>;
  proto?: "https" | "http";
  /** Who asks it this way, for the programs' own requests. */
  who?: string;
  /** The page whose file a 200 must be (a page, a twin), as a path under dist/. */
  file?: string;
  /** Asked again with the ETag each site gave, as a client that holds the answer: 304 expected of both. */
  conditional?: boolean;
}

/** An answer as it came, headers in lower case, the body as bytes (never decoded). */
export interface Answer { status: number; headers: Record<string, string>; body: Buffer }

/** The rows of the table of allowed differences (section 6, "What may differ, and why"). */
export const ROWS = {
  footer: "Footer's dataset lines; Pi's \"last checked\"; two lines of the twin's front matter: home page only (D3)",
  lists: "/providers/, /models/, /evidence/: every row (D2)",
  query: "A list page with a query: the plain page (D2)",
  markdown: "Markdown by Accept or ?format=markdown on an entry, provider or model page: HTML, no Vary: Accept (D1)",
  link: "Link header of an entry, provider or model page: none; both links are in the page's head",
  redirect: "Slash and encoding redirects in the three families: 307",
  hosts: "www, http and product hosts, in the three families: 200, canonical to https://providers.dev/… (D4)",
  missing: "A missing address in the three families: 404.html, the family's five minutes, no X-Robots-Tag",
  post: "POST to a page of the three families: 405",
  etag: "ETag of a page: the file's hash; of an API answer: made from version, path and query",
  dataGone: "/data/providers/{id}.json, /data/index-parts/…, /data/sitemaps/…: 404 (D5)",
  gzip: "The gzip exports: Content-Encoding: gzip (to a client that takes it; Vary: Accept-Encoding); the body after decoding is the same",
  astro: "/_astro/ file that does not exist: 404 with the year's lifetime",
  publication: "X-Dataset-Generated-At of an entry, provider or model page: none; the publication time is on the home page and in /api/v1/meta (a built file names nothing of the publication)",
  shards: "Entry shards close at 40 entries or 256 KB (section 2.2): the `shard` of a summary, and which file of /data/entries/{provider}/ holds an entry, change for the providers with large entries; every entry is the same, in another file",
  openapiGzip: "The descriptions of /api/v1/catalog and /api.json in the OpenAPI document and on the API's page: they say each is sent gzip to a client that takes it, with Vary: Accept-Encoding (review of task 5, point 6)",
  newData: "/data/facets.json and /data/openapi.json: 200, files of the build passed through (accepted in the review of task 5)",
  version: "The dataset version (in `meta`, X-Dataset-Version, /data/NOTICE.txt, llms.txt): it is a hash of every summary, `shard` included, so the shard cap changes it; the report counts the summaries that differ in anything but `shard`",
} as const;
export type Row = keyof typeof ROWS;

/**
 * What differs that the table does not name, each with its cause. Not allowed by the table: the report lists them
 * apart from the faults, for the owner to accept as rows or to have fixed. `local` is not of the site at all.
 */
export const NOTES = {
  assetNames: "The hashed names of the stylesheet and the shell's scripts in /_astro/ (task 2 changed the CSS and the home page's script): every page's head names the new ones, and the old files are gone",
  noscript: "The home page's sentence for a browser without JavaScript: filters, sorting and further pages need it (task 2, D2)",
  methodology: "The methodology's two sentences on where the failed import and Pi's last check are said (task 2, with D3)",
  fileHeaders: "X-Content-Type-Options: nosniff and Content-Signal on every file the Worker passes through as it is (robots.txt, icons, the product sites' files): the `/*` rule of the design's _headers (section 4)",
  notFound: "A missing address outside the three families: 404.html, one page for all: no navigation mark, and HTML to an Accept or ?format=markdown that asks for markdown (section 4: \"anything else: 404.html\")",
  astroHosts: "/_astro/ on www and over plain http: 200 with the file instead of a 301 to https://providers.dev (the file layer answers it before the Worker, as it does the three families under D4)",
  oldFault: "An answer of the old Worker that was a fault: `//` answered 503 (the catalog unavailable); after, 301 to /",
  gzDownload: "/data/index.json.gz and /data/catalog.json.gz: the same text when decoded (but each summary's `shard`, row of the shards), compressed otherwise: before, one gzip of the whole text (which named the publication) stored as a file; after, the export's gzip the Worker sends, a stored head, the stored rest and a trailer",
  local: "Not of the site: wrangler dev makes a file's ETag from its path and modification time, not its content, so the same file built in two folders has two ETags (Cloudflare's is of the content)",
} as const;
export type Note = keyof typeof NOTES;

/** Headers that say nothing of the site: the connection, the local server, the body's length (the body is compared). */
const IGNORED = new Set(["date", "connection", "keep-alive", "transfer-encoding", "content-length", "server", "cf-cache-status", "cf-ray"]);

/** A difference: an aspect of the answer (status, a header, the body), the row that allows it, the note that explains it; a fault where both are null. */
export interface Difference { aspect: string; before: string; after: string; row: Row | null; note: Note | null }

const isFamilyPath = (path: string): boolean => servedWithoutWorker(path) && !path.startsWith("/_astro/");
/** The data files that go with task 5 (D5): the providers' files, the index in parts, the sitemaps among the data. */
const isDataGone = (path: string): boolean => /^\/data\/(providers|index-parts|sitemaps)\//.test(path);
/** The gzip downloads of /data/. */
const DOWNLOAD = /^\/data\/(index|catalog)\.json\.gz$/;
/** The exports passed on as stored gzip (section 2.2). */
const isExport = (path: string): boolean => ["/api.json", "/api/v1/catalog", "/data/catalog.json", "/data/index.json"].includes(path);
/** An answer with its body decoded, where it came gzip. */
function decoded(answer: Answer): Answer {
  if (answer.headers["content-encoding"] !== "gzip") return answer;
  try {
    return { ...answer, body: gunzipSync(answer.body) };
  } catch {
    return answer;
  }
}
const pathOf = (path: string): string => path.split("?")[0]!;
const contentType = (answer: Answer): string => answer.headers["content-type"] ?? "";
const isJson = (answer: Answer): boolean => /json/.test(contentType(answer));
const isPageType = (answer: Answer): boolean => /text\/(html|markdown)/.test(contentType(answer));

/** The parts of a page that the table allows to change (row "footer"), taken out of an HTML page or its markdown. */
export function withoutPublication(text: string): string {
  return text
    // The footer's Dataset column: its lines and the anchor the other pages link to.
    .replace(/<div(?: id="dataset")?><h2>Dataset<\/h2><ul class="space-y-1">[\s\S]*?<\/ul><\/div>/, "<div>[dataset]</div>")
    .replace(/\n## Dataset\n\n[\s\S]*?\n\n(?=## )/, "\n## Dataset\n\n[dataset]\n\n")
    // The markdown's front matter: the publication's version and time.
    .replace(/^dataset_(version|generated_at): .*\n/gm, "")
    // Pi's marks: when the feed was last checked, and a failed import.
    .replace(/ Last checked \d{4}-\d\d-\d\d \d\d:\d\d UTC: unchanged since the fetch\./g, "")
    .replace(/<span title="Pi(?:'|&#39;)s feed was checked again[^"]*">Last checked <span class="date" title="[^"]*">[^<]*<\/span>, unchanged<\/span>/g, "")
    .replace(/ Last checked \d{4}-\d\d-\d\d, unchanged/g, "");
}

/** The hashed names of Astro's files (note "assetNames"). */
export const withoutAssetNames = (text: string): string => text.replace(/\/_astro\/([\w.-]+?)\.[\w-]{8}\.(css|js)\b/g, "/_astro/$1.[hash].$2");

/** The methodology's two sentences that say where the failed import and Pi's last check are said (note "methodology"). */
export const withoutMethodologyWords = (text: string): string => text
  .replace(/(?:the home page(?:'|&#39;|\\u0027)s footer|the footer)(?= and (?:<code>|`)\/api\/v1\/meta(?:<\/code>|`) report the failed import)/g, "[footer]")
  .replace(/The page dates Pi(?:'|&#39;|\\u0027)s data[\s\S]*?the last good catalog stays published(?:, with its date)?\./g, "[pi dates]");

/** The home page's sentence for a browser without JavaScript (note "noscript"). */
export const withoutNoscript = (text: string): string => text.replace(/<noscript><p class="note mt-3">[^<]*<\/p><\/noscript>/g, "<noscript>[noscript]</noscript>");

/** The shard of each summary (row "shards"). */
export const withoutShards = (text: string): string => text.replace(/"shard":\d+/g, '"shard":[n]');

/** The two sentences on gzip in the descriptions of the catalog and /api.json (row "openapiGzip"): JSON, HTML, markdown. */
export const withoutGzipWords = (text: string): string => text.replace(/ Sent gzip-compressed \((?:`|<code>)Content-Encoding: gzip[\s\S]*?(?=<\/p>|\n|")/g, "");

/** The normalizations of a body, each with the row or the note it stands for, in the order they are applied. */
const NORMALIZERS: readonly { fix: (text: string) => string; row?: Row; note?: Note }[] = [
  { fix: withoutPublication, row: "footer" },
  { fix: withoutShards, row: "shards" },
  { fix: withoutGzipWords, row: "openapiGzip" },
  { fix: withoutAssetNames, note: "assetNames" },
  { fix: withoutMethodologyWords, note: "methodology" },
  { fix: withoutNoscript, note: "noscript" },
];

/** Which normalizations make two bodies equal, each one needed; null where all of them together do not. */
function explained(before: string, after: string): (typeof NORMALIZERS)[number][] | null {
  const apply = (text: string, set: readonly (typeof NORMALIZERS)[number][]): string => set.reduce((value, item) => item.fix(value), text);
  if (apply(before, NORMALIZERS) !== apply(after, NORMALIZERS)) return null;
  return NORMALIZERS.filter((item) => {
    const without = NORMALIZERS.filter((other) => other !== item);
    return apply(before, without) !== apply(after, without);
  });
}

/** The page's row links, for the lists that are built whole: every row before must be a row after. */
const rowLinks = (text: string): Set<string> => new Set([...text.matchAll(/(?:href="|\]\()(?:https:\/\/providers\.dev)?(\/(?:providers|models|entries)\/[^")\s?]+)(?=[")])/g)].map((match) => match[1]!));

/** What a page's head says to a search engine: its canonical, robots, title and description. */
export interface Seo { canonical: string | null; robots: string | null; title: string | null; description: string | null }
export function seoOf(html: string): Seo {
  const pick = (re: RegExp): string | null => re.exec(html)?.[1] ?? null;
  return {
    canonical: pick(/<link rel="canonical" href="([^"]*)"/),
    robots: pick(/<meta name="robots" content="([^"]*)"/),
    title: pick(/<title>([^<]*)<\/title>/),
    description: pick(/<meta name="description" content="([^"]*)"/),
  };
}

/** Compares two answers to one request: every difference, each with the row that allows it or the note that explains it. */
export function compare(ask: Ask, given: Answer, got: Answer, context: { notFound: Buffer; entryBefore?: (ref: string) => string | undefined; versions?: { before: string; after: string } }): Difference[] {
  // Bodies are compared as a client reads them: a gzip body decoded.
  const zipped = got.headers["content-encoding"] === "gzip" && given.headers["content-encoding"] !== "gzip";
  const before = decoded(given);
  let after = decoded(got);
  const differences: Difference[] = [];
  // The after build's dataset version, read as the before build's (row "version").
  const versions = context.versions;
  if (versions && versions.before !== versions.after) {
    const swap = (text: string): string => text.replaceAll(versions.after, versions.before);
    // A gzip file is compared decoded (row of the downloads below): its bytes are left as they are.
    const body = /gzip/.test(after.headers["content-type"] ?? "") ? "" : after.body.toString("latin1");
    const headers = Object.fromEntries(Object.entries(after.headers).map(([name, value]) => [name, swap(value)]));
    if (body.includes(versions.after) || Object.values(after.headers).some((value) => value.includes(versions.after))) {
      differences.push({ aspect: "dataset version", before: versions.before, after: versions.after, row: "version", note: null });
      after = { ...after, headers, body: body === "" ? after.body : Buffer.from(swap(body), "latin1") };
    }
  }
  const path = pathOf(ask.path);
  const family = isFamilyPath(path);
  // A query that chooses a view; the format query only chooses markdown.
  const query = [...new URLSearchParams(ask.path.split("?")[1] ?? "").keys()].some((name) => name !== "format");
  const host = ask.host ?? SITE_HOST;
  const otherHost = host !== SITE_HOST || ask.proto === "http";
  const method = ask.method ?? "GET";
  const markdownAsked = /text\/markdown/.test(ask.headers?.["accept"] ?? "") || /[?&]format=markdown/.test(ask.path);
  const listPage = /^\/(providers\/|models\/|evidence\/)?(index\.html\.md)?$/.test(path);

  // Whole answers the table allows, or a note explains, as they are.
  const whole = ((): { row?: Row; note?: Note } | null => {
    if (family && otherHost && after.status === 200 && (before.status === 301 || before.status === 404) && (/\.md$/.test(path) || seoOf(after.body.toString()).canonical?.startsWith(`https://${SITE_HOST}/`))) return { row: "hosts" };
    if (family && before.status === 404 && after.status === 404 && after.body.equals(context.notFound)) return { row: "missing" };
    if (family && method !== "GET" && method !== "HEAD" && before.status === 405 && after.status === 405) return { row: "post" };
    if (family && before.status === 301 && after.status === 307 && sameTarget(before.headers["location"], after.headers["location"])) return { row: "redirect" };
    if (family && markdownAsked && /markdown/.test(contentType(before)) && /html/.test(contentType(after))) return { row: "markdown" };
    if (host === SITE_HOST && query && listPage && after.status === 200 && !markdownAsked) return { row: "query" };
    if (path.startsWith("/_astro/") && before.status === 404 && after.status === 404) return { row: "astro" };
    if (path.startsWith("/_astro/") && otherHost && before.status === 301 && (after.status === 200 || after.status === 404)) return { note: "astroHosts" };
    if (path.startsWith("/_astro/") && (before.status === 404) !== (after.status === 404)) return { note: "assetNames" };
    if (path === "//" && before.status === 503) return { note: "oldFault" };
    if (isDataGone(path) && before.status === 200 && after.status === 404) return { row: "dataGone" };
    if (/^\/data\/(facets|openapi)\.json$/.test(path) && before.status === 404 && after.status === 200) return { row: "newData" };
    if (DOWNLOAD.test(path) && before.status === 200 && after.status === 200) {
      try {
        const text = (body: Buffer): string => gunzipSync(body).toString("latin1");
        const afterText = versions ? text(after.body).replaceAll(versions.after, versions.before) : text(after.body);
        if (withoutShards(text(before.body)) === withoutShards(afterText)) return { note: "gzDownload" };
      } catch { /* not gzip: compared as it is */ }
    }
    // A file of /data/entries/ whose entries are each the same as before, in whichever file they were.
    const shard = /^\/data\/entries\/([^/]+)\/\d+\.json$/.exec(path);
    if (shard && context.entryBefore && (before.status === 200 || before.status === 404) && after.status === 200) {
      const held = JSON.parse(after.body.toString("utf8")) as Record<string, unknown>;
      const provider = decodeURIComponent(shard[1]!);
      if (Object.entries(held).every(([model, entry]) => context.entryBefore!(`${provider}/${model}`) === JSON.stringify(entry))) return { row: "shards" };
    }
    if (shard && before.status === 200 && after.status === 404) return { row: "shards" };
    return null;
  })();

  const note = (aspect: string, b: string, a: string, row: Row | null, why: Note | null = null): void => {
    differences.push({ aspect, before: b, after: a, row: whole?.row ?? row, note: whole?.note ?? (whole?.row ? null : why) });
  };
  // A missing address outside the families: the not-found page, the same for all (its body, its type, no ETag).
  const notFound = !family && before.status === 404 && after.status === 404 && after.body.equals(context.notFound);
  if (before.status !== after.status) note("status", String(before.status), String(after.status), null);
  const names = new Set([...Object.keys(before.headers), ...Object.keys(after.headers)].filter((name) => !IGNORED.has(name)));
  for (const name of [...names].sort()) {
    const b = before.headers[name] ?? "", a = after.headers[name] ?? "";
    if (b === a) continue;
    if (name === "location" && sameTarget(b, a)) continue;
    let row: Row | null = null, why: Note | null = null;
    if ((name === "content-encoding" && zipped) || (name === "vary" && isExport(path) && b === "" && a === "Accept-Encoding")) row = "gzip";
    else if (name === "etag" && isPageType(after) && isPageType(before)) row = "etag";
    else if (name === "x-dataset-generated-at" && family && a === "" && b !== "") row = "publication";
    // An API answer's ETag is made from version, path and query: where the bodies are the same, or differ for a reason, that is the row.
    else if (name === "etag" && isJson(before) && isJson(after) && (bodiesEqual(before, after) || explained(before.body.toString(), after.body.toString()) !== null)) row = "etag";
    else if (name === "etag" && isJson(after) && b === "" && bodiesEqual(before, after)) row = "etag";
    else if (name === "etag" && before.body.equals(after.body)) why = "local";
    // An API answer's ETag is a hash of its body: it differs with the body, for the body's reason.
    else if (name === "etag" && isJson(before) && isJson(after)) {
      const found = explained(before.body.toString(), after.body.toString());
      row = found?.find((item) => item.row)?.row ?? null;
      why = found?.find((item) => item.note)?.note ?? null;
    }
    else if (name === "etag" && notFound) why = "notFound";
    else if (name === "content-type" && notFound && markdownAsked) why = "notFound";
    else if (name === "link" && family && /rel="alternate"/.test(b) && a === "") row = "link";
    else if (name === "vary" && family && b === "Accept" && a === "") row = "markdown";
    else if ((name === "x-content-type-options" && a === "nosniff" || name === "content-signal" && a === "search=yes, ai-input=yes, ai-train=yes") && b === "") why = "fileHeaders";
    note(`header ${name}`, b, a, row, why);
  }
  if (!bodiesEqual(before, after)) {
    let row: Row | null = null, why: Note | null = null;
    const b = before.body.toString(), a = after.body.toString();
    const found = isPageType(before) || isJson(before) ? explained(b, a) : null;
    // The lists built whole: every row before is a row after, the rest as any page.
    const lists = listPage && !/^\/(index\.html\.md)?$/.test(path) && !query && isPageType(before) && [...rowLinks(b)].every((link) => rowLinks(a).has(link));
    if (notFound) why = "notFound";
    else if (found && found.length > 0) {
      // Each row and each note that one of the normalizations stands for, as a difference of the same body.
      for (const item of found) note("body", digest(before.body), digest(after.body), item.row ?? null, item.note ?? null);
      return differences;
    } else if (lists) row = "lists";
    note("body", digest(before.body), digest(after.body), row, why);
  }
  return differences;
}

/** Two Location headers name the same address: the same path and query, whatever the origin. */
function sameTarget(b: string | undefined, a: string | undefined): boolean {
  if (!b || !a) return false;
  const at = (value: string): string => { const url = new URL(value, `https://${SITE_HOST}`); return `${url.pathname}${url.search}`; };
  return at(b) === at(a);
}

/** JSON as parsed (key order and spacing aside), anything else byte for byte. */
function bodiesEqual(before: Answer, after: Answer): boolean {
  if (before.body.equals(after.body)) return true;
  if (!isJson(before) || !isJson(after)) return false;
  try {
    return isDeepStrictEqual(JSON.parse(before.body.toString()), JSON.parse(after.body.toString()));
  } catch {
    return false;
  }
}
const digest = (body: Buffer): string => `${body.length} bytes`;

/** A parameter's value the API accepts, and one it refuses (null where every value is accepted). */
function values(doc: ParamDoc, index: Index): { valid: string; refused: string | null } {
  const provider = index.providers[0]?.id ?? "openai";
  const entry = index.entries[0]!;
  switch (doc.kind) {
    case "integer": return { valid: doc.name === "limit" ? "20" : doc.name === "offset" ? "40" : doc.name === "max_age_months" ? "6" : "100000", refused: "-1x" };
    case "boolean": return { valid: "true", refused: "maybe" };
    case "enum": case "list":
      if (doc.values) return { valid: doc.values[0]!, refused: "not-a-value" };
      return { valid: doc.name === "provider" ? provider : doc.name === "client" ? "direct" : doc.name === "type" ? "chat" : provider, refused: null };
    default:
      return { valid: doc.name === "entry" ? entry.ref : doc.name === "family" ? (entry.family ?? "claude-opus") : doc.name === "canonical_id" ? (entry.canonical_id ?? "anthropic/claude-opus-5-5") : doc.name === "lab" ? "anthropic" : "claude", refused: null };
  }
}

/** The README's examples of the API, as paths. */
export function readmeExamples(readme: string): string[] {
  const found = [...readme.matchAll(/https:\/\/providers\.dev(\/api\/v1\/[^'"\s`)]+)/g)].map((match) => match[1]!);
  const base = [...readme.matchAll(/\$\{base\}(\/[^`'"\s)]+)/g)].map((match) => `/api/v1${match[1]!}`);
  return [...new Set([...found, ...base])].filter((path) => !path.includes("<") && !path.includes("{"));
}

/** Provimux's fixed sets (its modellists package): the entries' providers and the listings' providers. */
export const PROVIMUX_FIGURES = ["anthropic", "antigravity", "claude-subscription", "devin", "github-copilot", "google", "google-vertex", "meta-subscription", "openai", "openai-codex", "openrouter", "xai"];
export const PROVIMUX_LISTINGS = ["antigravity", "claude-subscription", "devin", "github-copilot", "google", "google-vertex", "kimi-code-plan-global", "meta-subscription", "openai-codex", "xai"];
/** Go's url.Values.Encode: keys in order, each value escaped as a query component. */
const goQuery = (values: Record<string, string>): string => Object.keys(values).sort().map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(values[key]!).replace(/%20/g, "+")}`).join("&");

export interface Inputs {
  index: Index;
  readme: string;
  /** Every file under dist/ of each build, as paths under it. */
  files: { before: string[]; after: string[] };
  /** The links of the after build's /llms.txt on providers.dev, as paths. */
  llmsLinks: string[];
  /** The sitemaps' addresses, as paths. */
  sitemapAddresses: string[];
}

/** Every address of section 6's table, by family. */
export function addresses(inputs: Inputs): Ask[] {
  const { index } = inputs;
  const asks: Ask[] = [];
  const add = (family: Family, path: string, more: Omit<Ask, "family" | "path"> = {}): void => { asks.push({ family, path, ...more }); };
  const enc = (ref: string): string => ref.split("/").map(encodeURIComponent).join("/");
  const models = modelsFor(index);

  // Every page and every twin, as the build writes them.
  for (const page of sitePages(index).pages) {
    add("pages", page.address, { file: page.file });
    if (page.twin) add("twins", page.twin.address, { file: page.twin.file });
  }

  // The API, one object each.
  for (const entry of index.entries) add("api-object", `/api/v1/entries/${enc(entry.ref)}`);
  for (const provider of index.providers) {
    add("api-object", `/api/v1/providers/${encodeURIComponent(provider.id)}`);
    add("api-object", `/api/v1/providers/${encodeURIComponent(provider.id)}?view=full`);
  }
  for (const model of models) add("api-object", `/api/v1/models/${enc(model.id)}`);
  const listings = inputs.files.after.filter((file) => /^data\/listings\/[^/]+\.json$/.test(file)).map((file) => file.slice("data/listings/".length, -".json".length));
  for (const provider of listings) add("api-object", `/api/v1/listings/${encodeURIComponent(provider)}`);
  for (const document of DOCUMENTS) add("api-object", `/api/v1/docs/${document}`);

  // The API's lists: plain; each parameter once valid and once refused; each sort key both ways; the README's examples.
  const lists: [string, readonly ParamDoc[]][] = [
    ["/api/v1/entries", PARAMS], ["/api/v1/providers", PROVIDER_PARAMS], ["/api/v1/models", MODEL_PARAMS],
    ["/api/v1/listings", LISTING_PARAMS], ["/api/v1/corrections", CORRECTION_PARAMS],
    ["/api/v1/evaluations/cache", CACHE_EVALUATION_PARAMS], ["/api/v1/evaluations/limits", LIMIT_EVALUATION_PARAMS],
    ["/api/v1/meta", []], ["/api/v1/facets", []], ["/api/v1/openapi.json", []], ["/api/v1/catalog", []],
  ];
  for (const [path, docs] of lists) {
    add("api-lists", path);
    add("api-lists", `${path}?unknown_parameter=1`);
    for (const doc of docs) {
      const { valid, refused } = values(doc, index);
      add("api-lists", `${path}?${doc.name}=${encodeURIComponent(valid)}`);
      if (refused !== null) add("api-lists", `${path}?${doc.name}=${encodeURIComponent(refused)}`);
    }
  }
  for (const key of SORT_KEYS) for (const order of ["asc", "desc"]) add("api-lists", `/api/v1/entries?sort=${key}&order=${order}`);
  add("api-lists", "/api/v1/listings?view=full&limit=41");
  for (const path of readmeExamples(inputs.readme)) add("api-lists", path);

  // Our programs' own requests. Provimux and groundtruth are Go programs: Go's client asks for gzip and decodes it.
  const go = { "accept-encoding": "gzip" };
  const total = index.entries.filter((entry) => PROVIMUX_FIGURES.includes(entry.provider)).length;
  for (let offset = 0; offset <= total; offset += 200) {
    add("programs", `/api/v1/entries?${goQuery({ provider: PROVIMUX_FIGURES.join(","), limit: "200", offset: String(offset) })}`, { who: "Provimux, figures", headers: { "user-agent": "Provimux", ...go } });
  }
  add("programs", `/api/v1/listings?${goQuery({ view: "full", limit: "40", provider: PROVIMUX_LISTINGS.join(",") })}`, { who: "Provimux, listings", headers: { "user-agent": "Provimux", ...go } });
  // Provimux sends If-None-Match with the ETag it holds.
  for (let offset = 0; offset <= total; offset += 200) {
    add("programs", `/api/v1/entries?${goQuery({ provider: PROVIMUX_FIGURES.join(","), limit: "200", offset: String(offset) })}`, { who: "Provimux, figures, held", headers: { "user-agent": "Provimux", ...go }, conditional: true });
  }
  add("programs", `/api/v1/listings?${goQuery({ view: "full", limit: "40", provider: PROVIMUX_LISTINGS.join(",") })}`, { who: "Provimux, listings, held", headers: { "user-agent": "Provimux", ...go }, conditional: true });
  add("programs", "/api/v1/meta", { who: "pi-cache-keeper; the deploy gate" });
  for (const provider of index.providers) {
    const count = provider.entry_count;
    for (let offset = 0; offset < Math.max(count, 1); offset += 200) add("programs", `/api/v1/entries?provider=${encodeURIComponent(provider.id)}&limit=200&offset=${offset}`, { who: "pi-cache-keeper" });
  }
  add("programs", "/data/index.json", { who: "groundtruth", headers: { "user-agent": "groundtruth", ...go } });
  for (const file of inputs.files.after.filter((name) => /^data\/(entries\/[^/]+\/\d+|listings\/[^/]+)\.json$/.test(name))) add("programs", `/${file.split("/").map(encodeURIComponent).join("/")}`, { who: "groundtruth", headers: { "user-agent": "groundtruth", ...go } });

  // Exports and data files, as the public asks them (with gzip accepted).
  const fixed = ["/api.json", "/api/v1/catalog", "/data/catalog.json", "/data/index.json", "/data/index.json.gz", "/data/catalog.json.gz", "/data/meta.json", "/data/listings.json", "/data/evaluations.json", "/data/corrections.json", "/data/LICENSE-models.dev.txt", "/data/LICENSE-pi.txt", "/data/NOTICE.txt"];
  for (const path of fixed) {
    add("exports", path);
    add("exports", path, { headers: { "accept-encoding": "gzip" } });
  }
  // Every address under /data/ that either build answers: each file of both builds by its own name (a stored gzip
  // part of before included), and the address before served a gzip part at, decoded (/data/index-parts/0.json for
  // index-parts/0.json.gz). Those gone after are asked too (D5).
  const files = [...new Set([...inputs.files.before, ...inputs.files.after])].filter((name) => name.startsWith("data/"));
  const decoded = files.filter((name) => name.endsWith(".json.gz")).map((name) => name.slice(0, -".gz".length));
  for (const file of [...new Set([...files, ...decoded])].filter((name) => !fixed.includes(`/${name}`)).sort()) add("exports", `/${file.split("/").map(encodeURIComponent).join("/")}`);

  // Crawlers and agents.
  for (const path of ["/robots.txt", "/llms.txt", "/.well-known/api-catalog", "/favicon.svg", "/favicon.ico", "/apple-touch-icon.png", "/og.png"]) add("crawlers", path);
  for (const file of inputs.files.after.filter((name) => /^sitemap[^/]*\.xml$/.test(name))) add("crawlers", `/${file}`);
  for (const path of inputs.llmsLinks) add("crawlers", path);
  const astro = new Set([...inputs.files.before, ...inputs.files.after].filter((name) => name.startsWith("_astro/")));
  for (const file of [...astro].sort()) add("crawlers", `/${file}`);

  // Redirects, missing addresses, methods, markdown by Accept, conditional requests.
  const entry = index.entries.find((item) => item.canonical_id !== null) ?? index.entries[0]!;
  const provider = providerHref(entry.provider);
  const model = modelHref(entry.canonical_id ?? models[0]!.id);
  const page = entryHref(entry.ref);
  const special = index.entries.filter((item) => /[@: ]|[A-Z]/.test(item.ref)).slice(0, 6);
  for (const host of [`www.${SITE_HOST}`]) for (const path of ["/", page, `${page}.md`, provider, model, "/providers/", "/evidence/", "/api/v1/meta", "/robots.txt"]) add("redirects", path, { host });
  for (const path of ["/", page, provider, model, "/docs/api/", "/api/v1/meta"]) add("redirects", path, { proto: "http" });
  const css = inputs.files.after.find((name) => /^_astro\/.+\.css$/.test(name));
  if (css) {
    add("redirects", `/${css}`, { host: `www.${SITE_HOST}` });
    add("redirects", `/${css}`, { proto: "http" });
  }
  for (const path of ["/support/", "/docs/support/", "/provimux/x", "/provimux/", "/pi-cache-keeper/x", "/teamvssolo/x", "/support"]) add("redirects", path);
  for (const path of [`/entry?ref=${encodeURIComponent(entry.ref)}`, `/entry/?ref=${encodeURIComponent(entry.ref)}`, "/entry?ref=nothing", "/entry"]) add("redirects", path);
  for (const path of ["/providers", "/models", "/evidence", "/docs/api", "/docs/methodology", "/providers?x=1", "/evidence?x=1", provider.slice(0, -1), `${model.slice(0, -1)}`, `${page}/`, `${provider}?x=1`, `${page}?x=1`, "//", "/evidence//"]) add("redirects", path);
  for (const item of special) {
    const href = entryHref(item.ref);
    add("redirects", href);
    add("redirects", `/entries/${item.ref}`);
    add("redirects", `/api/v1/entries/${item.ref}`);
  }
  for (const path of ["/providers/nothing/", "/providers/nothing", "/models/nothing/x/", "/entries/nothing/x", "/entries/nothing/x.md", `${page}x.md`, "/providers/nothing/index.html.md", "/nothing", "/nothing/", "/evidence/x", "/docs/nothing/", "/docs/", "/docs", "/entries", "/entries/", "/site-shell/", "/site-shell/index.html", "/snapshots/x", "/current.json", "/404.html", "/reference-content/docs/methodology.json", "/_astro/nothing.css", "/data/nothing.json", "/api/v1/nothing", "/api/v1/entries/nothing/x", "/index.html", "/evidence/index.html", "/api.json.gz", "/_headers", "/nothing.png", "/llms.txt.md"]) add("redirects", path);
  for (const path of ["/", page, provider, "/evidence/", "/api/v1/catalog", "/api/v1/meta"]) add("redirects", path, { conditional: true });
  for (const method of ["POST", "OPTIONS", "HEAD"]) for (const path of ["/", page, provider, "/providers/", "/evidence/", "/docs/api/", "/api/v1/entries", "/api/v1/meta", "/llms.txt", "/sitemap.xml", "/nothing", "/data/index.json"]) add("redirects", path, { method });
  for (const path of ["/", "/evidence/", "/docs/api/", "/docs/methodology/", page, provider, model, "/providers/", "/models/", "/nothing"]) {
    add("redirects", path, { headers: { accept: "text/markdown" } });
    add("redirects", `${path}?format=markdown`);
  }
  for (const path of ["/?provider=openai", "/?offset=50", "/?q=opus&sort=price_in", "/providers/?offset=50", "/providers/?q=open", "/models/?q=claude", "/evidence/?corrections_offset=50", "/?utm_source=x"]) add("redirects", path);

  // The product hosts: every page and file of each site, a missing address, and the families on their host (D4).
  for (const [folder, host] of [["provimux", "provimux.providers.dev"], ["pi-cache-keeper", "pi-cache-keeper.providers.dev"], ["teamvssolo", "teamvssolo.providers.dev"]] as const) {
    const own = new Set([...inputs.files.before, ...inputs.files.after].filter((name) => name.startsWith(`${folder}/`)).map((name) => name.slice(folder.length)));
    for (const file of [...own].sort()) {
      const path = file.endsWith("/index.html") ? file.slice(0, -"index.html".length) : file;
      add("products", path, { host });
    }
    for (const path of ["/nothing", "/nothing/", "/_astro/nothing.css", "/robots.txt", "/llms.txt", "/"]) add("products", path, { host });
    add("products", "/", { host, headers: { accept: "text/markdown" } });
    add("products", "/", { host, proto: "http" });
    for (const path of [page, provider, model, "/providers/", "/api/v1/meta", "/evidence/"]) add("products", path, { host });
  }
  return asks;
}
