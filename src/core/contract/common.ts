import { z } from "zod";
import { HttpUrl } from "../http-url.ts";
import type { Provenance, PublishedEvidence, SourceDates } from "../schema.ts";

export const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const json = z.json();

export const SourceDatesSchema = z
  .strictObject({
    "models.dev": date.nullable(),
    "providers.dev": date.nullable(),
    "pi.dev": date.nullable(),
  })
  .describe("The per-source last-changed dates of one entry. A null key means that source has no record for the entry. Since 1.30.0.") satisfies z.ZodType<SourceDates>;

export const EvidenceSchema = z
  .strictObject({
    kind: z.enum(["documented", "measured", "listed"]).describe("documented = the provider says so. measured = providers.dev ran it. listed = the provider's own model list reports it."),
    url: HttpUrl,
    date: date.describe("When the source was read or the measurement taken."),
    note: z.string().nullable().describe("What the source says. Null = no note."),
  })
  .describe("A source for something providers.dev publishes.") satisfies z.ZodType<PublishedEvidence>;

/** The kind of a client (since 1.4.0). */
export const clientKind = z
  .enum(["direct", "own_client", "proxy"])
  .nullable()
  .describe("How the client reaches the provider: direct = plain requests sent straight to the provider; own_client = the vendor's own client; proxy = requests through a proxy, plain (groundtruth's probe) or made by Pi with pi-provimux. Which kind counts for a safe value depends on the entry and the quantity. On a measured limit: on an API-key entry direct only; on a login own_client, else direct, else proxy. On a measured cache lifetime there is no such order: on a login own_client, direct and proxy are pooled together, by request; on an API-key entry direct only. Null = the client has no kind, and its measurements feed no safe value. Since 1.4.0.");

export const chosen = z
  .boolean()
  .describe("True where the item is among the measurements the measured value of its quantity is worked out from, which is not to say that it gives that value: the value is the lowest among them. On a measured limit: the item is of the kind of client that gives that value (on an API-key entry direct; on a login own_client, else direct, else proxy), and within that kind the lowest value counts. On a measured cache lifetime: one of its evaluations is in an active pool of its profile, not retired from pooling: it counts, its client kind counts on the entry (on a login own_client, direct and proxy alike; on an API-key entry direct), no newer run replaces it, and it is not left out for a small prompt or as an old gateway run. Each request setting is pooled on its own, and the published lifetime (measured_s) comes from the lowest-value pool among them, the binding pool, so an item of another setting can be chosen without any of its checks being in that value. False on every other item, and on a documented one: an item that is not chosen is evidence and feeds nothing. Since 1.4.0.");

export const ProvenanceSchema = z
  .strictObject({
    path: z.string().describe("The field, for example limit.context."),
    op: z.enum(["set", "unknown", "delete"]).describe("set = a value is published; unknown = published as unknown on purpose; delete = removed."),
    value: json.describe("The published value. Null unless op is set."),
    had_upstream: z.boolean().describe("Whether models.dev has a value for the field."),
    upstream: json.describe("What models.dev says. Null unless had_upstream is true."),
    reason: z.string(),
    evidence: z.array(EvidenceSchema),
  })
  .describe("One correction by providers.dev to a field imported from models.dev.") satisfies z.ZodType<Provenance>;

export const BriefMetaSchema = z
  .strictObject({ dataset_version: z.string(), generated_at: z.string(), upstream_fetched_at: z.string() })
  .describe("Which dataset the answer is from.");

/** The envelope of every collection. */
export const pageOf = <T extends z.ZodType>(item: T) =>
  z.strictObject({
    meta: BriefMetaSchema,
    total: z.int().describe("How many items match."),
    limit: z.int(),
    offset: z.int(),
    next_offset: z.int().nullable().describe("The offset of the next page. Null on the last page."),
    data: z.array(item),
  });

/** The envelope of every single object. */
export const one = <T extends z.ZodType>(data: T) => z.strictObject({ meta: BriefMetaSchema, data });

export const ErrorSchema = z.strictObject({
  error: z.strictObject({
    code: z.string().describe("invalid_parameters, provider_not_found, entry_not_found, model_not_found, listing_not_found, run_not_found, scenario_not_found, method_not_allowed, not_found or snapshot_incomplete."),
    message: z.string(),
    details: json.optional(),
  }),
});
