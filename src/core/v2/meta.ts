import type { z } from "zod";
import type { Listing } from "../listings.ts";
import type { PiProvider } from "../pi-providers.ts";
import type { Meta as PublishedMeta } from "../schema.ts";
import { Meta } from "./contract.ts";

export function buildMeta(
  old: PublishedMeta,
  providers: readonly string[],
  listings: readonly Listing[],
  pi: readonly PiProvider[],
  evaluatedEntries?: number,
): z.infer<typeof Meta> {
  const { api_version: _apiVersion, upstream_schema: _upstreamSchema, ...published } = old;
  return Meta.parse({
    ...published,
    counts: evaluatedEntries === undefined ? published.counts : { ...published.counts, evaluated_entries: evaluatedEntries },
    contract_version: 2,
    directory: {
      providers: [...new Set([...providers, ...listings.map(({ provider }) => provider)])].sort(),
      pi_routes: pi.map(({ pi_provider, api_key, login }) => ({
        pi_provider, api_key: api_key?.providers ?? null, login: login?.providers ?? null,
      })),
    },
  });
}
