// The published v3 snapshot as the tests read it: its files, a reading by its ref, and a reading's quote for a request.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Catalog } from "../src/core/schema.ts";
import { EntrySummary, One, ProviderReadings, Snapshot, type ProviderReadingsJSON, type ReadingJSON } from "../src/core/v3/contract.ts";
import type { WithheldJSON } from "../src/core/v3/internal-contract.ts";
import { evaluateReading } from "../src/core/v3/readings.ts";
import { ROOT } from "./helpers.ts";

export const published = join(ROOT, "data/published");
export const read = <T>(path: string): T => JSON.parse(readFileSync(join(published, path), "utf8")) as T;
export const index = z.strictObject({ meta: Snapshot, entries: z.array(EntrySummary) }).parse(read("v3/index.json"));
export const catalog = read<Catalog>("site/api.json");
export const withheldAll = read<Record<string, WithheldJSON[]>>("v3/withheld.json");
export const meta = index.meta;

export const providerReadings = (provider: string): ProviderReadingsJSON => One(ProviderReadings).parse(read(`v3/readings/${provider}.json`)).data;

const shardCache = new Map<string, Map<string, ReadingJSON>>();
function providerMap(provider: string): Map<string, ReadingJSON> {
  const hit = shardCache.get(provider);
  if (hit) return hit;
  const map = new Map(providerReadings(provider).readings.map((row) => [row.model, row]));
  shardCache.set(provider, map);
  return map;
}

export function get(ref: string): ReadingJSON {
  const slash = ref.indexOf("/");
  return providerMap(ref.slice(0, slash)).get(ref.slice(slash + 1))!;
}

const at = (latest: string) => (Date.parse(latest) > Date.parse(meta.generated_at) ? latest : meta.generated_at);
export const defaultFacts = {
  at: at("2026-12-05T12:00:00Z"), region: "global", service_tier: "standard",
  batch: false, input_tokens: 1000, cache_hint: "none",
};
type Facts = Readonly<Record<string, unknown>>;

export function quote(reading: ReadingJSON, observed: Facts = {}, generatedAt = meta.generated_at) {
  const facts = { ...defaultFacts, ...observed };
  const evaluated = evaluateReading(reading, facts, generatedAt);
  return {
    billing: evaluated.billing,
    rates: evaluated.price,
    retention: evaluated.retention_s,
    rely: evaluated.rely_on_s,
  };
}
