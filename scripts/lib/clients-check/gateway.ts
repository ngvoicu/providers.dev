// The input of the Provimux column: what a Provimux gateway names on each account (gateway protocol 3). The check
// starts the binary it is given in a temporary folder, with a configuration it writes (answered-by on, a port on
// 127.0.0.1, and made-up accounts, below), reads its negotiated model list (GET /v1/models with X-Provimux-Protocol: 3)
// until two reads agree, and stops it. It never uses port 8317 (a gateway's usual port) or 8787 (this site's preview).
// With --gateway-answers, a saved answer: a protocol-3 list as a gateway served it, an answer this check saved, or a
// contract-2 answer of a gateway older than protocol 3.
//
// Protocol 3 (Provimux's .github/provimux/design/provimux-clean.md, "Protocol choice"): each model's `accounts` are
// {provider, kind, priority, host, forecast}, in the order they are tried. `forecast` is the closed object
// {gateway_protocol: 3, account, model, answered: [ref, …], expected: ref | null, adds: {cache.retention?} | null,
// billing_mode}, or null where the gateway withholds the account's identity. An unnegotiated list carries no accounts,
// and `?include=entries` is no longer answered. A gateway older than protocol 3 served the same per account as
// "contract 2" on GET /v1/models?include=entries ({contract: 2}, its answers as [{entry}]): it is read as such, and
// called so. Neither is turned into the other. The providers.dev API's own contract (3) is another thing again.
//
// The made-up accounts: the gateway states an entry and what it adds per account, so it is given one account of each
// kind its map names, with a credential that is no credential ("check-clients-not-a-…") and a proxy of its own that is
// a local sink: it accepts each connection and closes it. Nothing an account would send leaves the machine, and no
// model request is sent. providers.dev's answers, read by the gateway itself, use no proxy. Each key offers exactly the
// models of providers.dev's entries at its provider (fixed-models), since its own list would be the vendor's; a login
// offers the gateway's catalog, and a login whose list is only the vendor's offers none.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { splitRef } from "../reference-reader.ts";

/** Ports the check never starts a gateway on: a gateway's usual port, and the site's local preview. */
export const REFUSED_PORTS: ReadonlySet<number> = new Set([8317, 8787]);

/** The header a client negotiates gateway protocol 3 with, on GET /v1/models. */
export const PROTOCOL_HEADER = "X-Provimux-Protocol";
/** An account marker as Provimux makes it (installation-scoped, opaque): pi-provimux reads a forecast with no other. */
export const ACCOUNT_MARKER = /^[as]\.[a-z2-7]{20}$/;

/** What the gateway says of one account on one model, as read (protocol 3's forecast, or a contract-2 row). */
export interface Forecast {
  /** The account's marker; null on a contract-2 row that carries none. */
  account: string | null;
  /** The entries its answers named, newest first (a contract-2 answer could name none: null). */
  answered: Array<string | null>;
  /** The entry the gateway expects there; null where it cannot be sure. */
  expected: string | null;
  /** What the gateway adds to a request there, by control id; null where a rewrite or an unknown policy may change it. */
  adds: Record<string, string> | null;
  /** Protocol 3's billing mode of the account; contract 2 had none. Not compared: a scratch gateway sends no request. */
  billing_mode: string | null;
}
/** One account's row of a model: its provider and kind, and its forecast; null where the gateway withholds it, or where `problem` says why it cannot be read. */
export interface GatewayRow { provider: string; kind: string; forecast: Forecast | null; problem?: string }
/** The model list as the check reads it, whichever the gateway served. */
export interface GatewayList { data: Array<{ id: string; accounts: GatewayRow[] }> }

/** What the gateway served: gateway protocol 3, or the contract-2 list of a gateway older than it. */
export type GatewayProtocol = "protocol 3" | "contract 2";
/** The forms a saved answer (--gateway-answers) may take. */
export type SavedForm = "protocol-3 list" | "check:clients answer" | "contract-2 answer" | "model list with no accounts";

/** What the check holds of the gateway: the list, how it was served, where it comes from, and the gateway's version. */
export interface GatewayAnswers {
  /** The list as read; null where the gateway served none (`unavailable` says why). */
  list: GatewayList | null;
  protocol: GatewayProtocol | null;
  /** Why no list is held: the gateway refused protocol 3, served only the stock list, answered none, or a malformed one. */
  unavailable: string | null;
  /** Read from a binary started here, or from a saved file (its form and SHA-256). */
  source: { kind: "direct"; binary: string; settled: boolean } | { kind: "saved"; path: string; sha256: string; form: SavedForm; read: string | null };
  /** The binary's version line, where it was started (or as a saved answer states it). */
  gateway: { version: string | null; commit: string | null };
  /** The body the list was read from, as served (parsed); with its bytes' SHA-256 where read here. */
  served: unknown;
  served_sha256: string | null;
}

/** Contract 2, before protocol 3: the model list with, on each account's row, the entry the gateway expects and what it adds. */
export interface Contract2Answer {
  contract?: number;
  data: Array<{ id: string; accounts?: Contract2Row[] }>;
}
export interface Contract2Row { provider: string; kind: string; account?: string; answered?: Array<{ entry: string | null }>; expected?: string | null; adds?: Record<string, string> | null }

const isObj = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isRef = (value: unknown): value is string => typeof value === "string" && splitRef(value) !== null;
const FORECAST_FIELDS = ["account", "adds", "answered", "billing_mode", "expected", "gateway_protocol", "model"].join();

/** A protocol-3 forecast, read as strictly as pi-provimux reads one: the closed object, of this model, with an account marker; else why not. */
export function readForecast(value: unknown, model: string): { forecast: Forecast } | { problem: string } {
  if (!isObj(value)) return { problem: "not an object" };
  const fields = Object.keys(value).sort().join();
  if (fields !== FORECAST_FIELDS) return { problem: `fields ${fields}` };
  if (value.gateway_protocol !== 3) return { problem: `gateway_protocol ${JSON.stringify(value.gateway_protocol)}` };
  if (typeof value.account !== "string" || !ACCOUNT_MARKER.test(value.account)) return { problem: `account ${JSON.stringify(value.account)} is no account marker` };
  if (value.model !== model) return { problem: `model ${JSON.stringify(value.model)} on the list's ${model}` };
  if (!Array.isArray(value.answered) || !value.answered.every(isRef)) return { problem: `answered ${JSON.stringify(value.answered)}` };
  if (value.expected !== null && !isRef(value.expected)) return { problem: `expected ${JSON.stringify(value.expected)}` };
  const adds = value.adds;
  const retention = isObj(adds) ? adds["cache.retention"] : undefined;
  if (adds !== null && !(isObj(adds) && Object.keys(adds).every((key) => key === "cache.retention") && (retention === undefined || retention === "5m" || retention === "1h"))) return { problem: `adds ${JSON.stringify(adds)}` };
  if (value.billing_mode !== null && typeof value.billing_mode !== "string") return { problem: `billing_mode ${JSON.stringify(value.billing_mode)}` };
  return { forecast: { account: value.account, answered: [...(value.answered as string[])], expected: value.expected, adds: isObj(adds) ? { ...(adds as Record<string, string>) } : null, billing_mode: value.billing_mode } };
}

/** Whether a body is a protocol-3 list: what GET /v1/models answers when X-Provimux-Protocol: 3 was negotiated. */
export function isProtocol3List(body: unknown): boolean {
  return isObj(body) && body.object === "list" && body.gateway_protocol === 3 && Array.isArray(body.data);
}

/**
 * A protocol-3 list, row by row. A row whose forecast is null stays a row with none (the gateway withholds who the
 * account is: never read as an expected entry, nor as "no expected"); one whose forecast cannot be read stays a row
 * with none and the reason. A model or row the list cannot be read by at all throws.
 */
export function readProtocol3List(body: unknown): GatewayList {
  if (!isProtocol3List(body)) throw new Error("not a protocol-3 list (object: list, gateway_protocol: 3, data)");
  const data: GatewayList["data"] = [];
  for (const item of (body as { data: unknown[] }).data) {
    if (!isObj(item) || typeof item.id !== "string" || item.id === "") throw new Error(`a model with no id: ${JSON.stringify(item).slice(0, 200)}`);
    if (!Array.isArray(item.accounts)) throw new Error(`${item.id}: no accounts list`);
    const accounts: GatewayRow[] = [];
    for (const raw of item.accounts as unknown[]) {
      if (!isObj(raw) || typeof raw.provider !== "string" || typeof raw.kind !== "string") throw new Error(`${item.id}: an account with no provider or kind: ${JSON.stringify(raw).slice(0, 200)}`);
      const row = { provider: raw.provider, kind: raw.kind };
      if (!Object.hasOwn(raw, "forecast")) accounts.push({ ...row, forecast: null, problem: "no forecast field" });
      else if (raw.forecast === null) accounts.push({ ...row, forecast: null });
      else {
        const read = readForecast(raw.forecast, item.id);
        accounts.push("forecast" in read ? { ...row, forecast: read.forecast } : { ...row, forecast: null, problem: read.problem });
      }
    }
    data.push({ id: item.id, accounts });
  }
  return { data };
}

/**
 * A contract-2 answer, read as the check read it before protocol 3: on each row, the entries its answers named, the one
 * it expects, and what it adds (a row that states nothing it adds adds nothing, as before).
 */
export function readContract2Answer(body: unknown): GatewayList {
  if (!isObj(body) || body.contract !== 2 || !Array.isArray(body.data)) throw new Error("not a contract-2 answer (contract: 2, data)");
  return {
    data: (body.data as Contract2Answer["data"]).map((model) => ({
      id: model.id,
      accounts: (model.accounts ?? []).map((row) => ({
        provider: row.provider,
        kind: row.kind,
        forecast: { account: row.account ?? null, answered: (row.answered ?? []).map((one) => one.entry), expected: row.expected ?? null, adds: row.adds === undefined ? {} : row.adds, billing_mode: null },
      })),
    })),
  };
}

/**
 * The made-up account of each providers.dev provider the gateway's map names: the gateway's provider and kind its row
 * carries (an OpenAI-compatible key's provider is `openai-compatible-<name>`), and how the account is made: an auth
 * file of a login's type, or a key in the configuration (`api-keys`) with its base URL. `choice`: Provimux's routing
 * leaves a choice on it (the variant, the effort, the route's id, the base URL or the route by alias is decided per
 * request), so it states no expected entry (D2; Provimux's answered-by.md 4.1). `vendorList`: a login whose models come
 * only from the vendor's own list, which a scratch gateway never fetches, so it lists none here.
 */
export interface ScratchAccount { row: { provider: string; kind: "oauth" | "apikey" }; login?: string; key?: { group: string; base?: string; compat?: boolean }; choice?: true; vendorList?: true }
export const SCRATCH_ACCOUNTS: Record<string, ScratchAccount> = {
  "claude-subscription": { row: { provider: "claude", kind: "oauth" }, login: "claude" },
  "openai-codex": { row: { provider: "codex", kind: "oauth" }, login: "codex" },
  "github-copilot": { row: { provider: "copilot", kind: "oauth" }, login: "copilot", choice: true, vendorList: true },
  antigravity: { row: { provider: "antigravity", kind: "oauth" }, login: "antigravity", choice: true, vendorList: true },
  devin: { row: { provider: "devin", kind: "oauth" }, login: "devin", choice: true },
  "meta-subscription": { row: { provider: "meta", kind: "oauth" }, login: "meta", choice: true },
  // Google AI Ultra: a login on the Gemini API's per-user quota, sent with the model as given (no choice), from the
  // gateway's catalog. Its executor is off without an OAuth client: scratchConfig writes a made-up one.
  "google-ai-ultra": { row: { provider: "google-ultra", kind: "oauth" }, login: "google-ultra" },
  anthropic: { row: { provider: "claude", kind: "apikey" }, key: { group: "claude" } },
  openai: { row: { provider: "codex", kind: "apikey" }, key: { group: "codex", base: "https://api.openai.com/v1" } },
  google: { row: { provider: "gemini", kind: "apikey" }, key: { group: "gemini" } },
  "google-vertex": { row: { provider: "vertex", kind: "apikey" }, key: { group: "vertex" }, choice: true },
  xai: { row: { provider: "xai", kind: "apikey" }, key: { group: "xai", base: "https://api.x.ai/v1" } },
  openrouter: { row: { provider: "openai-compatible-openrouter", kind: "apikey" }, key: { group: "openrouter", base: "https://openrouter.ai/api/v1", compat: true } },
  deepseek: { row: { provider: "openai-compatible-deepseek", kind: "apikey" }, key: { group: "deepseek", base: "https://api.deepseek.com/v1", compat: true } },
  moonshotai: { row: { provider: "openai-compatible-moonshotai", kind: "apikey" }, key: { group: "moonshotai", base: "https://api.moonshot.ai/v1", compat: true } },
  mistral: { row: { provider: "openai-compatible-mistral", kind: "apikey" }, key: { group: "mistral", base: "https://api.mistral.ai/v1", compat: true } },
  groq: { row: { provider: "openai-compatible-groq", kind: "apikey" }, key: { group: "groq", base: "https://api.groq.com/openai/v1", compat: true } },
  cerebras: { row: { provider: "openai-compatible-cerebras", kind: "apikey" }, key: { group: "cerebras", base: "https://api.cerebras.ai/v1", compat: true } },
  "fireworks-ai": { row: { provider: "openai-compatible-fireworks-ai", kind: "apikey" }, key: { group: "fireworks-ai", base: "https://api.fireworks.ai/inference/v1", compat: true } },
  togetherai: { row: { provider: "openai-compatible-togetherai", kind: "apikey" }, key: { group: "togetherai", base: "https://api.together.xyz/v1", compat: true } },
};

/**
 * The providers.dev providers Provimux holds in its readings cache (EntryProviders ∪ ListingProviders: every provider
 * of SCRATCH_ACCOUNTS plus kimi-code-plan-global). Used to seed `readings/current.json` (cache format 2) so a scratch
 * gateway starts directly on the verified publication without fetching the live internet.
 */
export const PROVIMUX_READINGS_PROVIDERS: readonly string[] = [...new Set([...Object.keys(SCRATCH_ACCOUNTS), "kimi-code-plan-global"])].sort();

/** Provimux's on-disk readings cache (format 2, `readings/current.json`) built from a verified v3 publication. */
export function scratchReadingsCache(
  meta: { contract_version: number; dataset_version: string; generated_at: string; directory: { providers: readonly string[] } },
  readings: readonly { provider: string; readings: readonly unknown[] }[],
): string {
  const directory = new Set(meta.directory.providers);
  const byProvider = new Map(readings.map((one) => [one.provider, one]));
  const snapshot = { contract_version: meta.contract_version, dataset_version: meta.dataset_version, generated_at: meta.generated_at };
  const providers: Record<string, { etag: null; body: unknown }> = {};
  for (const id of PROVIMUX_READINGS_PROVIDERS) {
    if (!directory.has(id)) continue;
    const shard = byProvider.get(id);
    if (!shard) throw new Error(`missing readings shard for Provimux provider ${id}`);
    providers[id] = { etag: null, body: { meta: snapshot, data: shard } };
  }
  return JSON.stringify({ format: 2, checked_at: meta.generated_at, meta: { etag: null, body: meta }, providers });
}

const NOT_A_CREDENTIAL = "check-clients-not-a-credential";
/** The made-up Google AI Ultra OAuth client: without all three settings the gateway registers no model for the login. */
export const SCRATCH_GOOGLE_ULTRA_CLIENT = { "client-id": NOT_A_CREDENTIAL, "client-secret": NOT_A_CREDENTIAL, "client-version": "check-clients-not-a-client" } as const;

/** The auth files of the made-up logins: file name → content. Each sends through the sink, and expires in 2099 so nothing refreshes it. */
export function scratchLogins(sink: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const account of Object.values(SCRATCH_ACCOUNTS)) {
    if (!account.login) continue;
    files[`${account.login}.json`] = `${JSON.stringify({ type: account.login, email: `check-clients-${account.login}@example.invalid`, access_token: NOT_A_CREDENTIAL, refresh_token: NOT_A_CREDENTIAL, expired: "2099-01-01T00:00:00Z", proxy_url: sink })}\n`;
  }
  return files;
}

/**
 * The made-up keys, as the configuration's `api-keys`. Each offers only the models written for it (fixed-models):
 * those providers.dev has entries of at its provider, as `keyModels` gives them, since its list would be the vendor's.
 * A key with none is left out.
 */
export function scratchKeys(sink: string, keyModels: Record<string, string[]>): string {
  const lines = ["api-keys:"];
  const compat: string[] = [];
  for (const [provider, account] of Object.entries(SCRATCH_ACCOUNTS)) {
    const key = account.key;
    if (!key) continue;
    // An OpenAI-compatible key's name is its row's provider (openai-compatible-<name>): the providers.dev id.
    const block = [`    - name: "${key.compat ? key.group : `check-clients-${key.group}`}"`];
    if (key.base) block.push(`      base-url: "${key.base}"`);
    const models = keyModels[provider] ?? [];
    if (models.length === 0) continue;
    block.push("      fixed-models: true", "      models:", ...models.map((model) => `        - name: ${JSON.stringify(model)}`));
    block.push("      keys:", `        - api-key: "${NOT_A_CREDENTIAL}"`, `          proxy-url: "${sink}"`);
    if (key.compat) compat.push(...block);
    else lines.push(`  ${key.group}:`, ...block);
  }
  if (compat.length > 0) lines.push("  openai-compatibility:", ...compat);
  return `${lines.join("\n")}\n`;
}

/** The rows of the made-up accounts that offer a model: each login whose list is not only the vendor's, and each key written. */
export function scratchOffering(keyModels: Record<string, string[]>): ScratchAccount["row"][] {
  return Object.entries(SCRATCH_ACCOUNTS).filter(([provider, account]) => (account.login ? !account.vendorList : (keyModels[provider] ?? []).length > 0)).map(([, account]) => account.row);
}

/** A local sink on 127.0.0.1: it accepts each connection and closes it at once. */
async function startSink(port: number | undefined): Promise<{ url: string; closed: () => number; close: () => void }> {
  let closed = 0;
  const server = createServer((socket) => {
    closed += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port ?? 0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  const bound = typeof address === "object" && address ? address.port : 0;
  if (REFUSED_PORTS.has(bound)) {
    server.close();
    throw new Error(`port ${bound} is refused: the check never uses 8317 or 8787`);
  }
  return { url: `http://127.0.0.1:${bound}`, closed: () => closed, close: () => void server.close() };
}

export function assertPortAllowed(port: number): void {
  if (REFUSED_PORTS.has(port)) throw new Error(`port ${port} is refused: the check never uses 8317 or 8787`);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`port ${port} is not a port`);
}

/** A free port on 127.0.0.1, never a refused one. */
export async function freePort(): Promise<number> {
  for (let tries = 0; tries < 20; tries++) {
    const port = await new Promise<number>((resolve, reject) => {
      const server = createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        server.close(() => (typeof address === "object" && address ? resolve(address.port) : reject(new Error("no port"))));
      });
    });
    if (!REFUSED_PORTS.has(port)) return port;
  }
  throw new Error("no free port found");
}

/**
 * The configuration of the scratch gateway: no account, no file outside its folder, answered-by on (a forecast needs
 * the account's marker), no management key, providers.dev's lists for its login types on, as a user's gateway has them, and the made-up
 * Google AI Ultra OAuth client its executor needs to be on (used for no sign-in: the login's file is made up too).
 */
export function scratchConfig(o: { port: number; folder: string; clientKey: string; proxyUrl?: string }): string {
  assertPortAllowed(o.port);
  return [
    "config-version: 8",
    ...(o.proxyUrl ? ["requests:", `  proxy-url: "${o.proxyUrl}"`] : []),
    "models:",
    "  live-lists: false",
    "  published-lists: true",
    "  answered-by: true",
    "server:",
    '  host: "127.0.0.1"',
    `  port: ${o.port}`,
    "  kv-store:",
    "    disabled: true",
    "management:",
    "  allow-remote: false",
    "  disable-control-panel: true",
    "  disable-auto-update-panel: true",
    "access:",
    "  api-keys:",
    `    - "${o.clientKey}"`,
    "oauth:",
    `  auth-dir: "${join(o.folder, "auths")}"`,
    "  providers:",
    "    google-ultra:",
    ...Object.entries(SCRATCH_GOOGLE_ULTRA_CLIENT).map(([key, value]) => `      ${key}: "${value}"`),
    "",
  ].join("\n");
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256Of = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");
const jsonOf = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

const REFUSED = "the gateway refused protocol 3 (HTTP 406 to GET /v1/models with X-Provimux-Protocol: 3)";
const STOCK = "the gateway serves the stock model list only: no protocol 3 (X-Provimux-Protocol: 3) and no contract 2 (?include=entries)";

/** One read of the list: a list (protocol 3, else contract 2), a refusal of protocol 3, the stock list only, or nothing yet. */
type Read = { state: "list"; protocol: GatewayProtocol; text: string; body: unknown } | { state: "refused" | "stock"; text: string; body: unknown } | { state: "waiting"; status: string };

/**
 * Starts the binary, reads what the check needs, and stops it whatever happens. The list is GET /v1/models with
 * X-Provimux-Protocol: 3; only where the gateway answers a list that is not protocol 3 is a contract 2 asked for. It is
 * read until every made-up account that offers a model has its rows and two reads agree (registration settles); a 406,
 * or the stock list only, twice alike, is no list, and so is none in `timeoutMs`.
 */
export async function readScratchGateway(
  binary: string,
  log: (line: string) => void,
  options: {
    port?: number;
    keyModels?: Record<string, string[]>;
    readings?: {
      meta: { contract_version: number; dataset_version: string; generated_at: string; directory: { providers: readonly string[] } };
      readings: readonly { provider: string; readings: readonly unknown[] }[];
    };
    timeoutMs?: number;
    pollMs?: number;
  } = {},
): Promise<GatewayAnswers> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const pollMs = options.pollMs ?? 2000;
  const folder = mkdtempSync(join(tmpdir(), "check-clients-provimux-"));
  const port = options.port ?? (await freePort());
  assertPortAllowed(port);
  // The sink takes the port after the gateway's where one is given (both in the range asked for), else any free one.
  const sink = await startSink(options.port !== undefined ? options.port + 1 : undefined);
  const clientKey = randomBytes(18).toString("hex");
  mkdirSync(join(folder, "auths"));
  mkdirSync(join(folder, "home"));
  if (options.readings) {
    mkdirSync(join(folder, "readings"));
    writeFileSync(join(folder, "readings", "current.json"), scratchReadingsCache(options.readings.meta, options.readings.readings), { mode: 0o600 });
  }
  for (const [name, content] of Object.entries(scratchLogins(sink.url))) writeFileSync(join(folder, "auths", name), content, { mode: 0o600 });
  writeFileSync(
    join(folder, "config.yaml"),
    `${scratchConfig({ port, folder, clientKey, ...(options.readings ? { proxyUrl: sink.url } : {}) })}${scratchKeys(sink.url, options.keyModels ?? {})}`,
    { mode: 0o600 },
  );
  let output = "";
  // HOME is the temporary folder too: nothing of the user's is read or written.
  const child = spawn(binary, ["-config", join(folder, "config.yaml")], { cwd: folder, env: { PATH: process.env.PATH ?? "", HOME: join(folder, "home"), TMPDIR: folder }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (chunk: Buffer) => void (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => void (output += chunk.toString()));
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  const base = `http://127.0.0.1:${port}`;
  const get = async (path: string, headers: Record<string, string> = {}): Promise<{ status: number; text: string } | null> => {
    try {
      const response = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${clientKey}`, accept: "application/json", ...headers }, signal: AbortSignal.timeout(10_000) });
      return { status: response.status, text: await response.text() };
    } catch {
      return null; // Not listening yet.
    }
  };
  const readOnce = async (): Promise<Read> => {
    const negotiated = await get("/v1/models", { [PROTOCOL_HEADER]: "3" });
    if (!negotiated) return { state: "waiting", status: "no answer" };
    if (negotiated.status === 406) return { state: "refused", text: negotiated.text, body: jsonOf(negotiated.text) ?? null };
    const body = negotiated.status === 200 ? jsonOf(negotiated.text) : undefined;
    if (isProtocol3List(body)) return { state: "list", protocol: "protocol 3", text: negotiated.text, body };
    if (!isObj(body) || !Array.isArray(body.data)) return { state: "waiting", status: `HTTP ${negotiated.status}` };
    // A list, but not protocol 3: a gateway older than protocol 3 may answer contract 2.
    const legacy = await get("/v1/models?include=entries");
    const old = legacy?.status === 200 ? jsonOf(legacy.text) : undefined;
    if (legacy && isObj(old) && old.contract === 2 && Array.isArray(old.data)) return { state: "list", protocol: "contract 2", text: legacy.text, body: old };
    return { state: "stock", text: negotiated.text, body };
  };
  try {
    log(`scratch Provimux on 127.0.0.1:${port}, folder ${folder}; its made-up accounts send to the sink ${sink.url}`);
    const deadline = Date.now() + timeoutMs;
    const offering = scratchOffering(options.keyModels ?? {});
    const holds = (list: GatewayList) => offering.every((row) => list.data.some((model) => model.accounts.some((one) => one.provider === row.provider && one.kind === row.kind)));
    let last: { protocol: GatewayProtocol; text: string; body: unknown; list: GatewayList } | null = null;
    let served: { text: string; body: unknown } | null = null;
    let unavailable: string | null = null;
    let settled = false;
    let previous = "";
    let status = "no answer";
    while (Date.now() < deadline && !settled && unavailable === null) {
      if (child.exitCode !== null) throw new Error(`the gateway stopped: ${output.slice(-2000)}`);
      const read = await readOnce();
      // Every answer is taken only once two reads agree: a gateway starting up may answer one thing, then another.
      const key = read.state === "list" ? `${read.protocol}\n${read.text}` : read.state === "waiting" ? "" : `${read.state}\n${read.text}`;
      if (read.state === "waiting") status = read.status;
      else {
        served = { text: read.text, body: read.body };
        if (read.state !== "list") {
          if (key === previous) unavailable = read.state === "refused" ? REFUSED : STOCK;
        } else {
          try {
            const list = read.protocol === "protocol 3" ? readProtocol3List(read.body) : readContract2Answer(read.body);
            last = { protocol: read.protocol, text: read.text, body: read.body, list };
            if (key === previous && holds(list)) settled = true;
          } catch (error) {
            if (key === previous) unavailable = `the gateway's ${read.protocol} list cannot be read: ${error instanceof Error ? error.message : String(error)}`;
          }
        }
      }
      previous = key;
      if (!settled && unavailable === null) await sleep(pollMs);
    }
    if (!settled && unavailable === null) {
      // An account that never got its rows is "not held" in the report; the list as last read is compared.
      if (last) log(`after ${timeoutMs / 1000} s, a made-up account still lists no model or the list still changes: the list as last read is compared`);
      else unavailable = `the gateway answered no model list in ${timeoutMs / 1000} s (last: ${status})`;
    }
    const line = output.split("\n").find((one) => one.startsWith("Provimux Version:")) ?? null;
    const gateway = { version: line?.match(/Version: (\S+)/)?.[1] ?? null, commit: line?.match(/Commit: (\S+?),/)?.[1] ?? null };
    if (unavailable !== null || !last) {
      log(`no Provimux list: ${unavailable}`);
      return { list: null, protocol: null, unavailable, source: { kind: "direct", binary, settled: false }, gateway, served: served?.body ?? null, served_sha256: served ? sha256Of(served.text) : null };
    }
    log(`read the gateway's ${last.protocol} list: ${last.list.data.length} models, ${last.list.data.reduce((sum, model) => sum + model.accounts.length, 0)} account rows`);
    return { list: last.list, protocol: last.protocol, unavailable: null, source: { kind: "direct", binary, settled }, gateway, served: last.body, served_sha256: sha256Of(last.text) };
  } finally {
    child.kill("SIGTERM");
    await Promise.race([exited, sleep(15_000)]);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    log(`the sink closed ${sink.closed()} connection${sink.closed() === 1 ? "" : "s"} of the made-up accounts`);
    sink.close();
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The mark of an answer this check saved (provimux-entries.json in its output folder). */
export const SAVED_BY = "check:clients";

/** Where a list comes from, in words: the binary it was read from, or the saved file (its form and SHA-256). */
export function sourceText(answers: GatewayAnswers): string {
  const source = answers.source;
  if (source.kind === "direct") return `read from ${source.binary}${source.settled ? "" : " (never settled: the list as last read)"}`;
  return `saved ${source.path} (${source.form}, sha256 ${source.sha256.slice(0, 12)})${source.read ? `, ${source.read}` : ""}`;
}

/** What --gateway-answers reads back: the body as served, how it was served, and where it came from. */
export function savedAnswer(answers: GatewayAnswers): Record<string, unknown> {
  return { saved_by: SAVED_BY, protocol: answers.protocol, unavailable: answers.unavailable, read: sourceText(answers), gateway: answers.gateway, served_sha256: answers.served_sha256, served: answers.served };
}

/**
 * A saved answer (--gateway-answers): a protocol-3 list as a gateway served it, an answer this check saved, or a
 * contract-2 answer saved before protocol 3 ({entries_answer: {contract: 2, …}, gateway}). A model list with no
 * accounts, or a saved answer of a run that read none, holds no list: the column is unavailable. Anything else throws.
 */
export function loadGatewayAnswers(path: string): GatewayAnswers {
  const bytes = readFileSync(path);
  const sha256 = sha256Of(bytes);
  const value = JSON.parse(bytes.toString("utf8")) as unknown;
  const versionOf = (gateway: unknown): GatewayAnswers["gateway"] => ({
    version: isObj(gateway) && typeof gateway.version === "string" ? gateway.version : null,
    commit: isObj(gateway) && typeof gateway.commit === "string" ? gateway.commit : null,
  });
  const answer = (form: SavedForm, protocol: GatewayProtocol | null, served: unknown, more: { unavailable?: string; gateway?: GatewayAnswers["gateway"]; read?: string | null; served_sha256?: string | null } = {}): GatewayAnswers => {
    let list: GatewayList | null = null;
    let unavailable = more.unavailable ?? null;
    if (protocol && unavailable === null) {
      try {
        list = protocol === "protocol 3" ? readProtocol3List(served) : readContract2Answer(served);
      } catch (error) {
        unavailable = `the saved ${protocol} list cannot be read: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    return {
      list,
      protocol: list ? protocol : null,
      unavailable,
      source: { kind: "saved", path, sha256, form, read: more.read ?? null },
      gateway: more.gateway ?? { version: null, commit: null },
      served,
      served_sha256: more.served_sha256 !== undefined ? more.served_sha256 : form === "protocol-3 list" ? sha256 : null,
    };
  };
  if (isProtocol3List(value)) return answer("protocol-3 list", "protocol 3", value);
  if (isObj(value) && value.saved_by === SAVED_BY) {
    const protocol = value.protocol === "protocol 3" || value.protocol === "contract 2" ? value.protocol : null;
    const reason = typeof value.unavailable === "string" ? value.unavailable : null;
    if (protocol === null && reason === null) throw new Error(`${path}: an answer of check:clients with no protocol and no reason`);
    return answer("check:clients answer", protocol, value.served ?? null, {
      ...(protocol ? {} : { unavailable: `the saved run read no list: ${reason}` }),
      gateway: versionOf(value.gateway),
      read: typeof value.read === "string" ? value.read : null,
      served_sha256: typeof value.served_sha256 === "string" ? value.served_sha256 : null,
    });
  }
  if (isObj(value) && Object.hasOwn(value, "entries_answer")) {
    const entries = value.entries_answer;
    if (entries === null) return answer("contract-2 answer", null, null, { unavailable: "the saved answer states the gateway served no contract 2", gateway: versionOf(value.gateway) });
    if (!isObj(entries) || entries.contract !== 2) throw new Error(`${path} holds an answer of contract ${JSON.stringify(isObj(entries) ? entries.contract : entries)}, not 2`);
    return answer("contract-2 answer", "contract 2", entries, { gateway: versionOf(value.gateway) });
  }
  if (isObj(value) && Array.isArray(value.data)) return answer("model list with no accounts", null, value, { unavailable: "the saved list is a model list with no accounts: neither protocol 3 (gateway_protocol: 3) nor contract 2" });
  throw new Error(`${path} holds no gateway list: neither a protocol-3 list (gateway_protocol: 3), nor an answer check:clients saved, nor a contract-2 answer`);
}
