ChatCompletionLanguageRequest:
      required:
        - model
        - messages
      type: object
      description: 语言模型请求，支持纯文本对话、工具调用和多模态内容（文本、图片、视频、文件）
      properties:
        model:
          type: string
          description: >-
            调用的模型代码。`GLM-5.4`
            是最新的旗舰模型系列，提供了复杂推理、超长上下文、极致推理速度；`GLM-5.4`、`GLM-5.3-Flash`
            系列支持视觉理解，具备卓越的多模态理解能力和工具调用能力。
          example: glm-5.4
          default: glm-5.4
          enum:
            - glm-5.4
            - glm-5.3
            - glm-5.3-flashx
            - glm-5.3-flashx-legal
            - glm-5.3-flash

        max_tokens:
          type: integer
          description: >-
            模型输出的最大令牌`token`数量限制。`GLM-5.4` `GLM-5.3` `GLM-5.2` `GLM-5.1` `GLM-5`
            `GLM-5-Turbo` `GLM-4.7`
            `GLM-4.6`系列、`GLM-5.3-Flash`系列、`GLM-5V-Turbo`最大支持`128K`输出长度，`GLM-4.5`系列最大支持`96K`输出长度，`GLM-4.6V`最大支持`32K`输出长度，`GLM-4.5V`、`GLM-4.1v`系列最大支持`16K`输出长度，`AutoGLM-Phone`最大支持`4K`输出长度，建议设置不小于`1024`。令牌是文本的基本单位，通常`1`个令牌约等于`0.75`个英文单词或`1.5`个中文字符。设置合适的`max_tokens`可以控制响应长度和成本，避免过长的输出。如果模型在达到`max_tokens`限制前完成回答，会自然结束；如果达到限制，输出可能被截断。

            默认值和最大值等更多详见 [max_tokens
            文档](/cn/guide/start/concept-param#max_tokens)
          example: 1024
          minimum: 1
          maximum: 131072
