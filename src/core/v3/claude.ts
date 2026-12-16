import type { z } from "zod";
import { isObject } from "../merge.ts";
import { AnsweredAttempt, ClaudeTtl, type AccountForecast, type ReadingJSON } from "./contract.ts";
import { evaluateReading } from "./readings.ts";

export type Ttl = z.infer<typeof ClaudeTtl>;
export type Attempt = z.infer<typeof AnsweredAttempt>;
type AttemptKey = Pick<Attempt, "request_id" | "attempt_id" | "account" | "entry">;
type Forecast = z.infer<typeof AccountForecast>;
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

/** Observe only markers in the final Claude request for this attempt, in wire order. */
export function captureBlockTtls(body: unknown): Attempt["block_ttls"] {
  if (!isObject(body)) return null;
  const slots = [body, ...array(body.tools), ...array(body.system), ...array(body.messages)
    .flatMap((message) => isObject(message) ? array(message.content) : [])];
  return slots.flatMap((slot) => {
    if (!isObject(slot) || !Object.hasOwn(slot, "cache_control")) return [];
    const marker = slot.cache_control;
    if (!isObject(marker) || marker.type !== "ephemeral") return [null];
    return [Object.hasOwn(marker, "ttl") ? ClaudeTtl.safeParse(marker.ttl).data ?? null : "5m"];
  });
}

export function forecastClaudeBlock(forecast: Forecast, block: {
  ttl: Ttl | null;
  preserved: boolean;
  eligible: boolean | null;
  client_default: "claude:plan-default" | "claude:subagent-default" | null;
}): { cache_hint?: string; unknown_rewrite: boolean } {
  if (block.ttl && block.preserved) return { cache_hint: block.ttl, unknown_rewrite: false };
  if (!block.preserved || forecast.adds === null) return { unknown_rewrite: true };
  const addition = forecast.adds["cache.retention"];
  if (addition && block.eligible === null) return { unknown_rewrite: true };
  return { cache_hint: addition && block.eligible ? addition : block.client_default ?? "none", unknown_rewrite: false };
}

export function observeClaudeAnswer(attempt: AttemptKey & Pick<Attempt, "api" | "write_tokens">, observation: {
  body: unknown;
  credential_attributed: boolean;
  status: string | null;
  overage: string | null;
}): Attempt {
  const accepts = (value: string | null) => ["allowed", "allowed_warning"].includes(value?.trim().toLowerCase() ?? "");
  let billing_mode: Attempt["billing_mode"] = null;
  if (observation.credential_attributed) {
    if (accepts(observation.status)) billing_mode = "included";
    else if (observation.status?.trim().toLowerCase() === "rejected" && accepts(observation.overage)) billing_mode = "usage_credits";
  }
  return AnsweredAttempt.parse({ ...attempt, gateway_protocol: 3, billing_mode, block_ttls: captureBlockTtls(observation.body) });
}

/** Value usage from the answering attempt's receipt and the selected catalog snapshot. */
export function settleClaudeWrite(
  provider: string,
  reading: ReadingJSON,
  facts: Readonly<Record<string, unknown>>,
  generatedAt: string,
  answer: AttemptKey,
  receipt: Attempt,
  total: number | null,
) {
  const unknown = { settled_mode: null, billing: null, block_ttls: null, write_tokens: null, write_usd: null };
  if (
    answer.request_id !== receipt.request_id ||
    answer.attempt_id !== receipt.attempt_id ||
    answer.account !== receipt.account ||
    answer.entry !== receipt.entry ||
    receipt.entry !== `${provider}/${reading.model}`
  ) return unknown;
  const { block_ttls, billing_mode } = receipt;
  const actual = { ...facts, api: receipt.api, billing_mode };
  const billing = evaluateReading(reading, actual, generatedAt).billing;
  let write_tokens = receipt.write_tokens;
  if (total !== null && block_ttls?.length && block_ttls[0] !== null && block_ttls.every((ttl) => ttl === block_ttls[0])) {
    const ttl = block_ttls[0]!;
    const other = ttl === "5m" ? "1h" : "5m";
    if ((write_tokens?.[ttl] ?? total) === total && (write_tokens?.[other] ?? 0) === 0) {
      write_tokens = { "5m": 0, "1h": 0, [ttl]: total };
    }
  }
  let write_usd: number | null = write_tokens === null ? null : 0;
  for (const ttl of ClaudeTtl.options) {
    if (write_usd === null) break;
    const count = write_tokens?.[ttl];
    if (count === 0) continue;
    const rate = evaluateReading(reading, { ...actual, cache_hint: ttl }, generatedAt).price[3] ?? null;
    write_usd = count == null || rate === null ? null : write_usd + count * rate / 1_000_000;
  }
  return { settled_mode: billing_mode, billing, block_ttls, write_tokens, write_usd };
}
