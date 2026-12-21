import { z } from "zod";
import { PROVIDER_ID } from "./upstream.ts";
import { Evidence } from "./authored.ts";

// ---- authored: data/authored/api-key-hosts.yaml, reviewed generic API-key hostnames published on V3 provider headers
const ApiKeyHostAssignment = z
  .strictObject({
    host: z.string().min(1),
    alias: z.literal(true).optional(),
    reason: z.string().min(1),
    evidence: z.array(Evidence).min(1).optional(),
  })
  .superRefine((item, ctx) => {
    if (item.alias && (!item.evidence || item.evidence.length === 0)) {
      ctx.addIssue({
        code: "custom",
        path: ["evidence"],
        message: "A reviewed alias host requires explicit evidence.",
      });
    }
  });

const ProviderApiKeyHostAssignments = z.strictObject({
  hosts: z.array(ApiKeyHostAssignment).min(1),
});

export type ApiKeyHostAssignment = z.infer<typeof ApiKeyHostAssignment>;
export const ApiKeyHostsFile = z.record(z.string().regex(PROVIDER_ID), ProviderApiKeyHostAssignments);
export type ApiKeyHostsFile = z.infer<typeof ApiKeyHostsFile>;
