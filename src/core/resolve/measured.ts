// Steps 3 and 3b of resolve(): the models that exist only because we measured them, then the catalog as it stands
// before any exclusion.
import type { Json } from "../merge.ts";
import { NS, type Catalog, type Evidence, type PublishedModel } from "../schema.ts";
import { inherit } from "./baseline.ts";
import { limitDate, provExt, published, type ResolveState } from "./state.ts";
import type { CatalogBefore } from "./types.ts";

/** What step 3 leaves for step 5: the URL of a measurement's source, and the routes no provider is mapped to. */
export interface MeasuredModels {
  sourceUrl: (path: string) => string;
  unmapped: ReadonlySet<string>;
}

/** 3. Models that exist only because we measured them on a route upstream does not list. */
export function addMeasuredModels(state: ResolveState): MeasuredModels {
  const { input, catalog, issues, lookup } = state;
  const observed = input.observed;
  const sourceUrl = (path: string): string => (observed ? `${observed.repository}/blob/main/${path}` : path);
  const unmapped = new Set<string>();
  const ensureMeasuredModel = (route: string, id: string, base: string | null | undefined, evidence: Evidence): string | null => {
    const mapped = input.routes[route];
    const provider = mapped ? catalog[mapped.provider] : undefined;
    if (!mapped || !provider) {
      if (!unmapped.has(route)) {
        unmapped.add(route);
        issues.push({
          level: "warning",
          code: "unmapped-route",
          target: route,
          message: `Measurements on route "${route}" have no provider to land on. Add it to data/authored/routes.yaml and data/authored/providers/.`,
        });
      }
      return null;
    }
    const ref = `${mapped.provider}/${id}`;
    if (!provider.models[id]) {
      const model = { id } as PublishedModel;
      model[NS] = { origin: "added", access: provExt(provider).access, evidence: [evidence] } as unknown as Json;
      if (base && lookup(base)) inherit(state, model, base, ref);
      else if (base) {
        // The measurement may name the canonical model rather than an entry: the lab's own entry is then found by its
        // canonical id (labEntry), and nothing else is taken from it.
        const canonical = Object.values(catalog).some((item) => Object.values(item.models).some((entry) => entry.canonical_id === base));
        if (canonical) model.canonical_id = base;
        else {
          issues.push({
            level: "warning",
            code: "base-model-unmatched",
            target: ref,
            message: `The base model "${base}" of ${ref} is neither an entry nor the canonical id of one: the entry has no canonical model and no reference price.`,
          });
        }
      }
      if (!model.name) model.name = id;
      provider.models[id] = model;
    }
    return ref;
  };

  if (observed) {
    // The base model of a measured model is the first any of its rows names, cache runs then limit evaluations: a
    // row with none (a later run's raw result may not carry it) does not leave the entry without its model.
    const baseOf = new Map<string, string>();
    for (const row of [...observed.cache.filter((run) => published(run) && !run.models_dev), ...observed.limits.filter((limit) => !limit.models_dev)]) {
      if (!row.base_model) continue;
      const key = `${row.route}/${row.model}`;
      const named = baseOf.get(key);
      if (named === undefined) baseOf.set(key, row.base_model);
      else if (named !== row.base_model) {
        issues.push({ level: "warning", code: "base-model-differs", target: key, message: `The measurements of ${row.model} on route ${row.route} name two base models, ${named} and ${row.base_model}. The first is used.` });
      }
    }
    for (const run of observed.cache) {
      if (!published(run) || run.models_dev) continue;
      ensureMeasuredModel(run.route, run.model, run.base_model || baseOf.get(`${run.route}/${run.model}`), { kind: "measured", url: sourceUrl(run.source), date: run.date });
    }
    for (const limit of observed.limits) {
      if (limit.models_dev) continue;
      const date = limitDate(limit);
      if (date) ensureMeasuredModel(limit.route, limit.model, limit.base_model || baseOf.get(`${limit.route}/${limit.model}`), { kind: "measured", url: sourceUrl(limit.source), date });
    }
  }

  return { sourceUrl, unmapped };
}

/**
 * 3b. The catalog as it stands now, before any exclusion, recorded as plain rows for a part of the build that comes
 * after resolve() (docs/design/pi-source.md, section k): pi's catalog is matched against it.
 */
export function catalogBefore(catalog: Catalog): CatalogBefore {
  const before: CatalogBefore = { providers: Object.keys(catalog), entries: [] };
  for (const [providerId, provider] of Object.entries(catalog)) {
    for (const [modelId, model] of Object.entries(provider.models)) {
      const api = model.api;
      const endpoints = typeof api === "object" && api !== null && !Array.isArray(api) ? Object.values(api) : [];
      const baseUrls = endpoints.flatMap((endpoint) => {
        if (typeof endpoint !== "object" || endpoint === null || Array.isArray(endpoint)) return [];
        const url = (endpoint as Record<string, unknown>).base_url;
        return typeof url === "string" ? [url] : [];
      });
      before.entries.push({ provider: providerId, model: modelId, base_urls: baseUrls });
    }
  }
  return before;
}
