import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as yaml } from "yaml";
import { CACHE_AGES_S } from "../src/core/cache.ts";
import { buildIndex } from "../src/core/entries.ts";
import { entryHtml } from "../src/core/render/entry.ts";
import { applyDocsCheck, docsCost, mergeDocsCheckFile, parseDocsYaml, ProviderDocsFile, ProviderDocsSetCheck } from "../src/core/provider-docs.ts";
import { checkTableDocsSet } from "../src/core/provider-docs/model-tables.ts";
import type { FetchedDocPage } from "../src/core/provider-docs/page-text.ts";
import { resolve } from "../src/core/resolve.ts";
import { retentionDifferences } from "../src/core/resolve/entry-cache.ts";
import { AccessRules, ext, OverrideFile, type UpstreamCatalog } from "../src/core/schema.ts";
import { entryBuilder } from "../src/core/v3/entries.ts";
import { select } from "../src/core/v3/rules.ts";
import { ROOT } from "./helpers.ts";

const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const docs = (provider: string) => ProviderDocsFile.parse(parseDocsYaml(read("data/authored/provider-docs/" + provider + ".yaml")));
const override = (provider: string) => OverrideFile.parse(yaml(read("data/authored/overrides/" + provider + ".yaml")));
const today = "2027-01-01";
const sets = ["meta", "alibaba", "zai", "zhipuai"].map(docs);
const overrides = ["meta", "alibaba", "zai-coding-plan"].map(override);
const providers = ["meta", "alibaba", "zai", "zhipuai", "zai-coding-plan", "alibaba-token-plan", "alibaba-token-plan-cn"];
const upstream: UpstreamCatalog = Object.fromEntries(providers.map((id) => [id, JSON.parse(read("data/upstream/providers/" + id + ".json"))]));
const access = AccessRules.parse(yaml(read("data/authored/access.yaml")));
const input = { upstream, access, overrides, providerDocs: sets, additions: [], routes: {}, upstreamDate: "2026-12-11" };
const max = "qwen4-max";
const small = "qwen4-35b-a3b";
const ember = "muse-ember-1.0";
const legal = "glm-5.3-flashx-legal";
const glm = "glm-5.4";

function fixtures(file: ProviderDocsFile, change?: [string, string, string]) {
  const fetched: Record<string, FetchedDocPage> = {};
  for (const [id, page] of Object.entries(file.pages)) {
    const url = page.url + ".md";
    let body = read("tests/fixtures/provider-docs/" + file.providers[0] + "/" + id + ".md");
    if (id === "qwen-pricing") body = read("tests/fixtures/provider-docs/alibaba/singapore.md");
    if (change && id === change[0]) {
      expect(body).toContain(change[1]);
      body = body.replace(change[1], change[2]);
    }
    fetched[id] = { ok: true, fetchUrl: url, finalUrl: url, redirected: false, httpStatus: 200, contentType: "text/markdown", format: "markdown", body };
  }
  return ProviderDocsSetCheck.parse(checkTableDocsSet({ file, today, fetched }));
}

describe("primary model cards, regional rates and cross-page evidence", () => {
  it.each(sets)("checks every authored page and every published quantity for $id", (file) => {
    const result = fixtures(file);
    for (const [id, page] of Object.entries(result.pages)) {
      expect(page, id).toMatchObject({ status: "confirmed", confirmed: today, unreadable: [], differences: [], warnings: [] });
      expect(page.matched_facts, id).toBe(page.total_facts);
      expect(page.total_facts).toBeGreaterThan(0);
    }
    for (const [id, model] of Object.entries(file.models)) {
      const expected = [...(model.limits ? ["input_window"] : []), ...(model.limits?.max_output ? ["max_output"] : []),
        ...(model.price ? ["price"] : []), ...(model.cache ? ["cache_short", "cache_long", "min_tokens", "max_breakpoints"] : [])];
      expect(Object.keys(result.values[id]!).sort(), id).toEqual(expected.sort());
      expect(Object.values(result.values[id]!).every((v) => v.status === "confirmed"), id).toBe(true);
    }
  });

  it.each([
    ["meta-prices", "$0.004", "$0.012", ember, "price"],
    ["meta-ember", "524,288", "262,144", ember, "max_output"],
    ["qwen-pricing", "$1.5 ", "$1.413 ", max, "price"],
    ["ali-35b", ">0.003<", ">0.006<", small, "price"],
    ["ali-glm", ">0.28<", ">0.26<", glm, "price"],
    ["ali-search", "$10.00", "$11.00", small, "price"],
    ["ali-cache", "TTL can only be `5m` or `1h`.", "TTL can only be `5m` or `2h`.", max, "cache_long"],
    ["ali-cache", "- The cached prefix must contain at least 1,024 tokens.", "- The cached prefix must contain at least 2,048 tokens.", small, "min_tokens"],
    ["zai-api", "maximum: 131072", "maximum: 65536", legal, "max_output"],
    ["zhipu-models", "1M | 128K", "2M | 128K", glm, "input_window"],
  ])("withdraws just the contradicted quantity on %s (%s)", (key, from, to, id, quantity) => {
    const file = sets.find((set) => key in set.pages)!;
    const result = fixtures(file, [key, from, to]);
    expect(result.pages[key]!.status).toBe("differs");
    const applied = applyDocsCheck(file, id, file.models[id]!, result);
    expect(applied.withdrawn.map((item) => item.quantity)).toEqual([quantity]);
  });

  it.each([
    ["meta-cache", "a hint, not a guarantee", "a guarantee"],
    ["meta-prices", "Up to 200K", "Up to 250K"],
    ["qwen-pricing", "Singapore (International)", "Singapore (Global)"],
    ["qwen-pricing", "USD per million", "CNY per million"],
    ["qwen-pricing", "Web search", "Web fetch"],
    ["qwen-pricing", "1,000 searches", "100 searches"],
    ["qwen-pricing", "US scope costs", "International scope costs"],
    ["qwen-pricing", "1 million free tokens", "1 million billed tokens"],
    ["qwen-pricing", "lists no free quota", "costs $2 per million tokens"],
    ["qwen-pricing", "Billing unit", "Per request"],
    ["ali-cache", "The default cache TTL is `5m` (5 minutes).", "The default cache TTL is `10m` (10 minutes)."],
    ["ali-35b", "Deployment scope: International", "Deployment scope: Global"],
    ["ali-35b", "Price (USD)", "Unit"],
    ["ali-search", "International deployment scope", "Global deployment scope"],
    ["zai-api", " - glm-5.3-flashx-legal", " - glm-5.3-flashx"],
    ["zhipu-models", "GLM-5.3-FlashX-Legal", "GLM-5.3-FlashX"],
    ["zai-pricing", "GLM-5.3-FlashX-Legal", "GLM-5.3-FlashX"],
  ])("keeps authored data on an unreadable or ambiguous %s (%s)", (key, from, to) => {
    const file = sets.find((set) => key in set.pages)!;
    const result = fixtures(file, [key, from, to]);
    expect(result.pages[key]!.status).toBe("unreadable");
    for (const [id, record] of Object.entries(file.models)) expect(applyDocsCheck(file, id, record, result).withdrawn).toEqual([]);
  });

  it.each([
    ["ali-search", "$10.00", "$11.00", small],
    ["zai-api", "maximum: 131072", "maximum: 65536", legal],
  ])("retains a withdrawal through a failed read until supporting evidence on %s changes", (key, from, to, id) => {
    const file = structuredClone(sets.find((set) => key in set.pages)!);
    const previous = fixtures(file, [key, from, to]);
    const failed = fixtures(file, [key, from, "missing"]);
    const stored = mergeDocsCheckFile({ schema: 1, sets: { [file.id]: previous } }, { schema: 1, sets: { [file.id]: failed } }, today).file.sets[file.id]!;
    expect(applyDocsCheck(file, id, file.models[id]!, stored).withdrawn).toHaveLength(1);
    file.pages[key]!.url += "/revised";
    expect(applyDocsCheck(file, id, file.models[id]!, stored).withdrawn).toHaveLength(0);
  });
});

describe("cache retention controls against authored evidence", () => {
  const qwen = docs("alibaba").models[max]!;
  const hints = docs("meta").models[ember]!;
  const control = (provider: string) => override(provider).rules.flatMap((rule) => rule.request_controls ?? []).find((c) => c.id === "cache.retention")!;

  it("keeps non-duration Responses hints distinct from guaranteed TTLs", () => {
    const original = control("meta");
    expect(retentionDifferences(hints, original)).toEqual([]);
    expect(retentionDifferences({ row: ember, cache: { page: "meta-cache", lifetimes: ["24h"] } }, original)).not.toEqual([]);
    for (const change of ["default", "label", "duration", "endpoint"]) {
      const c = structuredClone(original);
      if (change === "default") c.default = { value: "24h" };
      if (change === "label") c.options![0]!.value = "30m";
      if (change === "duration") c.options![1]!.attributes!.retention_s = 86400;
      if (change === "endpoint") c.options![0]!.when = null;
      expect(retentionDifferences(hints, c), change).not.toEqual([]);
    }
  });

  it.each(["anthropic", "openai"])("keeps %s duration options and a stated default strict", (provider) => {
    const c = control(provider);
    const record = Object.values(docs(provider).models).find((model) => model.cache?.default)!;
    expect(retentionDifferences(record, c)).toEqual([]);
    c.default = { value: c.options![1]!.value };
    expect(retentionDifferences(record, c).join()).toContain("default");
    expect(retentionDifferences(record, undefined)).not.toEqual([]);
  });

  it("applies an unscoped option on each endpoint of a scoped control", () => {
    const c = control("alibaba");
    c.when = { kind: "predicate", field: "request.endpoint", op: "in", value: qwen.retention!.endpoints };
    c.options!.splice(2, 1);
    c.options![0]!.when = null;
    expect(retentionDifferences(qwen, c)).toEqual([]);
    c.options!.pop();
    expect(retentionDifferences(qwen, c).join()).toContain("/apps/anthropic/v1/messages");
  });

  it.each(["missing option", "missing endpoint", "wrong seconds", "wrong profile", "extra TTL", "default", "conditional default", "unsupported", "predicate"])("rejects %s even when another endpoint agrees", (change) => {
    const c = control("alibaba");
    expect(retentionDifferences(qwen, c)).toEqual([]);
    const options = c.options!;
    if (change === "missing option") options.pop();
    if (change === "missing endpoint") options.splice(2);
    if (change === "wrong seconds") options[2]!.attributes!.retention_s = 600;
    if (change === "wrong profile") options[3]!.attributes!.profile = "short";
    if (change === "extra TTL") options.push({ ...options[2]!, value: "2h" });
    if (change === "default") c.default = { value: "5m" };
    if (change === "conditional default") delete options[2]!.attributes!.explicit_default;
    if (change === "unsupported") c.support = "unsupported";
    if (change === "predicate") options[3]!.when = { kind: "predicate", field: "region", op: "eq", value: "Singapore" };
    expect(retentionDifferences(qwen, c)).not.toEqual([]);
  });

  it("checks before live withdrawal and reports real control drift as a build error", () => {
    const file = docs("alibaba");
    const checked = fixtures(file, ["ali-cache", "TTL can only be `5m` or `1h`.", "TTL can only be `5m` or `2h`."]);
    const config = { ...input, providerDocsCheck: { schema: 1 as const, sets: { [file.id]: checked } } };
    expect(resolve(config).issues.some((issue) => issue.code === "provider-docs-control")).toBe(false);
    const changed = structuredClone(sets);
    changed.find((s) => s.id === file.id)!.models[max]!.cache!.default = "5m";
    const errors = resolve({ ...config, providerDocs: changed }).issues.filter((issue) => issue.code === "provider-docs-control");
    expect(errors).toMatchObject([{ level: "error", target: "alibaba/qwen4-max#request_controls.cache.retention", message: expect.stringContaining("default 5m against none") }]);
  });
});

describe("published rates, controls and plan references", () => {
  const { catalog, issues } = resolve(input);
  const build = entryBuilder(catalog, { generated_at: today + "T12:00:00Z", contract_version: 3, dataset_version: "test" }, upstream);
  const entry = (provider: string, id: string) => build({ provider, model: catalog[provider]!.models[id]!, listing: null }).data;
  it("labels the TTL scope and cites the separate search table beside its rate", () => {
    const time = today + "T12:00:00Z";
    const index = buildIndex(catalog, "test", time, time);
    const page = entryHtml({
      model: catalog.alibaba!.models[small]!, summary: index.entries.find((s) => s.ref === "alibaba/" + small)!,
      provider: index.providers.find((p) => p.id === "alibaba")!, today: { date: new Date(time), stale_after_days: 90 }, cache_ages_s: CACHE_AGES_S,
    });
    expect(page).toContain("The implicit cache lifetime is unknown.");
    expect(page).not.toContain("Without asking for a lifetime");
    const search = page.split("<tr>").find((tr) => tr.startsWith('<th scope="row">Web search</th>'))?.split("</tr>")[0];
    expect(search).toContain(docs("alibaba").pages["ali-search"]!.url);
  });
  it("checks Ember's two price bands and preserves the unknown reasons", () => {
    expect(issues.filter((issue) => issue.level === "error")).toEqual([]);
    const model = ext(catalog.meta!.models[ember]!);
    for (const field of ["cache_short", "cache_long"] as const) {
      expect(model.safe[field]).toMatchObject({ value: null, unknown_reason: { kind: "not_published" } });
    }
    const e = entry("meta", ember);
    expect(e.cache.profiles["24h"]).toMatchObject({ retention_s: null, rely_on_s: null });
    expect(e.pricing.rates.text).toMatchObject([
      { when: { context_tokens_gt: 200000 }, value: { input: 0.3, output: 1.5, cache_read: 0.012 } },
      { when: {}, value: { input: 0.1, output: 0.5, cache_read: 0.004 } },
    ]);
    const ember11 = entry("meta", "muse-ember-1.1");
    expect(ember11.pricing.rates.text).toMatchObject([{ when: {}, value: { input: 0.07, output: 0.35, cache_read: 0.002 } }]);
    expect(ember11.pricing.conditions).toEqual([]);
    expect(catalog.meta!.models["muse-spark-1.2-contributor"]).toBeUndefined();
    expect(catalog.meta!.models["muse-spark-1.3-contributor"]).toBeUndefined();
    expect(catalog.meta!.models["muse-image-2.0"]).toBeDefined();
    expect(catalog.meta!.models["muse-video-2.0"]).toBeDefined();
    expect(issues.filter((issue) => issue.target.startsWith("meta/") && (issue.code === "provider-docs-unrecorded" || issue.code === "provider-docs-unrecorded-orphan"))).toEqual([]);
  });
  it("takes no lifetime for Meta's automatic cache from a 24h in models.dev, and keeps Ember's documentation beside that correction", () => {
    const stated = structuredClone(upstream);
    const corrected = override("meta").rules.find((rule) => rule.set)!.models!;
    for (const id of corrected) stated.meta!.models[id]!.capabilities = { cache: { implicit: { ttl: ["24h"] } } };
    const result = resolve({ ...input, upstream: stated });
    for (const id of corrected) {
      const { safe } = ext(result.catalog.meta!.models[id]!);
      expect([safe.cache_short.value, safe.cache_long.value], id).toEqual([null, null]);
    }
    for (const id of [ember, "muse-ember-1.1"]) {
      const { safe } = ext(result.catalog.meta!.models[id]!);
      expect([safe.price.source, safe.max_output.source], id).toEqual(["provider-docs", "provider-docs"]);
    }
    expect(result.issues.filter((issue) => issue.target.startsWith("meta/") && ["provider-docs-not-applied", "unknown-reason-unused", "redundant-override"].includes(issue.code))).toEqual([]);
  });
  it.each([
    ["states another field of the automatic cache", { set: { capabilities: { cache: { implicit: { ttl: null, min_tokens: 1024 } } } } }],
    ["states a lifetime", { set: { capabilities: { cache: { implicit: { ttl: ["1h"] } } } } }],
    ["also carries a request control", { request_controls: override("meta").rules.find((rule) => rule.request_controls)!.request_controls }],
  ])("blocks Ember's documentation when the correction it keeps beside it %s", (_, change) => {
    const meta = override("meta");
    Object.assign(meta.rules.find((rule) => rule.set)!, change);
    const result = resolve({ ...input, overrides: [OverrideFile.parse(meta), ...overrides.slice(1)] });
    expect(result.issues.filter((issue) => issue.code === "provider-docs-not-applied").map((issue) => issue.target)).toEqual(expect.arrayContaining(["meta/" + ember, "meta/muse-ember-1.1"]));
    expect(ext(result.catalog.meta!.models[ember]!).safe.price.source).toBe("models.dev");
  });
  it.each([max, small])("prices explicit writes only for %s on every endpoint", (id) => {
    const e = entry("alibaba", id);
    const retention = e.controls["cache.retention"];
    expect(retention.default).toEqual([]);
    expect(retention.options).toHaveLength(6);
    for (const api of ["messages", "responses", "chat-completions"]) {
      for (const cache_hint of ["5m", "1h"]) {
        expect(select(e.cache.regimes, { api, cache_hint, request_option: "cache:explicit" })).toBe(cache_hint);
        expect(select(e.cache.regimes, { api, cache_hint, request_option: "cache:implicit" })).toBeNull();
        expect(select(e.cache.regimes, { api, cache_hint })).toBeNull();
        const option = retention.options!.find((o) => o.value === cache_hint && o.when.api === api)!;
        expect(option.settings.map((s) => s.value)).toEqual([api === "messages" ? "ephemeral" : "implicit", cache_hint]);
      }
      expect(select(e.cache.regimes, { api, cache_hint: "none", request_option: "cache:implicit" })).toBeNull();
      expect(select(e.cache.regimes, { api, cache_hint: "none", request_option: "cache:explicit" })).toBe("5m");
    }
    const writes = id === max ? { "5m": 1.875, "1h": 3 } : { "5m": 0.075, "1h": 0.12 };
    const rates = id === max ? { input: 1.5, output: 4.5, cache_read: 0.075 } : { input: 0.06, output: 0.36, cache_read: 0.003 };
    expect(e.pricing.rates.text).toEqual([
      { when: { request_option: "cache:explicit" }, value: { ...rates, cache_write: writes } },
      { when: {}, value: { ...rates, cache_write: { "5m": null, "1h": null } } },
    ]);
    expect(e.pricing.rates.other).toMatchObject([{ meter: "web_search", per: 1000, rates: [{ value: 10 }] }]);
    if (id === max) {
      for (const plan of ["alibaba-token-plan", "alibaba-token-plan-cn"]) {
        expect(entry(plan, max).pricing.reference).toMatchObject({ status: "known", ref: "alibaba/qwen4-max", rates: e.pricing.rates });
      }
    } else {
      expect(e.limits.input_window).toBe(991808);
      expect(e.limit_notes.input_window.source).toBe("models.dev");
      expect(ext(catalog.alibaba!.models[small]!).pricing.evidence.map((s) => s.url)).toContain(docs("alibaba").pages["ali-search"]!.url);
    }
  });
  it("refuses a partial Qwen schedule and leaves unsupported prices alone", () => {
    const file = docs("alibaba");
    const p = file.models[small]!.price!;
    expect(docsCost({ ...p, rows: [{ input: "1", output: "2" }] })).toHaveProperty("error");
    delete p.explicit_cache;
    expect(ProviderDocsFile.safeParse(file).success).toBe(false);
    for (const id of ["happywan", "happywan-prime", "decision-model"]) {
      expect(entry("alibaba", id).pricing.stamp.source).not.toBe("provider-docs");
    }
  });
  it("uses the USD API policy in the plan and all mirrors while retaining grouping and included billing", () => {
    const plan = entry("zai-coding-plan", glm);
    const api = entry("zai", glm);
    expect(plan.canonical_id).toBe("zhipuai/glm-5.4");
    expect(plan.pricing.reference).toEqual({ status: "known", ref: "zai/glm-5.4", rates: api.pricing.rates });
    expect(plan.pricing.billing).toEqual([{ when: {}, value: "included" }]);
    expect(plan.pricing.rates.text).toEqual([{ when: { service_tier: "standard" }, value: { input: 1.4, output: 4.4, cache_read: 0.26, cache_write: { "*": 0 } } }]);
    const model = ext(catalog["zai-coding-plan"]!.models[glm]!);
    expect(model.api_twin).toMatchObject({ id: "zai/glm-5.4", basis: "authored" });
    expect(model.counted_price).toEqual(ext(catalog.zai!.models[glm]!).safe.price);
    expect(catalog["zai-coding-plan"]!.models[glm]!.cost).toEqual(upstream.zai!.models[glm]!.cost);
    for (const provider of ["zai", "zhipuai"]) for (const id of [glm, legal]) {
      const e = entry(provider, id);
      expect(e.pricing.stamp.source).toBe("models.dev");
      expect(e.pricing.rates.text[0]?.value?.cache_write).toEqual({ "*": 0 });
      expect(e.limit_notes.max_output.source).toBe("provider-docs");
    }
  });
  it.each(["zai/missing", "zai/glm-5.3-flashx-legal", "zai-coding-plan/glm-5.4"])("rejects invalid plan reference %s", (target) => {
    const changed = structuredClone(overrides);
    changed[2]!.rules[0]!.price_reference = target;
    expect(resolve({ ...input, overrides: changed }).issues).toContainEqual(expect.objectContaining({
      level: "error", code: "invalid-authored", target: "zai-coding-plan/glm-5.4",
    }));
  });

  it("refuses a free placeholder as the paid API reference", () => {
    const zero = structuredClone(upstream);
    zero.zai!.models[glm]!.cost = { text: { input: { price: 0 }, output: { price: 0 } } };
    const result = resolve({ ...input, upstream: zero });
    expect(result.issues).toContainEqual(expect.objectContaining({ level: "error", code: "invalid-authored", target: "zai-coding-plan/glm-5.4" }));
    expect(ext(result.catalog["zai-coding-plan"]!.models[glm]!).api_twin).toBeNull();
  });
});
