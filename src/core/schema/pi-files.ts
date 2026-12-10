import { z } from "zod";
import { PROVIDER_ID } from "./upstream.ts";
import { Evidence } from "./authored.ts";

// ---- authored: data/authored/pi-aliases.yaml (design/pi-source.md, section c)
const PiModelLine = z.strictObject({
  /** The model id of the entry, at the catalog's provider, that is this pi model under another spelling. */
  same_as: z.string().min(1),
  note: z.string().optional(),
});

const PiProviderLine = z
  .strictObject({
    /** The provider of the catalog that this pi provider id is. Left out where the catalog has the pi id itself. */
    same_as: z.string().regex(PROVIDER_ID).optional(),
    reason: z.string().min(1).optional(),
    evidence: z.array(Evidence).min(1).optional(),
    /** The day the model lines were checked against the report. Required when `models` has a line. */
    checked: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    models: z.record(z.string().min(1), PiModelLine).default({}),
  })
  .superRefine((line, context) => {
    if (line.same_as !== undefined && line.reason === undefined) context.addIssue({ code: "custom", path: ["reason"], message: "A provider line with same_as needs a reason." });
    if (line.same_as !== undefined && line.evidence === undefined) context.addIssue({ code: "custom", path: ["evidence"], message: "A provider line with same_as needs evidence." });
    const lines = Object.keys(line.models).length;
    if (lines > 0 && line.checked === undefined) context.addIssue({ code: "custom", path: ["checked"], message: "A provider line with model lines needs checked, the day they were checked against the report." });
    if (line.same_as === undefined && lines === 0) context.addIssue({ code: "custom", path: [], message: "A provider line needs same_as or at least one model line." });
  });

/** data/authored/pi-aliases.yaml: the adapter between pi's spelling and the catalog's. Only `same_as`, nothing else. */
export const PiAliases = z
  .strictObject({ providers: z.record(z.string().regex(PROVIDER_ID), PiProviderLine).default({}) })
  .superRefine((file, context) => {
    const seen = new Map<string, string>();
    for (const [id, line] of Object.entries(file.providers)) {
      if (line.same_as === undefined) continue;
      const first = seen.get(line.same_as);
      if (first !== undefined) context.addIssue({ code: "custom", path: ["providers", id, "same_as"], message: `Two pi provider ids, ${first} and ${id}, have the same same_as ${line.same_as}. One provider of the catalog is one pi provider.` });
      else seen.set(line.same_as, id);
    }
  });

export type PiAliases = z.infer<typeof PiAliases>;

// ---- authored: data/authored/pi-providers.yaml, which providers.dev provider each of Pi's providers is
/** One way into a Pi provider: the Pi import's match, none, or providers written here with a reason and evidence. */
const PiWayIn = z.union([
  z.literal("import"),
  z.literal("none"),
  z.strictObject({
    /** Empty: not on providers.dev. Several: one of them, not known which. */
    providers: z.array(z.string().regex(PROVIDER_ID)),
    reason: z.string().min(1),
    evidence: z.array(Evidence).min(1),
  }),
]);

export type PiWayIn = z.infer<typeof PiWayIn>;

export const PiProvidersFile = z.strictObject({
  providers: z.record(
    z.string().regex(PROVIDER_ID),
    z
      .strictObject({
        /** With an API key (and every sign-in Pi does not mark as a subscription). */
        api_key: PiWayIn,
        /** With a sign-in Pi marks as a subscription. Absent: Pi has none. */
        login: PiWayIn.optional(),
      })
      .superRefine((line, context) => {
        if (line.login === "none") context.addIssue({ code: "custom", path: ["login"], message: "Leave login out where Pi has no subscription login; none is for api_key." });
      }),
  ),
});

export type PiProvidersFile = z.infer<typeof PiProvidersFile>;
