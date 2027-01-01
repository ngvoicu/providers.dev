# providers.dev

<img src="public/favicon.svg" width="56" height="56" alt="The providers.dev mark: a p and a d sharing one bowl" />

A developer reference and public JSON API (`/api/v3/`) for AI models **as each provider and access method really
exposes them**: context window, maximum output, pricing rules, request wire facts and prompt-cache behaviour, for API
keys and subscription logins alike.

The baseline is imported daily from [models.dev](https://models.dev) (MIT). On top of it this project keeps:

- **providers models.dev does not list**, mainly subscription access (Claude Code, Devin, Google Antigravity);
- **provider documentation files** (`data/authored/provider-docs/`), read and checked against live vendor pages;
- **corrections** to single fields, each with a reason and dated source evidence;
- **evaluations** of cache lifetimes and limits from [groundtruth](https://github.com/ngvoicu/groundtruth), shown next
  to documented values, each with its source and date.

For five quantities (context window / usable input window, maximum output, short and long cache lifetimes, and price)
the build resolves one **safe value** and keeps what every source states beside it. The order of sources is:
`measured` (providers.dev's evaluations), `providers.dev` (authored corrections and added entries), `provider-docs`
(the provider's own documentation), `models.dev`, and `pi.dev`. The first source that states a value gives it, and
where two sources contradict each other the website shows a warning and `/api/v3/entries` records the quantity in
`source_conflicts`. A measurement never overwrites imported `limit`, `cost` or `capabilities` in the raw baseline.

Beside models.dev, the daily sync imports the model catalog of the coding agent Pi
([pi.dev/models](https://pi.dev/models), MIT, from `https://pi.dev/api/models`). What Pi states for an entry is kept
behind a strict fence (`scripts/lib/pi-fence.ts`) and never merged into models.dev fields. Pi acts only as the last
fallback for limits and non-subscription prices (never cache lifetimes), keeping its own source stamp `pi.dev`. A
model only Pi lists never becomes a catalog entry, and nothing from Pi enters `request` wire blocks in
`/api/v3/readings/{provider}` or `/api/v3/planning`.

providers.dev publishes metadata only: there is no chat and no inference proxy. Subscription plans, their fees and
their quotas are never published; the one exception is the plan names a vendor's own model list attaches to a model.
A vendor's own model list is published as a listing (and as `listing_only: true` rows in `/api/v3/readings/{provider}`),
never written into an entry's safe values. It reflects the list one signed-in account received on that date, not
necessarily every plan tier. providers.dev is not affiliated with models.dev or Pi.

## Run it

Needs Node 24 or newer.

```sh
npm install
npm run sync      # import models.dev, Pi's catalog, groundtruth measurements/listings/workday (needs network)
npm run build     # resolve dataset, build templates, generate pages & verify file/bundle gates
npm run preview   # http://localhost:8787 : the site and /api/v3/ as served on Cloudflare
```

`npm run dev` builds with article drafts included (`npm run build:drafts`, never for deploy) and starts Wrangler
locally; `npm run preview` serves the existing build in `dist/`. Both pass `CHOKIDAR_USEPOLLING=1` because `dist/`
holds ~18,000 files and macOS file-descriptor watching otherwise fails with `spawn EBADF`. When starting Wrangler by
hand, pass `CHOKIDAR_USEPOLLING=1` as well.

Other common commands:

- `npm run data` — deterministic offline build of `data/published/` and `worker/generated/` (no network).
- `npm run check` — runs ESLint (`npm run lint`), TypeScript + Astro checks (`npm run typecheck`), and Vitest (`npm run test`).
  The tests are in two buckets, told apart by file name (`vitest.config.ts`): `npm run test:invariants` is what must hold
  for any data, `npm run test:pinned` (`*.pinned.test.ts`) is what a named model or page says today.
- `npm run structure:update` — updates `structure/api-v3.json` after an intentional `/api/v3` schema change.
- `npm run compare:readings -- --built` — verifies `/api/v3/readings/{provider}`, `/api/v3/entries`, `examples.json`, and HTML/Markdown page-to-API parity across the built publication.
  With `--against <v3-dir>` (an older `data/published/v3`), it also prints every value of a reading that changed, old -> new,
  and the first 20 dates that did; `--json <file>` holds every change of both, in `against`.
- `npm run proof:report` — prints the reliability proof matrix (`0` missing cells target).
- `npm run check:clients -- --published data/published/v3 --header-only` — verifies v3 metadata, client `examples.json` pins, and route inventory (or run in full against Provimux, `pi-provimux`, and `pi-cache-keeper`).

The repository already holds committed upstream snapshots, so `npm run build` works offline without `npm run sync`.
If snapshots are absent, the build stops instead of falling back to sample data.

The last step of `npm run build` (`scripts/count-files.ts`) enforces Cloudflare Workers Paid limits: 100,000 uploaded
files (warning at 80,000, stop at 95,000), 64 MiB uncompressed Worker bundle (warning at 56 MiB / 57,344 KiB, stop at
64 MiB / 65,536 KiB), JS code budget (warning at 96 KiB, stop at 128 KiB), zero `node_modules/` Worker inputs, and
worker-first routing coverage (`scripts/lib/worker-first.ts`).

## How the data is put together

```
data/upstream/    last good models.dev import and changed.json ledger        written by `npm run sync`
data/sources/     observed.json, listed.json, workday.json (groundtruth)     written by `npm run sync`
data/pi/          last good Pi catalog import and changed.json ledger        written by `npm run sync`
data/authored/    providers, overrides, provider-docs, rules, listings, APIs written by people
        │
        ▼  npm run data   (src/core/resolve.ts + scripts/lib/publish-v3.ts: deterministic, offline)
data/published/   build/, assets/ and v3/: one publication, see below         not in git
worker/generated/ publication.txt, v3-meta.txt, index.txt, catalog.bin       not in git
        │
        ▼  npm run build:site, then node scripts/build-pages.ts
dist/             static pages + Markdown twins, sitemaps, llms.txt, _headers,
                  dist/data/v3/<generation>/* (private to Worker), dist/data/benchmarks/*, licences
        │
        ▼  npm run deploy (Publish workflow)
Cloudflare        static file layer (entries, providers, models, articles, benchmarks, /_astro/)
                  + Worker (/api/v3/*, /_catalog/entries, /data/benchmarks/*, redirects, product sites,
                    and Worker-first pages such as /, /evidence/, /calculator/, /docs/*)
```

The published dataset is always computed from scratch (`upstream + additions + overrides + provider-docs +
measurements`). Nothing is edited in place, so syncs never overwrite authored work and deleting an override restores
the upstream value.

### What an override can do

An override merges field by field over an upstream entry:

| In the override | Published |
|---|---|
| field omitted | upstream value, continuing to track upstream |
| scalar value (including `false` and `0`) | authored value |
| object | merged key by key |
| array | replaces upstream array as a whole |
| `null` | explicitly unknown (field withheld with provenance) |
| `"$delete"` | removed (field does not apply to this entry) |
| `exclude: true` | entry or provider excluded from the catalog |

Catalog-wide exclusions (such as dropping earlier versions of a model family or models released in a date span) live
in `data/authored/catalog-rules.yaml` rather than per-entry overrides.

Example override:

```yaml
set:
  limit: { context: 1000000 }                       # authored value; limit.output keeps following upstream
  capabilities:
    temperature: false                              # explicit false is published, not dropped
    cache: { explicit: { ttl: ["30m"] } }           # array replaced; other cache keys stay
```

Build diagnostics printed by `npm run data` (and summarized on `/evidence/`):

- **orphan-override**: target entry no longer exists upstream (override skipped).
- **redundant-override**: upstream now matches the override (delete the override; allowed as a notice during scheduled syncs).
- **addition-collides**: upstream added a provider with an authored provider ID.
- **orphan-observation**, **unmapped-route**: measurements without a matching entry or provider.
- **unmapped-client**, **client-kind-differs**: client missing from or disagreeing with `data/authored/measurement-labels.yaml`.
- **excluded-observation**: measurement targeting an entry excluded by a catalog rule.
- **rule-version-unread**, **rule-date-unread**: entry matching a family or release rule whose version or date cannot be parsed.
- **introductory-price-unmatched**: fold in `data/authored/introductory-prices.yaml` no longer matches upstream rules.
- **unknown-reason-unused**: authored `unknown` explanation on a quantity that now has a published value.
- **provider-docs-differs**, **provider-docs-not-applied**: provider documentation disagrees with models.dev, or is bypassed by a hand override.

## API

Read-only JSON API over HTTPS with open CORS (`Access-Control-Allow-Origin: *`) and no API key. Full interactive
reference: [`/docs/api/`](https://providers.dev/docs/api/). Machine-readable OpenAPI 3.1 schema:
[`/api/v3/openapi.json`](https://providers.dev/api/v3/openapi.json).

> **Retired API v1:** `/api/v1/*`, `/api.json`, `/reading-examples.json`, and legacy `/data/*` catalog exports were
> retired on 2026-12-07 and return **`410 Gone`** (with a `Link` header pointing to `/api/v3/openapi.json`, plus
> `rel="successor-version"` to `/api/v3/examples.json` on `/reading-examples.json`). Use `/api/v3/` below.

### Endpoints

All `/api/v3/*` routes support `GET`, `HEAD`, and `OPTIONS`, send `ETag` (revalidatable via `If-None-Match` →
`304 Not Modified`), and reject unknown, repeated, or invalid query parameters with `400` (`invalid_parameters`).
All non-example responses also carry `X-Dataset-Version`, `X-Dataset-Generated-At`, and `X-Upstream-Fetched-At`.

| Route | Returns |
|---|---|
| `GET /api/v3/meta` | Publication snapshot (`contract_version: 3`, `dataset_version`, `generated_at`), catalog `counts`, per-source health (`sources`), readable `directory` (`providers` and `pi_routes`), `providers` headers (including `api_key_hosts`), and the releases `cache_management` speaks of |
| `GET /api/v3/entries` | Paginated, filterable, sortable `EntrySummary` rows (`limit` default `50`, max `200`, `next_offset` cursor). Each row carries `price`, `limits`, `cache`, sparse `defaults` quote, `changed`, `source_conflicts`, `client_drift`, and `cache_management` |
| `GET /api/v3/readings/{provider}` | Complete domain-first client contract for one provider in vendor listing order (catalog entries plus `listing_only: true` models): limits, modalities, effort, APIs, service tiers, decision-table pricing, prompt caching, and checked `request` wire facts |
| `GET /api/v3/planning` | Single atomic planning document across all catalog entries and provider listings (used by groundtruth's `plan.py` and `weekly.py`) |
| `GET /api/v3/examples.json` | Pinned worked conformance cases and expected evaluations (independent snapshot for offline client test suites) |
| `GET /api/v3/openapi.json` | OpenAPI 3.1.0 specification generated directly from the Zod contract |

Additional live endpoints served by the Worker:

| Route | Purpose |
|---|---|
| `GET /_catalog/entries` | Internal same-origin endpoint powering the homepage explorer over the exact same v3 index, hydrating rich `CatalogRow` slices from `catalog.bin` (`X-Robots-Tag: noindex`) |
| `GET /data/benchmarks/working-day.json` | Working-day benchmark summary JSON (runs at `/data/benchmarks/working-day/runs/{run}.json`, scenarios at `/data/benchmarks/working-day/scenarios/{version}.json`) |
| `GET /data/LICENSE-models.dev.txt`, `/data/LICENSE-pi.txt`, `/data/NOTICE.txt` | Upstream licences and attribution notice |
| `GET /.well-known/api-catalog` | RFC 9727 API catalog linkset naming `/api/v3/entries`, `/api/v3/openapi.json`, and `/docs/api/` |

### Examples

```sh
# Publication metadata, counts, source health, directory, and provider headers
curl -fsS https://providers.dev/api/v3/meta

# Browse entries with filters and sorting (each row includes a sparse `defaults` quote)
curl -fsS 'https://providers.dev/api/v3/entries?provider=anthropic&q=claude-opus-5-5'
curl -fsS 'https://providers.dev/api/v3/entries?access=subscription&min_input_window=400000&sort=input_window&order=desc'
curl -fsS 'https://providers.dev/api/v3/entries?disagree=true&provider=openrouter'
curl -fsS 'https://providers.dev/api/v3/entries?lifetime_basis=measured&sort=cache_long&order=desc'
curl -fsS 'https://providers.dev/api/v3/entries?max_age_months=3&cache_management=any'

# Fetch one provider's full client contract (including listing-only models)
curl -fsS https://providers.dev/api/v3/readings/anthropic

# Fetch the atomic planning snapshot or pinned conformance examples
curl -fsS https://providers.dev/api/v3/planning
curl -fsS https://providers.dev/api/v3/examples.json

# Conditional revalidation with ETag (304 until the publication changes)
etag=$(curl -fsSI https://providers.dev/api/v3/readings/anthropic | tr -d '\r' | awk 'tolower($1) == "etag:" { print $2 }')
curl -s -o /dev/null -w '%{http_code}\n' -H "If-None-Match: $etag" https://providers.dev/api/v3/readings/anthropic
```

```ts
const base = "https://providers.dev/api/v3";

// 1. Browse slim summaries and read the build-time default quote directly
const page = await (await fetch(`${base}/entries?provider=anthropic&limit=50`)).json();
for (const entry of page.data) {
  console.log(
    `${entry.provider}/${entry.model}`,
    entry.defaults,          // { input, output, cache_read, cache_write, billing, conditional?, short_s?, long_s?, input_window?, max_output? }
    entry.source_conflicts,
  );
}

// 2. Read a provider's full contract for request-level pricing and cache lifetimes
const { meta, data } = await (await fetch(`${base}/readings/anthropic`)).json();
const opus = data.readings.find((r: { model: string }) => r.model === "claude-opus-5-5");
console.log(meta.dataset_version, opus.limits, opus.price.text, opus.cache.profiles["5m"]);
```

### Entry `defaults` quote (`/api/v3/entries`)

Each row of `/api/v3/entries` carries a sparse `defaults` object (`EntryDefaults`) alongside the existing `price` and
`limits` summary fields, computed at publication time using the standard default request facts (recommended API,
`service_tier: "standard"`, `batch: false`, `input_tokens: 0`, `region: "global"`, `cache_hint: "none"`,
`billing_mode: "included"` for subscriptions, and `request_option: "cache:implicit"` on `alibaba` / `alibaba-cn`):

- `input`, `output`, `cache_read`, `cache_write` (named write rates map such as `{"5m": 5, "1h": 8}` or `{"implicit": 0}` / `{"*": ...}`; explicit `null` blocks `"*"` wildcard fallback; whole meter group omitted when no text rate table exists);
- `billing` (`"per_use"`, `"included"`, or explicit `null`);
- `conditional: true` (omitted when no text, billing, or other meter rule has conditions);
- `short_s`, `long_s` (safe cache lifetimes in seconds, including `0` when caching is unsupported or measured zero; omitted when unstated);
- `input_window`, `max_output` (safe token limits, retaining explicit `null` when purposefully withheld and omitted when unstated).

For example, `anthropic/claude-opus-5-5` publishes:

```json
{
  "input": 4,
  "output": 20,
  "cache_read": 0.2,
  "cache_write": { "5m": 5, "1h": 8 },
  "billing": "per_use",
  "conditional": true,
  "short_s": 300,
  "long_s": 3600,
  "input_window": 1000000,
  "max_output": 128000
}
```

Browse `defaults` are a preview for the standard request; paid routing, tiered/batch/fast/regional/timed pricing, and
retention controls always evaluate the full decision tables in `/api/v3/readings/{provider}`.

### Entry `cache_management` (`/api/v3/entries`)

Each row states whether [`pi-cache-keeper`](https://pi-cache-keeper.providers.dev/) manages the entry's prompt cache, as
four booleans:

```json
{
  "pi_cache_keeper": {
    "direct": { "keep_warm": true, "compact_before_expiry": true },
    "provimux": { "keep_warm": true, "compact_before_expiry": true }
  }
}
```

- **`true`** means that the action works once you enable the feature, with all other settings at defaults (and for
  Provimux, a single standard account), backed by a checked cache lifetime (`measured`, `provider-docs` or
  `providers.dev`). A lifetime imported from `models.dev` or `pi.dev` never counts, although the extension itself also acts
  on one. **`false`** means that it does not, or that the build cannot tell.
- `direct` is Pi's own provider for the entry; `provimux` is Pi, `pi-provimux` and Provimux.
- `cache_management` of `/api/v3/meta` names the releases this is true of (`pi`, `extension`, `provimux`), once.
- The filter `cache_management` takes `any`, `keep_warm`, `compact_before_expiry`, `direct` or `provimux`. The catalog
  has the same filter, and a column that is hidden until you ask for it.
- The rules are in `src/core/v3/cache-management.ts` and read only what the build has. `npm run check:clients` compares
  them with the clients' own code; run it after a release of any of the three, and before changing the releases named.

### Decision tables, prompt caching, and measured evidence (`/api/v3/readings/{provider}`)

- **Ordered decision tables (`{ when, value }`).** `price.text`, each meter in `price.other`, `price.billing`, and
  `cache.regimes` are evaluated top to bottom; the first matching `when` predicate wins, and any unconditional `{}`
  fallback appears last. Predicates match `billing_mode`, `api`, `service_tier`, `batch`, `context_tokens_gt`
  (strictly greater), `region`, `cache_hint`, `request_option`, `utc_window` (ISO weekdays 1–7, UTC minutes `[start, end)`),
  and `date_range` (`[from, until)`). If a missing request fact could change which row matches, the selector resolves
  that meter independently to `null` (unknown) rather than guessing.
- **Subscription valuation.** `price.billing` distinguishes `"per_use"` from `"included"`. `price.reference` carries
  either `{ status: "known", ref, text?, other? }` (attaching the referenced API entry's rate tables only when they
  differ from the active schedule) or `{ status: "unknown", reason }` (`not_listed`, `no_api_model`, `not_established`,
  `unpriced`). `price.promotional: true` flags promotional rates with no published successor price.
- **Compact cache shorthands (`expandCache` in `src/core/v3/select.ts`).** Omitted `cache` means support is
  `"unknown"`; `{ support: "no" }` means no caching (0 s lifetimes, retention unsupported); `{ support: "yes" }` without
  `profiles` means implicit caching with an unknown lifetime; omitting `regimes` when `profiles` is present means
  `short_profile` always applies; omitting `retention.default` means `short_profile` is the default, while explicit
  `retention.default: null` states no default applies when the parameter is omitted.
- **Measured cache lifetimes and evidence (`src/core/pooled.ts`).** Measured lifetimes use the pooled lifetime rule:
  active runs of qualifying client kinds (direct only on API keys; own-client, direct, and proxy on subscriptions) are
  grouped by request setting, aggregated by age with a weighted decreasing isotonic fit, and the binding pool's oldest
  age holding ≥ 80% with enough checks sets `rely_on_s`. Alongside `rely_on_s`, `retention_s`, `source`, and `date`, a
  measured `Profile` publishes:
  - `hit_rate_inside`, `hits_inside`, and `checks_inside` — all from the **same binding pool** through `rely_on_s`
    (control included), omitted when `rely_on_s === 0` or unmeasured;
  - `hits` and `checks` — all-ages pooled counts across every age tested in the binding pool;
  - `control_only: true` — present when the selected binding pool had only a missed immediate control check and no
    timed ages (`rely_on_s: 0` kept as a safety ceiling, `hit_rate_inside`/`hits_inside`/`checks_inside` omitted;
    rendered on the site as *"Immediate replay missed · no timed checks"* rather than *"No safe lifetime"*);
  - `through` — per-client overrides (`rely_on_s`, `hits`, `checks`, and at positive ceilings `hits_inside`/`checks_inside`)
    published only when a side-by-side window proves that client statistically lower (`p < 0.01`, drop ≥ 20%).
- **Request wire facts (`request`).** Published per checked API (`data/authored/request-apis.yaml`) for facts verified
  against provider documentation (`api_version`, `thinking_types`, `temperature`, `tools_strict`, `tools_updates`,
  `tools_freeform`, `tools_search`, `system_updates`, `cache_rules`). Never sourced from Pi or listings.
- **Snapshot consistency and Pi pairing.** Discover readable provider IDs from `directory.providers` in `/api/v3/meta`.
  Check that `contract_version`, `dataset_version`, and `generated_at` match across `meta`, `readings/{provider}`, and
  `planning` used together. Derive Pi lookup pairs locally from `meta.directory.pi_routes` and each reading's
  `[model, ...(variants ?? [])]`, preferring catalog entries over `listing_only: true` rows.

### Contract lock and conformance checks

- **Schema lock:** `src/core/v3/contract.ts` defines the Zod schemas; `src/core/v3/openapi.ts` emits the OpenAPI 3.1
  document; `structure/api-v3.json` locks the public API shape and is checked by `tests/api-v3-structure.test.ts`.
  After an intentional contract change, run `npm run structure:update` and commit `structure/api-v3.json`.
- **Reading & page parity (`npm run compare:readings`):** verifies all 217 worked cases in `/api/v3/examples.json`,
  every `/api/v3/entries` summary (including `defaults`) against its `/api/v3/readings/{provider}` reading,
  `adds: null` (`unknownRewrite`) handling, and — with `--built` or `--page` — rate-by-rate and HTML/Markdown
  page-to-API parity across every published entry.
- **Client consistency check (`npm run check:clients`):** compares providers.dev's own `evaluateReading` + multi-route
  combination (`R8`) against live client checkouts (`provimux`, `pi-provimux`, `pi-cache-keeper`).
  `check:clients --header-only` runs daily in `groundtruth`'s `cross-repo-contracts.yml` workflow; full multi-repo
  `check:clients` (with a gateway binary and installed client checkouts) remains local and is run by hand before client
  releases.

```sh
npm run check:clients -- [--published <v3 folder> | --dataset <save> | --api <url>] \
                         [--provimux <Provimux binary> [--port <port>] | --gateway-answers <file>] \
                         [--pi-provimux ../pi-provimux] [--pi-cache-keeper ../pi-cache-keeper] \
                         [--provimux-repo ../provimux] [--header-only] [--only <provider, Pi provider or ref>] \
                         [--out <folder>] [--json <file>]
```

- `--header-only` needs no gateway or client installs: it verifies the v3 publication, compares each sibling repo's
  pinned `examples.json` SHA-256 against `/api/v3/examples.json`, computes the route inventory, and checks any supplied
  gateway answer.
- A full run checks **Provimux names** (gateway protocol 3 via `GET /v1/models` with `X-Provimux-Protocol: 3`,
  including `adds: null` counts), **pi-provimux** (`combineRoute`, `piCostOf`, `toPiModel`), and **pi-cache-keeper**
  (`shownValues`) inside an isolated subprocess with network requests disabled. Without `--only` it also compares
  **`cache_management`** of every entry with the clients' own code, direct and through the gateway, and the releases and
  limits its rules name with the checkouts and the gateway. A difference there fails the run.
- Offline save/replay uses `snapshot.json` (recording dataset identity and SHA-256 per file):

```sh
npm run check:clients -- --published data/published/v3 --header-only --out <folder>
npm run check:clients -- --dataset <folder>/providers.dev --gateway-answers <saved answer>
```

Exit codes: `0` pass, `1` failing differences / checksum mismatch / missing coverage, `2` run could not complete.

## Authoring

### Correct a field

Add a rule to `data/authored/overrides/<provider id>.yaml` (file name = provider ID):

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

`id`, `models`, and `providers_dev` cannot be overridden. Use `exclude: true` to exclude an entry, or
`exclude: { reason, evidence }` at the top of the file to exclude a provider. An entry's list price is what the
provider's own price list states (for OpenRouter, its public models list, never one endpoint's price;
`tests/list-prices.pinned.test.ts` checks quoted list prices against overrides).

### Say why a value is unknown

When no source states an entry's context window, max output, or cache lifetime, add an `unknown` explanation in the
override rule:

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

`kind` is `not_published`, `not_evaluated`, or `unsupported` (rendered as "Not supported" instead of "Unknown"). It
never sets a value and raises `unknown-reason-unused` if a source later supplies one.

### Price conditions and introductory folds

- **`price_conditions`**: human-readable sentences on an override rule for non-tabular conditions (such as promotional
  rates without a stated successor price, or subscription usage-credit terms). Published in `price.conditions` (and
  `price.promotional: true` where flagged). Subscription entries referencing an API entry carry the API entry's
  conditions followed by the subscription's own.
- **Introductory folds** (`data/authored/introductory-prices.yaml`): publishes the list price that follows an
  introductory price from its effective date while showing the introductory rate until that date.

### Request controls and client defaults

Author `request_controls` items (such as `cache.retention` or `service_tier`) in `data/authored/overrides/<provider>.yaml`
either on named `models` or via a catalog-tracking `select` rule:

```yaml
provider: anthropic
rules:
  - select: { cache_mode: explicit, cache_ttl: ["5m", "1h"] }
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

Controls may also include `client_defaults` (what a named client or gateway such as Claude Code or Provimux sends when
the user leaves the control unset, by request type and billing state).

### Read a provider's own documentation (`provider-docs`)

Provider documentation files live in `data/authored/provider-docs/<set>.yaml` (`src/core/provider-docs.ts`) and rank
below `measured` and `providers.dev` and above `models.dev` and `pi.dev`.

```yaml
id: anthropic-docs
name: Anthropic's documentation
providers: [anthropic]               # provider's own entries only; never a reseller
pages:
  pricing: { url: https://platform.claude.com/docs/en/about-claude/pricing, read: "2026-12-02" }
  opus-5-5: { url: https://platform.claude.com/docs/en/models/opus-5-5/overview, read: "2026-12-02" }
models:
  claude-opus-5-5:
    row: Claude Opus 5.5
    limits: { page: opus-5-5, context_window: 1000000, max_output: 128000 }
    price:
      page: pricing
      rows: [{ input: 4, output: 20, cache_write_5m: 5, cache_write_1h: 8, cache_read: 0.20 }]
      fast: { input: 8, output: 40 }
      batch: [{ input: 2, output: 10 }]
      us_only: 1.1
quotes:
  - { page: pricing, states: us_only, text: "For Claude 4.6 and later models, ..." }
```

- Copy figures as printed on the page (plain decimals up to 6 places, never floats); omit unstated fields rather than
  writing `null`. Sentence-derived values (`us_only`, `web_search_per_1000`, `min_tokens`, `max_breakpoints`,
  `default`, `lifetimes`, `audio_input`) require a verbatim `quotes` item.
- `provider-docs` applies only to entries without a hand override in `data/authored/overrides/`.
- Save page fixtures under `tests/fixtures/provider-docs/<set>/` so `tests/provider-docs.test.ts` verifies every value
  and quote offline. Live page checks run during `npm run sync -- --only=docs`.

### Catalog-wide exclusion rules

`data/authored/catalog-rules.yaml` holds two editorial rule kinds applied across all providers after overrides:

- **`exclude` (family version cutoff):** drops earlier versions of a family (for example `claude-opus` before `5.5`,
  keeping listed `aliases` such as `latest`). Supports `family` (string or list), `word`, `read`, `joined_digits`, and
  `no_version: keep`.
- **`exclude_released` (release-date span):** drops entries whose published `release_date` falls in `[from, before)`,
  keeping entries without a date or with `placeholder_release_dates` (`["1970-01-01"]`).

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
    inherits: openai/gpt-6.1-sol
    fields:
      limit: { output: 128000 }
    evidence:
      - { kind: measured, url: https://github.com/ngvoicu/groundtruth/blob/main/observed.json, date: "2026-11-13" }
```

`inherits` copies identity (`name`, `description`, `family`, `type`, dates, `canonical_id`), never limits or cache
behaviour. When models.dev removes the entry it names, a pinned test fails (a Publish that only imports data warns):
name another entry of the model, or write the values in `fields`.

Added subscription entries must satisfy one of three bases (`entryBasis` in `src/core/resolve/baseline.ts`):
measured on that route, listed in `listed.json` with authored per-use vendor pricing (`data/authored/providers/devin.yaml`),
or listed on the vendor's own plan page with an inherited API reference (`data/authored/providers/google-ai-ultra.yaml`).

An inherited `description` may state what only the lab's API offers, and one of our own can go stale. A pinned test
(`tests/data-hygiene.pinned.test.ts`, helper `tests/description-claims.ts`) reads the description of every entry we add,
and every one an override sets, and stops on a text that the entry's own window, input or thinking levels contradict:
give the model a right `description` in `fields`, or in the override. The price reference is not part of that check.

- **Devin live-page check:** `scripts/devin-check.ts` runs during `npm run build` (skip offline with
  `SKIP_DEVIN_CHECK=1`) and compares Devin's authored prices against `https://docs.devin.ai/desktop/models` using a
  static parser (`src/core/devin-page.ts`). It is a warning check only and never alters published prices.
- **Measurement client labels:** `data/authored/measurement-labels.yaml` maps each client ID in `observed.json` to its
  public label and `kind` (`direct`, `own-client`, or `proxy`).
- **Evidence requirements:** every rule, added provider, and added model requires at least one dated evidence item
  (`kind`: `documented` | `measured` | `listed`, `url`, `date` as `YYYY-MM-DD`, optional `note`). Evidence older than
  90 days (`stale_after_days`) is flagged stale on rendered pages.
- **Access classification:** `data/authored/access.yaml` assigns `api`, `subscription`, or `unknown` per provider.
- **Subscription API references:** subscription entries inherit reference pricing (`billing: reference`) from the lab's
  priced API entry matching `canonical_id` (or `inherits`). Entries without a priced API counterpart use
  `data/authored/no-reference.yaml` (`no_api_model`, `not_established`, or `not_listed`).

### Map Pi providers (`data/authored/pi-providers.yaml`)

`meta.directory.pi_routes` in `/api/v3/meta` maps every Pi provider ID to its providers.dev provider(s) for `api_key`
and `login` sign-ins, built strictly from `data/authored/pi-providers.yaml`:

```yaml
providers:
  amazon-bedrock: { api_key: same_id }
  openai-codex:
    api_key: none
    login: same_id
  minimax:
    api_key:
      providers: [minimax, minimax-coding-plan]
      reason: Either key MiniMax issues goes to the same base URL.
      evidence:
        - { kind: documented, url: https://platform.minimax.io/docs/guides/quickstart, date: "2026-11-29", note: '...' }
```

Use `same_id` only after verifying both catalogs point to the same service; otherwise list the provider ID(s) with
`reason` and `evidence`. `npm run data` writes the build-only match report to `data/published/pi-report.json`. Unreviewed
Pi providers emit a `pi-provider-unreviewed` warning without breaking builds or deploys.

### Author provider listings (`data/authored/listings/<provider>.yaml`)

Provider listings merge four sources in order (`src/core/listings.ts`): `listed` (groundtruth's `listed.json`),
`providers.dev` (this folder), `models.dev`, and `pi.dev`. Models excluded by an override with evidence are omitted
from the provider's listing. Where an entry has a measured input window, neither vendor lists nor Pi override its
context/input window. Authored listing files can specify `list`, per-model `set` rules, and `removed_on` dates (with
dated evidence). Listing-only models appear in `/api/v3/readings/{provider}` with `listing_only: true` and in
`/api/v3/planning`.

### Write an article

Create `src/pages/reference-content/articles/<slug>.astro` wrapped in `<Article>` (`src/layouts/Article.astro`) with
`title`, `description`, `lead`, and `draft` while in progress. Use `articleCover(slug, alt)` from `src/core/articles.ts` for the
opening picture. Pass it to `<Article cover={cover}>` and `<LabelledPicture {...cover}>`. Save the two 1600 × 900 images
in `public/articles/<slug>/` as `hero-light.webp` and `hero-dark.webp`. Use `<Columns>` for charts, `<Figure>` for other
illustrations and `<Fold>` for optional details. Cite each chart’s source in its caption with `<Ev>`. The article lists
sources at the end. See the draft `article-components.astro` for examples.
Preview drafts locally with `npm run dev` or `npm run build:drafts`; `npm run build` strips drafts from `dist/` and
`scripts/no-drafts.ts` prevents deploying any draft. To publish, remove `draft` and set `published="YYYY-MM-DD"`.

### Change the mark and icons

Edit `src/core/brand.ts` and run `npm run icons` to regenerate `public/favicon.svg`, `favicon.ico`, and
`apple-touch-icon.png`. Regenerate `public/og.png` via `npm run og-card` when the mark or tagline changes.

## Syncing

- **Manual:** `npm run sync` (pass `-- --force` to re-fetch unchanged snapshots), `-- --only=pi` for Pi alone, or
  `-- --only=docs` for live provider-docs page checks.
- **Scheduled:** `.github/workflows/publish.yml` ("Publish") runs five times daily (`00:07`, `04:17`, `10:43`, `16:29`,
  `22:51` UTC), on every push to `main`, and manually on GitHub. Only one run is active at a time. Scheduled runs
  check the deploy gate (`scripts/lib/deploy-gate.ts`) against live `/api/v3/meta` (and live Worker version commit)
  and skip deploying when nothing changed on the same UTC day; the first scheduled run of each UTC day always deploys
  so stale-evidence badges advance. A push runs every test. A run that imported stops on lint, types and
  `test:invariants`. When `test:pinned` fails, it only warns (the job summary lists the tests) if nothing but imported
  data differs between `main` and the live site's commit (`scripts/pinned-gate.ts`): the changed facts go live, and the
  next push stops until each pinned test is updated or the data corrected. Otherwise, or when the live commit is not
  known, it stops, so a push that failed on a pinned test does not go live with a later scheduled run.
  The first scheduled run that fails opens the issue `Publish: scheduled run failed` (`scripts/publish-alert.ts`), later
  ones add nothing, and the next scheduled or manual run that succeeds closes it.
- **Forgejo mirror:** `.forgejo/workflows/follow-github.yml` mirrors GitHub `main` hourly without running `Publish` or
  `Check`.

`npm run sync` imports five sources independently so a failure in one never corrupts another:

1. **models.dev** (`https://models.dev/experimental/v2.0/api.json?include=openai-codex`, `UPSTREAM_URL` in
   `scripts/lib/sync.ts`) into `data/upstream/` with its `changed.json` ledger (schema-strict; refuses > 40% drop or
   structural change).
2. **groundtruth measurements** (`observed.json`) into `data/sources/`.
3. **groundtruth discovery listings** (`listed.json`) into `data/sources/listed.json` (strict schema stripping any
   free-text/credential-like fields; fails softly without breaking `last_attempt_ok`).
4. **groundtruth working-day benchmark** (`workday.json`) into `data/sources/workday.json` (strict schema rejecting
   quota keys or provider refusal text, never dropping prior runs; fails softly).
5. **Pi's catalog** (`https://pi.dev/api/models`) into `data/pi/` with its `changed.json` ledger (16 MB stream cap,
   60 s timeout, behind `scripts/lib/pi-fence.ts`; fails softly so models.dev syncs and deploys still succeed with the
   last good Pi snapshot).

Rebuild `changed.json` ledgers from git history with `node scripts/backfill-changed.ts --write` (or verify with `--check`).

## Deploying to Cloudflare

The site deploys as a single Cloudflare Worker with static assets (`wrangler.jsonc`, Workers Paid plan). Every page is
pre-built at deploy time and ships atomically with the Worker bundle and its generation-scoped v3 assets.

### How the site is built

`npm run build` runs five steps in order (`package.json`):

1. **`npm run data`** (`scripts/build-data.ts`): validates the OpenAPI v3 document and resolves the catalog into
   `data/published/`, read back whole (`scripts/lib/publish/verify.ts`) before it replaces the last publication:
   - `build/{catalog,index,meta,listings}.json` — what the next steps and the checks read, through
     `scripts/lib/publication.ts`; never placed or served;
   - `assets/data/` — the two licences and the working-day benchmark, served as they are;
   - `v3/` — the files of API v3;
   - `pi-report.json` — the match report of Pi's catalog, where there is one; for people, never served.

   It then places the Worker's four generated modules in `worker/generated/` (`scripts/lib/bundle-files.ts`), packed from
   `build/{index,meta}.json` and `v3/{meta,index}.json` and read back with the Worker's own decoder before they replace
   the last ones:
   - `publication.txt` — dataset version and times for response headers and `/llms.txt`, and the text of `/data/NOTICE.txt`;
   - `v3-meta.txt` — `/api/v3/meta` payload served verbatim;
   - `index.txt` — unified `WorkerIndex` (`src/core/v3/worker-index.ts`) holding v3 `EntrySummary` rows (with `defaults`)
     and per-entry query/slab offsets;
   - `catalog.bin` — 18-field `CatalogRow` JSON byte slab (`src/core/catalog-row.ts`), sliced without parsing
     for `/_catalog/entries`.
2. **`node scripts/devin-check.ts`**: offline-skippable (`SKIP_DEVIN_CHECK=1`) live verification of Devin's pricing page.
3. **`npm run build:site`**: Astro builds the page shell, reference docs, articles, and the three product sites
   (`provimux`, `pi-cache-keeper`, `teamvssolo`) into `dist/`; `scripts/finalize-site.ts` validates articles and writes
   product-site Markdown twins and `llms.txt`.
4. **`node scripts/build-pages.ts`**: places only the live Worker assets into `dist/` — generation-scoped private
   `dist/data/v3/<generation>/{readings,planning.json,openapi.json}`, `dist/data/v3/examples.json`, licences, and
   `dist/data/benchmarks/working-day*` — then generates every HTML page and Markdown twin (`entries/`, `providers/`,
   `models/`, `articles/`, `benchmarks/working-day/`, `/docs/proof/`, etc.), `404.html`, sitemaps, `/llms.txt`, and
   `_headers`.
5. **`node scripts/count-files.ts`**: verifies file count (< 95,000 stop), Wrangler dry-run Worker bundle gates
   (< 64 MiB uncompressed stop, < 56 MiB warn; < 128 KiB JS code stop; zero `node_modules/` inputs), that
   `worker/generated/` was placed from the current `data/published/`, and worker-first routing coverage. Use `node scripts/compare-api.ts` (`record` / `check`) to diff Worker answers across bundle refactors.

Pages carry no per-run timestamps (`docs/design/static-at-deploy.md`): dataset version and sync timestamps live on the
home page footer and `/api/v3/meta`, so unchanged data produces byte-identical pages.

### How the site is served

`wrangler.jsonc` binds `dist/` as `ASSETS` with `not_found_handling: "none"`, `html_handling: "auto-trailing-slash"`,
and a positive-only 44-pattern `run_worker_first` list matching `WORKER_FIRST` (`src/core/served-pages.ts`):

- **Static file layer (no Worker invocation):** existing files under the six `FILES_FIRST` prefixes (`/entries/*`,
  `/providers/*`, `/models/*`, `/articles/*`, `/benchmarks/*`, `/_astro/*`), including Markdown twins.
- **Worker (`worker/index.ts`, `worker/app.ts`):** serves `/api/v3/*`, `/_catalog/entries`, allowlisted public
  `/data/*` files (licences, `NOTICE.txt`, `/data/benchmarks/working-day*`), `410 Gone` for retired v1 routes,
  `404` for private `/data/v3/*` and eliminated `/api/v2/*` paths, canonical `www`/HTTP → HTTPS redirects, product
  subdomains, Worker-first pages (`/`, `/evidence/`, `/calculator/`, `/docs/*`) with `?format=markdown` and
  `Accept: text/markdown` content negotiation, sitemaps, `/llms.txt`, `/.well-known/api-catalog`, and `404.html`.
- **Caching & headers:** `_headers` sets `X-Content-Type-Options: nosniff` and
  `Content-Signal: search=yes, ai-input=yes, ai-train=yes` everywhere, immutable 1-year caching on `/_astro/*`, and
  `public, max-age=300, stale-while-revalidate=3600` on pages and API responses (`no-store` on errors; `503` with
  `Retry-After: 300` if a snapshot asset is unavailable).

### Hosts, crawlers, agents, and product sites

`wrangler.jsonc` binds five custom domains (`providers.dev`, `www.providers.dev`, `provimux.providers.dev`,
`pi-cache-keeper.providers.dev`, `teamvssolo.providers.dev`) with `workers_dev: false` and `preview_urls: false`.

- **Crawlers & SEO (`src/core/crawl.ts`, `src/core/page-meta.ts`, `src/core/structured-data.ts`):** canonical URLs have
  trailing slashes on providers, models, lists, and docs, and no trailing slash on `/entries/{provider}/{model}`.
  Sitemaps (`/sitemap.xml` index + pages, providers, models, entries, articles, and benchmarks) are generated from the
  built pages. `/calculator/` runs client-side over `/api/v3/entries` and `/api/v3/readings/{provider}` (`src/client/calculator.ts`).
- **Agents & Markdown twins (`src/core/agents.ts`, `src/core/markdown.ts`):** every HTML page has a sibling Markdown
  twin (`index.html.md` or `.md`), linked via `<link rel="alternate" type="text/markdown">` and `Link` headers, with
  `/llms.txt` and `/.well-known/api-catalog` (RFC 9727) pointing to `/api/v3/entries`, `/api/v3/openapi.json`, and
  `/docs/api/`.
- **Product sites:**
  - `https://provimux.providers.dev` (`src/pages/provimux/`, `src/core/provimux-site.ts`; `/provimux/*` and `/support/` on `providers.dev` redirect 301). Preview: `CHOKIDAR_USEPOLLING=1 npx wrangler dev --port <port> --local-upstream provimux.providers.dev`.
  - `https://pi-cache-keeper.providers.dev` (`src/pages/pi-cache-keeper/`, `src/core/pi-cache-keeper-site.ts`; `/pi-cache-keeper/*` redirects 301). Preview: `CHOKIDAR_USEPOLLING=1 npx wrangler dev --port <port> --local-upstream pi-cache-keeper.providers.dev`.
  - `https://teamvssolo.providers.dev` (`src/pages/teamvssolo/`, `src/core/teamvssolo-site.ts`, reading `data/teamvssolo/results.json` when present with strict schema and no-sample guards). Preview: `CHOKIDAR_USEPOLLING=1 npx wrangler dev --port <port> --local-upstream teamvssolo.providers.dev`.

### Deploying

Deploy credentials come only from environment variables (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`):

```sh
npm run build
CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… npm run deploy
```

`npm run deploy` runs `node scripts/no-drafts.ts && wrangler deploy`. For rollback procedures (`npx wrangler deployments list`,
`npx wrangler rollback`), see [`docs/rollback.md`](./docs/rollback.md).

## Contributing

Anyone can propose a correction, a missing provider or model, a measurement, or a request for one, with dated source
evidence. providers.dev takes no payment for listing, correcting, or measuring an entry. See the full guidelines at
[providers.dev/docs/contributing](https://providers.dev/docs/contributing/) (source:
`src/pages/reference-content/docs/contributing.astro`) and the quick summary in [`CONTRIBUTING.md`](./CONTRIBUTING.md).

Author changes as documented in [Authoring](#authoring); `.github/workflows/check.yml` builds and checks pull requests.
Install the commit-message hook once per clone with `ln -sf ../../scripts/commit-msg .git/hooks/commit-msg`. For
inquiries that do not fit an issue, contact [office@providers.dev](mailto:office@providers.dev).

## Licensing

- Code, authored additions, and corrections: MIT, see [`LICENSE`](./LICENSE).
- Imported baseline: models.dev, MIT, Copyright (c) 2025 models.dev ([`LICENSES/models.dev-MIT.txt`](./LICENSES/models.dev-MIT.txt), served at `/data/LICENSE-models.dev.txt` and `/data/NOTICE.txt`).
- Pi's model catalog: Pi (`https://github.com/earendil-works/pi`), MIT, Copyright (c) 2025 Mario Zechner ([`LICENSES/pi-MIT.txt`](./LICENSES/pi-MIT.txt), served at `/data/LICENSE-pi.txt` and `/data/NOTICE.txt`).
- Everything under `providers_dev` (other than `providers_dev.pi`), every added entry, and every field listed in
  `providers_dev.provenance` is authored by providers.dev; the rest comes from models.dev.

providers.dev is not affiliated with or endorsed by models.dev, Pi, or any provider it lists.
