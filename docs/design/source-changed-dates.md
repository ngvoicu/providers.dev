# Per-entry last-changed dates for models.dev, providers.dev and pi.dev

Status: proposed on 2026-12-10, for the chief and the owner to decide (the table below). Written against `upstream/main`
at `a2662b5` (7,110 published entries across 318 providers and 576 canonical models; 11,133 raw `models.dev` models;
1,703 raw `pi.dev` models, 894 matched to published entries) and on top of `intro-fold-evidence-date` at `0303491`
(which gives each introductory-price fold in `data/authored/introductory-prices.yaml` its own authored `date` instead of
the daily `models.dev` import date). Nothing here is built.

This note follows `docs/design/static-at-deploy.md`, `docs/design/clean-api-contract.md`,
`docs/design/dynamic-markdown-twins.md` and `docs/design/worker-bundle-reduction.md`. It settles one deferred point of
`static-at-deploy.md` (decision D6: every `models.dev` value carried the whole-catalog import day, so the day's first
import changed and re-uploaded every entry page).

## Why

Every entry on providers.dev shows up to three source chips with a date — `models.dev`, `providers.dev` and `pi.dev` —
in the Source column of catalog, provider and canonical-model tables, and in the header and Provenance table of the
entry's page. The owner wants each date to mean **the last time that source's data for this entry changed**, on the site
and in `/api/v2/*` alike.

Today two of the three dates are whole-catalog import timestamps, and the third was polluted by one on 21 folded entries
until `0303491`:

- **`models.dev` date** = `meta.upstream.fetched_at.slice(0, 10)` (`src/core/pages.ts:124`, `src/core/render.ts:119`,
  `src/core/resolve.ts:1464`). `models.dev` updates four to seven times a day, mostly aggregator prices (OpenRouter,
  Chutes, Kilo, Hugging Face, Fireworks). On `a2662b5` (`2026-12-10 01:08 UTC`), only 107 published entries changed, yet
  all 7,065 imported entries show `2026-12-10`.
- **`pi.dev` date** = `meta.pi.snapshot.fetched_at.slice(0, 10)` (`src/core/render.ts:83, 128`,
  `scripts/lib/pi-fence.ts:149`). On `a2662b5`, 22 matched entries changed in Pi's catalog, yet all 894 matched entries
  show `2026-12-10` — and `#pi` ("How Pi calls the model", `src/core/render.ts:1357`) prints
  `title="2026-12-10 01:08 UTC"` on all 7,110 entry pages, the 6,216 entries Pi does not list included.
- **`providers.dev` date** = `verified`, the newest date among the entry's own `evidence`, `provenance`, cache
  evaluations and measured limits (`src/core/resolve.ts:1332-1337`). With `0303491` dating introductory-price folds from
  `data/authored/introductory-prices.yaml` (`fold.date`) rather than `input.upstreamDate`, `verified` is already the
  exact last-changed date of providers.dev's own evidence and measurements on every modified or added entry (verified
  across all 288 entries with `origin !== "upstream"`: zero have `verified === null`, and zero remaining `provenance` or
  `evidence` items take `input.upstreamDate`).

Take `google/gemini-3.8-flash` on `2026-12-10`:

| Chip | Live at `a2662b5` | Actual history | After `0303491` + this design |
|---|---|---|---|
| `models.dev` | `2026-12-10` | Last changed in `data/upstream/providers/google.json` after `228c9c3`, on `2026-12-01` (`capabilities.batch` and `cost.multipliers`) | `2026-12-01` |
| `providers.dev` | `2026-12-10` | Introductory-price fold authored in `data/authored/introductory-prices.yaml` on `2026-11-30`; no evaluations or overrides | `2026-11-30` |
| `pi.dev` | `2026-12-10` | Present in the first Pi import (`537d3ff`, `2026-11-20`); 0 changes across all 23 Pi syncs since | `2026-11-20` |

## The design in short

- **`npm run sync` maintains two committed change ledgers**: `data/upstream/changed.json` (~820 KiB, inside
  `data/upstream/`) and `data/pi/changed.json` (~125 KiB, inside `data/pi/` and wholly behind the Pi fence). Each maps
  every `<provider>/<model>` ever seen in that source (plus `<provider>` for provider model lists) to
  `{ changed: "YYYY-MM-DD", sha256: "<16-hex>" }` over the **semantic canonical JSON** of the imported record, swapped
  atomically with `meta.json` and `providers/*.json`.
- **Semantic canonical JSON, not raw bytes and not a published-field subset**: sorting unordered object keys (while
  preserving array order everywhere and `cost` key order in `models.dev`) eliminates 8,934 historical false positives on
  `models.dev` (`26901d2`) and 102 false positives on `pi.dev` (51 as recently as `08d8959` on `2026-12-09`), while
  keeping `sync` decoupled from `resolve.ts` and matching what the entry page's folded JSON prints.
- **One-time offline git backfill (`scripts/backfill-changed.ts`)**: walks all 87 `data/upstream/` commits (since
  `23a8137`, `2026-11-13`) and all 24 `data/pi/` commits (since `537d3ff`, `2026-11-20`) in one `git log --raw` +
  `git cat-file --batch` pass in **12.1 seconds**. All 7,065 published `models.dev` entries changed on or after
  `2026-11-18`; the 454 matched `pi.dev` entries unchanged since the first Pi snapshot carry `2026-11-20`.
- **Removals, re-additions and Pi aliases**: ledgers retain removed keys so a transient drop-and-restore with the same
  canonical hash keeps its prior `changed` date (19 `models.dev` and 5 `pi.dev` cases in history), while a modified
  re-addition takes the re-addition date (45 and 4 cases). `data/pi/changed.json` is keyed by Pi's own
  `<pi_provider>/<pi_model>` (`block.ref`), so editing `data/authored/pi-aliases.yaml` or `pi-providers.yaml` never
  invents a today-dated Pi change.
- **API v2 (`2.1.0` → `2.2.0`)**: `EntrySummary` and `Entry` gain
  `changed: { "models.dev": Day | null, "providers.dev": Day | null, "pi.dev": Day | null }`. `verified` stays active
  with its exact meaning (`=== changed["providers.dev"]`). `Stamp` dates (`limit_notes`, `pricing.stamp`,
  `cache.profiles[*].stamp`) and `?expand=evidence` statements/citations take the entry's own source date. `Reading`
  (`/api/v2/readings/{provider}`) and `/api/v2/examples.json` keep their wire schema unchanged. `SORT_KEYS` gains
  `"changed"` (`max` across non-null `changed` values); `SITE_DEFAULT` and the Source column stay `sort=verified`.
- **True static-at-deploy page stability**: non-home page footers drop the two whole-catalog import lines (keeping the
  link to `/#dataset`), and `#pi` drops the whole-catalog `Fetched YYYY-MM-DD HH:MM UTC` stamp. Across the last 12
  `sync:` commits on `main`, changed HTML pages per sync fall from **99.8 % (8,004 / 8,017 pages, ~330 MiB) on day-first
  syncs and 88.7 % on intra-day Pi syncs** down to **0.8 %–6.4 % (63–510 pages, median 184 pages / 2.3 %)**. Deployed
  file count adds **0 files** (`~9,875 / 20,000`); the Worker bundle grows by **+1.02 MiB** uncompressed (`27.6` →
  `28.6 MiB` of `64 MiB`).

## What the owner must decide

Only two product choices can reasonably go either way. Everything else follows from existing rules in `AGENTS.md` and
`docs/design/static-at-deploy.md`.

| # | Decision | Recommended | The other choice |
|---|---|---|---|
| D1 | **Source column sort key and homepage default order.** `/api/v2/entries` gains `sort=changed` (newest date across `models.dev`, `providers.dev` and `pi.dev`), while the homepage (`SITE_DEFAULT`) and the Source column header keep `sort=verified` (`order=desc`: entries with `providers.dev` measurements or corrections first, newest first). | **Keep `sort=verified` on the table and homepage; add `sort=changed` to the API.** Sorting the homepage by `changed` would fill page 1 of `/` with unverified aggregator price edits (Chutes, Kilo, OpenRouter) on every `models.dev` sync, against the standing rule that big-provider and evaluated models come first, and would churn `/index.html` on every sync. | Switch the Source column button to `data-sort="changed"` while keeping `SITE_DEFAULT = "sort=verified&order=desc"`, or switch both to `changed`. |
| D2 | **Non-home page footers.** Today every non-home page's footer repeats `models.dev imported YYYY-MM-DD` and `Pi's catalog fetched YYYY-MM-DD` (`src/core/pages.ts:320-323`). Leaving those two whole-catalog lines on non-home pages forces all ~8,000 HTML pages and all 128 twin packs to change and re-upload (~380 MiB) on the first sync of every UTC day, defeating static-at-deploy's page-churn goal. | **Keep the two whole-catalog import lines on the home page footer (`/#dataset`) and `/api/v2/meta` only**; non-home footers keep `<a href="/#dataset">Version and publication</a>` while each entry/provider page shows its own per-source dates. | Keep the two whole-catalog dates in every page's footer and accept full 8,000-page re-uploads once per UTC day whenever an import lands. |

---

## 1. How `npm run sync` records per-entry last-changed dates

### 1.1 Committed ledgers inside `data/upstream/` and `data/pi/`

Each imported catalog gets one committed ledger beside its `meta.json` and `providers/` directory:

- `data/upstream/changed.json` — written by `syncUpstream` (`scripts/lib/sync.ts`).
- `data/pi/changed.json` — written by `syncPi` (`scripts/lib/pi-sync.ts`), wholly inside the Pi fence.

Placing the ledgers inside `data/upstream/` and `data/pi/` preserves three existing invariants without editing
`.github/workflows/publish.yml`:

1. **Atomic directory swap.** Both `syncUpstream` (`scripts/lib/sync.ts:244-249`) and `syncPi`
   (`scripts/lib/pi-sync.ts:288-294`) write a fresh `${dir}.tmp-${process.pid}` folder and finish with
   `swapDir(next, dir)`. Writing `changed.json` into `next/` guarantees `meta.json`, `providers/*.json` and
   `changed.json` never part on a failed download, schema refusal or interrupted process.
2. **No commit on a check-only run.** When upstream answers `304 Not Modified` or returns an unchanged body digest,
   `sync` updates only `meta.json`'s `checked_at` and leaves `changed.json` untouched. `publish.yml:119` still gates
   commits on `git status --porcelain data/upstream/providers ... data/pi/providers`, so `checked_at` moves never create
   a commit.
3. **Workflow staging and Pi fence test.** When `providers/` does change, `publish.yml:151-153` runs
   `git add data/upstream data/sources data/sync-status.json` and `if [ -d data/pi ]; then git add data/pi; fi`, staging
   both `changed.json` files automatically while keeping `tests/workflow.test.ts:86-94` ("no path under `data/pi/` but
   in `git status` and `git add`") green.

### 1.2 Ledger schema and update rule

```ts
// src/core/changed.ts — pure schema and canonical digest helper (zero node: imports, safe on both sides of the Pi fence)
import { z } from "zod";

const Day = z.iso.date();
const Hash16 = z.string().regex(/^[0-9a-f]{16}$/);

export const ChangedItem = z.strictObject({
  changed: Day,
  sha256: Hash16,
});

export const ChangedLedger = z.strictObject({
  schema: z.literal(1),
  /** Per source provider id: tracks additions, edits and model removals on that provider's list. */
  providers: z.record(z.string().min(1), ChangedItem),
  /** Per "<provider>/<model>" in the source's own ids: every model ever imported from this source. */
  entries: z.record(z.string().min(1), ChangedItem),
});
export type ChangedLedger = z.infer<typeof ChangedLedger>;
```

Formatting writes one entry per line with keys sorted in plain character order (`a < b ? -1 : 1`), so a typical sync's
`git diff` on `changed.json` touches only the 10 to 200 lines whose hashes moved. Measured sizes on `a2662b5` (all
ever-seen models included): `data/upstream/changed.json` is **~820 KiB** (12,893 entry keys, 338 provider keys);
`data/pi/changed.json` is **~125 KiB** (1,903 entry keys, 45 provider keys). Neither file is placed in `dist/` or in the
Worker bundle.

On `status: "updated"` with import day `day = now.slice(0, 10)`:

1. Read `previousLedger` from `${dir}/changed.json` if valid. If `changed.json` is absent but `previous` (`providers/` +
   `meta.json`) exists on disk, seed `previousLedger` from `previous.catalog` at `previous.meta.fetched_at.slice(0, 10)`
   so an unbootstrapped folder still stamps `day` only on what changed in this sync. If no previous snapshot exists
   (such as `tempDataDir()` in unit tests), start from an empty ledger so every imported item takes `day`.
2. Copy `previousLedger.entries` and `previousLedger.providers` into `nextEntries` and `nextProviders` (deleted keys stay
   recorded; see section 3.1).
3. For each `(providerId, modelId, model)` in the validated incoming catalog:
   - `digest = sha256Hex16(canonicalModel(model))`.
   - `prior = previousLedger.entries[`${providerId}/${modelId}`]`.
   - `nextEntries[ref] = prior && prior.sha256 === digest ? prior : { changed: day, sha256: digest }`.
4. For each `providerId` in the incoming catalog:
   - `providerDigest = sha256Hex16(JSON.stringify(sortedModelIds.map((id) => [id, nextEntries[`${providerId}/${id}`].sha256])))`.
   - `priorProvider = previousLedger.providers[providerId]`.
   - `nextProviders[providerId] = priorProvider && priorProvider.sha256 === providerDigest ? priorProvider : { changed: day, sha256: providerDigest }`.
   (Because `providerDigest` covers the sorted list of model IDs as well as each model's digest, removing a model from a
   provider updates `providers[providerId].changed` even when no surviving model changed.)

### 1.3 What counts as a change: semantic canonical JSON of the imported record

Three definitions of "this entry changed in upstream" were tested across all 87 `data/upstream/` commits and all 24
`data/pi/` commits:

| Candidate | What it hashes | Measured behaviour over git history | Verdict |
|---|---|---|---|
| **A. Semantic canonical JSON of the whole imported model (recommended)** | Every field of the imported model object, with unordered object keys sorted lexicographically, all array orders preserved, and key order inside `models.dev`'s `cost` subtree preserved (`src/core/policies.ts:137-239` emits `pricing.rules` in `cost` key order, as `scripts/lib/sync.ts:123` notes). | Matches `deepEqual` in `sync.ts:153` and `pi-sync.ts:55` 1-for-1. Eliminates all key-order-only false positives (below). Zero coupling to `resolve.ts` or `/api/v2/` code. | **Recommend** |
| B. Raw serialized bytes (`JSON.stringify(model)`) | Exact key order as the upstream HTTP payload emitted it. | Flagged **8,934 unchanged models** in `models.dev` commit `26901d2` (`2026-11-15`, `min_tokens` moved above `targets`) and gave **102 present `pi.dev` models** a false newer date across four commits (`166b07e`, `1a11107`, `010480d`, and **51 models in `08d8959` on `2026-12-09`** when `thinkingLevelMap` keys reordered). | Reject |
| C. Published-fields projection only | Strips upstream keys `/api/v2/` does not project (`knowledge`, `last_updated`, `open_weights`, `experimental` on `models.dev`; `enabled`, `free`, `headers`, `lab`, `providers` on `pi.dev`). | Across 24 Pi commits, excluded keys changed alone **0 times** on any matched entry (12 times on unpaired `radius/*`). On `models.dev`, excluded keys changed alone on 544 / 11,133 raw models — but every entry's HTML page prints the full raw object inside `Show the full entry as published` (`src/core/render.ts:1549`), and every time `providers.dev` starts reading another upstream field (`recommended_api`, `effort`, `batch`), a projection hash changes on a code commit without an upstream edit. | Reject |

Reasons for **A**:

1. **Page parity.** An entry page's `<details>` block prints `model` whole. When `models.dev` edits `experimental` or
   `knowledge`, the entry page's bytes change; with **A**, its `models.dev` date reflects that change.
2. **Boundary and fence cleanliness.** `sync` runs before `resolve` and, for Pi, inside `scripts/lib/pi-fence.ts`
   (`tests/pi-fence-imports.test.ts`). Hashing the imported record requires zero knowledge of overrides, catalog rules
   or v2 projections, and never invalidates committed `changed.json` hashes when `src/core/` code evolves.
3. **Agreement with sync logs.** `sync.ts` and `pi-sync.ts` already report `+A added, -R removed, C changed` using
   `deepEqual`; **A** moves `changed` on the exact `C + A` models that summary counts.

---

## 2. Bootstrap from git history of `data/upstream/` and `data/pi/`

### 2.1 History depth and what the walk found

Walking first-parent history on `main` from the first commit of each source through `a2662b5`:

- **`data/upstream/`**: **87 commits** touching `data/upstream/providers/`, starting at the repository's initial commit
  `23a8137` (`fetched_at: "2026-11-13T09:41:20.164Z"`, `2026-11-13`).
- **`data/pi/`**: **24 commits** touching `data/pi/providers/`, starting at the first Pi snapshot `537d3ff`
  (`fetched_at: "2026-11-20T14:58:45.418Z"`, `2026-11-20`).

At every commit in both series, `meta.json` is present and carries an ISO `fetched_at` timestamp; each commit's date is
`meta.fetched_at.slice(0, 10)`.

Measured distribution of last-changed dates across `a2662b5` after running the canonical-JSON walk:

| Source | Raw models present | Unchanged since first commit | Published / matched entries | Unchanged since first commit | Earliest → newest dates seen on published entries |
|---|---:|---:|---:|---:|---|
| `models.dev` | 11,133 | **0 (0.0 %)** | 7,065 (`origin !== "added"`) | **0 (0.0 %)** | `2026-11-18` (2,090 entries), `2026-11-21` (1,516), `2026-12-08` (655), `2026-11-24` (520), `2026-12-02` (405), `2026-12-01` (331, incl. `google/gemini-3.8-flash`, `anthropic/claude-opus-5-5`, `openai/gpt-6.2-astra`), …, `2026-12-09` (200), `2026-12-10` (107) |
| `pi.dev` | 1,703 | **815 (47.9 %)** | 894 (606 `id`, 288 `alias`) | **454 (50.8 %)** | `2026-11-20` (454 entries), `2026-12-09` (162), `2026-11-25` (42), `2026-12-03` (33), `2026-12-07` (32), `2026-12-02` (29), `2026-11-26` (27), `2026-12-10` (22), … |

Why `models.dev` has zero entries left at `2026-11-13`: on `2026-11-18` (`f2ae3e5`), `models.dev` added
`"recommended_api"` across 10,601 models (following `4d9bcf3` on `2026-11-17`, which updated
`capabilities.tools.updates` on 8,871 models). Every `models.dev` entry in the catalog today therefore has a genuine
post-baseline addition or modification date in git history.

Why `models.dev`'s own `last_updated` field cannot be used as an earlier fallback: `models.dev` does not maintain
`last_updated` on price, capability or limit edits. On `a2662b5`, `google/gemini-3.8-flash` still carries
`"last_updated": "2026-09-02"` (equal to its `release_date`) despite five `models.dev` edits up to `2026-12-01`.

### 2.2 Rule for entries older than the repository's history

For any model already present in a source's earliest committed snapshot (`2026-11-13` for `models.dev`, `2026-11-20` for
`pi.dev`) and unchanged in every subsequent commit:

- Write **that earliest snapshot's `fetched_at` day** (`"2026-11-13"` or `"2026-11-20"`) as `changed` in `changed.json`
  and in `/api/v2/*` — never `null` (which in `/api/v2/*` means the source does not list the entry) and never an
  invented pre-history date (`AGENTS.md`: "Do not invent limits, lifetimes, model mappings or dates").
- Because `537d3ff` was the sole Pi import on `2026-11-20` (the second Pi import was `8dd5f6e` on `2026-11-24`) and
  zero `models.dev` entries remain at `2026-11-13`, `changed["pi.dev"] === "2026-11-20"` identifies the exact 454
  pre-history Pi entries without an extra wire boolean. OpenAPI, Methodology and the Pi chip's hover text on
  `2026-11-20` state that `2026-11-20` is providers.dev's first Pi import (section 5.1).

### 2.3 Backfill script and cost

`scripts/backfill-changed.ts` runs offline against the local git object database using a single
`git log --reverse --first-parent -m --raw --no-abbrev --no-renames --format="COMMIT %H %aI"` invocation per source
followed by one streamed `git cat-file --batch` process (zero per-commit `git show` subprocesses and zero working-tree
checkouts):

- **`models.dev` (87 commits)**: **11.5 s**
- **`pi.dev` (24 commits)**: **0.6 s**
- **Total wall time**: **12.1 s**, peak RSS < 250 MB, deterministic and idempotent.

The script supports `--write` (used once in Worker Task 1 to commit `data/upstream/changed.json` and
`data/pi/changed.json`) and `--check` (verifies that every present model's `sha256` in `changed.json` equals the live
file in `data/upstream/providers/` or `data/pi/providers/`, and that `changed <= meta.fetched_at.slice(0, 10)`).
`Publish` and `npm run build` never run the git walk; `npm run sync` updates the two files incrementally in **< 60 ms**.

---

## 3. Removals, re-additions, renamed IDs and Pi aliases

### 3.1 Entries removed and later re-added

Across the repository's history, **64 `models.dev` models** (40 currently published) and **9 `pi.dev` models** were
removed in one sync and re-added in a later sync:

- **19 `models.dev` and 5 `pi.dev` models** returned with **identical canonical JSON** (transient upstream delistings,
  such as `cloudflare-ai-gateway/deepseek-ai/deepseek-v4.1-flash-1017`, added `2026-11-16`, edited `2026-11-18`,
  briefly absent, then restored byte-for-byte).
- **45 `models.dev` and 4 `pi.dev` models** returned with **changed canonical JSON** (for example
  `ambient/ambient/small` and `chutes/coder3101/gemma-4-31B-it-heretic-TEE`).

**Rule:** `changed.json` never deletes keys from `entries` or `providers` when an item disappears from `providers/*.json`.

- While absent from `providers/*.json`, the entry is not in the loaded catalog, so `resolve()` and `piPart()` ignore its
  ledger row. Retaining the 1,760 historical `models.dev` keys and 200 historical `pi.dev` keys costs ~125 KiB in git
  and 0 bytes in `dist/` or the Worker.
- If the entry re-appears with **the same `sha256`**, its prior `changed` date is **preserved** — a transient upstream
  flap did not change the source's data for the entry.
- If the entry re-appears with **a different `sha256`**, `changed` updates to the re-addition sync's `fetched_at` day.

### 3.2 Renamed provider or model IDs

Neither `models.dev` nor `pi.dev` assigns an immutable internal UUID separate from `<provider>/<model>`, and
`AGENTS.md` forbids heuristic similarity matching at build time. When an upstream catalog renames a provider ID or a
model ID:

- The new `<provider>/<model>` has no prior row in `changed.json` and gets `changed = fetched_at.slice(0, 10)` — the
  day that identifier first existed in that source.
- The retired identifier stays inert in `changed.json` (protecting its date if upstream reverts the rename).
- No rename inference by `name` or `canonical_id` is attempted: aggregators routinely host several distinct SKUs sharing
  one `name` and `canonical_id` (`:free`, `:thinking`, `@eu`, `-spot`).

### 3.3 Pi aliases (`data/authored/pi-aliases.yaml`, `data/authored/pi-providers.yaml`, `pi.match === "alias"`)

On `a2662b5`, **288 of the 894** published entries with a Pi block match via `match === "alias"` (provider pairings such
as `fireworks` → `fireworks-ai`, `together` → `togetherai`, `vercel-ai-gateway` → `vercel`, `kimi-coding` →
`kimi-code-plan-cn`, plus model aliases and `pi-providers.yaml` pairings).

**Rule:** `data/pi/changed.json` is keyed by **Pi's own `<pi_provider>/<pi_model>`** — the exact string `PiBlock.ref`
already carries (`src/core/pi.ts:114`).

1. `syncPi` (`scripts/lib/pi-sync.ts`) updates `data/pi/changed.json` purely from `data/pi/providers/*.json`, without
   reading `data/authored/pi-aliases.yaml` or `data/authored/pi-providers.yaml` across the fence.
2. At build time, inside `piOfBuild` (`scripts/lib/pi-fence.ts`), `piPart()` resolves aliases and conflict winners
   (`src/core/pi.ts:550-566`) and emits `{ ref, block }` where `ref` is the `providers.dev` entry ref (e.g.
   `vercel/anthropic/claude-opus-5.5`) and `block.ref` is Pi's winning ref
   (`vercel-ai-gateway/anthropic/claude-opus-5.5`). `piOfBuild` looks up `piChanged.entries[block.ref]?.changed`.
3. **Consequence:** Adding, editing or retargeting an alias in `data/authored/pi-aliases.yaml` or `pi-providers.yaml`
   immediately gives the paired `providers.dev` entry **Pi's true historical `changed` date for `block.ref`** (e.g.
   `2026-11-20` or `2026-12-09`), never the day our YAML file was edited.

---

## 4. API v2 contract (`2.1.0` → `2.2.0`)

### 4.1 Wire schema (`src/core/v2/contract.ts`)

Add one closed component `SourceDates` and attach it as `changed` on both `EntrySummary` (`/api/v2/entries`,
`/api/v2/providers/{provider}`) and `Entry` (`/api/v2/entries/{provider}/{model}`):

```ts
export const SourceDates = O({
  "models.dev": Day.nullable(),
  "providers.dev": Day.nullable(),
  "pi.dev": Day.nullable(),
}).describe(
  "Since 2.2.0. Per-source last-changed dates (YYYY-MM-DD in UTC) for this entry. " +
  "Each key is null when that source does not list or contribute to the entry: " +
  "models.dev is null when origin is added; providers.dev equals verified (newest providers.dev evidence, correction or evaluation, null when origin is upstream); " +
  "pi.dev is null when Pi's catalog has no matched model for this entry (or Pi data is absent). " +
  "Recorded from 2026-11-13 for models.dev and 2026-11-20 for pi.dev (each source's first snapshot in providers.dev)."
);
```

On `EntrySummary` and `Entry`:

```ts
export const EntrySummary = O({
  ...Identity, family: Str, status: Str, origin: z.enum(["upstream", "modified", "added"]),
  limits: Limits, cache: Badge, recommended_api: Str,
  price: O({ input: Money, output: Money, basis: Basis, conditional: z.boolean() }),
  evaluation_count: N, verified: Day.nullable(), changed: SourceDates, ...Flags,
});

export const Entry = Model.extend({
  description: Str, status: Str, origin: EntrySummary.shape.origin,
  verified: Day.nullable(), changed: SourceDates, evaluation_count: N,
  evidence: Evidence.optional(), evaluations: Evaluations.optional(),
});
```

Invariants held by tests across every entry:

- Fixed keys (`"models.dev"`, `"providers.dev"`, `"pi.dev"`), matching `Source` enum literals and `AGENTS.md` ("One
  structure": never an optional or omitted key; `null` when absent).
- `(changed["models.dev"] !== null) === (origin !== "added")`.
- `changed["providers.dev"] === verified`, and `(changed["providers.dev"] !== null) === (origin !== "upstream")`.
- `changed["pi.dev"] !== null` iff the entry carries a matched Pi block in the current publication.

### 4.2 Per-entry dates on `Stamp`, `Evidence`, `Listing` and `Reading`

Every place in `resolve.ts`, `pi-fence.ts` and `listings.ts` that previously stamped an entry's or provider list's
fields with whole-catalog `upstream.meta.fetched_at` or `pi.snapshot.fetched_at` switches to the per-entry or
per-provider changed date:

| Field / record | Today | After |
|---|---|---|
| `limit_notes.{input_window,max_output}.date` (`Entry`, `Reading`) | Whole-catalog `fetched_at` day when `source` is `models.dev` or `pi.dev`; `listing.listed_at` when `source` is `listing` | `changed["models.dev"]`, `changed["pi.dev"]`, or per-provider `listing.listed_at` |
| `pricing.stamp.date` (`Entry`, `Reading`) | Whole-catalog `fetched_at` day when `source` is `models.dev` or `pi.dev` | On direct pricing: `changed[source]`; on subscription `billing: reference`: `upstreamChanged.entries[pricedRef].changed` of the referenced API entry |
| `cache.profiles[id].stamp.date` (`Entry`, `Reading`) | Whole-catalog `fetched_at` day when `source` is `models.dev` or `pi.dev` | `changed["models.dev"]` or `changed["pi.dev"]` |
| `?expand=evidence` (`evidence.sources`, `evidence.statements`, `evidence.raw_prices`) | Whole-catalog `fetched_at` day on `models.dev` and `pi.dev` statements/citations | Entry's `changed["models.dev"]` (or `pricedRef`'s for referenced price citations) and `changed["pi.dev"]` |
| `ProviderReadings.listing.listed_at` (`/api/v2/readings/{provider}`) | Whole-catalog `fetched_at` day whenever `basis` is `models.dev` or `pi.dev` | `upstreamChanged.providers[provider].changed` or `piChanged.providers[piProvider].changed` |

`entryReading` (`src/core/v2/readings.ts:26`) destructures `changed: _changed` alongside `origin` and `verified`, so
**`Reading` (`/api/v2/readings/{provider}`) and `/api/v2/examples.json` (the pinned 346-case client conformance oracle)
do not change wire shape**, requiring zero coordinated release in `provimux`, `pi-provimux`, `pi-cache-keeper` or
`groundtruth`.

### 4.3 Backward compatibility of `verified`

- **Keep `verified: Day.nullable()` active (not deprecated)** on `EntrySummary` and `Entry`, with its exact meaning:
  newest date of providers.dev's own evidence, corrections or evaluations (`null` when `origin === "upstream"`), always
  equal to `changed["providers.dev"]`.
- **Why not repurpose `verified` to mean `max(changed)`:** "verified" means checked or measured by providers.dev;
  stamping `verified: "2026-12-10"` on an unverified aggregator price import from `models.dev` would falsify the field
  name and break `?sort=verified`.
- **Why not mark `verified` `deprecated: true` in OpenAPI 2.2.0:** `sort=verified` remains an active query parameter and
  `SITE_DEFAULT`; `deprecated: true` on the summary property would emit spurious client-generator warnings while 2.x is
  current. OpenAPI documents `verified` as equal to `changed["providers.dev"]`.

### 4.4 Sort keys (`src/core/query.ts`, `src/core/prepared-query.ts`) and OpenAPI (`src/core/v2/openapi.ts`)

- **`SORT_KEYS`** grows from 12 to 13 values by adding `"changed"`:
  `sortValue(entry, "changed")` returns the lexicographically greatest non-null date in
  `[entry.changed["models.dev"], entry.changed["providers.dev"], entry.changed["pi.dev"]]` (`null` last, ties broken by
  `provider` then `model`, precomputed once at isolate startup in `prepare()` at a memory cost of two `Int32Array(7110)`
  arrays = 55.5 KiB).
- **`SITE_DEFAULT` and the Source column button** keep `sort=verified&order=desc` (decision D1). `src/client/explorer.ts`
  adds `"changed"` to `firstOrder` (`"desc"`) so `?sort=changed` URLs toggle newest-first.
- **Version and OpenAPI budget:** `API_VERSION` in `src/core/v2/routes.ts` steps from `"2.1.0"` to `"2.2.0"`, and
  `node scripts/api-v2-structure.ts` updates `structure/api-v2.json` in the same commit. `SourceDates` is registered in
  `COMPONENTS` (`src/core/v2/openapi.ts:17-26`), and `entryParamDescriptions.sort` documents `changed` and `verified`.
  Compact `openapi.json` is currently **115,991 bytes** against `OPENAPI_BUDGET = 200,000` (84,009 bytes free); adding
  `SourceDates` and updated descriptions adds ~1,100 bytes (**~117.1 KiB / 200 KiB**).

### 4.5 Markdown twins

`pageMarkdown` (`src/core/pages.ts:299-312`) derives every twin directly from the rendered page's `<main>` and
`<footer>` via `htmlToMarkdown` (`AGENTS.md`: "never a second renderer of the data"). With `sourcesHtml`, `piSection`,
`detail-view.ts` and `datasetLines` updated once in HTML, all 7,984 packed twins and 11 loose twins match their HTML
pages automatically (`tests/agents.test.ts`), and unchanged entries retain identical 32-hex twin ETags inside the 128
`.pack` files (`scripts/lib/build-pages.ts:255`).

---

## 5. Site chips, tooltips, staleness and whole-catalog import times

### 5.1 The three source chips (`sourcesHtml`, `src/core/render.ts:115-133`)

`Summary` (`src/core/entries.ts`) and `CatalogRow` (`src/core/catalog-row.ts`, growing from 16 to 17 fields) carry
`changed: { "models.dev": string | null; "providers.dev": string | null; "pi.dev": string | null }`. `sourcesHtml` reads
`entry.changed` directly and no longer takes `options.imported` or `options.pi` (`data-pi` leaves `<table id="entries">`
in `src/core/catalog-view.ts:74`, and `src/client/explorer.ts:34, 151` stops passing catalog-wide dates into `rowHtml`):

| Chip | Shown when | Date shown | Date element class & hover `title` |
|---|---|---|---|
| `models.dev` | `entry.origin !== "added"` | `entry.changed["models.dev"]` | `class="muted date"` · `title="Last changed in models.dev on this date."` (if `"2026-11-13"`: `"Unchanged in models.dev since 2026-11-13 (first import)."`) |
| `providers.dev` | `entry.origin !== "upstream"` | `entry.changed["providers.dev"]` (`=== entry.verified`) | Within `stale_after_days`: `class="muted date"` · `title="Date of the newest providers.dev evidence."` Older than `stale_after_days`: `class="stale"` (`YYYY-MM-DD · stale`) · `title="The newest providers.dev evidence for this entry is from YYYY-MM-DD, more than 90 days ago."` |
| `pi.dev` | `entry.pi !== null` | `entry.changed["pi.dev"]` | `class="muted date"` · for dates after `"2026-11-20"`: `title="Last changed in Pi's catalog on this date."`; for `"2026-11-20"`: `title="Unchanged in Pi's catalog since 2026-11-20 (first import)."` |

### 5.2 Other page surfaces (`#pi` section, provider pages, warnings)

- **Entry page `#pi` ("How Pi calls the model", `piSection` in `src/core/render.ts:1354-1366`):**
  - When `block !== null`: replace `Fetched <meta.pi.snapshot.fetched_at> (title="YYYY-MM-DD HH:MM UTC") from pi.dev/api/models`
    with `Last changed <span class="date" title="…">${entry.changed["pi.dev"]}</span> in <a href="…">pi.dev/api/models</a>`
    (using the same hover sentence as the `pi.dev` chip).
  - When `block === null` and `meta?.snapshot !== null`: render
    `<p class="muted">Pi's model catalog (<a href="…">pi.dev/api/models</a>) does not list this entry.</p>` — omitting
    the whole-catalog `Fetched …` timestamp that previously dirtied all 6,216 non-Pi entry pages on every Pi sync.
- **Provider pages (`/providers/{id}/`, `src/core/detail-view.ts`):**
  - `listsFact` ("Model lists" in the provider header) already reads `listing.lists[source].listed_at`, which now holds
    `upstreamChanged.providers[id].changed` for `models.dev` and `piChanged.providers[piProvider].changed` for `pi.dev`.
    Update `LIST_DATE_WORD["models.dev"]` to `"models.dev's list of this provider last changed on this date."` and
    `LIST_DATE_WORD["pi.dev"]` to `"Pi's catalog of this provider last changed on this date."`.
  - Folded listing-only rows (`moreModels` → `listedRow`, `detail-view.ts:170-188`): internal `ListingModel` carries
    `changed: { "models.dev": string | null; "pi.dev": string | null }` (ignored by `v2`'s `Offer`, which uses an
    explicit `ListingModelSchema.pick({...})` at `src/core/v2/contract.ts:131`), so each listing-only model row prints
    its own per-model changed date beside `models.dev` and `pi.dev`.
- **Disagreement warning popovers (`src/core/safe-view.ts`):** already print `item.date` from `safe.<quantity>.sources`,
  which now carries each entry's per-source changed date automatically.

### 5.3 Stale rule: stays on `providers.dev`, `measured`, `provider-docs` and `listed` only

`STALE_AFTER_DAYS` (90) **never marks `models.dev` or `pi.dev` dates stale**, in chips (`sourcesHtml`), warning popovers
(`safe-view.ts:113`) or provider model lists (`detail-view.ts:45`):

1. `models.dev` and `pi.dev` are re-checked automatically five times a day (`checked_at` in `/api/v2/meta`). A
   120-day-old `models.dev` date means the entry was checked today and confirmed **unchanged** upstream, whereas a
   120-day-old evaluation, override or documentation read has genuinely not been re-verified for 120 days
   (`src/pages/reference-content/docs/methodology.astro:601-615`).
2. Marking stable upstream models stale at 90 days would paint false `.stale` warnings across the majority of the
   7,110-entry catalog by February 2027, drowning out real stale measurements and re-introducing 90-day rollover churn
   on untouched upstream pages.

### 5.4 Where whole-catalog import and check times appear

| Surface | Whole-catalog `fetched_at` / `checked_at` | Why |
|---|---|---|
| Home page (`/`) header & footer (`/#dataset`, `datasetLines(meta, true)`) | **Kept in full**: dataset version, `Published YYYY-MM-DD HH:MM UTC`, `models.dev imported YYYY-MM-DD (<commit7>)` (plus `, last checked YYYY-MM-DD` when checked on a later day than fetched), `Pi's catalog fetched YYYY-MM-DD[, last checked YYYY-MM-DD]`, and any failed-import warning | One file (`/index.html` + `/index.html.md`), rebuilt anyway whenever `generated_at` or `dataset_version` moves |
| Non-home page footers (`datasetLines(meta, false)`, decision D2) | **Removed**: footer Dataset column renders `<li><a href="/#dataset">Version and publication</a></li>` only | Prevents UTC-day rollover of `fetched_at` from invalidating ~8,000 unchanged HTML pages and 128 twin packs |
| `GET /api/v2/meta` and `X-Upstream-Fetched-At` / `X-Dataset-*` headers | **Kept unchanged** | Machine-readable sync health, deploy gate input and provenance |
| `/data/NOTICE.txt` and `/llms.txt` | **Kept unchanged** | Dynamic Worker responses, 0 static page churn |

---

## 6. Effect on the deploy gate, page churn, file count, Worker bundle and build time

### 6.1 Deploy gate (`scripts/lib/deploy-gate.ts`)

**No change to `deployDecision` is needed:**

- On a scheduled run where every source is `unchanged` (`304` or identical body `sha256`), `changed.json` is not
  rewritten, `publish.yml` commits nothing (`committed: false`), `dataset_version` is identical, and `deployDecision`
  skips the deploy on the same UTC day and deploys once on the first run of a new UTC day (`builtOn < input.today`) so
  90-day stale marks advance. On that midnight stale-mark deploy, only `/index.html`, `/index.html.md` and the 0 to few
  pages whose own `providers.dev` / `provider-docs` / `listed` evidence crossed 90 days change content hash.
- On a scheduled run that imports new `models.dev` or `pi.dev` data, `publish.yml` commits `providers/` and
  `changed.json` together (`committed: true`), and `deployDecision` deploys as today.

### 6.2 Quantified page, twin-pack and v2-shard churn per deploy

Wrangler's static-assets uploader is content-addressed: it hashes every file in `dist/` and uploads only content hashes
Cloudflare does not already hold (`docs/design/static-at-deploy.md`, section 5; `tests/build-pages.test.ts:190-196`).

Today (`a2662b5`, 8,017 HTML files = 7,110 entries + 318 providers + 576 canonical models + 13 fixed/benchmark pages):

- **First sync of any UTC day (`[NEW DAY]` below)**: **8,004 / 8,017 HTML pages (99.8 %, ~330 MiB)**, **128 / 128 twin
  packs (48.3 MiB)** and **~1,180 `/data/v2/` JSON files** change bytes because every upstream entry, provider list and
  non-home footer carries `fetched_at.slice(0, 10)`.
- **Any intra-day Pi sync** (e.g. `b617dfd` on `2026-12-09 11:19 UTC`): **7,111 / 8,017 HTML pages (88.7 %, ~305 MiB)**
  and **128 / 128 twin packs** change bytes because `piSection` writes `UTC(meta.pi.snapshot.fetched_at)` into every
  entry page's HTML.

Measured over the **last 12 `sync:` commits on `main`** (`2026-12-07` to `2026-12-10`) with this design (including
subscription entries whose referenced API entry changed):

| Commit | Time (UTC) | Sync summary | Changed HTML pages (of 8,017) | Changed twin packs (of 128) | Changed entry shards (of 421) |
|---|---|---|---:|---:|---:|
| `010480d` | `2026-12-07 15:44` | `models.dev b6a3629, pi f515636` | **188 (2.3 %)** | 96 | 27 (6.4 %) |
| `21adc8f` | `2026-12-08 00:11` `[NEW DAY]` | `models.dev 02e3d24` | **409 (5.1 %)** | 124 | 54 (12.8 %) |
| `2866f97` | `2026-12-08 05:23` | `models.dev 32dc081` | **116 (1.4 %)** | 72 | 33 (7.8 %) |
| `db5d830` | `2026-12-08 08:02` | `models.dev 6036760` | **510 (6.4 %)** | 124 | 55 (13.1 %) |
| `1d71b46` | `2026-12-08 10:59` | `models.dev 4ff3efe, pi 0026ba1` | **63 (0.8 %)** | 51 | 16 (3.8 %) |
| `3bd6827` | `2026-12-08 15:48` | `models.dev abc31af, pi c720c80` | **93 (1.2 %)** | 67 | 27 (6.4 %) |
| `6130ee5` | `2026-12-08 20:34` | `models.dev 84e5114, measurements 829b1e5` | **283 (3.5 %)** | 117 | 59 (14.0 %) |
| `5d309df` | `2026-12-09 02:06` `[NEW DAY]` | `models.dev 3c7ba31, measurements 72f4a5d` | **83 (1.0 %)** | 58 | 23 (5.5 %) |
| `18f5c24` | `2026-12-09 07:23` | `models.dev 07f5eb4` | **299 (3.7 %)** | 113 | 52 (12.4 %) |
| `b617dfd` | `2026-12-09 11:19` | `pi 3eaeb68` | **72 (0.9 %)** | 54 | 17 (4.0 %) |
| `08d8959` | `2026-12-09 18:06` | `models.dev 376b710, pi d342176` | **302 (3.8 %)** | 111 | 55 (13.1 %) |
| `a2662b5` | `2026-12-10 01:15` `[NEW DAY]` | `models.dev dda9fb0, pi 49dfa2d` | **180 (2.2 %)** | 97 | 50 (11.9 %) |

HTML page churn drops by **93.6 % to 99.2 %** on cross-day and Pi syncs (median **184 / 8,017 HTML pages = 2.3 %**,
cutting Wrangler's per-deploy HTML upload from ~330 MiB to **~3–22 MiB**).

### 6.3 File count, Worker bundle and build time

| Budget | Before (`a2662b5`) | Change | After | Gate (`scripts/lib/count-files.ts`) |
|---|---|---|---|---|
| Deployed static files in `dist/` | `~9,875` | **+0 files** (`changed.json` stays in `data/`) | `~9,875` | Warn `18,000`, stop `19,500` (`20,000` Free limit) |
| Worker bundle, uncompressed (`index.txt` + `summaries.bin`) | `~27.6 MiB` | **+1.02 MiB** (`~75 B × 7,110` in `index.txt` + `~75 B × 7,110` in `summaries.bin`, +146 B/entry slope) | `~28.6 MiB` (44.7 %) | Warn `56 MiB`, stop `64 MiB` |
| Worker bundle, single-stream gzip | `~980 KiB` | **+~35 KiB** (dates repeat heavily) | `~1,015 KiB` | Soft warn `1,536 KiB` |
| Bundled Worker JS (`index.js`) | `~62 KiB` | **+~0.3 KiB** (`sort=changed` in `prepared-query.ts`) | `~62.3 KiB` | Warn `96 KiB`, stop `128 KiB` |
| Compact `/api/v2/openapi.json` | `115,991 B` | **+~1,100 B** (`SourceDates` + descriptions) | `~117.1 KiB` | Stop `200,000 B` |
| `npm run sync` / `npm run build` time | — | **+~55 ms** in `sync`; **+~40 ms** in `npm run data`; faster `wrangler deploy` upload | Net faster `Publish` | `timeout-minutes: 30` |

---

## 7. Test plan and worker task split

### 7.1 Vitest test plan

1. **Canonical hashing & ledger transitions (`tests/changed-ledger.test.ts`, `tests/sync.test.ts`, `tests/sync-pi.test.ts`):**
   - `304` and identical-`sha256` responses leave `changed.json` byte-for-byte untouched.
   - Reordering unordered object keys (such as `thinkingLevelMap` in Pi or `capabilities.cache.explicit` in `models.dev`)
     keeps the same `sha256` and does **not** advance `changed`; reordering `models.dev`'s `cost` keys or any array
     **does** advance `changed`.
   - Editing one model advances only that model's and its provider's `changed` date; sibling models and other providers
     keep their prior dates.
   - Removing a model retains its `entries[ref]` row in `changed.json` while advancing `providers[providerId].changed`;
     re-adding it identically restores it with its prior `changed` date; re-adding it with modified content stamps the
     re-addition date.
   - Backfill `--check` invariant: every model currently in `data/upstream/providers/*.json` and
     `data/pi/providers/*.json` has an entry in `changed.json` with matching `sha256` and
     `changed <= meta.fetched_at.slice(0, 10)`.
2. **Resolution, Pi fence & API v2 contract (`tests/resolve.test.ts`, `tests/pi-fence.test.ts`, `tests/listings.test.ts`,
   `tests/v2-catalog.test.ts`, `tests/prepared-query.test.ts`, `tests/api-v2-structure.test.ts`,
   `tests/catalog-row.test.ts`):**
   - An entry whose `models.dev` date is `2026-12-01`, `providers.dev` fold/override date is `2026-11-30`, and `pi.dev`
     date is `2026-11-20` publishes `changed: { "models.dev": "2026-12-01", "providers.dev": "2026-11-30", "pi.dev": "2026-11-20" }`
     and `verified: "2026-11-30"`, even when `meta.upstream.fetched_at` and `meta.pi.snapshot.fetched_at` are
     `2026-12-10`.
   - Subscription entry with `billing: reference`: its own `changed["models.dev"]` is its own models.dev record's date
     (or `null` if `added`), while its referenced `pricing.stamp.date` and `?expand=evidence` price citation take the
     referenced API entry's `changed["models.dev"]`.
   - Pi alias (`match === "alias"`): adding or editing a pairing in `pi-aliases.yaml` gives the entry Pi's `changed`
     date for `block.ref`, not `snapshot.fetched_at`.
   - `tests/pi-fence-imports.test.ts` and `tests/workflow.test.ts` pass with zero exceptions added.
   - `sort=changed` (`asc` and `desc`) matches `runQuery` and `runPrepared` across all entries; `SITE_DEFAULT` stays
     `sort=verified&order=desc`.
   - `structure/api-v2.json` matches `v2Structure(openapi())` at version `2.2.0`; `/api/v2/readings/{provider}` and
     `/api/v2/examples.json` validate with zero schema change.
3. **Site rendering, staleness & cross-day static-at-deploy churn (`tests/render.test.ts`, `tests/pages.test.ts`,
   `tests/agents.test.ts`, `tests/build-pages.test.ts`):**
   - Three chips render their distinct per-source dates and tooltips; a 120-day-old `models.dev` or `pi.dev` date is
     **never** marked `.stale`, while a 91-day-old `providers.dev` date **is** marked `.stale`.
   - `#pi` on an entry Pi lists prints `Last changed <entry.changed["pi.dev"]>` with no `HH:MM UTC` snapshot timestamp;
     `#pi` on an entry Pi does not list prints no `Fetched …` line.
   - Home page footer shows both whole-catalog import lines, `last checked`, and failed-import warnings; non-home page
     footers contain `<a href="/#dataset">Version and publication</a>` and neither whole-catalog date.
   - Cross-day sync churn test in `tests/build-pages.test.ts`: build a multi-provider fixture on `2026-11-22`, run a
     sync on `2026-11-23` that modifies **one** model, rebuild on `2026-11-23`, and assert that **only** `/index.html`,
     `/index.html.md`, that one entry's page, its provider's page, its canonical model's page (and their twin packs)
     changed bytes — every untouched entry, provider and model page is byte-for-byte identical across the UTC day
     boundary.

### 7.2 Ordered worker tasks

Prerequisite: merge `intro-fold-evidence-date` (`0303491`) to `main` first (or base Task 1 on top of it) so every
introductory-price fold already carries its authored `fold.date`. Each task below leaves `npm run build && npm run check`
green and is deployable on its own.

| Order | Worker task | Files touched | Acceptance check |
|---:|---|---|---|
| **1** | **Sync ledgers and one-time git-history backfill** | `src/core/changed.ts` (new), `scripts/lib/sync.ts`, `scripts/lib/pi-sync.ts`, `scripts/backfill-changed.ts` (new), `data/upstream/changed.json` (new, generated), `data/pi/changed.json` (new, generated), `tests/changed-ledger.test.ts` (new), `tests/sync.test.ts`, `tests/sync-pi.test.ts` | `node scripts/backfill-changed.ts --check` exits 0 (`google/gemini-3.8-flash` = `2026-12-01` in `data/upstream/changed.json`, `2026-11-20` in `data/pi/changed.json`); `tests/pi-fence-imports.test.ts`, `tests/workflow.test.ts`, `tests/sync.test.ts` and `tests/sync-pi.test.ts` pass; `npm run check` passes. |
| **2** | **Resolution, Pi fence, listings and API v2 (`2.2.0`)** | `scripts/lib/publish.ts`, `scripts/lib/pi-fence.ts`, `src/core/schema.ts`, `src/core/contract.ts`, `src/core/resolve.ts`, `src/core/entries.ts`, `src/core/catalog-row.ts`, `src/core/listings.ts`, `src/core/query.ts`, `src/core/prepared-query.ts`, `src/core/v2/contract.ts`, `src/core/v2/entries.ts`, `src/core/v2/readings.ts`, `src/core/v2/routes.ts`, `src/core/v2/openapi.ts`, `structure/api-v2.json`, `structure/api-v1.json`, `tests/helpers.ts`, `tests/catalog-row.test.ts`, `tests/resolve.test.ts`, `tests/pi-fence.test.ts`, `tests/listings.test.ts`, `tests/prepared-query.test.ts`, `tests/v2-catalog.test.ts`, `tests/api-v2-structure.test.ts` | `npm run data && npm run check` passes; `/api/v2/openapi.json` is `2.2.0` and `< 200,000` B; every entry in `data/published/v2/` satisfies `changed["providers.dev"] === verified`, `(changed["models.dev"] !== null) === (origin !== "added")`, and `Stamp`/evidence dates match `changed`; `/api/v2/readings/{provider}` and `/api/v2/examples.json` pass unchanged; `count-files` Worker bundle `< 30 MiB`. |
| **3** | **Site chips, `#pi` section, non-home footers, cross-day churn gate and docs** | `src/core/render.ts`, `src/core/detail-view.ts`, `src/core/pages.ts`, `src/core/catalog-view.ts`, `src/client/explorer.ts`, `src/core/v2/api-guide.ts`, `src/pages/reference-content/docs/methodology.astro`, `README.md`, `AGENTS.md`, `tests/render.test.ts`, `tests/pages.test.ts`, `tests/build-pages.test.ts` | `npm run build && npm run check` passes; static file count unchanged (`< 18,000`); HTML and markdown twins match across the full build (`tests/agents.test.ts`); cross-day single-entry sync test in `tests/build-pages.test.ts` proves zero byte churn on untouched entry, provider and model pages; `/entries/google/gemini-3.8-flash` renders `models.dev 2026-12-01`, `providers.dev 2026-11-30`, `pi.dev 2026-11-20`. |
