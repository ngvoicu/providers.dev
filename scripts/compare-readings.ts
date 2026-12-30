// npm run compare:readings: verify /api/v3/readings/{provider} against /api/v3/entries, /api/v3/examples.json,
// `adds: null` (unknownRewrite) semantics, and optionally a local built `data/published/v3` snapshot.
// Sends no model request, reads no credentials, uses Cache-Control: no-cache and zero unknown query params.
//
// With the entry pages of a built publication (`--built`, a `--dir` inside one, or `--page <published-dir>`), every
// entry's price is compared with its page rate by rate, not only at the base request (scripts/lib/price-parity.ts):
// the reading's tables against what the page's own entry compiles to, the page's rules against the API's tables at
// every request (batch or not, each service tier, region, context threshold, cache write lifetime, dated change), and
// the figures the rendered entry page prints, with the five safe values and their sources and dates.
//
// With `--against <v3-dir>`, every field of every reading is compared with that older publication
// (scripts/lib/readings-diff.ts). Each changed value is a line, old -> new; of the changed dates only the first are
// printed. `--json` holds every change of both kinds, in `against`.
//
//   npm run compare:readings -- [--api <url>] [--dir <v3-dir> | --built] [--against <v3-dir>] [--page <published-dir>] [--json <file>]
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import type { z } from "zod";
import { forecastClaudeBlock, observeClaudeAnswer, settleClaudeWrite } from "../src/core/v3/claude.ts";
import { AnsweredAttempt, type EntryDefaultsJSON, type ExampleCase, type ReadingJSON } from "../src/core/v3/contract.ts";
import { provimuxActions } from "../src/core/v3/cache-management.ts";
import { derivePiPairs } from "../src/core/v3/projection.ts";
import { evaluateReading } from "../src/core/v3/readings.ts";
import { normalizeFacts } from "../src/core/v3/rules.ts";
import { expandCache, price, select } from "../src/core/v3/select.ts";
import { observeCacheBody } from "../src/core/v3/wire-facts.ts";
import { fetchV3Answers, loadV3Published, type V3Answers } from "./lib/clients-check/answers.ts";
import { pageApiParity, type PriceParity } from "./lib/page-api-parity.ts";
import { missingPageInputs, readPagePublication } from "./lib/page-publication.ts";
import { buildRoot } from "./lib/publication.ts";
import { changeLines, readingsChanges, type ReadingsChange } from "./lib/readings-diff.ts";

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), "..");
const { values: args } = parseArgs({
  options: {
    api: { type: "string" },
    dir: { type: "string" },
    built: { type: "boolean", default: false },
    against: { type: "string" },
    page: { type: "string" },
    json: { type: "string" },
  },
});
/** How many differences a run prints and writes, those of `--against` aside; every one is counted. */
const SHOWN = 50;
const log = (line: string) => process.stderr.write(`${line}\n`);

interface Difference {
  scope: "examples" | "entries" | "adds_null" | "page";
  target: string;
  field: string;
  expected: unknown;
  got: unknown;
}

function matchesSubset(actual: unknown, expected: unknown): boolean {
  if (expected === null || typeof expected !== "object") return isDeepStrictEqual(actual, expected);
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length && expected.every((item, i) => matchesSubset(actual[i], item));
  }
  if (actual === null || typeof actual !== "object" || Array.isArray(actual)) return false;
  const record = actual as Record<string, unknown>;
  return Object.entries(expected).every(([key, value]) => Object.hasOwn(record, key) && matchesSubset(record[key], value));
}

function verifyExamples(answers: V3Answers, push: (diff: Difference) => void): number {
  const fixture = answers.examples;
  const byProvider = new Map(fixture.providers.map(({ provider, readings }) => [provider, new Map(readings.map((row) => [row.model, row]))]));
  const byId = new Map(fixture.cases.map((vector) => [vector.id, vector]));
  const findReading = (vector: (typeof fixture.cases)[number]): { provider: string; generatedAt: string; reading: ReadingJSON } | null => {
    const { provider, model } = vector.route;
    const alternate = vector.snapshot ?? (vector.snapshot_case ? byId.get(vector.snapshot_case)?.snapshot : undefined);
    const reading = alternate ? alternate.data.readings.find((row) => row.model === model) : byProvider.get(provider)?.get(model);
    if (!reading) return null;
    return { provider, reading, generatedAt: alternate?.meta.generated_at ?? fixture.generated_at };
  };
  for (const vector of fixture.cases as z.infer<typeof ExampleCase>[]) {
    const found = findReading(vector);
    if (!found) {
      push({ scope: "examples", target: vector.id, field: "route", expected: `${vector.route.provider}/${vector.route.model}`, got: null });
      continue;
    }
    const { provider, reading, generatedAt } = found;
    const facts = normalizeFacts(vector.facts);
    if (vector.body) {
      const observed = observeCacheBody(provider, reading, facts, vector.body, vector.block);
      if (!matchesSubset(facts, observed)) {
        push({ scope: "examples", target: vector.id, field: "body", expected: observed, got: facts });
      }
    }
    if (vector.observation && vector.observed_attempt && vector.answer) {
      const attempt = AnsweredAttempt.parse(observeClaudeAnswer(vector.observed_attempt, vector.observation));
      const settled = settleClaudeWrite(provider, reading, facts, generatedAt, vector.answer, attempt, vector.total ?? null);
      if (!matchesSubset(settled, vector.expect)) {
        push({ scope: "examples", target: vector.id, field: "settle", expected: vector.expect, got: settled });
      }
      continue;
    }
    let unknown = false;
    if (vector.forecast && vector.forecast_block) {
      const forecast = forecastClaudeBlock(vector.forecast, vector.forecast_block);
      unknown = forecast.unknown_rewrite;
      if (!unknown && forecast.cache_hint !== facts.cache_hint) {
        push({ scope: "examples", target: vector.id, field: "forecast.cache_hint", expected: facts.cache_hint, got: forecast.cache_hint });
      }
    }
    const result = evaluateReading(reading, facts, generatedAt, vector.client ?? null, unknown);
    const [input, output, cache_read, cache_write] = result.price;
    const actual = { ...result, input, output, cache_read, cache_write };
    if (!matchesSubset(actual, vector.expect)) {
      push({ scope: "examples", target: vector.id, field: "evaluate", expected: vector.expect, got: actual });
    }
  }
  return fixture.cases.length;
}

async function main(): Promise<number> {
  const sourceDir = args.dir ? resolve(args.dir) : args.built ? join(ROOT, "data", "published", "v3") : undefined;
  // A v3 folder with the build's own files beside it is part of a publication: its pages are compared too, or nothing is.
  const pageDir = args.page ? resolve(args.page) : sourceDir && (args.built || existsSync(buildRoot(dirname(sourceDir)))) ? dirname(sourceDir) : undefined;
  if (sourceDir && !pageDir) log(`pages not compared: no build/ beside ${sourceDir}`);
  const missing = pageDir ? missingPageInputs(pageDir) : [];
  if (missing.length > 0) {
    log(`compare:readings: ${args.built ? "--built" : args.page ? "--page" : "--dir"} needs a complete publication at ${pageDir}, which has no ${missing.join(", ")}. Run \`npm run data\`.`);
    return 1;
  }
  const answers = sourceDir
    ? loadV3Published(sourceDir)
    : await fetchV3Answers({ ...(args.api ? { baseUrl: args.api } : {}) });

  log(
    `providers.dev API v${answers.api_version} (contract ${answers.meta.contract_version}): dataset ${answers.meta.dataset_version} of ${answers.meta.generated_at}, ${answers.readings.length} providers (${answers.readings_bytes} bytes), examples sha256 ${answers.examples_sha256.slice(0, 12)}`,
  );

  const differences: Difference[] = [];
  const counts = { examples: 0, entries: 0, adds_null: 0, against: 0, page: 0 };
  const push = (diff: Difference) => {
    counts[diff.scope] += 1;
    if (differences.length < SHOWN) differences.push(diff);
  };

  const exampleCases = verifyExamples(answers, push);

  const piPairs = derivePiPairs(answers.readings, answers.meta.directory.pi_routes);
  const entryReadings = new Map<string, ReadingJSON>();
  let listedCount = 0;
  let withPiCount = 0;
  for (const provider of answers.readings) {
    for (const reading of provider.readings) {
      const ref = `${provider.provider}/${reading.model}`;
      if ((piPairs.get(ref)?.length ?? 0) > 0) withPiCount += 1;
      if (reading.listing_only) listedCount += 1;
      else entryReadings.set(ref, reading);
    }
  }

  let addsNullChecked = 0;
  const seenEntries = new Set<string>();
  for (const summary of answers.entries) {
    const ref = `${summary.provider}/${summary.model}`;
    seenEntries.add(ref);
    const reading = entryReadings.get(ref);
    if (!reading) {
      push({ scope: "entries", target: ref, field: "reading", expected: "present", got: null });
      continue;
    }
    const facts = {
      at: answers.meta.generated_at,
      api: summary.recommended_api ?? undefined,
      service_tier: "standard",
      batch: false,
      input_tokens: 0,
      region: "global",
      cache_hint: "none",
      billing_mode: summary.access === "subscription" ? "included" : undefined,
      ...(summary.provider === "alibaba" || summary.provider === "alibaba-cn" ? { request_option: "cache:implicit" } : {}),
    };
    const evaluated = evaluateReading(reading, facts, answers.meta.generated_at);
    const cache = expandCache(reading.cache);
    const [input, output] = evaluated.price;
    const basis = input === null && output === null ? null : evaluated.billing === "included" ? "reference" : evaluated.billing;
    const conditional = [
      ...(reading.price?.billing ?? []),
      ...(reading.price?.text ?? []),
      ...(reading.price?.other ?? []).flatMap(({ rates }) => rates),
    ].some(({ when }) => Object.keys(when).length > 0);
    const expectedDefaults: EntryDefaultsJSON = {};
    if (reading.price?.text && reading.price.text.length > 0) {
      expectedDefaults.input = input;
      expectedDefaults.output = output;
      expectedDefaults.cache_read = price(reading.price.text, facts, answers.meta.generated_at, (card) => card?.cache_read ?? null);
      const writes = [...new Set(reading.price.text.flatMap(({ value }) => Object.keys(value?.cache_write ?? {})))];
      if (writes.length > 0) {
        expectedDefaults.cache_write = Object.fromEntries(writes.map((key) => [
          key,
          price(reading.price!.text!, facts, answers.meta.generated_at, (card) => {
            const writeRates = card?.cache_write ?? {};
            return Object.hasOwn(writeRates, key) ? (writeRates[key] ?? null) : (writeRates["*"] ?? null);
          }),
        ]));
      }
    }
    if (reading.price?.billing && reading.price.billing.length > 0) {
      expectedDefaults.billing = select(reading.price.billing, facts);
    }
    if (conditional) expectedDefaults.conditional = true;
    const shortS = cache.short_profile !== null ? (cache.profiles[cache.short_profile]?.rely_on_s ?? null) : null;
    const longS = cache.long_profile !== null ? (cache.profiles[cache.long_profile]?.rely_on_s ?? null) : null;
    if (shortS !== null) expectedDefaults.short_s = shortS;
    if (longS !== null) expectedDefaults.long_s = longS;
    if (reading.limits?.input_window) expectedDefaults.input_window = reading.limits.input_window.value;
    if (reading.limits?.max_output) expectedDefaults.max_output = reading.limits.max_output.value;
    // What pi-cache-keeper does direct also depends on Pi's catalog, which the API does not publish: only that a true
    // has a Pi pair is checked here, the rest by check:clients.
    const { direct, provimux } = summary.cache_management.pi_cache_keeper;
    const paired = (piPairs.get(ref)?.length ?? 0) > 0;
    const checks: Array<[string, unknown, unknown]> = [
      ["access", summary.access, evaluated.access],
      ["recommended_api", summary.recommended_api, evaluated.recommended_api],
      ["cache", summary.cache, cache.support],
      ["limits", { input_window: summary.limits.input_window, max_output: summary.limits.max_output }, evaluated.limits],
      ["price.input", summary.price.input, input],
      ["price.output", summary.price.output, output],
      ["price.basis", summary.price.basis, basis],
      ["price.conditional", summary.price.conditional, conditional],
      ["defaults", summary.defaults, expectedDefaults],
      ["cache_management.direct", direct, { keep_warm: paired && direct.keep_warm, compact_before_expiry: paired && direct.compact_before_expiry }],
      ["cache_management.provimux", provimux, provimuxActions(summary.provider, reading, answers.meta.generated_at)],
    ];
    for (const [field, expected, got] of checks) {
      if (!isDeepStrictEqual(expected, got)) push({ scope: "entries", target: ref, field, expected, got });
    }
    if (cache.retention_support === "supported") {
      addsNullChecked += 1;
      const unknownRewrite = evaluateReading(reading, facts, answers.meta.generated_at, null, true);
      if (unknownRewrite.retention_s !== null || unknownRewrite.rely_on_s !== null || unknownRewrite.price[3] !== null) {
        push({
          scope: "adds_null",
          target: ref,
          field: "unknownRewrite",
          expected: { retention_s: null, rely_on_s: null, cache_write: null },
          got: { retention_s: unknownRewrite.retention_s, rely_on_s: unknownRewrite.rely_on_s, cache_write: unknownRewrite.price[3] },
        });
      }
    }
  }
  for (const ref of entryReadings.keys()) {
    if (!seenEntries.has(ref)) push({ scope: "entries", target: ref, field: "summary", expected: "present", got: null });
  }

  let againstProviders = 0;
  let against: ReadingsChange[] = [];
  if (args.against) {
    const baseline = loadV3Published(resolve(args.against)).readings;
    againstProviders = new Set([...baseline, ...answers.readings].map(({ provider }) => provider)).size;
    against = readingsChanges(baseline, answers.readings);
    counts.against = against.length;
  }

  // The entry pages: every entry's price, rate by rate, at every request, and every figure its page prints.
  let page: { entries: number; price: PriceParity } | null = null;
  if (pageDir) {
    const pages = readPagePublication(pageDir);
    if (pages.dataset_version !== answers.meta.dataset_version || pages.generated_at !== answers.meta.generated_at) {
      push({ scope: "page", target: pageDir, field: "dataset", expected: `${pages.dataset_version} of ${pages.generated_at}`, got: `${answers.meta.dataset_version} of ${answers.meta.generated_at}` });
    } else {
      const parity = pageApiParity(pages.summaries, answers.readings, pages.options);
      page = { entries: parity.entries, price: parity.price };
      for (const item of parity.differences) push({ scope: "page", target: item.ref, field: `${item.quantity}${item.field ? ` ${item.field}` : ""}`, expected: item.page, got: item.api });
    }
  }

  const totalDifferences = counts.examples + counts.entries + counts.adds_null + counts.against + counts.page;
  const report = {
    api_version: answers.api_version,
    contract_version: answers.meta.contract_version,
    dataset: answers.meta.dataset_version,
    generated_at: answers.meta.generated_at,
    examples_sha256: answers.examples_sha256,
    readings: {
      providers: answers.readings.length,
      entries: entryReadings.size,
      listed: listedCount,
      with_pi: withPiCount,
      bytes: answers.readings_bytes,
    },
    cases: {
      examples: exampleCases,
      entries: answers.entries.length,
      adds_null: addsNullChecked,
      against_providers: againstProviders,
      page_entries: page?.entries ?? 0,
    },
    page: page?.price ?? null,
    differences: totalDifferences,
    by_scope: counts,
    first: differences,
    against,
  };

  if (args.json) writeFileSync(resolve(args.json), `${JSON.stringify(report, null, 2)}\n`);
  console.log(
    `API v${report.api_version} dataset ${report.dataset} (examples ${report.examples_sha256.slice(0, 12)}): ${report.readings.providers} providers, ${report.readings.entries} entry readings, ${report.readings.listed} listed (${report.readings.with_pi} with Pi pairs)`,
  );
  console.log(`  examples: ${exampleCases} cases, ${counts.examples} differences`);
  console.log(`  entries:  ${answers.entries.length} summaries vs readings, ${counts.entries} differences`);
  console.log(`  adds:null ${addsNullChecked} retention-controlled entries checked, ${counts.adds_null} differences`);
  if (args.against) console.log(`  against:  ${againstProviders} providers compared, ${counts.against} differences`);
  if (page) {
    const { price } = page;
    const breakdown = (counts: PriceParity["numeric"]) => `${Object.values(counts).reduce((a, b) => a + b, 0)} (${Object.entries(counts).map(([name, count]) => `${name} ${count}`).join(", ")})`;
    console.log(`  page:     ${page.entries} entry pages vs readings, ${price.tables} matching pricing tables, ${price.requests} charges, ${counts.page} differences`);
    console.log(`    numeric API results: ${breakdown(price.numeric)}`);
    console.log(`    null API results:    ${breakdown(price.nulls)}`);
    console.log(`    evaluated cache writes: ${price.cache_writes} numeric, ${price.null_writes} null`);
    console.log(`    price checks: ${price.figures} on ${price.rendered} HTML pages, ${price.markdown_figures} on ${price.markdown} Markdown pages`);
  } else if (pageDir) console.log(`  page:     ${counts.page} differences`);
  console.log(`total differences: ${totalDifferences}`);
  for (const one of differences) {
    console.log(`difference [${one.scope}] ${one.target} · ${one.field}: expected ${JSON.stringify(one.expected)}, got ${JSON.stringify(one.got)}`);
  }
  const left = totalDifferences - against.length - differences.length;
  if (left > 0) console.log(`and ${left} more`);
  for (const line of changeLines(against)) console.log(`[against] ${line}`);
  return totalDifferences === 0 ? 0 : 1;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    log(`compare:readings: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  },
);
