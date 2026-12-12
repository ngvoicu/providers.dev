// Offline Node loader for a locally built v2 dataset (`data/published/v2`).
// Build-time / CLI / test helper only: never sends network requests and never imported by `worker/`.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DevinPageCheckSnapshot } from "../../src/core/devin-check.ts";
import {
  Entry,
  Evaluations,
  Evidence,
  Examples,
  Meta,
  ProviderHeader,
  ProviderReadingResponse,
  type ReadingJSON,
} from "../../src/core/v2/contract.ts";
import type { ExpandedV2Entry, ProofDataset, V2EvaluationsJSON, V2EvidenceJSON } from "../../src/core/v2/proof-report.ts";
import { loadDevinPageCheck } from "./devin-check.ts";
import { loadCacheReasons } from "./proof-cache.ts";

function readShardedProvider<T>(dir: string, parse: (value: unknown) => T): Map<string, T> {
  const out = new Map<string, T>();
  if (!existsSync(dir)) return out;
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith(".json")) continue;
    const shard = JSON.parse(readFileSync(join(dir, file), "utf8")) as Record<string, unknown>;
    for (const [model, raw] of Object.entries(shard)) {
      out.set(model, parse(raw));
    }
  }
  return out;
}

const emptyEvidence = (): V2EvidenceJSON => ({
  sources: [],
  changes: [],
  statements: [],
  raw_prices: [],
  pi_values: [],
});

const emptyEvaluations = (): V2EvaluationsJSON => ({
  cache: [],
  limits: [],
  cache_selections: [],
  cache_proofs: [],
});

/**
 * Load a built v2 snapshot (`data/published/v2`) into the pure `ProofDataset` structure.
 * Optionally restrict provider loading via `providers` (defaults to every catalog provider present).
 */
export function loadProofDataset(
  v2Dir: string,
  options: { providers?: readonly string[]; devinCheck?: DevinPageCheckSnapshot | null } = {},
): ProofDataset {
  const metaPath = join(v2Dir, "meta.json");
  if (!existsSync(metaPath)) {
    throw new Error(`No built v2 dataset found at ${v2Dir} (missing meta.json). Run \`npm run data\` first.`);
  }
  const meta = Meta.parse(JSON.parse(readFileSync(metaPath, "utf8")));

  const indexPath = join(v2Dir, "index.json");
  const indexRaw = existsSync(indexPath)
    ? (JSON.parse(readFileSync(indexPath, "utf8")) as { providers?: unknown[] })
    : {};
  const providers = (indexRaw.providers ?? []).map((item) => ProviderHeader.parse(item));

  const entriesRoot = join(v2Dir, "entries");
  const availableProviders = existsSync(entriesRoot) ? readdirSync(entriesRoot).sort() : [];
  const targetProviders = options.providers
    ? [...new Set(options.providers)].filter((p) => availableProviders.includes(p)).sort()
    : availableProviders;

  const entries = new Map<string, ExpandedV2Entry>();
  const cacheReasons = loadCacheReasons(v2Dir);
  const readings = new Map<string, ReadingJSON>();

  for (const provider of targetProviders) {
    const entryMap = readShardedProvider(join(entriesRoot, provider), (raw) => Entry.parse(raw));
    const evidenceMap = readShardedProvider(join(v2Dir, "evidence", provider), (raw) => Evidence.parse(raw));
    const evalMap = readShardedProvider(join(v2Dir, "evaluations", provider), (raw) => Evaluations.parse(raw));
    for (const [model, entry] of entryMap) {
      const ref = `${provider}/${model}`;
      entries.set(ref, {
        entry,
        cache_reasons: cacheReasons[ref],
        evidence: evidenceMap.get(model) ?? emptyEvidence(),
        evaluations: evalMap.get(model) ?? emptyEvaluations(),
      });
    }
    const readingPath = join(v2Dir, "readings", `${provider}.json`);
    if (existsSync(readingPath)) {
      const parsed = ProviderReadingResponse.parse(JSON.parse(readFileSync(readingPath, "utf8")));
      readings.set(provider, parsed.data);
    }
  }

  const examplesPath = join(v2Dir, "examples.json");
  let examples: ProofDataset["examples"];
  if (existsSync(examplesPath)) {
    const bytes = readFileSync(examplesPath);
    const parsed = Examples.parse(JSON.parse(bytes.toString("utf8")));
    examples = {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      case_count: parsed.cases.length,
    };
  }

  const devinCheck = options.devinCheck !== undefined ? options.devinCheck : loadDevinPageCheck(resolve(v2Dir, "../.."));
  return {
    meta,
    entries,
    providers,
    readings,
    ...(examples ? { examples } : {}),
    ...(devinCheck ? { devin_check: devinCheck } : {}),
  };
}
