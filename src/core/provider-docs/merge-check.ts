import type { ProviderDocsFile } from "./file.ts";
import type { ProviderDocsPageCheck, ProviderDocsValueCheck, ProviderDocsSetCheck, ProviderDocsCheckFile} from "./check-file.ts";
import { type PageStatus, CHECK_QUANTITIES, type CheckQuantity, DOCS_CONFIRM_INTERVAL_DAYS, canonicalJson } from "./check-file.ts";
import { activePageCheck } from "./apply-check.ts";

/** Whole UTC calendar days from `earlier` to `later` (`YYYY-MM-DD`). */
export function daysBetween(earlier: string, later: string): number {
  const ms = (iso: string): number => {
    const [y, m, d] = iso.split("-").map(Number);
    return Date.UTC(y!, m! - 1, d!);
  };
  return Math.round((ms(later) - ms(earlier)) / 86_400_000);
}

/**
 * Merge a freshly computed check snapshot with the previous stored snapshot (design section 4):
 * - Preserves an active `differs` withdrawal across `unreadable` (including `fetch_failed`) and `unchecked` re-checks
 *   while the authored page (`url` + `authored_sha256`) is unchanged, both at page level and per model/quantity. Only
 *   a clean fresh read (`confirmed`, or a new `differs`) or an authored edit (`authored_sha256` change) clears it.
 * - Preserves the last `confirmed` day on `unreadable` (including `fetch_failed`) and `differs` so transient errors
 *   never wipe out the prior confirmation date.
 * - Keeps any set named in `options.preserveSets` verbatim from `previous` (never re-dating `confirmed` or clearing
 *   `differs`, even after `intervalDays` or with `force: true`), so partial runs (`--set=<id>`), unsupported sets,
 *   and unparseable authored YAML files never mutate or drop unread sets.
 * - Keeps the previous page entry untouched when status/diagnostics/authored fingerprint are unchanged and (for
 *   `confirmed`) the stored `confirmed` day is less than 7 days old — unless `force` is true — so daily "still the
 *   same" sync runs do not produce empty commits.
 */
export function mergeDocsCheckFile(
  previous: ProviderDocsCheckFile | undefined,
  next: ProviderDocsCheckFile,
  today: string,
  options: { force?: boolean; intervalDays?: number; preserveSets?: readonly string[] | ReadonlySet<string> } = {},
): { file: ProviderDocsCheckFile; changed: boolean } {
  const force = options.force === true;
  const intervalDays = options.intervalDays ?? DOCS_CONFIRM_INTERVAL_DAYS;
  const preserved = new Set(options.preserveSets ?? []);
  const sets: Record<string, ProviderDocsSetCheck> = {};
  const isInconclusive = (status: PageStatus): boolean => status === "unreadable" || status === "unchecked";
  const setIds = new Set(Object.keys(next.sets));
  if (previous) {
    for (const setId of preserved) {
      if (Object.hasOwn(previous.sets, setId)) setIds.add(setId);
    }
  }

  for (const setId of [...setIds].sort()) {
    const prevSet = previous?.sets[setId];
    if (preserved.has(setId) && prevSet !== undefined) {
      sets[setId] = prevSet;
      continue;
    }
    const nextSet = next.sets[setId]!;
    const pages: Record<string, ProviderDocsPageCheck> = {};
    const keptPages = new Set<string>();
    const stuckPages = new Set<string>();
    const sameAuthoredPage = new Map<string, boolean>();

    for (const pid of Object.keys(nextSet.pages).sort()) {
      const fresh = nextSet.pages[pid]!;
      const prev = prevSet?.pages[pid];
      const sameAuthored = prev !== undefined && prev.url === fresh.url && prev.authored_sha256 === fresh.authored_sha256;
      sameAuthoredPage.set(pid, sameAuthored);
      // D7 withdrawal stickiness: never let a failed/unreadable re-check clear an active page-level `differs`.
      if (sameAuthored && prev.status === "differs" && isInconclusive(fresh.status)) {
        pages[pid] = prev;
        keptPages.add(pid);
        stuckPages.add(pid);
      }
    }

    // Detect per-model/per-quantity `differs` values that became unreadable/absent on a readable re-check.
    const stickyDiffTargets = new Map<string, Set<string>>();
    const modelIds = [...new Set([...Object.keys(nextSet.values), ...Object.keys(prevSet?.values ?? {})])].sort();
    for (const modelId of modelIds) {
      const nextModel = nextSet.values[modelId];
      const prevModel = prevSet?.values[modelId];
      if (!prevModel) continue;
      for (const quantity of CHECK_QUANTITIES) {
        const prev = prevModel[quantity];
        if (!prev || prev.status !== "differs") continue;
        if (stuckPages.has(prev.page) || !sameAuthoredPage.get(prev.page)) continue;
        const fresh = nextModel?.[quantity];
        if (fresh === undefined || (fresh.page === prev.page && isInconclusive(fresh.status))) {
          let targets = stickyDiffTargets.get(prev.page);
          if (!targets) {
            targets = new Set();
            stickyDiffTargets.set(prev.page, targets);
          }
          targets.add(`${modelId}#${quantity}`);
        }
      }
    }

    for (const pid of Object.keys(nextSet.pages).sort()) {
      if (stuckPages.has(pid)) continue;
      const fresh = nextSet.pages[pid]!;
      const prev = prevSet?.pages[pid];
      const sameAuthored = sameAuthoredPage.get(pid) === true;
      const stickyTargets = stickyDiffTargets.get(pid);
      let candidate = fresh;
      if (sameAuthored && prev && stickyTargets && stickyTargets.size > 0) {
        const existingKeys = new Set(fresh.differences.map((d) => canonicalJson(d)));
        const carriedDiffs = prev.differences.filter((d) => stickyTargets.has(d.target) && !existingKeys.has(canonicalJson(d)));
        candidate = {
          ...fresh,
          status: "differs",
          outcome: "changed",
          confirmed: prev.confirmed,
          differences: [...fresh.differences, ...carriedDiffs],
        };
      }
      const carried: ProviderDocsPageCheck =
        candidate.status === "confirmed"
          ? { ...candidate, confirmed: today }
          : { ...candidate, confirmed: sameAuthored ? prev!.confirmed : candidate.confirmed };
      const sameOutcome =
        sameAuthored &&
        prev!.status === carried.status &&
        prev!.outcome === carried.outcome &&
        prev!.final_url === carried.final_url &&
        prev!.redirected === carried.redirected &&
        prev!.matched_facts === carried.matched_facts &&
        prev!.total_facts === carried.total_facts &&
        prev!.http_status === carried.http_status &&
        prev!.format === carried.format &&
        canonicalJson(prev!.differences) === canonicalJson(carried.differences) &&
        canonicalJson(prev!.unreadable) === canonicalJson(carried.unreadable) &&
        canonicalJson(prev!.warnings) === canonicalJson(carried.warnings);

      if (!force && sameOutcome) {
        if (carried.status === "confirmed" && prev!.confirmed !== null) {
          const age = daysBetween(prev!.confirmed, today);
          if (age >= 0 && age < intervalDays) {
            pages[pid] = prev!;
            keptPages.add(pid);
            continue;
          }
        } else if (carried.status !== "confirmed") {
          pages[pid] = prev!;
          keptPages.add(pid);
          continue;
        }
      }
      pages[pid] = carried;
    }

    const values: ProviderDocsSetCheck["values"] = {};
    for (const modelId of modelIds) {
      const nextModel = nextSet.values[modelId];
      const prevModel = prevSet?.values[modelId];
      const mergedModel: Partial<Record<CheckQuantity, ProviderDocsValueCheck>> = {};
      for (const quantity of CHECK_QUANTITIES) {
        const fresh = nextModel?.[quantity];
        const prev = prevModel?.[quantity];
        const pageId = fresh?.page ?? prev?.page;
        if (!pageId || !Object.hasOwn(nextSet.pages, pageId)) continue;
        const sameAuthored = prev !== undefined && prev.page === pageId && sameAuthoredPage.get(pageId) === true;
        // A supporting page may still contradict a value while the primary page is unavailable.
        if (sameAuthored && (stuckPages.has(pageId) || prev.status === "differs") && (!fresh || isInconclusive(fresh.status))) {
          mergedModel[quantity] = prev;
        } else if (!fresh) {
          continue;
        } else if (
          keptPages.has(fresh.page) &&
          sameAuthored &&
          prev.status === fresh.status &&
          prev.detail === fresh.detail &&
          (fresh.status !== "confirmed" ||
            (prev.confirmed !== null &&
              daysBetween(prev.confirmed, today) >= 0 &&
              daysBetween(prev.confirmed, today) < intervalDays))
        ) {
          mergedModel[quantity] = prev;
        } else if (fresh.status === "confirmed") {
          mergedModel[quantity] = { ...fresh, confirmed: today };
        } else {
          mergedModel[quantity] = { ...fresh, confirmed: sameAuthored ? prev.confirmed : fresh.confirmed };
        }
      }
      if (Object.keys(mergedModel).length > 0) values[modelId] = mergedModel;
    }

    sets[setId] = { id: nextSet.id, pages, values };
  }

  const file: ProviderDocsCheckFile = { schema: 1, sets };
  const changed = previous === undefined || canonicalJson(previous) !== canonicalJson(file);
  return { file, changed };
}

/** A set as /api/v2/meta lists it (`provider_docs`). Every key always present; exact contract shape. */
export interface ProviderDocsMeta {
  id: string;
  name: string;
  providers: string[];
  pages: { url: string; read: string; confirmed: string | null; status: PageStatus }[];
}

export function docsMeta(file: ProviderDocsFile, setCheck?: ProviderDocsSetCheck): ProviderDocsMeta {
  return {
    id: file.id,
    name: file.name,
    providers: [...file.providers],
    pages: Object.entries(file.pages).map(([id, page]) => {
      const active = activePageCheck(file, id, setCheck);
      return active
        ? { url: page.url, read: page.read, confirmed: active.confirmed, status: active.status }
        : { url: page.url, read: page.read, confirmed: null, status: "unchecked" as const };
    }),
  };
}
