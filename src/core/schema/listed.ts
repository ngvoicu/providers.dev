import { z } from "zod";
import { PROVIDER_ID, isoDate } from "./upstream.ts";
import { Evidence } from "./authored.ts";

// ---- listings (src/core/listings.ts). The fields a source can state of a listed model, written once: an authored
// statement (data/authored/listings/) and a model of the discovery file (listed.json) take the same. A field left out
// is not stated.
//
// Every string has a pattern and a length limit, and none may look like an e-mail address or a credential: what the
// discovery file holds is published as it is, and it is written from the owner's logins. A value that fails refuses
// the whole file (the sync keeps the last good copy).
const nonEmpty = z.string().min(1);

/** An e-mail address anywhere in the text. */
export const EMAIL_SHAPED = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;

/**
 * A credential: a known token prefix (OpenAI and Anthropic sk-, GitHub ghp_ gho_ ghu_ ghs_ ghr_ github_pat_, Slack
 * xox., Google AIza and ya29., a JWT's eyJ), or 24 letters and digits in a row, which no model id or name has.
 */
export const TOKEN_SHAPED = /(^|[^a-z0-9])(sk-|gh[opusr]_|github_pat_|xox[a-z]-|aiza|ya29\.|eyj[a-z0-9_-]{8})|[a-z0-9]{24}/i;

const safe = (pattern: RegExp, max: number, what: string) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(pattern, `Not ${what}.`)
    .refine((value) => !EMAIL_SHAPED.test(value), "Looks like an e-mail address.")
    .refine((value) => !TOKEN_SHAPED.test(value), "Looks like a credential.");

/** A model id as a request names it: letters, digits and . _ : / @ + -, at most 128 characters. */
export const ListingModelId = safe(/^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/, 128, "a model id");

/** A short, plain display name: letters, digits, spaces and . , - _ / + ( ), at most 80 characters. */
const displayName = safe(/^[A-Za-z0-9][A-Za-z0-9 .,_/+()-]*$/, 80, "a plain display name");

/** A lab or a modality or a level: lower-case words. */
const word = (max: number) => safe(/^[a-z0-9][a-z0-9._/+-]*$/, max, "a lower-case word");

/** A plan name: a word or two, no figures with units, prices or quotas. */
const planName = safe(/^[A-Za-z][A-Za-z0-9 ._+-]*$/, 32, "a short plan name");

export const ListingFields = z.strictObject({
  name: displayName.optional(),
  owner: word(64).optional(),
  released: z.string().regex(/^\d{4}-\d{2}(-\d{2})?$/, "Use a date like 2026-11-13 or 2026-11.").optional(),
  context_window: z.int().positive().optional(),
  max_input: z.int().positive().optional(),
  max_output: z.int().positive().optional(),
  input_modalities: z.array(word(64)).max(32).optional(),
  output_modalities: z.array(word(64)).max(32).optional(),
  reasoning: z
    .strictObject({
      supported: z.boolean().optional(),
      levels: z.array(word(32)).max(16).optional(),
      budget_min: z.int().min(0).optional(),
      budget_max: z.int().min(0).optional(),
      can_disable: z.boolean().optional(),
      dynamic: z.boolean().optional(),
      disable_with: word(32).optional(),
    })
    .optional(),
  web_search: z.boolean().optional(),
  aliases: z.array(ListingModelId).max(32).optional(),
  variants: z.array(ListingModelId).max(32).optional(),
  plans: z.array(planName).max(16).optional(),
  hidden: z.boolean().optional(),
  /** The day the vendor's own page says the model is (or was) removed from the list. Since API 1.16.0. */
  removed_on: isoDate.optional(),
});

export type ListingFields = z.infer<typeof ListingFields>;

/**
 * data/authored/listings/<provider>.yaml: what providers.dev states of a provider's model list, each statement with a
 * reason and evidence. `list` is an authored list of the provider's models (the second source of a listing's models);
 * `rules` state fields of models, by id or for every model of the listing (`all`).
 */
export const AuthoredListing = z
  .strictObject({
    provider: z.string().regex(PROVIDER_ID),
    list: z
      .strictObject({
        models: z.array(ListingModelId).min(1),
        reason: nonEmpty,
        evidence: z.array(Evidence).min(1),
      })
      .optional(),
    rules: z
      .array(
        z.strictObject({
          models: z.union([z.literal("all"), z.array(ListingModelId).min(1)]),
          set: ListingFields.refine((fields) => Object.keys(fields).length > 0, "Set at least one field."),
          reason: nonEmpty,
          evidence: z.array(Evidence).min(1),
        }),
      )
      .default([]),
  })
  .superRefine((file, ctx) => {
    if (!file.list && file.rules.length === 0) ctx.addIssue({ code: "custom", message: "A listing file needs a list, a rule, or both." });
    if (file.list && new Set(file.list.models).size !== file.list.models.length) ctx.addIssue({ code: "custom", path: ["list", "models"], message: "A model is in the list twice." });
  });

export type AuthoredListing = z.infer<typeof AuthoredListing>;

/**
 * groundtruth's discovery file, listed.json (schema 1), at the root of its repository beside observed.json: per
 * provider of the catalog, the day each vendor's own model list was read, the client that read it, and the models.
 *
 * Only values that cannot carry text are taken from it (`takeListed` in src/core/listings.ts): the model id, with a
 * strict pattern; the numbers; the booleans; reasoning levels, modalities and plan names from fixed lists, anything
 * else in those lists dropped from the row. Text fields (name, owner, released, aliases, variants, description,
 * disable_with) and the file's `repository` are accepted and never read: a listed model's name comes from its entry,
 * else from the id, and the evidence link is a constant of the code. A key the file does not know refuses it.
 */
/** A model id from the discovery file: lower-case letters, digits and . _ : / -, at most 64, no file name. */
export const LISTED_MODEL_ID = /^[a-z0-9][a-z0-9._:/-]{0,63}$/;

const ignored = z.unknown().optional();

const listedId = z
  .string()
  .regex(LISTED_MODEL_ID, "Not a model id.")
  .refine((value) => !/\.(json|ya?ml|txt|env|key|pem)$/.test(value), "Looks like a file name.")
  .refine((value) => !TOKEN_SHAPED.test(value), "Looks like a credential.");

const count = z.int().positive();

const words = z.array(z.string().max(64)).max(64);

export const ListedModel = z.strictObject({
  id: listedId,
  context_window: count.optional(),
  max_input: count.optional(),
  max_output: count.optional(),
  input_modalities: words.optional(),
  output_modalities: words.optional(),
  reasoning: z
    .strictObject({
      supported: z.boolean().optional(),
      levels: words.optional(),
      budget_min: z.int().min(0).optional(),
      budget_max: z.int().min(0).optional(),
      can_disable: z.boolean().optional(),
      dynamic: z.boolean().optional(),
      disable_with: ignored,
    })
    .optional(),
  web_search: z.boolean().optional(),
  plans: words.optional(),
  hidden: z.boolean().optional(),
  // Accepted, never read.
  name: ignored,
  owner: ignored,
  released: ignored,
  aliases: ignored,
  variants: ignored,
  description: ignored,
});

export type ListedModel = z.infer<typeof ListedModel>;

export const ListedFile = z
  .strictObject({
    schema: z.literal(1),
    // Accepted, never read: the evidence link of a listed listing is LISTED_PAGE in src/core/listings.ts.
    repository: ignored,
    providers: z.record(
      z.string().regex(PROVIDER_ID),
      z.strictObject({
        date: isoDate,
        client: z.string().max(64).regex(/^[a-z0-9][a-z0-9+._-]*$/),
        models: z.array(ListedModel).min(1),
      }),
    ),
  })
  .superRefine((file, ctx) => {
    for (const [provider, part] of Object.entries(file.providers)) {
      const seen = new Set<string>();
      part.models.forEach((model, index) => {
        if (seen.has(model.id)) ctx.addIssue({ code: "custom", path: ["providers", provider, "models", index, "id"], message: "A model is listed twice for one provider." });
        seen.add(model.id);
      });
    }
  });

export type ListedFile = z.infer<typeof ListedFile>;

/** The last attempt to fetch the discovery file: the `listed` key of data/sync-status.json. */
export const ListedSyncRecord = z.strictObject({
  last_attempt_at: z.string(),
  /** absent: the repository has no listed.json (no discovery yet); nothing changed. */
  status: z.enum(["updated", "unchanged", "absent", "failed"]),
  error: z.string().optional(),
});

export type ListedSyncRecord = z.infer<typeof ListedSyncRecord>;
