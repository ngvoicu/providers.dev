import { z } from "zod";
import { HttpUrl } from "../http-url.ts";
import { CacheRetentionDeclarationSchema } from "../cache-contract.ts";
import { PricingDeclarationSchema, RequestControlDeclarationsSchema } from "../policy-contract.ts";
import { PROVIDER_ID, isoDate } from "./upstream.ts";

// ---- authored: evidence
export const Evidence = z.strictObject({
  /** documented = the provider says so; measured = we ran it; listed = the provider's own model list reports it. */
  kind: z.enum(["documented", "measured", "listed"]),
  url: HttpUrl,
  date: isoDate,
  note: z.string().optional(),
});

export type Evidence = z.infer<typeof Evidence>;

export const Access = z.enum(["api", "subscription", "unknown"]);

export type Access = z.infer<typeof Access>;

// ---- authored: providers we add (data/authored/providers/<id>.yaml)
export const AuthoredModel = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1).optional(),
  /** `provider/model` of an upstream entry to take identity fields from (never limits, cache or prices). */
  inherits: z.string().optional(),
  fields: z.record(z.string(), z.json()).optional(),
  cache_retention: CacheRetentionDeclarationSchema.optional(),
  pricing: PricingDeclarationSchema.optional(),
  request_controls: RequestControlDeclarationsSchema.optional(),
  evidence: z.array(Evidence).min(1),
});

export type AuthoredModel = z.infer<typeof AuthoredModel>;

export const AuthoredProvider = z.strictObject({
  id: z.string().regex(PROVIDER_ID),
  name: z.string().min(1),
  doc: HttpUrl.optional(),
  access: Access,
  access_basis: z.string().min(1),
  note: z.string().optional(),
  evidence: z.array(Evidence).min(1),
  models: z.array(AuthoredModel).default([]),
});

export type AuthoredProvider = z.infer<typeof AuthoredProvider>;

// ---- authored: overrides on upstream entries (data/authored/overrides/<provider>.yaml)
/**
 * Which entries of the provider a rule is about, by what the source documents for them. For a statement about the
 * provider's API rather than about one model: "at this provider, a request sets the cache lifetime with this field".
 */
export const RuleSelect = z
  .strictObject({
    /**
     * The way of caching the entry must be documented to support. Left out only with `models`: a statement about a
     * request field that is not the cache's (persistent reasoning), for the models the provider's page names.
     */
    cache_mode: z.enum(["implicit", "explicit"]).optional(),
    /** Lifetimes the entry must document for that mode, all of them, as the source writes them ("5m", "1h"). Left out = any lifetime, or none. */
    cache_ttl: z.array(z.string().min(1)).min(1).optional(),
    /** Only among these model ids: where the provider's page names the models its statement holds for. Left out = every entry of the provider. */
    models: z.array(z.string().min(1)).min(1).optional(),
  })
  .superRefine((select, ctx) => {
    if (select.cache_mode === undefined && select.models === undefined) ctx.addIssue({ code: "custom", path: ["models"], message: "A selection names a cache mode, or the models its statement holds for." });
    if (select.cache_mode === undefined && select.cache_ttl !== undefined) ctx.addIssue({ code: "custom", path: ["cache_ttl"], message: "Lifetimes are selected for a cache mode: name `cache_mode`." });
  });

export type RuleSelect = z.infer<typeof RuleSelect>;

/**
 * Why a quantity of an entry has no value, as providers.dev states it with the rule's evidence (since API 1.16.0).
 * not_published: the provider publishes none. not_evaluated: providers.dev has not measured it yet. unsupported: a
 * request for it was refused, so there is none to rely on (the page says "Not supported" in place of Unknown).
 */
export const UNKNOWN_KINDS = ["not_published", "not_evaluated", "unsupported"] as const;

export const UnknownStatement = z.strictObject({
  kind: z.enum(UNKNOWN_KINDS),
  /** One or two short sentences, shown beside the blank on the entry's page. */
  text: z.string().min(1).max(300),
});

export type UnknownStatement = z.infer<typeof UnknownStatement>;

export const OverrideRule = z
  .strictObject({
    /** Model ids this rule applies to. */
    models: z.array(z.string().min(1)).min(1).optional(),
    /** Instead of `models`: every entry of the provider that documents this. Only for declaring request controls. */
    select: RuleSelect.optional(),
    /** Fields to merge over the upstream entry. null = explicitly unknown, "$delete" = remove. */
    set: z.record(z.string(), z.json()).optional(),
    cache_retention: CacheRetentionDeclarationSchema.optional(),
    pricing: PricingDeclarationSchema.optional(),
    /**
     * What the source states of the entry's price that no rule can say, one sentence each (since API 1.19.0): published
     * as `pricing.conditions`, with the rule's evidence among the price's, and shown with the conditional rates. It
     * changes no rate.
     */
    /** Select a paid API's complete price for a subscription sharing its canonical model. */
    price_reference: z.string().regex(/^[^/\s]+\/\S+$/).optional(),
    price_conditions: z.array(z.string().min(1).max(400)).min(1).optional(),
    /** True when the entry's price is promotional or introductory with no known successor price (v3 `price.promotional: true`). */
    promotional: z.literal(true).optional(),
    request_controls: RequestControlDeclarationsSchema.optional(),
    /** True removes the entries from the published catalog (a tombstone). */
    exclude: z.boolean().optional(),
    /** Why a quantity has no value, per quantity: shown beside the blank (safe.<quantity>.unknown_reason). */
    unknown: z
      .strictObject({ input_window: UnknownStatement.optional(), max_output: UnknownStatement.optional(), cache_short: UnknownStatement.optional(), cache_long: UnknownStatement.optional() })
      .optional(),
    /**
     * The effort a request that names none gets, as the entry's own page states it (since API 1.28.0): on a
     * subscription, a login or a plan, that plan's or client's page, quoted in the evidence. A statement, not a patch:
     * published as providers_dev.effort.default with the evidence whose address names the model (else the first of the
     * newest), and the entry's capabilities stay as they are. An effort level as a request writes it.
     */
    default_effort: z.string().regex(/^[a-z]+$/, "An effort level as a request writes it: low, medium, high").optional(),
    reason: z.string().min(1),
    evidence: z.array(Evidence).min(1),
  })
  .superRefine((rule, ctx) => {
    if ((rule.models === undefined) === (rule.select === undefined)) ctx.addIssue({ code: "custom", message: "A rule names its entries with `models` or selects them with `select`: exactly one of the two." });
    // A correction changes what is published for an entry, so it names the entry. A selection follows the catalog.
    if (rule.select && (rule.set !== undefined || rule.exclude !== undefined || rule.pricing !== undefined || rule.price_reference !== undefined || rule.price_conditions !== undefined || rule.promotional !== undefined || rule.cache_retention !== undefined || rule.unknown !== undefined || rule.default_effort !== undefined)) ctx.addIssue({ code: "custom", path: ["select"], message: "A `select` rule declares `request_controls` only. A correction, an exclusion or a price names its entries with `models`." });
    if (rule.select && !rule.request_controls?.length) ctx.addIssue({ code: "custom", path: ["request_controls"], message: "A `select` rule needs `request_controls`." });
  });

export type OverrideRule = z.infer<typeof OverrideRule>;

export const OverrideFile = z.strictObject({
  provider: z.string().regex(PROVIDER_ID),
  /** Tombstone for the whole provider. */
  exclude: z
    .strictObject({ reason: z.string().min(1), evidence: z.array(Evidence).min(1) })
    .optional(),
  /** Fields to merge over the provider itself (not its models). */
  set: z.record(z.string(), z.json()).optional(),
  set_reason: z.string().optional(),
  set_evidence: z.array(Evidence).optional(),
  rules: z.array(OverrideRule).default([]),
});

export type OverrideFile = z.infer<typeof OverrideFile>;
