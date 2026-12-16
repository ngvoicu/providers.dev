import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Facts, One, ProviderReadings } from "../src/core/v3/contract.ts";
import { evaluateReading } from "../src/core/v3/readings.ts";
import { observeCacheBody } from "../src/core/v3/wire-facts.ts";
import { ROOT } from "./helpers.ts";

const published = (provider: string) => One(ProviderReadings).parse(
  JSON.parse(readFileSync(join(ROOT, "data/published/v3/readings", provider + ".json"), "utf8")),
);
const { data, meta: { generated_at: at } } = published("alibaba");
const automatic = (api: string, ttl = {}) => api === "messages"
  ? { cache_control: { type: "ephemeral", ...ttl } }
  : { prompt_cache_options: { mode: "implicit", ...ttl } };
const manual = (api: string) => api === "messages" ? { type: "text", text: "prefix", ...automatic(api) } :
  { type: api === "responses" ? "input_text" : "text", text: "prefix", prompt_cache_breakpoint: { mode: "explicit" } };
const payload = (api: string, ...content: unknown[]) => ({
  [api === "responses" ? "input" : "messages"]: [{ role: "user", content }],
});

describe.each([
  { model: "qwen4-max", rates: [1.50, 4.50, 0.075], short: 1.875, long: 3 },
  { model: "qwen4-35b-a3b", rates: [0.06, 0.36, 0.003], short: 0.075, long: 0.12 },
])("International Qwen4 final request for $model", ({ model, rates, short, long }) => {
  const reading = data.readings.find((r) => r.model === model)!;
  function check(api: string, body: unknown, seconds: number | null, block?: unknown) {
    const observed = Facts.parse(observeCacheBody("alibaba", reading, { api }, body, block));
    const quote = evaluateReading(reading, { at, api, ...observed }, at);
    expect(quote).toMatchObject({
      retention_s: seconds, rely_on_s: seconds,
      price: [...rates, seconds === 300 ? short : seconds === 3600 ? long : null],
    });
    return observed;
  }
  it.each(["chat-completions", "responses", "messages"])("reads automatic and manual breakpoints on %s", (api) => {
    const base = payload(api, { type: api === "responses" ? "input_text" : "text", text: "prefix" });
    const omitted = { request_option: "cache:explicit", cache_hint: "none" };
    expect(check(api, { ...base, ...automatic(api) }, 300)).toEqual(omitted);
    expect(check(api, payload(api, manual(api)), 300)).toEqual(omitted);
    expect(check(api, {}, 300, manual(api))).toEqual(omitted);
    for (const ttl of ["5m", "1h"]) {
      expect(check(api, { ...base, ...automatic(api, { ttl }) }, ttl === "5m" ? 300 : 3600))
        .toEqual({ request_option: "cache:explicit", cache_hint: ttl });
    }
    expect(check(api, base, null)).toEqual({ request_option: "cache:implicit", cache_hint: "none" });
    expect(check(api, null, null)).toEqual({});
    for (const ttl of ["none", "", null, "2h", 300]) {
      expect(check(api, automatic(api, { ttl }), null)).toEqual({ request_option: "cache:explicit" });
    }
    for (const missing of [{ api, request_option: "cache:explicit" }, { api, cache_hint: "5m" },
      { api, cache_hint: "none" }, { api, cache_hint: "1h", request_option: "cache:implicit" },
      { cache_hint: "none", request_option: "cache:explicit" }]) {
      expect(evaluateReading(reading, { at, ...missing }, at)).toMatchObject({ retention_s: null, price: [...rates, null] });
    }
  });
  it("uses only documented mode defaults and Chat's final legacy marker", () => {
    const chat = "chat-completions";
    const ttlOnly = { prompt_cache_options: { ttl: "1h" } };
    expect(check(chat, ttlOnly, null)).toEqual({ request_option: "cache:implicit" });
    check("responses", ttlOnly, 3600);
    for (const api of [chat, "responses"]) {
      const options = { prompt_cache_options: { mode: "explicit", ttl: "1h" } };
      check(api, options, null);
      check(api, { ...payload(api, manual(api)), ...options }, 3600);
      check(api, { prompt_cache_options: { mode: "unknown", ttl: "5m" } }, null);
    }
    const hour = automatic("messages", { ttl: "1h" });
    const five = automatic("messages");
    check(chat, payload(chat, five, hour), 3600);
    check(chat, payload(chat, hour, five), 300);
    check(chat, { ...payload(chat, hour), prompt_cache_options: { ttl: "5m" } }, 300);
    check(chat, payload(chat, manual(chat), five), null);
    check("responses", payload("responses", hour), null);
    check("responses", payload("responses", { ...manual("responses"), type: "output_text" }), null);
    check("unknown", automatic(chat), null);
    expect(observeCacheBody("alibaba", reading, {}, automatic(chat))).toEqual({});
  });
  it("requires a selected prefix for mixed Messages TTLs", () => {
    const hour = { type: "text", text: "prefix", ...automatic("messages", { ttl: "1h" }) };
    const five = manual("messages");
    const mixed = { system: [hour], ...payload("messages", five) };
    check("messages", mixed, null);
    check("messages", mixed, 300, five);
    check("messages", mixed, 3600, hour);
    check("messages", { cache_control: { type: "unknown" } }, null);
  });
});

it("keeps other Alibaba and mainland China observations on their own controls", () => {
  const body = automatic("chat-completions", { ttl: "1h" });
  const cn = published("alibaba-cn").data.readings.find((r) => r.model === "qwen4-max")!;
  const glm = data.readings.find((r) => r.model === "glm-5.4")!;
  expect(observeCacheBody("alibaba-cn", cn, { api: "chat-completions" }, body)).toEqual({ cache_hint: "1h" });
  expect(observeCacheBody("alibaba", glm, { api: "chat-completions" }, body)).toEqual({ cache_hint: "none" });
});
