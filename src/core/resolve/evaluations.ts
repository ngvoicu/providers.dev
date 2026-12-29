// Step 5 of resolve(): the measurements file's cache runs, limit evaluations and findings, on the entries they were
// taken on.
import {
  byCharacters,
  cacheResult,
  lifetimeAsked,
  lifetimeAskedBy,
  profileOf,
  type CacheEvaluation,
  type CacheFinding,
  type CacheFindingRun,
  type CacheProof,
  type EvaluationTools,
  type ProofClient,
} from "../cache.ts";
import { positiveLimit } from "../limits.ts";
import { isObject, type JsonObject } from "../merge.ts";
import type { ClientKind } from "../safe.ts";
import { OTHER_CLIENT, type MeasuredLimit, type ObservedProof, type PublishedModel } from "../schema.ts";
import type { MeasuredModels } from "./measured.ts";
import { limitDate, modelExt, published, type ResolveState } from "./state.ts";

/** What step 5 leaves for step 6: each entry's evaluations and findings, and the proof of each published run. */
export interface Evaluated {
  evaluations: Map<PublishedModel, CacheEvaluation[]>;
  runProofs: Map<CacheEvaluation, CacheProof>;
  findings: Map<PublishedModel, CacheFinding[]>;
}

/** 5. Measurements land on the entry they were taken on. They never replace a documented value. */
export function landMeasurements(state: ResolveState, { unmapped, sourceUrl, ruledOut }: MeasuredModels & { ruledOut: ReadonlyMap<string, string> }): Evaluated {
  const { input, issues, lookup, retentionDeclarations } = state;
  const observed = input.observed;
  const evaluations = new Map<PublishedModel, CacheEvaluation[]>();
  // The proof of each published run (build only): the lifetime record publishes it per value.
  const runProofs = new Map<CacheEvaluation, CacheProof>();
  const findings = new Map<PublishedModel, CacheFinding[]>();
  if (observed) {
    const routeLabel = (route: string): string => observed.routes[route] ?? route;
    const unknownClients = new Set<string>();
    const clientOf = (client: string): { client: string; client_label: string } => {
      const named = input.labels?.clients[client];
      if (named) return { client: named.id, client_label: named.label };
      if (!unknownClients.has(client)) {
        unknownClients.add(client);
        issues.push({
          level: "warning",
          code: "unmapped-client",
          target: client,
          message: `Measurements name a client "${client}" that data/authored/measurement-labels.yaml does not describe. It is published as "other".`,
        });
      }
      return { client: OTHER_CLIENT.id, client_label: OTHER_CLIENT.label };
    };
    // The kind of a client (docs/design/sources-side-by-side.md, 2.3): the measurements file's, where it states one (in
    // `client_kinds`, or as `kind` of the client's object in `clients`), else the labels file's. Where both state one
    // and they differ, the file's counts and the build says so. Null = neither states one: its evaluations feed nothing.
    const kindsSaid = new Set<string>();
    const clientKind = (client: string): ClientKind | null => {
      const described = observed.clients[client];
      const fromFile = observed.client_kinds?.[client] ?? (typeof described === "object" ? described.kind : undefined) ?? null;
      const fromLabels = input.labels?.clients[client]?.kind ?? null;
      if (fromFile !== null && fromLabels !== null && fromFile !== fromLabels && !kindsSaid.has(client)) {
        kindsSaid.add(client);
        issues.push({
          level: "warning",
          code: "client-kind-differs",
          target: client,
          message: `The measurements file gives client "${client}" the kind ${fromFile}; data/authored/measurement-labels.yaml gives it ${fromLabels}. The measurements file's kind is published and counts.`,
        });
      }
      return fromFile ?? fromLabels;
    };
    const omit = (input.labels?.omit_note_parts_mentioning ?? []).map((word) => word.toLowerCase());
    const publicNote = (note: string | undefined): string | undefined => {
      if (!note) return undefined;
      const kept = note
        .split(";")
        .map((part) => part.trim())
        .filter((part) => part && !omit.some((word) => part.toLowerCase().includes(word)));
      return kept.length > 0 ? kept.join("; ") : undefined;
    };
    const targetOf = (record: { route: string; model: string; models_dev?: string | null }): { ref: string; model?: PublishedModel } => {
      const mapped = input.routes[record.route];
      const ref = record.models_dev ?? (mapped ? `${mapped.provider}/${record.model}` : `${record.route}/${record.model}`);
      return { ref, model: lookup(ref) };
    };
    const orphaned = new Set<string>();
    const retiredTargets = new Set((input.retiredObservations?.entries ?? []).map((item) => item.entry));
    const orphan = (ref: string, route: string): void => {
      if (unmapped.has(route) || orphaned.has(ref)) return;
      orphaned.add(ref);
      const rule = ruledOut.get(ref);
      if (rule) {
        issues.push({
          level: "warning",
          code: "excluded-observation",
          target: ref,
          message: `Measurements for ${ref} were not published: the catalog rule ${rule} leaves the entry out.`,
        });
        return;
      }
      if (retiredTargets.has(ref)) return;
      issues.push({
        level: "warning",
        code: "orphan-observation",
        target: ref,
        message: `Measurements for ${ref} were not published: the entry is no longer in the catalog.`,
      });
    };

    // What sent a run's requests, with versions: the measurements file's, every key present, null where it gives none.
    const toolsOf = (tools: Record<string, string | null> | undefined): EvaluationTools => {
      const one = (key: keyof EvaluationTools): string | null => tools?.[key] ?? null;
      return { probe: one("probe"), client: one("client"), pi: one("pi"), pi_extension: one("pi_extension"), pi_provimux: one("pi_provimux"), provimux: one("provimux"), cliproxyapi: one("cliproxyapi"), transport: one("transport"), cache_warming: one("cache_warming") };
    };

    // A run's proof as the measurements file gives it, its clients named by their public ids and labels. The lifetime
    // record publishes the clients per value (`proofs`); each evaluation carries its own label and reasons (`proof`).
    const proofOf = (proof: ObservedProof): CacheProof => {
      const named = (client: string): ProofClient => clientOf(client);
      return {
        met: proof.met,
        clients_present: proof.clients_present.map(named),
        clients_missing: proof.clients_missing.map(named),
        not_applicable: Object.entries(proof.not_applicable ?? {}).map(([client, why]) => ({ ...named(client), why })),
        reasons: [...proof.reasons],
      };
    };

    for (const run of observed.cache) {
      // A run taken with a client that lacked what the route needs says nothing about the provider. The runs published
      // are the newest of each setting and the one that gives the setting's value (`stands`), where they differ.
      if (!published(run)) continue;
      const { ref, model } = targetOf(run);
      if (!model) {
        orphan(ref, run.route);
        continue;
      }
      const note = publicNote(run.note);
      const settings = (run.options ?? {}) as JsonObject;
      const asked = lifetimeAsked(settings);
      const declared = retentionDeclarations.get(model);
      const declaredProfile = (!asked || declared?.parameter?.name === asked.parameter)
        ? declared?.profiles.find((profile) => profile.value === (asked?.value ?? null))?.profile
        : undefined;
      const evaluation: CacheEvaluation = {
        id: run.id,
        route: run.route,
        route_label: routeLabel(run.route),
        ...clientOf(run.client),
        date: run.date,
        request_settings: settings,
        retention_profile: declaredProfile ?? profileOf(asked?.value ?? null, model),
        parameter: asked?.parameter ?? null,
        value: asked?.value ?? null,
        asked_by: lifetimeAskedBy(settings, run.added_by_proxy as JsonObject | undefined),
        // One result per exact age, the control first. An age with no check made has no result.
        results: [
          ...(run.control && run.control.total > 0 ? [cacheResult("control", 0, run.control.warm, run.control.total)] : []),
          ...(run.checks ?? []).filter((check) => check.total > 0).sort((a, b) => a.age_s - b.age_s).map((check) => cacheResult("timed", check.age_s, check.warm, check.total)),
        ],
        late_excluded: typeof run.late_excluded === "number" ? run.late_excluded : null,
        note: note ?? null,
        source: sourceUrl(run.source),
        client_kind: clientKind(run.client),
        tools: toolsOf(run.tools),
        // How the run counts is groundtruth's (its counting rules), read as it is: the site walks no check of its own.
        counts: run.counts,
        lifetime_s: run.all_warm_through_s,
        first_miss_s: run.first_miss_s,
        tested_from_s: run.tested_from_s,
        why_not: run.why_not,
        thin_ages_s: [...run.thin_ages_s],
        unchecked_documented_age_s: run.unchecked_documented_age_s,
        unchecked_between_s: run.unchecked_between_s ? [...run.unchecked_between_s] : null,
        setting_id: run.setting_id,
        stands: run.stands,
        added_by_proxy: (run.added_by_proxy ?? {}) as JsonObject,
        prompt_tokens: typeof run.prompt_tokens === "number" ? run.prompt_tokens : null,
        proof: run.proof ? { met: run.proof.met, reasons: [...run.proof.reasons] } : null,
      };
      if (run.proof) runProofs.set(evaluation, proofOf(run.proof));
      (evaluations.get(model) ?? evaluations.set(model, []).get(model)!).push(evaluation);
    }

    for (const limit of observed.limits) {
      const { ref, model } = targetOf(limit);
      if (!model) {
        orphan(ref, limit.route);
        continue;
      }
      const date = limitDate(limit);
      const limitNote = publicNote(limit.note);
      const tokens = (value: number | null | undefined): number | null => (typeof value === "number" ? value : null);
      const measured: MeasuredLimit = {
        route: limit.route,
        route_label: routeLabel(limit.route),
        ...clientOf(limit.client),
        context: positiveLimit(limit.context),
        output: positiveLimit(limit.output),
        input_accepted: tokens(limit.input_accepted),
        input_refused: tokens(limit.input_refused),
        input_read: tokens(limit.input_read),
        output_accepted: tokens(limit.output_accepted),
        note: limitNote ?? null,
        date: date ?? null,
        source: sourceUrl(limit.source),
        client_kind: clientKind(limit.client),
      };
      const extension = modelExt(model);
      extension.limits ??= {};
      (extension.limits.measured ??= []).push(measured);
      // On an entry we add there is no documented limit to keep apart from the measurement: the measured value is
      // the published one, and it is marked as measured. On an upstream entry the documented value stays.
      if (extension.origin === "added") {
        const limits = (isObject(model.limit) ? model.limit : (model.limit = {})) as JsonObject;
        for (const field of ["context", "output"] as const) {
          const value = measured[field];
          if (value === null || limits[field] !== undefined) continue;
          limits[field] = value;
          (extension.limits.from_measurement ??= []).push(field);
        }
        if (Object.keys(limits).length === 0) delete model.limit;
      }
    }

    // What the measurements file states of an entry's cache beyond its evaluations, in its words (since 1.14.0): the
    // runs of a vendor's own client that reported no cached token (left out of `cache`, marked in `excluded`), one
    // finding per client and mark; and the one lifetime a provider serves a model with (`served`), from runs of `cache`.
    const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
    const findingRun = (run: { id: string; date?: string; client?: string; source?: string }): CacheFindingRun => ({
      id: run.id, date: run.date as string, ...clientOf(run.client as string), source: sourceUrl(run.source as string),
    });
    const newestFirst = (a: CacheFindingRun, b: CacheFindingRun): number => byCharacters(b.date, a.date) || byCharacters(a.id, b.id);
    const add = (model: PublishedModel, finding: CacheFinding): void => {
      (findings.get(model) ?? findings.set(model, []).get(model)!).push(finding);
    };
    const silent = new Map<PublishedModel, Map<string, CacheFinding>>();
    for (const item of observed.excluded ?? []) {
      if (!item.no_cached_tokens) continue;
      const { ref, model } = targetOf(item as { route: string; model: string; models_dev?: string | null });
      if (!model) {
        orphan(ref, item.route as string);
        continue;
      }
      const run = findingRun(item);
      const key = JSON.stringify([run.client, item.mark]);
      const byKey = silent.get(model) ?? silent.set(model, new Map()).get(model)!;
      const finding = byKey.get(key);
      if (finding) finding.runs.push(run);
      else {
        const created: CacheFinding = { kind: "no_cached_tokens", retention_profile: profileOf(null, model), text: capital(item.mark as string), lifetime_s: null, client: run.client, client_label: run.client_label, runs: [run] };
        byKey.set(key, created);
        add(model, created);
      }
    }
    for (const item of observed.served ?? []) {
      const { ref, model } = targetOf(item);
      if (!model) {
        orphan(ref, item.route);
        continue;
      }
      const runs = item.runs.map((id) => observed.cache.find((run) => run.id === id && run.route === item.route && run.model === item.model));
      if (runs.some((run) => run === undefined)) {
        issues.push({
          level: "warning",
          code: "served-run-missing",
          target: ref,
          message: `The measurements file says of ${ref} "${item.text}" from runs of which ${item.runs.filter((_, at) => runs[at] === undefined).join(", ")} are not among its cache runs of that route and model. The statement is not published.`,
        });
        continue;
      }
      add(model, { kind: "served_lifetime", retention_profile: profileOf(null, model), text: capital(item.text), lifetime_s: item.ttl_s, client: null, client_label: null, runs: runs.map((run) => findingRun(run!)) });
    }
    // The runs of a finding newest first; the findings of an entry by kind, no_cached_tokens first, then by text.
    const byKindThenText = (a: CacheFinding, b: CacheFinding): number => {
      if (a.kind === b.kind) return byCharacters(a.text, b.text);
      return a.kind === "no_cached_tokens" ? -1 : 1;
    };
    for (const list of findings.values()) {
      for (const finding of list) finding.runs.sort(newestFirst);
      list.sort(byKindThenText);
    }
  }

  return { evaluations, runProofs, findings };
}
