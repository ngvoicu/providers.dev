/compatible-mode/v1/responses
/compatible-mode/v1/chat/completions
/apps/anthropic/v1/messages
### Set the cache TTL <span id="ttl" />
The default is `5m`.
`prompt_cache_options.ttl`
TTL applies only to explicit cache.
    extra_body={"prompt_cache_options": {"mode": "implicit", "ttl": "1h"}}
{"cache_control": {"type": "ephemeral", "ttl": "1h"}}
## Limits <span id="limits" />

- Qwen4 series, kimi-k3.1-pro, and kimi-k3 are supported.
- The cached prefix must contain at least 1,024 tokens. Shorter prefixes do not create a cache; the request succeeds, and cache write details grouped by TTL are omitted.
- Each request keeps at most the last 4 valid breakpoints. When automatic caching is enabled, the automatic breakpoint uses one of them.
- Using each breakpoint as an end point, the system looks back up to 20 content blocks. If the cache to hit is more than 20 content blocks away from the breakpoint, it cannot be hit.
- TTL can only be `5m` or `1h`.
