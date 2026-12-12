> ## AI Agent Context
> - Full documentation index: https://aistudio.google.com/llms.txt
> - Gemini Docs MCP server (consistent live info): https://gemini-api-docs-mcp.dev
> - Coding agent skills & setup guide: https://aistudio.google.com/docs/coding-agents.md
> - Step-by-step agent setup instructions: https://aistudio.google.com/docs/agent-setup-prompt.md

# Gemini Transcribe 1

Gemini Transcribe 1 (`gemini-transcribe-1`) transcribes pre-recorded audio up to
8 hours long across up to 93 languages. It supports word-level timestamps,
speaker diarization (up to 8 speakers), custom vocabulary (up to 1,000 terms),
and Smart transcription with voice editing.

For real-time streaming over WebSockets, use
[Gemini Transcribe Live 1](/docs/models/gemini-transcribe-live-1)
(`gemini-transcribe-live-1`).

{% button href="https://aistudio.google.com/prompts/new_chat?model=gemini-transcribe-1" variant="ais" %}
  Try in Google AI Studio

{% /button %}

## Documentation  {% id="documentation" %}

See the [Audio transcription](/docs/transcribe) guide for setup, API examples,
and configuration options, and [Pricing](/docs/models/gemini-transcribe-1#pricing)
for billing details.

## gemini-transcribe-1  {% id="gemini-transcribe-1" %}

{% table variant="model" %}
  * Property
  * Description

  ---

  *     {% section class="model-property" %}
  {% icon name="id_card" /%}Model code

    {% /section %}

  * `gemini-transcribe-1`

  ---

  *     {% section class="model-property" %}
  {% icon name="save" /%}Supported data types

    {% /section %}

  *     **Inputs** Audio (up to 8 hours)

    **Output** Text, Word annotations (timestamps and speaker labels)


  ---

  *     {% section class="model-property" %}
  {% icon name="token_auto" /%}Token and audio limits{% sup %}[[*]](/docs/tokens){% /sup %}

    {% /section %}

  *     **Input token limit** 1,048,576

    **Output token limit** 262,144

    **Audio duration limit** Up to 8 hours per request for transcription and word-level timestamps. Up to 15 minutes per request when speaker diarization is enabled.


  ---

  *     {% section class="model-property" %}
  {% icon name="handyman" /%}Capabilities

    {% /section %}

  *     {% section class="three-column-grid" %}
  {% section %}
  [**Audio transcription**](/docs/transcribe)

  {% badge type="supported" /%}

  {% /section %}

  {% section %}
  [**Speaker diarization**](/docs/transcribe#speaker-diarization)

  {% badge type="supported" /%}

  {% /section %}

  {% section %}
  [**Word-level timestamps**](/docs/transcribe#word-timestamps)

  {% badge type="supported" /%}

  {% /section %}

  {% section %}
  [**Custom vocabulary**](/docs/transcribe#custom-vocabulary)

  {% badge type="supported" /%}

  {% /section %}

  {% section %}
  [**Smart transcription**](/docs/transcribe#transcription-modes)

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
  [**Grounding with Google Search**](/docs/google-search)

  {% badge type="not-supported" /%}

  {% /section %}

  {% section %}
  [**Image generation**](/docs/image-generation)

  {% badge type="not-supported" /%}

  {% /section %}

  {% section %}
  [**Live API**](/docs/live-api)

  {% badge type="not-supported" /%}

  {% /section %}

  {% section %}
  [**Thinking**](/docs/thinking)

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

    *     Stable: `gemini-transcribe-1`


  ---

  *     {% section class="model-property" %}
  {% icon name="calendar_month" /%}Latest update

    {% /section %}

  * December 2026

  ---

  *     {% section class="model-property" %}
  {% icon name="paid" /%}Pricing

    {% /section %}

  * See [Pricing](/docs/models/gemini-transcribe-1#pricing) below and
    [Rate limits](/docs/rate-limits#gemini-transcribe-1).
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
  * $1.25 or $0.0019/min{% sup %}*{% /sup %} (audio)

  ---

  * Output price
  * Free of charge
  * $7.50 or $0.0013/min{% sup %}*{% /sup %} (text)

  ---

  * Used to improve our products
  * [Yes](/docs/terms)
  * [No](/docs/terms)
  {% /table %}

  {% /tab %}

{% /tabs %}

{% sup %}*{% /sup %} Estimated pricing is based on 25 audio tokens per second
for input and 175 text tokens per minute for output, for an effective blended
rate of approximately $0.0032 per min ($0.19 per hour) for Gemini Transcribe 1.

## Feature support and limitations  {% id="feature-support-and-limitations" %}

| Feature | Support | Notes |
| :--- | :--- | :--- |
| Language auto-detection | Up to 93 languages | Supports multilingual audio and code-switching. |
| Audio duration | Up to 8 hours | Single-request limit for transcription and word-level timestamps. |
| Word-level timestamps | Up to 8 hours | Requires `verbatim` mode (`VERBATIM` in `generateContent`). |
| Speaker diarization | Up to 8 speakers | Supported on recordings up to 15 minutes. Requires `verbatim` mode. |
| Custom vocabulary | Up to 1,000 terms | Biases recognition toward domain terms, acronyms, and proper nouns. Works with diarization and word-level timestamps. |
| Smart transcription and voice editing | Supported | Formats transcripts and supports spoken edits with optional `source_text` (up to 64 KiB). Incompatible with diarization and timestamps. |

## Migrating from Gemini 3.5 Transcribe  {% id="migrating" %}

Gemini Transcribe 1 is a drop-in upgrade from
[`gemini-3.5-transcribe`](/docs/models/gemini-3.5-transcribe) using the same
request schema:

*   **Model string:** Replace `gemini-3.5-transcribe` with `gemini-transcribe-1`.
*   **Longer audio:** Transcription and word-level timestamps now support up to
    8 hours per request.
*   **Speaker diarization:** Supports up to 8 speakers on recordings up to
    15 minutes. For longer audio, disable diarization or split into segments of
    15 minutes or less.
*   **Custom vocabulary:** Supports up to 1,000 terms in `custom_vocabulary`.

## Supported languages  {% id="supported-languages" %}

Gemini Transcribe 1 supports automatic language detection and code-switching
across up to 93 languages, including the following BCP-47 locales:

| Language | BCP-47 code | Language | BCP-47 code |
| :--- | :--- | :--- | :--- |
| Afrikaans | `af-ZA` | Japanese | `ja-JP` |
| Amharic | `am-ET` | Javanese | `jv-ID` |
| Arabic (Egypt) | `ar-EG` | Kabuverdianu | `kea-CV` |
| Armenian | `hy-AM` | Kannada | `kn-IN` |
| Assamese | `as-IN` | Kazakh | `kk-KZ` |
| Azerbaijani | `az-AZ` | Korean | `ko-KR` |
| Belarusian | `be-BY` | Kyrgyz | `ky-KG` |
| Bengali (Bangladesh) | `bn-BD` | Latvian | `lv-LV` |
| Bengali (India) | `bn-IN` | Lingala | `ln-CD` |
| Bosnian | `bs-BA` | Lithuanian | `lt-LT` |
| Bulgarian | `bg-BG` | Macedonian | `mk-MK` |
| Bulgarian (Aromanian) | `rup-BG` | Malay | `ms-MY` |
| Burmese | `my-MM` | Malayalam | `ml-IN` |
| Cantonese (Traditional) | `yue-Hant-HK` | Maltese | `mt-MT` |
| Catalan | `ca-ES` | Mandarin Chinese (Simplified) | `cmn-Hans-CN` |
| Cebuano | `ceb` | Marathi | `mr-IN` |
| Central Khmer | `km-KH` | Mongolian | `mn-MN` |
| Croatian | `hr-HR` | Nepali | `ne-NP` |
| Czech | `cs-CZ` | Norwegian | `nb-NO` |
| Danish | `da-DK` | Oriya | `or-IN` |
| Dutch | `nl-NL` | Polish | `pl-PL` |
| English (Great Britain) | `en-GB` | Portuguese (Brazil) | `pt-BR` |
| English (India) | `en-IN` | Portuguese (Portugal) | `pt-PT` |
| English (United States) | `en-US` | Punjabi | `pa-IN` |
| Estonian | `et-EE` | Punjabi (Gurmukhi script) | `pa-Guru-IN` |
| Farsi | `fa-IR` | Romanian | `ro-RO` |
| Filipino | `fil-PH` | Russian | `ru-RU` |
| Finnish | `fi-FI` | Serbian | `sr-RS` |
| French | `fr-FR` | Sindhi (Arabic script) | `sd-Arab-IN` |
| Galician | `gl-ES` | Slovak | `sk-SK` |
| Georgian | `ka-GE` | Slovenian | `sl-SI` |
| German | `de-DE` | Spanish (Latin America) | `es-419` |
| Greek | `el-GR` | Spanish (United States) | `es-US` |
| Gujarati | `gu-IN` | Swahili (Kenya) | `sw-KE` |
| Hausa | `ha-NG` | Swedish | `sv-SE` |
| Hebrew | `he-IL` | Tajik | `tg-TJ` |
| Hindi | `hi-IN` | Telugu | `te-IN` |
| Hungarian | `hu-HU` | Thai | `th-TH` |
| Icelandic | `is-IS` | Turkish | `tr-TR` |
| Indonesian | `id-ID` | Ukrainian | `uk-UA` |
| Italian | `it-IT` | Uzbek | `uz-UZ` |
| Vietnamese | `vi-VN` |  |  |
