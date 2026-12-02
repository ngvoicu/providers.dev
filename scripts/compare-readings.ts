// npm run compare:readings: the readings beside the reference reader over the live dataset (docs/design/
// api-answers-first.md, section 2; scripts/lib/readings-compare.ts). It reads providers.dev's answers as a client does
// (the summaries, the listings, Pi's providers, the providers) and Pi's catalog, and the readings: by default every
// provider's /api/v1/readings/{provider} as the site serves it; with --built, made here from those answers with the
// build's own function, for a dataset whose site does not serve them yet. Every reading must give, read by the guide's
// lines, the values the reference reader gives: it prints the counts and every difference, and fails on one.
// It sends no model request and reads no credential.
//
//   npm run compare:readings -- [--built] [--json <file>]
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { readingsOf, type ProviderReadings } from "../src/core/readings.ts";
import type { Summary } from "../src/core/entries.ts";
import type { Listing } from "../src/core/listings.ts";
import type { PiProvider } from "../src/core/pi-providers.ts";
import { fetchAnswers, PROVIDERS_DEV } from "./lib/clients-check/answers.ts";
import { compareReadings } from "./lib/readings-compare.ts";

const { values: args } = parseArgs({ options: { built: { type: "boolean", default: false }, json: { type: "string" } } });
const log = (line: string) => process.stderr.write(`${line}\n`);

async function get<T>(path: string): Promise<T> {
  const response = await fetch(`${PROVIDERS_DEV}${path}`, { headers: { accept: "application/json", "user-agent": "providers.dev compare:readings" }, signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return (await response.json()) as T;
}

async function providers(): Promise<Array<{ id: string }>> {
  const all: Array<{ id: string }> = [];
  for (let offset: number | null = 0; offset !== null; ) {
    const page: { data: Array<{ id: string }>; next_offset: number | null } = await get(`/api/v1/providers?limit=200&offset=${offset}`);
    all.push(...page.data);
    offset = page.next_offset;
  }
  return all;
}

async function main(): Promise<number> {
  const answers = await fetchAnswers();
  const meta = answers.dataset.meta as { dataset_version: string; generated_at: string };
  log(`providers.dev: dataset ${meta.dataset_version} of ${meta.generated_at}, ${answers.dataset.summaries.length} entries, ${answers.dataset.listings.length} listings`);
  const ids = (await providers()).map((one) => one.id).sort();
  let readings: ProviderReadings[];
  let bytes = 0;
  if (args.built) {
    readings = readingsOf({ generated_at: meta.generated_at, providers: ids.map((id) => ({ id })), entries: answers.dataset.summaries as Summary[] }, answers.dataset.listings as Listing[], answers.dataset.pi_providers as PiProvider[]);
    log(`readings made here from those answers: ${readings.length} providers`);
  } else {
    readings = [];
    for (let at = 0; at < ids.length; at += 8) {
      const part = await Promise.all(ids.slice(at, at + 8).map(async (id) => {
        const response = await fetch(`${PROVIDERS_DEV}/api/v1/readings/${encodeURIComponent(id)}`, { headers: { "user-agent": "providers.dev compare:readings" }, signal: AbortSignal.timeout(120_000) });
        if (!response.ok) throw new Error(`/api/v1/readings/${id} answered ${response.status}${response.status === 404 ? ": the site serves no readings yet (--built makes them here)" : ""}`);
        const text = await response.text();
        bytes += text.length;
        const body = JSON.parse(text) as { meta: { dataset_version: string }; data: ProviderReadings };
        if (body.meta.dataset_version !== meta.dataset_version) throw new Error(`/api/v1/readings/${id} is of dataset ${body.meta.dataset_version}, the other answers of ${meta.dataset_version}: run again`);
        return body.data;
      }));
      readings.push(...part);
    }
    log(`readings as served: ${readings.length} providers, ${bytes} bytes`);
  }
  const result = compareReadings(answers.dataset, readings, answers.piModels);
  if (args.json) writeFileSync(args.json, `${JSON.stringify(result, null, 2)}\n`);
  console.log(`dataset ${result.dataset}: ${result.readings.entries} readings of entries, ${result.readings.listed} of listed models (${result.readings.with_pi} reached by Pi, ${result.readings.periods_beyond_one} with more than one price period)`);
  for (const [kind, counts] of Object.entries(result.by_kind)) console.log(`  ${kind}: ${counts.routes} routes, ${counts.cases} cases, ${counts.differences} differences`);
  console.log(`${result.routes} routes, ${result.cases} cases, ${result.differences} differences`);
  for (const one of result.first) console.log(`difference: ${one.route} ${JSON.stringify(one.situation)} client ${one.client}\n  reference ${JSON.stringify(one.reference)}\n  readings  ${JSON.stringify(one.readings)}`);
  return result.differences === 0 ? 0 : 1;
}

main().then((code) => (process.exitCode = code), (error: unknown) => {
  log(`compare:readings: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
});
