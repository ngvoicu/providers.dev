// Every page is a view of one publication's data (PageData), made once by the build (scripts/build-pages.ts) into a
// file and its markdown twin. This module reads no file, and has no request or response of a visitor. One kind of page
// is not a view of the data: an article (src/core/articles.ts), authored text that reads no dataset, which the build
// hands over compiled (`articles`) and this module only sets into the shell.
import { ARTICLES, articleHead, articleHref, articleHtml, articlesHtml, type Article } from "./articles.ts";
import { CALCULATOR, calculatorPage, pricesCacheStrategy } from "./calculator-page.ts";
import { catalogHtml, modelsHtml, providersHtml, type Envelope } from "./catalog-view.ts";
import { evidenceHtml, modelHtml, providerHtml } from "./detail-view.ts";
import { markdownHref } from "./agents.ts";
import { elementHtml, htmlToMarkdown } from "./markdown.ts";
import { apiDocsMeta, articleMeta, articlesMeta, calculatorMeta, catalogMeta, documentMeta, entryMeta, errorMeta, evidenceMeta, modelMeta, modelsMeta, proofMeta, providerLabels, providerMeta, providersMeta, workdayMeta, workdayMethodMeta, workdayRunMeta, workdayRunsMeta } from "./page-meta.ts";
import { articleGraph, articlesGraph, catalogPage, documentGraph, homeGraph, jsonLdScript, webApi, type JsonLd } from "./structured-data.ts";
import { documentHtml, fillMetaSlots, openapiHtml, type OpenApiDocument } from "./docs-view.ts";
import type { ProviderSummary, Summary } from "./entries.ts";
import { entryHref, escapeHtml as e, modelHref, providerHref, refFromPath, type Today } from "./format.ts";
import type { Listing } from "./listings.ts";
import type { PromotionNote } from "./introductory.ts";
import type { JsonObject } from "./merge.ts";
import { fillShell, PAGE_SHELL } from "./page-shell.ts";
import { runPrepared } from "./prepared-query.ts";
import { PROOF, PROOF_DESCRIPTION, PROOF_TITLE, proofHtml } from "./proof-view.ts";
import { parseQuery, SITE_DEFAULT, type Query } from "./query.ts";
import { entryHtml } from "./render/entry.ts";
import type { Reading, UsedBy } from "./render/used-by.ts";
import { piRechecked } from "./render/words.ts";
import { newestRun, workdayHtml } from "./workday-page.ts";
import { fillWorkdaySlots, WORKDAY, WORKDAY_DOCUMENT, WORKDAY_METHOD, WORKDAY_RUNS, workdayMethodHtml, workdayRunHref, workdayRunHtml, workdayRunsHtml, type WorkdayNames } from "./workday-view.ts";
import type { WorkdayBenchmark, WorkdayRun, WorkdayScenario } from "./workday.ts";
import { WORKDAY_LISTED } from "./crawl.ts";
import { DOCUMENTS, type CanonicalModelDetail, type Correction, type Documentation, type EvaluationRecord, type Facets } from "./resources.ts";
import { NS, type Meta, type ModelExtension } from "./schema.ts";
import type { DevinPageCheckSnapshot } from "./devin-check.ts";
import type { Meta as V3Meta, ProviderReadingResponseJSON, ReadingJSON } from "./v3/contract.ts";
import type { PairJSON, WithheldJSON } from "./v3/internal-contract.ts";
import { buildProofReport, type ProofDataset } from "./v3/proof-report.ts";
import type { Catalog as BrowseCatalog } from "./v3/worker-index.ts";
import type { z } from "zod";

/**
 * One publication as its pages read it (scripts/lib/page-data.ts makes it from the files). Every page of a build shares
 * it, so nothing here is ever changed. A lookup gives null (a map: nothing) for what the publication does not have; what
 * it should have and cannot give throws, and the page that asked is then a 503, which stops the build.
 */
export interface PageData {
  readonly meta: Meta;
  readonly facets: Facets;
  /** By id, in the order of the providers' page: by name, then id. */
  readonly providers: ReadonlyMap<string, ProviderSummary>;
  /** Every entry's full summary by its ref, by provider id, then model id. */
  readonly summaries: ReadonlyMap<string, Summary>;
  /** Each provider's summaries, by model id. A provider with no entry is not in it. */
  readonly entriesOf: ReadonlyMap<string, readonly Summary[]>;
  /** The canonical models by id, the one with the most entries first. */
  readonly models: ReadonlyMap<string, CanonicalModelDetail>;
  /** The rows the catalog is searched and sorted by, as /api/v3/entries does. */
  browse(): BrowseCatalog;
  /** An entry in full, as the catalog has it. */
  entry(summary: Summary): JsonObject;
  /** A provider's model list. Null: no source has one. */
  listing(provider: string): Listing | null;
  corrections(): readonly Correction[];
  evaluations(): readonly EvaluationRecord[];
  readonly v3Meta: z.infer<typeof V3Meta>;
  /** What /api/v3/readings/{provider} answers. */
  readings(provider: string): ProviderReadingResponseJSON;
  openapi(): OpenApiDocument;
  document(name: (typeof DOCUMENTS)[number]): Documentation;
  /** The working-day benchmark, and one of its runs and scenarios by id. */
  benchmark(): WorkdayBenchmark;
  run(id: string): WorkdayRun | null;
  scenario(version: string): WorkdayScenario | null;
}

export interface PageDeps {
  /** The publication being built. */
  data: PageData;
  shell(): Promise<Response | null>;
  /** The compiled articles (scripts/lib/build-pages.ts reads them from the template build; a draft only in a build made with drafts). Left out: the site has none. */
  articles?(): Promise<readonly Article[]>;
  /** Authored display changes for citations with dated promotion terms. */
  promotionNotes?: readonly PromotionNote[] | undefined;
  /** Build-time withheld rate explanations per `provider/model` (off the public v3 wire). */
  withheld?: Readonly<Record<string, readonly WithheldJSON[]>>;
  /** Build-time proof dataset loader for `/docs/proof/` (reads build artifacts directly, zero HTTP shard bloat). */
  proofDataset?: () => ProofDataset | Promise<ProofDataset>;
  site: string;
  now(): Date;
  /** Whether the working-day benchmark's pages may be indexed: WORKDAY_LISTED of src/core/crawl.ts, unless a test says. */
  workdayListed?: boolean;
  /** Optional hashed stylesheet path (e.g. `/_astro/proof.<hash>.css`) loaded only by `/docs/proof/`. */
  proofStylesheet?: string;
  /** Optional stored Devin live-page check snapshot (`data/sources/devin-page-check.json`). */
  devinCheck?: DevinPageCheckSnapshot | null;
}
/**
 * A page: its title, description and body, its canonical address (built from the ids the data has, never from the
 * address as it was asked), and its structured data. `title` is the full title (src/core/page-meta.ts).
 */
interface View {
  title: string; description: string; html: string; canonical: string; ld?: JsonLd[];
  /** What the page adds to its head beyond what every page has (an article: the feed, its dates). */
  head?: string;
  /** Optional page-only stylesheet appended after global.css (right before `</head>`). */
  stylesheet?: string;
  /** `article` on an article's page; any other page is `website` to a link preview. */
  type?: "article";
  cover?: Article["cover"];
  /** True where the page is built and not to be indexed (a draft). */
  unlisted?: true;
  /**
   * Null where it has no markdown version: an entry whose `.md` address is another entry's page (an id ending in .md).
   * Its twin is not built (src/core/site-files.ts), and a built page cannot answer a query.
   */
  markdown?: null;
}
export { isPage, RETRY_AFTER_S } from "./site.ts";
/** The address names no page (404), or is not one that can be read (400). */
class AddressError extends Error {
  status: 400 | 404;
  constructor(status: 400 | 404) { super(`No page at this address (${status})`); this.status = status; }
}
/** The id in an address. */
function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    throw new AddressError(400);
  }
}
/** What an address names, or the not-found page where the publication does not have it. */
function named<T>(item: T | null | undefined): T {
  if (item === null || item === undefined) throw new AddressError(404);
  return item;
}

/** The folded raw JSON a page shows and the API serves whole: left out of the page's markdown, which links the API. */
const RAW_JSON_FOLDS = new Set(["Show the full entry as published", "Response schemas and headers", "Full JSON Schema"]);

/** What a page is before its shell: its status and what it shows; `cause` is why a page that should be there is not. */
interface Made { status: number; view: View; cause?: unknown }

interface EntryReadings { generatedAt: string; readings: ReadonlyMap<string, Reading> }
/**
 * The entries' readings of a provider's `/api/v3/readings/<provider>`, by model, kept for the few providers read last:
 * the build makes an entry page after another, a provider's together, and each reads its provider's readings for its
 * calculator link and section Used by. Throws loudly if readings are missing so Used by / withheld can never silently vanish.
 */
const READINGS_KEPT = 4;
const readingsKept = new WeakMap<PageData, Map<string, EntryReadings>>();
function entryReadings(data: PageData, provider: string): EntryReadings {
  const kept = readingsKept.get(data) ?? new Map<string, EntryReadings>();
  readingsKept.set(data, kept);
  let found = kept.get(provider);
  if (found) kept.delete(provider);
  else {
    const answer = data.readings(provider);
    found = {
      generatedAt: answer.meta.generated_at,
      readings: new Map(answer.data.readings.filter((reading) => !reading.listing_only).map((reading) => [reading.model, reading])),
    };
  }
  kept.set(provider, found);
  while (kept.size > READINGS_KEPT) kept.delete(kept.keys().next().value!);
  return found;
}

/** Derive Pi lookup pairs for one non-listing-only entry directly from `meta.directory.pi_routes`. */
function piPairsForEntry(
  provider: string,
  reading: ReadingJSON,
  piRoutes: readonly z.infer<typeof V3Meta>["directory"]["pi_routes"][number][],
): PairJSON[] {
  const ids = [...new Set([reading.model, ...(reading.variants ?? [])])];
  const pairs: PairJSON[] = [];
  for (const route of piRoutes) {
    for (const sign_in of ["api_key", "login"] as const) {
      if (!route[sign_in]?.includes(provider)) continue;
      for (const model of ids) pairs.push({ provider: route.pi_provider, sign_in, model });
    }
  }
  return pairs;
}

/** The maker of the pages of one publication: the page at an address, from the publication's data only. */
function pageMaker(deps: PageDeps): (pathname: string) => Promise<Made> {
  const { data } = deps;
  const { meta } = data;
  /** An address of the site in full, as a canonical link and structured data name it. */
  const absolute = (address: string): string => new URL(address, deps.site).toString();
  const now = new Date(`${deps.now().toISOString().slice(0, 10)}T00:00:00Z`);
  const articles = async (): Promise<readonly Article[]> => (deps.articles ? await deps.articles() : []);
  /** One page of the catalog: found and ordered by the v3 values, as the API and the browser do, each row with its full summary. */
  const catalogPageOf = (query: Query): Envelope<Summary> => {
    const { data: rows, ...counts } = runPrepared(data.browse().prepared, query);
    return {
      meta: { dataset_version: meta.dataset_version, generated_at: meta.generated_at, upstream_fetched_at: meta.upstream.fetched_at },
      ...counts,
      data: rows.map((row) => data.summaries.get(row.ref)!),
    };
  };
  /**
   * Where an entry's Inherited from links: the page of the entry it inherits from, where that page is built; else the
   * page of that entry's model, where built: the canonical id the entry took from it, or the id itself (a lab's own
   * entry is its own canonical model, src/core/resolve/baseline.ts); else null, no link. An entry the publication does
   * not list has no page, and a page whose address another has is not built (page-address-taken in the meta).
   */
  const inheritedHref = (inherited: { from: string; fields: string[] }, canonicalId: string | null): string | null => {
    const free = (href: string): boolean => !meta.issues.some((issue) => issue.code === "page-address-taken" && issue.target === href);
    const entry = entryHref(inherited.from);
    if (data.summaries.has(inherited.from) && free(entry)) return entry;
    const id = inherited.fields.includes("canonical_id") && canonicalId !== null ? canonicalId : inherited.from;
    const model = modelHref(id);
    return data.models.has(id) && free(model) ? model : null;
  };
  /** The working-day benchmark's pages while it is not listed: each says noindex (WORKDAY_LISTED). */
  const hidden: { unlisted?: true } = deps.workdayListed ?? WORKDAY_LISTED ? {} : { unlisted: true };
  /** The trail to a page under the benchmark's own. */
  const workdayCrumbs = (...below: [name: string, address: string][]): [string, string][] => [["The working-day benchmark", WORKDAY] as const, ...below].map(([name, address]) => [name, absolute(address)]);
  /** The names the benchmark's pages print beside its ids: of the entries the catalog holds, and of every provider. */
  const workdayNames = (refs: readonly string[]): WorkdayNames => ({
    providers: new Map(data.facets.providers.map((provider) => [provider.id, provider.name])),
    models: new Map(refs.flatMap((ref) => {
      const summary = data.summaries.get(ref);
      return summary ? [[ref, summary.name] as const] : [];
    })),
  });

  /** The page at `pathname`: its status and what it shows. */
  // A list is one page, whatever the query: page one of the catalog in the site's order (the browser shows any other
  // view of it from the API, src/client/explorer.ts), and the providers, the models and the evidence whole. A query in
  // the address is not read, so each list is the same page at every address with a query, as its built file is.
  const pageAt = async (pathname: string): Promise<Made> => {
    const path = pathname.replace(/\/+$/, "") || "/";
    try {
      // Staleness is the published threshold applied to today: the one thing a page works out.
      const today: Today = { date: now, generated_at: meta.generated_at, stale_after_days: meta.stale_after_days, docs: meta.provider_docs };
      let view: View;
      if (path === "/") {
        const parsed = parseQuery(new URLSearchParams(SITE_DEFAULT));
        if (!parsed.ok) throw new AddressError(400);
        const result = catalogPageOf(parsed.query);
        const about = catalogMeta(meta, result, true);
        view = { ...about, html: catalogHtml(result, parsed.query, data.facets, meta, new URL("/", deps.site), today, deps.workdayListed ?? WORKDAY_LISTED), canonical: "/", ld: homeGraph(meta, about) };
      } else if (path === "/providers") {
        const providers = [...data.providers.values()];
        const about = providersMeta(providers);
        const canonical = "/providers/";
        view = { ...about, html: providersHtml(providers), canonical, ld: catalogPage(absolute(canonical), about, { type: "CollectionPage" }) };
      } else if (path.startsWith("/providers/")) {
        const provider = named(data.providers.get(decoded(path.slice("/providers/".length))));
        const entries = [...(data.entriesOf.get(provider.id) ?? [])].sort((a, b) => a.name.localeCompare(b.name) || a.model.localeCompare(b.model));
        // Its title names it by its label among all providers (page-meta.ts, UNIQUE).
        const about = providerMeta(provider, providerLabels(data.facets.providers));
        const canonical = providerHref(provider.id);
        view = { ...about, html: providerHtml(provider, entries, data.listing(provider.id), today), canonical, ld: catalogPage(absolute(canonical), about, { crumbs: [["Providers", absolute("/providers/")], [provider.name, absolute(canonical)]] }) };
      } else if (path === "/models") {
        const models = [...data.models.values()];
        const about = modelsMeta(models);
        const canonical = "/models/";
        view = { ...about, html: modelsHtml(models), canonical, ld: catalogPage(absolute(canonical), about, { type: "CollectionPage" }) };
      } else if (path.startsWith("/models/")) {
        const model = named(data.models.get(named(refFromPath(path.slice("/models/".length)))));
        // Its title and description among those of the models whose name begins with the same word (page-meta.ts, UNIQUE).
        const about = modelMeta(model, [...data.models.values()]);
        const canonical = modelHref(model.id);
        view = { ...about, html: modelHtml(model, Object.fromEntries(data.facets.providers.map((provider) => [provider.id, provider.name])), today), canonical, ld: catalogPage(absolute(canonical), about, { crumbs: [["Models", absolute("/models/")], [model.name, absolute(canonical)]] }) };
      } else if (path.startsWith("/entries/")) {
        const summary = named(data.summaries.get(named(refFromPath(path.slice("/entries/".length)))));
        const provider = data.providers.get(summary.provider);
        if (!provider) throw new Error(`No provider ${summary.provider} in the publication, while rendering ${summary.ref}.`);
        const entry = data.entry(summary);
        // Its title and description among those of the entries of its provider whose name begins with the same word,
        // with the labels of all providers (page-meta.ts, UNIQUE).
        const about = entryMeta(summary, data.entriesOf.get(summary.provider)!, providerLabels(data.facets.providers), Date.parse(meta.generated_at));
        const canonical = entryHref(summary.ref);
        // Where `{address}.md` is the page of another entry (an id ending in .md), the page has no markdown version.
        const taken = data.summaries.has(`${summary.ref}.md`);
        // The link to the calculator and section Used by show what /api/v3/readings/<provider> and /api/v3/meta answer.
        // Fail loudly if the reading is missing so Used by, withheld notes, or calculator links never vanish silently.
        const shard = entryReadings(data, summary.provider);
        const reading = shard.readings.get(summary.model);
        if (!reading) throw new Error(`Missing v3 reading for ${summary.ref} in /api/v3/readings/${summary.provider}.`);
        const calculator = pricesCacheStrategy(summary.provider, reading, shard.generatedAt);
        const usedBy: UsedBy = {
          reading,
          pi: piPairsForEntry(summary.provider, reading, data.v3Meta.directory.pi_routes),
          withheld: deps.withheld?.[summary.ref] ?? [],
        };
        const inherited = (entry[NS] as unknown as ModelExtension).inherited;
        view = { ...about, canonical, ...(taken ? { markdown: null } : {}), html: entryHtml({ summary, provider, model: entry, today, promotionNotes: deps.promotionNotes, cache_ages_s: meta.cache_ages_s, pi: meta.pi, calculator, usedBy, inheritedHref: inherited ? inheritedHref(inherited, summary.canonical_id) : null }), ld: catalogPage(absolute(canonical), about, { crumbs: [["Providers", absolute("/providers/")], [provider.name, absolute(providerHref(provider.id))], [summary.name, absolute(canonical)]] }) };
      } else if (path === "/evidence") {
        const added = [...data.providers.values()].filter((provider) => provider.origin === "added");
        const evaluations = data.evaluations();
        const about = evidenceMeta(meta);
        const canonical = "/evidence/";
        view = { ...about, html: evidenceHtml(meta, data.corrections(), added, evaluations.filter((item) => item.kind === "cache"), evaluations.filter((item) => item.kind === "limit"), today), canonical, ld: catalogPage(absolute(canonical), about) };
      } else if (path === CALCULATOR.slice(0, -1)) {
        // The page holds nothing of a publication, and its numbers are made in the browser.
        const page = calculatorPage();
        const about = calculatorMeta(page);
        view = { ...about, html: page.html, canonical: CALCULATOR, ld: catalogPage(absolute(CALCULATOR), about) };
      } else if (path === "/articles") {
        const about = articlesMeta();
        view = { ...about, html: articlesHtml(await articles()), canonical: ARTICLES, head: articleHead(deps.site, null), ld: articlesGraph(absolute(ARTICLES), about) };
      } else if (path.startsWith("/articles/")) {
        const all = await articles();
        const article = all.find((one) => articleHref(one.slug) === `${path}/`);
        if (!article) throw new AddressError(404);
        const about = articleMeta(article);
        const canonical = articleHref(article.slug);
        const crumbs = [["Articles", absolute(ARTICLES)], [article.title, absolute(canonical)]] as const;
        view = {
          ...about, canonical, html: articleHtml(article, all), head: articleHead(deps.site, article), cover: article.cover, type: "article",
          // A draft, where a local build has one, is kept out of every list and index; it claims nothing as an article.
          ...(article.draft || article.published === null ? { unlisted: true as const } : { ld: articleGraph(absolute(canonical), about, { ...article, published: article.published }, crumbs) }),
        };
      } else if (path === WORKDAY.slice(0, -1)) {
        const benchmark = data.benchmark();
        const newest = newestRun(benchmark);
        const run = newest === null ? null : named(data.run(newest));
        const scenario = run && named(data.scenario(run.scenario.version));
        const names = workdayNames(run ? [`${run.route.provider}/${run.models.main}`, `${run.route.provider}/${run.models.side}`] : []);
        const about = workdayMeta(run, names);
        view = { ...about, ...hidden, html: workdayHtml(run && scenario && { run, scenario }, names, benchmark.index.length), canonical: WORKDAY, ld: catalogPage(absolute(WORKDAY), about) };
      } else if (path === WORKDAY_RUNS.slice(0, -1)) {
        const benchmark = data.benchmark();
        const names = workdayNames(benchmark.index.map((row) => `${row.provider}/${row.model}`));
        // Each run's own record too, for what its row does not have: how long the caches lived, and why a run is in no
        // comparison. A run without one keeps its row and its card, which then say neither.
        const records = new Map(benchmark.index.map(({ run }) => [run, data.run(run)]));
        const about = workdayRunsMeta(benchmark);
        view = { ...about, ...hidden, html: workdayRunsHtml(benchmark, names, records), canonical: WORKDAY_RUNS, ld: catalogPage(absolute(WORKDAY_RUNS), about, { type: "CollectionPage", crumbs: workdayCrumbs(["All runs", WORKDAY_RUNS]) }) };
      } else if (path === WORKDAY_METHOD.slice(0, -1)) {
        const document = data.document(WORKDAY_DOCUMENT);
        const benchmark = data.benchmark();
        const names = workdayNames(benchmark.index.map((row) => `${row.provider}/${row.model}`));
        const scenarios = benchmark.scenarios.map((scenario) => named(data.scenario(scenario.version)));
        const about = workdayMethodMeta(document);
        view = { ...about, ...hidden, html: workdayMethodHtml(fillWorkdaySlots(document, benchmark, scenarios, names)), canonical: WORKDAY_METHOD, ld: documentGraph(absolute(WORKDAY_METHOD), about, document.title, true) };
      } else if (path.startsWith(WORKDAY_RUNS)) {
        const run = named(data.run(path.slice(WORKDAY_RUNS.length)));
        const scenario = data.scenario(run.scenario.version);
        const names = workdayNames([`${run.route.provider}/${run.models.main}`, `${run.route.provider}/${run.models.side}`, ...run.prices.entries.map((entry) => entry.ref), ...run.arms.flatMap((arm) => arm.sessions.flatMap((session) => (session.entry ? [session.entry] : [])))]);
        const about = workdayRunMeta(run, names);
        const canonical = workdayRunHref(run.id);
        view = { ...about, ...hidden, canonical, html: workdayRunHtml(run, scenario, names), ld: catalogPage(absolute(canonical), about, { crumbs: workdayCrumbs(["All runs", WORKDAY_RUNS], [about.title.split(" · ")[0]!, canonical]) }) };
      } else if (path === "/docs/api") {
        const openapi = data.openapi();
        const about = apiDocsMeta(openapi.info);
        view = { ...about, html: openapiHtml(openapi), canonical: "/docs/api/", ld: documentGraph(absolute("/docs/api/"), about, "API", true, webApi(openapi.info)) };
      } else if (path === PROOF.slice(0, -1)) {
        // "How we know": the proof report, built directly from in-memory build artifacts (zero HTTP shard bloat).
        // It prints the dataset's version and no publication time, so the file changes only when the data does.
        if (!deps.proofDataset) throw new Error("Missing proofDataset loader for /docs/proof/.");
        const about = proofMeta({ title: PROOF_TITLE, description: PROOF_DESCRIPTION });
        const dataset = await deps.proofDataset();
        view = { ...about, html: proofHtml(buildProofReport(deps.devinCheck ? { ...dataset, devin_check: deps.devinCheck } : dataset)), canonical: PROOF, ...(deps.proofStylesheet ? { stylesheet: deps.proofStylesheet } : {}), ld: documentGraph(absolute(PROOF), about, PROOF_TITLE, true) };
      } else if (path.startsWith("/docs/") && (DOCUMENTS as readonly string[]).includes(path.slice("/docs/".length)) && path !== "/docs/support" && path !== `/docs/${WORKDAY_DOCUMENT}`) {
        // The support document is built too; its page is on provimux.providers.dev (the Worker sends /support/ there).
        // The working-day benchmark's methodology is a document too; its page is with the benchmark's (WORKDAY_METHOD).
        const name = path.slice("/docs/".length) as (typeof DOCUMENTS)[number];
        const document = data.document(name);
        const about = documentMeta(name, document);
        // Licensing is a notice, not an article.
        view = { ...about, html: documentHtml(fillMetaSlots(document, meta)), canonical: `/docs/${name}/`, ld: documentGraph(absolute(`/docs/${name}/`), about, document.title, name !== "licensing") };
      } else throw new AddressError(404);
      return { status: 200, view };
    } catch (error) {
      const status = error instanceof AddressError ? error.status : 503;
      const title = status === 404 ? "Nothing at this address" : status === 400 ? "Invalid filters" : "The catalog is temporarily unavailable";
      return { status, ...(status === 503 ? { cause: error } : {}), view: { ...errorMeta(title), canonical: "", html: `<h1>${title}</h1><p class="lead mt-3">${status === 400 ? 'Use the <a href="/docs/api/">documented API parameters</a> for this view.' : status === 404 ? "This page, provider or model may no longer be listed." : "The API could not load a complete published snapshot. Try again shortly."}</p><p class="mt-6"><a class="button" href="/">Search the catalog</a></p>` } };
    }
  };
  return pageAt;
}

/**
 * A page in the site's shell. `path` is the address it is shown for, without its final slash: the navigation marks
 * where it is. Its head names its canonical address (also og:url), the robots meta where it is not to be indexed, its
 * markdown version and the site's llms.txt, and its structured data.
 */
function inShell(shell: string, { status, view }: Made, meta: Meta, path: string, site: string): string {
  const absolute = (address: string): string => new URL(address, site).toString();
  // An error page has no canonical and is not indexed.
  const robots = status !== 200 || view.unlisted ? "noindex" : null;
  const canonical = status === 200 ? e(absolute(view.canonical)) : null;
  const alternate = status === 200 && view.markdown !== null ? absolute(markdownHref(view.canonical)) : null;
  const llms = absolute("/llms.txt");
  const image = view.cover ?? {
    src: "/og.png", width: 1200, height: 630,
    alt: "providers.dev: AI models as each provider actually exposes them. Context window, maximum output and prompt cache, for every provider and access method.",
  };
  const preview = `<meta property="og:image" content="${e(absolute(image.src))}"><meta property="og:image:width" content="${image.width}"><meta property="og:image:height" content="${image.height}"><meta property="og:image:alt" content="${e(image.alt)}">`;
  const head = `<meta property="og:type" content="${view.type ?? "website"}">${preview}${canonical ? `<link rel="canonical" href="${canonical}"><meta property="og:url" content="${canonical}">` : ""}${robots ? `<meta name="robots" content="${robots}">` : ""}${alternate ? `<link rel="alternate" type="text/markdown" href="${e(alternate)}">` : ""}${status === 200 ? `<link rel="describedby" href="${e(llms)}">` : ""}${status === 200 ? view.head ?? "" : ""}${status === 200 && view.ld ? jsonLdScript(view.ld) : ""}`;
  const nav = [["/", "Catalog"], ["/providers/", "Providers"], ["/models/", "Models"], ["/evidence/", "Evidence"], ["/calculator/", "Calculator"], ["/articles/", "Articles"], ["/docs/api/", "API"], ["/docs/methodology/", "Methodology"]];
  const filled = fillShell(shell, {
    title: e(view.title), description: e(view.description), head, html: view.html,
    nav: nav.map(([href, label]) => `<a href="${href}"${href === "/" ? path === "/" || path.startsWith("/entr") ? ' aria-current="page"' : "" : `${path}/`.startsWith(href!) || ((path === "/docs/licensing" || path === "/docs/contributing" || path === "/docs/proof") && label === "Methodology") ? ' aria-current="page"' : ""}>${label}</a>`).join(""),
    dataset: datasetLines(meta, path === "/"),
  });
  return status === 200 && view.stylesheet ? filled.replace("</head>", `<link rel="stylesheet" href="${e(view.stylesheet)}"></head>`) : filled;
}

/** A page as the build writes it: its HTML and its markdown, made once. No request, no response. `cause`: why a page is a 503. */
export interface BuiltPage { address: string; status: number; html: string; markdown: string; cause?: unknown }

/**
 * The page at a canonical address (as `entryHref`, `providerHref`, `modelHref` write it, or one of FIXED_PAGES), in
 * HTML and in markdown: the two files the build writes for it (src/core/site-files.ts). An address
 * that is no page gives the not-found page, with status 404.
 */
export async function renderPage(address: string, deps: PageDeps): Promise<BuiltPage> {
  const made = await pageMaker(deps)(address);
  const shell = await deps.shell();
  if (!shell) throw new Error("Page template unavailable");
  const html = inShell(await shell.text(), made, deps.data.meta, address.replace(/\/+$/, "") || "/", deps.site);
  return { address, status: made.status, html, markdown: pageMarkdown(html, made.view, made.status, (path) => new URL(path, deps.site).toString()), ...(made.cause === undefined ? {} : { cause: made.cause }) };
}

/**
 * The markdown of a page: a few lines of front matter (its title and description, the HTML page it is a version of),
 * then the page's `<main>` and its footer, written as markdown. The raw JSON a page folds away is
 * left out; the page's markdown links the API that serves it.
 */
function pageMarkdown(html: string, view: View, status: number, absolute: (address: string) => string): string {
  const base = absolute(status === 200 ? view.canonical : "/");
  const options = { base, omit: (summary: string) => RAW_JSON_FOLDS.has(summary) };
  const front = [
    "---",
    `title: ${JSON.stringify(view.title)}`,
    `description: ${JSON.stringify(view.description)}`,
    ...(status === 200 ? [`canonical: ${base}`] : []),
    "---",
  ].join("\n");
  const main = htmlToMarkdown(elementHtml(html, "main") ?? view.html, options);
  const footer = elementHtml(html, "footer");
  return `${front}\n\n${main}\n${footer ? `\n---\n\n${htmlToMarkdown(footer, options)}\n` : ""}`;
}

/**
 * The footer's Dataset column. What changes with every publication (the dataset version, the publication time, the
 * models.dev commit, when Pi's catalog was last checked, a failed import) is on the home page only, so that every other
 * page is the same file whenever the same data is built (docs/design/static-at-deploy.md, section 1). Other pages link
 * to the home page's dataset column rather than repeating catalog-wide source timestamps.
 */
function datasetLines(meta: Meta, home: boolean): string {
  const imported = `<li>models.dev imported ${e(meta.upstream.fetched_at.slice(0, 10))}${home && meta.upstream.commit ? ` (<a href="https://github.com/anomalyco/models.dev/commit/${e(meta.upstream.commit)}"><code>${e(meta.upstream.commit.slice(0, 7))}</code></a>)` : ""}</li>`;
  const pi = meta.pi.snapshot ? `<li>Pi's catalog fetched ${e(meta.pi.snapshot.fetched_at.slice(0, 10))}${home && piRechecked(meta.pi) ? `, last checked ${e(meta.pi.snapshot.checked_at.slice(0, 10))}` : ""}</li>` : "";
  if (!home) return `<li><a href="/#dataset">${DATASET_LINK}</a></li>`;
  return `<li>Version <code>${e(meta.dataset_version)}</code></li><li>Published ${e(meta.generated_at.slice(0, 10))} ${e(meta.generated_at.slice(11, 16))} UTC</li>${imported}${meta.sync.last_attempt_ok === false ? '<li class="stale">The last import failed. This is the last good snapshot.</li>' : ""}${pi}${meta.pi.sync.last_attempt_ok === false ? `<li class="stale">${meta.pi.snapshot ? "The last import of Pi's catalog failed. Its data is the last good snapshot." : "The last import of Pi's catalog failed. This dataset has no Pi data."}</li>` : ""}`;
}
/** The words of the link from every other page's footer to the home page's Dataset column. */
export const DATASET_LINK = "Version and publication";

export { PAGE_SHELL };
