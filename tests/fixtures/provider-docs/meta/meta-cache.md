### Extend retention on Responses

By default a cached prefix lives in memory and is evicted under pressure or after inactivity. On the Responses API, `prompt_cache_retention` optionally requests longer retention:

| Value         | Behavior                                                                                        |
| ------------- | ----------------------------------------------------------------------------------------------- |
| `"in_memory"` | Keep the cache in memory (the default behavior). Fastest access; evicted under memory pressure. |
| `"24h"`       | Request extended retention, keeping the cached prefix active for longer, up to 24 hours.        |

> `prompt_cache_retention` is a hint, not a guarantee. Actual retention is managed server-side based on available resources, and the server may evict entries early under load.
