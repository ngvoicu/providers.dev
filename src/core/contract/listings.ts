import { z } from "zod";
import type { Listing, ListingList, ListingLists, ListingModel, ListingReasoning, ListingReasoningSources, ListingSources } from "../listings.ts";
import { date, EvidenceSchema } from "./common.ts";

// ---- listings: every model a provider and access method offers, measured or not. Since 1.5.0.
const listingSource = z.enum(["listed", "providers.dev", "models.dev", "pi.dev"]);

const fieldSource = listingSource.nullable();

export const ListingReasoningSchema = z
  .strictObject({
    supported: z.boolean().nullable().describe("The model reasons (thinks) at all. Null = no source says."),
    levels: z.array(z.string()).nullable().describe("The reasoning levels a request can ask for, in the source's order, for example low, medium, high. Null = no source states them. Empty = the source states none."),
    budget_min: z.int().min(0).nullable().describe("The smallest thinking budget, in tokens. Null = not stated."),
    budget_max: z.int().min(0).nullable().describe("The largest thinking budget, in tokens. Null = not stated."),
    can_disable: z.boolean().nullable().describe("Thinking can be turned off. Null = not stated."),
    dynamic: z.boolean().nullable().describe("The model may choose its own budget. Null = not stated."),
    disable_with: z.string().nullable().describe("The vendor's word for off, where it is not the usual one. Null = not stated."),
  })
  .describe("What the sources say of a listed model's reasoning. Each key from the first source that states it.") satisfies z.ZodType<ListingReasoning>;

export const ListingReasoningSourcesSchema = z
  .strictObject({
    supported: fieldSource,
    levels: fieldSource,
    budget_min: fieldSource,
    budget_max: fieldSource,
    can_disable: fieldSource,
    dynamic: fieldSource,
    disable_with: fieldSource,
  })
  .describe("Per key of reasoning, the source that gave it. Null = no source states it.") satisfies z.ZodType<ListingReasoningSources>;

export const ListingSourcesSchema = z
  .strictObject({
    name: fieldSource,
    owner: fieldSource,
    released: fieldSource,
    context_window: fieldSource,
    max_input: fieldSource,
    max_output: fieldSource,
    input_modalities: fieldSource,
    output_modalities: fieldSource,
    reasoning: ListingReasoningSourcesSchema,
    web_search: fieldSource,
    aliases: fieldSource,
    variants: fieldSource,
    plans: fieldSource,
    hidden: fieldSource,
    removed_on: fieldSource.describe("Since 1.16.0."),
  })
  .describe("Per field of a listed model, the source that gave it: listed (the vendor's own list as one signed-in account received it, through groundtruth's discovery; another plan's list may differ), providers.dev (an authored statement with evidence), models.dev, pi.dev. Null = no source states it. Other values may be added.") satisfies z.ZodType<ListingSources>;

export const ListingModelSchema = z
  .strictObject({
    id: z.string().min(1).describe("The id a request names on this access method."),
    name: z.string().nullable().describe("The name from the first source that states one; where none does, the id (its source is then the first of listed_by). Never taken from the vendor's list."),
    owner: z.string().nullable().describe("The lab that makes the model. Null = not stated."),
    entry: z.strictObject({ provider: z.string(), model: z.string() }).nullable().describe("The catalog entry for this model on this provider, as in /api/v2/entries/{provider}/{model}. Null = listed, not an entry of the catalog."),
    canonical: z.string().nullable().describe("canonical_id of that entry. Null without an entry, or where the entry names none."),
    released: z.string().nullable().describe("The release date as the source writes it. Null = not stated."),
    context_window: z.int().positive().nullable().describe("Tokens: the window input and output share. Null = not stated; never 0. Where the entry has a measured input window, never from listed or pi.dev (since 1.6.1)."),
    max_input: z.int().positive().nullable().describe("Tokens: the most input, where the source states it apart from the window. Null = not stated. Where the entry has a measured input window, never from listed or pi.dev (since 1.6.1)."),
    max_output: z.int().positive().nullable().describe("Tokens: the most one response can hold. A maximum, not a default. Null = not stated."),
    input_modalities: z.array(z.string()).nullable().describe("The kinds of input: text, image, audio, video, pdf, and others as the source names them. Null = not stated."),
    output_modalities: z.array(z.string()).nullable().describe("The kinds of output. Null = not stated."),
    reasoning: ListingReasoningSchema.nullable().describe("Null = no source says anything about reasoning."),
    web_search: z.boolean().nullable().describe("The access method runs the vendor's own web search for this model. Null = not stated."),
    aliases: z.array(z.string()).describe("Other ids the access method accepts for the model, from an authored statement. Empty = none stated. Never taken from the vendor's list."),
    variants: z.array(z.string()).describe("The vendor's own ids where it has one id per reasoning level (Devin), from an authored statement. Empty where id itself is what a request names. Never taken from the vendor's list."),
    plans: z.array(z.string()).describe("Plan names the vendor's own list attaches to the model, from a fixed list of single words (free, go, plus, pro, team, business, enterprise, edu, education, max), in lower case; any other name is left out. Empty = none. No prices, allowances or quotas."),
    hidden: z.boolean().nullable().describe("The vendor's list marks the model as not shown in pickers. Null = not stated."),
    removed_on: date.nullable().describe("Since 1.16.0. The day the provider's own page says the model is removed from its list (a removal it announces, or one past), from an authored statement with evidence. Null = none stated."),
    listed_by: z.array(listingSource).min(1).describe("The sources whose list of the provider names this model, in the fixed order listed, providers.dev, models.dev, pi.dev. listed: the vendor's own list as one signed-in account received it, read through a client by groundtruth's discovery (on a subscription login, the model is offered on that account's plan; another plan's list may differ). The others are public or authored lists. Never empty. The date of each list is in the listing's lists. Since 1.6.0. Other values may be added."),
    changed: z.strictObject({
      "models.dev": date.nullable(),
      "pi.dev": date.nullable(),
    }).describe("The last day models.dev or Pi changed this listed model. Null where that source has no matching model."),
    sources: ListingSourcesSchema,
  })
  .describe("One model of a listing: what the sources state of it on this access method. A listed model need not be an entry.") satisfies z.ZodType<ListingModel>;

export const ListingListSchema = z
  .strictObject({
    listed_at: date.nullable().describe("The day the source was read: the discovery's date for listed, the import's date for models.dev and pi.dev, the newest evidence date for providers.dev. Null = not known."),
    model_count: z.int().min(0).describe("How many models this source's list names for the provider, less any providers.dev leaves out with evidence."),
  })
  .describe("One source's list of a provider. Since 1.6.0.") satisfies z.ZodType<ListingList>;

export const ListingListsSchema = z
  .strictObject({ listed: ListingListSchema.nullable(), "providers.dev": ListingListSchema.nullable(), "models.dev": ListingListSchema.nullable(), "pi.dev": ListingListSchema.nullable() })
  .describe("Per source, its list of the provider, with its date and size. Null = the source has no list for it. At least one is not null: the one basis names. Since 1.6.0.") satisfies z.ZodType<ListingLists>;

export const ListingSchema = z
  .strictObject({
    provider: z.string().describe("The provider id, as in /api/v1/providers/{provider}."),
    basis: listingSource.describe("The highest-ranked source that has a list for the provider, of four in a fixed order: listed (the vendor's own list as one signed-in account received it, read by groundtruth's discovery; another plan's list may differ), providers.dev (an authored list), models.dev (the imported entries of the provider), pi.dev (Pi's models of the provider). Since 1.6.0 the listing's models are those of every source with a list (lists), not of basis alone: a model basis does not name can be in models, and listed_by says which lists name each. Until 1.5.1 the models were taken whole from basis. Other values may be added."),
    listed_at: date.nullable().describe("The day basis was read: the discovery's date for listed, the import's date for models.dev and pi.dev, the newest evidence date for providers.dev. Null = not known. The date of every source is in lists."),
    lists: ListingListsSchema,
    client: z.string().nullable().describe("For listed: the public id of the client that read the vendor's list, as in data/authored/measurement-labels.yaml. Null otherwise."),
    client_label: z.string().nullable().describe("Its public label. Null with client."),
    evidence: z.array(EvidenceSchema).describe("Where the lists come from: the discovery file for listed, the authored evidence for providers.dev. Nothing for an imported list, whose date is in lists."),
    model_count: z.int().min(0).describe("How many models the listing has: every model any source lists, each once."),
    models: z.array(ListingModelSchema).nullable().describe("Every model any source lists for the provider, each once: the models of basis first, in its order, then each next source's models not named before, in its order (since 1.6.0). Null in /api/v1/listings without view=full, so that the answer has the same keys in both views."),
  })
  .describe("The model list of one provider and access method: every model the vendor's own list (as one signed-in account received it, read on a date through a named client; another plan's list may differ), an authored list, models.dev and Pi name for it, each with the sources that list it, completed by sourced statements. Not an evaluation: a listed model need not be an entry, and nothing of a listing is written into an entry. Since 1.5.0.") satisfies z.ZodType<Listing>;
