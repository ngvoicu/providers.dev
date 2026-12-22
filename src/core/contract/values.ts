import { z } from "zod";
import { HttpUrl } from "../http-url.ts";
import type { InputWindow, InputWindowMeasurement } from "../limits.ts";
import type { CacheWriteLifetime, PiStatements, PriceStatement, PriceTier, SafePrice, SafeValue, SafeValues, SourceValue, UnknownReason } from "../safe.ts";
import type { MeasuredLimit } from "../schema.ts";
import { date, clientKind, chosen } from "./common.ts";
import { safeSource } from "./cache.ts";

// ---- limits, provenance
export const MeasuredLimitSchema = z
  .strictObject({
    route: z.string(),
    route_label: z.string(),
    client: z.string(),
    client_label: z.string(),
    context: z.number().nullable().describe("Tokens: the context window found. Null = this evaluation did not measure it."),
    output: z.number().nullable().describe("Tokens: the largest response found. Null = not measured."),
    input_accepted: z.number().nullable().describe("Tokens: the largest input seen accepted. The real limit is at least this. Null = not measured."),
    input_refused: z.number().nullable().describe("Tokens: the smallest input seen refused. The real limit is below this. Null = not measured."),
    input_read: z.number().nullable().describe("Tokens: the largest input for which the reply showed the route read it to the end (a word before the filler and one after it, both returned). Never above input_accepted. Null = not checked."),
    output_accepted: z.number().nullable().describe("Tokens: the largest requested output seen accepted. Null = not measured."),
    note: z.string().nullable().describe("Null = no note."),
    date: date.nullable().describe("The day the requests were sent: the evaluation's own date, else the date in the name of its results folder. Null = the result carries no date."),
    source: HttpUrl,
    client_kind: clientKind,
  })
  .describe("One limit evaluation. Every evaluation has every field; what it did not measure is null.") satisfies z.ZodType<MeasuredLimit>;

export const windowBound = z.enum(["limit", "at_least"]);

const windowKind = z.enum(["window", "bracket", "accepted"]);

export const tokens = z.int().positive();

export const InputWindowMeasurementSchema = z
  .strictObject({
    client: z.string().describe("The public id of the client the requests went through, as on the evaluation."),
    client_label: z.string(),
    route: z.string().describe("The access method the requests went through, as on the evaluation."),
    route_label: z.string(),
    date: date.nullable().describe("The day the requests were sent, as on the evaluation. Null = the result carries no date."),
    tokens: tokens.describe("The value this evaluation gives: named for kind window, accepted for bracket, read for accepted."),
    bound: windowBound.describe("limit for kind window: the route named its limit. at_least for bracket and accepted: the largest input seen accepted; the real limit is this or more."),
    kind: windowKind.describe("window: the route's own answer named its context window, and no smaller input was refused. bracket: an input was accepted and a larger one refused; the value is the accepted one. accepted: an input was accepted and the reply showed it was read to the end, nothing refused and no window named."),
    accepted: tokens.nullable().describe("input_accepted of the evaluation: the largest input seen accepted. Null = none recorded."),
    refused: tokens.nullable().describe("input_refused of the evaluation: the smallest input seen refused. Null = none."),
    named: tokens.nullable().describe("context of the evaluation: the window the route names. Null = it named none."),
    read: tokens.nullable().describe("input_read of the evaluation: the largest input the reply showed was read to the end. Null = not checked."),
    source: HttpUrl.describe("The raw result, as on the evaluation."),
    client_kind: clientKind.describe("The kind of its client, as on the evaluation. Since 1.4.0."),
    chosen,
  })
  .describe("One limit evaluation of the entry that counts for the input window, with the value it gives. One route, one client, one model.") satisfies z.ZodType<InputWindowMeasurement>;

const limitSource = z.enum(["providers.dev", "models.dev"]);

export const InputWindowSchema = z
  .strictObject({
    tokens: tokens.nullable().describe("The most input a request can carry on this entry, in tokens as the provider counts them, the client's own system prompt and tools included: the safe value, the same as safe.input_window.value. It is the value of the first source that states one, in the order measured (the most direct measurement that exists, a lower bound included), providers.dev, provider-docs (since 1.27.0), models.dev, pi.dev; where that is a window and a later source states a cap on the input not above it, the cap. Null = not known. Never 0. Since 1.4.0 the rule of safe (see the guide, Safe values); before, the documented value unless an evaluation clearly contradicted it."),
    basis: z.enum(["documented", "measured", "none"]).describe("measured: the value is measured (safe's source is measured). documented: a source states it (providers.dev, provider-docs since 1.27.0, models.dev or, since 1.4.0, pi.dev; source says which). none: exactly when tokens is null."),
    bound: windowBound.nullable().describe("limit: the value is the limit, as documented or as the route names it. at_least: the value is the largest input seen accepted, and the real limit is this or more; measured_refused, where set, is an input seen refused. A stated value is always limit. Null with none."),
    scope: z.enum(["input", "window"]).nullable().describe("input: a figure for the input alone (limit.input, or an input size seen accepted). window: a context window that input and output share (limit.context, or a window the route names): the response is counted against the same figure. Null with none."),
    source: safeSource.nullable().describe("Who the value is from: providers.dev where it is measured or providers.dev's own; provider-docs (since 1.27.0) where the entry's own provider's documentation states it; models.dev; pi.dev (since 1.4.0) where no other source states one. Null with none."),
    date: date.nullable().describe("The date of safe's statement: of the evaluation that gives a measured value, of the evidence for providers.dev, the day the page was read for provider-docs (since 1.27.0), or when this entry's models.dev or Pi record last changed. Null with none, and where the source has no date."),
    documented_tokens: tokens.nullable().describe("The documented input of the entry: limit.input where it is above 0, else limit.context where it is above 0 and not a measured value named in limits.from_measurement. 0 means none stated. Nothing is read from another entry. Null = none is documented."),
    documented_field: z.enum(["limit.input", "limit.context"]).nullable().describe("The field of the entry documented_tokens is read from. Null with documented_tokens."),
    documented_source: limitSource.nullable().describe("models.dev for an imported value; providers.dev for a correction of the field and for a value in an entry providers.dev added. Null with documented_tokens."),
    documented_date: date.nullable().describe("models.dev's last-changed date for this entry; the newest evidence date for providers.dev. Null = none is documented, or the source has no date."),
    documented_status: z.enum(["contradicted", "not_contradicted"]).nullable().describe("Whether the measurement that counts contradicts the documented value, where one is documented and a chosen item of measurements exists. contradicted: a chosen evaluation names a window below it, names another window than a documented limit.context, refused an input at or below 99 % of it, or accepted one at or above 101 % of it. not_contradicted: none does; that is not the same as confirmed. It no longer says which of the two is the safe value. Null in every other case."),
    measured_tokens: tokens.nullable().describe("The measured value of the entry: the lowest tokens of the chosen items of measurements, those of the kind of client that counts (on an API-key entry direct; on a login own_client, else direct, else proxy). Null = no evaluation of a kind that counts. Since 1.4.0 over the chosen items only; before, whatever the client."),
    measured_bound: windowBound.nullable().describe("The bound of the measurement that gives measured_tokens (the first chosen item). Null with measured_tokens."),
    measured_kind: windowKind.nullable().describe("Its kind. Null with measured_tokens."),
    measured_refused: tokens.nullable().describe("Its refused where its kind is bracket: the smallest input it saw refused; the limit is below this. Null otherwise."),
    measured_date: date.nullable().describe("Its date. Null with measured_tokens, and where the evaluation has no date."),
    clients: z.int().min(0).describe("How many different clients the chosen items of measurements have. 0 = none."),
    evaluations: z.int().min(0).describe("How many items of measurements are chosen. 0 = none."),
    measurements: z.array(InputWindowMeasurementSchema).describe("One item per counted limit evaluation, of every client, ordered by tokens, then limit before at_least, then by client, route, date and source in plain character order, null first. The first chosen item gives the measured_* keys. Empty = none counts. An evaluation that does not count (a refusal with nothing accepted, an accepted size with no refusal, no named window and no read check, the output alone) stays in limits.measured and is in no item."),
  })
  .describe("How much input a request can carry on this entry, and what that rests on: the safe value, copied from safe.input_window, the documented value and the measured one beside it. Worked out once when the data is built. What the documentation says and what evaluations found on their dates, not a guarantee.") satisfies z.ZodType<InputWindow>;

// ---- the safe values: one per quantity, and what every source states (since 1.4.0)
const valueSource = z.enum(["measured", "providers.dev", "provider-docs", "models.dev", "pi.dev"]);

const statedScope = z.enum(["input", "window"]).nullable();

const agreement = z
  .enum(["agree", "differ", "single", "none"])
  .describe("none = no source states anything. single = one does. agree = two or more, and no two contradict each other. differ = at least two contradict each other: the website shows a warning. Two numbers contradict where they are not equal, except: a cap on the input contradicts a window only where it is above it; a measured input window contradicts a stated one by the test of documented_status (a window named below it or other than a stated window, a refusal at or below 99 %, an input accepted at or above 101 %), so a lower bound below a larger stated value does not; a measured lifetime m, the pooled lifetime, with below b, the youngest pooled age above it, contradicts a stated lifetime S where S is below m or S is at or above b; providers.dev withholding contradicts every later stated value, and a measurement contradicts no withheld one. Prices contradict per part.");

export const SourceValueSchema = z
  .strictObject({
    source: valueSource.describe("measured = providers.dev's own evaluations of the entry: for a limit, the most direct that exist; for a cache lifetime, the pooled lifetime of those that count. providers.dev = a correction of the imported entry, or a value of an entry providers.dev adds, with evidence. provider-docs (since 1.27.0) = the documentation of the entry's own provider, read by providers.dev into a dated file, with the page in evidence_url; never a reseller's, and on a subscription entry only the price of the API entry it refers to; /api/v3/meta lists the sets of pages (provider_docs). models.dev = the entry as imported. pi.dev = Pi's catalog."),
    value: z.number().min(0).nullable().describe("The number the source states: tokens or seconds. A measured lifetime is the pooled lifetime: the oldest age at which at least 80 % of the pooled checks hit, the rate never rising with age. 0 is a value for a lifetime (no safe lifetime: no pooled age holds). Null exactly where withheld."),
    withheld: z.boolean().describe("True on providers.dev where it publishes the value as unknown on purpose, against a value models.dev states. False on every other item."),
    at_least: z.boolean().describe("A measured lower bound: the real value is this or more. False on every other item."),
    below: z.number().min(0).nullable().describe("Measured: the smallest value seen to fail: an input refused; for a lifetime, the youngest pooled age above the value, the age it is not relied on from (0 where the immediate re-send fails). Null = none seen (no older age was checked), and on every other source."),
    scope: statedScope.describe("Input window only: input = a cap on the input alone; window = a window input and output share. Null on every other quantity."),
    date: date.nullable().describe("measured: the day of the evaluation it names; for a lifetime, the newest day of the evaluations pooled. providers.dev: the newest evidence of the corrections that touch the fields read, or of the entry it adds. provider-docs: the day the page was read (since 1.27.0). models.dev: when its record for this entry last changed. pi.dev: when Pi's record for this entry last changed. Null = no date."),
    evidence_url: HttpUrl.nullable().describe("providers.dev: the evidence that gives its date. provider-docs: the page that states the value (since 1.27.0). measured: the raw result of the evaluation it names, null for a lifetime pooled from several. Null on the two catalogs."),
    client: z.string().nullable().describe("Measured: the public id of the client the evaluation went through; for a lifetime, null where its pool holds several clients. Null on every other source."),
    client_label: z.string().nullable().describe("Measured: its public label, null with client. Null on every other source."),
    client_kind: clientKind.describe("Measured: its kind, null with client. Null on every other source."),
    evaluation_id: z.string().nullable().describe("Measured: the id of the cache evaluation that gives the value, as in /evaluations/cache; null where the pool the lifetime rests on holds several. Null for a limit evaluation, which has no id, and on every other source."),
    control_only: z.boolean().optional().describe("Measured cache lifetime only: true when the selected binding pool had only a missed immediate control and no timed checks."),
  })
  .describe("What one source states of one quantity. Since 1.4.0.") satisfies z.ZodType<SourceValue>;

export const UnknownReasonSchema = z
  .strictObject({
    kind: z.enum(["not_published", "not_evaluated", "unsupported"]).describe("not_published = the provider publishes no value. not_evaluated = providers.dev has not measured it yet. unsupported = a request for it was refused (measured), so there is nothing to rely on: the website says Not supported in place of Unknown. Other values may be added."),
    text: z.string().min(1).describe("Why, in one or two short sentences, as the entry's page prints it beside the blank."),
    date: date.nullable().describe("The day of the newest evidence the statement rests on."),
    evidence_url: HttpUrl.nullable().describe("That evidence."),
  })
  .describe("providers.dev's statement of why a quantity has no value, with its evidence. Since 1.16.0.") satisfies z.ZodType<UnknownReason>;

export const SafeValueSchema = z
  .strictObject({
    value: z.number().min(0).nullable().describe("The safe value: the statement of the first source in sources (measured, providers.dev, provider-docs since 1.27.0, models.dev, pi.dev) that makes one; a measured lifetime is the pooled lifetime. Input window only: where that is a window and a later source states a cap on the input not above it, the cap. Null = no source states one, or providers.dev withholds it."),
    unit: z.enum(["tokens", "seconds"]),
    at_least: z.boolean().describe("The value is a measured lower bound: the real value is this or more."),
    scope: statedScope.describe("Input window only: whether the value is a cap on the input or a window input and output share. Null on every other quantity, and with no value."),
    window_tokens: z.int().positive().nullable().describe("Input window only: the window input shares with the answer, where the entry states one above value (its published limit.context, not a measured one). Null where it states none or none larger, and on every other quantity."),
    source: valueSource.nullable().describe("The source whose statement the value is, an item of sources. Null exactly where sources is empty."),
    date: date.nullable().describe("The date of that statement."),
    agreement,
    sources: z.array(SourceValueSchema).describe("One item per source that states something, in the order measured, providers.dev, provider-docs, models.dev, pi.dev. Empty = none does."),
    unknown_reason: UnknownReasonSchema.nullable().describe("Since 1.16.0. Why the value is unknown, where providers.dev states it with evidence: the provider publishes none, it is not measured yet, or a request for it was refused. Null where providers.dev states nothing, and where measured, providers.dev, provider-docs or models.dev gives a value. A value from pi.dev leaves it as it is: the website prints it only where value is null."),
  })
  .describe("The safe value of one quantity and every statement it was chosen from. Since 1.4.0.") satisfies z.ZodType<SafeValue>;

export const CacheWriteLifetimeSchema = z
  .strictObject({
    lifetime_s: z.int().positive().nullable().describe("The cache lifetime the price is for, in seconds. Null where the source names it otherwise (lifetime_value)."),
    lifetime_value: z.string().nullable().describe("The lifetime as the source names it, where that is not a number of seconds. Null where lifetime_s gives it."),
    price: z.number().min(0).describe("US dollars per million tokens written to the cache with that lifetime."),
  })
  .describe("A cache-write price the source keys by the cache lifetime a request asks for, as the price table of the entry's page shows it beside the base rates. Since 1.10.0.") satisfies z.ZodType<CacheWriteLifetime>;

export const PriceTierSchema = z
  .strictObject({
    input_tokens_above: z.int().min(0).describe("The tier holds for a request whose context is above this many tokens."),
    input: z.number().min(0).nullable().describe("US dollars per million tokens. Null = the source states none in this tier."),
    output: z.number().min(0).nullable(),
    cache_read: z.number().min(0).nullable(),
    cache_write: z.number().min(0).nullable().describe("The tier's price of a cache write. Where the source keys the tier's writes by lifetime (cache_write_lifetimes) and states no other, since 1.17.0 the price of the shortest of those lifetimes, the default write (5 minutes at Anthropic, 30 minutes at OpenAI); the base cache_write of such a source stays null. Null where the source states none."),
    cache_write_lifetimes: z.array(CacheWriteLifetimeSchema).describe("The tier's cache-write prices the source keys by lifetime (a rule whose condition is request.context_tokens above the tier's size together with cache.retention_s or cache.retention_value equal to a value, in US dollars per million tokens), in the order of its rules. Empty = it keys none in this tier; Pi's catalog keys none. Compared with the other sources' tier as the cache write (since 1.21.1; before, as part of other): where the other tier states one plain write price, with the price of the shortest lifetime; a lifetime only one source states is an addition. Since 1.17.0."),
  })
  .describe("One price tier by size of request, as a source states it. Since 1.4.0.") satisfies z.ZodType<PriceTier>;

export const PriceStatementSchema = z
  .strictObject({
    source: z.enum(["providers.dev", "provider-docs", "models.dev", "pi.dev"]).describe("provider-docs since 1.27.0."),
    withheld: z.boolean().describe("True on providers.dev where it publishes the price as unknown on purpose. Every part is null then."),
    input: z.number().min(0).nullable().describe("The base price of text input, US dollars per million tokens. Null = the source states none."),
    output: z.number().min(0).nullable(),
    cache_read: z.number().min(0).nullable(),
    cache_write: z.number().min(0).nullable().describe("The base price of a cache write. Null where the source states none, or keys it by lifetime (cache_write_lifetimes)."),
    cache_write_lifetimes: z.array(CacheWriteLifetimeSchema).describe("The cache-write prices the source keys by lifetime (a rule whose one condition is cache.retention_s or cache.retention_value equal to a value, in US dollars per million tokens), in the order of its rules. Empty = it keys none, or withheld; Pi's catalog states one cache-write price and keys none. Compared as the part cache_write (since 1.21.1; before, as part of other): lifetime by lifetime with another source's prices by lifetime, and, where the other source states one plain cache_write, its shortest lifetime's price (the default write) with that price; a lifetime only one source states is an addition, not a contradiction. Since 1.10.0."),
    tiers: z.array(PriceTierSchema).nullable().describe("Tiers by size of request, ascending. Empty = the source states a price and no tier. Null = its tiers cannot be read as tiers, or withheld."),
    date: date.nullable(),
    evidence_url: HttpUrl.nullable().describe("providers.dev: the evidence that gives its date. provider-docs: the page that states the price (since 1.27.0). Null on the catalogs."),
  })
  .describe("What one source states of the price, in the parts sources are compared on. Since 1.4.0.") satisfies z.ZodType<PriceStatement>;

export const SafePriceSchema = z
  .strictObject({
    source: z.enum(["providers.dev", "provider-docs", "models.dev", "pi.dev"]).nullable().describe("Whose price pricing is, whole: the first of providers.dev, provider-docs (since 1.27.0), models.dev, pi.dev that states one. A part one source lacks is never filled from another. Null = none states a price."),
    date: date.nullable(),
    agreement,
    differs: z.array(z.enum(["input", "output", "cache_read", "cache_write", "tiers", "other"])).describe("The parts on which two sources contradict: a price both state that is not equal; tiers with other thresholds or a price both state in a tier that is not equal; other (every rule that is no base price and no tier), compared between providers.dev, provider-docs and models.dev only. Empty unless agreement is differ."),
    sources: z.array(PriceStatementSchema).describe("One item per source that states a price, in the order providers.dev, provider-docs, models.dev, pi.dev."),
  })
  .describe("Whose price pricing is, and every source's price beside it. The price itself is pricing. Since 1.4.0.") satisfies z.ZodType<SafePrice>;

export const SafeValuesSchema = z
  .strictObject({
    input_window: SafeValueSchema.describe("The most input one request can carry on the entry, in tokens. input_window.tokens of the record carries the same value."),
    max_output: SafeValueSchema.describe("The most tokens one response can hold. max_output of the summary carries the same value."),
    cache_short: SafeValueSchema.describe("Seconds a cached prompt can be relied on where the request asks for no lifetime or the shortest one; measured, the pooled lifetime, up to which at least 80 % of the pooled checks hit. cache_lifetime.short.safe_s carries the same value."),
    cache_long: SafeValueSchema.describe("The same where the request asks for a longer lifetime. cache_lifetime.long.safe_s carries the same value."),
    price: SafePriceSchema,
    differing: z.array(z.enum(["input_window", "max_output", "cache_short", "cache_long", "price"])).describe("The quantities whose agreement is differ, in this order. Empty = no warning on the entry."),
  })
  .describe("The safe value of each quantity, its source, whether the sources agree, and what each source states. One rule for all: the first source in the order measured, providers.dev, provider-docs (since 1.27.0), models.dev, pi.dev that states a value gives it. Worked out once when the data is built; the records beside it copy it. Since 1.4.0.") satisfies z.ZodType<SafeValues>;

/** What pi states of one entry (`piStatements`), as plain data that crosses the fence (scripts/lib/pi-fence.ts). Never published: not a component. */
export const PiStatementsSchema = z.strictObject({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  input_window: z.int().positive().nullable(),
  max_output: z.int().positive().nullable(),
  cache_short: z.int().min(0).nullable(),
  cache_long: z.int().min(0).nullable(),
  price: z
    .strictObject({
      input: z.number().positive().nullable(),
      output: z.number().positive().nullable(),
      cache_read: z.number().positive().nullable(),
      cache_write: z.number().positive().nullable(),
      tiers: z.array(PriceTierSchema),
    })
    .nullable(),
}) satisfies z.ZodType<PiStatements>;
