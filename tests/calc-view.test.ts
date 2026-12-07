import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SUBSCRIPTION_DISCLAIMER, evaluate, type Evaluation } from "../src/core/calc.ts";
import { resultsHtml, searchHtml } from "../src/core/calc-view.ts";
import type { EntryJSON } from "../src/core/v2/contract.ts";
import { ROOT } from "./helpers.ts";

function loadFixture(ref: string): { generatedAt: string; data: EntryJSON } {
  const raw = JSON.parse(
    readFileSync(join(ROOT, "tests/fixtures/calc/entries", `${ref.replaceAll("/", "__")}.json`), "utf8"),
  ) as { meta: { generated_at: string }; data: EntryJSON };
  return { generatedAt: raw.meta.generated_at, data: raw.data };
}

function htmlAttrNames(html: string): string[] {
  const names: string[] = [];
  for (const tag of html.matchAll(/<[a-z][a-z0-9-]*\b([^>]*)>/gi)) {
    // Strip double-quoted attribute values so escaped text inside title="..." or data-entry="..." is not scanned as an attribute name.
    const body = tag[1]!.replace(/"[^"]*"/g, '""');
    for (const attr of body.matchAll(/\s([a-z][a-z0-9-]*)(?:=|\s|$)/gi)) {
      names.push(attr[1]!.toLowerCase());
    }
  }
  return names;
}

describe("9. the view (src/core/calc-view.ts)", () => {
  it("escapes hostile HTML/XSS strings in searchHtml and resultsHtml and emits no style= or on*= attributes", () => {
    const xss = `<script>alert("xss")</script>'&<img src=x onerror=alert(1)>`;
    const search = searchHtml(
      [{ provider: `p${xss}`, model: `m${xss}`, name: `Name ${xss}`, cache: "yes" }],
      42,
    );
    expect(search).toContain("1 of 42");
    expect(search).not.toContain("<script>");
    expect(search).not.toContain("<img ");
    expect(search).toContain("&lt;script&gt;");
    expect(search).toContain("&quot;xss&quot;");
    expect(search).toContain("&#39;");
    expect(search).toContain("&amp;");
    expect(htmlAttrNames(search).filter((a) => a === "style" || a.startsWith("on"))).toEqual([]);

    const { generatedAt, data } = loadFixture("anthropic/claude-opus-5-5");
    const hostileEntry: EntryJSON = {
      ...data,
      provider: "evil-prov",
      model: `model${xss}`,
      name: `Opus ${xss}`,
      status: `beta${xss}`,
      pricing: {
        ...data.pricing,
        conditions: [`Condition with ${xss}`],
        rates: {
          ...data.pricing.rates,
          text: [
            {
              when: { service_tier: `tier${xss}` },
              value: { input: 4, output: 20, cache_read: 0.2, cache_write: { "5m": 5, "1h": 8 } },
            },
          ],
        },
      },
    };
    const ev = evaluate(hostileEntry, generatedAt, {
      workload: { prompt: 100000, fresh: 2000, output: 1000, turns: 4, burst: 1, within_s: 60, gap_s: 120, growth: "fixed" },
      chosen: { service_tier: `tier${xss}` },
      basis: "measured",
      through: null,
      at: generatedAt,
    });
    const html = resultsHtml(
      [{ evaluation: ev, name: hostileEntry.name, status: hostileEntry.status, unusedSettings: [`opt=${xss}`] }],
      { basis: "measured", at: generatedAt, notices: [`turns=${xss}`], queryHint: xss },
    );
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img ");
    expect(htmlAttrNames(html).filter((a) => a === "style" || a.startsWith("on"))).toEqual([]);
    expect(html).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
    expect(html).toContain("Not used:");
    expect(html).toContain("Published price conditions");
  });

  it("renders unknown with the word unknown and reason, never as a dash or $0", () => {
    const { generatedAt, data } = loadFixture("concentrate/gpt-6-sol");
    const ev = evaluate(data, generatedAt, {
      workload: { prompt: 100000, fresh: 2000, output: 1000, turns: 6, burst: 1, within_s: 60, gap_s: 2700, growth: "fixed" },
      chosen: {},
      basis: "measured",
      through: null,
      at: generatedAt,
    });
    const html = resultsHtml([{ evaluation: ev, name: data.name }], { basis: "measured", at: generatedAt });
    expect(html).toContain("Cheapest of 3 priced: Keep warm (30m); 2 could not be priced.");
    expect(html).toContain("unknown (no write price for 12h)");
    expect(html).not.toContain(">—<");
    expect(html).not.toContain(">-<");
    expect(html).not.toContain(">$0<");
  });

  it("shows exact subscription disclaimer and API-equivalent estimate heading for included plans, and omits both when billing_mode is undecided", () => {
    const { generatedAt, data } = loadFixture("claude-subscription/claude-sonnet-5-5");
    const workload = { prompt: 100000, fresh: 1000, output: 500, turns: 8, burst: 1, within_s: 60, gap_s: 3600, growth: "fixed" as const };
    const evIncluded = evaluate(data, generatedAt, {
      workload,
      chosen: { service_tier: "standard", batch: false, billing_mode: "included" },
      basis: "measured",
      through: null,
      at: generatedAt,
    });
    const evDoc = evaluate(data, generatedAt, {
      workload,
      chosen: { service_tier: "standard", batch: false, billing_mode: "included" },
      basis: "documented",
      through: null,
      at: generatedAt,
    });
    const htmlIncluded = resultsHtml(
      [{
        evaluation: evIncluded,
        alternate: evDoc,
        name: data.name,
        documentedLifetimes: { "1h": { rely_on_s: 3300, documented_s: 3600, date: "2026-12-06" } },
      }],
      { basis: "measured", at: generatedAt },
    );
    expect(htmlIncluded).toContain(SUBSCRIPTION_DISCLAIMER);
    expect(htmlIncluded).toContain("API-equivalent estimate");
    expect(htmlIncluded).not.toContain(">Cost estimate<");
    expect(htmlIncluded).toContain(`href="/entries/anthropic/claude-sonnet-5-5"`);
    expect(htmlIncluded).toContain("Measured 55 min on 2026-12-06; the documentation says 1 h. Totals use the measured value.");
    expect(htmlIncluded).toContain("Documented basis");
    expect(htmlIncluded).toContain(`title="$0.526"`);

    // Undecided billing_mode: neither the included sentence nor Cost estimate heading.
    const evUndecided = evaluate(data, generatedAt, {
      workload,
      chosen: { service_tier: "standard", batch: false },
      basis: "measured",
      through: null,
      at: generatedAt,
    });
    const htmlUndecided = resultsHtml([{ evaluation: evUndecided, name: data.name }], { basis: "measured", at: generatedAt });
    expect(htmlUndecided).not.toContain(SUBSCRIPTION_DISCLAIMER);
    expect(htmlUndecided).not.toContain("API-equivalent estimate");
    expect(htmlUndecided).not.toContain("Cost estimate");
    expect(htmlUndecided).toContain("Choose a billing mode");
  });

  it("renders side-by-side comparison with 'no such lifetime' and suppresses winner when any entry is unknown", () => {
    const opus = loadFixture("anthropic/claude-opus-5-5");
    const conc = loadFixture("concentrate/gpt-6-sol");
    const w = { prompt: 100000, fresh: 2000, output: 1000, turns: 6, burst: 1, within_s: 60, gap_s: 2700, growth: "fixed" as const };
    const ev1: Evaluation = evaluate(opus.data, opus.generatedAt, {
      workload: w,
      chosen: { service_tier: "standard", batch: false, region: "global" },
      basis: "measured",
      through: null,
      at: opus.generatedAt,
    });
    const ev2: Evaluation = evaluate(conc.data, conc.generatedAt, {
      workload: w,
      chosen: {},
      basis: "measured",
      through: null,
      at: conc.generatedAt,
    });
    const html = resultsHtml(
      [{ evaluation: ev1, name: opus.data.name }, { evaluation: ev2, name: conc.data.name }],
      { basis: "measured", at: opus.generatedAt },
    );
    expect(html).toContain("Side-by-side comparison");
    expect(html).toContain("no such lifetime");
    expect(html).toContain("not compared");
    // On `none`, both are known so concentrate/gpt-6-sol ($1.284) beats opus ($2.568).
    expect(html).toContain("<td>concentrate/gpt-6-sol</td>");
  });

  it("lists unused missing cache_read field under the table on a miss-only session", () => {
    const { generatedAt, data } = loadFixture("anthropic/claude-opus-5-5");
    const noRead: EntryJSON = {
      ...data,
      pricing: {
        ...data.pricing,
        rates: {
          ...data.pricing.rates,
          text: data.pricing.rates.text.map((r) => ({
            ...r,
            value: r.value ? { ...r.value, cache_read: null } : null,
          })),
        },
      },
    };
    const ev = evaluate(noRead, generatedAt, {
      workload: { prompt: 150000, fresh: 2000, output: 1000, turns: 4, burst: 1, within_s: 60, gap_s: 600, growth: "fixed" },
      chosen: { service_tier: "standard", batch: false, region: "global" },
      basis: "measured",
      through: null,
      at: generatedAt,
    });
    const html = resultsHtml([{ evaluation: ev, name: noRead.name }], { basis: "measured", at: generatedAt });
    expect(html).toContain("cache:5m: cache_read price is not published (not used in this session)");
  });

  it("handles empty evaluations and empty search results gracefully", () => {
    expect(resultsHtml([], { basis: "measured", at: "2026-12-07T18:00:00Z" })).toContain("Choose an entry");
    expect(searchHtml([], 0)).toContain("No matching entries.");
  });
});
