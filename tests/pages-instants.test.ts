import { cpSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadProofDataset } from "../scripts/lib/proof-dataset.ts";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { markdownHref } from "../src/core/agents.ts";
import { FIXED_PAGES } from "../src/core/crawl.ts";
import { entryHref, modelHref, providerHref } from "../src/core/format.ts";
import { renderPage, type PageData } from "../src/core/pages.ts";
import type { Summary } from "../src/core/entries.ts";
import type { Meta } from "../src/core/schema.ts";
import { builtPage, depsFrom, type Deps, fetchReturning, fixturePi, fixtureUpstream, pageDataFrom, ROOT, tempDataDir, writeAuthored, writePiSnapshot } from "./helpers.ts";
import { shell } from "./pages-fixtures.ts";

// A page carries nothing of the publication as a whole (docs/design/static-at-deploy.md, section 1): the same data and
// templates give the same page whenever they are built. Two publications of one dataset at two instants of one day: a
// scheduled run that found nothing new, whose publication time, models.dev check, Pi check and last attempt moved; and
// two runs at which Pi's import failed, each at its own attempt time, over the same last good Pi data.
describe("two builds of one dataset at two instants", () => {
  const FIRST = "2026-11-14T04:17:12.000Z";
  const SECOND = "2026-11-14T22:51:40.000Z";
  type Build = { deps: Deps; data: PageData; now: () => Date };
  const cases: Record<"unchanged" | "pi failing", Build[]> = { unchanged: [], "pi failing": [] };

  beforeAll(async () => {
    for (const [name, builds] of Object.entries(cases)) {
      const dir = tempDataDir();
      writeAuthored(dir);
      for (const instant of [FIRST, SECOND]) {
        const now = () => new Date(instant);
        await sync({ dataDir: dir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())), now });
        // A failed Pi import leaves the last good data and its times as they were, and records the attempt.
        const failing = name === "pi failing";
        writePiSnapshot(dir, fixturePi(12, 30), { fetched_at: "2026-11-12T14:19:45.000Z", checked_at: failing ? "2026-11-13T10:43:00.000Z" : instant }, failing ? { last_attempt_at: instant, status: "failed", error: "pi.dev answered HTTP 503" } : { last_attempt_at: instant, status: "unchanged" });
        expect(publish({ dataDir: dir, rootDir: ROOT, now, v3: true }).errors).toEqual([]);
        const copy = join(tempDataDir(), "published");
        cpSync(join(dir, "published"), copy, { recursive: true });
        builds.push({ deps: depsFrom(copy), data: pageDataFrom(copy), now });
      }
    }
  });

  it("differ in what changes with every publication, and not in the data", () => {
    const [first, second] = cases.unchanged.map(({ deps }) => deps.meta) as [Meta, Meta];
    expect(first.dataset_version).toBe(second.dataset_version);
    expect([first.generated_at, second.generated_at]).toEqual([FIRST, SECOND]);
    expect([first.pi.snapshot?.checked_at, second.pi.snapshot?.checked_at]).toEqual([FIRST, SECOND]);
    expect(first.upstream.checked_at).not.toBe(second.upstream.checked_at);
    expect(first.upstream.fetched_at).toBe(second.upstream.fetched_at);
    const [failedFirst, failedSecond] = cases["pi failing"].map(({ deps }) => deps.meta) as [Meta, Meta];
    expect([failedFirst.pi.sync, failedSecond.pi.sync].map((sync) => [sync.last_attempt_ok, sync.last_attempt_at])).toEqual([[false, FIRST], [false, SECOND]]);
    expect(failedFirst.dataset_version).toBe(failedSecond.dataset_version);
    expect(failedFirst.pi.snapshot?.fetched_at).toBe("2026-11-12T14:19:45.000Z");
  });

  it.each(["unchanged", "pi failing"] as const)("give every page and its markdown byte-equal, but the home page (%s)", async (name) => {
    const builds = cases[name];
    const { index } = builds[0]!.deps;
    const pages = [
      ...FIXED_PAGES,
      ...index.providers.map((provider) => providerHref(provider.id)),
      ...[...new Set(index.entries.flatMap((entry) => (entry.canonical_id ? [entry.canonical_id] : [])))].map((id) => modelHref(id)),
      ...index.entries.map((entry) => entryHref(entry.ref)),
    ];
    const differing: string[] = [];
    for (const path of pages) {
      const [a, b] = await Promise.all(builds.map(async ({ deps, data, now }) => {
        const built = await renderPage(path, {
          data,
          shell: async () => new Response(shell),
          site: "https://providers.dev",
          now,
          withheld: deps.withheld,
          proofDataset: async () => loadProofDataset(deps.publishedDir!),
        });
        expect(built.status, path).toBe(200);
        return built;
      }));
      if (a!.html !== b!.html) differing.push(path);
      if (a!.markdown !== b!.markdown) differing.push(markdownHref(path));
    }
    expect(pages.length * 2).toBeGreaterThan(1000);
    expect(differing).toEqual(["/", "/index.html.md"]);
    // Where Pi failed, the home page says so, and no other page does.
    if (name === "pi failing") {
      const at = async (path: string) => (await builtPage(path, { data: builds[0]!.data, shell: async () => new Response(shell), site: "https://providers.dev", now: builds[0]!.now })).text();
      expect(await at("/")).toContain("The last import of Pi's catalog failed. Its data is the last good snapshot.");
      for (const path of ["/providers/provider-02/", "/entries/provider-02/lab/model-0"]) expect(await at(path), path).not.toMatch(/failed|last good/);
    }
  }, 180_000);
});

it("changes only the home page and pages that contain a source record changed on a later day", async () => {
  const dataDir = tempDataDir();
  const firstNow = () => new Date("2026-11-13T12:00:00Z");
  const secondNow = () => new Date("2026-11-14T12:00:00Z");
  writeAuthored(dataDir);
  await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream()), { headers: { etag: '"first"' } }), now: firstNow });
  expect(publish({ dataDir, rootDir: ROOT, now: firstNow, v3: true }).errors).toEqual([]);
  const firstPublished = join(tempDataDir(), "published");
  cpSync(join(dataDir, "published"), firstPublished, { recursive: true });

  const changed = fixtureUpstream();
  changed["provider-02"]!.models["lab/model-4"]!.name = "Changed upstream model";
  await sync({ dataDir, fetch: fetchReturning(JSON.stringify(changed), { headers: { etag: '"second"' } }), now: secondNow });
  expect(publish({ dataDir, rootDir: ROOT, now: secondNow, v3: true }).errors).toEqual([]);
  const secondPublished = join(tempDataDir(), "published");
  cpSync(join(dataDir, "published"), secondPublished, { recursive: true });

  const first = depsFrom(firstPublished);
  const second = depsFrom(secondPublished);
  const summary = (deps: Deps, ref: string): Summary => deps.index.entries.find((entry) => entry.ref === ref)!;
  expect(summary(first, "provider-02/lab/model-4").changed["models.dev"]).toBe("2026-11-13");
  expect(summary(second, "provider-02/lab/model-4").changed["models.dev"]).toBe("2026-11-14");
  expect(summary(second, "provider-03/lab/model-4").changed).toEqual(summary(first, "provider-03/lab/model-4").changed);

  const render = async (path: string, data: PageData, now: () => Date) => {
    const result = await renderPage(path, {
      data,
      shell: async () => new Response(shell),
      site: "https://providers.dev",
      now,
    });
    expect(result.status, path).toBe(200);
    return result;
  };
  const [firstData, secondData] = [pageDataFrom(firstPublished), pageDataFrom(secondPublished)];
  const changedPages = ["/", "/entries/provider-02/lab/model-4", "/providers/provider-02/", "/models/lab/model-4/"];
  const unchangedPages = ["/entries/provider-03/lab/model-4", "/providers/provider-03/", "/models/lab/model-6/"];
  for (const path of changedPages) {
    const [before, after] = await Promise.all([render(path, firstData, firstNow), render(path, secondData, secondNow)]);
    expect(before.html, path).not.toBe(after.html);
    expect(before.markdown, path).not.toBe(after.markdown);
  }
  for (const path of unchangedPages) {
    const [before, after] = await Promise.all([render(path, firstData, firstNow), render(path, secondData, secondNow)]);
    expect(before.html, path).toBe(after.html);
    expect(before.markdown, path).toBe(after.markdown);
  }
}, 120_000);
