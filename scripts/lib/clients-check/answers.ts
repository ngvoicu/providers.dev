// The first column's input: providers.dev's answers, read with GET or from a folder of saved answers (--dataset).
// The expected values are read from the readings (/api/v1/readings/{provider}) by the guide's five steps; the
// summaries, the listings and Pi's providers stay, for the routes and cases (routes.ts) and what Provimux names
// (provimux-names.ts). Beside them it keeps Pi's own model catalog (https://pi.dev/api/models, the models Pi has before
// any extension), from which the routes of a Pi model no entry is for are taken.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Summary } from "../../../src/core/entries.ts";
import type { Listing } from "../../../src/core/listings.ts";
import type { PiProvider } from "../../../src/core/pi-providers.ts";
import { readingsOf, type ProviderReadings } from "../../../src/core/readings.ts";
import type { Dataset } from "../reference-reader.ts";

export const PROVIDERS_DEV = "https://providers.dev";
export const PI_MODELS_URL = "https://pi.dev/api/models";

/** What the check holds of providers.dev and of Pi's catalog. */
export interface Answers {
  dataset: Dataset;
  /** Pi's catalog: Pi provider id → model id → Pi's model. */
  piModels: Record<string, Record<string, Record<string, unknown>>>;
}

export const FILES = {
  meta: "meta.json",
  summaries: "summaries.json",
  listings: "listings.json",
  piProviders: "pi-providers.json",
  piModels: "pi-models.json",
  readings: "readings.json",
} as const;

export interface Meta { dataset_version: string; generated_at: string }

export const metaOf = (answers: Answers): Meta => answers.dataset.meta as Meta;

type Get = (url: string) => Promise<unknown>;

const getJson: Get = async (url) => {
  const response = await fetch(url, { headers: { accept: "application/json", "user-agent": "providers.dev check:clients" }, signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
};

/** Every item of a paged collection of /api/v1. */
async function allPages(get: Get, path: string, limit: number): Promise<{ items: unknown[]; version: string }> {
  const items: unknown[] = [];
  let version = "";
  for (let offset: number | null = 0; offset !== null; ) {
    const separator = path.includes("?") ? "&" : "?";
    const page = (await get(`${PROVIDERS_DEV}${path}${separator}limit=${limit}&offset=${offset}`)) as { meta: { dataset_version: string }; data: unknown[]; next_offset: number | null };
    if (version && page.meta.dataset_version !== version) throw new Error(`providers.dev changed its dataset while ${path} was read: read again`);
    version = page.meta.dataset_version;
    items.push(...page.data);
    offset = page.next_offset;
  }
  return { items, version };
}

/** Reads every answer the check needs from providers.dev (and Pi's catalog), all of one dataset. */
export async function fetchAnswers(get: Get = getJson): Promise<Answers> {
  const meta = ((await get(`${PROVIDERS_DEV}/api/v1/meta`)) as { data: Meta & Record<string, unknown> }).data;
  const summaries = await allPages(get, "/api/v1/entries", 200);
  const listings = await allPages(get, "/api/v1/listings?view=full", 40);
  const piProviders = await allPages(get, "/api/v1/pi-providers", 200);
  for (const [what, version] of [["entries", summaries.version], ["listings", listings.version], ["pi-providers", piProviders.version]] as const) {
    if (version !== meta.dataset_version) throw new Error(`providers.dev answered ${what} of dataset ${version}, its meta ${meta.dataset_version}: read again`);
  }
  const piModels = (await get(PI_MODELS_URL)) as Answers["piModels"];
  return { dataset: { meta, summaries: summaries.items, listings: listings.items, pi_providers: piProviders.items }, piModels };
}

export function saveAnswers(dir: string, answers: Answers): void {
  mkdirSync(dir, { recursive: true });
  const write = (name: string, value: unknown) => writeFileSync(join(dir, name), `${JSON.stringify(value)}\n`);
  write(FILES.meta, answers.dataset.meta);
  write(FILES.summaries, answers.dataset.summaries);
  write(FILES.listings, answers.dataset.listings);
  write(FILES.piProviders, answers.dataset.pi_providers);
  write(FILES.piModels, answers.piModels);
}

export function loadAnswers(dir: string): Answers {
  const read = (name: string): unknown => JSON.parse(readFileSync(join(dir, name), "utf8"));
  return {
    dataset: { meta: read(FILES.meta), summaries: read(FILES.summaries) as unknown[], listings: read(FILES.listings) as unknown[], pi_providers: read(FILES.piProviders) as unknown[] },
    piModels: read(FILES.piModels) as Answers["piModels"],
  };
}

const readingProviderIds = (answers: Answers): string[] =>
  [...new Set([...(answers.dataset.summaries as Summary[]).map((one) => one.provider), ...(answers.dataset.listings as Listing[]).map((one) => one.provider)])].sort();

/** Every catalog and listing provider's readings from the same dataset as the other answers. */
export async function fetchReadings(answers: Answers, get: Get = getJson): Promise<{ readings: ProviderReadings[]; bytes: number }> {
  const meta = metaOf(answers);
  const ids = readingProviderIds(answers);
  const readings: ProviderReadings[] = [];
  let bytes = 0;
  for (let at = 0; at < ids.length; at += 8) {
    readings.push(...(await Promise.all(ids.slice(at, at + 8).map(async (id) => {
      const body = (await get(`${PROVIDERS_DEV}/api/v1/readings/${encodeURIComponent(id)}`)) as { meta: Meta; data: ProviderReadings };
      if (body.meta.dataset_version !== meta.dataset_version) throw new Error(`/api/v1/readings/${id} is of dataset ${body.meta.dataset_version}, the other answers of ${meta.dataset_version}: read again`);
      bytes += JSON.stringify(body.data).length;
      return body.data;
    }))));
  }
  return { readings, bytes };
}

/** The readings made here, with the build's own function, from saved answers: for a dataset whose site served none. */
export function readingsMadeFrom(answers: Answers): ProviderReadings[] {
  const ids = readingProviderIds(answers);
  return readingsOf({ generated_at: metaOf(answers).generated_at, providers: ids.map((id) => ({ id })), entries: answers.dataset.summaries as Summary[] }, answers.dataset.listings as Listing[], answers.dataset.pi_providers as PiProvider[]);
}

export function saveReadings(dir: string, readings: readonly ProviderReadings[]): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, FILES.readings), `${JSON.stringify(readings)}\n`);
}

/** The saved readings of a folder of answers; where it has none (saved before 1.25.1), made from its answers. */
export function loadReadings(dir: string, answers: Answers): { readings: ProviderReadings[]; made: boolean } {
  const file = join(dir, FILES.readings);
  return existsSync(file) ? { readings: JSON.parse(readFileSync(file, "utf8")) as ProviderReadings[], made: false } : { readings: readingsMadeFrom(answers), made: true };
}
