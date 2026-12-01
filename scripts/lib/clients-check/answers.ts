// The first column's input: providers.dev's answers, read with GET or from a folder of saved answers (--dataset).
// Beside the four reads of the reading rules it keeps Pi's own model catalog (https://pi.dev/api/models, the models Pi
// has before any extension), from which the routes of a Pi model no entry is for are taken (routes.ts).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Dataset } from "../../../packages/reading/src/index.ts";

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
