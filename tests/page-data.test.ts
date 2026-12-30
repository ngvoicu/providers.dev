// What the pages are made from (scripts/lib/page-data.ts), on the fixture's publication: the order of its lists, and
// what happens on a publication that is not whole. The build stops there and says what is wrong with it.
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadPageData, publicationDeps } from "../scripts/lib/page-data.ts";
import { loadProofDataset } from "../scripts/lib/proof-dataset.ts";
import { BUILD_FILES } from "../scripts/lib/publication.ts";
import { buildSite, tempDataDir } from "./helpers.ts";
import { initPagesFixture, now, type PagesFixture } from "./pages-fixtures.ts";

let fixture: PagesFixture;
let published: string;

beforeAll(async () => {
  fixture = await initPagesFixture();
  published = join(fixture.dataDir, "published");
});

/** The fixture's publication after `change`, in a folder of its own. */
function changed(change: (dir: string) => void): string {
  const dir = join(tempDataDir(), "published");
  cpSync(published, dir, { recursive: true });
  change(dir);
  return dir;
}
const without = (file: string): string => changed((dir) => rmSync(join(dir, file)));
const edited = (file: string, edit: (value: any) => void): string => changed((dir) => { // eslint-disable-line @typescript-eslint/no-explicit-any
  const value: unknown = JSON.parse(readFileSync(join(dir, file), "utf8"));
  edit(value);
  writeFileSync(join(dir, file), JSON.stringify(value));
});
const load = (dir: string) => loadPageData(dir, dir);

describe("the lists of a publication", () => {
  it("are the providers by name, the entries by provider and model, and the models with the most entries first", () => {
    const { data } = fixture;
    const names = [...data.providers.values()].map((provider) => provider.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    expect(data.providers.size).toBe(data.index.providers.length);
    const refs = [...data.summaries.values()].map(({ provider, model }) => [provider, model] as const);
    expect(refs).toEqual([...refs].sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1)));
    expect(data.summaries.size).toBe(data.index.entries.length);
    expect([...data.entriesOf.values()].flat()).toEqual([...data.summaries.values()]);
    const counts = [...data.models.values()].map((model) => model.entry_count);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
  });

  it("have no run or scenario for an id that is none, a path among them", () => {
    for (const id of ["none", "", "../working-day", "../../index", "%2e%2e/index"]) expect([id, fixture.data.run(id), fixture.data.scenario(id)]).toEqual([id, null, null]);
  });
});

describe("a publication that is not whole", () => {
  it("is not read at all where a file every page needs is missing, is no JSON, or is of another publication", () => {
    for (const file of [BUILD_FILES.meta, BUILD_FILES.index, "v3/meta.json"]) {
      expect(() => load(without(file)), file).toThrow(`${file}, which is not there.`);
      expect(() => load(changed((dir) => writeFileSync(join(dir, file), "{"))), file).toThrow(`${file}, which is not valid JSON.`);
    }
    expect(() => load(edited(BUILD_FILES.index, (index) => { index.dataset_version = "0000000000000000"; }))).toThrow("The publication is mixed: the index is of 0000000000000000");
    expect(() => load(edited("v3/meta.json", (meta) => { meta.generated_at = "2026-11-13T12:00:00.000Z"; }))).toThrow("The publication is mixed: the v3 meta is of");
    expect(() => load(edited("v3/meta.json", (meta) => { meta.contract_version = 2; }))).toThrow("The publication is mixed: the v3 meta is of contract 2, not 3.");
  });

  it("fails at the first page that needs what it lacks, and is never taken for one that has less in it", () => {
    const summary = fixture.data.summaries.get("provider-02/lab/model-4")!;
    const noCatalog = load(without(BUILD_FILES.catalog));
    for (const read of [() => noCatalog.entry(summary), () => noCatalog.corrections(), () => noCatalog.evaluations()]) expect(read).toThrow("build/catalog.json, which is not there.");
    expect(() => load(edited(BUILD_FILES.catalog, (catalog) => { delete catalog["provider-02"].models["lab/model-4"]; })).entry(summary)).toThrow("provider-02/lab/model-4 is in the index and not in the catalog.");
    // A provider in no list has no listing; without the lists' file, none is taken for one that has none.
    expect(() => load(without(BUILD_FILES.listings)).listing("added-login")).toThrow("build/listings.json, which is not there.");
    expect(fixture.data.listing("added-login")).toBeNull();
    expect(() => load(without("v3/index.json")).browse()).toThrow("v3/index.json, which is not there.");
    expect(() => load(edited("v3/index.json", (index) => { index.meta.dataset_version = "0000000000000000"; })).browse()).toThrow("The publication is mixed: the v3 index is of");
    expect(() => load(edited("v3/index.json", (index) => { index.meta.contract_version = 2; })).browse()).toThrow("The publication is mixed: the v3 index is of contract 2, not 3.");
    expect(() => load(without("v3/openapi.json")).openapi()).toThrow("v3/openapi.json, which is not there.");
    expect(() => load(without("v3/readings/provider-02.json")).readings("provider-02")).toThrow("readings/provider-02.json, which is not there.");
    expect(() => load(edited("v3/readings/provider-02.json", (readings) => { readings.meta.dataset_version = "0000000000000000"; })).readings("provider-02")).toThrow("The publication is mixed: the file of provider-02's v3 readings is of");
    expect(() => load(edited("v3/readings/provider-02.json", (readings) => { readings.meta.contract_version = 2; })).readings("provider-02")).toThrow("The publication is mixed: the file of provider-02's v3 readings is of contract 2, not 3.");
    for (const id of ["no-provider", "../index"]) expect(() => fixture.data.readings(id)).toThrow(`no v3 readings of ${id}.`);
    expect(() => load(published).document("methodology")).toThrow("reference-content/docs/methodology.json, which is not there.");
  });

  it("is not built without the build's own notes: a page would leave out what they say", () => {
    for (const file of ["v3/promotion-notes.json", "v3/withheld.json"]) {
      expect(() => publicationDeps(without(file), tempDataDir(), null), file).toThrow(`${file}, which is not there.`);
      expect(() => publicationDeps(changed((dir) => writeFileSync(join(dir, file), "{")), tempDataDir(), null), file).toThrow(`${file}, which is not valid JSON.`);
    }
  });

  it("stops the build at the page, with the reason", async () => {
    const failed = await buildSite(without("v3/readings/provider-02.json"), tempDataDir(), { now }).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(Error);
    expect((failed as Error).message).toMatch(/^The page \/entries\/provider-02\/\S+ answered 503\.$/);
    expect(((failed as Error).cause as Error).message).toContain("readings/provider-02.json, which is not there.");
  }, 60_000);
});

describe("the proof's dataset", () => {
  it("is the same of the catalog and the v3 index a build has parsed, whose files are then not read again", () => {
    const { catalog, v3Index } = load(published);
    const unread = changed((dir) => { for (const file of [BUILD_FILES.catalog, "v3/index.json"]) writeFileSync(join(dir, file), "not read"); });
    const dataset = loadProofDataset(unread, { devinCheck: null, catalog: catalog(), v3Index: v3Index() });
    expect([...dataset.entries]).toHaveLength(fixture.data.index.entries.length);
    expect(dataset).toEqual(loadProofDataset(published, { devinCheck: null }));
  });
});
