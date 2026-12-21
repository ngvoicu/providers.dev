// The readings' `request` blocks (src/core/v3/request.ts): which readings get one, which source each fact takes, and
// what the build reports. Every fixture is written out here; the published data is checked at the end.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Listing, ListingModel } from "../src/core/listings.ts";
import type { ProviderDocsFile } from "../src/core/provider-docs/file.ts";
import type { Catalog, UpstreamCatalog } from "../src/core/schema.ts";
import { RequestApisFile } from "../src/core/schema/request-apis.ts";
import { requestBlocks, type RequestInput } from "../src/core/v3/request.ts";
import { ROOT } from "./helpers.ts";

const evidence = [{ kind: "documented" as const, url: "https://example.com/api", date: "2026-12-18" }];
const line = (more: Record<string, unknown> = {}) => ({ reason: "The provider documents the API.", evidence, ...more });

type Model = Record<string, unknown>;
/** A model with the given APIs, each with its capabilities, and the model-level fields given. */
const model = (id: string, apis: Record<string, Model>, more: Model = {}): Model => ({
  id, name: id, api: Object.fromEntries(Object.entries(apis).map(([api, capabilities]) => [api, { capabilities }])), ...more,
});
/** A published entry: the model, and what providers.dev did to it. */
const entry = (record: Model, own: { origin?: "upstream" | "added"; provenance?: { path: string; op: "set" }[] } = {}): Model => ({
  ...record, providers_dev: { origin: own.origin ?? "upstream", provenance: own.provenance ?? [] },
});
const providersOf = (providers: Record<string, Model[]>) =>
  Object.fromEntries(Object.entries(providers).map(([id, models]) => [id, { id, name: id, models: Object.fromEntries(models.map((one) => [one.id as string, one])) }]));
const row = (id: string): ListingModel => ({
  id, name: id, owner: null, entry: null, canonical: null, released: null, context_window: null, max_input: null, max_output: null,
  input_modalities: null, output_modalities: null, reasoning: null, web_search: null, aliases: [], variants: [], plans: [], hidden: null, removed_on: null,
  listed_by: ["models.dev"], changed: { "models.dev": null, "pi.dev": null }, sources: {} as ListingModel["sources"],
});
const listing = (provider: string, ids: string[]): Listing => ({ provider, models: ids.map(row) }) as unknown as Listing;
/** A documentation file of the given providers, with request facts of the given models on messages. */
const docs = (providers: string[], models: Record<string, Model>, more: Partial<ProviderDocsFile> = {}): ProviderDocsFile => ({
  id: "lab-docs", providers, models: {}, request: { messages: { page: "thinking", api_version: "2023-06-01", models } }, ...more,
}) as unknown as ProviderDocsFile;

function blocks(input: Partial<Omit<RequestInput, "apis">> & { apis: Record<string, Record<string, Model>> }) {
  return requestBlocks({
    catalog: {} as Catalog, upstream: {} as UpstreamCatalog, listings: [], docs: [], documented: new Set(), ...input,
    apis: RequestApisFile.parse(input.apis),
  });
}

describe("which readings get a request block", () => {
  const caps = { temperature: true, tools: { strict: true, updates: ["add", "remove"] } };
  const catalog = providersOf({
    lab: [entry(model("both", { messages: caps, "chat-completions": {} })), entry(model("other-api", { "chat-completions": {} }))],
  }) as unknown as Catalog;
  const upstream = providersOf({ lab: [model("listed", { messages: { temperature: false } }), model("listed-elsewhere", { responses: {} })] }) as unknown as UpstreamCatalog;
  const listings = [listing("lab", ["both", "listed", "listed-elsewhere", "listed-bare", "documented-only"])];
  const run = (more: Partial<RequestInput> = {}) => blocks({ apis: { lab: { messages: line({ api_version: "2023-06-01" }) } }, catalog, upstream, listings, ...more });

  it("an entry with the API, a listing-only model whose models.dev record has it, and nothing else", () => {
    const { blocks: made, issues } = run();
    expect([...made.keys()].sort()).toEqual(["lab/both", "lab/listed"]);
    expect(made.get("lab/both")).toEqual({
      messages: { source: "models.dev", sources: { api_version: "providers.dev" }, api_version: "2023-06-01", temperature: true, tools_strict: true, tools_updates: ["add", "remove"] },
    });
    expect(made.get("lab/listed")).toEqual({ messages: { source: "models.dev", sources: { api_version: "providers.dev" }, api_version: "2023-06-01", temperature: false } });
    expect(issues).toEqual([]);
  });

  it("a listing-only model the documentation names gets a block of the documentation's own", () => {
    const { blocks: made } = run({ docs: [docs(["lab"], { "documented-only": { row: "Lab Documented", thinking_types: { adaptive: true, disabled: false } } })] });
    expect(made.get("lab/documented-only")).toEqual({
      messages: { source: "provider-docs", sources: { api_version: "providers.dev" }, api_version: "2023-06-01", thinking_types: { adaptive: true, disabled: false } },
    });
  });

  it("an API a reading's entry does not offer gets none; a line without api_version states none", () => {
    const { blocks: made } = blocks({ apis: { lab: { "chat-completions": line() } }, catalog, upstream, listings });
    expect([...made.keys()].sort()).toEqual(["lab/both", "lab/other-api"]);
    expect(made.get("lab/both")).toEqual({ "chat-completions": { source: "models.dev" } });
  });
});

describe("which source each fact takes", () => {
  it("a fact a correction touched, or every fact of an added entry, is providers.dev's; the block's source follows who says the model is served", () => {
    const corrected = entry(model("m", { messages: { temperature: true, tools: { strict: false } } }), { provenance: [{ path: "api.messages.capabilities.tools.strict", op: "set" }] });
    const added = entry(model("own", { messages: { temperature: true } }), { origin: "added" });
    // providers.dev names the API; the temperature, stated on the model, is still models.dev's.
    const servedByUs = entry(model("named", { messages: {} }, { capabilities: { temperature: true } }), { provenance: [{ path: "api.messages", op: "set" }] });
    const { blocks: made } = blocks({ apis: { lab: { messages: line() } }, catalog: providersOf({ lab: [corrected, added, servedByUs] }) as unknown as Catalog });
    expect(made.get("lab/m")!.messages).toEqual({ source: "models.dev", sources: { tools_strict: "providers.dev" }, temperature: true, tools_strict: false });
    expect(made.get("lab/own")!.messages).toEqual({ source: "providers.dev", temperature: true });
    expect(made.get("lab/named")!.messages).toEqual({ source: "providers.dev", sources: { temperature: "models.dev" }, temperature: true });
  });

  it("tool facts and system_updates are read on the API only; temperature and the cache rules on the API, else on the model", () => {
    const onModel = entry(model("m", { messages: {} }, { capabilities: { temperature: false, tools: { strict: true }, system_updates: true, cache: { explicit: { min_tokens: 1024, max_breakpoints: 4, ttl: ["5m"] } } } }));
    const { blocks: made } = blocks({ apis: { lab: { messages: line() } }, catalog: providersOf({ lab: [onModel] }) as unknown as Catalog });
    expect(made.get("lab/m")!.messages).toEqual({ source: "models.dev", temperature: false, cache_rules: { explicit: { min_tokens: 1024, max_breakpoints: 4 } } });
  });

  it("an update of tools the contract does not know withholds the list (null) rather than dropping a value", () => {
    const unknown = entry(model("m", { messages: { tools: { updates: ["add", "reorder"], freeform: ["lark"], search: true } } }));
    const { blocks: made } = blocks({ apis: { lab: { messages: line() } }, catalog: providersOf({ lab: [unknown] }) as unknown as Catalog });
    expect(made.get("lab/m")!.messages).toEqual({ source: "models.dev", tools_updates: null, tools_freeform: ["lark"], tools_search: true });
  });

  it("the documentation overrides models.dev, warning once per model where they differ; it never overrides providers.dev", () => {
    const imported = entry(model("m", { messages: { temperature: true } }));
    const corrected = entry(model("c", { messages: { temperature: true } }), { provenance: [{ path: "api.messages.capabilities.temperature", op: "set" }] });
    const file = docs(["lab", "lab-two"], { m: { row: "M", temperature: false }, c: { row: "C", temperature: false } });
    const { blocks: made, issues } = blocks({
      apis: { lab: { messages: line({ api_version: "2023-06-01" }) } },
      catalog: providersOf({ lab: [imported, corrected] }) as unknown as Catalog,
      docs: [file, { ...file, id: "lab-docs-copy" } as ProviderDocsFile],
    });
    expect(made.get("lab/m")!.messages).toMatchObject({ source: "models.dev", sources: { temperature: "provider-docs" }, temperature: false });
    expect(made.get("lab/c")!.messages).toMatchObject({ source: "models.dev", sources: { temperature: "providers.dev" }, temperature: true });
    expect(issues.map(({ level, code, target }) => [level, code, target])).toEqual([["warning", "provider-docs-differs", "lab/m#request.messages.temperature"]]);
  });

  it("the documentation's cache rules reach only an entry the documentation was applied to", () => {
    const record = (id: string) => entry(model(id, { messages: { cache: { explicit: { targets: ["system"] } } } }));
    const file = docs(["lab"], {}, { models: { applied: { cache: { min_tokens: 4096 } }, overridden: { cache: { min_tokens: 4096 } } } } as unknown as Partial<ProviderDocsFile>);
    const { blocks: made } = blocks({
      apis: { lab: { messages: line() } },
      catalog: providersOf({ lab: [record("applied"), record("overridden")] }) as unknown as Catalog,
      docs: [file], documented: new Set(["lab/applied"]),
    });
    expect(made.get("lab/applied")!.messages).toEqual({ source: "models.dev", sources: { cache_rules: "provider-docs" }, cache_rules: { explicit: { targets: ["system"], min_tokens: 4096 } } });
    expect(made.get("lab/overridden")!.messages).toEqual({ source: "models.dev", cache_rules: { explicit: { targets: ["system"] } } });
  });
});

describe("a provider that serves another's API (same_api_as)", () => {
  const apis = {
    lab: { messages: line({ api_version: "2023-06-01" }) },
    plan: { messages: line({ api_version: "2023-06-01", same_api_as: "lab" }) },
  };
  const catalog = providersOf({
    lab: [entry(model("m", { messages: { temperature: true, tools: { strict: true } } }))],
    plan: [entry(model("m", { messages: {} }), { origin: "added" })],
  }) as unknown as Catalog;

  it("takes that provider's facts for the same model id, and the block is providers.dev's, which states the sameness", () => {
    const { blocks: made, issues } = blocks({ apis, catalog, docs: [docs(["lab"], { m: { row: "M", thinking_types: { adaptive: true } } })] });
    expect(made.get("plan/m")).toEqual({
      messages: { source: "providers.dev", sources: { thinking_types: "provider-docs", temperature: "models.dev", tools_strict: "models.dev" }, api_version: "2023-06-01", thinking_types: { adaptive: true }, temperature: true, tools_strict: true },
    });
    expect(issues).toEqual([]);
  });

  it("refuses a chain, a target without the API, and another API version", () => {
    for (const bad of [
      { ...apis, other: { messages: line({ api_version: "2023-06-01", same_api_as: "plan" }) } },
      { plan: { messages: line({ api_version: "2023-06-01", same_api_as: "lab" }) } },
      { lab: { messages: line({ api_version: "2023-06-01" }) }, plan: { messages: line({ api_version: "2024-01-01", same_api_as: "lab" }) } },
    ]) expect(RequestApisFile.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
});

describe("what the build reports", () => {
  it("an error for a provider with no reading, and for a documentation section of another API version; a warning for a documented model no reading has", () => {
    const { issues } = blocks({
      apis: { lab: { messages: line({ api_version: "2026-10-21" }) }, gone: { messages: line() } },
      catalog: providersOf({ lab: [entry(model("m", { messages: {} }))] }) as unknown as Catalog,
      docs: [docs(["lab"], { m: { row: "M", temperature: true }, "no-reading": { row: "None", temperature: true } })],
    });
    expect(issues.map(({ level, code, target }) => [level, code, target])).toEqual([
      ["error", "request-api-orphan", "data/authored/request-apis.yaml#gone"],
      ["error", "request-api-orphan", "lab-docs#request.messages"],
      ["warning", "provider-docs-orphan", "lab-docs#request.messages.no-reading"],
    ]);
  });
});

describe("the published request blocks", () => {
  const dir = join(ROOT, "data/published/v3/readings");
  type Block = { source: string; sources?: Record<string, string>; thinking_types?: unknown; temperature?: unknown };
  const readings = readdirSync(dir).flatMap((file) => {
    const { data } = JSON.parse(readFileSync(join(dir, file), "utf8")) as { data: { provider: string; readings: { model: string; request?: Record<string, Block> }[] } };
    return data.readings.map((one) => ({ ...one, provider: data.provider }));
  });
  const claude56 = readings.filter(({ provider, model }) =>
    (provider === "anthropic" || provider === "claude-subscription") && ["claude-opus-5-6", "claude-sonnet-5-6"].includes(model));
  const withBlocks = readings.filter((one) => one.request);
  const count = (provider: string, api: string) => withBlocks.filter((one) => one.provider === provider && one.request![api]).length;

  it("are on the providers and APIs data/authored/request-apis.yaml lists, and name no Pi or listing source", () => {
    expect([...new Set(withBlocks.map((one) => `${one.provider} ${Object.keys(one.request!).join(",")}`))].sort())
      .toEqual(["anthropic messages", "claude-subscription messages", "moonshotai chat-completions", "moonshotai-cn chat-completions", "openai responses"]);
    expect([count("anthropic", "messages"), count("claude-subscription", "messages"), count("openai", "responses"), count("moonshotai", "chat-completions"), count("moonshotai-cn", "chat-completions")])
      .toEqual([16 + claude56.filter((r) => r.provider === "anthropic").length, 14 + claude56.filter((r) => r.provider === "claude-subscription").length, 37, 6, 6]);
    for (const one of withBlocks) {
      for (const block of Object.values(one.request!)) {
        expect([block.source, ...Object.values(block.sources ?? {})], `${one.provider}/${one.model}`).not.toEqual(expect.arrayContaining(["pi.dev"]));
        expect([block.source, ...Object.values(block.sources ?? {})], `${one.provider}/${one.model}`).not.toEqual(expect.arrayContaining(["listing"]));
      }
    }
  });

  it("uses adaptive-only thinking for listed Claude 5.6 models and drops unsupported claims for retired Sonnet 4.5", () => {
    for (const reading of claude56) {
      expect(reading.request?.messages, reading.model).toMatchObject({
        thinking_types: { adaptive: true, enabled: false, between_tools: false, disabled: false },
        temperature: false,
      });
    }
    const retired = readings.find((r) => r.provider === "claude-subscription" && r.model === "claude-sonnet-4-5-20250929");
    expect(retired?.request?.messages?.thinking_types).toBeUndefined();
  });

  it("tell Opus 4.5 from Opus 4.6 on the Messages API: adaptive thinking and between_tools, as the Thinking table states", () => {
    const messages = (provider: string, id: string) => readings.find((one) => one.provider === provider && one.model === id)!.request!.messages!;
    for (const provider of ["anthropic", "claude-subscription"]) {
      expect(messages(provider, "claude-opus-4-5-20251101")).toMatchObject({ thinking_types: { adaptive: false, enabled: true, between_tools: false, disabled: true }, temperature: true });
      expect(messages(provider, "claude-opus-4-6")).toMatchObject({ thinking_types: { adaptive: true, enabled: true, between_tools: false, disabled: true }, temperature: true });
      expect(messages(provider, "claude-opus-5-5")).toMatchObject({ thinking_types: { adaptive: true, enabled: false, between_tools: false, disabled: false }, temperature: false });
    }
    expect(messages("claude-subscription", "claude-opus-4-6").source).toBe("providers.dev");
  });
});
