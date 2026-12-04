// Rebuild the worked examples from the pinned source snapshot. Run with node scripts/generate-v2-examples.ts.
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { z } from "zod";
import type { Listing } from "../src/core/listings.ts";
import { ext, type Catalog } from "../src/core/schema.ts";
import { Meta, One, ProviderReadings } from "../src/core/v2/contract.ts";
import { entryBuilder, matchingListing } from "../src/core/v2/entries.ts";
import { buildReadings, groupOffers } from "../src/core/v2/readings.ts";
import { DATA, ROOT } from "./lib/files.ts";
import { publish } from "./lib/publish.ts";
import { cases, dates, FIXTURE_GENERATED_AT, standardFacts } from "./lib/v2-example-cases.ts";

const temp = mkdtempSync(join(tmpdir(), "providers-v2-examples-"));
const read = (file: string): unknown => JSON.parse(readFileSync(join(temp, "published", file), "utf8"));
const schema = One(ProviderReadings);
try {
  for (const name of ["upstream", "authored", "sources", "pi", "sync-status.json"]) {
    if (existsSync(join(DATA, name))) symlinkSync(join(DATA, name), join(temp, name));
  }
  const report = publish({ dataDir: temp, rootDir: ROOT, now: () => new Date(FIXTURE_GENERATED_AT), v2: true });
  if (!report.ok) throw new Error(report.errors.join("\n"));
  const { contract_version, dataset_version, generated_at, directory } = Meta.parse(read("v2/meta.json"));
  if (dataset_version !== "e055e6d6ed7313ee") throw new Error(`Build the contract's source pin before regenerating examples (got ${dataset_version}).`);
  const catalog = read("site/api.json") as Catalog;
  const all = new Map(directory.providers.map((provider) => [provider, schema.parse(read(`v2/readings/${provider}.json`)).data]));
  const chosen = new Set(cases.map(({ route }) => route.provider));
  const inventory = [];
  for (const [provider, file] of all) {
    for (const reading of file.readings) {
      if (!reading.entry) continue;
      const model = catalog[provider]!.models[reading.model]!;
      const { withheld } = reading.pricing.rates;
      const base = { route: { provider, model: reading.model }, facts: standardFacts };
      if (withheld.some(({ fields }) => fields.some((field) => field !== "holiday"))) {
        chosen.add(provider);
        inventory.push({ ...base, id: `withheld-${provider}/${reading.model}`, expect: { withheld } });
      }
      if (ext(model).access === "subscription" && ext(model).pricing.billing === "not_applicable") {
        chosen.add(provider);
        inventory.push({ ...base, id: `included-${provider}/${reading.model}`, expect: {
          access: "subscription", billing: "included", price: [null, null, null, null], reference: { status: "unknown", ref: null },
        } });
      }
    }
  }
  const providers = [...chosen].sort().map((provider) => all.get(provider)!);
  const openai = all.get("openai")!;
  const listing = read("site/data/listings/openai.json") as Listing;
  const models = Object.values(catalog.openai!.models);
  const offers = groupOffers("openai", new Set(models.map(({ id }) => id)), listing);
  const alternatives = new Map<string, z.infer<typeof schema>>();
  for (const [name, at] of Object.entries(dates)) {
    const meta = { contract_version, dataset_version, generated_at: at };
    const build = entryBuilder(catalog, meta);
    const built = models.map((model) => {
      const { data } = build({ provider: "openai", model, listing: matchingListing(offers.get(model.id) ?? [], "openai", model.id), listedAt: listing.listed_at });
      return [data, ext(model)] as const;
    });
    const data = buildReadings("openai", built, listing, offers);
    for (const [index, reading] of data.readings.entries()) {
      const pinned = openai.readings[index]!;
      reading.pi = pinned.pi;
      reading.source_conflicts = pinned.source_conflicts;
      reading.client_drift = pinned.client_drift;
    }
    alternatives.set(name, schema.parse({ meta, data }));
  }
  // Synthetic calendar coverage from the worked request. It is never applied to the live tariff.
  const deepseek = structuredClone(all.get("deepseek")!);
  const tariff = deepseek.readings.find(({ model }) => model === "deepseek-v4-pro")!.pricing.rates;
  const peak = { input: 1.32, output: 3.96, cache_read: 0.044, cache_write: {} };
  const offPeak = { input: 0.66, output: 1.98, cache_read: 0.022, cache_write: {} };
  tariff.text.unshift(
    { when: { date_range: { from: "2026-12-08", until: "2026-12-09" } }, value: offPeak },
    ...[[60, 240], [360, 600]].map(([start, end]) => ({ when: {
      date_range: { from: "2026-12-07", until: "2026-12-08" }, utc_window: { days: [1, 2, 3, 4, 5], start: start!, end: end! },
    }, value: peak })),
  );
  alternatives.set("fixture_deepseek_calendar", schema.parse({ meta: { contract_version, dataset_version, generated_at }, data: deepseek }));
  const fixtureDirectory = { providers: [...chosen].sort(), pi_routes: directory.pi_routes.map((way) => ({
    ...way, api_key: way.api_key?.filter((provider) => chosen.has(provider)) ?? null,
    login: way.login?.filter((provider) => chosen.has(provider)) ?? null,
  })) };
  const fixtureCases = [...cases, ...inventory].map((item) => {
    if (!("publication" in item) || typeof item.publication !== "string") return item;
    const { publication, ...vector } = item;
    const snapshot = alternatives.get(publication);
    if (!snapshot) throw new Error(`Unknown fixture publication ${publication}`);
    // Declare each alternate snapshot once. Later vectors reference the declaring case by ID.
    const first = cases.find((candidate) => "publication" in candidate && candidate.publication === publication)!;
    return { ...vector, ...(first.id === item.id ? { snapshot } : { snapshot_case: first.id }) };
  });
  const header = JSON.stringify({ contract_version, dataset_version, generated_at, directory: fixtureDirectory }).slice(0, -1);
  const providerLines = providers.map(({ readings, ...header }) => `  ${JSON.stringify(header).slice(0, -1)},"readings":[\n${readings.map((row) => `    ${JSON.stringify(row)}`).join(",\n")}\n  ]}`);
  const text = `${header},\n"providers":[\n${providerLines.join(",\n")}\n],\n"cases":[\n${fixtureCases.map((item) => `  ${JSON.stringify(item)}`).join(",\n")}\n]}\n`;
  const target = join(DATA, "examples/examples.json");
  const next = `${target}.tmp-${process.pid}`;
  try {
    writeFileSync(next, text);
    renameSync(next, target);
  } finally {
    rmSync(next, { force: true });
  }
  console.log(`${fixtureCases.length} cases, ${providers.length} provider readings, ${Buffer.byteLength(text)} bytes`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
