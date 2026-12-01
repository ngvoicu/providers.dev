// The second column's input: the figures a scratch Provimux holds. The check starts the binary it is given in a
// temporary folder, with a configuration it writes (no account, a management key made for the run, the figures on, a
// free port on 127.0.0.1), waits until the figures are held, reads them and the gateway's own model catalog (its
// model definitions, which give a gateway model's window, output limit and levels without an account), and stops it.
// It never uses port 8317 (a gateway's usual port) or 8787 (this site's preview). With --figures, a saved answer.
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
  /** GET /v8/management/provimux/figures?all=true, as answered. */
  figures_answer: { figures: Figures };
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
    "  answered-by: false",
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
export async function readScratchGateway(binary: string, log: (line: string) => void, timeoutMs = 120_000): Promise<GatewayAnswers> {
  const folder = mkdtempSync(join(tmpdir(), "check-clients-provimux-"));
  const port = await freePort();
  assertPortAllowed(port);
  const managementKey = randomBytes(18).toString("hex");
  const clientKey = randomBytes(18).toString("hex");
  mkdirSync(join(folder, "auths"));
  mkdirSync(join(folder, "home"));
  writeFileSync(join(folder, "config.yaml"), scratchConfig({ port, folder, managementKey, clientKey }));
  let output = "";
  // HOME is the temporary folder too: nothing of the user's is read or written.
  const child = spawn(binary, ["-config", join(folder, "config.yaml")], { cwd: folder, env: { PATH: process.env.PATH ?? "", HOME: join(folder, "home"), TMPDIR: folder }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (chunk: Buffer) => void (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => void (output += chunk.toString()));
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  const base = `http://127.0.0.1:${port}`;
  const management = async (path: string): Promise<unknown> => {
    const response = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${managementKey}` }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`${path} answered ${response.status}`);
    return response.json();
  };
  try {
    log(`scratch Provimux on 127.0.0.1:${port}, folder ${folder}`);
    const deadline = Date.now() + timeoutMs;
    let figures_answer: GatewayAnswers["figures_answer"] | undefined;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`the gateway stopped: ${output.slice(-2000)}`);
      try {
        const answer = (await management("/v8/management/provimux/figures?all=true")) as GatewayAnswers["figures_answer"];
        if (answer.figures?.state === "held" && Object.keys(answer.figures.entries).length > 0) {
          figures_answer = answer;
          break;
        }
      } catch {
        // Not listening yet.
      }
      await sleep(1000);
    }
    if (!figures_answer) throw new Error(`the gateway held no figures after ${timeoutMs / 1000} s: ${output.slice(-2000)}`);
    const model_definitions: GatewayAnswers["model_definitions"] = {};
    for (const channel of CATALOG_CHANNELS) {
      const answer = (await management(`/v8/management/routing/model-definitions/${channel}`)) as { models?: Array<Record<string, unknown>> };
      model_definitions[channel] = answer.models ?? [];
    }
    const line = output.split("\n").find((one) => one.startsWith("Provimux Version:")) ?? null;
    return { figures_answer, model_definitions, gateway: { version: line?.match(/Version: (\S+)/)?.[1] ?? null, commit: line?.match(/Commit: (\S+?),/)?.[1] ?? null } };
  } finally {
    child.kill("SIGTERM");
    await Promise.race([exited, sleep(15_000)]);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    rmSync(folder, { recursive: true, force: true });
  }
}

/** A saved answer (--figures): what this check saves, or the management API's answer alone (no catalog then). */
export function loadGatewayAnswers(path: string): GatewayAnswers {
  const value = JSON.parse(readFileSync(path, "utf8")) as Partial<GatewayAnswers> & { figures?: Figures };
  if (value.figures_answer) return { figures_answer: value.figures_answer, model_definitions: value.model_definitions ?? {}, gateway: value.gateway ?? { version: null, commit: null } };
  if (value.figures) return { figures_answer: { figures: value.figures }, model_definitions: {}, gateway: { version: null, commit: null } };
  throw new Error(`${path} holds no figures`);
}
