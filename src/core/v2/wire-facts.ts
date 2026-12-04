import { isObject } from "../merge.ts";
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

/** Normalize an observed cacheable request/prefix. Leave the facts absent when the final body is unavailable. */
export function observeCacheBody(reading: ModelReading, facts: RequestFacts, body: unknown, block?: unknown): Partial<RequestFacts> {
  if (!isObject(body)) return {};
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
