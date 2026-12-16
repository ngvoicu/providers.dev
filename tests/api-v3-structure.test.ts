import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bundleData } from "../scripts/lib/bundle-files.ts";
import { openapiBytes, responseValidators, validateV3Openapi, v3Structure, type V3Document } from "../scripts/lib/openapi-v3.ts";
import { readingDirectory } from "../src/core/v3/api.ts";
import { OPENAPI_BUDGET } from "../src/core/v3/openapi.ts";
import { V3_PATHS, v3Generation } from "../src/core/v3/routes.ts";
import { siteWorker } from "../worker/app.ts";
import { ROOT } from "./helpers.ts";

const published = join(ROOT, "data/published");
const read = (file: string): string => readFileSync(join(published, "v3", file), "utf8");
const bytes = read("openapi.json");
const document = JSON.parse(bytes) as V3Document;
const bundle = bundleData(published);
const directory = readingDirectory(read("meta.json"), read("index.json"));
const worker = siteWorker(() => bundle, directory);
const generation = `/data/v3/${v3Generation(bundle.meta)}/`;

function binding(missing?: string) {
  const fetched: string[] = [];
  const ask = (path: string, init?: RequestInit) => worker.fetch(new Request(`https://providers.dev${path}`, init), { ASSETS: {
    async fetch(input) {
      const { pathname } = new URL(input instanceof Request ? input.url : input);
      fetched.push(pathname);
      if (pathname === missing) return new Response(null, { status: 404 });
      const file = pathname.startsWith(generation) ? join(published, "v3", pathname.slice(generation.length))
        : pathname === "/data/v3/examples.json" ? join(published, "v3/examples.json")
        : join(published, "site", pathname);
      return existsSync(file) ? new Response(readFileSync(file)) : new Response(null, { status: 404 });
    },
  } });
  return { ask, fetched };
}

const successfulRoutes = [
  [V3_PATHS.meta, "Meta"],
  [`${V3_PATHS.entries}?provider=openai&limit=3`, "EntryPage"],
  [V3_PATHS.readings.replace("{provider}", "openai"), "ProviderReadingResponse"],
  [V3_PATHS.planning, "PlanningResponse"],
  [V3_PATHS.examples, "Examples"],
] as const;

describe("v3 structure and publication budgets", () => {
  it("matches the independent versioned structure record and exposes only the 6 public routes", () => {
    const record = JSON.parse(readFileSync(join(ROOT, "structure/api-v3.json"), "utf8"));
    expect(v3Structure(document)).toEqual(record);
    expect(Object.keys(document.paths).sort()).toEqual(Object.values(V3_PATHS).sort());
    expect(Object.keys(document.paths)).toHaveLength(6);
  });

  it("serves a complete OpenAPI 3.1 document with a shared schema graph within budget", async () => {
    const { ask } = binding();
    expect(await (await ask(V3_PATHS.openapi)).text()).toBe(bytes);
    expect(openapiBytes(document)).toBe(bytes);
    expect(Buffer.byteLength(bytes, "utf8")).toBeLessThanOrEqual(OPENAPI_BUDGET);
    expect(document.openapi).toBe("3.1.0");
    expect(document.info.version).toBe("3.0.0");
    expect(document.externalDocs.url).toBe("https://providers.dev/docs/api/");
    expect(document).not.toHaveProperty("x-guide");
    expect(bytes).not.toContain('"$defs"');
    await validateV3Openapi(document);
  });

  it("rejects an invalid OpenAPI structure and a broken component reference", async () => {
    const wrongPlacement = structuredClone(document);
    Object.assign(wrongPlacement.info, { externalDocs: document.externalDocs });
    await expect(validateV3Openapi(wrongPlacement)).rejects.toThrow(/Invalid OpenAPI 3\.1/);
    const badPointer = structuredClone(document);
    badPointer.components.schemas.Reading = { $ref: "#/components/schemas/Missing" };
    expect(() => openapiBytes(badPointer)).toThrow("Dangling OpenAPI reference");
  });

  it("validates all published responses and error bodies against the emitted JSON Schemas", async () => {
    const validators = responseValidators(document);
    const { ask } = binding();
    for (const [path, schema] of successfulRoutes) {
      const response = await ask(path);
      expect(response.status, path).toBe(200);
      const validate = validators.get(schema)!;
      expect(validate(await response.json()), `${path} failed ${schema}: ${JSON.stringify(validate.errors)}`).toBe(true);
    }
    const { ask: incomplete } = binding(`${generation}readings/openai.json`);
    for (const [answer, code] of [
      [ask(`${V3_PATHS.entries}?limit=201`), 400],
      [ask(`${V3_PATHS.readings.replace("{provider}", "no-such-provider")}`), 404],
      [ask(V3_PATHS.meta, { method: "POST" }), 405],
      [incomplete(V3_PATHS.readings.replace("{provider}", "openai")), 503],
    ] as const) {
      const response = await answer;
      expect(response.status).toBe(code);
      expect(validators.get("Error")!(await response.json())).toBe(true);
    }
  });

  it("keeps actual entry pages within the row and framing budget across the full traversal", async () => {
    const { ask } = binding();
    let rows = 0;
    let rowBytes = 0;
    let pageBytes = 0;
    let offset: number | null = 0;
    const found = new Set<string>();
    while (offset !== null) {
      const response = await ask(`${V3_PATHS.entries}?offset=${offset}`);
      expect(response.status).toBe(200);
      const body = await response.text();
      const page = JSON.parse(body) as { meta: unknown; next_offset: number | null; total: number; data: { provider: string; model: string }[] };
      expect(page.meta).toEqual(directory.snapshot);
      expect(page.total).toBe(bundle.rows.length);
      offset = page.next_offset;
      pageBytes += Buffer.byteLength(body);
      rows += page.data.length;
      for (const row of page.data) {
        found.add(`${row.provider}/${row.model}`);
        rowBytes += Buffer.byteLength(JSON.stringify(row));
      }
    }
    expect(found.size).toBe(bundle.rows.length);
    expect(rows).toBe(bundle.rows.length);
    expect(Math.max(rowBytes, pageBytes) / rows).toBeLessThanOrEqual(2500);
  });
});

describe("v3 Worker routes", () => {
  it("filters and pages /api/v3/entries deterministically and rejects invalid queries", async () => {
    const { ask } = binding();
    const path = `${V3_PATHS.entries}?provider=openai&min_context=200000&sort=price_in`;
    const all = await (await ask(`${path}&limit=200`)).json() as { total: number; data: unknown[] };
    const second = await (await ask(`${path}&limit=3&offset=3`)).json() as Record<string, unknown>;
    expect(all.total).toBeGreaterThan(6);
    expect(second).toMatchObject({ total: all.total, next_offset: 6, data: all.data.slice(3, 6) });
    for (const bad of [
      `${V3_PATHS.entries}?limit=201`,
      `${V3_PATHS.entries}?offset=2&offset=3`,
      `${V3_PATHS.meta}?x=1`,
      `${V3_PATHS.planning}?x=1`,
      `${V3_PATHS.openapi}?x=1`,
      `${V3_PATHS.examples}?x=1`,
      `${V3_PATHS.readings.replace("{provider}", "openai")}?expand=evidence`,
    ]) {
      expect((await ask(bad)).status, bad).toBe(400);
    }
    // Eliminated routes from v2 surface answer 404.
    for (const gone of [
      "/api/v3/providers",
      "/api/v3/providers/openai",
      "/api/v3/entries/openai/gpt-6.2-astra",
      "/api/v3/docs/api",
      "/api/v2/meta",
      "/api/v2/entries",
      "/api/v2/readings/openai",
      "/api/v2/providers",
      "/api/v2/openapi.json",
      "/api/v2/examples.json",
      "/api/v2/docs/api",
      "/api/%76%32/meta",
      "/API/V2/META",
    ]) {
      expect((await ask(gone)).status, gone).toBe(404);
    }
  });

  it("matches HEAD, OPTIONS, and 304 to the GET representation across all 6 v3 routes", async () => {
    const { ask } = binding();
    for (const path of [...successfulRoutes.map(([url]) => url), V3_PATHS.openapi]) {
      const get = await ask(path);
      const tag = get.headers.get("ETag")!;
      expect(get.status, path).toBe(200);
      expect(tag).toMatch(/^"[0-9a-f]{64}"$/);
      expect(get.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(get.headers.get("X-Content-Type-Options")).toBe("nosniff");
      await get.body?.cancel();
      const head = await ask(path, { method: "HEAD" });
      expect(head.status, path).toBe(200);
      expect([...head.headers]).toEqual([...get.headers]);
      expect(await head.text()).toBe("");
      const unchanged = await ask(path, { headers: { "If-None-Match": `W/${tag}` } });
      expect(unchanged.status, path).toBe(304);
      expect([...unchanged.headers]).toEqual([...get.headers]);
      expect(await unchanged.text()).toBe("");
      const opt = await ask(path, { method: "OPTIONS" });
      expect(opt.status, path).toBe(204);
      expect(opt.headers.get("Access-Control-Allow-Methods")).toContain("GET");
    }
  });

  it("reports a missing known asset as 503 and blocks private /data/v3/** & /data/v2/** with zero asset reads", async () => {
    const { ask: missingPlanning } = binding(`${generation}planning.json`);
    const unavailable = await missingPlanning(V3_PATHS.planning, { headers: { "If-None-Match": "*" } });
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get("Retry-After")).toMatch(/^\d+$/);
    expect(unavailable.headers.get("Cache-Control")).toBe("no-store");

    const { ask, fetched } = binding();
    for (const priv of [
      `${generation}readings/openai.json`,
      `${generation}planning.json`,
      `${generation}openapi.json`,
      "/data/v3/examples.json",
      "/data/%76%33/examples.json",
      "/DATA/V3/examples.json",
      `/entries/%2e%2e/data/v3/examples.json`,
      `/entries/%252e%252e/data/v3/examples.json`,
      `/entries/..%5cdata/v3/examples.json`,
      "/data/v2/examples.json",
      "/data/%76%32/examples.json",
    ]) {
      const response = await ask(priv);
      expect(response.status, priv).toBe(404);
    }
    expect(fetched).toEqual([]);
  });
});
