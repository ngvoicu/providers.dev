// What a named client sends with a control when its user sets nothing (`client_defaults`, API 1.22.0): Claude Code's
// main-conversation rule on the Claude subscription, and Provimux beside it. Fable 5.2 is the acceptance case.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { entryHtml } from "../src/core/render/entry.ts";
import { CACHE_AGES_S } from "../src/core/cache.ts";
import type { Index } from "../src/core/entries.ts";
import type { JsonObject } from "../src/core/merge.ts";
import { RequestControlDeclarationSchema, type RequestControl } from "../src/core/policy-contract.ts";
import { OverrideFile } from "../src/core/schema.ts";
import { ROOT } from "./helpers.ts";

const LOGIN = ["claude-fable-5-2", "claude-opus-5-5", "claude-opus-5-6", "claude-sonnet-5-5", "claude-sonnet-5-6", "claude-haiku-5-5"].map((model) => `claude-subscription/${model}`);

/** The rule, as a plugin reads it. */
const CLAUDE_CODE_RULES = [
  { requests: "main_conversation", billing: "included_usage", value: "1h", retention_s: 3600 },
  { requests: "main_conversation", billing: "usage_credits", value: "5m", retention_s: 300 },
  { requests: "other", billing: "any", value: "5m", retention_s: 300 },
];

function expectLoginRule(control: RequestControl | undefined): void {
  expect(control?.default).toEqual({ value: "5m" });
  expect(control?.client_defaults).toHaveLength(1);
  const client = control!.client_defaults[0]!;
  expect([client.client, client.name, client.rules]).toEqual(["claude-code", "Claude Code", CLAUDE_CODE_RULES]);
  expect(client.evidence.map((item) => [item.url, item.date])).toEqual([["https://code.claude.com/docs/en/prompt-caching", "2026-11-29"]]);
  expect(client.gateways.map(({ id, adds, stops_on, per_account, from_version }) => ({ id, adds, stops_on, per_account, from_version }))).toEqual([
    { id: "provimux", adds: { requests: "main_conversation", value: "1h", retention_s: 3600 }, stops_on: "usage_credits", per_account: true, from_version: "8.1.8-pmx.4" },
  ]);
}

describe("client_defaults as authored", () => {
  it("leaves a declaration without them at []", () => {
    const control = RequestControlDeclarationSchema.parse({ id: "service_tier", support: "unknown", when: null, bindings: null, options: null, default: null, conditions: [], evidence: [{ kind: "documented", url: "https://example.com/", date: "2026-12-01", note: "n" }] });
    expect(control.client_defaults).toEqual([]);
  });

  it("refuses a client value that is not one of the control's options", () => {
    const evidence = [{ kind: "documented", url: "https://example.com/", date: "2026-12-01", note: "n" }];
    const result = RequestControlDeclarationSchema.safeParse({
      id: "cache.retention", support: "supported", when: null, bindings: [{ location: "body", path: "/cache_control/ttl", scope: "content_block" }],
      options: [{ value: "5m", attributes: null, settings: null, when: null }], default: { value: "5m" }, conditions: [], evidence,
      client_defaults: [{ client: "c", name: "C", rules: [{ requests: "main_conversation", billing: "any", value: "1h", retention_s: 3600 }], notes: [], gateways: [], evidence }],
    });
    expect(result.success).toBe(false);
  });

  it("states Claude Code's rule and Provimux on every model of the Claude login", () => {
    const file = OverrideFile.parse(parseYaml(readFileSync(join(ROOT, "data/authored/overrides/claude-subscription.yaml"), "utf8")));
    for (const ref of LOGIN) {
      const model = ref.split("/")[1]!;
      const controls = file.rules.filter((rule) => rule.models?.includes(model)).flatMap((rule) => rule.request_controls ?? []);
      expectLoginRule(controls.find((control) => control.id === "cache.retention"));
    }
  });
});

const INDEX = join(ROOT, "data/published/site/data/index.json");
const API = join(ROOT, "data/published/site/api.json");
describe.skipIf(!existsSync(INDEX) || !existsSync(API))("client_defaults as published", () => {
  const index = JSON.parse(readFileSync(INDEX, "utf8")) as Index;
  const catalog = JSON.parse(readFileSync(API, "utf8")) as Record<string, { models: Record<string, JsonObject & { providers_dev: { request_controls: { items: RequestControl[] } } }> }>;
  const summaryOf = (ref: string) => index.entries.find((entry) => entry.ref === ref)!;

  it.each(LOGIN)("carries the rule in the summary and the full entry of %s", (ref) => {
    expectLoginRule(summaryOf(ref).request_controls.items.find((control) => control.id === "cache.retention"));
    const [provider, model] = ref.split("/") as [string, string];
    expectLoginRule(catalog[provider]!.models[model]!.providers_dev.request_controls.items.find((control) => control.id === "cache.retention"));
  });

  it("states it on no other control", () => {
    const others = index.entries.flatMap((entry) => entry.request_controls.items.filter((control) => control.client_defaults.length > 0 && !(LOGIN.includes(entry.ref) && control.id === "cache.retention")).map((control) => `${entry.ref} ${control.id}`));
    expect(others).toEqual([]);
  });

  it("says it in one line on Fable 5.2's page", () => {
    const summary = summaryOf("claude-subscription/claude-fable-5-2");
    const html = entryHtml({ summary, provider: index.providers.find((item) => item.id === summary.provider)!, model: catalog[summary.provider]!.models[summary.model]!, today: { date: new Date("2026-12-01T00:00:00Z"), stale_after_days: 90 }, cache_ages_s: CACHE_AGES_S });
    expect(html).toContain('<p class="client-default">Claude Code: 1 hour on included usage, 5 minutes on credits (main conversation). Through Provimux: the same from version 8.1.8-pmx.4, account by account; earlier versions add 1 hour on credits too.</p>');
    // The price: a reference, nothing billed per token within the plan, and every token billed at it on usage credits.
    expect(html).toContain("as a reference: within the plan's included usage, this subscription is not billed per token. On usage credits, once the plan&#39;s included usage is used up, Anthropic bills each token at its standard API rates, which are these rates (Anthropic&#39;s help page on usage credits, <a href=\"https://support.claude.com/en/articles/12429409-manage-usage-credits-for-paid-claude-plans\" rel=\"noopener\">support.claude.com/en/articles/12429409-manage-usage-credits-for-paid-claude-plans</a>).");
    expect(summary.pricing.conditions).toHaveLength(2);
    expect(summary.pricing.evidence.map((item) => item.url)).toContain("https://support.claude.com/en/articles/12429409-manage-usage-credits-for-paid-claude-plans");
  });
});
