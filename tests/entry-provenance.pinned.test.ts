// The truth standard (entry-provenance.test.ts) on the built pages of the named entries it was written on.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "./helpers.ts";
import { pageText as text, sectionOf } from "./html-text.ts";
import { summaries } from "./published-rows.ts";

describe("the built entry pages", () => {
  const page = (ref: string): string => readFileSync(join(ROOT, "dist/entries", `${ref}.html`), "utf8");
  const tiles = (html: string): string => text(html.slice(html.indexOf('<div class="tiles'), html.indexOf('<section aria-labelledby="limits">')));
  const cacheRows = (html: string): string => text(html.slice(html.indexOf('<h2 id="cache">'), html.indexOf("<h3>Cache evaluations</h3>")));

  it("reports models.dev price conflicts without assigning the same parts to pi.dev", () => {
    for (const [ref, parts, pi] of [
      ["openrouter/google/gemini-3.8-flash", "Input, Output, Cache read, Cache write, Other rates", "Differs from pi.dev on Cache write"],
      ["google/gemini-pro-latest", "Other rates", "pi.dev agrees"],
    ] as const) {
      const provenance = text(sectionOf(page(ref), "provenance"));
      expect(provenance, ref).toContain(`Differs from models.dev on ${parts} · ${pi}`);
      expect(provenance, ref).not.toContain("Differs from models.dev and pi.dev on");
    }
  });

  it("identifies unsupported image conditions without withholding the subscription's non-batch reference price", () => {
    const mini = text(sectionOf(page("minimax/MiniMax-H3-Image"), "used-by"));
    expect(mini).toContain("Withheld for unsupported conditions. Clients receive null for");
    for (const meter of ["text.input", "image.input", "image.output"]) expect(mini).toContain(`${meter} (megapixels)`);
    expect(mini).not.toContain("the rates of Price above");
    expect(text(sectionOf(page("decisionmodels/s1-vision"), "used-by"))).toContain("Clients receive null for text.input (input_images)");
    const ultra = text(sectionOf(page("google-ai-ultra/gemini-4-neon"), "used-by"));
    expect(ultra).toContain("text rate rule");
    expect(ultra).not.toContain("Withheld for unsupported conditions");
  });

  it("names the Pi sign-in routes for a model absent from Pi's catalog without promising a write", () => {
    const used = text(sectionOf(page("openai/gpt-6.3-astra"), "used-by"));
    expect(used).toContain("Pi's openai provider (API key, login), model gpt-6.3-astra");
    expect(used).toContain("When the model is available in Pi");
    expect(used).not.toContain("writes the values below");
  });

  it("openrouter/~google/gemini-neon-latest: 5 min from models.dev, imported, with its date, beside the value; Used by names the three tools, and Pi's openrouter pair", () => {
    const short = summaries.get("openrouter/~google/gemini-neon-latest")!.safe.cache_short;
    expect([short.value, short.source]).toEqual([300, "models.dev"]);
    const html = page("openrouter/~google/gemini-neon-latest");
    expect(tiles(html)).toContain(`Cache lifetime, short 5 min models.dev · ${short.date} · imported`);
    expect(cacheRows(html)).toContain(`5 min models.dev · ${short.date} Imported, not checked`);
    const used = text(sectionOf(html, "used-by"));
    expect(used).toMatch(/^Used by Stock Pi does not read providers\.dev\. Three tools do, from \/api\/v3\/readings\/openrouter /);
    for (const tool of ["pi-cache-keeper", "pi-provimux", "Provimux"]) expect(used).toContain(tool);
    expect(used).toContain("Paired to Pi. Pi's openrouter provider (API key), model ~google/gemini-neon-latest .");
    expect(used).toContain(`Cache lifetime, short cache.profiles["5m"].rely_on_s 5 min models.dev · ${short.date} Imported, not checked`);
    expect(html).not.toContain("last source of each value");
  });

  it("openai-codex/gpt-6.2-sol: 30 min Measured, with the date of the measurement, beside the value", () => {
    const short = summaries.get("openai-codex/gpt-6.2-sol")!.safe.cache_short;
    expect([short.value, short.source]).toEqual([1800, "measured"]);
    const html = page("openai-codex/gpt-6.2-sol");
    expect(tiles(html)).toContain(`Cache lifetime, short 30 min Measured · ${short.date}`);
    expect(cacheRows(html)).toContain(`30 min Measured · ${short.date} Measured`);
  });

  it("anthropic/claude-opus-5-5: the provider's documentation named with its date, and Pi's anthropic pair", () => {
    const safe = summaries.get("anthropic/claude-opus-5-5")!.safe;
    const html = page("anthropic/claude-opus-5-5");
    expect(safe.input_window.source).toBe("provider-docs");
    expect(tiles(html)).toContain(`1,000,000 tokens Anthropic docs · ${safe.input_window.date}`);
    expect(text(sectionOf(html, "limits"))).toContain(`Anthropic docs · ${safe.input_window.date} Stated with evidence`);
    expect(text(sectionOf(html, "used-by"))).toContain("Paired to Pi. Pi's anthropic provider (API key), model claude-opus-5-5 .");
  });

  it("google/gemini-4-live-translate: No cache, from models.dev, beside the value", () => {
    const short = summaries.get("google/gemini-4-live-translate")!.safe.cache_short;
    expect([short.value, short.source]).toEqual([0, "models.dev"]);
    const html = page("google/gemini-4-live-translate");
    expect(tiles(html)).toContain(`Cache lifetime, short No cache models.dev · ${short.date} · imported`);
    expect(cacheRows(html)).toContain(`No cache models.dev · ${short.date} Imported, not checked`);
  });

  it("vercel/anthropic/claude-fable-5.2: the hour on the page as in the readings, and the advisory control that asks for it", () => {
    const html = page("vercel/anthropic/claude-fable-5.2");
    expect(tiles(html)).toContain("Cache lifetime, long 1 h providers.dev · 2026-12-04");
    expect(cacheRows(html)).toContain("1 h providers.dev · 2026-12-04 Stated with evidence Only source");
    const used = text(sectionOf(html, "used-by"));
    expect(used).toContain('Cache lifetime, long cache.profiles["1h"].rely_on_s 1 h providers.dev · 2026-12-04 Stated with evidence');
    expect(used).not.toContain("Not the value above");
    expect(text(sectionOf(html, "cache"))).toContain("Advisory: a request it does not hold for gets the default");
    const price = sectionOf(html, "price");
    expect(price).toContain('1-hour cache-write price ($16), from <a href="#provenance">the sources in Provenance</a>');
    expect(price.split('<th scope="row">Cache write</th>')[1]!.split("</tr>")[0]).toContain('href="#provenance"');
    const evidence = sectionOf(html, "provenance");
    expect(text(evidence)).toContain("models.dev agrees · pi.dev agrees");
    expect(evidence).toContain('href="https://vercel.com/ai-gateway/models/anthropic/claude-fable-5.2"');
    expect(evidence).toContain('href="https://platform.claude.com/docs/en/about-claude/pricing"');
    expect(evidence).toContain("$16 one-hour cache writes");
  });

  it("github-copilot/claude-opus-5.5: no lifetime from pi.dev, on the page as in the readings", () => {
    const html = page("github-copilot/claude-opus-5.5");
    expect(tiles(html)).toContain("Cache lifetime, short Unknown — Cache lifetime, long Unknown —");
    expect(text(sectionOf(html, "used-by"))).toContain("Cache lifetime, short cache.short_profile Unknown — Cache lifetime, long cache.long_profile Unknown —");
    expect(text(sectionOf(html, "pi"))).toContain("Pi's cache lifetimes appear only in the API comparison");
    expect(html).not.toContain("limit, price or cache lifetime");
  });

  it("devin/gpt-6-2-sol: Unknown limits on the page, and Used by names the listing's figures the readings give", () => {
    const used = text(sectionOf(page("devin/gpt-6-2-sol"), "used-by"));
    expect(used).toContain("low , medium , high , xhigh , max · Provider's model listing");
    // The listing's date is the day of the last sync, so any date passes.
    expect(used).toMatch(/Context window limits\.input_window 1,050,000 tokens Provider's model listing · \d{4}-\d{2}-\d{2} Imported, not checked The page shows Unknown/);
    expect(used).toMatch(/Maximum output limits\.max_output 128,000 tokens Provider's model listing · \d{4}-\d{2}-\d{2} Imported, not checked The page shows Unknown/);
  });

  it("prints no bare Source: Unknown under Price on any of them", () => {
    for (const ref of ["openrouter/~google/gemini-neon-latest", "openai-codex/gpt-6.2-sol", "anthropic/claude-opus-5-5", "google/gemini-4-live-translate"]) {
      const html = page(ref);
      expect(text(sectionOf(html, "price")), ref).not.toContain("Source: Unknown");
      expect(html, ref).not.toMatch(/>Source: /);
    }
  });
});
