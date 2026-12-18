// meta.directory.pi_routes of /api/v3/meta: which providers.dev provider each of Pi's providers is, with an API key and
// with a subscription login, and how that is known. Made once, when the data is built, from
// data/authored/pi-providers.yaml and the providers of the catalog: a Pi provider has a route exactly when the file has
// a line for it, so Pi's catalog never adds, drops or changes a route. Pi's catalog as imported (plain facts that
// crossed the fence, scripts/lib/pi-fence.ts) gives each provider its base URLs and model count, and says which of its
// providers the file has no line for yet. Pi's models are paired with entries through the same lines (`blockPairs`).
// It sets nothing of an entry.
import type { PiProviderFacts } from "./pi.ts";
import type { Issue, PiProvidersFile, PiWayIn, PublishedEvidence } from "./schema.ts";

/** One way into a Pi provider, and the providers.dev providers it is. */
export interface PiProviderAccess {
  /** The providers.dev provider ids. Several: one of them, not known which. Empty: not on providers.dev. */
  providers: string[];
  /** same_id: the providers.dev provider with Pi's id. authored: written in pi-providers.yaml. none: nothing pairs it. alias: no longer made. */
  match: "same_id" | "alias" | "authored" | "none";
  reason: string | null;
  evidence: PublishedEvidence[];
}

export interface PiProvider {
  pi_provider: string;
  /** The base URLs Pi's catalog gives its models. [] where Pi's catalog was not imported, or no longer has the provider. */
  base_urls: string[];
  /** How many models Pi's catalog lists for it. Null where Pi's catalog was not imported, or no longer has the provider. */
  models: number | null;
  /** True where data/authored/pi-providers.yaml has a line for it: always, since only its lines are published. */
  reviewed: boolean;
  /** With an API key. Null: Pi offers no API key for it. */
  api_key: PiProviderAccess | null;
  /** With a sign-in Pi marks as a subscription. Null: Pi has none for it. */
  login: PiProviderAccess | null;
}

export interface PiProvidersInput {
  /** Pi's providers as imported; null where there is no Pi data in this dataset. */
  facts: PiProviderFacts[] | null;
  /** data/authored/pi-providers.yaml; undefined where there is none, and then no Pi provider is published. */
  file: PiProvidersFile | undefined;
  /** The providers of the published catalog. */
  catalog: ReadonlySet<string>;
}

const FILE = "data/authored/pi-providers.yaml";
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const published = (evidence: { kind: PublishedEvidence["kind"]; url: string; date: string; note?: string | undefined }[]): PublishedEvidence[] =>
  evidence.map((item) => ({ kind: item.kind, url: item.url, date: item.date, note: item.note ?? null }));

/**
 * The catalog provider the Pi import lays each Pi provider's models on, for every Pi provider of
 * data/authored/pi-providers.yaml: the one provider its API key is (or its login, where Pi has no key); of several, the
 * one with Pi's id, else none; of none, none. A catalog provider takes the models of one Pi provider: the one with its
 * id, else the first by id; any other gets none. A Pi provider the file has no line for is paired by equal ids alone
 * (src/core/pi.ts, `matchPi`).
 */
export function blockPairs(input: Pick<PiProvidersInput, "file" | "catalog">): Record<string, string | null> {
  const lines = input.file?.providers ?? {};
  const ids = Object.keys(lines).sort(byText);
  const stated = new Map<string, string | null>();
  for (const id of ids) {
    const line = lines[id]!;
    const way = line.api_key !== "none" ? line.api_key : line.login;
    if (way === undefined || way === "none") continue;
    const known = way === "same_id" ? [id].filter((provider) => input.catalog.has(provider)) : way.providers.filter((provider) => input.catalog.has(provider));
    stated.set(id, known.length === 1 ? known[0]! : known.includes(id) ? id : null);
  }
  const pairs: Record<string, string | null> = {};
  for (const [id, provider] of stated) {
    if (provider === null) {
      pairs[id] = null;
      continue;
    }
    const claimants = [...stated].filter(([, target]) => target === provider).map(([other]) => other);
    const keeper = claimants.includes(provider) ? provider : claimants[0];
    pairs[id] = keeper === id ? provider : null;
  }
  return pairs;
}

/**
 * Every Pi provider of data/authored/pi-providers.yaml with the providers.dev providers it is, by Pi's id, and what the
 * build should say: a provider of Pi's catalog the file has no line for (pi-provider-unreviewed), and a line for one
 * Pi's catalog no longer has (pi-provider-orphan). Neither changes a route.
 */
export function piProviders(input: PiProvidersInput): { providers: PiProvider[]; issues: Issue[] } {
  const issues: Issue[] = [];
  const lines = input.file?.providers ?? {};
  const facts = new Map((input.facts ?? []).map((item) => [item.pi_provider, item]));
  // Without the file (a dataset made for a test), nothing is reviewed and nothing is said.
  if (input.facts && input.file) {
    for (const id of [...facts.keys()].sort(byText)) {
      if (!Object.hasOwn(lines, id)) issues.push({ level: "warning", code: "pi-provider-unreviewed", target: `pi/${id}`, message: `Pi's catalog has the provider ${id}, which ${FILE} has no line for. It has no Pi route until it has one; add a line.` });
    }
    for (const id of Object.keys(lines).sort(byText)) {
      if (!facts.has(id)) issues.push({ level: "warning", code: "pi-provider-orphan", target: `pi/${id}`, message: `${FILE} has a line for the Pi provider ${id}, which Pi's catalog no longer has. Its route is published as written; delete the line if Pi dropped the provider.` });
    }
  }
  const way = (piProvider: string, which: "api_key" | "login", line: Exclude<PiWayIn, "none">): PiProviderAccess => {
    if (line === "same_id") {
      if (input.catalog.has(piProvider)) return { providers: [piProvider], match: "same_id", reason: "providers.dev has a provider with Pi's id.", evidence: [] };
      issues.push({ level: "warning", code: "pi-provider-unmatched", target: `pi/${piProvider}`, message: `${FILE} states same_id for ${which} of the Pi provider ${piProvider}, but the catalog has no provider ${piProvider}. It is published as not on providers.dev.` });
      return { providers: [], match: "none", reason: `The catalog has no provider ${piProvider}.`, evidence: [] };
    }
    const known = line.providers.filter((id) => input.catalog.has(id));
    for (const id of line.providers) {
      if (!input.catalog.has(id)) issues.push({ level: "warning", code: "pi-provider-unknown", target: `pi/${piProvider}`, message: `${FILE} names ${id} for ${which} of the Pi provider ${piProvider}, which the catalog does not have. It is left out of the match.` });
    }
    return { providers: [...new Set(known)], match: "authored", reason: line.reason, evidence: published(line.evidence) };
  };
  const providers = Object.keys(lines).sort(byText).map((id): PiProvider => {
    const line = lines[id]!;
    const fact = facts.get(id);
    return {
      pi_provider: id,
      base_urls: fact ? [...fact.base_urls] : [],
      models: fact ? fact.models : null,
      reviewed: true,
      api_key: line.api_key === "none" ? null : way(id, "api_key", line.api_key),
      login: line.login === undefined || line.login === "none" ? null : way(id, "login", line.login),
    };
  });
  return { providers, issues };
}
