# A smaller Worker bundle

Status: proposed on 2026-12-08, for the chief and the owner to decide (the table in section 1). Spec
`pdev-worker-bundle`, item `PWB-02`. Written against `main` at `2866f97`, the publication built from it (dataset
`7096adcb99feedc3`, generated `2026-12-08T07:56:17.445Z`, 6,910 entries, 318 providers), Node 26.14 and Wrangler
4.161.0. Nothing here is built. Every byte count below was read from that build's files and from
`wrangler deploy --dry-run`; every time was measured on that data. Section 12 says how to repeat them, and section 13
what could not be checked.

`main` has moved since (`dbd1727`: the first step of `docs/design/dynamic-markdown-twins.md` and the 56 MiB warning).
Its deploy reported 50,127 KiB (1,850 KiB gzipped) at 7,041 entries. The slope measured here predicts 50,121 KiB for
7,041 entries, so the numbers below describe `main` as it is, 131 entries later.

This note follows `docs/design/static-at-deploy.md` and `docs/design/dynamic-markdown-twins.md`. It changes one thing
the first of them fixed: which data the Worker carries in its bundle.

## Why

The Worker's bundle is 49,213 KiB of the 65,536 KiB Cloudflare takes, and each new entry adds 7.1 KiB. At that slope
the build's warning (56 MiB) starts near 8,080 entries and the upload is refused near 9,260. At the 26 to 36 entries a
day seen since late November that is early January 2027 for the warning and February to early March for the refusal;
one large provider moves it by days (the sync of 2026-12-08 added 131 entries).

82% of the bundle is one table, and one page reads it: the homepage's table of entries.

## 1. The design in short

- **Every entry is in the bundle three times.** A rich summary of 5,984 bytes for the homepage's table
  (`summaries.bin`), a row to filter and sort by (`rows.txt`, 592 bytes), and the API's own summary (`v2-index.txt`,
  530 bytes). Only the third is the public contract. The code is 1,072 KiB, of which 782 KiB is Zod, and the Worker
  validates nothing.
- **No table of the retired `/api/v1` is left in the bundle.** `models.txt` and `exports.txt` are published and not
  placed in the Worker. What is left is in the old shape and still read.
- **Three changes take nothing from anybody**, change no byte of `/api/v2/*`, and cut the bundle to 26,757 KiB
  (41% of the limit): the rows of the homepage's table carry only the fields the table shows (-17,557 KiB), the Worker
  imports no code it does not run (-1,012 KiB), and one index replaces three (-3,887 KiB). The slope falls from 7,100
  to 3,945 bytes an entry. It is still a slope: 64 MiB is reached near 17,000 entries.
- **The rows of the homepage's table leave the Worker.** The build already renders each row; it writes them into
  static files a browser fetches, grouped by provider, and the explorer asks the public `/api/v2/entries` which rows to
  show. The bundle becomes 3,934 KiB (6% of the limit, 254 KiB gzipped) and grows by 562 bytes an entry: 13,869 KiB at
  25,000 entries. The table looks the same; a new view costs a browser 6 to 45 small requests for files where it costs
  one request today, and the Worker's work for it falls.
- **The search is prepared once, when an isolate starts.** Today each request lowercases a string per entry and sorts
  what matched. The worst query measured takes 4.5 ms at 6,910 entries, 10.9 ms at 15,000 and 19.3 ms at 25,000 on a
  laptop, against 10 ms of CPU a request. Prepared, the same queries give the same rows in 0.2, 0.3 and 0.45 ms.
- **The build fails on the bundle's size**, uncompressed and gzipped, measured the way Wrangler measures it, and on a
  module the Worker should not carry. Today it only warns, at 56 MiB, and does not look at the gzipped size.
- **A fourth step is designed and not asked for**: the index written as columns, 791 KiB at 6,910 entries and 97 bytes
  an entry. It is worth doing only if the index itself becomes the problem (section 6.7).

What the chief and the owner have to decide:

| # | Decision | Recommended | The other way |
|---|---|---|---|
| 1 | Which compressed limit holds on Workers Free | Treat 3 MiB gzipped as the limit, gate on it, and have Cloudflare's "Limits" page read once and written into `static-at-deploy.md` (section 3) | Keep "no compressed limit" as the repository says today; the uncompressed gate alone then holds |
| 2 | Where the homepage's rows live | Static files by provider, fetched by the browser (section 6.6) | Keep them in the Worker, trimmed: 41% of the limit today, full near 17,000 entries. Or a plainer table drawn from the API's summaries (the owner would see fewer columns). Or Workers Paid |
| 3 | Trim the rows first, as its own deploy | Yes: one small build-side change, a third of the bundle, weeks of room while the rest is reviewed | Skip it if the rows leave the Worker within days |
| 4 | Fail the build on size | Yes, at the numbers in section 8, uncompressed and gzipped | Warn only |
| 5 | Prepare the search at start, in this spec | Yes: it is the CPU side of the same growth, and no byte of an answer changes | Its own spec |
| 6 | The index as columns | Not now. Do it when the gate of section 8 warns | Now, with the rest |
| 7 | 25,000 entries | Not reachable on Free by this design or any other design of the bundle: a page per entry is 20,000 files near 15,000 entries (section 7). It needs its own spec | — |
| 8 | `/_catalog/entries` after the rows leave | Answers the publication and no rows for one release, so an open page reloads; removed in the next | Removed at once |

## 2. What is in the bundle

`wrangler deploy --dry-run` at `2866f97`: `Total Upload: 49212.95 KiB / gzip: 1833.16 KiB`. The build's own line said
`49,213 KiB of 65,536 (1,836 KiB gzipped)`; the two gzip figures differ because `scripts/lib/count-files.ts` adds
each module's gzip and Wrangler gzips all modules as one stream. A deploy from GitHub reported 1,821 KiB for the same
commit (another zlib).

| Module | Bytes | KiB | Share | gzip alone, KiB | Bytes an entry | gzip bytes an entry | Grows with | Read by |
|---|---:|---:|---:|---:|---:|---:|---|---|
| `summaries.bin` | 41,349,143 | 40,380.0 | 82.1% | 1,101.9 | 5,984 | 163.3 | entries | `/_catalog/entries` only: the rows of the homepage's table |
| `rows.txt` | 4,092,692 | 3,996.8 | 8.1% | 301.6 | 592 | 44.7 | entries | the filter and sort of `/api/v2/entries` and `/_catalog/entries`; the shard of `/api/v2/entries/{provider}/{model}` |
| `v2-index.txt` | 3,659,910 | 3,574.1 | 7.3% | 216.7 | 530 | 32.1 | entries (3,621,973 B), providers (37,803 B) | the answers of `/api/v2/entries`, `/api/v2/providers`, `/api/v2/providers/{provider}` |
| `index.js` | 1,098,231 | 1,072.5 | 2.2% | 192.5 | — | — | the code | every request |
| `providers.txt` | 158,701 | 155.0 | 0.3% | 13.7 | — | — | providers (499 B each) | four fields of it: id, name, access, origin |
| `v2-meta.txt` | 21,289 | 20.8 | 0.04% | 5.7 | — | — | — | `/api/v2/meta`, sent as it is |
| `meta.txt` | 14,099 | 13.8 | 0.03% | 3.6 | — | — | — | the headers of every answer, `NOTICE.txt`, `llms.txt` |
| **Total** | **50,394,065** | **49,212.95** | | **1,835.8** (one stream: 1,833.2) | **7,100** | **239.4** | | |

Nothing in it is pretty-printed: no module has a newline or a `": "`. The weight is content.

**The retired `/api/v1`.** `data/published/bundle/` also holds `models.txt` (533,573 bytes) and `exports.txt`
(1,316 bytes). `scripts/lib/bundle-files.ts` does not place them in the Worker, and `worker/bundle.ts` passes `"[]"`
and `"{}"` in their place. No table of the retired API is bundled. The four modules `meta`, `rows`, `providers` and
`summaries` are in the old shape (`src/core/bundle.ts`) and each is still read, as the last column says.

**The code**, from esbuild's metafile (inputs 1,092,956 bytes):

| Input | Bytes | Why the Worker has it |
|---|---:|---|
| Zod | 782,123 (its locales 372,792) | `src/core/schema.ts` and the contracts build schemas at module scope. The Worker calls none |
| `src/core/contract.ts` | 129,067 | `worker/app.ts` → `crawl.ts` (for `SITE`, `SITEMAP_PATH`) → `api.ts` → `openapi.ts` → `contract.ts` |
| `src/core/schema.ts` | 39,858 | `src/core/v2/api.ts` → `resources.ts` (for one function) → `schema.ts` |
| `src/core/workday.ts` | 28,128 | `worker/app.ts` → `pages.ts` (for `isPage`, `RETRY_AFTER_S`) → `workday.ts` |
| `src/core/policy-contract.ts`, `metadata-contract.ts` | 27,486 | through `schema.ts` |
| `src/core/docs-view.ts`, `calculator-page.ts`, `introductory.ts`, `articles.ts` and others | about 30,000 | through `pages.ts`, `render/` and `crawl.ts` |
| What the Worker runs: `worker/app.ts`, `v2/api.ts`, `query.ts`, `http.ts`, the routes | about 60,000 | |

A dry run with the unused modules left out gave an `index.js` of **61,536 bytes** (16,741 gzipped).

**The start of an isolate.** `wrangler check startup` on a laptop: 96 to 211 ms over three runs, against Cloudflare's
1 second. The profile's largest costs are code the Worker does not use: `toLocaleString("en-US")` called at module
scope in `src/core/calculator-page.ts` (45 ms, the first use of ICU), the `localeCompare` sort of each provider's
entries in `browseIndex` (39 ms), Zod building its schemas (21 ms). The same bundle without the unused modules
starts in 34 to 35 ms.

## 3. The limits

| Limit, Workers Free | Value | Where it was checked |
|---|---|---|
| Worker size, uncompressed | 64 MiB (65,536 KiB) | Wrangler 4.161.0: `MAX_UNCOMPRESSED_SIZE_BYTES = 64 * 1024 * 1024`, used only to colour "Total Upload"; `BUNDLE_LIMIT` of `scripts/lib/count-files.ts` since `a88ec5c`; `static-at-deploy.md` |
| Worker size, gzipped | **3 MiB, not confirmed here** | See below |
| Start of an isolate | 1 second | `static-at-deploy.md`; the upload fails with code 10021 |
| CPU a request | 10 ms | `static-at-deploy.md` |
| Memory of an isolate | 128 MB | `static-at-deploy.md` |
| Subrequests a request | 50 (this repository holds a route to 45 reads, `tests/work.test.ts`) | `static-at-deploy.md` |
| Files a deploy, bytes a file | 20,000 and 25 MiB | Wrangler: `MAX_ASSET_COUNT_DEFAULT`, `MAX_ASSET_SIZE` |

**The compressed limit is the one open fact.** This repository says twice that there is none
(`static-at-deploy.md`: "64 MiB uncompressed on Free and Paid, with no compressed limit"; `dynamic-markdown-twins.md`,
from Cloudflare's "Limits" page dated 2026-11-25). The task this note answers states 3 MiB compressed on Free, which is
also what Cloudflare's page said for years (3 MB on Free and 10 MB on Paid after gzip, and 64 MB before). Wrangler
carries no compressed constant at all: it prints the gzipped size and leaves the refusal to the API (code 10027,
"exceeded size limits"). The page could not be read while this was written.

The design does not wait for the answer. It treats 3 MiB gzipped (3,072 KiB) as the limit, and every table below gives
both sizes. Today's bundle is at 59.7% of it (1,833 KiB) and grows 239 gzipped bytes an entry: 3 MiB near 12,200
entries, after the uncompressed limit near 9,260. If the page says there is no compressed limit, the gzip gate of
section 8 is still a cheap second guard, and decision 1 is to keep it or drop it.

## 4. Dead and duplicate weight

What can go with nothing moved out of the Worker and no change to any public answer:

| | What goes | Uncompressed, KiB | gzip, KiB | Bytes an entry |
|---|---|---:|---:|---:|
| A | **Fields of a table row that the table never shows.** `rowHtml` reads 16 of a summary's top-level fields; `summaries.bin` carries all of them. Unread: `cache_lifetime` (4,477,240 B), `price_at_publication` (4,062,791), `input_window` (3,013,729), `request_controls` (2,739,006), `effort`, `cache_mode_support`, `canonical_id`, `counted_price` and the smaller ones | -17,557 | -453 | -2,602 |
| B | **Code the Worker never runs** (section 2) | -1,012 | -176 | 0 |
| C | **Three indexes that say the same thing.** 18 of the 23 fields of a row of `rows.txt` are in `v2-index.txt` under the same name or another; its own are the cache modes, the lifetimes, the shard and the row's place in `summaries.bin`. `providers.txt` adds one field, `origin`, to the index's providers | -3,887 | -301 | -554 |
| | **All three** | **-22,456** | **-930** | **-3,156** |
| | The bundle then | 26,757 (40.8%) | 903 (29.4%) | 3,945 |

A was measured by rendering all 6,910 rows through a recorder of every property read, with the explorer's own options:
230 paths under 16 top-level fields (`ref`, `provider`, `model`, `name`, `status`, `access`, `origin`, `release_date`,
`verified`, `price_in`, `price_out`, `price_from`, `overridden_fields`, `pi`, `pricing`, `safe`). The rows rendered from
the trimmed summaries equal the rows rendered from the whole ones, 6,910 of 6,910. Trimming below the top level
(only the 230 paths) would save a further 5,437 KiB and is not proposed: it ties the data to the renderer's
internals, where a `Pick` of 16 fields is a type the compiler holds.

This is real and it is not enough. The slope is still 3,945 bytes an entry: 57,921 KiB at 15,000 entries and
96,442 KiB at 25,000.

## 5. Where the per-entry bytes can go

What grows with entries is the table's rows (3,382 bytes an entry once trimmed) and the index (569). The index has to
stay in the Worker: a query reads every entry, and the Worker cannot read an index file on a request (20 ms to parse
it, against 10 ms). The rows are the question. Seven places were weighed; the sizes are of the whole bundle with
sections 4 B and C done.

| Where the table's rows live | Bundle at 6,910 / 15,000 / 25,000, KiB | gzip, KiB | Files added | The Worker's work for a view | Verdict |
|---|---|---|---:|---|---|
| In the bundle, trimmed (section 4 A) | 26,757 / 57,921 / 96,442 | 903 / 1,928 / 3,195 | 0 | as today: 0.6 to 1.1 ms | A stopgap. Over 50% at 8,470 entries, refused near 17,000 |
| In the bundle, as rendered HTML (1,943 B a row) | 17,044 / 36,839 / 61,306 | 672 / 1,426 / 2,358 | 0 | less than today | Still a slope: over 50% near 13,400 entries |
| In the bundle, compressed in blocks | smaller uncompressed, the same gzipped | as above | 0 | inflating blocks on a request | The gzipped limit does not move, and inflating costs CPU. No |
| Files the Worker reads on a request | 3,934 / 8,377 / 13,869 | 254 / 518 / 845 | 128 to 365 | 15 to 45 reads and 0.7 to 3.9 MiB for 50 rows; 42 to 146 reads for 200 | Breaks the 45 reads and the 512 KB a route may read. A page of rows is spread over most providers. No |
| A store (KV, D1, R2) | 3,934 / 8,377 / 13,869 | 254 / 518 / 845 | 0 | a read a row or a page | A second deploy that can disagree with the first; the site is one atomic deploy by design. No |
| **Files the browser reads** | **3,934 / 8,377 / 13,869** | **254 / 518 / 845** | **365** | **none for the rows; 0.1 to 0.3 ms for the query** | **Chosen** (section 6.6) |
| A plainer table, drawn from `/api/v2/entries` alone | 3,934 / 8,377 / 13,869 | 254 / 518 / 845 | 0 | none | Simplest. The table loses what a summary of the API does not carry (the warnings, the price's parts, Pi's marks). The owner's call |

The sizes at 15,000 and 25,000 are the measured bytes an entry times the count, plus the fixed parts. With the rows
out, the bundle is 6.0% of the uncompressed limit and 8.3% of 3 MiB at 6,910 entries, and 21.2% and 27.5% at 25,000.

## 6. The design, step by step

Each step is one commit that builds, passes the tests and can be deployed alone. Steps 1 to 5 change no file a
browser or a client reads. Sizes are the whole bundle at 6,910 entries after the step.

| Step | What | Uncompressed, KiB | Of 65,536 | gzip, KiB | Of 3,072 | Bytes an entry | 64 MiB reached near |
|---|---|---:|---:|---:|---:|---:|---:|
| | Today | 49,213 | 75.1% | 1,833 | 59.7% | 7,100 | 9,260 entries |
| 1 | The gates and the comparison of answers | 49,213 | 75.1% | 1,833 | 59.7% | 7,100 | 9,260 |
| 2 | The table's rows carry 16 fields | 31,656 | 48.3% | about 1,380 | 45% | 4,498 | 14,700 |
| 3 | The Worker imports what it runs | 30,644 | 46.8% | about 1,205 | 39% | 4,498 | 14,900 |
| 4 | One index | 26,757 | 40.8% | 903 | 29.4% | 3,945 | 17,000 |
| 5 | The search prepared at start | 26,757 | 40.8% | 903 | 29.4% | 3,945 | 17,000 |
| 6 | The rows are files the browser reads | 3,934 | 6.0% | 254 | 8.3% | 562 | 119,000 |
| 7 (not asked for) | The index as columns | 791 | 1.2% | 139 | 4.5% | 97 | 692,000 |

### 6.1 Step 1: gates and a comparison, before anything shrinks

- `scripts/lib/count-files.ts` measures the gzipped size as Wrangler does (all modules, one stream), reads the
  metafile of the dry run, and returns a level for the bundle: `ok`, `warn` or `stop`. The numbers are in section 8.
  At this step the stop is today's ceiling (nothing fails that passes today); each later step lowers it in the same
  commit that earns it.
- `scripts/compare-api.ts` records every answer of the Worker's routes over one publication and compares two records
  (section 9). It is the proof, for each later step, that no byte and no header of `/api/v2/*` changed.

### 6.2 Step 2: the table's rows carry what the table shows

`scripts/lib/bundle-files.ts` places `summaries.bin` by writing each summary through `catalogRow` (section 10) and
`rows.txt` with the new offsets. `data/published/bundle/` is not touched: the build's own pages read the whole
summaries from it. `rowHtml` takes a `CatalogRow`, so the compiler refuses a row that reads a seventeenth field
before a test does.

`/_catalog/entries` then answers shorter rows (a page of 50 falls from 263–673 KiB to about 150–380 KiB). It is not a
public route: `src/client/explorer.ts` is its one reader, and it reads only those fields. A page left open across the
deploy sees another publication in the answer and reloads, as it does today.

### 6.3 Step 3: the Worker imports what it runs

`worker/app.ts`, `worker/bundle.ts` and `src/core/v2/api.ts` take constants and small functions from modules that
import nothing heavy: `SITE` and `SITEMAP_PATH` without `crawl.ts`'s way to the OpenAPI contract, `isPage` and
`RETRY_AFTER_S` without `workday.ts`, the paging function without `schema.ts`. Types stay `import type`. The modules
they are cut from re-export them, so no other importer changes.

The gate holds it: the dry run's metafile has no input under `node_modules/`, and `index.js` is at most 128 KiB
(61.5 KiB measured). The start of an isolate falls with it, from 96–211 ms to about 35 ms.

### 6.4 Step 4: one index

`worker/generated/index.txt` replaces `rows.txt`, `providers.txt` and `v2-index.txt`. It holds the API's summaries in
the default order (provider, then model), word for word as `v2-index.txt` holds them, and beside each the five things
a summary does not carry: its cache modes, the basis and the safe seconds of its short and long lifetimes, its shard,
and its place among its provider's entries by name. The providers carry `origin`. Measured on the real data:
3,931,056 bytes (238,055 gzipped) where the three files are 7,911,303; parsed and joined in 11 ms where today's take
28 ms. The summaries that come out are the same objects' JSON, byte for byte, for all 6,910.

The place by name replaces the `localeCompare` sort that `browseIndex` runs at every start. `/api/v2/providers/{id}`
sends its entries in that order, so it is part of the wire: the build must sort with the same comparison the Worker
uses today, and the comparison of answers covers all 318 providers. If Node's order and workerd's ever differ for a
name, that comparison is where it shows; the fallback is to keep the sort in the Worker (39 ms at start).

While the rows are still in the bundle (until step 6) the index also carries each row's offset and length in
`summaries.bin`.

### 6.5 Step 5: the search prepared at start

`runQuery` (`src/core/query.ts`) builds a lowercased string per entry and sorts the matches on every request. The
Worker's rows never change after start, so both are done once: a lowercased string per entry, and for each of the 12
sort keys the entries' order, ascending and descending (the descending order is the ascending one with its runs of
equal values kept and their sequence reversed, the entries with no value last, as `runQuery` gives it). A request is
then one pass over the entries in the asked order, counting the matches and keeping the page.

It gives the same rows, the same `total` and the same `next_offset` as `runQuery` for 26 queries at each of three
sizes (every filter, every sort key, both orders, far offsets). `runQuery` stays as it is for the build and as the
reference the test compares with.

| Query (`/api/v2/entries?…`), ms a warm request | 6,910 today → prepared | 15,000 | 25,000 |
|---|---|---|---|
| none | 0.29 → 0.09 | 0.60 → 0.13 | 1.03 → 0.18 |
| `q=gpt` | 0.91 → 0.24 | 2.01 → 0.53 | 3.50 → 0.81 |
| `q=a` | 0.98 → 0.13 | 2.22 → 0.22 | 3.98 → 0.34 |
| `provider=openrouter` | 0.14 → 0.11 | 0.20 → 0.16 | 0.32 → 0.25 |
| the calculator's pair: `limit=20&q=openrouter gpt` and `limit=20&provider=openrouter&q=gpt` | 0.95 + 0.15 → 0.30 + 0.10 | 2.10 + 0.23 → 0.65 + 0.17 | 3.63 + 0.33 → 1.04 + 0.25 |
| `q=a&sort=name&limit=200` (the worst found) | 4.49 → 0.20 | 10.88 → 0.33 | 19.33 → 0.45 |
| `sort=release_date&order=desc` (the query alone) | 3.05 → 0.34 | 7.49 → 0.75 | 13.69 → 1.27 |
| First request of a fresh process, `q=gpt` | 4.4 → 2.2 | 7.2 → 2.4 | 11.6 → 3.0 |
| First request of a fresh process, the worst | 10.9 → 2.5 | 22.6 → 2.7 | 30.1 → 2.9 |

The whole request is timed: the URL, the query, the SHA-256 of the ETag, `JSON.stringify` of the answer, the body
read. Best of 200 warm requests in each of 5 processes; the first request is the best of the 5. This is Node 26 on a
laptop, not Cloudflare's machines (section 13): read the ratios, and read "4.5 ms today" as close to the limit, not
as 45% of it.

What it costs is start: 21 ms for the orders at 6,910 entries, 38 ms at 15,000, 68 to 96 ms at 25,000, and 0.66,
1.4 and 2.4 MiB of memory. With steps 3 and 4 an isolate still starts faster than today's.

### 6.6 Step 6: the rows are files the browser reads

**The build** renders every entry's row with `rowHtml` and the options the page itself was built with, as it already
does for the 50 rows in `index.html`, and writes them under `/_rows/<generation>/<provider>/<part>.json`:

    { "v": 1, "rows": { "<model>": "<tr>…</tr>" } }

A provider with up to 64 entries has one part, `0`. A larger one has `ceil(entries / 64)` parts, and an entry is in
part `fnv1a(model) % parts`, the hash `src/core/twin-packs.ts` already has. At 6,910 entries: 365 files, 14,126 KiB
in all (741 KiB gzipped), median 19 KiB, largest 176 KiB (9 KiB gzipped).

**The page** carries where they are: `data-rows`, the folder of this generation and the count of parts of the 23
providers that have more than one.

**The explorer** (`src/client/explorer.ts`) asks `/api/v2/entries?…` with the query it sends `/_catalog/entries`
today. The answer is the public one: the rows' provider and model, in order, with `total` and `next_offset`, and the
publication it was built from. The explorer fetches the parts those rows are in, those it does not hold yet, and
puts the rows in the table. It no longer renders: `rowHtml` and what it imports leave the 158 KiB script.

It reloads the page when the answer names another publication than the page's, as today, and also when a part is not
found: both mean a deploy happened under an open page.

**The Worker** no longer has `summaries.bin`, nor the offsets in its index. `/_catalog/entries` answers the
publication's `meta` with `total: 0` and no rows for one release, so that a page opened before the deploy reloads
itself, and is removed in the next.

**The files are served without the Worker**: `/_rows/*` is a seventh folder of `FILES_FIRST`
(`src/core/served-pages.ts`), so the build's gate (`scripts/lib/worker-first.ts`) holds that nothing in it is on the
Worker's list. `_headers` gives the folder `Cache-Control: public, max-age=31536000, immutable` (the address names
the generation) and `X-Robots-Tag: noindex`. A part that is not there is a plain 404 from Cloudflare
(`not_found_handling: "none"`), with no request to the Worker. The files hold what the public table shows and
nothing else; no private file of `/data/v2/` moves or is read by a new route.

What a view costs a browser, measured over the real rows (per provider, 64 a part):

| View of 50 rows | Today: one answer of the Worker | After: the Worker's answer | After: files, if none is held yet |
|---|---|---|---|
| second page of the default order (`offset=50`) | 616 KiB (34 KiB gzipped) | 26 KiB (2.2 gzipped) | 15 files, 38 KiB gzipped |
| `q=gpt` | 673 KiB (31) | 26 KiB (1.5) | 17 files, 90 KiB |
| `q=opus 5.5` | — | — | 45 files, 134 KiB |
| `provider=openrouter` | 494 KiB (22) | 27 KiB (2.6) | 7 files, 51 KiB |
| `sort=name` | 263 KiB (7.6) | 25 KiB (1.9) | 21 files, 88 KiB |
| `sort=release_date&order=desc` | — | — | 38 files, 171 KiB |
| `q=gpt&limit=200` | 1,933 KiB (64) | 101 KiB (3.7) | 42 files, 167 KiB |
| a session of 18 such views | about 400 to 500 KiB gzipped, 18 requests to the Worker | 18 requests to the Worker | 422 KiB gzipped in 132 files: a file is fetched once |

So a first new view moves 2 to 5 times the bytes it moves today, in 6 to 45 requests for static files where it makes
one request to the Worker; over a session the bytes are the same. Requests for files are free and do not count
against the Worker's 100,000 a day; the Worker is asked once a view, as today, for an answer 20 times smaller, and
spends 0.1 to 0.3 ms on it where `/_catalog/entries` takes 0.6 to 1.1.

Other ways to cut the same files were measured and are worse for a view: by hash of the entry into 256 files (42 to 49
files and 168 to 196 KiB gzipped for every view), by hash of the provider and of the model (192 to 256 files, 4 to 43
files and 36 to 229 KiB a view). They have one merit: their count does not grow. The layout is a constant of the build
that the page tells the explorer, so it can change in one commit if the file count asks for it (section 7).

### 6.7 Step 7, not asked for: the index as columns

The index of step 4 repeats 18 key names 6,910 times and writes each provider's id and each price in full. Written as
columns (a dictionary and a column of small numbers for the provider, the type, the dates, the access, the family,
the limits, the price, the cache; plain arrays for the model, the name and the shard; sparse maps for the rare
fields), it is 712,847 bytes (120,014 gzipped), 103 bytes an entry, and decodes at start in 6 ms into the same
objects, whose JSON is the same bytes for all 6,910.

It makes the index's contents unreadable in a file and adds a decoder that must never be wrong. With the rows out the
bundle is at 6% without it. Do it when the gate warns, not before.

## 7. What it costs elsewhere

**Files.** Step 6 adds 365 files at 6,910 entries: one for each provider and one more for each 64 entries of a large
one. After both steps of `dynamic-markdown-twins.md` the site is about 9,680 files at 6,910 entries, so 10,045 with
the rows: under 12,000 until about 8,500 entries.

| Entries | Files after the twins' design | With the rows' files | Of 20,000 |
|---:|---:|---:|---|
| 6,910 | about 9,680 | about 10,045 | 50% |
| 15,000 | about 19,300 | about 19,850 to 20,100 | at the limit; the build stops at 19,500 |
| 25,000 | about 31,200 | about 31,900 to 32,500 | not possible |

A page per entry is one file an entry (1.19 with its share of the data files), and that, not the bundle, is what stops
the site near 15,000 entries on Free. The rows' files bring that point about 650 entries nearer; the layouts with a
fixed count (section 6.6) do not. **25,000 entries needs a design of its own** (entry pages that are not a file each,
or the Paid plan's 100,000 files), whatever is done here. This design makes sure the bundle is not what fails first.

**Start.** Measured or added from measured parts, on a laptop:

| | 6,910 | 15,000 | 25,000 |
|---|---|---|---|
| Today, `wrangler check startup` | 96 to 211 ms | — | — |
| Today, parse and join of the data alone | 28 ms | 44 ms | 94 ms |
| After step 3, `wrangler check startup` on the variant of section 2 | 34 to 35 ms (one run of three: 129) | — | — |
| After step 4, parse and join alone | 11 ms | 25 ms | 42 ms |
| Step 5's orders | 21 ms | 38 ms | 68 to 96 ms |
| After steps 3 to 6, estimated | about 55 ms | about 90 ms | about 160 ms |

**Memory.** What a process holds after start (the modules' text, the slab and the parsed objects, in Node): about
97 MiB today, 8.6 MiB with one index and no slab, 2.5 MiB with the index as columns before decoding. At 25,000
entries the one index is about 14 MiB of text and 24 MiB of objects, and step 5 adds about 5 MiB. Whether workerd
counts a data module against an isolate's 128 MB was not measured; if it does, today's bundle would meet that limit
at about the same size as the 64 MiB one.

**The Worker's requests.** Unchanged: one a view of the table, one a search of the calculator.

## 8. The gates

In `scripts/lib/count-files.ts`, read by `scripts/count-files.ts` after the dry run it already makes. `stop` fails
the build before any test or deploy, as the file count does.

| Gate | Warn | Stop | From step |
|---|---|---|---|
| Uncompressed | 56 MiB (as on `main`) | 64 MiB | 1 |
| gzipped, one stream | 2,560 KiB | 3,072 KiB | 1 |
| Uncompressed | 32 MiB | 48 MiB | 4 |
| gzipped | 1,536 KiB | 2,304 KiB | 4 |
| Uncompressed | 8 MiB | 16 MiB | 6 |
| gzipped | 768 KiB | 1,536 KiB | 6 |
| Bytes an entry (the data modules' bytes over the entries) | 800 | 1,200 | 6 |
| `index.js` | 96 KiB | 128 KiB | 3 |
| An input under `node_modules/` in the dry run's metafile | — | any | 3 |

After step 6 the stop is a quarter of the uncompressed limit and half of 3 MiB; the bundle is expected to warn near
14,800 entries (the index at 562 bytes an entry), which is the trigger of step 7. The bytes-an-entry gate is the one
that catches a new table that grows with entries on the day it is added, not months later.

Each gate's sentence says what the owner decides, as the file count's does.

**As built (verified 2026-12-08):** Cloudflare retired the old `3 MiB` compressed Workers limit; `64 MiB` (`65,536 KiB`)
uncompressed is the sole binding upload limit across Free and Paid. Accordingly, `scripts/lib/count-files.ts` keeps the
uncompressed gate at `56 MiB` warn / `64 MiB` stop, enforces `index.js` at `96 KiB` warn / `128 KiB` stop and zero
`node_modules/` inputs in the metafile, and treats `1,536 KiB` single-stream gzip as a soft observability warning only
(never stops the build). When `wrangler deploy --dry-run` fails or omits its metafile, `scripts/count-files.ts` fails
closed with a non-zero exit code unless `--no-bundle` is explicitly passed.

## 9. What must not change, and how it is proved

**Nothing of `/api/v2/*`**: status, body, `ETag`, `Cache-Control`, `Content-Type`, `Vary`, `Link`,
`X-Robots-Tag`, `Access-Control-*`, the `X-…` headers of the dataset, `Retry-After`, the 304 for a matching
`If-None-Match`, the 404 for a private file of `/data/v2/`, the 410 of `/api/v1/**`, the 503 when a read fails.
The ETag of a query is a hash of the contract's version, the dataset, the publication and the query; none of those
moves.

`scripts/compare-api.ts` holds it. It runs the Worker's own handler (`siteWorker` over a bundle placed from a given
`data/published/` and the files of a given `dist/`) and writes one line a request: status, the headers above, the
SHA-256 and length of the body.

- `record`: on the commit before a step, over a publication.
- `check`: on the commit after, over the same publication (the directory is kept, not rebuilt, so the publication's
  time is the same). Any line that differs fails.

The requests: every route of `V2_PATHS`; `/api/v2/providers/{id}` for every provider; `/api/v2/entries/{provider}/{model}`
for every entry; `/api/v2/readings/{id}` for every provider; the 26 queries of step 5's measure and the calculator's
pairs for a list of words; each with and without `If-None-Match`; the malformed queries of `tests/v2-catalog.test.ts`;
the private and traversal addresses of `scripts/lib/twin-security.ts`; `/api/v1/…`; `llms.txt`, `NOTICE.txt`, the
sitemaps. `/_catalog/entries` is recorded too and is the one route allowed to differ, at steps 2 and 6, where the
step's own test says how.

Tests, by step:

| Step | Tests |
|---|---|
| 1 | `tests/count-files.test.ts`: each gate at its edges, the one-stream gzip, the metafile rule. `tests/api-ledger.test.ts`: a changed byte or header fails the check |
| 2 | `tests/catalog-row.test.ts`: `rowHtml` of the trimmed row equals `rowHtml` of the whole one for every entry of the fixture; the placed slab's offsets read back every row |
| 3 | The metafile gate on the real build. `tests/work.test.ts`: importing the Worker's module evaluates no schema |
| 4 | `tests/worker-index.test.ts`: written and read back, every summary's JSON equals `v2-index.txt`'s; every provider's order equals today's. The comparison of answers |
| 5 | `tests/prepared-query.test.ts`: equal to `runQuery` for the query matrix and for generated queries; `tests/work.test.ts`: a request makes no sort and one pass, counted |
| 6 | `tests/row-packs.test.ts`: every entry is in exactly one part, the part's row equals `rowHtml`, the 50 rows of `index.html` equal the parts' rows. `tests/served.test.ts`, `tests/worker-first.test.ts`, `tests/cache-control.test.ts`: the folder is files-first, its headers, a missing part is a 404 that does not reach the Worker. The explorer's test: the same table for the same query, a reload on another publication and on a missing part |

## 10. The frame of the code

Signatures only. Each is new unless it says otherwise.

```ts
// src/core/catalog-row.ts — what a row of the homepage's table reads of a summary (step 2)
export const CATALOG_ROW_FIELDS = [
  "ref", "provider", "model", "name", "status", "access", "origin", "release_date", "verified",
  "price_in", "price_out", "price_from", "overridden_fields", "pi", "pricing", "safe",
] as const satisfies readonly (keyof Summary)[];
export type CatalogRow = Pick<Summary, (typeof CATALOG_ROW_FIELDS)[number]>;
export function catalogRow(summary: Summary): CatalogRow;

// src/core/render/row.ts — changed: the row's type
export function rowHtml(entry: CatalogRow, options: RowOptions): string;
```

```ts
// src/core/v2/worker-index.ts — the one index the Worker carries (step 4)
/** Beside a summary: what a query and the entry route need and a summary does not carry. */
export type EntryExtra = readonly [
  cache_modes: readonly CacheMode[],
  short_basis: LifetimeBasis, short_safe_s: number | null,
  long_basis: LifetimeBasis, long_safe_s: number | null,
  shard: string,
  /** The entry's place among its provider's entries, by name: the order of /api/v2/providers/{id}. */
  rank: number,
];
export interface WorkerIndex {
  v: 1;
  providers: readonly (ProviderHeaderJSON & { origin: Origin })[];
  /** In the default order: provider, then model. */
  entries: readonly SummaryJSON[];
  /** entries[i]'s extra. */
  extra: readonly EntryExtra[];
}
/** Build: from the published v2 index and the bundle's rows and providers. */
export function writeWorkerIndex(index: V2Index, rows: readonly BundleRow[], providers: readonly ProviderSummary[]): string;
/** Worker, at start: the catalog `handleV2` reads, as `browseIndex` gives it today. */
export function readWorkerIndex(text: string): Catalog;
```

```ts
// src/core/prepared-query.ts — the search, prepared once (step 5)
export interface Prepared<Row extends QueryRow> {
  readonly rows: readonly Row[];
  /** rows[i]'s provider, model, name, family and canonical id, lowercased, as runQuery joins them. */
  readonly haystack: readonly string[];
  /** The rows' indexes in the order runQuery would give all of them for this key and direction. */
  order(key: SortKey, order: SortOrder): Int32Array;
}
/** `rows` in the default order (provider, then model): the tie-break of every sort. */
export function prepare<Row extends QueryRow>(rows: readonly Row[]): Prepared<Row>;
/** The same result as runQuery(prepared.rows, query, today). */
export function runPrepared<Row extends QueryRow>(prepared: Prepared<Row>, query: Query, today?: string): QueryResult<Row>;
```

```ts
// src/core/row-packs.ts — the table's rows as files (step 6)
export const ROWS_ROOT = "/_rows";
export const ROWS_PER_PART = 64;
export interface RowPack { v: 1; rows: Record<string, string> }
/** What the page tells the explorer: the generation's folder, and the parts of each provider that has more than one. */
export interface RowLayout { base: string; parts: Record<string, number> }
export function rowLayout(generation: string, countByProvider: ReadonlyMap<string, number>): RowLayout;
/** The address of the part an entry's row is in. */
export function rowPartPath(layout: RowLayout, provider: string, model: string): string;
/** Build: every part's address and bytes. */
export function writeRowPacks(layout: RowLayout, rows: Iterable<{ provider: string; model: string; html: string }>): Map<string, Uint8Array>;
/** Explorer: a part's rows, or null when it is not a part of this version. */
export function readRowPack(text: string): RowPack | null;
```

```ts
// scripts/lib/count-files.ts — changed (steps 1, 3, 4, 6)
export interface BundleSize { bytes: number; gzip: number; code: number; data: number; foreign: readonly string[] }
export const BUNDLE_GZIP_LIMIT = 3 * 1024 * 1024;
export type BundleLevel = "ok" | "warn" | "stop";
export function bundleLevel(size: BundleSize, entries: number): BundleLevel;
/** All modules gzipped as one stream, as Wrangler's "Total Upload" line. */
export function gzipOfModules(modules: readonly Uint8Array[]): number;

// scripts/lib/api-ledger.ts and scripts/compare-api.ts (step 1)
export interface LedgerLine { request: string; status: number; headers: Record<string, string>; sha256: string; bytes: number }
export function ledgerRequests(published: string): string[];
export function record(worker: Fetcher, requests: readonly string[]): Promise<LedgerLine[]>;
export function differences(before: readonly LedgerLine[], after: readonly LedgerLine[], allowed: readonly string[]): string[];
```

Files by step:

| Step | Files |
|---|---|
| 1 | `scripts/lib/count-files.ts`, `scripts/count-files.ts`, `scripts/lib/api-ledger.ts`, `scripts/compare-api.ts`, `tests/count-files.test.ts`, `tests/api-ledger.test.ts`, README ("Deploying") |
| 2 | `src/core/catalog-row.ts`, `src/core/render/row.ts`, `scripts/lib/bundle-files.ts`, `src/client/explorer.ts` (the type), `tests/catalog-row.test.ts` |
| 3 | `worker/app.ts`, `worker/bundle.ts`, `src/core/v2/api.ts`, the small modules the constants move to and the modules that re-export them (`crawl.ts`, `pages.ts`, `v2/resources.ts`), `tests/work.test.ts` |
| 4 | `src/core/v2/worker-index.ts`, `scripts/lib/bundle-files.ts`, `src/core/bundle.ts`, `worker/bundle.ts`, `worker/index.ts`, `src/core/v2/api.ts`, `tests/worker-index.test.ts` |
| 5 | `src/core/prepared-query.ts`, `src/core/v2/api.ts`, `tests/prepared-query.test.ts`, `tests/work.test.ts` |
| 6 | `src/core/row-packs.ts`, `scripts/lib/build-pages.ts` (the parts, the `_headers` rule), `src/core/catalog-view.ts` (`data-rows`), `src/core/served-pages.ts` (`FILES_FIRST`), `src/client/explorer.ts`, `src/core/v2/api.ts` (`handleCatalogEntries`), `scripts/lib/bundle-files.ts`, `worker/bundle.ts`, `src/core/v2/worker-index.ts` (no offsets), `scripts/lib/count-files.ts` (the rows' files counted by name), the tests of section 9, README and `AGENTS.md` where they describe the bundle |

`data/published/` keeps its format in every step. Only what is placed in `worker/generated/` (not tracked) and what
the build writes into `dist/` change.

## 11. The tasks, in order

`PWB-03` is two deliveries, each reviewed (`PWB-04`) and deployed (`PWB-05`) on its own. The first changes nothing a
visitor can see and buys the time; the second changes how the homepage's table gets its rows.

1. **`PWB-03a`: steps 1 to 5**, five commits in that order. After it: 26,757 KiB (41%), 903 KiB gzipped (29%), an
   isolate that starts in about 55 ms, no query of the 26 over 2 ms at 25,000 entries. Step 2 can be deployed alone first if
   the bundle nears the warning before the rest is ready.
2. **`PWB-04a`: review** of steps 1 to 5: the comparison of answers run by the reviewer over a fresh publication; the
   gates' edges; the metafile; the order of `/api/v2/providers/{id}` built by Node against the live site's.
3. **`PWB-05a`: deploy.** The `Publish` run's line states the bundle; the live checks are the comparison's requests
   against the edge for a sample, and the CPU time of the Worker in Cloudflare's dashboard for a day.
4. **`PWB-03b`: step 6**, one commit, after decision 2. After it: 3,934 KiB (6%), 254 KiB gzipped (8%).
5. **`PWB-04b`: review** of step 6: the table equal to today's for a list of views, in a browser; a page left open
   across a deploy; a part asked for by hand under an old generation; the folder's headers; the file count; the
   private files of `/data/v2/` as before.
6. **`PWB-05b`: deploy**, then one release later the removal of `/_catalog/entries`.
7. **Step 7** only when the gate warns.

**Taking a step back.** Each step is one commit and is reverted alone, in reverse order; a deploy of the revert
restores the previous bundle, because no stored data changed form. Step 6 is the only one a browser notices: a page
opened after it asks `/api/v2/entries` (which exists before and after) and a part of its own generation (which a
later deploy removes), finds the part gone and reloads into the page of the reverted build, whose explorer asks
`/_catalog/entries` again. A page opened before step 6 gets the publication and no rows from `/_catalog/entries`
and reloads. The gates of a reverted step go back with it.

## 12. How to repeat the numbers

All of it runs offline, from a copy of the repository with its `node_modules`.

- The bundle: `npm run data`, `npm run build:site`, `node scripts/build-pages.ts`, then
  `npx wrangler deploy --dry-run --outdir <dir> --metafile <file>`; the modules are the files of `<dir>`. gzip alone is
  `gzipSync` of each; one stream is `gzipSync` of their concatenation.
- The code: the metafile's `inputs`; the variant without the unused modules is the same dry run with Zod aliased to
  an empty module and `"sideEffects": false`.
- The start: `npx wrangler check startup`, three times; the profile it writes opens in a browser's developer tools.
- The fields a row reads: `rowHtml` over every summary of `data/published/bundle/summaries.bin`, each wrapped in a
  `Proxy` that records the paths read; then the same render over `catalogRow`'s output, compared.
- The index variants and the rows' files: written from `worker/generated/` by scripts of a few dozen lines each;
  15,000 and 25,000 entries are the real entries repeated under other provider ids, so their sizes are bytes an entry
  times the count and their times are real work on data of that size.
- The requests: `handleV2` and `handleCatalogEntries` called in Node with the placed bundle, a fresh process for each
  first request, 200 requests after it.

## 13. What was not checked

- **Cloudflare's "Limits" page.** No network while this was written (section 3). It is decision 1.
- **Cloudflare's CPU.** The times are Node 26 on a laptop that was busy with other work; they were taken as the best
  of several processes for that reason. The Worker's CPU time on Cloudflare can be read only after a deploy
  (`PWB-05a`).
- **workerd on a request.** `wrangler dev` did not start under the no-network rule the measures ran in, so requests
  were timed in Node with the Worker's own handlers. `wrangler check startup` did run, in workerd.
- **Memory as workerd counts it** (section 7).
- **`localeCompare` in Node against workerd** for every name (section 6.4): the comparison of answers is the check.
- **The explorer in a browser.** Step 6's view table is computed from the real rows and the real queries' results,
  not from a browser's network panel; `PWB-04b` looks at it there.
