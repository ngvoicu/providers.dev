import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { DocumentationSchema, one } from "../src/core/contract.ts";
import { DOCUMENTS } from "../src/core/resources.ts";
import { ROOT } from "./helpers.ts";
import { initPagesFixture, type PagesFixture } from "./pages-fixtures.ts";

let fixture: PagesFixture;

beforeAll(async () => {
  fixture = await initPagesFixture();
});

const api = (path: string) => fixture.api(path);
const page = (path: string, read = api) => fixture.page(path, read);

describe("API response boundary", () => {
  it("says in the methodology how one value per quantity is chosen, when sources disagree, and what the context window is", () => {
    const source = readFileSync(join(ROOT, "src", "pages", "reference-content", "docs", "methodology.astro"), "utf8").replace(/\s+/g, " ");
    for (const words of [
      '{ id: "safe-values", label: "One value per quantity" }', '<h2 id="safe-values">One value per quantity</h2>', "<code>evidence.statements</code>",
      '{ id: "input-window", label: "Context window" }', '<h2 id="input-window">Context window</h2>', "In the API its name stays <code>input_window</code>",
      "the client's own system prompt and tool definitions included", "it is what the route accepts, the client's own prompt and tools included, not what is left after them",
      "<strong>Measured</strong>", "<strong>providers.dev</strong>", "<strong>models.dev</strong>", "<strong>pi.dev</strong>",
      "only requests sent straight to the provider count", "the vendor's own client counts first", "<em>For comparison</em> with what sets the value instead",
      "says first, for each retention profile whose value is measured, what that value rests on", "first, marked <em>Counts</em>", '<h3 id="pooled-lifetime">The pooled lifetime</h3>', "Where no evaluation counts, the band says why in one line", "Each opens onto its evaluations", "reported no cached token on any reply measured nothing: it is no evaluation", "Devin serves the 5-minute cache on its Claude models",
      "A price is taken whole from one source, never mixed", "Pi's 0 states nothing", "the cap is the value",
      "at or below 99 %", "at or above 101 %", "A source that states nothing does not disagree", "prices agree only when exactly equal",
      "<code>source_conflicts</code>", "<code>disagree</code>", "<code>limits.input_window</code>", "rounded down, never up",
      "One account per route.", "goes stale as all providers.dev evidence does", "A refused size is the probe's count, not the provider's.",
      "A window a route names is its total.", "become the value of an entry only where no other source states one",
    ]) expect(source, words).toContain(words);
    // The rules the safe values replaced, and pi's standings, are gone; pi does give a safe value.
    for (const gone of ["Sets the value", "Counts too", "Pi's data enters no safe value", "<em>Documentation contradicted</em>", "the lowest decides", "<strong>Pi agrees</strong>", "in two figures only", "<code>limit.context</code> and nothing else"]) expect(source, gone).not.toContain(gone);
    expect(source).not.toContain("limit-value");
  });

  it("serves the five reference documents, and only those, in the API and on the site", async () => {
    expect([...DOCUMENTS]).toEqual(["methodology", "licensing", "contributing", "support", "working-day"]);
    for (const name of DOCUMENTS) expect((await api(`/api/v1/docs/${name}`)).status, name).toBe(200);
    // Two have their page elsewhere: support on provimux.providers.dev, working-day with the benchmark's pages.
    expect((await page("/docs/working-day/")).status).toBe(404);
    for (const name of DOCUMENTS.filter((name) => name !== "support" && name !== "working-day")) {
      expect((await api(`/api/v1/docs/${name}`)).status, name).toBe(200);
      const response = await page(`/docs/${name}/`);
      expect(response.status, name).toBe(200);
      // A reference document sits under Methodology in the main navigation; no item of its own.
      const nav = (await response.text()).match(/<nav>(.*?)<\/nav>/)![1]!;
      expect(nav).toContain('<a href="/docs/methodology/" aria-current="page">Methodology</a>');
      expect(nav).not.toContain("Contributing");
    }
    for (const name of ["api", "contributors", "CONTRIBUTING"]) expect((await api(`/api/v1/docs/${name}`)).status, name).toBe(404);
    expect((await page("/docs/contributors/")).status).toBe(404);
  });

  it("keeps the support document in the API and renders no support page on providers.dev: its page is on provimux.providers.dev", async () => {
    // The Worker sends /support/ and /docs/support/ to https://provimux.providers.dev/support/ (tests/provimux-site.test.ts).
    one(DocumentationSchema).parse(await (await api("/api/v1/docs/support")).json());
    for (const path of ["/support/", "/docs/support/", "/support/plans/"]) expect((await page(path)).status, path).toBe(404);
  });

  it("says on the support page what a company can buy, with the owner's decisions as written", () => {
    const source = readFileSync(join(ROOT, "src", "components", "provimux", "SupportBody.astro"), "utf8").replace(/\s+/g, " ");
    for (const words of [
      "Prices are approximate, per month, in US dollars. Prices in euros on request. Prices are before VAT; VAT is added where it applies.",
      "GitHub issues, in public", "Best effort: no reply time",
      "about $149 <span>/ month</span>", "First reply within 3 business days", "1 hour of help a month",
      "about $499 <span>/ month</span>", "First reply within 2 business days", "3 hours of help a month", "An onboarding call", "A vendor pack on request: company details, VAT number, tax forms",
      "about $1,499 <span>/ month, billed yearly</span>", "First reply the next business day", "8 hours of help a month", "At most three customers at a time",
      "$150 to $200 an hour",
      "<strong>A first reply, not a fix.</strong>", "Monday to Friday, 09:00 to 17:00 Central European Time (CET, and CEST in summer).",
      "Provimux is maintained by one person, working with AI agents.", "the unused part of what you paid is refunded, prorated. The code stays MIT",
      "Customers on a paid plan hear about a security fix before it is announced in public.",
      "Setup and upgrades.", "A review of your configuration.", "Debugging.", "Priority on bugs.",
      "providers.dev does not sell, pool, share or resell access to any model or account. You bring your own API keys or cloud accounts",
      'const email = "office@providers.dev";', "mailto:${email}?subject=", "bank transfer or by card (a Stripe invoice)", "a VAT-registered business in Romania", "reverse charge",
      'Or sponsor on GitHub: the Team and Business plans are also on <a href="https://github.com/sponsors/ngvoicu">GitHub Sponsors</a> as the $149 and $499 monthly tiers.',
      "Write to <a href={`mailto:${email}`}>{email}</a> after sponsoring so we can set up your support.",
      "We never ask for your API keys, logins or prompts",
    ]) expect(source, words).toContain(words);
    expect(source.match(/github\.com\/sponsors\b/gi)).toHaveLength(1);
    // The repository has no GitHub Discussions: the free plan is its issues.
    expect(source).not.toMatch(/discussions/i);
    // The business name and VAT number go in the vendor pack, never on the page; no referral or affiliate link.
    for (const words of ["SRL", "S.R.L", "RO1", "RO2", "RO3", "RO4", "RO5", "RO6", "RO7", "RO8", "RO9", "referral", "affiliate", "cheapest", "compliant"]) expect(source, words).not.toContain(words);
    // The API's copy and the page are built from the one component, with the same title, lead and contents.
    const document = readFileSync(join(ROOT, "src", "pages", "reference-content", "docs", "support.astro"), "utf8");
    expect(document).toContain("<Doc {...SUPPORT}>");
    expect(document).toContain("<SupportBody home={`${PROVIMUX_SITE}/`} />");
    const supportPage = readFileSync(join(ROOT, "src", "pages", "provimux", "support", "index.astro"), "utf8");
    expect(supportPage).toContain('<SupportBody home="/" />');
    expect(supportPage).toContain("{SUPPORT.lead}");
  });

  it("says on the contributing page how to contribute, with the owner's decisions as written", () => {
    const source = readFileSync(join(ROOT, "src", "pages", "reference-content", "docs", "contributing.astro"), "utf8").replace(/\s+/g, " ");
    for (const words of [
      "providers.dev takes no payment for listing, correcting or measuring an entry. A provider may supply documentation, or access for a measurement; the result is published whatever it shows.",
      "Anyone may propose a correction or an addition with a link to the provider's own page that says so, the sentence quoted, and the day it was read. It is published as documented, with that link and date.",
      "A measured value is never accepted as a claim.", "An API key and a subscription login are different entries", "is never copied from one to the other",
      "the imported copy of models.dev is never edited",
      '<span class="badge documented">documented</span>', '<span class="badge measured">measured</span>', '<span class="badge listed">listed</span>',
      '"https://github.com/ngvoicu/providers.dev"', "${repository}/issues/new?template=value.yml", "${repository}/blob/main/README.md#authoring", '"https://github.com/ngvoicu/groundtruth"',
      "<code>observed.json</code>", "One change per pull request.", "<code>npm run build &amp;&amp; npm run check</code> must pass.", "The build fails when",
      "with the contributor's own key", "Small samples.", "One account per route.", "Dated.",
      "A value with no source.", "A measured value without its raw results.", "A value copied from another access method.", "A paid listing or a paid correction.",
      "providers.dev has one maintainer. No response time is promised. A request with a link to the provider's page is quick to check. A measurement waits for quota and time.",
      '<a href="/docs/licensing/">licensing</a>', "<em>I am asking for a measurement</em>", "blank issue",
      'const email = "office@providers.dev";', '<h2 id="contact">Contact</h2>', "write to <a href={`mailto:${email}`}>{email}</a>", "a correction that cannot be made public", "A wrong or missing value goes in an issue",
      '{ id: "provider-requirements", label: "Adding or extending a provider" }',
      '<h2 id="provider-requirements">Adding or extending a provider</h2>',
      "The legal entity that operates the service, with final terms and a contact.",
      "For models from other labs, how access is obtained and that offering it is permitted.",
      "For each model, on a public page or endpoint: exact ID, context window, maximum output, input types, supported API formats, and USD prices per million tokens for input, cached input, cache writes and output.",
      "Any prompt-cache behaviour to be listed, including its lifetime.",
      "A way for providers.dev to check the service, such as a limited test key sent to",
      "(never in a public issue).",
      "Existing entries already imported from <code>models.dev</code> remain unless <code>models.dev</code> corrects or removes them.",
    ]) expect(source, words).toContain(words);
    // Astro drops a line break before a tag: a word at the end of a line and a tag at the start of the next would run together.
    // The same holds on the methodology ("an<em>Input window", "an<em>at least", ":<code>contradicted") and the licensing page ("as<a").
    for (const name of ["contributing", "methodology", "licensing", "support", "working-day"]) {
      const raw = readFileSync(join(ROOT, "src", "pages", "reference-content", "docs", `${name}.astro`), "utf8");
      expect(raw, name).not.toMatch(/[\w,.;:)]\n\s*<(a|code|em|strong|span)\b/);
    }
    for (const file of [
      ["components", "provimux", "SupportBody.astro"], ["layouts", "Provimux.astro"], ["pages", "provimux", "index.astro"], ["pages", "provimux", "support", "index.astro"], ["pages", "provimux", "not-found", "index.astro"],
      ["layouts", "PiCacheKeeper.astro"], ["pages", "pi-cache-keeper", "index.astro"], ["pages", "pi-cache-keeper", "not-found", "index.astro"],
    ]) {
      expect(readFileSync(join(ROOT, "src", ...file), "utf8"), file.join("/")).not.toMatch(/[\w,.;:)]\n\s*<(a|code|em|strong|span)\b/);
    }
    // The worked examples are entries of data/authored, as written there.
    const openrouter = readFileSync(join(ROOT, "data", "authored", "overrides", "openrouter.yaml"), "utf8");
    for (const words of ["https://openrouter.ai/docs/guides/best-practices/prompt-caching#deepseek", "Prompt caching with DeepSeek is automated and does not require any additional configuration.", "results/openrouter-direct/R10-2026-11-04T19-00-07.json", "20 of 27 later re-sends were served from the cache, the oldest at 25 minutes."]) {
      expect(openrouter, words).toContain(words);
      expect(source, words).toContain(words);
    }
  });

  it("says on the methodology what a model list is and where it comes from, and that a plan appears by name only", () => {
    const methodology = readFileSync(join(ROOT, "src", "pages", "reference-content", "docs", "methodology.astro"), "utf8").replace(/\s+/g, " ");
    expect(methodology).toContain('{ id: "listings", label: "Model lists" }');
    expect(methodology).toContain('<h2 id="listings">Model lists</h2>');
    for (const words of ["the models the lists providers.dev has name for that provider and access method, evaluated or not", "A listing joins the lists of four sources, each model once", "so the joined list too can miss a model", "A model providers.dev leaves out of the provider with evidence is not on it, whichever list names it", "No list is taken as the whole", "published in its <code>listed.json</code>", "one table of its models", "folded behind one line, are the models a model list names that have no entry", "<em>subscription</em> where it was read through a subscription login", "nothing of it is written into an entry's limits or into a safe value", "never prices, allowances or quotas"]) {
      expect(methodology, words).toContain(words);
    }
    expect(methodology).toContain("Plans are not tracked: a plan's name appears only where a vendor's own model list attaches it to a model");
    expect(methodology).not.toContain("Plans, plan prices, allowances and quotas are not tracked.");
  });

  it("links the contributing page from the methodology, the footer and the evidence page, and states the same independence on the methodology", async () => {
    const methodology = readFileSync(join(ROOT, "src", "pages", "reference-content", "docs", "methodology.astro"), "utf8").replace(/\s+/g, " ");
    expect(methodology).toContain("providers.dev takes no payment for listing, correcting or measuring an entry. A provider may supply documentation, or access for a measurement; the result is published whatever it shows.");
    expect(methodology.match(/<a href="\/docs\/contributing\/">contributing<\/a>/g)).toHaveLength(2);
    const layout = readFileSync(join(ROOT, "src", "layouts", "Base.astro"), "utf8");
    expect(layout).toMatch(/<li><a href="\/docs\/licensing\/">Licensing and attribution<\/a><\/li>\s*<li><a href="\/docs\/contributing\/">Contributing<\/a><\/li>\s*<li><a href="https:\/\/github\.com\/sponsors\/ngvoicu">Sponsor on GitHub<\/a><\/li>\s*<li><a href="https:\/\/provimux\.providers\.dev\/">Provimux<\/a><\/li>\s*<li><a href="https:\/\/provimux\.providers\.dev\/support\/">Provimux support<\/a><\/li>\s*<li><a href="https:\/\/pi-cache-keeper\.providers\.dev\/">pi-cache-keeper<\/a><\/li>\s*<li><a href="https:\/\/ngvoicu\.dev\/" rel="author">Gabriel Voicu<\/a><\/li>\s*<li><a href="https:\/\/ngvoicu\.dev\/consulting\/">Setup and workshops for teams<\/a><\/li>\s*<li><a href="mailto:office@providers\.dev">Contact<\/a><\/li>/);
    expect(layout).not.toContain('href="/support/"');
    expect(methodology).toContain('A provider can write to <a href="mailto:office@providers.dev">office@providers.dev</a>.');
    const evidence = await (await page("/evidence/")).text();
    expect(evidence).toContain('To propose a correction or ask for an evaluation, see <a href="/docs/contributing/">Contributing</a>.');
  });

  it("has a contributing file, one issue form and a pull request check that imports, deploys and writes nothing", () => {
    const contributing = readFileSync(join(ROOT, "CONTRIBUTING.md"), "utf8");
    expect(contributing).toContain("https://providers.dev/docs/contributing/");
    expect(contributing).toContain("(./README.md#authoring)");
    expect(contributing).toContain("[office@providers.dev](mailto:office@providers.dev)");
    const readme = readFileSync(join(ROOT, "README.md"), "utf8");
    const section = readme.slice(readme.indexOf("\n## Contributing\n"), readme.indexOf("\n## Licensing\n"));
    expect(section).toContain("https://providers.dev/docs/contributing/");
    expect(section).toContain("[office@providers.dev](mailto:office@providers.dev)");

    const form = parse(readFileSync(join(ROOT, ".github", "ISSUE_TEMPLATE", "value.yml"), "utf8")) as { name: string; body: { type: string; id?: string; attributes: { label?: string; options?: string[] }; validations?: { required: boolean } }[] };
    expect(form.name).toBe("A value is wrong or missing");
    const field = (id: string) => form.body.find((item) => item.id === id)!;
    expect(form.body.filter((item) => item.id).map((item) => item.id)).toEqual(["request", "provider", "access", "model", "field", "shown", "expected", "source", "quote", "date", "access-available"]);
    expect(field("source").validations?.required).toBe(true);
    expect(field("request").attributes.options).toContain("I am asking for a measurement");
    expect(field("access").attributes.options).toEqual(["API key", "Subscription", "Other"]);
    expect(field("field").attributes.options).toEqual(["Context", "Input window", "Output limit", "Cache lifetime", "Price", "Other"]);
    // Blank issues stay possible: no configuration turns them off.
    expect(existsSync(join(ROOT, ".github", "ISSUE_TEMPLATE", "config.yml"))).toBe(false);

    const text = readFileSync(join(ROOT, ".github", "workflows", "check.yml"), "utf8");
    const workflow = parse(text) as { on: Record<string, unknown>; permissions: Record<string, string>; jobs: Record<string, { steps: { run?: string; uses?: string }[] }> };
    expect(Object.keys(workflow.on)).toEqual(["pull_request"]);
    expect(workflow.permissions).toEqual({ contents: "read" });
    const runs = Object.values(workflow.jobs).flatMap((job) => job.steps.flatMap((step) => step.run ? [step.run] : []));
    expect(runs).toEqual(["npm ci", "npm run build", "npm run check"]);
    expect(text).not.toMatch(/pull_request_target|secrets\.|npm run sync|wrangler|deploy:|git push/);
  });

  it("showcases API v3 on /docs/api/ with a retirement note for /api/v1/ and no live v1 or v2 links", async () => {
    const html = await (await page("/docs/api/")).text();
    expect(html).toContain("Version 3.0.0 ·");
    expect(html).toContain('href="/api/v3/openapi.json"');
    expect(html).toContain('href="/api/v3/examples.json"');
    for (const id of ["quickstart", "browsing", "pricing-rules", "cache", "unknown", "reading", "legacy-v1", "working-day", "endpoints", "fields"]) {
      expect(html, id).toContain(`id="${id}"`);
    }
    for (const token of [
      "/api/v3/meta",
      "/api/v3/entries",
      "/api/v3/readings/{provider}",
      "/api/v3/planning",
      "/api/v3/examples.json",
      "?disagree=true",
      "?disagree=false",
      "price.reference",
      "price.promotional",
      "retired",
      "410 Gone",
      "/data/benchmarks/working-day.json",
    ]) expect(html, token).toContain(token);
    expect(html).not.toContain('href="/api/v1/');
    expect(html).not.toContain('href="/api/v2/');
    expect(html).not.toContain('href="/api.json"');
  });

  it("renders OpenAPI changes and examples without a documentation build", async () => {
    const html = await (await page("/docs/api/", async (path) => {
      if (path !== "/api/v3/openapi.json") return api(path);
      return Response.json({ info: { title: "API", version: "fixture", description: "From the API" }, paths: {}, components: { schemas: { NewPolicy: { description: "New policy from response", type: "object", properties: { condition: { type: "string", description: "Scoped rate" } }, examples: [{ condition: "new-value" }] } } } });
    })).text();
    expect(html).toContain("NewPolicy");
    expect(html).toContain("Scoped rate");
    expect(html).toContain("new-value");
  });


  it("takes the stale threshold from the published meta, on the pages and in the methodology", async () => {
    // A publication whose threshold is 7 days: the pages say 7, and nowhere 90.
    const sevenDays = async (path: string): Promise<Response> => {
      if (path === "/api/v1/meta") {
        const answer = await (await api(path)).json() as { meta: unknown; data: { stale_after_days: number } };
        return Response.json({ ...answer, data: { ...answer.data, stale_after_days: 7 } });
      }
      if (path === "/api/v1/docs/methodology") {
        const answer = await (await api(path)).json() as { meta: unknown; data: { body_html: string } };
        return Response.json({ ...answer, data: { ...answer.data, body_html: '<p>Older than <span data-meta="stale_after_days"><code>stale_after_days</code></span> days is stale.</p>' } });
      }
      return api(path);
    };
    const evidence = await (await page("/evidence/", sevenDays)).text();
    expect(evidence).toContain("Evidence older than 7 days is marked stale.");
    const methodology = await (await page("/docs/methodology/", sevenDays)).text();
    expect(methodology).toContain('Older than <span data-meta="stale_after_days">7</span> days is stale.');
    // The catalog hands the threshold to the list rendered in the browser.
    const catalog = await (await page("/", sevenDays)).text();
    expect(catalog).toContain('data-stale-after-days="7"');
    expect(`${evidence}${methodology}${catalog}`).not.toMatch(/90 days/);
  });


  it("takes the ages of cache evaluations in the methodology from the published meta, as the column heads write them", async () => {
    const slot = '<span data-meta="cache_ages_s"><code>cache_ages_s</code></span>';
    const withAges = (ages: number[] | null) => async (path: string): Promise<Response> => {
      if (path === "/api/v1/meta" && ages) {
        const answer = await (await api(path)).json() as { meta: unknown; data: { cache_ages_s: number[] } };
        return Response.json({ ...answer, data: { ...answer.data, cache_ages_s: ages } });
      }
      if (path === "/api/v1/docs/methodology") {
        const answer = await (await api(path)).json() as { meta: unknown; data: { body_html: string } };
        return Response.json({ ...answer, data: { ...answer.data, body_html: `<p>Then checked at ${slot}, the later ages where the cache lasts.</p>` } });
      }
      return api(path);
    };
    // As published: the ladder of the build, the same ages as the columns of the results by age.
    const published = await (await page("/docs/methodology/", withAges(null))).text();
    expect(published).toContain('Then checked at <span data-meta="cache_ages_s">2.5 min, 5 min, 7.5 min, 10 min, 15 min, 20 min, 25 min, 30 min, 40 min, 50 min, 1 h, 1 h 15, 1 h 30, 2 h, 4 h, 8 h, 12 h and 24 h</span>, the later ages where the cache lasts.');
    // A publication with other ages: the page lists those, and none of the build's.
    const other = await (await page("/docs/methodology/", withAges([600, 3900]))).text();
    expect(other).toContain('Then checked at <span data-meta="cache_ages_s">10 min and 1 h 5</span>, the later ages where the cache lasts.');
    expect(other).not.toContain("2.5 min");
    const one = await (await page("/docs/methodology/", withAges([300]))).text();
    expect(one).toContain('Then checked at <span data-meta="cache_ages_s">5 min</span>, the later ages');
  });
});
