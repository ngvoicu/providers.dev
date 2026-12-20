# Anthropic documentation fixtures

The Markdown pages served at the addresses below with `.md` appended were read on 2026-12-02 UTC. The effort, prompt caching and thinking pages were refreshed on 2026-12-20 UTC with whitespace normalized.

| File | Page |
|---|---|
| `pricing.md` | https://platform.claude.com/docs/en/about-claude/pricing |
| `prompt-caching.md` | https://platform.claude.com/docs/en/build-with-claude/prompt-caching |
| `fable-5-2.md` | https://platform.claude.com/docs/en/models/fable-5-2/overview |
| `opus-5-5.md` | https://platform.claude.com/docs/en/models/opus-5-5/overview |
| `sonnet-5-5.md` | https://platform.claude.com/docs/en/models/sonnet-5-5/overview |
| `haiku-5-5.md` | https://platform.claude.com/docs/en/models/haiku-5-5/overview |
| `effort.md` | https://platform.claude.com/docs/en/build-with-claude/effort (read on 2026-12-03) |
| `thinking.md` | https://platform.claude.com/docs/en/build-with-claude/thinking (read on 2026-12-18) |

`tests/provider-docs.test.ts` checks every value and quote of `data/authored/provider-docs/anthropic.yaml` against
these copies. Replace a copy only together with the file, when a page is read again.
