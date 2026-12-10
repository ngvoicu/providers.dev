import { z } from "zod";
import { HttpUrl } from "../http-url.ts";
import type { Exclusion } from "../schema.ts";
import { date, EvidenceSchema } from "./common.ts";

// ---- metadata, envelopes, errors
const issue = z.looseObject({ level: z.enum(["error", "warning", "notice"]), code: z.string(), target: z.string(), message: z.string() });

export const MetaSchema = z
  .looseObject({
    api_version: z.literal("v1"),
    upstream_schema: z.string(),
    dataset_version: z.string().describe("A hash of the catalog and summaries. It changes when their data changes. ETags identify each response representation separately."),
    generated_at: z.iso.datetime(),
    counts: z.strictObject({
      providers: z.int(),
      entries: z.int().describe("Provider-model entries."),
      models: z.int().describe("Canonical models."),
      added_providers: z.int(),
      added_entries: z.int(),
      corrected_entries: z.int(),
      evaluated_entries: z.int(),
      cache_evaluations: z.int(),
      limit_evaluations: z.int(),
    }),
    cache_ages_s: z.array(z.int()).describe("The ages, in seconds, that every table of cache results by age has a column for, after the control at age 0. Results at other ages are in the data at their exact age."),
    stale_after_days: z.int().positive().describe("providers.dev evidence (a correction, an evaluation, a measured lifetime) whose date is more than this many days before today is shown as stale. The API publishes the dates and this number, set once when the data is built; a reader applies it to its own date. Imported models.dev values carry no such date and are never stale."),
    upstream: z
      .strictObject({
        source: z.string(),
        schema: z.string(),
        fetched_at: z.string(),
        checked_at: z.string(),
        etag: z.string().nullable(),
        commit: z.string().nullable().describe("The models.dev commit of the import. Null = not known."),
        commit_date: z.string().nullable(),
        sha256: z.string(),
        providers: z.int(),
        models: z.int(),
      })
      .describe("The models.dev import this dataset is built on."),
    measurements: z
      .strictObject({ source: z.string(), fetched_at: z.string(), checked_at: z.string(), etag: z.string().nullable(), sha256: z.string(), repository: HttpUrl })
      .nullable()
      .describe("The results repository the evaluations come from. Null = the dataset has no evaluations file."),
    counting_rules: z
      .strictObject({
        version: z.int().min(1).describe("The version of the rules."),
        control: z.string().describe("What a control that missed does. walk: it is the first step of the walk, and ends the evaluation at once with a lifetime of 0."),
        min_samples: z.int().min(1).describe("The on-time checks an age needs to hold. An age with fewer, all served from the cache, says nothing: it neither holds nor ends the lifetime. One that missed is always a miss."),
        sparse_ratio: z.number().positive().describe("Where the next age checked after an evaluation's lifetime is more than this many times the lifetime, the evaluation says so (unchecked_between_s)."),
        revive: z.boolean().describe("true: where the newest evaluation of a client and setting is held back, the newest one that counts gives the value (stands)."),
        doc: HttpUrl.describe("The rules, written out, in the results repository."),
      })
      .nullable()
      .describe("Since 1.15.0. The rules the cache evaluations are counted by, as the results repository gives them: when an evaluation gives a lifetime, and which evaluation of a setting gives the value. Null = the dataset has no evaluations file."),
    sync: z
      .strictObject({ last_attempt_at: z.string().nullable(), last_attempt_ok: z.boolean().nullable(), last_error: z.string().nullable() })
      .describe("The last attempt to import. All null = no attempt is recorded."),
    exclusions: z
      .array(
        z.strictObject({
          kind: z.enum(["entry", "provider", "rule"]).describe("entry or provider: an override left it out, with its evidence. rule: a catalog-wide rule, an editorial choice of providers.dev, left out every entry it matches."),
          target: z.string().describe("The entry (provider/model), the provider id, or the rule id."),
          leaves_out: z.string().nullable().describe("What a rule leaves out, in words. Null for an entry or a provider."),
          reason: z.string(),
          date: z.string().nullable().describe("The day a rule was decided (YYYY-MM-DD). Null for an entry or a provider: its evidence carries the dates."),
          evidence: z.array(EvidenceSchema).describe("The sources for an entry or a provider. Empty for a rule: an editorial choice cites none."),
          entries: z.int().min(0).describe("How many entries it removed in this build."),
        }) satisfies z.ZodType<Exclusion>,
      )
      .describe("What is left out of the catalog: one item per excluded entry or provider, and one per catalog-wide rule, never a list of the entries a rule removed."),
    issues: z.array(issue).describe("Corrections and evaluations that no longer match an entry."),
    license: z.looseObject({
      data: z.string(),
      upstream: z.string(),
      notice: z.string(),
      pi: z.string().describe("Pi's catalog: its project, licence and copyright line. Since 1.2.0."),
      pi_notice: z.string().describe("Where the Pi block of an entry comes from, and that providers.dev is not affiliated with Pi. Since 1.2.0."),
    }),
    pi: z
      .strictObject({
        source: z.string().describe("The address Pi's catalog is imported from."),
        snapshot: z
          .strictObject({
            fetched_at: z.string().describe("When the Pi data of this dataset was imported."),
            checked_at: z.string().describe("When Pi last confirmed that it had not changed."),
            etag: z.string().nullable(),
            last_modified: z.string().nullable().describe("The Last-Modified of Pi's answer, as sent."),
            revision: z.string().nullable().describe("Pi's own revision of its catalog, as sent."),
            sha256: z.string(),
            providers: z.int().describe("Provider ids in Pi's catalog."),
            models: z.int().describe("Models in Pi's catalog."),
          })
          .nullable()
          .describe("The Pi import this dataset is built on. Null = it is built without Pi data: no entry has a Pi block."),
        sync: z
          .strictObject({ last_attempt_at: z.string().nullable(), last_attempt_ok: z.boolean().nullable(), last_error: z.string().nullable() })
          .describe("The last attempt to import Pi's catalog. All null = no attempt is recorded. A failed attempt leaves the snapshot above as it was. `sync` beside `upstream` speaks of models.dev and the evaluations only."),
        counts: z
          .strictObject({
            entries_with_block: z.int().describe("Entries with a Pi block."),
            left_out_models: z.int().describe("Pi models whose entry providers.dev leaves out (exclusions)."),
            unmatched_models: z.int().describe("Pi models that belong to no entry. Nothing of them is published."),
          })
          .describe("The three add up to snapshot.models."),
      })
      .describe("Pi's model catalog, the second imported source: where it came from, whether the last import worked, and how much of it is in this dataset. Since 1.2.0."),
    listings: z
      .strictObject({
        count: z.int().min(0).describe("Listings in this dataset."),
        models: z.int().min(0).describe("Models in them, all listings together."),
        by_basis: z
          .strictObject({ listed: z.int().min(0), "providers.dev": z.int().min(0), "models.dev": z.int().min(0), "pi.dev": z.int().min(0) })
          .describe("Listings by basis: the highest-ranked source that has a list for the provider."),
        source: z.string().describe("The address groundtruth's discovery file, listed.json, is fetched from."),
        fetched_at: z.string().nullable().describe("When the discovery file this dataset is built on was fetched. Null = there is none."),
        checked_at: z.string().nullable().describe("When it was last confirmed unchanged. Null = there is none."),
        listed_at: date.nullable().describe("The newest day a provider's list in that file was read. Null = there is none."),
        sync: z
          .strictObject({ last_attempt_at: z.string().nullable(), last_attempt_ok: z.boolean().nullable(), last_error: z.string().nullable() })
          .describe("The last attempt to fetch the discovery file. All null = none is recorded. A failed attempt keeps the last good file."),
      })
      .describe("The provider model lists (exposed via /api/v2/readings/{provider}) and the discovery file they read. Since 1.5.0."),
    provider_docs: z
      .array(
        z.strictObject({
          id: z.string().describe("The set's id, for example anthropic-docs."),
          name: z.string().describe("The set's name, as the website names the source provider-docs: for example Anthropic's documentation."),
          providers: z.array(z.string()).describe("The providers whose entries the set speaks for. Never a reseller."),
          pages: z
            .array(
              z.strictObject({
                url: HttpUrl.describe("The page, as evidence_url names it."),
                read: date.describe("The day a person read the page into the set."),
                confirmed: date.nullable().describe("The last day a check of the live page found it stating the set's values. Null = never checked."),
                status: z.enum(["confirmed", "differs", "unreadable", "unchecked"]).describe("What the last check of the live page found: confirmed (it states the set's values), differs (it states another value, which is then not published), unreadable (it could not be read without doubt), unchecked (no check has run)."),
              }),
            )
            .describe("The pages the set reads, each with its dates."),
        }),
      )
      .describe("Since 1.27.0. The sets of the providers' own documentation the source provider-docs reads (safe.<quantity>.sources): one item per set, every key always present. Empty = none."),
  })
  .describe("The dataset: its version, what it holds and where it comes from.");
