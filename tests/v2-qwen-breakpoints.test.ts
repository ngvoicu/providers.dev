// Qwen4 International on the final request body: which breakpoints are kept (the last 4, the automatic one included)
// and the TTL each kept prefix is cached with. A discarded or unplaceable prefix gets no lifetime and no write.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Facts, One, ProviderReadings } from "../src/core/v2/contract.ts";
import { evaluateReading, type ModelReading } from "../src/core/v2/readings.ts";
import { select } from "../src/core/v2/rules.ts";
import { observeCacheBody } from "../src/core/v2/wire-facts.ts";
import { ROOT } from "./helpers.ts";

const published = (provider: string) => One(ProviderReadings).parse(
  JSON.parse(readFileSync(join(ROOT, "data/published/v2/readings", provider + ".json"), "utf8")),
);
const { data, meta: { generated_at: at } } = published("alibaba");
const reading = (model: string, from = data) => from.readings.find((r) => r.model === model)! as ModelReading;
type Json = Record<string, unknown>;
const marker = (ttl?: unknown): Json => ({ cache_control: { type: "ephemeral", ...(ttl === undefined ? {} : { ttl }) } });

const models = [
  { model: "qwen4-max", rates: [1.5, 4.5, 0.075], short: 1.875, long: 3 },
  { model: "qwen4-35b-a3b", rates: [0.06, 0.36, 0.003], short: 0.075, long: 0.12 },
];

/** The quote of an observed body: retention, reliable lifetime, input, output, read, write, search per 1,000, billing. */
function quoteOf(r: ModelReading, api: string, body: unknown, block?: unknown) {
  const facts = Facts.parse(observeCacheBody(r, { api }, body, block));
  const q = evaluateReading(r, { at, api, ...facts }, at);
  const search = select(r.pricing.rates.other.find((item) => item.meter === "web_search")!.rates, { api, ...facts });
  return { facts, actual: [q.retention_s, q.rely_on_s, ...q.price, search, q.billing] };
}

// The independent review's 142 observed-body cases (both models, three APIs), each with its expected quote.
type Case = { model: string; api: string; label: string; body: unknown; block?: unknown; seconds: number | null };
const cases: Case[] = [];
for (const { model } of models) {
  for (const api of ["chat-completions", "responses", "messages"]) {
    const add = (label: string, body: unknown, seconds: number | null, block?: unknown) => cases.push({ model, api, label, body, block, seconds });
    const isMsg = api === "messages";
    const isChat = api === "chat-completions";
    const text = { type: api === "responses" ? "input_text" : "text", text: "repeat several tokens here ".repeat(1025) };
    const manual = isMsg ? marker() : { prompt_cache_breakpoint: { mode: "explicit" } };
    const payload = (...content: unknown[]) => ({ model, [api === "responses" ? "input" : "messages"]: [{ role: "user", content }] });
    const base = payload(text);
    const auto = (ttl?: unknown) => ({ ...base, ...(isMsg ? marker(ttl) : { prompt_cache_options: { mode: "implicit", ...(ttl === undefined ? {} : { ttl }) } }) });
    add("plain", base, null);
    add("unobserved", null, null);
    add("manual-default", payload({ ...text, ...manual }), 300);
    add("automatic-default", auto(), 300);
    add("automatic-hour", auto("1h"), 3600);
    add("automatic-short", auto("5m"), 300);
    for (const bad of [false, null, 0, "none", "unknown", "1h ", "3h"]) add("bad-ttl-" + String(bad), auto(bad), null);
    if (!isMsg) {
      const withOpt = (options: Json, marked = false) => ({ ...payload(marked ? { ...text, ...manual } : text), prompt_cache_options: options });
      add("ttl-only", withOpt({ ttl: "1h" }), isChat ? null : 3600);
      add("empty", withOpt({}), isChat ? null : 300);
      add("bad-mode", withOpt({ mode: "other", ttl: "1h" }), null);
      add("manual-no-marker", withOpt({ mode: "explicit", ttl: "1h" }), null);
      add("manual-ttl", withOpt({ mode: "explicit", ttl: "1h" }, true), 3600);
      add("manual-and-auto", withOpt({ mode: "implicit", ttl: "1h" }, true), 3600);
      add("bad-marker", payload({ ...text, prompt_cache_breakpoint: { mode: "no" } }), null);
      add("mixed-marker", payload({ ...text, ...manual }, { ...text, ...marker("1h") }), null);
      add("legacy", payload({ ...text, ...marker("1h") }), isChat ? 3600 : null);
      if (isChat) {
        add("legacy-last", payload({ ...text, ...marker("1h") }, { ...text, ...marker() }), 300);
        add("legacy-settings", { ...payload({ ...text, ...marker("1h") }), prompt_cache_options: { ttl: "5m" } }, 300);
      } else {
        add("file-manual", payload({ type: "input_file", file_id: "ref", ...manual }), 300);
        add("output-manual", payload({ ...text, type: "output_text", ...manual }), null);
      }
    } else {
      const first = { ...text, ...marker("1h") };
      const last = { ...text, ...marker("5m") };
      const mixed = { ...payload(last), system: [first] };
      add("mixed", mixed, null);
      add("mixed-first", mixed, 3600, first);
      add("mixed-last", mixed, 300, last);
      add("auto-plus-mixed", { ...mixed, ...marker("5m") }, null);
      add("bad-marker", payload({ ...text, cache_control: { type: "other" } }), null);
      add("bad-ttl-manual", payload({ ...text, ...marker(null) }), null);
      add("same-effective-default-and-5m", { ...payload(last), system: [{ ...text, ...marker() }] }, 300);
      const tooMany = payload(first, ...[1, 2, 3, 4].map((n) => ({ ...last, text: last.text + n })));
      add("dropped-first-selected", tooMany, null, first);
      add("last-4-same", tooMany, 300);
      const autoSpill = { ...payload(first, ...[1, 2, 3].map((n) => ({ ...last, text: last.text + n })), text), ...marker("5m") };
      add("dropped-first-auto", autoSpill, null, first);
    }
  }
}

describe("the independent review's observed-body cases", () => {
  it("replays all 142", () => expect(cases).toHaveLength(142));
  it.each(cases.map((c) => [`${c.model} ${c.api} ${c.label}`, c] as const))("%s", (_, { model, api, body, block, seconds }) => {
    const { rates, short, long } = models.find((m) => m.model === model)!;
    const write = seconds === 300 ? short : seconds === 3600 ? long : null;
    expect(quoteOf(reading(model), api, body, block).actual).toEqual([seconds, seconds, ...rates, write, 10, "per_use"]);
  });
  it.each(models)("keeps incomplete facts without a lifetime or write for $model", ({ model }) => {
    for (const api of ["chat-completions", "responses", "messages"]) {
      for (const fields of [{}, { cache_hint: "5m" }, { cache_hint: "none" }, { request_option: "cache:explicit" }, { request_option: "cache:implicit", cache_hint: "1h" }]) {
        const q = evaluateReading(reading(model), { at, api, ...fields }, at);
        expect([q.retention_s, q.rely_on_s, q.price[3]]).toEqual([null, null, null]);
      }
    }
  });
});

describe.each(models)("Messages breakpoints kept on the wire for $model", ({ model, rates, short, long }) => {
  const r = reading(model);
  const block = (n: number, ttl?: unknown) => ({ type: "text", text: "a long and stable prefix " + n, ...marker(ttl) });
  const plain = { type: "text", text: "the question" };
  const messages = (...content: unknown[]) => ({ model, messages: [{ role: "user", content }] });
  /** The facts and the quote: retention, reliable lifetime, write. */
  function check(body: unknown, seconds: number | null, selected?: unknown) {
    const { facts, actual } = quoteOf(r, "messages", body, selected);
    expect(actual).toEqual([seconds, seconds, ...rates, seconds === 300 ? short : seconds === 3600 ? long : null, 10, "per_use"]);
    return facts;
  }
  const withheld = { request_option: "cache:explicit" };

  it("keeps the last four breakpoints, first and last selected", () => {
    const first = block(0, "1h");
    const rest = [1, 2, 3, 4].map((n) => block(n, "5m"));
    const body = messages(first, ...rest);
    expect(check(body, null, first)).toEqual(withheld);
    expect(check(body, 300, rest[0])).toEqual({ ...withheld, cache_hint: "5m" });
    expect(check(body, 300, rest[3])).toEqual({ ...withheld, cache_hint: "5m" });
    expect(check(body, 300)).toEqual({ ...withheld, cache_hint: "5m" });
    // System blocks come first on the wire: the system prefix is the one discarded.
    const system = { model, system: [first], messages: [{ role: "user", content: rest }] };
    expect(check(system, null, first)).toEqual(withheld);
    expect(check(system, 300)).toEqual({ ...withheld, cache_hint: "5m" });
    // Four in all: the first is kept with its own TTL, and the request's TTLs are mixed.
    const four = messages(first, ...rest.slice(1));
    expect(check(four, 3600, first)).toEqual({ ...withheld, cache_hint: "1h" });
    expect(check(four, null)).toEqual(withheld);
    // A long first block and four short ones later: the hour is discarded, the request is short.
    const reversed = messages(block(0, "5m"), ...[1, 2, 3, 4].map((n) => block(n, "1h")));
    expect(check(reversed, 3600)).toEqual({ ...withheld, cache_hint: "1h" });
  });

  it("counts the automatic breakpoint in one of the four slots, once", () => {
    const first = block(0, "1h");
    const three = [1, 2, 3].map((n) => block(n, "5m"));
    // Unmarked input ends the request: the automatic breakpoint takes the fifth slot and the first is discarded.
    const spill = { ...messages(first, ...three, plain), ...marker("5m") };
    expect(check(spill, null, first)).toEqual(withheld);
    expect(check(spill, 300, three[0])).toEqual({ ...withheld, cache_hint: "5m" });
    expect(check(spill, 300)).toEqual({ ...withheld, cache_hint: "5m" });
    // The automatic breakpoint's own TTL decides the request where it differs.
    const hour = { ...messages(first, ...three, plain), ...marker("1h") };
    expect(check(hour, null)).toEqual(withheld);
    expect(check(hour, 300, three[2])).toEqual({ ...withheld, cache_hint: "5m" });
    // A string message is input too: it ends the request, so the automatic breakpoint is a fifth one.
    const string = { model, messages: [{ role: "user", content: [first, ...three] }, { role: "user", content: "next" }], ...marker() };
    expect(check(string, null, first)).toEqual(withheld);
    expect(check(string, 300)).toEqual({ ...withheld, cache_hint: "5m" });
    // A marked block that ends the input already is the automatic breakpoint: no extra slot, so the first is kept.
    const ending = { ...messages(first, ...three), ...marker("5m") };
    expect(check(ending, 3600, first)).toEqual({ ...withheld, cache_hint: "1h" });
    expect(check(ending, 300, three[2])).toEqual({ ...withheld, cache_hint: "5m" });
    expect(check(ending, null)).toEqual(withheld);
    // The two markers on the one breakpoint disagree: its TTL is unknown, the others keep theirs.
    const clash = { ...messages(first, ...three), ...marker("1h") };
    expect(check(clash, null, three[2])).toEqual(withheld);
    expect(check(clash, 300, three[1])).toEqual({ ...withheld, cache_hint: "5m" });
  });

  it("treats an omitted TTL as the documented 5m, never as an hour", () => {
    expect(check({ ...messages(block(1, "5m")), system: [block(0)] }, 300)).toEqual({ ...withheld, cache_hint: "5m" });
    expect(check({ ...messages(block(0), block(1, "5m")), ...marker() }, 300)).toEqual({ ...withheld, cache_hint: "5m" });
    expect(check({ ...messages(block(0, "5m")), ...marker() }, 300)).toEqual({ ...withheld, cache_hint: "5m" });
    expect(check({ ...messages(block(0), block(1)), ...marker() }, 300)).toEqual({ ...withheld, cache_hint: "none" });
    expect(check({ ...messages(block(1, "1h")), system: [block(0)] }, null)).toEqual(withheld);
    expect(check({ ...messages(block(0, "1h"), plain), ...marker() }, null)).toEqual(withheld);
  });

  it("withholds an ambiguous or unknown prefix and never activates a cache", () => {
    const first = block(0, "1h");
    const rest = [1, 2, 3, 4].map((n) => block(n, "5m"));
    // The same block discarded at the start and kept at the end.
    const twice = messages(first, ...rest.slice(0, 3), first);
    expect(check(twice, null, first)).toEqual(withheld);
    // A copy of a kept block, read from a serialised body, is the same prefix.
    expect(check(messages(first, ...rest.slice(0, 3)), 3600, JSON.parse(JSON.stringify(first)))).toEqual({ ...withheld, cache_hint: "1h" });
    expect(check(messages(first, ...rest), null, JSON.parse(JSON.stringify(first)))).toEqual(withheld);
    // A prefix that is not among the body's breakpoints.
    expect(check(messages(...rest.slice(0, 2)), null, block(9, "1h"))).toEqual(withheld);
    // A prefix supplied apart from a body with no marked block keeps its own TTL, as before.
    expect(check({}, 3600, block(9, "1h"))).toEqual({ ...withheld, cache_hint: "1h" });
    expect(check({ ...messages(plain), ...marker() }, 3600, block(9, "1h"))).toEqual({ ...withheld, cache_hint: "1h" });
    // An unreadable TTL anywhere leaves the kept breakpoints unknown, even for a valid selected prefix.
    expect(check(messages(block(0, "2h"), ...rest.slice(0, 2)), null, rest[1])).toEqual(withheld);
    expect(check({ ...messages(...rest.slice(0, 2), plain), ...marker("2h") }, null, rest[1])).toEqual(withheld);
    // An invalid marker on Messages is no observation at all.
    expect(check(messages({ ...plain, prompt_cache_breakpoint: { mode: "explicit" } }, rest[0]), null, rest[0])).toEqual({});
    // No breakpoint: the implicit cache, whatever unmarked block is selected.
    expect(check(messages(plain, { ...plain, text: "more" }), null, plain)).toEqual({ request_option: "cache:implicit", cache_hint: "none" });
    expect(check({ model, system: "a system prompt", messages: [{ role: "user", content: "hello" }] }, null))
      .toEqual({ request_option: "cache:implicit", cache_hint: "none" });
  });
});

// A selected block is the prefix that ends at it: the TTL of the kept breakpoint there, the automatic one where the
// block ends the input. Nothing for a discarded prefix, a block with no breakpoint, or an unknown or ambiguous one.
describe.each(models)("the selected prefix on every API for $model", ({ model, rates, short, long }) => {
  const r = reading(model);
  const withheld = { request_option: "cache:explicit" };
  const hourly = { ...withheld, cache_hint: "1h" };
  /** The facts, after checking the quote: retention, reliable lifetime, write. */
  function check(api: string, body: unknown, seconds: number | null, selected?: unknown) {
    const { facts, actual } = quoteOf(r, api, body, selected);
    expect(actual).toEqual([seconds, seconds, ...rates, seconds === 300 ? short : seconds === 3600 ? long : null, 10, "per_use"]);
    return facts;
  }
  const copy = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

  describe.each(["chat-completions", "responses"])("%s", (api) => {
    const chat = api === "chat-completions";
    const type = chat ? "text" : "input_text";
    const plain = (n: number) => ({ type, text: "an ordinary block " + n });
    const manual = (n: number) => ({ type, text: "a long and stable prefix " + n, prompt_cache_breakpoint: { mode: "explicit" } });
    const user = (...content: unknown[]) => ({ role: "user", content });
    const body = (options: Json | undefined, ...entries: unknown[]) =>
      ({ model, [chat ? "messages" : "input"]: entries, ...(options ? { prompt_cache_options: options } : {}) });
    const automatic = { mode: "implicit", ttl: "1h" };
    const manualOnly = { mode: "explicit", ttl: "1h" };
    const marks = [0, 1, 2, 3, 4].map(manual);
    const four = marks.slice(0, 4);

    it("keeps the last four breakpoints, each with the request's TTL", () => {
      const five = body(manualOnly, user(...marks));
      expect(check(api, five, null, marks[0])).toEqual(withheld);
      expect(check(api, five, 3600, marks[1])).toEqual(hourly);
      expect(check(api, five, 3600, marks[4])).toEqual(hourly);
      expect(check(api, five, 3600)).toEqual(hourly);
      // The automatic breakpoint after a plain block takes the fifth slot: the first prefix is discarded.
      const tail = plain(9);
      const spill = body(automatic, user(...four, tail));
      expect(check(api, spill, null, marks[0])).toEqual(withheld);
      expect(check(api, spill, 3600, marks[1])).toEqual(hourly);
      expect(check(api, spill, 3600, tail)).toEqual(hourly);
      expect(check(api, spill, 3600)).toEqual(hourly);
      // A marked block that ends the input is the automatic breakpoint already, so all four are kept.
      expect(check(api, body(automatic, user(...four)), 3600, marks[0])).toEqual(hourly);
      expect(check(api, body(manualOnly, user(...four)), 3600, marks[0])).toEqual(hourly);
      // Any later input ends the request instead: string content, or a tool's output.
      expect(check(api, body(automatic, user(...four), { role: "user", content: "next" }), null, marks[0])).toEqual(withheld);
      const output = chat ? { role: "tool", tool_call_id: "call_1", content: "done" } : { type: "function_call_output", call_id: "call_1", output: "done" };
      expect(check(api, body(automatic, user(...four), output), null, marks[0])).toEqual(withheld);
      expect(check(api, body(automatic, user(...four), output), 3600, marks[1])).toEqual(hourly);
    });

    it("binds the automatic breakpoint to the end of the input, and none to a middle block", () => {
      const middle = plain(5);
      const tail = plain(9);
      const mixed = (options: Json) => body(options, user(marks[0], middle, tail));
      expect(check(api, mixed(automatic), 3600, tail)).toEqual(hourly);
      expect(check(api, mixed(automatic), null, middle)).toEqual(withheld);
      expect(check(api, mixed(automatic), 3600, marks[0])).toEqual(hourly);
      expect(check(api, mixed(automatic), 3600)).toEqual(hourly);
      // Without automatic caching the plain end is no breakpoint, though the request has one TTL.
      expect(check(api, mixed(manualOnly), null, tail)).toEqual(withheld);
      expect(check(api, mixed(manualOnly), null, middle)).toEqual(withheld);
      expect(check(api, mixed(manualOnly), 3600)).toEqual(hourly);
      // A TTL alone activates the automatic breakpoint on Responses only: five breakpoints there, four on Chat.
      const ttlOnly = body({ ttl: "1h" }, user(...four, tail));
      expect(check(api, ttlOnly, chat ? 3600 : null, marks[0])).toEqual(chat ? hourly : withheld);
      expect(check(api, ttlOnly, chat ? null : 3600, tail)).toEqual(chat ? withheld : hourly);
      expect(check(api, ttlOnly, 3600)).toEqual(hourly);
    });

    it("places copies and withholds an ambiguous or unknown prefix", () => {
      expect(check(api, body(manualOnly, user(...four)), 3600, copy(marks[0]))).toEqual(hourly);
      expect(check(api, body(manualOnly, user(...marks)), null, copy(marks[0]))).toEqual(withheld);
      expect(check(api, body(automatic, user(marks[0], plain(9))), 3600, copy(plain(9)))).toEqual(hourly);
      // The same block discarded at the start and kept at the end, and a copy of it.
      const twice = body(manualOnly, user(...four, marks[0]));
      expect(check(api, twice, null, marks[0])).toEqual(withheld);
      expect(check(api, twice, null, copy(marks[0]))).toEqual(withheld);
      expect(check(api, twice, 3600, marks[3])).toEqual(hourly);
      // A prefix that is not on the wire, marked or not.
      expect(check(api, body(manualOnly, user(marks[0], marks[1])), null, manual(9))).toEqual(withheld);
      expect(check(api, body(automatic, user(plain(1))), null, plain(8))).toEqual(withheld);
      expect(check(api, body(automatic, user(plain(1))), null, "an ordinary block 1")).toEqual(withheld);
      // A prefix supplied apart from a body with no marked block keeps the request's TTL, as before.
      expect(check(api, body(automatic, user(plain(1))), 3600, manual(9))).toEqual(hourly);
      expect(check(api, body(manualOnly), 3600, manual(9))).toEqual(hourly);
      // No breakpoint: the implicit cache, whatever block is selected.
      expect(check(api, body(undefined, user(plain(1), plain(2))), null, plain(1)))
        .toEqual({ request_option: "cache:implicit", cache_hint: "none" });
    });

    if (chat) {
      it("gives every kept Chat breakpoint the final legacy marker's TTL", () => {
        const hour = { type, text: "legacy hour", ...marker("1h") };
        const five = { type, text: "legacy default", ...marker() };
        const omitted = { ...withheld, cache_hint: "none" };
        expect(check(api, body(undefined, user(hour, five)), 300, hour)).toEqual(omitted);
        expect(check(api, body(undefined, user(hour, five)), 300, five)).toEqual(omitted);
        expect(check(api, body({ ttl: "1h" }, user(five, hour)), 3600, five)).toEqual(hourly);
      });
      it("ends the input after a final message's tool calls", () => {
        const assistant = { role: "assistant", content: [marks[3]] };
        const call = { id: "call_1", type: "function", function: { name: "lookup", arguments: "{}" } };
        expect(check(api, body(automatic, user(...marks.slice(0, 3)), assistant), 3600, marks[0])).toEqual(hourly);
        expect(check(api, body(automatic, user(...marks.slice(0, 3)), { ...assistant, tool_calls: [call] }), null, marks[0])).toEqual(withheld);
      });
    } else {
      it("reads a string input as one block with no breakpoint", () => {
        const input = { model, input: "a whole prompt", prompt_cache_options: automatic };
        expect(check(api, input, 3600)).toEqual(hourly);
        expect(check(api, input, null, plain(1))).toEqual(withheld);
        expect(check(api, input, 3600, manual(9))).toEqual(hourly);
      });
    }
  });

  describe("messages", () => {
    const api = "messages";
    const hour = { type: "text", text: "a long and stable prefix", ...marker("1h") };
    const middle = { type: "text", text: "an ordinary block" };
    const tail = { type: "text", text: "the question" };
    const messages = (content: unknown[], ttl?: string) => ({ model, messages: [{ role: "user", content }], ...(ttl ? marker(ttl) : {}) });

    it("selects the automatic endpoint at the end of the input, never an unmarked middle block", () => {
      const short5 = messages([hour, middle, tail], "5m");
      expect(check(api, short5, 300, tail)).toEqual({ ...withheld, cache_hint: "5m" });
      expect(check(api, short5, 300, copy(tail))).toEqual({ ...withheld, cache_hint: "5m" });
      expect(check(api, short5, 3600, hour)).toEqual(hourly);
      expect(check(api, short5, null, middle)).toEqual(withheld);
      expect(check(api, short5, null)).toEqual(withheld);
      const long1 = messages([hour, middle, tail], "1h");
      expect(check(api, long1, 3600, tail)).toEqual(hourly);
      expect(check(api, long1, null, middle)).toEqual(withheld);
      expect(check(api, long1, 3600)).toEqual(hourly);
      // Without automatic caching neither plain block ends a prefix, though the request has a single TTL.
      const manualOnly = messages([hour, middle, tail]);
      expect(check(api, manualOnly, null, tail)).toEqual(withheld);
      expect(check(api, manualOnly, null, middle)).toEqual(withheld);
      expect(check(api, manualOnly, 3600, hour)).toEqual(hourly);
      expect(check(api, manualOnly, 3600)).toEqual(hourly);
    });

    it("withholds a plain block found in two places, or not on the wire, though the request has a single TTL", () => {
      expect(check(api, messages([hour, tail, tail], "1h"), null, tail)).toEqual(withheld);
      expect(check(api, messages([hour, tail, tail], "1h"), 3600)).toEqual(hourly);
      expect(check(api, messages([hour, middle, tail], "1h"), null, { type: "text", text: "elsewhere" })).toEqual(withheld);
      // A string message ends the input: the automatic endpoint is on it, not on the block before it.
      const string = { model, messages: [{ role: "user", content: [hour, middle] }, { role: "user", content: "next" }], ...marker("1h") };
      expect(check(api, string, null, middle)).toEqual(withheld);
      expect(check(api, string, 3600, hour)).toEqual(hourly);
      expect(check(api, string, 3600)).toEqual(hourly);
    });
  });

  it("leaves mainland China Qwen and other Alibaba entries alone, whatever is selected", () => {
    const tail = { type: "text", text: "the question" };
    const body = { messages: [{ role: "user", content: [{ type: "text", text: "a", ...marker("1h") }, tail] }], ...marker("1h") };
    for (const other of [reading(model, published("alibaba-cn").data), reading("glm-5.4")]) {
      for (const api of ["messages", "chat-completions", "responses"]) {
        expect(observeCacheBody(other, { api }, body, tail)).toEqual(observeCacheBody(other, { api }, body));
      }
    }
  });
});

describe("other APIs, entries and providers", () => {
  const first = { type: "text", text: "a", ...marker("1h") };
  const body = { messages: [{ role: "user", content: [first, ...[1, 2, 3, 4].map((n) => ({ type: "text", text: "b" + n, ...marker("5m") }))] }], ...marker("1h") };
  it("leaves mainland China Qwen and other Alibaba entries on their request controls", () => {
    const cn = published("alibaba-cn").data;
    for (const api of ["messages", "chat-completions", "responses"]) {
      expect(observeCacheBody(reading("qwen4-35b-a3b", cn), { api }, body, first)).toEqual({ cache_hint: "none" });
      expect(observeCacheBody(reading("glm-5.4"), { api }, body, first)).toEqual({ cache_hint: "none" });
    }
    expect(observeCacheBody(reading("qwen4-max", cn), { api: "messages" }, body, first)).toEqual({ cache_hint: "1h" });
  });
  it("reads Chat and Responses TTLs per request, not per breakpoint", () => {
    const options = { prompt_cache_options: { mode: "implicit", ttl: "1h" } };
    for (const api of ["chat-completions", "responses"]) {
      const manual = (n: number) => ({ type: api === "responses" ? "input_text" : "text", text: "c" + n, prompt_cache_breakpoint: { mode: "explicit" } });
      const many = { [api === "responses" ? "input" : "messages"]: [{ role: "user", content: [1, 2, 3, 4, 5].map(manual) }], ...options };
      expect(observeCacheBody(reading("qwen4-max"), { api }, many)).toEqual({ request_option: "cache:explicit", cache_hint: "1h" });
    }
  });
  it("keeps Meta's 24h retention a hint with no lifetime", () => {
    const meta = published("meta").data;
    for (const id of ["muse-ember-1.0", "muse-ember-1.1"]) for (const api of ["messages", "responses", "chat-completions"]) {
      const r = reading(id, meta);
      const q = evaluateReading(r, { at, api, ...observeCacheBody(r, { api }, { prompt_cache_retention: "24h" }) }, at);
      expect([q.retention_s, q.rely_on_s]).toEqual([null, null]);
    }
  });
});
