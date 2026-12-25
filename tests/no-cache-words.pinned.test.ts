// The words of a lifetime of 0 (no-cache-words.test.ts) on named entries: their rows, and their built pages.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cacheWords } from "../src/core/page-meta.ts";
import { CONTROL_ONLY_WORDS } from "../src/core/safe-view.ts";
import { ROOT } from "./helpers.ts";
import { lifetimeCell, publishedRow, summaries } from "./published-rows.ts";

describe("the published dataset's rows", () => {
  const row = (ref: string): string => lifetimeCell(publishedRow(ref));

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

  it("devin/swe-2 is Immediate replay missed: its measurement has no timed checks", () => {
    expect(row("devin/swe-2")).toContain(`Short ${CONTROL_ONLY_WORDS}`);
  });
});

describe("the built pages", () => {
  const built = (path: string): string => join(ROOT, "dist", path);
  const count = (text: string, words: string): number => text.split(words).length - 1;

  for (const ref of ["google/gemini-4-live-translate", "google/genie-4"]) {
    for (const ext of ["html", "md"]) {
      const file = built(`entries/${ref}.${ext}`);
      it(`${ref}.${ext} says No cache, never No safe lifetime`, () => {
        const page = readFileSync(file, "utf8");
        expect(count(page, "No cache")).toBeGreaterThanOrEqual(4);
        expect(page).not.toContain("No safe lifetime");
        expect(page).toContain("no prompt cache");
      });
    }
  }

  for (const ext of ["html", "md"]) {
    const flash = built(`entries/devin/deepseek-v4-1-flash-1017.${ext}`);
    it(`devin/deepseek-v4-1-flash-1017.${ext} still says No safe lifetime`, () => {
      const page = readFileSync(flash, "utf8");
      expect(page).toContain("No safe lifetime");
      expect(page).not.toMatch(/No cache(?! lifetime)/);
    });
    const neon = built(`entries/google/gemini-4-neon.${ext}`);
    it(`google/gemini-4-neon.${ext} still says Unknown for both lifetimes`, () => {
      const page = readFileSync(neon, "utf8");
      expect(page).not.toMatch(/No safe lifetime|No cache(?! lifetime)/);
      expect(page).toContain("prompt cache lifetime unknown");
    });
  }

  const provider = built("providers/google/index.html");
  it("google's provider page says No cache on gemini-4-live-translate's row", () => {
    const page = readFileSync(provider, "utf8");
    const at = page.indexOf('href="/entries/google/gemini-4-live-translate"');
    expect(at).toBeGreaterThan(-1);
    expect(lifetimeCell(page.slice(at, page.indexOf("</tr>", at)))).toBe("Short No cache Long No cache");
  });
});
