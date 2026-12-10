import { z } from "zod";
import { HttpUrl } from "../http-url.ts";
import { PROVIDER_ID, isoDate } from "./upstream.ts";
import { Evidence, Access } from "./authored.ts";

// ---- authored: introductory prices folded on imported entries (data/authored/introductory-prices.yaml)
/**
 * One dated rule of an imported entry's price that is an introductory or promotional price, named with the entry.
 * The entry shows the price that follows it (the owner's word, 2026-11-30). `when` is the rule's condition as
 * models.dev writes it: `{ date: { gte: … } }` (the price changes from that day: the change is folded into the price)
 * or `{ date: { lt: … } }` (the price before that day is the introductory one: the rule is dropped). `factor` names a
 * multiplier, `sets` the prices of the overrides with that condition; exactly one of the two, as models.dev has it.
 * `date` is the day providers.dev wrote or last reviewed the fold, used as this correction's evidence date.
 */
export const IntroductoryFold = z
  .strictObject({
    /** `provider/model` of the imported entry. */
    entry: z.string().regex(/^[^/]+\/.+$/, "Write the entry as provider/model"),
    /** The day providers.dev wrote or last reviewed this fold. */
    date: isoDate,
    when: z.strictObject({ date: z.union([z.strictObject({ gte: isoDate }), z.strictObject({ lt: isoDate })]) }),
    factor: z.json().optional(),
    sets: z.record(z.string(), z.json()).optional(),
    reason: z.string().min(1),
  })
  .superRefine((fold, ctx) => {
    if ((fold.factor === undefined) === (fold.sets === undefined)) ctx.addIssue({ code: "custom", message: "A fold names a multiplier (`factor`) or the overrides' prices (`sets`): exactly one of the two." });
    if (fold.sets !== undefined && "lt" in fold.when.date) ctx.addIssue({ code: "custom", path: ["when"], message: "An override folds only from its date on (`gte`)." });
  });

export type IntroductoryFold = z.infer<typeof IntroductoryFold>;

export const IntroductoryPrices = z.strictObject({ folds: z.array(IntroductoryFold).default([]) }).superRefine((file, ctx) => {
  const seen = new Set<string>();
  file.folds.forEach((fold, index) => {
    const key = `${fold.entry} ${JSON.stringify(fold.when)}`;
    if (seen.has(key)) ctx.addIssue({ code: "custom", path: ["folds", index], message: `${fold.entry} has two folds of the same rule.` });
    seen.add(key);
  });
});

export type IntroductoryPrices = z.infer<typeof IntroductoryPrices>;

// ---- authored: rules over the whole catalog (data/authored/catalog-rules.yaml)
/**
 * Leaves out the versions of a model family before a given one, at every provider, whoever added the entry. An
 * editorial choice of providers.dev, not a statement about a provider: it carries a reason and a date, no evidence.
 */
export const FamilyExclusion = z.strictObject({
  /** Names the rule in /api/v1/meta. */
  id: z.string().regex(/^[a-z0-9][a-z0-9.-]*$/),
  /** The published `family` of the entries the rule looks at, exactly as models.dev writes it; or a list of families that one rule covers. */
  family: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
  /**
   * The word next to which the version is written ("opus" in claude-opus-4-1, claude-3-opus), or several words (gpt,
   * chatgpt). The word stands alone: "opus" is not read in "opusdistill" or "magnum-opus".
   */
  word: z.union([z.string().regex(/^[a-z]+$/), z.array(z.string().regex(/^[a-z]+$/)).min(1)]),
  /** The first version that is kept: major, or major.minor. Every version below it is left out, every one from it on is kept. */
  before: z.string().regex(/^\d{1,2}(\.\d)?$/),
  /** Words that, written right after `word` in a model id instead of a version, make the entry an alias that is kept (claude-opus-latest). */
  aliases: z.array(z.string().regex(/^[a-z]+$/)).default([]),
  /** Where the version is read, in this order: the first that has one counts. */
  read: z.array(z.enum(["id", "canonical_id", "name"])).min(1).default(["id", "canonical_id", "name"]),
  /** True: two digits written together right after the word are major and minor (gpt-56 is 5.6, gpt-61 is 6.1). A version 10 or above cannot be told from them. */
  joined_digits: z.boolean().default(false),
  /** An entry of the family with no version where the rule reads: `report` publishes it and reports a dataset issue; `keep` publishes it, silently (a moving alias, a model with numbering of its own). */
  no_version: z.enum(["report", "keep"]).default("report"),
  /** What the rule leaves out, in words, as published. */
  leaves_out: z.string().min(1),
  reason: z.string().min(1),
  /** The day the rule was decided (YYYY-MM-DD). */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export type FamilyExclusion = z.infer<typeof FamilyExclusion>;

/** A day (YYYY-MM-DD) that bounds a span of release dates. */
const SpanDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * Leaves out every entry whose published `release_date` falls in a span, at every provider, whatever its family or type.
 * Read from the published release date only. A date given to the month (2025-03) counts as the first day of that
 * month. An entry with no release date, or with one of the file's placeholder dates, is kept.
 */
export const ReleaseExclusion = z
  .strictObject({
    id: z.string().regex(/^[a-z0-9][a-z0-9.-]*$/),
    /** The first day of the span (inclusive). Left out = no lower bound. */
    from: SpanDay.optional(),
    /** The first day after the span (exclusive). Left out = no upper bound. */
    before: SpanDay.optional(),
    leaves_out: z.string().min(1),
    reason: z.string().min(1),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
  .superRefine((rule, ctx) => {
    if (rule.from === undefined && rule.before === undefined) ctx.addIssue({ code: "custom", message: "A release rule needs `from`, `before` or both." });
    if (rule.from !== undefined && rule.before !== undefined && rule.from >= rule.before) ctx.addIssue({ code: "custom", path: ["before"], message: "`before` must be after `from`." });
  });

export type ReleaseExclusion = z.infer<typeof ReleaseExclusion>;

export const CatalogRules = z
  .strictObject({
    exclude: z.array(FamilyExclusion).default([]),
    /** Rules by release date. They apply after every `exclude` rule, to what is still in the catalog. */
    exclude_released: z.array(ReleaseExclusion).default([]),
    /** Release dates that stand for "not known" rather than a date (1970-01-01): an entry with one is kept by every release rule. What the API publishes for it is not changed. */
    placeholder_release_dates: z.array(z.string().regex(/^\d{4}-\d{2}(-\d{2})?$/)).default([]),
  })
  .superRefine((rules, ctx) => {
    const seen = new Set<string>();
    for (const [key, list] of [["exclude", rules.exclude], ["exclude_released", rules.exclude_released]] as const) {
      list.forEach((rule, index) => {
        if (seen.has(rule.id)) ctx.addIssue({ code: "custom", path: [key, index, "id"], message: `Two rules have the id "${rule.id}".` });
        seen.add(rule.id);
      });
    }
  });

export type CatalogRules = z.infer<typeof CatalogRules>;

// ---- authored: why a subscription entry has no reference price (data/authored/no-reference.yaml)
/**
 * Why a subscription entry is counted at no API price, where the build cannot say it from the catalog: the entry's
 * model has no API, or which model it is cannot be told. Never a price and never a model: an entry whose model is known
 * gets its canonical_id with an override, and its reference price follows.
 */
export const NoReferenceStatement = z.strictObject({
  /** `provider/model` of the subscription entry. */
  entry: z.string().regex(/^[^/]+\/.+$/, "Write the entry as provider/model"),
  unknown: z.strictObject({ kind: z.enum(["no_api_model", "not_established", "not_listed"]), text: z.string().min(1) }),
  reason: z.string().min(1),
  evidence: z.array(Evidence).min(1),
});

export type NoReferenceStatement = z.infer<typeof NoReferenceStatement>;

export const NoReference = z.strictObject({ entries: z.array(NoReferenceStatement).default([]) }).superRefine((file, ctx) => {
  const seen = new Set<string>();
  file.entries.forEach((rule, index) => {
    if (seen.has(rule.entry)) ctx.addIssue({ code: "custom", path: ["entries", index], message: `${rule.entry} has two statements.` });
    seen.add(rule.entry);
  });
});

export type NoReference = z.infer<typeof NoReference>;

// ---- authored: access classification (data/authored/access.yaml)
export const AccessRules = z.strictObject({
  default: Access,
  default_basis: z.string(),
  patterns: z.array(z.strictObject({ match: z.string(), access: Access, basis: z.string() })).default([]),
  providers: z.record(z.string(), z.strictObject({ access: Access, basis: z.string(), source: HttpUrl.optional() })).default({}),
});

export type AccessRules = z.infer<typeof AccessRules>;

// ---- authored: where each measured route lands (data/authored/routes.yaml)
export const RouteMap = z.record(z.string(), z.strictObject({ provider: z.string().regex(PROVIDER_ID) }));

export type RouteMap = z.infer<typeof RouteMap>;

// ---- authored: known delisted catalog targets with archived measurements (data/authored/retired-observations.yaml)
export const RetiredObservation = z.strictObject({
  entry: z.string().regex(/^[a-z0-9][a-z0-9._-]*\/.+$/),
  delisted: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().min(1),
});

export const RetiredObservations = z
  .strictObject({ entries: z.array(RetiredObservation).default([]) })
  .superRefine((file, ctx) => {
    const seen = new Set<string>();
    file.entries.forEach((item, index) => {
      if (seen.has(item.entry)) ctx.addIssue({ code: "custom", path: ["entries", index, "entry"], message: `Duplicate retired observation target ${item.entry}.` });
      seen.add(item.entry);
    });
  });

export type RetiredObservations = z.infer<typeof RetiredObservations>;
