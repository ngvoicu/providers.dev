// The read-back of a staged publication (scripts/lib/publish/verify.ts): what is not whole, or of two publications,
// never replaces the last one. And where a publication keeps its files, with nothing of the layout before it.
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { publicationRoot } from "../scripts/lib/publication.ts";
import { publish } from "../scripts/lib/publish.ts";
import { verifyPublication } from "../scripts/lib/publish/verify.ts";
import { sync } from "../scripts/lib/sync.ts";
import { fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";

/** What happens to a staged publication before the build reads it back. */
const staged = vi.hoisted(() => ({ change: null as ((dir: string) => void) | null }));
vi.mock("../scripts/lib/publish/verify.ts", async (original) => {
  const real = await original<{ verifyPublication: typeof verifyPublication }>();
  return { verifyPublication: (dir: string, v3: boolean) => { staged.change?.(dir); real.verifyPublication(dir, v3); } };
});
afterEach(() => { staged.change = null; });

const RUN = "2026-12-01-openai-api-gpt-6.2-astra";
let dataDir: string;
let published: string;
const build = () => publish({ dataDir, rootDir: ROOT, now: () => new Date("2026-11-22T12:00:00Z"), v3: true });

beforeAll(async () => {
  dataDir = tempDataDir();
  await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
  writeAuthored(dataDir);
  mkdirSync(join(dataDir, "sources"), { recursive: true });
  cpSync(join(ROOT, "tests", "fixtures", "workday.json"), join(dataDir, "sources", "workday.json"));
  expect(build().errors).toEqual([]);
  published = join(dataDir, "published");
}, 60_000);

type Change = (dir: string) => void;
const edit = (file: string, change: (value: any) => void): Change => (dir) => { // eslint-disable-line @typescript-eslint/no-explicit-any
  const value: unknown = JSON.parse(readFileSync(join(dir, file), "utf8"));
  change(value);
  writeFileSync(join(dir, file), JSON.stringify(value));
};
const remove = (file: string): Change => (dir) => rmSync(join(dir, file));
const write = (file: string, text: string): Change => (dir) => { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text); };
const truncate = (file: string): Change => (dir) => { const text = readFileSync(join(dir, file)); writeFileSync(join(dir, file), text.subarray(0, text.length / 2)); };

/** The fixture's publication after `change`, in a folder of its own. */
function changed(change: Change): string {
  const dir = join(tempDataDir(), "published");
  cpSync(published, dir, { recursive: true });
  change(dir);
  return dir;
}

const OTHER = "0000000000000000";
const BENCHMARKS = "assets/data/benchmarks";
const broken: [string, Change, string][] = [
  ["a truncated catalog", truncate("build/catalog.json"), "build/catalog.json, which is not valid JSON."],
  ["no listings", remove("build/listings.json"), "build/listings.json, which is not there."],
  ["an index of another dataset", edit("build/index.json", (index) => { index.dataset_version = OTHER; }), `The publication is mixed: the index is of ${OTHER}`],
  ["a meta of another time", edit("build/meta.json", (meta) => { meta.generated_at = "2026-11-21T12:00:00.000Z"; }), "The publication is mixed: the index is of"],
  ["an entry the catalog lacks", edit("build/catalog.json", (catalog) => { delete catalog["provider-02"].models["lab/model-4"]; }), "The entry provider-02/lab/model-4 is in the index and not in the catalog."],
  ["an entry the index lacks", edit("build/index.json", (index) => { index.entries.splice(index.entries.findIndex((entry: { ref: string }) => entry.ref === "provider-02/lab/model-4"), 1); }), "The entry provider-02/lab/model-4 is in the catalog and not in the index."],
  ["an entry the index has twice", edit("build/index.json", (index) => { index.entries.push(index.entries[0]); }), "the index has the same entry twice."],
  ["a provider the index lacks", edit("build/index.json", (index) => { index.providers = index.providers.filter(({ id }: { id: string }) => id !== "provider-02"); }), "The provider provider-02 is in the catalog and not in the index."],
  ["a listing left out", edit("build/listings.json", (listings) => { listings.pop(); }), "listings, their file holds"],
  ["a listing without its models", edit("build/listings.json", (listings) => { listings[0].models = null; }), "models and holds none."],
  ["a listing with a model too few", edit("build/listings.json", (listings) => { listings[0].models.pop(); }), "The listing of "],
  ["no licence", remove("assets/data/LICENSE-pi.txt"), "The file /data/LICENSE-pi.txt is in the list of what the site serves and not in assets/."],
  ["a file the site does not serve", write("assets/data/meta.json", "{}"), "The file /data/meta.json is in assets/ and not in the list of what the site serves."],
  ["no file of a run", remove(`${BENCHMARKS}/working-day/runs/${RUN}.json`), `The file /data/benchmarks/working-day/runs/${RUN}.json is in the list of what the site serves and not in assets/.`],
  ["another run in a run's file", edit(`${BENCHMARKS}/working-day/runs/${RUN}.json`, (run) => { run.id = "another"; }), `The file /data/benchmarks/working-day/runs/${RUN}.json is of another run or scenario.`],
  ["another scenario in a scenario's file", edit(`${BENCHMARKS}/working-day/scenarios/1.0.json`, (scenario) => { scenario.version = "2.0"; }), "is of another run or scenario."],
  ["a v3 meta of another dataset", edit("v3/meta.json", (meta) => { meta.dataset_version = OTHER; }), `The publication is mixed: the v3 meta is of ${OTHER}`],
  ["a v3 index of another contract", edit("v3/index.json", (index) => { index.meta.contract_version = 2; }), "the v3 index is of contract 2, not 3."],
  ["an entry the v3 index lacks", edit("v3/index.json", (index) => { index.entries.pop(); }), "is in the index and not in the v3 index."],
  ["a provider the v3 directory lacks", edit("v3/meta.json", (meta) => { meta.directory.providers.pop(); }), "is in the catalog and the listings and not in the v3 directory."],
  ["no readings of a provider", remove("v3/readings/provider-02.json"), "v3/readings/provider-02.json, which is not there."],
  ["readings of another dataset", edit("v3/readings/provider-02.json", (readings) => { readings.meta.dataset_version = OTHER; }), "The publication is mixed: the file of provider-02's v3 readings is of"],
  ["a planning file of another dataset", edit("v3/planning.json", (planning) => { planning.meta.dataset_version = OTHER; }), `The publication is mixed: the v3 planning file is of ${OTHER}`],
  ["a planning file of another contract", edit("v3/planning.json", (planning) => { planning.meta.contract_version = 2; }), "the v3 planning file is of contract 2, not 3."],
];

describe("a publication read back", () => {
  it("is taken as the build wrote it, with v3 and without", () => {
    expect(() => verifyPublication(published, true)).not.toThrow();
    const without = changed((dir) => rmSync(join(dir, "v3"), { recursive: true }));
    expect(() => verifyPublication(without, false)).not.toThrow();
    expect(() => verifyPublication(without, true)).toThrow("v3/meta.json, which is not there.");
  });

  it.each(broken)("is refused with %s", (_name, change, message) => {
    expect(() => verifyPublication(changed(change), true)).toThrow(message);
  });

  it("is refused with any one file of v3/ missing or cut short", () => {
    const files = readdirSync(join(published, "v3"), { recursive: true, withFileTypes: true }).filter((file) => file.isFile()).map((file) => relative(published, join(file.parentPath, file.name)));
    expect(files).toEqual(expect.arrayContaining(["meta", "index", "planning", "openapi", "withheld", "promotion-notes", "cache-reasons", "replaced-by"].map((name) => `v3/${name}.json`)));
    const dir = changed(() => {});
    for (const file of files) {
      const whole = readFileSync(join(dir, file));
      truncate(file)(dir);
      expect(() => verifyPublication(dir, true), file).toThrow(`${file}, which is not valid JSON.`);
      remove(file)(dir);
      expect(() => verifyPublication(dir, true), file).toThrow(`${file}, which is not there.`);
      writeFileSync(join(dir, file), whole);
    }
    expect(() => verifyPublication(dir, true)).not.toThrow();
  });

  it("leaves the last publication where it was, and nothing beside it, where the new one is refused", () => {
    const files = (): Map<string, string> => new Map(readdirSync(published, { recursive: true, withFileTypes: true }).filter((file) => file.isFile()).map((file) => [join(file.parentPath, file.name), readFileSync(join(file.parentPath, file.name), "utf8")]));
    const before = files();
    for (const change of [truncate("build/catalog.json"), edit("build/index.json", (index) => { index.dataset_version = OTHER; })]) {
      staged.change = change;
      const report = build();
      expect(report.ok).toBe(false);
      expect(report.errors).toEqual([expect.stringMatching(/^Writing the snapshot failed: /)]);
      expect(files()).toEqual(before);
      expect(readdirSync(dataDir).filter((name) => name.startsWith("published"))).toEqual(["published"]);
    }
  });
});

describe("the files of a publication", () => {
  it("are the build's four, the ones the site serves, and v3's; a build over the layout before leaves none of it", () => {
    mkdirSync(join(published, "site", "data"), { recursive: true });
    writeFileSync(join(published, "site", "api.json"), "{}");
    mkdirSync(join(published, "bundle"));
    expect(build().errors).toEqual([]);
    expect(readdirSync(published).sort()).toEqual(["assets", "build", "v3"]);
    expect(readdirSync(join(published, "build")).sort()).toEqual(["catalog.json", "index.json", "listings.json", "meta.json"]);
    const assets = readdirSync(join(published, "assets"), { recursive: true, withFileTypes: true }).filter((file) => file.isFile()).map((file) => file.name);
    expect(assets.sort()).toEqual(["1.0.json", `${RUN}.json`, "LICENSE-models.dev.txt", "LICENSE-pi.txt", "working-day.json"]);
  });

  it("are not taken from the layout before: a folder of it is no publication", () => {
    const old = changed((dir) => { cpSync(join(dir, "build"), join(dir, "site", "data"), { recursive: true }); rmSync(join(dir, "build"), { recursive: true }); });
    expect(publicationRoot(old)).toBeNull();
    expect(() => verifyPublication(old, true)).toThrow("build/meta.json, which is not there. Run `npm run data`.");
  });
});
