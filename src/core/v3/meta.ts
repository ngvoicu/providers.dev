import type { z } from "zod";
import type { Listing } from "../listings.ts";
import type { PiProvider } from "../pi-providers.ts";
import type { Meta as PublishedMeta } from "../schema.ts";
import { Meta, type ProviderHeader } from "./contract.ts";

export interface LitellmSourceHealth {
  ok: boolean;
  fetched_at: string | null;
  checked_at: string | null;
  commit?: string | null;
}

export function buildMeta(
  old: PublishedMeta,
  providers: readonly string[],
  listings: readonly Listing[],
  pi: readonly PiProvider[],
  providerHeaders: readonly z.infer<typeof ProviderHeader>[],
  evaluatedEntries?: number,
  litellm?: LitellmSourceHealth,
): z.infer<typeof Meta> {
  const counts = {
    entries: old.counts.entries,
    providers: old.counts.providers,
    models: old.counts.models,
    evaluated_entries: evaluatedEntries ?? old.counts.evaluated_entries,
    corrected_entries: old.counts.corrected_entries,
    added_providers: old.counts.added_providers,
    cache_evaluations: old.counts.cache_evaluations,
    limit_evaluations: old.counts.limit_evaluations,
  };
  const hasIssue = (code: string, target?: string): boolean =>
    old.issues.some((item) => item.code === code && (target === undefined || item.target === target));
  const sources = {
    models: {
      ok: old.sync.last_attempt_ok === true,
      fetched_at: old.upstream.fetched_at,
      checked_at: old.upstream.checked_at,
      commit: old.upstream.commit,
    },
    pi: {
      ok: old.pi.sync.last_attempt_ok !== false,
      fetched_at: old.pi.snapshot?.fetched_at ?? null,
      checked_at: old.pi.snapshot?.checked_at ?? null,
    },
    listed: {
      ok: old.listings.sync.last_attempt_ok !== false,
      fetched_at: old.listings.fetched_at,
      checked_at: old.listings.checked_at,
    },
    measurements: {
      ok: true,
      ...(old.measurements
        ? { fetched_at: old.measurements.fetched_at, checked_at: old.measurements.checked_at }
        : {}),
    },
    workday: {
      ok: !hasIssue("workday-sync-failed"),
    },
    provider_docs: {
      ok: !hasIssue("provider-docs-unreadable", "data/sources/provider-docs.json"),
    },
    litellm: litellm
      ? {
          ok: litellm.ok,
          fetched_at: litellm.fetched_at,
          checked_at: litellm.checked_at,
          ...(litellm.commit !== undefined ? { commit: litellm.commit } : {}),
        }
      : {
          ok: !hasIssue("litellm-sync-failed"),
          fetched_at: null,
          checked_at: null,
        },
  };
  return Meta.parse({
    contract_version: 3,
    dataset_version: old.dataset_version,
    generated_at: old.generated_at,
    counts,
    sources,
    directory: {
      providers: [...new Set([...providers, ...listings.map(({ provider }) => provider)])].sort(),
      pi_routes: pi.map(({ pi_provider, api_key, login }) => ({
        pi_provider,
        api_key: api_key?.providers ?? null,
        login: login?.providers ?? null,
      })),
    },
    providers: [...providerHeaders].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  });
}
