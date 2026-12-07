# OpenAI's documentation, as served on 2026-12-07

The markdown each page serves at its address with `.md` added, read on 2026-12-07 (UTC), byte for byte:

| File | Page |
|---|---|
| `pricing.md` | https://developers.openai.com/api/docs/pricing |
| `prompt-caching.md` | https://developers.openai.com/api/docs/guides/prompt-caching |
| `reasoning.md` | https://developers.openai.com/api/docs/guides/reasoning |
| `gpt-6-2-astra.md` | https://developers.openai.com/api/docs/models/gpt-6.2-astra |
| `gpt-6-2-sol.md` | https://developers.openai.com/api/docs/models/gpt-6.2-sol |
| `gpt-6-astra.md` | https://developers.openai.com/api/docs/models/gpt-6-astra |
| `gpt-6-1-sol.md` | https://developers.openai.com/api/docs/models/gpt-6.1-sol |
| `gpt-6-1-terra.md` | https://developers.openai.com/api/docs/models/gpt-6.1-terra |
| `gpt-6-luna.md` | https://developers.openai.com/api/docs/models/gpt-6-luna |
| `gpt-6-sol.md` | https://developers.openai.com/api/docs/models/gpt-6-sol |
| `chat-latest.md` | https://developers.openai.com/api/docs/models/chat-latest |

`tests/provider-docs-openai.test.ts` checks every value and quote of `data/authored/provider-docs/openai.yaml` against
these copies (no network requests). Replace a copy only together with the file, when a page is read again.
