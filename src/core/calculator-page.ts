// The static page at /calculator/ (docs/design/cache-calculator.md, section 6): the form, the place the results go and
// the method text. Build only. It takes no argument and reads no publication, so it holds no price, no lifetime and no
// count of entries: the same bytes at every build. The numbers are worked out in the browser (src/client/calculator.ts).
import { BOUNDS, KEEPWARM_MIN_INTERVAL_S, MAP_HORIZON_S, PING, SUBSCRIPTION_DISCLAIMER, evaluate, frame, resolveChosen } from "./calc.ts";
import { DEFAULT_BASIS, DEFAULT_WORKLOAD, PRESETS, SEARCH_LIMIT } from "./calc-url.ts";
import { CALCULATOR_PATH, escapeHtml as e, exact } from "./format.ts";
import { PI_CACHE_KEEPER_SITE } from "./pi-cache-keeper-site.ts";
import { PROVIMUX_SITE } from "./provimux-site.ts";
import type { ReadingJSON } from "./v3/contract.ts";

export const CALCULATOR = CALCULATOR_PATH;
export const CALCULATOR_TITLE = "Prompt cache calculator";
export const CALCULATOR_DESCRIPTION = "Estimate what a session costs with no prompt cache, a short cache, a long cache or a cache kept warm, and the idle gap where the cheapest one changes. From published rates and lifetimes.";
/**
 * Whether the calculator, opened on this entry as the link opens it (the default session, the request settings the
 * entry's own tables default to, the measured basis), prices a cache strategy, and prices the same strategy when its
 * turns are read from the cache: the entries whose page links to it.
 *
 * The second half is the same session with no idle gap, where every turn after the first is a hit under any lifetime
 * above 0 s. The default session's gap is longer than a five-minute lifetime, so its cache strategy is misses only and
 * has a total without a cache-read price: a total there alone would link an entry whose read price is not known
 * until the reader chooses a request option. An entry whose lifetime is 0 s has no hit at any gap and is priced whole.
 */
export function pricesCacheStrategy(provider: string, reading: ReadingJSON, generatedAt: string): boolean {
  try {
    const { chosen } = resolveChosen(frame(reading), {});
    const priced = (workload: typeof DEFAULT_WORKLOAD): string[] =>
      evaluate(provider, reading, generatedAt, { workload, chosen, basis: DEFAULT_BASIS, through: null, at: generatedAt }).strategies
        .filter((strategy) => strategy.id !== "none" && strategy.state === "known").map((strategy) => strategy.id);
    const read = priced({ ...DEFAULT_WORKLOAD, gap_s: 0 });
    return priced(DEFAULT_WORKLOAD).some((id) => read.includes(id));
  } catch {
    return false;
  }
}

type Bound = keyof typeof BOUNDS;
const range = (key: Bound): string => `${exact(BOUNDS[key][0])} to ${exact(BOUNDS[key][1])}`;

/** A whole-number field: its label, what it means under it, and the message an invalid value shows. */
function numberField(name: string, key: Bound, label: string, hint: string): string {
  return `<div class="field"><label for="calc-${name}">${label}</label><input id="calc-${name}" name="${name}" value="${exact(DEFAULT_WORKLOAD[key])}" inputmode="numeric" autocomplete="off" spellcheck="false" aria-describedby="calc-${name}-hint calc-${name}-error"><span class="hint" id="calc-${name}-hint">${hint}</span><span class="calc-error" id="calc-${name}-error" hidden>A whole number from ${range(key)}.</span></div>`;
}

const UNITS = [["1", "seconds"], ["60", "minutes"], ["3600", "hours"], ["86400", "days"]] as const;
/** A length of time: a whole number and its unit. The default is written in the largest unit that holds it whole. */
function timeField(name: string, key: "gap_s" | "within_s", label: string, hint: string): string {
  const seconds = DEFAULT_WORKLOAD[key];
  const unit = [...UNITS].reverse().find(([size]) => seconds % Number(size) === 0)![0];
  return `<div class="field"><label for="calc-${name}">${label}</label><span class="calc-time"><input id="calc-${name}" name="${name}" value="${exact(seconds / Number(unit))}" inputmode="numeric" autocomplete="off" spellcheck="false" aria-describedby="calc-${name}-hint calc-${name}-error"><select name="${name}-unit" aria-label="Unit of: ${label}">${UNITS.map(([size, word]) => `<option value="${size}"${size === unit ? " selected" : ""}>${word}</option>`).join("")}</select></span><span class="hint" id="calc-${name}-hint">${hint}</span><span class="calc-error" id="calc-${name}-error" hidden>A whole number, from 0 seconds to 7 days.</span></div>`;
}

/**
 * Two or more choices of which one holds: native radio buttons, drawn as one control. Under it, what the chosen one
 * means: every hint is in the page, and the stylesheet shows the one of the checked button (`.calc-choice`).
 */
function choice(name: string, legend: string, options: readonly (readonly [value: string, label: string, hint: string])[], checked: string): string {
  return `<fieldset class="calc-choice"><legend>${legend}</legend><div class="calc-segments">${options.map(([value, label]) => `<label><input type="radio" name="${name}" value="${value}"${value === checked ? " checked" : ""}><span>${label}</span></label>`).join("")}</div>${options.map(([, , hint]) => `<p class="hint">${hint}</p>`).join("")}</fieldset>`;
}

/** A request setting: shown once a chosen entry's tables test it, with the values they name. */
const setting = (name: string, label: string): string =>
  `<label class="field" hidden>${label}<select name="${name}"></select></label>`;

const code = (text: string): string => `<code>${e(text)}</code>`;

/** The parameters of the address, as the method text lists them. */
const PARAMETERS: readonly (readonly [string, string])[] = [
  ["entry", "The entry, as <code>{provider}/{model}</code>."],
  ["compare", "Another entry to show beside it. At most two."],
  ["preset", `A named session: ${PRESETS.map((preset) => code(preset.id)).join(", ")}. A number given beside it replaces the preset's.`],
  ["prompt", `<var>P</var>, ${range("prompt")}.`],
  ["new", `<var>U</var>, ${range("fresh")}.`],
  ["out", `<var>O</var>, ${range("output")}.`],
  ["turns", `<var>T</var>, ${range("turns")}.`],
  ["gap", `<var>G</var> in seconds, ${range("gap_s")}.`],
  ["burst", `<var>B</var>, ${exact(BOUNDS.burst[0])} to <var>T</var>.`],
  ["within", `<var>g</var> in seconds, ${range("within_s")}.`],
  ["growth", "<code>fixed</code> or <code>append</code>."],
  ["basis", "<code>measured</code> or <code>documented</code>."],
  ["through", "A client the entry has a lifetime through."],
  ["tier", "A service tier the entry's rates name."],
  ["region", "A region the entry's rates name."],
  ["billing", "A billing mode the entry's tables name."],
  ["option", "A request option the entry's tables name."],
  ["batch", "<code>1</code> or <code>0</code>."],
];

/** The page of the calculator: its title, its description and its body. No argument: nothing of a publication is in it. */
export function calculatorPage(): { title: string; description: string; html: string } {
  const presets = PRESETS.map((preset) => `<option value="${preset.id}">${e(preset.label)}</option>`).join("");
  const html = `<header class="calc-head"><h1>${CALCULATOR_TITLE}</h1>
<p class="lead">What one session costs with no cache, a short cache, a long cache or a cache kept warm, and the idle gap at which the cheapest of them changes. Worked out in your browser from the rates and cache lifetimes providers.dev publishes: an estimate, not a quote.</p></header>
<div class="calc">
<form id="calculator" class="calc-form" aria-label="Calculator" novalidate>
<fieldset class="calc-group"><legend>Entry</legend>
<div class="field"><label for="calc-q">Find a model at a provider</label><input type="search" id="calc-q" placeholder="Model, provider or family" autocomplete="off" spellcheck="false" aria-describedby="calc-q-hint"><span class="hint" id="calc-q-hint">Two characters or more; the provider first finds its own entry, as in <code>openai gpt-6.2-sol</code>. Up to three entries, side by side.</span></div>
<p id="calc-count" class="hint calc-count" role="status" aria-live="polite"></p>
<div id="calc-matches" class="calc-matches"></div>
<div id="calc-chosen" class="calc-chosen"></div>
<p class="calc-jump"><a href="#calculator-results">Go to the estimate</a></p>
</fieldset>
<fieldset class="calc-group"><legend>Session</legend>
<label class="field">Preset<select name="preset"><option value="">Your own numbers</option>${presets}</select></label>
<div class="calc-pair">
${numberField("prompt", "prompt", "Cached prefix, tokens", "System prompt, tools, files: what repeats every turn.")}
${numberField("new", "fresh", "New input per turn, tokens", "What each turn adds.")}
${numberField("out", "output", "Output per turn, tokens", "What each answer holds.")}
${numberField("turns", "turns", "Turns", "Requests in the session.")}
</div>
${choice("pattern", "Turns arrive", [["even", "Evenly", "The same idle gap before every turn."], ["bursts", "In bursts", "A few turns close together, then the idle gap."]], "even")}
${timeField("gap", "gap_s", "Idle gap", "From one request to the next.")}
<div class="calc-pair" id="calc-bursts">
<div class="field"><label for="calc-burst">Turns per burst</label><input id="calc-burst" name="burst" value="${exact(DEFAULT_WORKLOAD.burst)}" inputmode="numeric" autocomplete="off" spellcheck="false" aria-describedby="calc-burst-error"><span class="calc-error" id="calc-burst-error" hidden>A whole number from ${exact(BOUNDS.burst[0])} to the number of turns.</span></div>
${timeField("within", "within_s", "Gap inside a burst", "Between two turns of a burst.")}
</div>
${choice("growth", "Each turn sends", [["fixed", "The same prefix", "The prefix and a new question. The question is not cached."], ["append", "A growing conversation", "Everything so far and the new input, all of it written to the cache."]], DEFAULT_WORKLOAD.growth)}
</fieldset>
<fieldset class="calc-group" id="calc-request"><legend>Request</legend>
<p class="hint" id="calc-request-none">The settings a chosen entry's rates depend on appear here.</p>
${setting("tier", "Service tier")}
${setting("region", "Region")}
${setting("billing", "Billing")}
${setting("option", "Request option")}
${setting("batch", "Batch request")}
</fieldset>
<fieldset class="calc-group"><legend>Cache lifetime</legend>
${choice("basis", "Lifetime used", [["measured", "Measured (safe)", "The lifetime providers.dev says to rely on."], ["documented", "Documented", "The lifetime the provider's documentation states."]], DEFAULT_BASIS)}
<label class="field" hidden>Client<select name="through"></select><span class="hint">A lower lifetime for one client, shown only where a side-by-side measurement proved that client lower.</span></label>
</fieldset>
<div class="calc-actions"><button type="button" class="button" id="calc-copy" data-copy="">Copy link</button><button type="button" class="button" id="calc-reset">Reset numbers</button></div>
</form>
<section id="calculator-results" class="calc-results" aria-labelledby="calc-results-title">
<h2 id="calc-results-title">Estimate</h2>
<p id="calc-status" class="calc-status" role="status"></p>
<div id="calc-estimate"><p class="calc-empty">Choose an entry to estimate totals from published rates.</p></div>
<noscript><p class="note">The calculator needs JavaScript: it works the totals out in the browser. The method below says how, and the <a href="/docs/api/">API</a> serves the rates and lifetimes it reads.</p></noscript>
</section>
</div>
<section class="calc-method prose" aria-labelledby="method">
<h2 id="method">Method</h2>
<p>Every number on this page is an estimate from published rates, in US dollars. It is not a quote and not a bill.</p>
<h3 id="method-strategies">The strategies</h3>
<ul>
<li><strong>No cache</strong>: every input token at the input price.</li>
<li><strong>Cache</strong>, once per cache lifetime the entry publishes: the prefix is written to that cache and read while it lives.</li>
<li><strong>Keep warm</strong>, once per lifetime: the same, with a ping between turns so that the cache never expires.</li>
</ul>
<h3 id="method-session">The session</h3>
<p>A session is <var>T</var> turns. Each turn sends a prefix of <var>P</var> tokens that repeats, <var>U</var> new input tokens, and produces <var>O</var> output tokens. The gap before a turn is <var>G</var> seconds; in bursts of <var>B</var> turns it is <var>g</var> seconds inside a burst and <var>G</var> between two bursts. A gap runs from one request to the next.</p>
<ul>
<li><strong>The same prefix</strong> (<code>fixed</code>): every turn sends <var>P</var> + <var>U</var> tokens. A miss writes <var>P</var>, a hit reads <var>P</var>, and <var>U</var> is never cached.</li>
<li><strong>A growing conversation</strong> (<code>append</code>): turn <var>i</var> sends <var>P</var> + (<var>i</var> − 1)(<var>U</var> + <var>O</var>) + <var>U</var> tokens. A hit reads the previous turn's input and writes <var>U</var> + <var>O</var>; a miss writes all of it.</li>
</ul>
<h3 id="method-price">The price of a request</h3>
<p>A request reads <var>c</var> tokens from the cache, writes <var>w</var>, sends <var>u</var> uncached and produces <var>o</var>:</p>
<pre>cost = (c × read + w × write + u × input + o × output) / 1,000,000</pre>
<p>The four prices come from one row of the entry's <code>price.text</code>: the first whose conditions hold for the request settings and for the request's own input size, <var>c</var> + <var>w</var> + <var>u</var>. A size tier therefore reprices the whole request. The write price is the one published for the lifetime. Sums are exact decimals; a total is rounded only where it is shown, and its exact value is in the cell's hover text.</p>
<h3 id="method-lifetime">Hit or miss</h3>
<p>The first turn is a miss. A later turn is a hit when the lifetime <var>L</var> is above zero and the gap before it is at most <var>L</var>. On the measured basis <var>L</var> is the entry's <code>rely_on_s</code>, or, for a client that a side-by-side measurement proved lower, the lower lifetime the entry publishes for it (<code>through</code>); on the documented basis it is <code>retention_s</code>. Neither stands in for the other. Where the measured lifetime is below the documented one, the results say so and show both totals.</p>
<p>Which lifetime a request gets is decided by what the client asks for, and a gateway can change it. <a href="${PROVIMUX_SITE}/">Provimux</a> keeps the longer lifetime a client asks for and adds cache markers where a client sent none.</p>
<h3 id="method-keep-warm">Keep warm</h3>
<p>A ping is sent every <var>I</var> seconds of a gap:</p>
<pre>I = min(floor(0.9 × L), L − 10)        pings in one gap = ceil(gap / I) − 1</pre>
<p>A ping reads the cached prefix and produces ${exact(PING.output_tokens)} output token. Where <var>I</var> is under ${exact(KEEPWARM_MIN_INTERVAL_S)} seconds keep warm is not applicable. A gap of at most <var>I</var> needs no ping and costs what the cache alone costs. The interval is the one Pi's own cache warming uses. <a href="${PI_CACHE_KEEPER_SITE}/">pi-cache-keeper</a> times its refreshes by its own rule, 5% of the lifetime before it ends and never less than 25 seconds before, and sends at most as many refreshes as one cache miss pays for, the count shown here as the pings that pay.</p>
<h3 id="method-break-even">Break-even</h3>
<p>For one session, each strategy's total changes with the idle gap only at known points: a lifetime, where a hit becomes a miss, and each multiple of a ping interval, where a gap needs one more ping. The page prices every strategy between each pair of neighbouring points, up to ${exact(MAP_HORIZON_S / 86400)} days, and shows which is cheapest in each stretch. That map is exact for any prices. Beside it, where every request is on one price row, the prefix is the same every turn and the gaps are even, stand the closed forms: the number of turns after which a cache repays its write, and the number of pings in a gap up to which keeping warm beats writing again.</p>
<h3 id="method-unknown">What stays unknown</h3>
<p>A strategy has a total only when every price it uses, and its lifetime, is a published number. Nothing stands in for a missing value: not the input price for a write price, not another lifetime's price, not another provider's. A published zero is a value and is used as one. The cheapest strategy is named among those that could be priced, and the page says how many could not and why.</p>
<h3 id="method-subscriptions">Subscriptions</h3>
<p>Where an entry's usage is included in a plan, its results say: ${e(SUBSCRIPTION_DISCLAIMER)} The numbers are then the cost of the same requests at the entry's published rates. What a plan includes is not modelled.</p>
<h3 id="method-assumptions">Assumptions</h3>
<ul>
<li>A read restarts the lifetime. The publication has no field that says so per entry; results that depend on it are marked.</li>
<li>All requests of a session are priced at one instant, the moment the page works them out. Rates that depend on the hour or the date are marked.</li>
<li>The time a request takes, rate limits, retries, a cache shared between sessions, more than one cache breakpoint and image or audio input are not modelled.</li>
<li>Tokens are counted as entered. Minimum cacheable prefix thresholds are listed on the entry's page and are not applied here.</li>
</ul>
<h3 id="method-address">The address</h3>
<p>The whole calculation is in the address, so a link shows the same session. A parameter that is unknown, repeated, malformed or out of bounds is not used: the page names it and the default stands. Nothing is rounded to a bound.</p>
<div class="scroll"><table class="facts stack-phone"><caption class="sr-only">Parameters of the address</caption><thead><tr><th scope="col">Parameter</th><th scope="col">Value</th></tr></thead><tbody>${PARAMETERS.map(([name, text]) => `<tr><th scope="row">${code(name)}</th><td>${text}</td></tr>`).join("")}</tbody></table></div>
<h3 id="method-data">The data</h3>
<p>The page reads two addresses of the <a href="/docs/api/">API</a> and nothing else: <code>GET /api/v3/entries</code> to find an entry (the words typed as <code>q</code>, and the first of them as <code>provider</code> with the others as <code>q</code>, ${exact(SEARCH_LIMIT)} entries each), and <code>GET /api/v3/readings/{provider}</code> (cached per provider) for each entry chosen. A change of numbers makes no request.</p>
</section>`;
  return { title: CALCULATOR_TITLE, description: CALCULATOR_DESCRIPTION, html };
}
