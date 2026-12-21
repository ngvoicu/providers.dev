import { durationSeconds } from "../cache.ts";
import { isObject, type Json } from "../merge.ts";
import { covers } from "../policies.ts";
import type { Condition } from "../policy-contract.ts";
import { Day, type Predicate } from "./contract.ts";
import { intersect } from "./rules.ts";
import { isInstant } from "./select.ts";

export interface Scope {
  when: Predicate;
  fields: string[];
  write?: string;
}

const scope = (when: Predicate = {}, fields: string[] = []): Scope => ({ when, fields });
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const allDays = [1, 2, 3, 4, 5, 6, 7];

function combine(a: Scope, b: Scope): Scope[] {
  const when = intersect(a.when, b.when);
  if (!when || (a.write && b.write && a.write !== b.write)) return [];
  const write = a.write ?? b.write;
  return [{ when, fields: [...new Set([...a.fields, ...b.fields])].sort(), ...(write ? { write } : {}) }];
}

function unknownFields(value: Json): string[] {
  return isObject(value) ? Object.keys(value).sort() : ["predicate"];
}

function fieldNames(condition: Condition): string[] {
  if (condition.kind === "unknown") return unknownFields(condition.raw);
  if (condition.kind === "predicate") return [condition.field.replace(/^request\./, "")];
  if (condition.kind === "not") return fieldNames(condition.condition);
  return condition.conditions.flatMap(fieldNames);
}

export function endpointApi(endpoint: string, apis: readonly string[]): string | null {
  if (apis.includes(endpoint)) return endpoint;
  const name = endpoint.split("/").at(-1)?.replaceAll("_", "-");
  if (name === "completions" && endpoint.includes("/chat/") && apis.includes("chat-completions")) return "chat-completions";
  return name !== undefined && apis.includes(name) ? name : null;
}

function laterDay(date: string): string {
  return new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10);
}

function outsideWindows(scopes: Scope[]): Scope[] | undefined {
  const windows = scopes.flatMap(({ when, write }) =>
    !write && Object.keys(when).length === 1 && when.utc_window ? [when.utc_window] : []);
  if (windows.length !== scopes.length || windows.length === 0) return;
  const minutes = [...new Set([0, 1440, ...windows.flatMap(({ start, end }) => [start, end])])].sort((a, b) => a - b);
  // Outside every window the negated condition holds even when a holiday is unknown.
  // Inside a window, preserve that uncertainty. Mixed or overlapping alternatives
  // with different unresolved facts cannot be inverted independently.
  const unresolved = scopes.filter(({ fields }) => fields.length > 0);
  if (unresolved.length && scopes.some(({ fields }) => fields.length !== 1 || fields[0] !== "holiday")) return;
  const outside = minutes.slice(0, -1).flatMap((start, i) => {
    const days = allDays.filter((day) => !windows.some((window) => window.days.includes(day) && window.start <= start && start < window.end));
    return days.length > 0 ? [scope({ utc_window: { days, start, end: minutes[i + 1]! } })] : [];
  });
  return [...outside, ...unresolved];
}

/** Translate source conditions into ordered alternatives and keep the supported conjuncts of unresolved conditions. */
export function scopesOf(condition: Condition | null, apis: readonly string[] = [], generatedAt?: string): Scope[] {
  if (condition === null) return [scope()];
  if (condition.kind === "all" || condition.kind === "any") {
    const children = condition.conditions.map((child) => scopesOf(child, apis, generatedAt));
    return condition.kind === "any" ? children.flat()
      : children.reduce((left, right) => left.flatMap((a) => right.flatMap((b) => combine(a, b))), [scope()]);
  }
  if (condition.kind === "unknown") return [scope({}, unknownFields(condition.raw))];
  if (condition.kind === "not") {
    const inner = condition.condition;
    if (inner.kind === "predicate" && inner.field === "request.batch" && inner.op === "eq" && typeof inner.value === "boolean") {
      return [scope({ batch: !inner.value })];
    }
    // The pinned OpenAI and Vertex catalogs distinguish global and regional billing.
    if (inner.kind === "predicate" && inner.field === "request.region" && inner.op === "eq" && inner.value === "global") {
      return [scope({ region: "regional" })];
    }
    return outsideWindows(scopesOf(inner, apis, generatedAt)) ?? [scope({}, fieldNames(inner))];
  }
  if (condition.kind !== "predicate") return [scope({}, fieldNames(condition))];
  const { field, op, value } = condition;
  const unsupported = [scope({}, fieldNames(condition))];
  if (field === "request.context_tokens" && (op === "gt" || op === "gte") && typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return [scope(value === 0 && op === "gte" ? {} : { context_tokens_gt: op === "gt" ? value : value - 1 })];
  }
  if (field === "request.date" && typeof value === "string") {
    if (Day.safeParse(value).success) {
      if (op === "lt" || op === "lte") return [scope({ date_range: { from: null, until: op === "lt" ? value : laterDay(value) } })];
      if (op === "gte" || op === "gt") return [scope({ date_range: { from: op === "gte" ? value : laterDay(value), until: null } })];
      if (op === "eq") return [scope({ date_range: { from: value, until: laterDay(value) } })];
    }
    // Preserve DateRange's YYYY-MM-DD wire contract: pre-prune elapsed UTC instants against generatedAt,
    // and compile future whole-minute lt/gte instants using existing date_range + utc_window predicates.
    if (isInstant(value)) {
      const valMs = Date.parse(value);
      if (generatedAt !== undefined && isInstant(generatedAt)) {
        const genMs = Date.parse(generatedAt);
        if ((op === "lt" && valMs <= genMs) || ((op === "lte" || op === "eq") && valMs < genMs)) return [];
        if ((op === "gte" && valMs <= genMs) || (op === "gt" && valMs < genMs)) return [scope()];
      }
      if ((op === "lt" || op === "gte") && valMs % 60_000 === 0) {
        const day = value.slice(0, 10);
        const instant = new Date(valMs);
        const minute = instant.getUTCHours() * 60 + instant.getUTCMinutes();
        if (minute === 0) {
          return [scope({ date_range: op === "lt" ? { from: null, until: day } : { from: day, until: null } })];
        }
        return op === "lt"
          ? [
              scope({ date_range: { from: null, until: day } }),
              scope({ date_range: { from: day, until: laterDay(day) }, utc_window: { days: allDays, start: 0, end: minute } }),
            ]
          : [
              scope({ date_range: { from: day, until: laterDay(day) }, utc_window: { days: allDays, start: minute, end: 1440 } }),
              scope({ date_range: { from: laterDay(day), until: null } }),
            ];
      }
    }
  }
  if (field === "request.utc_hours" && typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    const minute = Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
    if (op === "gte") return [scope({ utc_window: { days: allDays, start: minute, end: 1440 } })];
    if (op === "lt") return minute === 0 ? [] : [scope({ utc_window: { days: allDays, start: 0, end: minute } })];
  }
  if (field === "request.utc_days" && op === "in" && Array.isArray(value) && value.every((day) => typeof day === "string" && DAYS.includes(day))) {
    const days = [...new Set(value.map((day) => DAYS.indexOf(day as string) + 1))].sort();
    return days.length > 0 ? [scope({ utc_window: { days, start: 0, end: 1440 } })] : [];
  }
  if (field === "cache.mode" && op === "eq" && (value === "explicit" || value === "implicit")) return [scope({ request_option: `cache:${value}` })];
  if (field === "cache.retention_s" && op === "eq" && typeof value === "number") return [{ ...scope(), write: durationId(value) }];
  if (field === "cache.retention_value" && op === "eq" && typeof value === "string") return [{ ...scope(), write: value }];
  if (field === "request.batch" && op === "eq" && typeof value === "boolean") return [scope({ batch: value })];
  const values = op === "in" && Array.isArray(value) ? value : op === "eq" ? [value] : [];
  if (values.length > 0 && values.every((item) => typeof item === "string" && item !== "")) {
    const names = values as string[];
    if (field === "request.region") return names.map((region) => scope({ region }));
    if (field === "request.service_tier") return names.map((service_tier) => scope({ service_tier }));
    if (field === "request.endpoint") return names.flatMap((name) => {
      const api = endpointApi(name, apis);
      return api ? [scope({ api })] : unsupported;
    });
  }
  return unsupported;
}

export function durationId(seconds: number): string {
  if (seconds > 0 && seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds > 0 && seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

/** Apply a conditioned write only to its named key, leaving other cache profiles independent. */
export function writeMatches(key: string, write: string | undefined): boolean {
  if (write === undefined || key === write) return true;
  const seconds = durationSeconds(key);
  return seconds !== undefined && seconds === durationSeconds(write);
}

export function meterMatches(pattern: string, meter: string): boolean {
  // A generic token multiplier does not establish a different per-search charge.
  return (meter !== "web_search" || pattern === meter) && covers(pattern, meter);
}
