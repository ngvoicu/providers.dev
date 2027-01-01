// Shared conditions, pricing and request controls. No provider-specific branches in the public contract.
import { z } from "zod";
import { HttpUrl } from "./http-url.ts";
import type { Json } from "./merge.ts";

export type Condition =
  | { kind: "predicate"; field: string; op: "eq" | "in" | "gt" | "gte" | "lt" | "lte" | "min_items"; value: Json }
  | { kind: "all" | "any"; conditions: Condition[] }
  | { kind: "not"; condition: Condition }
  | { kind: "unknown"; raw: Json };

export const ConditionSchema: z.ZodType<Condition> = z.lazy(() => z.union([
  z.strictObject({ kind: z.literal("predicate"), field: z.string().min(1), op: z.enum(["eq", "in", "gt", "gte", "lt", "lte", "min_items"]), value: z.json() }),
  z.strictObject({ kind: z.enum(["all", "any"]), conditions: z.array(ConditionSchema).min(1) }),
  z.strictObject({ kind: z.literal("not"), condition: ConditionSchema }),
  z.strictObject({ kind: z.literal("unknown"), raw: z.json() }),
])).describe("Shared condition tree. all = AND, any = OR, not = negation. Unknown conditions cannot be assumed true or false. min_items = the field is a list with at least that many items. request.context_tokens preserves the source's context threshold; it does not mean the model's maximum window or necessarily input-only tokens. Authored rules may use request.input_tokens explicitly.");

export const PolicyEvidenceSchema = z.strictObject({
  kind: z.enum(["documented", "measured"]), url: HttpUrl, date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(), note: z.string(),
});
/**
 * The evidence of a price. listed (since 1.4.0): a catalog lists it, on the one kind of price that is not the entry's
 * own record: pi's, where no other source states one (providers_dev.safe.price.source pi.dev).
 */
export const PricingEvidenceSchema = PolicyEvidenceSchema.extend({
  kind: z.enum(["documented", "measured", "listed"]).describe("documented = the provider says so. measured = providers.dev ran it. listed = a catalog lists it: Pi's catalog, on a price that is Pi's (since 1.4.0)."),
});
export const CoverageSchema = z.enum(["unknown", "partial", "complete", "not_applicable"])
  .describe("unknown = no usable record; partial = known fields without a completeness claim; complete = explicitly confirmed for the stated scope; not_applicable = no per-use billing on this access. Empty lists alone never prove absence.");

export const BillingUnitSchema = z.strictObject({
  name: z.string().min(1).describe("For example token, character, request, second or token_hour."),
  quantity: z.number().positive().nullable().describe("Amount is charged per this many units. Null = the source does not establish the scale."),
});

/** A rule as an author writes it and as the import reads it. The published rule adds what follows from it. */
export const PricingRuleInputSchema = z.strictObject({
  id: z.string().min(1),
  when: ConditionSchema.nullable().describe("Null = unconditional base rule. A condition with kind=unknown remains unresolved."),
  meter: z.string().min(1).describe("The charge affected. For text: text.input, text.output, text.reasoning_output, text.cache_read, text.cache_write, text.cache_storage. The same charges exist for audio, image and video (audio.input, image.output, video.output and so on), each priced in its own unit. web_search is the charge for web searches. A multiply rule names one charge or a scope: text.* is every text charge, audio.* every audio charge, * every charge."),
  operation: z.enum(["set", "multiply"]),
  amount: z.number().nonnegative().describe("A price for set, or a factor for multiply. Zero is a known zero, never missing."),
  currency: z.string().nullable().describe("ISO currency for a price; null for multipliers or an unknown currency."),
  unit: BillingUnitSchema.nullable().describe("Billing unit and scale. Null for multipliers or an unknown unit."),
  applies_to: z.enum(["all_usage", "above_threshold"]).nullable().describe("all_usage = the rate holds for the whole request that matches the condition. above_threshold = only for the part above a size threshold. Imported rules are all_usage: models.dev evaluates a condition per request, and a matching rule prices that request. Null = not established; never infer marginal billing."),
  source_path: z.string().nullable().describe("Field in the original cost record. Null for a separately authored rule."),
});
export const ResultingRateSchema = z.strictObject({
  meter: z.string().min(1),
  amount: z.number().nonnegative(),
  currency: z.string().nullable(),
  unit: BillingUnitSchema.nullable(),
  lifetime_s: z.number().int().positive().nullable().optional(),
  lifetime_value: z.string().min(1).nullable().optional(),
}).describe("A base rate after a multiplier. Optional lifetime_s or lifetime_value names the cache lifetime when the base rate is keyed by lifetime.");
export const PricingRuleSchema = PricingRuleInputSchema.extend({
  period: z.enum(["peak", "off_peak"]).nullable().describe("Set on a rule whose condition reads the time of day or the day of the week (request.utc_hours, request.utc_days): peak = the rule raises the base rate in its window, off_peak = it lowers it. The base rate is the price outside the window. Null = not a time rule, or one that leaves the base rate as it is."),
  resulting_rates: z.array(ResultingRateSchema).nullable().describe("On a multiply rule: each unconditional base rate (and each base cache-write rate keyed by lifetime) in its scope times the factor, which is the price when this rule applies and no other conditional rule does. Null on a set rule, whose amount is the rate itself, and on a multiply rule with no base rate in its scope."),
});
const pricingShape = {
  coverage: CoverageSchema,
  billing: z.enum(["per_use", "reference", "not_applicable", "unknown"]).describe("per_use = the entry is billed at these rates. reference = a subscription entry: the rates are the API list prices of reference_ref, not the subscription's bill. not_applicable = a subscription entry with no API entry of the same model to refer to. unknown = rates are listed for the entry and what they bill is not established."),
  reference_ref: z.string().nullable().describe("With billing = reference: the API entry the rates are taken from. That is the entry a providers.dev entry inherits from, or the entry of the lab's own provider for the same canonical model. Otherwise null."),
  rule_order: z.literal("listed").nullable().describe("listed = process matching rules in array order per meter: set replaces the rate and multiply scales it. Imported rules are listed: base rates first, then models.dev's overrides in their order, then its multipliers, which is how models.dev defines a price. Null = combination precedence is unconfirmed; this record cannot produce an authoritative combined quote."),
  unparsed: z.array(z.strictObject({ path: z.string(), value: z.json() })).describe("Source fields not normalized, retained without loss. Nonempty means coverage is partial."),
  evidence: z.array(PricingEvidenceSchema),
};
const rulesText = "Base prices, conditional replacements and multipliers. Null = unknown. [] proves no rules only with complete coverage.";
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/**
 * An introductory price the entry's rates follow (data/authored/introductory-prices.yaml). The entry shows the list
 * price that follows an introductory price, not that price (the owner's rule): this says from which day, and what
 * the introductory price is until then. Since 1.21.0.
 */
export const IntroductoryPriceSchema = z
  .strictObject({
    list_from: day.describe("The first day (UTC) of the list price: the rates of this record, and price_in, price_out, price_at_publication and safe.price, are the price from this day, even where it is after generated_at."),
    until: day.describe("The last day (UTC) of the introductory price: the day before list_from."),
    price_in: z.number().nullable().describe("The introductory price of text input in US dollars per million tokens, until that day. Null = not priced per token."),
    price_out: z.number().nullable().describe("The same for output."),
  })
  .describe("The introductory price that the rates follow: providers.dev publishes the list price that follows it, from list_from, and states the introductory price here.");
/** Pricing before `period` and `resulting_rates` are worked out: what the import produces and what an author declares. */
export const PricingInputSchema = z.strictObject({ ...pricingShape, rules: z.array(PricingRuleInputSchema).nullable().describe(rulesText) });
export const PricingSchema = z.strictObject({
  coverage: pricingShape.coverage,
  billing: pricingShape.billing,
  reference_ref: pricingShape.reference_ref,
  rules: z.array(PricingRuleSchema).nullable().describe(rulesText),
  rule_order: pricingShape.rule_order,
  unparsed: pricingShape.unparsed,
  conditions: z.array(z.string().min(1)).describe("Since 1.19.0. What the source states of the price that no rule can say, in words, each as providers.dev words it from the source in evidence: for example that a price is promotional until at least a date and no later price is stated. Nonempty means a caller must not treat the rates as unconditional. [] = none stated. On billing reference, those of the API entry the rates are taken from, then what the subscription's own provider states of those rates for the entry (since 1.27.1), such as when the plan's tokens are billed at them."),
  introductory: IntroductoryPriceSchema.nullable().describe("Since 1.21.0. Set where the source gives an introductory price and providers.dev publishes the list price that follows it (the owner's rule): the rates are that list price, in effect from list_from, and a request before that day pays the introductory price stated here. Where list_from is after generated_at, price_at_publication and price_in/price_out are not the rates in effect at generated_at but those from list_from. Null = the rates are no such list price. On billing reference, that of the API entry the rates are taken from."),
  evidence: pricingShape.evidence,
}).describe("Normalized pricing present on every entry and summary. Source imports are partial unless completeness is explicitly confirmed. Unknown applicability, units or rule interactions must not silently resolve to a base price.");
export type Pricing = z.infer<typeof PricingSchema>;
export type PricingInput = z.infer<typeof PricingInputSchema>;
export type IntroductoryPrice = z.infer<typeof IntroductoryPriceSchema>;
export type PricingRule = z.infer<typeof PricingRuleSchema>;
export type PricingRuleInput = z.infer<typeof PricingRuleInputSchema>;
export type ResultingRate = z.infer<typeof ResultingRateSchema>;
export type PolicyEvidence = z.infer<typeof PolicyEvidenceSchema>;

export const RequestBindingSchema = z.strictObject({
  location: z.enum(["header", "body", "query"]),
  path: z.string().min(1).describe("Header/query name, or JSON Pointer relative to the body scope. A body path uses /cache_control/ttl, not a header name."),
  scope: z.enum(["request", "content_block"]).nullable().describe("Where the binding is applied. Null = scope unknown."),
});
export const RequestSettingSchema = RequestBindingSchema.extend({ value: z.json() });
export const RequestOptionSchema = z.strictObject({
  value: z.json().describe("The provider's actual accepted value, not a display alias."),
  attributes: z.record(z.string(), z.json()).nullable().describe("Normalized meaning when known, e.g. retention_s: 3600 and profile: long. Short/long alone never specifies a duration."),
  settings: z.array(RequestSettingSchema).nullable().describe("Exact fields and any companion headers for this option. Null = transport unknown."),
  when: ConditionSchema.nullable(),
});
/**
 * What a named client sends with a control when its user sets nothing, by the requests it sends and the account's
 * billing state (since 1.22.0), and the gateways that do the same. The control's `default` stays the provider's, for a
 * request that leaves the field out.
 */
export const ClientDefaultRuleSchema = z.strictObject({
  requests: z.enum(["main_conversation", "other"]).describe("main_conversation = the requests of the client's main conversation (its ordinary turns). other = every other request it sends: subagents, helpers and the like."),
  billing: z.enum(["included_usage", "usage_credits", "any"]).describe("The account's billing state the rule holds in. included_usage = the subscription plan's included usage. usage_credits = paid usage credits beyond the plan (overage). any = whatever the billing state."),
  value: z.json().describe("The option the client uses, as the control's options[].value: for cache.retention, \"1h\" or \"5m\"."),
  retention_s: z.number().int().positive().nullable().describe("For cache.retention: the lifetime that option asks for, in seconds (3600, 300). Null on another control."),
});
export const ClientGatewaySchema = z.strictObject({
  id: z.string().min(1).describe("The gateway, for example provimux."),
  name: z.string().min(1).describe("Its name as shown, for example Provimux."),
  adds: ClientDefaultRuleSchema.pick({ requests: true, value: true, retention_s: true }).describe("What the gateway adds to the client's requests where the client sets nothing: for Provimux on a Claude login, the one-hour lifetime on the main conversation's requests (its ordinary turns)."),
  stops_on: z.enum(["included_usage", "usage_credits"]).nullable().describe("The billing state in which, from from_version, the gateway stops adding it, so that the request gets the control's default. Null = it never stops."),
  per_account: z.boolean().describe("True = the gateway tells the billing state account by account: one account on usage credits leaves the others as they are."),
  from_version: z.string().min(1).nullable().describe("The first released version of the gateway that follows the client's rules (stops on stops_on). Null = not yet released: every released version adds it whatever the billing state."),
  text: z.string().min(1).describe("The same in one sentence, for a page."),
  evidence: z.array(PolicyEvidenceSchema),
});
export const ClientDefaultSchema = z.strictObject({
  client: z.string().min(1).describe("The client, for example claude-code."),
  name: z.string().min(1).describe("Its name as shown, for example Claude Code."),
  rules: z.array(ClientDefaultRuleSchema).min(1).describe("One per kind of request and billing state, as the client's documentation states them."),
  notes: z.array(z.string().min(1)).describe("What the source states beyond the rules, in words: an exception, the setting that changes the choice. [] = none."),
  gateways: z.array(ClientGatewaySchema).describe("Gateways that apply the same rules to requests they pass on. [] = none stated."),
  evidence: z.array(PolicyEvidenceSchema),
});
export type ClientDefault = z.infer<typeof ClientDefaultSchema>;
export type ClientDefaultRule = z.infer<typeof ClientDefaultRuleSchema>;

export const RequestControlSchema = z.strictObject({
  id: z.string().min(1).describe("Semantic id, e.g. cache.retention or service_tier; independent of the provider's wire field."),
  support: z.enum(["supported", "unsupported", "unknown"]),
  when: ConditionSchema.nullable().describe("Scope of the support claim: endpoint, protocol, region or another request condition."),
  bindings: z.array(RequestBindingSchema).nullable().describe("Known places this control is sent. Null means transport is unconfirmed, even when support is documented."),
  options: z.array(RequestOptionSchema).nullable(),
  default: z.strictObject({ value: z.json() }).nullable().describe("Known default wrapped in value so an explicit JSON null differs from an unknown default."),
  conditions: z.array(z.string()).describe("Source restrictions not yet represented as condition trees. Nonempty means a caller must not treat the control as unconditional."),
  client_defaults: z.array(ClientDefaultSchema).describe("Since 1.22.0. What a named client sends with this control when its user sets nothing, by its requests and the account's billing state, and the gateways that do the same. Example, cache.retention of claude-subscription/claude-fable-5-2: Claude Code's main conversation gets 1h (3600 s) on included usage and 5m (300 s) on usage credits, its other requests 5m; Provimux adds the hour on ordinary turns and stops on credits per account from from_version, 8.1.8-pmx.4; earlier versions add it on credits too. It changes neither default (the provider's, for a request that leaves the field out) nor options. [] = none stated."),
  evidence: z.array(PolicyEvidenceSchema),
});
export const RequestControlsSchema = z.strictObject({
  coverage: CoverageSchema,
  items: z.array(RequestControlSchema).describe("Always includes cache.retention and service_tier. Additional controls use the same schema. No control is inherited across access routes."),
});
export type RequestControls = z.infer<typeof RequestControlsSchema>;
export type RequestControl = z.infer<typeof RequestControlSchema>;

/** An authored pricing record. The author writes the rules; `period` and `resulting_rates` are worked out from them. */
export const PricingDeclarationSchema = PricingInputSchema.superRefine((value, ctx) => {
  if (value.coverage !== "unknown" && value.evidence.length === 0) ctx.addIssue({ code: "custom", path: ["evidence"], message: "Pricing declarations need source evidence." });
  if (value.coverage === "complete" && (value.rules === null || value.unparsed.length > 0)) ctx.addIssue({ code: "custom", path: ["coverage"], message: "Complete pricing needs rules and no unparsed fields." });
  if (value.evidence.some((source) => source.date === null || source.note.trim() === "")) ctx.addIssue({ code: "custom", path: ["evidence"], message: "Authored evidence needs a date and confirmation note." });
  const unresolved = (condition: Condition | null): boolean => condition !== null && (condition.kind === "unknown" || (condition.kind === "not" ? unresolved(condition.condition) : (condition.kind === "all" || condition.kind === "any") && condition.conditions.some(unresolved)));
  if (value.coverage === "complete" && value.rules?.some((rule) => unresolved(rule.when))) ctx.addIssue({ code: "custom", path: ["coverage"], message: "Complete pricing cannot contain unresolved conditions." });
});
/** An authored control: `client_defaults` may be left out, for none. */
export const RequestControlDeclarationSchema = RequestControlSchema.extend({ client_defaults: z.array(ClientDefaultSchema).default([]) }).superRefine((value, ctx) => {
  if (value.evidence.length === 0) ctx.addIssue({ code: "custom", path: ["evidence"], message: "Request controls need source evidence." });
  if (value.evidence.some((source) => source.date === null || source.note.trim() === "")) ctx.addIssue({ code: "custom", path: ["evidence"], message: "Authored evidence needs a date and confirmation note." });
  if (value.id === "cache.retention" && value.support === "supported" && !value.bindings?.length) ctx.addIssue({ code: "custom", path: ["bindings"], message: "Supported cache retention needs a confirmed request binding." });
  if (value.support !== "supported" && (value.bindings !== null || value.options !== null || value.default !== null)) ctx.addIssue({ code: "custom", path: ["support"], message: "Unknown or unsupported controls cannot declare accepted settings." });
  for (const client of value.client_defaults) {
    if (client.evidence.length === 0 || client.gateways.some((gateway) => gateway.evidence.length === 0)) ctx.addIssue({ code: "custom", path: ["client_defaults"], message: "A client's defaults and each gateway need source evidence." });
    const values = (value.options ?? []).map((option) => JSON.stringify(option.value));
    for (const rule of [...client.rules, ...client.gateways.map((gateway) => gateway.adds)]) {
      if (!values.includes(JSON.stringify(rule.value))) ctx.addIssue({ code: "custom", path: ["client_defaults"], message: `A client's value ${JSON.stringify(rule.value)} is not one of the control's options.` });
    }
  }
  for (const binding of [...(value.bindings ?? []), ...(value.options ?? []).flatMap((option) => option.settings ?? [])]) {
    if (binding.location === "body" && !binding.path.startsWith("/")) ctx.addIssue({ code: "custom", path: ["bindings"], message: "Body fields must use a JSON Pointer beginning with /." });
  }
});
export const RequestControlDeclarationsSchema = z.array(RequestControlDeclarationSchema).superRefine((items, ctx) => {
  if (new Set(items.map((item) => item.id)).size !== items.length) ctx.addIssue({ code: "custom", message: "A control id can be declared only once per entry." });
});
