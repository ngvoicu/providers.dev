// Offline, deterministic tests for the provider-docs live-page checker (PDS-03b, design tasks A2 & A3):
// pure parsers, saved copies of Anthropic's 7 pages + Claude Code's 3 pages, every status (confirmed, differs/changed,
// unreadable, fetch_failed, unchecked), surgical withdrawal on differs, last-confirmed date preservation, 7-day
// confirmation stability, HTML fallback, malformed markdown/HTML, anti-bot detection, and sync/publish integration.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml, stringify } from "yaml";
import { describe, expect, it } from "vitest";
import {
  docsMeta,
  mergeDocsCheckFile,
  PAGE_STATUSES,
  parseDocsYaml,
  ProviderDocsCheckFile,
  ProviderDocsFile,
  pureSha256,
  type ProviderDocsSetCheck,
} from "../src/core/provider-docs.ts";
import { checkProviderDocsSet, thinkingCell, thinkingMatrix } from "../src/core/provider-docs/anthropic.ts";
import { checkOpenAiDocsSet } from "../src/core/provider-docs/openai.ts";
import { detectBotChallenge, extractTable, htmlToMarkdown, parseDollars, parseFrontMatter, parseTokenSize, type FetchedDocPage } from "../src/core/provider-docs/page-text.ts";
import { fetchDocPage, formatDocsCheckSummary, runProviderDocsCheck } from "../scripts/lib/provider-docs-check.ts";
import { publish } from "../scripts/lib/publish.ts";
import { sync, writeStepOutputs } from "../scripts/lib/sync.ts";
import type { Index } from "../src/core/entries.ts";
import type { Meta, ModelExtension } from "../src/core/schema.ts";
import { ROOT, tempDataDir } from "./helpers.ts";

const ANTHROPIC_FIXTURES = join(ROOT, "tests/fixtures/provider-docs/anthropic");
const CLAUDE_CODE_FIXTURES = join(ROOT, "tests/fixtures/provider-docs/claude-code");
// These withdrawal scenarios start on December 5. Keep their pricing review earlier than the first check.
const rawAnthropic = readFileSync(join(ROOT, "data/authored/provider-docs/anthropic.yaml"), "utf8")
  .replace(/(pricing:\n\s+url: [^\n]+\n\s+read: )"[^"]+"/, '$1"2026-12-02"');
const anthropicFile = ProviderDocsFile.parse(parseDocsYaml(rawAnthropic));
const claudeCodeFile = ProviderDocsFile.parse(parseDocsYaml(readFileSync(join(ROOT, "data/authored/provider-docs/claude-code.yaml"), "utf8")));

const okMd = (url: string, body: string, extra: Partial<Extract<FetchedDocPage, { ok: true }>> = {}): FetchedDocPage => ({
  ok: true,
  fetchUrl: `${url}.md`,
  finalUrl: `${url}.md`,
  redirected: false,
  httpStatus: 200,
  contentType: "text/markdown; charset=utf-8",
  format: "markdown",
  body,
  ...extra,
});

function allFixturePages(file: ProviderDocsFile, dir: string, overrides: Partial<Record<string, FetchedDocPage>> = {}): Record<string, FetchedDocPage> {
  const out: Record<string, FetchedDocPage> = {};
  for (const [id, page] of Object.entries(file.pages)) {
    out[id] = overrides[id] ?? okMd(page.url, readFileSync(join(dir, `${id}.md`), "utf8"));
  }
  return out;
}

function mockFetchFromMap(pages: Readonly<Record<string, () => Response | Promise<Response>>>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    const handler = pages[url];
    if (!handler) return new Response("not found", { status: 404 });
    const res = await handler();
    if (!res.url) Object.defineProperty(res, "url", { value: url, configurable: true });
    return res;
  }) as typeof fetch;
}

function smallAnthropicDataDir(options: { withClaudeCode?: boolean; checkFile?: ProviderDocsCheckFile | string; mutateAnthropic?: (raw: string) => string } = {}): string {
  const dataDir = tempDataDir();
  mkdirSync(join(dataDir, "upstream", "providers"), { recursive: true });
  mkdirSync(join(dataDir, "authored", "overrides"), { recursive: true });
  mkdirSync(join(dataDir, "authored", "provider-docs"), { recursive: true });
  mkdirSync(join(dataDir, "sources"), { recursive: true });
  copyFileSync(join(ROOT, "data/upstream/meta.json"), join(dataDir, "upstream/meta.json"));
  // Three models as models.dev gave them on 2026-12-25: these tests are of the check, whatever a later import brings.
  copyFileSync(join(ROOT, "tests/fixtures/provider-docs/anthropic-import.json"), join(dataDir, "upstream/providers/anthropic.json"));
  writeFileSync(
    join(dataDir, "upstream/providers/claude-subscription.json"),
    JSON.stringify({
      id: "claude-subscription",
      name: "Claude Code",
      models: {
        "claude-opus-5-5": { id: "claude-opus-5-5", name: "Claude Opus 5.5", canonical_id: "anthropic/claude-opus-5-5" },
        "claude-sonnet-5-5": { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", canonical_id: "anthropic/claude-sonnet-5-5" },
      },
    }),
  );
  for (const name of ["routes.yaml", "catalog-rules.yaml"]) {
    copyFileSync(join(ROOT, "data/authored", name), join(dataDir, "authored", name));
  }
  const accessDoc = parseYaml(readFileSync(join(ROOT, "data/authored/access.yaml"), "utf8")) as { providers: Record<string, unknown> };
  accessDoc.providers["claude-subscription"] = { access: "subscription", basis: "Test fixture subscription login." };
  writeFileSync(join(dataDir, "authored/access.yaml"), stringify(accessDoc));
  copyFileSync(join(ROOT, "data/authored/overrides/anthropic.yaml"), join(dataDir, "authored/overrides/anthropic.yaml"));
  copyFileSync(join(ROOT, "data/authored/overrides/claude-subscription.yaml"), join(dataDir, "authored/overrides/claude-subscription.yaml"));
  writeFileSync(join(dataDir, "authored/provider-docs/anthropic.yaml"), options.mutateAnthropic ? options.mutateAnthropic(rawAnthropic) : rawAnthropic);
  if (options.withClaudeCode) {
    copyFileSync(join(ROOT, "data/authored/provider-docs/claude-code.yaml"), join(dataDir, "authored/provider-docs/claude-code.yaml"));
  }
  if (options.checkFile !== undefined) {
    writeFileSync(
      join(dataDir, "sources/provider-docs.json"),
      typeof options.checkFile === "string" ? options.checkFile : JSON.stringify(options.checkFile, null, 2),
    );
  }
  return dataDir;
}

function readPublished(dataDir: string) {
  const site = join(dataDir, "published", "site", "data");
  const index = JSON.parse(readFileSync(join(site, "index.json"), "utf8")) as Index;
  const rawMeta = JSON.parse(readFileSync(join(site, "meta.json"), "utf8")) as Meta | { data: Meta };
  const meta = "data" in rawMeta ? rawMeta.data : rawMeta;
  const entries = (provider: string) =>
    JSON.parse(readFileSync(join(site, "entries", provider, "0.json"), "utf8")) as Record<string, { providers_dev: ModelExtension }>;
  return { index, meta, entries };
}

describe("pure helpers and strict cell parsers", () => {
  it("pureSha256 matches node:crypto sha256 across empty, ASCII, UTF-8, and multi-block inputs", () => {
    for (const sample of ["", "hello", "Claude Opus 5.5 — $4 / MTok 🚀", "x".repeat(55), "x".repeat(56), "x".repeat(64), "ab".repeat(500)]) {
      expect(pureSha256(sample)).toBe(createHash("sha256").update(sample).digest("hex"));
    }
  });

  it("parseDollars accepts strict MTok cells and refuses anything ambiguous", () => {
    expect(parseDollars("$4 / MTok")).toBe("4");
    expect(parseDollars("$0.20 / MTok<sup>2</sup>")).toBe("0.20");
    expect(parseDollars("$16 USD / MTok")).toBe("16");
    expect(parseDollars("$0.125 / MTok")).toBe("0.125");
    expect(parseDollars("$0 / MTok")).toBe("0");
    expect(parseDollars("$4.0000001 / MTok")).toBeNull();
    expect(parseDollars("$04 / MTok")).toBeNull();
    expect(parseDollars("$4 / 1K")).toBeNull();
    expect(parseDollars("TBD")).toBeNull();
    expect(parseDollars("Contact sales")).toBeNull();
    expect(parseDollars("4 / MTok")).toBeNull();
  });

  it("parseTokenSize accepts strict token counts and refuses ambiguous cells", () => {
    expect(parseTokenSize("1M tokens")).toBe(1_000_000);
    expect(parseTokenSize("1.5M tokens")).toBe(1_500_000);
    expect(parseTokenSize("128K tokens")).toBe(128_000);
    expect(parseTokenSize("200K tokens")).toBe(200_000);
    expect(parseTokenSize("1,000,000 tokens")).toBe(1_000_000);
    expect(parseTokenSize("512 tokens")).toBe(512);
    expect(parseTokenSize("0 tokens")).toBeNull();
    expect(parseTokenSize("1M")).toBeNull();
    expect(parseTokenSize("128K tokens (beta)")).toBeNull();
    expect(parseTokenSize("varies")).toBeNull();
    expect(parseTokenSize("0.0001K tokens")).toBeNull();
  });

  it("extractTable ignores fenced code blocks, supports single-dash separators, and rejects ragged rows", () => {
    const md = [
      "```markdown",
      "## Pricing",
      "| Fake | Header |",
      "| - | - |",
      "| a | b |",
      "```",
      "## Pricing",
      "| Model | Price |",
      "| - | - |",
      "| Claude | $4 / MTok |",
    ].join("\n");
    expect(extractTable(md, "Pricing")).toEqual({ header: ["Model", "Price"], rows: [["Claude", "$4 / MTok"]] });
    expect(extractTable("## Pricing\n| A | B |\n| - | - |\n| 1 | 2 | 3 |\n", "Pricing")).toEqual({
      error: 'table row 1 under "Pricing" has 3 cells, expected 2',
    });
    expect(extractTable("## Other\n| A | B |\n| - | - |\n", "Pricing")).toEqual({ error: 'missing heading "Pricing"' });
  });

  it("parseFrontMatter handles valid, absent, unclosed, and invalid YAML front matter", () => {
    expect(parseFrontMatter("---\ntitle: Pricing\nurl: https://example.com/p\n---\nBody")).toEqual({
      present: true,
      url: "https://example.com/p",
      title: "Pricing",
      body: "Body",
      error: null,
    });
    expect(parseFrontMatter("# Just markdown")).toMatchObject({ present: false, url: null, error: null });
    expect(parseFrontMatter("---\ntitle: Unclosed\n")).toMatchObject({ error: "unclosed markdown front matter" });
    expect(parseFrontMatter("---\n: [broken\n---\nBody")).toMatchObject({ error: "malformed YAML in markdown front matter" });
  });

  it("htmlToMarkdown strips scripts/styles and preserves headings, tables, <sup>, <code>, and canonical link", () => {
    const html = `<!doctype html><html><head>
      <link rel="canonical" href="https://platform.claude.com/docs/en/models/opus-5-5/overview">
      <style>.x{color:red}</style><script>alert(1)</script>
    </head><body>
      <h3>Model IDs</h3>
      <table><tr><th>Platform</th><th>Model ID</th></tr><tr><td>Claude API</td><td><code>claude-opus-5-5</code></td></tr></table>
      <h3>Capabilities</h3>
      <table><tr><th>Feature</th><th>Value</th></tr><tr><td><a href="/cw">Context window</a></td><td>1M tokens</td></tr><tr><td>Max output</td><td>128K tokens</td></tr></table>
    </body></html>`;
    const converted = htmlToMarkdown(html);
    expect(converted.canonicalUrl).toBe("https://platform.claude.com/docs/en/models/opus-5-5/overview");
    expect(converted.markdown).not.toContain("alert(1)");
    expect(converted.markdown).not.toContain("color:red");
    expect(extractTable(converted.markdown, "Model IDs")).toEqual({
      header: ["Platform", "Model ID"],
      rows: [["Claude API", "`claude-opus-5-5`"]],
    });
    expect(extractTable(converted.markdown, "Capabilities")).toEqual({
      header: ["Feature", "Value"],
      rows: [["Context window", "1M tokens"], ["Max output", "128K tokens"]],
    });
  });

  it("detectBotChallenge flags Cloudflare headers and anti-bot/CAPTCHA interstitials without attempting bypass", () => {
    expect(detectBotChallenge("ok", new Headers({ "cf-mitigated": "challenge" }))).toContain("cf-mitigated");
    expect(detectBotChallenge("<html><title>Just a moment...</title></html>")).toContain("anti-bot");
    expect(detectBotChallenge('<div class="cf-turnstile"></div>')).toContain("anti-bot");
    expect(detectBotChallenge("# Normal markdown page")).toBeNull();
  });
});

describe("saved fixture verification: anthropic-docs (A2) and claude-code-docs (A3)", () => {
  it("confirms all 10 saved Anthropic pages (122/122 facts) with zero diffs, unreadable items, or warnings", () => {
    const result = checkProviderDocsSet({
      file: anthropicFile,
      fetched: allFixturePages(anthropicFile, ANTHROPIC_FIXTURES),
      today: "2026-12-07",
    });
    const pages = Object.values(result.pages);
    expect(pages).toHaveLength(10);
    for (const p of pages) {
      expect(p.status, p.url).toBe("confirmed");
      expect(p.outcome, p.url).toBe("confirmed");
      expect(p.confirmed, p.url).toBe("2026-12-07");
      expect(p.differences).toEqual([]);
      expect(p.unreadable).toEqual([]);
      expect(p.warnings).toEqual([]);
      expect(p.matched_facts).toBe(p.total_facts);
    }
    expect(pages.reduce((sum, p) => sum + p.matched_facts, 0)).toBe(122);
    // The Thinking page: thinking types and temperature for 18 IDs, plus three sampling rows.
    expect(result.pages.thinking).toMatchObject({ status: "confirmed", matched_facts: 39, total_facts: 39 });
    expect(result.values["claude-opus-5-5"]?.price).toEqual({ page: "pricing", status: "confirmed", confirmed: "2026-12-07" });
    expect(result.values["claude-opus-5-5"]?.default_effort).toEqual({ page: "effort", status: "confirmed", confirmed: "2026-12-07" });
  });

  it("reads the Thinking table cell by cell: a changed cell, or a temperature the sampling table contradicts, is a difference on that model", () => {
    expect([thinkingCell("400 error"), thinkingCell("Off"), thinkingCell("Extended, deprecated"), thinkingCell("Off at `high` effort or below")])
      .toEqual([false, true, true, undefined]);
    const body = readFileSync(join(ANTHROPIC_FIXTURES, "thinking.md"), "utf8");
    const matrix = thinkingMatrix(body);
    if ("error" in matrix) throw new Error(matrix.error);
    expect(matrix.get("Claude Opus 4.5")).toEqual({ adaptive: false, enabled: true, between_tools: false, disabled: true });
    expect(matrix.get("Claude Opus 4.6")).toEqual({ adaptive: true, enabled: true, between_tools: false, disabled: true });
    for (const model of ["Claude Opus 5.6", "Claude Sonnet 5.6"]) {
      expect(matrix.get(model)).toEqual({ adaptive: true, enabled: false, between_tools: false, disabled: false });
    }
    expect(matrix.has("Claude Sonnet 4.5")).toBe(false);
    expect(thinkingMatrix(body.replace("Only Claude Sonnet 5.5 accepts", "Every model accepts"))).toHaveProperty("error");
    // The condition on between_tools gives no unconditional value.
    expect(matrix.get("Claude Sonnet 5.5")).toEqual({ adaptive: true, enabled: false, disabled: false });

    const thinking = anthropicFile.pages.thinking!;
    const changedCell = body.replace("opus-4-5/overview) | Off | 400 error |", "opus-4-5/overview) | Off | Adaptive |");
    expect(changedCell).not.toBe(body);
    const cell = checkProviderDocsSet({ file: anthropicFile, fetched: allFixturePages(anthropicFile, ANTHROPIC_FIXTURES, { thinking: okMd(thinking.url, changedCell) }), today: "2026-12-07" });
    expect(cell.pages.thinking).toMatchObject({ status: "differs" });
    // The dated and the undated id share the row: both differ.
    expect(cell.pages.thinking!.differences.map(({ target, field }) => [target, field])).toEqual([
      ["claude-opus-4-5", "request.messages.thinking_types"],
      ["claude-opus-4-5-20251101", "request.messages.thinking_types"],
    ]);

    const wrong = structuredClone(anthropicFile);
    wrong.request!.messages!.models["claude-opus-4-6"]!.temperature = false;
    const temperature = checkProviderDocsSet({ file: wrong, fetched: allFixturePages(wrong, ANTHROPIC_FIXTURES), today: "2026-12-07" });
    expect(temperature.pages.thinking!.differences.map(({ target, field, expected, actual }) => [target, field, expected, actual])).toEqual([
      ["claude-opus-4-6", "request.messages.temperature", "false", "true"],
    ]);
  });

  it("confirms all 3 saved Claude Code pages (14/14 facts) and reports the guarded control when a sentence is reworded", () => {
    const result = checkProviderDocsSet({
      file: claudeCodeFile,
      fetched: allFixturePages(claudeCodeFile, CLAUDE_CODE_FIXTURES),
      today: "2026-12-07",
    });
    expect(Object.keys(result.pages).sort()).toEqual(["llm-gateway-protocol", "model-config", "prompt-caching"]);
    for (const p of Object.values(result.pages)) {
      expect(p.status, p.url).toBe("confirmed");
      expect(p.outcome, p.url).toBe("confirmed");
      expect(p.differences).toEqual([]);
      expect(p.unreadable).toEqual([]);
    }
    expect(Object.values(result.pages).reduce((sum, p) => sum + p.matched_facts, 0)).toBe(14);

    // Reword one sentence on prompt-caching.md and one on model-config.md -> unreadable + names control.
    const pcChanged = readFileSync(join(CLAUDE_CODE_FIXTURES, "prompt-caching.md"), "utf8").replace(
      "| Main conversation | One hour | Five minutes |",
      "| Main conversation | Thirty minutes | Five minutes |",
    );
    const mcChanged = readFileSync(join(CLAUDE_CODE_FIXTURES, "model-config.md"), "utf8").replace(
      "the [API's default](https://platform.claude.com/docs/en/build-with-claude/effort) applies instead of Claude Code's.",
      "the client's medium effort applies instead.",
    );
    const checked = checkProviderDocsSet({
      file: claudeCodeFile,
      fetched: allFixturePages(claudeCodeFile, CLAUDE_CODE_FIXTURES, {
        "prompt-caching": okMd(claudeCodeFile.pages["prompt-caching"]!.url, pcChanged),
        "model-config": okMd(claudeCodeFile.pages["model-config"]!.url, mcChanged),
      }),
      today: "2026-12-07",
    });
    expect(checked.pages["prompt-caching"]!.status).toBe("unreadable");
    expect(checked.pages["prompt-caching"]!.unreadable[0]!.control).toBe("request_controls.cache.retention#client_defaults");
    expect(checked.pages["prompt-caching"]!.warnings.join(" ")).toContain("request_controls.cache.retention#client_defaults");
    expect(checked.pages["model-config"]!.status).toBe("unreadable");
    expect(checked.pages["model-config"]!.unreadable[0]!.control).toBe("effort.default");
    expect(checked.pages["model-config"]!.warnings.join(" ")).toContain("effort.default");
    expect(checked.pages["llm-gateway-protocol"]!.status).toBe("confirmed");
  });
});

describe("changed values (differs), unreadable formats, and warnings", () => {
  it("flags a contradicted price on one model only (leaving other models confirmed)", () => {
    const pricing = readFileSync(join(ANTHROPIC_FIXTURES, "pricing.md"), "utf8").replace(
      "| Claude Opus 5.5 | $4 / MTok | $5 / MTok | $8 / MTok | $0.20 / MTok<sup>2</sup> | $20 / MTok |",
      "| Claude Opus 5.5 | $3 / MTok | $5 / MTok | $8 / MTok | $0.20 / MTok<sup>2</sup> | $15 / MTok |",
    );
    const result = checkProviderDocsSet({
      file: anthropicFile,
      fetched: allFixturePages(anthropicFile, ANTHROPIC_FIXTURES, { pricing: okMd(anthropicFile.pages.pricing!.url, pricing) }),
      today: "2026-12-07",
    });
    expect(result.pages.pricing!.status).toBe("differs");
    expect(result.pages.pricing!.outcome).toBe("changed");
    expect(result.pages.pricing!.confirmed).toBeNull();
    expect(result.pages.pricing!.differences).toHaveLength(2);
    expect(result.pages.pricing!.matched_facts).toBe(53);
    expect(result.pages.pricing!.total_facts).toBe(55);
    expect(result.values["claude-opus-5-5"]?.price?.status).toBe("differs");
    expect(result.values["claude-opus-5-5"]?.price?.detail).toContain("authored $4, live $3");
    expect(result.values["claude-fable-5-2"]?.price?.status).toBe("confirmed");
    expect(result.values["claude-sonnet-5-5"]?.price?.status).toBe("confirmed");
    expect(result.values["claude-haiku-5-5"]?.price?.status).toBe("confirmed");
  });

  it("warns if the platform restriction on Opus 5.6 fast mode disappears", () => {
    const body = readFileSync(join(ANTHROPIC_FIXTURES, "pricing.md"), "utf8").replace("For Claude Opus 5.6, these prices apply on Claude Models on Google Cloud (Anthropic managed).", "");
    const result = checkProviderDocsSet({
      file: anthropicFile,
      fetched: { pricing: okMd(anthropicFile.pages.pricing!.url, body) },
      today: "2026-12-21",
    });
    expect(result.pages.pricing!.warnings).toEqual(['new on the page: "Claude Opus 5.6" (Fast mode pricing)']);
  });

  it("rejects a Google Cloud fast price attributed to the Claude API", () => {
    const file = structuredClone(anthropicFile);
    file.models["claude-opus-5-6"]!.price!.fast = { input: "8", output: "40" };
    const result = checkProviderDocsSet({ file, fetched: allFixturePages(file, ANTHROPIC_FIXTURES), today: "2026-12-21" });
    expect(result.values["claude-opus-5-6"]!.price!.status).toBe("differs");
    expect(result.pages.pricing!.differences).toMatchObject([{ target: "claude-opus-5-6#price", field: "fast" }]);
  });

  it("does not confirm temperature when sampling columns move or a rule changes", () => {
    const body = readFileSync(join(ANTHROPIC_FIXTURES, "thinking.md"), "utf8");
    for (const changed of [body.replace("| `temperature` | `top_p` |", "| `top_p` | `temperature` |"), body.replace("Only 1 | Only 0.99", "0–1 | Only 0.99")]) {
      const result = checkProviderDocsSet({
        file: anthropicFile,
        fetched: { thinking: okMd(anthropicFile.pages.thinking!.url, changed) },
        today: "2026-12-21",
      });
      expect(result.pages.thinking!.status).toBe("unreadable");
    }
  });

  it("flags a contradicted Haiku 5.5 banded price, fast mode price, or batch price", () => {
    const haikuChanged = readFileSync(join(ANTHROPIC_FIXTURES, "pricing.md"), "utf8").replace(
      "| Claude Haiku 5.5 (for prompts over 100,000 tokens) | $0.50 / MTok |",
      "| Claude Haiku 5.5 (for prompts over 100,000 tokens) | $0.75 / MTok |",
    );
    const r1 = checkProviderDocsSet({
      file: anthropicFile,
      fetched: allFixturePages(anthropicFile, ANTHROPIC_FIXTURES, { pricing: okMd(anthropicFile.pages.pricing!.url, haikuChanged) }),
      today: "2026-12-07",
    });
    expect(r1.values["claude-haiku-5-5"]?.price?.status).toBe("differs");
    expect(r1.values["claude-opus-5-5"]?.price?.status).toBe("confirmed");

    const fastChanged = readFileSync(join(ANTHROPIC_FIXTURES, "pricing.md"), "utf8").replace(
      "| Claude Fable 5.2 | $16 USD / MTok | $80 USD / MTok |",
      "| Claude Fable 5.2 | $24 USD / MTok | $80 USD / MTok |",
    );
    const r2 = checkProviderDocsSet({
      file: anthropicFile,
      fetched: allFixturePages(anthropicFile, ANTHROPIC_FIXTURES, { pricing: okMd(anthropicFile.pages.pricing!.url, fastChanged) }),
      today: "2026-12-07",
    });
    expect(r2.values["claude-fable-5-2"]?.price?.status).toBe("differs");
    expect(r2.values["claude-opus-5-5"]?.price?.status).toBe("confirmed");

    const batchChanged = readFileSync(join(ANTHROPIC_FIXTURES, "pricing.md"), "utf8").replace(
      "| Claude Sonnet 5.5 | $1 / MTok | $5 / MTok |",
      "| Claude Sonnet 5.5 | $1.50 / MTok | $5 / MTok |",
    );
    const r3 = checkProviderDocsSet({
      file: anthropicFile,
      fetched: allFixturePages(anthropicFile, ANTHROPIC_FIXTURES, { pricing: okMd(anthropicFile.pages.pricing!.url, batchChanged) }),
      today: "2026-12-07",
    });
    expect(r3.values["claude-sonnet-5-5"]?.price?.status).toBe("differs");
    expect(r3.values["claude-opus-5-5"]?.price?.status).toBe("confirmed");
  });

  it("flags a contradicted max_output on opus-5-5 without disturbing input_window", () => {
    const opus = readFileSync(join(ANTHROPIC_FIXTURES, "opus-5-5.md"), "utf8").replace("| Max output | 128K tokens |", "| Max output | 256K tokens |");
    const result = checkProviderDocsSet({
      file: anthropicFile,
      fetched: allFixturePages(anthropicFile, ANTHROPIC_FIXTURES, { "opus-5-5": okMd(anthropicFile.pages["opus-5-5"]!.url, opus) }),
      today: "2026-12-07",
    });
    expect(result.pages["opus-5-5"]!.status).toBe("differs");
    expect(result.pages["opus-5-5"]!.outcome).toBe("changed");
    expect(result.values["claude-opus-5-5"]?.max_output?.status).toBe("differs");
    expect(result.values["claude-opus-5-5"]?.input_window?.status).toBe("confirmed");
  });

  it("marks malformed markdown, HTML-on-.md, wrong front matter url, bad cell, and malformed HTML as unreadable", () => {
    const opusUrl = anthropicFile.pages["opus-5-5"]!.url;
    const pricingUrl = anthropicFile.pages.pricing!.url;
    const cases: [string, string, FetchedDocPage, RegExp][] = [
      ["HTML served on .md", "opus-5-5", okMd(opusUrl, "<!DOCTYPE html><html><body>oops</body></html>"), /HTML, not markdown/],
      ["unclosed front matter", "opus-5-5", okMd(opusUrl, "---\ntitle: Oops\n"), /unclosed markdown front matter/],
      ["missing front matter on platform.claude.com", "opus-5-5", okMd(opusUrl, "# No front matter"), /missing YAML front matter/],
      ["front matter wrong url", "opus-5-5", okMd(opusUrl, "---\ntitle: X\nurl: https://platform.claude.com/docs/en/other\n---\n# Hi"), /names another page/],
      ["empty body", "opus-5-5", okMd(opusUrl, `---\nurl: ${opusUrl}\n---\n   \n`), /body is empty/],
      [
        "unexpected table header",
        "pricing",
        okMd(pricingUrl, readFileSync(join(ANTHROPIC_FIXTURES, "pricing.md"), "utf8").replace("Base input tokens", "Prompt tokens")),
        /unexpected header row/,
      ],
      [
        "unparseable price cell",
        "pricing",
        okMd(pricingUrl, readFileSync(join(ANTHROPIC_FIXTURES, "pricing.md"), "utf8").replace("$4 / MTok", "Contact sales")),
        /unreadable price cell/,
      ],
      [
        "reworded quote",
        "prompt-caching",
        okMd(
          anthropicFile.pages["prompt-caching"]!.url,
          readFileSync(join(ANTHROPIC_FIXTURES, "prompt-caching.md"), "utf8").replace(/You can define up to 4 cache breakpoints/g, "You can define up to 8 cache breakpoints"),
        ),
        /quote missing or reworded for max_breakpoints/,
      ],
      [
        "malformed HTML fallback",
        "opus-5-5",
        { ok: true, fetchUrl: opusUrl, finalUrl: opusUrl, redirected: false, httpStatus: 200, contentType: "text/html", format: "html", body: "<html><body><table><tr><td>broken" },
        /missing heading "Model IDs"/,
      ],
    ];
    for (const [label, pageId, fetchedPage, pattern] of cases) {
      const checked = checkProviderDocsSet({
        file: anthropicFile,
        fetched: allFixturePages(anthropicFile, ANTHROPIC_FIXTURES, { [pageId]: fetchedPage }),
        today: "2026-12-07",
      });
      const page = checked.pages[pageId]!;
      expect(page.status, label).toBe("unreadable");
      expect(page.outcome, label).toBe("unreadable");
      expect(page.unreadable.map((u) => u.reason).join(" | "), label).toMatch(pattern);
    }
  });

  it("emits warnings for redirects, new/gone Model pricing rows, and F4 cross-check mismatches without breaking confirmation", () => {
    const pricing = readFileSync(join(ANTHROPIC_FIXTURES, "pricing.md"), "utf8")
      .replace("| Claude Haiku 4.5 | $1 / MTok | $1.25 / MTok | $2 / MTok | $0.10 / MTok | $5 / MTok |", "| Claude Nova 6 | $1 / MTok | $1.25 / MTok | $2 / MTok | $0.10 / MTok | $5 / MTok |");
    const movedUrl = "https://platform.claude.com/docs/en/models/opus-5-5/specs";
    const opus = readFileSync(join(ANTHROPIC_FIXTURES, "opus-5-5.md"), "utf8")
      .replace(`url: ${anthropicFile.pages["opus-5-5"]!.url}`, `url: ${movedUrl}`)
      .replace("| [Default effort](https://platform.claude.com/docs/en/build-with-claude/effort) | `medium` |", "| [Default effort](https://platform.claude.com/docs/en/build-with-claude/effort) | `high` |")
      .replace("| Input | $4 / MTok |", "| Input | $9 / MTok |");
    const checked = checkProviderDocsSet({
      file: anthropicFile,
      fetched: allFixturePages(anthropicFile, ANTHROPIC_FIXTURES, {
        pricing: okMd(anthropicFile.pages.pricing!.url, pricing),
        "opus-5-5": okMd(anthropicFile.pages["opus-5-5"]!.url, opus, { finalUrl: `${movedUrl}.md`, redirected: true }),
      }),
      today: "2026-12-07",
    });
    expect(checked.pages.pricing!.status).toBe("confirmed");
    expect(checked.pages.pricing!.warnings).toEqual(expect.arrayContaining([
      'new on the page: "Claude Nova 6" (Model pricing)',
      'gone from the page: "Claude Haiku 4.5" (Model pricing)',
    ]));
    expect(checked.pages["opus-5-5"]!.status).toBe("confirmed");
    expect(checked.pages["opus-5-5"]!.redirected).toBe(true);
    expect(checked.pages["opus-5-5"]!.warnings).toEqual(expect.arrayContaining([
      `moved to ${movedUrl}`,
      "cross-check: opus-5-5 Capabilities Default effort is `high`, authored `medium`",
      "cross-check: opus-5-5 Pricing Input is $9, authored $4",
    ]));
  });

  it("reports unchecked when a page has no fetched entry", () => {
    const partial = allFixturePages(anthropicFile, ANTHROPIC_FIXTURES);
    delete partial.effort;
    const checked = checkProviderDocsSet({ file: anthropicFile, fetched: partial, today: "2026-12-07" });
    expect(checked.pages.effort!.status).toBe("unchecked");
    expect(checked.pages.effort!.outcome).toBe("unchecked");
    expect(checked.pages.effort!.confirmed).toBeNull();
  });
});

describe("fetchDocPage: HTTP errors, timeouts, bot challenges, and HTML fallback", () => {
  const url = "https://platform.claude.com/docs/en/models/opus-5-5/overview";

  it("handles HTTP 403 without falling back to HTML or retrying", async () => {
    const seen: string[] = [];
    const fetcher = (async (input: RequestInfo | URL) => {
      seen.push(String(input));
      return new Response("forbidden", { status: 403, headers: { "content-type": "text/plain" } });
    }) as typeof fetch;
    const res = await fetchDocPage(url, fetcher);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.httpStatus).toBe(403);
      expect(res.error).toBe("HTTP 403");
    }
    expect(seen).toEqual([`${url}.md`]);
  });

  it("flags Cloudflare challenge header (403) and HTTP 200 interstitial as botBlocked fetch_failed", async () => {
    const f403 = mockFetchFromMap({
      [`${url}.md`]: () => new Response("<html><title>Just a moment...</title></html>", { status: 403, headers: { "cf-mitigated": "challenge", "content-type": "text/html" } }),
    });
    const r403 = await fetchDocPage(url, f403);
    expect(r403).toMatchObject({ ok: false, httpStatus: 403, botBlocked: true });

    const f200 = mockFetchFromMap({
      [`${url}.md`]: () => new Response("<html><title>Just a moment...</title></html>", { status: 200, headers: { "content-type": "text/html" } }),
    });
    const r200 = await fetchDocPage(url, f200);
    expect(r200).toMatchObject({ ok: false, httpStatus: 200, botBlocked: true });
  });

  it("handles HTTP 500, timeouts, and oversized responses gracefully", async () => {
    const r500 = await fetchDocPage(url, mockFetchFromMap({ [`${url}.md`]: () => new Response("err", { status: 500 }) }));
    expect(r500).toMatchObject({ ok: false, httpStatus: 500, error: "HTTP 500" });

    const timeoutFetch = (async () => {
      const err = new Error("signal timed out");
      err.name = "TimeoutError";
      throw err;
    }) as typeof fetch;
    const rTimeout = await fetchDocPage(url, timeoutFetch, { timeoutMs: 50 });
    expect(rTimeout).toMatchObject({ ok: false, httpStatus: null, error: "request timed out after 50 ms" });

    const bigFetch = mockFetchFromMap({ [`${url}.md`]: () => new Response("x".repeat(200), { status: 200 }) });
    const rBig = await fetchDocPage(url, bigFetch, { maxBytes: 100 });
    expect(rBig.ok).toBe(false);
    if (!rBig.ok) expect(rBig.error).toContain("exceeds");
  });

  it("cancels an unbounded chunked stream without Content-Length (or with a lying header) as soon as bytes exceed maxBytes", async () => {
    let pulls = 0;
    let cancelled = false;
    const encoder = new TextEncoder();
    const makeStreamResponse = (headers?: HeadersInit) =>
      new Response(
        new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              pulls += 1;
              controller.enqueue(encoder.encode("a".repeat(40)));
            },
            cancel() {
              cancelled = true;
            },
          },
          { highWaterMark: 0 },
        ),
        { status: 200, headers },
      );

    const res = await fetchDocPage(url, mockFetchFromMap({ [`${url}.md`]: () => makeStreamResponse({ "content-type": "text/markdown" }) }), { maxBytes: 100 });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("exceeds");
    expect(cancelled).toBe(true);
    expect(pulls).toBe(3);

    // Lying small Content-Length header is still cut off mid-stream.
    pulls = 0;
    cancelled = false;
    const lying = await fetchDocPage(
      url,
      mockFetchFromMap({ [`${url}.md`]: () => makeStreamResponse({ "content-type": "text/markdown", "content-length": "10" }) }),
      { maxBytes: 100 },
    );
    expect(lying.ok).toBe(false);
    expect(cancelled).toBe(true);
    expect(pulls).toBe(3);

    // Exact byte boundary and a 4-byte UTF-8 sequence split across chunks decode cleanly.
    const rocket = encoder.encode("hi 🚀");
    const splitStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(rocket.slice(0, 5));
        controller.enqueue(rocket.slice(5));
        controller.close();
      },
    });
    const exact = await fetchDocPage(
      url,
      mockFetchFromMap({ [`${url}.md`]: () => new Response(splitStream, { status: 200, headers: { "content-type": "text/markdown" } }) }),
      { maxBytes: rocket.byteLength },
    );
    expect(exact).toMatchObject({ ok: true, body: "hi 🚀" });
  });

  it("rejects non-https initial URLs (http, file, ftp, javascript) without invoking fetch", async () => {
    const seen: string[] = [];
    const fetcher = (async (input: RequestInfo | URL) => {
      seen.push(String(input));
      return new Response("should not be called", { status: 200 });
    }) as typeof fetch;
    for (const bad of [
      "http://platform.claude.com/docs/en/about-claude/pricing",
      "file:///etc/passwd",
      "ftp://example.com/pricing.md",
      "javascript:alert(1)",
    ]) {
      const res = await fetchDocPage(bad, fetcher);
      expect(res.ok, bad).toBe(false);
      if (!res.ok) {
        expect(res.httpStatus, bad).toBeNull();
        expect(res.error, bad).toMatch(/unsupported URL protocol/);
      }
    }
    expect(seen).toEqual([]);
  });

  it("follows valid https redirects with redirect=manual and blocks non-https hops, loops, missing Location, and excess hops", async () => {
    const moved = "https://platform.claude.com/docs/en/models/opus-5-5/specs.md";
    const seen: { url: string; redirect: RequestRedirect | undefined }[] = [];
    const okRedirectFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = String(input);
      seen.push({ url: target, redirect: init?.redirect });
      if (target === `${url}.md`) {
        return new Response(null, { status: 301, headers: { location: "/docs/en/models/opus-5-5/specs.md" } });
      }
      return new Response("# Specs", { status: 200, headers: { "content-type": "text/markdown" } });
    }) as typeof fetch;
    const followed = await fetchDocPage(url, okRedirectFetch);
    expect(followed).toMatchObject({ ok: true, fetchUrl: `${url}.md`, finalUrl: moved, redirected: true, body: "# Specs" });
    expect(seen).toEqual([
      { url: `${url}.md`, redirect: "manual" },
      { url: moved, redirect: "manual" },
    ]);

    // Refuse non-https redirect targets without calling fetch on them.
    for (const badTarget of [
      "http://platform.claude.com/docs/en/models/opus-5-5/overview.md",
      "file:///etc/passwd",
      "ftp://example.com/doc.md",
      "javascript:alert(1)",
    ]) {
      const calls: string[] = [];
      const downgradeFetch = (async (input: RequestInfo | URL) => {
        calls.push(String(input));
        return new Response(null, { status: 302, headers: { location: badTarget } });
      }) as typeof fetch;
      const refused = await fetchDocPage(url, downgradeFetch);
      expect(refused.ok, badTarget).toBe(false);
      if (!refused.ok) {
        expect(refused.httpStatus, badTarget).toBe(302);
        expect(refused.finalUrl, badTarget).toBeNull();
        expect(refused.error, badTarget).toMatch(/refused redirect to unsupported protocol/);
      }
      expect(calls, badTarget).toEqual([`${url}.md`]);
    }

    // Redirect loop stops immediately on revisiting a URL.
    const loopCalls: string[] = [];
    const loopFetch = (async (input: RequestInfo | URL) => {
      const target = String(input);
      loopCalls.push(target);
      return new Response(null, { status: 302, headers: { location: target === `${url}.md` ? moved : `${url}.md` } });
    }) as typeof fetch;
    const looped = await fetchDocPage(url, loopFetch);
    expect(looped).toMatchObject({ ok: false, httpStatus: 302, redirected: true, error: "redirect loop detected" });
    expect(loopCalls).toEqual([`${url}.md`, moved]);

    // Exceeding maxRedirects is refused cleanly.
    let hop = 0;
    const chainFetch = (async () => {
      hop += 1;
      return new Response(null, { status: 307, headers: { location: `https://platform.claude.com/hop-${hop}.md` } });
    }) as typeof fetch;
    const tooMany = await fetchDocPage(url, chainFetch, { maxRedirects: 2 });
    expect(tooMany).toMatchObject({ ok: false, httpStatus: 307, redirected: true, error: "too many redirects (limit 2)" });
    expect(hop).toBe(3);

    // Missing Location header fails cleanly without throwing.
    const noLoc = await fetchDocPage(url, (async () => new Response(null, { status: 302 })) as typeof fetch);
    expect(noLoc).toMatchObject({ ok: false, httpStatus: 302, error: "HTTP 302 (redirect missing Location header)" });

    // Stubbed response whose final response.url is http: is also refused.
    const sneakyFetch = (async () => {
      const res = new Response("# sneaky", { status: 200, headers: { "content-type": "text/markdown" } });
      Object.defineProperty(res, "url", { value: "http://platform.claude.com/downgraded.md" });
      return res;
    }) as typeof fetch;
    const sneaky = await fetchDocPage(url, sneakyFetch);
    expect(sneaky.ok).toBe(false);
    if (!sneaky.ok) expect(sneaky.error).toMatch(/refused redirect to unsupported protocol \(http:\)/);
  });

  it("falls back once to HTML when .md returns 404 or 406, and confirms a valid HTML page", async () => {
    const html = `<!doctype html><html><head><link rel="canonical" href="${url}"></head><body>
      <h3>Model IDs</h3><table><tr><th>Platform</th><th>Model ID</th></tr><tr><td>Claude API</td><td><code>claude-opus-5-5</code></td></tr></table>
      <h3>Capabilities</h3><table><tr><th>Feature</th><th>Value</th></tr><tr><td>Context window</td><td>1M tokens</td></tr><tr><td>Max output</td><td>128K tokens</td></tr></table>
    </body></html>`;
    const seen: string[] = [];
    const fetcher = (async (input: RequestInfo | URL) => {
      const target = String(input);
      seen.push(target);
      if (target.endsWith(".md")) return new Response("not found", { status: 404 });
      const res = new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
      Object.defineProperty(res, "url", { value: target });
      return res;
    }) as typeof fetch;
    const fetched = await fetchDocPage(url, fetcher);
    expect(seen).toEqual([`${url}.md`, url]);
    expect(fetched).toMatchObject({ ok: true, format: "html", httpStatus: 200 });
    const checked = checkProviderDocsSet({
      file: anthropicFile,
      fetched: allFixturePages(anthropicFile, ANTHROPIC_FIXTURES, { "opus-5-5": fetched }),
      today: "2026-12-07",
    });
    expect(checked.pages["opus-5-5"]!.status).toBe("confirmed");
    expect(checked.pages["opus-5-5"]!.format).toBe("html");
  });
});

describe("mergeDocsCheckFile: last-confirmed preservation and 7-day cadence", () => {
  const confirmedSet = (today: string, proseSuffix = ""): ProviderDocsSetCheck => {
    const pages = allFixturePages(anthropicFile, ANTHROPIC_FIXTURES);
    const effort = pages.effort!;
    if (effort.ok && proseSuffix) pages.effort = { ...effort, body: `${effort.body}\n${proseSuffix}` };
    return checkProviderDocsSet({ file: anthropicFile, fetched: pages, today });
  };

  it("keeps previous confirmed date within 7 days (even when unrelated prose changes) and refreshes at 7 days or with force", () => {
    const day0 = mergeDocsCheckFile(undefined, { schema: 1, sets: { "anthropic-docs": confirmedSet("2026-12-07") } }, "2026-12-07");
    expect(day0.changed).toBe(true);
    expect(day0.file.sets["anthropic-docs"]!.pages.effort!.confirmed).toBe("2026-12-07");

    const day3 = mergeDocsCheckFile(day0.file, { schema: 1, sets: { "anthropic-docs": confirmedSet("2026-12-10", "unrelated note") } }, "2026-12-10");
    expect(day3.changed).toBe(false);
    expect(day3.file.sets["anthropic-docs"]!.pages.effort!.confirmed).toBe("2026-12-07");

    const forced = mergeDocsCheckFile(day0.file, { schema: 1, sets: { "anthropic-docs": confirmedSet("2026-12-10") } }, "2026-12-10", { force: true });
    expect(forced.changed).toBe(true);
    expect(forced.file.sets["anthropic-docs"]!.pages.effort!.confirmed).toBe("2026-12-10");

    const day7 = mergeDocsCheckFile(day0.file, { schema: 1, sets: { "anthropic-docs": confirmedSet("2026-12-14") } }, "2026-12-14");
    expect(day7.changed).toBe(true);
    expect(day7.file.sets["anthropic-docs"]!.pages.effort!.confirmed).toBe("2026-12-14");
  });

  it("preserves prior confirmed date across transient fetch_failed (403) and avoids churn on repeated failures", () => {
    const day0 = mergeDocsCheckFile(undefined, { schema: 1, sets: { "anthropic-docs": confirmedSet("2026-12-07") } }, "2026-12-07");
    const failedPricing: FetchedDocPage = {
      ok: false,
      fetchUrl: `${anthropicFile.pages.pricing!.url}.md`,
      finalUrl: null,
      redirected: false,
      httpStatus: 403,
      contentType: "text/html",
      botBlocked: true,
      error: "HTTP 403 (anti-bot / CAPTCHA interstitial page)",
    };
    const failSet = (day: string) =>
      checkProviderDocsSet({ file: anthropicFile, fetched: allFixturePages(anthropicFile, ANTHROPIC_FIXTURES, { pricing: failedPricing }), today: day });

    const day1 = mergeDocsCheckFile(day0.file, { schema: 1, sets: { "anthropic-docs": failSet("2026-12-08") } }, "2026-12-08");
    expect(day1.changed).toBe(true);
    expect(day1.file.sets["anthropic-docs"]!.pages.pricing!.status).toBe("unreadable");
    expect(day1.file.sets["anthropic-docs"]!.pages.pricing!.outcome).toBe("fetch_failed");
    expect(day1.file.sets["anthropic-docs"]!.pages.pricing!.confirmed).toBe("2026-12-07");
    expect(day1.file.sets["anthropic-docs"]!.values["claude-opus-5-5"]?.price?.confirmed).toBe("2026-12-07");

    const day2 = mergeDocsCheckFile(day1.file, { schema: 1, sets: { "anthropic-docs": failSet("2026-12-09") } }, "2026-12-09");
    expect(day2.changed).toBe(false);
  });

  it("keeps preserved sets byte-identical without re-dating confirmed dates after 7 days or with force", () => {
    const ccSet = (today: string) =>
      checkProviderDocsSet({ file: claudeCodeFile, fetched: allFixturePages(claudeCodeFile, CLAUDE_CODE_FIXTURES), today });
    const day0 = mergeDocsCheckFile(
      undefined,
      { schema: 1, sets: { "anthropic-docs": confirmedSet("2026-12-06"), "claude-code-docs": ccSet("2026-12-06") } },
      "2026-12-06",
    );
    const originalAnthropicJson = JSON.stringify(day0.file.sets["anthropic-docs"]);

    // Day +9 (>= 7 days): only claude-code-docs is checked; anthropic-docs stays byte-identical at 2026-12-06.
    const day9 = mergeDocsCheckFile(
      day0.file,
      { schema: 1, sets: { "claude-code-docs": ccSet("2026-12-15") } },
      "2026-12-15",
      { preserveSets: ["anthropic-docs"] },
    );
    expect(day9.changed).toBe(true);
    expect(JSON.stringify(day9.file.sets["anthropic-docs"])).toBe(originalAnthropicJson);
    expect(day9.file.sets["claude-code-docs"]!.pages["prompt-caching"]!.confirmed).toBe("2026-12-15");

    // Same with force: true and even when caller also passes the preserved set inside next.sets.
    const forced = mergeDocsCheckFile(
      day0.file,
      { schema: 1, sets: { "anthropic-docs": day0.file.sets["anthropic-docs"]!, "claude-code-docs": ccSet("2026-12-07") } },
      "2026-12-07",
      { force: true, preserveSets: ["anthropic-docs"] },
    );
    expect(forced.changed).toBe(true);
    expect(JSON.stringify(forced.file.sets["anthropic-docs"])).toBe(originalAnthropicJson);
    expect(forced.file.sets["claude-code-docs"]!.pages["prompt-caching"]!.confirmed).toBe("2026-12-07");

    // Within 7 days and unchanged: changed stays false even if preserved set is >7 days old.
    const day16Unchanged = mergeDocsCheckFile(
      day9.file,
      { schema: 1, sets: { "claude-code-docs": ccSet("2026-12-16") } },
      "2026-12-16",
      { preserveSets: ["anthropic-docs"] },
    );
    expect(day16Unchanged.changed).toBe(false);
    expect(JSON.stringify(day16Unchanged.file.sets["anthropic-docs"])).toBe(originalAnthropicJson);
  });
});

describe("end-to-end publish() and sync() integration", () => {
  it("withdraws ONLY Opus 5.5 price (and its subscription reference) on differs, leaving other entries and limits on provider-docs", () => {
    const changedPricing = readFileSync(join(ANTHROPIC_FIXTURES, "pricing.md"), "utf8").replace(
      "| Claude Opus 5.5 | $4 / MTok |",
      "| Claude Opus 5.5 | $3 / MTok |",
    );
    const setCheck = checkProviderDocsSet({
      file: anthropicFile,
      fetched: allFixturePages(anthropicFile, ANTHROPIC_FIXTURES, { pricing: okMd(anthropicFile.pages.pricing!.url, changedPricing) }),
      today: "2026-12-21",
    });
    const dataDir = smallAnthropicDataDir({ withClaudeCode: true, checkFile: { schema: 1, sets: { "anthropic-docs": setCheck } } });
    const report = publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-12-21T15:00:00Z") });
    expect(report.ok).toBe(true);
    const { index, meta, entries } = readPublished(dataDir);

    const opus = index.entries.find((e) => e.ref === "anthropic/claude-opus-5-5")!;
    const sonnet = index.entries.find((e) => e.ref === "anthropic/claude-sonnet-5-5")!;
    const opusSub = index.entries.find((e) => e.ref === "claude-subscription/claude-opus-5-5")!;
    const sonnetSub = index.entries.find((e) => e.ref === "claude-subscription/claude-sonnet-5-5")!;

    expect(opus.safe.price.source).toBe("models.dev");
    expect(opus.safe.price.sources.map((s) => s.source)).not.toContain("provider-docs");
    expect(opusSub.safe.price.source).toBe("models.dev");
    // Opus limits, cache, effort remain confirmed on provider-docs with date bumped to confirmed day.
    expect(opus.safe.input_window).toMatchObject({ source: "provider-docs", date: "2026-12-21" });
    expect(opus.safe.max_output).toMatchObject({ source: "provider-docs", date: "2026-12-21" });
    expect(opus.effort.default_from).toMatchObject({ source: "provider-docs", date: "2026-12-21" });
    // Sonnet price (on the very same pricing page!) remains provider-docs with confirmed date.
    expect(sonnet.safe.price).toMatchObject({ source: "provider-docs", date: "2026-12-21" });
    expect(sonnetSub.safe.price).toMatchObject({ source: "provider-docs", date: "2026-12-21" });
    expect(entries("anthropic")["claude-sonnet-5-5"]!.providers_dev.pricing.evidence[0]!.date).toBe("2026-12-21");

    // Warning emitted; quote-only claude-code-docs produces zero provider-docs-unrecorded warnings.
    expect(meta.issues.filter((i) => i.code === "provider-docs-withdrawn").map((i) => i.target)).toEqual(["anthropic/claude-opus-5-5#price"]);
    expect(meta.issues.filter((i) => i.code === "provider-docs-unrecorded")).toEqual([]);

    // Provider docs check contract shape: exact 4 keys per page, status in PAGE_STATUSES.
    const metaAnthropic = meta.provider_docs.find((s) => s.id === "anthropic-docs")!;
    for (const p of metaAnthropic.pages) {
      expect(Object.keys(p).sort()).toEqual(["confirmed", "read", "status", "url"]);
      expect(PAGE_STATUSES).toContain(p.status);
    }
    expect(metaAnthropic.pages.find((p) => p.url.endsWith("/pricing"))).toMatchObject({ status: "differs", confirmed: null });
    expect(metaAnthropic.pages.find((p) => p.url.endsWith("/effort"))).toMatchObject({ status: "confirmed", confirmed: "2026-12-21" });
    // claude-code-docs had no entry in checkFile -> unchecked.
    const metaCc = meta.provider_docs.find((s) => s.id === "claude-code-docs")!;
    expect(metaCc.pages.every((p) => p.status === "unchecked" && p.confirmed === null)).toBe(true);
  });

  it("immediately supersedes an old differs withdrawal when a person edits anthropic.yaml (even on the same day)", () => {
    const changedPricing = readFileSync(join(ANTHROPIC_FIXTURES, "pricing.md"), "utf8").replace("| Claude Opus 5.5 | $4 / MTok |", "| Claude Opus 5.5 | $3 / MTok |");
    const setCheck = checkProviderDocsSet({
      file: anthropicFile,
      fetched: allFixturePages(anthropicFile, ANTHROPIC_FIXTURES, { pricing: okMd(anthropicFile.pages.pricing!.url, changedPricing) }),
      today: "2026-12-21",
    });
    const dataDir = smallAnthropicDataDir({
      checkFile: { schema: 1, sets: { "anthropic-docs": setCheck } },
      mutateAnthropic: (raw) => {
        const doc = parseYaml(raw) as Record<string, unknown>;
        (doc.pages as Record<string, { read: string }>).pricing!.read = "2026-12-21";
        return stringify(doc);
      },
    });
    const report = publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-12-21T16:00:00Z") });
    expect(report.ok).toBe(true);
    const { index, meta } = readPublished(dataDir);
    expect(index.entries.find((e) => e.ref === "anthropic/claude-opus-5-5")!.safe.price).toMatchObject({ source: "provider-docs", date: "2026-12-21" });
    expect(meta.provider_docs[0]!.pages.find((p) => p.url.endsWith("/pricing"))).toEqual({
      url: anthropicFile.pages.pricing!.url,
      read: "2026-12-21",
      confirmed: null,
      status: "unchecked",
    });
    // Other pages whose YAML did not change remain confirmed.
    expect(meta.provider_docs[0]!.pages.find((p) => p.url.endsWith("/effort"))?.status).toBe("confirmed");
  });

  it("keeps values published on fetch_failed / unreadable and falls back to unchecked on corrupt provider-docs.json", () => {
    const badJsonDir = smallAnthropicDataDir({ checkFile: "{not json" });
    const badJsonReport = publish({ dataDir: badJsonDir, rootDir: ROOT, now: () => new Date("2026-12-07T16:00:00Z") });
    expect(badJsonReport.ok).toBe(true);
    const badMeta = readPublished(badJsonDir).meta;
    expect(badMeta.issues.some((i) => i.code === "provider-docs-unreadable" && i.target === "data/sources/provider-docs.json")).toBe(true);
    expect(badMeta.provider_docs[0]!.pages.every((p) => p.status === "unchecked" && p.confirmed === null)).toBe(true);

    const badSchemaDir = smallAnthropicDataDir({ checkFile: JSON.stringify({ schema: 99, sets: {} }) });
    const badSchemaReport = publish({ dataDir: badSchemaDir, rootDir: ROOT, now: () => new Date("2026-12-07T16:00:00Z") });
    expect(badSchemaReport.ok).toBe(true);
    expect(readPublished(badSchemaDir).meta.issues.some((i) => i.code === "provider-docs-unreadable")).toBe(true);

    const failedPricing: FetchedDocPage = {
      ok: false,
      fetchUrl: `${anthropicFile.pages.pricing!.url}.md`,
      finalUrl: null,
      redirected: false,
      httpStatus: 503,
      contentType: null,
      error: "HTTP 503",
    };
    const setCheck = checkProviderDocsSet({
      file: anthropicFile,
      fetched: allFixturePages(anthropicFile, ANTHROPIC_FIXTURES, { pricing: failedPricing }),
      today: "2026-12-07",
    });
    setCheck.pages.pricing!.confirmed = "2026-12-05";
    setCheck.values["claude-opus-5-5"]!.price!.confirmed = "2026-12-05";
    const failDir = smallAnthropicDataDir({ checkFile: { schema: 1, sets: { "anthropic-docs": setCheck } } });
    const failReport = publish({ dataDir: failDir, rootDir: ROOT, now: () => new Date("2026-12-07T16:00:00Z") });
    expect(failReport.ok).toBe(true);
    const { index, meta } = readPublished(failDir);
    // Price stands with preserved confirmed date 2026-12-05!
    expect(index.entries.find((e) => e.ref === "anthropic/claude-opus-5-5")!.safe.price).toMatchObject({ source: "provider-docs", date: "2026-12-05" });
    expect(meta.issues.some((i) => i.code === "provider-docs-unreadable" && i.target === "anthropic-docs#pricing")).toBe(true);
    expect(docsMeta(anthropicFile, setCheck).pages.find((p) => p.url.endsWith("/pricing"))).toMatchObject({ status: "unreadable", confirmed: "2026-12-05" });
  });

  it("runs via sync --only=docs without failing ok or clobbering existing sync-status.json fields, and emits summary", async () => {
    const dataDir = smallAnthropicDataDir({ withClaudeCode: true });
    writeFileSync(
      join(dataDir, "sync-status.json"),
      JSON.stringify({ last_attempt_at: "2026-12-06T00:00:00Z", last_attempt_ok: true, upstream: "unchanged", measurements: "unchanged", pi: { last_attempt_at: "2026-12-06T00:00:00Z", status: "unchanged" } }),
    );
    const fixtureMap: Record<string, () => Response> = {};
    for (const [id, page] of Object.entries(anthropicFile.pages)) {
      const body = readFileSync(join(ANTHROPIC_FIXTURES, `${id}.md`), "utf8");
      fixtureMap[`${page.url}.md`] = () => new Response(body, { status: 200, headers: { "content-type": "text/markdown; charset=utf-8" } });
    }
    for (const [id, page] of Object.entries(claudeCodeFile.pages)) {
      const body = readFileSync(join(CLAUDE_CODE_FIXTURES, `${id}.md`), "utf8");
      fixtureMap[`${page.url}.md`] = () => new Response(body, { status: 200, headers: { "content-type": "text/markdown; charset=utf-8" } });
    }
    const report = await sync({ dataDir, fetch: mockFetchFromMap(fixtureMap), only: "docs", now: () => new Date("2026-12-07T15:00:00Z") });
    expect(report.ok).toBe(true);
    expect(report.upstream.status).toBe("skipped");
    expect(report.pi.status).toBe("skipped");
    expect(report.docs?.status).toBe("updated");
    expect(existsSync(join(dataDir, "sources/provider-docs.json"))).toBe(true);
    expect(existsSync(join(dataDir, "sources/provider-docs.meta.json"))).toBe(true);
    const stored = ProviderDocsCheckFile.parse(JSON.parse(readFileSync(join(dataDir, "sources/provider-docs.json"), "utf8")));
    expect(Object.keys(stored.sets).sort()).toEqual(["anthropic-docs", "claude-code-docs"]);
    const status = JSON.parse(readFileSync(join(dataDir, "sync-status.json"), "utf8"));
    expect(status).toMatchObject({ last_attempt_ok: true, upstream: "unchanged", pi: { status: "unchanged" }, docs: { status: "updated" } });

    // Second run same day -> unchanged.
    const second = await sync({ dataDir, fetch: mockFetchFromMap(fixtureMap), only: "docs", now: () => new Date("2026-12-07T18:00:00Z") });
    expect(second.docs?.status).toBe("unchanged");

    // writeStepOutputs appends docs= only when present and not skipped.
    const outPath = join(tempDataDir(), "gh-output");
    writeFileSync(outPath, "");
    writeStepOutputs(report, outPath);
    expect(readFileSync(outPath, "utf8")).toBe("docs=updated\npi_revision7=snapshot\n");

    // formatDocsCheckSummary prints a clean markdown table.
    const summaryMd = formatDocsCheckSummary(stored, "2026-12-07T15:00:00.000Z");
    expect(summaryMd).toContain("## Provider docs");
    expect(summaryMd).toContain("`anthropic-docs`");
    expect(summaryMd).toContain("`claude-code-docs`");

    // Transient 500 across every URL still keeps report.ok === true and preserves prior confirmed dates.
    const failing = (async () => new Response("down", { status: 500 })) as typeof fetch;
    const third = await runProviderDocsCheck({ dataDir, fetch: failing, write: true, now: () => new Date("2026-12-08T00:00:00Z") });
    expect(third.hasDiffers).toBe(false);
    expect(third.hasUnreadable).toBe(true);
    expect(third.merged.sets["anthropic-docs"]!.pages.pricing!.confirmed).toBe("2026-12-07");
    expect(third.merged.sets["anthropic-docs"]!.pages.pricing!.outcome).toBe("fetch_failed");
  });
});

describe("D7 withdrawal stickiness across inconclusive re-checks", () => {
  const pricingUrl = `${anthropicFile.pages.pricing!.url}.md`;
  const basePricing = readFileSync(join(ANTHROPIC_FIXTURES, "pricing.md"), "utf8");
  const haikuDiffPricing = basePricing.replace(
    "| Claude Haiku 5.5 (for prompts up to 100,000 tokens) | $0.10 / MTok |",
    "| Claude Haiku 5.5 (for prompts up to 100,000 tokens) | $0.12 / MTok |",
  );

  function fixtureFetch(pricingHandler: () => Response | Promise<Response>): typeof fetch {
    const map: Record<string, () => Response | Promise<Response>> = {};
    for (const [id, page] of Object.entries(anthropicFile.pages)) {
      const body = readFileSync(join(ANTHROPIC_FIXTURES, `${id}.md`), "utf8");
      map[`${page.url}.md`] = () => new Response(body, { status: 200, headers: { "content-type": "text/markdown; charset=utf-8" } });
    }
    map[pricingUrl] = pricingHandler;
    return mockFetchFromMap(map);
  }

  const mdOk = (body: string) => () => new Response(body, { status: 200, headers: { "content-type": "text/markdown; charset=utf-8" } });

  it("keeps Haiku $0.12 differs withdrawn across HTTP 403 (even with force) via sync --only=docs + publish, without churning snapshot", async () => {
    const dataDir = smallAnthropicDataDir();
    // Day 0: clean confirmed read establishes prior confirmed date.
    await sync({ dataDir, fetch: fixtureFetch(mdOk(basePricing)), only: "docs", now: () => new Date("2026-12-06T12:00:00Z") });

    // Day 1: live page contradicts Haiku base input ($0.12 vs authored $0.10) -> differs & withdrawn.
    const rDiff = await sync({ dataDir, fetch: fixtureFetch(mdOk(haikuDiffPricing)), only: "docs", now: () => new Date("2026-12-07T12:00:00Z") });
    expect(rDiff.ok).toBe(true);
    expect(rDiff.docs?.status).toBe("updated");
    const snapshotAfterDiff = readFileSync(join(dataDir, "sources/provider-docs.json"), "utf8");

    // Day 2: pricing returns HTTP 403 (bot block / fetch_failed) -> must STAY differs and withdrawn!
    const r403 = await sync({
      dataDir,
      fetch: fixtureFetch(() => new Response("<html><title>Just a moment...</title></html>", { status: 403, headers: { "cf-mitigated": "challenge", "content-type": "text/html" } })),
      only: "docs",
      now: () => new Date("2026-12-08T12:00:00Z"),
    });
    expect(r403.ok).toBe(true);
    expect(r403.docs?.status).toBe("unchanged");
    expect(readFileSync(join(dataDir, "sources/provider-docs.json"), "utf8")).toBe(snapshotAfterDiff);

    // Latest run metadata still exposes the fresh HTTP 403 fetch_failed for operator visibility.
    const metaFile = JSON.parse(readFileSync(join(dataDir, "sources/provider-docs.meta.json"), "utf8")) as {
      sets: { "anthropic-docs": { pages: { pricing: { http_status: number; status: string; outcome: string } } } };
    };
    expect(metaFile.sets["anthropic-docs"].pages.pricing).toMatchObject({ http_status: 403, status: "unreadable", outcome: "fetch_failed" });

    // Forced re-check hitting HTTP 403 also keeps the withdrawal intact.
    const r403Force = await sync({
      dataDir,
      fetch: fixtureFetch(() => new Response("forbidden", { status: 403 })),
      only: "docs",
      force: true,
      now: () => new Date("2026-12-08T18:00:00Z"),
    });
    expect(r403Force.ok).toBe(true);
    const stored = ProviderDocsCheckFile.parse(JSON.parse(readFileSync(join(dataDir, "sources/provider-docs.json"), "utf8")));
    expect(stored.sets["anthropic-docs"]!.pages.pricing).toMatchObject({ status: "differs", outcome: "changed", confirmed: "2026-12-06" });
    expect(stored.sets["anthropic-docs"]!.pages.pricing!.differences).toHaveLength(1);
    expect(stored.sets["anthropic-docs"]!.values["claude-haiku-5-5"]?.price?.status).toBe("differs");

    // Published catalog still withdraws Haiku's price to models.dev with provider-docs-withdrawn.
    const pub = publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-12-08T18:05:00Z") });
    expect(pub.ok).toBe(true);
    const { index, meta } = readPublished(dataDir);
    expect(index.entries.find((e) => e.ref === "anthropic/claude-haiku-5-5")!.safe.price.source).toBe("models.dev");
    expect(index.entries.find((e) => e.ref === "anthropic/claude-opus-5-5")!.safe.price.source).toBe("provider-docs");
    expect(meta.issues.filter((i) => i.code === "provider-docs-withdrawn").map((i) => i.target)).toEqual(["anthropic/claude-haiku-5-5#price"]);
    expect(meta.provider_docs[0]!.pages.find((p) => p.url.endsWith("/pricing"))).toMatchObject({ status: "differs", confirmed: "2026-12-06" });
  });

  it("keeps differs withdrawn across request timeouts and unparseable tables", async () => {
    const dataDir = smallAnthropicDataDir();
    await sync({ dataDir, fetch: fixtureFetch(mdOk(haikuDiffPricing)), only: "docs", now: () => new Date("2026-12-07T12:00:00Z") });
    const snapshotAfterDiff = readFileSync(join(dataDir, "sources/provider-docs.json"), "utf8");

    // Timeout
    const rTimeout = await sync({
      dataDir,
      fetch: fixtureFetch(() => {
        const err = new Error("signal timed out");
        err.name = "TimeoutError";
        return Promise.reject(err);
      }),
      only: "docs",
      now: () => new Date("2026-12-08T12:00:00Z"),
    });
    expect(rTimeout.ok).toBe(true);
    expect(rTimeout.docs?.status).toBe("unchanged");
    expect(readFileSync(join(dataDir, "sources/provider-docs.json"), "utf8")).toBe(snapshotAfterDiff);

    // Unparseable / broken table header
    const brokenTable = basePricing.replace("Base input tokens", "Renamed column");
    const rBroken = await sync({ dataDir, fetch: fixtureFetch(mdOk(brokenTable)), only: "docs", now: () => new Date("2026-12-09T12:00:00Z") });
    expect(rBroken.ok).toBe(true);
    expect(rBroken.docs?.status).toBe("unchanged");
    expect(readFileSync(join(dataDir, "sources/provider-docs.json"), "utf8")).toBe(snapshotAfterDiff);

    const pub = publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-12-09T12:05:00Z") });
    expect(pub.ok).toBe(true);
    const { index, meta } = readPublished(dataDir);
    expect(index.entries.find((e) => e.ref === "anthropic/claude-haiku-5-5")!.safe.price.source).toBe("models.dev");
    expect(meta.issues.filter((i) => i.code === "provider-docs-withdrawn").map((i) => i.target)).toEqual(["anthropic/claude-haiku-5-5#price"]);
  });

  it("clears a stuck differs withdrawal cleanly on a subsequent confirmed read ($0.10)", async () => {
    const dataDir = smallAnthropicDataDir();
    await sync({ dataDir, fetch: fixtureFetch(mdOk(haikuDiffPricing)), only: "docs", now: () => new Date("2026-12-07T12:00:00Z") });
    await sync({ dataDir, fetch: fixtureFetch(() => new Response("forbidden", { status: 403 })), only: "docs", now: () => new Date("2026-12-08T12:00:00Z") });

    const rConfirmed = await sync({ dataDir, fetch: fixtureFetch(mdOk(basePricing)), only: "docs", now: () => new Date("2026-12-09T12:00:00Z") });
    expect(rConfirmed.ok).toBe(true);
    expect(rConfirmed.docs?.status).toBe("updated");

    const pub = publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-12-09T12:05:00Z") });
    expect(pub.ok).toBe(true);
    const { index, meta } = readPublished(dataDir);
    expect(index.entries.find((e) => e.ref === "anthropic/claude-haiku-5-5")!.safe.price).toMatchObject({ source: "provider-docs", date: "2026-12-09" });
    expect(meta.issues.filter((i) => i.code === "provider-docs-withdrawn")).toEqual([]);
    expect(meta.provider_docs[0]!.pages.find((p) => p.url.endsWith("/pricing"))).toMatchObject({ status: "confirmed", confirmed: "2026-12-09" });
  });

  it("does NOT stick old differs across an authored YAML edit followed by HTTP 403", async () => {
    const dataDir = smallAnthropicDataDir();
    await sync({ dataDir, fetch: fixtureFetch(mdOk(haikuDiffPricing)), only: "docs", now: () => new Date("2026-12-07T12:00:00Z") });

    // Owner updates anthropic.yaml to match $0.12 (with 0.5x batch $0.06) and bumps pricing read date.
    const yamlPath = join(dataDir, "authored/provider-docs/anthropic.yaml");
    const edited = readFileSync(yamlPath, "utf8")
      .replace('pricing:\n    url: https://platform.claude.com/docs/en/about-claude/pricing\n    read: "2026-12-02"', 'pricing:\n    url: https://platform.claude.com/docs/en/about-claude/pricing\n    read: "2026-12-08"')
      .replace("prompt_up_to: 100000, input: 0.10,", "prompt_up_to: 100000, input: 0.12,")
      .replace("prompt_up_to: 100000, input: 0.05,", "prompt_up_to: 100000, input: 0.06,");
    writeFileSync(yamlPath, edited);

    // Next sync encounters HTTP 403: authored_sha256 changed, so old differs MUST be superseded (not sticky).
    const r403 = await sync({ dataDir, fetch: fixtureFetch(() => new Response("forbidden", { status: 403 })), only: "docs", now: () => new Date("2026-12-08T12:00:00Z") });
    expect(r403.ok).toBe(true);
    expect(r403.docs?.status).toBe("updated");
    const stored = ProviderDocsCheckFile.parse(JSON.parse(readFileSync(join(dataDir, "sources/provider-docs.json"), "utf8")));
    expect(stored.sets["anthropic-docs"]!.pages.pricing).toMatchObject({ status: "unreadable", outcome: "fetch_failed", confirmed: null, differences: [] });
    expect(stored.sets["anthropic-docs"]!.values["claude-haiku-5-5"]?.price?.status).toBe("unreadable");

    const pub = publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-12-08T12:05:00Z") });
    expect(pub.ok).toBe(true);
    const { index, meta } = readPublished(dataDir);
    expect(index.entries.find((e) => e.ref === "anthropic/claude-haiku-5-5")!.safe.price).toMatchObject({ source: "provider-docs", date: "2026-12-08" });
    expect(meta.issues.filter((i) => i.code === "provider-docs-withdrawn")).toEqual([]);
  });

  it("keeps a single previously-differs quantity withdrawn when its row becomes unreadable on an otherwise readable differs page", async () => {
    const dataDir = smallAnthropicDataDir();
    // Run 1: both Opus ($3 vs $4) and Haiku ($0.12 vs $0.10) differ.
    const bothDiff = haikuDiffPricing.replace("| Claude Opus 5.5 | $4 / MTok |", "| Claude Opus 5.5 | $3 / MTok |");
    await sync({ dataDir, fetch: fixtureFetch(mdOk(bothDiff)), only: "docs", now: () => new Date("2026-12-07T12:00:00Z") });

    // Run 2: page stays readable overall (status: differs via Opus $3), while Haiku's input cell becomes unreadable ("TBD").
    const opusDiffHaikuUnreadable = basePricing
      .replace("| Claude Opus 5.5 | $4 / MTok |", "| Claude Opus 5.5 | $3 / MTok |")
      .replace("| Claude Haiku 5.5 (for prompts up to 100,000 tokens) | $0.10 / MTok |", "| Claude Haiku 5.5 (for prompts up to 100,000 tokens) | TBD |");
    const r2 = await sync({ dataDir, fetch: fixtureFetch(mdOk(opusDiffHaikuUnreadable)), only: "docs", now: () => new Date("2026-12-08T12:00:00Z") });
    expect(r2.ok).toBe(true);
    expect(r2.docs?.status).toBe("updated");
    const stored = ProviderDocsCheckFile.parse(JSON.parse(readFileSync(join(dataDir, "sources/provider-docs.json"), "utf8")));
    expect(stored.sets["anthropic-docs"]!.pages.pricing!.status).toBe("differs");
    expect(stored.sets["anthropic-docs"]!.values["claude-opus-5-5"]?.price?.status).toBe("differs");
    expect(stored.sets["anthropic-docs"]!.values["claude-haiku-5-5"]?.price?.status).toBe("differs");
    expect(stored.sets["anthropic-docs"]!.values["claude-haiku-5-5"]?.price?.detail).toContain("authored $0.10, live $0.12");
    expect(stored.sets["anthropic-docs"]!.values["claude-sonnet-5-5"]?.price?.status).toBe("confirmed");
    expect(stored.sets["anthropic-docs"]!.pages.pricing!.differences.map((d) => d.target).sort()).toEqual([
      "claude-haiku-5-5#price",
      "claude-opus-5-5#price",
    ]);

    // Repeating Run 2 on a later day does not churn provider-docs.json.
    const r3 = await sync({ dataDir, fetch: fixtureFetch(mdOk(opusDiffHaikuUnreadable)), only: "docs", now: () => new Date("2026-12-09T12:00:00Z") });
    expect(r3.docs?.status).toBe("unchanged");

    // Both Opus and Haiku remain withdrawn in publish().
    const pub = publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-12-09T12:05:00Z") });
    expect(pub.ok).toBe(true);
    const { index, meta } = readPublished(dataDir);
    expect(index.entries.find((e) => e.ref === "anthropic/claude-opus-5-5")!.safe.price.source).toBe("models.dev");
    expect(index.entries.find((e) => e.ref === "anthropic/claude-haiku-5-5")!.safe.price.source).toBe("models.dev");
    expect(index.entries.find((e) => e.ref === "anthropic/claude-sonnet-5-5")!.safe.price.source).toBe("provider-docs");
    expect(meta.issues.filter((i) => i.code === "provider-docs-withdrawn").map((i) => i.target).sort()).toEqual([
      "anthropic/claude-haiku-5-5#price",
      "anthropic/claude-opus-5-5#price",
    ]);

    // Also verify model overview page: max_output differs -> max_output becomes "varies" (unreadable) while input_window stays confirmed.
    const opusMd = readFileSync(join(ANTHROPIC_FIXTURES, "opus-5-5.md"), "utf8");
    const m1 = mergeDocsCheckFile(
      undefined,
      {
        schema: 1,
        sets: {
          "anthropic-docs": checkProviderDocsSet({
            file: anthropicFile,
            fetched: allFixturePages(anthropicFile, ANTHROPIC_FIXTURES, {
              "opus-5-5": okMd(anthropicFile.pages["opus-5-5"]!.url, opusMd.replace("| Max output | 128K tokens |", "| Max output | 256K tokens |")),
            }),
            today: "2026-12-07",
          }),
        },
      },
      "2026-12-07",
    );
    const m2 = mergeDocsCheckFile(
      m1.file,
      {
        schema: 1,
        sets: {
          "anthropic-docs": checkProviderDocsSet({
            file: anthropicFile,
            fetched: allFixturePages(anthropicFile, ANTHROPIC_FIXTURES, {
              "opus-5-5": okMd(anthropicFile.pages["opus-5-5"]!.url, opusMd.replace("| Max output | 128K tokens |", "| Max output | varies |")),
            }),
            today: "2026-12-08",
          }),
        },
      },
      "2026-12-08",
    );
    expect(m2.changed).toBe(false);
    expect(m2.file.sets["anthropic-docs"]!.pages["opus-5-5"]!.status).toBe("differs");
    expect(m2.file.sets["anthropic-docs"]!.values["claude-opus-5-5"]?.max_output?.status).toBe("differs");
    expect(m2.file.sets["anthropic-docs"]!.values["claude-opus-5-5"]?.input_window?.status).toBe("confirmed");
  });

  it("runProviderDocsCheck --set=<one> leaves other stored sets byte-identical after 7 days and with force", async () => {
    const dataDir = smallAnthropicDataDir({ withClaudeCode: true });
    const fixtureMap: Record<string, () => Response> = {};
    for (const [id, page] of Object.entries(anthropicFile.pages)) {
      const body = readFileSync(join(ANTHROPIC_FIXTURES, `${id}.md`), "utf8");
      fixtureMap[`${page.url}.md`] = () => new Response(body, { status: 200, headers: { "content-type": "text/markdown; charset=utf-8" } });
    }
    for (const [id, page] of Object.entries(claudeCodeFile.pages)) {
      const body = readFileSync(join(CLAUDE_CODE_FIXTURES, `${id}.md`), "utf8");
      fixtureMap[`${page.url}.md`] = () => new Response(body, { status: 200, headers: { "content-type": "text/markdown; charset=utf-8" } });
    }
    await runProviderDocsCheck({ dataDir, fetch: mockFetchFromMap(fixtureMap), write: true, now: () => new Date("2026-12-06T12:00:00Z") });
    const before = ProviderDocsCheckFile.parse(JSON.parse(readFileSync(join(dataDir, "sources/provider-docs.json"), "utf8")));
    const beforeAnthropicJson = JSON.stringify(before.sets["anthropic-docs"]);

    // Day +9 with onlySet="claude-code-docs": anthropic URLs are not fetched and its snapshot entry is byte-identical.
    const fetchedDay9: string[] = [];
    const trackingFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      fetchedDay9.push(String(input));
      return mockFetchFromMap(fixtureMap)(input, init);
    }) as typeof fetch;
    const rDay9 = await runProviderDocsCheck({
      dataDir,
      fetch: trackingFetch,
      write: true,
      onlySet: "claude-code-docs",
      now: () => new Date("2026-12-15T12:00:00Z"),
    });
    expect(rDay9.changed).toBe(true);
    expect(fetchedDay9.every((u) => u.startsWith("https://code.claude.com/"))).toBe(true);
    const afterDay9 = ProviderDocsCheckFile.parse(JSON.parse(readFileSync(join(dataDir, "sources/provider-docs.json"), "utf8")));
    expect(JSON.stringify(afterDay9.sets["anthropic-docs"])).toBe(beforeAnthropicJson);
    for (const page of Object.values(afterDay9.sets["anthropic-docs"]!.pages)) {
      expect(page.confirmed).toBe("2026-12-06");
      expect(page.checked).toBe("2026-12-06");
    }
    expect(afterDay9.sets["claude-code-docs"]!.pages["prompt-caching"]!.confirmed).toBe("2026-12-15");

    // Forced single-set run also keeps anthropic-docs untouched.
    const rForce = await runProviderDocsCheck({
      dataDir,
      fetch: mockFetchFromMap(fixtureMap),
      write: true,
      force: true,
      onlySet: "claude-code-docs",
      now: () => new Date("2026-12-16T12:00:00Z"),
    });
    expect(rForce.changed).toBe(true);
    const afterForce = ProviderDocsCheckFile.parse(JSON.parse(readFileSync(join(dataDir, "sources/provider-docs.json"), "utf8")));
    expect(JSON.stringify(afterForce.sets["anthropic-docs"])).toBe(beforeAnthropicJson);
    expect(afterForce.sets["claude-code-docs"]!.pages["prompt-caching"]!.confirmed).toBe("2026-12-16");
  });

  it("preserves stored set and active differs withdrawals when its authored YAML fails to parse, fails schema, or has wrong id", async () => {
    const dataDir = smallAnthropicDataDir({ withClaudeCode: true });
    const fullMap = (pricingHandler: () => Response): typeof fetch => {
      const map: Record<string, () => Response> = {};
      for (const [id, page] of Object.entries(anthropicFile.pages)) {
        const body = readFileSync(join(ANTHROPIC_FIXTURES, `${id}.md`), "utf8");
        map[`${page.url}.md`] = () => new Response(body, { status: 200, headers: { "content-type": "text/markdown; charset=utf-8" } });
      }
      for (const [id, page] of Object.entries(claudeCodeFile.pages)) {
        const body = readFileSync(join(CLAUDE_CODE_FIXTURES, `${id}.md`), "utf8");
        map[`${page.url}.md`] = () => new Response(body, { status: 200, headers: { "content-type": "text/markdown; charset=utf-8" } });
      }
      map[pricingUrl] = pricingHandler;
      return mockFetchFromMap(map);
    };

    // Day 0: Haiku contradicts ($0.12 vs authored $0.10) -> differs recorded alongside claude-code-docs.
    await sync({ dataDir, fetch: fullMap(mdOk(haikuDiffPricing)), only: "docs", now: () => new Date("2026-12-06T12:00:00Z") });
    const before = ProviderDocsCheckFile.parse(JSON.parse(readFileSync(join(dataDir, "sources/provider-docs.json"), "utf8")));
    const beforeAnthropicJson = JSON.stringify(before.sets["anthropic-docs"]);
    const anthropicPath = join(dataDir, "authored/provider-docs/anthropic.yaml");
    const goodYaml = readFileSync(anthropicPath, "utf8");

    // Break anthropic.yaml in all three failure modes while claude-code.yaml stays valid and forces a snapshot write.
    for (const [label, brokenContent, day] of [
      ["syntax error", "id: [unterminated\n", "2026-12-15T12:00:00Z"],
      ["schema error", "id: anthropic-docs\nunknown_key: true\n", "2026-12-16T12:00:00Z"],
      ["wrong id", goodYaml.replace("id: anthropic-docs", "id: other-docs"), "2026-12-17T12:00:00Z"],
    ] as const) {
      writeFileSync(anthropicPath, brokenContent);
      const logs: string[] = [];
      const res = await sync({
        dataDir,
        fetch: fullMap(mdOk(basePricing)),
        only: "docs",
        force: true,
        log: (line) => logs.push(line),
        now: () => new Date(day),
      });
      expect(res.ok, label).toBe(true);
      expect(res.docs?.status, label).toBe("failed");
      expect(res.docs?.error, label).toContain("authored YAML could not be read");
      expect(logs.some((line) => line.includes("anthropic.yaml")), label).toBe(true);

      const stored = ProviderDocsCheckFile.parse(JSON.parse(readFileSync(join(dataDir, "sources/provider-docs.json"), "utf8")));
      expect(Object.keys(stored.sets).sort(), label).toEqual(["anthropic-docs", "claude-code-docs"]);
      expect(JSON.stringify(stored.sets["anthropic-docs"]), label).toBe(beforeAnthropicJson);
      expect(stored.sets["claude-code-docs"]!.pages["prompt-caching"]!.confirmed, label).toBe(day.slice(0, 10));
    }

    // Restore anthropic.yaml unchanged; publish surfaces provider-docs-unreadable from sync-status AND keeps Haiku withdrawn.
    writeFileSync(anthropicPath, goodYaml);
    const pubBeforeRetry = publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-12-17T12:05:00Z") });
    expect(pubBeforeRetry.ok).toBe(true);
    const metaBeforeRetry = readPublished(dataDir).meta;
    expect(metaBeforeRetry.issues.some((i) => i.code === "provider-docs-unreadable" && i.message.includes("authored YAML could not be read"))).toBe(true);
    expect(metaBeforeRetry.issues.filter((i) => i.code === "provider-docs-withdrawn").map((i) => i.target)).toEqual(["anthropic/claude-haiku-5-5#price"]);

    // Next sync hits HTTP 403 on pricing: preserved differs stays sticky and Haiku stays withdrawn!
    const afterRestore403 = await sync({
      dataDir,
      fetch: fullMap(() => new Response("forbidden", { status: 403 })),
      only: "docs",
      now: () => new Date("2026-12-18T12:00:00Z"),
    });
    expect(afterRestore403.ok).toBe(true);
    const pubAfter403 = publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-12-18T12:05:00Z") });
    expect(pubAfter403.ok).toBe(true);
    const { index, meta } = readPublished(dataDir);
    expect(index.entries.find((e) => e.ref === "anthropic/claude-haiku-5-5")!.safe.price.source).toBe("models.dev");
    expect(meta.issues.filter((i) => i.code === "provider-docs-withdrawn").map((i) => i.target)).toEqual(["anthropic/claude-haiku-5-5#price"]);
  });
});

describe("mergeDocsCheckFile keptPages staleness refresh", () => {
  const OPENAI_FIXTURES = join(ROOT, "tests/fixtures/provider-docs/openai");
  const openaiFile = ProviderDocsFile.parse(parseDocsYaml(readFileSync(join(ROOT, "data/authored/provider-docs/openai.yaml"), "utf8")));
  const allOpenAiFixtures = (mutate?: Partial<Record<string, (body: string) => string>>): Record<string, FetchedDocPage> => {
    const out: Record<string, FetchedDocPage> = {};
    for (const [pageId, page] of Object.entries(openaiFile.pages)) {
      const raw = readFileSync(join(OPENAI_FIXTURES, `${pageId}.md`), "utf8");
      const body = mutate?.[pageId] ? mutate[pageId]!(raw) : raw;
      out[pageId] = okMd(page.url, body);
    }
    return out;
  };
  const makeCheck = (day: string): ProviderDocsCheckFile => ({
    schema: 1,
    sets: {
      "openai-docs": checkOpenAiDocsSet({
        file: openaiFile,
        fetched: allOpenAiFixtures({
          pricing: (body) => body.replace("| gpt-6.2-sol | $2.00 |", "| gpt-6.2-sol | $2.50 |"),
        }),
        today: day,
      }),
    },
  });

  it("keeps still-confirmed sibling unchanged within intervalDays and refreshes confirmed after intervalDays despite a differs row on the same page", () => {
    const day1 = "2026-12-08";
    const day2 = "2026-12-09";
    const day100 = "2027-03-18";

    const initial = mergeDocsCheckFile(undefined, makeCheck(day1), day1, { intervalDays: 7 });
    expect(initial.file.sets["openai-docs"]!.pages.pricing!.status).toBe("differs");
    expect(initial.file.sets["openai-docs"]!.values["gpt-6.2-sol"]!.price!.status).toBe("differs");
    expect(initial.file.sets["openai-docs"]!.values["gpt-6.2-astra"]!.price!.confirmed).toBe(day1);

    const soon = mergeDocsCheckFile(initial.file, makeCheck(day2), day2, { intervalDays: 7 });
    expect(soon.changed).toBe(false);
    expect(soon.file.sets["openai-docs"]!.values["gpt-6.2-astra"]!.price!.confirmed).toBe(day1);

    const later = mergeDocsCheckFile(initial.file, makeCheck(day100), day100, { intervalDays: 7 });
    expect(later.changed).toBe(true);
    expect(later.file.sets["openai-docs"]!.values["gpt-6.2-sol"]!.price!.status).toBe("differs");
    expect(later.file.sets["openai-docs"]!.values["gpt-6.2-astra"]!.price!.confirmed).toBe(day100);
  });
});
