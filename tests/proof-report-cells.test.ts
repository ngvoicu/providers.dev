import { describe, expect, it } from "vitest";
import type { LifetimeProof } from "../src/core/cache.ts";
import type { InternalProviderReadingsJSON } from "../src/core/v3/internal-contract.ts";
import { buildProofReport, DEFAULT_PROOF_SCOPE, ProofScopeSchema, renderProofReportMarkdown, type ProofDataset } from "../src/core/v3/proof-report.ts";
import { escapeMdCell } from "../src/core/v3/proof-report-markdown.ts";
import { assertSummaryInvariants, FORBIDDEN_WORDS, makeCacheRun, makeEntry, makeMeta } from "./proof-report-fixtures.ts";

describe("subscription price_from, cache_proofs, pending notes, disagreements, and recent detection", () => {
  it("keeps an unknown short lifetime missing even when an authored reason explains the long one", () => {
    const entry = makeEntry("acme", "unmeasured");
    const reason = { kind: "not_published", text: "No long lifetime published.", date: "2026-12-01", evidence_url: "https://acme.example/cache" } as const;
    entry.cache_reasons = { cache_short: null, cache_long: reason };
    const scope = ProofScopeSchema.parse({
      groups: [{ id: "acme", title: "Acme", entries: [{ ref: "acme/unmeasured" }] }],
    });
    const report = buildProofReport({ meta: makeMeta(), entries: [entry] }, scope);
    const { cache_short, cache_long } = report.groups[0]!.rows[0]!.cells;
    expect(cache_short).toMatchObject({ status: "missing", display_value: "Unknown", lifetime_s: null });
    expect(cache_long).toMatchObject({ status: "explained", display_value: "Unknown", lifetime_s: null, summary: reason.text });
    expect(renderProofReportMarkdown(report)).toContain(reason.text);
  });

  it("handles subscription price_from inheritance vs per-use subscription and in-plan entries", () => {
    const meta = makeMeta({
      provider_docs: [
        {
          id: "anthropic-docs",
          name: "Anthropic's documentation",
          providers: ["anthropic"],
          pages: [{ url: "https://platform.claude.com/docs/en/about-claude/pricing", read: "2026-12-02", confirmed: "2026-12-07", status: "confirmed" }],
        },
        {
          id: "openai-docs",
          name: "OpenAI's documentation",
          providers: ["openai"],
          pages: [{ url: "https://developers.openai.com/api/docs/pricing", read: "2026-12-07", confirmed: "2026-12-08", status: "confirmed" }],
        },
      ],
    });

    const claudeSub = makeEntry(
      "claude-subscription",
      "claude-opus-5-5",
      {
        access: "subscription",
        pricing: {
          rates: { text: [{ when: {}, value: { input: 4, output: 20, cache_read: 0.2, cache_write: {} } }], other: [], withheld: [] },
          billing: [
            { when: { billing_mode: "included" }, value: "included" },
            { when: { billing_mode: "usage_credits" }, value: "per_use" },
          ],
          reference: { status: "known", ref: "anthropic/claude-opus-5-5" },
          stamp: { source: "provider-docs", date: "2026-12-07" },
          conditions: [],
          promotional: false,
        },
      },
      {
        statements: [
          {
            quantity: "price",
            when: {},
            statement: {
              source: "provider-docs",
              withheld: false,
              input: 4,
              output: 20,
              cache_read: 0.2,
              cache_write: null,
              cache_write_lifetimes: [],
              tiers: [],
              date: "2026-12-07",
              evidence_url: "https://platform.claude.com/docs/en/about-claude/pricing",
            },
          },
        ],
      },
    );

    const codexSub = makeEntry(
      "openai-codex",
      "gpt-6.2-sol",
      {
        access: "subscription",
        pricing: {
          rates: { text: [{ when: {}, value: { input: 2, output: 10, cache_read: 0.1, cache_write: {} } }], other: [], withheld: [] },
          billing: [{ when: {}, value: "included" }],
          reference: { status: "known", ref: "openai/gpt-6.2-sol" },
          stamp: { source: "provider-docs", date: "2026-12-08" },
          conditions: [],
          promotional: false,
        },
      },
      {
        statements: [
          {
            quantity: "price",
            when: {},
            statement: {
              source: "provider-docs",
              withheld: false,
              input: 2,
              output: 10,
              cache_read: 0.1,
              cache_write: null,
              cache_write_lifetimes: [],
              tiers: [],
              date: "2026-12-08",
              evidence_url: "https://developers.openai.com/api/docs/pricing",
            },
          },
        ],
      },
    );

    const devinOwnPrice = makeEntry(
      "devin",
      "gpt-6-1-sol",
      {
        access: "subscription",
        pricing: {
          rates: { text: [{ when: {}, value: { input: 2, output: 10, cache_read: null, cache_write: {} } }], other: [], withheld: [] },
          billing: [{ when: {}, value: "per_use" }],
          reference: { status: "known", ref: "openai/gpt-6.1-sol" },
          stamp: { source: "providers.dev", date: "2026-11-29" },
          conditions: [],
          promotional: false,
        },
      },
      {
        statements: [
          {
            quantity: "price",
            when: {},
            statement: {
              source: "providers.dev",
              withheld: false,
              input: 2,
              output: 10,
              cache_read: null,
              cache_write: null,
              cache_write_lifetimes: [],
              tiers: [],
              date: "2026-11-29",
              evidence_url: "https://docs.devin.ai/desktop/models",
            },
          },
        ],
      },
    );

    const inPlan = makeEntry("plan-co", "exclusive-1", {
      access: "subscription",
      pricing: {
        rates: { text: [], other: [], withheld: [] },
        billing: [{ when: {}, value: "included" }],
        reference: { status: "unknown", ref: null, reason: "no_api_model" },
        stamp: { source: null, date: null },
        conditions: [],
        promotional: false,
      },
    });

    const scope = ProofScopeSchema.parse({
      groups: [
        {
          id: "subs",
          title: "Subscriptions",
          entries: [
            { ref: "claude-subscription/claude-opus-5-5" },
            { ref: "openai-codex/gpt-6.2-sol" },
            { ref: "devin/gpt-6-1-sol" },
            { ref: "plan-co/exclusive-1" },
          ],
        },
      ],
    });

    const report = buildProofReport({ meta, entries: [claudeSub, codexSub, devinOwnPrice, inPlan] }, scope);
    const byRef = new Map(report.groups[0]!.rows.map((r) => [r.ref, r.cells.price]));

    expect(byRef.get("claude-subscription/claude-opus-5-5")).toMatchObject({
      status: "proved",
      basis: "reference",
      price_from: "anthropic/claude-opus-5-5",
      evidence_url: "https://platform.claude.com/docs/en/about-claude/pricing",
    });
    expect(byRef.get("claude-subscription/claude-opus-5-5")?.summary).toContain("Reference API list price (anthropic/claude-opus-5-5)");

    expect(byRef.get("openai-codex/gpt-6.2-sol")).toMatchObject({
      status: "proved",
      basis: "reference",
      price_from: "openai/gpt-6.2-sol",
    });
    expect(byRef.get("openai-codex/gpt-6.2-sol")?.summary).toContain("Reference API list price (openai/gpt-6.2-sol)");

    // Devin has its own per-use price even when api_reference is known; hand-cited without automated check -> explained.
    expect(byRef.get("devin/gpt-6-1-sol")).toMatchObject({
      status: "explained",
      basis: "per_use",
      price_from: null,
      api_reference: "openai/gpt-6.1-sol",
    });
    expect(byRef.get("devin/gpt-6-1-sol")?.summary).toBe(
      "Hand-cited from provider pricing page; not yet confirmed by an automated provider_docs check.",
    );

    expect(byRef.get("plan-co/exclusive-1")).toMatchObject({
      status: "explained",
      basis: "in_plan",
      display_value: "In plan",
      reference_unknown_reason: "no_api_model",
    });
  });

  it("supersedes pending notes automatically when cache_proofs is met and surfaces exact unmet reasons when not met", () => {
    const metRunPi = makeCacheRun("batch/short-pi", { client: "pi", prompt_tokens: 24000, date: "2026-12-06" });
    const metRunGw = makeCacheRun("batch/short-gw", {
      client: "agent+cliproxyapi",
      client_label: "Pi with pi-provimux, through Provimux",
      client_kind: "proxy",
      prompt_tokens: 24000,
      date: "2026-12-07",
    });
    const staleLongRun = makeCacheRun("batch/long-stale", {
      retention_profile: "long",
      parameter: "prompt_cache_retention",
      value: "12h",
      date: "2026-11-10",
      prompt_tokens: 8000,
      proof: { met: false, reasons: ["before_2026-11-24: measured on 2026-11-10", "stale: replaced; batch/long-current replaces it"] },
      replaced_by: "batch/long-current",
    });
    const currentLongRun = makeCacheRun("batch/long-current", {
      retention_profile: "long",
      parameter: "prompt_cache_retention",
      value: "12h",
      date: "2026-12-05",
      lifetime_s: 43200,
      first_miss_s: null,
      prompt_tokens: 24000,
      proof: { met: false, reasons: ["client_missing: no run through pi+cliproxyapi meets the bar"] },
      replaced_by: null,
    });

    const shortProof: LifetimeProof = {
      retention_profile: "short",
      route: "openai-api",
      route_label: "OpenAI API",
      parameter: null,
      value: null,
      met: true,
      met_by: ["batch/short-pi", "batch/short-gw"],
      clients_present: [
        { client: "pi", client_label: "Pi, straight to the provider" },
        { client: "agent+cliproxyapi", client_label: "Pi with pi-provimux, through Provimux" },
      ],
      clients_missing: [],
      not_applicable: [],
      evaluation_ids: ["batch/short-gw", "batch/short-pi"],
    };
    const longProof: LifetimeProof = {
      retention_profile: "long",
      route: "openai-api",
      route_label: "OpenAI API",
      parameter: "prompt_cache_retention",
      value: "12h",
      met: false,
      met_by: [],
      clients_present: [{ client: "pi", client_label: "Pi, straight to the provider" }],
      clients_missing: [{ client: "agent+cliproxyapi", client_label: "Pi with pi-provimux, through Provimux" }],
      not_applicable: [],
      evaluation_ids: ["batch/long-current", "batch/long-stale"],
    };

    const entry = makeEntry(
      "openai",
      "gpt-test",
      {
        cache: {
          support: "yes",
          short_profile: "30m",
          long_profile: "12h",
          profiles: {
            "30m": {
              retention_s: 1800,
              rely_on_s: 1800,
              evaluation_count: 2,
              stamp: { source: "measured", date: "2026-12-07" },
              documented: { documented: 1800, status: "not_contradicted", pi: null, pi_standing: "silent" },
              measured_with: [],
              through: { pi: 1800, "agent+cliproxyapi": 1800 },
              checks: [],
            },
            "12h": {
              retention_s: 43200,
              rely_on_s: 43200,
              evaluation_count: 2,
              stamp: { source: "measured", date: "2026-12-05" },
              documented: { documented: 43200, status: "not_contradicted", pi: null, pi_standing: "silent" },
              measured_with: [],
              through: { pi: 43200 },
              checks: [],
            },
          },
          regimes: [],
        },
      },
      {
        statements: [
          {
            quantity: "cache_short",
            when: {},
            statement: {
              source: "measured",
              value: 1800,
              withheld: false,
              at_least: false,
              below: 2100,
              scope: null,
              date: "2026-12-07",
              evidence_url: metRunGw.source,
              client: "pi",
              client_label: "Pi",
              client_kind: "direct",
              evaluation_id: "batch/short-pi",
            },
          },
          {
            quantity: "cache_long",
            when: {},
            statement: {
              source: "measured",
              value: 43200,
              withheld: false,
              at_least: false,
              below: null,
              scope: null,
              date: "2026-12-05",
              evidence_url: currentLongRun.source,
              client: "pi",
              client_label: "Pi",
              client_kind: "direct",
              evaluation_id: "batch/long-current",
            },
          },
        ],
      },
      {
        cache: [metRunPi, metRunGw, currentLongRun, staleLongRun],
        cache_proofs: [shortProof, longProof],
      },
    );

    const scope = ProofScopeSchema.parse({
      groups: [{ id: "o", title: "OpenAI", entries: [{ ref: "openai/gpt-test" }] }],
      pending_notes: [
        {
          provider: "openai",
          quantities: ["cache_short", "cache_long"],
          scheduled_for: "2026-12-15",
          note: "Pending scheduled measurement.",
        },
      ],
    });

    const report = buildProofReport({ meta: makeMeta(), entries: [entry] }, scope);
    const row = report.groups[0]!.rows[0]!;

    // Pending note MUST be superseded when cache_proofs.met === true.
    expect(row.cells.cache_short.status).toBe("proved");
    expect(row.cells.cache_short.pending_note).toBeNull();
    expect(row.cells.cache_short.proof?.prompt_tokens).toEqual([24000]);
    expect(row.cells.cache_short.proof?.measured_date).toBe("2026-12-07");
    expect(row.cells.cache_short.proof?.clients_present.map((c) => c.client)).toEqual(["pi", "agent+cliproxyapi"]);
    expect(row.cells.cache_short.summary).not.toContain("Pending scheduled measurement");

    // Unmet proof stays `explained`, auto-retires pending note once any measurement exists, cites exact missing client, ignores stale replaced run's reasons.
    expect(row.cells.cache_long.status).toBe("explained");
    expect(row.cells.cache_long.pending_note).toBeNull();
    expect(row.cells.cache_long.proof?.met).toBe(false);
    expect(row.cells.cache_long.proof?.raw_reasons).toEqual(["client_missing: no run through pi+cliproxyapi meets the bar"]);
    expect(row.cells.cache_long.proof?.unmet_reasons).toEqual(["missing qualifying run through Pi via Provimux"]);
    expect(row.cells.cache_long.proof?.prompt_tokens).toEqual([24000]);
  });

  it("enforces stale_after_days freshness, live-check gating for providers.dev prices, and probe-measured limits as explained", () => {
    const meta = makeMeta({
      generated_at: "2026-12-08T12:00:00.000Z",
      stale_after_days: 90,
      provider_docs: [
        {
          id: "acme-docs",
          name: "Acme's documentation",
          providers: ["acme"],
          pages: [
            { url: "https://acme.example/fresh", read: "2026-12-01", confirmed: "2026-12-07", status: "confirmed" },
            { url: "https://acme.example/stale", read: "2026-08-01", confirmed: "2026-09-08", status: "confirmed" },
            { url: "https://acme.example/differs", read: "2026-12-01", confirmed: "2026-12-07", status: "differs" },
          ],
        },
      ],
    });

    const staleDocs = makeEntry(
      "acme",
      "stale-docs",
      {
        pricing: {
          rates: { text: [{ when: {}, value: { input: 1, output: 2, cache_read: null, cache_write: {} } }], other: [], withheld: [] },
          billing: [{ when: {}, value: "per_use" }],
          reference: null,
          stamp: { source: "provider-docs", date: "2026-08-01" },
          conditions: [],
          promotional: false,
        },
        limit_notes: {
          input_window: { source: "provider-docs", date: "2026-08-01", at_least: false, reason: null },
          max_output: { source: "measured", date: "2026-12-02", at_least: true, reason: null },
        },
      },
      {
        statements: [
          {
            quantity: "price",
            when: {},
            statement: { source: "provider-docs", withheld: false, input: 1, output: 2, cache_read: null, cache_write: null, cache_write_lifetimes: [], tiers: [], date: "2026-08-01", evidence_url: "https://acme.example/stale" },
          },
          {
            quantity: "input_window",
            when: {},
            statement: { source: "provider-docs", value: 200000, withheld: false, at_least: false, below: null, scope: "window", date: "2026-08-01", evidence_url: "https://acme.example/stale", client: null, client_label: null, client_kind: null, evaluation_id: null },
          },
          {
            quantity: "max_output",
            when: {},
            statement: { source: "measured", value: 64000, withheld: false, at_least: true, below: null, scope: null, date: "2026-12-02", evidence_url: "https://example.com/max-out.jsonl", client: "direct", client_label: "Probe", client_kind: "direct", evaluation_id: null },
          },
        ],
      },
    );

    const pdevFresh = makeEntry(
      "acme",
      "pdev-fresh",
      {
        pricing: {
          rates: { text: [{ when: {}, value: { input: 1, output: 2, cache_read: null, cache_write: {} } }], other: [], withheld: [] },
          billing: [{ when: {}, value: "per_use" }],
          reference: null,
          stamp: { source: "providers.dev", date: "2026-12-01" },
          conditions: [],
          promotional: false,
        },
      },
      {
        statements: [
          {
            quantity: "price",
            when: {},
            statement: { source: "providers.dev", withheld: false, input: 1, output: 2, cache_read: null, cache_write: null, cache_write_lifetimes: [], tiers: [], date: "2026-12-01", evidence_url: "https://acme.example/fresh" },
          },
        ],
      },
    );

    const pdevDiffers = makeEntry(
      "acme",
      "pdev-differs",
      {
        pricing: {
          rates: { text: [{ when: {}, value: { input: 1, output: 2, cache_read: null, cache_write: {} } }], other: [], withheld: [] },
          billing: [{ when: {}, value: "per_use" }],
          reference: null,
          stamp: { source: "providers.dev", date: "2026-12-01" },
          conditions: [],
          promotional: false,
        },
      },
      {
        statements: [
          {
            quantity: "price",
            when: {},
            statement: { source: "providers.dev", withheld: false, input: 1, output: 2, cache_read: null, cache_write: null, cache_write_lifetimes: [], tiers: [], date: "2026-12-01", evidence_url: "https://acme.example/differs" },
          },
        ],
      },
    );

    const pdevStale = makeEntry(
      "acme",
      "pdev-stale",
      {
        pricing: {
          rates: { text: [{ when: {}, value: { input: 1, output: 2, cache_read: null, cache_write: {} } }], other: [], withheld: [] },
          billing: [{ when: {}, value: "per_use" }],
          reference: null,
          stamp: { source: "providers.dev", date: "2026-08-01" },
          conditions: [],
          promotional: false,
        },
      },
      {
        statements: [
          {
            quantity: "price",
            when: {},
            statement: { source: "providers.dev", withheld: false, input: 1, output: 2, cache_read: null, cache_write: null, cache_write_lifetimes: [], tiers: [], date: "2026-08-01", evidence_url: "https://acme.example/stale" },
          },
        ],
      },
    );

    const scope = ProofScopeSchema.parse({
      groups: [
        {
          id: "acme",
          title: "Acme",
          entries: [
            { ref: "acme/stale-docs" },
            { ref: "acme/pdev-fresh" },
            { ref: "acme/pdev-differs" },
            { ref: "acme/pdev-stale" },
          ],
        },
      ],
    });
    const report = buildProofReport({ meta, entries: [staleDocs, pdevFresh, pdevDiffers, pdevStale] }, scope);
    const byModel = new Map(report.groups[0]!.rows.map((r) => [r.model, r]));

    expect(byModel.get("stale-docs")?.cells.price.status).toBe("documented_unchecked");
    expect(byModel.get("stale-docs")?.cells.price.summary).toContain("older than 90 days");
    expect(byModel.get("stale-docs")?.cells.input_window.status).toBe("documented_unchecked");
    expect(byModel.get("stale-docs")?.cells.input_window.summary).toContain("older than 90 days");
    expect(byModel.get("stale-docs")?.cells.max_output.status).toBe("explained");
    expect(byModel.get("stale-docs")?.cells.max_output.summary).toContain("≥ 64,000 tokens (lower bound)");
    expect(byModel.get("stale-docs")?.cells.max_output.summary).toContain("2026-12-02");
    expect(byModel.get("stale-docs")?.cells.max_output.summary).toContain("Measured by probe; formal limit proof criteria are separate (see Methodology).");

    expect(byModel.get("pdev-fresh")?.cells.price.status).toBe("proved");
    expect(byModel.get("pdev-differs")?.cells.price.status).toBe("disagrees");
    expect(byModel.get("pdev-differs")?.cells.price.disagreement_note).toContain("differs");
    expect(byModel.get("pdev-stale")?.cells.price.status).toBe("explained");
    expect(byModel.get("pdev-stale")?.cells.price.summary).toContain("older than 90 days");
  });

  it("keeps models.dev cache cells secondary with pending note attached, supports explicit refs, and auto-retires on negative measurement", () => {
    const meta = makeMeta({
      provider_docs: [
        {
          id: "acme-docs",
          name: "Acme's documentation",
          providers: ["acme"],
          pages: [{ url: "https://acme.example/cache", read: "2026-12-07", confirmed: "2026-12-08", status: "confirmed" }],
        },
      ],
    });

    const secPending = makeEntry(
      "acme",
      "core-sec",
      {
        cache: {
          support: "yes",
          short_profile: "30m",
          long_profile: null,
          profiles: {
            "30m": { retention_s: 1800, rely_on_s: 1800, evaluation_count: 0, stamp: { source: "models.dev", date: "2026-12-08" }, documented: { documented: 1800, status: null, pi: null, pi_standing: "silent" }, measured_with: [], through: {}, checks: [] },
          },
          regimes: [],
        },
      },
      {
        statements: [
          { quantity: "cache_short", when: {}, statement: { source: "models.dev", value: 1800, withheld: false, at_least: false, below: null, scope: null, date: "2026-12-08", evidence_url: null, client: null, client_label: null, client_kind: null, evaluation_id: null } },
        ],
      },
    );

    const docPending = makeEntry(
      "acme",
      "core-doc",
      {
        cache: {
          support: "yes",
          short_profile: "30m",
          long_profile: null,
          profiles: {
            "30m": { retention_s: 1800, rely_on_s: 1800, evaluation_count: 0, stamp: { source: "provider-docs", date: "2026-12-07" }, documented: { documented: 1800, status: null, pi: null, pi_standing: "silent" }, measured_with: [], through: {}, checks: [] },
          },
          regimes: [],
        },
      },
      {
        statements: [
          { quantity: "cache_short", when: {}, statement: { source: "provider-docs", value: 1800, withheld: false, at_least: false, below: null, scope: null, date: "2026-12-07", evidence_url: "https://acme.example/cache", client: null, client_label: null, client_kind: null, evaluation_id: null } },
        ],
      },
    );

    const negativeRun = makeCacheRun("batch/neg-0-54", { retention_profile: "short", lifetime_s: 0, counts: false, stands: false, proof: { met: false, reasons: ["no_hits"] } });
    const negMeasured = makeEntry(
      "acme",
      "core-neg",
      { cache: { support: "yes", short_profile: null, long_profile: null, profiles: {}, regimes: [] } },
      {},
      { cache: [negativeRun] },
    );

    const unlistedFromPending = makeEntry(
      "acme",
      "healthcare-variant",
      {
        cache: {
          support: "yes",
          short_profile: "30m",
          long_profile: null,
          profiles: {
            "30m": { retention_s: 1800, rely_on_s: 1800, evaluation_count: 0, stamp: { source: "models.dev", date: "2026-12-08" }, documented: { documented: 1800, status: null, pi: null, pi_standing: "silent" }, measured_with: [], through: {}, checks: [] },
          },
          regimes: [],
        },
      },
      {
        statements: [
          { quantity: "cache_short", when: {}, statement: { source: "models.dev", value: 1800, withheld: false, at_least: false, below: null, scope: null, date: "2026-12-08", evidence_url: null, client: null, client_label: null, client_kind: null, evaluation_id: null } },
        ],
      },
    );

    const scope = ProofScopeSchema.parse({
      groups: [
        {
          id: "acme",
          title: "Acme",
          entries: [
            { ref: "acme/core-sec" },
            { ref: "acme/core-doc" },
            { ref: "acme/core-neg" },
            { ref: "acme/healthcare-variant" },
          ],
        },
      ],
      pending_notes: [
        {
          refs: ["acme/core-sec", "acme/core-doc", "acme/core-neg"],
          quantities: ["cache_short"],
          scheduled_for: null,
          note: "Not measured yet on a paid API key; the documented value is shown.",
        },
      ],
    });

    const report = buildProofReport({ meta, entries: [secPending, docPending, negMeasured, unlistedFromPending] }, scope);
    const byModel = new Map(report.groups[0]!.rows.map((r) => [r.model, r.cells.cache_short]));

    expect(byModel.get("core-sec")?.status).toBe("secondary");
    expect(byModel.get("core-sec")?.pending_note?.note).toBe("Not measured yet on a paid API key; the documented value is shown.");
    expect(byModel.get("core-doc")?.status).toBe("explained");
    expect(byModel.get("core-doc")?.pending_note?.note).toBe("Not measured yet on a paid API key; the documented value is shown.");
    expect(byModel.get("core-neg")?.status).toBe("explained");
    expect(byModel.get("core-neg")?.pending_note).toBeNull();
    expect(byModel.get("healthcare-variant")?.status).toBe("secondary");
    expect(byModel.get("healthcare-variant")?.pending_note).toBeNull();

    // Verify DEFAULT_PROOF_SCOPE pending_notes use explicit refs only, zero hardcoded dates, zero "credits".
    for (const note of DEFAULT_PROOF_SCOPE.pending_notes) {
      expect(note.provider).toBeUndefined();
      expect(note.refs?.length ?? 0).toBeGreaterThan(0);
      expect(note.scheduled_for).toBeNull();
      expect(note.note).not.toMatch(/\bcredits\b/i);
      expect(note.note).not.toMatch(/2026-12-1[03]/);
    }
  });

  it("handles source_conflicts (disagrees vs proved cache with warning) separately from pi.dev client_drift", () => {
    const meta = makeMeta({
      provider_docs: [
        {
          id: "acme-docs",
          name: "Acme's documentation",
          providers: ["acme"],
          pages: [{ url: "https://acme.example/pricing", read: "2026-12-01", confirmed: "2026-12-07", status: "confirmed" }],
        },
      ],
    });

    const metLong = makeCacheRun("batch/long-55m", {
      retention_profile: "long",
      value: "1h",
      lifetime_s: 3300,
      first_miss_s: 3600,
      prompt_tokens: 32000,
    });
    const entry = makeEntry(
      "acme",
      "conflict-model",
      {
        source_conflicts: ["price", "input_window", "cache_long"],
        client_drift: ["max_output"],
        pricing: {
          rates: { text: [{ when: {}, value: { input: 4, output: 20, cache_read: null, cache_write: {} } }], other: [], withheld: [] },
          billing: [{ when: {}, value: "per_use" }],
          reference: null,
          stamp: { source: "provider-docs", date: "2026-12-07" },
          conditions: [],
          promotional: false,
        },
        limit_notes: {
          input_window: { source: "measured", date: "2026-12-01", at_least: true, reason: null },
          max_output: { source: "provider-docs", date: "2026-12-07", at_least: false, reason: null },
        },
        cache: {
          support: "yes",
          short_profile: null,
          long_profile: "1h",
          profiles: {
            "1h": {
              retention_s: 3600,
              rely_on_s: 3300,
              evaluation_count: 1,
              stamp: { source: "measured", date: "2026-12-06" },
              documented: { documented: 3600, status: "contradicted", pi: null, pi_standing: "silent" },
              measured_with: [],
              through: { pi: 3300 },
              checks: [],
            },
          },
          regimes: [],
        },
      },
      {
        statements: [
          {
            quantity: "price",
            when: {},
            statement: {
              source: "provider-docs",
              withheld: false,
              input: 4,
              output: 20,
              cache_read: null,
              cache_write: null,
              cache_write_lifetimes: [],
              tiers: [],
              date: "2026-12-07",
              evidence_url: "https://acme.example/pricing",
            },
          },
          {
            quantity: "price",
            when: {},
            statement: {
              source: "models.dev",
              withheld: false,
              input: 5,
              output: 25,
              cache_read: null,
              cache_write: null,
              cache_write_lifetimes: [],
              tiers: [],
              date: "2026-12-08",
              evidence_url: null,
            },
          },
          {
            quantity: "input_window",
            when: {},
            statement: {
              source: "measured",
              value: 180000,
              withheld: false,
              at_least: true,
              below: 181000,
              scope: "input",
              date: "2026-12-01",
              evidence_url: "https://example.com/lim.jsonl",
              client: "pi",
              client_label: "Pi",
              client_kind: "direct",
              evaluation_id: null,
            },
          },
          {
            quantity: "input_window",
            when: {},
            statement: {
              source: "providers.dev",
              value: 200000,
              withheld: false,
              at_least: false,
              below: null,
              scope: "window",
              date: "2026-12-01",
              evidence_url: "https://acme.example/models",
              client: null,
              client_label: null,
              client_kind: null,
              evaluation_id: null,
            },
          },
          {
            quantity: "max_output",
            when: {},
            statement: {
              source: "provider-docs",
              value: 64000,
              withheld: false,
              at_least: false,
              below: null,
              scope: null,
              date: "2026-12-07",
              evidence_url: "https://acme.example/pricing",
              client: null,
              client_label: null,
              client_kind: null,
              evaluation_id: null,
            },
          },
          {
            quantity: "cache_long",
            when: {},
            statement: {
              source: "measured",
              value: 3300,
              withheld: false,
              at_least: false,
              below: 3600,
              scope: null,
              date: "2026-12-06",
              evidence_url: metLong.source,
              client: "pi",
              client_label: "Pi",
              client_kind: "direct",
              evaluation_id: "batch/long-55m",
            },
          },
          {
            quantity: "cache_long",
            when: {},
            statement: {
              source: "providers.dev",
              value: 3600,
              withheld: false,
              at_least: false,
              below: null,
              scope: null,
              date: "2026-12-04",
              evidence_url: "https://acme.example/cache",
              client: null,
              client_label: null,
              client_kind: null,
              evaluation_id: null,
            },
          },
        ],
      },
      {
        cache: [metLong],
        cache_proofs: [
          {
            retention_profile: "long",
            route: "acme-api",
            route_label: "Acme API",
            parameter: "ttl",
            value: "1h",
            met: true,
            met_by: ["batch/long-55m"],
            clients_present: [{ client: "pi", client_label: "Pi" }],
            clients_missing: [],
            not_applicable: [],
            evaluation_ids: ["batch/long-55m"],
          },
        ],
      },
    );

    const scope = ProofScopeSchema.parse({
      groups: [{ id: "acme", title: "Acme", entries: [{ ref: "acme/conflict-model" }] }],
    });
    const report = buildProofReport({ meta, entries: [entry] }, scope);
    const row = report.groups[0]!.rows[0]!;

    expect(row.cells.price.status).toBe("disagrees");
    expect(row.cells.price.agreement).toBe("differ");
    expect(row.cells.price.disagreement_note).toContain("$4/$20");
    expect(row.cells.price.disagreement_note).toContain("$5/$25");

    expect(row.cells.input_window.status).toBe("disagrees");
    expect(row.cells.input_window.scope).toBe("accepted_input");

    // pi.dev drift does NOT demote a confirmed provider-docs cell to `disagrees`.
    expect(row.cells.max_output.status).toBe("proved");
    expect(row.cells.max_output.client_drift).toBe(true);

    // Proven cache run stays `proved` while keeping disagreement warning attached.
    expect(row.cells.cache_long.status).toBe("proved");
    expect(row.cells.cache_long.agreement).toBe("differ");
    expect(row.cells.cache_long.disagreement_note).toContain("3,300 s");
    expect(report.summary.disagreement_warnings).toBe(3);
    expect(report.summary.client_drift_cells).toBe(1);
    assertSummaryInvariants(report);
  });

  it("auto-detects recent releases >= 2026-11-01 without duplicating core rows or including removed offers", () => {
    const core = makeEntry("openai", "already-in-core", { release_date: "2026-11-20" });
    const recentNew = makeEntry("openai", "brand-new-nov", { release_date: "2026-11-01" });
    const recentNewer = makeEntry("anthropic", "brand-new-dec", { release_date: "2026-12-03" });
    const older = makeEntry("openai", "old-oct", { release_date: "2026-10-31" });
    const unwatched = makeEntry("other-lab", "new-unwatched", { release_date: "2026-12-05" });
    const removed = makeEntry("openai", "removed-nov", { release_date: "2026-11-25" });
    const deprecated = makeEntry("openai", "deprecated-nov", { release_date: "2026-11-26", status: "deprecated" });
    const retired = makeEntry("anthropic", "retired-dec", { release_date: "2026-12-02", status: "retired" });

    const readings: InternalProviderReadingsJSON[] = [
      {
        provider: "openai",
        listing: null,
        readings: [
          {
            ...removed.entry,
            entry: true,
            offers: [
              {
                id: "removed-nov",
                entry: { provider: "openai", model: "removed-nov" },
                name: "removed-nov",
                owner: null,
                canonical: null,
                released: "2026-11-25",
                context_window: null,
                max_input: null,
                max_output: null,
                aliases: [],
                variants: [],
                input_modalities: null,
                output_modalities: null,
                reasoning: null,
                web_search: null,
                plans: [],
                hidden: false,
                removed_on: "2026-12-01",
                position: 0,
              },
            ],
            pi: [],
            comparison: {
              input_window: { documented: null, status: null, pi: null, pi_standing: null },
              max_output: { documented: null, status: null, pi: null, pi_standing: null },
            },
          },
        ],
      },
    ];

    const scope = ProofScopeSchema.parse({
      groups: [
        {
          id: "core",
          title: "Core",
          entries: [
            { ref: "openai/already-in-core" },
            { ref: "openai/missing-broken" },
            { ref: "openai/planned-unlisted", unlisted_reason: "Intentionally not listed yet." },
          ],
        },
      ],
      recent_releases: {
        id: "recent",
        title: "Recent",
        since: "2026-11-01",
        providers: ["anthropic", "openai"],
      },
    });

    const report = buildProofReport(
      { meta: makeMeta(), entries: [core, recentNew, recentNewer, older, unwatched, removed, deprecated, retired], readings },
      scope,
    );

    expect(report.missing_scope_refs).toEqual(["openai/missing-broken"]);
    const unlistedRow = report.groups[0]!.rows.find((r) => r.ref === "openai/planned-unlisted")!;
    expect(unlistedRow.intentionally_unlisted).toBe(true);
    expect(unlistedRow.status).toBe("explained");

    const recentGroup = report.groups.find((g) => g.id === "recent")!;
    expect(recentGroup.rows.map((r) => r.ref)).toEqual(["anthropic/brand-new-dec", "openai/brand-new-nov"]);
    expect(recentGroup.rows.every((r) => r.auto_detected_recent)).toBe(true);
    assertSummaryInvariants(report);
  });

  it("keeps multi-proof cache profiles explained if any proof is unmet, and classifies unmeasured provider-docs cache cells", () => {
    const meta = makeMeta({
      provider_docs: [
        {
          id: "acme-docs",
          name: "Acme's documentation",
          providers: ["acme"],
          pages: [
            { url: "https://acme.example/cache-ok", read: "2026-12-01", confirmed: "2026-12-07", status: "confirmed" },
            { url: "https://acme.example/cache-unchk", read: "2026-12-02", confirmed: null, status: "unchecked" },
          ],
        },
      ],
    });
    const metRun = makeCacheRun("batch/1h-met", { retention_profile: "long", parameter: "ttl", value: "1h", lifetime_s: 3600 });
    const unmetRun = makeCacheRun("batch/24h-unmet", {
      retention_profile: "long",
      parameter: "ttl",
      value: "24h",
      lifetime_s: 86400,
      proof: { met: false, reasons: ["client_missing: no run through pi+cliproxyapi meets the bar"] },
    });

    const multiProof = makeEntry(
      "acme",
      "multi-long",
      {
        pricing: {
          rates: { text: [{ when: {}, value: { input: 1, output: 2, cache_read: null, cache_write: {} } }], other: [], withheld: [] },
          billing: [{ when: {}, value: "per_use" }],
          reference: null,
          stamp: { source: "providers.dev", date: "2026-12-01" },
          conditions: [],
          promotional: false,
        },
        cache: {
          support: "yes",
          short_profile: "5m",
          long_profile: "1h",
          profiles: {
            "5m": {
              retention_s: 300,
              rely_on_s: 300,
              evaluation_count: 0,
              stamp: { source: "provider-docs", date: "2026-12-07" },
              documented: { documented: 300, status: null, pi: null, pi_standing: "silent" },
              measured_with: [],
              through: {},
              checks: [],
            },
            "1h": {
              retention_s: 3600,
              rely_on_s: 3600,
              evaluation_count: 2,
              stamp: { source: "measured", date: "2026-12-06" },
              documented: { documented: 3600, status: "not_contradicted", pi: null, pi_standing: "silent" },
              measured_with: [],
              through: { pi: 3600 },
              checks: [],
            },
          },
          regimes: [],
        },
      },
      {
        statements: [
          {
            quantity: "price",
            when: {},
            statement: {
              source: "providers.dev",
              withheld: false,
              input: 1,
              output: 2,
              cache_read: null,
              cache_write: null,
              cache_write_lifetimes: [],
              tiers: [],
              date: "2026-12-01",
              evidence_url: null, // missing URL -> must NOT be `proved`
            },
          },
          {
            quantity: "cache_short",
            when: {},
            statement: {
              source: "provider-docs",
              value: 300,
              withheld: false,
              at_least: false,
              below: null,
              scope: null,
              date: "2026-12-07",
              evidence_url: "https://acme.example/cache-ok",
              client: null,
              client_label: null,
              client_kind: null,
              evaluation_id: null,
            },
          },
        ],
      },
      {
        cache: [metRun, unmetRun],
        cache_proofs: [
          {
            retention_profile: "long",
            route: "acme-api",
            route_label: "Acme API",
            parameter: "ttl",
            value: "1h",
            met: true,
            met_by: ["batch/1h-met"],
            clients_present: [{ client: "pi", client_label: "Pi" }],
            clients_missing: [],
            not_applicable: [],
            evaluation_ids: ["batch/1h-met"],
          },
          {
            retention_profile: "long",
            route: "acme-api",
            route_label: "Acme API",
            parameter: "ttl",
            value: "24h",
            met: false,
            met_by: [],
            clients_present: [{ client: "pi", client_label: "Pi" }],
            clients_missing: [{ client: "agent+cliproxyapi", client_label: "Pi via Provimux" }],
            not_applicable: [],
            evaluation_ids: ["batch/24h-unmet"],
          },
        ],
      },
    );

    const uncheckedCache = makeEntry(
      "acme",
      "unchk-cache",
      {
        cache: {
          support: "yes",
          short_profile: "5m",
          long_profile: null,
          profiles: {
            "5m": {
              retention_s: 300,
              rely_on_s: 300,
              evaluation_count: 0,
              stamp: { source: "provider-docs", date: "2026-12-02" },
              documented: { documented: 300, status: null, pi: null, pi_standing: "silent" },
              measured_with: [],
              through: {},
              checks: [],
            },
          },
          regimes: [],
        },
      },
      {
        statements: [
          {
            quantity: "cache_short",
            when: {},
            statement: {
              source: "provider-docs",
              value: 300,
              withheld: false,
              at_least: false,
              below: null,
              scope: null,
              date: "2026-12-02",
              evidence_url: "https://acme.example/cache-unchk",
              client: null,
              client_label: null,
              client_kind: null,
              evaluation_id: null,
            },
          },
        ],
      },
    );

    const scope = ProofScopeSchema.parse({
      groups: [{ id: "acme", title: "Acme", entries: [{ ref: "acme/multi-long" }, { ref: "acme/unchk-cache" }] }],
    });
    const report = buildProofReport({ meta, entries: [multiProof, uncheckedCache] }, scope);
    const [r1, r2] = report.groups[0]!.rows;

    expect(r1!.cells.price.status).toBe("explained");
    expect(r1!.cells.cache_short.status).toBe("documented");
    expect(r1!.cells.cache_long.status).toBe("explained");
    expect(r1!.cells.cache_long.proof?.met).toBe(false);
    expect(r1!.cells.cache_long.proof?.all_proofs).toHaveLength(2);
    expect(r1!.cells.cache_long.proof?.clients_missing).toEqual([
      { client: "agent+cliproxyapi", label: "Pi via Provimux" },
    ]);
    expect(r1!.cells.cache_long.proof?.unmet_reasons.some((reason) => reason.includes("[24h]"))).toBe(true);

    expect(r2!.cells.cache_short.status).toBe("documented_unchecked");
    expect(r2!.cells.cache_long.status).toBe("explained");
    expect(r2!.cells.cache_long.display_value).toBe("None documented");
    expect(r2!.cells.cache_long.long_option_state).toBe("none_documented");

    // Unsupported cache.retention stays `not_applicable`; proved cache keeps date and evidence_url paired to the same measuredStmt.
    const olderRun = makeCacheRun("batch/run-a", { date: "2026-12-05", client: "pi" });
    const newerRun = makeCacheRun("batch/run-b", { date: "2026-12-07", client: "agent+cliproxyapi", client_label: "Pi via Provimux" });
    const pairedEntry = makeEntry(
      "acme",
      "paired-cache",
      {
        controls: {
          "cache.retention": { support: "unsupported", default: [], options: null },
          service_tier: { support: "unknown", default: [], options: null },
        },
        cache: {
          support: "yes",
          short_profile: "5m",
          long_profile: null,
          profiles: {
            "5m": { retention_s: 300, rely_on_s: 300, evaluation_count: 2, stamp: { source: "measured", date: "2026-12-07" }, documented: { documented: 300, status: "not_contradicted", pi: null, pi_standing: "silent" }, measured_with: [], through: { pi: 300, "agent+cliproxyapi": 300 }, checks: [] },
          },
          regimes: [],
        },
      },
      {
        statements: [
          { quantity: "cache_short", when: {}, statement: { source: "measured", value: 300, withheld: false, at_least: false, below: null, scope: null, date: "2026-12-05", evidence_url: olderRun.source, client: "pi", client_label: "Pi", client_kind: "direct", evaluation_id: "batch/run-a" } },
        ],
      },
      {
        cache: [olderRun, newerRun],
        cache_proofs: [
          {
            retention_profile: "short",
            route: "acme-api",
            route_label: "Acme API",
            parameter: null,
            value: null,
            met: true,
            met_by: ["batch/run-a", "batch/run-b"],
            clients_present: [
              { client: "pi", client_label: "Pi" },
              { client: "agent+cliproxyapi", client_label: "Pi via Provimux" },
            ],
            clients_missing: [],
            not_applicable: [],
            evaluation_ids: ["batch/run-a", "batch/run-b"],
          },
        ],
      },
    );
    const pairedReport = buildProofReport(
      { meta, entries: [pairedEntry] },
      ProofScopeSchema.parse({ groups: [{ id: "acme", title: "Acme", entries: [{ ref: "acme/paired-cache" }] }] }),
    );
    const pr = pairedReport.groups[0]!.rows[0]!;
    expect(pr.cells.cache_long.status).toBe("not_applicable");
    expect(pr.cells.cache_long.long_option_state).toBe("unsupported");
    expect(pr.cells.cache_short.status).toBe("proved");
    expect(pr.cells.cache_short.date).toBe("2026-12-05");
    expect(pr.cells.cache_short.evidence_url).toBe(olderRun.source);
    expect(pr.cells.cache_short.proof?.evidence_urls).toEqual([olderRun.source, newerRun.source]);
    assertSummaryInvariants(report);
  });

  it("links a pooled cache cell's raw result to the newest run of the pool its value is read from, never to a retired run", () => {
    // As openai-codex/gpt-6.2-sol: four runs pool into 30 min and name no raw result of their own; a gateway run from
    // before 22 November 2026 is retired, and its raw result is the proof's first in character order.
    const retired = makeCacheRun("a-old/GS1", { client: "cliproxyapi", client_label: "groundtruth's probe, through Provimux", client_kind: "proxy", date: "2026-11-17", lifetime_s: 0, first_miss_s: 150, results: [{ kind: "control", age_s: 0, hits: 1, checks: 1, hit_rate_pct: 100 }, { kind: "timed", age_s: 150, hits: 1, checks: 3, hit_rate_pct: 33.33 }] });
    const own = makeCacheRun("b-own/CX1", { client: "codex-cli", client_label: "OpenAI's Codex CLI", client_kind: "own_client", date: "2026-11-24", lifetime_s: 150 });
    const gw = makeCacheRun("parity/sol-gw", { client: "agent+cliproxyapi", client_label: "Pi via Provimux", client_kind: "proxy", date: "2026-12-03" });
    const pi = makeCacheRun("parity/sol-pi", { client: "pi", client_label: "Pi", client_kind: "direct", date: "2026-12-03" });
    const runs = [gw, pi, own, retired];
    const row = (run: typeof pi, counts: boolean) => ({
      client: run.client, label: run.client_label, kind: run.client_kind, date: run.date, seconds: run.lifetime_s!, counts,
      checks: run.results.reduce((sum, item) => sum + item.checks, 0), hits: run.results.reduce((sum, item) => sum + item.hits, 0), first_miss_s: run.first_miss_s, asked: null,
    });
    const entryOf = (met: boolean) => makeEntry(
      "acme",
      "pooled-cache",
      {
        access: "subscription",
        controls: {
          "cache.retention": { support: "unsupported", default: [], options: [] },
          service_tier: { support: "unknown", default: [], options: null },
        },
        cache: {
          support: "yes",
          short_profile: "implicit",
          long_profile: null,
          profiles: {
            implicit: {
              retention_s: null, rely_on_s: 1800, evaluation_count: 4, stamp: { source: "measured", date: "2026-12-03" },
              documented: { documented: null, status: null, pi: null, pi_standing: "silent" }, measured_with: [], through: {},
              checks: [row(gw, true), row(pi, true), row(own, true), row(retired, false)], hit_rate_inside: 0.83,
            },
          },
          regimes: [],
        },
      },
      {
        statements: [
          { quantity: "cache_short", when: {}, statement: { source: "measured", value: 1800, withheld: false, at_least: false, below: 2700, scope: null, date: "2026-12-03", evidence_url: null, client: null, client_label: null, client_kind: null, evaluation_id: null } },
        ],
      },
      {
        cache: runs,
        cache_proofs: [
          {
            retention_profile: "short", route: "acme-login", route_label: "Acme login", parameter: null, value: null, met, met_by: met ? [gw.id, pi.id, own.id] : [],
            clients_present: [{ client: "codex-cli", client_label: "OpenAI's Codex CLI" }], clients_missing: met ? [] : [{ client: "pi", client_label: "Pi" }], not_applicable: [],
            evaluation_ids: runs.map((run) => run.id),
          },
        ],
      },
    );
    const cellOf = (met: boolean) => buildProofReport(
      { meta: makeMeta(), entries: [entryOf(met)] },
      ProofScopeSchema.parse({ groups: [{ id: "acme", title: "Acme", entries: [{ ref: "acme/pooled-cache" }] }] }),
    ).groups[0]!.rows[0]!.cells.cache_short;
    const unproven = cellOf(false);
    expect(unproven.status).toBe("explained");
    expect(unproven.proof?.evidence_urls[0]).toBe(retired.source);
    // The newest date of the pool, then the highest id: sol-pi, not the retired GS1 the proof lists first.
    expect(unproven.evidence_url).toBe(pi.source);
    expect(unproven.date).toBe("2026-12-03");
    // Proven: the same run, of the statement's date, where the statement names none.
    const proven = cellOf(true);
    expect(proven.status).toBe("proved");
    expect(proven.evidence_url).toBe(pi.source);
    expect(proven.date).toBe("2026-12-03");
  });

  it("links the binding pool's newest run by id where two request settings give the same check rows, and never falls back to a retired run", () => {
    // Two reasoning settings repeat the same per-run outcomes, so their check rows are identical and pool to the same
    // 30 min: the rows alone cannot tell the binding pool's runs from the others. A retired gateway run (GS1, before
    // 22 November 2026) is the proof's first raw result in character order.
    const results = [
      { kind: "control" as const, age_s: 0, hits: 1, checks: 1, hit_rate_pct: 100 },
      { kind: "timed" as const, age_s: 900, hits: 3, checks: 3, hit_rate_pct: 100 },
      { kind: "timed" as const, age_s: 1800, hits: 3, checks: 3, hit_rate_pct: 100 },
      { kind: "timed" as const, age_s: 2700, hits: 0, checks: 3, hit_rate_pct: 0 },
    ];
    const retired = makeCacheRun("a-old/GS1", { client: "cliproxyapi", client_label: "groundtruth's probe, through Provimux", client_kind: "proxy", date: "2026-11-17", lifetime_s: 0, first_miss_s: 150, results: [{ kind: "control", age_s: 0, hits: 1, checks: 1, hit_rate_pct: 100 }, { kind: "timed", age_s: 150, hits: 1, checks: 3, hit_rate_pct: 33.33 }] });
    const armOf = (id: string, effort: string, client: "pi" | "agent+cliproxyapi") => makeCacheRun(id, {
      client, client_label: client === "pi" ? "Pi" : "Pi via Provimux", client_kind: client === "pi" ? "direct" : "proxy", date: "2026-12-03",
      request_settings: { reasoning_effort: effort }, setting_id: effort === "high" ? "aaaaaaaaaaaa" : "bbbbbbbbbbbb",
      results, lifetime_s: 1800, first_miss_s: 2700, tested_from_s: 900,
    });
    // The binding pool is the first key in code point order at an equal value and inside rate: "high" before "low".
    const highGw = armOf("parity/high-gw", "high", "agent+cliproxyapi");
    const highPi = armOf("parity/high-pi", "high", "pi");
    const lowGw = armOf("parity/low-gw", "low", "agent+cliproxyapi");
    const lowPi = armOf("parity/low-pi", "low", "pi");
    const runs = [highGw, highPi, lowGw, lowPi, retired];
    const row = (run: typeof highPi, counts: boolean) => ({
      client: run.client, label: run.client_label, kind: run.client_kind, date: run.date, seconds: run.lifetime_s!, counts,
      checks: run.results.reduce((sum, item) => sum + item.checks, 0), hits: run.results.reduce((sum, item) => sum + item.hits, 0), first_miss_s: run.first_miss_s, asked: null,
    });
    const checks = [row(highGw, true), row(highPi, true), row(lowGw, false), row(lowPi, false), row(retired, false)];
    // The two settings' rows are the same text: matching on rows finds no run of the binding pool alone.
    const withoutCounts = (item: (typeof checks)[number]) => ({ ...item, counts: null });
    expect(withoutCounts(checks[2]!)).toEqual(withoutCounts(checks[0]!));
    expect(withoutCounts(checks[3]!)).toEqual(withoutCounts(checks[1]!));
    const entryOf = (met: boolean, relyOn: number) => makeEntry(
      "acme",
      "tied-settings",
      {
        access: "subscription",
        controls: {
          "cache.retention": { support: "unsupported", default: [], options: [] },
          service_tier: { support: "unknown", default: [], options: null },
        },
        cache: {
          support: "yes",
          short_profile: "implicit",
          long_profile: null,
          profiles: {
            implicit: {
              retention_s: null, rely_on_s: relyOn, evaluation_count: 5, stamp: { source: "measured", date: "2026-12-03" },
              documented: { documented: null, status: null, pi: null, pi_standing: "silent" }, measured_with: [], through: {},
              checks, hit_rate_inside: 1,
            },
          },
          regimes: [],
        },
      },
      {
        statements: [
          { quantity: "cache_short", when: {}, statement: { source: "measured", value: relyOn, withheld: false, at_least: false, below: 2700, scope: null, date: "2026-12-03", evidence_url: null, client: null, client_label: null, client_kind: null, evaluation_id: null } },
        ],
      },
      {
        cache: runs,
        cache_proofs: [
          {
            retention_profile: "short", route: "acme-login", route_label: "Acme login", parameter: null, value: null, met, met_by: met ? [highGw.id, highPi.id] : [],
            clients_present: [{ client: "pi", client_label: "Pi" }], clients_missing: met ? [] : [{ client: "codex-cli", client_label: "OpenAI's Codex CLI" }], not_applicable: [],
            evaluation_ids: runs.map((run) => run.id),
          },
        ],
      },
    );
    const cellOf = (met: boolean, relyOn = 1800) => buildProofReport(
      { meta: makeMeta(), entries: [entryOf(met, relyOn)] },
      ProofScopeSchema.parse({ groups: [{ id: "acme", title: "Acme", entries: [{ ref: "acme/tied-settings" }] }] }),
    ).groups[0]!.rows[0]!.cells.cache_short;

    const unproven = cellOf(false);
    expect(unproven.status).toBe("explained");
    expect(unproven.lifetime_s).toBe(1800);
    expect(unproven.proof?.evidence_urls[0]).toBe(retired.source);
    // By run id: the binding pool ("high") and its newest run, the highest id at the same date; never GS1.
    expect(unproven.evidence_url).toBe(highPi.source);
    expect(unproven.evidence_url).not.toBe(retired.source);
    expect(unproven.date).toBe("2026-12-03");
    const proven = cellOf(true);
    expect(proven.status).toBe("proved");
    expect(proven.evidence_url).toBe(highPi.source);

    // Where the profile states a value no pool of these runs gives, the binding run is not established and the rows are
    // ambiguous: the cell names no raw result rather than the proof's first one, and the proof keeps its whole list.
    const unknown = cellOf(false, 2700);
    expect(unknown.evidence_url).toBeNull();
    expect(unknown.proof?.evidence_urls).toContain(retired.source);
    expect(unknown.proof?.evidence_urls).toHaveLength(runs.length);
  });

  it("escapes special markdown characters safely and renders byte-identical deterministic output", () => {
    expect(escapeMdCell("A | B\n<script>alert(1)</script>")).toBe("A \\| B &lt;script&gt;alert(1)&lt;/script&gt;");

    const weird = makeEntry(
      "acme",
      "m-escape",
      {
        name: "Model [v1] | Alpha\nBeta <tag> `code`",
        pricing: {
          rates: { text: [{ when: {}, value: { input: 1, output: 2, cache_read: null, cache_write: {} } }], other: [], withheld: [] },
          billing: [{ when: {}, value: "per_use" }],
          reference: null,
          stamp: { source: "providers.dev", date: "2026-12-01" },
          conditions: [],
          promotional: false,
        },
      },
      {
        statements: [
          {
            quantity: "price",
            when: {},
            statement: {
              source: "providers.dev",
              withheld: false,
              input: 1,
              output: 2,
              cache_read: null,
              cache_write: null,
              cache_write_lifetimes: [],
              tiers: [],
              date: "2026-12-01",
              evidence_url: "https://acme.example/docs/model(v1) | page",
            },
          },
        ],
      },
    );
    const dataset1: ProofDataset = {
      meta: makeMeta({ dataset_version: 'ver"1', generated_at: "2026-12-08T01:00:00.000Z" }),
      entries: [weird],
    };
    const dataset2: ProofDataset = {
      meta: makeMeta({ dataset_version: 'ver"1', generated_at: "2026-12-08T23:59:59.000Z" }),
      entries: [weird],
    };
    const scope = ProofScopeSchema.parse({
      groups: [{ id: "g", title: "Group | <One>", entries: [{ ref: "acme/m-escape" }] }],
    });
    const md1 = renderProofReportMarkdown(buildProofReport(dataset1, scope));
    const md2 = renderProofReportMarkdown(buildProofReport(dataset2, scope));

    expect(md1).toBe(md2);
    expect(md1).not.toContain("generated_at:");
    expect(md1).not.toContain("Generated at:");
    expect(md1).toContain('title: "How we know"');
    expect(md1).toContain("# How we know");
    expect(md1).toContain("Documented, unchecked");
    expect(md1).toContain("Not applicable");
    expect(md1).toContain("Context window");
    expect(md1).toContain('dataset_version: "ver\\"1"');
    expect(md1).toContain("Model [v1] \\| Alpha Beta &lt;tag&gt; `code`");
    expect(md1).toContain("https://acme.example/docs/model%28v1%29%20%7C%20page");
    expect(md1).not.toContain("<tag>");
    expect(md1).not.toMatch(FORBIDDEN_WORDS);

    // Non-HTTP(S) URLs render as backticked plain text, never clickable markdown links.
    const unsafeEntry = makeEntry(
      "acme",
      "m-unsafe",
      {
        pricing: {
          rates: { text: [{ when: {}, value: { input: 1, output: 2, cache_read: null, cache_write: {} } }], other: [], withheld: [] },
          billing: [{ when: {}, value: "per_use" }],
          reference: null,
          stamp: { source: "providers.dev", date: "2026-12-01" },
          conditions: [],
          promotional: false,
        },
      },
      {
        statements: [
          { quantity: "price", when: {}, statement: { source: "providers.dev", withheld: false, input: 1, output: 2, cache_read: null, cache_write: null, cache_write_lifetimes: [], tiers: [], date: "2026-12-01", evidence_url: "javascript:alert(1)" } },
        ],
      },
    );
    const unsafeMd = renderProofReportMarkdown(
      buildProofReport(
        { meta: makeMeta(), entries: [unsafeEntry] },
        ProofScopeSchema.parse({ groups: [{ id: "g", title: "G", entries: [{ ref: "acme/m-unsafe" }] }] }),
      ),
    );
    expect(unsafeMd).not.toContain("](javascript:");
    expect(unsafeMd).toContain("`javascript:alert(1)`");
  });
});

