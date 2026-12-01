// Presentation only: all descriptions, fields and examples come from the served OpenAPI JSON.
import { escapeHtml as e, exact, shortAge } from "./format.ts";
import type { Documentation } from "./resources.ts";
import type { Meta } from "./schema.ts";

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
 * of /api/v1/meta in a slot, `<span data-meta="stale_after_days"><code>stale_after_days</code></span>`. A page prints
 * the field there, from the meta it read for this response.
 */
export function fillMetaSlots(document: Documentation, meta: Meta): Documentation {
  const body_html = document.body_html.replace(/<span data-meta="([a-z_]+)">(?:<code>[a-z_]+<\/code>)?<\/span>/g, (slot, name: string) =>
    name in META_SLOTS ? `<span data-meta="${name}">${META_SLOTS[name as keyof typeof META_SLOTS](meta)}</span>` : slot);
  return { ...document, body_html };
}

type Schema = Record<string, unknown>;
export interface OpenApiDocument {
  info: { title: string; version: string; description: string };
  paths: Record<string, { get: { summary: string; description?: string; parameters?: (Schema & { name: string; in: string; description?: string; required?: boolean; schema: Schema })[]; responses: Record<string, Schema> } }>;
  components: { schemas: Record<string, Schema> };
  "x-guide"?: { id: string; title: string; paragraphs: string[] }[];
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
  const kinds = Array.isArray(def.anyOf) ? (def.anyOf as Schema[]).map((item) => item.type) : [];
  if (["string", "number", "boolean", "null", "array", "object"].every((kind) => kinds.includes(kind))) return "JSON value";
  return "JSON value or nested schema";
}

function typeOf(schema: Schema = {}, defs: Record<string, Schema> = {}, components: Record<string, Schema> = {}): string {
  if (typeof schema.$ref === "string") {
    const at = schema.$ref.indexOf("/$defs/");
    return at === -1 ? schema.$ref.split("/").at(-1)! : defName(defs[schema.$ref.slice(at + 7)], components);
  }
  const inner = (item: Schema): string => typeOf(item, defs, components);
  if (Array.isArray(schema.enum)) return schema.enum.map((value) => JSON.stringify(value)).join(" | ");
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (Array.isArray(schema.anyOf)) return (schema.anyOf as Schema[]).map(inner).join(" | ");
  if (Array.isArray(schema.type)) return schema.type.join(" | ");
  if (schema.type === "array") return `${inner(schema.items as Schema)}[]`;
  return typeof schema.type === "string" ? schema.type : "any";
}

/** Text of the OpenAPI document as HTML: escaped, with `code` in backticks set as code. */
const inline = (text: string): string => e(text).replace(/`([^`]+)`/g, "<code>$1</code>");

export function documentHtml(document: Documentation): string {
  const links = document.toc.map((item) => `<a href="#${e(item.id)}">${e(item.label)}</a>`).join("");
  // The contents sit beside the text where there is room, and under the title where there is not.
  return `<div class="grid gap-10 lg:grid-cols-[13rem_minmax(0,1fr)]"><aside class="hidden lg:block"><nav class="toc" aria-label="On this page"><p>On this page</p>${links}</nav></aside><article class="min-w-0"><header class="prose"><h1>${e(document.title)}</h1><p class="lead !mt-3">${inline(document.lead)}</p></header><nav class="toc toc-inline lg:hidden" aria-label="On this page"><p>On this page</p>${links}</nav>${document.body_html}</article></div>`;
}

export function openapiHtml(document: OpenApiDocument): string {
  const guide = document["x-guide"] ?? [];
  const toc = [...guide.map(({ id, title }) => ({ id, label: title })), { id: "endpoints", label: "Endpoints" }, { id: "fields", label: "Response schemas" }];
  const endpoints = Object.entries(document.paths).map(([path, { get }]) => `<section class="mt-8"><h3><code>GET ${e(path)}</code></h3><p>${e(get.summary)}</p>${get.description ? `<p class="hint mt-2">${inline(get.description)}</p>` : ""}
    ${get.parameters?.length ? `<div class="scroll mt-3"><table class="facts stack-phone"><thead><tr><th>Parameter</th><th>Location</th><th>Value</th><th>Meaning</th></tr></thead><tbody>${get.parameters.map((param) => `<tr><th class="nowrap" data-label="Parameter"><code>${e(param.name)}</code>${param.required ? " *" : ""}</th><td data-label="Location">${e(param.in)}</td><td data-label="Value"><code>${e(typeOf(param.schema))}</code>${param.schema.default !== undefined ? `<div class="hint">Default: ${e(String(param.schema.default))}</div>` : ""}</td><td class="span-row" data-label="Meaning">${e(param.description ?? "")}</td></tr>`).join("")}</tbody></table></div>` : ""}
    <details class="mt-3"><summary>Response schemas and headers</summary><pre>${e(JSON.stringify(get.responses, null, 2))}</pre></details></section>`).join("");
  const fields = Object.entries(document.components.schemas).map(([name, schema]) => {
    const variants = (Array.isArray(schema.anyOf) ? schema.anyOf : [schema]) as Schema[];
    const defs = (schema.$defs ?? {}) as Record<string, Schema>;
    const typeText = (field: Schema | undefined): string => typeOf(field, defs, document.components.schemas);
    const rows = variants.flatMap((variant) => {
      const required = new Set((variant.required as string[]) ?? []);
      const properties = (variant.properties ?? {}) as Record<string, Schema>;
      const prefix = variants.length > 1 ? `${typeText(properties.kind)}.` : "";
      return Object.entries(properties).map(([key, field]) => `<tr><th class="nowrap" data-label="Field (* required)"><code>${e(prefix + key)}${required.has(key) ? "*" : ""}</code></th><td class="span-row" data-label="Type"><code>${e(typeText(field))}</code></td><td class="span-row" data-label="Meaning">${e(String(field.description ?? ""))}</td></tr>`);
    });
    return `<section class="mt-8" id="${e(name.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase())}"><h3>${e(name)}</h3><p class="hint mt-2">${e(String(schema.description ?? ""))}</p>${rows.length ? `<div class="scroll mt-3"><table class="facts stack-phone"><thead><tr><th>Field (* required)</th><th>Type</th><th>Meaning</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>` : ""}${Array.isArray(schema.examples) ? schema.examples.map((example) => `<details class="mt-3"><summary>Example (fictional)</summary><pre>${e(JSON.stringify(example, null, 2))}</pre></details>`).join("") : ""}<details class="mt-3"><summary>Full JSON Schema</summary><pre>${e(JSON.stringify(schema, null, 2))}</pre></details></section>`;
  }).join("");
  return documentHtml({ title: "API", description: document.info.description, lead: document.info.description, toc, body_html: `<p class="hint mt-3">Version ${e(document.info.version)} · <a href="/api/v1/openapi.json">OpenAPI JSON</a></p>${guide.map((section) => `<section class="prose"><h2 id="${e(section.id)}">${e(section.title)}</h2>${section.paragraphs.map((p) => `<p>${inline(p)}</p>`).join("")}</section>`).join("")}<h2 id="endpoints">Endpoints</h2>${endpoints}<h2 id="fields">Response schemas</h2>${fields}` });
}
