import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bundleData } from "../scripts/lib/bundle-files.ts";
import { openapiBytes, responseValidators, validateV2Openapi, v2Structure, type V2Document } from "../scripts/lib/openapi-v2.ts";
import { readingDirectory } from "../src/core/v2/api.ts";
import { OPENAPI_BUDGET } from "../src/core/v2/openapi.ts";
import { V2_PATHS, v2Generation } from "../src/core/v2/routes.ts";
import { siteWorker } from "../worker/app.ts";
import { ROOT } from "./helpers.ts";

const published = join(ROOT, "data/published");
const read = (file: string): string => readFileSync(join(published, "v2", file), "utf8");
const bytes = read("openapi.json");
const document = JSON.parse(bytes) as V2Document;
const bundle = bundleData(published);
const directory = readingDirectory(read("meta.json"), read("index.json"));
const worker = siteWorker(() => bundle, directory);
const generation = `/data/v2/${v2Generation(bundle.meta)}/`;
const astra = `${V2_PATHS.entries}/openai/gpt-6.2-astra`;
const astraShard = `openai/${bundle.rows.find(({ ref }) => ref === "openai/gpt-6.2-astra")!.shard}.json`;

function binding(missing?: string) {
  const fetched: string[] = [];
  const ask = (path: string, init?: RequestInit) => worker.fetch(new Request(`https://providers.dev${path}`, init), { ASSETS: {
    async fetch(input) {
      const { pathname } = new URL(input instanceof Request ? input.url : input);
      fetched.push(pathname);
      if (pathname === missing) return new Response(null, { status: 404 });
      const file = pathname.startsWith(generation) ? join(published, "v2", pathname.slice(generation.length))
        : pathname === "/data/v2/examples.json" ? join(published, "v2/examples.json")
        : join(published, "site", pathname);
      return existsSync(file) ? new Response(readFileSync(file)) : new Response(null, { status: 404 });
    },
  } });
  return { ask, fetched };
}

const successfulRoutes = [
  [V2_PATHS.meta, "Meta"],
  [`${V2_PATHS.providers}?limit=3`, "ProviderPage"],
  [`${V2_PATHS.providers}/openai`, "ProviderResponse"],
  [`${V2_PATHS.entries}?provider=openai&limit=3`, "EntryPage"],
  [astra, "EntryResponse"],
  [`${astra}?expand=evidence,evaluations`, "EntryResponse"],
  [V2_PATHS.readings.replace("{provider}", "openai"), "ProviderReadingResponse"],
  [V2_PATHS.examples, "Examples"],
] as const;

describe("v2 structure and publication budgets", () => {
  it("matches the independent versioned structure record", () => {
    const record = JSON.parse(readFileSync(join(ROOT, "structure/api-v2.json"), "utf8"));
    expect(v2Structure(document)).toEqual(record);
    expect(Object.keys(document.paths).sort()).toEqual(Object.values(V2_PATHS).sort());
  });

  it("serves a complete OpenAPI 3.1 document with a shared schema graph within 200,000 bytes", async () => {
    const { ask } = binding();
    expect(await (await ask(V2_PATHS.openapi)).text()).toBe(bytes);
    expect(openapiBytes(document)).toBe(bytes);
    expect(Buffer.byteLength(bytes, "utf8")).toBeLessThanOrEqual(OPENAPI_BUDGET);
    expect(document.openapi).toBe("3.1.0");
    expect(document.info.version).toBe("2.3.0");
    expect(document.externalDocs.url).toBe(`https://providers.dev${V2_PATHS.docs}`);
    expect(document).not.toHaveProperty("x-guide");
    expect(bytes).not.toContain('"$defs"');
    await validateV2Openapi(document);
  });

  it("rejects an invalid OpenAPI structure and a broken component reference", async () => {
    const wrongPlacement = structuredClone(document);
    Object.assign(wrongPlacement.info, { externalDocs: document.externalDocs });
    await expect(validateV2Openapi(wrongPlacement)).rejects.toThrow(/Invalid OpenAPI 3\.1/);
    const badPointer = structuredClone(document);
    badPointer.components.schemas.Entry = { $ref: "#/components/schemas/Missing" };
    expect(() => openapiBytes(badPointer)).toThrow("Dangling OpenAPI reference");
  });

  it("validates published responses and error bodies against the emitted JSON Schemas", async () => {
    const validators = responseValidators(document);
    const { ask } = binding();
    for (const [path, schema] of successfulRoutes) {
      const response = await ask(path);
      expect(response.status, path).toBe(200);
      const validate = validators.get(schema)!;
      expect(validate(await response.json()), `${path} failed ${schema}: ${JSON.stringify(validate.errors)}`).toBe(true);
    }
    const { ask: incomplete } = binding(`${generation}entries/${astraShard}`);
    for (const [answer, code] of [
      [ask(`${astra}?expand=evidence,evidence`), 400],
      [ask(`${V2_PATHS.entries}/openai/unknown`), 404],
      [ask(astra, { method: "POST" }), 405],
      [incomplete(astra), 503],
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
      const response = await ask(`${V2_PATHS.entries}?offset=${offset}`);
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

describe("v2 Worker routes", () => {
  it("filters and pages both browse resources, keeping total and deterministic ordering", async () => {
    const { ask } = binding();
    const path = `${V2_PATHS.entries}?provider=openai&min_context=200000&sort=price_in`;
    const all = await (await ask(`${path}&limit=200`)).json() as { total: number; data: unknown[] };
    const second = await (await ask(`${path}&limit=3&offset=3`)).json() as Record<string, unknown>;
    expect(all.total).toBeGreaterThan(6);
    expect(second).toMatchObject({ total: all.total, next_offset: 6, data: all.data.slice(3, 6) });
    const providers = await (await ask(`${V2_PATHS.providers}?q=openai&limit=1`)).json() as { data: { name: string }[] };
    expect(providers.data[0]?.name).toMatch(/openai/i);
    const detail = await (await ask(`${V2_PATHS.providers}/openai`)).json() as { data: { provider: { entry_count: number }; entries: { name: string; model: string }[] } };
    expect(detail.data.entries).toHaveLength(detail.data.provider.entry_count);
    expect(detail.data.entries).toEqual([...detail.data.entries].sort((a, b) => a.name.localeCompare(b.name) || a.model.localeCompare(b.model)));
  });

  it("loads only the requested expansion assets, with distinct and canonical ETags", async () => {
    const { ask, fetched } = binding();
    const core = await ask(astra);
    expect(fetched.splice(0)).toEqual([`${generation}entries/${astraShard}`]);
    const { data: model } = await core.json() as { data: Record<string, unknown> };
    expect(model).not.toHaveProperty("evidence");
    expect(model).not.toHaveProperty("evaluations");
    const evidence = await ask(`${astra}?expand=evidence`);
    expect(fetched.splice(0)).toEqual([`${generation}entries/${astraShard}`, `${generation}evidence/${astraShard}`]);
    const evidenceOnly = await evidence.json() as { data: Record<string, unknown> };
    expect(evidenceOnly.data).toHaveProperty("evidence");
    expect(evidenceOnly.data).not.toHaveProperty("evaluations");
    const both = await ask(`${astra}?expand=evidence,evaluations`);
    const reversed = await ask(`${astra}?expand=evaluations,evidence`);
    const tag = both.headers.get("ETag")!;
    expect(new Set([core.headers.get("ETag"), evidence.headers.get("ETag"), tag]).size).toBe(3);
    expect(reversed.headers.get("ETag")).toBe(tag);
    expect(await reversed.text()).toBe(await both.text());
    const onlyEvaluations = await (await ask(`${astra}?expand=evaluations`)).json() as { data: Record<string, unknown> };
    expect(onlyEvaluations.data).toHaveProperty("evaluations");
    expect(onlyEvaluations.data).not.toHaveProperty("evidence");
  });

  it("decodes model segments once and rejects invalid queries consistently", async () => {
    const { ask } = binding();
    const raw = await ask(`${V2_PATHS.entries}/vercel/anthropic/claude-fable-5.2`);
    const encoded = await ask(`${V2_PATHS.entries}/vercel/anthropic%2Fclaude-fable-5.2`);
    expect(raw.status).toBe(200);
    expect(encoded.headers.get("ETag")).toBe(raw.headers.get("ETag"));
    expect(await encoded.text()).toBe(await raw.text());
    expect((await ask(`${V2_PATHS.entries}/vercel/anthropic%252Fclaude-fable-5.2`)).status).toBe(404);
    for (const query of ["expand=", "expand=evidence,", "expand=foo", "expand=evidence&expand=evaluations", "limit=1"]) {
      expect((await ask(`${astra}?${query}`)).status, query).toBe(400);
    }
    expect((await ask(`${V2_PATHS.entries}?limit=201`)).status).toBe(400);
    expect((await ask(`${V2_PATHS.entries}?offset=2&offset=3`)).status).toBe(400);
    expect((await ask(`${V2_PATHS.providers}/openai?view=full`)).status).toBe(400);
  });

  it("matches HEAD and 304 to the GET representation and serves the linked HTML guide", async () => {
    const { ask } = binding();
    for (const path of [...successfulRoutes.map(([url]) => url), V2_PATHS.openapi, V2_PATHS.docs]) {
      const get = await ask(path);
      const tag = get.headers.get("ETag")!;
      expect(get.status, path).toBe(200);
      expect(tag).toMatch(/^"[0-9a-f]{64}"$/);
      if (path === V2_PATHS.docs) {
        expect(get.headers.get("Content-Type")).toMatch(/^text\/html/);
        expect(await get.text()).toContain(`href="${V2_PATHS.openapi}"`);
      } else await get.body?.cancel();
      const head = await ask(path, { method: "HEAD" });
      expect(head.status, path).toBe(200);
      expect([...head.headers]).toEqual([...get.headers]);
      expect(await head.text()).toBe("");
      const unchanged = await ask(path, { headers: { "If-None-Match": `W/${tag}` } });
      expect(unchanged.status, path).toBe(304);
      expect([...unchanged.headers]).toEqual([...get.headers]);
      expect(await unchanged.text()).toBe("");
    }
  });

  it("reports a missing known asset as 503 and keeps private assets off public URLs", async () => {
    const file = `${generation}evaluations/${astraShard}`;
    const { ask } = binding(file);
    expect((await ask(astra)).status).toBe(200);
    const unavailable = await ask(`${astra}?expand=evaluations`, { headers: { "If-None-Match": "*" } });
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get("Retry-After")).toMatch(/^\d+$/);
    expect(unavailable.headers.get("Cache-Control")).toBe("no-store");
    expect((await ask(`${V2_PATHS.entries}/openai/unknown`)).status).toBe(404);
    expect((await ask(`${generation}entries/${astraShard}`)).status).toBe(404);
    expect((await ask(`${generation.replace("/data/v2/", "/data/%76%32/")}entries/${astraShard}`)).status).toBe(404);
  });
});
