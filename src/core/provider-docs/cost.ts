import type { z } from "zod";
import type { Json, JsonObject } from "../merge.ts";
import { product } from "../policies.ts";
import type { TierPriceRow} from "./file.ts";
import { type DocsRecord } from "./file.ts";

// ---- the record's price as models.dev's `cost` (D4)

/** A price as its text in the file, in whole millionths of a dollar: exact. */
export const millionths = (text: string): bigint => {
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole!) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
};

/**
 * The one factor that turns every base price into the page's price for it, exactly. The arithmetic is in whole
 * millionths of a dollar, as the prices are written: the factor is the first price over its base, as a decimal of at
 * most twelve places (null where there is none), and it is accepted only where it gives every other price exactly,
 * and where the amount published for each, `product(base, factor)`, is the authored price, digit for digit.
 */
function exactFactor(pairs: readonly { base: string; price: string }[]): number | null {
  const first = pairs[0];
  if (!first) return null;
  const base = millionths(first.base);
  const price = millionths(first.price);
  if (base === 0n) return null;
  let factor: { digits: bigint; scale: number } | null = null;
  for (let places = 0; places <= 12 && factor === null; places += 1) {
    const scaled = price * 10n ** BigInt(places);
    if (scaled % base === 0n) factor = { digits: scaled / base, scale: places };
  }
  if (factor === null) return null;
  const { digits, scale } = factor;
  if (pairs.some((pair) => digits * millionths(pair.base) !== millionths(pair.price) * 10n ** BigInt(scale))) return null;
  const text = digits.toString().padStart(scale + 1, "0");
  const number = Number(scale === 0 ? text : `${text.slice(0, -scale)}.${text.slice(-scale)}`);
  return pairs.every((pair) => product(Number(pair.base), number) === Number(pair.price)) ? number : null;
}

/**
 * A record's price in models.dev's `cost` shape, so that `pricingOf`, `priceParts` and the comparison of prices read
 * one form of a price. It refuses rather than guesses:
 * - bands by prompt size that do not rise: a row over N follows a row up to N, a row's upper size is above its lower
 *   one, the first row has no lower size and the last no upper size;
 * - a fast price for a model priced in several bands: the page's one fast row would make a second one the page does
 *   not state;
 * - a fast or batch price that is not one factor of the base price, exactly in millionths of a dollar, for every part
 *   and every band it applies to (`exactFactor`), or batch rows that are not the price's rows.
 * Every price is the text of the file (`DocsPrice`); the cost holds it as the number it writes.
 * The multipliers are written in the order models.dev uses: fast, region, batch. The pages give the fast and batch
 * prices of input and output only, and say in words that the cache multipliers apply on top: a factor on every text
 * price says exactly that.
 */
export function docsCost(price: NonNullable<DocsRecord["price"]>): { cost: JsonObject } | { error: string } {
  const rows = price.rows;
  const n = Number;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (price.explicit_cache && (row.cache_read === undefined || !row.cache_write || !Object.keys(row.cache_write).length)) {
      return { error: "explicit cache prices need a shared cache read rate and lifetime-specific write rates" };
    }
    const before = rows[index - 1];
    if (index === 0 && row.prompt_over !== undefined) return { error: "the first price row is a row over a size" };
    if (before && (before.prompt_up_to === undefined || row.prompt_over !== before.prompt_up_to)) return { error: `price row ${index + 1} does not follow the row before it (over ${row.prompt_over ?? "no size"}, after up to ${before.prompt_up_to ?? "no size"})` };
    if (row.prompt_over !== undefined && row.prompt_up_to !== undefined && row.prompt_up_to <= row.prompt_over) return { error: `price row ${index + 1} is for prompts over ${row.prompt_over} and up to ${row.prompt_up_to}: its upper size must be above its lower one` };
    if (index === rows.length - 1 && row.prompt_up_to !== undefined) return { error: "the last price row has an upper size" };
  }
  const writeMap = (row: (typeof rows)[number]): Record<string, string> | undefined => {
    if (row.cache_write) return row.cache_write;
    if (row.cache_write_5m !== undefined && row.cache_write_1h !== undefined) {
      return { "5m": row.cache_write_5m, "1h": row.cache_write_1h };
    }
    return undefined;
  };
  const cacheObj = (row: (typeof rows)[number]): JsonObject | undefined => {
    const writes = writeMap(row);
    const out: JsonObject = {};
    if (row.cache_read !== undefined) out.read = n(row.cache_read);
    if (writes !== undefined) {
      const numeric: JsonObject = {};
      for (const [ttl, amount] of Object.entries(writes)) numeric[ttl] = n(amount);
      if (price.explicit_cache) out.explicit = { read: out.read!, write: numeric };
      else out.write = numeric;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  };
  const tierPairs = (
    tierRows: readonly z.infer<typeof TierPriceRow>[],
    label: string,
  ): { pairs: { base: string; price: string }[] } | { error: string } => {
    if (tierRows.length !== rows.length || tierRows.some((row, index) => row.prompt_up_to !== rows[index]!.prompt_up_to || row.prompt_over !== rows[index]!.prompt_over)) {
      return { error: `the ${label} rows are not the price's rows, size for size` };
    }
    const pairs: { base: string; price: string }[] = [];
    for (let index = 0; index < tierRows.length; index += 1) {
      const baseRow = rows[index]!;
      const tierRow = tierRows[index]!;
      pairs.push({ base: baseRow.input, price: tierRow.input }, { base: baseRow.output, price: tierRow.output });
      if (tierRow.cache_read !== undefined) {
        if (baseRow.cache_read === undefined) return { error: `the ${label} row ${index + 1} states cache_read with no base cache_read` };
        pairs.push({ base: baseRow.cache_read, price: tierRow.cache_read });
      }
      if (tierRow.cache_write !== undefined) {
        const baseWrites = writeMap(baseRow);
        for (const [ttl, amount] of Object.entries(tierRow.cache_write)) {
          const baseWrite = baseWrites?.[ttl];
          if (baseWrite === undefined) return { error: `the ${label} row ${index + 1} states cache_write.${ttl} with no base cache_write.${ttl}` };
          pairs.push({ base: baseWrite, price: amount });
        }
      }
    }
    return { pairs };
  };
  const base = rows[0]!;
  const larger = rows.slice(1);
  const baseCache = cacheObj(base);
  const input: JsonObject = { price: n(base.input), ...(baseCache ? { cache: baseCache } : {}) };
  const output: JsonObject = { price: n(base.output) };
  const schedule = price.scheduled_cache_write;
  if (schedule) {
    if (larger.length || writeMap(base) || base.cache_read === undefined) {
      return { error: "scheduled cache writes require one input band with a cache read price and no lifetime-specific writes" };
    }
    const write = product(n(base.input), n(schedule.input_factor));
    if (!Number.isSafeInteger(Math.round(write * 1e6)) ||
        BigInt(Math.round(write * 1e6)) * 1_000_000n !== millionths(base.input) * millionths(schedule.input_factor)) {
      return { error: "scheduled cache write is not exact in millionths of a dollar" };
    }
    input.overrides = [{
      when: { date: { gte: schedule.from }, not: { batch: { equals: true } } },
      price: n(base.input), cache: { read: n(base.cache_read), write },
    }];
  }
  if (larger.length > 0) {
    input.overrides = larger.map((row) => {
      const rowCache = cacheObj(row);
      return { when: { context: { gt: row.prompt_over! } }, price: n(row.input), ...(rowCache ? { cache: rowCache } : {}) };
    });
    output.overrides = larger.map((row) => ({ when: { context: { gt: row.prompt_over! } }, price: n(row.output) }));
  }
  const multipliers: Json[] = [];
  if (price.fast) {
    if (rows.length > 1) return { error: `one fast price (${price.fast.input} / ${price.fast.output}) for a price in ${rows.length} bands: the page states no fast price for the other bands` };
    const factor = exactFactor([{ base: base.input, price: price.fast.input }, { base: base.output, price: price.fast.output }]);
    if (factor === null) return { error: `the fast price (${price.fast.input} / ${price.fast.output}) is not one factor of the base price (${base.input} / ${base.output})` };
    multipliers.push({ when: { service_tier: { equals: "fast" } }, factor: { text: factor } });
  }
  for (const st of price.service_tiers ?? []) {
    const collected = tierPairs(st.rows, st.label ? `${st.tier} (${st.label})` : st.tier);
    if ("error" in collected) return collected;
    const factor = exactFactor(collected.pairs);
    if (factor === null) {
      const name = st.label ? `${st.tier} (${st.label})` : st.tier;
      return { error: `the ${name} prices (${st.rows.map((row) => `${row.input} / ${row.output}`).join(", ")}) are not one factor of the base prices` };
    }
    const when: JsonObject = { service_tier: { equals: st.tier } };
    if (st.before !== undefined || st.from !== undefined) {
      const date: JsonObject = {};
      if (st.before !== undefined) date.lt = st.before;
      if (st.from !== undefined) date.gte = st.from;
      when.date = date;
    }
    multipliers.push({ when, factor: { text: factor } });
  }
  if (price.us_only !== undefined) multipliers.push({ when: { region: { equals: "us" } }, factor: { text: n(price.us_only) } });
  if (price.regional !== undefined) multipliers.push({ when: { not: { region: { equals: "global" } } }, factor: { text: n(price.regional) } });
  if (price.batch) {
    const collected = tierPairs(price.batch, "batch");
    if ("error" in collected) return collected;
    const factor = exactFactor(collected.pairs);
    if (factor === null) return { error: `the batch prices (${price.batch.map((row) => `${row.input} / ${row.output}`).join(", ")}) are not one factor of the base prices` };
    multipliers.push({ when: { batch: { equals: true } }, factor: { text: factor } });
  }
  const cost: JsonObject = { text: { input, output } };
  // Audio input, with every factor on it too: `text` at the text input's rates, band for band (cache writes
  // included); `short_context` at the first band's input and cached-input rates only, the two the page prints.
  const audioInput: JsonObject | undefined =
    price.audio_input === "text" ? structuredClone(input)
    : price.audio_input === "short_context" ? { price: n(base.input), ...(base.cache_read !== undefined ? { cache: { read: n(base.cache_read) } } : {}) }
    : undefined;
  if (multipliers.length > 0) cost.multipliers = audioInput ? multipliers.map((item) => { const rule = item as JsonObject; return { ...rule, factor: { text: (rule.factor as JsonObject).text!, audio: (rule.factor as JsonObject).text! } }; }) : multipliers;
  if (audioInput) cost.audio = { input: audioInput };
  if (price.web_search_per_1000 !== undefined) cost.web_search = { price: n(price.web_search_per_1000) };
  return { cost };
}

/**
 * A record as an entry in the models.dev v2 shape, with what it states only: `limit` (context, output),
 * `capabilities.cache.explicit` (the lifetimes, the minimum and the breakpoints) and `cost`. It is read by the same
 * code as an imported or a published entry. No `cost` where the record states no price, or where `docsCost` refuses it
 * (`error`).
 */
export function docsEntry(record: DocsRecord): { entry: JsonObject; error: string | null } {
  const entry: JsonObject = {};
  const limit: JsonObject = {};
  // A window read as the input states the most input a request carries. Where the page states the input cap by mode,
  // no one value holds for every request: the window stays a checked fact and states no input (limits.modes).
  if (record.limits?.context_window !== undefined && record.limits.modes === undefined) limit.context = record.limits.context_window;
  if (record.limits?.max_input !== undefined) limit.input = record.limits.max_input;
  if (record.limits?.max_output !== undefined) limit.output = record.limits.max_output;
  if (Object.keys(limit).length > 0) entry.limit = limit;
  if (record.cache) {
    const explicit: JsonObject = {};
    if (record.cache.lifetimes) explicit.ttl = [...record.cache.lifetimes];
    if (record.cache.min_tokens !== undefined) explicit.min_tokens = record.cache.min_tokens;
    if (record.cache.max_breakpoints !== undefined) explicit.max_breakpoints = record.cache.max_breakpoints;
    if (Object.keys(explicit).length > 0) entry.capabilities = { cache: { explicit } };
  }
  if (!record.price) return { entry, error: null };
  const made = docsCost(record.price);
  if ("error" in made) return { entry, error: made.error };
  entry.cost = made.cost;
  return { entry, error: null };
}
