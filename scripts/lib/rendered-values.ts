// Read the actual tiles and table cells. Warning popovers and other sources often repeat a value, so a search
// for the number anywhere on the page would allow another source to mask a broken tile or table.
import { exact } from "../../src/core/format.ts";
import { decodeEntities } from "../../src/core/markdown.ts";
import { lifetimeWords, QUANTITY_LABEL } from "../../src/core/safe-view.ts";
import type { SafeValue } from "../../src/core/safe.ts";
import type { ReadingJSON } from "../../src/core/v3/contract.ts";
import { expandCache } from "../../src/core/v3/select.ts";

export const withoutWarnings = (html: string): string => html.replace(/<button type="button" class="warn-sign"[\s\S]*?<\/button><div class="warn-tip"[\s\S]*?<p class="warn-foot">[\s\S]*?<\/p><\/div>/g, "");
export const plain = (html: string): string => decodeEntities(html.replace(/<[^>]*>/g, ""));
export const between = (text: string, start: string, end: string): string | null => {
  const at = text.indexOf(start);
  if (at === -1) return null;
  const stop = text.indexOf(end, at + start.length);
  return stop === -1 ? null : text.slice(at + start.length, stop);
};

export function tileValue(html: string, label: string): string | null {
  const tile = between(html, '<div class="label">' + label + '</div>', "</div>");
  return tile?.replace(/^<div class="value(?: small)?"><span class="safe-cell">/, "").replace(/<\/span>$/, "") ?? null;
}

export const markdownTile = (md: string, label: string) => between(md, "- " + label + "\n  ", "\n");
export const markdownCell = (line: string | undefined) => line?.split(" | ")[1]?.replace(/^Not all sources agree .*?\[How a value is chosen\]\([^)]*\)<br>/, "");

type Quantity = "input_window" | "max_output" | "cache_short" | "cache_long";
type Reading = ReadingJSON;

export function checkPrintedValue(html: string, markdown: string | null, quantity: Quantity, safe: SafeValue, reading: Reading, differ: (field: string, printed: string, expected: string) => void): void {
  const label = QUANTITY_LABEL[quantity];
  const limit = quantity === "input_window" || quantity === "max_output";
  const cache = expandCache(reading.cache);
  const id = quantity === "cache_short" ? cache.short_profile : cache.long_profile;
  const profile = id === null ? undefined : cache.profiles[id];
  const limitItem = limit ? reading.limits?.[quantity] : undefined;
  const value = limit ? (limitItem?.value ?? null) : (profile?.rely_on_s ?? null);
  const received = value === null ? "Unknown" : limit
    ? (limitItem?.at_least ? "at least " : "") + exact(value) + " tokens"
    : lifetimeWords(value, profile?.source ?? null, profile?.control_only === true);
  // A listing fallback is printed only under Used by. A blank elsewhere can also mean explicitly unsupported.
  const expected = safe.value === null ? (safe.unknown_reason?.kind === "unsupported" ? "Not supported" : "Unknown") : received;
  const check = (field: string, printed: string | null | undefined, wanted = expected) => {
    if (printed !== wanted) differ(field, printed ?? "missing", wanted);
  };
  const cell = (field: string, fragment: string | null, wanted = expected) => {
    check("HTML " + field, fragment === null ? null : plain(fragment), wanted);
    if (!limit && value !== null) check("HTML " + field + " seconds", fragment && between(fragment, 'title="', '"'), exact(value) + " s");
  };
  const row = between(html, '<th scope="row">' + label + '<div class="hint">', "</tr>") ?? "";
  const used = between(html, '<table class="facts safe-facts used-by-values', "</table>") ?? "";
  const receivedCell = between(used, '<th scope="row">' + label + '<div class="hint">', "</td>") ?? "";
  cell("tile", tileValue(html, label));
  cell("table", between(row, '<span class="safe-value">', "</span></span>"));
  cell("provenance", between(html, '<th scope="row">' + label + '</th><td data-label="Value">', "</td>"));
  cell("Used by", receivedCell.split('<td data-label="Received">')[1]?.split('<div class="hint">')[0] ?? null, received);
  if (markdown === null) return;
  const lines = markdown.split("\n").filter((line) => line.startsWith("| " + label));
  const table = lines.find((line) => line.startsWith("| " + label + "<br>") && !line.startsWith("| " + label + "<br>`"));
  const client = lines.find((line) => line.startsWith("| " + label + "<br>`"));
  check("Markdown tile", markdownTile(markdown, label));
  check("Markdown table", markdownCell(table)?.split("<br>")[0]);
  check("Markdown provenance", markdownCell(lines.find((line) => line.startsWith("| " + label + " |"))));
  check("Markdown Used by", markdownCell(client)?.split("<br>")[0], received);
}
