// The check of an entry's description against the entry itself (tests/description-claims.ts), on the texts that once
// stood on a subscription's entry and said what only the lab's API offers. The published entries are checked in
// data-hygiene.pinned.test.ts.
import { describe, expect, it } from "vitest";
import type { PublishedModel } from "../src/core/schema.ts";
import { contradictions, entryFacts, isOurs, type EntryFacts } from "./description-claims.ts";

const facts = (stated: Partial<EntryFacts>): EntryFacts => ({ window: null, input: null, output: null, levels: null, canDisable: null, ...stated });

const HELIUM = "Google's fast, efficient Gemini model for high-volume workloads, parallel subagents and everyday coding, with five thinking levels and a 1M-token context window";
const NEON = "Google's Gemini 4 model for fast, frontier-level coding, knowledge work and science workflows, with four thinking levels and a 1M-token context window";
const GLM_5_2 = "Open flagship GLM for long-horizon coding agents and million-token context work";
const GLM_5_4 = "Multimodal GLM flagship model for coding, agents, and complex project delivery";
const DEEPSEEK = "DeepSeek V4 Pro snapshot with million-token context and support for thinking and non-thinking modes";

describe("a lab's text on a subscription that offers less", () => {
  it("Antigravity: a 1M-token window it does not state, and five thinking levels where it has four", () => {
    const antigravity = facts({ levels: ["low", "medium", "high", "xhigh"] });
    expect(contradictions(HELIUM, antigravity)).toEqual([
      `"1M-token", but the window is not stated`,
      `"five thinking levels", but the levels are low, medium, high, xhigh`,
    ]);
    expect(contradictions(NEON, antigravity)).toEqual([`"1M-token", but the window is not stated`]);
  });

  it("devin/glm-5-2: a million-token context on 200,000 tokens; its 1M variant may say so", () => {
    expect(contradictions(GLM_5_2, facts({ window: 200_000, input: ["text"], levels: ["none", "max"] }))).toEqual([`"million-token", but the window is 200000`]);
    expect(contradictions(GLM_5_2, facts({ window: 1_000_000, input: ["text"], levels: ["none", "max"] }))).toEqual([]);
  });

  it("devin/glm-5-4: multimodal where it takes text only", () => {
    expect(contradictions(GLM_5_4, facts({ window: 1_048_576, input: ["text"] }))).toEqual([`"Multimodal", but the input is text`]);
    expect(contradictions(GLM_5_4, facts({ window: 1_048_576, input: ["text", "image"] }))).toEqual([]);
  });

  it("devin/deepseek-v4-pro: a non-thinking mode where every level thinks", () => {
    const devin = facts({ window: 1_048_576, input: ["text"], levels: ["high", "max"] });
    expect(contradictions(DEEPSEEK, devin)).toEqual([`"non-thinking", but the levels are high, max`]);
    expect(contradictions(DEEPSEEK, { ...devin, levels: ["none", "high", "max"] })).toEqual([]);
    expect(contradictions(DEEPSEEK, { ...devin, canDisable: true })).toEqual([]);
    expect(contradictions(DEEPSEEK, { ...devin, levels: null, canDisable: false })).toEqual([`"non-thinking", but thinking has no off switch`]);
  });
});

describe("what is read as a claim", () => {
  it("a window of about a million tokens, however it is written, from 900,000 up", () => {
    for (const text of ["a 1M context window", "1M-token context", "1M input tokens", "a 1 million context window", "a 1,048,576-token context window", "one million tokens of context"]) {
      expect(contradictions(text, facts({ window: 899_999 })), text).toHaveLength(1);
      expect(contradictions(text, facts({ window: 943_719 })), text).toEqual([]);
    }
  });

  it("a window of several million tokens, against as many", () => {
    for (const text of ["a 2M-token context", "2M input tokens", "a 2 million context window", "a 2-million-token context window", "2,097,152 tokens"]) {
      expect(contradictions(text, facts({ window: 1_048_576 })), text).toHaveLength(1);
      expect(contradictions(text, facts({ window: 2_097_152 })), text).toEqual([]);
    }
    expect(contradictions("a 1.5M-token context", facts({ window: 1_048_576 }))).toEqual([`"1.5M-token", but the window is 1048576`]);
  });

  it("a window of thousands of tokens, where the text names the context, the window or the input", () => {
    for (const [text, claim] of [
      ["a 200K context window", "200K context"], ["with 200k context", "200k context"], ["a 200K-token context window", "200K-token context"], ["a 200K window", "200K window"],
      ["200K input tokens", "200K input tokens"], ["200K tokens of context", "200K tokens of context"], ["a 200,000-token shared context window", "200,000-token shared context"],
      ["a context window of 200K tokens", "context window of 200K"], ["context is up to 200,000 tokens", "context is up to 200,000"], ["a 200,000-token input limit", "200,000-token input"],
      ["a 200K input window", "200K input window"], ["a 200K input limit", "200K input limit"], ["200,000-token inputs", "200,000-token inputs"], ["200K tokens of inputs", "200K tokens of inputs"],
      ["a context window of 200K, with vision", "context window of 200K"], ["a context window of 200,000, shared with the output", "context window of 200,000"], ["its context is 200K.", "context is 200K"],
    ] as const) {
      expect(contradictions(text, facts({ window: 128_000 })), text).toEqual([`"${claim}", but the window is 128000`]);
      expect(contradictions(text, facts({ window: 200_000 })), text).toEqual([]);
      expect(contradictions(text, facts({})), text).toEqual([`"${claim}", but the window is not stated`]);
    }
    // 1,024 tokens to a K or 1,000: a text may say either.
    for (const [text, window] of [["a 128K context window", 131_072], ["a 256K context window", 262_144], ["a 262K context window", 262_144], ["a 131K context window", 128_000]] as const) {
      expect(contradictions(text, facts({ window })), text).toEqual([]);
    }
  });

  it("a number of millions whole, not its last thousands", () => {
    for (const text of ["a context window of 1,048,576 tokens", "a 1,048,576-token input limit"]) {
      expect(contradictions(text, facts({ window: 200_000 })), text).toEqual([`"${text.match(/1,048,576[- ]tokens?/)![0]}", but the window is 200000`]);
      expect(contradictions(text, facts({ window: 1_048_576 })), text).toEqual([]);
    }
  });

  it("every window and every count of levels of a text, not only the first", () => {
    const text = "a 200K context window, or a 1M-token context window and 2M input tokens on request, with four thinking levels, or six reasoning levels";
    expect(contradictions(text, facts({ window: 200_000, levels: ["low", "medium", "high", "max"] }))).toEqual([
      `"1M-token", but the window is 200000`, `"2M input tokens", but the window is 200000`, `"six reasoning levels", but the levels are low, medium, high, max`,
    ]);
    expect(contradictions("a 1M context window. The 1M context window is shared", facts({ window: 200_000 }))).toHaveLength(1);
    // The same text again gives the same answer.
    expect(contradictions(text, facts({ window: 200_000 }))).toEqual(contradictions(text, facts({ window: 200_000 })));
  });

  it("no window in a price, in an output, in a size of picture or in a count of parameters", () => {
    for (const text of [
      "$3 per million tokens", "$3 per 1M tokens", "$3 per 1 million tokens", "$3 per 1M input tokens", "$3/1M tokens", "$3 / 1M tokens", "$3/million tokens", "$0.25/1M input tokens",
      "$3 per 200K input tokens", "$3 per 200,000 input tokens", "$3/200K input tokens", "$3 / 200K input tokens", "$3 per 200K-token context",
      "a 300M-parameter model", "up to 384,000 output tokens", "384K max output", "capped at 384K tokens so it responds", "4K output", "2K regeneration", "2,560-dimensional vectors",
    ]) for (const window of [200_000, null]) expect(contradictions(text, facts({ window })), text).toEqual([]);
  });

  it("a kind of input, alone or in a list, each against the entry's input", () => {
    const image = facts({ input: ["text", "image"], output: ["text"] });
    expect(contradictions("with native audio understanding", image)).toEqual([`"native audio", but the input is text, image`]);
    expect(contradictions("with text, image, and video input", image)).toEqual([`"text, image, and video input", but the input is text, image`]);
    expect(contradictions("with text and image input", image)).toEqual([]);
    expect(contradictions("with image input", facts({ input: ["text"] }))).toEqual([`"image input", but the input is text`]);
    const text = facts({ input: ["text"] });
    for (const list of ["image and text input", "image, video and text inputs", "text/image input", "PDF or text input"]) expect(contradictions(`with ${list}`, text), list).toEqual([`"${list}", but the input is text`]);
    // A video model's native audio is what it makes, not what it takes.
    expect(contradictions("Multimodal video model with native audio", facts({ input: ["text"], output: ["video"] }))).toEqual([]);
  });

  it("vision, where neither images nor video go in", () => {
    for (const text of ["Qwen vision-language model for documents", "A small MoE with vision and tool calling", "Coding model with visual understanding"]) {
      expect(contradictions(text, facts({ input: ["text"] })), text).toHaveLength(1);
      expect(contradictions(text, facts({ input: ["text", "image"] })), text).toEqual([]);
      expect(contradictions(text, facts({ input: ["text", "video"] })), text).toEqual([]);
    }
    expect(contradictions("A model for visual design, under human supervision", facts({ input: ["text"] }))).toEqual([]);
  });

  it("nothing in a kind of input the text denies", () => {
    for (const text of ["Text only, no image input", "with no image or audio input", "without vision", "does not support image input", "a non-multimodal model", "no native audio"]) {
      expect(contradictions(text, facts({ input: ["text"] })), text).toEqual([]);
    }
    expect(contradictions("no audio input, but image input", facts({ input: ["text"] }))).toEqual([`"image input", but the input is text`]);
  });

  it("a count of levels, with or without none among them", () => {
    const levels = ["none", "low", "medium", "high"];
    for (const text of ["three thinking levels", "four reasoning effort levels", "4 reasoning levels"]) expect(contradictions(text, facts({ levels })), text).toEqual([]);
    expect(contradictions("Six reasoning levels", facts({ levels }))).toEqual([`"Six reasoning levels", but the levels are none, low, medium, high`]);
  });

  it("nothing where the entry does not state the fact, but for the window", () => {
    expect(contradictions(`${GLM_5_4}, with image input, five thinking levels and a non-thinking mode`, facts({}))).toEqual([]);
  });
});

describe("whose description is checked", () => {
  const entry = (extension: object) => ({ id: "m", name: "M", providers_dev: { origin: "upstream", inherited: null, provenance: [], ...extension } }) as unknown as PublishedModel;

  it("that of an entry we add, with or without another it names, and one an override sets; not models.dev's own", () => {
    expect(isOurs(entry({ origin: "added", inherited: { from: "lab/m", fields: ["description"] } }))).toBe(true);
    expect(isOurs(entry({ origin: "added" }))).toBe(true);
    expect(isOurs(entry({ provenance: [{ path: "description", op: "set" }] }))).toBe(true);
    expect(isOurs(entry({ provenance: [{ path: "limit.context", op: "set" }] }))).toBe(false);
    expect(isOurs(entry({}))).toBe(false);
  });
});

describe("an entry's facts", () => {
  const entry = (own: object, measured: number | null = null) => ({
    id: "m", name: "M", cost: { text: { input: { price: 3 }, output: { price: 15 } } },
    ...own, providers_dev: { limits: { input_window: { measured_tokens: measured } } },
  }) as unknown as PublishedModel;
  const window = (value: number) => ({ limits: { input_window: { value, source: "models.dev" as const, date: null } } }) as unknown as Parameters<typeof entryFacts>[1];

  it("takes the whole context where the reading gives the input's share of it, and a measurement before both", () => {
    const split = { limit: { context: 1_000_000, input: 850_000 } };
    expect(entryFacts(entry(split), window(850_000)).window).toBe(1_000_000);
    expect(entryFacts(entry(split, 400_000), window(400_000)).window).toBe(400_000);
    expect(entryFacts(entry({}), window(200_000)).window).toBe(200_000);
    expect(entryFacts(entry({}), {}).window).toBeNull();
  });

  it("reads input, output and levels from the reading, and the off switch from the entry; leaves the price alone", () => {
    const model = entry({ capabilities: { reasoning: { supported: true, toggle: false } } });
    const before = structuredClone(model);
    expect(entryFacts(model, { modalities: { input: ["text"], output: ["text"] }, effort_levels: ["high"] })).toEqual({ window: null, input: ["text"], output: ["text"], levels: ["high"], canDisable: false });
    expect(model).toEqual(before);
  });
});
