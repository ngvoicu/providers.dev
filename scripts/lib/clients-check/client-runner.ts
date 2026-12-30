// The two client columns, run in a process of their own (scripts/check-clients.ts starts it): the code of
// pi-provimux and pi-cache-keeper, imported from their checkouts and called in Node, with Pi not started.
//
// Isolation: HOME and Pi's folder (PI_CODING_AGENT_DIR) are a temporary folder the parent made, so ~/.pi is neither
// read nor written; fetch refuses every request, so none leaves this process.
//
// Each client reads the v3 answers the parent saved, once (loadV3Answers, bound to the snapshot the parent verified),
// through its own readings code: its parseMeta, parseProviderReadings and createReadingsCatalog, one catalog per
// client, of that snapshot and every provider of the directory. Then, per case, with the request the parent stated:
// - pi-cache-keeper: shownValues (src/shown.ts) on every route.
// - pi-provimux, on a gateway's route only: combineRoute (its nullable estimate), piCostOf (model-prices.ts) and
//   toPiModel (model-map.ts), the functions the model it registers in Pi is made with; each account a protocol-3
//   forecast its parseAccountForecast accepts, of a made-up account marker, all at one priority.
// On a full run, both are asked what `cache_management` of /api/v3/entries states (cache-management.ts).
// A checkout without one of these functions, or a value of the wrong shape, stops the run (a setup error).
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type TypeScript from "typescript";
import { loadV3Answers, type V3Answers, type V3Snapshot } from "./answers.ts";
import { clientManagement, MANAGEMENT_MODULES, type ClientManagement, type ManagementInput } from "./cache-management.ts";
import { clientFile } from "./client-files.ts";
import type { Cell } from "./compare.ts";
import { appliesTo, caseKey, checkCells, SetupError, type CaseResult, type Cells, type PiCase } from "./pi-columns.ts";
import { factsOf, GATEWAY_CLIENT, type PiRequest } from "./pi-expected.ts";

export interface Job {
  answersDir: string;
  /** The snapshot the parent verified and saved: the answers read here must be of it. */
  snapshot: V3Snapshot;
  piProvimux: string;
  piCacheKeeper: string;
  cases: PiCase[];
  /** What `cache_management` is compared with; null on a run that does not compare it. */
  management: Omit<ManagementInput, "piCacheKeeper"> | null;
  out: string;
}

/** What the clients' process writes: one result per case, in the job's order, and each client's catalog. */
export interface JobResult {
  results: CaseResult[];
  catalogs: Record<"pi_provimux" | "pi_cache_keeper", { snapshot: V3Snapshot; providers: number }>;
  management: ClientManagement | null;
}

/** The files each checkout is read through, and the functions each must export. */
export const CLIENT_MODULES = {
  pi_provimux: {
    "extensions/readings/index.ts": ["parseMeta", "parseProviderReadings", "createReadingsCatalog", "combineRoute", "parseAccountForecast"],
    "extensions/model-prices.ts": ["piCostOf"],
    "extensions/model-map.ts": ["toPiModel"],
  },
  pi_cache_keeper: {
    "readings/index.ts": ["parseMeta", "parseProviderReadings", "createReadingsCatalog"],
    "src/shown.ts": ["shownValues"],
  },
} as const satisfies Record<"pi_provimux" | "pi_cache_keeper", Record<string, readonly string[]>>;

type Fn = (...args: unknown[]) => unknown;
type Exports = Record<string, Fn>;
interface Catalog { snapshot: unknown; hasProvider: (provider: string) => boolean }

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const nullableNumber = (value: unknown): value is number | null => value === null || (typeof value === "number" && Number.isFinite(value));
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");
const nullableStrings = (value: unknown): value is string[] | null => value === null || strings(value);

/** Each named function of each file of a checkout; one missing is a setup error naming the file. */
export async function importClient(dir: string, modules: Record<string, readonly string[]>): Promise<Exports> {
  const out: Exports = {};
  for (const [file, names] of Object.entries(modules)) {
    const path = clientFile(dir, file);
    let module: Record<string, unknown>;
    try {
      module = (await import(pathToFileURL(path).href)) as Record<string, unknown>;
    } catch (error) {
      throw new SetupError(`${path} cannot be imported: ${error instanceof Error ? error.message : String(error)}`);
    }
    for (const name of names) {
      if (typeof module[name] !== "function") throw new SetupError(`${path} exports no function ${name}`);
      out[name] = module[name] as Fn;
    }
  }
  return out;
}

const sameSnapshot = (a: unknown, b: V3Snapshot): boolean =>
  isObject(a) && a.contract_version === b.contract_version && a.dataset_version === b.dataset_version && a.generated_at === b.generated_at;

/** A client's catalog of the answers, made by its own code: of the job's snapshot, with every provider of the directory. */
export function catalogOf(name: string, client: Exports, v3: V3Answers, snapshot: V3Snapshot): Catalog {
  const ids = [...v3.meta.directory.providers].sort();
  if (v3.readings.length !== ids.length || v3.readings.some((shard, i) => shard.provider !== ids[i])) {
    throw new SetupError(`${name}: the answers' readings are not one per directory provider, in order`);
  }
  let catalog: unknown;
  try {
    const meta = client.parseMeta!(v3.meta);
    const shards = v3.readings.map((shard, i) => client.parseProviderReadings!(shard, ids[i]));
    catalog = client.createReadingsCatalog!(meta, shards);
  } catch (error) {
    throw new SetupError(`${name}: its readings code refused the answers: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isObject(catalog) || typeof catalog.hasProvider !== "function") throw new SetupError(`${name}: createReadingsCatalog gave no catalog`);
  const made = catalog as unknown as Catalog;
  if (!sameSnapshot(made.snapshot, snapshot)) throw new SetupError(`${name}: its catalog is of ${JSON.stringify(made.snapshot)}, not of the saved ${JSON.stringify(snapshot)}`);
  const absent = ids.filter((id) => made.hasProvider(id) !== true);
  if (absent.length > 0) throw new SetupError(`${name}: its catalog holds no ${absent.slice(0, 5).join(", ")}${absent.length > 5 ? ", …" : ""} (${absent.length} of ${ids.length} providers)`);
  return made;
}

/** The made-up marker of a route's account: one per position, the same for both clients. */
export const accountMarker = (position: number): string => `fixture-${position}`;

function keeperSituation(request: PiRequest): Record<string, unknown> {
  return {
    input_tokens: request.input_tokens,
    lifetime: request.lifetime,
    service_tier: request.service_tier,
    at: request.at,
    ...(request.api !== null ? { api: request.api } : {}),
    // Stated, never left to Keeper's own default: null is no region.
    region: request.region,
    ...(request.request_option !== null ? { request_option: request.request_option } : {}),
    ...(request.claude_block !== null ? { claude_block: request.claude_block } : {}),
  };
}

/** pi-cache-keeper's values for a case (shownValues), cut to the fields compared. */
export function keeperCells(shownValues: Fn, catalog: Catalog, one: PiCase): Cells {
  const route = one.route.kind === "provimux"
    ? { kind: "provimux", model: one.route.model, accounts: one.route.accounts.map((account, i) => ({ access: account.access, account: accountMarker(i), answered: account.answered, expected: account.expected, adds: account.adds, billing_mode: account.billing_mode })) }
    : { kind: one.route.kind, pi_provider: one.route.pi_provider, pi_model: one.route.pi_model };
  const shown = shownValues(catalog, route, keeperSituation(one.request));
  const where = `${caseKey(one)}: pi-cache-keeper's shownValues`;
  if (!isObject(shown) || !isObject(shown.price)) throw new SetupError(`${where} gave no values`);
  const price = shown.price;
  const long = shown.long_retention;
  if (long !== null && !(isObject(long) && typeof long.value === "string")) throw new SetupError(`${where}: long_retention is neither null nor an option`);
  for (const [field, value] of [["price.input", price.input], ["price.output", price.output], ["price.cache_read", price.cache_read], ["price.cache_write", price.cache_write], ["window", shown.window], ["max_output", shown.max_output], ["lifetime_s", shown.lifetime_s]] as const) {
    if (!nullableNumber(value)) throw new SetupError(`${where}: ${field} is ${JSON.stringify(value) ?? "undefined"}`);
  }
  if (!strings(shown.entries)) throw new SetupError(`${where}: entries is not a list of refs`);
  if (shown.access !== null && typeof shown.access !== "string") throw new SetupError(`${where}: access is ${JSON.stringify(shown.access) ?? "undefined"}`);
  return {
    entries: shown.entries,
    access: shown.access as Cell,
    "price.input": price.input as Cell,
    "price.output": price.output as Cell,
    "price.cache_read": price.cache_read as Cell,
    "price.cache_write": price.cache_write as Cell,
    window: shown.window as Cell,
    max_output: shown.max_output as Cell,
    lifetime_s: shown.lifetime_s as Cell,
    long_retention: long === null ? null : (long as { value: string }).value,
  };
}

interface Rates { input: number; output: number; cacheRead: number; cacheWrite: number }
interface PiCost extends Rates { tiers?: Array<Rates & { inputTokensAbove: number }> }

function checkRates(value: unknown, where: string): asserts value is Rates & Record<string, unknown> {
  if (!isObject(value)) throw new SetupError(`${where} is not a cost`);
  for (const key of ["input", "output", "cacheRead", "cacheWrite"]) {
    if (typeof value[key] !== "number" || !Number.isFinite(value[key]) || value[key] < 0) throw new SetupError(`${where}.${key} is ${String(value[key])}`);
  }
}

function checkCost(value: unknown, where: string): asserts value is PiCost {
  checkRates(value, where);
  if (value.tiers === undefined) return;
  if (!Array.isArray(value.tiers)) throw new SetupError(`${where}.tiers is not a list`);
  for (const [i, tier] of value.tiers.entries()) {
    const path = `${where}.tiers[${i}]`;
    checkRates(tier, path);
    const above = tier.inputTokensAbove;
    if (typeof above !== "number" || !Number.isSafeInteger(above) || above < 0) throw new SetupError(`${path}.inputTokensAbove is ${String(above)}`);
  }
}

/** Pi uses the highest threshold strictly below the request's input, in any order. */
function costAt(cost: PiCost, input: number): Rates {
  let rates: Rates = cost;
  let threshold = -1;
  for (const tier of cost.tiers ?? []) {
    if (input > tier.inputTokensAbove && tier.inputTokensAbove > threshold) {
      rates = tier;
      threshold = tier.inputTokensAbove;
    }
  }
  return rates;
}

/** Pi's getSupportedThinkingLevels reads the keys. Compare the explicit bindings separately, including their keys. */
function thinkingCells(model: Record<string, unknown>, where: string): Cells {
  if (typeof model.reasoning !== "boolean") throw new SetupError(`${where}: model.reasoning is not a boolean`);
  const map = model.thinkingLevelMap;
  if (map !== undefined && (!isObject(map) || (Object.getPrototypeOf(map) !== Object.prototype && Object.getPrototypeOf(map) !== null))) {
    throw new SetupError(`${where}: model.thinkingLevelMap is not a map of levels`);
  }
  const bindings: string[] = [];
  for (const [key, value] of Object.entries(map ?? {})) {
    if (value === null) continue;
    if (typeof value !== "string" || !value.trim()) throw new SetupError(`${where}: model.thinkingLevelMap.${key} is not a level`);
    bindings.push(`${key}=${value}`);
  }
  const offered = model.reasoning ? ["off", "minimal", "low", "medium", "high", "xhigh", "max"].filter((key) => {
    const value = map?.[key];
    if (value === null) return false;
    return value !== undefined || (key !== "xhigh" && key !== "max");
  }) : ["off"];
  return {
    "model.reasoning": String(model.reasoning),
    "model.thinkingLevels": offered.map((key) => key === "off" ? "none" : key),
    "model.thinkingLevelMap": bindings,
  };
}

interface Estimate {
  entries: string[];
  price: [number | null, number | null, number | null, number | null];
  input_window: number | null;
  max_output: number | null;
  effort_levels: string[] | null;
  input_kinds: string[] | null;
}

function checkEstimate(estimate: unknown, where: string): asserts estimate is Estimate {
  if (!isObject(estimate) || !Array.isArray(estimate.price) || estimate.price.length !== 4 || ![...estimate.price].every(nullableNumber)) throw new SetupError(`${where}: combineRoute gave no price of four rates`);
  for (const key of ["input_window", "max_output"]) if (!nullableNumber(estimate[key])) throw new SetupError(`${where}: combineRoute ${key} is ${JSON.stringify(estimate[key]) ?? "undefined"}`);
  for (const key of ["effort_levels", "input_kinds"]) if (!nullableStrings(estimate[key])) throw new SetupError(`${where}: combineRoute ${key} is ${JSON.stringify(estimate[key]) ?? "undefined"}`);
  if (!strings(estimate.entries)) throw new SetupError(`${where}: combineRoute entries is not a list of refs`);
}

/** pi-provimux's values for a gateway's case: its estimate (combineRoute) and the model it registers (toPiModel, piCostOf). */
export function piProvimuxCells(client: Exports, catalog: Catalog, one: PiCase): Cells {
  if (one.route.kind !== "provimux") throw new SetupError(`${caseKey(one)}: pi-provimux reads a gateway's routes only`);
  const where = `${caseKey(one)}: pi-provimux`;
  const model = one.route.model;
  const accounts = one.route.accounts.map((account, i) => {
    let forecast: unknown;
    try {
      forecast = client.parseAccountForecast!({ gateway_protocol: 3, account: accountMarker(i), model, answered: account.answered, expected: account.expected, adds: account.adds, billing_mode: account.billing_mode });
    } catch (error) {
      throw new SetupError(`${where}: parseAccountForecast refused account ${i}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { provider: "check-clients", kind: account.access === "key" ? "apikey" : "oauth", priority: 0, host: null, forecast };
  });
  const facts = factsOf(one.request);
  const block = one.request.claude_block !== null ? { claudeBlock: one.request.claude_block } : {};
  const estimateAt = (facts: Record<string, unknown>) => {
    const value = client.combineRoute!(catalog, accounts, { facts, client: GATEWAY_CLIENT, ...block });
    checkEstimate(value, where);
    return value;
  };
  const estimate = estimateAt(facts);
  // Register at zero input as loadMappedModels does. A default cost from the case's own estimate would hide lost tiers.
  const baseFacts = { ...facts, input_tokens: 0 };
  const base = one.request.input_tokens === 0 ? estimate : estimateAt(baseFacts);
  const cost = client.piCostOf!(catalog, accounts, { facts: baseFacts, ...block });
  checkCost(cost, `${where}: piCostOf`);
  const registered = client.toPiModel!({ id: model }, base, cost);
  if (!isObject(registered)) throw new SetupError(`${where}: toPiModel registered no model`);
  checkCost(registered.cost, `${where}: model.cost`);
  const tier = costAt(registered.cost, one.request.input_tokens);
  for (const key of ["contextWindow", "maxTokens"]) if (typeof registered[key] !== "number" || !Number.isFinite(registered[key])) throw new SetupError(`${where}: model.${key} is ${JSON.stringify(registered[key]) ?? "undefined"}`);
  if (!strings(registered.input)) throw new SetupError(`${where}: model.input is not a list of kinds`);
  return {
    entries: estimate.entries,
    "price.input": estimate.price[0],
    "price.output": estimate.price[1],
    "price.cache_read": estimate.price[2],
    "price.cache_write": estimate.price[3],
    window: estimate.input_window,
    max_output: estimate.max_output,
    reasoning_levels: estimate.effort_levels,
    input_kinds: estimate.input_kinds,
    "model.cost.input": tier.input,
    "model.cost.output": tier.output,
    "model.cost.cacheRead": tier.cacheRead,
    "model.cost.cacheWrite": tier.cacheWrite,
    "model.contextWindow": registered.contextWindow as number,
    "model.maxTokens": registered.maxTokens as number,
    ...thinkingCells(registered, where),
    "model.input": registered.input,
  };
}

/** Compile the checkouts' TypeScript as it loads (parameter properties Node does not strip), and refuse every request. */
function isolate(roots: readonly string[]): void {
  const ts = createRequire(join(fileURLToPath(import.meta.url), "../../../../package.json"))("typescript") as Pick<typeof TypeScript, "transpileModule" | "ModuleKind" | "ScriptTarget">;
  const prefixes = roots.map((dir) => `${dir.replace(/\/+$/, "")}/`);
  registerHooks({
    load(url, context, next) {
      if (url.startsWith("file:") && url.endsWith(".ts")) {
        const path = fileURLToPath(url);
        if (prefixes.some((root) => path.startsWith(root)) && !path.includes("/node_modules/")) {
          const source = ts.transpileModule(readFileSync(path, "utf8").toString(), { fileName: path, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
          return { format: "module", source, shortCircuit: true };
        }
      }
      return next(url, context);
    },
  });
  globalThis.fetch = (async (input: string | URL | Request) => {
    throw new Error(`check:clients: no request leaves the clients' process (${input instanceof Request ? input.url : String(input)})`);
  }) as typeof fetch;
}

export async function runJob(job: Job): Promise<JobResult> {
  isolate([job.piProvimux, job.piCacheKeeper]);
  const v3 = loadV3Answers(job.answersDir, job.snapshot);
  const pp = await importClient(job.piProvimux, CLIENT_MODULES.pi_provimux);
  const keeper = await importClient(job.piCacheKeeper, CLIENT_MODULES.pi_cache_keeper);
  const ppCatalog = catalogOf(`pi-provimux ${job.piProvimux}`, pp, v3, job.snapshot);
  const keeperCatalog = catalogOf(`pi-cache-keeper ${job.piCacheKeeper}`, keeper, v3, job.snapshot);
  const results = job.cases.map((one): CaseResult => {
    const key = caseKey(one);
    return {
      key,
      pi_provimux: appliesTo(one.route, "pi_provimux") ? checkCells("pi_provimux", piProvimuxCells(pp, ppCatalog, one), key) : null,
      pi_cache_keeper: checkCells("pi_cache_keeper", keeperCells(keeper.shownValues!, keeperCatalog, one), key),
    };
  });
  const management = job.management && await clientManagement({
    keeper: { code: { ...keeper, ...await importClient(job.piCacheKeeper, MANAGEMENT_MODULES.pi_cache_keeper) }, catalog: keeperCatalog },
    provimux: { code: { ...pp, ...await importClient(job.piProvimux, MANAGEMENT_MODULES.pi_provimux) }, catalog: ppCatalog },
  }, v3.meta, { ...job.management, piCacheKeeper: job.piCacheKeeper });
  const providers = v3.meta.directory.providers.length;
  return { results, management, catalogs: { pi_provimux: { snapshot: job.snapshot, providers }, pi_cache_keeper: { snapshot: job.snapshot, providers } } };
}

async function main(): Promise<void> {
  const jobFile = process.argv[2];
  if (!jobFile) throw new Error("usage: client-runner.ts <job.json>");
  const job = JSON.parse(readFileSync(jobFile, "utf8")) as Job;
  const result = await runJob(job);
  writeFileSync(job.out, JSON.stringify(result));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main().catch((error: unknown) => {
    process.stderr.write(`check:clients (the clients' process): ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(error instanceof SetupError ? 3 : 4);
  });
}
