// The v3 answers check:clients reads (scripts/lib/clients-check/answers.ts): one generation of one publication, from a
// built folder, over HTTP or from a save, or refused with the file at fault named. The publication here is made up:
// four providers of the committed examples (data/examples/examples.json), one of them cut to its listing-only rows, so
// a listing-only provider is there too. No request leaves: fetch is replaced by a stub that throws.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { EntrySummary, Examples, Meta, ProviderHeader, type ProviderReadingsJSON, type ReadingJSON, type SummaryJSON } from "../src/core/v3/contract.ts";
import {
  datasetFromV3,
  fetchV3Answers,
  loadAnswers,
  loadV3Answers,
  loadV3Published,
  SAVED_SNAPSHOT,
  saveV3Answers,
  sha256Hex,
  snapshotOf,
  verifiedSnapshot,
  type FetchText,
  type V3Answers,
} from "../scripts/lib/clients-check/answers.ts";
import { routesOf } from "../scripts/lib/clients-check/routes.ts";
import { ROOT } from "./helpers.ts";

type Snap = { contract_version: 3; dataset_version: string; generated_at: string };

const ORIGIN = "https://providers.dev";
const MANIFEST = "snapshot.json";
const A: Snap = { contract_version: 3, dataset_version: "0123456789abcdef", generated_at: "2026-12-01T10:00:00.000Z" };
/** The same dataset, built again: only generated_at differs. */
const A2: Snap = { ...A, generated_at: "2026-12-01T11:00:00.000Z" };
const C: Snap = { ...A, dataset_version: "fedcba9876543210" };

const examplesText = readFileSync(join(ROOT, "data", "examples", "examples.json"), "utf8");
const examples = Examples.parse(JSON.parse(examplesText));
const shardOf = (id: string): ProviderReadingsJSON => structuredClone(examples.providers.find((one) => one.provider === id)!);
const antigravity = shardOf("antigravity");
const SHARDS: ProviderReadingsJSON[] = [
  shardOf("anthropic"),
  { ...antigravity, readings: antigravity.readings.filter((one) => one.listing_only === true) },
  shardOf("deepseek"),
  shardOf("openai-codex"),
];
const IDS = SHARDS.map((one) => one.provider);
const PI_ROUTES = [
  { pi_provider: "anthropic", api_key: ["anthropic"], login: null },
  { pi_provider: "openai-codex", api_key: null, login: ["openai-codex"] },
];
const PI = {
  anthropic: { "claude-fixture": { id: "claude-fixture", provider: "anthropic", contextWindow: 200000, maxTokens: 64000 } },
  "openai-codex": { "codex-fixture": { id: "codex-fixture", provider: "openai-codex", contextWindow: 272000, maxTokens: 16384 } },
};

const summaryOf = (provider: string, one: ReadingJSON): SummaryJSON =>
  EntrySummary.parse({
    provider,
    model: one.model,
    name: one.name,
    canonical_id: null,
    type: null,
    release_date: one.release_date ?? null,
    access: one.access ?? null,
    family: null,
    status: null,
    origin: "upstream",
    limits: {
      context: one.limits?.input_window?.value ?? null,
      input_cap: null,
      input_window: one.limits?.input_window?.value ?? null,
      max_output: one.limits?.max_output?.value ?? null,
    },
    cache: one.cache?.support ?? "unknown",
    recommended_api: one.apis?.[0] ?? null,
    price: { input: null, output: null, basis: null, conditional: false },
    evaluation_count: 0,
    verified: null,
    changed: { "models.dev": null, "providers.dev": null, "pi.dev": null },
    source_conflicts: [],
    client_drift: [],
  });
const ENTRIES = SHARDS.flatMap((shard) => shard.readings.filter((one) => !one.listing_only).map((one) => summaryOf(shard.provider, one)));
const HEADERS = IDS.filter((id) => ENTRIES.some((one) => one.provider === id)).map((id) =>
  ProviderHeader.parse({ id, name: id, access: id === "openai-codex" ? "subscription" : "api", entry_count: ENTRIES.filter((one) => one.provider === id).length }),
);

const metaOf = (snapshot: Snap, providers: string[] = IDS): z.infer<typeof Meta> =>
  Meta.parse({
    ...snapshot,
    counts: { entries: ENTRIES.length, providers: HEADERS.length, models: ENTRIES.length, evaluated_entries: 0, corrected_entries: 0, added_providers: 0, cache_evaluations: 0, limit_evaluations: 0 },
    sources: {
      models: { ok: true, fetched_at: "2026-12-01T09:00:00.000Z", checked_at: "2026-12-01T09:00:00.000Z", commit: null },
      pi: { ok: true, fetched_at: null, checked_at: null },
      listed: { ok: true, fetched_at: null, checked_at: null },
      measurements: { ok: true },
      workday: { ok: true },
      provider_docs: { ok: true },
    },
    directory: { providers, pi_routes: PI_ROUTES },
    providers: HEADERS,
  });

const json = (value: unknown): string => JSON.stringify(value);
const readJson = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));
const edit = (path: string, change: (value: Record<string, unknown>) => unknown): void => writeFileSync(path, json(change(readJson(path) as Record<string, unknown>)));
const readingsOf = (body: Record<string, unknown>): ReadingJSON[] => (body.data as ProviderReadingsJSON).readings;

let root = "";
let made = 0;
const fresh = (name: string): string => join(root, `${name}-${(made += 1)}`);

/** A built folder as publish-v3.ts lays it out, with a Pi models folder beside it (pi/providers). */
function publication(snapshot: Snap = A): { dir: string; pi: string } {
  const base = fresh("built");
  const dir = join(base, "v3");
  mkdirSync(join(dir, "readings"), { recursive: true });
  writeFileSync(join(dir, "meta.json"), json(metaOf(snapshot)));
  writeFileSync(join(dir, "index.json"), json({ meta: snapshot, entries: ENTRIES }));
  for (const shard of SHARDS) writeFileSync(join(dir, "readings", `${shard.provider}.json`), json({ meta: snapshot, data: shard }));
  writeFileSync(join(dir, "examples.json"), examplesText);
  writeFileSync(join(dir, "openapi.json"), json({ info: { version: "3.0.0" } }));
  const pi = join(base, "pi", "providers");
  mkdirSync(pi, { recursive: true });
  for (const [id, models] of Object.entries(PI)) writeFileSync(join(pi, `${id}.json`), json({ id, models }));
  return { dir, pi };
}

/** providers.dev and pi.dev answering from a built folder, entries pages of 7 rows; every address asked is kept. */
function server(dir: string, seen: string[] = []): FetchText {
  const ok = (text: string) => ({ ok: true, status: 200, text: async () => text });
  return async (url) => {
    seen.push(url);
    const at = new URL(url);
    if (at.origin === "https://pi.dev" && at.pathname === "/api/models") return ok(json(PI));
    if (at.origin !== ORIGIN) return { ok: false, status: 404, text: async () => "" };
    const file = (name: string) => ok(readFileSync(join(dir, name), "utf8"));
    if (at.pathname === "/api/v3/meta") return file("meta.json");
    if (at.pathname === "/api/v3/openapi.json") return file("openapi.json");
    if (at.pathname === "/api/v3/examples.json") return file("examples.json");
    if (at.pathname === "/api/v3/entries") {
      const index = readJson(join(dir, "index.json")) as { meta: unknown; entries: unknown[] };
      const offset = Number(at.searchParams.get("offset"));
      const next = offset + 7 < index.entries.length ? offset + 7 : null;
      return ok(json({ meta: index.meta, total: index.entries.length, limit: 7, offset, next_offset: next, data: index.entries.slice(offset, offset + 7) }));
    }
    const shard = /^\/api\/v3\/readings\/([^/]+)$/.exec(at.pathname);
    if (shard) {
      try {
        return file(join("readings", `${decodeURIComponent(shard[1]!)}.json`));
      } catch {
        return { ok: false, status: 404, text: async () => "" };
      }
    }
    return { ok: false, status: 404, text: async () => "" };
  };
}

const fetched = (dir: string, includePiModels = true): Promise<V3Answers> => fetchV3Answers({ baseUrl: `${ORIGIN}/api/v3`, fetcher: server(dir), includePiModels });

/** A save whose snapshot.json records the files as they are now: a mixed folder that is consistent with its record. */
function resign(dir: string, snapshot?: Snap): void {
  edit(join(dir, MANIFEST), (manifest) => ({
    ...manifest,
    ...(snapshot ? { snapshot } : {}),
    files: Object.fromEntries(Object.keys(manifest.files as object).map((name) => [name, sha256Hex(readFileSync(join(dir, name)))])),
  }));
}

/** Everything of the answers but readings_bytes (a save measures its readings, not the envelopes they came in). */
const content = ({ readings_bytes: _bytes, ...rest }: V3Answers) => rest;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "clients-check-answers-"));
  vi.stubGlobal("fetch", async (input: unknown) => {
    throw new Error(`no request leaves the tests (${String(input)})`);
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

describe("one publication, read whole", () => {
  it("a built folder, the same over HTTP and a save of either give the same answers, routes and legacy view", async () => {
    const { dir, pi } = publication();
    const local = loadV3Published(dir, pi);
    const seen: string[] = [];
    const remote = await fetchV3Answers({ baseUrl: `${ORIGIN}/api/v3`, fetcher: server(dir, seen), includePiModels: true });
    expect(remote).toEqual(local);
    expect(seen.filter((url) => url.startsWith(`${ORIGIN}/api/v3/entries`))).toEqual([0, 7, 14].map((offset) => `${ORIGIN}/api/v3/entries?limit=200&offset=${offset}`));
    expect(seen.filter((url) => url.includes("/readings/")).sort()).toEqual(IDS.map((id) => `${ORIGIN}/api/v3/readings/${id}`));

    expect(snapshotOf(local.meta)).toEqual(A);
    expect([verifiedSnapshot(local), verifiedSnapshot(remote), verifiedSnapshot({ ...local })]).toEqual([A, A, null]);
    expect(local.readings.map((one) => one.provider)).toEqual(["anthropic", "antigravity", "deepseek", "openai-codex"]);
    expect(local.readings[1]!.readings.every((one) => one.listing_only === true)).toBe(true);
    expect(local.entries).toEqual(ENTRIES);
    expect(local.piModels).toEqual(PI);
    // The examples keep their own snapshot and are pinned by their bytes.
    expect([local.examples.dataset_version, local.examples_sha256]).toEqual([examples.dataset_version, sha256Hex(examplesText)]);
    expect(local.examples.dataset_version).not.toBe(A.dataset_version);

    const saved = fresh("save");
    saveV3Answers(saved, remote);
    const manifest = readJson(join(saved, MANIFEST)) as { saved_by: string; snapshot: Snap; files: Record<string, string> };
    expect(SAVED_SNAPSHOT).toBe(MANIFEST);
    expect([manifest.saved_by, manifest.snapshot]).toEqual(["check:clients", A]);
    expect(Object.keys(manifest.files).sort()).toEqual(["entries.json", "examples.json", "listings.json", "meta.json", "openapi.json", "pi-models.json", "pi-providers.json", "readings.json", "summaries.json"]);
    for (const [name, sha] of Object.entries(manifest.files)) expect(sha256Hex(readFileSync(join(saved, name))), name).toBe(sha);
    expect(manifest.files["examples.json"]).toBe(sha256Hex(examplesText));

    const replay = loadV3Answers(saved, undefined, A);
    expect(content(replay)).toEqual(content(local));
    expect(replay.readings_bytes).toBe(Buffer.byteLength(JSON.stringify(local.readings), "utf8"));
    expect(verifiedSnapshot(replay)).toEqual(A);
    const again = fresh("save-of-replay");
    saveV3Answers(again, replay);
    for (const name of Object.keys(manifest.files)) expect(readFileSync(join(again, name)).equals(readFileSync(join(saved, name))), name).toBe(true);

    const dataset = datasetFromV3(local);
    expect(routesOf(datasetFromV3(replay), replay.piModels)).toEqual(routesOf(dataset, local.piModels));
    expect(routesOf(dataset, local.piModels).length).toBeGreaterThan(0);
    // What the legacy view of the save gives, bound to the snapshot its parent verified.
    expect(loadAnswers(saved, verifiedSnapshot(local)!)).toEqual({ dataset: JSON.parse(JSON.stringify(dataset)) as unknown, piModels: PI });
  });

  it("--dataset may name a built folder; without a Pi folder, or over HTTP without pi.dev, Pi models are none", async () => {
    const { dir } = publication();
    expect(loadV3Answers(dir, undefined, A)).toEqual(loadV3Published(dir));
    expect(loadV3Published(dir).piModels).toEqual({});
    expect((await fetched(dir, false)).piModels).toEqual({});
    expect(() => loadV3Answers(dir, undefined, A2)).toThrow(/ is of dataset 0123456789abcdef of 2026-12-01T10:00:00.000Z \(contract 3\), not of dataset 0123456789abcdef of 2026-12-01T11:00:00.000Z \(contract 3\) as expected \(generated_at differ\)/);
  });
});

/** Mixed or broken folders: what a built folder and the same files over HTTP each say. Null: HTTP never asks for it. */
const BROKEN: Array<{ name: string; change: (dir: string) => void; local: RegExp; remote: RegExp | null }> = [
  {
    name: "a shard of the same dataset built again (generated_at)",
    change: (dir) => edit(join(dir, "readings", "deepseek.json"), (body) => ({ ...body, meta: A2 })),
    local: /readings\/deepseek\.json is of dataset 0123456789abcdef of 2026-12-01T11:00:00\.000Z \(contract 3\), meta\.json of dataset 0123456789abcdef of 2026-12-01T10:00:00\.000Z \(contract 3\) \(generated_at differ\): a mixed set/,
    remote: /\/api\/v3\/readings\/deepseek is of dataset 0123456789abcdef of 2026-12-01T11:00:00\.000Z .*\(generated_at differ\): a mixed set; providers\.dev published another generation/,
  },
  {
    name: "a shard of another dataset",
    change: (dir) => edit(join(dir, "readings", "openai-codex.json"), (body) => ({ ...body, meta: C })),
    local: /readings\/openai-codex\.json is of dataset fedcba9876543210 .*\(dataset_version differ\)/,
    remote: /\/api\/v3\/readings\/openai-codex is of dataset fedcba9876543210 .*\(dataset_version differ\)/,
  },
  {
    name: "the listing-only provider's shard of another build",
    change: (dir) => edit(join(dir, "readings", "antigravity.json"), (body) => ({ ...body, meta: A2 })),
    local: /readings\/antigravity\.json is of .*\(generated_at differ\)/,
    remote: /\/api\/v3\/readings\/antigravity is of .*\(generated_at differ\)/,
  },
  {
    name: "a shard whose envelope states no snapshot",
    change: (dir) => edit(join(dir, "readings", "anthropic.json"), (body) => ({ data: body.data })),
    local: /readings\/anthropic\.json states no v3 snapshot/,
    remote: /\/api\/v3\/readings\/anthropic states no v3 snapshot/,
  },
  {
    name: "index.json (the entries pages) of another build",
    change: (dir) => edit(join(dir, "index.json"), (body) => ({ ...body, meta: A2 })),
    local: /index\.json is of dataset 0123456789abcdef of 2026-12-01T11:00:00\.000Z .*\(generated_at differ\)/,
    remote: /\/api\/v3\/entries\?limit=200&offset=0 is of .*\(generated_at differ\)/,
  },
  {
    name: "two shards swapped",
    change: (dir) => {
      renameSync(join(dir, "readings", "anthropic.json"), join(dir, "readings", "swap.tmp"));
      renameSync(join(dir, "readings", "openai-codex.json"), join(dir, "readings", "anthropic.json"));
      renameSync(join(dir, "readings", "swap.tmp"), join(dir, "readings", "openai-codex.json"));
    },
    local: /readings\/anthropic\.json holds the readings of openai-codex, not of anthropic/,
    // Shards are asked for together: whichever of the two answers first is named.
    remote: /\/api\/v3\/readings\/(anthropic answered the readings of openai-codex, not of anthropic|openai-codex answered the readings of anthropic, not of openai-codex)/,
  },
  {
    name: "one provider's shard in the place of another's (a provider's readings twice)",
    change: (dir) => cpSync(join(dir, "readings", "deepseek.json"), join(dir, "readings", "openai-codex.json")),
    local: /readings\/openai-codex\.json holds the readings of deepseek, not of openai-codex/,
    remote: /\/api\/v3\/readings\/openai-codex answered the readings of deepseek, not of openai-codex/,
  },
  {
    name: "the listing-only provider's shard missing",
    change: (dir) => rmSync(join(dir, "readings", "antigravity.json")),
    local: /readings has no readings of antigravity \(listing-only\), of meta\.json's directory/,
    remote: /\/api\/v3\/readings\/antigravity answered 404/,
  },
  {
    name: "a stray shard of no directory provider",
    change: (dir) => writeFileSync(join(dir, "readings", "openai.json"), json({ meta: A, data: shardOf("openai") })),
    local: /readings holds openai\.json, of no provider of meta\.json's directory/,
    remote: null,
  },
  {
    name: "the directory listing a provider twice",
    change: (dir) => writeFileSync(join(dir, "meta.json"), json(metaOf(A, [...IDS, "deepseek"]))),
    local: /meta\.json's directory lists deepseek more than once/,
    remote: /meta\.json's directory lists deepseek more than once/,
  },
  {
    name: "a model twice in a shard",
    change: (dir) => edit(join(dir, "readings", "deepseek.json"), (body) => ({ ...body, data: { ...(body.data as object), readings: [...readingsOf(body), readingsOf(body)[0]] } })),
    local: /the readings of deepseek hold deepseek-[^ ]+ more than once/,
    remote: /the readings of deepseek hold deepseek-[^ ]+ more than once/,
  },
  {
    name: "an entry twice",
    change: (dir) => edit(join(dir, "index.json"), (body) => ({ ...body, entries: [...(body.entries as unknown[]), ENTRIES[0]] })),
    local: /the entry anthropic\/[^ ]+ is there more than once/,
    remote: /the entry anthropic\/[^ ]+ is there more than once/,
  },
  {
    name: "an entry whose reading is not there",
    change: (dir) => edit(join(dir, "readings", "deepseek.json"), (body) => ({ ...body, data: { ...(body.data as object), readings: readingsOf(body).slice(1) } })),
    local: /the entry deepseek\/[^ ]+ has no non-listing-only reading in the readings of deepseek/,
    remote: /the entry deepseek\/[^ ]+ has no non-listing-only reading in the readings of deepseek/,
  },
  {
    name: "a non-listing-only reading with no entry",
    change: (dir) => edit(join(dir, "index.json"), (body) => ({ ...body, entries: (body.entries as unknown[]).slice(1) })),
    local: /1 reading\(s\) without listing_only have no entry \(first: anthropic\//,
    remote: /1 reading\(s\) without listing_only have no entry \(first: anthropic\//,
  },
  {
    name: "an entry of a provider the directory does not list",
    change: (dir) => edit(join(dir, "index.json"), (body) => ({ ...body, entries: [...(body.entries as unknown[]), { ...ENTRIES[0], provider: "openai" }] })),
    local: /the entry openai\/[^ ]+ is of a provider meta\.json's directory does not list/,
    remote: /the entry openai\/[^ ]+ is of a provider meta\.json's directory does not list/,
  },
  {
    name: "a shard that does not fit the v3 contract",
    change: (dir) => edit(join(dir, "readings", "openai-codex.json"), (body) => ({ ...body, data: { ...(body.data as object), extra: true } })),
    local: /readings\/openai-codex\.json does not fit the v3 contract/,
    remote: /\/api\/v3\/readings\/openai-codex does not fit the v3 contract/,
  },
  {
    name: "a reading carrying listing_only: false (forbidden by v3 contract)",
    change: (dir) => edit(join(dir, "readings", "deepseek.json"), (body) => ({ ...body, data: { ...(body.data as object), readings: readingsOf(body).map((one, at) => (at === 0 ? { ...one, listing_only: false } : one)) } })),
    local: /readings\/deepseek\.json does not fit the v3 contract/,
    remote: /\/api\/v3\/readings\/deepseek does not fit the v3 contract/,
  },
];

describe("a mixed or broken publication is refused, built or over HTTP", () => {
  it.each(BROKEN)("$name", async ({ change, local, remote }) => {
    const { dir, pi } = publication();
    change(dir);
    expect(() => loadV3Published(dir, pi)).toThrow(local);
    if (remote) await expect(fetched(dir)).rejects.toThrow(remote);
    else await expect(fetched(dir)).resolves.toBeTruthy();
  });

  it("entries pages that do not cover the list once are refused", async () => {
    const { dir } = publication();
    const serve = server(dir);
    const total = ENTRIES.length;
    // The list is 3 pages (offsets 0, 7, 14). A loader that asks for a 4th has not stopped where it should: the fixture
    // refuses it with its own message, so such a loader fails the assertion at once instead of paging for ever.
    const paged = (change: (page: Record<string, unknown>) => Record<string, unknown>): FetchText => {
      let pages = 0;
      return async (url, init) => {
        if (url.includes("/api/v3/entries?") && (pages += 1) > 3) throw new Error(`paging fixture: entries page ${pages} asked for (${url}); the list has 3, so the loader did not stop`);
        const answer = await serve(url, init);
        if (!url.includes("/api/v3/entries?") || !url.endsWith("offset=7")) return answer;
        const page = JSON.parse(await answer.text()) as Record<string, unknown>;
        return { ok: true, status: 200, text: async () => json(change(page)) };
      };
    };
    const read = (fetcher: FetchText) => fetchV3Answers({ baseUrl: ORIGIN, fetcher });
    expect((await read(paged((page) => page))).entries).toEqual(ENTRIES);
    await expect(read(paged((page) => ({ ...page, total: total + 1 })))).rejects.toThrow(new RegExp(`offset=7 answered offset 7 of ${total + 1} entries, after ${total} entries`));
    await expect(read(paged((page) => ({ ...page, next_offset: 7 })))).rejects.toThrow(new RegExp(`offset=7 answered 7 entries from 7 of ${total} and next_offset 7: the pages do not cover the list once`));
    await expect(read(paged((page) => ({ ...page, next_offset: null })))).rejects.toThrow(new RegExp(`answered 7 entries from 7 of ${total} and next_offset null`));
    await expect(read(paged((page) => ({ ...page, offset: 0 })))).rejects.toThrow(new RegExp(`offset=7 answered offset 0 of ${total} entries`));
  });

  it("a Pi models folder missing a provider the directory routes, or holding another, is refused; pi.dev's answer must be models", async () => {
    const missing = publication();
    rmSync(join(missing.pi, "openai-codex.json"));
    expect(() => loadV3Published(missing.dir, missing.pi)).toThrow(/openai-codex\.json is missing: meta\.json's directory routes the Pi provider openai-codex, so .* is not the Pi models of this publication/);
    const other = publication();
    writeFileSync(join(other.pi, "openai-codex.json"), json({ id: "anthropic", models: PI.anthropic }));
    expect(() => loadV3Published(other.dir, other.pi)).toThrow(/openai-codex\.json does not hold the Pi provider openai-codex as \{ id, models \}/);
    const { dir } = publication();
    const serve = server(dir);
    const fetcher: FetchText = async (url, init) => (url.startsWith("https://pi.dev/") ? { ok: true, status: 200, text: async () => json({ "openai-codex": ["gpt-6"] }) } : serve(url, init));
    await expect(fetchV3Answers({ baseUrl: ORIGIN, fetcher, includePiModels: true })).rejects.toThrow(/the Pi models holds openai-codex, which is not an object of models/);
  });
});

describe("a save is bound to the publication it was verified as", () => {
  const saveOf = (snapshot: Snap = A): { dir: string; answers: V3Answers } => {
    const { dir: built, pi } = publication(snapshot);
    const answers = loadV3Published(built, pi);
    const dir = fresh("save");
    saveV3Answers(dir, answers);
    return { dir, answers };
  };

  const fault = (name: string): RegExp =>
    new RegExp(`${name.replace(".", "\\.")} is not the file saved with dataset 0123456789abcdef of 2026-12-01T10:00:00\\.000Z \\(contract 3\\) \\(sha256 [0-9a-f]{12}, the save recorded [0-9a-f]{12}\\): changed or taken from elsewhere since`);

  it("a file of another save is refused by loadV3Answers and loadAnswers alike", () => {
    // Saves of the same dataset built twice differ in meta.json only: the flat files state no snapshot.
    const { dir } = saveOf(A);
    const other = saveOf(A2).dir;
    expect(readFileSync(join(other, "readings.json")).equals(readFileSync(join(dir, "readings.json")))).toBe(true);
    cpSync(join(other, "meta.json"), join(dir, "meta.json"));
    expect(() => loadV3Answers(dir)).toThrow(fault("meta.json"));
    expect(() => loadAnswers(dir)).toThrow(fault("meta.json"));
    // A readings.json of other contents: the save of a publication where one reading has another name.
    const { dir: built, pi } = publication(A);
    edit(join(built, "readings", "deepseek.json"), (body) => ({ ...body, data: { ...(body.data as object), readings: readingsOf(body).map((one) => ({ ...one, name: `${one.name} (renamed)` })) } }));
    const renamed = fresh("save-renamed");
    saveV3Answers(renamed, loadV3Published(built, pi));
    const mixed = saveOf(A).dir;
    cpSync(join(renamed, "readings.json"), join(mixed, "readings.json"));
    expect(() => loadV3Answers(mixed)).toThrow(fault("readings.json"));
  });

  it("any saved file changed since, the legacy view and examples.json included, is refused", () => {
    for (const name of ["meta.json", "openapi.json", "examples.json", "entries.json", "readings.json", "pi-models.json", "summaries.json", "listings.json", "pi-providers.json"]) {
      const { dir } = saveOf(A);
      writeFileSync(join(dir, name), `${readFileSync(join(dir, name), "utf8").trimEnd()} \n`);
      expect(() => loadV3Answers(dir), name).toThrow(fault(name));
      expect(() => loadAnswers(dir), name).toThrow(fault(name));
    }
  });

  it("a file missing from the save, or the record itself unreadable, is refused", () => {
    const { dir } = saveOf();
    rmSync(join(dir, "summaries.json"));
    expect(() => loadV3Answers(dir)).toThrow(/summaries\.json is missing from the save of dataset 0123456789abcdef/);
    const second = saveOf().dir;
    edit(join(second, MANIFEST), (manifest) => ({ ...manifest, files: { ...(manifest.files as object), "readings.json": "not a digest" } }));
    expect(() => loadV3Answers(second)).toThrow(/snapshot\.json does not fit the v3 contract/);
  });

  it("a save whose record is consistent with mixed files still fails the publication's own checks at replay", () => {
    const meta = saveOf();
    cpSync(join(saveOf(A2).dir, "meta.json"), join(meta.dir, "meta.json"));
    resign(meta.dir);
    expect(() => loadV3Answers(meta.dir)).toThrow(/meta\.json is of dataset 0123456789abcdef of 2026-12-01T11:00:00\.000Z \(contract 3\), the save of dataset 0123456789abcdef of 2026-12-01T10:00:00\.000Z \(contract 3\) \(generated_at differ\)/);

    const shards = (change: (readings: ProviderReadingsJSON[]) => unknown[]): string => {
      const { dir } = saveOf();
      writeFileSync(join(dir, "readings.json"), `${json(change(readJson(join(dir, "readings.json")) as ProviderReadingsJSON[]))}\n`);
      resign(dir);
      return dir;
    };
    expect(() => loadV3Answers(shards((all) => [all[3]!, all[1]!, all[2]!, all[0]!]))).toThrow(/the readings of openai-codex stand where those of anthropic belong/);
    expect(() => loadV3Answers(shards((all) => [...all, all[2]!]))).toThrow(/the readings of deepseek are there more than once/);
    expect(() => loadV3Answers(shards((all) => all.filter((one) => one.provider !== "antigravity")))).toThrow(/no readings of antigravity \(listing-only\), of meta\.json's directory/);
    expect(() => loadV3Answers(shards((all) => [...all, { ...all[2]!, provider: "openai" }]))).toThrow(/readings of openai, a provider meta\.json's directory does not list/);
    expect(() => loadV3Answers(shards((all) => all.map((one) => (one.provider === "openai-codex" ? { ...one, readings: [{ ...one.readings[0]!, price: null }] } : one))))).toThrow(/readings\.json does not fit the v3 contract/);
    expect(() => loadAnswers(shards((all) => [all[3]!, all[1]!, all[2]!, all[0]!]))).toThrow(/stand where those of anthropic belong/);
  });

  it("the run's parent states the snapshot it saved: a save of another is refused", () => {
    const { dir, answers } = saveOf(A);
    expect(verifiedSnapshot(loadV3Answers(dir, undefined, verifiedSnapshot(answers)!))).toEqual(A);
    expect(() => loadV3Answers(dir, undefined, A2)).toThrow(/is of dataset 0123456789abcdef of 2026-12-01T10:00:00\.000Z \(contract 3\), not of dataset 0123456789abcdef of 2026-12-01T11:00:00\.000Z \(contract 3\) as expected \(generated_at differ\)/);
    expect(() => loadAnswers(dir, C)).toThrow(/as expected \(dataset_version differ\)/);
  });

  it("a folder without snapshot.json (an earlier save, or one cut short) is refused with what to do instead", () => {
    const { dir } = saveOf();
    rmSync(join(dir, MANIFEST));
    const message = /has no snapshot\.json: a check:clients save from before saves recorded their publication, or one cut short, so it is not read\. Its meta\.json says dataset 0123456789abcdef of 2026-12-01T10:00:00\.000Z \(contract 3\)\. Its entries\.json and readings\.json state no snapshot of their own.*npm run check:clients -- --published <v3 folder> --header-only --out <new folder>, then --dataset <new folder>\/providers\.dev/;
    expect(() => loadV3Answers(dir)).toThrow(message);
    expect(() => loadAnswers(dir)).toThrow(message);
    const empty = fresh("empty");
    mkdirSync(empty);
    expect(() => loadV3Answers(empty)).toThrow(/is neither a built v3 publication \(index\.json and readings\/\) nor a check:clients save \(snapshot\.json\)/);
    expect(() => loadAnswers(publication().dir)).toThrow(/is a built publication: the legacy view is read from a check:clients save/);
  });

  it("only answers a loader verified are saved, and only as they were verified", () => {
    const { answers } = saveOf();
    const dir = fresh("refused");
    expect(() => saveV3Answers(dir, { ...answers })).toThrow(/these answers were not returned by a loader that verified them/);
    const meta = loadV3Published(publication().dir);
    meta.meta = metaOf(A2);
    expect(() => saveV3Answers(dir, meta)).toThrow(/the answers' meta is of dataset 0123456789abcdef of 2026-12-01T11:00:00\.000Z \(contract 3\), verified as dataset 0123456789abcdef of 2026-12-01T10:00:00\.000Z \(contract 3\)/);
    const doubled = loadV3Published(publication().dir);
    doubled.readings.push(doubled.readings[2]!);
    expect(() => saveV3Answers(dir, doubled)).toThrow(/the readings of deepseek are there more than once/);
  });

  it("saving over a save replaces its record: the folder reads as the new one", () => {
    const { dir } = saveOf(A);
    const { dir: built2, pi } = publication(A2);
    saveV3Answers(dir, loadV3Published(built2, pi));
    expect(snapshotOf(loadV3Answers(dir).meta)).toEqual(A2);
    expect((readJson(join(dir, MANIFEST)) as { snapshot: Snap }).snapshot).toEqual(A2);
  });

  it("a save over a save, cut short, leaves no record: the folder is refused as cut short, not read as the old save", () => {
    const { dir } = saveOf(A);
    const { dir: built2, pi } = publication(A2);
    // openapi.json, the second file a save writes, cannot be written: the save stops after meta.json.
    rmSync(join(dir, "openapi.json"));
    mkdirSync(join(dir, "openapi.json"));
    expect(() => saveV3Answers(dir, loadV3Published(built2, pi))).toThrow(/EISDIR/);
    expect((readJson(join(dir, "meta.json")) as Snap).generated_at).toBe(A2.generated_at);
    expect(() => loadV3Answers(dir)).toThrow(/has no snapshot\.json: a check:clients save from before saves recorded their publication, or one cut short/);
  });
});
