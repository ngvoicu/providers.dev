# providers-dev-reading

providers.dev's reading rules as code. Given what providers.dev's API answers, a route to a model and the facts of a
request, it gives the values a client must use: the entry, the price in effect, the context window, the output limit,
the cache lifetime to rely on, the long-retention value to send, the reasoning levels and the kinds of input.

It is the reference reader of [providers.dev](https://providers.dev). The site, its consistency check and the Pi
extensions pi-provimux and pi-cache-keeper read with it, so they give the same values for the same answers, and no
client keeps a copy of the rules.

- ESM, typed, with no runtime dependencies. It runs in Node and in a browser.
- It looks up and chooses, and does nothing else. It never multiplies a rate, takes a value from another entry or
  another source, fills a blank or matches a name. Unknown is `null`.
- It reads no file, fetches nothing and reads no clock: the instant of a request is one of its facts.

## Use

```sh
npm install providers-dev-reading
```

```ts
import { read, type Dataset } from "providers-dev-reading";

// The answers you hold: /api/v1/meta's data, every summary of the providers you read, their listings with models,
// and /api/v1/pi-providers.
const data: Dataset = { meta, summaries, listings, pi_providers };

const values = read(
  data,
  { kind: "pi_key", pi_provider: "anthropic", pi_model: "claude-sonnet-4-5" },
  { input_tokens: 120_000, lifetime: "1h", service_tier: null, at: new Date().toISOString() },
);
// values.window, values.max_output, values.price.input, values.lifetime_s, ... (null = unknown)
```

The exports:

| Export | What it is |
|---|---|
| `read(data, route, situation, options?)` | The values of a route for one request, by R1 to R8. |
| `entriesOf(data, route)` | The entries a route reaches, as refs (R1, R2). |
| `askedLifetime(summary, situation, adds?)` | The lifetime a request asks for, and the option of the entry's control it selects (R5). |
| `splitRef(ref)` | A ref (`provider/model`) split into its provider and model. |
| `UNKNOWN` | The values when nothing is known. |
| `PROVIMUX_READER_CLIENT` | The client id providers.dev's measurements give Pi with pi-provimux, through Provimux (R6). |
| `API` | The version of providers.dev's API this version of the package reads. |
| `Dataset`, `Route`, `GatewayAccount` (its `adds` is `null` where the gateway cannot say what it adds), `Situation`, `Values`, `PriceValues`, `ReaderOptions` | The shapes. |

## The rules

The rules are the API guide's section
[Reading the data as a client](https://providers.dev/docs/api/#reading). In short:

| Rule | What it decides |
|---|---|
| R1 | The entry of a Pi model on one of Pi's own providers, for the way Pi signed in (API key or subscription login). |
| R2 | The entry of a model behind a gateway: the one the gateway names, exactly as named. |
| R3 | The price by size of request: the tier the request's input tokens are above, else the base rates. |
| R4 | A dated change: the price at publication until `next_change.at`, then the next one; an introductory price before `list_from`. |
| R5 | The lifetime a request asks for: what the answer reports, else what the request carries, else the control's default. Where the gateway cannot say what it adds (`adds: null`), unknown. |
| R6 | Through a proxy: the lifetime measured for the reader's own client, else the safe value. |
| R7 | A limit the entry lacks: the provider's listing gives it, marked as listed. |
| R8 | Several entries, and it is not known which serves: the smallest limit and lifetime, the dearest whole price. |

The guide is the authority; where this table and the guide differ, the guide is right.

## The worked examples

`examples.json` is a small fictional dataset (one entry cut from providers.dev's real answers), with routes, the facts
of requests and the values a reader must give for each. It is this package's test suite, and every client's: a client
runs the same examples through its own path to the values. It ships in the package
(`providers-dev-reading/examples.json`) and is published at
[providers.dev/reading-examples.json](https://providers.dev/reading-examples.json). Its key `reader` is the package
version it belongs to.

## Versions

The package has a version of its own, apart from the API's: a rule can change where the API's structure does not.

| Step | When |
|---|---|
| major | a shape loses or renames a key (`Route`, `Situation`, `Values`) |
| minor | a rule changes, so that a worked example or any input gives another value; or an export is added. One minor version per rule change. |
| patch | no value changes for any input |

Each version reads one version of providers.dev's API, the `API` export:

| Package | API |
|---|---|
| 1.0.0 | 1.22.0 |
| 1.1.0 | 1.22.1 |

A client names the exact version (`"providers-dev-reading": "1.1.0"`, no range), so that what its users run is what
was tested.

## Where it lives

`packages/reading/` of [ngvoicu/providers.dev](https://github.com/ngvoicu/providers.dev). A rule change is one pull
request there: the guide's text, the reader, the worked examples and a minor version. A tag `reading-v<version>`
publishes it to npm from GitHub Actions, with provenance.

MIT licensed.
