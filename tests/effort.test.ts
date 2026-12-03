// The effort of an entry (src/core/effort.ts, API 1.28.0): the switch as the entry states it, the default by the order a
// hand correction, the provider's documentation, models.dev, and the APIs that state their own.
import { describe, expect, it } from "vitest";
import { defaultOf, effortFor, effortOf, type EffortInput } from "../src/core/effort.ts";

const of = (more: Partial<EffortInput>) => effortOf({ model: {}, provenance: [], origin: "upstream", upstreamDate: "2026-12-01", documented: null, ...more });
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
});
