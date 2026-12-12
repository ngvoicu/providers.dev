import { isObject, type JsonObject } from "../merge.ts";
import type { RequestFacts } from "./contract.ts";
import type { ModelReading } from "./readings.ts";
import { match } from "./rules.ts";

function atPointer(value: unknown, path: string): unknown {
  for (const part of path.split("/").slice(1)) {
    const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
    value = isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;
  }
  return value;
}

const implicit = { request_option: "cache:implicit", cache_hint: "none" } as const;
const explicit = { request_option: "cache:explicit" } as const;
const hint = (settings: JsonObject) => !Object.hasOwn(settings, "ttl") ? "none" :
  settings.ttl === "5m" || settings.ttl === "1h" ? settings.ttl : undefined;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const marked = (item: JsonObject) => Object.hasOwn(item, "cache_control") || Object.hasOwn(item, "prompt_cache_breakpoint");
/** The same JSON value, whatever the order of an object's keys: a prefix copied from the final body. */
const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, index) => same(item, b[index]));
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]));
};

/**
 * A Qwen4 breakpoint: the wire position of the input item whose end it marks (null for a prefix supplied apart from
 * the body), and the TTLs that set it.
 */
interface Breakpoint { at: number | null; hints: (string | undefined)[] }

/**
 * The TTL a breakpoint is cached with: "none" where every marker on it omits the TTL, else the one stated.
 * An omitted TTL is the documented default 5m, so an omitted and a 5m marker agree. Undefined = unknown or mixed.
 */
function ttlOf(hints: readonly (string | undefined)[]): string | undefined {
  if (hints.some((value) => value === undefined)) return undefined;
  const effective = new Set(hints.map((value) => value === "none" ? "5m" : value));
  if (effective.size !== 1) return undefined;
  return hints.every((value) => value === "none") ? "none" : [...effective][0];
}

/** The automatic breakpoint ends the input. A marked last item is that breakpoint already: no second slot. */
function addAutomatic(items: readonly unknown[], breakpoints: Breakpoint[], ttl: string | undefined): void {
  const end = items.length - 1;
  const last = breakpoints.at(-1);
  if (last && end >= 0 && last.at === end) last.hints.push(ttl);
  else breakpoints.push({ at: end, hints: [ttl] });
}

/**
 * Qwen4's breakpoints on all three APIs, given every input item and the breakpoints in wire order. A request keeps only
 * the last 4 breakpoints, the automatic one included. An earlier prefix is neither created nor renewed, so it has no
 * lifetime and no write. With no selected block, the request has a TTL only where every kept breakpoint has the same
 * one. A selected block has the TTL of the kept breakpoint at its end: the automatic one where it ends the input. A
 * discarded prefix, a block with no breakpoint and one not on the wire have none. The block itself counts, else a copy
 * of it read from the body, and a block found in several places must agree in all of them.
 */
function breakpointFacts(items: readonly unknown[], breakpoints: readonly Breakpoint[], block: unknown): Partial<RequestFacts> {
  if (!breakpoints.length) return implicit;
  // An unreadable TTL on any breakpoint leaves unknown which ones the request keeps.
  if (breakpoints.some(({ hints }) => hints.includes(undefined))) return explicit;
  const kept = breakpoints.slice(-4);
  let ttl: string | undefined;
  if (block === undefined || block === null) ttl = ttlOf(kept.flatMap(({ hints }) => hints));
  else if (isObject(block)) {
    const own = items.flatMap((item, at) => item === block ? [at] : []);
    const found: (number | null)[] = breakpoints.some(({ at }) => at === null) ? [null]
      : own.length ? own : items.flatMap((item, at) => isObject(item) && same(item, block) ? [at] : []);
    const outcomes = new Set(found.map((at) => {
      const point = kept.find((candidate) => candidate.at === at);
      return point && ttlOf(point.hints);
    }));
    if (found.length > 0 && outcomes.size === 1) [ttl] = outcomes;
  }
  return ttl ? { ...explicit, cache_hint: ttl } : explicit;
}

/**
 * Qwen4 on the Anthropic-compatible Messages API. Each `cache_control` marker is a breakpoint with its own TTL, in wire
 * order: the system blocks, then each message's content blocks. A top-level `cache_control` adds the automatic
 * breakpoint at the end of the input, unless a marked block already ends it.
 */
function messagesCache(body: JsonObject, block: unknown): Partial<RequestFacts> {
  // Each content block in wire order. A string system or message content is input with no breakpoint on it.
  const items: unknown[] = [];
  const add = (value: unknown) => { if (Array.isArray(value)) items.push(...value); else if (value !== undefined && value !== null) items.push(value); };
  add(body.system);
  for (const message of list(body.messages)) if (isObject(message)) add(message.content);
  const breakpoints: Breakpoint[] = [];
  for (const [at, item] of items.entries()) {
    if (!isObject(item) || !marked(item)) continue;
    const marker = item.cache_control;
    if (!isObject(marker) || marker.type !== "ephemeral") return {};
    breakpoints.push({ at, hints: [hint(marker)] });
  }
  const manual = breakpoints.length > 0;
  if (Object.hasOwn(body, "cache_control")) {
    const marker = body.cache_control;
    if (!isObject(marker) || marker.type !== "ephemeral") return {};
    addAutomatic(items, breakpoints, hint(marker));
  }
  // A caller can supply the observed prefix separately, with no marked block of the body to place it among: then it
  // and at most the automatic breakpoint are on the wire, and both are kept.
  if (isObject(block) && marked(block) && !manual) {
    const marker = block.cache_control;
    if (!isObject(marker) || marker.type !== "ephemeral") return {};
    breakpoints.unshift({ at: null, hints: [hint(marker)] });
  }
  return breakpointFacts(items, breakpoints, block);
}

// On Qwen4, "implicit" in prompt_cache_options puts an automatic breakpoint on the wire. Every breakpoint of a Chat or
// Responses request has the request's one TTL. With no breakpoint the implicit cache has no documented lifetime or
// write price.
function qwenCache(api: string | undefined, body: JsonObject, block: unknown): Partial<RequestFacts> {
  if (api === "messages") return messagesCache(body, block);
  const chat = api === "chat-completions";
  if (!chat && api !== "responses") return {};
  // Every input item in wire order. Only a content block carries a breakpoint. Any other input (string content, an item
  // with no content, a message's tool calls after its content) is null here: it only ends the input.
  const items: unknown[] = [];
  const input = chat ? body.messages : body.input;
  for (const entry of typeof input === "string" ? [input] : list(input)) {
    const content = isObject(entry) ? entry.content : undefined;
    if (Array.isArray(content) && content.length) items.push(...content);
    else items.push(null);
    if (chat && isObject(entry) && list(entry.tool_calls).length) items.push(null);
  }
  const markers = items.filter((item): item is JsonObject => isObject(item) && marked(item));
  // A caller can supply the observed prefix separately. Preserve wire order for Chat's last-marker rule.
  const supplied = isObject(block) && marked(block) && !markers.length;
  if (supplied) markers.push(block);

  const options = body.prompt_cache_options;
  if (options !== undefined && !isObject(options) && !(chat && options === null)) return {};
  const mode = options?.mode;
  if (mode !== undefined && mode !== "implicit" && mode !== "explicit") return {};
  // Only Responses defaults the mode to automatic when the options object is present.
  const automatic = mode === "implicit" || (!chat && options !== undefined && mode === undefined);
  if (!automatic && !markers.length) {
    // A TTL alone on Chat does not activate caching. Reserve "none" for an omitted field.
    return options && Object.hasOwn(options, "ttl") ? { request_option: "cache:implicit" } : implicit;
  }
  let legacy: JsonObject | undefined;
  let manual = false;
  for (const item of markers) {
    if (Object.hasOwn(item, "prompt_cache_breakpoint")) {
      const marker = item.prompt_cache_breakpoint;
      if (!isObject(marker) || marker.mode !== "explicit" || Object.hasOwn(marker, "ttl")) return {};
      if (!chat && !["input_file", "input_image", "input_text"].includes(String(item.type))) return {};
      manual = true;
    }
    if (Object.hasOwn(item, "cache_control")) {
      if (!chat || !isObject(item.cache_control) || item.cache_control.type !== "ephemeral") return {};
      legacy = item.cache_control;
    }
  }
  if (legacy && manual) return {};
  const ttl = hint(options && Object.hasOwn(options, "ttl") ? options : legacy ?? {});
  const breakpoints: Breakpoint[] = items.flatMap((item, at) => isObject(item) && marked(item) ? [{ at, hints: [ttl] }] : []);
  if (automatic) addAutomatic(items, breakpoints, ttl);
  if (supplied) breakpoints.unshift({ at: null, hints: [ttl] });
  return breakpointFacts(items, breakpoints, block);
}

/** Normalize an observed cacheable request/prefix. Leave the facts absent when the final body is unavailable. */
export function observeCacheBody(reading: ModelReading, facts: RequestFacts, body: unknown, block?: unknown): Partial<RequestFacts> {
  if (!isObject(body)) return {};
  if (reading.provider === "alibaba" && (reading.model === "qwen4-max" || reading.model === "qwen4-35b-a3b")) {
    return qwenCache(facts.api, body, block);
  }
  if (reading.provider === "vercel") {
    return {
      request_option: body.caching === "auto" ? "caching:auto" : "caching:other",
      cache_hint: typeof body.cache_ttl === "string" && body.cache_ttl !== "" ? body.cache_ttl : "none",
    };
  }
  if (reading.provider === "openai" && facts.api === "responses") {
    const ttl = atPointer(block, "/prompt_cache_breakpoint/ttl") ?? atPointer(body, "/prompt_cache_options/ttl");
    return { cache_hint: typeof ttl === "string" && ttl !== "" ? ttl : "none" };
  }
  const options = reading.controls["cache.retention"].options ?? [];
  const observed = [...options].sort((a, b) => b.settings.length - a.settings.length).find(({ when, settings }) => settings.length > 0 && match(when, facts) === true &&
    settings.every(({ location, scope, path, value }) => location === "body" && atPointer(scope === "request" ? body : block, path) === value));
  return { cache_hint: observed?.value ?? "none" };
}
