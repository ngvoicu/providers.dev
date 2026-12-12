// The dataset of the reliability proof report, read from the public API's answers (RP-06). The page at /docs/proof/
// uses the API for every value. Authored reasons for unknown cache lifetimes come from the same publication's
// resolved entries, since the v2 cache contract holds no reason. Build only: nothing of the Worker imports this.
//
// It asks for no more than `buildProofReport` reads: /api/v2/meta, the header and entries of each provider the scope
// names, each such entry with its evidence and evaluations, the readings of the providers whose entries the scope
// takes whole, and the worked examples. A provider or an entry the publication does not hold is left out, and the
// report says the pinned entry is missing; any other failure of the meta, a provider, an entry or a reading stops the
// page. scripts/lib/proof-dataset.ts reads the same from the published folder; tests/proof-page.test.ts holds the two
// reports equal.
import { entryHref } from "../format.ts";
import { Entry, Evaluations, Evidence, Examples, Meta, ProviderDetail, ProviderReadingResponse, type ReadingJSON } from "./contract.ts";
import { DEFAULT_PROOF_SCOPE, type ExpandedV2Entry, type ProofDataset, type ProofScope, type V2ProviderHeaderJSON } from "./proof-report.ts";
import { V2_PATHS } from "./routes.ts";
import type { CacheReasons } from "./proof-report/types.ts";

/** An answer of the API that is neither a success nor "no such resource": the page is not built from half a dataset. */
export class ProofSourceError extends Error {
  status: number;
  constructor(path: string, status: number) {
    super(`${path} answered ${status}`);
    this.status = status;
  }
}

const hex = (bytes: ArrayBuffer): string => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** The providers a scope takes whole (every entry is looked at) and the entries it pins, by provider. */
export function scopeProviders(scope: ProofScope): { whole: string[]; pinned: Map<string, string[]> } {
  const whole = new Set<string>([
    ...scope.groups.flatMap((group) => group.active_providers.map((selector) => selector.provider)),
    ...(scope.recent_releases?.providers ?? []),
  ]);
  const pinned = new Map<string, string[]>();
  for (const { ref } of scope.groups.flatMap((group) => group.entries)) {
    const provider = ref.slice(0, ref.indexOf("/"));
    pinned.set(provider, [...(pinned.get(provider) ?? []), ref.slice(provider.length + 1)]);
  }
  return { whole: [...whole].sort(), pinned };
}

/** The proof report's dataset from the API of one publication: `api` answers a path as the public API does. */
export async function proofDataset(
  api: (path: string) => Promise<Response>,
  scope: ProofScope = DEFAULT_PROOF_SCOPE,
  cacheReasons: Readonly<Record<string, CacheReasons>> = {},
): Promise<ProofDataset> {
  /** The answer at a path, or null where the API has none (404). */
  const ask = async (path: string): Promise<Response | null> => {
    const response = await api(path);
    if (response.status === 404) return null;
    if (!response.ok) throw new ProofSourceError(path, response.status);
    return response;
  };
  const metaAnswer = await ask(V2_PATHS.meta);
  if (!metaAnswer) throw new ProofSourceError(V2_PATHS.meta, 404);
  const meta = Meta.parse(await metaAnswer.json());

  const { whole, pinned } = scopeProviders(scope);
  const providers: V2ProviderHeaderJSON[] = [];
  const entries = new Map<string, ExpandedV2Entry>();
  const readings = new Map<string, ReadingJSON>();
  for (const provider of [...new Set([...whole, ...pinned.keys()])].sort()) {
    const detail = await ask(`${V2_PATHS.providers}/${encodeURIComponent(provider)}`);
    if (!detail) continue;
    const { data } = await detail.json() as { data: unknown };
    const { provider: header, entries: listed } = ProviderDetail.parse(data);
    providers.push(header);
    const held = new Set(listed.map((summary) => summary.model));
    const models = whole.includes(provider) ? [...held] : (pinned.get(provider) ?? []).filter((model) => held.has(model));
    for (const model of models.sort()) {
      const ref = `${provider}/${model}`;
      const answer = await ask(`/api/v2${entryHref(ref)}?expand=evidence,evaluations`);
      if (!answer) continue;
      const { data: expanded } = await answer.json() as { data: Record<string, unknown> };
      const { evidence, evaluations, ...entry } = expanded;
      entries.set(ref, {
        entry: Entry.parse(entry), evidence: Evidence.parse(evidence), evaluations: Evaluations.parse(evaluations),
        cache_reasons: cacheReasons[ref],
      });
    }
    if (whole.includes(provider)) {
      const reading = await ask(`/api/v2/readings/${encodeURIComponent(provider)}`);
      if (reading) readings.set(provider, ProviderReadingResponse.parse(await reading.json()).data);
    }
  }

  // The worked examples every client is tested with: how many cases, and the checksum of the file as served. A
  // publication that has no such file (a test's fixture) gives a report without them, and the page then names none.
  const examples = await api(V2_PATHS.examples);
  if (!examples.ok) return { meta, entries, providers, readings };
  const bytes = await examples.arrayBuffer();
  const parsed = Examples.parse(JSON.parse(new TextDecoder().decode(bytes)));
  return { meta, entries, providers, readings, examples: { sha256: hex(await crypto.subtle.digest("SHA-256", bytes)), case_count: parsed.cases.length } };
}
