import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { LifetimeProof } from "../src/core/cache.ts";
import type { DevinPageCheckSnapshot } from "../src/core/devin-check.ts";
import { DEVIN_PAGE_URL } from "../src/core/devin-page.ts";
import type { EntryJSON, ReadingJSON } from "../src/core/v2/contract.ts";
import {
  buildProofReport,
  CELL_STATUSES,
  DEFAULT_PROOF_SCOPE,
  matchProviderDocsPage,
  normalizeDocsUrl,
  PROOF_QUANTITIES,
  ProofScopeSchema,
  renderProofReportMarkdown,
  type ExpandedV2Entry,
  type ProofDataset,
  type ProofReport,
  type ProofScope,
  type ProviderDocsSetSnapshot,
  type V2EvaluationsJSON,
  type V2EvidenceJSON,
  type V2MetaJSON,
} from "../src/core/v2/proof-report.ts";
import { escapeMdCell } from "../src/core/v2/proof-report-markdown.ts";
import { loadProofDataset } from "../scripts/lib/proof-dataset.ts";
import { ROOT } from "./helpers.ts";

const FORBIDDEN_WORDS = /\b(quota|rate[- ]limit|utilization|exhaustion|exhausted|reset)\b/i;

function makeMeta(overrides: Partial<V2MetaJSON> = {}): V2MetaJSON {
  return {
    contract_version: 2,
    dataset_version: "test000000000001",
    generated_at: "2026-12-08T12:00:00.000Z",
    counts: {
      providers: 2,
      entries: 2,
      models: 2,
      added_providers: 0,
      added_entries: 0,
      corrected_entries: 0,
      evaluated_entries: 0,
      cache_evaluations: 0,
      limit_evaluations: 0,
    },
    cache_ages_s: [300, 1800, 3600],
    stale_after_days: 90,
    upstream: {
      source: "https://models.dev/api.json",
      schema: "2",
      fetched_at: "2026-12-08T00:00:00.000Z",
      checked_at: "2026-12-08T00:00:00.000Z",
      etag: null,
      commit: null,
      commit_date: null,
      sha256: "0".repeat(64),
      providers: 1,
      models: 1,
    },
    measurements: null,
    counting_rules: null,
    sync: { last_attempt_at: null, last_attempt_ok: null, last_error: null },
    exclusions: [],
    issues: [],
    license: {
      data: "MIT",
      upstream: "models.dev",
      notice: "notice",
      pi: "Pi",
      pi_notice: "pi notice",
    },
    pi: {
      source: "https://pi.dev/api/models",
      snapshot: null,
      sync: { last_attempt_at: null, last_attempt_ok: null, last_error: null },
      counts: { entries_with_block: 0, left_out_models: 0, unmatched_models: 0 },
    },
    listings: {
      count: 0,
      models: 0,
      by_basis: { listed: 0, "providers.dev": 0, "models.dev": 0, "pi.dev": 0 },
      source: "https://example.com/listed.json",
      fetched_at: null,
      checked_at: null,
      listed_at: null,
      sync: { last_attempt_at: null, last_attempt_ok: null, last_error: null },
    },
    provider_docs: [],
    directory: { providers: ["acme"], pi_routes: [] },
    ...overrides,
  };
}

function makeEntry(
  provider: string,
  model: string,
  overrides: Partial<EntryJSON> = {},
  evidence: Partial<V2EvidenceJSON> = {},
  evaluations: Partial<V2EvaluationsJSON> = {},
): ExpandedV2Entry {
  const entry: EntryJSON = {
    provider,
    model,
    name: model,
    canonical_id: `${provider}/${model}`,
    type: "chat",
    release_date: "2026-10-01",
    access: "api",
    family: null,
    limits: { context: 200000, input_cap: null, input_window: 200000, max_output: 64000 },
    limit_notes: {
      input_window: { source: "models.dev", date: "2026-12-08", at_least: false, reason: null },
      max_output: { source: "models.dev", date: "2026-12-08", at_least: false, reason: null },
    },
    modalities: { input: ["text"], output: ["text"] },
    recommended_api: "messages",
    apis: {},
    controls: {
      "cache.retention": { support: "unknown", default: [], options: null },
      service_tier: { support: "unknown", default: [], options: null },
    },
    pricing: {
      rates: {
        text: [{ when: {}, value: { input: 2, output: 10, cache_read: 0.2, cache_write: {} } }],
        other: [],
        withheld: [],
      },
      billing: [{ when: {}, value: "per_use" }],
      reference: null,
      stamp: { source: "models.dev", date: "2026-12-08" },
      conditions: [],
    },
    cache: {
      support: "unknown",
      short_profile: null,
      long_profile: null,
      profiles: {},
      regimes: [],
    },
    source_conflicts: [],
    client_drift: [],
    description: null,
    status: null,
    origin: "upstream",
    verified: null,
    changed: { "models.dev": "2026-12-08", "providers.dev": null, "pi.dev": null },
    evaluation_count: 0,
    ...overrides,
  };
  return {
    entry,
    evidence: {
      sources: [],
      changes: [],
      statements: [],
      raw_prices: [],
      pi_values: [],
      ...evidence,
    },
    evaluations: {
      cache: [],
      limits: [],
      cache_selections: [],
      cache_proofs: [],
      ...evaluations,
    },
  };
}

function makeCacheRun(
  id: string,
  overrides: Partial<V2EvaluationsJSON["cache"][number]> = {},
): V2EvaluationsJSON["cache"][number] {
  return {
    id,
    route: "acme-api",
    route_label: "Acme API",
    client: "pi",
    client_label: "Pi, straight to the provider",
    client_kind: "direct",
    date: "2026-12-06",
    request_settings: {},
    retention_profile: "short",
    parameter: null,
    value: null,
    asked_by: null,
    results: [
      { kind: "control", age_s: 0, hits: 1, checks: 1, hit_rate_pct: 100 },
      { kind: "timed", age_s: 300, hits: 4, checks: 4, hit_rate_pct: 100 },
    ],
    late_excluded: null,
    note: null,
    source: `https://github.com/example/groundtruth/blob/main/results/${id}.jsonl`,
    tools: {
      probe: null,
      client: null,
      pi: "1.6.0",
      pi_extension: null,
      pi_provimux: null,
      provimux: null,
      cliproxyapi: null,
      transport: null,
      cache_warming: "off",
    },
    counts: true,
    lifetime_s: 300,
    first_miss_s: 600,
    tested_from_s: 300,
    why_not: null,
    thin_ages_s: [],
    unchecked_documented_age_s: null,
    unchecked_between_s: null,
    setting_id: "0123456789ab",
    stands: true,
    added_by_proxy: {},
    prompt_tokens: 24000,
    proof: { met: true, reasons: [] },
    replaced_by: null,
    ...overrides,
  };
}

function assertSummaryInvariants(report: ProofReport): void {
  const { summary } = report;
  const allRows = report.groups.flatMap((g) => g.rows);
  expect(summary.total_rows).toBe(allRows.length);
  expect(summary.total_cells).toBe(summary.total_rows * PROOF_QUANTITIES.length);

  const sumCounts = (counts: Record<string, number>) => Object.values(counts).reduce((a, b) => a + b, 0);
  expect(sumCounts(summary.cells_by_status)).toBe(summary.total_cells);
  expect(sumCounts(summary.rows_by_status)).toBe(summary.total_rows);
  for (const q of PROOF_QUANTITIES) {
    expect(sumCounts(summary.by_quantity[q])).toBe(summary.total_rows);
  }
  for (const s of CELL_STATUSES) {
    const acrossQuantities = PROOF_QUANTITIES.reduce((acc, q) => acc + summary.by_quantity[q][s], 0);
    expect(acrossQuantities, `quantity sum for ${s}`).toBe(summary.cells_by_status[s]);
    const acrossGroups = summary.by_group.reduce((acc, g) => acc + g.cells_by_status[s], 0);
    expect(acrossGroups, `group cell sum for ${s}`).toBe(summary.cells_by_status[s]);
    const rowAcrossGroups = summary.by_group.reduce((acc, g) => acc + g.rows_by_status[s], 0);
    expect(rowAcrossGroups, `group row sum for ${s}`).toBe(summary.rows_by_status[s]);
  }
  expect(summary.by_group.reduce((acc, g) => acc + g.rows, 0)).toBe(summary.total_rows);
  expect(summary.provider_docs_pages.total).toBe(
    summary.provider_docs_pages.confirmed +
      summary.provider_docs_pages.unchecked +
      summary.provider_docs_pages.unreadable +
      summary.provider_docs_pages.differs,
  );
}

describe("PDS-03c generic URL normalization and provider-docs matching", () => {
  const sets: ProviderDocsSetSnapshot[] = [
    {
      id: "acme-docs",
      name: "Acme's documentation",
      providers: ["acme"],
      pages: [
        { url: "https://docs.acme.example/pricing", read: "2026-12-01", confirmed: "2026-12-07", status: "confirmed" },
        { url: "https://docs.acme.example/models?tier=pro", read: "2026-12-02", confirmed: null, status: "unchecked" },
        { url: "https://docs.acme.example/models?tier=std", read: "2026-12-03", confirmed: "2026-12-06", status: "unreadable" },
      ],
    },
  ];

  it("matches exact URLs, hash fragments, trailing slashes, host casing, default port, and query params", () => {
    expect(normalizeDocsUrl("HTTPS://Docs.Acme.Example:443/pricing/#text")).toBe("https://docs.acme.example/pricing");
    expect(matchProviderDocsPage("https://docs.acme.example/pricing", sets)).toEqual({
      set_id: "acme-docs",
      set_name: "Acme's documentation",
      url: "https://docs.acme.example/pricing",
      read: "2026-12-01",
      confirmed: "2026-12-07",
      page_status: "confirmed",
    });
    expect(matchProviderDocsPage("HTTPS://DOCS.ACME.EXAMPLE/pricing/#tokens", sets)?.set_id).toBe("acme-docs");
    // Pass 3 (path-only fallback) requires matching provider ownership AND a unique path candidate.
    expect(matchProviderDocsPage("https://docs.acme.example/pricing?utm_source=ref#top", sets, "acme")?.page_status).toBe("confirmed");
    expect(matchProviderDocsPage("https://docs.acme.example/pricing?utm_source=ref#top", sets)).toBeNull();
    expect(matchProviderDocsPage("https://docs.acme.example/pricing?utm_source=ref#top", sets, "other")).toBeNull();
    // Ambiguous multi-query collision on /models (?tier=pro vs ?tier=std) must be refused in Pass 3.
    expect(matchProviderDocsPage("https://docs.acme.example/models?tier=other", sets, "acme")).toBeNull();
    // Query-exact pass beats path-only fallback when multiple pages share a pathname.
    expect(matchProviderDocsPage("https://docs.acme.example/models?tier=std#limits", sets)?.page_status).toBe("unreadable");
    expect(matchProviderDocsPage("https://docs.acme.example/models?tier=pro", sets)?.page_status).toBe("unchecked");
    expect(matchProviderDocsPage("https://other.example/pricing", sets, "acme")).toBeNull();
    expect(matchProviderDocsPage(null, sets, "acme")).toBeNull();
  });

  it("maps confirmed, unchecked, unreadable, differs, and withdrawn fallback without provider branching", () => {
    const meta = makeMeta({
      provider_docs: [
        {
          id: "zephyr-docs",
          name: "Zephyr's documentation",
          providers: ["zephyr"],
          pages: [
            { url: "https://zephyr.example/confirmed", read: "2026-12-01", confirmed: "2026-12-07", status: "confirmed" },
            { url: "https://zephyr.example/unchecked", read: "2026-12-02", confirmed: null, status: "unchecked" },
            { url: "https://zephyr.example/unreadable", read: "2026-12-03", confirmed: "2026-12-05", status: "unreadable" },
            { url: "https://zephyr.example/differs", read: "2026-12-04", confirmed: "2026-12-05", status: "differs" },
          ],
        },
      ],
    });

    const docsPrice = (model: string, url: string, date: string) =>
      makeEntry(
        "zephyr",
        model,
        {
          pricing: {
            rates: { text: [{ when: {}, value: { input: 3, output: 15, cache_read: null, cache_write: {} } }], other: [], withheld: [] },
            billing: [{ when: {}, value: "per_use" }],
            reference: null,
            stamp: { source: "provider-docs", date },
            conditions: [],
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
                input: 3,
                output: 15,
                cache_read: null,
                cache_write: null,
                cache_write_lifetimes: [],
                tiers: [],
                date,
                evidence_url: url,
              },
            },
          ],
        },
      );

    // Withdrawn provider-docs (after check detected `differs`): entry falls back to models.dev.
    const withdrawn = makeEntry(
      "zephyr",
      "m-withdrawn",
      {},
      {
        statements: [
          {
            quantity: "price",
            when: {},
            statement: {
              source: "models.dev",
              withheld: false,
              input: 2,
              output: 10,
              cache_read: 0.2,
              cache_write: null,
              cache_write_lifetimes: [],
              tiers: [],
              date: "2026-12-08",
              evidence_url: null,
            },
          },
        ],
      },
    );

    const scope: ProofScope = ProofScopeSchema.parse({
      groups: [
        {
          id: "zephyr",
          title: "Zephyr",
          entries: [
            { ref: "zephyr/m-confirmed" },
            { ref: "zephyr/m-unchecked" },
            { ref: "zephyr/m-unreadable" },
            { ref: "zephyr/m-differs" },
            { ref: "zephyr/m-withdrawn" },
          ],
        },
      ],
    });

    const report = buildProofReport(
      {
        meta,
        entries: [
          docsPrice("m-confirmed", "https://zephyr.example/confirmed#table", "2026-12-07"),
          docsPrice("m-unchecked", "https://zephyr.example/unchecked", "2026-12-02"),
          docsPrice("m-unreadable", "https://zephyr.example/unreadable?lang=en", "2026-12-03"),
          docsPrice("m-differs", "https://zephyr.example/differs", "2026-12-04"),
          withdrawn,
        ],
      },
      scope,
    );

    const byModel = new Map(report.groups[0]!.rows.map((r) => [r.model, r.cells.price]));
    expect(byModel.get("m-confirmed")?.status).toBe("proved");
    expect(byModel.get("m-confirmed")?.provider_docs_page).toMatchObject({
      set_id: "zephyr-docs",
      set_name: "Zephyr's documentation",
      read: "2026-12-01",
      confirmed: "2026-12-07",
      page_status: "confirmed",
    });
    expect(byModel.get("m-unchecked")?.status).toBe("documented_unchecked");
    expect(byModel.get("m-unchecked")?.evidence_url).toBe("https://zephyr.example/unchecked");
    expect(byModel.get("m-unchecked")?.provider_docs_page?.read).toBe("2026-12-02");
    expect(byModel.get("m-unreadable")?.status).toBe("documented_unchecked");
    expect(byModel.get("m-unreadable")?.provider_docs_page?.page_status).toBe("unreadable");
    expect(byModel.get("m-differs")?.status).toBe("disagrees");
    expect(byModel.get("m-differs")?.disagreement_note).toContain("differs");
    expect(byModel.get("m-withdrawn")?.status).toBe("secondary");
    expect(byModel.get("m-withdrawn")?.source).toBe("models.dev");
    expect(byModel.get("m-withdrawn")?.provider_docs_page).toBeNull();
    assertSummaryInvariants(report);
  });
});

describe("subscription price_from, cache_proofs, pending notes, disagreements, and recent detection", () => {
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

    const readings: ReadingJSON[] = [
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

describe("Devin live price check verification", () => {
  const meta = makeMeta({ generated_at: "2026-12-09T08:00:00.000Z", stale_after_days: 90 });
  const makeDevinEntry = (
    model: string,
    rates: { input: number; output: number; cache_read: number | null; cache_write?: number | null },
    longContext?: { threshold: number; input: number; output: number; cache_read: number | null; cache_write?: number | null },
    conditions: string[] = [],
  ): ExpandedV2Entry =>
    makeEntry(
      "devin",
      model,
      {
        access: "subscription",
        limits: { context: 200000, input_cap: null, input_window: 200000, max_output: 64000 },
        limit_notes: {
          input_window: { source: "providers.dev", date: "2026-11-29", at_least: false, reason: null },
          max_output: { source: "providers.dev", date: "2026-11-29", at_least: false, reason: null },
        },
        pricing: {
          rates: {
            text: [
              ...(longContext
                ? [
                    {
                      when: { service_tier: "standard", context_tokens_gt: longContext.threshold },
                      value: {
                        input: longContext.input,
                        output: longContext.output,
                        cache_read: longContext.cache_read,
                        cache_write: longContext.cache_write != null ? { "*": longContext.cache_write } : {},
                      },
                    },
                  ]
                : []),
              {
                when: { service_tier: "standard" },
                value: {
                  input: rates.input,
                  output: rates.output,
                  cache_read: rates.cache_read,
                  cache_write: rates.cache_write != null ? { "*": rates.cache_write } : {},
                },
              },
            ],
            other: [],
            withheld: [],
          },
          billing: [{ when: {}, value: "per_use" }],
          reference: null,
          stamp: { source: "providers.dev", date: "2026-11-29" },
          conditions,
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
              input: rates.input,
              output: rates.output,
              cache_read: rates.cache_read,
              cache_write: rates.cache_write ?? null,
              cache_write_lifetimes: [],
              tiers: [],
              date: "2026-11-29",
              evidence_url: DEVIN_PAGE_URL,
            },
          },
          {
            quantity: "input_window",
            when: {},
            statement: { source: "providers.dev", value: 200000, scope: "window", at_least: false, below: null, withheld: false, date: "2026-11-29", evidence_url: DEVIN_PAGE_URL, client: null, client_label: null, client_kind: null, evaluation_id: null },
          },
          {
            quantity: "max_output",
            when: {},
            statement: { source: "providers.dev", value: 64000, scope: null, at_least: false, below: null, withheld: false, date: "2026-11-29", evidence_url: DEVIN_PAGE_URL, client: null, client_label: null, client_kind: null, evaluation_id: null },
          },
        ],
      },
    );

  const scope = ProofScopeSchema.parse({
    groups: [
      {
        id: "devin",
        title: "Devin",
        entries: [{ ref: "devin/swe-2-1" }, { ref: "devin/kimi-k2-7" }, { ref: "devin/gpt-6-1-terra" }],
      },
    ],
  });

  const baseEntries = (): ExpandedV2Entry[] => [
    makeDevinEntry("swe-2-1", { input: 2, output: 10, cache_read: 0.2 }),
    makeDevinEntry("kimi-k2-7", { input: 0.95, output: 4, cache_read: 0.19 }),
    makeDevinEntry(
      "gpt-6-1-terra",
      { input: 1, output: 5, cache_read: 0.05, cache_write: 1.25 },
      { threshold: 272000, input: 2, output: 7.5, cache_read: 0.1, cache_write: 2.5 },
    ),
  ];

  const matchingSnapshot = (checkedAt = "2026-12-09"): DevinPageCheckSnapshot => ({
    schema: 1,
    status: "matches",
    checked_at: checkedAt,
    source_url: DEVIN_PAGE_URL,
    as_of: "2026-11-09",
    checked: 3,
    matched_ids: ["gpt-6-1-terra", "kimi-k2-7", "swe-2-1"],
    matched_prices: {
      "gpt-6-1-terra": {
        input: 1,
        output: 5,
        cache_read: 0.05,
        cache_write: 1.25,
        long_context: { threshold: 272000, input: 2, output: 7.5, cache_read: 0.1, cache_write: 2.5 },
      },
      "kimi-k2-7": { input: 0.95, output: 4, cache_read: 0.19, cache_write: null, long_context: null },
      "swe-2-1": { input: 2, output: 10, cache_read: 0.2, cache_write: null, long_context: null },
    },
    differences: [],
  });

  it("marks Devin prices proved (confirmed <date>) on a fresh matching snapshot while leaving swe-2-1 windows explained", () => {
    const report = buildProofReport({ meta, entries: baseEntries(), devin_check: matchingSnapshot("2026-12-09") }, scope);
    const byRef = new Map(report.groups[0]!.rows.map((row) => [row.ref, row]));
    const swe = byRef.get("devin/swe-2-1")!;
    expect(swe.cells.price.status).toBe("proved");
    expect(swe.cells.price.summary).toContain("confirmed 2026-12-09");
    expect(swe.cells.price.evidence_url).toBe(DEVIN_PAGE_URL);
    expect(swe.cells.price.provider_docs_page).toEqual({
      set_id: "devin-page-check",
      set_name: "Devin models page",
      url: DEVIN_PAGE_URL,
      read: "2026-11-29",
      confirmed: "2026-12-09",
      page_status: "confirmed",
    });
    expect(swe.cells.input_window.status).toBe("explained");
    expect(swe.cells.max_output.status).toBe("explained");
    expect(byRef.get("devin/gpt-6-1-terra")!.cells.price.status).toBe("proved");
    expect(report.devin_check).toMatchObject({ status: "confirmed", checked_at: "2026-12-09", checked: 3, matched: 3, fresh: true, stale: false });
    const md = renderProofReportMarkdown(report);
    expect(md).toContain(`confirmed 2026-12-09`);
    expect(md).toContain(`[${DEVIN_PAGE_URL}](${DEVIN_PAGE_URL})`);
  });

  it("marks only the differing Devin entry as disagrees while unchanged matched entries stay proved", () => {
    const diffSnapshot: DevinPageCheckSnapshot = {
      schema: 1,
      status: "differs",
      checked_at: "2026-12-09",
      source_url: DEVIN_PAGE_URL,
      as_of: "2026-11-09",
      checked: 3,
      matched_ids: ["gpt-6-1-terra", "swe-2-1"],
      matched_prices: {
        "gpt-6-1-terra": matchingSnapshot().matched_prices["gpt-6-1-terra"]!,
        "swe-2-1": matchingSnapshot().matched_prices["swe-2-1"]!,
      },
      differences: [{ entry_id: "kimi-k2-7", message: "Kimi K2.7 input: page $1.05, providers.dev $0.95" }],
    };
    const report = buildProofReport({ meta, entries: baseEntries(), devin_check: diffSnapshot }, scope);
    const byRef = new Map(report.groups[0]!.rows.map((row) => [row.ref, row]));
    const kimi = byRef.get("devin/kimi-k2-7")!.cells.price;
    expect(kimi.status).toBe("disagrees");
    expect(kimi.summary).toContain("2026-12-09");
    expect(kimi.summary).toContain("Kimi K2.7 input: page $1.05, providers.dev $0.95");
    expect(kimi.disagreement_note).toContain("Kimi K2.7 input: page $1.05, providers.dev $0.95");
    expect(kimi.provider_docs_page?.page_status).toBe("differs");
    expect(byRef.get("devin/swe-2-1")!.cells.price.status).toBe("proved");
    expect(byRef.get("devin/gpt-6-1-terra")!.cells.price.status).toBe("proved");
  });

  it("drops an entry back to explained when an authored standard or long-context price changes after the snapshot", () => {
    const editedEntries = [
      makeDevinEntry("swe-2-1", { input: 2.5, output: 10, cache_read: 0.2 }),
      makeDevinEntry("kimi-k2-7", { input: 0.95, output: 4, cache_read: 0.19 }),
      makeDevinEntry(
        "gpt-6-1-terra",
        { input: 1, output: 5, cache_read: 0.05, cache_write: 1.25 },
        { threshold: 272000, input: 3, output: 7.5, cache_read: 0.1, cache_write: 2.5 },
      ),
    ];
    const report = buildProofReport({ meta, entries: editedEntries, devin_check: matchingSnapshot("2026-12-09") }, scope);
    const byRef = new Map(report.groups[0]!.rows.map((row) => [row.ref, row]));
    expect(byRef.get("devin/swe-2-1")!.cells.price.status).toBe("explained");
    expect(byRef.get("devin/swe-2-1")!.cells.price.provider_docs_page).toBeNull();
    expect(byRef.get("devin/gpt-6-1-terra")!.cells.price.status).toBe("explained");
    expect(byRef.get("devin/gpt-6-1-terra")!.cells.price.provider_docs_page).toBeNull();
    expect(byRef.get("devin/kimi-k2-7")!.cells.price.status).toBe("proved");
  });

  it("drops a Devin entry back to explained when pricing.conditions is non-empty despite matching numeric rates", () => {
    const entries = [
      makeDevinEntry("swe-2-1", { input: 2, output: 10, cache_read: 0.2 }, undefined, ["Free on paid Desktop and CLI plans; list rate applies elsewhere."]),
      makeDevinEntry("kimi-k2-7", { input: 0.95, output: 4, cache_read: 0.19 }),
      makeDevinEntry(
        "gpt-6-1-terra",
        { input: 1, output: 5, cache_read: 0.05, cache_write: 1.25 },
        { threshold: 272000, input: 2, output: 7.5, cache_read: 0.1, cache_write: 2.5 },
      ),
    ];
    const report = buildProofReport({ meta, entries, devin_check: matchingSnapshot("2026-12-09") }, scope);
    const byRef = new Map(report.groups[0]!.rows.map((row) => [row.ref, row]));
    expect(byRef.get("devin/swe-2-1")!.cells.price.status).toBe("explained");
    expect(byRef.get("devin/swe-2-1")!.cells.price.provider_docs_page).toBeNull();
    expect(byRef.get("devin/kimi-k2-7")!.cells.price.status).toBe("proved");
  });

  it("enforces freshness against meta.generated_at (<= 90d fresh, > 90d stale, > 1d future rejected)", () => {
    const exact90 = buildProofReport({ meta, entries: baseEntries(), devin_check: matchingSnapshot("2026-09-10") }, scope);
    expect(exact90.groups[0]!.rows[0]!.cells.price.status).toBe("proved");

    const stale91 = buildProofReport({ meta, entries: baseEntries(), devin_check: matchingSnapshot("2026-09-09") }, scope);
    expect(stale91.groups[0]!.rows[0]!.cells.price.status).toBe("explained");
    expect(stale91.groups[0]!.rows[0]!.cells.price.summary).toContain("stale");
    expect(stale91.devin_check).toMatchObject({ fresh: false, stale: true });

    const ahead1 = buildProofReport({ meta, entries: baseEntries(), devin_check: matchingSnapshot("2026-12-10") }, scope);
    expect(ahead1.groups[0]!.rows[0]!.cells.price.status).toBe("proved");

    const ahead2 = buildProofReport({ meta, entries: baseEntries(), devin_check: matchingSnapshot("2026-12-11") }, scope);
    expect(ahead2.groups[0]!.rows[0]!.cells.price.status).toBe("explained");
    expect(ahead2.groups[0]!.rows[0]!.cells.price.summary).toContain("ahead");
  });

  it("falls back to explained when the snapshot is missing, unreadable, omits an entry, or targets another URL", () => {
    const missing = buildProofReport({ meta, entries: baseEntries() }, scope);
    expect(missing.groups[0]!.rows[0]!.cells.price.status).toBe("explained");
    expect(missing.devin_check).toBeNull();

    const unreadable: DevinPageCheckSnapshot = {
      schema: 1,
      status: "unreadable",
      checked_at: "2026-12-09",
      source_url: DEVIN_PAGE_URL,
      as_of: null,
      checked: 0,
      matched_ids: [],
      matched_prices: {},
      differences: [],
    };
    const unreadableReport = buildProofReport({ meta, entries: baseEntries(), devin_check: unreadable }, scope);
    expect(unreadableReport.groups[0]!.rows[0]!.cells.price.status).toBe("explained");
    expect(unreadableReport.groups[0]!.rows[0]!.cells.price.summary).toContain("unreadable");

    const wrongUrl = buildProofReport(
      { meta, entries: baseEntries(), devin_check: { ...matchingSnapshot(), source_url: "https://example.com/models" } },
      scope,
    );
    expect(wrongUrl.groups[0]!.rows[0]!.cells.price.status).toBe("explained");
    expect(wrongUrl.devin_check).toBeNull();

    const partial: DevinPageCheckSnapshot = {
      ...matchingSnapshot(),
      matched_ids: ["kimi-k2-7"],
      matched_prices: { "kimi-k2-7": matchingSnapshot().matched_prices["kimi-k2-7"]! },
    };
    const partialReport = buildProofReport({ meta, entries: baseEntries(), devin_check: partial }, scope);
    const byRef = new Map(partialReport.groups[0]!.rows.map((row) => [row.ref, row]));
    expect(byRef.get("devin/kimi-k2-7")!.cells.price.status).toBe("proved");
    expect(byRef.get("devin/swe-2-1")!.cells.price.status).toBe("explained");
  });
});

describe("worker isolation", () => {
  it("never imports proof-report modules from worker/ or Worker v2 entrypoints", () => {
    const workerFiles = [
      ...readdirSync(join(ROOT, "worker"))
        .filter((f) => f.endsWith(".ts"))
        .map((f) => join(ROOT, "worker", f)),
      join(ROOT, "src/core/v2/api.ts"),
      join(ROOT, "src/core/v2/routes.ts"),
      join(ROOT, "src/core/v2/worker-index.ts"),
    ];
    for (const file of workerFiles) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(/proof-(report|scope|dataset)/);
    }
  });
});

describe("integration against locally built data/published/v2 dataset", () => {
  const v2Dir = join(ROOT, "data/published/v2");
  const scopeProviders = [
    ...DEFAULT_PROOF_SCOPE.groups.flatMap((g) => [
      ...g.entries.map((e) => e.ref.slice(0, e.ref.indexOf("/"))),
      ...g.active_providers.map((s) => s.provider),
    ]),
    ...(DEFAULT_PROOF_SCOPE.recent_releases?.providers ?? []),
  ];
  const dataset = loadProofDataset(v2Dir, { providers: scopeProviders });
  const report = buildProofReport(dataset, DEFAULT_PROOF_SCOPE);
  const allRows = report.groups.flatMap((g) => g.rows);
  const byRef = new Map(allRows.map((r) => [r.ref, r]));

  it("resolves every pinned scope ID with zero broken references and exact summary counts", () => {
    expect(report.missing_scope_refs).toEqual([]);
    expect(report.summary.missing_scope_rows).toBe(0);
    expect(report.summary.total_rows).toBeGreaterThanOrEqual(60);
    expect(allRows.every((r) => r.present || r.intentionally_unlisted)).toBe(true);
    assertSummaryInvariants(report);
    expect(report.postponed.some((p) => p.id === "google" && p.providers.includes("google") && p.providers.includes("antigravity"))).toBe(true);
    expect(report.groups.find((g) => g.id === "meta")?.route_notes.some((n) => n.route === "meta" && /No Meta API key/i.test(n.note))).toBe(true);
    expect(report.client_consistency.status).toBe("not_run_at_build");
    expect(report.client_consistency.command).toBe("npm run check:clients");
  });

  it("links Anthropic API cells to confirmed anthropic-docs pages with read and confirmed dates", () => {
    for (const model of ["claude-opus-5-5", "claude-fable-5-2", "claude-sonnet-5-5", "claude-haiku-5-5"]) {
      const row = byRef.get(`anthropic/${model}`)!;
      expect(row, model).toBeDefined();
      for (const q of ["price", "input_window", "max_output"] as const) {
        const cell = row.cells[q];
        expect(cell.status, `${model}.${q}`).toBe("proved");
        expect(cell.source, `${model}.${q}`).toBe("provider-docs");
        expect(cell.evidence_url, `${model}.${q}`).toMatch(/^https:\/\/platform\.claude\.com\/docs\//);
        expect(cell.date, `${model}.${q}`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(cell.provider_docs_page, `${model}.${q}`).toMatchObject({
          set_id: "anthropic-docs",
          page_status: "confirmed",
        });
      }
      expect(row.cells.input_window.scope).toBe("window");
      expect(row.cells.cache_short.documented_evidence?.provider_docs_page?.set_id).toBe("anthropic-docs");
      expect(row.cells.cache_long.documented_evidence?.provider_docs_page?.set_id).toBe("anthropic-docs");
    }
  });

  it("links Claude subscription reference prices to anthropic/* with anthropic-docs confirmation", () => {
    for (const model of ["claude-opus-5-5", "claude-fable-5-2", "claude-sonnet-5-5", "claude-haiku-5-5"]) {
      const row = byRef.get(`claude-subscription/${model}`)!;
      expect(row, model).toBeDefined();
      expect(row.cells.price.status).toBe("proved");
      expect(row.cells.price.basis).toBe("reference");
      expect(row.cells.price.price_from).toBe(`anthropic/${model}`);
      expect(row.cells.price.provider_docs_page).toMatchObject({
        set_id: "anthropic-docs",
        page_status: "confirmed",
      });
      expect(row.cells.cache_short.status).toBe("proved");
      expect(row.cells.cache_long.status).toBe("proved");
    }
  });

  it("links non-overridden OpenAI API cells to confirmed openai-docs pages and supersedes pending note on met cache_short", () => {
    for (const model of ["gpt-6.2-sol", "gpt-6.2-astra"]) {
      const row = byRef.get(`openai/${model}`)!;
      expect(row, model).toBeDefined();
      expect(row.cells.price.status).toBe("proved");
      expect(row.cells.price.provider_docs_page).toMatchObject({
        set_id: "openai-docs",
        page_status: "confirmed",
      });
      expect(row.cells.max_output.status).toBe("proved");
      expect(row.cells.max_output.provider_docs_page).toMatchObject({
        set_id: "openai-docs",
        page_status: "confirmed",
      });
      expect(row.cells.input_window.status).toBe("explained");
      expect(row.cells.input_window.scope).toBe("accepted_input");
      expect(row.cells.input_window.summary).toContain("Measured by probe; formal limit proof criteria are separate (see Methodology).");
      expect(row.cells.input_window.documented_evidence?.provider_docs_page).toMatchObject({
        set_id: "openai-docs",
        page_status: "confirmed",
      });
      expect(row.cells.cache_short.status).toBe("proved");
      expect(row.cells.cache_short.pending_note).toBeNull();
    }
    // Healthcare recent rows stay `secondary` with no pending_note attached.
    for (const model of ["gpt-6-astra-healthcare", "gpt-6.1-sol-healthcare", "gpt-6.2-astra-healthcare", "gpt-6.2-sol-healthcare"]) {
      const row = byRef.get(`openai/${model}`);
      if (!row) continue;
      expect(row.cells.cache_short.status, `${model}.cache_short`).toBe("secondary");
      expect(row.cells.cache_short.pending_note, `${model}.cache_short`).toBeNull();
      expect(row.cells.cache_long.status, `${model}.cache_long`).toBe("secondary");
      expect(row.cells.cache_long.pending_note, `${model}.cache_long`).toBeNull();
    }
    // Devin `providers.dev` prices follow the stored live-check snapshot; non-price cells (e.g. swe-2-1 windows) stay `explained`.
    const devinPrices = allRows.filter((r) => r.provider === "devin" && r.cells.price.source === "providers.dev");
    expect(devinPrices).toHaveLength(38);
    if (report.devin_check?.fresh && report.devin_check.status === "confirmed" && dataset.devin_check) {
      for (const row of devinPrices) {
        expect(row.cells.price.status, row.ref).toBe("proved");
        expect(row.cells.price.provider_docs_page).toMatchObject({
          set_id: "devin-page-check",
          confirmed: dataset.devin_check.checked_at,
          page_status: "confirmed",
        });
      }
    } else if (!report.devin_check || !report.devin_check.fresh || report.devin_check.status === "unreadable") {
      for (const row of devinPrices) {
        expect(row.cells.price.status, row.ref).toBe("explained");
      }
    }
    // Devin non-price limit cells are never promoted by the Devin price check.
    for (const row of devinPrices) {
      expect(row.cells.input_window.status, `${row.ref}.input_window`).not.toBe("proved");
      expect(row.cells.max_output.status, `${row.ref}.max_output`).not.toBe("proved");
    }
    expect(byRef.get("devin/swe-2-1")?.cells.max_output.status).toBe("explained");
    expect(byRef.get("devin/muse-wonder-1-0")?.cells.price.status).toBe("secondary");
    // `none_documented` long-cache rows stay `explained` (never `not_applicable`).
    const noneDoc = allRows.filter((r) => r.cells.cache_long.long_option_state === "none_documented");
    expect(noneDoc).toHaveLength(40);
    for (const row of noneDoc) {
      expect(row.cells.cache_long.status, row.ref).toBe("explained");
      expect(row.cells.cache_long.display_value, row.ref).toBe("None documented");
    }
  });

  it("renders valid, deterministic GFM markdown with zero forbidden quota/rate-limit wording", () => {
    const md1 = renderProofReportMarkdown(report);
    const md2 = renderProofReportMarkdown(report);
    expect(md1).toBe(md2);
    expect(md1).not.toMatch(FORBIDDEN_WORDS);
    expect(md1).not.toMatch(/\bcredits\b/i);
    expect(md1).not.toContain(report.generated_at);
    expect(md1).toContain(`dataset_version: "${report.dataset_version}"`);
    expect(md1).toContain("## Postponed routes");
    expect(md1).toContain("## Provider documentation page checks");
    expect(md1).toContain("npm run check:clients");

    // Every GFM table row must have consistent unescaped pipe count with its header row.
    const lines = md1.split("\n");
    const countCols = (line: string) => line.replace(/\\\|/g, "").split("|").length - 2;
    let expectedCols: number | null = null;
    for (const line of lines) {
      if (line.startsWith("| ") || line.startsWith("|---") || line.startsWith("| ---")) {
        const cols = countCols(line);
        if (expectedCols === null) expectedCols = cols;
        else expect(cols, line.slice(0, 80)).toBe(expectedCols);
      } else {
        expectedCols = null;
      }
    }
  });

  it("runs scripts/proof-report.ts offline and writes --json and --md outputs with exit 0", () => {
    const dir = mkdtempSync(join(tmpdir(), "proof-report-cli-"));
    try {
      const jsonPath = join(dir, "out.json");
      const mdPath = join(dir, "out.md");
      const stdout = execFileSync(
        process.execPath,
        [join(ROOT, "scripts/proof-report.ts"), "--published", v2Dir, "--json", jsonPath, "--md", mdPath],
        { encoding: "utf8" },
      );
      expect(stdout).toContain(`Dataset: ${report.dataset_version}`);
      expect(stdout).toContain("Counts by quantity:");
      const writtenJson = JSON.parse(readFileSync(jsonPath, "utf8")) as ProofReport;
      expect(writtenJson.dataset_version).toBe(report.dataset_version);
      expect(writtenJson.summary.total_rows).toBe(report.summary.total_rows);
      expect(readFileSync(mdPath, "utf8")).toBe(renderProofReportMarkdown(report));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
