// Step 6 of resolve(), one entry, part 4: the evidence of the entry, and its cache record.
import {
  cacheLifetime,
  durationSeconds,
  lifetimeSeconds,
  type CacheDocumentation,
  type CacheEvaluation,
  type CacheMode,
  type CacheRetention,
  type DocumentedCaching,
  type EntryCache,
  type LifetimeSource,
} from "../cache.ts";
import type { Condition, RequestControl, RequestControls } from "../policy-contract.ts";
import type { DocsRecord } from "../provider-docs.ts";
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
  if (docsOwn) {
    const parts = retentionDifferences(docsOwn.authored, requestControls.items.find((item) => item.id === "cache.retention"));
    if (parts.length) issues.push({ level: "error", code: "provider-docs-control", target: `${ref}#request_controls.cache.retention`, message: `${docsOwn.file.id} and the cache.retention control of ${ref} part: ${parts.join("; ")}. Correct one of the two.` });
  }
  return { declared, evidence, cache };
}

// null is unrestricted. A condition we cannot expand must never silently count as unrestricted.
function endpoints(when: Condition | null): string[] | null {
  if (!when) return null;
  if (when.kind !== "predicate" || when.field !== "request.endpoint") return [];
  const paths = when.op === "eq" ? [when.value] : when.op === "in" && Array.isArray(when.value) ? when.value : [];
  return paths.every((p): p is string => typeof p === "string" && p.startsWith("/")) ? paths : [];
}

/** Compare each API independently. Two formats can spell the same option with different request settings. */
export function retentionDifferences({ cache, retention }: DocsRecord, control?: RequestControl): string[] {
  if (!retention && !cache?.lifetimes && !cache?.default) return [];
  const hints = retention?.hints;
  const ttls = [...(cache?.lifetimes ?? [])].sort((a, b) => durationSeconds(a)! - durationSeconds(b)!);
  const expected = hints ? [hints.short, hints.long] : ttls;
  const label = (hints ? "hints " : "lifetimes ") + expected.join(", ");
  if (control?.support !== "supported" || !control.options?.length) return [label + " against absent or unsupported options"];
  const parts: string[] = [];
  const scope = endpoints(control.when);
  const options = control.options.map((option) => ({ option, paths: endpoints(option.when) }));
  if (scope?.length === 0 || options.some(({ paths }) => paths?.length === 0)) return [label + " against an unknown endpoint condition"];
  const scoped = new Set(options.flatMap(({ paths }) => paths ?? []));
  const applicable = scope ?? [...scoped];
  if (scope && [...scoped].some((path) => !scope.includes(path))) parts.push("options outside the control's endpoint scope");
  if (retention) {
    const stated = retention.endpoints;
    if (applicable.length !== stated.length || stated.some((path) => !applicable.includes(path)) || (!scope && options.some(({ paths }) => !paths))) {
      parts.push(`endpoints ${stated.join(", ")} against ${applicable.join(", ") || "unscoped"}`);
    }
  }
  for (const path of applicable.length ? applicable : ["all endpoints"]) {
    const group = options.filter(({ paths }) => !paths || paths.includes(path)).map(({ option }) => option);
    if (!expected.length) continue;
    if (group.length !== expected.length || expected.some((value) => group.filter((o) => o.value === value).length !== 1)) {
      parts.push(`${label} against the options ${group.map((o) => String(o.value)).join(", ")} on ${path}`);
      continue;
    }
    for (const { value, attributes } of group) {
      const seconds = hints ? undefined : durationSeconds(value);
      const profile = value === expected[0] ? "short" : "long";
      if (retention && (attributes?.explicit_default === true) !== (value === retention.explicit_default)) {
        parts.push(`explicit default ${retention.explicit_default ?? "none"} against ${String(value)} on ${path}`);
      }
      if (attributes?.retention_s !== seconds || attributes?.profile !== profile) {
        parts.push(`${String(value)} (${profile}, ${seconds ?? "no duration"}) against ${JSON.stringify(attributes)} on ${path}`);
      }
    }
  }
  for (const stated of [cache?.default, retention?.default]) {
    if (stated === undefined) continue;
    if (stated === null ? control.default !== null : control.default?.value !== stated || !options.some(({ option }) => option.value === stated)) {
      parts.push(`default ${stated ?? "none"} against ${String(control.default?.value ?? "none")}`);
    }
  }
  return parts;
}
