// What every step of resolve() shares: the catalog being put together, the issues and exclusions it reports, the
// declarations the authored files make for its entries, and the small helpers more than one step uses.
import type { CacheRetention } from "../cache.ts";
import type { StatedEffort } from "../effort.ts";
import { isObject, type Json, type JsonObject } from "../merge.ts";
import type { SafeQuantity } from "../safe.ts";
import {
  NS,
  type AuthoredModel,
  type Catalog,
  type DraftProvenance,
  type Evidence,
  type Exclusion,
  type Issue,
  type MeasuredLimit,
  type ModelExtension,
  type ObservedFile,
  type ProviderExtension,
  type Provenance,
  type PublishedEvidence,
  type PublishedModel,
  type UnknownStatement,
} from "../schema.ts";
import type { ResolveInput } from "./types.ts";

/** What every step of resolve() shares, under the names the function gives them. */
export interface ResolveState {
  readonly input: ResolveInput;
  readonly issues: Issue[];
  readonly exclusions: Exclusion[];
  readonly catalog: Catalog;
  readonly retentionDeclarations: Map<PublishedModel, CacheRetention>;
  readonly priceReferences: Map<PublishedModel, { ref: string; evidence: Evidence[] }>;
  readonly pricingDeclarations: Map<PublishedModel, NonNullable<AuthoredModel["pricing"]>>;
  /** What an override states of a price that no rule can say (`price_conditions`), with the rule's evidence. */
  readonly priceConditions: Map<PublishedModel, { texts: string[]; evidence: Evidence[] }>;
  /** Entries whose override marks the active price promotional (`promotional: true`). */
  readonly pricePromotional: Set<PublishedModel>;
  /** Resolved `provider/model` refs carrying a promotional price (including via a priced reference). */
  readonly promotionalRefs: Set<string>;
  readonly controlDeclarations: Map<PublishedModel, NonNullable<AuthoredModel["request_controls"]>>;
  /** An override's statement of the default effort (`default_effort`), with its rule's evidence. */
  readonly effortStatements: Map<PublishedModel, StatedEffort>;
  /** providers.dev's statements of why a quantity has no value (an override's `unknown`), with the rule's evidence. */
  readonly unknownDeclarations: Map<PublishedModel, Partial<Record<Exclude<SafeQuantity, "price">, { statement: UnknownStatement; evidence: readonly Evidence[] }>>>;
  /** The entry a `provider/model` names in the catalog as it stands now. */
  readonly lookup: (ref: string | null | undefined) => PublishedModel | undefined;
  /** The models.dev last-changed date of an entry, else the date of the import. */
  readonly upstreamChangedDate: (ref: string) => string | null;
}

export function newState(input: ResolveInput): ResolveState {
  const issues: Issue[] = [];
  const exclusions: Exclusion[] = [];
  const catalog: Catalog = {};
  const retentionDeclarations = new Map<PublishedModel, CacheRetention>();
  const priceReferences: ResolveState["priceReferences"] = new Map();
  const pricingDeclarations = new Map<PublishedModel, NonNullable<AuthoredModel["pricing"]>>();
  /** What an override states of a price that no rule can say (`price_conditions`), with the rule's evidence. */
  const priceConditions = new Map<PublishedModel, { texts: string[]; evidence: Evidence[] }>();
  const pricePromotional = new Set<PublishedModel>();
  const promotionalRefs = new Set<string>();
  const controlDeclarations = new Map<PublishedModel, NonNullable<AuthoredModel["request_controls"]>>();
  /** An override's statement of the default effort (`default_effort`), with its rule's evidence. */
  const effortStatements = new Map<PublishedModel, StatedEffort>();
  /** providers.dev's statements of why a quantity has no value (an override's `unknown`), with the rule's evidence. */
  const unknownDeclarations = new Map<PublishedModel, Partial<Record<Exclude<SafeQuantity, "price">, { statement: UnknownStatement; evidence: readonly Evidence[] }>>>();

  const lookup = (ref: string | null | undefined): PublishedModel | undefined => {
    const parts = ref ? splitRef(ref) : null;
    return parts ? catalog[parts.provider]?.models[parts.model] : undefined;
  };
  const upstreamChangedDate = (ref: string): string | null => input.upstreamChanged?.entries[ref]?.changed ?? input.upstreamDate ?? null;

  return { input, issues, exclusions, catalog, retentionDeclarations, pricingDeclarations, priceReferences, priceConditions, pricePromotional, promotionalRefs, controlDeclarations, effortStatements, unknownDeclarations, lookup, upstreamChangedDate };
}

export const RESERVED = new Set(["id", "models", NS]);

/**
 * The providers_dev records while the catalog is being put together: only the classification is there from the
 * start, and the steps below add to it. Step 6 publishes each record with every key (`publishModel`, `publishProvider`).
 */
export type DraftModel = Pick<ModelExtension, "origin" | "access"> & {
  provenance?: DraftProvenance[];
  inherited?: { from: string; fields: string[] };
  limits?: { measured?: MeasuredLimit[]; from_measurement?: ("context" | "output")[] };
  evidence?: Evidence[];
};
export type DraftProvider = Pick<ProviderExtension, "origin" | "access" | "access_basis" | "access_reviewed"> & {
  access_source?: string;
  note?: string;
  evidence?: Evidence[];
  provenance?: DraftProvenance[];
};

export function modelExt(model: JsonObject): DraftModel {
  return model[NS] as unknown as DraftModel;
}
export function provExt(provider: JsonObject): DraftProvider {
  return provider[NS] as unknown as DraftProvider;
}

/** Published evidence always has its note, null where none was written. */
export function publishEvidence(items: readonly Evidence[] | undefined): PublishedEvidence[] {
  return (items ?? []).map((item) => ({ kind: item.kind, url: item.url, date: item.date, note: item.note ?? null }));
}

/** A published correction always has `value` and `upstream`: null where the operation or models.dev has none. */
export function publishProvenance(items: readonly DraftProvenance[] | undefined): Provenance[] {
  return (items ?? []).map((change) => ({
    path: change.path,
    op: change.op,
    value: change.value ?? null,
    had_upstream: change.had_upstream,
    upstream: change.upstream ?? null,
    reason: change.reason,
    evidence: publishEvidence(change.evidence),
  }));
}


/** `provider/model`: provider ids never contain a slash, model ids often do. */
export function splitRef(ref: string): { provider: string; model: string } | null {
  const at = ref.indexOf("/");
  if (at <= 0 || at === ref.length - 1) return null;
  return { provider: ref.slice(0, at), model: ref.slice(at + 1) };
}


/** The day a limits row was measured: its `date`, else the date in the folder name of its `source`. */
export function limitDate(limit: { date?: string | null; source: string }): string | undefined {
  return limit.date ?? /(\d{4}-\d{2}-\d{2})/.exec(limit.source)?.[1];
}

/**
 * Whether a models.dev `cost` lists a price above 0: some number in it, other than the conditions (`when`) and the
 * factors (`multipliers`), is not 0. A cost whose every price is 0 lists none.
 */
export function listsPrice(cost: Json): boolean {
  if (typeof cost === "number") return cost !== 0;
  if (Array.isArray(cost)) return cost.some(listsPrice);
  if (!isObject(cost)) return false;
  return Object.entries(cost).some(([key, value]) => key !== "when" && key !== "multipliers" && listsPrice(value));
}


/**
 * A cache run is published where it is the newest of its access method, client, model and setting (`latest`), or the
 * one that gives the setting's value (`stands`, groundtruth's counting rules: the newest that counts, where the newest
 * is held back), and was not taken with a client that lacked what the route needs.
 */
export const published = (run: ObservedFile["cache"][number]): boolean => (run.latest === true || run.stands) && !run.lacks;

export function newestDate(dates: (string | undefined)[]): string | undefined {
  return dates.filter((date): date is string => Boolean(date)).sort().at(-1);
}
