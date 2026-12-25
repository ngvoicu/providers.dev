// The proof report of the published dataset, as the page at /docs/proof/ is made from it.
import { join } from "node:path";
import { loadProofDataset } from "../scripts/lib/proof-dataset.ts";
import { buildProofReport, DEFAULT_PROOF_SCOPE, scopeProviders, type ProofReport } from "../src/core/v3/proof-report.ts";
import { ROOT } from "./helpers.ts";

export const published = join(ROOT, "data/published");
export const dataset = loadProofDataset(published, { providers: scopeProviders(DEFAULT_PROOF_SCOPE) });
export const report = buildProofReport(dataset, DEFAULT_PROOF_SCOPE);
export const rows = report.groups.flatMap((group) => group.rows);

/** A route note of a group, by its label. */
export const openNote = (group: string, label: string): ProofReport["groups"][number]["route_notes"][number] => {
  const found = report.groups.find((item) => item.id === group)?.route_notes.find((note) => note.route_label === label);
  if (!found) throw new Error(`The group "${group}" has no note "${label}".`);
  return found;
};
