# Claude Code's documentation, as served on 2026-12-07

The markdown each page serves at its address with `.md` added, read on 2026-12-07 (UTC), byte for byte:

| File | Page |
|---|---|
| `prompt-caching.md` | https://code.claude.com/docs/en/prompt-caching |
| `model-config.md` | https://code.claude.com/docs/en/model-config |
| `llm-gateway-protocol.md` | https://code.claude.com/docs/en/llm-gateway-protocol |

`tests/provider-docs-check.test.ts` checks every quote of `data/authored/provider-docs/claude-code.yaml` against these
copies, verifying that rewording any sentence yields `unreadable` with a warning naming the guarded control. Replace a
copy only together with the file, when a page is read again.
