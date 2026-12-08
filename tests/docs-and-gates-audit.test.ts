import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { deployDecision, liveImportsOf, type GateInput } from "../scripts/lib/deploy-gate.ts";
import { readDevinPage, shouldSkipDevinCheck } from "../scripts/lib/devin-check.ts";
import { DEVIN_PAGE_URL } from "../src/core/devin-page.ts";
import { mergeDocsCheckFile, parseDocsYaml, ProviderDocsFile, type ProviderDocsCheckFile } from "../src/core/provider-docs.ts";
import type { FetchedDocPage } from "../src/core/provider-docs/anthropic.ts";
import { checkOpenAiDocsSet } from "../src/core/provider-docs/openai.ts";
import { resolve } from "../src/core/resolve.ts";
import { OverrideFile, type UpstreamCatalog } from "../src/core/schema.ts";
import { ROOT } from "./helpers.ts";

const OPENAI_FIXTURES = join(ROOT, "tests/fixtures/provider-docs/openai");
const openaiFile = ProviderDocsFile.parse(parseDocsYaml(readFileSync(join(ROOT, "data/authored/provider-docs/openai.yaml"), "utf8")));
const openaiOverrides = OverrideFile.parse(parseYaml(readFileSync(join(ROOT, "data/authored/overrides/openai.yaml"), "utf8")));
const openaiUpstream = JSON.parse(readFileSync(join(ROOT, "data/upstream/providers/openai.json"), "utf8")) as UpstreamCatalog[string];

const okMd = (url: string, body: string): FetchedDocPage => ({
  ok: true,
  fetchUrl: `${url}.md`,
  finalUrl: `${url}.md`,
  redirected: false,
  httpStatus: 200,
  contentType: "text/markdown",
  format: "markdown",
  body,
});

function allOpenAiFixtures(mutate?: Partial<Record<string, (body: string) => string>>): Record<string, FetchedDocPage> {
  const out: Record<string, FetchedDocPage> = {};
  for (const [pageId, page] of Object.entries(openaiFile.pages)) {
    const raw = readFileSync(join(OPENAI_FIXTURES, `${pageId}.md`), "utf8");
    const body = mutate?.[pageId] ? mutate[pageId]!(raw) : raw;
    out[pageId] = okMd(page.url, body);
  }
  return out;
}

describe("mergeDocsCheckFile keptPages staleness refresh", () => {
  const makeCheck = (day: string): ProviderDocsCheckFile => ({
    schema: 1,
    sets: {
      "openai-docs": checkOpenAiDocsSet({
        file: openaiFile,
        fetched: allOpenAiFixtures({
          pricing: (body) => body.replace("| gpt-6.2-sol | $2.00 |", "| gpt-6.2-sol | $2.50 |"),
        }),
        today: day,
      }),
    },
  });

  it("keeps still-confirmed sibling unchanged within intervalDays and refreshes confirmed after intervalDays despite a differs row on the same page", () => {
    const day1 = "2026-12-08";
    const day2 = "2026-12-09";
    const day100 = "2027-03-18";

    const initial = mergeDocsCheckFile(undefined, makeCheck(day1), day1, { intervalDays: 7 });
    expect(initial.file.sets["openai-docs"]!.pages.pricing!.status).toBe("differs");
    expect(initial.file.sets["openai-docs"]!.values["gpt-6.2-sol"]!.price!.status).toBe("differs");
    expect(initial.file.sets["openai-docs"]!.values["gpt-6.2-astra"]!.price!.confirmed).toBe(day1);

    const soon = mergeDocsCheckFile(initial.file, makeCheck(day2), day2, { intervalDays: 7 });
    expect(soon.changed).toBe(false);
    expect(soon.file.sets["openai-docs"]!.values["gpt-6.2-astra"]!.price!.confirmed).toBe(day1);

    const later = mergeDocsCheckFile(initial.file, makeCheck(day100), day100, { intervalDays: 7 });
    expect(later.changed).toBe(true);
    expect(later.file.sets["openai-docs"]!.values["gpt-6.2-sol"]!.price!.status).toBe("differs");
    expect(later.file.sets["openai-docs"]!.values["gpt-6.2-astra"]!.price!.confirmed).toBe(day100);
  });
});

describe("provider-docs-withdrawn on silenced hand-overridden entries", () => {
  it("emits provider-docs-withdrawn and avoids claiming same values when gpt-6.2-astra-healthcare price drifts on the live page", () => {
    const checkSet = checkOpenAiDocsSet({
      file: openaiFile,
      fetched: allOpenAiFixtures({
        pricing: (body) =>
          body.replace(
            "| gpt-6.2-astra-healthcare (short context) | $8.00 | $40.00 |",
            "| gpt-6.2-astra-healthcare (short context) | $9.50 | $40.00 |",
          ),
      }),
      today: "2026-12-08",
    });
    expect(checkSet.values["gpt-6.2-astra-healthcare"]!.price!.status).toBe("differs");

    const res = resolve({
      upstream: { openai: structuredClone(openaiUpstream) },
      additions: [],
      overrides: [openaiOverrides],
      access: { default: "api", default_basis: "test", patterns: [], providers: { openai: { access: "api", basis: "test" } } },
      routes: {},
      upstreamDate: "2026-12-08",
      providerDocs: [openaiFile],
      providerDocsCheck: { schema: 1, sets: { "openai-docs": checkSet } },
    });

    const withdrawn = res.issues.filter((i) => i.code === "provider-docs-withdrawn" && i.target === "openai/gpt-6.2-astra-healthcare#price");
    expect(withdrawn).toHaveLength(1);
    expect(withdrawn[0]!.level).toBe("warning");
    expect(withdrawn[0]!.message).toContain("hand override");

    const notice = res.issues.find((i) => i.code === "provider-docs-not-applied" && i.target === "openai/gpt-6.2-astra-healthcare");
    expect(notice).toBeDefined();
    expect(notice!.message).not.toContain("state the same values");
    expect(notice!.message).toContain("live page differs");
  });
});

describe("checkOpenAiPage bot challenge and quoteMatchesAuthored guards", () => {
  it("marks a page unreadable on a Cloudflare / CAPTCHA challenge interstitial", () => {
    const fetched = allOpenAiFixtures({
      pricing: () => "<html><title>Just a moment...</title><body>Verify you are human</body></html>",
    });
    const set = checkOpenAiDocsSet({ file: openaiFile, fetched, today: "2026-12-08" });
    expect(set.pages.pricing!.status).toBe("unreadable");
    expect(set.pages.pricing!.unreadable[0]!.reason).toContain("blocked by");
    expect(set.values["gpt-6.2-astra"]!.price!.status).toBe("unreadable");
  });

  it("rejects mismatched authored values across regional, web_search_per_1000, cache, and default_effort quotes", () => {
    const mutateAndCheck = (edit: (copy: typeof openaiFile) => void, pageId: string) => {
      const copy = structuredClone(openaiFile);
      edit(copy);
      return checkOpenAiDocsSet({ file: copy, fetched: allOpenAiFixtures(), today: "2026-12-08" }).pages[pageId]!;
    };

    const regional = mutateAndCheck((f) => { f.models["gpt-6.2-astra"]!.price!.regional = "1.2"; }, "pricing");
    expect(regional.status).toBe("unreadable");
    expect(regional.unreadable.some((u) => u.reason.includes("regional"))).toBe(true);

    const search = mutateAndCheck((f) => { f.models["gpt-6.2-astra"]!.price!.web_search_per_1000 = "15"; }, "pricing");
    expect(search.status).toBe("unreadable");
    expect(search.unreadable.some((u) => u.reason.includes("web_search_per_1000"))).toBe(true);

    const minTok = mutateAndCheck((f) => { f.models["gpt-6.2-astra"]!.cache!.min_tokens = 2048; }, "prompt-caching");
    expect(minTok.status).toBe("unreadable");
    expect(minTok.unreadable.some((u) => u.reason.includes("min_tokens"))).toBe(true);

    const maxBp = mutateAndCheck((f) => { f.models["gpt-6.2-astra"]!.cache!.max_breakpoints = 8; }, "prompt-caching");
    expect(maxBp.status).toBe("unreadable");
    expect(maxBp.unreadable.some((u) => u.reason.includes("max_breakpoints"))).toBe(true);

    const defTtl = mutateAndCheck((f) => { f.models["gpt-6.2-astra"]!.cache!.default = "12h"; }, "prompt-caching");
    expect(defTtl.status).toBe("unreadable");
    expect(defTtl.unreadable.some((u) => u.reason.includes("default cache lifetime"))).toBe(true);

    const effort = mutateAndCheck((f) => { f.models["gpt-6.1-sol"]!.effort!.default = "high"; }, "gpt-6-1-sol");
    expect(effort.status).toBe("unreadable");
    expect(effort.unreadable.some((u) => u.reason.includes("default_effort"))).toBe(true);
  });
});

describe("deploy-gate workday and docs failure + recovery", () => {
  const sha = "a".repeat(40);
  const quiet: GateInput = {
    event: "schedule",
    syncOutcome: "success",
    parts: { upstream: "unchanged", measurements: "unchanged", pi: "unchanged", listed: "unchanged", workday: "unchanged", docs: "unchanged" },
    committed: false,
    built: sha,
    liveCommit: sha,
    liveImports: { models: true, pi: true, listed: true },
    builtDataset: "c4ba0d69186e72ed",
    liveDataset: "c4ba0d69186e72ed",
    liveGeneratedAt: "2026-12-08T04:17:00.000Z",
    today: "2026-12-08",
  };

  it("deploys on PART_DOCS=failed and recovers when live /api/v2/meta has workday-sync-failed or provider-docs snapshot failure", () => {
    expect(deployDecision({ ...quiet, parts: { ...quiet.parts, docs: "failed" } }).deploy).toBe(true);

    const workdayFailedMeta = liveImportsOf({
      sync: { last_attempt_ok: true },
      pi: { sync: { last_attempt_ok: true } },
      listings: { sync: { last_attempt_ok: true } },
      issues: [{ level: "warning", code: "workday-sync-failed", target: "data/sources/workday.json", message: "failed" }],
    });
    expect(workdayFailedMeta).toEqual({ models: true, pi: true, listed: true, workday: false });
    expect(deployDecision({ ...quiet, liveImports: workdayFailedMeta }).deploy).toBe(true);

    const docsFailedMeta = liveImportsOf({
      sync: { last_attempt_ok: true },
      pi: { sync: { last_attempt_ok: true } },
      listings: { sync: { last_attempt_ok: true } },
      issues: [{ level: "warning", code: "provider-docs-unreadable", target: "data/sources/provider-docs.json", message: "failed" }],
    });
    expect(docsFailedMeta).toEqual({ models: true, pi: true, listed: true, docs: false });
    expect(deployDecision({ ...quiet, liveImports: docsFailedMeta }).deploy).toBe(true);

    // Per-page unreadable docs warning in the committed snapshot must not force perpetual deploys.
    const pageUnreadMeta = liveImportsOf({
      sync: { last_attempt_ok: true },
      pi: { sync: { last_attempt_ok: true } },
      listings: { sync: { last_attempt_ok: true } },
      issues: [{ level: "warning", code: "provider-docs-unreadable", target: "openai-docs#pricing", message: "blocked" }],
    });
    expect(pageUnreadMeta).toEqual({ models: true, pi: true, listed: true });
    expect(deployDecision({ ...quiet, liveImports: pageUnreadMeta }).deploy).toBe(false);
  });
});

describe("devin-check bounded reader, manual HTTPS redirects, and offline skip", () => {
  const html = readFileSync(join(ROOT, "tests", "fixtures", "devin-models-excerpt.html"), "utf8");

  it("cancels and rejects an oversized chunked response without Content-Length", async () => {
    let cancelled = false;
    let chunks = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunks += 1;
        controller.enqueue(new Uint8Array(64).fill(65));
      },
      cancel() {
        cancelled = true;
      },
    });
    const res = await readDevinPage((async () => new Response(stream, { status: 200 })) as typeof fetch, 5000, 128);
    expect("error" in res && res.error).toMatch(/larger than 128 bytes/);
    expect(cancelled).toBe(true);
    expect(chunks).toBeLessThanOrEqual(4);
  });

  it("follows valid https redirects manually and rejects http downgrades, loops, and missing Location", async () => {
    const seen: { url: string; redirect: RequestRedirect | undefined }[] = [];
    const target = "https://docs.devin.ai/pricing/models";
    const ok = await readDevinPage((async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      seen.push({ url, redirect: init?.redirect });
      if (url === DEVIN_PAGE_URL) return new Response(null, { status: 302, headers: { location: target } });
      return new Response(html, { status: 200 });
    }) as typeof fetch);
    expect("page" in ok).toBe(true);
    expect(seen).toEqual([
      { url: DEVIN_PAGE_URL, redirect: "manual" },
      { url: target, redirect: "manual" },
    ]);

    const downgrade = await readDevinPage((async () => new Response(null, { status: 302, headers: { location: "http://example.com/models" } })) as typeof fetch);
    expect("error" in downgrade && downgrade.error).toMatch(/unsupported protocol \(http:\)/);

    const loop = await readDevinPage((async () => new Response(null, { status: 302, headers: { location: DEVIN_PAGE_URL } })) as typeof fetch);
    expect("error" in loop && loop.error).toMatch(/redirect loop/);

    const missingLoc = await readDevinPage((async () => new Response(null, { status: 302 })) as typeof fetch);
    expect("error" in missingLoc && missingLoc.error).toMatch(/without a Location header/);
  });

  it("supports SKIP_DEVIN_CHECK env and --skip-devin-check CLI flag without network access", () => {
    expect(shouldSkipDevinCheck({}, [])).toBe(false);
    expect(shouldSkipDevinCheck({ SKIP_DEVIN_CHECK: "1" }, [])).toBe(true);
    expect(shouldSkipDevinCheck({ SKIP_DEVIN_CHECK: "true" }, [])).toBe(true);
    expect(shouldSkipDevinCheck({}, ["--skip-devin-check"])).toBe(true);

    const out = execFileSync(process.execPath, [join(ROOT, "scripts/devin-check.ts"), "--skip-devin-check"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    expect(out.trim()).toContain("Devin page: skipped");
  });
});

describe("build-data.ts GitHub Actions warnings and check.yml offline flag", () => {
  it("configures SKIP_DEVIN_CHECK in check.yml and emits ::warning:: formatting in build-data.ts", () => {
    const checkYml = readFileSync(join(ROOT, ".github/workflows/check.yml"), "utf8");
    expect(checkYml).toContain('SKIP_DEVIN_CHECK: "1"');
    const buildData = readFileSync(join(ROOT, "scripts/build-data.ts"), "utf8");
    expect(buildData).toContain('issue.level === "warning" && process.env.GITHUB_ACTIONS === "true"');
    expect(buildData).toContain("::warning title=");
  });
});
