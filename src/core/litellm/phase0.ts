import { FIRST_PARTY_APIS } from "../effort.ts";
import { isObject } from "../merge.ts";
import { layLitellm, mirror } from "../safe.ts";
import { ext, type Catalog, type PublishedModel } from "../schema.ts";
import { LITELLM_SOURCE, LITELLM_URL, type LitellmMatch } from "./matching.ts";
import { compareCacheThreshold, compareLimits } from "./limits-and-thresholds.ts";
import { comparePrices } from "./prices.ts";
import { buildReport, countMatch, createComparison } from "./report.ts";
import type { LitellmApprovedSource, LitellmFillItem, LitellmPhase0Plan, LitellmPriceCard, LitellmReport } from "./types.ts";

function effortLevelsOf(model: PublishedModel): string[] | null {
  const read = (caps: unknown): string[] | null => {
    if (!isObject(caps) || !isObject(caps.reasoning)) return null;
    if (caps.reasoning.supported === false) return [];
    const effort = caps.reasoning.effort;
    return Array.isArray(effort) && effort.every((item): item is string => typeof item === "string" && item.length > 0) ? effort : null;
  };
  const rootLevels = read(model.capabilities);
  if (rootLevels !== null) return rootLevels;
  if (isObject(model.api)) {
    const names = Object.keys(model.api);
    const advised = typeof model.recommended_api === "string" && model.recommended_api.length > 0 ? model.recommended_api : null;
    const recApi = advised && Object.hasOwn(model.api, advised) ? advised : names.length === 1 ? names[0]! : null;
    const endpoint = recApi !== null ? model.api[recApi] : undefined;
    if (isObject(endpoint)) return read(endpoint.capabilities);
  }
  return null;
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
  const inputWindow = new Map<string, LitellmFillItem<number>>();
  const maxOutput = new Map<string, LitellmFillItem<number>>();
  const price = new Map<string, LitellmFillItem<LitellmPriceCard>>();
  const approvedSources = new Map<string, LitellmApprovedSource>();
  const stats = createComparison();

  for (const match of matches.values()) {
    const model = catalog[match.provider]?.models[match.model];
    if (!model) continue;
    const x = ext(model);
    const rec = match.record;
    countMatch(stats, match);
    const limitFills = compareLimits(stats, match, model);
    if (limitFills.inputWindow !== null) {
      inputWindow.set(match.ref, {
        ref: match.ref,
        litellm_key: match.litellmKey,
        source: LITELLM_SOURCE,
        date: match.date,
        value: limitFills.inputWindow,
      });
      const path = `${match.ref}#limits.input_window`;
      approvedSources.set(path, {
        path,
        ref: match.ref,
        field: "limits.input_window",
        value: limitFills.inputWindow,
        date: match.date,
        litellm_key: match.litellmKey,
      });
    }
    if (limitFills.maxOutput !== null) {
      maxOutput.set(match.ref, {
        ref: match.ref,
        litellm_key: match.litellmKey,
        source: LITELLM_SOURCE,
        date: match.date,
        value: limitFills.maxOutput,
      });
      const path = `${match.ref}#limits.max_output`;
      approvedSources.set(path, {
        path,
        ref: match.ref,
        field: "limits.max_output",
        value: limitFills.maxOutput,
        date: match.date,
        litellm_key: match.litellmKey,
      });
    }
    const { tiers: llTiers, wholeCard } = comparePrices(stats, match, model);
    if (wholeCard !== null) {
      price.set(match.ref, {
        ref: match.ref,
        litellm_key: match.litellmKey,
        source: LITELLM_SOURCE,
        date: match.date,
        value: wholeCard,
      });
      const path = `${match.ref}#price`;
      approvedSources.set(path, {
        path,
        ref: match.ref,
        field: "price",
        value: wholeCard,
        date: match.date,
        litellm_key: match.litellmKey,
      });
    }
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
    // `access === "api"`), matching `src/core/effort.ts`. Non-first-party clouds, resellers,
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

  const fills = { cacheSupportYes, serviceTiers, effortDefault, inputWindow, maxOutput, price };
  return { ...fills, approvedSources, report: buildReport(stats, matches.size, snapshotMeta, fills) };
}

/**
 * Apply approved LiteLLM fills directly to the resolved catalog so entry pages, `pageTables`, `/api/v3/entries`, and
 * `/api/v3/readings` stay in 100% parity:
 * - Sourceless `cache.support: "yes"` and API `service_tiers` fills (ZERO TTLs).
 * - Strictly eligible missing `limits.input_window`, `limits.max_output`, and complete API-only `price` fills via
 *   `layLitellm` + `mirror`, preserving source `"litellm"`, date, and route.
 * NEVER touches `cache.lifetime` or `cache.retention` (ZERO TTLs, ZERO LiteLLM cache profiles).
 */
export function applyLitellmCatalogFills(
  catalog: Catalog,
  plan: Pick<LitellmPhase0Plan, "cacheSupportYes" | "serviceTiers"> &
    Partial<Pick<LitellmPhase0Plan, "inputWindow" | "maxOutput" | "price">>,
): void {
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

  const stampedRefs = new Set<string>([
    ...(plan.inputWindow?.keys() ?? []),
    ...(plan.maxOutput?.keys() ?? []),
    ...(plan.price?.keys() ?? []),
  ]);
  for (const ref of stampedRefs) {
    const slash = ref.indexOf("/");
    const model = catalog[ref.slice(0, slash)]?.models[ref.slice(slash + 1)];
    if (!model) continue;
    const x = ext(model);
    const iw = plan.inputWindow?.get(ref);
    const mo = plan.maxOutput?.get(ref);
    const pr = plan.price?.get(ref);
    const date = iw?.date ?? mo?.date ?? pr?.date ?? null;
    x.safe = layLitellm(
      x.safe,
      {
        date,
        ...(iw ? { input_window: iw.value } : {}),
        ...(mo ? { max_output: mo.value } : {}),
        ...(pr ? { price: pr.value } : {}),
      },
      x.access,
    );
    mirror(x);
  }
}

/**
 * Audit helper: find every V3 reading field path carrying `source: "litellm"`
 * (`limits.input_window.source`, `limits.max_output.source`, `price.source`, or `cache.profiles[].source`).
 * Retained for historical Phase 0 checks and full-shard source auditing.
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

function priceMatchesApprovedCard(
  reading: {
    access?: string;
    price?: {
      source?: string;
      date?: string;
      text?: ReadonlyArray<{
        when: Record<string, unknown>;
        value: { input: number | null; output: number | null; cache_read: number | null; cache_write?: Record<string, number | null> } | null;
      }>;
      other?: readonly unknown[];
    };
  },
  expected: LitellmApprovedSource,
): boolean {
  if (expected.field !== "price" || typeof expected.value !== "object") return false;
  if (reading.access !== "api" || reading.price?.date !== expected.date) return false;
  if (reading.price.other !== undefined && reading.price.other.length > 0) return false;
  const rows = reading.price.text;
  if (!rows || rows.length !== 1) return false;
  const row = rows[0]!;
  const whenKeys = Object.keys(row.when);
  const validWhen = whenKeys.length === 0 || (whenKeys.length === 1 && row.when.service_tier === "standard");
  if (!validWhen || row.value === null) return false;
  const card = expected.value;
  if (row.value.input !== card.input || row.value.output !== card.output || row.value.cache_read !== card.cache_read) return false;
  if (card.cache_write === null) return row.value.cache_write === undefined;
  const cw = row.value.cache_write;
  return cw !== undefined && Object.keys(cw).length === 1 && cw["*"] === card.cache_write;
}

/**
 * Verify every emitted `source: "litellm"` occurrence in a V3 provider reading shard against the exact approved
 * field-level manifest (`path`, `value`, `date`). Always rejects any `cache.profiles.*.source === "litellm"` and any
 * `request.*.source` / `request.*.sources.* === "litellm"`.
 */
export function findUnapprovedLitellmSources(
  provider: string,
  readings: readonly {
    model: string;
    access?: string;
    limits?: {
      input_window?: { value: number | null; source?: string; date?: string; at_least?: true };
      max_output?: { value: number | null; source?: string; date?: string };
    };
    price?: {
      source?: string;
      date?: string;
      text?: ReadonlyArray<{
        when: Record<string, unknown>;
        value: { input: number | null; output: number | null; cache_read: number | null; cache_write?: Record<string, number | null> } | null;
      }>;
      other?: readonly unknown[];
    };
    cache?: { profiles?: Record<string, { source?: string }> };
    request?: Record<string, { source?: string; sources?: Record<string, string> }>;
  }[],
  approved: ReadonlyMap<string, LitellmApprovedSource>,
): string[] {
  const violations: string[] = [];
  for (const reading of readings) {
    const ref = `${provider}/${reading.model}`;
    const iw = reading.limits?.input_window;
    if (iw?.source === LITELLM_SOURCE) {
      const path = `${ref}#limits.input_window`;
      const want = approved.get(path);
      if (!want || want.field !== "limits.input_window" || want.value !== iw.value || want.date !== iw.date || iw.at_least === true) {
        violations.push(`${path}.source`);
      }
    }
    const mo = reading.limits?.max_output;
    if (mo?.source === LITELLM_SOURCE) {
      const path = `${ref}#limits.max_output`;
      const want = approved.get(path);
      if (!want || want.field !== "limits.max_output" || want.value !== mo.value || want.date !== mo.date) {
        violations.push(`${path}.source`);
      }
    }
    if (reading.price?.source === LITELLM_SOURCE) {
      const path = `${ref}#price`;
      const want = approved.get(path);
      if (!want || !priceMatchesApprovedCard(reading, want)) {
        violations.push(`${path}.source`);
      }
    }
    for (const [profileId, profile] of Object.entries(reading.cache?.profiles ?? {})) {
      if (profile.source === LITELLM_SOURCE) violations.push(`${ref}#cache.profiles.${profileId}.source`);
    }
    for (const [apiId, block] of Object.entries(reading.request ?? {})) {
      if (block.source === LITELLM_SOURCE || Object.values(block.sources ?? {}).includes(LITELLM_SOURCE)) {
        violations.push(`${ref}#request.${apiId}`);
      }
    }
  }
  return violations;
}
