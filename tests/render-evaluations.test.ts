import { describe, expect, it } from "vitest";
import { CACHE_AGES_S, type CacheFinding, type EntryCache, type LifetimeProof } from "../src/core/cache.ts";
import { buildIndex } from "../src/core/entries.ts";
import type { JsonObject } from "../src/core/merge.ts";
import { entryHtml } from "../src/core/render/entry.ts";
import { evaluationStrip } from "../src/core/render/row.ts";
import { proxyAskedText } from "../src/core/render/evaluations.ts";
import { runReasons } from "../src/core/render/run-reasons.ts";
import { resolve } from "../src/core/resolve.ts";
import type { EntryAccess } from "../src/core/safe.ts";
import { NS, UpstreamModel, type ModelExtension } from "../src/core/schema.ts";
import { lifetimeSafe } from "./helpers.ts";

import { CASES, K1_BETA, K1_NOBETA, cacheOf, count, run } from "./render-fixtures.ts";

describe("prompt caching on an entry page", () => {
  const { catalog } = resolve({
    upstream: { lab: { id: "lab", name: "Lab", models: { m: UpstreamModel.parse({ id: "m", name: "M" }) } } },
    additions: [], overrides: [], routes: {}, access: { default: "api", default_basis: "fixture", patterns: [], providers: {} }, upstreamDate: "2026-11-15",
  });
  const index = buildIndex(catalog, "fixture", "2026-11-15T00:00:00Z", "2026-11-15T00:00:00Z");
  const now = new Date("2026-11-15T00:00:00Z");
  /**
   * The access a fixture's record was built for (`cacheOf`): a login where an item of another kind than direct is pooled,
   * else an API key, as the safe lifetimes take it (tests/helpers.ts). The page pools with the same access.
   */
  const accessOf = (cache: EntryCache): EntryAccess =>
    cache.lifetime.lifetimes.some((item) => item.chosen && item.client_kind !== null && item.client_kind !== "direct") ? "subscription" : "api";
  /** The page of an entry whose cache record is `cache`, with the safe lifetimes the build makes of it, as the API has them. */
  const page = (cache: EntryCache, access: EntryAccess = accessOf(cache)): string => {
    const model = structuredClone(catalog.lab!.models.m!) as JsonObject;
    (model[NS] as unknown as ModelExtension).cache = cache;
    const safe = { ...index.entries[0]!.safe, ...lifetimeSafe(cache.lifetime, cache.evaluations, access) };
    return entryHtml({ summary: { ...index.entries[0]!, access, safe, cache_lifetime: cache.lifetime, evaluation_count: cache.evaluations.length }, provider: index.providers[0]!, model, today: { date: now, stale_after_days: 90 }, cache_ages_s: CACHE_AGES_S });
  };
  const section = (html: string): string => html.slice(html.indexOf('<h2 id="cache">'), html.indexOf("<h3>Cache modes</h3>"));
  const tiles = (html: string): string => html.slice(html.indexOf('<div class="tiles'), html.indexOf("</div>\n\n<section"));
  const text = (html: string): string => html.replace(/<div class="warn-tip"[\s\S]*?<\/div>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  /** The page without the origin of each value (its line in a tile, its Source cell in a row). */
  const bare = (html: string): string => html.replace(/<div class="origin-line[^"]*"[^>]*>[\s\S]*?<\/div>/g, "").replace(/<td class="origin-cell[\s\S]*?<\/td>/g, "");
  /** The two rows of the topic's table, as text, with their Source cells. */
  const sourced = (html: string): string => text(section(html).slice(0, section(html).indexOf("<h3>Cache evaluations</h3>")));
  /** The two rows of the topic's table, as text, the values alone. */
  const rows = (html: string): string => sourced(bare(html));
  /** The rows of the table of evaluations: one item or one profile, its cells as text. */
  const bodies = (html: string): string[] => [...section(html).matchAll(/<tbody class="([^"]+)">([\s\S]*?)<\/tbody>/g)].map((match) => `${match[1]}: ${text(match[2]!)}`);

  it("gives the two lifetimes in their tiles and their rows: the safe value, and beside it its source and date", () => {
    expect(text(tiles(bare(page(CASES.opus))))).toContain("Cache lifetime, short 5 min Cache lifetime, long 1 h");
    expect(rows(page(CASES.opus))).toBe("Prompt caching Lifetime Value Source Cache lifetime, short Without asking for a lifetime, or with the shortest one 5 min Cache lifetime, long When the request asks for a longer lifetime 1 h");
    expect(text(tiles(bare(page(CASES.flash))))).toContain("Cache lifetime, short No safe lifetime Cache lifetime, long Unknown");
    expect(text(tiles(bare(page(CASES.unknown))))).toContain("Cache lifetime, short Unknown Cache lifetime, long Unknown");
    // The source of each lifetime is the published `source` and `date` of its safe value, in the tile and in the row.
    expect(text(tiles(page(CASES.flash)))).toMatch(/Cache lifetime, short No safe lifetime Measured · \d{4}-\d\d-\d\d Cache lifetime, long Unknown —/);
    expect(sourced(page(CASES.flash))).toMatch(/No safe lifetime Measured · \d{4}-\d\d-\d\d Measured /);
    expect(text(tiles(page(CASES.unknown)))).toContain("Cache lifetime, short Unknown — Cache lifetime, long Unknown —");
    for (const cache of Object.values(CASES)) {
      const html = page(cache);
      const safe = lifetimeSafe(cache.lifetime, cache.evaluations, accessOf(cache)).cache_short;
      if (safe.source === null) expect(text(tiles(html)), JSON.stringify(cache.lifetime.short)).toMatch(/Cache lifetime, short \S+(?: \S+)? —/);
      else expect(sourced(html), JSON.stringify(cache.lifetime.short)).toContain(`${safe.source === "measured" ? "Measured" : safe.source} · ${safe.date}`);
    }
  });

  it("warns on the row and the tile where the sources disagree, and nowhere else", () => {
    // flash: 5 minutes documented, a miss at 2.5 minutes measured directly.
    const html = page(CASES.flash);
    expect(count(html, 'popovertarget="warn-tile-cache_short"')).toBe(1);
    expect(count(html, 'popovertarget="warn-row-cache_short"')).toBe(1);
    expect(count(html, 'class="warn-sign"')).toBe(2);
    // opus: the measurement and models.dev agree on both.
    expect(page(CASES.opus)).not.toContain("warn-sign");
  });

  it("says first, in each retention's band, what its value rests on: what the checks did, who measured it and when", () => {
    // anthropic/claude-opus-5-5, long: measured directly through the hour, a miss at 65 minutes. Short: nothing measured.
    const opus = bodies(page(CASES.opus));
    expect(opus[0]).toBe("profile: Short retention No evaluation");
    expect(opus[1]).toBe("profile: Long retention Every check hit up to 1 h (4/4 through 3600s, 100%). The first miss came at 1 h 5 min. (4/7 across all ages) Measured · Requests sent through direct · 2026-11-17 3 clients and settings");
    // meta-subscription/muse-wonder-1.0, a login: the three clients pool; the vendor's own client never hit, the immediate
    // re-send included, and no pooled age keeps 80 % of its checks hitting from there on. Long, 4 h.
    const wonder = bodies(page(CASES.wonder));
    expect(wonder[0]).toBe("profile: Short retention A check missed when the prompt was sent again at once. Measured · pooled over 3 evaluations from 3 clients · 2026-11-04 3 clients and settings");
    expect(wonder[4]).toBe("profile: Long retention Every check hit up to 4 h (4/4 through 14400s, 100%). The first miss came at 12 h. (4/10 across all ages) Measured · Requests sent through agent+cliproxyapi · 2026-11-04 1 client and setting");
    // A control that hit and a miss at the youngest tested age; and a run in which no check missed.
    expect(bodies(page(CASES.flash))[0]).toBe("profile: Short retention Cache warmed immediately, but already missed at 2.5 min (safe lifetime under 2.5 min). Measured · Requests sent through direct · 2026-11-04 1 client and setting");
    const held = cacheOf(undefined, [run("lab-direct/H1", "direct", "short", [[0, 1, 1], [150, 3, 3], [300, 3, 3]])]);
    expect(bodies(page(held))[0]).toBe("profile: Short retention Every check hit up to 5 min (7/7 through 300s, 100%). No check missed. Measured · Requests sent through direct · 2026-11-04 1 client and setting");
    // An API-key entry evaluated through the proxy only: its value is the documented one, and the band says that none counts.
    const proxied = bodies(page(cacheOf({ explicit: { ttl: ["5m", "1h"] } }, [K1_BETA, K1_NOBETA])));
    expect(proxied[1]).toBe("profile: Long retention No evaluation sets the value: on an API-key entry only requests sent straight to the provider do, and none was made 2 clients and settings");
    expect(proxied[2]).toMatch(/^item measured not-counted: 10 min .* Requests sent through cliproxyapi · format messages, ttl 1h, beta extended-cache-ttl-2025-04-11 For comparison The value above comes from models\.dev Sent /);
    // The band is the measured statement of the safe value and nothing of its own: the line its warning prints.
    const safe = lifetimeSafe(CASES.opus.lifetime, CASES.opus.evaluations).cache_long;
    expect(safe.sources.find((item) => item.source === "measured")).toMatchObject({ value: 3600, below: 3900, client_label: "Requests sent through direct", date: "2026-11-17" });
  });

  it("lists the lifetime each client held on one short row, those pooled into the value marked Counts, the others For comparison with why and what sets it instead; no documented lifetime", () => {
    // anthropic/claude-opus-5-5, an API-key entry: requests straight to the provider count; the proxy's do not.
    const opus = bodies(page(CASES.opus));
    // K1-beta and K1-nobeta are two settings of the proxy (with and without the beta header): two rows, each named by its setting.
    expect(opus.map((body) => body.split(":")[0])).toEqual(["profile", "profile", "item measured counted", "item measured not-counted", "item measured not-counted"]);
    expect(opus[2]).toMatch(/^item measured counted: 1 h 2026-11-17 Requests sent through direct Counts Sent cache_control\.ttl=1h · First miss 1 h 5 min · 4 of 7 checks hit 1 evaluation · raw result /);
    // Each chip says what it means in its title: Counts is in the pool; For comparison names why it is not.
    const html = section(page(CASES.opus));
    expect(count(html, '<span class="chip counted" title="One of the evaluations the value is pooled from.">Counts</span>')).toBe(1);
    expect(count(html, '<span class="chip not-counted" title="Shown for comparison, not pooled into the value: not sent straight to the provider.">For comparison</span>')).toBe(2);
    expect(html).not.toMatch(/Sets the value|Counts too/);
    expect(opus[3]).toMatch(/^item measured not-counted: 10 min 2026-11-04 Requests sent through cliproxyapi · format messages, ttl 1h, beta extended-cache-ttl-2025-04-11 For comparison The value above comes from Requests sent through direct Sent cache_control\.ttl=1h · First miss 30 min · 6 of 10 checks hit 1 evaluation · raw result /);
    expect(opus[4]).toMatch(/^item measured not-counted: 30 min 2026-11-04 Requests sent through cliproxyapi · format messages, ttl 1h For comparison The value above comes from Requests sent through direct Sent cache_control\.ttl=1h · First miss 1 h 5 min · 7 of 10 checks hit 1 evaluation · raw result /);
    // The row in sight is the lifetime's first: what it was tested from, the ages without a column and the notes are under it.
    // Its cells apart (a dot is an age not checked), the row is: the lifetime, its date, the client, the mark, one line of facts, what it opens.
    const first = (html: string, item: string, client = ""): string => text(section(html).split(`<tbody class="${item}">`).slice(1).find((part) => part.includes(client))!.split("</tr>")[0]!.replace(/<td class="heat[\s\S]*$/, ""));
    expect(first(page(CASES.opusPair), "item measured not-counted")).toBe("10 min 2026-11-04 Requests sent through cliproxyapi For comparison The value above comes from Requests sent through direct Sent cache_control.ttl=1h · First miss 30 min · 13 of 20 checks hit 2 evaluations · raw results");
    expect(first(page(CASES.wonder), "item measured counted", "muse-code")).toBe("No safe lifetime 2026-11-04 Requests sent through muse-code Counts First miss at once · 0 of 7 checks hit 1 evaluation · note and raw result");
    expect(section(page(CASES.opus))).not.toMatch(/item documented|Safe lifetime|Documentation (not )?contradicted|class="basis/);
  });

  it("gives each client its own lifetime; on a login every kind of client is pooled; a note is under its evaluation, out of the row", () => {
    const rows = bodies(page(CASES.wonder));
    expect(rows.map((body) => body.split(":")[0])).toEqual(["profile", "item measured counted", "item measured counted", "item measured counted", "profile", "item measured counted"]);
    // The short rows by client: on a login the three are pooled, each keeps its own lifetime.
    const short = (client: string): string => rows.slice(1, 4).find((row) => row.includes(`Requests sent through ${client} Counts`))!;
    expect(short("muse-code")).toMatch(/^item measured counted: No safe lifetime .* Requests sent through muse-code Counts First miss at once · 0 of 7 checks hit 1 evaluation · note and raw result .* Note Muse Code caches its own system prompt but never the conversation$/);
    expect(short("agent+cliproxyapi")).toMatch(/^item measured counted: 2 h .* Requests sent through agent\+cliproxyapi Counts No miss · 7 of 7 checks hit 1 evaluation · raw result /);
    expect(short("cliproxyapi")).toMatch(/^item measured counted: 10 min .* Requests sent through cliproxyapi Counts /);
    expect(rows.join(" ")).not.toContain("For comparison");
    expect(rows[5]).toMatch(/^item measured counted: 4 h .* Counts Sent prompt_cache_retention=24h · First miss 12 h · 4 of 10 checks hit 1 evaluation · note and raw result .* Tested from 4 h meta-24h-2026-11-10\/M2 .* Raw result .* Note No age under 4 h was tested in this run$/);
    // The note is on a row of its own, after its evaluation's row: reachable, and not in the lifetime's row.
    const item = section(page(CASES.wonder)).split('<tbody class="item measured counted">').map((part) => part.split("</tbody>")[0]!).find((part) => part.includes("muse-code"))!;
    expect(item.indexOf('<tr class="run">')).toBeLessThan(item.indexOf("Muse Code caches its own"));
    expect(item).toContain(`<tr class="run-text"><td colspan="${2 + 1 + CACHE_AGES_S.length}"><p class="run-note"><b>Note</b> Muse Code caches its own system prompt but never the conversation</p></td></tr>`);
    expect(count(section(page(CASES.wonder)), '<tr class="run-text">')).toBe(2);
  });

  it("opens from a lifetime onto the rest: what it was tested from, the ages without a column, then each evaluation with its setting, date, raw result and own results by age", () => {
    const item = section(page(CASES.opusPair)).split('<tbody class="item measured not-counted">')[1]!.split("</tbody>")[0]!;
    expect(count(item, '<details class="runs"><summary>2 evaluations · raw results</summary></details>')).toBe(1);
    // Every row under the first is one the open lifetime shows: the styles hide these three kinds until then.
    expect([...item.matchAll(/<tr( class="([^"]+)")?>/g)].map((match) => match[2] ?? "")).toEqual(["", "run-more", "run", "run"]);
    expect(text(item.split('<tr class="run-more">')[1]!.split("</tr>")[0]!)).toBe("Tested from 10 min · Also checked: 1 h 5 min 0% (0/6)");
    const runs = item.split('<tr class="run">').slice(1);
    expect(runs).toHaveLength(2);
    expect(text(runs[0]!)).toContain("cpa-8.0.53/K1-beta 2026-11-04 Lab API key · Versions not recorded · Prompt size not established · format=messages, ttl=1h, beta=extended-cache-ttl-2025-04-11 · Also checked: 1 h 5 min 0% (0/3) Raw result");
    expect(runs[0]).toContain('<a href="https://example.com/results/cpa-8.0.53/K1-beta.json" rel="noopener">Raw result</a>');
    expect(text(runs[1]!)).toContain("cpa-8.0.53/K1-nobeta 2026-11-04 Lab API key · Versions not recorded · Prompt size not established · format=messages, ttl=1h, beta=extended-cache-ttl-2025-04-11");
    // A lifetime whose requests asked for none says so there.
    const wonder = section(page(CASES.wonder)).split('<tbody class="item measured counted">')[1]!;
    expect(text(wonder.split('<tr class="run-more">')[1]!.split("</tr>")[0]!)).toBe("No lifetime asked for · Tested from 2.5 min");
  });

  it("says under the answer, in the file's words, that the vendor's own client measured nothing, and which lifetime the provider serves, each with its runs (1.14.0)", () => {
    const findingRun = (id: string, date: string, client: string, client_label: string) => ({ id, date, client, client_label, source: `https://example.com/raw/${id}.jsonl` });
    // devin/gpt-6-1-terra: the Devin CLI reported no cached token on any reply; Pi through Provimux sets the value.
    const pi = run("harness-2026-11-07/H10", "agent+cliproxyapi", "short", [[0, 1, 1], [300, 2, 2], [1800, 2, 2], [2700, 0, 2]], { date: "2026-11-07" });
    const silent: CacheFinding = {
      kind: "no_cached_tokens", retention_profile: "short", text: "The Devin CLI reported no cached tokens", lifetime_s: null, client: "devin-cli", client_label: "The Devin CLI",
      runs: [findingRun("own-clients-2026-11-10/DV5", "2026-11-10", "devin-cli", "The Devin CLI"), findingRun("harness-2026-11-07/H9", "2026-11-07", "devin-cli", "The Devin CLI")],
    };
    const gpt = page({ ...cacheOf(undefined, [pi], "subscription"), findings: [silent] });
    const gptRows = bodies(section(gpt));
    expect(gptRows[0]).toBe("profile: Short retention Every check hit up to 30 min (5/5 through 1800s, 100%). The first miss came at 45 min. (5/7 across all ages) Measured · Requests sent through agent+cliproxyapi · 2026-11-07 The Devin CLI reported no cached tokens on any reply: its 2 runs measured nothing, and it sets no value. Runs: own-clients-2026-11-10/DV5 2026-11-10 · harness-2026-11-07/H9 2026-11-07 1 client and setting");
    expect(gptRows[2]).toBe("profile: Long retention No evaluation");
    // The rows stay as they were: Pi's counts; the runs that measured nothing are no row, each a link to its raw result.
    expect(gptRows[1]).toMatch(/^item measured counted: 30 min .* Requests sent through agent\+cliproxyapi Counts /);
    expect(gptRows).toHaveLength(3);
    expect(gpt).toContain('<a href="https://example.com/raw/harness-2026-11-07/H9.jsonl" rel="noopener" title="The raw result of harness-2026-11-07/H9."><code>harness-2026-11-07/H9</code></a>');
    // One run: said in the singular.
    expect(text(section(page({ ...cacheOf(undefined, [pi], "subscription"), findings: [{ ...silent, runs: silent.runs.slice(1) }] })))).toContain("The Devin CLI reported no cached tokens on any reply: its run measured nothing, and it sets no value. Run: harness-2026-11-07/H9 2026-11-07");
    // devin/claude-opus-5-5: Devin serves the 5-minute cache, shown by the runs of both clients.
    const own = run("own-clients-2026-11-10/DV1", "muse-code", "short", [[0, 1, 1], [150, 3, 3], [300, 2, 3], [450, 0, 3]], { date: "2026-11-10" });
    const h8 = run("harness-2026-11-07/H8", "agent+cliproxyapi", "short", [[0, 1, 1], [300, 2, 2], [1800, 0, 2]], { date: "2026-11-07" });
    const served: CacheFinding = {
      kind: "served_lifetime", retention_profile: "short", text: "Devin serves the 5-minute cache", lifetime_s: 300, client: null, client_label: null,
      runs: [findingRun("own-clients-2026-11-10/DV1", "2026-11-10", "devin-cli", "The Devin CLI"), findingRun("harness-2026-11-07/H8", "2026-11-07", "agent+cliproxyapi", "Pi with pi-provimux, through Provimux")],
    };
    const opus = bodies(section(page({ ...cacheOf(undefined, [own, h8], "subscription"), findings: [served] })));
    // A login: the two clients pool, 9 of their 10 checks hit up to 5 min.
    expect(opus[0]).toBe("profile: Short retention 9/10 through 300s, 90%, pooled over 2 evaluations. Every check hit up to 2.5 min. How the pooled lifetime is worked out (9/15 across all ages) Measured · pooled over 2 evaluations from 2 clients · 2026-11-10 Devin serves the 5-minute cache. Shown by 2 evaluations: own-clients-2026-11-10/DV1 2026-11-10 · harness-2026-11-07/H8 2026-11-07 2 clients and settings");
    expect(opus.map((body) => body.split(":")[0])).toEqual(["profile", "item measured counted", "item measured counted", "profile"]);
    // A finding of a profile with no evaluation is said under "No evaluation"; none, and the band is as before.
    expect(bodies(section(page({ ...cacheOf(undefined), findings: [served] })))[0]).toBe("profile: Short retention No evaluation Devin serves the 5-minute cache. Shown by 2 evaluations: own-clients-2026-11-10/DV1 2026-11-10 · harness-2026-11-07/H8 2026-11-07");
    expect(bodies(section(page(cacheOf(undefined))))[0]).toBe("profile: Short retention No evaluation");
  });

  it("says on one line per lifetime asked whether it is proven, and which clients it lacks where it is not; each evaluation's row gives its prompt size (1.29.0)", () => {
    const pi = run("parity/pi", "pi", "short", [[0, 1, 1], [1500, 4, 4], [1800, 4, 4], [2100, 0, 4]], { prompt_tokens: 24012, proof: { met: false, reasons: ["ages_jump: nothing checked from 5m to 30m", "client_missing: no run through pi+cliproxyapi meets the bar"] } });
    const opus = run("parity/own", "claude-code", "long", [[0, 1, 1], [3300, 4, 4], [3600, 4, 4], [3900, 0, 4]], { parameter: "cache_control.ttl", value: "1h", request_settings: { ttl: "1h" }, proof: { met: true, reasons: [] } });
    const cache = cacheOf(undefined, [pi, opus], "subscription");
    const client = (id: string, label: string) => ({ client: id, client_label: label });
    const proofs: LifetimeProof[] = [
      {
        retention_profile: "short", route: "lab-api", route_label: "Lab API key", parameter: null, value: null, met: false, met_by: [],
        clients_present: [client("pi", "Pi, straight to the provider")], clients_missing: [client("agent+cliproxyapi", "Pi with pi-provimux, through Provimux"), client("codex-cli", "OpenAI's Codex CLI")],
        not_applicable: [{ ...client("devin-cli", "The Devin CLI"), why: "the Devin CLI reports no cached tokens on GPT models" }],
        evaluation_ids: ["parity/pi"],
      },
      {
        retention_profile: "long", route: "lab-api", route_label: "Lab API key", parameter: "cache_control.ttl", value: "1h", met: true, met_by: ["parity/own"],
        clients_present: [client("claude-code", "Anthropic's Claude Code"), client("pi", "Pi, straight to the provider"), client("agent+cliproxyapi", "Pi with pi-provimux, through Provimux")], clients_missing: [], not_applicable: [], evaluation_ids: ["parity/own"],
      },
    ];
    const html = page({ ...cache, lifetime: { ...cache.lifetime, proofs } });
    const rows = bodies(section(html));
    // The lifetime's line says the verdict and the clients alone: what one run lacks is on that run.
    expect(rows[0]).toContain("Not proven yet · Default lifetime (none requested): no measurement through Pi via Provimux and the Codex CLI meets the proof bar yet. Not required through the Devin CLI: the Devin CLI reports no cached tokens on GPT models.");
    expect(rows[0]).not.toContain("5 min to 30 min");
    const long = rows.find((row) => row.startsWith("profile: Long retention"))!;
    expect(long).toContain("Proven · Requested lifetime 1 h: measurements through Claude Code, Pi and Pi via Provimux meet the proof bar .");
    expect(section(html)).toContain('<div class="proof-line"><span class="proof-mark proven">Proven</span> · Requested lifetime 1 h: measurements through Claude Code, Pi and Pi via Provimux meet the <a href="/docs/methodology/#proven">proof bar</a>.</div>');
    expect(count(section(html), 'class="proof-line"')).toBe(2);
    // The bar is named on each line as a link to the methodology, which says what it is; no hover text says it again.
    expect(count(section(html), '<a href="/docs/methodology/#proven">proof bar</a>')).toBe(2);
    expect(section(html)).toContain('<div class="proof-line"><span class="proof-mark unproven">Not proven yet</span> · Default lifetime (none requested): no measurement through');
    expect(section(html)).not.toMatch(/class="proof-line" title=/);
    // Each evaluation's row gives its own label and reasons, never the client the lifetime lacks.
    expect(text(section(html))).toContain("parity/pi 2026-11-04 Below the proof bar : nothing checked from 5 min to 30 min Lab API key · Versions not recorded · 24,012-token prompt");
    expect(text(section(html))).toContain("parity/own 2026-11-04 Meets the proof bar Lab API key · Versions not recorded · Prompt size not established · ttl=1h");
    // Without proofs (a measurements file that states none), no line and no label.
    const bare = cacheOf(undefined, [{ ...pi, proof: null }, { ...opus, proof: null }], "subscription");
    expect(count(section(page(bare)), 'class="proof-line"')).toBe(0);
    expect(count(section(page(bare)), 'class="run-proof"')).toBe(0);
  });

  it("gives each run its own label under a proven lifetime, and its own reasons in plain words: a size not established or above the bar, a cold control, its own replacement", () => {
    const met = run("parity/fable-gw", "agent+cliproxyapi", "long", [[0, 1, 1], [3600, 4, 4], [3900, 0, 4]], { date: "2026-11-29", parameter: "cache_control.ttl", value: "1h", proof: { met: true, reasons: [] } });
    // claude-subscription/claude-fable-5-2's F1 as groundtruth labels it.
    const f1 = run("agent-gateway-2026-11-27/F1", "agent+cliproxyapi", "long", [[0, 1, 1], [3600, 2, 2]], { date: "2026-11-27", parameter: "cache_control.ttl", value: "1h", proof: { met: false, reasons: ["old_gateway: through Provimux 8.1.7-pmx.3, older than 8.1.8", "size_below_realistic: 7,062 tokens, the bar is 32,000 within 3%", "documented_age_unchecked: 1h"] } });
    const g2 = run("gpt6/G2", "agent+cliproxyapi", "short", [[0, 1, 1], [300, 4, 4], [600, 0, 4]], { proof: { met: false, reasons: [
      "stale: measured on 2026-11-11, before 2026-11-24; parity-2026-12-02-codex/luna-gw replaces it",
      "size_above_realistic: 35,000 tokens, the bar is 24,000 within 3%",
      "stopped_at_cold_control: its control did not meet the warm threshold, so it ended there and primed no sample",
      "size_not_established: the run records its control's priming at 4,328 tokens; not its samples' primings",
      "before_2026-11-24: measured on 2026-11-11",
      "client_missing: no run through pi meets the bar",
    ] } });
    // A run that meets the bar by itself on a value that lacks a client: no reason of its own, and no client named.
    const cx = run("own-clients/CX1", "codex-cli", "short", [[0, 1, 1], [300, 4, 4], [600, 0, 4]], { proof: { met: false, reasons: ["client_missing: no run through pi meets the bar"] } });
    const html = section(page(cacheOf(undefined, [met, f1, g2, cx], "subscription")));
    expect(text(html)).toContain("parity/fable-gw 2026-11-29 Meets the proof bar");
    expect(text(html)).toContain("agent-gateway-2026-11-27/F1 2026-11-27 Below the proof bar : through a gateway older than Provimux 8.1.8, prompt smaller than the required 32,000 tokens, 1 h not checked");
    expect(text(html)).toContain("gpt6/G2 2026-11-04 Below the proof bar : measured before 24 November 2026, prompt size could not be confirmed, prompt larger than the required 24,000 tokens, the immediate re-send missed, so no sample started from a warm cache, replaced by the newer run parity-2026-12-02-codex/luna-gw");
    expect(text(html)).toContain("own-clients/CX1 2026-11-04 Below the proof bar : This run is good on its own. The lifetime stays unproven until every required client has a run like it.");
    expect(html).not.toMatch(/run-proof[^]*?through Pi[,.<]/);
  });

  it("says where the proxy, not the client, asked for the lifetime: its own lifetime, apart from the one the client asked for", () => {
    // claude-subscription/claude-fable-5-2 as filed on 2026-11-29: LF1 sent no ttl and Provimux asked for the hour; LF2 sent it.
    const settings = { format: "messages", ttl: "1h" };
    // Its setting is what reached the provider and what the proxy added of it (groundtruth's setting_id), so it is not LF2's.
    const lf1 = run("logins-2026-11-17/LF1", "cliproxyapi", "long", [[0, 1, 1], [3600, 3, 3], [3900, 0, 3]], { parameter: "cache_control.ttl", value: "1h", asked_by: "proxy", request_settings: settings, added_by_proxy: { ttl: "1h" } });
    const lf2 = run("logins-2026-11-17/LF2", "cliproxyapi", "long", [[0, 1, 1], [3600, 3, 3], [3900, 0, 3]], { parameter: "cache_control.ttl", value: "1h", asked_by: "client", request_settings: settings });
    const html = section(page(cacheOf(undefined, [lf1, lf2], "subscription")));
    const rows = bodies(html);
    expect(rows.map((body) => body.split(":")[0])).toEqual(["profile", "profile", "item measured counted", "item measured counted"]);
    expect(rows[2]).toMatch(/^item measured counted: 1 h .* Counts Sent cache_control\.ttl=1h · First miss 1 h 5 min/);
    expect(rows[3]).toMatch(/^item measured counted: 1 h .* Counts Provimux asked for 1 h: cache_control\.ttl=1h · First miss 1 h 5 min/);
    expect(rows[3]).toContain("logins-2026-11-17/LF1 2026-11-04 Lab API key · Versions not recorded · Prompt size not established · format=messages, ttl=1h · Provimux asked for 1 h");
    expect(html).toContain('<span title="The client sent no lifetime; Provimux, which the requests went through, asked the provider for this one.');
    expect(rows[2]).not.toContain("Provimux asked");
    expect(proxyAskedText({ parameter: "prompt_cache_retention", value: "24h", asked_by: "proxy" })).toBe("Provimux asked for 24 h");
    expect(proxyAskedText({ parameter: "cache_control.ttl", value: "1h", asked_by: "client" })).toBeNull();
    expect(proxyAskedText({ parameter: null, value: null, asked_by: null })).toBeNull();
  });

  // The words of groundtruth's counting rules (its docs/counting-rules.md, section 5): every one from a field.
  describe("what the counting rules decide, in fixed words", () => {
    const own = { client_kind: "own_client" as const };
    const low = { reasoning: "low" };
    // openai-codex/gpt-6.1-sol: CX3 of 2026-11-24 is held back; H1 of 2026-11-07, of the same setting, stands.
    const H1 = run("harness-2026-11-07/H1", "codex-cli", "short", [[0, 1, 1], [300, 3, 3], [900, 2, 3], [1800, 3, 3]], { ...own, date: "2026-11-07", request_settings: low });
    const CX3 = run("own-clients-2026-11-24/CX3", "codex-cli", "short", [[0, 1, 1], [150, 1, 1], [300, 1, 1], [450, 1, 1], [600, 1, 3]], { ...own, date: "2026-11-24", request_settings: low });

    it("holds an evaluation back with its reason, pools the older one that stands, and says so under its date", () => {
      expect(CX3).toMatchObject({ counts: false, stands: false, why_not: "thin", thin_ages_s: [150, 300, 450] });
      const html = section(page(cacheOf(undefined, [CX3, H1], "subscription")));
      const rows = bodies(html);
      // H1 alone is pooled: 9 of its 10 checks hit up to 30 min, every one up to 5 min; its own lifetime stays 5 min.
      expect(rows[0]).toBe("profile: Short retention 9/10 through 1800s, 90%, pooled over 1 evaluation. Every check hit up to 5 min. How the pooled lifetime is worked out Measured · Requests sent through codex-cli · 2026-11-07 1 client and setting");
      expect(html).toContain('pooled over 1 evaluation. Every check hit up to 5 min. <a href="/docs/methodology/#pooled-lifetime">How the pooled lifetime is worked out</a></div>');
      expect(rows[1]).toMatch(/^item measured counted: 5 min 2026-11-07 A newer evaluation of 2026-11-24 is held back\. Requests sent through codex-cli Counts /);
      // The evaluation held back is under Other evaluations, with its results, and says why: Held back, never Not counted.
      const others = html.split('<tbody class="item others">')[1]!.split("</tbody>")[0]!;
      expect(text(others)).toContain("own-clients-2026-11-24/CX3 2026-11-24 Held back: only one check was on time at 2.5 min, 5 min and 7.5 min. One check per age is not enough.");
      expect(html).not.toContain("Not counted");
    });

    it("says in the band that a client's only evaluation of a setting is held back", () => {
      const rows = bodies(page(cacheOf(undefined, [CX3], "subscription")));
      expect(rows[0]).toBe("profile: Short retention Requests sent through codex-cli was evaluated on 2026-11-24 and is held back: one check per age is not enough.");
    });

    it("gives each setting of a client its own row, named by its setting, and says which one the value is the lowest of", () => {
      const N1c = run("devin-cache-investigation-2026-11-09/N1c", "devin-cli", "short", [[0, 0, 1], [120, 0, 2]], { ...own, date: "2026-11-09", request_settings: { reasoning: "medium" } });
      const DV11 = run("own-clients-2026-11-23/DV11", "devin-cli", "short", [[0, 1, 1], [150, 3, 3], [300, 3, 3]], { ...own, date: "2026-11-23", request_settings: { reasoning: "none" } });
      const rows = bodies(page(cacheOf(undefined, [N1c, DV11], "subscription")));
      expect(rows[0]).toBe("profile: Short retention A check missed when the prompt was sent again at once. The lowest of 2 settings: reasoning medium. Measured · Requests sent through devin-cli · 2026-11-09 2 clients and settings");
      const labels = rows.filter((row) => row.startsWith("item")).map((row) => row.match(/Requests sent through devin-cli · (reasoning \w+)/)?.[1]).sort();
      expect(labels).toEqual(["reasoning medium", "reasoning none"]);
      // One setting of a client: its row names no setting.
      expect(bodies(page(cacheOf(undefined, [DV11], "subscription")))[1]).not.toContain("· reasoning none");
    });

    it("says under a lifetime which ages were not checked: a jump, a documented lifetime, thin ages after the value", () => {
      // meta-subscription/muse-spark-1.3, long: M3 checked nothing between 5 min and 1 h; LM2 held to 10 min, missed at 15.
      const asked = { parameter: "prompt_cache_retention", value: "24h", asked_by: "proxy" as const, request_settings: { prompt_cache_retention: "24h" } };
      const M3 = run("meta-24h-2026-11-10/M3", "agent+cliproxyapi", "long", [[0, 1, 1], [300, 3, 3], [3600, 0, 3]], { ...asked, date: "2026-11-10" });
      const LM2 = run("logins-2026-11-17/LM2", "cliproxyapi", "long", [[0, 1, 1], [150, 3, 3], [300, 3, 3], [600, 3, 3], [900, 2, 3]], { ...asked, date: "2026-11-17" });
      const spark = bodies(page(cacheOf(undefined, [M3, LM2], "subscription")));
      // M3 and LM2 asked for the same, so they pool: the band's sentence is the pool's, every check hit up to 10 min and the
      // first miss at 15 min, from two clients; each row keeps its own lifetime.
      expect(spark[1]).toBe("profile: Long retention Every check hit up to 10 min (14/14 through 600s, 100%). The first miss came at 15 min. (16/20 across all ages) Measured · pooled over 2 evaluations from 2 clients · 2026-11-17 2 clients and settings");
      const m3 = spark.find((row) => row.includes("Requests sent through agent+cliproxyapi Counts"))!;
      expect(m3).toContain("Nothing was checked between 5 min and 1 h.");
      expect(spark.find((row) => row.includes("Requests sent through cliproxyapi"))).not.toContain("Nothing was checked");
      // A documented lifetime not checked, and an age after the value with a single check.
      const F1 = run("agent-gateway-2026-11-27/F1", "direct", "short", [[0, 1, 1], [300, 3, 3], [450, 1, 1], [7200, 0, 3]], { unchecked_documented_age_s: 3600 });
      expect(F1).toMatchObject({ lifetime_s: 300, thin_ages_s: [450], unchecked_between_s: null });
      const row = bodies(page(cacheOf(undefined, [F1])))[1]!;
      expect(row).toContain("7.5 min had one on-time check, which is not enough to count. 1 h was not checked.");
    });
  });

  it("tells settings apart by groundtruth's setting_id, the proxy's additions included, and pools them by what reached the provider: Claude Haiku 5.5's 1 h band", () => {
    // claude-subscription/claude-haiku-5-5: CS7 sent no ttl and Provimux added the hour; CS8 sent it. The same fields reach
    // the provider: two settings (setting_id) and two rows, but one pool, so the band names no setting.
    const settings = { format: "messages", ttl: "1h" };
    const ages: [number, number, number][] = [[0, 1, 1], [150, 3, 3], [300, 3, 3], [900, 3, 3], [1800, 3, 3], [3600, 3, 3], [3900, 0, 3]];
    const long = { parameter: "cache_control.ttl", value: "1h", request_settings: settings, date: "2026-11-16" };
    const cs7 = run("claude-login-2026-11-16/CS7", "cliproxyapi", "long", ages, { ...long, asked_by: "proxy", added_by_proxy: { ttl: "1h" } });
    const cs8 = run("claude-login-2026-11-16/CS8", "cliproxyapi", "long", ages, { ...long, asked_by: "client" });
    expect(cs7.setting_id).not.toBe(cs8.setting_id);
    expect(cs7.setting_id).toBe("5fd05c30f2cd");
    expect(cs8.setting_id).toBe("7d97b041dd0d");
    const cache = cacheOf(undefined, [cs7, cs8], "subscription");
    expect(cache.lifetime.lifetimes.map((item) => [item.evaluation_ids, item.request_settings, item.added_by_proxy])).toEqual([
      [["claude-login-2026-11-16/CS8"], settings, {}],
      [["claude-login-2026-11-16/CS7"], settings, { ttl: "1h" }],
    ]);
    const rows = bodies(page(cache));
    expect(rows[1]).toBe("profile: Long retention Every check hit up to 1 h (32/32 through 3600s, 100%). The first miss came at 1 h 5 min. (32/38 across all ages) Measured · Requests sent through cliproxyapi · 2026-11-16 2 clients and settings");
    expect(rows.filter((row) => row.startsWith("item")).map((row) => row.match(/Requests sent through cliproxyapi · ([^·]*?) (Counts|For comparison)/)?.slice(1))).toEqual([
      ["format messages, ttl 1h asked by the client", "Counts"],
      ["format messages, ttl 1h asked by Provimux", "Counts"],
    ]);
    // A request that reached the provider otherwise is a pool of its own, and the band names the pool the value is the
    // lowest of: who asked and what the proxy added only where every run of that pool says the same.
    const beta = { ...long, request_settings: { ...settings, beta: "extended-cache-ttl-2025-04-11" } };
    const longer = run("claude-login-2026-11-16/CS9", "cliproxyapi", "long", [[0, 1, 1], [3600, 3, 3], [7200, 3, 3]], { ...beta, asked_by: "client" });
    expect(bodies(page(cacheOf(undefined, [cs7, cs8, longer], "subscription")))[1]).toBe("profile: Long retention Every check hit up to 1 h (32/32 through 3600s, 100%). The first miss came at 1 h 5 min. (32/38 across all ages) The lowest of 2 settings: format messages, ttl 1h. Measured · Requests sent through cliproxyapi · 2026-11-16 3 clients and settings");
    const shorter = run("claude-login-2026-11-16/CS9", "cliproxyapi", "long", [[0, 1, 1], [150, 3, 3], [300, 3, 3], [900, 0, 3]], { ...beta, asked_by: "proxy", added_by_proxy: { ttl: "1h" } });
    expect(bodies(page(cacheOf(undefined, [cs7, cs8, shorter], "subscription")))[1]).toBe("profile: Long retention Every check hit up to 5 min (7/7 through 300s, 100%). The first miss came at 15 min. (7/10 across all ages) The lowest of 2 settings: format messages, ttl 1h asked by Provimux, beta extended-cache-ttl-2025-04-11. Measured · Requests sent through cliproxyapi · 2026-11-16 3 clients and settings");
  });

  it("pools the evaluations of several clients: the band gives the pooled checks and how many evaluations and clients, each row Counts or For comparison and why", () => {
    // A login: two current runs of two clients with realistic prompts pool; an older gateway run, a run with a small prompt
    // and a run a newer one replaces stay on the page for comparison.
    const modern = { date: "2026-11-25", prompt_tokens: 24_000 };
    const codex = run("parity/codex", "codex-cli", "short", [[0, 1, 1], [300, 4, 4], [900, 4, 4], [1800, 3, 4], [2700, 0, 4]], { ...modern, client_kind: "own_client" });
    const pi = run("parity/pi", "pi", "short", [[0, 1, 1], [300, 4, 4], [900, 3, 4], [1800, 4, 4], [2700, 1, 4]], { ...modern, date: "2026-11-26" });
    const old = run("harness-2026-11-07/H2", "cliproxyapi", "short", [[0, 1, 1], [300, 3, 3], [600, 3, 3], [900, 1, 3]], { date: "2026-11-07" });
    const small = run("probe/small", "direct", "short", [[0, 1, 1], [300, 3, 3], [600, 0, 3]], { ...modern, prompt_tokens: 5_000 });
    const replaced = run("own-clients/CX9", "codex-cli", "short", [[0, 1, 1], [300, 3, 3], [600, 0, 3]], { client_kind: "own_client", request_settings: { reasoning: "high" }, proof: { met: false, reasons: ["stale: measured on 2026-11-04, before 2026-11-24; parity/codex replaces it"] } });
    const html = section(page(cacheOf(undefined, [codex, pi, old, small, replaced], "subscription")));
    const rows = bodies(html);
    // 24 of the 26 pooled checks hit up to 30 min: 92 %, rounded down; every one up to 5 min.
    expect(rows[0]).toBe("profile: Short retention 24/26 through 1800s, 92%, pooled over 2 evaluations. Every check hit up to 5 min. How the pooled lifetime is worked out (25/34 across all ages) Measured · pooled over 2 evaluations from 2 clients · 2026-11-26 5 clients and settings");
    const chip = (id: string): string => rows.find((row) => row.includes(` ${id} `))!.match(/(Counts|For comparison)/)![1]!;
    expect(["parity/codex", "parity/pi", "harness-2026-11-07/H2", "probe/small", "own-clients/CX9"].map(chip)).toEqual(["Counts", "Counts", "For comparison", "For comparison", "For comparison"]);
    // Each row for comparison says in its chip's title why it is not pooled, and under it that the value is pooled.
    for (const why of ["gateway run from before 22 November 2026", "prompt below 10,000 tokens", "replaced by a newer run"]) {
      expect(count(html, `<span class="chip not-counted" title="Shown for comparison, not pooled into the value: ${why}.">For comparison</span>`), why).toBe(1);
    }
    expect(count(html, '<div class="hint value-from">The value above is pooled from the evaluations marked Counts</div>')).toBe(3);
    expect(html).not.toMatch(/comes from Requests sent through/);
  });

  it("marks Counts only the rows of the setting the value comes from: another setting pooled on its own is For comparison, apart from a retired run (devin/glm-5-3)", () => {
    // devin/glm-5-3, a login: DV9d (reasoning low, the daemon) holds to 10 min, DV9 (reasoning low alone) every check to
    // 2 h. Two request settings, two pools: the value is the lower, DV9d's. A gateway run from before 22 November 2026
    // is retired. v1 `chosen` is true on both pooled rows; only DV9d contributed a check to the value.
    const modern = { client_kind: "own_client" as const, prompt_tokens: 24_000 };
    const low = { reasoning: "low" };
    const daemon = { devin: { process_model: "daemon" }, reasoning: "low" };
    const dv9 = run("own-clients-2026-11-23/DV9", "devin-cli", "short", [[0, 1, 1], [300, 3, 3], [600, 3, 3], [1800, 3, 3], [3600, 3, 3], [7200, 3, 3]], { ...modern, date: "2026-11-23", request_settings: low });
    const dv9d = run("own-clients-2026-11-24/DV9d", "devin-cli", "short", [[0, 1, 1], [300, 3, 3], [600, 3, 3], [900, 0, 3]], { ...modern, date: "2026-11-24", request_settings: daemon });
    const gateway = run("harness-2026-11-10/H9", "agent+cliproxyapi", "short", [[0, 1, 1], [300, 3, 3], [900, 0, 3]], { date: "2026-11-10", request_settings: low });
    // Under Other evaluations: an older run of each setting that is pooled without standing for it.
    const dv8 = run("own-clients-2026-11-22/DV8", "devin-cli", "short", [[0, 1, 1], [300, 3, 3], [600, 3, 3]], { ...modern, date: "2026-11-22", request_settings: low, stands: false });
    const dv8d = run("own-clients-2026-11-22/DV8d", "devin-cli", "short", [[0, 1, 1], [300, 3, 3], [600, 3, 3]], { ...modern, date: "2026-11-22", request_settings: daemon, stands: false });
    const cache = cacheOf(undefined, [dv9, dv9d, gateway, dv8, dv8d], "subscription");
    const chosen = (id: string): boolean => cache.lifetime.lifetimes.find((item) => item.evaluation_ids.includes(id))!.chosen;
    expect([dv9.id, dv9d.id, gateway.id].map(chosen)).toEqual([true, true, false]);
    const html = section(page(cache, "subscription"));
    const rows = bodies(html);
    expect(rows[0]).toMatch(/^profile: Short retention Every check hit up to 10 min \(14\/14 through 600s, 100%\)\. The first miss came at 15 min\. \(14\/17 across all ages\) The lowest of 2 settings: devin\.process_model daemon, reasoning low\. Measured · Requests sent through devin-cli · 2026-11-24 /);
    const row = (id: string): string => rows.find((body) => body.includes(` ${id} `))!;
    // The setting the value comes from first, marked Counts; the other pooled setting and the retired run after it, quieter.
    expect(rows.filter((body) => body.startsWith("item measured")).map((body) => body.split(":")[0])).toEqual(["item measured counted", "item measured not-counted", "item measured not-counted"]);
    expect(row(dv9d.id)).toMatch(/^item measured counted: 10 min 2026-11-24 Requests sent through devin-cli · devin\.process_model daemon, reasoning low Counts /);
    expect(row(dv9.id)).toMatch(/^item measured not-counted: 2 h 2026-11-23 Requests sent through devin-cli · reasoning low For comparison The value above comes from Requests sent through devin-cli /);
    expect(row(gateway.id)).toMatch(/^item measured not-counted: 5 min 2026-11-10 Requests sent through agent\+cliproxyapi For comparison /);
    // Each chip says in its title which it is: the pool of the value, another setting, a run left out of every pool.
    const item = (id: string): string => html.split("<tbody ").find((part) => part.includes(`<code>${id}</code>`))!;
    expect(item(dv9d.id)).toContain('<span class="chip counted" title="One of the evaluations the value is pooled from.">Counts</span>');
    expect(item(dv9.id)).toContain('<span class="chip not-counted" title="Another request setting with a higher pooled lifetime; the lowest setting gives the value.">For comparison</span>');
    expect(item(gateway.id)).toContain('<span class="chip not-counted" title="Shown for comparison, not pooled into the value: gateway run from before 22 November 2026.">For comparison</span>');
    expect(item(dv9.id)).not.toContain(">Counts</span>");
    // Other evaluations: DV8d is in the pool of the value, Counts; DV8 is pooled with DV9's setting only, no mark.
    const others = html.split('<tbody class="item others">')[1]!.split("</tbody>")[0]!;
    expect(text(others)).toContain("own-clients-2026-11-22/DV8d 2026-11-22 Counts Lab API key");
    expect(text(others)).toMatch(/own-clients-2026-11-22\/DV8 2026-11-22 Lab API key/);
    expect(count(others, ">Counts</span>")).toBe(1);
    expect(count(html, ">Counts</span>")).toBe(2);
    // A setting pooled to the same lifetime as the value's: the tie goes to one setting, the one the band names, and the
    // other's title says the lifetime is the same, not higher.
    const tie = run(dv9.id, "devin-cli", "short", [[0, 1, 1], [300, 3, 3], [600, 3, 3], [900, 0, 3]], { ...modern, date: "2026-11-23", request_settings: low });
    const tied = section(page(cacheOf(undefined, [tie, dv9d, gateway, dv8, dv8d], "subscription"), "subscription"));
    expect(bodies(tied)[0]).toContain("The lowest of 2 settings: devin.process_model daemon, reasoning low.");
    const tiedItem = (id: string): string => tied.split("<tbody ").find((part) => part.includes(`<code>${id}</code>`))!;
    expect(tiedItem(dv9d.id)).toContain(">Counts</span>");
    expect(tiedItem(tie.id)).toContain('<span class="chip not-counted" title="Another request setting with the same pooled lifetime; the value comes from one setting, the one named above.">For comparison</span>');
  });

  it("marks Counts an evaluation under Other evaluations that is pooled without standing for its setting, and none that is in no pool", () => {
    const older = run("lab-direct/D1", "direct", "short", [[0, 1, 1], [300, 3, 3], [600, 3, 3]], { stands: false });
    const newer = run("lab-direct/D2", "direct", "short", [[0, 1, 1], [300, 3, 3], [600, 2, 3]], { date: "2026-11-10" });
    const control = run("lab-direct/D3", "direct", "short", [[0, 1, 1]]);
    const html = section(page(cacheOf(undefined, [older, newer, control])));
    const others = html.split('<tbody class="item others">')[1]!.split("</tbody>")[0]!;
    expect(text(others)).toContain("lab-direct/D1 2026-11-04 Counts Lab API key");
    expect(text(others)).toMatch(/lab-direct\/D3 2026-11-04 Lab API key/);
    expect(count(others, ">Counts</span>")).toBe(1);
    expect(html).toContain('<span class="muted">In no lifetime</span>');
    // The band is the pool of both: 13 of 14 checks hit up to 10 min, 92 % rounded down.
    expect(bodies(html)[0]).toMatch(/^profile: Short retention 13\/14 through 600s, 92%, pooled over 2 evaluations\. Every check hit up to 5 min\. How the pooled lifetime is worked out Measured · Requests sent through direct · 2026-11-10 /);
  });

  it("says each of a run's own reasons in plain words, in a fixed order, each once (runReasons)", () => {
    expect(runReasons([
      "ages_jump", "thin_ages: 2 checks", "stopped_at_cold_control", "counting_rules", "not_standing: another run of its setting gives the value",
      "size_above_realistic: 30,000 tokens", "size_not_established", "versions_not_recorded", "not_a_client_people_use", "not_measured", "client_missing: no run through pi meets the bar",
    ])).toEqual([
      "sent by our test probe, not by a client people use", "worked out, not measured", "client versions not recorded", "prompt size could not be confirmed",
      "prompt larger than the required size", "the immediate re-send missed, so no sample started from a warm cache", "not counted under the counting rules",
      "a newer or fuller run of the same setting is used instead", "fewer than 2 checks at some ages", "a gap between the ages checked",
    ]);
    expect(runReasons(["size_below_realistic: 7,062 tokens, the bar is 24,000 within 3%", "size_below_realistic"])).toEqual(["prompt smaller than the required 24,000 tokens", "prompt smaller than the required size"]);
    expect(runReasons(["size_above_realistic: 35,000 tokens, the bar is 24,000 within 3%"])).toEqual(["prompt larger than the required 24,000 tokens"]);
    // The reasons whose words stay as they were.
    expect(runReasons(["before_2026-11-24: measured on 2026-11-11", "old_gateway", "size_not_recorded", "documented_age_unchecked: 1h", "stale: measured on 2026-11-11, before 2026-11-24; parity/x replaces it"])).toEqual([
      "measured before 24 November 2026", "through a gateway older than Provimux 8.1.8", "prompt size not recorded", "1 h not checked", "replaced by the newer run parity/x",
    ]);
  });

  it("labels a lifetime asked by prompt_cache_options.ttl as sent, on the entry page and in the evidence strip", () => {
    // openai/gpt-6.1-sol: documented 30m and 12h; one evaluation that sent {"prompt_cache_options": {"ttl": "12h"}}.
    const sol = run("openai-12h/S1", "direct", "long", [[0, 1, 1], [1800, 3, 3], [43200, 3, 3], [86400, 0, 3]], { parameter: "prompt_cache_options.ttl", value: "12h", request_settings: { prompt_cache_options: { ttl: "12h" } } });
    const html = page(cacheOf({ explicit: { ttl: ["30m", "12h"] } }, [sol]));
    const rows = bodies(html);
    expect(rows.map((body) => body.split(":")[0])).toEqual(["profile", "profile", "item measured counted"]);
    expect(rows[2]).toMatch(/^item measured counted: 12 h .* Requests sent through direct Counts Sent prompt_cache_options\.ttl=12h · First miss 24 h · 7 of 10 checks hit 1 evaluation · raw result .* Tested from 30 min /);
    const item = section(html).split('<tbody class="item measured counted">')[1]!;
    expect(text(item.split('<tr class="run">')[1]!)).toContain("openai-12h/S1 2026-11-04 Lab API key · Versions not recorded · Prompt size not established · prompt_cache_options.ttl=12h");
    const strip = evaluationStrip(sol, CACHE_AGES_S);
    expect(strip).toContain('title="Long retention: the requests sent prompt_cache_options.ttl=12h. Evaluated on 2026-11-04."');
    expect(text(strip)).toMatch(/^Long 12h /);
  });

  it("shows a result by age as a whole percentage, the exact one with the counts in its title", () => {
    const html = section(page(CASES.opusPair));
    // The item's results: two evaluations of one setting added up at 30 minutes, 5 of 6.
    expect(html).toContain('<span class="most" title="After 30 min: 5 of 6 re-sends served from the cache (83.33%)">83<small>5/6</small></span>');
    // An evaluation's own: 2 of 3.
    expect(html).toContain('<span class="most" title="After 30 min: 2 of 3 re-sends served from the cache (66.67%)">67<small>2/3</small></span>');
    expect(html).toContain('title="At once: 2 of 2 re-sends served from the cache (100%)">100<small>2/2</small></span>');
  });

  it("tells not known and does not cache apart: a stated 0 is No cache, a measured 0 is No safe lifetime", () => {
    expect(bodies(page(CASES.unknown))).toEqual(["profile: Short retention No evaluation", "profile: Long retention No evaluation"]);
    expect(rows(page(CASES.unknown))).toContain("Cache lifetime, short Without asking for a lifetime, or with the shortest one Unknown");
    expect(rows(page(CASES.none))).toContain("Cache lifetime, short Without asking for a lifetime, or with the shortest one No cache Cache lifetime, long When the request asks for a longer lifetime No cache");
    expect(page(CASES.none)).not.toContain("No safe lifetime");
    expect(rows(page(CASES.flash))).toContain("Cache lifetime, short Without asking for a lifetime, or with the shortest one No safe lifetime");
    expect(bodies(page(CASES.flash))[1]).toMatch(/^item measured counted: No safe lifetime 2026-11-04/);
    expect(section(page(CASES.flash))).not.toContain(">0 s<");
  });

  it("explains a measured 0 s run with a warm control and miss at 2.5 min as safe lifetime under 2.5 min, keeping the evaluation note verbatim", () => {
    const under2m30 = run("google-api-2026-12-21/gemini-helium", "direct", "short", [[0, 1, 1], [150, 0, 3], [300, 0, 3]], {
      date: "2026-12-21",
      prompt_tokens: 22699,
      note: "Cache warmed on immediate re-send but missed all checks at 2.5 min (under 2.5 minutes).",
    });
    const html = page(cacheOf(undefined, [under2m30], "api"), "api");
    expect(text(tiles(bare(html)))).toContain("Cache lifetime, short No safe lifetime Cache lifetime, long Unknown");
    expect(html).not.toContain("No cache");
    const evalRows = bodies(html);
    expect(evalRows[0]).toBe("profile: Short retention Cache warmed immediately, but already missed at 2.5 min (safe lifetime under 2.5 min). Measured · Requests sent through direct · 2026-12-21 1 client and setting");
    expect(evalRows[1]).toContain("First miss 2.5 min · 1 of 7 checks hit");
    expect(evalRows[1]).toContain("No lifetime asked for · Tested from 2.5 min");
    expect(evalRows[1]).toContain("Note Cache warmed on immediate re-send but missed all checks at 2.5 min (under 2.5 minutes).");
    // A run without an immediate control row falls back to the generic miss wording.
    const noControl = run("lab-direct/NC1", "direct", "short", [[150, 0, 3], [300, 0, 3]]);
    expect(bodies(page(cacheOf(undefined, [noControl], "api"), "api"))[0]).toBe("profile: Short retention A check already missed at 2.5 min. Measured · Requests sent through direct · 2026-11-04 1 client and setting");
  });

  it("renders control-only misses as Immediate replay missed · no timed checks instead of No safe lifetime", () => {
    const coldControl = run("openrouter-2026-12-20/C1", "direct", "short", [[0, 0, 1]], { date: "2026-12-20" });
    const html = page(cacheOf(undefined, [coldControl], "api"), "api");
    expect(text(tiles(bare(html)))).toContain("Cache lifetime, short Immediate replay missed · no timed checks Cache lifetime, long Unknown");
    expect(rows(html)).toContain("Cache lifetime, short Without asking for a lifetime, or with the shortest one Immediate replay missed · no timed checks");
    expect(html).not.toContain("No safe lifetime");
    const evalRows = bodies(html);
    expect(evalRows[0]).toBe("profile: Short retention Immediate replay missed · no timed checks. Measured · Requests sent through direct · 2026-12-20 1 client and setting");
    expect(evalRows[1]).toMatch(/^item measured counted: Immediate replay missed · no timed checks 2026-12-20/);
  });

  it("renders positive measured lifetimes with inside counts and rate first and all-ages separately (Opus 5.5 5m shape)", () => {
    const opus5m = run("an-5m/O1", "direct", "short", [[0, 1, 1], [150, 3, 3], [300, 3, 3], [450, 0, 3], [600, 0, 3]], { date: "2026-11-17" });
    const html = page(cacheOf(undefined, [opus5m], "api"), "api");
    expect(text(tiles(html))).toContain("5 min Measured · 2026-11-17 7/7 through 300s, 100% 7/13 across all ages");
    expect(bodies(html)[0]).toBe("profile: Short retention Every check hit up to 5 min (7/7 through 300s, 100%). The first miss came at 7.5 min. (7/13 across all ages) Measured · Requests sent through direct · 2026-11-17 1 client and setting");
  });
});

