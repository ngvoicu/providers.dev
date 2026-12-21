// Subprocess control for a scratch Provimux gateway (127.0.0.1 + local loopback sink + temp workspace lifecycle),
// plus re-exports of the separated gateway protocol, fixture, and saved-answer modules.
//
// Starts the given binary in a temporary folder with generated fixtures (answered-by on, an allowed loopback port,
// made-up accounts sending through a local closing sink, optional format-2 readings cache), polls GET /v1/models with
// X-Provimux-Protocol: 3 until every offering account has rows and two reads agree, and always cleans up the child
// process, sink socket, and temporary folder on success or error.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertPortAllowed,
  REFUSED_PORTS,
  SCRATCH_ACCOUNTS,
  scratchConfig,
  scratchKeys,
  scratchLogins,
  scratchOffering,
  scratchReadingsCache,
  type ScratchAccount,
} from "./gateway-fixtures.ts";
import {
  isObj,
  isProtocol3List,
  PROTOCOL_HEADER,
  readContract2Answer,
  readProtocol3List,
  type GatewayAnswers,
  type GatewayList,
  type GatewayProtocol,
} from "./gateway-protocol.ts";

export {
  ACCOUNT_MARKER,
  isProtocol3List,
  PROTOCOL_HEADER,
  readContract2Answer,
  readForecast,
  readProtocol3List,
} from "./gateway-protocol.ts";
export type {
  Contract2Answer,
  Contract2Row,
  Forecast,
  GatewayAnswers,
  GatewayList,
  GatewayProtocol,
  GatewayRow,
  SavedForm,
} from "./gateway-protocol.ts";
export {
  assertPortAllowed,
  PROVIMUX_READINGS_PROVIDERS,
  REFUSED_PORTS,
  SCRATCH_ACCOUNTS,
  SCRATCH_GOOGLE_ULTRA_CLIENT,
  scratchAccountsWithTogetherAlias,
  scratchConfig,
  scratchKeys,
  scratchLogins,
  scratchOffering,
  scratchReadingsCache,
  TOGETHER_ALIAS_BASE_URL,
  TOGETHER_PRIMARY_BASE_URL,
} from "./gateway-fixtures.ts";
export type { ScratchAccount } from "./gateway-fixtures.ts";
export { loadGatewayAnswers, SAVED_BY, savedAnswer, sourceText } from "./gateway-saved.ts";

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
    accounts?: Readonly<Record<string, ScratchAccount>>;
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
  const accounts = options.accounts ?? SCRATCH_ACCOUNTS;
  const port = options.port ?? (await freePort());
  assertPortAllowed(port);
  // The sink takes the port after the gateway's where one is given (both in the range asked for), else any free one.
  if (options.port !== undefined) assertPortAllowed(options.port + 1);
  const folder = mkdtempSync(join(tmpdir(), "check-clients-provimux-"));
  let sink: Awaited<ReturnType<typeof startSink>> | null = null;
  let child: ReturnType<typeof spawn> | null = null;
  let exited: Promise<void> | null = null;
  try {
    sink = await startSink(options.port !== undefined ? options.port + 1 : undefined);
    const clientKey = randomBytes(18).toString("hex");
    mkdirSync(join(folder, "auths"));
    mkdirSync(join(folder, "home"));
    if (options.readings) {
      mkdirSync(join(folder, "readings"));
      writeFileSync(join(folder, "readings", "current.json"), scratchReadingsCache(options.readings.meta, options.readings.readings), { mode: 0o600 });
    }
    for (const [name, content] of Object.entries(scratchLogins(sink.url, accounts))) writeFileSync(join(folder, "auths", name), content, { mode: 0o600 });
    writeFileSync(
      join(folder, "config.yaml"),
      `${scratchConfig({ port, folder, clientKey, ...(options.readings ? { proxyUrl: sink.url } : {}) })}${scratchKeys(sink.url, options.keyModels ?? {}, accounts)}`,
      { mode: 0o600 },
    );
    let output = "";
    let spawnError: Error | undefined;
    const failedStart = (): Error | undefined => spawnError;
    // HOME is the temporary folder too: nothing of the user's is read or written.
    const spawned = spawn(binary, ["-config", join(folder, "config.yaml")], { cwd: folder, env: { PATH: process.env.PATH ?? "", HOME: join(folder, "home"), TMPDIR: folder }, stdio: ["ignore", "pipe", "pipe"] });
    child = spawned;
    spawned.stdout.on("data", (chunk: Buffer) => void (output += chunk.toString()));
    spawned.stderr.on("data", (chunk: Buffer) => void (output += chunk.toString()));
    exited = new Promise<void>((resolve) => {
      spawned.once("exit", () => resolve());
      spawned.once("error", (error) => {
        spawnError = error;
        resolve();
      });
    });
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
    log(`scratch Provimux on 127.0.0.1:${port}, folder ${folder}; its made-up accounts send to the sink ${sink.url}`);
    const deadline = Date.now() + timeoutMs;
    const offering = scratchOffering(options.keyModels ?? {}, accounts);
    const holds = (list: GatewayList) => offering.every((row) => list.data.some((model) => model.accounts.some((one) => one.provider === row.provider && one.kind === row.kind)));
    let last: { protocol: GatewayProtocol; text: string; body: unknown; list: GatewayList } | null = null;
    let served: { text: string; body: unknown } | null = null;
    let unavailable: string | null = null;
    let settled = false;
    let previous = "";
    let status = "no answer";
    while (Date.now() < deadline && !settled && unavailable === null) {
      const beforeReadError = failedStart();
      if (beforeReadError) throw new Error(`the gateway could not start: ${beforeReadError.message}`);
      if (spawned.exitCode !== null || spawned.signalCode !== null) throw new Error(`the gateway stopped: ${output.slice(-2000)}`);
      const read = await readOnce();
      const afterReadError = failedStart();
      if (afterReadError) throw new Error(`the gateway could not start: ${afterReadError.message}`);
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
    if (child && exited) {
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      await Promise.race([exited, sleep(15_000)]);
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
    if (sink) {
      log(`the sink closed ${sink.closed()} connection${sink.closed() === 1 ? "" : "s"} of the made-up accounts`);
      sink.close();
    }
    rmSync(folder, { recursive: true, force: true });
  }
}
