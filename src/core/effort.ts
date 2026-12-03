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

/** The effort record of an entry that states neither. */
export const NO_EFFORT: Effort = { updates: null, default: null, default_from: null, apis: [] };

/** What the provider's own documentation states of an entry's default effort, with its page and the day it was read. */
export interface DocumentedEffort {
  value: string;
  date: string;
  evidence_url: string;
}

/** A correction as the published entry records it: its path, and the evidence it rests on. */
interface Correction {
  path: string;
  evidence: readonly { url: string; date?: string | null }[];
}

export interface EffortInput {
  /** The published entry: the import with every override applied. */
  model: JsonObject;
  /** The corrections of the entry (`provenance`). */
  provenance: readonly Correction[];
  origin: "upstream" | "added";
  /** The day of the models.dev import. */
  upstreamDate: string | null;
  /** What the entry's own provider's documentation states. Null = no set speaks for the entry, or states no default. */
  documented: DocumentedEffort | null;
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

/** The newest evidence of the corrections that set a default at `prefix`; null = no correction did. */
function corrected(provenance: readonly Correction[], prefix: string): EffortFrom | null {
  const changes = provenance.filter((change) => touches(change.path, prefix));
  if (changes.length === 0) return null;
  let from: EffortFrom = { source: "providers.dev", date: null, evidence_url: null };
  for (const source of changes.flatMap((change) => change.evidence)) {
    if (source.date && (from.date === null || source.date > from.date)) from = { source: "providers.dev", date: source.date, evidence_url: source.url };
  }
  return from;
}

/**
 * The effort record of an entry, and, where the provider's documentation and the published entry state two defaults,
 * both (`differs`): the documentation's is published, and the build warns.
 */
export function effortOf(input: EffortInput): { effort: Effort; differs: { documented: string; entry: string } | null } {
  const { model, provenance, origin, upstreamDate, documented } = input;
  const published = defaultOf(model.capabilities);
  const imported: EffortFrom = origin === "upstream" ? { source: "models.dev", date: upstreamDate, evidence_url: "https://models.dev" } : { source: "providers.dev", date: null, evidence_url: null };
  let value = published;
  let from: EffortFrom | null = null;
  let differs: { documented: string; entry: string } | null = null;
  const handCorrected = corrected(provenance, "capabilities");
  if (published !== null && handCorrected) from = handCorrected;
  else if (documented) {
    if (published !== null && published !== documented.value) differs = { documented: documented.value, entry: published };
    value = documented.value;
    from = { source: "provider-docs", date: documented.date, evidence_url: documented.evidence_url };
  } else if (published !== null) from = imported;
  const updates = switchOf(model.capabilities);
  const apis: EffortOfApi[] = [];
  for (const [api, spec] of Object.entries(isObject(model.api) ? model.api : {})) {
    const capabilities = isObject(spec) ? spec.capabilities : undefined;
    const ownSwitch = switchOf(capabilities);
    const ownDefault = defaultOf(capabilities);
    if (ownSwitch === null && ownDefault === null) continue;
    apis.push({
      api,
      updates: ownSwitch ?? updates,
      default: ownDefault ?? value,
      default_from: ownDefault !== null ? (corrected(provenance, `api.${api}.capabilities`) ?? imported) : from,
    });
  }
  return { effort: { updates, default: value, default_from: from, apis }, differs };
}

/** The effort values of a request format: the item of `apis` for it, else the entry's own. */
export function effortFor(effort: Pick<Effort, "updates" | "default" | "apis">, api: string | null): { updates: boolean | null; default: string | null } {
  const item = api === null ? undefined : effort.apis.find((one) => one.api === api);
  return item ? { updates: item.updates, default: item.default } : { updates: effort.updates, default: effort.default };
}
