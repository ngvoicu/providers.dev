import { durationSeconds } from "../cache.ts";
import type { Dated, SafeQuantity } from "../safe.ts";
import type { ProviderDocsFile } from "./file.ts";
import { type DocsRecord } from "./file.ts";
import type { ProviderDocsPageCheck, ProviderDocsValueCheck, ProviderDocsSetCheck} from "./check-file.ts";
import { type CheckQuantity, authoredPageSha256 } from "./check-file.ts";

/**
 * A stored page check applies only while it still speaks of the current authored page (same URL, same authored
 * fingerprint, and `read` not newer than the day the check ran).
 */
export function activePageCheck(file: ProviderDocsFile, id: string, setCheck?: ProviderDocsSetCheck): ProviderDocsPageCheck | null {
  const page = file.pages[id];
  const stored = setCheck?.pages[id];
  if (!page || !stored) return null;
  if (stored.url !== page.url) return null;
  if (page.read > stored.checked) return null;
  if (stored.authored_sha256 !== authoredPageSha256(file, id)) return null;
  return stored;
}

/** Effective date of a quantity (D6): last confirmed day if active and `>= page.read`, else the page's `read`. */
function effectiveDate(file: ProviderDocsFile, id: string | undefined, valueCheck?: ProviderDocsValueCheck, setCheck?: ProviderDocsSetCheck): Dated {
  const page = id === undefined ? undefined : file.pages[id];
  if (!page || id === undefined) return { date: null, evidence_url: null };
  const active = activePageCheck(file, id, setCheck);
  const confirmed = active ? (valueCheck?.page === id ? valueCheck.confirmed : active.confirmed) : null;
  const date = confirmed !== null && confirmed >= page.read ? confirmed : page.read;
  return { date, evidence_url: page.url };
}

/**
 * The page and the date of each quantity a record states (D6): the model's page for the limits, the prompt caching
 * page for the lifetimes, the pricing page for the price. Uses the last confirmed day where an active live-page check
 * confirmed the value, else the page's `read`.
 */
export function docsDates(file: ProviderDocsFile, record: DocsRecord, setCheck?: ProviderDocsSetCheck, modelId?: string): Record<SafeQuantity, Dated> {
  const values = modelId ? setCheck?.values[modelId] : undefined;
  return {
    input_window: effectiveDate(file, record.limits?.page, values?.input_window, setCheck),
    max_output: effectiveDate(file, record.limits?.page, values?.max_output, setCheck),
    cache_short: effectiveDate(file, record.cache?.page, values?.cache_short, setCheck),
    cache_long: effectiveDate(file, record.cache?.page, values?.cache_long, setCheck),
    price: effectiveDate(file, record.price?.page, values?.price, setCheck),
  };
}

/** The default effort a record states, with its page and effective date (confirmed if active, else `read`). Null = states none. */
export function docsEffort(file: ProviderDocsFile, record: DocsRecord, setCheck?: ProviderDocsSetCheck, modelId?: string): { value: string; date: string; evidence_url: string } | null {
  if (!record.effort) return null;
  const at = effectiveDate(file, record.effort.page, modelId ? setCheck?.values[modelId]?.default_effort : undefined, setCheck);
  return at.date && at.evidence_url ? { value: record.effort.default, date: at.date, evidence_url: at.evidence_url } : null;
}

/** providers.dev's decision to withhold an entry's one usable input, with its evidence and the reason it publishes. */
export interface DocsModeLimits {
  /** The page of the limits and the date of its input facts (D6): the last day the check confirmed them, else `read`. */
  date: string | null;
  evidence_url: string;
  /** Why the input is unknown, in one or two sentences: the context and each mode's caps the check still stands by. */
  text: string;
}

/**
 * Where a record's page states the input cap by mode only (`limits.modes`, with more than one input cap), no single
 * usable input holds for every request, and providers.dev withholds it. Read from the authored record: a cap the live
 * page contradicts never lifts the decision, since a page that still states caps by mode never makes the whole window
 * usable as input. A quantity the check withdrew leaves its numbers out of the text, and its date is never advanced.
 * Null where the record states no caps by mode.
 */
export function docsModeLimits(file: ProviderDocsFile, modelId: string, authored: DocsRecord, withdrawn: readonly WithdrawnQuantity[], setCheck?: ProviderDocsSetCheck): DocsModeLimits | null {
  const limits = authored.limits;
  const modes = Object.entries(limits?.modes ?? {});
  if (!limits || new Set(modes.map(([, caps]) => caps.max_input)).size < 2) return null;
  const at = docsDates(file, authored, setCheck, modelId).input_window;
  if (at.evidence_url === null) return null;
  const gone = new Set(withdrawn.map((item) => item.quantity));
  const input = !gone.has("input_window");
  const output = !gone.has("max_output");
  const tokens = (value: number): string => value.toLocaleString("en-US");
  const each = modes.map(([mode, caps]) =>
    [input ? tokens(caps.max_input) + " input" : null, output ? tokens(caps.max_output) + " output" : null].filter(Boolean).join(" and ") + " tokens in " + mode + " mode");
  const list = each.length > 2 ? each.slice(0, -1).join(", ") + ", and " + each.at(-1) : each.join(", and ");
  const window = input && limits.context_window !== undefined ? "Within a " + tokens(limits.context_window) + "-token context window it gives " : "It gives ";
  const text = file.name + " publishes no input limit that holds in every mode." + (input || output ? " " + window + list + "." : "");
  return { date: at.date, evidence_url: at.evidence_url, text };
}

export interface WithdrawnQuantity {
  quantity: CheckQuantity;
  page: string;
  url: string;
  detail: string;
}

/** The lifetimes of a record by profile: the shortest is short, and the longest, where it states two or more, long. */
export interface DocsLifetimes {
  short: string | null;
  long: string | null;
}

/** The profile of each authored lifetime (`DocsLifetimes`), decided in seconds whatever the order they are written in. */
export function docsLifetimes(record: DocsRecord): DocsLifetimes {
  const sorted = [...(record.cache?.lifetimes ?? [])].sort((a, b) => (durationSeconds(a) ?? 0) - (durationSeconds(b) ?? 0));
  return { short: sorted[0] ?? null, long: sorted.length > 1 ? sorted.at(-1)! : null };
}

/**
 * Apply an active live-page check to one authored model record (D7): any quantity whose live page unambiguously states
 * another value (`differs`) is withdrawn so the next source (models.dev) takes over until a person updates the file.
 * `unreadable` (including fetch errors) and `unchecked` leave every authored value intact.
 * `lifetimes` keeps the authored profile of each lifetime that stands: a lifetime left alone by a withdrawal is never
 * read again by its position in the shorter list (a remaining hour is still the long profile, not the short one).
 */
export function applyDocsCheck(
  file: ProviderDocsFile,
  modelId: string,
  record: DocsRecord,
  setCheck?: ProviderDocsSetCheck,
): { record: DocsRecord; withdrawn: WithdrawnQuantity[]; lifetimes: DocsLifetimes } {
  const authoredLifetimes = docsLifetimes(record);
  const values = setCheck?.values[modelId];
  if (!values) return { record, withdrawn: [], lifetimes: authoredLifetimes };
  const isDiffers = (quantity: CheckQuantity, page: string | undefined): ProviderDocsValueCheck | null => {
    if (!page) return null;
    const item = values[quantity];
    if (!item || item.page !== page || item.status !== "differs") return null;
    return activePageCheck(file, page, setCheck) ? item : null;
  };
  const withdrawn: WithdrawnQuantity[] = [];
  const note = (quantity: CheckQuantity, page: string, item: ProviderDocsValueCheck): void => {
    withdrawn.push({
      quantity,
      page,
      url: file.pages[page]?.url ?? "",
      detail: item.detail ?? `${quantity} differs on the live page`,
    });
  };
  let next: DocsRecord = record;
  let lifetimes = authoredLifetimes;
  const clone = (): DocsRecord => (next === record ? { ...record } : next);

  if (record.limits) {
    let limits = record.limits;
    // Caps by mode are input and output facts of the record: a page that contradicts one withdraws that quantity.
    const modes = record.limits.modes !== undefined;
    const dropWindow =
      record.limits.context_window !== undefined || record.limits.max_input !== undefined || modes
        ? isDiffers("input_window", record.limits.page)
        : null;
    const dropOutput = record.limits.max_output !== undefined || modes ? isDiffers("max_output", record.limits.page) : null;
    if (dropWindow) {
      note("input_window", record.limits.page, dropWindow);
      const { context_window: _w, max_input: _i, modes: _m, ...rest } = limits;
      limits = rest;
    }
    if (dropOutput) {
      note("max_output", record.limits.page, dropOutput);
      const { max_output: _o, ...rest } = limits;
      limits = rest;
    }
    if (limits !== record.limits) {
      next = clone();
      if (limits.context_window === undefined && limits.max_input === undefined && limits.max_output === undefined && limits.modes === undefined) delete next.limits;
      else next.limits = limits;
    }
  }

  if (record.price) {
    const dropPrice = isDiffers("price", record.price.page);
    if (dropPrice) {
      note("price", record.price.page, dropPrice);
      next = clone();
      delete next.price;
    }
  }

  if (record.cache) {
    let cache = record.cache;
    const dropMin = record.cache.min_tokens !== undefined ? isDiffers("min_tokens", record.cache.page) : null;
    const dropBp = record.cache.max_breakpoints !== undefined ? isDiffers("max_breakpoints", record.cache.page) : null;
    const { short: shortTtl, long: longTtl } = authoredLifetimes;
    const dropShort = shortTtl ? isDiffers("cache_short", record.cache.page) : null;
    const dropLong = longTtl ? isDiffers("cache_long", record.cache.page) : null;
    if (dropMin) {
      note("min_tokens", record.cache.page, dropMin);
      const { min_tokens: _m, ...rest } = cache;
      cache = rest;
    }
    if (dropBp) {
      note("max_breakpoints", record.cache.page, dropBp);
      const { max_breakpoints: _b, ...rest } = cache;
      cache = rest;
    }
    if (dropShort || dropLong) {
      if (dropShort) note("cache_short", record.cache.page, dropShort);
      if (dropLong) note("cache_long", record.cache.page, dropLong);
      const remaining = (cache.lifetimes ?? []).filter((ttl) => !((dropShort && ttl === shortTtl) || (dropLong && ttl === longTtl)));
      const { lifetimes: _l, ...rest } = cache;
      cache = remaining.length > 0 ? { ...rest, lifetimes: remaining } : rest;
      lifetimes = { short: dropShort ? null : shortTtl, long: dropLong ? null : longTtl };
    }
    if (cache !== record.cache) {
      next = clone();
      if (cache.min_tokens === undefined && cache.max_breakpoints === undefined && cache.lifetimes === undefined && cache.default === undefined) delete next.cache;
      else next.cache = cache;
    }
  }

  if (record.effort) {
    const dropEffort = isDiffers("default_effort", record.effort.page);
    if (dropEffort) {
      note("default_effort", record.effort.page, dropEffort);
      next = clone();
      delete next.effort;
    }
  }

  return { record: next, withdrawn, lifetimes };
}
