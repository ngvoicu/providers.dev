// The listings (src/core/listings.ts; Provimux's model-lists.md, sections 4.1 and 4.4): every source's list, each model
// once with the lists that name it (since 1.6.0), each field from the first source that states it, every key on every
// object.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { describe, expect, it } from "vitest";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import { ListingSchema } from "../src/core/contract.ts";
import { ChangedLedger } from "../src/core/changed.ts";
import { buildListings, kinds, LISTED_PAGE, type Listing, type ListingModel, type ListingsInput } from "../src/core/listings.ts";
import { matchPi, piLists, type PiCatalog, type PiModel } from "../src/core/pi.ts";
import { AuthoredListing, type Catalog, type ListedModel, type PublishedModel } from "../src/core/schema.ts";
import { fetchReturning, fixtureUpstream, ROOT, tempDataDir, writeAuthored } from "./helpers.ts";

const evidence = [{ kind: "documented" as const, url: "https://example.com/models", date: "2026-11-20" }];

/** A published entry: the models.dev fields given, and a providers_dev record with what the listings read. */
function entry(id: string, fields: Record<string, unknown> = {}, own: { origin?: "upstream" | "added"; provenance?: { path: string; op: "set" | "unknown" | "delete" }[]; inherited?: { from: string; fields: string[] }; measured?: number } = {}): PublishedModel {
  const limits = { input_window: { measured_tokens: own.measured ?? null } };
  return { id, name: `Name of ${id}`, ...fields, providers_dev: { origin: own.origin ?? "upstream", provenance: own.provenance ?? [], inherited: own.inherited ?? null, limits, changed: { "models.dev": null, "providers.dev": null, "pi.dev": null } } } as unknown as PublishedModel;
}
function catalogOf(providers: Record<string, PublishedModel[]>): Catalog {
  return Object.fromEntries(Object.entries(providers).map(([id, models]) => [id, { id, name: id, models: Object.fromEntries(models.map((model) => [model.id, model])) }])) as unknown as Catalog;
}
const build = (input: Partial<ListingsInput> & { catalog: Catalog }) => buildListings({ upstreamDate: "2026-11-21", authored: [], excluded: [], ...input });
const modelOf = (models: ListingModel[] | null, id: string): ListingModel => models!.find((model) => model.id === id)!;

describe("the models of a listing: every source's list, each model once, with the lists that name it (1.6.0)", () => {
  const catalog = catalogOf({ p: [entry("a", { limit: { context: 1000 } }), entry("b")], q: [entry("c")], r: [entry("own", {}, { origin: "added" })] });
  const listed = { providers: { p: { date: "2026-11-22", client: "provimux", models: [{ id: "new" }, { id: "a" }] } } };
  const pi = { date: "2026-11-20", lists: [{ provider: "q", pi_provider: "q", models: [{ id: "only-pi", pi_model: "only-pi", name: "Only pi", context_window: 5, max_output: 0, input: ["text"], reasoning: false }] }, { provider: "r", pi_provider: "r2", models: [{ id: "x", pi_model: "x", name: "X", context_window: 0, max_output: 0, input: [], reasoning: true }] }] };
  const authored = [AuthoredListing.parse({ provider: "q", list: { models: ["c", "authored-only"], reason: "The vendor's page lists two.", evidence } })];
  const { listings, issues } = build({ catalog, listed, pi, authored });
  const of = (id: string) => listings.find((listing) => listing.provider === id)!;
  const ids = (id: string) => of(id).models!.map((model) => [model.id, model.listed_by]);

  it("discovery plus models.dev, where discovery lacks one model: the model stays, listed by models.dev, after the discovery's own", () => {
    expect(of("p")).toMatchObject({
      basis: "listed", listed_at: "2026-11-22", client: "provimux", client_label: "provimux", model_count: 3,
      lists: { listed: { listed_at: "2026-11-22", model_count: 2 }, "providers.dev": null, "models.dev": { listed_at: "2026-11-21", model_count: 2 }, "pi.dev": null },
      evidence: [{ kind: "listed", url: LISTED_PAGE, date: "2026-11-22", note: null }],
    });
    expect(ids("p")).toEqual([["new", ["listed"]], ["a", ["listed", "models.dev"]], ["b", ["models.dev"]]]);
    // b keeps everything models.dev states of it, and its entry.
    expect(modelOf(of("p").models, "b")).toMatchObject({ entry: { provider: "p", model: "b" }, name: "Name of b", sources: { name: "models.dev" } });
  });

  it("a listed model without an entry is listed with entry null; one with an entry names it and takes its fields after the discovery's", () => {
    // No source names it: its name is its id, from the list (no name is taken from the discovery file).
    expect(modelOf(of("p").models, "new")).toMatchObject({ entry: null, canonical: null, name: "new", context_window: null, sources: { name: "listed" } });
    expect(modelOf(of("p").models, "a")).toMatchObject({ entry: { provider: "p", model: "a" }, name: "Name of a", context_window: 1000, sources: { name: "models.dev", context_window: "models.dev" } });
  });

  it("an authored list, models.dev's entries and pi's models together: the authored list first, basis providers.dev", () => {
    expect(of("q")).toMatchObject({ basis: "providers.dev", listed_at: "2026-11-20", client: null, model_count: 3, lists: { listed: null, "providers.dev": { listed_at: "2026-11-20", model_count: 2 }, "models.dev": { listed_at: "2026-11-21", model_count: 1 }, "pi.dev": { listed_at: "2026-11-20", model_count: 1 } } });
    expect(ids("q")).toEqual([["c", ["providers.dev", "models.dev"]], ["authored-only", ["providers.dev"]], ["only-pi", ["pi.dev"]]]);
    // A model only a list names is named by its id, from that list.
    expect(modelOf(of("q").models, "authored-only")).toMatchObject({ name: "authored-only", sources: { name: "providers.dev" } });
    expect(issues).toEqual([]);
  });

  it("a provider with only pi.dev: pi's models, basis pi.dev, the import's date and no evidence", () => {
    // r has only an added entry: no models.dev list, so pi's alone.
    expect(of("r")).toMatchObject({ basis: "pi.dev", listed_at: "2026-11-20", evidence: [], model_count: 1, lists: { listed: null, "providers.dev": null, "models.dev": null, "pi.dev": { listed_at: "2026-11-20", model_count: 1 } } });
    expect(ids("r")).toEqual([["x", ["pi.dev"]]]);
    expect(modelOf(of("r").models, "x")).toMatchObject({ name: "X", entry: null, sources: { name: "pi.dev" } });
  });

  it("a provider with all four: every model once, in the order of the sources, each naming its lists, each field as before", () => {
    const all = build({
      catalog: catalogOf({ f: [entry("m1", { limit: { context: 200000, output: 64000 } }), entry("m3", { limit: { context: 100000 } })] }),
      listed: { providers: { f: { date: "2026-11-24", client: "provimux", models: [{ id: "m1", max_output: 32000 }, { id: "m0" }] } } },
      authored: [AuthoredListing.parse({ provider: "f", list: { models: ["m2", "m1"], reason: "The vendor's page.", evidence } })],
      pi: { date: "2026-11-23", lists: [{ provider: "f", pi_provider: "f", models: [{ id: "m4", pi_model: "m4", name: "Pi m4", context_window: 128000, max_output: 8000, input: ["text"], reasoning: true }, { id: "m3", pi_model: "m3", name: "Pi m3", context_window: 1, max_output: 0, input: [], reasoning: false }] }] },
    });
    expect(all.issues).toEqual([]);
    const f = all.listings[0]!;
    expect(f).toMatchObject({
      basis: "listed", listed_at: "2026-11-24", model_count: 5,
      lists: { listed: { listed_at: "2026-11-24", model_count: 2 }, "providers.dev": { listed_at: "2026-11-20", model_count: 2 }, "models.dev": { listed_at: "2026-11-21", model_count: 2 }, "pi.dev": { listed_at: "2026-11-23", model_count: 2 } },
    });
    expect(f.models!.map((model) => [model.id, model.listed_by])).toEqual([
      ["m1", ["listed", "providers.dev", "models.dev"]],
      ["m0", ["listed"]],
      ["m2", ["providers.dev"]],
      ["m3", ["models.dev", "pi.dev"]],
      ["m4", ["pi.dev"]],
    ]);
    // The evidence of the discovery and of the authored list, both.
    expect(f.evidence.map((item) => item.url)).toEqual([LISTED_PAGE, "https://example.com/models"]);
    // Fields keep their own rule: the first source that states each, whichever lists name the model.
    expect(modelOf(f.models, "m1")).toMatchObject({ max_output: 32000, context_window: 200000, sources: { max_output: "listed", context_window: "models.dev" } });
    expect(modelOf(f.models, "m3")).toMatchObject({ name: "Name of m3", context_window: 100000, reasoning: { supported: false }, sources: { name: "models.dev", context_window: "models.dev", reasoning: { supported: "pi.dev" } } });
    expect(modelOf(f.models, "m4")).toMatchObject({ name: "Pi m4", context_window: 128000, max_output: 8000, entry: null, sources: { context_window: "pi.dev" } });
    expect(ListingSchema.safeParse(f).error).toBeUndefined();
  });

  it("a model a list names twice is listed once, with one warning naming that list", () => {
    const twice = build({ catalog: catalogOf({ p: [entry("a")] }), listed: { providers: { p: { date: "2026-11-22", client: "provimux", models: [{ id: "a" }, { id: "a" }] } } } });
    expect(twice.listings[0]!.models!.map((model) => [model.id, model.listed_by])).toEqual([["a", ["listed", "models.dev"]]]);
    expect(twice.listings[0]!.lists.listed).toEqual({ listed_at: "2026-11-22", model_count: 1 });
    expect(twice.issues.map((issue) => [issue.code, issue.message])).toEqual([["listing-model-twice", "The listed list of p names a more than once. It is listed once."]]);
  });

  it("models.dev's list is the provider's imported entries, by id, dated by the import", () => {
    const { listings: only } = build({ catalog: catalogOf({ m: [entry("z"), entry("y"), entry("mine", {}, { origin: "added" })] }) });
    expect(only).toHaveLength(1);
    expect(only[0]).toMatchObject({ provider: "m", basis: "models.dev", listed_at: "2026-11-21", evidence: [], client: null, lists: { listed: null, "providers.dev": null, "models.dev": { listed_at: "2026-11-21", model_count: 2 }, "pi.dev": null } });
    expect(only[0]!.models!.map((model) => model.id)).toEqual(["y", "z"]);
  });

  it("a model a catalog rule leaves out is still offered: in models.dev's list, as imported, with no entry", () => {
    const old = { id: "old", name: "Old", limit: { context: 8000 }, canonical_id: "lab/old" } as unknown as PublishedModel;
    const { listings } = build({ catalog: catalogOf({ m: [entry("new")], gone: [] }), ruledOut: [{ ref: "m/old", model: old }, { ref: "gone/older", model: { ...old, id: "older" } as unknown as PublishedModel }] });
    expect(listings.map((listing) => [listing.provider, listing.basis, listing.models!.map((model) => model.id)])).toEqual([["gone", "models.dev", ["older"]], ["m", "models.dev", ["new", "old"]]]);
    expect(modelOf(listings[1]!.models, "old")).toMatchObject({ entry: null, canonical: null, owner: "lab", context_window: 8000, sources: { context_window: "models.dev" } });
  });

  it("a provider no source has a list for has no listing", () => {
    expect(build({ catalog: catalogOf({ empty: [], added: [entry("own", {}, { origin: "added" })] }) }).listings).toEqual([]);
  });

  it("every listing fits the contract, and every model, reasoning and sources record has the same keys", () => {
    for (const listing of listings) expect(ListingSchema.safeParse(listing).error).toBeUndefined();
    const models = listings.flatMap((listing) => listing.models!);
    expect(new Set(models.map((model) => Object.keys(model).join(","))).size).toBe(1);
    expect(new Set(models.map((model) => Object.keys(model.sources).join(","))).size).toBe(1);
    expect(new Set(models.map((model) => Object.keys(model.sources.reasoning).join(","))).size).toBe(1);
  });
});

describe("listing source dates", () => {
  it("uses per-provider and per-model ledger dates rather than either source snapshot day", () => {
    const changed = ChangedLedger.parse({
      schema: 1,
      providers: { p: { changed: "2026-12-02", sha256: "0000000000000001" } },
      entries: { "p/imported": { changed: "2026-12-01", sha256: "0000000000000002" } },
    });
    const listing = build({
      catalog: catalogOf({ p: [entry("imported")] }),
      upstreamChanged: changed,
      pi: {
        date: "2026-12-10",
        lists: [{
          provider: "p",
          pi_provider: "pi-p",
          changed: "2026-11-25",
          models: [{ id: "folded", pi_model: "native", changed: "2026-11-20", name: "Folded", context_window: 0, max_output: 0, input: [], reasoning: false }],
        }],
      },
    }).listings[0]!;

    expect(listing.lists["models.dev"]?.listed_at).toBe("2026-12-02");
    expect(listing.lists["pi.dev"]?.listed_at).toBe("2026-11-25");
    expect(modelOf(listing.models, "imported").changed).toEqual({ "models.dev": "2026-12-01", "pi.dev": null });
    expect(modelOf(listing.models, "folded").changed).toEqual({ "models.dev": null, "pi.dev": "2026-11-20" });
  });

  it("dates a source only where that source lists the model", () => {
    const changed = ChangedLedger.parse({
      schema: 1,
      providers: {},
      entries: {
        "p/imported": { changed: "2026-12-01", sha256: "0000000000000005" },
        "p/added": { changed: "2026-12-02", sha256: "0000000000000006" },
        "p/removed": { changed: "2026-12-03", sha256: "0000000000000007" },
      },
    });
    const listing = build({
      catalog: catalogOf({
        p: [
          entry("imported"),
          entry("added", {}, { origin: "added" }),
          // This formerly upstream record remains in the ledger, but only the vendor's list and Pi name it now.
          entry("removed", {}, { origin: "added" }),
        ],
      }),
      upstreamChanged: changed,
      listed: { providers: { p: { date: "2026-12-10", client: "provimux", models: [{ id: "added" }, { id: "removed" }] } } },
      pi: {
        date: "2026-12-10",
        lists: [{
          provider: "p",
          pi_provider: "p",
          changed: "2026-12-09",
          models: [{ id: "removed", pi_model: "removed", changed: "2026-12-08", name: "Removed", context_window: 0, max_output: 0, input: [], reasoning: false }],
        }],
      },
    }).listings[0]!;

    for (const model of listing.models!) {
      expect(model.changed["models.dev"] !== null, model.id).toBe(model.listed_by.includes("models.dev"));
      expect(model.changed["pi.dev"] !== null, model.id).toBe(model.listed_by.includes("pi.dev"));
    }
    expect(modelOf(listing.models, "imported").changed).toEqual({ "models.dev": "2026-12-01", "pi.dev": null });
    expect(modelOf(listing.models, "added").changed).toEqual({ "models.dev": null, "pi.dev": null });
    expect(modelOf(listing.models, "removed").changed).toEqual({ "models.dev": null, "pi.dev": "2026-12-08" });
  });

  it("dates inherited models.dev listing evidence at the newest inherited record", () => {
    const changed = ChangedLedger.parse({
      schema: 1,
      providers: {},
      entries: {
        "source/older": { changed: "2026-11-22", sha256: "0000000000000003" },
        "source/newer": { changed: "2026-12-01", sha256: "0000000000000004" },
      },
    });
    const listing = build({
      catalog: catalogOf({
        p: [
          entry("first", {}, { origin: "added", inherited: { from: "source/older", fields: ["name"] } }),
          entry("second", {}, { origin: "added", inherited: { from: "source/newer", fields: ["name"] } }),
        ],
      }),
      upstreamChanged: changed,
      upstreamSource: "https://models.dev/api.json",
      authored: [AuthoredListing.parse({ provider: "p", list: { models: ["first", "second"], reason: "The vendor's page lists them.", evidence } })],
    }).listings[0]!;
    expect(listing.evidence.find(({ url }) => url === "https://models.dev/api.json")?.date).toBe("2026-12-01");
  });

  const publishedListings = join(ROOT, "data", "published", "site", "data", "listings");
  it.skipIf(!existsSync(publishedListings))("keeps both source-date invariants across the built listings", () => {
    for (const file of readdirSync(publishedListings).filter((name) => name.endsWith(".json"))) {
      const listing = JSON.parse(readFileSync(join(publishedListings, file), "utf8")) as Listing;
      for (const model of listing.models ?? []) {
        expect(model.changed["models.dev"] !== null, `${file}:${model.id}:models.dev`).toBe(model.listed_by.includes("models.dev"));
        expect(model.changed["pi.dev"] !== null, `${file}:${model.id}:pi.dev`).toBe(model.listed_by.includes("pi.dev"));
      }
    }
  });
});

describe("a model an override leaves out with evidence: in no list of its provider (review of 8f24534)", () => {
  // The reviewer's case: Xiaomi's override leaves out mimo-v2.5 (retired); pi's catalog still names it.
  const catalog = catalogOf({ xiaomi: [entry("mimo-v2.6")], other: [entry("mimo-v2.5")] });
  const excluded = ["xiaomi/mimo-v2.5", "xiaomi/mimo-v2.5-pro"];
  const piModel = (id: string) => ({ id, pi_model: id, name: `pi ${id}`, context_window: 32768, max_output: 4096, input: ["text"], reasoning: false });
  const pi = { date: "2026-11-23", lists: [{ provider: "xiaomi", pi_provider: "xiaomi", models: [piModel("mimo-v2.5"), piModel("mimo-v2.6")] }, { provider: "other", pi_provider: "other", models: [piModel("mimo-v2.5")] }] };

  it("pi naming an excluded model does not bring it back; the same id at another provider is not affected", () => {
    const { listings, issues } = build({ catalog, pi, excluded });
    const xiaomi = listings.find((listing) => listing.provider === "xiaomi")!;
    expect(xiaomi.models!.map((model) => [model.id, model.listed_by])).toEqual([["mimo-v2.6", ["models.dev", "pi.dev"]]]);
    expect(xiaomi.lists).toMatchObject({ "models.dev": { model_count: 1 }, "pi.dev": { model_count: 1 } });
    expect(listings.find((listing) => listing.provider === "other")!.models!.map((model) => model.id)).toEqual(["mimo-v2.5"]);
    expect(issues).toEqual([]);
    // Without the exclusion (the build before the fix), pi's list brought it back.
    expect(build({ catalog, pi }).listings.find((listing) => listing.provider === "xiaomi")!.models!.map((model) => model.id)).toEqual(["mimo-v2.6", "mimo-v2.5"]);
  });

  it("an authored list naming an excluded model does not bring it back", () => {
    const authored = [AuthoredListing.parse({ provider: "xiaomi", list: { models: ["mimo-v2.5-pro", "mimo-v2.6"], reason: "Two models.", evidence } })];
    const xiaomi = build({ catalog, authored, excluded }).listings.find((listing) => listing.provider === "xiaomi")!;
    expect(xiaomi.models!.map((model) => [model.id, model.listed_by])).toEqual([["mimo-v2.6", ["providers.dev", "models.dev"]]]);
    expect(xiaomi.lists["providers.dev"]).toEqual({ listed_at: "2026-11-20", model_count: 1 });
  });

  it("discovery naming an excluded model: left out, with a warning naming the provider and the id, once", () => {
    const listed = { providers: { xiaomi: { date: "2026-11-24", client: "provimux", models: [{ id: "mimo-v2.5" }, { id: "mimo-v2.6" }, { id: "mimo-v2.5" }] } } };
    const { listings, issues } = build({ catalog, pi, listed, excluded });
    const xiaomi = listings.find((listing) => listing.provider === "xiaomi")!;
    expect(xiaomi).toMatchObject({ basis: "listed", model_count: 1, lists: { listed: { listed_at: "2026-11-24", model_count: 1 } } });
    expect(xiaomi.models!.map((model) => [model.id, model.listed_by])).toEqual([["mimo-v2.6", ["listed", "models.dev", "pi.dev"]]]);
    expect(issues).toEqual([{ level: "warning", code: "listing-excluded-listed", target: "listings/xiaomi/mimo-v2.5", message: "The vendor's own list of xiaomi names mimo-v2.5, which an override in data/authored/overrides/ leaves out with evidence. It is left out of the listing; check whether the override still holds." }]);
    // A discovery naming only excluded models gives no list: the listing stands on the other sources.
    const only = build({ catalog, listed: { providers: { xiaomi: { date: "2026-11-24", client: "provimux", models: [{ id: "mimo-v2.5" }] } } }, excluded });
    const left = only.listings.find((listing) => listing.provider === "xiaomi")!;
    expect(left).toMatchObject({ basis: "models.dev", client: null, evidence: [], lists: { listed: null } });
    expect(only.issues.map((issue) => issue.code)).toEqual(["listing-excluded-listed"]);
  });

  it("the build passes the overrides' exclusions: the real Xiaomi override with a pi list naming mimo-v2.5", async () => {
    const dataDir = tempDataDir();
    await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    writeAuthored(dataDir);
    mkdirSync(join(dataDir, "authored", "overrides"), { recursive: true });
    writeFileSync(join(dataDir, "authored", "overrides", "provider-03.yaml"), stringify({ provider: "provider-03", rules: [{ models: ["model-1"], exclude: true, reason: "Retired.", evidence }] }));
    mkdirSync(join(dataDir, "sources"), { recursive: true });
    writeFileSync(join(dataDir, "sources", "listed.json"), JSON.stringify({ schema: 1, providers: { "provider-03": { date: "2026-11-24", client: "provimux", models: [{ id: "model-1" }, { id: "model-2" }] } } }));
    const report = publish({ dataDir, rootDir: ROOT });
    expect(report.errors).toEqual([]);
    const file = JSON.parse(readFileSync(join(dataDir, "published", "site", "data", "listings", "provider-03.json"), "utf8")) as { models: ListingModel[] };
    expect(file.models.map((model) => model.id)).not.toContain("model-1");
    expect(report.meta!.issues.filter((issue) => issue.code === "listing-excluded-listed").map((issue) => issue.target)).toEqual(["listings/provider-03/model-1"]);
  });

  it("the build keeps suppressing an excluded model in listings even after upstream removes it", async () => {
    const dataDir = tempDataDir();
    const upstream = fixtureUpstream();
    delete upstream["provider-03"]!.models["model-1"];
    await sync({ dataDir, fetch: fetchReturning(JSON.stringify(upstream)) });
    writeAuthored(dataDir);
    mkdirSync(join(dataDir, "authored", "overrides"), { recursive: true });
    writeFileSync(join(dataDir, "authored", "overrides", "provider-03.yaml"), stringify({ provider: "provider-03", rules: [{ models: ["model-1"], exclude: true, reason: "Retired.", evidence }] }));
    mkdirSync(join(dataDir, "sources"), { recursive: true });
    writeFileSync(join(dataDir, "sources", "listed.json"), JSON.stringify({ schema: 1, providers: { "provider-03": { date: "2026-11-24", client: "provimux", models: [{ id: "model-1" }, { id: "model-2" }] } } }));
    const report = publish({ dataDir, rootDir: ROOT });
    expect(report.errors).toEqual([]);
    const file = JSON.parse(readFileSync(join(dataDir, "published", "site", "data", "listings", "provider-03.json"), "utf8")) as { models: ListingModel[] };
    expect(file.models.map((model) => model.id)).not.toContain("model-1");
    expect(report.meta!.exclusions).toContainEqual(expect.objectContaining({ kind: "entry", target: "provider-03/model-1", entries: 0 }));
    expect(report.meta!.issues.filter((issue) => issue.code === "listing-excluded-listed").map((issue) => issue.target)).toEqual(["listings/provider-03/model-1"]);
    expect(report.meta!.issues.filter((issue) => issue.code === "orphan-override")).toEqual([]);
  });
});

describe("the fields of a model: each from the first source that states it", () => {
  const imported = entry("m", {
    canonical_id: "lab/m",
    release_date: "2026-01-01",
    limit: { context: 200000, input: 0, output: 64000 },
    modalities: { input: ["text", "image/png", "image/jpeg", "application/pdf"], output: ["text"] },
    capabilities: { reasoning: { supported: true, effort: ["low", "high"], budget: { min: 1024 }, toggle: true } },
  });

  it("reads an imported entry as models.dev's: window, output, kinds of input, reasoning; 0 is not stated", () => {
    const model = build({ catalog: catalogOf({ p: [imported] }) }).listings[0]!.models![0]!;
    expect(model).toMatchObject({
      name: "Name of m", owner: "lab", canonical: "lab/m", released: "2026-01-01", context_window: 200000, max_input: null, max_output: 64000,
      input_modalities: ["text", "image", "pdf"], output_modalities: ["text"],
      reasoning: { supported: true, levels: ["low", "high"], budget_min: 1024, budget_max: null, can_disable: true, dynamic: null, disable_with: null },
      web_search: null, aliases: [], variants: [], plans: [], hidden: null,
    });
    expect(model.sources).toMatchObject({ context_window: "models.dev", max_input: null, max_output: "models.dev", reasoning: { supported: "models.dev", levels: "models.dev", budget_max: null, dynamic: null }, plans: null });
  });

  it("listed beats an authored rule beats models.dev beats pi, field by field", () => {
    const listed = { providers: { p: { date: "2026-11-22", client: "provimux", models: [{ id: "m", max_output: 32000, plans: ["plus", "pro"], hidden: false, reasoning: { levels: ["low", "medium", "high"] } }] } } };
    const authored = [AuthoredListing.parse({ provider: "p", rules: [{ models: ["m"], set: { max_output: 1, web_search: true, reasoning: { budget_max: 32000, levels: ["ignored"] } }, reason: "The vendor's page.", evidence }] })];
    const pi = { date: "2026-11-20", lists: [{ provider: "p", pi_provider: "p", models: [{ id: "m", pi_model: "m", name: "pi's name", context_window: 1, max_output: 2, input: ["text"], reasoning: false }] }] };
    const { listings } = build({ catalog: catalogOf({ p: [imported] }), listed, authored, pi });
    const model = listings[0]!.models![0]!;
    expect(model).toMatchObject({ max_output: 32000, plans: ["plus", "pro"], hidden: false, web_search: true, context_window: 200000, name: "Name of m" });
    expect(model.reasoning).toMatchObject({ levels: ["low", "medium", "high"], budget_max: 32000, supported: true });
    expect(model.sources).toMatchObject({ max_output: "listed", plans: "listed", hidden: "listed", web_search: "providers.dev", context_window: "models.dev", name: "models.dev", reasoning: { levels: "listed", budget_max: "providers.dev", supported: "models.dev" } });
    // The rule's evidence is in the listing's, after the discovery's.
    expect(listings[0]!.evidence.map((item) => item.url)).toEqual([LISTED_PAGE, "https://example.com/models"]);
  });

  it("pi fills only what no other source states", () => {
    const pi = { date: "2026-11-20", lists: [{ provider: "p", pi_provider: "p", models: [{ id: "bare", pi_model: "bare", name: "pi's name", context_window: 128000, max_output: 0, input: ["text", "image"], reasoning: true }] }] };
    const model = build({ catalog: catalogOf({ p: [entry("bare", { name: "" })] }), pi }).listings[0]!.models![0]!;
    expect(model).toMatchObject({ name: "pi's name", context_window: 128000, max_output: null, input_modalities: ["text", "image"], reasoning: { supported: true, levels: null } });
    expect(model.sources).toMatchObject({ name: "pi.dev", context_window: "pi.dev", max_output: null, reasoning: { supported: "pi.dev" } });
  });

  it("a corrected field is providers.dev's, an added entry's fields are providers.dev's, and a field published as unknown stays unknown", () => {
    const corrected = entry("c", { limit: { context: 5000000 } }, { provenance: [{ path: "limit.context", op: "set" }, { path: "limit.output", op: "unknown" }] });
    const pi = { date: "2026-11-20", lists: [{ provider: "p", pi_provider: "p", models: [{ id: "c", pi_model: "c", name: "C", context_window: 1, max_output: 999, input: [], reasoning: false }] }] };
    const { listings } = build({ catalog: catalogOf({ p: [corrected] }), pi });
    expect(listings[0]!.models![0]).toMatchObject({ context_window: 5000000, max_output: null, sources: { context_window: "providers.dev", max_output: null } });
    const listed = { providers: { s: { date: "2026-11-22", client: "provimux", models: [{ id: "own" }] } } };
    const own = build({ catalog: catalogOf({ s: [entry("own", { limit: { context: 900000 } }, { origin: "added" })] }), listed }).listings[0]!.models![0]!;
    expect(own).toMatchObject({ entry: { provider: "s", model: "own" }, context_window: 900000, sources: { context_window: "providers.dev", name: "providers.dev" } });
  });

  it("reasoning is null where no source says anything about it", () => {
    expect(build({ catalog: catalogOf({ p: [entry("plain")] }) }).listings[0]!.models![0]!.reasoning).toBeNull();
  });
});

describe("authored statements", () => {
  it("a rule for every model, a rule for a model the list does not name, an authored file for a provider the catalog lacks", () => {
    const authored = [
      AuthoredListing.parse({ provider: "p", rules: [{ models: "all", set: { web_search: false }, reason: "None of them.", evidence }, { models: ["gone"], set: { hidden: true }, reason: "Hidden.", evidence: [{ ...evidence[0]!, url: "https://example.com/other" }] }] }),
      AuthoredListing.parse({ provider: "nobody", rules: [{ models: "all", set: { hidden: true }, reason: "x", evidence }] }),
    ];
    const { listings, issues } = build({ catalog: catalogOf({ p: [entry("a"), entry("b")] }), authored });
    expect(listings[0]!.models!.map((model) => [model.web_search, model.sources.web_search])).toEqual([[false, "providers.dev"], [false, "providers.dev"]]);
    // Only the evidence of a rule that applied.
    expect(listings[0]!.evidence.map((item) => item.url)).toEqual(["https://example.com/models"]);
    expect(issues.map((issue) => [issue.code, issue.target])).toEqual([["listing-provider-unknown", "listings/nobody"], ["listing-rule-orphan", "listings/p/gone"]]);
  });

  it("the schema refuses a statement without evidence or reason, an empty rule, an unknown field and an empty file", () => {
    const rule = { models: ["a"], set: { max_output: 1 }, reason: "r", evidence };
    expect(AuthoredListing.safeParse({ provider: "p", rules: [rule] }).success).toBe(true);
    expect(AuthoredListing.safeParse({ provider: "p", rules: [{ ...rule, evidence: [] }] }).success).toBe(false);
    expect(AuthoredListing.safeParse({ provider: "p", rules: [{ ...rule, evidence: [{ kind: "documented", url: "https://example.com" }] }] }).success).toBe(false);
    expect(AuthoredListing.safeParse({ provider: "p", rules: [{ models: ["a"], set: { max_output: 1 }, evidence }] }).success).toBe(false);
    expect(AuthoredListing.safeParse({ provider: "p", rules: [{ ...rule, set: {} }] }).success).toBe(false);
    expect(AuthoredListing.safeParse({ provider: "p", rules: [{ ...rule, set: { price: 3 } }] }).success).toBe(false);
    expect(AuthoredListing.safeParse({ provider: "p" }).success).toBe(false);
    expect(AuthoredListing.safeParse({ provider: "p", list: { models: ["a", "a"], reason: "r", evidence } }).success).toBe(false);
    expect(AuthoredListing.safeParse({ provider: "p", list: { models: ["a"], reason: "r" } }).success).toBe(false);
  });

  it("a statement without evidence fails the build; a good file is published", async () => {
    const dataDir = tempDataDir();
    await sync({ dataDir, fetch: fetchReturning(JSON.stringify(fixtureUpstream())) });
    writeAuthored(dataDir);
    mkdirSync(join(dataDir, "authored", "listings"), { recursive: true });
    const file = join(dataDir, "authored", "listings", "provider-03.yaml");
    writeFileSync(file, stringify({ provider: "provider-03", rules: [{ models: ["model-1"], set: { max_output: 7 }, reason: "no source" }] }));
    const failed = publish({ dataDir, rootDir: ROOT });
    expect(failed.ok).toBe(false);
    expect(failed.errors.join("\n")).toContain("provider-03.yaml: rules.0.evidence");
    writeFileSync(file, stringify({ provider: "provider-03", rules: [{ models: ["model-1"], set: { max_output: 7 }, reason: "The page says 7.", evidence }] }));
    const report = publish({ dataDir, rootDir: ROOT });
    expect(report.errors).toEqual([]);
    expect(report.meta!.listings).toMatchObject({ count: 30, by_basis: { listed: 0, "providers.dev": 0, "models.dev": 30, "pi.dev": 0 } });
  });
});

describe("kinds of modalities", () => {
  it("reads a media type as its kind, keeps other words, each once in order", () => {
    expect(kinds(["text", "image/png", "image/jpeg", "application/pdf", "audio/wav", "video/mp4", "text/csv", "embedding", "image"])).toEqual(["text", "image", "pdf", "audio", "video", "embedding"]);
  });
});

describe("pi's lists (handed over by the fence)", () => {
  const piModel = (provider: string, id: string, more: Partial<PiModel> = {}): PiModel => ({ id, name: `Pi ${id}`, api: "openai-completions", provider, baseUrl: "", reasoning: true, input: ["text", "image"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 0, type: "chat", ...more }) as PiModel;
  const pi: PiCatalog = {
    p: { a: piModel("p", "a"), "pi-only": piModel("p", "pi-only") },
    "p-alias": { a: piModel("p-alias", "a") },
    q2: { "q-model": piModel("q2", "q-model"), spelled: piModel("q2", "spelled") },
    nowhere: { z: piModel("nowhere", "z") },
  };
  // As data/authored/pi-providers.yaml pairs them (blockPairs): p-alias and q2 with the providers of other ids.
  const pairs = { "p-alias": "p", q2: "q" };
  const before = { providers: ["p", "q"], entries: [{ provider: "p", model: "a", base_urls: [] }, { provider: "q", model: "q-model", base_urls: [] }] };

  it("one list per catalog provider: its own pi provider before a paired one; a model of an entry takes the entry's id", () => {
    const lists = piLists(pi, matchPi(pi, before, pairs));
    expect(lists.map((list) => [list.provider, list.pi_provider, list.models.map((model) => model.id)])).toEqual([
      ["p", "p", ["a", "pi-only"]],
      ["q", "q2", ["q-model", "spelled"]],
    ]);
    expect(lists[0]!.models[0]).toEqual({ id: "a", pi_model: "a", name: "Pi a", context_window: 200000, max_output: 0, input: ["text", "image"], reasoning: true });
  });
});

describe("the review's findings 2 and 6: the Codex login", () => {
  // As the catalog has them: two models.dev entries, and the added entries providers.dev measured, which inherit
  // identity fields from openai/... and have a measured window (921,500) and no limit of their own.
  const inherits = (id: string) => ({ from: `openai/${id}`, fields: ["name", "description", "family", "type", "release_date", "canonical_id", "cost"] });
  const astra = entry("gpt-6-astra", { name: "GPT-6 Astra", release_date: "2026-09-04", canonical_id: "openai/gpt-6-astra" }, { origin: "added", inherited: inherits("gpt-6-astra"), measured: 921500 });
  const luna = entry("gpt-6-luna", { name: "GPT-6 Luna", release_date: "2026-09-22", canonical_id: "openai/gpt-6-luna" }, { origin: "added", inherited: inherits("gpt-6-luna"), measured: 921500 });
  const sol = entry("gpt-6.1-sol", { canonical_id: "openai/gpt-6.1-sol", limit: { context: 1050000, input: 922000, output: 128000 } }, { measured: 922000 });
  const catalog = catalogOf({ "openai-codex": [astra, luna, sol] });
  const piModel = (id: string, window: number) => ({ id, pi_model: id, name: `pi ${id}`, context_window: window, max_output: 128000, input: ["text"], reasoning: true });
  const pi = { date: "2026-11-20", lists: [{ provider: "openai-codex", pi_provider: "openai-codex", models: [piModel("gpt-6-astra", 272000), piModel("gpt-6-luna", 272000), piModel("gpt-6.1-sol", 500000)] }] };
  const authored = [AuthoredListing.parse({ provider: "openai-codex", list: { models: ["gpt-6.1-sol", "gpt-6-astra", "gpt-6-luna"], reason: "Six models.", evidence } })];

  it("pi gives no limit to a model whose entry has a measured window: no 272,000 beside the measured 921,500 (finding 2)", () => {
    const { listings } = build({ catalog, pi, authored, upstreamSource: "https://models.dev/experimental/v2.0/api.json?include=openai-codex" });
    for (const id of ["gpt-6-astra", "gpt-6-luna"]) {
      const model = modelOf(listings[0]!.models, id);
      expect(model, id).toMatchObject({ context_window: null, max_input: null, max_output: null, sources: { context_window: null, max_output: null } });
      // pi still names what is not a limit, where no other source does.
      expect(model.sources.reasoning.supported).toBe("pi.dev");
    }
  });

  it("a lower source's max_input above the chosen window is dropped: 922,000 of models.dev against 400,000 listed (finding 2)", () => {
    // An entry with no measured window: the vendor's window stands (one with a measured window takes none from it).
    const catalog = catalogOf({ "openai-codex": [entry("gpt-6.1-sol", { canonical_id: "openai/gpt-6.1-sol", limit: { context: 1050000, input: 922000, output: 128000 } })] });
    const listed = { providers: { "openai-codex": { date: "2026-11-21", client: "provimux", models: [{ id: "gpt-6.1-sol", context_window: 400000 }] } } };
    const model = build({ catalog, listed }).listings[0]!.models![0]!;
    expect(model).toMatchObject({ context_window: 400000, max_input: null, max_output: 128000, sources: { context_window: "listed", max_input: null, max_output: "models.dev" } });
    // An output limit above the window from a lower source goes too; where one source states both, the window stays.
    const big = build({ catalog, listed: { ...listed, providers: { "openai-codex": { ...listed.providers["openai-codex"], models: [{ id: "gpt-6.1-sol", context_window: 100000 }] } } } }).listings[0]!.models![0]!;
    expect(big).toMatchObject({ context_window: 100000, max_input: null, max_output: null });
    const own = build({ catalog, listed: { ...listed, providers: { "openai-codex": { ...listed.providers["openai-codex"], models: [{ id: "gpt-6.1-sol", context_window: 100000, max_output: 200000 }] } } } }).listings[0]!.models![0]!;
    expect(own).toMatchObject({ context_window: 100000, max_output: null, sources: { context_window: "listed", max_output: null } });
  });

  it("an added entry's inherited name, owner and released are models.dev's, with models.dev's evidence in the listing (finding 6)", () => {
    const { listings } = build({ catalog, authored, upstreamSource: "https://models.dev/experimental/v2.0/api.json?include=openai-codex" });
    const model = modelOf(listings[0]!.models, "gpt-6-astra");
    expect(model).toMatchObject({ name: "GPT-6 Astra", owner: "openai", released: "2026-09-04", sources: { name: "models.dev", owner: "models.dev", released: "models.dev" } });
    expect(listings[0]!.evidence.at(-1)).toEqual({
      kind: "listed",
      url: "https://models.dev/experimental/v2.0/api.json?include=openai-codex",
      date: "2026-11-21",
      note: "models.dev's records of the models an added entry inherits name, owner and released from: gpt-6-astra from openai/gpt-6-astra, gpt-6-luna from openai/gpt-6-luna.",
    });
    // A field an added entry does not inherit stays providers.dev's.
    const measuredOnly = build({ catalog: catalogOf({ s: [entry("own", { name: "Own", limit: { context: 900000 } }, { origin: "added", inherited: { from: "x/own", fields: ["release_date"] } })] }), listed: { providers: { s: { date: "2026-11-22", client: "provimux", models: [{ id: "own" }] } } } }).listings[0]!.models![0]!;
    expect(measuredOnly.sources).toMatchObject({ name: "providers.dev", context_window: "providers.dev" });
  });
});

describe("a measured input window outranks the vendor's list (1.6.1)", () => {
  // As the discovery file of 2026-11-25 has them. Devin's entries are added, with a measured window and no limit of
  // their own; Codex's have models.dev's 1,050,000 and 922,000 and, but for gpt-6-sol, a measured window.
  const devin = [
    entry("swe-2", {}, { origin: "added", measured: 300499 }),
    entry("gpt-6-1-sol", { canonical_id: "openai/gpt-6.1-sol" }, { origin: "added", inherited: { from: "openai/gpt-6.1-sol", fields: ["name"] }, measured: 921500 }),
    entry("grok-4-7", {}, { origin: "added" }),
  ];
  const codexLimit = { limit: { context: 1050000, input: 922000, output: 128000 } };
  const codex = [entry("gpt-6-astra", codexLimit, { measured: 921500 }), entry("gpt-6.1-terra", codexLimit, { measured: 920870 }), entry("gpt-6-sol", codexLimit)];
  const catalog = catalogOf({ devin, "openai-codex": codex });
  const day = { date: "2026-11-25", client: "provimux" };
  const listed = (codexRows: ListedModel[]) => ({
    providers: {
      devin: { ...day, models: [{ id: "swe-2", context_window: 262000, max_output: 128000 }, { id: "gpt-6-1-sol", context_window: 1000000, max_input: 990000, max_output: 128000 }, { id: "grok-4-7", context_window: 500000, max_output: 100000 }, { id: "swe-2-1", context_window: 262144, max_output: 65536 }] as ListedModel[] },
      "openai-codex": { ...day, models: codexRows },
    },
  });
  const first = listed(["gpt-6-astra", "gpt-6.1-terra", "gpt-6-sol"].map((id) => ({ id, context_window: 872000 })));
  const listingOf = (input: ReturnType<typeof listed>, provider: string) => build({ catalog, listed: input }).listings.find((listing) => listing.provider === provider)!;

  it("devin/swe-2: no 262,000 from the vendor beside a measured input of 300,499; the rest of the vendor's row stays", () => {
    const model = modelOf(listingOf(first, "devin").models, "swe-2");
    expect(model).toMatchObject({ context_window: null, max_input: null, max_output: 128000, listed_by: ["listed"], sources: { context_window: null, max_input: null, max_output: "listed" } });
  });

  it("devin's GPT models: neither the vendor's window nor its max_input where 921,500 was measured", () => {
    const model = modelOf(listingOf(first, "devin").models, "gpt-6-1-sol");
    expect(model).toMatchObject({ context_window: null, max_input: null, max_output: 128000, sources: { context_window: null, max_input: null, max_output: "listed" } });
  });

  it("a model with no measured window, or with no entry, still takes the vendor's window", () => {
    const listing = listingOf(first, "devin");
    expect(modelOf(listing.models, "grok-4-7")).toMatchObject({ context_window: 500000, sources: { context_window: "listed" } });
    expect(modelOf(listing.models, "swe-2-1")).toMatchObject({ entry: null, context_window: 262144, sources: { context_window: "listed" } });
  });

  it("openai-codex: a measured model keeps models.dev's 1,050,000 and 922,000, whatever window the vendor's list states", () => {
    for (const input of [first, listed(["gpt-6-astra", "gpt-6.1-terra", "gpt-6-sol"].map((id) => ({ id })))]) {
      const listing = listingOf(input, "openai-codex");
      for (const id of ["gpt-6-astra", "gpt-6.1-terra"]) {
        expect(modelOf(listing.models, id), id).toMatchObject({ context_window: 1050000, max_input: 922000, sources: { context_window: "models.dev", max_input: "models.dev" } });
        expect(modelOf(listing.models, id).listed_by[0]).toBe("listed");
      }
    }
  });

  it("openai-codex/gpt-6-sol, not measured: the vendor's 872,000 stands and models.dev's 922,000 above it is dropped; with no window listed, models.dev's stand", () => {
    expect(modelOf(listingOf(first, "openai-codex").models, "gpt-6-sol")).toMatchObject({ context_window: 872000, max_input: null, sources: { context_window: "listed", max_input: null } });
    const withoutWindow = listingOf(listed([{ id: "gpt-6-sol" }]), "openai-codex");
    expect(modelOf(withoutWindow.models, "gpt-6-sol")).toMatchObject({ context_window: 1050000, max_input: 922000, sources: { context_window: "models.dev", max_input: "models.dev" } });
  });

  it("a window providers.dev publishes for a measured entry (claude-subscription) is providers.dev's, not the vendor's", () => {
    const own = catalogOf({ "claude-subscription": [entry("claude-opus-5-5", { limit: { context: 1000000 } }, { origin: "added", measured: 1000000 })] });
    const model = build({ catalog: own, listed: { providers: { "claude-subscription": { ...day, models: [{ id: "claude-opus-5-5", context_window: 1000000, max_output: 128000 }] } } } }).listings[0]!.models![0]!;
    expect(model).toMatchObject({ context_window: 1000000, max_output: 128000, sources: { context_window: "providers.dev", max_output: "listed" } });
  });
});

describe("openai-codex once the discovery lists it (1.6.0)", () => {
  // The catalog's openai-codex: models.dev's two entries and the four providers.dev added; the authored list of six;
  // a discovery file that names three of them and gpt-6.1-terra not.
  const inherits = (id: string) => ({ from: `openai/${id}`, fields: ["name", "release_date", "canonical_id", "cost"] });
  const added = (id: string) => entry(id, { name: id.toUpperCase(), canonical_id: `openai/${id}` }, { origin: "added", inherited: inherits(id), measured: 921500 });
  const catalog = catalogOf({ "openai-codex": [
    entry("gpt-6.1-sol", { canonical_id: "openai/gpt-6.1-sol", limit: { context: 1050000, input: 922000, output: 128000 } }),
    entry("gpt-6.1-terra", { canonical_id: "openai/gpt-6.1-terra", limit: { context: 1050000, input: 922000, output: 128000 } }),
    added("gpt-6-astra"), added("gpt-6-luna"), added("gpt-6.2-astra"), added("gpt-6.2-sol"),
  ] });
  const authored = [AuthoredListing.parse({ provider: "openai-codex", list: { models: ["gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-astra", "gpt-6-luna", "gpt-6.2-astra", "gpt-6.2-sol"], reason: "Six models.", evidence } })];
  const listed = { providers: { "openai-codex": { date: "2026-11-24", client: "provimux", models: [{ id: "gpt-6.2-sol", plans: ["plus", "pro"] }, { id: "gpt-6.2-astra" }, { id: "gpt-6.1-sol" }] } } };

  it("keeps gpt-6.1-terra, which the discovery lacks, as listed by providers.dev and models.dev, with models.dev's fields", () => {
    const { listings, issues } = build({ catalog, authored, listed });
    expect(issues).toEqual([]);
    const codex = listings[0]!;
    expect(codex).toMatchObject({ basis: "listed", listed_at: "2026-11-24", model_count: 6, lists: { listed: { listed_at: "2026-11-24", model_count: 3 }, "providers.dev": { listed_at: "2026-11-20", model_count: 6 }, "models.dev": { listed_at: "2026-11-21", model_count: 2 }, "pi.dev": null } });
    expect(codex.models!.map((model) => [model.id, model.listed_by])).toEqual([
      ["gpt-6.2-sol", ["listed", "providers.dev"]],
      ["gpt-6.2-astra", ["listed", "providers.dev"]],
      ["gpt-6.1-sol", ["listed", "providers.dev", "models.dev"]],
      ["gpt-6.1-terra", ["providers.dev", "models.dev"]],
      ["gpt-6-astra", ["providers.dev"]],
      ["gpt-6-luna", ["providers.dev"]],
    ]);
    expect(modelOf(codex.models, "gpt-6.1-terra")).toMatchObject({ entry: { provider: "openai-codex", model: "gpt-6.1-terra" }, context_window: 1050000, max_output: 128000, plans: [], sources: { context_window: "models.dev" } });
    expect(modelOf(codex.models, "gpt-6.2-sol")).toMatchObject({ plans: ["plus", "pro"], sources: { plans: "listed" } });
  });
});

describe("the authored Codex listing (finding 5)", () => {
  // The authored file is checked against fixtures, never against data/upstream: the daily sync rewrites that snapshot,
  // and models.dev's list for openai-codex grew from two models to eleven on 2026-11-23.
  const text = readFileSync(join(ROOT, "data", "authored", "listings", "openai-codex.yaml"), "utf8");
  const file = AuthoredListing.parse(parse(text));
  const six = ["gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-astra", "gpt-6-luna", "gpt-6.2-astra", "gpt-6.2-sol"];
  // models.dev's openai-codex on 2026-11-22, the date of the file's listed evidence.
  const modelsDev = ["gpt-6.1-sol", "gpt-6.1-terra"];
  const authored = [file];
  const upstream = (id: string) => entry(id, { canonical_id: `openai/${id}` });
  const added = (id: string) => entry(id, { canonical_id: `openai/${id}` }, { origin: "added", inherited: { from: `openai/${id}`, fields: ["name"] }, measured: 921500 });

  it("lists the six models of the catalog's openai-codex: models.dev's two and the four providers.dev measured, each with evidence", () => {
    expect(file.list!.models).toEqual(six);
    const [listed, ...measured] = file.list!.evidence;
    expect(listed).toMatchObject({ kind: "listed", url: "https://models.dev/experimental/v2.0/api.json?include=openai-codex" });
    // The listed evidence names exactly the models models.dev listed then, and nothing else of the six.
    const named = (note: string | null | undefined) => note!.match(/gpt-[\w.-]*\w/g);
    expect(named(listed!.note)).toEqual(modelsDev);
    // Every other model has one measurement of its own, through the Codex login.
    expect(measured.map((item) => item.kind)).toEqual(["measured", "measured", "measured", "measured"]);
    expect(measured.map((item) => named(item.note))).toEqual(six.filter((id) => !modelsDev.includes(id)).map((id) => [id]));
    expect(text).toContain("union of every source's list");
  });

  it("published with models.dev's two: the six, models.dev's two listed by both", () => {
    const { listings, issues } = build({ catalog: catalogOf({ "openai-codex": [...modelsDev.map(upstream), ...six.filter((id) => !modelsDev.includes(id)).map(added)] }), authored });
    expect(issues).toEqual([]);
    expect(listings[0]).toMatchObject({ basis: "providers.dev", model_count: 6, lists: { "providers.dev": { model_count: 6 }, "models.dev": { model_count: 2 } } });
    expect(listings[0]!.models!.map((model) => [model.id, model.listed_by])).toEqual(six.map((id) => [id, modelsDev.includes(id) ? ["providers.dev", "models.dev"] : ["providers.dev"]]));
  });

  it("published once models.dev lists more (eleven, as on 2026-11-23): the six stay first, the rest after them (1.6.0 union)", () => {
    const more = ["gpt-5.6-luna", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-6-sol", "gpt-image-2"];
    const { listings, issues } = build({ catalog: catalogOf({ "openai-codex": [...six, ...more].map(upstream) }), authored });
    expect(issues).toEqual([]);
    expect(listings[0]).toMatchObject({ basis: "providers.dev", model_count: 11, lists: { "providers.dev": { model_count: 6 }, "models.dev": { model_count: 11 } } });
    expect(listings[0]!.models!.map((model) => [model.id, model.listed_by])).toEqual([...six.map((id) => [id, ["providers.dev", "models.dev"]]), ...more.map((id) => [id, ["models.dev"]])]);
  });
});

describe("the authored Muse Code listing: a model read later than the list", () => {
  // The two Contributor-mode ids were on Meta's pages when the list was read, 2026-12-02, and no longer on 2026-12-29,
  // when muse-ember-1.1 was read. No import changes the file: only a person re-reading the pages does.
  const file = AuthoredListing.parse(parse(readFileSync(join(ROOT, "data", "authored", "listings", "meta-subscription.yaml"), "utf8")));
  const [READ, LATER] = ["2026-12-02", "2026-12-29"];
  const contributors = ["muse-spark-1.3-contributor", "muse-spark-1.2-contributor"];
  const added = (id: string) => entry(id, { canonical_id: `meta/${id}` }, { origin: "added", inherited: { from: `meta/${id}`, fields: ["name"] } });
  const entries = file.list!.models.filter((id) => !contributors.includes(id));
  const listingOf = (authored: AuthoredListing) => {
    const { listings, issues } = build({ catalog: catalogOf({ "meta-subscription": entries.map(added) }), authored: [authored] });
    expect(issues).toEqual([]);
    return listings[0]!;
  };
  const datesFor = (id: string) => [...new Set(file.rules!.filter(({ models }) => models === "all" || models.includes(id)).flatMap(({ evidence }) => evidence.map(({ date }) => date)))].sort();

  it("keeps the list's own date, and shows the later evidence of a rule beside it", () => {
    const listing = listingOf(file);
    expect(listing).toMatchObject({ basis: "providers.dev", listed_at: READ, lists: { "providers.dev": { listed_at: READ, model_count: 7 } } });
    expect(listing.evidence.filter(({ date }) => date === LATER).map(({ url }) => url)).toEqual(["https://dev.meta.ai/docs/muse-ember", "https://dev.meta.ai/docs/reasoning"]);
    // Only the list's own evidence dates it: the same page quoted there would date every model of the list anew.
    const quoted = structuredClone(file);
    quoted.list!.evidence.push(quoted.rules!.find(({ models }) => models.includes("muse-ember-1.1"))!.evidence[0]!);
    expect(listingOf(quoted).listed_at).toBe(LATER);
  });

  it("lists muse-ember-1.1 from its own rule, read later, and takes nothing of it for another model", () => {
    const { models } = listingOf(file);
    expect(models!.map(({ id }) => id)).toEqual(["muse-wonder-1.0", "muse-spark-1.3", contributors[0], "muse-spark-1.2", contributors[1], "muse-ember-1.1", "muse-ember-1.0"]);
    expect(modelOf(models, "muse-ember-1.1")).toMatchObject({
      name: "Muse Ember 1.1", context_window: 1048576, max_output: 524288,
      reasoning: { supported: true, can_disable: false, levels: ["minimal", "low", "medium", "high", "xhigh", "max"] },
    });
    expect(datesFor("muse-ember-1.1")).toEqual([READ, LATER]);
    expect(file.rules!.filter(({ models }) => models.includes("muse-ember-1.1"))).toHaveLength(1);
  });

  it("keeps both Contributor-mode models, listed without an entry, with what was read on the list's date", () => {
    const { models } = listingOf(file);
    for (const id of contributors) {
      expect(modelOf(models, id), id).toMatchObject({
        entry: null, listed_by: ["providers.dev"], context_window: 1048576, max_output: null,
        plans: ["Everyday Usage", "High Usage", "Power Usage", "Maximum Usage"],
        reasoning: { supported: true, can_disable: false, levels: ["minimal", "low", "medium", "high", "xhigh"] },
      });
      expect(datesFor(id), id).toEqual([READ]);
    }
  });
});

describe("one rule against contradictions in a row (second review)", () => {
  const terra = entry("gpt-6.1-terra", { canonical_id: "openai/gpt-6.1-terra", limit: { context: 1050000, input: 922000, output: 128000 }, capabilities: { reasoning: { supported: true, effort: ["low", "medium", "high", "xhigh", "max"] } } });
  const sol = entry("gpt-6.1-sol", { canonical_id: "openai/gpt-6.1-sol", limit: { context: 1050000, input: 922000, output: 128000 }, capabilities: { reasoning: { supported: true, effort: ["low", "medium", "high", "xhigh", "max"] } } });
  const catalog = catalogOf({ "openai-codex": [sol, terra] });
  const rows = (models: Record<string, unknown>[]) => build({ catalog, listed: { providers: { "openai-codex": { date: "2026-11-22", client: "provimux", models: models as never } } } }).listings[0]!.models!;

  it("Terra: a listed 1,200,000 input and 1,100,000 output beside models.dev's 1,050,000 window: the lower source's window is dropped", () => {
    const row = modelOf(rows([{ id: "gpt-6.1-sol" }, { id: "gpt-6.1-terra", max_input: 1200000, max_output: 1100000 }]), "gpt-6.1-terra");
    expect(row).toMatchObject({ context_window: null, max_input: 1200000, max_output: 1100000, sources: { context_window: null, max_input: "listed", max_output: "listed" } });
  });

  it("Sol: a listed supported: false beside models.dev's five levels: the levels are dropped", () => {
    const row = modelOf(rows([{ id: "gpt-6.1-sol", context_window: 40000, reasoning: { supported: false } }, { id: "gpt-6.1-terra" }]), "gpt-6.1-sol");
    expect(row.reasoning).toMatchObject({ supported: false, levels: null });
    expect(row.sources.reasoning).toMatchObject({ supported: "listed", levels: null });
    // And the 40,000 window: models.dev's 922,000 input and 128,000 output above it go.
    expect(row).toMatchObject({ context_window: 40000, max_input: null, max_output: null });
  });

  it("levels from a higher source beside a lower source's supported: false: supported is dropped", () => {
    const off = entry("off", { capabilities: { reasoning: { supported: false } } });
    const row = build({ catalog: catalogOf({ p: [off] }), listed: { providers: { p: { date: "2026-11-22", client: "provimux", models: [{ id: "off", reasoning: { levels: ["low", "high"] } }] } } } }).listings[0]!.models![0]!;
    expect(row.reasoning).toMatchObject({ supported: null, levels: ["low", "high"] });
  });

  it("one source contradicting itself: the window (or supported) is kept, the other field dropped", () => {
    const row = modelOf(rows([{ id: "gpt-6.1-sol", context_window: 100000, max_input: 200000, max_output: 300000, reasoning: { supported: false, levels: ["low"] } }, { id: "gpt-6.1-terra" }]), "gpt-6.1-sol");
    expect(row).toMatchObject({ context_window: 100000, max_input: null, max_output: null, reasoning: { supported: false, levels: null } });
    const self = build({ catalog: catalogOf({ p: [entry("x", { limit: { context: 1000, input: 2000, output: 3000 } })] }) }).listings[0]!.models![0]!;
    expect(self).toMatchObject({ context_window: 1000, max_input: null, max_output: null });
  });
});

describe("attribution (second review): an override credits providers.dev, an inherited value models.dev", () => {
  it("gpt-6.2-astra with a providers.dev correction of its inherited name and release date", () => {
    const astra = entry("gpt-6.2-astra", { name: "GPT 6.2 Astra Review Correction", release_date: "2026-11-16", canonical_id: "openai/gpt-6.2-astra" }, {
      origin: "added",
      inherited: { from: "openai/gpt-6.2-astra", fields: ["name", "description", "family", "type", "open_weights", "knowledge", "release_date", "last_updated", "canonical_id", "cost"] },
      provenance: [{ path: "name", op: "set" }, { path: "release_date", op: "set" }],
    });
    const row = build({ catalog: catalogOf({ "openai-codex": [astra] }), listed: { providers: { "openai-codex": { date: "2026-11-22", client: "provimux", models: [{ id: "gpt-6.2-astra" }] } } } }).listings[0]!.models![0]!;
    expect(row).toMatchObject({ name: "GPT 6.2 Astra Review Correction", released: "2026-11-16", owner: "openai", sources: { name: "providers.dev", released: "providers.dev", owner: "models.dev" } });
  });
});
