// /api/v1/pi-providers: which providers.dev provider each provider of Pi's catalog is, with an API key and with a
// subscription login, and how that is known. Since API 1.11.0. Made once, when the data is built, from Pi's catalog as
// imported (plain facts that crossed the fence, scripts/lib/pi-fence.ts), data/authored/pi-providers.yaml and the
// Pi import's own provider match (equal ids, then data/authored/pi-aliases.yaml). It sets nothing of an entry.
import type { PiProviderFacts } from "./pi.ts";
import type { Issue, PiAliases, PiProvidersFile, PiWayIn, PublishedEvidence } from "./schema.ts";

/** One way into a Pi provider, and the providers.dev providers it is. */
export interface PiProviderAccess {
  /** The providers.dev provider ids. Several: one of them, not known which. Empty: not on providers.dev. */
  providers: string[];
  /** same_id: providers.dev has a provider with Pi's id. alias: the Pi import pairs the two (pi-aliases.yaml). authored: written in pi-providers.yaml. none: nothing pairs it. */
  match: "same_id" | "alias" | "authored" | "none";
  reason: string | null;
  evidence: PublishedEvidence[];
}

export interface PiProvider {
  pi_provider: string;
  /** The base URLs Pi's catalog gives its models. [] where Pi's catalog was not imported. */
  base_urls: string[];
  /** How many models Pi's catalog lists for it. Null where Pi's catalog was not imported. */
  models: number | null;
  /** True where data/authored/pi-providers.yaml has a line for it: someone checked the match. */
  reviewed: boolean;
  /** With an API key. Null: Pi offers no API key for it. */
  api_key: PiProviderAccess | null;
  /** With a sign-in Pi marks as a subscription. Null: Pi has none for it. */
  login: PiProviderAccess | null;
}

export interface PiProvidersInput {
  /** Pi's providers as imported; null where there is no Pi data in this dataset. */
  facts: PiProviderFacts[] | null;
  /** data/authored/pi-providers.yaml; undefined where there is none, and then no line is missed. */
  file: PiProvidersFile | undefined;
  aliases: PiAliases | undefined;
  /** The providers of the published catalog. */
  catalog: ReadonlySet<string>;
}

const FILE = "data/authored/pi-providers.yaml";
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const own = <T>(record: Record<string, T>, key: string): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);
const published = (evidence: { kind: PublishedEvidence["kind"]; url: string; date: string; note?: string | undefined }[]): PublishedEvidence[] =>
  evidence.map((item) => ({ kind: item.kind, url: item.url, date: item.date, note: item.note ?? null }));

/** The Pi import's provider match: the catalog's provider with Pi's id, else the same_as of pi-aliases.yaml. */
function importMatch(piProvider: string, input: PiProvidersInput): PiProviderAccess {
  if (input.catalog.has(piProvider)) return { providers: [piProvider], match: "same_id", reason: "providers.dev has a provider with Pi's id.", evidence: [] };
  const line = input.aliases ? own(input.aliases.providers, piProvider) : undefined;
  if (line?.same_as !== undefined && input.catalog.has(line.same_as)) return { providers: [line.same_as], match: "alias", reason: line.reason ?? null, evidence: published(line.evidence ?? []) };
  return { providers: [], match: "none", reason: `Neither the Pi import nor ${FILE} pairs it with a provider of providers.dev.`, evidence: [] };
}

/** Every provider of Pi's catalog with the providers.dev providers it is, by Pi's id, and what the build should say. */
export function piProviders(input: PiProvidersInput): { providers: PiProvider[]; issues: Issue[] } {
  const issues: Issue[] = [];
  const lines = input.file?.providers ?? {};
  const facts = new Map((input.facts ?? []).map((item) => [item.pi_provider, item]));
  if (input.facts) {
    for (const id of Object.keys(lines)) {
      if (!facts.has(id)) issues.push({ level: "warning", code: "pi-provider-orphan", target: `pi/${id}`, message: `${FILE} has a line for the Pi provider ${id}, which Pi's catalog no longer has. It is not published; delete the line.` });
    }
  }
  const ids = input.facts ? [...facts.keys()] : Object.keys(lines);
  const way = (piProvider: string, which: "api_key" | "login", line: PiWayIn): PiProviderAccess => {
    if (line === "import") {
      const found = importMatch(piProvider, input);
      if (found.match === "none") issues.push({ level: "warning", code: "pi-provider-unmatched", target: `pi/${piProvider}`, message: `${FILE} takes the Pi import's match for ${which} of the Pi provider ${piProvider}, but the import pairs it with no provider. It is published as not on providers.dev.` });
      return found;
    }
    if (line === "none") return { providers: [], match: "none", reason: null, evidence: [] };
    const known = line.providers.filter((id) => input.catalog.has(id));
    for (const id of line.providers) {
      if (!input.catalog.has(id)) issues.push({ level: "warning", code: "pi-provider-unknown", target: `pi/${piProvider}`, message: `${FILE} names ${id} for ${which} of the Pi provider ${piProvider}, which the catalog does not have. It is left out of the match.` });
    }
    if (which === "api_key") {
      const imported = importMatch(piProvider, input);
      const target = imported.providers[0];
      if (target !== undefined && !known.includes(target)) issues.push({ level: "notice", code: "pi-provider-not-import", target: `pi/${piProvider}`, message: `${FILE} says the Pi provider ${piProvider} is ${known.join(" or ") || "not on providers.dev"}; the Pi import lays its models' Pi blocks on ${target} (${imported.match === "same_id" ? "the same id" : "pi-aliases.yaml"}).` });
    }
    return { providers: [...new Set(known)], match: "authored", reason: line.reason, evidence: published(line.evidence) };
  };
  const providers = ids.sort(byText).map((id): PiProvider => {
    const line = own(lines, id);
    const fact = facts.get(id);
    // Without the file (a dataset made for a test), nothing is reviewed and nothing is said.
    if (!line && input.file) issues.push({ level: "warning", code: "pi-provider-unreviewed", target: `pi/${id}`, message: `Pi's catalog has the provider ${id}, which ${FILE} has no line for. It is published with the Pi import's match, as not reviewed; add a line.` });
    const apiKey = line ? (line.api_key === "none" ? null : way(id, "api_key", line.api_key)) : importMatch(id, input);
    return {
      pi_provider: id,
      base_urls: fact ? [...fact.base_urls] : [],
      models: fact ? fact.models : null,
      reviewed: line !== undefined,
      api_key: apiKey,
      login: line?.login === undefined ? null : way(id, "login", line.login),
    };
  });
  return { providers, issues };
}
