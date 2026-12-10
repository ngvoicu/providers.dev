// The calculator's page, its address among the site's pages, the link an entry's page carries to it, and the script
// as built (docs/design/cache-calculator.md, sections 6 and 7).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { SUBSCRIPTION_DISCLAIMER, evaluate, frame, resolveChosen } from "../src/core/calc.ts";
import { DEFAULT_BASIS, DEFAULT_WORKLOAD, PRESETS, SEARCH_LIMIT, rankMatches, searchPaths, searchWords } from "../src/core/calc-url.ts";
import { CALCULATOR, CALCULATOR_DESCRIPTION, CALCULATOR_TITLE, calculatorPage, pricesCacheStrategy } from "../src/core/calculator-page.ts";
import { FIXED_PAGES } from "../src/core/crawl.ts";
import { calculatorHref, entryHref } from "../src/core/format.ts";
import { PI_CACHE_KEEPER_SITE } from "../src/core/pi-cache-keeper-site.ts";
import { PROVIMUX_SITE } from "../src/core/provimux-site.ts";
import { pageRoute, WORKER_PAGES } from "../src/core/served-pages.ts";
import { isPacked, packOf, packPath, readTwin } from "../src/core/twin-packs.ts";
import type { EntryJSON, SummaryJSON } from "../src/core/v2/contract.ts";
import { v2Generation } from "../src/core/v2/routes.ts";
import { ROOT, askApi, depsFrom } from "./helpers.ts";

/** The script's budget: 44 KiB (45,056 B) as served without compression, 18 KiB (18,432 B) gzipped. */
const BUDGET = { raw: 45_056, gzip: 18_432 };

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
    // What a search found is said in a status line of its own, so a screen reader hears the count and not the list.
    expect(page.html).toContain(`<p id="calc-count" class="hint calc-count" role="status" aria-live="polite"></p>\n<div id="calc-matches" class="calc-matches"></div>`);
    for (const id of ["calculator", "calc-q", "calc-count", "calc-matches", "calc-chosen", "calc-request", "calc-request-none", "calc-copy", "calc-reset", "calculator-results", "calc-status", "calc-estimate"]) expect(ids, id).toContain(id);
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
    expect(method).toContain(`<code>GET /api/v2/entries</code> to find an entry (the words typed as <code>q</code>, and the first of them as <code>provider</code> with the others as <code>q</code>, ${SEARCH_LIMIT} entries each)`);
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

    // A cache strategy of misses only has a total without a cache-read price. That alone is no link: with the read
    // price unknown, the default session still prices the five-minute cache (its gap outlasts it), and no turn of it is read.
    const { data, at } = fixture("anthropic/claude-opus-5-5");
    const noRead = { ...data, pricing: { ...data.pricing, rates: { ...data.pricing.rates, text: data.pricing.rates.text.map((row) => ({ ...row, value: row.value ? { ...row.value, cache_read: null } : null })) } } } as EntryJSON;
    const opened = evaluate(noRead, at, { workload: DEFAULT_WORKLOAD, chosen: resolveChosen(frame(noRead), {}).chosen, basis: DEFAULT_BASIS, through: null, at });
    expect(opened.strategies.filter((strategy) => strategy.state === "known").map((strategy) => [strategy.id, strategy.counts?.hits])).toEqual([["none", 0], ["cache:5m", 0]]);
    expect(pricesCacheStrategy(noRead, at)).toBe(false);
    // An entry with 0 < cache_write < input (storage surcharge excluding base input) is withheld, so it is NOT linked.
    const carbon = fixture("openrouter/google/gemini-4-carbon");
    const zero = evaluate(carbon.data, carbon.at, { workload: DEFAULT_WORKLOAD, chosen: resolveChosen(frame(carbon.data), {}).chosen, basis: DEFAULT_BASIS, through: null, at: carbon.at });
    expect(zero.best).toEqual(["none"]);
    expect(zero.strategies.find((strategy) => strategy.id === "cache:5m")).toMatchObject({ state: "unknown", total: null });
    expect(pricesCacheStrategy(carbon.data, carbon.at)).toBe(false);
    // A lifetime of 0 s with valid cache_write >= input has no hit at any gap and is priced whole without a read price.
    const validZero = structuredClone(data);
    validZero.cache.profiles["5m"]!.rely_on_s = 0;
    validZero.cache.profiles["1h"]!.rely_on_s = 0;
    const zeroOk = evaluate(validZero, at, { workload: DEFAULT_WORKLOAD, chosen: resolveChosen(frame(validZero), {}).chosen, basis: DEFAULT_BASIS, through: null, at });
    expect(zeroOk.strategies.filter((strategy) => strategy.id !== "none" && strategy.state === "known").map((strategy) => [strategy.id, strategy.lifetime?.seconds, strategy.counts?.hits])).toEqual([["cache:5m", 0, 0], ["cache:1h", 0, 0]]);
    expect(pricesCacheStrategy(validZero, at)).toBe(true);
  });

  it("asks the search twice, the words and the first word as a provider, and lists the nearest match first", () => {
    expect(searchWords("  OpenAI/GPT-6.2-Sol  x ")).toEqual(["openai", "gpt-6.2-sol", "x"]);
    expect(searchPaths("")).toEqual([]);
    expect(searchPaths("//")).toEqual([]);
    expect(searchPaths(" / / ")).toEqual([]);
    expect(searchPaths("openai gpt-6.2-sol")).toEqual([`/api/v2/entries?limit=${SEARCH_LIMIT}&q=openai%20gpt-6.2-sol`, `/api/v2/entries?limit=${SEARCH_LIMIT}&provider=openai&q=gpt-6.2-sol`]);
    // The id typed whole asks the same: a `/` parts words as a space does.
    expect(searchPaths("openai/gpt-6.2-sol")).toEqual(searchPaths("openai gpt-6.2-sol"));
    expect(searchPaths("OpenRouter/google/gemini-3.8-flash")[1]).toBe(`/api/v2/entries?limit=${SEARCH_LIMIT}&provider=openrouter&q=google%20gemini-3.8-flash`);
    // Single model words send one request instead of firing a wasted ?provider= lookup.
    for (const word of ["claude", "opus", "sonnet", "gpt-6"]) {
      expect(searchPaths(word), word).toEqual([`/api/v2/entries?limit=${SEARCH_LIMIT}&q=${encodeURIComponent(word)}`]);
    }
    // Crowded single-word providers still issue the parallel provider request.
    expect(searchPaths("openai")).toEqual([`/api/v2/entries?limit=${SEARCH_LIMIT}&q=openai`, `/api/v2/entries?limit=${SEARCH_LIMIT}&provider=openai`]);
    // A first word that can be no provider id is asked as words only, and what is typed is encoded.
    expect(searchPaths("gpt&x=1 <b>")).toEqual([`/api/v2/entries?limit=${SEARCH_LIMIT}&q=gpt%26x%3D1%20%3Cb%3E`]);
    expect(SEARCH_LIMIT).toBeLessThanOrEqual(200);

    const row = (id: string, canonical: string | null = null) => ({ provider: id.slice(0, id.indexOf("/")), model: id.slice(id.indexOf("/") + 1), canonical_id: canonical });
    const words = [row("aihubmix/gpt-6.2-sol", "openai/gpt-6.2-sol"), row("openai-codex/gpt-6.2-sol", "openai/gpt-6.2-sol"), row("openrouter/openai/gpt-6.2-sol", "openai/gpt-6.2-sol")];
    const own = [row("openai/gpt-6.2-sol", "openai/gpt-6.2-sol"), row("openai/gpt-6.2-sol-healthcare", "openai/gpt-6.2-sol-healthcare")];
    const ids = (rows: readonly { provider: string; model: string }[]) => rows.map((r) => `${r.provider}/${r.model}`);
    for (const typed of ["openai gpt-6.2-sol", "openai/gpt-6.2-sol", "OpenAI  GPT-6.2-sol"]) {
      expect(ids(rankMatches(typed, [words, own]))).toEqual(["openai/gpt-6.2-sol", "openai/gpt-6.2-sol-healthcare", "openai-codex/gpt-6.2-sol", "aihubmix/gpt-6.2-sol", "openrouter/openai/gpt-6.2-sol"]);
    }
    // Each entry once, where both answers hold it; with the model alone, the model at its own maker comes first.
    expect(ids(rankMatches("gpt-6.2-sol", [[...words, own[0]!], []]))).toEqual(["openai/gpt-6.2-sol", "aihubmix/gpt-6.2-sol", "openai-codex/gpt-6.2-sol", "openrouter/openai/gpt-6.2-sol"]);
    expect(ids(rankMatches("openai gpt-6.2-sol", [[...words, ...own], own]))).toHaveLength(5);
    expect(rankMatches("", [[], []])).toEqual([]);
    // An answer the model cannot read is no reason for a build to fail: no link.
    expect(pricesCacheStrategy({} as EntryJSON, "2026-12-07T00:00:00Z")).toBe(false);
  });

  it("handles slash-only search input as empty and tolerates single-request failures via Promise.allSettled", async () => {
    const sample = (provider: string, model: string): SummaryJSON => ({
      provider,
      model,
      name: `${provider} ${model}`,
      canonical_id: `openai/${model}`,
      type: "chat",
      release_date: "2026-12-01",
      access: "api",
      family: "gpt",
      status: null,
      origin: "upstream",
      limits: { context: 1_050_000, input_cap: 922_000, input_window: 922_000, max_output: 128_000 },
      cache: "yes",
      recommended_api: "responses",
      price: { input: 2, output: 10, basis: "per_use", conditional: false },
      evaluation_count: 0,
      verified: null,
      changed: { "models.dev": "2026-12-01", "providers.dev": null, "pi.dev": null },
      source_conflicts: [],
      client_drift: [],
    });

    type Listener = (event: unknown) => void;
    const makeEl = () => {
      const listeners = new Map<string, Listener[]>();
      const node = {
        value: "",
        innerHTML: "",
        textContent: "",
        hidden: false,
        dataset: {} as Record<string, string>,
        parentElement: { hidden: false },
        addEventListener: (type: string, fn: Listener) => {
          listeners.set(type, [...(listeners.get(type) ?? []), fn]);
        },
        dispatch: (type: string, event: unknown = {}) => {
          for (const fn of listeners.get(type) ?? []) fn(event);
        },
        setAttribute: (_k: string, _v: string): void => undefined,
        querySelectorAll: () => [],
        focus: () => undefined,
        closest: () => makeEl(),
        contains: () => false,
      };
      return node;
    };

    const byIdMap = new Map<string, ReturnType<typeof makeEl>>();
    const byId = (id: string) => byIdMap.get(id) ?? byIdMap.set(id, makeEl()).get(id)!;
    const fields = new Map<string, ReturnType<typeof makeEl>>();
    const namedItem = (name: string) => {
      let f = fields.get(name);
      if (!f) {
        f = makeEl();
        if (name.endsWith("-unit")) f.value = "1";
        fields.set(name, f);
      }
      return f;
    };
    const form = Object.assign(byId("calculator"), { elements: { namedItem } });
    byIdMap.set("calculator", form);

    const fetched: string[] = [];
    let responder: (path: string) => Promise<Response> = async () => new Response(null, { status: 500 });
    const keyListeners = new Map<string, Listener[]>();
    const docListeners = new Map<string, Listener[]>();
    const fieldset = {
      addEventListener: (type: string, fn: Listener) => {
        keyListeners.set(type, [...(keyListeners.get(type) ?? []), fn]);
      },
    };
    byId("calc-q").closest = () => fieldset as unknown as ReturnType<typeof makeEl>;
    const attrs = new Map<string, string>();
    const burstField = namedItem("burst");
    burstField.setAttribute = (k: string, v: string) => { attrs.set(k, v); };

    vi.useFakeTimers();
    vi.stubGlobal("document", {
      getElementById: byId,
      addEventListener: (type: string, fn: Listener) => {
        docListeners.set(type, [...(docListeners.get(type) ?? []), fn]);
      },
    });
    vi.stubGlobal("location", { search: "", pathname: "/calculator/", origin: "https://providers.dev" });
    vi.stubGlobal("history", { replaceState: () => undefined });
    vi.stubGlobal("fetch", (path: string) => {
      fetched.push(path);
      return responder(path);
    });
    vi.resetModules();
    try {
      await import("../src/client/calculator.ts");
      const q = byId("calc-q");
      const count = byId("calc-count");
      const matches = byId("calc-matches");

      const typeAndFlush = async (value: string) => {
        q.value = value;
        q.dispatch("input");
        await vi.advanceTimersByTimeAsync(360);
      };

      // Slash-only and 1-char-plus-slash inputs clear the list without issuing requests.
      matches.innerHTML = "<ul><li>stale</li></ul>";
      count.textContent = "1 match";
      await typeAndFlush("//");
      expect(fetched).toEqual([]);
      expect(matches.innerHTML).toBe("");
      expect(count.textContent).toBe("");

      await typeAndFlush(" / / ");
      expect(fetched).toEqual([]);
      expect(count.textContent).toBe("");

      await typeAndFlush("a/");
      await typeAndFlush("/a");
      expect(fetched).toEqual([]);

      // Debounce is 350 ms: nothing fires at 200 ms.
      q.value = "claude";
      q.dispatch("input");
      await vi.advanceTimersByTimeAsync(200);
      expect(fetched).toEqual([]);
      responder = async () => new Response(JSON.stringify({ data: [sample("anthropic", "claude-opus-5-5")], total: 1 }), { status: 200 });
      await vi.advanceTimersByTimeAsync(160);
      expect(fetched).toEqual([`/api/v2/entries?limit=${SEARCH_LIMIT}&q=claude`]);
      // Normalized cache key deduplicates spacing/casing variants.
      fetched.length = 0;
      await typeAndFlush("  CLAUDE  ");
      expect(fetched).toEqual([]);

      // Partial failure: provider query fails (503), words query succeeds -> renders words results, does not poison cache.
      const reseller = sample("openrouter", "openai/gpt-6.2-sol");
      const own = sample("openai", "gpt-6.2-sol");
      responder = async (path) =>
        path.includes("provider=openai")
          ? new Response(null, { status: 503 })
          : new Response(JSON.stringify({ data: [reseller], total: 12 }), { status: 200 });
      await typeAndFlush("openai gpt-6.2-sol");
      expect(fetched).toHaveLength(2);
      expect(matches.innerHTML).toContain("openrouter/openai/gpt-6.2-sol");
      expect(count.textContent).not.toContain("could not be loaded");

      // Re-querying after partial failure retries because incomplete results are not cached.
      fetched.length = 0;
      responder = async (path) =>
        path.includes("provider=openai")
          ? new Response(JSON.stringify({ data: [own], total: 1 }), { status: 200 })
          : Promise.reject(new Error("network blip"));
      await typeAndFlush("openai gpt-6.2-sol");
      expect(fetched).toHaveLength(2);
      expect(matches.innerHTML).toContain("openai/gpt-6.2-sol");
      expect(count.textContent).not.toContain("could not be loaded");

      // Total failure: every issued request fails -> displays the error line.
      responder = async () => new Response(null, { status: 503 });
      await typeAndFlush("anthropic opus");
      expect(matches.innerHTML).toBe("");
      expect(count.textContent).toBe("The search could not be loaded.");
      // Selecting via Enter cancels pending debounce timer so no stale search request fires after choose().
      fetched.length = 0;
      responder = async () => new Response(JSON.stringify({ meta: { contract_version: 2, generated_at: "2026-12-08T00:00:00Z" }, data: fixture("openai/gpt-6.2-sol").data }), { status: 200 });
      q.value = "openai/gpt-6.2-sol";
      q.dispatch("input");
      for (const fn of keyListeners.get("keydown") ?? []) fn({ key: "Enter", target: q, preventDefault: () => undefined });
      await vi.advanceTimersByTimeAsync(400);
      expect(fetched).toEqual(["/api/v2/entries/openai/gpt-6.2-sol"]);

      // Invalid #calc-burst clears on switching to "even" and on #calc-reset.
      namedItem("pattern").value = "bursts";
      burstField.value = "999";
      form.dispatch("input", { target: burstField });
      expect(attrs.get("aria-invalid")).toBe("true");
      expect(byId("calc-burst-error").hidden).toBe(false);
      namedItem("pattern").value = "even";
      form.dispatch("input", { target: namedItem("pattern") });
      expect(burstField.value).toBe("1");
      expect(attrs.get("aria-invalid")).toBe("false");
      expect(byId("calc-burst-error").hidden).toBe(true);

      namedItem("pattern").value = "bursts";
      burstField.value = "999";
      form.dispatch("input", { target: burstField });
      expect(attrs.get("aria-invalid")).toBe("true");
      const resetBtn = { id: "calc-reset", dataset: {} };
      for (const fn of docListeners.get("click") ?? []) fn({ target: { closest: () => resetBtn } });
      expect(burstField.value).toBe("1");
      expect(attrs.get("aria-invalid")).toBe("false");
      expect(byId("calc-burst-error").hidden).toBe(true);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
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
    const meta = JSON.parse(readFileSync(join(published, "meta.json"), "utf8")) as { dataset_version: string; generated_at: string };
    const at = meta.generated_at;
    const generation = v2Generation(meta);
    const packs = new Map<number, Uint8Array>();
    const readEntryTwin = (address: string, file: string): string => {
      if (!isPacked(address)) return readFileSync(file, "utf8");
      const n = packOf(address);
      let bytes = packs.get(n);
      if (!bytes) {
        bytes = readFileSync(join(built, packPath(generation, n)));
        packs.set(n, bytes);
      }
      const found = readTwin(bytes, address);
      if (!found) throw new Error(`Missing packed twin ${address} in pack ${n}.`);
      return Buffer.from(found.markdown).toString("utf8");
    };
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
      const href = entryHref(ref);
      const file = join(built, `${href.slice(1)}.html`);
      if (!existsSync(file)) continue;
      const html = readFileSync(file, "utf8"), link = `<p class="hint"><a href="${calculatorHref(ref)}">Estimate cache cost</a></p>`;
      const has = html.includes(link);
      if (has !== want.has(ref) || html.split("/calculator/?entry=").length !== (has ? 2 : 1)) differing.push(ref);
      // The twin has the same link, as markdown.
      if (has && !readEntryTwin(`${href}.md`, file.replace(/\.html$/, ".md")).includes(`[Estimate cache cost](https://providers.dev${calculatorHref(ref)})`)) differing.push(`${ref} (twin)`);
    }
    expect(differing).toEqual([]);
    // Some hundreds of the catalog, never all of it and never none: the count is the data's, not a list in the code.
    expect(want.size).toBeGreaterThan(50);
    expect(want.size).toBeLessThan(all.length / 4);
    for (const ref of ["anthropic/claude-opus-5-5", "openai/gpt-6.2-sol"]) expect([ref, want.has(ref)]).toEqual([ref, true]);
  });

  it.skipIf(!ready)("finds every entry of the publication by its id typed with a space or with a slash, as the first match", { timeout: 300_000 }, async () => {
    const deps = depsFrom(join(ROOT, "data", "published"));
    const at = (JSON.parse(readFileSync(join(published, "meta.json"), "utf8")) as { generated_at: string }).generated_at;
    const { entries } = JSON.parse(readFileSync(join(published, "index.json"), "utf8")) as { entries: SummaryJSON[] };
    /** The search as the page's script runs it: the requests of searchPaths, answered by the API's own code, in rankMatches' order. */
    const search = async (typed: string): Promise<{ ids: string[]; total: number }> => {
      const pages = await Promise.all(searchPaths(typed).map(async (path) => {
        const response = await askApi(path, deps);
        expect([path, response.status]).toEqual([path, 200]);
        return await response.json() as { data: SummaryJSON[]; total: number };
      }));
      return { ids: rankMatches(typed, pages.map((page) => page.data)).slice(0, SEARCH_LIMIT).map((row) => `${row.provider}/${row.model}`), total: pages[0]!.total };
    };
    const missed: string[] = [];
    for (const entry of entries) {
      const id = `${entry.provider}/${entry.model}`;
      for (const typed of [id, `${entry.provider} ${entry.model}`]) if ((await search(typed)).ids[0] !== id) missed.push(typed);
    }
    expect(entries.length).toBeGreaterThan(1000);
    expect(missed).toEqual([]);

    // The case that could not be chosen: the words match every reseller of the model, and the first page of the
    // API's own order, the one page the script asked for before, ends before the provider named.
    const words = await (await askApi("/api/v2/entries?q=openai%20gpt-6.2-sol&limit=20", deps)).json() as { data: SummaryJSON[]; total: number };
    expect(words.total).toBeGreaterThan(20);
    expect(words.data.map((row) => `${row.provider}/${row.model}`)).not.toContain("openai/gpt-6.2-sol");
    const found = await search("openai gpt-6.2-sol");
    expect(found.ids[0]).toBe("openai/gpt-6.2-sol");
    expect(found.total).toBe(words.total);
    // Every entry of the two providers whose page links to the calculator, the nine that were out of reach among them.
    const linked = (provider: string): string[] => entries.filter((entry) => entry.provider === provider).map((entry) => `${entry.provider}/${entry.model}`).filter((id) => {
      const shards = readdirSync(join(published, "entries", provider)).map((shard) => JSON.parse(readFileSync(join(published, "entries", provider, shard), "utf8")) as Record<string, EntryJSON>);
      const full = shards.flatMap((shard) => Object.values(shard)).find((entry) => `${entry.provider}/${entry.model}` === id);
      return full !== undefined && pricesCacheStrategy(full, at);
    });
    const openai = linked("openai"), moonshot = linked("moonshotai");
    expect(openai).toEqual(expect.arrayContaining(["openai/gpt-6.2-astra", "openai/gpt-6.2-sol"]));
    expect(openai.length).toBeGreaterThanOrEqual(7);
    expect(moonshot.length).toBeGreaterThanOrEqual(2);
    for (const id of [...openai, ...moonshot]) {
      // The provider alone lists its own entries first, the model alone has the entry in the list.
      const provider = id.slice(0, id.indexOf("/"));
      expect((await search(provider)).ids.slice(0, 5).every((found) => found.startsWith(`${provider}/`))).toBe(true);
      expect([id, (await search(id.replace("/", " "))).ids[0]]).toEqual([id, id]);
    }
  });
});
