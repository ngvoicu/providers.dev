ChatCompletionLanguageRequest:
      required:
        - model
        - messages
      type: object
      properties:
        model:
          type: string
          description: >-
            The model code to be called. GLM-5.4, GLM-5.3, GLM-5.2, GLM-5.1 are
            the latest flagship model series, foundational models specifically
            designed for agent applications.
          example: glm-5.4
          default: glm-5.4
          enum:
            - glm-5.4
            - glm-5.3-flashx
            - glm-5.3-flash
            - glm-5.3-flashx-legal
            - glm-5.3
            - glm-5.2

        max_tokens:
          type: integer
          description: >-
            The maximum number of tokens for model output. All models support a
            maximum output length of 128K.
          example: 1024
          minimum: 1
          maximum: 131072
