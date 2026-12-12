# qwen4-max (latest model)
  <Tab title="Singapore">
    Deployment scope: International / Global

    <table style={{ display: "table", tableLayout: "fixed", width: "100%", overflowWrap: "anywhere" }}><colgroup><col style={{ width: "25%" }} /><col style={{ width: "25%" }} /><col style={{ width: "25%" }} /><col style={{ width: "25%" }} /></colgroup><thead><tr><th style={{ verticalAlign: "top" }}><p>Capability</p></th><th style={{ verticalAlign: "top" }}><p>Support status</p></th><th style={{ verticalAlign: "top" }}><p>Capability</p></th><th style={{ verticalAlign: "top" }}><p>Support status</p></th></tr></thead><tbody><tr><td style={{ verticalAlign: "top" }}><p>Input Modality</p></td><td style={{ verticalAlign: "top" }}><p>Text, Image, Video</p></td><td style={{ verticalAlign: "top" }}><p>Output Modality</p></td><td style={{ verticalAlign: "top" }}><p>Text</p></td></tr><tr><td style={{ verticalAlign: "top" }}><p>Streaming output</p></td><td style={{ verticalAlign: "top" }}><p>Supported</p></td><td style={{ verticalAlign: "top" }}><p>Deep thinking</p></td><td style={{ verticalAlign: "top" }}><p>Supported</p></td></tr><tr><td style={{ verticalAlign: "top" }}><p>Parallel tool calls</p></td><td style={{ verticalAlign: "top" }}><p>Supported</p></td><td style={{ verticalAlign: "top" }}><p>Web search</p></td><td style={{ verticalAlign: "top" }}><p>Supported</p></td></tr><tr><td style={{ verticalAlign: "top" }}><p>Prefix completion</p></td><td style={{ verticalAlign: "top" }}><p>Supported</p></td><td style={{ verticalAlign: "top" }}><p>Function Calling</p></td><td style={{ verticalAlign: "top" }}><p>Supported</p></td></tr><tr><td style={{ verticalAlign: "top" }}><p>Chain-of-thought summarization and encryption</p></td><td style={{ verticalAlign: "top" }}><p>Supported</p></td><td style={{ verticalAlign: "top" }}><p>OpenAI Chat Completions, Responses, Anthropic Messages, DashScope</p></td><td style={{ verticalAlign: "top" }}><p>Supported</p></td></tr><tr><td style={{ verticalAlign: "top" }}><p>Structured output (JSON Object, JSON Schema)</p></td><td style={{ verticalAlign: "top" }}><p>Supported</p></td><td style={{ verticalAlign: "top" }}><p>Explicit cache, implicit cache</p></td><td style={{ verticalAlign: "top" }}><p>Supported</p></td></tr><tr><td style={{ verticalAlign: "top" }}><p>Batch inference</p></td><td style={{ verticalAlign: "top" }}><p>Not supported</p></td><td style={{ verticalAlign: "top" }}><p>Model fine-tuning</p></td><td style={{ verticalAlign: "top" }}><p>Not supported</p></td></tr><tr><td style={{ verticalAlign: "top" }}><p>Model deployment</p></td><td style={{ verticalAlign: "top" }}><p>Not supported</p></td><td style={{ verticalAlign: "top" }}><p /></td><td style={{ verticalAlign: "top" }}><p /></td></tr></tbody></table>
  </Tab>
## Rate Limit & Context
<table style={{ display: "table", tableLayout: "fixed", width: "100%", overflowWrap: "anywhere" }}><colgroup><col style={{ width: "25%" }} /><col style={{ width: "25%" }} /><col style={{ width: "25%" }} /><col style={{ width: "25%" }} /></colgroup><thead><tr><th style={{ verticalAlign: "top" }}><p>Parameter</p></th><th style={{ verticalAlign: "top" }}><p>Token</p></th><th style={{ verticalAlign: "top" }}><p>Parameter</p></th><th style={{ verticalAlign: "top" }}><p>Token</p></th></tr></thead><tbody><tr><td style={{ verticalAlign: "top" }}><p>Maximum Input</p></td><td style={{ verticalAlign: "top" }}><p>991,808</p></td><td style={{ verticalAlign: "top" }}><p>Maximum Output</p></td><td style={{ verticalAlign: "top" }}><p>131,072</p></td></tr><tr><td style={{ verticalAlign: "top" }}><p>Maximum Input (thinking mode)</p></td><td style={{ verticalAlign: "top" }}><p>983,616</p></td><td style={{ verticalAlign: "top" }}><p>Maximum Output (thinking mode)</p></td><td style={{ verticalAlign: "top" }}><p>262,144</p></td></tr><tr><td style={{ verticalAlign: "top" }}><p>Context Length</p></td><td style={{ verticalAlign: "top" }}><p>1,000,000</p></td><td style={{ verticalAlign: "top" }}><p>Maximum Chain-of-Thought</p></td><td style={{ verticalAlign: "top" }}><p>262,144</p></td></tr></tbody></table>
## Model Price
<Tabs>
  <Tab title="Singapore">
    <table style={{ display: "table", tableLayout: "fixed", width: "100%", overflowWrap: "anywhere" }}>
      <colgroup>
        <col style={{ width: "14.285714%" }} />

        <col style={{ width: "14.285714%" }} />

        <col style={{ width: "14.285714%" }} />

        <col style={{ width: "14.285714%" }} />

        <col style={{ width: "14.285714%" }} />

        <col style={{ width: "14.285714%" }} />

        <col style={{ width: "14.285714%" }} />
      </colgroup>

      <thead>
        <tr>
          <th style={{ verticalAlign: "top" }}>
            <strong>Model ID</strong>
          </th>

          <th style={{ verticalAlign: "top" }}>
            <strong>Service Deployment Scope</strong>
          </th>

          <th style={{ verticalAlign: "top" }}>
            <strong>Pattern</strong>
          </th>

          <th style={{ verticalAlign: "top" }}>
            <strong>Input tokens per request</strong>
          </th>

          <th style={{ verticalAlign: "top" }}>
            <strong>Input unit price (per million tokens)</strong>
          </th>

          <th style={{ verticalAlign: "top" }}>
            <strong>Output unit price (per million tokens)</strong>

            > <strong>Chain-of-thought + response</strong>
          </th>

          <th style={{ verticalAlign: "top" }}>
            <strong>Free quota</strong>[(Note)](/help/en/model-studio/new-free-quota#591f3dfedfyzj)

            <sup>Validity: within 90 days from the date of Model Studio activation, model release, or application approval (whichever is later)</sup>
          </th>
        </tr>
      </thead>

      <tbody>
        <tr>
          <td style={{ verticalAlign: "top" }}>
            qwen4-max

            > [Cache unit price (per million tokens)](/help/en/model-studio/explicit-cache-qwen4#billing)
          </td>

          <td style={{ verticalAlign: "top" }}>
            International
          </td>

          <td style={{ verticalAlign: "top" }}>
            Non-thinking and thinking modes
          </td>

          <td style={{ verticalAlign: "top" }}>
            0\<Token≤1M
          </td>

          <td style={{ verticalAlign: "top" }}>
            \$1.5
          </td>

          <td style={{ verticalAlign: "top" }}>
            \$4.5
          </td>

          <td style={{ verticalAlign: "top" }}>
            1 million tokens
          </td>
        </tr>

        <tr>
          <td style={{ verticalAlign: "top" }}>
            qwen4-max

            > [Cache unit price (per million tokens)](/help/en/model-studio/explicit-cache-qwen4#billing)
          </td>

          <td style={{ verticalAlign: "top" }}>
            Global
          </td>

          <td style={{ verticalAlign: "top" }}>
            Non-thinking and thinking modes
          </td>

          <td style={{ verticalAlign: "top" }}>
            0\<Token≤1M
          </td>

          <td style={{ verticalAlign: "top" }}>
            \$1.413
          </td>

          <td style={{ verticalAlign: "top" }}>
            \$4.24
          </td>

          <td style={{ verticalAlign: "top" }}>
            -
          </td>
        </tr>
      </tbody>
    </table>
  </Tab>
## Rate limits
  <Tab title="Singapore">
    **International deployment scope**

    <table style={{ display: "table", tableLayout: "fixed", width: "100%", overflowWrap: "anywhere" }}><colgroup><col style={{ width: "25.00%" }} /><col style={{ width: "25.00%" }} /><col style={{ width: "25.00%" }} /><col style={{ width: "25.00%" }} /></colgroup><thead style={{ verticalAlign: "top" }}><tr><th style={{ verticalAlign: "top" }}><p><strong>Monthly Model Studio spending:</strong></p></th><th style={{ verticalAlign: "top" }}><p><strong>Level 1 (Current) ≤\$8,000</strong></p></th><th style={{ verticalAlign: "top" }}><p><strong>Level 2 \$8,000\~\$140,000</strong></p></th><th style={{ verticalAlign: "top" }}><p><strong>Level 3 >\$140,000</strong></p></th></tr><tr><th style={{ verticalAlign: "top" }}><p><strong>Supported models</strong></p></th><th colSpan={3} style={{ verticalAlign: "top" }}><p><strong>TPM rate limit tiers</strong></p></th></tr></thead><tbody><tr><td style={{ verticalAlign: "top" }}><p><strong>qwen4-max</strong></p></td><td style={{ verticalAlign: "top" }}><p>5,000,000</p></td><td style={{ verticalAlign: "top" }}><p>10,000,000</p></td><td style={{ verticalAlign: "top" }}><p>20,000,000</p></td></tr></tbody></table>
