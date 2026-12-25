// The published request blocks as they are today: how many each provider has, and what Claude models' blocks state.
import { describe, expect, it } from "vitest";
import { get, providerReadings } from "./v3-published.ts";

describe("the published request blocks", () => {
  it("are as many on each provider and API as its documentation speaks for", () => {
    const count = (provider: string, api: "messages" | "responses" | "chat-completions") =>
      providerReadings(provider).readings.filter(({ model, request }) => request?.[api] && !/^claude-(opus|sonnet)-5-6$/.test(model)).length;
    expect([count("anthropic", "messages"), count("claude-subscription", "messages"), count("openai", "responses"), count("moonshotai", "chat-completions"), count("moonshotai-cn", "chat-completions")])
      .toEqual([16, 14, 37, 6, 6]);
  });

  it("tell Opus 4.5 from Opus 4.6 on the Messages API: adaptive thinking and between_tools, as the Thinking table states", () => {
    const messages = (provider: string, id: string) => get(`${provider}/${id}`).request!.messages!;
    for (const provider of ["anthropic", "claude-subscription"]) {
      expect(messages(provider, "claude-opus-4-5-20251101")).toMatchObject({ thinking_types: { adaptive: false, enabled: true, between_tools: false, disabled: true }, temperature: true });
      expect(messages(provider, "claude-opus-4-6")).toMatchObject({ thinking_types: { adaptive: true, enabled: true, between_tools: false, disabled: true }, temperature: true });
      expect(messages(provider, "claude-opus-5-5")).toMatchObject({ thinking_types: { adaptive: true, enabled: false, between_tools: false, disabled: false }, temperature: false });
    }
    expect(messages("claude-subscription", "claude-opus-4-6").source).toBe("providers.dev");
  });
});
