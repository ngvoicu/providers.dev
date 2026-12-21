// Reviewed generic API-key host assignments (`meta.providers[].api_key_hosts`):
// strict public lowercase hostname validation, pre-normalization HTTPS origin checking (rejecting explicit :443,
// userinfo, non-default ports, HTTP, private/reserved/placeholder/IDN/native names), and cross-catalog ownership
// resolution across raw upstream, pre-exclusion, and final effective model API base URLs.
// Pure: zero filesystem, network, DNS, or clock access.
import { isObject } from "../merge.ts";
import type { CatalogBefore } from "../resolve/types.ts";
import { ext, type ApiKeyHostsFile, type Catalog, type UpstreamCatalog } from "../schema.ts";

/** Syntax pattern for exact lowercase public ASCII DNS hostnames (no scheme, port, path, IP, or wildcard). */
export const API_KEY_HOST_PATTERN =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const MAX_HOST_LENGTH = 253;

/** Special-use, local, private, or placeholder TLDs excluded from public API-key hostnames. */
const RESERVED_TLDS: ReadonlySet<string> = new Set([
  "alt",
  "arpa",
  "corp",
  "example",
  "home",
  "internal",
  "intranet",
  "invalid",
  "lan",
  "local",
  "localdomain",
  "localhost",
  "private",
  "test",
]);

/** RFC 2606 reserved example second-level domains excluded from public API-key hostnames. */
const RESERVED_DOMAINS: ReadonlySet<string> = new Set([
  "example.com",
  "example.edu",
  "example.net",
  "example.org",
]);

/** Exact native/first-party signer hosts owned by dedicated gateway executors (never generic API-key hosts). */
export const PROTECTED_NATIVE_HOSTS: ReadonlySet<string> = new Set([
  "aiplatform.googleapis.com",
  "api.anthropic.com",
  "api.githubcopilot.com",
  "api.meta.ai",
  "api.openai.com",
  "api.x.ai",
  "chatgpt.com",
  "cloudcode-pa.googleapis.com",
  "daily-cloudcode-pa.googleapis.com",
  "daily-cloudcode-pa.sandbox.googleapis.com",
  "generativelanguage.googleapis.com",
  "server.codeium.com",
]);

/** Key-bearing chat/responses operations that substantiate generic API-key host ownership in the effective catalog. */
const KEY_OPERATIONS: ReadonlySet<string> = new Set(["chat-completions", "responses"]);

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** True when `host` matches a native/protected gateway family (exact host or Vertex/Copilot suffix). */
export function isProtectedNativeHost(host: string): boolean {
  if (PROTECTED_NATIVE_HOSTS.has(host)) return true;
  if (host.endsWith(".githubcopilot.com")) return true;
  if (host.endsWith("-aiplatform.googleapis.com") || host.endsWith(".aiplatform.googleapis.com")) return true;
  if (host.startsWith("aiplatform.") && host.endsWith(".rep.googleapis.com")) {
    const loc = host.slice("aiplatform.".length, -".rep.googleapis.com".length);
    if (loc.length > 0 && !loc.includes(".")) return true;
  }
  return false;
}

/**
 * Strict validation for an exact public lowercase ASCII API-key hostname beyond syntax regex alone:
 * rejects >253 chars, malformed labels, punycode/IDN lookalikes (`xn--`), private/reserved/placeholder TLDs and
 * domains, IPs, wildcards, ports, URLs, and protected native provider hosts.
 */
export function isPublicApiKeyHost(host: string): boolean {
  if (host.length === 0 || host.length > MAX_HOST_LENGTH) return false;
  if (!API_KEY_HOST_PATTERN.test(host)) return false;
  const labels = host.split(".");
  if (labels.some((label) => label.startsWith("xn--"))) return false;
  const tld = labels[labels.length - 1]!;
  if (RESERVED_TLDS.has(tld)) return false;
  const registrable = `${labels[labels.length - 2]!}.${tld}`;
  if (RESERVED_DOMAINS.has(registrable)) return false;
  if (isProtectedNativeHost(host)) return false;
  return true;
}

export type OriginCheck = { ok: true; host: string } | { ok: false; reason: string };

/**
 * Validate a raw catalog origin URL BEFORE URL normalization so explicit `:443`, uppercase schemes/hosts, userinfo,
 * trailing dots, queries, fragments, non-HTTPS schemes, and non-public hosts are rejected rather than silently erased.
 */
export function parseStrictHttpsOrigin(raw: string): OriginCheck {
  if (raw.length === 0 || raw !== raw.trim()) return { ok: false, reason: "empty or padded origin" };
  if (!raw.startsWith("https://")) return { ok: false, reason: "origin must use lowercase https:// scheme" };
  if (/[?#\s]/.test(raw)) return { ok: false, reason: "origin must not contain query, fragment, or whitespace" };
  const afterScheme = raw.slice("https://".length);
  const slash = afterScheme.indexOf("/");
  const authority = slash === -1 ? afterScheme : afterScheme.slice(0, slash);
  if (authority.length === 0) return { ok: false, reason: "missing host authority" };
  if (authority.includes("@")) return { ok: false, reason: "origin must not contain userinfo" };
  if (authority.includes(":")) return { ok: false, reason: "origin must not specify an explicit port (including :443)" };
  if (authority.endsWith(".")) return { ok: false, reason: "origin host must not have a trailing dot" };
  if (!isPublicApiKeyHost(authority)) return { ok: false, reason: `host ${authority} is not a valid public API-key hostname` };
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: "origin is not a valid URL" };
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.hostname !== authority ||
    parsed.port !== "" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    return { ok: false, reason: "origin changed under URL normalization" };
  }
  return { ok: true, host: authority };
}

/** Lenient hostname extractor for cross-catalog collision detection (catches collisions even across HTTP/:443/casing). */
function collisionHostOf(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
    return host.length > 0 ? host : null;
  } catch {
    return null;
  }
}

export interface HostOwnershipIndex {
  /** Normalized hostname -> every provider claiming it across raw upstream, pre-exclusion, and final effective catalogs. */
  allOwners: Map<string, Set<string>>;
  /** Final effective catalog provider -> hostname -> strict valid key-operation URLs vs invalid origin reasons. */
  effectiveKeyOrigins: Map<string, Map<string, { valid: Set<string>; invalid: string[] }>>;
}

/** Compute host ownership once across raw upstream, pre-exclusion (`before`), and final effective (`catalog`) URLs. */
export function collectCrossCatalogHostOwners(input: {
  upstream: UpstreamCatalog;
  before: CatalogBefore;
  catalog: Catalog;
}): HostOwnershipIndex {
  const allOwners = new Map<string, Set<string>>();
  const effectiveKeyOrigins = new Map<string, Map<string, { valid: Set<string>; invalid: string[] }>>();

  const recordOwner = (provider: string, rawUrl: string): string | null => {
    const host = collisionHostOf(rawUrl);
    if (host === null) return null;
    const owners = allOwners.get(host) ?? new Set<string>();
    owners.add(provider);
    allOwners.set(host, owners);
    return host;
  };

  // 1. Raw upstream (provider-level `api` plus every model's API endpoint `base_url`).
  for (const [providerId, provider] of Object.entries(input.upstream)) {
    if (typeof provider.api === "string" && provider.api.length > 0) recordOwner(providerId, provider.api);
    for (const model of Object.values(provider.models)) {
      if (!isObject(model.api)) continue;
      for (const endpoint of Object.values(model.api)) {
        if (isObject(endpoint) && typeof endpoint.base_url === "string") {
          recordOwner(providerId, endpoint.base_url);
        }
      }
    }
  }

  // 2. Pre-exclusion catalog (`before`, including plans and later-excluded models).
  for (const entry of input.before.entries) {
    for (const rawUrl of entry.base_urls) recordOwner(entry.provider, rawUrl);
  }

  // 3. Final effective catalog (`catalog`): record ownership (including authored provider-level `api`) AND strict
  // key-operation HTTPS origin evidence.
  for (const [providerId, provider] of Object.entries(input.catalog)) {
    if (typeof provider.api === "string" && provider.api.length > 0) recordOwner(providerId, provider.api);
    const providerOrigins = effectiveKeyOrigins.get(providerId) ?? new Map<string, { valid: Set<string>; invalid: string[] }>();
    for (const model of Object.values(provider.models)) {
      if (!isObject(model.api)) continue;
      for (const [apiName, endpoint] of Object.entries(model.api)) {
        if (!isObject(endpoint) || typeof endpoint.base_url !== "string") continue;
        const rawUrl = endpoint.base_url;
        const parsedHost = recordOwner(providerId, rawUrl);
        if (!KEY_OPERATIONS.has(apiName) || parsedHost === null) continue;
        const bucket = providerOrigins.get(parsedHost) ?? { valid: new Set<string>(), invalid: [] };
        const checked = parseStrictHttpsOrigin(rawUrl);
        if (checked.ok) bucket.valid.add(rawUrl);
        else bucket.invalid.push(`${model.id}.${apiName} (${rawUrl}): ${checked.reason}`);
        providerOrigins.set(parsedHost, bucket);
      }
    }
    effectiveKeyOrigins.set(providerId, providerOrigins);
  }

  return { allOwners, effectiveKeyOrigins };
}

export interface ResolveApiKeyHostsResult {
  /** Immutable sorted `provider -> sorted api_key_hosts[]` map; unmapped providers omitted. */
  hosts: ReadonlyMap<string, readonly string[]>;
  /** Fatal validation errors (conflicts, protected names, lost evidence, non-api access, or missing membership). */
  errors: string[];
  /** Cross-catalog ownership index used to resolve and audit the assignments. */
  ownership: HostOwnershipIndex;
}

/**
 * Validate and resolve the reviewed generic API-key host assignments against cross-catalog ownership.
 * Fail-closed on any conflict, protected/native host, invalid raw origin, lost evidence, non-API access,
 * or missing provider/directory membership. Unreviewed hosts are omitted; never silently changes owners.
 */
export function resolveApiKeyHosts(input: {
  assignments: ApiKeyHostsFile | undefined;
  upstream: UpstreamCatalog;
  before: CatalogBefore;
  catalog: Catalog;
  directoryProviders: ReadonlySet<string>;
}): ResolveApiKeyHostsResult {
  const ownership = collectCrossCatalogHostOwners({
    upstream: input.upstream,
    before: input.before,
    catalog: input.catalog,
  });
  const errors: string[] = [];
  const hosts = new Map<string, readonly string[]>();

  if (!input.assignments) return { hosts, errors, ownership };

  const claimedBy = new Map<string, string>();

  for (const owner of Object.keys(input.assignments).sort(compareAscii)) {
    const assignment = input.assignments[owner]!;
    const provider = input.catalog[owner];
    if (!provider) {
      errors.push(`api-key-hosts: provider ${owner} is not in the published catalog headers.`);
      continue;
    }
    if (!input.directoryProviders.has(owner)) {
      errors.push(`api-key-hosts: provider ${owner} is not in meta.directory.providers.`);
      continue;
    }
    const providerAccess = isObject(provider.providers_dev) ? provider.providers_dev.access : undefined;
    if (providerAccess !== "api") {
      errors.push(`api-key-hosts: provider ${owner} has access ${JSON.stringify(providerAccess)}, expected "api".`);
      continue;
    }
    const hasApiModel = Object.values(provider.models).some((model) => ext(model).access === "api");
    if (!hasApiModel) {
      errors.push(`api-key-hosts: provider ${owner} has no effective access:"api" entry.`);
      continue;
    }

    const ownerHosts: string[] = [];
    const seenForOwner = new Set<string>();

    for (const item of assignment.hosts) {
      const host = item.host;
      if (!isPublicApiKeyHost(host)) {
        errors.push(`api-key-hosts: ${owner}: host ${JSON.stringify(host)} is invalid, reserved, or protected.`);
        continue;
      }
      if (seenForOwner.has(host)) {
        errors.push(`api-key-hosts: ${owner}: duplicate host ${host}.`);
        continue;
      }
      seenForOwner.add(host);

      const priorOwner = claimedBy.get(host);
      if (priorOwner !== undefined) {
        errors.push(`api-key-hosts: host ${host} is assigned to both ${priorOwner} and ${owner}.`);
        continue;
      }
      claimedBy.set(host, owner);

      const catalogOwners = ownership.allOwners.get(host);
      const conflictingOwners = catalogOwners ? [...catalogOwners].filter((candidate) => candidate !== owner).sort(compareAscii) : [];
      if (conflictingOwners.length > 0) {
        errors.push(`api-key-hosts: ${owner}: host ${host} conflicts with other catalog provider(s): ${conflictingOwners.join(", ")}.`);
        continue;
      }

      if (item.alias) {
        if (!item.evidence || item.evidence.length === 0) {
          errors.push(`api-key-hosts: ${owner}: reviewed alias ${host} requires explicit evidence.`);
          continue;
        }
      } else {
        const evidence = ownership.effectiveKeyOrigins.get(owner)?.get(host);
        if (!evidence || evidence.valid.size === 0) {
          const invalidDetail = evidence && evidence.invalid.length > 0 ? ` (${evidence.invalid[0]})` : "";
          errors.push(`api-key-hosts: ${owner}: host ${host} lacks valid public HTTPS key-operation evidence in effective catalog${invalidDetail}.`);
          continue;
        }
        if (evidence.invalid.length > 0) {
          errors.push(`api-key-hosts: ${owner}: host ${host} has invalid raw origin in effective catalog (${evidence.invalid[0]}).`);
          continue;
        }
      }

      ownerHosts.push(host);
    }

    ownerHosts.sort(compareAscii);
    if (ownerHosts.length > 0) hosts.set(owner, ownerHosts);
  }

  return { hosts, errors, ownership };
}
