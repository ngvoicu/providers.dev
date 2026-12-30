// The Worker's own modules (scripts/lib/bundle-files.ts): what is packed of a publication, that the Worker's readers find
// every entry and every row in it, and what happens on files that do not belong together or are not whole.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { loadWorkerBundle, openBundle, packBundle, placeBundle, stalePlacement, verifyModules, WORKER_FILES, type WorkerModules } from "../scripts/lib/bundle-files.ts";
import { BUILD_FILES, readBuildMeta, readIndex, readV3Index } from "../scripts/lib/publication.ts";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { catalogRow } from "../src/core/catalog-row.ts";
import type { Summary } from "../src/core/entries.ts";
import { noticeText } from "../src/core/notice.ts";
import { queryRow } from "../src/core/query.ts";
import type { SummaryJSON } from "../src/core/v3/contract.ts";
import { browseIndex, type BrowseRow, type WorkerIndex, type WorkerRow } from "../src/core/v3/worker-index.ts";
import { siteWorker } from "../worker/app.ts";
import { fetchReturning, fixtureUpstream, ROOT, tempDataDir, v3Assets, writeAuthored } from "./helpers.ts";

let published: string;
let modules: WorkerModules;

beforeAll(async () => {
  const dataDir = tempDataDir();
  const upstream = fixtureUpstream();
  // A name whose length in characters is not its length in bytes: every row after it would be off.
  upstream["provider-02"]!.models["lab/model-4"]!.name = "Modèle 模型 🚀";
  await sync({ dataDir, fetch: fetchReturning(JSON.stringify(upstream)) });
  writeAuthored(dataDir);
  expect(publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-11-22T12:00:00Z"), v3: true }).errors).toEqual([]);
  published = join(dataDir, "published");
  modules = packBundle(published);
}, 60_000);

/** The fixture's publication after `edit` of one of its files, in a folder of its own. */
function edited(file: string, edit: (value: any) => void): string { // eslint-disable-line @typescript-eslint/no-explicit-any
  const dir = join(tempDataDir(), "published");
  cpSync(published, dir, { recursive: true });
  const value: unknown = JSON.parse(readFileSync(join(dir, file), "utf8"));
  edit(value);
  writeFileSync(join(dir, file), JSON.stringify(value));
  return dir;
}

/** The modules with the index as `edit` leaves it. */
function withIndex(edit: (index: any) => void): WorkerModules { // eslint-disable-line @typescript-eslint/no-explicit-any
  const index: unknown = JSON.parse(modules.index);
  edit(index);
  return { ...modules, index: JSON.stringify(index) };
}

/** The Worker over some modules, on the publication's v3 files. */
function asker(of: WorkerModules) {
  const { data, directory } = openBundle(of);
  const worker = siteWorker(() => data, directory);
  return (path: string, init?: RequestInit) => worker.fetch(new Request(`https://providers.dev${path}`, init), { ASSETS: v3Assets(published) });
}

/** A row by the published files alone: the full summary's query fields, the v3 summary's values over them. */
function expectedRow(full: Summary, summary: SummaryJSON): BrowseRow {
  return {
    ...queryRow(full),
    summary,
    name: summary.name,
    family: summary.family,
    canonical_id: summary.canonical_id,
    type: summary.type,
    origin: summary.origin,
    cache: summary.cache,
    release_date: summary.release_date,
    verified: summary.verified,
    changed: summary.changed,
    context: summary.limits.context,
    max_output: summary.limits.max_output,
    evaluation_count: summary.evaluation_count,
    price_in: summary.price.input,
    price_out: summary.price.output,
    safe: { differing: summary.source_conflicts, input_window: { value: summary.limits.input_window } },
    cache_management: summary.cache_management,
  };
}

const withoutPlace = ({ at: _at, bytes: _bytes, ...row }: WorkerRow): BrowseRow => row;

/** Places a publication and holds everything placed against its files. */
function checkPlacement(from: string): void {
  const generated = join(tempDataDir(), "generated");
  placeBundle(from, generated);
  expect(readdirSync(generated).sort()).toEqual(["catalog.bin", "index.txt", "publication.txt", "v3-meta.txt"]);
  expect(readFileSync(join(generated, "v3-meta.txt")).equals(readFileSync(join(from, "v3", "meta.json")))).toBe(true);
  const meta = readBuildMeta(from);
  expect(readFileSync(join(generated, "publication.txt"), "utf8")).toBe(JSON.stringify({
    meta: { dataset_version: meta.dataset_version, generated_at: meta.generated_at, upstream: { fetched_at: meta.upstream.fetched_at } },
    notice: noticeText(meta),
  }));

  const summaries = new Map(readV3Index(from).entries.map((summary) => [`${summary.provider}/${summary.model}`, summary]));
  const entries = readIndex(from).entries.sort((a, b) => (a.provider === b.provider ? (a.model < b.model ? -1 : 1) : a.provider < b.provider ? -1 : 1));
  const { data, directory } = loadWorkerBundle(generated);
  const { rows } = directory.catalog()!;
  expect(rows.map((row) => row.ref)).toEqual(entries.map((entry) => entry.ref));
  expect(summaries.size).toBe(rows.length);
  // The build's own pages join the same rows without the Worker's places.
  const browsed = browseIndex(readV3Index(from), entries.map(queryRow)).rows;
  const decoder = new TextDecoder();
  let end = 0;
  for (const [i, entry] of entries.entries()) {
    const row = rows[i]!;
    const summary = summaries.get(entry.ref)!;
    expect(withoutPlace(row), entry.ref).toEqual(expectedRow(entry, summary));
    expect(browsed[i], entry.ref).toEqual(withoutPlace(row));
    expect(JSON.stringify(row.summary), entry.ref).toBe(JSON.stringify(summary));
    const text = JSON.stringify(catalogRow(entry));
    expect([row.at, row.bytes], entry.ref).toEqual([end, Buffer.byteLength(text)]);
    expect(decoder.decode(data.slice(row)!) === text, entry.ref).toBe(true);
    end += row.bytes;
  }
  expect(readFileSync(join(generated, "catalog.bin")).byteLength).toBe(end);
}

describe("the Worker's modules", () => {
  it("are four, with every entry and its row as the publication has them", () => {
    checkPlacement(published);
  }, 60_000);

  const live = join(ROOT, "data", "published");
  it.skipIf(!existsSync(join(live, "v3", "index.json")))("are four on data/published/ too, with every entry and its row as it has them", () => {
    checkPlacement(live);
  }, 60_000);

  it("are read from the index, the build meta and the v3 meta and index alone", () => {
    const only = join(tempDataDir(), "published");
    for (const file of [BUILD_FILES.index, BUILD_FILES.meta, "v3/meta.json", "v3/index.json"]) {
      mkdirSync(dirname(join(only, file)), { recursive: true });
      cpSync(join(published, file), join(only, file));
    }
    expect(packBundle(only)).toEqual(modules);
  });
});

describe("files that do not belong together", () => {
  it("are not packed: another publication, contract or import", () => {
    for (const [file, edit, message] of [
      [BUILD_FILES.index, (index) => { index.dataset_version = "0000000000000000"; }, "The publication is mixed: the index is of 0000000000000000"],
      [BUILD_FILES.index, (index) => { index.upstream_fetched_at = "2026-01-01T00:00:00.000Z"; }, "the index has the models.dev import of 2026-01-01T00:00:00.000Z"],
      ["v3/meta.json", (meta) => { meta.generated_at = "2026-11-13T12:00:00.000Z"; }, "The publication is mixed: the v3 meta is of"],
      ["v3/meta.json", (meta) => { meta.sources.models.fetched_at = "2026-01-01T00:00:00.000Z"; }, "the v3 meta has the models.dev import of 2026-01-01T00:00:00.000Z"],
      ["v3/index.json", (index) => { index.meta.dataset_version = "0000000000000000"; }, "The publication is mixed: the v3 index is of 0000000000000000"],
      ["v3/index.json", (index) => { index.meta.contract_version = 2; }, "the v3 index is of contract 2, not 3."],
    ] as [string, (value: any) => void, string][]) { // eslint-disable-line @typescript-eslint/no-explicit-any
      expect(() => packBundle(edited(file, edit)), message).toThrow(message);
    }
  });

  it("are not packed: an entry missing on either side, twice on either side, or with another access", () => {
    const { ref } = readIndex(published).entries[0]!;
    for (const [file, edit, message] of [
      [BUILD_FILES.index, (index) => { index.entries.shift(); }, `missing in the index: ${ref} (1 in all)`],
      [BUILD_FILES.index, (index) => { index.entries.push(index.entries[0]); }, `Missing v3 summary ${ref}, or the index has the entry twice.`],
      ["v3/index.json", (index) => { index.entries = index.entries.filter((entry: SummaryJSON) => `${entry.provider}/${entry.model}` !== ref); }, `Missing v3 summary ${ref}`],
      ["v3/index.json", (index) => { index.entries.push(index.entries[0]); }, "The v3 index has 1 entries twice."],
      [BUILD_FILES.index, (index) => { index.entries[0].access = "other"; }, `Entry access mismatch for ${ref}: index=other`],
    ] as [string, (value: any) => void, string][]) { // eslint-disable-line @typescript-eslint/no-explicit-any
      expect(() => packBundle(edited(file, edit)), message).toThrow(message);
    }
  });

  it("leave the placed folder as it was, and nothing beside it", () => {
    const parent = tempDataDir();
    const generated = join(parent, "generated");
    placeBundle(published, generated);
    const before = readFileSync(join(generated, "index.txt"), "utf8");
    expect(() => placeBundle(edited("v3/index.json", (index) => { index.entries.pop(); }), generated)).toThrow("Missing v3 summary");
    expect(readdirSync(parent)).toEqual(["generated"]);
    expect(readFileSync(join(generated, "index.txt"), "utf8")).toBe(before);
  });
});

describe("modules before they are placed", () => {
  it("must give the Worker its index, and each row where the index says", () => {
    expect(() => verifyModules(modules)).not.toThrow();
    const first = openBundle(modules).directory.catalog()!.rows[0]!;
    const longer = new Uint8Array([...modules.catalog, 32]);
    expect(() => verifyModules({ ...modules, index: "{" })).toThrow("The Worker cannot read its own index.");
    expect(() => verifyModules({ ...modules, catalog: modules.catalog.subarray(0, 5) })).toThrow(`The row of ${first.ref} is not where`);
    expect(() => verifyModules({ ...modules, catalog: longer })).toThrow(`The rows end at byte ${modules.catalog.byteLength}, their file at ${longer.byteLength}.`);
    // Two rows of one length, each with the other's place.
    expect(() => verifyModules(withIndex((index) => { [index.entries[0], index.entries[1]] = [index.entries[1], index.entries[0]]; }))).toThrow("is not where the Worker's index says.");
    expect(() => verifyModules({ ...modules, publication: modules.publication.replace(readIndex(published).dataset_version, "0000000000000000") })).toThrow("The publication is mixed");
  });
});

describe("a placed folder beside a publication", () => {
  it("is stale where a deploy would serve another publication than the pages'", () => {
    const generated = join(tempDataDir(), "generated");
    placeBundle(published, generated);
    expect(stalePlacement(published, generated)).toBeNull();
    // The same data published again, an hour later: the rows are the same, and every file that names the publication is not.
    const later = tempDataDir();
    cpSync(dirname(published), later, { recursive: true });
    expect(publish({ dataDir: later, rootDir: ROOT, now: () => new Date("2026-11-22T13:00:00Z"), v3: true }).errors).toEqual([]);
    expect(stalePlacement(join(later, "published"), generated)).toMatch(/was not placed from the publication in .* at 2026-11-22T13:00:00\.000Z\): publication\.txt, index\.txt, v3-meta\.txt missing or of another one\. Run `npm run data` again\.$/);
    expect(stalePlacement(edited("v3/meta.json", (meta) => { meta.counts.entries += 1; }), generated)).toContain(": v3-meta.txt missing or of another one.");
    for (const name of Object.values(WORKER_FILES)) {
      const placed = readFileSync(join(generated, name));
      for (const content of [placed.subarray(0, 5), Buffer.concat([placed, Buffer.from(" ")])]) {
        writeFileSync(join(generated, name), content);
        expect(stalePlacement(published, generated), name).toContain(`: ${name} missing or of another one.`);
      }
      rmSync(join(generated, name));
      expect(stalePlacement(published, generated), name).toContain(`: ${name} missing or of another one.`);
      writeFileSync(join(generated, name), placed);
    }
    expect(stalePlacement(published, generated)).toBeNull();
    expect(stalePlacement(published, join(tempDataDir(), "generated"))).toContain(": publication.txt, catalog.bin, index.txt, v3-meta.txt missing or of another one.");
  });

  it("is stale where only the rows are of another publication, each as long as its own", () => {
    const generated = join(tempDataDir(), "generated");
    placeBundle(published, generated);
    const rows = readFileSync(join(generated, "catalog.bin"), "utf8");
    const foreign = rows.replace('"release_date":"2026-01-01"', '"release_date":"2026-01-02"');
    expect([foreign === rows, foreign.length]).toEqual([false, rows.length]);
    writeFileSync(join(generated, "catalog.bin"), foreign);
    // Every row is where the index says, so the Worker would answer from them.
    expect(() => verifyModules({ ...modules, catalog: readFileSync(join(generated, "catalog.bin")) })).not.toThrow();
    expect(stalePlacement(published, generated)).toContain(": catalog.bin missing or of another one.");
  });
});

describe("the Worker on an index that cannot answer for its publication", () => {
  const broken: [string, () => WorkerModules][] = [
    ["none", () => ({ ...modules, index: "" })],
    ["malformed JSON", () => ({ ...modules, index: "{not-json" })],
    ["another version", () => withIndex((index) => { index.v = 2; })],
    ["no version", () => withIndex((index) => { delete index.v; })],
    ["no extra", () => withIndex((index) => { delete index.extra; })],
    ["an extra too few", () => withIndex((index) => { index.extra.pop(); })],
    ["another dataset", () => withIndex((index) => { index.meta.dataset_version = "0000000000000000"; })],
    ["another publication of the same dataset", () => withIndex((index) => { index.meta.generated_at = "2026-11-13T12:00:00.000Z"; })],
    ["the v3 index itself", () => ({ ...modules, index: readFileSync(join(published, "v3", "index.json"), "utf8") })],
  ];

  it.each(broken)("answers 503 on the entries, never kept, and the rest as before: %s", async (_label, of) => {
    const ask = asker(of());
    for (const route of ["/api/v3/entries", "/_catalog/entries"]) {
      const response = await ask(route);
      expect([route, response.status, response.headers.get("Cache-Control")]).toEqual([route, 503, "no-store"]);
      expect(response.headers.get("Retry-After"), route).toBeTruthy();
      expect(await response.json(), route).toMatchObject({ error: { code: "snapshot_incomplete" } });
    }
    for (const route of ["/api/v3/meta", "/api/v3/readings/provider-02", "/api/v3/planning", "/data/NOTICE.txt"]) expect([route, (await ask(route)).status]).toEqual([route, 200]);
  });

  it("answers 503 on every route of the publication, GET and HEAD, where its v3 meta is of another", async () => {
    const other = "0000000000000000";
    const renamed = (text: string): string => text.replace(readIndex(published).dataset_version, other);
    for (const of of [{ ...modules, publication: renamed(modules.publication) }, { ...modules, v3Meta: renamed(modules.v3Meta), index: renamed(modules.index) }]) {
      // The index is of the v3 meta: only the publication's own name tells them apart.
      expect(openBundle(of).directory.catalog()).not.toBeNull();
      const ask = asker(of);
      for (const route of ["/api/v3/meta", "/api/v3/entries", "/api/v3/readings/provider-02", "/_catalog/entries", "/_catalog/entries?limit=1"]) {
        for (const method of ["GET", "HEAD"]) {
          const response = await ask(route, { method });
          expect([route, method, response.status, response.headers.get("Cache-Control")]).toEqual([route, method, 503, "no-store"]);
          expect(response.headers.get("Retry-After"), route).toBeTruthy();
          const text = await response.text();
          if (method === "HEAD") expect(text).toBe("");
          else expect(JSON.parse(text), route).toMatchObject({ error: { code: "snapshot_incomplete" } });
        }
      }
    }
  });

  it.each(broken.slice(1))("decodes it only once: %s", (_label, of) => {
    const { index, v3Meta, publication, catalog } = of();
    const { directory } = openBundle({ index, v3Meta, publication, catalog });
    const parse = vi.spyOn(JSON, "parse");
    try {
      for (let i = 0; i < 3; i++) expect(directory.catalog()).toBeNull();
      expect(parse.mock.calls.filter(([text]) => text === index)).toHaveLength(1);
    } finally {
      parse.mockRestore();
    }
  });

  it("decodes a good one once too", () => {
    const { directory } = openBundle(modules);
    expect(directory.catalog()).toBe(directory.catalog());
  });
});

describe("the Worker on a row that catalog.bin does not hold", () => {
  const places: [string, (extra: WorkerIndex["extra"][number]) => [unknown, unknown]][] = [
    ["past the end", ([, , , , , , , bytes]) => [modules.catalog.byteLength - bytes + 1, bytes]],
    ["before the start", ([, , , , , , , bytes]) => [-1, bytes]],
    ["no bytes", ([, , , , , , at]) => [at, 0]],
    ["fewer than none", ([, , , , , , at]) => [at, -5]],
    ["half a byte", ([, , , , , , at, bytes]) => [at, bytes - 0.5]],
    ["no number", ([, , , , , , at]) => [at, null]],
  ];

  it.each(places)("answers 503, to HEAD and a conditional request too: %s", async (_label, place) => {
    const good = asker(modules);
    const path = "/_catalog/entries?limit=1";
    const etag = (await good(path)).headers.get("ETag")!;
    expect((await good(path, { headers: { "If-None-Match": etag } })).status).toBe(304);
    const ask = asker(withIndex((index) => { index.extra[0].splice(6, 2, ...place(index.extra[0])); }));
    for (const init of [{}, { method: "HEAD" }, { headers: { "If-None-Match": etag } }]) {
      const response = await ask(path, init);
      expect([init, response.status, response.headers.get("Cache-Control"), response.headers.get("ETag")]).toEqual([init, 503, "no-store", null]);
    }
    // The v3 entries need no row of the table, and neither does a page of the table without that entry.
    expect((await ask("/api/v3/entries?limit=1")).status).toBe(200);
    expect((await ask("/_catalog/entries?limit=1&offset=1")).status).toBe(200);
  });

  it("answers 503 where the file is cut short", async () => {
    const ask = asker({ ...modules, catalog: modules.catalog.subarray(0, 5) });
    expect((await ask("/_catalog/entries?limit=1")).status).toBe(503);
  });
});

it("names the files of worker/generated/ as the Worker imports them", () => {
  const imported = ["index.ts", "bundle.ts"].flatMap((file) => [...readFileSync(join(ROOT, "worker", file), "utf8").matchAll(/from "\.\/generated\/([^"]+)"/g)].map((match) => match[1]!));
  expect(imported.sort()).toEqual(Object.values(WORKER_FILES).sort());
});
