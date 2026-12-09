import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { publishedApi } from "../scripts/lib/build-pages.ts";
import { bundleData } from "../scripts/lib/bundle-files.ts";
import { publish } from "../scripts/lib/publish.ts";
import { SITE } from "../src/core/crawl.ts";
import { MARK } from "../src/core/page-shell.ts";
import { renderPage } from "../src/core/pages.ts";
import { ext, type Catalog } from "../src/core/schema.ts";
import { readingDirectory } from "../src/core/v2/api.ts";
import { Entry, EntrySummary, One, Page } from "../src/core/v2/contract.ts";
import { TWIN_PACKS } from "../src/core/twin-packs.ts";
import { v2Generation } from "../src/core/v2/routes.ts";
import { siteWorker } from "../worker/app.ts";
import { ROOT, tempDataDir } from "./helpers.ts";

const data = join(ROOT, "data");
const published = join(data, "published");
const entryResponse = One(Entry);
const browseResponse = Page(EntrySummary);

function localSnapshot(snapshot: string) {
  const bundle = bundleData(snapshot);
  const read = (file: string) => readFileSync(join(snapshot, "v2", file), "utf8");
  const worker = siteWorker(() => bundle, readingDirectory(read("meta.json"), read("index.json")));
  const generation = `/data/v2/${v2Generation(bundle.meta)}/`;
  const ask = async (path: string): Promise<unknown> => {
    const response = await worker.fetch(new Request(new URL(path, SITE)), {
      ASSETS: { async fetch(input) {
        const { pathname } = new URL(input instanceof Request ? input.url : input);
        const file = pathname.startsWith(generation)
          ? join(snapshot, "v2", pathname.slice(generation.length))
          : join(snapshot, "site", pathname);
        return existsSync(file) ? new Response(readFileSync(file)) : new Response(null, { status: 404 });
      } },
    });
    expect(response.status, path).toBe(200);
    return response.json();
  };
  return { ask, entryCount: bundle.rows.length };
}

it("retains complete cache client-default and gateway citations on each Claude subscription entry", async () => {
  const { ask } = localSnapshot(published);
  const catalog = JSON.parse(readFileSync(join(published, "site", "api.json"), "utf8")) as Catalog;
  const claude = ["claude-fable-5-2", "claude-haiku-5-5", "claude-opus-5-5", "claude-sonnet-5-5"];
  let records = 0;
  for (const model of claude) {
    const ref = `claude-subscription/${model}`;
    const sourceEntry = catalog["claude-subscription"]!.models[model]!;
    const control = ext(sourceEntry).request_controls.items.find(({ id }) => id === "cache.retention")!;
    const expected = control.client_defaults.flatMap((client) => [
      ...client.evidence, ...client.gateways.flatMap((gateway) => gateway.evidence),
    ]);
    expect(expected).toHaveLength(4);
    records += expected.length;
    const v2 = entryResponse.parse(await ask(`/api/v2/entries/${ref}?expand=evidence`));
    const citations = v2.data.evidence!.sources.find(({ path }) => path === "/controls/cache.retention")!.citations;
    expect(citations).toEqual(expect.arrayContaining([...control.evidence, ...expected]));
    expect(new Set(citations.map((citation) => JSON.stringify(citation))).size).toBe(citations.length);
  }
  expect(records).toBe(16);
});

function rebuild(at: string): string {
  const temporary = tempDataDir();
  for (const name of ["upstream", "authored", "sources", "pi", "sync-status.json"]) {
    const path = join(data, name);
    if (existsSync(path)) symlinkSync(path, join(temporary, name));
  }
  const report = publish({ dataDir: temporary, rootDir: ROOT, now: () => new Date(at), v2: true });
  expect(report.ok, report.errors.join("\n")).toBe(true);
  return join(temporary, "published");
}

it("expires authored promo notes and folds past-start guards on a scheduled rebuild", async () => {
  const active = "2026-12-04T16:00:00Z";
  const reduced = "2026-12-09T08:00:00Z";
  const future = "2027-05-18T00:00:00Z";
  const refs = ["devin/swe-2", "devin/swe-2-1", "github-copilot/mai-code-2", "openai/gpt-6.2-astra"];
  const render = async (at: string, models: readonly string[]) => {
    const snapshot = rebuild(at);
    const { ask } = localSnapshot(snapshot);
    const { api, promotionNotes } = publishedApi(snapshot, join(ROOT, "dist"));
    const shell = () => Promise.resolve(new Response(`<html><head>${MARK.head}</head><body>${MARK.html}</body></html>`));
    return Promise.all(models.map(async (ref) => {
      const answer = entryResponse.parse(await ask(`/api/v2/entries/${ref}?expand=evidence`));
      const page = await renderPage(`/entries/${ref}`, { api, promotionNotes, shell, now: () => new Date(at), site: SITE });
      expect(page.status, ref).toBe(200);
      expect(Date.parse(answer.meta.generated_at)).toBe(Date.parse(at));
      return { html: page.html, evidence: JSON.stringify(answer.data.evidence) };
    }));
  };
  const [swe2, swe21, copilot] = await render(active, refs.slice(0, 3));
  for (const value of Object.values(swe2!)) expect(value).toContain("December 31, 2026");
  for (const value of Object.values(swe21!)) {
    expect(value).toContain("Free through 12/8");
    expect(value).toContain("January 30, 2027");
  }
  for (const value of Object.values(copilot!)) expect(value).toContain("May 17, 2027");
  const [transitionSwe2, transitionSwe21] = await render(reduced, refs.slice(0, 2));
  for (const value of Object.values(transitionSwe2!)) expect(value).toContain("December 31, 2026");
  for (const value of Object.values(transitionSwe21!)) {
    expect(value).not.toMatch(/December 8, 2026|Free through 12\/8/);
    expect(value).toContain("January 30, 2027");
  }
  const [laterSwe2, laterSwe21, laterCopilot, laterAstra] = await render(future, refs);
  for (const { html, evidence } of [laterSwe2!, laterSwe21!, laterCopilot!, laterAstra!]) {
    const stale = /2027-03-01|December 8, 2026|December 9, 2026|December 31, 2026|January 30, 2027|Free through 12\/8|until 1\/30|May 17, 2027/;
    expect(html).not.toMatch(stale);
    expect(evidence).not.toMatch(stale);
  }
  for (const value of Object.values(laterSwe2!)) {
    expect(value).toContain("$3.00 per million input tokens, $15.00 per million output tokens and $0.30 per million cache reads");
    expect(value).toContain("free with no end date in Devin Desktop and Devin CLI on Pro, Max, and Teams plans (this does not apply to Devin cloud sessions)");
    expect(value).toContain("Separately, Teams members can run up to 2 Devin cloud sessions at a time in Free mode at no cost.");
  }
  for (const value of Object.values(laterSwe21!)) {
    expect(value).toContain("$2.00 per million input tokens, $10.00 per million output tokens and $0.20 per million cache reads");
    expect(value).toContain("free with no end date in Devin Desktop and Devin CLI on Pro, Max, and Teams plans (this does not apply to Devin cloud sessions)");
    expect(value).toContain("SWE-2.1 Ultrafast is not part of the offer.");
  }
  expect(laterSwe2!.html).toContain("$15");
  expect(laterSwe21!.html).toContain("$10");
  expect(laterCopilot!.html).toContain("$5");
  expect(laterAstra!.html).toContain('scope="rowgroup">Service tier ultrafast</th>');
  expect(laterAstra!.html).toContain("× 6");
}, 90_000);

it("partitions the entire v2 catalog by source conflicts", async () => {
  const { ask, entryCount } = localSnapshot(published);
  const found = new Set<string>();
  for (const disagree of [true, false]) {
    let offset: number | null = 0;
    let count = 0;
    let total = 0;
    while (offset !== null) {
      const page = browseResponse.parse(await ask(`/api/v2/entries?disagree=${disagree}&limit=200&offset=${offset}`));
      total = page.total;
      expect(page.data.filter(({ source_conflicts }) => (source_conflicts.length > 0) !== disagree)).toEqual([]);
      for (const { provider, model } of page.data) found.add(`${provider}/${model}`);
      count += page.data.length;
      offset = page.next_offset;
    }
    expect(count).toBe(total);
    expect(count).toBeGreaterThan(0);
  }
  expect(found.size).toBe(entryCount);
});

it("keeps /data/v2/<generation>/twins/*.pack private, restricts ASSETS reads on hostile twin paths, and returns 503 on missing packs", async () => {
  const bundle = bundleData(published);
  const read = (file: string) => readFileSync(join(published, "v2", file), "utf8");
  const worker = siteWorker(() => bundle, readingDirectory(read("meta.json"), read("index.json")));
  const gen = v2Generation(bundle.meta);
  const reads: string[] = [];
  const packRe = new RegExp(`^/data/v2/${gen.replace(/[.+?^${}()|[\]\\]/g, "\\$&")}/twins/(0|[1-9][0-9]{0,2})\\.pack$`);
  const env = {
    ASSETS: {
      async fetch(input: Request | string) {
        const { pathname } = new URL(input instanceof Request ? input.url : input);
        reads.push(pathname);
        if (pathname === "/404") return new Response("<h1>Not found</h1>", { status: 200 });
        if (packRe.test(pathname)) return new Response('{"v":1,"twins":{}}\n', { status: 200 });
        return new Response(null, { status: 404 });
      },
    },
  };

  // Private twin pack paths under every traversal/encoding/case trick return 404 with zero ASSETS reads.
  const privatePaths = [
    `/data/v2/${gen}/twins/0.pack`,
    `/DATA/v2/${gen}/twins/0.pack`,
    `/data/v2/${gen}/twins/0.pack/`,
    `/data/v2/${gen}/twins/0.pack%00`,
    `/data/v2/${gen}/twins/0.pack%3f`,
    `/%64ata/v2/${gen}/twins/0.pack`,
    `/data%2fv2/${gen}/twins/0.pack`,
    `//data/v2/${gen}/twins/0.pack`,
    `/entries/../data/v2/${gen}/twins/0.pack`,
    `/entries/%2e%2e/data/v2/${gen}/twins/0.pack`,
    `/entries/..%2fdata/v2/${gen}/twins/0.pack`,
    `/entries/..%2f..%2fdata/v2/${gen}/twins/0.pack`,
    `/entries/%2e%2e%2fdata/v2/${gen}/twins/0.pack`,
    `/entries/%252e%252e/data/v2/${gen}/twins/0.pack`,
    `/entries/%25252e%25252e/data/v2/${gen}/twins/0.pack`,
    `/entries/..\\data/v2/${gen}/twins/0.pack`,
    `/entries/..%5cdata/v2/${gen}/twins/0.pack`,
  ];
  for (const path of privatePaths) {
    const res = await worker.fetch(new Request(`https://providers.dev${path}`), env);
    expect([path, res.status]).toEqual([path, 404]);
  }
  expect(reads).toEqual([]);

  // Hostile twin-like paths may ONLY ever ask ASSETS for a validated pack path (0..127) or /404.
  const hostile = [
    "/providers/__proto__/index.html.md",
    "/providers/constructor/index.html.md",
    "/providers/%252e%252e/index.html.md",
    "/providers/a%00b/index.html.md",
    "/providers/a%0ab/index.html.md",
    "/providers/a%2fb/index.html.md",
    "/providers/a%5cb/index.html.md",
    "/models/__proto__/constructor/index.html.md",
    `/providers/${"x".repeat(2000)}/index.html.md`,
    "/entries/__proto__/constructor.md",
    "/entries/openai/chat-latest%00.md",
    "/entries/openai/%2e%2e.md",
    "/entries/openai%2fchat-latest.md",
    `/entries/${"y".repeat(2000)}.md`,
  ];
  for (const path of hostile) {
    const res = await worker.fetch(new Request(`https://providers.dev${path}`), env);
    expect([path, res.status]).toEqual([path, 404]);
  }
  for (const readPath of reads) {
    if (readPath === "/404") continue;
    const match = packRe.exec(readPath);
    expect(match, readPath).not.toBeNull();
    expect(Number(match![1])).toBeLessThan(TWIN_PACKS);
  }

  // An unreadable or missing pack for a packed family answers 503 with Retry-After and no-store.
  const missingPackRes = await worker.fetch(new Request("https://providers.dev/providers/openrouter/index.html.md"), {
    ASSETS: { async fetch() { return new Response(null, { status: 404 }); } },
  });
  expect([missingPackRes.status, missingPackRes.headers.get("Retry-After"), missingPackRes.headers.get("Cache-Control")]).toEqual([503, "300", "no-store"]);
});
