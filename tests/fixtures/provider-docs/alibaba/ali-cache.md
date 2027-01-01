# Explicit cache

> Explicit cache for Qwen4 series, kimi-k3.1-pro, and kimi-k3 models. Use automatic caching or cache breakpoints to specify the input prefix to reuse, and set the cache time-to-live to 5 minutes or 1 hour to reduce repeated computation, latency, and input costs.

<meta property="og:title" content="Explicit cache" />

In scenarios such as multi-turn conversations, long-document Q\&A, and agents, consecutive requests often share a large amount of identical leading content, such as system prompts, tool descriptions, or reference documents. With explicit cache, subsequent requests within the validity period read this content directly from the cache instead of recomputing it, which reduces response latency and input costs.

Explicit cache uses cache breakpoints to specify the content prefix to reuse, and hits are deterministic: as long as the prefix is identical and within the validity period, subsequent requests read the cache. The [implicit cache](/help/en/model-studio/context-cache#2317ea09cfxok), which automatically identifies common prefixes, does not guarantee hits.

Qwen4 series, kimi-k3.1-pro, and kimi-k3 add automatic caching and cache TTL on top of basic usage. For details, see [Advanced usage](#advanced).

<Note>
  This page describes the Qwen4 series, kimi-k3.1-pro, and kimi-k3 version of the existing explicit cache: the content block breakpoint usage stays the same, and automatic caching and cache TTL are added. Its relation to the two cache modes in [Context Cache](/help/en/model-studio/context-cache):

  - **Explicit cache**: use cache breakpoints to specify the input prefix, with deterministic hits. This is what this page describes.
  - **Implicit cache**: when no cache parameters are set, common prefixes are identified automatically, and hits are not guaranteed. For details, see [Implicit cache](/help/en/model-studio/context-cache#2317ea09cfxok).
  - The `cache_control` content block marker of the earlier OpenAI-compatible Chat Completions API remains compatible and works the same way as `prompt_cache_breakpoint`. For details, see [Basic usage](#basic-usage).
</Note>

<Note>
  Supported models: Qwen4 series, kimi-k3.1-pro, and kimi-k3. All three support cache breakpoints, automatic caching, and cache TTL (`5m`/`1h`) with the same parameters (examples use `qwen4-max`; replace `model` with the corresponding model). Billing ratios differ: Qwen4 series cache write at 5m is approximately 125% of the input price; kimi-k3.1-pro and kimi-k3 cache write at 5m is 100% and cache read is 10%. See [Billing](#billing). kimi-k3 does not return cache write details grouped by TTL. See [View cache usage](#usage).
</Note>

## How it works <span id="how-it-works" />

Caches are created and read at breakpoints. With automatic caching, the system places the breakpoint at the end of the input. With cache breakpoints, you mark them on content blocks. The cached prefix for each breakpoint is all input from the start of the request to the end of the content block that contains the breakpoint.

When it receives a request, the system uses each breakpoint as an end point, looks back up to 20 content blocks, and selects the longest identical prefix that has been cached:

- **Cache hit**: The system reads the matching prefix. It renews the cache at the original breakpoint using the current TTL only if the request retains that breakpoint.
- **Cache miss**: The content from the start of the request to the breakpoint is cached as a new entry. If part of the prefix already hits the cache, only the new part is cached.

A cache hit requires an exactly identical prefix, and caches are reused only across requests from the same user. To improve the hit rate, place content that stays the same at the beginning and content that changes with each request after the breakpoint.

If you set no cache parameters, the system uses the [implicit cache](/help/en/model-studio/context-cache#2317ea09cfxok) to automatically identify common prefixes across requests, but hits are not guaranteed. To reliably reuse specific content, enable automatic caching or set cache breakpoints.

## Basic usage <span id="basic-usage" />

Set a cache breakpoint on the content block you want to reuse. The system uses the end of that content block as the breakpoint and treats all input from the start of the request to that point as the cached prefix: the first request creates the cache, and later requests with the same prefix within the validity period read it. The cached prefix must contain at least 1,024 tokens.

<Tabs>
  <Tab title="OpenAI compatible Chat Completions">
    Add `prompt_cache_breakpoint` with the value `{"mode": "explicit"}` to the content block to cache in `messages`. The `content` of a message with a breakpoint must be an array:

    ```python title="Python"
    messages=[
      {
        "role": "user",
        "content": [
          {
            "type": "text",
            "text": long_text,
            "prompt_cache_breakpoint": {"mode": "explicit"},  # <-- Cache breakpoint
          },
          {"type": "text", "text": "Summarize this document."},  # Content after the breakpoint is not part of this cache
        ],
      }
    ],
    ```

    The existing `"cache_control": {"type": "ephemeral"}` content block marker remains compatible and works the same way as `prompt_cache_breakpoint`. For the same user, a cache for an identical prefix can be reused across the two markers. We recommend `prompt_cache_breakpoint` for new integrations.

    <Warning>
      Use only one of `prompt_cache_breakpoint` and `cache_control` in a request.
    </Warning>

    The following example sends two requests: the first creates the cache, and the second keeps the prefix unchanged and changes only the question to read the cache.

    ```python title="Python" expandable
    import os
    from openai import OpenAI

    client = OpenAI(
      # If the environment variable is not set, replace the following line with: api_key="sk-xxx"
      api_key=os.getenv("DASHSCOPE_API_KEY"),
      # This is the URL for the Singapore region. Replace WorkspaceId with the actual workspace ID. URLs vary by region.
      base_url="https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1",
    )

    # A long document to reuse. The cached prefix must contain at least 1,024 tokens.
    long_text = "<Fixed long document>" * 400

    def ask(question):
      completion = client.chat.completions.create(
        model="qwen4-max",
        messages=[
          {
            "role": "user",
            "content": [
              {"type": "text", "text": long_text, "prompt_cache_breakpoint": {"mode": "explicit"}},  # <-- Cache breakpoint
              {"type": "text", "text": question},  # The content after the breakpoint can change each time
            ],
          }
        ],
        extra_body={
          "enable_thinking": False,
        },
      )
      return completion.usage.prompt_tokens_details

    ask("Summarize this document.")  # First request: create the cache
    details = ask("List three key points from this document.")  # Second request: read the cache
    print(f"Cache read: {details.cached_tokens} tokens, cache write: {details.cache_write_tokens} tokens")
    ```

    In the second request, `cached_tokens` is the number of tokens read from the cache, and `cache_write_tokens` is the number created by this request. When the prefix does not change, `cache_write_tokens` is 0. The numbers are illustrative, and the actual values depend on the document length.
  </Tab>

  <Tab title="OpenAI compatible Responses">
    <span id="responses-api" />

    Use caching through the OpenAI-compatible `/compatible-mode/v1/responses` endpoint. Set `prompt_cache_options` at the request root and `prompt_cache_breakpoint` on message content blocks in `input`.

| Field                                       | Type     | Description                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prompt_cache_options`                      | `object` | Optional object that configures the cache mode and TTL.                                                                                                                                                                                                                                                                   |
| `prompt_cache_options.mode`                 | `string` | Optional. Supports `implicit` and `explicit`; defaults to `implicit`. `implicit` enables explicit caching and automatically sets a breakpoint at the end of the last input message; manual and automatic breakpoints both apply. `explicit` requires a manual breakpoint to create a cache and has no effect without one. |
| `prompt_cache_options.ttl`                  | `string` | Optional. Supports `5m` and `1h`; defaults to `5m`.                                                                                                                                                                                                                                                                       |
| `input[].content[].prompt_cache_breakpoint` | `object` | Optional object on a content block, with priority over the top-level cache mode. Supported on content blocks of type `input_text`, `input_image`, and `input_file`.                                                                                                                                                       |
| `prompt_cache_breakpoint.mode`              | `string` | Required when setting a breakpoint. Only `explicit` is supported. Pass `{"mode": "explicit"}` explicitly.                                                                                                                                                                                                                 |

    The following example sends two requests sequentially. The long document before the breakpoint stays identical; only the question after it changes. The first request creates a cache and the second reads it within the TTL. The example uses `qwen4-max`. Install `openai` and set `DASHSCOPE_API_KEY` and `DASHSCOPE_BASE_URL` before running. The Singapore Base URL is `https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1`; replace `{WorkspaceId}` with your workspace ID.

    ```python title="Python" expandable
    import os
    from openai import OpenAI

    client = OpenAI(
        api_key=os.environ["DASHSCOPE_API_KEY"],
        base_url=os.environ["DASHSCOPE_BASE_URL"],
    )
    long_text = "Cache reference: Paris is the capital of France. " * 400

    for question in ["Summarize this document.", "What is the capital of France?"]:
        response = client.responses.create(
            model="qwen4-max",
            input=[{
                "role": "user",
                "content": [
                    {
                        "type": "input_text",
                        "text": long_text,
                        "prompt_cache_breakpoint": {"mode": "explicit"},
                    },
                    {"type": "input_text", "text": question},
                ],
            }],
            reasoning={"effort": "none"},
            max_output_tokens=128,
            extra_body={"prompt_cache_options": {"mode": "explicit", "ttl": "5m"}},
        )
        print(response.output_text)
        print(response.usage.model_dump())
    ```

    For curl, set `DASHSCOPE_RESPONSES_URL` to the Base URL above followed by `/responses`. Replace the document placeholder with a real document containing at least 1,024 tokens.

    ```bash title="curl" expandable
    curl "$DASHSCOPE_RESPONSES_URL" \
      -H "Authorization: Bearer $DASHSCOPE_API_KEY" \
      -H "Content-Type: application/json" \
      -d '{
        "model": "qwen4-max",
        "input": [{
          "role": "user",
          "content": [
            {
              "type": "input_text",
              "text": "<DOCUMENT_WITH_AT_LEAST_1024_TOKENS>",
              "prompt_cache_breakpoint": {"mode": "explicit"}
            },
            {"type": "input_text", "text": "Summarize this document."}
          ]
        }],
        "reasoning": {"effort": "none"},
        "max_output_tokens": 128,
        "prompt_cache_options": {"mode": "explicit", "ttl": "5m"}
      }'
    ```
  </Tab>

  <Tab title="Anthropic compatible">
    Add `cache_control` with the value `{"type": "ephemeral"}` to the content block to cache in `system` or `messages`:

    ```python title="Python"
    system=[
      {
        "type": "text",
        "text": long_text,
        "cache_control": {"type": "ephemeral"},  # <-- Cache breakpoint
      }
    ],
    ```
  </Tab>
</Tabs>

### Use multiple breakpoints <span id="multiple-breakpoints" />

When a prompt consists of parts that change at different frequencies, you can set a breakpoint for each part. For example, a customer service prompt typically includes a system persona (rarely changes), knowledge base retrieval results (change with the inquiry topic), and conversation history (keeps growing). If you set a breakpoint at the end of each part, the system persona can still hit the cache even when the knowledge base content changes.

Each request keeps at most the last 4 valid breakpoints. Additional breakpoints do not take effect. When [automatic caching](#auto) is enabled, the automatic breakpoint uses one of the 4 slots.

### Renewal when a breakpoint moves <span id="breakpoint-renewal" />

The system creates or renews only the breakpoints in the current request. After a breakpoint moves, the validity period of the earlier breakpoint is not extended, even if its cache is read.

For example, with the same TTL, the breakpoint in the previous request is at token 2,048, and the current request moves the breakpoint to token 3,072 without keeping the earlier one. If the earlier breakpoint is within the lookback range and has not expired, the current request reads the first 2,048 tokens from the cache and caches the next 1,024 tokens. The system creates or renews only the breakpoint at token 3,072. The cache at token 2,048 is not renewed.

## Advanced usage <span id="advanced" />

Qwen4 adds the following two capabilities on top of basic usage. You can combine them:

- **Automatic caching**: the system automatically places a breakpoint at the end of the input, which suits multi-turn conversations.
- **Cache TTL**: choose 5 minutes or 1 hour.

### Automatic caching <span id="auto" />

With automatic caching, the system automatically places a breakpoint at the end of the input of each request, so you do not need to move the breakpoint as the conversation grows. The automatic breakpoint does not include the template suffix used to start generating the response. Automatic caching can be used together with the [cache breakpoints](#basic-usage) described in Basic usage. If a manual breakpoint already exists at the end of the input, no duplicate breakpoint is placed.

<Tabs>
  <Tab title="OpenAI compatible Chat Completions">
    Set `prompt_cache_options` at the top level of the request and set `mode` to `implicit`. With the OpenAI Python SDK, pass it through `extra_body`:

    ```python title="Python"
    completion = client.chat.completions.create(
      model="qwen4-max",
      messages=[{"role": "user", "content": "Summarize this document: " + long_text}],
      extra_body={
        "enable_thinking": False,
        "prompt_cache_options": {"mode": "implicit"},  # <-- Enables automatic caching
      },
    )
    ```

    The values of `prompt_cache_options.mode` and the corresponding behaviors are as follows:

| Setting                                                            | Automatic breakpoint | Caching behavior                                                                         |
| ------------------------------------------------------------------ | -------------------- | ---------------------------------------------------------------------------------------- |
| `mode` is `implicit`                                               | Placed               | The automatic breakpoint at the end of the input and manual breakpoints both take effect |
| `mode` is `explicit`, with manual breakpoints                      | Not placed           | Creates or reads the cache at manual breakpoints                                         |
| `mode` is `explicit`, without manual breakpoints                   | Not placed           | Uses the implicit cache                                                                  |
| `prompt_cache_options` omitted, `null`, or `{}`, or only `ttl` set | Not placed           | Caches at manual breakpoints if any; otherwise uses the implicit cache                   |

    <Note>
      When `mode` is `implicit`, the automatic breakpoint cache is used and follows the TTL and billing rules on this page. It is different from the [implicit cache](/help/en/model-studio/context-cache#2317ea09cfxok) used when no cache parameters are set. Setting `mode` to `explicit` only means that no automatic breakpoint is placed. It does not disable the implicit cache. `mode` applies only to the current request.
    </Note>
  </Tab>

  <Tab title="OpenAI compatible Responses">
    Set `prompt_cache_options` to enable explicit caching. `mode` defaults to `implicit`: the system sets a breakpoint at the end of the last input message, and manual breakpoints also apply.

    ```python title="Python"
    response = client.responses.create(
        model="qwen4-max",
        input=[{"role": "user", "content": [{"type": "input_text", "text": long_text}]}],
        reasoning={"effort": "none"},
        max_output_tokens=128,
        extra_body={"prompt_cache_options": {"mode": "implicit", "ttl": "1h"}},
    )
    print(response.usage.model_dump())
    ```
  </Tab>

  <Tab title="Anthropic compatible">
    Set `cache_control` with the value `{"type": "ephemeral"}` at the top level of the request. The top-level `cache_control` enables automatic caching and can be used together with `cache_control` on content blocks. With the Anthropic Python SDK, pass it through `extra_body`:

    ```python title="Python"
    message = client.messages.create(
      model="qwen4-max",
      max_tokens=1024,
      messages=[{"role": "user", "content": "Summarize this document: " + long_text}],
      extra_body={"cache_control": {"type": "ephemeral"}},  # <-- Enables automatic caching at the top level of the request
    )
    ```
  </Tab>
</Tabs>

The following complete example enables automatic caching and sends the same long-document request twice: the first request creates the cache, and the second reads it.

<Tabs>
  <Tab title="OpenAI compatible Chat Completions">
    <CodeGroup dropdown>
      ```python title="Python" expandable
      import os
      from openai import OpenAI

      client = OpenAI(
        # If you have not configured the environment variable, replace the following line with: api_key="sk-xxx"
        api_key=os.getenv("DASHSCOPE_API_KEY"),
        # The following URL is for the Singapore region. Replace WorkspaceId with your actual workspace ID. URLs differ by region.
        base_url="https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1",
      )

      # A long document to reuse. The cached prefix must contain at least 1,024 tokens.
      long_text = "<Fixed long document>" * 400

      def ask():
        completion = client.chat.completions.create(
          model="qwen4-max",
          messages=[{"role": "user", "content": "Summarize this document: " + long_text}],
          extra_body={
            "enable_thinking": False,
            "prompt_cache_options": {"mode": "implicit"},  # <-- Enables automatic caching
          },
        )
        return completion.usage.prompt_tokens_details

      for i in range(1, 3):
        details = ask()
        print(f"Request {i}: cache read {details.cached_tokens} tokens, cache write {details.cache_write_tokens} tokens")
      ```

      ```javascript title="Node.js" expandable
      import OpenAI from "openai";

      const client = new OpenAI({
        // If you have not configured the environment variable, replace the following line with: apiKey: "sk-xxx"
        apiKey: process.env.DASHSCOPE_API_KEY,
        // The following URL is for the Singapore region. Replace WorkspaceId with your actual workspace ID. URLs differ by region.
        baseURL: "https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1",
      });

      // A long document to reuse. The cached prefix must contain at least 1,024 tokens.
      const longText = "<Fixed long document>".repeat(400);

      async function ask() {
        const completion = await client.chat.completions.create({
          model: "qwen4-max",
          messages: [{ role: "user", content: "Summarize this document: " + longText }],
          enable_thinking: false,
          prompt_cache_options: { mode: "implicit" }, // <-- Enables automatic caching
        });
        return completion.usage.prompt_tokens_details;
      }

      async function main() {
        for (let i = 1; i <= 2; i++) {
          const details = await ask();
          console.log(`Request ${i}: cache read ${details.cached_tokens} tokens, cache write ${details.cache_write_tokens} tokens`);
        }
      }

      main().catch(console.error);
      ```

      ```bash title="curl" expandable
      # The following URL is for the Singapore region. Replace WorkspaceId with your actual workspace ID. URLs differ by region.
      # Replace <Fixed long document> with a long document of at least 1,024 tokens, and send the request twice within the validity period.
      curl -X POST "https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1/chat/completions" \
        -H "Authorization: Bearer $DASHSCOPE_API_KEY" \
        -H "Content-Type: application/json" \
        -d '{
          "model": "qwen4-max",
          "messages": [
            {"role": "user", "content": "Summarize this document: <Fixed long document>"}
          ],
          "enable_thinking": false,
          "prompt_cache_options": {"mode": "implicit"}
        }'
      ```
    </CodeGroup>
  </Tab>

  <Tab title="OpenAI compatible Responses">
    ```python title="Python" expandable
    import os
    from openai import OpenAI

    client = OpenAI(
        api_key=os.environ["DASHSCOPE_API_KEY"],
        base_url=os.environ["DASHSCOPE_BASE_URL"],
    )
    long_text = "Cache reference: Paris is the capital of France. " * 400

    for question in ["Summarize this document.", "Summarize this document."]:
        response = client.responses.create(
            model="qwen4-max",
            input=[{
                "role": "user",
                "content": [
                    {
                        "type": "input_text",
                        "text": long_text,
                    },
                    {"type": "input_text", "text": question},
                ],
            }],
            reasoning={"effort": "none"},
            max_output_tokens=128,
            extra_body={"prompt_cache_options": {"mode": "implicit", "ttl": "5m"}},
        )
        print(response.output_text)
        print(response.usage.model_dump())
    ```
  </Tab>

  <Tab title="Anthropic compatible">
    <CodeGroup dropdown>
      ```python title="Python" expandable
      import os
      import anthropic

      client = anthropic.Anthropic(
        # If you have not configured the environment variable, replace the following line with: api_key="sk-xxx"
        api_key=os.getenv("DASHSCOPE_API_KEY"),
        # The following URL is for the Singapore region. Replace WorkspaceId with your actual workspace ID. URLs differ by region.
        base_url="https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/apps/anthropic",
      )

      # A long document to reuse. The cached prefix must contain at least 1,024 tokens.
      long_text = "<Fixed long document>" * 400

      def ask():
        message = client.messages.create(
          model="qwen4-max",
          max_tokens=1024,
          messages=[{"role": "user", "content": "Summarize this document: " + long_text}],
          extra_body={"cache_control": {"type": "ephemeral"}},  # <-- Enables automatic caching at the top level of the request
        )
        return message.usage

      for i in range(1, 3):
        usage = ask()
        print(f"Request {i}: cache read {usage.cache_read_input_tokens} tokens, cache write {usage.cache_creation_input_tokens} tokens")
      ```

      ```javascript title="Node.js" expandable
      import Anthropic from "@anthropic-ai/sdk";

      const client = new Anthropic({
        // If you have not configured the environment variable, replace the following line with: apiKey: "sk-xxx"
        apiKey: process.env.DASHSCOPE_API_KEY,
        // The following URL is for the Singapore region. Replace WorkspaceId with your actual workspace ID. URLs differ by region.
        baseURL: "https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/apps/anthropic",
      });

      // A long document to reuse. The cached prefix must contain at least 1,024 tokens.
      const longText = "<Fixed long document>".repeat(400);

      async function ask() {
        const message = await client.messages.create({
          model: "qwen4-max",
          max_tokens: 1024,
          messages: [{ role: "user", content: "Summarize this document: " + longText }],
          cache_control: { type: "ephemeral" }, // <-- Enables automatic caching at the top level of the request
        });
        return message.usage;
      }

      async function main() {
        for (let i = 1; i <= 2; i++) {
          const usage = await ask();
          console.log(`Request ${i}: cache read ${usage.cache_read_input_tokens} tokens, cache write ${usage.cache_creation_input_tokens} tokens`);
        }
      }

      main().catch(console.error);
      ```

      ```bash title="curl" expandable
      # The following URL is for the Singapore region. Replace WorkspaceId with your actual workspace ID. URLs differ by region.
      # Replace <Fixed long document> with a long document of at least 1,024 tokens, and send the request twice within the validity period.
      curl -X POST "https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/apps/anthropic/v1/messages" \
        -H "Content-Type: application/json" \
        -H "x-api-key: $DASHSCOPE_API_KEY" \
        -d '{
          "model": "qwen4-max",
          "max_tokens": 1024,
          "cache_control": {"type": "ephemeral"},
          "messages": [
            {"role": "user", "content": "Summarize this document: <Fixed long document>"}
          ]
        }'
      ```
    </CodeGroup>
  </Tab>
</Tabs>

The output is similar to the following. The actual token counts depend on the document length:

```plaintext
Request 1: cache read 0 tokens, cache write 2048 tokens
Request 2: cache read 2048 tokens, cache write 0 tokens
```

The input of the second request is identical to that of the first request, so it reads the cache created by the first request.

### Set the cache TTL <span id="ttl" />

The default cache TTL is `5m` (5 minutes). You can also set it to `1h` (1 hour). See [Renewal rules](#ttl-rules).

<Tabs>
  <Tab title="OpenAI compatible Chat Completions">
    Set it in `prompt_cache_options.ttl` at the top level of the request. It applies to all breakpoints in the request:

    ```python title="Python"
    extra_body={
      "prompt_cache_options": {
        "mode": "implicit",
        "ttl": "1h",  # <-- Cache TTL is 1 hour
      },
    },
    ```

    If `prompt_cache_options.ttl` is not set, the `ttl` of the last `cache_control` marker in the request is used. If that marker has no `ttl`, or the request has no `cache_control` marker, the TTL is `5m`.

    TTL applies only to explicit cache. When you set `ttl`, also set a cache breakpoint or enable automatic caching.
  </Tab>

  <Tab title="OpenAI compatible Responses">
    Set the cache TTL in the top-level `prompt_cache_options.ttl`. Supports `5m` and `1h`; defaults to `5m`.

    ```python title="Python"
    extra_body={"prompt_cache_options": {"mode": "implicit", "ttl": "1h"}}
    ```
  </Tab>

  <Tab title="Anthropic compatible">
    When automatic caching is enabled, set `ttl` in the top-level `cache_control`. The default is `5m`:

    ```python title="Python"
    extra_body={"cache_control": {"type": "ephemeral", "ttl": "1h"}},  # <-- Cache TTL is 1 hour
    ```

    When you use cache breakpoints, set `ttl` in the `cache_control` of a content block:

    ```python title="Python"
    system=[
      {
        "type": "text",
        "text": long_text,
        "cache_control": {"type": "ephemeral", "ttl": "1h"},  # <-- Cache TTL is 1 hour
      }
    ],
    ```
  </Tab>
</Tabs>

#### Renewal rules <span id="ttl-rules" style={{ scrollMarginTop: "8rem" }} />

For the first request, or after the cache expires, the cache is created with the TTL of the current request. When a request hits a valid cache, renewal and billing follow these rules:

- **The later expiration time is kept, along with the higher tier.** The new expiration time is approximately the later of the original expiration time and the start of cache processing for the current request plus the current TTL. For example, a request at 12:03 that hits a 5m cache expiring at 12:05 extends the expiration to about 12:08. As another example, when a 5m request hits a valid 1h cache, the renewal is calculated based on 5m, but the cache keeps its 1h tier, and subsequent 1h requests within the validity period are still billed as cache reads.
- **When upgrading from 5m to 1h, the upgraded portion is billed as 1h cache creation.** When a 1h request hits a valid 5m cache, the hit portion is created again with a 1h TTL and is no longer billed as a read. If part of the prefix already has a valid 1h cache, that part is still billed as a read, and only the remaining portion and the new prefix are billed as creation. In all other cases (a 5m request hits a 5m cache, a 5m request hits a 1h cache, or a 1h request hits a 1h cache), the hit portion is billed as a read.

The validity period starts when cache processing for the current request begins. It is not added to the original expiration time and is not reset when the response ends. Response generation time counts toward the validity period, and the actual expiration time reserves a small amount of processing time.

The following example shows consecutive requests for the same cache, which was created with a 1h TTL at 12:00 and originally expires at 13:00:

| Request       | TTL of this request | Expiration before the request | Expiration after the request (approx.) | Billing and tier                                                                                                                            |
| ------------- | ------------------- | ----------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Sent at 12:20 | 5m                  | 13:00                         | 13:00                                  | Cache read. 12:25 is earlier than the original expiration, so the expiration stays the same. It is neither shortened nor extended to 13:20. |
| Sent at 12:58 | 5m                  | 13:00                         | 13:03                                  | Cache read. The expiration is extended to 5 minutes after this request starts, and the cache keeps its 1h tier.                             |
| Sent at 13:01 | 1h                  | 13:03                         | 14:01                                  | Cache read. The cache is already in the 1h tier, so no upgrade creation is incurred.                                                        |

The example above assumes serial requests with the same prefix. When multiple requests write to the same cache concurrently, they may overwrite each other, and the latest expiration time is not guaranteed to be kept.

## View cache usage <span id="usage" />

The `usage` in the response returns the number of tokens read from and written to the cache. For streaming output with the OpenAI compatible Chat Completions API, set `stream_options` to `{"include_usage": true}` and read the usage from the last chunk that contains `usage`.

<Note>
  Cache usage fields vary by model. kimi-k3.1-pro returns the full fields below; kimi-k3 does not return `cache_write_tokens` or cache write details grouped by TTL (`cache_creation`, `cache_write_tokens_details`). You can still view tokens read from the cache via `cached_tokens` (OpenAI-compatible) or `cache_read_input_tokens` (Anthropic-compatible).
</Note>

<Tabs>
  <Tab title="OpenAI compatible Chat Completions">
    The following is the `usage` when the cache is created for the first time (text-only input, non-thinking mode):

    ```json expandable
    {
      "usage": {
        "prompt_tokens": 2304,
        "completion_tokens": 128,
        "total_tokens": 2432,
        "prompt_tokens_details": {
          "text_tokens": 2304,
          "cached_tokens": 0,
          "cache_write_tokens": 2048,
          "cache_creation_input_tokens": 2048,
          "cache_type": "ephemeral",
          "cache_creation": {
            "ephemeral_5m_input_tokens": 2048,
            "ephemeral_1h_input_tokens": 0
          }
        },
        "completion_tokens_details": {}
      }
    }
    ```

| Field                                               | Description                                                                                                                                                            |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prompt_tokens`                                     | Total number of input tokens, including cache reads, cache writes, and input that does not use the cache. It is not reduced by cache hits.                             |
| `total_tokens`                                      | Sum of `prompt_tokens` and `completion_tokens`                                                                                                                         |
| `prompt_tokens_details.cached_tokens`               | Number of tokens read from the cache                                                                                                                                   |
| `prompt_tokens_details.cache_write_tokens`          | Number of tokens written to the cache                                                                                                                                  |
| `prompt_tokens_details.cache_creation_input_tokens` | Number of tokens written to the cache. Equals `cache_write_tokens`. Do not add the two together.                                                                       |
| `prompt_tokens_details.cache_type`                  | Type of the explicit cache. Always `ephemeral`.                                                                                                                        |
| `prompt_tokens_details.cache_creation`              | Number of tokens written to the cache by TTL. The sum of `ephemeral_5m_input_tokens` and `ephemeral_1h_input_tokens` equals the number of tokens written to the cache. |

    In the example above, the input that does not use the cache is 2304 − 0 − 2048 = 256 tokens. All cache fields are raw token counts and do not include billing multipliers. When you send a request with the same prefix again within the validity period, `cached_tokens` is 2048, `cache_write_tokens`, `cache_creation_input_tokens`, and both items in `cache_creation` are 0, and `prompt_tokens` is still 2304.

    Input details for images, audio, and video are returned based on the actual input. Output details such as thinking are returned based on the model and configuration. Fields that do not apply are omitted rather than returned as 0.
  </Tab>

  <Tab title="OpenAI compatible Responses">
    The top-level `prompt_cache_options` in the response returns the cache `mode` (`implicit` or `explicit`) and `ttl` (`5m` or `1h`). Cache usage is reported in `usage.input_tokens_details`. For streaming requests, read `response.usage` from the `response.completed` event; do not use the Chat Completions option `stream_options.include_usage`.

| Field                                                                           | Description                                                                    |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `input_tokens`                                                                  | All input tokens, including cache reads, cache writes, and uncached input.     |
| `input_tokens_details.cached_tokens`                                            | Tokens read from the cache.                                                    |
| `input_tokens_details.cache_write_tokens`                                       | Tokens written to the cache.                                                   |
| `input_tokens_details.cache_write_tokens_details.ttl_5m_tokens / ttl_1h_tokens` | Cache write tokens grouped by TTL. The two values sum to `cache_write_tokens`. |

    The following fields were returned by the Beijing test endpoint when creating a 5m cache for the first time. On the second request with the same prefix, `cached_tokens` is 4488, while `cache_write_tokens` and both TTL write fields are 0.

    ```json expandable
    {
      "prompt_cache_options": {
        "mode": "explicit",
        "ttl": "5m"
      },
      "usage": {
        "input_tokens": 4498,
        "input_tokens_details": {
          "cached_tokens": 0,
          "cache_write_tokens": 4488,
          "cache_write_tokens_details": {
            "ttl_5m_tokens": 4488,
            "ttl_1h_tokens": 0
          }
        },
        "output_tokens": 32,
        "output_tokens_details": {
          "reasoning_tokens": 32
        },
        "total_tokens": 4530
      }
    }
    ```

    Do not mix Responses `input_tokens_details` fields with Chat Completions `prompt_tokens_details` or Anthropic `cache_creation` fields.
  </Tab>

  <Tab title="Anthropic compatible">
    The following is the `usage` when the cache is created for the first time with automatic caching enabled and the TTL set to `1h`:

    ```json
    {
      "usage": {
        "input_tokens": 8,
        "output_tokens": 128,
        "cache_read_input_tokens": 0,
        "cache_creation_input_tokens": 2048,
        "cache_creation": {
          "ephemeral_5m_input_tokens": 0,
          "ephemeral_1h_input_tokens": 2048
        },
        "prompt_tokens_details": {
          "cached_tokens": 0
        }
      }
    }
    ```

| Field                                 | Description                                                                                          |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `input_tokens`                        | Number of input tokens that are neither read from nor written to the cache                           |
| `cache_read_input_tokens`             | Number of tokens read from the cache                                                                 |
| `cache_creation_input_tokens`         | Number of tokens written to the cache                                                                |
| `cache_creation`                      | Number of tokens written to the cache by TTL                                                         |
| `prompt_tokens_details.cached_tokens` | Number of tokens read from the cache. Equals `cache_read_input_tokens`. Do not add the two together. |

    The total number of input tokens is the sum of `input_tokens`, `cache_read_input_tokens`, and `cache_creation_input_tokens`, which is 8 + 0 + 2048 = 2056 in the example above.
  </Tab>
</Tabs>

## Best practices <span id="best-practices" />

- **Use automatic caching for multi-turn conversations.** The automatic breakpoint moves forward as the conversation grows, so you do not need to adjust breakpoints in each turn. If you use `previous_response_id` to continue a conversation in the Responses API, you can enable [session caching](/help/en/model-studio/context-cache#7fc35587e9byq) on each turn.
- **Put fixed content first.** Place content that does not change, such as system prompts, tool definitions, and reference documents, at the beginning of the input. Place content that changes in each request, such as timestamps and user questions, at the end.
- **Place manual breakpoints at the end of the fixed content.** Put questions that vary between requests after the breakpoint to avoid creating a separate cache entry for each question.
- **Append to the history instead of rewriting it.** Modifying, removing, or reordering earlier messages or tool definitions prevents later caches from being hit.
- **Use multiple breakpoints for content that changes at different frequencies.** For example, if tool definitions rarely change but reference documents are updated daily, set a breakpoint at the end of each.
- **Add breakpoints when a turn adds many content blocks.** Each breakpoint looks back up to 20 content blocks. If a turn adds more content than this range, add a breakpoint in the middle.
- **Choose the TTL based on the reuse interval.** Use `5m` for intervals of up to 5 minutes and `1h` for intervals longer than 5 minutes and up to 1 hour.
- **Monitor hits with the usage fields.** The cache hit rate equals the number of tokens read from the cache divided by the total number of input tokens. If the hit rate is low, check whether the prefix and breakpoint positions are stable.

## Billing <span id="billing" />

Cache breakpoints affect only how input tokens are billed. Output tokens are billed at the standard price.

| Input token type                           | Qwen4 series                                        | kimi-k3.1-pro, kimi-k3        |
| ------------------------------------------ | --------------------------------------------------- | ----------------------------- |
| Cache write, TTL 5m                        | Approximately 125% of the input token price         | 100% of the input token price |
| Cache write, TTL 1h                        | Approximately 200% of the input token price         | 200% of the input token price |
| Cache read                                 | See [Model pricing](/help/en/model-studio/model-pricing) | 10% of the input token price  |
| Neither read from nor written to the cache | Input token price                                   | Input token price             |

If the cached prefix of the current request contains an existing valid cache, the existing part is billed as a cache read, and only the new part is billed as a cache write. For billing when the TTL is upgraded from 5m to 1h, see [Renewal rules](#ttl-rules).

## Limits <span id="limits" />

- Qwen4 series, kimi-k3.1-pro, and kimi-k3 are supported.
- The cached prefix must contain at least 1,024 tokens. Shorter prefixes do not create a cache; the request succeeds, and cache write details grouped by TTL are omitted.
- Each request keeps at most the last 4 valid breakpoints. When automatic caching is enabled, the automatic breakpoint uses one of them.
- Using each breakpoint as an end point, the system looks back up to 20 content blocks. If the cache to hit is more than 20 content blocks away from the breakpoint, it cannot be hit.
- TTL can only be `5m` or `1h`.

## FAQ <span id="faq" />

### Q: Can a request hit the cache without any cache parameters? <span id="faq-no-params" />

Yes. Without cache parameters, the [implicit cache](/help/en/model-studio/context-cache#2317ea09cfxok) is used. The system automatically identifies common prefixes across requests, but hits are not guaranteed. To hit the cache reliably, set cache breakpoints or enable automatic caching.

### Q: Why does the cache validity period not change when I set only the TTL? <span id="faq-ttl-only" />

TTL applies only to explicit cache. If you set only `prompt_cache_options.ttl` in the OpenAI compatible Chat Completions API, the request uses the implicit cache. Add a manual breakpoint as well, or set `prompt_cache_options.mode` to `implicit`.

### Q: Does a 5m request that hits a 1h cache shorten the cache validity period? <span id="faq-5m-hit-1h" />

No. The new expiration time is the later of the original expiration time and the renewal time of the current request, and the cache keeps its 1h tier. For details, see [Renewal rules](#ttl-rules).