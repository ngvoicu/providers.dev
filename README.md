# providers.dev

<img src="public/favicon.svg" width="56" height="56" alt="The providers.dev mark: a p and a d sharing one bowl" />

A developer reference and public JSON API for AI models **as each provider and access method really exposes
them**: context window, maximum output and prompt-cache behaviour, for API keys and subscription logins alike.

The baseline is imported daily from [models.dev](https://models.dev) (MIT). On top of it this project keeps:

- **providers models.dev does not list**, mainly subscription access (Claude Code, Devin,
  Google Antigravity);
- **corrections** to single fields, each with a reason and a source;
- **evaluations** of cache lifetimes and limits from [groundtruth](https://github.com/ngvoicu/groundtruth),
  shown next to the documented values, each with its source and date.

For five quantities (the input window, the maximum output, the short and the long cache lifetime, and the price) the
API publishes one **safe value** (`providers_dev.safe`) and what every source states beside it. The order of the
sources: what providers.dev measured (the most direct measurement that exists), providers.dev's own corrections and
entries, models.dev, Pi's catalog; the first that states a value gives it, and where two sources contradict each
other the website shows a warning. A measurement never changes `limit`, `cost` or `capabilities`: those stay as
imported and corrected.

Beside it, a second catalog is imported with the same daily run: the model catalog of the coding agent Pi
([pi.dev/models](https://pi.dev/models), MIT, from `https://pi.dev/api/models`). What Pi states for an entry (how Pi
calls the model, its limits and prices, and where they differ from the published values) is published on that entry
under `providers_dev.pi`, and never merged into its fields: models.dev stays the reference. Pi is also the last
source of the safe values: its figure is the safe value only where no other source states one. A model only Pi lists
is not an entry.

It publishes metadata only. There is no chat and no inference proxy. List prices per token are shown as models.dev
records them; a subscription entry shows the API list price of the same model, marked as an API price. Subscription
plans, their prices and their quotas are not listed; the one exception is the plan names a vendor's own model list
attaches to a model, which a listing (`/api/v1/listings`) carries as they are.
A vendor's own model list is published as the provider's listing, never written into an entry's `limit` or into a
safe value. It is the list as one signed-in account received it: another plan's list may differ, so it is that
account's view, not the vendor's whole catalogue. A provider page says so beside the list's date: "Read from one
account's model list on that date; other plans may offer more or fewer models."
It is not affiliated with models.dev or pi.

## Run it

Needs Node 24 or newer.

```
npm install
npm run sync      # import models.dev, Pi's catalog and the measurements into data/ (needs the network)
npm run build     # resolve the dataset and build the site into dist/
npm run preview   # http://localhost:8787 : the site and the API, as on Cloudflare
```

`npm run dev` builds (with the drafts of the articles, so never for a deploy), then starts Wrangler locally; `npm run preview` starts it over the build already in `dist/`.
Wrangler serves the built files and the Worker as Cloudflare does (see
[How the site is served](#how-the-site-is-served)). Both start Wrangler with
`CHOKIDAR_USEPOLLING=1`: with every page built, `dist/` holds some 16,000 files, and Wrangler's watch of the folder,
one handle per file on macOS, otherwise stops `wrangler dev` at its start (`spawn EBADF`). Polling every 2 seconds
watches the same files without them. Start Wrangler by hand the same way (`CHOKIDAR_USEPOLLING=1 npx wrangler dev …`).
After editing templates, run `npm run build`: the pages are files made with the templates, so a template build alone
leaves them as they were.
`npm run check` runs ESLint, the type checks and the tests.

The repository already holds an imported snapshot, so `npm run build` works without `npm run sync`.
If there is no snapshot, the build stops and says so; it never falls back to sample data.

The last step of `npm run build` is the file count (`scripts/count-files.ts`): the number of files a deploy would
upload, in parts, and the size of the Worker's bundle, in the log and in the summary of a run on GitHub, plus the
worker-first routing gate (`scripts/lib/worker-first.ts`). Cloudflare's Workers Paid plan takes 100,000 files per
deploy and 64 MiB uncompressed per Worker bundle. From 80,000 files (and from 56 MiB / 57,344 KiB of Worker bundle)
the build writes a warning; at 95,000 files (or if any file outside `FILES_FIRST` lacks a `WORKER_FIRST` pattern) it
fails, before any test or deploy (`docs/design/static-at-deploy.md`).

## How the data is put together

```
data/upstream/    the last good import of models.dev and its changed.json ledger  written only by `npm run sync`
data/sources/     observed.json, listed.json and workday.json (groundtruth) written only by `npm run sync`
data/pi/          the last good import of Pi's catalog and its changed.json ledger written only by `npm run sync`
data/authored/    our providers, overrides, rules, listings  written by people
        │
        ▼  npm run data   (src/core/resolve.ts: deterministic, no network)
data/published/   the resolved publication                not in git
worker/generated/ its index, as the Worker's bundle        not in git
        │
        ▼  npm run build:site, then scripts/build-pages.ts
dist/data/ (the publication's files), every page and its markdown twin, 404.html, the sitemaps, llms.txt, _headers
        ▼  npm run deploy (the Publish workflow)
Cloudflare: every page of entries, providers and models as a file; the Worker: the API from its bundle and
dist/data/, the redirects, the product sites, and the few pages it passes through (the home page, /evidence/, /calculator/, /docs/…)
```

The published dataset is always `upstream + our additions + our overrides`, computed from scratch. Nothing is
edited in place, so a sync can never overwrite our work, and deleting an override brings the upstream value back.

### What an override can do

An override is a patch that is merged over one upstream entry, field by field.

| In the override | Published | 
|---|---|
| a field is not mentioned | the upstream value, which keeps following upstream |
| a value, including `false` and `0` | our value |
| an object | merged key by key |
| an array | replaces the upstream array as a whole |
| `null` | explicitly unknown: the field is left out and marked as unknown |
| `"$delete"` | removed: the field does not apply to this entry |
| `exclude: true` | the entry or provider is left out of the catalog and listed as excluded |

To leave out a whole model family's earlier versions, or every model released in a span of dates, at every provider,
there is one catalog-wide rule instead of an `exclude` per entry: see
[Leave out earlier versions of a family](#leave-out-earlier-versions-of-a-family) and
[Leave out models by release date](#leave-out-models-by-release-date).

Example. Upstream says:

```yaml
limit: { context: 200000, output: 64000 }
capabilities: { temperature: true, cache: { explicit: { ttl: ["5m", "1h"], max_breakpoints: 4 } } }
```

With this override:

```yaml
set:
  limit: { context: 1000000 }                       # our value; limit.output still follows upstream
  capabilities:
    temperature: false                              # false is published, not dropped
    cache: { explicit: { ttl: ["30m"] } }           # the array is replaced; max_breakpoints stays
```

the published entry is:

```yaml
limit: { context: 1000000, output: 64000 }
capabilities: { temperature: false, cache: { explicit: { ttl: ["30m"], max_breakpoints: 4 } } }
```

and `providers_dev.provenance` lists the three changed paths with the upstream value, our value, the reason and the
evidence. If models.dev later changes `limit.output` to 128000, the published entry follows; if it changes
`limit.context`, ours stays and the provenance shows the new upstream value.

What the build reports (in the console, on the *Our data* page and in `/api/v1/meta`):

- **orphan-override**: the entry an override targets is gone upstream. The override is not applied and no entry is
  recreated from it.
- **redundant-override**: upstream now says what the override says. Delete the override.
- **addition-collides**: upstream added a provider with the id of one of ours.
- **orphan-observation**, **unmapped-route**: evaluations that have no entry or provider to land on.
- **unmapped-client**: an evaluation names a client that `data/authored/measurement-labels.yaml` does not describe.
- **client-kind-differs**: the measurements file gives a client another kind than `data/authored/measurement-labels.yaml`
  does. The measurements file's kind is published and decides which measurement counts; correct the labels file.
- **excluded-observation**: an evaluation names an entry that a catalog-wide rule leaves out. It is not published.
- **rule-version-unread**: an entry of a family a catalog-wide rule covers has no version the rule can read. It is
  published; correct its `canonical_id` with an override, or add the word it uses to the rule's `aliases`.
- **introductory-price-unmatched**: `data/authored/introductory-prices.yaml` names an introductory price of an imported
  entry that the import no longer has as written (the rule was dropped or changed, or the entry is gone). It is not
  folded: the entry is published with models.dev's price and its dated rule. Review the fold.
- **rule-date-unread**: an entry's `release_date` is neither a day (`YYYY-MM-DD`) nor a month (`YYYY-MM`), so the
  release rules cannot place it. It is published; correct the date with an override.
- **unknown-reason-unused**: an override says why a quantity of an entry is unknown (`unknown`), but a source now gives
  it a value. The statement is not published; remove it.

## Authoring

### Correct a field

Add a rule to `data/authored/overrides/<provider id>.yaml` (the file name must be the provider id):

```yaml
provider: openrouter
rules:
  - models: [deepseek/deepseek-v4.1-flash, deepseek/deepseek-v4-pro]
    set:
      capabilities:
        cache: { implicit: true }
    reason: OpenRouter documents that prompt caching with DeepSeek is automatic.
    evidence:
      - kind: documented
        url: https://openrouter.ai/docs/guides/best-practices/prompt-caching#deepseek
        date: "2026-11-13"
        note: '"Prompt caching with DeepSeek is automated and does not require any additional configuration."'
```

`id`, `models` and `providers_dev` cannot be overridden. To remove an entry, use `exclude: true` instead of `set`.
To remove a whole provider, put `exclude: { reason, evidence }` at the top of the file.

An entry's list price is what the provider's own price list states: for OpenRouter, its model list
(`openrouter.ai/api/v1/models`), never one endpoint's price. Where models.dev holds another, an override sets the
list's price with the list quoted in its evidence (`tests/list-prices.test.ts` checks the quote against the value).

### Say why a value is unknown

Where no source gives an entry's context window, maximum output or a cache lifetime, the page says Unknown. Where
providers.dev knows why, a rule says it with `unknown`, per quantity, with the rule's `reason` and `evidence`:

```yaml
  - models: [gpt-6.1-terra]
    unknown:
      cache_long: { kind: not_published, text: OpenAI documents no cache lifetime for the plan, and no request for a longer lifetime has been sent on Terra. }
    reason: OpenAI's Codex pages state no cache lifetime for the ChatGPT plan.
    evidence:
      - kind: documented
        url: https://developers.openai.com/codex/models
        date: "2026-11-30"
        note: The page says nothing of prompt caching or a cache lifetime.
```

`kind` is `not_published` (the provider publishes none), `not_evaluated` (not measured yet) or `unsupported` (a
request for it was refused: the page shows "Not supported" in place of Unknown). The text is printed under the blank,
on the entry's page, and published as `safe.<quantity>.unknown_reason` with the newest evidence's date and address.
It is a statement about a blank: where a source gives the quantity a value, it is not published and the build warns
(`unknown-reason-unused`). It never sets a value.

### Say what a price's source states beyond its rates

Where the provider says something of a price that no rule can carry (that it is promotional until at least a date,
with no later price stated), a rule says it with `price_conditions`, one sentence each, with the rule's `reason` and
`evidence`:

```yaml
  - models: [gpt-6.2-astra-healthcare, gpt-6.2-sol-healthcare, gpt-6-astra-healthcare, gpt-6.1-sol-healthcare]
    price_conditions:
      - "OpenAI calls this price promotional, available at least through December 31, 2026. It states no price for after that."
    reason: OpenAI's pricing page calls the price promotional, at least through December 31, 2026, and gives no later price.
    evidence:
      - kind: documented
        url: https://developers.openai.com/api/docs/pricing#healthcare-model-configurations
        date: "2026-12-01"
        note: '"... promotional pricing is available at least through December 31, 2026."'
```

It is published as `pricing.conditions` (API 1.19.0), its evidence among the price's, and the entry's page prints each
as a row of the conditional rates, for the rates above as they stand. It changes no rate. A price that has a date and
a later price is a dated rule, or an introductory fold, not a condition in words.

A subscription entry priced at an API list price (`billing: reference`) carries the conditions of the API entry, then
those its own provider's file states for it (API 1.27.1): what the plan's own pages say of when its tokens are billed
at that price. The Claude subscription entries say that on usage credits, once the plan's included usage is used up,
Anthropic bills each token at its standard API rates, which are these rates (Anthropic's help page on usage credits);
their page prints it beside the price, after "within the plan's included usage, this subscription is not billed per
token". No plan's quota is ever stated.

An introductory fold (`data/authored/introductory-prices.yaml`, its format at the top of the file) publishes the list
price that follows the introductory price, from its day. It is published as `pricing.introductory` (API 1.21.0): the
first day of the list price (`list_from`), the last day of the introductory price (`until`) and the introductory text
price (`price_in`, `price_out`). The entry's price is then providers.dev's (`safe.price.source`), and the entry's
page, its tile, its description and its row in a list say "List price from 1 Jan 2027" beside the price, with the
introductory price and its last day on one line under it. A subscription entry with that entry as its reference
carries the same.

### Read a provider's own documentation into its file

What a provider states on its own pages is the source `provider-docs` (API 1.27.0, the design in
`docs/design/provider-docs-source.md`). It ranks below a measurement and a providers.dev correction, and above
models.dev: measured, providers.dev, provider-docs, models.dev, pi.dev. One file per set of pages,
`data/authored/provider-docs/<set>.yaml`, checked by `ProviderDocsFile` (`src/core/provider-docs.ts`); the set's `id`
is the file's name followed by `-docs`. The first is `anthropic.yaml`:

```yaml
id: anthropic-docs
name: Anthropic's documentation      # how a page names the source
providers: [anthropic]               # whose entries it speaks for; never a reseller
pages:
  pricing: { url: https://platform.claude.com/docs/en/about-claude/pricing, read: "2026-12-02" }
  opus-5-5: { url: https://platform.claude.com/docs/en/models/opus-5-5/overview, read: "2026-12-02" }
models:
  claude-opus-5-5:                   # the entry's model id, as the model's page states it
    row: Claude Opus 5.5             # its name in the pages' tables
    limits: { page: opus-5-5, context_window: 1000000, max_output: 128000 }
    price:
      page: pricing
      rows: [{ input: 4, output: 20, cache_write_5m: 5, cache_write_1h: 8, cache_read: 0.20 }]
      fast: { input: 8, output: 40 }
      batch: [{ input: 2, output: 10 }]
      us_only: 1.1                   # said in a sentence: needs its quote
quotes:
  - { page: pricing, states: us_only, text: "For Claude 4.6 and later models, ..." }
```

- Write what the page prints, row by row; a row by prompt length is `prompt_up_to` / `prompt_over`. A value the page
  does not state is left out, never `null`. Every value names its page, every page has the day it was read.
- A value the page says in a sentence (`us_only`, `web_search_per_1000`, `min_tokens`, `max_breakpoints`, `default`,
  `lifetimes`, `audio_input`) needs a `quotes` item on that page, in the page's words: a link as its text, no bold
  marks. `audio_input: text` says the page bills audio input as input tokens at the text rates of each band: the
  record's `cost` gets the same `audio.input`, and every multiplier holds for it as for text. `audio_input:
  short_context` (OpenAI's documentation only) says the page prints two audio rates, the first band's input and cached
  input: the `audio.input` has those two, no cache write and no larger band, and every multiplier holds for it too.
- One record per entry of the set's providers. A row of the pages' tables with no entry goes under `not_taken` with
  its reason. A record with no entry, or an entry with no record, is a warning.
- Write a price as the page prints it, a plain decimal of dollars with at most six places (`0.20`, `1.25`): the build
  reads it from its text, never as a float, and stops at a price with more places or in another form (`1e1`, `.5`).
- `docsCost` turns a record's price into models.dev's `cost` shape: the rows as the base price and overrides by size,
  then the multipliers fast, region and batch. It fails the build where a row's sizes do not follow the row before it
  or do not rise, where a model priced in several bands has one fast price, or where the fast or the batch factor does
  not give every authored price of every band exactly, in whole millionths of a dollar.
- The record's lifetimes and default are checked against the entry's `cache.retention` control; the build fails where
  they part. Its minimum and breakpoints are laid over `cache.documented`.
- A subscription entry takes the documented price of the API entry its price refers to (`price_from`), and no limit.
- The documentation speaks only for an entry no one corrected by hand. Where `data/authored/overrides/` has a rule that
  names an entry, whatever it says, the documentation states nothing of it (nor of the price of the entries that refer
  to it), and the build prints "provider-docs not applied to <entry>: it has a hand override", with each value where
  the documentation and the published entry differ. To let the documentation speak for an entry again, remove its
  override.

The file is what is published; nothing is read from a live page at build. Save the page's markdown (its address with
`.md` added) under `tests/fixtures/provider-docs/<set>/` in the same commit: `tests/provider-docs.test.ts` checks every
value and quote of the file against those copies, and that `docsCost` gives the cost models.dev records for each
record. Where a page changes, read it again, change the values and its `read`, and replace its copy. Where the
documentation and models.dev differ, the build warns (`provider-docs-differs`), the documentation's value is the safe
value, and the entry's page shows the warning.

### Leave out earlier versions of a family

An editorial choice that holds for the whole catalog ("no Claude Opus before 5.5") is one rule in
`data/authored/catalog-rules.yaml`, not an `exclude` per entry. It applies at every provider, imported or added, after
every override, and follows each sync: an earlier version that appears at a new provider is left out without an edit.

```yaml
exclude:
  - id: claude-opus-before-5.5        # names the rule in /api/v1/meta
    family: claude-opus               # only entries whose published `family` is this
    word: opus                        # the version is read next to this word
    before: "5.5"                     # the first version kept; every one below it is left out
    aliases: [latest]                 # claude-opus-latest has no version and is kept
    leaves_out: Claude Opus versions before 5.5, at every provider
    reason: "Editorial choice of providers.dev: Claude Opus versions before 5.5 are not listed."
    date: "2026-11-16"
```

The version is read on either side of the word, in the entry's id, then its `canonical_id`, then its name
(`claude-opus-4-1`, `opus4-7`, `claude-3-opus`, `Claude Opus 4.1`); a date is not a version. A later version, and
every model of another family with the word in its name, is kept. An entry of the family with no version anywhere is
published and reported (**rule-version-unread**). An entry whose `family` models.dev leaves out, or writes otherwise,
is not looked at.

Where ids are less regular, a rule can say more (left out = the default, as for the Claude rules):

| Option | What it does |
|---|---|
| `family: [a, b]` | one rule over several families, published once with the count for all of them |
| `word: [gpt, chatgpt]` | the version can be written next to any of these words |
| `read: [id]` | where the version is read, in order; default `[id, canonical_id, name]`. `[id]` keeps an alias whose canonical id or name names a version |
| `joined_digits: true` | two digits together after the word are major and minor: `gpt-56-sol` is 5.6, `gpt-61-sol` 6.1. A version 10 or above cannot then be written that way |
| `no_version: keep` | an entry with no version where the rule reads is kept without an issue (moving aliases such as `gpt-sol-latest`, models numbered their own way such as `gpt-realtime-2`); default `report` |

The GPT rule (`gpt-before-6`) uses all five: see the comment above it in the file. A letter after the number is not
read, so `gpt-4o` is 4.

### Leave out models by release date

The second kind of rule in `data/authored/catalog-rules.yaml` leaves out every entry whose published `release_date`
falls in a span, at every provider, whatever its family or type, "latest" aliases included:

```yaml
placeholder_release_dates: ["1970-01-01"]   # stands for "not known": kept by every release rule

exclude_released:
  - id: released-2025
    from: "2025-01-01"                      # first day of the span, inclusive; left out = no lower bound
    before: "2026-01-01"                    # first day after the span, exclusive; left out = no upper bound
    leaves_out: Models released in 2025, at every provider
    reason: "Editorial choice of providers.dev: models released in 2025 are not listed."
    date: "2026-11-16"
```

The rule reads the release date the catalog publishes for the entry, after overrides, and nothing else: not the id,
not the name. A date given to the month (`2025-03`) counts as the first day of the month. An entry with no release
date, or with a placeholder date, is kept without an issue, and its date is published as it is. Release rules apply
after every family rule, to what is still in the catalog, so an entry is counted by one rule only. Each is one item
of `exclusions` in `/api/v1/meta`, like a family rule. A provider whose every entry a rule leaves out stays
published, with no entries. To add a rule, add an item under `exclude_released`; to drop one, delete its item.

A rule has no evidence: it says what providers.dev lists, not what a provider does. `/api/v1/meta` lists it once in
`exclusions` (`kind: rule`, its words, reason and date, and the number of entries it removed in this build), never
the entries one by one. An override that names an entry a rule leaves out stays valid and raises no issue; an
evaluation of such an entry is reported (**excluded-observation**). To add a rule, add an item under `exclude`.

### Add a provider or a model

Create `data/authored/providers/<id>.yaml`:

```yaml
id: devin
name: Devin
doc: https://docs.devin.ai
access: subscription          # api | subscription | unknown
access_basis: Reached with a Devin subscription. Devin serves other labs' models under its own model ids.
evidence:
  - { kind: measured, url: https://github.com/ngvoicu/groundtruth/blob/main/observed.json, date: "2026-11-12" }
models:
  - id: gpt-6-1-sol
    inherits: openai/gpt-6.1-sol      # optional: take the name, family and dates from this upstream entry
    fields:                           # optional: only values you have evidence for on THIS access
      limit: { output: 128000 }
    evidence:                         # on a subscription: evaluated there, or listed and priced (below)
      - { kind: measured, url: https://github.com/ngvoicu/groundtruth/blob/main/observed.json, date: "2026-11-13" }
```

`inherits` copies identity (name, description, family, type, dates, canonical model). Limits, cache behaviour and
capabilities are never copied from another access method: leave them out unless you have evidence for this one.
A subscription entry can also inherit the API list price (`cost`) of the entry it names. When it does so,
`providers_dev.inherited.fields` includes `cost`. If a service gives no model identity, leave `inherits` out.

The price rule applies to imported and added subscription entries. When an entry refers to an API price,
`cost` holds the API entry's cost and `providers_dev.pricing` has `billing: reference` and `reference_ref`.
The summary marks that price with `price_from`. The API entry is the priced API entry named by `inherits`,
or the lab's priced API entry for the canonical model. Without an API reference or a vendor price declaration,
billing is `not_applicable`, the pages say "In plan", and all-zero cost placeholders are omitted.

Models that exist only because they were evaluated do not need to be listed by hand: an evaluation on a route that
`data/authored/routes.yaml` maps to one of our providers creates the entry.

An entry added by hand to a subscription needs a basis, or the build fails (`entryBasis` in
`src/core/resolve/baseline.ts`): the model was evaluated there (an evaluation of that provider and id, or `measured`
evidence of its own), or the vendor's own model list (`listed.json`) names it and the vendor's own page prices it. The
price is a `pricing` declaration with `billing: per_use`, rules, and `documented` evidence on the site of the provider's
`doc`; the entry uses the vendor's rates. The inherited entry still identifies the model. An added entry's declared text
rates are also written to `cost` when they fit the models.dev cost shape. A priced model the vendor's list does
not name (any more) is left out with a warning. A model the vendor lists without a price has no entry. Devin's
priced models are in `data/authored/providers/devin.yaml`.

The third basis is Pi's catalog, opted into model by model (`piListedBasis`): a model whose own evidence is `listed` at
`https://pi.dev/api/models`, that names the API entry whose list price it refers to (`inherits`) and declares no price,
on a provider whose own evidence cites Pi's catalog too. Its rates are that API list price as a reference (billing
included); it takes nothing of the API entry's cache or limits. Its fields state only what Pi's catalog states for the
plan (input kinds, reasoning levels, endpoint); Pi's context window and output limit reach it as Pi's own statements
when Pi's part is laid, and its cache stays unknown until it is evaluated there. When Pi's part does not pair such an
entry (Pi stopped listing it), the build warns (`entry-not-listed`). The Google AI Ultra plan's models are in
`data/authored/providers/google-ai-ultra.yaml`.

**Devin's models page is a check, not a source** (the owner, 2026-11-30). The Devin prices published are the
hand-checked ones above, and only those; the page can never change a published price, name or rule. Every
`npm run build` (so every `Publish` run) reads `https://docs.devin.ai/desktop/models` right after `npm run data`
(`scripts/devin-check.ts`): the data its price table is drawn from, read as text with a reader that runs nothing
(`src/core/devin-page.ts`), and every note of the Self-serve tab that gives a price or a date. The table's own code is
read too, never run: its headings word for word with their unit ("Input (per 1M tokens)", ...), its cells, and the
rows it shows (its filter `isUserFacing` read as rules, its provider tabs as data: a model it hides is gone from the
page). It compares each Devin entry priced from the page with what the page states (`src/core/devin-check.ts`): the
list input, output, cache read and cache write amounts on every reasoning level (or the list price a dated note ends
on, read only from a plain "List pricing (...) applies afterward.", "Regular pricing (...) applies afterward." or
"Afterward, ... cost ..." sentence with no other word: no promotion, plan, trial or limit), the note's dated sentences
and the table's rates under it as the entry's evidence quotes them, the long-context rates on every level and their
footnote, the Fast rows (a known multiple of their level's row, one for every level the evidence quotes), the name,
and the rows the entry's evidence quotes; and it looks for models the page prices that providers.dev neither
publishes nor knows it leaves out. What it knows beyond the published data (the Fast
factor, the page's name of an entry published under another name, the models left out and why) is in
`data/authored/devin-page-check.yaml`. It says **matches**, **differences** (one line each:
`Kimi K2.7 input: page $1.05, providers.dev $0.95`, `new on the page: …`, `gone from the page: …`), or **unreadable**
(what the reader could not account for: a price in a `div`, an amount in a unit it does not know, a note's last price
called anything but a list price, a page that cannot be fetched). Anything it is not sure of is unreadable, never a
match. Each line is a warning in the build's log, a GitHub Actions warning, and a line of the "Devin page" section of
the run's job summary; nothing of it is on the site or in the API, nothing is stored, and it never fails the build or
holds back a deploy. A difference is fixed by hand, in the authored Devin data or in the check's file.

`data/authored/measurement-labels.yaml` gives each client of the measurement file its public name, which names the
tools that sent the requests (for example "Pi with pi-provimux, through Provimux"; their versions are on each
evaluation, `tools`), and its `kind`, required: `direct` (plain requests sent straight to the provider), `own-client`
(the vendor's own client) or `proxy` (requests through a proxy, plain or made by Pi with pi-provimux). The kind decides which measurement gives a safe value: on an API-key entry `direct` only; on a login
`own-client`, else `direct`, else `proxy` (`countingKind` in `src/core/safe.ts`). Where the measurements file states a
client's kind (in `client_kinds`, or as `kind` of the client's object in `clients`), that kind counts and the labels
file's is the fallback; the build warns where the two differ. A new client must be added here with its kind. The
file can also list words whose note parts are not published. Runs marked `lacks` in the measurement file are skipped.

### Evidence requirements

Every rule, added provider and added model needs at least one evidence item, or the build fails:

| Field | Meaning |
|---|---|
| `kind` | `documented` (the provider says so), `measured` (we ran it), `listed` (the provider's own model list reports it) |
| `url` | the page, or the raw result |
| `date` | the day we read or ran it (`YYYY-MM-DD`) |
| `note` | optional: the sentence quoted, or what was run |

Imported values never get a verification date. providers.dev evidence whose date is more than `stale_after_days` of
`/api/v1/meta` (90) days before today is shown as stale: a page compares a published date with today's date using
the published threshold, and that is the only thing a page works out.

### Access classification

`data/authored/access.yaml` decides `api`, `subscription` or `unknown` per provider: a provider named there wins,
then the first matching id pattern, then the default. Only providers named there, and the ones we add, count as
reviewed; the site marks the rest "by default" or "by name".

### Name the API model of a subscription entry

A subscription entry is counted at the API list price of the same model: `pricing.reference_ref` (`price_from` of the
summary), the maker's API entry its canonical model names (`labEntry` in `src/core/resolve/sources.ts`: the entry of
that very id, else the first by id whose canonical model it is), whose price the entry carries in its own price fields
as `billing: reference`. A client reads those fields and works nothing out.

- Where an entry has no canonical model, give it one with an override in `data/authored/overrides/<provider>.yaml`:
  `set: { canonical_id: <lab>/<model> }`, with the maker's page for the model as `documented` evidence (the MiniMax
  plans, Alibaba's Coding Plan). Never another or the nearest model. An entry providers.dev adds from measurements
  takes the base model any of its rows names.
- An entry whose provider documents its own price keeps it (`billing: per_use`, Devin): no reference.
- An entry with no priced API entry of its model has `billing: not_applicable`, and `api_twin_unknown_reason` says why.
  Where its canonical model names an API entry the catalog lacks, the build says so itself; where the model has no
  API or cannot be told (Tencent's Auto model), state it in `data/authored/no-reference.yaml` (`unknown`:
  `no_api_model`, `not_established` or `not_listed`, a reason and evidence).

`api_twin` and `counted_price` (API 1.18.0) are deprecated mirrors of the reference, laid by `src/core/reference.ts`
from the same choice. The build warns **reference-unmapped** for a subscription entry with no canonical model and no
statement, **no-reference-redundant** for a statement on an entry that has a reference, and **no-reference-orphan**
for one on an entry not in the catalog.

### Pair Pi's spelling with the catalog's

A Pi model reaches the entry with its own provider id and model id. Where Pi spells a provider or a model otherwise,
`data/authored/pi-aliases.yaml` pairs the two, and says nothing else:

```yaml
providers:
  fireworks:                       # Pi's provider id
    same_as: fireworks-ai          # the provider of the catalog it is
    reason: Both catalogs give the same base URL for the provider.
    evidence:
      - { kind: listed, url: https://pi.dev/api/models, date: "2026-11-20", note: '...' }
  openrouter:                      # a Pi provider id the catalog has itself: no same_as, only models
    checked: "2026-11-21"          # the day the model lines were checked against the report
    models:
      "vendor/model-v2": { same_as: "vendor/model-2" }   # Pi's model id: the entry's model id
```

A provider line with `same_as` needs a `reason` and `evidence`, and is written only where the two ids name the same
service: the same base URL in both catalogs, or the provider's own documentation or models.dev's own record showing
Pi's address. Equal model ids alone are not enough. A model line is written only where the two ids name the same model
at the same provider, the same deployment and price class; a `:batch` or `-batch` id is not the id without it. Equal
ids win over a line, unless `data/authored/pi-providers.yaml` states the provider (below): then the import pairs the
Pi provider with what that file states. Where two Pi models reach one entry, the one with the entry's own ids keeps it.
Nothing is matched by similarity. The file is checked like every authored file: a key it does not know, or a
`same_as` without its evidence, fails `npm run data`.

Matching is done before the catalog rules and the overrides leave entries out. `npm run data` writes
`data/published/pi-report.json` (beside the published data, never served): each Pi model is matched, left out (its
entry is left out, by which rule) or unmatched (with the reason, and `alike` and `same_host` as hints for this file).
A line that no longer fits is reported in `/api/v1/meta`: `pi-alias-orphan` (it names a provider, entry or Pi model
that is gone), `pi-provider-collides` (the catalog now has the Pi provider id itself), `pi-alias-conflict`,
`pi-alias-redundant` (the entry now has the Pi model's own id). None of them fails the build.

### Say which provider each of Pi's providers is

`/api/v1/pi-providers` (since API 1.11.0) lists every provider of Pi's catalog with the providers of this catalog it
is, for each way Pi signs in: `api_key` (an API key, or a sign-in Pi does not mark as a subscription) and `login` (a
sign-in Pi marks as a subscription). pi-cache-keeper reads it to find a Pi model's entries. It is built from
`data/authored/pi-providers.yaml`, which has a line for every provider of Pi's catalog:

```yaml
providers:
  fireworks: { api_key: import }   # the Pi import's own match: equal ids, else pi-aliases.yaml's same_as
  openai-codex:
    api_key: none                  # Pi offers no API key for it
    login: import
  minimax:
    api_key:                       # written here: several = one of them, not known which; [] = not on providers.dev
      providers: [minimax, minimax-coding-plan]
      reason: Either key MiniMax issues goes to the same base URL.
      evidence:
        - { kind: documented, url: https://platform.minimax.io/docs/guides/quickstart, date: "2026-11-29", note: '...' }
```

Write `import` only once the import's match is checked to be the same service (Pi's `zai` is Z.AI's coding endpoint,
not the API that has the id `zai` here). A written line needs a `reason` and `evidence`; a provider without a `login`
line has no subscription login in Pi (its provider file in Pi's `packages/ai/src/providers/` says which have one,
`isSubscription: true`).

The Pi import pairs each Pi provider through the same match, where a line states it (`blockPairs`,
`src/core/pi-providers.ts`): its models' Pi blocks go to the one provider its API key is (its login, where Pi has no
key). Of several, the one with Pi's id keeps them (minimax); of none, no entry has them (radius). One catalog provider
takes the blocks of one Pi provider: the one with its id, else the first by id, so the Qwen Token Plan Individual
editions, which are the Alibaba Token Plans, give none. A line of `import` leaves the pairing to the import's own rule.

When Pi adds a provider, nothing fails: `npm run data` publishes it as not matched yet (`reviewed: false`, the import's
own pairing, a reason that starts "Not matched yet"), `/api/v1/meta` lists the warning `pi-provider-unreviewed`, and
the `Publish` run writes a GitHub warning ("Pi providers not matched yet") and deploys as usual. Add a line for it.
The other issues: `pi-provider-orphan` (a line for a provider Pi no longer has), `pi-provider-unknown` (a line names a
provider this catalog does not have) and `pi-provider-unmatched` (`import` where the import matches nothing).

### State what a provider's model list holds

A listing (`/api/v1/listings`, since API 1.5.0) is the model list of one provider and access method: every model it
offers, evaluated or not. It is built in `src/core/listings.ts` from four sources, in this order: `listed` (the
vendor's own list as one signed-in account received it, from groundtruth's discovery file `listed.json`; another
plan's list may differ), `providers.dev` (this folder), `models.dev` (the
provider's imported models, those a catalog rule leaves out of the catalog included: a rule says what providers.dev
lists as entries, not what a provider offers) and `pi.dev`. Since API 1.6.0 its models are every model any of the four
lists for the provider, each once: a login reads only what its own subscription offers, so no list is taken as the
whole. Each model names the lists that have it (`listed_by`), and the listing gives each source's list with its date
and size (`lists`); `basis` is the highest-ranked source with a list. A model an override leaves out with evidence is
in no listing of its provider, whichever list names it. Each field of a model is from the first source
that states it, and the model names that source per field. One exception: where the model's entry has a measured
input window, neither the vendor's list nor Pi gives its `context_window` or `max_input` (Pi gives no `max_output`
either), so that no stated figure stands against the measurement; those fields are then the entry's (since API 1.6.1).
Nothing of a listing is written into an entry.

`data/authored/listings/<provider>.yaml` holds what providers.dev states, each statement with a reason and evidence:

```yaml
provider: devin
list:                     # optional: the provider's models, where no discovery lists them
  models: [swe-1-6, gemini-4-neon]
  reason: The vendor's model page lists these two.
  evidence:
    - { kind: documented, url: https://example.com/models, date: "2026-11-22" }
rules:                    # optional: fields of models, by id or for every model of the listing (all)
  - models: [gemini-4-neon]
    set: { max_output: 65536, reasoning: { budget_max: 32768 } }
    reason: The vendor's documentation states the output limit and the largest thinking budget.
    evidence:
      - { kind: documented, url: https://example.com/limits, date: "2026-11-22" }
```

A rule may also set `removed_on` (a day), where the provider's own page gives the day a model leaves its list; the
provider's page prints "Removed on" and the day under the model (since API 1.16.0). Once the model is gone from the
provider's page, take it out of the list instead.

`set` takes the fields of a listed model: `name`, `owner`, `released`, `context_window`, `max_input`, `max_output`,
`input_modalities`, `output_modalities`, `reasoning` (`supported`, `levels`, `budget_min`, `budget_max`,
`can_disable`, `dynamic`, `disable_with`), `web_search`, `aliases`, `variants`, `plans` (plan names only) and
`hidden`. A rule comes after the discovery and before models.dev; of two rules, the first that states a field gives it.
A statement without evidence, or a key the file does not know, fails `npm run data`. A rule for a model the listing
does not name raises `listing-rule-orphan`, and a file for a provider the catalog lacks `listing-provider-unknown`.
A model an override in `data/authored/overrides/` leaves out with evidence is left out of its provider's listing
whatever list names it (this folder's, models.dev's, Pi's or the vendor's own); where the vendor's own list names it,
`listing-excluded-listed` asks for the override to be checked again.
No value is copied from router-for-me's model files: each comes from the vendor's list or documentation, models.dev,
Pi or a measurement, and says which.

**Release dates.** An entry's `release_date` is models.dev's, or, for an entry providers.dev added, the one it inherits
from the entry it names; a listed model's `released` is the first of: a rule here, the entry's date, models.dev's
record. The vendor's list gives none (its release dates are never read). A date is the lab's release date of the
model, never the day a reseller or login started offering it, and it needs the lab's own source (announcement, release
notes, changelog, model card or documentation) quoted in the evidence. A model with an entry gets it by an override
(`set: { release_date: "2026-11-24" }` in `data/authored/overrides/<provider>.yaml`); a model with no entry by a rule
here (`set: { released: "2026-11-24" }`). Where the lab's sources disagree, or only press gives a date, no date is
stated; the file says why in a comment.

### Write an article

Articles are at `/articles/` (the owner's decision of 2026-12-02: providers.dev is promoted through articles on the
website, nowhere else). To add one, create `src/pages/reference-content/articles/<slug>.astro`: the file's name is the
article's address, `/articles/<slug>/`, lower-case words joined by hyphens. Wrap the text in `<Article>`
(`src/layouts/Article.astro`) with a `title`, a `description` (one or two sentences, for the list, the feed and a
search result), a `lead` (the standfirst under the title) and `draft` while it is being written. Write the text as
HTML between the tags, with the components of `src/components/articles/` for a number and its proof, tables, figures,
bars and a day's timeline: `article-components.astro`, beside your file, is a draft that uses each of them once.
Pictures go in `public/articles/<slug>/`. A draft is never deployed: to see one, run `npm run build:drafts` (or
`npm run dev`, which runs it and starts Wrangler) and open `/articles/<slug>/` on your own computer; the page of the
components is then at `/articles/article-components/`. To publish, take `draft` away and set
`published="YYYY-MM-DD"`: the article is then listed on `/articles/` and in the feed, the sitemap and `llms.txt`, and
the push to `main` puts it live. After that, a change of its text sets `updated` and adds a line to `changes`.

**A draft is never deployed** (the decision of 2026-12-02). `npm run build`, which `Publish` and `Check` run, puts
nothing of a draft into `dist/`: no page, no markdown, no record, and no file of `public/articles/<slug>/`, so its
address and its pictures answer 404 on the live site until it is published. Every build keeps the drafts' compiled
records in `.drafts/articles/` (not in git, not in `dist/`), where the tests read them. `npm run build:drafts` is the
same build with `ARTICLE_DRAFTS=1`: it puts the drafts in, each at its address, marked "Draft", and in no list, feed or
sitemap. Such a build is for the computer it was made on: `npm run deploy` stops where `dist/` holds a draft
(`scripts/no-drafts.ts`), and the next `npm run build` takes them out again (`scripts/lib/article-drafts.ts`).

```astro
---
import Article from "../../../layouts/Article.astro";
import Ev from "../../../components/articles/Ev.astro";
---
<Article draft title="How long a prompt cache really lasts" description="…" lead="…">
  <p>
    The day cost <Ev href="https://github.com/…/live-tests.md#a-measured-working-day" kind="measured"
    source="pi-cache-keeper, a measured working day" date="2026-12-02">$7.39</Ev>.
  </p>
  <h2>What was measured</h2>
  …
</Article>
```

| Prop of `<Article>` | What it is |
|---|---|
| `title`, `description`, `lead` | required. No two articles share a title |
| `draft` | not deployed: built only by `npm run build:drafts` and `npm run dev`, on your own computer, at its address and nowhere else (not listed, not in the feed, the sitemap or `llms.txt`) |
| `published` | the day it was published, `YYYY-MM-DD`; required once it is no draft |
| `updated` | the day its text last changed after that |
| `changes` | what changed since publication, `[{ date, text }]`; the page lists them under the text |

| Component | For |
|---|---|
| `<Ev href kind source date>` | a number with its proof: the number is the link. `kind` is `entry` (a page of providers.dev; the default), `measured` (a measurement, its raw result or its write-up) or `documented` (the provider's own page). The first link to an address names the place (`source`) and the day it was read (`date`); later links to it need neither. `backs` replaces the link's words in the list of evidence. A link of several words wraps like the text around it |
| `<KeyFigures>`, `<KeyFigure label>` | the answer in two to four numbers, at the top; each number an `<Ev>`. Keep a number short: in a narrow card one of several words takes a second line |
| `<Table caption id wide stack>` | a table with its caption over it; between the tags its `<thead>` and `<tbody>`, a cell of numbers with `class="num"`. `stack` sets each row as a block on a phone (every cell then needs `data-label`) |
| `<Figure caption id wide scroll src srcDark alt width height>` | a picture, or anything drawn between the tags, with its caption under it. A picture is `src` with its `width` and `height` in pixels (the build refuses one without them: the page would jump when it arrives), its words in `alt`, and `srcDark` where it is drawn again for the dark theme, at the same size. It is as wide as the text column, or with `wide` as wide as a table may be |
| `<Bars head items caption>` | a few amounts side by side, each a row with a bar |
| `<Picker label choices chosen>`, `<Picked text picked>` | one choice the reader makes for the whole article (a size of chat, say), and the texts that follow it: a `<Picked>` text, or a `<Bars>` item with `picked`, shows its text for the value picked. The picker shows only where its script runs (`src/client/picker.ts`); without it, in the markdown version and in the feed, the article reads as written. One per article, in the slot `controls` of the `<Bars>` it changes first |
| `<Timeline series rows>` | a day as a ledger: one row per stretch of work and per break, with what each setup had spent by its end (the comment at the top of `Timeline.astro` says what a row takes) |
| `<Quote href source date>` | a page's own words, with the page and the day it was read |
| `<Note title>` | a remark beside the argument |
| `<Fold summary>` | a detail most readers can do without (a calculation, a config, the names of fields), folded behind the one line `summary`. No heading inside it |
| `<Ref to="id" />` | a figure or a table by its `id`, written with its number ("Figure 2") |

A caption that holds a link is the slot `caption` (`<Fragment slot="caption">…</Fragment>`) in place of the prop.

What the layout does itself (`finishArticle`, `src/core/articles.ts`), so that a writer does not keep it in step by
hand: every `h2` and `h3` gets an id, and the `h2`s are the contents, beside the text on a wide screen and folded
under the head on a narrow one; figures and tables are numbered in order; the reading time is counted; and every place
the evidence links lead to is listed at the end, "The evidence", with its kind, the day it was read and the numbers
that rest on it. The build stops, naming the article, where an evidence link has no kind, where no link to an address
names the place or the day it was read, where two links to one address are of two kinds, where a `<Ref>` names
nothing, and where two headings would have one id.

What an article may say: measured, published facts, in plain words, with no marketing, as everywhere on the site. Each
number that states a fact is an `<Ev>`. An article is authored text: it reads no dataset, its numbers are typed by its
writer, and it is not in the API (below, [How the site is built](#how-the-site-is-built)). A number that an entry's
page states is linked to that page, and stands in the article as it was on the day it was read.

### Change the mark and the icons

The mark's only source is `src/core/brand.ts`; the header and footer draw it through `src/components/Mark.astro`.
After changing it, run `npm run icons`, which writes `public/favicon.svg`, `favicon.ico` and `apple-touch-icon.png`,
and commit them. `public/og.png`, the link preview, is a 1200 x 630 screenshot of the card `npm run og-card` writes
into `dist/` (the steps are at the top of `scripts/og-card.ts`); make it again when the mark or the tagline changes.

## Syncing

- **By hand:** `npm run sync` (add `-- --force` to download again even if nothing changed), then `npm run build`.
  `npm run sync -- --only=pi` imports Pi's catalog alone and leaves models.dev and the measurements as they are.
- **Scheduled:** `.github/workflows/publish.yml` ("Publish", on) runs five times a day, at 00:07, 04:17, 10:43, 16:29
  and 22:51 UTC, on every push to `main`, and from the Actions tab, on GitHub only. GitHub can delay a scheduled run by
  many hours or drop it (some days in November 2026 had none, and those that ran started 8 to 12 hours late), so four
  slots at uneven minutes make a lost slot cost hours, not a day. The fifth, 00:07, is for the dated prices: every
  dated change in the data is at 00:00 UTC, and the day's first run, which deploys anyway, puts the new price in the
  headline minutes after (a client reading `/api/v1/readings/{provider}` already holds it as a period). It imports, builds, tests, commits the snapshot if
  the data changed, and deploys to `https://providers.dev`. A push to `main` builds, tests and deploys what is in the
  repository, without an import. A run whose import finds nothing new commits nothing, and a scheduled one does not
  deploy either when the live Worker version was built from the same commit (each deploy names it in its message,
  `commit <sha>`) and the same dataset, and the live `/api/v1/meta` reports no failed import and a `generated_at` of
  the same UTC day (`scripts/lib/deploy-gate.ts`; its log says why). The first scheduled run of a day therefore
  deploys: a built page marks evidence stale by the day it was built. Only
  one run is active at a time; each checks out `main` as it is when it starts, and a snapshot that meets a newer commit
  is put on top of it before the push. The snapshot is committed on GitHub, so a clone pulls from GitHub before any
  work.
- **The copy on the owner's Forgejo server:** it follows GitHub by itself. `.forgejo/workflows/follow-github.yml`
  ("Follow GitHub") runs there every hour, at minute 03 (UTC), and by hand. It fetches `main` from GitHub and
  brings the server's `main` to it: a fast-forward when it can be one; when GitHub's `main` is not a descendant of the
  server's (the server got a commit GitHub lacks), the run first keeps the server's `main` as
  `refs/nas-backup/main-<UTC time>`, then sets it to GitHub's, in one atomic push, so no commit is lost there. It
  never merges and only reads GitHub. GitHub reads only `.github/workflows/`, so it never runs this file; Forgejo reads
  only `.forgejo/workflows/` once that folder exists, so the server runs neither `Publish` nor `Check`. Work is pushed
  to GitHub only; nobody has to push it to the server (doing so does no harm). The copy has followed when the two heads are equal
  (`git ls-remote` on both remotes, `refs/heads/main`).

`npm run sync` imports five sources, one after the other, each on its own: models.dev into `data/upstream/`, the
measurements file into `data/sources/`, groundtruth's discovery file and its working-day benchmark file into `data/sources/`, and
[pi's model catalog](https://pi.dev/api/models) (MIT) into `data/pi/`. models.dev is the reference; Pi's catalog is a
second, extra source beside it. A failure of one source never touches another source's snapshot.

The discovery file (`LISTED_URL` in `scripts/lib/sync.ts`) is groundtruth's `listed.json`, at the root of its
repository beside `observed.json`: what each login's vendor listed, read daily through the owner's Provimux, for the
listings (`/api/v1/listings`). Its structure is `ListedFile` in `src/core/schema.ts` (schema 1; strict, so that no
account, email, token or file name can get in). Only what the site reads of it is stored, as `data/sources/listed.json` with
`listed.meta.json` beside it (`storedListed` in `src/core/listings.ts`): per provider its date and client, per model
its id and the kept values; every other field is left out, so the committed copy holds no text of the file. The
digest and the ETag are the fetched file's, and an ETag is sent. A missing file (404) is "no discovery yet": nothing changes, a copy
held before included, and `data/sync-status.json` records `listed: { status: "absent" }`. A file that is not JSON,
does not fit the structure, or answers another error keeps the last good copy: the part is recorded as `failed` with
the reason, the `Publish` run warns, and the build lists a `listed-sync-failed` warning in `/api/v1/meta`. Like Pi's
part, it never changes `last_attempt_ok`.

What the file may hold, for whoever writes it (groundtruth's G1): per provider id of the catalog, `date`, `client`
and `models`; per model `id` and the fields the vendor's list stated, and nothing else. **A field the vendor did not
state is left out, never written as `null`**: `null` is refused, and with it the whole file. A key the structure does
not know refuses the file too.

Only values that cannot carry text are taken from it (`takeListed` in `src/core/listings.ts`): the model id, which must
match a strict model-id pattern (lower-case, at most 64 characters, no file name, nothing shaped like a credential) or
the file is refused; the numbers (`context_window`, `max_input`, `max_output`, the budgets); the booleans
(`reasoning.supported`, `can_disable`, `dynamic`, `web_search`, `hidden`); reasoning levels, modalities and plan names
from fixed lists in the code (`LISTED_LEVELS`, `LISTED_MODALITIES`, `LISTED_PLANS`: `free`, `go`, `plus`, `pro`,
`team`, `business`, `enterprise`, `edu`, `education`, `max`), anything else in those lists dropped from the row, not
refusing the file. `name`, `owner`, `released`, `aliases`, `variants`, `description`, `reasoning.disable_with` and the
file's `repository` are accepted and never read: a listed model's name comes from its entry or models.dev, else it is
its id, and the evidence link of a listed listing is the constant `LISTED_PAGE`.

A refused file is recorded with a fixed reason (`listed.json: refused by its schema`, `listed.json: not JSON`,
`listed.json: answered HTTP 500`, `listed.json: lists no model`, ...), never the parser's text: no key and no value of
the file reaches `data/sync-status.json` or `/api/v1/meta`. A file with no provider or no model is refused, on a first
sync too; one that lost more than 40 % of the providers or of the models of the last good copy is refused. A stored
copy that does not read never blocks a valid replacement: it counts as no copy.

The benchmark file (`WORKDAY_URL` in `src/core/workday.ts`) is groundtruth's `workday.json`, at the root of its
repository beside `observed.json`: the working-day benchmark as groundtruth's `scripts/build_workday.py` builds it from
its scenarios and runs (its `docs/benchmark/working-day.md` is the method). Its structure is `WorkdayFile` in
`src/core/workday.ts`, a strict mirror of groundtruth's `docs/benchmark/schema/workday.schema.json` (and the run's and
the scenario's schemas it names); `tests/workday.test.ts` holds the two together against copies of the three schema
files in `tests/fixtures/workday-schema/`, which are copied again from groundtruth when its schemas change. It is kept
whole, as it came, as `data/sources/workday.json` with `workday.meta.json` beside it, and an ETag is sent. A missing
file (404) is "no run published yet": nothing changes, and `data/sync-status.json` records `workday: { status:
"absent" }`. A file over 8 MB, not JSON, refused by the structure, naming a run or a scenario it does not hold or one
twice, or one that lost a run or a scenario of the last good copy (a run is never taken back: a second run is a new
run, and both stay) keeps the last good copy: the part is recorded as `failed` with a fixed reason (`workday.json:
lost a run of the last good copy`, ...), the `Publish` run warns, and the build lists a `workday-sync-failed` warning
in `/api/v1/meta`. It never changes `last_attempt_ok`. The build writes the benchmark into three kinds of file under
`/data/benchmarks/working-day` (the benchmark, each run, each scenario), written also with no file, every list empty,
and the API passes them through (`/api/v1/benchmarks/working-day`, since API 1.23.0). A plan's quota is never published
(the owner, 2026-12-02): the file and the API have no field for a plan's meter, not even `null`, and a file that
carried one would be refused by the structure. Nor by any other name, in a client's settings either, which are open
objects: a key that names a quota, an allowance, a rate limit, a utilization or a used share, or a weekly or 5-hour
window's figure refuses the file (`QUOTA_KEY`, the rule of groundtruth's validator). Nor in a provider's words: a
field that says why something failed or did not run holds a failure's category and HTTP status, or the runner's own
sentence (`FAILURE`, `ARM_REASON`, `STEP_REASON`, groundtruth's patterns character for character), never a refusal's
text, which can carry a quota.

The benchmark's pages (`src/core/workday-view.ts`) are views of those three paths and work nothing out: a total, a
percentage, a verdict's word, `latest`, `holds` are each a field of the answer. `/benchmarks/working-day/` lists the
newest run that counts per model and route, the standing differences, the margin and every run, grouped by scenario
major (runs are compared only inside one); `/benchmarks/working-day/runs/{run}/` is one run (each setup's total, the
day as a chart and as a table, the breaks, every miss, recall with every answer, the three checks of "through
Provimux", what did not run, the caveats, the setups, the prices and the raw data);
`/benchmarks/working-day/methodology/` is the reference document `working-day`
(`src/pages/reference-content/docs/working-day.astro`, in the API at `/api/v1/docs/working-day`) with the margin in
force and each scenario set into its two slots (`<div data-workday="margin">`, `"scenarios"`) from the API. With no
benchmark file the index and the methodology are still built and say that no run is published; a run's page exists
once its row is in the API's index. Nothing of the site names the pages until the benchmark's reliability proof is
green (the owner: nothing is promoted before the proof): they are built and answer at their addresses, and are in no
menu, not on the home page, in no sitemap and not in `llms.txt`, and no search engine is to index them: each page
has the robots meta `noindex`, and every file under `/benchmarks/` (the pages and their markdown twins) is served
with `X-Robots-Tag: noindex`. One switch holds the sitemaps, `llms.txt` and the `noindex`, `WORKDAY_LISTED` in
`src/core/crawl.ts` (now `false`): the build, the pages and `llms.txt` read it, and the task that links the pages
turns it on, which takes all three away at once. A setup (an arm) keeps one colour in every run: its place among its scenario's own
arms (`--wd-2` to `--wd-5` in `src/styles/global.css`, the first a grey); a dashed line is a setup through Provimux
or a settings variant, and amber is kept for a cold cache and a failed check, always beside the word.
`tests/workday-pages.test.ts` builds them on run 1 and on a publication with no file, listed and not listed.

What the sync checks before it replaces the snapshot: the answer is JSON in the expected v2 structure; every
provider and model id matches its key; the import is not empty and has not lost more than 40% of its providers or
entries since the last one. It sends the stored ETag, so an unchanged upstream costs one small request; an ETag
stored for another address is not sent, so the first import after a change of address is a full one.
The models of each provider are written sorted by id, so models.dev sending them in another order is not a change
in `data/upstream/`; everything else (the keys inside a model, every array) keeps the order models.dev sends.
Alongside each snapshot, `npm run sync` atomically writes `changed.json`: the per-provider and per-entry day that
models.dev or Pi last changed that source record. It keeps removed records so an unchanged reappearance retains its
history. `node scripts/backfill-changed.ts --write` reconstructs both ledgers from committed snapshot history; use
`node scripts/backfill-changed.ts --check` to validate the current ledgers without reading Git history.

If any check fails or models.dev is down, `data/upstream/` is left exactly as it was, the command exits with an
error, and the next build publishes the last good snapshot with a note that the last sync failed. A lock file
(`data/.sync.lock`) stops two syncs on one machine from running at once.

Pi's catalog (`PI_URL` in `src/core/schema.ts`; Pi's part of the sync is `scripts/lib/pi-sync.ts`) is checked the
same way: JSON in the expected structure (`PiFeed` in `src/core/pi.ts`), every provider key a valid provider id,
every model's `id` its key and its `provider` its provider key, no model id the build cannot hold (`__proto__`), at
least 10 providers and 300 models, and no more than 40% of either lost since the last import. The request and the
whole body must be done within 60 seconds, and the body is read from its stream and refused as soon as it passes
16 MB (the feed is about 1 MB), without reading the rest. It sends the stored ETag too, and an equal body counts as
unchanged. The new snapshot is swapped in as the very last step of the import, so a feed that fails a check never
replaces it. `data/pi/` holds `meta.json` (the
address, the times, the ETag, `Last-Modified` and Pi's catalog revision as sent, the digest of the body and the
counts) and one file per provider key, its models sorted by id, each model exactly as the feed gives it.

The two kinds of failure are told apart:

- **Only the Pi import fails** (Pi down, not JSON, another structure, a key and an id that disagree, too small, 40%
  lost, too slow, too large, or any fault in Pi's own code): `data/pi/` is left as it was, `meta.json` included, or,
  where Pi's code failed after it had stored a good snapshot, as a healthy run leaves it; it is always a snapshot the
  build can use. models.dev and the measurements are imported as usual; the command prints why and exits 0. `data/sync-status.json` records it under its own `pi` key
  (`status: "failed"` and the error) and keeps `last_attempt_ok: true` with no `last_error`. The `Publish` run stays
  green, with a warning on the run, and builds and deploys with the last good Pi snapshot.
- **models.dev or the measurements fail**: as described above, whatever Pi did. `data/upstream/` stays as it was,
  `last_attempt_ok` is `false`, the command exits with an error and the `Publish` run is marked failed. A good Pi
  import in the same run is still kept.

`last_attempt_at`, `last_attempt_ok` and `last_error` in `data/sync-status.json` speak of models.dev and the
measurements only; the `pi` key has its own time, status and error. The file is written twice in a run: once before
the Pi part, with the five fields of models.dev and the measurements and a `pi` record that says
`The pi part did not finish.`, and once after it, with the Pi part's outcome. So models.dev's result never waits on
Pi, and a run that dies inside the Pi part leaves a record of an attempt that did not finish, never the previous
attempt's success. `--only=pi` keeps the five fields as they were (a file that does not parse counts as having none),
writes the `pi` key, exits with an error if the Pi import failed, and exists so that a Pi snapshot can be taken
without moving `data/upstream/`.

Pi's part runs behind a fence (`scripts/lib/pi-fence.ts`, design section k): in the sync and in the build, Pi's
code is called in one guarded place each, and what it returns is taken only as plain data that fits the contract.
The dataset is complete without Pi before any of Pi's code runs; then what Pi states of the safe values is read from
the checked blocks by the reference's own code (`piStatements`), through the same guard, and laid over the entries
(`layPi`). No value that a measurement, providers.dev or models.dev states is different with or without Pi's data:
`npm run compare:published -- <without> <with>` checks it, taking Pi's items off with `withoutPi`.
Nothing on Pi's side can stop the models.dev import, the build or the deploy, within three limits: a Pi part that
is well-formed, agrees with itself and is wrong is published as Pi's part (it shows in `pi.counts` of
`/api/v1/meta` and in the line the build prints, and where it gives no entry a Pi block at all, the build says so
with a warning), and can then publish a wrong number as a safe value where no other source states one, marked
`pi.dev` in the API, or a wrong warning wherever Pi is listed; a computation that never ends is bounded only by the import's
deadline and size cap; and a broken commit of Pi's code is caught by the push that brings it, whose run fails. Two
warnings say when Pi's side went wrong:

- **The Pi import failed** (the `Import` step's output `pi=failed`): the run stays green with the warning
  "The pi import failed", and the site is built with the last good Pi snapshot.
- **Pi data missing from the build** (the build step's output `pi=turned_away` or `pi=published_without_blocks`):
  - `turned_away`: the stored Pi snapshot cannot be used, what Pi's code gave does not fit the contract or does not
    agree with itself, or the `pi` record of `data/sync-status.json` does not fit. The dataset is built and deployed
    without that part, and `/api/v1/meta` lists the reason under `issues` (`pi-snapshot-unreadable`, one per part
    left out).
  - `published_without_blocks`: Pi's data is usable and fits, and no entry has a Pi block. When a usable Pi
    snapshot gives no block at all, the build says so: `/api/v1/meta` lists a `pi-no-blocks` warning with the
    snapshot's number of models and how many were left out and unmatched, and the build prints it. The data is
    published as Pi's code gave it: nothing is turned away or repaired.

  Either way the run carries the warning "pi data missing from the build", and the safe values only Pi states are
  published as unknown. Without a folder `data/pi/` at all, the
  dataset simply has no Pi data, with no warning about the data; a record of the last Pi import in
  `data/sync-status.json` that cannot be used still gives its own warning, folder or not.

On GitHub the import step writes its outcome per source (`upstream`, `measurements`, `pi`) and `pi_revision7`, the
first seven characters of the stored Pi snapshot's revision, to the step's outputs; the build step writes `pi`
(`published`, `published_without_blocks`, `none` or `turned_away`). The warning steps read them, and a snapshot
commit names what changed (`sync: models.dev <commit>`, `sync: pi <revision>`, both, or `sync: measurements`)
without reading any file of Pi's.

The import is not made tolerant of a change in models.dev's structure: that is the owner's decision. When models.dev
changes the type of a field the site reads, the import fails on purpose: the site goes on serving the last good
snapshot, `/api/v1/meta` says the last sync failed, and the `Publish` run is marked failed on GitHub. Someone then
adapts the site to the new type, as was done on 2026-11-17 for `capabilities.tools.updates` (commit `1e5d380`).

The sync reads the experimental v2 endpoint, asking for one provider that models.dev leaves out by default
(`https://models.dev/experimental/v2.0/api.json?include=openai-codex`; the address is `UPSTREAM_URL` in
`scripts/lib/sync.ts`, and `upstream.source` of `/api/v1/meta` shows it). If that endpoint goes away, the sync fails
loudly; it does not fall back to the v1 file, which has no cache details.

Why `include=openai-codex`: since models.dev commit `f648ddb` (2026-11-17, "require explicit inclusion of
openai-codex"), its README says "`openai-codex` is hidden unless explicitly included", because "Its backend needs
client-managed ChatGPT OAuth. Clients must opt in only when they support that setup." providers.dev lists the
provider as what it is, a subscription login (`data/authored/access.yaml`), so it opts in. If models.dev withdraws
the provider altogether, the import drops it, its entries leave the site, and `/api/v1/meta` lists the warning
`unmapped-route` for `codex-subscription` (its measurements have no provider to land on).

## API

Read-only, no key, CORS open. Full reference with every filter: `/docs/api/` on the site, and
`/api/v1/openapi.json`.

The API is strict about its query: a parameter it does not know, or a value it cannot read, is a 400
(`invalid_parameters`), naming the parameter. The site's pages read no query: each is a file, the same at every
address that differs only in its query (`utm_source`, `fbclid`, a filter), and its canonical address has none. On the
home page, the script shows the view a filter in the address names, from the API (`src/client/explorer.ts`).

Four resources, with the same names on the website: **providers**, **entries** (a model at a provider and access
method), **models** (canonical: a model as its lab names it) and **evaluations**. Every collection answers
`{ meta, total, limit, offset, next_offset, data }`; every single object `{ meta, data }`.

| Request | Returns |
|---|---|
| `GET /api/v1/entries?…` | entry summaries: search, filters, sorting, pages of up to 200 |
| `GET /api/v1/entries/{provider}/{model}` | one entry in full (the model id is the rest of the path, slashes and all) |
| `GET /api/v1/providers` | providers |
| `GET /api/v1/providers/{id}` | one provider with the summaries of its entries; `?view=full` adds the entries in full |
| `GET /api/v1/models` | canonical models |
| `GET /api/v1/models/{lab}/{model}` | one canonical model with every entry that serves it |
| `GET /api/v1/evaluations/cache` | every cache evaluation, with the entry it was made on |
| `GET /api/v1/evaluations/limits` | every limit evaluation, with the entry it was made on |
| `GET /api/v1/listings` | listings: every model a provider offers, evaluated or not; `?view=full` adds the models, at most 40 listings a page (since 1.5.1), `?provider=` and `?basis=` filter (since 1.5.0) |
| `GET /api/v1/listings/{provider}` | one listing with its models (since 1.5.0) |
| `GET /api/v1/readings/{provider}` | every model of a provider as a client reads it, each entry and each listed model with no entry, every value chosen at build: what Pi calls it, the limits and where they are from, the cache lifetimes, the price period by period and row by row (since 1.25.0) |
| `GET /api/v1/pi-providers` | every provider of Pi's catalog, with the providers.dev providers it is with an API key and with a login (since 1.11.0) |
| `GET /api/v1/benchmarks/working-day` | the working-day benchmark: the margin per scenario major, the scenarios in short, one row per run, the standing differences; every list empty while no run is published (since 1.23.0) |
| `GET /api/v1/benchmarks/working-day/runs/{run}` | one run of the benchmark, its record whole (since 1.23.0) |
| `GET /api/v1/benchmarks/working-day/scenarios/{version}` | one scenario of the benchmark, whole: every message, break, recall question and key (since 1.23.0) |
| `GET /api/v1/facets` | the catalog's filter options and their counts |
| `GET /api/v1/corrections` | providers.dev's corrections, grouped by identical change and evidence |
| `GET /api/v1/docs/{document}` | the methodology, licensing, contributing and support text the site shows, and the methodology of the working-day benchmark (`methodology`, `licensing`, `contributing`, `support`, `working-day`) |
| `GET /api/v1/catalog` | the complete merged catalog, `{ meta, data }` with `data` keyed by provider id |
| `GET /api/v1/meta` | dataset version, counts, freshness, the stale threshold (`stale_after_days`), upstream commit, sync status, Pi's catalog (`pi`), the listings and the discovery file (`listings`), open issues |
| `GET /api/v1/openapi.json` | the OpenAPI 3.1 document |
| `GET /api.json` | the merged catalog keyed by provider id, in the models.dev v2 structure, no envelope |

```
curl 'https://providers.dev/api/v1/entries?access=subscription&min_input_window=400000&sort=input_window&order=desc'
curl 'https://providers.dev/api/v1/entries?disagree=true&provider=openrouter'
curl 'https://providers.dev/api/v1/entries?lifetime_basis=measured&sort=cache_long&order=desc'
curl https://providers.dev/api/v1/entries/openrouter/anthropic/claude-opus-5.5
etag=$(curl -sI https://providers.dev/api/v1/catalog | tr -d '\r' | awk 'tolower($1) == "etag:" { print $2 }')
curl -s -o /dev/null -w '%{http_code}\n' -H "If-None-Match: $etag" https://providers.dev/api/v1/catalog   # 304 until the data changes
```

```ts
const base = "https://providers.dev/api/v1";
const page = await (await fetch(`${base}/entries?q=opus&cache=yes&limit=200`)).json();
for (const entry of page.data) console.log(entry.ref, entry.safe.input_window.value, entry.safe.input_window.at_least, entry.safe.max_output.value, entry.safe.cache_short.value, entry.safe.differing);

const { data } = await (await fetch(`${base}/entries/openrouter/anthropic/claude-opus-5.5`)).json();
console.log(data.entry.limit, data.entry.providers_dev.limits.input_window, data.entry.providers_dev.cache.retention, data.entry.providers_dev.cache.evaluations);
```

### One contract

One structure: everything providers.dev publishes of its own (a summary, a `providers_dev` record, an evaluation, a
correction, evidence, `/api/v1/meta`) has the same keys on every object of its kind. A value that is not known is
`null`, a list with nothing in it is `[]`, and no key is ever left out, whatever the query parameters. The contract
has no optional field for these objects, and a test fails when two objects of a kind differ in their keys. Only the
fields imported from models.dev (`limit`, `cost`, `capabilities` and the like) keep its shape, where a field can be
absent.

`src/core/contract.ts` defines the shape of everything the API returns. The OpenAPI document and the field tables of
`/docs/api/` are generated from it, and the tests check every published object against it (all entries, all
providers, every list). Every page is made by the build from serialized API responses, through the same HTTP handler
used by external callers (`renderPage` over `handleApi`). The page layer has no index, catalog or filesystem access.
Filtering and aggregation belong to the API; the website formats its response. The home page sends searches to
`/api/v1/entries` instead of downloading the entire index. The lists of providers and models, and the evidence page,
hold every row.

The structure of `/api/v1` is locked: it only grows. `structure/api-v1.json` records it, as read from the OpenAPI
document the code generates: the paths and methods; each parameter (where it is, whether it is required, its type,
its allowed values); each response and its schema; each component schema (its properties, their types, which are
required, which may be null, enum values, array items). Descriptions, examples and the guide are not part of it.
`tests/api-structure.test.ts` fails when the structure of the API is not exactly the record. After a change of
structure made on purpose, run `npm run structure:update` and commit the record with the change. The record may only
grow from `structure/api-v1-1.0.0.json`, the structure of 1.0.0, which is never edited: a new path, optional
parameter, allowed value, property, component or enum value passes; a path, parameter, property, component or value
removed or renamed, a changed type, a property that may become absent or null, or a new required parameter fails,
and belongs in `/api/v2`. Once the record has grown beyond 1.0.0, the version (`info.version` in
`src/core/openapi.ts`) must be above it: a release that adds something takes a minor step. The version restarted at
1.0.0 with the first public release; the numbers before it were never public. 1.1.0 (2026-11-17) added the input window
range of a model: `input_window_min`, `input_window_max`, `input_window_unknown_count` and `input_window_reference`,
and the component `ModelInputWindowEnd`. 1.2.0 added Pi's catalog: `providers_dev.pi` on every entry (the
block, or `null` where Pi does not list it), `pi` on every entry summary, `pi` in `/api/v1/meta` with the keys `pi` and
`pi_notice` of its `license`, and the components `PiBlock`, `PiCost`, `PiCostTier`, `PiDifference` and `PiSummary`.
1.3.0 added `values` to the Pi block, and the component `PiValue`: for each of the nine values Pi's catalog can
state of an entry (its two limits, four prices, tiers and two cache lifetimes), Pi's value and its standing beside
the entry's own (`agrees`, `differs`, `only`, `not_compared`, `silent`). A value only Pi states is there and in no
field of the entry. With it, `differences` lists no price and no tiers on a subscription entry
(`design/pi-merged.md`).
1.4.0 added `safe` to every entry (`providers_dev.safe`) and every summary: for the input window, the maximum
output, the short and the long cache lifetime and the price, the safe value, the source it is from (`measured`,
`providers.dev`, `models.dev`, `pi.dev`, in that order: the first that states a value gives it), whether the sources
agree, and what each source states, with its date. It added the components `SafeValues`, `SafeValue`, `SourceValue`,
`SafePrice`, `PriceStatement` and `PriceTier`, the value `pi.dev` of `source` in the input window and lifetime
records, the value `listed` of the kind of a price's evidence, the sort key `input_window` and the parameters
`min_input_window` and `disagree`, and `client_kind` and `chosen` on evaluations and measured items. With it the rule
of the safe value changed: `input_window.tokens` and `cache_lifetime.*.safe_s` are the measured value wherever
providers.dev measured one, where before they were the documented value unless a measurement clearly contradicted it.
The measurement that counts is the most direct one: on an API-key entry requests sent straight to the provider, on a
login the vendor's own client, where there is none requests sent straight to the provider, and where there are none
either a proxy; the `measured_*` keys and `measured_s` follow it. `pricing` is the price of one source, whole; a
subscription entry with no API entry to refer to has no price (`pricing` not applicable, the safe price unknown).
`max_output` of a summary is the safe maximum output, where it was `limit.output` as published: `null` where no
source states one (a limit of 0 states nothing), and possibly pi.dev's figure. `documented_status` says whether the
measurement contradicts the documented value and no longer which of the two is the safe value
(`design/sources-side-by-side.md`). On the dataset of 2026-11-22 that changed, of the summaries, `max_output` on 462
entries (`null` on 457 whose `limit.output` is 0, pi.dev's figure on 5); of the canonical models, `max_output_min` or
`max_output_max` on 161 of 476 (the minimum on 161, the maximum on 157) and `input_window_unknown_count` on 3
(`openai/gpt-6.2-astra`, `openai/gpt-6.2-sol`, `xai/grok-voice-3.0`); and the price of the 3 subscription entries
without an API entry to refer to (`github-copilot/mai-code-1.1-flash`, `mai-code-2`, `mai-code-2-flash`).
1.5.0 added the listings: the paths `/api/v1/listings` (with `provider`, `basis`, `view`, `limit` and `offset`) and
`/api/v1/listings/{provider}`, `listings` in `/api/v1/meta`, the error code `listing_not_found`, and the components
`Listing`, `ListingModel`, `ListingReasoning`, `ListingSources` and `ListingReasoningSources`: every model a provider
and access method offers, evaluated or not, from the vendor's own list, providers.dev, models.dev or Pi, each field
with its source.
1.5.1 changed no structure: it fixed a range that never worked. A page of `/api/v1/listings?view=full` holds at most
40 listings, and 40 when `limit` is not given; a larger `limit` returns 400 (`invalid_parameters`), as a limit above
200 does on every list. In 1.5.0 the range was 1 to 200 with a default of 50, and a page of more than 48 listings in
full failed with 500 on Cloudflare (each listing in full is a file, each file read is a subrequest, and Cloudflare
allows a Worker 50 in one request; `tests/work.test.ts` holds every route under it). `view=summary` keeps 1 to 200,
default 50. The OpenAPI schema of `limit`
is shared by both views and stays as recorded (maximum 200, default 50); its description gives the range in full.
1.6.0 made a listing the union of its sources: its `models` are every model the vendor's own list, an authored list,
models.dev and Pi list for the provider, each once, where until 1.5.1 they were the list of `basis` taken whole. It
added `listed_by` to `ListingModel` (the sources whose list names the model, in the fixed order), `lists` to `Listing`
(per source its list's `listed_at` and `model_count`, or `null`) and the components `ListingList` and `ListingLists`.
`basis` stays: the highest-ranked source that has a list, with its date in `listed_at`; it no longer means that the
list is whole. A model no source names takes its id as its name from the first list that has it. The fields of a model
are chosen as before.
1.6.1 changed no structure: it corrected which source gives a model's window. Where the model's entry has a
measured input window, the vendor's own list gives the listing no `context_window` and no `max_input`, as Pi gives
none: both are then where the entry takes them (providers.dev, models.dev), or `null`. A measurement counts before a
stated value, and in 1.6.0 the vendor's figure stood against it (`devin/swe-2`: 262,000 listed, an input of 300,499
read in full). The vendor's other fields of the model are taken as before.
1.6.2 changed no structure: it corrected the text. Where the descriptions and the guide said "the vendor's own list",
they now say it is the list as one signed-in account received it, and that another plan's list may differ.
1.6.3 changed no structure: it corrected the text. The descriptions, the guide, the licence line and notice of
`/api/v1/meta`, the issue messages and the evidence note of a price only Pi lists write the coding agent's name as
"Pi"; field names, enum values, source ids such as `pi.dev` and the guide's anchor `pi` stay as they were.
1.7.0 added `tools` to every cache evaluation (`CacheEvaluation`, so also `/api/v1/evaluations/cache`): what sent the
requests, with the versions the raw result records, the same keys on every evaluation and `null` where none is
recorded (`probe`, `pi`, `pi_provimux`, `provimux`, `transport`, `cache_warming`). The labels name the tools, by the
owner's word of 2026-11-29: `direct` is "groundtruth's probe, straight to the provider", `cliproxyapi` "groundtruth's
probe, through Provimux" and `agent+cliproxyapi` "Pi with pi-provimux, through Provimux", where they were "Requests
sent straight to the provider", "Requests sent through Provimux" and "A coding agent, through Provimux". Client ids
and every other field stay as they were.
1.8.0 added `asked_by` to every cache evaluation and every cache lifetime item (`client`, `proxy` or `null`): who put
the lifetime asked for (`parameter`, `value`) into the requests that reached the provider. groundtruth files each run
by that lifetime since 2026-11-29: where a proxy added it, the run's `options` hold it and its `added_by_proxy` names
it (on a Claude login, Provimux adds a 1-hour ttl to the cache markers that carry none; see 1.27.3), so the
evaluation is a long one with `asked_by: "proxy"`, and an item holds evaluations of one `asked_by` only. The page
says "Provimux asked for 1 h" on such a lifetime and its evaluations, where one the client asked for says "Sent".
1.9.0 added `client`, `pi_extension` and `cliproxyapi` to the `tools` of a cache evaluation: the version of the
vendor's own client (the number alone, Codex CLI 0.171.0 and Devin CLI 3000.14.30821 on the nights of 23 and 24
November 2026), the name of Pi's extension (`pi-provimux`; `pi-cliproxyapi-provider` on the Pi runs of 7 to 11
November 2026), and CLIProxyAPI's version where the proxy was still CLIProxyAPI (`8.0.53`). Such a Pi run reads "Pi
with pi-cliproxyapi-provider, through CLIProxyAPI 8.0.53; versions of Pi and its extension not recorded".
1.9.1 corrected the document, a patch step: the API answers as before. The guide says that the website's pages are
built when the site is deployed, not on request, and the document lists answers the API already gave, now in the
record too: 304 from `/api/v1/openapi.json` and `/api.json`, and 400 (an unknown parameter) from
`/api/v1/openapi.json` and `/api/v1/catalog`.
1.10.0 added `cache_write_lifetimes` to every price statement of `safe.price.sources` (on the entry and the summary):
the cache-write prices a source keys by the lifetime a request asks for (Anthropic's 5 minutes and 1 hour, OpenAI's 30
minutes and 12 hours), each `{ lifetime_s, lifetime_value, price }`, in the order of the source's rules. The entry's
page already showed them beside the base rates, while `cache_write` is null for such a source. They are still compared
as part of `other`; `[]` where the source keys none, for Pi, and where the price is withheld.
1.11.0 added `/api/v1/pi-providers`: every provider of Pi's catalog with the providers of this catalog it is, with an
API key (`api_key`) and with a subscription login (`login`), and how that is known (`match`, `reason`, `evidence`).
1.11.1 corrected the text, a patch step: the Pi import pairs each Pi provider through that list where it states the
provider (Pi's `zai` blocks moved from `zai` to `zai-coding-plan`), and a Pi provider new to Pi's catalog is published
as not matched yet, with a warning, instead of failing the check.
1.14.0 added `findings` to the cache record of an entry (`providers_dev.cache.findings`): what groundtruth's
`observed.json` states of the entry's cache beyond its evaluations, in its words, each with its runs (`id`, `date`,
`client`, `client_label`, `source`). `no_cached_tokens`: a vendor's own client reported no cached token on any reply of
these runs (`excluded` runs marked `no_cached_tokens`); they measured nothing and set no value, as the Devin CLI on
Devin's GPT models, where Pi through Provimux reads cache hits on the same account. `served_lifetime`: the one lifetime
a provider serves a model with (`served`), as "Devin serves the 5-minute cache" on Devin's Claude models. The entry's
page says both in the cache section's band, under its answer. `[]` where the file states nothing.
1.15.0 added how each cache evaluation counts, as groundtruth decides it by its counting rules
(`docs/counting-rules.md` there, given in `observed.json` and published as `counting_rules` of `/api/v1/meta`):
`counts`, `lifetime_s`, `first_miss_s`, `tested_from_s`, `why_not`, `thin_ages_s`, `unchecked_documented_age_s`,
`unchecked_between_s`, `setting_id`, `stands` and `added_by_proxy` on every cache evaluation, and `setting_id`,
`request_settings` and `added_by_proxy` on every lifetime item. A measured item is now one client with one request setting (`setting_id`, reasoning
included), where it was one client with one lifetime asked for; its evaluations are those that stand.
1.16.0 added `unknown_reason` to every safe value of a number quantity (`safe.input_window`, `max_output`,
`cache_short`, `cache_long`): why the value is unknown, where providers.dev states it in an override's `unknown`
("Say why a value is unknown", under Authoring), `{ kind, text, date, evidence_url }`, `kind` one of `not_published`,
`not_evaluated` and `unsupported`; null where it states nothing and where a source other than pi.dev gives a value. The
entry's page prints the text under the blank, and "Not supported" in place of Unknown for `unsupported`. It also added
`removed_on` to every listed model, with its source: the day the provider's own page gives for the model's removal
from its list, from an authored listing.
1.17.0 added `cache_write_lifetimes` to every tier of a price statement (`safe.price.sources[].tiers[]`): the
cache-write prices a source keys by lifetime above the tier's size, read from a rule whose condition is `all` of the
tier's `request.context_tokens` predicate and a lifetime (OpenAI's 30 minutes and 12 hours above 272,000 tokens,
Anthropic's 5 minutes and 1 hour above 100,000 on Haiku), each `{ lifetime_s, lifetime_value, price }`. The tier's
`cache_write` is the price of the shortest of them, the default write (5 minutes at Anthropic, 30 minutes at OpenAI),
so a client reading one write price per tier gets it; the base `cache_write` of such a source stays null. They are
compared as part of `other`. Until then a
client reading the tiers found no cache-write price above the size on these entries. Pi's tiers key none (`[]`).
1.21.1 corrected how `safe.price` compares cache writes, a patch step: the structure is the same. The prices keyed by
lifetime are compared as the part `cache_write` (a tier's within `tiers`), no longer as part of `other`: a single
plain cache-write price against prices keyed by lifetime only is compared with the price of the shortest lifetime,
the default write it stands for, and a lifetime only one source states is an addition, not a contradiction. Five
entries went from `differ` to `agree` (Azure's Claude Opus 5.5 and Haiku 5.5, OpenRouter's GPT-6.1 Terra, GPT-6.2
Astra and GPT-6.2 Sol: models.dev's one write is the 5- or 30-minute write, and providers.dev adds the longer one);
Azure's Claude Sonnet 5.5 still differs, on its cache read alone. The entry's page says what providers.dev adds:
"Sources agree; providers.dev adds the 1-hour cache-write price ($8), from" its evidence.
1.22.0 added `client_defaults` to every request control (`request_controls.items[]` of every summary and full
entry): what a named client sends with the control when its user sets nothing, by its requests and the account's
billing state, and the gateways that do the same, with the first released version that does (`from_version`, `null`
while not released). `[]` on every control but `cache.retention` of the Claude subscription entries, where it holds
Claude Code's main-conversation rule (1 hour on included usage, 5 minutes on usage credits; 5 minutes for other
requests) and Provimux. Its format is under "Pricing and request controls" below.
1.22.1 changed a reading rule, a patch step: the structure is the same. R5: where a gateway cannot say what it adds
to a request on an account (Provimux's `adds` is `null` in its contract 2, since 8.1.8-pmx.4, where a configured
payload rule can reach the request's cache fields), the lifetime asked for is unknown. Neither the client's value nor
the control's default stands in, so a client relies on no cache lifetime and prices no cache write there; the other
parts of the price stand. The reference reader, `providers-dev-reading` 1.1.0, and its worked examples say the same.
1.23.0 added the working-day benchmark, groundtruth's `workday.json` served in three paths:
`/api/v1/benchmarks/working-day` (the margin per scenario major, the scenarios in short, one row per run, the standing
differences), `/api/v1/benchmarks/working-day/runs/{run}` (one run's record, whole) and
`/api/v1/benchmarks/working-day/scenarios/{version}` (one scenario, whole), with the components `WorkdayBenchmark`,
`WorkdayRun` and `WorkdayScenario`. Every figure is the file's.
1.24.0 added to every price entry of a run (`prices.entries` of `WorkdayRun`) `next_change`, `introductory`,
`service_tiers` and `retention`, as groundtruth's run schema has them; and corrected `WorkdayRun` in place, by the
owner's decision of 2026-12-02 that a plan's quota is never published: `meter` is gone, not even `null`, and
`prices.generated_at` may be `null`. The one exception to the growth rule, made before any run was served.
1.25.0 added `/api/v1/readings/{provider}` (docs/design/api-answers-first.md): one reading per model of a provider,
entries and listed models alike, every value a client uses chosen when the data is built (`src/core/readings.ts`), one
file per provider at `/data/readings/<provider>.json`, with the components `ProviderReadings`, `Reading`,
`ReadingLimit`, `ReadingLifetime`, `PricePeriod` and `PriceRow`. A reading read by the guide's lines gives the values
the reference reader gives over the summaries and the listings: `tests/readings.test.ts` holds the two to each other
over the build's whole dataset, and `npm run compare:readings` over the live one.
1.25.1 changed the guide, a patch step: the structure is the same. "Reading the data as a client" is five steps over
the readings in place of R1 to R8 over the summaries and the listings. An instant before a reading's first period,
which begins at `generated_at`, is unknown, not the first period's price: a reading keeps no past periods (decided
on 2026-12-02: Provimux prices each request at its answer and the benchmark from the snapshot stored at a run's
start, so no client prices a past instant from a newer copy). The worked examples at
`/reading-examples.json` are version 2, over the readings, with the same values and one example more, and no package
of the rules is offered.
1.26.0 added a pattern to every field of `WorkdayRun` that says why something failed or did not run (an arm's
`reason` and `evidence`, a step's `reason`, `not_run`): a failure's category (`rate_limited`, `plan_limit`,
`billing`, `auth`, `provider_error`, `timeout`) with the HTTP status when known and an error code a person wrote, or
one of the benchmark runner's own sentences. Never the provider's or the client's words, which can carry a plan's
quota ("5-hour limit: 73% used"): groundtruth keeps them in a run's private folder. No run had been served before.
1.27.2 changed step 5 of "Reading the data as a client", a patch step with no change of structure: where several
readings count and it is not known which serves, the kinds of input and the reasoning levels are read item by item.
An item is stated where every one of them lists it, in the order the first lists them, so thinking can be turned off
(`none`) only where every one lists it; where one states no list (`null`) or they have no item in common, the list is
unknown, and where every one states `[]` it is `[]`. Until then two lists that differed made the list unknown: a
Claude login (`text`, `image`) beside Anthropic's API (`text`, `image`, `pdf`) gave no kinds at all, and the ChatGPT
login beside OpenAI's API gave no levels for GPT-6.1 Terra. The items come out in the order of the first in step 1's
order (Pi's providers as `/api/v1/pi-providers` lists them, a gateway's accounts in the order it tries them, within one
the entries its answers named, newest first); the same items in another order are those items, and the order of the
kinds carries no meaning. The service tiers are not part of it: a request's tier is priced from the whole row, as
before; access and the long option are still the one they all state. The worked examples are version 3:
`r8-a-name-on-two-accounts` gives the kinds `text` (unknown in version 2), and nine examples are added, among them the
same items in another order, which version 2 read as unknown too (a Muse login beside Meta's API). The reference
reader's examples under the new rule are `tests/fixtures/reading-examples-summaries.json` (version 3, over the
summaries); the archived version 1 stays as it was served. No reading and no published value changed.
1.27.3 corrected the document, a patch step with no change of structure: Provimux does not ask Anthropic for the
1-hour cache on every request of a Claude login, as `asked_by`, `added_by_proxy`, the guide and the methodology said.
It adds a 1-hour ttl only to the cache markers that carry none, on a conversation's ordinary turns while it presents
the request as Claude Code's (its cloaking, on by default), and from 8.1.8-pmx.4 not while the account draws on usage
credits; a ttl the client wrote itself is not always sent as written (with the default cloaking, a client's own `5m`
on its first tool left Provimux's lists saying `1h` and the request with no hour at all). An evaluation is filed by
the ttl its records show reaching Anthropic. No evaluation and no value changed: every published evaluation through
Provimux on a Claude login shows the hour, in Anthropic's count of its cache writes or, where a run kept none, in
checks warm through 1 hour and cold at 65 minutes.
1.27.1 said more of `pricing.conditions`, a patch step with no change of structure: on `billing: reference` it holds
those of the API entry, then what the subscription's own provider states of those rates for the entry. The Claude
subscription entries carry Anthropic's: on usage credits, each token is billed at the standard API rates, which are
these rates; their readings' `price_conditions` have it too (only `claude-subscription.json` changed). Provimux's
`from_version` on their `cache.retention` is `8.1.8-pmx.4`, its release of 2026-12-02.
1.27.0 added `provider-docs` to the sources of the safe values (docs/design/provider-docs-source.md), between
providers.dev and models.dev, and `provider_docs` to `/api/v1/meta`: the sets of the providers' own pages, each page
with the day it was read and its status (`unchecked` until a check of the live pages runs). The first set is
Anthropic's documentation (`data/authored/provider-docs/anthropic.yaml`); every value it states equals what was
published, so no number and no reading changed: the Anthropic entries and the subscription entries priced at
Anthropic's API now name the page and the day it was read as the source of their values.
1.28.0 added the effort (`src/core/effort.ts`): `effort` on every entry (`providers_dev.effort`) and every summary,
and `effort_updates`, `default_effort` and `effort_by_api` on every reading, which a client read until then from the
entry in full (`api.<format>.capabilities`, else `capabilities`). `updates` is whether the reasoning effort may
change mid-conversation, `capabilities.effort_updates` as published: never filled in where the entry is silent.
`default` is the effort a request gets when it names none, by the order a hand correction (an override that sets
`capabilities.reasoning.default`), the provider's own documentation (a set's `effort`, with its quote), models.dev,
the first that states it; `default_from` names which, with the page and the day. A reasoning default that is no effort
(a toggle, a budget) states none. `apis` holds each API of the entry that states its own switch or default; a request
in that format reads its item, any other the entry's. On a subscription or login entry a default is published only
where that plan's or client's own page says what a request with no effort gets, never the API's by assumption and
never the level a client sends by default. models.dev's default is taken on a lab's own API only, a list in the code
(`FIRST_PARTY_APIS` in `src/core/effort.ts`: anthropic, openai, google, xai, meta, moonshotai, moonshotai-cn, deepseek,
mistral, alibaba, alibaba-cn, zai, zhipuai, minimax, minimax-cn, cohere, inception), not by the catalog's access class,
which classes a subscription used with a key as `api` (OpenCode Go); on every other provider, a reseller, a gateway, a
cloud that hosts many labs, a subscription or a plan, it is unknown unless a hand correction or the plan's own page
gives it. A plan's statement is an override's
`default_effort` (a statement, not a patch: the entry's `capabilities` stay as they are), with the page quoted in its
evidence; the source a default names is, of the newest evidence, the item whose address names the model, else the
first. The Kimi Code plans (`high`, `max` on kimi-for-coding) and the Token Plan's Qwen4-Max (`high`, Qwen Cloud's page
of the model) have one; 157 entries of other providers that models.dev gives a default are unknown (fourteen coding-plan
entries of MiniMax, Volcengine, Z.AI and Zhipu, and 143 of resellers, gateways and clouds). Claude Code's page says the API's default applies to a request that names
none, so the Claude login's four entries have Anthropic's per model; the Codex CLI's catalog and Muse Code's page give
the level each client sends, and those logins stay unknown. Added on 2026-12-03: OpenAI's GPT-6.1 Terra, GPT-6.1 Sol,
GPT-6 Sol and GPT-6 Luna (medium, their model pages), Google's gemini-3.1-flash-lite (minimal, its thinking page),
the Claude login's Fable 5.2 and Sonnet 5.5 (high) and Opus 5.5 and Haiku 5.5 (medium); Anthropic's four API entries
keep models.dev's defaults, now stated by Anthropic's effort page in `data/authored/provider-docs/anthropic.yaml`. No
other value changed. Step 5 reads the two values as any other: the one all the readings state, unknown where two
differ or one states none. The worked examples are version 4. The number: `show-proof`, a branch not yet on `main`,
had planned 1.28.0 too; this release took the next number free on GitHub's `main`, so that branch takes the next.
1.29.0 added `proofs` to the lifetime record of every entry and summary, and `prompt_tokens` and `proof` to every
cache evaluation of an entry: whether each measured lifetime (one per access method and lifetime asked) meets the
owner's bar (groundtruth's `docs/proof.md`), with the clients present and missing; whether each run meets it, with that
run's own reasons as groundtruth's measurements file gives them; and the size of the prompt each evaluation cached
(null where groundtruth does not establish it). A run's reasons stay on its evaluation, never on the lifetime.
`/api/v1/evaluations/cache` leaves `proof` out: `/data/evaluations.json` would pass the 512 KB a route may parse. An
entry's page says on one line per lifetime asked whether it is proven, and which clients it lacks where it is not; each
evaluation's row says whether its run meets the bar and why not, and gives its prompt size beside its versions.
Measured limits carry no proof in groundtruth's file, and none is published or shown for them. The worked examples
stay version 4, with `api` 1.30.0. No value changed.
1.30.0 adds `changed` to every entry, summary and listing model: fixed per-source dates for models.dev,
providers.dev and Pi, with `null` where a source has no record. `changed.providers.dev` remains `verified`; the
new `sort=changed` key orders entries by their newest source date. Readings and their worked examples do not change.
That promise holds for everything providers.dev makes itself: summaries, `providers_dev` records, evaluations,
corrections, evidence, paths and parameters. The fields imported from models.dev (`limit`, `cost`, `capabilities`,
`modalities` and the like) follow the models.dev v2 schema, which models.dev calls experimental. When models.dev
changes one of them, providers.dev takes the change over, and that is not a new major version of this API. The first
case was on 2026-11-17: models.dev made `capabilities.tools.updates`, until then `true` or `false`, a list of the tool
changes an API accepts in the middle of a conversation (`add`, `remove`, `replace`; `[]` for none). Version 1.0.0 was
corrected in place for it, record and baseline together, by the owner's decision.

Cache evaluations are published as counts and percentages at exact ages, the control ("at once") first: each
evaluation with its own results (`providers_dev.cache.evaluations` of an entry), and the evaluations of one client
with one retention setting added up as the `results` of a measured item of the lifetime record below, short and long
apart. A profile with no measured item has no lifetime measured, which is not 0 % (an evaluation whose control hit and
that has no timed check counts for no lifetime). The sums are made once, in
`src/core/cache.ts`, when the data is built.

When an evaluation gives a lifetime, and what it is, is groundtruth's to decide, once, in its builder (its
`docs/counting-rules.md`): every cache run of `observed.json` carries `counts`, `all_warm_through_s` (the lifetime,
`null` exactly when it does not count), `first_miss_s`, `tested_from_s`, `why_not`, `thin_ages_s`,
`unchecked_between_s`, `unchecked_documented_age_s`, `setting_id` and `stands`, and the file gives the rules in force
(`counting_rules`). The site walks no check of its own: it publishes the runs that are `latest` or `stands`, makes one
row per client and `setting_id` of the runs that stand, and takes the lowest of the kind that counts. The schema
refuses a run whose fields contradict each other (a number on a run that does not count, a lifetime above 0 that is not
below its first miss, `stands` on a run that does not count), so a sync keeps the last good file.

Every entry has one cache lifetime record (`providers_dev.cache.lifetime`, and `cache_lifetime` of a summary):
`lifetimes`, one list of every lifetime known for the entry, documented by models.dev or providers.dev and measured
per client and request setting, each item with its source and date, its client's `client_kind` and whether it is
`chosen`; and for the `short` and the `long` profile a safe value, `safe_s` in seconds, with its `basis`: the safe
lifetime of `safe.cache_short` and `safe.cache_long`, copied (see the safe values below). `documented_s` (the lowest
documented lifetime) and `measured_s` (the lowest lifetime of the chosen items, the oldest age through which every
check hit) are published beside it, and `documented_status` says whether the measurement that counts contradicts a
documented lifetime above 0: `contradicted` where every check still hit after it or one missed at an age it covers,
`not_contradicted` otherwise (else `null`). `0` is a value (documented as not caching, or no age at which every check
hit); `null` is not known. `cacheLifetime` in `src/core/cache.ts` makes the record once, when the data is built; the
record is described in `design/safe-cache-lifetime.md`, the rule in `design/sources-side-by-side.md` and in the guide
of the OpenAPI document.
`/api/v1/entries` sorts by the safe values with `sort=cache_short` or `sort=cache_long` (`null` last in either order,
`0` a value), and `lifetime_basis=documented` or `measured` keeps the entries whose short or long safe value has that
basis.

Every entry has one input window record (`providers_dev.limits.input_window`, and `input_window` of a summary):
`tokens`, the most input a request can carry on the entry, in tokens as the provider counts them, the client's own
prompt included, with its `basis`, `bound` and `scope`: the safe input window of `safe.input_window`, copied. The
documented input (`limit.input` above 0, else `limit.context` above 0 that is not a measured value) and the measured
one (the window the route names, `bound: "limit"`, else the largest input seen accepted, `bound: "at_least"`, the
lowest of the chosen evaluations) are published beside it as `documented_tokens` and `measured_tokens`, with
`documented_status` where both exist: `contradicted` where a chosen evaluation clearly contradicts the documented value
(a window named below it, or other than a documented window; an input refused at or below 99 % of it; one accepted,
below a refusal or read to the end, at or above 101 % of it). `null` is not known, and there is no `0`: a window of 0
is "none stated". Every counted evaluation of every client is an item of `measurements`, with `client_kind` and
`chosen`. `inputWindow` in `src/core/limits.ts` makes the record once, when the data is built; the record is described
in `design/usable-input-window.md`, the rule in `design/sources-side-by-side.md` and in the guide of the OpenAPI
document. `limit` stays as imported, and `context`, `input` and the `measured_*` keys of a summary keep their
meaning; `max_output` of a summary is the safe maximum output since 1.4.0, not `limit.output`. A limits row of the measurements file may carry `date` and `input_read` (the largest input
the reply showed was read to the end); a file with two rows for one route, client and model, or a row whose numbers
contradict each other, or a token count that is not a whole number of 0 or more, is refused when read and the last
good copy stays.

A model (`/api/v1/models`, `/api/v1/models/{lab}/{model}`) gives the two ends among its entries, since 1.1.0:
`input_window_min` and `input_window_max`, each the entry it is on (`entry_ref`) with that entry's `tokens`, `bound`,
`basis` and `scope`, `input_window_unknown_count`, the entries with none, and `input_window_reference`, the same for
the reference entry (`reference_ref`, the lab's own). At an equal number of tokens a lower bound counts as the larger.
`src/core/resources.ts` works them out (`inputWindowRange`), beside `context_min` and `context_max`, which stay
`limit.context`.

Every entry has `providers_dev.safe`, and every summary the same object as `safe`: for the input window, the maximum
output, the short and the long cache lifetime and the price, the safe value, its source, its date, the agreement of
the sources (`agree`, `differ`, `single`, `none`) and what each source states (`sources`, in the order of the sources,
a measured item naming its client, its kind, its evaluation and its raw result). The first source that states a value
gives it: the most direct measurement (on an API-key entry, requests sent straight to the provider; on a login, the
vendor's own client, else direct, else a proxy), then providers.dev, then models.dev, then pi.dev. Where the first is
a window and a later source states a cap on the input not above it, the cap is the value. A price is taken whole from
one source. `differing` lists the quantities whose sources contradict each other: the website's warnings. Pi's
statements are laid on after the fence (`layPi`), and change a value only where no other source states one.
`safeValues`, `layPi` and `mirror` in `src/core/safe.ts` work it out once; the records above carry the same values,
copied by `mirror`. `/api/v1/entries` sorts by the safe input window (`sort=input_window`), filters by it
(`min_input_window`) and by disagreement (`disagree=true` or `false`); `max_output` of a summary is the safe maximum
output.

The safe value, like every figure the site shows, is worked out once, when the data is built, and published in the
API. A page never works anything out: it prints fields of the API, formatted. The site never shows anything that is
not from the API.

`providers_dev.cache.documented` publishes a support state and details for each cache mode. Its compact support
states are also in `cache_mode_support` on summaries. Pages render these states directly: an absent mode remains
unknown. Known prices, capabilities and API endpoint fields are described in OpenAPI, while additional upstream
fields are preserved.

Retention parameters require explicit evidence. Requested settings remain in evaluations, but sending a setting
or receiving a cache hit never promotes it to a supported parameter. Add a `cache_retention` declaration to an
authored model or an override rule when a source confirms the parameter, values and any restrictions. The fields
match the public retention record; evidence needs a URL, date and a note explaining the confirmation. For example
(placeholder provider and documentation):

```yaml
provider: example-provider
rules:
  - models: [example-model]
    reason: Document the confirmed retention parameter
    evidence:
      - { kind: documented, url: "https://example.com/cache", date: "2026-11-14" }
    cache_retention:
      support: supported
      parameter: { name: retention, location: Request body }
      accepted_values: [5m, 1h]
      default: 5m
      profiles:
        - { profile: short, value: 5m }
        - { profile: long, value: 1h }
      conditions: []
      evidence:
        - kind: documented
          url: https://example.com/cache
          date: "2026-11-14"
          note: The documentation confirms this request field and its allowed values.
```

The richer form of the same declaration is a `request_controls` item with id `cache.retention`: the request field
as a binding, each value as an option with its profile (short or long), and the default. That is the form the
declarations in `data/authored/overrides/` use; the flat retention record is made from it.

A rule that names its entries (`models`) applies to those entries and counts as evidence about them. Where the
provider's page speaks for its API as a whole, a rule selects its entries instead:

```yaml
provider: anthropic
rules:
  - select: { cache_mode: explicit, cache_ttl: ["5m", "1h"] }   # every entry here that documents both lifetimes
    reason: Anthropic's API reference names the field that sets the lifetime of a cache breakpoint.
    evidence: &source
      - kind: documented
        url: https://platform.claude.com/docs/en/api/messages/create
        date: "2026-11-14"
        note: >-
          cache_control: 'ttl: optional "5m" or "1h". [...] Defaults to 5m.'
    request_controls:
      - id: cache.retention
        support: supported
        when: null
        bindings: [{ location: body, path: /cache_control/ttl, scope: content_block }]
        options:
          - { value: "5m", attributes: { retention_s: 300, profile: short }, settings: null, when: null }
          - { value: "1h", attributes: { retention_s: 3600, profile: long }, settings: null, when: null }
        default: { value: "5m" }
        conditions: []
        evidence: *source
```

A `select` rule follows the catalog as models come and go, declares request controls only, and does not mark the
entries as corrected: its source stays with the control. List only the values the provider's page shows. Where the
short lifetime is what a request gets by leaving the field out, the option has `value: null`. A selection that
matches no entry is reported as an issue. Where the provider's page names the models its statement holds for,
`select.models` narrows the selection to them. A statement about a request field that is not the cache's (OpenAI's
persistent reasoning on GPT-6.3 Astra, `reasoning.persistent`) selects by `models` alone, with no `cache_mode`. No
declaration is copied to another provider or access method: a reseller needs its own page.

`pricing` and `request_controls` are present on every summary and under `providers_dev` on every full entry. They
are normalized once in `src/core/policies.ts`, including entries nested in provider, canonical-model and catalog
responses. The website renders these objects. `price_in` and `price_out` are the text rates per million tokens in
effect at the publication time (`generated_at`): the base rate with every rule on `request.date` alone that holds
then; conditional prices are in `pricing.rules`. Original source fields are preserved. `price_at_publication` (API
1.12.0) gives the same for every charge: `rates` (cache-write prices by lifetime included), `date_rules` (whether each
rule on the date alone holds then, and since 1.13.0 `sets_rate`: whether it sets a rate in effect, which a rule that
holds no longer does once a later rule has replaced every rate it set) and `next_change` (its instant, rates, and the
rules that begin or end), worked out in `priceAtPublication` (`src/core/price-at.ts`). Since API 1.20.0 it also
gives the price by size and by service tier, worked out from the same rules so that a client multiplies nothing:
`tiers` (the price of a request above each size at which the price changes, the dated rules applied and every part
filled from the rate below it, cache-write prices by lifetime as in `safe.price`), `service_tiers` (one item per value
of `request.service_tier` the rules name, Priority, Ultra Fast, Flex and the like, with its `rates`, `tiers` and own
`next_change`) and `tiers` in `next_change`. A rule that reads anything else (a region, the hour) stays out, as in
`rates`; nothing is authored or measured for them.

The shared contract is in `src/core/policy-contract.ts`. It covers context thresholds, cache lifetimes, service
tiers, region/date conditions, nested AND/OR/NOT conditions, rates and multipliers, and body/header/query bindings.
Unknown source shapes remain in `unparsed` or an unknown condition. Imported records have partial coverage;
absence of a rule never proves a flat price. Subscription reference rates identify their source entry and are not a
subscription price.

Imported pricing follows the models.dev v2 schema. The rules are published in the order models.dev applies them
(`rule_order: listed`: base prices, its overrides in order, then every matching multiplier), each for the whole
request that matches its condition (`applies_to: all_usage`), and a factor scales every price under it. Two fields
are worked out from the rules, once, in `derivePricing`: `period` names a rule that depends on the hour or the day
(`peak` where it raises the base rate in its window, `off_peak` where it lowers it), and `resulting_rates` gives the
prices a multiplier makes of the base rates. A page multiplies nothing; it says a condition in words with
`src/core/conditions.ts`.

Every kind of content is a set of charges of the same shape: `text.input`, `audio.input`, `image.output`,
`video.output` and so on, plus `web_search`. Each rule carries its unit as models.dev defines it: per 1,000,000 for
a token or a character, per 1 for a second, a minute, an image or a megapixel, and per 1,000 web searches.
`price_in` and `price_out` are the text prices per million tokens only.

An authored model or override rule may contain `pricing` (the complete normalized object) and `request_controls`
(an array of control declarations). Each declaration needs dated source evidence with a confirmation note.
Control declarations merge by semantic id and apply only to named entries. A `cache.retention` control is also
projected into the older cache-retention fields; use this richer declaration for new records with endpoint
conditions, structured bindings or companion headers. Do not maintain two competing cache declarations.

A control may also say what a named client sends with it when its user sets nothing: `client_defaults` (API 1.22.0;
left out of a declaration, it is `[]`). Each item names the client, its `rules` (one per kind of request,
`main_conversation` or `other`, and billing state, `included_usage`, `usage_credits` or `any`: the option `value`
and its `retention_s`), `notes` in words, the `gateways` that apply the same rule (what each `adds`, the billing
state it `stops_on`, `per_account`, and `from_version`, the first released version that does, `null` until it is
released), and its evidence. Every value must be one of the control's options. The control's `default` stays the
provider's, for a request that leaves the field out. The example is `claude-subscription/claude-fable-5-2` (and
Claude Opus, Sonnet and Haiku 5.5 on the login, in `data/authored/overrides/claude-subscription.yaml`): Claude
Code's main conversation gets `1h` (3600 s) on included usage and `5m` (300 s) on usage credits, its other requests
`5m`; Provimux adds the hour on ordinary turns and stops on credits, account by account, from `from_version:
"8.1.8-pmx.4"`, its release of 2026-12-02 (every earlier version adds the hour on credits too, which the gateway's
`text` says). The entry's page says it in one line under Retention: "Claude Code: 1 hour on included usage, 5 minutes
on credits (main conversation). Through Provimux: the same from version 8.1.8-pmx.4, account by account; earlier
versions add 1 hour on credits too."

`src/core/policy-examples.ts` contains validated, fictional examples used by `/docs/api/` and OpenAPI. They are
documentation fixtures, never provider data. The public documentation explains coverage, null/default semantics,
exact threshold boundaries, whole-usage versus marginal rates, and rule ordering.

Measured-limit pages show numeric fields and their source links. Free-text evaluation notes remain in the API
and raw evidence, not in the main results table.

The two catalog exports (`/api.json`, `/data/catalog.json`) and the index of summaries (`/data/index.json`) are
stored in the build compressed (`*.deflate`), well within the 25 MiB a static file may have; no uncompressed copy is
uploaded. The Worker never parses them: to a client that takes gzip it
sends the stored bytes inside a gzip frame made at build time (`src/core/gzip-export.ts`), with
`Content-Encoding: gzip`; to one that does not, the JSON, inflated as it is sent. `/data/index.json.gz` and
`/data/catalog.json.gz` are the same gzip as files to download (`application/gzip`).

Every successful versioned API answer has an opaque representation `ETag`, `X-Dataset-Version`, `X-Dataset-Generated-At` and
`X-Upstream-Fetched-At`. Errors are always `{ "error": { "code", "message", "details"? } }`.
ETags cover response metadata as well as content. Reuse a validator only for the same URL. A page's validator is its
file's: a build that changes a page's bytes (a template, a stylesheet, the data) changes it, and one that does not
keeps it.

`v1` is the version of this API. The model fields follow the models.dev **v2** schema, which is experimental
upstream; `/api/v1/meta` reports it as `upstream_schema`. When models.dev changes one of these fields, providers.dev
follows it within `/api/v1` (see [One contract](#one-contract)).

`/api.json` is a superset of the models.dev v2 export in the same shape, not a byte-compatible copy: every provider
and model has an extra `providers_dev` key, and entries we add can lack fields that models.dev requires.

### Reading the data as a client

A client that takes its values from the API (Provimux, pi-provimux, pi-cache-keeper, the working-day benchmark's
pricer, or any other) reads the readings, `/api/v1/readings/{provider}`, by five steps, and does nothing else: which
reading (a gateway names it, or Pi's names match the reading's `pi`), which price row (one comparison by input
tokens, in the rows of the service tier the request names), which period holds the instant (the first begins at
`generated_at`; a reading keeps no past periods, so an instant before it is unknown), which lifetime value the request
has (the answer's report, then the gateway's `adds`, `null` being unknown, then the request) and several readings
(R8). It never takes a value from another reading or a model's name, never multiplies a rate, and never fills a blank.
The steps are the API guide's section "Reading the data as a client" (`/docs/api/#reading`, from the guide in
`src/core/openapi.ts`); the design is `docs/design/api-answers-first.md`. Until API 1.25.1 the same section held the
rules R1 to R8 over the summaries and the listings (`docs/design/clients-read-as-is.md`); the build now applies the
ones that need nothing of a request when it makes the readings (`src/core/readings.ts`).

- **The steps as code**, `src/core/reading.ts`: the site's own, imported by nothing outside it and not published.
  There is no package: each client writes the five steps in its own language (TypeScript, Go, Python).
- **The worked examples**, `public/reading-examples.json`, served at `https://providers.dev/reading-examples.json`,
  version 4: a small fictional dataset as the two reads give it (the readings by provider, Pi's providers, the answer's
  `meta`), with routes, situations and the values a client must give, each example naming the steps it shows. Every
  client copies the file into its tests and runs it as its conformance test. `tests/reading.test.ts` runs every
  example through `src/core/reading.ts`, holds the guide to the sentences of R5 and R8 that the clients carry word for
  word, holds the guide, the site's code and the reference reader to the same sentences of step 5's two lists, and
  checks that each example of version 1 has the same values in version 4 but one, asserted (the kinds of
  `r8-a-name-on-two-accounts`), leaving out the two effort values version 4 adds. A change of a step changes the guide,
  the examples and their `version` in one commit (version 3, API 1.27.2: the two lists of step 5 item by item;
  version 4, API 1.28.0: the effort of the request's format, `situation.api`, and of several readings).
- **The reference reader**, `scripts/lib/reference-reader.ts`, with its worked examples
  (`tests/fixtures/reading-examples-summaries.json`, version 4, tested by `tests/reference-reader.test.ts`: the
  examples of version 1, kept as they were served in `tests/fixtures/reading-examples-v1.json`, with the one value
  step 5's lists change, the nine examples of the lists and the four of the effort, each with the values of
  `/reading-examples.json` under the same id). A client whose reader reads the summaries copies that file. R1 to R8 over the
  summaries and the listings, kept for the site's own checks until every client reads the readings. The readings are
  held to it (`tests/readings.test.ts`, `npm run compare:readings`); the consistency check no longer reads it. It is
  not published; the npm package `providers-dev-reading` that once held it was never published,
  and its publish workflow is gone.

### The clients' consistency check

`npm run check:clients` puts three clients beside providers.dev's own expectation, for every model and route in scope,
logins as much as keys. providers.dev's side is its v3 publication (`/api/v3/*`: the meta, the entries, every
provider's readings, `examples.json`), each case read with `evaluateReading` (`src/core/v3/readings.ts`) and the choice
among several readings, R8 (`scripts/lib/clients-check/pi-expected.ts`); never a client's code. The columns:

- **Provimux names**, identity only: on each made-up account of a gateway, the entry its forecast's answers named, else
  the one it expects, and what it adds (`cache.retention`). It reads Provimux's gateway protocol 3, negotiated on
  `GET /v1/models` with the header `X-Provimux-Protocol: 3`. That is the gateway's protocol, not the API's contract:
  the report's first line gives providers.dev's own (`API v… (contract 3)`), its second what the gateway served. A
  gateway older than protocol 3 served the same per account as its own "contract 2" on `GET /v1/models?include=entries`;
  that is asked only where the negotiated request answers a list that is not protocol 3, and is reported as `contract 2:
  a gateway older than protocol 3`. A 406, or the stock list only, is no list.
- **pi-provimux**, on a gateway's routes only (`extensions/readings/index.ts`, `extensions/model-prices.ts`,
  `extensions/model-map.ts`): its estimate, `combineRoute` at the case's request, compared as it is: a list of
  entries and four prices, where each price, the window, output limit, effort levels and input kinds may be unknown
  (null); and some fields of the model `toPiModel` makes from `combineRoute` and `piCostOf` asked at zero input with
  the case's other facts, so no estimate at the case's size can stand in for a lost tier. `piCostOf`'s result is
  checked for its shape only (four rates of 0 or more, each tier the same with a whole `inputTokensAbove`) before
  `toPiModel` is called, and the model's cost the same way after. Of that cost, the rates of the tier the case's input
  selects (the highest `inputTokensAbove` strictly below it, in any order; else the base rates) are compared with
  providers.dev's price for the case, so a tier is compared only in a case above it. Then `contextWindow`,
  `maxTokens`, `input`; `reasoning`, a boolean; the levels Pi offers, as the check works them out (only off without
  reasoning; with it, off to high unless mapped to null, `xhigh` and `max` only if mapped to a level); and the entries
  of `thinkingLevelMap` that map to a level (not the null ones), key and value, against providers.dev's Pi levels
  each mapped to itself, `off=none` only where `none` is one of them, so a swap differs. With no Pi level but `none`,
  unknown or empty included, the model is expected without reasoning, offering only off; the estimate keeps null,
  `[]` and `["none"]` apart. A required value missing or malformed stops the run (exit 2); a null where unknown is
  allowed, or no `thinkingLevelMap`, does not. The rest of the registered model is not compared.
- **pi-cache-keeper**, on every route: what `shownValues` (`shown.ts`) gives (entries, access, the four prices,
  window, output limit, lifetime, the long-retention option), the values its footer and keep-warm work from. The footer
  as drawn, its reference valuation, savings and actual keep-warm decisions are not checked.

Each Pi client makes its own catalog of the run's saved answers, once, with its own `parseMeta`,
`parseProviderReadings` and `createReadingsCatalog`; the catalog must be of the snapshot the run verified and hold
every provider of the directory. They run in a process of their own whose `HOME`, `PI_CODING_AGENT_DIR` and `TMPDIR`
are temporary and whose `fetch` refuses every request; Pi is not started. The request facts nothing publishes (the
region, a cache option, the request's API) are the same for all three readers and are listed in the report apart. A
difference is `guessed` (providers.dev has no value, the client has one), `differs`, `missing` (the client shows
unknown) or `not held` (the account lists no model under the entry's names), and fails the run; `no expected (routing
leaves a choice)` and `not listed in the scratch gateway` are listed and do not. A 0 agrees with unknown only in the six
numbers of the model registered in Pi, which must be numbers; elsewhere null, 0 and `[]` stay apart. There is no list
of accepted differences: a known one fails until it is fixed.

It is run by hand, and before each client's release; it is not part of `npm run check` nor of `Publish`, since it
needs the other repositories. A run is evidence about the commits it names, not a permission: an exit 0 authorises no
publish and no release, and `Publish` does not wait for it.

```
npm run check:clients -- [--published <v3 folder> | --dataset <save> | --api <url>] \
                         [--provimux <Provimux binary> [--port <port>] | --gateway-answers <file>] \
                         [--pi-provimux ../pi-provimux] [--pi-cache-keeper ../pi-cache-keeper] \
                         [--provimux-repo ../provimux] [--header-only] [--only <provider, Pi provider or ref>] \
                         [--out <folder>] [--json <file>]
```

- **providers.dev's answers:** `--published`, a built v3 publication (`data/published/v3`, from `npm run data`), with
  Pi's models from this repository's `data/pi/providers/` (one file per Pi provider the directory routes, each
  required); `--dataset`, a save of an earlier run (`<out>/providers.dev`); else `GET` of `--api` (by default
  `https://providers.dev`), with `Cache-Control: no-cache`, and Pi's catalog from `https://pi.dev/api/models` unless
  `--header-only`. Each is verified as one generation of one publication: every envelope (the index, each entries
  page, each readings answer) states the meta's `contract_version` (3), `dataset_version` and `generated_at`; every
  provider of the directory has exactly one readings shard, listing-only ones too, of its own models, each once; the
  entries are exactly the readings without `listing_only: true`. `examples.json` keeps its own sha256 pin. Anything else
  stops the run, naming the file or address.
- **The gateway:** `--provimux`, a scratch gateway (below), read directly; or `--gateway-answers`, a saved answer: a
  protocol-3 list as a gateway served it, an earlier run's `provimux-entries.json`, or a contract-2 answer saved before
  protocol 3 (`{"entries_answer": {"contract": 2, …}}`). A saved `"entries_answer": null`, a saved run that read no
  list, or a model list with no accounts reads as a gateway that served none; any other file stops the run. The report
  says where the list came from: `read from <binary>`, or `saved <file> (<form>, sha256 <first 12>)` and what that save
  was read from.
- **The scratch gateway:** the binary, started in a temporary folder (also its `HOME`) with a configuration the script
  writes: a client key made for the run, `models.answered-by` on, a free port on 127.0.0.1 or `--port`'s (never 8317
  or 8787), Provimux's format-2 readings cache (`readings/current.json`) seeded from the verified v3 publication so the
  gateway runs on the exact same dataset version with `requests.proxy-url` pointed at the sink, and one made-up account
  of each kind its map names, with no credential (`check-clients-not-a-credential`) and a proxy of its own, a sink on
  127.0.0.1 that closes every connection, so nothing leaves the machine. Each key offers exactly providers.dev's entries
  at its provider; a login offers the gateway's catalog, and one whose list is only the vendor's (Copilot, Antigravity)
  offers none. The list is read until every account that offers a model has its rows and two reads agree, for up to
  120 s. One that never settles is compared as last read, its source marked `(never settled: the list as last read)`, an
  account still without rows `not held`; no list in that time is no list. A run of `--published` or `--dataset` with
  `--provimux` or `--gateway-answers` needs no network.
- **The clients:** `--pi-provimux` and `--pi-cache-keeper` (by default the folders beside this one), at the commits to
  check, with `npm ci` done. A full run without one, or without a file or function above, stops. `--provimux-repo` is
  read for its `examples.json` and, with no gateway, its commit.
- **Header only, or in full:** `--header-only` needs no client and no gateway. It verifies the publication, compares
  each checkout's pinned `examples.json` with the publication's where it finds one (a mismatch fails; a checkout with
  none shows `missing` and is skipped), works out the routes and, if a
  gateway answer is given, compares the Provimux names column in full, which can fail the run. With no gateway that
  column is `not read: … metadata only` and neither passes nor fails. Neither Pi column runs: `not run
  (--header-only)`, their cells `unread`. A full run needs both checkouts and a gateway. Each Pi column then states the
  cases it compared of those in scope, its cells and how many positive values agree, and the run fails where a column
  compared fewer cases than are in scope, none, or agreed on no positive value of a field it must show. `--only`
  narrows the routes: a column that reads none of them says `no case in scope`, its cells `no case`, and the last two
  rules wait for a full scope; an `--only` that selects no route stops the run.
- **When Provimux names fails as a whole:** a gateway given that served no list (protocol 3 refused, the stock list
  only, none in time, one that cannot be read, a saved run that read none) is `UNAVAILABLE`; a list with no account
  row, a scope with no Provimux route, or one whose routes found no row of their account is `EMPTY`. Either fails the
  run, and the column's cells say `unread`. A gateway given must not pass on a column that compared nothing, so this
  holds where the scope's logins list only the vendor's models too (`--only github-copilot`). Within the column, a
  forecast the gateway withholds (`null`) or one that cannot be read is `missing`, never taken for an entry; a marker
  two accounts share, or two on one, `differs` on `account`; `billing_mode` is read, not compared. The rows no route
  reads are counted by what they name: another provider's entry fails (`differs`); an unpublished entry of the row's
  own provider is listed without failing, and no value, no price either, is read or inferred for it.
- **Saving and replaying:** a run that completes its comparison (exit 0 or 1) leaves in `--out` (a temporary folder if
  not given; `--json` writes the data again elsewhere) `report.txt`, `report.json` and what it read: `providers.dev/`,
  its answers and then `snapshot.json`, their snapshot and each file's sha256; and, where a gateway was given,
  `provimux-entries.json`, the body as served with its protocol, sha256 and source. Exit 2 does not say which files
  were written: an early error can leave no report, while a failed `--json` write can leave both reports in `--out`.
  Check the exit code even where the files exist. A save is read only through its `snapshot.json`: a file changed or
  taken from another save stops the run, and the clients' process reads it again, bound to the snapshot the run
  verified. To save without the clients, then replay offline:

  ```
  npm run check:clients -- --published data/published/v3 --header-only --out <folder>
  npm run check:clients -- --dataset <folder>/providers.dev --gateway-answers <saved answer>
  ```

  The first run reads no gateway, so its folder has no `provimux-entries.json`: the replay's gateway answer is supplied
  apart (a saved protocol-3 list, or another run's `provimux-entries.json`). A save from an API with `--header-only`
  holds no Pi models (only a full run fetches Pi's catalog), so in full it has
  no route of a Pi model with no entry; a save of `--published` holds this repository's.
- **A folder saved before `snapshot.json`:** refused, exit 2, with `--header-only` too, as is a save cut short. Its
  `entries.json` and `readings.json` state no snapshot, so nothing shows they are of one generation, and nothing
  converts it. Save the publication again as above (or with `--api <url>` instead of `--published`) and replay the new
  folder. That is the publication as it is now, not the one the old folder held. An old `provimux-entries.json` is
  still read by `--gateway-answers`.
- **The report:** a header (the API's version and contract, the dataset, what the gateway served, the clients'
  commits, the `examples.json` checksums, the Provimux names line with its source, the rows no route reads, the rows
  with `adds: null`, each Pi column's coverage, the request facts, the cases at each later dated price); then the
  failing differences per group and column, the counts by kind, the subscription entries no route reaches, and one
  line per difference.
- **The exit code:** 1 where a difference fails, a pinned `examples.json` differs, the Provimux names column is
  unavailable or empty, or a Pi column's coverage fails; 2 where the run could not be made (answers or a save refused,
  a gateway file of no known form, a checkout, file or function missing, a client value it reads missing or malformed,
  an `--only` with no route, a gateway that stops, an output it cannot write); else 0. `--gateway`, to read a user's
  own running gateway, is not built.

## Deploying to Cloudflare

The site is one Cloudflare Worker with static assets, on the Workers Paid plan. Every page is a file made when the
site is built; the API answers from the index in the Worker's own bundle. A deploy puts the Worker, its bundle and the
files live together, as one version (`docs/design/static-at-deploy.md`).

### How the site is built

`npm run build` is four steps (`package.json`), the same on a laptop, in `Check` and in `Publish`:

1. `npm run data` (`scripts/build-data.ts`) validates the OpenAPI v3 document, resolves the dataset into `data/published/`
   (including the full build-time bundle under `data/published/bundle/` for page generation), and places the Worker's four
   generated modules into `worker/generated/` (`scripts/lib/bundle-files.ts`): `meta.txt` (dataset metadata for headers,
   `NOTICE.txt` and `llms.txt`), `v3-meta.txt` (`/api/v3/meta`, served as is), `index.txt` (the unified `WorkerIndex`
   combining provider headers with `origin`, v3 entry summaries in default order, and per-entry query, rank and slab
   metadata; `src/core/v3/worker-index.ts`), and `summaries.bin` (the trimmed 16-field `CatalogRow` JSON byte slab, never
   parsed, served on `/_catalog/entries`). It stops, and publishes nothing, where the data breaks a rule.
2. `npm run build:site`: Astro builds the shell every page is drawn into, the reference documents, the articles and
   the three product sites into `dist/`; `scripts/finalize-site.ts` checks each compiled article and writes the product
   sites' markdown and `llms.txt`. Astro enumerates no entry, provider or model.
3. `node scripts/build-pages.ts` places the publication's files at `dist/data/` (and `/api.json.deflate`), with no
   snapshot folder and no pointer: nothing needs pinning when the Worker and its files go live at once. It then writes
   every page of the sitemaps and its markdown twin (`entries/{provider}/{model}.html` and `.md`,
   `providers/{id}/index.html` and `index.html.md`, and so on, ids unencoded), `404.html`, the sitemaps at the root,
   `/llms.txt` and `_headers`. Each page is made from the API's answers (`renderPage` in `src/core/pages.ts`, over
   `handleApi`, in one process, over the same bundle the Worker answers from), once, as HTML and as markdown. The
   articles are the one kind of page that is not: authored text that reads no dataset and has no path in the API,
   compiled by step 2 and set into the same shell here (`/articles/`, each `/articles/{slug}/`, their twins and the
   feed `/articles/feed.xml`; `src/core/articles.ts`). The working-day benchmark's pages are made here like every
   page of the data (`/benchmarks/working-day/`, its methodology, and a page per run of the API's index). So is the
   proof table, `/docs/proof/` ("How we know"): `buildProofDataset` (`scripts/lib/proof-dataset.ts`) reads the
   build-time publication data for the providers of the proof scope; `buildProofReport`
   (`src/core/v3/proof-report.ts`) makes the report and `proofHtml`
   (`src/core/proof-view.ts`) the page, with no number or status of its own; its rows are narrowed by the stylesheet
   alone (radio buttons and `:has()`), with no script. The page states the dataset version it reports on and no
   publication time. None of these modules is imported by the Worker (`tests/proof-page.test.ts`). The pages
   and sitemaps of an earlier build go first, so a provider, model or entry that left the data has no file. The step
   states how many pages, how long it took and the most memory it held. Two files that would have one address (an
   entry whose id ends in `.md` or `.html`, or two ids that differ only in case) stop the one that came second, not the
   build: the page keeps its address, the other file is left out, and `/api/v1/meta` lists a `page-address-taken`
   warning.
4. `node scripts/count-files.ts`: the file count, worker-first routing gate (see [Run it](#run-it))
   and the size of the Worker's bundle measured from Wrangler's dry run (`--outdir` and `--metafile`): uncompressed
   (warning from 56 MiB / 57,344 KiB, stop at 64 MiB / 65,536 KiB — Cloudflare's sole binding Workers size limit across
   Free and Paid, verified 2026-12-08; Cloudflare retired the old 3 MiB compressed limit), single-stream gzipped
   reported for observability (soft warning only from 1,536 KiB, never stops the build), `index.js` code (warning from
   96 KiB, stop at 128 KiB), and zero `node_modules/` inputs in the metafile (`docs/design/worker-bundle-reduction.md`,
   section 8). `node scripts/compare-api.ts` records and checks every Worker answer over one publication (`record` /
   `check`) so bundle changes prove zero diff on `/api/v3/*`.

To see a change of templates or data, run the whole `npm run build`: the pages are made of both.

A page carries nothing that changes with every publication (`docs/design/static-at-deploy.md`, section 1): the
dataset version, the publication time, the models.dev commit, when Pi's catalog was last checked and a failed import
(of models.dev or of Pi's catalog) are in the home page's footer and in `/api/v1/meta` only. Every non-home footer
links only to `/#dataset`; source marks use each entry's models.dev, providers.dev or Pi last-changed date. So the
same data and templates give the same page whenever they are built, while Pi's import fails too (`tests/pages.test.ts`,
"two builds of one dataset"), and a deploy uploads only the files that changed. One thing a page works out is by the
day it is built: which providers.dev evidence is stale (`stale_after_days`). The deploy gate therefore deploys the
first scheduled run of a UTC day even when it found nothing new (see [Syncing](#syncing)).

### How the site is served

`wrangler.jsonc` gives the Worker the folder `dist/` as its files (`ASSETS`), with `not_found_handling: "none"`,
`html_handling: "auto-trailing-slash"` and a positive-only 44-pattern `run_worker_first` list matching `WORKER_FIRST`
in `src/core/served-pages.ts` (`docs/design/dynamic-markdown-twins.md`, section 5):

- **Cloudflare's file layer, without the Worker:** existing files under the six `FILES_FIRST` folders — the pages of
  entries, providers and models, the lists `/providers/` and `/models/`, the articles (`/articles/`, each article, the
  feed and an article's pictures), the working-day benchmark's pages (`/benchmarks/working-day/`, its runs and its
  methodology), the markdown twins of all of these, and `/_astro/`. The other form of a final slash gets a 307, a method
  other than GET and HEAD gets a 405. These files are served on every host (`www`, plain http, the product sites) and
  each names `https://providers.dev/…` as its canonical address. A product site must therefore never have a page under
  `/entries/`, `/providers/`, `/models/`, `/articles/` or `/benchmarks/` (`tests/served.test.ts` holds `wrangler.jsonc`
  to `WORKER_FIRST`, and `scripts/lib/worker-first.ts` fails the build if any file outside `FILES_FIRST` is uncovered).
- **The Worker** (`worker/index.ts`, `worker/app.ts`) answers every `WORKER_FIRST` address and every missing address
  under the six folders: `www` and plain http, the product sites, the addresses that moved to a product site and
  `/entry?ref=…` (each a 301); the API, `/api.json` and `/data/…`; the pages whose
  address another host also has, the home page, `/evidence/`, `/calculator/` and `/docs/…` (`WORKER_PAGES` in
  `src/core/served-pages.ts`), each its built file passed through, in markdown too for `?format=markdown` and an
  `Accept` header that asks for it; the sitemaps and `/llms.txt`, built files passed through with the publication's
  headers; `/.well-known/api-catalog`; and `404.html` (`no-store`, `X-Robots-Tag: noindex`) for anything else. It renders
  no page.
- **The API** answers from the bundle, loaded when the isolate starts: a query runs over the rows, and an answer
  copies the summaries it gives as bytes. The rest is a file of the build read through `ASSETS`: an entry in full
  (from its shard of at most 40 entries), the listings, the full view of a provider, the evaluations, the corrections
  and the exports, passed on unparsed where the answer is the file. Every read of `ASSETS` is a subrequest, and Cloudflare allows 50 in one request; `tests/work.test.ts` asks
  every route through the Worker and holds each to a few reads and a small parse.
- **Headers.** `_headers`, written by the build, reaches every file, whether the file layer serves it or the Worker
  passes it through: `X-Content-Type-Options: nosniff` and `Content-Signal: search=yes, ai-input=yes, ai-train=yes` on
  all; `/_astro/` (Astro's files, named by a hash of their content) `public, max-age=31536000, immutable`; the three
  families `public, max-age=300, stale-while-revalidate=3600` and `X-Dataset-Version`; each twin a `Link` to its page
  as canonical. The Worker gives what it answers from the publication (the API, its pages, the sitemaps, `llms.txt`)
  the same five minutes, and its errors `no-store`; where the bundle cannot be read it answers 503 with
  `Retry-After: 300`. No time of the publication is in `_headers`: only the home page and its twin change between two
  builds of the same data.
- **Nothing is kept between deploys.** The Worker keeps no answer, and Cloudflare caches none of its answers on these
  custom domains: the request after a deploy is answered by the new version, its bundle and its files together
  (`tests/cache-control.test.ts`). A browser that receives rows from a newer publication than its page reloads the
  page. No public request imports upstream data.

### Hosts and redirects

The site has one address, `https://providers.dev`. `wrangler.jsonc` attaches five custom domains to the Worker,
`providers.dev`, `www.providers.dev`, and three products' own sites, `provimux.providers.dev`,
`pi-cache-keeper.providers.dev` and `teamvssolo.providers.dev` (below), and turns off the `workers.dev` address and
the preview URLs:

```jsonc
"routes": [
  { "pattern": "providers.dev", "custom_domain": true },
  { "pattern": "www.providers.dev", "custom_domain": true },
  { "pattern": "provimux.providers.dev", "custom_domain": true },
  { "pattern": "pi-cache-keeper.providers.dev", "custom_domain": true },
  { "pattern": "teamvssolo.providers.dev", "custom_domain": true }
],
"workers_dev": false,
"preview_urls": false,
```

The Worker redirects, not the zone (no Cloudflare setting does it, so every deploy carries the redirects): a request
for `www.providers.dev`, over http or https, and a plain http request for `providers.dev` get one 301 to
`https://providers.dev` with the same path and query (`canonicalLocation` in `worker/app.ts`). It acts only on
requests from Cloudflare's edge, told apart by the `X-Forwarded-Proto` header the edge sets: `wrangler dev` with these
routes hands the local Worker `http://providers.dev/…` too, but no such header, so a local preview is never
redirected. HSTS is not set. The file layer answers before the Worker, so a page of the three families and `/_astro/`
are served on `www` and plain http as they are, each naming `https://providers.dev/…` as canonical.

**What crawlers are told** (`src/core/crawl.ts`, `src/core/pages.ts`):

- One address per page. A provider, a model, a list, the evidence page and a document end in `/`; an entry does not
  (`/entries/{provider}/{model}`). The other form of the final slash gets a redirect to it: a 307 from the file layer
  for the three families, a 301 with the query from the Worker for its pages. The canonical link of a page is built
  from the ids the API returns (`providerHref`, `modelHref`, `entryHref`), never from an address as it was asked.
- A list is one page, whatever the query in its address (`docs/design/static-at-deploy.md`, D2). `/` is page one of
  the catalog in the site's order; its script shows any other view (a filter, a sort, a later page) from the API, at
  once when the address names one. `/providers/`, `/models/` and `/evidence/` hold every row, with no paging. Each
  states its plain address as canonical, so an address with a query is a copy of it.
- `/calculator/` is one page for every entry (`docs/design/cache-calculator.md`): its file holds the form and the
  method and no number of the publication (`calculatorPage()` in `src/core/calculator-page.ts` takes no argument).
  Its script (`src/client/calculator.ts`, one file, held under 45,056 bytes and 18,432 gzipped by
  `tests/calculator-page.test.ts`) reads `/api/v3/entries` and `/api/v3/readings/{provider}` and works the totals out in the browser with
  `src/core/calc.ts`; the whole session is in the query, which the page's canonical leaves out. An entry's page
  links to it ("Estimate cache cost", `/calculator/?entry=…`) only where the build finds that the entry prices a
  cache strategy under the calculator's defaults, and prices it still when its turns are read from the cache
  (`pricesCacheStrategy`), never from a list of ids. Its search asks the entry list twice, the words typed and the
  first word as a provider id (`searchPaths`, `rankMatches` in `src/core/calc-url.ts`), so an entry is found by its
  id typed as `provider model` or `provider/model` whatever else the words match; the test finds every entry of
  the publication that way.
- The not-found page (`404.html`) has no canonical and says `noindex` in its robots meta; where the Worker answers
  a missing page it also sends `X-Robots-Tag: noindex`. The Worker answers 503 with `Retry-After: 300`, never kept,
  when its bundle cannot be read.
- Sitemaps: `/sitemap.xml` is an index of `/sitemap-pages.xml`, `/sitemap-providers.xml`, `/sitemap-models.xml` and
  `/sitemap-entries-{n}.xml` (5,000 addresses each), all at the root (a sitemap lists only addresses under its own
  folder). `scripts/build-pages.ts` writes them at the root of `dist/`, from the same index as the pages and beside them,
  and the Worker passes them through, so they change with the data and never list a page the build lacks. They have no
  `lastmod`: the data has no date at which a page last changed (an entry's `last_updated` is models.dev's, and a
  provider's page changes when an entry comes or goes). Each address is the page's canonical one; `tests/crawl.test.ts`
  asks every address of the fixture's sitemaps for its canonical, checks that each has its page file and its twin, and
  the counts of the build's sitemaps against its meta. The published articles have a sitemap of their own once there
  is one, `/sitemap-articles.xml`, and there each has a `lastmod`: an article does say the day its text last changed.
  A draft is in none, and in no deployed build at all. Once the working-day benchmark is listed (`WORKDAY_LISTED`,
  `src/core/crawl.ts`), its runs have `/sitemap-benchmarks.xml` and its index and its methodology are in
  `/sitemap-pages.xml`; until then none of its pages is in a sitemap. The product sites keep their own static
  `sitemap.xml`.
- `robots.txt` on each host (`public/robots.txt`, `public/provimux/robots.txt`, `public/pi-cache-keeper/robots.txt`):
  one group for every user agent, `Allow: /`, no `Disallow`, the content signals `search=yes, ai-input=yes,
  ai-train=yes` (search, AI input and AI training are all allowed), and the host's `Sitemap:`. Views of the catalog
  are kept out of the index by their robots meta, not by robots.txt, which would also keep crawlers from the API's
  searches and from the pages of a list. `tests/crawl.test.ts` holds each file to that and follows its `Sitemap:` line
  on the build.
- Titles and descriptions (`src/core/page-meta.ts`) are made from the API answer the page prints, and say no more than
  the page: "at least" where a value is a lower bound, "unknown" where no source states one (never 0), the API list
  price of another entry where a subscription shows one, "not all sources agree" where the page warns. An entry's
  title is its name, the model id in brackets unless the id is the name written another way (case, and spaces,
  hyphens, underscores, colons and slashes; a dot counts), and the provider, which comes before the id where the title
  would pass 70 characters; a model's title leaves out its id on the same terms, also where the id is the name after
  the lab's id. The two cache lifetimes are said as the tiles show them ("prompt cache lifetime unknown" where both
  are unknown, "5 min (short), long lifetime unknown" where one is). No two pages share a title or a description,
  whatever an import brings, and no rule for them can stop a build: a page writes its own among those of its group,
  which it reads from the API (an entry: the entries of its provider whose name begins with the same word; a model: the
  models whose name does), and where the short form would give two of them one text, those take the id in brackets
  (then a number after it). A provider is named by its id where its name would make two pages one (two providers of
  one name). The reasoning is at UNIQUE in `page-meta.ts`; `tests/seo-meta.test.ts` checks it on the whole build and on
  a build with ids that differ only in case or a separator, providers of one name and names holding " at ". The
  module owns the whole title, " · providers.dev" included: `<title>`, `og:title`, `twitter:title`
  and the page's name in its structured data are one string.
- Structured data (`src/core/structured-data.ts`): JSON-LD in the page's head, from the same answer. The home page
  holds the publisher (`Organization`, `https://providers.dev/#organization`), the site (`WebSite`) and the catalog
  (`Dataset`, with its two JSON downloads and the version of the publication); a list is a `CollectionPage`; a
  provider, a model and an entry are a `WebPage` with the `BreadcrumbList` of the trail shown above its h1; the
  methodology, contributing and API pages are a `TechArticle` (the API's names `WebAPI`, by its guide and its OpenAPI
  document, never `/api/v1/`, which answers 404); licensing is a `WebPage`. No rating, review, offer, search action,
  date or person: a price on an entry is a provider's list price, not an offer, and the data has no date at which a
  page changed. One exception: an article is an `Article` by the owner (`Person`, Gabriel Voicu), with the day it was
  published and the day its text last changed, on a `WebPage` with its trail; `/articles/` is a `CollectionPage`; a
  draft has none. The product sites carry a `WebSite`, a `SoftwareApplication` (free, MIT, no offer) and its
  `SoftwareSourceCode`, crediting the project each is built on. Error pages have none.

**What agents are given** (`src/core/agents.ts`, `src/core/markdown.ts`, `src/core/product-agents.ts`):

- Every page has a markdown version: `index.html.md` after an address that ends in `/` (`/index.html.md`,
  `/providers/anthropic/index.html.md`, `/models/openai/gpt-6.1-terra/index.html.md`, `/evidence/index.html.md`,
  `/docs/methodology/index.html.md`), `.md` after an entry's address (`/entries/anthropic/claude-opus-5-5.md`). A
  list's markdown is the whole list, as its page. The pages the Worker answers (`/`, `/evidence/`, `/calculator/`, `/docs/api/`,
  `/docs/methodology/`, `/docs/licensing/`, `/docs/contributing/`, `/docs/proof/`: `WORKER_PAGES` in `src/core/served-pages.ts`) also answer in markdown at their own address to `?format=markdown` and to an `Accept` header that names
  `text/markdown` with a quality above 0 and not below that of `text/html` (in either order; `*/*` alone, no header,
  or `text/markdown;q=0` get HTML), with `Vary: Accept`. A page of an entry, a provider or a model is a file served
  without the Worker, so it answers in HTML only; its markdown is at its own address, named in the page's head
  (`docs/design/static-at-deploy.md`, D1). An address that is a page of its own stays that page: an entry whose id
  ends in `.md` keeps its address, and the entry whose `.md` address that would be has no markdown version (its
  page names none). No `index.md` aliases and no `llms-full.txt`.
- The markdown is the page: `renderPage` makes the HTML page, then writes its `<main>` and its footer as markdown,
  after a few lines of front matter (title, description, `canonical`); the build writes both files. The publication
  it is of is in the answer's `X-Dataset-Version`. Every word, figure and label is the page's, in its order: "at least", Measured,
  documented, "API list price of", In plan, Unknown, the warnings and each source's value in them, the evaluations
  and their dates. What it leaves out is not text of the page: forms, buttons, drawings marked `aria-hidden`, what
  the page hides, and the raw JSON a page folds away that the API serves whole ("Show the full entry as published",
  and the schemas of the API guide); the markdown links the API. Links are the page's, written in full; a provider's
  markdown links an entry only where the page does, where the entry exists. `tests/agents.test.ts` reads each page and
  its markdown apart (`tests/page-text.ts`, which shares no code with the converter) and compares them character by
  character outside tables and cell by cell inside, on every entry, provider and model of the build in `dist/`.
- A markdown answer is `text/markdown; charset=utf-8`, with `Link: <its page>; rel="canonical"` (search engines show
  the page, not its copy; the markdown stays open to every crawler and agent; `_headers` gives it to a twin served as
  a file, the Worker to those it passes through), the page's `Cache-Control` and its own `ETag`. Every page answer
  carries `Content-Signal: search=yes, ai-input=yes, ai-train=yes`; an HTML page names its markdown version and
  `/llms.txt` in its head (`rel="alternate" type="text/markdown"`, `rel="describedby"`), and a page the Worker passes
  through names them in its `Link` header too. The home page and the API guide also name the OpenAPI document
  (`service-desc`), the guide (`service-doc`) and the API catalogue in their `Link` header.
- `/llms.txt` on providers.dev is written by the build from the publication (`src/core/llms.ts`): what the site is,
  the dataset's version and counts, the API's documents, an entry and a model of the publication as examples (so every
  link answers), the docs, the published articles with their feed, and the lists in markdown, and the products' own
  files. It is stored without the publication
  time, which the Worker writes in as it passes the file on. `/.well-known/api-catalog` (RFC 9727,
  `application/linkset+json`) names `/api/v1/entries` as the API, with the OpenAPI document as `application/json`
  and the guide; `/api/v1/` itself answers 404 and is named nowhere. No answer of `/api/v1` changed.
- The product sites: `scripts/finalize-site.ts` writes `index.html.md` beside each built page (from the page as built,
  so it cannot fall behind it) and the site's `llms.txt`. A picture's words keep no e-mail address of a sample screen
  (`pictureWords`). The Worker serves them with their types, the same headers and the same negotiation.

**Provimux's site, `https://provimux.providers.dev`.** Two static pages, `/` and `/support/`, built by Astro from
`src/pages/provimux/` into `dist/provimux/` with their own layout (`src/layouts/Provimux.astro`) and files
(`public/provimux/`: the console screenshots, icons, `robots.txt`, `sitemap.xml`, and the link preview `og.png`, a
1280 x 640 screenshot of `scripts/provimux-og-card.html`, which says how to make it again; its words are the home page's,
and the layout's `og:image:alt` repeats them). They read no dataset. On that host
the Worker serves `dist/provimux/` as the root and nothing else: no API, no providers.dev page; any other address gets
the site's own page with status 404, and plain http at the edge goes to https (`src/core/provimux-site.ts`, with the
rules every product site shares in `src/core/product-site.ts`; a page's markdown version, `index.html.md` beside it,
is served as a file before any address is given its missing slash). On
providers.dev, `/support/` and `/docs/support/` get a 301 to `https://provimux.providers.dev/support/`, and anything
under `/provimux/` a 301 to the same path on the subdomain, so the build is never a page of providers.dev. The support
text is one component (`src/components/provimux/SupportBody.astro`), also published as `/api/v1/docs/support`. To
preview the subdomain locally: `CHOKIDAR_USEPOLLING=1 npx wrangler dev --port <port> --local-upstream provimux.providers.dev` (a second
preview at the same time needs its own `--persist-to` folder).

**pi-cache-keeper's site, `https://pi-cache-keeper.providers.dev`.** One static page, `/`, built the same way from
`src/pages/pi-cache-keeper/` into `dist/pi-cache-keeper/`, with its own layout (`src/layouts/PiCacheKeeper.astro`),
stylesheet (`src/styles/pi-cache-keeper.css`) and files (`public/pi-cache-keeper/`: icons, `og.png`, `robots.txt`,
`sitemap.xml`). Its text is taken from pi-cache-keeper's README as released, its commands from that README's "Commands"
section; its terminal pictures are that README's sample sessions and the sample output of `/cache-keeper` there, drawn as
text. Provimux's site says what pi-provimux's commands do from pi-provimux's README in the same way. On that host the Worker serves `dist/pi-cache-keeper/` as the root and nothing else, by the same rules
as Provimux's site (`src/core/pi-cache-keeper-site.ts`); on providers.dev anything under `/pi-cache-keeper/` gets a 301
to the same path on the subdomain. Preview: `CHOKIDAR_USEPOLLING=1 npx wrangler dev --port <port> --local-upstream pi-cache-keeper.providers.dev`.

**Team vs Solo's site, `https://teamvssolo.providers.dev`.** The results of the Team vs Solo
benchmark: one written request given to one coding model alone and to a chief model with workers, scored by hidden
checks, with each run's price at list prices and its time. Only results and method are published; the benchmark's code,
requests and checks are not in this repository. Astro builds the site from `src/pages/teamvssolo/` into
`dist/teamvssolo/` with its own layout (`src/layouts/TeamVsSolo.astro`), stylesheet (`src/styles/teamvssolo.css`),
components (`src/components/teamvssolo/`) and files (`public/teamvssolo/`: icons, `og.png`, `robots.txt`). Its pages: `/`
(the answer for the first test, in a sentence and a board, once there are results), `/results/` (every setup across the tests),
`/results/<test>/` (a test's board, its parts and every run), `/runs/<run id>/` (one run: models, effort, tools and
versions, tokens, price, time, score by part, whether it counts), `/tests/` and `/method/`. On that host the Worker
serves `dist/teamvssolo/` as the root by the rules of the other product sites (`src/core/teamvssolo-site.ts`); the pages
of a test and of a run are told by the shape of their address (`families` of a `ProductSite`), and
`scripts/finalize-site.ts` writes each page's markdown and the site's `sitemap.xml` from the pages the build has.

- **One file of data.** `data/teamvssolo/results.json` is the benchmark's built file as it publishes it
  (`team-vs-solo-results-v1`, its `runs` records of `team-vs-solo-record-v1`), copied whole and never edited here.
  `src/core/teamvssolo.ts` checks the keys the pages read (`ResultsSchema`: a file it cannot read stops the build and
  names the key), groups the runs into boards and holds the plain words for every fixed word of a record. A page works
  out three things and says so on `/method/`: the middle run of a setup's ranked runs, the order of rows, and which
  teams passed at least as many cases as the best solo in every check. A run that is not ranked is listed and never counted.
  Only the tests are shown (`suite.domain` `backend`, `fullstack`, `frontend`, `design`), never the benchmark's trial
  suites.
- **No results until the first round is complete.** While `data/teamvssolo/results.json` is absent, the front page
  and `/results/` say that the first round is being played and that its results appear when it is complete; no page of
  a test's results or of a run is built, and `/method/` leaves out how the pages count. The question, the method with
  its limits and the tests are there. Results come with one commit: the benchmark's built file at
  `data/teamvssolo/results.json`, a name and an entry for any new model (`MODELS`), a paragraph for any new test
  (`TESTS`) and a label for any new check (`CHECK`).
- **No sample is published.** A file is taken as results only when `built_from.commit` is a commit,
  `built_from.dirty` is false and no run's `round` is missing or begins with `sample` (`isSample`); any other file at
  `data/teamvssolo/results.json` stops the build (`readResults`, `src/core/teamvssolo-data.ts`).
  The tests make their own records, with made-up names and numbers (`tests/teamvssolo-site.test.ts`).
- **The route.** `wrangler.jsonc` has `{ "pattern": "teamvssolo.providers.dev", "custom_domain": true }`, as the other
  product sites have theirs; the deploy attaches the custom domain (its token needs the right to edit the zone's Workers
  routes and custom domains). providers.dev's `/llms.txt` lists the site under Optional, beside Provimux and
  pi-cache-keeper (`LLMS_PRODUCTS` of `src/core/llms.ts`).
- Preview: `CHOKIDAR_USEPOLLING=1 npx wrangler dev --port <port> --local-upstream teamvssolo.providers.dev`.

### Deploying

A deploy takes its credentials from the environment, never from a file: `CLOUDFLARE_API_TOKEN` (an API token that
can edit Workers scripts and their routes and custom domains on the zone) and `CLOUDFLARE_ACCOUNT_ID`. By hand:

1. `npm run build`
2. `CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… npm run deploy` (try `npx wrangler deploy --dry-run` first)

Wrangler uploads only the files Cloudflare does not hold yet, and the Worker with its bundle; the version goes live
whole. The scheduled workflow uses the same token, from the repository secrets `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` on GitHub, which are set, so each run that the gate lets through deploys (`wrangler deploy
--message "commit <sha>"`). Without them it would build and test but not deploy. It runs on GitHub only: its job has
`if: github.server_url == 'https://github.com'`, so a mirror that reads `.github/workflows/` would skip it. The
Forgejo server holding a copy of the repository does not read that folder at all: it runs only
`.forgejo/workflows/` (see [Syncing](#syncing)). Only GitHub commits the daily snapshot of the sources.

The site is live at `https://providers.dev`; a change reaches it only through a deploy (the `Publish` run that a
push to `main` on GitHub starts, or `npm run deploy` by hand), never by editing a local file. After a deploy, a
browser or another cache may keep an answer for its advertised time (300 seconds, served stale while it checks again
for up to an hour); `/_astro/` files never change under their names. To roll back a bad live version (`npx wrangler
deployments list`, then `npx wrangler rollback --message "…"`), verify edge responses, and prevent the next scheduled
`Publish` from re-deploying it, see [`docs/rollback.md`](./docs/rollback.md).

## Contributing

Anyone can propose a correction, a missing provider or model, a measurement or a request for one, with its evidence.
providers.dev takes no payment for listing, correcting or measuring an entry. How it works, and what each kind of
contribution needs: [providers.dev/docs/contributing](https://providers.dev/docs/contributing/) (the same text is
`src/pages/reference-content/docs/contributing.astro`); the essentials are in [`CONTRIBUTING.md`](./CONTRIBUTING.md).
A pull request writes the change as in [Authoring](#authoring); `.github/workflows/check.yml` builds and checks it.
Commit messages carry no links to agent sessions: install the hook that removes a `Claude-Session:` line once per
clone, with `ln -sf ../../scripts/commit-msg .git/hooks/commit-msg`.
For what does not fit an issue: [office@providers.dev](mailto:office@providers.dev).

## Licensing

- Code, our additions and our corrections: MIT, see [`LICENSE`](./LICENSE).
- The imported baseline: models.dev, MIT, Copyright (c) 2025 models.dev. The full text is in
  [`LICENSES/models.dev-MIT.txt`](./LICENSES/models.dev-MIT.txt) and ships with the dataset as
  `/data/LICENSE-models.dev.txt` and `/data/NOTICE.txt`.
- Pi's model catalog: Pi (https://github.com/earendil-works/pi), MIT, Copyright (c) 2025 Mario Zechner. The full text
  is in [`LICENSES/pi-MIT.txt`](./LICENSES/pi-MIT.txt) and ships with the dataset as `/data/LICENSE-pi.txt`; `/data/NOTICE.txt`
  names it. Every `providers_dev.pi` block is Pi's.
- In the data, everything else under `providers_dev`, every entry with `providers_dev.origin: "added"` and every field
  listed in a `providers_dev.provenance` array is ours; the rest is models.dev's.

providers.dev is not affiliated with or endorsed by models.dev, Pi or any provider it lists.
