// The routes in scope and the situations of each, worked out from the data (docs/design/clients-read-as-is.md,
// section 6), so that an entry is checked on the day it is published.
import { entriesOf, splitRef, type Dataset, type GatewayAccount, type Route, type Situation } from "../reference-reader.ts";

/** Independent expected inventory of the seven login providers Provimux names (a request sent with a login's token). */
export const PROVIMUX_LOGIN_PROVIDERS = ["claude-subscription", "openai-codex", "github-copilot", "antigravity", "devin", "meta-subscription", "google-ai-ultra"] as const;
/** Independent expected inventory of the 13 API-key providers Provimux names and fetches from providers.dev (five native key routes and eight OpenAI-compatible key routes). */
export const PROVIMUX_KEY_PROVIDERS = ["anthropic", "openai", "google", "google-vertex", "xai", "openrouter", "deepseek", "moonshotai", "mistral", "groq", "cerebras", "fireworks-ai", "togetherai"] as const;
/**
 * What Provimux adds to a request on a login, by control id: on a Claude login, a 1-hour ttl on the cache markers that
 * carry none, on a conversation's ordinary turns while it presents the request as Claude Code's, and from 8.1.8-pmx.4
 * not while the account draws on usage credits.
 */
export const PROVIMUX_ADDS: Record<string, Record<string, string>> = { "claude-subscription": { "cache.retention": "1h" } };

export type Group = "pi_key" | "pi_login" | "provimux_login" | "provimux_key" | "fallback" | "no_entry";
export const GROUPS: readonly Group[] = ["pi_key", "pi_login", "provimux_login", "provimux_key", "fallback", "no_entry"];
export const GROUP_LABELS: Record<Group, string> = {
  pi_key: "Pi, key",
  pi_login: "Pi, login",
  provimux_login: "Provimux, login",
  provimux_key: "Provimux, key",
  fallback: "login + API fallback",
  no_entry: "no entry",
};

/**
 * The model a Pi provider's route is asked for in the unlisted case: an id made up so that providers.dev lists no
 * model by it, never one read from Pi's catalog.
 */
export const UNLISTED_PI_MODEL = "unlisted-fixture-model";

export interface Case { label: string; situation: Situation }
export interface CheckedRoute { id: string; group: Group; route: Route; cases: Case[] }

interface Summary {
  ref: string;
  provider: string;
  model: string;
  access: string;
  price_from: string | null;
  pi: { ref: string } | null;
  price_at_publication: { next_change: { at: string } | null; tiers?: Array<{ input_tokens_above: number }> };
  safe: { price: { source: string | null; sources: Array<{ source: string; tiers: Array<{ input_tokens_above: number }> | null }> } };
  request_controls: { items: Array<{ id: string; options: Array<{ value: unknown }> | null }> };
}
/** A Pi route of meta.directory.pi_routes, as the dataset's pi_providers lay it out (datasetFromV3). */
interface PiProvider { pi_provider: string; api_key: { providers: string[] } | null; login: { providers: string[] } | null }

/** One option of a request control, as the facts of a situation: a lifetime or a service tier, never both. */
type Option = Pick<Situation, "lifetime" | "service_tier">;

const account = (access: GatewayAccount["access"], ref: string | null, provider: string): GatewayAccount => ({ access, answered: ref ? [ref] : [], expected: null, adds: access === "login" ? (PROVIMUX_ADDS[provider] ?? {}) : {} });

/**
 * The situations the data of a route's entries distinguishes. First each fact varied alone from the base situation:
 * one token above each size threshold, each cache.retention and service_tier option, the date of each next change.
 * Then every threshold, at the threshold and one token above it, with no option and with each option alone. The
 * thresholds and options are those of every entry the route reaches. A lifetime is never asked with a service tier,
 * and a date only at no input with no option. A situation already there is not added again: a threshold of 0 is the
 * base situation, and one token above a threshold is the next threshold where they are adjacent.
 */
function casesOf(summaries: Summary[], at: string): Case[] {
  const base: Situation = { input_tokens: 0, lifetime: null, service_tier: null, at };
  const cases: Case[] = [];
  const labels = new Set<string>();
  const facts = new Set<string>();
  const add = (label: string, situation: Situation) => {
    const key = JSON.stringify([situation.input_tokens, situation.lifetime, situation.service_tier, situation.at]);
    if (labels.has(label) || facts.has(key)) return;
    labels.add(label);
    facts.add(key);
    cases.push({ label, situation });
  };
  add("base", base);
  const thresholds = new Set<number>();
  const options = new Map<string, Option>();
  for (const summary of summaries) {
    const statement = summary.safe.price.sources.find((one) => one.source === summary.safe.price.source);
    const tiers = summary.price_at_publication.tiers ?? statement?.tiers ?? [];
    for (const tier of [...tiers].sort((a, b) => a.input_tokens_above - b.input_tokens_above)) {
      thresholds.add(tier.input_tokens_above);
      add(`input > ${tier.input_tokens_above}`, { ...base, input_tokens: tier.input_tokens_above + 1 });
    }
    for (const control of summary.request_controls.items) {
      for (const option of control.options ?? []) {
        // A null value is no value: the base situation is that case.
        if (option.value === null) continue;
        const value = String(option.value);
        let label: string;
        let asked: Option;
        if (control.id === "cache.retention") [label, asked] = [`lifetime ${value}`, { lifetime: value, service_tier: null }];
        else if (control.id === "service_tier") [label, asked] = [`tier ${value}`, { lifetime: null, service_tier: value }];
        else continue;
        if (!options.has(label)) options.set(label, asked);
        add(label, { ...base, ...asked });
      }
    }
    const change = summary.price_at_publication.next_change;
    if (change) add(`at ${change.at}`, { ...base, at: change.at });
  }
  // Each threshold at its edge: with no option, then with each option alone.
  const sizes = [...thresholds].sort((a, b) => a - b);
  const prefixed: Array<[string, Option]> = [["", { lifetime: null, service_tier: null }], ...[...options].map(([label, asked]): [string, Option] => [`${label}, `, asked])];
  for (const [prefix, asked] of prefixed) {
    for (const size of sizes) {
      add(`${prefix}input = ${size}`, { ...base, ...asked, input_tokens: size });
      add(`${prefix}input > ${size}`, { ...base, ...asked, input_tokens: size + 1 });
    }
  }
  return cases;
}

/**
 * A Pi provider's route, by one way in, to UNLISTED_PI_MODEL. Throws where an entry has the id, or the route reaches an
 * entry or a listed model, since the case would then not be of a model providers.dev does not list.
 */
export function unlistedPiRoute(data: Dataset, kind: "pi_key" | "pi_login", piProvider: string): Extract<Route, { kind: "pi_key" | "pi_login" }> {
  const named = (data.summaries as Summary[]).find((one) => one.model === UNLISTED_PI_MODEL);
  if (named) throw new Error(`the entry ${named.ref} has the unlisted Pi model's id: it must be one no entry or listed model has`);
  const route = { kind, pi_provider: piProvider, pi_model: UNLISTED_PI_MODEL };
  const reached = entriesOf(data, route);
  if (reached.length > 0) throw new Error(`${piProvider}/${UNLISTED_PI_MODEL} (${kind}) reaches ${reached.join(", ")}: the unlisted Pi model's id must be one no entry or listed model has`);
  return route;
}

/** Every route in scope, with its cases; `only` keeps the routes whose entries or Pi provider it names (a provider or a ref). */
export function routesOf(data: Dataset, only?: string): CheckedRoute[] {
  const summaries = data.summaries as Summary[];
  const byRef = new Map(summaries.map((one) => [one.ref, one]));
  const byProvider = new Map<string, Summary[]>();
  for (const one of summaries) byProvider.set(one.provider, [...(byProvider.get(one.provider) ?? []), one]);
  const pi = data.pi_providers as PiProvider[];
  const at = (data.meta as { generated_at: string }).generated_at;
  const routes: CheckedRoute[] = [];
  const seen = new Set<string>();
  const push = (group: Group, id: string, route: Route) => {
    if (seen.has(`${group} ${id}`)) return;
    seen.add(`${group} ${id}`);
    const reached = entriesOf(data, route).map((ref) => byRef.get(ref)).filter((one): one is Summary => one !== undefined);
    routes.push({ id, group, route, cases: casesOf(reached, at) });
  };

  // Pi with a key: every entry with a Pi block at a provider its Pi provider's api_key names.
  for (const summary of summaries) {
    const split = summary.pi ? splitRef(summary.pi.ref) : null;
    if (!split) continue;
    const way = pi.find((one) => one.pi_provider === split.provider)?.api_key;
    if (way?.providers.includes(summary.provider)) push("pi_key", `${split.provider}/${split.model} (key)`, { kind: "pi_key", pi_provider: split.provider, pi_model: split.model });
  }
  // Pi with a login: every entry of a subscription provider a Pi provider's login names.
  for (const provider of pi) {
    for (const id of provider.login?.providers ?? []) {
      for (const summary of byProvider.get(id) ?? []) {
        if (summary.access !== "subscription") continue;
        const own = summary.pi ? splitRef(summary.pi.ref) : null;
        const model = own && own.provider === provider.pi_provider ? own.model : summary.model;
        push("pi_login", `${provider.pi_provider}/${model} (login)`, { kind: "pi_login", pi_provider: provider.pi_provider, pi_model: model });
      }
    }
  }
  // Provimux: a model whose one account's answers named the entry.
  for (const [group, providers, access] of [["provimux_login", PROVIMUX_LOGIN_PROVIDERS, "login"], ["provimux_key", PROVIMUX_KEY_PROVIDERS, "key"]] as const) {
    for (const id of providers) {
      for (const summary of byProvider.get(id) ?? []) push(group, summary.ref, { kind: "provimux", model: summary.model, accounts: [account(access, summary.ref, id)] });
    }
  }
  // One name, a login and its API fallback: the login entry and the API entry its price_from names, as two accounts.
  for (const id of PROVIMUX_LOGIN_PROVIDERS) {
    for (const summary of byProvider.get(id) ?? []) {
      if (summary.price_from && byRef.has(summary.price_from)) push("fallback", `${summary.ref} + ${summary.price_from}`, { kind: "provimux", model: summary.model, accounts: [account("login", summary.ref, id), account("key", summary.price_from, splitRef(summary.price_from)!.provider)] });
    }
  }
  // No entry, per kind: a model providers.dev does not list (one per Pi provider of the directory's Pi routes and way
  // in), and a gateway model whose accounts name no entry.
  for (const provider of pi) {
    for (const [kind, way] of [["pi_key", provider.api_key], ["pi_login", provider.login]] as const) {
      if (way) push("no_entry", `${provider.pi_provider}/${UNLISTED_PI_MODEL} (${kind === "pi_key" ? "key" : "login"}, no entry)`, unlistedPiRoute(data, kind, provider.pi_provider));
    }
  }
  for (const [providers, access] of [[PROVIMUX_LOGIN_PROVIDERS, "login"], [PROVIMUX_KEY_PROVIDERS, "key"]] as const) {
    for (const id of providers) {
      const first = [...(byProvider.get(id) ?? [])].sort((a, b) => (a.model < b.model ? -1 : 1))[0];
      if (first) push("no_entry", `${first.model} on a ${id} ${access} that names no entry`, { kind: "provimux", model: first.model, accounts: [account(access, null, id)] });
    }
    for (const id of providers.slice(0, 1)) push("no_entry", `${id}/check-clients-no-such-model (named, no summary)`, { kind: "provimux", model: "check-clients-no-such-model", accounts: [account(access, `${id}/check-clients-no-such-model`, id)] });
  }

  if (!only) return routes;
  return routes.filter((one) => {
    const refs = entriesOf(data, one.route);
    const piProvider = one.route.kind === "provimux" ? null : one.route.pi_provider;
    return refs.includes(only) || refs.some((ref) => splitRef(ref)?.provider === only) || piProvider === only || one.id.startsWith(`${only}/`);
  });
}

/** The subscription entries no route reaches. */
export function unreachedSubscriptions(data: Dataset, routes: CheckedRoute[]): string[] {
  const reached = new Set(routes.flatMap((one) => entriesOf(data, one.route)));
  return (data.summaries as Summary[]).filter((one) => one.access === "subscription" && !reached.has(one.ref)).map((one) => one.ref).sort();
}
