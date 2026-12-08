import type { z } from "zod";
import { durationSeconds, type CacheEvaluation, type CacheLifetimeItem, type RetentionProfile } from "../cache.ts";
import type { Json } from "../merge.ts";
import type { RequestControl } from "../policy-contract.ts";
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

export const isVercelFable = (provider: string, model: string): boolean => provider === "vercel" && model === "anthropic/claude-fable-5.2";

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Validated `YYYY-MM-DD` calendar day, or `null` when absent or unparseable. */
function isoDay(value: string | null): string | null {
  if (value === null || !ISO_DAY.test(value)) return null;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return Number.isNaN(parsed) || new Date(parsed).toISOString().slice(0, 10) !== value ? null : value;
}

const isQualifyingProof = (proof: NonNullable<CacheEvaluation["proof"]>): boolean =>
  proof.met || (proof.reasons.length > 0 && proof.reasons.every((reason) => reason.startsWith("client_missing:")));

const noMissAtOrBelow = (evaluation: CacheEvaluation, itemLifetimeS: number, targetS: number): boolean =>
  evaluation.first_miss_s !== null
    ? evaluation.first_miss_s > targetS
    : itemLifetimeS > 0 && evaluation.lifetime_s !== null && evaluation.lifetime_s > 0;

/**
 * Filter one client's standing measured items for a profile before taking `Math.min`.
 *
 * Every standing item is kept except when an item `d` is strictly superseded by another standing
 * item `q` of the same `(profile, client)` satisfying all four conditions:
 * 1. `q` individually qualifies (at least one resolved evaluation, every evaluation has non-null
 *    `proof` with `proof.met` or non-empty `proof.reasons` containing only `client_missing:`).
 * 2. `d` does not individually qualify (none of its evaluations qualifies), and every evaluation
 *    of `d` resolves with non-null `proof` metadata (unlabelled `proof: null` items are kept).
 * 3. Both `d.date` and `q.date` are valid ISO `YYYY-MM-DD` dates with `d.date < q.date`.
 * 4. `d` has at least one evaluation, and every evaluation of `d` recorded no miss at or below
 *    `q.lifetime_s` (`first_miss_s > q.lifetime_s`, or `first_miss_s === null` with `lifetime_s > 0`).
 *
 * Because every qualifying `q` is retained, the resulting minimum never exceeds `q.lifetime_s` and
 * therefore never rises to or past any miss recorded by a dropped item.
 */
function activeClientItems(
  clientItems: readonly CacheLifetimeItem[],
  evalById: ReadonlyMap<string, CacheEvaluation>,
): readonly CacheLifetimeItem[] {
  if (clientItems.length <= 1) return clientItems;
  const inspected = clientItems.map((item) => {
    const day = isoDay(item.date);
    const resolved = item.evaluation_ids.map((id) => evalById.get(id));
    const complete = resolved.length > 0 && resolved.every((ev): ev is CacheEvaluation => ev !== undefined && ev.proof !== null);
    const evals = complete ? resolved : null;
    const qualifies = evals !== null && evals.every((ev) => isQualifyingProof(ev.proof!));
    const hasAnyQualifying = evals !== null && evals.some((ev) => isQualifyingProof(ev.proof!));
    return { item, day, evals, qualifies, hasAnyQualifying };
  });
  const qualifiers = inspected.filter((entry) => entry.qualifies && entry.day !== null);
  if (qualifiers.length === 0) return clientItems;
  return inspected
    .filter((d) => {
      if (d.hasAnyQualifying || d.evals === null || d.day === null) return true;
      const superseded = qualifiers.some((q) =>
        q.item !== d.item &&
        d.day! < q.day! &&
        d.evals!.every((ev) => noMissAtOrBelow(ev, d.item.lifetime_s, q.item.lifetime_s)),
      );
      return !superseded;
    })
    .map((entry) => entry.item);
}

export function cacheOf(provider: string, model: string, x: ModelExtension, apis: readonly string[], generatedAt: string) {
  const original = x.request_controls.items.find((item) => item.id === "cache.retention");
  const controls = projectControl(original, apis, generatedAt);
  const { lifetime, documented, evaluations } = x.cache;
  const evalById = new Map(evaluations.map((run) => [run.id, run]));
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
      const best = [...activeClientItems(items.filter((item) => item.client === client), evalById)]
        .sort((a, b) => a.lifetime_s - b.lifetime_s || (b.date ?? "").localeCompare(a.date ?? ""))[0]!;
      return [client, best.lifetime_s];
    }));
    const measured = new Map(items.flatMap((item) => item.chosen && item.client !== null
      ? [[item.client, { client: item.client, label: item.client_label, kind: item.client_kind }] as const] : []));
    const winning = items.filter(({ chosen }) => chosen)
      .sort((a, b) => a.lifetime_s - b.lifetime_s || (b.date ?? "").localeCompare(a.date ?? ""))[0];
    const approvedHour = vercel && id === "1h";
    const pi = id === reportId ? x.pi?.values.find(({ field }) => field === `prompt_cache.${kind}`) : undefined;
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
      documented: {
        documented: nominal ?? (id === reportId ? selection.documented_s : null),
        status: id === reportId ? selection.documented_status : null,
        pi: pi?.pi ?? null,
        pi_standing: pi?.standing ?? "silent",
      },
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
