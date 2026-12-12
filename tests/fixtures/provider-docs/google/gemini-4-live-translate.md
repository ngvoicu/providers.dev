> ## AI Agent Context
> - Full documentation index: https://aistudio.google.com/llms.txt
> - Gemini Docs MCP server (consistent live info): https://gemini-api-docs-mcp.dev
> - Coding agent skills & setup guide: https://aistudio.google.com/docs/coding-agents.md
> - Step-by-step agent setup instructions: https://aistudio.google.com/docs/agent-setup-prompt.md

# Gemini 4 Live Translate

Gemini 4 Live Translate (`gemini-4-live-translate`) is a real-time
speech-to-speech translation model on the [Gemini Live API](/docs/live-api). It
translates spoken conversations across more than 70 languages (4,900+ language
pairs) and cuts initial wait time roughly in half compared to Gemini 3.5 Live
Translate, starting in under two seconds.

By default, the model uses instant voice replication to mirror each speaker's
tone, pacing, and pitch. You can instead select a preset voice from the extended
voice library (over 2,000 preset voices) in `speechConfig` for a fixed output
voice across long sessions. Voices created via the Voices API
(`POST /v1beta/voices`) are not supported. Improved speaker echo handling also
helps the model ignore its own translated audio on speakers and wearables.

{% callout type="important" %}
  **Live API (WebSocket) and audio-only input:** `gemini-4-live-translate` is only
  available through the [Live API](/docs/live-api) (`BidiGenerateContent` /
  `BidiGenerateContentConstrained` over WebSockets) and accepts **audio input
  only**. Unary `generateContent`, `streamGenerateContent`, and the Interactions
  API are **not supported** and return `400`.

{% /callout %}

{% button href="https://aistudio.google.com/live?model=gemini-4-live-translate" variant="ais" %}
  Try in Google AI Studio

{% /button %}

## Documentation  {% id="documentation" %}

Read the [Live translation](/docs/live-api/live-translate) guide for setup,
voice selection, and configuration details.

## gemini-4-live-translate  {% id="gemini-4-live-translate" %}

{% table variant="model" %}
  * Property
  * Description

  ---

  *     {% section class="model-property" %}
  {% icon name="id_card" /%}Model code

    {% /section %}

  * `gemini-4-live-translate`

  ---

  *     {% section class="model-property" %}
  {% icon name="save" /%}Supported data types

    {% /section %}

  *     **Inputs** Audio (speech)

    **Output** Audio (translated speech) and Text (transcript)


  ---

  *     {% section class="model-property" %}
  {% icon name="token_auto" /%}Token and session limits{% sup %}[[*]](/docs/tokens){% /sup %}

    {% /section %}

  *     **Input token limit** 16,384

    **Output token limit** 32,768

    **Maximum session duration** 60 minutes (sends [`GoAway`](/docs/live-api/session-management#goaway-message) ~50 seconds before disconnect)

    **Client inactivity timeout** 120 seconds (closes with WebSocket `1008` / HTTP `409 ABORTED`, no `GoAway`; see [Session lifecycle](/docs/live-api/live-translate#session-lifecycle))


  ---

  *     {% section class="model-property" %}
  {% icon name="handyman" /%}Capabilities

    {% /section %}

  *     {% section class="three-column-grid" %}
  {% section %}
  [**Audio generation**](/docs/speech-generation)

  {% badge type="supported" /%}

  {% /section %}

  {% section %}
  [**Code execution**](/docs/code-execution)

  {% badge type="not-supported" /%}

  {% /section %}

  {% section %}
  [**Context caching**](/docs/caching)

  {% badge type="not-supported" /%}

  {% /section %}

  {% section %}
  [**File search**](/docs/file-search)

  {% badge type="not-supported" /%}

  {% /section %}

  {% section %}
  [**Function calling**](/docs/function-calling)

  {% badge type="not-supported" /%}

  {% /section %}

  {% section %}
  [**`generateContent`**](/api-reference/generate-content)

  {% badge type="not-supported" /%}

  {% /section %}

  {% section %}
  [**Grounding with Google Maps**](/docs/maps-grounding)

  {% badge type="not-supported" /%}

  {% /section %}

  {% section %}
  [**Grounding with Google Search**](/docs/google-search)

  {% badge type="not-supported" /%}

  {% /section %}

  {% section %}
  [**Image generation**](/docs/image-generation)

  {% badge type="not-supported" /%}

  {% /section %}

  {% section %}
  [**Interactions API**](/docs/interactions-overview)

  {% badge type="not-supported" /%}

  {% /section %}

  {% section %}
  [**Live API**](/docs/live-api)

  {% badge type="supported" /%}

  {% /section %}

  {% section %}
  [**Live translation**](/docs/live-api/live-translate)

  {% badge type="supported" /%}

  {% /section %}

  {% section %}
  [**Structured outputs**](/docs/structured-output)

  {% badge type="not-supported" /%}

  {% /section %}

  {% section %}
  [**Thinking**](/docs/thinking)

  {% badge type="not-supported" /%}

  {% /section %}

  {% section %}
  [**URL context**](/docs/url-context)

  {% badge type="not-supported" /%}

  {% /section %}

    {% /section %}


  ---

  *     {% section class="model-property" %}
  {% icon name="speed" /%}Consumption options

    {% /section %}

  *     {% section class="three-column-grid" %}
  {% section %}
  [**Batch API**](/docs/batch-api)

  {% badge type="not-supported" /%}

  {% /section %}

  {% section %}
  [**Flex inference**](/docs/flex-inference)

  {% badge type="not-supported" /%}

  {% /section %}

  {% section %}
  [**Priority inference**](/docs/priority-inference)

  {% badge type="not-supported" /%}

  {% /section %}

    {% /section %}


  ---

  *     {% section class="model-property" %}
  {% icon name="123" /%}Versions

    {% /section %}

  *     Read the [model version patterns](/docs/models#model-versions) for more details.

    *   Stable: `gemini-4-live-translate`


  ---

  *     {% section class="model-property" %}
  {% icon name="calendar_month" /%}Latest update

    {% /section %}

  * December 2026

  ---

  *     {% section class="model-property" %}
  {% icon name="paid" /%}Pricing

    {% /section %}

  * See [Pricing](/docs/models/gemini-4-live-translate#pricing) below and
    [Rate limits](/docs/rate-limits#gemini-4-live-translate).
{% /table %}

## Pricing  {% id="pricing" %}

{% tabs %}
  {% tab title="Standard" %}
  {% table %}
  * Feature
  * Free Tier
  * Paid Tier, per 1M tokens in USD

  ---

  * Input price
  * Free of charge
  * $3.50 or $0.0053/min{% sup %}*{% /sup %} (audio)

  ---

  * Output price
  * Free of charge
  * $21.00 or $0.0315/min{% sup %}*{% /sup %} (audio)

  ---

  * Used to improve our products
  * [Yes](/docs/terms)
  * [No](/docs/terms)
  {% /table %}

  {% /tab %}

{% /tabs %}

{% sup %}*{% /sup %} Billing is based on total input and output audio token
consumption, calculated at a rate of 25 tokens per second of audio, equating to
an effective price of approximately $0.0368 per minute.

## Migrating from Gemini 3.5 Live Translate  {% id="migrating" %}

Gemini 4 Live Translate is a drop-in upgrade from
[`gemini-3.5-live-translate-preview`](/docs/models/gemini-3.5-live-translate-preview).
Token pricing is unchanged, and Tier 2 and Tier 3 TPM limits increase.

*   **Model string:** Replace `gemini-3.5-live-translate-preview` with
    `gemini-4-live-translate`. No other code changes are required.
*   **Optional extended voice library:** Keep instant voice replication
    (default) or set `speechConfig` with a preset voice name from the extended
    voice library (`GET /v1beta/voices?type=prebuilt`) for a fixed output voice.
    Voices created via the Voices API are not supported. See
    [Choosing a voice for translated audio](/docs/live-api/live-translate#choosing-a-voice).
