// The input of the two Provimux columns: what a scratch Provimux answers. The check starts the binary it is given in a
// temporary folder, with a configuration it writes (a management key made for the run, the figures and answered-by on,
// a port on 127.0.0.1, and made-up accounts, below), waits until the figures are held, reads them (contract 1), its
// model list with the entries it names (contract 2) and its own model catalog (its model definitions, which give a
// gateway model's window, output limit and levels without an account), and stops it. It never uses port 8317 (a
// gateway's usual port) or 8787 (this site's preview). With --figures, a saved answer.
//
// The made-up accounts: contract 2 states an entry and what the gateway adds per account, so the gateway is given one
// account of each kind its map names, with a credential that is no credential ("check-clients-not-a-…") and a proxy of
// its own that is a local sink: it accepts each connection and closes it. Nothing an account would send leaves the
// machine, and no model request is sent. providers.dev's answers, read by the gateway itself, use no proxy. Each key
// offers exactly the models of providers.dev's entries at its provider (fixed-models), since its own list would be the
// vendor's; a login offers the gateway's catalog, and a login whose list is only the vendor's offers none.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Ports the check never starts a gateway on: a gateway's usual port, and the site's local preview. */
export const REFUSED_PORTS: ReadonlySet<number> = new Set([8317, 8787]);

/** The channels of the gateway's catalog the check reads. */
export const CATALOG_CHANNELS = ["claude", "codex", "gemini", "antigravity", "devin", "meta", "copilot", "xai"] as const;

/** What the check holds of the gateway: its figures as the management API answers them, and its catalog by channel. */
export interface GatewayAnswers {
  /** GET /v8/management/provimux/figures?all=true, as answered (contract 1); null where the gateway serves contract 1 no more (404). */
  figures_answer: { figures: Figures } | null;
  /** GET /v1/models?include=entries, as answered (contract 2); null where the gateway does not serve it. */
  entries_answer?: EntriesAnswer | null;
  /** GET /v8/management/routing/model-definitions/{channel}: channel → its models. */
  model_definitions: Record<string, Array<Record<string, unknown>>>;
  /** The binary's version line, where it was started. */
  gateway: { version: string | null; commit: string | null };
}

export interface Figures {
  contract: number;
  state: string;
  dataset_version: string | null;
  generated_at: string | null;
  entries: Record<string, FiguresEntry>;
}

export interface FiguresEntry {
  access: string;
  price: { billing: string; reference: string | null; input: number | null; output: number | null; cache_read: number | null; cache_write: Array<{ lifetime_s: number | null; price: number }>; tiers: Array<{ input_tokens_above: number; input: number | null; output: number | null; cache_read: number | null; cache_write: number | null }> };
  cache: { short: { rely_on_s: number | null }; long: { rely_on_s: number | null } };
  input_window: { tokens: number | null; at_least: boolean };
  max_output: { tokens: number | null; at_least: boolean };
}

/** Contract 2: the model list with, on each account's row, the entry the gateway expects and what it adds. */
export interface EntriesAnswer {
  contract?: number;
  data: Array<{ id: string; accounts?: EntriesRow[] }>;
}
export interface EntriesRow { provider: string; kind: string; account?: string; answered?: Array<{ entry: string | null }>; expected?: string | null; adds?: Record<string, string> }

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

const NOT_A_CREDENTIAL = "check-clients-not-a-credential";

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

/** The configuration of the scratch gateway: no account, no file outside its folder, the figures on. */
export function scratchConfig(o: { port: number; folder: string; managementKey: string; clientKey: string }): string {
  assertPortAllowed(o.port);
  return [
    "config-version: 8",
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
    `  secret-key: "${o.managementKey}"`,
    "  disable-control-panel: true",
    "  disable-auto-update-panel: true",
    "access:",
    "  api-keys:",
    `    - "${o.clientKey}"`,
    "oauth:",
    `  auth-dir: "${join(o.folder, "auths")}"`,
    "",
  ].join("\n");
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Starts the binary, reads what the check needs, and stops it whatever happens. */
export async function readScratchGateway(binary: string, log: (line: string) => void, options: { port?: number; keyModels?: Record<string, string[]>; timeoutMs?: number } = {}): Promise<GatewayAnswers> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const folder = mkdtempSync(join(tmpdir(), "check-clients-provimux-"));
  const port = options.port ?? (await freePort());
  assertPortAllowed(port);
  // The sink takes the port after the gateway's where one is given (both in the range asked for), else any free one.
  const sink = await startSink(options.port !== undefined ? options.port + 1 : undefined);
  const managementKey = randomBytes(18).toString("hex");
  const clientKey = randomBytes(18).toString("hex");
  mkdirSync(join(folder, "auths"));
  mkdirSync(join(folder, "home"));
  for (const [name, content] of Object.entries(scratchLogins(sink.url))) writeFileSync(join(folder, "auths", name), content, { mode: 0o600 });
  writeFileSync(join(folder, "config.yaml"), `${scratchConfig({ port, folder, managementKey, clientKey })}${scratchKeys(sink.url, options.keyModels ?? {})}`, { mode: 0o600 });
  let output = "";
  // HOME is the temporary folder too: nothing of the user's is read or written.
  const child = spawn(binary, ["-config", join(folder, "config.yaml")], { cwd: folder, env: { PATH: process.env.PATH ?? "", HOME: join(folder, "home"), TMPDIR: folder }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (chunk: Buffer) => void (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => void (output += chunk.toString()));
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  const base = `http://127.0.0.1:${port}`;
  const get = async (path: string, key: string): Promise<{ status: number; body: unknown }> => {
    const response = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) });
    return { status: response.status, body: response.ok ? await response.json() : null };
  };
  const management = async (path: string): Promise<unknown> => {
    const { status, body } = await get(path, managementKey);
    if (status !== 200) throw new Error(`${path} answered ${status}`);
    return body;
  };
  try {
    log(`scratch Provimux on 127.0.0.1:${port}, folder ${folder}; its made-up accounts send to the sink ${sink.url}`);
    const deadline = Date.now() + timeoutMs;
    // Contract 1: held figures, or a 404 where the gateway serves it no more.
    let figures_answer: GatewayAnswers["figures_answer"] | undefined;
    while (Date.now() < deadline && figures_answer === undefined) {
      if (child.exitCode !== null) throw new Error(`the gateway stopped: ${output.slice(-2000)}`);
      try {
        const { status, body } = await get("/v8/management/provimux/figures?all=true", managementKey);
        const answer = body as { figures?: Figures } | null;
        if (status === 404) figures_answer = null;
        else if (answer?.figures?.state === "held" && Object.keys(answer.figures.entries).length > 0) figures_answer = answer as { figures: Figures };
      } catch {
        // Not listening yet.
      }
      if (figures_answer === undefined) await sleep(1000);
    }
    if (figures_answer === undefined) throw new Error(`the gateway held no figures after ${timeoutMs / 1000} s: ${output.slice(-2000)}`);
    if (figures_answer === null) log("the gateway serves contract 1 no more (/v8/management/provimux/figures answers 404)");
    // Contract 2: read until every made-up account that offers a model has its rows, and twice alike (registration settles).
    let entries_answer: EntriesAnswer | null = null;
    let previous = "";
    while (Date.now() < deadline) {
      const { status, body } = await get("/v1/models?include=entries", clientKey);
      const answer = status === 200 ? (body as EntriesAnswer) : null;
      if (!answer || answer.contract !== 2) break;
      const text = JSON.stringify(answer);
      if (text === previous) {
        entries_answer = answer;
        break;
      }
      previous = text;
      await sleep(2000);
    }
    if (!entries_answer) log("the gateway does not answer contract 2 (/v1/models?include=entries)");
    const model_definitions: GatewayAnswers["model_definitions"] = {};
    for (const channel of CATALOG_CHANNELS) {
      const answer = (await management(`/v8/management/routing/model-definitions/${channel}`)) as { models?: Array<Record<string, unknown>> };
      model_definitions[channel] = answer.models ?? [];
    }
    const line = output.split("\n").find((one) => one.startsWith("Provimux Version:")) ?? null;
    return { figures_answer, entries_answer, model_definitions, gateway: { version: line?.match(/Version: (\S+)/)?.[1] ?? null, commit: line?.match(/Commit: (\S+?),/)?.[1] ?? null } };
  } finally {
    child.kill("SIGTERM");
    await Promise.race([exited, sleep(15_000)]);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    log(`the sink closed ${sink.closed()} connection${sink.closed() === 1 ? "" : "s"} of the made-up accounts`);
    sink.close();
    rmSync(folder, { recursive: true, force: true });
  }
}

/** A saved answer (--figures): what this check saves, or the management API's answer alone (no catalog then). */
export function loadGatewayAnswers(path: string): GatewayAnswers {
  const value = JSON.parse(readFileSync(path, "utf8")) as Partial<GatewayAnswers> & { figures?: Figures };
  if (value.figures_answer !== undefined || value.entries_answer) return { figures_answer: value.figures_answer ?? null, entries_answer: value.entries_answer ?? null, model_definitions: value.model_definitions ?? {}, gateway: value.gateway ?? { version: null, commit: null } };
  if (value.figures) return { figures_answer: { figures: value.figures }, entries_answer: null, model_definitions: {}, gateway: { version: null, commit: null } };
  throw new Error(`${path} holds no figures`);
}
