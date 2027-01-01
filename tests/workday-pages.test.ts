// The pages of the working-day benchmark: its own page (src/core/workday-page.ts), all runs, a run's page and the
// methodology (src/core/workday-view.ts), built as `npm run build` builds them and served as Cloudflare serves them
// (tests/edge.ts). What the benchmark's own page says of a day has its tests in tests/workday-day.test.ts. On run 1 as
// groundtruth published it (tests/fixtures/workday.json), and on a publication without a benchmark file, which is
// what the site has until groundtruth's main holds one. A page prints the API's fields: each figure looked for here is
// read from the API's answer, never worked out by the test. The pages are built always; the sitemaps and llms.txt name
// them only once the benchmark is listed (WORKDAY_LISTED of src/core/crawl.ts); until then each page and each twin
// says noindex. Both states are built here.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { markdownHref } from "../src/core/agents.ts";
import { BENCHMARKS_SITEMAP, FIXED_PAGES, listedFixedPages, sitemapFiles, WORKDAY_LISTED } from "../src/core/crawl.ts";
import { escapeHtml, withCode } from "../src/core/format.ts";
import { htmlToMarkdown } from "../src/core/markdown.ts";
import { FILES_FIRST } from "../src/core/served-pages.ts";
import { WORKDAY, WORKDAY_METHOD, WORKDAY_RUNS, workdayRunHref, workdayRunHtml } from "../src/core/workday-view.ts";
import { setupName, type WorkdayBenchmark, type WorkdayRun, type WorkdayScenario } from "../src/core/workday.ts";
import { edge } from "./edge.ts";
import { buildSite, fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";
import { difference, htmlText, markdownText } from "./page-text.ts";

const SITE = "https://providers.dev";
const RUN = "2026-12-01-openai-api-gpt-6.2-astra";
type Ask = (path: string) => Promise<Response>;

/**
 * A site of the fixture catalog, with run 1 as data/sources/workday.json or without a benchmark file, built at `now`.
 * `listed` says whether the benchmark is listed in the sitemaps and llms.txt; left out, the site's own switch decides.
 */
async function site(withRun: boolean, now = "2026-12-02T12:00:00Z", listed?: boolean): Promise<{ root: string; ask: Ask }> {
  const dataDir = tempDataDir();
  await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
  writeAuthored(dataDir);
  mkdirSync(join(dataDir, "sources"), { recursive: true });
  if (withRun) copyFileSync(join(ROOT, "tests", "fixtures", "workday.json"), join(dataDir, "sources", "workday.json"));
  expect(publish({ dataDir, rootDir: ROOT, now: () => new Date(now), v3: true }).errors).toEqual([]);
  const root = tempDataDir();
  // The methodology's document as the template build leaves it: text, and the three slots the page fills from the API.
  mkdirSync(join(root, "reference-content", "docs"), { recursive: true });
  writeFileSync(join(root, "reference-content", "docs", "working-day.json"), JSON.stringify({
    title: "The working-day benchmark: methodology", description: "How the working-day benchmark is run and scored.", lead: "How a day is run.", toc: [{ id: "margin", label: "Noise and the margin" }],
    body_html: '<div class="prose"><h2 id="margin">Noise and the margin</h2><p>Text.</p></div><div data-workday="margin"></div><div data-workday="standing"></div><div class="prose"><h2 id="scenarios">The scenarios</h2></div><div data-workday="scenarios"></div>',
  }));
  await buildSite(join(dataDir, "published"), root, { now: () => new Date(now), ...(listed === undefined ? {} : { workdayListed: listed }) });
  const served = edge(root);
  return { root, ask: (path) => served.fetch(new Request(path.startsWith("http") ? path : `${SITE}${path}`)) };
}

async function compare(ask: Ask, path: string): Promise<string | null> {
  const [page, markdown] = [await ask(path), await ask(markdownHref(path))];
  if (page.status !== 200 || markdown.status !== 200) return `${path}: ${page.status}, markdown ${markdown.status}`;
  if (markdown.headers.get("Link") !== `<${SITE}${path}>; rel="canonical"`) return `${path}: the twin's Link is ${markdown.headers.get("Link")}`;
  const found = difference(htmlText(await page.text()), markdownText(await markdown.text()));
  return found && `${path}: ${found}`;
}
const data = async <T>(ask: Ask, path: string): Promise<T> => (await (await ask(path)).json()) as T;
/** Dollars as the pages write a day's total. */
const dollars = (value: number): string => `$${value.toFixed(2)}`;
const main = (html: string): string => html.slice(html.indexOf("<main"), html.lastIndexOf("</main>"));

describe("the working-day benchmark's pages, on run 1", () => {
  let ask: Ask;
  let root: string;
  let benchmark: WorkdayBenchmark;
  let run: WorkdayRun;
  let scenario: WorkdayScenario;
  const PAGES = [WORKDAY, WORKDAY_RUNS, workdayRunHref(RUN), WORKDAY_METHOD];
  beforeAll(async () => {
    // As the site builds it: the switch as it stands.
    ({ ask, root } = await site(true));
    benchmark = await data<WorkdayBenchmark>(ask, "/data/benchmarks/working-day.json");
    run = await data<WorkdayRun>(ask, `/data/benchmarks/working-day/runs/${RUN}.json`);
    scenario = await data<WorkdayScenario>(ask, "/data/benchmarks/working-day/scenarios/1.0.json");
  }, 120_000);

  it("builds the benchmark's page, all runs, the run and the methodology as files Cloudflare serves without the Worker, each with a markdown twin that says what the page says", async () => {
    expect(FILES_FIRST).toContain("/benchmarks/*");
    expect(FIXED_PAGES).toEqual(expect.arrayContaining([WORKDAY, WORKDAY_RUNS, WORKDAY_METHOD]));
    for (const path of PAGES) {
      const response = await ask(path);
      expect([path, response.status, response.headers.get("Content-Type")]).toEqual([path, 200, "text/html; charset=utf-8"]);
      const html = await response.text();
      expect(html, path).toBe(readFileSync(join(root, `${path.slice(1)}index.html`), "utf8"));
      expect(html, path).toContain(`<link rel="canonical" href="${SITE}${path}">`);
      expect(await compare(ask, path), path).toBeNull();
    }
    const titles = await Promise.all(PAGES.map(async (path) => /<title>([^<]*)<\/title>/.exec(await (await ask(path)).text())?.[1]));
    expect(new Set(titles).size).toBe(PAGES.length);
    // Retired v1 benchmark and docs endpoints answer 410 Gone; the methodology has no page under /docs/.
    expect((await ask("/api/v1/docs/working-day")).status).toBe(410);
    expect((await ask("/api/v1/benchmarks/working-day")).status).toBe(410);
    expect((await ask("/docs/working-day/")).status).toBe(404);
    // A run the data does not hold has no page.
    expect((await ask(workdayRunHref("2026-01-01-nobody-api-nothing"))).status).toBe(404);
  });

  it("gives each page a description of its own, and says the same in its structured data, with the trail the page shows", async () => {
    const above: Readonly<Record<string, string[]>> = { [WORKDAY_RUNS]: [WORKDAY], [workdayRunHref(RUN)]: [WORKDAY, WORKDAY_RUNS] };
    const descriptions = new Set<string>();
    for (const path of PAGES) {
      const html = await (await ask(path)).text();
      const { "@graph": graph } = JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)![1]!) as { "@graph": { "@id": string; "@type": string; name: string; description: string; itemListElement: { item: string }[] }[] };
      const page = graph.find((node) => node["@id"] === `${SITE}${path}`)!;
      expect(html, path).toContain(`<title>${escapeHtml(page.name)}</title><meta name="description" content="${escapeHtml(page.description)}">`);
      expect(page.description, path).not.toMatch(/undefined|null|NaN/);
      expect(page.description.length, path).toBeLessThanOrEqual(400);
      descriptions.add(page.description);
      const steps = above[path] ?? [];
      const trail = graph.find((node) => node["@type"] === "BreadcrumbList")?.itemListElement ?? [];
      expect(trail.map((step) => step.item), path).toEqual(steps.length ? [...steps, path].map((step) => `${SITE}${step}`) : []);
      const shown = /<p class="crumbs">([\s\S]*?)<\/p>/.exec(html)![1];
      for (const step of steps) expect(shown, path).toContain(`<a href="${step}">`);
    }
    expect(descriptions.size).toBe(PAGES.length);
    // The benchmark's page names its newest run: the day, the model and each setup's cost.
    for (const arm of run.arms) if (arm.totals) expect([...descriptions][0]).toContain(`${setupName(arm.label)} ${dollars(arm.totals.usd)}`);
  });

  it("keeps the top navigation bar free of /benchmarks/ and links the benchmark from the home page and footer when listed", async () => {
    for (const path of ["/", "/providers/", "/docs/methodology/", ...PAGES]) {
      const html = await (await ask(path)).text();
      const nav = /<nav>([\s\S]*?)<\/nav>/.exec(html)![1]!;
      expect(nav, path).not.toContain("/benchmarks/");
    }
    const home = await (await ask("/")).text();
    expect(home.includes(`<a href="${WORKDAY}">Working-day benchmark</a>`)).toBe(WORKDAY_LISTED);
    const layout = readFileSync(join(ROOT, "src", "layouts", "Base.astro"), "utf8");
    expect(layout).toContain(`<li><a href="${WORKDAY}">Working-day benchmark</a></li>`);
  });

  it("shows the newest run that counts and links to the run, archive, methodology and article", async () => {
    const html = main(await (await ask(WORKDAY)).text());
    for (const arm of run.arms.filter((arm) => arm.totals !== null)) {
      expect(html, arm.id).toContain(escapeHtml(setupName(arm.label)));
      expect(html, arm.id).toContain(dollars(arm.totals!.usd));
    }
    for (const href of [workdayRunHref(RUN), WORKDAY_RUNS, WORKDAY_METHOD]) expect(html, href).toContain(`href="${href}"`);
    expect(html.slice(html.indexOf('id="more"'))).toContain('href="/articles/a-working-day-with-a-prompt-cache/"');
  });

  it("prints on the page of all runs each row of the API's index: every arm's total, its difference and verdict, its cold breaks and recall, and every run", async () => {
    const html = main(await (await ask(WORKDAY_RUNS)).text());
    expect(html).toContain(`<p class="crumbs"><a href="${WORKDAY}">The working-day benchmark</a> / All runs</p>`);
    expect(benchmark.index.length).toBe(1);
    for (const row of benchmark.index) {
      expect(html).toContain(`href="${workdayRunHref(row.run)}"`);
      for (const arm of row.arms) {
        expect(html, arm.id).toContain(escapeHtml(setupName(arm.label)));
        if (arm.usd !== null) expect(html, arm.id).toContain(dollars(arm.usd));
        if (arm.pct !== null) expect(html, arm.id).toContain(`${Math.abs(arm.pct)}%`);
        if (arm.recall_right !== null) expect(html, arm.id).toContain(`${arm.recall_right} of ${arm.recall_asked}`);
      }
      expect(html).toContain(row.through_provimux_holds ? "<strong>holds</strong>" : "<strong>does not hold</strong>");
    }
    for (const words of ["Every run", "Scenario 1.x", "Runs are compared only inside one scenario version", "Did not run", "9 caveats"]) expect(html, words).toContain(words);
    // The verdict is the API's word, never worked out from the totals.
    expect(html.match(/wd-verdict wd-less/g)?.length).toBe(benchmark.index[0]!.arms.filter((arm) => arm.verdict === "less").length);
    expect(html).not.toContain("wd-verdict wd-more");
  });

  it("says beside each count of cold breaks what it counts, where the benchmark's page has another number for the same setup", async () => {
    const plain = run.arms.find((arm) => arm.id === "A")!;
    // Default Pi came back cold from two breaks of the main session and from one of the second.
    expect(plain.misses.map((miss) => miss.session).sort()).toEqual(["main", "main", "side"]);
    expect(main(await (await ask(WORKDAY)).text())).toContain("after 2 of the 43 pauses");
    const list = main(await (await ask(WORKDAY_RUNS)).text());
    expect(list).toContain('<td class="num" data-label="Cold after a break"><span class="wd-cold">3</span></td>');
    expect(list).toContain(`"Cold after a break" counts how often a setup's cache was gone after one of the day's named breaks, like lunch, in both sessions: the main one and the short second one. <a href="${WORKDAY}">The benchmark's page</a> counts every pause, but of the main session only, so its numbers can differ.`);
    const page = main(await (await ask(workdayRunHref(RUN))).text());
    expect(page).toContain('<span class="wd-cold">3 breaks came back cold</span>');
    expect(page).toContain("The breaks counted are the named ones, like lunch, in both sessions.");
  });

  it("prints on a run's page its totals, the day, the breaks, the misses, recall with every answer, the three Provimux checks, what did not run, the caveats, the prices and the raw data", async () => {
    const html = main(await (await ask(workdayRunHref(RUN))).text());
    for (const id of ["totals", "timeline", "breaks", "misses", "idle", "recall", "provimux", "not-run", "caveats", "setups", "prices", "raw"]) expect(html, id).toContain(`<h2 id="${id}">`);
    expect(html).toContain(`<p class="crumbs"><a href="${WORKDAY}">The working-day benchmark</a> / <a href="${WORKDAY_RUNS}">All runs</a> / Run</p>`);
    for (const arm of run.arms) {
      expect(html, arm.id).toContain(escapeHtml(setupName(arm.label)));
      if (arm.totals) expect(html, arm.id).toContain(dollars(arm.totals.usd));
      // Every answer, whole, with its score.
      for (const answer of arm.recall?.answers ?? []) if (answer.answer !== null) expect(html, `${arm.id} ${answer.step}`).toContain(escapeHtml(answer.answer));
    }
    for (const item of scenario.breaks) expect(html, item.id).toContain(escapeHtml(item.label));
    for (const point of scenario.points) expect(html, point.id).toContain(escapeHtml(point.label));
    for (const caveat of run.caveats) expect(html, caveat.id).toContain(withCode(caveat.text));
    for (const item of run.not_run) for (const words of [item.what, item.evidence ?? ""]) expect(html).toContain(escapeHtml(words));
    // The day as a chart, drawn twice (a wide and a narrow one), out of the markdown and of a screen reader's way: the table under it has its numbers.
    expect(html.match(/<svg class="wd-chart [^"]*"[^>]*aria-hidden="true"/g)?.length).toBe(2);
    expect(html.match(/<path class="wd-line /g)?.length).toBe(2 * run.arms.filter((arm) => arm.totals !== null).length);
    // One mark per break an arm came back cold from, on each chart.
    const cold = run.arms.flatMap((arm) => arm.breaks.filter((item) => item.first_request === "miss")).length;
    expect(html.match(/<circle class="wd-cold-dot"/g)?.length).toBe(2 * cold);
    expect(html.match(/<span class="wd-outcome wd-miss">Cold<\/span>/g)?.length).toBe(cold);
    // Through Provimux: the API's word and its three checks.
    expect(run.through_provimux).not.toBeNull();
    expect(html).toContain(`<p class="wd-word">${run.through_provimux!.holds ? "Holds" : "Does not hold"}</p>`);
    expect(html.match(/<li class="wd-fail">/g)?.length).toBe([run.through_provimux!.within_margin, run.through_provimux!.colder_breaks.length === 0, run.through_provimux!.unexplained_misses === 0].filter((passes) => !passes).length);
    // Every miss and every keep-warm request or compaction is a row.
    expect(html.match(/Explained: idle longer than the lifetime|<strong class="wd-cold">Unexplained<\/strong>/g)?.length).toBe(run.arms.reduce((sum, arm) => sum + arm.misses.length, 0));
    expect(html).toContain(`Each of the ${run.arms.reduce((sum, arm) => sum + arm.events.length, 0)}, in the order they were sent`);
    // The raw data: the run's folder in groundtruth, and the API's own records.
    expect(html).toContain(`href="${run.raw.url}"`);
    expect(html).toContain(`href="/data/benchmarks/working-day/runs/${RUN}.json"`);
    expect(html).toContain('href="/data/benchmarks/working-day/scenarios/1.0.json"');
    expect(html).toContain(run.scenario.sha256);
    for (const entry of run.prices.entries) expect(html, entry.ref).toContain(entry.ref);
  });

  it("draws the summary and refreshes over lunch, then the first reply, on both charts", async () => {
    const html = main(await (await ask(workdayRunHref(RUN))).text());
    const charts = [...html.matchAll(/<svg class="wd-chart [^"]*"[\s\S]*?<\/svg>/g)];
    expect(charts).toHaveLength(2);
    for (const [chart] of charts) {
      const lines = [...chart.matchAll(/<path class="wd-line [^"]*" d="([^"]+)"/g)];
      for (const id of ["A", "N", "K"]) {
        const index = run.arms.findIndex((arm) => arm.id === id);
        const arm = run.arms[index]!;
        const steps = arm.steps.filter((step) => step.sent !== null);
        const back = steps.findIndex((step) => step.step === "b4-01");
        // Each message has two vertices after the origin, at send and at the end of the reply.
        const vertices = lines[index]![1]!.split(" L");
        const y = (vertex: number) => Number(vertices[vertex]!.split(" ")[1]);
        const before = 2 * back;
        const point = arm.points.find((point) => point.point === "end-work-3")!;
        const scale = (y(0) - y(vertices.length - 1)) / arm.totals!.usd;
        expect(Math.abs(y(before) - (y(0) - point.usd! * scale)), id).toBeLessThan(0.11);
        if (id === "A") {
          expect(y(before)).toBe(y(before + 1));
          const [x, cost] = vertices[before + 1]!.split(" ");
          expect(chart).toContain(`class="wd-cold-dot" cx="${x}" cy="${cost}"`);
        } else {
          expect(y(before)).toBeGreaterThan(y(before + 1));
        }
        expect(y(before + 1)).toBeGreaterThan(y(before + 2));
      }
    }
  });

  it.each([
    { what: "less than direct", usd: -3.62, pct: -18.11, margin_pct: 10, passes: true, difference: "−$3.62, −18.11%" },
    { what: "exactly the margin above direct", usd: 2, pct: 10, margin_pct: 10, passes: true, difference: "+$2.00, +10%" },
    { what: "just over the margin", usd: 2.01, pct: 10.01, margin_pct: 10, passes: false, difference: "+$2.01, +10.01%" },
    { what: "over the margin", usd: 2.4, pct: 12, margin_pct: 10, passes: false, difference: "+$2.40, +12%" },
    { what: "under a wider margin", usd: 2.4, pct: 12, margin_pct: 15, passes: true, difference: "+$2.40, +12%" },
  ])("says what the Provimux total must meet, with the run's own margin: $what ($pct%, margin $margin_pct%)", ({ usd, pct, margin_pct, passes, difference }) => {
    const check = { ...run.through_provimux!, usd, pct, within_margin: passes };
    const html = workdayRunHtml({ ...run, through_provimux: check, noise: { ...run.noise, margin_pct } }, scenario, { models: new Map(), providers: new Map() });
    const item = html.match(/<li class="wd-(?:pass|fail)">.*?<\/li>/g)!.find((check) => check.includes("<strong>The total</strong>"))!;
    const words = `${difference}. Passes if the cost through Provimux is at most ${margin_pct}% above the direct cost.`;
    expect(item).toContain(`<li class="${passes ? "wd-pass" : "wd-fail"}"><span class="wd-check">${passes ? "Passes" : "Fails"}</span>`);
    expect(item).toContain(`: ${words}</p>`);
    expect(item).not.toContain("the margin");
    const markdown = htmlToMarkdown(`<ol>${item}</ol>`, { base: SITE });
    expect(markdown).toContain(`1. ${passes ? "Passes" : "Fails"}\n`);
    expect(markdown).toContain(words);
  });

  it("sets the API's margin, the standing differences and each scenario into the methodology's text", async () => {
    const html = main(await (await ask(WORKDAY_METHOD)).text());
    expect(html).toContain(`<p class="crumbs"><a href="${WORKDAY}">The working-day benchmark</a> / Methodology</p>`);
    expect(html).toContain(`<td class="num" data-label="Margin in force">${benchmark.noise[0]!.margin_pct}%</td>`);
    for (const words of ["Provisional: no calibration run yet", "No difference stands yet."]) expect(html, words).toContain(words);
    expect(html).toContain(`<h3 id="scenario-1-0">Scenario 1.0: ${escapeHtml(scenario.title)}</h3>`);
    for (const step of scenario.steps) if (step.text !== null) expect(html, step.id).toContain(escapeHtml(step.text));
    for (const question of scenario.recall.questions) expect(html, question.id).toContain(escapeHtml(question.text));
    for (const arm of scenario.arms) expect(html, arm.id).toContain(escapeHtml(arm.intent));
    // Which arms run on a subscription is the document's own text, and this site's document is a stand-in.
    expect(readFileSync(join(ROOT, "src", "pages", "reference-content", "docs", "working-day.astro"), "utf8")).toContain("Through 15 December 2026, a subscription's day ran C, K and KP; since 23 December 2026 it runs A, K and KP, so that the day has a baseline to compare with.");
  });

  it("gives the pages' files the pages' headers", () => {
    const headers = readFileSync(join(root, "_headers"), "utf8");
    expect(headers).toContain("/benchmarks/*\n  Cache-Control: ");
    expect(headers).toContain(`${WORKDAY}runs/:run/index.html.md\n  Link: <${SITE}${WORKDAY}runs/:run/>; rel="canonical"\n  Content-Type: text/markdown; charset=utf-8\n`);
    for (const twin of [WORKDAY, WORKDAY_RUNS, WORKDAY_METHOD]) expect(headers).toContain(`${twin}index.html.md\n  Link: <${SITE}${twin}>; rel="canonical"\n  Content-Type: text/markdown; charset=utf-8\n`);
  });

  it("once the benchmark is listed, names the pages in the sitemaps and in llms.txt", async () => {
    const listed = await site(true, undefined, true);
    const pages = readFileSync(join(listed.root, "sitemap-pages.xml"), "utf8");
    for (const path of [WORKDAY, WORKDAY_RUNS, WORKDAY_METHOD]) expect(pages).toContain(`<loc>${SITE}${path}</loc>`);
    expect(readFileSync(join(listed.root, BENCHMARKS_SITEMAP), "utf8")).toContain(`<loc>${SITE}${workdayRunHref(RUN)}</loc>`);
    expect(readFileSync(join(listed.root, "sitemap.xml"), "utf8")).toContain(`<loc>${SITE}/${BENCHMARKS_SITEMAP}</loc>`);
    const llms = await (await listed.ask("/llms.txt")).text();
    const section = llms.slice(llms.indexOf("## Benchmarks"), llms.indexOf("## Optional"));
    const links = [...section.matchAll(/\]\((https:\/\/[^)]+)\)/g)].map((match) => match[1]!);
    expect(links).toEqual([`${SITE}${WORKDAY}index.html.md`, `${SITE}${WORKDAY_RUNS}index.html.md`, `${SITE}${WORKDAY_METHOD}index.html.md`, `${SITE}${workdayRunHref(RUN)}index.html.md`, `${SITE}/data/benchmarks/working-day.json`]);
    for (const link of links) expect([link, (await listed.ask(link)).status]).toEqual([link, 200]);
    // And a search engine may index them: no robots meta, no X-Robots-Tag, on a page or on its twin.
    expect(readFileSync(join(listed.root, "_headers"), "utf8")).not.toContain("X-Robots-Tag");
    for (const path of PAGES) {
      const [page, twin] = [await listed.ask(path), await listed.ask(`${path}index.html.md`)];
      const html = await page.text();
      expect([path, page.status, twin.status, page.headers.get("X-Robots-Tag"), twin.headers.get("X-Robots-Tag")]).toEqual([path, 200, 200, null, null]);
      expect(html, path).not.toContain('name="robots"');
      expect(html, path).toContain(`<link rel="canonical" href="${SITE}${path}">`);
    }
  });

  it("while the benchmark is not listed, builds the same pages and names them in no sitemap and not in llms.txt", async () => {
    const unlisted = await site(true, undefined, false);
    // Nothing of the site names a page of the benchmark: no sitemap, llms.txt, the home page or a menu.
    const sitemaps = [...(readFileSync(join(unlisted.root, "sitemap.xml"), "utf8")).matchAll(/<loc>[^<]*\/(sitemap[^<]*)<\/loc>/g)].map((match) => match[1]!);
    expect(sitemaps.length).toBeGreaterThan(2);
    expect(sitemaps).not.toContain(BENCHMARKS_SITEMAP);
    expect(existsSync(join(unlisted.root, BENCHMARKS_SITEMAP))).toBe(false);
    for (const name of sitemaps) expect(readFileSync(join(unlisted.root, name), "utf8"), name).not.toContain("/benchmarks/");
    const llms = await (await unlisted.ask("/llms.txt")).text();
    expect(llms).not.toContain("benchmarks");
    expect(llms).not.toContain("## Benchmarks");
    expect(llms).toContain("## Browse");
    expect(await (await unlisted.ask("/")).text()).not.toContain("/benchmarks/");
    // The pages themselves say the same, at the same addresses, each with its twin, whatever the switch.
    const listed = await site(true, undefined, true);
    for (const path of PAGES) {
      expect(main(readFileSync(join(unlisted.root, path.slice(1), "index.html"), "utf8")), path).toBe(main(readFileSync(join(listed.root, path.slice(1), "index.html"), "utf8")));
      expect(readFileSync(join(unlisted.root, path.slice(1), "index.html.md"), "utf8"), path).toBe(readFileSync(join(listed.root, path.slice(1), "index.html.md"), "utf8"));
    }
    // And no search engine is to index them: the page's robots meta, and X-Robots-Tag on the page and on its twin.
    expect(readFileSync(join(unlisted.root, "_headers"), "utf8")).toContain("/benchmarks/*\n  Cache-Control: public, max-age=300, stale-while-revalidate=3600\n");
    expect(readFileSync(join(unlisted.root, "_headers"), "utf8").match(/X-Robots-Tag: noindex/g)?.length).toBe(1);
    for (const path of PAGES) {
      const [page, twin] = [await unlisted.ask(path), await unlisted.ask(`${path}index.html.md`)];
      const html = await page.text();
      expect([path, page.status, twin.status, page.headers.get("X-Robots-Tag"), twin.headers.get("X-Robots-Tag")]).toEqual([path, 200, 200, "noindex", "noindex"]);
      expect(html.match(/<meta name="robots" content="noindex">/g)?.length, path).toBe(1);
      // Its canonical address stays its own: the page is the same page once it is listed.
      expect(html, path).toContain(`<link rel="canonical" href="${SITE}${path}">`);
    }
    // No other page of the site is touched.
    for (const path of ["/", "/providers/", "/docs/methodology/", "/entries/provider-01/lab/model-2"]) {
      const response = await unlisted.ask(path);
      expect([path, response.status, response.headers.get("X-Robots-Tag"), (await response.text()).includes('name="robots"')]).toEqual([path, 200, null, false]);
    }
  });

  it("has one switch for both, which the build follows where no test says otherwise", () => {
    expect(listedFixedPages(true)).toEqual([...FIXED_PAGES]);
    expect(listedFixedPages(false)).toEqual(FIXED_PAGES.filter((path) => !path.startsWith(WORKDAY)));
    expect(listedFixedPages()).toEqual(listedFixedPages(WORKDAY_LISTED));
    // The site's own build (no state given) is in the state of the switch.
    expect(existsSync(join(root, BENCHMARKS_SITEMAP))).toBe(WORKDAY_LISTED);
    expect(readFileSync(join(root, "sitemap-pages.xml"), "utf8").includes(`<loc>${SITE}${WORKDAY}</loc>`)).toBe(WORKDAY_LISTED);
    expect(readFileSync(join(root, "llms.txt"), "utf8").includes("## Benchmarks")).toBe(WORKDAY_LISTED);
    expect(readFileSync(join(root, "_headers"), "utf8").includes("X-Robots-Tag: noindex")).toBe(!WORKDAY_LISTED);
    expect(readFileSync(join(root, "benchmarks", "working-day", "index.html"), "utf8").includes('<meta name="robots" content="noindex">')).toBe(!WORKDAY_LISTED);
    // The sitemaps' writer alone: the runs' sitemap and the fixed pages come and go together.
    const index = { entries: [], providers: [] } as unknown as Parameters<typeof sitemapFiles>[0];
    const on = sitemapFiles(index, SITE, new Set(), [], [workdayRunHref(RUN)], true);
    const off = sitemapFiles(index, SITE, new Set(), [], [workdayRunHref(RUN)], false);
    expect([on.has(BENCHMARKS_SITEMAP), on.get("sitemap-pages.xml")!.includes(WORKDAY)]).toEqual([true, true]);
    expect([off.has(BENCHMARKS_SITEMAP), [...off.values()].some((text) => text.includes("/benchmarks/"))]).toEqual([false, false]);
  });

  it("builds the same files from the same data at another instant", async () => {
    const later = await site(true, "2026-12-03T09:30:00Z");
    for (const path of PAGES) for (const file of ["index.html", "index.html.md"]) {
      // The dataset's version is of the publication's content, and the two publications differ only by their time.
      expect(readFileSync(join(later.root, path.slice(1), file), "utf8"), `${path}${file}`).toBe(readFileSync(join(root, path.slice(1), file), "utf8"));
    }
  });
});

describe("the working-day benchmark's pages, while no run is published", () => {
  let ask: Ask;
  let root: string;
  beforeAll(async () => {
    ({ ask, root } = await site(false));
  }, 120_000);

  it("builds the benchmark's page, all runs and the methodology, which say so, and no run's page", async () => {
    expect((await data<WorkdayBenchmark>(ask, "/data/benchmarks/working-day.json")).index).toEqual([]);
    for (const path of [WORKDAY, WORKDAY_RUNS]) {
      const html = main(await (await ask(path)).text());
      expect(html, path).toContain("<strong>No run is published yet.</strong>");
      expect(html, path).toContain(`href="${WORKDAY_METHOD}"`);
      expect(html, path).not.toContain("<table");
    }
    const method = main(await (await ask(WORKDAY_METHOD)).text());
    expect(method).toContain("No margin is published yet: no scenario has a run.");
    expect(method).toContain("No scenario is published yet.");
    for (const path of [WORKDAY, WORKDAY_RUNS, WORKDAY_METHOD]) expect(await compare(ask, path), path).toBeNull();
    expect((await ask(workdayRunHref(RUN))).status).toBe(404);
    expect(readdirSync(join(root, "benchmarks", "working-day", "runs")).sort()).toEqual(["index.html", "index.html.md"]);
  });

  it("once the benchmark is listed, keeps its three pages in the sitemap and llms.txt, and writes no sitemap of runs", async () => {
    const listed = await site(false, undefined, true);
    expect(existsSync(join(listed.root, BENCHMARKS_SITEMAP))).toBe(false);
    expect(readFileSync(join(listed.root, "sitemap.xml"), "utf8")).not.toContain(BENCHMARKS_SITEMAP);
    const pages = readFileSync(join(listed.root, "sitemap-pages.xml"), "utf8");
    const llms = await (await listed.ask("/llms.txt")).text();
    for (const path of [WORKDAY, WORKDAY_RUNS, WORKDAY_METHOD]) {
      expect(pages).toContain(`<loc>${SITE}${path}</loc>`);
      expect(llms).toContain(`(${SITE}${path}index.html.md)`);
    }
    expect(llms).not.toContain("- [Working day, ");
  });

  it("while the benchmark is not listed, names the three pages nowhere", async () => {
    const unlisted = await site(false, undefined, false);
    expect(readFileSync(join(unlisted.root, "sitemap-pages.xml"), "utf8")).not.toContain("/benchmarks/");
    expect(await (await unlisted.ask("/llms.txt")).text()).not.toContain("benchmarks");
    for (const path of [WORKDAY, WORKDAY_RUNS, WORKDAY_METHOD]) {
      const response = await unlisted.ask(path);
      expect([path, response.status, response.headers.get("X-Robots-Tag"), (await response.text()).includes('<meta name="robots" content="noindex">')]).toEqual([path, 200, "noindex", true]);
    }
    expect(existsSync(join(root, "benchmarks", "working-day", "index.html"))).toBe(true);
  });
});
