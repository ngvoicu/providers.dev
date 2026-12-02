# The clean shape: one reader, three clients

Status: proposed on 2026-12-02, for the chief to decide ("What the chief has to decide", below). Nothing here is
built. Written against the site's `main` at `fe76ca6` (API 1.22.0), pi-cache-keeper `05fedd8` (0.12.0), pi-provimux
`main` at `f1ccb21` (its uncommitted work was not read) and Provimux's GitHub `main` at `bbf2d9ee5`.

It follows `clients-read-as-is.md`, which decided what a client reads. This note decides where the reading code
lives, what each repository deletes, how pi-cache-keeper is cut into modules, how the tests are shared, and the order
of the work. Like that note, it is at the path its brief named.

**A1, A2 and A3 are replaced** by [`api-answers-first.md`](api-answers-first.md) (built in API 1.25.0 and 1.25.1): there is no package. The
rules that need nothing of a request are the build's, in the readings (`/api/v1/readings/{provider}`); a client
keeps the guide's five steps; the worked examples are the site's file, version 2, every client's test.
`packages/reading/` and its publish workflow are gone, and `providers-dev-reading` was never published. The rest of
this note stands where that note's section 7 says so.

## Why

The owner's rule (2026-12-02): clean code, removing dead code, tests, and a clean, good architecture are our core. No
frozen old format. Nothing on his machine overrides providers.dev's values.

"Clients read providers.dev as is" was built in one day, and it left four things that do not fit that rule:

- the reading rules exist four times: the reference reader, a copy in each Pi extension, and a partial one in Go;
- contract 1 is still served and still checked;
- pi-cache-keeper's `index.ts` is 3,661 lines, 3,200 of them one function;
- pi-cache-keeper shares four fields of Pi's `models.json` with the user, and keeps a record of who wrote what.

## Decisions

| # | Question | Decision |
|---|---|---|
| A1 | Where the reading rules live | **Replaced by [`api-answers-first.md`](api-answers-first.md): the build makes the readings, a client keeps the five steps, no package.** Was: one npm package, `providers-dev-reading`, in the site repository (`packages/reading/`), with a version of its own. The site, the check and both Pi extensions import it. No client holds a copy. |
| A2 | What the package holds | **Replaced by [`api-answers-first.md`](api-answers-first.md): what 1.1.0 and 1.2.0 were to hold is fields of a reading and one `GET` per provider.** Was: the reference reader as it is (1.0.0, a move). Then the reading both extensions do beside it today, each with worked examples (1.1.0). Then the four reads of the API with a `fetch` passed in (1.2.0). |
| A3 | The worked examples | **Replaced by [`api-answers-first.md`](api-answers-first.md): the site's `/reading-examples.json`, version 2, is every client's test.** Was: they move into the package and are its test suite. The site publishes the same file at the same address from there. Neither extension keeps a copy. |
| A4 | Provimux | No Go port of the whole reader. Provimux keeps one Go file that reads only what it needs, and the worked examples become its test too, from a file pinned to a reader version. |
| A5 | Contract 1 | Removed in pmx.4 with everything that exists for it, in all four repositories. This replaces D8 of `clients-read-as-is.md` (frozen for two releases). |
| A6 | The check | Three columns: what Provimux names (contract 2), pi-provimux, pi-cache-keeper. The contract 1 column and every adapter go. It gains the reader's version in each client, and later a column for the values Provimux tells. |
| A7 | `models.json` | pi-cache-keeper keeps writing it: it is the only way a value reaches Pi's own compaction, warming and cost. But the four fields become providers.dev's alone while model data is on, and the ownership record goes. |
| A8 | pi-cache-keeper's modules | `index.ts` becomes the place where the parts are put together, under 250 lines. Twelve modules, each owning its state, in one direction of dependency, held by a test. |
| A9 | Tests | A rule's outcome is tested once, as a worked example in the package. A client tests that it hands the reader's value on, and what it does with it. |
| A10 | A rule change | One pull request in the site (guide, reader, examples, version), then a one-line version step in each extension. Provimux follows only for a rule its reader states. |

## What the chief has to decide

1. **A7 changes a promise.** pi-cache-keeper's documentation says "Values you set in `models.json` yourself are never
   touched". With A7 a hand-set window, output limit, price or cache lifetime of a model on a provider that
   providers.dev maps is replaced or removed while model data is on. It is what the owner's rule asks for. The other
   choice, keeping every value inside the extension, is weighed in section 3.
2. **The package's name and its first publication.** `providers-dev-reading`, unscoped like the two extensions. The
   owner sets up npm's trusted publisher for it once, as he did for the extensions. A name can be changed only before
   the first publication.
3. **Whether the Savings correction rides pmx.4** (finding F3, task P2). It is small and Savings is wrong without it.

## What was found

Each with its evidence, the rework it suggests, and what that costs and buys.

**F1. The rules are held four times, and the copies are not the whole of it.** `src/core/reading.ts` (492 lines) is
copied into pi-cache-keeper's `reading.ts` (the same text below the header) and pi-provimux's
`extensions/reading.ts` (the same code, reformatted by Biome to 604 lines). The examples file is copied twice
(75 KB each, the same checksum today). The reader changed four times on 2026-12-01 after it was written, and each
change was copied again into both extensions. Rework: A1. Cost: one package and one publish workflow. It buys the
end of the copying, and a version number that says which rules a client has.

**F2. Both extensions read providers.dev's answers outside the reader.** These are reading rules with no worked
example, written twice in two ways:

| What | pi-cache-keeper `shown.ts` | pi-provimux `extensions/registered.ts` |
|---|---|---|
| The entries a route's accounts name | `namesOf`, `members`, `reached` | `namedEntries`, `hasUnnamedAccount`; `sources.ts` has a second `namedEntries` |
| The sizes at which a price changes (R3) | `priceSizes` (sizes above 0; one service tier) | `priceSizes` (every size; every service tier) |
| "What they all state" over several entries (R8) | written out in each function | `agreed` |
| The retention control: options, default, profile, long option by endpoint (rows 15 to 17) | `profileValue`, `optionValue`, `retentionValues`, `profileOf`, `defaultLifetimeMs`, `holds`, `longOption` | none |
| The lifetime a request body carries, at the control's bindings (R5) | `carriedLifetime` | none |
| Lower bounds (`at_least`) | `lowerBounds` | none |
| Service tiers, effort updates, default effort (rows 21 to 23) | none | `serviceTiersOf`, `effortUpdatesOf`, `defaultEffortOf` |
| The fields of a summary and a listing that the rules read | `model-data.ts`: `heldSummary`, `heldListing` | `providers-dev.ts` |

`profileValue` and `optionValue` have the same body but for one line. The cut of a summary is why R4's introductory
price needed a change in pi-cache-keeper beside the copy (`DATA_READING` 6 to 7). Rework: A2, package 1.1.0. Cost:
one task in the site and one in each extension. It buys about 300 lines out of `shown.ts`, about 130 out of
`registered.ts`, and worked examples for rules that have none.

**F3. Provimux's reader missed a rule change, and nothing reported it.** R4 gained the introductory price on
2026-12-01 (API 1.21.0). `internal/provimux/modellists/summaries.go` `priceOf` reads `price_at_publication.rates` and
`next_change.rates`; no Go file names `introductory` or `list_from`. So Savings counts a row that
`google/gemini-3.8-flash` answered at 1.5 and 7.5 per million tokens where R4 gives 0.75 and 3.75 until 2027-01-01.
Sixteen entries of the providers Provimux reads have an introductory price still in effect (dataset
`aaaeeb1260bba29a`: 8 at `google`, 6 at `google-vertex`, 1 at `antigravity`, 1 at `github-copilot`). The Go reader
runs no worked example, and the check has no column for Savings. Rework: A4, task P2. Cost: about 20 lines of Go and
one test file. It buys a correct Savings page, and a Go reader that fails its tests at the next rule change.

**F4. A value in this machine's `models.json` overrides providers.dev's and is never updated.** Of the 60 fields
pi-cache-keeper manages there, 59 are as its record has them. `meta/muse-ember-1.0` has `promptCache.long: 7200`,
which the record does not have. The extension takes it for hand-set and leaves it, so Pi's own warming acts on it.
Any value the record loses is the user's from then on. Rework: A7. Cost: one task, and a changed promise. It buys the
owner's rule on `models.json`, and about 150 lines less.

**F5. Contract 1 reaches further than its two paths.** Beside the figures record, Provimux names every answer a
second time as pmx.3 did (`Contract1Entry`), through seven files. The check carries a release counter for the frozen
window. pi-cache-keeper runs every case of `tests/answered-sends-nothing.test.ts` twice, with and without the
figures an older pi-provimux sent. Section 2 names the files.

**F6. Dead files in pi-cache-keeper.** `tests/fixtures/pi-1.6.0-catalog.json` (162 KB) and
`tests/fixtures/catalog-fixture.mjs`: no test reads them. `design/fallback-compaction-model.md`: the feature left in
0.12. `config.ts` `RETIRED_KEYS`: a setting of an earlier version, read as none.

**F7. pi-provimux keeps code for its own older versions,** against its own rule (no reader of their files, no
migration): `extensions/lib.ts` at 254, 265, 485 to 503, 652 and 725 (saved lists and keys of 105.0.11 and
105.0.12), and `test/fixtures/provimux-models-105.0.10.json`.

---

## 1. One reader, one source

### The package

`providers-dev-reading`, in the site repository, beside the API whose answers it reads.

```
packages/reading/
  package.json        "type": "module"; no dependencies; no install script; files: dist, examples.json
  src/read.ts         R1 to R8: read, entriesOf, askedLifetime, splitRef, UNKNOWN and the shapes
                      (today's src/core/reading.ts, moved)
  src/route.ts        1.1.0: the entries a route names; what several entries all state (R8)
  src/controls.ts     1.1.0: the retention control and the service-tier control of a route (rows 15 to 17, 21)
  src/request.ts      1.1.0: the lifetime a request body carries, at the control's bindings (R5)
  src/prices.ts       1.1.0: the sizes at which a route's price changes (R3)
  src/capabilities.ts 1.1.0: effort updates and the default effort, from the entry in full (rows 22, 23)
  src/held.ts         1.1.0: the fields of a summary and of a listing that the rules read
  src/fetch.ts        1.2.0: the four reads of the API, with fetch passed in
  src/index.ts        the exports
  examples.json       the worked examples (today's public/reading-examples.json, moved)
  tsconfig.build.json emits dist/*.js and dist/*.d.ts
```

- **The site imports the source** (`packages/reading/src/index.ts`), as it imports every `.ts` file. Nothing is built
  for the site. `src/core/reading.ts` goes; its nine importers change one path.
- **npm gets JavaScript with declarations.** A dependency is loaded from `node_modules` by Node, by Pi's loader, by
  Vitest and by the check, and Node strips no types there. `tsc` makes `dist/` for the archive and for nothing else.
- **It imports nothing**, as the reader does today: no file, no network, no clock. `fetch.ts` takes `fetch` as an
  argument and touches no disk; where the answers are kept stays each client's.
- **The examples are published from the package.** The site's build writes `examples.json` to
  `dist/reading-examples.json`, so `https://providers.dev/reading-examples.json` stays. `public/reading-examples.json`
  goes. The file gains one key, `reader`: the package version it belongs to.

What 1.1.0 adds, as signatures. Each combines over the entries a route may be answered by, by R8, and each has worked
examples:

```ts
/** Every entry a route's accounts name: what a dataset must hold to read the route. */
export function namedEntries(route: Route): string[];
/** The sizes of request at which the route's price changes, now and at its next change (R3). */
export function priceSizes(data: Dataset, route: Route, serviceTier?: string | null): number[];
/** The retention control of the route (rows 15 to 17). */
export interface Retention {
  values: string[];                 // every value an option names
  default_s: number | null;         // the lifetime of a request that names none, with what the gateway adds
  long: { value: string; settings: Setting[] } | null;  // the long option that holds for the endpoint
}
export function retention(data: Dataset, route: Route, endpoint?: string): Retention;
/** The profile a value of the control selects; null where no option names it or the entries differ. */
export function profileOf(data: Dataset, route: Route, value: string | null): "short" | "long" | null;
/** The lifetime a request body carries: one value; null = none; undefined = several, or nowhere to look. */
export function carriedLifetime(data: Dataset, route: Route, body: unknown): string | null | undefined;
/** Which of the window and the output limit read are published as lower bounds. */
export function lowerBounds(
  data: Dataset,
  route: Route,
  values: Pick<Values, "window" | "max_output" | "from_listing">,
): { window: boolean; max_output: boolean };
/** Row 21. */
export function serviceTiers(data: Dataset, route: Route): string[] | null;
/** Rows 22 and 23, for a request format. */
export function effortUpdates(data: Dataset, route: Route, format: string): boolean | null;
export function defaultEffort(data: Dataset, route: Route, format: string): string | null;
/** A summary and a listing, cut to the fields the rules read. */
export function heldSummary(summary: unknown): Record<string, unknown>;
export function heldListing(listing: unknown): Record<string, unknown>;
```

Stays in each extension, because it is Pi's or the gateway's and not providers.dev's: which Pi provider and sign-in a
model has, the endpoint a Pi format sends to (`endpointOf`), Pi's levels and kinds of input, the gateway's account
rows, and Pi's model object.

### Its version

A version of its own, not the API's: a rule can change where the API's structure does not, as the four changes of
the reader on 2026-12-01 did. The package says which API it reads (`API`, "1.22.0").

| Step | When |
|---|---|
| major | a shape loses or renames a key (`Route`, `Situation`, `Values`) |
| minor | a rule or an example gives another value for some input; an export is added |
| patch | no value changes for any input |

Each extension names the exact version, with no range (`"providers-dev-reading": "1.1.0"`). Pi installs a package's
dependencies when it installs the package, without the extension's lockfile, so only an exact version makes what a
user runs what was tested and checked.

### Its publication

`.github/workflows/publish-reading.yml`, made from pi-cache-keeper's `publish.yml`: a push to `main` whose
`packages/reading/package.json` names a version npm does not have packs it, runs `tests/reading.test.ts` against the
archive, and publishes it through npm's trusted publisher with provenance. `npm run check` tests the source on every
push. The same push deploys the site, so the guide, the examples' address and the package change together.

### Provimux

Provimux reads only the fields it needs, in Go, and the worked examples test that reading.

- **What it reads** stays what `summaries.go` reads today: the window, the output limit, the levels and the kinds of
  input of the entries a route names (R2, R7, R8), and an entry's price at an instant with its cache-write prices by
  lifetime (R4, rows 6, 7 and 10). It reads no Pi route (R1), no price by size (R3: a Savings row sums requests of
  every size), no service tier and no lifetime (R6). A Go port of those would be code nothing calls.
- **One file,** `reader.go` (today's `summaries.go`), with R4's introductory price added.
- **The examples are its test:** `reader_examples_test.go` runs every example the Go reader can answer. An example of
  a gateway's route: the limits, levels and kinds. An example whose values name one entry, with no service tier and
  no size above a tier: the price. The test fails on an example that carries a rule the Go reader states (R2, R4, R7,
  R8) and that it cannot run, so a new example of those rules cannot pass unseen. It prints how many it ran.
- **The file is pinned, not hand-copied:** `testdata/reading-examples.json` is `examples.json` of one named package
  version, taken with one command. The check compares its checksum with the site's (section 4).

### What was weighed

| Choice | Why not |
|---|---|
| Keep the copies, and compare their checksums in the check | Still two copies to make by hand, and the reading outside the reader (F2) stays double. |
| A git dependency, or a script that fetches the reader into each extension | npm takes no subfolder of a repository; a fetch script is a trick that hides the copy. |
| The rules as data that each client interprets | A second language to define and four interpreters to write. Eight rules do not earn it. |
| A Go module with the whole reader | Six of its paths would have no caller in Provimux. |
| Provimux passes values on to the extensions | Decided against in `clients-read-as-is.md`, section 4. |
| One file on disk shared by both extensions for the answers | It would make one extension's file format the other's contract. Each keeps its own; the check reads both against one dataset. |

Is a package a trick? No. A client still looks up and chooses over the API's answers and nothing else; the package is
the ordinary way for two programs to run the same code.

---

## 2. What each repository deletes

### The site

| Deleted | Why |
|---|---|
| `src/core/reading.ts` | moved to `packages/reading/src/read.ts` |
| `public/reading-examples.json` | moved to `packages/reading/examples.json`; the build publishes it |
| `scripts/lib/clients-check/provimux-column.ts`: `provimuxValues`, `FROZEN_FROM`, `FROZEN_RELEASES`, `pmxVersion`, `contract1Frozen`, `isFrozenDifference`, `introductoryInEffect` | contract 1's column. The contract 2 half stays; the file becomes `provimux-names.ts`. |
| `scripts/lib/clients-check/compare.ts`: the `provimux` column, the kind `FROZEN` | contract 1 |
| `scripts/lib/clients-check/gateway.ts`: the wait for held figures, `figures_answer`, the saved-answer shape with `figures` alone, "the figures on" in the scratch configuration | contract 1 |
| `scripts/check-clients.ts`: `releaseTags`, `--provimux-repo`, the dataset comparison with the figures, the two contract 1 notes; `--figures` becomes `--gateway-answers` | contract 1 |
| `scripts/lib/clients-check/report.ts`: the contract 1 header lines | contract 1 |
| `scripts/lib/clients-check/client-runner.ts`: `CHANNELS`, `costAt`, `known`, the `existsSync` choices, `catalogRow`, `gatewayModelOf`'s catalog reading, the `loadMappedModels` batches, `pckPi`, `pckGateway`, the stand-in for `/api.json` | the adapters for checkouts without a seam. Both seams are on `main`. About 320 lines become about 100. |
| `scripts/lib/clients-check/answers.ts`: Pi's catalog and `/api.json` | only the adapters read them |
| `tests/clients-check.test.ts`: "the Provimux column, contract 1", "contract 1's frozen differences" | contract 1 |
| `clients-read-as-is.md`: D8 and the frozen kind are marked replaced by this note | the record stays true |

### pi-cache-keeper

| Deleted | Why |
|---|---|
| `reading.ts` (495 lines) | the package |
| `tests/fixtures/reading-examples.json` | read from the package |
| `tests/reading.test.ts`: the line that tests `read` itself | the package's own test |
| `shown.ts`: `namesOf`, `members`, `reached`, `profileValue`, `optionValue`, `retentionValues`, `profileOf`, `defaultLifetimeMs`, `carriedLifetime`, `at`, `everywhere`, `holds`, `longOption`, `priceSizes`, `lowerBounds`, `providersOfRefs` | the package, 1.1.0. `shown.ts` keeps `shownValues`, the routes from Pi's facts, `endpointOf`, `valuedModel`, `tierLifetimes`, `describeValues`. |
| `model-data.ts`: `heldSummary`, `heldListing` | the package, 1.1.0 |
| `model-data.ts`: `fetchPiProviders`, `fetchDataset` and their paging | the package, 1.2.0 |
| `model-data.ts`: `Written` as a record, `DataStore.written`, `ownedIn`, the user's-value branches of `planOverrides` | A7 |
| `tests/answered-sends-nothing.test.ts`: `FIGURES` as contract 1's figures and every run with `figures: true` | no supported pi-provimux sends figures once 106 is out; the parser's own test covers an unread key |
| `model-data.ts` `loadRoutes`: routes "as 0.10.7 saved them"; `tests/fixtures/store-0.10.7-hostile-ids.json` | no frozen old format: a store of another reading is not read. The hostile-id tests keep a fixture in today's format. |
| `config.ts`: `RETIRED_KEYS` | no frozen old format |
| `tests/fixtures/pi-1.6.0-catalog.json`, `tests/fixtures/catalog-fixture.mjs` | no test reads them |
| `design/fallback-compaction-model.md` | the feature left in 0.12 |
| The tests of a rule's outcome on the extension's own fixtures (to be sorted by A9: candidates are `tests/pi-providers.test.ts` and parts of `tests/model-data.test.ts` and `tests/review-model-data.test.ts`) | each becomes a worked example, or goes where one covers it |

### pi-provimux

| Deleted | Why |
|---|---|
| `extensions/reading.ts` (604 lines) | the package |
| `test/fixtures/reading-examples.json` | read from the package |
| `test/reading.test.ts`: the loop that tests `read` itself, and the count of examples | the package's own test |
| `extensions/registered.ts`: `namedEntries`, `hasUnnamedAccount`, `agreed`, `summaryOf`, `fullOf`, `serviceTiersOf`, `capabilitiesOf`, `effortUpdatesOf`, `defaultEffortOf`, `SizedTiers`, `priceSizes` | the package, 1.1.0. `registered.ts` keeps `registeredValues`, Pi's levels and kinds, `gatewayAccount`, `gatewayRoute`. |
| `extensions/sources.ts`: its own `namedEntries` | the package |
| `extensions/providers-dev.ts`: the four reads | the package, 1.2.0. The disk copy stays. |
| `extensions/lib.ts`: the branches for lists and keys saved by 105.0.11 and 105.0.12; `test/fixtures/provimux-models-105.0.10.json` | F7 |

### Provimux (pmx.4)

| Deleted | Why |
|---|---|
| `internal/provimux/modellists/figures_contract1.go` (534 lines) | contract 1's record and `rely_on_s` |
| `internal/provimux/modellists/figures_view.go`, `figures_view_test.go` | contract 1's `figures` object |
| `sdk/api/handlers/openai/openai_models_figures.go` | `GET /v1/models?include=figures` |
| `internal/api/handlers/management/provimux_figures.go`, its test, and its route in `internal/api/server_provimux.go` | `GET /v8/management/provimux/figures` |
| `sdk/cliproxy/provimux_figures_contract_test.go` (858 lines), `provimux_answered_contract1_test.go` | contract 1's tests |
| `Contract1Entry` and what feeds it: `internal/logging/provimux_answer.go`, `sdk/cliproxy/auth/provimux_answered.go` (`SetProvimuxContract1Entry`), `sdk/cliproxy/provimux_answer_entry.go` (`provimuxContract1EntryOfAnswer`), `sdk/cliproxy/provimux_answered_record.go`, `internal/api/handlers/management/provimux_model_routes_answered.go`, `sdk/api/handlers/openai/openai_models_answered.go` (the contract 1 names of `answered`), `internal/provimux/modellists/figures_map.go` (`EntryModelContract1`) | every answer named a second time, as pmx.3 did |
| `internal/provimux/modellists/figures.go`: `withContract1`, `checkContract1`, the reading of pmx.3's disk copy (schema 1) | contract 1 |
| `.github/provimux/design/prices-and-cache.md` sections 4.1, 4.2 and 5.1; the `Figures` schemas of its `openapi.yaml`; `examples/figures.json`, `examples/models-figures.json` | contract 1's contract |

Then, as its own task, the word goes too. "Figures" is contract 1's name, and what remains is providers.dev's entries:
`figures.go` becomes `entries.go` (`FiguresDocument`, `FetchFigures`, `HeldFigures` named for entries),
`figures_map.go` becomes `entry_map.go`, `summaries.go` becomes `reader.go`, `sdk/cliproxy/provimux_figures.go`
becomes `provimux_entries.go`, and the disk copy `model-lists/figures.json` becomes `entries.json`.

One question is Provimux's own design note's: `include=accounts` names `answered` by contract 1's names today. With
contract 1 gone it either names them as contract 2 does, or goes.

---

## 3. pi-cache-keeper

### The modules

`index.ts` is one function, `cacheKeeper(pi)`, from line 461 to the end, with about sixty variables that everything
in it reads and writes. That shared state is the problem, more than the length. The cut gives each piece of state one
owner.

| Module | Holds (lines of today's `index.ts`) | State it owns |
|---|---|---|
| `settings.ts` | the settings in effect, the session's own values, the keep-warm setting, the stop record (466 to 547) | `config`, `own`, `latest` |
| `answers.ts` | the routes a proxy told, the last request seen, which entry and account answered, the run's log (1356 to 1475, 2753 to 2808) | `captured`, `answeredBy`, the named answers, `runLog` |
| `data.ts` | providers.dev's answers held, following another window's copy, which providers are needed, the refresh (996 to 1056, 1647 to 1800) | `data`, `dataStamp`, `dataRefresh` |
| `values.ts` | the route of a model and its values for a request: `routeOf`, `readFor`, `servedModel` (1057 to 1176) | none |
| `gate.ts` | the session's side of `dispatch.ts`: the quote, the input of `mayDispatch`, the ledger, and the two functions that send (1177 to 1346) | `paidHalted`, `lastBooked` |
| `clock.ts` | the cache view, the intervals, the timer (573 to 612, 2476 to 2580) | `ticker`, `countdown` |
| `warm.ts` | the misses, the idle period and its budget, the keep-warm run (250 to 333, 616 to 875, 1927 to 2475) | `period`, `warming` |
| `compaction.ts` | before expiry, when full, and the cached path of `session_before_compact` (1801 to 1926, 2836 to 3080) | `ownTrigger`, `decision` |
| `pi-models.ts` | what Pi's `models.json` gets, and loading it into Pi (1576 to 1646; `planOverrides` of `model-data.ts`; `publishedOverride` of `shown.ts`) | none |
| `footer-view.ts` | what the footer shows for a model (925 to 983, 1476 to 1575) | `modelView`, `footerText` |
| `notes.ts` | the texts of `/cache-keeper` (3082 to 3220) | none |
| `commands.ts` | the settings list and the commands (3220 to 3661) | none |
| `index.ts` | puts the parts together and hands Pi's events to them | none |

The pure modules of today stay as they are and sit below these: `dispatch.ts`, `cache-clock.ts`, `cache-state.ts`,
`cached-request.ts`, `lifetime-evidence.ts`, `keep-warm.ts`, `warm-period.ts`, `stop-record.ts`, `config.ts`,
`footer.ts`, `trace.ts`, `shown.ts`, `model-data.ts`.

Each new module is one function that takes the modules below it and returns what the ones above may call:

```ts
export function createValues(deps: { data: Data; answers: Answers }): Values;
export function createGate(deps: { settings: Settings; values: Values; answers: Answers }): Gate;
```

### The direction

```
providers-dev-reading
        ↑
data · settings · the pure modules
        ↑
answers
        ↑
values              the only module that reads values; the only importer of the package beside data
        ↑
gate                the only module that can send a paid request
        ↑
clock
        ↑
warm · compaction
        ↑
pi-models · footer-view · notes · commands
        ↑
index.ts
```

Four rules, held by one test (`tests/layers.test.ts`, which reads each module's imports):

1. A module imports only from rows below its own.
2. Only `values.ts` and `data.ts` import `providers-dev-reading`.
3. Only `gate.ts` holds the two functions that send a paid request, and each takes an `Approved`.
4. Nothing imports `pi-models.ts`, `footer-view.ts`, `notes.ts` or `commands.ts` but `index.ts`.

The cut is a move and changes no behaviour. The flow tests drive the whole extension through `index.ts`
(`tests/session-runtime.ts`), so they hold while the inside moves. One module per task, one after another, since
every task edits `index.ts`.

### `models.json`

**What it is for.** pi-cache-keeper reads no value from Pi: its footer, its keep-warm, its compaction and its gate
read providers.dev through `shownValues`. It writes `models.json` for one reason: so that Pi's own behaviour uses the
same numbers. Pi's compaction starts at `contextTokens > contextWindow - reserveTokens`. Pi's summary request takes
the model's output limit. Pi's own warming needs `promptCache`. Pi's cost of a session uses `cost`.

**Pi offers no other way.** Its documented way to change one model of a built-in provider is `modelOverrides` in
`models.json`. `pi.registerProvider` with `models` replaces the provider's whole list, which Pi's documentation warns
against. And `models.json` stands above whatever an extension registers.

**Recommended: keep writing, and make the four fields providers.dev's alone.** While model data is on, for every model
of a provider that `/api/v1/pi-providers` maps: `contextWindow`, `maxTokens`, `cost` and `promptCache.short` and
`.long` in `modelOverrides` are what providers.dev publishes, and absent where it publishes none, whoever put a value
there. Under a proxy's provider the same four fields are removed and none is written, since the proxy's extension
registers them. Every other field, every provider providers.dev does not map, and the rest of the file are never
touched.

- **The ownership record goes** (`written`, `ownedIn`, the user's-value branches). What the file must hold follows
  from the dataset and the model list alone, so two windows that plan from the store on disk write the same thing.
- **Off means off.** With model data off, the four fields are removed for those providers and nothing is written. A
  user who wants a value of their own turns model data off.
- **A replaced value is said once.** A field that held another value than the published one is named in a notice and
  written to the trace file with its old value.
- **Two limits stay, and are said.** Pi's schema takes no lifetime of 0 and no window of 0, so those are not written.
  Where providers.dev publishes no value, Pi has its catalog's for its own behaviour; the extension itself says
  unknown and takes no paid action.

**The consequence for Pi's compaction threshold.** Pi compacts at providers.dev's window minus `reserveTokens`
(16,384 by default) on every model whose entry publishes a window, with no exception for a hand-set value. The
extension's own threshold (90% of the same window by default) comes first on any window above 163,840 tokens. Where
providers.dev publishes no window, Pi's threshold is its catalog's window, and the extension does not compact by
window.

**The other choice: keep every value inside the extension, and write nothing.** It deletes more: `pi-models.ts`
whole, the reload and the reselecting of the model, the settings lock for this file, and the tests of the write. But
Pi's own threshold, output limit, warming and cost then stay on Pi's catalog, which differs from providers.dev in a
limit or a price on 171 of the 837 entries Pi lists (`clients-read-as-is.md`, dataset `2fdedcfad0a038dc`).

- Where Pi's window is the larger, Pi compacts too late. The extension's threshold covers it only while the gate
  allows its compaction; refused, the compaction is Pi's, at Pi's threshold, and the provider's refusal comes first.
- Where Pi's window is the smaller, Pi compacts early and the measured window is never used: on the Codex login Pi
  says 272,000 or 500,000 where about 921,000 was measured.
- The screen shows two costs: Pi's from its catalog, the extension's from providers.dev.

That is providers.dev's values not winning on the owner's machine, so it is not recommended.

---

## 4. The tests across the repositories

**One rule.** What a rule gives for an answer is tested once, as a worked example in the package. A client's test
never states a rule's outcome on a fixture of its own.

| Where | Tests |
|---|---|
| The package (site, `tests/reading.test.ts`) | Every worked example. Every rule and every export has one. The guide's text names every rule once. The examples' keys are keys of the contract. The reader changes no answer. The same tests against the packed archive before a publication. |
| pi-provimux | `registeredValues` gives every example's values for a gateway's route. Then its own: what Pi's model gets, the formats, request shaping, what answered, the footer. |
| pi-cache-keeper | `shownValues` gives every example's values. Then its own: the gate, the clock, keep-warm, compaction, the footer, the settings, `models.json`, and the layers. |
| Provimux | The Go reader gives every example it can answer. Then its own: contract 2, Savings' formula, the model lists. |
| The check (`npm run check:clients`, by hand, before each release) | Every route and case of the live dataset, each client against the package's reader. |

**The check after the cleanup** has three columns: what Provimux names (contract 2), pi-provimux and
pi-cache-keeper. It refuses a checkout without its seam. Two additions:

- **The reader each side has.** The header names the site's package version, the version installed in each
  extension's checkout, and the version of Provimux's examples file with its checksum. A difference fails the run.
  This is the guard that replaces the copying.
- **Later, a fourth column: the values Provimux tells.** `GET /v8/management/provimux/model-routes` on the scratch
  gateway gives each route's window, output limit and levels from the entry it expects, with no request sent. Savings'
  prices need recorded rows, so they stay with the Go examples test.

**How a rule change travels.**

1. One pull request in the site: the guide's text, `packages/reading/src`, `examples.json`, and the package's version
   (a minor step). `npm run check` holds them together. Merged, the site deploys and the package is published.
2. In each Pi extension, in parallel: the exact version in `package.json`, `npm install`, `npm run check`. The new
   examples run by themselves, since they come with the package. Then a patch release.
3. In Provimux, only where the change carries a rule its reader states: the examples file of the new version, then
   `reader.go` until the test passes. It goes out with the next release.
4. `npm run check:clients`, with no difference, before each of those releases.

Before reaching for a new rule, ask whether the build can publish the value worked out, as API 1.20.0 did for the
price by size and by service tier. A published value travels to every reader with no code; a rule is written once
per reader.

---

## 5. The order of work

One worker each. Tasks on one line of the diagram run one after another; the lines run in parallel.

```
site      S1 ─ S2 ─────────── S3 ─────────── S4 ─ S5
pck       K1 ───── K2 ─ K4 ─────── K3 ─ K5 … K16 ─ K17
pi-provx  X3 ───── X1 ───────────── X2 ───────── X4
Provimux  (the owner lands pmx.4)  P1 ─ P2 ─ P3
```

### The site

| # | Task | After | Release |
|---|---|---|---|
| S1 | The check without contract 1 and without adapters (section 2). `clients-read-as-is.md` marks D8 replaced. | now | none |
| S2 | `packages/reading` 1.0.0: the reader and the examples moved, the build of `dist/`, the site's imports, the examples published from the package, `publish-reading.yml`, README and AGENTS. No value changes. | S1; the owner's one-time npm step | package 1.0.0 |
| S3 | Package 1.1.0: the reading of F2, moved in from both extensions and made one, each export with worked examples. | S2 | package 1.1.0 |
| S4 | Package 1.2.0: `fetchDataset` with `fetch` passed in, with its tests. | S3 | package 1.2.0 |
| S5 | The check: the reader's version on each side; Provimux's examples checksum; the column for the values Provimux tells. | S2, P2 | none |

### pi-cache-keeper (0.12.0 is out)

| # | Task | After | Release |
|---|---|---|---|
| K1 | Dead files and old formats (F6; `RETIRED_KEYS`; the 0.10.7 routes). | now | 0.12.1, with K2 |
| K2 | Depend on the package 1.0.0: `reading.ts` and the examples copy go; the publish guard and `docs/publishing.md` learn of one dependency. | S2 | 0.12.1 |
| K4 | `models.json` as A7: the four fields, no record, the notice, the documentation. | the chief's decision | 0.13.0 |
| K3 | Package 1.1.0: `shown.ts` and `model-data.ts` lose what moved (section 2); the tests sorted by A9. | S3 | 0.13.x |
| K5 to K16 | The cut of `index.ts`, one module each, in this order: `settings`, `answers`, `data`, `values`, `gate`, `clock`, `warm`, `compaction`, `pi-models`, `footer-view`, `notes`, `commands`. K5 adds `tests/layers.test.ts`. No behaviour changes. | K3, K4 | with the next release |
| K17 | Package 1.2.0: `model-data.ts` loses the four reads. The figures runs of `answered-sends-nothing.test.ts` go. | S4; pi-provimux 106 out | 0.13.x |

### pi-provimux (106 waits for the Codex window measurement)

| # | Task | After | Release |
|---|---|---|---|
| X3 | Code for its own older versions (F7). | now; not in files the open work on `main` touches | 106 |
| X1 | Depend on the package 1.0.0: `extensions/reading.ts` and the examples copy go; `publish.yml` learns of one dependency. | S2 | 106 if S2 is published first, else 106.0.1. 106 does not wait for it: no value changes. |
| X2 | Package 1.1.0: `registered.ts` and `sources.ts` lose what moved. | S3 | 106.0.x |
| X4 | Package 1.2.0: `providers-dev.ts` loses the four reads. | S4 | 106.0.x |

### Provimux (waits for the owner's landing of pmx.4)

| # | Task | After | Release |
|---|---|---|---|
| P1 | Contract 1 removed (section 2), `Contract1Entry` included; the design note and `openapi.yaml`. | the owner's landing | pmx.4 |
| P2 | R4's introductory price in the Go reader; `reader_examples_test.go` with `testdata/reading-examples.json` (today's published file until S2, then of a package version). | now, on a branch; no file of P1 | pmx.4 if the owner takes it, else pmx.5 |
| P3 | "Figures" renamed to entries (section 2). | P1 | pmx.5 |

### What can start today

S1, K1, X3 and P2 touch four repositories and wait for nothing. S2 is next and opens K2 and X1. K4 waits only for
the chief.

### Each release

Before each client's release: `npm run check:clients` with no difference in its column, and from S5 the same reader
version on every side.

## Not proven

- That every reading of F2 can be made one without changing a value. The two `priceSizes` differ (sizes above 0 and
  one service tier, against every size and every tier). S3 decides it with a worked example, and the check shows
  whether a value moved.
- That Pi installs an extension's dependency on every way it installs a package. Its documentation says it does for
  npm and git sources. K2 proves it on a clean Pi before 0.12.1.
- The line numbers of section 3 are of `05fedd8`. Each task of the cut reads them again.
- The files named for Provimux come from its `main` at `bbf2d9ee5`, by search, not by a build. P1 confirms each.
- F4 is one machine's file. How many users hold a hand-set value in the four fields is not known.
