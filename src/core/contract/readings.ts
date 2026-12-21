import { z } from "zod";
import type { Correction, Documentation, Facets } from "../resources.ts";
import { ProvenanceSchema } from "./common.ts";

export const FacetsSchema = z.strictObject({
  providers: z.array(z.strictObject({ id: z.string(), name: z.string() })).describe("Provider options, ordered by name then id."),
  types: z.array(z.string()).describe("Known entry types, sorted alphabetically."),
  evidence_entries: z.int().min(0),
  subscription_providers: z.int().min(0),
}).describe("Catalog filter options and counts, calculated by the API.") satisfies z.ZodType<Facets>;

export const CorrectionSchema = z.strictObject({
  provider: z.string(),
  change: ProvenanceSchema,
  entry_refs: z.array(z.string()).describe("Entries with this exact correction, original value and evidence."),
}).describe("An identical correction grouped across entries.") satisfies z.ZodType<Correction>;

export const DocumentationSchema = z.strictObject({
  title: z.string(), description: z.string(), lead: z.string(),
  toc: z.array(z.strictObject({ id: z.string(), label: z.string() })),
  body_html: z.string().describe("Authored reference content as an HTML fragment, compiled with the site templates. It contains no dataset values."),
}).describe("The reference text displayed by the website.") satisfies z.ZodType<Documentation>;
