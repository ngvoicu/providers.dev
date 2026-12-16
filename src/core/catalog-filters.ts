// The catalog form's "Cache lifetime" control: one choice over the API's lifetime_basis (src/core/query.ts). The page
// (src/core/catalog-view.ts) and its script (src/client/explorer.ts) both read it, so the control means the same in
// both. The query language is untouched: a list keeps the order its address gave it.

/**
 * "Has data": a safe lifetime in the short or in the long profile, measured or documented. 0 is a lifetime, so "No
 * safe lifetime" and "No cache" match; an entry whose two profiles are unknown has no basis and does not.
 */
export const LIFETIME_KNOWN = "measured,documented";

const LABELS: Readonly<Record<string, string>> = { [LIFETIME_KNOWN]: "Has data", measured: "Measured", documented: "Documented" };

/** What the control calls a value. */
export const lifetimeLabel = (value: string): string => LABELS[value] ?? value;

/**
 * The control's value for a query's lifetime_basis. Both bases are "Has data" in either order; one basis, which only
 * a shared link asks for, is itself.
 */
export function lifetimeChoice(basis: readonly string[] | undefined): string {
  if (!basis || basis.length === 0) return "";
  return LIFETIME_KNOWN.split(",").every((item) => basis.includes(item)) ? LIFETIME_KNOWN : basis.join(",");
}

/** The control's options under "Any": "Has data", then the one basis of a shared link where the view has it. */
export function lifetimeOptions(choice: string): [string, string][] {
  return [...new Set([LIFETIME_KNOWN, ...(choice ? [choice] : [])])].map((value) => [value, lifetimeLabel(value)]);
}
