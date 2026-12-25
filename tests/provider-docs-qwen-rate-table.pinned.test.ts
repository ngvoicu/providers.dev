// Qwen4-Max's Singapore price is read from exactly one table of the pricing page: the one with the Billing item /
// Singapore (International) / Beijing (China) / Global header, in US dollars per million tokens as the sentence right
// above it says. Every other table of the section competes with it, whatever its labels or form, except the Beijing-only
// Batch table under its own caption, whose unit line never stands for the real-time table. Two tables, in either order,
// or a second sentence that states a unit or currency, read nothing: the price keeps its last date and never falls
// back to another region. A clear change of one Singapore rate still withdraws it. The tool table follows the same rule.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as yaml } from "yaml";
import { applyDocsCheck, mergeDocsCheckFile, parseDocsYaml, ProviderDocsFile, ProviderDocsSetCheck } from "../src/core/provider-docs.ts";
import { checkTableDocsSet } from "../src/core/provider-docs/model-tables.ts";
import type { FetchedDocPage } from "../src/core/provider-docs/page-text.ts";
import { resolve } from "../src/core/resolve.ts";
import { AccessRules, OverrideFile, type UpstreamCatalog } from "../src/core/schema.ts";
import { entryBuilder } from "../src/core/v3/entries.ts";
import { projectReading } from "../src/core/v3/projection.ts";
import { evaluateReading } from "../src/core/v3/readings.ts";
import { ROOT } from "./helpers.ts";

const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const current = ProviderDocsFile.parse(parseDocsYaml(read("data/authored/provider-docs/alibaba.yaml")));
// Retain the December 12 layout and its own evidence for the historical mutation suite.
const file = structuredClone(current);
file.pages["qwen-pricing"]!.read = "2026-12-12";
file.quotes.find((q) => q.page === "qwen-pricing")!.text = "| Web Search | \\$10 |";
const providers = ["alibaba", "alibaba-token-plan", "alibaba-token-plan-cn"];
const upstream: UpstreamCatalog = Object.fromEntries(providers.map((id) => [id, JSON.parse(read("data/upstream/providers/" + id + ".json"))]));
const overrides = providers.map((id) => OverrideFile.parse(yaml(read("data/authored/overrides/" + id + ".yaml"))));
const access = AccessRules.parse(yaml(read("data/authored/access.yaml")));
const max = "qwen4-max";

// The page as the 2026-12-12 check fetched it, byte for byte (content_sha256 of qwen-pricing in that check), and the
// shorter saved copy the other tests read.
const CAPTURED = read("tests/fixtures/provider-docs/captured/qwen-pricing.md");
const SAVED = read("tests/fixtures/provider-docs/alibaba/qwen-pricing.md");
const RATES = CAPTURED.match(/^\| Billing item[^\n]*\n(?:\|[^\n]+\n)+/m)![0];
const OTHER = RATES.replace("\\$1.5 ", "\\$6.0 ");
const TOOLS = CAPTURED.match(/^\| Tool [^\n]*\n(?:\|[^\n]+\n)+/m)![0];
const REAL_TIME_UNIT = "Real-time and cache prices are in USD per million tokens.";
const BATCH_UNIT = "Prices are in USD per million tokens.";

function check(body: string, today: string, redirect?: string): ProviderDocsSetCheck {
  const fetched: Record<string, FetchedDocPage> = {};
  for (const [id, { url }] of Object.entries(file.pages)) {
    const saved = id === "qwen-pricing" ? body : read("tests/fixtures/provider-docs/alibaba/" + id + ".md");
    const moved = id === "qwen-pricing" && redirect;
    fetched[id] = { ok: true, fetchUrl: url + ".md", finalUrl: moved || url + ".md", redirected: !!moved, httpStatus: 200, contentType: "text/markdown", format: "markdown", body: saved };
  }
  return ProviderDocsSetCheck.parse(checkTableDocsSet({ file, fetched, today }));
}

const once = (body: string, from: string, to: string): string => {
  expect(body.split(from), from).toHaveLength(2);
  return body.replace(from, to);
};

/** What the Max entry and the two plans that refer to it publish, from a stored check: the rate, its source and date. */
function published(stored: ProviderDocsSetCheck) {
  const { catalog } = resolve({ upstream, access, overrides, providerDocs: [file], providerDocsCheck: { schema: 1, sets: { [file.id]: stored } }, additions: [], routes: {}, upstreamDate: "2026-12-11" });
  const at = "2026-12-22T12:00:00Z";
  const build = entryBuilder(catalog, { generated_at: at, contract_version: 3, dataset_version: "test" }, upstream);
  return providers.map((provider) => {
    const entry = build({ provider, model: catalog[provider]!.models[max]!, listing: null }).data;
    const reading = projectReading({ ...entry, offers: [], entry: true }, false);
    const quote = evaluateReading(reading, { api: "chat-completions", at, service_tier: "standard" }, at);
    return [provider, quote.price[0], quote.price[1], entry.pricing.stamp.source, entry.pricing.stamp.date] as const;
  });
}

/** The check of the 12th, then a fresh check of the 22nd as the stored record keeps it. */
const stored = (body: string) => mergeDocsCheckFile(
  { schema: 1, sets: { [file.id]: check(CAPTURED, "2026-12-12") } }, { schema: 1, sets: { [file.id]: check(body, "2026-12-22") } }, "2026-12-22",
).file.sets[file.id]!;

/**
 * The fresh check reads no Singapore rate and withdraws nothing; the stored record keeps the 12th, and Max and both
 * plans keep publishing $1.50/$4.50 from the provider's page at that date.
 */
function holds(body: string): void {
  const result = check(body, "2026-12-22");
  expect(result.values[max]!.price).toMatchObject({ status: "unreadable", confirmed: null });
  expect(applyDocsCheck(file, max, file.models[max]!, result).withdrawn).toEqual([]);
  expect(stored(body).values[max]!.price).toMatchObject({ status: "unreadable", confirmed: "2026-12-12" });
  expect(published(stored(body))).toEqual(providers.map((provider) => [provider, 1.5, 4.5, "provider-docs", "2026-12-12"]));
}

type CheckFile = ReturnType<typeof mergeDocsCheckFile>["file"];
const asFile = (set: ProviderDocsSetCheck): CheckFile => ({ schema: 1, sets: { [file.id]: set } });
/** The stored record after a check of `body` on `today`, merged into `last`. */
const after = (last: CheckFile, body: string, today: string): CheckFile => mergeDocsCheckFile(last, asFile(check(body, today)), today).file;
/** Confirmed on the 12th, then withdrawn on the 22nd by a clear change of the Singapore input to $6.00. */
const WITHDRAWN = after(asFile(check(CAPTURED, "2026-12-12")), once(CAPTURED, RATES, OTHER), "2026-12-22");
const quantities = (set: ProviderDocsSetCheck) => applyDocsCheck(file, max, file.models[max]!, set).withdrawn.map((item) => item.quantity);

/**
 * Conflicting evidence never moves the price either way. From the confirmed 12th it holds $1.50/$4.50 at that date
 * and never falls back to models.dev's $1.413/$4.24; from the withdrawal of the 22nd the fresh check of the 30th is
 * unreadable and the withdrawal stands; a clean page on Jan 8 then recovers $1.50/$4.50 at that date. Every other
 * value of the set reads as it does on the clean page.
 */
function holdsThrough(body: string): void {
  holds(body);
  const fresh = check(body, "2026-12-30");
  expect(fresh.values[max]!.price).toMatchObject({ status: "unreadable", confirmed: null });
  const clean = check(CAPTURED, "2026-12-30");
  for (const [id, values] of Object.entries(clean.values)) {
    for (const [quantity, value] of Object.entries(values)) if (id !== max || quantity !== "price") expect(fresh.values[id]![quantity as "price"], id + " " + quantity).toEqual(value);
  }
  const kept = after(WITHDRAWN, body, "2026-12-30").sets[file.id]!;
  expect(kept.values[max]!.price).toMatchObject({ status: "differs", confirmed: "2026-12-12" });
  expect(quantities(kept)).toEqual(["price"]);
  expect(published(kept)).toEqual(providers.map((provider) => [provider, 1.413, 4.24, "models.dev", "2026-12-11"]));
  const recovered = after(asFile(kept), CAPTURED, "2027-01-08").sets[file.id]!;
  expect(recovered.values[max]!.price).toMatchObject({ status: "confirmed", confirmed: "2027-01-08" });
  expect(quantities(recovered)).toEqual([]);
  expect(published(recovered)).toEqual(providers.map((provider) => [provider, 1.5, 4.5, "provider-docs", "2027-01-08"]));
}

/** An unrelated edit confirms from the 12th and, from the withdrawal of the 22nd, recovers on the 30th. */
function confirmsThrough(body: string): void {
  confirms(body);
  const recovered = after(WITHDRAWN, body, "2026-12-30").sets[file.id]!;
  expect(recovered.values[max]!.price).toMatchObject({ status: "confirmed", confirmed: "2026-12-30" });
  expect(quantities(recovered)).toEqual([]);
  expect(published(recovered)).toEqual(providers.map((provider) => [provider, 1.5, 4.5, "provider-docs", "2026-12-30"]));
}

/** The fresh check confirms the Singapore rates on the 22nd, for Max and both plans. */
function confirms(body: string): void {
  expect(check(body, "2026-12-22").values[max]!.price).toMatchObject({ status: "confirmed", confirmed: "2026-12-22" });
  expect(published(stored(body))).toEqual(providers.map((provider) => [provider, 1.5, 4.5, "provider-docs", "2026-12-22"]));
}

/** One clear change of a Singapore rate withdraws the price, for Max and both plans, back to models.dev's. */
function withdraws(body: string): void {
  const result = check(body, "2026-12-22");
  expect(result.values[max]!.price).toMatchObject({ status: "differs" });
  expect(applyDocsCheck(file, max, file.models[max]!, result).withdrawn.map((item) => item.quantity)).toEqual(["price"]);
  expect(published(stored(body))).toEqual(providers.map((provider) => [provider, 1.413, 4.24, "models.dev", "2026-12-11"]));
}

/**
 * A table's lines each rewritten by `edit` (0 is the header, 1 the separator). Markdown makes a table's outer pipes
 * optional on every line, so each of these still renders as the same table.
 */
const edges = (table: string, edit: (line: string, i: number) => string) => table.trimEnd().split("\n").map(edit).join("\n") + "\n";
const bareLine = (line: string) => line.slice(1, -1).trim();
const bare = (table: string) => edges(table, bareLine);
const noLead = (line: string) => line.replace(/^\|\s*/, "");
const noTrail = (line: string) => line.replace(/\s*\|$/, "");

describe("the identity of the Singapore pricing page", () => {
  const url = file.pages["qwen-pricing"]!.url;
  const moved = url + "-moved";
  const changed = once(CAPTURED, RATES, OTHER);
  const withUrl = (page: string, body: string) => "---\r\nurl: " + page + "\r\n---\r\n" + body;

  it.each([["unchanged", CAPTURED], ["changed", changed]])("ignores %s rates under another page's URL", (_name, rates) => {
    const body = withUrl("https://other.example/fake", rates);
    const result = stored(body);
    expect(result.pages["qwen-pricing"]).toMatchObject({
      status: "unreadable", confirmed: "2026-12-12", differences: [], total_facts: 0,
    });
    expect(result.values[max]!.price).toMatchObject({ status: "unreadable", confirmed: "2026-12-12", detail: expect.stringMatching(/front matter/) });
    expect(applyDocsCheck(file, max, file.models[max]!, result).withdrawn).toEqual([]);
    expect(published(result)).toEqual(providers.map((provider) => [provider, 1.5, 4.5, "provider-docs", "2026-12-12"]));
  });

  it("accepts the canonical URL or the recorded redirect, with the same checks on rates", () => {
    expect(stored(withUrl(url + ".md#prices", CAPTURED)).values[max]!.price).toMatchObject({ status: "confirmed", confirmed: "2026-12-22" });
    expect(stored(withUrl(url, changed)).values[max]!.price!.status).toBe("differs");
    const redirected = check(withUrl(moved + "/", CAPTURED), "2026-12-22", moved + ".md");
    expect(redirected.pages["qwen-pricing"]).toMatchObject({ status: "confirmed", redirected: true, warnings: ["moved to " + moved + ".md"] });
    expect(check(withUrl(moved, changed), "2026-12-22", moved + ".md").values[max]!.price!.status).toBe("differs");
    expect(check(withUrl(moved, changed), "2026-12-22", url + "-elsewhere.md").values[max]!.price!.status).toBe("unreadable");
  });

  it("checks front matter with a byte order mark and padded delimiters before comparing any rate", () => {
    const body = "\uFEFF---  \nurl: https://other.example/fake\n---  \n" + changed;
    expect(check(body, "2026-12-22").values[max]!.price!.status).toBe("unreadable");
  });

  it.each(["url: [", "url: []", "url:", "url: /relative", "url: https://other.example/fake\nurl: " + url])(
    "fails closed on malformed front matter (%s)", (header) => {
      expect(check("---\n" + header + "\n---\n" + changed, "2026-12-22").values[max]!.price!.status).toBe("unreadable");
    });
});

describe("the one Singapore real-time table of Qwen4-Max", () => {
  it("reads the captured page as fetched, with its Beijing Batch table, and the shorter saved copy", () => {
    expect(createHash("sha256").update(CAPTURED).digest("hex")).toBe("9ec275f9fede523b2521e4d252cce3ddb178a666188ae4b14e4a62aecd1ab962");
    expect(CAPTURED).toContain(REAL_TIME_UNIT);
    expect(CAPTURED).toContain("**Qwen4-Max Batch prices — China North 2 (Beijing) only**\n\n" + BATCH_UNIT);
    for (const body of [CAPTURED, SAVED]) {
      const result = check(body, "2026-12-12");
      expect(result.values[max]!.price).toMatchObject({ status: "confirmed", confirmed: "2026-12-12" });
      expect(result.pages["qwen-pricing"]).toMatchObject({ status: "confirmed", unreadable: [], differences: [] });
    }
  });

  it.each([
    ["the real-time unit alone", (body: string) => once(body, REAL_TIME_UNIT, "Real-time and cache prices are in USD per thousand tokens.")],
    ["the real-time and Batch units", (body: string) => once(once(body, REAL_TIME_UNIT, "Real-time and cache prices are in USD per thousand tokens."), BATCH_UNIT, "Prices are in USD per thousand tokens.")],
    ["the real-time currency", (body: string) => once(body, REAL_TIME_UNIT, "Real-time and cache prices are in CNY per million tokens.")],
    ["a second unit for the cache rows", (body: string) => once(body, REAL_TIME_UNIT, REAL_TIME_UNIT + " Cache writes are in USD per thousand tokens.")],
    ["a unit line taken away", (body: string) => once(body, REAL_TIME_UNIT, "Thinking and non-thinking modes are billed alike.")],
    ["a second Singapore table after it", (body: string) => once(body, RATES, RATES + "\n" + OTHER)],
    ["a second Singapore table before it", (body: string) => once(body, RATES, OTHER + "\n" + RATES)],
    ["a second Singapore table with its own unit line", (body: string) => once(body, RATES, RATES + "\n" + BATCH_UNIT + "\n\n" + OTHER)],
    ["the regions' columns swapped", (body: string) => once(body, "Singapore (International) | Beijing (China) / Global", "Beijing (China) / Global | Singapore (International)")],
    ["a Batch table that names Singapore", (body: string) => once(body, "| API ", "| API (Singapore) ")],
  ])("is unreadable with %s, never confirmed and never another region's", (_name, change) => {
    // The stored record keeps the last confirmed day: the Singapore price stands at its date for Max and both plans.
    holds(change(CAPTURED));
  });

  it.each([
    ["its unit line", (body: string) => once(body, BATCH_UNIT, "Prices are in USD per thousand tokens.")],
    ["its rates", (body: string) => once(body, "\\$0.707 ", "\\$0.9 ")],
  ])("isolates the Beijing Batch table: a change of %s leaves the Singapore rates confirmed", (_name, change) => {
    confirms(change(CAPTURED));
  });

  it.each([
    ["input", "\\$1.5 ", "\\$4.5 "],
    ["output", "\\$4.5 ", "\\$5.4 "],
    ["1h write", "\\$3 ", "\\$3.3 "],
  ])("still withdraws one clear change of the Singapore %s rate, for Max and both plans", (_name, from, to) => {
    withdraws(once(CAPTURED, RATES, RATES.replace(from, to)));
  });

  it("confirms the unchanged page again on the 22nd, for Max and both plans", () => {
    expect(published(stored(CAPTURED))).toEqual(providers.map((provider) => [provider, 1.5, 4.5, "provider-docs", "2026-12-22"]));
  });
});

// Astro renders a table whether or not its header, separator and rows carry the outer pipes, so a competing table in
// any of those forms is a second Singapore table: the section is ambiguous and keeps the last confirmed date. Only a
// strict table (every line between outer pipes, one cell count) is read; a lone table in another form holds too.
describe("every Singapore table, whatever its optional outer pipes", () => {
  // The captured unit line with both of its sentences, so that each table of a pair has its own matching unit line.
  const UNIT_LINE = CAPTURED.split("\n")[24]!;
  const THOUSAND = "Real-time and cache prices are in USD per thousand tokens.";
  const BATCH = CAPTURED.match(/^\| API [^\n]*\n(?:\|[^\n]+\n)+/m)![0];
  const GLOBAL = "Global deployment is available in Frankfurt, Hong Kong, Tokyo and US (Virginia).";
  const pair = (first: string, second: string, unit = UNIT_LINE) => once(CAPTURED, RATES, first + "\n" + unit + "\n\n" + second);
  const quoted = (table: string) => edges(table, (line) => "> " + line);

  it("pairs tables that differ only in the Singapore input, each under the captured unit line", () => {
    expect(UNIT_LINE).toBe(REAL_TIME_UNIT + " Thinking and non-thinking modes use the same price, with no input-length tiers.");
    expect(OTHER).not.toBe(RATES);
    expect(OTHER.replace("\\$6.0 ", "\\$1.5 ")).toBe(RATES);
    expect(bare(RATES).split("\n")[0]).toBe("Billing item                   | Singapore (International) | Beijing (China) / Global");
  });

  // The review's eight pairs in its order: the $1.50 table first, then the $6.00 one, each with both tables strict,
  // the second one bare after the first, the second one bare before the first, and both bare.
  const variants = [RATES, OTHER].flatMap((a) => {
    const b = a === RATES ? OTHER : RATES;
    return [["strict both", a, b], ["strict then bare", a, bare(b)], ["bare then strict", bare(b), a], ["bare both", bare(a), bare(b)]];
  }).map(([label, first, second], n) => [n + " (" + label + ")", first!, second!] as const);

  it.each(variants)("holds $1.50/$4.50 at the 12th for Max and both plans with variant %s", (_label, first, second) => {
    holds(pair(first, second));
  });

  const mixed: [string, (table: string) => string][] = [
    ["no leading pipes", (table) => edges(table, noLead)],
    ["no trailing pipes", (table) => edges(table, noTrail)],
    ["a bare header", (table) => edges(table, (line, i) => i === 0 ? bareLine(line) : line)],
    ["a bare separator", (table) => edges(table, (line, i) => i === 1 ? bareLine(line) : line)],
    ["bare rows", (table) => edges(table, (line, i) => i > 1 ? bareLine(line) : line)],
    ["a different edge on each line", (table) => edges(table, (line, i) => [noLead, noTrail, bareLine, (same: string) => same][i % 4]!(line))],
  ];

  it.each(mixed.flatMap(([name, edit]) => [
    ["the $6.00 table with " + name + " after", RATES, edit(OTHER)],
    ["the $6.00 table with " + name + " before", edit(OTHER), RATES],
    ["the $1.50 table with " + name + " before", edit(RATES), OTHER],
    ["the $1.50 table with " + name + " after", OTHER, edit(RATES)],
  ]))("holds with %s the other", (_name, first, second) => {
    holds(pair(first, second));
  });

  it.each(mixed)("holds a lone table with %s, unchanged or changed: only a strict table is read", (_name, edit) => {
    holds(once(CAPTURED, RATES, edit(RATES)));
    holds(once(CAPTURED, RATES, edit(OTHER)));
  });

  it.each([
    ["a bare row glued under it", RATES + "Input | \\$6.0 | \\$1.413\n"],
    ["a second table glued under it", RATES + OTHER],
    ["a bare second table glued under it", RATES + bare(OTHER)],
    ["a second table glued above it", OTHER + RATES],
    ["a bare second table glued above it", bare(OTHER) + RATES],
  ])("holds with %s, which renders as rows of one table", (_name, tables) => {
    holds(once(CAPTURED, RATES, tables));
  });

  it.each([
    ["a second table glued under the Batch table", BATCH + OTHER],
    ["a bare second table glued under the Batch table", BATCH + bare(OTHER)],
  ])("holds with %s", (_name, tables) => {
    holds(once(CAPTURED, BATCH, tables));
  });

  it.each([
    ["the strict one first", RATES, bare(RATES)],
    ["the bare one first", bare(RATES), RATES],
  ])("holds two tables of the same rates, under two units or one, %s", (_name, first, second) => {
    holds(pair(first, second, THOUSAND));
    holds(pair(first, second));
  });

  // A fence mark inside a quote ends with the quote, so the table after it is live; a quoted fence is never followed.
  it.each([
    ["the $6.00 table after an unclosed quoted fence", RATES + "\n> ~~~\n\n" + UNIT_LINE + "\n\n" + OTHER],
    ["the $1.50 table after an unclosed quoted fence", OTHER + "\n> ~~~\n\n" + UNIT_LINE + "\n\n" + RATES],
    ["the $6.00 table after a fence that holds a quoted mark", RATES + "\n~~~\n> ~~~\n~~~\n\n" + UNIT_LINE + "\n\n" + OTHER],
    ["the $6.00 table quoted inside a quoted fence", RATES + "\n> ~~~\n" + quoted(OTHER) + "> ~~~\n"],
  ])("holds with %s", (_name, tables) => {
    holds(once(CAPTURED, RATES, tables));
  });

  it.each([
    ["a quoted table", quoted(OTHER)],
    ["a quoted bare table", quoted(bare(OTHER))],
    ["a one-column table with no pipes", "Singapore (International)\n:-:\n\\$6.0\n"],
    ["a broken table that renders as text", "Billing item | Singapore (International)\n--- | --- | ---\nInput | \\$6.0 | \\$1.413\n"],
  ])("holds with %s after it", (_name, other) => {
    holds(pair(RATES, other));
  });

  it.each([
    ["prose with pipes", (body: string) => once(body, GLOBAL, GLOBAL + " Singapore (International) | Beijing (China) / Global: Input | \\$6.0 | \\$1.413.")],
    ["a pipe-led code fence of the other table", (body: string) => once(body, GLOBAL, GLOBAL + "\n\n```md\n" + OTHER + "```")],
    ["a tilde fence of the other table, bare", (body: string) => once(body, GLOBAL, GLOBAL + "\n\n~~~\n" + UNIT_LINE + "\n\n" + bare(OTHER) + "~~~")],
    ["the Beijing Batch table bare", (body: string) => once(body, BATCH, bare(BATCH))],
    ["the Beijing Batch table with mixed edges", (body: string) => once(body, BATCH, edges(BATCH, (line, i) => i % 2 ? noLead(line) : noTrail(line)))],
  ])("still confirms with %s, and still withdraws a clear change beside it", (_name, add) => {
    confirms(add(CAPTURED));
    withdraws(add(once(CAPTURED, RATES, RATES.replace("\\$4.5 ", "\\$5.4 "))));
  });
});

describe("the one Singapore tool table of the same price", () => {
  const OTHER_TOOLS = TOOLS.replace("\\$10 ", "\\$12 ");

  it.each([
    ["a second tool table", (body: string) => once(body, TOOLS, TOOLS + "\n" + OTHER_TOOLS)],
    ["a second tool table before it", (body: string) => once(body, TOOLS, OTHER_TOOLS + "\n" + TOOLS)],
    ["its unit line", (body: string) => once(body, "Prices are per 1,000 calls.", "Prices are per call.")],
  ])("is unreadable with %s", (_name, change) => {
    const result = check(change(CAPTURED), "2026-12-22");
    expect(result.values[max]!.price).toMatchObject({ status: "unreadable", confirmed: null });
  });

  it.each([
    ["a bare second tool table after it", TOOLS + "\n" + bare(OTHER_TOOLS)],
    ["a bare second tool table before it", bare(OTHER_TOOLS) + "\n" + TOOLS],
    ["a second tool table without trailing pipes after it", TOOLS + "\n" + edges(OTHER_TOOLS, noTrail)],
    ["a second tool table without leading pipes before it", edges(OTHER_TOOLS, noLead) + "\n" + TOOLS],
    ["a bare row glued under it", TOOLS + bare(OTHER_TOOLS).split("\n")[2] + "\n"],
    ["a bare tool table alone", bare(TOOLS)],
    ["a bare tool table alone, changed", bare(OTHER_TOOLS)],
  ])("holds $1.50/$4.50 at the 12th with %s", (_name, tables) => {
    holds(once(CAPTURED, TOOLS, tables));
  });

  it("still confirms beside a fenced bare copy and prose with pipes, and still withdraws a clear change", () => {
    const beside = (tools: string) => tools + "\n```\n" + bare(OTHER_TOOLS) + "```\n\nWeb Search | Singapore | \\$12 in prose is not a table.\n";
    confirms(once(CAPTURED, TOOLS, beside(TOOLS)));
    withdraws(once(CAPTURED, TOOLS, beside(OTHER_TOOLS)));
  });
});

// A simple conservative rule in both Singapore sections: every table counts, whatever its labels (a row named
// Singapore as much as a Singapore column) and whatever its outer pipes or separator, except the Beijing-only Batch
// table under its caption. Every sentence outside tables, fences and that Batch table that states a unit or currency
// counts too, and the table's own unit line must be the only one. Conflicting evidence holds the last confirmed day or
// the withdrawal; nothing is renewed, switched to another region or cleared.
describe("every table and unit statement of the Singapore rate section", () => {
  const UNIT_LINE = CAPTURED.split("\n")[24]!;
  const THOUSAND_LINE = UNIT_LINE.replace("million tokens", "thousand tokens");
  const GLOBAL = "Global deployment is available in Frankfurt, Hong Kong, Tokyo and US (Virginia).";
  const BATCH = CAPTURED.match(/^\| API [^\n]*\n(?:\|[^\n]+\n)+/m)![0];
  const CAPTION = "**Qwen4-Max Batch prices — China North 2 (Beijing) only**";
  // The review's table of Singapore rates by row: the region is a row label, not a column of the header.
  const TRANSPOSED = "| Region | Input | Output |\n| --- | --- | --- |\n| Singapore (International) | \\$6.0 | \\$4.5 |\n";
  const SAME = TRANSPOSED.replace("\\$6.0 ", "\\$1.5 ");
  const HTML_TABLE = "<table>\n<tr><th>Region</th><th>Input</th></tr>\n<tr><td>Singapore (International)</td><td>$6.0</td></tr>\n</table>\n";

  /** The forms of a table that render alike: each line keeps or drops its optional outer pipes. */
  const FORMS: [string, (table: string) => string][] = [
    ["strict", (table) => table],
    ["no leading pipe on its separator", (table) => edges(table, (line, i) => i === 1 ? noLead(line) : line)],
    ["no trailing pipes", (table) => edges(table, noTrail)],
    ["no outer pipes", bare],
    ["an aligned bare separator and mixed edges", (table) => edges(table, (line, i) => i === 1 ?
      bareLine(line).split("|").map((_cell, k) => [":--", "--:", ":-:"][k % 3]).join(" | ") : [noLead, noTrail, bareLine, (same: string) => same][i % 4]!(line))],
  ];
  /** Where the competing table stands: right after the rates, right under the heading, or under a unit line of its own. */
  const PLACEMENTS: [string, (main: string, other: string) => string][] = [
    ["after it", (main, other) => UNIT_LINE + "\n\n" + main + "\n" + other],
    ["before its unit line", (main, other) => other + "\n" + UNIT_LINE + "\n\n" + main],
    ["after it under the same unit line", (main, other) => UNIT_LINE + "\n\n" + main + "\n" + UNIT_LINE + "\n\n" + other],
    ["before it under a per-thousand unit line", (main, other) => THOUSAND_LINE + "\n\n" + other + "\n" + UNIT_LINE + "\n\n" + main],
  ];
  const SCENARIOS: [string, string, string][] = [
    ["a conflicting Singapore price by row", RATES, TRANSPOSED],
    ["the main table changed beside the old price by row", OTHER, SAME],
    ["the same price by row", RATES, SAME],
  ];

  it.each(SCENARIOS.flatMap(([scenario, main, other]) => PLACEMENTS.flatMap(([placement, place]) =>
    FORMS.map(([form, edit]) => [scenario + ", " + placement + ", " + form, place(main, edit(other))] as const))))(
    "holds with %s, and recovers on a clean page", (_name, section) => {
      holdsThrough(once(CAPTURED, UNIT_LINE + "\n\n" + RATES, section));
    });

  it.each([
    ["a per-thousand paragraph before the unit line", (body: string) => once(body, UNIT_LINE, THOUSAND_LINE + "\n\n" + UNIT_LINE)],
    ["a per-thousand paragraph after the table", (body: string) => once(body, RATES, RATES + "\n" + THOUSAND_LINE + "\n")],
    ["a CNY paragraph after the Global line", (body: string) => once(body, GLOBAL, GLOBAL + "\n\nReal-time and cache prices are in CNY per million tokens.")],
    ["a per-thousand sentence in the Global paragraph", (body: string) => once(body, GLOBAL, GLOBAL + " Cache writes are billed per thousand tokens.")],
    ["a quoted per-thousand note", (body: string) => once(body, RATES, RATES + "\n> Real-time and cache prices are in USD per thousand tokens.\n")],
    ["a listed per-thousand note", (body: string) => once(body, GLOBAL, GLOBAL + "\n\n- Cache writes are billed per thousand tokens.")],
    ["the same unit line again after the table", (body: string) => once(body, RATES, RATES + "\n" + REAL_TIME_UNIT + "\n")],
  ])("holds with %s, and recovers on a clean page", (_name, change) => {
    holdsThrough(change(CAPTURED));
  });

  it.each([
    ["a Singapore row added to the Batch table", (body: string) => once(body, BATCH, BATCH + "| Singapore (International) | \\$6.0 | \\$4.5 |\n")],
    ["a Batch caption that names Singapore", (body: string) => once(body, "China North 2 (Beijing) only", "Singapore and China North 2 (Beijing)")],
    ["the Batch caption gone", (body: string) => once(body, CAPTION + "\n\n", "")],
    ["an API table without the caption above the rates", (body: string) => once(body, UNIT_LINE + "\n\n" + RATES, BATCH + "\n" + UNIT_LINE + "\n\n" + RATES)],
    ["a one-row table of rates, no region named", (body: string) => once(body, RATES, RATES + "\n| Billing item | Price |\n| --- | --- |\n| Input | \\$6.0 |\n")],
    ["a raw HTML table of Singapore rates", (body: string) => once(body, GLOBAL, GLOBAL + "\n\n" + HTML_TABLE)],
    ["a Singapore table by row under a child heading", (body: string) => once(body, RATES, RATES + "\n#### Singapore (International) by region\n\n" + TRANSPOSED)],
    ["a Singapore table by row after a fence that holds a heading line", (body: string) => once(body, RATES, RATES + "\n```md\n## Example\n```\n\n" + TRANSPOSED)],
    ["a second Qwen4-Max prices section", (body: string) => once(body, "### General text generation billing", "### Qwen4-Max prices\n\n" + UNIT_LINE + "\n\n" + OTHER + "\n### General text generation billing")],
    ["a per-1K-tokens note", (body: string) => once(body, GLOBAL, GLOBAL + " Cache writes cost \\$0.003 / 1K tokens.")],
    ["a note in yen", (body: string) => once(body, GLOBAL, GLOBAL + " Cache writes cost ¥0.02.")],
  ])("holds with %s, and recovers on a clean page", (_name, change) => {
    holdsThrough(change(CAPTURED));
  });

  it.each([
    ["the Batch unit line in CNY per thousand tokens", (body: string) => once(body, "Prices are in USD per million tokens.", "Prices are in CNY per thousand tokens.")],
    ["a bare Batch table with aligned separators", (body: string) => once(body, BATCH, edges(BATCH, (line, i) => i === 1 ? ":-- | --: | :-:" : bareLine(line)))],
    ["a table of Singapore rates in the next section", (body: string) => once(body, "### General text generation billing\n", "### General text generation billing\n\n" + TRANSPOSED)],
    ["a fenced per-thousand note", (body: string) => once(body, GLOBAL, GLOBAL + "\n\n```\n" + THOUSAND_LINE + "\n```")],
    ["prose naming Singapore with no unit", (body: string) => once(body, GLOBAL, GLOBAL + " Singapore (International) | Input | \\$6.0 is prose.")],
    ["a fenced HTML table", (body: string) => once(body, GLOBAL, GLOBAL + "\n\n```html\n" + HTML_TABLE + "```")],
    ["a fenced copy of the heading and the other table", (body: string) => once(body, GLOBAL, GLOBAL + "\n\n```md\n### Qwen4-Max prices\n\n" + OTHER + "```")],
  ])("still confirms with %s, recovers from a withdrawal, and still withdraws a clear change beside it", (_name, add) => {
    confirmsThrough(add(CAPTURED));
    withdraws(add(once(CAPTURED, RATES, RATES.replace("\\$4.5 ", "\\$5.4 "))));
  });

  it("withdraws a clear change of the one table, keeps the withdrawal while it stands and recovers when it goes", () => {
    const changed = once(CAPTURED, RATES, OTHER);
    withdraws(changed);
    const still = after(WITHDRAWN, changed, "2026-12-30").sets[file.id]!;
    expect(check(changed, "2026-12-30").values[max]!.price!.status).toBe("differs");
    expect(still.values[max]!.price).toMatchObject({ status: "differs", confirmed: "2026-12-12" });
    expect(published(still)).toEqual(providers.map((provider) => [provider, 1.413, 4.24, "models.dev", "2026-12-11"]));
    const recovered = after(asFile(still), CAPTURED, "2027-01-08").sets[file.id]!;
    expect(published(recovered)).toEqual(providers.map((provider) => [provider, 1.5, 4.5, "provider-docs", "2027-01-08"]));
  });
});

describe("every table and unit statement of the Singapore tool section", () => {
  const LEAD = CAPTURED.match(/^Some built-in tools[^\n]*$/m)![0];
  const OTHER_TOOLS = TOOLS.replace("\\$10 ", "\\$12 ");
  const BY_ROW = "| Region | Web Search |\n| --- | --- |\n| Singapore | \\$12 |\n";
  const FORMS: [string, (table: string) => string][] = [
    ["strict", (table) => table],
    ["no leading pipe on its separator", (table) => edges(table, (line, i) => i === 1 ? noLead(line) : line)],
    ["no trailing pipes", (table) => edges(table, noTrail)],
    ["no outer pipes", bare],
    ["an aligned bare separator and mixed edges", (table) => edges(table, (line, i) => i === 1 ?
      bareLine(line).split("|").map((_cell, k) => [":--", "--:", ":-:"][k % 3]).join(" | ") : [noLead, noTrail, bareLine, (same: string) => same][i % 4]!(line))],
  ];
  const PLACEMENTS: [string, (main: string, other: string) => string][] = [
    ["after it", (main, other) => LEAD + "\n\n" + main + "\n" + other],
    ["before its unit line", (main, other) => other + "\n" + LEAD + "\n\n" + main],
    ["after it under a per-call unit line", (main, other) => LEAD + "\n\n" + main + "\nPrices are per call.\n\n" + other],
  ];
  const SCENARIOS: [string, string, string][] = [
    ["a conflicting Singapore price by row", TOOLS, BY_ROW],
    ["the main table changed beside the old price by row", OTHER_TOOLS, BY_ROW.replace("\\$12 ", "\\$10 ")],
    ["a duplicate tool table at another price", TOOLS, OTHER_TOOLS],
  ];

  it.each(SCENARIOS.flatMap(([scenario, main, other]) => PLACEMENTS.flatMap(([placement, place]) =>
    FORMS.map(([form, edit]) => [scenario + ", " + placement + ", " + form, place(main, edit(other))] as const))))(
    "holds with %s, and recovers on a clean page", (_name, section) => {
      holdsThrough(once(CAPTURED, LEAD + "\n\n" + TOOLS, section));
    });

  it.each([
    ["a per-call paragraph after the table", (body: string) => once(body, TOOLS, TOOLS + "\nPrices are per call.\n")],
    ["a CNY sentence after the table", (body: string) => once(body, TOOLS, TOOLS + "\nTool fees in Singapore are in CNY.\n")],
    ["a raw HTML table of the Singapore price", (body: string) => once(body, TOOLS, TOOLS + "\n<table><tr><th>Region</th><th>Web Search</th></tr><tr><td>Singapore</td><td>$12</td></tr></table>\n")],
    ["a Singapore table by row under a child heading", (body: string) => once(body, TOOLS, TOOLS + "\n### Web Search by region\n\n" + BY_ROW)],
    ["a note per 100 calls", (body: string) => once(body, TOOLS, TOOLS + "\nWeb Search is billed for every 100 calls.\n")],
  ])("holds with %s, and recovers on a clean page", (_name, change) => {
    holdsThrough(change(CAPTURED));
  });
});

// One rule for what either Singapore section says a price counts or is paid in. A sentence states a basis when it has a
// rate phrase (per, for each, for every, for a single or individual call or token, by the call, a slash, call-based,
// apiece, thousand or million), a currency other than a bare dollar sign (a code, a name, a symbol, S$ or A$, the local
// currency), or speaks of a price, fee, cost or bill and counts units in words or digits. Wherever it stands outside
// tables and fences, in a paragraph, list, quote, heading or the lead, it is a second basis. The price holds its last
// day or its withdrawal and warns. The tool table's own lead introduces per-call fees before stating that prices are
// per 1,000 calls. Availability, explanatory prose that states no basis, other tools, pipes in prose, fenced samples
// and the Beijing Batch table stay independent, and a clean page recovers.
describe("every unit and currency statement beside the Singapore rates and tools", () => {
  const LEAD = CAPTURED.match(/^Some built-in tools[^\n]*$/m)![0];
  const INTRO = "Some built-in tools incur per-call fees in addition to model token costs.";
  const TOOL_NOTES = CAPTURED.match(/^Image Search covers[^\n]*$/m)![0];
  const FREE_TOOLS = CAPTURED.match(/^\[Function calling\][^\n]*$/m)![0];
  const GLOBAL = "Global deployment is available in Frankfurt, Hong Kong, Tokyo and US (Virginia).";
  const UNIT_LINE = CAPTURED.split("\n")[24]!;
  const BATCH = CAPTURED.match(/^\| API [^\n]*\n(?:\|[^\n]+\n)+/m)![0];
  const SEARCH_RAISED = once(CAPTURED, TOOLS, TOOLS.replace("\\$10 ", "\\$12 "));

  const CONFIRMED = asFile(check(CAPTURED, "2026-12-12"));
  /** Confirmed on the 12th, then withdrawn on the 22nd by a clear change of the Singapore Web Search fee to $12. */
  const SEARCH_WITHDRAWN = after(CONFIRMED, SEARCH_RAISED, "2026-12-22");
  const CLEAN = asFile(check(CAPTURED, "2027-01-08"));
  const meter = { meter: "web_search", currency: "USD", unit: "search", per: 1000, rates: [{ when: {}, value: 10 }] };

  /** What Max and the two plans that refer to it publish on `day`: source, date, rates, billing, reference and Web Search. */
  function quoted(stored: ProviderDocsSetCheck, day: string) {
    const { catalog } = resolve({ upstream, access, overrides, providerDocs: [file], providerDocsCheck: asFile(stored), additions: [], routes: {}, upstreamDate: "2026-12-11" });
    const at = day + "T12:00:00Z";
    const build = entryBuilder(catalog, { generated_at: at, contract_version: 3, dataset_version: "test" }, upstream);
    return providers.map((provider) => {
      const entry = build({ provider, model: catalog[provider]!.models[max]!, listing: null }).data;
      const reading = projectReading({ ...entry, offers: [], entry: true }, false);
      const quote = evaluateReading(reading, { api: "chat-completions", at, service_tier: "standard" }, at);
      const other = quote.reference?.status === "known" && quote.reference.other ? quote.reference.other : reading.price?.other;
      return [provider, entry.pricing.stamp.source, entry.pricing.stamp.date, quote.price[0], quote.price[1], quote.billing, quote.reference_ref,
        other?.find((item) => item.meter === "web_search")] as const;
    });
  }
  const as = (source: string, date: string, input: number, output: number) => providers.map((provider, i) =>
    [provider, source, date, input, output, i ? "included" : "per_use", i ? "alibaba/qwen4-max" : null, meter] as const);
  const provider = (date: string) => as("provider-docs", date, 1.5, 4.5);
  const fallback = as("models.dev", "2026-12-11", 1.413, 4.24);

  it("starts from a page whose Singapore Web Search fee is $10 per 1,000 calls, and a genuine withdrawal of it", () => {
    expect(LEAD).toBe(INTRO + " Tool fees differ by region. Prices are per 1,000 calls.");
    expect(quoted(CONFIRMED.sets[file.id]!, "2026-12-12")).toEqual(provider("2026-12-12"));
    const raised = check(SEARCH_RAISED, "2026-12-22");
    expect(raised.values[max]!.price).toMatchObject({ status: "differs" });
    expect(raised.pages["qwen-pricing"]!.differences).toEqual([expect.objectContaining({ field: expect.stringMatching(/web_search_per_1000/) })]);
    expect(quantities(SEARCH_WITHDRAWN.sets[file.id]!)).toEqual(["price"]);
    expect(quoted(SEARCH_WITHDRAWN.sets[file.id]!, "2026-12-22")).toEqual(fallback);
  });

  /**
   * The fresh check of the 30th reads no Singapore rate (naming the field it could not read) and withdraws nothing. From
   * each prior state the stored record keeps what it had: the 12th's $1.50/$4.50 from the page, or the withdrawal of the
   * 22nd (by the input or by Web Search) to models.dev's $1.413/$4.24, for Max and both plans, with Web Search at $10 per
   * 1,000. A clean page on Jan 8 then recovers $1.50/$4.50 at that date from each.
   */
  function heldFromEach(body: string, field: string): void {
    const fresh = check(body, "2026-12-30");
    const reason = "missing or ambiguous qwen4-max " + field;
    expect(fresh.values[max]!.price).toMatchObject({ status: "unreadable", confirmed: null, detail: reason });
    expect(fresh.pages["qwen-pricing"]!.unreadable).toContainEqual({ target: max + "#price", reason });
    expect(applyDocsCheck(file, max, file.models[max]!, fresh).withdrawn).toEqual([]);
    for (const [prior, status, expected] of [[CONFIRMED, "unreadable", provider("2026-12-12")], [WITHDRAWN, "differs", fallback], [SEARCH_WITHDRAWN, "differs", fallback]] as const) {
      const kept = mergeDocsCheckFile(prior, asFile(fresh), "2026-12-30").file.sets[file.id]!;
      expect(kept.values[max]!.price).toMatchObject({ status, confirmed: "2026-12-12" });
      expect(quantities(kept)).toEqual(status === "differs" ? ["price"] : []);
      expect(quoted(kept, "2026-12-30")).toEqual(expected);
      const recovered = mergeDocsCheckFile(asFile(kept), CLEAN, "2027-01-08").file.sets[file.id]!;
      expect(recovered.values[max]!.price).toMatchObject({ status: "confirmed", confirmed: "2027-01-08" });
      expect(quantities(recovered)).toEqual([]);
      expect(quoted(recovered, "2027-01-08")).toEqual(provider("2027-01-08"));
    }
  }

  /** The 30th confirms from the 12th and from both withdrawals, and a clear change beside the edit still withdraws. */
  function independent(edit: (body: string) => string, change: (body: string) => string): void {
    const fresh = check(edit(CAPTURED), "2026-12-30");
    expect(fresh.values[max]!.price).toMatchObject({ status: "confirmed", confirmed: "2026-12-30" });
    for (const prior of [CONFIRMED, WITHDRAWN, SEARCH_WITHDRAWN]) {
      const renewed = mergeDocsCheckFile(prior, asFile(fresh), "2026-12-30").file.sets[file.id]!;
      expect(quantities(renewed)).toEqual([]);
      expect(quoted(renewed, "2026-12-30")).toEqual(provider("2026-12-30"));
    }
    const changed = check(change(edit(CAPTURED)), "2026-12-30");
    expect(changed.values[max]!.price).toMatchObject({ status: "differs" });
    expect(quoted(mergeDocsCheckFile(CONFIRMED, asFile(changed), "2026-12-30").file.sets[file.id]!, "2026-12-30")).toEqual(fallback);
  }

  /** Statements of another basis for the Web Search fee: other units, counts and currencies, in ordinary wording and markup. */
  const TOOL_BASES: [string, string][] = [
    ["$10 for each call", "In Singapore Web Search is billed at \\$10 for each call."],
    ["a bare $10 for each call", "In Singapore Web Search is billed at $10 for each call."],
    ["the prices above for each call", "In Singapore the Web Search prices above are for each call."],
    ["for each individual call", "In Singapore the Web Search prices above are for each individual call."],
    ["for every call", "In Singapore Web Search costs \\$10 for every call."],
    ["for a single Web Search call", "In Singapore you pay \\$10 for a single Web Search call."],
    ["a slash", "Singapore Web Search costs \\$10/call."],
    ["a spaced slash", "Singapore Web Search costs \\$10 / call."],
    ["an amount a call", "Singapore Web Search costs \\$10 a call."],
    ["each call as the subject", "Each Web Search call in Singapore costs \\$10."],
    ["each after the amount", "Web Search calls in Singapore cost \\$10 each."],
    ["apiece", "Singapore Web Search calls are \\$10 apiece."],
    ["per call", "Singapore Web Search is billed per call."],
    ["per-call pricing", "Singapore Web Search uses per-call pricing."],
    ["by the call", "Singapore Web Search is billed by the call."],
    ["call-based fees", "Singapore Web Search has call-based fees."],
    ["for each request", "In Singapore Web Search is billed for each request."],
    ["a group of 100 calls", "In Singapore the Web Search prices above are for each group of 100 calls."],
    ["per 100 searches", "In Singapore Web Search costs \\$10 per 100 searches."],
    ["AUD", "For Singapore, the Web Search price above is in AUD."],
    ["Australian dollars", "For Singapore, the Web Search price above is in Australian dollars."],
    ["S$", "In Singapore Web Search costs S\\$10."],
    ["a bare A$", "In Singapore Web Search costs A$10."],
    ["a euro sign", "In Singapore Web Search costs €10."],
    ["the local currency", "In Singapore Web Search fees are charged in the local currency."],
    ["emphasis", "In Singapore Web Search is billed at \\$10 *for each* call."],
    ["an underscored per", "In Singapore Web Search is billed at \\$10 _per_ call."],
    ["a link", "In Singapore Web Search is billed at \\$10 [for each call](/billing)."],
    ["HTML emphasis", "In Singapore Web Search is billed at \\$10 <em>for each</em> call."],
    ["a non-breaking space", "In Singapore Web Search is billed at \\$10 for each&nbsp;call."],
    ["the introduction reworded", "Some built-in tools incur fees per call in addition to model token costs."],
    ["the introduction again", INTRO],
  ];
  /** Where in the tool section the statement stands. */
  const TOOL_PLACES: [string, (sentence: string) => (body: string) => string][] = [
    ["its own paragraph after the table", (sentence) => (body) => once(body, TOOLS, TOOLS + "\n" + sentence + "\n")],
    ["its own paragraph above the lead", (sentence) => (body) => once(body, LEAD, sentence + "\n\n" + LEAD)],
    ["the lead", (sentence) => (body) => once(body, LEAD, LEAD + " " + sentence)],
    ["the notes under the table", (sentence) => (body) => once(body, TOOL_NOTES, TOOL_NOTES + " " + sentence)],
    ["a list item at the end of the section", (sentence) => (body) => once(body, FREE_TOOLS, FREE_TOOLS + "\n\n- " + sentence)],
    ["a quote after the table", (sentence) => (body) => once(body, TOOLS, TOOLS + "\n> " + sentence + "\n")],
    ["a heading after the table", (sentence) => (body) => once(body, TOOLS, TOOLS + "\n### " + sentence.replace(/\.$/, "") + "\n")],
  ];

  it.each(TOOL_BASES.flatMap(([basis, sentence]) => TOOL_PLACES.map(([place, put]) => [basis + " in " + place, put(sentence)] as const)))(
    "holds Web Search with %s, from the 12th and from both withdrawals, and recovers", (_name, edit) => {
      heldFromEach(edit(CAPTURED), "web_search_per_1000");
    });

  /** The token analogue for the real-time rates: other units, counts and currencies beside the table. */
  const RATE_BASES: [string, string][] = [
    ["$1.50 for each token", "In Singapore input is \\$1.50 for each token."],
    ["a bare $1.50 for each token", "In Singapore input is $1.50 for each token."],
    ["the rates above for each token", "In Singapore the rates above are for each token."],
    ["for every individual token", "In Singapore input costs \\$1.5 for every individual token."],
    ["a slash", "Singapore input costs \\$1.5/token."],
    ["an amount a token", "Singapore input costs \\$1.5 a token."],
    ["each token as the subject", "Each input token in Singapore costs \\$1.5."],
    ["per token", "Singapore input is billed per token."],
    ["per-token pricing", "Singapore input uses per-token pricing."],
    ["by the token", "Singapore input is billed by the token."],
    ["token-based rates", "Singapore has token-based rates."],
    ["a group of 1,000 tokens", "In Singapore the rates above are for each group of 1,000 tokens."],
    ["AUD", "For Singapore, the rates above are in AUD."],
    ["Singapore dollars", "For Singapore, the rates above are in Singapore dollars."],
    ["S$", "In Singapore input costs S\\$1.5."],
    ["a bare A$", "In Singapore input costs A$1.5."],
    ["a pound sign", "In Singapore input costs £1.5."],
    ["the local currency", "In Singapore the rates above are charged in the local currency."],
    ["emphasis", "In Singapore input is \\$1.50 *for each* token."],
    ["HTML emphasis", "In Singapore input is \\$1.50 <em>for each</em> token."],
  ];
  const RATE_PLACES: [string, (sentence: string) => (body: string) => string][] = [
    ["its own paragraph after the table", (sentence) => (body) => once(body, RATES, RATES + "\n" + sentence + "\n")],
    ["its own paragraph above the unit line", (sentence) => (body) => once(body, UNIT_LINE, sentence + "\n\n" + UNIT_LINE)],
    ["the lead", (sentence) => (body) => once(body, UNIT_LINE, UNIT_LINE + " " + sentence)],
    ["the Global line", (sentence) => (body) => once(body, GLOBAL, GLOBAL + " " + sentence)],
    ["a list item after the Global line", (sentence) => (body) => once(body, GLOBAL, GLOBAL + "\n\n- " + sentence)],
    ["a quote after the table", (sentence) => (body) => once(body, RATES, RATES + "\n> " + sentence + "\n")],
    ["a heading after the Global line", (sentence) => (body) => once(body, GLOBAL, GLOBAL + "\n\n#### " + sentence.replace(/\.$/, ""))],
  ];

  it.each(RATE_BASES.flatMap(([basis, sentence]) => RATE_PLACES.map(([place, put]) => [basis + " in " + place, put(sentence)] as const)))(
    "holds the rates with %s, from the 12th and from both withdrawals, and recovers", (_name, edit) => {
      heldFromEach(edit(CAPTURED), "input");
    });

  // What is counted, in either number. After an amount any unit is a basis, listed or not; without one, each, every, a
  // single or an individual unit is, and so are the listed units after a, for a, by the, a count or "-based". The tool's
  // own name is not a unit: a plain mention of Web Search, even beside a fee or a dollar amount, is no basis.
  const LISTED: [string, string][] = [["call", "calls"], ["token", "tokens"], ["request", "requests"], ["query", "queries"], ["search", "searches"], ["invocation", "invocations"]];
  const UNLISTED: [string, string][] = [["lookup", "lookups"], ["use", "uses"], ["result", "results"], ["operation", "operations"], ["execution", "executions"], ["run", "runs"], ["unit", "units"], ["time", "times"]];
  const an = (noun: string) => (/^[aeiou]/.test(noun) ? "an " : "a ") + noun;
  type Form = [string, (one: string, many: string) => string];
  const PRICED: Form[] = [
    ["$10 for each", (one) => "In Singapore Web Search is billed at \\$10 for each " + one + "."],
    ["a bare $10 for every", (one) => "In Singapore Web Search is billed at $10 for every " + one + "."],
    ["$10/", (one) => "Singapore Web Search costs \\$10/" + one + "."],
    ["$10 a", (one) => "Singapore Web Search costs \\$10 " + an(one) + "."],
    ["$10 for 100", (_one, many) => "In Singapore Web Search costs \\$10 for 100 " + many + "."],
    ["each … costs $10", (one) => "In Singapore each " + one + " of Web Search costs \\$10."],
  ];
  const STATED: Form[] = [
    ["prices for each", (one) => "In Singapore the Web Search prices above are for each " + one + "."],
    ["billed for a single", (one) => "In Singapore Web Search is billed for a single " + one + "."],
  ];
  const STATED_LISTED: Form[] = [
    ["billed for a", (one) => "In Singapore Web Search is billed for " + an(one) + "."],
    ["billed by the", (one) => "In Singapore Web Search is billed by the " + one + "."],
    ["prices for every 100", (_one, many) => "In Singapore the Web Search prices above are for every 100 " + many + "."],
    ["-based fees", (one) => "Singapore Web Search has " + one + "-based fees."],
  ];
  const NOUN_PLACES = [TOOL_PLACES[0]!, TOOL_PLACES[4]!];
  const nounCases = [
    ...PRICED.flatMap(([form, say]) => [...LISTED, ...UNLISTED].map(([one, many]) => [form + " " + one, say(one, many)] as const)),
    ...STATED.flatMap(([form, say]) => [...LISTED, ...UNLISTED].map(([one, many]) => [form + " " + one, say(one, many)] as const)),
    ...STATED_LISTED.flatMap(([form, say]) => LISTED.map(([one, many]) => [form + " " + one, say(one, many)] as const)),
    ["each Web Search with an amount", "Each Web Search costs \\$10 in Singapore."],
    ["for each Web Search", "In Singapore Web Search is billed for each Web Search."],
    ["each time it is called", "In Singapore Web Search is billed each time it is called."],
  ];

  it.each(nounCases.flatMap(([name, sentence]) => NOUN_PLACES.map(([place, put]) => [name + " in " + place, put(sentence)] as const)))(
    "holds Web Search with %s, from the 12th and from both withdrawals, and recovers", (_name, edit) => {
      heldFromEach(edit(CAPTURED), "web_search_per_1000");
    });

  it.each(LISTED.flatMap(([one]) => [
    ["$1.50 for each " + one, "In Singapore input is \\$1.50 for each " + one + "."],
    ["$1.5/" + one, "Singapore input costs \\$1.5/" + one + "."],
    ["$1.5 " + an(one), "Singapore input costs \\$1.5 " + an(one) + "."],
    ["rates for each " + one, "In Singapore the rates above are for each " + one + "."],
  ]))("holds the rates with %s after the table, from the 12th and from both withdrawals, and recovers", (_name, sentence) => {
    heldFromEach(once(CAPTURED, RATES, RATES + "\n" + sentence + "\n"), "input");
  });

  it.each([
    "Web Search is billed in Singapore.",
    "The Web Search fee in Singapore is shown above.",
    "Singapore charges a fee for Web Search.",
    "There is a Web Search fee in Singapore.",
    "Web Search and Image Search fees differ in each region.",
    "See the guide for a Web Search example.",
    "Results returned by the Web Search tool count as input tokens.",
    "Web Search pricing is listed in the table above.",
    "Web Search costs are listed above for each region.",
    "Each Web Search fee is listed in the table above.",
    "Every Web Search request is logged.",
    "Web Search retries a failed search once.",
    "Web Search costs \\$10 in Singapore.",
    "A single price applies to Web Search in Singapore.",
  ])("keeps Web Search independent of the plain mention %j", (sentence) => {
    independent((body) => once(body, TOOLS, TOOLS + "\n" + sentence + "\n"), toolChange);
    independent((body) => once(body, FREE_TOOLS, FREE_TOOLS + "\n\n- " + sentence), toolChange);
  });

  it.each([
    "Every token price in the table applies in Singapore.",
    "A token limit applies to each request.",
    "Prices are the same for every model.",
  ])("keeps the rates independent of the plain mention %j", (sentence) => {
    independent((body) => once(body, GLOBAL, GLOBAL + " " + sentence), rateChange);
  });

  it("holds a changed Web Search fee beside another basis rather than withdrawing on it, and keeps a withdrawal", () => {
    heldFromEach(once(SEARCH_RAISED, TOOLS.replace("\\$10 ", "\\$12 "), TOOLS.replace("\\$10 ", "\\$12 ") + "\nIn Singapore Web Search is billed at \\$12 for each call.\n"), "web_search_per_1000");
  });

  // A clear change of the Singapore Web Search fee or output rate, whatever else the edit changed in the table.
  const toolChange = (body: string) => once(body, "| \\$10 ", "| \\$12 ");
  const rateChange = (body: string) => once(body, "| \\$4.5 ", "| \\$5.4 ");

  describe("numeric counts beside the Singapore tables", () => {
    const limit = "Web Search has a daily limit of 100 requests in Singapore.";
    const afterTable = (table: string, note: string) => (body: string) => once(body, table, table + "\n" + note + "\n");

    it.each([
      "In Singapore, 100 Web Search calls cost \\$10.",
      "In Singapore, 1 Web Search call costs \\$10.",
      "In Singapore, 100 calls to Web Search cost \\$10.",
      "In Singapore, \\$10 buys 100 Web Search calls.",
      "In Singapore, the amount shown for Web Search covers 100 calls.",
      "In Singapore, the price shown for Web Search covers 100 calls.",
      "In Singapore, the amount shown covers 100 Web Search calls.",
      "In Singapore, the fee shown covers 100 Web Search calls.",
      "In Singapore, 100 Web Search calls are covered by the displayed amount.",
      "In Singapore, the stated Web Search amount applies to 100 calls.",
      "In Singapore, the amount listed includes 100 Web Search requests.",
      "In Singapore, the fee shown covers 100 successful Web Search calls.",
      "In Singapore, the 100-call fee is \\$10.",
      "In Singapore, 100 Web Search calls cost \\$10, with a daily limit of 500 requests.",
      "Despite the rate limit of 100 requests, the Web Search rate applies to 10 calls.",
    ])("holds a conflicting tool price in %j", (note) => {
      heldFromEach(afterTable(TOOLS, note)(CAPTURED), "web_search_per_1000");
    });

    it.each([
      "In Singapore, 1,000 input tokens cost \\$1.50.",
      "In Singapore, \\$1.50 buys 1,000 input tokens.",
      "In Singapore, 1K cached input tokens cost \\$0.075.",
    ])("holds a conflicting token price in %j", (note) => {
      heldFromEach(afterTable(RATES, note)(CAPTURED), "input");
    });

    it.each([10, 12])("keeps the prior price decision with $%i in the table when the reported amount could be a charge for 100 calls", (fee) => {
      const reported = afterTable(TOOLS, "In Singapore, the amount shown in the usage report includes 100 Web Search calls.")(CAPTURED);
      const body = fee === 10 ? reported : toolChange(reported);
      heldFromEach(body, "web_search_per_1000");
      const kept = after(SEARCH_WITHDRAWN, body, "2026-12-30").sets[file.id]!;
      const prior = SEARCH_WITHDRAWN.sets[file.id]!;
      expect(kept.values[max]!.price).toEqual(prior.values[max]!.price);
      expect(kept.pages["qwen-pricing"]!.differences).toEqual(prior.pages["qwen-pricing"]!.differences);
    });

    it.each([
      limit,
      "In Singapore, the daily Web Search limit is 100 requests.",
      "In Singapore, the daily quota covers 100 Web Search calls.",
      "In Singapore, the daily quota amount covers 100 Web Search calls.",
      "In Singapore, the usage amount includes 100 Web Search calls.",
      "In Singapore, the amount of traffic shown includes 100 Web Search calls.",
      "In Singapore, the amount shown in the usage report is 100 Web Search calls.",
      "The amount shown for Web Search covers all regions.",
      "In Singapore, the Web Search rate limit amounts to 100 requests.",
      "Web Search has a rate limit of 100 requests in Singapore.",
      "In Singapore, 100 Web Search calls are allowed daily.",
    ])("keeps the tool price independent of %j", (note) => {
      independent(afterTable(TOOLS, note), toolChange);
    });

    it("keeps the token price independent of an input limit", () => {
      independent(afterTable(RATES, "The daily limit in Singapore is 1,000 input tokens."), rateChange);
    });

    it("withdraws a clear $12 beside the limit and recovers on Jan 8", () => {
      const changed = after(CONFIRMED, toolChange(afterTable(TOOLS, limit)(CAPTURED)), "2026-12-30");
      const set = changed.sets[file.id]!;
      expect(set.values[max]!.price).toMatchObject({ status: "differs", confirmed: "2026-12-12", detail: "qwen4-max web_search_per_1000: authored 10, live 12" });
      expect(quantities(set)).toEqual(["price"]);
      expect(quoted(set, "2026-12-30")).toEqual(fallback);
      const recovered = after(changed, CAPTURED, "2027-01-08").sets[file.id]!;
      expect(quantities(recovered)).toEqual([]);
      expect(quoted(recovered, "2027-01-08")).toEqual(provider("2027-01-08"));
    });
  });

  it.each([
    ["availability", (body: string) => once(body, TOOLS, TOOLS + "\nWeb Search is available in Singapore.\n")],
    ["prose on what each call returns", (body: string) => once(body, TOOLS, TOOLS + "\nEach Web Search call returns up to 10 results.\n")],
    ["prose on another tool", (body: string) => once(body, TOOL_NOTES, TOOL_NOTES + " Web Extractor returns the text of a single page.")],
    ["pipes in prose", (body: string) => once(body, TOOLS, TOOLS + "\nWeb Search | Singapore | \\$12 in prose is not a table.\n")],
    ["a fenced sample", (body: string) => once(body, TOOLS, TOOLS + "\n~~~\nIn Singapore Web Search is billed at \\$10 for each call.\n~~~\n")],
    ["another tool's fee changed", (body: string) => once(body, TOOLS, TOOLS.replace("\\$8 ", "\\$9 "))],
    ["Beijing's fee changed", (body: string) => once(body, TOOLS, TOOLS.replace("\\$0.573411 ", "\\$0.6 "))],
    ["no introduction", (body: string) => once(body, INTRO + " ", "")],
  ])("keeps Web Search independent of %s", (_name, edit) => {
    independent(edit, toolChange);
  });

  it.each([
    ["the shorter unit line", (body: string) => once(body, REAL_TIME_UNIT, "USD per million tokens.")],
    ["prose on modes", (body: string) => once(body, GLOBAL, GLOBAL + " Each request can run in thinking or non-thinking mode.")],
    ["prose on billing that states no basis", (body: string) => once(body, GLOBAL, GLOBAL + " Thinking tokens are billed at the output rate. Cache reads cost less than input.")],
    ["the Beijing Batch unit line in CNY per thousand tokens", (body: string) => once(body, BATCH_UNIT, "Prices are in CNY per thousand tokens.")],
    ["the Beijing Batch rates", (body: string) => once(body, BATCH, BATCH.replace("\\$0.707 ", "\\$0.9 "))],
    ["a fenced sample", (body: string) => once(body, GLOBAL, GLOBAL + "\n\n```\nIn Singapore input is \\$1.50 for each token.\n```")],
  ])("keeps the rates independent of %s", (_name, edit) => {
    independent(edit, rateChange);
  });
});
