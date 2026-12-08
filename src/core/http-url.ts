import { z } from "zod";

/** External HTTP(S) URL; rejects javascript:, data:, and other non-web schemes that bare z.url() accepts. */
export const HttpUrl = z.url({ protocol: /^https?$/ });
