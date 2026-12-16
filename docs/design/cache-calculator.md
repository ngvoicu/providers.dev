# The prompt cache calculator (`/calculator/`)

Status: designed 2026-12-07 against `main` at `283d4bb` and the publication built from it (dataset
`3008841231c61bcf`, generated `2026-12-07T17:53:02.224Z`, 316 providers, 6,825 entries). Nothing is built. Every
number below was computed from that publication with the site's own evaluator (`evaluateReading`, `select`), not
from memory; section 3.12 says how to repeat them.

This note is the contract for the tasks `PCAL-02` to `PCAL-05` of the spec `pdev-cache-calculator`: the data the
page reads, the model, what stays unknown, the module's types, the page, and the tasks in order.

## 0. What the brief assumed and the code does not have

Read these first: five premises of the brief and the spec do not hold at `283d4bb`.

1. **There is no Content-Security-Policy.** No header of that name is written anywhere: not by the Worker
   (`worker/app.ts`), not in the built `_headers` (`scripts/lib/build-pages.ts` writes `X-Content-Type-Options` and
   `Content-Signal` only). `src/layouts/Base.astro` already carries one inline script (the theme). There is nothing
   to be compatible with. The calculator is designed so that a policy of `default-src 'self'` would pass it
   (section 6.6); adding a policy is a separate task, not part of this one.
2. **`anthropic/claude-opus-5-5` has no context tier.** Its rates are flat to 1,000,000 tokens (4 / 20 / 0.2 /
   5 and 8 per million tokens for input, output, cache read, cache write `5m` and `1h`). The 200,000-token tier
   is on `digitalocean/anthropic-claude-opus-5.5`; other tiers: `anthropic/claude-haiku-5-5` at 100,000, the
   OpenAI GPT entries at 272,000, `meta/muse-ember-1.0` at 200,000. 727 entries test `context_tokens_gt`.
3. **The 3,300 s against 3,600 s case is not on `anthropic/claude-sonnet-5-5`** (measured 3,600, documented
   3,600). It is on `claude-subscription/claude-sonnet-5-5`: `1h` has `rely_on_s: 3300` (measured 2026-12-06),
   `documented.documented: 3600`, `documented.status: "contradicted"`. Two more: `openrouter/anthropic/claude-opus-5.5`
   `1h` 1,800 against 3,600, `openrouter/openai/gpt-6.2-sol` `30m` 600 against 1,800. Ten profiles in all.
4. **No id `L24-spark` exists** in the publication. The entries with a measured lifetime of zero are 163 profiles,
   among them `meta-subscription/muse-wonder-1.0` (`implicit`, `rely_on_s: 0`) and five that also carry a full
   price (`openrouter/google/gemini-4-carbon#5m`).
5. **The spec's "Opus 5.5 at 275k tokens, about 5 to 114 min" is a ping every 285 s.** With Pi's rule (a ping at
   `min(0.9 L, L - 10 s)`, 270 s on a 300 s cache) keep-warm beats rewriting up to 23 pings, a gap of 6,480 s:
   108 minutes, at 150,000, 200,000 and 275,000 tokens alike. 114 minutes is 24 times 285 s. This design uses
   Pi's rule (section 3.7); the cadence is decision D5.

Smaller ones: an entry page is at `/entries/{provider}/{model}` with no trailing slash; v2 has no `safe` and no
`pricing.rules` (the fields are `cache.profiles[id].rely_on_s` and `pricing.rates.text`); `replaced_by` is a field
of an evaluation, not of an entry, and says nothing about a delisted entry; `cache_proofs` and `replaced_by` are
served only under `?expand=evaluations`, and the model needs neither.

## 1. The design in short

- **A static page and one small script.** `/calculator/` is built like `/evidence/`: one page, its markdown twin,
  one hashed script. Three new files. No new endpoint, no new data file, no data in the Worker's bundle.
- **It reads two existing endpoints.** `GET /api/v2/entries` to find an entry (two parallel `limit=50` requests when
  the first word is a valid provider id: `q={words}` plus `provider={first}&q={rest}`, merged with `rankMatches`), then
  `GET /api/v2/entries/{provider}/{model}` for each entry chosen (at most three). Every number after that is
  computed in the browser; changing a token count or a gap makes no request.
- **One evaluator.** The page picks rates and cache profiles with the same `match`/`select`/`price` the API uses,
  moved into a module without zod (`src/core/v2/select.ts`). As it stands the evaluator costs 638 KB in a browser
  bundle (141 KB gzip), 71% of it zod; the split costs about 3 KB. No second implementation is written.
- **The model is an exact sum over requests.** Each turn and each keep-warm ping is one request, priced on the
  card that its own input size selects, in exact decimal arithmetic. Break-even is not a formula with exceptions:
  it is the exact map of which strategy is cheapest at each idle gap, with the closed forms printed beside it as a
  check.
- **Unknown stays unknown.** A strategy is priced only when every price it uses and its lifetime are published.
  Under ordinary request settings 283 of 6,825 entries can price at least one cache strategy; the page says why
  for each of the others. No missing price is replaced by another price, and no winner is named over a strategy
  that could not be priced.

## 2. The data the page reads

### 2.1 Finding an entry

`GET /api/v2/entries?limit=50&q={words}`, paired in parallel with `GET /api/v2/entries?limit=50&provider={first}&q={rest}`
whenever the first typed word (split on whitespace or `/`) matches a valid provider id (`searchPaths` / `SEARCH_LIMIT = 50`
in `src/core/calc-url.ts`). `q` matches every word against the provider id, model id, name, family and canonical id; the
second request keeps a provider's own entries reachable even when alphabetical reseller matches exceed one page, and
results are settled independently (`Promise.allSettled`) so a transient failure on one request still shows the other's
valid matches, ranked with `rankMatches` and capped at 50 rows. A row is an `EntrySummary`: `provider`, `model`, `name`,
`canonical_id`, `access`, `cache` (`yes`/`no`/`unknown`), `price.input`, `price.output`, `status` and ten more fields.
(In the original 2026-12-07 single-request design, `q=opus&limit=20` was 10,693 bytes / 834 gzip for 87 matches.) The
primary answer carries `total`, so the list can say "50 of 87".

Not `/_catalog/entries`: it is the catalog page's private feed (`X-Robots-Tag: noindex`, "never listed publicly"),
and the same query there is 197,853 bytes. Not `/api/v2/providers/{provider}`: 218,983 bytes for OpenRouter.

"The same model at other providers" is `GET /api/v2/entries?canonical_id={id}&limit=20` (79 rows for
`anthropic/claude-opus-5-5`). It is offered as a link under a chosen entry, not fetched until asked for.

### 2.2 The entry

`GET /api/v2/entries/{provider}/{model}`, without `expand`. The envelope is
`{ meta: { contract_version: 2, dataset_version, generated_at }, data: Entry }`. Sizes over all 6,825 entries: median
1,725 bytes, 99th percentile 4,696, largest 8,992 (about 745 bytes gzip at the median).
`anthropic/claude-opus-5-5` is 4,878 bytes; with `?expand=evaluations` it is 14,448, for fields the model does not
use.

The model segment is written as the entry page writes it (`entryHref` in `src/core/format.ts`): each part between
slashes through `encodeURIComponent`. Model ids contain `/` (3,577 entries), `:` (167), `@` (82), `~` (71), `.`,
`_`, `-` and capitals; no space, `+`, `%`, `#`, `?` or `&`. Provider ids are lower case with `-` and `.`.

A missing entry answers `404` with `{"error":{"code":"not_found",…}}` and `Cache-Control: no-store`.

### 2.3 The fields the model reads

| Field of `data` | Used for |
|---|---|
| `pricing.rates.text` | Ordered rows `{ when, value: Card \| null }`; `Card` is `input`, `output`, `cache_read`, `cache_write: { [profile or "*"]: price }`, US dollars per million tokens. The first row that applies wins. |
| `pricing.rates.withheld` | `{ meter: "text.input" \| …, when, reason, fields }`: a rate the publication withholds under a condition (196 entries). |
| `pricing.billing` | Ordered rows giving `per_use` or `included`. |
| `pricing.reference` | On a subscription entry, the API entry its rates are read from (`ref`). Named in the disclaimer. |
| `pricing.conditions` | Sentences about price conditions no rule encodes (29 entries). Printed, never applied. |
| `cache.support` | `yes` 2,322, `unknown` 4,437, `no` 66. |
| `cache.profiles[id]` | `rely_on_s`, `retention_s`, `stamp.source`, `stamp.date`, `documented.documented`, `documented.status`, `through` (lifetime per client), `measured_with`. |
| `cache.regimes` | Ordered rows giving the profile a request gets, by `api`, `cache_hint`, `request_option`, `billing_mode`. |
| `source_conflicts`, `status`, `recommended_api` | Caveats; the API a request names when the regime row names none. |
| `meta.generated_at`, `meta.contract_version` | The instant rates are valid from; the contract check. |

The `when` keys are the ten of `When` in `src/core/v2/contract.ts`: `billing_mode`, `api`, `service_tier`,
`batch`, `context_tokens_gt`, `region`, `cache_hint`, `request_option`, `utc_window`, `date_range`. In the rate
tables of this publication: `context_tokens_gt` 727 entries, `service_tier` 466, `batch` 241, `utc_window` 101,
`region` 83, `request_option` 63, `date_range` 42. Service tiers named: `standard`, `priority`, `flex`, `fast`,
`ultrafast`, `standby`. Regions: `global`, `regional`, `us`, `eu`, `apac`.

### 2.4 What it costs the Worker

- **Bundle: no data, no handler.** The Worker's bundle (48,625 of 65,536 KiB) gains the page's address in two
  tables (section 6.1). `PCAL-03` measures the bundle before and after with `scripts/count-files.ts` and reports
  the difference; more than 16 KiB means page text reached the Worker and is a fault to fix.
- **Requests are not free.** Every API answer is a Worker request (the Worker runs first on `/api/*`), and
  Workers Free stops at 100,000 a day. One use of the calculator is the page (1, see D1), one or two parallel search
  requests per pause in typing (`q={words}` plus `provider={first}` when the first word can be a provider id; the browser
  keeps each answer 300 s), and one request per entry chosen: about 5 to 20. A
  thousand uses a day is 5 to 20% of the day's allowance. The page makes none on a change of numbers, none on a
  timer, cancels a search the next keystroke overtakes (`AbortController`, as `src/client/explorer.ts`), waits
  150 ms after the last keystroke, asks nothing under 2 characters or with no non-slash words, and keeps full search
  answers of the session in a map.
- **CPU: unchanged.** Both endpoints exist and are used today; no new work per request.

### 2.5 The evaluator in the browser

`src/core/v2/rules.ts` imports no `node:*` module, but it imports the zod schemas of `./contract.ts` as values
(`normalizeFacts` calls `Facts.shape[key].safeParse`). Bundled for a browser with esbuild, `select` and `price`
bring 638,208 bytes: zod 453,902, `src/core/contract.ts` 110,230, then `workday.ts`, `schema.ts`,
`policy-contract.ts`. `rules.ts` itself is 2,447 bytes of that. Today's largest script, the catalog's, is 161,996
bytes (48,257 gzip).

So the rule engine is split, not copied:

- **`src/core/v2/select.ts`** (new) holds `match`, `select`, `price`, `structuralKey`, `normalizeFacts` and
  `writePrice`, with the fact checks written by hand (a string, a boolean, a non-negative integer, an ISO instant)
  and the fact keys in one fixed list. It imports types only.
- **`src/core/v2/rules.ts`** and **`src/core/v2/pricing.ts`** export the same names from it, so no caller changes.
  The table compilers (`compileTable`, `intersect`, `pruneDate`, `normalizeBatch`) stay in `rules.ts`.
- A test holds the hand-written list equal to `Object.keys(Facts.shape)` and runs `normalizeFacts` over the
  inputs of `tests/v2-rules.test.ts` against the zod version. The worked-examples oracle (`/api/v2/examples.json`,
  346 cases) and `tests/v2-*.test.ts` stay green without an edit: that is the proof the move changed nothing.

`src/core/calc.ts` composes `select.ts` the way `evaluateReading` (`src/core/v2/readings.ts`) does: the profile
from `cache.regimes`, the card from `pricing.rates.text` at the request's `input_tokens`, the write price by
`writePrice(card, profile)` (the profile's own key, else `"*"`, else unknown). A test holds the two equal on every
entry of the built publication (section 7, `PCAL-02`).

### 2.6 What the 6,825 entries can answer

Computed with `service_tier: "standard"`, `batch: false`, `region: "global"` where the entry names regions, and
50,000 input tokens:

| Entries | What the page can say |
|---:|---|
| 601 | Nothing: no text rates. |
| 104 | Nothing under these settings: input or output price unknown (rerankers, speech, image models). |
| 57 | No-cache cost only: the entry states it does not cache. |
| 3,698 | No-cache cost only: no cache lifetime is published. |
| 2,082 | No-cache cost; every cache strategy unknown. Lifetime and write price missing 1,509; lifetime 423; write price 78; lifetime, read and write 34; read and write 26; read 5; no request setting gives the profile 7. |
| 283 | No-cache cost and at least one cache strategy. 155 of them price two or more profiles; 65 profiles rest on a measured lifetime. |

The page is a full calculator for 283 entries (4%) and an honest "this is what is missing" for the rest. That is
the data, not a fault of the page; it decides where the page is linked from (D3) and it is why the search list
shows each row's `cache` badge.

## 3. The model

### 3.1 What the reader enters

| Symbol | URL | Meaning | Bounds | Default |
|---|---|---|---|---|
| `P` | `prompt` | Tokens of the prefix that repeats every turn: system prompt, tools, files. | 0 to 10,000,000 | 100,000 |
| `U` | `new` | New input tokens each turn. | 0 to 10,000,000 | 2,000 |
| `O` | `out` | Output tokens each turn. | 0 to 10,000,000 | 1,000 |
| `T` | `turns` | Turns in the session. | 1 to 10,000 | 10 |
| `G` | `gap` | Seconds between the end of one burst and the next turn. | 0 to 604,800 | 600 |
| `B` | `burst` | Turns per burst. 1 = every gap is `G`. | 1 to 10,000 | 1 |
| `g` | `within` | Seconds between turns inside a burst. | 0 to 604,800 | 60 |
| | `growth` | `fixed` or `append` (section 3.4). | | `fixed` |

All are whole numbers. The gap before turn `i` (for `i` from 2) is `G` when `(i - 1)` is a multiple of `B`, else
`g`. "Uniform" is `B = 1`; "burst then idle" is `B > 1`. A gap is measured from the previous request to this one;
the time a request takes is not modelled.

### 3.2 The facts of a request

A rate or a profile is picked by facts. The page offers one control per fact that the entry's own tables test,
with the values those tables name, and nothing for a fact they do not test:

| Fact | URL | Default | When the tables test it and no default applies |
|---|---|---|---|
| `service_tier` | `tier` | `standard` | choice needed |
| `batch` | `batch` | `false` | |
| `region` | `region` | `global` | choice needed |
| `billing_mode` | `billing` | none | choice needed (4 entries, all `claude-subscription/*`) |
| `request_option` | `option` | none | choice needed where it changes a price in use |
| `api`, `cache_hint` | | from the profile's regime row; `api` else `recommended_api` | |
| `input_tokens` | | the request's own input tokens | |
| `at` | | `max(now, meta.generated_at)`, given to the module by its caller | |

A default applies only when the entry's tables name that value. In this publication every entry that names
service tiers names `standard`, and every entry that names regions names `global`. Why defaults at all: the
evaluator answers "unknown" when a fact is missing and the rows differ on it. `anthropic/claude-opus-5-5` with no
`region` has no price, because `global` and `us` differ.

`at` exists because `price()` answers nothing for an instant before `generated_at`: a browser clock that runs
behind must not turn every price unknown. All requests of a session are priced at this one instant (section 3.10,
time-dependent rates).

### 3.3 The strategies

For an entry, in this order:

- **`none`**: no prompt caching. Every input token at the input price.
- **`cache:{profile}`**, one per key of `cache.profiles`, in the order `short_profile`, `long_profile`, then the
  others by lifetime: the prefix is written to that cache and read while it lives.
- **`keepwarm:{profile}`**, one per profile: the same, with pings between turns so that it never expires.

Any number of profiles: `5m` and `1h`, `30m` and `12h`, `implicit` alone, `in_memory` and `24h`, `short` and
`long`. Nothing in the model knows a profile's name.

**The facts of a profile.** The first row of `cache.regimes` whose value is the profile and whose `when`
contradicts none of the reader's facts; its `when` is added to the facts, and `select(cache.regimes, facts)` must
then answer the profile. No such row: the strategy is `profile_not_requestable` ("no published request setting
gives this lifetime"). So `claude-subscription/claude-sonnet-5-5` `1h` is asked with
`{ api: "messages", cache_hint: "1h" }`; `meta-subscription/muse-wonder-1.0` has a `long` profile of 14,400 s and
one regime row, `{} -> implicit`: `long` cannot be asked for and is not priced.

Where the regime row of a profile tests neither `cache_hint` nor `request_option`, the entry caches without being
asked. `none` is then a comparison, not a setting, and the page says so (`implicit_cache`).

### 3.4 The tokens of a turn

A request is `(c, w, u, o)`: tokens read from the cache, written to it, sent uncached, and produced. Its input
size is `N = c + w + u`.

| Growth | Turn `i` under `none` | Miss under a cache strategy | Hit |
|---|---|---|---|
| `fixed`: `N = P + U` every turn | `(0, 0, P + U, O)` | `(0, P, U, O)` | `(P, 0, U, O)` |
| `append`: `N_i = P + (i - 1)(U + O) + U` | `(0, 0, N_i, O)` | `(0, N_i, 0, O)` | `(N_(i-1), U + O, 0, O)` |

`fixed` is a fixed prefix with a fresh question each turn; the question is never cached. `append` is a
conversation: each turn's input is the last turn's input, its output and the new input, and the whole of it is
written. `fixed` is the default because it is what `P`, `U`, `O`, `T` say; `append` is what an agent session does.

### 3.5 The price of a request

The card is `select(pricing.rates.text, { ...facts, input_tokens: N, at })`, and all four prices of the request
come from that one card: a tier reprices the whole request, as `tests/v2-rules.test.ts` and the oracle cases
`astra-272k-short` and `astra-long-context-long-retention` hold. A row with `context_tokens_gt: X` applies when
`N > X`: 272,000 tokens are on the lower card, 272,001 on the upper.

    cost(request) = ( c * read + w * write(profile) + u * input + o * output ) / 1,000,000

A price is needed only where its token count is above zero. `write(profile)` is `writePrice(card, profile)`. A
`withheld` item whose meter is in use and whose `when` is true or undecided for the facts makes that price
unknown.

### 3.6 Hit or miss, and which lifetime

Turn 1 is a miss. Turn `i` is a hit when the lifetime `L` is above zero and the gap before it is at most `L`.
`L = 0` (measured: no hit at any age) makes every turn a miss; it is a known number, not an unknown.

`L` by basis (`basis` in the URL):

- **`measured`** (default): `rely_on_s`, the value the publication says to rely on. With a client chosen
  (`through`), `through[client]` where the profile has it, else `rely_on_s`: the rule of `evaluateReading`. The
  label is "measured, {date}" when `stamp.source` is `measured`, else "not measured: as stated by {source}".
- **`documented`**: `documented.documented`. Null is unknown; `rely_on_s` is never used in its place.

**The model assumes a read restarts the lifetime.** The publication has no field that says so per entry. Every
result that needs it (a hit that comes more than `L` after the last write, any ping) carries the caveat
`assumes_refresh_on_read`.

### 3.7 Keep-warm

A ping is sent every `I` seconds of a gap:

    I = min( floor(0.9 * L), L - 10 )          n(gap) = ceil(gap / I) - 1   pings in one gap

This is Pi's rule (warm at 90% of the lifetime, at least 10 s before it ends). pi-cache-keeper 0.13.5 times its
refreshes by its own: 5% of the lifetime before it ends, at least 25 s before (275 s on five minutes, 3,420 s on
an hour). The method text names both. `L = 300`
gives 270, `L = 3600` gives 3,240, `L = 150` gives 135. Where `I < 30` (any `L` under 40, zero included)
keep-warm is `not_applicable`: nobody pings more than twice a minute. A gap of at most `I` needs no ping, and the
strategy then costs what `cache:{profile}` costs; the page says "no ping needed" and shows the tie.

A ping is a request `(C, 0, 0, 1)`: it reads the `C` tokens cached at that moment (`P` under `fixed`, `N_(i-1)`
under `append`) and produces one output token, as Pi sends it (`maxTokens: 1`). Its card is selected at
`input_tokens = C`. With pings every turn after the first is a hit. No ping follows the last turn. The two
constants (`0` extra input tokens, `1` output token) are named in the module and printed on the page.

Not modelled: pi-cache-keeper sends no ping within 1% under a price-tier boundary; a write price of zero means
nothing is kept warm there. The page links to its rule instead of restating it.

### 3.8 The total

The total of a strategy is the sum of its requests: `T` turns and, for keep-warm, the pings of the `T - 1` gaps.
The result gives the total, its five parts (input, cache write, cache read, output, pings), the counts (misses,
hits, pings) and each distinct card used with the number of requests on it.

### 3.9 Break-even

**The map.** For a fixed workload the total of each strategy changes with the idle gap `G` only at known points:
each profile's `L` (a hit turns into a miss) and each multiple of its `I` (one more ping per gap). Between two
neighbouring points every total is constant. The module sorts those points up to 604,800 s (seven days),
evaluates every strategy once in each interval, and returns the intervals `(from, to]` with the cheapest
strategies. This is exact for every shape of prices, with or without tiers, and needs no case analysis. Each
total has the form `A + (G <= L ? H : M) + n(G) * K` with `A`, `H`, `M`, `K` computed once in `T` steps, so an
interval costs constant time; the most points a profile can add is 20,160.

The map for `anthropic/claude-opus-5-5`, `P` 150,000, `U` 2,000, `O` 1,000, `T` 10, every gap `G`:

| Idle gap, seconds | Cheapest | Total |
|---|---|---:|
| (0, 300] | `cache:5m` | $1.30 |
| (300, 540] | `keepwarm:5m`, one ping per gap | $1.57018 |
| (540, 3,600] | `cache:1h` | $1.75 |
| (3,600, 55,080] | `keepwarm:1h`, 1 to 16 pings per gap | $2.02018 to $6.07288 |
| (55,080, 604,800] | `none` | $6.28 |

**The closed forms.** For `fixed` growth, one gap for every turn and one card for every request, with `in`, `out`,
`r`, `w` the four prices, `p = (P * r + out) / 1,000,000` the price of a ping and `n = ceil(G / I) - 1`:

| Question | Answer | Opus 5.5, as above |
|---|---|---|
| (i) Cache against no cache, gaps within `L` | cache wins from `T > (w - r) / (in - r)` | `5m`: 1.26, so from 2 turns. `1h`: 2.05, so from 3 |
| (i) the same, gaps beyond `L` | cache loses whenever `w > in`: every turn pays the write | $7.78 against $6.28 |
| (ii) Long against short, `L_short < G <= L_long` | long wins from `T > 1 + (w_long - w_short) / (w_short - r)` | 1.625, so from 2 turns |
| (ii) the same, `G <= L_short` | short wins whenever `w_short < w_long` | $1.30 against $1.75 |
| (iii) Keep-warm against letting it expire, `G > L` | keep-warm wins while `n < P (w - r) / (P r + out)` | 23.98: up to 23 pings, `G <= 6,480` |
| (iv) Keep-warm on short against long, `L_short < G <= L_long` | keep-warm wins while `(T - 1) n p < P (w_long - w_short) / 1,000,000` | `9 n * 0.03002 < 0.45`: one ping, `G <= 540` |

The module returns these beside the map, each as an exact fraction's decimal or as `null` with the reason. They
are printed only where they hold: one card for all requests, `fixed` growth, `B = 1`. `PCAL-02` tests that each
agrees with the map on every fixture.

Row (iii) is pi-cache-keeper's count: at 200,000 tokens a miss is `200,000 * (5 - 0.2) / 1,000,000 = $0.96`, a
ping `$0.04002`, and 23 pings pay, the number its `docs/keep-warm.md` prints.

### 3.10 The cases that are not ordinary

| Case | In this publication | What the model does |
|---|---|---|
| `w = in` | 160 entries | No special case. Row (i) gives 1: cache wins from the second turn. |
| `w < in` | 279 entries | Caching is cheaper than not caching even when every turn misses. Shown as computed, with the caveat `write_below_input`: `openrouter/google/gemini-4-carbon` (input 4, write 0.375, lifetime measured 0) gives `none` $2.568 and `cache:5m` $0.393 with 6 misses of 6. |
| `r >= in` | 196 entries | Row (i) has no answer (`null`: "a cached token costs no less than a new one"); the map still stands. |
| A price of 0 | input 288, write 137, read 108 entries | A published zero is a number: the term is $0, shown with "published as 0". |
| `T = 1` | | No gap; `cache` costs the write, keep-warm equals `cache`. |
| `P = 0` | | Every cache strategy equals `none` and is marked `nothing_to_cache`. |
| A tier boundary inside the session | `append` growth; a ping (`C` tokens) against a turn (`C + U`) | Each request on its own card; the result lists both cards and carries `tier_crossed`. No closed form is printed. |
| Rates that depend on the hour or the date | `utc_window` 101 entries, `date_range` 42 | Priced at the one instant `at`; the page prints it ("rates as of … UTC") and the caveat `time_dependent_rates`. A session that crosses a window is not modelled. |
| Long profile shorter than the short one | `meta-subscription/muse-spark-1.3`: `implicit` 450, `long` 300 | Nothing assumes an order of lifetimes. |

### 3.11 Arithmetic and what is shown

Prices in the publication have up to 18 decimal places (229 of 30,462 values have more than 6; the largest price
is 495). A JavaScript number cannot carry `tokens * price` exactly, and whole millionths of a dollar cannot carry
the prices.

- A price is read from the shortest decimal text of its JSON number (`String(price)`, exponent forms expanded)
  into a `bigint` of 10^-18 dollars per million tokens. Token counts are `bigint`. A total is a `bigint` of 10^-24
  dollars. No division happens before display.
- Every comparison, tie and break-even is decided on these exact values. A tie is a tie: both strategies are
  named, in the order of section 3.3.
- The module returns amounts as exact decimal text (`"1.84036"`), never a `bigint` and never a float, so a result
  is JSON and a test can compare it whole.
- Shown: US dollars, as the publication's rates are. `$1,234.56` from $100 up, four significant digits below
  (`$1.840`, `$0.03002`), rounded half to even, with the exact text in the cell's `title` and in the row's detail.
  A total under one millionth of a dollar that is not zero shows `< $0.000001`. A zero shows `$0` only when every
  term was a published zero or had no tokens. An unknown shows the word "unknown" and its reason, never a number,
  a dash or `$0`.
- A price that is not a finite number at or above zero, or a table the module cannot read, is unknown
  (`unreadable_data`); nothing is skipped to get a number.

### 3.12 Worked examples

All from the publication named at the top, with `service_tier: "standard"`, `batch: false`, `region: "global"`,
the `measured` basis and one gap `G` for every turn unless said. Rates are dollars per million tokens: input /
output / cache read / cache write.

**To repeat them:** `PCAL-02` stores the entries below as returned by the API in `tests/fixtures/calc/` with
this table as `cases.json`, and its first test is that `evaluate` returns these totals. The fixture is a frozen
copy: the live publication will move, the fixture must not.

**A. `anthropic/claude-opus-5-5`**: 4 / 20 / 0.2 / `5m` 5, `1h` 8; lifetimes 300 and 3,600, both measured. No
context tier.

| `P`, `U`, `O`, `T`, `G` | `none` | `cache:5m` | `keepwarm:5m` | `cache:1h` | `keepwarm:1h` |
|---|---:|---:|---:|---:|---:|
| 150,000, 2,000, 1,000, 10, 120 | $6.28 | **$1.30** | $1.30 (no ping) | $1.75 | $1.75 |
| 150,000, 2,000, 1,000, 10, 600 | $6.28 | $7.78 (10 misses) | $1.84036 (18 pings) | **$1.75** | $1.75 |
| 150,000, 2,000, 1,000, 10, 2,700 | $6.28 | $7.78 | $3.73162 (81 pings) | **$1.75** | $1.75 |
| 150,000, 2,000, 1,000, 10, 5,400 | $6.28 | $7.78 | $6.43342 (171 pings) | $12.28 (10 misses) | **$2.02018** (9 pings) |
| 275,000, 2,000, 1,000, 10, 600 | $11.28 | $14.03 | $3.14036 | **$2.975** | $2.975 |
| 200,000, 0, 0, 2, 1,800 | $1.60 | $2.00 | **$1.28012** (6 pings) | $1.64 | $1.64 |
| 150,000, 2,000, 1,000, 1 | **$0.628** | $0.778 | $0.778 | $1.228 | $1.228 |
| 150,000, 2,000, 1,000, 2, 120 | $1.256 | **$0.836** | $0.836 | $1.286 | $1.286 |

By hand, second row: a turn without cache is `(152,000 * 4 + 1,000 * 20) / 10^6 = 0.628`; a `1h` miss is
`(150,000 * 8 + 2,000 * 4 + 1,000 * 20) / 10^6 = 1.228`, a hit `(150,000 * 0.2 + 8,000 + 20,000) / 10^6 = 0.058`,
so `1.228 + 9 * 0.058 = 1.75`. On `5m` a gap of 600 s needs `ceil(600 / 270) - 1 = 2` pings, 18 in nine gaps, each
`(150,000 * 0.2 + 20) / 10^6 = 0.03002`: `0.778 + 9 * 0.058 + 18 * 0.03002 = 1.84036`.

Request settings, same second row: `tier=fast` doubles every total (`none` $12.56, `cache:1h` $3.50); `batch=1`
halves them ($3.14, $0.875); `region=us` adds 10% ($6.908, $1.925). Two bursts of five turns 60 s apart with 2,700 s
between them (`burst=5&within=60&gap=2700`): `cache:5m` $2.02 (2 misses), `keepwarm:5m` **$1.57018** (9 pings),
`cache:1h` $1.75. `append` growth, `P` 50,000, `U` 2,000, `O` 1,000, 40 turns 60 s apart: `none` $18.48,
`cache:5m` **$2.4952**, `cache:1h` $3.0022.

**B. A context tier: `digitalocean/anthropic-claude-opus-5.5`**: to 200,000 input tokens as A; above, 8 / 30 /
0.4 / 10, 16. `T` 10, `G` 600, `U` 2,000, `O` 1,000:

| `P` | Input per turn | `none` | `cache:5m` | `keepwarm:5m` | `cache:1h` |
|---|---:|---:|---:|---:|---:|
| 150,000 | 152,000 | $6.28 | $7.78 | $1.84036 | **$1.75** |
| 275,000 | 277,000 | $22.46 | $27.96 | $6.18054 | **$5.85** |

On the direct Anthropic entry the same 275,000 tokens cost $11.28 without cache: the tier, not the size, makes
the difference. One token across a boundary, `anthropic/claude-haiku-5-5` (to 100,000: 0.1 / 0.5 / 0.01 /
0.125, 0.2; above: 0.5 / 2.5 / 0.05 / 0.625, 1), `T` 10, `G` 600: at `P + U = 100,000`, `none` $0.105 and
`cache:1h` $0.03542; at 100,001, $0.525005 and $0.177101.

**C. Two lifetimes, 30 minutes and 12 hours: `openai/gpt-6.2-sol`**: to 272,000 input tokens 2 / 10 / 0.1 /
`30m` 2.5, `12h` 5; above, 4 / 15 / 0.2 / 5, 10. Lifetimes 1,800 and 43,200, measured. `U` 2,000, `O` 1,000, `T` 6:

| `P`, `G` | `none` | `cache:30m` | `keepwarm:30m` | `cache:12h` |
|---|---:|---:|---:|---:|
| 100,000, 600 | $1.284 | **$0.384** | $0.384 (no ping) | $0.634 |
| 100,000, 2,700 | $1.284 | $1.584 (6 misses) | **$0.43405** (5 pings) | $0.634 |
| 270,000, 2,700 (272,000 a turn) | $3.324 | $4.134 | **$1.02905** | $1.569 |
| 270,001, 2,700 (272,001 a turn) | $6.618024 | $8.23803 | **$1.893057** | $3.108011 |

The map at `P` 100,000: `cache:30m` to 1,800 s; `keepwarm:30m` to 8,100 s (2 h 15 min); `cache:12h` to 43,200 s;
`keepwarm:12h` to 505,440 s (5 days 20 h); then `none`. Under `append` growth from `P` 260,000 the turns are
262,000, 265,000, 268,000, 271,000, 274,000 and 277,000 tokens: four on the lower card and two on the upper,
`none` $4.406, `cache:30m` $0.966 at `G` 600. With `tier=priority` every total doubles.

**D. Measured against documented: `claude-subscription/claude-sonnet-5-5`**: 2 / 10 / 0.1 / `5m` 2.5, `1h` 4.
`1h`: measured 3,300 s on 2026-12-06, documented 3,600 s, `documented.status: "contradicted"`. A check every hour:
`P` 100,000, `U` 1,000, `O` 500, `T` 8, `G` 3,600, `billing=included`:

| Basis | `none` | `cache:5m` | `keepwarm:5m` | `cache:1h` | `keepwarm:1h` |
|---|---:|---:|---:|---:|---:|
| `measured` (3,300 s) | $1.656 | $2.056 | $1.28691 (91 pings) | $3.256 (8 misses of 8) | **$0.59607** (7 pings) |
| `documented` (3,600 s) | $1.656 | $2.056 | $1.28691 | **$0.526** (1 miss) | $0.59607 |

The documentation says the hourly check costs $0.526 on the one-hour cache; what was measured says $3.256, six
times as much and twice the cost of not caching. At `G` 3,300 both bases agree on $0.526. On
`anthropic/claude-sonnet-5-5` (the same rates, 3,600 measured and documented) the row is the `documented` one on
both bases. This is the warning of section 4.3.

**E. A subscription.** D is one: `pricing.billing` answers `included` for `billing=included` and `per_use` for
`billing=usage_credits`, and nothing until one is chosen. The totals are the same; what changes is the sentence
above them (section 4.4). `openai-codex/gpt-6.2-sol` (`included`; `implicit` only, write 2.5; `rely_on_s` 150,
`through.pi` 300, `through.cliproxyapi` 0; reference `openai/gpt-6.2-sol`), `P` 100,000, `U` 2,000, `O` 1,000,
`T` 6:

| `G`, client | `none` | `cache:implicit` | `keepwarm:implicit` |
|---|---:|---:|---:|
| 120 | $1.284 | **$0.384** | $0.384 (no ping) |
| 300 | $1.284 | $1.584 (6 misses) | **$0.4841** (10 pings) |
| 300, `through=pi` (300 s) | $1.284 | **$0.384** | $0.43405 (5 pings) |

**F. A lifetime of zero, and no way to ask.** `meta-subscription/muse-wonder-1.0`: 4 / 20, `cache_write: {}`;
`implicit` measured 0 s; `long` 14,400 s with no regime row. `P` 100,000, `U` 2,000, `O` 1,000, `T` 6: `none`
$2.568 (as an estimate at the rate of `meta/muse-wonder-1.0`); `cache:implicit` unknown (`cache_write_price_unknown`;
lifetime 0 is shown); `keepwarm:implicit` not applicable; `cache:long` and `keepwarm:long` unknown
(`profile_not_requestable`). `meta/muse-ember-1.0`: `in_memory` and `24h` with `rely_on_s: null`: `none` $0.0642
and four strategies unknown (`lifetime_unknown`).

**G. A reseller with holes.** `apiko/claude-opus-5-5`: 0.8999 / 4.4996 / 0.045 / `{}`, lifetime null. `P` 150,000,
`U` 2,000, `O` 1,000, `T` 10: `none` $1.412844; `cache:implicit` and `keepwarm:implicit` unknown
(`cache_write_price_unknown`, `lifetime_unknown`). `concentrate/gpt-6-sol`: 2 / 10 / 0.2 / `30m` 2.5 and no `12h`
key; lifetimes 1,800 and 43,200 "as stated by models.dev", not measured. `T` 6, `G` 2,700, `P` 100,000: `none`
$1.284, `cache:30m` $1.584, `keepwarm:30m` $0.53405, `cache:12h` and `keepwarm:12h` unknown. The page says
"cheapest of 3 priced: `keepwarm:30m`; 2 could not be priced" and names no winner over the 12-hour cache.
`alibaba-cn/glm-5.1` prices a write only under `request_option: "cache:explicit"`: until `option` is chosen,
`cache:5m` is unknown (`fact_needed: request_option`).

## 4. Unknown stays unknown

### 4.1 The rules

1. A strategy has a total only if every price it multiplies by a token count above zero is a published number,
   and, for a cache strategy, its lifetime is a published number.
2. Nothing stands in for a missing value. Not the input price for a missing write price, not the documented
   lifetime for a missing measured one or the reverse, not another profile's write price, not the reference
   entry's rates for the entry's own, not another provider's value for the same model.
3. Zero is a value. A price of 0 and a lifetime of 0 are computed with and shown as what they are.
4. A comparison is made only among priced strategies and says so: with any strategy unknown the heading is
   "cheapest of {n} priced; {m} could not be priced", in the map too. A saving against an unknown strategy is not
   shown.
5. Side by side, each entry stands alone. No entry is called the cheapest while any compared entry has no total
   for the strategy compared.
6. Every unknown names its reason from the list below and, where one field is missing, that field.

### 4.2 The truth table

A strategy's state is `known`, `unknown` or `not_applicable`.

| Condition | `none` | `cache:{p}` | `keepwarm:{p}` | Code |
|---|---|---|---|---|
| The API answers 404 for the id | no result | no result | no result | `entry_not_found` |
| `meta.contract_version` is not 2, or a table cannot be read | unknown | unknown | unknown | `unreadable_data` |
| `pricing.rates.text` is empty | unknown | unknown | unknown | `no_text_rates` |
| A table answers nothing because a fact is missing | unknown if it uses that table | the same | the same | `fact_needed` + the key |
| No row applies, or the row's card is `null` | unknown | unknown | unknown | `no_rate_for_request` |
| A `withheld` item covers a meter in use | unknown if in use | the same | the same | `rate_withheld` + the meter |
| `input` null and `u > 0` in some request | unknown | unknown | unknown | `input_price_unknown` |
| `output` null and `O > 0` | unknown | unknown | unknown (a ping has output) | `output_price_unknown` |
| `cache_read` null | known | unknown if any hit | unknown | `cache_read_price_unknown` |
| No write price for the profile (no key, no `"*"`, or null) | known | unknown | unknown | `cache_write_price_unknown` |
| `cache.support` is `no` | known | not offered | not offered | (the page says "does not cache") |
| `cache.profiles` is empty | known | not offered | not offered | `no_cache_profile` |
| No regime row gives the profile | known | unknown | unknown | `profile_not_requestable` |
| Lifetime null on the chosen basis | known | unknown | unknown | `lifetime_unknown` or `no_documented_lifetime` |
| Lifetime 0 | known | known: every turn a miss | not applicable | caveat `lifetime_zero` |
| Lifetime above 0 and under 40 s | known | known | not applicable | `keepwarm_interval_too_short` |

`cache_read` null with no hit in the session (every gap beyond `L`, or `T = 1`) leaves `cache:{p}` known: the
price is not used. The page still lists the missing field under the table.

Caveats ride on a known result and never change a number: `lifetime_not_measured`, `measured_below_documented`,
`documented_contradicted`, `lifetime_zero`, `through_client`, `assumes_refresh_on_read`, `implicit_cache`,
`included_in_plan`, `billing_mode_needed`, `price_conditions` (the sentences of `pricing.conditions`, quoted),
`source_conflict` (the entries of `source_conflicts` that touch price or the profile), `time_dependent_rates`,
`tier_crossed`, `write_below_input`, `read_not_below_input`, `zero_price`, `nothing_to_cache`, `entry_status`
(`deprecated` 285 entries, `beta` 75, `alpha` 1).

### 4.3 Measured below documented

Where a profile's `rely_on_s` is below its `documented.documented` (ten profiles), the entry's results open with:

> Measured {rely} on {date}; the documentation says {documented}. Totals use the measured value.

and a switch between the two bases (`basis` in the URL). While the warning shows, the table carries both totals
for the affected profile's strategies, the other basis in a second, labelled column, so the difference is read
without switching. The words are the fields' own; nothing calls a provider wrong. Where `rely_on_s` is not
measured, the label says who states it and no warning is shown.

### 4.4 Subscriptions

Where `select(pricing.billing, facts)` answers `included`, the results of that entry open with exactly:

> Estimated at API twin rate; included plan usage has no per-token fee.

followed by "Rates of {reference.ref}" as a link to that entry where `pricing.reference.ref` is set, and every
total's column is headed "API-equivalent estimate", not "Cost". The page states no plan price, no quota, no limit
and no reset time, and reads none: `AGENTS.md` keeps them out of the repository. The numbers come from the entry's
own `pricing.rates.text`, whose `cache_write` keys match its own profiles (`github-copilot/claude-fable-5.2` writes
under `implicit` where its reference has `5m` and `1h`). Where the billing table answers nothing until
`billing_mode` is chosen, the page asks for it and shows neither sentence. 264 entries answer `included` whatever
the facts; the four `claude-subscription` entries answer it by `billing_mode`.

`openapi.ts` says of the API: "this API describes rates and is not a quote calculator". That stays true: the page
calls every number an estimate from published rates, never a quote or a bill.

## 5. The module: `src/core/calc.ts`

Pure TypeScript. No DOM, no `node:*`, no `fetch`, no clock, no random number: the same arguments give the same
result, and `at` is an argument. Values are imported from `./v2/select.ts` and `./calc-decimal.ts` only; everything
else is `import type`. The frame below is the contract; the bodies are `PCAL-02`'s.

```ts
import type { EntryJSON } from "./v2/contract.ts";

export const CALC_MODEL = 1;
export const BOUNDS = {
  prompt: [0, 10_000_000], fresh: [0, 10_000_000], output: [0, 10_000_000],
  turns: [1, 10_000], burst: [1, 10_000], gap_s: [0, 604_800], within_s: [0, 604_800],
} as const;
export const PING = { extra_input_tokens: 0, output_tokens: 1 } as const;
export const KEEPWARM_MIN_INTERVAL_S = 30;
export const MAP_HORIZON_S = 604_800;

export type Basis = "measured" | "documented";
export type Growth = "fixed" | "append";

export interface Workload {
  prompt: number; fresh: number; output: number; turns: number;
  burst: number; within_s: number; gap_s: number; growth: Growth;
}
/** Only what the reader chose. A key left out is not a fact. */
export interface Chosen {
  service_tier?: string; batch?: boolean; region?: string; billing_mode?: string; request_option?: string;
}
export interface Scenario {
  workload: Workload; chosen: Chosen; basis: Basis;
  /** A key of some profile's `through`, or null. */
  through: string | null;
  /** ISO instant, at or after the publication's generated_at. The caller's clock, never read here. */
  at: string;
}

export type StrategyId = "none" | `cache:${string}` | `keepwarm:${string}`;
export type UnknownCode =
  | "unreadable_data" | "no_text_rates" | "fact_needed" | "no_rate_for_request" | "rate_withheld"
  | "input_price_unknown" | "output_price_unknown" | "cache_read_price_unknown" | "cache_write_price_unknown"
  | "no_cache_profile" | "profile_not_requestable" | "lifetime_unknown" | "no_documented_lifetime"
  | "keepwarm_interval_too_short";
export type CaveatCode =
  | "lifetime_not_measured" | "measured_below_documented" | "documented_contradicted" | "lifetime_zero"
  | "through_client" | "assumes_refresh_on_read" | "implicit_cache" | "included_in_plan" | "billing_mode_needed"
  | "price_conditions" | "source_conflict" | "time_dependent_rates" | "tier_crossed" | "write_below_input"
  | "read_not_below_input" | "zero_price" | "nothing_to_cache" | "entry_status";
/** `field` names the entry field or fact that is missing; `text` quotes the publication where the code needs it. */
export interface Note<Code> { code: Code; field: string | null; text: string | null }

/** An exact amount of US dollars as decimal text, no exponent, no trailing zero: "1.84036". */
export type Usd = string;

export interface Lifetime {
  seconds: number; basis: Basis;
  /** stamp.source on the measured basis ("measured", "models.dev", …); "documented" on the other. */
  source: string; date: string | null;
  through: string | null;
  /** The ping interval, or null where keep-warm does not apply. */
  ping_every_s: number | null;
}
export interface CardUse {
  /** The `when` of the row that won, as published. */
  when: Record<string, unknown>;
  input: number | null; output: number | null; cache_read: number | null; cache_write: number | null;
  turns: number; pings: number;
}
export interface StrategyResult {
  id: StrategyId; profile: string | null;
  state: "known" | "unknown" | "not_applicable";
  /** Null exactly when state is not "known". */
  total: Usd | null;
  parts: { input: Usd; cache_write: Usd; cache_read: Usd; output: Usd; pings: Usd } | null;
  counts: { misses: number; hits: number; pings: number } | null;
  /** Empty exactly when state is "known". */
  unknown: Note<UnknownCode>[];
  caveats: Note<CaveatCode>[];
  /** Null on "none" and where the lifetime is unknown. */
  lifetime: Lifetime | null;
  /** The facts this strategy was priced under, input_tokens left out. */
  facts: Record<string, unknown>;
  cards: CardUse[];
}
export interface Span {
  /** The idle gaps `from_s < G <= to_s`. */
  from_s: number; to_s: number;
  /** The cheapest priced strategies; more than one is an exact tie, in strategy order. Empty = none priced. */
  best: StrategyId[]; total: Usd | null;
}
export interface ClosedForms {
  /** Null = the forms do not hold for this scenario; `why` says which condition fails. */
  why: "tier_crossed" | "append_growth" | "bursts" | null;
  profiles: {
    profile: string;
    /** (i) Cache beats no cache from more than this many turns. Null = no such number (`reason`). */
    turns_to_repay: string | null;
    /** (iii) The most pings per gap at which keep-warm still beats a rewrite, and the longest gap that is. */
    pings_that_pay: number | null; gap_that_pays_s: number | null;
    reason: UnknownCode | "read_not_below_input" | null;
  }[];
  /** (ii) and (iv), for each pair of priced profiles, the shorter lifetime first. */
  pairs: { short: string; long: string; turns_for_long: string | null; keepwarm_short_pings: number | null }[];
}
export interface Evaluation {
  model: typeof CALC_MODEL;
  entry: { provider: string; model: string };
  billing: "per_use" | "included" | null;
  reference: string | null;
  strategies: StrategyResult[];
  /** The cheapest priced strategies at the scenario's own gap; `unpriced` lists those left out of the comparison. */
  best: StrategyId[]; unpriced: StrategyId[];
  map: Span[];
  closed: ClosedForms;
  caveats: Note<CaveatCode>[];
  unknown: Note<UnknownCode>[];
}
/** What the form needs before any number is entered. */
export interface EntryFrame {
  /** One item per fact the entry's tables test, with the values they name; `initial` null = the reader must choose. */
  choices: { key: keyof Chosen; values: (string | boolean)[]; initial: string | boolean | null }[];
  profiles: { id: string; measured_s: number | null; documented_s: number | null; source: string; requestable: boolean }[];
  /** The clients some profile has a lifetime through. */
  through: string[];
  cache: "yes" | "no" | "unknown";
}

export function frame(entry: EntryJSON): EntryFrame { throw new Error("not built"); }
export function evaluate(entry: EntryJSON, generatedAt: string, scenario: Scenario): Evaluation { throw new Error("not built"); }
```

Beside it:

| Module | Holds | Imports values from |
|---|---|---|
| `src/core/v2/select.ts` | `match`, `select`, `price`, `normalizeFacts`, `structuralKey`, `writePrice` (section 2.5) | nothing |
| `src/core/calc-decimal.ts` | `scaled(price: number): bigint \| null`, `usd(amount: bigint): Usd`, `shown(amount: Usd): string` (section 3.11) | nothing |
| `src/core/calc.ts` | the model | the two above |
| `src/core/calc-url.ts` | `parseQuery(search): { entries, scenario, notices }`, `toQuery(state): string`, `PRESETS` (section 6.3) | `calc.ts` (`BOUNDS`) |
| `src/core/calc-view.ts` | `resultsHtml(evaluations, state): string`, `searchHtml(rows, total): string`; every value through `escapeHtml` | `format.ts`, `calc-decimal.ts` |
| `src/core/calculator-page.ts` | The static page: the form and the method text. Build only. | `format.ts`, `calc-url.ts` (`PRESETS`, `BOUNDS`) |
| `src/client/calculator.ts` | Events, `fetch`, `history.replaceState`. No arithmetic, no HTML of its own. | `calc.ts`, `calc-url.ts`, `calc-view.ts` |

`evaluate` does not throw on any entry the API can return: data it cannot read is an `unreadable_data` result.
It throws only on a `Scenario` outside `BOUNDS`, which `parseQuery` never produces.

## 6. The page

### 6.1 Address and route

`/calculator/`, built by `scripts/build-pages.ts` through `renderPage` like every page: `calculator/index.html`
and its twin `calculator/index.html.md`.

It is served as `/evidence/` is, through the Worker (D1 has the other way):

- `src/core/served-pages.ts`: `"/calculator/"` in `WORKER_PAGES`. That gives the pass-through of the built file,
  the redirect from `/calculator`, and the markdown answer to `Accept: text/markdown` and `?format=markdown`.
- `src/core/pages.ts`: `calculator` in the `isPage` pattern, and a `pageAt` branch that returns the `View` of
  `calculatorPage()` from `src/core/calculator-page.ts`.
- `src/core/crawl.ts`: `"/calculator/"` in `FIXED_PAGES`, which puts it in `sitemap-pages.xml`.
- `src/core/agents.ts` (`llmsTxt`): one line for the page beside the line for `/evidence/`; the `negotiated` line
  follows `WORKER_PAGES` by itself, and `tests/agents.test.ts` pins its text.
- `src/pages/site-shell.astro`: `if (document.getElementById("calculator")) import("../client/calculator.ts");`
  beside the catalog's line. The script is its own hashed file under `/_astro/` and loads on this page only.
- No change to `wrangler.jsonc`, `_headers`, a workflow or `package.json`.

**Files: 3 more**, 17,134 of 20,000 from the 17,131 of the last count: the page, the twin, the script. If the
bundler lifts code shared with the catalog script into a chunk of its own it is 4; `PCAL-03` reports the count
from `scripts/count-files.ts` and the test of the fence (section 7) keeps the script from growing a second chunk
by accident.

**The page carries nothing that changes with a publication** (the rule of `static-at-deploy.md`): no price, no
lifetime, no entry count, no example with numbers. Its method text is in symbols. The numbers of section 3.12
live in the tests.

### 6.2 What the page holds

In order, all inside the site's shell:

1. `<h1>Prompt cache calculator</h1>` and one sentence: what it computes and from what.
2. `<form id="calculator">` with four groups, each a `<fieldset>` with a `<legend>`:
   **Entry** (a search field, the list of matches, the chosen entries, at most three);
   **Session** (preset, `P`, `U`, `O`, `T`, gap, turns per burst, gap inside a burst, growth);
   **Request** (the controls of section 3.2, built per entry from `frame()`, empty until an entry is chosen);
   **Cache lifetime** (basis; client, where the entry has `through` values).
3. `<section id="calculator-results" aria-labelledby=…>`: before a choice, one static sentence. After: for each
   entry a heading that links to its entry page, the subscription or measured-below-documented sentence where due,
   the strategies table (strategy, lifetime used, total, against no cache, misses, hits, pings, notes), the
   break-even table (the map's spans in words: "from 5 min to 9 min: keep the 5-minute cache warm") with the
   closed forms under it, the rates used with their `when`, the list of what is unknown and why, and the two API
   addresses the numbers came from.
4. `<section>` **Method**, outside the form: the model of section 3 in symbols, the assumptions (a read restarts
   the lifetime; a ping is the cached prefix and one output token; one instant for all rates; latency not
   modelled), the URL parameters, the endpoints. This is the part the markdown twin keeps: `src/core/markdown.ts`
   drops `form`, `input`, `select` and `script`, so the twin is the method and the parameters, which is what an
   agent can use.
5. Two links in the method text, each a plain statement: pi-cache-keeper times its refreshes by its own rule and
   sends at most as many as one miss pays for (to its page), and a gateway that sets the cache lifetime per request
   is Provimux (to its page). No other mention, no call to action. `PCAL-03` takes the two addresses from
   `src/core/pi-cache-keeper-site.ts` and `src/core/provimux-site.ts`.

Side by side: the entries are columns of one strategies table on a wide screen and one table each under 720 px.
A strategy that an entry does not have is an empty cell with "no such lifetime", not "unknown". There is no
"cheapest provider" line unless rule 5 of section 4.1 allows it.

No chart in the first version: the map is a table, which is exact, small, and reads in the twin and a screen
reader as it is.

### 6.3 The URL

The whole state is in the query, written with `history.replaceState` 300 ms after the last change, parameters in
the order below, defaults left out. `/calculator/` alone is the empty form.

| Parameter | Value | Rule |
|---|---|---|
| `entry` | `{provider}/{model}` | Provider `^[a-z0-9][a-z0-9.-]{0,39}$`; model 1 to 128 of `A-Z a-z 0-9 . _ : @ ~ / -`, no empty part and no part `.` or `..` between slashes. Split at the first slash. |
| `compare` | the same, at most twice | A third and later one is dropped. One equal to `entry` or to another is dropped. |
| `preset` | `coding`, `break`, `hourly`, `overnight` | Sets the session numbers; a number given beside it wins. |
| `prompt`, `new`, `out`, `turns`, `gap`, `burst`, `within` | `^(0\|[1-9][0-9]{0,7})$`, within `BOUNDS` | |
| `growth` | `fixed` or `append` | |
| `basis` | `measured` or `documented` | |
| `through` | a key of the first entry's `through` values | Checked once the entry is loaded. |
| `tier`, `region`, `billing`, `option` | a value the first entry's tables name | Checked once the entry is loaded. |
| `batch` | `1` or `0` | |

`burst`, `within`, `growth`, `through`, `tier`, `region`, `billing`, `option` and `batch` are more than the brief
listed; without them a link cannot carry a burst or a request setting.

**Strict means refused, not repaired.** A parameter that is unknown, repeated where one is allowed, malformed or
out of bounds is not used: the default stands, the page lists it in one line ("Not used: turns=abc"), and the
next `replaceState` writes the URL without it. Nothing is clamped to a bound, trimmed or guessed. `burst` above
`turns` is refused. Request settings and `through` apply to every compared entry that names the value and are
listed as "not used for {entry}" on one that does not.

`URLSearchParams` writes an id as `openrouter%2Fanthropic%2Fclaude-opus-5.5`; the literal form parses the same.
A link built outside the script is `"/calculator/?entry=" + encodeURIComponent(ref)`.

**Presets** (`PRESETS` in `calc-url.ts`; a preset is a name for a set of parameters, nothing more):

| Id | Label | `prompt` | `new` | `out` | `turns` | `burst` | `within` | `gap` | `growth` |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| `coding` | A coding session, a turn a minute | 50,000 | 2,000 | 1,000 | 40 | 1 | | 60 | `append` |
| `break` | Two bursts with a 45-minute break | 150,000 | 2,000 | 1,000 | 10 | 5 | 60 | 2,700 | `fixed` |
| `hourly` | A check every hour | 100,000 | 1,000 | 500 | 8 | 1 | | 3,600 | `fixed` |
| `overnight` | An evening and the next morning | 150,000 | 2,000 | 1,000 | 10 | 5 | 120 | 57,600 | `fixed` |

On `anthropic/claude-opus-5-5`: `coding` $18.48 without cache, `cache:5m` $2.4952; `break` `keepwarm:5m`
$1.57018; `hourly` `cache:1h` $1.052 ($3.312 without, `cache:5m` $4.112); `overnight` `cache:5m` $2.02 (2 misses)
against `keepwarm:1h` $2.26034 (17 pings) and `keepwarm:5m` $7.69426 (213 pings).

### 6.4 An id that is not there

- **404** (unknown, misspelt or no longer published): "No entry `{id}` in the current publication." with the
  search field focused on the model part. Other compared entries still show.
- **A network failure or a 5xx**: "The entry could not be loaded." with a retry button. Never a stale number
  without saying it is stale: the last result is cleared.
- **An answer whose `data.provider` and `data.model` are not the id asked for, or `contract_version` not 2**:
  treated as not loaded (`unreadable_data`).
- **`status: "deprecated"`** (285 entries): computed as any other, with the status in the heading.

### 6.5 Safety of what is typed and what is read

- A parameter is used only after its pattern matched. An id reaches a request path only as
  `"/api/v2/entries/" + encodeURIComponent(provider) + "/" + parts.map(encodeURIComponent).join("/")`, same
  origin, and the pattern has already refused `.` and `..`, which a browser would otherwise fold into another
  path.
- The script writes into two containers only (the matches and the results), and only the strings
  `calc-view.ts` returns, in which every value from the URL or the API has passed `escapeHtml`. This is the
  catalog's pattern (`rowHtml`), and it makes the output testable without a browser: `PCAL-02` and `PCAL-03` test
  `resultsHtml` and `searchHtml` with a name, an id, a `when` value and a `conditions` sentence that contain
  `<script>`, `"` and `&`.
- No `eval`, no `new Function`, no `document.write`, no `style` attribute or `on…` attribute written at run time,
  no link whose address comes from the API except an entry address built by `entryHref`.
- Nothing is stored: no cookie, no `localStorage`. Nothing leaves the origin.

### 6.6 Content-Security-Policy

None exists (section 0). The calculator's needs are `script-src 'self'` (one file under `/_astro/`) and
`connect-src 'self'` (`/api/v2/…`): no inline script, no third origin, no `eval`, no run-time style. If a policy
is ever added, the page that stands in its way is the shell's inline theme script, not this one.

### 6.7 Keyboard and screen reader

- Every control is a native element with a `<label>`; groups are `<fieldset>`/`<legend>`. Tab order is document
  order. Nothing needs a pointer.
- The search is `<input type="search">` followed by a list of `<button type="button">`, one per match, with the
  name, the id and the cache badge as its text. Tab and Enter work with no key handling; Down from the field
  moves to the first match and Escape returns to the field, as an addition. Not a `<datalist>`: a browser filters
  it again against the typed text, and "opus 5.5" would hide `anthropic/claude-opus-5-5`.
- One `role="status"` line says what changed in a few words ("3 strategies priced, 2 unknown"); the tables are
  not a live region. Focus never moves on a recalculation.
- An invalid field keeps its text, gets `aria-invalid` and a message tied by `aria-describedby` that states the
  bounds. The last valid result stays until the field is valid, marked "for the previous values".
- Unknown, not applicable and cheapest are words in the cell, never colour alone. Tables have a `<caption>` and
  `scope` on headers and sit in the site's `.scroll` wrapper. The page is checked at 320 px wide.

### 6.8 Size

The script is `select.ts` (about 3 KB: `rules.ts` is 2,447 bytes of the bundle measured in section 2.5), the model, the
decimal helper, the URL schema, the view and the glue: an estimate of 20 to 25 KB minified, about 8 KB gzip, not
measured because nothing is built. The budget, held by a test over the built file (`tests/calculator-page.test.ts`): **45,056 bytes (44 KiB), 18,432 bytes (18 KiB) gzip**.
No stylesheet of its own: the classes of `global.css` (84,335 bytes, shared by every page).

## 7. The tasks

In the spec's order. Each ends with `npm run build && npm run check` green.

### PCAL-02: the engine

Files: `src/core/v2/select.ts` (new; `rules.ts` and `pricing.ts` export from it), `src/core/calc-decimal.ts`,
`src/core/calc.ts`, `src/core/calc-url.ts`, `src/core/calc-view.ts`; `tests/v2-select.test.ts`,
`tests/calc.test.ts`, `tests/calc-url.test.ts`, `tests/calc-view.test.ts`, `tests/calc-fence.test.ts`,
`tests/fixtures/calc/` (the entries of section 3.12 as the API returns them at this publication, and `cases.json`).
No page, no route.

Tests that must exist:

1. **The move changed nothing.** `tests/v2-*.test.ts` and the examples oracle pass unedited; the fact-key list
   equals `Object.keys(Facts.shape)`; `normalizeFacts` agrees with the zod version on the inputs of
   `tests/v2-rules.test.ts`.
2. **One evaluator.** For every entry of the built publication (`data/published`, as `tests/v2-readings.test.ts`
   reads it) and a grid of facts, the card, write price, profile, lifetime and billing `calc.ts` uses equal
   `evaluateReading`'s.
3. **The worked examples.** Every total, count and state of section 3.12 and the map of section 3.9, to the last
   digit.
4. **The closed forms agree with the map** on every fixture where they hold, and are `null` with the right `why`
   where they do not.
5. **Unknown is never a number.** For each row of section 4.2, a fixture entry with that one field removed: the
   state, the code and the `field`; `total`, `parts` and `counts` null; the strategy absent from `best` and
   present in `unpriced`. A property test over random workloads and every fixture entry: `state === "known"`
   exactly when `total !== null`, and no total is `"NaN"`, negative or an exponent form.
6. **Exactness.** `kenari/hy4-flash` (a price of 0.07142857) and a price with 18 decimals: the total equals the
   same sum done with fractions in the test.
7. **Properties.** The same arguments give a deep-equal result; a larger `T` never lowers a total; `keepwarm`
   with no ping equals `cache`; `B = 1` ignores `within_s`; `evaluate` throws on no fixture entry.
8. **The URL.** Every row of section 6.3: accepted forms, each kind of refusal with its notice, `toQuery` of
   `parseQuery` of a canonical query is that query, ids with `/`, `:`, `@`, `~` and capitals, `..` refused.
9. **The view.** Hostile strings come out escaped; an unknown is never rendered as a number, a dash or `$0`.
10. **The fence** (after `tests/pi-fence-imports.test.ts`): the modules reachable from `src/client/calculator.ts`
    by value imports are the seven of section 5 and `format.ts`, and none imports `zod` or `node:`.

### PCAL-03: the page

Files: `src/core/calculator-page.ts`, `src/client/calculator.ts`, `src/pages/site-shell.astro` (one line),
`src/core/pages.ts` (`isPage`, the `pageAt` branch, the menu if D2 says so), `src/core/served-pages.ts`,
`src/core/crawl.ts`, `src/core/agents.ts`, `src/core/render/entry.ts` (the entry-page link, if D3 says so), `README.md`
(where it names the pages the Worker passes through); the tests the route touches: `tests/served.test.ts`,
`tests/agents.test.ts`, `tests/crawl.test.ts`, `tests/pages.test.ts`, `tests/build-pages.test.ts`,
`tests/count-files.test.ts`, `tests/seo-meta.test.ts`.

Verification: the built `calculator/index.html` and its twin exist and the twin is the page (`tests/agents.test.ts`
over the build); `/calculator` redirects to `/calculator/`; `Accept: text/markdown` answers the twin; the address
is in `sitemap-pages.xml` and `llms.txt`; the page cannot hold a number of the publication, because
`calculatorPage()` takes no argument (a test holds its signature and that two builds give the same bytes); the
script is one file within the budget
of section 6.8; the file count and the Worker's bundle before and after, from `scripts/count-files.ts`; in a
browser against a local build on a spare port (never 8787): each preset on `anthropic/claude-opus-5-5` shows the
totals of section 6.3, the keyboard path of section 6.7 end to end, 320 px and 1,280 px wide, a 404 id, a refused
parameter, and the network panel shows no request on a change of numbers.

If D3 is yes: every entry page and twin changes once, by one line; the file count does not; the expected strings
of the tests that pin an entry page's text (`tests/render.test.ts`, `tests/pages.test.ts`, `tests/page-text.ts`)
change with it, and nothing else in those tests may.

### PCAL-04: the review

Independent, on the diff of `PCAL-02` and `PCAL-03` against this note: the formulas re-derived by hand for one
row of each table of section 3.12; every row of section 4.2 tried in the browser with a real entry (section 2.6
names one of each kind); the subscription sentence exact and no plan fact on the page; the regime facts against
the entry pages' "Cache modes" for five entries; the URL fuzzed by hand; the escaping; an accessibility pass with
a screen reader on the search and one result; the script's size and its import list; the Worker request count of
one session read from the network panel against section 2.4.

### PCAL-05: deploy and smoke

The site's ordinary gated deploy, by whoever owns it; this note changes no workflow. After it:
`GET /calculator/` 200 with the page; `GET /calculator` a redirect; `GET /calculator/index.html.md` 200;
`GET /calculator/?entry=anthropic%2Fclaude-opus-5-5&preset=hourly` shows the totals of that day's rates (not
necessarily section 6.3's: the publication moves); one entry page's link, if D3; a phone-width screenshot; the
day's Worker request count the day after against the day before.

## 8. Decisions for the owner

| | Decision | Recommended | The other way |
|---|---|---|---|
| D1 | How the page is served | Through the Worker, as `/evidence/`: four small edits, markdown negotiation and the redirect for nothing, no deploy configuration touched. Costs one Worker request per view. | Files first (`!/calculator/*` in `wrangler.jsonc`, `FILES_FIRST`, a `_headers` rule): no Worker request for the page, but a configuration change, no `Accept: text/markdown`, and the redirect to write. |
| D2 | A menu item | Yes, "Calculator" after "Evidence": a tool nobody finds is not used. It changes the menu of every page once and needs the 320 px check on all page kinds. | No menu item; linked from entry pages and `/docs/api/` only. |
| D3 | A link on entry pages | One link in the "Prompt caching" section of every entry, the same on all 6,825 (`AGENTS.md`: the same rows on every entry). It changes every entry page and twin once. For 96% of entries it leads to a page that says what is missing. | Only on the entries with a cache profile (2,458): better aim, but entries then differ in shape, which `AGENTS.md` rules out today. Or no link. |
| D4 | Strictness | As section 4: no assumption fills a hole. | A reader's own assumption ("take the write price as the input price"), entered by hand and marked on every number it touches. More entries answer; the page then prints numbers the publication does not support. Not in the first version. |
| D5 | The ping interval | `min(0.9 L, L - 10)`: what Pi does (pi-cache-keeper 0.13.5 fires at 275 s), 270 s on five minutes, break-even at 108 minutes. | 285 s, which is what the spec's "114 min" implies; it matches no client in the publication. |
| D6 | "A read restarts the lifetime" | Assume it, say it on every result that needs it. | Offer a switch to a lifetime that only a write restarts. It doubles the model's cases for a fact the publication does not hold. |
| D7 | Rates that depend on the hour | One instant, the reader's now, stated on the page. A shared link can show another total at another hour, for 101 entries. | An `at` parameter in the URL; or unknown for those entries. |
| D8 | `billing_mode` on the four `claude-subscription` entries | No default: the reader chooses, and until then neither the plan sentence nor "cost" is shown. | Default to `included`, the first row. |
| D9 | The spec's test line | Replace "Opus 5.5 at 275k tokens, about 5 to 114 min" by the cases of section 3.12; the tier case moves to the DigitalOcean entry, the measured case to the subscription Sonnet entry. | |
| D10 | A Content-Security-Policy | Not in this project; a task of its own if wanted. | |

## 9. What the model does not do

It does not count tokens or estimate a tokenizer. It does not apply a provider's minimum cacheable size: where
the entry states one (`apis[api].cache.explicit.min_tokens`, 512 on `anthropic/claude-opus-5-5`) and `P` is below
it, the page prints it beside `P` and computes as entered. It does
not model latency, rate limits, retries, a cache shared between sessions, more than one cache breakpoint, image or
audio meters, a plan's quota, or a session whose rates change part-way. Each of these is stated in the method
text in one line.
