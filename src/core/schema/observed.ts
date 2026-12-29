import { z } from "zod";
import { HttpUrl } from "../http-url.ts";
import type { ClientKind } from "../safe.ts";
import { isoDate } from "./upstream.ts";

// ---- authored: public names for the measurement file's clients (data/authored/measurement-labels.yaml)
/** What a client the labels file does not describe is published as. */
export const OTHER_CLIENT = { id: "other", label: "Another client" } as const;

/**
 * The kind of a client as a file writes it (docs/design/sources-side-by-side.md, 2.3): `direct`, `own-client` or `proxy`.
 * `own_client`, the spelling of groundtruth's `client_kinds`, is read the same. Published as `own_client`.
 */
export const ClientKindText = z.enum(["direct", "own-client", "own_client", "proxy"]).transform((kind): ClientKind => (kind === "own-client" ? "own_client" : kind));

// One public client id has one label and one kind: several raw clients may share an id only with the same label and
// kind. So the label and the kind of a published client are functions of its id, and nothing depends on which of its
// evaluations comes first. The id `other` is taken by OTHER_CLIENT and keeps its label.
export const MeasurementLabels = z
  .strictObject({
    clients: z.record(z.string(), z.strictObject({ id: z.string().min(1), label: z.string().min(1), kind: ClientKindText })),
    omit_note_parts_mentioning: z.array(z.string().min(1)).default([]),
  })
  .superRefine((file, ctx) => {
    const seen = new Map<string, { raw: string | null; label: string; kind: ClientKind | null }>([[OTHER_CLIENT.id, { raw: null, label: OTHER_CLIENT.label, kind: null }]]);
    for (const [raw, client] of Object.entries(file.clients)) {
      const before = seen.get(client.id);
      if (!before) {
        seen.set(client.id, { raw, label: client.label, kind: client.kind });
        continue;
      }
      // `other` is a label, not a client: it has no kind of its own.
      if (before.label === client.label && (before.raw === null || before.kind === client.kind)) continue;
      if (before.label === client.label) {
        ctx.addIssue({
          code: "custom",
          path: ["clients", raw, "kind"],
          message: `Public client id "${client.id}" has two kinds: "${before.raw}" (${before.kind}) and "${raw}" (${client.kind}). One public client id has one kind.`,
        });
        continue;
      }
      const first = before.raw === null ? `a client the file does not describe ("${before.label}")` : `"${before.raw}" ("${before.label}")`;
      ctx.addIssue({
        code: "custom",
        path: ["clients", raw, "label"],
        message: `Public client id "${client.id}" has two labels: ${first} and "${raw}" ("${client.label}"). One public client id has one label.`,
      });
    }
  });

export type MeasurementLabels = z.infer<typeof MeasurementLabels>;

// ---- measurements (observed.json from groundtruth)
/**
 * The counting rules groundtruth's builder applied to every cache run (its docs/counting-rules.md): the control (`walk`:
 * a control that missed ends the run), the on-time checks an age needs, the ratio past which the next age checked is a
 * jump, whether an older run of a setting stands where the newest is held back, and the document.
 */
export const CountingRules = z.looseObject({
  version: z.int().min(1),
  control: z.string(),
  min_samples: z.int().min(1),
  sparse_ratio: z.number().positive(),
  revive: z.boolean(),
  doc: z.string(),
});

export type CountingRules = z.infer<typeof CountingRules>;

/**
 * The proof of a value of the measurements file (groundtruth's docs/proof.md): `met` exactly when `reasons` is empty;
 * the clients by the file's ids; `not_applicable` only where it applies, a client and why. A proof that contradicts
 * itself is refused rather than read one way or another.
 */
export const ObservedProof = z
  .looseObject({
    met: z.boolean(),
    clients_present: z.array(z.string()),
    clients_missing: z.array(z.string()),
    reasons: z.array(z.string().min(1)),
    not_applicable: z.record(z.string(), z.string()).optional(),
  })
  .superRefine((proof, ctx) => {
    if (proof.met !== (proof.reasons.length === 0)) ctx.addIssue({ code: "custom", path: ["met"], message: `A proof is met exactly when it gives no reason; this one is ${proof.met ? "met with reasons" : "not met and gives no reason"}.` });
    if (proof.met && proof.clients_missing.length > 0) ctx.addIssue({ code: "custom", path: ["clients_missing"], message: "A proof that is met misses no client." });
  });

export type ObservedProof = z.infer<typeof ObservedProof>;

const check = z.looseObject({ age: z.string().optional(), age_s: z.number(), warm: z.number(), total: z.number() });

export const ObservedRun = z.looseObject({
  id: z.string(),
  route: z.string(),
  client: z.string(),
  model: z.string(),
  models_dev: z.string().nullable().optional(),
  base_model: z.string().nullable().optional(),
  options: z.record(z.string(), z.json()).optional(),
  date: isoDate,
  source: z.string(),
  control: z.looseObject({ warm: z.number(), total: z.number() }).optional(),
  checks: z.array(check).optional(),
  late_excluded: z.number().optional(),
  last_warm_s: z.number().nullable().optional(),
  first_all_cold_s: z.number().nullable().optional(),
  latest: z.boolean().optional(),
  // When the run counts, and what it gives: groundtruth's counting rules (its docs/counting-rules.md), decided once in
  // its builder. The site reads them and walks no check of its own.
  /** The run gives a value (0 is one). False: it is held back (`why_not`). */
  counts: z.boolean(),
  /** The safe value of the run in seconds, 0 included. Null exactly when `counts` is false. */
  all_warm_through_s: z.int().min(0).nullable(),
  /** The age of the first miss; 0 = a control. Null = no miss. */
  first_miss_s: z.int().min(0).nullable(),
  /** The youngest age with an on-time check. Null = none. */
  tested_from_s: z.int().min(0).nullable(),
  /** Why the run gives no value: too few on-time checks (`thin`), or no timed check. Null exactly when it counts. */
  why_not: z.enum(["thin", "no_timed_check"]).nullable(),
  /** Ages with too few on-time checks, all warm, above the value and below the first miss; on a held-back run, those it was held back for. */
  thin_ages_s: z.array(z.int().min(0)),
  /** [value, next age checked] where that age is more than `sparse_ratio` times the value. Null = no jump. */
  unchecked_between_s: z.array(z.int().min(0)).length(2).nullable(),
  /** A documented lifetime the run never checked, below its first age not fully warm. Null = none. */
  unchecked_documented_age_s: z.int().min(0).nullable(),
  /** The run's request setting (`options` and `added_by_proxy`, whole), as 12 hex digits. */
  setting_id: z.string().regex(/^[0-9a-f]{12}$/),
  /** The run gives its setting's value: the newest of its route, client, model and setting that counts. */
  stands: z.boolean(),
  /** Set on runs taken with a client that lacked something the route needs; such runs are not published. */
  lacks: z.string().optional(),
  note: z.string().optional(),
  /** What sent the requests, with versions (groundtruth, from 2026-11-29); a key it does not give is not recorded. */
  tools: z.record(z.string(), z.string().nullable()).optional(),
  /** The fields of options a proxy added to the requests, which the client did not send (groundtruth, from 2026-11-29). */
  added_by_proxy: z.record(z.string(), z.json()).optional(),
  /** The size of the prompt the run cached, in tokens. Absent or null = not established. */
  prompt_tokens: z.int().min(0).nullable().optional(),
  /** Whether the run's value meets the owner's bar (groundtruth, from 2026-12-03, its docs/proof.md). Absent in older files. Cache runs only: a limits row carries none. */
  proof: ObservedProof.optional(),
  /** The id of the newer current run that replaces this stale one (groundtruth's `replaced_by`, with `stale`). */
  replaced_by: z.string().optional(),
})
  // A run has one check result per age: groundtruth keys a run's checks by age, also where one run continues another.
  // A file that holds an age twice is wrong, and is refused rather than read in an order-dependent way.
  .superRefine((run, ctx) => {
    const seen = new Set<number>();
    for (const [index, item] of (run.checks ?? []).entries()) {
      if (seen.has(item.age_s)) {
        ctx.addIssue({ code: "custom", path: ["checks", index, "age_s"], message: `Run "${run.id}" has two checks at age ${item.age_s} s. A run has one check result per age.` });
      }
      seen.add(item.age_s);
    }
    // A run whose counting fields contradict each other is refused rather than read one way or another.
    const refuse = (path: string, message: string): void => ctx.addIssue({ code: "custom", path: [path], message: `Run "${run.id}" ${message}` });
    const value = run.all_warm_through_s;
    if (run.counts && value === null) refuse("all_warm_through_s", "counts and has no all_warm_through_s. A run that counts gives a value, 0 included.");
    if (!run.counts && value !== null) refuse("all_warm_through_s", `does not count and has all_warm_through_s ${value}. A run held back gives no value.`);
    if (run.counts !== (run.why_not === null)) refuse("why_not", run.counts ? `counts and says why not (${run.why_not}).` : "does not count and does not say why.");
    if (value !== null && value > 0 && run.first_miss_s !== null && value >= run.first_miss_s) {
      refuse("all_warm_through_s", `has all_warm_through_s ${value}, not below its first_miss_s ${run.first_miss_s}. A value is below the first miss.`);
    }
    if (run.stands && !run.counts) refuse("stands", "stands and does not count. The run that stands is one that counts.");
  });

export type ObservedRun = z.infer<typeof ObservedRun>;

/** How a limits row is named in a refusal: its route, client and model, the three that make it one row. */
const limitRow = (row: { route: string; client: string; model: string }): string => `The limits row of route "${row.route}", client "${row.client}", model "${row.model}"`;

/** The fields of a limits row that count tokens. */
const LIMIT_TOKEN_FIELDS = ["context", "output", "input_accepted", "input_refused", "input_read", "output_accepted"] as const;

export const ObservedLimit = z
  .looseObject({
    route: z.string(),
    client: z.string(),
    model: z.string(),
    models_dev: z.string().nullable().optional(),
    base_model: z.string().nullable().optional(),
    context: z.number().nullable().optional(),
    output: z.number().nullable().optional(),
    input_accepted: z.number().optional(),
    input_refused: z.number().optional(),
    /** The largest input for which the reply showed it was read to the end. Absent or null = not checked. */
    input_read: z.number().nullable().optional(),
    output_accepted: z.number().optional(),
    note: z.string().optional(),
    /** The day the requests were sent. Absent = read from the folder name in `source`. */
    date: isoDate.nullable().optional(),
    source: z.string(),
  })
  // A row that contradicts itself is refused rather than read one way or another (docs/design/usable-input-window.md, 6).
  .superRefine((row, ctx) => {
    // Every number of a row is a count of tokens: a whole number, 0 or more. A fraction would be published as it is.
    for (const field of LIMIT_TOKEN_FIELDS) {
      const value = row[field];
      if (value !== undefined && value !== null && !(Number.isInteger(value) && value >= 0)) {
        ctx.addIssue({ code: "custom", path: [field], message: `${limitRow(row)} has ${field} ${value}. A token count is a whole number, 0 or more.` });
      }
    }
    const accepted = row.input_accepted;
    const refused = row.input_refused;
    const named = row.context ?? undefined;
    const read = row.input_read ?? undefined;
    if (accepted !== undefined && refused !== undefined && !(accepted < refused)) {
      ctx.addIssue({ code: "custom", path: ["input_accepted"], message: `${limitRow(row)} has input_accepted ${accepted}, not below its input_refused ${refused}. An input accepted is below one refused.` });
    }
    if (accepted !== undefined && named !== undefined && accepted > named) {
      ctx.addIssue({ code: "custom", path: ["input_accepted"], message: `${limitRow(row)} has input_accepted ${accepted}, above its context ${named}. An input accepted fits in the window the route names.` });
    }
    if (read !== undefined && accepted === undefined) {
      ctx.addIssue({ code: "custom", path: ["input_read"], message: `${limitRow(row)} has input_read ${read} and no input_accepted. An input read to the end was accepted.` });
    }
    if (read !== undefined && accepted !== undefined && read > accepted) {
      ctx.addIssue({ code: "custom", path: ["input_read"], message: `${limitRow(row)} has input_read ${read}, above its input_accepted ${accepted}. An input read to the end was accepted.` });
    }
  });

export type ObservedLimit = z.infer<typeof ObservedLimit>;

export const ObservedKnown = z.looseObject({
  route: z.string(),
  client: z.string(),
  model: z.string(),
  ttl_s: z.number(),
  basis: z.string(),
  source: z.string(),
  when: z.record(z.string(), z.json()).optional(),
});

/**
 * A run the measurements file leaves out, and why. One marked no_cached_tokens (groundtruth, from 2026-11-29) is an own
 * client's run in which no reply reported a cached token: it names its route, client, model, date, raw result and the
 * mark in words ("the Devin CLI reported no cached tokens"), and the entry's page says it.
 */
export const ObservedExcluded = z
  .looseObject({
    id: z.string(),
    reason: z.string(),
    route: z.string().optional(),
    client: z.string().optional(),
    model: z.string().optional(),
    models_dev: z.string().nullable().optional(),
    date: isoDate.optional(),
    source: z.string().optional(),
    no_cached_tokens: z.literal(true).optional(),
    mark: z.string().min(1).optional(),
  })
  .superRefine((item, ctx) => {
    if (!item.no_cached_tokens) return;
    for (const field of ["route", "client", "model", "date", "source", "mark"] as const) {
      if (item[field] === undefined) ctx.addIssue({ code: "custom", path: [field], message: `The excluded run "${item.id}" is marked no_cached_tokens and has no ${field}.` });
    }
  });

export type ObservedExcluded = z.infer<typeof ObservedExcluded>;

/** The one cache lifetime a provider serves a model with, in words, from the published runs it names (groundtruth, from 2026-11-29). */
export const ObservedServed = z.looseObject({
  route: z.string(),
  model: z.string(),
  models_dev: z.string().nullable().optional(),
  ttl_s: z.int().min(1),
  text: z.string().min(1),
  runs: z.array(z.string()).min(1),
});

export type ObservedServed = z.infer<typeof ObservedServed>;

/**
 * A client of the measurements file: a text that describes it, as today, or an object that may state its kind
 * (docs/design/sources-side-by-side.md, section 13, point 4). Both are read.
 */
export const ObservedClient = z.union([z.string(), z.looseObject({ kind: ClientKindText.optional() })]);

export const ObservedFile = z
  .looseObject({
    schema: z.number(),
    repository: HttpUrl,
    routes: z.record(z.string(), z.string()),
    clients: z.record(z.string(), ObservedClient),
    /** The kind of each client, beside `clients`. Absent in files written before groundtruth added it. */
    client_kinds: z.record(z.string(), ClientKindText).optional(),
    /** How each route is reached: with an API key or a login. Read and checked; the entry's own access decides which kind counts. */
    route_kinds: z.record(z.string(), z.enum(["api_key", "login"])).optional(),
    /** The counting rules in force, as groundtruth gives them; published in /api/v1/meta as `counting_rules`. */
    counting_rules: CountingRules,
    cache: z.array(ObservedRun),
    limits: z.array(ObservedLimit).default([]),
    known: z.array(ObservedKnown).default([]),
    /** Runs left out, and why. Absent in files written before groundtruth published it. */
    excluded: z.array(ObservedExcluded).optional(),
    /** The one cache lifetime a provider serves a model with. Absent in files written before 2026-11-29. */
    served: z.array(ObservedServed).optional(),
  })
  // One limits row per route, client and model: a new measurement of the same three replaces the row. A file with
  // two is refused rather than read in an order-dependent way, as a run with two checks at one age is.
  .superRefine((file, ctx) => {
    const seen = new Set<string>();
    for (const [index, row] of file.limits.entries()) {
      const key = JSON.stringify([row.route, row.client, row.model]);
      if (seen.has(key)) ctx.addIssue({ code: "custom", path: ["limits", index], message: `${limitRow(row)} is in the file twice. There is one limits row per route, client and model.` });
      seen.add(key);
    }
  });

export type ObservedFile = z.infer<typeof ObservedFile>;
