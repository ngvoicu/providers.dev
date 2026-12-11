import type { CacheDocumentation } from "../cache.ts";
import type { InputWindowMeasurement } from "../limits.ts";
import { conditionText } from "../conditions.ts";
import type { RequestControl } from "../policy-contract.ts";
import { escapeHtml as e, exact, type Today } from "../format.ts";
import type { Json } from "../merge.ts";
import type { SafeValue } from "../safe.ts";
import type { MeasuredLimit } from "../schema.ts";
import { UNKNOWN, NOT_APPLICABLE, CACHE_MODE_WORD, CACHE_MODE_TITLE, shortUrl, valueFrom } from "./words.ts";
import { FOR_COMPARISON_LIMIT } from "./evaluations.ts";

/** A JSON Pointer into the request body as the field a developer writes: /cache_control/ttl -> cache_control.ttl. */
const dotted = (pointer: string): string => pointer.replace(/^\//, "").split("/").map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~")).join(".");

const fieldOf = (binding: { location: string; path: string }): string => (binding.location === "body" ? dotted(binding.path) : binding.path);

const BINDING_PLACE = { body: "Request body", header: "Request header", query: "Query string" } as const;

const BINDING_SCOPE = { content_block: ", on a content block", request: ", top level" } as const;

const jsonText = (value: Json): string => (typeof value === "string" ? value : JSON.stringify(value));

const CONTROL_LABEL: Record<string, string> = { "cache.retention": "Cache retention", service_tier: "Service tier" };

/**
 * What a request can set, one row per control. The same columns on every entry: a control nobody documented says
 * Unknown in each of them. The sources of the rows are named under the table, as the sources of `what` ("Request
 * controls from: …"), or that none is recorded: never a bare "Source", which a reader would take for the source of the
 * table above it.
 */
export function requestControlTable(controls: RequestControl[], what = "Request controls"): string {
  const rows = controls.map((control) => {
    const support = { supported: "Supported", unsupported: "Unsupported", unknown: UNKNOWN }[control.support];
    const absent = control.support === "unsupported" ? NOT_APPLICABLE : UNKNOWN;
    const bindings = control.bindings?.map((binding) => `<code>${e(fieldOf(binding))}</code><div class="hint">${BINDING_PLACE[binding.location]}${binding.location === "body" && binding.scope ? BINDING_SCOPE[binding.scope] : ""}</div>`).join("") || absent;
    const options = control.options?.map((option) => {
      const profile = option.attributes?.profile;
      const name = profile === "short" ? "Short: " : profile === "long" ? "Long: " : "";
      const value = option.value === null ? "leave the field out" : `<code>${e(jsonText(option.value))}</code>`;
      // The exact fields an option is sent with, where they are more than the field itself: a companion field or header.
      const sent = (option.settings ?? []).length > 1 ? option.settings!.map((setting) => `${fieldOf(setting)}${setting.location === "header" ? ": " : "="}${jsonText(setting.value)}`).join(", ") : "";
      // An advisory option (`attributes.advisory`, as its source states): where it does not hold, the request gets the default, never an error.
      const advisory = option.attributes?.advisory === true ? '<div class="hint">Advisory: a request it does not hold for gets the default</div>' : "";
      return `<div>${name}${value}${sent ? `<div class="hint"><code>${e(sent)}</code></div>` : ""}${option.when ? `<div class="hint">${e(conditionText(option.when))}</div>` : ""}${advisory}</div>`;
    }).join("") || absent;
    const conditions = [control.when ? conditionText(control.when) : "", ...control.conditions].filter(Boolean).map(e).join("<br>") || (control.support === "unknown" ? UNKNOWN : "None recorded");
    return `<tr><th scope="row">${e(CONTROL_LABEL[control.id] ?? control.id)}</th><td data-label="Support">${support}</td><td class="span-row" data-label="Request field">${bindings}</td><td class="span-row" data-label="Accepted values">${options}</td><td data-label="Default">${control.default === null ? absent : control.default.value === null ? "The field left out" : `<code>${e(jsonText(control.default.value))}</code>`}</td><td class="span-row" data-label="Conditions">${conditions}</td></tr>`;
  }).join("");
  const sources = controls.flatMap((control) => control.evidence).filter((item, at, all) => all.findIndex((other) => other.url === item.url && other.date === item.date) === at);
  const source = sources.map((item) => `<a href="${e(item.url)}" rel="noopener" title="${e(item.note)}">${e(shortUrl(item.url))}</a>${item.date ? ` <span class="date">${e(item.date)}</span>` : ""}`).join(" · ");
  return `<div class="scroll"><table class="facts controls stack-phone"><thead><tr><th scope="col">Control</th><th scope="col">Support</th><th scope="col">Request field</th><th scope="col">Accepted values</th><th scope="col">Default</th><th scope="col">Conditions</th></tr></thead><tbody>${rows}</tbody></table></div>
<p class="hint controls-from">${source ? `${e(what)} from: ${source}` : `No evidence recorded for these ${e(what.toLowerCase())}.`}</p>`;
}

/** A lifetime in seconds as words: 3600 -> "1 hour", 300 -> "5 minutes". */
const lifetimeInWords = (seconds: number | null): string => {
  if (seconds === null) return "unknown";
  const [amount, unit] = seconds % 3600 === 0 ? [seconds / 3600, "hour"] : seconds % 60 === 0 ? [seconds / 60, "minute"] : [seconds, "second"];
  return `${amount} ${unit}${amount === 1 ? "" : "s"}`;
};

/**
 * What a named client asks for when its user sets nothing (`client_defaults`, since API 1.22.0), one plain line per
 * client: its main conversation on included usage and on credits, and each gateway that does the same, with the
 * version from which it does. Nothing where no client is stated.
 */
export function clientDefaultLines(controls: RequestControl[]): string {
  return controls.flatMap((control) => control.client_defaults).map((client) => {
    const main = (billing: string): string | null => {
      const rule = client.rules.find((item) => item.requests === "main_conversation" && item.billing === billing);
      return rule ? lifetimeInWords(rule.retention_s) : null;
    };
    const included = main("included_usage");
    const credits = main("usage_credits");
    if (included === null || credits === null) return "";
    // A gateway's version: from_version is the first release that follows the client's rule; every earlier one adds
    // what it adds whatever the billing state (the schema's meaning of from_version).
    const gateways = client.gateways.map((gateway) => {
      const adds = lifetimeInWords(gateway.adds.retention_s);
      const state = gateway.stops_on === "usage_credits" ? " on credits too" : gateway.stops_on === "included_usage" ? " on included usage too" : "";
      const perAccount = gateway.per_account ? ", account by account" : "";
      return gateway.from_version === null
        ? ` Through ${e(gateway.name)}: the same, from a version not yet released; every released version adds ${adds}${state}.`
        : ` Through ${e(gateway.name)}: the same from version ${e(gateway.from_version)}${perAccount}; earlier versions add ${adds}${state}.`;
    }).join("");
    const sources = [...client.evidence, ...client.gateways.flatMap((gateway) => gateway.evidence)].map((item) => `<a href="${e(item.url)}" rel="noopener" title="${e(item.note)}">${e(shortUrl(item.url))}</a>${item.date ? ` <span class="date">${e(item.date)}</span>` : ""}`).join(" · ");
    return `<p class="client-default">${e(client.name)}: ${included} on included usage, ${credits} on credits (main conversation).${gateways}</p>
<p class="hint">${e(client.name)}'s defaults from: ${sources}</p>`;
  }).join("");
}

/**
 * The limit evaluations of an entry, one row each. An evaluation whose item of the input window says it does not feed
 * the value (`chosen: false` in `measurements`: another kind of client counts on this entry) says so, as the cache
 * table does. The item is the one of the same route, client, date and raw result; the page applies no rule.
 */
export function measuredLimitRows(limits: MeasuredLimit[], measurements: readonly InputWindowMeasurement[], window: SafeValue, today: Today): string {
  const from = `<div class="hint value-from">${valueFrom(window, "The context window", today)}</div>`;
  const cell = (value: number | null, label: string): string => `<td class="num" data-label="${label}">${value === null ? UNKNOWN : exact(value)}</td>`;
  const notCounted = (limit: MeasuredLimit): boolean =>
    measurements.some((item) => !item.chosen && item.route === limit.route && item.client === limit.client && item.date === limit.date && item.source === limit.source);
  return limits
    .map(
      (limit) =>
        `<tr${notCounted(limit) ? ' class="not-counted"' : ""}><td data-label="Date">${limit.date ? `<span class="muted date">${e(limit.date)}</span>` : UNKNOWN}</td><td class="span-row" data-label="Route and client">${e(limit.route_label)}<div class="hint">${e(limit.client_label)}${notCounted(limit) ? ` ${FOR_COMPARISON_LIMIT}` : ""}</div>${notCounted(limit) ? from : ""}</td>${cell(limit.context, "Context")}${cell(limit.input_accepted, "Input accepted")}${cell(limit.input_refused, "Input refused")}${cell(limit.output, "Output limit")}${cell(limit.output_accepted, "Requested output accepted")}<td data-label="Evidence"><a href="${e(limit.source)}" rel="noopener">Raw result</a></td></tr>`,
    )
    .join("");
}

/**
 * The ways of caching the source documents. Every entry has the same table: one row for each way, supported or not.
 * Their lifetimes are items of the list of lifetimes, each with its way of caching.
 */
export function cacheDocumented(documented: CacheDocumentation, source: string): string {
  const rows = (["implicit", "explicit"] as const).map((mode) => {
    const detail = documented.modes[mode];
    const state = { supported: "Supported", unsupported: '<span class="muted">Unsupported</span>', unknown: UNKNOWN }[detail.support];
    const supported = detail.support === "supported";
    const blank = detail.support === "unsupported" ? NOT_APPLICABLE : UNKNOWN;
    return `<tr>
<th scope="row" title="${e(CACHE_MODE_TITLE[mode])}">${CACHE_MODE_WORD[mode]} <span class="chip">${mode}</span></th>
<td data-label="Supported">${state}</td>
<td class="num" data-label="Min. tokens">${supported ? (detail.min_tokens === null ? UNKNOWN : exact(detail.min_tokens)) : blank}</td>
<td class="num" data-label="Breakpoints">${supported && mode === "explicit" ? (detail.max_breakpoints === null ? UNKNOWN : exact(detail.max_breakpoints)) : supported ? NOT_APPLICABLE : blank}</td>
<td data-label="Targets">${supported && mode === "explicit" ? (detail.targets === null ? UNKNOWN : e(detail.targets.join(", "))) : supported ? NOT_APPLICABLE : blank}</td>
</tr>`;
  });
  return `<div class="scroll"><table class="facts stack-phone"><thead><tr><th scope="col">Mode</th><th scope="col">Supported</th><th scope="col" class="num">Min. tokens</th><th scope="col" class="num">Breakpoints</th><th scope="col">Targets</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>
<p class="hint">Cache modes from: ${source} · <a href="/docs/methodology/#caching">How cache modes are read</a></p>`;
}
