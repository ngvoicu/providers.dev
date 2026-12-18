// Pi's model catalog is not imported. The publication of the repository's own data is byte for byte the same whether
// data/pi/ is absent or holds a snapshot made to contradict every value providers.dev publishes (other limits, prices
// and lifetimes for every model, models no other source has, Google AI Ultra's models with other inputs, a broken
// ledger and a file that is not JSON), and whether data/sync-status.json records a Pi import or not.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parse } from "yaml";
import { beforeAll, describe, expect, it } from "vitest";
import { publish } from "../scripts/lib/publish.ts";
import { ROOT, tempDataDir } from "./helpers.ts";

const DATA = join(ROOT, "data");
const NOW = () => new Date("2026-12-18T12:00:00Z");

/** One model of Pi's catalog, every value other than what any source states. */
const poisoned = (provider: string, id: string) => ({
  id, name: `Poisoned ${id}`, api: "openai-completions", provider, baseUrl: "https://poison.invalid/v1", reasoning: false, input: ["text"], type: "chat",
  cost: { input: 999, output: 999, cacheRead: 999, cacheWrite: 999, tiers: [{ inputTokensAbove: 1, input: 1, output: 1, cacheRead: 1, cacheWrite: 1 }] },
  contextWindow: 7, maxTokens: 3, promptCache: { short: 1, long: 2 },
  compat: { supportsStrictTools: false, supportsMidConvoToolChanges: false },
});

/** A data folder over the repository's inputs; publish() writes only its published/. */
function dataDir(poison: boolean): string {
  const dir = tempDataDir();
  for (const name of ["upstream", "sources", "authored", "examples"]) symlinkSync(join(DATA, name), join(dir, name));
  const status = JSON.parse(readFileSync(join(DATA, "sync-status.json"), "utf8")) as Record<string, unknown>;
  expect(status).not.toHaveProperty("pi");
  if (!poison) {
    copyFileSync(join(DATA, "sync-status.json"), join(dir, "sync-status.json"));
    return dir;
  }
  writeFileSync(join(dir, "sync-status.json"), JSON.stringify({ ...status, pi: { last_attempt_at: "2026-12-18T11:00:00.000Z", status: "failed", error: "pi.dev answered HTTP 503" } }));
  const pi = join(dir, "pi");
  mkdirSync(join(pi, "providers"), { recursive: true });
  writeFileSync(join(pi, "meta.json"), JSON.stringify({ source: "https://pi.dev/api/models", fetched_at: "2026-12-18T11:00:00.000Z", checked_at: "2026-12-18T11:00:00.000Z", revision: "sha256-poisoned", providers: 1, models: 1 }));
  writeFileSync(join(pi, "changed.json"), "{");
  writeFileSync(join(pi, "providers", "not-json.json"), "this is not JSON");
  // Every models.dev provider and every Pi provider, each with every model the catalog has for it and two of its own.
  const piProviders = Object.keys((parse(readFileSync(join(DATA, "authored", "pi-providers.yaml"), "utf8")) as { providers: Record<string, unknown> }).providers);
  const upstream = readdirSync(join(DATA, "upstream", "providers")).map((file) => file.replace(/\.json$/, ""));
  for (const provider of new Set([...upstream, ...piProviders, "google-ai-ultra"])) {
    let ids: string[] = [];
    try {
      ids = Object.keys((JSON.parse(readFileSync(join(DATA, "upstream", "providers", `${provider}.json`), "utf8")) as { models?: Record<string, unknown> }).models ?? {});
    } catch {
      // A Pi provider id models.dev does not have.
    }
    if (provider === "google-ai-ultra") ids = ["gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen", "gemini-3.5-flash-lite"];
    const models = Object.fromEntries([...ids, "pi-only-model", "pi-only-model-2"].map((id) => [id, poisoned(provider, id)]));
    writeFileSync(join(pi, "providers", `${provider}.json`), JSON.stringify({ id: provider, models }, null, 1));
  }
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

describe("the publication without Pi's catalog", () => {
  let clean: Map<string, Buffer>;
  let dirty: Map<string, Buffer>;
  const json = <T>(path: string): T => JSON.parse(clean.get(path)!.toString("utf8")) as T;

  beforeAll(() => {
    const builds = [false, true].map((poison) => {
      const dir = dataDir(poison);
      const report = publish({ dataDir: dir, rootDir: ROOT, now: NOW, v3: true, log: () => {} });
      expect(report.errors).toEqual([]);
      return files(join(dir, "published"));
    });
    [clean, dirty] = builds as [Map<string, Buffer>, Map<string, Buffer>];
  }, 180_000);

  it("is byte for byte the same with data/pi/ absent and poisoned: every file, the V3 meta, index, planning, readings and examples among them", () => {
    expect([...dirty.keys()].sort()).toEqual([...clean.keys()].sort());
    const differing = [...clean].filter(([path, bytes]) => !bytes.equals(dirty.get(path)!)).map(([path]) => path);
    expect(differing).toEqual([]);
    for (const path of ["v3/meta.json", "v3/index.json", "v3/planning.json", "v3/examples.json"]) expect(clean.has(path), path).toBe(true);
    expect([...clean.keys()].filter((path) => path.startsWith("v3/readings/")).length).toBeGreaterThan(300);
  });

  it("states Pi's catalog in its frozen shapes, and the 44 authored Pi routes", () => {
    const meta = json<{ dataset_version: string; sources: { pi: unknown }; directory: { pi_routes: unknown[] } }>("v3/meta.json");
    expect(meta.dataset_version).toMatch(/^[0-9a-f]{16}$/);
    expect(meta.sources.pi).toEqual({ ok: true, fetched_at: null, checked_at: null });
    expect(meta.directory.pi_routes).toHaveLength(44);
    const index = json<{ entries: { changed: Record<string, string | null>; client_drift: unknown[] }[] }>("v3/index.json");
    expect(index.entries.length).toBeGreaterThan(7000);
    for (const entry of index.entries) {
      expect(entry.changed["pi.dev"]).toBeNull();
      expect(entry.client_drift).toEqual([]);
    }
    const planning = clean.get("v3/planning.json")!.toString("utf8");
    expect(planning).not.toMatch(/"pi_standing":"(?!silent")/);
    expect(planning).not.toMatch(/"pi":\d/);
  });

  it("names no value from pi.dev in any reading or example", () => {
    for (const [path, bytes] of clean) {
      if (path.startsWith("v3/readings/") || path === "v3/examples.json") expect(bytes.includes('"source":"pi.dev"'), path).toBe(false);
    }
  });

  it("lists Google AI Ultra's four models on the vendor's own page, not on Pi's catalog", () => {
    const listing = json<{ basis: string; model_count: number; models: { id: string; listed_by: string[] }[]; evidence: { url: string }[] }>("site/data/listings/google-ai-ultra.json");
    expect(listing.basis).toBe("providers.dev");
    expect(listing.models.map(({ id, listed_by }) => [id, listed_by])).toEqual([
      ["gemini-4-neon", ["providers.dev"]],
      ["gemini-4-carbon", ["providers.dev"]],
      ["gemini-4-hydrogen", ["providers.dev"]],
      ["gemini-3.5-flash-lite", ["providers.dev"]],
    ]);
    // The page lists them; models.dev's records name the API models they inherit their names from.
    expect(listing.evidence[0]!.url).toBe("https://aistudio.google.com/docs/google-ai-plan-in-other-apps");
    expect(listing.evidence.filter(({ url }) => url.includes("pi.dev"))).toEqual([]);
  });
});
