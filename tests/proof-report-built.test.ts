import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ext, type PublishedModel } from "../src/core/schema.ts";
import { buildProofReport, DEFAULT_PROOF_SCOPE, renderProofReportMarkdown, type ExpandedEntry, type ProofReport } from "../src/core/v3/proof-report.ts";
import { loadProofDataset } from "../scripts/lib/proof-dataset.ts";
import { ROOT } from "./helpers.ts";
import { assertSummaryInvariants, FORBIDDEN_WORDS } from "./proof-report-fixtures.ts";

describe("worker isolation", () => {
  it("never imports proof-report modules from worker/ or Worker v3 entrypoints", () => {
    const workerFiles = [
      ...readdirSync(join(ROOT, "worker"))
        .filter((f) => f.endsWith(".ts"))
        .map((f) => join(ROOT, "worker", f)),
      join(ROOT, "src/core/v3/api.ts"),
      join(ROOT, "src/core/v3/routes.ts"),
      join(ROOT, "src/core/v3/worker-index.ts"),
    ];
    for (const file of workerFiles) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(/proof-(report|scope|dataset)/);
    }
  });
});

describe("integration against locally built data/published dataset", () => {
  const publishedDir = join(ROOT, "data/published");
  const scopeProviders = [
    ...DEFAULT_PROOF_SCOPE.groups.flatMap((g) => [
      ...g.entries.map((e) => e.ref.slice(0, e.ref.indexOf("/"))),
      ...g.active_providers.map((s) => s.provider),
    ]),
    ...(DEFAULT_PROOF_SCOPE.recent_releases?.providers ?? []),
  ];
  const dataset = loadProofDataset(publishedDir, { providers: scopeProviders });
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
    // openai-codex/gpt-6.3-astra (2026-12-11) is one of them: no request for a longer lifetime has been sent on it.
    const noneDoc = allRows.filter((r) => r.cells.cache_long.long_option_state === "none_documented");
    expect(noneDoc).toHaveLength(40);
    expect(noneDoc.map((r) => r.ref)).toContain("openai-codex/gpt-6.3-astra");
    // openai-codex/gpt-6-luna refuses the 12-hour lifetime, as gpt-6.2-sol does: unsupported, not none documented.
    expect(byRef.get("openai-codex/gpt-6-luna")?.cells.cache_long.long_option_state).toBe("unsupported");
    for (const row of noneDoc) {
      expect(row.cells.cache_long.status, row.ref).toBe("explained");
      expect(row.cells.cache_long.display_value, row.ref).toBe("Unknown");
    }
  });

  it("explains all 20 unknown short lifetimes without assigning seconds, using each resolved entry's own reason", () => {
    const models = {
      devin: [
        "deepseek-v4-flash", "gemini-3-5-flash", "gemini-3-6-flash", "gemini-3-7-flash", "gemini-3-8-flash",
        "glm-5-2", "glm-5-2-1m", "glm-5-3-flash", "gpt-6-2-astra", "gpt-6-2-sol", "gpt-6-sol", "grok-4-6",
        "kimi-k2-6", "kimi-k2-7", "nemotron-3-ultra", "swe-1-6", "swe-1-7", "swe-2-1-lightning", "swe-2-flash",
      ],
      "openai-codex": ["gpt-6.3-astra"],
    };
    expect(Object.values(models).flat()).toHaveLength(20);
    for (const [provider, ids] of Object.entries(models)) {
      const dir = join(ROOT, "data/published/site/data/entries", provider);
      const resolved = new Map(readdirSync(dir).flatMap((file) =>
        Object.entries(JSON.parse(readFileSync(join(dir, file), "utf8")) as Record<string, PublishedModel>)));
      for (const model of ids) {
        const ref = `${provider}/${model}`;
        const { safe } = ext(resolved.get(model)!);
        for (const quantity of ["cache_short", "cache_long"] as const) {
          const { value, unknown_reason } = safe[quantity];
          expect(value, ref).toBeNull();
          expect(unknown_reason?.kind, ref).toBe(quantity === "cache_short" ? "not_evaluated" : "not_published");
          expect(byRef.get(ref)?.cells[quantity], ref).toMatchObject({
            status: "explained", lifetime_s: null, display_value: "Unknown", summary: unknown_reason!.text,
            date: unknown_reason!.date, evidence_url: unknown_reason!.evidence_url,
          });
        }
      }
    }
  });

  it("links a pooled cache cell's raw result to a run of the pool its value is read from, never to a retired run", () => {
    const entries = dataset.entries as ReadonlyMap<string, ExpandedEntry>;
    // openai-codex/gpt-6.2-sol and gpt-6-luna: four runs pool into 30 min; GS1 and CL4 (gateway runs from before
    // 22 November 2026) are retired, though each is the first raw result of its proof in character order.
    for (const [ref, retired, newest] of [
      ["openai-codex/gpt-6.2-sol", "logins-gpt-6-2-2026-11-17/GS1", "parity-2026-12-03-codex-sol-gw/sol-pi"],
      ["openai-codex/gpt-6-luna", "logins-long-2026-11-17/CL4", "parity-2026-12-02-codex/luna-pi"],
    ] as const) {
      const cell = byRef.get(ref)!.cells.cache_short;
      const record = entries.get(ref)!;
      const runs = record.evaluations.cache;
      const source = (id: string): string => runs.find((run) => run.id === id)!.source;
      expect(cell.source, ref).toBe("measured");
      expect(cell.proof?.evidence_urls[0], ref).toBe(source(retired));
      expect(cell.evidence_url, ref).not.toBe(source(retired));
      expect(cell.evidence_url, ref).toBe(source(newest));
      // The run it names is one the profile marks as counting, of the value's date.
      const run = runs.find((item) => item.id === newest)!;
      const profile = record.entry.cache.profiles[record.entry.cache.short_profile!]!;
      expect(profile.checks.some((row) => row.counts && row.client === run.client && row.date === run.date), ref).toBe(true);
      expect(cell.date, ref).toBe(run.date);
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
        [join(ROOT, "scripts/proof-report.ts"), "--published", publishedDir, "--json", jsonPath, "--md", mdPath],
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
