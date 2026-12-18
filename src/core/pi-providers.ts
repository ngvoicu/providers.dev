// meta.directory.pi_routes of /api/v3/meta: which providers.dev provider each of Pi's providers is, with an API key and
// with a subscription login, and how that is known. Made once, when the data is built, from
// data/authored/pi-providers.yaml and the providers of the catalog alone: nothing of it is read from Pi's model catalog,
// so a Pi provider has a route exactly when the file has a line for it. It sets nothing of an entry.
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
  /** Always []: Pi's catalog is not imported. */
  base_urls: string[];
  /** Always null: Pi's catalog is not imported. */
  models: number | null;
  /** True where data/authored/pi-providers.yaml has a line for it: always, since only its lines are published. */
  reviewed: boolean;
  /** With an API key. Null: Pi offers no API key for it. */
  api_key: PiProviderAccess | null;
  /** With a sign-in Pi marks as a subscription. Null: Pi has none for it. */
  login: PiProviderAccess | null;
}

export interface PiProvidersInput {
  /** data/authored/pi-providers.yaml; undefined where there is none, and then no Pi provider is published. */
  file: PiProvidersFile | undefined;
  /** The providers of the published catalog. */
  catalog: ReadonlySet<string>;
}

const FILE = "data/authored/pi-providers.yaml";
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const published = (evidence: { kind: PublishedEvidence["kind"]; url: string; date: string; note?: string | undefined }[]): PublishedEvidence[] =>
  evidence.map((item) => ({ kind: item.kind, url: item.url, date: item.date, note: item.note ?? null }));

/** Every Pi provider of data/authored/pi-providers.yaml with the providers.dev providers it is, by Pi's id, and what the build should say. */
export function piProviders(input: PiProvidersInput): { providers: PiProvider[]; issues: Issue[] } {
  const issues: Issue[] = [];
  const lines = input.file?.providers ?? {};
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
    return {
      pi_provider: id,
      base_urls: [],
      models: null,
      reviewed: true,
      api_key: line.api_key === "none" ? null : way(id, "api_key", line.api_key),
      login: line.login === undefined || line.login === "none" ? null : way(id, "login", line.login),
    };
  });
  return { providers, issues };
}
