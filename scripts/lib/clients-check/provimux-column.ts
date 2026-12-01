// The Provimux column: the figures the scratch gateway holds for the entry a route's answers named, read for one
// situation. Contract 1 (Provimux's figures today): each key against the field section 1 names for it, and rely_on_s
// against R6. A figure has no price per service tier, so a request that names one is not compared on its price.
import { askedLifetime, type Dataset, type Route, type Situation } from "../../../src/core/reading.ts";
import type { ColumnValues } from "./compare.ts";
import type { Figures, FiguresEntry } from "./gateway.ts";

/** The entry the column is read for: the one entry the route's single account named; none for any other route. */
export function provimuxEntryOf(route: Route): string | null {
  if (route.kind !== "provimux" || route.accounts.length !== 1) return null;
  const [one] = route.accounts;
  return one?.answered.length === 1 ? (one.answered[0] ?? null) : null;
}

function cacheWrite(entry: FiguresEntry, asked: ReturnType<typeof askedLifetime>, tierWrite: number | null): number | null {
  if (!asked.selected) return null;
  if (tierWrite !== null) return tierWrite;
  const writes = entry.price.cache_write;
  if (asked.value === null) {
    const unkeyed = writes.find((one) => one.lifetime_s === null);
    if (unkeyed) return unkeyed.price;
    return [...writes].sort((a, b) => (a.lifetime_s as number) - (b.lifetime_s as number))[0]?.price ?? null;
  }
  const hit = writes.find((one) => asked.retention_s !== null && one.lifetime_s === asked.retention_s);
  if (hit) return hit.price;
  return writes.every((one) => one.lifetime_s === null) ? (writes[0]?.price ?? null) : null;
}

/** The column's values for a route in a situation; "not held" where the gateway holds no figures for its entry. */
export function provimuxValues(data: Dataset, figures: Figures, route: Route, situation: Situation): ColumnValues | "not held" {
  const ref = provimuxEntryOf(route);
  if (!ref || route.kind !== "provimux") throw new Error("the Provimux column is read for one named entry");
  const entry = Object.hasOwn(figures.entries, ref) ? figures.entries[ref] : undefined;
  if (!entry) return "not held";
  const summary = (data.summaries as Array<{ ref: string }>).find((one) => one.ref === ref);
  const asked = askedLifetime(summary, situation, route.accounts[0]?.adds ?? {});
  const profile = asked.profile ?? "short";
  const values: ColumnValues["values"] = {
    access: entry.access,
    billing: entry.price.billing,
    price_from: entry.price.reference,
    window: entry.input_window.tokens,
    max_output: entry.max_output.tokens,
    lifetime_s: entry.cache[profile].rely_on_s,
  };
  if (situation.service_tier === null) {
    let { input, output, cache_read } = entry.price;
    let tierWrite: number | null = null;
    for (const tier of [...entry.price.tiers].sort((a, b) => a.input_tokens_above - b.input_tokens_above)) {
      if (!(situation.input_tokens > tier.input_tokens_above)) break;
      input = tier.input ?? input;
      output = tier.output ?? output;
      cache_read = tier.cache_read ?? cache_read;
      tierWrite = tier.cache_write ?? tierWrite;
    }
    Object.assign(values, { "price.input": input, "price.output": output, "price.cache_read": cache_read, "price.cache_write": cacheWrite(entry, asked, tierWrite) });
  }
  return { values, notReached: [] };
}
