import { describe, expect, it } from "vitest";
import type { DevinPageCheckSnapshot } from "../src/core/devin-check.ts";
import { DEVIN_PAGE_URL } from "../src/core/devin-page.ts";
import { buildProofReport, ProofScopeSchema, renderProofReportMarkdown, type ExpandedEntry } from "../src/core/v3/proof-report.ts";
import { makeEntry, makeMeta } from "./proof-report-fixtures.ts";

describe("Devin live price check verification", () => {
  const meta = makeMeta({ generated_at: "2026-12-09T08:00:00.000Z", stale_after_days: 90 });
  const makeDevinEntry = (
    model: string,
    rates: { input: number; output: number; cache_read: number | null; cache_write?: number | null },
    longContext?: { threshold: number; input: number; output: number; cache_read: number | null; cache_write?: number | null },
    conditions: string[] = [],
  ): ExpandedEntry =>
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

  const baseEntries = (): ExpandedEntry[] => [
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

