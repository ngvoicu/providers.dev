// The page and the API (page-api-parity.test.ts) on named entries of the published dataset: the fallbacks and fixed
// cases of today, and each kind of change to a real price, in the API alone or on the page alone, found and named.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pageApiParity } from "../scripts/lib/page-api-parity.ts";
import { readPagePublication } from "../scripts/lib/page-publication.ts";
import { renderedPriceDifferences } from "../scripts/lib/price-parity.ts";
import type { Summary } from "../src/core/entries.ts";
import { Reading as ReadingSchema } from "../src/core/v3/contract.ts";
import { expandCache } from "../src/core/v3/select.ts";
import { inIntroductoryPeriod, ROOT } from "./helpers.ts";
import { changed, fields, isRow, type Reading } from "./page-api-parity-report.ts";

const data = readPagePublication(join(ROOT, "data", "published"));

it("labels the listing fallbacks of today's dataset: the two Devin GPT-6.2 entries, whose limits only Devin's own list states", () => {
  const report = pageApiParity(data.summaries, data.readings);
  // A new fallback is allowed by the rule; this list says which ones there are, so that each is seen and explained.
  expect(report.listing.map((item) => `${item.ref} ${item.quantity}`)).toEqual([
    "devin/gpt-6-2-astra input_window", "devin/gpt-6-2-astra max_output",
    "devin/gpt-6-2-sol input_window", "devin/gpt-6-2-sol max_output",
  ]);
  for (const item of report.listing) expect(data.summaries.get(item.ref)!.safe[item.quantity].value, item.ref).toBeNull();
});

it("holds the three fixed cases: Vercel's Fable hour on the page, no lifetime from pi.dev on the GitHub Copilot Claude entries", () => {
  const fable = data.summaries.get("vercel/anthropic/claude-fable-5.2")!;
  expect([fable.safe.cache_long.value, fable.safe.cache_long.source, fable.safe.cache_long.date]).toEqual([3600, "providers.dev", "2026-12-04"]);
  const vercel = data.readings.find((one) => one.provider === "vercel")!.readings.find((one) => one.model === "anthropic/claude-fable-5.2")!;
  expect(vercel.cache?.profiles?.["1h"]).toMatchObject({ retention_s: 3600, rely_on_s: 3600, source: "providers.dev", date: "2026-12-04" });
  expect(vercel.cache?.regimes).toEqual([{ when: { api: "responses", cache_hint: "1h", request_option: "caching:auto" }, value: "1h" }, { when: {}, value: "5m" }]);
  const copilot = data.readings.find((one) => one.provider === "github-copilot")!;
  for (const model of ["claude-fable-5.2", "claude-haiku-5.5", "claude-opus-5.5", "claude-sonnet-5.5"]) {
    const summary = data.summaries.get(`github-copilot/${model}`)!;
    expect([summary.safe.cache_short.value, summary.safe.cache_long.value], model).toEqual([null, null]);
    const reading = copilot.readings.find((one) => one.model === model)!;
    const expanded = expandCache(reading.cache);
    expect([expanded.short_profile, expanded.long_profile, Object.keys(expanded.profiles)], model).toEqual([null, null, []]);
  }
});

describe("fails each price the API changes alone, or the page alone (RRC-01, RRC-02)", () => {
  const neon = "google/gemini-4-neon";
  const reading = (ref: string): Reading => {
    const slash = ref.indexOf("/");
    const prov = ref.slice(0, slash);
    const model = ref.slice(slash + 1);
    return data.readings.find((one) => one.provider === prov)!.readings.find((one) => !one.listing_only && one.model === model)!;
  };
  const row = (ref: string, when: object): number => (reading(ref).price?.text ?? []).findIndex((one) => isRow(one.when, when));
  const batch = { service_tier: "standard", batch: true };
  const claude = "claude-subscription/claude-opus-5-5";
  const image = "alibaba-cn/qwen-image-2.0";

  // An entry as it is published, and in an introductory period that no day of publication ends: the page and the
  // authored price it is checked against both have the period.
  const asPublished = (ref: string) => ({ summary: data.summaries.get(ref)!, period: undefined, options: data.options });
  const introductory = (ref: string) => {
    const summary = structuredClone(data.summaries.get(ref)!);
    inIntroductoryPeriod(summary);
    return { summary, period: inIntroductoryPeriod, options: { ...data.options, authored: new Map([[ref, summary.pricing]]) } };
  };

  it("moves only actual nulls into the null counts for introductory and non-requestable charges", () => {
    // The subscription page lists US prices, which its login cannot request. Give the same entry an
    // introductory period to exercise both categories independently of the day the data was published.
    const options = { generatedAt: data.generated_at, withheld: data.options.withheld };
    const before = changed(data, claude, () => {}, inIntroductoryPeriod, options).price;
    const after = changed(data, claude, (copy) => {
      for (const { value } of copy.price?.text ?? []) if (value) value.cache_read = null;
    }, inIntroductoryPeriod, options).price;
    for (const category of ["not_requestable", "introductory"] as const) {
      const moved = before.numeric[category] - after.numeric[category];
      expect(moved).toBeGreaterThan(0);
      expect(after.nulls[category] - before.nulls[category]).toBe(moved);
    }
  });

  it("checks the profile, write and lifetime actually selected for the Messages API and one-hour hint", () => {
    const ref = "anthropic/claude-opus-5-5";
    const { found } = changed(data, ref, (copy) => {
      const regime = copy.cache!.regimes!.find(({ when }) => when.api === "messages" && when.cache_hint === "1h")!;
      expect(regime.value).toBe("1h");
      regime.value = "5m";
      ReadingSchema.parse(copy);
    });
    const request = 'evaluateReading {"service_tier":"standard","batch":false,"region":"global","input_tokens":0,"cache_hint":"1h","api":"messages"}';
    expect(found).toEqual(expect.arrayContaining([
      { ref, quantity: "price", field: 'cache.regimes[1] {"api":"messages","cache_hint":"1h"} profile', page: '"1h"', api: '"5m"' },
      { ref, quantity: "price", field: request + " text.cache_write", page: "8", api: "5" },
      { ref, quantity: "price", field: request + " retention_s", page: "3600", api: "300" },
      { ref, quantity: "price", field: request + " rely_on_s", page: "3600", api: "300" },
    ]));
  });

  it("exercises API-specific request options as well as a bare hint", () => {
    const { found } = changed(data, "vercel/anthropic/claude-fable-5.2", (copy) => {
      copy.cache!.regimes![0]!.when.request_option = "caching:other";
    });
    for (const option of ["caching:auto", "caching:other"]) {
      expect(found.some(({ field }) => field?.startsWith("evaluateReading ") && field.includes(option) && field.endsWith("rely_on_s"))).toBe(true);
    }
  });

  it.each([
    ["huawei-maas/glm-5.1", 0.629685, "From 13:00 UTC"],
  ] as const)("checks the wrapped off-peak input price for %s at every published UTC edge on all seven days", (ref, rate, label) => {
    const summary = structuredClone(data.summaries.get(ref)!);
    const rule = summary.pricing.rules!.find(({ period }) => period === "off_peak")!;
    const input = rule.resulting_rates!.find(({ meter }) => meter === "text.input")!;
    expect(input.amount).toBe(rate);
    input.amount = 88;
    const served = reading(ref);
    const html = data.options.page(summary, served)!;
    const withheld = data.options.withheld.get(ref) ?? [];
    const minutes = new Set([0, 1, 719, 779, 780, 781, 1379, 1380, 1381, 1439]);
    for (const provider of data.readings) for (const { price } of provider.readings) {
      for (const { when } of [...(price?.text ?? []), ...(price?.other ?? []).flatMap((other) => other.rates)]) {
        if (when.utc_window) for (const edge of [when.utc_window.start, when.utc_window.end]) {
          minutes.add((edge + 1439) % 1440);
          minutes.add(edge % 1440);
        }
      }
    }
    for (let day = 0; day < 7; day += 1) for (const minute of minutes) {
      const at = new Date(Date.UTC(2026, 11, 12 + day, 0, minute)).toISOString();
      const found = renderedPriceDifferences(html, summary, served, withheld, at, () => {});
      expect(found, at).toEqual([{ field: expect.stringContaining(`conditional rate "${label}" Input`), page: "88", api: String(rate) }]);
    }
  });

  it("reports conditional rows with missing labels, broken cells or missing charges", () => {
    const ref = "huawei-maas/glm-5.1";
    const summary = data.summaries.get(ref)!;
    const served = reading(ref);
    const html = data.options.page(summary, served)!;
    const withheld = data.options.withheld.get(ref) ?? [];
    for (const bad of [html.replace("From 13:00 UTC", "?"), html.replace("$0.629685", "?"), html.replace('class="rate-charge"', 'class="lost"')]) {
      expect(bad).not.toBe(html);
      const found = renderedPriceDifferences(bad, summary, served, withheld, data.generated_at, () => {});
      expect(found.some((item) => item.field.startsWith("rendered conditional rate"))).toBe(true);
    }
  });

  // Test the same bad publication in both formats together and in each alone. A comparison of
  // Markdown with HTML alone would miss a mistake the converter faithfully preserves.
  function rejectsPrice(ref: string, field: string, edit: (summary: Summary) => void, replace = (html: string) => html) {
    const source = data.summaries.get(ref)!;
    const served = reading(ref);
    const html = data.options.page(source, served)!;
    const markdown = data.options.markdown(source, served, html)!;
    const copy = structuredClone(source);
    edit(copy);
    const badHtml = replace(data.options.page(copy, served)!);
    const badMarkdown = data.options.markdown(copy, served, badHtml)!;
    expect(badHtml).not.toBe(html);
    expect(badMarkdown).not.toBe(markdown);
    for (const [pageBad, mdBad] of [[true, true], [true, false], [false, true]] as const) {
      const { found, same } = changed(data, ref, () => {}, edit, {
        ...data.options, page: () => pageBad ? badHtml : html, markdown: () => mdBad ? badMarkdown : markdown,
      });
      expect(same.price, JSON.stringify(found)).toBe(0);
      for (const format of [...(pageBad ? ["rendered"] : []), ...(mdBad ? ["Markdown"] : [])]) {
        expect(fields(found)).toContainEqual(expect.stringContaining(`${format} ${field}`));
      }
    }
  }

  const huawei = "huawei-maas/glm-5.1";
  const databricks = "databricks/databricks-gemini-3-1-flash-image";
  it.each(["quantity", "name", "currency"])("checks the off-peak input %s in each printed format", (part) => {
    rejectsPrice(huawei, 'conditional rate "From 13:00 UTC"', (summary) => {
      const rate = summary.pricing.rules!.find(({ period }) => period === "off_peak")!.resulting_rates!.find(({ meter }) => meter === "text.input")!;
      expect(rate).toMatchObject({ amount: 0.629685, currency: "USD", unit: { name: "token", quantity: 1_000_000 } });
      if (part === "quantity") rate.unit!.quantity = 1_000;
      if (part === "name") rate.unit!.name = "image";
      if (part === "currency") rate.currency = "EUR";
    });
  });

  it("checks the shared denominator of a line of rates", () => {
    rejectsPrice(huawei, 'conditional rate "From 13:00 UTC"', () => {}, (html) =>
      html.replace(/(From 13:00 UTC.*?class="rate-unit">)\/ 1M tokens/, "$1/ 1,000 tokens"));
  });

  it("checks the next price at the instant it changes", () => {
    rejectsPrice(databricks, "next_change", (summary) => {
      const next = summary.price_at_publication.next_change!;
      expect(next.at).toBe("2027-02-01T00:00:00.000Z");
      expect(next.rates[0]).toMatchObject({ meter: "text.input", amount: 0.625 });
      next.rates[0]!.amount = 9.625;
    });
  });

  it("checks the next price of a non-text meter and a missing change", () => {
    rejectsPrice(databricks, "next_change", (summary) => {
      summary.price_at_publication.next_change!.rates.find(({ meter }) => meter === "image.output")!.amount = 99;
    });
    rejectsPrice(databricks, "next_change", (summary) => void (summary.price_at_publication.next_change = null));
  });

  it("reads the API at the next change even when both printed prices agree with the entry", () => {
    const { found } = changed(data, databricks, (copy) => {
      const row = copy.price!.text!.find(({ when }) => when.region === "global" && !when.date_range)!;
      expect(row.value!.input).toBe(0.625);
      row.value!.input = 9.625;
    });
    for (const format of ["rendered", "Markdown"]) {
      expect(found).toContainEqual({ ref: databricks, quantity: "price", field: format + " next_change at 2027-02-01T00:00:00.000Z Input", page: "0.625", api: "9.625" });
    }
  });

  it.each([
    [neon, "Provenance", 'Price</th><td data-label="Value">$3 / $15'],
    ["302ai/MiniMax-M2.5", "Used by", '<td data-label="Received">Input $0.30'],
  ])("checks the %s %s price cell", (ref, field, before) => {
    rejectsPrice(ref, field, () => {}, (html) => html.replace(before, () => before.slice(0, before.lastIndexOf("$")) + "$99"));
  });

  it.each(["missing", "duplicate"])("rejects a %s cache write even when all remaining prices are correct", (kind) => {
    rejectsPrice(claude, "rates table Cache write", (summary) => {
      const rates = summary.price_at_publication.rates;
      const hour = rates.findIndex((rate) => rate.meter === "text.cache_write" && rate.lifetime_s === 3600);
      const short = rates.find((rate) => rate.meter === "text.cache_write" && rate.lifetime_s === 300)!;
      expect([rates[hour]!.amount, short.amount]).toEqual([8, 5]);
      if (kind === "missing") rates.splice(hour, 1);
      else rates[hour] = { ...short };
    });
  });

  // The subject is a published entry that prices audio writes at two lifetimes or more, a reference list first.
  // On the import of 2026-12-13 that is OpenCode's GPT-6.3 Astra alone (its models.dev entry): OpenAI's own entry
  // prices audio at its two printed rates only, so no reference list has an audio write. The text writes of a
  // reference list are the case above. Skipped, and counted as skipped, when no entry prices audio writes at two
  // lifetimes.
  it("requires all audio write lifetimes", (ctx) => {
    const lifetimes = (summary: Summary): number[] => [...new Set(summary.price_at_publication.rates
      .flatMap((rate) => (rate.meter === "audio.cache_write" && rate.lifetime_s !== null ? [rate.lifetime_s] : [])))]
      .sort((a, b) => a - b);
    const subjects = [...data.summaries].filter(([, summary]) => lifetimes(summary).length >= 2);
    ctx.skip(subjects.length === 0, "no published entry prices audio writes at two lifetimes");
    const [ref, summary] = subjects.find(([, item]) => item.pricing.billing === "reference") ?? subjects[0]!;
    const longest = lifetimes(summary).at(-1)!;
    rejectsPrice(ref, "rates table Audio cache write", (copy) => {
      const price = copy.price_at_publication;
      price.rates = price.rates.filter((rate) => rate.meter !== "audio.cache_write" || rate.lifetime_s !== longest);
    });
  });

  it("checks the US list price even though the login cannot choose a region", () => {
    const { found } = changed(data, claude, () => {}, (summary) => {
      summary.pricing.rules!.flatMap((rule) => rule.resulting_rates ?? []).find((rate) => rate.meter === "text.input" && rate.amount === 4.4)!.amount = 88;
    });
    expect(found).toContainEqual({ ref: claude, quantity: "price", field: expect.stringContaining('conditional rate "Region us" Input'), page: "88", api: "4.4" });
  });

  it("checks a withheld base price in the displayed answer and table against its authored amount", () => {
    const ref = "alibaba-cn/happyhorse-1.0-i2v";
    const { found } = changed(data, ref, () => {}, (summary) => {
      summary.price_at_publication.rates[0]!.amount = 88;
    });
    for (const field of ["price answer", "rates table"]) {
      expect(found).toContainEqual({ ref, quantity: "price", field: `rendered ${field} Video output / second (authored, withheld)`, page: "88", api: "0.2393" });
    }
  });

  it.each([
    [neon, "65,536 tokens", "65,537 tokens", "max_output", "tile"],
    [neon, "1,048,576 tokens", "1,048,577 tokens", "input_window", "tile"],
    [claude, "1 h", "2 h", "cache_long", "tile"],
    [claude, "5 min", "6 min", "cache_short", "tile"],
    [image, "$0.028671", "$9999", "price", "price tile"],
    [claude, "introductory price: $4 input", "introductory price: $99 input", "price", "introductory answer"],
  ])("rejects HTML-only and Markdown-only edits to %s %s", (ref, before, after, quantity, field) => {
    const { summary, period, options: intact } = field === "introductory answer" ? introductory(ref) : asPublished(ref);
    expect(changed(data, ref, () => {}, period, intact).found).toEqual([]);
    const served = reading(ref);
    const html = data.options.page(summary, served)!;
    const markdown = data.options.markdown(summary, served)!;
    const markup = (value: string) => value.replace(" tokens", ' <span class="unit">tokens').replace(/^(\d+ (?:h|min))$/, ">$1<");
    const badHtml = html.replace(markup(before), () => markup(after));
    const badMarkdown = markdown.replace(before, () => after);
    expect(badHtml).not.toBe(html);
    expect(badMarkdown).not.toBe(markdown);
    for (const md of [false, true]) {
      const options = { ...intact, page: () => md ? html : badHtml, markdown: () => md ? badMarkdown : markdown };
      const { found } = changed(data, ref, () => {}, period, options);
      const format = md ? "Markdown" : quantity === "price" ? "rendered" : "HTML";
      expect(found).toContainEqual(expect.objectContaining({ ref, quantity, field: expect.stringContaining(`${format} ${field}`) }));
    }
  });

  it.each([
    [image, 'class="amount">$0.028671', 'class="amount">$9999', "rendered price answer"],
    [image, '/ image</span>', '/ second</span>', "rendered price tile"],
    [claude, 'Introductory $4 /', 'Introductory $99 /', "rendered introductory tile"],
    [claude, 'title="3,600 s">1 h', 'title="7,200 s">1 h', "HTML tile seconds"],
  ])("checks the HTML answer, units, introductory tile and lifetime title independently (%s %s)", (ref, before, after, field) => {
    const { period, options } = field === "rendered introductory tile" ? introductory(ref) : asPublished(ref);
    expect(changed(data, ref, () => {}, period, options).found).toEqual([]);
    const { found } = changed(data, ref, () => {}, period, {
      ...options,
      page: (summary, served) => data.options.page(summary, served)!.replace(before, () => after),
      markdown: (summary, served) => data.options.markdown(summary, served),
    });
    expect(fields(found).some((item) => item.startsWith(field))).toBe(true);
  });

  it.each([
    [image, "$0.028671 / image Image output", "$9999 / image Image output", "price answer"],
    [image, "| Image output | $0.028671", "| Image output | $9999", "rates table"],
    [claude, "| Region us | Input $4.40", "| Region us | Input $88", "conditional rate"],
    [huawei, "From 13:00 UTC", "From 19:00 UTC", "conditional rate"],
    [claude, "| Region us |", "| Region eu |", "conditional rate"],
    [neon, "| Service tier priority |", "| Service tier flex |", "conditional rate"],
    [huawei, "| Context of 32,000 tokens or more |", "| Context of 33,000 tokens or more |", "conditional rate"],
    [neon, "| Batch request |", "| Non-batch request |", "conditional rate"],
    [neon, " | 65,536 tokens | ", " | 65,537 tokens | ", "table"],
  ])("reads the Markdown cells for %s even with correct HTML (%s)", (ref, before, after, field) => {
    const { found } = changed(data, ref, () => {}, undefined, {
      ...data.options,
      markdown: (summary, served) => data.options.markdown(summary, served)!.replace(before, () => after),
    });
    expect(fields(found).some((item) => item.startsWith("Markdown " + field))).toBe(true);
  });

  it("rejects a schema-valid duplicate before the correct last reference meter", () => {
    const ref = "alibaba-coding-plan-cn/qwen3.5-plus";
    const { found } = changed(data, ref, (copy) => {
      const reference = copy.price?.reference;
      if (reference?.status !== "known" || !reference.other) throw new Error("expected API list rates");
      const rates = reference.other;
      const duplicate = structuredClone(rates.find((item) => item.meter === "text.reasoning_output")!);
      expect(duplicate.rates[0]!.value).toBe(2.4);
      duplicate.rates[0]!.value = 99;
      rates.unshift(duplicate);
      ReadingSchema.parse(copy);
    });
    expect(found).toContainEqual({ ref, quantity: "price", field: "price.reference.other text.reasoning_output (USD per 1000000 token) meter count", page: "1", api: "2" });
  });

  it.each([
    {
      ref: "huawei-maas/glm-5.1", rate: "1.1994", changed: "1.2994", figures: 19,
      field: 'rendered conditional rate "Context of 32,000 tokens or more" Input',
      times: ["2026-12-12T12:59:00Z", "2026-12-12T13:00:00Z", "2026-12-12T23:59:00Z", "2026-12-13T00:00:00Z"],
    },
  ])("detects a changed context rate for $ref inside and outside off-peak hours", ({ ref, rate, changed, figures, field, times }) => {
    const summary = data.summaries.get(ref)!;
    const served = reading(ref);
    const html = data.options.page(summary, served)!;
    const withheld = data.options.withheld.get(ref) ?? [];
    const mutated = html.replace(`$${rate}`, `$${changed}`);
    for (const at of times) {
      let count = 0;
      expect(renderedPriceDifferences(html, summary, served, withheld, at, () => void (count += 1)), at).toEqual([]);
      const found = renderedPriceDifferences(mutated, summary, served, withheld, at, () => {});
      expect(found, at).toEqual([{ field: expect.stringContaining(field), page: changed, api: rate }]);
      expect(count, at).toBe(figures);
    }
  });

  it("RRC-01: google/gemini-4-neon's standard batch output served as 15 instead of 7.5 passed the check of source and date, and fails this one, named", () => {
    const at = row(neon, batch);
    expect(reading(neon).price!.text![at]!.value!.output).toBe(7.5);
    const change = (copy: Reading) => void (copy.price!.text![at]!.value!.output = 15);
    // Before (the price's source and date alone): no difference, and the price counted the same.
    const before = changed(data, neon, change, undefined, {});
    expect(before.found).toEqual([]);
    expect(before.same.price).toBe(before.entries);
    // Now: the row, the request and the page's printed batch rate each name the 7.5 the page has and the 15 the API serves.
    const { found } = changed(data, neon, change);
    expect(found).toContainEqual({ ref: neon, quantity: "price", field: `price.text[${at}] {"service_tier":"standard","batch":true} output`, page: "7.5", api: "15" });
    expect(found).toContainEqual({ ref: neon, quantity: "price", field: 'request {"service_tier":"standard","batch":true,"region":"global","input_tokens":0,"cache_hint":"none"} text.output', page: "7.5", api: "15" });
    expect(found).toContainEqual({ ref: neon, quantity: "price", field: 'rendered conditional rate "Batch request" Output at {"service_tier":"standard","batch":true,"region":"global","input_tokens":0,"cache_hint":"none"}', page: "7.5", api: "15" });
    expect(found.every((item) => item.quantity === "price" && (item.page === "7.5" || item.page.startsWith("7.5")) && item.api === "15"), JSON.stringify(found)).toBe(true);
  });

  it("(a) a rule order changed: the same rows, another order", () => {
    const { found } = changed(data, neon, (copy) => {
      copy.price!.text!.reverse();
    });
    expect(found.find((item) => item.field === "price.text: rule order"), JSON.stringify(found)).toMatchObject({ quantity: "price" });
  });

  it("(b) a service tier's, a region's and a context threshold's rate", () => {
    const priority = row(neon, { service_tier: "priority", batch: false });
    const tier = changed(data, neon, (copy) => void (copy.price!.text![priority]!.value!.output = 30)).found;
    expect(tier).toContainEqual({ ref: neon, quantity: "price", field: `price.text[${priority}] {"service_tier":"priority","batch":false} output`, page: "27", api: "30" });
    expect(fields(tier)).toContain('request {"service_tier":"priority","batch":false,"region":"global","input_tokens":0,"cache_hint":"none"} text.output');

    const regionalPair = data.readings.flatMap((one) => one.readings.map((r) => [one.provider, r] as const)).find(([, one]) => !one.listing_only && one.access === "api" && (one.price?.text ?? []).some((item) => item.when.region !== undefined && item.when.region !== "global" && item.value?.input))!;
    const [regProv, regional] = regionalPair;
    const ref = `${regProv}/${regional.model}`;
    const at = regional.price!.text!.findIndex((item) => item.when.region !== undefined && item.when.region !== "global" && item.value?.input);
    const region = changed(data, ref, (copy) => void (copy.price!.text![at]!.value!.input! *= 3)).found;
    expect(fields(region)).toContain(`price.text[${at}] ${JSON.stringify(regional.price!.text![at]!.when)} input`);
    expect(fields(region).some((field) => field.startsWith("request ") && field.includes(`"region":${JSON.stringify(regional.price!.text![at]!.when.region)}`))).toBe(true);

    const tieredPair = data.readings.flatMap((one) => one.readings.map((r) => [one.provider, r] as const)).find(([, one]) => !one.listing_only && one.access === "api" && (one.price?.text ?? []).some((item) => item.when.context_tokens_gt !== undefined))!;
    const [tierProv, tiered] = tieredPair;
    const above = tiered.price!.text!.findIndex((item) => item.when.context_tokens_gt !== undefined);
    const threshold = tiered.price!.text![above]!.when.context_tokens_gt!;
    const moved = changed(data, `${tierProv}/${tiered.model}`, (copy) => void (copy.price!.text![above]!.when.context_tokens_gt = threshold + 100_000)).found;
    expect(moved).toContainEqual(expect.objectContaining({ field: `price.text[${above}] when`, api: expect.stringContaining(`"context_tokens_gt":${threshold + 100_000}`) }));
    expect(fields(moved).some((field) => field.startsWith("request ") && field.includes(`"input_tokens":${threshold + 1}`))).toBe(true);
  });

  it("(c) a billing, a reference and a withheld meter", () => {
    const billing = changed(data, neon, (copy) => void (copy.price!.billing = [{ when: {}, value: "included" }])).found;
    expect(billing).toContainEqual({ ref: neon, quantity: "price", field: "price.billing", page: "billing per_use", api: '"included"' });
    expect(fields(billing)).toContain("price.billing[0] {} (every request) value");

    expect(reading(claude).price?.reference).toMatchObject({ status: "known", ref: "anthropic/claude-opus-5-5" });
    const reference = changed(data, claude, (copy) => void (copy.price!.reference = { status: "known", ref: "anthropic/claude-sonnet-5-5" })).found;
    expect(fields(reference)).toEqual(expect.arrayContaining(["price.reference", "rendered reference"]));

    const heldPair = data.readings.flatMap((one) => one.readings.map((r) => [one.provider, r] as const)).find(([prov, one]) => !one.listing_only && (data.options.withheld.get(`${prov}/${one.model}`)?.length ?? 0) > 0 && (one.price?.other ?? []).some((meter) => meter.rates.some((item) => item.value === null)))!;
    const [heldProv, held] = heldPair;
    const ref = `${heldProv}/${held.model}`;
    const dropped = changed(data, ref, () => {}, undefined, { ...data.options, withheld: new Map(data.options.withheld).set(ref, []) }).found;
    expect(fields(dropped)).toContain("price.withheld");
    expect(dropped.some((item) => item.field?.startsWith("rule ") && item.api.startsWith("no withheld meter"))).toBe(true);
    // A figure the page cannot state served as a number: the meter the API withholds, priced.
    const meter = held.price!.other!.findIndex((item) => item.rates.some((rate) => rate.value === null));
    const priced = changed(data, ref, (copy) => void copy.price!.other![meter]!.rates.forEach((rate) => void (rate.value ??= 1))).found;
    expect(priced.some((item) => item.field?.startsWith("request ") && item.api === "1"), JSON.stringify(priced)).toBe(true);
  });

  it("(d) a cache read rate, a cache write rate and a cache write lifetime", () => {
    const standard = row(neon, { service_tier: "standard" });
    const read = changed(data, neon, (copy) => void (copy.price!.text![standard]!.value!.cache_read = 0.3)).found;
    expect(read).toContainEqual({ ref: neon, quantity: "price", field: `price.text[${standard}] {"service_tier":"standard"} cache_read`, page: "0.15", api: "0.3" });
    expect(fields(read)).toEqual(expect.arrayContaining(["rendered rates table Cache read / 1M tokens", 'request {"service_tier":"standard","batch":false,"region":"global","input_tokens":0,"cache_hint":"none"} text.cache_read']));

    const opus = "anthropic/claude-opus-5-5";
    const rows = reading(opus).price!.text!;
    const first = rows.findIndex((item) => item.value?.cache_write?.["1h"] !== undefined && item.value.cache_write["1h"] !== null);
    const hour = rows[first]!.value!.cache_write!["1h"]!;
    const write = changed(data, opus, (copy) => void (copy.price!.text![first]!.value!.cache_write!["1h"] = hour + 1)).found;
    expect(write).toContainEqual(expect.objectContaining({ field: `price.text[${first}] ${JSON.stringify(rows[first]!.when)} cache_write["1h"]`, page: String(hour), api: String(hour + 1) }));
    expect(fields(write).some((field) => field.startsWith("request ") && field.endsWith("text.cache_write (1h)"))).toBe(true);
    // The lifetime renamed: an hour's write price served as two hours'.
    const renamed = changed(data, opus, (copy) => void copy.price!.text!.forEach((item) => {
      if (!item.value?.cache_write || !Object.hasOwn(item.value.cache_write, "1h")) return;
      item.value.cache_write["2h"] = item.value.cache_write["1h"]!;
      delete item.value.cache_write["1h"];
    })).found;
    expect(fields(renamed)).toEqual(expect.arrayContaining([`price.text[${first}] ${JSON.stringify(rows[first]!.when)} cache_write["1h"]`, "rendered rates table Cache write (1 h lifetime) / 1M tokens"]));
  });

  it("(e) a figure the page prints that is not the API's: the price answer, the table of rates and a conditional rate", () => {
    const answer = changed(data, neon, () => {}, (summary) => void (summary.price_out = 16));
    expect(answer.found).toEqual(expect.arrayContaining([
      { ref: neon, quantity: "price", field: "rendered price tile output", page: "16", api: "15" },
      { ref: neon, quantity: "price", field: "rendered price answer output", page: "16", api: "15" },
    ]));
    expect(changed(data, neon, () => {}, (summary) => void (summary.price_out = 16), {}).found).toEqual([]);

    const table = changed(data, neon, () => {}, (summary) => void (summary.price_at_publication.rates.find((rate) => rate.meter === "text.input")!.amount = 4)).found;
    expect(table).toContainEqual({ ref: neon, quantity: "price", field: "rendered rates table Input / 1M tokens", page: "4", api: "3" });

    const line = changed(data, neon, () => {}, (summary) => {
      const rule = summary.pricing.rules!.find((one) => one.id === "cost.multipliers[2].factor.text")!;
      rule.resulting_rates!.find((rate) => rate.meter === "text.output")!.amount = 15;
    }).found;
    expect(line).toContainEqual({ ref: neon, quantity: "price", field: 'rendered conditional rate "Batch request" Output at {"service_tier":"standard","batch":true,"region":"global","input_tokens":0,"cache_hint":"none"}', page: "15", api: "7.5" });
  });
});
