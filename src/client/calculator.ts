// The calculator at /calculator/ (docs/design/cache-calculator.md, section 6): events, the API's two addresses and the
// address. No arithmetic and no markup of its own: the numbers are src/core/calc.ts's, the HTML src/core/calc-view.ts's
// (every value escaped there), the address src/core/calc-url.ts's. A change of numbers makes no request.
import { BOUNDS, evaluateResponse, frame, resolveChosen, type EntryFrame, type Workload } from "../core/calc.ts";
import { DEFAULT_WORKLOAD, PRESETS, SEARCH_LIMIT, entryApiPath, parseEntryId, parseQuery, rankMatches, searchPaths, searchWords, toQuery } from "../core/calc-url.ts";
import { chosenHtml, exact, matchText, optionsHtml, resultsHtml, searchHtml, statusText, type EvaluatedEntry } from "../core/calc-view.ts";
import type { ProviderReadingsJSON, ReadingJSON, SummaryJSON } from "../core/v3/contract.ts";

type Envelope = { meta: { contract_version: number; generated_at: string }; data: ProviderReadingsJSON };
/** An entry as loaded: its provider envelope, extracted reading, evaluation instant and frame; or why there is none. */
type Loaded = { env: Envelope; reading: ReadingJSON; at: string; frame: EntryFrame } | "missing" | "failed";

const form = document.getElementById("calculator") as HTMLFormElement;
const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
/** A control of the form by name: an input, a select, or a group of radio buttons; each has a `value`. */
const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
const q = el<HTMLInputElement>("calc-q"), count = el("calc-count"), matches = el("calc-matches"), picked = el("calc-chosen"), out = el("calc-estimate"), status = el("calc-status");

const NUMS = [["prompt", "prompt"], ["new", "fresh"], ["out", "output"], ["turns", "turns"]] as const;
const TIMES = [["gap", "gap_s"], ["within", "within_s"]] as const;
const SETTINGS = [["tier", "service_tier"], ["region", "region"], ["billing", "billing_mode"], ["option", "request_option"], ["batch", "batch"]] as const;
const text = (v: string | boolean) => v === true ? "1" : v === false ? "0" : v;

const parsed = parseQuery(location.search), now = new Date().toISOString();
const sc = parsed.scenario, state = { entries: parsed.entries, preset: parsed.preset, scenario: sc };
let notices = parsed.notices, stale = false, fromUrl = true;
const loaded = new Map<string, Loaded>();
const providerShards = new Map<string, Promise<Envelope | "missing" | "failed">>();
const chosen = () => sc.chosen as Record<string, string | boolean | undefined>;
const frames = () => state.entries.flatMap((id) => { const r = loaded.get(id); return r && typeof r !== "string" ? [r.frame] : []; });

/** "100,000" and "100 000" are read as 100000; anything but a whole number is refused. */
const int = (raw: string): number | null => {
  const s = raw.trim().replace(/[\s,_](?=\d{3}\b)/g, "");
  return /^(0|[1-9]\d{0,7})$/.test(s) ? +s : null;
};

/** Clear validation error markup on a numeric or time field. */
function clearErr(name: string): void {
  field(name).setAttribute("aria-invalid", "false");
  el(`calc-${name}-error`).hidden = true;
}

/** The form as the state has it. */
function fill(): void {
  const w = sc.workload;
  for (const [name, key] of NUMS) { field(name).value = exact(w[key]); clearErr(name); }
  for (const [name, key] of TIMES) {
    const unit = field(`${name}-unit`), size = w[key] ? [86400, 3600, 60, 1].find((u) => w[key] % u === 0)! : +unit.value;
    unit.value = String(size);
    field(name).value = exact(w[key] / size);
    clearErr(name);
  }
  field("burst").value = exact(w.burst);
  clearErr("burst");
  field("pattern").value = w.burst > 1 ? "bursts" : "even";
  field("growth").value = w.growth;
  field("basis").value = sc.basis;
  field("preset").value = state.preset ?? "";
}

/** The state as the form has it. A field that is not valid keeps its text and says its bounds; the state keeps its last valid session. */
function read(): void {
  const w: Workload = { ...sc.workload };
  let ok = true;
  const check = (name: string, value: number | null, lo: number, hi: number): number | null => {
    const bad = value === null || value < lo || value > hi;
    field(name).setAttribute("aria-invalid", String(bad));
    el(`calc-${name}-error`).hidden = !bad;
    if (bad) ok = false;
    return bad ? null : value;
  };
  for (const [name, key] of NUMS) w[key] = check(name, int(field(name).value), BOUNDS[key][0], BOUNDS[key][1]) ?? w[key];
  const bursts = field("pattern").value === "bursts";
  for (const [name, key] of TIMES) {
    if (name === "within" && !bursts) { clearErr(name); continue; }
    const n = int(field(name).value);
    w[key] = check(name, n === null ? null : n * +field(`${name}-unit`).value, 0, BOUNDS[key][1]) ?? w[key];
  }
  if (bursts) w.burst = check("burst", int(field("burst").value), 1, w.turns) ?? w.burst;
  else { w.burst = 1; field("burst").value = "1"; clearErr("burst"); }
  w.growth = field("growth").value as Workload["growth"];
  stale = !ok;
  if (ok) sc.workload = w;
  for (const [name, key] of SETTINGS) {
    const control = field(name), value = control.value;
    if (control.parentElement!.hidden) continue;
    if (value) chosen()[key] = key === "batch" ? value === "1" : value; else delete chosen()[key];
  }
  sc.basis = field("basis").value as "measured" | "documented";
  if (!field("through").parentElement!.hidden) sc.through = field("through").value || null;
}

/** The chosen entries, each evaluated under the settings its own tables name. */
function items(): EvaluatedEntry[] {
  return state.entries.map((id): EvaluatedEntry => {
    const rec = loaded.get(id), ref = parseEntryId(id)!;
    if (!rec) return { id, state: "loading" };
    if (typeof rec === "string") return { id, state: rec };
    const { chosen: mine, unused } = resolveChosen(rec.frame, sc.chosen);
    const at = { ...sc, chosen: mine, at: rec.at }, evaluation = evaluateResponse(rec.env, at, ref);
    return {
      // An answer the model cannot read is shown as that: nothing else of it is printed.
      id, at: rec.at, evaluation, ...(evaluation.unknown.some((u) => u.code === "unreadable_data") ? {} : { entry: rec.reading }),
      alternate: evaluation.caveats.some((c) => c.code === "measured_below_documented") ? evaluateResponse(rec.env, { ...at, basis: at.basis === "measured" ? "documented" : "measured" }, ref) : null,
      unused: [
        ...SETTINGS.flatMap(([name, key]) => unused.includes(key) && !(["standard", "global", false] as unknown[]).includes(sc.chosen[key]) ? [`${name}=${text(sc.chosen[key]!)}`] : []),
        ...(sc.through && !rec.frame.through.includes(sc.through) ? [`through=${sc.through}`] : []),
      ],
    };
  });
}

let later: ReturnType<typeof setTimeout> | undefined;
/** The results, the link to copy and, a moment after the last change, the address and the status line. */
function render(): void {
  const its = items(), open = [...out.querySelectorAll("details")].map((d) => d.open);
  const displayAt = its.reduce((best, it) => it.at && Date.parse(it.at) > Date.parse(best) ? it.at : best, now);
  out.innerHTML = resultsHtml(its, { basis: sc.basis, at: displayAt, workload: sc.workload, notices, stale });
  out.querySelectorAll("details").forEach((d, i) => { d.open = !!open[i]; });
  const query = toQuery(state), address = location.pathname + (query ? `?${query}` : "");
  el("calc-copy").dataset.copy = location.origin + address;
  clearTimeout(later);
  later = setTimeout(() => {
    history.replaceState(null, "", address);
    const said = statusText(its);
    if (status.textContent !== said) status.textContent = said;
  }, 300);
}

/** After the entries changed or one arrived: the settings their tables test, the clients they have a lifetime through. */
function sync(): void {
  const all = frames(), c = chosen(), settled = state.entries.every((id) => loaded.get(id) && loaded.get(id) !== "failed");
  // A setting no chosen entry names is not used: one from the address is said so, once every entry has loaded.
  if (settled) {
    for (const [name, key] of SETTINGS) {
      const v = c[key];
      if (v === undefined || all.some((f) => f.choices.some((x) => x.key === key && x.values.includes(v)))) continue;
      if (fromUrl) notices = [...notices, `${name}=${text(v)}`];
      delete c[key];
    }
    const t = sc.through;
    if (t && !all.some((f) => f.through.includes(t))) {
      if (fromUrl) notices = [...notices, `through=${t}`];
      sc.through = null;
    }
    fromUrl = false;
  }
  let any = false;
  for (const [name, key] of SETTINGS) {
    const specs = all.flatMap((f) => f.choices.filter((x) => x.key === key)), values = [...new Set(specs.flatMap((x) => x.values))];
    const need = specs.some((x) => x.initial === null), first = specs.find((x) => x.initial !== null)?.initial, control = field(name);
    control.parentElement!.hidden = !values.length;
    any ||= values.length > 0;
    control.innerHTML = optionsHtml(values.map((v) => [text(v), v === true ? "Yes" : v === false ? "No" : v]), text(c[key] ?? (need ? "" : first ?? "")), need ? (key === "request_option" ? "Not set" : "Choose") : null);
  }
  el("calc-request-none").hidden = any;
  const clients = [...new Set(all.flatMap((f) => f.through))], through = field("through");
  through.parentElement!.hidden = !clients.length;
  through.innerHTML = optionsHtml(clients.map((k) => [k, k]), sc.through ?? "", "Any: the published value");
  picked.innerHTML = chosenHtml(state.entries);
  render();
}

function fetchProviderShard(provider: string, path: string): Promise<Envelope | "missing" | "failed"> {
  const existing = providerShards.get(provider);
  if (existing) return existing;
  const pending = (async (): Promise<Envelope | "missing" | "failed"> => {
    try {
      const response = await fetch(path);
      if (response.status === 404) return "missing";
      if (!response.ok) return "failed";
      return await response.json() as Envelope;
    } catch {
      return "failed";
    }
  })();
  providerShards.set(provider, pending);
  return pending;
}

async function load(id: string): Promise<void> {
  const ref = parseEntryId(id);
  const path = entryApiPath(id);
  let rec: Loaded = "failed";
  if (ref && path) {
    const shard = await fetchProviderShard(ref.provider, path);
    if (shard === "missing" || shard === "failed") {
      if (shard === "failed") providerShards.delete(ref.provider);
      rec = shard;
    } else {
      const readings = Array.isArray(shard?.data?.readings) ? shard.data.readings : [];
      const reading = readings.find((item) => item && typeof item === "object" && item.model === ref.model && item.listing_only !== true);
      if (!reading) {
        rec = "missing";
      } else {
        const made = shard?.meta?.generated_at;
        let tested: EntryFrame = { choices: [], profiles: [], through: [], cache: "unknown" };
        // An answer the model cannot read has no setting of its own; the results say that it could not be read.
        try { tested = frame(reading); } catch { /* said by the evaluation */ }
        // A clock that runs behind the publication must not turn every price unknown.
        rec = { env: shard, reading, at: Date.parse(made) > Date.parse(now) ? made : now, frame: tested };
      }
    }
  }
  if (!state.entries.includes(id)) return;
  loaded.set(id, rec);
  sync();
  // An id that is not there: the search opens on its model, to find where it is, and the reader is put in its field.
  if (rec === "missing") {
    if (!q.value) { q.value = parseEntryId(id)!.model; search(); }
    q.focus();
  }
}

let typing: ReturnType<typeof setTimeout> | undefined, asking: AbortController | undefined;
const found = new Map<string, { data: SummaryJSON[]; total: number }>();
/** The matches as listed and, in the status line over them, what was found; `said` alone where there is no list. */
function list(hit: { data: SummaryJSON[]; total: number } | null, said = ""): void {
  matches.innerHTML = hit ? searchHtml(hit.data, state.entries) : "";
  count.textContent = hit ? matchText(hit.data.length, hit.total) : said;
}
/**
 * The entries that match the search field: asked once per pause in typing (the words, and the first word as a
 * provider: searchPaths), put in order (rankMatches), an answer kept for the session.
 */
function search(): void {
  clearTimeout(typing);
  asking?.abort();
  const words = q.value.trim();
  const parts = searchWords(words), key = parts.join(" ");
  const paths = searchPaths(words);
  if (parts.join("").length < 2 || paths.length === 0) return list(null);
  typing = setTimeout(async () => {
    let hit = found.get(key);
    if (!hit) {
      const request = asking = new AbortController();
      const settled = await Promise.allSettled(paths.map(async (path) => {
        const response = await fetch(path, { signal: request.signal });
        if (!response.ok) throw response;
        return await response.json() as { data: SummaryJSON[]; total: number };
      }));
      if (request.signal.aborted) return;
      const pages = settled.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
      if (pages.length === 0) {
        list(null, "The search could not be loaded.");
        return;
      }
      const primary = settled[0]?.status === "fulfilled" ? settled[0].value : pages[0]!;
      hit = { data: rankMatches(words, pages.map((page) => page.data)).slice(0, SEARCH_LIMIT), total: primary.total };
      if (pages.length === paths.length) found.set(key, hit);
    }
    if (searchWords(q.value).join(" ") === key) list(hit);
  }, 350);
}

/** An entry chosen from the matches or typed whole: three at most (the list offers none once three are chosen, searchHtml). */
function choose(id: string): void {
  clearTimeout(typing);
  asking?.abort();
  if (state.entries.length < 3 && !state.entries.includes(id) && parseEntryId(id)) { state.entries.push(id); void load(id); }
  q.value = "";
  list(null);
}

q.addEventListener("input", search);
// Down from the field goes to the first match, Up and Down move among them, Escape returns to the field. Enter in the
// field takes the id typed whole (`openai/gpt-6.2-sol`, or `openai gpt-6.2-sol` once the list has it first): the first
// match where it is that id, else the text itself where it is an id; a match that is only near is never taken.
el("calc-q").closest("fieldset")!.addEventListener("keydown", (event) => {
  const stops = [q, ...matches.querySelectorAll("button")], i = stops.indexOf(event.target as HTMLButtonElement);
  if (event.key === "Enter" && !i) {
    const top = stops[1]?.dataset.entry, typed = q.value.trim();
    const id = top?.toLowerCase() === searchWords(typed).join("/") ? top : typed.includes("/") && parseEntryId(typed) ? typed : null;
    if (id) { choose(id); sync(); }
    return;
  }
  const to = i < 0 ? null : event.key === "ArrowDown" ? stops[i + 1] : event.key === "ArrowUp" ? stops[i - 1] : event.key === "Escape" && i ? q : null;
  if (!to) return;
  event.preventDefault();
  to.focus();
});

document.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("#calc-matches button, [data-remove], [data-retry], #calc-reset");
  if (!button) return;
  const { entry, remove, retry } = button.dataset;
  if (entry) choose(entry);
  else if (remove) {
    state.entries = state.entries.filter((id) => id !== remove);
    loaded.delete(remove);
  } else if (retry) {
    loaded.delete(retry);
    const ref = parseEntryId(retry);
    if (ref) providerShards.delete(ref.provider);
    void load(retry);
  } else {
    sc.workload = { ...DEFAULT_WORKLOAD };
    state.preset = null;
    notices = [];
    fill();
    read();
  }
  if (!retry && button.id !== "calc-reset") q.focus();
  sync();
});

form.addEventListener("submit", (event) => event.preventDefault());
form.addEventListener("input", (event) => {
  const target = event.target as HTMLInputElement, preset = PRESETS.find((p) => p.id === target.value);
  if (target === q) return;
  if (target.name === "preset") {
    state.preset = preset?.id ?? null;
    if (preset) { sc.workload = { ...preset.workload }; fill(); }
  } else if (target.closest(".calc-group")!.contains(field("preset"))) {
    state.preset = null;
    field("preset").value = "";
    // Bursts of one turn are no bursts: the switch starts at five turns, or as many as the session has.
    if (target.value === "bursts" && int(field("burst").value) === 1) field("burst").value = String(Math.min(5, sc.workload.turns));
  }
  read();
  render();
});
// A valid field is written back the way the page writes numbers, once the reader leaves it.
form.addEventListener("change", (event) => { if (!stale && event.target !== q) fill(); });

fill();
for (const id of state.entries) void load(id);
sync();
