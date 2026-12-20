// The effort of an entry (src/core/effort.ts, API 1.28.0): the switch as the entry states it, the default by the order a
// hand correction, the provider's documentation, models.dev, and the APIs that state their own.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "./helpers.ts";
import { defaultOf, effortFor, effortOf, evidenceFor, FIRST_PARTY_APIS, type EffortInput } from "../src/core/effort.ts";

const INDEX = join(ROOT, "data", "published", "site", "data", "index.json");
const of = (more: Partial<EffortInput>) => effortOf({ model: {}, provenance: [], origin: "upstream", importedDate: "2026-12-01", documented: null, provider: "google", modelId: "m", stated: null, ...more });
const MODELS_DEV = { source: "models.dev", date: "2026-12-01", evidence_url: "https://models.dev" };

describe("effortOf", () => {
  it("states nothing where the entry states nothing: no switch is filled in, no default guessed", () => {
    expect(of({}).effort).toEqual({ updates: null, default: null, default_from: null, apis: [] });
    expect(of({ origin: "added" }).effort).toEqual({ updates: null, default: null, default_from: null, apis: [] });
  });

  it("reads an effort default only: a toggle or a budget states no effort", () => {
    expect(defaultOf({ reasoning: { default: { type: "effort", value: "medium" } } })).toBe("medium");
    expect(defaultOf({ reasoning: { default: { value: "high" } } })).toBe("high");
    expect(defaultOf({ reasoning: { default: { type: "toggle", value: true } } })).toBeNull();
    expect(defaultOf({ reasoning: { default: { type: "budget", value: "8000" } } })).toBeNull();
    expect(defaultOf({ reasoning: { default: { type: "effort", value: "" } } })).toBeNull();
  });

  it("takes models.dev's default with its date, and the entry's switch", () => {
    const model = { capabilities: { effort_updates: false, reasoning: { default: { type: "effort", value: "high" } } } };
    expect(of({ model }).effort).toEqual({ updates: false, default: "high", default_from: MODELS_DEV, apis: [] });
  });

  it("lists an API that states its own switch or default, with the entry's value where it states one only", () => {
    const model = {
      capabilities: { effort_updates: false, reasoning: { default: { type: "effort", value: "medium" } } },
      api: { messages: { capabilities: { effort_updates: true } }, "chat-completions": { capabilities: {} }, responses: { capabilities: { reasoning: { default: { type: "effort", value: "low" } } } } },
    };
    const { effort } = of({ model });
    expect(effort.apis).toEqual([
      { api: "messages", updates: true, default: "medium", default_from: MODELS_DEV },
      { api: "responses", updates: false, default: "low", default_from: MODELS_DEV },
    ]);
    expect(effortFor(effort, "messages")).toEqual({ updates: true, default: "medium" });
    expect(effortFor(effort, "chat-completions")).toEqual({ updates: false, default: "medium" });
    expect(effortFor(effort, null)).toEqual({ updates: false, default: "medium" });
  });

  it("a hand correction comes first, with its newest evidence", () => {
    const model = { capabilities: { reasoning: { default: { type: "effort", value: "medium" } } } };
    const provenance = [
      { path: "capabilities.cache.explicit.ttl", evidence: [{ url: "https://example.com/cache", date: "2026-12-05" }] },
      { path: "capabilities.reasoning.default.value", evidence: [{ url: "https://example.com/a", date: "2026-12-01" }, { url: "https://example.com/b", date: "2026-12-03" }] },
    ];
    expect(of({ model, provenance }).effort.default_from).toEqual({ source: "providers.dev", date: "2026-12-03", evidence_url: "https://example.com/b" });
    // A correction that added the whole reasoning object holds the default too.
    expect(of({ model, provenance: [{ path: "capabilities.reasoning", evidence: [{ url: "https://example.com/c", date: "2026-12-02" }] }] }).effort.default_from?.source).toBe("providers.dev");
    // A correction elsewhere leaves the default to models.dev.
    expect(of({ model, provenance: [provenance[0]!] }).effort.default_from).toEqual(MODELS_DEV);
  });

  it("the provider's documentation comes before models.dev, and says where the two differ", () => {
    const model = { capabilities: { reasoning: { default: { type: "effort", value: "medium" } } } };
    const documented = { value: "high", date: "2026-12-03", evidence_url: "https://example.com/effort" };
    const made = of({ model, documented });
    expect(made.effort.default).toBe("high");
    expect(made.effort.default_from).toEqual({ source: "provider-docs", date: "2026-12-03", evidence_url: "https://example.com/effort" });
    expect(made.differs).toEqual({ documented: "high", entry: "medium" });
    expect(of({ model, documented: { ...documented, value: "medium" } }).differs).toBeNull();
    // Where the entry states none, the documentation gives it.
    expect(of({ documented }).effort).toMatchObject({ default: "high", default_from: { source: "provider-docs" } });
  });

  it("takes models.dev's default on a lab's own API only: never on a reseller, a gateway, a cloud, a subscription or a plan", () => {
    const model = { capabilities: { effort_updates: false, reasoning: { default: { type: "effort", value: "max" } } }, api: { responses: { capabilities: { reasoning: { default: { type: "effort", value: "high" } } } } } };
    // The catalog classes OpenCode Go as api (it uses a key); it is a subscription and on no list of labs' own APIs.
    for (const provider of ["opencode-go", "openrouter", "google-vertex", "kimi-code-plan-global", "alibaba-token-plan", "amazon-bedrock"]) {
      expect(FIRST_PARTY_APIS.has(provider), provider).toBe(false);
      // The switch is the entry's as published; the default, the entry's or an API's own, is nobody's.
      expect(of({ model, provider }).effort, provider).toEqual({ updates: false, default: null, default_from: null, apis: [] });
    }
    for (const provider of ["google", "moonshotai", "alibaba", "zhipuai"]) expect(of({ model, provider }).effort.default, provider).toBe("max");
    expect(of({ model, provider: "moonshotai" }).effort.apis).toEqual([{ api: "responses", updates: false, default: "high", default_from: MODELS_DEV }]);
    // A plan's own source still gives it: a hand correction, the documentation.
    const provenance = [{ path: "capabilities.reasoning.default.value", evidence: [{ url: "https://plan.example/models", date: "2026-12-03" }] }];
    expect(of({ model, provider: "kimi-code-plan-global", provenance }).effort).toMatchObject({ default: "max", default_from: { source: "providers.dev", evidence_url: "https://plan.example/models" } });
    expect(of({ model, provider: "alibaba-token-plan", documented: { value: "high", date: "2026-12-03", evidence_url: "https://plan.example/effort" } }).effort.default_from?.source).toBe("provider-docs");
  });

  it("an override's statement of the default comes first, on a plan as on an API, with its own evidence", () => {
    const model = { capabilities: { reasoning: { default: { type: "effort", value: "high" } } } };
    const stated = { value: "high", evidence: [{ url: "https://www.kimi.com/code/docs/en/kimi-code/models.html#effort-mapping-and-routing-rules", date: "2026-12-03" }] };
    expect(of({ model, provider: "kimi-code-plan-global", modelId: "k3", stated }).effort).toEqual({ updates: null, default: "high", default_from: { source: "providers.dev", date: "2026-12-03", evidence_url: stated.evidence[0]!.url }, apis: [] });
    // It is published where the entry states none, and above models.dev where it states another.
    expect(of({ provider: "alibaba-token-plan", stated }).effort.default).toBe("high");
    expect(of({ model, stated: { ...stated, value: "max" } }).effort.default).toBe("max");
  });

  it("names the evidence of the entry: of the newest items, the one whose address names the model, else the first", () => {
    const rule = [
      { url: "https://developers.openai.com/api/docs/models/gpt-6.1-terra", date: "2026-12-03" },
      { url: "https://developers.openai.com/api/docs/models/gpt-6.1-sol", date: "2026-12-03" },
      { url: "https://developers.openai.com/api/docs/models/gpt-6-sol", date: "2026-12-03" },
      { url: "https://developers.openai.com/api/docs/guides/reasoning#reasoning-mode", date: "2026-12-03" },
    ];
    expect(evidenceFor(rule, "gpt-6-sol").evidence_url).toBe("https://developers.openai.com/api/docs/models/gpt-6-sol");
    expect(evidenceFor(rule, "gpt-6.1-sol").evidence_url).toBe("https://developers.openai.com/api/docs/models/gpt-6.1-sol");
    expect(evidenceFor(rule, "gpt-6.1-terra").evidence_url).toBe("https://developers.openai.com/api/docs/models/gpt-6.1-terra");
    // No page of its own: the first of the newest. A newer item comes before one that names the model.
    expect(evidenceFor(rule, "gpt-6-luna").evidence_url).toBe("https://developers.openai.com/api/docs/models/gpt-6.1-terra");
    expect(evidenceFor([...rule, { url: "https://example.com/later", date: "2026-12-04" }], "gpt-6-sol")).toEqual({ source: "providers.dev", date: "2026-12-04", evidence_url: "https://example.com/later" });
    expect(evidenceFor([{ url: "https://example.com/undated" }], "m")).toEqual({ source: "providers.dev", date: null, evidence_url: null });
    // The same choice through a correction of the entry.
    const model = { capabilities: { reasoning: { default: { type: "effort", value: "medium" } } } };
    const provenance = [{ path: "capabilities.reasoning.default.type", evidence: rule }];
    expect(of({ model, provenance, modelId: "gpt-6-sol" }).effort.default_from?.evidence_url).toBe("https://developers.openai.com/api/docs/models/gpt-6-sol");
  });
});

describe("the effort the build publishes", () => {
  const index = existsSync(INDEX) ? (JSON.parse(readFileSync(INDEX, "utf8")) as { entries: Array<{ ref: string; provider: string; effort: { default: string | null; default_from: { source: string; evidence_url: string | null } | null } }> }) : null;
  const effort = (ref: string) => index!.entries.find((one) => one.ref === ref)!.effort;

  it.skipIf(!index)("names models.dev for a default on a lab's own API only; OpenCode Go's Kimi K3.1 Pro is unknown", () => {
    expect(index!.entries.filter((one) => !FIRST_PARTY_APIS.has(one.provider) && one.effort.default_from?.source === "models.dev").map((one) => one.ref)).toEqual([]);
    expect(effort("opencode-go/kimi-k3.1-pro")).toMatchObject({ default: null, default_from: null });
    expect(effort("moonshotai/kimi-k3.1-pro")).toMatchObject({ default: "max", default_from: { source: "models.dev" } });
    expect(effort("google/gemini-3.8-flash")).toMatchObject({ default: "medium", default_from: { source: "models.dev" } });
  });

  it.skipIf(!index)("cites the Google page that states each Gemini default", () => {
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

  it.skipIf(!index)("gives each OpenAI default its own model's page, and each plan default its plan's page", () => {
    for (const model of ["gpt-6-luna", "gpt-6-sol", "gpt-6.1-sol", "gpt-6.1-terra"]) expect(effort(`openai/${model}`).default_from?.evidence_url, model).toBe(`https://developers.openai.com/api/docs/models/${model}`);
    for (const plan of ["kimi-code-plan-cn", "kimi-code-plan-global"]) {
      for (const [model, value] of [["k3", "high"], ["k3-256k", "high"], ["k3.1-pro", "high"], ["k3.1-pro-highspeed", "high"], ["kimi-for-coding", "max"]]) {
        expect(effort(`${plan}/${model}`), `${plan}/${model}`).toMatchObject({ default: value, default_from: { source: "providers.dev", evidence_url: "https://www.kimi.com/code/docs/en/kimi-code/models.html#effort-mapping-and-routing-rules" } });
      }
    }
    for (const plan of ["alibaba-token-plan", "alibaba-token-plan-cn"]) expect(effort(`${plan}/qwen4-max`)).toMatchObject({ default: "high", default_from: { evidence_url: "https://docs.qwencloud.com/developer-guides/getting-started/latest-model" } });
    for (const ref of ["minimax-coding-plan/MiniMax-M3.1-Flash", "zai-coding-plan/glm-5.4", "volcengine-coding-plan/kimi-k3.1-pro", "zhipuai-coding-plan/glm-5.3"]) expect(effort(ref), ref).toMatchObject({ default: null, default_from: null });
  });
});
