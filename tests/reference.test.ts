// What a subscription entry is counted at (src/core/reference.ts): its own documented price, the API list price of
// the entry pricing.reference_ref names, or none with a reason the API states. api_twin, api_twin_unknown_reason and
// counted_price (1.18.0) are deprecated mirrors of the reference price, derived from the same choice.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { resolve, type ResolveInput } from "../src/core/resolve.ts";
import { entryHtml } from "../src/core/render/entry.ts";
import { buildIndex, summarize } from "../src/core/entries.ts";
import { CACHE_AGES_S } from "../src/core/cache.ts";
import { ChangedLedger } from "../src/core/changed.ts";
import type { JsonObject } from "../src/core/merge.ts";
import { NoReference, ext, type AccessRules, type Catalog, type Evidence, type UpstreamCatalog } from "../src/core/schema.ts";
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
        "model-d-fast": { id: "model-d-fast", name: "Model D Fast", canonical_id: "lab/model-d", cost: cost(3, 9) },
      },
    },
    "lab-login": {
      id: "lab-login",
      name: "Lab login",
      models: {
        "with-canonical": { id: "with-canonical", name: "A", canonical_id: "lab/model-a" },
        "model-b": { id: "model-b", name: "B" },
        "by-canonical-of-entry": { id: "by-canonical-of-entry", name: "C", canonical_id: "lab/model-c" },
        "by-own-id": { id: "by-own-id", name: "D", canonical_id: "lab/model-d-fast" },
        "gone": { id: "gone", name: "Gone", canonical_id: "lab/model-gone" },
        "own-model": { id: "own-model", name: "Own" },
        "unmapped": { id: "unmapped", name: "Unmapped" },
      },
    },
  };
}

const statements = NoReference.parse({ entries: [{ entry: "lab-login/own-model", unknown: { kind: "no_api_model", text: "The vendor's own model." }, reason: "No API.", evidence }] });
const canonicalB = { provider: "lab-login", rules: [{ models: ["model-b"], set: { canonical_id: "lab/model-b" }, reason: "The lab's page names it.", evidence }] };
const input = (more: Partial<ResolveInput> = {}): ResolveInput => ({ upstream: upstream(), additions: [], overrides: [canonicalB], access, routes: {}, upstreamDate: "2026-11-30", noReference: statements, ...more });
const entry = (catalog: Catalog, ref: string) => {
  const at = ref.indexOf("/");
  return ext(catalog[ref.slice(0, at)]!.models[ref.slice(at + 1)]!);
};

describe("the reference price of a subscription entry", () => {
  const { catalog, issues } = resolve(input());

  it("is the maker's entry its canonical model names: that id, else the one whose canonical model it is", () => {
    expect(entry(catalog, "lab-login/with-canonical").pricing).toMatchObject({ billing: "reference", reference_ref: "lab/model-a" });
    expect(entry(catalog, "lab-login/by-canonical-of-entry").pricing.reference_ref).toBe("lab/model-c-fast");
    // The entry of the canonical model's very id counts, whatever canonical model it names itself.
    expect(entry(catalog, "lab-login/by-own-id").pricing.reference_ref).toBe("lab/model-d-fast");
  });

  it("follows a canonical model providers.dev sets with an override", () => {
    expect(entry(catalog, "lab-login/model-b").pricing).toMatchObject({ billing: "reference", reference_ref: "lab/model-b" });
  });

  it("is none with a reason where there is none: stated, worked out from the catalog, or reported as unmapped", () => {
    expect(entry(catalog, "lab-login/own-model").api_twin_unknown_reason).toEqual({ kind: "no_api_model", text: "The vendor's own model.", date: "2026-11-30", evidence_url: "https://example.com/models" });
    expect(entry(catalog, "lab-login/gone").api_twin_unknown_reason).toMatchObject({ kind: "not_listed", text: "The maker's API provider lab has no entry model-gone in the catalog." });
    expect(entry(catalog, "lab-login/unmapped").api_twin_unknown_reason?.kind).toBe("not_established");
    expect(issues.filter((issue) => ["reference-unmapped", "no-reference-orphan", "no-reference-redundant"].includes(issue.code)).map((issue) => [issue.code, issue.target])).toEqual([["reference-unmapped", "lab-login/unmapped"]]);
  });

  it("mirrors the reference in the deprecated api_twin and counted_price, and nothing else", () => {
    for (const ref of ["lab-login/with-canonical", "lab-login/model-b", "lab-login/by-own-id"]) {
      const record = entry(catalog, ref);
      expect(record.api_twin?.id).toBe(record.pricing.reference_ref);
      expect(record.counted_price).toEqual(entry(catalog, record.pricing.reference_ref!).safe.price);
    }
    expect(entry(catalog, "lab-login/own-model")).toMatchObject({ api_twin: null, counted_price: null });
    expect(entry(catalog, "lab/model-a")).toMatchObject({ api_twin: null, api_twin_unknown_reason: null, counted_price: null });
  });

  it("reports a statement the reference makes needless", () => {
    const extra = NoReference.parse({ entries: [...statements.entries, { entry: "lab-login/with-canonical", unknown: { kind: "not_listed", text: "x" }, reason: "x", evidence }] });
    expect(resolve(input({ noReference: extra })).issues.some((issue) => issue.code === "no-reference-redundant" && issue.target === "lab-login/with-canonical")).toBe(true);
  });

  it("uses the entry's source date for its API twin and the referenced entry's date for its imported price", () => {
    const changed = ChangedLedger.parse({
      schema: 1,
      providers: {},
      entries: {
        "lab-login/with-canonical": { changed: "2026-12-01", sha256: "0000000000000001" },
        "lab/model-a": { changed: "2026-11-23", sha256: "0000000000000002" },
      },
    });
    const { catalog } = resolve(input({ upstreamChanged: changed }));
    const subscription = entry(catalog, "lab-login/with-canonical");
    expect(subscription.changed["models.dev"]).toBe("2026-12-01");
    expect(subscription.api_twin?.date).toBe("2026-12-01");
    expect(subscription.safe.price.sources.find(({ source }) => source === "models.dev")?.date).toBe("2026-11-23");
  });
});

describe("the entry's page", () => {
  const { catalog } = resolve(input());
  const index = buildIndex(catalog, "test", "2026-11-30T00:00:00Z", "2026-11-30T00:00:00Z");
  const page = (ref: string): string => {
    const summary = index.entries.find((item) => item.ref === ref)!;
    return entryHtml({ summary, provider: index.providers.find((item) => item.id === summary.provider)!, model: catalog[summary.provider]!.models[summary.model]!, today: { date: new Date("2026-11-30T00:00:00Z"), stale_after_days: 90 }, cache_ages_s: CACHE_AGES_S });
  };

  it("names the reference of a subscription entry's price, and gives no second line for it", () => {
    expect(page("lab-login/model-b")).toContain('API list prices of <a href="/entries/lab/model-b"><code>lab/model-b</code></a>, as a reference: within the plan\'s included usage, this subscription is not billed per token.');
    expect(page("lab-login/model-b")).not.toContain("No API price to count it at");
  });

  it("says why a subscription entry has no price to count it at", () => {
    expect(page("lab-login/own-model")).toContain("No API price to count it at: The vendor&#39;s own model.");
  });
});

// The data as authored and as published (the last where `npm run data` has run).
describe("data/authored/no-reference.yaml", () => {
  const file = NoReference.parse(parseYaml(readFileSync(join(ROOT, "data/authored/no-reference.yaml"), "utf8")));
  it("rests every statement on a documented page", () => {
    for (const item of file.entries) expect(item.evidence.some((one) => one.kind === "documented")).toBe(true);
  });
});

type PublishedRecord = ReturnType<typeof ext>;
const API = join(ROOT, "data/published/site/api.json");
describe.skipIf(!existsSync(API))("what every published subscription entry is counted at", () => {
  const catalog = JSON.parse(readFileSync(API, "utf8")) as Record<string, { models: Record<string, JsonObject & { providers_dev: PublishedRecord }> }>;
  const records = Object.entries(catalog).flatMap(([provider, item]) => Object.entries(item.models).map(([model, one]) => [`${provider}/${model}`, one.providers_dev] as const));
  const byRef = new Map<string, PublishedRecord>(records);
  const subscription = records.filter(([, record]) => record.access === "subscription");
  const generatedAt = (JSON.parse(readFileSync(join(ROOT, "data/published/site/data/meta.json"), "utf8")) as { generated_at: string }).generated_at;
  const summaryOf = (ref: string) => {
    const at = ref.indexOf("/");
    return summarize(ref.slice(0, at), catalog[ref.slice(0, at)]!.models[ref.slice(at + 1)]!, 0, generatedAt);
  };

  it("has its own price, or a reference_ref to a listed API entry, or a stated reason", () => {
    expect(subscription.length).toBeGreaterThan(0);
    const broken = subscription.flatMap(([ref, record]) => {
      const { billing, reference_ref: target } = record.pricing;
      if (billing === "per_use") return target === null ? [] : [`${ref}: own price with a reference`];
      if (billing === "reference") return target !== null && byRef.get(target)?.access === "api" && summaryOf(ref).price_from === target ? [] : [`${ref}: reference ${target} is not a listed API entry`];
      if (billing === "not_applicable") return record.api_twin_unknown_reason !== null ? [] : [`${ref}: no price and no reason`];
      return [`${ref}: billing ${billing}`];
    });
    expect(broken).toEqual([]);
  });

  it("gives the deprecated api_twin and counted_price exactly the reference, and nothing on any other entry", () => {
    const wrong = records.filter(([, record]) => {
      const target = record.access === "subscription" && record.pricing.billing === "reference" ? record.pricing.reference_ref : null;
      if (target === null) return record.api_twin !== null || record.counted_price !== null || (record.api_twin_unknown_reason !== null) !== (record.access === "subscription" && record.pricing.billing === "not_applicable");
      return record.api_twin?.id !== target || JSON.stringify(record.counted_price) !== JSON.stringify(byRef.get(target)?.safe.price) || record.api_twin_unknown_reason !== null;
    }).map(([ref]) => ref);
    expect(wrong).toEqual([]);
  });

  it("keeps Devin's own documented prices (Muse Wonder, which Devin does not price, keeps the reference)", () => {
    expect(records.filter(([ref, record]) => ref.startsWith("devin/") && record.pricing.billing !== "per_use").map(([ref]) => ref)).toEqual(["devin/muse-wonder-1-0"]);
  });

  it("counts the Claude login's Opus 5.5 and Fable 5.2 at Anthropic's API prices, with their model's name and output limit", () => {
    const opus = summaryOf("claude-subscription/claude-opus-5-5");
    expect([opus.name, opus.family, opus.pricing.reference_ref, opus.price_from, opus.price_in, opus.price_out, opus.max_output]).toEqual(["Claude Opus 5.5", "claude-opus", "anthropic/claude-opus-5-5", "anthropic/claude-opus-5-5", 4, 20, 128000]);
    const fable = summaryOf("claude-subscription/claude-fable-5-2");
    expect([fable.name, fable.pricing.reference_ref, fable.price_in, fable.price_out, fable.max_output]).toEqual(["Claude Fable 5.2", "anthropic/claude-fable-5-2", 8, 40, 128000]);
  });
});
