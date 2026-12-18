import { z } from "zod";
import { PROVIDER_ID } from "./upstream.ts";
import { Evidence } from "./authored.ts";

// ---- authored: data/authored/pi-providers.yaml, which providers.dev provider each of Pi's providers is
/** One way into a Pi provider: the providers.dev provider with Pi's id, none, or providers written here with a reason and evidence. */
const PiWayIn = z.union([
  z.literal("same_id"),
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
