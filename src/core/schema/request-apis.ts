import { z } from "zod";
import { PROVIDER_ID } from "./upstream.ts";
import { Evidence } from "./authored.ts";

// ---- authored: data/authored/request-apis.yaml, the provider APIs whose request facts V3 publishes
/** One provider API providers.dev has checked against the provider's documentation. */
const RequestApi = z.strictObject({
  /** The API version the facts hold for, where the provider versions its API by request header. */
  api_version: z.string().min(1).optional(),
  /** The provider whose API this is, model for model: its facts are taken for the same model id. */
  same_api_as: z.string().regex(PROVIDER_ID).optional(),
  reason: z.string().min(1),
  evidence: z.array(Evidence).min(1),
});

export type RequestApi = z.infer<typeof RequestApi>;

export const RequestApisFile = z
  .record(z.string().regex(PROVIDER_ID), z.record(z.string().regex(/^[a-z][a-z0-9-]*$/), RequestApi))
  .superRefine((file, context) => {
    for (const [provider, apis] of Object.entries(file)) {
      for (const [api, line] of Object.entries(apis)) {
        const target = line.same_api_as;
        if (target === undefined) continue;
        const path = [provider, api, "same_api_as"];
        const other = file[target]?.[api];
        if (target === provider) context.addIssue({ code: "custom", path, message: "A provider's API is not the same API as its own." });
        else if (!other) context.addIssue({ code: "custom", path, message: `${target} has no line for ${api} here: its facts are not checked.` });
        else if (other.same_api_as !== undefined) context.addIssue({ code: "custom", path, message: `${target}'s ${api} is itself another provider's: name that provider.` });
        else if (other.api_version !== line.api_version) context.addIssue({ code: "custom", path, message: `${target}'s ${api} holds for another API version.` });
      }
    }
  });

export type RequestApisFile = z.infer<typeof RequestApisFile>;
