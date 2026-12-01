// The two client columns, run in a process of their own (scripts/check-clients.ts starts it): the code of
// pi-provimux and pi-cache-keeper, imported from their checkouts and called in Node, with Pi not started.
//
// Isolation: HOME and Pi's folder (PI_CODING_AGENT_DIR) are a temporary folder the parent made, so ~/.pi is neither
// read nor written; fetch answers only the two stand-ins below (the gateway's model list as the route gives it, and
// providers.dev's /api.json as saved) and refuses everything else, so no request leaves this process.
//
// Where a checkout exports its seam (docs/design/clients-read-as-is.md, section 6: pi-provimux's registeredValues,
// pi-cache-keeper's shownValues), the values are what that function gives, the one the extension itself reads them
// through. An older checkout is read through the adapters below, over what it exported then; a value only its index.ts
// puts together is marked not reached.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { askedLifetime, splitRef, type Dataset, type Route, type Situation } from "../../../src/core/reading.ts";
import type { ColumnValues, Field } from "./compare.ts";
import type { CheckedRoute } from "./routes.ts";
import type { GatewayAnswers } from "./gateway.ts";
import { loadAnswers } from "./answers.ts";
import type TypeScript from "typescript";

export interface Job {
  answersDir: string;
  gatewayFile: string;
  piProvimux: string;
  piCacheKeeper: string;
  routes: CheckedRoute[];
  out: string;
}

/** Per route id, per case label: each column's values, or null where the column does not apply to the route. */
export type JobResult = Record<string, Record<string, { pi_provimux: ColumnValues | null; pi_cache_keeper: ColumnValues | null }>>;

const GATEWAY = "http://gateway.check.invalid";
const PROVIDERS_DEV_CATALOG = "https://providers.dev/api.json";

/** The gateway's catalog channel of a providers.dev provider; a model of another provider is looked for in every channel. */
const CHANNELS: Record<string, string> = {
  "claude-subscription": "claude", anthropic: "claude", "openai-codex": "codex", openai: "codex", "github-copilot": "copilot",
  antigravity: "antigravity", devin: "devin", "meta-subscription": "meta", xai: "xai", google: "gemini", "google-vertex": "gemini",
};

type Json = Record<string, unknown>;
type Cost = { input: number; output: number; cacheRead: number; cacheWrite: number; tiers?: Array<{ inputTokensAbove: number; input: number; output: number; cacheRead: number; cacheWrite: number }> };

/** A number as the client holds it (0 included: the comparison reads a client's 0 as unknown); anything else is none. */
const known = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);

/** The rates of a Pi cost for a request of that size: the tier with the largest inputTokensAbove it is above. */
function costAt(cost: Cost | undefined, tokens: number): Partial<Record<Field, number | null>> {
  if (!cost) return { "price.input": null, "price.output": null, "price.cache_read": null, "price.cache_write": null };
  const tier = [...(cost.tiers ?? [])].sort((a, b) => b.inputTokensAbove - a.inputTokensAbove).find((one) => tokens > one.inputTokensAbove);
  const rates = tier ?? cost;
  return { "price.input": known(rates.input), "price.output": known(rates.output), "price.cache_read": known(rates.cacheRead), "price.cache_write": known(rates.cacheWrite) };
}

async function main(): Promise<void> {
  const jobFile = process.argv[2];
  if (!jobFile) throw new Error("usage: client-runner.ts <job.json>");
  const job = JSON.parse(readFileSync(jobFile, "utf8")) as Job;
  const answers = loadAnswers(job.answersDir);
  const gateway = JSON.parse(readFileSync(job.gatewayFile, "utf8")) as GatewayAnswers;
  const data: Dataset = answers.dataset;
  const catalogText = JSON.stringify(answers.catalog);

  // The extensions are TypeScript with syntax Node does not strip (parameter properties): compiled as they load.
  const ts = createRequire(join(fileURLToPath(import.meta.url), "../../../../package.json"))("typescript") as Pick<typeof TypeScript, "transpileModule" | "ModuleKind" | "ScriptTarget">;
  const roots = [job.piProvimux, job.piCacheKeeper].map((dir) => `${dir.replace(/\/+$/, "")}/`);
  registerHooks({
    load(url, context, next) {
      if (url.startsWith("file:") && url.endsWith(".ts")) {
        const path = fileURLToPath(url);
        if (roots.some((root) => path.startsWith(root)) && !path.includes("/node_modules/")) {
          const source = ts.transpileModule(readFileSync(path, "utf8").toString(), { fileName: path, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
          return { format: "module", source, shortCircuit: true };
        }
      }
      return next(url, context);
    },
  });

  let gatewayModels: Json[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith(`${GATEWAY}/v1/models`)) return Response.json({ models: gatewayModels });
    if (url === PROVIDERS_DEV_CATALOG) return new Response(catalogText, { headers: { "content-type": "application/json" } });
    throw new Error(`check:clients: no request leaves the clients' process (${url})`);
  }) as typeof fetch;

  type Exports = Record<string, (...args: never[]) => unknown>;
  const importFrom = async <K extends string>(dir: string, file: string, names: readonly K[]): Promise<Record<K, Exports[string]>> => {
    const module = (await import(pathToFileURL(join(dir, file)).href)) as Partial<Exports>;
    for (const name of names) if (typeof module[name] !== "function") throw new Error(`${join(dir, file)} exports no ${name}`);
    return module as Record<K, Exports[string]>;
  };
  // pi-provimux's seam (section 6): registeredValues, where its checkout exports it; else the adapters below.
  const ppmSeam = existsSync(join(job.piProvimux, "extensions/registered.ts"))
    ? ((await import(pathToFileURL(join(job.piProvimux, "extensions/registered.ts")).href)) as Partial<Exports>).registeredValues
    : undefined;
  const ppmLib = ppmSeam ? undefined : await importFrom(job.piProvimux, "extensions/lib.ts", ["loadMappedModels"] as const);
  const ppmFigures = existsSync(join(job.piProvimux, "extensions/figures.ts"))
    ? await importFrom(job.piProvimux, "extensions/figures.ts", ["parseFigures", "firstAccountEntries", "handOnFigures"] as const)
    : undefined;
  // pi-cache-keeper's seam (section 6): shownValues, where its checkout exports it; else the adapters below.
  const pckSeam = existsSync(join(job.piCacheKeeper, "shown.ts"))
    ? ((await import(pathToFileURL(join(job.piCacheKeeper, "shown.ts")).href)) as Partial<Exports>).shownValues
    : undefined;
  const pckData = pckSeam ? undefined : await importFrom(job.piCacheKeeper, "model-data.ts", ["factsOf", "lookupsFor", "findFacts", "desiredOverride", "accessVia", "usableLifetime", "parseGatewayFigures"] as const);
  // apiTwin is pi-cache-keeper's before 0.11.5, which counted a subscription at its API twin's price; from 0.11.5
  // findFacts reads the entry's own reference price, and there is no twin.
  const pckApiTwin = (pckData as Partial<Exports> | undefined)?.apiTwin;
  const pckState = pckSeam ? undefined : await importFrom(job.piCacheKeeper, "cache-state.ts", ["lifetimeFor"] as const);
  const call = <T>(fn: (...args: never[]) => unknown, ...args: unknown[]): T => (fn as (...a: unknown[]) => T)(...args);

  const summaries = data.summaries as Array<Json & { ref: string; provider: string; model: string; access: string; canonical_id: string | null; request_controls: { items: Array<{ id: string; options: Array<{ value: unknown }> | null }> } }>;
  const byRef = new Map(summaries.map((one) => [one.ref, one]));
  const figuresHeld = ppmFigures && gateway.figures_answer ? call<unknown>(ppmFigures.parseFigures, gateway.figures_answer.figures) : undefined;
  const result: JobResult = {};
  const firstRef = (route: Route): string | null => (route.kind === "provimux" ? (route.accounts[0]?.answered[0] ?? route.accounts[0]?.expected ?? null) : null);
  const profileOf = (route: Route, ref: string | null, situation: Situation) => {
    const summary = ref ? byRef.get(ref) : undefined;
    return askedLifetime(summary ?? {}, situation, route.kind === "provimux" ? (route.accounts[0]?.adds ?? {}) : {}).profile ?? "short";
  };

  // ---- pi-provimux: the models it would register in Pi (loadMappedModels), for the gateway's models of the routes.
  const definitions = gateway.model_definitions;
  const catalogRow = (provider: string | null, model: string): Json | undefined => {
    const channels = provider && CHANNELS[provider] ? [CHANNELS[provider]] : Object.keys(definitions);
    for (const channel of channels) {
      const rows = definitions[channel] ?? [];
      const row = rows.find((one) => one.id === model) ?? rows.find((one) => typeof one.id === "string" && one.id.endsWith(`/${model}`));
      if (row) return row;
    }
    return undefined;
  };
  interface GatewayModel { id: string; owner: string | undefined; model: Json; route: CheckedRoute }
  const gatewayModelOf = (checked: CheckedRoute): GatewayModel | null => {
    const { route } = checked;
    if (route.kind !== "provimux") return null;
    const ref = firstRef(route);
    const provider = ref ? (splitRef(ref)?.provider ?? null) : (checked.id.match(/ on a (\S+) /)?.[1] ?? null);
    const row = catalogRow(provider, route.model);
    const id = typeof row?.id === "string" ? row.id : route.model;
    const tiers = (ref ? byRef.get(ref)?.request_controls.items.find((one) => one.id === "service_tier")?.options : null)?.map((one) => String(one.value)) ?? [];
    const thinking = row?.thinking as { levels?: string[] } | undefined;
    const model: Json = {
      slug: id,
      ...(typeof row?.display_name === "string" ? { display_name: row.display_name } : {}),
      ...(typeof (row?.context_length ?? row?.inputTokenLimit) === "number" ? { context_window: row?.context_length ?? row?.inputTokenLimit } : {}),
      ...(typeof (row?.max_completion_tokens ?? row?.outputTokenLimit) === "number" ? { max_tokens: row?.max_completion_tokens ?? row?.outputTokenLimit } : {}),
      ...(Array.isArray(row?.supportedInputModalities) ? { input_modalities: row.supportedInputModalities } : {}),
      supported_reasoning_levels: thinking?.levels ?? [],
      ...(tiers.length > 0 ? { service_tiers: tiers } : {}),
    };
    return { id, owner: typeof row?.owned_by === "string" ? row.owned_by : undefined, model, route: checked };
  };
  const gatewayRoutes = job.routes.map(gatewayModelOf).filter((one): one is GatewayModel => one !== null);
  // Batches of models with distinct ids: one gateway list each, as a gateway lists a name once.
  const batches: GatewayModel[][] = [];
  for (const one of gatewayRoutes) {
    const batch = batches.find((list) => !list.some((other) => other.id === one.id));
    if (batch) batch.push(one);
    else batches.push([one]);
  }
  const registered = new Map<string, { plain?: Json; fast?: Json }>();
  for (const batch of ppmLib && ppmFigures ? batches : []) {
    const sources = {
      owners: new Map(batch.flatMap((one) => (one.owner ? [[one.id, one.owner] as const] : []))),
      accounts: new Map(),
      figures: figuresHeld,
      answers: true,
      read: true,
      firstEntries: new Map(batch.flatMap((one) => {
        const route = one.route.route as Extract<Route, { kind: "provimux" }>;
        const rows = route.accounts.map((account) => ({ provider: "account", kind: account.access === "login" ? "oauth" : "api-key", answered: account.answered.map((entry) => ({ entry, day: "2026-12-01" })) }));
        const entries = call<string[]>(ppmFigures!.firstAccountEntries, rows);
        return entries.length > 0 ? [[one.id, entries] as const] : [];
      })),
    };
    gatewayModels = batch.map((one) => one.model);
    for (const fast of [false, true]) {
      const loaded = await call<Promise<{ models: Json[] }>>(ppmLib!.loadMappedModels, GATEWAY, "check-key", fast, process.env.PI_CODING_AGENT_DIR, undefined, "auto", { readSources: async () => sources, figures: true });
      for (const model of loaded.models) {
        const id = String(model.id);
        const held = registered.get(id) ?? {};
        if (fast) held.fast = model;
        else held.plain = model;
        registered.set(id, held);
      }
    }
  }
  const piProvimuxValues = (one: GatewayModel, situation: Situation): ColumnValues => {
    if (ppmSeam) {
      // What it registers in Pi for the model: providers.dev's values for the route, as its own function gives them.
      const values = call<{ price: Record<string, number | null>; window: number | null; max_output: number | null; reasoning_levels: string[] | null; input_kinds: string[] | null }>(ppmSeam, data, one.route.route, situation);
      return {
        values: {
          "price.input": values.price.input ?? null,
          "price.output": values.price.output ?? null,
          "price.cache_read": values.price.cache_read ?? null,
          "price.cache_write": values.price.cache_write ?? null,
          window: values.window,
          max_output: values.max_output,
          reasoning_levels: values.reasoning_levels,
          input_kinds: values.input_kinds,
        },
        notReached: [],
      };
    }
    const fastTier = situation.service_tier === "priority" || situation.service_tier === "ultrafast";
    if (situation.service_tier !== null && !fastTier) {
      return { values: {}, notReached: ["price.input", "price.output", "price.cache_read", "price.cache_write", "window", "max_output", "reasoning_levels", "input_kinds"] };
    }
    const model = (fastTier ? registered.get(one.id)?.fast : registered.get(one.id)?.plain) as (Json & { cost: Cost; reasoning: boolean; input: string[]; thinkingLevelMap?: Record<string, string | null> }) | undefined;
    if (!model) return { values: {}, notReached: ["price.input", "price.output", "price.cache_read", "price.cache_write", "window", "max_output", "reasoning_levels", "input_kinds"] };
    const levels = !model.reasoning ? [] : model.thinkingLevelMap ? [...new Set(Object.values(model.thinkingLevelMap).filter((level): level is string => typeof level === "string"))] : null;
    return {
      values: { ...costAt(model.cost, situation.input_tokens), window: known(model.contextWindow), max_output: known(model.maxTokens), reasoning_levels: levels, input_kinds: model.input },
      notReached: [],
    };
  };

  // ---- pi-cache-keeper: what its footer shows and its keep-warm acts on.
  const pckValues = (route: Route, situation: Situation): ColumnValues => {
    // What its footer shows, its keep-warm acts on and its compaction counts with, as its own function gives it.
    const values = call<{ access: string | null; price: Record<string, number | null>; window: number | null; max_output: number | null; lifetime_s: number | null; long_retention: { value: string } | null }>(pckSeam!, data, route, situation);
    return {
      values: {
        access: values.access,
        "price.input": values.price.input ?? null,
        "price.output": values.price.output ?? null,
        "price.cache_read": values.price.cache_read ?? null,
        "price.cache_write": values.price.cache_write ?? null,
        window: values.window,
        max_output: values.max_output,
        lifetime_s: values.lifetime_s,
        long_retention: values.long_retention?.value ?? null,
      },
      notReached: [],
    };
  };
  const providersFacts: Record<string, Record<string, unknown>> = {};
  const kinds: Record<string, { access?: string; canonical?: string }> = {};
  for (const summary of pckData ? summaries : []) {
    (providersFacts[summary.provider] ??= {})[summary.model] = call(pckData!.factsOf, summary);
    kinds[summary.ref] = { access: summary.access, ...(summary.canonical_id?.includes("/") ? { canonical: summary.canonical_id } : {}) };
  }
  const match: Record<string, { apiKey: string[] | null; login: string[] | null }> = {};
  for (const one of data.pi_providers as Array<{ pi_provider: string; api_key: { providers: string[] } | null; login: { providers: string[] } | null }>) {
    match[one.pi_provider] = { apiKey: one.api_key?.providers ?? null, login: one.login?.providers ?? null };
  }
  // pi-provimux hands on no figures once it reads providers.dev itself: pi-cache-keeper then has none from it.
  const pckFigures = pckData && ppmFigures && figuresHeld ? call<{ entries: Record<string, { access?: string }> } | undefined>(pckData.parseGatewayFigures, call(ppmFigures.handOnFigures, figuresHeld)) : undefined;
  const ACCESS: Record<string, string> = { sub: "subscription", api: "api", subscription: "subscription" };
  const lifetimeSeconds = (lifetime: { ms: number } | undefined) => (lifetime ? lifetime.ms / 1000 : null);

  const pckPi = (route: Extract<Route, { kind: "pi_key" | "pi_login" }>, situation: Situation): ColumnValues => {
    const piModel = answers.piModels[route.pi_provider]?.[route.pi_model] as (Json & { cost: Cost; contextWindow: number; maxTokens: number; promptCache?: { short?: number; long?: number } }) | undefined;
    if (!piModel) return { values: {}, notReached: ["access", "price.input", "price.output", "price.cache_read", "price.cache_write", "window", "max_output", "lifetime_s"] };
    const subscription = route.kind === "pi_login";
    const lookups = call<Array<{ provider: string; model: string }>>(pckData!.lookupsFor, { provider: route.pi_provider, id: route.pi_model }, { subscription }, match);
    const found = call<{ facts: Json; refs: string[] }>(pckData!.findFacts, lookups, providersFacts);
    const override = call<{ contextWindow?: number; maxTokens?: number; cost?: Cost; promptCache?: { short?: number; long?: number } }>(pckData!.desiredOverride, { provider: route.pi_provider, id: route.pi_model, contextWindow: piModel.contextWindow, maxTokens: piModel.maxTokens, promptCache: piModel.promptCache, cost: piModel.cost }, found.facts, {});
    const promptCache = { ...(piModel.promptCache ?? {}), ...(override.promptCache ?? {}) };
    const shown = { ...piModel, contextWindow: override.contextWindow ?? piModel.contextWindow, maxTokens: override.maxTokens ?? piModel.maxTokens, cost: override.cost ?? piModel.cost, ...(Object.keys(promptCache).length > 0 ? { promptCache } : {}) };
    const profile = profileOf(route, found.refs[0] ?? null, situation);
    return {
      values: {
        access: ACCESS[call<string>(pckData!.accessVia, { subscription })] ?? null,
        ...costAt(shown.cost, situation.input_tokens),
        window: known(shown.contextWindow),
        max_output: known(shown.maxTokens),
        lifetime_s: lifetimeSeconds(call<{ ms: number } | undefined>(pckState!.lifetimeFor, shown, profile)),
      },
      notReached: ["long_retention"],
    };
  };

  /** Through pi-provimux: after an answer named the first account's entry, as index.ts's shownModel lays it out. */
  const pckGateway = (route: Extract<Route, { kind: "provimux" }>, situation: Situation): ColumnValues => {
    const entry = firstRef(route);
    const subscription = route.accounts[0]?.access === "login";
    const upstream = { provider: entry ? (splitRef(entry)?.provider ?? "provimux") : "provimux", subscription };
    const lookups = call<unknown[]>(pckData!.lookupsFor, { provider: "provimux", id: route.model }, { upstreams: [{ ...upstream, entry }] }, match);
    let found = call<{ facts: { cost?: Cost; short?: number; long?: number } }>(pckData!.findFacts, lookups, providersFacts, pckFigures);
    const access = entry ? ((pckFigures && Object.hasOwn(pckFigures.entries, entry) ? pckFigures.entries[entry]?.access : undefined) ?? kinds[entry]?.access) : undefined;
    if (!found.facts.cost && entry && pckApiTwin) {
      const isSubscription = access !== undefined ? access === "subscription" : subscription;
      const twin = isSubscription ? call<{ ref: string; cost: Cost } | undefined>(pckApiTwin, entry, { figures: pckFigures, providers: providersFacts, kinds }) : undefined;
      if (twin) found = { ...found, facts: { ...found.facts, cost: twin.cost } };
    }
    const profile = profileOf(route, entry, situation);
    const usable = call<number | undefined>(pckData!.usableLifetime, found.facts[profile]);
    return {
      values: {
        access: access ? (ACCESS[access] ?? null) : (ACCESS[call<string>(pckData!.accessVia, { upstreams: [upstream] })] ?? null),
        ...costAt(found.facts.cost, situation.input_tokens),
        lifetime_s: usable ?? null,
      },
      notReached: ["window", "max_output", "long_retention"],
    };
  };

  const byId = new Map(gatewayRoutes.map((one) => [one.route.id, one]));
  for (const checked of job.routes) {
    const cases: JobResult[string] = {};
    for (const { label, situation } of checked.cases) {
      const { route } = checked;
      const gatewayModel = byId.get(checked.id);
      cases[label] = {
        pi_provimux: gatewayModel ? piProvimuxValues(gatewayModel, situation) : null,
        pi_cache_keeper: pckSeam ? pckValues(route, situation) : route.kind !== "provimux" ? pckPi(route, situation) : route.accounts.length === 1 ? pckGateway(route, situation) : null,
      };
    }
    result[checked.id] = cases;
  }
  writeFileSync(job.out, JSON.stringify(result));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
