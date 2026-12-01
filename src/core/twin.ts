// The API twin of a subscription entry, and the price it is counted at (API 1.18.0).
//
// A subscription entry is not paid per token. A client that counts what a session would cost (pi-provimux,
// pi-cache-keeper) counts it at the list price of the same model on the maker's own API: its twin. The choice is made
// here, once, for every entry, and published; no client guesses it.
//
// The twin is, in this order:
//   1. the entry's canonical model (`canonical_id`), where it names an API entry in the catalog at the maker's own
//      provider (the provider the canonical id begins with): the entry of that id, or else the first by id whose own
//      canonical model it is;
//   2. an entry rule of data/authored/api-twins.yaml, with the maker's page as evidence;
//   3. a provider rule there: the maker's API entry with the same id (Claude login -> anthropic, Codex login -> openai).
// Never a different model: an authored twin whose canonical model is not the entry's fails the build. With none, the
// twin is null and `api_twin_unknown_reason` says why. `counted_price` is the twin's `safe.price`, copied whole.
import { clone, type Json } from "./merge.ts";
import { NS, type ApiTwin, type ApiTwinUnknown, type ApiTwins, type Issue, type ModelExtension, type PublishedModel, type PublishedProvider, type PublishedEvidence } from "./schema.ts";

type Catalog = Record<string, PublishedProvider>;

export interface TwinInput {
  catalog: Catalog;
  rules: ApiTwins | undefined;
  /** Entries a catalog-wide rule left out, by ref, with the rule's id. */
  ruledOut: ReadonlyMap<string, string>;
  /** Entries an override left out (`exclude: true`), by ref, with its reason. */
  excluded: ReadonlyMap<string, string>;
  /** The date of the models.dev import. */
  upstreamDate: string | null;
}

const ext = (model: PublishedModel): ModelExtension => model[NS] as unknown as ModelExtension;
const providerAccess = (provider: PublishedProvider): string => (provider[NS] as unknown as { access: string }).access;

function split(ref: string): { provider: string; model: string } | null {
  const at = ref.indexOf("/");
  return at <= 0 || at === ref.length - 1 ? null : { provider: ref.slice(0, at), model: ref.slice(at + 1) };
}

/** The canonical model of an API entry: its own canonical_id, else its provider and id. */
const canonicalOf = (providerId: string, model: PublishedModel): string => (typeof model.canonical_id === "string" ? model.canonical_id : `${providerId}/${model.id}`);

/** The newest dated evidence, as the date and the page of a choice. */
function newest(evidence: readonly PublishedEvidence[]): { source: string | null; date: string | null } {
  let best: { source: string | null; date: string | null } = { source: null, date: null };
  for (const item of evidence) if (item.date && (best.date === null || item.date > best.date)) best = { source: item.url, date: item.date };
  return best;
}

/** Where the entry's canonical model comes from: a correction of it, the entry providers.dev added, or the import. */
function canonicalSource(model: PublishedModel, upstreamDate: string | null): { source: string | null; date: string | null } {
  const extension = ext(model);
  const corrections = extension.provenance.filter((change) => change.path === "canonical_id");
  if (corrections.length > 0) return newest(corrections.flatMap((change) => change.evidence));
  if (extension.origin === "added") return newest(extension.evidence.filter((item) => item.kind !== "listed"));
  return { source: null, date: upstreamDate };
}

/**
 * The API twin of every subscription entry, written into its record (`api_twin`, `api_twin_unknown_reason`), with
 * `counted_price` left for `layCounted`. Every other entry gets null in all three.
 */
export function chooseTwins(input: TwinInput): Issue[] {
  const { catalog } = input;
  const issues: Issue[] = [];
  const entryRules = new Map((input.rules?.entries ?? []).map((rule) => [rule.entry, rule]));
  const providerRules = new Map((input.rules?.providers ?? []).map((rule) => [rule.provider, rule]));
  const used = new Set<string>();

  /** The API entry `ref`, where it is in the catalog at a provider reached by API key. */
  const apiEntry = (ref: string): PublishedModel | undefined => {
    const parts = split(ref);
    const provider = parts ? catalog[parts.provider] : undefined;
    return parts && provider && providerAccess(provider) === "api" ? provider.models[parts.model] : undefined;
  };
  /** Why the API entry `ref` is not in the catalog. */
  const whyMissing = (ref: string, lab: string): string => {
    const rule = input.ruledOut.get(ref);
    if (rule) return `The maker's API entry ${ref} is left out of the catalog by the rule ${rule}.`;
    const excluded = input.excluded.get(ref);
    if (excluded) return `The maker's API entry ${ref} is left out of the catalog: ${excluded}`;
    if (!catalog[lab]) return `The catalog has no API provider ${lab}, so no API entry of ${ref}.`;
    return `The maker's API provider ${lab} has no entry ${ref.slice(lab.length + 1)} in the catalog.`;
  };
  /** The maker's API entry of a canonical model: the entry of that id, else the first by id whose canonical model it is. */
  const ofCanonical = (canonical: string, self: PublishedModel): string | null => {
    const parts = split(canonical);
    const lab = parts ? catalog[parts.provider] : undefined;
    if (!parts || !lab || providerAccess(lab) !== "api") return null;
    const exact = lab.models[parts.model];
    if (exact && exact !== self) return canonical;
    const serving = Object.values(lab.models)
      .filter((item) => item !== self && canonicalOf(parts.provider, item) === canonical)
      .map((item) => item.id)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return serving[0] !== undefined ? `${parts.provider}/${serving[0]}` : null;
  };

  for (const [providerId, provider] of Object.entries(catalog)) {
    for (const model of Object.values(provider.models)) {
      const extension = ext(model);
      const ref = `${providerId}/${model.id}`;
      let twin: ApiTwin | null = null;
      let unknown: ApiTwinUnknown | null = null;
      if (extension.access === "subscription") {
        const canonical = typeof model.canonical_id === "string" ? model.canonical_id : null;
        const byCanonical = canonical ? ofCanonical(canonical, model) : null;
        const entryRule = entryRules.get(ref);
        const providerRule = providerRules.get(providerId);
        if (entryRule) used.add(ref);
        if (byCanonical) {
          twin = { id: byCanonical, basis: "canonical_id", ...canonicalSource(model, input.upstreamDate) };
          if (entryRule) issues.push({ level: "warning", code: "api-twin-redundant", target: ref, message: `The canonical model of ${ref} names its API twin ${byCanonical}; the rule for it in data/authored/api-twins.yaml is not used. Remove it.` });
        } else if (entryRule || providerRule) {
          const rule = entryRule ?? providerRule!;
          const chosen = entryRule ? entryRule.twin : `${providerRule!.lab}/${model.id}`;
          const page = newest(rule.evidence.map((item) => ({ kind: item.kind, url: item.url, date: item.date, note: item.note ?? null })));
          if (chosen === null) {
            unknown = { kind: entryRule!.unknown!.kind, text: entryRule!.unknown!.text, date: page.date, evidence_url: page.source };
          } else {
            const found = apiEntry(chosen);
            const parts = split(chosen)!;
            if (!found) {
              unknown = { kind: "not_listed", text: whyMissing(chosen, parts.provider), date: page.date, evidence_url: page.source };
              if (entryRule) issues.push({ level: "warning", code: "api-twin-not-listed", target: ref, message: `The API twin data/authored/api-twins.yaml names for ${ref}, ${chosen}, is not an API entry in the catalog. The entry is published with no twin.` });
            } else if (canonical !== null && canonicalOf(parts.provider, found) !== canonical) {
              issues.push({ level: "error", code: "api-twin-conflict", target: ref, message: `The API twin data/authored/api-twins.yaml names for ${ref}, ${chosen}, is of the canonical model ${canonicalOf(parts.provider, found)}, and ${ref} is of ${canonical}. A twin is the same model, never another.` });
            } else {
              twin = { id: chosen, basis: "authored", ...page };
            }
          }
        } else if (canonical) {
          const parts = split(canonical);
          unknown = { kind: "not_listed", text: parts ? whyMissing(canonical, parts.provider) : `The canonical model ${canonical} names no provider.`, date: null, evidence_url: null };
        } else {
          unknown = { kind: "not_established", text: "No canonical model is recorded for this entry, and providers.dev has not mapped it to an API entry yet.", date: null, evidence_url: null };
          // Reported where providers.dev keeps the rules (data/authored/api-twins.yaml): there, a rule is missing.
          if (input.rules) issues.push({ level: "warning", code: "api-twin-unmapped", target: ref, message: `${ref} is a subscription entry with no canonical model and no rule in data/authored/api-twins.yaml: it is published with no API twin. Add a rule.` });
        }
      }
      extension.api_twin = twin;
      extension.api_twin_unknown_reason = unknown;
      extension.counted_price = null;
    }
  }
  for (const rule of input.rules?.entries ?? []) {
    if (used.has(rule.entry)) continue;
    issues.push({ level: "warning", code: "api-twin-orphan", target: rule.entry, message: `data/authored/api-twins.yaml has a rule for ${rule.entry}, which is not a subscription entry in the catalog. Remove it.` });
  }
  for (const rule of input.rules?.providers ?? []) {
    if (catalog[rule.provider]) continue;
    issues.push({ level: "warning", code: "api-twin-orphan", target: rule.provider, message: `data/authored/api-twins.yaml has a rule for the provider ${rule.provider}, which is not in the catalog. Remove it.` });
  }
  return issues;
}

/**
 * `counted_price` of every entry with a twin: the twin's `safe.price`, copied whole. Run once the twins' safe values
 * are final, and again after anything that changes them (Pi's statements, scripts/lib/publish.ts).
 */
export function layCounted(catalog: Catalog): void {
  for (const provider of Object.values(catalog)) {
    for (const model of Object.values(provider.models)) {
      const extension = ext(model);
      const twin = extension.api_twin;
      const parts = twin ? split(twin.id) : null;
      const found = parts ? catalog[parts.provider]?.models[parts.model] : undefined;
      extension.counted_price = found ? (clone(ext(found).safe.price as unknown as Json) as unknown as ModelExtension["counted_price"]) : null;
    }
  }
}
