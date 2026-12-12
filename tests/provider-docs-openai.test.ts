// Offline, deterministic tests for OpenAI's provider-docs source (`data/authored/provider-docs/openai.yaml`) and
// strict live-page checker (`src/core/provider-docs/openai.ts`): cell parsers, 12 saved fixtures (2026-12-07,
// 2026-12-11 and 2026-12-12, including the updated Healthcare pricing table),
// exact `docsCost` parity against imported models.dev OpenAI models, schema/factor refusal guards, surgical
// `differs` withdrawal (including `max_input` and `30m`/`12h` cache TTLs), HTML fallback, and PDS-03 one-rule
// compliance with existing hand overrides. Zero network requests.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml, stringify } from "yaml";
import { describe, expect, it } from "vitest";
import {
  applyDocsCheck,
  docsCost,
  parseDocsYaml,
  ProviderDocsCheckFile,
  ProviderDocsFile,
} from "../src/core/provider-docs.ts";
import type { FetchedDocPage } from "../src/core/provider-docs/page-text.ts";
import {
  checkOpenAiDocsSet,
  extractAllMarkdownTables,
  isOpenAiDash,
  parseOpenAiCommaInt,
  parseOpenAiDollars,
  supportsOpenAiDocsSet,
} from "../src/core/provider-docs/openai.ts";
import { runProviderDocsCheck } from "../scripts/lib/provider-docs-check.ts";
import { publish } from "../scripts/lib/publish.ts";
import type { Index } from "../src/core/entries.ts";
import { resolve } from "../src/core/resolve.ts";
import { OverrideFile, type Meta, type ModelExtension, type UpstreamCatalog } from "../src/core/schema.ts";
import { ROOT, tempDataDir } from "./helpers.ts";

const OPENAI_FIXTURES = join(ROOT, "tests/fixtures/provider-docs/openai");
const openaiFile = ProviderDocsFile.parse(
  parseDocsYaml(readFileSync(join(ROOT, "data/authored/provider-docs/openai.yaml"), "utf8")),
);
const upstreamOpenAi = JSON.parse(
  readFileSync(join(ROOT, "data/upstream/providers/openai.json"), "utf8"),
) as { models: Record<string, { cost?: unknown; limit?: unknown }> };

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

function allOpenAiFixtures(overrides: Partial<Record<string, FetchedDocPage>> = {}): Record<string, FetchedDocPage> {
  const out: Record<string, FetchedDocPage> = {};
  for (const [id, page] of Object.entries(openaiFile.pages)) {
    out[id] = overrides[id] ?? okMd(page.url, readFileSync(join(OPENAI_FIXTURES, `${id}.md`), "utf8"));
  }
  return out;
}

function smallOpenAiDataDir(options: { checkFile?: ProviderDocsCheckFile } = {}): string {
  const dataDir = tempDataDir();
  mkdirSync(join(dataDir, "upstream", "providers"), { recursive: true });
  mkdirSync(join(dataDir, "authored", "overrides"), { recursive: true });
  mkdirSync(join(dataDir, "authored", "provider-docs"), { recursive: true });
  mkdirSync(join(dataDir, "sources"), { recursive: true });
  copyFileSync(join(ROOT, "data/upstream/meta.json"), join(dataDir, "upstream/meta.json"));
  copyFileSync(join(ROOT, "data/upstream/providers/openai.json"), join(dataDir, "upstream/providers/openai.json"));
  writeFileSync(
    join(dataDir, "upstream/providers/openai-codex.json"),
    JSON.stringify({
      id: "openai-codex",
      name: "OpenAI Codex",
      models: {
        "gpt-6.2-astra": { id: "gpt-6.2-astra", name: "GPT-6.2 Astra", canonical_id: "openai/gpt-6.2-astra" },
        "gpt-6.2-sol": { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", canonical_id: "openai/gpt-6.2-sol" },
        "gpt-6-astra": { id: "gpt-6-astra", name: "GPT-6 Astra", canonical_id: "openai/gpt-6-astra" },
      },
    }),
  );
  for (const name of ["routes.yaml", "catalog-rules.yaml"]) {
    copyFileSync(join(ROOT, "data/authored", name), join(dataDir, "authored", name));
  }
  const accessDoc = parseYaml(readFileSync(join(ROOT, "data/authored/access.yaml"), "utf8")) as { providers: Record<string, unknown> };
  accessDoc.providers["openai-codex"] = { access: "subscription", basis: "Test fixture subscription login." };
  writeFileSync(join(dataDir, "authored/access.yaml"), stringify(accessDoc));
  copyFileSync(join(ROOT, "data/authored/overrides/openai.yaml"), join(dataDir, "authored/overrides/openai.yaml"));
  copyFileSync(join(ROOT, "data/authored/provider-docs/openai.yaml"), join(dataDir, "authored/provider-docs/openai.yaml"));
  if (options.checkFile) {
    writeFileSync(join(dataDir, "sources/provider-docs.json"), JSON.stringify(options.checkFile, null, 2));
  }
  return dataDir;
}

describe("OpenAI strict cell parsers and table extractor", () => {
  it("parseOpenAiDollars and isOpenAiDash accept plain decimals / exact dash and reject ambiguous cells", () => {
    expect(parseOpenAiDollars("$8.00")).toBe("8.00");
    expect(parseOpenAiDollars("$0.125")).toBe("0.125");
    expect(parseOpenAiDollars("$0.0625")).toBe("0.0625");
    expect(parseOpenAiDollars("$10")).toBe("10");
    expect(parseOpenAiDollars("$0")).toBe("0");
    expect(parseOpenAiDollars("$8.0000001")).toBeNull();
    expect(parseOpenAiDollars("$08.00")).toBeNull();
    expect(parseOpenAiDollars("$0.05 / minute")).toBeNull();
    expect(parseOpenAiDollars("Free")).toBeNull();
    expect(parseOpenAiDollars("-")).toBeNull();
    expect(parseOpenAiDollars("TBD")).toBeNull();
    expect(parseOpenAiDollars("8.00")).toBeNull();
    expect(isOpenAiDash("-")).toBe(true);
    expect(isOpenAiDash(" - ")).toBe(true);
    expect(isOpenAiDash("--")).toBe(false);
    expect(isOpenAiDash("$0")).toBe(false);
  });

  it("parseOpenAiCommaInt parses positive comma-grouped integers and rejects malformed counts", () => {
    expect(parseOpenAiCommaInt("1,050,000")).toBe(1_050_000);
    expect(parseOpenAiCommaInt("922,000")).toBe(922_000);
    expect(parseOpenAiCommaInt("128,000")).toBe(128_000);
    expect(parseOpenAiCommaInt("272000")).toBe(272_000);
    expect(parseOpenAiCommaInt("0")).toBeNull();
    expect(parseOpenAiCommaInt("1,05,000")).toBeNull();
    expect(parseOpenAiCommaInt("1.05M")).toBeNull();
    expect(parseOpenAiCommaInt("varies")).toBeNull();
  });

  it("extractAllMarkdownTables ignores fenced blocks and isolates ragged tables", () => {
    const md = [
      "```md",
      "### Fake",
      "| A | B |",
      "| --- | --- |",
      "| 1 | 2 |",
      "```",
      "### Good",
      "| Model | Input |",
      "| --- | ---: |",
      "| gpt-6.2-astra | $8.00 |",
      "### Broken",
      "| A | B |",
      "| --- | --- |",
      "| 1 | 2 | 3 |",
    ].join("\n");
    const out = extractAllMarkdownTables(md);
    expect(out.tables).toEqual([{ heading: "Good", header: ["Model", "Input"], rows: [["gpt-6.2-astra", "$8.00"]] }]);
    expect(out.ragged).toEqual([{ heading: "Broken", reason: 'table row 1 under "Broken" has 3 cells, expected 2' }]);
  });
});

describe("openai.yaml against saved fixtures and models.dev parity", () => {
  it("supportsOpenAiDocsSet matches only openai-docs and confirms all 12 saved pages with zero diffs, unreadable items, or warnings", () => {
    expect(supportsOpenAiDocsSet(openaiFile)).toBe(true);
    const result = checkOpenAiDocsSet({ file: openaiFile, fetched: allOpenAiFixtures(), today: "2026-12-12" });
    const pages = Object.values(result.pages);
    expect(pages).toHaveLength(12);
    for (const p of pages) {
      expect(p.differences, p.url).toEqual([]);
      expect(p.unreadable, p.url).toEqual([]);
      expect(p.warnings, p.url).toEqual([]);
      expect(p.status, p.url).toBe("confirmed");
      expect(p.outcome, p.url).toBe("confirmed");
      expect(p.confirmed, p.url).toBe("2026-12-12");
      expect(p.matched_facts, p.url).toBe(p.total_facts);
    }
    const totalFacts = pages.reduce((sum, p) => sum + p.total_facts, 0);
    expect(totalFacts).toBe(475);
    for (const model of ["gpt-6.3-astra", "gpt-6.2-astra"]) {
      expect(result.values[model]?.price, model).toEqual({ page: "pricing", status: "confirmed", confirmed: "2026-12-12" });
      expect(result.values[model]?.cache_long, model).toEqual({ page: "prompt-caching", status: "confirmed", confirmed: "2026-12-12" });
    }
    expect(result.values["gpt-6.3-astra"]?.input_window).toEqual({ page: "gpt-6-3-astra", status: "confirmed", confirmed: "2026-12-12" });
    expect(result.values["gpt-6.3-astra"]?.max_output).toEqual({ page: "gpt-6-3-astra", status: "confirmed", confirmed: "2026-12-12" });
    // The model page states no default effort for GPT-6.3 Astra: the record states none.
    expect(result.values["gpt-6.3-astra"]?.default_effort).toBeUndefined();
    expect(result.values["gpt-6.2-astra"]?.input_window).toEqual({ page: "gpt-6-2-astra", status: "confirmed", confirmed: "2026-12-12" });
    expect(result.values["gpt-6.1-sol"]?.default_effort).toEqual({ page: "gpt-6-1-sol", status: "confirmed", confirmed: "2026-12-12" });
    expect(result.values["chat-latest"]?.price).toEqual({ page: "pricing", status: "confirmed", confirmed: "2026-12-12" });
    expect(result.values["gpt-6-astra-healthcare"]?.price).toEqual({ page: "pricing", status: "confirmed", confirmed: "2026-12-12" });
  });

  it("reads the pricing page of 2026-12-12: Batch and Flex under one heading, one Ultrafast table, the list rate as a stated factor, the audio row", () => {
    const pricingMd = readFileSync(join(OPENAI_FIXTURES, "pricing.md"), "utf8");
    const pricingUrl = openaiFile.pages.pricing!.url;
    const check = (file: typeof openaiFile, body = pricingMd) => checkOpenAiDocsSet({ file, fetched: allOpenAiFixtures({ pricing: okMd(pricingUrl, body) }), today: "2026-12-12" });
    // A Batch cell under the sub-heading "Batch" is read as the batch price.
    const batch = check(openaiFile, pricingMd.replace("| gpt-6.3-astra | $4.00 | $20.00 |", "| gpt-6.3-astra | $4.50 | $20.00 |"));
    expect(batch.values["gpt-6.3-astra"]?.price?.status).toBe("differs");
    expect(batch.values["gpt-6.3-astra"]?.price?.detail).toContain("batch.short.input (Batch pricing data): authored $4.00, live $4.50");
    expect(batch.values["gpt-6.2-astra"]?.price?.status).toBe("confirmed");
    // The list rate from March 1, 2027, which the page states as 6× Standard and no longer prints: each authored price is checked.
    const listOff = structuredClone(openaiFile);
    const list = listOff.models["gpt-6.2-sol"]!.price!.service_tiers!.find((tier) => tier.label === "list")!;
    list.rows[0] = { ...list.rows[0]!, input: "13.00" };
    const listed = check(listOff);
    expect(listed.values["gpt-6.2-sol"]?.price?.status).toBe("differs");
    expect(listed.values["gpt-6.2-sol"]?.price?.detail).toContain("ultrafast.list.short.input (Ultrafast list pricing data (6× Standard, as the page states)): authored $13.00, live $12.00");
    // Without the sentence that states the factor, the list rate cannot be read.
    const noFactor = check(openaiFile, pricingMd.replace("Starting March 1, Ultrafast costs 6× the Standard rate for these models.", ""));
    expect(noFactor.values["gpt-6.2-sol"]?.price?.status).toBe("unreadable");
    expect(noFactor.values["gpt-6.3-astra"]?.price?.status).toBe("confirmed");
    // Audio input billed as text input: the page's audio row is checked against the first band.
    const audio = check(openaiFile, pricingMd.replace("| gpt-6.3-astra | Audio | $8.00 | $0.40 |", "| gpt-6.3-astra | Audio | $9.00 | $0.40 |"));
    expect(audio.values["gpt-6.3-astra"]?.price?.status).toBe("differs");
    expect(audio.values["gpt-6.3-astra"]?.price?.detail).toContain("audio.input (Audio understanding pricing): authored $8.00, live $9.00");
    const audioGone = check(openaiFile, pricingMd.replace("| gpt-6.3-astra | Audio | $8.00 | $0.40 |", "| gpt-6.4-astra | Audio | $8.00 | $0.40 |"));
    expect(audioGone.values["gpt-6.3-astra"]?.price?.status).toBe("unreadable");
    expect(audioGone.pages.pricing!.warnings).toContain('gone from the page: "gpt-6.3-astra" (Audio understanding pricing)');
    // An audio price needs its sentence.
    const { audio_input: _audio, ...withoutAudio } = openaiFile.models["gpt-6.3-astra"]!.price!;
    expect(ProviderDocsFile.safeParse({ ...openaiFile, quotes: openaiFile.quotes.filter((quote) => quote.states !== "audio_input") }).success).toBe(false);
    expect(docsCost(withoutAudio)).not.toHaveProperty("cost.audio");
  });

  it("docsCost matches models.dev's imported cost key-for-key across all 13 authored OpenAI models", () => {
    const ids = Object.keys(openaiFile.models).sort();
    expect(ids).toEqual([
      "chat-latest",
      "gpt-6-astra",
      "gpt-6-astra-healthcare",
      "gpt-6-luna",
      "gpt-6-sol",
      "gpt-6.1-sol",
      "gpt-6.1-sol-healthcare",
      "gpt-6.1-terra",
      "gpt-6.2-astra",
      "gpt-6.2-astra-healthcare",
      "gpt-6.2-sol",
      "gpt-6.2-sol-healthcare",
      "gpt-6.3-astra",
    ]);
    for (const id of ids) {
      const record = openaiFile.models[id]!;
      const compiled = docsCost(record.price!);
      expect("cost" in compiled, id).toBe(true);
      if ("cost" in compiled) {
        expect(JSON.stringify(compiled.cost), id).toBe(JSON.stringify(upstreamOpenAi.models[id]!.cost));
      }
    }
  });

  it("refuses malformed cache_write, missing regional/tier_schedule quotes, and non-exact service-tier factors", () => {
    const baseMeta = {
      id: "lab-docs",
      name: "Lab's documentation",
      providers: ["lab"],
      pages: { p: { url: "https://lab.example/pricing", read: "2026-12-07" } },
    };
    const row = { input: "8.00", output: "40.00", cache_read: "0.40", cache_write: { "30m": "10.00", "12h": "20.00" } };

    // Mixing legacy cache_write_5m/1h with cache_write map
    expect(
      ProviderDocsFile.safeParse({
        ...baseMeta,
        models: { m: { row: "m", price: { page: "p", rows: [{ ...row, cache_write_5m: "10", cache_write_1h: "16" }] } } },
      }).success,
    ).toBe(false);

    // Empty cache_write map
    expect(
      ProviderDocsFile.safeParse({
        ...baseMeta,
        models: { m: { row: "m", price: { page: "p", rows: [{ input: "5", output: "30", cache_write: {} }] } } },
      }).success,
    ).toBe(false);

    // regional requires quote
    expect(
      ProviderDocsFile.safeParse({
        ...baseMeta,
        models: { m: { row: "m", price: { page: "p", rows: [row], regional: "1.1" } } },
      }).success,
    ).toBe(false);

    // dated service tier requires tier_schedule quote
    expect(
      ProviderDocsFile.safeParse({
        ...baseMeta,
        models: {
          m: {
            row: "m",
            price: {
              page: "p",
              rows: [row],
              service_tiers: [{ tier: "ultrafast", before: "2027-03-01", rows: [{ input: "24.00", output: "120.00" }] }],
            },
          },
        },
      }).success,
    ).toBe(false);

    // Mixing price.fast and service_tiers[tier="fast"]
    expect(
      ProviderDocsFile.safeParse({
        ...baseMeta,
        models: {
          m: {
            row: "m",
            price: {
              page: "p",
              rows: [row],
              fast: { input: "16", output: "80" },
              service_tiers: [{ tier: "fast", rows: [{ input: "16", output: "80" }] }],
            },
          },
        },
      }).success,
    ).toBe(false);

    // Non-exact factor in millionths (cache_write.12h off by $0.000001)
    expect(
      docsCost({
        page: "p",
        rows: [row],
        service_tiers: [
          {
            tier: "ultrafast",
            label: "promotion",
            rows: [{ input: "24.00", output: "120.00", cache_read: "1.20", cache_write: { "30m": "30.00", "12h": "60.000001" } }],
          },
        ],
      }),
    ).toMatchObject({ error: expect.stringContaining("not one factor") });

    // Mismatched band counts
    expect(
      docsCost({
        page: "p",
        rows: [
          { prompt_up_to: 272000, ...row },
          { prompt_over: 272000, ...row },
        ],
        service_tiers: [{ tier: "priority", rows: [{ input: "16", output: "80" }] }],
      }),
    ).toMatchObject({ error: expect.stringContaining("not the price's rows, size for size") });

    // Service tier declares cache_write when base omits it
    expect(
      docsCost({
        page: "p",
        rows: [{ input: "5", output: "30", cache_read: "0.5" }],
        service_tiers: [{ tier: "priority", rows: [{ input: "10", output: "60", cache_write: { "30m": "12.5" } }] }],
      }),
    ).toMatchObject({ error: expect.stringContaining("no base cache_write.30m") });
  });
});

describe("OpenAI drift detection, unreadable formats, warnings, and HTML fallback", () => {
  const pricingMd = readFileSync(join(OPENAI_FIXTURES, "pricing.md"), "utf8");
  const pricingUrl = openaiFile.pages.pricing!.url;

  it("flags a single contradicted price cell (including 12h write, ultrafast promo, or dash->dollar) without disturbing other models", () => {
    const writeChanged = pricingMd.replace(
      "| gpt-6.2-astra | $8.00 | $40.00 | $0.40 | $10.00 | $20.00 |",
      "| gpt-6.2-astra | $8.00 | $40.00 | $0.40 | $10.00 | $25.00 |",
    );
    const r1 = checkOpenAiDocsSet({
      file: openaiFile,
      fetched: allOpenAiFixtures({ pricing: okMd(pricingUrl, writeChanged) }),
      today: "2026-12-07",
    });
    expect(r1.pages.pricing!.status).toBe("differs");
    expect(r1.pages.pricing!.outcome).toBe("changed");
    expect(r1.values["gpt-6.2-astra"]?.price?.status).toBe("differs");
    expect(r1.values["gpt-6.2-astra"]?.price?.detail).toContain("authored $20.00, live $25.00");
    expect(r1.values["gpt-6.2-sol"]?.price?.status).toBe("confirmed");
    expect(r1.values["chat-latest"]?.price?.status).toBe("confirmed");

    // Dash turning into a real write rate on chat-latest triggers differs (never silently ignored).
    const dashFilled = pricingMd.replace(
      "| ChatGPT | chat-latest | $5.00 | $30.00 | $0.50 | - | - |",
      "| ChatGPT | chat-latest | $5.00 | $30.00 | $0.50 | $6.25 | - |",
    );
    const r2 = checkOpenAiDocsSet({
      file: openaiFile,
      fetched: allOpenAiFixtures({ pricing: okMd(pricingUrl, dashFilled) }),
      today: "2026-12-07",
    });
    expect(r2.values["chat-latest"]?.price?.status).toBe("differs");
    expect(r2.values["chat-latest"]?.price?.detail).toContain("authored unstated (-), live $6.25");
    expect(r2.values["gpt-6.2-astra"]?.price?.status).toBe("confirmed");

    // Ultrafast promotion cell changed on gpt-6.2-sol only.
    const promoChanged = pricingMd.replace(
      "| gpt-6.2-sol | $6.00 | $30.00 | $0.30 | $7.50 | $15.00 |",
      "| gpt-6.2-sol | $8.00 | $30.00 | $0.30 | $7.50 | $15.00 |",
    );
    const r3 = checkOpenAiDocsSet({
      file: openaiFile,
      fetched: allOpenAiFixtures({ pricing: okMd(pricingUrl, promoChanged) }),
      today: "2026-12-07",
    });
    expect(r3.values["gpt-6.2-sol"]?.price?.status).toBe("differs");
    expect(r3.values["gpt-6.2-astra"]?.price?.status).toBe("confirmed");
  });

  it("flags contradicted max_input independently of max_output on model pages", () => {
    const astraMd = readFileSync(join(OPENAI_FIXTURES, "gpt-6-2-astra.md"), "utf8");
    const url = openaiFile.pages["gpt-6-2-astra"]!.url;
    const inputChanged = astraMd.replace("- Maximum input tokens: 922,000", "- Maximum input tokens: 900,000");
    const r1 = checkOpenAiDocsSet({
      file: openaiFile,
      fetched: allOpenAiFixtures({ "gpt-6-2-astra": okMd(url, inputChanged) }),
      today: "2026-12-07",
    });
    expect(r1.pages["gpt-6-2-astra"]!.status).toBe("differs");
    expect(r1.values["gpt-6.2-astra"]?.input_window?.status).toBe("differs");
    expect(r1.values["gpt-6.2-astra"]?.max_output?.status).toBe("confirmed");

    const outChanged = astraMd.replace("- 128,000 max output tokens", "- 256,000 max output tokens");
    const r2 = checkOpenAiDocsSet({
      file: openaiFile,
      fetched: allOpenAiFixtures({ "gpt-6-2-astra": okMd(url, outChanged) }),
      today: "2026-12-07",
    });
    expect(r2.values["gpt-6.2-astra"]?.input_window?.status).toBe("confirmed");
    expect(r2.values["gpt-6.2-astra"]?.max_output?.status).toBe("differs");
  });

  it("marks HTML-on-.md, empty body, missing Model ID, renamed table header, bad cell, and reworded quote as unreadable", () => {
    const astraUrl = openaiFile.pages["gpt-6-2-astra"]!.url;
    const pcUrl = openaiFile.pages["prompt-caching"]!.url;
    const cases: [string, string, FetchedDocPage, RegExp][] = [
      ["HTML on .md", "gpt-6-2-astra", okMd(astraUrl, "<!doctype html><html><body>hi</body></html>"), /HTML, not markdown/],
      ["empty body", "gpt-6-2-astra", okMd(astraUrl, "   \n"), /body is empty/],
      ["wrong Model ID", "gpt-6-2-astra", okMd(astraUrl, "# Wrong\n\nModel ID: `gpt-other`\n"), /missing Model ID/],
      ["renamed header", "pricing", okMd(pricingUrl, pricingMd.replace("Short context 12h write", "Short context 24h write")), /unexpected header row/],
      ["ambiguous cell", "pricing", okMd(pricingUrl, pricingMd.replace("| gpt-6.2-astra | $8.00 |", "| gpt-6.2-astra | Contact sales |")), /unreadable price cell/],
      [
        "reworded cache control quote",
        "prompt-caching",
        okMd(pcUrl, readFileSync(join(OPENAI_FIXTURES, "prompt-caching.md"), "utf8").replace('preserves the default `"30m"` behavior', 'preserves the default `"1h"` behavior')),
        /quote missing or reworded for default/,
      ],
    ];
    for (const [label, pageId, fetchedPage, pattern] of cases) {
      const checked = checkOpenAiDocsSet({
        file: openaiFile,
        fetched: allOpenAiFixtures({ [pageId]: fetchedPage }),
        today: "2026-12-07",
      });
      const page = checked.pages[pageId]!;
      expect(page.status, label).toBe("unreadable");
      expect(page.outcome, label).toBe("unreadable");
      expect(page.unreadable.map((u) => u.reason).join(" | "), label).toMatch(pattern);
    }

    // Rewording a guarded quote also names the control in warnings.
    const rewordedReasoning = readFileSync(join(OPENAI_FIXTURES, "reasoning.md"), "utf8").replace(
      "GPT-6.1 Sol, GPT-6 Sol, and GPT-6 Luna also default to `medium` reasoning effort.",
      "GPT-6.1 Sol defaults to `high` reasoning effort.",
    );
    const rr = checkOpenAiDocsSet({
      file: openaiFile,
      fetched: allOpenAiFixtures({ reasoning: okMd(openaiFile.pages.reasoning!.url, rewordedReasoning) }),
      today: "2026-12-07",
    });
    expect(rr.pages.reasoning!.unreadable[0]!.control).toBe("effort.default");
    expect(rr.pages.reasoning!.warnings.join(" ")).toContain("effort.default");
  });

  it("emits warnings for new/gone pricing rows, redirects, and F4 Text tokens cross-check mismatches without breaking confirmation", () => {
    const mutatedPricing = pricingMd.replace(
      "| gpt-5.1 | $1.25 | $10.00 | $0.125 |",
      "| gpt-6.3-nova | $1.25 | $10.00 | $0.125 |",
    );
    const movedUrl = "https://developers.openai.com/api/docs/models/gpt-6.2-astra-v2";
    const mutatedAstra = readFileSync(join(OPENAI_FIXTURES, "gpt-6-2-astra.md"), "utf8").replace("| Input | $8 | 1M tokens |", "| Input | $9 | 1M tokens |");
    const checked = checkOpenAiDocsSet({
      file: openaiFile,
      fetched: allOpenAiFixtures({
        pricing: okMd(pricingUrl, mutatedPricing),
        "gpt-6-2-astra": okMd(openaiFile.pages["gpt-6-2-astra"]!.url, mutatedAstra, { finalUrl: `${movedUrl}.md`, redirected: true }),
      }),
      today: "2026-12-07",
    });
    expect(checked.pages.pricing!.status).toBe("confirmed");
    expect(checked.pages.pricing!.warnings).toEqual(
      expect.arrayContaining([
        'new on the page: "gpt-6.3-nova" (Standard pricing data)',
        'gone from the page: "gpt-5.1" (pricing)',
      ]),
    );
    expect(checked.pages["gpt-6-2-astra"]!.status).toBe("confirmed");
    expect(checked.pages["gpt-6-2-astra"]!.warnings).toEqual(
      expect.arrayContaining([
        `moved to ${movedUrl}`,
        "cross-check: gpt-6-2-astra Text tokens Input is $9, authored $8.00",
      ]),
    );
  });

  it("confirms a valid HTML fallback model page and reports unchecked when a page is omitted", () => {
    const url = openaiFile.pages["gpt-6-2-astra"]!.url;
    const html = `<!doctype html><html><head><link rel="canonical" href="${url}"></head><body>
      <h1>GPT-6.2 Astra</h1>
      <p>Model ID: <code>gpt-6.2-astra</code></p>
      <h2>Model details</h2>
      <ul>
        <li>1,050,000 context window</li>
        <li>Maximum input tokens: 922,000</li>
        <li>128,000 max output tokens</li>
      </ul>
    </body></html>`;
    const partial = allOpenAiFixtures({
      "gpt-6-2-astra": { ok: true, fetchUrl: url, finalUrl: url, redirected: false, httpStatus: 200, contentType: "text/html", format: "html", body: html },
    });
    delete partial.reasoning;
    const checked = checkOpenAiDocsSet({ file: openaiFile, fetched: partial, today: "2026-12-07" });
    expect(checked.pages["gpt-6-2-astra"]!.status).toBe("confirmed");
    expect(checked.pages["gpt-6-2-astra"]!.format).toBe("html");
    expect(checked.pages.reasoning!.status).toBe("unchecked");
  });
});

describe("OpenAI end-to-end publish(), surgical withdrawal, and runProviderDocsCheck integration", () => {
  it("applies provider-docs to unoverridden entries (and subscription references), silences hand-overridden entries, and withdraws cleanly", () => {
    const dataDir = smallOpenAiDataDir();
    const report = publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-12-12T15:00:00Z") });
    expect(report.ok).toBe(true);
    const site = join(dataDir, "published", "site", "data");
    const index = JSON.parse(readFileSync(join(site, "index.json"), "utf8")) as Index;
    const rawMeta = JSON.parse(readFileSync(join(site, "meta.json"), "utf8")) as Meta | { data: Meta };
    const meta = "data" in rawMeta ? rawMeta.data : rawMeta;
    const entries = Object.assign(
      {},
      JSON.parse(readFileSync(join(site, "entries/openai/0.json"), "utf8")) as Record<string, { providers_dev: ModelExtension }>,
      JSON.parse(readFileSync(join(site, "entries/openai/1.json"), "utf8")) as Record<string, { providers_dev: ModelExtension }>,
    );

    // Zero disagreements, zero unrecorded warnings, and zero warnings overall (only the release-date correction notice).
    expect(meta.issues.filter((i) => i.code === "provider-docs-differs")).toEqual([]);
    expect(meta.issues.filter((i) => i.code === "provider-docs-unrecorded")).toEqual([]);
    expect(meta.issues.filter((i) => i.code === "provider-docs-unrecorded-orphan")).toEqual([]);
    expect(meta.issues.filter((i) => i.level === "warning")).toEqual([]);
    expect(Object.keys(openaiFile.unrecorded).sort()).toEqual([
      "gpt-audio-1.5",
      "gpt-image-2",
      "gpt-image-2.5-flare",
      "gpt-image-2.5-sunburst",
      "gpt-image-2.6-flare",
      "gpt-image-2.6-sunburst",
      "gpt-live-1",
      "gpt-live-1.1",
      "gpt-live-transcribe",
      "gpt-realtime-1.5",
      "gpt-realtime-2",
      "gpt-realtime-2.1",
      "gpt-realtime-2.1-mini",
      "gpt-realtime-translate",
      "gpt-realtime-whisper",
      "gpt-transcribe",
    ]);

    // Unoverridden entries receive provider-docs (and Codex reference entries follow). With no stored check, each
    // value has the day its page was read: pricing 2026-12-12, GPT-6.3 Astra 2026-12-11, the others 2026-12-07.
    for (const ref of [
      "openai/gpt-6.3-astra",
      "openai/gpt-6.2-astra",
      "openai/gpt-6.2-sol",
      "openai/gpt-6-luna",
      "openai/gpt-6-sol",
      "openai/gpt-6.1-sol",
      "openai/gpt-6.1-terra",
      "openai/chat-latest",
    ]) {
      const s = index.entries.find((e) => e.ref === ref)!;
      const limitsRead = ref === "openai/gpt-6.3-astra" ? "2026-12-11" : "2026-12-07";
      expect(s.safe.price, ref).toMatchObject({ source: "provider-docs", date: "2026-12-12", agreement: "agree" });
      expect(s.safe.input_window, ref).toMatchObject({ source: "provider-docs", scope: "input", date: limitsRead, agreement: "agree" });
      expect(s.safe.max_output, ref).toMatchObject({ source: "provider-docs", date: limitsRead, agreement: "agree" });
    }
    // GPT-6.3 Astra's documented price is models.dev's, audio input included; its persistent reasoning is a request
    // control of its own, never an effort level, and the documentation still speaks for the entry (a selection).
    const astra63 = entries["gpt-6.3-astra"]!.providers_dev;
    expect(astra63.pricing.rules!.filter((rule) => rule.meter.startsWith("audio.")).length).toBeGreaterThan(0);
    expect(astra63.request_controls.items.map((item) => item.id)).toEqual(["cache.retention", "reasoning.persistent", "service_tier"]);
    expect(astra63.request_controls.items.find((item) => item.id === "reasoning.persistent")).toMatchObject({
      support: "supported",
      bindings: [{ location: "body", path: "/reasoning/experimental/persistent/deadline", scope: "request" }],
      options: [{ value: "24h" }],
    });
    expect(meta.issues.filter((i) => i.target === "openai/gpt-6.3-astra")).toEqual([]);
    for (const model of ["gpt-6-luna", "gpt-6-sol", "gpt-6.1-sol", "gpt-6.1-terra"]) {
      const s = index.entries.find((e) => e.ref === `openai/${model}`)!;
      expect(s.effort, model).toMatchObject({
        default: "medium",
        default_from: { source: "provider-docs", date: "2026-12-07", evidence_url: `https://developers.openai.com/api/docs/models/${model}` },
      });
    }
    expect(entries["gpt-6.2-astra"]!.providers_dev.pricing.evidence[0]!.url).toBe("https://developers.openai.com/api/docs/pricing");
    expect(index.entries.find((e) => e.ref === "openai-codex/gpt-6.2-astra")!.safe.price.source).toBe("provider-docs");
    expect(index.entries.find((e) => e.ref === "openai-codex/gpt-6.2-sol")!.safe.price.source).toBe("provider-docs");

    for (const id of ["gpt-6-astra-healthcare", "gpt-6.1-sol-healthcare", "gpt-6.2-astra-healthcare", "gpt-6.2-sol-healthcare"]) {
      const row = index.entries.find((entry) => entry.ref === `openai/${id}`)!;
      expect(row.safe.price, id).toMatchObject({ source: "provider-docs", agreement: "agree" });
      expect(row.safe.input_window.source, id).toBe("models.dev");
      expect(row.safe.max_output.source, id).toBe("models.dev");
      const pricing = entries[id]!.providers_dev.pricing;
      expect(pricing.conditions, id).toEqual(["OpenAI calls this price promotional, available at least through December 31, 2026. It states no price for after that."]);
      expect(pricing.evidence.map((item) => item.url), id).toEqual([
        "https://developers.openai.com/api/docs/pricing",
        "https://developers.openai.com/api/docs/pricing#healthcare-model-configurations",
      ]);
    }
    const silenced = meta.issues.filter((i) => i.code === "provider-docs-not-applied");
    expect(silenced.map((i) => i.target)).toEqual(["openai/gpt-6-astra"]);
    expect(silenced[0]!.message).toContain("state the same values.");
    expect(entries["gpt-6-astra"]).toMatchObject({ release_date: "2026-09-03" });
    expect(index.entries.find((e) => e.ref === "openai/gpt-6-astra")!.safe.price.source).toBe("models.dev");
    expect(index.entries.find((e) => e.ref === "openai-codex/gpt-6-astra")!.safe.price.source).toBe("models.dev");

    // Surgical withdrawal of gpt-6.2-astra price + chat-latest input_window (drops both context_window and max_input)
    // + generalized 30m/12h cache_short/cache_long withdrawal.
    const changedPricing = readFileSync(join(OPENAI_FIXTURES, "pricing.md"), "utf8").replace(
      "| gpt-6.2-astra | $8.00 |",
      "| gpt-6.2-astra | $9.00 |",
    );
    const changedChat = readFileSync(join(OPENAI_FIXTURES, "chat-latest.md"), "utf8").replace(
      "- Maximum input tokens: 272,000",
      "- Maximum input tokens: 300,000",
    );
    const checkSet = checkOpenAiDocsSet({
      file: openaiFile,
      fetched: allOpenAiFixtures({
        pricing: okMd(openaiFile.pages.pricing!.url, changedPricing),
        "chat-latest": okMd(openaiFile.pages["chat-latest"]!.url, changedChat),
      }),
      today: "2026-12-12",
    });
    const withdrawnDir = smallOpenAiDataDir({ checkFile: { schema: 1, sets: { "openai-docs": checkSet } } });
    const wReport = publish({ dataDir: withdrawnDir, rootDir: ROOT, now: () => new Date("2026-12-12T12:00:00Z") });
    expect(wReport.ok).toBe(true);
    const wIndex = JSON.parse(readFileSync(join(withdrawnDir, "published/site/data/index.json"), "utf8")) as Index;
    expect(wIndex.entries.find((e) => e.ref === "openai/gpt-6.2-astra")!.safe.price.source).toBe("models.dev");
    expect(wIndex.entries.find((e) => e.ref === "openai-codex/gpt-6.2-astra")!.safe.price.source).toBe("models.dev");
    expect(wIndex.entries.find((e) => e.ref === "openai/gpt-6.2-sol")!.safe.price).toMatchObject({ source: "provider-docs", date: "2026-12-12" });
    expect(wIndex.entries.find((e) => e.ref === "openai/chat-latest")!.safe.input_window.source).toBe("models.dev");
    expect(wIndex.entries.find((e) => e.ref === "openai/chat-latest")!.safe.max_output).toMatchObject({ source: "provider-docs", date: "2026-12-12" });

    // Generalized 30m/12h TTL withdrawal in applyDocsCheck.
    const ttlSet = structuredClone(checkSet);
    ttlSet.values["gpt-6.2-sol"]!.cache_long = { page: "prompt-caching", status: "differs", confirmed: null, detail: "12h changed" };
    const afterTtl = applyDocsCheck(openaiFile, "gpt-6.2-sol", openaiFile.models["gpt-6.2-sol"]!, ttlSet);
    expect(afterTtl.record.cache?.lifetimes).toEqual(["30m"]);
    expect(afterTtl.withdrawn.map((w) => w.quantity)).toEqual(["cache_long"]);
  });

  it("still warns on a brand-new unlisted OpenAI model and notices a stale unrecorded entry", () => {
    const dataDir = smallOpenAiDataDir();
    const upstreamPath = join(dataDir, "upstream/providers/openai.json");
    const doc = JSON.parse(readFileSync(upstreamPath, "utf8")) as { models: Record<string, Record<string, unknown>> };
    doc.models["gpt-6.3-test"] = { ...structuredClone(doc.models["gpt-6.2-sol"]!), id: "gpt-6.3-test", name: "GPT-6.3 Test" };
    writeFileSync(upstreamPath, JSON.stringify(doc));

    const docsPath = join(dataDir, "authored/provider-docs/openai.yaml");
    writeFileSync(
      docsPath,
      `${readFileSync(docsPath, "utf8").trimEnd()}\n  gpt-removed-audio: Stale entry no longer in upstream catalog.\n`,
    );

    const report = publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-12-08T12:00:00Z") });
    expect(report.ok).toBe(true);
    const rawMeta = JSON.parse(readFileSync(join(dataDir, "published/site/data/meta.json"), "utf8")) as Meta | { data: Meta };
    const meta = "data" in rawMeta ? rawMeta.data : rawMeta;
    expect(meta.issues.filter((i) => i.code === "provider-docs-unrecorded").map((i) => i.target)).toEqual(["openai/gpt-6.3-test"]);
    expect(meta.issues.filter((i) => i.code === "provider-docs-unrecorded-orphan")).toEqual([
      {
        level: "notice",
        code: "provider-docs-unrecorded-orphan",
        target: "openai/gpt-removed-audio",
        message: "openai-docs lists gpt-removed-audio under unrecorded, and openai has no such entry. Remove it from unrecorded.",
      },
    ]);
  });

  it("runProviderDocsCheck confirms openai-docs via stubbed fetch without re-dating anthropic-docs", async () => {
    const dataDir = smallOpenAiDataDir();
    const map: Record<string, string> = {};
    for (const [id, page] of Object.entries(openaiFile.pages)) {
      map[`${page.url}.md`] = readFileSync(join(OPENAI_FIXTURES, `${id}.md`), "utf8");
    }
    const stubFetch = (async (input: RequestInfo | URL) => {
      const target = String(input);
      const body = map[target];
      if (!body) return new Response("not found", { status: 404 });
      return new Response(body, { status: 200, headers: { "content-type": "text/markdown; charset=utf-8" } });
    }) as typeof fetch;
    const res = await runProviderDocsCheck({
      dataDir,
      fetch: stubFetch,
      onlySet: "openai-docs",
      write: true,
      now: () => new Date("2026-12-07T18:00:00Z"),
    });
    expect(res.loadErrors).toEqual([]);
    expect(res.checkedSets).toBe(1);
    expect(res.hasDiffers).toBe(false);
    expect(res.hasUnreadable).toBe(false);
    expect(res.warnings).toEqual([]);
    const stored = ProviderDocsCheckFile.parse(JSON.parse(readFileSync(join(dataDir, "sources/provider-docs.json"), "utf8")));
    expect(Object.keys(stored.sets)).toEqual(["openai-docs"]);
    expect(Object.values(stored.sets["openai-docs"]!.pages).every((p) => p.status === "confirmed")).toBe(true);
  });
});

describe("provider-docs-withdrawn on annotated and hand-corrected entries", () => {
  const openaiOverrides = OverrideFile.parse(parseYaml(readFileSync(join(ROOT, "data/authored/overrides/openai.yaml"), "utf8")));
  const openaiUpstream = JSON.parse(readFileSync(join(ROOT, "data/upstream/providers/openai.json"), "utf8")) as UpstreamCatalog[string];
  const mutatedFixtures = (mutate?: Partial<Record<string, (body: string) => string>>): Record<string, FetchedDocPage> => {
    const out: Record<string, FetchedDocPage> = {};
    for (const [pageId, page] of Object.entries(openaiFile.pages)) {
      const raw = readFileSync(join(OPENAI_FIXTURES, `${pageId}.md`), "utf8");
      const body = mutate?.[pageId] ? mutate[pageId]!(raw) : raw;
      out[pageId] = okMd(page.url, body);
    }
    return out;
  };

  it("withdraws the annotated price and still reports live drift for an entry with a date correction", () => {
    const checkSet = checkOpenAiDocsSet({
      file: openaiFile,
      fetched: mutatedFixtures({
        pricing: (body) =>
          body.replace(
            "| gpt-6.2-astra-healthcare (short context) | $8.00 | $40.00 |",
            "| gpt-6.2-astra-healthcare (short context) | $9.50 | $40.00 |",
          ).replace("| gpt-6-astra | $10.00 |", "| gpt-6-astra | $11.00 |"),
      }),
      today: "2026-12-12",
    });
    expect(checkSet.values["gpt-6.2-astra-healthcare"]!.price!.status).toBe("differs");

    const res = resolve({
      upstream: { openai: structuredClone(openaiUpstream) },
      additions: [],
      overrides: [openaiOverrides],
      access: { default: "api", default_basis: "test", patterns: [], providers: { openai: { access: "api", basis: "test" } } },
      routes: {},
      upstreamDate: "2026-12-12",
      providerDocs: [openaiFile],
      providerDocsCheck: { schema: 1, sets: { "openai-docs": checkSet } },
    });

    const withdrawn = res.issues.filter((i) => i.code === "provider-docs-withdrawn" && i.target === "openai/gpt-6.2-astra-healthcare#price");
    expect(withdrawn).toHaveLength(1);
    expect(withdrawn[0]!.level).toBe("warning");
    expect(withdrawn[0]!.message).toContain("next source");
    expect(res.catalog.openai!.models["gpt-6.2-astra-healthcare"]!.providers_dev).toMatchObject({
      safe: { price: { source: "models.dev" } }, pricing: { conditions: [expect.stringContaining("promotional")] },
    });
    const dateWarning = res.issues.find((i) => i.code === "provider-docs-withdrawn" && i.target === "openai/gpt-6-astra#price");
    expect(dateWarning?.message).toContain("hand override");
    const notice = res.issues.find((i) => i.code === "provider-docs-not-applied" && i.target === "openai/gpt-6-astra");
    expect(notice).toBeDefined();
    expect(notice!.message).not.toContain("state the same values");
    expect(notice!.message).toContain("live page differs");
  });
});

describe("checkOpenAiPage bot challenge and quoteMatchesAuthored guards", () => {
  const mutatedFixtures = (mutate?: Partial<Record<string, (body: string) => string>>): Record<string, FetchedDocPage> => {
    const out: Record<string, FetchedDocPage> = {};
    for (const [pageId, page] of Object.entries(openaiFile.pages)) {
      const raw = readFileSync(join(OPENAI_FIXTURES, `${pageId}.md`), "utf8");
      const body = mutate?.[pageId] ? mutate[pageId]!(raw) : raw;
      out[pageId] = okMd(page.url, body);
    }
    return out;
  };

  it("marks a page unreadable on a Cloudflare / CAPTCHA challenge interstitial", () => {
    const fetched = mutatedFixtures({
      pricing: () => "<html><title>Just a moment...</title><body>Verify you are human</body></html>",
    });
    const set = checkOpenAiDocsSet({ file: openaiFile, fetched, today: "2026-12-08" });
    expect(set.pages.pricing!.status).toBe("unreadable");
    expect(set.pages.pricing!.unreadable[0]!.reason).toContain("blocked by");
    expect(set.values["gpt-6.2-astra"]!.price!.status).toBe("unreadable");
  });

  it("rejects mismatched authored values across regional, web_search_per_1000, cache, and default_effort quotes", () => {
    const mutateAndCheck = (edit: (copy: typeof openaiFile) => void, pageId: string) => {
      const copy = structuredClone(openaiFile);
      edit(copy);
      return checkOpenAiDocsSet({ file: copy, fetched: allOpenAiFixtures(), today: "2026-12-08" }).pages[pageId]!;
    };

    const regional = mutateAndCheck((f) => { f.models["gpt-6.2-astra"]!.price!.regional = "1.2"; }, "pricing");
    expect(regional.status).toBe("unreadable");
    expect(regional.unreadable.some((u) => u.reason.includes("regional"))).toBe(true);

    const search = mutateAndCheck((f) => { f.models["gpt-6.2-astra"]!.price!.web_search_per_1000 = "15"; }, "pricing");
    expect(search.status).toBe("unreadable");
    expect(search.unreadable.some((u) => u.reason.includes("web_search_per_1000"))).toBe(true);

    const minTok = mutateAndCheck((f) => { f.models["gpt-6.2-astra"]!.cache!.min_tokens = 2048; }, "prompt-caching");
    expect(minTok.status).toBe("unreadable");
    expect(minTok.unreadable.some((u) => u.reason.includes("min_tokens"))).toBe(true);

    const maxBp = mutateAndCheck((f) => { f.models["gpt-6.2-astra"]!.cache!.max_breakpoints = 8; }, "prompt-caching");
    expect(maxBp.status).toBe("unreadable");
    expect(maxBp.unreadable.some((u) => u.reason.includes("max_breakpoints"))).toBe(true);

    const defTtl = mutateAndCheck((f) => { f.models["gpt-6.2-astra"]!.cache!.default = "12h"; }, "prompt-caching");
    expect(defTtl.status).toBe("unreadable");
    expect(defTtl.unreadable.some((u) => u.reason.includes("default cache lifetime"))).toBe(true);

    const effort = mutateAndCheck((f) => { f.models["gpt-6.1-sol"]!.effort!.default = "high"; }, "gpt-6-1-sol");
    expect(effort.status).toBe("unreadable");
    expect(effort.unreadable.some((u) => u.reason.includes("default_effort"))).toBe(true);
  });
});
