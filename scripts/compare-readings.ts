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
import type { ProviderReadings } from "../src/core/readings.ts";
import { fetchAnswers, fetchReadings, readingsMadeFrom } from "./lib/clients-check/answers.ts";
import { compareReadings } from "./lib/readings-compare.ts";

const { values: args } = parseArgs({ options: { built: { type: "boolean", default: false }, json: { type: "string" } } });
const log = (line: string) => process.stderr.write(`${line}\n`);

async function main(): Promise<number> {
  const answers = await fetchAnswers();
  const meta = answers.dataset.meta as { dataset_version: string; generated_at: string };
  log(`providers.dev: dataset ${meta.dataset_version} of ${meta.generated_at}, ${answers.dataset.summaries.length} entries, ${answers.dataset.listings.length} listings`);
  let readings: ProviderReadings[];
  if (args.built) {
    readings = readingsMadeFrom(answers);
    log(`readings made here from those answers: ${readings.length} providers`);
  } else {
    const served = await fetchReadings(meta);
    readings = served.readings;
    log(`readings as served: ${readings.length} providers, ${served.bytes} bytes`);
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
