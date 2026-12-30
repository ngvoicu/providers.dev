// `cache_management` of /api/v3/entries against the clients' own code, on every entry: what the published rules
// (src/core/v3/cache-management.ts) say of an entry is asked of pi-cache-keeper itself, directly and through
// pi-provimux and a gateway.
//
// In the clients' process (clientManagement, called by client-runner.ts):
// - direct: every model of Pi's catalog, on every sign-in its provider has, as resolvePiReadings finds its entry. The
//   request is the one Pi's adapter of the format builds at Pi's default thinking level (the pi-ai pi-cache-keeper has
//   installed), stopped before it is sent. Where the extension only repeats a turn it verified (Pi's own Codex login),
//   that turn is taken as given.
// - Provimux: the gateway's own list, one provider's account at a time, read and registered by pi-provimux
//   (loadMappedModels); pi-cache-keeper's checkGuardedEligibility then says whether a send is pinned to that account,
//   after an ordinary answer that names the entry the gateway expects.
// Both ask mayDispatch for a timed refresh and a timed summary, then what the extension asks besides: a lifetime from
// a checked source and not under its minimum, a request it can send again, a refresh cheaper than a miss, and room for
// a summary. An entry several models reach is managed where one of them is.
//
// In the parent: the entries that differ, and the releases and limits the rules name against the checkouts and the
// gateway that were read (managementReport). An entry no request of the clients leads to counts as not reached: it is
// managed by neither action, so it differs only where the site says one works.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { KEEPER_LIMITS } from "../../../src/core/v3/cache-management.ts";
import type { CacheActionsJSON, CacheManagementJSON, SummaryJSON } from "../../../src/core/v3/contract.ts";
import type { V3Answers } from "./answers.ts";
import { clientFile } from "./client-files.ts";
import { isObj } from "./gateway-protocol.ts";
import { SetupError } from "./pi-columns.ts";

type Fn = (...args: unknown[]) => unknown;
type Exports = Record<string, Fn>;
type Json = Record<string, unknown>;
type Way = keyof CacheManagementJSON["pi_cache_keeper"];
type Limits = Record<keyof typeof KEEPER_LIMITS, number>;

/** The functions read here, beside those of the Pi columns. */
export const MANAGEMENT_MODULES = {
  pi_provimux: {
    "extensions/model-map.ts": ["loadMappedModels"],
    "extensions/gateway.ts": ["parseGatewayAccounts", "parseKeeperPinFormats"],
  },
  pi_cache_keeper: {
    "readings/index.ts": ["isCheckedSource"],
    "src/shown.ts": ["shownValues", "carriedLifetime"],
    "src/shown-routes.ts": ["resolvePiReadings", "accountsRoute", "claudeBlockFromPayload"],
    "src/adapters.ts": ["adapterOf"],
    "src/codex-wire.ts": ["isDirectCodexModel"],
    "src/dispatch.ts": ["mayDispatch", "missCostOf", "refreshLimitOf"],
    "src/keep-warm.ts": ["whyNotReplayable"],
    "src/config.ts": ["summaryBudget"],
    "src/keeper-pin-eligibility.ts": ["checkGuardedEligibility"],
  },
} as const satisfies Record<"pi_provimux" | "pi_cache_keeper", Record<string, readonly string[]>>;

export interface ManagementInput {
  piCacheKeeper: string;
  /** Pi's catalog as the site read it (data/pi/providers). */
  piProviders: string;
  /** The gateway's protocol-3 list as served; null where none was given. */
  gatewayList: Json | null;
}

/** What the clients' process says: the actions of each entry it reached each way, and the clients' own numbers. */
export interface ClientManagement {
  direct: Record<string, CacheActionsJSON>;
  /** Null where no protocol-3 list of a gateway was given. */
  provimux: Record<string, CacheActionsJSON> | null;
  releases: { pi: string; extension: string };
  limits: Limits;
}

interface Client { code: Exports; catalog: unknown }
/** What the extension reads of a request before it decides: the values it shows, and the lifetime the request carries. */
interface Shown { values: { rely_on_source: unknown; lifetime_s: number | null; window: number | null }; carried: unknown; claudeBlock: unknown }
interface Keeper extends Client { limits: Limits; fetchApis: ReadonlySet<string>; piAi: string; thinkingLevel: string; at: string }

/**
 * The sessions the actions are asked for, those the model's window holds: next to a boundary of its price tiers a
 * request is refused, so one size does not do. Where the window holds none of them, the session that fills it is asked.
 */
const SESSIONS = [140_000, 250_000, 500_000];
const GATEWAY = "http://127.0.0.1:1";
const NOT_A_CREDENTIAL = "check-clients-not-a-credential";
/** The same as a ChatGPT login's access token: Pi's Codex adapter builds no request without the account it names. */
const NOT_A_CHATGPT_LOGIN = `.${btoa(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: NOT_A_CREDENTIAL } }))}.`;
/** pi-provimux's Pi provider, and the API of its own stream: what a model it registers with no format has. */
const GATEWAY_PROVIDER = "provimux";
const GATEWAY_STREAM_API = "provimux-codex-responses";
/**
 * The compatible upstreams a key of which Provimux pins, but only where it sends without a proxy: a scratch gateway's
 * keys all send to its sink, so its list pins none of them. They are read as a standard key is listed.
 */
const PINNED_WITHOUT_PROXY: ReadonlySet<string | null> = new Set(["api.moonshot.ai", "openrouter.ai"]);
const NEITHER: CacheActionsJSON = { keep_warm: false, compact_before_expiry: false };

const load = async (...path: string[]): Promise<Json> => (await import(pathToFileURL(join(...path)).href)) as Json;
const versionOf = (dir: string): string => (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version: string }).version;

/** pi-cache-keeper with what the rules need besides its functions: its own limits, the formats it sends, and its Pi. */
async function keeperOf(client: Client, dir: string, at: string): Promise<Keeper> {
  const [config, state, dispatch, defaults] = await Promise.all([
    load(clientFile(dir, "src/config.ts")),
    load(clientFile(dir, "src/state-types.ts")),
    load(clientFile(dir, "src/dispatch.ts")),
    load(dir, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "core", "defaults.js"),
  ]);
  const room = 1_000_000;
  const limits = {
    refreshed_lifetime_s: (state.MIN_OWNED_LIFETIME_MS as number) / 1000,
    compacted_session_tokens: (config.DEFAULTS as { minContextTokens: number } | undefined)?.minContextTokens,
    summary_output_tokens: config.MIN_SUMMARY_TOKENS as number,
    summary_margin_tokens: room - (client.code.summaryBudget!({ contextWindow: room, maxTokens: room }, 0) as number),
  };
  for (const [name, value] of Object.entries(limits)) if (!Number.isFinite(value)) throw new SetupError(`${dir}: pi-cache-keeper states no ${name}`);
  if (!(dispatch.FETCH_APIS instanceof Set) || typeof defaults.DEFAULT_THINKING_LEVEL !== "string") throw new SetupError(`${dir}: no FETCH_APIS, or no default thinking level of its Pi`);
  return {
    ...client,
    limits: limits as Limits,
    fetchApis: dispatch.FETCH_APIS as Set<string>,
    piAi: join(dir, "node_modules", "@earendil-works", "pi-ai", "dist"),
    thinkingLevel: defaults.DEFAULT_THINKING_LEVEL,
    at,
  };
}

/** The request Pi's adapter builds for a model at Pi's default thinking level, stopped before it is sent. */
async function builtPayload({ piAi, thinkingLevel }: Keeper, model: Json): Promise<Json> {
  const { streamSimple } = (await load(piAi, "api", `${String(model.api)}.js`)) as { streamSimple: (...args: unknown[]) => { result: () => Promise<unknown> } };
  const { clampThinkingLevel } = (await load(piAi, "models.js")) as { clampThinkingLevel: (model: Json, level: string) => string };
  const level = clampThinkingLevel(model, thinkingLevel);
  const credential = model.api === "openai-codex-responses" ? NOT_A_CHATGPT_LOGIN : NOT_A_CREDENTIAL;
  let payload: Json | undefined;
  await streamSimple(model, { systemPrompt: "check:clients", messages: [{ role: "user", content: "check:clients", timestamp: 0 }] }, {
    apiKey: credential,
    headers: { authorization: `Bearer ${credential}` },
    ...(level === "off" ? {} : { reasoning: level }),
    maxRetries: 0,
    onPayload: (built: Json) => {
      payload = JSON.parse(JSON.stringify(built)) as Json;
      throw new Error("check:clients: built, never sent");
    },
  }).result();
  if (!payload) throw new SetupError(`Pi's ${String(model.api)} adapter built no request for ${String(model.id)}`);
  return payload;
}

interface Sent {
  route: Json;
  api: string;
  billingMode: string | null;
  /** The request as built; undefined on pi-provimux's own stream, whose requests carry no lifetime or thinking field. */
  payload: Json | undefined;
  gateway?: Json;
  marker?: string;
}

const either = (a: CacheActionsJSON, b: CacheActionsJSON): CacheActionsJSON =>
  ({ keep_warm: a.keep_warm || b.keep_warm, compact_before_expiry: a.compact_before_expiry || b.compact_before_expiry });

function shownAt({ code, catalog, at }: Keeper, { route, api, billingMode, payload }: Sent, size: number): Shown {
  const carried = code.carriedLifetime!(catalog, route, payload, api) ?? null;
  const claudeBlock = code.claudeBlockFromPayload!(api, payload);
  const values = code.shownValues!(catalog, route, {
    input_tokens: size, lifetime: carried, service_tier: null, at, api, billing_mode: billingMode, ...(claudeBlock ? { claude_block: claudeBlock } : {}),
  }) as Shown["values"];
  return { values, carried, claudeBlock };
}

/** The two timed actions of a request on its route, as the extension decides them: whether each works for a session its window holds. */
function actionsOf(keeper: Keeper, sent: Sent): CacheActionsJSON {
  const { window } = shownAt(keeper, sent, SESSIONS[0]!).values;
  if (!window) return NEITHER;
  const sizes = SESSIONS.filter((size) => size <= window);
  return (sizes.length > 0 ? sizes : [window]).map((size) => actionsAt(keeper, sent, size)).reduce(either);
}

function actionsAt(keeper: Keeper, sent: Sent, size: number): CacheActionsJSON {
  const { code, catalog, limits, at } = keeper;
  const { route, api, billingMode, payload, gateway, marker } = sent;
  const { values, carried, claudeBlock } = shownAt(keeper, sent, size);
  if (!values.lifetime_s || !code.isCheckedSource!(values.rely_on_source)) return NEITHER;
  const ask = (kind: "refresh" | "summary") => code.mayDispatch!({
    kind, timed: true, modelDataOn: true, data: catalog, route, marker: marker ?? null, ...(gateway ? { gateway } : {}), size, carried,
    evidence: undefined, serviceTier: null, at, api, billingMode, ...(claudeBlock ? { claudeBlock } : {}),
  }) as { ok: true; quote: { window: number; max_output: number } } | { ok: false };
  const refresh = ask("refresh");
  const summary = ask("summary");
  const roomFor = ({ window, max_output }: { window: number; max_output: number }): number =>
    (code.summaryBudget!({ contextWindow: window, maxTokens: max_output }, limits.compacted_session_tokens) as number | undefined) ?? 0;
  return {
    keep_warm: refresh.ok
      && values.lifetime_s >= limits.refreshed_lifetime_s
      && (payload === undefined || code.whyNotReplayable!(payload) === undefined)
      && (code.missCostOf!(refresh.quote) as number) > 0
      && (code.refreshLimitOf!(refresh.quote) as number) >= 1,
    compact_before_expiry: summary.ok && roomFor(summary.quote) >= limits.summary_output_tokens,
  };
}

/** Whether the extension sends requests of a Pi model: its format always, or to repeat a turn it verified, on any transport. */
const sends = ({ code, fetchApis }: Keeper, model: Json): boolean =>
  fetchApis.has(String(model.api))
  || ((code.adapterOf!(model.api) as { requiresProvenTurn?: true } | undefined)?.requiresProvenTurn === true && code.isDirectCodexModel!(model) === true);

/** Every model of Pi's catalog on every sign-in, asked of the entry it reaches. */
async function directManagement(keeper: Keeper, meta: V3Answers["meta"], piProviders: string): Promise<Record<string, CacheActionsJSON>> {
  const managed: Record<string, CacheActionsJSON> = {};
  for (const way of meta.directory.pi_routes) {
    const file = join(piProviders, `${way.pi_provider}.json`);
    if (!existsSync(file)) continue;
    const { models } = JSON.parse(readFileSync(file, "utf8")) as { models: Record<string, Json> };
    for (const model of Object.values(models)) {
      const api = String(model.api);
      // On Azure the extension sends nothing until its `azureRegions` setting names the deployment's region.
      if (api === "azure-openai-responses" || !sends(keeper, { ...model, provider: way.pi_provider })) continue;
      for (const kind of ["pi_key", "pi_login"] as const) {
        // A ChatGPT sign-in's request carries no output limit and no cache options, and may be answered by either of two entries.
        if (kind === "pi_login" && way.pi_provider === "openai") continue;
        const route = { kind, pi_provider: way.pi_provider, pi_model: model.id, ...(model.baseUrl ? { base_url: model.baseUrl } : {}) };
        const { entries, incomplete } = keeper.code.resolvePiReadings!(keeper.catalog, route) as { entries: Array<{ provider: string; model: string }>; incomplete: boolean };
        if (incomplete || entries.length !== 1) continue;
        const { provider, model: entry } = entries[0]!;
        const billingMode = provider === "claude-subscription" ? "included" : null;
        const ref = `${provider}/${entry}`;
        managed[ref] = either(managed[ref] ?? NEITHER, actionsOf(keeper, { route, api, billingMode, payload: await builtPayload(keeper, model) }));
      }
    }
  }
  return managed;
}

interface ListedAccount { provider: string; kind: string; host: string | null; keeperPin: string[]; priority: number; forecast: { account: string; expected: string | null; answered: string[]; adds: Json | null; billing_mode: string | null } | null }

/** Run pi-provimux's own load of a gateway's models, its requests answered with `list`. */
async function registeredModels({ code, catalog }: Client, list: Json): Promise<Json[]> {
  const refusing = globalThis.fetch;
  globalThis.fetch = (async () => Response.json(list)) as typeof fetch;
  try {
    // "auto" is the default of its `claudeMessages` setting.
    const { models } = (await code.loadMappedModels!(GATEWAY, NOT_A_CREDENTIAL, false, undefined, undefined, "auto", { catalog: async () => catalog })) as { models: Json[] };
    return models;
  } finally {
    globalThis.fetch = refusing;
  }
}

/** Every model the gateway lists, one provider's account at a time, asked of the entry the gateway expects there. */
async function provimuxManagement(keeper: Keeper, provimux: Client, list: Json): Promise<Record<string, CacheActionsJSON>> {
  const rows = list.data as Array<{ id: string; accounts: Json[] }>;
  const providerOf = ({ forecast }: Json): string | undefined =>
    isObj(forecast) && typeof forecast.expected === "string" ? forecast.expected.split("/", 1)[0] : undefined;
  const providers = new Set(rows.flatMap(({ accounts }) => accounts.map(providerOf)).filter((id) => id !== undefined));
  const managed: Record<string, CacheActionsJSON> = {};
  for (const provider of providers) {
    const own = rows.map((row) => ({ ...row, accounts: row.accounts.filter((account) => providerOf(account) === provider) })).filter(({ accounts }) => accounts.length === 1);
    const accountOf = new Map(own.map(({ id, accounts }) => {
      const [account] = provimux.code.parseGatewayAccounts!(accounts, id) as [ListedAccount];
      return [id, PINNED_WITHOUT_PROXY.has(account.host) ? { ...account, keeperPin: ["responses"] } : account];
    }));
    for (const model of await registeredModels(provimux, { ...list, data: own })) {
      const account = accountOf.get(String(model.id))!;
      if (!account.forecast?.expected) continue;
      managed[account.forecast.expected] = await pinnedActions(keeper, provimux, list, model, account);
    }
  }
  return managed;
}

async function pinnedActions(keeper: Keeper, provimux: Client, list: Json, registered: Json, account: ListedAccount): Promise<CacheActionsJSON> {
  const { account: marker, expected: entry, answered, adds, billing_mode } = account.forecast!;
  const api = typeof registered.api === "string" ? registered.api : GATEWAY_STREAM_API;
  const model = { ...registered, api, provider: GATEWAY_PROVIDER, baseUrl: GATEWAY };
  const bridge = {
    providerId: () => GATEWAY_PROVIDER,
    getCapabilities: () => ({
      protocol: { supported: true, version: 3 },
      rebindPending: false,
      keeperPinFormats: provimux.code.parseKeeperPinFormats!(list),
      keeperOutcomesSupported: true,
      keeperMessagesUrl: `${GATEWAY}/v1/provimux/keeper/messages`,
      keeperResponsesUrl: `${GATEWAY}/v1/provimux/keeper/responses`,
      keeperFetchSupportedApis: [GATEWAY_STREAM_API],
    }),
    getModelRoute: () => ({ modelId: registered.id, ownedBy: null, accounts: [account], registeredApi: api }),
  };
  const eligibility = (proven?: Json) => keeper.code.checkGuardedEligibility!(model, bridge, proven) as { ok?: boolean; operation?: string; preview?: { operation: string } };
  // The ordinary answer a pin rests on: from this account, of the entry it is expected to be, over the API the gateway
  // translates to. Anthropic states that a Claude login's answer is included in its plan; no other account states it.
  const billingMode = account.provider === "claude" && account.kind === "oauth" ? "included" : billing_mode;
  const receipt = { account: marker, entry, api: eligibility().preview?.operation ?? null, billing_mode: billingMode };
  const eligible = eligibility({ modelKey: `${GATEWAY_PROVIDER}/${String(registered.id)}`, account: marker, entry, billingMode, receipt });
  if (eligible.ok !== true) return NEITHER;

  const row = { account: marker, priority: account.priority, subscription: account.kind === "oauth", answered, expected: entry, adds, billingMode };
  const route = { ...(keeper.code.accountsRoute!({ id: registered.id }, [row]) as Json), ...(eligible.operation ? { operation: eligible.operation } : {}) };
  return actionsOf(keeper, {
    route,
    api,
    billingMode,
    payload: api === GATEWAY_STREAM_API ? undefined : await builtPayload(keeper, model),
    gateway: { model: registered.id, pinned: true, rows: [row], answer: { marker, entry, billingMode } },
    marker,
  });
}

/** What the clients' own code does on every entry, asked in the clients' process. */
export async function clientManagement(clients: { keeper: Client; provimux: Client }, meta: V3Answers["meta"], input: ManagementInput): Promise<ClientManagement> {
  const keeper = await keeperOf(clients.keeper, input.piCacheKeeper, meta.generated_at);
  return {
    direct: await directManagement(keeper, meta, input.piProviders),
    provimux: input.gatewayList ? await provimuxManagement(keeper, clients.provimux, input.gatewayList) : null,
    releases: {
      pi: versionOf(join(input.piCacheKeeper, "node_modules", "@earendil-works", "pi-coding-agent")),
      extension: versionOf(input.piCacheKeeper),
    },
    limits: keeper.limits,
  };
}

// ---- in the parent

export interface ManagementDifference { entry: string; way: Way; action: keyof CacheActionsJSON; expected: boolean; got: boolean }
/** One way over all entries: those a request of the clients leads to and the others, and those each action works on, by the clients' code. */
export type ManagementCounts = Record<"asked" | "not_reached" | keyof CacheActionsJSON, number>;
export interface ManagementReport {
  entries: number;
  /** Null where the way was not asked at all. */
  ways: Record<Way, ManagementCounts | null>;
  differences: ManagementDifference[];
  /** What does not agree besides: a release or a limit the rules name, or a way on which nothing is managed at all. */
  problems: string[];
}

const ACTIONS = ["keep_warm", "compact_before_expiry"] as const;

/** The published `cache_management` against the clients' answers. The gateway's version is null where its answer states none, which fails. */
export function managementReport(published: { meta: V3Answers["meta"]; entries: readonly SummaryJSON[] }, client: ClientManagement, gatewayVersion: string | null): ManagementReport {
  const report: ManagementReport = { entries: published.entries.length, ways: { direct: null, provimux: null }, differences: [], problems: [] };
  for (const way of ["direct", "provimux"] as const) {
    const answers = client[way];
    if (!answers) continue;
    const counts: ManagementCounts = { asked: 0, not_reached: 0, keep_warm: 0, compact_before_expiry: 0 };
    report.ways[way] = counts;
    for (const { provider, model, cache_management } of published.entries) {
      const entry = `${provider}/${model}`;
      counts[entry in answers ? "asked" : "not_reached"] += 1;
      const got = answers[entry] ?? NEITHER;
      for (const action of ACTIONS) {
        const expected = cache_management.pi_cache_keeper[way][action];
        if (got[action]) counts[action] += 1;
        if (got[action] !== expected) report.differences.push({ entry, way, action, expected, got: got[action] });
      }
    }
    if (counts.keep_warm + counts.compact_before_expiry === 0) report.problems.push(`${way}: the clients manage no entry at all`);
  }
  const named = published.meta.cache_management.pi_cache_keeper;
  const read = { ...client.releases, ...(client.provimux ? { provimux: gatewayVersion ?? "a gateway of unknown version" } : {}) };
  for (const [release, version] of Object.entries(read) as Array<[keyof typeof named, string]>) {
    if (version !== named[release]) report.problems.push(`${release}: /api/v3/meta names ${named[release]}, this run read ${version}`);
  }
  for (const limit of Object.keys(KEEPER_LIMITS) as Array<keyof Limits>) {
    if (client.limits[limit] !== KEEPER_LIMITS[limit]) report.problems.push(`${limit}: the rules hold ${KEEPER_LIMITS[limit]}, pi-cache-keeper ${client.limits[limit]}`);
  }
  return report;
}
