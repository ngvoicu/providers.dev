# Clients read providers.dev as is

> **The reads below are retired; the rule stands** (updated for `/api/v3`). Every `/api/v1` path this document names
> (the summaries, the listings, `/api/v1/pi-providers`, `/api/v1/meta`) and `/reading-examples.json` were retired on
> 2026-12-07 and answer `410 Gone` (`retiredV1Response`, `src/core/v3/api.ts`), and `/api/v2/*` was superseded by
> `/api/v3/*` (and answers `404`). The owner's rule of "Why" holds unchanged: Provimux, pi-provimux and pi-cache-keeper
> read providers.dev as is, and a client never re-ranks sources, fills a blank or matches a name. What changed is where
> they read:
>
> - **`GET /api/v3/readings/{provider}`** is the one client contract: one reading per model, every value already
>   chosen by the build (the rules R1 and R3 to R7 run once there, `docs/design/api-answers-first.md`), with its stamp:
>   `limits` with `source` and `date`, `price` with `source` and `date`, and each cache profile's `rely_on_s` with its
>   `source` and `date` (and per-client `through` overrides). A client keeps only the steps that depend on its own
>   request or gateway (`src/core/v3/readings.ts`).
> - **`GET /api/v3/meta`** replaces `/api/v1/meta` and `/api/v1/pi-providers`: `dataset_version`, `generated_at`, and
>   `directory.providers` and `directory.pi_routes` (which providers.dev providers a Pi provider is, by key and by
>   login).
> - **`GET /api/v3/examples.json`** replaces `/reading-examples.json`: the worked examples every client runs as its
>   conformance test, pinned by SHA-256 in each client (`npm run check:clients` compares the pins).
> - **The truth standard (2026-12-11)** fixes what the readings say: one source order (`VALUE_SOURCES`,
>   `src/core/safe.ts`: measured, providers.dev with its corrections and withheld values from `data/authored/`,
>   `provider-docs`, models.dev, pi.dev, else `null`), pi.dev never the source of a cache lifetime, a listing value
>   labelled `"listing"`, and every entry page saying what its reading says (`tests/page-api-parity.test.ts`;
>   `design/sources-side-by-side.md`, the box at its top). A client uses a stamp only to label a value's origin and to
>   hold back spending on it: pi-cache-keeper refuses a paid keep-warm on a cache lifetime that rests on models.dev or
>   pi.dev.
>
> The sections below are kept as the record of the design as decided on 2026-12-01, its inventories and its reasons.

Status: decided on 2026-12-01 ("Decisions", below). Built in this repository: the reading rules in the API
documentation, the reference reader, the worked examples and the consistency check (sections 1, 3 addition 2, and 6;
"What is built", at the end), and addition 1 as API 1.20.0 (1.18.0 and 1.19.0 went to other changes of the same day).
Not built yet: the data items b to e, and the three clients' changes. D8 was replaced on 2026-12-02 (below): contract 1
goes in Provimux 8.1.8-pmx.4, and the consistency check no longer reads it. Written 2026-12-01 against the site's `main` at `5352624` (API 1.17.0, dataset
`2fdedcfad0a038dc`), pi-cache-keeper `d813ae2`, pi-provimux `5adebf8` and Provimux `origin/main` `048bf6d`.

The other design notes of this repository are in `design/`. This one is at the path its brief named.

## Why

The owner's rule (2026-12-01): Provimux, pi-provimux and pi-cache-keeper read providers.dev's data as is, for
everything: cache, prices, windows and the rest. No tricks in any client. Where providers.dev has no value, a client
says unknown or uses 0. It never guesses. What a request or an answer says, and what a gateway does to a request,
are not data and are still read where they happen.

Three inventories (one per client) found the opposite today. Each client holds its own rules on top of the data:
name maps that guess a model's maker, defaults for a missing window, prices from Pi's catalog or OpenRouter, a
lifetime rule in the gateway, and three different orders of "which source wins". This document is the contract
that replaces them.

## The design in short

- **One source, three readers.** Each client reads providers.dev's API itself. Nothing in between holds a copy that
  a client reads values from.
- **Four reads cover everything.** The entry's summary (`/api/v1/entries`) for every value. The provider's listing
  (`/api/v1/listings/{provider}`) for what a model accepts and for a limit the entry lacks. `/api/v1/pi-providers`
  for which provider a Pi provider is. `/api/v1/meta` for the dataset's version and date.
- **A client looks up and chooses, and does nothing else.** It finds the entry by a key, and chooses among published
  values by eight rules (R1 to R8, section 1) that providers.dev states in its API documentation. It never
  multiplies, takes a value from another entry, fills a blank, or matches a name.
- **Provimux gives identity, not data.** It says which entry an answer was and what it added to the request. Every
  value then comes from providers.dev.
- **One addition to the API's structure** (1.18.0): the price in effect, whole, so that no client reads pricing
  rules. Everything else is data filled into fields that exist, and one page of documentation.
- **Unknown is shown as unknown.** Where Pi's model object needs a number, the client writes 0. No default stands in.
- **One check anyone can re-run** (section 6). For every model and route, on a login as on a key, it puts what
  providers.dev publishes beside what Provimux holds, what pi-provimux registers and what pi-cache-keeper shows, and
  reports every difference.

## Decisions (2026-12-01)

The chief decided the eight questions below on 2026-12-01. The rules of section 1 are written to them.

- **D1.** Through a gateway, a reader takes the lifetime measured for its own client where one is published, else the
  safe value. It is a rule: R6.
- **D2.** A model no answer has named yet is valued by the entry Provimux states it expects, where its routing leaves
  no doubt. Stating it is Provimux's work, later; R2 says how a reader uses it.
- **D3.** A gateway that names no entry: every value is unknown, said once (R2).
- **D4.** The Codex windows are measured before pi-provimux switches. That is in the measurement plan, not here.
- **D5.** One name served by several entries, not known which: the smallest limit and lifetime, and the dearest whole
  price. One stated rule: R8.
- **D6.** The map from a request Provimux sent to a providers.dev provider stays in Provimux.
- **D7.** Fast and Ultra Fast prices are published worked out (API 1.18.0, addition 1, a task of its own).
- **D8.** Provimux keeps its contract-1 figures frozen for two releases. **Replaced on 2026-12-02** by decision A5 of `clean-architecture-2026-12.md` (the owner: no frozen old format):
  Provimux removes contract 1 in 8.1.8-pmx.4, and every reader of it goes. The check has no contract-1 column and no
  `frozen (contract 1)` kind (section 6).

## What the chief had to decide

Each had a recommendation; the decisions are above. The sections give the detail.

| # | Decision | Recommended |
|---|---|---|
| D1 | **Through Provimux, which cache lifetime counts.** providers.dev's safe value of a login entry is the vendor's own client's where one was measured. The lifetime measured through Provimux is published beside it and often differs: `openai-codex/gpt-6.2-sol` 150 s safe, 0 s through Provimux; `gpt-6.2-astra` 1,200 s and 0 s; `gpt-6.1-terra` 1,500 s and 900 s; `gpt-6-astra` 300 s and 7,200 s. Provimux applies its own rule for this today (`rely_on_s`). Either the clients read the safe value only, or providers.dev states the rule (R6) and the client reads the item of its own client. | State R6. Reading the safe value only would run keep-warm on a 150 s clock where the cache was measured not to hold through Provimux. |
| D2 | **A model no answer has named yet.** Provimux names an entry per answer, on purpose ("a fact of one answer, never of an account"). So a model never used on an account has no entry: price, window and lifetimes are unknown until its first answer. pi-provimux covers this today with a price matched by name. Either accept unknown until the first answer, or have Provimux also state the entry it expects for a model on an account where its routing leaves no doubt. | Provimux states the expected entry. Without it a new install shows every model at $0 with no window. |
| D3 | **A gateway that names no entry** (plain CLIProxyAPI, a Provimux before answers were named). Nothing ties its models to providers.dev, so every value is unknown there. | Accept. pi-provimux says once that this gateway names no entry. |
| D4 | **Codex login windows change.** pi-provimux registers 500,000 for `gpt-6.2-sol` and 272,000 for `gpt-6.2-astra` (the gateway's catalog; Pi's catalog says the same). The entries say 922,000, from models.dev, marked as differing from Pi. Four sibling entries were measured on the login at about 921,000 (`gpt-6-astra`, `gpt-6-luna`, `gpt-6.1-sol`, `gpt-6.1-terra`) where Pi says 272,000 or 500,000. | Measure `gpt-6.2-sol`, `gpt-6.2-astra` and `gpt-6-sol` on the login before pi-provimux switches. |
| D5 | **One name, several entries, and it is not known which serves** (Pi's ChatGPT login is `openai-codex` or `openai`; a gateway name answered by two entries). `/api/v1/pi-providers` already says "what they agree on, or the smaller value". R8 makes it exact: the smallest limit and lifetime, the dearest whole price. The other choice is unknown wherever they differ. | R8. |
| D6 | **Provimux's map from a request it sent to a providers.dev provider** (`api.anthropic.com` with a login's token is `claude-subscription`). providers.dev publishes no host or credential kind. Either the map stays in Provimux as the gateway naming its own routes, or providers.dev publishes it. | Keep it in Provimux, in one place. It is no value of a model, and only the gateway knows what it sent. |
| D7 | **Fast and Ultra Fast prices.** A service tier's price is a multiplier in `pricing.rules`. Reading it as is needs the worked-out rates (section 3, addition 1). Without them a client multiplies, or the price of a Fast request above a size tier is unknown. | Add them (API 1.18.0). |
| D8 | **The figures' published promise.** Provimux's figures are "contract 1", and its design promises that a breaking change is served as contract 2 with contract 1 still answered for at least two releases. Contract 1 carries what this design deletes (`rely_on_s`, the billing kinds made one, prices worked out from rules). Either it is served, frozen, for those two releases, or the owner's rule ends it at once. | Keep the promise: serve it frozen for two releases and say so in the notes. No client of ours reads it from its next release. **Replaced on 2026-12-02** by decision A5 of `clean-architecture-2026-12.md` (the owner: no frozen old format): removed in pmx.4. |

---

## 1. Each value, its field, how to choose, and what to show without it

### Where a client reads

| Read | What it gives |
|---|---|
| `GET /api/v1/entries?provider=…` | The summary of every entry of the providers named: all values below unless a row says otherwise. Paged, 200 a page. |
| `GET /api/v1/listings/{provider}` | Every model the provider offers, each with `entry`, `aliases`, `variants`, `reasoning`, `input_modalities`, `context_window`, `max_input`, `max_output`. |
| `GET /api/v1/pi-providers` | For each of Pi's providers, the providers.dev provider with a key and with a login. |
| `GET /api/v1/entries/{provider}/{model}` | The entry in full, for the few capabilities a summary does not carry. |
| `GET /api/v1/meta` | `dataset_version`, `generated_at`, `stale_after_days`. |

A client keeps the answers on disk with `dataset_version` and `generated_at`, asks again once a day with
`If-None-Match`, and shows the date of what it holds when a fetch fails. A request names providers, never a model.

### The rules for choosing

providers.dev states these in its API documentation (section 3, addition 2; the guide's section "Reading the data as
a client", `/docs/api/#reading`). A client implements them and no other. The rules below are as decided on
2026-12-01; where the decisions made a rule more exact than the first draft, the text says so in brackets.

- **R1. The entry of a Pi model on one of Pi's own providers.** `/api/v1/pi-providers` gives the providers.dev
  provider or providers for Pi's provider and the way Pi signed in (a key or a subscription login, which the session
  knows). At that provider the entry is the summary whose `pi.ref` is Pi's `provider/model`. Where no summary there
  has that `pi.ref`, it is the one whose `model` is exactly the id Pi sends. An empty `providers`, a Pi provider the
  list lacks, or no such summary: no entry.
- **R2. The entry of a model behind a gateway.** It is the `provider/model` the gateway names, exactly as named: on
  the answer, else for the model on the account. A client never works out an entry from a model's name, its owner or
  a host. A ref with no summary is no entry. [D2: before any answer, the entry the gateway states it expects for the
  model on an account, where its routing leaves no doubt. D3: a gateway that names no entry gives no value, and the
  client says so once. The entries of a gateway's model are those named for each account it may try, in order;
  several: R8.]
- **R3. The price by size of request.** The tier with the largest `input_tokens_above` that the request's input
  tokens (cached ones included) are above. Above none: the base rates.
- **R4. A dated change.** `price_at_publication` holds from `generated_at` until `next_change.at`. A copy still held
  at or after that instant reads `next_change.rates`. [Where `pricing.introductory` is set, `price_at_publication` is
  the list price from its `list_from`; before that day the introductory price applies: its `price_in` and
  `price_out` for input and output. It states no other part, so before `list_from` the cache-read and cache-write
  prices are unknown, and so is the whole price of a request above a tier's size or naming a service tier.]
- **R5. The lifetime asked for.** A request's lifetime is the first of these that is known: what the answer reports
  of its cache writes; the value the request carries when it reaches the provider (the client's, or one the gateway
  states it adds) [the gateway's, where it states one, else the client's: it is the last to touch the request]; the
  `default` of the entry's `cache.retention` control. [A client that cannot tell a reported split of the cache writes
  by lifetime from a missing one (Pi turns a missing 5-minute/1-hour split into all 5 minutes) takes the next source:
  the value the request carries (the gateway's, else the client's), then the default.] The option with that value gives
  `retention_s` and `profile`. The lifetime to rely on is `safe.cache_short` or `safe.cache_long` by that profile.
  The cache-write price is the rate keyed by that `retention_s`. With no lifetime known the profile is short, and
  the write price is the rate with no lifetime key, else the rate of the shortest lifetime (the default write, as
  1.17.0 states for a tier). A value no option names selects nothing. [A write rate keyed by no lifetime is the price
  of every lifetime; where the rates are keyed by other lifetimes only, the lifetime asked has none. An option whose
  value is null is what a request sends when it names none: no value selects it. Where the gateway states that what it
  adds is unknown (`adds` null), the value the request carries is unknown: no lifetime and no write price, whatever
  the client sent (contract 2, Provimux 8.1.8-pmx.4, where a configured payload rule can reach the request's cache
  fields; the chief, 2026-12-02, on the review that found a payload override can
  turn a 30-minute write at 10 into a 12-hour write at 20; worked examples `r5-codex-login-adds-unknown`,
  `r5-claude-login-adds-unknown`, `r8-claude-entry-on-two-accounts-one-adds-unknown`).]
- **R6. Through a proxy** (decision D1). A reader that is one of the clients providers.dev measures with reads, for
  the profile, the lowest `lifetime_s` of the measured items of `cache_lifetime.lifetimes` whose `client` is its own.
  Pi with pi-provimux through Provimux is `agent+cliproxyapi`. Where there is no such item it reads the safe value.
  [D1: through a gateway, the lifetime measured for the reader's own client where one is published, else the safe
  value.]
- **R7. A limit the entry lacks.** Where `safe.input_window.value` or `safe.max_output.value` is null, or the model
  has no entry, the listing's row of the model gives it: `max_input`, else `context_window`, for the window;
  `max_output` for the output. The client marks it as listed, not as a safe value. A listing gives no price and no
  lifetime. [The same row gives rows 19 and 20: `reasoning.levels`, none where `reasoning.supported` is false, and
  `input_modalities`.] [Since 2026-12-12, a limit providers.dev withholds on purpose is no such gap: it stays unknown,
  and the listing does not fill it. The summary shows it: the item of `safe.<quantity>.sources` whose `source` is
  `safe.<quantity>.source` has `withheld: true`. An `unknown_reason` alone does not mean this. `alibaba/qwen4-max` is
  one: its modes share one context but cap the input differently, so no one input window holds for every request. The
  rule is in [provider-docs-source.md](provider-docs-source.md#annotations-and-independent-corrections-2026-12-12).]
- **R8. Several entries, and it is not known which serves** (decision D5). A limit or a lifetime is the smallest any
  of them states, and unknown where one of them states none. The price is the whole price of the one entry with the
  highest input price in effect (then the highest output price, then the first ref in character order). Parts of two
  entries are never mixed. Once an answer names its entry, that entry alone counts for that answer. [D5. The price is
  unknown where one of them has none; the dearest entry's `billing` and `price_from` go with its price. Any other
  value (access, the long option) is the one they all state, unknown where two differ. Since API 1.27.2 (approved by
  the owner on 2026-12-02) the two lists, the levels and the kinds of input, are read item by item: an item is stated
  where every entry lists it, in the order the first lists them, so thinking can be turned off (`none`) only where
  every entry lists it; where one states no list or they have no item in common, the list is unknown; where every
  one states `[]`, it is `[]`; the same items in another order are those items, in the first one's order (the first in
  R1's and R2's order; the order of the kinds carries no meaning). Until then a Claude login (text, image) beside
  Anthropic's API (text, image, pdf) gave no kinds at all. The service tiers are not part of this reading: a
  request's tier is priced from the whole price of the dearest, as before. An
  account that may answer and names no entry, beside accounts that name one, is a candidate of which nothing is known:
  every value is then unknown (review of 2026-12-01; worked example `r8-an-account-that-names-none`). An entry two
  accounts name is a candidate on each, with what the gateway adds on that account (R5). Where one adds 1h and the
  other adds nothing, the lifetime is the smaller, short one, and the price is the entry's price with the 1h write,
  the dearer: after the ref, the highest cache-write price decides. When two accounts name the same entry, an unknown
  write price ranks as the dearest (never priced at the known one) (worked examples `r8-one-entry-on-two-accounts`,
  `r8-one-entry-on-two-accounts-after-an-answer`).]

### The values

Fields are of the entry's summary unless the row names another read.

| # | Value | providers.dev field | How a client chooses | Shown when it is missing |
|---|---|---|---|---|
| | **Which entry** | | | |
| 1 | The entry of a model on Pi's own provider | `/api/v1/pi-providers`: `api_key.providers`, `login.providers`; the summary's `pi.ref`, `model` | R1; several providers: R8 | "no data for this model"; every value below unknown |
| 2 | The entry of a model behind Provimux | none: Provimux names it (`X-Provimux-Entry`, `answered[].entry`, section 4) | R2; several: R8 | every value unknown; the footer says no entry was named |
| 3 | The entry of an id that is another spelling (a Devin effort variant, an alias) | listing: the model whose `id`, `aliases` or `variants` has the id sent; its `entry` | exact match | no entry |
| 4 | Subscription or API | `access` of the entry | which side of row 1 is used is Pi's fact; behind a gateway it is the named entry's | "sub or api" |
| 5 | The model's name | `name` | a gateway model keeps the name of the gateway's route | the id |
| | **Price** | | | |
| 6 | Input, output, cache read | `price_at_publication.rates[]`: `meter` `text.input`, `text.output`, `text.cache_read`, in USD per 1,000,000 tokens. The first two are `price_in`, `price_out`. | R4; by size, row 8 | "price unknown"; 0 in Pi's cost |
| 7 | Cache write | `price_at_publication.rates[]`: `meter` `text.cache_write`, keyed by `lifetime_s` or `lifetime_value` | R5 | 0 in Pi's cost; keep-warm treats a refresh as unpriced. [As of 2026-12-27, the model pi-provimux registers counts a write at the input rate where no price of any entry the route may reach states a cache-write rate, for any request (its `writesCostInput`, since 105.3.2). On the Messages API, and where a rate is stated for other requests only, an unpublished rate stays unknown, 0.] |
| 8 | The same by size of request | until 1.18.0 `safe.price.sources[]`, the item whose `source` is `safe.price.source`: `tiers[]` (`input_tokens_above`, the four parts, `cache_write_lifetimes`), where a null part keeps the rate of the tier below it. From 1.18.0 `price_at_publication.tiers[]`, every part filled. | R3; R5 for the tier's write | no tiers: the base rates at every size |
| 9 | Fast, Ultra Fast and any other service tier | from 1.18.0 `price_at_publication.service_tiers[]`, the item whose `value` is the tier the request sends | exact match; R3 and R5 inside it | the tier's price is unknown: 0, and the footer says so. Never the base price, never another tier's. |
| 10 | What the price is | `pricing.billing`, `price_from` | `per_use`: the provider's price. `reference`: "counted at the API list price of `price_from`"; the entry's own rows 6 to 9 already are that price, and no other entry is read. `not_applicable`: no per-token price. `unknown`: the rates as listed, marked "billing not established". | "no per-token price"; 0 |
| 11 | Whose price, and whether sources agree | `safe.price.source`, `.date`, `.agreement` | none | no source named |
| | **Limits** | | | |
| 12 | Context window (Pi's `contextWindow`, the footer, compaction, the fit of a fallback model) | `safe.input_window.value`. Beside it `at_least`, `scope`, `window_tokens`, `unknown_reason`. | as is. `at_least` is shown as "at least"; it never raises or lowers the value. R7 where null. | "window unknown" with `unknown_reason.text`; 0 in Pi; no compaction by window |
| 13 | Output limit (Pi's `maxTokens`) | `safe.max_output.value` (the summary's `max_output`) | as is; R7 where null | "unknown"; 0 in Pi. A model with no output limit is not registered in the Claude Messages format, which must send one. |
| | **Cache** | | | |
| 14 | The lifetime to rely on | `safe.cache_short.value`, `safe.cache_long.value`, with `source`, `date`, `unknown_reason` (the same numbers are `cache_lifetime.short.safe_s` and `.long.safe_s`) | R5 for the profile; R6 through a proxy | "cache lifetime unknown" with `unknown_reason.text`; no countdown, no keep-warm. 0 is a value: no cache to rely on. |
| 15 | Whether a lifetime can be asked for, and how | `request_controls.items[]`, the item with `id` `cache.retention`: `support`, `options[]` (`value`, `attributes.retention_s`, `attributes.profile`, `settings`, `when`), `bindings`, `conditions`. `cache_retention` is its `support`. | The option whose `profile` is long. The client sends its `settings`, else its `value` at one of `bindings`. An option's `when` must hold for the request. [As of 2026-12-12, pi-cache-keeper's own choice on the readings, which the check's expectation (`pi-expected.ts`) follows: a published long option alone does not show a longer lifetime. It names one only where every reading the route may reach supports it for the request's API, the short and the long profile's lifetimes are both known and the long one is greater, and all name the same value with the same body settings; else none. Through Provimux a lifetime is the profile's `through` entry's `rely_on_s` for `agent+cliproxyapi` where published, 0 included, else `rely_on_s`. Not a rule of these fields: the reference reader names the long option without it.] | support unknown or unsupported, no long option, or a restriction stated only in words (`conditions`): the client asks for nothing and says "long retention: not supported" or "unknown". |
| 16 | The lifetime of a request that asks for none | the same item's `default.value`, then that option's `retention_s` | exact | unknown |
| 17 | The seconds of a value a request names ("5m", "1h", "12h", "24h") | the option with that `value`: `attributes.retention_s` | exact | the value is shown as sent, with no seconds |
| 18 | Whether the model caches, and how | `cache`, `cache_modes`, `cache_mode_support` | none | unknown |
| | **What the model accepts** | | | |
| 19 | Reasoning, and its levels | listing: the model's `reasoning.supported`, `reasoning.levels` | as is. Mapping a level's name to Pi's own level is wiring. A level Pi has and the list lacks is not offered. | no reasoning registered; "off" only |
| 20 | Kinds of input | listing: `input_modalities` | as is: text, image | text only |
| 21 | Service tiers a request may name | `request_controls.items[]`, the item with `id` `service_tier`: `options[].value` | a tier is offered where this lists it and the gateway lists the model as taking tiers | no tier offered |
| 22 | Effort and tools changed mid-conversation, tool search | the full entry: `api.<format>.capabilities.effort_updates`, `.tools.updates`, `.tools.search`, else `capabilities.effort_updates` | the format the route uses. The adapter's switch is on only where this says yes and the gateway says it passes it. | the switch stays off |
| 23 | The effort of a request that names none | the full entry: `capabilities.reasoning.default.value` | as is | none is sent |
| | **Freshness** | | | |
| 24 | Which dataset, and how old | `/api/v1/meta`: `dataset_version`, `generated_at`, `stale_after_days` | refetch daily | the held copy with its date; nothing held: every value unknown |

Not data, and read where it happens: the ttl a request carries, the usage an answer reports (cache reads, writes and
their split by lifetime), which account and entry answered, whether Pi signed in with a login, and what the gateway
added to the request.

---

## 2. Each client: what goes, what stays

Line numbers are those of the inventories, at the commits named at the top.

### pi-cache-keeper

**The one structural change.** Today providers.dev's value is written into Pi's `models.json` only where Pi has
none, and every decision then reads Pi's model object. So Pi's or pi-provimux's value wins almost everywhere. After:
the footer, keep-warm and compaction read the entry's values, and where the entry has none they say unknown. The
extension writes into `models.json` what providers.dev publishes and nothing else, and takes back an earlier write
of its own once providers.dev no longer has the value.

| Deleted | File | Replaced by |
|---|---|---|
| "Only where Pi has none" for the output limit, the lifetimes and the price; `Math.max` on a lower-bound window | `model-data.ts:598-611` (`desiredOverride`) | rows 6 to 14, written whenever published |
| Reading Pi's model for the lifetime, the price and the window | `cache-state.ts:56-57`, `index.ts:1264`, `footer.ts:325-328`, `keep-warm.ts:289-305`, `config.ts:226-241`, `fallback-compaction.ts:110-118`, `index.ts:2517-2527`, `index.ts:2818-2819` | the entry's values |
| `SUBSCRIPTION_PROVIDERS` table | `model-data.ts:385-390`, `402-410` | R1; before the first read, unknown |
| "Pi's model id is the entry's model id" as the only match | `model-data.ts:425-430` | R1 (`pi.ref` first) |
| Values left out because their source is pi.dev | `model-data.ts:225-231`, `265` | `safe` read whole |
| The pricing-rule reader: conditional rules dropped, the shortest write taken, tiers rebuilt | `model-data.ts:162-222` (`costOf`) | rows 6 to 8, R3, R5 |
| The API twin: `apiTwin`, `MAKERS`, `MODEL_NAMESPACE_PREFIX`, `keyOf`, the maker's provider added to the fetch | `model-data.ts:483-540`, `index.ts:1147-1158`, `1414-1421` | row 10 (the early step, 0.11.5, removes it first) |
| "sub, counted at" from Pi's catalog price | `footer.ts:433-447` | row 10 |
| The reader of Provimux's figures, and "figures first" for the price, the lifetime and the access | `model-data.ts:1043-1101`, `index.ts:1151-1161`, `1311-1331` | the named entry, looked up in the extension's own copy |
| OpenAI's 30 minutes, Kimi's 5 minutes and 1 hour, and the hosts they are assumed on | `cache-state.ts:7-16`, `58-62`, `index.ts:288-292`, `756-763` | row 14 (`openai/*` and `moonshotai/kimi-k3*` publish these numbers) |
| OpenAI's default of 30 minutes; Anthropic's default of 5 minutes | `keep-warm.ts:48`, `75-78`, `141`, `lifetime-evidence.ts:84-88` | row 16 |
| The family tests that decide when to send a 12-hour prefix and Kimi's 1-hour ttl | `cache-state.ts:10-16`, `cached-request.ts:108-120`, `index.ts:412-415`, `2236-2239` | row 15: sent only where the entry's control has a long option for the request's format |
| The sentence "on Anthropic's API 1 h instead of 5 min" | `index.ts:2877-2884` | the options of row 15 |
| The smallest value over several entries, with "⚠ shorter values" and "price ?" | `model-data.ts:282-330` (`mergeFacts`), `560-561`, `index.ts:1068-1076` | R8, one implementation |
| Access read from the words "sub" and "api" in a model's name | `fallback-compaction.ts:157-172` | row 4 |
| A lifetime under 60 s hidden as "no lifetime" | `model-data.ts:15`, `271` | the published value is shown; that keep-warm needs 60 s is the extension's own limit, said as such |

| Kept | File | Why |
|---|---|---|
| The ttl and retention a request carries, read from its body | `keep-warm.ts:60-82`, `130-170` | request reading |
| The write split of an answer, and an hour served on a marker with no ttl | `lifetime-evidence.ts:43-55`, `cache-state.ts:84-89`, `cache-clock.ts:172-176` | answer reading |
| The two buckets an answer reports as 5 minutes and 1 hour | `cache-state.ts:5`, `71-76` | the answer's own field names state the duration |
| Whether Pi signed in with a login | `index.ts:1035-1048` | Pi's fact |
| The route, the account and the entry that answered, from pi-provimux's events | `model-data.ts:998-1040`, `footer.ts:109-130` | answer reading and the gateway's statement |
| Which request formats are read and re-sent, the refresh's output cap per format, the diagnostics list | `index.ts:371`, `377`, `227`, `keep-warm.ts:21-22`, `50`, `fallback-compaction.ts:54-55` | API wiring |
| The refresh lead, the 60 s minimum period, 10 refreshes without a price, the 90% cached share, the compaction settings and their defaults | `keep-warm.ts:200-209`, `261`, `index.ts:222`, `398`, `config.ts:26-45` | the extension's own behaviour, not model data |
| Sending the long option itself | `cached-request.ts`, `index.ts:421-437` | request shaping; what to send comes from row 15 |

### pi-provimux

| Deleted | File | Replaced by |
|---|---|---|
| The defaults 128,000 and 16,384 | `lib.ts:59-60`, `644`, `651` | rows 12 and 13; unknown is 0 |
| The gateway's window and output limit as the model's | `lib.ts:639-645`, `910-915`, `figures.ts:6-8` | rows 12 and 13 of the entry, R7, R8 |
| The gateway's reasoning levels and input kinds as the model's | `lib.ts:572-604`, `638` | rows 19 and 20 |
| Pi's built-in catalog matched without a namespace and by a normalised name; its fallback models' prices | `lib.ts:781-814` | exact id only, for adapter switches (kept, below); no price is taken from it |
| The price statement reader, with the shortest write and null as 0 in a tier | `prices.ts:85-121`, `148-162` | rows 6 to 8 |
| The Fast rule reader, and Ultra Fast priced as Fast | `prices.ts:164-229`, `fast.ts:34` with `index.ts:354`, `834`, `1199` | row 9, by the tier sent |
| `dearest` | `prices.ts:236-252`, `lib.ts:979-988` | R8, one implementation |
| The twin: `reference_ref` borrowed for Fast rules, `canonical_id`, the maker by name prefix | `prices.ts:282-313` | row 10 |
| The name lookup: `MODEL_NAMESPACE_PREFIX`, `MODEL_PROVIDER_PREFERENCES`, `MODEL_PRICE_ALIASES`, `matchModelPrice` | `prices.ts:317-439`, `lib.ts:648` | R2: no entry, no price |
| The reader of `api.json` | `prices.ts:254` (`recordsFromCatalog`), `477-503` | the summaries of the providers its entries name, kept a day |
| Prices and limits taken from Provimux's figures, and figures handed on to pi-cache-keeper | `lib.ts:923-937`, `figures.ts:54-96`, `upstreams.ts:294`, `792` | its own copy, by entry ref; the event carries refs and what the gateway adds, no values |
| Routes worked out from credentials, hosts and owners; a model id taken from Pi's catalog | `upstreams.ts:104-150`, `159`, `170-186`, `225-226` | R2: the entries Provimux names |
| Which models take a tier, from the gateway alone | `lib.ts:610-612`, `992-1000` | row 21 |
| `supportsMidConvoEffort` from the gateway alone | `lib.ts:614-616`, `677` | row 22 |
| "medium" as the request's effort | `codex-stream.ts:169` | row 23 |

| Kept | File | Why |
|---|---|---|
| Which models exist, their ids and base names | `lib.ts:606`, `631-633`, `698-750` | the gateway decides what it serves |
| The request format and the base URL | `index.ts:556`, `lib.ts:222-258`, `900-907`, `970-975` | which format the gateway accepts is the gateway's fact. Its test "the gateway reports an output limit" becomes "row 13 has a value". |
| `sendSessionAffinityHeaders` | `lib.ts:42-44`, `index.ts:563` | how Provimux binds a conversation |
| Pi's adapter switches for a model (the compat flags, the value Pi sends for each level), read from the installed Pi by exact id | `lib.ts:674`, `781-790` | they shape Pi's own request and belong to the Pi that is installed. Which levels and features the model has comes from rows 19 and 22. |
| The tier names sent, and a level moved to one the model has | `fast.ts:34`, `codex-stream.ts:121`, `thinking-levels.ts:330-412` | request shaping, over rows 19 and 21 |
| "answered: …" in the footer, and its wording maps | `upstreams.ts:394-480`, `sources.ts:56-77`, `answered-footer.ts:34-41` | answer reading; the maps are words for the gateway's credential kinds |
| A model kept 7 days after the gateway stops listing it; the age of the price copy | `lib.ts:1016`, `1028-1105`, `prices.ts:29` | the extension's own behaviour |

### Provimux

| Deleted | File | Replaced by |
|---|---|---|
| `rely_on_s`, and which client counts for it | `internal/provimux/modellists/figures.go:229-262`, `:622` | R6 is the reader's rule, stated by providers.dev |
| `not_applicable` and `unknown` both made `unknown`, then every price set to null | `figures.go:430-441` | `pricing.billing` as published (row 10) |
| Cache prices worked out from `pricing.rules`; the `other_rates` flag | `figures.go:476-505`, `:527` | rows 6 and 7. The flag goes: it has no field and was wrong on dated rules. |
| The summary re-modelled into Provimux's own record (tiers without their writes, the window without its scope) | `figures.go:394-622` (`ReadEntrySummary`) | each summary held as received, for Provimux's own readers; contract 2 passes none of it (section 4). The record stays for contract 1, frozen (D8) |
| The defaults 200,000 and 64,000 in the Claude format | `internal/registry/model_registry.go:24-25`, `:2115-2130`, `internal/api/server_routes.go:1141-1149` | null where unknown |
| The window, output limit, input kinds and thinking levels of a served model from router-for-me's catalog, then the vendor's live description, then a providers.dev listing read anew (`max_input` taken as the window, a `max_output` at or above the window refused) | `sdk/cliproxy/live_model_lists.go:509-556`, `provimux_published_lists.go:386-480`, `:555-597`, `internal/registry/provimux_catalog_overlay.go`, `internal/client/codex/models/models.go:126-150`, `:690-752`, `internal/registry/openrouter_models.go:202-235`, `sdk/cliproxy/service_models.go:1010-1013`, `:1029-1040` | rows 12, 13, 19 and 20 of the entry a route's answers named, R7 by the listing, else null |
| The limits of `devin/swe-1-6-slow` written in code | `internal/registry/devin_models.go:40-63` | rows 12 and 13 |
| A Devin effort variant resolved through router-for-me's catalog | `figures_map.go:161-171` | row 3 |
| `kimi` taken to be `kimi-code-plan-global` | `internal/provimux/modellists/published.go:48-60` | no listing for that login until its host says which plan |
| Savings: prices from OpenRouter, matched by rewriting ids; the formula's stand-in prices | `internal/registry/provimux_openrouter_prices.go:49-84`, `internal/provimux/savings/prices.go:109-112`, `:181-226`, `modelid.go:9-135`, `estimate.go:46-63` | the answering entry's rows 6 and 7. Savings records the entry with each row (`query.go:597`, `:727`). No entry or no price: the row is unpriced. |

| Kept | File | Why |
|---|---|---|
| The map from a request it sent to a providers.dev provider | `figures_map.go:33-138` | the gateway names its own route (D6): exact or nothing, never from a model's name |
| OpenRouter's `:nitro` and `:floor` taken off the model id | `figures_map.go:55`, `:154-160` | request reading: a routing word, not part of the id |
| Which models a login or a key offers: the vendor's live list, else router-for-me's catalog; the extra models listed in code | `sdk/cliproxy/live_model_lists.go:61-68`, `:432-475`, `service_models.go:99-227`, `internal/registry/model_definitions.go:135-152` | availability. A listing never adds or removes a model. Their limits are no longer taken from these. |
| The smallest limit over the routes of one name, unknown where a route states none | `internal/registry/model_registry_limits.go:65-118` | it is R8 |
| The fixed set of providers it asks for | `figures.go:78-81` | the request is the same for every user. It grows to every provider the map can name (`deepseek`, `moonshotai`, `mistral`, `groq`, `cerebras`, `fireworks-ai`, `togetherai`). |
| The record of answers, 90 days | `sdk/cliproxy/provimux_answered_record.go` | its own record |
| Cloaking, the 1-hour ttl on a Claude login, OpenRouter's cache control, routing, and the catalog's thinking block where it decides what is sent | executors, `sessionroute`, `onlymynames` | gateway behaviour, out of scope |
| What the gateway sends: the catalog's, the vendor's list's and the login types' listings' values in what it registers (a learned model's default output limit, the thinking pipeline's levels), as on v8.1.8-pmx.3 | `provimux_catalog_overlay.go`, `provimux_published_lists.go` | the chief's exception (2026-12-01): request shaping stays; none of these is told to a client or the console as a model's value (rows 12, 13, 19, 20 come from the entries named) |

---

## 3. What providers.dev must publish

One addition to the structure. The rest is documentation and data in fields that exist.

### Addition 1: the price in effect, whole (API 1.18.0)

**Why.** Today a client can read as is the base rates in effect (`price_at_publication.rates`). The price by size is
in another object, without the dated rules applied and with blanks in 51 entries' tiers. The price of a service
tier exists only as a multiplier in `pricing.rules`, which a client would have to apply.

**Shape.** Three properties, in the contract's own words (`src/core/contract.ts`):

```ts
// PriceAtPublicationSchema gains:
tiers: z.array(PriceTierSchema),            // the price by size of request in effect at generated_at
service_tiers: z.array(ServiceTierPriceSchema),

// PriceChangeSchema (next_change) gains:
tiers: z.array(PriceTierSchema),            // the same from that instant

// new component
const ServiceTierPriceSchema = z.strictObject({
  value: z.string().min(1),                 // the tier as a request names it: priority, ultrafast, flex, fast, …
  rates: z.array(RateInEffectSchema),       // every charge in effect for a request that names this tier
  tiers: z.array(PriceTierSchema),          // the same by size of request
  next_change: PriceChangeSchema.nullable() // the next dated change of this tier's price; null = none
});
```

**Meaning.**
- `tiers`: what `safe.price`'s tiers are today, with every rule on the date alone applied and every part filled: a
  part the rules do not set at a size carries the rate in effect below it. `cache_write_lifetimes` as in 1.17.0.
  Empty where the rules state no tier.
- `service_tiers`: one item per value of `request.service_tier` the entry's rules name. Its `rates` and `tiers` are
  the price of a request that names that tier, worked out by the rules in listed order, as `resulting_rates` is
  today for the base rates alone. A rule that reads the tier together with the date (Ultra Fast on GPT-6.2: 3 times
  the price before 2027-03-01, 6 times from then) is applied at `generated_at` and gives the item's `next_change`.
  Empty where the rules name no tier.
- Rules that read anything else (a region, the hour, the kind of media) stay out, as in `rates`.
- The top-level `next_change` keeps its meaning: the base price's next change. A tier's own change does not move it.

**Source.** Worked out when the data is built, from the entry's `pricing.rules`. Those are imported from models.dev
or authored. Nothing new is authored, imported or measured.

**Version.** 1.18.0: a minor step, properties and one component added. `npm run structure:update` in the same
commit. The entry's page can print a tier's rates from the same fields.

### Addition 2: the reading rules, in the API documentation (no version step)

A section "Reading the data as a client" with R1 to R8 as written in section 1, and the rule under them: a value is
never taken from another entry, another source or a model's name, and null stays null. It replaces the half sentence
in `PiProviderAccess.providers` ("a reader takes what they agree on, or the smaller value") with a pointer to R8.
Authored text. The description of a field is not structure, so the version stays.

With it, one reference reader in this repository (`src/core/reading.ts`): R1 to R8 as code, over the API's answers
and nothing else. It makes a small file of worked examples (an entry, a request's facts, the values a reader must
give), which each client copies into its tests, and it gives the expected values of the consistency check
(section 6). Three readers in two languages then agree by test, not by review.

### Data in fields that exist (no version step)

| # | What | Entries | Source |
|---|---|---|---|
| a | A reference for every subscription entry that has no price of its own: `canonical_id`, so `pricing.reference_ref`, `price_from`, `price_in` and `price_out` fill; or a stated reason | the 44 with `billing: not_applicable` (2 on `claude-subscription`, 9 on `volcengine-coding-plan`, 12 on the two MiniMax plans, 10 on the two Alibaba plans, 4 on the two Kimi plans, 3 on `github-copilot`, 4 others). In work now. | authored, the maker's model page as evidence |
| b | The format a retention option holds for, as the option's `when` and `settings` in place of a sentence in `conditions` | `openai/*` (11: "12h" on the Responses API only), `moonshotai/*` and `moonshotai-cn/*` (6: another field per format) | authored, from the pages the controls already quote |
| c | The window on the Codex login | `openai-codex/gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6-sol`: 922,000 from models.dev, not measured (D4) | measured |
| d | The output limit on the logins | null today on `claude-subscription/claude-fable-5-2`, the three `meta-subscription` entries and `antigravity/gemini-3.8-flash-high`. The Claude listing states 128,000 (R7). `meta-subscription` has no listing, so its three stay unknown until this is filled. | measured, or authored with the vendor's page |
| e | Effort changed mid-conversation on the Codex login | every `openai-codex` entry says `effort_updates: false` (models.dev); Pi's catalog and the gateway say true, and it works today | authored correction with evidence, if the entries are wrong |

Not added, and why:
- **The API twin and a counted price.** `pricing.reference_ref`, `price_from` and the entry's own rates already say it.
- **The retention default and accepted values in the summary.** They are there, in `request_controls`.
- **A lookup by Pi's ref.** A client that holds a provider's summaries finds `pi.ref` among them.
- **A flag for "other rates exist".** The rules are published; the flag was a hint.
- **Hosts and credential kinds per provider** (D6).
- **A lifetime per client as a field of its own.** The measured items carry it (R6).

---

## 4. Where Provimux's figures fit

**The choice: clients read providers.dev directly. Provimux passes on no values.**

The reasons:
- **pi-cache-keeper must read providers.dev anyway**, for every model that does not go through Provimux. A second
  path for the same data is how it came to have "the figures first, else providers.dev, else a twin".
- **A copy in the middle is where the derivations grew.** Provimux's copy drops fields, renames a billing kind,
  works two prices out of rules and adds a rule of its own. pi-provimux ignores parts of it and pi-cache-keeper
  prefers it. A copy that is exact today is still a second thing to keep exact.
- **New fields arrive without a gateway release.** The 1.18.0 addition would otherwise wait for Provimux.
- **It removes code in all three.** Both Pi extensions already fetch providers.dev. They lose their figures readers.
- **The join is one string.** The entry's ref is stable. A client whose copy lacks the ref shows unknown.

What a pass-through would buy is one dataset version for the name and the values, and values on a machine that
cannot reach providers.dev. A copy on disk in each client covers the second, and the first has not mattered.

**What Provimux carries, so that no client derives anything.** Identity and its own behaviour, nothing else:

| Carried | Where | State |
|---|---|---|
| The entry an answer was | `X-Provimux-Entry` on the answer; `answered[]` (entry, day) per account in `/v1/models?include=accounts` | exists |
| The entry it expects for a model on an account, where its routing leaves no doubt (a fixed host, no alias, no pool); null otherwise | a field beside `answered[]` | new, decision D2. Provimux's own design note on where an entry is named settles its exact name and when it is null. |
| What it adds to a request that selects a published value: today the cache lifetime on a Claude login (`cache_control.ttl` "1h") | per account, beside the entry | new. It lets a client know the profile (R5) before the first answer. After an answer, the answer's write split says it. |
| The order in which accounts are tried | the order of the accounts list | exists |

A client takes the entries the first account's answers named, else the expected one, and reads them (R2, R8). [As
built: for every account the gateway may try, in order, the entries its answers named, else the one it expects; one
name that two accounts may answer with two entries is R8 (D5). This is the case of section 6's "login and its API
fallback". The chief may restrict it to the first account; the reference reader and the worked example
`r8-a-name-on-two-accounts` say which.]

**Contract 2 is identity only (as built, the chief's decision of 2026-12-01).** It is served as
`GET /v1/models?include=entries`, its own include value, which is how Provimux's design says a breaking change is
served. Each model's `accounts` are those of `include=accounts`, in the order they are tried; each row that carries an
account marker gains `expected` (the entry the gateway expects for the model on that account, or null) and `adds`
(what the gateway adds to an ordinary conversation turn there, by control id, `{}` where nothing); the answer gains
`"contract": 2`. It passes **no value**: no price, lifetime, window, limit or summary. A tool reads the entries
contract 2 names from providers.dev itself, by R1 to R8. `/v8/management/provimux/model-routes` carries the same
`expected` and `adds` on each route for Provimux's console. The contract is Provimux's
`.github/provimux/design/prices-and-cache.md` section 5.2, with its `openapi.yaml`.

Provimux holds the summaries of the providers its map can name exactly as `/api/v1/entries` gave them, for its own
readers only: the windows, output limits, levels and kinds of input its model lists and console tell (R2, R7, R8, null
where no entry is named), and the prices Savings counts a row at. It never passes them on. **The figures endpoints**
(`/v1/models?include=figures`, `/v8/management/provimux/figures`) are **contract 1, frozen** (decision D8): answered
unchanged for the release that brings contract 2 and the two after it, then removed. (D8 replaced on 2026-12-02: they
go in pmx.4.) The two Pi extensions read no
value from either contract.

Two sentences of Provimux's contract for tools change with this design, and its design note must say so. "Several
items: a tool has no one figure" becomes R8. "Nothing in a row says what the next answer will be" stays true of
`answered`; the expected entry of D2 is a separate statement, null wherever the gateway cannot be sure.

---

## 5. The order of work

**First providers.dev**, in this order:
1. The references of the subscription entries (data item a, in work now) and its paragraph in the API docs.
2. The reading rules in the API docs (addition 2), with the reference reader, the file of worked examples and the
   consistency check (section 6). The clients are built against them. The check's first run, before any client
   changes, is the list of what each client has to remove.
3. API 1.18.0 (addition 1).
4. Data items b to e. Items c, d and e before pi-provimux releases; item b before pi-cache-keeper stops its family
   tests.

**Then the three clients, in parallel.** Each can start after step 2 and release after step 3.
- **pi-cache-keeper.** The early step (0.11.5, before the Show HN of 2026-12-02) reads row 10 for a subscription's
  price and removes the twin. Then the rest of section 2.
- **pi-provimux.** Section 2. It works without the expected entry (D2) and gains from it when Provimux has it.
- **Provimux.** Section 2, the expected entry and what it adds (section 4).

**No order between them.** The new shape of the figures is contract 2 under its own include value, so an extension
that still reads contract 1 keeps working while contract 1 is served (D8).

**Each client's release needs a run of the check with no difference in its column**, on logins and on keys.

**Reviews, then releases**, as the spec's phase 4 says.

### What a user would notice

| Who | What changes | Why |
|---|---|---|
| pi-provimux, Codex login | The window of `gpt-6.2-sol` goes from 500,000 to 922,000 and of `gpt-6.2-astra` from 272,000 to 922,000: compaction comes later | row 12; measure first (D4) |
| pi-provimux | The output limit of `chat-latest` and the four healthcare models goes from 16,384 to 128,000 | row 13 in place of a default |
| pi-provimux, Meta login | The output limit of `muse-spark-1.3` goes from 65,536 (the gateway's) to unknown: the login's entry publishes none and the login has no listing | row 13; data item d first |
| pi-provimux | A model no answer has named shows $0 and no window until its first answer, unless D2 is taken. On plain CLIProxyAPI every model does (D3). The models priced by an alias (`gemini-pro-agent` and the like) lose that price. | R2 in place of the name lookup |
| pi-provimux | Ultra Fast on `gpt-6.1-sol` is counted at 6 times the base price, not 2; on `gpt-6.2-*` at 3 times until 2027-03-01. The cost shown rises; the bill does not. | row 9 |
| pi-provimux | A cache write is counted at the lifetime asked for: `gpt-6.2-astra` 20 with long retention, not 10 | R5 |
| pi-provimux | Of the 23 subscription entries priced by a guessed twin today, each keeps a price only where providers.dev gives a reference. `volcengine-coding-plan/deepseek-v4-flash` follows its published model, not the name. | row 10, data item a |
| pi-provimux | `ultra` leaves the thinking levels of `gpt-6.2-*` (no source lists it; Pi 1.7 has no such level) | row 19 |
| pi-cache-keeper | On a model Pi or pi-provimux prices, the price, the output limit and the lifetimes become providers.dev's. 171 of the 837 entries Pi lists differ from Pi's catalog in a limit or a price. | the changed precedence |
| pi-cache-keeper | Keep-warm's cost of a miss on Anthropic with the 1-hour cache is counted at 8, not 5, per million | R5 |
| pi-cache-keeper | A price that changes on a date moves on that date, cache prices with it | R4, row 6 |
| pi-cache-keeper | Pi's ChatGPT login: the price shown is the dearer entry's, not "?" | R8 |
| pi-cache-keeper | Through Provimux, the lifetime is unchanged if D1 is taken. If not, it becomes the safe value: 150 s for `gpt-6.2-sol` where it is 0 today. | R6 |
| pi-cache-keeper | No change on OpenAI's API (1,800 s) or Kimi K3 on Moonshot (300 s and 3,600 s): the entries publish the numbers the code assumed | row 14 |
| Provimux | Nothing today from the billing kinds read as published: of the 17 entries with billing `unknown` in the providers it asks for, none lists a price. In the whole catalog 119 do, and one would show its price once its provider joins the set. | row 10 |
| Provimux | The Claude-format list gives null, not 200,000 and 64,000, where a limit is unknown | section 2 |
| Provimux | Savings shows a row as unpriced until its entry is recorded, and prices the rest from providers.dev, not OpenRouter | section 2 |

### Not proven

- That every route Provimux serves can name the entry it expects without a request (D2). Its own design decides
  where it cannot, and those stay unknown until an answer.
- The counts above are of dataset `2fdedcfad0a038dc`. The work on data item a changes its count while this is read.
- Line numbers are the inventories'. pi-cache-keeper's twin lines go with 0.11.5.

---

## 6. The consistency check

One script that anyone can re-run. For every model and route in scope it reads five things and reports every
difference between them:

| Column | What is read | How |
|---|---|---|
| providers.dev | the API's answers: originally v1 summaries and listings; now the v3 publication (`/api/v3/meta`, `/api/v3/entries`, every provider's `/api/v3/readings/{provider}`, `/api/v3/examples.json`), verified as one generation (below) | `GET`, a built publication (`--published`), or a save of an earlier run (`--dataset`) |
| Provimux c1 | contract 1, frozen (D8): the figures a scratch gateway holds. **Gone on 2026-12-02** with D8: the check has three client columns, what Provimux names (c2), pi-provimux and pi-cache-keeper | `GET /v8/management/provimux/figures?all=true` on a gateway the script starts |
| Provimux names (c2) | the entry the gateway expects for each model on an account, or its answers named, and what it adds to a request there. Contract 2 until 2026-12-12, **gateway protocol 3 since**: each account's forecast | `GET /v1/models` with `X-Provimux-Protocol: 3` on the same gateway, with made-up accounts (below), or a saved answer (`--gateway-answers`); `GET /v1/models?include=entries` (contract 2) only of a gateway older than protocol 3 |
| pi-provimux | the model it would register in Pi: price, window, output limit, levels, input kinds. **Since 2026-12-12** on a gateway's routes only: its estimate (`combineRoute` at the case's request, any of whose prices, limits, levels and input kinds may be unknown) and some fields of the model `toPiModel` makes from `combineRoute` and `piCostOf` at zero input (the rates of the tier the case's input selects, `contextWindow`, `maxTokens`, `input`, `reasoning`, the levels Pi offers and the `thinkingLevelMap` bindings; `piCostOf`'s result is checked for its shape only); the rest of that model is not compared | its own functions, called in Node; Pi is not started |
| pi-cache-keeper | what its footer would show and its keep-warm would act on: price, access, window, output limit, lifetime, what it would send for long retention. **As of 2026-12-12** what `shownValues` gives for these, on every route: the values the footer and keep-warm work from, not the footer as drawn, its reference valuation, savings or actual keep-warm decisions | its own functions, called in Node; Pi is not started |

The expected value of every cell was originally what the reference reader (`src/core/reading.ts`, section 3) gave for
the route from the first column. On `/api/v3/*` the expected value is read from the v3 readings with `evaluateReading`
(`src/core/v3/readings.ts`), and the Pi columns' expectation is providers.dev's own (`scripts/lib/clients-check/pi-expected.ts`):
each candidate evaluated with its own account's adds and billing mode, R8 among several, never a client's code. The
Provimux column's is the route's own entry. A run is evidence about the commits it names, not a permission: an exit 0
authorises no publish and no release, and `Publish` does not wait for it.

It sends no model request, reads no credential and needs no account of the user's. A subscription route is checked exactly as a
key's: the check reads what is published for the login's entry and what each client would do with it, which needs
no login.

### Where it lives

In this repository, beside the contract and the reference reader it tests against:

| Path | What |
|---|---|
| `scripts/check-clients.ts` | the script; `npm run check:clients` |
| `scripts/lib/clients-check/` | the routes and situations, one reader per column, the report; `pi-expected.ts`, providers.dev's expectation for the Pi columns |
| `src/core/v3/readings.ts` | `evaluateReading`, which providers.dev's expectation reads each v3 reading with |

It is not part of `npm run check` and not of `Publish`: it needs the other repositories and a gateway, and the site
must build without them. It is run by hand, and before each client's release (section 5).

### What it needs

- **Node 24** and this repository with `npm ci`.
- **pi-provimux and pi-cache-keeper checked out** at the commits to check, each with `npm ci`. Their folders are
  given with `--pi-provimux` and `--pi-cache-keeper`; the default is the folders beside this one.
- **A Provimux binary** of the commit to check (`--provimux`), or a saved answer of one (`--gateway-answers`, below).
  (Docker to build one was planned, and is not built.) The script starts it in a temporary folder with a configuration
  it writes: a client key made for the run, `models.answered-by` switched on, a free port or the one `--port` names
  (the sink below takes the next). It refuses ports 8317 and 8787. It seeds Provimux's format-2 readings cache
  (`readings/current.json`) from the run's verified v3 publication and points `requests.proxy-url` at the sink so the
  gateway runs on the exact same dataset version without leaving the machine. It reads the list negotiated for protocol 3
  until every made-up account that offers a model has its rows and two reads agree, for up to 120 s, and stops the
  gateway at the end. A list that never settles is compared as last read, its source marked `(never settled: the list as
  last read)`; none in that time, a 406 to the negotiated request, or the stock list only, is no list. (Until 2026-12-02
  a management key and the figures too; until 2026-12-12 the list with entries, contract 2.)
- **Made-up accounts, for contract 2, then protocol 3.** `expected` and `adds` are stated per account, so the gateway
  is given one account of each kind its map names (`SCRATCH_ACCOUNTS` in `gateway.ts`): seven logins as auth files
  (Claude, Codex, Copilot, Antigravity, Devin, Meta, and Google AI Ultra, with a made-up OAuth client) and keys for
  Anthropic, OpenAI (a Codex key on `api.openai.com`), Google, Vertex, xAI and the eight OpenAI-compatible providers.
  None holds a credential (`check-clients-not-a-credential`), a
  login's expires in 2099 so nothing refreshes it, and each has a proxy of its own: a sink the script opens on
  127.0.0.1, which closes every connection. Whatever an account would send stops there; the run logs how many
  connections the sink closed. Each key offers only the models written for it (`fixed-models`), providers.dev's
  entries at its provider, since its list would be the vendor's; a login offers the gateway's own catalog. Live lists
  are off and need a credential, so a login whose models come only from the vendor's list (Antigravity, Copilot)
  offers none here.
- **The network, for `GET` to providers.dev**: needed only to read the API (`--api`, the default) and, in a full run of
  the API, Pi's catalog (`https://pi.dev/api/models`). With `--published` or `--dataset`, both the script and the seeded
  scratch gateway need no network. Nothing ever goes to a vendor.
- **The Provimux checkout** (`--provimux-repo`, by default the folder beside this one): its tags counted the releases
  since contract 1 was frozen (below), while that column existed. Now it gives the checkout's `examples.json`
  checksum and, with no gateway, its commit.
- **Nothing of the user's.** The Pi extensions' functions run with Pi's folder set to a temporary one, so `~/.pi` is
  neither read nor written. They run in a process of their own whose `HOME` and `TMPDIR` are temporary too and whose
  `fetch` refuses every request.

Two options for a run without one of these (planned on 2026-12-01 as `--dataset <folder>` and `--figures <file>`,
`--figures` going with contract 1 on 2026-12-02):
- `--published <v3 folder>` (a built v3 publication; Pi's models then from this repository's `data/pi/providers/`) or
  `--dataset <save>` for providers.dev, and `--gateway-answers <file>` for the gateway: a protocol-3 list as served,
  an earlier run's `provimux-entries.json`, or a contract-2 answer saved before protocol 3. With `--published` or
  `--dataset` (and either `--provimux` or `--gateway-answers`) the run is offline. A saved `"entries_answer": null`, a
  saved run that read no list, or a model list with no accounts is a gateway that served none; any other file stops the
  run.
- `--header-only`: no client checkout and no gateway needed. It verifies the publication, the `examples.json`
  checksums of the checkouts that pin one (one with none is skipped), the routes and any gateway answer given, whose column it compares in full; the Pi columns
  are `not run (--header-only)`, their cells `unread`. Without a gateway the Provimux column is `not read` (metadata
  only) and neither passes nor fails the run. A full run needs both checkouts and a gateway.
- `--gateway <address>` with a client key: the user's own running gateway, read only
  (`GET /v1/models?include=accounts,figures,entries`, no model request). The Provimux routes are then the real ones: its
  accounts in the order they are tried and the entries their answers named. **Not built**; it would read protocol 3.

**Each source of providers.dev's answers is verified as one generation of one publication** (since 2026-12-12): every
envelope (the index, each entries page, each readings answer) states the meta's `contract_version` (3),
`dataset_version` and `generated_at`; every provider of the directory has exactly one readings shard, listing-only ones
too, of its own models, each once; the entries are exactly the readings without `listing_only: true`; `examples.json`
keeps its own sha256 pin.
A run that completes its comparison (exit 0 or 1) leaves its report and what it read in `--out`: `providers.dev/`,
ending with `snapshot.json` (the snapshot and each file's sha256), and, where a gateway was given,
`provimux-entries.json` (the body as served, its protocol, sha256 and source). Exit 2 does not say which files were
written: an early error can leave no report, while a failed `--json` write can leave both reports in `--out`. The exit
code is checked even where the files exist.
A save is read only through its `snapshot.json`, and the clients' process reads it again, bound to the snapshot the
run verified. A folder saved before saves had `snapshot.json`, or a save cut short, is refused (exit 2, with
`--header-only` too): nothing shows its files are of one generation. It is not converted: the publication is saved
again (`--published <v3 folder> --header-only --out <new folder>`, or `--api`) and replayed with `--dataset <new
folder>/providers.dev`, the publication as it is now; that save read no gateway, so a full replay is given a gateway
answer apart. A header-only save of the API holds no Pi models, so replayed in
full it has no route of a Pi model with no entry.

### The routes in scope

The scope is worked out from the data, not written by hand, so a new entry is checked on the day it is published.

| Route | Which | On 2026-12-01 |
|---|---|---|
| Pi with a key | every entry with a `pi` block at a provider that a Pi provider's `api_key` names | 830 entries, 41 providers |
| Pi with a subscription login | every entry of a provider that a Pi provider's `login` names (`claude-subscription`, `openai-codex` with `openai`, `github-copilot`, `meta-subscription`, `kimi-code-plan-cn`) | 80 |
| Provimux on a login | every entry of the login providers its map names: `claude-subscription`, `openai-codex`, `github-copilot`, `antigravity`, `devin`, `meta-subscription`, and since 2026-12-12 `google-ai-ultra` | 76 |
| Provimux on a key | every entry of `anthropic`, `openai`, `google`, `google-vertex`, `xai`, `openrouter`, and the seven further providers the gateway asks for since contract 2 (`deepseek`, `moonshotai`, `mistral`, `groq`, `cerebras`, `fireworks-ai`, `togetherai`) | 625 |
| One name, a login and its API fallback | each login entry with the API entry its `price_from` names, as two accounts of one name | R8 |
| No entry | per kind, a model whose ref no summary has | every value must be unknown: this is the test for a guess |

A Provimux route is made by the script as the gateway's list would give it: a model, its accounts, and the entries
their answers named. With `--gateway` (not built) the real list would be used instead. The lists of providers are
`PROVIMUX_LOGIN_PROVIDERS` and `PROVIMUX_KEY_PROVIDERS` in `routes.ts`; the counts move with the data, and each report
gives its own.

The report also lists every subscription entry that no route reaches (the catalog had 148 subscription entries on
2026-12-01), so that nothing is out of scope without being said.

### The situations

A value that depends on the request is checked in the cases `casesOf` in `routes.ts` works out from the data of the
entries a route reaches (both entries, on a route with two accounts):

- **Base:** no input, no lifetime and no service tier asked, at `generated_at`.
- **Each fact alone,** from the base: one token above each size threshold the entries state (`input_tokens_above`,
  from the readings the `context_tokens_gt` of any text rate, whatever else its condition names); each value of the
  `cache.retention` control; each value of the `service_tier` control; `next_change.at` where there is one.
- **Each threshold at its edge** (since 2026-12-12): at the threshold and one token above it, with no option asked,
  then with each lifetime alone and each service tier alone.

The lifetime the gateway adds on a route (its account's `adds`, a Claude login's `1h`) is carried by every case of that
route; it is no case of its own. A case whose facts an earlier case has is not asked twice, and the earlier label stays:
a threshold of 0 at its edge is the base case, and one token above a threshold is the next threshold's edge where the
two are adjacent. The labels are `base`, `input = N`, `input > N`, `lifetime 1h`, `tier priority`,
`lifetime 1h, input = N`, `tier priority, input > N` and `at <date>`. On the save of 2026-12-12 (dataset
8637e273401e0f4a) that made 5,087 cases on 2,699 routes, from 3,927 with each fact alone only.

Not sampled: a lifetime with a service tier; a date with a size or an option (a dated price is read at no input with
no option only); a size between two thresholds or far above the last. A threshold is sampled under every option, also
where it changes no price under that option, since the cases do not know which condition of a rate states it. So a
published rate is compared only in the situations above, and one that none of them selects is not checked.

### What counts as a difference

| Kind | Means |
|---|---|
| `differs` | providers.dev publishes a value and the client has another |
| `guessed` | providers.dev publishes none (null, or no entry) and the client has a value |
| `missing` | providers.dev publishes a value and the client shows unknown. Since 2026-12-12 a 0 agrees with unknown only in the six numbers of the model pi-provimux registers in Pi, which must be numbers; elsewhere null, 0 and `[]` stay apart |
| `not held` | contract 1: Provimux holds no figures for an entry in scope (its provider is not among those it asks for, or contract 1 is gone); contract 2, then protocol 3: the made-up account of the entry's provider lists no model under the entry's names |
| `not reached` | a client's value could not be read through its functions (see the seam, below). **Gone on 2026-12-02** with the adapters: a checkout without its seam is refused |
| `frozen (contract 1)` | a difference contract 1 keeps on purpose while it is frozen (below): listed, counted, and not failing the run. **Gone on 2026-12-02** with D8 |
| `no expected (routing leaves a choice)` | contract 2 and protocol 3, D2: on an account where Provimux's routing leaves a choice, or for an entry of a request kind whose answer names no entry (`type` speech, audio or image), no expected entry and no answer yet. Listed, counted, not failing |
| `not listed in the scratch gateway` | contract 2 and protocol 3: the scratch gateway's login lists no model, because that login's list is only the vendor's. An artefact of the scratch run; listed, counted, not failing |

**Provimux c1, contract 1** (gone on 2026-12-02 with D8, which A5 of `clean-architecture-2026-12.md` replaced; the
paragraph is the record of what it was), while it is served: its keys against the fields section 1 names for them, and
`rely_on_s` against R6. Contract 1 is frozen (D8): nothing is fixed in it, so three of its differences stay on purpose
and are marked `frozen (contract 1)`: the lifetime (`rely_on_s`, its own rule, not R6), the billing (its two kinds),
the prices above a prompt size (its tiers, which work out a cache price from rules), and the prices at a dated price
change (it has no dated prices: a figure is the price when it was fetched; the chief's decision of 2026-12-01, for
Vertex's `gemini-4-hydrogen` and `gemini-4-neon`), and the prices before an introductory price's `list_from` (it has
no introductory price, which API 1.21.0 added; the chief's decision of 2026-12-01, for the Gemini 3.6, 3.7 and 3.8
Flash entries). Any other difference of
contract 1 fails as before. The mark expires: once the gateway is more than two Provimux releases after
`v8.1.8-pmx.3` (the tags `v<x.y.z>-pmx.<n>` of the Provimux checkout and the gateway's own version; a build between
two releases counts as the one before it, and a version that is no release's counts as expired), or once the gateway
serves contract 1 no more (its figures' path answers 404, and every route of the column is then `not held`), they
fail again, and the column is due to go.

**Provimux c2, contract 2** (reported as Provimux names, and read as gateway protocol 3 since 2026-12-12), which
passes no value, only identity. For each entry of a Provimux route, the made-up
account of its provider is read for every model it lists under one of the entry's names: its model id, and the
`id`, `aliases` and `variants` of the listing row whose `entry` it is (a login's own prefix, `devin/…`, is the
gateway's way of listing the name). On each such row:

| Field | Compared | Kinds |
|---|---|---|
| `entry` | what the row names, as R2 reads it (the entries its answers named, else its `expected`), against the entry itself, the one the reference reader says serves the route (R7 and R8 then read it) | an answer that named another entry: `differs`; one that named none: `missing`. With no answer: an `expected` that is another entry: `differs`; none, on an account where the routing leaves a choice or for an entry of a request kind whose answer names no entry: `no expected (routing leaves a choice)`; none on any other account: `missing`. Protocol 3: a forecast the gateway withholds (`null`) or one that cannot be read: `missing` on any account, never taken for an entry |
| `account` | protocol 3: the row's account marker | a marker two accounts share, or two markers on one account: `differs` |
| `adds.<control>` | each value the row adds against the options the entry's control of that id publishes (R5): the 1-hour cache Provimux states it adds on a Claude login (to the ordinary turns' cache markers that carry no ttl) against `cache.retention`'s `5m` and `1h` | `guessed` where the entry has no such control, `differs` where no option has the value |

A model the account does not list is `not held`, except on a login whose list is only the vendor's (Copilot,
Antigravity), where it is `not listed in the scratch gateway`. `expected` is null by design where the gateway's
routing leaves a choice (Antigravity, Devin, Copilot, Meta, Vertex: `answered-by.md` 4.1 of Provimux; `choice` in
`SCRATCH_ACCOUNTS`), and for an entry whose request may leave with no model, with audio output or as an image model
to another host (Provimux's `provimuxModelMayGoUnnamed`: xAI's text-to-speech sends no model), read from the entry's
`type`, speech, audio or image (`UNNAMED_TYPES`). Such an entry is `no expected (routing leaves a choice)` until an
answer names it (the chief's decision of 2026-12-01, D2): a client has nothing there before its first answer, and that is by design, not a
difference. A scratch gateway sends no request, so its rows have no answers; an answer that names an entry the
reference reader disagrees with fails as `differs`, wherever the column reads a gateway with answers.

The scratch gateway is seeded with the run's verified v3 publication (`readings/current.json`, cache format 2) so all
four sides read the exact same dataset version without fetching live data.

**Protocol 3, as built on 2026-12-12.** The gateway's list is negotiated: `GET /v1/models` with `X-Provimux-Protocol: 3`,
each account a forecast read as strictly as pi-provimux reads one (its closed fields, `gateway_protocol` 3, an account
marker, the list's model, refs, `adds` null or only `cache.retention` `5m` or `1h`). `billing_mode` is read and not
compared. That is the gateway's protocol, not the API's contract: the report's first line gives providers.dev's own
(`API v… (contract 3)`), its second what the gateway served (`gateway protocol 3`, `contract 2: a gateway older than
protocol 3`, `not read` or `no list`), and its Provimux names line where the list came from (`read from <binary>`, or
`saved <file> (<form>, sha256 …)`).
Contract 2 is asked for only where the negotiated request answers a list that is not protocol 3. The rows no route
reads are counted by what they name: another provider's entry fails as `differs`; an unpublished entry of the row's
own provider is listed and does not fail, and no value, a price included, is read or inferred for it; a published
entry under another name, or none, is counted. A gateway given whose column compared nothing fails the run: no list
(`UNAVAILABLE`: protocol 3 refused, the stock list only, none in time, one that cannot be read, a saved run that read
none), or a list with no account row, no Provimux route in scope, or no row any route in scope read (`EMPTY`), also
where the scope's logins list only the vendor's models. Its cells then say `unread`. With no gateway (`--header-only`
only) the column is `not read` and neither passes nor fails.

### The report

```
check:clients   dataset e6ea64dfe09130b9 of 2026-12-01T13:53:15.182Z
                Provimux v8.1.8-pmx.3-3-gdf85d5157 df85d5157 (contract 1: served, frozen; contract 2: served) · pi-provimux 8939993 · pi-cache-keeper 1af78de
                contract 1's known differences: "frozen (contract 1)", not failing (0 releases after v8.1.8-pmx.3; …)

                        routes   cases   Provimux c1   Provimux c2   pi-provimux   pi-cache-keeper
Pi, key                    838    …          –             –             –              …
Pi, login                   52    …          –             –             –              …
Provimux, login             76    …          …             …             …              …
Provimux, key              625    …          …             …             …              …
login + API fallback        37    …          –             –             …              –
no entry                    27    …          –             –             …              …

missing     Provimux c2, Provimux, login · devin/claude-opus-5-5 · as devin/claude-opus-5-5 · entry
            providers.dev: devin/claude-opus-5-5   Provimux c2: none
frozen (contract 1) Provimux c1, Provimux, login · github-copilot/mai-code-2 · every case · billing
            providers.dev: not_applicable   Provimux c1: unknown
```

The cells count the differences that fail the run; the counts by kind, per column and group, follow the table, with
`frozen (contract 1)` as a kind of its own.

That was the report of 2026-12-01. It lost the contract-1 column on 2026-12-02; on API v3 its head is:

```
check:clients   providers.dev API v3.0.0 (contract 3) · dataset … of …
                Provimux saved answer (gateway protocol 3) · pi-provimux … · pi-cache-keeper …
                examples.json sha256: site … · Provimux … (match) · pi-provimux … (match) · pi-cache-keeper … (match)
                Provimux names  compared: … of … account rows read by routes · forecast null … · unreadable … · saved <file> (protocol-3 list, sha256 …)
                rows no route reads  …: … name another provider's entry (failing) · … an unpublished entry of their own provider (listed below; …) · …
                adds: null      … of … account rows
                pi-provimux     compared: … of … cases · … cells · … of … positive values agree · candidates … · its catalog of dataset … (… providers)
                pi-cache-keeper compared: … of … cases · … cells · … of … positive values agree · candidates … · its catalog of dataset … (… providers)
                request facts   stated for all three readers, not published (… cases): region … · request_option … · api … · …
                tracked         at <a later dated price>: … cases · failing pi-provimux … · pi-cache-keeper …

                        routes   cases    Provimux names       pi-provimux   pi-cache-keeper
Pi, key                      …       …                 –                 –                 …
Provimux, login              …       …                 …                 …                 …
…
```

A column the run did not compare shows `unread` in its cells, never 0: Provimux names when it is not read, unavailable
or empty, the Pi columns with `--header-only` (`not run (--header-only): … cases in scope, none compared`). A Pi
column that reads no route of an `--only` scope shows `no case` (`no case in scope (--only …)`).

Logins and keys have their own rows, so a subscription that is checked less than a key shows at once. One line per
difference, grouped by kind, `guessed` first. `--json <file>` writes the same as data; `--only <provider or ref>`
narrows a run. The report says how many differences fail, per column and in all. The exit code is 1 where any
difference fails: every kind but `frozen (contract 1)`, `no expected (routing leaves a choice)` and `not listed in
the scratch gateway`. There is no list of accepted differences: a known one is a task, and the report is its list.
The exceptions are those three kinds, each a decision (D8, D2, the scratch run's limit), still listed case by case;
the first expires on its own.

As of 2026-12-12 the exit code is also 1 where a checkout's pinned `examples.json` differs from the publication's, where a
gateway was given and its column is unavailable or empty, and where a Pi column's coverage fails a full run: fewer
cases compared than are in scope, none, or no positive value agreed in one of its anchor fields (`ANCHOR_FIELDS` in
`pi-columns.ts`; an `--only` run checks only the first). It is 2 where the run could not be made: answers or a save
refused, a gateway file of no known form, a checkout, file, function or client value missing or malformed, an
`--only` that selects no route, a gateway that stops, an output it cannot write.

### The seam in each client

**Since 2026-12-12** the check reads each client through its production functions, not through a seam of its own
shape: pi-provimux has no `registeredValues` (its `extensions/registered.ts` is gone), and the `Dataset` of summaries
and listings below is not what either client reads. In a process of its own (temporary `HOME`, `PI_CODING_AGENT_DIR`
and `TMPDIR`, a `fetch` that refuses every request), each client makes its catalog of the run's saved answers once,
with its own `parseMeta`, `parseProviderReadings` and `createReadingsCatalog`; the catalog must be of the snapshot the
run verified and hold every provider of the directory. Then, per case, with the same request facts as providers.dev's
expectation (those nothing publishes are listed in the report apart):
- **pi-cache-keeper**, on every route: `shownValues` (`shown.ts`) over its catalog, cut to entries, access, the four
  prices, window, output limit, lifetime and the long-retention option. Those are the footer's and keep-warm's inputs;
  the footer as drawn, its reference valuation, savings and actual keep-warm decisions are not checked.
- **pi-provimux**, on a gateway's routes only: `combineRoute` at the case's request (its estimate: a list of entries
  and four prices, where each price, the window, output limit, effort levels and input kinds may be unknown, null)
  with each account a protocol-3 forecast its `parseAccountForecast` accepts; and the model `toPiModel` makes from
  `combineRoute` and `piCostOf` asked at zero input with the case's other facts, so no estimate at the case's size can
  stand in for a lost tier. `piCostOf`'s result is checked for its shape only (four rates of 0 or more, each tier the
  same with a whole `inputTokensAbove`) before `toPiModel` is called, and every tier of the model's cost the same way
  after. Of the model, the check compares the rates of the tier the case's input selects (the highest
  `inputTokensAbove` strictly below it, in any order; else the base rates) with providers.dev's price for the case,
  so a tier is compared only in a case above it (its cache write with the input rate where row 7 says so: since
  2026-12-27 the expectation states it apart, as `model_cache_write`); `contextWindow`, `maxTokens`, `input`;
  `reasoning`, a boolean; the levels Pi offers, as the check works them out (only off without reasoning; with it, off to high unless mapped to
  null, `xhigh` and `max` only if mapped to a level); and the entries of `thinkingLevelMap` that map to a level (not
  the null ones; the map may be absent), key and value, against providers.dev's Pi levels each mapped to itself,
  `off=none` only where `none` is one of them. With no Pi level but `none`, unknown or empty included, the model is
  expected without reasoning, offering only off, while the estimate keeps null, `[]` and `["none"]` apart
  (`extensions/readings/index.ts`, `extensions/model-prices.ts`, `extensions/model-map.ts`).

A checkout without one of these files or functions, a value the check reads missing or of the wrong shape, or a case
twice stops the run (exit 2); `CLIENT_MODULES` in `client-runner.ts` names them. Fields a client returns beyond those
it reads are not looked at. What follows is the design of
2026-12-01, kept as the record.

The check must run the code a user runs, not a copy of it. So each Pi extension gets one function with no side
effect, which its own `index.ts` calls too, and which the check imports:

```ts
/** A request, as far as the rules of section 1 read it. */
interface Situation {
  input_tokens: number;           // cached ones included (R3)
  lifetime: string | null;        // the value the request carries when it reaches the provider; null = none (R5)
  service_tier: string | null;    // row 9
  at: string;                     // the instant of the request, ISO 8601 in UTC (R4)
}

/** How a model is reached. */
type Route =
  | { kind: "pi_key" | "pi_login"; pi_provider: string; pi_model: string }
  | { kind: "provimux"; model: string; accounts: GatewayAccount[] };

interface GatewayAccount {
  access: "login" | "key";
  answered: string[];             // the entries its answers named, newest first
  expected: string | null;        // the entry the gateway expects (D2)
  adds: Record<string, string> | null; // what the gateway adds to the request, by control id: { "cache.retention": "1h" }; null = unknown (R5)
}

/** The answers of providers.dev a client holds. */
interface Dataset { meta: unknown; summaries: unknown[]; listings: unknown[]; pi_providers: unknown[] }

/** The values of section 1 for one route in one situation. null = unknown. A client leaves out what it never reads. */
interface Values {
  entries: string[];
  access: "subscription" | "api" | null;
  billing: "per_use" | "reference" | "not_applicable" | "unknown" | null;
  price_from: string | null;
  price: { input: number | null; output: number | null; cache_read: number | null; cache_write: number | null };
  window: number | null;
  max_output: number | null;
  lifetime_s: number | null;
  long_retention: { value: string } | null;
  reasoning_levels: string[] | null;
  input_kinds: string[] | null;
}

// this repository, src/core/reading.ts
export function read(data: Dataset, route: Route, situation: Situation): Values;
// pi-provimux: what it registers in Pi for the model
export function registeredValues(data: Dataset, route: Route, situation: Situation): Partial<Values>;
// pi-cache-keeper: what its footer shows and its keep-warm acts on
export function shownValues(data: Dataset, route: Route, situation: Situation): Partial<Values>;
```

The two extensions do not import this repository: each states the same shapes, and the check validates what a
function returns before it compares.

**Before the seams exist** the check calls what the extensions export today (pi-cache-keeper: `factsOf`,
`mergeFacts`, `desiredOverride`, `footerParts`; pi-provimux: `toPiModel`, `recordsFromCatalog`) through small
adapters of its own, and marks as `not reached` what only `index.ts` puts together. That first run is the baseline
of section 5. Each client's cleanup then adds its seam and the adapter goes. Both seams are on the extensions'
`main`, and on 2026-12-02 the adapters went: a checkout without its seam is refused.

### Not covered

- **What an answer does.** Which entry a live answer names, what the gateway really adds, and what a provider's
  cache really does are measurements, and stay with the evaluations in the results repository.
- **Provimux's model lists and Savings**, which need accounts. With `--gateway` the lists of the user's own gateway
  can be compared with rows 12, 13, 19 and 20; that is a later step of the script.
- **What a scratch gateway cannot show** (2026-12-12): its rows have no answers, so the answered path is covered by the
  check's tests only; `billing_mode` is read and not compared, and no route states one; a login whose list is only the
  vendor's lists nothing.
- **Pi's models beyond presence:** a built publication's Pi files are checked for each Pi provider its directory
  routes, and a save binds them by sha256, but they carry no snapshot of their own to compare with the publication's.

## What is built (2026-12-01)

- **The rules in the API documentation:** the guide's section "Reading the data as a client" (`reading` in the guide
  of `src/core/openapi.ts`, at `/docs/api/#reading`), R1 to R8 as decided, the rule under them, and what `billing`
  means. `PiProviderAccess.providers` points to R8. Text only: no version step.
- **The reference reader:** `src/core/reading.ts`, `read(data, route, situation)` with the shapes of section 6.
  `Values` has two keys more than the sketch: `from_listing`, the values R7 took from a listing, which R7 says a
  client marks; and `counted_at`, below. It reads `price_at_publication.tiers` and `service_tiers` where they exist
  (addition 1) and the safe price's statement otherwise.
- **API 1.18.0 is the API twin.** A task of the same day published `api_twin` and `counted_price` on every entry
  (1.18.0): a subscription's API twin and its `safe.price`, copied whole, for a client to count the subscription at.
  It does what data item a was for. Row 10 is written to it: a subscription entry is counted at `counted_price` (the
  statement of its `source`, by R3 and R5, with no dated change and no service-tier price), its `billing` and
  `price_from` published as they are; the one exception is a subscription entry the provider prices per use, read as
  an API entry. `Values.counted_at` names the twin. Addition 1 (the price in effect by size and service tier) takes
  a later version; the guide names none for it.
- **Superseded the same day (the chief's decision, 2026-12-01): row 10 reads the reference price.** No second way to
  the same price: a subscription entry with `billing: reference` already carries the API list price of `price_from`
  in its own price fields (`price_in`, `price_out`, `price_at_publication.rates`, the tiers), and a client reads those,
  with `price_from` for the label. `api_twin`, `api_twin_unknown_reason` and `counted_price` stay in 1.18.0 as
  deprecated mirrors of the reference (removed in v2), derived from the one choice in `labEntry`. `Values.counted_at`
  is gone; the examples' `acme-plan/acme-pro` is a reference entry. Subscription entries that lacked a canonical model
  got one as authored data, so their reference price is published.
- **API 1.20.0 is addition 1.** `price_at_publication` has `tiers` and `service_tiers`, and its `next_change` has
  `tiers`, as section 3 shapes them (`ServiceTierPrice` is the new component), worked out in `priceAtPublication`
  (`src/core/price-at.ts`): a request of each size and each named service tier is read with the rules in listed
  order, as `rates` is. A tier is published at each size where the price changes; a rule that sets the price it
  already has makes none. A service tier's `next_change` names in `begins` and `ends` every rule that reads the date
  and begins or stops holding for a request naming that tier (Bedrock's Ultra Fast, 3 then 6 times from
  2027-03-01); the top-level `next_change` also moves where only the price by size changes. R3 and R4 in the guide
  name the fields; the reader already read them.
- **The worked examples:** `public/reading-examples.json`, published at `https://providers.dev/reading-examples.json`:
  a fictional dataset cut to the fields the rules read, and 25 examples (a route, a situation, the values), each
  naming the rules it shows. `tests/reading.test.ts` runs the reader over them.
- **The consistency check:** `scripts/check-clients.ts` (`npm run check:clients`) with `scripts/lib/clients-check/`:
  `answers.ts` (providers.dev's answers, and Pi's catalog, read or saved), `gateway.ts` (the scratch Provimux and its
  made-up accounts), `routes.ts` (routes and cases), `provimux-names.ts` (what Provimux names, contract 2),
  `client-runner.ts` (the two extensions through their seams, in a process of their own), `compare.ts` and
  `report.ts`. Each run saves what it read beside its report, so `--dataset` and `--gateway-answers` replay it
  offline. `--gateway` is not built yet. Since 2026-12-02 it has no contract-1 column and no adapters (D8 replaced;
  the seams are on both extensions' `main`); what follows is the record of the adapters. Until the extensions export
  `registeredValues` and `shownValues`, the adapters call pi-provimux's `loadMappedModels` (with the gateway's list
  and providers.dev's `/api.json` given by a stand-in `fetch`), `parseFigures`, `firstAccountEntries` and
  `handOnFigures` (pi-provimux's `registeredValues` where its checkout exports it), and pi-cache-keeper's `factsOf`,
  `lookupsFor`, `findFacts`, `desiredOverride`, `accessVia`, `usableLifetime`, `parseGatewayFigures` and
  `lifetimeFor`, with `apiTwin` where a checkout before 0.11.5 exports it (from 0.11.5 `findFacts` reads the entry's
  own reference price). Not reached through them: pi-cache-keeper's
  long option (everywhere) and its window and output limit through Provimux, which only its `index.ts` and Pi put
  together.
