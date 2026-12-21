// Builds the single atomic GET /api/v3/planning document for groundtruth/harness/plan.py & weekly.py.
// Replaces 78 paginated/sharded v2 requests with one snapshot-consistent file.
import type { z } from "zod";
import {
  Day,
  PlanningResponse,
  type PlanningComparison,
  type PlanningEntry,
  type PlanningListingRow,
  type PlanningProvider,
  type PlanningResponseJSON,
  type Snapshot,
} from "./contract.ts";
import { listedBeyondPi } from "../listings.ts";
import type { Comparison, InternalProviderReadingsJSON, InternalReadingJSON } from "./internal-contract.ts";
import { writePrice } from "./pricing.ts";
import { select } from "./select.ts";

function parseDay(value: string | null): string | undefined {
  if (typeof value !== "string" || value.length < 10) return undefined;
  const candidate = value.slice(0, 10);
  return Day.safeParse(candidate).success ? candidate : undefined;
}

function projectComparison(c: z.infer<typeof Comparison> | undefined): z.infer<typeof PlanningComparison> | undefined {
  if (!c) return undefined;
  const out: z.infer<typeof PlanningComparison> = {};
  if (c.documented !== null) out.documented = c.documented;
  if (c.status !== null) out.status = c.status;
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * One entry as groundtruth's plan reads it. Nothing of Pi's catalog: a limit or a price only Pi states is left out, so
 * Pi never gives the plan a value it would take as documented, nor a price that orders the night.
 */
function projectEntry(reading: InternalReadingJSON, generatedAt: string): z.infer<typeof PlanningEntry> {
  const shortId = reading.cache.short_profile;
  const shortProfile = shortId !== null ? reading.cache.profiles[shortId] : undefined;
  const facts = {
    at: generatedAt,
    api: reading.recommended_api ?? undefined,
    service_tier: "standard",
    batch: false,
    input_tokens: 0,
    region: "global",
    cache_hint: "none",
    billing_mode: reading.access === "subscription" ? "included" : undefined,
    ...(reading.provider === "alibaba" || reading.provider === "alibaba-cn" ? { request_option: "cache:implicit" } : {}),
  };
  const rates = reading.pricing.stamp.source === "pi.dev" || reading.pricing.stamp.source === "litellm" ? [] : reading.pricing.rates.text;
  const priceIn = select(rates, facts, (card) => card?.input ?? null);
  const priceOut = select(rates, facts, (card) => card?.output ?? null);
  const priceWrite = select(rates, facts, (card) =>
    shortId === null ? (card?.cache_write["*"] ?? null) : writePrice(card, shortId),
  );

  const out: z.infer<typeof PlanningEntry> = { model: reading.model };
  if (reading.type !== null) out.type = reading.type;
  if (reading.release_date !== null) out.release_date = reading.release_date;
  if (reading.canonical_id !== null) out.canonical_id = reading.canonical_id;
  if (priceIn !== null) out.price_in = priceIn;
  if (priceOut !== null) out.price_out = priceOut;
  if (priceWrite !== null) out.price_write = priceWrite;
  if (reading.limits.context !== null) out.context = reading.limits.context;
  if (reading.limits.input_cap !== null) out.input_cap = reading.limits.input_cap;
  if (reading.limits.max_output !== null && reading.limit_notes.max_output.source !== "pi.dev" && reading.limit_notes.max_output.source !== "litellm") out.max_output = reading.limits.max_output;
  const window = projectComparison(reading.comparison.input_window);
  if (window) out.window = window;
  const cache = projectComparison(shortProfile?.documented);
  if (cache) out.cache = cache;
  return out;
}

/** A provider's listing as groundtruth's plan reads it, without the models only Pi's catalog lists. */
function projectListing(doc: InternalProviderReadingsJSON): z.infer<typeof PlanningListingRow>[] {
  const offers = doc.readings.flatMap((reading) => reading.offers)
    .filter((offer) => listedBeyondPi(offer.listed_by))
    .sort((a, b) => a.position - b.position);
  return offers.map((offer) => {
    const out: z.infer<typeof PlanningListingRow> = { id: offer.id };
    const released = parseDay(offer.released);
    if (released !== undefined) out.released = released;
    if (offer.canonical !== null) out.canonical = offer.canonical;
    if (offer.owner !== null) out.owner = offer.owner;
    if (offer.removed_on !== null) out.removed_on = offer.removed_on;
    return out;
  });
}

/** Build the single atomic `/api/v3/planning` response from internal provider readings. */
export function buildPlanning(
  snapshot: z.infer<typeof Snapshot>,
  providers: Iterable<InternalProviderReadingsJSON>,
): PlanningResponseJSON {
  const sorted = [...providers].sort((a, b) => (a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : 0));
  const outProviders: z.infer<typeof PlanningProvider>[] = sorted.map((doc) => ({
    provider: doc.provider,
    entries: doc.readings
      .filter((reading) => reading.entry)
      .map((reading) => projectEntry(reading, snapshot.generated_at)),
    listing: projectListing(doc),
  }));
  return PlanningResponse.parse({
    meta: snapshot,
    data: { providers: outProviders },
  });
}
