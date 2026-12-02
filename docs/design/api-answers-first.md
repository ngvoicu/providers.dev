# The API answers first: readings

Status: proposed on 2026-12-02, for the chief to decide ("What the chief has to decide", below). Nothing here is
built. Written against the site's `origin/main` at `8cdff47` (API 1.22.0; 1.23.0, the working-day benchmark, is
uncommitted work in the main checkout), the published dataset `e3922d25a7dbf33c` of 2026-12-01, pi-cache-keeper
`fb25616`, pi-provimux `13db8fc`, Provimux's GitHub `main` at `4289ce35f` and groundtruth's branch
`working-day-benchmark` at `56c9cbb`.

It follows `clients-read-as-is.md` (what a client reads: R1 to R8) and replaces three decisions of
`clean-architecture-2026-12.md` (A1 to A3: the rules as an npm package). Like those notes, it is at the path its brief
named.

## Why

The owner (2026-12-02), on publishing the reading rules as an npm package: "We don't have a clear API and OpenAPI for
that?" A clear API answers the questions itself. A client then reads fields as they are and carries almost no logic.

Today the API publishes the material, and eight rules say how to turn it into values. The rules are 500 lines of
TypeScript, held as a package, as a copy in each Pi extension, in part in Go and in part in Python. Most of what they
do needs nothing of the request: it can be done once, when the data is built.

## The design in short

- **One new answer, made for clients:** `GET /api/v1/readings/{provider}`. One record per model of the provider, a
  **reading**: every value a client uses, already chosen. The build makes it from the summaries and the listing with
  the rules R1, R3, R4, R5, R6 and R7, once.
- **A client keeps five lines** (section 3): which readings, which price row, which lifetime, what to do with several,
  and how long to keep a copy. Everything in them depends on the client's own request or on what its gateway names.
- **No package.** The five lines are in the API guide. One file of worked examples is the conformance test, and every
  client runs it in its own language: TypeScript, Go and Python alike.
- **The structure only grows:** a path and its components, a minor version. Nothing is removed or deprecated. Our four
  clients switch to the readings and delete their rule code.
- **A held copy stays right past a dated change,** because a reading carries every price period the publication
  knows, not only the next one. No client depends on when the site is rebuilt.

## What the chief has to decide

1. **No package** (section 4). `providers-dev-reading` is never published to npm and `packages/reading/` goes. The
   packaging built at `02949cc` (the publish workflow, the packed-archive test, `PUBLISHING.md`) is written off. The
   cost that stays: the five lines exist once per client, and they are the part that changed most (finding F6).
2. **A new path, not more fields on the summary** (section 2). It adds one file per provider, 333 today, to a build
   that fails at 19,500 files; the main checkout's `dist/` holds 15,951.
3. **This week, before the cutoff of Friday 4 December 18:00,** only three things, none of them this design: P2 (the
   introductory price in Provimux's Go reader), T-1186 to its end, and a five-line guard in the benchmark's pricer
   (G0, finding F4). Everything else is after.
4. **Rows 22 and 23** (effort changed mid-conversation, the default effort) stay a read of the full entry in
   pi-provimux. They are not in the reading until someone measures what they need.

## What was found

**F1. R7 fills no blank of an entry today.** 405 entries have no safe window and 650 no safe output limit. In every
one of those cases the listing's row states none either (two entries have no row). So four readers carry "a limit
the entry lacks" for zero values. What R7 does serve is a model with no entry: 4,250 of the 10,776 listing rows name
no entry, and 4,085 of them state a limit.

**F2. A price is published in two shapes and a dated change in three places.** `price_at_publication.rates` is a
list by `meter`; `tiers` is a list by named part with `cache_write_lifetimes` beside it; a client joins them. A dated
change is `next_change`, or a service tier's own `next_change`, or `pricing.introductory`, and under `introductory`
the `rates` are the price from a later day, not the price at `generated_at`. 41 entries have a dated change ahead of
them (8 in `next_change`, 17 in a service tier's, 22 in `introductory`, with overlap). The benchmark's pricer
already rewrites all of it into one shape of its own before it reads (`_tier_rates`, `price_entry`): that is the
shape a client wants.

**F3. Only the next change is published.** A copy held past a second change of the same entry would be wrong with no
way to tell. No entry shows two today; whether one has two is in `pricing.rules` only.

**F4. The benchmark's pricer reads no dated price.** `harness/workday_price.py` reads neither
`pricing.introductory` nor `next_change`, and takes the billing from whether `price_from` is set. Its three routes
(`openai`, `anthropic`, `openrouter`) hold no introductory price today: the 24 are at `google` 8, `google-vertex` 6,
`opencode` 5, `databricks` 2, `antigravity`, `github-copilot` and `impossibl`. So no total is wrong yet. The first
subscription arm on Copilot or Antigravity would be counted at twice the price.

**F5. Provimux's Go reader still has no introductory price** (F3 of the clean-architecture note; no Go file of
`4289ce35f` names `introductory` or `list_from`). Savings counts 16 entries at twice their price until 2027-01-01.
It also names four lifetimes in code (300, 1,800, 3,600 and 43,200 seconds as fields of `PublishedPrice`).

**F6. The part that stays with the client is the part that changed.** Of the reader's changes of 2026-12-01 and
2026-12-02, one moves into the build (the introductory price). The others stay client-side: an account that names no
entry, one entry on two accounts, the split of cache writes a client cannot tell, and `adds: null` (T-1186). All are
about a gateway's accounts. The last also needed changes in a client outside the reader (pi-provimux `13db8fc`: the
accounts read, the model routes, the settlement).

---

## 1. The eight rules, each with its fate

| Rule | Fate | Where it goes |
|---|---|---|
| R1 the entry of a Pi model | **moved** | `pi` of a reading names Pi's provider, sign-in and model. The build applies "`pi.ref` first, else the same id", and "a listing's row only where no entry". A client matches three strings. |
| R2 the entry a gateway names | **kept** | Only the gateway knows. A client looks up the `ref` it was told. |
| R3 the price by size | **kept, one comparison** | It needs the request's input tokens. The rows are whole prices, so there is nothing to fill and no second shape. |
| R4 a dated change | **reduced to choosing a period** | `prices` is a list of periods, each a whole price. An introductory price, a base change and a service tier's change are all periods. A client takes the period that holds its instant. |
| R5 the lifetime asked | **split** | Kept: which value the request has (the answer, the gateway, the request). Moved: the control's default, the option's seconds and profile, the safe lifetime of that profile, and which write rate belongs to it. |
| R6 through a proxy | **reduced to a lookup** | `through` of a lifetime holds the lowest lifetime measured through each proxy client. A reader takes its own item, else `rely_on_s`. |
| R7 a limit the entry lacks | **moved** | `window` and `max_output` of a reading hold the value to use and say where it is from (`safe` or `listing`). A listed model with no entry has a reading of its own. |
| R8 several entries | **kept** | It combines over the accounts of one gateway name and over what the gateway adds on each. The API cannot know either. |

**The chief's first sort, checked.** R2, R3 and R6 stay client-side as sorted, R3 and R6 as one line each. R5 is
half and half: its join with the control is the build's. R7 and R1 move as sorted. R4 does not go away by rebuilding:
a client asks once a day, so a copy is always held past some instants, and the answer is to hand it the periods.

**R8 stays, also for Pi.** Three of Pi's sign-ins reach two providers (`openai` login: `openai-codex` and `openai`,
8 shared ids; `minimax` and `minimax-cn` keys: 6 each). The build could combine those. It would remove no code: both
extensions and Provimux need R8 for a gateway's accounts anyway, and a second, pre-combined kind of record would be
one more thing to read.

---

## 2. The new answer

```
GET /api/v1/readings/{provider}      →  { meta, data: { provider, readings: Reading[] } }
```

One file per provider (`data/readings/<provider>.json`, stored bare; the Worker writes the envelope, as for
`/api/v1/listings/{provider}`). Not paged: the largest answer, `openrouter`, has 715 readings. `meta` is the
envelope every answer has: `dataset_version`, `generated_at`.

**Why a path and not fields of the summary.** A summary is what the website's tables print: about 5 KB each, most of
the Worker's 41 MB bundle, read by a client in pages of 200 that it then cuts down to what the rules read. A
reading is that cut, made once. On the summary it would add about 10 MB to a bundle with a 64 MiB limit, and clients
would still fetch the listing beside it.

### The shape

In the contract's own words (`src/core/contract.ts`). Every key is always present: `null` is unknown, `[]` is none.

```ts
/** One model at one provider, as a client reads it: every value chosen when the data is built. */
interface Reading {
  ref: string;                    // provider/model
  provider: string;
  model: string;                  // the id at this provider
  /** true: an entry. false: a model the provider's listing has and no entry: limits and what it accepts, no more. */
  entry: boolean;
  name: string;
  /** Every id a request may name it by at this provider: the model id, its listing row's id, aliases and variants. */
  names: string[];
  /** What Pi calls it: Pi's provider, the way Pi signed in, Pi's model id (R1). [] = Pi does not reach it. */
  pi: Array<{ provider: string; sign_in: "api_key" | "login"; model: string }>;
  access: "subscription" | "api" | null;
  billing: "per_use" | "reference" | "not_applicable" | "unknown" | null;
  price_from: string | null;
  /** pricing.conditions: what the source says of the price in words. Shown beside a price; changes no rate. */
  price_conditions: string[];
  window: ReadingLimit;           // tokens of input a request can carry
  max_output: ReadingLimit;
  reasoning_levels: string[] | null;   // [] = no reasoning
  input_kinds: string[] | null;
  /** The service tiers a request may name: the values of the service_tier control. null = not stated. */
  service_tiers: string[] | null;
  /** One item per value a request can carry for the cache lifetime, and one for a request that carries none. */
  lifetimes: ReadingLifetime[];
  /** The price, period by period, from generated_at on. [] = no per-token price is known. */
  prices: PricePeriod[];
}

interface ReadingLimit {
  value: number | null;
  /** safe: the safe value. listing: the provider's listing, where the entry has none (R7). null = unknown. */
  from: "safe" | "listing" | null;
  at_least: boolean;              // a lower bound, shown as "at least"
  unknown_reason: string | null;  // safe.<quantity>.unknown_reason.text
}

interface ReadingLifetime {
  /** What the request carries ("5m", "1h", "12h"). null = it carries none. */
  value: string | null;
  /** What the provider is asked to keep, in seconds: the option's; for null, the default's. */
  retention_s: number | null;
  profile: "short" | "long" | null;
  /** The seconds to rely on: safe.cache_short or safe.cache_long by profile. 0 is a value. */
  rely_on_s: number | null;
  /** The lowest lifetime measured through each proxy client, for the profile (R6). */
  through: Array<{ client: string; rely_on_s: number }>;
  /** How a request asks for it. [] = a client asks for nothing: not supported, unknown, or stated in words only. */
  ask: Array<{ endpoints: string[] | null; settings: RequestSetting[] }>;   // endpoints null = every endpoint
}

interface PricePeriod {
  from: string | null;            // an instant in UTC; null on the first period: in effect at generated_at
  until: string | null;           // the instant it ends, not included; null = no later change is known
  introductory: boolean;
  rows: PriceRow[];
}

/** One whole price, in US dollars per million tokens. null = that part is not known. */
interface PriceRow {
  service_tier: string | null;    // the tier the request names; null = it names none
  input_tokens_up_to: number | null;   // the largest request the row prices, cached tokens included; null = any
  input: number | null;
  output: number | null;
  cache_read: number | null;
  /** One item per item of lifetimes, by the same value. */
  cache_write: Array<{ lifetime: string | null; price: number | null }>;
}
```

### How the build makes it

One function, `readingsOf` in a new `src/core/readings.ts`, over the index, the listings and the Pi map. It holds
what moved, and nothing else in the repository does:

- **`pi`** (R1). For each way of each Pi provider, at each providers.dev provider it names: the entry whose `pi.ref`
  is Pi's `provider/model` gets that model; an entry whose `model` no `pi.ref` there claims gets its own id. A listed
  model with no entry gets a `pi` item only where no entry of that way's providers has the same one.
- **`window`, `max_output`, `reasoning_levels`, `input_kinds`, `names`** (R7, rows 3, 19, 20): the safe value, else
  the listing row's (`max_input`, else `context_window`; `max_output`), marked `listing`.
- **`lifetimes`** (R5, R6, rows 15 to 17). One item per distinct value of the `cache.retention` options, and the
  `null` item, which is the default's option where the control has a default, else the short profile with no
  seconds. `ask` is the option's `settings`, else its value at the control's bindings, per `when`; it is empty where
  the control is not `supported`, has `conditions` in words, or has a `when` that is not a list of endpoints. Two
  options of one value that differ in seconds or profile fail the build.
- **`prices`** (R3, R4, R5, row 9). `priceAt` (`src/core/price-at.ts`) is asked at `generated_at` and then at each
  instant it names as a next change, of the base price or of any service tier, and at `introductory.list_from`,
  until none is left. Each period's rows are the base price and each size tier, for no service tier and for each
  one named, every part filled as `tiers` of 1.20.0. `cache_write` gets, for each lifetime, the rate keyed by its
  seconds or its value; a rate keyed by no lifetime is the price of each; for `null`, the rate with no key, else the
  shortest lifetime's. During an introductory period the row for no service tier and the smallest size holds
  `price_in` and `price_out`; every other part and row is `null`, as R4 says today.
- `billing: not_applicable` and `entry: false` give `prices: []`.

A test holds it to today's rules: for every entry of the live dataset and every case of the consistency check (each
size, lifetime, service tier and date), section 3 over the reading gives exactly what the reference reader gives
over the summaries and listings. Zero differences is the acceptance of the task.

---

## 3. What a client still does

This is the whole of the guide's "Reading the data as a client" after the change. The eight rules stay in the guide
under "How a reading is made", as the definition of what the build does.

1. **Which readings.** On one of Pi's own providers: `/api/v1/pi-providers` names the providers; the readings are
   those whose `pi` has Pi's provider, the sign-in and the model id. Behind a gateway: for each account it may try,
   the readings whose `ref` its answers named, else the one it expects. An account that names none is a candidate of
   which nothing is known. No reading: every value is unknown. Never from a model's name, its owner or a host.
2. **Which price.** The period that holds the request's instant (`from` up to, not including, `until`). In it, the
   rows whose `service_tier` is the one the request names (`null` for none), and of those the first whose
   `input_tokens_up_to` is `null` or not below the request's input tokens, cached ones included. No such row: the
   price is unknown. Never another tier's row.
3. **Which lifetime.** The value is the first known of: what the answer reports of its cache writes, where the client
   can tell a reported split from a missing one; what the gateway states it adds; what the request carries; else
   `null`. Where the gateway cannot say what it adds (`adds: null`) and no answer reported it, the value is unknown:
   neither the request's value nor `null` stands in.
   The item of `lifetimes` with that value gives the seconds: through a gateway, `through`'s item of the reader's own
   client, else `rely_on_s`. The same value names the write price in the row's `cache_write`. No item: no lifetime
   and no write price. To ask for a long lifetime, a client sends the `settings` of the `ask` that holds
   for its endpoint, of an item whose `profile` is `long`, and nothing where there is none.
4. **Several readings** (R8, unchanged). A limit or a lifetime is the smallest any states, unknown where one states
   none. The price is the whole row of the dearest: the highest input price, then output, then the first `ref` in
   character order, then the highest write price; unknown where one has none. Any other value is what they all
   state. Once an answer names its entry, that reading alone counts. (Since API 1.27.2, examples version 3: the
   kinds of input and the reasoning levels are read item by item, an item stated where every reading lists it, in
   the order of the first in step 1's order; unknown where one states no list or none is common; `[]` where every
   one states `[]`. The service tiers are not part of it: a request's tier is priced from the whole row, as before.)
5. **Keeping a copy.** A client keeps each answer with its `dataset_version` and `generated_at`, asks again once a day
   with `If-None-Match`, and shows the date of what it holds when a fetch fails. A request names providers, never a
   model.

The rule under them does not change: a client reads what is published. It never multiplies, fills a blank or takes a
value from another reading. `null` stays `null`.

In code this is an estimated 120 lines of TypeScript, 40 of them R8. The reads go from four to two:
`/api/v1/pi-providers` (Pi's own providers only) and `/api/v1/readings/{provider}`. `/api/v1/meta` is needed only for
`stale_after_days`.

---

## 4. No package

**Decision: no package. The guide's five lines, and one examples file that every client runs.**

| Choice | Verdict |
|---|---|
| An npm package for the remainder | No. It serves two of four clients. Go and Python need the examples file anyway, so the file is the real contract and the package a second one. It costs a publish pipeline, a first publication by hand, an exact version in each extension, and a version comparison in the check, for 120 lines. |
| The guide and a shared examples file | **Yes.** One contract for three languages. A client that reads wrong fails its own tests. |
| A check driven by JSON Schema or the OpenAPI | Not alone. A schema says a reading has the right keys; it cannot say a client picked the right row. `Reading` is in `openapi.json` like every component, and the examples' dataset is validated against it in the site's tests. |

**The cost, said plainly** (F6). The five lines exist in each client: whole in the two Pi extensions, in part in Go
(readings, price, R8 for limits) and in Python (price and lifetime). The gateway rules among them have changed four
times in two days. Each such change is then an edit in up to four repositories, held together by the examples. What
makes that acceptable: such a change reaches into a client outside the reader anyway (T-1186 did), and every one
of them is a worked example before it is code. If the same line is edited in both extensions a third time within a
month, reopen this decision for those two alone.

**The examples file.** `https://providers.dev/reading-examples.json`, `version: 2`, kept in the site's `public/`
(`version: 3` since API 1.27.2, when step 5 began to read the two lists item by item).

- `api`: the API version whose readings it holds. `dataset`: `readings` by provider and `pi_providers`, fictional, as
  the two reads give them.
- `examples`: today's 31 and T-1186's, each with its `id`, the lines of section 3 it shows, a route, a situation and
  the values. **The values do not change** from version 1 in version 2: the same ids give the same values. Version 3
  (API 1.27.2) changes one: the kinds of `r8-a-name-on-two-accounts`, unknown in versions 1 and 2, are `text`; the
  site's test asserts every other value of version 1 unchanged, and that one exception, while both exist.
- Each client keeps a copy of one version in its tests, taken with one command, and runs every example it can answer.
  It fails on an example of a line it implements and cannot run. The consistency check compares each copy's checksum
  with the site's and fails on a difference.

**What stays in the site.** `src/core/reading.ts`: section 3 as code, for the examples and for the expected values
of `npm run check:clients`. It is the site's own, imported by nothing outside it.

---

## 5. Compatibility

- **The structure grows:** one path, `/api/v1/readings/{provider}`, and its components (`Reading`, `ReadingLimit`,
  `ReadingLifetime`, `PricePeriod`, `PriceRow`). A minor version: 1.24.0 if the working-day benchmark lands as 1.23.0
  first, else the next free one. `npm run structure:update` in the same commit.
- **Nothing is removed and nothing is deprecated.** The summary's price and lifetime fields are what the website
  prints and what a reading is made from. A client released today (pi-cache-keeper 0.12.0, pi-provimux 105.0.12,
  Provimux pmx.3) keeps working on them. The guide says that a client reads the readings.
- **Our clients switch whole** (the owner's "no legacy code"): each drops the summaries, the listings, its copy of
  the reader and every function section 7 names, in the release that takes the readings. None reads both.
- **A reading grows like everything else:** a new key is a minor version, and a client ignores a key it does not
  read. A key never changes its meaning. A change of the five lines is a change of the guide and of the examples'
  `version`.

---

## 6. Dated changes

**A held copy.** It reads the period that holds the request's instant, and asks again once a day. Nothing else: no
expiry at `until`, no rule for "past the change". It is right for every instant the publication knew of, and a
change authored later reaches it within a day. That is F3 closed: every dated price of the rules is a period, not
only the next.

**The rebuild.** No client waits for it. It matters for the website's headline price and for
`price_at_publication`, which are the price at `generated_at`.

- It works today: the same commit gives another `dataset_version` once a dated rule has taken effect, and the deploy
  gate deploys a scheduled run whose dataset differs from the live one (`scripts/lib/deploy-gate.ts`).
- It is late by up to the gap between two runs: 04:17, 10:43, 16:29, 22:51 UTC, and GitHub starts scheduled runs
  hours late. Every dated change in the data today is at 00:00 UTC (2027-01-01, 01-12, 02-01, 03-01).
- **Decision: one more slot, at 00:07 UTC.** It is also the day's first run, which already deploys for the stale
  marks, so there is no extra deploy. A change at another hour (Devin's at 08:00 UTC) waits for 10:43.
- Not added: a trigger at each instant. It would need a field in `/meta`, an hourly job and a token, for four
  instants a quarter that no client depends on. The page already prints until when a price holds and what follows.

---

## 7. The effect on the plan and the open work

### `clean-architecture-2026-12.md`

| | Was | Now |
|---|---|---|
| A1 | the rules in one npm package | **replaced**: the rules that need no request are the build's (`readingsOf`); the rest is the guide's five lines |
| A2 | the package grows: 1.1.0 (the reading beside the reader), 1.2.0 (the four reads) | **replaced**: that reading is fields of a reading (below); the reads are one `GET` per provider |
| A3 | the examples are the package's test suite | **replaced**: the site's file, version 2, every client's test |
| A4 | Provimux: one Go file, the examples as its test | stands, over readings |
| A5 to A8 | contract 1 gone, the check, `models.json`, pi-cache-keeper's modules | stand |
| A9 | a rule's outcome is tested once, as a worked example | stands; the example is in the site's file |
| A10 | a rule change: site, then a version step per extension | **changed**: most changes are the build's and reach every client with no release. A change of the five lines: guide and examples, then each client. |

What the package's 1.1.0 was to hold, and where each goes:

| Planned export | Now |
|---|---|
| `namedEntries`, `agreed`, `hasUnnamedAccount` | lines 1 and 4, in each client |
| `priceSizes` | the `input_tokens_up_to` of the rows |
| `retention`, `profileOf`, `longOption`, `holds`, `defaultLifetimeMs` | `lifetimes`: `value`, `profile`, `retention_s`, `ask` |
| `carriedLifetime` | stays in pi-cache-keeper: it reads a request's body at the paths `ask.settings` names |
| `lowerBounds` | `window.at_least`, `max_output.at_least` |
| `serviceTiers` | `service_tiers` |
| `heldSummary`, `heldListing` | gone: a reading is already the cut |
| `effortUpdates`, `defaultEffort` | stay in pi-provimux, over the full entry (decision 4) |
| `fetchDataset` (1.2.0) | gone: two reads |

The tasks:

| Task | Fate |
|---|---|
| S1 | done (`208d01c`) |
| S2 | done at `02949cc`; its packaging is undone by S7 below, its move of the reader and examples is kept until then |
| S3, S4 | **cancelled** |
| S5 | **changed**, as S8: the check's header names each client's examples checksum and the API version it reads |
| K2, K3, K17 | **cancelled**, replaced by K18 |
| X1, X2, X4 | **cancelled**, replaced by X5 |
| P2 | **stands, this week**, against today's fields and today's examples file |
| K1, K4, K5 to K16, X3, P1, P3 | stand. K18 comes before K7 and K8 (`data`, `values`), which it shrinks. |

### The open work

- **The held npm publish: cancelled.** Nothing is published. The name is not reserved; no client will ask for it.
- **The benchmark's pricer (Python).** Until G1 it keeps its own R3 to R5, as its header says. This week it gets a
  guard (G0): it refuses an entry whose introductory price is still in effect on the run's date (`list_from` after
  it) or whose `next_change` falls before the run's end, as it already refuses an entry with no price. With G1 it
  stores the readings it used, as published, in the run's `prices`, and prices with lines 2 and 3: about 30 lines,
  held by the examples. The run's schema changes with it (`prices.entries`, and `reader` becomes the examples'
  version), and so does its mirror in the site.
- **Provimux's Go reader.** P2 this week. Then P4: it asks for `/api/v1/readings/{provider}` in place of the
  summaries and the listings, `ModelValues` reads `window` and `max_output`, and `PriceOf` reads a period's row. The
  four lifetimes named in code go: a write is priced by the `lifetime` whose `retention_s` the answer reported.
  Savings prices a row at the row's own instant; a row older than the copy reads the first period, as today.

---

## 8. The order of work

One worker each. A line runs in order; the lines run in parallel.

```
this week   P2 · T-1186 · G0
site        S6 ─ S7 ─────────── S8
clients          (after S7)  K18 · X5 · P4 · G1
```

### This week (cutoff Friday 4 December 18:00; money bugs only)

| # | Task | Repository | Release |
|---|---|---|---|
| P2 | R4's introductory price in the Go reader, with the examples of today's file as its test (F5) | Provimux | pmx.4 if the owner takes it |
| T-1186 | `adds: null` is unknown, to its end: the reader, the guide, the examples, and the same in pi-cache-keeper where it is missing | site, pi-cache-keeper | as planned |
| G0 | The pricer refuses an entry with an introductory price in effect or a dated change inside the run (F4) | groundtruth | none |

Nothing of this design is released this week: it fixes no wrong amount that these three do not.

### After the cutoff

| # | Task | After | Release |
|---|---|---|---|
| S6 | The readings: `src/core/readings.ts`, the components, the path, the files, the Worker's route, the structure record, the file count stated. Acceptance: zero differences against the reference reader over the live dataset (section 2). The 00:07 slot in `publish.yml`. No client changes. | the working-day work lands, so the version is known | API 1.24.0 |
| S7 | The guide: the five lines, and "How a reading is made". Examples version 2 in `public/`, same values. `src/core/reading.ts` as section 3. `packages/reading/`, `publish-reading.yml` and the tag pipeline go; README and AGENTS say so. `check:clients` takes its expected values from the readings. `clean-architecture-2026-12.md` marks A1 to A3 replaced. | S6 | none |
| K18 | pi-cache-keeper reads readings: its `reading.ts` is section 3; the copy of the reader, `heldSummary`, `heldListing`, the paging and the functions of section 7 go; a store of the old reading is fetched again, not migrated. | S7 | 0.13.0 |
| X5 | pi-provimux the same: `extensions/reading.ts` is section 3; `registered.ts`, `sources.ts` and `providers-dev.ts` lose what section 7 names. | S7 | 106.0.x |
| P4 | Provimux's reader over readings (section 7). | S7, P1 | the release after pmx.4 |
| G1 | The benchmark's pricer over readings, and the run's schema. | S7 | none |
| S8 | The check's header: each client's examples checksum and API version (S5 as changed). | K18, X5, P4 | none |

Each client's release needs a run of `npm run check:clients` with no difference in its column, as today.

## Not proven

- That `ask` can be written for every control from `settings`, `bindings` and `when` without a choice. 35 options
  have a `when`, all on `request.endpoint`; six entries (`moonshotai/kimi-k3` and its like) list one value once per
  endpoint. S6 shows it against what pi-cache-keeper sends today, in the check.
- That `priceAt`, asked at each instant in turn, ends. S6 bounds the walk and fails the build past the bound.
- The size of the readings: 10,779 records today (6,529 entries, 4,250 listed models with no entry). Estimated at 1
  to 1.5 KB each, so about 15 MB in 333 files. S6 states the measured size and the file count.
- That the 31 examples keep their values with no exception. One place to watch: an introductory period on a
  request above a size tier, which is "unknown" today and must be a row of nulls, not a missing row.
- The counts are of dataset `e3922d25a7dbf33c`. The files named for the clients are from the commits at the top, by
  reading, not by a build.
