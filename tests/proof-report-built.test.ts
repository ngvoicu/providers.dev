import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderProofReportMarkdown, type ProofReport } from "../src/core/v3/proof-report.ts";
import { ROOT } from "./helpers.ts";
import { assertSummaryInvariants, FORBIDDEN_WORDS } from "./proof-report-fixtures.ts";
import { published, report } from "./published-proof.ts";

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
  it("reports every pinned scope ID with exact summary counts, the postponed routes and the clients' check", () => {
    expect(report.summary.total_rows).toBeGreaterThanOrEqual(60);
    assertSummaryInvariants(report);
    expect(report.postponed.some((p) => p.id === "google" && p.providers.includes("google") && p.providers.includes("antigravity"))).toBe(true);
    expect(report.groups.find((g) => g.id === "meta")?.route_notes.some((n) => n.route === "meta" && /No Meta API key/i.test(n.note))).toBe(true);
    expect(report.client_consistency.status).toBe("not_run_at_build");
    expect(report.client_consistency.command).toBe("npm run check:clients");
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
        [join(ROOT, "scripts/proof-report.ts"), "--published", published, "--json", jsonPath, "--md", mdPath],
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
