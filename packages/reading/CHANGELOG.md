# Changelog

One entry per published version. A minor version is one rule change (README, "Versions").

## [1.1.0] - 2026-12-02

API 1.22.1. R5: a gateway account whose `adds` is `null` makes the lifetime asked for unknown. Provimux's contract 2
(`GET /v1/models?include=entries`) states `null` where a configured payload rule can reach the request's cache fields
(Codex and OpenAI `prompt_cache_options` or `prompt_cache_retention`, Claude and Kimi `cache_control`), since
8.1.8-pmx.4; `{}` still means it adds nothing. With `null` neither the client's value nor the control's default
stands in: `lifetime_s` and `price.cache_write` are `null`, and the other parts of the price stand.

- `GatewayAccount.adds` is `Record<string, string> | null`; `askedLifetime(summary, situation, null)` selects nothing.
- R5, in the words the guide and the clients use: Where the gateway states that what it adds is unknown (`adds`
  null), the value the request carries is unknown: no lifetime and no write price, whatever the client sent.
- R8: When two accounts name the same entry, an unknown write price ranks as the dearest (never priced at the known
  one), so the whole price has no cache-write price where one account's `adds` is `null`.
- Worked examples: `r5-codex-login-adds-nothing`, `r5-codex-login-adds-unknown`, `r5-claude-login-adds-unknown`,
  `r8-claude-entry-on-two-accounts-one-adds-unknown`, over `openai-codex/gpt-6.2-astra` and
  `claude-subscription/claude-opus-5-5`, cut from providers.dev's answers of 2 December 2026. No earlier example
  changes its values.

## [1.0.0] - 2026-12-02

API 1.22.0. The reference reader of providers.dev (R1 to R8) and its worked examples, moved out of the site's
`src/core/reading.ts` and `public/reading-examples.json` with no change of any value. The examples file gains the key
`reader`, the package version it belongs to.
