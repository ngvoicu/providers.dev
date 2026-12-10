import { expect } from "vitest";
import type { EntryJSON } from "../src/core/v2/contract.ts";
import { CELL_STATUSES, PROOF_QUANTITIES, type ExpandedV2Entry, type ProofReport, type V2EvaluationsJSON, type V2EvidenceJSON, type V2MetaJSON } from "../src/core/v2/proof-report.ts";


export const FORBIDDEN_WORDS = /\b(quota|rate[- ]limit|utilization|exhaustion|exhausted|reset)\b/i;

export function makeMeta(overrides: Partial<V2MetaJSON> = {}): V2MetaJSON {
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

export function makeEntry(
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

export function makeCacheRun(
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

export function assertSummaryInvariants(report: ProofReport): void {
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

