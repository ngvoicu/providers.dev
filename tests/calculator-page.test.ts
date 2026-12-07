// The calculator's page, its address among the site's pages, the link an entry's page carries to it, and the script
// as built (docs/design/cache-calculator.md, sections 6 and 7).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { SUBSCRIPTION_DISCLAIMER } from "../src/core/calc.ts";
import { PRESETS } from "../src/core/calc-url.ts";
import { CALCULATOR, CALCULATOR_DESCRIPTION, CALCULATOR_TITLE, calculatorPage, pricesCacheStrategy } from "../src/core/calculator-page.ts";
import { FIXED_PAGES } from "../src/core/crawl.ts";
import { calculatorHref, entryHref } from "../src/core/format.ts";
import { PI_CACHE_KEEPER_SITE } from "../src/core/pi-cache-keeper-site.ts";
import { PROVIMUX_SITE } from "../src/core/provimux-site.ts";
import { pageRoute, WORKER_PAGES } from "../src/core/served-pages.ts";
import type { EntryJSON } from "../src/core/v2/contract.ts";
import { ROOT } from "./helpers.ts";

/** The script's budget: 40 KiB as served without compression, 16 KiB gzipped. */
const BUDGET = { raw: 40_960, gzip: 16_384 };

function fixture(ref: string): { at: string; data: EntryJSON } {
  const raw = JSON.parse(readFileSync(join(ROOT, "tests/fixtures/calc/entries", `${ref.replaceAll("/", "__")}.json`), "utf8")) as { meta: { generated_at: string }; data: EntryJSON };
  return { at: raw.meta.generated_at, data: raw.data };
}

describe("the calculator's page (src/core/calculator-page.ts)", () => {
  const page = calculatorPage();

  it("takes no argument and gives the same bytes twice: it holds nothing of a publication", () => {
    expect(calculatorPage.length).toBe(0);
    expect(calculatorPage()).toEqual(page);
    expect([page.title, page.description]).toEqual([CALCULATOR_TITLE, CALCULATOR_DESCRIPTION]);
    expect(page.description.length).toBeGreaterThanOrEqual(120);
    expect(page.description.length).toBeLessThanOrEqual(200);
    expect(page.html).toContain(`<h1>${CALCULATOR_TITLE}</h1>`);
  });

  it("has no script, no style attribute and no event handler of its own", () => {
    expect(page.html).not.toMatch(/<script\b/i);
    expect(page.html).not.toMatch(/<style\b/i);
    for (const tag of page.html.match(/<[a-z][^>]*>/gi)!) {
      const names = [...tag.replace(/"[^"]*"/g, '""').matchAll(/\s([a-z][a-z0-9-]*)(?:=|\s|>|$)/gi)].map((match) => match[1]!.toLowerCase());
      expect(names.filter((name) => name === "style" || name.startsWith("on")), tag).toEqual([]);
    }
  });

  it("names every control: one id for one element, a label for every field, a legend for every group", () => {
    const ids = [...page.html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]!);
    expect(ids.filter((id, at) => ids.indexOf(id) !== at)).toEqual([]);
    for (const id of ["calculator", "calc-q", "calc-matches", "calc-chosen", "calc-request", "calc-request-none", "calc-copy", "calc-reset", "calculator-results", "calc-status", "calc-estimate"]) expect(ids, id).toContain(id);
    // A field is inside its label, or its label names it with `for`, or (a unit beside its number) it has an aria-label.
    const labelled = page.html.replace(/<label\b[^>]*>[\s\S]*?<\/label>/g, (label) => label.replace(/<(?:input|select)\b/g, "<labelled"));
    for (const control of labelled.match(/<(?:input|select)\b[^>]*>/g)!) {
      const id = /\sid="([^"]+)"/.exec(control)?.[1];
      expect(/\saria-label="[^"]+"/.test(control) || (id !== undefined && page.html.includes(`<label for="${id}">`)), control).toBe(true);
    }
    // What describes a field is in the page.
    for (const match of page.html.matchAll(/aria-(?:describedby|labelledby)="([^"]+)"/g)) for (const id of match[1]!.split(" ")) expect(ids, id).toContain(id);
    expect(page.html.match(/<fieldset\b[^>]*>(?!<legend>)/g)).toBeNull();
    expect(page.html).toContain(`<form id="calculator" class="calc-form" aria-label="Calculator" novalidate>`);
    expect(page.html).toContain(`<section id="calculator-results" class="calc-results" aria-labelledby="calc-results-title">`);
    expect(page.html).toContain(`<p id="calc-status" class="calc-status" role="status"></p>`);
    expect(page.html).toContain("<noscript>");
    // The two bases by the names the reader chooses between, the measured one first and chosen.
    expect(page.html).toMatch(/<input type="radio" name="basis" value="measured" checked><span>Measured \(safe\)<\/span>.*<input type="radio" name="basis" value="documented"><span>Documented<\/span>/);
    for (const preset of PRESETS) expect(page.html).toContain(`<option value="${preset.id}">`);
    // A billing mode is never chosen for the reader: its select starts hidden and empty, and the script fills it.
    expect(page.html).toContain(`<label class="field" hidden>Billing<select name="billing"></select></label>`);
  });

  it("says in its method the subscription sentence word for word, nothing of a plan, and names the two tools once each", () => {
    const method = page.html.slice(page.html.indexOf(`<section class="calc-method prose"`));
    expect(SUBSCRIPTION_DISCLAIMER).toBe("Estimated at API twin rate; included plan usage has no per-token fee.");
    expect(method).toContain(SUBSCRIPTION_DISCLAIMER);
    expect(method.replace(/<[^>]+>/g, " ")).not.toMatch(/quota|allowance|\bresets?\b/i);
    expect(page.html.split(`<a href="${PROVIMUX_SITE}/">Provimux</a>`)).toHaveLength(2);
    expect(page.html.split(`<a href="${PI_CACHE_KEEPER_SITE}/">pi-cache-keeper</a>`)).toHaveLength(2);
    expect(page.html.match(/https:\/\/[a-z-]+\.providers\.dev/g)).toHaveLength(2);
    expect([PROVIMUX_SITE, PI_CACHE_KEEPER_SITE]).toEqual(["https://provimux.providers.dev", "https://pi-cache-keeper.providers.dev"]);
    // Every parameter of the address has a row.
    for (const name of ["entry", "compare", "preset", "prompt", "new", "out", "turns", "gap", "burst", "within", "growth", "basis", "through", "tier", "region", "billing", "option", "batch"]) expect(method, name).toContain(`<code>${name}</code>`);
    expect(method).toContain("GET /api/v2/entries?q={words}&amp;limit=20");
    expect(method).toContain("GET /api/v2/entries/{provider}/{model}");
    // No entity a markdown twin would write as another character.
    expect(page.html.match(/&(?!amp;|lt;|gt;|quot;|#39;)[a-z0-9#]+;/gi)).toBeNull();
  });

  it("is a page the Worker passes through, listed for crawlers, with its link built in one place", () => {
    expect(CALCULATOR).toBe("/calculator/");
    expect(WORKER_PAGES.has(CALCULATOR)).toBe(true);
    expect(FIXED_PAGES).toContain(CALCULATOR);
    const none = new URLSearchParams();
    expect(pageRoute(CALCULATOR, none, null)).toMatchObject({ file: CALCULATOR, canonical: CALCULATOR, markdown: false });
    expect(pageRoute("/calculator", new URLSearchParams("entry=a/b"), null)).toEqual({ redirect: CALCULATOR, keepQuery: true, negotiated: true });
    expect(pageRoute(CALCULATOR, none, "text/markdown")).toMatchObject({ file: "/calculator/index.html.md", markdown: true });
    expect("missing" in pageRoute("/calculator/x", none, null)).toBe(true);
    expect(calculatorHref("anthropic/claude-opus-5-5")).toBe("/calculator/?entry=anthropic%2Fclaude-opus-5-5");
    expect(calculatorHref("openrouter/anthropic/claude-opus-5.5")).toBe("/calculator/?entry=openrouter%2Fanthropic%2Fclaude-opus-5.5");
  });

  it("links an entry's page only where the calculator, opened as the link opens it, prices a cache strategy", () => {
    const priced = ["anthropic/claude-opus-5-5", "openai/gpt-6.2-sol", "claude-subscription/claude-sonnet-5-5", "concentrate/gpt-6-sol"];
    const not = ["apiko/claude-opus-5-5", "kenari/hy4-flash", "meta/muse-ember-1.0"];
    for (const ref of priced) expect([ref, pricesCacheStrategy(fixture(ref).data, fixture(ref).at)]).toEqual([ref, true]);
    for (const ref of not) expect([ref, pricesCacheStrategy(fixture(ref).data, fixture(ref).at)]).toEqual([ref, false]);
    // An answer the model cannot read is no reason for a build to fail: no link.
    expect(pricesCacheStrategy({} as EntryJSON, "2026-12-07T00:00:00Z")).toBe(false);
  });
});

describe("the calculator in the build in dist/", () => {
  const built = join(ROOT, "dist"), published = join(ROOT, "data", "published", "v2");
  const ready = existsSync(join(built, "calculator", "index.html")) && existsSync(join(built, "_astro")) && existsSync(join(published, "meta.json"));

  it.skipIf(!ready)("has one script for the calculator, within its budget, that the page's own script loads only on that page", () => {
    const scripts = readdirSync(join(built, "_astro")).filter((name) => name.endsWith(".js"));
    const own = scripts.filter((name) => name.startsWith("calculator."));
    expect(own).toHaveLength(1);
    const bytes = readFileSync(join(built, "_astro", own[0]!));
    expect(bytes.length).toBeLessThanOrEqual(BUDGET.raw);
    expect(gzipSync(bytes, { level: 9 }).length).toBeLessThanOrEqual(BUDGET.gzip);
    // One file: it imports no other, so nothing it needs is shared with the catalog's script or fetched after it.
    const code = bytes.toString("utf8");
    expect(code).not.toMatch(/\bfrom\s*["']/);
    expect(code).not.toMatch(/\bimport\s*\(/);
    expect(code).not.toMatch(/\beval\s*\(|\bnew Function\b|document\.write/);
    // The shell names it once, behind the test for the calculator's form.
    const shell = scripts.filter((name) => name.startsWith("site-shell.")).map((name) => readFileSync(join(built, "_astro", name), "utf8")).join("");
    expect(shell.split(own[0]!)).toHaveLength(2);
    expect(shell).toMatch(/getElementById\([`"']calculator[`"']\)&&[^;]*calculator\./);
  });

  it.skipIf(!ready)("serves the page with its markdown twin, in the menu, the sitemap and llms.txt", () => {
    const html = readFileSync(join(built, "calculator", "index.html"), "utf8");
    expect(html).toContain(`<link rel="canonical" href="https://providers.dev/calculator/"`);
    expect(html).toContain(calculatorPage().html);
    const twin = readFileSync(join(built, "calculator", "index.html.md"), "utf8");
    expect(twin).toContain(`# ${CALCULATOR_TITLE}`);
    expect(twin).toContain(SUBSCRIPTION_DISCLAIMER);
    for (const file of ["index.html", join("docs", "methodology", "index.html")]) expect(readFileSync(join(built, file), "utf8"), file).toMatch(/<a href="\/calculator\/"[^>]*>Calculator<\/a>/);
    expect(readFileSync(join(built, "sitemap-pages.xml"), "utf8")).toContain("<loc>https://providers.dev/calculator/</loc>");
    expect(readFileSync(join(built, "llms.txt"), "utf8")).toContain("(https://providers.dev/calculator/index.html.md)");
  });

  it.skipIf(!ready)("puts the link on exactly the entry pages whose entry prices a cache strategy, worked out from the publication", { timeout: 300_000 }, () => {
    const at = (JSON.parse(readFileSync(join(published, "meta.json"), "utf8")) as { generated_at: string }).generated_at;
    const want = new Set<string>(), all: string[] = [];
    for (const provider of readdirSync(join(published, "entries"))) {
      for (const shard of readdirSync(join(published, "entries", provider))) {
        for (const entry of Object.values(JSON.parse(readFileSync(join(published, "entries", provider, shard), "utf8")) as Record<string, EntryJSON>)) {
          const ref = `${entry.provider}/${entry.model}`;
          all.push(ref);
          if (pricesCacheStrategy(entry, at)) want.add(ref);
        }
      }
    }
    const differing: string[] = [];
    for (const ref of all) {
      const file = join(built, `${entryHref(ref).slice(1)}.html`);
      if (!existsSync(file)) continue;
      const html = readFileSync(file, "utf8"), link = `<p class="hint"><a href="${calculatorHref(ref)}">Estimate cache cost</a></p>`;
      const has = html.includes(link);
      if (has !== want.has(ref) || html.split("/calculator/?entry=").length !== (has ? 2 : 1)) differing.push(ref);
      // The twin has the same link, as markdown.
      if (has && !readFileSync(file.replace(/\.html$/, ".md"), "utf8").includes(`[Estimate cache cost](https://providers.dev${calculatorHref(ref)})`)) differing.push(`${ref} (twin)`);
    }
    expect(differing).toEqual([]);
    // Some hundreds of the catalog, never all of it and never none: the count is the data's, not a list in the code.
    expect(want.size).toBeGreaterThan(50);
    expect(want.size).toBeLessThan(all.length / 4);
    for (const ref of ["anthropic/claude-opus-5-5", "openai/gpt-6.2-sol"]) expect([ref, want.has(ref)]).toEqual([ref, true]);
  });
});
