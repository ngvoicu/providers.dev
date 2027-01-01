// Read-only drift check comparing providers.dev's active OpenRouter text-token prices (built by `npm run data` at
// `openrouter.models` in data/published/build/catalog.json) against OpenRouter's public GET /api/v1/models endpoint.
// The endpoint is a check only, never a source: nothing fetched here is stored, imported, or applied to data/authored/
// or data/published/. Any genuine change is updated through the catalog pipeline or hand-authored overrides.
import { z } from "zod";

export const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
export const OPENROUTER_PROVIDER = "openrouter";
/** Minimum USD/1M-token price where 6-decimal rounding equivalence applies; below this, rates compare strictly. */
const ROUNDING_MIN_USD = 0.001;

export type OpenRouterMeter = "input" | "output" | "cache_read" | "cache_write";
export const OPENROUTER_METERS: readonly OpenRouterMeter[] = ["input", "output", "cache_read", "cache_write"];

const LIVE_PRICING_KEY: Record<OpenRouterMeter, string> = {
  input: "prompt",
  output: "completion",
  cache_read: "input_cache_read",
  cache_write: "input_cache_write",
};

const MAX_DECIMAL_EXPONENT = 300;
const DECIMAL_PATTERN = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/;

/** An OpenRouter entry as built (`openrouter.models` in data/published/build/catalog.json): the parts the check reads. */
export const PublishedOpenRouterEntry = z.looseObject({
  id: z.string(),
  name: z.string().optional(),
  status: z.string().nullable().optional(),
  providers_dev: z.looseObject({
    pricing: z
      .looseObject({
        billing: z.string(),
        rules: z
          .array(
            z.looseObject({
              id: z.string(),
              when: z.unknown(),
              meter: z.string(),
              operation: z.string(),
              amount: z.number().nullable(),
              currency: z.string().nullable(),
              unit: z.looseObject({ name: z.string(), quantity: z.number() }).nullable(),
            }),
          )
          .nullable(),
      })
      .nullable(),
  }),
});
export type PublishedOpenRouterEntry = z.infer<typeof PublishedOpenRouterEntry>;

export interface OpenRouterLiveModel {
  id: string;
  pricing: unknown;
}

export interface OpenRouterCatalog {
  models: Map<string, OpenRouterLiveModel>;
  duplicates: Set<string>;
  totalRows: number;
}

export type ParseOpenRouterPayloadResult =
  | { ok: true; catalog: OpenRouterCatalog }
  | { ok: false; error: string };

export type ParsedTokenRate =
  | { kind: "missing" }
  | { kind: "price"; perMillion: number; canonical: string; raw: string }
  | { kind: "dynamic"; raw: string; reason: string }
  | { kind: "unreadable"; raw: string | null; reason: string };

export interface OpenRouterDrift {
  entryId: string;
  modelId: string;
  field: OpenRouterMeter;
  published: number;
  live: number;
  liveRaw: string;
}

export interface OpenRouterPricingIssue {
  entryId: string;
  modelId: string;
  field: OpenRouterMeter | "pricing";
  kind: "dynamic" | "unreadable";
  raw: string | null;
  reason: string;
}

export interface OpenRouterCheckCounts {
  /** Active openrouter/* entries carrying at least one unconditional USD per 1M token text rate. */
  checked: number;
  /** Checked entries present on OpenRouter with >=1 compared field, zero drifted fields, and zero pricing issues. */
  matched: number;
  drifted_entries: number;
  drifted_fields: number;
  missing: number;
  unreadable_entries: number;
  unreadable_fields: number;
  /** Distinct live OpenRouter model ids absent from providers.dev's published openrouter catalog (summary count only). */
  unmapped_live: number;
  /** Published entries excluded from comparison (deprecated, non-per_use billing, or non-token modalities). */
  skipped_inactive_or_non_text: number;
}

export interface OpenRouterCheckResult {
  status: "matches" | "differences" | "unreadable";
  /** Top-level fetch, input, or payload schema problems (one line each). */
  unreadable: string[];
  drifted: OpenRouterDrift[];
  missing: string[];
  unreadablePricing: OpenRouterPricingIssue[];
  counts: OpenRouterCheckCounts;
}

type PublishedAmounts = Record<OpenRouterMeter, number | null>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const compareIds = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const round6 = (value: number): number => Math.round(Number((value * 1_000_000).toPrecision(15))) / 1_000_000;
const sameExactAmount = (a: number, b: number): boolean => a === b || Number(a.toPrecision(12)) === Number(b.toPrecision(12));
const sameAmount = (a: number, b: number): boolean =>
  sameExactAmount(a, b) ||
  (a >= ROUNDING_MIN_USD && b >= ROUNDING_MIN_USD && (sameExactAmount(round6(a), b) || sameExactAmount(a, round6(b))));

function previewRaw(value: unknown): string | null {
  if (typeof value === "string") return value.slice(0, 80);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

/**
 * Convert an OpenRouter USD-per-token decimal string to USD per 1,000,000 tokens by shifting the decimal point six
 * places right on the digits directly (avoiding IEEE-754 scaling artifacts such as 0.00000014 * 1e6).
 * Negative non-zero values (such as OpenRouter's "-1" sentinel for dynamic/router pricing) return `kind: "dynamic"`.
 */
export function parseUsdPerTokenToPerMillion(raw: unknown): ParsedTokenRate {
  if (raw === null || raw === undefined) return { kind: "missing" };
  if (typeof raw !== "string") return { kind: "unreadable", raw: previewRaw(raw), reason: "expected numeric string" };
  const trimmed = raw.trim();
  if (trimmed === "") return { kind: "unreadable", raw: trimmed, reason: "empty price string" };
  const match = DECIMAL_PATTERN.exec(trimmed);
  if (!match) return { kind: "unreadable", raw: trimmed.slice(0, 80), reason: "not a decimal number" };

  const sign = match[1] ?? "";
  const intPart = match[2] ?? "";
  const fracPart = match[3] ?? match[4] ?? "";
  const expPart = match[5];
  if (expPart !== undefined && expPart.replace(/^[+-]?0+/, "").length > 6) {
    return { kind: "unreadable", raw: trimmed.slice(0, 80), reason: "exponent out of range" };
  }

  const digits = `${intPart}${fracPart}`.replace(/^0+/, "");
  if (digits === "") return { kind: "price", perMillion: 0, canonical: "0", raw: trimmed };
  if (sign === "-") return { kind: "dynamic", raw: trimmed.slice(0, 80), reason: "negative sentinel" };

  const exponent = (expPart === undefined ? 0 : Number(expPart)) + 6 - fracPart.length;
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > MAX_DECIMAL_EXPONENT) {
    return { kind: "unreadable", raw: trimmed.slice(0, 80), reason: "exponent out of range" };
  }

  let canonical: string;
  if (exponent >= 0) {
    canonical = `${digits}${"0".repeat(exponent)}`;
  } else {
    const cut = digits.length + exponent;
    canonical = cut > 0 ? `${digits.slice(0, cut)}.${digits.slice(cut)}` : `0.${"0".repeat(-cut)}${digits}`;
    canonical = canonical.replace(/\.?0+$/, "");
  }

  const perMillion = Number(canonical);
  if (!Number.isFinite(perMillion)) return { kind: "unreadable", raw: trimmed.slice(0, 80), reason: "price out of range" };
  return { kind: "price", perMillion, canonical, raw: trimmed };
}

/** Parse raw JSON text returned by OpenRouter's `GET /api/v1/models`. Never throws. */
export function parseOpenRouterPayload(rawText: string): ParseOpenRouterPayloadResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `OpenRouter response is not valid JSON (${message})` };
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.data)) {
    return { ok: false, error: "OpenRouter response is missing a data array" };
  }
  if (parsed.data.length === 0) {
    return { ok: false, error: "OpenRouter response data array is empty" };
  }

  const models = new Map<string, OpenRouterLiveModel>();
  const duplicates = new Set<string>();
  for (let index = 0; index < parsed.data.length; index += 1) {
    const item: unknown = parsed.data[index];
    if (!isRecord(item) || typeof item.id !== "string" || item.id.trim().length === 0) {
      return { ok: false, error: `OpenRouter response row ${index} is not a model object with a non-empty string id` };
    }
    if (models.has(item.id)) duplicates.add(item.id);
    else models.set(item.id, { id: item.id, pricing: Object.hasOwn(item, "pricing") ? item.pricing : undefined });
  }
  return { ok: true, catalog: { models, duplicates, totalRows: parsed.data.length } };
}

/** Format USD per 1M tokens cleanly without silently rounding away a reported mismatch. */
export function formatUsdPerMillion(amount: number): string {
  if (amount === 0) return "$0.00";
  const short = amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
  if (sameExactAmount(Number(short.replace(/,/g, "")), amount)) return `$${short}`;
  const wide = amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 12 });
  if (Number(wide.replace(/,/g, "")) !== 0 && sameExactAmount(Number(wide.replace(/,/g, "")), amount)) return `$${wide}`;
  return `$${amount.toString()}`;
}

function publishedTextTokenAmounts(entry: PublishedOpenRouterEntry): { amounts: PublishedAmounts; count: number } | { error: string; field: OpenRouterMeter } {
  const amounts: PublishedAmounts = { input: null, output: null, cache_read: null, cache_write: null };
  let count = 0;
  for (const rule of entry.providers_dev.pricing?.rules ?? []) {
    if (rule.when !== null || rule.operation !== "set" || rule.amount === null) continue;
    if (rule.currency !== "USD" || rule.unit?.name !== "token" || rule.unit.quantity !== 1_000_000) continue;
    const meter = OPENROUTER_METERS.find((candidate) => `text.${candidate}` === rule.meter);
    if (!meter) continue;
    if (amounts[meter] !== null) return { error: `duplicate unconditional ${rule.meter} rule in published data`, field: meter };
    amounts[meter] = rule.amount;
    count += 1;
  }
  return { amounts, count };
}

const emptyCounts = (): OpenRouterCheckCounts => ({
  checked: 0,
  matched: 0,
  drifted_entries: 0,
  drifted_fields: 0,
  missing: 0,
  unreadable_entries: 0,
  unreadable_fields: 0,
  unmapped_live: 0,
  skipped_inactive_or_non_text: 0,
});

/** Compare providers.dev's built OpenRouter entries against a parsed OpenRouter catalog (or a top-level read error). */
export function checkOpenRouter(input: {
  catalog: OpenRouterCatalog | null;
  error?: string;
  published: Record<string, PublishedOpenRouterEntry>;
}): OpenRouterCheckResult {
  if (!input.catalog) {
    return {
      status: "unreadable",
      unreadable: [input.error ?? "OpenRouter models could not be read"],
      drifted: [],
      missing: [],
      unreadablePricing: [],
      counts: emptyCounts(),
    };
  }

  const { catalog, published } = input;
  const entries = Object.values(published).sort((a, b) => compareIds(a.id, b.id));
  const publishedIds = new Set(entries.map((entry) => entry.id));

  const drifted: OpenRouterDrift[] = [];
  const missing: string[] = [];
  const unreadablePricing: OpenRouterPricingIssue[] = [];
  let checked = 0;
  let matched = 0;
  let driftedEntries = 0;
  let unreadableEntries = 0;
  let skipped = 0;

  for (const entry of entries) {
    if (entry.status === "deprecated" || entry.providers_dev.pricing?.billing !== "per_use") {
      skipped += 1;
      continue;
    }
    const extracted = publishedTextTokenAmounts(entry);
    const entryId = `${OPENROUTER_PROVIDER}/${entry.id}`;
    if ("error" in extracted) {
      checked += 1;
      unreadableEntries += 1;
      unreadablePricing.push({ entryId, modelId: entry.id, field: extracted.field, kind: "unreadable", raw: null, reason: extracted.error });
      continue;
    }
    if (extracted.count === 0) {
      skipped += 1;
      continue;
    }

    checked += 1;
    if (catalog.duplicates.has(entry.id)) {
      unreadableEntries += 1;
      unreadablePricing.push({ entryId, modelId: entry.id, field: "pricing", kind: "unreadable", raw: null, reason: "duplicate model id in OpenRouter response" });
      continue;
    }
    const liveRow = catalog.models.get(entry.id);
    if (!liveRow) {
      missing.push(entryId);
      continue;
    }
    if (!isRecord(liveRow.pricing)) {
      unreadableEntries += 1;
      unreadablePricing.push({ entryId, modelId: entry.id, field: "pricing", kind: "unreadable", raw: previewRaw(liveRow.pricing), reason: "missing or non-object pricing" });
      continue;
    }

    let entryDrifted = false;
    let entryUnreadable = false;
    let comparedFields = 0;

    for (const meter of OPENROUTER_METERS) {
      const ours = extracted.amounts[meter];
      if (ours === null) continue;
      const liveKey = LIVE_PRICING_KEY[meter];
      const rawValue = Object.hasOwn(liveRow.pricing, liveKey) ? liveRow.pricing[liveKey] : undefined;
      const parsedRate = parseUsdPerTokenToPerMillion(rawValue);
      if (parsedRate.kind === "missing") continue;
      if (parsedRate.kind === "dynamic" || parsedRate.kind === "unreadable") {
        entryUnreadable = true;
        unreadablePricing.push({ entryId, modelId: entry.id, field: meter, kind: parsedRate.kind, raw: parsedRate.raw, reason: parsedRate.reason });
        continue;
      }
      comparedFields += 1;
      if (!sameAmount(ours, parsedRate.perMillion)) {
        entryDrifted = true;
        drifted.push({ entryId, modelId: entry.id, field: meter, published: ours, live: parsedRate.perMillion, liveRaw: parsedRate.raw });
      }
    }

    if (comparedFields === 0 && !entryUnreadable) {
      entryUnreadable = true;
      unreadablePricing.push({ entryId, modelId: entry.id, field: "pricing", kind: "unreadable", raw: null, reason: "no comparable text token rates on OpenRouter" });
    }
    if (entryDrifted) driftedEntries += 1;
    if (entryUnreadable) unreadableEntries += 1;
    if (!entryDrifted && !entryUnreadable && comparedFields > 0) matched += 1;
  }

  let unmappedLive = 0;
  for (const liveId of catalog.models.keys()) {
    if (!publishedIds.has(liveId)) unmappedLive += 1;
  }

  const status: OpenRouterCheckResult["status"] =
    drifted.length > 0 || missing.length > 0 || unreadablePricing.length > 0 ? "differences" : "matches";

  return {
    status,
    unreadable: [],
    drifted,
    missing,
    unreadablePricing,
    counts: {
      checked,
      matched,
      drifted_entries: driftedEntries,
      drifted_fields: drifted.length,
      missing: missing.length,
      unreadable_entries: unreadableEntries,
      unreadable_fields: unreadablePricing.length,
      unmapped_live: unmappedLive,
      skipped_inactive_or_non_text: skipped,
    },
  };
}

/** Single-line summary of the check's outcome and counts. */
export function openrouterCheckHeadline(result: OpenRouterCheckResult): string {
  const { counts } = result;
  if (result.status === "unreadable") return `OpenRouter models: unreadable (${result.unreadable[0] ?? "unknown error"})`;
  return (
    `OpenRouter models: ${result.status} ` +
    `(checked=${counts.checked}, matched=${counts.matched}, drifted=${counts.drifted_entries} entries/${counts.drifted_fields} fields, ` +
    `missing=${counts.missing}, unreadable=${counts.unreadable_entries} entries/${counts.unreadable_fields} fields, ` +
    `unmapped_live=${counts.unmapped_live})`
  );
}

const formatDrift = (item: OpenRouterDrift): string =>
  `${item.entryId} ${item.field}: openrouter ${formatUsdPerMillion(item.live)}, providers.dev ${formatUsdPerMillion(item.published)}`;

const escapeMarkdown = (text: string): string => text.replace(/[\\`*_[\]()<>|~]/g, "\\$&");

const formatIssue = (item: OpenRouterPricingIssue, markdown = false): string => {
  const raw = item.raw === null ? "" : `: ${markdown ? escapeMarkdown(JSON.stringify(item.raw)) : JSON.stringify(item.raw)}`;
  const reason = markdown ? escapeMarkdown(item.reason) : item.reason;
  return `${item.kind} pricing: ${item.entryId} ${item.field} (${reason}${raw})`;
};

const plural = (count: number, singular: string, pluralWord: string): string =>
  `${count} ${count === 1 ? singular : pluralWord}`;

const isFreePaidFlip = (item: OpenRouterDrift): boolean => (item.published === 0) !== (item.live === 0);

const previewList = (items: readonly string[], separator: string, hasJobSummary: boolean, limit = 3): string =>
  !hasJobSummary || items.length <= limit
    ? items.join(separator)
    : `${items.slice(0, limit).join(separator)} (+${items.length - limit} more; see job summary)`;

function previewDrifted(drifted: readonly OpenRouterDrift[], hasJobSummary: boolean, limit = 3): string {
  if (!hasJobSummary || drifted.length <= limit) return drifted.map(formatDrift).join("; ");
  const flips = drifted.filter(isFreePaidFlip);
  const others = drifted.filter((item) => !isFreePaidFlip(item));
  const shown = [...flips, ...others.slice(0, Math.max(0, limit - flips.length))];
  const remaining = drifted.length - shown.length;
  const text = shown.map(formatDrift).join("; ");
  return remaining > 0 ? `${text} (+${remaining} more; see job summary)` : text;
}

/**
 * One warning line per cause: unreadable feed, price drift, missing entries, and dynamic/unreadable pricing.
 * When `hasJobSummary` is true, long lists show a preview pointing to the job summary while always naming every
 * free-to-paid or paid-to-free flip; when false (local runs), every difference is printed inline.
 */
export function openrouterCheckWarnings(result: OpenRouterCheckResult, options?: { hasJobSummary?: boolean }): string[] {
  const hasJobSummary = options?.hasJobSummary ?? false;
  const lines: string[] = [];
  if (result.unreadable.length > 0) {
    lines.push(`OpenRouter models feed is unreadable: ${result.unreadable.join("; ")}`);
  }
  if (result.drifted.length > 0) {
    lines.push(
      `price drift on ${plural(result.counts.drifted_entries, "entry", "entries")} ` +
      `(${plural(result.counts.drifted_fields, "field", "fields")}): ${previewDrifted(result.drifted, hasJobSummary)}`,
    );
  }
  if (result.missing.length > 0) {
    lines.push(
      `${plural(result.missing.length, "entry", "entries")} missing on OpenRouter: ${previewList(result.missing, ", ", hasJobSummary)}`,
    );
  }
  if (result.unreadablePricing.length > 0) {
    lines.push(
      `unreadable or dynamic pricing on ${plural(result.counts.unreadable_entries, "entry", "entries")} ` +
      `(${plural(result.counts.unreadable_fields, "issue", "issues")}): ${previewList(result.unreadablePricing.map((item) => formatIssue(item)), "; ", hasJobSummary)}`,
    );
  }
  return lines;
}

/** The check's section for GitHub Actions' job summary (`GITHUB_STEP_SUMMARY`), in Markdown. */
export function openrouterCheckSummary(result: OpenRouterCheckResult): string {
  const { counts } = result;
  const head =
    `## OpenRouter models\n\n` +
    `Read-only check of active \`openrouter/*\` text-token prices against [OpenRouter's models API](${OPENROUTER_MODELS_URL}): ` +
    `never edits published or authored data.\n\n`;
  if (result.status === "unreadable") {
    return `${head}**unreadable**:\n\n${result.unreadable.map((line) => `- ${escapeMarkdown(line)}`).join("\n")}\n`;
  }
  const stats =
    `- Checked active text-token entries: ${counts.checked}\n` +
    `- Matched: ${counts.matched}\n` +
    `- Drifted: ${counts.drifted_entries} entries (${counts.drifted_fields} fields)\n` +
    `- Missing on OpenRouter: ${counts.missing}\n` +
    `- Unreadable or dynamic pricing: ${counts.unreadable_entries} entries (${counts.unreadable_fields} issues)\n` +
    `- Unmapped live OpenRouter models: ${counts.unmapped_live}\n`;
  if (result.status === "matches") return `${head}**matches**\n\n${stats}`;
  const details = [
    ...result.drifted.map((item) => `- drift: ${formatDrift(item)}`),
    ...result.missing.map((entryId) => `- missing: ${entryId}`),
    ...result.unreadablePricing.map((item) => `- ${formatIssue(item, true)}`),
  ];
  return `${head}**${result.status}**\n\n${stats}\n${details.join("\n")}\n`;
}
