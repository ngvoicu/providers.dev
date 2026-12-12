import type { z } from "zod";
import { durationSeconds, type CacheEvaluation, type RetentionProfile } from "../cache.ts";
import type { Json } from "../merge.ts";
import type { RequestControl } from "../policy-contract.ts";
import { activePool, bindingPool, compareCodePoints, degradedClients, hitRateInside, poolDocumentedS, pooledLifetime, type Pooled } from "../pooled.ts";
import type { ModelExtension } from "../schema.ts";
import { durationId, scopesOf } from "./conditions.ts";
import { type Cache, type Control, type Option, type Predicate, type Profile } from "./contract.ts";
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

function predicates(control: RequestControl, condition: RequestControl["when"], apis: readonly string[], generatedAt: string): Predicate[] {
  return scopesOf(control.when, apis, generatedAt).flatMap((a) => scopesOf(condition, apis, generatedAt).flatMap((b) => {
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

/**
 * The request facts an option's settings put on the wire, where the contract names them: a top-level `caching` field
 * in the body is `request_option` "caching:auto" (its value "auto") or "caching:other" (src/core/v2/wire-facts.ts reads
 * the same field back from a request). The regime of the option holds only for a request that carries them: what the
 * option's `when` gives is where it may be asked for, its settings what the request then sends.
 */
function settingFacts(settings: readonly OptionJSON["settings"][number][]): Predicate {
  const caching = settings.find((setting) => setting.location === "body" && setting.scope === "request" && setting.path === "/caching");
  return caching ? { request_option: caching.value === "auto" ? "caching:auto" : "caching:other" } : {};
}

/**
 * Whether the request control is advisory: every option says so (`attributes.advisory`, authored with the source that
 * states it). A request an option does not hold for is not refused; it gets the control's default. So the default is
 * the regime of every request no option's regime takes, not only of a request that leaves the field out.
 */
const isAdvisory = (control: RequestControl | undefined): boolean =>
  (control?.options?.length ?? 0) > 0 && control!.options!.every((option) => option.attributes?.advisory === true);

export function cacheOf(provider: string, model: string, x: ModelExtension, apis: readonly string[], generatedAt: string) {
  const original = x.request_controls.items.find((item) => item.id === "cache.retention");
  const controls = projectControl(original, apis, generatedAt);
  const { lifetime, documented, evaluations } = x.cache;
  const noCache = documented.support === "unsupported";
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
  // An explicit cache can have a default TTL even when the ordinary implicit cache has none.
  const explicitDefault = original?.options?.find((option) => option.attributes?.explicit_default === true)?.value;
  const defaultId = typeof defaultValue === "string" ? hintId(defaultValue) : typeof explicitDefault === "string" ? null : short_profile;
  // The pooled lifetime of each retention kind (src/core/pooled.ts), worked out once over the kind's published runs;
  // each profile takes the pools of its own requests below. `active` = the runs in a pool, for the parity windows.
  const poolsOf = (kind: RetentionProfile): { pooled: Pooled; active: CacheEvaluation[] } => {
    const ofKind = evaluations.filter((run) => run.retention_profile === kind);
    return { pooled: pooledLifetime(ofKind, x.access, lifetime[kind].documented_s), active: activePool(ofKind, x.access).active };
  };
  const pooledOf: Record<RetentionProfile, ReturnType<typeof poolsOf>> = { short: poolsOf("short"), long: poolsOf("long") };
  for (const [id, { kind, nominal }] of kinds) {
    const reportId = kind === "short" ? short_profile : long_profile;
    const declaration = declared.find((item) => item.documented_as && hintId(item.documented_as) === id);
    const safe = x.safe[kind === "short" ? "cache_short" : "cache_long"];
    const selection = lifetime[kind];
    // A run or a pool of this kind belongs to the profile of the lifetime it asked for; one that asked none, to the
    // default profile (short) or the long one (long); one that asked a value no profile has, to the long one.
    const ofProfile = (value: string | null): boolean =>
      value ? hintId(value) === id || (id === long_profile && !kinds.has(hintId(value))) : id === (kind === "short" ? defaultId : long_profile);
    const runs = evaluations.filter((run) => run.retention_profile === kind && ofProfile(run.value));
    // The pool the profile's value rests on: the lowest pooled lifetime of its requests (`bindingPool`).
    const { pooled, active } = pooledOf[kind];
    const binding = bindingPool(pooled.pools.filter((pool) => ofProfile(pool.value)));
    const members = binding === null ? [] : active.filter((run) => binding.evaluation_ids.includes(run.id));
    // Only a client a side-by-side window proves lower gets a lifetime of its own (`degradedClients`); {} = none is.
    const through: ProfileJSON["through"] = binding ? degradedClients(active, binding, poolDocumentedS(binding.value, selection.documented_s)) : {};
    const measured_with = (binding?.clients ?? []).flatMap((client) => {
      const run = members.find((member) => member.client === client);
      return run ? [{ client, label: run.client_label, kind: run.client_kind }] : [];
    }).sort((a, b) => compareCodePoints(a.client, b.client));
    const pi = id === reportId ? x.pi?.values.find(({ field }) => field === `prompt_cache.${kind}`) : undefined;
    const primary = safe.source === "measured" || id !== reportId ? null : safe;
    const rely_on_s = binding?.safe_s ?? primary?.value ?? nominal;
    profiles[id] = {
      retention_s: nominal,
      rely_on_s,
      evaluation_count: runs.length,
      stamp: binding ? { source: "measured", date: binding.date } : {
        source: primary?.source ?? declaration?.source ?? null,
        date: primary?.date ?? declaration?.date ?? null,
      },
      documented: {
        documented: nominal ?? (id === reportId ? selection.documented_s : null),
        status: id === reportId ? selection.documented_status : null,
        pi: pi?.pi ?? null,
        pi_standing: pi?.standing ?? "silent",
      },
      measured_with, through,
      // One row per run of the profile with a lifetime, whatever its client kind; `counts`: the run is in the pool the
      // value rests on.
      checks: runs.flatMap((run) => run.lifetime_s !== null ? [{
        client: run.client, label: run.client_label, kind: run.client_kind, date: run.date,
        seconds: run.lifetime_s, counts: binding !== null && binding.evaluation_ids.includes(run.id),
        checks: run.results.reduce((sum, item) => sum + item.checks, 0),
        hits: run.results.reduce((sum, item) => sum + item.hits, 0),
        first_miss_s: run.first_miss_s,
        asked: run.parameter && run.value ? { parameter: run.parameter, value: run.value } : null,
      }] : []),
      hit_rate_inside: hitRateInside(binding),
    };
  }
  const regimes: Rule<string | null>[] = [];
  if (!noCache) {
    for (const option of controls.options ?? []) {
      if (!option.profile || !Object.hasOwn(profiles, option.profile)) continue;
      // Qwen's TTL only applies to an active breakpoint, even if a request carries a TTL field.
      // The omitted TTL follows the same API and activation guards as the chosen TTL.
      const when: Predicate = { ...option.when, ...settingFacts(option.settings) };
      if (typeof explicitDefault === "string") when.request_option = "cache:explicit";
      regimes.push({ when: { ...when, cache_hint: option.value }, value: option.profile });
      if (option.value === explicitDefault) regimes.push({ when: { ...when, cache_hint: "none" }, value: option.profile });
    }
    // An advisory control: every request no option's regime takes gets the default, whatever lifetime it asks for.
    const advisory = isAdvisory(original) && defaultId !== null && Object.hasOwn(profiles, defaultId);
    const controlledHints = new Set((controls.options ?? []).map((option) => option.profile));
    for (const id of advisory ? [] : kinds.keys()) {
      if (id === "implicit" || controlledHints.has(id) || !declared.some((item) => item.documented_as && hintId(item.documented_as) === id)) continue;
      regimes.push({ when: { cache_hint: id }, value: id });
    }
    // A profile's stamp is never pi.dev: pi.dev states no safe lifetime (src/core/safe.ts, `layPi`), and a declared
    // lifetime is providers.dev's or models.dev's.
    if (defaultId && Object.hasOwn(profiles, defaultId)) {
      const when = advisory ? {} : original?.support === "supported" || regimes.length > 0 ? { cache_hint: "none" } : {};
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
  return {
    controls,
    cache: {
      support: badge[documented.support], short_profile, long_profile, profiles,
      regimes: compileTable(regimes, generatedAt),
    } satisfies CacheJSON,
  };
}
