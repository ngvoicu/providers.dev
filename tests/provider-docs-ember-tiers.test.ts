// Muse Ember 1.0's two price rows are one price for the whole request: the input tokens set the tier with cached
// tokens included, a request with up to 200K input tokens pays the first column, and a larger one pays the
// long-context rates on all of its tokens, never only on those past 200K. The reader requires exactly those words with
// the authored bound, so any other wording, bound or accounting is unreadable and the rate keeps its last date, even
// where the table's numbers still look right. A clear change of a rate still withdraws the price.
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
const docs = () => ProviderDocsFile.parse(parseDocsYaml(read("data/authored/provider-docs/meta.yaml")));
const providers = ["meta"];
const upstream: UpstreamCatalog = Object.fromEntries(providers.map((id) => [id, JSON.parse(read("data/upstream/providers/" + id + ".json"))]));
const overrides = providers.map((id) => OverrideFile.parse(yaml(read("data/authored/overrides/" + id + ".yaml"))));
const access = AccessRules.parse(yaml(read("data/authored/access.yaml")));
const ember = "muse-ember-1.0";
const flat = "muse-ember-1.1";

// The page as the 2026-12-17 check fetched it, byte for byte (content_sha256 of meta-prices in that check), and the
// shorter saved copy the other tests read.
const CAPTURED = read("tests/fixtures/provider-docs/captured/meta-prices.md");
const SAVED = read("tests/fixtures/provider-docs/meta/meta-prices.md");
const WHOLE = "A request with more is billed at the long-context rates in full, not only for the tokens past 200K.";
const UP_TO = 'A request with up to 200K input tokens is billed at the rates in the "Up to 200K input tokens" column.';
const INTRO = "Muse Ember 1.0 (`muse-ember-1.0`) bills requests with more than 200K input tokens at higher long-context rates.";
const CACHED = "the input tokens in your API request set the tier, cached tokens included.";
const STORED = "When a request continues a stored conversation with `previous_response_id`, its input includes that conversation. ";
const HEADER = "| Up to 200K input tokens (per 1M tokens) | Over 200K input tokens (per 1M tokens) |";
const TIERS = CAPTURED.match(/^\| Usage +\| Up to 200K[^\n]*\n(?:\|[^\n]+\n)+/m)![0];

function check(file: ProviderDocsFile, body: string, today: string): ProviderDocsSetCheck {
  const fetched: Record<string, FetchedDocPage> = {};
  for (const [id, { url }] of Object.entries(file.pages)) {
    const saved = id === "meta-prices" ? body : read("tests/fixtures/provider-docs/meta/" + id + ".md");
    fetched[id] = { ok: true, fetchUrl: url + ".md", finalUrl: url + ".md", redirected: false, httpStatus: 200, contentType: "text/markdown", format: "markdown", body: saved };
  }
  return ProviderDocsSetCheck.parse(checkTableDocsSet({ file, fetched, today }));
}

const once = (body: string, from: string, to: string): string => {
  expect(body.split(from), from).toHaveLength(2);
  return body.replace(from, to);
};

/** The check of the 17th, then a fresh check of the 27th as the stored record keeps it. */
const stored = (file: ProviderDocsFile, body: string) => mergeDocsCheckFile(
  { schema: 1, sets: { [file.id]: check(file, CAPTURED, "2026-12-17") } }, { schema: 1, sets: { [file.id]: check(file, body, "2026-12-27") } }, "2026-12-27",
).file.sets[file.id]!;

/** Ember 1.0's entry on a day from a stored check: its price stamp, and the rates a request of each size pays. */
function entryOn(file: ProviderDocsFile, setCheck: ProviderDocsSetCheck, day: string) {
  const { catalog } = resolve({ upstream, access, overrides, providerDocs: [file], providerDocsCheck: { schema: 1, sets: { [file.id]: setCheck } }, additions: [], routes: {}, upstreamDate: "2026-12-11" });
  const at = day + "T12:00:00Z";
  const entry = entryBuilder(catalog, { generated_at: at, contract_version: 3, dataset_version: "test" }, upstream)({ provider: "meta", model: catalog.meta!.models[ember]!, listing: null, listedAt: null }).data;
  const reading = projectReading({ ...entry, offers: [], entry: true }, false);
  const rates = (input_tokens: number) => evaluateReading(reading, { api: "responses", at, input_tokens }, at).price.slice(0, 3);
  return { stamp: entry.pricing.stamp, rates };
}

/** Ember 1.0's published price from a stored check: its source and date, and the rates a request of each size pays. */
function published(file: ProviderDocsFile, setCheck: ProviderDocsSetCheck) {
  const { stamp, rates } = entryOn(file, setCheck, "2026-12-27");
  return { stamp, at200000: rates(200000), at200001: rates(200001), at1000000: rates(1000000) };
}

const PRICE = { at200000: [0.1, 0.5, 0.004], at200001: [0.3, 1.5, 0.012], at1000000: [0.3, 1.5, 0.012] };

describe("Muse Ember 1.0's price for the whole request", () => {
  it("confirms the captured page as fetched and the shorter saved copy", () => {
    expect(createHash("sha256").update(CAPTURED).digest("hex")).toBe("f8369454882837242cb239c37414bf9291b68123ed88aade0514ee013ae5bcf5");
    for (const body of [CAPTURED, SAVED]) {
      const result = check(docs(), body, "2026-12-17");
      expect(result.values[ember]!.price).toMatchObject({ status: "confirmed", confirmed: "2026-12-17" });
      expect(result.values[flat]!.price).toMatchObject({ status: "confirmed", confirmed: "2026-12-17" });
      expect(result.pages["meta-prices"]).toMatchObject({ status: "confirmed", unreadable: [], differences: [] });
    }
  });

  it("bills a request of 200,000 input tokens at the first column and one of 200,001 at the long-context rates in full", () => {
    const file = docs();
    expect(file.models[ember]!.price!.rows.map(({ prompt_up_to, prompt_over }) => [prompt_up_to, prompt_over])).toEqual([[200000, undefined], [undefined, 200000]]);
    expect(published(file, stored(file, CAPTURED))).toEqual({ stamp: { source: "provider-docs", date: "2026-12-27" }, ...PRICE });
  });

  it.each([
    ["billing only the tokens past 200K", (body: string) => once(body, WHOLE, "A request with more is billed at the long-context rates only for the tokens past 200K.")],
    ["a reworded whole-request sentence", (body: string) => once(body, WHOLE, "A request with more is billed at the long-context rates.")],
    ["the whole-request sentence taken out", (body: string) => once(body, " " + WHOLE, "")],
    ["another bound in the first-column sentence", (body: string) => once(body, UP_TO, UP_TO.replace("up to 200K", "up to 300K"))],
    ["another bound in the opening sentence", (body: string) => once(body, INTRO, INTRO.replace("200K", "300K"))],
    ["another bound in both headers", (body: string) => once(body, HEADER, HEADER.replaceAll("200K", "300K"))],
    ["another bound everywhere", (body: string) => body.replaceAll("200K", "300K")],
    ["cached tokens left out of the tier", (body: string) => once(body, CACHED, CACHED.replace("included", "excluded"))],
    ["the stored-conversation sentence taken out", (body: string) => once(body, STORED, "")],
    ["a sentence after the table", (body: string) => once(body, TIERS, TIERS + "\nCached tokens past 200K are billed at the first column.\n")],
    ["a paragraph on Muse Ember 1.0 after the table", (body: string) => once(body, TIERS, TIERS + "\nMuse Ember 1.0 bills only the tokens past 200K at the long-context rates.\n")],
    ["a second sentence about Muse Ember 1.0 before the tiers", (body: string) => once(body, INTRO, INTRO + " Muse Ember 1.0 bills only the tokens past 200K at those rates.")],
    ["the long-context rates called reduced", (body: string) => once(body, INTRO, INTRO.replace("higher", "reduced"))],
    ["a second table of tiers", (body: string) => once(body, TIERS, TIERS + "\n" + TIERS)],
  ])("is unreadable with %s, and keeps its rates and last date", (_name, change) => {
    const file = docs();
    for (const page of [CAPTURED, SAVED]) {
      const result = check(file, change(page), "2026-12-27");
      expect(result.values[ember]!.price).toMatchObject({ status: "unreadable", confirmed: null });
      expect(applyDocsCheck(file, ember, file.models[ember]!, result).withdrawn).toEqual([]);
    }
    const body = change(CAPTURED);
    expect(stored(file, body).values[ember]!.price).toMatchObject({ status: "unreadable", confirmed: "2026-12-17" });
    // The rates stand with the date of the last check that read them, never the date of this one.
    expect(published(file, stored(file, body))).toEqual({ stamp: { source: "provider-docs", date: "2026-12-17" }, ...PRICE });
  });

  it("binds every tier quote of the set to the price: a quote missing from the page leaves the rates unconfirmed", () => {
    const file = docs();
    file.quotes.push({ page: "meta-prices", states: "context_tier", text: "Long-context rates apply to the whole request." });
    expect(check(file, CAPTURED, "2026-12-27").values[ember]!.price).toMatchObject({ status: "unreadable", confirmed: null });
  });

  it("leaves Muse Ember 1.1's flat price to its own rows", () => {
    const body = once(CAPTURED, WHOLE, "A request with more is billed at the long-context rates only for the tokens past 200K.");
    expect(check(docs(), body, "2026-12-27").values[flat]!.price).toMatchObject({ status: "confirmed", confirmed: "2026-12-27" });
  });

  it.each([
    ["long-context input", "| Input        | $0.10                                   | $0.30 ", "| Input        | $0.10                                   | $0.40 "],
    ["first-column output", "| Output       | $0.50 ", "| Output       | $0.60 "],
    ["long-context cached input", "| $0.012 ", "| $0.015 "],
  ])("still withdraws one clear change of the %s rate", (_name, from, to) => {
    const file = docs();
    const body = once(CAPTURED, from, to);
    const result = check(file, body, "2026-12-27");
    expect(result.values[ember]!.price).toMatchObject({ status: "differs" });
    expect(applyDocsCheck(file, ember, file.models[ember]!, result).withdrawn.map((item) => item.quantity)).toEqual(["price"]);
    // models.dev states the same two bands: the price goes back to it, with its own date.
    expect(published(file, stored(file, body))).toEqual({ stamp: { source: "models.dev", date: "2026-12-11" }, ...PRICE });
  });
});

// The token pricing notes state Muse Ember 1.0's bound once more, apart from its section, in the list item on long-context
// rates. That item, whole, must be the one paragraph or list item of the notes with words on the tiers: a changed, added,
// second or missing note leaves the rates unconfirmed and keeps an earlier withdrawal, and Muse Ember 1.1's own price is
// still read.
const BULLET = CAPTURED.match(/^- \*\*No long-context premium[^\n]*$/m)![0];
const NOTE = "Muse Ember 1.0 bills requests with more than 200K input tokens at higher rates;";
const NOTED = " " + NOTE + " see [Muse Ember pricing](https://dev.meta.ai/docs/pricing-rate-limits#muse-ember-pricing).";
const SECOND = "- **Long context**: Muse Ember 1.0 bills requests with more than 300K input tokens at higher rates.";
const RATES = [[0.1, 0.5, 0.004], [0.3, 1.5, 0.012], [0.3, 1.5, 0.012]];
const RATE_CHANGE = (body: string) => once(body, "| Input        | $0.10                                   | $0.30 ", "| Input        | $0.10                                   | $0.40 ");

/** The stored record after each check in turn: the first as it was, then each later one merged in on its day. */
function chain(file: ProviderDocsFile, steps: [string, string][]): ProviderDocsSetCheck {
  const [day, body] = steps[0]!;
  let kept = { schema: 1 as const, sets: { [file.id]: check(file, body, day) } };
  for (const [next, page] of steps.slice(1)) kept = mergeDocsCheckFile(kept, { schema: 1, sets: { [file.id]: check(file, page, next) } }, next).file;
  return kept.sets[file.id]!;
}

/** Ember 1.0's price stamp on a day, and the rates of requests of 200,000, 200,001 and 450,000 input tokens. */
function amounts(file: ProviderDocsFile, setCheck: ProviderDocsSetCheck, day: string) {
  const { stamp, rates } = entryOn(file, setCheck, day);
  return { stamp, rates: [200000, 200001, 450000].map(rates) };
}

const NOTE_CHANGES: [string, (body: string) => string][] = [
  ["another bound", (body) => once(body, NOTE, NOTE.replace("200K", "300K"))],
  ["only the tokens past the bound billed higher", (body) => once(body, NOTE, "Muse Ember 1.0 bills only tokens past 200K at higher rates;")],
  ["cached input left out of the threshold", (body) => once(body, NOTE, NOTE.replace("rates;", "rates, excluding cached input from the threshold;"))],
  ["the note taken out", (body) => once(body, NOTED, "")],
  ["the note twice", (body) => once(body, BULLET, BULLET + "\n" + BULLET)],
  ["a second note with another bound after it", (body) => once(body, BULLET, BULLET + "\n" + SECOND)],
  ["a second note with another bound before it", (body) => once(body, BULLET, SECOND + "\n" + BULLET)],
  ["an indented note billing only the tokens past the bound", (body) => once(body, BULLET, BULLET + "\n  - Muse Ember 1.0 bills only the tokens past 200K at higher rates.")],
  ["a note on the bound that names no model", (body) => once(body, BULLET, BULLET + "\n- **Long context**: Long-context rates apply only to the tokens past 200K.")],
  ["the note's model named without its version", (body) => once(body, NOTE, NOTE.replace("Muse Ember 1.0", "Muse Ember"))],
  ["cached input left out of the threshold in a sentence of its own", (body) => once(body, NOTED, NOTED + " Cached input does not count toward that threshold.")],
  ["only the tokens past the bound billed higher in a sentence of its own", (body) => once(body, NOTED, NOTED + " Only the tokens past it are billed at the higher rates.")],
  ["Muse Ember without its version in the list of models with no premium", (body) => once(body, "and Muse Ember 1.1**", "and Muse Ember**")],
  ["another model taken out of the list with no premium", (body) => once(body, "on Muse Wonder, Muse Spark,", "on Muse Spark,")],
  ["a second note with the bound in full", (body) => once(body, BULLET, BULLET + "\n- **Long context**: requests over 300,000 input tokens pay long-context rates.")],
  ["a second note with the bound in lower case", (body) => once(body, BULLET, BULLET + "\n- **Long context**: only the tokens past 300k are billed more.")],
  ["a second note on cached input and the threshold", (body) => once(body, BULLET, BULLET + "\n- **Cached input and tiers**: cached input does not count toward the threshold.")],
  ["a paragraph after the notes on the higher rates", (body) => once(body, BULLET + "\n", BULLET + "\n\nCached input never moves a request to the higher rates.\n\n")],
];

describe("Muse Ember 1.0's bound in the token pricing notes", () => {
  it.each(NOTE_CHANGES)("is unreadable with %s, keeps its rates and last date, and still reads Muse Ember 1.1", (_name, change) => {
    const file = docs();
    for (const page of [CAPTURED, SAVED]) {
      const result = check(file, change(page), "2026-12-27");
      expect(result.values[ember]!.price).toMatchObject({ status: "unreadable", confirmed: null, detail: "missing or ambiguous muse-ember-1.0 price bands" });
      expect(result.values[flat]!.price).toMatchObject({ status: "confirmed", confirmed: "2026-12-27" });
      expect(applyDocsCheck(file, ember, file.models[ember]!, result).withdrawn).toEqual([]);
    }
    const steps: [string, string][] = [["2026-12-17", CAPTURED], ["2026-12-30", change(CAPTURED)]];
    const held = chain(file, steps);
    expect(held.values[ember]!.price).toMatchObject({ status: "unreadable", confirmed: "2026-12-17" });
    expect(amounts(file, held, "2026-12-30")).toEqual({ stamp: { source: "provider-docs", date: "2026-12-17" }, rates: RATES });
    // The clean page confirms the rates again on the day it is read.
    expect(amounts(file, chain(file, [...steps, ["2027-01-08", CAPTURED]]), "2027-01-08")).toEqual({ stamp: { source: "provider-docs", date: "2027-01-08" }, rates: RATES });
  });

  it.each(NOTE_CHANGES)("keeps an earlier withdrawal with %s until a clean page confirms the rates", (_name, change) => {
    const file = docs();
    const steps: [string, string][] = [["2026-12-17", CAPTURED], ["2026-12-27", RATE_CHANGE(CAPTURED)], ["2026-12-30", change(CAPTURED)]];
    const kept = chain(file, steps);
    expect(kept.values[ember]!.price).toMatchObject({ status: "differs", confirmed: "2026-12-17" });
    expect(applyDocsCheck(file, ember, file.models[ember]!, kept).withdrawn.map((item) => item.quantity)).toEqual(["price"]);
    // models.dev states the same two bands, with its own date.
    expect(amounts(file, kept, "2026-12-30")).toEqual({ stamp: { source: "models.dev", date: "2026-12-11" }, rates: RATES });
    const recovered = chain(file, [...steps, ["2027-01-08", CAPTURED]]);
    expect(applyDocsCheck(file, ember, file.models[ember]!, recovered).withdrawn).toEqual([]);
    expect(amounts(file, recovered, "2027-01-08")).toEqual({ stamp: { source: "provider-docs", date: "2027-01-08" }, rates: RATES });
  });

  it.each([
    ["the cached-input note", (body: string) => once(body, "you pay the cached-input rate for those tokens.", "you pay the cached-input rate for those tokens, at a lower price.")],
    ["the web search note", (body: string) => once(body, "in addition to the request's token cost.", "on top of the request's token cost.")],
    ["the list marker of the note", (body: string) => once(body, BULLET, BULLET.replace(/^- /, "* "))],
  ])("confirms the rates again with a change to %s that says nothing on the tiers", (_name, change) => {
    const result = check(docs(), change(CAPTURED), "2026-12-27");
    expect(result.values[ember]!.price).toMatchObject({ status: "confirmed", confirmed: "2026-12-27" });
    expect(result.values[flat]!.price).toMatchObject({ status: "confirmed", confirmed: "2026-12-27" });
  });

  it("still withdraws one clear change of a rate with the note as it stands, on the captured page and the saved copy", () => {
    const file = docs();
    for (const page of [CAPTURED, SAVED]) {
      const result = check(file, RATE_CHANGE(page), "2026-12-27");
      expect(result.values[ember]!.price).toMatchObject({ status: "differs" });
      expect(applyDocsCheck(file, ember, file.models[ember]!, result).withdrawn.map((item) => item.quantity)).toEqual(["price"]);
    }
  });
});

// Markdown keeps a wrapped or lazy line, and a paragraph, nested item or heading indented into a list item, in that
// item: the note is read whole, however its words go on, and a heading in it never ends the notes. A statement on the
// tiers elsewhere in the notes is either added to another note, which the reader knows by its opening words and number
// of sentences, or a block of its own, which it does not know. Either way the rates stay unconfirmed, on both sides of a
// blank line.
const STATEMENTS: [string, string][] = [
  ["another cutoff", "The cutoff for these charges is now 300,000 instead of 200,000."],
  ["only the tokens past the bound billed higher", "Only the tokens past that limit incur the extra charge."],
  ["cached tokens left out of the bound", "Cached tokens do not count towards this limit."],
  ["the note's bound again as 300K", NOTED.trim().replace("200K", "300K")],
];
const JOINS: [string, string][] = [
  ["on the same line", " "],
  ["on a wrapped line", "\n  "],
  ["on a lazy line", "\n"],
  ["in a paragraph after a blank line", "\n\n  "],
  ["in a paragraph indented four spaces", "\n\n    "],
  ["in a paragraph indented by a tab", "\n\n\t"],
  ["after a line of spaces", "\n   \n  "],
  ["after two blank lines", "\n\n\n  "],
  ["in a nested item after a blank line", "\n\n  - "],
  ["in a paragraph of its own", "\n\n"],
  ["in an item of its own", "\n- "],
  // A heading indented into the item is in it, at any level: the note's item holds the heading and what follows it.
  ["under a subheading indented into the item", "\n\n  ### Long-context rates\n\n  "],
  ["under a subheading indented into the item with no blank line", "\n  ### Long-context rates\n  "],
  ["under a subheading indented three spaces", "\n\n   ### Long-context rates\n\n   "],
  ["under a second-level heading indented into the item", "\n\n  ## Long-context rates\n\n  "],
  ["under a first-level heading indented into the item", "\n\n  # Long-context rates\n\n  "],
  ["under a fourth-level heading indented into the item", "\n\n  #### Long-context rates\n\n  "],
  ["as a subheading indented into the item", "\n\n  ### "],
];
const CONTINUED = STATEMENTS.flatMap(([what, statement]) =>
  JOINS.map(([where, join]): [string, (body: string) => string] => [what + " " + where, (body) => once(body, BULLET, BULLET + join + statement)]));

/** The held and the kept withdrawal of Muse Ember 1.0's rates with each change, on the pages that have its words. */
function unreadableWith(cases: [string, (body: string) => string][], pages: string[]): void {
  it.each(cases)("is unreadable with %s, keeps its rates and last date, and still reads Muse Ember 1.1", (_name, change) => {
    const file = docs();
    for (const page of pages) {
      const result = check(file, change(page), "2026-12-27");
      expect(result.values[ember]!.price).toMatchObject({ status: "unreadable", confirmed: null, detail: "missing or ambiguous muse-ember-1.0 price bands" });
      expect(result.values[flat]!.price).toMatchObject({ status: "confirmed", confirmed: "2026-12-27" });
      expect(applyDocsCheck(file, ember, file.models[ember]!, result).withdrawn).toEqual([]);
    }
    const steps: [string, string][] = [["2026-12-17", CAPTURED], ["2026-12-30", change(CAPTURED)]];
    const held = chain(file, steps);
    expect(held.values[ember]!.price).toMatchObject({ status: "unreadable", confirmed: "2026-12-17" });
    expect(held.values[flat]!.price).toMatchObject({ status: "confirmed", confirmed: "2026-12-30" });
    expect(amounts(file, held, "2026-12-30")).toEqual({ stamp: { source: "provider-docs", date: "2026-12-17" }, rates: RATES });
    expect(amounts(file, chain(file, [...steps, ["2027-01-08", CAPTURED]]), "2027-01-08")).toEqual({ stamp: { source: "provider-docs", date: "2027-01-08" }, rates: RATES });
  });

  it.each(cases)("keeps an earlier withdrawal with %s until a clean page confirms the rates", (_name, change) => {
    const file = docs();
    const steps: [string, string][] = [["2026-12-17", CAPTURED], ["2026-12-27", RATE_CHANGE(CAPTURED)], ["2026-12-30", change(CAPTURED)]];
    const kept = chain(file, steps);
    expect(kept.values[ember]!.price).toMatchObject({ status: "differs", confirmed: "2026-12-17" });
    expect(applyDocsCheck(file, ember, file.models[ember]!, kept).withdrawn.map((item) => item.quantity)).toEqual(["price"]);
    expect(amounts(file, kept, "2026-12-30")).toEqual({ stamp: { source: "models.dev", date: "2026-12-11" }, rates: RATES });
    const recovered = chain(file, [...steps, ["2027-01-08", CAPTURED]]);
    expect(applyDocsCheck(file, ember, file.models[ember]!, recovered).withdrawn).toEqual([]);
    expect(amounts(file, recovered, "2027-01-08")).toEqual({ stamp: { source: "provider-docs", date: "2027-01-08" }, rates: RATES });
  });
}

describe("Muse Ember 1.0's note read whole, however it goes on", () => {
  unreadableWith(CONTINUED, [CAPTURED, SAVED]);

  it.each(STATEMENTS)("gives one result with %s on either side of a blank line", (_name, statement) => {
    const file = docs();
    const results = JOINS.map(([, join]) => {
      const body = once(CAPTURED, BULLET, BULLET + join + statement);
      const fresh = check(file, body, "2026-12-30");
      return {
        fresh: fresh.values[ember],
        // Every field of the page's check but the hash of its body.
        page: { ...fresh.pages["meta-prices"], content_sha256: undefined },
        held: chain(file, [["2026-12-17", CAPTURED], ["2026-12-30", body]]).values[ember],
        kept: chain(file, [["2026-12-17", CAPTURED], ["2026-12-27", RATE_CHANGE(CAPTURED)], ["2026-12-30", body]]).values[ember],
      };
    });
    expect(results[0]!.fresh!.price).toMatchObject({ status: "unreadable" });
    for (const result of results) expect(result).toEqual(results[0]);
  });
});

// The notes beside it: a new item, whether it names Muse Ember or no model at all, and a sentence or paragraph added to
// another note leave the rates unconfirmed. The cached-input note, the opening line and the Muse Image note are only on
// the captured page.
const ADJACENT: [string, (body: string) => string][] = [
  ["an item on cached tokens and the bound that names Muse Ember", (body) => once(body, BULLET, BULLET + "\n- For Muse Ember, cached tokens never count towards the 200,000-token boundary.")],
  ["an item that bills only the tokens past the bound and names no model", (body) => once(body, BULLET, BULLET + "\n- Only the tokens beyond the 200,000-token limit are billed at the premium price.")],
  ["an item on another spelling of the version", (body) => once(body, BULLET, BULLET + "\n- Muse Ember v1.0 charges a premium only for tokens beyond the 300,000-token mark.")],
  ["an item above the note with no word on the tiers", (body) => once(body, BULLET, "- **Long requests**: the premium applies only past the limit.\n" + BULLET)],
  ["a sentence added to the web search note", (body) => once(body, "Muse Spark, and Muse Ember.", "Muse Spark, and Muse Ember. Search queries never move a request to the other column.")],
  ["a paragraph added to the web search note after a blank line", (body) => once(body, "Muse Spark, and Muse Ember.", "Muse Spark, and Muse Ember.\n\n  Its tokens are left out when the column is chosen.")],
  ["a statement under a subheading of the notes", (body) => once(body, "Muse Spark, and Muse Ember.", "Muse Spark, and Muse Ember.\n\n#### Long requests\n\nCached tokens do not count towards this limit.\n")],
];
const CACHED_NOTE = CAPTURED.match(/^- \*\*Cached input costs less[^\n]*$/m)![0];
const CAPTURED_ADJACENT: [string, (body: string) => string][] = [
  ["a sentence on the price column added to the cached-input note", (body) => once(body, "were served from cache.", "were served from cache. Exclude these tokens when choosing the price column for Muse Ember.")],
  ["that sentence without the model's name", (body) => once(body, "were served from cache.", "were served from cache. Exclude these tokens when choosing the price column.")],
  ["a paragraph on the column in the cached-input note after a blank line", (body) => once(body, "were served from cache.", "were served from cache.\n\n  Cached tokens are excluded when choosing which column applies.")],
  ["the cached-input note's sentence rewritten with the bound", (body) => once(body, "Check `cached_tokens` in the response to see how many were served from cache.", "Cached tokens never count towards the 200K threshold.")],
  ["a sentence added to the opening line", (body) => once(body, "These apply to the reasoning models above.", "These apply to the reasoning models above. Cached input is left out when a request's column is chosen.")],
  ["a sentence added to the Muse Image note", (body) => once(body, "> **NOTE: Muse Image 1 search is included**\n>\n", "> **NOTE: Muse Image 1 search is included**\n>\n> Cached input is left out when a request's column is chosen.\n")],
  ["the Muse Image note renamed to an unrecognized heading", (body) => once(body, "> **NOTE: Muse Image 1 search is included**", "> **NOTE: Muse Image search is included**")],
  ["a sentence added to the code execution note", (body) => once(body, "bills its tokens at the model's rates.", "bills its tokens at the model's rates. Tool tokens never move a request to the other column.")],
  // The cached-input note in place: a clause that leaves cached tokens out of the choice of column, however it is joined.
  ["the cached-input note's second sentence leaving cached tokens out of the column", (body) => once(body, "Check `cached_tokens` in the response to see how many were served from cache.", "Check `cached_tokens` in the response; these tokens are not counted when choosing the column.")],
  ["a clause after a semicolon in the cached-input note", (body) => once(body, "were served from cache.", "were served from cache; exclude these tokens when choosing the price column for Muse Ember.")],
  ["a parenthesis in the cached-input note", (body) => once(body, "were served from cache.", "were served from cache (these never count when choosing the price column).")],
  ["the cached-input note's first sentence leaving cached tokens out of the column", (body) => once(body, "you pay the cached-input rate for those tokens.", "you pay the cached-input rate for those tokens, and they are left out when choosing the price column.")],
  ["the cached-input note twice", (body) => once(body, BULLET, CACHED_NOTE + "\n" + BULLET)],
];
const CONTROLS: [string, (body: string) => string][] = [
  ["the note's list marker as a plus", (body) => once(body, BULLET, BULLET.replace(/^- /, "+ "))],
  ["the note's list marker as a number", (body) => once(body, BULLET, BULLET.replace(/^- /, "1. "))],
  ["the note wrapped onto an indented line", (body) => once(body, "almost full. Muse Ember 1.0", "almost full.\n  Muse Ember 1.0")],
  ["the note wrapped onto a lazy line", (body) => once(body, "almost full. Muse Ember 1.0", "almost full.\nMuse Ember 1.0")],
  ["blank lines around the note", (body) => once(body, BULLET, "\n" + BULLET + "\n")],
  ["the notes indented by one space", (body) => body.replace(/^- \*\*/gm, " - **")],
];
const CAPTURED_CONTROLS: [string, (body: string) => string][] = [
  ["the cached-input note's second sentence reworded in place", (body) => once(body, "Check `cached_tokens`", "Use `cached_tokens`")],
  ["the cached-input note taken out", (body) => once(body, CAPTURED.match(/^- \*\*Cached input costs less[^\n]*\n/m)![0], "")],
  ["the note moved to the top of the list", (body) => once(once(body, BULLET + "\n", ""), "- **Cached input costs less", BULLET + "\n- **Cached input costs less")],
  ["the cached-input note's first sentence at a lower price", (body) => once(body, "you pay the cached-input rate for those tokens.", "you pay the cached-input rate for those tokens, at a lower price.")],
  ["the cached-input note at a lower price and with Use", (body) => once(once(body, "you pay the cached-input rate for those tokens.", "you pay the cached-input rate for those tokens, at a lower price."), "Check `cached_tokens`", "Use `cached_tokens`")],
];

describe("Muse Ember 1.0's rates beside the other token pricing notes", () => {
  unreadableWith(ADJACENT, [CAPTURED, SAVED]);
  unreadableWith(CAPTURED_ADJACENT, [CAPTURED]);

  it.each([...CONTROLS.map(([name, change]) => [name, change, [CAPTURED, SAVED]] as const), ...CAPTURED_CONTROLS.map(([name, change]) => [name, change, [CAPTURED]] as const)])(
    "confirms the rates and lifts an earlier withdrawal with %s",
    (_name, change, pages) => {
      const file = docs();
      for (const page of pages) {
        expect(change(page)).not.toBe(page);
        const result = check(file, change(page), "2026-12-27");
        expect(result.values[ember]!.price).toMatchObject({ status: "confirmed", confirmed: "2026-12-27" });
        expect(result.values[flat]!.price).toMatchObject({ status: "confirmed", confirmed: "2026-12-27" });
      }
      const recovered = chain(file, [["2026-12-17", CAPTURED], ["2026-12-27", RATE_CHANGE(CAPTURED)], ["2026-12-30", change(CAPTURED)]]);
      expect(recovered.values[ember]!.price).toMatchObject({ status: "confirmed", confirmed: "2026-12-30" });
      expect(applyDocsCheck(file, ember, file.models[ember]!, recovered).withdrawn).toEqual([]);
      expect(amounts(file, recovered, "2026-12-30")).toEqual({ stamp: { source: "provider-docs", date: "2026-12-30" }, rates: RATES });
    },
  );
});

// The notes end at a heading of their level or above outside the list, and only there: where the heading stands
// decides, never its words or level. Indented to the content of the note's list item (after its marker and spaces), a
// heading and what follows it are in that item, so the note is no longer whole and the rates stay unconfirmed. The same
// heading indented less, or after the list, opens a section of its own, and the notes before it are read as before.
const SUBHEADING = "### Long-context rates";
const ASIDE = "See the tables above for each model's rates.";
const EXCLUDED = "Cached tokens do not count towards this limit.";
/** The note's list markers, and where each puts the content of its item. */
const MARKERS: [name: string, marker: string, content: number][] = [
  ["a dash", "- ", 2],
  ["an asterisk", "* ", 2],
  ["a plus", "+ ", 2],
  ["a number and a period", "1. ", 3],
  ["a number and a parenthesis", "1) ", 3],
  ["a dash with the notes indented one space", " - ", 3],
];
/** The note with `marker`, then the subheading and `text` indented `indent` spaces after a blank line. */
const underNote = (marker: string, indent: number, text: string) => (body: string): string => {
  const pad = " ".repeat(indent);
  const notes = marker === " - " ? body.replace(/^- \*\*/gm, " - **") : body;
  return once(notes, marker === " - " ? " " + BULLET : BULLET, marker + BULLET.slice(2) + "\n\n" + pad + SUBHEADING + "\n\n" + pad + text);
};
const LINK_END = "[Muse Ember pricing](https://dev.meta.ai/docs/pricing-rate-limits#muse-ember-pricing).\n";
const SEARCH_END = "Muse Spark, and Muse Ember.\n";
/** The note wrapped onto a second line (`wrap`), then the subheading and `text` indented into its item. */
const wrapped = (wrap: string, text: string) => (body: string): string =>
  once(once(body, "almost full. Muse Ember 1.0", "almost full." + wrap + "Muse Ember 1.0"), LINK_END, LINK_END.slice(0, -1) + "\n\n  " + SUBHEADING + "\n\n  " + text + "\n");

const NESTED: [string, (body: string) => string][] = [
  ...MARKERS.flatMap(([name, marker, content]): [string, (body: string) => string][] => [
    ["an aside under a subheading indented into the note's item marked by " + name, underNote(marker, content, ASIDE)],
    ["cached tokens left out under a subheading indented into the note's item marked by " + name, underNote(marker, content, EXCLUDED)],
  ]),
  ["cached tokens left out under a subheading after the note wrapped onto an indented line", wrapped("\n  ", EXCLUDED)],
  ["cached tokens left out under a subheading after the note wrapped onto a lazy line", wrapped("\n", EXCLUDED)],
  ["another bound under a subheading indented into the web search note", (body) => once(body, SEARCH_END, SEARCH_END + "\n  " + SUBHEADING + "\n\n  " + NOTED.trim().replace("200K", "300K") + "\n")],
];
const CAPTURED_NESTED: [string, (body: string) => string][] = [
  ["cached tokens left out under a subheading indented into the cached-input note", (body) => once(body, "were served from cache.\n", "were served from cache.\n\n  " + SUBHEADING + "\n\n  " + EXCLUDED + "\n")],
];
const SECTIONS: [string, (body: string) => string][] = [
  ...MARKERS.map(([name, marker, content]): [string, (body: string) => string] =>
    ["the subheading and an aside indented one space less than the content of the note's item marked by " + name, underNote(marker, content - 1, ASIDE)]),
  ["the subheading and an aside after the list", (body) => once(body, SEARCH_END, SEARCH_END + "\n" + SUBHEADING + "\n\n" + ASIDE + "\n")],
];
const CAPTURED_SECTIONS: [string, (body: string) => string][] = [0, 1, 2, 3].map((indent) => {
  const pad = " ".repeat(indent);
  return ["the subheading and an aside indented " + indent + " spaces after the notes", (body) => once(body, "\n### Muse Image\n", "\n" + pad + SUBHEADING + "\n\n" + pad + ASIDE + "\n\n### Muse Image\n")];
});

describe("Muse Ember 1.0's token pricing notes, to a heading outside the list", () => {
  unreadableWith(NESTED, [CAPTURED, SAVED]);
  unreadableWith(CAPTURED_NESTED, [CAPTURED]);

  it.each([...NESTED, ...CAPTURED_NESTED])("still withdraws one clear change of a rate with %s", (_name, change) => {
    const file = docs();
    const body = RATE_CHANGE(change(CAPTURED));
    const result = check(file, body, "2026-12-27");
    expect(result.values[ember]!.price).toMatchObject({ status: "differs" });
    expect(applyDocsCheck(file, ember, file.models[ember]!, result).withdrawn.map((item) => item.quantity)).toEqual(["price"]);
    expect(amounts(file, chain(file, [["2026-12-17", CAPTURED], ["2026-12-27", body]]), "2026-12-27")).toEqual({ stamp: { source: "models.dev", date: "2026-12-11" }, rates: RATES });
  });

  it.each([...SECTIONS.map(([name, change]) => [name, change, [CAPTURED, SAVED]] as const), ...CAPTURED_SECTIONS.map(([name, change]) => [name, change, [CAPTURED]] as const)])(
    "confirms the rates, lifts an earlier withdrawal and still withdraws a clear change with %s",
    (_name, change, pages) => {
      const file = docs();
      for (const page of pages) {
        const result = check(file, change(page), "2026-12-27");
        expect(result.values[ember]!.price).toMatchObject({ status: "confirmed", confirmed: "2026-12-27" });
        expect(result.values[flat]!.price).toMatchObject({ status: "confirmed", confirmed: "2026-12-27" });
        expect(check(file, RATE_CHANGE(change(page)), "2026-12-27").values[ember]!.price).toMatchObject({ status: "differs" });
      }
      const steps: [string, string][] = [["2026-12-17", CAPTURED], ["2026-12-27", RATE_CHANGE(CAPTURED)], ["2026-12-30", change(CAPTURED)]];
      const recovered = chain(file, steps);
      expect(recovered.values[ember]!.price).toMatchObject({ status: "confirmed", confirmed: "2026-12-30" });
      expect(applyDocsCheck(file, ember, file.models[ember]!, recovered).withdrawn).toEqual([]);
      expect(amounts(file, recovered, "2026-12-30")).toEqual({ stamp: { source: "provider-docs", date: "2026-12-30" }, rates: RATES });
      expect(amounts(file, chain(file, [...steps.slice(0, 2), ["2026-12-30", RATE_CHANGE(change(CAPTURED))]]), "2026-12-30"))
        .toEqual({ stamp: { source: "models.dev", date: "2026-12-11" }, rates: RATES });
    },
  );

  it("reads nothing of either model with the subheading at the left margin between two notes, where the web search note leaves the notes", () => {
    const file = docs();
    const change = (body: string) => once(body, BULLET, BULLET + "\n\n" + SUBHEADING + "\n\n" + ASIDE);
    for (const page of [CAPTURED, SAVED]) {
      const result = check(file, change(page), "2026-12-27");
      expect(result.values[ember]!.price).toMatchObject({ status: "unreadable", confirmed: null });
      expect(result.values[flat]!.price).toMatchObject({ status: "unreadable", confirmed: null });
    }
    const kept = chain(file, [["2026-12-17", CAPTURED], ["2026-12-27", RATE_CHANGE(CAPTURED)], ["2026-12-30", change(CAPTURED)]]);
    expect(kept.values[ember]!.price).toMatchObject({ status: "differs", confirmed: "2026-12-17" });
    expect(amounts(file, kept, "2026-12-30")).toEqual({ stamp: { source: "models.dev", date: "2026-12-11" }, rates: RATES });
  });
});
