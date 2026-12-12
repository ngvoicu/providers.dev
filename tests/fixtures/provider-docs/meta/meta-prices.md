### Muse Ember

Models: `muse-ember-1.1` and `muse-ember-1.0`, in Standard mode only.

> **NOTE: Muse Ember 1.1 is free through December 15**
>
> Muse Ember 1.1 (`muse-ember-1.1`) is free on Model API from December 8 until 11:59pm Pacific Time on December 15, 2026. After that, the rates below apply. While it's free, `muse-ember-1.1` is [rate limited](https://dev.meta.ai/docs/pricing-rate-limits#rate-limits) to 150 RPM and 3,000,000 TPM.

Muse Ember 1.0 (`muse-ember-1.0`) bills requests with more than 200K input tokens at higher long-context rates. Muse Ember 1.1 has no long-context rates: it charges the same rate at any context length.

Muse Ember 1.1 (`muse-ember-1.1`) rates:

| Usage        | Standard mode (per 1M tokens) |
| :----------- | :---------------------------- |
| Cached input | $0.002                        |
| Input        | $0.07                         |
| Output       | $0.35                         |

Muse Ember 1.0 (`muse-ember-1.0`) has two price tiers, and the input tokens in your API request set the tier, cached tokens included. When a request continues a stored conversation with `previous_response_id`, its input includes that conversation. A request with up to 200K input tokens is billed at the rates in the "Up to 200K input tokens" column. A request with more is billed at the long-context rates in full, not only for the tokens past 200K. Your invoice and usage dashboard list the two tiers separately.

| Usage        | Up to 200K input tokens (per 1M tokens) | Over 200K input tokens (per 1M tokens) |
| :----------- | :-------------------------------------- | :------------------------------------- |
| Cached input | $0.004                                  | $0.012                                 |
| Input        | $0.10                                   | $0.30                                  |
| Output       | $0.50                                   | $1.50                                  |


### Token pricing notes

- **No long-context premium on Muse Wonder, Muse Spark, and Muse Ember 1.1**: you pay the same rate whether your context window is mostly empty or almost full. Muse Ember 1.0 bills requests with more than 200K input tokens at higher rates; see [Muse Ember pricing](https://dev.meta.ai/docs/pricing-rate-limits#muse-ember-pricing).
- **Web search grounding**: **$2.50 per 1,000 search queries**, in addition to the request's token cost. This applies to the [`web_search` tool](https://dev.meta.ai/docs/search-grounding) on the reasoning models, Muse Wonder, Muse Spark, and Muse Ember.
