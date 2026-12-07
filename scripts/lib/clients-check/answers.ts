// Reads providers.dev's public /api/v2/* answers (with GET + Cache-Control: no-cache and zero unknown query params),
// or from a local built v2 publication (--published data/published/v2) or saved folder (--dataset).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import {
  EntrySummary,
  Examples,
  Meta as V2MetaSchema,
  Page,
  ProviderReadingResponse,
  type ReadingJSON,
  type SummaryJSON,
} from "../../../src/core/v2/contract.ts";
import { API_VERSION, V2_PATHS } from "../../../src/core/v2/routes.ts";
import type { Dataset } from "../reference-reader.ts";
import type { ExamplesChecksums } from "./report.ts";

export const PROVIDERS_DEV = "https://providers.dev";
export const PI_MODELS_URL = "https://pi.dev/api/models";

export type V2Meta = z.infer<typeof V2MetaSchema>;
export type V2Examples = z.infer<typeof Examples>;

export const CLIENT_EXAMPLES_PATHS = {
  provimux: ["internal/provimux/readings/testdata/examples.json"],
  pi_provimux: ["test/fixtures/examples.json", "tests/fixtures/examples.json"],
  pi_cache_keeper: ["tests/fixtures/examples.json", "test/fixtures/examples.json"],
} as const;

export const V2_FILES = {
  meta: "meta.json",
  openapi: "openapi.json",
  examples: "examples.json",
  entries: "entries.json",
  readings: "readings.json",
  piModels: "pi-models.json",
} as const;

export const FILES = {
  meta: "meta.json",
  summaries: "summaries.json",
  listings: "listings.json",
  piProviders: "pi-providers.json",
  piModels: "pi-models.json",
  readings: "readings.json",
} as const;

/** A complete, single-snapshot /api/v2/* answer bundle. */
export interface V2Answers {
  api_version: string;
  meta: V2Meta;
  entries: SummaryJSON[];
  readings: ReadingJSON[];
  examples_bytes: string;
  examples_sha256: string;
  examples: V2Examples;
  /** Reading response payload sizes summed across providers (0 when loaded from index/saved without re-measuring). */
  readings_bytes: number;
  /** Optional Pi model catalog (Pi provider id -> model id -> Pi model) for unlisted Pi route checks. */
  piModels: Record<string, Record<string, Record<string, unknown>>>;
}

/** Legacy-compatible folder view consumed by routes.ts, provimux-names.ts, and optional client-runner.ts seams. */
export interface Answers {
  dataset: Dataset;
  piModels: Record<string, Record<string, Record<string, unknown>>>;
}

export type FetchText = (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

export const NO_CACHE_HEADERS = {
  accept: "application/json",
  "cache-control": "no-cache",
  "user-agent": "providers.dev check:clients",
} as const;

export const sha256Hex = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

/** SHA-256 hex digest of a client checkout's pinned examples.json, or null when absent. */
export function clientExamplesChecksum(dir: string, candidates: readonly string[]): string | null {
  for (const rel of candidates) {
    const full = join(dir, rel);
    if (existsSync(full)) return sha256Hex(readFileSync(full));
  }
  return null;
}

export function collectExamplesChecksums(
  siteSha256: string,
  dirs: { provimux?: string; piProvimux?: string; piCacheKeeper?: string },
): ExamplesChecksums {
  return {
    site: siteSha256,
    provimux: dirs.provimux ? clientExamplesChecksum(dirs.provimux, CLIENT_EXAMPLES_PATHS.provimux) : null,
    pi_provimux: dirs.piProvimux ? clientExamplesChecksum(dirs.piProvimux, CLIENT_EXAMPLES_PATHS.pi_provimux) : null,
    pi_cache_keeper: dirs.piCacheKeeper ? clientExamplesChecksum(dirs.piCacheKeeper, CLIENT_EXAMPLES_PATHS.pi_cache_keeper) : null,
  };
}

const defaultFetch: FetchText = (url, init) => fetch(url, init);

async function getText(fetcher: FetchText, url: string): Promise<string> {
  const response = await fetcher(url, { headers: NO_CACHE_HEADERS, signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.text();
}

const getJson = async <T>(fetcher: FetchText, url: string): Promise<T> => JSON.parse(await getText(fetcher, url)) as T;

const EntryPage = Page(EntrySummary);

function normalizeOrigin(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "").replace(/\/api\/v2$/, "");
}

/**
 * Fetch a consistent /api/v2/* snapshot. Non-paged endpoints are requested with zero query parameters
 * (since /api/v2/* rejects unknown query parameters with HTTP 400) and `Cache-Control: no-cache`.
 */
export async function fetchV2Answers(options: {
  baseUrl?: string;
  fetcher?: FetchText;
  includePiModels?: boolean;
} = {}): Promise<V2Answers> {
  const origin = normalizeOrigin(options.baseUrl ?? process.env.PROVIDERS_DEV ?? PROVIDERS_DEV);
  const fetcher = options.fetcher ?? defaultFetch;
  const [metaRaw, openapiRaw, examplesBytes] = await Promise.all([
    getJson<unknown>(fetcher, `${origin}${V2_PATHS.meta}`),
    getJson<{ info?: { version?: unknown } }>(fetcher, `${origin}${V2_PATHS.openapi}`),
    getText(fetcher, `${origin}${V2_PATHS.examples}`),
  ]);
  const meta = V2MetaSchema.parse(metaRaw);
  const api_version = typeof openapiRaw.info?.version === "string" ? openapiRaw.info.version : API_VERSION;
  const examples = Examples.parse(JSON.parse(examplesBytes));
  const examples_sha256 = sha256Hex(examplesBytes);

  const entries: SummaryJSON[] = [];
  for (let offset: number | null = 0; offset !== null; ) {
    const page = EntryPage.parse(await getJson<unknown>(fetcher, `${origin}${V2_PATHS.entries}?limit=200&offset=${offset}`));
    if (page.meta.dataset_version !== meta.dataset_version || page.meta.generated_at !== meta.generated_at) {
      throw new Error(`providers.dev changed its dataset while reading ${V2_PATHS.entries}: expected ${meta.dataset_version}, got ${page.meta.dataset_version}`);
    }
    entries.push(...page.data);
    offset = page.next_offset;
  }

  const ids = [...meta.directory.providers].sort();
  const readings: ReadingJSON[] = [];
  let readings_bytes = 0;
  for (let at = 0; at < ids.length; at += 8) {
    readings.push(
      ...(await Promise.all(
        ids.slice(at, at + 8).map(async (id) => {
          const text = await getText(fetcher, `${origin}/api/v2/readings/${encodeURIComponent(id)}`);
          readings_bytes += Buffer.byteLength(text, "utf8");
          const body = ProviderReadingResponse.parse(JSON.parse(text));
          if (body.meta.dataset_version !== meta.dataset_version || body.meta.generated_at !== meta.generated_at) {
            throw new Error(`/api/v2/readings/${id} is of dataset ${body.meta.dataset_version}, expected ${meta.dataset_version}`);
          }
          return body.data;
        }),
      )),
    );
  }

  const piModels = options.includePiModels
    ? await getJson<V2Answers["piModels"]>(fetcher, PI_MODELS_URL)
    : {};

  return { api_version, meta, entries, readings, examples_bytes: examplesBytes, examples_sha256, examples, readings_bytes, piModels };
}

/** Load a local built v2 publication folder (`data/published/v2`) without making HTTP requests. */
export function loadV2Published(dir: string, piProvidersDir?: string): V2Answers {
  const meta = V2MetaSchema.parse(JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")));
  const openapiPath = join(dir, "openapi.json");
  const openapiDoc = existsSync(openapiPath) ? (JSON.parse(readFileSync(openapiPath, "utf8")) as { info?: { version?: string } }) : undefined;
  const api_version = typeof openapiDoc?.info?.version === "string" ? openapiDoc.info.version : API_VERSION;
  const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")) as { entries: unknown[] };
  const entries = index.entries.map((row) => EntrySummary.parse(row));
  const examplesPath = join(dir, "examples.json");
  const examplesBytes = readFileSync(examplesPath, "utf8");
  const examples = Examples.parse(JSON.parse(examplesBytes));
  const examples_sha256 = sha256Hex(examplesBytes);

  const readings: ReadingJSON[] = [];
  let readings_bytes = 0;
  for (const id of [...meta.directory.providers].sort()) {
    const text = readFileSync(join(dir, "readings", `${id}.json`), "utf8");
    readings_bytes += Buffer.byteLength(text, "utf8");
    const parsed = ProviderReadingResponse.parse(JSON.parse(text));
    readings.push(parsed.data);
  }

  const piModels: V2Answers["piModels"] = {};
  if (piProvidersDir && existsSync(piProvidersDir)) {
    for (const route of meta.directory.pi_routes) {
      const file = join(piProvidersDir, `${route.pi_provider}.json`);
      if (!existsSync(file)) continue;
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { id: string; models: Record<string, Record<string, unknown>> };
      piModels[parsed.id] = parsed.models;
    }
  }

  return { api_version, meta, entries, readings, examples_bytes: examplesBytes, examples_sha256, examples, readings_bytes, piModels };
}

/** Project a V2Answers snapshot into the minimal Dataset shape used by route generation and gateway name checks. */
export function datasetFromV2(answers: V2Answers): Dataset {
  const summaries: unknown[] = [];
  const listings: unknown[] = [];
  for (const provider of answers.readings) {
    const models: unknown[] = [];
    for (const reading of provider.readings) {
      for (const offer of reading.offers) models.push(offer);
      if (!reading.entry) continue;
      const tiers = [...new Set(
        reading.pricing.rates.text
          .map(({ when }) => when.context_tokens_gt)
          .filter((value): value is number => typeof value === "number"),
      )]
        .sort((a, b) => a - b)
        .map((input_tokens_above) => ({ input_tokens_above }));
      const nextDates = [...new Set(
        reading.pricing.rates.text.flatMap(({ when }) => [when.date_range?.from, when.date_range?.until])
          .filter((day): day is string => typeof day === "string" && day > answers.meta.generated_at.slice(0, 10)),
      )].sort();
      const firstPi = reading.pi[0];
      const controlItems = Object.entries(reading.controls).map(([id, control]) => ({
        id,
        options: control.options === null ? null : [...new Set(control.options.map((option) => option.value))].map((value) => ({ value })),
      }));
      summaries.push({
        ref: `${reading.provider}/${reading.model}`,
        provider: reading.provider,
        model: reading.model,
        type: reading.type,
        access: reading.access ?? "unknown",
        price_from: reading.pricing.reference?.ref ?? null,
        pi: firstPi ? { ref: `${firstPi.provider}/${firstPi.model}` } : null,
        price_at_publication: {
          next_change: nextDates[0] ? { at: `${nextDates[0]}T00:00:00Z` } : null,
          tiers,
        },
        safe: { price: { source: reading.pricing.stamp.source, sources: [] } },
        request_controls: { items: controlItems },
      });
    }
    if (models.length > 0 || provider.listing !== null) {
      listings.push({ provider: provider.provider, models });
    }
  }
  const pi_providers = answers.meta.directory.pi_routes.map((route) => ({
    pi_provider: route.pi_provider,
    api_key: route.api_key === null ? null : { providers: route.api_key },
    login: route.login === null ? null : { providers: route.login },
  }));
  return { meta: answers.meta, summaries, listings, pi_providers };
}

export function saveV2Answers(dir: string, answers: V2Answers): void {
  mkdirSync(dir, { recursive: true });
  const write = (name: string, value: unknown) => writeFileSync(join(dir, name), `${JSON.stringify(value)}\n`);
  write(V2_FILES.meta, answers.meta);
  write(V2_FILES.openapi, { info: { version: answers.api_version } });
  writeFileSync(join(dir, V2_FILES.examples), answers.examples_bytes);
  write(V2_FILES.entries, answers.entries);
  write(V2_FILES.readings, answers.readings);
  write(V2_FILES.piModels, answers.piModels);
  const adapted = datasetFromV2(answers);
  write(FILES.summaries, adapted.summaries);
  write(FILES.listings, adapted.listings);
  write(FILES.piProviders, adapted.pi_providers);
}

/** Load either a saved V2Answers folder (written by saveV2Answers) or a built `data/published/v2` folder. */
export function loadV2Answers(dir: string, piProvidersDir?: string): V2Answers {
  if (existsSync(join(dir, "index.json")) && existsSync(join(dir, "readings")) && !existsSync(join(dir, V2_FILES.readings))) {
    return loadV2Published(dir, piProvidersDir);
  }
  const meta = V2MetaSchema.parse(JSON.parse(readFileSync(join(dir, V2_FILES.meta), "utf8")));
  const openapiPath = join(dir, V2_FILES.openapi);
  const openapiDoc = existsSync(openapiPath) ? (JSON.parse(readFileSync(openapiPath, "utf8")) as { info?: { version?: string } }) : undefined;
  const api_version = typeof openapiDoc?.info?.version === "string" ? openapiDoc.info.version : API_VERSION;
  const entries = (JSON.parse(readFileSync(join(dir, V2_FILES.entries), "utf8")) as unknown[]).map((row) => EntrySummary.parse(row));
  const readings = JSON.parse(readFileSync(join(dir, V2_FILES.readings), "utf8")) as ReadingJSON[];
  const examplesBytes = readFileSync(join(dir, V2_FILES.examples), "utf8");
  const examples = Examples.parse(JSON.parse(examplesBytes));
  const piModelsPath = join(dir, V2_FILES.piModels);
  const piModels = existsSync(piModelsPath) ? (JSON.parse(readFileSync(piModelsPath, "utf8")) as V2Answers["piModels"]) : {};
  return {
    api_version,
    meta,
    entries,
    readings,
    examples_bytes: examplesBytes,
    examples_sha256: sha256Hex(examplesBytes),
    examples,
    readings_bytes: Buffer.byteLength(JSON.stringify(readings), "utf8"),
    piModels,
  };
}

/** Load the legacy-compatible dataset view saved inside a check:clients output directory (used by client-runner.ts). */
export function loadAnswers(dir: string): Answers {
  const read = (name: string): unknown => JSON.parse(readFileSync(join(dir, name), "utf8"));
  return {
    dataset: {
      meta: read(FILES.meta),
      summaries: read(FILES.summaries) as unknown[],
      listings: read(FILES.listings) as unknown[],
      pi_providers: read(FILES.piProviders) as unknown[],
    },
    piModels: existsSync(join(dir, FILES.piModels)) ? (read(FILES.piModels) as Answers["piModels"]) : {},
  };
}
