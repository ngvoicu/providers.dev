// The check of providers.dev's Devin prices against Devin's own models page (src/core/devin-check.ts,
// scripts/lib/devin-check.ts): the page is a check, never a source (the owner, 2026-11-30).
// Fixtures, not synced data: the page is the excerpt of 2026-11-29 (tests/fixtures/devin-models-excerpt.html), and
// providers.dev's side is its Devin entries as built on 2026-11-30 for the models the excerpt holds
// (tests/fixtures/devin-published.json, trimmed to what the check reads).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { checkDevin, checkDevinDetailed, devinCheckSummary, DevinCheckFile, DevinPageCheckSnapshot, type PublishedDevinEntry } from "../src/core/devin-check.ts";
import { DEVIN_PAGE_URL, DevinPageError, literalAt, modelOfRow, nameOfLabel, parseDevinPage, readDevinModels, readNote, stated } from "../src/core/devin-page.ts";
import { DEVIN_BUILT, DEVIN_CHECK_FILE, DEVIN_SNAPSHOT_FILE, loadDevinPageCheck, readDevinPage, runDevinCheck, shouldSkipDevinCheck } from "../scripts/lib/devin-check.ts";
import { fetchByAddress, ROOT, tempDataDir } from "./helpers.ts";

const HTML = readFileSync(join(ROOT, "tests", "fixtures", "devin-models-excerpt.html"), "utf8");
const PUBLISHED = JSON.parse(readFileSync(join(ROOT, "tests", "fixtures", "devin-published.json"), "utf8")) as Record<string, PublishedDevinEntry>;
/** What the check knows beyond the published data, for the excerpt: it prices no model providers.dev leaves out. */
const KNOWN: DevinCheckFile = {
  fast: { factor: 2, models: ["claude-fable-5-2", "claude-opus-5-5", "gpt-6-1-sol", "gpt-6-1-terra", "gpt-6-astra", "gpt-6-luna", "gpt-6-sol"] },
  names: { "deepseek-v4-1-flash-1017": "DeepSeek V4.1 Flash", "glm-5-3-flash": "GLM-5.3 Flash", "nemotron-3-5-super": "Nemotron 3.5 Super", "swe-2": "SWE-2", "swe-2-1": "SWE-2.1" },
  not_published: [],
};

/** The page with its compiled source (the JSON string that holds the price table's data) changed by `edit`. */
function withCode(html: string, edit: (code: string) => string): string {
  const key = '"compiledSource":"';
  for (let at = html.indexOf(key); at >= 0; at = html.indexOf(key, at + 1)) {
    const start = at + key.length - 1;
    let end = start + 1;
    while (html[end] !== '"') end += html[end] === "\\" ? 2 : 1;
    const code = JSON.parse(html.slice(start, end + 1)) as string;
    if (!code.includes("const modelCostData=")) continue;
    const next = edit(code);
    if (next === code) throw new Error("the edit changes nothing");
    return html.slice(0, start) + JSON.stringify(next) + html.slice(end + 1);
  }
  throw new Error("no compiled source");
}
const replaced = (from: string | RegExp, to: string | ((found: string) => string)) => (code: string): string => {
  if (typeof from === "string" ? !code.includes(from) : !from.test(code)) throw new Error(`not in the page: ${String(from)}`);
  return typeof to === "string" ? code.replace(from, () => to) : code.replace(from, to);
};

/** The check of the excerpt, changed by `edit`, against the published fixture. */
function check(edit?: (code: string) => string, published: Record<string, PublishedDevinEntry> = PUBLISHED, known: DevinCheckFile = KNOWN) {
  const html = edit ? withCode(HTML, edit) : HTML;
  try {
    return checkDevin({ page: parseDevinPage(html), published, known });
  } catch (error) {
    if (!(error instanceof DevinPageError)) throw error;
    return checkDevin({ page: null, error: error.message, published, known });
  }
}

const kimiRow = /\{"tier":`TEAMS_TIER_PRO`,"model_uid":`kimi-k2-7`[^}]*\},?/;
const opusHighFast = /\{"tier":`TEAMS_TIER_PRO`,"model_uid":`claude-opus-5-5-high-fast`[^}]*\}/;
const geminiNote = /_jsx\(Note,\{children:`Gemini 3\.7 Flash and Gemini 3\.8 Flash[^`]+`\}\),?/;
/** The Kimi K2.7 row kept, and a copy of it under another id and label after it. */
const withRowLike = (id: string, label: string) => replaced(kimiRow, (row) => {
  const bare = row.replace(/,$/, "");
  return `${bare},${bare.replace(/kimi-k2-7/g, id).replace("Kimi K2.7", label)}${row.endsWith(",") ? "," : ""}`;
});
const regular = "Regular pricing ($1.50/1M input, $7.50/1M output) applies afterward.";

describe("the reader of the page (reused from the importer of 3a314e8): one test per kind of field", () => {
  const page = parseDevinPage(HTML);

  it("reads the price table's data as literals, runs nothing, and finds the date, the tabs and the rows", () => {
    expect(page.source).toBe(DEVIN_PAGE_URL);
    expect(page.as_of).toBe("2026-11-09");
    expect(page.tabs.map((tab) => [tab.id, tab.tier, tab.rows.length])).toEqual([["self-serve", "TEAMS_TIER_PRO", 135], ["enterprise-acus", "TEAMS_TIER_DEVIN_ENTERPRISE", 135]]);
    expect(literalAt("[{a:`x`,b:.5,c:null}]", 0).value).toEqual([{ a: "x", b: 0.5, c: null }]);
    expect(() => literalAt("[{a:f()}]", 0)).toThrow(DevinPageError);
    expect(() => literalAt("[{a:`${f()}`}]", 0)).toThrow(DevinPageError);
    expect(() => literalAt('{"__proto__":1}', 0)).toThrow(DevinPageError);
  });

  it("ids and names: the model a row is a level of, and its label without the level", () => {
    expect(modelOfRow("glm-5-2-max-1m")).toEqual({ model: "glm-5-2-1m", effort: "max" });
    expect(modelOfRow("swe-2-1-low-lightning")).toEqual({ model: "swe-2-1-lightning", effort: "low" });
    expect(modelOfRow("claude-opus-5-5-high-fast").model).toBe("claude-opus-5-5-fast");
    expect(nameOfLabel("GPT-6 Sol No Thinking")).toBe("GPT-6 Sol");
    expect(nameOfLabel("GLM-5.2 Max 1M")).toBe("GLM-5.2 1M");
    const { models, problems } = readDevinModels(page);
    expect(problems).toEqual([]);
    expect([models.get("glm-5-2")!.label, models.get("glm-5-2")!.family, models.get("swe-1-7")!.label, models.get("swe-1-7")!.family]).toEqual(["GLM-5.2 High", "GLM-5.2", "SWE-1.7 Max", "SWE-1.7"]);
  });

  it("dated notes: read into periods, the last one with the word the note gives its price", () => {
    const { models } = readDevinModels(page);
    expect(models.get("swe-2")!.note!.periods.map((period) => [period.free, period.prices, period.until, period.label])).toEqual([
      [true, [], "2026-12-01T08:00:00Z", null],
      [false, [["input", 0.5], ["output", 2.5], ["cache_read", 0.05]], "2027-01-01T08:00:00Z", null],
      [false, [["input", 3], ["output", 15], ["cache_read", 0.3]], null, "list"],
    ]);
    expect(models.get("gemini-4-argon")!.note!.periods.at(-1)!.label).toBe("regular");
    expect(models.get("swe-2-flash")!.note!.periods.at(-1)!.label).toBe("afterward");
    expect(models.get("kimi-k2-7")!.note).toBeNull();
  });

  it("a layout change or a missing field is a DevinPageError", () => {
    expect(() => parseDevinPage("<html><body>Models</body></html>")).toThrow(DevinPageError);
    expect(() => parseDevinPage(withCode(HTML, replaced("const modelCostData=", "const modelPriceData=")))).toThrow(/modelCostData/);
    expect(() => parseDevinPage(withCode(HTML, replaced('"label":`Kimi K2.6`,', "")))).toThrow(/label/);
    expect(() => parseDevinPage(withCode(HTML, replaced("pricing for generally available models as of", "pricing for models of")))).toThrow(/as of/);
  });

  it("reads the verbatim isFreeSweSelfServe helper for TEAMS_TIER_PRO only and rejects modified or wrong-tier definitions", () => {
    const helperDef =
      "const isFreeSweSelfServe=model=>tier===`TEAMS_TIER_PRO`&&/^swe-2(-flash)?-(medium|high|max)$|^swe-2-1(-(low|medium|high|xhigh|max))?$/.test(model.model_uid);";
    const adaptiveDef =
      "const isAdaptiveEnterprise=model=>model.model_uid===`adaptive`&&[`TEAMS_TIER_DEVIN_ENTERPRISE`,`TEAMS_TIER_ENTERPRISE_SAAS`].includes(tier);";
    const inlineFree = "if(usdPerMillion===0&&model.model_uid.startsWith(`swe-2-flash-`))return`Free`;";
    const helperCall = "if(usdPerMillion===0&&isFreeSweSelfServe(model))return`Free`;";
    const withHelper = (definition: string | null) =>
      withCode(HTML, (code) => {
        const next = code.replace(inlineFree, helperCall);
        if (next === code) throw new Error("inline free check not found");
        if (definition === null) return next;
        if (!next.includes(adaptiveDef)) throw new Error("isAdaptiveEnterprise not found");
        return next.replace(adaptiveDef, `${adaptiveDef}${definition}`);
      });

    const parsed = parseDevinPage(withHelper(helperDef));
    expect(parsed.free_prefixes).toEqual([]);
    expect(parsed.free_ids_by_tier).toEqual({
      TEAMS_TIER_PRO: [
        "swe-2-medium",
        "swe-2-high",
        "swe-2-max",
        "swe-2-flash-medium",
        "swe-2-flash-high",
        "swe-2-flash-max",
        "swe-2-1",
        "swe-2-1-low",
        "swe-2-1-medium",
        "swe-2-1-high",
        "swe-2-1-xhigh",
        "swe-2-1-max",
      ],
    });
    const zeroRow = (id: string) => ({ id, label: id, provider: "WINDSURF", input: 0, cache_read: 0, cache_write: 0, output: 0 });
    const proFreeIds = parsed.free_ids_by_tier.TEAMS_TIER_PRO ?? [];
    const enterpriseFreeIds = parsed.free_ids_by_tier.TEAMS_TIER_DEVIN_ENTERPRISE ?? [];
    expect(stated(zeroRow("swe-2-flash-medium"), "input", parsed.free_prefixes, proFreeIds)).toBe(0);
    expect(stated(zeroRow("swe-2-1-high"), "input", parsed.free_prefixes, proFreeIds)).toBe(0);
    expect(stated(zeroRow("swe-2-1-high-lightning"), "cache_write", parsed.free_prefixes, proFreeIds)).toBeNull();
    expect(stated(zeroRow("swe-check"), "input", parsed.free_prefixes, proFreeIds)).toBeNull();
    expect(stated(zeroRow("swe-2-flash-medium"), "input", parsed.free_prefixes, enterpriseFreeIds)).toBeNull();
    expect(checkDevin({ page: parsed, published: PUBLISHED, known: KNOWN }).status).toBe("matches");

    // Modified predicate body, wrong tier in helper, duplicate declaration, and missing declaration all fail closed.
    expect(() => parseDevinPage(withHelper(helperDef.replace("xhigh|max", "xhigh|max|ultra")))).toThrow(DevinPageError);
    expect(() => parseDevinPage(withHelper(helperDef.replace("xhigh|max", "xhigh|max|ultra")))).toThrow(/isFreeSweSelfServe/);
    expect(() => parseDevinPage(withHelper("const isFreeSweSelfServe=model=>model.model_uid.startsWith(`swe-2-`);"))).toThrow(DevinPageError);
    expect(() => parseDevinPage(withHelper(helperDef.replace("TEAMS_TIER_PRO", "TEAMS_TIER_DEVIN_ENTERPRISE")))).toThrow(DevinPageError);
    expect(() => parseDevinPage(withHelper(helperDef.replace("TEAMS_TIER_PRO", "TEAMS_TIER_DEVIN_ENTERPRISE")))).toThrow(/isFreeSweSelfServe/);
    expect(() => parseDevinPage(withHelper(`${helperDef}${helperDef}`))).toThrow(DevinPageError);
    expect(() => parseDevinPage(withHelper(null))).toThrow(DevinPageError);
  });

  it("reads the permanent-free-on-Pro/Max/Teams Dec 9 SWE-2* Self-serve notes strictly fail-closed", () => {
    const swe2FlashNote =
      "SWE-2 Flash is free with no end date in Devin Desktop and Devin CLI on Pro, Max, and Teams plans (it is not available in Devin cloud). On Free (Medium only) and trial plans, it costs $0.10 per million input tokens, $0.01 per million cache reads, $0.125 per million cache writes, and $0.50 per million output tokens.";
    const swe2Note =
      "SWE-2 is free with no end date in Devin Desktop and Devin CLI on Pro, Max, and Teams plans; this does not apply to Devin cloud sessions. On trial plans, it costs $0.50/1M input, $2.50/1M output, and $0.05/1M cache reads through December 31, 2026 (Pacific time), and list pricing ($3.00/1M input, $15.00/1M output, $0.30/1M cache reads) applies afterward. Separately, Teams members can run up to 2 Devin cloud sessions at a time in Free mode at no cost.";
    const swe21Note =
      "SWE-2.1 is free with no end date in Devin Desktop and Devin CLI on Pro, Max, and Teams plans; this does not apply to Devin cloud sessions. On trial plans, it is free through December 8, 2026 (Pacific time), costs $0.50/1M input, $2.50/1M output, and $0.05/1M cache reads from December 9, 2026 through January 30, 2027 (Pacific time), and uses list pricing ($2.00/1M input, $10.00/1M output, $0.20/1M cache reads) afterward. SWE-2.1 Ultrafast is not part of the offer.";

    const parsedFlash = readNote(swe2FlashNote);
    expect(parsedFlash.subjects).toEqual(["SWE-2 Flash"]);
    expect(parsedFlash.periods.map((period) => [period.free, period.prices, period.until, period.label])).toEqual([
      [true, [], null, null],
      [false, [["input", 0.1], ["cache_read", 0.01], ["cache_write", 0.125], ["output", 0.5]], null, "list"],
    ]);

    const parsedSwe2 = readNote(swe2Note);
    expect(parsedSwe2.subjects).toEqual(["SWE-2"]);
    expect(parsedSwe2.periods.map((period) => [period.free, period.prices, period.from, period.until, period.label])).toEqual([
      [true, [], null, null, null],
      [false, [["input", 0.5], ["output", 2.5], ["cache_read", 0.05]], null, "2027-01-01T08:00:00Z", null],
      [false, [["input", 3], ["output", 15], ["cache_read", 0.3]], "2027-01-01T08:00:00Z", null, "list"],
    ]);

    const parsedSwe21 = readNote(swe21Note);
    expect(parsedSwe21.subjects).toEqual(["SWE-2.1"]);
    expect(parsedSwe21.periods.map((period) => [period.free, period.prices, period.from, period.until, period.label])).toEqual([
      [true, [], null, null, null],
      [true, [], null, "2026-12-09T08:00:00Z", null],
      [false, [["input", 0.5], ["output", 2.5], ["cache_read", 0.05]], "2026-12-09T08:00:00Z", "2027-01-31T08:00:00Z", null],
      [false, [["input", 2], ["output", 10], ["cache_read", 0.2]], "2027-01-31T08:00:00Z", null, "list"],
    ]);

    const helperDef =
      "const isFreeSweSelfServe=model=>tier===`TEAMS_TIER_PRO`&&/^swe-2(-flash)?-(medium|high|max)$|^swe-2-1(-(low|medium|high|xhigh|max))?$/.test(model.model_uid);";
    const adaptiveDef =
      "const isAdaptiveEnterprise=model=>model.model_uid===`adaptive`&&[`TEAMS_TIER_DEVIN_ENTERPRISE`,`TEAMS_TIER_ENTERPRISE_SAAS`].includes(tier);";
    const applyDec9 = (overrides: { flash?: string; swe2?: string; swe21?: string } = {}) => (code: string): string => {
      let next = code
        .replace(
          "if(usdPerMillion===0&&model.model_uid.startsWith(`swe-2-flash-`))return`Free`;",
          "if(usdPerMillion===0&&isFreeSweSelfServe(model))return`Free`;",
        )
        .replace(adaptiveDef, `${adaptiveDef}${helperDef}`)
        .replace(/SWE-2 Flash is free until[^`]+/, () => overrides.flash ?? swe2FlashNote)
        .replace(/_jsxs\(Note,\{children:\[`SWE-2 is free for self-serve plans.*?at no cost\.`\]\}\)/, () => `_jsx(Note,{children:\`${overrides.swe2 ?? swe2Note}\`})`)
        .replace(/SWE-2\.1 is free for self-serve plans[^`]+/, () => overrides.swe21 ?? swe21Note);
      next = next.replace(
        /\{"tier":`TEAMS_TIER_PRO`,"model_uid":`(swe-2(?:-flash)?-(?:medium|high|max)|swe-2-1(?:-(?:low|medium|high|xhigh|max))?)`[^}]*\}/g,
        (row) => row.replace(/"(?:input|output|cache_read|cache_write)_cost_per_million_usd":\d*\.?\d+/g, (pair) => `${pair.split(":")[0]}:0`),
      );
      return next;
    };
    const dec9Known: DevinCheckFile = {
      ...KNOWN,
      historical_pricing: {
        "swe-2-flash": `Self-serve tab note: "${swe2FlashNote}"`,
        "swe-2": `Self-serve tab: "${swe2Note}"`,
        "swe-2-1": `Self-serve tab: "${swe21Note}"`,
      },
    };
    expect(check(applyDec9(), PUBLISHED, dec9Known)).toEqual({ status: "matches", unreadable: [], differences: [], checked: 26, as_of: "2026-11-09" });

    // Altered plan list, missing "no end date", altered cloud exclusion, non-list wording, trailing-clause changes,
    // non-contiguous dates, and unknown currency/unit all fail closed with DevinPageError / unreadable.
    const invalidNotes: [string, string][] = [
      ["plan list narrowed", swe2Note.replace("Pro, Max, and Teams", "Max and Teams")],
      ["plan list widened to Enterprise", swe2Note.replace("Pro, Max, and Teams", "Pro, Max, Teams, and Enterprise")],
      ["no end date removed (SWE-2 Flash)", swe2FlashNote.replace(" with no end date", "")],
      ["no end date removed (SWE-2)", swe2Note.replace(" with no end date", " for now")],
      ["cloud sessions included (SWE-2)", swe2Note.replace("this does not apply to Devin cloud sessions", "this also applies to Devin cloud sessions")],
      ["cloud unavailability altered (SWE-2 Flash)", swe2FlashNote.replace("(it is not available in Devin cloud)", "(including Devin cloud)")],
      ["Free plan qualifier broadened", swe2FlashNote.replace("Free (Medium only)", "Free")],
      ["list pricing relabeled promotional (SWE-2)", swe2Note.replace("list pricing", "promotional pricing")],
      ["list pricing relabeled promotional (SWE-2.1)", swe21Note.replace("list pricing", "promotional pricing")],
      ["SWE-2 Teams cloud sentence dropped", swe2Note.replace(/ Separately, Teams members.+$/, "")],
      ["SWE-2 Teams cloud limit altered", swe2Note.replace("up to 2 Devin cloud sessions", "up to 5 Devin cloud sessions")],
      ["SWE-2.1 Ultrafast exclusion dropped", swe21Note.replace(" SWE-2.1 Ultrafast is not part of the offer.", "")],
      ["SWE-2.1 Ultrafast exclusion inverted", swe21Note.replace("is not part of the offer", "is included in the offer")],
      ["SWE-2 Flash extra trailing sentence", `${swe2FlashNote} Usage caps apply.`],
      ["SWE-2.1 date gap", swe21Note.replace("December 8, 2026", "December 7, 2026")],
      ["SWE-2.1 inverted date range", swe21Note.replace("January 30, 2027", "December 8, 2026")],
      ["unknown currency/unit", swe2Note.replace("$0.30/1M cache reads", "USD 0.30 per million cache reads")],
    ];
    for (const [label, mutated] of invalidNotes) {
      expect(() => readNote(mutated), label).toThrow(DevinPageError);
    }
    expect(check(applyDec9({ swe2: swe2Note.replace("Pro, Max, and Teams", "Max and Teams") }), PUBLISHED, dec9Known).status).toBe("unreadable");
    expect(check(applyDec9({ flash: swe2FlashNote.replace("(it is not available in Devin cloud)", "(including Devin cloud)") }), PUBLISHED, dec9Known).status).toBe("unreadable");

    // Dollar or date edits report differences instead of silently matching.
    const repricedList = check(applyDec9({ swe2: swe2Note.replace("$3.00/1M input", "$4.00/1M input") }), PUBLISHED, dec9Known);
    expect(repricedList.status).toBe("differences");
    expect(repricedList.differences).toContain("SWE-2 input: page $4.00 (the list price of its note), providers.dev $3.00");
    const repricedFlash = check(applyDec9({ flash: swe2FlashNote.replace("$0.50 per million output", "$0.60 per million output") }), PUBLISHED, dec9Known);
    expect(repricedFlash.status).toBe("differences");
    expect(repricedFlash.differences).toContain("SWE-2 Flash output: page $0.60 (the list price of its note), providers.dev $0.50");
    const repricedTrial = check(applyDec9({ swe2: swe2Note.replace("$0.50/1M input", "$0.60/1M input") }), PUBLISHED, dec9Known);
    expect(repricedTrial.status).toBe("differences");
    const shiftedDate = check(applyDec9({ swe2: swe2Note.replace("December 31, 2026", "January 31, 2027") }), PUBLISHED, dec9Known);
    expect(shiftedDate.status).toBe("differences");
    const shiftedSwe21Date = check(applyDec9({ swe21: swe21Note.replace("January 30, 2027", "February 28, 2027") }), PUBLISHED, dec9Known);
    expect(shiftedSwe21Date.status).toBe("differences");
  });
});

describe("the check", () => {
  it("today's saved page matches providers.dev's Devin entries", () => {
    const result = check();
    expect(result).toEqual({ status: "matches", unreadable: [], differences: [], checked: 26, as_of: "2026-11-09" });
    expect(devinCheckSummary(result)).toContain("**matches** (26 entries priced from the page)");
  });

  it("an amount change is one difference line", () => {
    const result = check(replaced(kimiRow, (row) => row.replace('"input_cost_per_million_usd":.95', '"input_cost_per_million_usd":1.05')));
    expect(result).toMatchObject({ status: "differences", unreadable: [], differences: ["Kimi K2.7 input: page $1.05, providers.dev $0.95"] });
  });

  it("an amount change on one reasoning level names the row", () => {
    const result = check(replaced(/"tier":`TEAMS_TIER_PRO`,"model_uid":`claude-sonnet-5-5-max`[^}]*"output_cost_per_million_usd":10,/, (found) => found.replace(/:10,$/, ":12,")));
    expect(result.differences).toEqual(["Claude Sonnet 5.5 Max output: page $12.00, providers.dev $10.00"]);
  });

  // The reviewers' cases (T-975, T-986): each is a difference or unreadable, never a match.
  const cases: [string, (code: string) => string, "differences" | "unreadable", RegExp][] = [
    ['the regular-price note relabelled "Promotional pricing"', replaced(regular, "Promotional pricing ($0.90/1M input, $4.50/1M output) applies afterward."), "unreadable", /the note of Gemini 3\.\d Flash ends on a price the reader does not take as a plain list price \("promotional pricing"\)/],
    ["the regular-price note moved after the tabs", (code) => {
      const note = geminiNote.exec(code)![0].replace(/,$/, "");
      return code.replace(geminiNote, "").replace("_jsx(_components.p,{children:`Claude Fable 5.2 is available", `${note},_jsx(_components.p,{children:\`Claude Fable 5.2 is available`);
    }, "differences", /^Gemini 3\.7 Flash input: page \$0\.75, providers\.dev \$1\.50$/],
    ["a table row lost (Kimi K2.7)", replaced(kimiRow, ""), "differences", /^gone from the page: Kimi K2\.7 \(kimi-k2-7\)$/],
    ["an output field renamed", replaced(kimiRow, (row) => row.replace("output_cost_per_million_usd", "output_price_per_million_usd")), "unreadable", /has no output_cost_per_million_usd/],
    ["one Fast level repriced (Claude Opus 5.5 High Fast at $9)", replaced(opusHighFast, (row) => row.replace('"input_cost_per_million_usd":8,', '"input_cost_per_million_usd":9,')), "differences", /^Claude Opus 5\.5 High Fast input: page \$9\.00, providers\.dev \$8\.00 \(2 × \$4\.00\)$/],
    ["the long-context mapping removed for one level (GPT-6.1 Terra High)", replaced('"gpt-6-1-terra-high":`GPT-6.1 Terra`,', ""), "differences", /^GPT-6\.1 Terra High Thinking long-context rates: page none, providers\.dev above 272,000 tokens: input \$2\.00, cache read \$0\.10, cache write \$2\.50, output \$7\.50$/],
    ["new footnote wording (only the tokens above the threshold)", replaced("The whole request uses long-context rates when total prompt tokens exceed the threshold", "Only tokens above the threshold use long-context rates when total prompt tokens exceed the threshold"), "differences", /^long-context footnote: page "† Only tokens above the threshold/],
    ["a cache read in another unit (USD)", replaced(regular, "Regular pricing ($1.50/1M input, $7.50/1M output, and USD 0.30 per million cache reads) applies afterward."), "unreadable", /an amount in a form or unit the reader does not know/],
    ["a list price written \"$7.50 per 1M output tokens\"", replaced("$7.50/1M output) applies afterward.", "$7.50 per 1M output tokens) applies afterward."), "unreadable", /written in a way the reader does not know/],
    ["a list price per thousand tokens", replaced("$7.50/1M output) applies afterward.", "$7.50 output per thousand tokens) applies afterward."), "unreadable", /without its unit per million tokens/],
    ["a Self-serve note becomes a div", replaced("_jsx(Note,{children:`Gemini 3.7 Flash and Gemini 3.8 Flash", "_jsx(`div`,{children:`Gemini 3.7 Flash and Gemini 3.8 Flash"), "unreadable", /a price in a div element/],
    ["a note's date in words the reader does not know", replaced("until December 1, 2026 at 08:00 UTC", "until early December"), "unreadable", /a form the reading does not know|no price after/],
    ["the table contradicting its note", replaced("introductory pricing ($0.75/1M input", "introductory pricing ($0.70/1M input"), "unreadable", /the table gives Gemini 3\.7 Flash High input \$0\.75, and its note \$0\.70/],
    ["a model renamed", replaced(/`Kimi K2\.7`/g, "`Kimi K2.7 Code`"), "differences", /^name of kimi-k2-7: page "Kimi K2\.7 Code", providers\.dev "Kimi K2\.7"$/],
    ["a renamed model whose published name is another on purpose", replaced(/`Nemotron 3\.5 Super /g, "`Nemotron 3.5 Super VL "), "differences", /^name of nemotron-3-5-super: page "Nemotron 3\.5 Super VL", providers\.dev "nemotron-3-5-super" \(checked by hand when the page said "Nemotron 3\.5 Super"\)$/],
    ["one level of a model renamed", replaced(/`SWE-2\.1 High`/g, "`SWE-2.1 Pro High`"), "differences", /^names of swe-2-1: its levels on the page are named "SWE-2\.1", "SWE-2\.1 Pro"$/],
    ["a new model", withRowLike("kimi-k2-8", "Kimi K2.8"), "differences", /^new on the page: Kimi K2\.8 \(kimi-k2-8\): input \$0\.95, cache read \$0\.19, cache write no price, output \$4\.00$/],
    ["the date of the prices moved", replaced("as of November 9, 2026", "as of November 30, 2026"), "differences", /^"as of" date: page November 30, 2026, providers\.dev November 9, 2026$/],
  ];
  it.each(cases)("%s", (_name, edit, status, line) => {
    const result = check(edit);
    expect(result.status).toBe(status);
    expect([...result.unreadable, ...result.differences]).toContainEqual(expect.stringMatching(line));
  });

  // The third review's probes (T-990, /tmp/providers-t990.EG50YN/probes.mjs), and the earlier ones not above: never a match.
  const row = (id: string) => new RegExp(`\\{"tier":\`TEAMS_TIER_PRO\`,"model_uid":\`${id}\`[^}]*\\},?`);
  const review: [string, (code: string) => string, "differences" | "unreadable", RegExp][] = [
    ["one Fast level removed (Claude Opus 5.5 High Fast)", replaced(row("claude-opus-5-5-high-fast"), ""), "differences", /^gone from the page: Claude Opus 5\.5 High Fast$/],
    ["the cache read column per 1K tokens", replaced("Cache read (per 1M tokens)", "Cache read (per 1K tokens)"), "unreadable", /the price table's headings are not the ones the reader knows: .*"Cache read \(per 1K tokens\)"/],
    ["a heading's wording changed", replaced("Output (per 1M tokens)", "Output (per 1M tokens, before discounts)"), "unreadable", /the price table's headings are not the ones the reader knows/],
    ["two cells swapped", replaced("formatPrice(model.input_cost_per_million_usd,model)})}),_jsx(`td`,{style:{padding:`10px`,textAlign:`center`,verticalAlign:`middle`},children:_jsx(`span`,{className:`mint-text-gray-700 dark:mint-text-white`,children:formatPrice(model.cache_read_cost_per_million_usd,model)", "formatPrice(model.cache_read_cost_per_million_usd,model)})}),_jsx(`td`,{style:{padding:`10px`,textAlign:`center`,verticalAlign:`middle`},children:_jsx(`span`,{className:`mint-text-gray-700 dark:mint-text-white`,children:formatPrice(model.input_cost_per_million_usd,model)"), "unreadable", /the price table's cells are not the ones the reader knows/],
    ["the visibility filter retires Kimi K2.7", replaced("const isUserFacing=model=>{", "const isUserFacing=model=>{if(model.model_uid===`kimi-k2-7`)return false;"), "differences", /^gone from the page: Kimi K2\.7 \(kimi-k2-7\)$/],
    ["the visibility filter hides a label word", replaced("const isUserFacing=model=>{", "const isUserFacing=model=>{if(model.label.includes(`K2.7`))return false;"), "differences", /^gone from the page: Kimi K2\.7 \(kimi-k2-7\)$/],
    ["the visibility filter holds a rule the reader does not know", replaced("const isUserFacing=model=>{", "const isUserFacing=model=>{if(retired.has(model.model_uid))return false;"), "unreadable", /isUserFacing\) holds a rule the reader does not know/],
    ["a provider tab dropped (Moonshot)", replaced("`MODEL_PROVIDER_DEEPSEEK`,`MODEL_PROVIDER_MOONSHOT`,", "`MODEL_PROVIDER_DEEPSEEK`,"), "differences", /^gone from the page: Kimi K2\.6 \(kimi-k2-6\)$/],
    ["the price format hides a rate", replaced("if(usdPerMillion==null||usdPerMillion===0)return`—`;", "if(model.model_uid===`kimi-k2-7`)return`—`;if(usdPerMillion==null||usdPerMillion===0)return`—`;"), "unreadable", /formatPrice\) holds what the reader does not know/],
    ["the list price for Enterprise only", replaced(regular, "Regular pricing ($1.50/1M input, $7.50/1M output) for Enterprise only applies afterward."), "unreadable", /not take as a plain list price: "Regular pricing \(\$1\.50\/1M input, \$7\.50\/1M output\) for Enterprise only/],
    ["the last price promotional, for one week", replaced(regular, "Afterward, promotional pricing ($1.50/1M input, $7.50/1M output) applies for one week."), "unreadable", /not take as a plain list price: "Afterward, promotional pricing/],
    ["the last price for a trial", replaced(regular, "Regular pricing ($1.50/1M input, $7.50/1M output) applies afterward during the trial."), "unreadable", /does not know: "Regular pricing .* during the trial\."/],
    ["the last price for trial plans", replaced(regular, "Regular pricing ($1.50/1M input, $7.50/1M output) for trial plans applies afterward."), "unreadable", /not take as a plain list price: "Regular pricing .* for trial plans/],
    ["the last price limited", replaced(regular, "Regular pricing ($1.50/1M input, $7.50/1M output, up to 10M tokens a day) applies afterward."), "unreadable", /not take as a plain list price/],
    ["the introductory period extended", replaced("($0.75/1M input, $3.75/1M output) through December 31, 2026.", "($0.75/1M input, $3.75/1M output) through January 31, 2027."), "differences", /^the note of Gemini 3\.7 Flash: page ".*through January 31, 2027\..*", providers\.dev quotes ".*through December 31, 2026\./],
    ["one level's cache read changed under a note (Gemini 3.7 Flash High)", replaced(row("gemini-3-7-flash-high"), (found) => found.replace('"cache_read_cost_per_million_usd":.075', '"cache_read_cost_per_million_usd":.125')), "differences", /^Gemini 3\.7 Flash High cache read: page \$0\.125 \(the table, under its note\), providers\.dev's evidence \$0\.075$/],
    ["a row listed twice", replaced(row("kimi-k2-7"), (found) => `${found.replace(/,$/, "")},${found}`), "unreadable", /lists kimi-k2-7 twice/],
    ["the first row's id renamed", replaced('"model_uid":', '"uid":'), "unreadable", /has no model_uid/],
  ];
  it.each(review)("%s", (_name, edit, status, line) => {
    const result = check(edit);
    expect(result.status).toBe(status);
    expect([...result.unreadable, ...result.differences]).toContainEqual(expect.stringMatching(line));
  });

  it("a Fast row lost, or Fast rows on another entry's model, is a difference", () => {
    const lost = check((code) => code.replace(/\{"tier":`TEAMS_TIER_PRO`,"model_uid":`gpt-6-luna-[a-z]+-priority`[^}]*\},?/g, ""));
    expect(lost.differences).toContain("gone from the page: the Fast rows of GPT-6 Luna");
    const unknown = check(undefined, PUBLISHED, { ...KNOWN, fast: { factor: 2, models: KNOWN.fast.models.filter((id) => id !== "gpt-6-luna") } });
    expect(unknown.differences).toEqual([expect.stringMatching(/^new on the page: Fast rows of GPT-6 Luna \(gpt-6-luna-high-priority, /)]);
  });

  it("an entry providers.dev publishes at the lab's price that the page starts pricing is new on the page", () => {
    const result = check(withRowLike("muse-wonder-1-0", "Muse Wonder"));
    expect(result.differences).toEqual([expect.stringMatching(/^new on the page: Muse Wonder \(muse-wonder-1-0\): .*; providers\.dev shows another price for it, not from the page$/)]);
  });

  it("a model providers.dev knows it leaves out is no difference until the page drops it", () => {
    const without = Object.fromEntries(Object.entries(PUBLISHED).filter(([id]) => id !== "kimi-k2-6"));
    expect(check(undefined, without).differences).toEqual(["new on the page: Kimi K2.6 (kimi-k2-6): input $0.95, cache read $0.16, cache write no price, output $4.00"]);
    const known = { ...KNOWN, not_published: [{ ids: ["kimi-k2-6"], reason: "a test" }] };
    expect(check(undefined, without, known).status).toBe("matches");
    expect(check(replaced(/\{"tier":`TEAMS_TIER_PRO`,"model_uid":`kimi-k2-6`[^}]*\},?/, ""), without, known).differences).toEqual(["gone from the page: kimi-k2-6 (not published by providers.dev)"]);
  });

  it("a published price the check does not know how to compare is unreadable, never a match", () => {
    const changed = structuredClone(PUBLISHED);
    changed["kimi-k2-7"]!.providers_dev.pricing!.rules!.push({ id: "promo", when: { kind: "predicate" }, meter: "text.input", operation: "set", amount: 0.5, currency: "USD", unit: { name: "token", quantity: 1_000_000 } });
    expect(check(undefined, changed)).toMatchObject({ status: "unreadable", unreadable: ["providers.dev's price of Kimi K2.7 (kimi-k2-7) has the rule promo, which the check does not compare"] });

    const withUnparsed = structuredClone(PUBLISHED);
    withUnparsed["kimi-k2-7"]!.providers_dev.pricing!.unparsed.push({ path: "cost.extra", value: 1 });
    expect(check(undefined, withUnparsed)).toMatchObject({ status: "unreadable", unreadable: ["providers.dev's price of Kimi K2.7 (kimi-k2-7) has unparsed pricing entries, which the check does not compare"] });

    const withConditions = structuredClone(PUBLISHED);
    withConditions["kimi-k2-7"]!.providers_dev.pricing!.conditions = ["Applies only on paid tiers."];
    expect(check(undefined, withConditions)).toMatchObject({ status: "unreadable", unreadable: ["providers.dev's price of Kimi K2.7 (kimi-k2-7) has pricing conditions, which the check does not compare"] });
  });

  it("DevinPageCheckSnapshot rejects contradictory status, differences, matched_ids, and checked totals", () => {
    const fp = { input: 0.95, output: 4, cache_read: 0.19, cache_write: null, long_context: null };
    const base = {
      schema: 1 as const,
      checked_at: "2026-12-09",
      source_url: DEVIN_PAGE_URL,
      as_of: "2026-11-09",
      checked: 1,
      matched_ids: [] as string[],
      matched_prices: {} as Record<string, typeof fp>,
      differences: [] as { entry_id: string | null; message: string }[],
    };
    expect(DevinPageCheckSnapshot.safeParse({ ...base, status: "differs", differences: [] }).success).toBe(false);
    expect(DevinPageCheckSnapshot.safeParse({ ...base, status: "unreadable", matched_ids: ["kimi-k2-7"], matched_prices: { "kimi-k2-7": fp } }).success).toBe(false);
    expect(DevinPageCheckSnapshot.safeParse({ ...base, status: "unreadable", differences: [{ entry_id: null, message: "changed" }] }).success).toBe(false);
    expect(DevinPageCheckSnapshot.safeParse({ ...base, status: "matches", checked: 0, matched_ids: ["kimi-k2-7"], matched_prices: { "kimi-k2-7": fp } }).success).toBe(false);
    expect(DevinPageCheckSnapshot.safeParse({ ...base, status: "unreadable", checked: 0 }).success).toBe(true);
    expect(DevinPageCheckSnapshot.safeParse({ ...base, status: "differs", differences: [{ entry_id: "kimi-k2-7", message: "changed" }] }).success).toBe(true);
  });
});

describe("in the build", () => {
  /** A data folder with the published fixture where `npm run data` writes it, and the check file. */
  function dataDir(known: DevinCheckFile = KNOWN): string {
    const dir = tempDataDir();
    mkdirSync(join(dir, DEVIN_BUILT, ".."), { recursive: true });
    writeFileSync(join(dir, DEVIN_BUILT), JSON.stringify({ devin: { models: PUBLISHED } }));
    mkdirSync(join(dir, "authored"), { recursive: true });
    writeFileSync(join(dir, DEVIN_CHECK_FILE), JSON.stringify(known));
    return dir;
  }
  const answering = (answer: () => Response) => fetchByAddress({ [DEVIN_PAGE_URL]: answer });

  it("matches: one log line, and a Devin page section in the job summary", async () => {
    const dir = dataDir();
    const summary = join(dir, "summary.md");
    const log: string[] = [];
    const result = await runDevinCheck({ dataDir: dir, fetch: answering(() => new Response(HTML)), env: { GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: summary }, log: (line) => log.push(line) });
    expect(result.status).toBe("matches");
    expect(log).toEqual([`Devin page: matches (26 entries priced from ${DEVIN_PAGE_URL})`]);
    expect(readFileSync(summary, "utf8")).toMatch(/^## Devin page\n[\s\S]*\*\*matches\*\* \(26 entries priced from the page\)/);
  });

  it("differences: a GitHub Actions warning per line, the lines in the job summary; a warning in the log elsewhere", async () => {
    const dir = dataDir();
    const summary = join(dir, "summary.md");
    const changed = withCode(HTML, replaced(kimiRow, (row) => row.replace('"input_cost_per_million_usd":.95', '"input_cost_per_million_usd":1.05')));
    const log: string[] = [];
    await runDevinCheck({ dataDir: dir, fetch: answering(() => new Response(changed)), env: { GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: summary }, log: (line) => log.push(line) });
    expect(log).toEqual(["Devin page: differences", "::warning title=Devin page::Kimi K2.7 input: page $1.05, providers.dev $0.95"]);
    expect(readFileSync(summary, "utf8")).toContain("**differences** (26 entries priced from the page):\n\n- Kimi K2.7 input: page $1.05, providers.dev $0.95\n");
    const local: string[] = [];
    await runDevinCheck({ dataDir: dir, fetch: answering(() => new Response(changed)), log: (line) => local.push(line) });
    expect(local).toEqual(["Devin page: differences", "warning: [devin-page] Kimi K2.7 input: page $1.05, providers.dev $0.95"]);
  });

  it("a fetch failure is unreadable, and the build goes on: the check returns, it never throws", async () => {
    const dir = dataDir();
    const failing: [string, typeof fetch, RegExp][] = [
      ["network loss", (() => Promise.reject(new TypeError("fetch failed"))) as typeof fetch, /could not be fetched \(fetch failed\)/],
      ["HTTP 503", answering(() => new Response("bad gateway", { status: 503 })), /answered HTTP 503/],
      ["a timeout", ((_url: unknown, init?: RequestInit) => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof fetch, /could not be fetched/],
      ["no price table", answering(() => new Response("<html><body>Models</body></html>")), /no price table data/],
    ];
    for (const [what, fetcher, reason] of failing) {
      const log: string[] = [];
      const result = await runDevinCheck({ dataDir: dir, fetch: fetcher, timeoutMs: 50, log: (line) => log.push(line) });
      expect(result.status, what).toBe("unreadable");
      expect(result.unreadable, what).toEqual([expect.stringMatching(reason)]);
      expect(log[1], what).toMatch(/^warning: \[devin-page\] Devin's models page is unreadable: /);
    }
    // Nothing built yet, or a catalog without devin.models, or a check file that does not read: unreadable too, never a throw.
    expect((await runDevinCheck({ dataDir: tempDataDir(), fetch: answering(() => new Response(HTML)), log: () => {} })).unreadable).toEqual([expect.stringMatching(/not built/)]);
    const emptyCatalogDir = tempDataDir();
    mkdirSync(join(emptyCatalogDir, DEVIN_BUILT, ".."), { recursive: true });
    writeFileSync(join(emptyCatalogDir, DEVIN_BUILT), JSON.stringify({}));
    expect((await runDevinCheck({ dataDir: emptyCatalogDir, fetch: answering(() => new Response(HTML)), log: () => {} })).unreadable).toEqual([expect.stringMatching(/do not read/)]);
  });

  it("persists a validated snapshot on matches, refreshes after 7 days, preserves prior snapshot on unreadable, and overwrites immediately on differs", async () => {
    const dir = dataDir();
    const snapshotPath = join(dir, DEVIN_SNAPSHOT_FILE);
    const day = (iso: string) => () => new Date(`${iso}T12:00:00Z`);

    // Initial matching check persists sorted ids and exact fingerprints (including long context).
    const first = await runDevinCheck({ dataDir: dir, fetch: answering(() => new Response(HTML)), now: day("2026-12-01"), log: () => {} });
    expect(first.status).toBe("matches");
    const saved = loadDevinPageCheck(dir)!;
    expect(saved).not.toBeNull();
    expect(saved.status).toBe("matches");
    expect(saved.checked_at).toBe("2026-12-01");
    expect(saved.source_url).toBe(DEVIN_PAGE_URL);
    expect(saved.as_of).toBe("2026-11-09");
    expect(saved.checked).toBe(26);
    expect(saved.matched_ids).toHaveLength(26);
    expect(saved.differences).toEqual([]);
    expect(saved.matched_prices["kimi-k2-7"]).toEqual({ input: 0.95, output: 4, cache_read: 0.19, cache_write: null, long_context: null });
    expect(saved.matched_prices["gpt-6-1-terra"]?.long_context).toEqual({
      threshold: 272000,
      input: 2,
      output: 7.5,
      cache_read: 0.1,
      cache_write: 2.5,
    });
    const rawSaved = readFileSync(snapshotPath, "utf8");

    // Re-running within 7 days with unchanged outcome avoids date-only churn.
    await runDevinCheck({ dataDir: dir, fetch: answering(() => new Response(HTML)), now: day("2026-12-05"), log: () => {} });
    expect(readFileSync(snapshotPath, "utf8")).toBe(rawSaved);

    // Transient unreadable fetch preserves the prior valid snapshot untouched without throwing.
    const failed = await runDevinCheck({
      dataDir: dir,
      fetch: answering(() => new Response("unavailable", { status: 503 })),
      now: day("2026-12-06"),
      log: () => {},
    });
    expect(failed.status).toBe("unreadable");
    expect(readFileSync(snapshotPath, "utf8")).toBe(rawSaved);

    // Live price drift replaces the prior `matches` snapshot immediately with entry-scoped difference.
    const changed = withCode(HTML, replaced(kimiRow, (row) => row.replace('"input_cost_per_million_usd":.95', '"input_cost_per_million_usd":1.05')));
    const drifted = await runDevinCheck({ dataDir: dir, fetch: answering(() => new Response(changed)), now: day("2026-12-06"), log: () => {} });
    expect(drifted.status).toBe("differences");
    const afterDiff = loadDevinPageCheck(dir)!;
    expect(afterDiff.status).toBe("differs");
    expect(afterDiff.checked_at).toBe("2026-12-06");
    expect(afterDiff.matched_ids).not.toContain("kimi-k2-7");
    expect(afterDiff.matched_ids).toContain("claude-opus-5-5");
    expect(afterDiff.differences).toEqual([{ entry_id: "kimi-k2-7", message: "Kimi K2.7 input: page $1.05, providers.dev $0.95" }]);

    // Once matching again, `matches` is restored; after 7 unchanged days `checked_at` advances.
    await runDevinCheck({ dataDir: dir, fetch: answering(() => new Response(HTML)), now: day("2026-12-07"), log: () => {} });
    expect(loadDevinPageCheck(dir)?.status).toBe("matches");
    expect(loadDevinPageCheck(dir)?.checked_at).toBe("2026-12-07");
    await runDevinCheck({ dataDir: dir, fetch: answering(() => new Response(HTML)), now: day("2026-12-14"), log: () => {} });
    expect(loadDevinPageCheck(dir)?.checked_at).toBe("2026-12-14");
  });

  it("attributes a changed long-context footnote to every long-context entry while keeping result.differences deduplicated", () => {
    const edited = withCode(
      HTML,
      replaced(
        "The whole request uses long-context rates when total prompt tokens exceed the threshold",
        "Only tokens above the threshold use long-context rates when total prompt tokens exceed the threshold",
      ),
    );
    const detailed = checkDevinDetailed({ page: parseDevinPage(edited), published: PUBLISHED, known: KNOWN });
    expect(detailed.result.differences).toHaveLength(1);
    const affected = detailed.entry_differences.map((item) => item.entry_id);
    expect(affected).toContain("gpt-6-1-terra");
    expect(affected.length).toBeGreaterThan(1);
    for (const id of affected) expect(detailed.matched_ids).not.toContain(id);
    expect(detailed.matched_ids).toContain("kimi-k2-7");
  });

  it("is run by `npm run build` after `npm run data`, keeps only the optional verification snapshot, and the repository's check file reads", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts.build).toMatch(/^npm run data && node scripts\/devin-check\.ts && /);
    expect(readFileSync(join(ROOT, "scripts", "devin-check.ts"), "utf8")).toContain("process.exit(0)");
    expect(DevinCheckFile.safeParse(parseYaml(readFileSync(join(ROOT, "data", DEVIN_CHECK_FILE), "utf8"))).success).toBe(true);
    // Only the schema-validated verification snapshot (never scraped page rows) may appear in data/sources/.
    const devinFiles = readdirSync(join(ROOT, "data", "sources")).filter((file) => file.startsWith("devin"));
    expect(devinFiles.every((file) => file === "devin-page-check.json")).toBe(true);
    if (devinFiles.includes("devin-page-check.json")) {
      expect(DevinPageCheckSnapshot.safeParse(JSON.parse(readFileSync(join(ROOT, "data", DEVIN_SNAPSHOT_FILE), "utf8"))).success).toBe(true);
    }
    expect(existsSync(join(ROOT, "scripts", "lib", "devin-sync.ts"))).toBe(false);
    expect(readFileSync(join(ROOT, "scripts", "lib", "deploy-gate.ts"), "utf8")).not.toMatch(/devin/i);
    expect(readFileSync(join(ROOT, ".github", "workflows", "publish.yml"), "utf8")).not.toMatch(/DEVIN|devin-models/);
  });
});

describe("devin-check bounded reader, manual HTTPS redirects, and offline skip", () => {
  const html = readFileSync(join(ROOT, "tests", "fixtures", "devin-models-excerpt.html"), "utf8");

  it("cancels and rejects an oversized chunked response without Content-Length", async () => {
    let cancelled = false;
    let chunks = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunks += 1;
        controller.enqueue(new Uint8Array(64).fill(65));
      },
      cancel() {
        cancelled = true;
      },
    });
    const res = await readDevinPage((async () => new Response(stream, { status: 200 })) as typeof fetch, 5000, 128);
    expect("error" in res && res.error).toMatch(/larger than 128 bytes/);
    expect(cancelled).toBe(true);
    expect(chunks).toBeLessThanOrEqual(4);
  });

  it("follows valid https redirects manually and rejects http downgrades, loops, and missing Location", async () => {
    const seen: { url: string; redirect: RequestRedirect | undefined }[] = [];
    const target = "https://docs.devin.ai/pricing/models";
    const ok = await readDevinPage((async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      seen.push({ url, redirect: init?.redirect });
      if (url === DEVIN_PAGE_URL) return new Response(null, { status: 302, headers: { location: target } });
      return new Response(html, { status: 200 });
    }) as typeof fetch);
    expect("page" in ok).toBe(true);
    expect(seen).toEqual([
      { url: DEVIN_PAGE_URL, redirect: "manual" },
      { url: target, redirect: "manual" },
    ]);

    const downgrade = await readDevinPage((async () => new Response(null, { status: 302, headers: { location: "http://example.com/models" } })) as typeof fetch);
    expect("error" in downgrade && downgrade.error).toMatch(/unsupported protocol \(http:\)/);

    const loop = await readDevinPage((async () => new Response(null, { status: 302, headers: { location: DEVIN_PAGE_URL } })) as typeof fetch);
    expect("error" in loop && loop.error).toMatch(/redirect loop/);

    const missingLoc = await readDevinPage((async () => new Response(null, { status: 302 })) as typeof fetch);
    expect("error" in missingLoc && missingLoc.error).toMatch(/without a Location header/);
  });

  it("supports SKIP_DEVIN_CHECK env and --skip-devin-check CLI flag without network access", () => {
    expect(shouldSkipDevinCheck({}, [])).toBe(false);
    expect(shouldSkipDevinCheck({ SKIP_DEVIN_CHECK: "1" }, [])).toBe(true);
    expect(shouldSkipDevinCheck({ SKIP_DEVIN_CHECK: "true" }, [])).toBe(true);
    expect(shouldSkipDevinCheck({}, ["--skip-devin-check"])).toBe(true);

    const out = execFileSync(process.execPath, [join(ROOT, "scripts/devin-check.ts"), "--skip-devin-check"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    expect(out.trim()).toContain("Devin page: skipped");
  });
});
