import { FIRST_PARTY_APIS } from "../effort.ts";
import { isObject } from "../merge.ts";
import { ext, type Catalog, type PublishedModel } from "../schema.ts";
import { LITELLM_SOURCE, LITELLM_URL, type LitellmMatch } from "./matching.ts";
import { compareCacheThreshold, compareLimits } from "./limits-and-thresholds.ts";
import { comparePrices } from "./prices.ts";
import { buildReport, countMatch, createComparison } from "./report.ts";
import type { LitellmFillItem, LitellmPhase0Plan, LitellmReport } from "./types.ts";

function effortLevelsOf(model: PublishedModel): string[] | null {
  const read = (caps: unknown): string[] | null => {
    if (!isObject(caps) || !isObject(caps.reasoning)) return null;
    if (caps.reasoning.supported === false) return [];
    const effort = caps.reasoning.effort;
    return Array.isArray(effort) && effort.every((item): item is string => typeof item === "string" && item.length > 0) ? effort : null;
  };
  if (isObject(model.api)) {
    for (const endpoint of Object.values(model.api)) {
      if (!isObject(endpoint)) continue;
      const levels = read(endpoint.capabilities);
      if (levels !== null) return levels;
    }
  }
  return read(model.capabilities);
}

function hasAnyEffortDefault(model: PublishedModel): boolean {
  const effort = ext(model).effort;
  if (effort.default !== null) return true;
  return effort.apis.some((item) => item.default !== null);
}

/**
 * Analyze all strictly matched LiteLLM records against the resolved catalog:
 * - Selects ONLY verified, conflict-free, sourceless Phase 0 wire fills (`cache.support: "yes"`, `service_tiers`, `effort_default`).
 * - Produces a structured internal comparison & conflict report separating limits, Google Gemini 4 long-decode ceiling,
 *   pricing, cache thresholds, capabilities, and rejected traps.
 * - Guarantees ZERO cache TTLs and ZERO `"litellm"` source stamps on V3 wire fields.
 */
export function planLitellmPhase0(
  matches: ReadonlyMap<string, LitellmMatch>,
  catalog: Catalog,
  snapshotMeta: LitellmReport["snapshot"],
): LitellmPhase0Plan {
  const cacheSupportYes = new Map<string, LitellmFillItem<"yes">>();
  const serviceTiers = new Map<string, LitellmFillItem<string[]>>();
  const effortDefault = new Map<string, LitellmFillItem<string>>();
  const stats = createComparison();

  for (const match of matches.values()) {
    const model = catalog[match.provider]?.models[match.model];
    if (!model) continue;
    const x = ext(model);
    const rec = match.record;
    countMatch(stats, match);
    compareLimits(stats, match, model);
    const llTiers = comparePrices(stats, match, model);
    compareCacheThreshold(stats, match, model);

    // `cache.support`: fill ONLY `"yes"` when V3 is `"unknown"` and has zero lifetimes/profiles (ZERO TTLs!).
    // `supports_prompt_caching: false` is withheld from Phase 0 because V3 `{ support: "no" }` expands to
    // 0-second lifetimes (`expandCache` -> `rely_on_s: 0, retention_s: 0`) and collides with authored `unknown_reason`.
    const v3CacheSupport = x.cache.documented.support === "supported" ? "yes" : x.cache.documented.support === "unsupported" ? "no" : "unknown";
    if (typeof rec.supports_prompt_caching === "boolean") {
      const llBadge = rec.supports_prompt_caching ? "yes" : "no";
      if (v3CacheSupport === "unknown") {
        if (
          llBadge === "yes" &&
          x.safe.cache_short.value === null &&
          x.safe.cache_long.value === null &&
          x.cache.lifetime.lifetimes.length === 0
        ) {
          cacheSupportYes.set(match.ref, {
            ref: match.ref,
            litellm_key: match.litellmKey,
            source: LITELLM_SOURCE,
            date: match.date,
            value: "yes",
          });
        } else if (llBadge === "no") {
          stats.cacheSupportNoWithheld += 1;
          stats.candidateFills.push({
            ref: match.ref,
            field: "cache.support",
            value: "no",
            litellm_key: match.litellmKey,
            date: match.date,
            reason_not_emitted_phase0: "V3 cache.support:'no' expands to 0s cache lifetimes (requires verified source; never synthesized from LiteLLM).",
          });
        }
      } else if (v3CacheSupport !== llBadge) {
        stats.capabilityConflicts.push({
          ref: match.ref,
          field: "cache.support",
          v3_value: v3CacheSupport,
          litellm_value: llBadge,
          litellm_key: match.litellmKey,
          date: match.date,
        });
      }
    }

    // `service_tiers`: sourceless, conflict-free API-only fill inferred from LiteLLM priority/flex tier keys.
    if (llTiers.length > 0 && match.access === "api") {
      const control = x.request_controls.items.find((item) => item.id === "service_tier");
      const existing = control?.support === "supported"
        ? (control.options ?? []).map((item) => item.value).filter((value): value is string => typeof value === "string")
        : [];
      if (control?.support === "unknown" && existing.length === 0) {
        serviceTiers.set(match.ref, {
          ref: match.ref,
          litellm_key: match.litellmKey,
          source: LITELLM_SOURCE,
          date: match.date,
          value: llTiers,
        });
      } else if (existing.length > 0 && llTiers.some((tier) => !existing.includes(tier))) {
        stats.capabilityConflicts.push({
          ref: match.ref,
          field: "service_tiers",
          v3_value: existing,
          litellm_value: llTiers,
          litellm_key: match.litellmKey,
          date: match.date,
        });
      }
    }

    // `effort_default`: sourceless, conflict-free fill ONLY on first-party lab APIs (`FIRST_PARTY_APIS` +
    // `access === "api"`), matching `src/core/effort.ts` and `src/core/openapi.ts`. Non-first-party clouds, resellers,
    // gateways, and subscriptions stay reported as candidates in `litellm-report.json` only (never emitted to V3).
    const llEffortDefault = typeof rec.default_reasoning_effort === "string" && rec.default_reasoning_effort.length > 0
      ? rec.default_reasoning_effort
      : null;
    const v3EffortDefault = x.effort.default;
    const v3EffortLevels = effortLevelsOf(model);
    const hasApis = isObject(model.api) && Object.keys(model.api).length > 0;
    if (llEffortDefault !== null) {
      if (!hasAnyEffortDefault(model)) {
        if (match.access === "api" && FIRST_PARTY_APIS.has(match.provider)) {
          if (hasApis && v3EffortLevels !== null && v3EffortLevels.includes(llEffortDefault)) {
            effortDefault.set(match.ref, {
              ref: match.ref,
              litellm_key: match.litellmKey,
              source: LITELLM_SOURCE,
              date: match.date,
              value: llEffortDefault,
            });
          }
        } else {
          stats.candidateFills.push({
            ref: match.ref,
            field: "effort_default",
            value: llEffortDefault,
            litellm_key: match.litellmKey,
            date: match.date,
            reason_not_emitted_phase0:
              match.access !== "api"
                ? "Subscription route excluded from imported effort_default (src/core/effort.ts FIRST_PARTY_APIS policy)."
                : "Non-first-party host/reseller excluded from imported effort_default (src/core/effort.ts FIRST_PARTY_APIS policy).",
          });
        }
      } else if (v3EffortDefault !== null && v3EffortDefault !== llEffortDefault) {
        stats.capabilityConflicts.push({
          ref: match.ref,
          field: "effort_default",
          v3_value: v3EffortDefault,
          litellm_value: llEffortDefault,
          litellm_key: match.litellmKey,
          date: match.date,
        });
      }
    }

    // `effort_levels` and internal `structured_output`: comparison/conflict reporting only (never overwrite V3!).
    if (Array.isArray(rec.reasoning_effort_levels) && rec.reasoning_effort_levels.length > 0 && v3EffortLevels !== null) {
      const a = new Set(v3EffortLevels);
      const b = new Set(rec.reasoning_effort_levels);
      if (a.size !== b.size || [...a].some((level) => !b.has(level))) {
        stats.capabilityConflicts.push({
          ref: match.ref,
          field: "effort_levels",
          v3_value: v3EffortLevels,
          litellm_value: rec.reasoning_effort_levels,
          litellm_key: match.litellmKey,
          date: match.date,
        });
      }
    }
    const llStructured = typeof rec.supports_response_schema === "boolean"
      ? rec.supports_response_schema
      : typeof rec.supports_native_structured_output === "boolean"
        ? rec.supports_native_structured_output
        : null;
    const v3Structured = isObject(model.capabilities) && typeof model.capabilities.structured_output === "boolean"
      ? model.capabilities.structured_output
      : null;
    if (llStructured !== null) {
      if (v3Structured === null) {
        stats.candidateFills.push({
          ref: match.ref,
          field: "internal.capabilities.structured_output",
          value: llStructured,
          litellm_key: match.litellmKey,
          date: match.date,
          reason_not_emitted_phase0: "Internal models.dev/site metadata only (not on public V3 Reading wire).",
        });
      } else if (v3Structured !== llStructured) {
        stats.capabilityConflicts.push({
          ref: match.ref,
          field: "structured_output",
          v3_value: v3Structured,
          litellm_value: llStructured,
          litellm_key: match.litellmKey,
          date: match.date,
        });
      }
    }
  }

  const fills = { cacheSupportYes, serviceTiers, effortDefault };
  return { ...fills, report: buildReport(stats, matches.size, snapshotMeta, fills) };
}

/**
 * Apply Phase 0 sourceless fills (`cache.support: "yes"` and API `service_tiers`) directly to the resolved catalog
 * so entry pages, `pageTables`, `/api/v3/entries`, and `/api/v3/readings` stay in 100% parity.
 * NEVER touches `safe.*`, `limits`, `pricing`, `cache.lifetime`, or `cache.retention` (ZERO TTLs, ZERO `"litellm"` sources).
 */
export function applyLitellmCatalogFills(catalog: Catalog, plan: Pick<LitellmPhase0Plan, "cacheSupportYes" | "serviceTiers">): void {
  for (const item of plan.cacheSupportYes.values()) {
    const slash = item.ref.indexOf("/");
    const model = catalog[item.ref.slice(0, slash)]?.models[item.ref.slice(slash + 1)];
    if (!model) continue;
    const x = ext(model);
    if (x.cache.documented.support === "unknown" && x.safe.cache_short.value === null && x.safe.cache_long.value === null && x.cache.lifetime.lifetimes.length === 0) {
      x.cache.documented.support = "supported";
    }
  }
  for (const item of plan.serviceTiers.values()) {
    const slash = item.ref.indexOf("/");
    const model = catalog[item.ref.slice(0, slash)]?.models[item.ref.slice(slash + 1)];
    if (!model) continue;
    const x = ext(model);
    if (x.access !== "api") continue;
    const control = x.request_controls.items.find((candidate) => candidate.id === "service_tier");
    if (!control || control.support !== "unknown") continue;
    control.support = "supported";
    control.options = item.value.map((value) => ({ value, attributes: null, settings: null, when: null }));
    control.evidence = [{
      kind: "documented",
      url: LITELLM_URL,
      date: item.date,
      note: "Service tiers inferred from LiteLLM tier pricing keys (Phase 0 sourceless fill).",
    }];
    x.request_controls.coverage = "partial";
  }
}

/**
 * Check if any V3 reading shard emits `source: "litellm"` on any released-client breaking field
 * (`limits.input_window.source`, `limits.max_output.source`, `price.source`, or `cache.profiles[].source`).
 * Returns offending field paths; empty array means 100% compatible with released Go & TS clients.
 */
export function findBreakingLitellmSources(
  provider: string,
  readings: readonly {
    model: string;
    limits?: { input_window?: { source?: string }; max_output?: { source?: string } };
    price?: { source?: string };
    cache?: { profiles?: Record<string, { source?: string }> };
  }[],
): string[] {
  const violations: string[] = [];
  for (const reading of readings) {
    const ref = `${provider}/${reading.model}`;
    if (reading.limits?.input_window?.source === LITELLM_SOURCE) violations.push(`${ref}#limits.input_window.source`);
    if (reading.limits?.max_output?.source === LITELLM_SOURCE) violations.push(`${ref}#limits.max_output.source`);
    if (reading.price?.source === LITELLM_SOURCE) violations.push(`${ref}#price.source`);
    for (const [profileId, profile] of Object.entries(reading.cache?.profiles ?? {})) {
      if (profile.source === LITELLM_SOURCE) violations.push(`${ref}#cache.profiles.${profileId}.source`);
    }
  }
  return violations;
}
