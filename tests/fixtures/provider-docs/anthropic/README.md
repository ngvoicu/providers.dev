# Anthropic's documentation, as served on 2026-12-02

The markdown each page serves at its address with `.md` added, read on 2026-12-02 (UTC), byte for byte:

| File | Page |
|---|---|
| `pricing.md` | https://platform.claude.com/docs/en/about-claude/pricing |
| `prompt-caching.md` | https://platform.claude.com/docs/en/build-with-claude/prompt-caching |
| `fable-5-2.md` | https://platform.claude.com/docs/en/models/fable-5-2/overview |
| `opus-5-5.md` | https://platform.claude.com/docs/en/models/opus-5-5/overview |
| `sonnet-5-5.md` | https://platform.claude.com/docs/en/models/sonnet-5-5/overview |
| `haiku-5-5.md` | https://platform.claude.com/docs/en/models/haiku-5-5/overview |

`tests/provider-docs.test.ts` checks every value and quote of `data/authored/provider-docs/anthropic.yaml` against
these copies. Replace a copy only together with the file, when a page is read again.
