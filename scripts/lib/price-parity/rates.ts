import type { PriceJSON, ReadingJSON as Reading } from "../../../src/core/v3/contract.ts";
import type { WithheldJSON } from "../../../src/core/v3/internal-contract.ts";
import { select } from "../../../src/core/v3/select.ts";
import type { PriceRequest } from "./requests.ts";

export interface ReadingPricing {
  price: Reading["price"];
  withheld: readonly WithheldJSON[];
}

export interface Rates {
  text: NonNullable<PriceJSON["text"]>;
  other: NonNullable<PriceJSON["other"]>;
  withheld: readonly WithheldJSON[];
}

export const ratesOf = (
  price: Pick<PriceJSON, "text" | "other"> | undefined,
  withheld: readonly WithheldJSON[] = [],
): Rates => ({
  text: price?.text ?? [],
  other: price?.other ?? [],
  withheld,
});

/** A charge in one unit: text input, output, cache read, a cache write of one lifetime (`key`), or another charge. */
export interface Slot {
  meter: string;
  currency: string | null;
  unit: string | null;
  per: number | null;
  /** The cache lifetime the charge is keyed by: the key of `cache_write` in the API, `cache_hint` of another charge. */
  key: string | null;
}

export const TEXT = ["text.input", "text.output", "text.cache_read", "text.cache_write"];
export const isText = (slot: Pick<Slot, "meter" | "currency" | "unit" | "per">): boolean => TEXT.includes(slot.meter) && slot.currency === "USD" && slot.unit === "token" && slot.per === 1_000_000;

/** The API's price of a charge at a request: the first row of its table that holds (src/core/v3/select.ts). Null = none. */
export function apiValue(rates: Rates, slot: Slot, request: PriceRequest): number | null {
  if (isText(slot)) {
    const field = slot.meter.slice(5) as "input" | "output" | "cache_read" | "cache_write";
    return select(rates.text, request, (card) => {
      if (card === null) return null;
      if (field === "cache_write") {
        const writes = card.cache_write ?? {};
        return Object.hasOwn(writes, slot.key ?? "*") ? writes[slot.key ?? "*"] ?? null : null;
      }
      return card[field];
    });
  }
  const meter = rates.other.find((item) => item.meter === slot.meter && item.currency === slot.currency && item.unit === slot.unit && item.per === slot.per);
  return meter ? select(meter.rates, slot.key === null ? request : { ...request, cache_hint: slot.key }) : null;
}
