# Markdown twins without a file each

Status: Retired. On Workers Paid (100,000 static files per version) every markdown twin is emitted directly as a
plain static file beside its page and served without the Worker; the packs, their build and the Worker's reading of
them are gone, and remain recoverable from git history. The positive-only `run_worker_first` list of section 5 stays.

History: proposed on 2026-12-07, for the chief and the owner to decide (the table below). Spec `pdev-dynamic-twins`,
item `PDTW-01`. Written against `main` at `283d4bb`, the dataset `3008841231c61bcf` built on 2026-12-07 (6,825
entries, 316 providers, 554 models), Wrangler 4.161.0, and Cloudflare's pages as they were served on 2026-12-07.
Nothing here is built. It follows `docs/design/static-at-deploy.md` and changes two things that note fixed: where a
markdown twin is kept, and how `wrangler.jsonc` sends a request to the Worker.

## Why

A deploy of providers.dev uploads 17,131 files of the 20,000 Cloudflare's Free plan takes (`Publish` run
`47865687890`; the same count from a build of `283d4bb` on a laptop). The build fails at 19,500. Each new entry adds
2.19 files: its page, its twin, and its share of three data files per 40 entries. At the rates seen (26 entries a day
from 2026-11-28 to 2026-12-07, 35.5 a day in the eleven days before), the build stops between early and mid January
2027.

7,706 of the files are markdown twins of providers.dev's pages. A twin holds nothing its page does not: it is the
page's own HTML written as markdown.

## The design in short

- **The twins of entries, providers and models are no longer files.** The build writes the same text, byte for byte,
  into 128 packed files under the private `/data/v2/<generation>/twins/`. 7,697 files go, 128 come:
  **17,131 becomes 9,562**, 10,438 under the limit. A new entry then adds 1.19 files, not 2.19.
- **The Worker answers a twin's address** by reading one pack and sending the twin's bytes out of it. It parses a few
  KiB, converts nothing and renders nothing: about 0.1 ms on a laptop, under 1 ms in a fresh process, the same for the
  smallest twin and the largest (section 7).
- **It does not convert the page on request, and it does not render from JSON.** Both were measured or are known from
  `static-at-deploy.md`, and neither is safe under 10 ms of CPU (section 2).
- **A file still wins.** Cloudflare serves a file where there is one and calls the Worker only where there is none.
  So the 16 twins that stay files are served as today, and writing the twin files again is the whole way back.
- **`wrangler.jsonc` changes for the whole site**: a list of what the Worker answers first replaces `"/*"` with its
  exceptions, and `not_found_handling` becomes `"none"`. Under today's settings a twin without a file gets Cloudflare's
  `404.html` and the Worker is never asked (section 5). This is the part to review hardest.
- **Addresses, bodies and the headers a client reads stay the same.** What differs is listed in section 9.
- **The cost**: a request for a packed twin, and a request for a missing address under the six file-first folders,
  is a Worker request, counted in Free's 100,000 a day. Today both are free.

## What the chief has to decide

| # | Decision | Recommended |
|---|---|---|
| D1 | **Twin requests count against 100,000 a day.** Today a twin is a file: "Requests to static assets are free and unlimited". After, each request for one of the 7,697 packed twins runs the Worker. `llms.txt` and every page's head name the twins, so agents do ask for them. How many a day is not known here: the Worker never sees them. On 2026-11-26, when the Worker answered every page and twin, it took 107,309 requests. Over the limit, Cloudflare answers error 1027 (its Limits page) or 429 (its billing page) for what the Worker answers, the API included, until the next UTC day. | The owner reads two numbers in his account before `PDTW-05`: the Worker's requests a day now, and the zone's requests a day for addresses ending in `.md`. Go ahead if their sum stays under 60,000. If the zone's analytics cannot say, D3's first step measures it. |
| D2 | **The routing change** (section 5). The Worker-first default no longer comes from `"/*"`; it comes from a list, and a build gate fails the build when a file outside the six folders is not on it. One visible side effect: another spelling of a private file's address (`/%64ata/v2/…`) gets a 307 to the plain spelling, which answers 404 as today. The content is never served; that the file exists can be seen. Its name can already be worked out from `/api/v2/meta`. | Accept both. No other configuration sends a twin without a file to the Worker while pages stay free files. |
| D3 | **Two deploys, not one.** First the twins of providers and models (872 twins; 16,387 files), then, a day later, the entries (9,562). The first proves the routing, the CPU and the request count on Cloudflare at a ninth of the volume. The step is one constant. | Two deploys. |
| D4 | **The ETag of a packed twin** is a hash of its bytes made by the build and kept in the pack, so it stays the same across publications that do not change the twin, as a file's does. The other choice is one made from the publication (`dataset_version` and `generated_at`), as the API's: simpler, but every deploy then changes every twin's ETag. | The build's hash. |
| D5 | **128 packs** of 248 to 610 KiB. 64 packs save 64 files and each request reads up to 1 MiB; 256 cost 128 files more and each request reads at most 395 KiB. | 128. |
| D6 | **The spec's sketch is not followed**: it reads "fetch private v2 JSON, render markdown via pure shared formatter". No such formatter exists and the v2 files do not hold a page's data (section 2). The spec needs this recorded as a deviation. | Record it. |
| D7 | **Not part of this work, found by it: the Worker's bundle is the next limit.** It is 48,625 KiB of 65,536 and grows by about 6.9 KiB an entry (`summaries.bin` 38.96 MiB, `rows.txt` 3.85 MiB, `v2-index.txt` 3.45 MiB over 6,825 entries). It is full near 9,260 entries, about 2,400 more: 69 to 94 days at the rates above. After this change the file count lasts for about 8,350 more entries, so the bundle is reached first. `count-files.ts` states the bundle's size and warns of nothing. | A spec of its own. Until then, a warning from 56 MiB beside the file count's. |

---

## 1. What is in `dist/` today

Counted from a build of `283d4bb` in a clean checkout (`npm ci`, `npm run build`, 2026-12-07): every file under
`dist/` but `_headers`, as `scripts/lib/count-files.ts` counts. The build's own line: "17,131 files of 20,000, 2,869
left (pages 7,708, twins 7,706, data 1,611, product sites 70, other 36). The Worker's bundle: 48,625 KiB of 65,536
(1,813 KiB gzipped)."

| Part | Files | What |
|---|---:|---|
| Pages | 7,708 | 6,825 entries, 316 providers, 554 models, the lists `/providers/` and `/models/`, the home page, `/evidence/`, 4 documents, `/articles/`, 2 pages of the working-day benchmark, `404.html`, the shell |
| Twins | 7,706 | one per page above but `404.html` and the shell |
| Data | 1,611 | under `/data/v2/<generation>/`: 423 files each of `entries/`, `evidence/` and `evaluations/`, 336 of `readings/`, `openapi.json`, `docs-api.txt`; `examples.json`; 2 licence files; the benchmark's JSON |
| Product sites | 70 | `provimux/` 44, `pi-cache-keeper/` 10, `teamvssolo/` 16; 7 of them are twins |
| Other | 36 | `_astro/` 17, the articles' feed, 5 compiled documents, 13 files at the root (icons, `og.png`, `robots.txt`, `llms.txt`, `reading-examples.json`, 6 sitemaps) |
| **Total** | **17,131** | |

### The twins, by family

| Family | Address | Twins | Bytes | Largest | Made from |
|---|---|---:|---:|---:|---|
| Entries | `/entries/{provider}/{model}.md` | 6,825 | 38.51 MiB | 37 KiB | the dataset |
| Providers | `/providers/{id}/index.html.md` | 316 | 3.61 MiB | 211 KiB (`openrouter`) | the dataset |
| Models | `/models/{lab}/{model}/index.html.md` | 554 | 3.65 MiB | 85 KiB | the dataset |
| The two lists | `/providers/index.html.md`, `/models/index.html.md` | 2 | 0.11 MiB | 68 KiB | the dataset |
| Home, evidence, documents | `/index.html.md`, `/evidence/index.html.md`, `/docs/{name}/index.html.md` | 6 | 0.40 MiB | 251 KiB | the dataset and authored text |
| Articles | `/articles/index.html.md`, one per article | 1 | 2 KiB | | authored text (no article is published yet) |
| Working-day benchmark | `/benchmarks/working-day/…/index.html.md` | 2 | 17 KiB | | the benchmark's data |
| Product sites | `{site}/…/index.html.md`, on their own hosts | 7 | 0.08 MiB | | authored pages |

`llms.txt` is not a twin: one file, passed through by the Worker with the publication's time written in. There is no
`llms-full.txt`. The product sites' twins are written by `scripts/finalize-site.ts` and served by `productSite` in
`worker/app.ts` on the product's own host.

An entry's model id may hold slashes, so an entry's address has 2 to 5 segments after `/entries/` (3,248 with one
segment for the model, 3,503 with two, 28 with three, 46 with four). 249 addresses are percent-encoded: 167 hold a
`:`, 82 an `@`. 776 names hold upper case; no two differ only in case. No id ends in `.md` or `.html` today. The
longest address is 95 characters.

---

## 2. How a twin is made, and what that rules out

`renderPage` (`src/core/pages.ts`) makes a page's HTML, and `pageMarkdown` makes its twin from that string: three
lines of front matter (title, description, canonical), then `htmlToMarkdown` (`src/core/markdown.ts`) of the page's
`<main>` and of its `<footer>`. `scripts/lib/build-pages.ts` writes both. The page itself is made from the answers of
the internal v1-shaped API (`handleApi`) over `data/published/site/`, and from `data/published/v2/promotion-notes.json`.

Three ways to answer a twin without its file were weighed.

### Render it from JSON in the Worker: no

The data a page reads is not deployed. `dist/data/v2/` holds the v2 entries, evidence, evaluations and readings.
A page reads `data/published/site/` (1,426 files, 203 MB: the index, the listings, the provider-model lists, the
facets, the evaluations and corrections in their v1 shape), `promotion-notes.json`, and `meta` with its `pi` and
`provider_docs` blocks. An entry's page also asks for the entries of its provider whose name begins with the same
word, and for every provider's label, to word its title (`entryMeta`, `providerLabels`). None of that is in
`/data/v2/**`, so "the fields are missing" has no short list: the whole second dataset is.

It is also the work `static-at-deploy.md` took out of the Worker: a page rendered on request cost 11 to 23 ms of CPU
on Cloudflare, warm. A twin needs the page first.

### Convert the page's file on request: byte-identical, and too slow when cold

The page's file is already deployed, and the twin can be made from it alone: the title and the description are in its
head, escaped by `escapeHtml`, which `decodeEntities` reverses exactly. Measured on all 7,706 pages of the build: the
twin made from the page's file equals the built twin, byte for byte, 7,706 times of 7,706. `markdown.ts` imports
nothing; in `src/core/` only `teamvssolo-data.ts` imports from `node:`.

The time, on an Apple-silicon laptop under Node 26, of that conversion alone:

| | Pages | Page HTML, mean / largest | Warm, best of 5: median | 99th | Largest |
|---|---:|---:|---:|---:|---:|
| Entries | 6,825 | 43 / 241 KiB | 0.51 ms | 1.00 ms | 2.72 ms |
| Models | 554 | 34 / 369 KiB | 0.21 ms | 4.35 ms | 7.14 ms |
| Providers | 316 | 69 / 1,313 KiB | 0.43 ms | 16.81 ms | 24.24 ms (`openrouter`) |

The time follows the page's size: 18.5 ms per MiB of HTML. A cap on the page's size would keep the large ones as
files (at 96 KiB: 123 twins stay, 9,559 files, the slowest conversion 1.59 ms warm).

What rules it out is the first request of a fresh isolate, before V8 has compiled the converter. One conversion in a
new process, three processes per page:

| Page | First | Second | Sixth |
|---|---:|---:|---:|
| Entry of median size (39 KiB) | 4.5 to 5.2 ms (once 23) | 1.4 to 2.1 ms | 0.8 to 0.9 ms |
| Entry at the 99th percentile (82 KiB) | 5.7 to 7.5 ms | 2.4 to 2.8 ms | 1.8 to 2.5 ms |
| The largest entry (241 KiB) | 11.3 to 12.4 ms | 5.8 to 6.1 ms | 6.1 to 6.5 ms |
| Model at the 95th percentile (110 KiB) | 8.7 to 10.3 ms | 4.5 to 4.7 ms | 2.8 to 3.2 ms |

Cloudflare's CPUs are slower than this laptop, by a factor this design has not measured. At a factor of 2 the first
twin of an isolate already takes 9 to 10 ms for a page of median size, and a site with little traffic in many data
centres is served by fresh isolates often. No cap on the page's size mends that.

### Send the build's own text out of a pack: chosen

The build already has every twin as a string. It writes them into a few files, and the Worker cuts one out. There is
no conversion to be cold: reading the bytes, finding the line's end and parsing a few KiB of JSON are V8's and the
runtime's own code. Measured, the same lookup in a new process over a pack of 833 KiB with 79 twins: 0.35 to 0.9 ms
the first time (the copy of the pack included), 0.07 to 0.4 ms after. The largest twin (`openrouter`, 211 KiB) costs
what the smallest does.

It adds 128 files and nothing to the Worker's bundle.

---

## 3. Which twins leave the files

| Family | Twins | After | Why |
|---|---:|---|---|
| Entries | 6,825 | **packs** | the count; grows with every import |
| Providers | 316 | **packs** | the count. From a pack the largest costs no more CPU than the smallest, so nothing argues for keeping them |
| Models | 554 | **packs** | the count |
| `/providers/index.html.md`, `/models/index.html.md` | 2 | **packs** | under the same two folders: one rule per folder, no exception to remember |
| Home, `/evidence/`, the 4 documents | 6 | files | few; the Worker already passes them through and answers them to `Accept: text/markdown` |
| Articles | 1 | files | few, authored, the same whatever the dataset |
| Working-day benchmark | 2 | files | few; `_headers` gives them `X-Robots-Tag: noindex` while the benchmark is not listed |
| Product sites | 7 | files | another host, another handler, authored |
| **Packed** | **7,697** | | |
| **Stay files** | **16** | | 9 counted as twins, 7 inside the product sites |

| | Files | Left of 20,000 | A new entry adds |
|---|---:|---:|---:|
| Today | 17,131 | 2,869 | 2.19 |
| After D3's first step (providers, models, the two lists: 872 twins) | 16,387 | 3,613 | 2.19 |
| After (all 7,697) | **9,562** | **10,438** | 1.19 |

17,131 − 7,697 + 128 = 9,562. The 1.19 is the page and its share of the three data files per shard (1,269 files for
6,825 entries). The packs do not grow in number with the data; they grow in size (section 4).

### Content negotiation and the forms of an address

Nothing changes in what is negotiated. The pages of entries, providers and models are files served without the
Worker, so they answer HTML whatever `Accept` says, as since `static-at-deploy.md` (its decision D1). Only `/`,
`/evidence/` and the four documents answer markdown to `Accept: text/markdown` or `?format=markdown`; they keep
their files and their handler (`pageRoute`, `servedPage`).

A packed twin answers at one address, in one spelling: the one `pageFiles` (`src/core/site-files.ts`) gives, each
segment written by `encodeURIComponent`. Measured today under Wrangler's file layer, and kept:

| Asked | Today | After |
|---|---|---|
| `/entries/openai/chat-latest.md` | 200 | 200 |
| the same with a query (`?x=1`) | 200, the query ignored | 200, the query ignored |
| `/entries/bothub/gemma-4-31b-it:free.md`, `…%3afree.md` | 307 to `…%3Afree.md` | 307 to `…%3Afree.md` |
| `/entries/openai/CHAT-LATEST.md` | 404 | 404 |
| `/entries/openai/chat-latest.md/` | 404 | 404 |
| `/providers/openrouter/index.md` | 404 | 404 |
| `/entries/{p}/{m}.md` where an entry's id is `{m}.md` (the fixture of `tests/agents.test.ts`; no such id today) | that entry's page (its file is `{m}.md.html`); the other entry has no twin (`sitePages`, "taken") | the same: the page is a file, and a file wins; the other entry's twin is in no pack |
| `/entries/{p}/{m}.md.md` | the twin of the entry whose id ends in `.md` | the same, from its pack |

---

## 4. The packs

### Where and what

`dist/data/v2/<generation>/twins/{n}.pack`, `n` from 0 to 127. `<generation>` is `v2Generation(meta)`
(`src/core/v2/routes.ts`), the folder the v2 data already sits in. Everything under `/data/v2/` is private: the
Worker answers 404 for any spelling of such an address (`isPrivateV2Asset`), and reads the files itself through
`ASSETS`. The packs inherit that; nothing new has to be hidden.

A pack is one line of JSON, a line feed, then the twins' bytes one after another:

```
{"v":1,"twins":{"/entries/openai/chat-latest.md":[0,8450,"5f1c…"],"/models/openai/gpt-5.5-instant/index.html.md":[8450,3584,"a07e…"]}}\n
<8,450 bytes of the first twin><3,584 bytes of the second>…
```

- The key is the twin's address as `pageFiles` writes it. The values are the twin's place after the line feed, in
  bytes, its length in bytes, and its ETag: the first 32 hexadecimal digits of the SHA-256 of its bytes.
- The bytes are the UTF-8 of `BuiltPage.markdown`, the string the build writes to the twin's file today. Nothing is
  added, trimmed or compressed.
- An address holds no line feed and `JSON.stringify` writes none, so the first line feed ends the index.

### Which pack

`packOf(address) = fnv1a32(address) % TWIN_PACKS`, over the address's UTF-16 code units, with `Math.imul`.
`TWIN_PACKS = 128` is a constant of `src/core/twin-packs.ts`, read by the build and by the Worker. The Worker
therefore needs no index of the packs: not in its bundle, not parsed when an isolate starts, not read per request.
The index of a pack travels in the pack, so the two cannot be out of step.

Simulated over today's 7,697 twins (48,108,352 bytes):

| Packs | Smallest | Median | Largest | Twins in a pack | Largest index |
|---:|---:|---:|---:|---|---:|
| 64 | 587 KiB | 740 KiB | 997 KiB | 101 to 141 | about 14 KiB |
| **128** | **248 KiB** | **366 KiB** | **610 KiB** | **45 to 79** | **about 8 KiB** |
| 256 | 105 KiB | 180 KiB | 395 KiB | 19 to 45 | about 5 KiB |

A pack by hash mixes providers, so it changes when any of its twins does. That costs nothing new: on a day whose
import brought anything, every entry's twin changes (the import's date is beside every `models.dev` mark,
`static-at-deploy.md`, D6), and today that uploads all 6,825 twin files. Wrangler uploads by content, so the
generation in a pack's path does not upload an unchanged pack again.

The packs grow with the data: at 9,000 entries the largest is about 800 KiB. The build states the largest pack on
every run, warns from 1 MiB and fails at 2 MiB with "raise `TWIN_PACKS`". Cloudflare's limit for one file is 25 MiB.

### Written and checked by the build

`buildPages` renders each page once, as today. For a page of a packed family it writes the page's file and keeps the
twin's bytes; after the last page it writes the 128 packs. Then it reads every packed twin back through `readTwin`,
the function the Worker uses, and compares the bytes and the ETag with what it rendered: 7,697 lookups, a few
milliseconds. One difference fails the build. A pack with no twin is still written, with an empty index, so that a
missing pack always means a broken build and never an unlucky hash.

Which families are packed is one constant, `PACKED_TWINS`. A twin of a family not in it is written as a file, as
today.

---

## 5. Routing: how a twin with no file reaches the Worker

### What Cloudflare does, measured

Wrangler 4.161.0's local file layer, a Worker that only reports that it ran, and a folder with a page file and no
twin file. Each line is a `curl --path-as-is`.

| `run_worker_first` | `not_found_handling` | `/entries/a/b` (page file) | `/entries/a/b.md` (no file) |
|---|---|---|---|
| `["/*", "!/entries/*"]` (today's shape) | `404-page` (today) | the file, no Worker | **`404.html`, no Worker** |
| the same and `"/entries/*.md"` | | Wrangler refuses the configuration: "rule '/*' makes it redundant" | |
| `["/*", "!/entries/*"]` | `none` | the file, no Worker | an empty 404, no Worker |
| a list of positive patterns that does not name `/entries/` | `404-page` | the file, no Worker | `404.html`, no Worker |
| **a list of positive patterns that does not name `/entries/`** | **`none`** | **the file, no Worker** | **the Worker** |

Cloudflare's pages agree: "Negative patterns have precedence over non-negative patterns", and, without a pattern,
"If no asset matches, Cloudflare invokes that version's `fetch()` handler" (Static Assets: binding, 2026-11-30;
routing, 2026-11-12). A pattern may hold `*` anywhere (`!/providers/*/` matched a provider's page and not its twin),
which would do for providers and models, whose pages end in `/`. It cannot tell `/entries/a/b` from
`/entries/a/b.md`. So for entries there is one configuration, and the design uses it for all three families.

Sending every request under the three folders to the Worker first would also work, and would make every page view a
Worker request. `static-at-deploy.md` refused that (its D1), and the 100,000 a day still stand.

### `wrangler.jsonc` after

```jsonc
"assets": {
  "directory": "./dist",
  "binding": "ASSETS",
  "not_found_handling": "none",
  "html_handling": "auto-trailing-slash",
  // What the Worker answers before any file is looked for (src/core/served-pages.ts, WORKER_FIRST). Every other
  // address is a file where there is one, and the Worker where there is none.
  "run_worker_first": [
    "/", "/index.html", "/index.html.md", "/404", "/404.html",
    "/llms.txt", "/robots.txt", "/sitemap*", "/favicon.ico", "/favicon.svg", "/apple-touch-icon.png", "/og.png",
    "/reading-examples.json", "/current.json",
    "/providers", "/models", "/articles", "/entries", "/entry",
    "/api/*", "/_catalog/*", "/.well-known/*",
    "/data", "/data/*", "/docs", "/docs/*", "/evidence", "/evidence/*",
    "/site-shell", "/site-shell/*", "/reference-content", "/reference-content/*", "/snapshots", "/snapshots/*",
    "/provimux", "/provimux/*", "/pi-cache-keeper", "/pi-cache-keeper/*", "/teamvssolo", "/teamvssolo/*",
    "/support", "/support/*"
  ]
}
```

42 patterns of the 100 allowed. Checked locally against the build of `283d4bb` with this list: all 1,714 files
outside the six file-first folders, asked at every spelling a file answers at (1,749 addresses), reached the Worker
first; of the 15,418 files inside the six folders a sample of 386 (813 addresses) were served without it; a missing
address under `/entries/`, `/articles/` and `/_astro/` reached the Worker. A pattern without `*` matches that
address alone: `/providers` reached the Worker, `/providers/` and `/providers/openrouter/` were served as files.

### The three kinds of address

| Kind | Which | Answered by |
|---|---|---|
| Worker first | an address a `WORKER_FIRST` pattern matches | the Worker, always: as today for everything outside the six folders |
| File first | every other address, where a file answers (the six folders: `/entries/`, `/providers/`, `/models/`, `/articles/`, `/benchmarks/`, `/_astro/`) | Cloudflare, without the Worker: as today |
| No file | every other address, where no file answers | the Worker. **New for the six folders**, where Cloudflare answered `404.html` itself; as today everywhere else |

`FILES_FIRST` stays the list of the six folders, and its meaning stays: the only folders with files served around
the Worker.

### The gate that replaces `"/*"`

Today a new folder in `public/` is behind the Worker without anyone thinking of it. After, it is served on every
host around the Worker unless the list names it. So the list is held three ways:

1. `WORKER_FIRST` is a constant of `src/core/served-pages.ts`; `tests/served.test.ts` holds `wrangler.jsonc` equal
   to it, and the two settings to `auto-trailing-slash` and `none`.
2. **The build fails** when a file of `dist/` outside `FILES_FIRST` is at an address no `WORKER_FIRST` pattern
   matches: the address as its file answers it, with and without `.html` and `index.html`. It runs in `npm run
   build`, beside the file count, so in `Publish` before any deploy, in `Check` and on a laptop. Its message names
   the file and says to add a pattern.
3. The matcher the gate and the tests use is one function, `workerFirst(pathname)`: a pattern is matched whole
   against the path as sent, `*` standing for any run of characters, `/` included.

### What else changes with it

- **A missing address under the six folders** is answered by the Worker's not-found answer (`servedPage`, "missing"):
  `404.html` with status 404, `Cache-Control: no-store`, `X-Robots-Tag: noindex`. Today the file layer answers it
  with the folder's five minutes. A `POST` to such an address gets the Worker's 405 with `Allow`.
- **Another spelling of a Worker-first address** (`/%64ocs/api/`, `/docs%2fapi/`, `//data/v2/…`): the file layer
  matches patterns against the path as sent, finds the file by the decoded path, and answers 307 to the plain
  spelling. Measured for `/data/v2/`, `/site-shell/`, `/docs/api/`, `/robots.txt` and `/index.html`: always a 307,
  never the file's content. The plain spelling is then Worker-first. For `/data/v2/**` this is D2's side effect.
- **The Worker's own reads through `ASSETS`** do not change: `apiData.asset` already takes a 404 as "no file",
  whatever its body, and `servedPage` asks for `/404` by name.
- **`_headers`** is unchanged. Its `Link` rules for the three families' twins match no file while those are packed;
  they stay, so that a twin written as a file again has its header at once.

---

## 6. What the Worker answers for a packed twin

One branch in `answer` (`worker/app.ts`), inside its `try`, before `servedPage`. Every guard that runs today has run
by then: the redirects of `www` and plain http, the product hosts, the moved addresses, `isPrivateV2Asset`,
`isRetiredV1`, `isInternalBuildPath`.

```
method is not GET or HEAD                      -> 405, Allow: GET, HEAD
twinAddress(url.pathname) is null              -> servedPage (the not-found page, 404)
its family is not in PACKED_TWINS              -> servedPage (404; a file would have been served before the Worker)
read the pack packPath(generation, packOf(address))    no such file -> throw: the existing 503 with Retry-After
readTwin(pack, address) is null                -> servedPage (404)
url.pathname is not the address                -> 307, Location: the address, the query kept
If-None-Match matches the ETag                 -> 304, the headers below, no body
HEAD                                           -> 200, the headers below, no body
GET                                            -> 200, the twin's bytes
```

### Headers

| Header | A twin's file today (measured) | A packed twin |
|---|---|---|
| `Content-Type` | `text/markdown; charset=utf-8` | the same (`MARKDOWN_TYPE`) |
| `Content-Length` | the file's length | the twin's length in bytes |
| `Cache-Control` | `public, max-age=300, stale-while-revalidate=3600` (`_headers`) | the same (`PUBLICATION_CACHE`) |
| `ETag` | the file layer's hash of the file, 32 hex digits, strong | the build's hash of the twin's bytes, 32 hex digits, strong (D4) |
| `Link` | `<https://providers.dev/{page}>; rel="canonical"` (`_headers`) | the same, by `linkHeader(SITE, …)`, never from the request's host |
| `X-Content-Type-Options` | `nosniff` | the same |
| `Content-Signal` | `search=yes, ai-input=yes, ai-train=yes` | the same (`CONTENT_SIGNAL`) |
| `X-Dataset-Version` | the publication's | the same, from the bundle's `meta` |
| `Vary`, `X-Robots-Tag`, `X-Dataset-Generated-At`, `Access-Control-Allow-Origin` | none | none |

`_headers` gives nothing to an answer the Worker makes (Cloudflare, Static Assets: headers), so the Worker sets all
eight itself. `Vary` is absent because nothing is negotiated at a twin's address.

### Statuses

| Request | Today | After |
|---|---|---|
| `GET` | 200 | 200 |
| `HEAD` | 200, no body | 200, no body, the same headers |
| `If-None-Match` with the ETag | 304 | 304; also for the weak form and for `*` (`etagMatches`, as the API compares) |
| `Range` | 200, the whole twin | 200, the whole twin |
| `POST`, `OPTIONS`, any other method | 405, no `Allow` | 405 with `Allow: GET, HEAD` |
| A twin that does not exist | 404, `404.html`, cached five minutes | 404, `404.html`, `no-store`, `X-Robots-Tag: noindex` |
| The pack cannot be read | cannot happen | 503, `Retry-After: 300`, `no-store`: the Worker's existing answer to a failed read |

### Caches

- The Worker keeps no cache and uses none. `caches.default` is per data centre and does not save the Worker request,
  which is what is scarce; the lookup it would save costs less than asking the cache. Cloudflare does not cache a
  Worker's answer on these custom domains (`src/core/cache-control.ts`).
- "Workers Caching" (`[cache] enabled`) is not used. Its pricing notes say a cached answer is billed as a request
  all the same, and their table lists a static file's request at the standard rate when it is on. Nobody should
  turn it on for this Worker without reading that again.
- A client keeps a twin five minutes, then asks again with its ETag. A deploy needs no purge: the new version's
  Worker reads the new version's packs, under the new generation's folder, and a twin whose text did not change
  keeps its ETag and answers 304.

---

## 7. Limits

Cloudflare, "Limits" (page dated 2026-11-25), Free: 10 ms of CPU per request, 128 MB per isolate, 64 MiB of Worker
uncompressed with no compressed limit, 1 second to start, 50 subrequests per request, 100,000 requests a day, 20,000
files of at most 25 MiB.

| | A packed twin | Limit |
|---|---|---|
| Files read | 1, a pack: 248 to 610 KiB today; the build fails at 2 MiB | 50 |
| Parsed | the pack's first line: at most about 8 KiB of JSON | the repository's own rule: 512 KB a route (`tests/work.test.ts`) |
| Converted or rendered | nothing | |
| Memory | the pack, once | 128 MB |
| Bundle | about 2 KiB of code, no data | 48,625 KiB of 65,536 today |
| Start of an isolate | nothing added | 1 s |

**CPU.** The lookup measured in section 2: 0.35 to 0.9 ms in a fresh process, about 0.1 ms after, the same for every
twin. Before it runs what every request to the Worker runs (`answer`'s routing and guards), which
`static-at-deploy.md` puts at about 1 ms for a file passed through. With 3 as a planning figure for Cloudflare's
slower CPUs, a packed twin is about 1.5 ms warm and under 4 ms on a fresh isolate. That figure is an estimate until
D3's first step: a day of the Worker's CPU percentiles in the owner's account settles it. If the read of a pack
shows in them, `TWIN_PACKS` goes to 256 and the packs halve.

**The worst cases asked for.**

| | Converting on request (not chosen) | From a pack |
|---|---|---|
| The largest provider's twin (`openrouter`: page 1,313 KiB, twin 211 KiB) | 24 ms warm | as any twin; 211 KiB is sent as bytes |
| The twin of the largest model's page (369 KiB, twin 76 KiB) | 7 ms warm | as any twin |
| The twin of the largest entry's page (241 KiB) | 2.7 ms warm, 11 to 12 ms cold | as any twin |

So the 316 provider twins do not need to stay files, and nothing has to be streamed or split.

**Requests a day**: D1.

**The bundle**: D7.

---

## 8. Security

### What guards a twin's address

1. **Cloudflare's file layer** resolves `.` and `..` (also as `%2e`) and turns `\` into `/` before anything is
   matched, as today.
2. **The Worker's existing guards**, unchanged and run first: `isPrivateV2Asset` (up to eight rounds of decoding,
   backslashes, a query or fragment in the path, any case) answers 404 for anything that is `/data/v2/**`, the packs
   included; `isInternalBuildPath` for `/site-shell/`, `/reference-content/`, `/snapshots/`, `/current.json`;
   `normalizeAssetPath` for the files of the root.
3. **`twinAddress`**, new. It answers null, and so 404, unless the path: is at most 1,024 characters; begins with
   exactly `/entries/`, `/providers/` or `/models/`; has the family's shape (`{provider}/{model…}.md` with at least
   two segments; `index.html.md` alone or after at least one segment); and each segment decodes once with
   `decodeURIComponent` to a text that is not empty, not `.` or `..`, and holds no `/`, no `\` and no control
   character. The address it returns is those decoded segments written again with `encodeURIComponent`.
4. **The pack's own index.** The address is looked up with `Object.hasOwn`, so `__proto__` and `constructor` find
   nothing. A twin exists only if the build wrote it.
5. **`apiData.asset`**, unchanged, checks the path it is given once more: no `%`, `?`, `#`, `\` or control character,
   and the same path after `new URL`.

### The file the Worker reads is never named by the visitor

`packPath(generation, n)` is `/data/v2/` + `v2Generation(meta)` + `/twins/` + `n` + `.pack`. The generation comes from
the Worker's bundle. `n` is an integer from 0 to 127. No character the visitor sent is in it: the address is hashed
to choose `n`, and compared as a key inside the pack. An address cannot leave the folder because it is never part of
a path.

A test holds this: for a list of hostile paths (the cases below and more), every path handed to `ASSETS` matches
`^/data/v2/<generation>/twins/(0|[1-9][0-9]{0,2})\.pack$` with the number under `TWIN_PACKS`.

### What a visitor can learn or cause

- A twin's text, which is public. Nothing else is in a pack.
- Whether a private file exists, by another spelling of its address (D2). Not its content.
- One read of a pack per request under the three folders that looks like a twin's address and is none. It costs
  the Worker request it already was, and under 1 ms.

### The cases to verify

Against `wrangler dev` on a spare port (never 8787) over a full build, each as `curl --path-as-is` and, for the
first twelve, also as a raw request line over a socket, so that no client rewrites the path. `T` is an existing
twin (`/entries/openai/chat-latest.md`), `G` the generation.

| # | Request | Answer |
|---|---|---|
| 1 | `GET T` | 200, the twin |
| 2 | `GET /entries/../data/v2/G/twins/0.pack`, `GET /entries/%2e%2e/data/v2/G/twins/0.pack` | 404 |
| 3 | `GET /entries/..%2fdata/v2/G/twins/0.pack`, `…/..%2f..%2fdata…`, `%2e%2e%2f` | 404 |
| 4 | `GET /entries/%252e%252e/data/v2/G/twins/0.pack`, and encoded three times | 404 |
| 5 | `GET /entries/..\data/v2/G/twins/0.pack`, `…%5c…` | 404 |
| 6 | `GET /data/v2/G/twins/0.pack`, `/DATA/v2/…`, `/data/v2/G/twins/0.pack/`, `…0.pack%00`, `…0.pack%3f`, `/data;x/v2/…` | 404 |
| 7 | `GET /%64ata/v2/G/twins/0.pack`, `/data%2fv2/G/twins/0.pack`, `//data/v2/G/twins/0.pack` | 307 to the plain spelling, which is 404 (D2). Never 200 |
| 8 | `GET /site-shell/`, `/%73ite-shell/`, `/entries/..%2fsite-shell/`, `/reference-content/docs/api.json` | 404, or 307 then 404. Never 200 |
| 9 | `GET /entries/openai/chat-latest%00.md`, `…%0a.md`, `/entries/openai/%2e%2e.md` | 404 |
| 10 | `GET /entries/openai/chat-latest.md%3f.json`, `GET T?/../data/v2/G/twins/0.pack`, `GET T#x` | 404; 200 (the query is ignored); 200 |
| 11 | `GET /entries/openai%2fchat-latest.md`, `/entries%2fopenai/chat-latest.md` | 404 |
| 12 | `GET /entries/` + 2,000 characters + `.md`; a URL of 20,000 characters | 404; whatever Cloudflare's edge answers, never 200 |
| 13 | `GET /entries/bothub/gemma-4-31b-it:free.md`, `…%3afree.md` | 307 to `…%3Afree.md`; then 200 |
| 14 | `GET /entries/OpenAI/chat-latest.md`, `/entries/openai/chat-latest.MD`, `T/` | 404 |
| 15 | `GET /entries/no-such-provider/x.md`, `/providers/no-such/index.html.md`, `/models/a/b/index.html.md` | 404, the not-found page |
| 16 | `GET /entries/__proto__/constructor.md`, `/providers/__proto__/index.html.md` | 404 |
| 17 | `HEAD T` | 200, no body, the headers of 1 |
| 18 | `GET T` with `If-None-Match:` the ETag; `W/` and the ETag; `*`; another | 304; 304; 304; 200 |
| 19 | `GET T` with `Range: bytes=0-99` | 200, the whole twin |
| 20 | `POST T`, `PUT`, `DELETE`, `OPTIONS` | 405, `Allow: GET, HEAD` |
| 21 | `GET T` with `Host: provimux.providers.dev` | that site's 404 page (today 200) |
| 22 | `GET T` with `Host: www.providers.dev` and `X-Forwarded-Proto: https` | 301 to `https://providers.dev` + T |
| 23 | `GET T` with `Host: evil.example` | 200; `Link` names `https://providers.dev`, no header names `evil.example` |
| 24 | `GET /entries/openai/chat-latest` (the page), with `Accept: text/markdown` | 200 HTML, and the Worker did not run |
| 25 | `GET /index.html.md`, `/docs/api/index.html.md`, `/articles/index.html.md`, `/llms.txt` | 200, as today |

---

## 9. "The same as before", proven

### The contract

**The body of a packed twin is, byte for byte, the file `scripts/lib/build-pages.ts` writes for it today.** No
normalised differences. Three things hold it:

1. In every build: the read-back of section 4, through the Worker's own `readTwin`.
2. In `npm run check`: the fixture's site built, and every address of `sitePages` asked of the edge of the tests
   (`tests/edge.ts`, taught the three kinds of section 5). Each page answers with its file and each twin with the
   markdown `renderPage` gives for it.
3. For the switch, by hand and in its pull request: `scripts/compare-twins.ts`. It builds the commit before this
   work and the commit after it from the same `data/` on the same day, starts the after-build under `wrangler dev`,
   and asks all 7,697 addresses. Status and body must equal the before-build's files; the headers must equal
   section 6's table. **Acceptance: no difference outside the table below.** Two builds of one dataset on one day
   give the same page files (`tests/build-pages.test.ts`), so the two builds can be compared.

### What may differ

| What | Before | After | Why |
|---|---|---|---|
| A twin's `ETag` | the file layer's hash | the build's hash | opaque either way; both change only with the twin's bytes |
| A method other than `GET` and `HEAD` at a twin | 405 | 405 with `Allow: GET, HEAD` | the Worker answers it |
| A missing address under the six folders | `404.html`, five minutes, no `X-Robots-Tag`; `Link` set by a `_headers` rule that matched the path | `404.html`, `no-store`, `X-Robots-Tag: noindex`, no `Link` | the Worker answers it, as it did before the pages were files |
| A packed twin asked on a product's host | 200 | that site's 404 | files are served on every host; the Worker is not |
| A packed twin asked on `www` or over plain http | 200 | 301 to `https://providers.dev` | the same |
| Another spelling of an address that is Worker-first | answered by the Worker as it comes | 307 to the plain spelling | section 5 |
| The 307 for another spelling of a twin | no `Location` query | the query kept | the Worker writes it |

Anything else that differs is a fault.

---

## 10. The frame of the code

Names and shapes for the workers. No file of code is part of this design.

```ts
// src/core/twin-packs.ts: new. Imports nothing from node: and reads no data: the build, the Worker and the tests
// use the same functions.

/** How many packs a build writes. A constant, so that the Worker needs no index of them. */
export const TWIN_PACKS = 128;
/** The build warns when its largest pack passes the first and fails at the second. */
export const TWIN_PACK_WARN = 1024 * 1024;
export const TWIN_PACK_STOP = 2 * 1024 * 1024;
/** The folders whose twins are in packs and not files. Empty: every twin is a file, as before this design. */
export const PACKED_TWINS: readonly string[] = ["/entries/", "/providers/", "/models/"];

/** A twin of a packed family as the site writes its address, and the page it is the markdown of. */
export interface TwinAddress { address: string; page: string }
/** The twin a path names, whatever its spelling, or null where the path cannot be a twin's (section 8, guard 3). */
export function twinAddress(pathname: string): TwinAddress | null;
/** Whether the build packs the twin at this address (PACKED_TWINS). */
export function isPacked(address: string): boolean;

/** The pack a twin is in: FNV-1a over the address's code units, modulo `packs`. */
export function packOf(address: string, packs?: number): number;
/** The private file of a pack: `/data/v2/{generation}/twins/{n}.pack`. Takes a number, never a text of the visitor. */
export function packPath(generation: string, pack: number): string;

/** One twin as the build hands it over. `etag` is 32 hex digits, made by the build (scripts/lib, node:crypto). */
export interface PackedTwin { address: string; markdown: Uint8Array; etag: string }
/** A pack: one line of JSON (`{ v: 1, twins: { [address]: [at, bytes, etag] } }`), a line feed, the twins' bytes. */
export function writePack(twins: readonly PackedTwin[]): Uint8Array;
/** A twin out of its pack: a view of the pack's bytes, not a copy. Null where the pack has no such address. */
export function readTwin(pack: Uint8Array, address: string): { markdown: Uint8Array; etag: string } | null;
```

```ts
// src/core/served-pages.ts: changed.
/** What the Worker answers before any file is looked for: `run_worker_first` of wrangler.jsonc, word for word. */
export const WORKER_FIRST: readonly string[];
/** Whether a WORKER_FIRST pattern matches the path as sent (`*`: any run of characters, `/` included). */
export function workerFirst(pathname: string): boolean;
/** FILES_FIRST keeps its value and its meaning: the only folders with files served around the Worker. */
// servedWithoutWorker(pathname) goes: whether a file answers cannot be told from the path alone any more. Its
// callers ask workerFirst, or the edge of the tests.

// worker/app.ts: one branch in `answer`, before servedPage, and one function.
/** A packed twin's answer (section 6), or null where the path names none: the caller goes on to servedPage. */
async function packedTwin(request: Request, data: ApiData): Promise<Response | null>;

// scripts/lib/build-pages.ts: changed.
export interface BuildPagesReport {
  pages: number;
  /** Twins written as files. */
  twins: number;
  /** Twins written into packs, and the size in bytes of the largest pack. */
  packed: number;
  largest_pack: number;
  // sitemaps, taken, seconds, peak_mb as today
}

// scripts/lib/worker-first.ts, new: the gate of section 5.
/** The files of `dist` outside FILES_FIRST that no WORKER_FIRST pattern covers: the build fails unless empty. */
export function uncoveredFiles(dist: string): string[];
```

---

## 11. The order of the work

### `PDTW-02`: build it, in three commits

Each commit leaves `npm run build && npm run check` green and could be deployed.

| # | Commit | Files | Its tests |
|---|---|---|---|
| a | **The routing.** `WORKER_FIRST`, `workerFirst`, the list in `wrangler.jsonc`, `not_found_handling: "none"`, the gate in `npm run build`. No twin moves. | `src/core/served-pages.ts`, `wrangler.jsonc`, `scripts/lib/worker-first.ts`, `scripts/count-files.ts` or a script beside it, `package.json` only if a step is added, `tests/edge.ts`, `scripts/serve-local.ts` | `tests/served.test.ts` (the list, the two settings, the three kinds), `tests/edge.ts` used by `build-pages`, `agents`, `articles`, `workday-pages`, `v1-retirement`, `work`; `tests/serve-local.test.ts`; `tests/workflow.test.ts` if the build's steps are pinned there; a new test of the gate on made-up folders |
| b | **The packs.** `src/core/twin-packs.ts`; the build writes the packs and reads them back. `PACKED_TWINS` is empty: every twin is still a file too, and no pack is written. | `src/core/twin-packs.ts`, `scripts/lib/build-pages.ts`, `scripts/build-pages.ts` (its line states the packs) | a new `tests/twin-packs.test.ts` (`twinAddress` on section 8's cases, `packOf` fixed values, `writePack`/`readTwin` round trip, an empty pack); `tests/build-pages.test.ts` with a packed family on the fixture |
| c | **The answer.** `packedTwin` in the Worker; `PACKED_TWINS` set (D3: two families, then three). The count line and `count-files` tests follow the new numbers. | `worker/app.ts`, `src/core/twin-packs.ts` (the constant), `tests/count-files.test.ts`, `README.md`, `AGENTS.md`, a status line in `docs/design/static-at-deploy.md` pointing here | `tests/agents.test.ts` (a twin by its address, the entry whose id ends in `.md`), `tests/work.test.ts` (the twin's route reads one file of at most `TWIN_PACK_STOP` and parses under 64 KiB), `tests/v2-review-regressions.test.ts` (the packs are private), the paths handed to `ASSETS` (section 8) |

`package.json`, the workflows and the deploy gate do not change, unless commit a adds a build step. No script named
`check-links` exists in this repository. The sitemaps name pages, never twins, and do not change. `llms.txt` and each
page's head keep naming the same twin addresses.

### `PDTW-03`: prove it

1. `scripts/compare-twins.ts` (section 9): all 7,697 addresses, no difference outside the table. Its output goes
   into the pull request.
2. Section 8's 25 cases under `wrangler dev` on a spare port, the first twelve also over a raw socket.
3. The work per route (`tests/work.test.ts`) is the lasting hold on CPU: it counts what a route reads and parses,
   and fails when someone adds a conversion to the twin's route. A wall-clock probe under `wrangler dev` (500 twins,
   the first of a fresh process and the rest) is stated in the pull request as an indication; local time is not
   Cloudflare's CPU.
4. A full build: the file count's line reads 16,387 or 9,562 by the step, and states the largest pack.

### `PDTW-04`: review

Independent. What to press on: section 5's list against a fresh build (the gate's own output); D2's side effect;
that `packPath` cannot take a text; the read-back in the build; the table of section 9.

### `PDTW-05`: deploy

1. The owner's two numbers of D1, first.
2. Deploy with `PACKED_TWINS = ["/providers/", "/models/"]`. Live: the 25 cases that need no raw socket; `Publish`
   reports 16,387 files; a sample of twins of both families, `GET`, `HEAD` and 304; an entry's twin, still a file.
3. A day later the owner reads the Worker's analytics: requests a day, CPU at the 99th percentile, requests stopped
   for CPU. Go on if the CPU is under 5 ms at the 99th percentile, none was stopped, and the requests leave room for
   eight times as many twins.
4. Deploy with `"/entries/"` added. `Publish` reports 9,562 files. The same live checks on entries, encoded ids
   included.

### The way back

| If | Then |
|---|---|
| Twins must be files again, for any reason | `PACKED_TWINS = []` and a deploy. The files are served before the Worker, with their `_headers`. One line; the count returns to 17,131. |
| The routing misbehaves on Cloudflare | Revert commit a's `wrangler.jsonc` and `PACKED_TWINS` together (a twin without a file answers 404 under the old routing), and deploy. |
| At once, without a build | The owner rolls the Worker back one version in his account: the Worker, its files and its settings go back together. |

---

## 12. Considered and not chosen

| | Why not |
|---|---|
| Render the twin from v2 JSON in the Worker | section 2: the data is not deployed, and it is the 11 to 23 ms taken out on 2026-11-29 |
| Convert the page's file on request | section 2: 4.5 to 6 ms on a laptop for the first request of an isolate |
| The same, with the converter run once when the isolate starts | it would have to run often enough to be compiled, in the start's one second, on every start, for requests that mostly ask for no twin |
| The twin's text inside its page's file, in an inert element | no file added and nothing to convert, but every page grows by an eighth for every visitor, and the page carries its text twice |
| The twins in the Worker's bundle | 45.9 MiB into a bundle with 16.5 MiB left |
| An index of the packs in the bundle, packs in address order | a known address would need no read for a 404, but it adds about 460 KiB to the bundle (D7) and work to every start; a pack by hash needs neither |
| One pack per provider | 316 files and more for the models, and the pack of the largest provider is several MiB read per request |
| Every request under the three folders to the Worker first | every page view becomes a Worker request (`static-at-deploy.md`, D1) |
| Negative patterns with `*` inside (`!/providers/*/`) | works for providers and models, cannot tell an entry's page from its twin |
| `caches.default`, Workers Caching | section 6 |
| A second Worker, or R2, for the twins | the owner's decision of 2026-11-28: no second Worker; and a route cannot tell `…/x` from `…/x.md` either |
| The Paid plan (100,000 files, no daily limit, 30 s of CPU) | removes all three limits; the owner chose Free, and this design keeps to it |

---

## Sources and measurements

- Cloudflare's pages, read 2026-12-07, with the date each states: Limits (2026-11-25); Static Assets: binding
  (2026-11-30), routing with a Worker script (2026-11-12), billing and limitations (2026-11-12), headers
  (2026-11-12), redirects (2026-08-25); Cache API (2026-12-04); Workers Caching and its pricing notes (2026-11-28,
  2026-12-03). The Limits page says error 1027 over the daily limit, the billing page says 429; neither says
  whether a file read through `ASSETS` counts as a subrequest, and the design reads one.
- The counts: a build of `283d4bb` in a clean checkout on 2026-12-07, every file under `dist/` listed and grouped by
  folder and ending; the totals equal the build's own line and `Publish` run `47865687890`.
- Parity of a twin made from its page's file, and the conversion's time: all 7,706 pages of that build, best of
  five runs each, then single conversions in fresh processes, on an Apple-silicon laptop, Node 26. Other work ran on
  the machine; the cold figures were the same in three processes each.
- The pack lookup: a pack of the design's shape, 833 KiB, 79 twins, in fresh processes on the same machine.
- The packs' sizes: FNV-1a over the 7,697 twin addresses of that build and their files' sizes.
- Routing: Wrangler 4.161.0's local file layer over sample folders and over the build, with a Worker that only
  reports that it ran. A local check is not Cloudflare: `PDTW-05`'s first deploy repeats the cases live.
- A twin's headers today: the build under `wrangler dev`, `curl -D -` on each address of section 3 and 6.
- What a page cost when the Worker rendered it, and 107,309 requests on 2026-11-26: `docs/design/static-at-deploy.md`.
