import type { Summary } from "../../../src/core/entries.ts";
import type { Predicate } from "../../../src/core/v3/contract.ts";

/** What of an entry's page the price checks read: its summary, as the page prints it. */
export type PricePage = Pick<Summary, "ref" | "access" | "pricing" | "price_in" | "price_out" | "request_controls">;

/** One difference of a price, in words: where it is (`field`), what the page says and what the API says. */
export interface PriceDifference {
  field: string;
  page: string;
  api: string;
}

/** Classify charges by the API result first. A login may not request a region even when its table returns a number. */
const categories = () => ({ same: 0, withheld: 0, not_requestable: 0, tier_unstated: 0, introductory: 0, unstated: 0, unordered: 0, different: 0 });
export type PriceCount = keyof ReturnType<typeof categories>;

export interface PriceParity {
  tables: number;
  requests: number;
  numeric: ReturnType<typeof categories>;
  nulls: ReturnType<typeof categories>;
  /** Real client evaluations, separate from the per-charge comparisons of the tables. */
  cache_writes: number;
  null_writes: number;
  rendered: number;
  figures: number;
  markdown: number;
  markdown_figures: number;
}

export const emptyPriceParity = (): PriceParity => ({
  tables: 0, requests: 0, numeric: categories(), nulls: categories(), cache_writes: 0, null_writes: 0,
  rendered: 0, figures: 0, markdown: 0, markdown_figures: 0,
});

export const said = (value: unknown): string => (value === undefined ? "nothing" : JSON.stringify(value));
export const whenText = (when: Predicate): string => (Object.keys(when).length ? JSON.stringify(when) : "{} (every request)");
