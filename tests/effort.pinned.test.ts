// The default effort of named models, and the page each is read on.
import { expect, it } from "vitest";
import { summaries } from "./published-rows.ts";

const effort = (ref: string) => summaries.get(ref)!.effort;

it("takes models.dev's default for the lab's own Kimi K3.1 Pro and Gemini 3.8 Flash, and none for OpenCode Go's Kimi", () => {
  expect(effort("opencode-go/kimi-k3.1-pro")).toMatchObject({ default: null, default_from: null });
  expect(effort("moonshotai/kimi-k3.1-pro")).toMatchObject({ default: "max", default_from: { source: "models.dev" } });
  expect(effort("google/gemini-3.8-flash")).toMatchObject({ default: "medium", default_from: { source: "models.dev" } });
});

it("cites the Google page that states each Gemini default", () => {
  for (const [model, level] of Object.entries({
    "gemini-helium": "high", "gemini-4-neon": "high", "gemini-4-hydrogen": "high", "gemini-4-carbon": "medium",
    "gemini-nano-banana-3": "medium", "gemini-4-live": "minimal", "gemini-live-1": "minimal",
  })) {
    const path = model === "gemini-4-live" || model === "gemini-live-1" ? `models/${model}` : "thinking";
    expect(effort(`google/${model}`), model).toMatchObject({
      default: level, default_from: { source: "provider-docs", evidence_url: `https://aistudio.google.com/docs/${path}` },
    });
  }
});

it("gives each OpenAI default its own model's page, and each plan default its plan's page", () => {
  for (const model of ["gpt-6-luna", "gpt-6-sol", "gpt-6.1-sol", "gpt-6.1-terra"]) expect(effort(`openai/${model}`).default_from?.evidence_url, model).toBe(`https://developers.openai.com/api/docs/models/${model}`);
  for (const plan of ["kimi-code-plan-cn", "kimi-code-plan-global"]) {
    for (const [model, value] of [["k3", "high"], ["k3-256k", "high"], ["k3.1-pro", "high"], ["k3.1-pro-highspeed", "high"], ["kimi-for-coding", "max"]]) {
      expect(effort(`${plan}/${model}`), `${plan}/${model}`).toMatchObject({ default: value, default_from: { source: "providers.dev", evidence_url: "https://www.kimi.com/code/docs/en/kimi-code/models.html#effort-mapping-and-routing-rules" } });
    }
  }
  for (const plan of ["alibaba-token-plan", "alibaba-token-plan-cn"]) expect(effort(`${plan}/qwen4-max`)).toMatchObject({ default: "high", default_from: { evidence_url: "https://docs.qwencloud.com/developer-guides/getting-started/latest-model" } });
  for (const ref of ["minimax-coding-plan/MiniMax-M3.1-Flash", "zai-coding-plan/glm-5.4", "volcengine-coding-plan/kimi-k3.1-pro", "zhipuai-coding-plan/glm-5.3"]) expect(effort(ref), ref).toMatchObject({ default: null, default_from: null });
});
