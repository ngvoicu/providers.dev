// The 18 top-level fields of a Summary that `rowHtml` reads to draw a row of the homepage's table
// (docs/design/worker-bundle-reduction.md, sections 4 and 6.2). Trimming `worker/generated/summaries.bin`
// to `CatalogRow` drops ~17.6 MiB of unread fields while keeping `data/published/bundle/` untouched.
import type { Summary } from "./entries.ts";

export const CATALOG_ROW_FIELDS = [
  "ref",
  "provider",
  "model",
  "name",
  "status",
  "access",
  "origin",
  "release_date",
  "verified",
  "changed",
  "price_in",
  "price_out",
  "price_from",
  "overridden_fields",
  "pi",
  "pricing",
  "safe",
  "cache_management",
] as const satisfies readonly (keyof Summary)[];

export type CatalogRow = Pick<Summary, (typeof CATALOG_ROW_FIELDS)[number]>;

/** Keep strictly the 18 fields `rowHtml` reads. */
export function catalogRow(summary: Summary): CatalogRow {
  const {
    ref,
    provider,
    model,
    name,
    status,
    access,
    origin,
    release_date,
    verified,
    changed,
    price_in,
    price_out,
    price_from,
    overridden_fields,
    pi,
    pricing,
    safe,
    cache_management,
  } = summary;
  return {
    ref,
    provider,
    model,
    name,
    status,
    access,
    origin,
    release_date,
    verified,
    changed,
    price_in,
    price_out,
    price_from,
    overridden_fields,
    pi,
    pricing,
    safe,
    cache_management,
  };
}
