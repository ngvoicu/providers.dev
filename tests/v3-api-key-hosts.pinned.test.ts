// The hosts that several providers of the catalog share today, by name. An import may drop one of the providers; no host
// that is still shared can be assigned (tests/v3-api-key-hosts.test.ts).
import { join } from "node:path";
import { expect, it } from "vitest";
import { collectCrossCatalogHostOwners } from "../src/core/v3/api-key-hosts.ts";
import { loadUpstream } from "../scripts/lib/sync.ts";
import { ROOT } from "./helpers.ts";
import { catalog } from "./v3-published.ts";

/** All 16 observed shared host collisions across the catalog that must never be assigned as a generic API-key host. */
const OBSERVED_SHARED_COLLISIONS = [
  "api.anthropic.com",
  "127.0.0.1",
  "api.cloudflare.com",
  "generativelanguage.googleapis.com",
  "api.llmgateway.io",
  "api.minimax.cn",
  "api.minimax.io",
  "opencode.ai",
  "api.perplexity.ai",
  "api.stepfun.ai",
  "api.stepfun.com",
  "tokenhub.tencentmaas.com",
  "api.code.umans.ai",
  "ark.cn-beijing.volces.com",
  "api.z.ai",
  "open.bigmodel.cn",
] as const;

it("detects all 16 observed shared host collisions in the repo catalog", () => {
  const upstream = loadUpstream(join(ROOT, "data"))!.catalog;
  const { allOwners } = collectCrossCatalogHostOwners({ upstream, before: { providers: Object.keys(catalog), entries: [] }, catalog });
  for (const sharedHost of OBSERVED_SHARED_COLLISIONS) {
    const owners = [...(allOwners.get(sharedHost) ?? [])];
    expect(owners.length, `expected collision on ${sharedHost}, got ${JSON.stringify(owners)}`).toBeGreaterThanOrEqual(2);
  }
  expect([...allOwners.get("api.z.ai")!]).toEqual(expect.arrayContaining(["zai", "zai-coding-plan"]));
  expect([...allOwners.get("generativelanguage.googleapis.com")!]).toEqual(expect.arrayContaining(["google", "google-ai-ultra"]));
});
