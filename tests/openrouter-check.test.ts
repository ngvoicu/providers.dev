// Offline unit tests for the read-only OpenRouter price drift check (src/core/openrouter-check.ts and
// scripts/lib/openrouter-check.ts). Uses in-memory/temp fixtures and stubbed fetch only — zero network requests.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkOpenRouter,
  formatUsdPerMillion,
  openrouterCheckHeadline,
  openrouterCheckSummary,
  openrouterCheckWarnings,
  parseOpenRouterPayload,
  parseUsdPerTokenToPerMillion,
  type PublishedOpenRouterEntry,
} from "../src/core/openrouter-check.ts";
import {
  OPENROUTER_BUILT,
  parseOpenRouterArgs,
  runOpenRouterCheck,
  shouldSkipOpenRouterCheck,
} from "../scripts/lib/openrouter-check.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "openrouter-check-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function publishedEntry(
  id: string,
  rates: Partial<Record<"input" | "output" | "cache_read" | "cache_write", number>>,
  options?: {
    status?: string | null;
    billing?: string;
    extraRules?: NonNullable<NonNullable<PublishedOpenRouterEntry["providers_dev"]["pricing"]>["rules"]>;
  },
): PublishedOpenRouterEntry {
  const rules: NonNullable<NonNullable<PublishedOpenRouterEntry["providers_dev"]["pricing"]>["rules"]> = [];
  for (const [meter, amount] of Object.entries(rates)) {
    if (amount === undefined) continue;
    rules.push({
      id: `cost.text.${meter}`,
      when: null,
      meter: `text.${meter}`,
      operation: "set",
      amount,
      currency: "USD",
      unit: { name: "token", quantity: 1_000_000 },
    });
  }
  if (options?.extraRules) rules.push(...options.extraRules);
  return {
    id,
    name: id,
    ...(options?.status !== undefined ? { status: options.status } : {}),
    providers_dev: {
      pricing: {
        billing: options?.billing ?? "per_use",
        rules,
      },
    },
  };
}

function catalogFrom(payload: unknown) {
  const parsed = parseOpenRouterPayload(JSON.stringify(payload));
  if (!parsed.ok) throw new Error(`unexpected parse failure: ${parsed.error}`);
  return parsed.catalog;
}

function writeBuiltOpenRouter(dataDir: string, entries: Record<string, PublishedOpenRouterEntry>): void {
  const target = join(dataDir, OPENROUTER_BUILT);
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, JSON.stringify({ openrouter: { models: entries } }), "utf8");
}

describe("parseUsdPerTokenToPerMillion", () => {
  it("scales USD-per-token decimal strings to USD-per-million without floating-point drift", () => {
    const cases: [string, number, string][] = [
      ["0.0000025", 2.5, "2.5"],
      ["0.00000014", 0.14, "0.14"],
      ["0.00000115", 1.15, "1.15"],
      ["0.000000029", 0.029, "0.029"],
      ["0.0000000012", 0.0012, "0.0012"],
      ["0.00002", 20, "20"],
      ["0.000002000", 2, "2"],
      ["2.5e-6", 2.5, "2.5"],
      ["1.5e-7", 0.15, "0.15"],
      [".000003", 3, "3"],
      ["+0.000001", 1, "1"],
      [" 0.0000005 ", 0.5, "0.5"],
      ["0", 0, "0"],
      ["0.000000", 0, "0"],
      ["-0", 0, "0"],
      ["0e-8", 0, "0"],
    ];
    for (const [raw, perMillion, canonical] of cases) {
      const parsed = parseUsdPerTokenToPerMillion(raw);
      expect(parsed, raw).toEqual({ kind: "price", perMillion, canonical, raw: raw.trim() });
    }
  });

  it("classifies negative sentinels as dynamic pricing without throwing", () => {
    expect(parseUsdPerTokenToPerMillion("-1")).toEqual({ kind: "dynamic", raw: "-1", reason: "negative sentinel" });
    expect(parseUsdPerTokenToPerMillion("-0.000001")).toEqual({ kind: "dynamic", raw: "-0.000001", reason: "negative sentinel" });
  });

  it("classifies null and undefined as missing", () => {
    expect(parseUsdPerTokenToPerMillion(null)).toEqual({ kind: "missing" });
    expect(parseUsdPerTokenToPerMillion(undefined)).toEqual({ kind: "missing" });
  });

  it("classifies malformed strings, non-strings, and extreme exponents as unreadable", () => {
    for (const bad of ["", "   ", "free", "NaN", "Infinity", "-Infinity", "$0.01", "1_000", 0.000001, true, {}, "1e999", "1e-999", "1e999999999"]) {
      expect(parseUsdPerTokenToPerMillion(bad).kind, String(bad)).toBe("unreadable");
    }
  });
});

describe("parseOpenRouterPayload", () => {
  it("rejects malformed or truncated JSON as unreadable", () => {
    expect(parseOpenRouterPayload("{not json").ok).toBe(false);
    expect(parseOpenRouterPayload('{"data":[{"id":"a/b","pricing":{"prompt":"0.000001"').ok).toBe(false);
  });

  it("rejects missing, non-array, or empty data fields", () => {
    for (const body of ["null", "[]", '"text"', "{}", '{"data":null}', '{"data":{}}', '{"data":[]}']) {
      const result = parseOpenRouterPayload(body);
      expect(result.ok, body).toBe(false);
    }
  });

  it("rejects rows without a non-empty string id", () => {
    expect(parseOpenRouterPayload('{"data":[null]}').ok).toBe(false);
    expect(parseOpenRouterPayload('{"data":[{}]}').ok).toBe(false);
    expect(parseOpenRouterPayload('{"data":[{"id":""}]}').ok).toBe(false);
    expect(parseOpenRouterPayload('{"data":[{"id":42}]}').ok).toBe(false);
  });

  it("accepts extra non-string pricing fields like tiered overrides and tracks duplicate ids", () => {
    const parsed = parseOpenRouterPayload(
      JSON.stringify({
        data: [
          {
            id: "openai/example",
            pricing: {
              prompt: "0.000002",
              completion: "0.00001",
              input_cache_read: "0.0000001",
              overrides: [{ min_prompt_tokens: 272000, prompt: "0.000004" }],
            },
          },
          { id: "dup/model", pricing: { prompt: "0.000001" } },
          { id: "dup/model", pricing: { prompt: "0.000002" } },
        ],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.catalog.models.size).toBe(2);
    expect([...parsed.catalog.duplicates]).toEqual(["dup/model"]);
  });
});

describe("checkOpenRouter", () => {
  it("matches exact text token prices across all four meters and ignores extra non-text/conditional rules", () => {
    const published = {
      "acme/alpha": publishedEntry(
        "acme/alpha",
        { input: 2.5, output: 10, cache_read: 0.14, cache_write: 1.15 },
        {
          extraRules: [
            {
              id: "cost.text.input.long",
              when: { kind: "predicate", field: "request.context_tokens", op: "gt", value: 200_000 },
              meter: "text.input",
              operation: "set",
              amount: 5,
              currency: "USD",
              unit: { name: "token", quantity: 1_000_000 },
            },
            {
              id: "cost.image.input",
              when: null,
              meter: "image.input",
              operation: "set",
              amount: 4,
              currency: "USD",
              unit: { name: "image", quantity: 1 },
            },
          ],
        },
      ),
      "acme/free:free": publishedEntry("acme/free:free", { input: 0, output: 0 }),
      "acme/deprecated": publishedEntry("acme/deprecated", { input: 1, output: 2 }, { status: "deprecated" }),
      "acme/tts": publishedEntry("acme/tts", {}, {
        extraRules: [
          {
            id: "cost.text.input.chars",
            when: null,
            meter: "text.input",
            operation: "set",
            amount: 15,
            currency: "USD",
            unit: { name: "character", quantity: 1_000_000 },
          },
        ],
      }),
      "openrouter/fusion": publishedEntry("openrouter/fusion", {}, { billing: "unknown" }),
    };
    const catalog = catalogFrom({
      data: [
        {
          id: "acme/alpha",
          pricing: {
            prompt: "0.0000025",
            completion: "0.00001",
            input_cache_read: "0.00000014",
            input_cache_write: "0.00000115",
          },
        },
        { id: "acme/free:free", pricing: { prompt: "0", completion: "0" } },
        { id: "acme/deprecated", pricing: { prompt: "0.000099", completion: "0.000099" } },
        { id: "openrouter/fusion", pricing: { prompt: "-1", completion: "-1" } },
      ],
    });

    const result = checkOpenRouter({ catalog, published });
    expect(result.status).toBe("matches");
    expect(result.drifted).toEqual([]);
    expect(result.missing).toEqual([]);
    expect(result.unreadablePricing).toEqual([]);
    expect(result.counts).toEqual({
      checked: 2,
      matched: 2,
      drifted_entries: 0,
      drifted_fields: 0,
      missing: 0,
      unreadable_entries: 0,
      unreadable_fields: 0,
      unmapped_live: 0,
      skipped_inactive_or_non_text: 3,
    });
  });

  it("skips missing or null cache fields cleanly when published on only one side", () => {
    const published = {
      "acme/one": publishedEntry("acme/one", { input: 1, output: 4, cache_read: 0.25, cache_write: 1.25 }),
      "acme/two": publishedEntry("acme/two", { input: 0.5, output: 2 }),
    };
    const catalog = catalogFrom({
      data: [
        { id: "acme/one", pricing: { prompt: "0.000001", completion: "0.000004", input_cache_read: null } },
        {
          id: "acme/two",
          pricing: { prompt: "0.0000005", completion: "0.000002", input_cache_read: "0.00000005", input_cache_write: "0.000000625" },
        },
      ],
    });

    const result = checkOpenRouter({ catalog, published });
    expect(result.status).toBe("matches");
    expect(result.counts.checked).toBe(2);
    expect(result.counts.matched).toBe(2);
  });

  it("detects price mismatches in deterministic entry and meter order", () => {
    const published = {
      "zeta/model": publishedEntry("zeta/model", { cache_write: 3, output: 8, input: 2 }),
      "alpha/model": publishedEntry("alpha/model", { output: 5, input: 1, cache_read: 0.1 }),
    };
    const catalog = catalogFrom({
      data: [
        { id: "zeta/model", pricing: { prompt: "0.0000025", completion: "0.000008", input_cache_write: "0.00000375" } },
        { id: "alpha/model", pricing: { prompt: "0.000001", completion: "0.000006", input_cache_read: "0.0000002" } },
      ],
    });

    const result = checkOpenRouter({ catalog, published });
    expect(result.status).toBe("differences");
    expect(result.drifted).toEqual([
      { entryId: "openrouter/alpha/model", modelId: "alpha/model", field: "output", published: 5, live: 6, liveRaw: "0.000006" },
      { entryId: "openrouter/alpha/model", modelId: "alpha/model", field: "cache_read", published: 0.1, live: 0.2, liveRaw: "0.0000002" },
      { entryId: "openrouter/zeta/model", modelId: "zeta/model", field: "input", published: 2, live: 2.5, liveRaw: "0.0000025" },
      { entryId: "openrouter/zeta/model", modelId: "zeta/model", field: "cache_write", published: 3, live: 3.75, liveRaw: "0.00000375" },
    ]);
    expect(result.counts.drifted_entries).toBe(2);
    expect(result.counts.drifted_fields).toBe(4);
    expect(result.counts.matched).toBe(0);
    expect(openrouterCheckWarnings(result)).toEqual([
      "price drift on 2 entries (4 fields): openrouter/alpha/model output: openrouter $6.00, providers.dev $5.00; openrouter/alpha/model cache_read: openrouter $0.20, providers.dev $0.10; openrouter/zeta/model input: openrouter $2.50, providers.dev $2.00; openrouter/zeta/model cache_write: openrouter $3.75, providers.dev $3.00",
    ]);
    expect(openrouterCheckWarnings(result, { hasJobSummary: true })).toEqual([
      "price drift on 2 entries (4 fields): openrouter/alpha/model output: openrouter $6.00, providers.dev $5.00; openrouter/alpha/model cache_read: openrouter $0.20, providers.dev $0.10; openrouter/zeta/model input: openrouter $2.50, providers.dev $2.00 (+1 more; see job summary)",
    ]);
  });

  it("treats prices at or above $0.001 as equal only when one rounds to the other at 6 decimals, and compares strictly below $0.001", () => {
    const published = {
      "acme/repeating": publishedEntry("acme/repeating", { input: 0.083333, output: 1.583333, cache_read: 0.14, cache_write: 0.001 }),
      "acme/both-unrounded": publishedEntry("acme/both-unrounded", { input: 0.1400004 }),
      "acme/sub-mill": publishedEntry("acme/sub-mill", { input: 0.0005, output: 0.001, cache_read: 0.000001 }),
      "acme/real-diff": publishedEntry("acme/real-diff", { input: 0.14, output: 1.000001 }),
      "acme/free": publishedEntry("acme/free", { input: 0, output: 0 }),
    };
    const catalog = catalogFrom({
      data: [
        {
          id: "acme/repeating",
          pricing: {
            prompt: "0.0000000833333333333333",
            completion: "0.0000015833333333333333",
            input_cache_read: "0.0000001400004",
            input_cache_write: "0.0000000010004",
          },
        },
        {
          id: "acme/both-unrounded",
          pricing: { prompt: "0.0000001400002" },
        },
        {
          id: "acme/sub-mill",
          pricing: { prompt: "0.0000000005004", completion: "0.0000000009999", input_cache_read: "0.0000000000014" },
        },
        {
          id: "acme/real-diff",
          pricing: { prompt: "0.0000001400005", completion: "0.000001000002" },
        },
        {
          id: "acme/free",
          pricing: { prompt: "0.0000000000004", completion: "0" },
        },
      ],
    });

    const result = checkOpenRouter({ catalog, published });
    expect(result.status).toBe("differences");
    expect(result.counts.matched).toBe(1);
    expect(result.drifted.map((item) => [item.modelId, item.field])).toEqual([
      ["acme/both-unrounded", "input"],
      ["acme/free", "input"],
      ["acme/real-diff", "input"],
      ["acme/real-diff", "output"],
      ["acme/sub-mill", "input"],
      ["acme/sub-mill", "output"],
      ["acme/sub-mill", "cache_read"],
    ]);
  });

  it("always names free-to-paid and paid-to-free flips in job-summary previews even among many drifts", () => {
    const published = {
      "acme/a": publishedEntry("acme/a", { input: 1 }),
      "acme/b": publishedEntry("acme/b", { input: 2 }),
      "acme/c": publishedEntry("acme/c", { input: 3 }),
      "acme/d": publishedEntry("acme/d", { input: 4 }),
      "acme/y-now-paid": publishedEntry("acme/y-now-paid", { input: 0 }),
      "acme/z-now-free": publishedEntry("acme/z-now-free", { input: 0.5 }),
    };
    const catalog = catalogFrom({
      data: [
        { id: "acme/a", pricing: { prompt: "0.0000015" } },
        { id: "acme/b", pricing: { prompt: "0.0000025" } },
        { id: "acme/c", pricing: { prompt: "0.0000035" } },
        { id: "acme/d", pricing: { prompt: "0.0000045" } },
        { id: "acme/y-now-paid", pricing: { prompt: "0.0000005" } },
        { id: "acme/z-now-free", pricing: { prompt: "0" } },
      ],
    });

    const result = checkOpenRouter({ catalog, published });
    const summaryWarnings = openrouterCheckWarnings(result, { hasJobSummary: true });
    expect(summaryWarnings).toEqual([
      "price drift on 6 entries (6 fields): openrouter/acme/y-now-paid input: openrouter $0.50, providers.dev $0.00; openrouter/acme/z-now-free input: openrouter $0.00, providers.dev $0.50; openrouter/acme/a input: openrouter $1.50, providers.dev $1.00 (+3 more; see job summary)",
    ]);
    // Even when there are more than three flips, every flip is named.
    const manyFlips = checkOpenRouter({
      catalog: catalogFrom({
        data: [
          { id: "acme/a", pricing: { prompt: "0.0000015" } },
          { id: "acme/f1", pricing: { prompt: "0.000001" } },
          { id: "acme/f2", pricing: { prompt: "0.000002" } },
          { id: "acme/f3", pricing: { prompt: "0" } },
          { id: "acme/f4", pricing: { prompt: "0" } },
        ],
      }),
      published: {
        "acme/a": publishedEntry("acme/a", { input: 1 }),
        "acme/f1": publishedEntry("acme/f1", { input: 0 }),
        "acme/f2": publishedEntry("acme/f2", { input: 0 }),
        "acme/f3": publishedEntry("acme/f3", { input: 1 }),
        "acme/f4": publishedEntry("acme/f4", { input: 2 }),
      },
    });
    expect(openrouterCheckWarnings(manyFlips, { hasJobSummary: true })).toEqual([
      "price drift on 5 entries (5 fields): openrouter/acme/f1 input: openrouter $1.00, providers.dev $0.00; openrouter/acme/f2 input: openrouter $2.00, providers.dev $0.00; openrouter/acme/f3 input: openrouter $0.00, providers.dev $1.00; openrouter/acme/f4 input: openrouter $0.00, providers.dev $2.00 (+1 more; see job summary)",
    ]);
  });

  it("flags negative sentinels, unreadable fields, missing pricing objects, duplicates, missing entries, and summarizes unmapped live models", () => {
    const published = {
      "acme/router": publishedEntry("acme/router", { input: 1, output: 2 }),
      "acme/bad-field": publishedEntry("acme/bad-field", { input: 1, output: 2 }),
      "acme/no-pricing": publishedEntry("acme/no-pricing", { input: 1 }),
      "acme/no-overlap": publishedEntry("acme/no-overlap", { input: 1 }),
      "acme/dup": publishedEntry("acme/dup", { input: 1 }),
      "acme/gone": publishedEntry("acme/gone", { input: 1, output: 2 }),
      "acme/ok": publishedEntry("acme/ok", { input: 0.3, output: 1.2 }),
    };
    const catalog = catalogFrom({
      data: [
        { id: "acme/router", pricing: { prompt: "-1", completion: "-1" } },
        { id: "acme/bad-field", pricing: { prompt: "0.000001", completion: "TBD" } },
        { id: "acme/no-pricing", pricing: null },
        { id: "acme/no-overlap", pricing: { prompt: null } },
        { id: "acme/dup", pricing: { prompt: "0.000001" } },
        { id: "acme/dup", pricing: { prompt: "0.000002" } },
        { id: "acme/ok", pricing: { prompt: "0.0000003", completion: "0.0000012" } },
        { id: "unlisted/secret-one", pricing: { prompt: "0.000001" } },
        { id: "unlisted/secret-two", pricing: { prompt: "0.000002" } },
      ],
    });

    const result = checkOpenRouter({ catalog, published });
    expect(result.status).toBe("differences");
    expect(result.missing).toEqual(["openrouter/acme/gone"]);
    expect(result.unreadablePricing.map((item) => [item.entryId, item.field, item.kind])).toEqual([
      ["openrouter/acme/bad-field", "output", "unreadable"],
      ["openrouter/acme/dup", "pricing", "unreadable"],
      ["openrouter/acme/no-overlap", "pricing", "unreadable"],
      ["openrouter/acme/no-pricing", "pricing", "unreadable"],
      ["openrouter/acme/router", "input", "dynamic"],
      ["openrouter/acme/router", "output", "dynamic"],
    ]);
    expect(result.counts).toEqual({
      checked: 7,
      matched: 1,
      drifted_entries: 0,
      drifted_fields: 0,
      missing: 1,
      unreadable_entries: 5,
      unreadable_fields: 6,
      unmapped_live: 2,
      skipped_inactive_or_non_text: 0,
    });

    const warnings = openrouterCheckWarnings(result, { hasJobSummary: true });
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toBe("1 entry missing on OpenRouter: openrouter/acme/gone");
    expect(warnings[1]).toContain("unreadable or dynamic pricing on 5 entries (6 issues):");
    expect(warnings[1]).toContain("(+3 more; see job summary)");
    const localWarnings = openrouterCheckWarnings(result);
    expect(localWarnings[1]).not.toContain("see job summary");
    expect(localWarnings[1]).toContain("openrouter/acme/router output");
    const warningsText = warnings.join("\n");
    const summaryText = openrouterCheckSummary(result);
    expect(warningsText).not.toContain("unlisted/secret-one");
    expect(summaryText).not.toContain("unlisted/secret-one");
    expect(summaryText).toContain("Unmapped live OpenRouter models: 2");
    expect(openrouterCheckHeadline(result)).toContain("unmapped_live=2");
  });

  it("emits one warning per cause when many entries are missing and escapes Markdown in raw summary issues", () => {
    const published = {
      "acme/a": publishedEntry("acme/a", { input: 1 }),
      "acme/b": publishedEntry("acme/b", { input: 1 }),
      "acme/c": publishedEntry("acme/c", { input: 1 }),
      "acme/d": publishedEntry("acme/d", { input: 1 }),
      "acme/weird": publishedEntry("acme/weird", { input: 1 }),
    };
    const catalog = catalogFrom({
      data: [{ id: "acme/weird", pricing: { prompt: "*[click](https://evil.test)* `bad`" } }],
    });

    const result = checkOpenRouter({ catalog, published });
    expect(openrouterCheckWarnings(result, { hasJobSummary: true })).toEqual([
      "4 entries missing on OpenRouter: openrouter/acme/a, openrouter/acme/b, openrouter/acme/c (+1 more; see job summary)",
      'unreadable or dynamic pricing on 1 entry (1 issue): unreadable pricing: openrouter/acme/weird input (not a decimal number: "*[click](https://evil.test)* `bad`")',
    ]);
    expect(openrouterCheckWarnings(result)).toEqual([
      "4 entries missing on OpenRouter: openrouter/acme/a, openrouter/acme/b, openrouter/acme/c, openrouter/acme/d",
      'unreadable or dynamic pricing on 1 entry (1 issue): unreadable pricing: openrouter/acme/weird input (not a decimal number: "*[click](https://evil.test)* `bad`")',
    ]);
    const summary = openrouterCheckSummary(result);
    expect(summary).toContain("\\*\\[click\\]\\(https://evil.test\\)\\* \\`bad\\`");
    expect(summary).toContain("- missing: openrouter/acme/d");
  });

  it("reports unreadable status when catalog is null and formats sub-microdollar rates without collapsing to zero", () => {
    const result = checkOpenRouter({ catalog: null, error: "network down", published: {} });
    expect(result.status).toBe("unreadable");
    expect(result.unreadable).toEqual(["network down"]);
    expect(openrouterCheckWarnings(result)).toEqual(["OpenRouter models feed is unreadable: network down"]);
    expect(openrouterCheckSummary(result)).toContain("**unreadable**");
    expect(formatUsdPerMillion(0)).toBe("$0.00");
    expect(formatUsdPerMillion(0.0012)).toBe("$0.0012");
    expect(formatUsdPerMillion(1.0000002)).toBe("$1.0000002");
  });
});

describe("scripts/lib/openrouter-check helpers", () => {
  it("parses skip flags and --file CLI arguments", () => {
    expect(shouldSkipOpenRouterCheck({ SKIP_OPENROUTER_CHECK: "1" }, [])).toBe(true);
    expect(shouldSkipOpenRouterCheck({ SKIP_OPENROUTER_CHECK: "true" }, [])).toBe(true);
    expect(shouldSkipOpenRouterCheck({ SKIP_OPENROUTER_CHECK: "YES" }, [])).toBe(true);
    expect(shouldSkipOpenRouterCheck({ SKIP_OPENROUTER_CHECK: "0" }, ["--skip-openrouter-check"])).toBe(true);
    expect(shouldSkipOpenRouterCheck({ SKIP_OPENROUTER_CHECK: "0" }, [])).toBe(false);

    expect(parseOpenRouterArgs([])).toEqual({});
    expect(parseOpenRouterArgs(["--file", "snap.json"])).toEqual({ filePath: "snap.json" });
    expect(parseOpenRouterArgs(["--file=snap.json"])).toEqual({ filePath: "snap.json" });
    expect("error" in parseOpenRouterArgs(["--file"])).toBe(true);
    expect("error" in parseOpenRouterArgs(["--unknown"])).toBe(true);
  });

  it("runs offline from --file, writes GitHub Actions annotations, and appends step summary", async () => {
    const dir = makeTempDir();
    const dataDir = join(dir, "data");
    const fixturePath = join(dir, "models.json");
    const summaryPath = join(dir, "summary.md");
    writeBuiltOpenRouter(dataDir, {
      "acme/alpha": publishedEntry("acme/alpha", { input: 2, output: 8 }),
    });
    writeFileSync(
      fixturePath,
      JSON.stringify({ data: [{ id: "acme/alpha", pricing: { prompt: "0.000003", completion: "0.000008" } }] }),
      "utf8",
    );

    const lines: string[] = [];
    const result = await runOpenRouterCheck({
      dataDir,
      filePath: fixturePath,
      env: { GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: summaryPath },
      log: (line) => lines.push(line),
    });

    expect(result.status).toBe("differences");
    expect(lines[0]).toContain("checked=1, matched=0, drifted=1 entries/1 fields");
    expect(lines[1]).toBe(
      "::warning title=OpenRouter models::price drift on 1 entry (1 field): openrouter/acme/alpha input: openrouter $3.00, providers.dev $2.00",
    );
    expect(readFileSync(summaryPath, "utf8")).toContain("## OpenRouter models");

    // In a local run without GITHUB_STEP_SUMMARY, every drift is printed inline without "+N more; see job summary".
    const localDir = makeTempDir();
    const localDataDir = join(localDir, "data");
    const localFixture = join(localDir, "models.json");
    writeBuiltOpenRouter(localDataDir, {
      "acme/a": publishedEntry("acme/a", { input: 1 }),
      "acme/b": publishedEntry("acme/b", { input: 2 }),
      "acme/c": publishedEntry("acme/c", { input: 3 }),
      "acme/d": publishedEntry("acme/d", { input: 4 }),
    });
    writeFileSync(
      localFixture,
      JSON.stringify({
        data: [
          { id: "acme/a", pricing: { prompt: "0.0000015" } },
          { id: "acme/b", pricing: { prompt: "0.0000025" } },
          { id: "acme/c", pricing: { prompt: "0.0000035" } },
          { id: "acme/d", pricing: { prompt: "0.0000045" } },
        ],
      }),
      "utf8",
    );
    const localLines: string[] = [];
    await runOpenRouterCheck({ dataDir: localDataDir, filePath: localFixture, env: {}, log: (line) => localLines.push(line) });
    expect(localLines[1]).toBe(
      "warning: [openrouter-models] price drift on 4 entries (4 fields): openrouter/acme/a input: openrouter $1.50, providers.dev $1.00; openrouter/acme/b input: openrouter $2.50, providers.dev $2.00; openrouter/acme/c input: openrouter $3.50, providers.dev $3.00; openrouter/acme/d input: openrouter $4.50, providers.dev $4.00",
    );
    expect(localLines[1]).not.toContain("see job summary");
  });

  it("handles stubbed HTTP failure, protocol downgrade redirect, and clean fetch without auth headers", async () => {
    const dir = makeTempDir();
    const dataDir = join(dir, "data");
    writeBuiltOpenRouter(dataDir, {
      "acme/alpha": publishedEntry("acme/alpha", { input: 2.5, output: 10 }),
    });

    const httpErr = await runOpenRouterCheck({
      dataDir,
      fetch: async () => new Response("unavailable", { status: 503 }),
      log: () => {},
    });
    expect(httpErr.status).toBe("unreadable");
    expect(httpErr.unreadable[0]).toContain("HTTP 503");

    const downgrade = await runOpenRouterCheck({
      dataDir,
      fetch: async () => new Response(null, { status: 302, headers: { location: "http://openrouter.ai/api/v1/models" } }),
      log: () => {},
    });
    expect(downgrade.status).toBe("unreadable");
    expect(downgrade.unreadable[0]).toContain("unsupported protocol");

    let seenAuth: string | null = "unset";
    const ok = await runOpenRouterCheck({
      dataDir,
      fetch: async (_input, init) => {
        const headers = new Headers(init?.headers);
        seenAuth = headers.get("authorization");
        return new Response(
          JSON.stringify({ data: [{ id: "acme/alpha", pricing: { prompt: "0.0000025", completion: "0.00001" } }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
      log: () => {},
    });
    expect(seenAuth).toBeNull();
    expect(ok.status).toBe("matches");

    const missingProviderDir = makeTempDir();
    const missingDataDir = join(missingProviderDir, "data");
    mkdirSync(join(missingDataDir, OPENROUTER_BUILT, ".."), { recursive: true });
    writeFileSync(join(missingDataDir, OPENROUTER_BUILT), JSON.stringify({}), "utf8");
    const missingProvider = await runOpenRouterCheck({
      dataDir: missingDataDir,
      fetch: async () => new Response("{}", { status: 200 }),
      log: () => {},
    });
    expect(missingProvider.status).toBe("unreadable");
    expect(missingProvider.unreadable[0]).toContain("do not read");
  });
});
