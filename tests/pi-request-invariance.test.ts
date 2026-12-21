// Pi's model catalog is imported (data/pi/, behind the fence of scripts/lib/pi-fence.ts) as the last source of an
// entry's limits and price and as a fourth list of a provider's models. What it never reaches: what an API accepts in a
// request (Reading.request, src/core/v3/request.ts), the Pi routes (meta.directory.pi_routes) and the planning of
// measurements (/api/v3/planning). The repository's data is published four ways: with its Pi snapshot, without data/pi/,
// with a whole snapshot made to contradict every value (other limits, prices and lifetimes for every model, models no
// other source has), and with a broken one. Those three never differ; and where Pi gives a reading a limit, the limit
// says so: its source is pi.dev with Pi's date, never listing.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import { beforeAll, describe, expect, it } from "vitest";
import { storedPi } from "../scripts/lib/pi-sync.ts";
import { publish } from "../scripts/lib/publish.ts";
import { sync } from "../scripts/lib/sync.ts";
import type { Listing } from "../src/core/listings.ts";
import { PI_URL } from "../src/core/schema.ts";
import { ROOT, tempDataDir } from "./helpers.ts";

const DATA = join(ROOT, "data");
const NOW = () => new Date("2026-12-18T12:00:00Z");
const AT = "2026-12-18T11:00:00.000Z";

type PiState = "repository" | "absent" | "poisoned" | "broken";

/** One model of Pi's catalog, every value other than what any source states. */
const poisoned = (provider: string, id: string) => ({
  id, name: `Poisoned ${id}`, api: "openai-completions", provider, baseUrl: "https://poison.invalid/v1", reasoning: false, input: ["text"], type: "chat",
  cost: { input: 999, output: 999, cacheRead: 999, cacheWrite: 999, tiers: [{ inputTokensAbove: 1, input: 1, output: 1, cacheRead: 1, cacheWrite: 1 }] },
  contextWindow: 7, maxTokens: 3, promptCache: { short: 1, long: 2 },
  compat: { supportsStrictTools: false, supportsMidConvoToolChanges: false, forceAdaptiveThinking: true, supportsTemperature: false },
  thinkingLevelMap: { minimal: null, high: "max" },
});

/** Every models.dev provider and every Pi provider, each with every model models.dev has for it and two of its own. */
function poisonedCatalog(): Map<string, Record<string, unknown>> {
  const piProviders = Object.keys((parse(readFileSync(join(DATA, "authored", "pi-providers.yaml"), "utf8")) as { providers: Record<string, unknown> }).providers);
  const upstream = readdirSync(join(DATA, "upstream", "providers")).map((file) => file.replace(/\.json$/, ""));
  const catalog = new Map<string, Record<string, unknown>>();
  for (const provider of new Set([...upstream, ...piProviders])) {
    const path = join(DATA, "upstream", "providers", `${provider}.json`);
    let ids = upstream.includes(provider) ? Object.keys((JSON.parse(readFileSync(path, "utf8")) as { models: Record<string, unknown> }).models) : [];
    if (provider === "google-ai-ultra") ids = ["gemini-helium", "gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen", "gemini-3.5-flash-lite"];
    catalog.set(provider, Object.fromEntries([...ids, "pi-only-model", "pi-only-model-2"].map((id) => [id, poisoned(provider, id)])));
  }
  return catalog;
}

/** A data folder over the repository's inputs; publish() writes only its published/. */
function dataDir(state: PiState): string {
  const dir = tempDataDir();
  for (const name of ["upstream", "sources", "authored", "examples"]) symlinkSync(join(DATA, name), join(dir, name));
  const status = JSON.parse(readFileSync(join(DATA, "sync-status.json"), "utf8")) as Record<string, unknown>;
  const { pi: _record, ...withoutPi } = status;
  if (state === "repository") {
    symlinkSync(join(DATA, "pi"), join(dir, "pi"));
    copyFileSync(join(DATA, "sync-status.json"), join(dir, "sync-status.json"));
    return dir;
  }
  if (state === "absent") {
    writeFileSync(join(dir, "sync-status.json"), JSON.stringify(withoutPi));
    return dir;
  }
  const pi = join(dir, "pi");
  mkdirSync(join(pi, "providers"), { recursive: true });
  const meta = { source: PI_URL, fetched_at: AT, checked_at: AT, revision: "sha256-poisoned", sha256: "0".repeat(64) };
  if (state === "broken") {
    writeFileSync(join(dir, "sync-status.json"), JSON.stringify({ ...withoutPi, pi: { last_attempt_at: AT, status: "failed", error: "pi.dev answered HTTP 503" } }));
    writeFileSync(join(pi, "meta.json"), JSON.stringify({ ...meta, providers: 1, models: 1 }));
    writeFileSync(join(pi, "changed.json"), "{");
    writeFileSync(join(pi, "providers", "not-json.json"), "this is not JSON");
    return dir;
  }
  writeFileSync(join(dir, "sync-status.json"), JSON.stringify({ ...withoutPi, pi: { last_attempt_at: AT, status: "updated" } }));
  const catalog = poisonedCatalog();
  for (const [provider, models] of catalog) writeFileSync(join(pi, "providers", `${provider}.json`), JSON.stringify({ id: provider, models }, null, 1));
  const models = [...catalog.values()].reduce((sum, one) => sum + Object.keys(one).length, 0);
  writeFileSync(join(pi, "meta.json"), JSON.stringify({ ...meta, providers: catalog.size, models }));
  return dir;
}

/** Every file under a folder, by its path in it. */
function files(dir: string, at = dir): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (const name of readdirSync(at)) {
    const path = join(at, name);
    if (statSync(path).isDirectory()) for (const [key, bytes] of files(dir, path)) out.set(key, bytes);
    else out.set(relative(dir, path), readFileSync(path));
  }
  return out;
}

interface Stamp { value: number; source: string; date: string | null }
interface Reading { model: string; listing_only?: true; access?: string; limits?: { input_window?: Stamp; max_output?: Stamp }; price?: { source?: string }; request?: Record<string, unknown> }
interface Built { files: Map<string, Buffer>; readings: Map<string, Reading>; json: <T>(path: string) => T }

function built(state: PiState): Built {
  const dir = dataDir(state);
  const report = publish({ dataDir: dir, rootDir: ROOT, now: NOW, v3: true, log: () => {} });
  expect(report.errors, state).toEqual([]);
  const out = files(join(dir, "published"));
  const json = <T>(path: string): T => JSON.parse(out.get(path)!.toString("utf8")) as T;
  const readings = new Map<string, Reading>();
  for (const path of out.keys()) {
    if (!path.startsWith("v3/readings/")) continue;
    const { data } = json<{ data: { provider: string; readings: Reading[] } }>(path);
    for (const reading of data.readings) readings.set(`${data.provider}/${reading.model}`, reading);
  }
  return { files: out, readings, json };
}

/** Each reading's request blocks, by its ref, as published. */
const requestBlocks = (build: Built): Map<string, string> =>
  new Map([...build.readings].flatMap(([ref, reading]) => (reading.request ? [[ref, JSON.stringify(reading.request)] as const] : [])));

describe("Pi's catalog beside the request facts, the routes and the planning", () => {
  const builds = new Map<PiState, Built>();
  const states = ["repository", "absent", "poisoned", "broken"] as const;

  beforeAll(() => {
    for (const state of states) builds.set(state, built(state));
  }, 600_000);

  it("(a) publishes the same request blocks byte for byte with the repository's snapshot, without data/pi/, with a poisoned one and with a broken one", () => {
    const clean = requestBlocks(builds.get("absent")!);
    // The catalog and login discovery can pick up Claude 5.6 on separate days.
    const claude56 = [...builds.get("absent")!.readings.keys()].filter((ref) => /^(anthropic|claude-subscription)\/claude-(opus|sonnet)-5-6$/.test(ref));
    expect(clean.size).toBe(79 + claude56.length);
    for (const [, block] of clean) expect(block).not.toMatch(/"pi\.dev"|"listing"/);
    for (const state of states) expect(requestBlocks(builds.get(state)!), state).toEqual(clean);
    // Only Pi lists those models: a provider with request facts gets no block for them.
    const poisonedReadings = builds.get("poisoned")!.readings;
    for (const provider of ["anthropic", "openai", "moonshotai", "moonshotai-cn"]) {
      expect(poisonedReadings.get(`${provider}/pi-only-model`), provider).toMatchObject({ listing_only: true });
      expect(poisonedReadings.get(`${provider}/pi-only-model`)!.request, provider).toBeUndefined();
    }
  });

  it("(c) publishes the same Pi routes and planning, which names no Pi field, every way: only the dataset version moves", () => {
    const clean = builds.get("absent")!;
    const routes = (build: Built) => build.json<{ directory: { pi_routes: unknown[] } }>("v3/meta.json").directory.pi_routes;
    const plan = (build: Built) => build.json<{ meta: { dataset_version: string }; data: unknown }>("v3/planning.json");
    for (const state of states) {
      const build = builds.get(state)!;
      expect(routes(build), state).toEqual(routes(clean));
      // A limit or price only Pi states, and a model only Pi lists, are no part of the plan's document.
      expect(JSON.stringify(plan(build).data), state).toBe(JSON.stringify(plan(clean).data));
      expect(plan(build).meta.dataset_version, state).toBe(build.json<{ dataset_version: string }>("v3/meta.json").dataset_version);
      const planning = build.files.get("v3/planning.json")!.toString("utf8");
      expect(planning, state).not.toContain('"pi_standing"');
      expect(planning, state).not.toContain('"pi":');
    }
    expect(routes(clean)).toHaveLength(44);
  });

  it("(b) stamps every limit Pi's catalog gives a listed model pi.dev, with Pi's date: none is published as the listing's", () => {
    const build = builds.get("repository")!;
    let stamped = 0;
    for (const path of build.files.keys()) {
      if (!path.startsWith("site/data/listings/")) continue;
      const listing = build.json<Listing>(path);
      for (const row of listing.models ?? []) {
        const ref = `${listing.provider}/${row.entry?.provider === listing.provider ? row.entry.model : row.id}`;
        const reading = build.readings.get(ref);
        if (!reading) continue;
        for (const [quantity, field] of [["input_window", row.max_input !== null ? "max_input" : "context_window"], ["max_output", "max_output"]] as const) {
          if (row.sources[field] !== "pi.dev" || row[field] === null) continue;
          const limit = reading.limits?.[quantity];
          if (reading.listing_only) {
            expect(limit, `${ref} ${quantity}`).toEqual({ value: row[field], source: "pi.dev", date: row.changed["pi.dev"] ?? listing.lists["pi.dev"]?.listed_at ?? null });
          } else {
            // An entry takes Pi's figure only as a statement of its own safe values: pi.dev, or another source's value.
            expect(limit?.source, `${ref} ${quantity}`).not.toBe("listing");
          }
          stamped += 1;
        }
      }
    }
    expect(stamped).toBeGreaterThan(400);
    // Google's page for the AI Ultra plan states no limit: each of its five models has Pi's two.
    for (const model of ["gemini-helium", "gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen", "gemini-3.5-flash-lite"]) {
      const { limits } = build.readings.get(`google-ai-ultra/${model}`)!;
      expect([limits?.input_window?.source, limits?.max_output?.source], model).toEqual(["pi.dev", "pi.dev"]);
    }
  });

  it("(b) gives no reading a value from pi.dev without data/pi/, and in the poisoned build every poisoned figure is pi.dev's and no price of a subscription is Pi's", () => {
    for (const [ref, reading] of builds.get("absent")!.readings) {
      expect([reading.limits?.input_window?.source, reading.limits?.max_output?.source, reading.price?.source], ref).not.toContain("pi.dev");
    }
    let poisonedLimits = 0;
    for (const [ref, reading] of builds.get("poisoned")!.readings) {
      const { input_window, max_output } = reading.limits ?? {};
      if (input_window?.value === 7) {
        expect(input_window.source, ref).toBe("pi.dev");
        poisonedLimits += 1;
      }
      if (max_output?.value === 3) {
        expect(max_output.source, ref).toBe("pi.dev");
        poisonedLimits += 1;
      }
      if (reading.price?.source === "pi.dev") expect(reading.access, ref).not.toBe("subscription");
    }
    expect(poisonedLimits).toBeGreaterThan(400);
  });

  it("states Pi's import in /api/v3/meta: the repository's snapshot, nothing without one, and a failed attempt where it is broken", () => {
    const piMeta = JSON.parse(readFileSync(join(DATA, "pi", "meta.json"), "utf8")) as { fetched_at: string; checked_at: string };
    const sources = (state: PiState) => builds.get(state)!.json<{ sources: { pi: unknown } }>("v3/meta.json").sources.pi;
    expect(sources("repository")).toEqual({ ok: true, fetched_at: piMeta.fetched_at, checked_at: piMeta.checked_at });
    expect(sources("absent")).toEqual({ ok: true, fetched_at: null, checked_at: null });
    expect(sources("poisoned")).toEqual({ ok: true, fetched_at: AT, checked_at: AT });
    expect(sources("broken")).toEqual({ ok: false, fetched_at: null, checked_at: null });
  });
});

describe("(d) the Pi part of the sync, offline", () => {
  it("imports the repository's catalog from a stand-in for pi.dev, asks nothing else, and stores what the build reads back", async () => {
    const stored = storedPi(DATA);
    if (stored.state !== "usable") throw new Error("the repository's Pi snapshot does not read");
    const dir = tempDataDir();
    for (const name of ["upstream", "sources", "authored"]) symlinkSync(join(DATA, name), join(dir, name));
    copyFileSync(join(DATA, "sync-status.json"), join(dir, "sync-status.json"));
    const asked: string[] = [];
    const fetch = async (input: string | URL | Request): Promise<Response> => {
      const url = String(input instanceof Request ? input.url : input);
      asked.push(url);
      if (url !== PI_URL) throw new Error(`no network: ${url}`);
      return new Response(JSON.stringify(stored.catalog), { headers: { etag: '"offline"' } });
    };
    const report = await sync({ dataDir: dir, fetch: fetch as typeof globalThis.fetch, now: NOW, only: "pi" });
    expect(asked).toEqual([PI_URL]);
    expect(report).toMatchObject({ ok: true, pi: { status: "updated" }, upstream: { status: "skipped" } });
    const again = storedPi(dir);
    expect(again.state).toBe("usable");
    if (again.state !== "usable") return;
    expect(isDeepStrictEqual(again.catalog, stored.catalog)).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, "sync-status.json"), "utf8"))).toMatchObject({ pi: { status: "updated" } });
    // The changed ledger starts at the day of the import.
    const changed = JSON.parse(readFileSync(join(dir, "pi", "changed.json"), "utf8")) as { entries: Record<string, { changed: string }> };
    expect(Object.values(changed.entries).every((item) => item.changed === "2026-12-18")).toBe(true);
    expect(Object.keys(changed.entries).length).toBeGreaterThan(300);
  });
});
