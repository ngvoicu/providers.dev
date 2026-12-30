// Introductory and promotional prices of named entries: on their built pages, and on a build made after they end.
import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { publicationDeps } from "../scripts/lib/page-data.ts";
import { bundleData } from "../scripts/lib/bundle-files.ts";
import { publish } from "../scripts/lib/publish.ts";
import { SITE } from "../src/core/crawl.ts";
import { MARK } from "../src/core/page-shell.ts";
import { renderPage } from "../src/core/pages.ts";
import { ext, type Catalog } from "../src/core/schema.ts";
import { readingDirectory } from "../src/core/v3/api.ts";
import { One, ProviderReadings } from "../src/core/v3/contract.ts";
import { entryBuilder, evidenceOf } from "../src/core/v3/entries.ts";
import { v3Generation } from "../src/core/v3/routes.ts";
import { siteWorker } from "../worker/app.ts";
import { ROOT, tempDataDir } from "./helpers.ts";

const expiredPage = join(ROOT, "dist/entries/opencode/gemini-4-argon.html");
it("keeps expired promotional language out of the built detail page", () => {
  const html = readFileSync(expiredPage, "utf8");
  expect(html).toContain("The archived models.dev import records the introductory tariff.");
  expect(html).not.toMatch(/before December 1|until 30 Nov|models\.dev gives this entry an introductory price, ending/i);
});

const built = join(ROOT, "dist/entries/google/gemini-3.8-flash.md");
it("the built page of google/gemini-3.8-flash says the list price is from 1 Jan 2027, after the introductory price", () => {
  const page = readFileSync(built, "utf8");
  expect(page).toContain("List price from 1 Jan 2027");
  expect(page).toContain("providers.dev's list price from 1 Jan 2027, after the introductory price: $0.75 input · $3.75 output until 31 Dec 2026.");
  expect(page).not.toMatch(/models\.dev \$1\.50/);
});

it("expires authored promo notes and folds past-start guards on a scheduled rebuild", async () => {
  const data = join(ROOT, "data");
  const readingsResponse = One(ProviderReadings);
  const rebuild = (at: string): string => {
    const temporary = tempDataDir();
    for (const name of ["upstream", "authored", "sources", "pi", "sync-status.json"]) {
      const path = join(data, name);
      if (existsSync(path)) symlinkSync(path, join(temporary, name));
    }
    const report = publish({ dataDir: temporary, rootDir: ROOT, now: () => new Date(at), v3: true });
    expect(report.ok, report.errors.join("\n")).toBe(true);
    return join(temporary, "published");
  };
  const localSnapshot = (snapshot: string) => {
    const bundle = bundleData(snapshot);
    const read = (file: string) => readFileSync(join(snapshot, "v3", file), "utf8");
    const worker = siteWorker(() => bundle, readingDirectory(read("meta.json"), read("index.json")));
    const generation = `/data/v3/${v3Generation(bundle.meta)}/`;
    const ask = async (path: string): Promise<unknown> => {
      const response = await worker.fetch(new Request(new URL(path, SITE)), {
        ASSETS: { async fetch(input) {
          const { pathname } = new URL(input instanceof Request ? input.url : input);
          const file = pathname.startsWith(generation)
            ? join(snapshot, "v3", pathname.slice(generation.length))
            : join(snapshot, "site", pathname);
          return existsSync(file) ? new Response(readFileSync(file)) : new Response(null, { status: 404 });
        } },
      });
      expect(response.status, path).toBe(200);
      return response.json();
    };
    return { ask };
  };

  const active = "2026-12-04T16:00:00Z";
  const reduced = "2026-12-09T08:00:00Z";
  const future = "2027-05-18T00:00:00Z";
  const refs = ["devin/swe-2", "devin/swe-2-1", "github-copilot/mai-code-2", "openai/gpt-6.2-astra"];
  const render = async (at: string, models: readonly string[]) => {
    const snapshot = rebuild(at);
    const { ask } = localSnapshot(snapshot);
    const catalog = JSON.parse(readFileSync(join(snapshot, "site", "api.json"), "utf8")) as Catalog;
    const { data, promotionNotes, withheld, proofDataset } = publicationDeps(snapshot, join(ROOT, "dist"));
    const shell = () => Promise.resolve(new Response(`<html><head>${MARK.head}</head><body>${MARK.html}</body></html>`));
    return Promise.all(models.map(async (ref) => {
      const slash = ref.indexOf("/");
      const provider = ref.slice(0, slash);
      const modelId = ref.slice(slash + 1);
      const answer = readingsResponse.parse(await ask(`/api/v3/readings/${provider}`));
      const reading = answer.data.readings.find((item) => item.model === modelId);
      expect(reading, ref).toBeDefined();
      const page = await renderPage(`/entries/${ref}`, { data, promotionNotes, withheld, proofDataset, shell, now: () => new Date(at), site: SITE });
      expect(page.status, ref).toBe(200);
      expect(Date.parse(answer.meta.generated_at)).toBe(Date.parse(at));
      const model = catalog[provider]!.models[modelId]!;
      const { raw } = entryBuilder(catalog, answer.meta)({ provider, model, listing: null });
      const evidence = evidenceOf(ext(model), raw, answer.meta.generated_at, promotionNotes);
      return { html: page.html, evidence: JSON.stringify(evidence) };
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
