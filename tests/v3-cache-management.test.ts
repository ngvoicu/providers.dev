// `cache_management` of /api/v3/entries: the rules (src/core/v3/cache-management.ts) on made-up readings, what the
// filter matches, how the website prints it, and the report of `npm run check:clients`. No published model is named or
// read: a new measurement may change what is true of one.
import { describe, expect, it } from "vitest";
import { managementReport, type ClientManagement } from "../scripts/lib/clients-check/cache-management.ts";
import type { V3Answers } from "../scripts/lib/clients-check/answers.ts";
import { managesCache, NO_CACHE_MANAGEMENT, type CacheManagementFilter } from "../src/core/cache-management.ts";
import type { PiModelRoute } from "../src/core/pi.ts";
import { prepare, runPrepared } from "../src/core/prepared-query.ts";
import { parseQuery, queryRow, runQuery } from "../src/core/query.ts";
import { cacheManagementCell, cacheManagementTable } from "../src/core/render/cache-management.ts";
import { rowHtml, tableHead } from "../src/core/render/row.ts";
import { cacheManagementOf, KEEPER_LIMITS, PI_CACHE_KEEPER_RELEASES, provimuxActions } from "../src/core/v3/cache-management.ts";
import { CacheManagement, type CacheActionsJSON, type CacheManagementJSON, type ReadingJSON, type SummaryJSON } from "../src/core/v3/contract.ts";
import { summaryOf } from "./helpers.ts";

const AT = "2026-12-25T00:00:00.000Z";
const BOTH: CacheActionsJSON = { keep_warm: true, compact_before_expiry: true };
const NEITHER: CacheActionsJSON = { keep_warm: false, compact_before_expiry: false };
const WARM: CacheActionsJSON = { keep_warm: true, compact_before_expiry: false };
const COMPACT: CacheActionsJSON = { keep_warm: false, compact_before_expiry: true };

type Card = NonNullable<NonNullable<NonNullable<ReadingJSON["price"]>["text"]>[number]["value"]>;
interface Made {
  model?: string;
  api?: string;
  lifetime?: number;
  source?: "measured" | "provider-docs" | "providers.dev" | "models.dev" | "pi.dev";
  window?: number | null;
  output?: number | null;
  card?: Partial<Card>;
  more?: Partial<ReadingJSON>;
}

/** A reading both actions work on: a checked 5-minute cache, a large window and every price. */
function made({ model = "m1", api = "messages", lifetime = 300, source = "measured", window = 1_000_000, output = 64_000, card = {}, more = {} }: Made = {}): ReadingJSON {
  const limit = (value: number | null) => ({ value, source: "provider-docs" as const, date: "2026-12-01" });
  return {
    model,
    name: model,
    access: "api",
    apis: [api],
    effort_levels: ["low", "high"],
    limits: { input_window: limit(window), max_output: limit(output) },
    price: {
      text: [{ when: {}, value: { input: 4, output: 20, cache_read: 0.4, cache_write: { "5m": 5 }, ...card } }],
      billing: [{ when: {}, value: "per_use" }],
      source: "provider-docs",
      date: "2026-12-01",
    },
    cache: { support: "yes", short_profile: "5m", profiles: { "5m": { rely_on_s: lifetime, retention_s: lifetime, source, date: "2026-12-01" } } },
    ...(api === "messages" ? { request: { messages: { thinking_types: { adaptive: true, enabled: false } } } } : {}),
    ...more,
  } as ReadingJSON;
}

const PI_MODEL: PiModelRoute = {
  pi_provider: "pi-acme", model: "m1", api: "anthropic-messages", base_url: "https://api.acme.example",
  reasoning: true, adaptive_thinking: true, mid_conversation_effort: false, thinking_format: null,
};
/** The verdicts of made-up shards, over the Pi providers that reach them by key or by sign-in. */
function verdicts(shards: { provider: string; readings: ReadingJSON[] }[], routes: { pi_provider: string; api_key?: string[]; login?: string[] }[], models: PiModelRoute[]): Map<string, CacheManagementJSON> {
  return cacheManagementOf(shards, routes.map((route) => ({ api_key: null, login: null, ...route })), models, AT);
}
interface Setup { provider?: string; pi?: Partial<PiModelRoute>; sign_in?: "api_key" | "login" }

/** What the build says of the one entry `reading`, reached from one Pi model. */
function managed(reading: ReadingJSON, { provider = "acme", pi = {}, sign_in = "api_key" }: Setup = {}): CacheManagementJSON["pi_cache_keeper"] {
  const model = { ...PI_MODEL, model: reading.model, ...pi };
  return verdicts([{ provider, readings: [reading] }], [{ pi_provider: model.pi_provider, [sign_in]: [provider] }], [model]).get(`${provider}/${reading.model}`)!.pi_cache_keeper;
}
const direct = (reading: ReadingJSON, setup?: Setup): CacheActionsJSON => managed(reading, setup).direct;
const through = (provider: string, reading: ReadingJSON): CacheActionsJSON => provimuxActions(provider, reading, AT);

describe("direct: pi-cache-keeper on Pi's own provider", () => {
  it("manages a cache whose lifetime was checked, whoever checked it, and never one that was imported", () => {
    for (const source of ["measured", "provider-docs", "providers.dev"] as const) expect(direct(made({ source })), source).toEqual(BOTH);
    for (const source of ["models.dev", "pi.dev"] as const) expect(direct(made({ source })), source).toEqual(NEITHER);
  });

  it("needs a lifetime above zero, and keeps warm only one of a minute or more", () => {
    expect(direct(made({ lifetime: 0 }))).toEqual(NEITHER);
    expect(direct(made({ lifetime: KEEPER_LIMITS.refreshed_lifetime_s - 1 }))).toEqual(COMPACT);
    expect(direct(made({ lifetime: KEEPER_LIMITS.refreshed_lifetime_s }))).toEqual(BOTH);
    expect(direct(made({ more: { cache: undefined } }))).toEqual(NEITHER);
  });

  it("needs both limits and a complete price", () => {
    expect(direct(made({ window: null }))).toEqual(NEITHER);
    expect(direct(made({ output: null }))).toEqual(NEITHER);
    for (const rate of ["input", "output", "cache_read"] as const) expect(direct(made({ card: { [rate]: null } })), rate).toEqual(NEITHER);
    expect(direct(made({ card: { cache_write: { "5m": null } } }))).toEqual(NEITHER);
  });

  it("reads a missing write price as the input price, but not on Anthropic Messages, whose answers count writes", () => {
    const unwritten = { cache_write: undefined };
    expect(direct(made({ card: unwritten }))).toEqual(NEITHER);
    expect(direct(made({ api: "responses", card: unwritten }), { pi: { api: "openai-responses" } })).toEqual(BOTH);
  });

  it("keeps warm only where a refresh costs less than what a miss adds", () => {
    expect(direct(made({ card: { cache_read: 3 } }))).toEqual(COMPACT);
  });

  it("compacts only where the smallest session it compacts leaves room for a summary", () => {
    const { compacted_session_tokens: session, summary_margin_tokens: margin, summary_output_tokens: summary } = KEEPER_LIMITS;
    expect(direct(made({ window: session + margin + summary }))).toEqual(BOTH);
    expect(direct(made({ window: session + margin + summary - 1 }))).toEqual(WARM);
    expect(direct(made({ output: summary - 1 }))).toEqual(WARM);
  });

  it("does not keep warm a request that thinks on a token budget", () => {
    expect(direct(made(), { pi: { adaptive_thinking: false } })).toEqual(COMPACT);
    expect(direct(made(), { pi: { adaptive_thinking: false, reasoning: false } })).toEqual(BOTH);
    expect(direct(made(), { pi: { adaptive_thinking: false, mid_conversation_effort: true } })).toEqual(BOTH);
    const chat = made({ api: "chat-completions" });
    expect(direct(chat, { pi: { api: "openai-completions" } })).toEqual(BOTH);
    expect(direct(chat, { pi: { api: "openai-completions", thinking_format: "zai" } })).toEqual(COMPACT);
  });

  it("says nothing works on a format it does not send, on another API than the entry's, or without a Pi model", () => {
    for (const api of ["bedrock-converse-stream", "azure-openai-responses"]) expect(direct(made(), { pi: { api } }), api).toEqual(NEITHER);
    expect(direct(made(), { pi: { api: "openai-responses" } })).toEqual(NEITHER);
    expect(direct(made(), { pi: { model: "another" } })).toEqual(NEITHER);
  });

  it("reads a sign-in as well as a key, but not ChatGPT's sign-in to Pi's openai provider", () => {
    expect(direct(made(), { sign_in: "login" })).toEqual(BOTH);
    const responses = made({ api: "responses" });
    expect(direct(responses, { provider: "openai", sign_in: "login", pi: { pi_provider: "openai", api: "openai-responses" } })).toEqual(NEITHER);
    expect(direct(responses, { provider: "openai", pi: { pi_provider: "openai", api: "openai-responses" } })).toEqual(BOTH);
  });

  it("manages Pi's own Codex login on a checked lifetime, and not the same entry on ChatGPT's sign-in to Pi's openai provider", () => {
    const codex: Setup = { provider: "openai-codex", sign_in: "login", pi: { pi_provider: "openai-codex", api: "openai-codex-responses", base_url: "https://chatgpt.com/backend-api" } };
    const openai: Setup = { ...codex, pi: { pi_provider: "openai", api: "openai-responses", base_url: "https://api.openai.com/v1" } };
    for (const source of ["measured", "provider-docs", "providers.dev"] as const) {
      expect(direct(made({ api: "responses", source }), codex), source).toEqual(BOTH);
      expect(direct(made({ api: "responses", source }), openai), source).toEqual(NEITHER);
    }
    for (const source of ["models.dev", "pi.dev"] as const) expect(direct(made({ api: "responses", source }), codex), source).toEqual(NEITHER);
    expect(direct(made({ api: "responses", lifetime: 0 }), codex)).toEqual(NEITHER);
    expect(direct(made({ api: "responses", more: { cache: undefined } }), codex)).toEqual(NEITHER);
  });

  it("does not choose between two entries one Pi model reaches, and takes any Pi model that works for an entry", () => {
    const reading = made();
    const two = verdicts([{ provider: "a", readings: [reading] }, { provider: "b", readings: [reading] }], [{ pi_provider: "pi-acme", api_key: ["a", "b"] }], [PI_MODEL]);
    expect([...two.values()].map(({ pi_cache_keeper }) => pi_cache_keeper.direct)).toEqual([NEITHER, NEITHER]);
    const either = verdicts(
      [{ provider: "a", readings: [reading] }],
      [{ pi_provider: "pi-other", api_key: ["a"] }, { pi_provider: "pi-acme", api_key: ["a"] }],
      [{ ...PI_MODEL, pi_provider: "pi-other", api: "bedrock-converse-stream" }, PI_MODEL],
    );
    expect(either.get("a/m1")!.pi_cache_keeper.direct).toEqual(BOTH);
  });

  it("with no Pi data at all says that nothing works direct, and leaves Provimux as it is", () => {
    const answers = verdicts([{ provider: "anthropic", readings: [made()] }], [], []);
    expect(answers.get("anthropic/m1")).toEqual({ pi_cache_keeper: { direct: NEITHER, provimux: BOTH } });
  });

  it("leaves out a model that only a provider's listing names", () => {
    const listed = { ...made(), listing_only: true } as ReadingJSON;
    expect(verdicts([{ provider: "acme", readings: [listed] }], [], []).size).toBe(0);
  });

  it("on OpenRouter needs a published write price, and leaves Google's models alone", () => {
    const setup: Setup = { provider: "openrouter", pi: { pi_provider: "openrouter", api: "openai-completions" } };
    expect(direct(made({ api: "chat-completions" }), setup)).toEqual(BOTH);
    expect(direct(made({ api: "chat-completions", card: { cache_write: undefined } }), setup)).toEqual(NEITHER);
    expect(direct(made({ api: "chat-completions", model: "google/m1" }), setup)).toEqual(NEITHER);
  });
});

describe("through Provimux, with one standard account", () => {
  it("manages only the providers whose accounts Provimux pins", () => {
    expect(through("anthropic", made())).toEqual(BOTH);
    expect(through("openai", made({ api: "responses" }))).toEqual(BOTH);
    expect(through("openai-codex", made({ api: "responses" }))).toEqual(BOTH);
    expect(through("google", made({ api: "generate-content" }))).toEqual(BOTH);
    for (const provider of ["acme", "xai", "moonshotai-cn"]) expect(through(provider, made()), provider).toEqual(NEITHER);
  });

  it("holds a refresh to a Moonshot account, but no summary, and only on the 5 minutes a request gets by default", () => {
    const kimi = (retention_s: number | undefined, retention: object | undefined) => made({
      api: "chat-completions",
      more: { cache: { support: "yes", short_profile: "5m", profiles: { "5m": { rely_on_s: 300, retention_s, source: "measured", date: "2026-12-01" } }, retention } as ReadingJSON["cache"] },
    });
    const options = [{ profile: "5m", settings: [] }];
    expect(through("moonshotai", kimi(300, { options }))).toEqual(WARM);
    // The provider's own word on the lifetime is missing, or another one than was relied on.
    expect(through("moonshotai", kimi(undefined, { options }))).toEqual(NEITHER);
    expect(through("moonshotai", kimi(600, { options }))).toEqual(NEITHER);
    // Nothing says which lifetime a request gets that asks for none.
    expect(through("moonshotai", kimi(300, { default: null, options }))).toEqual(NEITHER);
    expect(through("moonshotai", kimi(300, undefined))).toEqual(NEITHER);
  });

  it("reads the 1-hour lifetime Provimux adds to a Claude login, not the one the login has without it", () => {
    const login = (source: Made["source"]) => made({
      card: { cache_write: { "5m": 5, "1h": 8 } },
      more: {
        access: "subscription",
        cache: {
          support: "yes", short_profile: "5m", long_profile: "1h",
          profiles: { "5m": { rely_on_s: 300, retention_s: 300, source: "measured", date: "2026-12-01" }, "1h": { rely_on_s: 3600, retention_s: 3600, source, date: "2026-12-01" } },
          regimes: [{ when: { cache_hint: "1h" }, value: "1h" }, { when: {}, value: "5m" }],
        } as ReadingJSON["cache"],
      },
    });
    expect(through("claude-subscription", login("measured"))).toEqual(BOTH);
    expect(through("claude-subscription", login("models.dev"))).toEqual(NEITHER);
  });

  it("takes the lifetime measured through a gateway over the one measured direct", () => {
    const measured = (rely_on_s: number) => made({
      more: { cache: { support: "yes", short_profile: "5m", profiles: { "5m": { rely_on_s: 300, retention_s: 300, source: "measured", date: "2026-12-01", through: { "agent+cliproxyapi": { rely_on_s, hits: 1, checks: 9 } } } } } as ReadingJSON["cache"] },
    });
    expect(through("anthropic", measured(0))).toEqual(NEITHER);
    expect(through("anthropic", measured(30))).toEqual(COMPACT);
    expect(direct(measured(0))).toEqual(BOTH);
  });

  it("needs a Claude model that pi-provimux can put on Anthropic Messages, by what is known of its thinking", () => {
    const claude = (thinking_types: Record<string, boolean> | undefined, effort_levels: string[] | undefined) =>
      made({ more: { effort_levels, request: { messages: { ...(thinking_types ? { thinking_types } : {}) } } } as unknown as Partial<ReadingJSON> });
    expect(through("anthropic", claude({ adaptive: true, enabled: true }, ["low"]))).toEqual(BOTH);
    expect(through("anthropic", claude({ adaptive: true, enabled: false }, []))).toEqual(NEITHER);
    expect(through("anthropic", claude({ adaptive: false, enabled: true }, undefined))).toEqual(COMPACT);
    expect(through("anthropic", claude({ adaptive: false, enabled: false }, undefined))).toEqual(BOTH);
    expect(through("anthropic", claude(undefined, []))).toEqual(BOTH);
    expect(through("anthropic", claude(undefined, undefined))).toEqual(NEITHER);
    expect(through("anthropic", made({ more: { request: undefined } }))).toEqual(NEITHER);
  });

  it("on OpenRouter leaves out ids that name a router or a routing rule, and what is not billed per use", () => {
    const at = (model: string) => through("openrouter", made({ api: "chat-completions", model }));
    expect(at("lab/m1")).toEqual(BOTH);
    for (const model of ["auto", "openrouter/auto", "lab/m1:nitro", "lab/m1:floor", "lab/m1:online", "lab/m1@preset/x"]) expect(at(model), model).toEqual(NEITHER);
    const included = made({ api: "chat-completions", model: "lab/m1" });
    expect(through("openrouter", { ...included, price: { ...included.price!, billing: [{ when: {}, value: "included" }] } })).toEqual(NEITHER);
  });
});

const of = (direct: CacheActionsJSON, provimux: CacheActionsJSON): CacheManagementJSON => ({ pi_cache_keeper: { direct, provimux } });

describe("the contract: four booleans and nothing else", () => {
  it("refuses a condition, a reason or a value that is not a boolean", () => {
    expect(CacheManagement.safeParse(of(BOTH, NEITHER)).success).toBe(true);
    expect(CacheManagement.safeParse({ pi_cache_keeper: { direct: { ...BOTH, reason: "x" }, provimux: BOTH } }).success).toBe(false);
    expect(CacheManagement.safeParse({ pi_cache_keeper: { direct: BOTH, provimux: BOTH, condition: "x" } }).success).toBe(false);
    expect(CacheManagement.safeParse(of({ ...BOTH, keep_warm: "conditional" as unknown as boolean }, BOTH)).success).toBe(false);
  });
});

describe("the filter cache_management", () => {
  const rows = [
    summaryOf({ ref: "p/none", model: "none" }),
    summaryOf({ ref: "p/direct-warm", model: "direct-warm", cache_management: of(WARM, NEITHER) }),
    summaryOf({ ref: "p/gateway-compact", model: "gateway-compact", cache_management: of(NEITHER, COMPACT) }),
    summaryOf({ ref: "p/all", model: "all", cache_management: of(BOTH, BOTH) }),
  ].map(queryRow);
  const WANT: Record<CacheManagementFilter, string[]> = {
    any: ["all", "direct-warm", "gateway-compact"],
    keep_warm: ["all", "direct-warm"],
    compact_before_expiry: ["all", "gateway-compact"],
    direct: ["all", "direct-warm"],
    provimux: ["all", "gateway-compact"],
  };

  it("matches the action or the way it names, on the plain and on the prepared list alike", () => {
    const prepared = prepare(rows);
    for (const [value, want] of Object.entries(WANT)) {
      const parsed = parseQuery(new URLSearchParams({ cache_management: value }));
      if (!parsed.ok) throw new Error(`${value} was refused`);
      for (const result of [runQuery(rows, parsed.query, "2026-12-25"), runPrepared(prepared, parsed.query, "2026-12-25")]) {
        expect(result.data.map(({ model }) => model).sort(), value).toEqual(want);
      }
    }
    expect(managesCache(NO_CACHE_MANAGEMENT, "any")).toBe(false);
  });

  it("refuses any other value", () => {
    for (const value of ["yes", "true", "none", "any,direct"]) {
      const parsed = parseQuery(new URLSearchParams({ cache_management: value }));
      expect(parsed.ok ? null : parsed.errors.map(({ param }) => param), value).toEqual(["cache_management"]);
    }
  });
});

describe("on the website", () => {
  const text = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

  it("marks each way that works, says which action where only one does, and leaves the rest blank", () => {
    expect(text(cacheManagementCell(of(BOTH, BOTH)))).toBe("✓ Direct ✓ Provimux");
    expect(text(cacheManagementCell(of(NEITHER, BOTH)))).toBe("✓ Provimux");
    expect(text(cacheManagementCell(of(WARM, COMPACT)))).toBe("✓ Direct warm only ✓ Provimux compact only");
    expect(cacheManagementCell(NO_CACHE_MANAGEMENT)).toBe("");
  });

  it("puts the column in the catalog's table only, under the same class in the head and the rows", () => {
    const today = { date: new Date("2026-12-25T00:00:00Z"), stale_after_days: 90 };
    const entry = summaryOf({ cache_management: of(BOTH, NEITHER) });
    expect(rowHtml(entry, { today, cacheManagement: true })).toContain('<td class="cache-management-col" data-label="Cache management"><div class="works"');
    expect(rowHtml(summaryOf(), { today, cacheManagement: true })).toContain('<td class="cache-management-col" data-label="Cache management"></td>');
    expect(tableHead({ cacheManagement: true })).toContain('class="cache-management-col"');
    expect(rowHtml(entry, { today }) + tableHead({})).not.toContain("cache-management");
  });

  it("answers all four questions on the entry's page", () => {
    expect(text(cacheManagementTable(of(WARM, NEITHER)).replace(/<p class="hint">[\s\S]*/, ""))).toBe(
      "pi-cache-keeper Keep warm Compact before expiry Direct from Pi on Pi's own provider ✓ Yes No Through Provimux with one standard account No No",
    );
  });
});

describe("the report of check:clients", () => {
  const entry = (model: string, cache_management: CacheManagementJSON) => ({ provider: "p", model, cache_management }) as SummaryJSON;
  const published = { meta: { cache_management: { pi_cache_keeper: PI_CACHE_KEEPER_RELEASES } } as V3Answers["meta"], entries: [entry("a", of(BOTH, WARM)), entry("b", NO_CACHE_MANAGEMENT)] };
  const { pi, extension, provimux } = PI_CACHE_KEEPER_RELEASES;
  const client = (more: Partial<ClientManagement> = {}): ClientManagement => ({ direct: { "p/a": BOTH }, provimux: { "p/a": WARM }, releases: { pi, extension }, limits: { ...KEEPER_LIMITS }, ...more });

  it("agrees where the clients do what is published, by the releases that are named", () => {
    expect(managementReport(published, client(), provimux)).toEqual({
      entries: 2,
      ways: {
        direct: { asked: 1, not_reached: 1, keep_warm: 1, compact_before_expiry: 1 },
        provimux: { asked: 1, not_reached: 1, keep_warm: 1, compact_before_expiry: 0 },
      },
      differences: [],
      problems: [],
    });
    // No list of a gateway: that way is not compared, and neither is its version.
    expect(managementReport(published, client({ provimux: null }), null)).toMatchObject({ ways: { provimux: null }, differences: [], problems: [] });
  });

  it("names each action that differs, in either direction", () => {
    expect(managementReport(published, client({ direct: { "p/a": WARM, "p/b": COMPACT } }), provimux).differences).toEqual([
      { entry: "p/a", way: "direct", action: "compact_before_expiry", expected: true, got: false },
      { entry: "p/b", way: "direct", action: "compact_before_expiry", expected: false, got: true },
    ]);
  });

  it("fails on a gateway whose version is not known", () => {
    expect(managementReport(published, client(), null).problems).toEqual([`provimux: /api/v3/meta names ${provimux}, this run read a gateway of unknown version`]);
  });

  it("fails on another release, another limit, or clients that manage nothing", () => {
    const { problems } = managementReport(published, client({ releases: { pi, extension: "0.0.1" }, limits: { ...KEEPER_LIMITS, refreshed_lifetime_s: 90 }, direct: {} }), "0.0.2");
    expect(problems).toEqual([
      "direct: the clients manage no entry at all",
      `extension: /api/v3/meta names ${extension}, this run read 0.0.1`,
      `provimux: /api/v3/meta names ${provimux}, this run read 0.0.2`,
      "refreshed_lifetime_s: the rules hold 60, pi-cache-keeper 90",
    ]);
  });
});
