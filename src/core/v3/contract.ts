import { z } from "zod";
import { API_KEY_HOST_PATTERN, isPublicApiKeyHost } from "./api-key-hosts.ts";

export const O = z.strictObject;
export const S = z.string().min(1);
export const N = z.int().nonnegative();
export const Money = z.number().nonnegative().nullable();
export const Num = N.nullable();
export const Day = z.iso.date();
export const Instant = z.iso.datetime().refine((value) => value[16] === ":");
export const Str = S.nullable();
export const Provider = z.string().regex(/^[a-z0-9][a-z0-9._-]*$/);
export const Ref = z.string().regex(/^[a-z0-9][a-z0-9._-]*\/.+$/);

export const Snapshot = O({
  contract_version: z.literal(3),
  dataset_version: S,
  generated_at: Instant,
});
export const One = <T extends z.ZodType>(data: T) => O({ meta: Snapshot, data });
export const Page = <T extends z.ZodType>(row: T) => O({
  meta: Snapshot,
  total: N,
  limit: z.int().min(1).max(200),
  offset: N,
  next_offset: Num,
  data: z.array(row),
});

export const Access = z.enum(["api", "subscription"]).nullable();
export const ReadingAccess = z.enum(["api", "subscription"]);
export const ProviderAccess = z.enum(["api", "subscription", "unknown"]);
export const Basis = z.enum(["per_use", "reference"]).nullable();
export const Billing = z.enum(["per_use", "included"]).nullable();
export const Quantity = z.enum(["input_window", "max_output", "cache_short", "cache_long", "price"]);
export const Flags = { source_conflicts: z.array(Quantity), client_drift: z.array(Quantity) };
export const TokenLimit = z.int().positive().nullable();
export const Limits = O({ context: TokenLimit, input_cap: TokenLimit, input_window: TokenLimit, max_output: TokenLimit });
export const Identity = {
  provider: Provider,
  model: S,
  name: S,
  canonical_id: Str,
  type: Str,
  release_date: Str,
  access: Access,
};
export const Badge = z.enum(["yes", "no", "unknown"]);
export const SourceDates = O({
  "models.dev": Day.nullable(),
  "providers.dev": Day.nullable(),
  "pi.dev": Day.nullable(),
}).describe(
  "Per-source last-changed dates (YYYY-MM-DD in UTC) for this entry. " +
  "Each key is null when that source does not list or contribute to the entry: " +
  "models.dev is null when origin is added; providers.dev equals verified (newest providers.dev evidence, correction or evaluation, null when origin is upstream); " +
  "pi.dev is null when Pi's catalog has no matched model for this entry (or Pi data is absent). " +
  "Recorded from 2026-11-13 for models.dev and 2026-11-20 for pi.dev (each source's first snapshot in providers.dev).",
);

export const EntryDefaults = O({
  input: Money.optional(),
  output: Money.optional(),
  cache_read: Money.optional(),
  cache_write: z.record(S, Money).optional(),
  billing: Billing.optional(),
  conditional: z.literal(true).optional(),
  short_s: N.optional(),
  long_s: N.optional(),
  input_window: TokenLimit.optional(),
  max_output: TokenLimit.optional(),
}).describe(
  "Default quote at publication time (recommended API, standard tier, synchronous, 0 input tokens, global region, no cache hint; included billing for subscriptions; implicit caching on alibaba/alibaba-cn). Sparse: unstated fields are omitted, explicit nulls and zero are retained.",
);
export type EntryDefaultsJSON = z.infer<typeof EntryDefaults>;

export const CacheActions = O({
  keep_warm: z.boolean().describe("The cache is refreshed before it expires while the session is idle."),
  compact_before_expiry: z.boolean().describe("The session is compacted before its cache expires."),
});
export type CacheActionsJSON = z.infer<typeof CacheActions>;
export const CacheManagement = O({
  pi_cache_keeper: O({
    direct: CacheActions.describe("Through Pi's own provider for this entry."),
    provimux: CacheActions.describe("Through Pi, pi-provimux and Provimux, with a single standard account."),
  }),
}).describe(
  "Whether an extension manages this entry's prompt cache. true: the published release (cache_management of /api/v3/meta) works once you enable the feature, with all other settings at defaults (and for Provimux, a single standard account), backed by a checked cache lifetime (measured, provider-docs or providers.dev, never one imported from models.dev or pi.dev). false: it does not, or providers.dev cannot tell.",
);
export type CacheManagementJSON = z.infer<typeof CacheManagement>;

export const EntrySummary = O({
  ...Identity,
  family: Str,
  status: Str,
  origin: z.enum(["upstream", "modified", "added"]),
  limits: Limits,
  cache: Badge,
  recommended_api: Str,
  price: O({ input: Money, output: Money, basis: Basis, conditional: z.boolean() }),
  defaults: EntryDefaults,
  evaluation_count: N,
  verified: Day.nullable(),
  changed: SourceDates,
  ...Flags,
  cache_management: CacheManagement,
});
export type SummaryJSON = z.infer<typeof EntrySummary>;

export const SourceHealth = O({
  ok: z.boolean(),
  fetched_at: Str.optional(),
  checked_at: Str.optional(),
  imported_at: S.optional(),
  commit: Str.optional(),
});
export const ApiKeyHost = z
  .string()
  .max(253)
  .regex(API_KEY_HOST_PATTERN)
  .refine(isPublicApiKeyHost, "Host must be a valid public lowercase API-key hostname (not private, reserved, placeholder, IDN, or native)");

export const ApiKeyHosts = z
  .array(ApiKeyHost)
  .min(1)
  .refine((hosts) => new Set(hosts).size === hosts.length, "Duplicate host in api_key_hosts")
  .refine((hosts) => hosts.every((host, index) => index === 0 || hosts[index - 1]! < host), "api_key_hosts must be in ascending ASCII byte order")
  .meta({ uniqueItems: true });

export const ProviderHeader = O({
  id: Provider,
  name: S,
  access: ProviderAccess,
  entry_count: N,
  doc: S.optional(),
  api_key_hosts: ApiKeyHosts.optional(),
}).superRefine((header, ctx) => {
  if (header.api_key_hosts !== undefined && header.access !== "api") {
    ctx.addIssue({
      code: "custom",
      path: ["api_key_hosts"],
      message: "api_key_hosts requires provider access === 'api'",
    });
  }
});
export const PiWay = O({
  pi_provider: S,
  api_key: z.array(Provider).nullable(),
  login: z.array(Provider).nullable(),
});
export const Directory = O({
  providers: z.array(Provider),
  pi_routes: z.array(PiWay),
});
export const MetaCounts = O({
  entries: N,
  providers: N,
  models: N,
  evaluated_entries: N,
  corrected_entries: N,
  added_providers: N,
  cache_evaluations: N,
  limit_evaluations: N,
});
export const MetaSources = O({
  models: SourceHealth,
  pi: SourceHealth,
  listed: SourceHealth,
  measurements: SourceHealth,
  workday: SourceHealth,
  provider_docs: SourceHealth,
});
export const CacheManagementReleases = O({
  pi_cache_keeper: O({ pi: S, extension: S, provimux: S }),
}).describe("The releases cache_management of every /api/v3/entries row speaks of: pi-cache-keeper (extension) on this version of Pi, and Provimux where the entry is reached through it.");
export const Meta = O({
  ...Snapshot.shape,
  counts: MetaCounts,
  sources: MetaSources,
  directory: Directory,
  providers: z.array(ProviderHeader),
  cache_management: CacheManagementReleases,
}).superRefine((meta, ctx) => {
  const directorySet = new Set(meta.directory.providers);
  const seenProviders = new Set<string>();
  const hostOwners = new Map<string, string>();
  for (const [index, provider] of meta.providers.entries()) {
    if (seenProviders.has(provider.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["providers", index, "id"],
        message: `Duplicate provider header id: ${provider.id}`,
      });
    }
    seenProviders.add(provider.id);
    if (!provider.api_key_hosts) continue;
    if (!directorySet.has(provider.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["providers", index, "api_key_hosts"],
        message: `Provider ${provider.id} with api_key_hosts must be present in directory.providers`,
      });
    }
    for (const [hostIndex, host] of provider.api_key_hosts.entries()) {
      const prior = hostOwners.get(host);
      if (prior !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["providers", index, "api_key_hosts", hostIndex],
          message: `Duplicate api_key_host ${host} owned by both ${prior} and ${provider.id}`,
        });
      } else {
        hostOwners.set(host, provider.id);
      }
    }
  }
});
export type MetaJSON = z.infer<typeof Meta>;

export const DateRange = O({ from: Day.nullable(), until: Day.nullable() })
  .refine(({ from, until }) => (from !== null || until !== null) && (from === null || until === null || from < until));
export const UtcWindow = O({
  days: z.array(z.int().min(1).max(7)).nonempty(),
  start: z.int().min(0).max(1439),
  end: z.int().min(1).max(1440),
}).refine(({ days, start, end }) => start < end && new Set(days).size === days.length);
export const When = O({
  billing_mode: S.optional(),
  api: S.optional(),
  service_tier: S.optional(),
  batch: z.boolean().optional(),
  context_tokens_gt: N.optional(),
  region: S.optional(),
  cache_hint: S.optional(),
  request_option: z.enum(["caching:auto", "caching:other", "cache:explicit", "cache:implicit"]).optional(),
  utc_window: UtcWindow.optional(),
  date_range: DateRange.optional(),
});
const predicateKey = (when: z.infer<typeof When>): string => JSON.stringify(when.utc_window
  ? { ...when, utc_window: { ...when.utc_window, days: [...when.utc_window.days].sort() } }
  : when);

export const Table = <T extends z.ZodType>(value: T) => z.array(O({ when: When, value })).superRefine((rows, ctx) => {
  const predicates = new Set<string>();
  const batchScopes = new Map<string, boolean>();
  for (const [index, { when }] of rows.entries()) {
    const key = predicateKey(when);
    const issue = (message: string) => ctx.addIssue({ code: "custom", path: [index, "when"], message });
    if (predicates.has(key)) issue("Duplicate rule predicate");
    if (key === "{}" && index !== rows.length - 1) issue("Unconditional rule must be last");
    predicates.add(key);
    const { batch, ...scope } = when;
    if (batch !== undefined) {
      const parent = predicateKey(scope);
      if (batchScopes.has(parent) && batchScopes.get(parent) !== batch) issue("Use a scoped fallback for an exhaustive batch partition");
      batchScopes.set(parent, batch);
    }
  }
});
export type Predicate = z.infer<typeof When>;
export const Facts = O({
  ...When.pick({
    billing_mode: true,
    api: true,
    service_tier: true,
    batch: true,
    region: true,
    cache_hint: true,
    request_option: true,
  }).shape,
  input_tokens: N.optional(),
  at: Instant.optional(),
});
export type SelectionFacts = z.infer<typeof Facts>;

export const Source = z.enum(["measured", "providers.dev", "provider-docs", "models.dev", "pi.dev", "listing"]);
export const ProfileSource = z.enum(["measured", "providers.dev", "provider-docs", "models.dev", "pi.dev"]);
export const Limit = O({
  value: TokenLimit,
  source: Source,
  date: Day.optional(),
  at_least: z.literal(true).optional(),
}).describe(
  "Single safe token limit. Omitted on the reading when unstated; value null with source when purposefully withheld; at_least true on measured lower-bound input windows.",
);
export const ReadingLimits = O({
  input_window: Limit.optional(),
  max_output: Limit.optional(),
});
export const ReadingModalities = O({
  input: z.array(S).optional(),
  output: z.array(S).optional(),
});

export const Card = O({
  input: Money,
  output: Money,
  cache_read: Money,
  cache_write: z.record(S, Money).optional(),
});
export const Meter = O({
  meter: S,
  currency: Str,
  unit: Str,
  per: z.number().positive().nullable(),
  rates: Table(Money),
});
const RatesShape = {
  text: Table(Card.nullable()).optional(),
  other: z.array(Meter).optional(),
};
export const Reference = z.discriminatedUnion("status", [
  O({ status: z.literal("known"), ref: Ref, ...RatesShape }),
  O({ status: z.literal("unknown"), reason: z.enum(["not_listed", "no_api_model", "not_established", "unpriced"]) }),
]);
export const Price = O({
  ...RatesShape,
  source: Source.optional(),
  date: Day.optional(),
  billing: Table(Billing).optional(),
  reference: Reference.optional(),
  conditions: z.array(S).nonempty().optional(),
  promotional: z.literal(true).optional(),
});

export const Setting = O({
  location: z.enum(["header", "body", "query"]),
  path: S,
  scope: z.enum(["request", "content_block"]),
  value: z.json(),
});
export const RetentionOption = O({
  profile: S,
  when: When.optional(),
  settings: z.array(Setting),
});
export const Retention = O({
  default: z.null().optional(),
  options: z.array(RetentionOption).nonempty(),
});
export const Through = O({
  rely_on_s: N,
  hits: N.optional(),
  checks: N.optional(),
  hits_inside: N.optional()
    .describe("Qualifying checks through this client's rely_on_s that hit (control included). Omitted when rely_on_s is 0 or unmeasured."),
  checks_inside: N.optional()
    .describe("Qualifying checks made through this client's rely_on_s (control included). Omitted when rely_on_s is 0 or unmeasured."),
});
export const Profile = O({
  rely_on_s: N.optional(),
  retention_s: N.optional(),
  source: ProfileSource.optional(),
  date: Day.optional(),
  control_only: z.literal(true).optional()
    .describe("True when the selected measured pool had only a missed immediate control check and no timed checks (rely_on_s is 0 as a safety ceiling, but the result is inconclusive)."),
  hit_rate_inside: z.number().min(0).max(1).optional()
    .describe("Share of pooled qualifying checks up to rely_on_s that hit (control included). 0.95+ = reliable; 0.80-0.95 = best effort. Omitted when unmeasured or rely_on_s is 0."),
  hits_inside: N.optional()
    .describe("Pooled qualifying checks up to rely_on_s that hit (control included), from the same binding pool as hit_rate_inside. Omitted when unmeasured or rely_on_s is 0."),
  checks_inside: N.optional()
    .describe("Pooled qualifying checks made up to rely_on_s (control included), from the same binding pool as hit_rate_inside. Omitted when unmeasured or rely_on_s is 0."),
  hits: N.optional(),
  checks: N.optional(),
  through: z.record(S, Through).optional(),
});
export const Cache = O({
  support: Badge,
  short_profile: S.optional(),
  long_profile: S.optional(),
  profiles: z.record(S, Profile).optional(),
  regimes: Table(Str).optional(),
  retention: Retention.optional(),
});

/** Where a request fact may come from. Never Pi's catalog or a listing. */
export const RequestSource = Source.exclude(["pi.dev", "listing"]);

/** The cache rules of one caching mode on one API. */
export const CacheRules = O({
  min_tokens: z.int().nonnegative().nullable().optional(),
  max_breakpoints: z.int().nonnegative().nullable().optional(),
  targets: z.array(S).nullable().optional(),
}).describe("The cache rules of one caching mode on one API: the smallest prefix that caches, the most cache markers, where a marker may sit.");

/**
 * What one API of this provider accepts in a request for this model. Published only for a provider and API that
 * providers.dev has checked against the provider's documentation (data/authored/request-apis.yaml), so a block says
 * the provider serves the model on this protocol, even when it states no further fact. `source` is where that
 * statement comes from. Every fact is optional: omitted when no source states it, null when providers.dev withholds
 * it, and false, 0 or an empty list when the provider states exactly that.
 */
export const RequestFacts = O({
  source: RequestSource,
  sources: z.record(S, RequestSource).optional(),
  api_version: S.optional(),
  thinking_types: z.record(S, z.boolean()).nullable().optional(),
  temperature: z.boolean().nullable().optional(),
  tools_strict: z.boolean().nullable().optional(),
  tools_updates: z.array(z.enum(["add", "remove", "replace"])).nullable().optional(),
  tools_freeform: z.array(S).nullable().optional(),
  tools_search: z.boolean().nullable().optional(),
  system_updates: z.boolean().nullable().optional(),
  cache_rules: O({ explicit: CacheRules.optional(), implicit: CacheRules.optional() }).nullable().optional(),
}).describe(
  "What one API of the provider accepts in a request for this model. Published only for a provider and API providers.dev has checked against the provider's documentation, so the block says the provider serves the model on this API even with no further fact. source: where that statement comes from, and of every fact sources does not name. Each fact: omitted when no source states it, null when providers.dev withholds it, false, 0 or [] when the provider states exactly that. thinking_types: each thinking.type wire value, true accepted, false rejected; a value not named is unknown. temperature: a non-default temperature is accepted, on api_version. tools_strict: a tool may carry strict. tools_updates: how the tool list may change mid-conversation ([]: it may not). tools_freeform: free-form tool input formats. tools_search: the API's tool search is offered. system_updates: system or developer messages are accepted after the first turn. cache_rules: per caching mode, the smallest prefix that caches, the most markers and where a marker may sit. Readers should read known keys only: facts may be added.",
);

export const Reading = O({
  model: S,
  name: S,
  listing_only: z.literal(true).optional(),
  access: ReadingAccess.optional(),
  release_date: S.optional(),
  variants: z.array(S).nonempty().optional(),
  limits: ReadingLimits.optional(),
  modalities: ReadingModalities.optional(),
  effort_levels: z.array(S).optional(),
  effort_default: S.optional(),
  apis: z.array(S).nonempty().optional(),
  effort_updates: z.record(S, z.union([z.literal(true), z.null()])).optional(),
  service_tiers: z.array(S).nonempty().optional(),
  price: Price.optional(),
  cache: Cache.optional(),
  request: z.record(S, RequestFacts).optional(),
});
export const ProviderReadings = O({
  provider: Provider,
  readings: z.array(Reading),
});
export const ProviderReadingResponse = One(ProviderReadings);
export type CacheJSON = z.infer<typeof Cache>;
export type CardJSON = z.infer<typeof Card>;
export type ProfileJSON = z.infer<typeof Profile>;
export type PriceJSON = z.infer<typeof Price>;
export type RequestFactsJSON = z.infer<typeof RequestFacts>;
export type RetentionOptionJSON = z.infer<typeof RetentionOption>;
export type ReadingJSON = z.infer<typeof Reading>;
export type ProviderReadingsJSON = z.infer<typeof ProviderReadings>;
export type ProviderReadingResponseJSON = z.infer<typeof ProviderReadingResponse>;

export const Status = z.enum(["contradicted", "not_contradicted", "unavailable"]);
export const PlanningComparison = O({
  documented: N.optional(),
  status: Status.optional(),
});
export const PlanningEntry = O({
  model: S,
  type: S.optional(),
  release_date: S.optional(),
  canonical_id: S.optional(),
  price_in: z.number().nonnegative().optional(),
  price_out: z.number().nonnegative().optional(),
  price_write: z.number().nonnegative().optional(),
  context: z.int().positive().optional(),
  input_cap: z.int().positive().optional(),
  max_output: z.int().positive().optional(),
  window: PlanningComparison.optional(),
  cache: PlanningComparison.optional(),
});
export const PlanningListingRow = O({
  id: S,
  released: Day.optional(),
  canonical: S.optional(),
  owner: S.optional(),
  removed_on: Day.optional(),
});
export const PlanningProvider = O({
  provider: Provider,
  entries: z.array(PlanningEntry),
  listing: z.array(PlanningListingRow),
});
export const Planning = O({
  providers: z.array(PlanningProvider),
});
export const PlanningResponse = One(Planning);
export type PlanningJSON = z.infer<typeof Planning>;
export type PlanningResponseJSON = z.infer<typeof PlanningResponse>;

export const ClaudeTtl = z.enum(["5m", "1h"]);
const Additions = O({ "cache.retention": ClaudeTtl.optional() }).nullable();
export const AccountForecast = O({
  gateway_protocol: z.literal(3),
  account: S,
  model: S,
  answered: z.array(Ref),
  expected: Ref.nullable(),
  adds: Additions,
  billing_mode: Str,
});
export const AnsweredAttempt = O({
  gateway_protocol: z.literal(3),
  request_id: S,
  attempt_id: S,
  account: S,
  entry: Ref.nullable(),
  api: Str,
  billing_mode: Str,
  block_ttls: z.array(ClaudeTtl.nullable()).nullable(),
  write_tokens: O({ "5m": Num, "1h": Num }).nullable(),
});

const JsonObject = z.record(z.string(), z.json());
export const ExampleCase = O({
  id: S,
  route: O({ provider: S, model: S }),
  facts: JsonObject,
  expect: JsonObject,
  client: S.optional(),
  body: JsonObject.optional(),
  block: JsonObject.optional(),
  snapshot: ProviderReadingResponse.optional(),
  snapshot_case: S.optional(),
  forecast: AccountForecast.optional(),
  forecast_block: O({
    ttl: ClaudeTtl.nullable(),
    preserved: z.boolean(),
    eligible: z.boolean().nullable(),
    client_default: z.enum(["claude:plan-default", "claude:subagent-default"]).nullable(),
  }).optional(),
  answer: AnsweredAttempt.pick({ request_id: true, attempt_id: true, account: true, entry: true }).optional(),
  observed_attempt: AnsweredAttempt.pick({ request_id: true, attempt_id: true, account: true, entry: true, api: true, write_tokens: true }).optional(),
  observation: O({ body: JsonObject.nullable(), status: z.string().nullable(), overage: z.string().nullable(), credential_attributed: z.boolean() }).optional(),
  total: N.nullable().optional(),
});
export const Examples = Snapshot.extend({
  directory: Directory,
  providers: z.array(ProviderReadings),
  cases: z.array(ExampleCase),
});
export type ExamplesJSON = z.infer<typeof Examples>;
