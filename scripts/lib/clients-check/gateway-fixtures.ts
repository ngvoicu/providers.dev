// Independent scratch account inventory, port policy, format-2 readings cache fixture, and scratch configuration
// builders for check:clients. Pure and self-contained: no subprocesses, sockets, or filesystem I/O.
import { join } from "node:path";

/** Ports the check never starts a gateway on: a gateway's usual port, and the site's local preview. */
export const REFUSED_PORTS: ReadonlySet<number> = new Set([8317, 8787]);

export function assertPortAllowed(port: number): void {
  if (REFUSED_PORTS.has(port)) throw new Error(`port ${port} is refused: the check never uses 8317 or 8787`);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`port ${port} is not a port`);
}

/** Primary Together base URL used in the default scratch inventory. */
export const TOGETHER_PRIMARY_BASE_URL = "https://api.together.xyz/v1";
/** Alternate Together base URL exercised in isolation by swapping only Together's base URL. */
export const TOGETHER_ALIAS_BASE_URL = "https://api.together.ai/v1";

/**
 * The made-up account of each providers.dev provider the gateway's map names: the gateway's provider and kind its row
 * carries (an OpenAI-compatible key's provider is `openai-compatible-<name>`), and how the account is made: an auth
 * file of a login's type, or a key in the configuration (`api-keys`) with its base URL. `choice`: Provimux's routing
 * leaves a choice on it (the variant, the effort, the route's id, the base URL or the route by alias is decided per
 * request), so it states no expected entry (D2; Provimux's answered-by.md 4.1). `vendorList`: a login whose models come
 * only from the vendor's own list, which a scratch gateway never fetches, so it lists none here. `loginFields`: what of
 * a signed-in login's file Provimux reads the account by, made up too: it takes a Claude login (and adds the 1-hour
 * cache lifetime to its requests) by its token's prefix, and pins a refresh or a summary to a ChatGPT login only where
 * its workspace is known.
 */
export interface ScratchAccount { row: { provider: string; kind: "oauth" | "apikey" }; login?: string; loginFields?: Record<string, string>; key?: { group: string; base?: string; compat?: boolean }; choice?: true; vendorList?: true }
export const SCRATCH_ACCOUNTS: Record<string, ScratchAccount> = {
  "claude-subscription": { row: { provider: "claude", kind: "oauth" }, login: "claude", loginFields: { access_token: "check-clients-sk-ant-oat-not-a-credential" } },
  "openai-codex": { row: { provider: "codex", kind: "oauth" }, login: "codex", loginFields: { account_id: "check-clients-not-a-workspace" } },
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
  togetherai: { row: { provider: "openai-compatible-togetherai", kind: "apikey" }, key: { group: "togetherai", base: TOGETHER_PRIMARY_BASE_URL, compat: true } },
};

/**
 * Isolated copy of a scratch account inventory with only `togetherai`'s base URL swapped to `api.together.ai`.
 * Replaces the single Together account in place (never adding a second account) so both aliases can be exercised with
 * the exact same model set, provider list, and row identity without creating pool or alias ambiguity.
 */
export function scratchAccountsWithTogetherAlias(
  accounts: Readonly<Record<string, ScratchAccount>> = SCRATCH_ACCOUNTS,
): Record<string, ScratchAccount> {
  const together = accounts.togetherai;
  if (!together?.key) throw new Error("scratch accounts inventory has no togetherai key account to swap");
  const copy: Record<string, ScratchAccount> = {};
  for (const [provider, account] of Object.entries(accounts)) {
    copy[provider] = {
      ...account,
      row: { ...account.row },
      ...(account.key ? { key: { ...account.key } } : {}),
    };
  }
  copy.togetherai = {
    ...copy.togetherai!,
    key: { ...together.key, base: TOGETHER_ALIAS_BASE_URL },
  };
  return copy;
}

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
  providersList: readonly string[] = PROVIMUX_READINGS_PROVIDERS,
): string {
  const directory = new Set(meta.directory.providers);
  const byProvider = new Map(readings.map((one) => [one.provider, one]));
  const snapshot = { contract_version: meta.contract_version, dataset_version: meta.dataset_version, generated_at: meta.generated_at };
  const providers: Record<string, { etag: null; body: unknown }> = {};
  for (const id of providersList) {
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
export function scratchLogins(sink: string, accounts: Readonly<Record<string, ScratchAccount>> = SCRATCH_ACCOUNTS): Record<string, string> {
  const files: Record<string, string> = {};
  for (const account of Object.values(accounts)) {
    if (!account.login) continue;
    files[`${account.login}.json`] = `${JSON.stringify({ type: account.login, email: `check-clients-${account.login}@example.invalid`, access_token: NOT_A_CREDENTIAL, refresh_token: NOT_A_CREDENTIAL, expired: "2099-01-01T00:00:00Z", proxy_url: sink, ...account.loginFields })}\n`;
  }
  return files;
}

/**
 * The made-up keys, as the configuration's `api-keys`. Each offers only the models written for it (fixed-models):
 * those providers.dev has entries of at its provider, as `keyModels` gives them, since its list would be the vendor's.
 * A key with none is left out.
 */
export function scratchKeys(
  sink: string,
  keyModels: Record<string, string[]>,
  accounts: Readonly<Record<string, ScratchAccount>> = SCRATCH_ACCOUNTS,
): string {
  const lines = ["api-keys:"];
  const compat: string[] = [];
  for (const [provider, account] of Object.entries(accounts)) {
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
export function scratchOffering(
  keyModels: Record<string, string[]>,
  accounts: Readonly<Record<string, ScratchAccount>> = SCRATCH_ACCOUNTS,
): ScratchAccount["row"][] {
  return Object.entries(accounts).filter(([provider, account]) => (account.login ? !account.vendorList : (keyModels[provider] ?? []).length > 0)).map(([, account]) => account.row);
}

/**
 * The configuration of the scratch gateway: no account, no file outside its folder, answered-by on (a forecast needs
 * the account's marker), no management key, providers.dev's lists for its login types on, as a user's gateway has them,
 * and the made-up Google AI Ultra OAuth client its executor needs to be on (used for no sign-in: the login's file is
 * made up too).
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
