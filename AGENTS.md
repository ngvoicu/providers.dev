# providers.dev site

An API-driven reference site and read-only JSON API for AI models as each provider and access method exposes them.
The baseline is imported from models.dev; our additions, corrections and measurements are merged on top.

## Stack

- TypeScript everywhere, run directly by Node 24+ (no build step for scripts: use `.ts` import paths, type-only
  imports with `import type`, no enums or parameter properties).
- Astro (static output) + Tailwind 4 for the shared shell and authored reference fragments. No UI framework: the small amount of browser code is plain
  TypeScript in `src/client/`.
- Zod for every input. YAML for authored data.
- Cloudflare Worker with static assets (`wrangler.jsonc`), on Workers Free. Every page is a file the build makes from
  the API's answers (`scripts/build-pages.ts`); Cloudflare serves existing files under the six file-first folders
  (entries, providers, models, articles, working-day benchmark, `/_astro/`) without the Worker (`run_worker_first`
  lists the 44 positive `WORKER_FIRST` patterns in `src/core/served-pages.ts`, with `not_found_handling: "none"`).
  Dataset markdown twins in `PACKED_TWINS` (`src/core/twin-packs.ts`: Step 1 `["/providers/", "/models/"]`, Step 2 adds
  `"/entries/"`) are packed into 128 private shard files under `/data/v2/<generation>/twins/` and sliced out by the
  Worker (`docs/design/dynamic-markdown-twins.md`). The Worker answers the API from the index in its own bundle
  (`worker/generated/`, written by `npm run data`) and the build's files at `/data/`, packed twins, missing paths,
  redirects, the product sites and the few pages it passes through (`src/core/served-pages.ts`). It renders no page. A
  deploy puts the Worker, its bundle and the files live together (README, "Deploying to Cloudflare").
- Vitest, ESLint, `tsc`, `astro check`.

## Layout

| Path | What | Edited by |
|---|---|---|
| `data/upstream/` | the last good import of models.dev: one file per provider and `changed.json`, the per-provider and per-entry last-changed ledger | `npm run sync`; `node scripts/backfill-changed.ts --write` reconstructs the ledger from Git history |
| `data/pi/` | the last good import of Pi's catalog: one file per provider and `changed.json`, the per-provider and per-entry last-changed ledger | `npm run sync`; `node scripts/backfill-changed.ts --write` reconstructs the ledger from Git history |
| `data/sources/` | the measurements file (`observed.json`), the discovery file (`listed.json`) and the working-day benchmark (`workday.json`) from groundtruth | `npm run sync` only |
| `data/authored/` | our providers, overrides, catalog-wide rules, access rules, route map, measurement labels, API twins, what providers' own documentation states (`provider-docs/`) | people |
| `data/published/` | the resolved publication (not in git) | `npm run data` only |
| `data/teamvssolo/` | the results file of teamvssolo.providers.dev, in the Team vs Solo benchmark's published shape; absent until the first round is complete (README, "Team vs Solo's site") | copied from the benchmark, never edited by hand |
| `src/core/` | pure logic shared by scripts, Worker, pages and browser: merge, resolve, entries, query, api, render | |
| `scripts/` | sync, data build, the build of the pages, the file count, the deploy gate | |
| `worker/` | the Cloudflare Worker; `worker/generated/` is its bundle (not in git) | `npm run data` writes `worker/generated/` |
| `src/pages/`, `src/client/` | the site | |
| `src/pages/reference-content/articles/`, `src/components/articles/`, `public/articles/` | the articles (`/articles/`), their components and pictures (README, "Write an article") | writers |
| `public/reading-examples.json` | the worked examples of the five steps (version 4), every client's conformance test, served at `/reading-examples.json` | people, with the guide's steps in the same commit |

## Rules

- Never edit `data/upstream/`, `data/pi/`, `data/sources/` or `data/published/` by hand. A correction is an override in
  `data/authored/overrides/<provider>.yaml`; it survives every sync.
- To leave out the earlier versions of a model family everywhere (an editorial choice, such as "no Claude Opus before
  5.5"), add one rule to `data/authored/catalog-rules.yaml`, never an `exclude: true` per entry. It reads the version
  from each entry of the family at every provider, after every override, and follows syncs; it has a reason and a
  date and no evidence, and `/api/v1/meta` lists it once in `exclusions` with the number of entries it removed. Do not
  edit an override because a rule leaves out an entry it names: that raises no issue. Where ids are less regular
  (GPT), a rule can cover several families, read the id only, read two joined digits as major and minor, and keep
  an entry with no version silently (`family` list, `read`, `joined_digits`, `no_version`). The README says how.
- To leave out every model released in a span of dates, add an item under `exclude_released` in the same file
  (`from` inclusive, `before` exclusive, either may be left out). It reads only the published `release_date`, after
  the family rules; no date, or a date listed in `placeholder_release_dates` (1970-01-01), keeps the entry. Do not
  change a published date to make a rule match: correct it with an override, with evidence.
- Every override and every added provider or model needs a `reason` (where the schema has one) and `evidence` with
  `kind`, `url` and `date`. The build fails without them. Do not invent limits, lifetimes, model mappings or dates.
- Unknown is not zero and not unsupported. A missing value stays missing; `null` in an override means "publish as
  unknown"; `"$delete"` removes a field.
- Every blank says why, on the page (the owner's decision of 2026-11-30): where providers.dev knows why an entry's
  context window, maximum output or cache lifetime has no value (the provider publishes none, it is not measured yet,
  a request for it was refused), an override's `unknown` states it with evidence, and the page prints it under the
  blank (`safe.<quantity>.unknown_reason`, API 1.16.0; README, "Say why a value is unknown"). It never sets a value.
- One structure. Everything providers.dev publishes of its own (a summary, a `providers_dev` record, an evaluation,
  a correction, evidence, `/api/v1/meta`) has a fixed set of keys: `null` for a value that is not known, `[]` for
  an empty list, never a missing key, and the same keys whatever the query parameters. Do not add an optional field
  to a published type or to `src/core/contract.ts`; the contract test fails on two objects of a kind with different
  keys. Only the models.dev part of an entry keeps models.dev's shape, where a field can be absent.
- The structure of `/api/v1` only grows: add a path, an optional parameter, an allowed value, a property, a component
  or an enum value; never remove, rename or retype one, never make a property optional or nullable, never add a
  required parameter. That would be `/api/v2`. `structure/api-v1-1.0.0.json` is the structure of 1.0.0 and is never
  edited. A change of structure needs the record updated in the same commit (`npm run structure:update`, which writes
  `structure/api-v1.json`) and a version step in `src/core/openapi.ts`: a minor step for a release that adds something.
  This holds for everything providers.dev makes itself (summaries, `providers_dev` records, evaluations, corrections,
  evidence, paths, parameters). The fields imported from models.dev (`limit`, `cost`, `capabilities`, `modalities`
  and the like) follow the models.dev v2 schema, which models.dev calls experimental: when models.dev changes one of
  them, providers.dev takes the change over, and that is not a new major version of this API. The first case was on
  2026-11-17: `capabilities.tools.updates` went from a boolean to a list (`add`, `remove`, `replace`), and the owner
  had 1.0.0 corrected in place for it, record and baseline in one commit with the new checksum. That was this field
  only; any other edit of the baseline needs the owner.
- A measurement never replaces a documented value on an upstream entry. It goes under `providers_dev`.
- Everything we add to a provider or model object lives under the `providers_dev` key. Do not add other top-level
  fields to upstream objects.
- An entry we add inherits identity fields only (`IDENTITY_FIELDS` in `src/core/resolve.ts`), never limits, cache
  behaviour or capabilities. One exception: an added subscription entry takes `cost` from the API entry it names,
  marked in `providers_dev.inherited.fields`, unless it has the vendor's own price (below).
- An entry on a subscription exists for a model evaluated on it, and for no other model, with one widening (the
  owner's decision of 2026-11-29): a model the vendor's own model list names (groundtruth's `listed.json`) whose
  price the vendor's own page states may have an entry, added in `data/authored/providers/<id>.yaml` with a `pricing`
  declaration (`billing: per_use`, with rules, `documented` evidence on the site of the provider's `doc`). Its price is
  the vendor's; the lab's entry it `inherits` is its reference model (`canonical_id`), not its price (no `cost` is
  taken, no `reference_ref`). A model the vendor lists without a price on its own page gets no entry: it stays in the
  listing. `entryBasis` in `src/core/resolve.ts` checks it: no evaluation and no such price fails the build; priced
  but not in the vendor's list leaves the entry out with a warning. Do not take a vendor's model to be another it
  names differently unless its own page says so (Devin's price table data labels `swe-2-1-lightning` "SWE-2.1
  Ultrafast", which the owner took as saying so).
- A subscription entry with an API reference carries the API entry's `cost` and `providers_dev.pricing`
  (`billing: reference`, `reference_ref`, and `price_from` in the summary). The reference is the priced API entry
  named by `inherits`, or the lab's priced API entry for the canonical model (`labEntry` in `src/core/resolve.ts`).
  Without a reference or a vendor price, billing is `not_applicable` ("In plan") and all-zero cost placeholders are
  omitted. Where the vendor documents rates for its own entry (including Devin for metered Desktop and CLI usage),
  use a `pricing` declaration with `billing: per_use` and documented evidence. On added entries those rates also
  supply `cost` when they fit the models.dev cost shape. A change that the page dates in its own time zone is a rule
  on `request.date` at that midnight as an instant in UTC (`2026-12-01T08:00:00Z` for Pacific in winter).
- What a subscription entry is counted at is its own price fields: with `billing: reference` they hold the API list
  price of `pricing.reference_ref` (`price_from`), chosen once by `labEntry` (`src/core/resolve.ts`). Where an entry has
  no canonical model, set `canonical_id` with an override and the maker's page as evidence; never another or the
  nearest model. A provider's own documented price (Devin) stays `per_use`. Where there is no priced API entry of the
  model, `api_twin_unknown_reason` says why (`data/authored/no-reference.yaml` for a reason the build cannot make).
  `api_twin` and `counted_price` are deprecated mirrors of the reference (`src/core/reference.ts`), removed in v2: no
  second choice, and nothing reads them (README, "Name the API model of a subscription entry").
- Devin's models page is a check, never a source (the owner, 2026-11-30): the hand-checked Devin data is the only thing
  published, and nothing read from the page is stored or published. `npm run build` runs `scripts/devin-check.ts`
  after `npm run data`: it reads the page (`src/core/devin-page.ts`) and compares it with the Devin entries just built
  (`src/core/devin-check.ts`; the table's headings and the rows its own filter and tabs show, amounts per level, a
  note's plain list price and its dated sentences, long-context rates per level and footnote, the Fast factor and a
  Fast row per checked level, names, quoted rows, models priced but not published), with what it knows beyond the published data in
  `data/authored/devin-page-check.yaml`. It says matches, differences (one line each) or unreadable (anything the
  reader is not sure of), as build-log warnings, GitHub Actions warnings and the "Devin page" section of the job
  summary; never on the site or in the API, and it never fails the build or the deploy. Act on a difference by
  changing the authored data by hand.
- The headline price (`price_in`, `price_out` of a summary: the table, the price tile, the page's description) is the
  price in effect at the publication time, `generated_at`: the base rate with every rule on `request.date` alone
  that holds then applied (`priceAt`, `src/core/price-at.ts`), worked out once in `buildIndex`. The same reading of
  every charge is the summary's `price_at_publication` (API 1.12.0, `priceAtPublication`): `rates` (each charge in
  effect then, cache-write prices by lifetime included), `date_rules` (whether each rule on `request.date` alone
  holds, and since 1.13.0 `sets_rate`: whether it sets a rate in effect, which a rule that holds no longer does once a
  rule listed after it has replaced every rate it set) and `next_change` (its instant, rates, and the rules that begin
  or end). Since API 1.20.0 also `tiers` (the price by size in effect, every part filled), `service_tiers` (the price
  of a request that names each service tier the rules name, with its own `next_change`) and `tiers` in `next_change`,
  all worked out from `pricing.rules` in the same function: never authored, never a multiplier left for a client. A page that shows the rates in effect
  prints these, never the base rules beside a moved headline. A page compares no date. The same commit and data give another `dataset_version` on the day a dated rule takes effect, and the deploy
  gate deploys a scheduled run whose dataset differs from the live one (`scripts/lib/deploy-gate.ts`).
- The readings (`/api/v1/readings/{provider}`, API 1.25.0, docs/design/api-answers-first.md) are made in one function,
  `readingsOf` (`src/core/readings.ts`), from the summaries, the listings and Pi's providers, when the data is built:
  one file per provider at `/data/readings/<provider>.json`, every provider included. They choose among published
  values by the guide's rules and never author one. A change of what a reading holds, or of the rules, keeps
  `tests/readings.test.ts` at zero differences against the reference reader over the build's whole dataset;
  `npm run compare:readings` runs the same comparison over the live site.
- No subscription plans, plan prices, allowances or quota data. Access is a classification only. One exception: a
  model of a listing (`/api/v1/listings`) may carry the plan names the vendor's own model list attaches to it
  (`plans`). Still no prices, allowances or quotas. The working-day benchmark (`/api/v1/benchmarks/working-day`, groundtruth's
  `workday.json`, `src/core/workday.ts`) has no field for a plan's quota, not even `null` (the owner, 2026-12-02): its
  schema refuses a file that carries one, by any name, a client's settings included (`QUOTA_KEY`, kept alike with
  groundtruth's validator), nor in a provider's words: why something failed is a category
  (`FAILURE`, `ARM_REASON`, `STEP_REASON`, groundtruth's patterns). Its pages print the file's fields and work nothing out.
- The website and the API must read the same publication and use the same query code (`src/core/query.ts`).
  Do not add a second filter implementation. Pages are made by the build from API responses through `PageDeps.api`
  (`renderPage`); never import a catalog or index into a renderer, and never make a page in the Worker. A page reads
  no query: the browser shows other views of a list by calling the public API.
- Public requests never fetch upstream. Only `npm run sync` does.
- The import address (`UPSTREAM_URL` in `scripts/lib/sync.ts`) asks for `openai-codex` (`?include=openai-codex`):
  models.dev hides it by default since its commit `f648ddb` (2026-11-17), and the site lists it as a subscription.
  Do not drop the parameter, and do not author the provider by hand. The README says why (Syncing).
- Text on the site: plain, short, professional, no marketing. Say what a number means and where it comes from.
- An entry page states the safe value of each quantity, in the same sections, tables and rows on every entry, and a
  warning where its sources contradict each other (`agreement: "differ"`, `safe.differing`); it names no source in a
  cell. A row with nothing in it says so in words (Unknown, Not evaluated, Not applicable, No corrections, No safe lifetime) and is never left out; no cell's text is a bare `None`, `null` or `undefined` (`tests/pages.test.ts`). It carries no sentence
  that would repeat on every page: how a value is made is said once, in the methodology. The source's own
  `description` of a model is in the API and not on the page.
- Wording: the five sources are named `Measured`, `providers.dev`, the name of the set of the provider's documentation
  ("Anthropic's documentation", `provider_docs` of `/api/v1/meta`; the API's value is `provider-docs`), `models.dev` and
  `pi.dev` (never "ours"). A page
  labels the safe input window "Context window"; the API's name for it stays `input_window`. A cache run is an
  "evaluation". Pages use the full width of the home page (`.page`).
- Results by age use the API's exact ages and counts, short and long apart, per client. A cell shows the hit
  percentage rounded to a whole number; the exact percentage is in the API and in the hover text. Do not generate narrative lifetime verdicts. Individual evaluations are collapsed by default.
- The Cache evaluations table of an entry reads from the answer down (`evaluationsTable` in `src/core/render.ts`). Each
  retention's band says first what a measured value rests on: the measured statement of `safe.cache_short` or
  `safe.cache_long` (its `value`, `below`, `client_label` and `date`) in fixed words (`restsOn`), the line the value's
  warning prints; it is no verdict and works nothing out. Then one short row per client and setting: the lifetime, its
  date, the client, its mark, the first miss and the checks, and the results by age, those that do not count drawn
  fainter. The mark is the API's, words only: a `chosen` item is `Sets the value` where it holds the evaluation the
  measured statement names (`evaluation_id`), else `Counts too`; an item not chosen is `For comparison`, with one line
  naming what sets the value instead (the measured statement's client, else the safe value's source). A band with
  evaluations and none chosen says why in one line. A limit evaluation whose item is not chosen is `For comparison` too.
  Never "Not counted": it reads as a run thrown out. Everything else is under the row, out of sight until it is opened: the age it was
  tested from, the ages without a column, and each evaluation with its settings, raw result, own results and note.
  Nothing is left out of the page or of its markdown; a note never goes back into the row.
- The Price section of an entry reads from the answer down (`priceSection` in `src/core/render.ts`). First the answer
  (`priceAnswer`): `price_in` and `price_out` in words, as the tile has them, until when (`next_change.at` of the
  summary's `price_at_publication`), from when where the price is a list price that follows an introductory price
  (`pricing.introductory.list_from`, with the introductory price and its last day on the line under it; the tile, the
  description and a list's price cell say the same), and whose price it is (the provider's own, the API list price as
  a reference, a listed price); then the rate of every charge from that instant (`next_change.rates`, "Then"); then, for a provider's
  own price, the page it is from, its note folded. Under the answer, one row per charge with its rate in effect
  (`price_at_publication.rates`), the same rows on every entry; where a rule on the date alone holds (`date_rules`), a
  column beside it gives the base rate, which the rate in effect then no longer is. Then the conditional rates,
  `pricing.rules` whole, one row per condition: its charges on a line, each named before its rate, the unit once, a
  multiplier's factor last; a cache write keyed by a lifetime under a condition stands in that condition's row
  (`underCondition`); a dated condition is marked `Applies now` where its rule sets a rate in effect (`sets_rate`),
  `Replaced` where it holds and sets none (a later dated rate took its place), and `Next` where it begins at the next
  change. The mark belongs to the charge: one mark for the condition where its rules stand alike, and where they do not
  (a later rate replaced one charge of a dated price and not another) each charge carries its own, in the page and in
  its markdown. Where a provider's own price is "Free", the first sentence of its source's note stands open under the answer
  (`firstSentence`): the API has who an offer is free for in that note and in no field, and "Free" alone would hide it. The page compares no date and no two rates: each of these is a field of the API. Nothing is left out of
  the page or of its markdown.
- The safe value of every quantity (the input window, the maximum output, the short and the long cache lifetime, the
  price) is worked out once, in `safeValues` (`src/core/safe.ts`), by one order of sources: the most direct
  measurement, providers.dev, the provider's own documentation (`provider-docs`, below), models.dev, pi.dev; the first
  that states a value gives it. It is published as
  `providers_dev.safe` (`safe` of a summary) and copied by `mirror` into the records that carried it before:
  `providers_dev.limits.input_window` (`inputWindow`, `src/core/limits.ts`) and `providers_dev.cache.lifetime`
  (`cacheLifetime`, `src/core/cache.ts`), which make their records and choose nothing. A page prints `safe` and
  applies no rule: it compares nothing, takes no minimum, applies no margin and picks no source; the warning is
  `agreement: "differ"` and nothing else. `limit`, `cost` and `capabilities` of an imported entry stay models.dev's,
  and no limit is taken from another entry (an added entry's `inherited.from` gives it none). `null` is unknown; a
  limit of 0 is "none stated", a lifetime of 0 and a listed price of 0 are values. The documented items stay in the
  records beside the safe value. The safe value is a published number made by a published rule, not a verdict a page
  writes. Vendors' own model lists are not values of an entry; they stay in evaluation notes. A vendor's list is
  published as the provider's listing (`/api/v1/listings`), and is never written into an entry's `limit` or into a
  safe value. One page rule only: on a provider's page, an entry's row whose safe input window or max output is null
  shows the listing's `context_window` or `max_output` of the model instead, with the list's mark (`limitCell` in
  `src/core/render.ts`). Where the entry has a measured window the listing states none (1.6.1), so nothing displaces
  it; the API, the catalog and the entry's page are unchanged. One exception, by the owner's decision of 2026-11-30 (the
  provider's own statement ranks above models.dev and below our measurement): Devin's entries take the context window
  and maximum output Devin's own model list states, as corrections in `data/authored/overrides/devin.yaml` with the
  list as `listed` evidence; a measurement still comes first.
- The provider's own documentation is a source of its own, `provider-docs` (API 1.27.0,
  docs/design/provider-docs-source.md): a hand-kept, dated file per set of pages,
  `data/authored/provider-docs/<set>.yaml` (`id: <set>-docs`, schema and `docsCost` in `src/core/provider-docs.ts`),
  holds what a person read off the provider's pages, in the pages' own rows, each value with its page and the day it
  was read; a value a page says in a sentence has its quote, word for word. That file is what is published: nothing is
  read from a live page at build. A set speaks for its `providers` only, never for a reseller; a subscription entry
  gets the documented price of the API entry its price refers to, and no limit. It is a statement beside the entry, like
  a measurement: `limit`, `cost` and `capabilities` stay models.dev's and `provenance` stays `[]`. Where it is the
  price's source, `pricing` is the documented price with the pricing page as its one evidence item. One rule beside a
  hand correction: the documentation speaks only for an entry no one corrected by hand. Where the overrides hold
  anything at all for an entry (a rule whose `models` names it; a `select` rule names none), it states nothing of that
  entry, nor of the price of the entries that refer to it, and the build prints one notice,
  `provider-docs-not-applied`, with each value where it and the published entry differ. Nothing decides it field by
  field. Its minimum cacheable prompt and breakpoints are laid over `cache.documented`; its lifetimes and default are
  checked against the `cache.retention` control, and the build fails where they part, or where `docsCost` refuses a
  price. Its prices are read from their text (`parseDocsYaml`), a plain decimal with at most six places, never from
  the float the YAML parser makes; a fast or batch factor must give every authored price of every band exactly, in
  whole millionths of a dollar; bands must rise, and a model priced in several bands has no single fast price. A
  difference with models.dev is the warning
  `provider-docs-differs`; the documentation's value is still the safe value. A value a page does not state is left
  out, never `null`. Every value and quote is checked against the saved copies of the pages in
  `tests/fixtures/provider-docs/` (`tests/provider-docs.test.ts`): read a changed page again, change the value and its
  `read`, and replace the copy, in one commit. The check of the live pages (`npm run check:docs`, `sync --only=docs`)
  compares each set against its live URLs into `data/sources/provider-docs.json`, withdraws any value the live page
  contradicts (without publishing scraped values), and degrades cleanly on transient errors.
- The effort of an entry (API 1.28.0, `src/core/effort.ts`) is worked out once into `providers_dev.effort` (the
  summary's `effort`, the readings' `effort_updates`, `default_effort` and `effort_by_api`). Whether the effort may
  change mid-conversation is the entry's `effort_updates` as published (models.dev's, or a correction's with the
  vendor's own source): never filled in where the entry is silent. The default effort is what a request that names
  none gets: a hand correction (`capabilities.reasoning.default`, `type: effort`, in the entry's override, with the
  provider's page quoted), else the provider's own documentation (a set's `effort`, with its quote), else models.dev on
  a lab's own API only (`FIRST_PARTY_APIS` in `src/core/effort.ts`, a list, not the access class); where nobody states
  it, it stays unknown. On any other provider (a reseller, a gateway, a cloud, a subscription, a login, a plan), only
  what a hand correction or that plan's or client's own page says a request with no effort gets, as an override's
  `default_effort` (a statement with the page in its evidence; no patch, so it is never a redundant override): never the API's by assumption, and never the level a client sends by
  default (Claude Code's `medium`, the Codex CLI's `default_reasoning_level`), which is not what a request that names
  none gets. An entry of a set's providers takes it from the set, never from an override (an override silences the
  whole set for the entry).
- Pi's values stand last. They are never written into a field of the entry (`limit`, `cost` or any other), and a safe
  value is Pi's only where no other source states one: laid on by `layPi` after the fence, from the statements the
  fence reads with `piStatements`. No value a measurement, providers.dev or models.dev states differs with or without
  Pi's data (`npm run compare:published`). The listings are the one other place: Pi is the fourth source of a listing
  (`/api/v1/listings`), after the vendor's list, providers.dev and models.dev, and a field it gives is marked `pi.dev`
  in the model's `sources`. A listing's models are the union of the four sources' lists (since API 1.6.0); `listed_by`
  names the lists that have a model, and no list is taken as the whole. A listing is not an entry. Where Pi stands beside each value
  is worked out once, in `piValues` (`src/core/pi.ts`), into `providers_dev.pi.values`, from the same reading as
  `differences`; a page prints the `standing` and compares nothing (`design/pi-merged.md`).
- The safe value, like every figure the site shows, is worked out once, when the data is built, and published in the
  API. A page never works anything out: it prints fields of the API, formatted. The site never shows anything that is
  not from the API. One exception, the only thing a page works out: it marks providers.dev evidence stale by comparing
  a published date with today's date using the published threshold, `stale_after_days` of `/api/v1/meta` (set once in
  `scripts/lib/publish.ts`); a page has no threshold of its own in its code.
- Articles (`/articles/`, the owner's decision of 2026-12-02: providers.dev is promoted through articles on the website
  and nowhere else) are the one kind of page of providers.dev that is not a view of the API: authored text, like a
  product site's page, that reads no dataset and has no path in `/api/v1` (`src/core/articles.ts`). An article states
  measured, published facts only, in plain words. Each number that states a fact is an `<Ev>` link to where it can be
  checked (an entry's page, a measurement, the provider's own page), and the build refuses an evidence link that does
  not name its place and the day it was read. A draft (`draft`) is never deployed (the decision of 2026-12-02):
  `npm run build`, which `Publish` runs, puts nothing of it into `dist/`, no page, no record and no picture, so no
  draft is readable at any address before it is published. Only `npm run build:drafts` and `npm run dev` build drafts,
  for the computer they run on, and `npm run deploy` refuses such a build (`scripts/lib/article-drafts.ts`). Never set
  `ARTICLE_DRAFTS` in a workflow. `article-components.astro` is a draft kept on purpose: the writers' local reference,
  showing every part an article can use. README, "Write an article".
- The working-day benchmark's pages (`/benchmarks/working-day/`, a run, the methodology; `src/core/workday-view.ts`)
  are views of `/api/v1/benchmarks/working-day` and work nothing out: every total, percentage and verdict's word is a
  field of the answer, and what the code makes is drawing only (where a mark sits, how long a bar is, an arm's
  colour). The methodology's text is the reference document `working-day`; its figures (the margin, each scenario) are
  set into its slots from the API. Runs are shown side by side only inside one scenario major. An arm keeps its colour
  in every run; amber says cold or a failed check, always beside the word. Nothing is promoted before the
  benchmark's reliability proof (the owner): the pages are in no menu, not on the home page, in no sitemap and not in
  `llms.txt`, and each page and twin says `noindex` (the robots meta, and `X-Robots-Tag` on `/benchmarks/*`).
  `WORKDAY_LISTED` in `src/core/crawl.ts` is the one switch for the sitemaps, `llms.txt` and the `noindex`; only the
  task that links the pages turns it on. A plan's quota is never shown.
- Cache mode support comes from `providers_dev.cache.documented`; retention parameter support requires a sourced
  declaration. A requested setting or cache hit alone does not confirm parameter support.
- A retention declaration is a `request_controls` item with id `cache.retention` in
  `data/authored/overrides/<provider>.yaml`: the request field (`bindings`), the values (`options`, each with its
  `profile`: short or long), the default, and the provider's own page quoted in the evidence note. Where the page
  speaks for the provider's API as a whole, use a `select` rule instead of listing model ids: it applies to every
  entry of the provider that documents the lifetimes, follows the catalog as models come and go, and does not mark
  the entries as corrected (its source stays with the control). Where the page names the models its statement holds
  for, add them as `select.models`, and check each model's page. List only values the page shows; where the short
  lifetime is what a request gets by leaving the field out, the option is `value: null`. No control is copied from
  one provider to another: a reseller needs its own page.
- Pricing and request controls come from `providers_dev.pricing` and `providers_dev.request_controls`, also present
  on every summary. Normalize conditions once; preserve unfamiliar source shapes and mark coverage partial. Never
  infer flat pricing from absent rules or invent request headers from free-text locations. A price change the source
  states with a size, time, date or tier is a rule (a tier is `request.context_tokens` above a size, never free text
  in `unparsed`); what it states that no rule can say (a promotional price with no end date and no later price) is an
  override's `price_conditions`, published as `pricing.conditions` (API 1.19.0) and shown with the conditional rates.
- An entry's list price is what the provider's own price list states: for OpenRouter, its model list
  (`openrouter.ai/api/v1/models`), never one endpoint's price. Where models.dev holds another, an override sets the
  list's price with the list quoted in its evidence (`tests/list-prices.test.ts` checks the quote against the value).
- Imported pricing follows the models.dev v2 schema (`packages/core/src/schema-v2.ts` there): rules are published in
  the order models.dev applies them (`rule_order: listed`: base, overrides in order, then multipliers), each for the
  whole matching request (`applies_to: all_usage`), and a factor scales every price under it. What follows from the
  rules is worked out once in `derivePricing` (`src/core/policies.ts`): `period` (peak or off-peak for a time rule)
  and `resulting_rates` (the prices a multiplier makes of the base rates). A page never multiplies or compares; it
  says a condition in words with `src/core/conditions.ts`.
- Measured limits use numeric columns, not generated sentences. Free-text evaluation notes belong in raw evidence.
- Each source mark carries the date of that source's record for the entry: `models.dev` and `pi.dev` show when their
  record last changed, and `providers.dev` shows the newest evidence. Catalog-wide import, fetch and check dates are
  only in the home page's `/#dataset` section, never in non-home footers.
- A measurement names the client it went through: the provider directly, Provimux (our distribution of CLIProxyAPI), or a vendor's own CLI. Every
  client has a kind (`direct`, `own-client`, `proxy`), from the measurements file or
  `data/authored/measurement-labels.yaml`, where a new client must be added with its kind; which kind feeds a safe
  value is decided once, in `countingKind` (`src/core/safe.ts`). The
  tools that sent the requests are named, with versions (owner, 2026-11-29): "Pi with pi-provimux, through
  Provimux", "groundtruth's probe, through Provimux"; each evaluation carries the versions its raw result records
  (`tools`) and says "Versions not recorded" where it records none. Keep "coding agent" only to say what Pi is. The public names
  are in `data/authored/measurement-labels.yaml`; a new client id must be added there (the build warns and publishes
  it as "other"). Runs marked `lacks` are not published: they say something about a proxy build, not a provider.
- A page's markdown version is the page itself, written as markdown (`src/core/markdown.ts`): never a second
  renderer of the data. A change to a page changes its markdown with it; `tests/agents.test.ts` compares the two over
  the whole build.
- Team vs Solo's site (`src/pages/teamvssolo/`) publishes results and method only: nothing of the benchmark's code,
  requests or checks, no path or internal name of it. Its pages read `data/teamvssolo/results.json` through
  `src/core/teamvssolo.ts` and nothing else. Until the first round is complete there is no such file, and the pages say
  that the round is being played and show no result. A sample is never published: the build refuses one, and the
  tests make their own records with made-up names and numbers. Every sentence about the method must match the
  benchmark as it is. A number on a page carries its date and what it rests on, and a setup with one run is said to
  have one.
- Clients read the data as is (the owner, 2026-12-01) and read the readings (docs/design/api-answers-first.md, API
  1.25.1): the API guide's "Reading the data as a client" is five steps over `/api/v1/readings/{provider}` and
  `/api/v1/pi-providers`, `src/core/reading.ts` is them as the site's own code, and `public/reading-examples.json`
  (version 4, served at `/reading-examples.json`) holds the worked examples, every client's conformance test, in every
  language. There is no package and nothing is published to npm: no `packages/`, no publish workflow. A reading keeps
  no past periods: an instant before its first period (which begins at `generated_at`) is unknown. The sentences of
  R5 (`adds` null) and R8 (an unknown write price ranks as the dearest) stay word for word in the guide and in
  `src/core/reading.ts`, because the clients carry them; `tests/reading.test.ts` holds that, and runs every example.
  A change of a step changes the guide, the examples and their `version` in one commit. The reference reader
  (`scripts/lib/reference-reader.ts`, R1 to R8 over the summaries and the listings, with its examples in
  `tests/fixtures/reading-examples-summaries.json`, version 4: those of version 1, archived as served in
  `tests/fixtures/reading-examples-v1.json`, under step 5's lists) is kept for the site's own checks only until every client reads the
  readings, then removed; it is never published. `npm run check:clients` (by hand, never in `npm run check` or
  Publish) compares the clients with the readings, read by `src/core/reading.ts`; it never uses port 8317 or 8787, sends no model request, reads no credential
  and runs the extensions with a temporary `HOME` and Pi folder.
- Commit messages carry no links to agent sessions (no `Claude-Session:` line). `scripts/commit-msg` removes one;
  install it once per clone with `ln -sf ../../scripts/commit-msg .git/hooks/commit-msg`.

## Commands

```
npm run sync        # import models.dev, Pi's catalog and the measurements (network)
npm run data        # resolve into data/published/
npm run build       # data + the check of Devin's models page (warns only) + Worker bundle, template build, every page and twin (or twin packs) -> dist/, then the file count, 56 MiB bundle warning and worker-first gate (fails at 19,500 files or uncovered files)
npm run build:site  # templates and product sites only; the pages are not made again
npm run build:drafts # the same build with the drafts of the articles in it: for this computer only, never deployed
npm run dev         # build:drafts + wrangler dev
npm run preview     # wrangler dev over dist/: the files and the Worker as on Cloudflare
npm run check       # eslint + tsc + astro check + vitest
npm run structure:update # write structure/api-v1.json after a change of the API's structure made on purpose
npm run check:clients -- --provimux <binary>   # the clients against the readings (README, "The clients' consistency check")
```

`npm run build` is the one build: the pages are made of the templates and the data, so a change of either needs it.
Run it before previewing a fresh clone. Start Wrangler on a port of your own (`--port`), with `CHOKIDAR_USEPOLLING=1`
as the scripts do.
Before finishing a change: `npm run build && npm run check`, and look at the affected page in a browser.

## Copies of the repository

The site is live at `https://providers.dev`. The repository has two remotes: `upstream` (GitHub
`ngvoicu/providers.dev`) and `origin` (the owner's Forgejo server). GitHub is where work and the daily snapshot land:
the `Publish` workflow runs on GitHub only and commits the snapshot there (00:07, 04:17, 10:43, 16:29 and 22:51 UTC; a scheduled run that finds nothing new commits nothing, and does not deploy where the live site was built from the same commit and dataset on the same UTC day: `scripts/lib/deploy-gate.ts`). The Forgejo server follows
GitHub by itself: its workflow `Follow GitHub` (`.forgejo/workflows/follow-github.yml`) brings its `main` to
GitHub's every hour: a fast-forward when it can be one; otherwise it first keeps the server's `main` as
`refs/nas-backup/main-<UTC time>`, then sets it to GitHub's, in one atomic push. It never merges and only reads
GitHub. It has followed when the two heads are equal (`git ls-remote upstream refs/heads/main` and the same
for `origin`).

- Before any work: `git pull --ff-only upstream main`.
- After it: `git push upstream main`. You no longer have to push to `origin`: the server takes the commit within
  the hour (pushing there too does no harm). If GitHub refuses the push because a snapshot landed meanwhile, pull
  again (`--ff-only` fails on parted histories: rebase your own commits, never the snapshot).
- A push to `main` on GitHub starts `Publish`: build, check and deploy to `https://providers.dev` (no import). Pushing
  `main` is deploying.
- Do not run `npm run sync` and commit its result outside the workflow unless asked: the workflow does the import.

## Logo and icons

- The mark is a "p" and a "d" sharing one bowl: the ring is a provider, the dot is the model inside it, the two stems
  are the two ways in (API key and subscription). Its only source is `src/core/brand.ts`; the header and footer draw
  it through `src/components/Mark.astro` in the text colour with the dot in `--brand`.
- `public/favicon.svg`, `favicon.ico` and `apple-touch-icon.png` are written by `npm run icons`. Run it after
  changing the mark and commit the files.
- `public/og.png` (the link preview) is a 1200 x 630 screenshot of the card that `npm run og-card` writes into
  `dist/`; the steps are at the top of `scripts/og-card.ts`. Redo it when the mark or the tagline changes.
  `public/provimux/og.png` is a 1280 x 640 screenshot of `scripts/provimux-og-card.html` (the steps are in the file).
  Its words must say what Provimux's home page says of API keys, a team's credentials and subscription logins.
