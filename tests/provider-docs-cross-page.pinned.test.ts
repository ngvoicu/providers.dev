import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as yaml } from "yaml";
import {
  applyDocsCheck, authoredPageSha256, docsDates, mergeDocsCheckFile, parseDocsYaml, ProviderDocsFile, ProviderDocsSetCheck,
} from "../src/core/provider-docs.ts";
import { checkGoogleDocsSet } from "../src/core/provider-docs/google.ts";
import { checkTableDocsSet } from "../src/core/provider-docs/model-tables.ts";
import type { FetchedDocPage } from "../src/core/provider-docs/page-text.ts";
import { resolve } from "../src/core/resolve.ts";
import { AccessRules, OverrideFile, type UpstreamCatalog } from "../src/core/schema.ts";
import { entryBuilder } from "../src/core/v3/entries.ts";
import { projectReading } from "../src/core/v3/projection.ts";
import { evaluateReading } from "../src/core/v3/readings.ts";
import { ROOT } from "./helpers.ts";

const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const docs = (provider: string) => ProviderDocsFile.parse(parseDocsYaml(read("data/authored/provider-docs/" + provider + ".yaml")));
const snapshot = (set: ProviderDocsSetCheck) => ({ schema: 1 as const, sets: { [set.id]: set } });
type Edit = ((body: string) => string) | "503" | "omit";

function check(file: ProviderDocsFile, today: string, edits: Record<string, Edit> = {}, previous?: ProviderDocsSetCheck) {
  const fetched: Record<string, FetchedDocPage> = {};
  for (const [id, page] of Object.entries(file.pages)) {
    const edit = edits[id];
    if (edit === "omit") continue;
    const url = page.url + ".md";
    const source = { fetchUrl: url, finalUrl: url, redirected: false };
    if (edit === "503") {
      fetched[id] = { ...source, ok: false, httpStatus: 503, contentType: null, error: "offline" };
      continue;
    }
    const saved = read("tests/fixtures/provider-docs/" + file.providers[0] + "/" + id + ".md");
    const body = edit ? edit(saved) : saved;
    if (edit) expect(body, id).not.toBe(saved);
    fetched[id] = { ...source, ok: true, httpStatus: 200, contentType: "text/markdown", format: "markdown", body };
  }
  const reader = file.id === "google-docs" ? checkGoogleDocsSet : checkTableDocsSet;
  const fresh = ProviderDocsSetCheck.parse(reader({ file, fetched, today }));
  if (!previous) return fresh;
  return mergeDocsCheckFile(snapshot(previous), snapshot(fresh), today).file.sets[file.id]!;
}

describe.each([
  ["zai", "zai-54", "zai-api"],
  ["zhipuai", "zhipu-models", "zhipu-api"],
])("%s model and API limits", (provider, primary, api) => {
  const file = docs(provider);
  const id = "glm-5.4";
  const record = file.models[id]!;
  const context = (body: string) => body.replace("1M", "2M");
  const maximum = (body: string) => body.replace("maximum: 131072", "maximum: 65536");
  const dropped = (set: ProviderDocsSetCheck) => applyDocsCheck(file, id, record, set).withdrawn.map((item) => item.quantity);

  it.each([false, true])("keeps both contradictions when the earlier page fails (API first = %s)", (apiFirst) => {
    const baseline = check(file, "2026-12-13");
    const first = check(file, "2026-12-14", apiFirst ? { [api]: maximum } : { [primary]: context }, baseline);
    expect(dropped(first)).toEqual([apiFirst ? "max_output" : "input_window"]);
    const second = check(file, "2026-12-23", apiFirst ? { [primary]: context, [api]: "503" } : { [primary]: "503", [api]: maximum }, first);
    expect(dropped(second)).toEqual(["input_window", "max_output"]);
    expect(second.values[id]).toMatchObject({
      // When the API changes first, the unchanged primary is still inside the seven-day confirmation interval.
      input_window: { status: "differs", confirmed: "2026-12-13", detail: expect.stringContaining("2000000") },
      max_output: { status: "differs", confirmed: apiFirst ? "2026-12-13" : "2026-12-14", detail: expect.stringContaining("65536") },
    });
    expect(applyDocsCheck(file, id, record, second).record.limits).toBeUndefined();
    const offline = check(file, "2026-12-24", { [primary]: "503", [api]: "503" }, second);
    expect(offline.values[id]).toEqual(second.values[id]);
    const partial = check(file, "2026-12-25", { [api]: "503" }, offline);
    expect(dropped(partial)).toEqual(["max_output"]);
    expect(partial.values[id]!.max_output).toEqual(second.values[id]!.max_output);
    const recovered = check(file, "2027-01-03", {}, partial);
    expect(dropped(recovered)).toEqual([]);
    expect(recovered.values[id]).toMatchObject({
      input_window: { status: "confirmed", confirmed: "2027-01-03" }, max_output: { status: "confirmed", confirmed: "2027-01-03" },
    });
  });

  it("uses the Markdown body after native metadata or an equivalent encoded URL", () => {
    const url = decodeURI(file.pages[api]!.url);
    for (const header of ["agent:\n  method: GET", "url: " + url + ".md#request", "url: " + file.pages[api]!.url.toLowerCase()]) {
      const confirmed = check(file, "2026-12-23", { [api]: (body) => "---\n" + header + "\n---\n" + body });
      expect(confirmed.values[id]!.max_output!.status).toBe("confirmed");
    }
    const other = check(file, "2026-12-23", { [api]: (body) => "---\nurl: " + url + "-other\n---\n" + maximum(body) });
    expect(other.values[id]!.max_output!.status).toBe("unreadable");
    expect(dropped(other)).toEqual([]);
  });
});

describe("Gemini non-Batch cache write schedules", () => {
  const file = docs("google");
  const scheduled = ["gemini-4-carbon", "gemini-4-neon", "gemini-4-hydrogen", "gemini-helium"];
  const unrelated = ["gemini-decision-1", "gemini-decision-2", "gemini-transcribe-1", "gemini-transcribe-live-1"];
  const baseline = check(file, "2027-01-01");
  const drift = (body: string) => body.replace("cost 1.25x", "cost 1.50x");
  const changed = check(file, "2027-01-02", { pricing: drift }, baseline);
  const exemption = "* Batch API: Batch jobs are not part of this change and continue to use free implicit caching with no " +
    "cache-write charges for now. Batch API support for the updated caching model will follow in a future update.\n";
  const later = "will follow in a future update.";
  const after = (text: string) => (body: string) => body.replace(later, later + text);
  const next = "## Prompt-prefix engineering";
  const without = (body: string) => {
    expect(body).toContain(exemption);
    return body.replace(exemption, "");
  };
  // Edit only the Gemini 4 caching changes section.
  const inChanges = (edit: (section: string) => string) => (body: string) => {
    const start = body.indexOf("## Upcoming Gemini 4"), end = body.indexOf(next);
    return body.slice(0, start) + edit(body.slice(start, end)) + body.slice(end);
  };
  // The paid write rule, the section's opening date, and the warning callout above the first section restating the schedule.
  const rule = "Tokens written to the cache are billed at 1.25x your service tier's base input rate. You can turn off cache writes on any request.";
  const intro = "Starting January 12, 2027, prompt caching behavior and pricing will update for all Gemini 4 models on the Gemini API.";
  const warning = "Starting January 12, 2027, cache writes on all Gemini 4 models cost 1.25x your service tier's base input rate.";
  const replaced = (from: string, edit: (text: string) => string) => (body: string) => {
    expect(body).toContain(from);
    return body.replace(from, edit(from));
  };
  const paid = (edit: (text: string) => string) => replaced("* Paid cache writes: " + rule, edit);
  const opening = "> **Warning:**\n>\n> ";
  const callout = (edit: (text: string) => string) => replaced(opening + warning, () => opening + edit(warning));
  // The end of the warning callout, and the note callout after it.
  const note = "\n\n> **Note:**\n>\n> All Gemini 4 models";
  const ending = "pricing-changes)." + note;

  it.each<[string, Edit]>([
    ["reversed", (body) => body.replace("Batch jobs are not part", "Batch jobs are part")],
    ["missing", (body) => body.replace(/^\* Batch API: .*$/m, "")],
    ["contradicted by a second Batch statement", (body) => body.replace("* Batch API:", "* Batch API: Batch jobs are part of this change.\n* Batch API:")],
    ["contradicted by an indented Batch bullet before it", (body) => body.replace("* Batch API:", " * Batch API: Batch jobs are part of this change.\n* Batch API:")],
    ["contradicted by a dash Batch bullet after it", after("\n- Batch API: Batch jobs pay cache writes from January 12, 2027.")],
    ["followed by a paid Batch start in its second sentence", (body) => body.replace("Batch API support for the updated caching model will follow in a future update.",
      "Starting January 12, 2027, Batch jobs pay the same 1.25x cache-write rate as synchronous requests.")],
    ["missing its second sentence", (body) => body.replace(" Batch API support for the updated caching model will follow in a future update.", "")],
    ["continued by a contradicting line", after("\nThese jobs pay the 1.25x write rate starting January 12, 2027.")],
    ["continued by a nested contradicting bullet", after("\n  * These jobs pay the 1.25x write rate starting January 12, 2027.")],
    ["continued by a deeper nested contradicting bullet", after("\n    - These jobs pay the 1.25x write rate too.")],
    ["continued by an indented paragraph after a blank line", after("\n\n  These jobs pay the 1.25x write rate too.")],
    ["contradicted inside a callout", after("\n\n> **Note:**\n>\n> Batch jobs pay the 1.25x write rate too.")],
    ["contradicted inside a quote", after("\n> Batch jobs pay the 1.25x write rate too.")],
    ["contradicted by a paragraph in another subsection", (body) => body.replace("### Billing impact by workload",
      "### Billing impact by workload\n\nBatch workloads also pay the 1.25x write rate.\n")],
    ["listed under what changes", (body) => without(body).replace("* Paid cache writes:", exemption + "* Paid cache writes:")],
    ["moved out of the changes section", (body) => without(body).replace(next, exemption + "\n" + next)],
    ["in a duplicated changes section", inChanges((section) => section + section)],
    ["beside another paid write rate", (body) => body.replace("billed at 1.25x your service tier", "billed at 1.50x your service tier")],
    ["beside a paid write rate of 1.0x", (body) => body.replace("billed at 1.25x your service tier", "billed at 1.0x your service tier")],
    ["beside a second paid write bullet", (body) => body.replace("* Paid cache writes:", "* Paid cache writes: Flex requests pay 1.50x.\n* Paid cache writes:")],
    ["beside a lower automatic write rate", (body) => body.replace("at the 1.25x write rate", "at the 0.75x write rate")],
    ["beside a base billing rate", (body) => body.replace("will pay 1.25x on", "will pay 1.0x on")],
    ["beside another automatic write rate", (body) => body.replace("at the 1.25x write rate", "at the 1.50x write rate")],
    ["beside another billing start date", (body) => body.replace("tokens starting January 12, 2027", "tokens starting February 2, 2027")],
    ["beside an ordinal start date", (body) => body.replace("tokens starting January 12, 2027", "tokens starting January 19th, 2027")],
    ["beside another subsection start date", (body) => body.replace("### What changes on January 12, 2027", "### What changes on Jan 19, 2027")],
    ["beside a negated paid write rule", paid((rule) => rule.replace("are billed", "are no longer billed"))],
    ["beside a paid write rate on the base output rate", paid((rule) => rule.replace("base input rate", "base output rate"))],
    ["beside a paid write rate on the cache read rate", paid((rule) => rule.replace("base input rate", "cache read rate"))],
    ["beside a paid write rule limited to Standard", paid((rule) => rule + " This applies only to the Standard tier. Priority and Flex writes are free.")],
    ["beside a paid write rule for Priority requests only", paid((rule) => rule.replace("Tokens written to the cache", "Only tokens written to the cache on Priority requests"))],
    ["beside a paid write rate of more than six decimals", paid((rule) => rule.replace("1.25x", "1.0250000x"))],
    ["beside a Flex and Priority write carve-out", (body) => body.replace("* Paid cache writes:", "* Flex and Priority requests are no longer charged for writes.\n* Paid cache writes:")],
    ["beside a section start in numeric notation", (body) => body.replace(intro, intro.replace("January 12, 2027", "01/13/2027"))],
    ["beside a section start without its year", (body) => body.replace(intro, intro.replace("January 12, 2027", "February 12"))],
    ["beside a callout restating another date", callout((text) => text.replace("January 12, 2027", "January 19, 2027"))],
    ["beside a callout restating another ISO date", callout((text) => text.replace("January 12, 2027", "2027-01-13"))],
    ["beside a callout restating a numeric date", callout((text) => text.replace("January 12, 2027", "01/13/2027"))],
    ["beside a callout restating a date without its year", callout((text) => text.replace("January 12, 2027", "February 12"))],
    ["beside a callout restating another write rate", callout((text) => text.replace("cost 1.25x", "cost 1.50x"))],
    ["beside a negated callout", callout((text) => text.replace("models cost", "models no longer cost"))],
    ["beside a callout reversing Batch", callout((text) => "Batch jobs now pay the standard write rate. " + text)],
    ["beside a callout exempting Flex", callout((text) => text + " Flex requests are exempt.")],
    ["beside a restated write rate of 1.50x", (body) => body.replace("cost 1.25x your service tier's base input rate (see", "cost 1.50x your service tier's base input rate (see")],
    ["beside a restated write rate on the base output rate", (body) => body.replace("base input rate (see", "base output rate (see")],
    ["beside a callout excluding one model", callout((text) => text + " This no longer applies to Gemini 4 Neon.")],
    ["beside a callout with another added sentence", callout((text) => text + " Plan your cache usage accordingly.")],
    ["beside a restatement excluding a request type", (body) => body.replace("pricing-changes)).", "pricing-changes)). Interactions API requests are excluded.")],
    ["beside a new write rate bullet on the output rate", (body) => body.replace("* Paid cache writes:", "* Interactions API: writes cost 1.25x your service tier's base output rate.\n* Paid cache writes:")],
    ["beside a waived automatic write rate", (body) => body.replace("at the 1.25x write rate", "free of the 1.25x write rate")],
    ["beside a negated workload write rate", (body) => body.replace("will pay 1.25x", "will not pay 1.25x")],
    ["beside a restatement that drops its rate", (body) => body.replace("cost 1.25x your service tier's base input rate (see", "remain free (see")],
    ["beside a free write note elsewhere on the page", (body) => body.replace("## Limitations", "Cache writes on Gemini 4 Neon stay free.\n\n## Limitations")],
    ["beside automatic writes at no charge", (body) => body.replace("at the 1.25x write rate", "at no charge")],
    ["beside workloads paying nothing extra", (body) => body.replace("will pay 1.25x on", "will pay nothing extra on")],
    ["beside a free Neon write bullet after the paid rule", paid((text) => text + "\n* Cache writes on Gemini 4 Neon stay free.")],
    ["beside a Neon exception bullet under what changes", paid((text) => text + "\n* Gemini 4 Neon is not affected.")],
    ["beside a Neon exception paragraph under what changes", paid((text) => text + "\n\nGemini 4 Neon is not affected.")],
    ["beside a model exception without a rate under what stays the same", (body) => body.replace("* Gemini 3 and earlier models:",
      "* Gemini 4 Hydrogen: Keeps today's caching behavior and pricing.\n* Gemini 3 and earlier models:")],
    ["beside a cache write carve-out under what stays the same", (body) => body.replace("* Gemini 3 and earlier models:",
      "* Cache writes on Interactions API requests stay free.\n* Gemini 3 and earlier models:")],
    ["beside a callout sentence replaced by a write rate", (body) => body.replace("You can opt out of cache writes ahead of time.", "Writes on long prompts cost 2x.")],
    ["beside a restating sentence replaced by a model exception", (body) => body.replace("You pay no storage fees.", "Gemini 4 Neon is not affected.")],
    ["beside a rate in a restatement's reference", (body) => body.replace("(see [Upcoming Gemini 4 caching and pricing changes]", "(see [the 1.50x rate for long prompts]")],
    ["beside a model-free exception after the paid rule", paid((text) => text + "\n* Interactions API requests are not affected.")],
    ["beside a free write paragraph under the opt-out subsection", (body) => body.replace("You can add `cache_control` to your requests ahead of time.",
      "Cache writes on Interactions API requests stay free.\n\nYou can add `cache_control` to your requests ahead of time.")],
    ["beside a restated surcharge made permanent", (body) => body.replace("Cache writes have no surcharge today.", "Cache writes have no surcharge.")],
    ["beside a model-free exemption under what stays the same", replaced("* Gemini 3 and earlier models:",
      (text) => "* Interactions API requests: Not part of this change.\n" + text)],
    ["beside a storage fee sentence replaced by an exclusion", replaced("You pay no storage fees.", () => "Interactions API requests are excluded.")],
    ["beside free cache writes in the callout's opt-out slot", replaced("You can opt out of cache writes ahead of time.",
      () => "Cache writes stay free until further notice.")],
    ["beside a model exclusion right after the callout", replaced(note, (text) => "\n\nThis does not apply to Gemini 4 Neon." + text)],
    ["beside a nested exemption under the first changes bullet", replaced("such as agent loops.",
      (text) => text + "\n  * Interactions API requests are not affected.")],
    ["beside free cache writes after the control sentence", replaced("You can add `cache_control` to your requests ahead of time.",
      (text) => text + " Cache writes on Interactions API requests stay free.")],
    ["beside another Gemini 4 caching change date elsewhere", replaced("## Limitations",
      (text) => "Gemini 4 caching changes start on January 19, 2027.\n\n" + text)],
    ["beside a billing impact item without cache writes", replaced("* Single-turn", (text) => "* Interactions API workloads pay nothing extra.\n" + text)],
    ["beside an exemption paragraph under the section intro", replaced(intro, (text) => text + "\n\nInteractions API requests are not part of this change.")],
    ["beside an exemption paragraph under the opt-out heading", replaced("For workloads that do not benefit from caching,",
      (text) => "Interactions API requests are not part of this change.\n\n" + text)],
    ["beside a free write claim in a control sentence", replaced("is input-only and is not stored or inherited across `previous_interaction_id` turns.",
      () => "is not needed because writing to the cache is free.")],
    ["beside an exception in the last opt-out sentence", replaced("while still allowing cached-read lookups for prefixes already in the cache.",
      () => "but still reads prefixes, except on the Interactions API.")],
    ["beside another label on the automatic write bullet", replaced("* Automatic caching:", () => "* Free caching:")],
    ["beside an exclusion at the end of the implicit caching paragraph", replaced("pricing-changes)).\n\n| Model |",
      (text) => text.replace(")).", ")). Interactions API requests are excluded."))],
    ["beside an exclusion paragraph after the implicit caching paragraph", replaced("pricing-changes)).\n\n| Model |",
      (text) => text.replace("\n\n", "\n\nInteractions API requests are excluded.\n\n"))],
    ["beside two paragraphs after the implicit caching paragraph", replaced("pricing-changes)).\n\n| Model |",
      (text) => text.replace("\n\n", "\n\nRead on.\n\nInteractions API requests are excluded.\n\n"))],
    ["beside an exclusion at the end of the callout", replaced(ending,
      (text) => text.replace(").", "). Interactions API requests are excluded."))],
    ["beside an exclusion on the callout's next line", replaced(ending,
      (text) => text.replace(").", ").\n> Interactions API requests are excluded."))],
    ["beside an exclusion on a line that continues the callout without its mark", replaced(ending,
      (text) => text.replace(").", ").\nInteractions API requests are excluded."))],
    ["beside an exclusion paragraph inside the callout", replaced(ending,
      (text) => text.replace(").", ").\n>\n> Interactions API requests are excluded."))],
    ["beside an exclusion in a quote that is not a callout", replaced(note, (text) => "\n\n> Interactions API requests are excluded." + text)],
    ["beside an exclusion paragraph between the callouts", replaced(note, (text) => "\n\nInteractions API requests are excluded." + text)],
    ["beside two paragraphs between the callouts", replaced(note,
      (text) => "\n\nRead on.\n\nThis does not apply to Gemini 4 Neon." + text)],
    // The changes section holds nothing but supported statements, the names of its code tabs and the code under them.
    ["beside an exemption in a callout under the opt-out heading", replaced("For workloads that do not benefit from caching,",
      (text) => "> **Note:**\n>\n> Interactions API requests are not part of this change.\n\n" + text)],
    ["beside an exemption after code left open in a quote", replaced(next,
      (text) => "> ~~~\n> client.interactions.create()\n\nInteractions API requests are not part of this change.\n\n~~~\n\n" + text)],
    ["beside a limit in the name of a code tab", inChanges(replaced("\n\nJavaScript\n\n```", (text) => text.replace("JavaScript", "JavaScript only")))],
    ["beside the name of a code tab without its code", inChanges(replaced("\n\nJavaScript\n\n```", (text) => "\n\nREST" + text))],
    // A heading that states a billing rule is read like prose, whatever its id.
    ["beside a subsection heading stating another write rate", replaced("### What stays the same", () => "### Cache writes cost 1.50x the base input rate")],
    ["beside a subsection heading stating the base output rate", replaced("### What stays the same", () => "### Cache writes cost 1.25x the base output rate")],
    ["beside a subsection heading stating free writes", replaced("### What stays the same", () => "### Cache writes remain free for all Gemini 4 models")],
    ["beside a subsection heading negating the write charge", replaced("### What stays the same", () => "### Cache writes are no longer billed")],
    ["beside a heading waiving charges without naming cache writes", replaced("### Billing impact by workload", () => "### Interactions API requests stay free")],
    ["beside a subsection heading saying written tokens cost nothing", replaced("### What stays the same", () => "### Tokens written to the cache cost nothing")],
    ["beside a subsection heading billing writes on the base output rate", replaced("### What stays the same", () => "### Writes are billed at the base output rate")],
    ["beside a subsection heading with a rate in words", replaced("### What stays the same", () => "### Paid writes at 1.5 times input")],
    // A heading exempting requests from the charge, in any of its usual forms, is a billing rule without a write or rate.
    ["beside a subsection heading exempting a class of requests", replaced("### What stays the same",
      () => "### Interactions API requests are exempt from the new caching charge")],
    ["beside a subsection heading excluding a class of requests", replaced("### Billing impact by workload",
      () => "### Workloads on the Interactions API are excluded")],
    ["beside a subsection heading saying requests are not charged", replaced("### What stays the same", () => "### Interactions API requests are not charged")],
    ["beside a subsection heading with requests at no extra cost", replaced("### What stays the same", () => "### Interactions API requests at no extra cost")],
    ["beside a subsection heading with no surcharge", replaced("### What stays the same", () => "### No surcharge for Interactions API requests")],
    ["beside a subsection heading saying requests aren't billed", replaced("### What stays the same", () => "### Interactions API requests aren't billed")],
    ["beside a subsection heading with requests not part of this pricing change", replaced("### What stays the same",
      () => "### Interactions API requests are not part of this pricing change")],
    ["beside a subsection heading with requests not affected", replaced("### What stays the same", () => "### Interactions API requests are not affected")],
    ["beside a subsection heading reversing Batch", replaced("### What stays the same", () => "### Batch jobs now pay the write rate")],
    ["beside a subsection heading stating another date", replaced("### What stays the same", () => "### Cache writes start on January 19, 2027")],
    ["beside a subsection heading naming a service tier", replaced("### Billing impact by workload", () => "### Priority requests skip the write charge")],
    ["beside a section heading stating another write rate", replaced("## Upcoming Gemini 4 caching and pricing changes", () => "## Gemini 4 cache writes cost 1.50x")],
    ["beside an added heading stating another write rate", replaced("### Billing impact by workload", (text) => "### Cache writes cost 1.50x on long prompts\n\n" + text)],
    ["beside a heading outside the section stating another write rate", replaced("### What breaks your cache", () => "### Cache writes cost 1.50x the base input rate")],
    ["beside an added heading outside the section stating free writes", replaced("## Limitations", (text) => "### Cache writes on Gemini 4 stay free\n\n" + text)],
    // An affirmative billing clause, a named rate basis, a factor in any notation or a zero charge is a billing rule too.
    ["beside a subsection heading billing added tokens at the base output rate", replaced("### What stays the same",
      () => "### Tokens added to the cache are billed at the base output rate")],
    ["beside a subsection heading billing written tokens at the base output rate", replaced("### What stays the same",
      () => "### Tokens written to the cache are billed at the base output rate")],
    ["beside a subsection heading putting added tokens on the base output rate", replaced("### What stays the same",
      () => "### Tokens added to the cache use the base output rate")],
    ["beside a subsection heading naming the base output rate first", replaced("### What stays the same",
      () => "### Base output rate for tokens added to the cache")],
    ["beside a subsection heading billing added tokens", replaced("### What stays the same", () => "### Tokens added to the cache are billed")],
    ["beside a subsection heading billing added tokens as output", replaced("### What stays the same", () => "### Tokens added to the cache billed as output")],
    ["beside a subsection heading pricing added tokens as output", replaced("### What stays the same", () => "### Tokens added to the cache are output-priced")],
    ["beside a subsection heading with a factor in times", replaced("### What stays the same",
      () => "### Caching new input tokens costs 1.50 times the base input rate")],
    ["beside a subsection heading with a factor in words", replaced("### What stays the same",
      () => "### Caching new input tokens costs one and a half times the base input rate")],
    ["beside a subsection heading with half the cost", replaced("### What stays the same", () => "### Caching new input tokens costs half as much")],
    ["beside a subsection heading with a percentage", replaced("### What stays the same",
      () => "### Caching new input tokens costs 150% of the base input rate")],
    ["beside a subsection heading with a factor and the x sign", replaced("### What stays the same",
      () => "### Caching new input tokens costs 1.50x the base input rate")],
    ["beside a subsection heading with zero caching charges", replaced("### What stays the same",
      () => "### Interactions API requests incur zero caching charges")],
    ["beside a subsection heading with no caching charges", replaced("### What stays the same",
      () => "### Interactions API requests incur no caching charges")],
    ["beside a subsection heading skipping caching charges", replaced("### What stays the same",
      () => "### Interactions API requests skip caching charges")],
    ["beside a subsection heading avoiding caching charges", replaced("### What stays the same",
      () => "### Interactions API requests avoid caching charges")],
    ["beside a cost label carrying a billing clause", replaced("### What stays the same",
      () => "### Caching costs by workload: tokens added to the cache are billed at the base output rate")],
    ["beside an opt-out label carrying a rate basis", replaced("### Opt out of cache writes",
      () => "### Opt out of paid cache writes billed at the base output rate")],
    ["beside a heading outside the section with a percentage", replaced("### What breaks your cache",
      () => "### Caching new input tokens costs 150% of the base input rate")],
    ["beside a heading outside the section with a factor in times", replaced("### What breaks your cache",
      () => "### Caching new input tokens costs 1.50 times the base input rate")],
    // In the changes section a heading that is not a label states something, and it holds whatever its words.
    ["beside a subsection heading counting added tokens as output", replaced("### What stays the same",
      () => "### Tokens added to the cache count as output tokens")],
    ["beside a subsection heading bypassing caching charges", replaced("### What stays the same",
      () => "### Interactions API requests bypass caching charges")],
    ["beside a question heading on free caching", replaced("### What stays the same", () => "### What stays free")],
    ["beside a question heading on costing nothing", replaced("### What stays the same", () => "### What costs nothing")],
    ["beside a question heading with a rate basis", replaced("### What stays the same", () => "### What gets billed at the base output rate")],
    ["beside a topic heading on an output rate", replaced("### What stays the same", () => "### Output rate for caching input")],
    ["beside a topic heading on caching charges for output", replaced("### What stays the same", () => "### Caching charges for output")],
    // Elsewhere on the page, a heading naming the write charge with a value, and a factor of the base rate in prose.
    ["beside a heading outside the section billing added tokens at the base output rate", replaced("### What breaks your cache",
      () => "### Tokens added to the cache are billed at the base output rate")],
    ["beside a heading outside the section with zero caching charges", replaced("### What breaks your cache",
      () => "### Interactions API requests incur zero caching charges")],
    ["beside a heading outside the section counting added tokens as output", replaced("### What breaks your cache",
      () => "### Tokens added to the cache count as output tokens")],
    ["beside a heading outside the section with a bare percentage", replaced("### What breaks your cache",
      () => "### Caching new input tokens costs 150%")],
    ["beside a heading outside the section with a bare factor in times", replaced("### What breaks your cache",
      () => "### Caching new input tokens costs 1.5 times as much")],
    ["beside a heading outside the section with a sum", replaced("### What breaks your cache",
      () => "### Tokens added to the cache cost $5 per million tokens")],
    ["beside a paragraph outside the section with a percentage of the base input rate", replaced("## Limitations",
      (text) => "Caching new input tokens costs 150% of the base input rate.\n\n" + text)],
    ["beside a paragraph outside the section with a factor of the base input rate", replaced("## Limitations",
      (text) => "Caching new input tokens costs 1.50x the base input rate.\n\n" + text)],
    // Requests named with a caching charge, in a heading or in prose, state how the charge applies to them.
    ["beside a heading outside the section with requests bypassing caching charges", replaced("### What breaks your cache",
      () => "### Interactions API requests bypass caching charges")],
    ["beside a heading outside the section with requests skipping caching charges", replaced("### What breaks your cache",
      () => "### Interactions API requests skip caching charges")],
    ["beside a paragraph outside the section with requests bypassing caching charges", replaced("## Limitations",
      (text) => "Interactions API requests bypass caching charges.\n\n" + text)],
    ["beside a paragraph outside the section with requests skipping caching charges", replaced("## Limitations",
      (text) => "Interactions API requests skip caching charges.\n\n" + text)],
    ["beside a paragraph outside the section with zero caching charges", replaced("## Limitations",
      (text) => "Interactions API requests incur zero caching charges.\n\n" + text)],
    // A discount on the write charge is an amount; only the read discount is not.
    ["beside a heading outside the section with a discount on written tokens", replaced("### What breaks your cache",
      () => "### Tokens written to the cache get a 50% discount")],
    ["beside a heading outside the section with caching input tokens off", replaced("### What breaks your cache",
      () => "### Caching new input tokens is 50% off")],
    // The opt-out Batch cache_control note is pinned whole; any change, addition, duplicate or move fails closed.
    ["beside a Batch opt-out note accepting cache_control", replaced("Batch API rejects `cache_control` with HTTP `400` (`INVALID_ARGUMENT`)",
      () => "Batch API accepts `cache_control` and bills 1.25x")],
    ["beside a Batch opt-out note adding a paid Batch sentence", replaced("via `generateContent`).",
      (text) => text + " Batch jobs pay the 1.25x write rate starting January 12, 2027.")],
    ["beside a Batch opt-out note naming paid cache writes", replaced("because it only supports automatic implicit caching",
      () => "because it supports paid cache writes")],
    ["beside a duplicated Batch opt-out note", replaced(
      "> **Note:**\n>\n> Do not pass `cache_control` in [Batch API](/docs/batch-api) requests. Batch API rejects `cache_control` with HTTP `400` (`INVALID_ARGUMENT`) because it only supports automatic implicit caching (and explicit `cached_content` on supported Gemini 3 and Gemini 2.5 models via `generateContent`).",
      (text) => text + "\n\n" + text,
    )],
    ["beside the Batch opt-out note moved under What stays the same", (body) => {
      const note = "> **Note:**\n>\n> Do not pass `cache_control` in [Batch API](/docs/batch-api) requests. Batch API rejects `cache_control` with HTTP `400` (`INVALID_ARGUMENT`) because it only supports automatic implicit caching (and explicit `cached_content` on supported Gemini 3 and Gemini 2.5 models via `generateContent`).";
      const target = "### What stays the same {#caching-unchanged-jan-2027}\n";
      expect(body).toContain("\n\n" + note);
      expect(body).toContain(target);
      return body.replace("\n\n" + note, "").replace(target, target + "\n" + note + "\n");
    }],
    ["beside a Batch opt-out note outside the section claiming a write rate", replaced("## Limitations",
      (text) => "Do not pass `cache_control` in [Batch API](/docs/batch-api) requests; Batch API cache writes cost 1.25x.\n\n" + text)],
    ["wrong page", (body) => "---\nurl: https://other.example/fake\n---\n" + body],
    ["offline", "503"],
    ["unfetched", "omit"],
  ])("holds the previous date and any previous withdrawal when the exemption is %s", (_name, caching) => {
    const held = check(file, "2027-01-09", { caching }, baseline);
    const withdrawn = check(file, "2027-01-09", { caching }, changed);
    const recovered = check(file, "2027-01-10", {}, withdrawn);
    for (const id of scheduled) {
      const record = file.models[id]!;
      expect(held.values[id]!.price).toMatchObject({ page: "pricing", status: caching === "omit" ? "unchecked" : "unreadable", confirmed: "2027-01-01" });
      expect(docsDates(file, record, held, id).price).toEqual({ date: "2027-01-01", evidence_url: file.pages.pricing!.url });
      expect(applyDocsCheck(file, id, record, held).withdrawn).toEqual([]);
      expect(changed.values[id]!.price!.status).toBe("differs");
      expect(withdrawn.values[id]!.price).toEqual(changed.values[id]!.price);
      expect(applyDocsCheck(file, id, record, withdrawn).record.price).toBeUndefined();
      expect(recovered.values[id]!.price).toMatchObject({ status: "confirmed", confirmed: "2027-01-10" });
      expect(applyDocsCheck(file, id, record, recovered).record.price).toEqual(record.price);
    }
    for (const id of unrelated) {
      expect(held.values[id]!.price).toMatchObject({ status: "confirmed", confirmed: "2027-01-09" });
      expect(withdrawn.values[id]!.price).toMatchObject({ status: "confirmed", confirmed: "2027-01-09" });
    }
  });

  it.each<[string, (body: string) => string]>([
    ["dash bullets", inChanges((section) => section.replace(/^\* /gm, "- "))],
    ["plus bullets indented three spaces", inChanges((section) => section.replace(/^\* /gm, "   + "))],
    ["a loose list", inChanges((section) => section.replace(/^(\* .*)$/gm, "$1\n"))],
    ["a Batch bullet wrapped with indentation", (body) => body.replace("free implicit caching with", "free implicit caching\n  with")],
    ["a Batch bullet wrapped lazily", (body) => body.replace("for now. Batch API support", "for now.\nBatch API support")],
    ["a bold linked Batch label", (body) => body.replace("* Batch API:", "* **[Batch API](/docs/batch):**")],
    ["blank lines of spaces", (body) => body.replace(/^$/gm, "  ")],
    ["CRLF line ends", (body) => body.replace(/\n/g, "\r\n")],
    ["a bold linked paid write label", (body) => body.replace("* Paid cache writes:", "* **[Paid cache writes](/docs/pricing):**")],
    ["a paid write rule wrapped with indentation", paid((text) => text.replace("1.25x your", "1.25x\n  your"))],
    ["an equivalent paid write rate", paid((text) => text.replace("1.25x", "1.250x"))],
    ["ISO start dates in the callout and the section", (body) => replaced(intro, (text) => text.replace("January 12, 2027", "2027-01-12"))(
      callout((text) => text.replace("January 12, 2027", "2027-01-12"))(body))],
    ["another label on an unrelated bullet", (body) => body.replace("More predictable cache discounts", "Predictable read discounts")],
    ["the warning callout removed", (body) => body.replace(/^> \*\*Warning:\*\*\n(?:>.*\n)+\n/m, "")],
    ["the Batch cache_control opt-out note removed", (body) => body.replace(/^> \*\*Note:\*\*\n>\n> Do not pass `cache_control` in \[Batch API\][^\n]+\n\n/m, "")],
    ["the space Google leaves on an empty line of a callout", (body) => body.replace(/^>$/gm, "> ")],
    ["a wrapped callout", callout((text) => text.replace("cost 1.25x", "cost\n> 1.25x"))],
    ["a callout continued without its mark", callout((text) => text.replace("cost 1.25x", "cost\n1.25x"))],
    ["a supported paragraph in a callout", replaced("You can add `cache_control`", (text) => "> **Note:**\n>\n> " + text)],
    ["a quoted heading, which starts no section", replaced("### Billing impact by workload", (text) => "> ## Caching costs by workload\n\n" + text)],
    ["the model table in HTML", (body) => body.replace(/^\| Model \|.*\n(?:\|.*\n)+/m, "<table>\n<thead>\n<tr>\n<th>\n\nModel\n\n</th>\n</tr>\n</thead>\n</table>\n")],
    ["an unrelated dated note elsewhere on the page", (body) => body.replace("## Limitations", "Updated March 3, 2027.\n\n## Limitations")],
    ["another availability sentence beside a restatement", (body) => body.replace("all Gemini 2.5 and newer models", "all Gemini 3 and newer models")],
    ["an equivalent opt-out reminder in the callout", (body) => body.replace("You can opt out of cache writes ahead of time.", "You can turn off cache writes before then.")],
    ["an equivalent last opt-out sentence", (body) => body.replace("while still allowing cached-read lookups for prefixes already in the cache.",
      "but still reads prefixes that are already cached.")],
    ["another title in a restatement's reference", (body) => body.replace("(see [Upcoming Gemini 4 caching and pricing changes]", "(see [Gemini 4 caching changes]")],
    ["a reworded subsection heading", (body) => body.replace("### Billing impact by workload", "### Cost impact by workload")],
    ["a reworded opt-out heading", (body) => body.replace("### Opt out of cache writes", "### Turn off cache writes")],
    ["another storage fee statement", replaced("You pay no storage fees.", () => "There are no storage fees.")],
    ["a reworded control sentence", replaced("is input-only and is not stored", () => "is input-only and not stored")],
    ["a wrapped control paragraph with an ISO date", replaced("It takes effect when paid cache writes begin on January 12, 2027.",
      () => "It takes effect when paid cache writes\nbegin on 2027-01-12.")],
    ["an unrelated mention of a scheduled model", replaced("## Limitations", (text) => "Gemini 4 Neon accepts up to 1M input tokens.\n\n" + text)],
    ["another title in the callout's reference", replaced("See [Upcoming Gemini 4 caching and pricing changes]", () => "See [Gemini 4 caching changes]")],
    ["a reworded note after the callout", replaced("For explicit caching on older models, see",
      () => "Gemini 4 Neon and Batch requests also use it. For explicit caching on older models, see")],
    ["an edited row in the model table", replaced("| Gemini 3.6 Flash (`gemini-3.6-flash`) | 4,096 |", (text) => text.replace("4,096", "2,048"))],
    ["a paragraph after the model table", replaced("Gemini 4, Gemini 3.8 Flash, and Gemini 3.6 Flash apply",
      (text) => "Token counts include system instructions.\n\n" + text)],
    ["a paragraph after the note", replaced("To confirm that implicit caching is active", (text) => "Usage metadata shows cache hits.\n\n" + text)],
    ["a reworded subsection heading under its id", replaced("### What stays the same", () => "### What remains unchanged")],
    ["another subsection title under its id", replaced("### What stays the same", () => "### What changes")],
    ["a negated subsection heading without a billing rule", replaced("### What stays the same", () => "### What does not change")],
    ["a reworded section heading", replaced("## Upcoming Gemini 4 caching and pricing changes", () => "## Gemini 4 caching and pricing update")],
    ["an opt-out heading asking how", replaced("### Opt out of cache writes", () => "### How to disable new cache writes")],
    ["an opt-out heading in the gerund", replaced("### Opt out of cache writes", () => "### Opting out of cache writes")],
    ["a shorter cost heading", replaced("### Billing impact by workload", () => "### Cost by workload")],
    ["a negated title without a billing rule", replaced("### What stays the same", () => "### What is not covered here")],
    // Billing words in a label or an opt-out instruction name a section and state no rule.
    ["a cost label under its id", replaced("### What stays the same", () => "### Caching costs by workload")],
    ["an opt-out label under its id", replaced("### What stays the same", () => "### Turning off cache writes")],
    ["an opt-out label naming paid cache writes under its id", replaced("### What stays the same", () => "### Opt out of paid cache writes")],
    ["an opt-out heading naming paid cache writes", replaced("### Opt out of cache writes", () => "### Opt out of paid cache writes")],
    ["a question title on billing under its id", replaced("### What stays the same", () => "### What gets billed")],
    ["a topic title on input and output rates under its id", replaced("### What stays the same", () => "### Input and output rates")],
    // Elsewhere on the page, cache pricing, reads and storage are not the write charge.
    ["a caching cost topic outside the section", replaced("### What breaks your cache", () => "### Reducing caching costs")],
    ["a heading outside the section on how tokens enter the cache", replaced("### What breaks your cache", () => "### How tokens are added to the cache")],
    ["a read rate heading outside the section", replaced("### What breaks your cache", () => "### Cache hits are billed at the cached input rate")],
    ["a storage heading outside the section", replaced("### What breaks your cache", () => "### No storage fees for durable cache entries")],
    ["a read discount paragraph outside the section", replaced("## Limitations", (text) => "Cached reads keep their 95% discount.\n\n" + text)],
    ["a read discount on input rates outside the section", replaced("## Limitations",
      (text) => "Cached reads keep a 95% discount on input rates.\n\n" + text)],
    ["a read discount off the base input rate outside the section", replaced("## Limitations",
      (text) => "Cached reads are 95% off the base input rate.\n\n" + text)],
    ["a read discount heading outside the section", replaced("### What breaks your cache", () => "### 95% discount on cached reads")],
    // Requests beside storage, cached reads or rate limits, and a caching cost topic, state nothing on the write charge.
    ["a storage exemption for requests outside the section", replaced("## Limitations",
      (text) => "Interactions API requests incur no storage fees.\n\n" + text)],
    ["a cached read rate for requests outside the section", replaced("## Limitations",
      (text) => "Requests that hit the cache are billed at the cached input rate.\n\n" + text)],
    ["a rate limit for requests outside the section", replaced("## Limitations",
      (text) => "Interactions API requests share the model's rate limits.\n\n" + text)],
    ["a caching cost topic in a paragraph outside the section", replaced("## Limitations",
      (text) => "Reducing caching costs starts with stable prefixes.\n\n" + text)],
    ["a read discount on written context in a paragraph outside the section", replaced("## Limitations",
      (text) => "Once context is written to the cache, it stays eligible for the 95% read discount.\n\n" + text)],
    ["a read discount heading on written tokens outside the section", replaced("### What breaks your cache",
      () => "### Tokens written to the cache keep the 95% read discount")],
    ["a cached read discount heading on written tokens outside the section", replaced("### What breaks your cache",
      () => "### Tokens written to the cache get the 95% discount on cached reads")],
  ])("renews the schedule through %s", (_name, caching) => {
    const result = check(file, "2027-01-09", { caching }, changed);
    expect(result.pages.caching!.status).toBe("confirmed");
    for (const id of scheduled) {
      expect(result.values[id]!.price).toMatchObject({ status: "confirmed", confirmed: "2027-01-09" });
      expect(applyDocsCheck(file, id, file.models[id]!, result).record.price).toEqual(file.models[id]!.price);
    }
  });

  it.each([
    ["exclude_batch", after("\nThese jobs pay the 1.25x write rate starting January 12, 2027.")],
    ["from", (body: string) => body.replace("tokens starting January 12, 2027", "tokens starting February 2, 2027")],
    ["input_factor", (body: string) => body.replace("billed at 1.25x your service tier", "billed at 1.50x your service tier")],
    ["input_factor", paid((text) => text.replace("are billed", "are no longer billed"))],
    ["input_factor", (body: string) => body.replace("* Paid cache writes:", "* Flex and Priority requests are no longer charged for writes.\n* Paid cache writes:")],
    ["input_factor", callout((text) => text.replace("base input rate", "base output rate"))],
    ["from", callout((text) => text.replace("January 12, 2027", "01/13/2027"))],
    ["exclude_batch", callout((text) => "Batch jobs now pay cache-write charges too. " + text)],
    ["input_factor", replaced("### What stays the same", () => "### Cache writes cost 1.50x the base input rate")],
    ["input_factor", replaced("### What breaks your cache", () => "### Cache writes stay free")],
    ["exclude_batch", replaced("### What stays the same", () => "### Batch jobs are part of this change")],
    ["input_factor", replaced("### What stays the same", () => "### Interactions API requests are exempt from the new caching charge")],
    ["input_factor", replaced("### What stays the same", () => "### Tokens added to the cache are billed at the base output rate")],
    ["input_factor", replaced("### What stays the same", () => "### Caching new input tokens costs 1.50 times the base input rate")],
    ["input_factor", replaced("### What stays the same", () => "### Caching new input tokens costs 150% of the base input rate")],
    ["input_factor", replaced("### What stays the same", () => "### Interactions API requests incur zero caching charges")],
  ])("names the unsupported schedule field %s without a withdrawal", (field, caching) => {
    const result = check(file, "2027-01-03", { caching });
    expect(result.pages.caching!.differences).toEqual([]);
    for (const id of scheduled) {
      expect(result.values[id]!.price).toEqual({
        page: "pricing", status: "unreadable", confirmed: null, detail: "missing or ambiguous " + id + " scheduled_cache_write." + field,
      });
    }
  });

  it("still withdraws a clear price change during a failed cache read, in either page order", () => {
    const reversed = { ...file, pages: Object.fromEntries(Object.entries(file.pages).reverse()) };
    for (const order of [file, reversed]) {
      const result = check(order, "2027-01-03", { pricing: drift, caching: "503" }, baseline);
      for (const id of scheduled) expect(result.values[id]!.price!.status).toBe("differs");
    }
  });

  it("does not make the price depend on the unrelated cache control quotes", () => {
    const result = check(file, "2027-01-09", { caching: (body) => body.replace("All Gemini 4 models support implicit caching only.", "") }, baseline);
    expect(result.pages.caching!.status).toBe("unreadable");
    for (const id of scheduled) expect(result.values[id]!.price).toMatchObject({ status: "confirmed", confirmed: "2027-01-09" });
  });

  it("binds the pricing fingerprint to the caching source and exemption quote only", () => {
    const before = authoredPageSha256(file, "pricing");
    for (const key of ["url", "read"] as const) {
      const next = structuredClone(file);
      next.pages.caching![key] = key === "url" ? file.pages.caching!.url + "-new" : "2026-12-13";
      expect(authoredPageSha256(next, "pricing")).not.toBe(before);
    }
    const edit = structuredClone(file);
    edit.quotes.find((q) => q.page === "caching" && q.states === "cache_control")!.text += " Revised.";
    expect(authoredPageSha256(edit, "pricing")).toBe(before);
    edit.quotes.find((q) => q.page === "caching" && q.states === "tier_schedule")!.text += " Revised.";
    expect(authoredPageSha256(edit, "pricing")).not.toBe(before);
    for (const id of scheduled) expect(applyDocsCheck(edit, id, edit.models[id]!, changed).withdrawn).toEqual([]);
  });
});

// A caching heading or paragraph that states a competing billing rule holds Carbon, Neon and Hydrogen on the last
// confirmed date, keeps a withdrawal of the pricing page's 1.25x to 1.50x change, and gives way to a clean page. The
// published price keeps its source and date at each step, and its Standard and Batch rates stay those of the source.
describe("Gemini caching headings stating a billing rule, as published", () => {
  const file = docs("google");
  const upstream: UpstreamCatalog = { google: JSON.parse(read("data/upstream/providers/google.json")) };
  const overrides = [OverrideFile.parse(yaml(read("data/authored/overrides/google.yaml")))];
  const access = AccessRules.parse(yaml(read("data/authored/access.yaml")));
  const drift = (body: string) => body.replace("cost 1.25x", "cost 1.50x");
  const titled = (title: string, at = "### What stays the same") => (body: string) => {
    expect(body.split(at)).toHaveLength(2);
    return body.replace(at, "### " + title);
  };
  const outside = (title: string) => titled(title, "### What breaks your cache");
  const paragraph = (text: string) => (body: string) => {
    expect(body.split("## Limitations")).toHaveLength(2);
    return body.replace("## Limitations", text + "\n\n## Limitations");
  };
  // Standard and Batch rates of an Interactions request before the write schedule starts: input, output, cached read
  // and no cache write. The pricing page and models.dev state the same dollars.
  const RATES = {
    "gemini-4-carbon": { standard: [4, 20, 0.2, null], batch: [2, 10, 0.1, null] },
    "gemini-4-neon": { standard: [3, 15, 0.15, null], batch: [1.5, 7.5, 0.075, null] },
    "gemini-4-hydrogen": { standard: [1.5, 7.5, 0.075, null], batch: [0.75, 3.75, 0.0375, null] },
    "gemini-helium": { standard: [1.5, 7.5, 0.075, null], batch: [0.75, 3.75, 0.0375, null] },
  };
  const scheduled = Object.keys(RATES) as (keyof typeof RATES)[];

  /** Each scheduled model's published price stamp and the Standard and Batch rates an Interactions request pays on a day. */
  function published(set: ProviderDocsSetCheck, day: string) {
    const { catalog } = resolve({
      upstream: structuredClone(upstream), access, overrides, providerDocs: [file], providerDocsCheck: snapshot(set),
      additions: [], routes: {}, upstreamDate: "2026-12-11",
    });
    const at = day + "T12:00:00Z";
    const build = entryBuilder(catalog, { generated_at: at, contract_version: 3, dataset_version: "test" }, upstream);
    return Object.fromEntries(scheduled.map((id) => {
      const entry = build({ provider: "google", model: catalog.google!.models[id]!, listing: null }).data;
      const reading = projectReading({ ...entry, offers: [], entry: true }, false);
      const rates = (batch: boolean) =>
        evaluateReading(reading, { api: "interactions", service_tier: "standard", batch, at }, at).price;
      return [id, { stamp: [entry.pricing.stamp.source, entry.pricing.stamp.date], standard: rates(false), batch: rates(true) }];
    }));
  }
  const expected = (source: string, date: string) =>
    Object.fromEntries(scheduled.map((id) => [id, { stamp: [source, date], ...RATES[id] }]));

  const baseline = check(file, "2027-01-01");
  const changed = check(file, "2027-01-03", { pricing: drift }, baseline);

  it("withdraws the pricing page's 1.25x to 1.50x change to models.dev at the same rates", () => {
    expect(published(baseline, "2027-01-01")).toEqual(expected("provider-docs", "2027-01-01"));
    for (const id of scheduled) {
      expect(changed.values[id]!.price).toMatchObject({ status: "differs", confirmed: "2027-01-01" });
      expect(applyDocsCheck(file, id, file.models[id]!, changed).withdrawn.map((item) => item.quantity)).toEqual(["price"]);
    }
    expect(published(changed, "2027-01-03")).toEqual(expected("models.dev", "2026-12-11"));
  });

  const STATING = [
    "Tokens added to the cache are billed at the base output rate",
    "Tokens written to the cache are billed at the base output rate",
    "Caching new input tokens costs 1.50 times the base input rate",
    "Caching new input tokens costs 1.50x the base input rate",
    "Caching new input tokens costs 150% of the base input rate",
    "Interactions API requests incur zero caching charges",
    "Interactions API requests incur no caching charges",
    "Tokens added to the cache count as output tokens",
    "Interactions API requests bypass caching charges",
  ];
  const CACHE_CHARGES = [
    "Caching charges are zero",
    "Zero caching charges",
    "Interactions API requests incur zero caching charges",
    "Interactions API requests bypass caching charges",
    "Interactions API requests skip caching charges",
    "Starting January 12, 2027, Interactions API requests incur zero caching charges",
    "Starting January 12, 2027, caching charges for Interactions API requests are zero",
    "Starting January 12, 2027, caching charges for Interactions API requests are $0",
    "Caching charges are bypassed for Interactions API requests",
    "Caching charges for Interactions API requests are bypassed",
    "The caching fee is skipped for each Interactions API request",
  ];
  it.each<[string, (body: string) => string]>([
    ...STATING.map((title): [string, (body: string) => string] => [title, titled(title)]),
    ["outside the section: Tokens added to the cache are billed at the base output rate", outside("Tokens added to the cache are billed at the base output rate")],
    ["a paragraph outside the section: 150% of the base input rate", paragraph("Caching new input tokens costs 150% of the base input rate.")],
    ...CACHE_CHARGES.flatMap((claim): [string, (body: string) => string][] => [
      ["outside the section: " + claim, outside(claim)],
      ["a paragraph outside the section: " + claim, paragraph(claim + ".")],
    ]),
  ])("holds, keeps a withdrawal, withdraws a direct change and recovers: %s", (_name, edit) => {
    const held = check(file, "2027-01-09", { caching: edit }, baseline);
    const kept = check(file, "2027-01-09", { caching: edit }, changed);
    const direct = check(file, "2027-01-09", { caching: edit, pricing: drift }, baseline);
    const recovered = check(file, "2027-01-10", {}, kept);
    for (const set of [held, kept, direct]) {
      expect(set.pages.caching!.unreadable).toEqual(scheduled.map((id) => ({
        target: id + "#price", reason: "missing or ambiguous " + id + " scheduled_cache_write.input_factor",
      })));
    }
    expect(recovered.pages.caching!.unreadable).toEqual([]);
    for (const id of scheduled) {
      const record = file.models[id]!;
      expect(held.values[id]!.price).toEqual({
        page: "pricing", status: "unreadable", confirmed: "2027-01-01", detail: "missing or ambiguous " + id + " scheduled_cache_write.input_factor",
      });
      expect(docsDates(file, record, held, id).price).toEqual({ date: "2027-01-01", evidence_url: file.pages.pricing!.url });
      expect(applyDocsCheck(file, id, record, held).withdrawn).toEqual([]);
      expect(kept.values[id]!.price).toEqual(changed.values[id]!.price);
      expect(applyDocsCheck(file, id, record, kept).record.price).toBeUndefined();
      expect(direct.values[id]!.price).toMatchObject({ status: "differs", confirmed: "2027-01-01" });
      expect(recovered.values[id]!.price).toMatchObject({ status: "confirmed", confirmed: "2027-01-10" });
      expect(applyDocsCheck(file, id, record, recovered).record.price).toEqual(record.price);
    }
    expect(published(held, "2027-01-09")).toEqual(expected("provider-docs", "2027-01-01"));
    expect(published(kept, "2027-01-09")).toEqual(expected("models.dev", "2026-12-11"));
    expect(published(direct, "2027-01-09")).toEqual(expected("models.dev", "2026-12-11"));
    expect(published(recovered, "2027-01-10")).toEqual(expected("provider-docs", "2027-01-10"));
    // The schedule's start reads as before the heading: the day before it and the day it starts.
    for (const day of ["2027-01-11", "2027-01-12"]) {
      const clean = published(baseline, day);
      const after = published(recovered, day);
      for (const id of scheduled) expect([after[id]!.standard, after[id]!.batch]).toEqual([clean[id]!.standard, clean[id]!.batch]);
    }
  });

  it.each<[string, (body: string) => string]>([
    ...["Caching costs by workload", "Turning off cache writes", "What changes", "Opt out of paid cache writes", "What gets billed",
      "Input and output rates"].map((title): [string, (body: string) => string] => [title, titled(title)]),
    ["outside the section: Reducing caching costs", outside("Reducing caching costs")],
    ["outside the section: a charge topic", outside("Caching charges for Interactions API requests")],
    ["outside the section: a cost topic naming requests", outside("Reducing caching costs for Interactions API requests")],
    ["outside the section: a cost instruction", outside("How to reduce caching costs for Interactions API requests")],
    ["outside the section: a per-request topic", outside("Caching fees per request")],
    ["a paragraph outside the section: Cached reads keep their 95% discount.", paragraph("Cached reads keep their 95% discount.")],
    ["a paragraph outside the section: requests incur no storage fees", paragraph("Interactions API requests incur no storage fees.")],
  ])("renews a neutral title, clears the withdrawal and publishes the docs again: %s", (_name, edit) => {
    const renewed = check(file, "2027-01-09", { caching: edit }, changed);
    expect(renewed.pages.caching!.unreadable).toEqual([]);
    for (const id of scheduled) {
      expect(renewed.values[id]!.price).toMatchObject({ status: "confirmed", confirmed: "2027-01-09" });
      expect(applyDocsCheck(file, id, file.models[id]!, renewed).withdrawn).toEqual([]);
    }
    expect(published(renewed, "2027-01-09")).toEqual(expected("provider-docs", "2027-01-09"));
  });
});
