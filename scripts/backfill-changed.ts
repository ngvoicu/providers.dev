import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  advanceChangedLedger,
  canonicalPiModel,
  canonicalUpstreamModel,
  ChangedItem,
  ChangedLedger,
  changedLedgerText,
  emptyChangedLedger,
  type ChangedLedger as ChangedLedgerType,
} from "../src/core/changed.ts";
import {
  canonicalLitellmModel,
  litellmModelsByProvider,
  validateLitellmSnapshot,
} from "../src/core/litellm.ts";
import { ROOT, sha256, writeFileAtomic } from "./lib/files.ts";

type Canonicalize = (model: unknown) => string;

interface Source {
  name: "models.dev" | "pi.dev";
  directory: "data/upstream" | "data/pi";
  canonicalize: Canonicalize;
}

const SOURCES: readonly Source[] = [
  { name: "models.dev", directory: "data/upstream", canonicalize: canonicalUpstreamModel },
  { name: "pi.dev", directory: "data/pi", canonicalize: canonicalPiModel },
];

interface HistoryFile {
  oid: string;
}

interface HistoryCommit {
  hash: string;
  files: HistoryFile[];
}

interface CatRequest {
  spec: string;
  kind: "meta" | "provider";
  commit: HistoryCommit;
}

const byCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function dayFromMeta(value: unknown, source: Source, commit: string): string {
  const fetchedAt = value !== null && typeof value === "object" ? (value as { fetched_at?: unknown }).fetched_at : undefined;
  const day = typeof fetchedAt === "string" ? fetchedAt.slice(0, 10) : "";
  try {
    return ChangedItem.shape.changed.parse(day);
  } catch {
    throw new Error(`${source.name} ${commit}: meta.json has no valid fetched_at day`);
  }
}

function providerFromJson(text: string, description: string): { id: string; models: Record<string, unknown> } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${description} is not JSON`);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(`${description} is not a provider object`);
  const { id, models } = value as { id?: unknown; models?: unknown };
  if (typeof id !== "string" || id.length === 0) throw new Error(`${description} has no provider id`);
  if (models === null || typeof models !== "object" || Array.isArray(models)) throw new Error(`${description} has no models object`);
  return { id, models: models as Record<string, unknown> };
}

function historyOf(source: Source): HistoryCommit[] {
  const result = spawnSync(
    "git",
    ["log", "--reverse", "--first-parent", "-m", "--raw", "--no-abbrev", "--no-renames", "--format=COMMIT %H %aI", "--", `${source.directory}/providers`],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git log for ${source.name} failed: ${result.stderr.trim()}`);

  const commits: HistoryCommit[] = [];
  let current: HistoryCommit | undefined;
  for (const line of result.stdout.split("\n")) {
    const marker = /^COMMIT ([0-9a-f]{40}) /.exec(line);
    if (marker) {
      current = { hash: marker[1]!, files: [] };
      commits.push(current);
      continue;
    }
    if (!line.startsWith(":")) continue;
    const raw = /^:\d{6} \d{6} [0-9a-f]{40} ([0-9a-f]{40}) ([A-Z][0-9]*)\t(.+)$/.exec(line);
    if (!raw) throw new Error(`cannot read git log line for ${source.name}: ${line}`);
    const oid = raw[1]!;
    const status = raw[2]!;
    const path = raw[3]!;
    if (!current) throw new Error(`git log for ${source.name} listed a file before its commit`);
    if (status === "D" || !path.startsWith(`${source.directory}/providers/`) || !path.endsWith(".json")) continue;
    current.files.push({ oid });
  }
  return commits.filter((commit) => commit.files.length > 0);
}

/**
 * Reads requested git objects in order without buffering the history's provider snapshots.
 * `git cat-file --batch` places one header and one newline after each blob.
 */
async function catFileBatch(requests: readonly CatRequest[], consume: (request: CatRequest, text: string) => void): Promise<void> {
  const child = spawn("git", ["cat-file", "--batch"], { cwd: ROOT, stdio: ["pipe", "pipe", "pipe"] });
  if (!child.stdin || !child.stdout || !child.stderr) throw new Error("could not start git cat-file");

  const stderr: Buffer[] = [];
  child.stderr.on("data", (chunk: Buffer) => stderr.push(Buffer.from(chunk)));
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve(code));
  });

  child.stdin.end(`${requests.map(({ spec }) => spec).join("\n")}\n`);
  let pending = Buffer.alloc(0);
  let index = 0;
  const consumeAvailable = (): void => {
    for (;;) {
      const newline = pending.indexOf(0x0a);
      if (newline < 0) return;
      const header = pending.subarray(0, newline).toString("utf8");
      const match = /^[0-9a-f]{40} blob (\d+)$/.exec(header);
      if (!match) {
        const request = requests[index];
        throw new Error(`git cat-file could not read ${request?.spec ?? "an unexpected object"}: ${header}`);
      }
      const size = Number(match[1]);
      const end = newline + 1 + size;
      if (pending.length < end + 1) return;
      if (pending[end] !== 0x0a) throw new Error("git cat-file did not delimit a blob");
      const request = requests[index];
      if (!request) throw new Error("git cat-file returned more blobs than requested");
      consume(request, pending.subarray(newline + 1, end).toString("utf8"));
      index += 1;
      pending = pending.subarray(end + 1);
    }
  };

  try {
    for await (const chunk of child.stdout) {
      pending = pending.length === 0 ? Buffer.from(chunk) : Buffer.concat([pending, Buffer.from(chunk)]);
      consumeAvailable();
    }
    const code = await exited;
    if (code !== 0) throw new Error(`git cat-file failed: ${Buffer.concat(stderr).toString("utf8").trim()}`);
  } catch (error) {
    child.kill();
    await exited.catch(() => undefined);
    throw error;
  }
  if (pending.length !== 0 || index !== requests.length) throw new Error(`git cat-file returned ${index} of ${requests.length} requested blobs`);
}

async function backfill(source: Source): Promise<ChangedLedgerType> {
  const commits = historyOf(source);
  if (commits.length === 0) throw new Error(`no ${source.name} provider history found`);

  const requests: CatRequest[] = [];
  for (const commit of commits) {
    // Always ask the commit tree for meta.json: a provider-only housekeeping commit
    // can retain the preceding snapshot's meta blob but still needs its fetched day.
    requests.push({ spec: `${commit.hash}:${source.directory}/meta.json`, kind: "meta", commit });
    for (const file of commit.files) requests.push({ spec: file.oid, kind: "provider", commit });
  }

  let ledger = emptyChangedLedger();
  const days = new Map<HistoryCommit, string>();
  await catFileBatch(requests, (request, text) => {
    if (request.kind === "meta") {
      let meta: unknown;
      try {
        meta = JSON.parse(text);
      } catch {
        throw new Error(`${source.name} ${request.commit.hash}: meta.json is not JSON`);
      }
      days.set(request.commit, dayFromMeta(meta, source, request.commit.hash));
      return;
    }

    const day = days.get(request.commit);
    if (!day) throw new Error(`${source.name} ${request.commit.hash}: provider appeared before meta.json`);
    const provider = providerFromJson(text, `${source.name} ${request.commit.hash}`);
    ledger = advanceChangedLedger(ledger, { [provider.id]: provider.models }, day, source.canonicalize, sha256);
  });
  return ledger;
}

function rowsOf(rootDir: string, source: Source): { ledger: ChangedLedgerType; providers: { id: string; models: Record<string, unknown> }[]; day: string } {
  const directory = join(rootDir, source.directory);
  const ledger = ChangedLedger.parse(JSON.parse(readFileSync(join(directory, "changed.json"), "utf8")));
  const meta = JSON.parse(readFileSync(join(directory, "meta.json"), "utf8")) as unknown;
  const day = dayFromMeta(meta, source, "working tree");
  const providers = readdirSync(join(directory, "providers"))
    .filter((file) => file.endsWith(".json"))
    .sort(byCodeUnits)
    .map((file) => providerFromJson(readFileSync(join(directory, "providers", file), "utf8"), `${source.name} providers/${file}`));
  return { ledger, providers, day };
}

function checkSource(rootDir: string, source: Source): { providers: number; entries: number } {
  const { ledger, providers, day } = rowsOf(rootDir, source);
  for (const [ref, item] of Object.entries(ledger.entries)) {
    if (item.changed > day) throw new Error(`${source.name} ledger entry ${ref} has a date after ${day}`);
  }
  for (const [id, item] of Object.entries(ledger.providers)) {
    if (item.changed > day) throw new Error(`${source.name} ledger provider ${id} has a date after ${day}`);
  }

  for (const provider of providers) {
    const ids = Object.keys(provider.models).sort(byCodeUnits);
    const digests: [string, string][] = [];
    for (const modelId of ids) {
      const ref = `${provider.id}/${modelId}`;
      const row = ledger.entries[ref];
      if (!row) throw new Error(`${source.name} ledger has no entry for ${ref}`);
      const digest = sha256(source.canonicalize(provider.models[modelId])).slice(0, 16);
      if (row.sha256 !== digest) throw new Error(`${source.name} ledger hash does not match ${ref}`);
      digests.push([modelId, digest]);
    }
    const row = ledger.providers[provider.id];
    if (!row) throw new Error(`${source.name} ledger has no provider for ${provider.id}`);
    const digest = sha256(JSON.stringify(digests)).slice(0, 16);
    if (row.sha256 !== digest) throw new Error(`${source.name} ledger provider hash does not match ${provider.id}`);
  }
  return { providers: providers.length, entries: providers.reduce((count, provider) => count + Object.keys(provider.models).length, 0) };
}

async function writeLedgers(): Promise<void> {
  for (const source of SOURCES) {
    const ledger = await backfill(source);
    writeFileAtomic(join(ROOT, source.directory, "changed.json"), changedLedgerText(ledger));
    console.log(`${source.name}: wrote ${Object.keys(ledger.providers).length} providers and ${Object.keys(ledger.entries).length} entries`);
  }
}

function checkLitellmLedger(rootDir: string): { providers: number; entries: number } | null {
  const sourcesDir = join(rootDir, "data", "sources");
  const snapshotPath = join(sourcesDir, "litellm.json");
  const ledgerPath = join(sourcesDir, "litellm-changed.json");
  const metaPath = join(sourcesDir, "litellm.meta.json");
  if (!existsSync(snapshotPath) && !existsSync(ledgerPath)) return null;
  if (!existsSync(snapshotPath) || !existsSync(ledgerPath) || !existsSync(metaPath)) {
    throw new Error("litellm source snapshot, meta, or changed ledger is missing");
  }
  const ledger = ChangedLedger.parse(JSON.parse(readFileSync(ledgerPath, "utf8")));
  const meta = JSON.parse(readFileSync(metaPath, "utf8")) as { fetched_at?: unknown };
  const day = ChangedItem.shape.changed.parse(typeof meta.fetched_at === "string" ? meta.fetched_at.slice(0, 10) : "");
  for (const [ref, item] of Object.entries(ledger.entries)) {
    if (item.changed > day) throw new Error(`litellm ledger entry ${ref} has a date after ${day}`);
  }
  for (const [id, item] of Object.entries(ledger.providers)) {
    if (item.changed > day) throw new Error(`litellm ledger provider ${id} has a date after ${day}`);
  }
  const validated = validateLitellmSnapshot(JSON.parse(readFileSync(snapshotPath, "utf8")));
  if (!validated.ok) throw new Error(`litellm snapshot is invalid: ${validated.reason}`);
  const byProvider = litellmModelsByProvider(validated.snapshot);
  const providerIds = Object.keys(byProvider).sort(byCodeUnits);
  let entryCount = 0;
  for (const providerId of providerIds) {
    const models = byProvider[providerId]!;
    const ids = Object.keys(models).sort(byCodeUnits);
    const digests: [string, string][] = [];
    for (const modelId of ids) {
      const ref = `${providerId}/${modelId}`;
      const row = ledger.entries[ref];
      if (!row) throw new Error(`litellm ledger has no entry for ${ref}`);
      const digest = sha256(canonicalLitellmModel(models[modelId])).slice(0, 16);
      if (row.sha256 !== digest) throw new Error(`litellm ledger hash does not match ${ref}`);
      digests.push([modelId, digest]);
      entryCount += 1;
    }
    const row = ledger.providers[providerId];
    if (!row) throw new Error(`litellm ledger has no provider for ${providerId}`);
    const digest = sha256(JSON.stringify(digests)).slice(0, 16);
    if (row.sha256 !== digest) throw new Error(`litellm ledger provider hash does not match ${providerId}`);
  }
  return { providers: providerIds.length, entries: entryCount };
}

export function checkLedgers(rootDir: string): void {
  for (const source of SOURCES) {
    if (!existsSync(join(rootDir, source.directory))) {
      if (source.directory === "data/pi") continue;
      throw new Error(`${source.name} source directory is absent`);
    }
    const checked = checkSource(rootDir, source);
    console.log(`${source.name}: ${checked.providers} current providers and ${checked.entries} current entries verified`);
  }
  const litellm = checkLitellmLedger(rootDir);
  if (litellm) {
    console.log(`litellm: ${litellm.providers} current providers and ${litellm.entries} current entries verified`);
  }
}

async function main(): Promise<void> {
  const mode = process.argv[2];
  if (mode === "--check" && process.argv.length === 3) {
    // Keep this branch free of any git command: CI's checkout is intentionally shallow.
    checkLedgers(ROOT);
    return;
  }
  if (mode === "--write" && process.argv.length === 3) {
    await writeLedgers();
    return;
  }
  throw new Error("Usage: node scripts/backfill-changed.ts --write|--check");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
