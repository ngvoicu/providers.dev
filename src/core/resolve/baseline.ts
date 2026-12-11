// Steps 1 and 2 of resolve(): the models.dev import as the baseline, then the providers and models we add.
import { clone, type Json, type JsonObject } from "../merge.ts";
import { NS, type AccessRules, type AuthoredModel, type AuthoredProvider, type PublishedModel, type PublishedProvider } from "../schema.ts";
import { modelExt, provExt, published, RESERVED, type DraftProvider, type ResolveState } from "./state.ts";


/**
 * What an entry we add may take from the upstream entry it names: who the model is, never how this access behaves.
 * A subscription can also take the API list price (`cost`) when its price reference is resolved in step 6.
 */
export const IDENTITY_FIELDS = [
  "name",
  "description",
  "family",
  "type",
  "open_weights",
  "knowledge",
  "release_date",
  "last_updated",
  "canonical_id",
] as const;


function classify(id: string, rules: AccessRules): Pick<DraftProvider, "access" | "access_basis" | "access_reviewed" | "access_source"> {
  const named = rules.providers[id];
  if (named) {
    return { access: named.access, access_basis: named.basis, access_reviewed: true, ...(named.source ? { access_source: named.source } : {}) };
  }
  for (const pattern of rules.patterns) {
    if (new RegExp(pattern.match).test(id)) return { access: pattern.access, access_basis: pattern.basis, access_reviewed: false };
  }
  return { access: rules.default, access_basis: rules.default_basis, access_reviewed: false };
}


/** The site a page is on, by its last two host labels (`docs.devin.ai` and `devin.ai` are one site). Null = no URL. */
export function siteOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase().split(".").slice(-2).join(".");
  } catch {
    return null;
  }
}

/** Pi's model catalog: the one address a Pi-listed entry cites (`piListedBasis`). */
export const PI_CATALOG_URL = "https://pi.dev/api/models";

/**
 * Whether an entry rests on Pi's catalog listing the model for its plan: `listed` evidence of its own whose address is
 * Pi's catalog, on an entry that names the API entry whose list price it refers to (`inherits`) and declares no price
 * of its own. Such an entry has the API list price as a reference, no cache or limit of the API entry, and what Pi's
 * catalog states laid over it once Pi's part is read (scripts/lib/publish.ts checks there that Pi still lists it).
 */
export function piListedBasis(model: Pick<AuthoredModel, "inherits" | "pricing" | "evidence">): boolean {
  return model.inherits !== undefined && model.pricing === undefined && model.evidence.some((item) => item.kind === "listed" && item.url === PI_CATALOG_URL);
}

/**
 * Whether an entry providers.dev adds by hand to a subscription provider may exist, and why not. One rule:
 * an entry on a subscription is there because the model was evaluated on it (an evaluation of this provider and id in
 * the measurement file, or `measured` evidence of its own), or because the vendor's own model list names it and the
 * vendor's own page states its price: a `pricing` declaration billed `per_use`, with rules, and `documented` evidence
 * on the site of the provider's `doc`; or because Pi's catalog lists the model for the plan (`piListedBasis`, opted
 * into model by model on a provider whose own evidence cites Pi's catalog too), with the API list price it names as a
 * reference. A model the vendor lists without a price on its own page has no entry; it stays in the listing. Null =
 * the entry may exist. An API provider's added entries are not judged here.
 */
export function entryBasis(
  addition: Pick<AuthoredProvider, "id" | "access" | "doc" | "evidence">,
  model: Pick<AuthoredModel, "id" | "inherits" | "pricing" | "evidence">,
  context: { evaluated: boolean; listed: readonly string[] | undefined },
): { level: "error" | "warning"; code: "entry-without-basis" | "entry-not-listed"; message: string } | null {
  if (addition.access !== "subscription") return null;
  if (context.evaluated || model.evidence.some((item) => item.kind === "measured")) return null;
  if (piListedBasis(model)) {
    if (addition.evidence.some((item) => item.kind === "listed" && item.url === PI_CATALOG_URL)) return null;
    return {
      level: "error",
      code: "entry-without-basis",
      message: `${addition.id}/${model.id} rests on Pi's catalog (${PI_CATALOG_URL}), and the provider's own evidence does not cite Pi's catalog as listing its models.`,
    };
  }
  const site = siteOf(addition.doc);
  const pricing = model.pricing;
  const priced = pricing?.billing === "per_use" && (pricing.rules?.length ?? 0) > 0;
  const ownPage = site !== null && (pricing?.evidence ?? []).some((item) => item.kind === "documented" && siteOf(item.url) === site);
  if (!priced || !ownPage) {
    return {
      level: "error",
      code: "entry-without-basis",
      message: `${addition.id}/${model.id} was not evaluated, so it needs the vendor's own price: a pricing declaration billed per_use, with rules, and documented evidence on ${site ?? "the site of the provider's doc page"}.`,
    };
  }
  if (!context.listed?.includes(model.id)) {
    return {
      level: "warning",
      code: "entry-not-listed",
      message: `${addition.id}/${model.id} was not evaluated and the vendor's own model list does not name it${context.listed ? "" : " (there is no list of this provider)"}: the entry is left out.`,
    };
  }
  return null;
}

/** 1. The upstream baseline, untouched except for our namespaced block. */
export function addUpstream(state: ResolveState): void {
  const { input, catalog } = state;
  for (const [id, upstream] of Object.entries(input.upstream)) {
    const provider = clone(upstream) as unknown as PublishedProvider;
    const access = classify(id, input.access);
    provider[NS] = { origin: "upstream", ...access } as unknown as Json;
    for (const model of Object.values(provider.models)) {
      model[NS] = { origin: "upstream", access: access.access } as unknown as Json;
    }
    catalog[id] = provider;
  }
}

/** An entry takes who the model is (`IDENTITY_FIELDS`) from the entry it names, and records what it took. */
export function inherit(state: ResolveState, model: PublishedModel, from: string, target: string): void {
  const { lookup, issues } = state;
  const source = lookup(from);
  if (!source) {
    issues.push({ level: "warning", code: "inherit-target-missing", target, message: `Nothing to inherit: ${from} is not in the catalog.` });
    return;
  }
  const fields: string[] = [];
  for (const field of IDENTITY_FIELDS) {
    if (source[field] !== undefined && model[field] === undefined) {
      (model as JsonObject)[field] = clone(source[field] as Json);
      fields.push(field);
    }
  }
  // An upstream entry at the lab itself is its own canonical model.
  if (model.canonical_id === undefined && source.canonical_id === undefined) {
    model.canonical_id = from;
    fields.push("canonical_id");
  }
  modelExt(model).inherited = { from, fields };
}

/** 2. Providers and models we add. */
export function addAdditions(state: ResolveState): void {
  const { input, catalog, issues, retentionDeclarations, pricingDeclarations, controlDeclarations } = state;
  for (const addition of input.additions) {
    const access = {
      access: addition.access,
      access_basis: addition.access_basis,
      access_reviewed: true,
    };
    let provider = catalog[addition.id];
    if (provider) {
      issues.push({
        level: "warning",
        code: "addition-collides",
        target: addition.id,
        message: `Upstream now has a provider "${addition.id}". Our entry was merged over it; review and turn it into an override or rename it.`,
      });
      provider.name = addition.name;
      if (addition.doc) provider.doc = addition.doc;
      Object.assign(provExt(provider), access);
    } else {
      provider = { id: addition.id, name: addition.name, ...(addition.doc ? { doc: addition.doc } : {}), models: {} } as PublishedProvider;
      provider[NS] = { origin: "added", ...access } as unknown as Json;
      catalog[addition.id] = provider;
    }
    const extension = provExt(provider);
    extension.evidence = addition.evidence;
    if (addition.note) extension.note = addition.note;

    for (const authored of addition.models) {
      const target = `${addition.id}/${authored.id}`;
      const evaluated = Boolean(input.observed && [...input.observed.cache.filter((run) => published(run)), ...input.observed.limits].some((row) => row.model === authored.id && input.routes[row.route]?.provider === addition.id));
      const basis = entryBasis(addition, authored, { evaluated, listed: input.listed?.[addition.id] });
      if (basis) {
        issues.push({ ...basis, target });
        continue;
      }
      const reserved = Object.keys(authored.fields ?? {}).filter((key) => RESERVED.has(key));
      if (reserved.length > 0) {
        issues.push({ level: "error", code: "reserved-field", target, message: `Fields ${reserved.join(", ")} cannot be set by hand.` });
        continue;
      }
      const model = { id: authored.id, ...(clone(authored.fields ?? {}) as JsonObject) } as PublishedModel;
      if (authored.name) model.name = authored.name;
      model[NS] = { origin: "added", access: addition.access, evidence: authored.evidence } as unknown as Json;
      if (authored.inherits) inherit(state, model, authored.inherits, target);
      if (!model.name) model.name = authored.id;
      provider.models[authored.id] = model;
      if (authored.cache_retention) retentionDeclarations.set(model, authored.cache_retention);
      if (authored.pricing) pricingDeclarations.set(model, authored.pricing);
      if (authored.request_controls) controlDeclarations.set(model, authored.request_controls);
    }
  }
}
