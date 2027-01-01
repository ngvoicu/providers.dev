// Normalize once at publication. Pages and API responses use these objects without interpreting source rules again.
import { byCharacters, durationSeconds, type CacheRetention } from "./cache.ts";
import { isObject, type Json, type JsonObject } from "./merge.ts";
import type { Condition, PolicyEvidence, Pricing, PricingInput, PricingRule, PricingRuleInput, RequestControl, RequestControls, ResultingRate } from "./policy-contract.ts";
import type { CacheWriteLifetime, PriceParts, PriceStatement, PriceTier } from "./safe.ts";

// The condition keys of models.dev's cost schema (`CostConditionKeyV2Values`), as fields of a request.
const fields: Record<string, string> = {
  context: "request.context_tokens", service_tier: "request.service_tier", region: "request.region", date: "request.date", utc_hours: "request.utc_hours", utc_days: "request.utc_days", holiday: "request.holiday", thinking: "request.thinking", batch: "request.batch",
  // What a request for an image, a video, speech or a transcription can ask for, and a web search with it.
  ...Object.fromEntries(["duration", "megapixels", "input_images", "resolution", "quality", "aspect_ratio", "generate_audio", "mode", "input_video", "fps", "steps", "search_context_size", "speaker_labels", "keyterms_prompt", "domain", "websocket", "style", "voice_control"].map((key) => [key, `request.${key}`])),
};
const operators = { equals: "eq", in: "in", gt: "gt", gte: "gte", lt: "lt", lte: "lte", min_items: "min_items" } as const;
const unknown = (raw: Json): Condition => ({ kind: "unknown", raw });
const and = (...values: (Condition | null)[]): Condition | null => {
  const conditions = values.filter((value): value is Condition => value !== null);
  return conditions.length === 0 ? null : conditions.length === 1 ? conditions[0]! : { kind: "all", conditions };
};

// A discount before a day OR before a time on that day ends at one UTC instant.
// Keep it as a dated rate so the page and the API switch at the same minute.
function beforeInstant(parts: Condition[]): Condition | null {
  if (parts.length !== 2) return null;
  const before = parts.find((part) => part.kind === "predicate");
  const lastDay = parts.find((part) => part.kind === "all");
  if (before?.kind !== "predicate" || before.field !== "request.date" || before.op !== "lt"
    || typeof before.value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(before.value)
    || lastDay?.kind !== "all" || lastDay.conditions.length !== 2) return null;
  if (!lastDay.conditions.some((part) => part.kind === "predicate" && part.field === "request.date" && part.op === "eq" && part.value === before.value)) return null;
  const time = lastDay.conditions.find((part) => part.kind === "predicate" && part.field === "request.utc_hours");
  if (time?.kind !== "predicate" || time.op !== "lt" || typeof time.value !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time.value)) return null;
  return { ...before, value: `${before.value}T${time.value}:00Z` };
}

export function conditionOf(value: Json | undefined): Condition | null {
  if (value === undefined) return null;
  if (!isObject(value) || Object.keys(value).length === 0) return unknown(value);
  const conditions: Condition[] = [];
  for (const [key, detail] of Object.entries(value)) {
    if ((key === "all" || key === "any") && Array.isArray(detail) && detail.length > 0) {
      const parts = detail.map((item) => conditionOf(item) ?? unknown(item));
      conditions.push((key === "any" && beforeInstant(parts)) || { kind: key, conditions: parts });
    } else if (key === "not") {
      conditions.push({ kind: "not", condition: conditionOf(detail) ?? unknown(detail) });
    } else if (fields[key] && isObject(detail) && Object.keys(detail).length > 0) {
      for (const [operator, operand] of Object.entries(detail)) {
        const op = operators[operator as keyof typeof operators];
        const valid = op === "in" ? Array.isArray(operand) : operand !== null && ["string", "number", "boolean"].includes(typeof operand);
        conditions.push(op && valid ? { kind: "predicate", field: fields[key]!, op, value: operand } : unknown({ [key]: { [operator]: operand } }));
      }
    } else conditions.push(unknown({ [key]: detail }));
  }
  return and(...conditions);
}

/** A product of a price and a factor without the noise of binary fractions: 0.1 * 1.1 is 0.11. */
export const product = (price: number, factor: number): number => Number((price * factor).toPrecision(12));

function reads(condition: Condition | null, fields: ReadonlySet<string>): boolean {
  if (condition === null || condition.kind === "unknown") return false;
  if (condition.kind === "predicate") return fields.has(condition.field);
  if (condition.kind === "not") return reads(condition.condition, fields);
  return condition.conditions.some((item) => reads(item, fields));
}
const TIME_FIELDS: ReadonlySet<string> = new Set(["request.utc_hours", "request.utc_days"]);

/** Whether a multiplier with this scope scales the charge: `*` every charge, `text.*` every text charge, or the charge itself. */
export const covers = (scope: string, meter: string): boolean => scope === "*" || scope === meter || (scope.endsWith(".*") && meter.startsWith(scope.slice(0, -1)));

type LifetimeKey = { lifetime_s: number | null; lifetime_value: string | null };

/**
 * Three-valued check of whether `condition` can hold for a cache write with this lifetime: `false` only when the
 * condition excludes this lifetime, `true` when it holds on the lifetime alone, `null` when other fields decide.
 */
function lifetimeMatches(condition: Condition | null, key: LifetimeKey): boolean | null {
  if (condition === null) return true;
  if (condition.kind === "unknown") return null;
  if (condition.kind === "not") {
    const inner = lifetimeMatches(condition.condition, key);
    return inner === null ? null : !inner;
  }
  if (condition.kind === "all" || condition.kind === "any") {
    const stop = condition.kind === "all" ? false : true;
    let known = true;
    for (const part of condition.conditions) {
      const value = lifetimeMatches(part, key);
      if (value === stop) return stop;
      if (value === null) known = false;
    }
    return known ? !stop : null;
  }
  if (condition.kind !== "predicate") return null;
  const seconds = key.lifetime_s ?? (key.lifetime_value !== null ? durationSeconds(key.lifetime_value) ?? null : null);
  if (condition.field === "cache.retention_s") {
    if (condition.op === "eq") return typeof condition.value === "number" ? seconds === condition.value : null;
    if (condition.op === "gt") return typeof condition.value === "number" ? seconds !== null && seconds > condition.value : null;
    if (condition.op === "gte") return typeof condition.value === "number" ? seconds !== null && seconds >= condition.value : null;
    if (condition.op === "lt") return typeof condition.value === "number" ? seconds !== null && seconds < condition.value : null;
    if (condition.op === "lte") return typeof condition.value === "number" ? seconds !== null && seconds <= condition.value : null;
    if (condition.op === "in" && Array.isArray(condition.value) && condition.value.every((item): item is number => typeof item === "number")) {
      return seconds !== null && condition.value.includes(seconds);
    }
    return null;
  }
  if (condition.field === "cache.retention_value") {
    if (key.lifetime_value !== null) {
      if (condition.op === "eq") return typeof condition.value === "string" ? key.lifetime_value === condition.value : null;
      if (condition.op === "in" && Array.isArray(condition.value) && condition.value.every((item): item is string => typeof item === "string")) {
        return condition.value.includes(key.lifetime_value);
      }
      return null;
    }
    if (seconds !== null) {
      if (condition.op === "eq" && typeof condition.value === "string") return durationSeconds(condition.value) === seconds;
      if (condition.op === "in" && Array.isArray(condition.value) && condition.value.every((item): item is string => typeof item === "string")) {
        return condition.value.some((item) => durationSeconds(item) === seconds);
      }
    }
    return null;
  }
  return null;
}

/**
 * Add to each rule what follows from the rules together: the name of a time rule (peak or off-peak) and, for a
 * multiplier, the prices it makes of the base rates. Worked out once, here, so that no page multiplies anything.
 */
export function derivePricing(pricing: PricingInput): Pricing {
  const rules = pricing.rules;
  if (rules === null) return { coverage: pricing.coverage, billing: pricing.billing, reference_ref: pricing.reference_ref, rules: null, rule_order: pricing.rule_order, unparsed: pricing.unparsed, conditions: [], introductory: null, evidence: pricing.evidence };
  const unconditional = rules.filter((rule) => rule.when === null && rule.operation === "set");
  // One base rate per charge: the only one, or the last listed where the record says rules apply in listed order.
  const baseOf = (meter: string): PricingRuleInput | undefined => {
    const own = unconditional.filter((rule) => rule.meter === meter);
    return own.length === 1 ? own[0] : pricing.rule_order === "listed" ? own.at(-1) : undefined;
  };
  const meters = [...new Set(unconditional.map((rule) => rule.meter))];
  // Base cache-write rates keyed by lifetime only (e.g. 5m, 1h): scale them under multipliers too.
  const keyedGroups = new Map<string, { rule: PricingRuleInput; lifetime_s: number | null; lifetime_value: string | null }[]>();
  for (const rule of rules) {
    const key = lifetimeKey(rule);
    if (!key) continue;
    const id = `${rule.meter}:${key.lifetime_s !== null ? `s:${key.lifetime_s}` : `v:${key.lifetime_value ?? ""}`}`;
    const list = keyedGroups.get(id) ?? [];
    list.push({ rule, ...key });
    keyedGroups.set(id, list);
  }
  const keyedBases = [...keyedGroups.values()].flatMap((group) => {
    const picked = group.length === 1 ? group[0] : pricing.rule_order === "listed" ? group.at(-1) : undefined;
    return picked ? [picked] : [];
  });
  const derived = rules.map((rule): PricingRule => {
    let resulting: ResultingRate[] | null = null;
    if (rule.operation === "multiply") {
      const rates = [
        ...meters.filter((meter) => covers(rule.meter, meter)).flatMap((meter) => {
          const base = baseOf(meter);
          return base ? [{ meter, amount: product(base.amount, rule.amount), currency: base.currency, unit: base.unit }] : [];
        }),
        ...keyedBases.filter((entry) => covers(rule.meter, entry.rule.meter) && lifetimeMatches(rule.when, entry) !== false).map(({ rule: base, lifetime_s, lifetime_value }) => ({
          meter: base.meter,
          amount: product(base.amount, rule.amount),
          currency: base.currency,
          unit: base.unit,
          ...(lifetime_s !== null ? { lifetime_s } : {}),
          ...(lifetime_value !== null ? { lifetime_value } : {}),
        })),
      ];
      resulting = rates.length > 0 ? rates : null;
    }
    let period: PricingRule["period"] = null;
    if (reads(rule.when, TIME_FIELDS)) {
      // The base rate is the price outside the window, so a rule that raises it marks the peak and one that lowers it the off-peak.
      const before = rule.operation === "multiply" ? 1 : baseOf(rule.meter)?.amount;
      if (before !== undefined) period = rule.amount > before ? "peak" : rule.amount < before ? "off_peak" : null;
    }
    return { ...rule, period, resulting_rates: resulting };
  });
  return { coverage: pricing.coverage, billing: pricing.billing, reference_ref: pricing.reference_ref, rules: derived, rule_order: pricing.rule_order, unparsed: pricing.unparsed, conditions: [], introductory: null, evidence: pricing.evidence };
}

/** What models.dev prices by: text, and the other kinds of content a request can carry or return. */
const MODALITIES: readonly string[] = ["text", "image", "audio", "video"];
const inputMeters = (modality: string): string[] => [`${modality}.input`, `${modality}.cache_read`, `${modality}.cache_write`, `${modality}.cache_storage`];
const outputMeters = (modality: string): string[] => [`${modality}.output`, `${modality}.reasoning_output`];
/** models.dev: "Prices are USD per 1M for `token` and `character`, and per 1 unit otherwise." */
const unitOf = (name: string): NonNullable<PricingRuleInput["unit"]> => ({ name, quantity: name === "token" || name === "character" ? 1000000 : 1 });
/** models.dev: "USD per 1,000 web searches (or search requests, as the host bills them)." */
const WEB_SEARCH = "web_search";
const SEARCH_UNIT = { name: "search", quantity: 1000 };

/**
 * The pricing record of an entry, from the `cost` of `model` as models.dev records it.
 *
 * `access` and `reference` say what the rates are to the entry. An API entry is billed by them. A subscription entry
 * is not paid per token: with a `reference` the rates are the API list prices of that entry (pass the reference
 * entry as `model`); without one, the record is not applicable and has no rule, whatever the source lists
 * (docs/design/sources-side-by-side.md, 2.4: the price is unknown). `ownPrice` marks a vendor's own price.
 *
 * The rules come out in the order models.dev applies them: base prices, then its overrides in their order ("matching
 * overrides merge field by field in order"), then its multipliers ("then every matching multiplier applies"). Each
 * holds for the whole request that matches its condition, which is how models.dev evaluates one.
 *
 * Every kind of content is read the same way, since models.dev records them the same way: the charges of `cost.audio`
 * are `audio.input`, `audio.cache_read` and so on, each with the unit the source gives (a second, an image, a
 * megapixel; a token where it gives none). A web search is the charge `web_search`, per 1,000 searches.
 */
export function pricingOf(model: JsonObject, access: string, reference: string | null, evidence: PolicyEvidence[], declaration?: PricingInput, ownPrice = false): Pricing {
  if (declaration) return derivePricing(structuredClone(declaration));
  const cost = isObject(model.cost) ? model.cost : null;
  const subscription = access === "subscription";
  const none = (): Pricing => ({ coverage: subscription ? "not_applicable" : "unknown", billing: subscription ? "not_applicable" : "unknown", reference_ref: null, rules: null, rule_order: null, unparsed: [], conditions: [], introductory: null, evidence: [] });
  if (!cost) return none();
  const base: PricingRuleInput[] = [];
  const overrides: PricingRuleInput[] = [];
  const multipliers: PricingRuleInput[] = [];
  const unparsedFields: Pricing["unparsed"] = [];
  const unparsed = (path: string, value: Json): void => { unparsedFields.push({ path, value }); };
  const rate = (path: string, meter: string, amount: Json, when: Condition | null, unit: PricingRuleInput["unit"], operation: PricingRuleInput["operation"] = "set", id = path): boolean => {
    if (typeof amount !== "number" || amount < 0 || !Number.isFinite(amount)) { unparsed(path, amount); return false; }
    (operation === "multiply" ? multipliers : when === null ? base : overrides).push({ id, when, meter, operation, amount, currency: operation === "set" ? "USD" : null, unit, applies_to: "all_usage", source_path: path });
    return true;
  };
  const explicitMode: Condition = { kind: "predicate", field: "cache.mode", op: "eq", value: "explicit" };
  const lifetime = (ttl: string): Condition => {
    const seconds = durationSeconds(ttl);
    return { kind: "predicate", field: seconds === undefined ? "cache.retention_value" : "cache.retention_s", op: "eq", value: seconds ?? ttl };
  };
  const cache = (modality: string, value: Json, path: string, when: Condition | null, unit: PricingRuleInput["unit"]): void => {
    if (!isObject(value)) { unparsed(path, value); return; }
    for (const [key, amount] of Object.entries(value)) {
      const here = `${path}.${key}`;
      if (key === "explicit") cache(modality, amount, here, and(when, explicitMode), unit);
      else if (key === "write" && isObject(amount)) {
        for (const [ttl, price] of Object.entries(amount)) rate(`${here}.${ttl}`, `${modality}.cache_write`, price, and(when, lifetime(ttl)), unit);
      } else if (["read", "write", "storage"].includes(key)) rate(here, `${modality}.cache_${key}`, amount, when, key === "storage" ? null : unit);
      else unparsed(here, amount);
    }
  };
  const side = (modality: string, value: Json, name: "input" | "output", path: string, when: Condition | null, inheritedUnit: PricingRuleInput["unit"]): void => {
    if (!isObject(value)) { unparsed(path, value); return; }
    const unit = typeof value.unit === "string" ? unitOf(value.unit) : inheritedUnit;
    for (const [key, amount] of Object.entries(value)) {
      const here = `${path}.${key}`;
      if (key === "price" || (name === "output" && key === "reasoning")) rate(here, key === "reasoning" ? `${modality}.reasoning_output` : `${modality}.${name}`, amount, when, unit);
      else if (name === "input" && key === "cache") cache(modality, amount, here, when, unit);
      else if (key === "overrides" && Array.isArray(amount)) {
        amount.forEach((override, index) => {
          if (!isObject(override) || override.when === undefined) { unparsed(`${here}[${index}]`, override); return; }
          const { when: rule, ...prices } = override;
          side(modality, prices, name, `${here}[${index}]`, and(when, conditionOf(rule)), unit);
        });
      } else if (key !== "unit" || typeof amount !== "string") unparsed(here, amount);
    }
  };
  const webSearch = (value: JsonObject, path: string, when: Condition | null): void => {
    for (const [key, amount] of Object.entries(value)) {
      const here = `${path}.${key}`;
      if (key === "price") rate(here, WEB_SEARCH, amount, when, SEARCH_UNIT);
      else if (key === "overrides" && Array.isArray(amount)) {
        amount.forEach((override, index) => {
          if (!isObject(override) || override.when === undefined) { unparsed(`${here}[${index}]`, override); return; }
          const { when: rule, ...prices } = override;
          webSearch(prices, `${here}[${index}]`, and(when, conditionOf(rule)));
        });
      } else unparsed(here, amount);
    }
  };
  const multiplierEntries: { path: string; factor: Json; when: Condition | null }[] = [];
  for (const [key, value] of Object.entries(cost)) {
    if (MODALITIES.includes(key) && isObject(value)) {
      for (const [name, prices] of Object.entries(value)) {
        if (name === "input" || name === "output") side(key, prices, name, `cost.${key}.${name}`, null, unitOf("token"));
        else unparsed(`cost.${key}.${name}`, prices);
      }
    } else if (key === WEB_SEARCH && isObject(value)) webSearch(value, `cost.${WEB_SEARCH}`, null);
    else if (key === "multipliers" && Array.isArray(value)) {
      value.forEach((item, index) => {
        const path = `cost.multipliers[${index}]`;
        if (!isObject(item) || item.when === undefined) { unparsed(path, item); return; }
        const { factor, when, ...rest } = item;
        if (factor !== undefined) multiplierEntries.push({ path: `${path}.factor`, factor, when: conditionOf(when) });
        for (const [name, detail] of Object.entries(rest)) unparsed(`${path}.${name}`, detail);
      });
    } else unparsed(`cost.${key}`, value);
  }

  // Factors, after every price is known. models.dev: "A plain number multiplies every price in the cost; an object
  // multiplies only the prices it names." A number part-way down the tree therefore scales every price under it,
  // which here is one rule per charge that has a price.
  const priced = new Set([...base, ...overrides].map((rule) => rule.meter));
  const each = (path: string, meters: readonly string[], factor: number, when: Condition | null): void => {
    const present = meters.filter((meter) => priced.has(meter));
    if (present.length === 0) { unparsed(path, factor); return; }
    for (const meter of present) rate(path, meter, factor, when, null, "multiply", present.length === 1 ? path : `${path}:${meter}`);
  };
  const cacheFactor = (modality: string, value: Json, path: string, when: Condition | null): void => {
    if (typeof value === "number") { each(path, inputMeters(modality).slice(1), value, when); return; }
    if (!isObject(value)) { unparsed(path, value); return; }
    for (const [key, detail] of Object.entries(value)) {
      const here = `${path}.${key}`;
      if (key === "explicit") cacheFactor(modality, detail, here, and(when, explicitMode));
      else if (key === "write" && isObject(detail)) {
        for (const [ttl, factor] of Object.entries(detail)) rate(`${here}.${ttl}`, `${modality}.cache_write`, factor, and(when, lifetime(ttl)), null, "multiply");
      } else if (["read", "write", "storage"].includes(key)) rate(here, `${modality}.cache_${key}`, detail, when, null, "multiply");
      else unparsed(here, detail);
    }
  };
  const sideFactor = (modality: string, value: Json, name: "input" | "output", path: string, when: Condition | null): void => {
    if (typeof value === "number") { each(path, name === "input" ? inputMeters(modality) : outputMeters(modality), value, when); return; }
    if (!isObject(value)) { unparsed(path, value); return; }
    for (const [key, detail] of Object.entries(value)) {
      const here = `${path}.${key}`;
      if (key === "price") rate(here, `${modality}.${name}`, detail, when, null, "multiply");
      else if (name === "output" && key === "reasoning") rate(here, `${modality}.reasoning_output`, detail, when, null, "multiply");
      else if (name === "input" && key === "cache") cacheFactor(modality, detail, here, when);
      else unparsed(here, detail);
    }
  };
  for (const { path, factor, when } of multiplierEntries) {
    if (typeof factor === "number") { rate(path, "*", factor, when, null, "multiply"); continue; }
    if (!isObject(factor)) { unparsed(path, factor); continue; }
    for (const [modality, value] of Object.entries(factor)) {
      const here = `${path}.${modality}`;
      if (modality === WEB_SEARCH) {
        // A factor for the web search alone: a number, or the price it names.
        const own = isObject(value) && Object.keys(value).length === 1 ? value.price : value;
        if (typeof own === "number") rate(here, WEB_SEARCH, own, when, null, "multiply");
        else unparsed(here, value);
      } else if (!MODALITIES.includes(modality)) unparsed(here, value);
      else if (typeof value === "number") rate(here, `${modality}.*`, value, when, null, "multiply");
      else if (isObject(value)) {
        for (const [name, detail] of Object.entries(value)) {
          if (name === "input" || name === "output") sideFactor(modality, detail, name, `${here}.${name}`, when);
          else unparsed(`${here}.${name}`, detail);
        }
      } else unparsed(here, value);
    }
  }

  const rules = [...base, ...overrides, ...multipliers];
  // A subscription entry with no API entry to refer to is not paid per token, and has no price to refer to: a listed
  // zero is the plan, and any other listed figure is not what a request costs. The record says where that comes from,
  // and publishes no rate. The resolver omits an all-zero placeholder from the entry's cost.
  if (subscription && !reference && !ownPrice) {
    const zero = rules.every((rule) => rule.operation !== "set" || rule.amount === 0);
    const note = zero
      ? "The source lists a price of 0 for this entry, which is a subscription: no price per token is published."
      : "The source lists a price for this entry, which is a subscription with no API entry of the same model to refer to: no price per token is published, and the listed figures stay in the entry's cost field as imported.";
    return { ...none(), evidence: evidence.map((source) => ({ ...source, note })) };
  }
  return derivePricing({
    coverage: "partial",
    billing: reference ? "reference" : access === "api" ? "per_use" : "unknown",
    reference_ref: reference,
    rules,
    rule_order: "listed",
    unparsed: unparsedFields,
    evidence,
  });
}

function blankControl(id: string): RequestControl {
  return { id, support: "unknown", when: null, bindings: null, options: null, default: null, conditions: [], client_defaults: [], evidence: [] };
}

export function controlsOf(model: JsonObject, retention: CacheRetention, evidence: PolicyEvidence[], declarations: RequestControl[] = []): RequestControls {
  const cache: RequestControl = {
    ...blankControl("cache.retention"), support: retention.support,
    options: retention.accepted_values?.map((value) => {
      const seconds = durationSeconds(value);
      const profiles = retention.profiles.filter((profile) => profile.value === value).map((profile) => profile.profile);
      return { value, attributes: { ...(seconds === undefined ? {} : { retention_s: seconds }), ...(profiles.length === 1 ? { profile: profiles[0]! } : {}) }, settings: null, when: null };
    }) ?? null,
    default: retention.default === null ? null : { value: retention.default }, conditions: retention.conditions, evidence: retention.evidence,
  };
  // A legacy parameter's free-text location is not sufficient to invent a body/header binding.
  const service = blankControl("service_tier");
  const capabilities = isObject(model.capabilities) ? model.capabilities : {};
  if (Array.isArray(capabilities.service_tier) && capabilities.service_tier.length > 0) {
    service.support = "supported";
    service.options = capabilities.service_tier.map((value) => ({ value, attributes: null, settings: null, when: null }));
    service.evidence = evidence;
  }
  const byId = new Map([cache, service].map((control) => [control.id, control]));
  for (const control of declarations) byId.set(control.id, structuredClone(control));
  // By id in plain character order, the same on every machine whatever its locale.
  const items = [...byId.values()].sort((a, b) => byCharacters(a.id, b.id));
  return { coverage: items.some((item) => item.support !== "unknown") ? "partial" : "unknown", items };
}

/** Keep the existing cache API as a projection of an authored, richer cache control, not a competing claim. */
export function retentionFromControl(control: RequestControl): CacheRetention {
  const binding = control.bindings?.[0];
  const name = binding?.location === "body" ? binding.path.slice(1).split("/").map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~")).join(".") : binding?.path;
  const place = { body: "Request body", header: "Request header", query: "Query string" } as const;
  const scope = { content_block: ", on a content block", request: ", top level" } as const;
  // An option with value null is "leave the field out": a profile of its own, and not a value a request sends.
  // A value offered in several formats (one option per format, each with its `when`) is one accepted value.
  const values = [...new Set((control.options ?? []).map((option) => option.value).filter((value): value is string => typeof value === "string"))];
  return {
    support: control.support,
    parameter: binding && name ? { name, location: `${place[binding.location]}${binding.location === "body" && binding.scope ? scope[binding.scope] : ""}` } : null,
    accepted_values: values.length > 0 ? values : null,
    default: typeof control.default?.value === "string" ? control.default.value : null,
    profiles: (control.options ?? []).flatMap((option) => {
      const profile = option.attributes?.profile;
      return (profile === "short" || profile === "long") && (typeof option.value === "string" || option.value === null) ? [{ profile: profile as "short" | "long", value: option.value }] : [];
    }).filter((item, index, all) => all.findIndex((other) => other.profile === item.profile && other.value === item.value) === index),
    // A condition the control holds as a tree cannot be said in this flat record: point to it. A companion field of
    // an option (`type: ephemeral` next to `ttl`) is part of how the value is sent, not a condition.
    conditions: [...control.conditions, ...(control.when === null && !control.options?.some((option) => option.when !== null) ? [] : ["See the cache.retention request control for the conditions of the control and of its options."])],
    evidence: control.evidence,
  };
}

// ---- the parts of a price that sources are compared on (docs/design/sources-side-by-side.md, 2.6)

const PART_METERS = { input: "text.input", output: "text.output", cache_read: "text.cache_read", cache_write: "text.cache_write" } as const;
type PartName = keyof typeof PART_METERS;
const PART_OF: Record<string, PartName> = Object.fromEntries(Object.entries(PART_METERS).map(([part, meter]) => [meter, part as PartName]));
/** A rate in US dollars per million tokens: what every part is read in. */
const perMillionTokens = (rule: PricingRule): boolean => rule.operation === "set" && rule.currency === "USD" && rule.unit?.name === "token" && rule.unit.quantity === 1000000;

/**
 * The lifetime a rule's price is keyed by, where its one condition is the cache lifetime a request asks for:
 * `cache.retention_s` (seconds) or `cache.retention_value` (the source's own word) equal to a value. Null on every other
 * rule. The price table of an entry's page shows such a rule as a base rate with its lifetime (`lifetimeOf` in render).
 */
export function lifetimeKey(rule: Pick<PricingRule, "operation" | "when">): { lifetime_s: number | null; lifetime_value: string | null } | null {
  const when = rule.when;
  if (rule.operation !== "set" || when?.kind !== "predicate" || when.op !== "eq") return null;
  if (when.field === "cache.retention_s" && typeof when.value === "number") return { lifetime_s: when.value, lifetime_value: null };
  if (when.field === "cache.retention_value" && typeof when.value === "string") return { lifetime_s: null, lifetime_value: when.value };
  return null;
}

/** The price of the shortest lifetime of a list (the first listed where none is in seconds); null for an empty list. */
function defaultWrite(rates: readonly CacheWriteLifetime[]): number | null {
  const timed = rates.filter((rate) => rate.lifetime_s !== null);
  const pick = timed.length > 0 ? timed.reduce((a, b) => (b.lifetime_s! < a.lifetime_s! ? b : a)) : rates[0];
  return pick?.price ?? null;
}

const emptyTier = (threshold: number): PriceTier => ({ input_tokens_above: threshold, input: null, output: null, cache_read: null, cache_write: null, cache_write_lifetimes: [] });

/**
 * The tier and the lifetime a cache-write rule is keyed by, where its condition is `all` of exactly two predicates:
 * `request.context_tokens` `gt N` (threshold N) or `gte N` (N less 1), N whole and the threshold 0 or more, and a
 * lifetime (`lifetimeKey`). Null on every other rule.
 */
function tierLifetime(rule: Pick<PricingRule, "operation" | "when">): { threshold: number; lifetime: { lifetime_s: number | null; lifetime_value: string | null } } | null {
  const when = rule.when;
  if (rule.operation !== "set" || when?.kind !== "all" || when.conditions.length !== 2) return null;
  const context = when.conditions.find((item) => item.kind === "predicate" && item.field === "request.context_tokens");
  const other = when.conditions.find((item) => item !== context);
  if (context?.kind !== "predicate" || other === undefined || (context.op !== "gt" && context.op !== "gte") || typeof context.value !== "number") return null;
  const threshold = context.op === "gt" ? context.value : context.value - 1;
  if (!Number.isInteger(threshold) || threshold < 0) return null;
  const lifetime = lifetimeKey({ operation: rule.operation, when: other });
  return lifetime ? { threshold, lifetime } : null;
}

/**
 * A price in the parts sources are compared on (2.6), read from the normalized rules: the base rule of `text.input`,
 * `text.output`, `text.cache_read` and `text.cache_write` (`when: null`, `set`, US dollars per million tokens; where
 * there are several, the last listed, as `price_in` is read); the tiers, from the rules of those four meters whose
 * condition is one predicate on `request.context_tokens`, `gt N` (threshold N) or `gte N` (N less 1), one tier per
 * threshold, ascending, null where such a rule is in another unit or its threshold is not a whole number of 0 or more;
 * and everything else of the price, `other`, compared as a whole. The cache-write prices keyed by lifetime
 * (`lifetimeKey`, US dollars per million tokens) are also read out, in the order of the rules, as
 * `cache_write_lifetimes`: published beside the base prices, and compared as the cache write (`writesClash` in
 * safe.ts), not as part of `other`. So are those of a tier: a cache-write rule whose condition is `all` of the tier's
 * `request.context_tokens` predicate and a lifetime (`lifetimeKey`) gives the tier's `cache_write_lifetimes` (1.17.0),
 * compared with the tier; where the tier states no plain write price, its `cache_write` is the price of the shortest
 * of those lifetimes (`defaultWrite`). Null =
 * the record states no price (no rule).
 */
export function priceParts(pricing: Pricing): PriceParts | null {
  const rules = pricing.rules;
  if (rules === null || rules.length === 0) return null;
  const parts: PriceParts = { input: null, output: null, cache_read: null, cache_write: null, cache_write_lifetimes: [], tiers: [], other: [] };
  const tiers = new Map<number, PriceTier>();
  const bases: Record<PartName, number[]> = { input: [], output: [], cache_read: [], cache_write: [] };
  let readable = true;
  for (const rule of rules) {
    const part = PART_OF[rule.meter];
    if (part && rule.when === null && perMillionTokens(rule)) {
      bases[part].push(rule.amount);
      continue;
    }
    const when = rule.when;
    if (part && rule.operation === "set" && when?.kind === "predicate" && when.field === "request.context_tokens" && (when.op === "gt" || when.op === "gte")) {
      const threshold = typeof when.value === "number" ? (when.op === "gt" ? when.value : when.value - 1) : Number.NaN;
      if (!perMillionTokens(rule) || !Number.isInteger(threshold) || threshold < 0) {
        readable = false;
        continue;
      }
      const tier = tiers.get(threshold) ?? emptyTier(threshold);
      tier[part] = rule.amount;
      tiers.set(threshold, tier);
      continue;
    }
    const keyed = part === "cache_write" && perMillionTokens(rule) ? lifetimeKey(rule) : null;
    if (keyed) {
      parts.cache_write_lifetimes.push({ ...keyed, price: rule.amount });
      continue;
    }
    const tierKeyed = part === "cache_write" && perMillionTokens(rule) ? tierLifetime(rule) : null;
    if (tierKeyed) {
      const tier = tiers.get(tierKeyed.threshold) ?? emptyTier(tierKeyed.threshold);
      tier.cache_write_lifetimes.push({ ...tierKeyed.lifetime, price: rule.amount });
      tiers.set(tierKeyed.threshold, tier);
      continue;
    }
    parts.other.push(rule);
  }
  for (const part of Object.keys(bases) as PartName[]) {
    const amounts = bases[part];
    parts[part] = (amounts.length === 1 ? amounts[0] : pricing.rule_order === "listed" ? amounts.at(-1) : undefined) ?? null;
  }
  // A tier whose writes are keyed by lifetime and that states no plain write price: its `cache_write` is the price of
  // its default write, the shortest lifetime (the first listed where none is in seconds), the write a client that
  // reads one price per tier takes, as it takes the shortest of the base lifetimes for the base (since 1.17.0).
  for (const tier of tiers.values()) if (tier.cache_write === null) tier.cache_write = defaultWrite(tier.cache_write_lifetimes);
  parts.tiers = readable ? [...tiers.values()].sort((a, b) => a.input_tokens_above - b.input_tokens_above) : null;
  return parts;
}

/** Where pi's catalog is read (PI_URL of schema.ts, kept here too so that this file needs no schema). */
export const PI_CATALOG_URL = "https://pi.dev/api/models";

/**
 * pi's price as a pricing record, where it is the safe price (docs/design/sources-side-by-side.md, 5.2): its four prices
 * and its tiers as rules of the same shape as an imported price (US dollars per million tokens, the base rules first,
 * then each tier as an override on request.context_tokens above its threshold), coverage partial, and one evidence
 * item: pi's catalog, on the day of its snapshot. `priceParts` reads it back as pi's numbers.
 */
export function pricingOfPi(price: PriceStatement, access: string): Pricing {
  const unit = { name: "token", quantity: 1000000 };
  const parts = ["input", "output", "cache_read", "cache_write"] as const;
  const rule = (part: (typeof parts)[number], amount: number, threshold: number | null): PricingRuleInput => ({
    id: threshold === null ? `pi.cost.${part}` : `pi.cost.tiers[${threshold}].${part}`,
    when: threshold === null ? null : { kind: "predicate", field: "request.context_tokens", op: "gt", value: threshold },
    meter: `text.${part}`,
    operation: "set",
    amount,
    currency: "USD",
    unit,
    applies_to: "all_usage",
    source_path: null,
  });
  const rules: PricingRuleInput[] = [
    ...parts.flatMap((part) => (price[part] === null ? [] : [rule(part, price[part], null)])),
    ...(price.tiers ?? []).flatMap((tier) => parts.flatMap((part) => (tier[part] === null ? [] : [rule(part, tier[part], tier.input_tokens_above)]))),
  ];
  return derivePricing({
    coverage: "partial",
    billing: access === "api" ? "per_use" : "unknown",
    reference_ref: null,
    rules,
    rule_order: "listed",
    unparsed: [],
    evidence: [{ kind: "listed", url: PI_CATALOG_URL, date: price.date, note: "Pi's catalog lists this price for the entry; no other source states one." }],
  });
}
