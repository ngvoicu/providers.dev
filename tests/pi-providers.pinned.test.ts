// Which providers Pi's catalog and models.dev have today, against the lines of data/authored/pi-providers.yaml. An import
// may add or drop one: the build warns, and the routes stay the file's lines (tests/pi-providers.test.ts).
import { describe, expect, it } from "vitest";
import { piProviders } from "../src/core/pi-providers.ts";
import { repositoryPiProviders } from "./repository-pi-providers.ts";

describe("the repository's Pi providers", () => {
  const input = repositoryPiProviders();
  const { providers, issues } = piProviders(input);

  it("has a line for each of Pi's 44 providers and no other, every one matched, with no warning", () => {
    expect(providers.map((provider) => provider.pi_provider)).toEqual(input.facts!.map((fact) => fact.pi_provider));
    expect(providers).toHaveLength(44);
    expect(issues).toEqual([]);
  });

  it("writes the eight pairings Pi's ids do not give as authored lines", () => {
    const route = (id: string) => providers.find((provider) => provider.pi_provider === id)!.api_key;
    expect(Object.fromEntries(["fireworks", "together", "vercel-ai-gateway", "kimi-coding", "zai-coding-cn", "ant-ling", "qwen-token-plan", "qwen-token-plan-cn"]
      .map((id) => [id, [route(id)?.match, route(id)?.providers]]))).toEqual({
      fireworks: ["authored", ["fireworks-ai"]],
      together: ["authored", ["togetherai"]],
      "vercel-ai-gateway": ["authored", ["vercel"]],
      "kimi-coding": ["authored", ["kimi-code-plan-cn"]],
      "zai-coding-cn": ["authored", ["zhipuai-coding-plan"]],
      "ant-ling": ["authored", ["bailing"]],
      "qwen-token-plan": ["authored", ["alibaba-token-plan"]],
      "qwen-token-plan-cn": ["authored", ["alibaba-token-plan-cn"]],
    });
  });
});
