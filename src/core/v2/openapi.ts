import { z } from "zod";
import { ErrorSchema, EvaluationProofSchema, EvidenceSchema, LifetimeProofSchema, MeasuredLimitSchema, PiValueSchema, PriceStatementSchema, ProvenanceSchema, SourceValueSchema } from "../contract.ts";
import { SITE } from "../crawl.ts";
import { queryParameters } from "../openapi.ts";
import { PARAMS, PROVIDER_PARAMS } from "../query.ts";
import {
  AccountForecast, Api, Cache, CacheEvaluation, CacheSelection, Card, Check, Comparison, Control, Controls, DateRange,
  Directory, Entry, EntrySummary, Evaluations, Evidence, ExampleCase, Examples, LimitNote, LimitNotes,
  Meta, Meter, Mode, Offer, One, Option, Page, Pair, PiWay, Pricing, Profile, ProviderDetail, ProviderHeader,
  ProviderReadingResponse, ProviderReadings, Rates, Reading, Reference, Setting, Snapshot, SourceDates, Stamp,
  UtcWindow, When, Withheld,
} from "./contract.ts";
import { API_VERSION, EXPANSIONS, V2_PATHS } from "./routes.ts";

export const OPENAPI_BUDGET = 200_000;

const COMPONENTS = {
  Snapshot, When, DateRange, UtcWindow, Card, Meter, Withheld, Rates, Reference, Pricing, Stamp, LimitNote, LimitNotes,
  Cache, Profile, Comparison, Check, Mode, Api, Setting, Option, Control, Controls, SourceDates, EntrySummary, Entry, Reading, Offer,
  Pair, ProviderReadings, Evidence, Evaluations, CacheSelection, LifetimeProof: LifetimeProofSchema,
  EvaluationProof: EvaluationProofSchema, ProviderHeader, ProviderDetail, PiWay, Directory, Meta,
  Citation: EvidenceSchema, Provenance: ProvenanceSchema, CacheEvaluation, MeasuredLimit: MeasuredLimitSchema,
  PiValue: PiValueSchema, SourceValue: SourceValueSchema, PriceStatement: PriceStatementSchema, Error: ErrorSchema,
  EntryPage: Page(EntrySummary), ProviderPage: Page(ProviderHeader), EntryResponse: One(Entry),
  ProviderResponse: One(ProviderDetail), ProviderReadingResponse, AccountForecast, ExampleCase, Examples,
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
const model = pathParam("model", "Exact model ID. URL-encode each segment. Model IDs may contain slashes.");
const expand = {
  name: "expand", in: "query", required: false, style: "form", explode: false,
  description: "Request each expansion at most once in one comma-separated list.",
  schema: { type: "array", items: { type: "string", enum: EXPANSIONS }, minItems: 1, maxItems: EXPANSIONS.length, uniqueItems: true },
};
const json = (schema: Schema) => ({ "application/json": { schema } });

const responses = {
  InvalidParameters: { description: "Unknown, repeated or invalid parameter.", content: json(ref("Error")) },
  NotFound: { description: "Unknown endpoint or identifier.", content: json(ref("Error")) },
  MethodNotAllowed: { description: "Method is unavailable.", headers: { Allow: header("Allowed methods.") }, content: json(ref("Error")) },
  SnapshotUnavailable: { description: "The publication is incomplete or temporarily unavailable.", headers: { "Retry-After": header("Seconds until retry.") }, content: json(ref("Error")) },
};
const errors = Object.fromEntries(Object.entries({ 400: "InvalidParameters", 404: "NotFound", 405: "MethodNotAllowed", 503: "SnapshotUnavailable" }).map(([status, name]) => [status, { $ref: `#/components/responses/${name}` }]));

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
  { path: V2_PATHS.meta, id: "getMeta", summary: "Publication metadata and reading directory", params: [], content: json(ref("Meta")) },
  { path: V2_PATHS.entries, id: "listEntries", summary: "Search, filter and page through entry summaries", params: entryParams, content: json(ref("EntryPage")) },
  { path: V2_PATHS.entry, id: "getEntry", summary: "An entry with optional evidence and evaluations", params: [provider, model, expand], content: json(ref("EntryResponse")) },
  { path: V2_PATHS.providers, id: "listProviders", summary: "List catalog providers", params: queryParameters(PROVIDER_PARAMS), content: json(ref("ProviderPage")) },
  { path: V2_PATHS.provider, id: "getProvider", summary: "A catalog provider with all of its slim entry summaries", params: [provider], content: json(ref("ProviderResponse")) },
  { path: V2_PATHS.readings, id: "getReadings", summary: "Canonical readings including listing-only models", params: [provider], content: json(ref("ProviderReadingResponse")) },
  { path: V2_PATHS.openapi, id: "getOpenApi", summary: "The OpenAPI 3.1 description", params: [], content: json({ type: "object" }) },
  { path: V2_PATHS.docs, id: "getGuide", summary: "The API guide", params: [], content: { "text/html": { schema: text } } },
  { path: V2_PATHS.examples, id: "getExamples", summary: "Worked examples from a pinned snapshot", params: [], content: json(ref("Examples")) },
];

export function openapi() {
  const paths = Object.fromEntries(OPERATIONS.map(({ path, id, summary, params, content }) => {
    const headers = {
      ETag: header("Validator for this representation."),
      ...(path === V2_PATHS.examples ? {} : {
        "X-Dataset-Version": header("Dataset identity."),
        "X-Dataset-Generated-At": header("Publication time in UTC."),
        "X-Upstream-Fetched-At": header("Time of the upstream catalog snapshot."),
      }),
    };
    const unchanged = { description: "Representation unchanged.", headers };
    const headErrors = Object.fromEntries(Object.entries({ 400: responses.InvalidParameters, 404: responses.NotFound, 405: responses.MethodNotAllowed, 503: responses.SnapshotUnavailable }).map(([status, { content: _content, ...rest }]) => [status, rest]));
    return [path, {
      parameters: [...params, conditional],
      get: { operationId: id, summary, responses: { 200: { description: "OK", headers, content }, 304: unchanged, ...errors } },
      head: { operationId: `head${id[0]!.toUpperCase()}${id.slice(1)}`, summary: "Get the representation headers", responses: { 200: { description: "OK", headers }, 304: unchanged, ...headErrors } },
    }];
  }));
  return {
    openapi: "3.1.0",
    info: { title: "providers.dev API", version: API_VERSION },
    externalDocs: { description: "API guide", url: `${SITE}${V2_PATHS.docs}` },
    servers: [{ url: SITE }],
    paths,
    components: { schemas: schemas(), responses },
  };
}
