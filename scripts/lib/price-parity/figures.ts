import { durationSeconds } from "../../../src/core/cache.ts";
import { duration, escapeHtml, exact } from "../../../src/core/format.ts";
import type { Lifetime } from "../../../src/core/price-at.ts";
import type { ResultingRate } from "../../../src/core/policy-contract.ts";
import { METER_ORDER, meterLabel } from "../../../src/core/render/words.ts";
import { durationId } from "../../../src/core/v3/conditions.ts";
import { plain } from "../rendered-values.ts";
import type { Slot } from "./rates.ts";
import { said, type PriceDifference } from "./report.ts";

/** A figure a cell of rates prints: its amount, its unit as the page words it, and the cache lifetime it is keyed by. */
interface Shown { amount: number; currency: string | null; unit: string | null; lifetime: string | null }

/** The figures of a cell of rates: "$3 <span class="muted">/ 1M tokens</span>", each keyed "· 5 min lifetime", or "Free". */
export function figuresOf(cell: string): Shown[] {
  return cell.split("<br>").flatMap<Shown>((item) => {
    const lifetime = /· ([^<]+) lifetime/.exec(item)?.[1] ?? null;
    const words = /<span class="muted">(\/ [^<]+|· unit unknown)<\/span>/.exec(item)?.[1];
    const unit = words ? plain(words) : null;
    if (item.includes(">Free<") || item.startsWith("Free<")) return [{ amount: 0, currency: null, unit, lifetime }];
    const usd = /^\$([0-9,]*\.?[0-9]+)/.exec(item.trim());
    if (usd) return [{ amount: Number(usd[1]!.replaceAll(",", "")), currency: "USD", unit, lifetime }];
    const other = /^([^<$]+?) (-?[0-9][0-9.e+-]*) </.exec(item.trim());
    return other ? [{ amount: Number(other[2]), currency: other[1] === "Currency unknown" ? null : plain(other[1]!), unit, lifetime }] : [];
  });
}

/** Expected denominator from the API slot, independent of the rate renderer. */
export function unitWords({ unit, per }: Pick<Slot, "unit" | "per">): string {
  if (unit === null) return "· unit unknown";
  if (per === 1) return "/ " + unit;
  const units = unit + (unit.endsWith("ch") ? "es" : "s");
  return per === null ? `/ ${units} · quantity unknown` : `/ ${per === 1_000_000 ? "1M" : exact(per)} ${units}`;
}

/** The meter a label names: every meter the page can show a row of. */
export function meterOf(label: string, meters: Iterable<string>): string | null {
  for (const meter of [...METER_ORDER, ...meters]) if (escapeHtml(meterLabel(meter)) === label) return meter;
  return null;
}

/** The lifetime a page's words name ("5 min", "1 h"), as a key of the API ("5m", "1h"), or the source's own word. */
export function keyOfWords(words: string | null, keys: readonly string[]): string | null {
  if (words === null) return null;
  return keys.find((key) => {
    const seconds = durationSeconds(key);
    return (seconds !== undefined ? escapeHtml(duration(seconds)) : escapeHtml(key)) === words;
  }) ?? words;
}

/** A conditional or scheduled line. A lifetime belongs to a charge, a shared unit to just one line. */
export interface Quote {
  label: string;
  slot: Slot;
  amount: number | null;
  detail: string;
}
export interface QuoteLine { charges: Quote[]; multiplier?: number; factorOnly?: boolean }

export function quotedSlot(rate: ResultingRate, lifetime: Lifetime | null): Slot {
  const key = lifetime && lifetime.lifetime_s !== null ? durationId(lifetime.lifetime_s) : lifetime?.lifetime_value ?? null;
  return { meter: rate.meter, currency: rate.currency, unit: rate.unit?.name ?? null, per: rate.unit?.quantity ?? null, key };
}

export function quoteLabel(slot: Slot): string {
  const seconds = slot.key === null ? undefined : durationSeconds(slot.key);
  return meterLabel(slot.meter) + (slot.key === null ? "" : ` (${seconds === undefined ? slot.key : duration(seconds)})`);
}

export const sharedUnit = ({ charges, factorOnly }: QuoteLine) => !factorOnly && charges.length > 0
  && charges.every(({ slot }) => slot.currency === "USD" && slot.unit === "token" && slot.per === 1_000_000);

/**
 * Read each format separately, consuming the complete line including the currency of every amount,
 * the unit (once for a line entirely in USD per million tokens, otherwise on each charge), and the factor.
 * A comma separating charges is distinct from a comma in a number such as 1,000.
 */
export function checkQuote(field: string, value: string, lines: QuoteLine[], own: boolean, push: (diff: PriceDifference) => void): void {
  let rest = value.trim();
  const take = (words: string): boolean => {
    if (!rest.startsWith(words)) {
      push({ field, page: value || "missing", api: `expected "${words}" before ${rest || "end of line"}` });
      return false;
    }
    rest = rest.slice(words.length).trimStart();
    return true;
  };
  for (const line of lines) {
    const { charges, multiplier, factorOnly } = line;
    const shared = sharedUnit(line);
    for (const [index, { label, slot, amount, detail }] of charges.entries()) {
      if ((index && !take(",")) || !take(label)) return;
      if (own && amount === 0 && !factorOnly) {
        if (!take("Free")) return;
        continue;
      }
      if (!take(factorOnly ? "×" : slot.currency === "USD" ? "$" : slot.currency ?? "Currency unknown")) return;
      const number = /^\d+(?:,\d{3})*(?:\.\d+)?(?:e[+-]?\d+)?/.exec(rest)?.[0];
      if (!number) {
        push({ field: `${field} ${label}`, page: value, api: `expected amount ${said(amount)}` });
        return;
      }
      rest = rest.slice(number.length).trimStart();
      const shown = Number(number.replaceAll(",", ""));
      if (shown !== amount) push({ field: `${field} ${label}${detail}`, page: said(shown), api: said(amount) });
      if (shared && index + 1 < charges.length && (rest.startsWith("/") || rest.startsWith("· unit unknown"))) {
        push({ field: `${field} ${label} unit`, page: value, api: "USD / 1M tokens shared by all charges on this line" });
        return;
      }
      if (!factorOnly && !shared && !take(unitWords(slot))) return;
    }
    if (shared && !take("/ 1M tokens")) return;
    if (multiplier !== undefined && !take(`· × ${multiplier}`)) return;
  }
  if (rest) push({ field, page: value, api: `unexpected trailing text ${rest}` });
}
