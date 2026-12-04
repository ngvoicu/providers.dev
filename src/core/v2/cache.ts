import type { z } from "zod";
import { durationSeconds, type RetentionProfile } from "../cache.ts";
import type { Json } from "../merge.ts";
import type { RequestControl } from "../policy-contract.ts";
import type { ModelExtension } from "../schema.ts";
import { durationId, scopesOf } from "./conditions.ts";
import { type Cache, type Comparison, type Control, type Option, type Predicate, type Profile } from "./contract.ts";
import { compileTable, intersect, pruneDate, type Rule } from "./rules.ts";

type CacheJSON = z.infer<typeof Cache>;
type OptionJSON = z.infer<typeof Option>;
type ControlJSON = z.infer<typeof Control>;
type ProfileJSON = z.infer<typeof Profile>;

const badge = { supported: "yes", unsupported: "no", unknown: "unknown" } as const;
const valueOf = (value: Json): string | null =>
  typeof value === "string" && value !== "" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : null;

const hintId = (hint: string): string => {
  const seconds = durationSeconds(hint);
  return seconds === undefined ? hint : durationId(seconds);
};

export function comparison(documented: number | null, status: z.infer<typeof Comparison>["status"], safe: ModelExtension["safe"]["cache_short"], pi?: number | null): z.infer<typeof Comparison> {
  const statement = safe.sources.find(({ source }) => source === "pi.dev");
  return {
    documented, status, pi: pi ?? statement?.value ?? null,
    pi_standing: !statement ? (pi == null ? "silent" : "not_compared")
      : safe.source === "pi.dev" ? "only"
        : safe.value === null ? "not_compared"
          : statement.value === safe.value ? "agrees" : "differs",
  };
}

function predicates(control: RequestControl, condition: RequestControl["when"], apis: readonly string[], generatedAt: string): Predicate[] {
  return scopesOf(control.when, apis).flatMap((a) => scopesOf(condition, apis).flatMap((b) => {
    if (a.fields.length || b.fields.length || a.write || b.write) return [];
    const result = intersect(a.when, b.when);
    const when = result && pruneDate(result, generatedAt);
    return when ? [when] : [];
  }));
}

export function projectControl(control: RequestControl | undefined, apis: readonly string[], generatedAt: string): ControlJSON {
  if (!control) return { support: "unknown", default: [], options: null };
  if (control.support === "unsupported") return { support: "unsupported", default: [], options: [] };
  const options = control.options?.flatMap((option): OptionJSON[] => {
    const value = valueOf(option.value);
    if (value === null) return [];
    const optionSettings = option.settings ?? control.bindings?.map((binding) => ({ ...binding, value: option.value })) ?? [];
    const encoded = optionSettings.every((setting) => setting.scope !== null);
    const settings = encoded && control.conditions.length === 0 && apis.length > 0
      ? optionSettings.flatMap((setting) => setting.scope === null ? [] : [{ ...setting, scope: setting.scope }]) : [];
    return predicates(control, option.when, apis, generatedAt).map((when) => ({
      value, when, settings, profile: control.id === "cache.retention" ? hintId(value) : null,
    }));
  }) ?? null;
  const fallback = control.default && valueOf(control.default.value);
  const defaults = fallback ? predicates(control, null, apis, generatedAt).map((when) => ({ when, value: fallback })) : [];
  return { support: control.support, default: defaults, options };
}

export const isVercelFable = (provider: string, model: string): boolean => provider === "vercel" && model === "anthropic/claude-fable-5.2";

export function cacheOf(provider: string, model: string, x: ModelExtension, apis: readonly string[], generatedAt: string) {
  const original = x.request_controls.items.find((item) => item.id === "cache.retention");
  const controls = projectControl(original, apis, generatedAt);
  const { lifetime, documented, evaluations } = x.cache;
  const noCache = documented.support === "unsupported";
  const vercel = isVercelFable(provider, model);
  const profiles: CacheJSON["profiles"] = {};
  const kinds = new Map<string, { kind: RetentionProfile; nominal: number | null }>();
  const declared = lifetime.lifetimes.filter((item) => item.basis === "documented");
  for (const item of declared) {
    if (item.documented_as) kinds.set(hintId(item.documented_as), { kind: item.retention_profile, nominal: item.lifetime_s });
  }
  for (const option of original?.options ?? []) {
    const value = valueOf(option.value);
    const kind = option.attributes?.profile;
    const nominal = option.attributes?.retention_s;
    if (value !== null && (kind === "short" || kind === "long")) {
      kinds.set(hintId(value), { kind, nominal: typeof nominal === "number" ? nominal : null });
    }
  }
  if (vercel) kinds.set("1h", { kind: "long", nominal: 3600 });
  for (const kind of ["short", "long"] as const) {
    const safe = x.safe[kind === "short" ? "cache_short" : "cache_long"];
    if (![...kinds.values()].some((item) => item.kind === kind) && (safe.value !== null || (kind === "short" && documented.support === "supported"))) {
      const implicit = kind === "short" && !noCache;
      kinds.set(implicit ? "implicit" : kind, { kind, nominal: noCache ? 0 : null });
    }
  }
  const short_profile = [...kinds].find(([, item]) => item.kind === "short")?.[0] ?? null;
  const long_profile = [...kinds].find(([, item]) => item.kind === "long")?.[0] ?? null;
  const defaultValue = original?.default?.value;
  const defaultId = typeof defaultValue === "string" ? hintId(defaultValue) : short_profile;
  for (const [id, { kind, nominal }] of kinds) {
    const reportId = kind === "short" ? short_profile : long_profile;
    const declaration = declared.find((item) => item.documented_as && hintId(item.documented_as) === id);
    const safe = x.safe[kind === "short" ? "cache_short" : "cache_long"];
    const selection = lifetime[kind];
    const items = lifetime.lifetimes.filter((item) => item.basis === "measured" && item.retention_profile === kind &&
      (item.value ? hintId(item.value) === id || (id === long_profile && !kinds.has(hintId(item.value))) : id === (kind === "short" ? defaultId : long_profile)));
    const runs = evaluations.filter((run) => run.retention_profile === kind &&
      (run.value ? hintId(run.value) === id || (id === long_profile && !kinds.has(hintId(run.value))) : id === (kind === "short" ? defaultId : long_profile)));
    const through: ProfileJSON["through"] = Object.fromEntries([...new Set(items.flatMap(({ client }) => client ? [client] : []))].map((client) => {
      const best = items.filter((item) => item.client === client)
        .sort((a, b) => a.lifetime_s - b.lifetime_s || (b.date ?? "").localeCompare(a.date ?? ""))[0]!;
      return [client, best.lifetime_s];
    }));
    const measured = new Map(items.flatMap((item) => item.chosen && item.client !== null
      ? [[item.client, { client: item.client, label: item.client_label, kind: item.client_kind }] as const] : []));
    const winning = items.filter(({ chosen }) => chosen)
      .sort((a, b) => a.lifetime_s - b.lifetime_s || (b.date ?? "").localeCompare(a.date ?? ""))[0];
    const approvedHour = vercel && id === "1h";
    const primary = safe.source === "measured" || id !== reportId ? null : safe;
    const rely_on_s = winning?.lifetime_s ?? primary?.value ?? nominal;
    profiles[id] = {
      retention_s: nominal,
      rely_on_s,
      evaluation_count: runs.length,
      stamp: {
        source: winning ? "measured" : primary?.source ?? declaration?.source ?? (approvedHour ? "provider-docs" : null),
        date: winning?.date ?? primary?.date ?? declaration?.date ?? (approvedHour ? "2026-12-04" : null),
      },
      documented: comparison(nominal ?? (id === reportId ? selection.documented_s : null), id === reportId ? selection.documented_status : null, safe),
      measured_with: [...measured.values()], through,
      checks: runs.flatMap((run) => run.client_kind === "proxy" && run.lifetime_s !== null ? [{
        client: run.client, label: run.client_label, kind: run.client_kind, date: run.date,
        seconds: run.lifetime_s, counts: run.counts,
        checks: run.results.reduce((sum, item) => sum + item.checks, 0),
        hits: run.results.reduce((sum, item) => sum + item.hits, 0),
        first_miss_s: run.first_miss_s,
        asked: run.parameter && run.value ? { parameter: run.parameter, value: run.value } : null,
      }] : []),
    };
  }
  const regimes: Rule<string | null>[] = [];
  if (!noCache) {
    for (const option of controls.options ?? []) {
      if (!option.profile || !Object.hasOwn(profiles, option.profile)) continue;
      regimes.push({ when: { ...option.when, cache_hint: option.value }, value: option.profile });
    }
    const controlledHints = new Set((controls.options ?? []).map((option) => option.profile));
    for (const id of kinds.keys()) {
      if (id === "implicit" || controlledHints.has(id) || !declared.some((item) => item.documented_as && hintId(item.documented_as) === id)) continue;
      regimes.push({ when: { cache_hint: id }, value: id });
    }
    if (defaultId && Object.hasOwn(profiles, defaultId) && profiles[defaultId]!.stamp.source !== "pi.dev") {
      const when = original?.support === "supported" || regimes.length > 0 ? { cache_hint: "none" } : {};
      regimes.push({ when, value: defaultId });
    }
  }
  if (provider === "openai" && apis.includes("responses")) {
    controls.options = controls.options?.map((option) => ({ ...option, when: { ...option.when, api: "responses" } })) ?? null;
  }
  if ((provider === "anthropic" || provider === "claude-subscription") && apis.includes("messages")) {
    controls.options = controls.options?.map((option) => ({ ...option, when: { ...option.when, api: "messages" } })) ?? null;
    for (const row of regimes) row.when.api = "messages";
  }
  if (provider === "claude-subscription") {
    for (const client of original?.client_defaults ?? []) {
      if (client.client !== "claude-code") continue;
      for (const rule of client.rules) {
        const value = valueOf(rule.value);
        if (!value || !Object.hasOwn(profiles, value)) continue;
        regimes.push({ when: {
          api: "messages", cache_hint: rule.requests === "main_conversation" ? "claude:plan-default" : "claude:subagent-default",
          ...(rule.billing === "any" ? {} : { billing_mode: rule.billing === "included_usage" ? "included" : "usage_credits" }),
        }, value });
      }
    }
  }
  if (vercel) {
    const option: OptionJSON = {
      value: "1h", profile: "1h", when: { api: "responses" },
      settings: [
        { location: "body", path: "/caching", scope: "request", value: "auto" },
        { location: "body", path: "/cache_ttl", scope: "request", value: "1h" },
      ],
    };
    Object.assign(controls, { support: "supported", default: [{ when: {}, value: "5m" }], options: [option] });
    regimes.splice(0, regimes.length, { when: { api: "responses", request_option: "caching:auto", cache_hint: "1h" }, value: "1h" }, { when: {}, value: "5m" });
  }
  return {
    controls,
    cache: {
      support: badge[documented.support], short_profile, long_profile, profiles,
      regimes: compileTable(regimes, generatedAt),
    } satisfies CacheJSON,
  };
}
