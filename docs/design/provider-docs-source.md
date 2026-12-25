# The provider's own documentation as a source

Status: accepted on 2026-12-02. The four points below were decided as proposed: one source name, `provider-docs`, with
the set's id (`anthropic-docs`) in the data and in `/api/v1/meta`; the order measured, providers.dev, provider-docs,
models.dev, pi.dev; a value the live page contradicts is withdrawn and the deploy never fails (task A2); and the
source ships with read dates only, without the check of the live pages (A2) or Claude Code's pages (A3). Task A1 is
built (API 1.27.0); what it found that this text did not foresee is in "As built", at the end. Spec `provider-docs-source`, PDS-01. Written against the site's `origin/main` at `d3b027d` (API 1.25.1), the
published dataset `e3922d25a7dbf33c` of 2026-12-02, the models.dev import of 2026-12-01, and Anthropic's pages as they
were served on 2026-12-02. `main` has since moved to `9041f71` (API 1.26.0, the working-day benchmark); that commit
touches no file this design rests on, and takes the version number: this design's step is 1.27.0.

It adds a source to `design/sources-side-by-side.md` (the safe values and `agreement`), follows the pattern of the
check of Devin's models page (AGENTS.md: "a check, never a source"), and changes nothing of
`api-answers-first.md`: the readings keep their shape.

## Why

The owner (2026-12-02): "For Claude we have also official docs, can't we add some data from there?"

Today the four Anthropic entries and the four Claude-subscription entries take their price, context window and maximum
output from models.dev: `safe.price.source: "models.dev"`, `provenance: []`. The provider's own pages say the same
numbers, and the site does not say so. A first-party statement with its page and date is worth more than a
second-hand one, and the reliability proof asks for exactly that ("the provider's own pricing page, URL and date").

## The design in short

- **A hand-kept, dated file is what is published.** `data/authored/provider-docs/anthropic.yaml` holds what
  Anthropic's pages state, in the pages' own rows, each value with its page and the day it was read.
- **A reader of the live pages only checks the file.** It runs in every sync. Its numbers are never published. It can
  do one thing to the data: **withdraw** a value of the file that the live page now contradicts, so that the next
  source (models.dev) gives the value until a person corrects the file. The worst a mis-read can do is put an entry
  back to what it shows today, with a warning.
- **A fifth source, `provider-docs`,** between `providers.dev` and `models.dev` in the one order of `safeValues`. Its
  statement stands beside models.dev's in `sources`, with the page in `evidence_url` and its date. `agreement` is
  worked out as today, with no new rule.
- **No number changes on the day it ships.** Every value Anthropic's pages state for the eight entries equals what is
  published now (checked below). What changes is whose statement it is. The readings do not change by one byte, so no
  client changes at all.

## What the chief has to decide

1. **One source name for every provider: `provider-docs`** (decision D2), not `anthropic-docs`, `openai-docs`, … as
   values of the API. The set of pages is named in the data (`anthropic-docs` is the file's `id`, shown in
   `/api/v1/meta`), and the statement's `evidence_url` says which page. The cost of the other choice: an enum value, a
   minor version and a change in every client that lists the sources, once per provider.
2. **A correction by hand still comes before the docs** (D3): measured, `providers.dev`, `provider-docs`,
   `models.dev`, `pi.dev`. The spec's order names measurements and the docs; it does not place an override. An
   override is the one way to say "this page is wrong" or "publish as unknown", so it has to win. No Anthropic entry
   has an override of a limit or a price today, so nothing shows of it now.
3. **A contradicted value is withdrawn, and the deploy never fails** (D7). The other choices are worse: a check that
   only warns keeps publishing an old price above models.dev's newer one; a check that fails the Publish lets a
   reworded page at Anthropic stop every deploy of providers.dev.
4. **Before Sunday 6 December the source ships with read dates; the automatic check may follow** (section 6). The
   proof's cells need the page and the date, which the file gives. The check is the larger half of the work.

## What was found

**F1. Nothing disagrees today.** For the four entries (`claude-fable-5-2`, `claude-opus-5-5`, `claude-sonnet-5-5`,
`claude-haiku-5-5`), Anthropic's pages of 2026-12-02 and the models.dev import of 2026-12-01 state the same input,
output, cache read, 5-minute and 1-hour write prices, the same two rows by prompt length for Haiku 5.5, the same fast
mode factor (2), US-only factor (1.1) and batch factor (0.5), web search at $10 per 1,000, a 1M context window, 128K
maximum output, a 512-token cache minimum and 4 breakpoints. The same holds for the other eleven Anthropic models
models.dev has, which are not entries: 137 comparisons over the saved pages, none different. PDS-03 checks the four
again, value by value, by eye.

**F2. Anthropic's pages serve clean markdown.** Every page answers at its address with `.md` added
(`text/markdown`, a front matter with `title` and `url`). The tables are plain pipe tables with stable headings. One
page has already moved: `…/docs/en/about-claude/models/overview` redirects to
`https://platform.claude.com/docs/en/models/overview`. The check must say "moved", not fail.

**F3. Each model has a page of its own** (`…/docs/en/models/opus-5-5/overview`) that states the API id, the five
prices, the context window, the maximum output and the cache minimum. So a model's record names its own page, and no
display name ("Claude Opus 5.5") has to be matched to an id by guesswork: the pricing page names models only by
display name.

**F4. The same number is on several of Anthropic's pages** (the price table is on the pricing page, the prompt
caching page and the model page). The file names one page per value; the check may read the others as a cross-check
and warn where Anthropic's own pages differ.

**F5. A reading names no source.** `window.from` is `safe` or `listing`; a price row has no source field. So
requirement 4 ("no client change beyond the source name") is met with no client change: the source name is in
`safe.<quantity>` of the summaries, which the proof and the pages read, and not in the readings.

**F6. The batch rule is published with a condition no reader can apply.** models.dev's `{"batch": {"equals": true}}`
becomes `when: { kind: "unknown", raw: … }` (`conditionOf` in `src/core/policies.ts` knows no `batch`). The rate is
there (`resulting_rates`), the condition is not. Outside this design; one allowed value (`request.batch`) would fix
it. Cost: a minor version. Buys: batch prices a client can use.

**F7. `other` of a price is compared with rule ids and positions.** `priceClash` compares `other` with
`sameReading`, which is JSON equality, `id` and `source_path` included. A reorder of models.dev's multipliers would
read as a disagreement. This design depends on it less than it could (D4 writes the multipliers in models.dev's
order), but the clean fix is to compare the rules without `id` and `source_path`. Cost: a few lines and a test.

**F8. The pages may refuse a fetch from GitHub's runners.** They are behind Cloudflare and set a bot cookie. From
this computer they answer a plain `curl`. If the Publish runner is turned away, every page is `unreadable` and
nothing is ever confirmed: the first run of the check in the workflow has to be looked at (task A2).

---

## 1. How the source is read (D1)

**Decided: a curated, dated file, checked against the live page by a script. Not a parse on each sync, and not
"both" as two sources.** There is a parser, but only inside the check.

Why not a parse that publishes: a page is prose and tables for people. A column added, a footnote mark in a cell, a
row split in two (as Haiku 5.5's is today), and a parser either stops or, worse, reads a number into the wrong
field. A wrong price published under the name of the provider's own page is the worst outcome this site has. The file
makes a person the one who reads a page into a value, once, and makes a machine the one who notices the page moved.

What each side may do:

| | publishes a value | withdraws a value | warns |
|---|---|---|---|
| the file (`data/authored/provider-docs/<set>.yaml`), edited by a person | yes | by leaving it out | |
| the check (reader of the live page) | **never** | yes, where the page states another value | yes |

### The file

One file per set of pages. YAML, checked by a Zod schema at build, as every authored file. The values are written as
the page prints them, row by row, so that the check is an equality and the review (PDS-03) is done by eye:

```yaml
id: anthropic-docs
name: Anthropic's documentation
providers: [anthropic]            # the providers whose entries this set speaks for
pages:
  pricing:
    url: https://platform.claude.com/docs/en/about-claude/pricing
    read: "2026-12-02"            # the day a person read the page into this file
  prompt-caching:
    url: https://platform.claude.com/docs/en/build-with-claude/prompt-caching
    read: "2026-12-02"
  opus-5-5:
    url: https://platform.claude.com/docs/en/models/opus-5-5/overview
    read: "2026-12-02"
models:
  claude-opus-5-5:                # the entry's model id; the model's page states it ("Claude API | claude-opus-5-5")
    row: Claude Opus 5.5          # its name in the pages' tables
    limits:
      page: opus-5-5
      context_window: 1000000     # "Context window | 1M tokens"
      max_output: 128000          # "Max output | 128K tokens"
    price:
      page: pricing
      rows:                       # "Model pricing": one row, or one per prompt length
        - { input: 4, output: 20, cache_write_5m: 5, cache_write_1h: 8, cache_read: 0.20 }
      fast: { input: 8, output: 40 }          # "Fast mode pricing"
      batch: [{ input: 2, output: 10 }]       # "Batch processing"
      us_only: 1.1                            # "Data residency pricing", a quote (below)
      web_search_per_1000: 10                 # "Web search tool", a quote
    cache:
      page: prompt-caching
      min_tokens: 512
      max_breakpoints: 4
      lifetimes: [5m, 1h]
      default: 5m
  claude-haiku-5-5:
    row: Claude Haiku 5.5
    price:
      page: pricing
      rows:
        - { prompt_up_to: 100000, input: 0.10, output: 0.50, cache_write_5m: 0.125, cache_write_1h: 0.20, cache_read: 0.01 }
        - { prompt_over: 100000, input: 0.50, output: 2.50, cache_write_5m: 0.625, cache_write_1h: 1, cache_read: 0.05 }
      batch:
        - { prompt_up_to: 100000, input: 0.05, output: 0.25 }
        - { prompt_over: 100000, input: 0.25, output: 1.25 }
      us_only: 1.1
      web_search_per_1000: 10
quotes:                           # what a page says in a sentence, not in a table: kept word for word
  - page: pricing
    states: us_only
    text: >-
      For Claude 4.6 and later models, specifying US-only inference through the `inference_geo` parameter incurs a
      1.1x multiplier on all token pricing categories
  - page: prompt-caching
    states: max_breakpoints
    text: You can define up to 4 cache breakpoints
not_taken:                        # rows of the pages' tables that have no record here, each with its reason
  - rows: [Claude Opus 5, Claude Opus 4.8, Claude Sonnet 5, Claude Fable 5.1, Claude Fable 5]
    reason: Left out of the catalog by data/authored/catalog-rules.yaml; no entry.
  - rows: [Claude Mythos 5.2, Claude Mythos 5.1, Claude Mythos 5]
    reason: Limited availability; models.dev has no entry and none was added.
```

Rules of the file:

- **A record per published entry of the set's providers, and no other.** Four today. A model with no entry is named
  under `not_taken`, so that a row the page gains is seen as new.
- **Every value names its page; every page has `read`.** The schema refuses a value without a page and a page
  without a date (requirement 1).
- **What a page says in a sentence is a `quote`**, kept word for word. A value that rests on a sentence
  (`us_only`, `max_breakpoints`, the cache minimum's list item, the default lifetime) must have its quote; the schema
  refuses it otherwise.
- **A value the page does not state is not in the file** (requirement 5). No key, never `null`: `null` would read as
  "the docs say unknown", which they do not.

---

## 2. The data model

### D2. The source's name and place

`VALUE_SOURCES` (`src/core/safe.ts`) becomes

```ts
export const VALUE_SOURCES = ["measured", "providers.dev", "provider-docs", "models.dev", "pi.dev"] as const;
```

`provider-docs` means: the documentation of this entry's own provider. It states something only on an entry whose
provider is in a set's `providers`. It never speaks for a reseller: Anthropic's pricing page itself sends Bedrock and
Google-managed prices to AWS's and Google's lists, so `amazon-bedrock` and `google-vertex` entries get nothing from
`anthropic-docs`.

On a page, the source is shown by the set's `name` ("Anthropic's documentation"). AGENTS.md's wording rule gains it
as the fifth name.

### D3. How a statement is made, and its place among the others

The file's record of a model is compiled into the shape of an entry: `limit`, `capabilities.cache` and `cost` in the
models.dev v2 shape (D4). `readingOf` in `src/core/resolve/sources.ts` reads it, as it reads the imported and the
published entry: one reading of an entry, made a third time.

```ts
export interface SafeFacts {
  // … as today …
  /** The entry as its provider's documentation states it. Null = no set has a record for it. A quantity the record
   *  does not state, or that the check withdrew, states nothing (null), as on any reading. */
  documented: EntryReading | null;
  /** The page and the date of each quantity the documentation states. */
  documented_at: Record<SafeQuantity, Dated>;
}
```

`catalogStatements` and `safePrice` push one more item, between providers.dev's and models.dev's:

```
measured        the most direct measurement                                   (as today)
providers.dev   where the published entry differs from the imported one       (as today)
provider-docs   where `documented` states the quantity          evidence_url = the page, date = D6
models.dev      the imported entry                                            (as today)
pi.dev          laid on last by layPi                                         (as today)
```

Nothing is written into the entry: `limit`, `cost` and `capabilities` stay models.dev's, and `provenance` stays `[]`.
The docs are a statement beside the entry, like a measurement, not a correction of it. That is the difference from
Devin's limits, which are overrides and so `providers.dev`'s.

**A subscription entry** has the price of the API entry it refers to (`priced` in `resolve/entry-pricing.ts`). The docs'
price goes with the reference, exactly as models.dev's does today: `documented.price` of
`claude-subscription/claude-opus-5-5` is the docs' price of `anthropic/claude-opus-5-5`. Its limits get nothing:
Anthropic's API pages do not speak for a Claude login.

### D4. The file's rows as a `cost`

One pure function, `docsCost`, turns a record's price into models.dev's `cost` shape, so that `pricingOf`,
`priceParts` and `priceClash` need no second form of a price. It refuses rather than guesses:

| the file | the `cost` | refused (the build fails, naming the model) where |
|---|---|---|
| the first row | `text.input.price`, `.cache.read`, `.cache.write.5m`, `.cache.write.1h`, `text.output.price` | a part is missing |
| a row `prompt_over: N` | `overrides` with `when: { context: { gt: N } }`, as models.dev writes Haiku 5.5's | the rows' sizes do not join |
| `fast` | a multiplier `{ service_tier: fast }` with factor fast input / base input | fast output / base output is another factor |
| `us_only` | a multiplier `{ region: us }` | |
| `batch` | a multiplier `{ batch: true }` with factor batch input / base input | any batch row or part gives another factor |
| `web_search_per_1000` | `web_search.price` | |
| `audio_input: text` | `audio.input`, the text input with its cache and overrides, and an `audio` factor beside each `text` factor | the set is OpenAI's documentation |
| `audio_input: short_context` | `audio.input`, the first row's input and cache read only (no write, no override), and an `audio` factor beside each `text` factor | the set is not OpenAI's documentation |

The multipliers are written in the order models.dev uses (fast, region, batch): see F7.

The pages give the fast and batch prices for input and output only, and say in words that the cache multipliers "apply
on top". A multiplier on every text meter says exactly that, and it is what models.dev publishes: the fast row of
Opus 5.5 reads 8, 40, cache read 0.40, writes 10 and 16 in today's reading, which is 0.05, 1.25 and 2 times 8.

### D5. `agreement`, and which price is published

- `agreement` is `agreementOf` over the statements, unchanged. Today: `agree`, with three or four items in `sources`
  where there were two or three. Where Anthropic's page and models.dev differ: `differ`, the docs' value is the safe
  value, the entry's page shows its warning, and `safe.price.differs` names the parts. No new field.
- The build adds one warning, `provider-docs-differs`, per entry and quantity where the docs and models.dev differ. It
  is the day-one tripwire: it needs no fetch.
- **The price.** `pricing` is "the price itself, whole". Where `safe.price.source` is `provider-docs`, `pricing` is
  `pricingOf` over the compiled entry, with one evidence item: the pricing page, its date, and a note in the words of
  today's ("The price Anthropic's pricing page states for this entry. …"). This is `mirror`'s job, beside
  `pricingOfPi`. Today the rules come out the same as models.dev's, rule for rule; only `pricing.evidence` changes.
- **The copies.** `recordSource` passes `provider-docs` on, so `limits.input_window.source`, its `documented_source`
  and `cache.lifetime.<profile>.source` can hold it. `basis` stays `documented`.

### D6. The date and the page of a value

- `evidence_url`: the `url` of the value's page (the pricing page for the price, the model's page for the limits, the
  prompt caching page for the lifetimes).
- `date`: the last day the check found the live page stating this value (`confirmed`), else the page's `read`.
- The site already marks providers.dev evidence stale after `stale_after_days` (90). A docs statement falls under the
  same rule, by the same date: a page that nobody and nothing has confirmed for 90 days shows as stale.

### What the cache rules and the client defaults get

They are not safe quantities: `cache.documented` has one value per field and no `sources`.

- **The two lifetimes** (300 and 3,600 seconds) are safe quantities: the docs' statements stand in
  `safe.cache_short` and `safe.cache_long`, under the measurement.
- **Minimum tokens and breakpoints:** where the docs state them, `cache.documented.modes.explicit.min_tokens` and
  `max_breakpoints` are the docs', laid over the record in one function, with the page in the record's evidence. A
  difference with models.dev is the build warning above; the record has no `agreement` and gets none.
- **The default and the options** of `cache.retention` stay the override they are
  (`data/authored/overrides/anthropic.yaml`, Anthropic's API reference). The file's `default` and `lifetimes` are
  checked against that control at build, and the build fails where they part.
- **Client defaults** stay the override in `data/authored/overrides/claude-subscription.yaml`. They get a second,
  small set, `data/authored/provider-docs/claude-code.yaml` (`id: claude-code-docs`,
  `providers: [claude-subscription]`): pages and quotes only, no model record. Its quotes are the sentences the
  override's evidence already quotes. So the check guards `client_defaults` and publishes nothing new.

### What the API shows

- **Summaries and entries:** `provider-docs` as a value of the source fields (`valueSource`, `safeSource`,
  `lifetimeSource`, `limitSource` and the two price sources in `src/core/contract.ts`).
- **`/api/v1/meta`** gains `provider_docs`, one item per set, every key always present:
  `{ id, name, providers, pages: [{ url, read, confirmed, status }] }`, with `status` one of `confirmed`, `differs`,
  `unreadable`, `unchecked`.
- **Readings:** unchanged, in shape and today in every value (F5).
- **Version 1.27.0:** allowed values and one property, a minor step, with `npm run structure:update`.

---

## 3. What is taken

Per page, for the four entries. "Quote" = the page says it in a sentence.

| Quantity | Page | What the page states | Lands in |
|---|---|---|---|
| input, output, cache read, 5m write, 1h write | pricing, "Model pricing" | one row per model, US dollars per MTok | `safe.price`, `pricing` |
| price by prompt length | the same table | Haiku 5.5 only: a row up to 100,000 tokens and a row over | a tier at 100,000 |
| fast mode | pricing, "Fast mode pricing" | input and output: Fable 5.2 16 / 80, Opus 5.5 8 / 40 | the `fast` service tier's rows |
| batch | pricing, "Batch processing" | input and output per model, half the base | a multiplier (F6) |
| US-only | pricing, "Data residency pricing" (quote) | 1.1 times every token price, Claude 4.6 and later | a multiplier on `request.region` |
| web search | pricing, "Web search tool" (quote) | $10 per 1,000 searches | the `web_search` rule |
| context window | the model's page, "Capabilities" | 1M tokens, all four | `safe.input_window`, scope `window` |
| max output | the model's page | 128K tokens, all four | `safe.max_output` |
| cache lifetimes | prompt caching (quotes) | 5 minutes by default, 1 hour as an option | `safe.cache_short`, `safe.cache_long` |
| cache minimum | prompt caching, "Cache limitations" (quote) | 512 tokens for all four | `cache.documented` |
| breakpoints | prompt caching (quote) | up to 4 | `cache.documented` |
| client defaults | Claude Code, "Cache lifetime" (quotes) | the table of request bucket by billing | checked only (the override stays) |

**What the pages do not state, which stays as it is:**

- **A cap on the input apart from the window.** The pages give a context window only. `limit.input` is not stated; the
  docs' statement has scope `window`. (Anthropic's Models API returns `max_input_tokens`; it needs a key and is not
  read here.)
- **The 300K output of the Batch API** is stated, behind a beta header. It is not the maximum output of a request and
  is not taken.
- **When a price began.** The page has no dates and no history. A reading's first period still begins at
  `generated_at`.
- **Fast and batch prices of cache reads and writes** as numbers: only in words, as multipliers (D4).
- **Automatic caching** (a top-level `cache_control`) is a request field, not caching without one: the `implicit`
  mode stays `unknown`.
- **A measured lifetime.** The page calls 5 minutes and 1 hour a "minimum lifetime". That is the documented value; how
  long an entry really lives is the measurement's to say.
- **Anything of a Claude plan:** no plan price, allowance or quota, as everywhere on the site.
- **Not taken in this round, though stated:** default effort (taken since 1.28.0: a set's `effort`, with its
  quote; `src/core/effort.ts`), thinking mode, knowledge cutoff, retirement dates, the
  tool-use token counts, the Managed Agents session-hour, code execution hours.

---

## 4. The change check (D7)

**What runs:** a new part of the sync, `docs`, after the benchmark file and outside `ok`, as `listed` and `workday`
are. A failure of it never fails the sync, the build or the deploy.

For each set and page it fetches the page's markdown (`<url>.md`) and compares, value by value:

| The check finds | Status | What happens |
|---|---|---|
| the page states the file's value | `confirmed` | the value's date moves to today (below) |
| the page states another value, read without doubt | `differs` | **the value is withdrawn**: the docs state nothing of that quantity on that entry, the next source gives it, and a warning names the entry, the file's value and the page's |
| the reader is not sure: the page did not answer, is not markdown, its front matter names another page, the table's heading or header row is not the expected one, a row has another number of cells, a cell is not in the expected form, a quote is no longer on the page | `unreadable` | the value stands with its last date; a warning names what was not read |
| a row the file names nowhere, or a named row gone | | a warning: "new on the page", "gone from the page" |
| the address redirects | | a warning: "moved to …"; the page is read where it now is |

The reader has no tolerance: a cell is `$4 / MTok` with an optional footnote mark, a size is `1M tokens` or
`128K tokens`, and anything else is `unreadable`. It never repairs a cell. One reader per provider
(`src/core/provider-docs/anthropic.ts`), pure, tested on saved copies of the pages.

**What it stores:** `data/sources/provider-docs.json`, the status and `confirmed` day of each value and page, and
`provider-docs.meta.json` with the time of the check. The build reads the first and fetches nothing, so a build stays
a function of the repository (static at deploy). The workflow commits the record when it changed. So that a daily
"still the same" does not make a commit and a deploy every day, `confirmed` is rewritten only when a status changes or
when it is 7 or more days old.

**When:** in every sync (the Publish schedule, five times a day), and by hand: `npm run check:docs` prints the whole
comparison and ends with a failure where a value differs, for the person correcting the file.

**On a change, a person:** reads the page, changes the value and the page's `read` in the file, commits. The next
build publishes the docs' statement again. The warning is in the build log, as a GitHub Actions warning and in a
"Provider docs" section of the job summary, as the Devin check's are, and the page's `status` is in `/api/v1/meta`.

**Why withdrawing is safe.** The reader's numbers never reach the data. A wrong `differs` puts an entry back on
models.dev's value, which is what it shows today. A wrong `confirmed` needs the reader to find the file's exact number
in the cell where it expects it, on a page that states another: the strict form of a cell is there to make that
impossible.

---

## 5. The effect

### The reliability proof's Anthropic API cells

| Cell | Today | With the source |
|---|---|---|
| price | models.dev, checked by hand once (RP-01) | documented by Anthropic: the pricing page, with its date; `safe.price.source: "provider-docs"`, `agreement: "agree"` |
| context window, max output | models.dev | documented by Anthropic: the model's page, with its date. The proof's third point ("the provider's documentation or a measurement") is met |
| cache lifetimes | measured on 2026-11-17, straight to the provider | the same measurement first; Anthropic's 300 s and 3,600 s stand beside it. Where the proof does not count that run, the cell reads "documented by Anthropic (page, date); measured after the credits, ~17 Dec", and the value is the same |

The proof's builder reads, per quantity, `safe.<quantity>.source`, its `date`, and the `evidence_url` of the item of
`sources` with that source. A cell is "documented by the provider" where the source is `provider-docs`, and its text
is made of those three fields. It needs no knowledge of Anthropic.

The proof's first point becomes a check a script can make: the source is `provider-docs` and the page's `status` in
`/api/v1/meta` is `confirmed`.

### The Claude-subscription entries

- **Price:** unchanged in every number. `price_from` stays `anthropic/<model>`; `safe.price.source` becomes
  `provider-docs`. The cell: "counted at Anthropic's API list price, documented by Anthropic (pricing page, date)".
- **Limits:** unchanged. They stay the measurements and the overrides they are.
- **Client defaults:** unchanged. Claude Code's page is under the check from task A3.

### Clients

None. The readings of 2026-12-02 are the same bytes with and without the source. That is the acceptance test of task
A1.

---

## 6. The tasks

Each line is one worker. Sunday 6 December is the proof report.

**Before Sunday**

| | Task | Done when |
|---|---|---|
| A1 | **The source** (PDS-02): the file `anthropic.yaml` for the four entries, its schema and loader; `docsCost`; `documented` in `SafeFacts`, the fifth source in `catalogStatements` and `safePrice`; `mirror` and the docs' `pricing`; the cache minimum and breakpoints; the build warning `provider-docs-differs`; the contract's values, `provider_docs` in `/api/v1/meta` (every page `unchecked`), API 1.27.0 and its structure record; the name on the pages, the methodology's text, AGENTS.md and the README. | With the file taken out, the published data is what it is today. With it, every reading file is the same bytes, and the eight summaries differ only in `safe.*.source`, `date`, `sources`, `pricing.evidence` and the record sources. `npm run build && npm run check` pass. |
| R1 | **The review** (PDS-03), a reviewer other than A1's worker: every value and quote of the file against Anthropic's live pages, and the eight entries' pages in a browser. | A list of the values, each with its page's own words. |
| P1 | **The proof's builder** reads the source, the page and the date for the Anthropic cells (section 5). Small; it follows A1. | The Anthropic API cells read "documented by Anthropic (page, date)". |

**After Sunday** (A2 may start on Thursday beside R1; the proof does not wait for it)

| | Task | Done when |
|---|---|---|
| A2 | **The check:** the reader of Anthropic's pages, the comparison, the `docs` part of the sync, the record, the withdrawal, the dates, `/api/v1/meta`'s statuses, the workflow's warning and commit lines, `npm run check:docs`. The first run in the Publish workflow is looked at (F8). | Tests over saved copies of the pages: every status of section 4, each from a changed copy. A changed price in a copy withdraws that entry's price and nothing else. |
| A3 | **Claude Code's pages** as the set `claude-code-docs`: pages and quotes, taken from the override's evidence. With A2 or right after. | A reworded sentence in a saved copy gives `unreadable` and a warning that names the control. |
| O1 | **OpenAI's docs** (PDS-04): `openai.yaml` for the entries in scope (prices by service tier and size, cached input, limits, the cache's retention and its 30-minute and 12-hour options), and OpenAI's reader. The worker first finds out which of OpenAI's pages serve a form a strict reader can read; a page that does not is kept by quotes and read dates, and its check says `unreadable`, never a guess. The `openai-codex` entries get the price by reference, as Claude's do. | As A1 and A2, for OpenAI. |
| G1 | **Google's docs** (PDS-05), when Google is back in scope: the same, with the introductory prices of `introductory-prices.yaml` checked against Google's own dated rows. | As O1. |

**Not proposed, for the chief to keep or drop**

- F6 (the batch condition) and F7 (`other` compared without ids): two small tasks, independent of this.
- Anthropic's Models API as a machine source of the limits: it would replace a page by a structured answer, and needs
  an API key in the workflow. Not before the credits and the owner's word.
- The docs as a fifth source of a **listing** (the eleven Anthropic models with no entry). The mechanism allows it;
  nobody asked.

---

## As built (task A1, 2026-12-02)

- **Twelve entries, not eight.** GitHub Copilot's four Claude entries (`github-copilot/claude-*`) are subscription
  entries whose price refers to the Anthropic API entry too (`labEntry`), so by D3 they take the documented price as
  the Claude subscription entries do. No number changed on any of them.
- **`agreement` of the subscription entries' price** went from `single` (models.dev alone; Pi states no price on a
  subscription) to `agree` (provider-docs and models.dev). Section 5 foresaw it for the API entries only.
- **An entry with no record, and a record with no entry, are warnings** (`provider-docs-unrecorded`,
  `provider-docs-orphan`), not build failures: a sync that brings a new Anthropic model must not stop a deploy. A price
  `docsCost` refuses and a record that parts from the `cache.retention` control fail the build, as written.
- **`cache.documented` has no evidence key.** The minimum and the breakpoints are laid over it, and a difference is the
  build warning; the page is not attached to the record, which would need a new property. The page is in the set
  (`/api/v1/meta`).
- **`documented_source` of the input window record stays `models.dev`**: it says where `documented_tokens` (the
  entry's `limit`) is read from, which the documentation does not change. `source` and `date` of the record follow
  the safe value, so they are `provider-docs` and the day the page was read.
- **A quote is kept in the words a reader sees**: a link as its text, no bold marks (`pageText`), so that the
  minimum's list item and the web search sentence can be quoted word for word.
- **A docs date is marked stale** in a warning's list after `stale_after_days`, like providers.dev's (D6).
- The pages saved on 2026-12-02 are test fixtures (`tests/fixtures/provider-docs/anthropic/`), and
  `tests/provider-docs.test.ts` checks every value and quote of the file against them.
- **One rule beside a hand correction (after two reviews, 2026-12-02).** The documentation speaks only for an entry no
  one corrected by hand. Where `data/authored/overrides/` holds anything at all for an entry (a rule whose `models`
  names it, whatever the rule says: `set`, also one that sets `null` or says what the import says, `pricing`,
  `unknown`, `request_controls`, `price_conditions`), the documentation states nothing of that entry: no value, no
  source, no cache minimum or breakpoints, and no price for the entries whose price refers to it. It is decided from
  the override files as written, never from what a merge made of them. A `select` rule names no entry (it declares a
  request control for whatever the catalog documents), so it does not count. The build prints one notice per such
  entry, `provider-docs-not-applied`: "provider-docs not applied to <entry>: it has a hand override", with each value
  where the documentation and the published entry differ; it never says the documentation's value is published. An
  entry with no override gets the documentation as A1 built it. The invariant, tested through `publish()`: an entry
  with any hand override is published exactly as in the build whose documentation file has no record of it, value for
  value and source for source, with the notice the one difference.
- **Which source states a value is A1's code.** A first review's fix (`f49d016`) decided providers.dev's statement
  field by field from the override, for every provider, and brought new faults (a restated lifetime list moved the
  short lifetime from 300 to 120 seconds, `[5m]` brought the hour back from models.dev, a correction of
  `limit.output` beside `limit: null` made the window unknown, three OpenRouter entries gained a source). It is taken
  out: `safe.ts` and `resolve.ts` decide as in A1 (a correction that changes the reading states it), and the cache
  overlay has no check of its own for a hand correction, which the one rule makes unreachable. No Anthropic entry has
  an override, so nothing published changes against A1.
- **A price of the file is exact, or the build stops.** `parseDocsYaml` keeps every price under a record's `price` as
  the text it is written as, so the YAML parser never makes a float of it; the schema reads it as a plain decimal of
  US dollars with at most six places, the precision the site publishes, and anything else (more places, `1e1`, `.5`)
  stops the build at its row. `docsCost` does its arithmetic in whole millionths of a dollar: a fast or batch factor is
  accepted only where it gives every authored price of every band exactly, and where the amount the site publishes for
  each (`product`) is the authored amount, digit for digit. Bands must rise (each bound above the one before), and one
  fast price for a model priced in several bands is refused.

## Annotations and independent corrections (2026-12-12)

The resolver now distinguishes a note from a correction. `price_conditions` stays with the selected price and
its evidence. `unknown` explains a blank. Neither blocks the provider's documentation. If another rule corrects
a value, or a note shares its rule with a correction, that correction still wins. The September 3 release date
on `openai/gpt-6-astra` still blocks its documentation record, including the price used by subscriptions.

A documentation record can explicitly leave three fields to hand corrections using `retain_overrides`.

- `max_output` retains a positive `set.limit.output` on its own. Google Carbon keeps its synchronous cap of
  65,536 tokens, and a quote guards the cap on the model page.
- `explicit_cache` retains `set.capabilities.cache.explicit: false` paired with the unsupported
  `cache.retention` control. Implicit caching has no guaranteed lifetime today.
- `implicit_ttl` retains `set.capabilities.cache.implicit.ttl: null` on its own. Meta states no lifetime for its
  automatic cache, whatever models.dev lists.

The file cannot supply the retained field. Any additional correction still blocks the record. The resolver
checks each named rule as written before applying any live-page withdrawal.

The Google checker reads model and paid-tier tables from AI Studio's Markdown pages. It checks each tier
separately, including the search and cache-read charges. The non-batch write schedule requires quotes from
both pricing and caching. The compiler applies the dated input override before tier multipliers and copies
the same input rules to audio when billed at the token rate. The saved fixtures and drift tests are in
`tests/fixtures/provider-docs/google/` and `tests/provider-docs-google.test.ts`.
