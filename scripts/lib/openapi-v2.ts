import { Validator } from "@seriousme/openapi-schema-validator";
import { Ajv2020 } from "ajv/dist/2020.js";
import formats from "ajv-formats";
import { openapi, OPENAPI_BUDGET } from "../../src/core/v2/openapi.ts";

export type V2Document = ReturnType<typeof openapi>;
const schemaRef = "#/components/schemas/";

function checkReferences(document: V2Document): void {
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (key !== "$ref") {
        visit(value);
        continue;
      }
      if (typeof value !== "string" || !value.startsWith("#/")) throw new Error(`Non-local OpenAPI reference ${value}.`);
      let target: unknown = document;
      for (const token of value.slice(2).split("/")) {
        const name = decodeURIComponent(token).replaceAll("~1", "/").replaceAll("~0", "~");
        if (typeof target !== "object" || target === null || !Object.hasOwn(target, name)) throw new Error(`Dangling OpenAPI reference ${value}.`);
        target = (target as Record<string, unknown>)[name];
      }
    }
  };
  visit(document);
}

export function openapiBytes(document = openapi()): string {
  checkReferences(document);
  const bytes = JSON.stringify(document);
  const size = Buffer.byteLength(bytes, "utf8");
  if (size > OPENAPI_BUDGET) throw new Error(`v2 OpenAPI is ${size} bytes. The budget is ${OPENAPI_BUDGET}.`);
  return bytes;
}

/** Compile the complete response graph using draft 2020-12, including recursive references. */
export function responseValidators(document: V2Document) {
  const ajv = new Ajv2020({ strict: true, strictRequired: false, allowUnionTypes: true });
  formats.default(ajv);
  const id = "https://providers.dev/api/v2/response-schemas.json";
  // In OpenAPI these are under components.schemas. JSON Schema puts the same graph under $defs.
  const $defs = JSON.parse(JSON.stringify(document.components.schemas).replaceAll(schemaRef, "#/$defs/")) as Record<string, object>;
  ajv.addSchema({ $id: id, $defs });
  return new Map(Object.keys($defs).map((name) => {
    const validate = ajv.compile({ $ref: `${id}#/$defs/${name}` });
    return [name, validate] as const;
  }));
}

/** Check both OpenAPI 3.1 structure and the JSON Schemas that its document contains. */
export async function validateV2Openapi(document: V2Document): Promise<void> {
  const result = await new Validator().validate(document);
  if (!result.valid) throw new Error(`Invalid OpenAPI 3.1: ${JSON.stringify(result.errors)}`);
  responseValidators(document);
}

/** The recorded wire shape, with prose and examples omitted. Preserve every JSON Schema assertion and reference. */
export function v2Structure(document: V2Document): unknown {
  const prose = new Set(["description", "summary", "title", "example", "examples", "operationId", "$comment"]);
  const strip = (node: unknown, names = false): unknown => {
    if (Array.isArray(node)) return node.map((item) => strip(item));
    if (!node || typeof node !== "object") return node;
    return Object.fromEntries(Object.entries(node).flatMap(([key, value]) => {
      if (!names && prose.has(key)) return [];
      if (!names && ["enum", "const", "default"].includes(key)) return [[key, value]];
      return [[key, strip(value, !names && ["properties", "patternProperties", "schemas"].includes(key))]];
    }));
  };
  return strip({ openapi: document.openapi, version: document.info.version, paths: document.paths, components: document.components });
}
