// Step 6 of resolve(), one entry, part 4: the evidence of the entry, and its cache record.
import {
  cacheLifetime,
  lifetimeSeconds,
  type CacheDocumentation,
  type CacheEvaluation,
  type CacheMode,
  type CacheRetention,
  type DocumentedCaching,
  type EntryCache,
  type LifetimeSource,
} from "../cache.ts";
import type { RequestControls } from "../policy-contract.ts";
import type { Evidence, PublishedModel } from "../schema.ts";
import type { Evaluated } from "./evaluations.ts";
import type { Documented } from "./sources.ts";
import { newestDate, type DraftModel, type ResolveState } from "./state.ts";

type CacheShared = Pick<ResolveState, "issues" | "pricingDeclarations" | "controlDeclarations"> & Pick<Evaluated, "runProofs" | "findings"> & { providerWide: ReadonlyMap<PublishedModel, ReadonlySet<string>> };

/** What part 4 reads of the parts before it. */
interface CacheInputs {
  model: PublishedModel;
  declaration: CacheRetention | undefined;
  extension: DraftModel;
  importedDate: string | null;
  caching: DocumentedCaching;
  ref: string;
  documented: CacheDocumentation;
  retention: CacheRetention;
  own: CacheEvaluation[];
  requestControls: RequestControls;
  docsOwn: Documented | undefined;
}

/** Part 4: what is declared for the entry by name, the entry's evidence, and its cache record. */
export interface EntryCacheParts {
  declared: Evidence[];
  evidence: Evidence[];
  cache: EntryCache;
}

export function entryCache(shared: CacheShared, { model, declaration, extension, importedDate, caching, ref, documented, retention, own, requestControls, docsOwn }: CacheInputs): EntryCacheParts {
  const { issues, pricingDeclarations, controlDeclarations, runProofs, findings, providerWide } = shared;
  // A declaration made for this entry by name is evidence about the entry. One that reached it through a
  // provider-wide selection is not: its source stays with the control.
  const wide = providerWide.get(model);
  const declared = [
    ...(declaration && !wide?.has("cache.retention") ? declaration.evidence : []),
    ...(pricingDeclarations.get(model)?.evidence ?? []),
    ...(controlDeclarations.get(model) ?? []).filter((control) => !wide?.has(control.id)).flatMap((control) => control.evidence),
  ].flatMap((source): Evidence[] => (source.date === null ? [] : [{ kind: source.kind, url: source.url, date: source.date, note: source.note }]));
  const evidence: Evidence[] = [...(extension.evidence ?? [])];
  for (const source of declared) {
    if (!evidence.some((item) => item.kind === source.kind && item.url === source.url && item.date === source.date && (item.note ?? null) === (source.note ?? null))) evidence.push(source);
  }
  // Where a documented lifetime comes from: a providers.dev correction of the cache capabilities, an entry
  // providers.dev added (its evidence, with that of the declarations made for it by name), or the models.dev
  // import. Null = the "does not cache" item.
  const lifetimeSource = (mode: CacheMode | null): { source: LifetimeSource; date: string | null } => {
    const field = mode ? `capabilities.cache.${mode}.ttl` : null;
    const corrections = (extension.provenance ?? []).filter((change) =>
      field
        ? change.path === field || change.path.startsWith(`${field}.`) || ["capabilities", "capabilities.cache", `capabilities.cache.${mode}`].includes(change.path)
        : change.path === "capabilities" || change.path === "capabilities.cache" || change.path.startsWith("capabilities.cache."),
    );
    if (corrections.length > 0) return { source: "providers.dev", date: newestDate(corrections.flatMap((change) => change.evidence.map((source) => source.date))) ?? null };
    if (extension.origin === "added") return { source: "providers.dev", date: newestDate(evidence.filter((source) => source.kind !== "listed").map((source) => source.date)) ?? null };
    return { source: "models.dev", date: importedDate };
  };
  for (const mode of ["implicit", "explicit"] as const) {
    for (const text of caching.ttl[mode] ?? []) {
      if (lifetimeSeconds(text) !== undefined) continue;
      issues.push({
        level: "notice",
        code: "unparsed-lifetime",
        target: `${ref}#capabilities.cache.${mode}.ttl`,
        message: `"${text}" in capabilities.cache.${mode}.ttl of ${ref} is not a whole number of seconds above 0 written as one number and one unit. It is published as imported and is no documented lifetime.`,
      });
    }
  }
  const cache: EntryCache = {
    documented,
    retention,
    lifetime: cacheLifetime(caching, own, lifetimeSource, extension.access, (evaluation) => runProofs.get(evaluation) ?? null),
    evaluations: own,
    findings: findings.get(model) ?? [],
  };
  // The lifetime an option of the retention control asks for is kept equal to the documented lifetime of its profile.
  for (const control of requestControls.items.filter((item) => item.id === "cache.retention")) {
    for (const option of control.options ?? []) {
      const asked = option.attributes?.retention_s;
      const profile = option.attributes?.profile;
      if (typeof asked !== "number" || (profile !== "short" && profile !== "long")) continue;
      const documentedS = cache.lifetime[profile].documented_s;
      if (asked === documentedS) continue;
      issues.push({
        level: "notice",
        code: "retention-lifetime-differs",
        target: `${ref}#request_controls.cache.retention`,
        message: `The ${profile} option ${JSON.stringify(option.value)} of the cache.retention control of ${ref} has retention_s ${asked}; the documented ${profile} lifetime is ${documentedS ?? "not documented"}. Correct one of the two with an override.`,
      });
    }
  }
  // The documentation's authored lifetimes and default are checked against the entry's retention control, which stays
  // the override it is (D5): where the two part, the build fails, naming both. Checked before live-page withdrawal so
  // a withdrawn lifetime never breaks the deploy.
  const authoredDocsCache = docsOwn?.authored.cache;
  if (authoredDocsCache && (authoredDocsCache.lifetimes || authoredDocsCache.default)) {
    for (const control of requestControls.items.filter((item) => item.id === "cache.retention")) {
      const options = (control.options ?? []).map((option) => option.value);
      const parts: string[] = [];
      if (authoredDocsCache.lifetimes && JSON.stringify([...authoredDocsCache.lifetimes].sort()) !== JSON.stringify([...options].map(String).sort())) parts.push(`lifetimes ${authoredDocsCache.lifetimes.join(", ")} against the options ${options.map(String).join(", ")}`);
      if (authoredDocsCache.default && control.default?.value !== authoredDocsCache.default) parts.push(`default ${authoredDocsCache.default} against ${String(control.default?.value ?? "none")}`);
      if (parts.length > 0) issues.push({ level: "error", code: "provider-docs-control", target: `${ref}#request_controls.cache.retention`, message: `${docsOwn!.file.id} and the cache.retention control of ${ref} part: ${parts.join("; ")}. Correct one of the two.` });
    }
  }
  return { declared, evidence, cache };
}
