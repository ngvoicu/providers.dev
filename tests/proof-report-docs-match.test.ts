import { describe, expect, it } from "vitest";
import { buildProofReport, matchProviderDocsPage, normalizeDocsUrl, ProofScopeSchema, type ProofScope, type ProviderDocsSetSnapshot } from "../src/core/v3/proof-report.ts";
import { assertSummaryInvariants, makeEntry, makeMeta } from "./proof-report-fixtures.ts";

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

