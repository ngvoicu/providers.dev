// `cache_management` of an entry on the website: the cell of the catalog's table, and the table on the entry's page.
import { PI_CACHE_KEEPER } from "../pi-cache-keeper-site.ts";
import type { CacheActionsJSON, CacheManagementJSON } from "../v3/contract.ts";

const WAYS = [
  { way: "direct", short: "Direct", label: "Direct from Pi", account: "on Pi's own provider" },
  { way: "provimux", short: "Provimux", label: "Through Provimux", account: "with one standard account" },
] as const;

/** What of the two actions works, in the words after the check mark; null where neither does. */
function working({ keep_warm, compact_before_expiry }: CacheActionsJSON): { only: string; said: string } | null {
  if (keep_warm && compact_before_expiry) return { only: "", said: "keeps the cache warm and compacts before it expires" };
  if (keep_warm) return { only: "warm only", said: "keeps the cache warm" };
  if (compact_before_expiry) return { only: "compact only", said: "compacts before the cache expires" };
  return null;
}

/** A line per way in on which pi-cache-keeper manages the entry's cache; nothing where it does on none. */
export function cacheManagementCell({ pi_cache_keeper }: CacheManagementJSON): string {
  return WAYS.map(({ way, short, label }) => {
    const works = working(pi_cache_keeper[way]);
    return works ? `<div class="works" title="${label}, pi-cache-keeper ${works.said} once you turn it on."><span class="tick">✓</span> ${short}${works.only ? ` <span class="muted">${works.only}</span>` : ""}</div>` : "";
  }).join("");
}

/** The four answers of an entry, on its page. */
export function cacheManagementTable({ pi_cache_keeper }: CacheManagementJSON): string {
  const cell = (label: string, works: boolean): string => `<td data-label="${label}">${works ? '<span class="tick">✓</span> Yes' : '<span class="muted">No</span>'}</td>`;
  return `<div class="scroll"><table class="facts stack-phone"><thead><tr><th scope="col">pi-cache-keeper</th><th scope="col">Keep warm</th><th scope="col">Compact before expiry</th></tr></thead><tbody>${WAYS.map(({ way, label, account }) =>
    `<tr><th scope="row">${label}<div class="hint">${account}</div></th>${cell("Keep warm", pi_cache_keeper[way].keep_warm)}${cell("Compact before expiry", pi_cache_keeper[way].compact_before_expiry)}</tr>`).join("")}</tbody></table></div>
  <p class="hint">Yes: the published <a href="${PI_CACHE_KEEPER.site}/">pi-cache-keeper</a> does it once you turn the feature on, with every other setting at its default, on a cache lifetime that was checked, not imported.</p>`;
}
