// Reads providers.dev's public /api/v3/* answers (with GET + Cache-Control: no-cache and zero unknown query params),
// or from a local built v3 publication (--published data/published/v3) or saved folder (--dataset).
//
// Every loader returns one generation of one publication, or throws, naming the file or address at fault:
// - each envelope (index.json, every entries page, every readings/<provider> answer) states the same
//   (contract_version, dataset_version, generated_at) as meta.json, checked before its body is read;
// - every provider of meta.json's directory has exactly one readings shard, listing-only providers too, holding its own
//   readings, each model once; each entry is there once, and the entries are exactly the readings without
//   listing_only: true;
// - examples.json is pinned by its own sha256 and keeps its own snapshot: it is never compared to the publication's.
// A save (saveV3Answers) takes only answers a loader verified and ends with snapshot.json: their snapshot and the
// sha256 of every file it wrote. loadV3Answers and loadAnswers read a save only through it, so a file changed or
// taken from another save is refused, and either can be told which snapshot the run expects. A folder without
// snapshot.json (saved before saves recorded it, or cut short) cannot show its files are of one generation: refused.
// Pi models are no part of the publication's envelopes: a save binds them by sha256 only.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  EntrySummary,
  Examples,
  Meta as V3MetaSchema,
  Page,
  ProviderReadingResponse,
  ProviderReadings,
  Snapshot,
  type ProviderReadingsJSON,
  type SummaryJSON,
} from "../../../src/core/v3/contract.ts";
import { derivePiPairs } from "../../../src/core/v3/projection.ts";
import { API_VERSION, V3_PATHS } from "../../../src/core/v3/routes.ts";
import { expandCache } from "../../../src/core/v3/select.ts";
import type { Dataset } from "../reference-reader.ts";
import type { ExamplesChecksums } from "./report.ts";

export const PROVIDERS_DEV = "https://providers.dev";
export const PI_MODELS_URL = "https://pi.dev/api/models";

export type V3Meta = z.infer<typeof V3MetaSchema>;
export type V3Examples = z.infer<typeof Examples>;
/** The generation an answer is of: what every envelope of one publication states alike. */
export type V3Snapshot = z.infer<typeof Snapshot>;

export const CLIENT_EXAMPLES_PATHS = {
  provimux: ["internal/provimux/readings/testdata/examples.json"],
  pi_provimux: ["test/fixtures/examples.json", "tests/fixtures/examples.json"],
  pi_cache_keeper: ["tests/fixtures/examples.json", "test/fixtures/examples.json"],
} as const;

export const V3_FILES = {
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

/** The file a save ends with: the snapshot it is of and the sha256 of each file it wrote. */
export const SAVED_SNAPSHOT = "snapshot.json";

/** A complete, single-snapshot /api/v3/* answer bundle. */
export interface V3Answers {
  api_version: string;
  meta: V3Meta;
  entries: SummaryJSON[];
  readings: ProviderReadingsJSON[];
  examples_bytes: string;
  examples_sha256: string;
  examples: V3Examples;
  /** Reading response payload sizes summed across providers (0 when loaded from index/saved without re-measuring). */
  readings_bytes: number;
  /** Optional Pi model catalog (Pi provider id -> model id -> Pi model) for unlisted Pi route checks. */
  piModels: Record<string, Record<string, Record<string, unknown>>>;
}

/** Legacy-compatible folder view consumed by routes.ts and provimux-names.ts. */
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

// ---- one generation

const SNAPSHOT_KEYS = ["contract_version", "dataset_version", "generated_at"] as const;

export const snapshotOf = ({ contract_version, dataset_version, generated_at }: V3Snapshot): V3Snapshot => ({ contract_version, dataset_version, generated_at });

export const snapshotText = (snapshot: V3Snapshot): string => `dataset ${snapshot.dataset_version} of ${snapshot.generated_at} (contract ${snapshot.contract_version})`;

const differing = (a: V3Snapshot, b: V3Snapshot): string[] => SNAPSHOT_KEYS.filter((key) => a[key] !== b[key]);

const REBUILD = "build the publication again (one build writes all of it), or read one built folder whole";
const REFETCH = "providers.dev published another generation while it was read, or serves files of two: run again";
const RESAVE = "save it again from one publication (--published <v3 folder> or --api, with --out <folder>)";

function fail(message: string): never {
  throw new Error(message);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function parsedJson(where: string, text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    return fail(`${where} is not JSON (${error instanceof Error ? error.message : String(error)})`);
  }
}

function fits<T extends z.ZodType>(where: string, schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const first = parsed.error.issues[0];
  return fail(`${where} does not fit the v3 contract (${parsed.error.issues.length} problems; first: ${first ? `${first.path.join(".") || "(the body)"}: ${first.message}` : "unknown"})`);
}

/** An envelope's snapshot, checked against the publication's before anything of its body is read. */
function stamped(where: string, body: unknown, snapshot: V3Snapshot, remedy: string): void {
  const stamp = Snapshot.safeParse(isRecord(body) ? body.meta : undefined);
  if (!stamp.success) fail(`${where} states no v3 snapshot (meta: contract_version, dataset_version, generated_at), so it cannot be shown to be of ${snapshotText(snapshot)}: ${remedy}`);
  const keys = differing(stamp.data, snapshot);
  if (keys.length > 0) fail(`${where} is of ${snapshotText(stamp.data)}, meta.json of ${snapshotText(snapshot)} (${keys.join(", ")} differ): a mixed set; ${remedy}`);
}

function piModelsFault(piModels: unknown): string | null {
  if (!isRecord(piModels)) return "is not an object of Pi providers";
  for (const [provider, models] of Object.entries(piModels)) {
    if (!isRecord(models)) return `holds ${provider}, which is not an object of models`;
    for (const [model, value] of Object.entries(models)) if (!isRecord(value)) return `holds ${provider}/${model}, which is not a model`;
  }
  return null;
}

const listingOnly = (id: string, entries: readonly SummaryJSON[]): string => (entries.some((entry) => entry.provider === id) ? id : `${id} (listing-only)`);

/**
 * What one generation holds, whatever it was read from: each provider of meta.json's directory once, with exactly one
 * readings shard in the directory's (sorted) order, listing-only providers included; each shard's models once; each
 * entry once, of a directory provider; the entries exactly the readings without listing_only: true; Pi models an object
 * of providers of models. Throws the first fault, naming `where`.
 */
export function verifyV3Answers(answers: Pick<V3Answers, "meta" | "entries" | "readings" | "piModels">, where: string): void {
  const ids = answers.meta.directory.providers;
  const directory = new Set(ids);
  if (directory.size !== ids.length) fail(`${where}: meta.json's directory lists ${ids.filter((id, at) => ids.indexOf(id) !== at).join(", ")} more than once`);
  const counted = new Map<string, number>();
  for (const shard of answers.readings) counted.set(shard.provider, (counted.get(shard.provider) ?? 0) + 1);
  const twice = [...counted].filter(([, count]) => count > 1).map(([id]) => id);
  if (twice.length > 0) fail(`${where}: the readings of ${twice.join(", ")} are there more than once (one shard per provider)`);
  const foreign = [...counted.keys()].filter((id) => !directory.has(id));
  if (foreign.length > 0) fail(`${where}: readings of ${foreign.join(", ")}, a provider meta.json's directory does not list`);
  const order = [...ids].sort();
  const absent = order.filter((id) => !counted.has(id));
  if (absent.length > 0) fail(`${where}: no readings of ${absent.map((id) => listingOnly(id, answers.entries)).join(", ")}, of meta.json's directory`);
  const misplaced = answers.readings.findIndex((shard, at) => shard.provider !== order[at]);
  if (misplaced >= 0) fail(`${where}: the readings of ${answers.readings[misplaced]!.provider} stand where those of ${order[misplaced]!} belong (the directory's order)`);
  const entryReadings = new Set<string>();
  for (const shard of answers.readings) {
    const models = new Set<string>();
    for (const reading of shard.readings) {
      if (models.has(reading.model)) fail(`${where}: the readings of ${shard.provider} hold ${reading.model} more than once`);
      models.add(reading.model);
      if (!reading.listing_only) entryReadings.add(`${shard.provider}/${reading.model}`);
    }
  }
  const entries = new Set<string>();
  for (const entry of answers.entries) {
    const ref = `${entry.provider}/${entry.model}`;
    if (!directory.has(entry.provider)) fail(`${where}: the entry ${ref} is of a provider meta.json's directory does not list`);
    if (entries.has(ref)) fail(`${where}: the entry ${ref} is there more than once`);
    if (!entryReadings.has(ref)) fail(`${where}: the entry ${ref} has no non-listing-only reading in the readings of ${entry.provider}`);
    entries.add(ref);
  }
  const unlisted = [...entryReadings].filter((ref) => !entries.has(ref));
  if (unlisted.length > 0) fail(`${where}: ${unlisted.length} reading(s) without listing_only have no entry (first: ${unlisted[0]!})`);
  const pi = piModelsFault(answers.piModels);
  if (pi) fail(`${where}: the Pi models ${pi}`);
}

/** The answers a loader verified, with the snapshot they were verified as. Only these can be saved. */
const VERIFIED = new WeakMap<V3Answers, V3Snapshot>();

function verified(answers: V3Answers, where: string): V3Answers {
  verifyV3Answers(answers, where);
  VERIFIED.set(answers, snapshotOf(answers.meta));
  return answers;
}

/** The snapshot a loader verified these answers as, or null for answers no loader returned (or a copy of them). */
export const verifiedSnapshot = (answers: V3Answers): V3Snapshot | null => VERIFIED.get(answers) ?? null;

function expected(where: string, snapshot: V3Snapshot, expect: V3Snapshot | undefined): void {
  if (!expect) return;
  const keys = differing(snapshot, expect);
  if (keys.length > 0) fail(`${where} is of ${snapshotText(snapshot)}, not of ${snapshotText(expect)} as expected (${keys.join(", ")} differ): ${RESAVE}`);
}

// ---- providers.dev, over HTTP

const defaultFetch: FetchText = (url, init) => fetch(url, init);

async function getText(fetcher: FetchText, url: string): Promise<string> {
  const response = await fetcher(url, { headers: NO_CACHE_HEADERS, signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.text();
}

const getJson = async <T>(fetcher: FetchText, url: string): Promise<T> => JSON.parse(await getText(fetcher, url)) as T;

const EntryPage = Page(EntrySummary);

function normalizeOrigin(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "").replace(/\/api\/v3$/, "");
}

/**
 * Fetch a consistent /api/v3/* snapshot. Non-paged endpoints are requested with zero query parameters
 * (since /api/v3/* rejects unknown query parameters with HTTP 400) and `Cache-Control: no-cache`.
 */
export async function fetchV3Answers(options: {
  baseUrl?: string;
  fetcher?: FetchText;
  includePiModels?: boolean;
} = {}): Promise<V3Answers> {
  const origin = normalizeOrigin(options.baseUrl ?? process.env.PROVIDERS_DEV ?? PROVIDERS_DEV);
  const fetcher = options.fetcher ?? defaultFetch;
  const [metaRaw, openapiRaw, examplesBytes] = await Promise.all([
    getJson<unknown>(fetcher, `${origin}${V3_PATHS.meta}`),
    getJson<{ info?: { version?: unknown } }>(fetcher, `${origin}${V3_PATHS.openapi}`),
    getText(fetcher, `${origin}${V3_PATHS.examples}`),
  ]);
  const meta = fits(`${origin}${V3_PATHS.meta}`, V3MetaSchema, metaRaw);
  const snapshot = snapshotOf(meta);
  const api_version = typeof openapiRaw.info?.version === "string" ? openapiRaw.info.version : API_VERSION;
  const examples = Examples.parse(JSON.parse(examplesBytes));
  const examples_sha256 = sha256Hex(examplesBytes);

  const entries: SummaryJSON[] = [];
  let total: number | null = null;
  for (let offset: number | null = 0; offset !== null; ) {
    const url: string = `${origin}${V3_PATHS.entries}?limit=200&offset=${offset}`;
    const body = await getJson<unknown>(fetcher, url);
    stamped(url, body, snapshot, REFETCH);
    const page: z.infer<typeof EntryPage> = fits(url, EntryPage, body);
    total ??= page.total;
    if (page.offset !== offset || page.total !== total) fail(`${url} answered offset ${page.offset} of ${page.total} entries, after ${total} entries: ${REFETCH}`);
    const end = offset + page.data.length;
    if (page.next_offset === null ? end !== total : page.data.length === 0 || page.next_offset !== end) {
      fail(`${url} answered ${page.data.length} entries from ${offset} of ${total} and next_offset ${page.next_offset}: the pages do not cover the list once; ${REFETCH}`);
    }
    entries.push(...page.data);
    offset = page.next_offset;
  }

  const ids = [...meta.directory.providers].sort();
  const readings: ProviderReadingsJSON[] = [];
  let readings_bytes = 0;
  for (let at = 0; at < ids.length; at += 8) {
    readings.push(
      ...(await Promise.all(
        ids.slice(at, at + 8).map(async (id) => {
          const url = `${origin}/api/v3/readings/${encodeURIComponent(id)}`;
          const text = await getText(fetcher, url);
          readings_bytes += Buffer.byteLength(text, "utf8");
          const body = parsedJson(url, text);
          stamped(url, body, snapshot, REFETCH);
          const { data } = fits(url, ProviderReadingResponse, body);
          if (data.provider !== id) fail(`${url} answered the readings of ${data.provider}, not of ${id}: ${REFETCH}`);
          return data;
        }),
      )),
    );
  }

  const piModels = options.includePiModels
    ? await getJson<V3Answers["piModels"]>(fetcher, PI_MODELS_URL)
    : {};

  return verified({ api_version, meta, entries, readings, examples_bytes: examplesBytes, examples_sha256, examples, readings_bytes, piModels }, origin);
}

// ---- a built publication

const V3Index = z.strictObject({ meta: Snapshot, entries: z.array(EntrySummary) });

const isPublished = (dir: string): boolean => existsSync(join(dir, "index.json")) && existsSync(join(dir, "readings")) && !existsSync(join(dir, V3_FILES.readings));

/** Load a local built v3 publication folder (`data/published/v3`) without making HTTP requests. */
export function loadV3Published(dir: string, piProvidersDir?: string): V3Answers {
  const metaPath = join(dir, "meta.json");
  const meta = fits(metaPath, V3MetaSchema, parsedJson(metaPath, readFileSync(metaPath, "utf8")));
  const snapshot = snapshotOf(meta);
  const openapiPath = join(dir, "openapi.json");
  const openapiDoc = existsSync(openapiPath) ? (JSON.parse(readFileSync(openapiPath, "utf8")) as { info?: { version?: string } }) : undefined;
  const api_version = typeof openapiDoc?.info?.version === "string" ? openapiDoc.info.version : API_VERSION;
  const indexPath = join(dir, "index.json");
  const indexBody = parsedJson(indexPath, readFileSync(indexPath, "utf8"));
  stamped(indexPath, indexBody, snapshot, REBUILD);
  const { entries } = fits(indexPath, V3Index, indexBody);
  const examplesPath = join(dir, "examples.json");
  const examplesBytes = readFileSync(examplesPath, "utf8");
  const examples = Examples.parse(JSON.parse(examplesBytes));
  const examples_sha256 = sha256Hex(examplesBytes);

  const ids = [...meta.directory.providers].sort();
  const shardsDir = join(dir, "readings");
  const files = new Set(readdirSync(shardsDir).filter((file) => file.endsWith(".json")));
  const stray = [...files].filter((file) => !ids.includes(file.slice(0, -".json".length))).sort();
  if (stray.length > 0) fail(`${shardsDir} holds ${stray.join(", ")}, of no provider of meta.json's directory: ${REBUILD}`);
  const missing = ids.filter((id) => !files.has(`${id}.json`));
  if (missing.length > 0) fail(`${shardsDir} has no readings of ${missing.map((id) => listingOnly(id, entries)).join(", ")}, of meta.json's directory: ${REBUILD}`);
  const readings: ProviderReadingsJSON[] = [];
  let readings_bytes = 0;
  for (const id of ids) {
    const path = join(shardsDir, `${id}.json`);
    const text = readFileSync(path, "utf8");
    readings_bytes += Buffer.byteLength(text, "utf8");
    const body = parsedJson(path, text);
    stamped(path, body, snapshot, REBUILD);
    const { data } = fits(path, ProviderReadingResponse, body);
    if (data.provider !== id) fail(`${path} holds the readings of ${data.provider}, not of ${id}: ${REBUILD}`);
    readings.push(data);
  }

  // Every Pi provider meta.json's directory routes has its file, holding that provider: none is skipped.
  const piModels: V3Answers["piModels"] = {};
  if (piProvidersDir && existsSync(piProvidersDir)) {
    for (const route of meta.directory.pi_routes) {
      const file = join(piProvidersDir, `${route.pi_provider}.json`);
      if (!existsSync(file)) fail(`${file} is missing: meta.json's directory routes the Pi provider ${route.pi_provider}, so ${piProvidersDir} is not the Pi models of this publication`);
      const parsed = parsedJson(file, readFileSync(file, "utf8"));
      if (!isRecord(parsed) || parsed.id !== route.pi_provider || !isRecord(parsed.models)) fail(`${file} does not hold the Pi provider ${route.pi_provider} as { id, models }`);
      if (Object.hasOwn(piModels, route.pi_provider)) fail(`${metaPath}: its directory routes the Pi provider ${route.pi_provider} more than once`);
      piModels[route.pi_provider] = parsed.models as V3Answers["piModels"][string];
    }
  }

  return verified({ api_version, meta, entries, readings, examples_bytes: examplesBytes, examples_sha256, examples, readings_bytes, piModels }, dir);
}

/** Project a V3Answers snapshot into the minimal Dataset shape used by route generation and gateway name checks. */
export function datasetFromV3(answers: V3Answers): Dataset {
  const typeByRef = new Map(answers.entries.map((entry) => [`${entry.provider}/${entry.model}`, entry.type]));
  const piByRef = derivePiPairs(answers.readings, answers.meta.directory.pi_routes);
  const summaries: unknown[] = [];
  const listings: unknown[] = [];
  for (const provider of answers.readings) {
    const models: unknown[] = [];
    for (const reading of provider.readings) {
      models.push({
        id: reading.model,
        ...(reading.variants ? { variants: reading.variants } : {}),
        entry: reading.listing_only ? null : { provider: provider.provider, model: reading.model },
      });
      if (reading.listing_only) continue;
      const ref = `${provider.provider}/${reading.model}`;
      const textRates = reading.price?.text ?? [];
      const tiers = [...new Set(
        textRates
          .map(({ when }) => when.context_tokens_gt)
          .filter((value): value is number => typeof value === "number"),
      )]
        .sort((a, b) => a - b)
        .map((input_tokens_above) => ({ input_tokens_above }));
      const nextDates = [...new Set(
        textRates.flatMap(({ when }) => [when.date_range?.from, when.date_range?.until])
          .filter((day): day is string => typeof day === "string" && day > answers.meta.generated_at.slice(0, 10)),
      )].sort();
      const firstPi = piByRef.get(ref)?.[0];
      const cache = expandCache(reading.cache);
      const controlItems = [
        {
          id: "cache.retention",
          options: cache.retention_options.length > 0
            ? [...new Set(cache.retention_options.map((option) => option.profile))].map((value) => ({ value }))
            : null,
        },
        {
          id: "service_tier",
          options: reading.service_tiers ? reading.service_tiers.map((value) => ({ value })) : null,
        },
      ];
      const reference = reading.price?.reference;
      summaries.push({
        ref,
        provider: provider.provider,
        model: reading.model,
        type: typeByRef.get(ref) ?? null,
        access: reading.access ?? "unknown",
        price_from: reference?.status === "known" ? reference.ref : null,
        pi: firstPi ? { ref: `${firstPi.provider}/${firstPi.model}` } : null,
        price_at_publication: {
          next_change: nextDates[0] ? { at: `${nextDates[0]}T00:00:00Z` } : null,
          tiers,
        },
        safe: { price: { source: reading.price?.source ?? null, sources: [] } },
        request_controls: { items: controlItems },
      });
    }
    if (models.length > 0) {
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

// ---- a save

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);

/** snapshot.json: the snapshot a save is of, and the sha256 of every file it wrote (examples.json on its own pin). */
export const SavedSnapshot = z.strictObject({
  saved_by: z.literal("check:clients"),
  snapshot: Snapshot,
  files: z.strictObject({
    [V3_FILES.meta]: Sha256,
    [V3_FILES.openapi]: Sha256,
    [V3_FILES.examples]: Sha256,
    [V3_FILES.entries]: Sha256,
    [V3_FILES.readings]: Sha256,
    [V3_FILES.piModels]: Sha256,
    [FILES.summaries]: Sha256,
    [FILES.listings]: Sha256,
    [FILES.piProviders]: Sha256,
  }),
});

/**
 * Save answers a loader verified: the files as before, then snapshot.json last, so a save cut short has none. A
 * snapshot.json already there is removed first: a folder saved over is never left with another save's.
 */
export function saveV3Answers(dir: string, answers: V3Answers): void {
  const snapshot = VERIFIED.get(answers) ?? fail("saveV3Answers: these answers were not returned by a loader that verified them (loadV3Published, fetchV3Answers, loadV3Answers): a save is of one verified publication only");
  const keys = differing(snapshotOf(answers.meta), snapshot);
  if (keys.length > 0) fail(`saveV3Answers: the answers' meta is of ${snapshotText(answers.meta)}, verified as ${snapshotText(snapshot)} (${keys.join(", ")} differ)`);
  verifyV3Answers(answers, "saveV3Answers");
  mkdirSync(dir, { recursive: true });
  rmSync(join(dir, SAVED_SNAPSHOT), { force: true });
  const files: Record<string, string> = {};
  const writeText = (name: string, text: string) => {
    writeFileSync(join(dir, name), text);
    files[name] = sha256Hex(text);
  };
  const write = (name: string, value: unknown) => writeText(name, `${JSON.stringify(value)}\n`);
  write(V3_FILES.meta, answers.meta);
  write(V3_FILES.openapi, { info: { version: answers.api_version } });
  writeText(V3_FILES.examples, answers.examples_bytes);
  write(V3_FILES.entries, answers.entries);
  write(V3_FILES.readings, answers.readings);
  write(V3_FILES.piModels, answers.piModels);
  const adapted = datasetFromV3(answers);
  write(FILES.summaries, adapted.summaries);
  write(FILES.listings, adapted.listings);
  write(FILES.piProviders, adapted.pi_providers);
  writeFileSync(join(dir, SAVED_SNAPSHOT), `${JSON.stringify(SavedSnapshot.parse({ saved_by: "check:clients", snapshot, files }))}\n`);
}

function notBound(dir: string): string {
  if (!existsSync(join(dir, V3_FILES.meta))) return `${dir} is neither a built v3 publication (index.json and readings/) nor a check:clients save (${SAVED_SNAPSHOT})`;
  let stated = "";
  try {
    const raw = JSON.parse(readFileSync(join(dir, V3_FILES.meta), "utf8")) as Partial<Record<keyof V3Snapshot, unknown>>;
    const meta = Snapshot.safeParse({ contract_version: raw.contract_version, dataset_version: raw.dataset_version, generated_at: raw.generated_at });
    if (meta.success) stated = ` Its meta.json says ${snapshotText(meta.data)}.`;
  } catch {
    // The message stands without it.
  }
  return `${dir} has no ${SAVED_SNAPSHOT}: a check:clients save from before saves recorded their publication, or one cut short, so it is not read.${stated} Its entries.json and readings.json state no snapshot of their own, so nothing shows they are of meta.json's generation, nor of one generation. Read the publication itself (--published <v3 folder>, or --api), or save it again: npm run check:clients -- --published <v3 folder> --header-only --out <new folder>, then --dataset <new folder>/providers.dev`;
}

/** A save, read through its snapshot.json: every file it names has the sha256 it recorded, and meta.json its snapshot. */
function loadSaved(dir: string): V3Answers {
  const manifestPath = join(dir, SAVED_SNAPSHOT);
  if (!existsSync(manifestPath)) fail(notBound(dir));
  const manifest = fits(manifestPath, SavedSnapshot, parsedJson(manifestPath, readFileSync(manifestPath, "utf8")));
  const saved = snapshotText(manifest.snapshot);
  const text = new Map<string, string>();
  for (const [name, sha256] of Object.entries(manifest.files)) {
    const path = join(dir, name);
    if (!existsSync(path)) fail(`${path} is missing from the save of ${saved}: ${RESAVE}`);
    const bytes = readFileSync(path);
    const got = sha256Hex(bytes);
    if (got !== sha256) fail(`${path} is not the file saved with ${saved} (sha256 ${got.slice(0, 12)}, the save recorded ${sha256.slice(0, 12)}): changed or taken from elsewhere since; ${RESAVE}`);
    text.set(name, bytes.toString("utf8"));
  }
  const read = (name: string): unknown => parsedJson(join(dir, name), text.get(name)!);
  const meta = fits(join(dir, V3_FILES.meta), V3MetaSchema, read(V3_FILES.meta));
  const keys = differing(snapshotOf(meta), manifest.snapshot);
  if (keys.length > 0) fail(`${join(dir, V3_FILES.meta)} is of ${snapshotText(meta)}, the save of ${saved} (${keys.join(", ")} differ): ${RESAVE}`);
  const openapiDoc = read(V3_FILES.openapi) as { info?: { version?: string } };
  const api_version = typeof openapiDoc.info?.version === "string" ? openapiDoc.info.version : API_VERSION;
  const entries = fits(join(dir, V3_FILES.entries), z.array(EntrySummary), read(V3_FILES.entries));
  const readings = fits(join(dir, V3_FILES.readings), z.array(ProviderReadings), read(V3_FILES.readings));
  const examplesBytes = text.get(V3_FILES.examples)!;
  const examples = Examples.parse(JSON.parse(examplesBytes));
  const piModels = read(V3_FILES.piModels) as V3Answers["piModels"];
  return verified(
    {
      api_version,
      meta,
      entries,
      readings,
      examples_bytes: examplesBytes,
      examples_sha256: sha256Hex(examplesBytes),
      examples,
      readings_bytes: Buffer.byteLength(JSON.stringify(readings), "utf8"),
      piModels,
    },
    dir,
  );
}

/**
 * Load either a saved V3Answers folder (written by saveV3Answers) or a built `data/published/v3` folder. `expect`: the
 * snapshot the caller read (a run's parent, `verifiedSnapshot` of what it saved); any other is refused.
 */
export function loadV3Answers(dir: string, piProvidersDir?: string, expect?: V3Snapshot): V3Answers {
  const answers = isPublished(dir) ? loadV3Published(dir, piProvidersDir) : loadSaved(dir);
  expected(dir, answers.meta, expect);
  return answers;
}

/**
 * Load the legacy-compatible dataset view saved inside a check:clients output directory:
 * the whole save is verified first (loadSaved), so the view is of the snapshot it records, and of `expect`.
 */
export function loadAnswers(dir: string, expect?: V3Snapshot): Answers {
  if (isPublished(dir)) fail(`${dir} is a built publication: the legacy view is read from a check:clients save (saveV3Answers)`);
  const answers = loadSaved(dir);
  expected(dir, answers.meta, expect);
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
