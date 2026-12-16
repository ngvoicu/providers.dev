// Presentation only: endpoints, parameters and response schemas come from the served OpenAPI JSON.
import { escapeHtml as e, exact, shortAge } from "./format.ts";
import type { Documentation } from "./resources.ts";
import type { Meta } from "./schema.ts";
import { V3_PATHS } from "./v3/routes.ts";

/** Summary description for API v3, used when the served OpenAPI 3.1 info block omits one. */
export const V3_API_DESCRIPTION =
  "Read-only JSON API (v3) for AI models as each provider and access method exposes them: limits, conditional pricing, prompt caching, planning, and canonical client readings. No API key required.";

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

const V3_CURL = [
  "# Publication metadata, counts, source health, providers and reading directory",
  "curl -fsS https://providers.dev/api/v3/meta",
  "",
  "# Browse and filter slim entry summaries (default 50, max 200)",
  'curl -fsS "https://providers.dev/api/v3/entries?provider=openai&limit=10"',
  "",
  "# Partition entries by whether sources disagree (source_conflicts nonempty)",
  'curl -fsS "https://providers.dev/api/v3/entries?disagree=true&limit=10"',
  "",
  "# Read a provider's complete client contract (includes listing-only models)",
  "curl -fsS https://providers.dev/api/v3/readings/openai",
  "",
  "# Fetch the single-request planning payload for all providers and listings",
  "curl -fsS https://providers.dev/api/v3/planning",
].join("\n");

const V3_GUIDE: readonly { id: string; title: string; html: string }[] = [
  {
    id: "quickstart",
    title: "Quick start",
    html: `<p><code>/api/v3/</code> is the current read-only JSON API over HTTPS with CORS enabled and no API key. Use <code>GET</code> or <code>HEAD</code> against the six routes below, described by the <a href="${V3_PATHS.openapi}">OpenAPI 3.1 schema</a> (<code>${V3_PATHS.openapi}</code>) and the <a href="${V3_PATHS.examples}">pinned worked examples</a> (<code>${V3_PATHS.examples}</code>).</p>
<pre><code>${e(V3_CURL)}</code></pre>`,
  },
  {
    id: "browsing",
    title: "Metadata, browsing and planning",
    html: `<ul>
<li><a href="${V3_PATHS.meta}"><code>${V3_PATHS.meta}</code></a> returns publication metadata (<code>contract_version: 3</code>, <code>dataset_version</code>, <code>generated_at</code>), catalog <code>counts</code>, per-source health (<code>sources</code>), the <code>providers</code> list and the <code>directory</code> of readable providers and <code>pi_routes</code>.</li>
<li><a href="${V3_PATHS.entries}?provider=openai&amp;limit=10"><code>${V3_PATHS.entries}</code></a> searches, filters, sorts and pages slim <code>EntrySummary</code> rows. Lists default to <code>50</code> rows and allow up to <code>200</code>; follow <code>next_offset</code> until it is <code>null</code>. Use <code>?canonical_id={lab}/{model}</code> to compare one model across providers and access methods.</li>
<li>Filter source disagreements with <a href="${V3_PATHS.entries}?disagree=true"><code>?disagree=true</code></a> (entries where <code>source_conflicts</code> is nonempty) or <a href="${V3_PATHS.entries}?disagree=false"><code>?disagree=false</code></a> (entries with <code>source_conflicts: []</code>). Together they partition the full catalog.</li>
<li><a href="${V3_PATHS.readings.replace("{provider}", "openai")}"><code>${V3_PATHS.readings}</code></a> returns a provider's complete domain-first client contract in one request (in vendor listing order; listing-only models set <code>listing_only: true</code>).</li>
<li><a href="${V3_PATHS.planning}"><code>${V3_PATHS.planning}</code></a> returns the atomic snapshot-consistent planning document (every provider's entries, baseline prices, limit/cache comparisons and listing rows) in one request.</li>
</ul>`,
  },
  {
    id: "pricing-rules",
    title: "Conditional when regimes and subscription rates",
    html: `<p>Pricing tables (<code>price.text</code> and each item of <code>price.other</code>), billing modes (<code>price.billing</code>) and cache regimes (<code>cache.regimes</code>) are published as ordered decision tables of <code>{ when, value }</code> rows.</p>
<p>Each <code>when</code> predicate matches optional request attributes: <code>billing_mode</code>, <code>api</code>, <code>service_tier</code>, <code>batch</code>, <code>context_tokens_gt</code>, <code>region</code>, <code>cache_hint</code>, <code>request_option</code>, <code>utc_window</code> (<code>days</code> 1–7, <code>start</code> and <code>end</code> in UTC minutes) and <code>date_range</code> (<code>from</code> and <code>until</code> ISO dates). Evaluate rows in order and take the first matching row; any unconditional fallback (<code>{}</code>) appears last. If an unknown request fact could change which row wins, treat the result as unknown rather than guessing.</p>
<p>Subscription entries separate how usage is billed from how it is valued for comparison:</p>
<ul>
<li><code>price.billing</code> resolves to <code>per_use</code> (charged directly by token or unit), <code>included</code> (covered by the subscription plan) or <code>null</code> (unknown).</li>
<li><code>price.reference</code> carries inherited API-equivalent reference valuation when an entry tracks a priced API counterpart: <code>{ status: "known", ref, text?, other? }</code> names the referenced API entry and attaches its rate tables only when they differ from the active schedule, while <code>{ status: "unknown", reason }</code> states why none is published (<code>not_listed</code>, <code>no_api_model</code>, <code>not_established</code> or <code>unpriced</code>).</li>
<li><code>price.promotional: true</code> marks promotional rates with no published successor price for automated consumers, while optional <code>price.conditions</code> preserves human-readable rate warnings (such as peak-hour multipliers or subscription usage credits).</li>
<li>On <code>${V3_PATHS.entries}</code> list rows, <code>price</code> previews standard synchronous text at base context: <code>price.basis</code> distinguishes <code>per_use</code> from <code>reference</code>, and <code>price.conditional</code> marks entries with conditional <code>when</code> rows.</li>
<li>Price each observed cache-write bucket using the matching retention key in <code>Card.cache_write</code> (omitted when empty).</li>
</ul>`,
  },
  {
    id: "cache",
    title: "Prompt caching and shorthands",
    html: `<p><code>cache</code> uses compact shorthands that expand losslessly to full decision tables:</p>
<ul>
<li><code>cache</code> omitted means support is <code>unknown</code> with no profiles or regimes.</li>
<li><code>{ support: "no" }</code> means caching is not supported.</li>
<li><code>{ support: "yes" }</code> (without <code>profiles</code>) means implicit caching is supported with an unknown lifetime (<code>short_profile: "implicit"</code>, single unconditional regime).</li>
<li>When <code>profiles</code> is present and <code>regimes</code> is omitted, the sole unconditional regime selects <code>short_profile</code>.</li>
<li>Each profile exposes <code>rely_on_s</code> (where measured, the <a href="/docs/methodology/#pooled-lifetime">pooled lifetime</a> of the evaluations that count), documented <code>retention_s</code>, <code>source</code>, <code>date</code>, <code>hit_rate_inside</code>, pooled <code>hits</code> and <code>checks</code> totals, and per-client overrides under <code>through</code> (only where a side-by-side measurement proved that client lower).</li>
<li><code>cache.retention</code> publishes request options (<code>profile</code>, optional <code>when</code>, and wire <code>settings</code>). An omitted <code>default</code> means <code>short_profile</code>; explicit <code>default: null</code> means no default retention profile applies when the client leaves the setting out.</li>
</ul>`,
  },
  {
    id: "unknown",
    title: "Unknown, zero and empty",
    html: `<p><code>null</code> or an omitted optional property means unknown — never zero and never unlimited. <code>0</code> is a stated value (for example a free rate or a zero-second cache lifetime). <code>[]</code> is a known empty set (for example <code>effort_levels: []</code> means reasoning is unsupported). Limits publish <code>value</code> (including explicit <code>value: null</code> when deliberately withheld), <code>source</code>, optional <code>date</code> and optional <code>at_least: true</code> on lower-bound input windows.</p>`,
  },
  {
    id: "reading",
    title: "Reading a provider and snapshot consistency",
    html: `<p><a href="${V3_PATHS.readings.replace("{provider}", "openai")}"><code>${V3_PATHS.readings}</code></a> returns a provider's complete client contract in one request in vendor listing order. Derive Pi lookup pairs locally from <code>meta.directory.pi_routes</code> and each reading's <code>[model, ...(variants ?? [])]</code> (preferring entries over <code>listing_only: true</code> rows).</p>
<p>Discover all readable provider IDs from <code>directory.providers</code> in <code>${V3_PATHS.meta}</code>. Compare <code>contract_version</code>, <code>dataset_version</code> and <code>generated_at</code> across metadata, readings and planning requests used together; if they differ, refresh metadata and retry the set. The <a href="${V3_PATHS.examples}">worked examples</a> (<code>${V3_PATHS.examples}</code>) are pinned to their own snapshot for offline conformance tests.</p>
<p>Store each response's <code>ETag</code> and send it in <code>If-None-Match</code> to revalidate (<code>304 Not Modified</code>). <code>HEAD</code> returns the same headers as <code>GET</code> without a body. Error responses return JSON matching <code>Error</code> with status <code>400</code> (invalid parameters), <code>404</code> (unknown route or ID), <code>405</code> (unsupported method, with <code>Allow</code>) or <code>503</code> (snapshot temporarily unavailable, with <code>Retry-After</code>).</p>`,
  },
  {
    id: "legacy-v1",
    title: "Legacy API v1 (retired)",
    html: `<p>API v1 (<code>/api/v1/</code>, <code>/api.json</code> and legacy <code>/data/</code> exports) was retired on 2026-12-07 and returns <code>410 Gone</code> with a <code>Link</code> header pointing to <code>${V3_PATHS.openapi}</code>. Use <code>/api/v3/</code> instead. <span id="working-day">The working-day benchmark JSON is served at <a href="/data/benchmarks/working-day.json"><code>/data/benchmarks/working-day.json</code></a> (runs at <code>/data/benchmarks/working-day/runs/{run}.json</code>, scenarios at <code>/data/benchmarks/working-day/scenarios/{version}.json</code>).</span></p>`,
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
  const isV3 = document.info.version.startsWith("3.") || Object.keys(document.paths).some((path) => path.startsWith("/api/v3/"));
  const description = document.info.description ?? V3_API_DESCRIPTION;
  const xGuide = document["x-guide"];
  const guideSections = xGuide
    ? xGuide.map(({ id, title, paragraphs }) => ({ id, title, html: paragraphs.map((p) => `<p>${inline(p)}</p>`).join("") }))
    : isV3 ? V3_GUIDE : [];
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
  const metaLinks = isV3
    ? `<a href="${V3_PATHS.openapi}">OpenAPI 3.1 JSON</a> · <a href="${V3_PATHS.examples}">Worked examples</a>`
    : `<a href="${V3_PATHS.openapi}">OpenAPI JSON</a>`;
  return documentHtml({
    title: "API",
    description,
    lead: description,
    toc,
    body_html: `<p class="hint mt-3">Version ${e(document.info.version)} · ${metaLinks}</p>${guideSections.map((section) => `<section class="prose"><h2 id="${e(section.id)}">${e(section.title)}</h2>${section.html}</section>`).join("")}<h2 id="endpoints">Endpoints</h2>${endpoints}<h2 id="fields">Response schemas</h2>${fields}`,
  });
}
