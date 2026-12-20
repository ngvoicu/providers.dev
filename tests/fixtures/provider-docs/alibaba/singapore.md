### Qwen4-Max prices <span id="qwen4-max-pricing" />

Real-time and cache prices are in USD per million tokens. Thinking and non-thinking modes use the same price, with no input-length tiers.

| Billing item                   | Singapore (International) | Beijing (China) / Global |
| ------------------------------ | ------------------------- | ------------------------ |
| Input                          | \$1.5                     | \$1.413                  |
| Output (thinking + answer)     | \$4.5                     | \$4.24                   |
| Cache write (5m)               | \$1.875                   | \$1.767                  |
| Cache write (1h)               | \$3                       | \$2.827                  |
| Explicit / implicit cache read | \$0.075                   | \$0.071                  |

The Global scope is available in Singapore, Germany (Frankfurt), China (Hong Kong), Japan (Tokyo), and US (Virginia). In US (Virginia), the US scope costs \$1.5 per million input tokens and \$4.5 per million output tokens for real-time inference.

**Qwen4-Max Batch prices — China North 2 (Beijing) only**

Prices are in USD per million tokens.

| API                                                                                | Input                   | Output                 |
| ---------------------------------------------------------------------------------- | ----------------------- | ---------------------- |
| [Batch File](/developer-guides/model-production/batch)                             | \$0.707                 | \$2.12                 |
| [Batch Chat](/developer-guides/model-production/batch-chat) (limited-time 50% off) | Original price: \$1.413 | Original price: \$4.24 |

## Built-in tools

In addition to model token charges, these tools bill by usage. In Singapore, rates differ between the International and Global [deployment scopes](/developer-guides/getting-started/regions#service-deployment-scopes). Global pricing applies in Singapore, Germany (Frankfurt), China (Hong Kong), Japan (Tokyo), and US (Virginia) for workspaces that use the Global scope.

| Tool                                                                                       | Billing unit   | Singapore (International) | China North 2 (Beijing) or Global scope |
| ------------------------------------------------------------------------------------------ | -------------- | ------------------------- | --------------------------------------- |
| [Web search](/developer-guides/tool-calling/web-search)                                    | 1,000 searches | \$10.00                   | \$0.573411                              |
| [Text-to-image search](/developer-guides/tool-calling/image-search#text-to-image-search)   | 1,000 calls    | \$8.00                    | \$3.44                                  |
| [Image-to-image search](/developer-guides/tool-calling/image-search#image-to-image-search) | 1,000 calls    | \$8.00                    | \$6.881                                 |
| [PDF understanding](/developer-guides/tool-calling/pdf-understanding)                      | 1 page         | \$0.0033                  | \$0.003                                 |

[Web extraction](/developer-guides/tool-calling/web-scraping) and [Code Interpreter](/developer-guides/tool-calling/code-interpreter) are free for a limited time. You still pay for each web search triggered by web extraction.

[Function calling](/developer-guides/tool-calling/function-calling) and [MCP](/developer-guides/tool-calling/mcp) have no tool fees — tool descriptions count as input tokens.
