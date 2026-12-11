// Presentation only: endpoints, parameters and response schemas come from the served OpenAPI JSON.
import { escapeHtml as e, exact, shortAge } from "./format.ts";
import type { Documentation } from "./resources.ts";
import type { Meta } from "./schema.ts";
import { V2_PATHS } from "./v2/routes.ts";

/** Summary description for API v2, used when the served OpenAPI 3.1 info block omits one. */
export const V2_API_DESCRIPTION =
  "Read-only JSON API (v2) for AI models as each provider and access method exposes them: limits, conditional pricing, prompt caching, request controls and canonical client readings. No API key required.";

/** The fields of /api/v1/meta that authored text can name in a slot. */
const META_SLOTS = {
  stale_after_days: (meta: Meta) => exact(meta.stale_after_days),
  // Each age as the column heads of the results by age write it ("2.5 min", "1 h 15"), in the published order.
  cache_ages_s: (meta: Meta) => wordList(meta.cache_ages_s.map(shortAge)),
  // The counting rules of the evaluations, as the measurements file gives them (`counting_rules`).
  counting_rules_doc: (meta: Meta) => (meta.counting_rules ? `<a href="${e(meta.counting_rules.doc)}" rel="noopener">groundtruth's counting rules</a>` : "groundtruth's counting rules"),
  counting_rules_min_samples: (meta: Meta) => (meta.counting_rules ? exact(meta.counting_rules.min_samples) : "Unknown"),
  counting_rules_sparse_ratio: (meta: Meta) => (meta.counting_rules ? exact(meta.counting_rules.sparse_ratio) : "Unknown"),
} as const;

/** "a", "a and b", "a, b and c". */
const wordList = (items: readonly string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/**
 * Authored text is compiled with the templates and holds no published value: where it states one, it names the field
 * of meta in a slot, `<span data-meta="stale_after_days"><code>stale_after_days</code></span>`. A page prints
 * the field there, from the meta it read for this response.
 */
export function fillMetaSlots(document: Documentation, meta: Meta): Documentation {
  const body_html = document.body_html.replace(/<span data-meta="([a-z_]+)">(?:<code>[a-z_]+<\/code>)?<\/span>/g, (slot, name: string) =>
    name in META_SLOTS ? `<span data-meta="${name}">${META_SLOTS[name as keyof typeof META_SLOTS](meta)}</span>` : slot);
  return { ...document, body_html };
}

type Schema = Record<string, unknown>;
type Parameter = Schema & { name: string; in: string; description?: string; required?: boolean; schema: Schema };
export interface OpenApiDocument {
  info: { title: string; version: string; description?: string };
  paths: Record<string, { parameters?: Parameter[]; get: { summary: string; description?: string; parameters?: Parameter[]; responses: Record<string, Schema> } }>;
  components: { schemas: Record<string, Schema> };
  "x-guide"?: { id: string; title: string; paragraphs: string[] }[];
}

const JSON_KINDS = ["string", "number", "boolean", "null", "array", "object"] as const;

function isJsonValueSchema(schema: Schema | undefined): boolean {
  if (!schema || !Array.isArray(schema.anyOf)) return false;
  const kinds = (schema.anyOf as Schema[]).map((item) => item.type);
  return JSON_KINDS.every((kind) => kinds.includes(kind));
}

function isAnonymousJsonSchema(name: string, schema: Schema | undefined): boolean {
  return /^schema\d+$/.test(name) && isJsonValueSchema(schema);
}

/**
 * The name of a schema a field refers to inside its component (`$defs`), which the JSON Schema export names
 * `__schema0` and the like: the component it is a copy of (Condition), "JSON value" for any JSON, else what it is.
 * An internal name is never printed.
 */
function defName(def: Schema | undefined, components: Record<string, Schema>): string {
  if (!def) return "JSON value";
  const bare = (schema: Schema): string => JSON.stringify({ ...schema, $defs: undefined, description: undefined });
  const named = Object.entries(components).find(([, schema]) => bare(schema) === bare(def) || (typeof def.description === "string" && def.description === schema.description));
  if (named) return named[0];
  if (isJsonValueSchema(def)) return "JSON value";
  return "JSON value or nested schema";
}

function typeOf(schema: Schema = {}, defs: Record<string, Schema> = {}, components: Record<string, Schema> = {}): string {
  if (typeof schema.$ref === "string") {
    const at = schema.$ref.indexOf("/$defs/");
    if (at !== -1) return defName(defs[schema.$ref.slice(at + 7)], components);
    const name = schema.$ref.split("/").at(-1)!;
    return isAnonymousJsonSchema(name, components[name]) ? "JSON value" : name;
  }
  const inner = (item: Schema): string => typeOf(item, defs, components);
  if (Array.isArray(schema.enum)) return schema.enum.map((value) => JSON.stringify(value)).join(" | ");
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (Array.isArray(schema.oneOf)) return (schema.oneOf as Schema[]).map(inner).join(" | ");
  if (Array.isArray(schema.anyOf)) return (schema.anyOf as Schema[]).map(inner).join(" | ");
  if (Array.isArray(schema.type)) return schema.type.join(" | ");
  if (schema.type === "array") {
    const item = inner(schema.items as Schema);
    return item.includes(" | ") ? `(${item})[]` : `${item}[]`;
  }
  if (schema.type === "object") {
    const props = schema.properties as Record<string, Schema> | undefined;
    if (props && Object.keys(props).length === 2 && "when" in props && "value" in props) {
      return `{ when: ${inner(props.when!)}, value: ${inner(props.value!)} }`;
    }
    if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
      return `Record<string, ${inner(schema.additionalProperties as Schema)}>`;
    }
  }
  return typeof schema.type === "string" ? schema.type : "any";
}

/** Text of the OpenAPI document as HTML: escaped, with `code` in backticks set as code. */
const inline = (text: string): string => e(text).replace(/`([^`]+)`/g, "<code>$1</code>");

const V2_CURL = [
  "# Publication metadata, counts and reading directory",
  "curl -fsS https://providers.dev/api/v2/meta",
  "",
  "# Browse and filter slim entry summaries (default 50, max 200)",
  'curl -fsS "https://providers.dev/api/v2/entries?provider=openai&limit=10"',
  "",
  "# Partition entries by whether sources disagree (source_conflicts nonempty)",
  'curl -fsS "https://providers.dev/api/v2/entries?disagree=true&limit=10"',
  "",
  "# Read one entry (URL-encode each segment; model IDs may contain slashes)",
  "curl -fsS https://providers.dev/api/v2/entries/openai/gpt-6.2-astra",
  "",
  "# Include citations/provenance and cache/limit evaluation runs",
  'curl -fsS "https://providers.dev/api/v2/entries/openai/gpt-6.2-astra?expand=evidence,evaluations"',
  "",
  "# Read a provider's complete client contract (includes listing-only models)",
  "curl -fsS https://providers.dev/api/v2/readings/openai",
].join("\n");

const V2_GUIDE: readonly { id: string; title: string; html: string }[] = [
  {
    id: "quickstart",
    title: "Quick start",
    html: `<p><code>/api/v2/</code> is the current read-only JSON API over HTTPS with CORS enabled and no API key. Use <code>GET</code> or <code>HEAD</code> against the paths below, described by the <a href="${V2_PATHS.openapi}">OpenAPI 3.1 schema</a> (<code>${V2_PATHS.openapi}</code>), the <a href="${V2_PATHS.docs}">compact standalone guide</a> (<code>${V2_PATHS.docs}</code>) and the <a href="${V2_PATHS.examples}">pinned worked examples</a> (<code>${V2_PATHS.examples}</code>).</p>
<pre><code>${e(V2_CURL)}</code></pre>`,
  },
  {
    id: "browsing",
    title: "Browsing, filtering and expansion",
    html: `<ul>
<li><a href="${V2_PATHS.meta}"><code>${V2_PATHS.meta}</code></a> returns publication metadata (<code>contract_version</code>, <code>dataset_version</code>, <code>generated_at</code>), counts, sync status, source attributions, open issues and the <code>directory</code> of readable providers (including listing-only providers) and <code>pi_routes</code>.</li>
<li><a href="${V2_PATHS.entries}?provider=openai&amp;limit=10"><code>${V2_PATHS.entries}</code></a> searches, filters, sorts and pages slim <code>EntrySummary</code> rows. Lists default to <code>50</code> rows and allow up to <code>200</code>; follow <code>next_offset</code> until it is <code>null</code>. Use <code>?canonical_id={lab}/{model}</code> to compare one model across providers and access methods.</li>
<li>Filter source disagreements with <a href="${V2_PATHS.entries}?disagree=true"><code>?disagree=true</code></a> (entries where <code>source_conflicts</code> is nonempty) or <a href="${V2_PATHS.entries}?disagree=false"><code>?disagree=false</code></a> (entries with <code>source_conflicts: []</code>). Together they partition the full catalog.</li>
<li><a href="${V2_PATHS.providers}"><code>${V2_PATHS.providers}</code></a> lists catalog providers. <code>${V2_PATHS.provider}</code> returns one provider header together with all of its slim entry summaries.</li>
<li><code>${V2_PATHS.entry}</code> returns one entry's limits, pricing decision tables, cache profiles and request controls without bulky citation or evaluation arrays by default. Encode the provider and model identifiers separately; a model identifier may contain slashes.</li>
</ul>
<p>Add <code>?expand=evidence</code> for citations, provenance changes, source statements, raw prices and Pi values, or <code>?expand=evaluations</code> for cache evaluation runs, measured limits, cache selections and cache proofs. Pass <code>?expand=evidence,evaluations</code> in a single comma-separated parameter (each name at most once) to include both. Requested expansion keys are always present, even when their arrays are empty, and key order is canonicalized so <code>?expand=evaluations,evidence</code> shares the same body and <code>ETag</code> as <code>?expand=evidence,evaluations</code>.</p>`,
  },
  {
    id: "pricing-rules",
    title: "Conditional when regimes and subscription rates",
    html: `<p>Pricing tables (<code>pricing.rates.text</code> and each item of <code>pricing.rates.other</code>), billing modes (<code>pricing.billing</code>), cache regimes (<code>cache.regimes</code>) and control defaults (<code>controls[...].default</code>) are published as ordered decision tables of <code>{ when, value }</code> rows.</p>
<p>Each <code>when</code> predicate matches optional request attributes: <code>billing_mode</code>, <code>api</code>, <code>service_tier</code>, <code>batch</code>, <code>context_tokens_gt</code>, <code>region</code>, <code>cache_hint</code>, <code>request_option</code>, <code>utc_window</code> (<code>days</code> 1–7, <code>start</code> and <code>end</code> in UTC minutes) and <code>date_range</code> (<code>from</code> and <code>until</code> ISO dates). Evaluate rows in order and take the first matching row; any unconditional fallback (<code>{}</code>) appears last. If an unknown request fact could change which row wins, treat the result as unknown rather than guessing.</p>
<p>Subscription entries separate how usage is billed from how it is valued for comparison:</p>
<ul>
<li><code>pricing.billing</code> resolves to <code>per_use</code> (charged directly by token or unit), <code>included</code> (covered by the subscription plan) or <code>null</code> (unknown).</li>
<li><code>pricing.reference</code> carries inherited API-equivalent reference valuation when an entry tracks a priced API counterpart: <code>{ status: "known", ref, rates? }</code> names the referenced API entry and attaches its <code>rates</code> table when inherited, while <code>{ status: "unknown", ref: null, reason }</code> states why none is published (<code>not_listed</code>, <code>no_api_model</code>, <code>not_established</code> or <code>unpriced</code>).</li>
<li>On <code>${V2_PATHS.entries}</code> list rows, <code>price</code> previews standard synchronous text at base context: <code>price.basis</code> distinguishes <code>per_use</code> from <code>reference</code>, and <code>price.conditional</code> marks entries with conditional <code>when</code> rows.</li>
<li><code>pricing.rates.withheld</code> records meters whose upstream condition cannot be represented cleanly (<code>reason: "unsupported_condition"</code>). Price each observed cache-write bucket using the matching retention key in <code>Card.cache_write</code>.</li>
</ul>`,
  },
  {
    id: "cache",
    title: "Prompt caching and controls",
    html: `<p><code>cache</code> exposes <code>support</code> (<code>yes</code>, <code>no</code> or <code>unknown</code>), <code>short_profile</code> and <code>long_profile</code> keys, named <code>profiles</code> and the <code>regimes</code> decision table. Each profile separates documented retention (<code>retention_s</code>), the lifetime to rely on (<code>rely_on_s</code>: where measured, the <a href="/docs/methodology/#pooled-lifetime">pooled lifetime</a> of the evaluations that count), <code>hit_rate_inside</code> (of the pooled checks up to <code>rely_on_s</code>, the share that hit: 0.95 or more is every or nearly every check, below 0.95 is best effort, <code>null</code> where the lifetime is not measured or is 0), <code>documented</code> comparison status (<code>contradicted</code>, <code>not_contradicted</code> or <code>unavailable</code>) and <code>pi_standing</code>, the clients the pool holds (<code>measured_with</code>), <code>through</code> (a lower lifetime for one client, only where a side-by-side measurement proved that client lower; <code>{}</code> otherwise) and <code>checks</code> (one row per evaluation with a lifetime; <code>counts</code> marks those the value is pooled from).</p>
<p><code>controls</code> publishes <code>cache.retention</code> and <code>service_tier</code> with <code>support</code>, ordered <code>default</code> rows and request <code>options</code> (<code>value</code>, <code>when</code>, wire <code>settings</code> with <code>location</code>, <code>path</code>, <code>scope</code> and <code>value</code>, and the linked <code>profile</code>). Prefer explicit request settings before eligible defaults. Per-API effort defaults, update support, effort levels and implicit/explicit cache modes live under <code>apis</code>.</p>
<p>With <code>?expand=evaluations</code>, <code>evaluations.cache_proofs</code> reports whether each measured cache lifetime meets the proof bar (<code>met</code>, <code>met_by</code>, <code>clients_present</code>, <code>clients_missing</code>, <code>not_applicable</code>, <code>evaluation_ids</code>), and each item of <code>evaluations.cache</code> carries <code>prompt_tokens</code>, <code>proof</code> (<code>met</code> and <code>reasons</code>) and <code>replaced_by</code>. Measured limits carry no proof. See <a href="/docs/methodology/#proven">proven lifetimes</a> for the bar.</p>`,
  },
  {
    id: "unknown",
    title: "Unknown, zero and empty",
    html: `<p><code>null</code> means unknown — never zero and never unlimited. <code>0</code> is a stated value (for example a free rate or a zero-second cache lifetime). <code>[]</code> is a known empty set. Input limits (<code>context</code>, <code>input_cap</code>, <code>input_window</code>) and output limits (<code>max_output</code>) are separate bounds; <code>limit_notes</code> marks lower bounds (<code>at_least: true</code>) and explains known gaps (<code>reason</code>).</p>`,
  },
  {
    id: "reading",
    title: "Reading a provider and snapshot consistency",
    html: `<p><a href="${V2_PATHS.readings.replace("{provider}", "openai")}"><code>${V2_PATHS.readings}</code></a> returns a provider's complete client contract in one request. Rows with <code>entry: false</code> represent listing-only models with no catalog entry. Each row includes vendor listing <code>offers</code> with <code>position</code> so clients can reproduce the vendor's listing order, <code>pi</code> pairings (<code>api_key</code> and <code>login</code>) and limit <code>comparison</code> records.</p>
<p>Discover all readable provider IDs from <code>directory.providers</code> in <code>${V2_PATHS.meta}</code>. Compare <code>contract_version</code>, <code>dataset_version</code> and <code>generated_at</code> across metadata, readings and any expanded entry requests used together; if they differ, refresh metadata and retry the set. The <a href="${V2_PATHS.examples}">worked examples</a> (<code>${V2_PATHS.examples}</code>) are pinned to their own snapshot for offline conformance tests.</p>
<p>Store each response's <code>ETag</code> and send it in <code>If-None-Match</code> to revalidate (<code>304 Not Modified</code>). <code>HEAD</code> returns the same headers as <code>GET</code> without a body, and different expansion sets carry distinct validators. Error responses return JSON matching <code>Error</code> with status <code>400</code> (invalid parameters), <code>404</code> (unknown route or ID), <code>405</code> (unsupported method, with <code>Allow</code>) or <code>503</code> (snapshot temporarily unavailable, with <code>Retry-After</code>).</p>`,
  },
  {
    id: "legacy-v1",
    title: "Legacy API v1 (retired)",
    html: `<p>API v1 (<code>/api/v1/</code>, <code>/api.json</code> and legacy <code>/data/</code> exports) was retired on 2026-12-07 and returns <code>410 Gone</code> with a <code>Link</code> header pointing to <code>${V2_PATHS.openapi}</code>. Use <code>/api/v2/</code> instead. <span id="working-day">The working-day benchmark JSON is served at <a href="/data/benchmarks/working-day.json"><code>/data/benchmarks/working-day.json</code></a> (runs at <code>/data/benchmarks/working-day/runs/{run}.json</code>, scenarios at <code>/data/benchmarks/working-day/scenarios/{version}.json</code>).</span></p>`,
  },
];

function pathParameters(pathItem: OpenApiDocument["paths"][string]): Parameter[] {
  const seen = new Set<string>();
  const combined: Parameter[] = [];
  for (const param of [...(pathItem.parameters ?? []), ...(pathItem.get.parameters ?? [])]) {
    const key = `${param.in}:${param.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    combined.push(param);
  }
  return combined;
}

export function documentHtml(document: Documentation): string {
  const links = document.toc.map((item) => `<a href="#${e(item.id)}">${e(item.label)}</a>`).join("");
  // The contents sit beside the text where there is room, and under the title where there is not.
  return `<div class="grid gap-10 lg:grid-cols-[13rem_minmax(0,1fr)]"><aside class="hidden lg:block"><nav class="toc" aria-label="On this page"><p>On this page</p>${links}</nav></aside><article class="min-w-0"><header class="prose"><h1>${e(document.title)}</h1><p class="lead !mt-3">${inline(document.lead)}</p></header><nav class="toc toc-inline lg:hidden" aria-label="On this page"><p>On this page</p>${links}</nav>${document.body_html}</article></div>`;
}

export function openapiHtml(document: OpenApiDocument): string {
  const isV2 = document.info.version.startsWith("2.") || Object.keys(document.paths).some((path) => path.startsWith("/api/v2/"));
  const description = document.info.description ?? V2_API_DESCRIPTION;
  const xGuide = document["x-guide"];
  const guideSections = xGuide
    ? xGuide.map(({ id, title, paragraphs }) => ({ id, title, html: paragraphs.map((p) => `<p>${inline(p)}</p>`).join("") }))
    : isV2 ? V2_GUIDE : [];
  const toc = [...guideSections.map(({ id, title }) => ({ id, label: title })), { id: "endpoints", label: "Endpoints" }, { id: "fields", label: "Response schemas" }];
  const endpoints = Object.entries(document.paths).map(([path, pathItem]) => {
    const { get } = pathItem;
    const params = pathParameters(pathItem);
    return `<section class="mt-8"><h3><code>GET ${e(path)}</code></h3><p>${e(get.summary)}</p>${get.description ? `<p class="hint mt-2">${inline(get.description)}</p>` : ""}
    ${params.length ? `<div class="scroll mt-3"><table class="facts stack-phone"><thead><tr><th>Parameter</th><th>Location</th><th>Value</th><th>Meaning</th></tr></thead><tbody>${params.map((param) => `<tr><th class="nowrap" data-label="Parameter"><code>${e(param.name)}</code>${param.required ? " *" : ""}</th><td data-label="Location">${e(param.in)}</td><td data-label="Value"><code>${e(typeOf(param.schema, {}, document.components.schemas))}</code>${param.schema.default !== undefined ? `<div class="hint">Default: ${e(String(param.schema.default))}</div>` : ""}</td><td class="span-row" data-label="Meaning">${e(param.description ?? "")}</td></tr>`).join("")}</tbody></table></div>` : ""}
    <details class="mt-3"><summary>Response schemas and headers</summary><pre>${e(JSON.stringify(get.responses, null, 2))}</pre></details></section>`;
  }).join("");
  const fields = Object.entries(document.components.schemas)
    .filter(([name, schema]) => !isAnonymousJsonSchema(name, schema))
    .map(([name, schema]) => {
      const variants = (Array.isArray(schema.oneOf) ? schema.oneOf : Array.isArray(schema.anyOf) ? schema.anyOf : [schema]) as Schema[];
      const defs = (schema.$defs ?? {}) as Record<string, Schema>;
      const typeText = (field: Schema | undefined): string => typeOf(field, defs, document.components.schemas);
      const rows = variants.flatMap((variant) => {
        const required = new Set((variant.required as string[]) ?? []);
        const properties = (variant.properties ?? {}) as Record<string, Schema>;
        const discriminator = variants.length > 1
          ? Object.values(properties).find((field) => field.const !== undefined) ?? properties.kind
          : undefined;
        const prefix = discriminator ? `${typeText(discriminator)}.` : "";
        return Object.entries(properties).map(([key, field]) => `<tr><th class="nowrap" data-label="Field (* required)"><code>${e(prefix + key)}${required.has(key) ? "*" : ""}</code></th><td class="span-row" data-label="Type"><code>${e(typeText(field))}</code></td><td class="span-row" data-label="Meaning">${e(String(field.description ?? ""))}</td></tr>`);
      });
      const note = typeof schema.description === "string" && schema.description.length > 0 ? `<p class="hint mt-2">${e(schema.description)}</p>` : "";
      return `<section class="mt-8" id="${e(name.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase())}"><h3>${e(name)}</h3>${note}${rows.length ? `<div class="scroll mt-3"><table class="facts stack-phone"><thead><tr><th>Field (* required)</th><th>Type</th><th>Meaning</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>` : ""}${Array.isArray(schema.examples) ? schema.examples.map((example) => `<details class="mt-3"><summary>Example (fictional)</summary><pre>${e(JSON.stringify(example, null, 2))}</pre></details>`).join("") : ""}<details class="mt-3"><summary>Full JSON Schema</summary><pre>${e(JSON.stringify(schema, null, 2))}</pre></details></section>`;
    }).join("");
  const metaLinks = isV2
    ? `<a href="${V2_PATHS.openapi}">OpenAPI 3.1 JSON</a> · <a href="${V2_PATHS.examples}">Worked examples</a> · <a href="${V2_PATHS.docs}">Compact guide</a>`
    : `<a href="${V2_PATHS.openapi}">OpenAPI JSON</a>`;
  return documentHtml({
    title: "API",
    description,
    lead: description,
    toc,
    body_html: `<p class="hint mt-3">Version ${e(document.info.version)} · ${metaLinks}</p>${guideSections.map((section) => `<section class="prose"><h2 id="${e(section.id)}">${e(section.title)}</h2>${section.html}</section>`).join("")}<h2 id="endpoints">Endpoints</h2>${endpoints}<h2 id="fields">Response schemas</h2>${fields}`,
  });
}
