import { describe, expect, it } from "vitest";
import { type EntryCache } from "../src/core/cache.ts";
import { type Summary } from "../src/core/entries.ts";
import { emptyInputWindow } from "../src/core/limits.ts";
import { rowHtml } from "../src/core/render/row.ts";
import { pricingOf } from "../src/core/policies.ts";
import { lifetimeSafe, summaryOf } from "./helpers.ts";
import { emptySafeValues, type SafeValue, type SafeValues } from "../src/core/safe.ts";

import { CASES, count, row } from "./render-fixtures.ts";

describe("the safe values in a table row", () => {
  /** A row whose safe lifetimes are those the build makes of `cache`. */
  const lifeRow = (cache: EntryCache, more: Partial<Summary> = {}): string => row({ cache_lifetime: cache.lifetime, safe: { ...emptySafeValues(), ...lifetimeSafe(cache.lifetime, cache.evaluations) }, ...more });
  const cellOf = (html: string, at: string): string => html.slice(html.indexOf(at), html.indexOf("</td>", html.indexOf(at)));
  const cell = (cache: EntryCache): string => cellOf(lifeRow(cache), '<td class="life-col"');
  /** The text of a cell, its two lines one after the other, without the lists the warnings open. */
  const text = (html: string): string => html.replace(/<div class="warn-tip"[\s\S]*?<\/div>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

  it("prints the safe value of short and long, and nothing of its source, basis or date", () => {
    expect(text(cell(CASES.opus))).toBe("Short 5 min Long 1 h");
    // A login: Muse Code, the vendor's own client, never hit (No safe lifetime); the long lifetime only a proxy measured.
    expect(text(cell(CASES.wonder))).toBe("Short No safe lifetime Long 4 h");
    for (const cache of Object.values(CASES)) expect(text(cell(cache))).not.toMatch(/basis|measured|documented|models\.dev|providers\.dev|\d{4}-\d\d-\d\d/i);
    for (const cache of Object.values(CASES)) expect(cell(cache)).not.toMatch(/class="basis|life-other/);
  });

  it("warns where the sources of a lifetime disagree, and its list prints each source's value with its date", () => {
    const flash = cell(CASES.flash);
    expect(text(flash)).toBe("Short No safe lifetime Long Unknown");
    expect(count(flash, 'class="warn-sign"')).toBe(1);
    expect(flash).toContain('<button type="button" class="warn-sign" popovertarget="warn-p/m-cache_short" aria-label="Not all sources agree: Cache lifetime, short">');
    const at = flash.indexOf('<div class="warn-tip"');
    const list = flash.slice(at, flash.indexOf("</div>", at));
    expect(list.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()).toBe("Not all sources agree Cache lifetime, short Measured No safe lifetime (the value on this page) 2026-11-04 Requests sent through direct · not relied on from 2.5 min · Raw result models.dev 5 min 2026-11-15 How a value is chosen");
    // Where the sources agree, or one states the value, no warning.
    for (const cache of [CASES.opus, CASES.wonder, CASES.none, CASES.unknown]) expect(cell(cache)).not.toContain("warn-sign");
  });

  it("tells not known, does not cache and no safe lifetime apart: Unknown, No cache and No safe lifetime", () => {
    expect(text(cell(CASES.unknown))).toBe("Short Unknown Long Unknown");
    // models.dev's cache = false: a stated 0, the entry does not cache.
    expect(text(cell(CASES.none))).toBe("Short No cache Long No cache");
    expect(cell(CASES.none)).toContain('title="No cache: 0 s.">No cache</a>');
    expect(cell(CASES.none)).not.toContain("No safe lifetime");
    // A measured 0: no pooled age held.
    expect(text(cell(CASES.flash))).toBe("Short No safe lifetime Long Unknown");
    expect(cell(CASES.flash)).toContain('title="No safe lifetime: 0 s.">No safe lifetime</a>');
    // The exact seconds are in the title of each value.
    expect(cell(CASES.opus)).toContain('title="3,600 s.">1 h</a>');
  });

  it("links each value to the entry's prompt caching", () => {
    expect(cell(CASES.opus)).toContain('<a class="plain" href="/entries/p/m#cache"');
  });

  it("names the column of every cell, for where the table is stacked", () => {
    const html = lifeRow(CASES.opus);
    for (const label of ["Provider", "Context window", "Max output", "Price in / out", "Released", "Cache lifetime", "Source"]) expect(html).toContain(`data-label="${label}"`);
    expect(html).not.toMatch(/data-label="(Input window|Context)"/);
    expect(count(rowHtml(summaryOf({}), { today: { date: new Date("2026-11-13T00:00:00Z"), stale_after_days: 90 }, hideProvider: true }), 'data-label="Provider"')).toBe(0);
  });

  it("prints the context window and the maximum output from safe, compact, ≥ and rounded down on a lower bound", () => {
    const window = (more: Partial<SafeValue>): SafeValue => ({ ...emptySafeValues().input_window, ...more });
    const safe = { ...emptySafeValues(), input_window: window({ value: 921500, at_least: true, scope: "input", window_tokens: 1050000, source: "measured", agreement: "single" }), max_output: { ...emptySafeValues().max_output, value: 128000, source: "models.dev", agreement: "single" } } satisfies SafeValues;
    // limit.context, input_window and max_output of the summary say otherwise: the cells read safe and nothing else.
    const html = row({ safe, context: 2000000, max_output: 64000, input_window: { ...emptyInputWindow(), tokens: 900000, basis: "documented", bound: "limit", scope: "input", source: "models.dev" } });
    expect(text(cellOf(html, '<td class="num window-col"'))).toBe("≥ 921K");
    expect(cellOf(html, '<td class="num window-col"')).toContain('href="/entries/p/m#limits" title="At least 921,500 tokens. 1,050,000 including the response.">≥ 921K</a>');
    expect(text(cellOf(html, '<td class="num" data-label="Max output"'))).toBe("128K");
    expect(html).not.toMatch(/2M|900K|64K/);
    expect(text(cellOf(row({}), '<td class="num window-col"'))).toBe("Unknown");
  });

  it("says whose price a subscription entry shows", () => {
    const cost = { text: { input: { price: 4 }, output: { price: 20 } } };
    // The API list price of the same model, named.
    const reference = row({ access: "subscription", price_in: 4, price_out: 20, price_from: "lab/model", pricing: pricingOf({ cost }, "subscription", "lab/model", []) });
    expect(reference).toContain('<span class="price-from">API price</span>');
    expect(reference).toContain("the API list price of lab/model");
    // A price the source lists for a subscription entry, with no API entry to compare it with.
    expect(row({ access: "subscription", price_in: 4, price_out: 20, pricing: pricingOf({ cost }, "subscription", null, []) })).toContain('<span class="price-from">Listed price</span>');
    // No price per token at all.
    const plan = row({ access: "subscription", pricing: pricingOf({ cost: { text: { input: { price: 0 }, output: { price: 0 } } } }, "subscription", null, []) });
    expect(plan).toContain(">In plan</span>");
    expect(plan).not.toContain("$0");
    // An API entry has neither label, and a listed zero is shown as the source has it.
    const api = row({ price_in: 0, price_out: 0, pricing: pricingOf({ cost: { text: { input: { price: 0 }, output: { price: 0 } } } }, "api", null, []) });
    expect(api).toContain("$0");
    expect(api).not.toContain("price-from");
    expect(row({})).not.toContain("In plan");
  });

  it("shows no measured limit in the table: those are on the entry's page", () => {
    expect(row({ measured_limit_count: 2 })).not.toContain("Limits measured");
  });
});

