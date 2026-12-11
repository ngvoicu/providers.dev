// Step 4c of resolve(): the rules over the whole catalog (data/authored/catalog-rules.yaml), and how a rule reads the
// version and the release date of an entry.
import type { FamilyExclusion, Issue, ReleaseExclusion } from "../schema.ts";
import type { ResolveState } from "./state.ts";

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The version written next to `word` in a model id, a canonical id or a name, as [major, minor] (minor 0 when none
 * is written). Read on either side of the word: claude-opus-4-1, opus4-7, Claude Opus 4.1, claude-3-7-sonnet,
 * claude-4.5-sonnet, duo-chat-sonnet-5. A date is not a version: claude-opus-4-20250514 is 4, claude-3-opus-20240229 is 3.
 * A letter after the number is not read (gpt-4o is 4). With `joined`, two digits written together right after the word
 * are major and minor (gpt-56-sol is 5.6). Where several places have a number, the one written first counts.
 * Null = no version is written there.
 */
export function versionNextTo(text: string | null | undefined, words: string | readonly string[], joined = false): [number, number] | null {
  if (!text) return null;
  const lower = text.toLowerCase();
  const found: { index: number; version: [number, number] }[] = [];
  for (const word of typeof words === "string" ? [words] : words) {
    const escaped = escapeRegExp(word);
    const pair = joined ? new RegExp(`(?<![a-z])${escaped}[-_ .]?(\\d)(\\d)(?!\\d)`).exec(lower) : null;
    const after = new RegExp(`(?<![a-z])${escaped}[-_ .]?(\\d{1,2})(?!\\d)(?:[-_.](\\d)(?![a-z\\d]))?`).exec(lower);
    const before = new RegExp(`(?<![a-z\\d.])(\\d{1,2})(?:[-_.](\\d))?[-_ .]?${escaped}(?![a-z])`).exec(lower);
    // Two digits together are read where the word's first number is, never further on.
    for (const match of [pair && pair.index === after?.index ? pair : after, before]) {
      if (match) found.push({ index: match.index, version: [Number(match[1]), Number(match[2] ?? 0)] });
    }
  }
  return found.sort((a, b) => a.index - b.index)[0]?.version ?? null;
}

type FamilyRule = Pick<FamilyExclusion, "family" | "word" | "before" | "aliases"> & Partial<Pick<FamilyExclusion, "read" | "joined_digits" | "no_version">>;

/** Whether a rule covers an entry's family. */
export function ruleCovers(rule: Pick<FamilyExclusion, "family">, family: unknown): boolean {
  return typeof family === "string" && (typeof rule.family === "string" ? rule.family === family : rule.family.includes(family));
}

/**
 * Whether an entry falls under a family rule: "out" (an earlier version), "kept", or "unread" (no version where the
 * rule reads, and the rule asks for a report). Null = the rule does not cover the entry's family.
 */
export function familyRuleVerdict(model: { id: string; name?: unknown; family?: unknown; canonical_id?: unknown }, rule: FamilyRule): "out" | "kept" | "unread" | null {
  if (!ruleCovers(rule, model.family)) return null;
  const words = typeof rule.word === "string" ? [rule.word] : rule.word;
  const id = model.id.toLowerCase();
  if (rule.aliases.some((alias) => words.some((word) => new RegExp(`(?<![a-z])${escapeRegExp(word)}[-_ .]?${escapeRegExp(alias)}(?![a-z])`).test(id)))) return "kept";
  const places = { id: model.id, canonical_id: model.canonical_id, name: model.name };
  // By default the entry's own id first, then the canonical model it names, then its display name.
  let version: [number, number] | null = null;
  for (const place of rule.read ?? ["id", "canonical_id", "name"]) {
    const text = places[place];
    version = versionNextTo(typeof text === "string" ? text : null, words, rule.joined_digits ?? false);
    if (version) break;
  }
  if (!version) return (rule.no_version ?? "report") === "keep" ? "kept" : "unread";
  const [major, minor] = rule.before.split(".").map(Number) as [number, number | undefined];
  return version[0] < major || (version[0] === major && version[1] < (minor ?? 0)) ? "out" : "kept";
}

/**
 * Whether an entry falls under a release rule: "out" (its release date is in the span), "kept" (outside it, no date,
 * or a placeholder date), or "unread" (a release date that is not YYYY-MM-DD or YYYY-MM). A date given to the month
 * counts as the first day of that month.
 */
export function releaseRuleVerdict(releaseDate: unknown, rule: Pick<ReleaseExclusion, "from" | "before">, placeholders: readonly string[] = []): "out" | "kept" | "unread" {
  if (releaseDate === undefined || releaseDate === null || releaseDate === "") return "kept";
  if (typeof releaseDate !== "string" || !/^\d{4}-\d{2}(-\d{2})?$/.test(releaseDate)) return "unread";
  if (placeholders.includes(releaseDate)) return "kept";
  const day = releaseDate.length === 7 ? `${releaseDate}-01` : releaseDate;
  return (rule.from === undefined || day >= rule.from) && (rule.before === undefined || day < rule.before) ? "out" : "kept";
}

/**
 * 4c. Rules over the whole catalog, after every override: an override may correct what a rule reads (family, ids),
 * and an override that names an entry a rule leaves out stays valid. The rule removes entries at every provider,
 * imported, added or measured. An entry of the family with no version written anywhere is reported, not guessed.
 * Gives every entry a rule left out, with the rule's id.
 */
export function applyCatalogRules(state: ResolveState): Map<string, string> {
  const { input, catalog, issues, exclusions } = state;
  const ruledOut = new Map<string, string>();
  for (const rule of input.catalogRules?.exclude ?? []) {
    let removed = 0;
    for (const [providerId, provider] of Object.entries(catalog)) {
      for (const [id, model] of Object.entries(provider.models)) {
        const verdict = familyRuleVerdict(model, rule);
        const ref = `${providerId}/${id}`;
        if (verdict === "unread") {
          issues.push({
            level: "warning",
            code: "rule-version-unread",
            target: ref,
            message: `${ref} is of family ${String(model.family)}, but no version can be read next to "${[rule.word].flat().join('" or "')}" in its ${rule.read.join(", ")}, so the rule ${rule.id} cannot tell whether to leave it out. It is published. Correct its canonical_id with an override, or add the word it uses to the rule's aliases.`,
          });
        }
        if (verdict !== "out") continue;
        delete provider.models[id];
        ruledOut.set(ref, rule.id);
        removed += 1;
      }
    }
    exclusions.push({ kind: "rule", target: rule.id, leaves_out: rule.leaves_out, reason: rule.reason, date: rule.date, evidence: [], entries: removed });
  }
  // Rules by release date, after every family rule: they count only what is still there, so an entry is counted once.
  const unreadDates = new Set<string>();
  for (const rule of input.catalogRules?.exclude_released ?? []) {
    let removed = 0;
    for (const [providerId, provider] of Object.entries(catalog)) {
      for (const [id, model] of Object.entries(provider.models)) {
        const ref = `${providerId}/${id}`;
        const verdict = releaseRuleVerdict(model.release_date, rule, input.catalogRules?.placeholder_release_dates ?? []);
        if (verdict === "unread" && !unreadDates.has(ref)) {
          unreadDates.add(ref);
          issues.push({
            level: "warning",
            code: "rule-date-unread",
            target: ref,
            message: `The release_date of ${ref}, ${JSON.stringify(model.release_date)}, is not a day (YYYY-MM-DD) or a month (YYYY-MM), so the release rules cannot place it. It is published. Correct it with an override.`,
          });
        }
        if (verdict !== "out") continue;
        delete provider.models[id];
        ruledOut.set(ref, rule.id);
        removed += 1;
      }
    }
    exclusions.push({ kind: "rule", target: rule.id, leaves_out: rule.leaves_out, reason: rule.reason, date: rule.date, evidence: [], entries: removed });
  }
  // What an override said of an entry a rule then left out is moot, not a problem with the override.
  for (let index = issues.length - 1; index >= 0; index -= 1) {
    const issue = issues[index] as Issue;
    if ((issue.code === "orphan-override" || issue.code === "redundant-override" || issue.code === "introductory-price-unmatched") && ruledOut.has(issue.target.split("#")[0] as string)) issues.splice(index, 1);
  }

  return ruledOut;
}
