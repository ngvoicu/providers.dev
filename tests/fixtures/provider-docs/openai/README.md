# OpenAI's documentation, as served on 2026-12-07, 2026-12-11 and 2026-12-17

The markdown each page serves at its address with `.md` added, byte for byte, read on the day its `read` in
`data/authored/provider-docs/openai.yaml` gives (UTC):

| File | Page | Read |
|---|---|---|
| `pricing.md` | https://developers.openai.com/api/docs/pricing | 2026-12-17 |
| `prompt-caching.md` | https://developers.openai.com/api/docs/guides/prompt-caching | 2026-12-07 |
| `reasoning.md` | https://developers.openai.com/api/docs/guides/reasoning | 2026-12-07 |
| `gpt-6-3-astra.md` | https://developers.openai.com/api/docs/models/gpt-6.3-astra | 2026-12-11 |
| `gpt-6-2-astra.md` | https://developers.openai.com/api/docs/models/gpt-6.2-astra | 2026-12-07 |
| `gpt-6-2-sol.md` | https://developers.openai.com/api/docs/models/gpt-6.2-sol | 2026-12-07 |
| `gpt-6-astra.md` | https://developers.openai.com/api/docs/models/gpt-6-astra | 2026-12-07 |
| `gpt-6-1-sol.md` | https://developers.openai.com/api/docs/models/gpt-6.1-sol | 2026-12-07 |
| `gpt-6-1-terra.md` | https://developers.openai.com/api/docs/models/gpt-6.1-terra | 2026-12-07 |
| `gpt-6-luna.md` | https://developers.openai.com/api/docs/models/gpt-6-luna | 2026-12-07 |
| `gpt-6-sol.md` | https://developers.openai.com/api/docs/models/gpt-6-sol | 2026-12-07 |
| `chat-latest.md` | https://developers.openai.com/api/docs/models/chat-latest | 2026-12-07 |

`tests/provider-docs-openai.pinned.test.ts` checks every value and quote of `data/authored/provider-docs/openai.yaml` against
these copies (no network requests). Replace a copy only together with the file, when a page is read again.

The pricing page of 2026-12-11 is laid out differently from the one of 2026-12-07: one Ultrafast table (the promotional
rates, with the list rate from March 1, 2027 stated as a factor of Standard in a sentence), and Batch and Flex as two
sub-headings of one heading, "Batch pricing data". The checker reads both layouts.
