// How values are written on the site. Shared by server-rendered pages and browser table updates.
import type { Summary } from "./entries.ts";

export function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] as string);
}

/** A text as HTML: escaped, with `code` in backticks set as code. */
export function withCode(text: string): string {
  return escapeHtml(text).replace(/`([^`]+)`/g, "<code>$1</code>");
}

/** 1048576 -> "1,048,576". */
export function exact(value: number): string {
  return value.toLocaleString("en-US");
}

/** A price in US dollars: `$10`, `$12.50`, `$0.075`. */
export function usd(value: number): string {
  // A price per second or per image can be a small fraction of a cent: show what it is, not a rounded zero.
  const digits = value === 0 || Math.abs(value) >= 100 ? 2 : Math.abs(value) >= 0.01 ? 4 : 8;
  const text = value.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: digits });
  return `$${text}`;
}

/**
 * A price never rounded, for the pi section of an entry: as `usd` writes it where that reads back as the same number,
 * otherwise the full number the API states, in plain decimals (no exponent). Each price is written on its own.
 */
export function usdUnrounded(value: number): string {
  const written = usd(value);
  return Number(written.slice(1).replaceAll(",", "")) === value ? written : `$${plainDecimal(value)}`;
}

/** The number as JSON states it (the shortest that reads back as it), in plain decimals: 1e-7 -> "0.0000001". */
function plainDecimal(value: number): string {
  const [mantissa = "", exponent = "0"] = String(Math.abs(value)).split("e");
  const [whole = "", fraction = ""] = mantissa.split(".");
  const digits = whole + fraction;
  const point = whole.length + Number(exponent);
  const integer = point <= 0 ? "0" : digits.slice(0, point).padEnd(point, "0");
  const decimals = (point <= 0 ? "0".repeat(-point) + digits : digits.slice(point)).replace(/0+$/, "");
  return `${value < 0 ? "-" : ""}${BigInt(integer).toLocaleString("en-US")}${decimals ? `.${decimals}` : ""}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A day as people read it: "2027-01-01" -> "1 Jan 2027". */
export function dayText(day: string): string {
  return `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;
}

/**
 * What a price that follows an introductory price says beside it (`pricing.introductory`), in plain text: the day it
 * starts ("from 1 Jan 2027"), and the introductory price until then ("Introductory $0.75 / $3.75 until 31 Dec 2026").
 */
export function introductoryWords(intro: { list_from: string; until: string; price_in: number | null; price_out: number | null }): { from: string; before: string } {
  const side = (value: number | null): string => (value === null ? "—" : usdUnrounded(value));
  const pair = intro.price_in === null && intro.price_out === null ? "price" : `${side(intro.price_in)} / ${side(intro.price_out)}`;
  return { from: `from ${dayText(intro.list_from)}`, before: `Introductory ${pair} until ${dayText(intro.until)}` };
}

/** 1048576 -> "1.05M", 128000 -> "128K". Always pair it with the exact number. */
export function compactTokens(value: number): string {
  if (value >= 1_000_000) return `${trim(value / 1_000_000)}M`;
  if (value >= 1_000) return `${trim(value / 1_000)}K`;
  return String(value);
}

function trim(value: number): string {
  return value >= 100 ? String(Math.round(value)) : String(Number(value.toFixed(2)));
}

/**
 * The compact number of a lower bound ("at least"), rounded down and never up, so that it stays true:
 * 1047604 -> "1.04M" (not "1.05M"), 915011 -> "915K", 999999 -> "999K". Always pair it with the exact number.
 */
export function compactTokensDown(value: number): string {
  if (value >= 1_000_000) return `${floorTrim(value, 1_000_000)}M`;
  if (value >= 1_000) return `${floorTrim(value, 1_000)}K`;
  return String(Math.floor(value));
}

/** In whole units from 100 up, else in hundredths of a unit; counted in whole tokens, so no fraction rounds up. */
function floorTrim(value: number, unit: number): string {
  if (value >= 100 * unit) return String(Math.floor(value / unit));
  return String(Math.floor((Math.floor(value) * 100) / unit) / 100);
}

/** 300 -> "5 min", 3600 -> "1 h", 450 -> "7.5 min". */
export function duration(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  if (seconds % 86400 === 0) return `${seconds / 86400} d`;
  if (seconds % 3600 === 0) return `${seconds / 3600} h`;
  if (seconds < 3600 || seconds % 60 !== 0) return `${Number((seconds / 60).toFixed(1))} min`;
  return `${Math.floor(seconds / 3600)} h ${(seconds % 3600) / 60} min`;
}

/**
 * The date of the models.dev import an index was built on. A browser can hold an index from before this field
 * existed for a few minutes after a release, so its absence is not an error.
 */
export function importDate(index: { upstream_fetched_at?: string }): string | undefined {
  return index.upstream_fetched_at?.slice(0, 10);
}

/**
 * What a page needs to mark providers.dev evidence as stale: today's date (UTC), and the threshold the API publishes,
 * `stale_after_days` of /api/v1/meta. A page has no threshold of its own.
 */
export interface Today {
  date: Date;
  /** Publication instant for dated price terms. */
  generated_at?: string;
  stale_after_days: number;
  /**
   * The sets of the providers' own documentation, as `provider_docs` of /api/v1/meta lists them: a page names the
   * source provider-docs by the name of the set whose page a statement names. Absent = the generic name.
   */
  docs?: readonly { name: string; pages: readonly { url: string }[] }[];
}

export const priceDisplayTime = (today: Today): number => today.generated_at ? Date.parse(today.generated_at) : today.date.getTime();

/** A published date more than the published number of days before today. The only thing a page works out. */
export function isStale(date: string | null | undefined, today: Today): boolean {
  if (!date) return false;
  return today.date.getTime() - new Date(`${date}T00:00:00Z`).getTime() > today.stale_after_days * 86400 * 1000;
}

export function plural(count: number, word: string): string {
  return `${exact(count)} ${word}${count === 1 ? "" : "s"}`;
}

/** A column heading for an age: "2.5 min", "1 h", "1 h 15". */
export function shortAge(seconds: number): string {
  if (seconds < 3600) return duration(seconds);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.round((seconds % 3600) / 60);
  return minutes === 0 ? `${hours} h` : `${hours} h ${minutes}`;
}

export const ORIGIN_LABEL: Record<Summary["origin"], string> = {
  upstream: "models.dev",
  modified: "models.dev + providers.dev",
  added: "providers.dev",
};

export const ORIGIN_TITLE: Record<Summary["origin"], string> = {
  upstream: "Imported from models.dev as is. Not independently checked.",
  modified: "Imported from models.dev, with providers.dev corrections or evaluations on top.",
  added: "Listed by providers.dev. models.dev has no entry for this access method.",
};

/** The page of an entry: /entries/{provider}/{model}, each part of the path encoded. The API has the same path under /api/v1. */
export function entryHref(ref: string): string {
  return `/entries/${ref.split("/").map(encodeURIComponent).join("/")}`;
}

/** The entry a path names: the provider is the first segment, the model id is the rest, slashes and all. */
export function refFromPath(rest: string): string | null {
  try {
    const ref = rest.split("/").map(decodeURIComponent).join("/");
    return ref.includes("/") && !ref.startsWith("/") && !ref.endsWith("/") ? ref : null;
  } catch {
    return null;
  }
}

/** The calculator's page (src/core/calculator-page.ts). */
export const CALCULATOR_PATH = "/calculator/";

/** The address that opens the calculator on one entry: its id whole, as the `entry` parameter. */
export function calculatorHref(ref: string): string {
  return `${CALCULATOR_PATH}?entry=${encodeURIComponent(ref)}`;
}

/** The page of a provider: /providers/{id}/. */
export function providerHref(id: string): string {
  return `/providers/${encodeURIComponent(id)}/`;
}

export function modelHref(canonicalId: string): string {
  return `/models/${canonicalId.split("/").map(encodeURIComponent).join("/")}/`;
}
