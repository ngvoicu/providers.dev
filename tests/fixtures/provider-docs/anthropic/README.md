# Anthropic documentation fixtures

Fetch each address below with `.md` appended. The Fable 5.2 and 5.5 model pages were read on 2026-12-02 UTC.
The 5.6 model pages, pricing, effort, prompt caching and thinking configuration were read on 2026-12-21 UTC.
Mixed spaces and tabs in updated code examples are normalized to spaces.

| File | Page |
|---|---|
| `pricing.md` | https://platform.claude.com/docs/en/about-claude/pricing |
| `prompt-caching.md` | https://platform.claude.com/docs/en/build-with-claude/prompt-caching |
| `fable-5-2.md` | https://platform.claude.com/docs/en/models/fable-5-2/overview |
| `opus-5-6.md` | https://platform.claude.com/docs/en/models/opus-5-6/overview |
| `opus-5-5.md` | https://platform.claude.com/docs/en/models/opus-5-5/overview |
| `sonnet-5-6.md` | https://platform.claude.com/docs/en/models/sonnet-5-6/overview |
| `sonnet-5-5.md` | https://platform.claude.com/docs/en/models/sonnet-5-5/overview |
| `haiku-5-5.md` | https://platform.claude.com/docs/en/models/haiku-5-5/overview |
| `effort.md` | https://platform.claude.com/docs/en/build-with-claude/effort |
| `thinking.md` | https://platform.claude.com/docs/en/build-with-claude/thinking/reference/configuration |

`tests/provider-docs.test.ts` checks every value and quote of `data/authored/provider-docs/anthropic.yaml` against
these copies. Replace a copy only together with the file, when a page is read again.
