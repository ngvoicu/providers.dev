// Whether a run of the Publish workflow deploys. Every run deploys but one kind: a scheduled run whose import found
// nothing new, while the live site was built from the same commit and reports no failed import. Such a deploy would
// change nothing but the times of the check (and re-upload a few hundred files): it is left out. Everything else
// deploys: a push, a run started by hand, a run that committed a snapshot, a run with a failed part (the site must say
// so), a live site built from another commit (a push whose own run was replaced in the queue), a live site that still
// reports a failed import, a build whose dataset differs from the live one (the same commit and data give another
// dataset on another day where a price changes on a date: src/core/price-at.ts), a live publication made on an earlier
// UTC day (a built page marks evidence stale by the day of its build: docs/design/static-at-deploy.md, section 1), and
// any case where the live state cannot be read.

/** What the workflow knows when it decides, and what it read of the live site. */
export interface GateInput {
  /** github.event_name. */
  event: string;
  /** The outcome of the import step: success, failure or skipped. */
  syncOutcome: string;
  /** The import step's outputs per part (upstream, measurements, pi, listed, workday, docs): updated, unchanged or failed. */
  parts: Record<string, string>;
  /** The run committed a snapshot. */
  committed: boolean;
  /** The commit whose tree this run built. */
  built: string;
  /** The commit the live Worker version was deployed from (its message `commit <sha>`); null = not known. */
  liveCommit: string | null;
  /** What /api/v2/meta of the live site says of the last imports; null = not read. */
  liveImports: { models: boolean | null; pi: boolean | null; listed: boolean | null; workday?: boolean | null; docs?: boolean | null } | null;
  /** dataset_version of this run's build (data/published/v2/meta.json); null = not read. */
  builtDataset: string | null;
  /** dataset_version of the live /api/v2/meta; null = not read. */
  liveDataset: string | null;
  /** generated_at of the live /api/v2/meta, when the live pages were built; null = not read. */
  liveGeneratedAt: string | null;
  /** The build's publication instant and the authored price-note change instants, in milliseconds since epoch. */
  promotionNotes?: { builtAt: number; changes: readonly number[] } | undefined;
  /** The UTC day of this run, YYYY-MM-DD. */
  today: string;
}

export interface GateDecision {
  deploy: boolean;
  reason: string;
}

/** The message a deploy gives its Worker version, and the one the gate reads back. */
export const deployMessage = (commit: string): string => `commit ${commit}`;
export const commitOfMessage = (message: unknown): string | null => {
  const match = typeof message === "string" ? /^commit ([0-9a-f]{40})$/.exec(message) : null;
  return match ? match[1]! : null;
};

export function deployDecision(input: GateInput): GateDecision {
  if (input.event !== "schedule") return { deploy: true, reason: `a ${input.event} run always deploys` };
  if (input.syncOutcome !== "success") return { deploy: true, reason: "the import failed: the site must say so" };
  const failed = Object.entries(input.parts).filter(([, status]) => status === "failed").map(([part]) => part);
  if (failed.length > 0) return { deploy: true, reason: `a part of the import failed (${failed.join(", ")}): the site must say so` };
  if (input.committed) return { deploy: true, reason: "the import committed new data" };
  if (input.liveCommit === null) return { deploy: true, reason: "the commit of the live site is not known" };
  if (input.liveCommit !== input.built) return { deploy: true, reason: `the live site was built from ${input.liveCommit.slice(0, 7)}, not from ${input.built.slice(0, 7)}` };
  const live = input.liveImports;
  if (live === null) return { deploy: true, reason: "the live /api/v2/meta could not be read" };
  if (live.models !== true || live.pi === false || live.listed === false || live.workday === false || live.docs === false) return { deploy: true, reason: "the live site reports a failed import that this run no longer has" };
  if (input.builtDataset === null || input.liveDataset === null) return { deploy: true, reason: "the dataset version of the build or of the live site is not known" };
  if (input.builtDataset !== input.liveDataset) return { deploy: true, reason: `the build's dataset ${input.builtDataset} is not the live ${input.liveDataset} (a price that changes on a date, or another change of the data)` };
  if (input.liveGeneratedAt === null) return { deploy: true, reason: "the publication time of the live site is not known" };
  const builtOn = input.liveGeneratedAt.slice(0, 10);
  if (builtOn < input.today) return { deploy: true, reason: `the live pages were built on ${builtOn}, before ${input.today}: their stale marks are by the day of the build` };
  const liveAt = Date.parse(input.liveGeneratedAt);
  if (Number.isNaN(liveAt)) return { deploy: true, reason: "the publication time of the live site is not known" };
  const notes = input.promotionNotes;
  if (notes?.changes.some((change) => liveAt < change && change <= notes.builtAt)) {
    return { deploy: true, reason: "the display of a promotion changed since the live build" };
  }
  return { deploy: false, reason: `nothing new: the live site is ${input.built.slice(0, 7)} with the same data` };
}

/** Whether a run could skip deployment and therefore must read the live Worker version and metadata first. */
export function shouldReadLiveState(input: GateInput): boolean {
  return deployDecision({
    ...input,
    liveCommit: input.built,
    liveImports: { models: true, pi: true, listed: true },
    builtDataset: "same",
    liveDataset: "same",
    liveGeneratedAt: `${input.today}T00:00:00Z`,
    promotionNotes: undefined,
  }).deploy === false;
}

/** Unwrap a /api/v2/meta object (top-level fields) or a legacy `{ data }` envelope; null otherwise. */
function metaRecord(body: unknown): Record<string, unknown> | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  if ("data" in record) {
    const inner = record.data;
    return inner && typeof inner === "object" && !Array.isArray(inner) ? (inner as Record<string, unknown>) : null;
  }
  return record;
}

/** dataset_version of a /api/v2/meta answer or of the build's meta.json; null where it is not a string. */
export function datasetOf(body: unknown): string | null {
  const value = metaRecord(body)?.dataset_version;
  return typeof value === "string" && value !== "" ? value : null;
}

/** generated_at of a /api/v2/meta answer; null where it is not an ISO timestamp string. */
export function generatedAtOf(body: unknown): string | null {
  const value = metaRecord(body)?.generated_at;
  return typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value) ? value : null;
}

/** The import records (and workday/docs sync-failure issues) of /api/v2/meta, as the gate reads them. Null where the answer is not the expected shape. */
export function liveImportsOf(body: unknown): GateInput["liveImports"] {
  const data = metaRecord(body);
  if (!data || !data.sync || typeof data.sync !== "object" || Array.isArray(data.sync)) return null;
  const ok = (record: unknown): boolean | null => {
    const value = (record as { sync?: { last_attempt_ok?: unknown } } | undefined)?.sync?.last_attempt_ok;
    return typeof value === "boolean" ? value : null;
  };
  const issues = Array.isArray(data.issues) ? data.issues : [];
  const hasIssue = (code: string, target?: string): boolean => issues.some((item) =>
    typeof item === "object" && item !== null &&
    (item as { code?: unknown }).code === code &&
    (target === undefined || (item as { target?: unknown }).target === target));
  return {
    models: ok(data),
    pi: ok(data.pi),
    listed: ok(data.listings),
    ...(hasIssue("workday-sync-failed") ? { workday: false } : {}),
    ...(hasIssue("provider-docs-unreadable", "data/sources/provider-docs.json") ? { docs: false } : {}),
  };
}
