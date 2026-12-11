# providers.dev built whole at deploy

Status: built. Designed 2026-11-28 against `main` at `bca7339`; tasks 1 to 6 (section 7) live on 2026-11-29. The README
says how the site is built and served now.
Updated by `docs/design/dynamic-markdown-twins.md`: `wrangler.jsonc` uses a positive-only `run_worker_first` list with
`not_found_handling: "none"`. That note's packed twins are retired: on Workers Paid (100,000 static files per version,
section 3) every markdown twin is again a plain static file beside its page, served without the Worker.

The other design notes of this repository are in `design/`. This one is at the path its brief named.

## Why

The Worker `providers-dev` runs on Workers Free, where a request is stopped at 10 ms of CPU. Today it builds every
page of providers.dev on every request: 11 to 23 ms warm, 170 to 440 ms when the index loads. 1,789 requests were
stopped in the 7 days to 2026-11-28, and on 2026-11-26 the Worker took 107,309 requests, over Free's 100,000 a day.

The owner decided (2026-11-28): every page is built at each publication, on the Free plan, with two files per page
(the page and its markdown twin), with no page built on request and no second Worker for providers.dev. He knows
this reaches Free's 20,000 files between January and March 2027 and that it then needs a new decision from him.

## The design in short

- **Every page and its markdown twin is a file**, written by a build script after `astro build`: 14,879 files today.
- **The pages of entries, providers and models go out without the Worker**, with the styles and fonts. That is 99.9%
  of the page files.
- **The Worker keeps** the API, the redirects, the product sites, and the few pages and root files whose address
  another hostname also has (the home page, `/evidence/`, `/docs/…`, `robots.txt`, the sitemaps, `llms.txt`). For
  those it passes a built file through: about 1 ms.
- **The API never loads the index from files again.** The index goes into the Worker's own bundle and is loaded when
  the isolate starts: the fields the queries read as objects, the summaries as bytes that are never parsed. Large
  answers are passed through from files, never parsed and written again.
- **A page carries nothing that changes with every publication**: no dataset version, no publication time, no "last
  checked". Those stay on the home page and in `/api/v1/meta`.
- **The file count is watched** by the build: stated in every run, a warning from 80,000, a failed build at 95,000
  (on Workers Paid; 18,000 and 19,500 while the site was on Free).
- **Data files: 1,449 today, about 1,090 after.** One snapshot, no snapshot folder, no pointer.

Total after, on today's data: **about 16,070 files**, 3,930 under the limit.

## What the owner must decide

Each has a recommendation. Sections 2, 4 and 6 give the detail.

| # | Decision | Recommended |
|---|---|---|
| D1 | A page of an entry, a provider or a model no longer answers in markdown to `Accept: text/markdown` or `?format=markdown`: without the Worker in front, nothing can read the header. Its markdown stays at its own address (`….md`, `…/index.html.md`), named in the page's head. The home page, `/evidence/` and `/docs/…` keep answering both ways. The other choice: the Worker in front of every page; each page view is then a Worker request (about 1 ms, counted in the 100,000 a day). | Accept the loss |
| D2 | List views. A filter, a sort or a further page of a list cannot be a file. `/`: page one is built; every other view is shown by the browser from the API, as it already is when a visitor changes a filter. `/providers/`, `/models/` and `/evidence/` are built whole, every row on one page, with no paging. Without JavaScript an address with a query shows the plain page. | Accept |
| D3 | What leaves every page: the dataset version, "Published …", the models.dev commit, "last checked" of Pi's catalog, and the notice of a failed import. They stay on the home page's footer and in `/api/v1/meta`. Every other footer keeps the two import dates and links to the home page's. | Accept |
| D4 | `www.providers.dev`, plain `http://` and the product hosts answer the pages of entries, providers and models with 200 instead of a redirect or a 404, because files are served whatever the hostname. Each page names `https://providers.dev/…` as canonical. Two zone settings restore the redirects: "Always Use HTTPS" on, and one redirect rule from `www` to the apex. Both are free and both are in the owner's Cloudflare account. | Turn both on |
| D5 | `/data/providers/{id}.json` goes (336 files, 42 MB). No program of ours reads it and no page names it. The same data is `/api/v1/providers/{id}?view=full`. | Let it go |
| D6 | On a day whose import brought anything new, every entry changes, because each models.dev value carries the day of the import. So the first such publication of a day uploads every page (366 MB); later ones that day upload only what changed. Changing what that date means is a change of the data, not of this design. | Accept; measure the upload on the first deploy |
| D7 | After the switch, one read of the Worker's analytics (stopped requests, CPU) to confirm the result. Read-only, in his account, on his word. | Allow once |

Not proven yet: that Cloudflare accepts the index inside the Worker's bundle on Free and does not count the
isolate's start against a request's 10 ms. Task 5 (section 7) proves it on its own, after the pages are safe, and
can be taken back alone.

---

## 1. What is built at deploy, and how

### The tool: a build script

`astro build` stays as it is: it compiles the shell, the documents and the product sites. The pages of the catalog
are not Astro pages; they are made by `handlePage` (`src/core/pages.ts`) from API answers. A script calls that same
code for every address and writes the result. Astro would need a wrapper page per family and would run slower for
the same HTML.

```
npm run build =
  npm run data          resolve the dataset (as today) and write the files below
  astro build           the shell, the documents, the product sites
  finalize-site.ts      as today
  build-pages.ts        NEW: data files into dist/, every page and twin, 404, sitemaps, llms.txt, _headers
  count-files.ts        NEW: the file count (section 3)
```

`build-pages.ts` answers the pages' API calls with `handleApi` in the same process, over the dataset just built, and
keeps the answers that repeat (`/api/v1/meta`, `/api/v1/facets`). One renderer, one query code, as `AGENTS.md`
requires. The markdown twin is made from the page's HTML by `htmlToMarkdown`, as today.

Two files that would have one address stop the page that came second, not the build: the page that owns the address
is written, the other is left out, and `/api/v1/meta` lists an issue (`page-address-taken`). Today no id ends in
`.md` or `.html` and no two ids differ only in case.

### The files

| What | Address | File in `dist/` | Count today |
|---|---|---|---|
| Entry page | `/entries/{provider}/{model}` | `entries/{provider}/{model}.html` | 6,591 |
| Its twin | `/entries/{provider}/{model}.md` | `entries/{provider}/{model}.md` | 6,591 |
| Provider page and twin | `/providers/{id}/`, `…/index.html.md` | `providers/{id}/index.html`, `index.html.md` | 672 |
| Model page and twin | `/models/{lab}/{model}/`, `…/index.html.md` | `models/{lab}/{model}/index.html`, `index.html.md` | 1,008 |
| Home, `/providers/`, `/models/`, `/evidence/`, four documents, each with its twin | as today | `index.html`, `index.html.md` in each folder | 16 |
| The not-found page | any missing address | `404.html` | 1 |
| Sitemaps | `/sitemap.xml`, `/sitemap-*.xml` | at the root of `dist/` | 6 |
| `/llms.txt` | `/llms.txt` | `llms.txt` | 1 |
| Headers of the files | | `_headers` (not a served file) | |

File names hold the id as it is, not encoded: `claude-opus-5-5@eu.html`. Checked on 2026-11-28 with Wrangler
4.161.0's local file layer, on sample files:

- `/entries/openai/gpt-5.5` serves `gpt-5.5.html` as `text/html`; the dot in the id does no harm.
- `….md` is served as `text/markdown; charset=utf-8` with no rule.
- `%40`, `%3A` and `%20` in an address find the file with `@`, `:` and a space; the other spelling gets a 307 to the
  encoded one. Upper case is kept and matters.
- `/providers/anthropic` gets a 307 to `/providers/anthropic/`; `/entries/a/b/` a 307 to `/entries/a/b`.

### API answers and data

Nothing of `/api/v1` becomes a served file of its own. Every API request still reaches the Worker, which checks the
parameters as today and then either answers from its bundle or passes a file through. Section 2 says how each
stays small. An answer per entry as its own file would be 6,591 more files and does not fit (21,470).

### What a page no longer carries

Measured: the dataset of 2026-11-27 and of 2026-11-28, both rendered with today's code. All 7,405 pages the two
share differ. What differs:

| On every page | Changes | After |
|---|---|---|
| Footer: `Version <dataset version>` | with any change of data | home page only |
| Footer: `Published <time>` | with every build | home page only |
| Footer: the models.dev commit | with every import that brought data | home page only |
| Footer and Pi marks: "last checked <time>" | with every scheduled run | home page only |
| Footer: "The last import failed" | when an import fails and when it recovers | home page only |
| Markdown front matter: `dataset_version`, `dataset_generated_at` | as above | removed; the twin's answer carries `X-Dataset-Version` |
| The import day beside every `models.dev` mark, and in the entry's record | once a day, on every entry | stays: it is the data (D6) |

With these gone, the same data and templates give the same bytes whenever they are built, so a push that changes a
product site's text uploads that text and nothing else.

The answer to "should 'checked at' leave every page": yes, and the version and the publication time with it. It
does not make a publication upload only the changed pages on the day's first import, because the import day is in
every entry's own record (`safe.*.sources[].date`, `documented_date`). 31 of 336 provider pages and 103 of 500 model
pages changed for another reason than a date; for entries the same count could not be taken, since the raw record
on the page holds the date.

`generated_at` keeps its meaning (when the publication was built) and its places: `/api/v1/meta`, the `meta` of
every API answer, the `X-Dataset-Generated-At` header. It must never go back: Provimux refuses an older one.

**Stale marks.** A page marks providers.dev evidence older than `stale_after_days` (90) as stale by today's date.
Built pages use the day of the build. The oldest evidence is dated 2026-11-04, so the first mark is due 2027-02-03.
One rule in the deploy gate keeps the marks right: a scheduled run that found nothing new still deploys when the
live publication was built on an earlier UTC day. Such a deploy uploads the pages whose marks changed and nothing
else.

---

## 2. What cannot be built at deploy

### 2.1 List views of the site

A list with a filter, a sort or an offset has no end of addresses. See D2.

| Page | Built | A query in the address |
|---|---|---|
| `/` | page one of the site's order (50 rows) | the browser reads it and asks `/api/v1/entries`, as `src/client/explorer.ts` does on every change of a filter. It must also do so when the page opens with a query. |
| `/providers/` (336 rows), `/models/` (504 rows) | whole, on one page | ignored |
| `/evidence/` | whole: every correction and evaluation, folded as now | ignored |

What is lost: filtering and paging without JavaScript, and the pages `?offset=50`, `?offset=100`… as indexed pages
(132 of the catalog, 7 of the providers, 11 of the models). Every entry stays reachable from its provider's page,
its model's page and the sitemaps. A built list page states itself as canonical, so an address with a query is
read as a copy of it.

### 2.2 The API

Every request is checked as today (an unknown parameter is still a 400). What changes is where the answer comes
from. The rule: **a request reads a few small files or none, and never parses what it only passes on.**

The measure used below: T-854 saw the 31 MB index load in 172 ms at best, 5.5 ms per MB read and parsed, and an
entries query answer in 2 to 4 ms warm, with its text written and hashed.

**In the Worker's bundle** (built by `npm run data` into `worker/generated/`, which `.gitignore` already names):

| File | What | Size today | In the Worker |
|---|---|---|---|
| `summaries.bin` | every summary as the JSON text the API sends, one after another, in the default order (provider id, model id) | 30.9 MB | bytes, never parsed |
| `rows` | per entry: the fields `runQuery` reads, `shard`, and where its summary is in `summaries.bin` | 1.3 MB | parsed once, when the isolate starts |
| `providers` | the provider summaries | 165 KB | parsed at start |
| `models` | the canonical models without their entries, each with the refs of its entries in order | about 300 KB | parsed at start |
| `meta` | `/api/v1/meta` | 12 KB | parsed at start |

Checked locally (Wrangler 4.161.0, `wrangler check startup`): such a Worker is 35.4 MiB (1.1 MiB gzipped) and starts
in 21 ms; a query over 6,591 rows that returns 200 summaries answers in 7 ms of wall time, HTTP included.
Cloudflare's limit is 64 MiB uncompressed on Free and Paid, with no compressed limit, and 1 second to start. At
8,900 entries the bundle is about 47 MiB. The build states the bundle's size beside the file count.

`runQuery` stays the one query code. It is given rows instead of summaries: `QueryRow` is the part of `Summary` it
reads, under the same names, so `matches` and `sortValue` do not change.

| Request | Who uses it | Answered from | Work per request |
|---|---|---|---|
| `GET /api/v1/meta` | pi-cache-keeper, the deploy gate | bundle | writes 12 KB |
| `GET /api/v1/entries?…` any filter, sort, page | **Provimux** (`provider=<12 fixed>&limit=200&offset=…`), **pi-cache-keeper** (`provider=<id>&limit=200&offset=…`), the site's home page, the public | rows, then the page's summaries as bytes | filters and sorts 6,591 rows; copies up to 200 summaries (0.9 MB); parses nothing, reads no file |
| `GET /api/v1/entries/{ref}` | the public; Provimux links the page, not this | rows for the entry; its summary as bytes; the provider from the bundle; the entry from its shard file | 1 file read and parsed, at most 256 KB (about 1.5 ms) |
| `GET /api/v1/listings?view=full&limit=40&provider=…` | **Provimux** (10 providers) | `listings.json` for the list; each listing's file passed through | parses 104 KB; passes up to 40 files through unparsed. Today: 23 to 24 ms |
| `GET /api/v1/listings`, `/listings/{provider}` | the site's build, the public | `listings.json`; the listing's file passed through | parses 104 KB |
| `GET /api/v1/providers`, `/models` (with `q`, filters, paging) | the site's lists, the public | bundle | filters 336 or 504 items |
| `GET /api/v1/providers/{id}` | the public | bundle; summaries as bytes | none read |
| `GET /api/v1/providers/{id}?view=full` | the public | as above, then `provider-models/{id}.json` passed through | as today |
| `GET /api/v1/models/{lab}/{model}` | the public, `llms.txt` | bundle; summaries as bytes | none read |
| `GET /api/v1/evaluations/cache`, `/limits` | the public | `evaluations.json` | parses 309 KB (about 1.7 ms) |
| `GET /api/v1/corrections` | the public | `corrections.json` | parses 14 KB |
| `GET /api/v1/facets`, `/openapi.json`, `/docs/{document}` | the site's build, the public | a built file passed through | none parsed |
| `GET /api/v1/catalog`, `/api.json`, `/data/catalog.json`, `/data/index.json` | the public, **groundtruth** (`/data/index.json`) | the stored gzip passed through with `Content-Encoding: gzip` | none. Today the Worker inflates 33 to 42 MB per request |
| `GET /data/entries/{provider}/{n}.json`, `/data/listings/{provider}.json` | **groundtruth**'s weekly run | the file passed through; the listing in its `{ meta, data }` | none parsed |

Details that keep these true:

- **Envelopes are written by the Worker.** A stored listing, evaluation list or correction list is the bare `data`.
  The Worker writes `{"meta":…,"data":` around it. So a stored file changes only when its own content does, and a
  full view of 40 listings is 40 files passed through.
- **One rule for the ETag**: made of the API's version, the publication, the path and the query, as `sendStreamed`
  does today, and of today's date where the query has `max_age_months`. No answer is hashed.
- **Entry shards** close at 40 entries or 256 KB, whichever comes first. Today 31 of 399 are larger, the largest
  475 KB; with the cap there are 409. `summary.shard` names the file, as now; groundtruth follows it.
- **The gzip exports.** The Worker passes its stored gzip on as it is (`encodeBody: "manual"`), and Cloudflare's
  edge is expected to decode it for a visitor who did not ask for gzip. Cloudflare's pages do not say so outright,
  so it is confirmed on the first deploy with a plain `curl`, which sends no `Accept-Encoding`: the body must be
  JSON. If the edge does not decode for such a client, the Worker keeps inflating for those clients only, as today,
  and that one request stays above 10 ms.
- **A test holds every route to its work**, as `tests/subrequests.test.ts` holds them to 45 reads today: no route
  parses more than 512 KB, and none reads a summary file. When `evaluations.json` passes that size the test fails
  and the list is split; no code for that now.

Nothing of the API is dropped. Its structure (`structure/api-v1.json`) does not change and its version stays.

### 2.3 What stays with the Worker for another reason

- **Redirects**: `www` and plain http, `/support/`, `/docs/support/`, `/provimux/…`, `/pi-cache-keeper/…`,
  `/teamvssolo/…`, `/entry?ref=…`, and `/providers`, `/models` without their slash.
- **The product sites.** A file is served on every hostname the Worker has, so `provimux.providers.dev/` would
  show providers.dev's home page if the Worker did not answer first. The home page, the documents, the evidence
  page and every file at the root share their address with a product site and therefore stay behind the Worker.
- **`/.well-known/api-catalog`**: a constant, as today.

---

## 3. Workers Free's limits

The account is on Workers Paid since 2026-12: the Paid column holds, 100,000 static files per version. Requests to
static files stay free and unmetered, so a page or twin served from a file costs no Worker request.

Cloudflare, "Limits" (`https://developers.cloudflare.com/workers/platform/limits/`, page dated 2026-11-25), read
2026-11-28:

| | Free | Paid |
|---|---|---|
| Static files per Worker version | 20,000 | 100,000 |
| Size of one file | 25 MiB | 25 MiB |
| Total size of a version's files | none stated | none stated |
| Worker size, uncompressed | 64 MiB | 64 MiB |
| Start of an isolate | 1 second | 1 second |
| CPU per request | 10 ms | 5 min (default 30 s) |
| Requests a day | 100,000 | no limit |
| Subrequests per request (a read of a file is one) | 50 | 10,000 |

"Requests to static assets are free and unlimited" (`…/workers/static-assets/billing-and-limitations/`, page dated
2026-11-12). `run_worker_first` takes a list of at most 100 patterns, `!` for "never the Worker"
(`…/workers/static-assets/binding/`, 2026-11-12). `_headers` takes 100 rules.

### The build against them

Today's data (6,591 entries, 336 providers, 504 models), measured by rendering every page:

| Files | Count | Size |
|---|---|---|
| Pages (7,440) and their twins (7,439) | 14,879 | 320 MB of HTML, 46 MB of markdown |
| Data (below) | about 1,090 | 99 MB |
| Product sites: provimux 44, pi-cache-keeper 10, teamvssolo 16 | 70 | 3.1 MB |
| `_astro/` | 17 | 0.4 MB |
| Root: icons, `og.png`, `robots.txt`, 6 sitemaps, `llms.txt` | 12 | 0.9 MB |
| The four documents as JSON | 4 | 0.1 MB |
| **Total** | **about 16,070** | **about 470 MB** |

The largest file is a provider's page, 2.2 MB; the limit is 25 MiB. No file comes near it.

### The data files: 1,449 today, about 1,090 after

| Today (`snapshots/<id>/`) | Files | After |
|---|---|---|
| `data/entries/{provider}/{n}.json` | 399 | **stay** (409 with the 256 KB cap): `/api/v1/entries/{ref}`, groundtruth |
| `data/provider-models/{id}.json` | 336 | **stay**: `/api/v1/providers/{id}?view=full` |
| `data/providers/{id}.json` | 336 | **go** (D5) |
| `data/listings/{id}.json` | 334 | **stay**, stored bare |
| `data/index-parts/` | 28 | **go**: the index is in the bundle |
| `data/sitemaps/` | 6 | **go** from the data: written at the root |
| `data/index.json.gz`, `data/catalog.json.gz`, `api.json.gz` | 3 | **stay** |
| `data/listings.json`, `evaluations.json`, `corrections.json` | 3 | **stay**, stored bare |
| `data/meta.json` | 1 | **goes** as a file: in the bundle, still answered at `/data/meta.json` |
| `data/LICENSE-models.dev.txt`, `LICENSE-pi.txt`, `NOTICE.txt` | 3 | **stay** |
| new: `facets.json`, `openapi.json` | | 2 |

The files sit in `dist/data/`, with no snapshot folder and no `current.json`. A deploy puts the Worker and its files
live together as one version, so nothing needs a pointer.

**Why two snapshots are in the local `dist/`: they are not deployed.** `stageSnapshot` keeps the previous
publication beside the new one, and `public/snapshots/` is not in git. A clean checkout on GitHub stages one: the
live deploy is 1,549 files today.

### The file count

Entries went from 6,200 (2026-11-17) to 6,591 (2026-11-28): 35.5 a day; models 3.5 a day. The catalog holds only
models released in 2026 and no rule takes one out in January. Each entry is two files, plus a shard per 40. That is
about 80 files a day at the rate seen, about 44 at the year's average of 600 entries per release month.

| Reaches | At 80 files a day | At 44 files a day |
|---|---|---|
| 18,000: the warning | about 2026-12-22 | about 2027-01-11 |
| 19,500: the build fails | about 2027-01-10 | about 2027-02-14 |
| 20,000: Cloudflare's limit | about 2027-01-16 | about 2027-02-25 |

A batch can move the count fast: +212 entries came in three days (2026-11-22 to 25).

Those were the gates of the Free plan. On Workers Paid they are 80,000, 95,000 and 100,000, and every markdown twin is
a file again: at 80 files a day from 17,803 files (2026-12-11), the warning is more than two years away.

**The watch** (`scripts/count-files.ts`, the last step of `npm run build`, so it runs in `Publish`, in `Check` and on
a laptop alike):

- It counts the files under `dist/` that a deploy would upload: all but `_headers`, `.assetsignore` and what
  `.assetsignore` names.
- Every run states the count: in the log and in the run's summary, with its parts (pages, twins, data, product
  sites, other), what is left under 100,000, and the size of the Worker's bundle.
- **From 80,000** it writes a GitHub warning: "N files of 100,000. The build stops at 95,000."
- **At 95,000** it fails the build, before any test or deploy, with:

  > This build has N files. Cloudflare's Workers Paid plan takes 100,000 per deploy, and this build stops at 95,000.
  > Nothing was deployed: the live site stays as it is. The owner must decide what to do
  > (docs/design/static-at-deploy.md, "The file count").

- The three numbers are constants in one place: `FILES_LIMIT = 100_000`, `FILES_STOP = 95_000`, `FILES_WARN = 80_000`.

What a failed build means: from that run on, no publication goes out, the scheduled runs fail four times a day, and
the live site keeps the last publication until the owner decides. The import of that run is not committed either,
since the build fails before the commit. Team vs Solo's pages (two files per run and per test, once its results
are in) count in the same total.

**If the files do not fit:** nothing here designs around it. That is the owner's decision when the build stops.

---

## 4. The Worker after

### `wrangler.jsonc`

```jsonc
"assets": {
  "directory": "./dist",
  "binding": "ASSETS",
  "not_found_handling": "404-page",
  "html_handling": "auto-trailing-slash",
  // The Worker first, but never for the three families of pages and the hashed files.
  "run_worker_first": ["/*", "!/entries/*", "!/providers/*", "!/models/*", "!/_astro/*"]
}
```

Checked locally on 2026-11-28 (Wrangler 4.161.0): under a `!` pattern the Worker is never called. A file is served;
a missing address gets `404.html` with status 404; `POST` gets 405. Every other path reaches the Worker, as today.
A product site must therefore never have a page under `/entries/`, `/providers/` or `/models/`.

### What the Worker does

| Request | The Worker |
|---|---|
| `www`, plain http (seen at the edge) | 301, as today |
| A product host | serves that site's folder, as today |
| `/support/`, `/provimux/…` and the like, `/entry?ref=…`, `/providers`, `/models` | 301, as today |
| `/api/v1/…`, `/api.json`, `/data/…` | the API (section 2.2) |
| `/`, `/evidence/`, `/docs/{document}/` and their markdown addresses | passes the built file through. Markdown for `Accept: text/markdown` and `?format=markdown`, with `Vary: Accept` and the `Link` header, as today |
| `/sitemap*.xml`, `/llms.txt`, `robots.txt`, icons | passes the file through |
| `/.well-known/api-catalog` | the constant, as today |
| anything else | `404.html`, status 404 |

### What is deleted from it

- Rendering a page: `handlePage` is no longer called by the Worker, and the shell is no longer read at request time.
- `readSnapshot` (`src/core/snapshot.ts`): the pointer, the lazy load of 28 index parts, the cached publication.
- Writing `/llms.txt` on request, and the two API calls it makes.
- Reading the sitemaps from the snapshot.
- `withAssetCache` and `isHashedAsset`: one `_headers` rule gives `/_astro/` its year.
- The 503 "snapshot unavailable" path for pages: a built page cannot lack its data.

### `_headers`, written by the build

`_headers` reaches every file, served directly or passed through by the Worker (checked locally).

```
/*
  X-Content-Type-Options: nosniff
  Content-Signal: search=yes, ai-input=yes, ai-train=yes
/_astro/*
  Cache-Control: public, max-age=31536000, immutable
/entries/*
  Cache-Control: public, max-age=300, stale-while-revalidate=3600
  X-Dataset-Version: <version>
/providers/*            (the same two)
/models/*               (the same two)
/entries/*.md
  Link: <https://providers.dev/entries/:splat>; rel="canonical"
/providers/index.html.md
  Link: <https://providers.dev/providers/>; rel="canonical"
/models/index.html.md
  Link: <https://providers.dev/models/>; rel="canonical"
/providers/:id/index.html.md
  Link: <https://providers.dev/providers/:id/>; rel="canonical"
/models/:lab/:model/index.html.md
  Link: <https://providers.dev/models/:lab/:model/>; rel="canonical"
```

A twin keeps naming its page as canonical, so a search engine shows the page and not its copy. No rule names the
publication time: with it, every build would change `_headers`, and two builds of the same data are to differ only in
the home page and its twin (section 1).

### The frame of the code

Names and shapes for the workers; no file of code is part of this design.

```ts
// src/core/query.ts: what runQuery reads of an entry. Summary satisfies it; a row of the bundle is exactly it.
export type QueryRow = Pick<Summary,
  "ref" | "provider" | "model" | "name" | "family" | "canonical_id" | "type" | "access" | "origin" | "cache" |
  "cache_modes" | "context" | "max_output" | "evaluation_count" | "release_date" | "price_in" | "price_out" |
  "verified" | "shard"> & {
  cache_lifetime: { short: Pick<Summary["cache_lifetime"]["short"], "basis" | "safe_s">; long: /* the same */ };
  safe: { input_window: Pick<Summary["safe"]["input_window"], "value">; differing: Summary["safe"]["differing"] };
};
export function runQuery<Row extends QueryRow>(entries: readonly Row[], query: Query, today?: string): QueryResult<Row>;

// src/core/api.ts: what the API answers from. The Worker builds it from its bundle, the build and the tests from
// the published folder.
export interface ApiData {
  meta: Meta;
  /** One per entry, in the default order. */
  rows: readonly QueryRow[];
  /** The entry's summary as the JSON text the API sends. */
  summary(row: QueryRow): Uint8Array;
  providers: readonly ProviderSummary[];
  /** Each canonical model without its entries, and the refs of its entries in order. */
  models: readonly (CanonicalModel & { refs: readonly string[] })[];
  /** A file of the build, such as /data/listings/openai.json. Null when missing. */
  asset(path: string): Promise<Response | null>;
}
export function handleApi(request: Request, data: ApiData): Promise<Response>;

// src/core/pages.ts: a page as the build writes it. No Request, no Response.
export interface BuiltPage { address: string; html: string; markdown: string }
export function renderPage(address: string, deps: PageDeps): Promise<BuiltPage>;

// scripts/lib/count-files.ts
export const FILES_LIMIT = 100_000, FILES_STOP = 95_000, FILES_WARN = 80_000;
export function countFiles(dist: string): { total: number; parts: Record<string, number> };
```

---

## 5. The deploy

### Time and memory

`Publish` today: 5 to 7 minutes, of which `npm ci` 55 s, the build 12 s, the checks 5 min, the deploy 14 s.

Measured on the owner's Mac (2026-11-28), every page and twin asked of today's Worker code one after the other,
each page made twice (once for HTML, once for markdown): 100 to 120 s, 750 MB at the peak. The build makes each page
once and repeats `meta` and `facets` from memory, so about half that here. A GitHub runner is slower; expect 2 to 4
minutes and under 1 GB. The runner of a public repository has 16 GB.

The checks get shorter: `tests/agents.test.ts`, `tests/seo-meta.test.ts` and `tests/crawl.test.ts` render every page
through the Worker today; they read the built files instead.

The upload: the day's first publication with new data sends every page, 366 MB (D6). Wrangler sends only the files
Cloudflare does not hold, in batches. How long that takes from a runner is not known and is measured on the first
deploy. The job's `timeout-minutes` goes from 20 to 30.

### The workflow

No step is added or removed. `npm run build` does more, and fails at 95,000 files.

- **The scheduled imports**: unchanged. `data/upstream`, `data/sources`, `data/pi` are committed as today.
- **The deploy gate** (`scripts/lib/deploy-gate.ts`): unchanged but for one rule, for the stale marks (section 1): a
  scheduled run with nothing new deploys when `generated_at` of the live `/api/v1/meta` is of an earlier UTC day.
  It reads the same two things as today: the live version's message and the live `/api/v1/meta`, which costs the
  Worker about 1 ms.
- **A push**: builds, checks, deploys. With pages that hold no time, a push that touches no data uploads only what
  it changed.

---

## 6. "The same as before", proven

### The comparison

`scripts/compare-site.ts`, run by hand and in the pull request of the switch; not part of `npm run check`.

1. It builds the dataset once, with one fixed instant for `generated_at`.
2. **Before**: the commit before this work, checked out beside, its Worker and its `dist/` started locally with
   Wrangler on a free port (never 8787). **After**: the new build, started the same way. Both run Cloudflare's own
   file layer, so redirects, 404s and headers are the real ones.
3. It asks both for every address of the list below and compares status, headers and body.
4. It writes every difference that the table of allowed differences does not cover. **Acceptance: none.**

The addresses, taken from the dataset and from fixed tables in the script:

| Family | Addresses | Today |
|---|---|---|
| Every page | `/`, the lists, `/evidence/`, the documents, each provider, model and entry | 7,439 |
| Every markdown twin | each of the above | 7,439 |
| API, one object | each `/api/v1/entries/{ref}`, `/providers/{id}` (both views), `/models/{id}`, `/listings/{id}`, `/docs/{document}` | about 8,500 |
| API, lists | each list plain; each parameter once valid and once refused; each sort key in both orders; the README's examples | a table |
| Our programs' own requests | Provimux's two, page after page; pi-cache-keeper's `meta` and its pages per provider; groundtruth's `/data/index.json`, shards and listings; the gate's `meta` | a table |
| Exports and data | `/api.json`, `/api/v1/catalog`, `/data/catalog.json`, every `/data/entries/…`, `/data/listings/…`, the licence files | about 750 |
| Crawlers and agents | the sitemaps and every address in them, `robots.txt`, `/llms.txt` and every link in it, `/.well-known/api-catalog` | |
| Redirects and missing addresses | `www` and plain http; `/support/`, `/docs/support/`, `/provimux/x`; `/entry?ref=…`; each family with and without its slash; a missing provider, model, entry and twin; `/site-shell/`, `/snapshots/x`, `/current.json`; `POST` and `OPTIONS` | a table |
| The product hosts | every page and file of the three sites, and a missing address on each | |

API bodies are compared as parsed JSON, and byte for byte where a file is passed through. Page bodies are compared
byte for byte after the parts named below are taken out of both.

### What may differ, and why

| What | Before | After | Why |
|---|---|---|---|
| Footer's dataset lines; Pi's "last checked"; two lines of the twin's front matter | on every page | home page only | section 1 (D3) |
| `/providers/`, `/models/`, `/evidence/` | 50 rows and page links | every row | D2 |
| A list page with a query | the view | the plain page; the browser shows the view on `/` | D2 |
| Markdown by `Accept` or `?format=markdown` on an entry, provider or model page | markdown | HTML; no `Vary: Accept` | D1 |
| `Link` header of an entry, provider or model page | names the twin and `llms.txt` | none; both links are in the page's head | a header per page cannot be written for entries |
| Slash and encoding redirects in the three families | 301 | 307 | Cloudflare's file layer answers them |
| `www`, http and product hosts, in the three families | 301 or 404 | 200, canonical to `https://providers.dev/…` | files are served on every host (D4) |
| A missing address in the three families | the page for it, markdown for a twin, `no-store`, `X-Robots-Tag: noindex` | `404.html` for all, with the family's five minutes and no `X-Robots-Tag`; the page's own robots meta says `noindex` | the file layer answers it |
| `POST` to a page of the three families | 405 with `Allow` | 405 | the same |
| `ETag` of a page; of an API answer | a hash of the page; a hash of the body | the file's hash; made from version, path and query | opaque either way; HTML pages already reach visitors without one |
| `/data/providers/{id}.json`, `/data/index-parts/…`, `/data/sitemaps/…` | 200 | 404 | D5; the other two were never public addresses |
| The gzip exports | inflated by the Worker | `Content-Encoding: gzip` | section 2.2; the body after decoding is the same |
| `/_astro/` file that does not exist | 404, revalidated | 404 with the year's lifetime | one `_headers` rule covers the folder; a hashed name never comes back |

Anything else that differs is a fault.

### What stays after the switch

The comparison and the old Worker's code are deleted once the switch is live. What stays in `npm run check`:

- every address of the sitemaps has its file and its twin, and the counts match `meta`;
- a page and its twin say the same (`tests/agents.test.ts`, reading files);
- two builds of the same data at two instants give the same page files;
- the work per API route (section 2.2);
- the file count and its two thresholds.

After the first deploy, by hand: a sample of live addresses of each family (status and type), the plain `curl` on
`/api.json`, and the analytics read of D7: no request stopped for CPU.

---

## 7. The order of the work

Each task ends deployable. The pages come first: they are nearly all of the stopped requests.

| # | Task | Its test | Needs |
|---|---|---|---|
| 1 | **The file count is watched.** `count-files.ts` as the last step of the build; the run's summary; the warning; the failure. | Unit tests of the three ranges on made-up folders; `tests/workflow.test.ts` holds the build step to it; today's build reports 1,549. | |
| 2 | **A page carries nothing of the publication as a whole.** Footer, Pi marks, front matter (section 1). The lists built whole; the home page's script loads the view of the address. | Two builds of one dataset at two instants: every page but the home page byte-equal. `tests/pages.test.ts`, `tests/render.test.ts` for the lists. Seen in a browser. | D2, D3 |
| 3 | **The build writes the pages.** `build-pages.ts`: every page and twin, `404.html`, sitemaps, `llms.txt`, `_headers`; data in `dist/data/`, no snapshot folder, no pointer; the page that came second on one address left out with an issue. The Worker still renders, reading `/data/` without the pointer. | The lasting tests of section 6 on the built files. The time and memory of the build step stated in the run. | 2 |
| 4 | **The switch.** `run_worker_first` narrowed; the Worker passes built files through and stops rendering. | The comparison of section 6 with no difference outside the table. Then the deploy, the live sample, the upload's time, and D7. | 3; D1, D4 |
| 5 | **The API from the bundle.** `rows`, `summaries.bin`, `providers`, `models` and `meta` in the Worker; `handleApi` over `ApiData`; envelopes written by the Worker; listings and exports passed through; shards capped; `data/providers/` and `data/index-parts/` gone. | The comparison's API families with no difference; the work-per-route test. On Cloudflare: the deploy is accepted at 35 MiB; then the plain `curl`, and a second analytics read: no request stopped. | 4; D5 |
| 6 | **Delete and describe.** What section 8 lists; the gate's rule for the day; README and `AGENTS.md` say how the site is built now. | `npm run build && npm run check`; no file imports a deleted module; the README's commands run. | 5 |

Tasks 1 and 2 touch different files and can be taken together. If task 5's deploy is refused, or the analytics show
requests stopped when an isolate starts, task 5 is taken back (task 4's state stays live, with the API as it is
today) and the numbers go to the owner; nothing here designs around that.

---

## 8. What this lets us delete

| Gone | Why it was there |
|---|---|
| `scripts/stage.ts`, `scripts/lib/stage.ts`, `npm run stage`, `npm run refresh:data` | staging a snapshot folder and its pointer |
| `public/snapshots/`, `current.json`, the second local snapshot | a request pinned to one publication; a deploy does that |
| `src/core/snapshot.ts` | the pointer, the lazy index, the publication kept per isolate |
| `data/index-parts/`, `INDEX_PART_SIZE`, `MAX_INDEX_PARTS`, `indexPartSize` | the index read in parts under the 50-read cap |
| `data/providers/{id}.json` | no reader |
| The gzip reading of `src/core/assets.ts` | the Worker inflating exports and index parts |
| In `src/core/pages.ts`: the request and the response around a page (405, 304, `ETag`, `Vary`, redirects to the slash form), `pageParams`, the evidence page's offsets | pages answered by the Worker; views of lists |
| `listIndexing` in `src/core/crawl.ts`; the page links of the providers, models and evidence lists | indexed pages of a list |
| `withAssetCache`, `isHashedAsset` in `src/core/cache-control.ts` | the Worker setting the lifetime of hashed files |
| The `_headers` that `publish.ts` writes into a snapshot | headers for `/data/` that never reached an answer of the Worker |
| `llms()` in `worker/index.ts` | `llms.txt` written per request |
| `tests/subrequests.test.ts`, `tests/memory.test.ts`, `tests/page-params.test.ts`; parts of `tests/cache-control.test.ts` | the caps and the leniency they held; the work-per-route test replaces the first two |
| `scripts/compare-site.ts` and the checked-out old Worker | after task 4 and 5 are live |
| README: "Worker memory", "Worker subrequests", the snapshot paragraphs. `AGENTS.md`: "for the API and all public HTML routes", "The Worker reads versioned snapshot assets at runtime; no dataset is bundled into its code", `npm run refresh:data` | rewritten in task 6 to say what is true then |

`FULL_LISTING_LIMIT` (40) stays: it is in the API's contract, and a full view still reads a file per listing.

---

## Sources and measurements

- Cloudflare's pages, read 2026-11-28, with the date each page states: Limits (2026-11-25); Static Assets: billing
  and limitations (2026-11-12), binding (2026-11-12), headers (2026-11-12), redirects (2026-08-25), HTML handling
  (2026-04-23), direct upload (2026-11-12); Response (2026-11-18); Content compression (2026-11-25); Errors
  (2026-11-28). No page says whether the start of an isolate counts in a request's CPU; Limits lists the two apart.
- What fails today: the read-only investigation of 2026-11-28 (T-854).
- The file count, the growth and the dates: built from six commits of `main`, 2026-11-17 to 2026-11-28.
- Page sizes, build time, memory, and what differs between two publications: every page of the datasets of
  2026-11-27 and 2026-11-28 rendered with the code of `bca7339`.
- File routing, `_headers`, encoded addresses, missing addresses, methods: sample files under Wrangler 4.161.0's
  local file layer, 2026-11-28. A local check is not Cloudflare; task 4's comparison and live sample repeat it.
- The bundle: a Worker with today's 30.9 MB of summaries, `wrangler deploy --dry-run` and `wrangler check startup`,
  2026-11-28, locally.
