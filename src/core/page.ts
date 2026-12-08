// Shared collection paging helper without schema/resource dependencies. Re-exported by src/core/resources.ts.
export interface Page<T> {
  total: number;
  limit: number;
  offset: number;
  next_offset: number | null;
  data: T[];
}

/** One page of a list, in the envelope every collection of the API uses. */
export function page<T>(items: readonly T[], limit: number, offset: number): Page<T> {
  const data = items.slice(offset, offset + limit);
  const next = offset + data.length;
  return { total: items.length, limit, offset, next_offset: next < items.length ? next : null, data };
}
