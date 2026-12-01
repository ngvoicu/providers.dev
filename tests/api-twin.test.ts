// The API twin of a subscription entry and the price it is counted at (API 1.18.0, src/core/twin.ts): every
// subscription entry has a twin or says why not, and its counted price is the twin's safe price, whole.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { resolve, type ResolveInput } from "../src/core/resolve.ts";
import { entryHtml } from "../src/core/render.ts";
import { buildIndex, summarize } from "../src/core/entries.ts";
import { CACHE_AGES_S } from "../src/core/cache.ts";
import type { JsonObject } from "../src/core/merge.ts";
import { ApiTwins, ext, type AccessRules, type Catalog, type Evidence, type UpstreamCatalog } from "../src/core/schema.ts";
import { ROOT } from "./helpers.ts";

const evidence: Evidence[] = [{ kind: "documented", url: "https://example.com/models", date: "2026-11-30" }];
const access: AccessRules = { default: "api", default_basis: "default", patterns: [{ match: "-login$", access: "subscription", basis: "by name" }], providers: {} };
const cost = (input: number, output: number) => ({ text: { input: { price: input }, output: { price: output } } });

function upstream(): UpstreamCatalog {
  return {
    lab: {
      id: "lab",
      name: "Lab",
      models: {
        "model-a": { id: "model-a", name: "Model A", cost: cost(4, 20) },
        "model-b": { id: "model-b", name: "Model B", cost: cost(2, 10) },
        "model-c-fast": { id: "model-c-fast", name: "Model C Fast", canonical_id: "lab/model-c", cost: cost(1, 5) },
      },
    },
    "lab-login": {
      id: "lab-login",
      name: "Lab login",
      models: {
        "with-canonical": { id: "with-canonical", name: "A", canonical_id: "lab/model-a" },
        "model-b": { id: "model-b", name: "B" },
        "by-canonical-of-entry": { id: "by-canonical-of-entry", name: "C", canonical_id: "lab/model-c" },
        "gone": { id: "gone", name: "Gone", canonical_id: "lab/model-gone" },
        "own-model": { id: "own-model", name: "Own" },
        "unmapped": { id: "unmapped", name: "Unmapped" },
      },
    },
    "other-login": { id: "other-login", name: "Other login", models: { "model-a": { id: "model-a", name: "A" } } },
  };
}

const twins = ApiTwins.parse({
  providers: [{ provider: "other-login", lab: "lab", reason: "Same ids as the lab's API.", evidence }],
  entries: [
    { entry: "lab-login/model-b", twin: "lab/model-b", reason: "The lab's page names it.", evidence },
    { entry: "lab-login/own-model", twin: null, unknown: { kind: "no_api_model", text: "The vendor's own model." }, reason: "No API.", evidence },
  ],
});

const input = (more: Partial<ResolveInput> = {}): ResolveInput => ({ upstream: upstream(), additions: [], overrides: [], access, routes: {}, upstreamDate: "2026-11-30", apiTwins: twins, ...more });
const entry = (catalog: Catalog, ref: string) => {
  const at = ref.indexOf("/");
  return ext(catalog[ref.slice(0, at)]!.models[ref.slice(at + 1)]!);
};

describe("the API twin of a subscription entry", () => {
  const { catalog, issues } = resolve(input());

  it("takes the canonical model first: the maker's entry of that id, else the one whose canonical model it is", () => {
    expect(entry(catalog, "lab-login/with-canonical").api_twin).toEqual({ id: "lab/model-a", basis: "canonical_id", source: null, date: "2026-11-30" });
    expect(entry(catalog, "lab-login/by-canonical-of-entry").api_twin?.id).toBe("lab/model-c-fast");
  });

  it("takes an authored rule where the canonical model names none: for one entry, or for a whole login by the same id", () => {
    expect(entry(catalog, "lab-login/model-b").api_twin).toEqual({ id: "lab/model-b", basis: "authored", source: "https://example.com/models", date: "2026-11-30" });
    expect(entry(catalog, "other-login/model-a").api_twin).toEqual({ id: "lab/model-a", basis: "authored", source: "https://example.com/models", date: "2026-11-30" });
  });

  it("is null with a reason where there is none, and says so of an entry nobody mapped", () => {
    expect(entry(catalog, "lab-login/own-model").api_twin).toBeNull();
    expect(entry(catalog, "lab-login/own-model").api_twin_unknown_reason).toEqual({ kind: "no_api_model", text: "The vendor's own model.", date: "2026-11-30", evidence_url: "https://example.com/models" });
    expect(entry(catalog, "lab-login/gone").api_twin_unknown_reason).toMatchObject({ kind: "not_listed", text: "The maker's API provider lab has no entry model-gone in the catalog." });
    expect(entry(catalog, "lab-login/unmapped").api_twin_unknown_reason?.kind).toBe("not_established");
    expect(issues.filter((issue) => issue.code.startsWith("api-twin")).map((issue) => [issue.code, issue.target])).toEqual([["api-twin-unmapped", "lab-login/unmapped"]]);
  });

  it("counts the entry at the twin's safe price, copied whole, and nothing on an entry with no twin", () => {
    for (const ref of ["lab-login/with-canonical", "lab-login/model-b", "other-login/model-a"]) {
      const record = entry(catalog, ref);
      expect(record.counted_price).toEqual(entry(catalog, record.api_twin!.id).safe.price);
      expect(record.counted_price?.sources[0]).toMatchObject({ source: "models.dev" });
    }
    expect(entry(catalog, "lab-login/with-canonical").counted_price?.sources[0]).toMatchObject({ input: 4, output: 20 });
    expect(entry(catalog, "lab-login/own-model").counted_price).toBeNull();
  });

  it("leaves the entry's own price as it was", () => {
    expect(entry(catalog, "lab-login/model-b").pricing.billing).toBe("not_applicable");
    expect(entry(catalog, "lab-login/model-b").safe.price.source).toBeNull();
  });

  it("gives an API entry no twin, no reason and no counted price", () => {
    expect(entry(catalog, "lab/model-a")).toMatchObject({ api_twin: null, api_twin_unknown_reason: null, counted_price: null });
  });

  it("refuses a twin of another canonical model", () => {
    const wrong = ApiTwins.parse({ entries: [{ entry: "lab-login/gone", twin: "lab/model-a", reason: "Nearest.", evidence }] });
    const { issues: found } = resolve(input({ apiTwins: wrong }));
    expect(found.some((issue) => issue.level === "error" && issue.code === "api-twin-conflict" && issue.target === "lab-login/gone")).toBe(true);
  });

  it("refuses a rule that names a twin and a reason, or neither", () => {
    expect(() => ApiTwins.parse({ entries: [{ entry: "a/b", twin: null, reason: "x", evidence }] })).toThrow();
    expect(() => ApiTwins.parse({ entries: [{ entry: "a/b", twin: "c/d", unknown: { kind: "no_api_model", text: "x" }, reason: "x", evidence }] })).toThrow();
  });
});

describe("the entry's page", () => {
  const { catalog } = resolve(input());
  const index = buildIndex(catalog, "test", "2026-11-30T00:00:00Z", "2026-11-30T00:00:00Z");
  const page = (ref: string): string => {
    const summary = index.entries.find((item) => item.ref === ref)!;
    return entryHtml({ summary, provider: index.providers.find((item) => item.id === summary.provider)!, model: catalog[summary.provider]!.models[summary.model]!, today: { date: new Date("2026-11-30T00:00:00Z"), stale_after_days: 90 }, cache_ages_s: CACHE_AGES_S, imported: "2026-11-30" });
  };

  it("says what a subscription entry is counted at, linking the twin", () => {
    expect(page("lab-login/model-b")).toContain('Counted at the API price of <a href="/entries/lab/model-b"><code>lab/model-b</code></a>: $2 / $10 per 1M tokens (input / output)');
  });

  it("says why a subscription entry is counted at no API price", () => {
    expect(page("lab-login/own-model")).toContain("Counted at no API price: The vendor&#39;s own model.");
  });

  it("says nothing of it on an API entry", () => {
    expect(page("lab/model-a")).not.toContain("Counted at");
  });
});

// The data as authored and as published (the last where `npm run data` has run).
describe("data/authored/api-twins.yaml", () => {
  const file = ApiTwins.parse(parseYaml(readFileSync(join(ROOT, "data/authored/api-twins.yaml"), "utf8")));
  it("rests every rule on a documented page", () => {
    for (const rule of [...file.providers, ...file.entries]) expect(rule.evidence.some((item) => item.kind === "documented")).toBe(true);
  });
});

type PublishedRecord = ReturnType<typeof ext>;
const API = join(ROOT, "data/published/site/api.json");
describe.skipIf(!existsSync(API))("the published catalog", () => {
  const catalog = JSON.parse(readFileSync(API, "utf8")) as Record<string, { models: Record<string, { providers_dev: PublishedRecord }> }>;
  const records = Object.entries(catalog).flatMap(([provider, item]) => Object.entries(item.models).map(([model, entry]) => [`${provider}/${model}`, entry.providers_dev] as const));
  const byRef = new Map<string, PublishedRecord>(records);

  it("gives every subscription entry an API twin, or none with a reason", () => {
    const subscription = records.filter(([, record]) => record.access === "subscription");
    expect(subscription.length).toBeGreaterThan(0);
    const missing = subscription.filter(([, record]) => (record.api_twin === null) === (record.api_twin_unknown_reason === null)).map(([ref]) => ref);
    expect(missing).toEqual([]);
    for (const [, record] of subscription) if (record.api_twin) expect(byRef.get(record.api_twin.id)?.access).toBe("api");
  });

  it("counts every subscription entry with a twin at exactly the twin's safe price", () => {
    const wrong = records.filter(([, record]) => record.api_twin !== null && JSON.stringify(record.counted_price) !== JSON.stringify(byRef.get(record.api_twin.id)?.safe.price)).map(([ref]) => ref);
    expect(wrong).toEqual([]);
    expect(records.filter(([, record]) => record.api_twin === null && record.counted_price !== null)).toEqual([]);
  });

  it("gives no entry that is no subscription a twin", () => {
    expect(records.filter(([, record]) => record.access !== "subscription" && (record.api_twin !== null || record.api_twin_unknown_reason !== null || record.counted_price !== null)).map(([ref]) => ref)).toEqual([]);
  });

  // What a client reads: its own documented price, the API price of the entry pricing.reference_ref names, or none
  // with a reason the API states. The summaries are made as the index makes them (summarize, at generated_at).
  const generatedAt = (JSON.parse(readFileSync(join(ROOT, "data/published/site/data/meta.json"), "utf8")) as { generated_at: string }).generated_at;
  const summaryOf = (ref: string) => {
    const at = ref.indexOf("/");
    return summarize(ref.slice(0, at), catalog[ref.slice(0, at)]!.models[ref.slice(at + 1)]! as unknown as JsonObject, 0, generatedAt);
  };

  it("has for every subscription entry its own price, or a reference_ref to a listed API entry, or a stated reason", () => {
    const broken = records.filter(([, record]) => record.access === "subscription").flatMap(([ref, record]) => {
      const { billing, reference_ref: target } = record.pricing;
      if (billing === "per_use") return target === null ? [] : [`${ref}: own price with a reference`];
      if (billing === "reference") return target !== null && byRef.get(target)?.access === "api" && summaryOf(ref).price_from === target ? [] : [`${ref}: reference ${target} is not a listed API entry`];
      return record.api_twin === null && record.api_twin_unknown_reason !== null ? [] : [`${ref}: ${billing} with no reason`];
    });
    expect(broken).toEqual([]);
  });

  it("names the same entry as reference_ref and as api_twin", () => {
    expect(records.filter(([, record]) => record.pricing.billing === "reference" && record.api_twin?.id !== record.pricing.reference_ref).map(([ref]) => ref)).toEqual([]);
  });

  it("keeps Devin's own documented prices (Muse Wonder, which Devin does not price, keeps the reference)", () => {
    expect(records.filter(([ref, record]) => ref.startsWith("devin/") && record.pricing.billing !== "per_use").map(([ref]) => ref)).toEqual(["devin/muse-wonder-1-0"]);
  });

  it("counts the Claude login's Opus 5.5 and Fable 5.2 at Anthropic's API prices", () => {
    const opus = summaryOf("claude-subscription/claude-opus-5-5");
    expect([opus.pricing.reference_ref, opus.price_from, opus.price_in, opus.price_out]).toEqual(["anthropic/claude-opus-5-5", "anthropic/claude-opus-5-5", 4, 20]);
    expect(summaryOf("claude-subscription/claude-fable-5-2").pricing.reference_ref).toBe("anthropic/claude-fable-5-2");
  });

  it("counts the Claude login's Opus 5.5 at Anthropic's $4 / $20, and the Codex login's GPT-6.2 Sol at OpenAI's", () => {
    const opus = byRef.get("claude-subscription/claude-opus-5-5")!;
    expect(opus.api_twin?.id).toBe("anthropic/claude-opus-5-5");
    const stated = opus.counted_price!.sources.find((item) => item.source === opus.counted_price!.source);
    expect([stated?.input, stated?.output]).toEqual([4, 20]);
    expect(byRef.get("openai-codex/gpt-6.2-sol")!.api_twin?.id).toBe("openai/gpt-6.2-sol");
  });
});

