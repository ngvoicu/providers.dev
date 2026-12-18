/**
 * What each checked provider API accepts in a request for a model: the readings' `request` blocks. A block is made only
 * for a provider and API data/authored/request-apis.yaml lists, and only from models.dev, the provider's documentation
 * and providers.dev's corrections: never from Pi's catalog, and never from a listing.
 *
 * Which readings get a block:
 * - an entry, when the API is among its APIs;
 * - a listing-only reading, when the record its facts come from has the API (the provider's models.dev record), or
 *   the provider's documentation states a request fact of the model on it; never one only Pi's catalog lists, so the
 *   blocks are the same with or without Pi's data.
 * A provider whose line names `same_api_as` takes that provider's facts for the same model id (its entry, else its
 * models.dev record, and its documentation). The block's own source is then providers.dev, which states the sameness.
 *
 * Each fact takes the value of its highest source: a providers.dev correction, then the documentation, then
 * models.dev. A documented value that models.dev states otherwise is reported. A fact no source states is left out.
 */
import { isDeepStrictEqual } from "node:util";
import { listedBeyondPi, type Listing } from "../listings.ts";
import { isObject, type JsonObject } from "../merge.ts";
import { CapabilitiesSchema } from "../metadata-contract.ts";
import { THINKING_TYPES, type ProviderDocsFile } from "../provider-docs/file.ts";
import { ext, type Catalog, type Issue, type UpstreamCatalog } from "../schema.ts";
import type { RequestApisFile } from "../schema/request-apis.ts";
import type { RequestFactsJSON } from "./contract.ts";
import { groupOffers } from "./readings.ts";

type Source = RequestFactsJSON["source"];
type Fact = Exclude<keyof RequestFactsJSON, "source" | "sources">;
type CacheRulesJSON = NonNullable<NonNullable<RequestFactsJSON["cache_rules"]>["explicit"]>;
interface Stated { source: Source; value: unknown }

/** Highest first. */
const RANK: readonly Source[] = ["providers.dev", "measured", "provider-docs", "models.dev"];
/** The facts in the order a block lists them. */
const FACTS = ["api_version", "thinking_types", "temperature", "tools_strict", "tools_updates", "tools_freeform", "tools_search", "system_updates", "cache_rules"] as const satisfies readonly Fact[];
const TOOL_UPDATES = new Set(["add", "remove", "replace"]);

export interface RequestInput {
  apis: RequestApisFile;
  catalog: Catalog;
  upstream: UpstreamCatalog;
  listings: readonly Listing[];
  docs: readonly ProviderDocsFile[];
  /** The entries the documentation was applied to (resolve()): only theirs take its cache rules, as their own do. */
  documented: ReadonlySet<string>;
}

export interface RequestOutput {
  /** By `provider/model`, each reading's blocks by API. */
  blocks: Map<string, Record<string, RequestFactsJSON>>;
  issues: Issue[];
}

const tokens = (value: unknown): number | undefined => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined);
const strings = (value: unknown): string[] | undefined => (Array.isArray(value) && value.every((item) => typeof item === "string") ? value : undefined);

/** The rules of one caching mode a record states, or none. */
function cacheRules(mode: unknown): CacheRulesJSON | undefined {
  if (!isObject(mode)) return undefined;
  const rules: CacheRulesJSON = {};
  const min = tokens(mode.min_tokens);
  const max = tokens(mode.max_breakpoints);
  const targets = strings(mode.targets);
  if (min !== undefined) rules.min_tokens = min;
  if (max !== undefined) rules.max_breakpoints = max;
  if (targets !== undefined) rules.targets = targets;
  return Object.keys(rules).length > 0 ? rules : undefined;
}

/**
 * What a record states of one API: an entry as resolved (a fact a correction touched is providers.dev's, as is every
 * fact of an entry providers.dev adds), or a models.dev record. Tool facts and system_updates are read on the API
 * only; temperature and the cache rules on the API, else on the model.
 */
function recordFacts(record: JsonObject, api: string, entry: boolean): Map<Fact, Stated> {
  const x = entry ? ext(record) : null;
  const corrected = (path: string): boolean => x !== null && (x.origin === "added" || x.provenance.some((change) =>
    change.path === path || path.startsWith(`${change.path}.`) || change.path.startsWith(`${path}.`)));
  const facts = new Map<Fact, Stated>();
  const put = (fact: Fact, path: string, value: unknown): void => {
    if (value !== undefined) facts.set(fact, { source: corrected(path) ? "providers.dev" : "models.dev", value });
  };
  const endpoint = isObject(record.api) ? record.api[api] : undefined;
  const caps = CapabilitiesSchema.safeParse(isObject(endpoint) ? endpoint.capabilities : undefined).data;
  const root = CapabilitiesSchema.safeParse(record.capabilities).data;
  const at = `api.${api}.capabilities`;
  const tools = caps?.tools;
  put("tools_strict", `${at}.tools.strict`, tools?.strict);
  // A change models.dev names that the contract does not know is withheld rather than dropped from the list.
  put("tools_updates", `${at}.tools.updates`, tools?.updates === undefined ? undefined : tools.updates.every((item) => TOOL_UPDATES.has(item)) ? tools.updates : null);
  put("tools_freeform", `${at}.tools.freeform`, tools?.freeform);
  put("tools_search", `${at}.tools.search`, typeof tools?.search === "boolean" ? tools.search : undefined);
  put("system_updates", `${at}.system_updates`, caps?.system_updates);
  if (caps?.temperature !== undefined) put("temperature", `${at}.temperature`, caps.temperature);
  else put("temperature", "capabilities.temperature", root?.temperature);
  const onApi = caps?.cache !== undefined;
  const cache = onApi ? caps.cache : root?.cache;
  if (isObject(cache)) {
    const explicit = cacheRules(cache.explicit);
    const implicit = cacheRules(cache.implicit);
    if (explicit || implicit) put("cache_rules", onApi ? `${at}.cache` : "capabilities.cache", { ...(explicit ? { explicit } : {}), ...(implicit ? { implicit } : {}) });
  }
  return facts;
}

/** The documentation's request facts of a model, and the explicit cache rules of an entry it was applied to. */
function docsFacts(files: readonly ProviderDocsFile[], provider: string, api: string, model: string, applied: boolean): { facts: Map<Fact, Stated>; cache: CacheRulesJSON | undefined; named: boolean } {
  const facts = new Map<Fact, Stated>();
  let cache: CacheRulesJSON | undefined;
  let named = false;
  for (const file of files) {
    if (!file.providers.includes(provider)) continue;
    const stated = file.request?.[api]?.models[model];
    if (stated) {
      named = true;
      const types = stated.thinking_types;
      if (types) facts.set("thinking_types", { source: "provider-docs", value: Object.fromEntries(THINKING_TYPES.flatMap((type) => (types[type] === undefined ? [] : [[type, types[type]]]))) });
      if (stated.temperature !== undefined) facts.set("temperature", { source: "provider-docs", value: stated.temperature });
    }
    const documented = applied ? file.models[model]?.cache : undefined;
    if (documented && (documented.min_tokens !== undefined || documented.max_breakpoints !== undefined)) {
      cache = { ...(documented.min_tokens !== undefined ? { min_tokens: documented.min_tokens } : {}), ...(documented.max_breakpoints !== undefined ? { max_breakpoints: documented.max_breakpoints } : {}) };
    }
  }
  return { facts, cache, named };
}

export function requestBlocks(input: RequestInput): RequestOutput {
  const { apis, catalog, upstream, listings, docs, documented: applied } = input;
  const blocks = new Map<string, Record<string, RequestFactsJSON>>();
  const issues: Issue[] = [];
  const reported = new Set<string>();
  const reached = new Set<string>();
  const listingOf = new Map(listings.map((listing) => [listing.provider, { ...listing, models: listing.models?.filter(({ listed_by }) => listedBeyondPi(listed_by)) ?? null }]));

  for (const [provider, lines] of Object.entries(apis).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const entries = catalog[provider]?.models ?? {};
    const offers = groupOffers(provider, new Set(Object.keys(entries)), listingOf.get(provider));
    const readings = [...new Set([...Object.keys(entries), ...offers.keys()])];
    if (readings.length === 0) {
      issues.push({ level: "error", code: "request-api-orphan", target: `data/authored/request-apis.yaml#${provider}`, message: `${provider} has no entry and no listing: its request facts would reach no reading.` });
      continue;
    }
    for (const [api, line] of Object.entries(lines).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const from = line.same_api_as ?? provider;
      for (const file of docs) {
        const section = file.request?.[api];
        if (file.providers.includes(from) && section && section.api_version !== line.api_version) {
          issues.push({ level: "error", code: "request-api-orphan", target: `${file.id}#request.${api}`, message: `${file.id} states ${api} facts for API version ${section.api_version}; data/authored/request-apis.yaml publishes ${from}'s ${api} for ${line.api_version ?? "no version"}.` });
        }
      }
      for (const model of readings) {
        const own = entries[model];
        if (own && !(isObject(own.api) && isObject(own.api[api]))) continue;
        // The record the facts come from: the facts provider's entry, else its models.dev record, with the API.
        const entry = catalog[from]?.models[model];
        const imported = upstream[from]?.models[model] as JsonObject | undefined;
        const hasApi = (record: JsonObject | undefined): record is JsonObject => isObject(record?.api) && isObject(record.api[api]);
        const record = hasApi(entry) ? { model: entry, entry: true } : hasApi(imported) ? { model: imported, entry: false } : null;
        const documented = docsFacts(docs, from, api, model, record?.entry === true && applied.has(`${from}/${model}`));
        if (!own && !record && !documented.named) continue;
        if (documented.named) reached.add(`${from}/${api}/${model}`);

        const stated = record ? recordFacts(record.model, api, record.entry) : new Map<Fact, Stated>();
        if (documented.cache) {
          const rules = (stated.get("cache_rules")?.value ?? {}) as { explicit?: CacheRulesJSON; implicit?: CacheRulesJSON };
          stated.set("cache_rules", { source: "provider-docs", value: { ...rules, explicit: { ...rules.explicit, ...documented.cache } } });
        }
        for (const [fact, value] of documented.facts) {
          const current = stated.get(fact);
          const target = `${from}/${model}#request.${api}.${fact}`;
          if (current?.source === "models.dev" && !isDeepStrictEqual(current.value, value.value) && !reported.has(target)) {
            reported.add(target);
            issues.push({ level: "warning", code: "provider-docs-differs", target, message: `The documentation states ${fact} ${JSON.stringify(value.value)} for ${from}/${model} on ${api}; models.dev has ${JSON.stringify(current.value)}. The documentation's value is published.` });
          }
          if (!current || RANK.indexOf(value.source) <= RANK.indexOf(current.source)) stated.set(fact, value);
        }
        if (line.api_version !== undefined) stated.set("api_version", { source: "providers.dev", value: line.api_version });

        // Who says the model is served on this API: providers.dev for an API it names or adds, else the record.
        const ownExt = own ? ext(own) : null;
        const served = from !== provider || (ownExt !== null && (ownExt.origin === "added" || ownExt.provenance.some((change) => change.path === "api" || change.path === `api.${api}`)))
          ? "providers.dev"
          : record ? "models.dev" : "provider-docs";
        const sources: Record<string, Source> = {};
        const facts: Partial<Record<Fact, unknown>> = {};
        for (const fact of FACTS) {
          const value = stated.get(fact);
          if (!value) continue;
          facts[fact] = value.value;
          if (value.source !== served) sources[fact] = value.source;
        }
        const block = { source: served, ...(Object.keys(sources).length > 0 ? { sources } : {}), ...facts } as RequestFactsJSON;
        const key = `${provider}/${model}`;
        blocks.set(key, { ...blocks.get(key), [api]: block });
      }
    }
  }

  for (const file of docs) {
    for (const [api, section] of Object.entries(file.request ?? {})) {
      for (const model of Object.keys(section.models)) {
        if (file.providers.some((provider) => reached.has(`${provider}/${api}/${model}`))) continue;
        issues.push({ level: "warning", code: "provider-docs-orphan", target: `${file.id}#request.${api}.${model}`, message: `${file.id} states ${api} request facts of ${model}, and no reading of ${file.providers.join(", ")} or of a provider data/authored/request-apis.yaml names as the same API has it. Remove the line.` });
      }
    }
  }
  return { blocks, issues };
}
