import { z } from "zod";
import { ErrorSchema } from "../contract.ts";
import { SITE } from "../crawl.ts";
import { DEFAULT_LIMIT, MAX_AGE_MONTHS, MAX_LIMIT, PARAMS, type ParamDoc } from "../query.ts";
import {
  AccountForecast,
  AnsweredAttempt,
  Cache,
  CacheActions,
  CacheManagement,
  CacheManagementReleases,
  CacheRules,
  Card,
  DateRange,
  Directory,
  EntryDefaults,
  EntrySummary,
  ExampleCase,
  Examples,
  Limit,
  Limits,
  Meta,
  MetaCounts,
  MetaSources,
  Meter,
  Page,
  PiWay,
  Planning,
  PlanningComparison,
  PlanningEntry,
  PlanningListingRow,
  PlanningProvider,
  PlanningResponse,
  Price,
  Profile,
  ProviderHeader,
  ProviderReadingResponse,
  ProviderReadings,
  Reading,
  ReadingLimits,
  ReadingModalities,
  Reference,
  RequestFacts,
  RequestSource,
  Retention,
  RetentionOption,
  Setting,
  Snapshot,
  SourceDates,
  SourceHealth,
  Through,
  UtcWindow,
  When,
} from "./contract.ts";
import { API_VERSION, V3_PATHS } from "./routes.ts";

export const OPENAPI_BUDGET = 200_000;

const COMPONENTS = {
  Snapshot,
  SourceHealth,
  MetaCounts,
  MetaSources,
  ProviderHeader,
  PiWay,
  Directory,
  CacheManagementReleases,
  Meta,
  Limits,
  SourceDates,
  EntryDefaults,
  CacheActions,
  CacheManagement,
  EntrySummary,
  EntryPage: Page(EntrySummary),
  When,
  DateRange,
  UtcWindow,
  Limit,
  ReadingLimits,
  ReadingModalities,
  Card,
  Meter,
  Reference,
  Price,
  Setting,
  RetentionOption,
  Retention,
  Through,
  Profile,
  Cache,
  RequestSource,
  CacheRules,
  RequestFacts,
  Reading,
  ProviderReadings,
  ProviderReadingResponse,
  PlanningComparison,
  PlanningEntry,
  PlanningListingRow,
  PlanningProvider,
  Planning,
  PlanningResponse,
  AccountForecast,
  AnsweredAttempt,
  ExampleCase,
  Examples,
  Error: ErrorSchema,
};

const component = (name: string) => `#/components/schemas/${name}`;
const ref = (name: keyof typeof COMPONENTS) => ({ $ref: component(name) });
type Schema = Record<string, unknown>;

/** Emit the shared graph once. Recursion into an anonymous schema gets its own component too. */
function schemas(): Record<string, Schema> {
  const registry = z.registry<{ id: string }>();
  for (const [id, schema] of Object.entries(COMPONENTS)) registry.add(schema, { id });
  const { schemas: { __shared, ...named } } = z.toJSONSchema(registry, { target: "draft-2020-12", uri: component });
  const all = { ...named, ...__shared?.$defs };
  const tidy = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(tidy);
    if (node === null || typeof node !== "object") return node;
    return Object.fromEntries(Object.entries(node).flatMap(([key, value]) => {
      if (key === "$schema" || key === "$id") return [];
      if (key === "$ref" && typeof value === "string") return [[key, value.replace(`${component("__shared")}#/$defs/`, component(""))]];
      return [[key, tidy(value)]];
    }));
  };
  return tidy(all) as Record<string, Schema>;
}

const text = { type: "string" };
const header = (description: string) => ({ description, schema: text });
const conditional = { name: "If-None-Match", in: "header", required: false, description: "Return 304 when a supplied validator matches.", schema: text };
const pathParam = (name: string, description: string) => ({ name, in: "path", required: true, description, schema: text });
const provider = pathParam("provider", "Exact provider ID.");
const json = (schema: Schema) => ({ "application/json": { schema } });

const responses = {
  InvalidParameters: { description: "Unknown, repeated or invalid parameter.", content: json(ref("Error")) },
  NotFound: { description: "Unknown endpoint or identifier.", content: json(ref("Error")) },
  MethodNotAllowed: { description: "Method is unavailable.", headers: { Allow: header("Allowed methods.") }, content: json(ref("Error")) },
  SnapshotUnavailable: { description: "The publication is incomplete or temporarily unavailable.", headers: { "Retry-After": header("Seconds until retry.") }, content: json(ref("Error")) },
};
const errors = Object.fromEntries(
  Object.entries({ 400: "InvalidParameters", 404: "NotFound", 405: "MethodNotAllowed", 503: "SnapshotUnavailable" })
    .map(([status, name]) => [status, { $ref: `#/components/responses/${name}` }]),
);

function queryParameters(docs: readonly ParamDoc[]): Schema[] {
  return docs.map((param) => {
    const schema: Schema =
      param.kind === "integer"
        ? param.name === "max_age_months"
          ? { type: "integer", minimum: 1, maximum: MAX_AGE_MONTHS }
          : { type: "integer", minimum: param.name === "limit" ? 1 : 0, ...(param.name === "limit" ? { maximum: MAX_LIMIT, default: DEFAULT_LIMIT } : {}) }
        : param.kind === "boolean"
          ? { type: "boolean" }
          : param.kind === "enum"
            ? { type: "string", enum: param.values }
            : { type: "string" };
    const allowed = param.kind === "list" && param.values ? ` Allowed: ${param.values.join(", ")}.` : "";
    return { name: param.name, in: "query", required: false, description: param.description + allowed, schema };
  });
}

const entryParamDescriptions: Partial<Record<(typeof PARAMS)[number]["name"], string>> = {
  lifetime_basis: "Match the basis of either safe cache lifetime.",
  min_context: "Minimum declared context capacity in tokens.",
  min_output: "Minimum safe maximum output in tokens.",
  min_input_window: "Minimum safe input window in tokens.",
  evaluated: "Whether the entry has cache or limit evaluations.",
  disagree: "Whether the entry has any source conflicts (source_conflicts is nonempty).",
  sort: "Sort key. changed is the newest non-null date among changed.models.dev, changed.providers.dev and changed.pi.dev; verified is changed.providers.dev, the newest providers.dev evidence date. Cache lifetimes are in seconds. Nulls come last in either direction. Ties use provider ID, then model ID.",
};
const entryParams = queryParameters(PARAMS.map((param) => ({ ...param, description: entryParamDescriptions[param.name] ?? param.description })));

const OPERATIONS = [
  { path: V3_PATHS.meta, id: "getMeta", summary: "Publication metadata, source health, reading directory, and provider headers", params: [], content: json(ref("Meta")) },
  { path: V3_PATHS.readings, id: "getReadings", summary: "Canonical provider readings in listing order (including listing-only models)", params: [provider], content: json(ref("ProviderReadingResponse")) },
  { path: V3_PATHS.entries, id: "listEntries", summary: "Search, filter, sort, and page through catalog entry summaries", params: entryParams, content: json(ref("EntryPage")) },
  { path: V3_PATHS.planning, id: "getPlanning", summary: "Single atomic planning snapshot across all catalog entries and provider listings", params: [], content: json(ref("PlanningResponse")) },
  { path: V3_PATHS.examples, id: "getExamples", summary: "Worked conformance examples from a pinned snapshot", params: [], content: json(ref("Examples")) },
  { path: V3_PATHS.openapi, id: "getOpenApi", summary: "The OpenAPI 3.1 description", params: [], content: json({ type: "object" }) },
];

export function openapi() {
  const paths = Object.fromEntries(OPERATIONS.map(({ path, id, summary, params, content }) => {
    const headers = {
      ETag: header("Validator for this representation."),
      ...(path === V3_PATHS.examples ? {} : {
        "X-Dataset-Version": header("Dataset identity."),
        "X-Dataset-Generated-At": header("Publication time in UTC."),
        "X-Upstream-Fetched-At": header("Time of the upstream catalog snapshot."),
      }),
    };
    const unchanged = { description: "Representation unchanged.", headers };
    const headErrors = Object.fromEntries(
      Object.entries({ 400: responses.InvalidParameters, 404: responses.NotFound, 405: responses.MethodNotAllowed, 503: responses.SnapshotUnavailable })
        .map(([status, { content: _content, ...rest }]) => [status, rest]),
    );
    return [path, {
      parameters: [...params, conditional],
      get: { operationId: id, summary, responses: { 200: { description: "OK", headers, content }, 304: unchanged, ...errors } },
      head: { operationId: `head${id[0]!.toUpperCase()}${id.slice(1)}`, summary: "Get the representation headers", responses: { 200: { description: "OK", headers }, 304: unchanged, ...headErrors } },
    }];
  }));
  return {
    openapi: "3.1.0",
    info: { title: "providers.dev API", version: API_VERSION },
    externalDocs: { description: "API guide", url: `${SITE}/docs/api/` },
    servers: [{ url: SITE }],
    paths,
    components: { schemas: schemas(), responses },
  };
}
