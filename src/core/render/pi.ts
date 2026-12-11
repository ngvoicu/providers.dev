import { escapeHtml as e, exact } from "../format.ts";
import type { Json } from "../merge.ts";
import type { PiBlock } from "../pi.ts";
import { PI_ACCEPTS_FLAGS, PI_FLAG_GROUPS, PI_FORMAT_WORDS, piFlagGroup, type PiFlagGroup } from "../pi-words.ts";
import type { MetaPi } from "../schema.ts";
import { copyButton, importedChangedTitle, shortUrl } from "./words.ts";

// ---- pi's catalog: `providers_dev.pi` of an entry and `pi` of /api/v1/meta, as the API publishes them: what only pi
// returns, printed as the block has it. pi's limits, prices and lifetimes are statements of the safe values: the page
// names them as pi.dev in the Source column of Limits, Price and Prompt caching, and in a value's warning. What pi does
// not state says so, never "no": a flag absent from `compat` is not false.

const NOT_STATED = '<span class="unknown" title="Pi\'s catalog does not state it.">Not stated</span>';

/** A map pi states, a name and a value per line, values as written in pi's catalog. */
function piPairs(pairs: [string, string][], className: string): string {
  return `<dl class="pi-pairs ${className}">${pairs.map(([name, value]) => `<div><dt>${name}</dt><dd>${value}</dd></div>`).join("")}</dl>`;
}

/** A word of the table of words: escaped, a field or value in backticks as code. */
const piWord = (text: string): string => e(text).replace(/`([^`]+)`/g, "<code>$1</code>");

const rawFlag = (value: Json): string => (typeof value === "string" ? value : JSON.stringify(value));

/**
 * pi's flags in their three groups (`src/core/pi-words.ts`), each printed only where pi states it, once, in the order pi
 * lists them. Group A says a flag in words, then pi's name and value; groups B and C print pi's name and value.
 */
function piFlags(compat: PiBlock["compat"]): Record<PiFlagGroup, string> {
  const flags = Object.entries(compat ?? {});
  const none = (group: PiFlagGroup): string =>
    `<span class="unknown" title="Pi's catalog states no ${group === "other" ? "other flag" : "flag of this group"} for this model. A flag not stated follows Pi's own default: it is not false.">None stated</span>`;
  const of = (group: PiFlagGroup) => flags.filter(([name]) => piFlagGroup(name) === group);
  const accepts = of("accepts").map(([name, value]): [string, string] => {
    const words = PI_ACCEPTS_FLAGS[name]!;
    const said = typeof value === "boolean" && words.says !== "value"
      ? words.says === "required" ? (value ? "Required" : "Not required") : value ? "Accepted" : "Not accepted"
      : `<code>${e(rawFlag(value))}</code>`;
    return [`${piWord(words.label)}<div class="hint"><code>${e(name)}: ${e(JSON.stringify(value))}</code></div>`, said];
  });
  const raw = (group: PiFlagGroup): [string, string][] => of(group).map(([name, value]) => [`<code>${e(name)}</code>`, `<code>${e(JSON.stringify(value))}</code>`]);
  return {
    accepts: accepts.length ? piPairs(accepts, "accepts") : none("accepts"),
    own: of("own").length ? piPairs(raw("own"), "flags") : none("own"),
    other: of("other").length ? piPairs(raw("other"), "flags") : none("other"),
  };
}

/**
 * How pi calls the model: pi's name for it, the request format in words and in pi's word, the address, the input,
 * reasoning, the thinking levels, the flags in their three groups and the request limits. The same rows on every entry
 * pi lists. pi's limits, prices and cache lifetimes are not here: they are statements of the values above.
 */
function piCallTable(block: PiBlock): string {
  const row = (label: string, hint: string, value: string): string => `<tr><th scope="row">${label}<div class="hint">${hint}</div></th><td>${value}</td></tr>`;
  const levels = block.thinking_level_map === null
    ? NOT_STATED
    : piPairs(Object.entries(block.thinking_level_map).map(([level, value]) => [e(level), value === null ? '<span class="muted" title="Pi marks this level as not supported.">not supported</span>' : `<code>${e(value)}</code>`]), "levels");
  const flags = piFlags(block.compat);
  const limits = block.input_limits;
  const limit = (value: number | null, unit: string): string => (value === null ? NOT_STATED : `${exact(value)} <span class="muted">${unit}</span>`);
  const requestLimits = limits.max_request_bytes === null && limits.max_images_per_request === null && limits.max_images_per_message === null
    ? '<span class="unknown" title="Pi\'s catalog states no request limits for this model.">None stated</span>'
    : piPairs([["Request size", limit(limits.max_request_bytes, "bytes")], ["Images per request", limit(limits.max_images_per_request, "")], ["Images per message", limit(limits.max_images_per_message, "")]], "limits");
  const named = block.match === "alias"
    ? "Paired by providers.dev: Pi spells the provider or model id otherwise than this entry."
    : "The same provider and model id as this entry.";
  const words = PI_FORMAT_WORDS[block.api];
  const format = words ? `${e(words)}<div class="id"><code>${e(block.api)}</code></div>` : `<code>${e(block.api)}</code>`;
  const group = (key: PiFlagGroup): string => row(e(PI_FLAG_GROUPS[key].title), piWord(PI_FLAG_GROUPS[key].said), flags[key]);
  return `<div class="scroll"><table class="facts pairs pi-call stack-phone"><thead><tr><th scope="col">In Pi's catalog</th><th scope="col">As Pi states it</th></tr></thead><tbody>
${row("Model", named, `<strong>${e(block.name)}</strong><div class="id"><code>${e(block.ref)}</code>${copyButton(block.ref, "Pi's id")}</div>`)}
${row("Request format", "<code>api</code>: the API Pi speaks to this model, in words and in Pi's word", format)}
${row("Address", "<code>base_url</code>: where Pi sends requests, placeholders as written", block.base_url === null ? NOT_STATED : `<code class="break">${e(block.base_url)}</code> ${copyButton(block.base_url, "address")}`)}
${row("Input", "What Pi sends to the model, in Pi's words", block.input.length ? block.input.map((kind) => `<span class="chip">${e(kind)}</span>`).join(" ") : NOT_STATED)}
${row("Reasoning", "Whether Pi treats the model as one that reasons", block.reasoning ? "Yes" : "No")}
${row("Thinking levels", "The value Pi sends for each level it names. A level not named follows Pi's own default. Not the provider's list of effort values", levels)}
${group("accepts")}
${group("own")}
${group("other")}
${row("Request limits", "The provider's limits on one request, as Pi states them", requestLimits)}
</tbody></table></div>`;
}

/**
 * The section of an entry's page that holds only what pi alone returns, the same on every entry pi lists: whose data it
 * is, when its record last changed, then how pi calls the model. On an entry pi does not list, one line.
 */
export function piSection(block: PiBlock | null, changed: string | null, meta: MetaPi | undefined): string {
  const source = `<a href="${e(meta?.source ?? "https://pi.dev/api/models")}" rel="noopener">${e(shortUrl(meta?.source ?? "https://pi.dev/api/models"))}</a>`;
  if (block === null) {
    if (meta && meta.snapshot === null) return `<p class="muted">This dataset is built without Pi's catalog (${source}).</p>`;
    return `<p class="muted">Pi's model catalog (${source}) does not list this entry.</p>`;
  }
  const dated = changed === null ? `<span>From ${source}</span>` : `<span>Last changed <span class="date" title="${e(importedChangedTitle("pi.dev", changed))}">${e(changed)}</span> in ${source}</span>`;
  const list = `https://pi.dev/models?provider=${encodeURIComponent(block.provider)}`;
  return `<p class="pi-facts"><span class="origin pi" title="Pi's model catalog, a second source imported beside models.dev.">pi.dev</span>${dated}<span>Not verified by providers.dev</span><span>Where it states a limit, price or cache lifetime, the Source column of Limits, Price and Prompt caching above lists it as pi.dev</span><span><a href="${e(list)}" rel="noopener">Pi's list for <code>${e(block.provider)}</code></a></span></p>
${piCallTable(block)}
<p class="hint"><a href="/docs/methodology/#pi">How Pi's catalog is used</a></p>`;
}
