// The effort of an entry (API 1.28.0): whether the reasoning effort may change mid-conversation (`effort_updates`) and
// the effort a request gets when it names none (the default effort), for the entry and for each of its APIs that states
// its own. Worked out once, when the data is built, into `providers_dev.effort` (the summary's `effort`), and read into
// the readings (`effort_updates`, `default_effort`, `effort_by_api`). Pure: no file, no network, no clock.
//
// Where each is read. The switch: `capabilities.effort_updates` of the entry, and of an API `api.<api>.capabilities`,
// as published (models.dev's, or a hand correction's). Nothing is ever invented where the entry is silent. The default:
// by one order of sources, the first that states it: a hand correction (an override that set it: providers.dev), the
// provider's own documentation (`provider-docs`, a set's `effort` of the entry, with its page and the day it was read),
// models.dev (the imported `capabilities.reasoning.default`). A default is an effort only: a reasoning default of
// another type (a toggle, a budget of tokens) states no effort. The documentation speaks for the entry as a whole; an
// API's own default is the entry's, or a correction's, as published.
//
// models.dev's default is taken only on the labs' own first-party APIs (FIRST_PARTY_APIS). On every other provider
// (a reseller, a gateway, a cloud that hosts many labs, a subscription, a login, a plan) the default is only what a hand
// correction or a plan's statement (an override's `default_effort`, with the page in its evidence) or the provider's
// own documentation states. The source a default names is the evidence of that entry: of the newest items, the one
// whose address names the entry's model (its last path segment), else the first.
import { isObject, type JsonObject } from "./merge.ts";

/** Where a default effort is from. */
export const EFFORT_SOURCES = ["providers.dev", "provider-docs", "models.dev"] as const;
export type EffortSource = (typeof EFFORT_SOURCES)[number];

/** The source of a default effort, with the page and the day that give it. */
export interface EffortFrom {
  source: EffortSource;
  /** The day of the evidence: the correction's newest evidence, the day the page was read, the models.dev import. Null = none recorded. */
  date: string | null;
  /** The page that states it; https://models.dev for models.dev. Null = none recorded. */
  evidence_url: string | null;
}

/** The effort of one API of the entry, where that API states its own switch or default. */
export interface EffortOfApi {
  /** The key of the API in the entry's `api` (responses, messages, chat-completions). */
  api: string;
  /** The API's own `effort_updates`, else the entry's. Null = not stated. */
  updates: boolean | null;
  /** The API's own default effort, else the entry's. Null = not stated. */
  default: string | null;
  /** Where `default` is from. Null where it is null. */
  default_from: EffortFrom | null;
}

/** `providers_dev.effort` of an entry, and `effort` of its summary. Every key always present. */
export interface Effort {
  /** Whether the reasoning effort may change mid-conversation, for a request format with no item in `apis`. Null = not stated. */
  updates: boolean | null;
  /** The effort a request gets when it names none, for a request format with no item in `apis`. Null = not stated. */
  default: string | null;
  /** Where `default` is from. Null where it is null. */
  default_from: EffortFrom | null;
  /** One item per API of the entry that states its own switch or default, in the entry's order. [] = none does. */
  apis: EffortOfApi[];
}

/**
 * The providers whose entries are a model lab's own API, where models.dev's default effort is taken. A list, not the
 * catalog's access class: a reseller or a subscription that uses an API key is classed `api` too (OpenCode Go).
 */
export const FIRST_PARTY_APIS: ReadonlySet<string> = new Set([
  "anthropic", // Anthropic's Claude API
  "openai", // OpenAI's API
  "google", // Google's Gemini API (not Vertex, Google Cloud's, which hosts other labs' models)
  "xai", // xAI's API
  "meta", // Meta's Model API
  "moonshotai", // Moonshot AI's Kimi API, international
  "moonshotai-cn", // and in China
  "deepseek", // DeepSeek's API
  "mistral", // Mistral's API
  "alibaba", // Alibaba Cloud Model Studio's API, international (not its Token Plan or Coding Plan)
  "alibaba-cn", // and in China
  "zai", // Z.AI's API, Zhipu's international one (not its coding plan)
  "zhipuai", // Zhipu AI's API (bigmodel.cn; not its coding plan)
  "minimax", // MiniMax's API (minimax.io; not its coding plan)
  "minimax-cn", // and minimax.cn
  "cohere", // Cohere's API
  "inception", // Inception Labs' API
]);

/** The effort record of an entry that states neither. */
export const NO_EFFORT: Effort = { updates: null, default: null, default_from: null, apis: [] };

/** What the provider's own documentation states of an entry's default effort, with its page and the day it was read. */
export interface DocumentedEffort {
  value: string;
  date: string;
  evidence_url: string;
}

/** An item of evidence, as an override gives it. */
interface Source {
  url: string;
  date?: string | null;
}

/** A correction as the published entry records it: its path, and the evidence it rests on. */
interface Correction {
  path: string;
  evidence: readonly Source[];
}

/** An override's statement of the default effort (`default_effort`), with the rule's evidence. */
export interface StatedEffort {
  value: string;
  evidence: readonly Source[];
}

export interface EffortInput {
  /** The published entry: the import with every override applied. */
  model: JsonObject;
  /** The corrections of the entry (`provenance`). */
  provenance: readonly Correction[];
  origin: "upstream" | "added";
  /** The last day models.dev changed this entry. */
  importedDate: string | null;
  /** What the entry's own provider's documentation states. Null = no set speaks for the entry, or states no default. */
  documented: DocumentedEffort | null;
  /** The entry's provider id. models.dev's default is taken on FIRST_PARTY_APIS only. */
  provider: string;
  /** The model's id at its provider: the evidence whose address names it is that entry's. */
  modelId: string;
  /** An override's statement of the default (`default_effort`). Null = none. */
  stated: StatedEffort | null;
}

/** The switch of a capabilities object: a boolean, else not stated. */
function switchOf(capabilities: unknown): boolean | null {
  return isObject(capabilities) && typeof capabilities.effort_updates === "boolean" ? capabilities.effort_updates : null;
}

/** The default effort of a capabilities object: `reasoning.default` of type effort (or no type) with a value. */
export function defaultOf(capabilities: unknown): string | null {
  const reasoning = isObject(capabilities) && isObject(capabilities.reasoning) ? capabilities.reasoning : undefined;
  const stated = reasoning && isObject(reasoning.default) ? reasoning.default : undefined;
  if (!stated || (stated.type !== undefined && stated.type !== "effort")) return null;
  return typeof stated.value === "string" && stated.value !== "" ? stated.value : null;
}

/** Whether a correction's path holds the default at `prefix` (`capabilities`, `api.messages.capabilities`). */
function touches(path: string, prefix: string): boolean {
  const target = `${prefix}.reasoning.default`;
  return target === path || target.startsWith(`${path}.`) || path.startsWith(`${target}.`);
}

/** The last path segment of an address, without its fragment or query: the page's own name. */
const lastSegment = (url: string): string => {
  try {
    return new URL(url).pathname.replace(/\/+$/, "").split("/").pop() ?? "";
  } catch {
    return "";
  }
};

/**
 * The evidence of one entry among a rule's: the newest items, and of those the one whose address names the entry's
 * model (`.../models/gpt-6-sol` for gpt-6-sol), else the first of them. No item with a date: no date and no page.
 */
export function evidenceFor(sources: readonly Source[], modelId: string): EffortFrom {
  const dated = sources.filter((one) => one.date);
  const newest = dated.reduce<string | null>((best, one) => (best === null || one.date! > best ? one.date! : best), null);
  const candidates = dated.filter((one) => one.date === newest);
  const own = candidates.find((one) => lastSegment(one.url) === modelId) ?? candidates[0];
  return own ? { source: "providers.dev", date: own.date!, evidence_url: own.url } : { source: "providers.dev", date: null, evidence_url: null };
}

/** The evidence of the corrections that set a default at `prefix`, for the entry; null = no correction did. */
function corrected(provenance: readonly Correction[], prefix: string, modelId: string): EffortFrom | null {
  const changes = provenance.filter((change) => touches(change.path, prefix));
  return changes.length === 0 ? null : evidenceFor(changes.flatMap((change) => change.evidence), modelId);
}

/**
 * The effort record of an entry, and, where the provider's documentation and the published entry state two defaults,
 * both (`differs`): the documentation's is published, and the build warns.
 */
export function effortOf(input: EffortInput): { effort: Effort; differs: { documented: string; entry: string } | null } {
  const { model, provenance, origin, importedDate, documented, provider, modelId, stated } = input;
  const published = defaultOf(model.capabilities);
  // models.dev's default is taken on a lab's own API only (null where nobody else states one).
  const imported: EffortFrom | null = origin === "upstream" ? (FIRST_PARTY_APIS.has(provider) ? { source: "models.dev", date: importedDate, evidence_url: "https://models.dev" } : null) : { source: "providers.dev", date: null, evidence_url: null };
  let value: string | null = null;
  let from: EffortFrom | null = null;
  let differs: { documented: string; entry: string } | null = null;
  const handCorrected = corrected(provenance, "capabilities", modelId);
  if (stated) {
    value = stated.value;
    from = evidenceFor(stated.evidence, modelId);
  } else if (published !== null && handCorrected) {
    value = published;
    from = handCorrected;
  } else if (documented) {
    if (published !== null && published !== documented.value) differs = { documented: documented.value, entry: published };
    value = documented.value;
    from = { source: "provider-docs", date: documented.date, evidence_url: documented.evidence_url };
  } else if (published !== null && imported) {
    value = published;
    from = imported;
  }
  const updates = switchOf(model.capabilities);
  const apis: EffortOfApi[] = [];
  for (const [api, spec] of Object.entries(isObject(model.api) ? model.api : {})) {
    const capabilities = isObject(spec) ? spec.capabilities : undefined;
    const ownSwitch = switchOf(capabilities);
    const ownCorrected = corrected(provenance, `api.${api}.capabilities`, modelId);
    const ownStated = defaultOf(capabilities);
    // An API's own default, as the entry's: a correction's, else models.dev's on a lab's own API only.
    const ownFrom = ownStated === null ? null : (ownCorrected ?? imported);
    const ownDefault = ownFrom === null ? null : ownStated;
    if (ownSwitch === null && ownDefault === null) continue;
    apis.push({
      api,
      updates: ownSwitch ?? updates,
      default: ownDefault ?? value,
      default_from: ownDefault !== null ? ownFrom : from,
    });
  }
  return { effort: { updates, default: value, default_from: from, apis }, differs };
}

/** The effort values of a request format: the item of `apis` for it, else the entry's own. */
export function effortFor(effort: Pick<Effort, "updates" | "default" | "apis">, api: string | null): { updates: boolean | null; default: string | null } {
  const item = api === null ? undefined : effort.apis.find((one) => one.api === api);
  return item ? { updates: item.updates, default: item.default } : { updates: effort.updates, default: effort.default };
}
