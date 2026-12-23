// A cache lifetime of 0 in words, by its source: "No cache" where a source states that the entry does not cache
// (models.dev's `cache = false`, providers.dev, the provider's documentation, pi.dev), "No safe lifetime" where it is
// measured (no pooled age held), and "Unknown" where nothing is known. The value is 0 either way and the API says so;
// only the pages' words differ. Read on the units, on every row of the published dataset (where `npm run data` has
// run) and on the built pages (where `npm run build` has run).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readBundle } from "../scripts/lib/bundle-files.ts";
import { fromBundle, summariesOf } from "../src/core/bundle.ts";
import { LIFETIME_KNOWN } from "../src/core/catalog-filters.ts";
import { summarize } from "../src/core/entries.ts";
import type { Today } from "../src/core/format.ts";
import { cacheWords } from "../src/core/page-meta.ts";
import { MAX_LIMIT, parseQuery, runQuery } from "../src/core/query.ts";
import { rowHtml } from "../src/core/render/row.ts";
import { resolve } from "../src/core/resolve.ts";
import type { SafeValue, SourceValue, ValueSource } from "../src/core/safe.ts";
import { CONTROL_ONLY_WORDS, isControlOnlySafe, lifetimeWords, safeCompact, safeText, safeTitle, zeroLifetimeWords } from "../src/core/safe-view.ts";
import type { UpstreamCatalog } from "../src/core/schema.ts";
import { formatNumericStatementBrief } from "../src/core/v3/proof-report/sources.ts";
import { ROOT } from "./helpers.ts";

const life = (value: number | null, source: ValueSource | null, controlOnly = false): SafeValue =>
  ({ value, unit: "seconds", at_least: false, scope: null, window_tokens: null, source, date: null, agreement: "single", sources: controlOnly && source === "measured" ? [{ source: "measured", value, withheld: false, at_least: false, below: 0, scope: null, date: null, evidence_url: null, client: null, client_label: null, client_kind: null, evaluation_id: null, control_only: true }] : [], unknown_reason: null }) as SafeValue;
const STATED = ["providers.dev", "provider-docs", "models.dev", "pi.dev"] as const;

describe("a lifetime of 0 in words", () => {
  it("is No safe lifetime measured, Immediate replay missed · no timed checks when control-only, and No cache stated by any other source; any other lifetime is a span of time", () => {
    expect(zeroLifetimeWords("measured")).toBe("No safe lifetime");
    expect(zeroLifetimeWords("measured", true)).toBe(CONTROL_ONLY_WORDS);
    for (const source of STATED) expect(zeroLifetimeWords(source)).toBe("No cache");
    expect(lifetimeWords(0, "measured")).toBe("No safe lifetime");
    expect(lifetimeWords(0, "measured", true)).toBe(CONTROL_ONLY_WORDS);
    for (const source of STATED) expect(lifetimeWords(0, source)).toBe("No cache");
    for (const source of ["measured", ...STATED] as const) expect(lifetimeWords(300, source)).toBe("5 min");
  });

  it("puts the same words in the entry's cell, the list's cell and the title, the seconds beside them; null stays Unknown", () => {
    expect(safeText(life(0, "models.dev"))).toBe('<span title="0 s">No cache</span>');
    expect(safeText(life(0, "measured"))).toBe('<span title="0 s">No safe lifetime</span>');
    expect(safeText(life(0, "measured", true))).toBe(`<span title="0 s">${CONTROL_ONLY_WORDS}</span>`);
    expect(safeCompact(life(0, "providers.dev"))).toBe("No cache");
    expect(safeCompact(life(0, "measured"))).toBe("No safe lifetime");
    expect(safeCompact(life(0, "measured", true))).toBe(CONTROL_ONLY_WORDS);
    expect(safeTitle(life(0, "models.dev"))).toBe("No cache: 0 s.");
    expect(safeTitle(life(0, "measured"))).toBe("No safe lifetime: 0 s.");
    expect(safeTitle(life(0, "measured", true))).toBe(`${CONTROL_ONLY_WORDS}: 0 s.`);
    expect(safeText(life(null, null))).toContain(">Unknown</span>");
    expect(safeCompact(life(null, null))).toBe("Unknown");
  });

  it("is the proof report's words for each source's statement too, with the seconds", () => {
    const statement = (source: ValueSource, value: number): SourceValue => ({ source, value, withheld: false, at_least: false, below: null, scope: null, date: null, evidence_url: null, client: null, client_label: null, client_kind: null, evaluation_id: null });
    expect(formatNumericStatementBrief("cache_short", statement("models.dev", 0))).toBe("models.dev: No cache (0 s)");
    expect(formatNumericStatementBrief("cache_long", statement("measured", 0))).toBe("measured: No safe lifetime (0 s)");
    expect(formatNumericStatementBrief("cache_short", statement("provider-docs", 300))).toBe("provider-docs: 5 min (300 s)");
  });

  it("renders No cache with API value 0 when providers.dev overrides capabilities.cache to false", () => {
    const upstream: UpstreamCatalog = {
      acme: { id: "acme", name: "Acme", models: { nocache: { id: "nocache", name: "NoCache" } } },
    };
    const resolved = resolve({
      upstream,
      additions: [],
      overrides: [{
        provider: "acme",
        rules: [{
          models: ["nocache"],
          set: { capabilities: { cache: false } },
          reason: "Docs state caching is not supported.",
          evidence: [{ kind: "documented", url: "https://example.com/docs/nocache", date: "2026-12-21" }],
        }],
      }],
      access: { default: "api", default_basis: "test", patterns: [], providers: {} },
      routes: {},
      upstreamDate: "2026-12-21",
    });
    const summary = summarize("acme", resolved.catalog.acme!.models.nocache!, 0, "2026-12-21T00:00:00Z");
    expect(summary.safe.cache_short.value).toBe(0);
    expect(summary.safe.cache_long.value).toBe(0);
    expect(summary.safe.cache_short.source).toBe("providers.dev");
    expect(rowText(rowHtml(summary, { today: { date: new Date("2026-12-21T00:00:00Z"), generated_at: "2026-12-21T00:00:00Z", stale_after_days: 90 } }))).toBe("Short No cache Long No cache");
    expect(cacheWords(summary.safe.cache_short, summary.safe.cache_long)).toBe("no prompt cache");
  });
});

const published = join(ROOT, "data", "published");
const rowText = (html: string): string => {
  const at = html.indexOf('<td class="life-col"');
  return html.slice(at, html.indexOf("</td>", at)).replace(/<div class="warn-tip"[\s\S]*?<\/div>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
};

describe.skipIf(!existsSync(join(published, "bundle")))("the published dataset's rows", () => {
  const full = fromBundle(readBundle(published));
  const summaries = new Map(summariesOf(full).map((summary) => [summary.ref, summary]));
  const today: Today = { date: new Date(`${full.meta.generated_at.slice(0, 10)}T00:00:00Z`), generated_at: full.meta.generated_at, stale_after_days: full.meta.stale_after_days };
  const row = (ref: string): string => rowText(rowHtml(summaries.get(ref)!, { today }));
  const words = (safe: SafeValue): string => {
    if (safe.value === null) return safe.unknown_reason?.kind === "unsupported" ? "Not supported" : "Unknown";
    if (safe.value !== 0) return "";
    if (safe.source !== "measured") return "No cache";
    return isControlOnlySafe(safe) ? CONTROL_ONLY_WORDS : "No safe lifetime";
  };

  it("google/gemini-4-live-translate and google/genie-4 (models.dev's cache = false) are No cache; their API value stays 0", () => {
    for (const ref of ["google/gemini-4-live-translate", "google/genie-4"]) {
      const summary = summaries.get(ref)!;
      expect(summary.safe.cache_short.value, ref).toBe(0);
      expect(summary.safe.cache_long.value, ref).toBe(0);
      expect(summary.safe.cache_short.source, ref).not.toBe("measured");
      expect(row(ref), ref).toBe("Short No cache Long No cache");
      expect(cacheWords(summary.safe.cache_short, summary.safe.cache_long), ref).toBe("no prompt cache");
    }
    expect(summaries.get("google/gemini-4-live-translate")!.safe.cache_short.source).toBe("models.dev");
    expect(summaries.get("google/genie-4")!.safe.cache_short.source).toBe("models.dev");
  });

  it("devin/deepseek-v4-1-flash-1017 (measured 0) is still No safe lifetime, and google/gemini-4-neon (null) still Unknown", () => {
    const flash = summaries.get("devin/deepseek-v4-1-flash-1017")!;
    expect([flash.safe.cache_short.value, flash.safe.cache_short.source]).toEqual([0, "measured"]);
    expect(row("devin/deepseek-v4-1-flash-1017")).toMatch(/^Short No safe lifetime Long /);
    expect(row("devin/deepseek-v4-1-flash-1017")).not.toContain("No cache");
    const neon = summaries.get("google/gemini-4-neon")!;
    expect([neon.safe.cache_short.value, neon.safe.cache_long.value]).toEqual([null, null]);
    expect(row("google/gemini-4-neon")).toBe("Short Unknown Long Unknown");
  });

  it("words every lifetime of 0 or null of every entry by its source, and has all three kinds of 0", () => {
    const seen = { "No cache": 0, "No safe lifetime": 0, [CONTROL_ONLY_WORDS]: 0 };
    let checked = 0;
    for (const summary of summaries.values()) {
      const { cache_short: short, cache_long: long } = summary.safe;
      if (![short, long].some((safe) => safe.value === null || safe.value === 0)) continue;
      const text = row(summary.ref);
      for (const [label, safe] of [["Short", short], ["Long", long]] as const) {
        const want = words(safe);
        if (want) expect(text, `${summary.ref} ${label}`).toContain(`${label} ${want}`);
        if (want === "No cache" || want === "No safe lifetime" || want === CONTROL_ONLY_WORDS) seen[want]++;
      }
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
    expect(seen["No cache"]).toBeGreaterThan(0);
    expect(seen["No safe lifetime"]).toBeGreaterThan(0);
    expect(seen[CONTROL_ONLY_WORDS]).toBeGreaterThan(0);
    expect(row("devin/swe-2")).toContain(`Short ${CONTROL_ONLY_WORDS}`);
  });

  it("the catalog's \"Has data\" filter keeps a row exactly where its cell says more than Unknown or Not supported", () => {
    const parsed = parseQuery(new URLSearchParams(`lifetime_basis=${LIFETIME_KNOWN}`));
    if (!parsed.ok) throw new Error("not a valid query");
    const all = [...summaries.values()];
    const kept = new Set<string>();
    // The whole answer, page by page: the API's pages have a largest size.
    for (let offset = 0; offset < all.length; offset += MAX_LIMIT) {
      for (const { ref } of runQuery(all, { ...parsed.query, limit: MAX_LIMIT, offset }).data) kept.add(ref);
    }
    for (const { ref } of all) {
      const said = /^Short (.*?) Long (.*)$/.exec(row(ref))?.slice(1) ?? [];
      expect(said, ref).toHaveLength(2);
      // A duration, "No safe lifetime" and "No cache" are results; a row is hidden only where both profiles have none.
      expect(kept.has(ref), `${ref}: ${said.join(" / ")}`).toBe(said.some((text) => !/^(Unknown|Not supported)\b/.test(text)));
    }
    expect(kept.size).toBeGreaterThan(0);
    expect(kept.size).toBeLessThan(all.length);
  });
});

describe("the built pages", () => {
  const built = (path: string): string => join(ROOT, "dist", path);
  const count = (text: string, words: string): number => text.split(words).length - 1;

  for (const ref of ["google/gemini-4-live-translate", "google/genie-4"]) {
    for (const ext of ["html", "md"]) {
      const file = built(`entries/${ref}.${ext}`);
      it.skipIf(!existsSync(file))(`${ref}.${ext} says No cache, never No safe lifetime`, () => {
        const page = readFileSync(file, "utf8");
        expect(count(page, "No cache")).toBeGreaterThanOrEqual(4);
        expect(page).not.toContain("No safe lifetime");
        expect(page).toContain("no prompt cache");
      });
    }
  }

  for (const ext of ["html", "md"]) {
    const flash = built(`entries/devin/deepseek-v4-1-flash-1017.${ext}`);
    it.skipIf(!existsSync(flash))(`devin/deepseek-v4-1-flash-1017.${ext} still says No safe lifetime`, () => {
      const page = readFileSync(flash, "utf8");
      expect(page).toContain("No safe lifetime");
      expect(page).not.toMatch(/No cache(?! lifetime)/);
    });
    const neon = built(`entries/google/gemini-4-neon.${ext}`);
    it.skipIf(!existsSync(neon))(`google/gemini-4-neon.${ext} still says Unknown for both lifetimes`, () => {
      const page = readFileSync(neon, "utf8");
      expect(page).not.toMatch(/No safe lifetime|No cache(?! lifetime)/);
      expect(page).toContain("prompt cache lifetime unknown");
    });
  }

  const provider = built("providers/google/index.html");
  it.skipIf(!existsSync(provider))("google's provider page says No cache on gemini-4-live-translate's row", () => {
    const page = readFileSync(provider, "utf8");
    const at = page.indexOf('href="/entries/google/gemini-4-live-translate"');
    expect(at).toBeGreaterThan(-1);
    expect(rowText(page.slice(at, page.indexOf("</tr>", at)))).toBe("Short No cache Long No cache");
  });

  const methodology = built("docs/methodology/index.html");
  it.skipIf(!existsSync(methodology))("the methodology says a stated 0 is No cache and a measured 0 No safe lifetime", () => {
    const page = readFileSync(methodology, "utf8");
    expect(page).toContain("A stated lifetime of 0 is shown as <em>No cache</em>; a measured one, as <em>No safe lifetime</em>");
    expect(page).toContain('Both are kept: "No cache" and "Unknown".');
    expect(page).not.toContain("whatever its source");
  });
});
