import { describe, expect, it } from "vitest";
import { BOUNDS } from "../src/core/calc.ts";
import { DEFAULT_WORKLOAD, PRESETS, entryApiPath, parseEntryId, parseQuery, toQuery } from "../src/core/calc-url.ts";

describe("8. the URL (src/core/calc-url.ts)", () => {
  it("parses empty query to defaults with zero notices", () => {
    expect(parseQuery("")).toEqual({
      entries: [],
      preset: null,
      scenario: { workload: DEFAULT_WORKLOAD, chosen: {}, basis: "measured", through: null },
      notices: [],
    });
    expect(parseQuery("?")).toEqual(parseQuery(""));
    expect(toQuery(parseQuery(""))).toBe("");
  });

  it("accepts ids containing /, :, @, ~, ., _, - and capitals, both literal and encoded", () => {
    const ids = [
      "anthropic/claude-opus-5-5",
      "openrouter/anthropic/claude-opus-5.5",
      "openrouter/google/gemini-4-carbon:free",
      "vertex.ai/Model_Name@20261207~beta",
      "a/b/c/d",
    ];
    for (const id of ids) {
      expect(parseEntryId(id), id).not.toBeNull();
      const literal = parseQuery(`?entry=${id}`);
      const encoded = parseQuery(`?entry=${encodeURIComponent(id)}`);
      expect(literal.notices).toEqual([]);
      expect(literal.entries).toEqual([id]);
      expect(encoded).toEqual(literal);
      const api = entryApiPath(id);
      expect(api).toMatch(/^\/api\/v2\/entries\//);
      expect(api).not.toContain("..");
    }
    expect(entryApiPath("openrouter/google/gemini-4:free")).toBe("/api/v2/entries/openrouter/google/gemini-4%3Afree");
  });

  it("refuses malformed entry ids including .., ., empty segments, bad provider, whitespace and >128 chars", () => {
    const bad = [
      "",
      "anthropic",
      "anthropic/",
      "/claude",
      "Anthropic/claude",
      "bad_provider/claude",
      "-bad/claude",
      `${"a".repeat(41)}/model`,
      `anthropic/${"m".repeat(129)}`,
      "anthropic/../secret",
      "anthropic/foo/../bar",
      "anthropic/./bar",
      "anthropic/.",
      "anthropic/..",
      "anthropic/foo//bar",
      "anthropic/foo/",
      "anthropic/model name",
      "anthropic/model+name",
      "anthropic/model%20name",
      "anthropic/model#frag",
      "anthropic/model?q=1",
      " anthropic/claude",
      "anthropic/claude ",
    ];
    for (const raw of bad) {
      expect(parseEntryId(raw), JSON.stringify(raw)).toBeNull();
      expect(entryApiPath(raw), JSON.stringify(raw)).toBeNull();
      const parsed = parseQuery(`?entry=${encodeURIComponent(raw)}`);
      expect(parsed.entries).toEqual([]);
      expect(parsed.notices).toEqual([`entry=${raw}`]);
    }
  });

  it("limits compare to at most two unique valid entries distinct from entry", () => {
    const q = [
      "entry=anthropic/claude-opus-5-5",
      "compare=anthropic/claude-opus-5-5",
      "compare=openai/gpt-6.2-sol",
      "compare=openai/gpt-6.2-sol",
      "compare=meta/muse-ember-1.0",
      "compare=apiko/claude-opus-5-5",
      "compare=bad/../id",
    ].join("&");
    const parsed = parseQuery(q);
    expect(parsed.entries).toEqual([
      "anthropic/claude-opus-5-5",
      "openai/gpt-6.2-sol",
      "meta/muse-ember-1.0",
    ]);
    expect(parsed.notices).toEqual([
      "compare=anthropic/claude-opus-5-5",
      "compare=openai/gpt-6.2-sol",
      "compare=apiko/claude-opus-5-5",
      "compare=bad/../id",
    ]);
  });

  it("applies every preset and lets explicit numbers override without losing preset id", () => {
    for (const preset of PRESETS) {
      const parsed = parseQuery(`?preset=${preset.id}`);
      expect(parsed.notices).toEqual([]);
      expect(parsed.preset).toBe(preset.id);
      expect(parsed.scenario.workload).toEqual(preset.workload);
      expect(toQuery(parsed)).toBe(`preset=${preset.id}`);
    }
    const overridden = parseQuery("?preset=hourly&turns=12&prompt=250000");
    expect(overridden.notices).toEqual([]);
    expect(overridden.scenario.workload.turns).toBe(12);
    expect(overridden.scenario.workload.prompt).toBe(250000);
    expect(overridden.scenario.workload.gap_s).toBe(3600);
    expect(toQuery(overridden)).toBe("preset=hourly&prompt=250000&turns=12");
  });

  it("strictly refuses out-of-bounds, leading-zero, negative, float, exponent, comma and padded integers without clamping", () => {
    const invalidNums = ["", "01", "00", "-1", "+10", "1.5", "1e4", "10,000", " 10", "10 ", "abc", "100000000"];
    for (const raw of invalidNums) {
      const parsed = parseQuery(`?turns=${encodeURIComponent(raw)}`);
      expect(parsed.scenario.workload.turns).toBe(DEFAULT_WORKLOAD.turns);
      expect(parsed.notices).toEqual([`turns=${raw}`]);
    }
    const paramMap = [
      ["prompt", "prompt"],
      ["new", "fresh"],
      ["out", "output"],
      ["turns", "turns"],
      ["gap", "gap_s"],
      ["burst", "burst"],
      ["within", "within_s"],
    ] as const;
    for (const [param, field] of paramMap) {
      const [min, max] = BOUNDS[field];
      // Min accepted (when burst <= turns; default turns is 10 so min 1 works).
      const atMin = parseQuery(`?${param}=${min}`);
      expect(atMin.notices, `${param}=${min}`).toEqual([]);
      expect(atMin.scenario.workload[field]).toBe(min);
      // Max accepted (for burst also raise turns to max).
      const atMax = parseQuery(param === "burst" ? `?turns=${max}&burst=${max}` : `?${param}=${max}`);
      expect(atMax.notices, `${param}=${max}`).toEqual([]);
      expect(atMax.scenario.workload[field]).toBe(max);
      // Above max refused, never clamped.
      const over = parseQuery(`?${param}=${max + 1}`);
      expect(over.scenario.workload[field]).toBe(DEFAULT_WORKLOAD[field]);
      expect(over.notices).toContain(`${param}=${max + 1}`);
      // Below min refused when min > 0.
      if (min > 0) {
        const under = parseQuery(`?${param}=${min - 1}`);
        expect(under.scenario.workload[field]).toBe(DEFAULT_WORKLOAD[field]);
        expect(under.notices).toContain(`${param}=${min - 1}`);
      }
    }
  });

  it("refuses burst above turns (both explicit and via preset interaction)", () => {
    const explicit = parseQuery("?turns=4&burst=5");
    expect(explicit.scenario.workload.turns).toBe(4);
    expect(explicit.scenario.workload.burst).toBe(1);
    expect(explicit.notices).toEqual(["burst=5"]);

    const viaPreset = parseQuery("?preset=break&turns=3");
    expect(viaPreset.scenario.workload.turns).toBe(3);
    expect(viaPreset.scenario.workload.burst).toBe(1);
    expect(viaPreset.notices).toEqual(["burst=5"]);
  });

  it("refuses unknown, repeated single-value, and malformed enum/request parameters", () => {
    const q = [
      "unknown=1",
      "turns=5",
      "turns=6",
      "preset=weekly",
      "growth=shrink",
      "basis=guessed",
      "batch=true",
      "option=body.foo",
      "tier=bad tier",
      "region=<script>",
      "billing=",
      "through=bad/client",
    ].join("&");
    const parsed = parseQuery(q);
    expect(parsed.scenario.workload).toEqual(DEFAULT_WORKLOAD);
    expect(parsed.scenario.basis).toBe("measured");
    expect(parsed.scenario.through).toBeNull();
    expect(parsed.scenario.chosen).toEqual({});
    expect(parsed.notices).toEqual([
      "unknown=1",
      "preset=weekly",
      "turns=5",
      "turns=6",
      "growth=shrink",
      "basis=guessed",
      "through=bad/client",
      "tier=bad tier",
      "region=<script>",
      "billing=",
      "option=body.foo",
      "batch=true",
    ]);
  });

  it("round-trips canonical queries in exact parameter order and strips defaults", () => {
    const canonical = [
      "entry=openrouter%2Fanthropic%2Fclaude-opus-5.5",
      "compare=openai%2Fgpt-6.2-sol",
      "compare=claude-subscription%2Fclaude-sonnet-5-5",
      "preset=break",
      "prompt=200000",
      "new=4000",
      "out=2000",
      "turns=12",
      "gap=3600",
      "burst=4",
      "within=90",
      "growth=append",
      "basis=documented",
      "through=agent%2Bcliproxyapi",
      "tier=fast",
      "region=us",
      "billing=included",
      "option=cache%3Aexplicit",
      "batch=1",
    ].join("&");
    const parsed = parseQuery(`?${canonical}`);
    expect(parsed.notices).toEqual([]);
    expect(parsed.scenario.through).toBe("agent+cliproxyapi");
    expect(parsed.scenario.chosen).toEqual({
      service_tier: "fast",
      region: "us",
      billing_mode: "included",
      request_option: "cache:explicit",
      batch: true,
    });
    expect(toQuery(parsed)).toBe(canonical);

    // Defaults omitted on serialization.
    const withDefaults = parseQuery("?entry=anthropic/claude-opus-5-5&prompt=100000&growth=fixed&basis=measured&tier=standard&region=global&batch=0");
    expect(withDefaults.notices).toEqual([]);
    expect(withDefaults.scenario.chosen).toEqual({ service_tier: "standard", region: "global", batch: false });
    expect(toQuery(withDefaults)).toBe("entry=anthropic%2Fclaude-opus-5-5");
  });

  it("handles malformed percent-encoding and fuzzed inputs without throwing or violating bounds", () => {
    const fuzz = [
      "?entry=%E0%A4%A",
      "?%FF=%FE",
      "?&&===&entry=&compare=",
      "?prompt=999999999999999999999999999999",
      "?turns=Infinity&gap=NaN&burst=-0&within=0x10",
      "?entry=anthropic/claude%00null",
      "?through=agent+cliproxyapi", // unencoded '+' becomes space -> strictly refused
      `?${"a=1&".repeat(50)}entry=anthropic/claude-opus-5-5`,
    ];
    for (const s of fuzz) {
      const res = parseQuery(s);
      const w = res.scenario.workload;
      expect(w.prompt).toBeGreaterThanOrEqual(BOUNDS.prompt[0]);
      expect(w.prompt).toBeLessThanOrEqual(BOUNDS.prompt[1]);
      expect(w.turns).toBeGreaterThanOrEqual(BOUNDS.turns[0]);
      expect(w.turns).toBeLessThanOrEqual(BOUNDS.turns[1]);
      expect(w.burst).toBeLessThanOrEqual(w.turns);
      expect(res.entries.length).toBeLessThanOrEqual(3);
      expect(res.notices.length).toBeGreaterThan(0);
    }
  });
});
